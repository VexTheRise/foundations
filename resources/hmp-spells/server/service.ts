import catalogModule = require("../shared/catalog");
import loadoutsModule = require("../shared/loadouts");
import castingModule = require("./casting");
import cooldownsModule = require("./cooldowns");
import configModule = require("./config");
import policyModule = require("./policy");
import providersModule = require("../shared/providers");
import type { HmpDefinedSpell, HmpDefinedSpellInfo, HmpSpellCooldownOptions, HmpSpellEntitlements, HmpSpellLesson, HmpSpellLoadoutAssignments, HmpSpellPlayer, HmpSpellProviderDefinition, HmpSpellProviderInfo, HmpSpellRule } from "../types";
import type { SpellDependencies, SpellService } from "./internal";

const { createCatalog, resolveSpell } = catalogModule;
const { cloneLoadoutAssignments, normalizeLoadoutAssignments, normalizeSlotSpellId } = loadoutsModule;
const { normalizeProvider, resolveProvidedSpell } = providersModule;
const { normalizeDefinition, normalizeRule } = configModule;
const { createCastingLocks } = castingModule;
const { createCooldowns } = cooldownsModule;
const { evaluateRules, ALL_LOCKS } = policyModule;
const METADATA_KEY = "hmp-spells:entitlements";
const ASSIGNMENTS_METADATA_KEY = "hmp-spells:loadout-assignments";
const COOLDOWNS_METADATA_KEY = "hmp-spells:cooldowns";
const CHARACTER_CHANGED = "HMP_SPELLS_CHARACTER_CHANGED";
// How long after the server sends Nox a reported Lumos or Nox cast is taken for it.
const NOX_WINDOW_MS = 1500;
// How long cast reports go by a player's resolved policy. Every change made through Foundations resolves it again at
// once, so this only bounds an edit made to the database directly.
const POLICY_TTL_MS = 30_000;

function sanitizeEntitlements(raw: unknown): HmpSpellEntitlements {
    const value = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const spells = Array.isArray(value.spells)
        ? [...new Set(value.spells.map((spell) => resolveSpell(String(spell))).filter((spell): spell is string => !!spell))].sort()
        : [];
    const rawLoadouts = value.bonusLoadouts;
    const bonusLoadouts = Number.isSafeInteger(Number(rawLoadouts)) && Number(rawLoadouts) >= 0 && Number(rawLoadouts) <= 3
        ? Number(rawLoadouts) : null;
    return { spells, bonusLoadouts };
}

// What a host before ArcaneMP 1.18 doesn't know: its define throws on them, and the spell stands there without them.
function withoutNewerFields(definition: Omit<HmpDefinedSpell, "resource">): { definition: Omit<HmpDefinedSpell, "resource">; dropped: string[]; values: string[] } {
    const dropped: string[] = [];
    const values: string[] = [];
    const older = { ...definition };
    for (const key of ["category", "needsTarget"] as const) if (older[key] !== undefined) { delete older[key]; dropped.push(key); }
    if (older.stats?.outOfCombatCooldownRate !== undefined) {
        const { outOfCombatCooldownRate: _, ...stats } = older.stats;
        older.stats = stats;
        dropped.push("stats.outOfCombatCooldownRate");
    }
    if (older.parts) {
        const parts = { ...older.parts };
        for (const [key, value] of Object.entries(parts) as Array<[keyof typeof parts, string]>) {
            if (value.toLowerCase() === "none" || value.startsWith("/")) { delete parts[key]; dropped.push(`parts.${key}`); values.push(value); }
        }
        older.parts = parts;
    }
    return { definition: older, dropped, values };
}

// Whether the host's refusal is about one of those fields: it names the field, or quotes the part's value.
function refusesNewerField(error: unknown, older: { dropped: string[]; values: string[] }): boolean {
    const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
    return older.dropped.some((field) => message.includes(field.slice(field.lastIndexOf(".") + 1).toLowerCase()))
        || older.values.some((value) => message.includes(`'${value.toLowerCase()}'`));
}

// A definition as ArcaneMP 1.18 stores it: needsTarget and category are always there, null when unset. An older host's
// has neither.
function storedWithNewerFields(info: unknown): boolean {
    return !!info && typeof info === "object" && ("needsTarget" in info || "category" in info);
}

function createSpellService<P extends HmpSpellPlayer>(dependencies: SpellDependencies<P>): SpellService<P> {
    const { core, config } = dependencies;
    const now = dependencies.now || Date.now;
    const startedAt = now();
    const synced = new Set<number>();
    const runtimeRules = new Map<string, HmpSpellRule>();
    const runtimeProviders = new Map<string, HmpSpellProviderInfo>();
    const host = dependencies.definitions || null;
    // Lower-cased id -> the resource that registered it here, as the host ids are case-blind.
    const definitionOwners = new Map<string, { id: string; resource: string; lock: string }>();
    // A removed spell lives on in connected clients until they reconnect, so keep re-locking it.
    const retiredLocks = new Set<string>();
    let stopped = false;
    // The client applies the server's word through the host's own casting and aim holds.
    const cooldowns = createCooldowns<P>({
        now,
        resolveLock: (spell) => catalog.resolve(spell),
        character: (player) => activeCharacter(player)?.id ?? null,
        store: {
            read: (characterId) => core.metadata.getCharacter(characterId, COOLDOWNS_METADATA_KEY),
            write: (characterId, value) => core.metadata.setCharacter(characterId, COOLDOWNS_METADATA_KEY, value),
        },
        warn: dependencies.warn,
    });
    // When the server last sent each player Nox, which may report as a cast of Nox or of Lumos. Only a client that can
    // cast Nox (ArcaneMP 1.18, which also brought player.setSpellCooldown) opens one; an older one's casts stay refused.
    const noxSent = new Map<number, number>();
    function sendingNox(player: P): void {
        if (typeof player.setSpellCooldown === "function") noxSent.set(Number(player.id), now());
    }
    function noxPending(player: P): boolean {
        const at = noxSent.get(Number(player?.id));
        return at !== undefined && now() - at < NOX_WINDOW_MS;
    }
    const casting = createCastingLocks<P>({
        enabled: config.castingLock.enabled,
        send: (player, state) => {
            const nox = config.castingLock.putOutLumos && state.casting && !dependencies.downed?.(player);
            if (nox) sendingNox(player);
            player.emit("hmp-spells:casting", JSON.stringify(nox ? { ...state, nox: true } : state));
        },
        sendBlocks: (player, spells) => player.emit("hmp-spells:blocks", JSON.stringify({ spells, fizzle: config.fizzleRefusedCasts })),
        now,
    });

    function hostDefinitions(): HogwartsMpSpellDefinitionInfo[] {
        try { return host ? host.list() : []; }
        catch (_) { return []; }
    }
    const catalog = createCatalog(() => hostDefinitions().map((definition) => ({ name: definition.id, lockId: definition.lock })));
    const lockTable = () => [...new Set([...ALL_LOCKS, ...hostDefinitions().map((definition) => definition.lock), ...retiredLocks])];

    const ruleKey = (resource: string, id: string) => `${resource}:${id}`;
    const allRules = () => [...config.rules, ...runtimeRules.values()];
    const activeCharacter = (player: P) => core.characters.active(player);
    type ActiveCharacter = NonNullable<ReturnType<typeof activeCharacter>>;
    const changes = new Map<number, Promise<void>>();

    async function read(player: P): Promise<HmpSpellEntitlements> {
        const character = activeCharacter(player);
        if (!character) return { spells: [], bonusLoadouts: null };
        return sanitizeEntitlements(await core.metadata.getCharacter(character.id, METADATA_KEY));
    }

    async function readAssignmentsForCharacter(characterId: number): Promise<HmpSpellLoadoutAssignments | null> {
        const stored = await core.metadata.getCharacter(characterId, ASSIGNMENTS_METADATA_KEY) as { assignments?: unknown } | undefined;
        return normalizeLoadoutAssignments(stored?.assignments);
    }

    async function readAssignments(player: P): Promise<HmpSpellLoadoutAssignments | null> {
        const character = activeCharacter(player);
        return character ? readAssignmentsForCharacter(character.id) : null;
    }

    function checkedAssignments(raw: HmpSpellLoadoutAssignments): HmpSpellLoadoutAssignments {
        const assignments = normalizeLoadoutAssignments(raw);
        if (!assignments) throw new TypeError("assignments must contain four loadouts with four spell names or null slots each");
        return assignments;
    }

    async function setAssignments(player: P, rawAssignments: HmpSpellLoadoutAssignments, context = {}): Promise<boolean> {
        const character = activeCharacter(player);
        if (!character) throw new Error("No character is active");
        const assignments = checkedAssignments(rawAssignments);
        dependencies.flushClientLoadouts?.(Number(player.id));
        return enqueue(character.id, () => saveAssignments(player, character, assignments, context, true));
    }

    // The last assignments of each player's client that were handled, saved or refused, by the client's own number.
    const clientRevisions = new Map<number, number>();
    async function acceptClientAssignments(player: P, character: ActiveCharacter, rawAssignments: HmpSpellLoadoutAssignments, context = {}, revision = 0): Promise<boolean> {
        const id = Number(player.id);
        const current = ownerCheck(player);
        return enqueue(character.id, async () => {
            try { return await saveAssignments(player, character, checkedAssignments(rawAssignments), context, false); }
            finally { if (current()) clientRevisions.set(id, revision); }
        });
    }

    async function saveAssignments(player: P, character: ActiveCharacter, assignments: HmpSpellLoadoutAssignments, context: object, syncClient: boolean): Promise<boolean> {
        const stored = await core.metadata.getCharacter(character.id, ASSIGNMENTS_METADATA_KEY) as { assignments?: unknown } | undefined;
        const previous = normalizeLoadoutAssignments(stored?.assignments);
        for (let loadout = 0; loadout < 4; loadout++) for (let slot = 0; slot < 4; slot++) {
            const spellRef = assignments[loadout][slot];
            // Preserve an unavailable provider reference already stored for the character, but do
            // not let a client invent new provider ids. It becomes usable again when its owner loads.
            if (spellRef && !resolveProviderSpell(spellRef) && previous?.[loadout][slot] !== spellRef) {
                throw new TypeError(`Unknown spell provider reference '${spellRef}'`);
            }
        }
        if (JSON.stringify(previous) === JSON.stringify(assignments)) return false;
        await core.metadata.setCharacter(character.id, ASSIGNMENTS_METADATA_KEY, { version: 2, assignments });
        forgetPolicies(character.id);
        if (syncClient) await syncAfterSave(player, character.id);
        dependencies.emit?.("hmp:spells:assignments", { ...contextPayload(player, null, context, character), assignments });
        return true;
    }

    function providerList(resource?: string): HmpSpellProviderInfo[] {
        return [...runtimeProviders.values()]
            .filter((provider) => !resource || provider.resource === resource)
            .map((provider) => ({ ...provider, spells: provider.spells.map((spell) => ({ ...spell })) }));
    }

    function resolveProviderSpell(spellRef: string) {
        return resolveProvidedSpell(spellRef, providerList());
    }

    async function setSlot(player: P, rawLoadout: number, rawSlot: number, rawSpellRef: string | null, context = {}): Promise<boolean> {
        const loadout = Number(rawLoadout);
        const slot = Number(rawSlot);
        if (!Number.isSafeInteger(loadout) || loadout < 0 || loadout > 3) throw new TypeError("loadout must be an integer from 0 to 3");
        if (!Number.isSafeInteger(slot) || slot < 0 || slot > 3) throw new TypeError("slot must be an integer from 0 to 3");
        const spellRef = rawSpellRef === null ? null : normalizeSlotSpellId(rawSpellRef);
        if (rawSpellRef !== null && (!spellRef || !resolveProviderSpell(spellRef))) throw new TypeError(`Unknown spell provider reference '${rawSpellRef}'`);
        const character = activeCharacter(player);
        if (!character) throw new Error("No character is active");
        const current = ownerCheck(player);
        dependencies.flushClientLoadouts?.(Number(player.id));
        return enqueue(character.id, async () => {
            const assignments = await readAssignmentsForCharacter(character.id) || [
                [null, null, null, null], [null, null, null, null],
                [null, null, null, null], [null, null, null, null],
            ];
            if (!current()) throw characterChanged();
            if (assignments[loadout][slot] === spellRef) return false;
            const next = cloneLoadoutAssignments(assignments);
            next[loadout][slot] = spellRef;
            return saveAssignments(player, character, next, context, true);
        });
    }

    async function lookup(player: P) {
        if (stopped) throw new Error("hmp-spells is stopped");
        const character = activeCharacter(player);
        const [groups, entitlements, assignments] = await Promise.all([
            core.groups.effective(player),
            character ? core.metadata.getCharacter(character.id, METADATA_KEY).then(sanitizeEntitlements) : Promise.resolve({ spells: [], bonusLoadouts: null }),
            character ? readAssignmentsForCharacter(character.id) : Promise.resolve(null),
        ]);
        const policy = evaluateRules(allRules(), groups, entitlements, lockTable());
        // An active character owns its count instead of inheriting the previous character's perks.
        if (character && policy.bonusLoadouts === null) policy.bonusLoadouts = 0;
        return { player, character, groups, entitlements, assignments, providers: providerList(), policy };
    }

    // Each player's policy as last resolved, for the session and character it was resolved in. A cast report reads it
    // here instead of from the database; a sync, which follows every group, grant, rule, provider and definition
    // change, resolves it again.
    const resolved = new Map<number, { sessionKey: string; characterId: number | null; at: number; value: ReturnType<typeof lookup> }>();

    function sessionKey(player: P | number): string | null {
        const session = core.sessions.get(player);
        if (!session) return null;
        const key = ("sessionId" in session ? session.sessionId : undefined) ?? session.connectedAt;
        return typeof key === "string" && key.length > 0 ? key : null;
    }

    // A player id can survive both a character switch and a reconnect while a read is pending. Asked by id: a player who
    // left meanwhile cannot be passed to another resource.
    function ownerCheck(player: P): () => boolean {
        const id = Number(player.id);
        const key = sessionKey(id);
        const characterId = core.characters.active(id)?.id;
        return () => !stopped && key !== null && sessionKey(id) === key && core.characters.active(id)?.id === characterId;
    }

    function resolve(player: P): ReturnType<typeof lookup> {
        const value = lookup(player);
        const id = Number(player?.id);
        if (!Number.isSafeInteger(id)) return value;
        const key = sessionKey(player);
        if (!key) {
            resolved.delete(id);
            return value;
        }
        const entry = { sessionKey: key, characterId: activeCharacter(player)?.id ?? null, at: now(), value };
        resolved.set(id, entry);
        value.catch(() => { if (resolved.get(id) === entry) resolved.delete(id); });
        return value;
    }

    function currentPolicy(player: P): ReturnType<typeof lookup> {
        const kept = resolved.get(Number(player?.id));
        if (kept && now() - kept.at < POLICY_TTL_MS && kept.sessionKey === sessionKey(player)
            && kept.characterId === (activeCharacter(player)?.id ?? null)) return kept.value;
        return resolve(player);
    }

    function forgetPolicies(characterId: number): void {
        for (const [id, entry] of resolved) if (entry.characterId === characterId) resolved.delete(id);
    }

    // hmp-core creates the session only after an awaited database round-trip, so playerConnect and the
    // world-readiness events always arrive first. hmp:session:ready re-syncs moments later, so treat a
    // session-less player as not-yet rather than as the failure it would otherwise be logged as.
    //
    // The client applies whatever arrives last, so of the refreshes under way only the newest is sent: an older, slower
    // one would unlock a revoked spell again, or the spells of a character the player has left.
    const syncing = new Map<number, () => boolean>();
    async function sync(player: P) {
        const id = Number(player.id);
        if (!core.sessions.isReady(player)) { syncing.delete(id); return null; }
        const current = ownerCheck(player);
        syncing.set(id, current);
        // Taken before the read, which may miss a save that ends during it.
        const assignmentsRevision = clientRevisions.get(id) ?? 0;
        try {
            const resolution = await resolve(player);
            if (syncing.get(id) !== current || !current()) return null;
            player.emit("hmp-spells:policy", JSON.stringify({
                ...resolution.policy,
                characterId: resolution.character?.id ?? null,
                assignments: resolution.assignments,
                assignmentsRevision,
                providers: resolution.providers,
                // The client listens for these spells' incantations only while the server does.
                speech: config.speech.enabled,
            }));
            synced.add(id);
            return resolution.policy;
        } finally {
            if (syncing.get(id) === current) syncing.delete(id);
        }
    }

    // A retry sees the saved value and makes no change, so this call still owes its event.
    async function syncAfterSave(player: P, characterId: number): Promise<void> {
        try { await sync(player); }
        catch (error) {
            dependencies.warn?.(`Could not sync spell policy after saving character ${characterId}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    // For changes that wait for nobody: a player whose policy cannot be read now keeps the one they have.
    function refreshAll(): void {
        syncAll().catch((error) => { dependencies.warn?.(`Could not refresh spell policies: ${error instanceof Error ? error.message : String(error)}`); });
    }

    async function syncAll(): Promise<number> {
        const results = await Promise.all(dependencies.players().map(sync));
        return results.filter(Boolean).length;
    }

    function contextPayload(player: P, spell: string | null, context: { resource?: string; actor?: P; reason?: string } = {}, character = activeCharacter(player)) {
        return { player, character, spell, resource: context.resource || "unknown", actor: context.actor || null, reason: String(context.reason || "").slice(0, 500) };
    }

    /** Why a change whose `ownerCheck` no longer holds is refused. */
    function characterChanged(): Error {
        if (stopped) return new Error("hmp-spells is stopped");
        return Object.assign(new Error("The character changed before its spells were saved"), { code: CHARACTER_CHANGED });
    }

    // A character's grants, and its loadout slots, are each one value read, changed and written whole, so the changes of one
    // character run one after another.
    function enqueue<T>(characterId: number, work: () => Promise<T>): Promise<T> {
        const result = (changes.get(characterId) || Promise.resolve()).then(work);
        const settled = result.then(() => undefined, () => undefined);
        changes.set(characterId, settled);
        void settled.then(() => { if (changes.get(characterId) === settled) changes.delete(characterId); });
        return result;
    }

    // `save` writes to the character the change began with, and refuses once the player is on another.
    function change<T>(player: P, work: (save: (value: HmpSpellEntitlements) => Promise<void>, character: ReturnType<typeof activeCharacter>) => Promise<T>): Promise<T> {
        const character = activeCharacter(player);
        const current = ownerCheck(player);
        async function save(value: HmpSpellEntitlements): Promise<void> {
            if (!character) throw new Error("No character is active");
            if (!current()) throw characterChanged();
            await core.metadata.setCharacter(character.id, METADATA_KEY, { version: 1, spells: [...value.spells].sort(), ...(value.bonusLoadouts === null ? {} : { bonusLoadouts: value.bonusLoadouts }) });
            if (current()) await syncAfterSave(player, character.id);
        }
        if (!character) return work(save, character);
        return enqueue(character.id, async () => {
            if (!current()) throw characterChanged();
            return work(save, character);
        });
    }

    async function grant(player: P, rawSpell: string, context = {}): Promise<boolean> {
        const spell = catalog.resolve(rawSpell);
        if (!spell) throw new TypeError(`Unknown spell '${rawSpell}'`);
        return change(player, async (save, character) => {
            const value = await read(player);
            if (value.spells.includes(spell)) return false;
            value.spells.push(spell);
            await save(value);
            dependencies.emit?.("hmp:spells:granted", contextPayload(player, spell, context, character));
            return true;
        });
    }

    async function revoke(player: P, rawSpell: string, context = {}): Promise<boolean> {
        const spell = catalog.resolve(rawSpell);
        if (!spell) throw new TypeError(`Unknown spell '${rawSpell}'`);
        return change(player, async (save, character) => {
            const value = await read(player);
            if (!value.spells.includes(spell)) return false;
            value.spells = value.spells.filter((entry) => entry !== spell);
            await save(value);
            dependencies.emit?.("hmp:spells:revoked", contextPayload(player, spell, context, character));
            return true;
        });
    }

    async function clear(player: P, context = {}): Promise<number> {
        return change(player, async (save, character) => {
            const value = await read(player);
            if (!value.spells.length) return 0;
            const count = value.spells.length;
            value.spells = [];
            await save(value);
            dependencies.emit?.("hmp:spells:cleared", { ...contextPayload(player, null, context, character), count });
            return count;
        });
    }

    async function setLoadouts(player: P, rawCount: number, context = {}): Promise<boolean> {
        const count = Number(rawCount);
        if (!Number.isSafeInteger(count) || count < 0 || count > 3) throw new TypeError("bonusLoadouts must be an integer from 0 to 3");
        return change(player, async (save, character) => {
            const value = await read(player);
            if (value.bonusLoadouts === count) return false;
            value.bonusLoadouts = count;
            await save(value);
            dependencies.emit?.("hmp:spells:loadouts", { ...contextPayload(player, null, context, character), bonusLoadouts: count, managed: true });
            return true;
        });
    }

    async function unmanageLoadouts(player: P, context = {}): Promise<boolean> {
        return change(player, async (save, character) => {
            const value = await read(player);
            if (value.bonusLoadouts === null) return false;
            value.bonusLoadouts = null;
            await save(value);
            dependencies.emit?.("hmp:spells:loadouts", { ...contextPayload(player, null, context, character), bonusLoadouts: null, managed: false });
            return true;
        });
    }

    function unregister(id: string, resource: string): boolean {
        const removed = runtimeRules.delete(ruleKey(String(resource), String(id)));
        if (removed && !stopped) refreshAll();
        return removed;
    }

    function register(rawRule: HmpSpellRule): () => boolean {
        if (stopped) throw new Error("hmp-spells is stopped");
        const rule = normalizeRule(rawRule, runtimeRules.size, rawRule.resource, catalog.resolve);
        const key = ruleKey(rule.resource, rule.id);
        if (runtimeRules.has(key)) throw new Error(`Spell rule '${rule.id}' is already registered by '${rule.resource}'`);
        runtimeRules.set(key, rule);
        refreshAll();
        let active = true;
        return () => {
            if (!active) return false;
            active = false;
            return unregister(rule.id, rule.resource);
        };
    }

    function clearRules(resource: string): number {
        let count = 0;
        for (const [key, rule] of runtimeRules) if (rule.resource === resource) { runtimeRules.delete(key); count++; }
        if (count && !stopped) refreshAll();
        return count;
    }

    function unregisterProvider(id: string, resource: string): boolean {
        const provider = runtimeProviders.get(String(id));
        if (!provider || provider.resource !== String(resource)) return false;
        runtimeProviders.delete(provider.id);
        if (!stopped) refreshAll();
        return true;
    }

    function registerProvider(rawProvider: HmpSpellProviderDefinition): () => boolean {
        if (stopped) throw new Error("hmp-spells is stopped");
        const provider = normalizeProvider(rawProvider);
        if (runtimeProviders.has(provider.id)) throw new Error(`Spell provider '${provider.id}' is already registered`);
        runtimeProviders.set(provider.id, provider);
        refreshAll();
        let active = true;
        return () => {
            if (!active) return false;
            active = false;
            return unregisterProvider(provider.id, provider.resource);
        };
    }

    function clearProviders(resource: string): number {
        let count = 0;
        for (const provider of [...runtimeProviders.values()]) {
            if (provider.resource !== resource) continue;
            runtimeProviders.delete(provider.id);
            count++;
        }
        if (count && !stopped) refreshAll();
        return count;
    }

    function definitionInfo(definition: HogwartsMpSpellDefinitionInfo): HmpDefinedSpellInfo {
        const { id, base, lock, name, description, icon, incantation, stats, parts } = definition;
        return {
            id, resource: definitionOwners.get(id.toLowerCase())?.resource ?? null, base, lock, name, description, icon, incantation, stats: { ...stats }, parts: { ...parts },
            // Absent on a host older than the field.
            needsTarget: definition.needsTarget ?? null, category: definition.category ?? null, record: definition.record ?? null,
        };
    }

    function dropDefinition(entry: { id: string; lock: string }): void {
        definitionOwners.delete(entry.id.toLowerCase());
        try { host?.remove(entry.id); }
        catch (_) { /* gone already */ }
        retiredLocks.add(entry.lock);
    }

    function unregisterDefinition(id: string, resource: string): boolean {
        const owned = definitionOwners.get(String(id).toLowerCase());
        if (!owned || owned.resource !== String(resource)) return false;
        dropDefinition(owned);
        if (!stopped) refreshAll();
        return true;
    }

    function registerDefinition(rawDefinition: HmpDefinedSpell): () => boolean {
        if (stopped) throw new Error("hmp-spells is stopped");
        if (!host) throw new Error("Spell definitions need a HogwartsMP host with Spells.define");
        const { resource, ...definition } = normalizeDefinition(rawDefinition, "spell definition", rawDefinition?.resource);
        const owner = definitionOwners.get(definition.id.toLowerCase());
        // The host replaces a spell of the same id, which would take it from whoever defined it.
        if (owner || host.get(definition.id)) throw new Error(`Spell '${definition.id}' is already defined${owner ? ` by '${owner.resource}'` : ""}`);
        let stored: HogwartsMpSpellDefinitionInfo;
        try { stored = host.define(definition); }
        catch (error) {
            // A host that takes these fields refused something else, which the stripped retry would only hide.
            const older = withoutNewerFields(definition);
            if (!older.dropped.length || dependencies.newerDefinitionFields?.() || hostDefinitions().some(storedWithNewerFields)
                || !refusesNewerField(error, older)) throw error;
            stored = host.define(older.definition);
            // The host stored it as one that takes them: the refusal was about the value, so the spell is refused.
            if (storedWithNewerFields(stored)) {
                try { host.remove(stored.id); }
                catch (_) { /* gone already */ }
                throw error;
            }
            dependencies.warn?.(`Defined spell '${definition.id}' without ${older.dropped.join(", ")}, which this host refused: ${error instanceof Error ? error.message : String(error)}`);
        }
        definitionOwners.set(stored.id.toLowerCase(), { id: stored.id, resource, lock: stored.lock });
        retiredLocks.delete(stored.lock);
        refreshAll();
        let active = true;
        return () => {
            if (!active) return false;
            active = false;
            return unregisterDefinition(stored.id, resource);
        };
    }

    function clearDefinitions(resource: string): number {
        const owned = [...definitionOwners.values()].filter((entry) => entry.resource === resource);
        for (const entry of owned) dropDefinition(entry);
        if (owned.length && !stopped) refreshAll();
        return owned.length;
    }

    // One lesson per player at a time, as a client runs one at once. A result counts only for the
    // offer it answers: the client can skip the lesson itself, never learn a spell it wasn't offered.
    type PendingLesson = { token: number; lesson: HmpSpellLesson; character: NonNullable<ReturnType<typeof activeCharacter>>; context: { resource?: string; actor?: P; reason?: string } };
    const pendingLessons = new Map<number, PendingLesson>();
    let lessonTokens = 0;

    function settleLesson(player: P, pending: PendingLesson, status: string, failure: string | null, granted: boolean): void {
        dependencies.emit?.("hmp:spells:lesson", { ...contextPayload(player, pending.lesson.spell, pending.context, pending.character), lesson: pending.lesson.id, status, failure, granted });
    }

    async function offerLesson(player: P, rawId: string, context = {}): Promise<boolean> {
        if (stopped) throw new Error("hmp-spells is stopped");
        const lesson = config.lessons.find((entry) => entry.id === String(rawId));
        if (!lesson) throw new TypeError(`Unknown spell lesson '${rawId}'`);
        const character = activeCharacter(player);
        if (!character) throw new Error("No character is active");
        const id = Number(player.id);
        if (pendingLessons.has(id)) return false;
        const { policy } = await resolve(player);
        // Checked again, as another offer may have landed while the policy resolved.
        if (policy.unlockSpells.includes(lesson.spell) || pendingLessons.has(id)) return false;
        const token = ++lessonTokens;
        pendingLessons.set(id, { token, lesson, character, context });
        player.emit("hmp-spells:lesson", JSON.stringify({ token, id: lesson.id, lesson: lesson.lesson }));
        return true;
    }

    function cancelLesson(player: P): boolean {
        const pending = pendingLessons.get(Number(player.id));
        if (!pending) return false;
        pendingLessons.delete(Number(player.id));
        player.emit("hmp-spells:lesson-cancel", JSON.stringify({ token: pending.token }));
        settleLesson(player, pending, "cancelled", "withdrawn", false);
        return true;
    }

    async function acceptLessonResult(player: P, result: { token?: unknown; status?: unknown; reason?: unknown }): Promise<boolean> {
        const pending = pendingLessons.get(Number(player.id));
        if (!pending || Number(result.token) !== pending.token) return false;
        pendingLessons.delete(Number(player.id));
        const status = result.status === "completed" || result.status === "cancelled" ? result.status : "failed";
        // The offer was for one character; finishing after a switch teaches the new one nothing.
        if (status === "completed" && activeCharacter(player)?.id !== pending.character.id) {
            settleLesson(player, pending, "failed", "character-changed", false);
            return false;
        }
        let granted = false;
        if (status === "completed") {
            try { granted = await grant(player, pending.lesson.spell, pending.context); }
            catch (error) {
                // The switch came while the grant was being saved: the lesson still has to end.
                if (!error || typeof error !== "object" || (error as { code?: unknown }).code !== CHARACTER_CHANGED) throw error;
                settleLesson(player, pending, "failed", "character-changed", false);
                return false;
            }
        }
        settleLesson(player, pending, status, status === "completed" ? null : String(result.reason || status).slice(0, 100), granted);
        return granted;
    }

    // A block names a game spell by its record (DA_<name>SpellRecord or its path); a short name is that record here.
    function castBlocked(player: P, spell: string): boolean {
        return casting.isBlocked(player, spell) || (!spell.startsWith("/") && casting.isBlocked(player, `DA_${spell}SpellRecord`));
    }

    // The host doesn't say whether castRecord waits out the game's cooldown: the server's copy is checked here, at once
    // and by the path's spell folder too.
    function castCoolingDown(player: P, spell: string): boolean {
        const name = spell.startsWith("/") ? (/\/Spells\/([^/]+)\//i.exec(spell)?.[1] ?? "") : spell;
        return cooldowns.coolingDown(player, spell, name, false);
    }

    // The server's word, not the player's: the game's own spell by record path or short name, or "Nox" to put out
    // Lumos. Nothing but Nox is sent to a locked player, nor a spell a block names or a server cooldown covers.
    function castRecord(player: P, rawSpell: string): boolean {
        if (stopped) throw new Error("hmp-spells is stopped");
        const spell = String(rawSpell ?? "").trim();
        if (!/^(?:[A-Za-z][A-Za-z0-9_]{1,63}|\/[A-Za-z0-9_/.-]{1,299})$/.test(spell)) throw new TypeError("spell must be a short name or a record path");
        if (spell.toLowerCase() !== "nox" && (casting.isLocked(player) || castBlocked(player, spell) || castCoolingDown(player, spell))) return false;
        if (spell.toLowerCase() === "nox") sendingNox(player);
        player.emit("hmp-spells:cast-record", JSON.stringify({ spell }));
        return true;
    }

    // The game's own cooldowns are the client's: the spells it can have running are the ones its loadouts slot and
    // the defined spells its policy unlocks.
    async function clearCooldowns(player: P, options: HmpSpellCooldownOptions): Promise<number> {
        const { assignments, policy } = await resolve(player);
        const spells: string[] = [];
        for (const spellRef of assignments?.flat() ?? []) {
            const spell = spellRef ? resolveProviderSpell(spellRef) : null;
            if (spell?.kind === "native" && spell.nativeName) spells.push(spell.nativeName);
        }
        for (const definition of hostDefinitions()) if (policy.unlockSpells.includes(definition.lock)) spells.push(definition.id);
        // The stored ones first, so the owner's own are ended there too.
        await cooldowns.load(player);
        return cooldowns.clear(player, options?.resource, spells);
    }

    return Object.freeze({
        catalog,
        // The network handler acknowledges this save separately. Replaying all slots here would
        // run SlotSpellFromCode while the native menu is open, replaying sound/UI side effects.
        acceptClientAssignments,
        policy: Object.freeze({ resolve, sync, syncAll }),
        currentPolicy,
        forgetPolicies,
        rules: Object.freeze({
            register, unregister, clear: clearRules,
            list: (resource?: string) => [...runtimeRules.values()].filter((rule) => !resource || rule.resource === resource).map((rule) => ({ ...rule })),
            refresh: syncAll,
        }),
        providers: Object.freeze({
            register: registerProvider,
            unregister: unregisterProvider,
            clear: clearProviders,
            get: (id: string) => providerList().find((provider) => provider.id === id) || null,
            list: providerList,
            resolve: resolveProviderSpell,
        }),
        definitions: Object.freeze({
            supported: () => !!host,
            register: registerDefinition,
            unregister: unregisterDefinition,
            clear: clearDefinitions,
            get(id: string) {
                const definition = host?.get(String(id));
                return definition ? definitionInfo(definition) : null;
            },
            list: (resource?: string) => hostDefinitions().map(definitionInfo).filter((definition) => !resource || definition.resource === resource),
        }),
        grants: Object.freeze({ list: async (player: P) => (await read(player)).spells, grant, revoke, clear }),
        lessons: Object.freeze({
            list: () => config.lessons.map((lesson) => ({ ...lesson, lesson: { ...lesson.lesson } })),
            offer: offerLesson,
            cancel: cancelLesson,
        }),
        acceptLessonResult,
        // A character's cooldowns outlive a rejoin; a player's without one do not.
        forgetPlayer: (player: P) => { resolved.delete(Number(player.id)); clientRevisions.delete(Number(player.id)); pendingLessons.delete(Number(player.id)); noxSent.delete(Number(player.id)); casting.forget(player); cooldowns.forget(player); },
        noxPending,
        syncCasting: casting.sync,
        cooldown: cooldowns.set, clearCooldowns, coolingDown: cooldowns.coolingDown, loadCooldowns: cooldowns.load, syncCooldowns: cooldowns.sync, releaseCooldowns: cooldowns.release, castRecord,
        casting: Object.freeze({
            enabled: casting.enabled, lock: casting.lock, unlock: casting.unlock, clear: casting.clear,
            list: casting.list, isLocked: casting.isLocked, state: casting.state,
            block: casting.block, unblock: casting.unblock, blocks: casting.blocks, isBlocked: casting.isBlocked,
        }),
        loadouts: Object.freeze({
            get: async (player: P) => (await read(player)).bonusLoadouts,
            set: setLoadouts,
            unmanage: unmanageLoadouts,
            getAssignments: readAssignments,
            setAssignments,
            setSlot,
        }),
        status: () => ({ state: stopped ? "stopped" as const : "ready" as const, catalogSize: catalog.list().length, configuredRules: config.rules.length, runtimeRules: runtimeRules.size, providers: runtimeProviders.size, definitions: definitionOwners.size, syncedPlayers: synced.size, castingLocks: casting.count(), uptimeMs: now() - startedAt }),
        stop: () => {
            stopped = true; syncing.clear(); synced.clear(); resolved.clear(); runtimeRules.clear(); runtimeProviders.clear();
            for (const entry of [...definitionOwners.values()]) dropDefinition(entry);
            retiredLocks.clear(); pendingLessons.clear(); casting.stop(); cooldowns.stop();
        },
    });
}

export = { createSpellService, sanitizeEntitlements, ASSIGNMENTS_METADATA_KEY, METADATA_KEY };
