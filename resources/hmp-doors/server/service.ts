import policyModule = require("./policy");
import type { HmpDoorHeldGate, HmpDoorPlayer, HmpDoorResolution } from "../types";
import type { DoorDependencies, DoorService, DoorUnlockRequest, GateSolve } from "./internal";

const { evaluateRules, lockLevels, pickableLocks, mayPick } = policyModule;
const METADATA_KEY = "hmp-doors:grants";
/** A player shares at most one solved Arithmancy door this often; solving one takes longer. */
const SHARE_INTERVAL_MS = 10000;
/** The most solved gates held open at once; past it a new share takes the place of the oldest unconfirmed one, else the oldest. */
const SHARE_LIMIT = 64;
/** The most solved gates one account shares or confirms while the resource runs. */
const ACCOUNT_SHARE_LIMIT = 16;
/** A placed Arithmancy door's actor, named after its BP_Arithmancy_Door class. */
const ARITHMANCY_DOOR = /^BP_Arithmancy_Door(?:_|\d|$)/i;
const CONTROL = /[\u0000-\u001f\u007f]/g;

const printable = (value: unknown): string => String(value ?? "").replace(CONTROL, "");

/** The actor a path name ends with: `/Game/Maps/X.X:PersistentLevel.BP_Arithmancy_Door_3` gives `BP_Arithmancy_Door_3`. */
function actorName(path: string): string {
    return path.slice(Math.max(path.lastIndexOf("."), path.lastIndexOf(":")) + 1);
}

/** A reported path that names one Arithmancy door placement, or "" for anything else. */
function arithmancyDoorPath(value: unknown): string {
    if (typeof value !== "string" || !value.length || value.length > 512 || /[\u0000-\u001f\u007f]/.test(value)) return "";
    const path = value.trim();
    return path.startsWith("/") && path.includes(":") && ARITHMANCY_DOOR.test(actorName(path)) ? path : "";
}

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);

function cleanDoorName(value: unknown): string {
    const name = String(value || "").trim();
    if (!name || name.length > 200) throw new TypeError("doorName must be a non-empty string up to 200 characters");
    return name;
}

function createDoorService<P extends HmpDoorPlayer>(dependencies: DoorDependencies<P>): DoorService<P> {
    const { core, config, logger } = dependencies;
    const now = dependencies.now || Date.now;
    const startedAt = now();
    const synced = new Set<number>();
    let stopped = false;
    let heldLevels = holdLockLevels();
    const hostShareUnlocks = applyShareUnlocks();
    let heldGates = holdGates();
    const picks = pickableLocks(config.rules);
    let heldPicks = holdPickableLocks();
    // Solved gates held open by lower-cased path, oldest first, with the accounts that reported each; and each
    // account's shares and last claim, until the resource stops.
    const sharedGates = new Map<string, { path: string; reporters: Set<number> }>();
    const sharesBy = new Map<number, number>();
    const lastShare = new Map<number, number>();

    // A shared unlock is held for everyone and beats every player's policy. The setting is host-wide, so the
    // one found here is put back when the resource stops.
    function applyShareUnlocks(): boolean | undefined {
        const native = dependencies.doors;
        if (typeof native?.setShareUnlocks !== "function") {
            if (config.shareUnlocks) logger?.warn("shareUnlocks needs a HogwartsMP host with Doors.setShareUnlocks; every unlock stays in the opener's game");
            return undefined;
        }
        const previous = native.getShareUnlocks?.();
        native.setShareUnlocks(config.shareUnlocks);
        return previous;
    }

    // A host older than lockLevel ignores the axis and holds nothing, so the first level not read back marks it.
    function holdLockLevels(): string[] {
        const levels = lockLevels(config.rules);
        if (!levels.size) return [];
        const native = dependencies.doors;
        const held: string[] = [];
        for (const [selector, level] of levels) {
            try {
                native?.set(selector, { lockLevel: level });
                if (native?.get(selector)?.lockLevel !== level) {
                    logger?.warn("lockLevel rules need a HogwartsMP host with Doors lockLevel; every padlock keeps the level it shipped with");
                    break;
                }
                held.push(selector);
            }
            catch (error) { logger?.warn(`Could not hold lock level ${level} on '${selector}': ${messageOf(error)}`); }
        }
        return held;
    }

    function releaseLockLevels(): void {
        for (const selector of heldLevels) {
            try { dependencies.doors?.set(selector, { lockLevel: null }); }
            catch (error) { logger?.warn(`Could not release the lock level on '${selector}': ${messageOf(error)}`); }
        }
        heldLevels = [];
    }

    // A stop releases only the axes the config held, so another resource's hold on the same gate stays.
    function holdGates(): Array<[string, HmpDoorHeldGate]> {
        const entries = Object.entries(config.heldGates);
        const native = dependencies.gates;
        if (entries.length && !native) logger?.warn("heldGates needs a HogwartsMP host with the server Gates builtin; no gate is held");
        if (!native) return [];
        return entries.filter(([selector, state]) => {
            try { native.set(selector, state); return true; }
            catch (error) { logger?.warn(`Could not hold gate '${selector}': ${messageOf(error)}`); return false; }
        });
    }

    function releaseGates(): void {
        for (const [selector, state] of heldGates) {
            try { dependencies.gates?.set(selector, Object.fromEntries(Object.keys(state).map((axis) => [axis, null]))); }
            catch (error) { logger?.warn(`Could not release gate '${selector}': ${messageOf(error)}`); }
        }
        heldGates = [];
    }

    // A rule's own lock is the player's client policy, which reports a refused unlock with no selector, so only a lock
    // the server holds can be answered with Doors.allowUnlock. Without it the rule stays a plain lock.
    function holdPickableLocks(): string[] {
        if (!picks.size) return [];
        const native = dependencies.doors;
        if (typeof native?.allowUnlock !== "function") {
            logger?.warn("pickable rules need a HogwartsMP host with Doors.allowUnlock; those doors stay locked");
            return [];
        }
        const held: string[] = [];
        for (const selector of picks.keys()) {
            try { if (native.set(selector, { locked: true })) held.push(selector); }
            catch (error) { logger?.warn(`Could not hold the lock on '${selector}': ${messageOf(error)}`); }
        }
        return held;
    }

    function releasePickableLocks(): void {
        for (const selector of heldPicks) {
            try { dependencies.doors?.set(selector, { locked: null }); }
            catch (error) { logger?.warn(`Could not release the lock on '${selector}': ${messageOf(error)}`); }
        }
        heldPicks = [];
    }

    // A player id can survive both a character switch and a reconnect while a read is pending.
    function ownerCheck(player: P) {
        const session = core.sessions.get(player);
        const key = session?.sessionId ?? session?.connectedAt;
        const id = activeCharacter(player)?.id;
        return () => {
            if (stopped || !key) return false;
            const current = core.sessions.get(player);
            if (!current) return false;
            return (current.sessionId ?? current.connectedAt) === key && activeCharacter(player)?.id === id;
        };
    }

    async function unlockRequested(player: P, door: DoorUnlockRequest): Promise<boolean> {
        const selector = typeof door?.selector === "string" ? door.selector : "";
        const conditions = picks.get(selector);
        if (stopped || !conditions || !heldPicks.includes(selector) || !core.sessions.isReady(player)) return false;
        if (!conditions.includes(true)) {
            const current = ownerCheck(player);
            if (!mayPick(conditions, await core.groups.effective(player)) || !current()) return false;
        }
        return !stopped && dependencies.doors?.allowUnlock?.(player, selector) === true;
    }

    // The solver's game reports the solve, and the server never sees a gate, so a claim is held to a rate and caps,
    // and to a path whose actor is an Arithmancy door. It is never shared past a deny or lock rule covering the gate or
    // anything held on it.
    function gateSolved(player: P, gate: GateSolve): boolean {
        const native = dependencies.gates;
        if (stopped || config.arithmancy.share === "off" || !native) return false;
        const path = arithmancyDoorPath(gate?.path);
        if (!path || !core.sessions.isReady(player)) return false;
        const accountId = Number(activeCharacter(player)?.accountId);
        if (!Number.isSafeInteger(accountId)) return false;
        const at = now();
        if (at - (lastShare.get(accountId) ?? Number.NEGATIVE_INFINITY) < SHARE_INTERVAL_MS) return false;
        lastShare.set(accountId, at);
        const key = path.toLowerCase();
        const existing = sharedGates.get(key);
        if ((sharesBy.get(accountId) || 0) >= ACCOUNT_SHARE_LIMIT) return false;
        // A report of a door already shared confirms it, and counts toward the account's cap like a share.
        if (existing) {
            if (!existing.reporters.has(accountId)) {
                existing.reporters.add(accountId);
                sharesBy.set(accountId, (sharesBy.get(accountId) || 0) + 1);
            }
            return false;
        }
        const name = actorName(key);
        if (keptShut(name, key)) return false;
        const covers = (selector: string) => selector.toLowerCase() === key || selector.toLowerCase() === name;
        if (native.list().some((held) => covers(held.selector) && (held.locked === true || held.open !== null))) return false;
        if (sharedGates.size >= SHARE_LIMIT) evictOldest();
        try {
            if (!native.set(path, { open: true }) || native.get(path)?.open !== true) return false;
        } catch (error) {
            logger?.warn(`Could not share the solved gate '${path}': ${messageOf(error)}`);
            return false;
        }
        sharedGates.set(key, { path, reporters: new Set([accountId]) });
        sharesBy.set(accountId, (sharesBy.get(accountId) || 0) + 1);
        logger?.info?.(`${printable(player.nickname) || `#${player.id}`} (account ${accountId}) solved '${path}'; it is held open for everyone`);
        return true;
    }

    // Whether a deny or lock rule covers the gate for anyone: one naming it, or a "*" rule taking in Arithmancy doors.
    // The host's JSDoc does not say how it compares gate selectors, so names and paths compare in any case.
    function keptShut(name: string, path: string): boolean {
        return config.rules.some((rule) => rule.action !== "allow" && (rule.gates === "*"
            ? !rule.kind || rule.kind.includes("arithmancyDoor")
            : Array.isArray(rule.gates) && rule.gates.some((entry) => [name, path].includes(entry.toLowerCase()))));
    }

    // A staff hold on a shared door's path or actor name takes it over. One under the share's own path replaces its hold,
    // so a stop leaves it alone; under any other selector the share's hold is let go first, or it would stay behind.
    function forgetShared(selector: string): void {
        const wanted = String(selector).toLowerCase();
        for (const [key, share] of [...sharedGates]) {
            if (key !== wanted && actorName(key) !== wanted) continue;
            if (share.path !== selector) releaseShare(share.path);
            sharedGates.delete(key);
        }
    }

    // The server cannot tell a real door's path from a made-up one, so a full table drops its oldest share only one
    // account reported, else its oldest share, and always takes a newly solved door.
    function evictOldest(): void {
        const entries = [...sharedGates];
        const [key, share] = entries.find(([, entry]) => entry.reporters.size < 2) ?? entries[0] ?? [];
        if (!key || !share) return;
        releaseShare(share.path);
        sharedGates.delete(key);
        logger?.info?.(`Let go of the solved gate '${share.path}' to make room for a newer one`);
    }

    // Only the open hold a share put there is let go; anything since changed on the gate stays.
    function releaseShare(path: string): void {
        const native = dependencies.gates;
        try {
            const held = native?.get(path);
            if (held && held.open === true && held.locked === null) native?.set(path, { open: null });
        } catch (error) { logger?.warn(`Could not release the solved gate '${path}': ${messageOf(error)}`); }
    }

    function releaseSharedGates(): void {
        for (const share of sharedGates.values()) releaseShare(share.path);
        sharedGates.clear();
        sharesBy.clear();
        lastShare.clear();
    }

    function activeCharacter(player: P) {
        return core.characters.active(player);
    }

    const changes = new Map<number, Promise<void>>();

    async function list(player: P): Promise<string[]> {
        const character = activeCharacter(player);
        if (!character) return [];
        const stored = await core.metadata.getCharacter<unknown>(character.id, METADATA_KEY);
        if (!Array.isArray(stored)) return [];
        return [...new Set(stored.map(String).map((name) => name.trim()).filter((name) => name && name.length <= 200))].sort();
    }

    async function resolve(player: P): Promise<HmpDoorResolution<P>> {
        if (stopped) throw new Error("hmp-doors is stopped");
        const [groups, grants] = await Promise.all([core.groups.effective(player), list(player)]);
        return { player, character: activeCharacter(player), groups, grants, policy: evaluateRules(config.rules, groups, grants, config.gateSchedule === "freeze") };
    }

    const syncing = new Map<number, () => boolean>();
    // hmp-core creates the session only after an awaited database round-trip, so playerConnect always
    // arrives first. hmp:session:ready re-syncs moments later, so treat a session-less player as
    // not-yet rather than as the failure it would otherwise be logged as.
    async function sync(player: P) {
        const id = Number(player.id);
        if (!core.sessions.isReady(player)) { syncing.delete(id); return null; }
        const current = ownerCheck(player);
        syncing.set(id, current);
        try {
            const resolution = await resolve(player);
            if (syncing.get(id) !== current || !current()) return null;
            player.emit("hmp-doors:policy", JSON.stringify(resolution.policy));
            synced.add(id);
            return resolution.policy;
        } finally {
            if (syncing.get(id) === current) syncing.delete(id);
        }
    }

    async function syncAll(): Promise<number> {
        const results = await Promise.all(dependencies.players().map(sync));
        return results.filter(Boolean).length;
    }

    // A character's grants are one value read, changed and written whole, so its changes run one after another.
    function change<T>(player: P, work: (save: (values: string[]) => Promise<void>) => Promise<T>): Promise<T> {
        const id = activeCharacter(player)?.id;
        const current = ownerCheck(player);
        async function save(values: string[]): Promise<void> {
            if (id === undefined) throw new Error("No character is active");
            if (!current()) throw new Error("The character changed before its grants were saved");
            await core.metadata.setCharacter(id, METADATA_KEY, [...new Set(values)].sort());
            if (current()) await sync(player);
        }
        if (id === undefined) return work(save);
        const result = (changes.get(id) || Promise.resolve()).then(() => {
            if (!current()) throw new Error("The character changed before its grants were saved");
            return work(save);
        });
        const settled = result.then(() => undefined, () => undefined);
        changes.set(id, settled);
        void settled.then(() => { if (changes.get(id) === settled) changes.delete(id); });
        return result;
    }

    async function grant(player: P, rawName: string): Promise<boolean> {
        const name = cleanDoorName(rawName);
        return change(player, async (save) => {
            const values = await list(player);
            if (values.includes(name)) return false;
            values.push(name);
            await save(values);
            return true;
        });
    }

    async function revoke(player: P, rawName: string): Promise<boolean> {
        const name = cleanDoorName(rawName);
        return change(player, async (save) => {
            const values = await list(player);
            if (!values.includes(name)) return false;
            await save(values.filter((entry) => entry !== name));
            return true;
        });
    }

    async function clear(player: P): Promise<number> {
        return change(player, async (save) => {
            const values = await list(player);
            if (!values.length) return 0;
            await save([]);
            return values.length;
        });
    }

    return Object.freeze({
        policy: Object.freeze({ resolve, sync, syncAll }),
        grants: Object.freeze({ list, grant, revoke, clear }),
        disconnect(player: P) {
            const id = Number(player.id);
            syncing.delete(id);
            synced.delete(id);
        },
        unlockRequested,
        gateSolved,
        forgetShared,
        status: () => ({ state: stopped ? "stopped" as const : "ready" as const, rules: config.rules.length, syncedPlayers: synced.size, uptimeMs: now() - startedAt }),
        stop: () => {
            if (!stopped && typeof hostShareUnlocks === "boolean") dependencies.doors?.setShareUnlocks?.(hostShareUnlocks);
            stopped = true;
            syncing.clear();
            synced.clear();
            releaseLockLevels();
            releasePickableLocks();
            releaseGates();
            releaseSharedGates();
        },
    });
}

export = { createDoorService, cleanDoorName, arithmancyDoorPath, METADATA_KEY };
