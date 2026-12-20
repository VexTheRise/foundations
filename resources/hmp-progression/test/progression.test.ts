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
    acknowledge: async (id, revision, level, talentPoints) => { const profile = getProfile(id); if (profile.revision === revision) { profile.level = level; profile.talentPoints = talentPoints; profile.appliedRevision = revision; } return { ...profile }; },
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
        characters: { active: (candidate: Player) => candidate === player ? character as never : null },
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
    await service.nativeReport(player, { characterId: 42, revision: 1, experiencePoints: 100, level: 3, talentPoints: 2 });
    assert.deepEqual(await service.progression.get(player), { ...getProfile(42) });
    assert.equal((await service.progression.get(player)).level, 3);

    // A player who disconnects while the report awaits the database is not handed to listeners.
    const acknowledge = repository.acknowledge;
    repository.acknowledge = async (...args: Parameters<typeof acknowledge>) => { online = false; return acknowledge(...args); };
    const before = emitted.length;
    await service.nativeReport(player, { characterId: 42, revision: 1, experiencePoints: 100, level: 3, talentPoints: 2 });
    assert.equal(emitted.slice(before).some((entry) => entry.name === "hmp:progression:synchronized"), false);
    repository.acknowledge = acknowledge;
    online = true;

    // A listener that throws is logged here, not left as an unhandled rejection charged to this resource.
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on("unhandledRejection", onUnhandled);
    rejectEmits = true;
    await service.nativeReport(player, { characterId: 42, revision: 1, experiencePoints: 100, level: 3, talentPoints: 2 });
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
    console.log("hmp-progression service tests passed");
}

void run();
