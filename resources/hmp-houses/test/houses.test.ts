import assert = require("node:assert");
import configModule = require("../server/config");
import normalizeModule = require("../shared/normalize");
import repositoryModule = require("../server/repository");
import serviceModule = require("../server/service");
import type { HmpHouseId, HmpHouseMembership, HmpHouseMembershipAudit, HmpHousePointTransaction, HmpHouseStanding } from "../types";
import type { HousesRepository, Player, PointDraft, PointFilter } from "../server/internal";

const { house, nativeHouse } = normalizeModule;
const { mapStanding, mapPoint } = repositoryModule;
const { createHousesService, leader, COMMON_ROOMS_KEY, BARRED_ROOMS_KEY } = serviceModule;
const { loadConfig } = configModule;

function now(): Date { return new Date("2026-08-28T12:00:00Z"); }

async function run(): Promise<void> {
    assert.strictEqual(house("GRYFFINDOR"), "gryffindor");
    assert.strictEqual(nativeHouse("hufflepuff"), "Hufflepuff");
    assert.strictEqual(nativeHouse(null), "Unaffiliated");
    assert.throws(() => house("durmstrang"), /must be one of/);
    assert.deepStrictEqual(mapStanding({ house_id: "ravenclaw", points: "25", updated_at: now() }), { house: "ravenclaw", points: 25, updatedAt: now() });
    assert.strictEqual(mapPoint({ id: "1", reference_id: "test:1", house_id: "slytherin", amount: "-5", balance_after: "10", actor_character_id: null, source_resource: "test", reason_text: "dock", metadata_json: "{\"round\":1}", status: "completed", error_text: "", created_at: now(), completed_at: now() }).amount, -5);

    const configFrom = (file: Record<string, unknown>) => loadConfig({
        config: { load: (_path: string, options: { defaults: object }) => ({ ...options.defaults, ...file }), env: { boolean: (_value: unknown, fallback: boolean) => fallback } },
    } as never, { env: {} });
    assert.deepStrictEqual(configFrom({}).commonRoomGroups, [], "nobody gets another house's common room by default");
    assert.strictEqual(configFrom({}).greatHallBanners, "game", "the Great Hall's banners are left to the game by default");
    assert.deepStrictEqual(configFrom({ commonRoomGroups: [{ key: "Staff" }, { key: "prefect", minimumGrade: 2 }] }).commonRoomGroups, [{ key: "staff", minimumGrade: 0 }, { key: "prefect", minimumGrade: 2 }]);
    assert.throws(() => configFrom({ commonRoomGroups: "staff" }), /commonRoomGroups must be an array/);
    assert.strictEqual(configFrom({ greatHallBanners: "Leader" }).greatHallBanners, "leader");
    assert.strictEqual(configFrom({ greatHallBanners: "RAVENCLAW" }).greatHallBanners, "ravenclaw");
    assert.strictEqual(configFrom({ greatHallBanners: "none" }).greatHallBanners, "none");
    assert.throws(() => configFrom({ greatHallBanners: "durmstrang" }), /greatHallBanners must be game, none, leader/);
    assert.strictEqual(configFrom({}).hourglasses, false, "the hourglasses are left to the game by default");
    assert.strictEqual(configFrom({ hourglasses: true }).hourglasses, true);

    const standing = (house: HmpHouseId, points: number): HmpHouseStanding => ({ house, points, updatedAt: now() });
    assert.strictEqual(leader([standing("gryffindor", 10), standing("slytherin", 5), standing("ravenclaw", 0), standing("hufflepuff", 0)]), "gryffindor");
    assert.strictEqual(leader([standing("gryffindor", 10), standing("slytherin", 10), standing("ravenclaw", 0), standing("hufflepuff", 0)]), null, "a tie keeps the banners hanging");
    assert.strictEqual(leader([standing("gryffindor", 0), standing("slytherin", 0), standing("ravenclaw", 0), standing("hufflepuff", 0)]), null, "no points is a tie");
    assert.strictEqual(leader([standing("gryffindor", -5), standing("slytherin", -9)]), "gryffindor");
    assert.strictEqual(leader([]), null);

    const memberships = new Map<number, HmpHouseMembership>();
    const membershipAudit: HmpHouseMembershipAudit[] = [];
    const standings = new Map<HmpHouseId, number>([["gryffindor", 0], ["hufflepuff", 0], ["ravenclaw", 0], ["slytherin", 0]]);
    const transactions = new Map<string, HmpHousePointTransaction>();
    let transactionId = 0;
    const pointFilters: PointFilter[] = [];
    const pointMatches = (entry: HmpHousePointTransaction, house: HmpHouseId | undefined, filter: PointFilter) => {
        pointFilters.push(filter);
        return (!house || entry.house === house) && (!filter.resource || entry.resource === filter.resource)
            && (filter.ageSeconds === undefined || new Date(entry.createdAt).getTime() >= now().getTime() - filter.ageSeconds * 1000);
    };
    const repository: HousesRepository = {
        migrate: async () => undefined,
        membership: async (characterId) => memberships.get(characterId) || null,
        setMembership: async (mutation) => {
            const existing = memberships.get(mutation.characterId);
            if (existing?.house === mutation.house) return { membership: existing, previousHouse: existing.house };
            const value: HmpHouseMembership = { characterId: mutation.characterId, characterName: "Tester", house: mutation.house, assignedByCharacterId: mutation.actorCharacterId, resource: mutation.resource, reason: mutation.reason, createdAt: existing?.createdAt || now(), updatedAt: now() };
            memberships.set(mutation.characterId, value);
            membershipAudit.push({ id: membershipAudit.length + 1, characterId: mutation.characterId, fromHouse: existing?.house || null, toHouse: mutation.house, actorCharacterId: mutation.actorCharacterId, resource: mutation.resource, reason: mutation.reason, createdAt: now() });
            return { membership: value, previousHouse: existing?.house || null };
        },
        clearMembership: async (characterId, actorCharacterId, resource, reason) => {
            const existing = memberships.get(characterId);
            if (!existing) return null;
            memberships.delete(characterId);
            membershipAudit.push({ id: membershipAudit.length + 1, characterId, fromHouse: existing.house, toHouse: null, actorCharacterId, resource, reason, createdAt: now() });
            return existing.house;
        },
        members: async (house, count) => [...memberships.values()].filter((entry) => entry.house === house).slice(0, count),
        membershipHistory: async (characterId, count) => membershipAudit.filter((entry) => entry.characterId === characterId).slice(-count).reverse(),
        standing: async (house) => ({ house, points: standings.get(house)!, updatedAt: now() }),
        standings: async () => [...standings].map(([house, points]) => ({ house, points, updatedAt: now() })),
        pointTransaction: async (reference) => transactions.get(reference) || null,
        beginPoint: async (draft: PointDraft) => {
            const existing = transactions.get(draft.reference);
            if (existing) return { created: false, transaction: existing };
            const transaction: HmpHousePointTransaction = { id: ++transactionId, reference: draft.reference, house: draft.house, amount: draft.amount, balanceAfter: null, actorCharacterId: draft.actorCharacterId, resource: draft.resource, reason: draft.reason, metadata: draft.metadata, status: "pending", error: "", createdAt: now(), completedAt: null };
            transactions.set(draft.reference, transaction);
            return { created: true, transaction };
        },
        applyPoint: async (reference, allowNegative) => {
            const existing = transactions.get(reference)!;
            if (existing.status === "completed") return { applied: false, transaction: existing };
            const balance = standings.get(existing.house)! + existing.amount;
            if (!allowNegative && balance < 0) throw new Error("negative");
            standings.set(existing.house, balance);
            const completed = { ...existing, status: "completed" as const, balanceAfter: balance, completedAt: now() };
            transactions.set(reference, completed);
            return { applied: true, transaction: completed };
        },
        failPoint: async (reference, error) => {
            const existing = transactions.get(reference)!;
            const failed = { ...existing, status: "failed" as const, error, completedAt: now() };
            transactions.set(reference, failed);
            return failed;
        },
        pointHistory: async (house, count, filter = {}) => [...transactions.values()].filter((entry) => pointMatches(entry, house, filter)).slice(-count).reverse(),
        pointTotal: async (house, filter = {}) => [...transactions.values()].filter((entry) => entry.status !== "failed" && pointMatches(entry, house, filter)).reduce((total, entry) => total + entry.amount, 0),
        pendingPoints: async (count) => [...transactions.values()].filter((entry) => entry.status === "pending").slice(0, count),
    };

    const player = { id: 7, nickname: "Tester", house: "Unaffiliated" as const, commonRooms: [] as NonNullable<Player["commonRooms"]>, commonRoomsBarred: [] as NonNullable<Player["commonRoomsBarred"]> } as Player;
    const character = { id: 42, accountId: 1, slot: 1, name: "Tester", status: "active", createdAt: now(), updatedAt: now(), deletedAt: null };
    const groups = new Map<string, { scope: "character"; key: string; grade: number; metadata: Record<string, unknown> }>();
    const emitted: Array<{ name: string; payload: unknown }> = [];
    const characterMetadata = new Map<string, unknown>();
    let effectiveGroups: Array<{ scope: "account"; key: string; grade: number; metadata: Record<string, unknown> }> = [];
    let effectiveReads = 0;
    const core = {
        characters: { active: () => character },
        sessions: { all: () => [{ player, playerId: 7, account: {}, principal: {}, character, connectedAt: "" }] },
        metadata: {
            getCharacter: async (_id: number, key: string) => characterMetadata.get(key),
            setCharacter: async (_id: number, key: string, value: unknown) => { characterMetadata.set(key, value); return value; },
        },
        groups: {
            effective: async () => { effectiveReads++; return effectiveGroups; },
            listCharacter: async () => [...groups.values()],
            setCharacter: async (_id: number, key: string, grade: number, metadata: Record<string, unknown>) => { const value = { scope: "character" as const, key, grade, metadata }; groups.set(key, value); return value; },
            removeCharacter: async (_id: number, key: string) => groups.delete(key),
        },
    };
    const baseConfig = { enableCommands: true, houseCommand: "house", pointsCommand: "points", adminGroups: [], groupPrefix: "house:", allowNegativePoints: true, commonRoomGroups: [], greatHallBanners: "game" as const, hourglasses: false };
    const service = createHousesService({
        repository, core: core as never, events: { emit: (name, payload) => { emitted.push({ name, payload }); } },
        logger: { info: () => true, warn: () => true, error: () => true },
        config: baseConfig,
        migrations: [], now: () => now().getTime(),
    });
    await service.start();
    await service.membership.set(player, "gryffindor", { resource: "hmp-sorting", actor: player, reason: "sorted" });
    assert.strictEqual(player.house, "Gryffindor");
    assert.ok(groups.has("house:gryffindor"));
    await service.membership.set(player, "slytherin", { resource: "hmp-admin", actor: player });
    assert.strictEqual(groups.has("house:gryffindor"), false);
    assert.ok(groups.has("house:slytherin"));
    assert.strictEqual((await service.membership.history(42)).length, 2);
    assert.strictEqual(await service.membership.clear(player, { resource: "hmp-admin", actor: player }), true);
    assert.strictEqual(player.house, "Unaffiliated");
    assert.strictEqual(groups.size, 0);

    const options = { reference: "quidditch:match-1:winner", resource: "hmp-quidditch", actor: player, metadata: { matchId: 1 } };
    const awarded = await service.points.award("gryffindor", 50, options);
    assert.strictEqual(awarded.balanceAfter, 50);
    assert.strictEqual((await service.points.award("gryffindor", 50, options)).balanceAfter, 50);
    await service.points.deduct("gryffindor", 10, { ...options, reference: "duels:penalty-1", resource: "hmp-duels" });
    assert.strictEqual((await service.points.get("gryffindor")).points, 40);
    await assert.rejects(() => service.points.award("slytherin", 50, options), /reused for a different operation/);
    assert.strictEqual(emitted.filter((event) => event.name === "hmp:houses:points").length, 2);
    assert.strictEqual(emitted.filter((event) => event.name === "hmp:houses:changed").length, 3);
    assert.strictEqual(service.status().state, "ready");
    // Filters narrow the history and give a total with no row limit; the time bound reaches the repository as an age.
    assert.deepStrictEqual((await service.points.history(undefined, 50, { resource: "hmp-duels" })).map((row) => row.reference), ["duels:penalty-1"]);
    assert.strictEqual(await service.points.total("gryffindor"), 40);
    assert.strictEqual(await service.points.total("gryffindor", { resource: "hmp-quidditch" }), 50);
    assert.strictEqual(await service.points.total("slytherin", { resource: "hmp-quidditch" }), 0);
    pointFilters.length = 0;
    assert.strictEqual(await service.points.total("gryffindor", { resource: "hmp-quidditch", since: new Date(now().getTime() - 90_500) }), 50);
    assert.deepStrictEqual(pointFilters[0], { resource: "hmp-quidditch", ageSeconds: 91 }, "the age is rounded up");
    pointFilters.length = 0;
    await service.points.total("gryffindor", { since: now().getTime() + 60_000 });
    assert.deepStrictEqual(pointFilters[0], { ageSeconds: 0 }, "a future bound is an age of zero");
    await assert.rejects(() => service.points.history("gryffindor", 10, { since: "never" }), /since must be a date/);
    const queries: Array<{ sql: string; values: unknown }> = [];
    const sqlRepository = repositoryModule.createRepository({
        transaction: async () => undefined, query: async (sql: string, values: unknown) => { queries.push({ sql, values }); return []; },
        scalar: async (sql: string, values: unknown) => { queries.push({ sql, values }); return "120"; },
    } as never);
    await sqlRepository.pointHistory("ravenclaw", 20, { resource: "hmp-housewars", ageSeconds: 300 });
    assert.strictEqual(await sqlRepository.pointTotal("ravenclaw", { resource: "hmp-housewars", ageSeconds: 3600 }), 120);
    assert.deepStrictEqual(queries, [
        { sql: "SELECT * FROM hmp_house_point_transactions WHERE house_id = ? AND source_resource = ? AND created_at >= CURRENT_TIMESTAMP - INTERVAL ? SECOND ORDER BY id DESC LIMIT 20", values: ["ravenclaw", "hmp-housewars", 300] },
        { sql: "SELECT COALESCE(SUM(amount), 0) FROM hmp_house_point_transactions WHERE status <> 'failed' AND house_id = ? AND source_resource = ? AND created_at >= CURRENT_TIMESTAMP - INTERVAL ? SECOND", values: ["ravenclaw", "hmp-housewars", 3600] },
    ]);

    // Common-room grants live on the character and reach the online player at once, by player or character id.
    assert.deepStrictEqual(await service.commonRooms.list(player), []);
    assert.strictEqual(await service.commonRooms.grant(player, "ravenclaw"), true);
    assert.deepStrictEqual(player.commonRooms, ["Ravenclaw"]);
    assert.strictEqual(await service.commonRooms.grant(player, "ravenclaw"), false);
    assert.strictEqual(await service.commonRooms.grant(42, "SLYTHERIN" as HmpHouseId), true);
    assert.deepStrictEqual(player.commonRooms, ["Ravenclaw", "Slytherin"]);
    assert.deepStrictEqual(characterMetadata.get(COMMON_ROOMS_KEY), ["ravenclaw", "slytherin"]);
    await assert.rejects(() => service.commonRooms.grant(player, "durmstrang" as HmpHouseId), /must be one of/);
    assert.strictEqual(await service.commonRooms.revoke(player, "ravenclaw"), true);
    assert.strictEqual(await service.commonRooms.revoke(player, "ravenclaw"), false);
    assert.deepStrictEqual(player.commonRooms, ["Slytherin"]);
    assert.strictEqual(await service.commonRooms.clear(player), 1);
    assert.deepStrictEqual(player.commonRooms, []);
    assert.strictEqual(effectiveReads, 0, "without commonRoomGroups no group is read");
    // A character load re-applies what the character was granted.
    characterMetadata.set(COMMON_ROOMS_KEY, ["hufflepuff", "durmstrang"]);
    await service.characterLoaded(player);
    assert.deepStrictEqual(player.commonRooms, ["Hufflepuff"]);
    characterMetadata.delete(COMMON_ROOMS_KEY);

    // Changes sent together all count, whether the target is the player or the character id.
    assert.deepStrictEqual(await Promise.all([service.commonRooms.grant(player, "ravenclaw"), service.commonRooms.grant(42, "slytherin"), service.commonRooms.grant(player, "hufflepuff")]), [true, true, true]);
    assert.deepStrictEqual(player.commonRooms, ["Hufflepuff", "Ravenclaw", "Slytherin"], "grants made together overwrote each other");
    await Promise.all([service.commonRooms.revoke(player, "ravenclaw"), service.commonRooms.grant(player, "gryffindor")]);
    assert.deepStrictEqual(await service.commonRooms.list(player), ["gryffindor", "hufflepuff", "slytherin"]);
    await service.commonRooms.clear(player);
    await Promise.all((["gryffindor", "hufflepuff", "ravenclaw", "slytherin"] as HmpHouseId[]).map((entry) => service.commonRooms.bar(player, entry)));
    assert.strictEqual(player.commonRoomsBarred?.length, 4, "bars set together overwrote each other");
    await Promise.all((["gryffindor", "hufflepuff", "ravenclaw", "slytherin"] as HmpHouseId[]).map((entry) => service.commonRooms.unbar(player, entry)));
    assert.deepStrictEqual(await service.commonRooms.barred(player), []);
    characterMetadata.delete(COMMON_ROOMS_KEY);

    // A bar keeps an entrance shut for the character, their own house's included, and is kept on the character too.
    assert.deepStrictEqual(await service.commonRooms.barred(player), []);
    assert.strictEqual(await service.commonRooms.bar(player, "slytherin"), true);
    assert.strictEqual(await service.commonRooms.bar(42, "gryffindor"), true);
    assert.strictEqual(await service.commonRooms.bar(player, "slytherin"), false);
    assert.deepStrictEqual(player.commonRoomsBarred, ["Gryffindor", "Slytherin"]);
    assert.deepStrictEqual(characterMetadata.get(BARRED_ROOMS_KEY), ["gryffindor", "slytherin"]);
    assert.strictEqual(await service.commonRooms.unbar(player, "gryffindor"), true);
    assert.strictEqual(await service.commonRooms.unbar(player, "gryffindor"), false);
    assert.deepStrictEqual(player.commonRoomsBarred, ["Slytherin"]);
    await assert.rejects(() => service.commonRooms.bar(player, "durmstrang" as HmpHouseId), /must be one of/);
    player.commonRoomsBarred = [];
    await service.characterLoaded(player);
    assert.deepStrictEqual(player.commonRoomsBarred, ["Slytherin"], "a character load re-applies the bars");

    const announced = () => emitted.filter((event) => event.name === "hmp:houses:points").length;
    const announcedBefore = announced();
    const pointsBefore = (await service.points.get("hufflepuff")).points;
    const twice = { reference: "quidditch:match-2:winner", resource: "hmp-quidditch" };
    const [first, second] = await Promise.all([service.points.award("hufflepuff", 5, twice), service.points.award("hufflepuff", 5, twice)]);
    assert.strictEqual(first.id, second.id);
    assert.strictEqual((await service.points.get("hufflepuff")).points, pointsBefore + 5);
    assert.strictEqual(announced(), announcedBefore + 1, "one transaction was announced twice");
    const raced = { reference: "quidditch:match-3:winner", resource: "hmp-quidditch" };
    await repository.beginPoint({ reference: raced.reference, house: "hufflepuff", amount: 3, actorCharacterId: null, resource: raced.resource, reason: "", metadata: {} });
    await Promise.all([service.points.recover(raced.reference), service.points.award("hufflepuff", 3, raced)]);
    assert.strictEqual((await service.points.get("hufflepuff")).points, pointsBefore + 8);
    assert.strictEqual(announced(), announcedBefore + 2, "a recovered transaction was announced twice");

    await service.stop();
    assert.deepStrictEqual(player.commonRooms, [], "stopping takes the access back");
    assert.deepStrictEqual(player.commonRoomsBarred, [], "stopping lifts the bars");
    // A restarted resource gives the grants and bars back to every player already in a character.
    characterMetadata.set(COMMON_ROOMS_KEY, ["ravenclaw"]);
    const restarted = createHousesService({
        repository, core: core as never, events: { emit: () => undefined },
        logger: { info: () => true, warn: () => true, error: () => true }, config: baseConfig, migrations: [], now: () => now().getTime(),
    });
    await restarted.resume();
    assert.deepStrictEqual(player.commonRooms, ["Ravenclaw"], "a restart gives the grants back");
    assert.deepStrictEqual(player.commonRoomsBarred, ["Slytherin"], "and the bars");
    await restarted.stop();
    characterMetadata.delete(COMMON_ROOMS_KEY);
    characterMetadata.delete(BARRED_ROOMS_KEY);

    let failMigrations = 1;
    const flaky = createHousesService({
        repository: { ...repository, migrate: async () => { if (failMigrations-- > 0) throw new Error("hmp-mysql is not ready"); } },
        core: core as never, events: { emit: () => undefined }, logger: { info: () => true, warn: () => true, error: () => true }, config: baseConfig, migrations: [],
    });
    await assert.rejects(flaky.start(), /not ready/);
    assert.strictEqual(flaky.status().state, "degraded");
    await flaky.start();
    assert.strictEqual(flaky.status().state, "ready", "the second start succeeds once the database is there");
    await flaky.stop();

    // commonRoomGroups open every common room and follow group changes.
    const warnings: string[] = [];
    const logger = { info: () => true, warn: (message: unknown) => { warnings.push(String(message)); return true; }, error: () => true };
    const staffed = createHousesService({
        repository, core: core as never, events: { emit: () => undefined }, logger,
        config: { ...baseConfig, commonRoomGroups: [{ key: "staff", minimumGrade: 1 }] }, migrations: [],
    });
    effectiveGroups = [{ scope: "account", key: "staff", grade: 0, metadata: {} }];
    assert.deepStrictEqual(await staffed.commonRooms.sync(player), []);
    effectiveGroups = [{ scope: "account", key: "Staff", grade: 1, metadata: {} }];
    const reads = effectiveReads;
    await staffed.groupsChanged({ action: "set", ownerId: 1, group: { key: "house:gryffindor" } });
    assert.strictEqual(effectiveReads, reads, "a change to another group re-syncs nobody");
    await staffed.groupsChanged({ action: "set", ownerId: 1, group: { key: "staff" } });
    assert.deepStrictEqual(player.commonRooms, ["Gryffindor", "Hufflepuff", "Ravenclaw", "Slytherin"]);
    effectiveGroups = [];
    await staffed.groupsChanged({ action: "remove", scope: "account", ownerId: 1, key: "staff" });
    assert.deepStrictEqual(player.commonRooms, []);
    effectiveGroups = [{ scope: "account", key: "staff", grade: 1, metadata: {} }];
    await staffed.characterLoaded(player);
    assert.strictEqual(player.commonRooms?.length, 4);
    await staffed.stop();
    assert.deepStrictEqual(player.commonRooms, []);

    // An older host has no player.commonRooms: access does nothing, and warns once only when someone would get some.
    const olderPlayer = { id: 8, nickname: "Older", house: "Unaffiliated" as const } as Player;
    const older = createHousesService({
        repository, core: { ...core, sessions: { all: () => [{ player: olderPlayer, playerId: 8, account: {}, principal: {}, character, connectedAt: "" }] } } as never,
        events: { emit: () => undefined }, logger, config: { ...baseConfig, commonRoomGroups: [{ key: "staff", minimumGrade: 1 }] }, migrations: [],
    });
    effectiveGroups = [];
    assert.strictEqual(await older.commonRooms.sync(olderPlayer), null);
    assert.deepStrictEqual(warnings, []);
    effectiveGroups = [{ scope: "account", key: "staff", grade: 1, metadata: {} }];
    await older.characterLoaded(olderPlayer);
    await older.groupsChanged({ action: "set", ownerId: 1, group: { key: "staff" } });
    assert.strictEqual(olderPlayer.commonRooms, undefined);
    assert.strictEqual(warnings.length, 1);
    assert.match(warnings[0], /needs a HogwartsMP host with player.commonRooms/);
    await older.stop();

    // A host before ArcaneMP 1.18 has no player.commonRoomsBarred: a bar is kept but shuts nothing, and warns once.
    warnings.length = 0;
    const unbarrable = { id: 7, nickname: "Tester", house: "Unaffiliated" as const, commonRooms: [] as NonNullable<Player["commonRooms"]> } as Player;
    const noBars = createHousesService({ repository, core: core as never, events: { emit: () => undefined }, logger, config: baseConfig, migrations: [] });
    assert.deepStrictEqual(await noBars.commonRooms.sync(unbarrable), []);
    assert.deepStrictEqual(warnings, [], "nothing barred, nothing to warn about");
    assert.strictEqual(await noBars.commonRooms.bar(unbarrable, "ravenclaw"), true);
    await noBars.characterLoaded(unbarrable);
    assert.strictEqual(unbarrable.commonRoomsBarred, undefined);
    assert.strictEqual(warnings.length, 1);
    assert.match(warnings[0], /needs a HogwartsMP host with player.commonRoomsBarred/);
    await noBars.stop();
    characterMetadata.delete(BARRED_ROOMS_KEY);

    // A fixed house hangs at start and "game" comes back at stop; "game" itself never touches the host.
    // The player switches character while a read or change for the first one waits: nothing of it reaches the second.
    for (const [change, call] of Object.entries({
        sync: (houses, switcher) => houses.membership.sync(switcher),
        set: (houses, switcher) => houses.membership.set(switcher, "gryffindor", { resource: "test" }),
        clear: (houses, switcher) => houses.membership.clear(switcher, { resource: "test" }),
        "common rooms": (houses, switcher) => houses.commonRooms.sync(switcher),
        "barred rooms": (houses, switcher) => houses.commonRooms.bar(switcher, "ravenclaw"),
    } as Record<string, (houses: ReturnType<typeof createHousesService>, switcher: Player) => Promise<unknown>>)) {
        const switcher = { id: 9, nickname: "Switcher", house: "Slytherin", commonRooms: ["Slytherin"], commonRoomsBarred: ["Slytherin"] } as unknown as Player;
        let playing = { id: 1 };
        let answer = () => {};
        const slow = new Promise<void>((resolve) => { answer = resolve; });
        // A bar reads the list, writes it and then reads it back for the player; the switch comes at that last read.
        let quickReads = change === "barred rooms" ? 1 : 0;
        const changes: Array<{ player: Player | null }> = [];
        const switching = createHousesService({
            repository: {
                ...repository,
                membership: async () => { await slow; return { house: "gryffindor" } as never; },
                setMembership: async () => { await slow; return { membership: { house: "gryffindor" } as never, previousHouse: null }; },
                clearMembership: async () => { await slow; return "gryffindor"; },
            },
            core: {
                ...core,
                characters: { active: () => playing },
                sessions: { all: () => [{ player: switcher, character: playing }] },
                metadata: { ...core.metadata, getCharacter: async () => { if (quickReads-- <= 0) await slow; return ["gryffindor"]; } },
            } as never,
            events: { emit: (_name, payload) => { changes.push(payload as never); } }, logger, config: baseConfig, migrations: [],
        });
        await switching.start();
        const pending = call(switching, switcher);
        await new Promise((resolve) => setImmediate(resolve));
        playing = { id: 2 };
        answer();
        await pending;
        assert.deepStrictEqual([switcher.house, switcher.commonRooms, switcher.commonRoomsBarred], ["Slytherin", ["Slytherin"], ["Slytherin"]], `${change} reached the next character`);
        assert.ok(changes.every((entry) => entry.player === null), `${change} named the player for a character they left`);
        await switching.stop();
    }

    const hung: string[] = [];
    const world = { setGreatHallBanners: (banners: string) => { hung.push(banners); return true; } };
    const fixed = createHousesService({ repository, core: core as never, events: { emit: () => undefined }, logger, config: { ...baseConfig, greatHallBanners: "slytherin" }, migrations: [], world });
    await fixed.start();
    await fixed.stop();
    assert.deepStrictEqual(hung, ["Slytherin", "game"]);
    hung.length = 0;
    const untouched = createHousesService({ repository, core: core as never, events: { emit: () => undefined }, logger, config: baseConfig, migrations: [], world });
    await untouched.start();
    await untouched.stop();
    assert.deepStrictEqual(hung, []);

    // "leader" hangs the House Cup leader's, follows points, and keeps the banners on a tie.
    const leading = createHousesService({ repository, core: core as never, events: { emit: () => undefined }, logger, config: { ...baseConfig, greatHallBanners: "leader" }, migrations: [], world });
    await leading.start();
    assert.deepStrictEqual(hung, ["Gryffindor"], "Gryffindor leads with 40");
    await leading.points.award("slytherin", 40, { reference: "banners:tie", resource: "test" });
    assert.deepStrictEqual(hung, ["Gryffindor"], "a tie keeps Gryffindor's banners");
    await leading.points.award("slytherin", 1, { reference: "banners:lead", resource: "test" });
    assert.deepStrictEqual(hung, ["Gryffindor", "Slytherin"]);
    await leading.points.award("slytherin", 1, { reference: "banners:extend", resource: "test" });
    assert.deepStrictEqual(hung, ["Gryffindor", "Slytherin"], "the same leader is not hung again");
    await leading.stop();
    assert.deepStrictEqual(hung, ["Gryffindor", "Slytherin", "game"]);

    // An older host has no World.setGreatHallBanners: the setting does nothing and warns once.
    warnings.length = 0;
    const bannerless = createHousesService({ repository, core: core as never, events: { emit: () => undefined }, logger, config: { ...baseConfig, greatHallBanners: "leader" }, migrations: [], world: {} });
    await bannerless.start();
    await bannerless.points.award("ravenclaw", 100, { reference: "banners:older", resource: "test" });
    await bannerless.stop();
    assert.strictEqual(warnings.length, 1);
    assert.match(warnings[0], /greatHallBanners needs a HogwartsMP host with World.setGreatHallBanners/);

    // The hourglasses show the ledger from start, follow every completed change, and stay inside the host's range.
    const filled: Array<Record<string, number>> = [];
    const housePoints = { setAll: (points: Record<string, number>) => { filled.push(points); return true; } };
    const hourglasses = createHousesService({ repository, core: core as never, events: { emit: () => undefined }, logger, config: { ...baseConfig, hourglasses: true }, migrations: [], housePoints });
    await hourglasses.start();
    const shown = Object.fromEntries((await hourglasses.points.standings()).map((row) => [nativeHouse(row.house), row.points]));
    assert.deepStrictEqual(filled, [shown]);
    await hourglasses.points.award("ravenclaw", 5, { reference: "hourglasses:award", resource: "test" });
    assert.strictEqual(filled.at(-1)?.Ravenclaw, shown.Ravenclaw + 5);
    await hourglasses.points.award("hufflepuff", 2_000_000, { reference: "hourglasses:limit", resource: "test" });
    assert.strictEqual(filled.at(-1)?.Hufflepuff, 1_000_000);
    await hourglasses.stop();
    // Turned off, or on a host without HousePoints, nothing is filled and nothing is warned.
    const count = filled.length;
    warnings.length = 0;
    for (const options of [{ config: baseConfig, housePoints }, { config: { ...baseConfig, hourglasses: true }, housePoints: {} }]) {
        const quiet = createHousesService({ repository, core: core as never, events: { emit: () => undefined }, logger, migrations: [], ...options });
        await quiet.start();
        await quiet.points.award("slytherin", 1, { reference: `hourglasses:quiet:${options.config.hourglasses}`, resource: "test" });
        await quiet.stop();
    }
    assert.strictEqual(filled.length, count);
    assert.deepStrictEqual(warnings, []);

    // A rejected deduction stays failed after recovery, but a transient read can be retried.
    const held = { id: 1, reference_id: "cup:held", house_id: "gryffindor", amount: -25, actor_character_id: null,
        source_resource: "test", status: "pending", balance_after: null as number | null, error_text: "" };
    let balance = 10;
    let unavailable = true;
    const tx = {
        single: async (sql: string) => {
            if (!sql.includes("hmp_house_standings")) return held;
            if (unavailable) throw new Error("read interrupted");
            return { house_id: held.house_id, points: balance };
        },
        update: async (sql: string, [value]: [string | number]) => {
            if (sql.includes("SET status = 'failed'")) Object.assign(held, { status: "failed", error_text: value });
            else if (sql.includes("SET status = 'completed'")) Object.assign(held, { status: "completed", balance_after: value });
            else if (sql.includes("SET points")) balance = Number(value);
            return 1;
        },
    };
    const ledger = repositoryModule.createRepository({
        migrate: async () => undefined, single: tx.single, query: async () => held.status === "pending" ? [held] : [],
        transaction: async (work: (t: typeof tx) => Promise<unknown>) => {
            const original = { ...held }, previous = balance;
            try { return await work(tx); }
            catch (error) {
                Object.assign(held, original);
                balance = previous;
                throw error;
            }
        },
    } as never);
    const cup = createHousesService({ repository: ledger, core: core as never, events: { emit: () => undefined },
        logger, config: { ...baseConfig, allowNegativePoints: false }, migrations: [] });
    const recover = () => cup.points.recover(held.reference_id);
    await assert.rejects(recover, /read interrupted/);
    assert.strictEqual((await cup.points.pending()).length, 1);
    unavailable = false;
    await assert.rejects(recover, /negative House Cup balance/);
    assert.strictEqual(held.status, "failed", "a rejected recovery must leave the pending queue");
    assert.strictEqual((await cup.points.pending()).length, 0);
    balance = 50;
    await assert.rejects(recover, /failed/);
    assert.strictEqual(balance, 50);
    Object.assign(held, { reference_id: "cup:valid", status: "pending", error_text: "" });
    assert.strictEqual((await recover()).balanceAfter, 25);
    assert.strictEqual((await recover()).balanceAfter, 25);
    assert.strictEqual(balance, 25);
    await cup.stop();

    // A failed refresh after commit cannot turn the payout into an error or lose its event.
    for (const read of ["pendingPoints", "standing"] as const) {
        const notices: Array<{ transaction: HmpHousePointTransaction; standing: HmpHouseStanding; recovered?: boolean }> = [];
        const refresh = { ...repository };
        const cup = createHousesService({ repository: refresh, core: core as never,
            events: { emit: (name, payload) => { if (name === "hmp:houses:points") notices.push(payload as typeof notices[number]); } },
            logger, config: { ...baseConfig, hourglasses: true }, migrations: [], housePoints });
        await cup.start();
        for (const recovery of [false, true]) {
            const reference = `cup:${read}:${recovery}`;
            const options = { reference, resource: "test" };
            if (recovery) await repository.beginPoint({ ...options, house: "ravenclaw", amount: 15, actorCharacterId: null, reason: "", metadata: {} });
            const before = (await cup.points.get("ravenclaw")).points;
            const action = () => recovery ? cup.points.recover(reference) : cup.points.award("ravenclaw", 15, options);
            warnings.length = 0;
            const fail = () => { throw new Error("refresh interrupted"); };
            refresh[read] = recovery ? fail : (): Promise<never> => Promise.reject(new Error("refresh interrupted"));
            const saved = await action();
            Object.assign(refresh, { [read]: repository[read] });
            assert.strictEqual(saved.balanceAfter, before + 15);
            assert.match(warnings.join(" "), /refresh interrupted/);
            assert.strictEqual(filled.at(-1)?.Ravenclaw, before + 15);
            assert.strictEqual((await action()).id, saved.id);
            assert.strictEqual((await cup.points.get("ravenclaw")).points, before + 15);
            const sent = notices.filter((event) => event.transaction.reference === reference);
            assert.strictEqual(sent.length, 1);
            assert.strictEqual(sent[0].standing.points, before + 15);
            assert.strictEqual(!!sent[0].recovered, recovery);
        }
        await cup.stop();
    }
}

run().then(() => console.log("hmp-houses tests passed"));
