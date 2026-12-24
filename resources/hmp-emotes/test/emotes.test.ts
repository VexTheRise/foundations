import assert = require("node:assert");
import normalizeModule = require("../shared/normalize");
import serviceModule = require("../server/service");
import activitiesModule = require("../shared/activities");
import type { HmpEmoteAliasRecord, HmpEmotePlayer } from "../types";

const { normalizeDefinition, normalizeConfigured } = normalizeModule;
const { createEmoteService, FAVORITES_KEY, favoritePath, suggestedAlias } = serviceModule;
const { activityIds } = activitiesModule;

async function run(): Promise<void> {
    assert.deepStrictEqual(normalizeConfigured("Wave", { path: "/Game/Wave.Wave", kind: "ability", channel: "PartialBody" }), {
        name: "wave", path: "/Game/Wave.Wave", kind: "ability", channel: "PartialBody",
    });
    assert.throws(() => normalizeDefinition({ name: "bad name", path: "/Game/X.X" }), /emote name/);
    assert.throws(() => normalizeDefinition({ name: "wave", path: "X" }), /object path/);
    assert.strictEqual(favoritePath("Animation/Human/Wave"), "Animation/Human/Wave");
    assert.strictEqual(suggestedAlias("/Game/Pawn/Student/Abilities/PartialBody/Waving/ABL_Waving.ABL_Waving_C"), "waving");

    const writes: unknown[] = [];
    const rows: HmpEmoteAliasRecord[] = [{
        name: "apple", path: "", kind: "pose", channel: "FullBody", source: "database", hidden: true,
    }];
    const repository = {
        start: async () => {},
        list: async () => rows,
        put: async (record: unknown) => { writes.push(record); },
    };
    const metadata = new Map<string, unknown>();
    const emitted: Array<{ name: string; payload: unknown }> = [];
    const player = { id: 7, nickname: "Editor", emit(name: string, payload?: unknown) { emitted.push({ name, payload }); }, sendChat() {} };
    const core = {
        accounts: { getByPlayer: () => ({ id: 11, displayName: "Editor", createdAt: "", lastSeenAt: "" }) },
        groups: { staff: async (_player: unknown, rules: Array<{ key: string }>) => rules.some((rule) => rule.key === "admin") },
        metadata: {
            getAccount: async (_id: number, key: string) => metadata.get(key),
            setAccount: async (_id: number, key: string, value: unknown) => { metadata.set(key, value); return value; },
        },
    };
    const config = {
        command: "emote", enabled: true, allowAll: false, maxFavorites: 2, maxAliases: 10,
        editorGroups: [{ key: "admin", minimumGrade: 1 }], ui: { url: "fw://resources/hmp-emotes/dist/menu.html" },
        aliases: {
            apple: "/Game/Apple.Apple",
            popcorn: "/Game/Popcorn.Popcorn",
        },
        activities: [],
    };
    const service = createEmoteService({
        database: {} as never, repository: repository as never, core: core as never, config,
        migrations: [], players: () => [player], events: { emit() {} }, now: () => 100,
    });
    await service.ready();
    assert.strictEqual(service.emotes.get("apple"), null, "database tombstone should hide config alias");
    assert.strictEqual(service.emotes.get("popcorn")?.path, "/Game/Popcorn.Popcorn");

    const unregister = service.aliases.register({ name: "sit", path: "/Game/Sit.Sit", kind: "pose", channel: "FullBody", resource: "test-resource" });
    assert.strictEqual(service.emotes.get("sit")?.resource, "test-resource");
    assert.strictEqual(unregister(), true);
    assert.strictEqual(service.emotes.get("sit"), null);

    await service.aliases.set(player, { name: "wave", path: "/Game/Wave.Wave_C", kind: "ability", channel: "PartialBody" });
    assert.strictEqual(service.emotes.get("wave")?.kind, "ability");
    assert.strictEqual(writes.length, 1);
    assert.strictEqual(await service.aliases.clearPath(player, "/Game/Wave.Wave_C"), 1);
    assert.strictEqual(service.emotes.get("wave"), null);

    const allowed = await service.aliases.allow(player, {
        path: "/Game/Pawn/Student/Abilities/PartialBody/Waving/ABL_Waving.ABL_Waving_C",
        kind: "ability",
        channel: "PartialBody",
    });
    assert.strictEqual(allowed.name, "waving");
    assert.strictEqual(service.emotes.get("waving")?.path, allowed.path);
    assert.strictEqual(await service.aliases.deny(player, allowed.path), 1);
    assert.strictEqual(service.emotes.get("waving"), null);

    assert.deepStrictEqual(await service.favorites.toggle(player, "Animation/Human/Wave"), ["Animation/Human/Wave"]);
    assert.deepStrictEqual(metadata.get(FAVORITES_KEY), ["Animation/Human/Wave"]);
    assert.deepStrictEqual(await service.favorites.toggle(player, "Animation/Human/Wave"), []);

    assert.strictEqual(await service.emotes.play(player, "popcorn"), true);
    assert.ok(emitted.some((event) => event.name === "hmp-emotes:play"));
    await service.onClientReady(player);
    assert.ok(emitted.some((event) => event.name === "hmp-emotes:configure"));
    assert.deepStrictEqual(JSON.parse(String(emitted.find((event) => event.name === "hmp-emotes:keys")?.payload)), { menu: "", wheel: "" }, "no menuKey by default, and no wheel without one in the config");
    assert.strictEqual(service.status().state, "ready");
    service.stop();
    assert.strictEqual(service.status().state, "stopped");
}

async function playerActivities(): Promise<void> {
    assert.deepStrictEqual(activityIds(["Kite", "cards", "kite"]), ["kite", "cards"]);
    assert.throws(() => activityIds(["quidditch"]), /not one of kite, fireworks/);
    assert.throws(() => activityIds("kite"), /must be an array/);

    const warnings: string[] = [];
    const started: unknown[][] = [];
    const emitted: Array<{ name: string; payload: unknown }> = [];
    let current: { id: string; variant: string } | null = null;
    const player = {
        id: 3, nickname: "Kite Flier", sendChat() {},
        emit(name: string, payload?: unknown) { emitted.push({ name, payload: JSON.parse(String(payload)) }); },
        startActivity(id: string, variant?: string) { started.push([id, variant]); current = { id, variant: variant || "" }; },
        finishActivity() { started.push(["finish"]); current = null; },
        getActivity: () => current,
    };
    const older = { id: 4, nickname: "Older", sendChat() {}, emit(name: string, payload?: unknown) { emitted.push({ name, payload: JSON.parse(String(payload)) }); } };
    const service = createEmoteService<HmpEmotePlayer>({
        database: {} as never,
        repository: { start: async () => {}, list: async () => [], put: async () => {} } as never,
        core: { groups: { staff: async () => false }, accounts: { getByPlayer: () => null } } as never,
        config: {
            command: "emote", enabled: true, allowAll: false, maxFavorites: 2, maxAliases: 10,
            editorGroups: [], ui: { url: "fw://resources/hmp-emotes/dist/menu.html" }, aliases: {},
            activities: ["kite", "fireworks", "howler"],
        },
        migrations: [], players: () => [player], events: { emit() {} }, warn: (message) => warnings.push(message), now: () => 100,
    });
    await service.ready();

    // Only the configured activities are offered, each with the variants the host takes.
    assert.deepStrictEqual(service.activities.list().map((entry) => entry.id), ["kite", "fireworks", "howler"]);
    assert.deepStrictEqual(service.activities.list().find((entry) => entry.id === "howler")?.variants, ["female", "male"]);
    await service.onClientReady(player);
    assert.deepStrictEqual(emitted.find((entry) => entry.name === "hmp-emotes:activities")?.payload, { activities: service.activities.list() });

    assert.strictEqual(service.activities.start(player, "kite", "Ravenclaw"), true);
    assert.strictEqual(service.activities.start(player, "fireworks"), true);
    assert.deepStrictEqual(started, [["kite", "ravenclaw"], ["fireworks", undefined]]);
    assert.strictEqual(service.activities.start(player, "kite", "hippogriff"), false, "an unknown variant");
    assert.strictEqual(service.activities.start(player, "snitch"), false, "not offered here");
    assert.deepStrictEqual(service.activities.get(player), { id: "fireworks", variant: "" });
    assert.strictEqual(service.activities.finish(player), true);
    assert.strictEqual(service.activities.get(player), null);
    assert.strictEqual(started.length, 3);
    assert.deepStrictEqual(warnings, []);

    // A host without player activities offers none and starts none, and the server says so once.
    emitted.length = 0;
    await service.onClientReady(older);
    assert.deepStrictEqual(emitted.find((entry) => entry.name === "hmp-emotes:activities")?.payload, { activities: [] });
    assert.strictEqual(service.activities.start(older, "kite"), false);
    assert.strictEqual(service.activities.finish(older), false);
    assert.strictEqual(service.activities.get(older), null);
    assert.strictEqual(warnings.length, 1);
    assert.match(warnings[0], /1\.11.*player\.startActivity/);
    service.stop();
}

async function retriedStart(): Promise<void> {
    let failStarts = 1;
    const service = serviceModule.createEmoteService<HmpEmotePlayer>({
        database: {} as never,
        repository: { start: async () => { if (failStarts-- > 0) throw new Error("hmp-mysql is not ready"); }, list: async () => [], put: async () => {} } as never,
        core: { groups: { staff: async () => false }, accounts: { getByPlayer: () => null } } as never,
        config: {
            command: "emote", enabled: true, allowAll: false, maxFavorites: 2, maxAliases: 10,
            editorGroups: [], ui: { url: "fw://resources/hmp-emotes/dist/menu.html" }, aliases: {}, activities: [],
        },
        migrations: [], players: () => [], events: { emit() {} }, warn: () => undefined, now: () => 100,
    });
    await assert.rejects(service.ready(), /not ready/);
    assert.strictEqual(service.status().state, "degraded");
    assert.strictEqual(await service.ready(), true, "the next call starts again once the database is there");
    assert.strictEqual(service.status().state, "ready");
    service.stop();
}

async function emoteWheel(): Promise<void> {
    const favorites = new Map<number, string[]>();
    const editors = new Set<number>([2]);
    const rows: HmpEmoteAliasRecord[] = [];
    const make = (id: number) => {
        const emitted: Array<{ name: string; payload: Record<string, unknown> }> = [];
        return { id, nickname: `Player ${id}`, emitted, emit(name: string, payload?: unknown) { emitted.push({ name, payload: JSON.parse(String(payload)) }); }, sendChat() {} };
    };
    const [player, editor, older] = [make(1), make(2), make(3)];
    const service = createEmoteService({
        database: {} as never,
        repository: { start: async () => {}, list: async () => rows, put: async (record: HmpEmoteAliasRecord) => { rows.push({ ...record, source: "database" }); } } as never,
        core: {
            accounts: { getByPlayer: (who: { id: number }) => ({ id: who.id * 10 }) },
            groups: { staff: async (who: { id: number }) => editors.has(who.id) },
            metadata: { getAccount: async (id: number) => favorites.get(id / 10) || [], setAccount: async (id: number, _key: string, value: string[]) => { favorites.set(id / 10, value); return value; } },
        } as never,
        config: {
            command: "emote", enabled: true, allowAll: false, maxFavorites: 300, maxAliases: 50,
            editorGroups: [{ key: "admin", minimumGrade: 1 }], ui: { url: "fw://resources/hmp-emotes/dist/menu.html" },
            wheel: { enabled: true, key: "k", icon: "" },
            aliases: {
                sit: "/Game/Animation/Human/Stations/HU_Sit_anm.HU_Sit_anm",
                wave: { path: "/Game/Pawn/Student/Abilities/PartialBody/Waving/ABL_Waving.ABL_Waving_C", kind: "ability", channel: "PartialBody" },
            },
            activities: [],
        },
        migrations: [], players: () => [player, editor], events: { emit() {} }, now: () => 100,
    });
    await service.ready();
    const wheelOf = (who: ReturnType<typeof make>) => who.emitted.filter((entry) => entry.name === "hmp-emotes:wheel").at(-1)?.payload.slots;
    const wheelCount = (who: ReturnType<typeof make>) => who.emitted.filter((entry) => entry.name === "hmp-emotes:wheel").length;
    // Menu rows: a clip's object path is /Game/<row>.<Base>; an ability's ends _C and sits under Abilities.
    const unaliased = Array.from({ length: 9 }, (_, index) => `Animation/Human/Idle/HU_Idle_${index}_anm`);
    favorites.set(1, ["Animation/Human/Stations/HU_Sit_anm", ...unaliased.slice(0, 2), "Pawn/Student/Abilities/PartialBody/Waving/ABL_Waving", "Animation/Human/Stations/HU_Sit_anm"]);
    favorites.set(2, [...unaliased]);
    favorites.set(3, ["Animation/Human/Stations/HU_Sit_anm"]);

    await service.onClientReady(player, { wheel: true });
    assert.deepStrictEqual(player.emitted.find((entry) => entry.name === "hmp-emotes:keys")?.payload, { menu: "", wheel: "k" });
    assert.deepStrictEqual(wheelOf(player), [{ name: "sit" }, { name: "wave" }], "a player gets only the aliased favourites, once each, with no animation");
    // A pick names a slot; the server plays what it put there.
    assert.strictEqual(await service.wheelPlay(player, 1, "wave"), true);
    assert.deepStrictEqual(player.emitted.at(-1), { name: "hmp-emotes:play", payload: { name: "wave", path: "/Game/Pawn/Student/Abilities/PartialBody/Waving/ABL_Waving.ABL_Waving_C", kind: "ability", channel: "PartialBody" } });
    assert.strictEqual(await service.wheelPlay(player, 2, "wave"), false, "an empty slot");
    assert.strictEqual(await service.wheelPlay(player, -1, "wave"), false);
    // A wheel still showing what the slot held before the server filled it again plays nothing, and gets the new slots.
    const refills = wheelCount(player);
    assert.strictEqual(await service.wheelPlay(player, 1, "sit"), false);
    assert.strictEqual(await service.wheelPlay(player, 1), false, "a pick that names nothing plays nothing");
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(wheelCount(player), refills + 2);
    assert.notStrictEqual(player.emitted.at(-1)?.name, "hmp-emotes:play");

    // An editor may play any row, so the first eight favourites fill the wheel, named as the menu would allow them.
    await service.onClientReady(editor, { wheel: true });
    assert.deepStrictEqual(wheelOf(editor), unaliased.slice(0, 8).map((_, index) => ({ name: `hu_idle_${index}` })));
    assert.strictEqual(await service.wheelPlay(editor, 7, "hu_idle_7"), true);
    assert.deepStrictEqual(editor.emitted.at(-1)?.payload, { name: "hu_idle_7", path: "/Game/Animation/Human/Idle/HU_Idle_7_anm.HU_Idle_7_anm", kind: "pose", channel: "FullBody" });
    // Losing the group is checked again at the pick, before any hmp:groups:changed refill.
    editors.delete(2);
    const before = editor.emitted.length;
    assert.strictEqual(await service.wheelPlay(editor, 0, "hu_idle_0"), false);
    assert.ok(!editor.emitted.slice(before).some((entry) => entry.name === "hmp-emotes:play"));
    await service.wheelRequest(editor);
    assert.deepStrictEqual(wheelOf(editor), []);

    // Starring an emote refills the wheel; so does an alias change, which may name or drop a favourite.
    await service.favorites.toggle(player, "Animation/Human/Stations/HU_Sit_anm");
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(wheelOf(player), [{ name: "wave" }]);
    editors.add(2);
    await service.aliases.set(editor, { name: "idle", path: "/Game/Animation/Human/Idle/HU_Idle_0_anm.HU_Idle_0_anm", kind: "pose", channel: "FullBody" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(wheelOf(player), [{ name: "idle" }, { name: "wave" }]);

    // A client without the game's wheel (before ArcaneMP 1.18) is sent none, and has nothing to pick.
    await service.onClientReady(older);
    assert.deepStrictEqual(older.emitted.find((entry) => entry.name === "hmp-emotes:keys")?.payload, { menu: "", wheel: "k" });
    assert.strictEqual(wheelOf(older), undefined);
    assert.strictEqual(await service.wheelPlay(older, 0, "sit"), false);
    service.stop();
}

async function quickFavoritesAndFullList(): Promise<void> {
    const stored = new Map<number, string[]>();
    let failWrites = 0;
    const wait = () => new Promise((resolve) => setImmediate(resolve));
    const make = (id: number) => ({ id, nickname: `Player ${id}`, emit() {}, sendChat() {} });
    const [player, other] = [make(1), make(2)];
    const service = createEmoteService<HmpEmotePlayer>({
        database: {} as never,
        repository: { start: async () => {}, list: async () => [], put: async () => {} } as never,
        core: {
            accounts: { getByPlayer: (who: { id: number }) => ({ id: who.id * 10 }) },
            groups: { staff: async () => true },
            metadata: {
                getAccount: async (id: number) => { await wait(); return stored.get(id); },
                setAccount: async (id: number, _key: string, value: string[]) => { await wait(); if (failWrites-- > 0) throw new Error("lost connection"); stored.set(id, [...value]); return value; },
            },
        } as never,
        config: {
            command: "emote", enabled: true, allowAll: true, maxFavorites: 3, maxAliases: 2,
            editorGroups: [{ key: "admin", minimumGrade: 1 }], ui: { url: "fw://resources/hmp-emotes/dist/menu.html" },
            aliases: { apple: "/Game/Apple.Apple", popcorn: "/Game/Popcorn.Popcorn" }, activities: [],
        },
        migrations: [], players: () => [player], events: { emit() {} }, now: () => 100,
    });
    await service.ready();

    // Stars clicked before the first is saved each count, and one player's do not touch another's.
    await Promise.all([service.favorites.toggle(player, "A/One"), service.favorites.toggle(other, "B/One"), service.favorites.toggle(player, "A/Two"), service.favorites.toggle(player, "A/One")]);
    assert.deepStrictEqual([stored.get(10), stored.get(20)], [["A/Two"], ["B/One"]]);
    // The limit holds for quick clicks too.
    const results = await Promise.allSettled(["A/Three", "A/Four", "A/Five"].map((path) => service.favorites.toggle(player, path)));
    assert.deepStrictEqual(results.map((result) => result.status), ["fulfilled", "fulfilled", "rejected"]);
    assert.deepStrictEqual(stored.get(10), ["A/Two", "A/Three", "A/Four"]);
    // A failed save does not hold up the next click.
    failWrites = 1;
    const [failed, next] = await Promise.allSettled([service.favorites.toggle(player, "A/Two"), service.favorites.toggle(player, "A/Three")]);
    assert.deepStrictEqual([failed.status, next.status], ["rejected", "fulfilled"]);
    assert.deepStrictEqual(stored.get(10), ["A/Two", "A/Four"]);

    // A full alias list still takes a rename, which frees the old name, but no new row.
    await assert.rejects(service.aliases.set(player, { name: "wave", path: "/Game/Wave.Wave", kind: "pose", channel: "FullBody" }), /Alias list is full \(2\)/);
    await service.aliases.set(player, { name: "fruit", path: "/Game/Apple.Apple", kind: "pose", channel: "FullBody" });
    assert.deepStrictEqual(service.emotes.list().map((entry) => entry.name), ["fruit", "popcorn"]);
    await assert.rejects(service.aliases.set(player, { name: "wave", path: "/Game/Wave.Wave", kind: "pose", channel: "FullBody" }), /Alias list is full \(2\)/);
    service.stop();
}

run().then(playerActivities).then(retriedStart).then(emoteWheel).then(quickFavoritesAndFullList).then(() => console.log("hmp-emotes tests passed"));
