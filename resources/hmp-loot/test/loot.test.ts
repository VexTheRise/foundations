import assert = require("node:assert");
import configModule = require("../server/config");
import serviceModule = require("../server/service");
import type { HmpLootDefinition, HmpLootFamilies, HmpLootItem, HmpLootPolicy, HmpLootRecord, HmpLootSpotFamily, HmpLootSpotTake, HmpLootTake } from "../types";
import type { LootConfig, LootRepository, NativeLootSpots } from "../server/internal";

const { loadConfig } = configModule;
const { createLootService } = serviceModule;

interface FakePlayer { id: number; nickname: string; characterId: number | null }
type View = { items?: HmpLootItem[]; locked?: boolean } | null;

const EGGS = [{ itemId: "AshwinderEggs", count: 3 }];

function definition(key: string, scope: "character" | "shared", respawnSeconds: number | null, kind: HmpLootDefinition["kind"] = "chest"): HmpLootDefinition {
    return { key, kind, position: { x: 1, y: 2, z: 3 }, yaw: 90, items: EGGS, scope, respawnSeconds };
}

function fakeRepository(seed: HmpLootRecord[] = []) {
    const rows = new Map(seed.map((row) => [`${row.key}/${row.characterId ?? 0}`, row]));
    const calls: string[] = [];
    const repository: LootRepository = {
        async start() { calls.push("start"); },
        async loadAll() { return [...rows.values()]; },
        async put(record) { calls.push(`put ${record.key}/${record.characterId ?? 0}`); rows.set(`${record.key}/${record.characterId ?? 0}`, record); },
        async remove(key, characterId, takenAt?: number, respawnAt?: number | null) {
            calls.push(`remove ${key}/${characterId ?? 0}`);
            const id = `${key}/${characterId ?? 0}`;
            const row = rows.get(id);
            if (takenAt === undefined || (row?.takenAt === takenAt && row.respawnAt === respawnAt)) rows.delete(id);
        },
    };
    return { repository, rows, calls };
}

function fakeNative() {
    let nextId = 10;
    const placed = new Map<number, { kind: string; items: HmpLootItem[]; mode: string; model?: string }>();
    const views = new Map<string, View>();
    const calls: string[] = [];
    const suppressedCalls: Array<Partial<HmpLootFamilies>> = [];
    const lootables = {
        place(kind: string, _x: number, _y: number, _z: number, _yaw: number, options: { items: HmpLootItem[]; mode: "shared" | "perPlayer"; model?: string }) {
            if (kind === "barrel") throw new TypeError("kind must be chest, moonstone or foragable");
            const id = nextId++;
            placed.set(id, { kind, items: options.items, mode: options.mode, model: options.model });
            return id;
        },
        setItems(id: number, items: HmpLootItem[]) { calls.push(`setItems ${id} ${items.length}`); placed.get(id)!.items = items; return true; },
        setView(id: number, player: FakePlayer, view: View) { calls.push(`setView ${id} #${player.id} ${JSON.stringify(view)}`); views.set(`${id}/${player.id}`, view); return true; },
        remove(id: number) { calls.push(`remove ${id}`); return placed.delete(id); },
    };
    const world = {
        lootSuppressed: { chests: false, moonstones: false, foragables: false, pouches: false },
        suppressLoot(families: Partial<HmpLootFamilies>) { suppressedCalls.push(families); return true; },
    };
    return { lootables, world, placed, views, calls, suppressedCalls };
}

function makeConfig(lootables: HmpLootDefinition[], suppressGameLoot: HmpLootFamilies = { chests: true, moonstones: true, foragables: false, pouches: false, coins: false }, extra: Partial<LootConfig> = {}): LootConfig {
    return {
        command: "loot", enableCommands: true, adminGroups: [], suppressGameLoot, lootables, sweepMs: 1000,
        gameLoot: { moonstones: null, foragables: null }, lootSpots: { mode: null, respawnSeconds: null, yield: null, kinds: {} },
        ...extra,
    };
}

// A 1.11 to 1.15 host: World.lootPolicy/setLootPolicy and LootSpots, with the policy another owner may have set,
// beside World.suppressLoot.
function fakePolicyHost(found: Record<HmpLootSpotFamily, HmpLootPolicy>, suppressed: Partial<HmpLootFamilies> = {}) {
    const native = fakeNative();
    const policy = { ...found };
    const policyCalls: Array<Partial<Record<HmpLootSpotFamily, HmpLootPolicy>>> = [];
    const spotCalls: string[] = [];
    const world = {
        lootSuppressed: { ...native.world.lootSuppressed, ...suppressed },
        suppressLoot: native.world.suppressLoot,
        get lootPolicy() { return { ...policy }; },
        setLootPolicy(change: Partial<Record<HmpLootSpotFamily, HmpLootPolicy>>) { policyCalls.push(change); Object.assign(policy, change); return true; },
    };
    const kinds = [{ kind: "Moonstone_S", family: "moonstones" as const }, { kind: "Moonstone_L", family: "moonstones" as const }, { kind: "Horklump", family: "foragables" as const }];
    const spots: NativeLootSpots = {
        mode: "shared",
        get: (id) => (id === "12_34:Horklump_7" ? { kind: "Horklump", family: "foragables" } : null),
        getKinds: () => kinds,
        setMode(mode) { spotCalls.push(`mode ${mode}`); return true; },
        setRespawnSeconds(seconds, kind) { spotCalls.push(`respawn ${seconds} ${kind ?? "*"}`); return true; },
        setYield(count, kind) { spotCalls.push(`yield ${JSON.stringify(count)} ${kind ?? "*"}`); return true; },
    };
    return { ...native, world, spots, policy, policyCalls, spotCalls };
}

// An ArcaneMP 1.16 host: World.suppressLoot and World.lootSuppressed are gone; the policy and LootSpots remain.
function fakeArcaneHost(found: Record<HmpLootSpotFamily, HmpLootPolicy>) {
    const host = fakePolicyHost(found);
    const world = {
        get lootPolicy() { return { ...host.policy }; },
        setLootPolicy: host.world.setLootPolicy,
    };
    return { ...host, world };
}

function captureLogger() {
    const warnings: string[] = [];
    return { warnings, logger: { warn: (message: string) => { warnings.push(message); return true; }, info: () => true } };
}

async function run(): Promise<void> {
    // Config: defaults, a full entry, and the validation errors a server owner will hit.
    const defaults = { lootables: [] };
    const Hmp = (loaded: Record<string, unknown>) => ({ config: { load: (_path: string, options: { defaults: Record<string, unknown> }) => ({ ...options.defaults, ...loaded }), env: { boolean: (_v: unknown, fallback: boolean) => fallback } } });
    const config = loadConfig(Hmp(defaults) as never, { env: {} as NodeJS.ProcessEnv });
    assert.strictEqual(config.command, "loot");
    assert.deepStrictEqual(config.suppressGameLoot, { chests: false, moonstones: false, foragables: false, pouches: false, coins: false });
    assert.strictEqual(loadConfig(Hmp(defaults) as never, { env: { HMP_LOOT_COMMAND: "LOOTS" } as NodeJS.ProcessEnv }).command, "loots");
    const full = loadConfig(Hmp({
        suppressGameLoot: { chests: true, pouches: true },
        lootables: [{ key: "courtyard.chest", position: { x: 1, y: 2, z: 3 }, items: [{ itemId: "AshwinderEggs" }], respawnSeconds: 60 }],
    }) as never, { env: {} as NodeJS.ProcessEnv });
    assert.deepStrictEqual(full.suppressGameLoot, { chests: true, moonstones: false, foragables: false, pouches: true, coins: false });
    assert.deepStrictEqual(full.lootables[0], { key: "courtyard.chest", kind: "chest", position: { x: 1, y: 2, z: 3 }, yaw: 0, items: [{ itemId: "AshwinderEggs", count: 1 }], scope: "character", respawnSeconds: 60 });
    const bad = (lootables: unknown[], pattern: RegExp) => assert.throws(() => loadConfig(Hmp({ lootables }) as never, { env: {} as NodeJS.ProcessEnv }), pattern);
    const model = "/Game/Gameplay/Interactive/Chests/Blueprints/BP_Chest_Hogwarts_Large.BP_Chest_Hogwarts_Large_C";
    assert.strictEqual(loadConfig(Hmp({ lootables: [{ key: "a", model, position: { x: 0, y: 0, z: 0 } }] }) as never, { env: {} as NodeJS.ProcessEnv }).lootables[0].model, model);
    bad([{ key: "a", model: "/Game/".padEnd(257, "x"), position: { x: 0, y: 0, z: 0 } }], /model must be a non-empty string up to 256 characters/);
    bad([{ key: "a", kind: "barrel", position: { x: 0, y: 0, z: 0 } }], /kind must be/);
    bad([{ key: "a b", position: { x: 0, y: 0, z: 0 } }], /key must be/);
    bad([{ key: "a", position: { x: 0, y: 0 } }], /position.z must be a number/);
    bad([{ key: "a", scope: "guild", position: { x: 0, y: 0, z: 0 } }], /scope must be/);
    bad([{ key: "a", respawnSeconds: 0, position: { x: 0, y: 0, z: 0 } }], /respawnSeconds must be a positive integer/);
    bad([{ key: "a", items: [{ itemId: "X", count: 0 }], position: { x: 0, y: 0, z: 0 } }], /count must be a positive integer/);
    bad([{ key: "a", position: { x: 0, y: 0, z: 0 } }, { key: "a", position: { x: 0, y: 0, z: 0 } }], /used twice/);
    assert.throws(() => loadConfig(Hmp({ suppressGameLoot: { chests: "yes" } }) as never, { env: {} as NodeJS.ProcessEnv }), /suppressGameLoot.chests must be a boolean/);

    // The game's own spots: no policy and no LootSpots settings unless configured.
    assert.deepStrictEqual(config.gameLoot, { moonstones: null, foragables: null });
    assert.deepStrictEqual(config.lootSpots, { mode: null, respawnSeconds: null, yield: null, kinds: {} });
    const spotted = loadConfig(Hmp({
        gameLoot: { moonstones: "server" },
        lootSpots: { mode: "perPlayer", respawnSeconds: 1800, yield: [1, 3], kinds: { Moonstone_L: { yield: 5 }, foragables: { respawnSeconds: 0.5 } } },
    }) as never, { env: {} as NodeJS.ProcessEnv });
    assert.deepStrictEqual(spotted.gameLoot, { moonstones: "server", foragables: null });
    assert.deepStrictEqual(spotted.lootSpots, { mode: "perPlayer", respawnSeconds: 1800, yield: [1, 3], kinds: { Moonstone_L: { yield: 5 }, foragables: { respawnSeconds: 0.5 } } });
    const badLoot = (loaded: Record<string, unknown>, pattern: RegExp) => assert.throws(() => loadConfig(Hmp(loaded) as never, { env: {} as NodeJS.ProcessEnv }), pattern);
    badLoot({ gameLoot: "server" }, /gameLoot must be an object/);
    badLoot({ gameLoot: { foragables: "off" } }, /gameLoot.foragables must be "native", "suppressed" or "server"/);
    badLoot({ lootSpots: { mode: "everyone" } }, /lootSpots.mode must be/);
    badLoot({ lootSpots: { respawnSeconds: 7 * 86400 + 1 } }, /lootSpots.respawnSeconds must be from 0 to 604800/);
    badLoot({ lootSpots: { yield: 0 } }, /lootSpots.yield must be a whole number from 1 to 1000/);
    badLoot({ lootSpots: { yield: [3, 2] } }, /lootSpots.yield must be/);
    badLoot({ lootSpots: { yield: 1.5 } }, /lootSpots.yield must be/);
    badLoot({ lootSpots: { kinds: [] } }, /lootSpots.kinds must be an object/);
    badLoot({ lootSpots: { kinds: { "Moonstone L": {} } } }, /kinds key 'Moonstone L'/);
    badLoot({ lootSpots: { kinds: { Horklump: { yield: 1001 } } } }, /lootSpots.kinds.Horklump.yield must be/);

    // Startup: expired takes are deleted, a live shared take places the lootable empty, the game's loot
    // goes off, and players without a character are locked out of character-scoped loot.
    let clock = 1_000_000;
    let sweep: () => void = () => {};
    const { repository, rows, calls } = fakeRepository([
        { key: "shared-chest", characterId: null, accountId: 1, takenAt: clock - 10_000, respawnAt: clock + 50_000 },
        { key: "eggs", characterId: 7, accountId: 1, takenAt: clock - 90_000, respawnAt: clock - 1 },
        { key: "eggs", characterId: 8, accountId: 2, takenAt: clock - 5_000, respawnAt: clock + 55_000 },
        { key: "gone", characterId: 7, accountId: 1, takenAt: clock, respawnAt: null },
    ]);
    const native = fakeNative();
    const alice: FakePlayer = { id: 1, nickname: "Alice", characterId: 7 };
    const bob: FakePlayer = { id: 2, nickname: "Bob", characterId: 8 };
    const guest: FakePlayer = { id: 3, nickname: "Guest", characterId: null };
    const online = [alice, bob, guest];
    const core = {
        characters: { active: (player: FakePlayer) => (player.characterId === null ? null : { id: player.characterId }) },
        accounts: { getByPlayer: (player: FakePlayer) => ({ id: 100 + player.id }) },
    };
    const service = createLootService<FakePlayer>({
        config: makeConfig([definition("eggs", "character", 60, "foragable"), definition("shared-chest", "shared", 60), definition("forever", "character", null, "moonstone"), definition("broken", "shared", null, "barrel" as never)]),
        lootables: native.lootables,
        world: native.world,
        repository,
        migrations: [],
        core: core as never,
        players: () => online,
        now: () => clock,
        schedule: (fn) => { sweep = fn; return () => { sweep = () => {}; }; },
    });
    assert.strictEqual(service.status().state, "starting");
    await service.ready();
    assert.strictEqual(service.status().state, "ready");
    assert.deepStrictEqual(native.suppressedCalls, [{ chests: true, moonstones: true }], "only the families it switches off are passed");
    assert.deepStrictEqual(service.status().gameLoot, { moonstones: "suppressed", foragables: null });
    assert.ok(calls.includes("remove eggs/7"), "an expired take is deleted at startup");
    assert.ok(rows.has("gone/7"), "a take of a lootable no longer configured is kept");
    const ids = Object.fromEntries(service.lootables.list().map((entry) => [entry.key, entry.lootableId]));
    assert.strictEqual(ids.broken, 0, "a lootable the builtin refused is listed as not placed");
    assert.deepStrictEqual(native.placed.get(ids.eggs), { kind: "foragable", items: EGGS, mode: "perPlayer", model: undefined });
    assert.deepStrictEqual(native.placed.get(ids["shared-chest"])?.items, [], "a live shared take places it empty");
    assert.strictEqual(native.placed.get(ids["shared-chest"])?.mode, "shared");
    assert.strictEqual(service.lootables.get("shared-chest")?.taken, true);
    assert.deepStrictEqual(native.views.get(`${ids.eggs}/1`), null, "alice's take expired, so she sees the eggs");
    assert.deepStrictEqual(native.views.get(`${ids.eggs}/2`), { items: [] }, "bob's live take keeps his view empty");
    assert.deepStrictEqual(native.views.get(`${ids.eggs}/3`), { locked: true }, "no character, nothing offered");
    assert.strictEqual(native.views.has(`${ids["shared-chest"]}/1`), false, "shared loot needs no views");

    // A take is recorded against the character and published; another character of the same player
    // starts from the lootable's contents, and the first one gets its empty view back.
    const takes: HmpLootTake<FakePlayer>[] = [];
    service.lootables.onTaken((take) => takes.push(take));
    await service.taken(alice, ids.eggs, EGGS);
    assert.deepStrictEqual(takes.map((take) => [take.key, take.characterId, take.accountId, take.respawnAt]), [["eggs", 7, 101, clock + 60_000]]);
    assert.ok(calls.includes("put eggs/7"));
    assert.deepStrictEqual(service.lootables.record("eggs", 7)?.respawnAt, clock + 60_000);
    alice.characterId = 9;
    service.sync(alice);
    assert.deepStrictEqual(native.views.get(`${ids.eggs}/1`), null);
    alice.characterId = 7;
    service.sync(alice);
    assert.deepStrictEqual(native.views.get(`${ids.eggs}/1`), { items: [] });
    await service.taken(guest, ids.eggs, EGGS);
    assert.strictEqual(takes.length, 1, "a take without a character is not recorded");
    await service.taken(alice, 999, EGGS);
    assert.strictEqual(takes.length, 1, "a lootable this resource did not place is ignored");
    await service.taken(alice, ids.forever, EGGS);
    assert.strictEqual(service.lootables.record("forever", 7)?.respawnAt, null, "a lootable without respawnSeconds is taken for good");

    // Respawns: a take stays in effect until the sweep releases it; then the shared chest refills,
    // alice's and bob's eggs come back to them, and the forever take stays.
    clock += 61_000;
    assert.ok(service.lootables.record("eggs", 7), "an expired take is in effect until the sweep");
    assert.deepStrictEqual(native.views.get(`${ids.eggs}/1`), { items: [] });
    sweep();
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(native.calls.includes(`setItems ${ids["shared-chest"]} 1`), "the shared chest is refilled");
    assert.deepStrictEqual(native.views.get(`${ids.eggs}/1`), null, "alice's eggs are back");
    assert.deepStrictEqual(native.views.get(`${ids.eggs}/2`), null, "bob's eggs are back");
    assert.ok(calls.includes("remove shared-chest/0") && calls.includes("remove eggs/8"));
    assert.strictEqual(service.lootables.get("shared-chest")?.taken, false);
    assert.strictEqual(service.lootables.record("eggs", 7), null);
    assert.ok(service.lootables.record("forever", 7));

    // Reset ends takes now; an unknown key throws.
    assert.strictEqual(await service.lootables.reset("forever", 7), 1);
    assert.deepStrictEqual(native.views.get(`${ids.forever}/1`), null);
    await service.taken(bob, ids["shared-chest"], EGGS);
    assert.strictEqual(service.lootables.get("shared-chest")?.taken, true);
    assert.strictEqual(await service.lootables.reset("shared-chest"), 1);
    assert.strictEqual(service.lootables.get("shared-chest")?.taken, false);
    await assert.rejects(service.lootables.reset("nope"), /unknown lootable/);

    // Stop removes what it placed and lifts only the families it switched off.
    service.stop();
    assert.strictEqual(native.placed.size, 0);
    assert.deepStrictEqual(native.suppressedCalls.at(-1), { chests: false, moonstones: false });
    assert.strictEqual(service.status().state, "stopped");

    // A refused suppression degrades startup instead of placing half the loot.
    const refused = fakeNative();
    refused.world.suppressLoot = () => false;
    const degraded = createLootService<FakePlayer>({
        config: makeConfig([definition("eggs", "character", 60)]),
        lootables: refused.lootables, world: refused.world, repository: fakeRepository().repository, migrations: [], core: core as never, players: () => [],
    });
    await assert.rejects(degraded.ready(), /refused/);
    assert.strictEqual(degraded.status().state, "degraded");
    assert.strictEqual(refused.placed.size, 0);

    // A 1.11 host: gameLoot wins over suppressGameLoot, a family left out follows it, and a family already
    // under the wanted policy is left alone. LootSpots settings go global, then family, then kind.
    const host = fakePolicyHost({ moonstones: "native", foragables: "suppressed" });
    const hostLog = captureLogger();
    const emitted: Array<[string, HmpLootSpotTake<FakePlayer>]> = [];
    const spotService = createLootService<FakePlayer>({
        config: makeConfig([], { chests: true, moonstones: true, foragables: true, pouches: false, coins: false }, {
            gameLoot: { moonstones: "server", foragables: null },
            lootSpots: { mode: "perPlayer", respawnSeconds: 600, yield: [1, 2], kinds: { Moonstone_L: { yield: 5 }, Bogus: { yield: 1 }, moonstones: { respawnSeconds: 300 } } },
        }),
        lootables: host.lootables, world: host.world, spots: host.spots, repository: fakeRepository().repository, migrations: [], core: core as never,
        players: () => [], logger: hostLog.logger, emit: (eventName, payload) => { emitted.push([eventName, payload as HmpLootSpotTake<FakePlayer>]); },
    });
    await spotService.ready();
    assert.deepStrictEqual(host.suppressedCalls, [{ chests: true }], "moonstones and foragables go through setLootPolicy");
    assert.deepStrictEqual(host.policyCalls, [{ moonstones: "server" }], "foragables is already suppressed, so it is not changed");
    assert.deepStrictEqual(host.spotCalls, ["mode perPlayer", "respawn 600 *", "yield [1,2] *", "respawn 300 moonstones", "yield 5 Moonstone_L"]);
    assert.ok(hostLog.warnings.some((message) => message.includes("lootSpots.kinds.Bogus")), "an unknown kind is named and skipped");
    assert.deepStrictEqual(spotService.status().gameLoot, { moonstones: "server", foragables: null });
    assert.deepStrictEqual(spotService.status().suppressedGameLoot, { chests: true, moonstones: true, foragables: false, pouches: false, coins: false });

    // A spot take is raised with the taker's character; the host has already adopted the items.
    spotService.spotTaken(alice, "12_34:Horklump_7", [{ itemId: "Horklump", count: 1 }]);
    spotService.spotTaken(guest, "gone:spot", [{ itemId: "Moonstone", count: 2 }]);
    assert.deepStrictEqual(emitted.map(([name, take]) => [name, take.player.id, take.characterId, take.accountId, take.spotId, take.kind, take.family, take.items]), [
        ["hmp:loot:spotTaken", 1, 7, 101, "12_34:Horklump_7", "Horklump", "foragables", [{ itemId: "Horklump", count: 1 }]],
        ["hmp:loot:spotTaken", 3, null, 103, "gone:spot", null, null, [{ itemId: "Moonstone", count: 2 }]],
    ]);

    // Stop puts back exactly what it found for the families it changed.
    spotService.stop();
    assert.deepStrictEqual(host.suppressedCalls.at(-1), { chests: false });
    assert.deepStrictEqual(host.policyCalls.at(-1), { moonstones: "native" });
    assert.deepStrictEqual(host.policy, { moonstones: "native", foragables: "suppressed" });
    assert.deepStrictEqual(spotService.status().gameLoot, { moonstones: null, foragables: null });

    // Another owner's server spots: hmp-loot left at "native" never touches them, and one that suppresses
    // the family over them hands it back to "server" when it stops.
    const shared = fakePolicyHost({ moonstones: "server", foragables: "server" }, { moonstones: true, foragables: true });
    const bystander = createLootService<FakePlayer>({
        config: makeConfig([], { chests: false, moonstones: false, foragables: false, pouches: false, coins: false }, { gameLoot: { moonstones: null, foragables: "suppressed" } }),
        lootables: shared.lootables, world: shared.world, spots: shared.spots, repository: fakeRepository().repository, migrations: [], core: core as never, players: () => [],
    });
    await bystander.ready();
    assert.deepStrictEqual(shared.policyCalls, [{ foragables: "suppressed" }]);
    assert.deepStrictEqual(shared.spotCalls, [], "no LootSpots settings are configured");
    bystander.stop();
    assert.deepStrictEqual(shared.suppressedCalls, [], "suppressLoot(false) would end the other owner's spots");
    assert.deepStrictEqual(shared.policy, { moonstones: "server", foragables: "server" });

    // A mode the host already runs is not set again, since a change restocks every spot.
    const sameMode = fakePolicyHost({ moonstones: "native", foragables: "native" });
    const sameModeService = createLootService<FakePlayer>({
        config: makeConfig([], undefined, { lootSpots: { mode: "shared", respawnSeconds: null, yield: null, kinds: {} } }),
        lootables: sameMode.lootables, world: sameMode.world, spots: sameMode.spots, repository: fakeRepository().repository, migrations: [], core: core as never, players: () => [],
    });
    await sameModeService.ready();
    assert.deepStrictEqual(sameMode.spotCalls, []);
    sameModeService.stop();

    // A refused policy degrades startup like a refused suppression.
    const refusing = fakePolicyHost({ moonstones: "native", foragables: "native" });
    refusing.world.setLootPolicy = () => false;
    const refusedPolicy = createLootService<FakePlayer>({
        config: makeConfig([], { chests: false, moonstones: false, foragables: false, pouches: false, coins: false }, { gameLoot: { moonstones: "server", foragables: null } }),
        lootables: refusing.lootables, world: refusing.world, spots: refusing.spots, repository: fakeRepository().repository, migrations: [], core: core as never, players: () => [],
    });
    await assert.rejects(refusedPolicy.ready(), /setLootPolicy refused/);
    assert.strictEqual(refusedPolicy.status().state, "degraded");

    // A 1.10 host has neither: "server" warns and the family follows suppressGameLoot, LootSpots settings
    // warn and do nothing, and a spot take (which that host never raises) carries no kind.
    const old = fakeNative();
    const oldLog = captureLogger();
    const oldEmitted: unknown[] = [];
    const oldService = createLootService<FakePlayer>({
        config: makeConfig([], { chests: false, moonstones: true, foragables: false, pouches: false, coins: false }, {
            gameLoot: { moonstones: "server", foragables: "server" },
            lootSpots: { mode: null, respawnSeconds: 600, yield: null, kinds: {} },
        }),
        lootables: old.lootables, world: old.world, repository: fakeRepository().repository, migrations: [], core: core as never, players: () => [],
        logger: oldLog.logger, emit: (_name, payload) => { oldEmitted.push(payload); },
    });
    await oldService.ready();
    assert.deepStrictEqual(old.suppressedCalls, [{ moonstones: true }], "moonstones falls back to suppressGameLoot; foragables stays native");
    assert.deepStrictEqual(oldService.status().gameLoot, { moonstones: "suppressed", foragables: null });
    assert.strictEqual(oldLog.warnings.length, 3, oldLog.warnings.join("\n"));
    assert.ok(oldLog.warnings.some((message) => message.includes("lootSpots needs HogwartsMP 1.11")));
    assert.ok(oldLog.warnings.some((message) => message.includes("gameLoot.foragables \"server\" needs HogwartsMP 1.11")));
    oldService.spotTaken(alice, "12_34:Horklump_7", []);
    assert.deepStrictEqual((oldEmitted[0] as HmpLootSpotTake).kind, null);
    oldService.stop();
    assert.deepStrictEqual(old.suppressedCalls.at(-1), { moonstones: false });

    // An ArcaneMP 1.16 host has no World.suppressLoot: moonstones and foragables go through setLootPolicy, and each
    // client is told to refuse the game's chests and pouches on worldLootRequest, at startup and when it asks.
    const arcane = fakeArcaneHost({ moonstones: "native", foragables: "native" });
    const sent: Array<[number, string, string]> = [];
    const arcaneLog = captureLogger();
    const arcaneService = createLootService<FakePlayer>({
        config: makeConfig([definition("eggs", "character", 60, "foragable")], { chests: true, moonstones: true, foragables: false, pouches: true, coins: false }),
        lootables: arcane.lootables, world: arcane.world, spots: arcane.spots, repository: fakeRepository().repository, migrations: [], core: core as never,
        players: () => [alice, bob], logger: arcaneLog.logger, send: (player, eventName, payload) => { sent.push([player.id, eventName, payload]); },
    });
    arcaneService.syncWorldLoot(alice);
    assert.deepStrictEqual(sent, [], "a client that asks before startup has finished waits for the broadcast");
    await arcaneService.ready();
    assert.strictEqual(arcaneService.status().state, "ready", arcaneService.status().lastError);
    assert.deepStrictEqual(arcane.suppressedCalls, [], "World.suppressLoot is not called where it does not exist");
    assert.deepStrictEqual(arcane.policyCalls, [{ moonstones: "suppressed" }]);
    const refuse = JSON.stringify({ refuse: ["chest", "pouch"] });
    assert.deepStrictEqual(sent, [[1, "hmp-loot:world-loot", refuse], [2, "hmp-loot:world-loot", refuse]], "every connected client hears it once startup is done");
    assert.deepStrictEqual(arcaneService.status().suppressedGameLoot, { chests: true, moonstones: true, foragables: false, pouches: true, coins: false });
    assert.deepStrictEqual(arcaneLog.warnings, []);
    arcaneService.syncWorldLoot(guest);
    assert.deepStrictEqual(sent.at(-1), [3, "hmp-loot:world-loot", refuse], "a client that starts later asks and is told");
    assert.strictEqual(arcane.placed.size, 1, "server lootables are placed as before");
    arcaneService.stop();
    assert.deepStrictEqual(arcane.policyCalls.at(-1), { moonstones: "native" });
    assert.deepStrictEqual(arcaneService.status().suppressedGameLoot, { chests: false, moonstones: false, foragables: false, pouches: false, coins: false });

    // On a host with World.suppressLoot the clients refuse nothing: the server switched the families off itself.
    const legacy = fakePolicyHost({ moonstones: "native", foragables: "native" });
    const legacySent: string[] = [];
    const legacyService = createLootService<FakePlayer>({
        config: makeConfig([], { chests: true, moonstones: false, foragables: false, pouches: true, coins: false }),
        lootables: legacy.lootables, world: legacy.world, spots: legacy.spots, repository: fakeRepository().repository, migrations: [], core: core as never,
        players: () => [alice], send: (_player, _eventName, payload) => { legacySent.push(payload); },
    });
    await legacyService.ready();
    assert.deepStrictEqual(legacy.suppressedCalls, [{ chests: true, pouches: true }]);
    assert.deepStrictEqual(legacySent, [JSON.stringify({ refuse: [] })]);
    legacyService.stop();

    // Loose Knut stacks: collectable unless suppressGameLoot.coins is set, and then refused on each 1.16 client.
    assert.strictEqual(config.suppressGameLoot.coins, false, "coins are collectable by default");
    assert.strictEqual(loadConfig(Hmp({ suppressGameLoot: { coins: true } }) as never, { env: {} as NodeJS.ProcessEnv }).suppressGameLoot.coins, true);
    assert.throws(() => loadConfig(Hmp({ suppressGameLoot: { coins: "yes" } }) as never, { env: {} as NodeJS.ProcessEnv }), /suppressGameLoot.coins must be a boolean/);
    const coinHost = fakeArcaneHost({ moonstones: "native", foragables: "native" });
    const coinSent: string[] = [];
    const coinService = createLootService<FakePlayer>({
        config: makeConfig([], { chests: false, moonstones: false, foragables: false, pouches: true, coins: true }),
        lootables: coinHost.lootables, world: coinHost.world, spots: coinHost.spots, repository: fakeRepository().repository, migrations: [], core: core as never,
        players: () => [alice], send: (_player, _eventName, payload) => { coinSent.push(payload); },
    });
    await coinService.ready();
    assert.deepStrictEqual(coinSent, [JSON.stringify({ refuse: ["pouch", "coins"] })]);
    assert.deepStrictEqual(coinService.status().suppressedGameLoot, { chests: false, moonstones: false, foragables: false, pouches: true, coins: true });
    coinService.stop();
    assert.ok(!JSON.parse(refuse).refuse.includes("coins"), "coins left at the default are not refused");

    // A 1.15 host cannot refuse coins: World.suppressLoot never covered them, so the setting only warns.
    const oldCoins = fakePolicyHost({ moonstones: "native", foragables: "native" });
    const oldCoinsLog = captureLogger();
    const oldCoinsSent: string[] = [];
    const oldCoinsService = createLootService<FakePlayer>({
        config: makeConfig([], { chests: false, moonstones: false, foragables: false, pouches: false, coins: true }),
        lootables: oldCoins.lootables, world: oldCoins.world, spots: oldCoins.spots, repository: fakeRepository().repository, migrations: [], core: core as never,
        players: () => [alice], logger: oldCoinsLog.logger, send: (_player, _eventName, payload) => { oldCoinsSent.push(payload); },
    });
    await oldCoinsService.ready();
    assert.deepStrictEqual(oldCoins.suppressedCalls, [], "suppressLoot is never asked for coins");
    assert.deepStrictEqual(oldCoinsSent, [JSON.stringify({ refuse: [] })]);
    assert.ok(oldCoinsLog.warnings.some((message) => message.includes("suppressGameLoot.coins needs ArcaneMP 1.16")));
    assert.strictEqual(oldCoinsService.status().suppressedGameLoot.coins, false);
    oldCoinsService.stop();
    console.log("hmp-loot unit tests passed");
}

async function overlappingSweeps(): Promise<void> {
    // A sweep still waiting on a delete must not release a take made again after a later sweep freed it.
    let clock = 1_000_000;
    let sweep: () => void = () => {};
    const { repository, rows } = fakeRepository([
        { key: "eggs", characterId: 7, accountId: 1, takenAt: clock, respawnAt: clock + 60_000 },
        { key: "eggs", characterId: 8, accountId: 2, takenAt: clock, respawnAt: clock + 60_000 },
    ]);
    const remove = repository.remove;
    let resume: () => void = () => {};
    let held = false;
    repository.remove = async (...args) => {
        if (!held) { held = true; await new Promise<void>((resolve) => { resume = resolve; }); }
        return remove(...args);
    };
    const native = fakeNative();
    const bob: FakePlayer = { id: 2, nickname: "Bob", characterId: 8 };
    const service = createLootService<FakePlayer>({
        config: makeConfig([definition("eggs", "character", 60, "foragable")]),
        lootables: native.lootables,
        world: native.world,
        repository,
        migrations: [],
        core: { characters: { active: (player: FakePlayer) => ({ id: player.characterId }) }, accounts: { getByPlayer: (player: FakePlayer) => ({ id: 100 + player.id }) } } as never,
        players: () => [bob],
        now: () => clock,
        schedule: (fn) => { sweep = fn; return () => { sweep = () => {}; }; },
    });
    await service.ready();
    const eggs = service.lootables.list()[0].lootableId;
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    clock += 61_000;
    sweep();
    await settle();
    sweep();
    await settle();
    await service.taken(bob, eggs, EGGS);
    const alice = { ...bob, id: 1, characterId: 7 };
    await service.taken(alice, eggs, EGGS);
    resume();
    await settle();
    assert.strictEqual(rows.get("eggs/7")?.takenAt, clock, "the outstanding delete must spare the next take of the same key");
    await service.lootables.reset("eggs", 7);
    assert.ok(!rows.has("eggs/7"), "reset still removes the matching take");
    assert.ok(service.lootables.record("eggs", 8), "bob's new take is still in effect");
    assert.ok(rows.has("eggs/8"), "bob's new take is still stored");
}

run().then(overlappingSweeps).catch((error) => {
    console.error(error);
    process.exit(1);
});
