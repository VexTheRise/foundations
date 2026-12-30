import assert = require("node:assert");
import fs = require("node:fs");
import os = require("node:os");
import path = require("node:path");
import libConfig = require("../../hmp-lib/server/config");
import catalogModule = require("../shared/catalog");
import configModule = require("../server/config");
import policyModule = require("../server/policy");
import serviceModule = require("../server/service");
import cooldownsModule = require("../server/cooldowns");
import loadoutSavesModule = require("../server/loadout-saves");
import clientModule = require("../client/service");
import loadoutsModule = require("../shared/loadouts");
import providersModule = require("../shared/providers");
import type { HmpSpellCooldown, HmpSpellLoadoutAssignments, HmpSpellPlayer, HmpSpellRule } from "../types";

const { catalog } = catalogModule;
const { normalizeDefinition, normalizeLesson, normalizeRule, loadConfig } = configModule;
const { evaluateRules, ALL_LOCKS } = policyModule;
const { createSpellService, ASSIGNMENTS_METADATA_KEY, METADATA_KEY } = serviceModule;
const { createCooldowns } = cooldownsModule;
const { createLoadoutSaves } = loadoutSavesModule;
const { createSpellClient } = clientModule;
const { cloneLoadoutAssignments, normalizeLoadoutAssignments, normalizeSlotSpellId } = loadoutsModule;
const { normalizeProvider, resolveProvidedSpell } = providersModule;
// The casting lock and target check as a fresh config has them.
const CAST_DEFAULTS = {
    fizzleRefusedCasts: true,
    castingLock: { enabled: true, aim: true, whileDowned: false, whileHeldBy: [] as string[], putOutLumos: false },
    castTargets: { enabled: false, maxDistance: 8000, rangeSlack: 500 },
};
const SPEECH_OFF = { enabled: false, cast: true, maxPerSecond: 2 };

// Loads an owner config through the real hmp-lib loader. Each case gets its own directory because
// config.load goes through require(), which would otherwise serve the first file from cache.
function configOf(root: string, name: string, ...rules: unknown[]) {
    const cwd = path.join(root, name);
    fs.mkdirSync(path.join(cwd, "data"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "data", "hmp-spells.json"), JSON.stringify({ rules }));
    const config = loadConfig({ config: libConfig } as never, { env: {}, cwd });
    return evaluateRules(config.rules, [], { spells: [], bonusLoadouts: null });
}

// The host's server Spells: a defined spell runs a player spell's class and locks as Spell_<id>.
function fakeHost() {
    const table: HogwartsMpSpellDefinitionInfo[] = [];
    const removed: string[] = [];
    const find = (id: string) => table.findIndex((entry) => entry.id.toLowerCase() === String(id).toLowerCase());
    return {
        removed,
        define(input: HogwartsMpSpellDefinitionInput): HogwartsMpSpellDefinitionInfo {
            if (!["Confringo", "Depulso", "Glacius"].includes(input.base)) throw new TypeError(`Spells.define: base '${input.base}' is not a player spell`);
            const stored = { id: input.id, base: input.base, lock: `Spell_${input.id}`, name: input.name || input.id, description: input.description || "", icon: input.icon || null, incantation: input.incantation || null, stats: { ...input.stats }, parts: { ...input.parts }, needsTarget: input.needsTarget ?? null, category: input.category ?? null, record: input.record ?? null };
            const index = find(input.id);
            if (index >= 0) table[index] = stored;
            else table.push(stored);
            return stored;
        },
        remove(id: string): boolean {
            const index = find(id);
            if (index < 0) return false;
            removed.push(table[index].id);
            table.splice(index, 1);
            return true;
        },
        get: (id: string) => table[find(id)] ?? null,
        list: () => table.map((entry) => ({ ...entry })),
    };
}

async function run(): Promise<void> {
    assert.strictEqual(catalog.resolve("incendio"), "Spell_Incendio");
    assert.strictEqual(catalog.resolve("Bombarda"), "Spell_Expulso");
    assert.strictEqual(catalog.resolve("Spell_Custom_Test"), "Spell_Custom_Test");
    assert.strictEqual(catalog.resolve("not-a-spell"), null);
    assert.ok(catalog.list("lev").some((spell) => spell.name === "Levioso"));
    assert.strictEqual(normalizeSlotSpellId("/MyMod/Spells/DA_Fireball.DA_Fireball"), "record:/MyMod/Spells/DA_Fireball.DA_Fireball");
    assert.strictEqual(normalizeSlotSpellId("  MyMod_Fireball  "), "native:MyMod_Fireball");
    assert.strictEqual(normalizeSlotSpellId("/Game/Spells/DA_BossKiller.DA_BossKiller"), null);
    assert.strictEqual(normalizeSlotSpellId("/MyMod/Spells/DA_A.DA_B"), null);
    assert.strictEqual(normalizeSlotSpellId("bad spell id"), null);
    for (const name of ["_CustomSpell", "A".repeat(64), "A".repeat(65), "A".repeat(100)]) {
        const ref = `native:${name}`;
        assert.strictEqual(normalizeSlotSpellId(name), ref);
        assert.strictEqual(normalizeSlotSpellId(ref), ref, "normalization must be idempotent for every accepted gameplay name");
        assert.strictEqual(resolveProvidedSpell(ref, [])?.nativeName, name);
        const slots = [[name, null, null, null], [null, null, null, null], [null, null, null, null], [null, null, null, null]];
        const normalized = normalizeLoadoutAssignments(slots);
        assert.deepStrictEqual(normalizeLoadoutAssignments(normalized), normalized);
    }
    for (const name of ["", "A".repeat(101), "bad-name", "bad.name", "bad name"]) {
        assert.strictEqual(normalizeSlotSpellId(name), null);
        assert.strictEqual(normalizeSlotSpellId(`native:${name}`), null);
    }
    assert.strictEqual(normalizeSlotSpellId(`custom:${"A".repeat(65)}`), null, "provider-local ids retain their separate limit");

    const rules: HmpSpellRule[] = [
        normalizeRule({ id: "starter", resource: "test", priority: 1000, action: "allow", spells: ["Lumos", "Accio"], bonusLoadouts: 1 }, 0),
        normalizeRule({ id: "restricted", resource: "test", priority: 500, action: "deny", spells: ["Accio"] }, 1),
        normalizeRule({ id: "auror", resource: "test", priority: 100, action: "allow", spells: ["Accio", "Stupefy"], match: { groups: [{ key: "job:auror", minimumGrade: 2 }] } }, 2),
    ];
    const guest = evaluateRules(rules, [], { spells: [], bonusLoadouts: null });
    assert.deepStrictEqual(guest.unlockSpells, ["Spell_Lumos"]);
    assert.strictEqual(guest.bonusLoadouts, 1);
    const auror = evaluateRules(rules, [{ key: "job:auror", grade: 2 }], { spells: ["Spell_Incendio"], bonusLoadouts: 2 });
    assert.deepStrictEqual(auror.unlockSpells, ["Spell_Accio", "Spell_Incendio", "Spell_Lumos", "Spell_Stupefy"]);
    assert.strictEqual(auror.bonusLoadouts, 2);
    // Authoritative both ways: every catalog spell the rules don't allow is named for re-locking, and
    // the two sides never overlap. A denied spell must be revoked, not merely left out.
    assert.deepStrictEqual(guest.lockSpells, ALL_LOCKS.filter((lockId) => lockId !== "Spell_Lumos").sort());
    assert.ok(guest.lockSpells.includes("Spell_Accio"), "a deny rule must actively re-lock, not just withhold");
    assert.ok(guest.lockSpells.includes("Spell_Protego"), "nothing is exempt — vanilla defaults are stated by config, not hardcoded");
    assert.ok(!auror.lockSpells.some((lockId) => auror.unlockSpells.includes(lockId)), "a spell must never be granted and revoked at once");
    // The shipped default must not re-lock what the freeride boot just opened — re-locking
    // Spell_AimMode would silently take right-click aim away on a stock server.
    const shipped = loadConfig({ config: { load: (_path: string, o: { defaults: unknown }) => o.defaults } } as never, { env: {}, cwd: "." });
    const baseline = evaluateRules(shipped.rules, [], { spells: [], bonusLoadouts: null });
    for (const lockId of ["Spell_Protego", "Spell_Stupefy", "Spell_AimMode"]) {
        assert.ok(!baseline.lockSpells.includes(lockId), `default config re-locks ${lockId}`);
    }
    assert.deepStrictEqual(shipped.definitions, [], "the default defines no spells");
    assert.deepStrictEqual(shipped.lessons, [], "and offers no lessons");
    // ...and neither must an owner's own config file: config.load replaces arrays wholesale, so
    // stating `rules` drops the baseline and the policy revokes right-click aim and Stupefy.
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "hmp-spells-config-"));
    try {
        const owner = configOf(temp, "starter", { id: "starter", priority: 1000, action: "allow", spells: ["Lumos", "Revelio", "Accio", "Levioso", "Incendio"] });
        for (const lockId of ["Spell_Protego", "Spell_Stupefy", "Spell_AimMode"]) {
            assert.ok(!owner.lockSpells.includes(lockId), `an owner config stating its own rules re-locks ${lockId}`);
        }
        assert.ok(owner.unlockSpells.includes("Spell_Lumos"), "the owner's own rules still apply");
        // The baseline is restored, not enforced — a deny at or below priority 900 still takes it away.
        const wandless = configOf(temp, "wandless", { id: "wandless", priority: 100, action: "deny", spells: ["Protego"] });
        assert.ok(wandless.lockSpells.includes("Spell_Protego"), "an explicit deny must still beat the restored baseline");
        assert.ok(!wandless.lockSpells.includes("Spell_AimMode"), "denying one baseline spell must not drop the others");
        // A rule may name a configured spell by id; the host defines it only once the service starts.
        const definedCwd = path.join(temp, "defined");
        fs.mkdirSync(path.join(definedCwd, "data"), { recursive: true });
        fs.writeFileSync(path.join(definedCwd, "data", "hmp-spells.json"), JSON.stringify({
            definitions: [{ id: "Firestorm", base: "Confringo", stats: { damage: 40 } }],
            rules: [{ id: "fire", priority: 1000, action: "allow", spells: ["firestorm"] }],
            lessons: [{ id: "FirestormLesson", spell: "Firestorm", lesson: { title: "Firestorm", look: "Incendio" } }],
        }));
        const definedConfig = loadConfig({ config: libConfig } as never, { env: {}, cwd: definedCwd });
        assert.deepStrictEqual(definedConfig.definitions, [{ id: "Firestorm", resource: "hmp-spells", base: "Confringo", stats: { damage: 40 } }]);
        assert.deepStrictEqual(definedConfig.rules.find((rule) => rule.id === "fire")?.spells, ["Spell_Firestorm"]);
        assert.deepStrictEqual(definedConfig.lessons, [{ id: "FirestormLesson", spell: "Spell_Firestorm", lesson: { title: "Firestorm", look: "Incendio" } }]);
    }
    finally {
        fs.rmSync(temp, { recursive: true, force: true });
    }

    assert.throws(() => normalizeRule({ id: "bad", resource: "x", priority: 1, action: "allow", spells: ["Typo"] }, 0), /unknown spell/);
    assert.throws(() => normalizeRule({ id: "bad", resource: "x", priority: 1, action: "deny", bonusLoadouts: 1 }, 0), /only valid on allow/);
    assert.strictEqual(normalizeLoadoutAssignments([["Lumos"]]), null);
    assert.deepStrictEqual(normalizeLoadoutAssignments([
        ["/MyMod/Spells/DA_Fireball.DA_Fireball", null, null, null], [null, null, null, null],
        [null, null, null, null], [null, null, null, null],
    ])?.[0][0], "record:/MyMod/Spells/DA_Fireball.DA_Fireball");

    const testProvider = normalizeProvider({
        id: "kingsley", resource: "hmp-kingsley", label: "Kingsley",
        spells: [{ id: "fireball", label: "Fireball", kind: "record", recordPath: "/MyMod/Spells/DA_Fireball.DA_Fireball" }],
    });
    assert.strictEqual(resolveProvidedSpell("kingsley:fireball", [testProvider])?.recordPath, "/MyMod/Spells/DA_Fireball.DA_Fireball");
    assert.throws(() => normalizeProvider({ id: "record", resource: "test", spells: [{ id: "x", label: "x", kind: "record", recordPath: "/MyMod/Spells/DA_Fireball.DA_Fireball" }] }), /reserved/);

    const savedAssignments: HmpSpellLoadoutAssignments = [
        ["native:Lumos", "native:Accio", null, "native:Incendio"],
        ["native:Levioso", "native:Confringo", "native:Disillusionment", null],
        [null, null, null, null],
        ["native:Reparo", null, null, null],
    ];

    const player = { id: 7, nickname: "Test", emitted: [] as Array<{ name: string; payload: unknown }>, emit(name: string, payload?: unknown) { this.emitted.push({ name, payload }); } };
    const metadata = new Map<string, unknown>();
    const emitted: Array<{ name: string; args: unknown[] }> = [];
    let activeCharacterId = 42;
    let hasActiveCharacter = true;
    let sessionReady = true;
    let effectiveCalls = 0;
    const session = { playerId: 7, sessionId: "test" };
    const core = {
        sessions: { isReady: () => sessionReady, get: () => sessionReady ? { ...session } : null },
        characters: { active: () => hasActiveCharacter ? ({ id: activeCharacterId, accountId: 1, slot: 1, name: "Test", status: "active", createdAt: "", updatedAt: "", deletedAt: null }) : null },
        groups: { effective: async () => { effectiveCalls++; return [{ scope: "character", key: "job:auror", grade: 2, metadata: {} }]; } },
        metadata: {
            getCharacter: async (id: number, key: string) => metadata.get(`${id}:${key}`),
            setCharacter: async (id: number, key: string, value: unknown) => { metadata.set(`${id}:${key}`, value); return value; },
        },
    };
    const service = createSpellService({
        core: core as never,
        config: { command: "spells", enableCommands: true, adminGroups: [], rules, definitions: [], lessons: [], maxCastReportsPerSecond: 12, ...CAST_DEFAULTS, speech: SPEECH_OFF },
        players: () => [player], emit: (name, ...args) => emitted.push({ name, args }),
    });

    // hmp-core creates its session after an awaited database round-trip, so playerConnect and the
    // world-readiness events all beat it. Syncing then must be a quiet no-op, not a logged failure.
    sessionReady = false;
    const callsBeforeSession = effectiveCalls;
    assert.strictEqual(await service.policy.sync(player), null, "a session-less sync must not resolve a policy");
    assert.strictEqual(player.emitted.length, 0, "a session-less sync must not emit a policy");
    assert.strictEqual(await service.policy.syncAll(), 0, "syncAll must count only the players it actually synced");
    assert.strictEqual(effectiveCalls, callsBeforeSession, "a session-less sync must not reach hmp-core at all");
    sessionReady = true;
    assert.ok(await service.policy.sync(player), "the same sync resolves once the session is ready");
    assert.strictEqual(await service.policy.syncAll(), 1);

    assert.strictEqual(await service.grants.grant(player, "Incendio", { resource: "test" }), true);
    assert.deepStrictEqual(await service.grants.list(player), ["Spell_Incendio"]);
    assert.deepStrictEqual(metadata.get(`42:${METADATA_KEY}`), { version: 1, spells: ["Spell_Incendio"] });
    assert.strictEqual(await service.loadouts.set(player, 3, { resource: "test" }), true);
    assert.strictEqual(await service.loadouts.get(player), 3);
    assert.strictEqual(await service.loadouts.getAssignments(player), null);
    assert.strictEqual(await service.loadouts.setAssignments(player, savedAssignments, { resource: "test" }), true);
    assert.strictEqual(player.emitted.at(-1)?.name, "hmp-spells:policy");
    assert.deepStrictEqual(JSON.parse(String(player.emitted.at(-1)?.payload)).assignments, savedAssignments);
    assert.deepStrictEqual(await service.loadouts.getAssignments(player), savedAssignments);
    assert.deepStrictEqual(metadata.get(`42:${ASSIGNMENTS_METADATA_KEY}`), { version: 2, assignments: savedAssignments });
    const disposeProvider = service.providers.register(testProvider);
    assert.strictEqual(service.providers.resolve("kingsley:fireball")?.kind, "record");
    assert.strictEqual(await service.loadouts.setSlot(player, 0, 2, "kingsley:fireball", { resource: "test" }), true);
    assert.strictEqual((await service.loadouts.getAssignments(player))?.[0][2], "kingsley:fireball");
    assert.strictEqual(disposeProvider(), true);
    assert.strictEqual(await service.loadouts.setAssignments(player, savedAssignments), true);
    assert.strictEqual(await service.loadouts.setAssignments(player, savedAssignments), false);
    await assert.rejects(() => service.loadouts.setAssignments(player, [
        ["bad spell id", null, null, null], [null, null, null, null],
        [null, null, null, null], [null, null, null, null],
    ]), /four loadouts/);
    activeCharacterId = 43;
    assert.strictEqual(await service.loadouts.getAssignments(player), null);
    activeCharacterId = 42;
    assert.deepStrictEqual(await service.loadouts.getAssignments(player), savedAssignments);
    assert.strictEqual(await service.loadouts.unmanage(player), true);
    assert.strictEqual(await service.loadouts.get(player), null);
    // An unlock sticks on the client, so the pushed policy has to NAME the revoked lock; dropping it
    // from unlockSpells cannot take the spell back on its own.
    const pushed = () => JSON.parse(String(player.emitted.at(-1)?.payload));
    const grantedPolicy = pushed();
    assert.ok(grantedPolicy.unlockSpells.includes("Spell_Incendio"));
    assert.ok(!grantedPolicy.lockSpells.includes("Spell_Incendio"));
    assert.strictEqual(await service.grants.revoke(player, "Incendio"), true);
    const revokedPolicy = pushed();
    assert.ok(!revokedPolicy.unlockSpells.includes("Spell_Incendio"));
    assert.ok(revokedPolicy.lockSpells.includes("Spell_Incendio"), "a revoke must name the lock");
    await service.policy.sync(player);
    assert.ok(pushed().lockSpells.includes("Spell_Incendio"),
        "a revoke must keep being re-asserted on every sync, not fire once");
    assert.strictEqual(await service.grants.grant(player, "Incendio", { resource: "test" }), true);
    assert.ok(!pushed().lockSpells.includes("Spell_Incendio"), "re-granting must clear the revoke");
    assert.strictEqual(await service.grants.revoke(player, "Incendio"), true);
    // Changes sent together all count, the loadout number stored beside the spells included.
    assert.deepStrictEqual(await Promise.all([service.grants.grant(player, "Incendio"), service.grants.grant(player, "Expulso"), service.loadouts.set(player, 1)]), [true, true, true]);
    assert.deepStrictEqual(await service.grants.list(player), ["Spell_Expulso", "Spell_Incendio"], "grants made together overwrote each other");
    assert.strictEqual(await service.loadouts.get(player), 1);
    await Promise.all([service.grants.clear(player), service.loadouts.set(player, 3)]);
    assert.deepStrictEqual(metadata.get(`42:${METADATA_KEY}`), { version: 1, spells: [], bonusLoadouts: 3 });
    assert.ok(emitted.some((event) => event.name === "hmp:spells:granted"));
    assert.ok(emitted.some((event) => event.name === "hmp:spells:revoked"));
    const dispose = service.rules.register({ id: "runtime", resource: "hmp-dueling", priority: 50, action: "allow", spells: ["Crucio"] });
    await service.rules.refresh();
    assert.ok((await service.policy.resolve(player)).policy.unlockSpells.includes("Spell_Crucio"));
    assert.strictEqual(dispose(), true);
    assert.strictEqual(service.rules.list().length, 0);
    assert.ok(player.emitted.some((event) => event.name === "hmp-spells:policy"));

    const policies: Array<{ ids: string[]; loadouts: number | undefined; relock: string[] | undefined }> = [];
    const serverEvents: Array<{ name: string; payload: unknown }> = [];
    const nativeAssignments: HmpSpellLoadoutAssignments = [
        [null, null, null, null],
        [null, null, null, null],
        [null, null, null, null],
        [null, null, null, null],
    ];
    let activeLoadout = 0;
    let slotWrites = 0;
    const assignmentEventFlags: boolean[] = [];
    let assignmentListener: ((event: { source: "api" }) => boolean) | undefined;
    const recordCasts: string[] = [];
    const clientLogs: string[] = [];
    let running: HmpSpellCooldown[] = [];
    let nativeCasts = 0;
    const client = createSpellClient({
        events: { emitServer: (name, payload) => serverEvents.push({ name, payload }) },
        spells: {
            setPolicy: (ids, loadouts, relock) => policies.push({ ids, loadouts, relock }),
            currentLoadout: () => activeLoadout,
            loadout: (index = activeLoadout) => ({ index, current: activeLoadout, source: "quick-actions", slots: [...nativeAssignments[index]] }),
            setLoadoutSlot: (slot, spellName, index = activeLoadout, emitAssignmentEvent = true) => {
                slotWrites++;
                assignmentEventFlags.push(emitAssignmentEvent);
                nativeAssignments[index][slot] = spellName;
                if (emitAssignmentEvent) assignmentListener?.({ source: "api" });
                return true;
            },
            cast: (slot) => { nativeCasts++; return { accepted: true, slot, spellName: "Lumos", reason: null }; },
            castRecord: (path) => { recordCasts.push(path); return { accepted: true, slot: -1, spellName: path, reason: null }; },
            cooldowns: () => running,
        },
        log: (message) => clientLogs.push(message),
        debug: (message) => clientLogs.push(message),
    });
    assignmentListener = client.importNativeAssignments;
    assert.deepStrictEqual(serverEvents.map((event) => event.name), ["hmp-spells:ready"]);
    client.apply({ unlockSpells: ["Spell_Lumos", "invalid"], bonusLoadouts: 2, characterId: 42, assignments: savedAssignments, providers: [testProvider] });
    assert.deepStrictEqual(policies[0], { ids: ["Spell_Lumos"], loadouts: 2, relock: [] });
    assert.deepStrictEqual(nativeAssignments, [
        ["Lumos", "Accio", null, "Incendio"], ["Levioso", "Confringo", "Disillusionment", null],
        [null, null, null, null], ["Reparo", null, null, null],
    ]);
    assert.strictEqual(slotWrites, 16);
    assert.ok(assignmentEventFlags.every((flag) => !flag));
    assert.ok(clientLogs.some((message) => message.includes("loaded 7 Foundations assignment(s) for character 42")));
    assert.deepStrictEqual(serverEvents.map((event) => event.name), ["hmp-spells:ready"]);
    const serverUpdatedAssignments = cloneLoadoutAssignments(savedAssignments);
    serverUpdatedAssignments[2][1] = "native:Lumos";
    client.apply({ unlockSpells: ["Spell_Lumos"], bonusLoadouts: 2, characterId: 42, assignments: serverUpdatedAssignments, providers: [testProvider] });
    assert.strictEqual(assignmentEventFlags.slice(-16).filter(Boolean).length, 1);
    assert.strictEqual(client.loadout(2)?.slots[1], "native:Lumos");
    assert.deepStrictEqual(serverEvents.map((event) => event.name), ["hmp-spells:ready"]);
    nativeAssignments[0][1] = "Incendio"; // native mutation cannot overwrite Foundations state
    assert.strictEqual(client.loadout(0)?.slots[1], "native:Accio");
    activeLoadout = 1;
    assert.strictEqual(client.setLoadoutSlot(2, "native:Accio", 1), true);
    assert.strictEqual(assignmentEventFlags.at(-1), true);
    assert.strictEqual(JSON.parse(String(serverEvents.at(-1)?.payload)).assignments[1][2], "native:Accio");
    assert.strictEqual(client.loadout()?.slots[0], "native:Levioso");
    assert.strictEqual(client.cast(0).accepted, true);
    activeLoadout = 0;
    assert.strictEqual(client.setLoadoutSlot(0, "kingsley:fireball", 0), true);
    assert.strictEqual(assignmentEventFlags.at(-1), true);
    assert.strictEqual(nativeAssignments[0][0], null);
    nativeAssignments[0][3] = "Confringo";
    assert.strictEqual(client.importNativeAssignments({ source: "native-menu" }), true);
    assert.strictEqual(client.loadout(0)?.slots[0], "kingsley:fireball");
    assert.strictEqual(client.loadout(0)?.slots[3], "native:Confringo");
    const eventsBeforeCharacterSwitch = assignmentEventFlags.filter(Boolean).length;
    const assignmentsBeforeCharacterSwitch = client.status().assignments;
    client.apply({ unlockSpells: [], bonusLoadouts: null, characterId: 43, assignments: savedAssignments, providers: [testProvider] });
    assert.strictEqual(assignmentEventFlags.filter(Boolean).length, eventsBeforeCharacterSwitch);
    client.apply({ unlockSpells: ["Spell_Lumos"], bonusLoadouts: 2, characterId: 42, assignments: assignmentsBeforeCharacterSwitch, providers: [testProvider] });
    assert.strictEqual(client.cast(0).accepted, true);
    assert.deepStrictEqual(recordCasts, ["/MyMod/Spells/DA_Fireball.DA_Fireball"]);
    assert.strictEqual(recordCasts.length, 1, "restoration and native-menu imports must not cast records automatically");
    client.reportCast("/Game/Spells/Lumos/DA_LumosSpellRecord.DA_LumosSpellRecord");
    assert.strictEqual(JSON.parse(String(serverEvents.at(-1)?.payload)).name, "Lumos");
    client.reportStop("/Game/Spells/Lumos/DA_LumosSpellRecord.DA_LumosSpellRecord");
    assert.deepStrictEqual([serverEvents.at(-1)?.name, JSON.parse(String(serverEvents.at(-1)?.payload)).name], ["hmp-spells:stopped", "Lumos"]);

    // Reproduce Kingsley -> empty character -> Kingsley through both real services. Only the
    // game mutation/event is simulated here; this does not verify installation of the native hook.
    nativeAssignments[0][0] = "Expulso"; // Bombarda's native gameplay name
    assert.strictEqual(client.importNativeAssignments({ source: "native-menu" }), true);
    const submission = JSON.parse(String(serverEvents.at(-1)?.payload));
    assert.strictEqual(submission.characterId, 42);
    assert.strictEqual(submission.assignments[0][0], "native:Expulso");
    // Policy refreshes that earlier rule changes started finish first.
    await new Promise((resolve) => setImmediate(resolve));
    const repliesBeforeSave = player.emitted.length;
    const writesBeforeSave = slotWrites;
    const policyWritesBeforeSave = policies.length;
    await service.acceptClientAssignments(player, core.characters.active() as never, submission.assignments);
    assert.strictEqual(player.emitted.length, repliesBeforeSave, "client assignment save must not echo a policy/slot replay");
    assert.strictEqual(emitted.at(-1)?.name, "hmp:spells:assignments", "other server resources still receive the assignment event");
    client.acknowledgeAssignments(submission);
    assert.strictEqual(slotWrites, writesBeforeSave, "saving a native menu assignment must not rewrite any slots");
    assert.strictEqual(policies.length, policyWritesBeforeSave, "saving a native menu assignment must not reapply unlock policy");
    assert.strictEqual(client.status().assignmentsDirty, false);
    const storedKingsley = JSON.stringify(metadata.get(`42:${ASSIGNMENTS_METADATA_KEY}`));
    const submissionsBeforeSwitch = serverEvents.filter((event) => event.name === "hmp-spells:assignments").length;
    activeCharacterId = 43;
    await service.policy.sync(player);
    client.apply(player.emitted.at(-1)?.payload);
    assert.ok(nativeAssignments.flat().every((spell) => spell === null));
    assert.strictEqual(JSON.stringify(metadata.get(`42:${ASSIGNMENTS_METADATA_KEY}`)), storedKingsley);
    assert.strictEqual(metadata.has(`43:${ASSIGNMENTS_METADATA_KEY}`), false);
    activeCharacterId = 42;
    // Only a spell the character is allowed comes back to the bar; a revoked one stays hidden.
    await service.grants.grant(player, "Expulso", { resource: "test" });
    await service.policy.sync(player);
    client.apply(player.emitted.at(-1)?.payload);
    assert.strictEqual(nativeAssignments[0][0], "Expulso");
    assert.strictEqual(client.loadout(0)?.slots[0], "native:Expulso");
    assert.strictEqual(serverEvents.filter((event) => event.name === "hmp-spells:assignments").length, submissionsBeforeSwitch);

    // Counts must cross the same server-policy -> client boundary as assignments. No configured
    // count rule: four loadouts -> unset character (one) -> original character (four).
    const countRules: HmpSpellRule[] = [];
    const counts = createSpellService({
        core: core as never,
        config: { command: "spells", enableCommands: true, adminGroups: [], rules: countRules, definitions: [], lessons: [], maxCastReportsPerSecond: 12, ...CAST_DEFAULTS, speech: SPEECH_OFF },
        players: () => [player],
    });
    await counts.loadouts.set(player, 3);
    client.apply(player.emitted.at(-1)?.payload);
    assert.strictEqual(policies.at(-1)?.loadouts, 3);
    const originalEntitlements = JSON.stringify(metadata.get(`42:${METADATA_KEY}`));
    activeCharacterId = 43;
    await counts.policy.sync(player);
    client.apply(player.emitted.at(-1)?.payload);
    assert.strictEqual(policies.at(-1)?.loadouts, 0, "unset active character must have one base loadout, not inherit native perks");
    assert.strictEqual(await counts.loadouts.get(player), null, "default must not create an explicit character override");
    assert.strictEqual(metadata.has(`43:${METADATA_KEY}`), false);
    assert.strictEqual(JSON.stringify(metadata.get(`42:${METADATA_KEY}`)), originalEntitlements);
    activeCharacterId = 42;
    await counts.policy.sync(player);
    client.apply(player.emitted.at(-1)?.payload);
    assert.strictEqual(policies.at(-1)?.loadouts, 3);
    countRules.push(normalizeRule({ id: "bonus", resource: "test", priority: 1000, action: "allow", bonusLoadouts: 2 }, 0));
    assert.strictEqual((await counts.policy.resolve(player)).policy.bonusLoadouts, 3, "character override wins over rules");
    await counts.loadouts.set(player, 0);
    assert.strictEqual((await counts.policy.resolve(player)).policy.bonusLoadouts, 0, "explicit zero also wins over rules");
    await counts.loadouts.unmanage(player);
    assert.strictEqual((await counts.policy.resolve(player)).policy.bonusLoadouts, 2, "clearing override falls back to rules");
    countRules.length = 0;
    await counts.policy.sync(player);
    client.apply(player.emitted.at(-1)?.payload);
    assert.strictEqual(policies.at(-1)?.loadouts, 0, "without a rule, clearing override falls back to one base loadout");
    hasActiveCharacter = false;
    await counts.policy.sync(player);
    client.apply(player.emitted.at(-1)?.payload);
    assert.strictEqual(policies.at(-1)?.loadouts, -1, "no active character retains the unmanaged lifecycle state");
    hasActiveCharacter = true;
    counts.stop();

    // Server-defined spells join the catalog, the policy's lock table, grants, rules and slots by id.
    assert.throws(() => normalizeDefinition({ id: "Fs", base: "Confringo" }, "definition", "test"), /3-32 characters/);
    assert.throws(() => normalizeDefinition({ id: "Bombarda", base: "Confringo" }, "definition", "test"), /already names a spell/, "a game name would resolve to Spell_Expulso");
    assert.throws(() => normalizeDefinition({ id: "Firestorm", base: "Confringo", stats: { damage: "40" } }, "definition", "test"), /finite numbers/);
    // The newer fields pass through as given; the host checks the rest.
    const shadow = { id: "Shadowbolt", base: "Confringo", category: "darkArts" as const, needsTarget: false, record: "/MyMod/Spells/DA_Shadow.DA_Shadow", stats: { outOfCombatCooldownRate: 1 }, parts: { projectile: "none", onHit: "/Game/VFX/NS_Shadow" } };
    assert.deepStrictEqual(normalizeDefinition(shadow, "definition", "test"), { ...shadow, resource: "test" });
    assert.throws(() => normalizeDefinition({ ...shadow, category: "dark" }, "definition", "test"), /category must be one of/);
    assert.throws(() => normalizeDefinition({ ...shadow, needsTarget: "no" }, "definition", "test"), /needsTarget must be true or false/);
    assert.throws(() => normalizeDefinition({ ...shadow, record: 5 }, "definition", "test"), /record must be a string/);
    const host = fakeHost();
    host.define({ id: "Mend", base: "Depulso" }); // another resource's, straight through the host
    const definedRules: HmpSpellRule[] = [];
    const defined = createSpellService({
        core: core as never,
        config: { command: "spells", enableCommands: true, adminGroups: [], rules: definedRules, definitions: [], lessons: [], maxCastReportsPerSecond: 12, ...CAST_DEFAULTS, speech: SPEECH_OFF },
        definitions: host,
        players: () => [player],
    });
    activeCharacterId = 44;
    const definedPolicy = async () => (await defined.policy.resolve(player)).policy;
    assert.strictEqual(defined.definitions.supported(), true);
    const disposeFirestorm = defined.definitions.register({ id: "Firestorm", resource: "hmp-quests", base: "Confringo", stats: { damage: 40 } });
    assert.throws(() => defined.definitions.register({ id: "firestorm", resource: "other", base: "Glacius" }), /already defined by 'hmp-quests'/);
    assert.throws(() => defined.definitions.register({ id: "Mend", resource: "other", base: "Glacius" }), /already defined$/, "a spell defined outside hmp-spells is not taken over");
    assert.throws(() => defined.definitions.register({ id: "Icebolt", resource: "other", base: "Typo" }), /not a player spell/);
    assert.strictEqual(defined.catalog.resolve("firestorm"), "Spell_Firestorm");
    assert.strictEqual(defined.catalog.resolve("Mend"), "Spell_Mend");
    assert.ok(defined.catalog.list("fire").some((spell) => spell.name === "Firestorm"));
    assert.deepStrictEqual(defined.definitions.list("hmp-quests").map((definition) => definition.id), ["Firestorm"]);
    assert.strictEqual(defined.definitions.get("MEND")?.resource, null);
    assert.ok((await definedPolicy()).lockSpells.includes("Spell_Firestorm"), "a defined spell starts locked, like a fresh character's");
    assert.strictEqual(await defined.grants.grant(player, "firestorm"), true);
    assert.deepStrictEqual(await defined.grants.list(player), ["Spell_Firestorm"]);
    assert.ok((await definedPolicy()).unlockSpells.includes("Spell_Firestorm"));
    assert.strictEqual(await defined.grants.revoke(player, "Firestorm"), true);
    assert.ok((await definedPolicy()).lockSpells.includes("Spell_Firestorm"), "a revoke must name a defined spell's lock too");
    const disposeAuror = defined.rules.register({ id: "auror-fire", resource: "hmp-ministry", priority: 500, action: "allow", spells: ["Firestorm"], match: { groups: [{ key: "job:auror", minimumGrade: 2 }] } });
    assert.ok((await definedPolicy()).unlockSpells.includes("Spell_Firestorm"), "a group rule takes a defined spell by id");
    disposeAuror();
    definedRules.push(normalizeRule({ id: "all", resource: "test", priority: 1000, action: "allow", spells: "*" }, 0));
    assert.ok((await definedPolicy()).unlockSpells.includes("Spell_Mend"), "'*' covers every defined spell");
    definedRules.length = 0;
    assert.strictEqual(await defined.loadouts.setSlot(player, 0, 0, "Firestorm"), true);
    assert.strictEqual((await defined.loadouts.getAssignments(player))?.[0][0], "native:Firestorm", "a defined spell slots by its id");
    assert.strictEqual(disposeFirestorm(), true);
    assert.strictEqual(disposeFirestorm(), false);
    assert.strictEqual(defined.catalog.resolve("Firestorm"), null);
    assert.ok((await definedPolicy()).lockSpells.includes("Spell_Firestorm"), "connected clients keep a removed spell, so it stays re-locked");
    defined.definitions.register({ id: "Frostfire", resource: "hmp-quests", base: "Confringo", parts: { onHit: "Glacius" } });
    assert.deepStrictEqual([defined.definitions.get("Frostfire")?.category, defined.definitions.get("Frostfire")?.record], [null, null], "unset newer fields read as the base's");
    defined.definitions.register({ ...shadow, resource: "hmp-quests" });
    const stored = defined.definitions.get("shadowbolt");
    assert.deepStrictEqual([stored?.category, stored?.needsTarget, stored?.record, stored?.stats.outOfCombatCooldownRate, stored?.parts.projectile], ["darkArts", false, shadow.record, 1, "none"], "the newer fields reach the host");
    assert.strictEqual(defined.definitions.clear("hmp-quests"), 2);
    defined.definitions.register({ id: "Icebolt", resource: "hmp-spells", base: "Glacius" });
    assert.strictEqual(defined.status().definitions, 1);
    defined.stop();
    assert.deepStrictEqual(host.removed, ["Firestorm", "Frostfire", "Shadowbolt", "Icebolt"], "stopping removes what hmp-spells defined, never another resource's");
    assert.ok(host.get("Mend"));
    // A host without Spells.define keeps the game's own spells and refuses a definition.
    const older = createSpellService({
        core: core as never,
        config: { command: "spells", enableCommands: true, adminGroups: [], rules: [], definitions: [], lessons: [], maxCastReportsPerSecond: 12, ...CAST_DEFAULTS, speech: SPEECH_OFF },
        players: () => [player],
    });
    assert.strictEqual(older.definitions.supported(), false);
    assert.throws(() => older.definitions.register({ id: "Firestorm", resource: "x", base: "Confringo" }), /need a HogwartsMP host with Spells\.define/);
    assert.deepStrictEqual(older.definitions.list(), []);
    assert.strictEqual(older.catalog.resolve("Firestorm"), null);
    older.stop();
    // A 1.10-1.15 host's stored definition has no needsTarget, category or record.
    // It throws on a field it doesn't know; the spell is defined again without the newer ones, with a warning.
    const legacyHost = fakeHost();
    const legacyWarnings: string[] = [];
    const legacyDefine = (input: HogwartsMpSpellDefinitionInput) => {
        if (input.category !== undefined) throw new TypeError("Spells.define: unknown key 'category'");
        if (input.stats?.outOfCombatCooldownRate !== undefined) throw new TypeError("Spells.define: unknown stat 'outOfCombatCooldownRate'");
        const part = Object.entries(input.parts ?? {}).find(([, value]) => value === "none" || String(value).startsWith("/"));
        if (part) throw new TypeError(`Spells.define: ${part[0]} '${part[1]}' is not a player spell`);
        const { needsTarget: _target, category: _category, record: _record, ...stored } = legacyHost.define(input);
        return stored as HogwartsMpSpellDefinitionInfo;
    };
    const legacy = createSpellService({
        core: core as never,
        config: { command: "spells", enableCommands: true, adminGroups: [], rules: [], definitions: [], lessons: [], maxCastReportsPerSecond: 12, ...CAST_DEFAULTS, speech: SPEECH_OFF },
        warn: (message) => legacyWarnings.push(message),
        definitions: {
            ...legacyHost, define: legacyDefine,
            get: (id: string) => { const entry = legacyHost.get(id); if (!entry) return null; const { needsTarget, category, record, ...rest } = entry; return rest; },
            list: () => legacyHost.list().map(({ needsTarget, category, record, ...rest }) => rest as HogwartsMpSpellDefinitionInfo),
        },
        players: () => [player],
    });
    legacy.definitions.register({ id: "Firestorm", resource: "x", base: "Confringo" });
    assert.deepStrictEqual([legacy.definitions.get("Firestorm")?.needsTarget, legacy.definitions.get("Firestorm")?.category, legacy.definitions.get("Firestorm")?.record], [null, null, null]);
    assert.deepStrictEqual(legacyWarnings, [], "a definition the old host knows is defined as it was");
    legacy.definitions.register({ ...shadow, resource: "x" });
    const kept = legacyHost.get("Shadowbolt");
    assert.deepStrictEqual([kept?.category, kept?.needsTarget, kept?.record, kept?.stats, kept?.parts], [null, null, shadow.record, {}, {}], "record stays; the newer fields go");
    assert.strictEqual(legacyWarnings.length, 1);
    assert.match(legacyWarnings[0], /Shadowbolt' without category, needsTarget, stats\.outOfCombatCooldownRate, parts\.projectile, parts\.onHit, which this host refused/);
    assert.throws(() => legacy.definitions.register({ id: "Icebolt", resource: "x", base: "Typo", category: "force" }), /not a player spell/, "a definition the stripped retry can't save still throws");
    assert.throws(() => legacy.definitions.register({ id: "Icebolt", resource: "x", base: "Typo" }), /not a player spell/, "nothing to strip, the host's error stands");
    legacy.stop();
    // A refusal about something else is never retried: not on a host that takes the fields, nor one that names no
    // field the retry would drop.
    for (const takesNewer of [true, false]) {
        const currentHost = fakeHost();
        const currentWarnings: string[] = [];
        const current = createSpellService({
            core: core as never,
            config: { command: "spells", enableCommands: true, adminGroups: [], rules: [], definitions: [], lessons: [], maxCastReportsPerSecond: 12, ...CAST_DEFAULTS, speech: SPEECH_OFF },
            warn: (message) => currentWarnings.push(message),
            newerDefinitionFields: () => takesNewer,
            definitions: {
                ...currentHost,
                define: (input: HogwartsMpSpellDefinitionInput) => {
                    if (input.parts?.projectile === "FiendFyre") throw new TypeError(`Spells.define: projectile 'FiendFyre' is not a player spell (or "none", or an asset path)`);
                    return currentHost.define(input);
                },
            },
            players: () => [player],
        });
        assert.throws(() => current.definitions.register({ id: "Hellfire", resource: "x", base: "Confringo", category: "darkArts", parts: { projectile: "FiendFyre", muzzle: "none" } }), /'FiendFyre' is not a player spell/);
        assert.strictEqual(currentHost.get("Hellfire"), null, "it does not go live without its newer fields");
        assert.deepStrictEqual(currentWarnings, []);
        current.stop();
    }

    // A host that stores a definition in the 1.18 shape takes the newer fields, even when nothing else shows it yet: a
    // refused value among them refuses the spell, rather than defining it without them.
    const shapedHost = fakeHost();
    const shapedWarnings: string[] = [];
    const shaped = createSpellService({
        core: core as never,
        config: { command: "spells", enableCommands: true, adminGroups: [], rules: [], definitions: [], lessons: [], maxCastReportsPerSecond: 12, ...CAST_DEFAULTS, speech: SPEECH_OFF },
        warn: (message) => shapedWarnings.push(message),
        newerDefinitionFields: () => false,
        definitions: {
            ...shapedHost,
            define: (input: HogwartsMpSpellDefinitionInput) => {
                if (input.parts?.muzzle?.startsWith("/")) throw new TypeError(`Spells.define: muzzle '${input.parts.muzzle}' is not an effect asset`);
                return shapedHost.define(input);
            },
        },
        players: () => [],
    });
    assert.throws(() => shaped.definitions.register({ id: "Sparkler", resource: "x", base: "Confringo", category: "utility", parts: { muzzle: "/Game/Typo/NS_Spark" } }), /is not an effect asset/);
    assert.deepStrictEqual([shapedHost.get("Sparkler"), shapedHost.removed], [null, ["Sparkler"]], "the stripped one does not stay");
    shaped.definitions.register({ id: "Moonbeam", resource: "x", base: "Glacius", category: "utility" });
    assert.throws(() => shaped.definitions.register({ id: "Sparkler", resource: "x", base: "Confringo", parts: { muzzle: "/Game/Typo/NS_Spark" } }), /is not an effect asset/);
    assert.deepStrictEqual(shapedHost.removed, ["Sparkler"], "a stored one in that shape keeps it from being tried at all");
    assert.deepStrictEqual(shapedWarnings, []);
    shaped.stop();

    // A lesson gates a grant: only the pending offer's own completed result grants its spell, and
    // only to the character it was offered to.
    assert.throws(() => normalizeLesson({ id: "bad id", spell: "Lumos", lesson: { title: "Lumos" } }, "lesson", catalog.resolve), /letters, digits/);
    assert.throws(() => normalizeLesson({ id: "Lesson", spell: "Typo", lesson: { title: "Typo" } }, "lesson", catalog.resolve), /unknown spell/);
    assert.throws(() => normalizeLesson({ id: "Lesson", spell: "Lumos", lesson: { look: "Lumos" } }, "lesson", catalog.resolve), /title/);
    const fireLesson = normalizeLesson({ id: "FirestormLesson", spell: "Spell_Firestorm", lesson: { title: "Firestorm", look: "Incendio", chaser: null } }, "lesson", catalog.resolve);
    const outcomes: Array<Record<string, unknown>> = [];
    const teacher = createSpellService({
        core: core as never,
        config: { command: "spells", enableCommands: true, adminGroups: [], rules: [], definitions: [], lessons: [fireLesson], maxCastReportsPerSecond: 12, ...CAST_DEFAULTS, speech: SPEECH_OFF },
        players: () => [player],
        emit: (name, payload) => { if (name === "hmp:spells:lesson") outcomes.push(payload as Record<string, unknown>); },
    });
    activeCharacterId = 45;
    const offerLesson = async (context = {}) => {
        assert.strictEqual(await teacher.lessons.offer(player, "FirestormLesson", context), true);
        assert.strictEqual(player.emitted.at(-1)?.name, "hmp-spells:lesson");
        return JSON.parse(String(player.emitted.at(-1)?.payload)) as { token: number; id: string; lesson: unknown };
    };
    await assert.rejects(() => teacher.lessons.offer(player, "Nope"), /Unknown spell lesson/);
    const offered = await offerLesson({ resource: "hmp-quests", reason: "met the fire tutor" });
    assert.deepStrictEqual(offered.lesson, fireLesson.lesson, "the client gets the lesson to define");
    assert.strictEqual(await teacher.lessons.offer(player, "FirestormLesson"), false, "one lesson pending at a time");
    assert.strictEqual(await teacher.acceptLessonResult(player, { token: offered.token + 1, status: "completed" }), false, "a result answers only its own offer");
    assert.strictEqual(await teacher.acceptLessonResult(player, { token: offered.token, status: "completed" }), true);
    assert.deepStrictEqual(await teacher.grants.list(player), ["Spell_Firestorm"]);
    assert.deepStrictEqual(outcomes.at(-1), { ...outcomes.at(-1), lesson: "FirestormLesson", spell: "Spell_Firestorm", status: "completed", failure: null, granted: true, resource: "hmp-quests", reason: "met the fire tutor" });
    assert.strictEqual(await teacher.acceptLessonResult(player, { token: offered.token, status: "completed" }), false, "a settled offer cannot be replayed");
    assert.strictEqual(await teacher.lessons.offer(player, "FirestormLesson"), false, "an unlocked spell needs no lesson");
    await teacher.grants.revoke(player, "Spell_Firestorm");
    const failed = await offerLesson();
    assert.strictEqual(await teacher.acceptLessonResult(player, { token: failed.token, status: "failed", reason: "unsupported" }), false);
    assert.deepStrictEqual([outcomes.at(-1)?.status, outcomes.at(-1)?.failure, outcomes.at(-1)?.granted], ["failed", "unsupported", false]);
    const switched = await offerLesson();
    activeCharacterId = 46;
    assert.strictEqual(await teacher.acceptLessonResult(player, { token: switched.token, status: "completed" }), false);
    assert.strictEqual(outcomes.at(-1)?.failure, "character-changed");
    activeCharacterId = 45;
    assert.deepStrictEqual(await teacher.grants.list(player), [], "a lesson finished on another character teaches nothing");
    const withdrawn = await offerLesson();
    assert.strictEqual(teacher.lessons.cancel(player), true);
    assert.deepStrictEqual([player.emitted.at(-1)?.name, JSON.parse(String(player.emitted.at(-1)?.payload)).token], ["hmp-spells:lesson-cancel", withdrawn.token]);
    assert.deepStrictEqual([outcomes.at(-1)?.status, outcomes.at(-1)?.failure], ["cancelled", "withdrawn"]);
    assert.strictEqual(teacher.lessons.cancel(player), false);
    assert.strictEqual(await teacher.acceptLessonResult(player, { token: withdrawn.token, status: "completed" }), false);
    await offerLesson();
    teacher.forgetPlayer(player);
    await offerLesson();
    teacher.stop();
    activeCharacterId = 42;

    // Modded gameplay names use the same native diamond and persist without a vanilla whitelist.
    const moddedName = `MyMod_${"A".repeat(94)}`;
    const nativeProvider = normalizeProvider({
        id: "my-mod", resource: "my-mod",
        spells: [{ id: "shield", label: "Shield", kind: "native", nativeName: moddedName }],
    });
    const moddedAssignments: HmpSpellLoadoutAssignments = [
        ["my-mod:shield", `native:${moddedName}`, null, null], [null, null, null, null],
        [null, null, null, null], [null, null, null, null],
    ];
    client.apply({ characterId: 42, assignments: moddedAssignments, providers: [nativeProvider] });
    assert.deepStrictEqual(nativeAssignments[0], [moddedName, moddedName, null, null]);
    assert.strictEqual(client.importNativeAssignments({ source: "native-menu" }), true);
    assert.strictEqual(client.loadout(0)?.slots[0], "my-mod:shield", "unchanged native cells retain named provider identities");
    const recordCastsBeforeRestore = recordCasts.length;
    client.apply({ characterId: 43, assignments: null });
    assert.ok(nativeAssignments.flat().every((spell) => spell === null));
    client.apply({ characterId: 42, assignments: moddedAssignments, providers: [nativeProvider] });
    assert.deepStrictEqual(nativeAssignments[0], [moddedName, moddedName, null, null]);
    assert.strictEqual(recordCasts.length, recordCastsBeforeRestore, "native modded spells must not use the record-casting workaround");
    client.apply({ characterId: 42, assignments: moddedAssignments, providers: [nativeProvider], lockSpells: ["Spell_Incendio", "bogus"] });
    assert.deepStrictEqual(policies.at(-1)?.relock, ["Spell_Incendio"], "revoked locks must reach the native enforcer, filtered");
    client.apply({ characterId: 42, assignments: moddedAssignments, providers: [nativeProvider] });
    assert.deepStrictEqual(policies.at(-1)?.relock, [], "a policy with no lockSpells must clear the revoke list, not keep the last one");

    // A revoke empties the spell's quick slots at once but keeps it saved, so lifting it restores them.
    const slotted: HmpSpellLoadoutAssignments = [
        ["native:Lumos", "native:Expulso", null, "native:Expulso"], [null, null, null, null],
        [null, null, null, null], ["native:Expulso", null, null, null],
    ];
    const allowExpulso = { characterId: 42, unlockSpells: ["Spell_Lumos", "Spell_Expulso"], assignments: slotted };
    client.apply(allowExpulso);
    assert.deepStrictEqual(nativeAssignments[0], ["Lumos", "Expulso", null, "Expulso"]);
    client.apply({ characterId: 42, unlockSpells: ["Spell_Lumos"], lockSpells: ["Spell_Expulso"], assignments: slotted });
    assert.deepStrictEqual(nativeAssignments[0], ["Lumos", null, null, null], "a revoked spell must leave every quick slot");
    assert.strictEqual(nativeAssignments[3][0], null, "a revoke must reach inactive loadouts too");
    assert.deepStrictEqual(client.loadout(0)?.slots, slotted[0], "the saved bar keeps a revoked spell");
    assert.strictEqual(client.importNativeAssignments({ source: "native-menu" }), true);
    assert.deepStrictEqual(client.loadout(0)?.slots, slotted[0], "a hidden cell must not import as a player clear");
    assert.strictEqual(client.setLoadoutSlot(2, "native:Expulso", 0), false, "a revoked spell cannot be slotted");
    assert.strictEqual(client.cast(1).accepted, false, "a hidden revoked spell cannot be cast by slot");
    client.apply(allowExpulso);
    assert.deepStrictEqual(nativeAssignments[0], ["Lumos", "Expulso", null, "Expulso"], "lifting the revoke restores its slots");
    assert.strictEqual(nativeAssignments[3][0], "Expulso");
    // A defined spell is outside the client catalog; its slot name and Spell_<id> lock still pair up.
    const definedSlots: HmpSpellLoadoutAssignments = [["native:Firestorm", null, null, null], [null, null, null, null], [null, null, null, null], [null, null, null, null]];
    client.apply({ characterId: 42, unlockSpells: ["Spell_Firestorm"], assignments: definedSlots });
    assert.strictEqual(nativeAssignments[0][0], "Firestorm");
    client.apply({ characterId: 42, lockSpells: ["Spell_Firestorm"], assignments: definedSlots });
    assert.strictEqual(nativeAssignments[0][0], null, "a revoked defined spell must leave its quick slots");
    assert.strictEqual(client.setLoadoutSlot(1, "Firestorm", 0), false);

    // Cooldowns line up with a loadout's slots by the gameplay name each projects, and cast() refuses
    // a press the game would ignore.
    const coolingSlots: HmpSpellLoadoutAssignments = [
        ["kingsley:fireball", "native:Accio", "native:Expulso", "native:Confringo"], [null, null, null, null],
        [null, null, null, null], ["native:Accio", null, null, null],
    ];
    client.apply({ characterId: 42, unlockSpells: ["Spell_Accio", "Spell_Confringo"], lockSpells: ["Spell_Expulso"], assignments: coolingSlots, providers: [testProvider] });
    running = [
        { spell: "Accio", remaining: 3, total: 6, paused: false },
        { spell: "Expulso", remaining: 2, total: 4, paused: false },
        { spell: "Confringo", remaining: -0.1, total: 8, paused: false },
    ];
    activeLoadout = 0;
    const accio = { spell: "Accio", remaining: 3, total: 6, paused: false };
    assert.deepStrictEqual(client.cooldowns(), [null, accio, null, null], "a record-only, revoked or finished slot has none");
    assert.deepStrictEqual(client.cooldowns(3), [accio, null, null, null]);
    assert.strictEqual(client.cooldowns(4), null);
    const nativeCastsBefore = nativeCasts;
    assert.deepStrictEqual(client.cast(1), { accepted: false, slot: 1, spellName: "native:Accio", reason: "spell 'native:Accio' is cooling down" });
    assert.strictEqual(nativeCasts, nativeCastsBefore);
    assert.strictEqual(client.cast(3).accepted, true, "a cooldown pushed below zero is over");
    running = [];
    assert.strictEqual(client.cast(1).accepted, true);

    // A host without SpellLearning.define can't run an offered lesson: it fails, and says so.
    const lastLessonReport = () => {
        const report = serverEvents.filter((event) => event.name === "hmp-spells:lesson-finished").at(-1);
        return report ? JSON.parse(String(report.payload)) : null;
    };
    assert.strictEqual(client.startLesson(JSON.stringify({ token: 1, id: "FirestormLesson", lesson: { title: "Firestorm" } })), false);
    assert.deepStrictEqual(lastLessonReport(), { token: 1, status: "failed", reason: "unsupported" });
    const learning: string[] = [];
    let defineResult: { ok: boolean; reason: string | null } = { ok: true, reason: null };
    let startResult: { started: boolean; requestId: number | null; reason: string | null } = { started: true, requestId: 9, reason: null };
    const learner = createSpellClient({
        events: { emitServer: (name, payload) => serverEvents.push({ name, payload }) },
        spells: {
            setPolicy() {}, currentLoadout: () => 0, loadout: () => null, setLoadoutSlot: () => true,
            cast: (slot) => ({ accepted: false, slot, spellName: null, reason: null }),
            castRecord: () => ({ accepted: false, slot: -1, spellName: null, reason: null }),
        },
        learning: {
            define: (id, lesson) => { learning.push(`define ${id} ${lesson.title}`); return defineResult; },
            undefine: (id) => { learning.push(`undefine ${id}`); return true; },
            start: (id) => { learning.push(`start ${id}`); return startResult; },
            cancel: (requestId) => { learning.push(`cancel ${requestId}`); return true; },
        },
    });
    assert.strictEqual(learner.startLesson(JSON.stringify({ token: 3, id: "FirestormLesson", lesson: { title: "Firestorm" } })), true);
    assert.deepStrictEqual(learning.splice(0), ["define FirestormLesson Firestorm", "start FirestormLesson"]);
    assert.strictEqual(learner.startLesson(JSON.stringify({ token: 4, id: "Other", lesson: { title: "Other" } })), false);
    assert.deepStrictEqual(lastLessonReport(), { token: 4, status: "failed", reason: "busy" }, "a client runs one lesson at a time");
    learner.lessonFinished({ requestId: 8, spell: "Revelio", status: "completed", reason: null });
    assert.strictEqual(lastLessonReport().token, 4, "a result for another request does not end this lesson");
    assert.strictEqual(learner.cancelLesson(JSON.stringify({ token: 99 })), false);
    assert.strictEqual(learner.cancelLesson(JSON.stringify({ token: 3 })), true);
    learner.lessonFinished({ requestId: 9, spell: "FirestormLesson", status: "cancelled", reason: "script-cancelled" });
    assert.deepStrictEqual(lastLessonReport(), { token: 3, status: "cancelled", reason: "script-cancelled" });
    assert.deepStrictEqual(learning.splice(0), ["cancel 9", "undefine FirestormLesson"], "a lesson is undefined once it ends");
    assert.strictEqual(learner.startLesson(JSON.stringify({ token: 5, id: "FirestormLesson", lesson: { title: "Firestorm" } })), true);
    learner.lessonFinished({ requestId: 9, spell: "FirestormLesson", status: "completed", reason: null });
    assert.deepStrictEqual(lastLessonReport(), { token: 5, status: "completed", reason: null });
    defineResult = { ok: false, reason: "stock-name" };
    assert.strictEqual(learner.startLesson(JSON.stringify({ token: 6, id: "Revelio", lesson: { title: "Revelio" } })), false);
    assert.deepStrictEqual(lastLessonReport(), { token: 6, status: "failed", reason: "stock-name" });
    defineResult = { ok: true, reason: null };
    startResult = { started: false, requestId: null, reason: "ui-busy" };
    learning.length = 0;
    assert.strictEqual(learner.startLesson(JSON.stringify({ token: 7, id: "FirestormLesson", lesson: { title: "Firestorm" } })), false);
    assert.deepStrictEqual(learning, ["define FirestormLesson Firestorm", "start FirestormLesson", "undefine FirestormLesson"]);
    assert.deepStrictEqual(lastLessonReport(), { token: 7, status: "failed", reason: "ui-busy" });
    // A host without Spells.cooldowns reports none, and leaves every press to the game.
    learner.apply({ characterId: 42, unlockSpells: ["Spell_Accio"], assignments: coolingSlots, providers: [testProvider] });
    assert.strictEqual(learner.cooldowns(), null);
    assert.deepStrictEqual(learner.cast(1), { accepted: false, slot: 1, spellName: "native:Accio", reason: null });
    learner.stop();
    client.stop();
    assert.deepStrictEqual(policies.at(-1), { ids: [], loadouts: -1, relock: [] });

    // Cooldowns: the host's goes on the spell bar, and the server keeps its own copy by character and owner.
    let clock = 10_000;
    const cooled: string[] = [];
    const cooler = { id: 9, nickname: "Cooler", emit() {}, setSpellCooldown: (spell: string, seconds: number) => { cooled.push(`${spell} ${seconds}`); } };
    const timedService = () => createSpellService<HmpSpellPlayer>({
        core: core as never,
        config: { command: "spells", enableCommands: true, adminGroups: [], rules: [], definitions: [], lessons: [], maxCastReportsPerSecond: 12, ...CAST_DEFAULTS, speech: SPEECH_OFF },
        players: () => [cooler], now: () => clock,
    });
    const timed = timedService();
    const arena = { resource: "hmp-arena" };
    const jail = { resource: "hmp-jail" };
    hasActiveCharacter = true;
    activeCharacterId = 51;
    assert.strictEqual(timed.cooldown(cooler, "Confringo", 10, arena), true);
    assert.deepStrictEqual(cooled.splice(0), ["Confringo 10"]);
    assert.throws(() => timed.cooldown(cooler, "", 1, arena), /1-64 characters/);
    assert.throws(() => timed.cooldown(cooler, "Confringo", 3601, arena), /0 to 3600/);
    assert.throws(() => timed.cooldown(cooler, "Confringo", 1, { resource: "bad resource" }), /resource is invalid/);
    assert.strictEqual(timed.coolingDown(cooler, "/Game/Spells/Confringo/DA_ConfringoSpellRecord", "confringo"), false, "a cast already on its way is let through");
    clock += 1000;
    assert.strictEqual(timed.coolingDown(cooler, "/Game/Spells/Confringo/DA_ConfringoSpellRecord", "confringo"), true);
    assert.strictEqual(timed.coolingDown(cooler, "/Game/Spells/Lumos/DA_LumosSpellRecord", "Lumos"), false);
    timed.cooldown(cooler, "Spell_Wingardium", 5, arena);
    clock += 1000;
    assert.strictEqual(timed.coolingDown(cooler, "/Game/Spells/Wingardium/DA_WingardiumSpellRecord", "Wingardium"), true, "a lock id matches the spell's name");
    timed.cooldown(cooler, "Spell_Wingardium", 0, arena);
    // Owners stand apart: the host is never given less than another owner still holds.
    cooled.length = 0;
    timed.cooldown(cooler, "Apparition", 600, jail);
    timed.cooldown(cooler, "Apparition", 5, arena);
    timed.cooldown(cooler, "Apparition", 0, arena);
    assert.deepStrictEqual(cooled.splice(0), ["Apparition 600", "Apparition 600", "Apparition 600"]);
    // A rejoin: the game forgot it, so the client gets what is left.
    timed.forgetPlayer(cooler);
    assert.strictEqual(await timed.syncCooldowns(cooler), 2);
    assert.deepStrictEqual(cooled.splice(0).sort(), ["Apparition 600", "Confringo 8"]);
    activeCharacterId = 52;
    assert.strictEqual(timed.coolingDown(cooler, "", "Confringo"), false, "another character has its own");
    // A switch: the client keeps one table, so the last character's cooldowns end there, down to the new one's.
    cooled.length = 0;
    assert.strictEqual(timed.releaseCooldowns(cooler, 51), 2);
    assert.deepStrictEqual(cooled.splice(0).sort(), ["Apparition 0", "Confringo 0"]);
    timed.cooldown(cooler, "Apparition", 30, jail);
    cooled.length = 0;
    timed.releaseCooldowns(cooler, 51);
    assert.deepStrictEqual(cooled.splice(0).sort(), ["Apparition 30", "Confringo 0"], "the new character's own stands");
    timed.cooldown(cooler, "Apparition", 0, jail);
    assert.strictEqual(timed.coolingDown(cooler, "", "Apparition"), false);
    activeCharacterId = 51;
    assert.strictEqual(timed.releaseCooldowns(cooler, 99), 0, "a character with none sends nothing");
    cooled.length = 0;
    clock += 9000;
    assert.strictEqual(timed.coolingDown(cooler, "", "Confringo"), false, "a cooldown runs out");
    // Clearing one owner's: its own, and the game's on the loadout's spells, but never another owner's.
    metadata.set(`51:${ASSIGNMENTS_METADATA_KEY}`, { version: 2, assignments: [["native:Lumos", "native:Apparition", null, null], ["native:Lumos", null, null, null], [null, null, null, null], ["record:/MyMod/Spells/DA_A.DA_A", null, null, null]] });
    timed.cooldown(cooler, "Glacius", 20, { resource: "hmp-duels" });
    cooled.length = 0;
    assert.strictEqual(await timed.clearCooldowns(cooler, { resource: "hmp-duels" }), 3);
    assert.deepStrictEqual(cooled.sort(), ["Apparition 591", "Glacius 0", "Lumos 0"], "the jail's Apparition stands");
    clock += 1000;
    assert.strictEqual(timed.coolingDown(cooler, "Glacius", "Glacius"), false);
    assert.strictEqual(timed.coolingDown(cooler, "", "Apparition"), true);
    // Stored on the character as absolute expiries: a restarted hmp-spells reads them back.
    await new Promise(setImmediate);
    assert.deepStrictEqual(metadata.get("51:hmp-spells:cooldowns"), { version: 1, cooldowns: [{ resource: "hmp-jail", spell: "Apparition", until: 10_000 + 2000 + 600_000 }] });
    timed.stop();
    const restarted = timedService();
    assert.strictEqual(restarted.coolingDown(cooler, "", "Apparition"), false, "nothing before the read");
    await restarted.loadCooldowns(cooler);
    assert.strictEqual(restarted.coolingDown(cooler, "", "Apparition"), true);
    cooled.length = 0;
    assert.strictEqual(await restarted.syncCooldowns(cooler), 1);
    assert.deepStrictEqual(cooled.splice(0), ["Apparition 590"]);
    // A host before ArcaneMP 1.18: the server keeps and refuses by its copy, and a clear changes nothing.
    const olderCooler = { id: 10, nickname: "Older", emit() {} };
    hasActiveCharacter = false;
    assert.strictEqual(restarted.cooldown(olderCooler, "Glacius", 20, arena), false);
    clock += 1000;
    assert.strictEqual(restarted.coolingDown(olderCooler, "", "Glacius"), true);
    assert.strictEqual(await restarted.clearCooldowns(olderCooler, arena), 0);
    assert.strictEqual(restarted.coolingDown(olderCooler, "", "Glacius"), true, "the server's entry stays while the client's could");
    assert.strictEqual(restarted.cooldown(olderCooler, "Glacius", 0, arena), false);
    assert.strictEqual(restarted.coolingDown(olderCooler, "", "Glacius"), false);
    hasActiveCharacter = true;
    restarted.stop();
    // putOutLumos asks the client for Nox when a lock begins, but not for a player kneeling near death.
    let kneeling = false;
    const noxSent: unknown[] = [];
    const noxService = createSpellService<HmpSpellPlayer>({
        core: core as never,
        config: { command: "spells", enableCommands: true, adminGroups: [], rules: [], definitions: [], lessons: [], maxCastReportsPerSecond: 12, ...CAST_DEFAULTS, castingLock: { ...CAST_DEFAULTS.castingLock, putOutLumos: true }, speech: SPEECH_OFF },
        players: () => [], downed: () => kneeling,
    });
    const lit = { id: 12, nickname: "Lit", emit: (name: string, payload?: unknown) => { if (name === "hmp-spells:casting") noxSent.push(JSON.parse(String(payload)).nox); } };
    noxService.casting.lock(lit, { resource: "hmp-arena" });
    noxService.casting.unlock(lit, "hmp-arena");
    kneeling = true;
    noxService.casting.lock(lit, { resource: "hmp-arena" });
    assert.deepStrictEqual(noxSent, [true, undefined, undefined], "only a lock that begins asks for Nox");
    assert.strictEqual(noxService.noxPending(lit), false, "a client that can't cast Nox opens no window");
    noxService.stop();
    // The server's own cast of a game spell: never past a lock or a block, but Nox.
    const recorder = timedService();
    const recorded: string[] = [];
    const caster = { id: 11, nickname: "Caster", emit: (name: string, payload?: unknown) => { if (name === "hmp-spells:cast-record") recorded.push(JSON.parse(String(payload)).spell); } };
    assert.strictEqual(recorder.castRecord(caster, "Lumos"), true);
    assert.throws(() => recorder.castRecord(caster, "bad spell"), /short name or a record path/);
    recorder.casting.lock(caster, { resource: "hmp-arena" });
    assert.strictEqual(recorder.castRecord(caster, "Accio"), false);
    assert.strictEqual(recorder.castRecord(caster, "Nox"), true, "putting a light out is no cast the lock keeps");
    recorder.casting.unlock(caster, "hmp-arena");
    recorder.casting.block(caster, { resource: "hmp-arena", spells: ["/Game/Spells/Accio/DA_AccioSpellRecord"] });
    assert.strictEqual(recorder.castRecord(caster, "/Game/Spells/Accio/DA_AccioSpellRecord"), false);
    assert.deepStrictEqual(recorded, ["Lumos", "Nox"]);
    // Nox sent to a client that can cast it (ArcaneMP 1.18) opens a short window, for the server's cast checks.
    const newer = { ...caster, id: 13, setSpellCooldown: () => undefined };
    assert.strictEqual(recorder.noxPending(caster), false, "an older client's Nox opens none");
    assert.strictEqual(recorder.noxPending(newer), false);
    recorder.castRecord(newer, "Nox");
    assert.strictEqual(recorder.noxPending(newer), true);
    clock += 1500;
    assert.strictEqual(recorder.noxPending(newer), false, "and it closes");
    // Nor past the server's own cooldown, from the moment it is set, by short name or path; nor a block's record by its
    // short name.
    assert.strictEqual(recorder.castRecord(caster, "Accio"), false, "the block's record by its short name");
    recorder.casting.unblock(caster, "hmp-arena");
    recorded.length = 0;
    recorder.cooldown(caster, "Accio", 10, arena);
    assert.strictEqual(recorder.castRecord(caster, "Accio"), false);
    assert.strictEqual(recorder.castRecord(caster, "/Game/Spells/Accio/DA_AccioSpellRecord.DA_AccioSpellRecord"), false);
    assert.strictEqual(recorder.castRecord(caster, "Nox"), true);
    recorder.cooldown(caster, "Accio", 0, arena);
    recorder.casting.block(caster, { resource: "hmp-arena", id: "dark", spells: ["DA_LumosSpellRecord"] });
    assert.strictEqual(recorder.castRecord(caster, "Lumos"), false);
    assert.strictEqual(recorder.castRecord(caster, "Accio"), true);
    assert.deepStrictEqual(recorded, ["Nox", "Accio"]);
    recorder.stop();
    assert.throws(() => recorder.cooldown(cooler, "Glacius", 1, arena), /stopped/);

    // The stored cooldowns: a failed read writes nothing, and an end made before the read landed keeps the stored entry
    // from coming back.
    const storedCooldowns = new Map<number, unknown>();
    const writes: unknown[] = [];
    let failRead = false;
    let readGate: Promise<void> | null = null;
    const keeper = { id: 20, nickname: "Keeper", emit() {} };
    const store = createCooldowns<HmpSpellPlayer>({
        now: () => 1_000, resolveLock: (spell) => catalog.resolve(spell), character: () => 61,
        store: {
            read: async (characterId) => {
                if (readGate) await readGate;
                if (failRead) throw new Error("database away");
                return storedCooldowns.get(characterId);
            },
            write: async (characterId, value) => { writes.push(value); storedCooldowns.set(characterId, value); },
        },
        warn: () => {},
    });
    storedCooldowns.set(61, { version: 1, cooldowns: [{ resource: "hmp-jail", spell: "Apparition", until: 61_000 }, { resource: "hmp-arena", spell: "Glacius", until: 31_000 }] });
    failRead = true;
    store.set(keeper, "Confringo", 10, arena);
    await new Promise(setImmediate);
    assert.deepStrictEqual(writes, [], "a failed read writes nothing over what is stored");
    failRead = false;
    let openGate: () => void = () => {};
    readGate = new Promise<void>((resolve) => { openGate = resolve; });
    const loading = store.load(keeper);
    store.set(keeper, "Glacius", 0, arena);
    openGate();
    await loading;
    readGate = null;
    await new Promise(setImmediate);
    assert.strictEqual(store.coolingDown(keeper, "", "Glacius"), false, "an end before the read stands");
    assert.strictEqual(store.coolingDown(keeper, "", "Apparition"), true);
    assert.deepStrictEqual(storedCooldowns.get(61), { version: 1, cooldowns: [
        { resource: "hmp-arena", spell: "Confringo", until: 11_000 },
        { resource: "hmp-jail", spell: "Apparition", until: 61_000 },
    ] }, "the next write keeps the stored ones and the end");
    store.stop();
}

// A cast report goes by the policy last resolved: one database read per change, not one per cast, and never a policy
// from another session or character, or one a change made through Foundations has replaced.
async function castPolicy(): Promise<void> {
    let clock = 1_000;
    let reads = 0;
    let failReads = false;
    let characterId: number | null = 7;
    let session: { playerId: number; sessionId?: string; connectedAt?: string } | null | undefined =
        { playerId: 3, sessionId: "first", connectedAt: "same" };
    let groups = [{ scope: "character", key: "job:auror", grade: 0, metadata: {} }];
    // Reads held open by a test, answered in the order it chooses.
    const held: Array<{ groups: typeof groups; release: () => void; fail: () => void }> = [];
    let holdReads = false;
    const metadata = new Map<string, unknown>();
    const caster = { id: 3, nickname: "Caster", emit() {} };
    const core = {
        sessions: { isReady: () => !!session, get: () => session && { ...session } },
        characters: { active: () => !session || characterId === null ? null : { id: characterId, accountId: 1, slot: 1, name: "Caster", status: "active", createdAt: "", updatedAt: "", deletedAt: null } },
        groups: {
            effective: async () => {
                reads++;
                if (failReads) throw new Error("database unavailable");
                if (!session) throw new Error("Player does not have a ready hmp-core session");
                const answer = groups.map((group) => ({ ...group }));
                if (holdReads) await new Promise<void>((release, fail) => held.push({ groups: answer, release, fail: () => fail(new Error("database unavailable")) }));
                return answer;
            },
        },
        metadata: {
            getCharacter: async (id: number, key: string) => metadata.get(`${id}:${key}`),
            setCharacter: async (id: number, key: string, value: unknown) => { metadata.set(`${id}:${key}`, value); return value; },
        },
    };
    const service = createSpellService({
        core: core as never,
        config: { command: "spells", enableCommands: false, adminGroups: [], rules: [normalizeRule({ id: "auror", resource: "test", priority: 100, action: "allow", spells: ["Stupefy"], match: { groups: [{ key: "job:auror", minimumGrade: 2 }] } }, 0)], definitions: [], lessons: [], maxCastReportsPerSecond: 12, ...CAST_DEFAULTS, speech: SPEECH_OFF },
        players: () => [caster], now: () => clock,
    });
    const unlocked = async () => (await service.currentPolicy(caster)).policy.unlockSpells;
    const auror = (grade: number) => { groups = [{ scope: "character", key: "job:auror", grade, metadata: {} }]; };

    assert.notStrictEqual(core.sessions.get(), core.sessions.get());
    assert.deepStrictEqual(await Promise.all([unlocked(), unlocked(), unlocked()]), [[], [], []]);
    assert.strictEqual(reads, 1, "simultaneous misses share a read across session copies");
    for (let cast = 0; cast < 5; cast++) await unlocked();
    assert.strictEqual(reads, 1, "casts after the first read nothing from the database");

    // Group changes: hmp-spells syncs the players a change is about, and the sync's read is what the next cast uses.
    auror(2);
    await service.policy.sync(caster);
    assert.deepStrictEqual(await unlocked(), ["Spell_Stupefy"], "a group joined reaches the next cast");
    const afterSync = reads;
    await unlocked();
    assert.strictEqual(reads, afterSync, "the sync's own read is what casts use");
    auror(1);
    await service.policy.sync(caster);
    assert.deepStrictEqual(await unlocked(), [], "a rank lowered takes the spell from the next cast");
    auror(2);
    await service.policy.sync(caster);

    await service.grants.grant(caster, "Incendio");
    assert.deepStrictEqual(await unlocked(), ["Spell_Incendio", "Spell_Stupefy"], "a grant reaches the next cast");
    await service.grants.revoke(caster, "Incendio");
    assert.deepStrictEqual(await unlocked(), ["Spell_Stupefy"], "a revoke reaches the next cast");

    // Another resource writing the grants through hmp-core, without hmp-spells: hmp:metadata:changed forgets them.
    metadata.set(`7:${METADATA_KEY}`, { version: 1, spells: ["Spell_Confringo"] });
    service.forgetPolicies(99);
    assert.deepStrictEqual(await unlocked(), ["Spell_Stupefy"], "forgetting another character's policies leaves this one");
    service.forgetPolicies(7);
    assert.deepStrictEqual(await unlocked(), ["Spell_Confringo", "Spell_Stupefy"], "an outside grant reaches the next cast once its change is heard");
    metadata.delete(`7:${METADATA_KEY}`);
    service.forgetPolicies(7);
    assert.deepStrictEqual(await unlocked(), ["Spell_Stupefy"], "an outside revoke reaches the next cast once its change is heard");

    const assignments: HmpSpellLoadoutAssignments = [["native:Lumos", null, null, null], [null, null, null, null], [null, null, null, null], [null, null, null, null]];
    await service.acceptClientAssignments(caster, core.characters.active() as never, assignments);
    assert.deepStrictEqual((await service.currentPolicy(caster)).assignments, assignments, "a client's slots, saved without a sync, are not hidden behind the kept policy");

    const disposeRule = service.rules.register({ id: "lumos", resource: "hmp-test", priority: 50, action: "allow", spells: ["Lumos"] });
    assert.deepStrictEqual(await unlocked(), ["Spell_Lumos", "Spell_Stupefy"], "a registered rule reaches the next cast");
    disposeRule();
    assert.deepStrictEqual(await unlocked(), ["Spell_Stupefy"], "an unregistered rule leaves the next cast");
    service.rules.register({ id: "deny-stupefy", resource: "hmp-arena", priority: 1, action: "deny", spells: ["Stupefy"] });
    assert.deepStrictEqual(await unlocked(), [], "a deny rule takes the spell from the next cast");
    service.rules.clear("hmp-arena");
    assert.deepStrictEqual(await unlocked(), ["Spell_Stupefy"], "a stopped resource's rules leave the next cast");

    // Characters and sessions are part of the key.
    auror(0);
    characterId = 8;
    assert.deepStrictEqual(await unlocked(), [], "another character never casts with the last one's policy");
    assert.strictEqual((await service.currentPolicy(caster)).character?.id, 8);
    auror(2);
    characterId = 7;
    assert.deepStrictEqual(await unlocked(), ["Spell_Stupefy"], "switching back reads the first character again");
    auror(0);
    session = { playerId: 3, sessionId: "second", connectedAt: "same" };
    assert.deepStrictEqual(await unlocked(), [], "a new session on the same player id and character never inherits the old one's policy");
    characterId = null;
    await unlocked();
    for (const missing of [null, undefined]) {
        session = missing;
        await assert.rejects(() => service.currentPolicy(caster), /session/);
    }
    characterId = 7;
    session = { playerId: 3, connectedAt: "legacy-first" };
    auror(2);
    const beforeLegacy = reads;
    assert.deepStrictEqual(await unlocked(), ["Spell_Stupefy"]);
    await unlocked();
    assert.strictEqual(reads, beforeLegacy + 1, "an older Core can reuse a copied session by connectedAt");
    auror(0);
    session = { playerId: 3, connectedAt: "legacy-second" };
    assert.deepStrictEqual(await unlocked(), [], "a changed connectedAt invalidates a legacy session");

    session = { playerId: 3 };
    auror(2);
    assert.deepStrictEqual(await unlocked(), ["Spell_Stupefy"]);
    auror(0);
    assert.deepStrictEqual(await unlocked(), [], "a session without a key cannot reuse a policy");
    session = { playerId: 3, sessionId: "third" };

    // Expiry: a change made around Foundations, straight in the database, shows once the kept policy is 30 s old.
    await unlocked();
    auror(2);
    const beforeExpiry = reads;
    clock += 29_999;
    assert.deepStrictEqual(await unlocked(), [], "a kept policy stands within its lifetime");
    clock += 1;
    assert.deepStrictEqual(await unlocked(), ["Spell_Stupefy"], "and is read again at exactly 30 s");
    assert.strictEqual(reads, beforeExpiry + 1);

    // An older read that finishes after a newer one never replaces it.
    holdReads = true;
    auror(0);
    clock += 30_000;
    const older = service.currentPolicy(caster);
    auror(2);
    const newer = service.policy.sync(caster);
    assert.strictEqual(held.length, 2);
    held[1].release();
    await newer;
    held[0].release();
    await older;
    holdReads = false;
    held.length = 0;
    assert.deepStrictEqual(await unlocked(), ["Spell_Stupefy"], "the read begun last is the one kept");

    // An older read that fails after a newer one succeeded leaves the newer one kept.
    holdReads = true;
    clock += 30_000;
    const failing = service.currentPolicy(caster);
    const succeeding = service.policy.sync(caster);
    held[1].release();
    await succeeding;
    held[0].fail();
    await assert.rejects(failing, /database unavailable/);
    holdReads = false;
    held.length = 0;
    const afterLateFailure = reads;
    assert.deepStrictEqual(await unlocked(), ["Spell_Stupefy"]);
    assert.strictEqual(reads, afterLateFailure, "a late failure does not throw away the newer policy");

    // A change heard while a read is under way is not undone by that read.
    holdReads = true;
    clock += 30_000;
    auror(2);
    const during = service.currentPolicy(caster);
    auror(0);
    service.forgetPlayer(caster);
    holdReads = false;
    const readsBefore = reads;
    assert.deepStrictEqual(await unlocked(), [], "a cast after the change reads again rather than wait on the earlier read");
    assert.strictEqual(reads, readsBefore + 1);
    held[0].release();
    await during;
    held.length = 0;
    assert.deepStrictEqual(await unlocked(), [], "the earlier read, finishing late, is not kept");

    // Failures fail closed: no older policy stands in for a read that failed.
    auror(2);
    await service.policy.sync(caster);
    auror(0);
    failReads = true;
    await assert.rejects(() => service.policy.sync(caster), /database unavailable/);
    await assert.rejects(() => service.currentPolicy(caster), /database unavailable/, "a failed refresh leaves no policy to fall back on");
    failReads = false;
    assert.deepStrictEqual(await unlocked(), [], "a failed read is not kept");

    service.forgetPlayer(caster);
    failReads = true;
    await assert.rejects(() => service.currentPolicy(caster), /database unavailable/, "a forgotten player's next cast reads again");
    failReads = false;

    await unlocked();
    service.stop();
    await assert.rejects(() => service.currentPolicy(caster), /stopped/, "a stopped service keeps no policy");
}

// Reads that answer late: after the player switched character or left, or after a newer change.
async function lateReads(): Promise<void> {
    const none = (): HmpSpellLoadoutAssignments => [0, 1, 2, 3].map(() => [null, null, null, null]) as HmpSpellLoadoutAssignments;
    const entitled = (...spells: string[]) => ({ version: 1, spells });
    function setup() {
        const metadata = new Map<string, unknown>([
            [`1:${METADATA_KEY}`, entitled("Spell_Crucio", "Spell_Imperio")], [`2:${METADATA_KEY}`, entitled("Spell_Lumos")],
            [`1:${ASSIGNMENTS_METADATA_KEY}`, { version: 2, assignments: [["native:Crucio", null, null, null], ...none().slice(1)] }],
            [`2:${ASSIGNMENTS_METADATA_KEY}`, { version: 2, assignments: none() }],
        ]);
        const state = { characterId: 1 as number | null, hold: false };
        const held: Array<() => void> = [];
        const sent: Array<{ characterId: number | null; unlockSpells: string[] }> = [];
        const events: Array<{ name: string; payload: { status?: string; failure?: string | null; character?: { id: number } | null } }> = [];
        const player = { id: 7, nickname: "Switcher", emit(name: string, payload?: unknown) { if (name === "hmp-spells:policy") sent.push(JSON.parse(String(payload))); if (name === "hmp-spells:lesson") token = JSON.parse(String(payload)).token; } };
        let token = 0;
        // As on the host, a player who left can no longer be passed to another resource; their id can.
        const reachable = (target: unknown) => { if (typeof target !== "number" && state.characterId === null) throw new Error("Entity handle '7' is not valid!"); };
        const core = {
            sessions: {
                isReady: (target: unknown) => { reachable(target); return true; },
                get: (target: unknown) => { reachable(target); return state.characterId === null ? null : { sessionId: "same" }; },
            },
            characters: { active: (target: unknown) => { reachable(target); return state.characterId === null ? null : { id: state.characterId }; } },
            groups: { effective: async () => [] },
            metadata: {
                getCharacter: async (id: number, key: string) => {
                    const value = structuredClone(metadata.get(`${id}:${key}`));
                    if (state.hold) await new Promise<void>((resolve) => held.push(resolve));
                    return value;
                },
                setCharacter: async (id: number, key: string, value: unknown) => { metadata.set(`${id}:${key}`, value); if (holdNext) state.hold = true; return value; },
            },
        };
        let holdNext = false;
        const warnings: string[] = [];
        const service = createSpellService({
            core: core as never,
            warn: (message) => warnings.push(message),
            config: { command: "spells", enableCommands: false, adminGroups: [], rules: [], definitions: [], lessons: [{ id: "charm", spell: "Spell_Accio", lesson: { title: "Accio", look: "Accio" } }], maxCastReportsPerSecond: 12, ...CAST_DEFAULTS, speech: SPEECH_OFF },
            players: () => [player], emit: (name, payload) => { events.push({ name, payload: payload as never }); },
        });
        const settle = () => new Promise((resolve) => setImmediate(resolve));
        return {
            core, warnings, metadata, state, sent, events, player, service, settle, token: () => token, holdAfterSave() { holdNext = true; },
            async release() { state.hold = false; held.splice(0).forEach((answer) => answer()); await settle(); },
        };
    }

    // A change read for one character is never written to the next, and is refused rather than lost quietly.
    for (const [name, change] of Object.entries({
        grant: ({ service, player }) => service.grants.grant(player, "Accio"),
        revoke: ({ service, player }) => service.grants.revoke(player, "Crucio"),
        clear: ({ service, player }) => service.grants.clear(player),
        "loadouts.set": ({ service, player }) => service.loadouts.set(player, 3),
        "loadouts.setSlot": ({ service, player }) => service.loadouts.setSlot(player, 1, 0, "Accio"),
    } as Record<string, (test: ReturnType<typeof setup>) => Promise<unknown>>)) {
        for (const next of [2, null]) {
            const test = setup();
            const before = structuredClone([...test.metadata]);
            test.state.hold = true;
            const refused = assert.rejects(change(test), { code: "HMP_SPELLS_CHARACTER_CHANGED" }, name);
            await test.settle();
            test.state.characterId = next;
            await test.release();
            await refused;
            assert.deepStrictEqual([...test.metadata], before, `${name} was saved after the player ${next ? "switched character" : "left"}`);
            assert.deepStrictEqual(test.events, [], `${name} was announced without being saved`);
        }
    }

    // The lesson ends too when the switch comes while its spell is being granted.
    {
        const test = setup();
        assert.strictEqual(await test.service.lessons.offer(test.player, "charm"), true);
        test.state.hold = true;
        const finished = test.service.acceptLessonResult(test.player, { token: test.token(), status: "completed" });
        await test.settle();
        test.state.characterId = 2;
        await test.release();
        assert.strictEqual(await finished, false);
        assert.deepStrictEqual(test.events.map(({ name, payload }) => [name, payload.status, payload.failure, payload.character?.id]), [["hmp:spells:lesson", "failed", "character-changed", 1]]);
    }

    // However a lesson ends, and wherever the player is by then, its event names the character it was offered to.
    for (const [name, status, end] of [
        ["finished on another character", "failed", ({ service, player, token }) => service.acceptLessonResult(player, { token: token(), status: "completed" })],
        ["closed on another character", "cancelled", ({ service, player, token }) => service.acceptLessonResult(player, { token: token(), status: "cancelled" })],
        ["withdrawn on another character", "cancelled", async ({ service, player }) => service.lessons.cancel(player)],
    ] as Array<[string, string, (test: ReturnType<typeof setup>) => Promise<unknown>]>) {
        const test = setup();
        await test.service.lessons.offer(test.player, "charm");
        test.state.characterId = 2;
        await end(test);
        assert.deepStrictEqual(test.events.map(({ payload }) => [payload.status, payload.character?.id]), [[status, 1]], `a lesson ${name}`);
    }
    {
        // The switch comes once the grant is saved, while its policy refresh is still reading.
        const test = setup();
        await test.service.lessons.offer(test.player, "charm");
        test.holdAfterSave();
        const finished = test.service.acceptLessonResult(test.player, { token: test.token(), status: "completed" });
        await test.settle();
        test.state.characterId = 2;
        await test.release();
        assert.strictEqual(await finished, true);
        assert.deepStrictEqual(test.events.map(({ name, payload }) => [name, payload.character?.id]), [["hmp:spells:granted", 1], ["hmp:spells:lesson", 1]]);
        assert.deepStrictEqual(test.events.at(-1)?.payload.status, "completed");
    }

    // The save and the policy read can fail independently.
    for (const fail of [() => { throw new Error("offline"); }, () => Promise.reject(new Error("offline"))]) {
        const { service, core, player, events, warnings, sent } = setup();
        const write = core.metadata.setCharacter;
        core.metadata.setCharacter = fail;
        await assert.rejects(service.grants.grant(player, "Accio"), /offline/);
        assert.deepStrictEqual(events, []);
        assert.deepStrictEqual(warnings, []);
        core.metadata.setCharacter = write;

        const groups = core.groups.effective;
        core.groups.effective = fail;
        assert.strictEqual(await service.grants.grant(player, "Accio"), true);
        assert.strictEqual(await service.loadouts.setSlot(player, 0, 0, "Accio"), true);
        assert.deepStrictEqual(warnings, Array(2).fill("Could not sync spell policy after saving character 1: offline"));
        await assert.rejects(service.policy.sync(player), /offline/, "an explicit sync still reports a failed read");

        core.groups.effective = groups;
        assert.strictEqual(await service.grants.grant(player, "Accio"), false);
        assert.strictEqual(await service.loadouts.setSlot(player, 0, 0, "Accio"), false);
        assert.deepStrictEqual(events.map(({ name }) => name), ["hmp:spells:granted", "hmp:spells:assignments"]);
        await service.policy.sync(player);
        assert.ok(sent.at(-1)?.unlockSpells.includes("Spell_Accio"));
        assert.strictEqual((await service.loadouts.getAssignments(player))?.[0][0], "native:Accio");
    }

    // The client applies whatever arrives last: not an older refresh, nor one for a character the player left.
    {
        const test = setup();
        test.state.hold = true;
        const older = test.service.policy.sync(test.player);
        await test.settle();
        test.state.hold = false;
        await test.service.grants.revoke(test.player, "Crucio");
        await test.release();
        assert.strictEqual(await older, null);
        assert.deepStrictEqual(test.sent.map((policy) => policy.unlockSpells), [["Spell_Imperio"]], "an older refresh unlocked a revoked spell again");

        test.state.hold = true;
        const switched = test.service.policy.sync(test.player);
        await test.settle();
        test.state.characterId = 2;
        await test.release();
        assert.strictEqual(await switched, null, "a policy was sent for the character the player left");
        assert.ok(await test.service.policy.sync(test.player));
        assert.deepStrictEqual(test.sent.slice(1).map((policy) => [policy.characterId, policy.unlockSpells]), [[2, ["Spell_Lumos"]]]);

        test.state.hold = true;
        const left = test.service.policy.sync(test.player);
        await test.settle();
        test.state.characterId = null;
        await test.release();
        assert.strictEqual(await left, null, "a refresh failed because the player left");
        assert.strictEqual(test.sent.length, 2);
    }
}

// Loadouts are one value read, changed and written whole, and a client can send them as often as it likes.
async function loadoutSaves(): Promise<void> {
    const loadouts = (first: string | null): HmpSpellLoadoutAssignments => [[first, null, null, null], [null, null, null, null], [null, null, null, null], [null, null, null, null]];
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    {
        const player = { id: 7, nickname: "Test", emit() {} };
        const character = { id: 1 } as never;
        let stored: unknown;
        let slowWrites = 0;
        let databaseDown = false;
        const warnings: string[] = [];
        const service = createSpellService({
            core: {
                sessions: { isReady: () => true, get: () => ({ sessionId: "same" }) },
                characters: { active: () => character },
                groups: { effective: async () => { if (databaseDown) throw new Error("database gone"); return []; } },
                metadata: {
                    getCharacter: async (_id: number, key: string) => { await settle(); return key === ASSIGNMENTS_METADATA_KEY ? stored : undefined; },
                    setCharacter: async (_id: number, _key: string, value: unknown) => { if (slowWrites-- > 0) for (let i = 0; i < 5; i++) await settle(); stored = value; return value; },
                },
            } as never,
            config: { command: "spells", enableCommands: false, adminGroups: [], rules: [], definitions: [], lessons: [], maxCastReportsPerSecond: 12, ...CAST_DEFAULTS, speech: SPEECH_OFF },
            players: () => [player], warn: (message) => { warnings.push(message); },
        });
        const saved = () => (stored as { assignments: HmpSpellLoadoutAssignments }).assignments;
        assert.deepStrictEqual(await Promise.all(["Lumos", "Accio", "Incendio", "Depulso"].map((spell, slot) => service.loadouts.setSlot(player, 0, slot, spell))), [true, true, true, true]);
        assert.deepStrictEqual(saved()[0], ["native:Lumos", "native:Accio", "native:Incendio", "native:Depulso"], "slots filled together overwrote each other");

        slowWrites = 1;
        await Promise.all([service.acceptClientAssignments(player, character, loadouts("native:Lumos")), service.acceptClientAssignments(player, character, loadouts("native:Accio"))]);
        assert.deepStrictEqual(saved(), loadouts("native:Accio"), "an older save that took longer replaced a newer one");

        // A refresh nobody waits for reports its failure, where an unhandled rejection would be charged to the resource.
        const unhandled: unknown[] = [];
        const note = (reason: unknown) => { unhandled.push(reason); };
        process.on("unhandledRejection", note);
        databaseDown = true;
        const dispose = service.rules.register({ id: "lumos", resource: "test", priority: 1, action: "allow", spells: ["Lumos"] });
        await settle();
        dispose();
        await settle();
        process.off("unhandledRejection", note);
        assert.deepStrictEqual(unhandled, []);
        assert.deepStrictEqual(warnings, Array(2).fill("Could not refresh spell policies: database gone"));
    }
    {
        let clock = 0;
        const saves: string[] = [];
        const timers = new Map<object, () => void>();
        const queue = createLoadoutSaves<{ id: number }, { id: number }>({
            save: ({ player, character, assignments, revision }) => { saves.push(`${player.id}/${character.id} ${assignments} no. ${revision}`); },
            now: () => clock,
            after: (handler, ms) => { const timer = { ms }; timers.set(timer, () => { timers.delete(timer); handler(); }); return timer; },
            cancel: (timer) => { timers.delete(timer as object); },
            minIntervalMs: 1000,
        });
        const taken = () => saves.splice(0);
        const [player, first, second] = [{ id: 7 }, { id: 1 }, { id: 2 }];
        for (let i = 0; i < 500; i++) queue.accept(player, first, i, i + 1);
        assert.deepStrictEqual(taken(), ["7/1 0 no. 1"], "a burst saves its first at once");
        assert.deepStrictEqual([...timers.keys()], [{ ms: 1000 }]);
        clock = 1000;
        [...timers.values()][0]();
        assert.deepStrictEqual(taken(), ["7/1 499 no. 500"], "and its last once the wait is over");
        clock = 1400;
        queue.accept(player, first, "a", 602);
        queue.accept({ id: 8 }, first, "b", 603);
        assert.deepStrictEqual(taken(), ["8/1 b no. 603"], "one player's wait holds nobody else");
        queue.accept(player, second, "c", 604);
        assert.deepStrictEqual(taken(), ["7/1 a no. 602"], "the character they were sent for keeps them");
        queue.flush(7);
        assert.deepStrictEqual([taken(), timers.size], [["7/2 c no. 604"], 0]);
        queue.accept(player, second, "d", 605);
        queue.forget(7);
        assert.deepStrictEqual([taken(), timers.size], [["7/2 d no. 605"], 0], "a player who left keeps what they sent");
        queue.accept({ id: 8 }, first, "e", 606);
        queue.flushAll();
        assert.deepStrictEqual([taken(), timers.size], [["8/1 e no. 606"], 0]);
    }
}

// The client shows the loadouts of every policy it gets, so a policy read before the slots filled last were saved must not
// bring the old ones back: the next slot filled would save them.
async function loadoutsDuringRefresh(): Promise<void> {
    const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve)); };
    const setup = () => {
        const stored = new Map<string, unknown>();
        const toClient: Array<() => void> = [];
        const warnings: string[] = [];
        const native: Array<Array<string | null>> = [0, 1, 2, 3].map(() => [null, null, null, null]);
        const state = { character: { id: 1 }, session: "first", clock: 0, wait: null as (() => void) | null, holdMessages: false, slowGroups: null as Promise<void> | null };
        const player = { id: 7, nickname: "Test", emit(name: string, payload?: unknown) {
            const deliver = () => { if (name === "hmp-spells:policy") client.apply(payload); if (name === "hmp-spells:assignments-saved") client.acknowledgeAssignments(payload); };
            if (state.holdMessages) toClient.push(deliver); else deliver();
        } };
        const service = createSpellService({
            core: {
                sessions: { isReady: () => true, get: () => ({ sessionId: state.session }) },
                characters: { active: () => state.character },
                groups: { effective: async () => { await state.slowGroups; return []; } },
                metadata: {
                    getCharacter: async (id: number, key: string) => stored.get(`${id}:${key}`),
                    setCharacter: async (id: number, key: string, value: unknown) => { stored.set(`${id}:${key}`, value); return value; },
                },
            } as never,
            config: { command: "spells", enableCommands: false, adminGroups: [], rules: [{ id: "all", resource: "test", priority: 1, action: "allow", spells: ["Spell_Lumos", "Spell_Accio", "Spell_Depulso", "Spell_Incendio"] }], definitions: [], lessons: [], maxCastReportsPerSecond: 12, ...CAST_DEFAULTS, speech: SPEECH_OFF },
            players: () => [player], flushClientLoadouts: (id) => saves.flush(id),
        });
        const saves = createLoadoutSaves<typeof player, { id: number }>({
            save: ({ player: owner, character, assignments, revision }) => {
                service.acceptClientAssignments(owner, character as never, assignments as HmpSpellLoadoutAssignments, {}, revision)
                    .then(() => owner.emit("hmp-spells:assignments-saved", JSON.stringify({ characterId: character.id, assignments })))
                    .catch((error: Error) => { warnings.push(error.message); });
            },
            now: () => state.clock, after: (handler) => { state.wait = handler; return handler; }, cancel: () => { state.wait = null; }, minIntervalMs: 1000,
        });
        const client = createSpellClient({
            spells: {
                setPolicy() {}, currentLoadout: () => 0, cast: () => ({ accepted: false, slot: 0, spellName: null, reason: null }), castRecord: () => ({ accepted: false, slot: 0, spellName: null, reason: null }),
                loadout: (index = 0) => ({ index, current: 0, source: "quick-actions", slots: [...native[index]] }),
                setLoadoutSlot: (slot, name, index = 0) => { native[index][slot] = name; return true; },
            },
            events: { emitServer: (name, raw) => {
                if (name !== "hmp-spells:assignments") return;
                const sent = JSON.parse(String(raw));
                saves.accept(player, { id: sent.characterId }, sent.assignments, sent.revision);
            } },
        });
        const shown = () => client.loadout(0)!.slots;
        const saved = (id = 1) => (stored.get(`${id}:${ASSIGNMENTS_METADATA_KEY}`) as { assignments: HmpSpellLoadoutAssignments } | undefined)?.assignments[0];
        const waited = () => { state.clock += 1000; state.wait?.(); };
        return { state, service, client, native, player, toClient, warnings, shown, saved, waited };
    };
    const [lumos, accio, depulso] = ["native:Lumos", "native:Accio", "native:Depulso"];
    {
        // While the last slots wait for their save.
        const { service, client, native, player, shown, saved, waited } = setup();
        await service.policy.sync(player);
        assert.strictEqual(client.setLoadoutSlot(0, "Lumos"), true); await settle();
        client.setLoadoutSlot(1, "Accio"); await settle();
        assert.deepStrictEqual(saved(), [lumos, null, null, null], "the second waits");
        await service.policy.sync(player);
        assert.deepStrictEqual([shown(), native[0]], [[lumos, accio, null, null], ["Lumos", "Accio", null, null]], "a refresh emptied the slot just filled");
        waited(); await settle();
        client.setLoadoutSlot(2, "Depulso"); waited(); await settle();
        assert.deepStrictEqual(saved(), [lumos, accio, depulso, null], "the slot was lost for good");
        // Once all is saved the server's loadouts count again.
        await service.loadouts.setSlot(player, 0, 0, null);
        assert.deepStrictEqual([shown(), client.status().assignmentsDirty], [[null, accio, depulso, null], false]);
    }
    {
        // The refresh read the old slots, and arrives after the save was confirmed.
        const { state, service, client, player, toClient, shown, saved } = setup();
        await service.policy.sync(player);
        let release = () => {};
        state.slowGroups = new Promise((resolve) => { release = resolve; });
        const refresh = service.policy.sync(player);
        await settle();
        client.setLoadoutSlot(0, "Lumos"); await settle();
        assert.deepStrictEqual([saved(), client.status().assignmentsDirty], [[lumos, null, null, null], false]);
        release(); await refresh;
        assert.deepStrictEqual(shown(), [lumos, null, null, null], "a slow refresh emptied a saved slot");
        // One already on its way to the client when the slot was filled.
        state.holdMessages = true;
        await service.policy.sync(player);
        client.setLoadoutSlot(1, "Accio");
        toClient.splice(0).forEach((deliver) => deliver());
        assert.deepStrictEqual(shown(), [lumos, accio, null, null]);
    }
    {
        // Another resource's slot is set after the ones the client sent before it, not undone by them.
        const { service, client, player, shown, saved, waited } = setup();
        await service.policy.sync(player);
        client.setLoadoutSlot(0, "Lumos"); await settle();
        client.setLoadoutSlot(1, "Accio");
        assert.strictEqual(await service.loadouts.setSlot(player, 0, 2, "Depulso"), true);
        waited(); await settle();
        assert.deepStrictEqual([saved(), shown()], [[lumos, accio, depulso, null], [lumos, accio, depulso, null]]);
        client.setLoadoutSlot(3, "Incendio"); await settle();
        client.setLoadoutSlot(3, null);
        const whole: HmpSpellLoadoutAssignments = [[depulso, null, null, null], [null, null, null, null], [null, null, null, null], [null, null, null, null]];
        assert.strictEqual(await service.loadouts.setAssignments(player, whole), true);
        waited(); await settle();
        assert.deepStrictEqual([saved(), shown()], [whole[0], whole[0]]);
    }
    {
        // Slots the server refused do not stay, and another character's are never kept.
        const { state, service, client, player, warnings, shown, saved, waited } = setup();
        const dispose = service.providers.register({ id: "kit", resource: "kit", spells: [{ id: "shield", label: "Shield", kind: "native", nativeName: "Depulso" }] });
        await settle();
        client.setLoadoutSlot(0, "Lumos"); await settle();
        assert.strictEqual(client.setLoadoutSlot(1, "kit:shield"), true);
        dispose();
        waited(); await settle();
        assert.deepStrictEqual([warnings, saved()], [["Unknown spell provider reference 'kit:shield'"], [lumos, null, null, null]]);
        await service.policy.sync(player);
        assert.deepStrictEqual(shown(), [lumos, null, null, null], "a refused slot stayed on the client");
        client.setLoadoutSlot(1, "Accio");
        waited();
        state.character = { id: 2 };
        await service.policy.sync(player);
        assert.deepStrictEqual(shown(), [null, null, null, null], "the next character got the last one's slots");
        await settle();
        assert.deepStrictEqual([saved(), saved(2)], [[lumos, accio, null, null], undefined]);
        await service.loadouts.setSlot(player, 0, 0, "Depulso");
        assert.deepStrictEqual([saved(2), shown()], [[depulso, null, null, null], [depulso, null, null, null]], "the next character's client waited for the last one's save");
        // The next player with this id counts from one again, also when the last one's save ends after they left.
        client.setLoadoutSlot(1, "Accio"); await settle();
        client.setLoadoutSlot(2, "Lumos");
        waited();
        service.forgetPlayer(player);
        state.session = "next";
        await settle();
        assert.deepStrictEqual(saved(2), [depulso, accio, lumos, null]);
        let revision: unknown;
        await service.policy.sync({ id: 7, nickname: "Next", emit: (name: string, payload?: unknown) => { if (name === "hmp-spells:policy") revision = JSON.parse(String(payload)).assignmentsRevision; } } as never);
        assert.strictEqual(revision, 0);
    }
}

// A test left waiting on a promise that never settles would otherwise end the process as a pass.
process.exitCode = 1;
run().then(castPolicy).then(lateReads).then(loadoutSaves).then(loadoutsDuringRefresh).then(() => { process.exitCode = 0; console.log("hmp-spells tests passed"); });
