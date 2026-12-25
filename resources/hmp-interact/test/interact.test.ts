import assert = require("node:assert");
import { test } from "node:test";
import normalizeModule = require("../shared/normalize");
import configModule = require("../server/config");
import messagesModule = require("../server/messages");
import serviceModule = require("../server/service");
import clientModule = require("../client/interact");
import type { HmpInteractPlayer, HmpInteractionDefinition } from "../types";

const { normalizeInteraction, publicZone } = normalizeModule;
const { loadConfig } = configModule;
const { DEFAULT_MESSAGES, fillMessage, normalizeMessages } = messagesModule;
const { createInteractService } = serviceModule;
const { createInteractClient } = clientModule;

interface TestPlayer extends HmpInteractPlayer {
    messages: Array<{ event: string; payload: unknown }>;
}

/** "1.11" characters take a look, an idle clip, a wand and a held prop; a "1.10" one has none of them. */
function setup(host: "1.10" | "1.11" = "1.11") {
    let clock = 1000;
    const player = (id: number, x = 0): TestPlayer => ({
        id,
        nickname: `Player ${id}`,
        position: { x, y: 0, z: 0 },
        location() { return { areaId: "Hogwarts", regionId: "LibraryAnnex", destinationId: null, x: this.position.x, y: this.position.y, z: this.position.z, yaw: 0, revision: 1 }; },
        messages: [],
        emit(event, payload) { this.messages.push({ event, payload }); },
    });
    let characterId = 12;
    const first = player(7);
    const second = player(8);
    const groups = new Set(["student"]);
    const items = new Map([["wand", 1]]);
    const notifications: unknown[] = [];
    const menus: unknown[] = [];
    const progresses: unknown[] = [];
    let menuChoice: string | null = null;
    let progressResult = true;
    const emitted: Array<{ event: string; args: unknown[] }> = [];
    const created: Array<{ key: string; model: string | number; options: unknown }> = [];
    const destroyed: string[] = [];
    const charactersCreated: Array<{ key: string; characterId: string; options: unknown }> = [];
    const charactersDestroyed: string[] = [];
    const charactersHeld: unknown[][] = [];
    let failedCreates = 0;
    const service = createInteractService<TestPlayer>({
        core: {
            characters: { active: () => ({ id: characterId, name: "Poppy" }) },
            groups: { has: async (_candidate: TestPlayer | number, key: string) => groups.has(key) },
        } as never,
        inventory: {
            inventory: { has: async (_candidate: TestPlayer | number, name: string, amount = 1) => (items.get(name) || 0) >= amount },
        } as never,
        ui: {
            notify(_candidate: TestPlayer, value: unknown) { notifications.push(value); return true; },
            async context(_candidate: TestPlayer, value: unknown) { menus.push(value); return menuChoice; },
            async progress(_candidate: TestPlayer, value: unknown) { progresses.push(value); return progressResult; },
        } as never,
        players: () => [first, second],
        events: { emit(event, ...args) { emitted.push({ event, args }); } },
        worldObjects: {
            create(key, model, options) { if (failedCreates-- > 0) throw new Error("world object unavailable"); created.push({ key, model, options }); return {}; },
            destroy(key) { destroyed.push(key); return true; },
        },
        characters: {
            create(key, characterId, options) {
                if (characterId === "Peeves") return undefined;
                charactersCreated.push({ key, characterId, options });
                if (host === "1.10") return {};
                return {
                    playClip(...args: unknown[]) { charactersHeld.push(["clip", key, ...args]); return true; },
                    setWand(...args: unknown[]) {
                        if (args[1] === "T999_Broken") throw new Error("setWand: style must be a DT_CustomWandStyle row key");
                        charactersHeld.push(["wand", key, ...args]);
                    },
                    equipProp(...args: unknown[]) { charactersHeld.push(["prop", key, ...args]); },
                };
            },
            destroy(key) { charactersDestroyed.push(key); return true; },
            ...(host === "1.10" ? {} : {
                canPlayClip: (characterId: string) => characterId !== "SortingHat",
                canHoldWand: (characterId: string) => characterId !== "SortingHat",
            }),
        },
        logger: { info() {}, warn() {}, error() {} },
        now: () => clock,
    });
    return {
        service, first, second, groups, items, notifications, menus, progresses, emitted, created, destroyed,
        charactersCreated, charactersDestroyed, charactersHeld,
        choose(value: string | null) { menuChoice = value; },
        completeProgress(value: boolean) { progressResult = value; },
        advance(milliseconds: number) { clock += milliseconds; },
        switchCharacter() { characterId++; },
        failNextWorldCreate() { failedCreates = 1; },
    };
}

test("discards a late permission result after disconnect, movement or character switch", async () => {
    for (const change of ["disconnect", "move", "switch"]) {
        const state = setup();
        let calls = 0;
        let used = false;
        let finish!: (ok: boolean) => void;
        state.service.register({
            id: "counter", label: "Trade", resource: "test", position: { x: 0, y: 0, z: 0 },
            requirements: { allow: async () => ++calls === 1 || new Promise<boolean>((resolve) => { finish = resolve; }) },
            handler() { used = true; },
        });
        const pending = state.service.trigger(state.first, "counter");
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (change === "disconnect") state.service.disconnect(state.first);
        if (change === "move") state.first.position.x = 2000;
        if (change === "switch") state.switchCharacter();
        finish(true);
        assert.equal(await pending, false, change);
        assert.equal(used, false);
        assert.equal(state.service.status().activePlayers, 0);
    }
});

test("normalizes bounded interaction definitions and rejects ambiguous options", () => {
    const normalized = normalizeInteraction({
        id: "shop.counter",
        resource: "hmp-shops",
        label: "  Browse\nWands  ",
        position: { x: 1, y: 2, z: 3 },
        radius: 200,
        promptDistance: 900,
        areaId: "Hogwarts",
        regionId: "LibraryAnnex",
        options: [{ id: "browse", label: "Browse", handler() {} }],
    });
    assert.strictEqual(normalized.label, "Browse Wands");
    assert.strictEqual(normalized.promptDistance, 200);
    assert.strictEqual(normalized.areaId, "Hogwarts");
    assert.throws(() => normalizeInteraction({
        id: "duplicate",
        resource: "test",
        label: "Duplicate",
        position: { x: 0, y: 0, z: 0 },
        options: [
            { id: "same", label: "One", handler() {} },
            { id: "same", label: "Two", handler() {} },
        ],
    }), /duplicated/);
});

test("registers owned zones, publishes optional props and cleans up safely", async () => {
    const state = setup();
    const dispose = state.service.register({
        id: "wardrobe",
        resource: "hmp-characters",
        label: "Change appearance",
        position: { x: 10, y: 20, z: 30 },
        object: { model: "/Game/Wardrobe.Wardrobe", yaw: 90 },
        handler() {},
    });
    assert.strictEqual(state.service.status().interactions, 1);
    assert.strictEqual(state.created[0].key, "hmp-interact:wardrobe");
    await nextTurn();
    assert.ok(state.first.messages.some((message) => message.event === "hmp-interact:snapshot"));
    assert.throws(() => state.service.register({
        id: "wardrobe", resource: "other", label: "Hijack", position: { x: 0, y: 0, z: 0 }, handler() {},
    }), /already owned/);
    state.failNextWorldCreate();
    assert.throws(() => state.service.register({
        id: "wardrobe", resource: "hmp-characters", label: "Replacement", position: { x: 0, y: 0, z: 0 },
        object: { model: "/Game/Other.Other" }, handler() {},
    }), /world object unavailable/);
    assert.strictEqual(state.service.get("wardrobe")?.label, "Change appearance");
    assert.strictEqual(dispose(), true);
    assert.strictEqual(dispose(), false);
    assert.deepStrictEqual(state.destroyed, ["hmp-interact:wardrobe", "hmp-interact:wardrobe"]);
});

test("passes a prop's look and reach to the host, never below its radius, and refuses a lifetime or motion", () => {
    const state = setup();
    const look = {
        model: "/Game/Cauldron.Cauldron",
        streamRange: 50,
        drawDistance: 120,
        animation: "/Game/Bubble_anm.Bubble_anm",
        material: " /Game/M_Copper.M_Copper ",
        startFx: "/Game/VFX/NS_Puff.NS_Puff",
    };
    state.service.register({ id: "cauldron.look", resource: "hmp-potions", label: "Brew", position: { x: 0, y: 0, z: 0 }, radius: 300, object: look, handler() {} });
    assert.deepStrictEqual(state.created[0].options, {
        x: 0, y: 0, z: 0, pitch: 0, yaw: 0, roll: 0, scale: 1, collision: true,
        streamRange: 300, drawDistance: 300,
        animation: "/Game/Bubble_anm.Bubble_anm", material: "/Game/M_Copper.M_Copper", startFx: "/Game/VFX/NS_Puff.NS_Puff",
    });
    state.service.register({ id: "cauldron.far", resource: "hmp-potions", label: "Brew", position: { x: 0, y: 0, z: 0 }, object: { model: "/Game/Cauldron.Cauldron", streamRange: 90000, drawDistance: 0 }, handler() {} });
    assert.strictEqual((state.created[1].options as { streamRange: number }).streamRange, 90000);
    assert.strictEqual((state.created[1].options as { drawDistance: number }).drawDistance, 0, "0 never culls");
    state.service.register({ id: "cauldron.plain", resource: "hmp-potions", label: "Brew", position: { x: 0, y: 0, z: 0 }, object: { model: "/Game/Cauldron.Cauldron" }, handler() {} });
    const plain = state.created[2].options as Record<string, unknown>;
    assert.deepStrictEqual(["streamRange", "drawDistance", "animation", "material", "startFx"].map((field) => plain[field]), [undefined, undefined, undefined, undefined, undefined], "an unset option keeps the host's own default, as on an older host");
    for (const extra of [{ ttl: 30 }, { motion: { speed: 100 } }, { endFx: "/Game/VFX/NS_Puff.NS_Puff" }, { shrinkOut: 1 }]) {
        assert.throws(() => normalizeInteraction({
            id: "cauldron.timed", resource: "hmp-potions", label: "Brew", position: { x: 0, y: 0, z: 0 },
            object: { model: "/Game/Cauldron.Cauldron", ...extra } as never, handler() {},
        }), /lasts as long as the interaction/);
    }
});

test("publishes an optional character at the zone position and destroys it with the zone", () => {
    const state = setup();
    const dispose = state.service.register({
        id: "shop.ollivander",
        resource: "hmp-shops",
        label: "Browse wands",
        position: { x: 10, y: 20, z: 30 },
        character: { characterId: "GerboldOllivander", yaw: 90, label: "  Gerbold Ollivander " },
        handler() {},
    });
    assert.deepStrictEqual(state.charactersCreated, [{
        key: "hmp-interact:shop.ollivander",
        characterId: "GerboldOllivander",
        options: { x: 10, y: 20, z: 30, yaw: 90, scale: 1, label: "Gerbold Ollivander", promptHeight: 100 },
    }]);
    assert.strictEqual(state.created.length, 0);
    assert.strictEqual(state.service.get("shop.ollivander")?.promptOffsetZ, 40);
    assert.throws(() => state.service.register({
        id: "shop.refused", resource: "hmp-shops", label: "Refused", position: { x: 0, y: 0, z: 0 },
        character: { characterId: "Peeves" }, handler() {},
    }), /was refused/);
    assert.throws(() => normalizeInteraction({
        id: "shop.bad", resource: "hmp-shops", label: "Bad", position: { x: 0, y: 0, z: 0 },
        character: { characterId: "/Game/Not.An_Id" }, handler() {},
    }), /invalid character id/);
    assert.strictEqual(dispose(), true);
    assert.deepStrictEqual(state.charactersDestroyed, ["hmp-interact:shop.ollivander"]);
    assert.deepStrictEqual(state.destroyed, []);
});

test("dresses a character in a look, an idle clip, a wand and a held prop", () => {
    const state = setup();
    const look = { format: "hogwartsmp-look", version: 6, gender: "female", presets: { Face: "HUF_Face_01" }, gear: ["GA_Outfit_002"] };
    const clip = "/Game/Animation/Human/Hu_Crouch_RF_Idle_anm.Hu_Crouch_RF_Idle_anm";
    const lantern = "/Game/Props/SM_Lantern.SM_Lantern";
    state.service.register({
        id: "shop.keeper", resource: "hmp-shops", label: "Browse", position: { x: 0, y: 0, z: 0 }, handler() {},
        character: { characterId: "AgnesCoffey", look: look as never, clip, wand: "T003_M01_H007_M02", prop: { path: lantern, socket: "SKT_LeftHandSocket", offset: { yaw: 900, x: 10 } } },
    });
    const created = state.charactersCreated[0].options as { look: unknown };
    assert.deepStrictEqual(created.look, look);
    assert.notStrictEqual(created.look, look, "the body wears a copy of the look");
    assert.deepStrictEqual(state.charactersHeld, [
        ["clip", "hmp-interact:shop.keeper", clip],
        ["wand", "hmp-interact:shop.keeper", true, "T003_M01_H007_M02"],
        ["prop", "hmp-interact:shop.keeper", lantern, { socket: "SKT_LeftHandSocket", offset: { pitch: 0, yaw: 360, roll: 0, x: 10, y: 0, z: 0, scale: 1 } }],
    ]);
    state.service.register({ id: "shop.wand", resource: "hmp-shops", label: "Browse", position: { x: 0, y: 0, z: 0 }, handler() {}, character: { characterId: "AgnesCoffey", wand: true } });
    state.service.register({ id: "shop.lamp", resource: "hmp-shops", label: "Browse", position: { x: 0, y: 0, z: 0 }, handler() {}, character: { characterId: "AgnesCoffey", prop: { path: lantern } } });
    assert.deepStrictEqual(state.charactersHeld.slice(3), [
        ["wand", "hmp-interact:shop.wand", true, undefined],
        ["prop", "hmp-interact:shop.lamp", lantern, { socket: "WandSocket" }],
    ]);
    assert.ok(!("look" in (state.charactersCreated[1].options as object)), "no look leaves the id's own");

    const refused = (character: Record<string, unknown>) => () => state.service.register({
        id: "shop.refused", resource: "hmp-shops", label: "Refused", position: { x: 0, y: 0, z: 0 }, handler() {},
        character: { characterId: "AgnesCoffey", ...character } as never,
    });
    assert.throws(refused({ clip: "Hu_Crouch_RF_Idle_anm" }), /invalid character clip/);
    assert.throws(refused({ clip: "/Game/../Secret.Secret" }), /invalid character clip/);
    assert.throws(refused({ wand: "T003 M01" }), /invalid character wand/);
    assert.throws(refused({ look: 5 }), /invalid character look/);
    assert.throws(refused({ look: " " }), /invalid character look/);
    assert.throws(refused({ prop: { socket: "SKT_LeftHandSocket" } }), /invalid character prop/);
    assert.throws(refused({ wand: true, prop: { path: lantern } }), /cannot hold a prop in WandSocket with its wand/);
    assert.throws(refused({ characterId: "SortingHat", clip }), /'SortingHat' cannot play a clip/);
    assert.throws(refused({ characterId: "SortingHat", wand: true }), /'SortingHat' cannot hold a wand/);
    assert.strictEqual(state.charactersCreated.length, 3, "a body that cannot take them is never created");
    // A host refusal after creation takes the body away again.
    assert.throws(refused({ wand: "T999_Broken" }), /DT_CustomWandStyle/);
    assert.deepStrictEqual(state.charactersDestroyed, ["hmp-interact:shop.refused"]);
    assert.strictEqual(state.service.get("shop.refused"), null);
});

test("a host before character clips builds the body and ignores its look, clip, wand and prop", () => {
    const state = setup("1.10");
    state.service.register({
        id: "shop.keeper", resource: "hmp-shops", label: "Browse", position: { x: 0, y: 0, z: 0 }, handler() {},
        character: { characterId: "SortingHat", look: "{}", clip: "/Game/Hu_Idle.Hu_Idle", wand: true, prop: { path: "/Game/SM_Lantern.SM_Lantern", socket: "SKT_LeftHandSocket" } },
    });
    assert.strictEqual(state.charactersCreated.length, 1);
    assert.strictEqual((state.charactersCreated[0].options as { look: string }).look, "{}", "an older host ignores the option");
    assert.deepStrictEqual(state.charactersHeld, []);
    assert.ok(state.service.get("shop.keeper"));
});

test("seats one player at a time and frees the seat when they stand, leave or it goes away", async () => {
    const state = setup();
    const seatMessages = (player: TestPlayer) => player.messages.filter((message) => message.event === "hmp-interact:seat").map((message) => JSON.parse(String(message.payload)));
    let sat = 0;
    state.service.register({
        id: "bench.1",
        resource: "hmp-furniture",
        label: "Sit",
        position: { x: 0, y: 0, z: 0 },
        object: { model: "/Game/Gameplay/Stations/Bench/Props/SM_HM_Bench_A.SM_HM_Bench_A" },
        seat: { position: { x: 0, y: 56, z: -90 }, yaw: 180, clip: "/Game/Sit.Sit", exit: { x: 0, y: 120, z: -90 } },
        handler() { sat++; },
    });
    assert.strictEqual(await state.service.trigger(state.first, "bench.1"), true);
    assert.strictEqual(sat, 1);
    assert.deepStrictEqual(seatMessages(state.first), [{
        id: "bench.1", position: { x: 0, y: 56, z: -90 }, yaw: 180, clip: "/Game/Sit.Sit", exit: { x: 0, y: 120, z: -90 },
    }]);
    assert.strictEqual(await state.service.trigger(state.second, "bench.1"), false);
    assert.deepStrictEqual(state.notifications.at(-1), { description: "Someone is already sitting there.", tone: "warning" });
    assert.strictEqual(sat, 1, "an occupied seat runs no handler");
    assert.strictEqual(state.service.stand(state.second, "bench.1"), false, "only the occupant can free a seat");
    assert.strictEqual(state.service.stand(state.first, "bench.1"), true);
    state.advance(1000);
    assert.strictEqual(await state.service.trigger(state.second, "bench.1"), true);
    state.service.disconnect(state.second);
    state.advance(1000);
    assert.strictEqual(await state.service.trigger(state.first, "bench.1"), true, "a seated player leaving frees the seat");
    state.service.unregister("bench.1", "hmp-furniture");
    state.service.register({ id: "bench.1", resource: "hmp-furniture", label: "Sit", position: { x: 0, y: 0, z: 0 }, seat: { position: { x: 0, y: 0, z: -90 } } });
    state.advance(1000);
    assert.strictEqual(await state.service.trigger(state.second, "bench.1"), true, "a seat with no handler only seats, and unregistering freed it");
    assert.deepStrictEqual(seatMessages(state.second).at(-1), { id: "bench.1", position: { x: 0, y: 0, z: -90 } });
    const base = { id: "bench.bad", resource: "test", label: "Sit", position: { x: 0, y: 0, z: 0 }, radius: 200 };
    assert.throws(() => normalizeInteraction({ ...base, seat: { position: { x: 500, y: 0, z: 0 } } }), /within its radius/);
    assert.throws(() => normalizeInteraction({ ...base, seat: { position: { x: 0, y: 0, z: 0 }, exit: { x: 0, y: 0, z: Number.NaN } } }), /finite seat position/);
    assert.throws(() => normalizeInteraction({ ...base, seat: { position: { x: 0, y: 0, z: 0 } }, options: [{ id: "a", label: "A", handler() {} }] }), /cannot seat/);
});

test("rejects forged distance and requirements, then applies cooldown after execution", async () => {
    const state = setup();
    let uses = 0;
    state.service.register({
        id: "restricted",
        resource: "test",
        label: "Restricted",
        position: { x: 0, y: 0, z: 0 },
        radius: 100,
        requirements: { character: true, groups: [{ key: "student" }], items: [{ name: "wand" }] },
        cooldownMs: 1000,
        handler() { uses++; },
    });
    state.first.position.x = 500;
    assert.strictEqual(await state.service.trigger(state.first, "restricted"), false);
    state.advance(201);
    state.first.position.x = 0;
    state.items.clear();
    assert.strictEqual(await state.service.trigger(state.first, "restricted"), false);
    assert.strictEqual(uses, 0);
    state.items.set("wand", 1);
    state.advance(201);
    assert.strictEqual(await state.service.trigger(state.first, "restricted"), true);
    state.advance(201);
    assert.strictEqual(await state.service.trigger(state.first, "restricted"), false);
    assert.strictEqual(uses, 1);
    state.advance(1001);
    assert.strictEqual(await state.service.trigger(state.first, "restricted"), true);
    assert.strictEqual(uses, 2);
});

test("filters snapshots and triggers by live game area", async () => {
    const state = setup();
    state.service.register({ id: "castle", resource: "test", label: "Castle", areaId: "Hogwarts", position: { x: 0, y: 0, z: 0 }, handler() {} });
    state.service.register({ id: "hamlet", resource: "test", label: "Hamlet", areaId: "Overland", position: { x: 0, y: 0, z: 0 }, handler() {} });
    state.first.messages.length = 0;
    assert.strictEqual(state.service.sync(state.first), true);
    const snapshot = JSON.parse(String(state.first.messages.at(-1)?.payload)) as { interactions: Array<{ id: string }> };
    assert.deepStrictEqual(snapshot.interactions.map((entry) => entry.id), ["castle"]);
    assert.strictEqual(await state.service.trigger(state.first, "hamlet"), false);
    state.first.location = () => null;
    state.first.messages.length = 0;
    state.service.sync(state.first);
    const travelling = JSON.parse(String(state.first.messages.at(-1)?.payload)) as { interactions: unknown[] };
    assert.deepStrictEqual(travelling.interactions, []);
});

test("offers validated options, rechecks progress and enforces exclusive execution", async () => {
    const state = setup();
    let selected = "";
    state.choose("brew");
    state.service.register({
        id: "cauldron",
        resource: "hmp-potions",
        label: "Cauldron",
        position: { x: 0, y: 0, z: 0 },
        options: [
            { id: "locked", label: "Locked", requirements: { items: [{ name: "moonstone" }] }, handler() {} },
            { id: "brew", label: "Brew", progress: { duration: 500, canCancel: true }, handler(context) { selected = context.option?.id || ""; } },
        ],
    });
    assert.strictEqual(await state.service.trigger(state.first, "cauldron"), true);
    assert.strictEqual(selected, "brew");
    assert.strictEqual(state.progresses.length, 1);
    const menu = state.menus[0] as { options: Array<{ id: string; disabled: boolean }> };
    assert.strictEqual(menu.options.find((option) => option.id === "locked")?.disabled, true);

    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    state.service.register({
        id: "exclusive",
        resource: "test",
        label: "Exclusive",
        position: { x: 0, y: 0, z: 0 },
        exclusive: true,
        async handler() { await pending; },
    });
    state.advance(201);
    const firstUse = state.service.trigger(state.first, "exclusive");
    await Promise.resolve();
    assert.strictEqual(await state.service.trigger(state.second, "exclusive"), false);
    release();
    assert.strictEqual(await firstUse, true);
});

test("keeps a player to one interaction until its handler is done, and no longer than ten seconds", async () => {
    const state = setup();
    const finish: Array<() => void> = [];
    state.service.register({
        id: "cauldron.brew",
        resource: "hmp-potions",
        label: "Brew",
        position: { x: 0, y: 0, z: 0 },
        cooldownMs: 5000,
        handler: () => new Promise<void>((resolve) => { finish.push(resolve); }),
    });
    const press = () => state.service.trigger(state.first, "cauldron.brew");
    const settle = () => new Promise((resolve) => setImmediate(resolve));

    const brewing = press();
    await settle();
    state.advance(1000);
    assert.strictEqual(await Promise.race([press(), settle().then(() => "running")]), false);
    assert.strictEqual(finish.length, 1, "the handler ran again beside itself");
    finish[0]();
    assert.strictEqual(await brewing, true);
    state.advance(1000);
    assert.strictEqual(await press(), false, "the cooldown holds after the handler");

    state.advance(5000);
    const stuck = press();
    await settle();
    state.advance(10_000);
    const next = press();
    await settle();
    assert.strictEqual(finish.length, 3, "a handler that never settles locked the player out");
    finish[1]();
    assert.strictEqual(await stuck, true);
    assert.strictEqual(state.service.status().activePlayers, 1, "the late handler released the newer interaction");
    finish[2]();
    assert.strictEqual(await next, true);
    assert.strictEqual(state.service.status().activePlayers, 0);
});

test("client arbitrates one prompt, sends only its selected id and tears down", () => {
    const handlers = new Map<string, (payload?: unknown) => unknown>();
    const sent: Array<{ event: string; payload: unknown }> = [];
    const prompts: unknown[][] = [];
    let keyHandler: (() => void) | null = null;
    let position = { x: 0, y: 0, z: 0 };
    let locked = false;
    let clock = 1000;
    let cleared = false;
    let hidden = 0;
    const client = createInteractClient({
        events: { on: (event, handler) => handlers.set(event, handler), emitServer: (event, payload) => sent.push({ event, payload }) },
        input: { shortcuts: {
            register(definition) {
                keyHandler = () => { if (!definition.when || definition.when()) definition.handler("f", "down"); };
                return () => { cleared = true; return true; };
            },
        } },
        hud: { showPrompt: (...args) => prompts.push(args), hidePrompt: () => { hidden++; } },
        localPlayer: { getPosition: () => position },
        game: { areControlsLocked: () => locked },
        timers: { setInterval: () => 99 as unknown as ReturnType<typeof setInterval>, clearInterval() { cleared = true; } },
        now: () => clock,
    });
    assert.strictEqual(sent[0].event, "hmp-interact:ready");
    assert.strictEqual(client.receiveSnapshot({ revision: 1, interactions: [
        { id: "near", label: "Near", position: { x: 20, y: 0, z: 0 }, promptDistance: 100, promptOffsetZ: 50, priority: 0 },
        { id: "priority", label: "Priority", position: { x: 50, y: 0, z: 0 }, promptDistance: 100, promptOffsetZ: 50, priority: 2 },
    ] }), true);
    assert.strictEqual(client.status().active, "priority");
    assert.deepStrictEqual(prompts.at(-1), ["F", "Priority", 50, 0, 50]);
    assert.ok(keyHandler);
    (keyHandler as unknown as () => void)();
    assert.deepStrictEqual(JSON.parse(String(sent.at(-1)?.payload)), { id: "priority", revision: 1 });
    clock += 300;
    locked = true;
    assert.strictEqual(client.scan(), null);
    assert.ok(hidden > 0);
    locked = false;
    position = { x: 1000, y: 0, z: 0 };
    assert.strictEqual(client.scan(), null);
    assert.strictEqual(client.receiveSnapshot({ revision: 0, interactions: [] }), false);
    assert.strictEqual(client.stop(), true);
    assert.strictEqual(client.stop(), false);
    assert.strictEqual(cleared, true);
});

test("the outline command is off unless configured, and outlines reach only the player who asked", async () => {
    const Hmp = (file: Record<string, unknown>) => ({
        config: {
            load: <T>(_path: string | string[], options?: { defaults?: Partial<T> }) => ({ ...options?.defaults, ...file }) as T,
            merge: () => ({}) as never,
            env: {
                boolean: (value: unknown, fallback = false) => value === "true" ? true : value === "false" ? false : fallback,
                number: (value: unknown, fallback?: number) => value === undefined || value === "" ? fallback : Number(value),
                json: () => undefined as never,
            },
        },
        text: { clean: (value: unknown, maximum = 120) => String(value ?? "").trim().slice(0, maximum) },
    }) as unknown as Parameters<typeof loadConfig>[0];
    assert.deepStrictEqual(loadConfig(Hmp({}), { env: {} }), { enableCommands: false, command: "interact", entityPrompts: true, entityScanMs: 250, swallowKey: true, messages: DEFAULT_MESSAGES });
    assert.deepStrictEqual(loadConfig(Hmp({ enableCommands: true, command: "Zones" }), { env: {} }), { enableCommands: true, command: "zones", entityPrompts: true, entityScanMs: 250, swallowKey: true, messages: DEFAULT_MESSAGES });
    assert.strictEqual(loadConfig(Hmp({ swallowKey: false }), { env: {} }).swallowKey, false);
    assert.strictEqual(loadConfig(Hmp({}), { env: { HMP_INTERACT_SWALLOW_KEY: "false" } }).swallowKey, false);
    assert.deepStrictEqual(loadConfig(Hmp({ entityPrompts: false, entityScanMs: 500 }), { env: {} }).entityPrompts, false);
    assert.strictEqual(loadConfig(Hmp({ entityScanMs: 500 }), { env: {} }).entityScanMs, 500);
    assert.strictEqual(loadConfig(Hmp({}), { env: { HMP_INTERACT_ENTITY_PROMPTS: "false", HMP_INTERACT_ENTITY_SCAN_MS: "1000" } }).entityPrompts, false);
    assert.strictEqual(loadConfig(Hmp({}), { env: { HMP_INTERACT_ENTITY_SCAN_MS: "1000" } }).entityScanMs, 1000);
    assert.strictEqual(loadConfig(Hmp({ enableCommands: true }), { env: { HMP_INTERACT_COMMANDS: "false" } }).enableCommands, false);
    assert.deepStrictEqual(loadConfig(Hmp({ messages: { standUp: "Aufstehen" } }), { env: {} }).messages, { ...DEFAULT_MESSAGES, standUp: "Aufstehen" });
    assert.throws(() => loadConfig(Hmp({ command: "zones!" }), { env: {} }), /unsupported characters/);

    const state = setup();
    state.service.register({ id: "counter", resource: "hmp-shops", label: "Shop", position: { x: 0, y: 0, z: 0 }, radius: 300, promptDistance: 120, handler() {} });
    await nextTurn();
    const last = (player: TestPlayer) => JSON.parse(String(player.messages.filter((message) => message.event === "hmp-interact:snapshot").at(-1)?.payload));
    assert.strictEqual(last(state.first).outlines, undefined);
    assert.strictEqual(last(state.first).interactions[0].radius, undefined, "radius stays on the server by default");
    assert.strictEqual(state.service.setOutlines(state.first), true);
    assert.strictEqual(last(state.first).outlines, true);
    assert.deepStrictEqual([last(state.first).interactions[0].radius, last(state.first).interactions[0].promptDistance], [300, 120]);
    state.service.register({ id: "counter.2", resource: "hmp-shops", label: "Shop", position: { x: 0, y: 0, z: 0 }, handler() {} });
    await nextTurn();
    assert.strictEqual(last(state.first).interactions.length, 2);
    assert.ok(last(state.first).interactions.every((zone: { radius?: number }) => zone.radius !== undefined), "a broadcast keeps the outlines on");
    assert.strictEqual(last(state.second).outlines, undefined, "another player's snapshot is unchanged");
    assert.strictEqual(state.service.setOutlines(state.first), false);
    assert.strictEqual(last(state.first).outlines, undefined);
    state.service.setOutlines(state.first, true);
    state.service.disconnect(state.first);
    state.service.sync(state.first);
    assert.strictEqual(last(state.first).outlines, undefined, "a reconnect starts with outlines off");
});

test("client rings each zone while outlines are on and warns once on a host without Shapes", () => {
    const shapeCalls: unknown[][] = [];
    const notices: string[] = [];
    const make = (shapes?: { create(key: string, shape: unknown): boolean; destroy(key: string): boolean; destroyAll(): number }) => createInteractClient({
        events: { on() {}, emitServer() {} },
        input: { shortcuts: { register: () => () => true } },
        hud: { showPrompt() {}, hidePrompt() {} },
        localPlayer: { getPosition: () => ({ x: 5000, y: 0, z: 0 }) },
        game: { areControlsLocked: () => false, notify: (message) => notices.push(message) },
        shapes: shapes as never,
        timers: { setInterval: () => 99 as unknown as ReturnType<typeof setInterval>, clearInterval() {} },
    });
    const client = make({
        create: (key, shape) => { shapeCalls.push(["create", key, shape]); return true; },
        destroy: (key) => { shapeCalls.push(["destroy", key]); return true; },
        destroyAll: () => { shapeCalls.push(["destroyAll"]); return 0; },
    });
    const counter = { id: "counter", label: "Shop", position: { x: 0, y: 0, z: 90 }, promptDistance: 120, promptOffsetZ: 100, priority: 0, radius: 300 };
    const door = { ...counter, id: "door", promptDistance: 250, radius: 250 };
    client.receiveSnapshot({ revision: 1, interactions: [counter, door] });
    assert.deepStrictEqual(shapeCalls, [], "outlines are off until the server says otherwise");
    client.receiveSnapshot({ revision: 1, outlines: true, interactions: [counter, door] });
    assert.deepStrictEqual(shapeCalls.map((call) => call[1]), ["radius:counter", "prompt:counter", "radius:door"], "a prompt ring only where the prompt is nearer than the radius");
    assert.deepStrictEqual(shapeCalls[0][2], { type: "ring", center: { x: 0, y: 0, z: 90 }, radius: 300, thickness: 6, color: { r: 1, g: 0.72, b: 0.18, a: 0.9 } });
    assert.strictEqual(client.status().outlines, true);
    client.receiveSnapshot({ revision: 2, outlines: true, interactions: [counter] });
    assert.deepStrictEqual(shapeCalls.slice(3), [["destroy", "radius:door"]], "an unchanged ring is not redrawn");
    client.receiveSnapshot({ revision: 3, interactions: [counter] });
    assert.deepStrictEqual(shapeCalls.slice(4), [["destroyAll"]]);
    client.stop();

    const older = make();
    older.receiveSnapshot({ revision: 1, outlines: true, interactions: [counter] });
    older.receiveSnapshot({ revision: 2, outlines: true, interactions: [counter] });
    assert.deepStrictEqual(notices, ["[interact] zone outlines need a HogwartsMP host with Shapes"]);
    older.stop();
});

test("client sits on the server's seat, stands up on F and hands back a seat it cannot take", () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const sent: Array<{ event: string; payload: unknown }> = [];
    const prompts: unknown[][] = [];
    const calls: unknown[][] = [];
    let keyHandler: (() => void) | null = null;
    let clock = 1000;
    const localPlayer: {
        getPosition(): { x: number; y: number; z: number };
        anchor?(at: unknown): boolean;
        releaseAnchor?(exit?: unknown): boolean;
        playClip?(clipPath?: string, options?: unknown): boolean;
    } = {
        getPosition: () => ({ x: 0, y: 0, z: 0 }),
        anchor: (at) => { calls.push(["anchor", at]); return true; },
        releaseAnchor: (...exit) => { calls.push(["release", ...exit]); return true; },
        playClip: (...args) => { calls.push(["clip", ...args]); return true; },
    };
    const client = createInteractClient({
        events: { on: (event, handler) => handlers.set(event, handler), emitServer: (event, payload) => sent.push({ event, payload }) },
        input: { shortcuts: { register(definition) { keyHandler = () => { if (!definition.when || definition.when()) definition.handler("f", "down"); }; return () => true; } } },
        hud: { showPrompt: (...args) => prompts.push(args), hidePrompt() {} },
        localPlayer,
        game: { areControlsLocked: () => false },
        timers: { setInterval: () => 99 as unknown as ReturnType<typeof setInterval>, clearInterval() {} },
        now: () => clock,
    });
    const stands = () => sent.filter((message) => message.event === "hmp-interact:stand").map((message) => JSON.parse(String(message.payload)).id);
    const press = () => { clock += 300; (keyHandler as unknown as () => void)(); };
    const bench = { id: "bench", label: "Sit", position: { x: 0, y: 0, z: 0 }, promptDistance: 100, promptOffsetZ: 50, priority: 0 };
    client.receiveSnapshot({ revision: 1, interactions: [bench, { ...bench, id: "other", label: "Other", priority: 5 }] });
    handlers.get("hmp-interact:seat")?.(JSON.stringify({ id: "bench", position: { x: 0, y: 56, z: -90 }, yaw: 180, clip: "/Game/Sit.Sit", exit: { x: 0, y: 120, z: -90 } }));
    assert.deepStrictEqual(calls, [["anchor", { x: 0, y: 56, z: -90, yaw: 180, camera: true, seated: true }], ["clip", "/Game/Sit.Sit", { loop: false, hold: true }]]);
    assert.strictEqual(client.status().active, "bench", "a seated player's prompt stays on their seat over a higher priority zone");
    assert.deepStrictEqual(prompts.at(-1), ["F", "Stand up", 0, 0, 50]);
    const other = { ...bench, id: "other", label: "Other", priority: 5 };
    client.receiveSnapshot({ revision: 1, standUp: "Aufstehen", interactions: [bench, other] });
    assert.deepStrictEqual(prompts.at(-1), ["F", "Aufstehen", 0, 0, 50], "a seated prompt takes the server's text");
    client.receiveSnapshot({ revision: 1, interactions: [bench, other] });
    assert.deepStrictEqual(prompts.at(-1), ["F", "Stand up", 0, 0, 50]);
    press();
    assert.deepStrictEqual(calls.slice(2), [["release", { x: 0, y: 120, z: -90 }], ["clip", ""]]);
    assert.deepStrictEqual(stands(), ["bench"]);
    assert.ok(!sent.some((message) => message.event === "hmp-interact:trigger"), "standing up triggers nothing");
    handlers.get("anchorReleased")?.("script", { x: 0, y: 56, z: -90 });
    assert.deepStrictEqual(stands(), ["bench"], "the release the stand-up caused is not a second stand");

    handlers.get("hmp-interact:seat")?.({ id: "bench", position: { x: 0, y: 56, z: -90 } });
    handlers.get("anchorReleased")?.("death", { x: 0, y: 56, z: -90 });
    assert.deepStrictEqual(stands(), ["bench", "bench"], "a host release frees the seat");
    handlers.get("hmp-interact:seat")?.({ id: "bench", position: { x: 0, y: 56, z: -90 } });
    client.receiveSnapshot({ revision: 2, interactions: [] });
    assert.deepStrictEqual(calls.at(-1), ["release"], "the seat's interaction going away stands the player up in place");
    assert.deepStrictEqual(stands(), ["bench", "bench", "bench"]);

    delete localPlayer.anchor;
    client.receiveSnapshot({ revision: 3, interactions: [bench] });
    assert.strictEqual(handlers.get("hmp-interact:seat")?.({ id: "bench", position: { x: 0, y: 56, z: -90 } }), false);
    assert.deepStrictEqual(stands(), ["bench", "bench", "bench", "bench"], "a host without anchor hands the seat straight back");
    assert.strictEqual(prompts.at(-1)?.[1], "Sit");
    client.stop();
});

/** A service whose moving interactions follow the entities in `live`, as the host's managers list them. */
function movingSetup(options: { entityPrompts?: boolean; resolver?: boolean } = {}) {
    let clock = 1000;
    const live = new Map<string, { position: { x: number; y: number; z: number }; virtualWorld?: number; handle?: unknown }>();
    const make = (id: number): TestPlayer => ({
        id,
        position: { x: 0, y: 0, z: 0 },
        messages: [],
        emit(event, payload) { this.messages.push({ event, payload }); },
    });
    const first = make(7);
    const second = make(8);
    let uses = 0;
    let ticks = 0;
    let cleared = false;
    let resolves = 0;
    const warnings: unknown[] = [];
    const notices: unknown[] = [];
    const service = createInteractService<TestPlayer>({
        core: { characters: { active: () => null }, groups: { has: async () => true } } as never,
        inventory: { inventory: { has: async () => true } } as never,
        ui: { notify: (_player: TestPlayer, value: unknown) => { notices.push(value); return true; }, context: async () => null, progress: async () => true } as never,
        players: () => [first, second],
        events: { emit() {} },
        entities: options.resolver === false ? undefined : { resolve: (kind, id) => { resolves++; return live.get(`${kind}:${id}`) || null; } },
        entityPrompts: options.entityPrompts,
        entityScanMs: 250,
        timers: { setInterval: () => { ticks++; return 1; }, clearInterval: () => { cleared = true; } },
        logger: { info() {}, warn: (...args: unknown[]) => { warnings.push(args); }, error() {} },
        now: () => clock,
    });
    const near = (player: TestPlayer) => player.messages.filter((message) => message.event === "hmp-interact:near")
        .map((message) => JSON.parse(String(message.payload)) as { near: Array<{ id: string; distance: number }> });
    const snapshot = (player: TestPlayer) => JSON.parse(String(player.messages.filter((message) => message.event === "hmp-interact:snapshot").at(-1)?.payload)) as { interactions: Array<Record<string, unknown>> };
    return {
        service, first, second, live, near, snapshot, warnings, notices,
        uses: () => uses, ticks: () => ticks, cleared: () => cleared, resolves: () => resolves,
        handler: () => { uses++; },
        advance(milliseconds: number) { clock += milliseconds; },
    };
}

test("normalizes an interaction that follows an entity and refuses what cannot ride on one", () => {
    const base = { id: "vendor.cart", resource: "test", label: "Browse", handler() {} };
    const normalized = normalizeInteraction({ ...base, entity: { kind: "npc", id: 42 }, radius: 300 });
    assert.deepStrictEqual(normalized.entity, { kind: "npc", id: 42 });
    assert.strictEqual(normalized.position, undefined);
    assert.strictEqual(normalized.promptOffsetZ, 110, "the host's own height over a body");
    assert.strictEqual(normalizeInteraction({ ...base, entity: { kind: "beast", id: 3 }, promptOffsetZ: 180 }).promptOffsetZ, 180);
    assert.throws(() => normalizeInteraction({ ...base, entity: { kind: "vehicle" as never, id: 1 } }), /invalid entity/);
    assert.throws(() => normalizeInteraction({ ...base, entity: { kind: "npc", id: -1 } }), /invalid entity/);
    assert.throws(() => normalizeInteraction({ ...base, entity: { kind: "npc", id: 1.5 } }), /invalid entity/);
    assert.throws(() => normalizeInteraction({ ...base, entity: { kind: "npc", id: 1 }, position: { x: 0, y: 0, z: 0 } }), /position or an entity/);
    assert.throws(() => normalizeInteraction({ ...base, entity: { kind: "npc", id: 1 }, object: { model: "/Game/Prop.Prop" } }), /world object/);
    assert.throws(() => normalizeInteraction({ ...base, entity: { kind: "npc", id: 1 }, character: { characterId: "AgnesCoffey" } }), /a character/);
    assert.throws(() => normalizeInteraction({ ...base, entity: { kind: "npc", id: 1 }, seat: { position: { x: 0, y: 0, z: 0 } } }), /a seat/);
    assert.throws(() => normalizeInteraction(base), /finite position/);
});

test("measures a moving interaction from where its entity is on the server when F is pressed", async () => {
    const state = movingSetup();
    state.live.set("npc:42", { position: { x: 100, y: 0, z: 0 } });
    state.service.register({ id: "cart", resource: "test", label: "Browse", entity: { kind: "npc", id: 42 }, radius: 200, handler: state.handler });
    const zone = state.snapshot(state.first).interactions[0];
    assert.deepStrictEqual(zone.entity, { kind: "npc", id: 42 });
    assert.strictEqual("position" in zone, false, "no position for the client to trust");
    assert.strictEqual(await state.service.trigger(state.first, "cart"), true);
    state.live.set("npc:42", { position: { x: 900, y: 0, z: 0 } });
    state.advance(201);
    assert.strictEqual(await state.service.trigger(state.first, "cart"), false, "the cart walked away");
    state.first.position.x = 800;
    state.advance(1001);
    assert.strictEqual(await state.service.trigger(state.first, "cart"), true, "the player caught up with it");
    state.live.set("npc:42", { position: { x: 800, y: 0, z: 0 }, virtualWorld: 3 });
    state.advance(1001);
    assert.strictEqual(await state.service.trigger(state.first, "cart"), false, "another virtual world");
    state.live.delete("npc:42");
    state.advance(1001);
    assert.strictEqual(await state.service.trigger(state.first, "cart"), false, "the entity is gone");
    assert.strictEqual(state.uses(), 2);
});

test("a moving scan reads each player's location once and refreshes it on the next scan", () => {
    const { service, live, first, second, near, handler } = movingSetup();
    for (const [id, areaId] of [[1, "Hogwarts"], [2, "Overland"]] as const) {
        live.set(`npc:${id}`, { position: { x: 100, y: 0, z: 0 } });
        service.register({ id: `talk.${id}`, resource: "test", label: "Talk", entity: { kind: "npc", id }, areaId, handler });
    }
    let area = "Hogwarts";
    let reads = 0;
    let failures = 0;
    first.location = () => {
        reads++;
        return { areaId: area, regionId: "LibraryAnnex", destinationId: null, ...first.position, yaw: 0, revision: 1 };
    };
    second.location = () => { failures++; throw new Error("location unavailable"); };
    service.scanEntities();
    assert.deepStrictEqual(near(first).at(-1)?.near, [{ id: "talk.1", distance: 100 }]);
    assert.deepStrictEqual([reads, failures], [1, 1]);
    area = "Overland";
    service.scanEntities();
    assert.deepStrictEqual(near(first).at(-1)?.near, [{ id: "talk.2", distance: 100 }]);
    assert.deepStrictEqual([reads, failures], [2, 2]);
    assert.ok(near(second).every((message) => message.near.length === 0));
});

test("tells each player which moving interactions are near only when that changes, never themselves", () => {
    const state = movingSetup();
    assert.strictEqual(state.ticks(), 0, "no timer before a moving interaction");
    state.live.set("player:8", { position: { x: 150, y: 0, z: 0 } });
    state.live.set("player:7", { position: { x: 0, y: 0, z: 0 } });
    state.service.register({ id: "trade.8", resource: "test", label: "Trade", entity: { kind: "player", id: 8 }, radius: 250, handler: state.handler });
    state.service.register({ id: "trade.7", resource: "test", label: "Trade", entity: { kind: "player", id: 7 }, radius: 250, handler: state.handler });
    assert.deepStrictEqual(state.snapshot(state.first).interactions.map((entry) => entry.id), ["trade.8"]);
    assert.strictEqual(state.ticks(), 1, "one scan timer");
    state.second.position.x = 150;
    state.service.scanEntities();
    assert.deepStrictEqual(state.near(state.first).at(-1)?.near, [{ id: "trade.8", distance: 150 }]);
    assert.deepStrictEqual(state.near(state.second).at(-1)?.near, [{ id: "trade.7", distance: 150 }]);
    const reported = state.near(state.first).length;
    state.service.scanEntities();
    assert.strictEqual(state.near(state.first).length, reported, "nothing moved, nothing sent");
    // A client that restarts asks for its snapshot again and holds no list: the next scan sends it again.
    state.service.sync(state.first);
    state.service.scanEntities();
    assert.strictEqual(state.near(state.first).length, reported + 1);
    assert.deepStrictEqual(state.near(state.first).at(-1)?.near, [{ id: "trade.8", distance: 150 }]);
    const sent = state.first.messages.length;
    state.live.set("player:8", { position: { x: 170, y: 0, z: 0 } });
    state.service.scanEntities();
    assert.strictEqual(state.first.messages.length, sent, "20 cm is not worth a packet");
    state.live.set("player:8", { position: { x: 230, y: 0, z: 0 } });
    state.service.scanEntities();
    assert.deepStrictEqual(state.near(state.first).at(-1)?.near, [{ id: "trade.8", distance: 230 }]);
    state.live.set("player:8", { position: { x: 400, y: 0, z: 0 } });
    state.service.scanEntities();
    assert.deepStrictEqual(state.near(state.first).at(-1)?.near, [], "out of reach");
    state.service.unregister("trade.8");
    assert.strictEqual(state.cleared(), false, "one moving interaction is left");
    state.service.unregister("trade.7");
    assert.strictEqual(state.cleared(), true, "the timer stops with the last one");
    assert.strictEqual(state.service.scanEntities(), 0);
});

test("a scan resolves each followed entity once, however many players it measures", () => {
    const state = movingSetup();
    state.live.set("npc:42", { position: { x: 100, y: 0, z: 0 } });
    state.service.register({ id: "cart", resource: "test", label: "Browse", entity: { kind: "npc", id: 42 }, radius: 250, handler: state.handler });
    const before = state.resolves();
    state.service.scanEntities();
    assert.strictEqual(state.resolves() - before, 1);
    assert.deepStrictEqual(state.near(state.first).at(-1)?.near, [{ id: "cart", distance: 100 }]);
    assert.deepStrictEqual(state.near(state.second).at(-1)?.near, [{ id: "cart", distance: 100 }]);
    state.live.set("npc:42", { position: { x: 400, y: 0, z: 0 } });
    state.service.scanEntities();
    assert.deepStrictEqual(state.near(state.first).at(-1)?.near, [], "the next scan resolves it afresh");
});

test("moving interactions stay inert when configured off or on a host that cannot resolve entities", async () => {
    for (const options of [{ entityPrompts: false }, { resolver: false }]) {
        const state = movingSetup(options);
        state.live.set("npc:42", { position: { x: 0, y: 0, z: 0 } });
        state.service.register({ id: "cart", resource: "test", label: "Browse", entity: { kind: "npc", id: 42 }, handler: state.handler });
        state.service.register({ id: "stall", resource: "test", label: "Stall", position: { x: 0, y: 0, z: 0 }, handler: state.handler });
        await nextTurn();
        assert.deepStrictEqual(state.snapshot(state.first).interactions.map((entry) => entry.id), ["stall"]);
        assert.strictEqual(state.ticks(), 0);
        assert.strictEqual(state.service.scanEntities(), 0);
        assert.strictEqual(await state.service.trigger(state.first, "cart"), false);
        state.advance(201);
        assert.strictEqual(await state.service.trigger(state.first, "stall"), true, "fixed zones work as before");
        assert.strictEqual(state.warnings.length, 1);
    }
});

test("client follows a moving entity with the host's prompt and falls back to nothing without it", () => {
    const run = (withFollow: boolean) => {
        const handlers = new Map<string, (payload?: unknown) => unknown>();
        const sent: Array<{ event: string; payload: unknown }> = [];
        const prompts: unknown[][] = [];
        let keyHandler: (() => void) | null = null;
        let bodies = true;
        const hud = {
            showPrompt: (...args: unknown[]) => { prompts.push(["at", ...args]); },
            hidePrompt: () => { prompts.push(["hide"]); },
            ...(withFollow ? { showPromptOn: (...args: unknown[]) => { prompts.push(["on", ...args]); return bodies; } } : {}),
        };
        const client = createInteractClient({
            events: { on: (event, handler) => handlers.set(event, handler), emitServer: (event, payload) => sent.push({ event, payload }) },
            input: { shortcuts: { register(definition) { keyHandler = () => { if (!definition.when || definition.when()) definition.handler("f", "down"); }; return () => true; } } },
            hud,
            localPlayer: { getPosition: () => ({ x: 0, y: 0, z: 0 }) },
            game: { areControlsLocked: () => false },
            timers: { setInterval: () => 1 as unknown as ReturnType<typeof setInterval>, clearInterval() {} },
            now: () => 1000,
        });
        client.receiveSnapshot({ revision: 1, interactions: [
            { id: "cart", label: "Browse", entity: { kind: "npc", id: 42 }, promptDistance: 200, promptOffsetZ: 110, priority: 0 },
            { id: "stall", label: "Stall", position: { x: 150, y: 0, z: 0 }, promptDistance: 200, promptOffsetZ: 50, priority: 0 },
            { id: "forged", label: "Forged", entity: { kind: "vehicle", id: 1 }, promptDistance: 200, priority: 0 },
        ] });
        assert.strictEqual(client.status().active, "stall", "nothing reported near yet");
        handlers.get("hmp-interact:near")?.({ revision: 1, near: [{ id: "cart", distance: 90 }, { id: "unknown", distance: 10 }] });
        return { client, sent, prompts, press: () => (keyHandler as unknown as () => void)(), hideBodies: () => { bodies = false; } };
    };
    const following = run(true);
    assert.strictEqual(following.client.status().active, "cart", "the nearer cart wins over the stall");
    assert.deepStrictEqual(following.prompts.at(-1), ["on", "npc", 42, "F", "Browse", 110]);
    following.press();
    assert.deepStrictEqual(JSON.parse(String(following.sent.at(-1)?.payload)), { id: "cart", revision: 1 });
    following.hideBodies();
    following.client.receiveNear({ revision: 1, near: [{ id: "cart", distance: 80 }] });
    assert.strictEqual(following.client.status().active, "stall", "a body this client does not draw falls through to the next zone");
    following.client.receiveNear({ revision: 1, near: [] });
    assert.strictEqual(following.client.status().active, "stall");
    following.client.stop();

    const older = run(false);
    assert.strictEqual(older.client.status().active, "stall", "a 1.15 host ignores moving interactions");
    assert.strictEqual(older.client.status().interactions, 1);
    assert.strictEqual(older.prompts.some((entry) => entry[0] === "on"), false);
    older.client.stop();
});

test("a seat keeps the sitter from casting unless it says otherwise, and an older host still seats them", () => {
    const anchors: unknown[] = [];
    let refuseSeated = false;
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const client = createInteractClient({
        events: { on: (event, handler) => handlers.set(event, handler), emitServer() {} },
        input: { shortcuts: { register: () => () => true } },
        hud: { showPrompt() {}, hidePrompt() {} },
        localPlayer: {
            getPosition: () => ({ x: 0, y: 0, z: 0 }),
            anchor(at: { seated?: boolean }) {
                if (refuseSeated && "seated" in at) throw new TypeError("anchor: unknown option seated");
                anchors.push(at);
                return true;
            },
            releaseAnchor: () => true,
        },
        game: { areControlsLocked: () => false },
        timers: { setInterval: () => 1 as unknown as ReturnType<typeof setInterval>, clearInterval() {} },
    });
    client.receiveSnapshot({ revision: 1, interactions: [{ id: "bench", label: "Sit", position: { x: 0, y: 0, z: 0 }, promptDistance: 100, promptOffsetZ: 50, priority: 0 }] });
    handlers.get("hmp-interact:seat")?.({ id: "bench", position: { x: 0, y: 56, z: -90 }, seated: false });
    assert.deepStrictEqual(anchors.at(-1), { x: 0, y: 56, z: -90, camera: true }, "seated: false lets the sitter cast");
    refuseSeated = true;
    assert.strictEqual(handlers.get("hmp-interact:seat")?.({ id: "bench", position: { x: 0, y: 56, z: -90 } }), true);
    assert.deepStrictEqual(anchors.at(-1), { x: 0, y: 56, z: -90, camera: true }, "a host that refuses the option seats without it");
    assert.strictEqual(normalizeInteraction({ id: "s", resource: "t", label: "Sit", position: { x: 0, y: 0, z: 0 }, seat: { position: { x: 0, y: 0, z: 0 }, seated: false } }).seat?.seated, false);
    assert.strictEqual(normalizeInteraction({ id: "s", resource: "t", label: "Sit", position: { x: 0, y: 0, z: 0 }, seat: { position: { x: 0, y: 0, z: 0 } } }).seat?.seated, undefined);
    client.stop();
});

test("normalizes a seat that rides a world object and refuses one the host could not place", () => {
    const base = { id: "boat.seat", resource: "test", label: "Sit", entity: { kind: "worldObject" as const, id: 5 }, radius: 300 };
    const normalized = normalizeInteraction({ ...base, seat: { position: { x: 0, y: 40, z: 20 }, yaw: 90, clip: "/Game/Sit.Sit" } });
    assert.deepStrictEqual(normalized.entity, { kind: "worldObject", id: 5 });
    assert.deepStrictEqual(normalized.seat?.position, { x: 0, y: 40, z: 20 }, "an offset in the object's frame");
    assert.strictEqual(normalized.seat?.clip, "/Game/Sit.Sit");
    assert.throws(() => normalizeInteraction({ ...base, seat: { position: { x: 0, y: 0, z: 0 }, exit: { x: 0, y: 0, z: 0 } } }), /an exit/);
    assert.throws(() => normalizeInteraction({ ...base, seat: { position: { x: 400, y: 0, z: 0 } } }), /within its radius/);
    assert.throws(() => normalizeInteraction({ ...base, seat: { position: { x: 0, y: 0, z: 0 }, clip: "Sit" } }), /seat clip/);
    assert.throws(() => normalizeInteraction({ ...base, entity: { kind: "beast", id: 5 }, seat: { position: { x: 0, y: 0, z: 0 } } }), /a seat/);
    assert.throws(() => normalizeInteraction({ ...base, object: { model: "/Game/Boat.Boat" }, seat: { position: { x: 0, y: 0, z: 0 } } }), /world object/);
});

test("rides a world object's seat through the host and frees it only when the host ends the ride", async () => {
    const state = movingSetup();
    const boat = { id: 5 };
    state.live.set("worldObject:5", { position: { x: 100, y: 0, z: 0 }, handle: boat });
    const calls: unknown[][] = [];
    const riding = new Set<number>();
    let refuse = false;
    for (const player of [state.first, state.second]) {
        Object.assign(player, {
            attachTo(object: unknown, options: unknown) { calls.push(["attach", player.id, object, options]); if (refuse) return false; riding.add(player.id); return true; },
            detach() { calls.push(["detach", player.id]); return riding.delete(player.id); },
            attachment: () => riding.has(player.id) ? { object: boat } : null,
        });
    }
    const seated = (player: TestPlayer) => player.messages.filter((message) => message.event === "hmp-interact:seat").map((message) => JSON.parse(String(message.payload)));
    const unseats = (player: TestPlayer) => player.messages.filter((message) => message.event === "hmp-interact:unseat").map((message) => JSON.parse(String(message.payload)).id);
    state.service.register({
        id: "boat.seat", resource: "test", label: "Sit", entity: { kind: "worldObject", id: 5 }, radius: 300,
        seat: { position: { x: 0, y: 40, z: 20 }, yaw: 90, clip: "/Game/Sit.Sit" },
    });
    assert.deepStrictEqual(state.snapshot(state.first).interactions.map((entry) => entry.id), ["boat.seat"]);
    assert.strictEqual(await state.service.trigger(state.first, "boat.seat"), true);
    assert.deepStrictEqual(calls, [["attach", 7, boat, { offset: { x: 0, y: 40, z: 20 }, yaw: 90, pose: "/Game/Sit.Sit" }]]);
    assert.deepStrictEqual(seated(state.first), [{ id: "boat.seat", ridden: true }], "the client holds no anchor and plays no clip");
    state.advance(1001);
    assert.strictEqual(await state.service.trigger(state.second, "boat.seat"), false, "one rider per seat");

    assert.strictEqual(state.service.stand(state.first, "boat.seat"), true);
    assert.deepStrictEqual(calls.at(-1), ["detach", 7]);
    assert.deepStrictEqual(unseats(state.first), [], "the stand-up only asks: the seat waits for the host");
    assert.strictEqual(state.service.detached(state.first, 6), false, "another object's ride");
    assert.strictEqual(state.service.detached(state.first, 5), true);
    assert.deepStrictEqual(unseats(state.first), ["boat.seat"]);
    state.advance(1001);
    assert.strictEqual(await state.service.trigger(state.second, "boat.seat"), true);
    assert.strictEqual(state.service.stand(state.first, "boat.seat"), false, "a stale stand-up frees nothing");
    assert.deepStrictEqual(unseats(state.first), ["boat.seat", "boat.seat"], "and is answered so the client lets go");
    assert.strictEqual(state.service.stand(state.second, "boat.seat"), true);

    // A death, a teleport or the object's destruction ends the ride on the host's side.
    riding.delete(8);
    assert.strictEqual(state.service.detached(state.second, 5), true);
    state.advance(1001);
    refuse = true;
    assert.strictEqual(await state.service.trigger(state.first, "boat.seat"), false, "a player on a broom cannot ride");
    assert.deepStrictEqual(seated(state.first).length, 1);
    refuse = false;
    state.advance(1001);
    assert.strictEqual(await state.service.trigger(state.first, "boat.seat"), true, "the refused seat was handed back");
    state.service.unregister("boat.seat");
    assert.deepStrictEqual(calls.at(-1), ["detach", 7], "unregistering takes the rider off");
    assert.strictEqual(state.service.detached(state.first, 5), false);
});

test("a rider takes no other seat until the host reports them off, and only their own ride is ended", async () => {
    const state = movingSetup();
    const boat = { id: 5 };
    const broom = { id: 9 };
    state.live.set("worldObject:5", { position: { x: 100, y: 0, z: 0 }, handle: boat });
    state.live.set("worldObject:6", { position: { x: 150, y: 0, z: 0 }, handle: { id: 6 } });
    const rides = new Map<number, { id: number }>();
    const detaches: number[] = [];
    for (const player of [state.first, state.second]) {
        Object.assign(player, {
            attachTo(object: { id: number }) { rides.set(player.id, object); return true; },
            detach() { detaches.push(player.id); return rides.delete(player.id); },
            attachment: () => rides.has(player.id) ? { object: rides.get(player.id) } : null,
        });
    }
    const unseats = (player: TestPlayer) => player.messages.filter((message) => message.event === "hmp-interact:unseat").length;
    const seat = { position: { x: 0, y: 0, z: 0 } };
    state.service.register({ id: "boat.seat", resource: "test", label: "Sit", entity: { kind: "worldObject", id: 5 }, radius: 300, seat });
    state.service.register({ id: "cart.seat", resource: "test", label: "Sit", entity: { kind: "worldObject", id: 6 }, radius: 300, seat });
    state.service.register({ id: "bench", resource: "test", label: "Sit", position: { x: 0, y: 0, z: 0 }, seat });
    assert.strictEqual(await state.service.trigger(state.first, "boat.seat"), true);
    state.advance(1001);
    assert.strictEqual(await state.service.trigger(state.first, "cart.seat"), false, "a rider stands up first");
    state.advance(1001);
    assert.strictEqual(await state.service.trigger(state.first, "bench"), false);
    assert.strictEqual(rides.get(7), boat);
    state.advance(1001);
    assert.strictEqual(await state.service.trigger(state.second, "boat.seat"), false, "the boat seat is still theirs");

    // Another resource carries the rider off on its own object: the seat is dropped, their ride left alone.
    rides.set(7, broom);
    assert.strictEqual(state.service.stand(state.first, "boat.seat"), false);
    assert.deepStrictEqual(detaches, []);
    assert.strictEqual(rides.get(7), broom);
    assert.strictEqual(unseats(state.first), 1);
    state.advance(1001);
    assert.strictEqual(await state.service.trigger(state.second, "boat.seat"), true, "the dropped seat is free");
    rides.set(8, broom);
    state.service.unregister("boat.seat");
    assert.deepStrictEqual(detaches, [], "unregistering never ends a ride it did not start");
    assert.strictEqual(rides.get(8), broom);
});

test("never seats a rider whom another resource already carries on its own object", async () => {
    const state = movingSetup();
    const broom = { id: 9 };
    state.live.set("worldObject:5", { position: { x: 100, y: 0, z: 0 }, handle: { id: 5 } });
    const rides = new Map<number, { id: number }>();
    const attaches: number[] = [];
    for (const player of [state.first, state.second]) {
        Object.assign(player, {
            attachTo(object: { id: number }) { attaches.push(player.id); rides.set(player.id, object); return true; },
            detach() { return rides.delete(player.id); },
            attachment: () => rides.has(player.id) ? { object: rides.get(player.id) } : null,
        });
    }
    let handled = 0;
    state.service.register({
        id: "boat.seat", resource: "test", label: "Sit", entity: { kind: "worldObject", id: 5 }, radius: 300,
        seat: { position: { x: 0, y: 0, z: 0 } },
        handler: ({ player }) => { handled++; if (player.id === 8) rides.set(8, broom); },
    });
    rides.set(7, broom);
    assert.strictEqual(await state.service.trigger(state.first, "boat.seat"), false);
    assert.deepStrictEqual(attaches, [], "their ride is not moved");
    assert.strictEqual(rides.get(7), broom);
    assert.strictEqual(handled, 0, "refused before the handler runs");
    assert.deepStrictEqual(state.notices, [{ description: DEFAULT_MESSAGES.unavailable, tone: "warning" }]);
    // Another resource takes the player while the handler runs: the seat is still refused, and handed back.
    assert.strictEqual(await state.service.trigger(state.second, "boat.seat"), false);
    assert.deepStrictEqual(attaches, []);
    assert.strictEqual(rides.get(8), broom);
    assert.strictEqual(state.notices.length, 2);
    rides.delete(7);
    state.advance(1001);
    assert.strictEqual(await state.service.trigger(state.first, "boat.seat"), true, "the seat was never taken");
    assert.deepStrictEqual(attaches, [7]);
});

test("refuses a dead or mounted rider before the handler and tells a rider the host refused", async () => {
    const state = movingSetup();
    state.live.set("worldObject:5", { position: { x: 100, y: 0, z: 0 }, handle: { id: 5 } });
    let dead = false;
    let mounted: unknown = null;
    let refuse = false;
    const attaches: number[] = [];
    Object.assign(state.first, {
        attachTo() { attaches.push(7); return !refuse; },
        detach: () => true,
        attachment: () => null,
        isDead: () => dead,
        beastSeat: () => mounted,
    });
    let handled = 0;
    state.service.register({
        id: "boat.seat", resource: "test", label: "Sit", entity: { kind: "worldObject", id: 5 }, radius: 300,
        seat: { position: { x: 0, y: 0, z: 0 } },
        handler: () => { handled++; },
    });
    const unavailable = { description: DEFAULT_MESSAGES.unavailable, tone: "warning" };
    dead = true;
    assert.strictEqual(await state.service.trigger(state.first, "boat.seat"), false);
    dead = false;
    mounted = { seat: "rider" };
    state.advance(1001);
    assert.strictEqual(await state.service.trigger(state.first, "boat.seat"), false);
    assert.strictEqual(handled, 0, "refused before the handler runs");
    assert.deepStrictEqual(attaches, []);
    assert.deepStrictEqual(state.notices, [unavailable, unavailable]);

    // A broom only shows when the host refuses the attach, after the handler.
    mounted = null;
    refuse = true;
    state.advance(1001);
    assert.strictEqual(await state.service.trigger(state.first, "boat.seat"), false);
    assert.strictEqual(handled, 1);
    assert.deepStrictEqual(attaches, [7]);
    assert.deepStrictEqual(state.notices, [unavailable, unavailable, unavailable]);
    refuse = false;
    state.advance(1001);
    assert.strictEqual(await state.service.trigger(state.first, "boat.seat"), true, "the seat was handed back");
});

test("frees a seat whose ride the host ended or moved without a report this resource could match", async () => {
    const state = movingSetup();
    const boat = { id: 5 };
    const broom = { id: 9 };
    state.live.set("worldObject:5", { position: { x: 100, y: 0, z: 0 }, handle: boat });
    const rides = new Map<number, { id: number }>();
    for (const player of [state.first, state.second]) {
        Object.assign(player, {
            attachTo(object: { id: number }) { rides.set(player.id, object); return true; },
            detach: () => rides.delete(player.id),
            attachment: () => rides.has(player.id) ? { object: rides.get(player.id) } : null,
        });
    }
    const unseats = (player: TestPlayer) => player.messages.filter((message) => message.event === "hmp-interact:unseat").map((message) => JSON.parse(String(message.payload)).id);
    state.service.register({ id: "boat.seat", resource: "test", label: "Sit", entity: { kind: "worldObject", id: 5 }, radius: 300, seat: { position: { x: 0, y: 0, z: 0 } } });

    // The object is destroyed and the report names no object: the seat waits until the host says they ride nothing.
    assert.strictEqual(await state.service.trigger(state.first, "boat.seat"), true);
    assert.strictEqual(state.service.detached(state.first, Number.NaN), false, "still riding: nothing is freed");
    rides.delete(7);
    assert.strictEqual(state.service.detached(state.first, Number.NaN), true);
    assert.deepStrictEqual(unseats(state.first), ["boat.seat"]);

    // Another resource moves the rider onto its own object without a report: the next sitter finds the seat free.
    state.advance(1001);
    assert.strictEqual(await state.service.trigger(state.first, "boat.seat"), true);
    state.advance(1001);
    assert.strictEqual(await state.service.trigger(state.second, "boat.seat"), false, "taken while they ride it");
    rides.set(7, broom);
    state.advance(1001);
    assert.strictEqual(await state.service.trigger(state.second, "boat.seat"), true);
    assert.deepStrictEqual(unseats(state.first), ["boat.seat", "boat.seat"], "the earlier rider's client lets go");
    assert.strictEqual(rides.get(7), broom, "their other ride stays");
    assert.strictEqual(state.service.detached(state.first, 5), false);
});

test("a replacement that no longer seats the rider on the same object takes them off", async () => {
    const state = movingSetup();
    const boat = { id: 5 };
    state.live.set("worldObject:5", { position: { x: 100, y: 0, z: 0 }, handle: boat });
    state.live.set("worldObject:6", { position: { x: 100, y: 0, z: 0 }, handle: { id: 6 } });
    const rides = new Map<number, { id: number }>();
    const detaches: number[] = [];
    Object.assign(state.first, {
        attachTo(object: { id: number }) { rides.set(7, object); return true; },
        detach() { detaches.push(7); return rides.delete(7); },
        attachment: () => rides.has(7) ? { object: rides.get(7) } : null,
    });
    const unseats = () => state.first.messages.filter((message) => message.event === "hmp-interact:unseat").map((message) => JSON.parse(String(message.payload)).id);
    const base = { id: "boat.seat", resource: "test", label: "Sit", radius: 300 };
    state.service.register({ ...base, entity: { kind: "worldObject", id: 5 }, seat: { position: { x: 0, y: 0, z: 0 } } });
    assert.strictEqual(await state.service.trigger(state.first, "boat.seat"), true);
    state.service.register({ ...base, label: "Take a seat", entity: { kind: "worldObject", id: 5 }, seat: { position: { x: 0, y: 40, z: 0 } } });
    assert.deepStrictEqual(detaches, [], "the same object keeps its rider");
    assert.deepStrictEqual(unseats(), []);

    state.service.register({ ...base, entity: { kind: "worldObject", id: 6 }, seat: { position: { x: 0, y: 0, z: 0 } } });
    assert.deepStrictEqual(detaches, [7], "another object takes the rider off the first");
    assert.deepStrictEqual(unseats(), ["boat.seat"]);
    assert.strictEqual(state.service.detached(state.first, 5), false, "the seat is already free");
    state.advance(1001);
    assert.strictEqual(await state.service.trigger(state.first, "boat.seat"), true);
    assert.strictEqual(rides.get(7)?.id, 6);

    state.service.register({ ...base, position: { x: 0, y: 0, z: 0 }, seat: { position: { x: 0, y: 0, z: 0 } } });
    assert.deepStrictEqual(detaches, [7, 7], "a seat that no longer rides takes the rider off");
    assert.deepStrictEqual(unseats(), ["boat.seat", "boat.seat"]);
});

test("a seat on a world object stays inert, with one warning, on a host before ArcaneMP 1.17", async () => {
    const state = movingSetup();
    state.live.set("worldObject:5", { position: { x: 0, y: 0, z: 0 }, handle: {} });
    state.service.register({ id: "boat.seat", resource: "test", label: "Sit", entity: { kind: "worldObject", id: 5 }, seat: { position: { x: 0, y: 0, z: 0 } } });
    state.service.register({ id: "boat.hail", resource: "test", label: "Hail", entity: { kind: "worldObject", id: 5 }, handler: state.handler });
    assert.deepStrictEqual(state.snapshot(state.first).interactions.map((entry) => entry.id), ["boat.hail"]);
    assert.strictEqual(await state.service.trigger(state.first, "boat.seat"), false);
    state.service.scanEntities();
    assert.deepStrictEqual(state.near(state.first).at(-1)?.near, [{ id: "boat.hail", distance: 0 }]);
    state.advance(201);
    assert.strictEqual(await state.service.trigger(state.first, "boat.hail"), true, "other moving interactions work as before");
    assert.strictEqual(state.warnings.length, 1);
});

test("client rides a world object's seat without an anchor and lets go when the server says so", () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const sent: Array<{ event: string; payload: unknown }> = [];
    const prompts: unknown[][] = [];
    const calls: unknown[][] = [];
    let keyHandler: (() => void) | null = null;
    let clock = 1000;
    const client = createInteractClient({
        events: { on: (event, handler) => handlers.set(event, handler), emitServer: (event, payload) => sent.push({ event, payload }) },
        input: { shortcuts: { register(definition) { keyHandler = () => { if (!definition.when || definition.when()) definition.handler("f", "down"); }; return () => true; } } },
        hud: { showPrompt: (...args) => prompts.push(["at", ...args]), showPromptOn: (...args) => { prompts.push(["on", ...args]); return true; }, hidePrompt() {} },
        localPlayer: {
            getPosition: () => ({ x: 0, y: 0, z: 0 }),
            anchor: (at) => { calls.push(["anchor", at]); return true; },
            releaseAnchor: () => { calls.push(["release"]); return true; },
            playClip: (...args) => { calls.push(["clip", ...args]); return true; },
        },
        game: { areControlsLocked: () => false },
        timers: { setInterval: () => 1 as unknown as ReturnType<typeof setInterval>, clearInterval() {} },
        now: () => clock,
    });
    const stands = () => sent.filter((message) => message.event === "hmp-interact:stand").map((message) => JSON.parse(String(message.payload)).id);
    const press = () => { clock += 300; (keyHandler as unknown as () => void)(); };
    const seat = { id: "boat.seat", label: "Sit", entity: { kind: "worldObject", id: 5 }, promptDistance: 300, promptOffsetZ: 110, priority: 0 };
    client.receiveSnapshot({ revision: 1, interactions: [seat] });
    assert.strictEqual(handlers.get("hmp-interact:seat")?.({ id: "boat.seat", ridden: true }), true);
    assert.deepStrictEqual(calls, [], "the host carries and poses the rider");
    assert.strictEqual(client.status().active, "boat.seat");
    assert.deepStrictEqual(prompts.at(-1), ["on", "worldObject", 5, "F", "Stand up", 110], "the stand-up prompt rides over the object");
    press();
    assert.deepStrictEqual(stands(), ["boat.seat"]);
    assert.strictEqual(client.status().active, "boat.seat", "still seated until the server answers");
    handlers.get("anchorReleased")?.("death", { x: 0, y: 0, z: 0 });
    assert.deepStrictEqual(stands(), ["boat.seat"], "a ride holds no anchor");
    assert.strictEqual(handlers.get("hmp-interact:unseat")?.({ id: "other" }), false);
    assert.strictEqual(handlers.get("hmp-interact:unseat")?.(JSON.stringify({ id: "boat.seat" })), true);
    assert.strictEqual(client.status().active, null, "nothing reported near");
    assert.deepStrictEqual(calls, []);

    handlers.get("hmp-interact:seat")?.({ id: "boat.seat", ridden: true });
    client.receiveSnapshot({ revision: 2, interactions: [] });
    assert.deepStrictEqual(stands(), ["boat.seat", "boat.seat"], "a ride its client no longer lists asks to stand up");
    assert.strictEqual(handlers.get("hmp-interact:unseat")?.({ id: "boat.seat" }), false, "and is already let go");
    client.stop();
});

test("the prompt and the swallowed key follow a key the player rebinds on the Controls page", () => {
    let key = "f";
    let registered: { label?: string; category?: string } | null = null;
    const prompts: unknown[][] = [];
    const holds: Array<[string, boolean]> = [];
    const client = createInteractClient({
        events: { on() {}, emitServer() {} },
        input: { shortcuts: {
            register(definition) { registered = definition; return () => true; },
            get: (id: string, resource?: string) => id === "interact" && resource === "hmp-interact" ? { key } : null,
        } },
        hud: { showPrompt: (...args) => prompts.push(args), hidePrompt() {} },
        localPlayer: { getPosition: () => ({ x: 0, y: 0, z: 0 }) },
        game: { areControlsLocked: () => false, setKeySwallowed: (pressed: string, swallowed: boolean) => { holds.push([pressed, swallowed]); } },
        keyLabel: (pressed: string) => pressed === "semicolon" ? ";" : pressed.toUpperCase(),
        timers: { setInterval: () => 1 as unknown as ReturnType<typeof setInterval>, clearInterval() {} },
    });
    assert.deepStrictEqual({ label: registered!.label, category: registered!.category }, { label: "Interact", category: "Interaction" }, "a labelled row on the Controls page");
    client.receiveSnapshot({ revision: 1, interactions: [{ id: "stall", label: "Stall", position: { x: 0, y: 0, z: 0 }, promptDistance: 100, promptOffsetZ: 50, priority: 0 }] });
    assert.deepStrictEqual(prompts.at(-1), ["F", "Stall", 0, 0, 50]);
    // A rebind raises no event: the next scan reads the key and redraws.
    key = "semicolon";
    client.scan();
    assert.deepStrictEqual(prompts.at(-1), [";", "Stall", 0, 0, 50], "the layout's glyph for the rebound key");
    assert.deepStrictEqual(holds, [["f", true], ["f", false], ["semicolon", true]], "the game gets F back and loses the new key instead");
    client.stop();
});

test("a row the player left on no nameable key shows no key and takes none from the game", () => {
    let bound = true;
    const prompts: unknown[][] = [];
    const holds: Array<[string, boolean]> = [];
    const sent: string[] = [];
    let handler: (() => unknown) | null = null;
    let when: (() => boolean) | undefined;
    const client = createInteractClient({
        events: { on() {}, emitServer: (name: string) => { sent.push(name); } },
        input: { shortcuts: {
            register(definition) { handler = () => definition.handler("f", "down"); when = definition.when; return () => true; },
            get: () => ({ key: "f", bound }),
        } },
        hud: { showPrompt: (...args) => prompts.push(args), hidePrompt() {} },
        localPlayer: { getPosition: () => ({ x: 0, y: 0, z: 0 }) },
        game: { areControlsLocked: () => false, setKeySwallowed: (pressed: string, swallowed: boolean) => { holds.push([pressed, swallowed]); } },
        keyLabel: (pressed: string) => pressed.toUpperCase(),
        timers: { setInterval: () => 1 as unknown as ReturnType<typeof setInterval>, clearInterval() {} },
    });
    client.receiveSnapshot({ revision: 1, interactions: [{ id: "stall", label: "Stall", position: { x: 0, y: 0, z: 0 }, promptDistance: 100, promptOffsetZ: 50, priority: 0 }] });
    assert.deepStrictEqual([prompts.at(-1)?.[0], holds], ["F", [["f", true]]]);
    bound = false;
    client.scan();
    assert.deepStrictEqual(prompts.at(-1), ["?", "Stall", 0, 0, 50], "the prompt stays, without a key");
    assert.deepStrictEqual(holds, [["f", true], ["f", false]], "the game gets F back");
    // A key only the Controls page knows still fires the row.
    assert.strictEqual(when?.(), true);
    handler!();
    assert.deepStrictEqual(sent.filter((name) => name === "hmp-interact:trigger").length, 1);
    client.stop();
});

test("F is taken from the game only while one of these prompts offers it, and given back otherwise", () => {
    const make = (game: { areControlsLocked(): boolean; setKeySwallowed?(key: string, swallowed: boolean): void }, key = "f") => {
        let position = { x: 0, y: 0, z: 0 };
        const client = createInteractClient({
            events: { on() {}, emitServer() {} },
            input: { shortcuts: { register: () => () => true, get: (id: string, resource?: string) => id === "interact" && resource === "hmp-interact" ? { key } : null } },
            hud: { showPrompt() {}, hidePrompt() {} },
            localPlayer: { getPosition: () => position },
            game,
            timers: { setInterval: () => 1 as unknown as ReturnType<typeof setInterval>, clearInterval() {} },
        });
        return { client, move(x: number) { position = { x, y: 0, z: 0 }; client.scan(); } };
    };
    const zones = [{ id: "stall", label: "Stall", position: { x: 0, y: 0, z: 0 }, promptDistance: 100, promptOffsetZ: 50, priority: 0 }];
    const holds: Array<[string, boolean]> = [];
    const game = { areControlsLocked: () => false, setKeySwallowed: (key: string, swallowed: boolean) => { holds.push([key, swallowed]); } };
    const near = make(game);
    near.client.receiveSnapshot({ revision: 1, interactions: zones });
    assert.deepStrictEqual(holds, [["f", true]], "a prompt is offered: the game does not see F");
    near.client.scan();
    assert.strictEqual(holds.length, 1, "held once, not on every scan");
    near.move(1000);
    assert.deepStrictEqual(holds.at(-1), ["f", false], "nothing offered: the game's own F, its seats included, works again");
    near.move(0);
    near.client.receiveSnapshot({ revision: 2, swallowKey: false, interactions: zones });
    assert.deepStrictEqual(holds.at(-1), ["f", false], "the server turned it off");
    near.client.receiveSnapshot({ revision: 3, interactions: zones });
    assert.deepStrictEqual(holds.at(-1), ["f", true]);
    near.client.stop();
    assert.deepStrictEqual(holds.at(-1), ["f", false], "stopping gives the key back");

    holds.length = 0;
    const rebound = make(game, "e");
    rebound.client.receiveSnapshot({ revision: 1, interactions: zones });
    assert.deepStrictEqual(holds, [["e", true]], "the key the shortcut sits on now");
    rebound.client.setEnabled(false);
    assert.deepStrictEqual(holds.at(-1), ["e", false]);
    rebound.client.stop();

    const older = make({ areControlsLocked: () => false });
    assert.doesNotThrow(() => older.client.receiveSnapshot({ revision: 1, interactions: zones }), "a 1.15 host has no setKeySwallowed");
    assert.strictEqual(older.client.status().active, "stall");
    older.client.stop();
});

test("the server tells clients when it keeps F with the game", () => {
    const player: TestPlayer = { id: 1, position: { x: 0, y: 0, z: 0 }, messages: [], emit(event, payload) { this.messages.push({ event, payload }); } };
    const service = (swallowKey?: boolean) => createInteractService<TestPlayer>({
        core: { characters: { active: () => null }, groups: { has: async () => true } } as never,
        inventory: { inventory: { has: async () => true } } as never,
        ui: { notify: () => true, context: async () => null, progress: async () => true } as never,
        players: () => [player],
        events: { emit() {} },
        swallowKey,
        logger: { info() {}, warn() {}, error() {} },
    });
    service().sync(player);
    assert.strictEqual("swallowKey" in JSON.parse(String(player.messages.at(-1)?.payload)), false);
    service(false).sync(player);
    assert.strictEqual(JSON.parse(String(player.messages.at(-1)?.payload)).swallowKey, false);
});

test("configured messages replace the English ones text by text", () => {
    assert.deepStrictEqual(normalizeMessages(undefined), DEFAULT_MESSAGES);
    assert.deepStrictEqual(
        normalizeMessages({ seatTaken: "  Hier sitzt\nschon jemand. ", inUse: "  ", failed: 5, unknown: "x" }),
        { ...DEFAULT_MESSAGES, seatTaken: "Hier sitzt schon jemand." },
    );
    assert.strictEqual(normalizeMessages({ failed: "x".repeat(500) }).failed.length, 160);
    assert.strictEqual(fillMessage("{item}: {amount} {other}", { amount: 2, item: "$& wand" }), "$& wand: 2 {other}");
});

test("players get the configured messages, and the stand-up text travels only when it is changed", async () => {
    const make = (messages?: Record<string, string>) => {
        const notices: string[] = [];
        const player: TestPlayer = { id: 1, position: { x: 0, y: 0, z: 0 }, messages: [], emit(event, payload) { this.messages.push({ event, payload }); } };
        let clock = 1000;
        const service = createInteractService<TestPlayer>({
            core: { characters: { active: () => null }, groups: { has: async () => false } } as never,
            inventory: { inventory: { has: async () => false } } as never,
            ui: { notify: (_player: TestPlayer, value: { description: string }) => { notices.push(value.description); return true; } } as never,
            players: () => [player],
            events: { emit() {} },
            messages,
            logger: { info() {}, warn() {}, error() {} },
            now: () => clock,
        });
        const use = async (definition: Partial<HmpInteractionDefinition<TestPlayer>>, times = 1) => {
            service.register({ id: "zone", resource: "test", label: "Zone", position: { x: 0, y: 0, z: 0 }, handler() {}, ...definition });
            for (let index = 0; index < times; index++) {
                clock += 1000;
                await service.trigger(player, "zone");
            }
            return notices.at(-1);
        };
        service.sync(player);
        return { use, snapshot: JSON.parse(String(player.messages.at(-1)?.payload)) };
    };
    const english = make();
    assert.strictEqual("standUp" in english.snapshot, false);
    assert.strictEqual(await english.use({ requirements: { items: [{ name: "wand", amount: 2 }] } }), "You need 2 wand.");
    assert.strictEqual(await english.use({ cooldownMs: 5000 }, 2), "Try again in 4s.");

    const german = make({
        standUp: "Aufstehen", cooldown: "Noch {seconds} Sekunden.", characterRequired: "Charakter fehlt.", groupRequired: "Kein Zugang.",
        itemRequired: "{item} fehlt ({amount}).", unavailable: "Nicht möglich.", failed: "Fehlgeschlagen.",
    });
    assert.strictEqual(german.snapshot.standUp, "Aufstehen");
    assert.strictEqual(await german.use({ requirements: { character: true } }), "Charakter fehlt.");
    assert.strictEqual(await german.use({ requirements: { groups: [{ key: "staff" }] } }), "Kein Zugang.");
    assert.strictEqual(await german.use({ requirements: { items: [{ name: "wand", amount: 2 }] } }), "wand fehlt (2).");
    assert.strictEqual(await german.use({ requirements: { allow: () => false } }), "Nicht möglich.");
    assert.strictEqual(await german.use({ requirements: { allow: () => "Own reason" } }), "Own reason");
    assert.strictEqual(await german.use({ handler() { throw new Error("broken"); } }), "Fehlgeschlagen.");
    assert.strictEqual(await german.use({ cooldownMs: 5000 }, 2), "Noch 4 Sekunden.");
});

test("passes a registered prompt font from the definition to the host's prompt", () => {
    const definition = normalizeInteraction({ id: "dice", resource: "rp", label: "\u0431\u0440\u043e\u0441\u0438\u0442\u044c", position: { x: 0, y: 0, z: 0 }, radius: 200, font: "Cyrillic", handler() {} });
    assert.strictEqual(publicZone(definition).font, "Cyrillic");
    assert.ok(!("font" in publicZone(normalizeInteraction({ id: "plain", resource: "rp", label: "Read", position: { x: 0, y: 0, z: 0 }, handler() {} }))), "no font, no key");
    const prompts: unknown[][] = [];
    const client = createInteractClient({
        events: { on() {}, emitServer() {} },
        input: { shortcuts: { register() { return () => true; } } },
        hud: { showPrompt: (...args) => prompts.push(args), hidePrompt() {} },
        localPlayer: { getPosition: () => ({ x: 0, y: 0, z: 0 }) },
        game: { areControlsLocked: () => false },
        timers: { setInterval: () => 99 as unknown as ReturnType<typeof setInterval>, clearInterval() {} },
    });
    client.receiveSnapshot({ revision: 1, interactions: [publicZone(definition)] });
    client.scan();
    assert.deepStrictEqual(prompts.at(-1), ["F", definition.label, 0, 0, 100, "Cyrillic"]);
    client.stop();
});

function nextTurn(): Promise<void> {
    return new Promise((resolve) => setImmediate(resolve));
}

test("publishes only the final static zones with one location read per player", async () => {
    const { service, first, second } = setup();
    let reads = 0;
    const location = first.location!.bind(first);
    first.location = () => { reads++; return location(); };
    const zone = { resource: "test", label: "Shop", position: { x: 0, y: 0, z: 0 }, handler() {} };
    const remove = service.register({ ...zone, id: "removed" });
    service.register({ ...zone, id: "one" });
    service.register({ ...zone, id: "two" });
    remove();
    assert.equal(service.list().length, 2);
    assert.equal(first.messages.length, 0);
    service.sync(second);
    assert.equal(second.messages.length, 1, "an explicit sync stays immediate");
    await nextTurn();
    assert.equal(first.messages.length, 1);
    assert.equal(reads, 1);
    const snapshot = JSON.parse(String(first.messages[0].payload));
    assert.deepEqual(snapshot.interactions.map((entry: { id: string }) => entry.id), ["one", "two"]);
    assert.equal(snapshot.revision, 4);
    service.unregisterResource("test");
    await nextTurn();
    assert.equal(first.messages.length, 2);
    assert.deepEqual(JSON.parse(String(first.messages[1].payload)).interactions, []);
    service.register({ ...zone, id: "late" });
    service.stop();
    await nextTurn();
    assert.equal(first.messages.length, 2, "stopping cancels queued sends");
});

test("a seat flushes pending zones before a replacement can hide its removal", async () => {
    const { service, first } = setup();
    const zone = { resource: "test", label: "Bench", position: { x: 0, y: 0, z: 0 }, handler() {} };
    service.register({ ...zone, id: "counter" });
    const remove = service.register({ ...zone, id: "bench", seat: { position: zone.position } });
    assert.equal(first.messages.length, 1);
    remove();
    assert.equal(first.messages.length, 2);
    await nextTurn();
    assert.equal(first.messages.length, 2);
});

test("sends a snapshot again only when it would show the client something else", async () => {
    const { service, first, second } = setup();
    let region = "Hogsmeade";
    let refuses = false;
    first.location = () => ({ areaId: "Overland", regionId: region }) as never;
    second.location = () => ({ areaId: "Hogwarts", regionId: "Library" }) as never;
    const emit = first.emit.bind(first);
    first.emit = (event: string, payload?: unknown) => { if (refuses) throw new Error("not connected"); return emit(event, payload); };
    const zone = { resource: "test", position: { x: 0, y: 0, z: 0 }, handler() {} };
    const shop = { ...zone, id: "shop", label: "Shop", areaId: "Overland" };
    const ids = () => JSON.parse(String(first.messages.at(-1)?.payload)).interactions.map((entry: { id: string }) => entry.id);
    service.register(shop);
    service.register({ ...zone, id: "stall", label: "Stall", areaId: "Overland", regionId: "Hogsmeade" });
    await nextTurn();
    assert.deepEqual([first.messages.length, second.messages.length], [1, 1]);

    // A counter registered again with a new handler looks the same to every client.
    service.register({ ...shop, handler() {} });
    await nextTurn();
    assert.deepEqual([first.messages.length, second.messages.length], [1, 1]);
    // A changed one goes only to the players it is shown to.
    service.register({ ...shop, label: "Closed" });
    await nextTurn();
    assert.deepEqual([first.messages.length, second.messages.length], [2, 1]);

    // A location change sends what the new place adds or drops, and nothing when that is nothing.
    service.relocated(first);
    assert.equal(first.messages.length, 2);
    region = "Forest";
    service.relocated(first);
    assert.deepEqual([first.messages.length, ids()], [3, ["shop"]]);
    region = "Lake";
    service.relocated(first);
    assert.equal(first.messages.length, 3);
    region = "Hogsmeade";
    service.relocated(first);
    assert.deepEqual([first.messages.length, ids()], [4, ["shop", "stall"]]);

    // An asked-for snapshot always goes, as a restarted client holds none.
    service.sync(first);
    service.sync(first);
    assert.equal(first.messages.length, 6);
    // One that could not be sent is not taken as shown, and a new connection starts with nothing.
    refuses = true;
    service.register({ ...shop, label: "Open" });
    await nextTurn();
    refuses = false;
    service.relocated(first);
    assert.equal(first.messages.length, 7);
    service.disconnect(first);
    service.relocated(first);
    assert.equal(first.messages.length, 8);
});
