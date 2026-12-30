import crypto = require("node:crypto");
import configModule = require("./config");
import errorsModule = require("./errors");
import type { HmpGearStats, HmpInventoryItemOptions, HmpItemDefinition, HmpNativeInventoryRow } from "../types";
import type { Character, Core, Logger, NativeBridge, Player, Repository } from "./internal";

const { normalizeGearCapacity } = configModule;
const { messageOf } = errorsModule;

interface NativeRowInternal extends HmpNativeInventoryRow { unique?: boolean }
type NativeMethod = "replace" | "give" | "remove" | "use";
// The game splices a transmog source GearID into its own SQL, so the host accepts only these.
const GEAR_ID = /^[A-Za-z0-9_]{1,96}$/;
// The host's limits for a gear roll; like a bad GearID, one roll outside them fails the whole restore.
const GEAR_STAT_MAX = 1_000_000;
const GEAR_TRAIT_SLOTS = 3;
const GEAR_TRAIT = /^[A-Za-z0-9_.-]{1,96}$/;

function sanitizeStats(raw: unknown): HmpGearStats | undefined {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const value = raw as Record<string, unknown>;
    const stats: HmpGearStats = { level: 0, offense: 0, defense: 0, cooldown: 0, upgrades: 0, traits: [] };
    for (const key of ["level", "offense", "defense", "cooldown", "upgrades"] as const) {
        const stat = value[key] ?? 0;
        if (typeof stat !== "number" || !Number.isInteger(stat) || stat < 0 || stat > GEAR_STAT_MAX) return undefined;
        stats[key] = stat;
    }
    const traits = value.traits ?? [];
    if (!Array.isArray(traits) || traits.length > GEAR_TRAIT_SLOTS) return undefined;
    for (const trait of traits) {
        if (typeof trait !== "string" || !GEAR_TRAIT.test(trait)) return undefined;
        stats.traits.push(trait);
    }
    return stats;
}

function sanitizeRows(raw: unknown): NativeRowInternal[] {
    const rows: NativeRowInternal[] = [];
    for (const row of Array.isArray(raw) ? raw : []) {
        if (!row || typeof row !== "object") continue;
        const value = row as Record<string, unknown>;
        const itemId = String(value.itemId || "").trim().slice(0, 96);
        const holder = String(value.holder || "").trim().slice(0, 64);
        const count = Math.trunc(Number(value.count));
        if (!itemId || !holder || !Number.isSafeInteger(count) || count <= 0) continue;
        const normalized: NativeRowInternal = { itemId, holder, count };
        if (value.variation !== undefined && value.variation !== null && String(value.variation)) normalized.variation = String(value.variation).slice(0, 96);
        if (value.identified === true) normalized.identified = true;
        if (value.equipped === true) normalized.equipped = true;
        if (value.hoodUp === true) normalized.hoodUp = true;
        // The host refuses a whole restore over one id that isn't a bare GearID, so drop just the field.
        if (typeof value.appearanceOverride === "string" && GEAR_ID.test(value.appearanceOverride)) normalized.appearanceOverride = value.appearanceOverride;
        if (["item", "gear", "tool", "mount"].includes(String(value.kind))) normalized.kind = value.kind as NativeRowInternal["kind"];
        if (value.itemType) normalized.itemType = String(value.itemType).slice(0, 64);
        if (value.unique === true) normalized.unique = true;
        const stats = sanitizeStats(value.stats);
        if (stats) normalized.stats = stats;
        rows.push(normalized);
    }
    return rows;
}

function callbackCall(player: Player, method: NativeMethod, ...args: unknown[]): Promise<HogwartsMpNativeInventoryResult> {
    return new Promise<HogwartsMpNativeInventoryResult>((resolve, reject) => {
        if (!player?.inventory || typeof player.inventory[method] !== "function") {
            const error = new Error(`native inventory method '${method}' is unavailable`);
            Object.assign(error, { code: "HMP_INVENTORY_NATIVE_UNAVAILABLE" });
            reject(error);
            return;
        }
        let settled = false;
        const done = (error: HogwartsMpInventoryOperationError | null, result: HogwartsMpNativeInventoryResult | null) => {
            if (settled) return;
            settled = true;
            if (error) {
                const message = error && typeof error === "object" && "message" in error ? String(error.message) : String(error);
                reject(error instanceof Error ? error : Object.assign(new Error(message), typeof error === "object" ? error : {}));
            }
            else if (result) resolve(result);
            else reject(Object.assign(new Error(`native inventory method '${method}' returned no result`), { code: "HMP_INVENTORY_NATIVE_INVALID_RESULT" }));
        };
        try {
            const nativeMethod = player.inventory[method] as unknown as (...callArgs: unknown[]) => unknown;
            const returned = nativeMethod.call(player.inventory, ...args, done);
            if (returned && typeof returned === "object" && "then" in returned && typeof returned.then === "function") {
                Promise.resolve(returned).then((result) => resolve(result as unknown as HogwartsMpNativeInventoryResult), reject);
            }
        } catch (error) { reject(error); }
    });
}

async function waitForApplied(player: Player, result: HogwartsMpNativeInventoryResult): Promise<HogwartsMpNativeInventoryState> {
    const revision = Number(result?.revision);
    if (!Number.isSafeInteger(revision) || revision < 1) {
        throw Object.assign(new Error("native inventory mutation returned an invalid revision"), { code: "HMP_INVENTORY_NATIVE_INVALID_REVISION" });
    }
    const inventory = player?.inventory;
    if (!inventory || typeof inventory.waitForRevision !== "function") {
        throw Object.assign(new Error("native inventory revision acknowledgement is unavailable"), { code: "HMP_INVENTORY_NATIVE_UNAVAILABLE" });
    }
    return inventory.waitForRevision(revision);
}

// player.inventory.gearCapacity is HogwartsMP 1.11 or newer.
const hasGearCapacity = (player: Player): boolean => !!player?.inventory && "gearCapacity" in player.inventory;

function createNativeBridge(options: { repository: Repository; core: Core; logger: Logger; gearCapacity?: number | null }): NativeBridge {
    const { repository, core, logger } = options;
    const configuredGearCapacity = options.gearCapacity ?? null;
    let warnedGearCapacity = false;
    const active = new Map<number, number>();
    const loading = new Set<number>();
    // Keep the newest snapshot until its write settles. A relog can reach the character before MySQL does.
    const writes = new Map<number, {
        snapshot: { rows: NativeRowInternal[]; revision?: unknown; started: boolean };
        done: Promise<HmpNativeInventoryRow[]>;
    }>();
    // Players whose live rows may not be their character's: set by an attach until its replace lands, so a failed
    // load or replace never saves the previous character's (or the pre-join) rows. The value says whether we warned.
    const unattached = new Map<number, boolean>();
    // A digest of each attached character's rows as the database holds them, so that a save of the same rows,
    // which every autosave is for most players, is skipped instead of rewriting the whole inventory. The host's
    // revision moves with every change, so at the one last saved the rows are not even read.
    const stored = new Map<number, { digest: string; revision?: unknown }>();
    const digest = (rows: NativeRowInternal[]) => crypto.createHash("sha256").update(JSON.stringify(rows)).digest("base64");
    const attached = (characterId: number) => [...active.values()].includes(characterId);

    function savable(player: Player): boolean {
        if (!unattached.has(player.id)) return true;
        if (!loading.has(player.id) && !unattached.get(player.id)) {
            unattached.set(player.id, true);
            logger.warn(`Not saving #${player.id}'s native inventory: the character's saved inventory never loaded`);
        }
        return false;
    }

    function list(player: Player): HmpNativeInventoryRow[] {
        try { return sanitizeRows(player?.inventory?.list?.() || []); }
        catch (_) { return []; }
    }

    function queueSave(characterId: number, rows: unknown, revision?: unknown): Promise<HmpNativeInventoryRow[]> {
        const tail = writes.get(characterId);
        if (tail && !tail.snapshot.started) {
            tail.snapshot.rows = sanitizeRows(rows);
            tail.snapshot.revision = revision;
            return tail.done;
        }
        const pending = { rows: sanitizeRows(rows), revision, started: false };
        const held = stored.get(characterId);
        if (!tail && held?.digest === digest(pending.rows)) {
            held.revision = revision;
            return Promise.resolve(pending.rows);
        }
        const next: Promise<HmpNativeInventoryRow[]> = (tail?.done || Promise.resolve()).catch(() => {}).then(async () => {
            pending.started = true;
            stored.delete(characterId);
            const saved = await repository.saveNative(characterId, pending.rows);
            if (writes.get(characterId)?.snapshot === pending && attached(characterId)) {
                stored.set(characterId, { digest: digest(pending.rows), revision: pending.revision });
            }
            return saved;
        });
        const entry = { snapshot: pending, done: next };
        writes.set(characterId, entry);
        const cleanup = () => { if (writes.get(characterId) === entry) writes.delete(characterId); };
        next.then(cleanup, cleanup);
        return next;
    }

    // The capacity rides the inventory snapshot ahead of its rows, so it has to land before the restore.
    function applyGearCapacity(player: Player): void {
        if (configuredGearCapacity === null) return;
        if (!hasGearCapacity(player)) {
            if (!warnedGearCapacity) logger.warn("gearCapacity needs HogwartsMP 1.11 or newer for player.inventory.gearCapacity; this host keeps the game's limit");
            warnedGearCapacity = true;
            return;
        }
        try { player.inventory!.gearCapacity = configuredGearCapacity; }
        catch (error) { logger.warn(`Could not set #${player.id}'s gear capacity: ${messageOf(error)}`); }
    }

    function setGearCapacity(player: Player, capacity: number | null): boolean {
        const slots = normalizeGearCapacity(capacity, "gear capacity");
        if (!hasGearCapacity(player)) return false;
        player.inventory!.gearCapacity = slots;
        return true;
    }

    function gearCapacity(player: Player): number | null {
        const value = hasGearCapacity(player) ? player.inventory!.gearCapacity : null;
        return typeof value === "number" ? value : null;
    }

    async function attach(player: Player, character: Character): Promise<boolean> {
        if (!player || !character) return false;
        loading.add(player.id);
        unattached.set(player.id, false);
        try {
            const id = Number(character.id);
            const writing = writes.get(id);
            // Revisions belong to a connection. The next one can reuse a revision for different rows.
            if (writing) writing.snapshot.revision = undefined;
            const rows = sanitizeRows(writing?.snapshot.rows ?? await repository.loadNative(character.id));
            applyGearCapacity(player);
            const replaced = await callbackCall(player, "replace", rows);
            // The authoritative rows are this character's from here, whether or not the client confirms them.
            unattached.delete(player.id);
            active.set(player.id, id);
            if (!writing && !writes.has(id)) stored.set(id, { digest: digest(rows) });
            await waitForApplied(player, replaced);
            return true;
        } finally { loading.delete(player.id); }
    }

    async function save(player: Player, character?: Character | null): Promise<boolean> {
        const characterId = Number(character?.id ?? active.get(player?.id));
        if (!player || !Number.isSafeInteger(characterId) || characterId <= 0) return false;
        const revision = player.inventory?.revision;
        if (revision === 0 || !savable(player)) return false;
        if (revision !== undefined && stored.get(characterId)?.revision === revision) return true;
        await queueSave(characterId, list(player), revision);
        return true;
    }

    async function onUpdated(player: Player, rows: unknown, revision?: unknown): Promise<boolean> {
        if (!player || loading.has(player.id) || !savable(player)) return false;
        const characterId = active.get(player.id) ?? core.characters.active(player)?.id;
        if (!characterId) return false;
        await queueSave(Number(characterId), rows, revision);
        return true;
    }

    // The host adopts what the player changed in game menus (worn gear, its look, hood, identify) without
    // raising playerInventoryUpdated. The report itself is the client's, so save the authoritative rows.
    async function onChanged(player: Player): Promise<boolean> {
        if (!player || loading.has(player.id)) return false;
        const characterId = active.get(player.id) ?? core.characters.active(player)?.id;
        if (!characterId) return false;
        return save(player, { id: Number(characterId) });
    }

    function detach(player?: Player | null): boolean {
        if (!player) return false;
        loading.delete(player.id);
        unattached.delete(player.id);
        const characterId = active.get(player.id);
        if (characterId !== undefined) stored.delete(characterId);
        return active.delete(player.id);
    }

    // The host's rows hold a change from the moment its callback returns, and they are what gets saved. The
    // acknowledgement only says the player's game shows it, so a change that goes unconfirmed still happened.
    async function shown(player: Player, method: NativeMethod, result: HogwartsMpNativeInventoryResult): Promise<void> {
        try { await waitForApplied(player, result); }
        catch (error) { logger.warn(`#${player.id}'s game did not confirm the ${method} at revision ${Number(result?.revision)}: ${messageOf(error)}`); }
    }

    async function give(player: Player, definition: HmpItemDefinition<Player> | null, amount: number, options: HmpInventoryItemOptions = {}): Promise<number> {
        if (!definition?.nativeId) throw new TypeError("a native-backed item definition is required");
        const nativeOptions: HogwartsMpNativeItemOptions = {};
        if (options.variation) nativeOptions.variation = String(options.variation).slice(0, 96);
        if (options.identified === true) nativeOptions.identified = true;
        if (definition.unique) nativeOptions.unique = true;
        await shown(player, "give", await callbackCall(player, "give", definition.nativeId, amount, nativeOptions));
        return amount;
    }

    async function remove(player: Player, definition: HmpItemDefinition<Player> | null, amount: number, options: HmpInventoryItemOptions = {}): Promise<number> {
        if (!definition?.nativeId) throw new TypeError("a native-backed item definition is required");
        const nativeOptions: HogwartsMpNativeItemOptions = {};
        if (options.variation) nativeOptions.variation = String(options.variation).slice(0, 96);
        await shown(player, "remove", await callbackCall(player, "remove", definition.nativeId, amount, nativeOptions));
        return amount;
    }

    async function use(player: Player, definition: HmpItemDefinition<Player> | null, options: Pick<HmpInventoryItemOptions, "variation"> = {}): Promise<boolean> {
        if (!definition?.nativeId) throw new TypeError("a native-backed item definition is required");
        const nativeOptions: Pick<HogwartsMpNativeItemOptions, "variation"> = {};
        if (options.variation) nativeOptions.variation = String(options.variation).slice(0, 96);
        await shown(player, "use", await callbackCall(player, "use", definition.nativeId, nativeOptions));
        return true;
    }

    async function flush(): Promise<void> {
        await Promise.allSettled([...writes.values()].map((entry) => entry.done));
    }

    return Object.freeze({ list, attach, save, onUpdated, onChanged, detach, give, remove, use, setGearCapacity, gearCapacity, flush, sanitizeRows, status: () => ({ active: active.size, pendingWrites: writes.size }) });
}

export = { createNativeBridge, sanitizeRows };
// TypeScript source.
