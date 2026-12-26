import assert = require("node:assert/strict");
import repositoryModule = require("../server/repository");
import serviceModule = require("../server/service");
import type { HmpManagedTalent, HmpProgressionProfile, HmpProgressionRewardTransaction } from "../types";
import type { Player, ProgressionRepository, RewardDraft, TalentMutation } from "../server/internal";

const { createProgressionService } = serviceModule;
const playerEvents: Array<{ name: string; payload: string }> = [];
const player = { id: 7, nickname: "Kingsley", emitEvents: playerEvents, emit(name: string, payload: string) { playerEvents.push({ name, payload }); } } as unknown as Player & { emitEvents: Array<{ name: string; payload: string }> };
const character = { id: 42, accountId: 1, slot: 1, name: "Kingsley Chang" };
const profiles = new Map<number, HmpProgressionProfile>();
const rewards = new Map<string, HmpProgressionRewardTransaction>();
const managed = new Map<string, HmpManagedTalent>();
let rewardId = 0;
const freshProfile = (id: number): HmpProgressionProfile => ({ characterId: id, experiencePoints: 0, level: 1, talentPoints: 0, revision: 0, appliedRevision: 0, createdAt: "now", updatedAt: "now" });
const getProfile = (id: number) => { if (!profiles.has(id)) profiles.set(id, freshProfile(id)); return profiles.get(id)!; };

const repository: ProgressionRepository = {
    migrate: async () => ({}),
    profile: async (id) => ({ ...getProfile(id) }),
    reward: async (reference) => rewards.get(reference) || null,
    beginReward: async (draft: RewardDraft) => {
        const existing = rewards.get(draft.reference);
        if (existing) return { created: false, transaction: existing };
        const transaction: HmpProgressionRewardTransaction = {
            id: ++rewardId, reference: draft.reference, characterId: draft.characterId, operation: draft.operation, amount: draft.amount,
            balanceBefore: null, balanceAfter: null, actorCharacterId: draft.actorCharacterId, resource: draft.resource,
            reason: draft.reason, metadata: draft.metadata, status: "pending", error: "", createdAt: "now", completedAt: null,
        };
        rewards.set(draft.reference, transaction);
        return { created: true, transaction };
    },
    applyReward: async (reference, maximum) => {
        const transaction = rewards.get(reference)!;
        if (transaction.status === "completed") return { applied: false, transaction };
        const profile = getProfile(transaction.characterId);
        const next = transaction.operation === "set" ? transaction.amount : profile.experiencePoints + transaction.amount;
        if (next < 0 || next > maximum) {
            transaction.status = "failed";
            transaction.error = "experience out of range";
            return { applied: false, transaction };
        }
        transaction.balanceBefore = profile.experiencePoints; transaction.balanceAfter = next; transaction.status = "completed"; transaction.completedAt = "now";
        profile.experiencePoints = next; profile.revision++;
        return { applied: true, transaction };
    },
    rewardHistory: async (id) => [...rewards.values()].filter((entry) => entry.characterId === id),
    pendingRewards: async () => [...rewards.values()].filter((entry) => entry.status === "pending"),
    acknowledge: async (id, revision) => { const profile = getProfile(id); if (profile.revision === revision) profile.appliedRevision = revision; return { ...profile }; },
    payLevels: async () => {},
    talents: async (id, includeRevoked) => [...managed.values()].filter((entry) => entry.characterId === id && (includeRevoked || entry.status === "owned")),
    talent: async (id, talentId) => managed.get(`${id}:${talentId}`) || null,
    mutateTalent: async (mutation: TalentMutation) => {
        const key = `${mutation.characterId}:${mutation.talentId}`;
        const value: HmpManagedTalent = { ...mutation, createdAt: "now", updatedAt: "now" };
        managed.set(key, value); getProfile(mutation.characterId).revision++; return value;
    },
    purchaseTalent: async (mutation) => { const profile = getProfile(mutation.characterId); if (!profile.talentPoints) throw new Error("no points"); profile.talentPoints--; profile.revision++; const value = { ...mutation, status: "owned" as const, acquisition: "purchase" as const, createdAt: "now", updatedAt: "now" }; managed.set(`${mutation.characterId}:${mutation.talentId}`, value); return value; },
    resetTalents: async (id) => { let count = 0; for (const talent of managed.values()) if (talent.characterId === id && talent.status === "owned") { talent.status = "revoked"; count++; } if (count) getProfile(id).revision++; return count; },
    setTalentPoints: async (id, points) => { const profile = getProfile(id); if (profile.talentPoints !== points) { profile.talentPoints = points; profile.revision++; } return { ...profile }; },
    flooFlames: async () => [],
    lightFlooFlames: async () => 0,
    dimFlooFlames: async () => 0,
    fieldGuide: async () => null,
    saveFieldGuide: async () => {},
    saveRows: async () => [],
    writeSaveRow: async () => true,
    beacons: async () => [],
    completeBeacon: async () => true,
};

const emitted: Array<{ name: string; args: unknown[] }> = [];
const warnings: string[] = [];
let online = true;
let rejectEmits = false;
const service = createProgressionService({
    repository,
    core: {
        characters: { active: (candidate: Player | number) => candidate === player || candidate === player.id ? character as never : null },
        sessions: { all: () => (online ? [{ player, character }] : []) as never },
    } as never,
    events: {
        emit: (name, ...args) => {
            emitted.push({ name, args });
            return rejectEmits ? Promise.reject(new AggregateError([new Error("Entity handle '7' is not valid!")], "One or more event handlers failed")) : undefined;
        },
    },
    logger: { info() {}, warn(message: string) { warnings.push(message); }, error() {} } as never,
    config: { enableCommands: true, command: "progression", adminGroups: [], maximumExperience: 1000, maximumTalentPoints: 10, nativeRequestTimeoutMs: 1000, flooFlames: true, fieldGuide: true, gameSave: false, gameSaveLimit: 2000 },
    migrations: [],
});

async function run(): Promise<void> {
    // A profile writer must take the exclusive lock before reading the balance.
    const statements: string[] = [];
    const tx = {
        update: async (sql: string) => { statements.push(sql); return 0; },
        single: async (sql: string) => {
            statements.push(sql);
            return { character_id: 42, experience_points: 10, native_level: 1, talent_points: 2, revision: 1, applied_revision: 0 };
        },
    };
    const storage = repositoryModule.createRepository({
        ...tx, transaction: (work: (client: typeof tx) => Promise<unknown>) => work(tx),
    } as never);
    await storage.setTalentPoints(42, 2);
    assert.match(statements[0], /ON DUPLICATE KEY UPDATE character_id = character_id/);
    assert.match(statements[1], /FOR UPDATE/);
    statements.length = 0;
    await storage.profile(42);
    assert.match(statements[0], /INSERT IGNORE/);
    assert.doesNotMatch(statements[1], /FOR UPDATE/);

    // The level comes from the experience, and each level from 5 up pays one talent point, once.
    assert.equal((await storage.profile(42)).level, 1);
    const saved = { character_id: 42, experience_points: 3515, native_level: 1, talent_points: 2, revision: 1, applied_revision: 0 };
    const writes: unknown[][] = [];
    const ledger = repositoryModule.createRepository({
        update: async (sql: string, values: unknown[]) => { if (/SET talent_points/.test(sql)) writes.push(values); return 1; },
        single: async () => saved,
        transaction(work: (client: unknown) => Promise<unknown>) { return work(this); },
    } as never);
    assert.equal((await ledger.profile(42)).level, 7);
    await ledger.payLevels(42, 100);
    assert.deepEqual(writes, [[5, 7, 42]], "levels 5, 6 and 7 pay three points on top of the two held");
    // A character saved before this, whose level was already paid, keeps its points as they are.
    writes.length = 0;
    Object.assign(saved, { native_level: 7, talent_points: 9 });
    await ledger.payLevels(42, 100);
    assert.deepEqual(writes, []);
    Object.assign(saved, { experience_points: 74000, native_level: 38, talent_points: 99 });
    await ledger.payLevels(42, 100);
    assert.deepEqual(writes, [[100, 40, 42]], "the pool stops at the configured maximum");

    await service.start();
    const options = { reference: "quest:first", resource: "hmp-activities", reason: "quest reward" };
    const apply = repository.applyReward;
    const retry = { ...options, reference: "quest:retry" };
    repository.applyReward = async () => { throw new Error("connection lost"); };
    await assert.rejects(service.progression.add(77, 25, retry), /connection lost/);
    assert.equal((await service.progression.transaction(retry.reference))?.status, "pending");
    assert.equal(service.status().pendingTransactions, 1);
    await assert.rejects(service.progression.add(77, 26, retry), /different operation/);
    repository.applyReward = apply;
    assert.equal((await service.progression.recover(retry.reference)).balanceAfter, 25);
    await service.progression.add(77, 25, retry);
    assert.equal(getProfile(77).experiencePoints, 25);

    const uncertain = { ...options, reference: "quest:commit" };
    repository.applyReward = async (...args) => { await apply(...args); throw new Error("commit response lost"); };
    await assert.rejects(service.progression.add(77, 5, uncertain), /commit response lost/);
    repository.applyReward = apply;
    assert.equal((await service.progression.recover(uncertain.reference)).balanceAfter, 30);
    assert.equal(getProfile(77).revision, 2);

    const invalid = { ...options, reference: "quest:invalid" };
    await assert.rejects(service.progression.add(77, -31, invalid), /out of range/);
    assert.equal((await service.progression.transaction(invalid.reference))?.status, "failed");
    await assert.rejects(service.progression.recover(invalid.reference), /out of range/);
    assert.equal(getProfile(77).revision, 2);

    const first = await service.progression.add(player, 100, options);
    assert.equal(first.balanceAfter, 100);
    assert.equal((await service.progression.add(player, 100, options)).id, first.id, "same reference replays safely");
    await assert.rejects(service.progression.add(player, 50, options), /reused for a different operation/);
    const sync = JSON.parse(player.emitEvents.at(-1)!.payload);
    assert.equal(sync.experiencePoints, 100);
    assert.equal(sync.preserveTalentPoints, false);

    await service.nativeReport(player, { characterId: 42, revision: 1, experiencePoints: 999, level: 40, talentPoints: 10 });
    assert.equal((await service.progression.get(player)).appliedRevision, 0, "a mismatched native balance cannot acknowledge the revision");
    // A report confirms the snapshot was applied. The level and the talent points stay the server's own.
    await service.nativeReport(player, { characterId: 42, revision: 1, experiencePoints: 100, level: 40, talentPoints: 10 });
    assert.deepEqual(await service.progression.get(player), { ...getProfile(42) });
    assert.equal(getProfile(42).appliedRevision, 1);
    assert.equal(getProfile(42).level, 1);
    assert.equal(getProfile(42).talentPoints, 0);

    // A level is set from the server's own table, and the client is not asked where it starts.
    const requestsBefore = playerEvents.filter((entry) => entry.name === "hmp-progression:request").length;
    assert.equal((await service.progression.setLevel(player, 2, { reference: "admin:level", resource: "test" })).balanceAfter, 500);
    assert.equal(playerEvents.filter((entry) => entry.name === "hmp-progression:request").length, requestsBefore);
    await service.progression.set(player, 100, { reference: "admin:level-back", resource: "test" });
    await service.nativeReport(player, { characterId: 42, revision: 3, experiencePoints: 100, level: 1, talentPoints: 0 });

    // A player who disconnects while the report awaits the database is not handed to listeners.
    const acknowledge = repository.acknowledge;
    repository.acknowledge = async (...args: Parameters<typeof acknowledge>) => { online = false; return acknowledge(...args); };
    const before = emitted.length;
    await service.nativeReport(player, { characterId: 42, revision: 3, experiencePoints: 100, level: 1, talentPoints: 0 });
    assert.equal(emitted.slice(before).some((entry) => entry.name === "hmp:progression:synchronized"), false);
    repository.acknowledge = acknowledge;
    online = true;

    // A listener that throws is logged here, not left as an unhandled rejection charged to this resource.
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on("unhandledRejection", onUnhandled);
    rejectEmits = true;
    await service.nativeReport(player, { characterId: 42, revision: 3, experiencePoints: 100, level: 1, talentPoints: 0 });
    await new Promise((resolve) => setImmediate(resolve));
    rejectEmits = false;
    process.off("unhandledRejection", onUnhandled);
    assert.deepEqual(unhandled, []);
    assert.ok(warnings.some((message) => message.includes("hmp:progression:synchronized") && message.includes("Entity handle '7' is not valid!")));

    const talent = await service.talents.grant(player, "Talent_Spell_Accio", 2, { resource: "test" });
    assert.equal(talent.level, 2);
    assert.equal((await service.talents.list(player)).length, 1);
    await service.talents.revoke(player, talent.talentId, { resource: "test" });
    assert.equal((await service.talents.list(player)).length, 0);
    assert.equal((await service.talents.list(player, true))[0].status, "revoked");

    const set = await service.progression.set(42, 250, { reference: "admin:set", resource: "test" });
    assert.equal(set.balanceAfter, 250);
    assert.ok(emitted.some((entry) => entry.name === "hmp:progression:changed"));

    const changed = () => emitted.filter((entry) => entry.name === "hmp:progression:changed").length;
    const changedBefore = changed();
    const twice = { reference: "quest:twice", resource: "test" };
    const beginReward = repository.beginReward;
    let begun = 0;
    let bothBegun = () => {};
    const together = new Promise<void>((resolve) => { bothBegun = resolve; });
    repository.beginReward = async (draft) => {
        const result = await beginReward(draft);
        const read = { ...result, transaction: { ...result.transaction } };
        if (++begun === 2) bothBegun();
        await together;
        return read;
    };
    const [firstAward, secondAward] = await Promise.all([service.progression.add(42, 5, twice), service.progression.add(42, 5, twice)]);
    repository.beginReward = beginReward;
    assert.equal(firstAward.id, secondAward.id);
    assert.equal(getProfile(42).experiencePoints, 255);
    assert.equal(changed(), changedBefore + 1, "one reward was announced twice");
    await repository.beginReward({ reference: "quest:recovered", characterId: 42, operation: "add", amount: 7, actorCharacterId: null, resource: "test", reason: "", metadata: {} });
    const recovered = await service.progression.recover("quest:recovered");
    assert.equal(recovered.balanceAfter, 262);
    assert.equal(changed(), changedBefore + 2, "a recovered reward was not announced");
    await service.stop();
    assert.equal(service.status().state, "stopped");

    // A switch while the first character's profile is still being read: only the new character reaches the game.
    const sent: Array<{ characterId: number; experiencePoints: number }> = [];
    const switcher = { id: 9, nickname: "Switcher", emit: (_name: string, payload: string) => { sent.push(JSON.parse(payload)); } } as unknown as Player;
    let playing: { id: number } | null = { id: 1 };
    // As on the host, a player who left can no longer be passed to another resource; their id can.
    const hostActive = (target: Player | number) => {
        if (typeof target !== "number" && !playing) throw new Error("Entity handle '9' is not valid!");
        return playing;
    };
    let answer = () => {};
    let slowRead = Promise.resolve();
    const holdReads = () => { slowRead = new Promise<void>((resolve) => { answer = resolve; }); };
    const stored = new Map([[1, 100], [2, 200]]);
    const switching = createProgressionService({
        repository: { ...repository, profile: async (id: number) => { const experiencePoints = stored.get(id)!; await slowRead; return { ...freshProfile(id), experiencePoints }; } },
        core: { characters: { active: hostActive }, sessions: { all: () => playing ? [{ player: switcher, character: playing }] : [] } } as never,
        events: { emit: () => undefined },
        logger: { info() {}, warn(message: string) { warnings.push(message); }, error() {} } as never,
        config: { enableCommands: true, command: "progression", adminGroups: [], maximumExperience: 1000, maximumTalentPoints: 10, nativeRequestTimeoutMs: 1000, flooFlames: true, fieldGuide: true, gameSave: false, gameSaveLimit: 2000 },
        migrations: [],
    });
    await switching.start();
    warnings.length = 0;
    holdReads();
    const slowSync = switching.characterLoaded(switcher);
    // The first character's read is waiting on the database by now.
    await new Promise((resolve) => setImmediate(resolve));
    switching.disconnect(switcher);
    playing = { id: 2 };
    slowRead = Promise.resolve();
    await switching.characterLoaded(switcher);
    answer();
    await slowSync;
    assert.deepEqual(sent.map((entry) => [entry.characterId, entry.experiencePoints]), [[2, 200]], "the earlier character's progression reached the new one");
    assert.deepEqual(warnings, []);

    // Two syncs of the same character: an older one that answers last does not bring the old experience back.
    holdReads();
    const olderSync = switching.characterLoaded(switcher);
    await new Promise((resolve) => setImmediate(resolve));
    stored.set(2, 250);
    const answerOlder = answer;
    slowRead = Promise.resolve();
    await switching.characterLoaded(switcher);
    answerOlder();
    await olderSync;
    assert.deepEqual(sent.splice(1).map((entry) => entry.experiencePoints), [250], "an older sync sent the experience from before a reward");

    // The same when they leave the server instead: the reward is stored, and nothing fails.
    holdReads();
    const adding = switching.progression.add(switcher, 5, { reference: "left:during-sync", resource: "test" });
    await new Promise((resolve) => setImmediate(resolve));
    playing = null;
    answer();
    slowRead = Promise.resolve();
    assert.equal((await adding).status, "completed");
    assert.equal(sent.length, 1);
    await switching.stop();

    let failMigrations = 1;
    const flaky = createProgressionService({
        repository: { ...repository, migrate: async () => { if (failMigrations-- > 0) throw new Error("hmp-mysql is not ready"); return {}; } } as never,
        core: { characters: { active: () => null }, sessions: { all: () => [] } } as never,
        events: { emit: () => undefined },
        logger: { info() {}, warn() {}, error() {} } as never,
        config: { enableCommands: true, command: "progression", adminGroups: [], maximumExperience: 1000, maximumTalentPoints: 10, nativeRequestTimeoutMs: 1000, flooFlames: true, fieldGuide: true, gameSave: false, gameSaveLimit: 2000 },
        migrations: [],
    });
    await assert.rejects(flaky.start(), /not ready/);
    assert.equal(flaky.status().state, "degraded");
    await flaky.start();
    assert.equal(flaky.status().state, "ready", "the second start succeeds once the database is there");
    await flaky.stop();

    // Malformed native-result payloads (including non-primitive JSON objects) must be ignored without rejecting,
    // while valid pending requests and subsequent healthy purchases continue to work.
    const nativeRequests: Array<{ requestId: string; operation: string; talentId?: string }> = [];
    const malformedPlayer = {
        id: 11,
        nickname: "Probe",
        emit: (name: string, payload: string) => {
            if (name === "hmp-progression:request") nativeRequests.push(JSON.parse(payload));
        },
    } as unknown as Player;
    const nativeService = createProgressionService({
        repository,
        core: { characters: { active: () => ({ id: 42 }) }, sessions: { all: () => [{ player: malformedPlayer, character: { id: 42 } }] } } as never,
        events: { emit: () => undefined },
        logger: { info() {}, warn() {}, error() {} } as never,
        config: { enableCommands: true, command: "progression", adminGroups: [], maximumExperience: 1000, maximumTalentPoints: 10, nativeRequestTimeoutMs: 1000, flooFlames: true, fieldGuide: true, gameSave: false, gameSaveLimit: 2000 },
        migrations: [],
    });
    await nativeService.start();
    await nativeService.talents.setPoints(42, 2, { resource: "test" });

    // Unpaired normal and malformed payloads before any pending request.
    await nativeService.nativeResult(malformedPlayer, { requestId: "missing", operation: "purchase" });
    await nativeService.nativeResult(malformedPlayer, JSON.stringify({ requestId: { toString: null }, operation: "purchase" }));
    await nativeService.nativeResult(malformedPlayer, JSON.stringify({ requestId: "missing", operation: { toString: null } }));
    await nativeService.nativeResult(malformedPlayer, "{bad json");

    // Malformed operation or non-string detail on a real pending request must not crash or lose the pending entry.
    const pendingPurchase = nativeService.talents.purchase(malformedPlayer, "Talent_Spell_Diffindo", { resource: "test" });
    await new Promise((resolve) => setImmediate(resolve));
    const req = nativeRequests.pop()!;
    assert.ok(req && req.operation === "purchase");
    await nativeService.nativeResult(malformedPlayer, JSON.stringify({ requestId: req.requestId, operation: { toString: null }, ok: true }));
    assert.equal(nativeService.status().pendingNativeRequests, 1, "malformed operation must not resolve or consume a real pending request");
    await nativeService.nativeResult(malformedPlayer, JSON.stringify({ requestId: req.requestId, operation: "purchase", ok: false, detail: { toString: null } }));
    await assert.rejects(pendingPurchase, /The game refused the talent purchase/);
    assert.equal(nativeService.status().pendingNativeRequests, 0);

    // A subsequent healthy purchase still succeeds cleanly.
    const healthyPurchase = nativeService.talents.purchase(malformedPlayer, "Talent_Spell_Diffindo", { resource: "test" });
    await new Promise((resolve) => setImmediate(resolve));
    const req2 = nativeRequests.pop()!;
    await nativeService.nativeResult(malformedPlayer, JSON.stringify({ requestId: req2.requestId, operation: "purchase", ok: true }));
    const owned = await healthyPurchase;
    assert.equal(owned.talentId, "Talent_Spell_Diffindo");
    assert.equal(owned.status, "owned");
    await nativeService.stop();
    console.log("hmp-progression service tests passed");
}

void run();
