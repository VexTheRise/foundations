import assert = require("node:assert");
import { test } from "node:test";
import charactersModule = require("../server/characters");
import transmogsModule = require("../server/transmogs");
import type { HmpCoreCharacter, HmpCoreSession } from "../../hmp-core/types";
import type { CharacterConfig, Core, Player } from "../server/internal";
import type { HmpCharacterSwitchRequest } from "../types";

const { createCharacterFlow } = charactersModule;
const { TRANSMOG_IDS } = transmogsModule;

test("mirrors the Framework's 151 unique human transmog ids", () => {
    assert.strictEqual(TRANSMOG_IDS.length, 151);
    assert.strictEqual(new Set(TRANSMOG_IDS).size, TRANSMOG_IDS.length);
    assert.ok(TRANSMOG_IDS.includes("EleazarFig"));
    assert.ok(TRANSMOG_IDS.includes("MirabelGarlick"));
    assert.ok(TRANSMOG_IDS.includes("GerboldOllivander"));
});

function hasCode(error: unknown, code: string): boolean {
    return error instanceof Error && "code" in error && error.code === code;
}

interface TestPlayer extends Player {
    look: HogwartsMpLook;
    transmog: string;
    appliedLook?: HogwartsMpLook | string;
    appliedTransmog?: string;
    lookError?: HogwartsMpAppearanceOperationError;
    applyOrder: string[];
}

interface TestConfig extends Partial<CharacterConfig> { onSwitch?: (request: HmpCharacterSwitchRequest) => unknown }
interface RecordedEvent { name: string; payload: unknown }
interface ClientEvent { name: string; payload: Record<string, unknown> }

function makeCharacter(id: number, slot: number, name: string): HmpCoreCharacter {
    return { id, accountId: 10, slot, name, status: "active", createdAt: "now", updatedAt: "now", deletedAt: null };
}

function makeLook(tag: string): HogwartsMpLook {
    return {
        format: "hogwartsmp-look",
        version: 2,
        gender: "female",
        presets: { hairStyle: tag },
        gear: [],
    };
}

// What a HogwartsMP 1.11 host publishes: format 6, its live pronoun and a picked hair colour.
function makeCurrentLook(tag: string, pronoun: "witch" | "wizard", hairColour: string): HogwartsMpLook {
    return { ...makeLook(tag), version: 6, presets: { hairStyle: tag, hairColour }, pronoun };
}

function setup(config: TestConfig = {}) {
    let nextCharacter = 1;
    const emitted: RecordedEvent[] = [];
    const clientEvents: ClientEvent[] = [];
    const warnings: string[] = [];
    const characters: HmpCoreCharacter[] = [];
    const active = new Map<number, HmpCoreCharacter>();
    const metadata = new Map<string, unknown>();
    const player: TestPlayer = {
        id: 7,
        nickname: "Poppy Sweeting",
        position: { x: 0, y: 0, z: 0 },
        look: makeLook("before"),
        appearanceRevision: 2,
        transmog: "",
        applyOrder: [],
        emit(name: string, payload?: unknown) { clientEvents.push({ name, payload: JSON.parse(typeof payload === "string" ? payload : "{}") as Record<string, unknown> }); },
        teleport: () => 0,
        getLook() { return this.look; },
        setLook(value: HogwartsMpLook | string, callback?: HogwartsMpAppearanceCallback) {
            this.applyOrder.push("look");
            this.appliedLook = value;
            if (this.lookError) callback?.(this.lookError, null);
            else callback?.(null, { revision: 2 });
            return callback ? 21 : 0;
        },
        getTransmog() { return this.transmog; },
        setTransmog(value: string) { this.applyOrder.push("transmog"); this.transmog = value; this.appliedTransmog = value; },
    };
    const session: HmpCoreSession<TestPlayer> = {
        player,
        playerId: player.id,
        account: { id: 10, displayName: "Poppy", createdAt: "now", lastSeenAt: "now" },
        principal: { provider: "test", subject: "poppy", trust: "verified" },
        character: null,
        sessionId: "initial",
        connectedAt: "now",
    };
    const core = {
        sessions: { get: (candidate: TestPlayer | number) => Number(typeof candidate === "number" ? candidate : candidate?.id) === player.id ? session : null },
        characters: {
            list: async () => characters.filter((character) => character.status === "active"),
            create: async (_player: TestPlayer, input: { name: string }) => {
                const used = new Set(characters.filter((entry) => entry.status === "active").map((entry) => entry.slot));
                const slot = [1, 2, 3].find((value) => !used.has(value));
                if (slot === undefined) throw new Error("no test character slot");
                const character = makeCharacter(nextCharacter++, slot, input.name);
                characters.push(character);
                return character;
            },
            async select(_player: TestPlayer, id: number) {
                const character = characters.find((entry) => entry.id === Number(id));
                if (!character) throw new Error("test character not found");
                active.set(player.id, character);
                session.character = character;
                await events.emit("hmp:character:selected", { session, character });
                return character;
            },
            active: () => active.get(player.id) || null,
            async delete(_player: TestPlayer, id: number) {
                const character = characters.find((entry) => entry.id === Number(id) && entry.status === "active");
                if (!character) return false;
                character.status = "deleted";
                return true;
            },
            limit: () => 3,
        },
        metadata: {
            getAccount: async (id: number, key: string) => metadata.get(`account:${id}:${key}`),
            setAccount: async (id: number, key: string, value: unknown) => { metadata.set(`account:${id}:${key}`, value); return value; },
            deleteAccount: async (id: number, key: string) => metadata.delete(`account:${id}:${key}`),
            getCharacter: async (id: number, key: string) => metadata.get(`character:${id}:${key}`),
            setCharacter: async (id: number, key: string, value: unknown) => { metadata.set(`character:${id}:${key}`, value); return value; },
            deleteCharacter: async (id: number, key: string) => metadata.delete(`character:${id}:${key}`),
        },
    } as unknown as Core;
    const events = {
        async emit(name: string, payload: unknown) {
            emitted.push({ name, payload });
            // As on the host, another resource's listener gets a copy: what it changes is lost, but functions still call back.
            if (name === "hmp:character:may-switch") await config.onSwitch?.({ ...payload as HmpCharacterSwitchRequest });
        },
    };
    const flow = createCharacterFlow({
        core,
        events,
        logger: { warn: (message) => { warnings.push(String(message)); return true; }, error: () => true },
        config: {
            autoOpenOnJoin: true,
            allowDelete: true,
            allowCloseWithActiveCharacter: true,
            appearanceTimeoutMs: 500,
            ...config,
        },
        isTransmogAllowed: (characterId) => characterId === "EleazarFig" || characterId === "MirabelGarlick",
    });
    return { flow, core, player, session, characters, metadata, emitted, clientEvents, warnings };
}

test("opens only after account, client and world readiness", async () => {
    const { flow, session, player, clientEvents } = setup();
    assert.strictEqual(await flow.onSessionReady(session), false);
    assert.strictEqual(await flow.onLoadingFinished(player), false);
    assert.strictEqual(await flow.onWorldReady(player), true);
    const opened = clientEvents.find((event) => event.name === "hmp-characters:open");
    assert.strictEqual(opened?.payload.mode, "create");
    assert.strictEqual(opened?.payload.canClose, false);
    assert.strictEqual(opened?.payload.limit, 3);
});

for (const failure of ["throw", "reject"]) {
    function unavailable(): Promise<never> {
        const error = new Error("last played unavailable");
        if (failure === "throw") throw error;
        return Promise.reject(error);
    }

    test(`opens the join screen without the last played badge on a read ${failure}`, async () => {
        const { flow, core, player, metadata, clientEvents, warnings } = setup();
        const character = await core.characters.create(player, { name: "Poppy" });
        metadata.set("account:10:hmp-characters:last", character.id);
        const get = core.metadata.getAccount;
        core.metadata.getAccount = unavailable;
        await flow.onWorldReady(player);
        assert.strictEqual(await flow.onLoadingFinished(player), true);
        const opened = clientEvents.find(event => event.name === "hmp-characters:open");
        assert.strictEqual(opened?.payload.lastCharacterId, null);
        assert.strictEqual(opened?.payload.mode, "join");
        assert.match(warnings.join(" "), /last played unavailable/);
        core.metadata.getAccount = get;
        assert.strictEqual((await flow.open(player)).lastCharacterId, character.id);
    });

    test(`closes the selector after a successful selection despite a last played write ${failure}`, async () => {
        const { flow, core, player, session, emitted, metadata, clientEvents, warnings } = setup();
        const character = await core.characters.create(player, { name: "Poppy" });
        const set = core.metadata.setAccount;
        let closedBeforeWrite = false;
        core.metadata.setAccount = () => {
            closedBeforeWrite = clientEvents.some(event => event.name === "hmp-characters:close");
            return unavailable();
        };
        assert.strictEqual(await flow.select(player, character.id), character);
        assert.ok(closedBeforeWrite, "the badge must not hold the player's controls");
        assert.strictEqual(session.character, character);
        assert.deepStrictEqual(emitted.map(event => event.name), ["hmp:character:selected"]);
        assert.deepStrictEqual(clientEvents.map(event => event.name), ["hmp-characters:close"]);
        assert.match(warnings.join(" "), /last played unavailable/);
        core.metadata.setAccount = set;
        await flow.select(player, character.id);
        assert.strictEqual(metadata.get("account:10:hmp-characters:last"), character.id);
    });

    test(`refreshes the character list after deletion despite a last played cleanup ${failure}`, async () => {
        const { flow, core, player, metadata, warnings } = setup();
        const first = await core.characters.create(player, { name: "Poppy" });
        const next = await core.characters.create(player, { name: "Amit" });
        metadata.set("account:10:hmp-characters:last", first.id);
        const clear = core.metadata.deleteAccount;
        core.metadata.deleteAccount = unavailable;
        const model = await flow.remove(player, first.id);
        assert.deepStrictEqual(model.characters.map(character => character.id), [next.id]);
        assert.strictEqual(model.lastCharacterId, null);
        assert.match(warnings.join(" "), /last played unavailable/);
        core.metadata.deleteAccount = clear;
        metadata.set("account:10:hmp-characters:last", next.id);
        assert.strictEqual((await flow.remove(player, next.id)).mode, "create");
        assert.strictEqual(metadata.has("account:10:hmp-characters:last"), false);
    });
}

test("a refused last played write does not reopen the creator after saving the new character", async () => {
    const { flow, core, player, clientEvents, characters } = setup();
    core.metadata.setAccount = () => Promise.reject(new Error("marker write failed"));
    await flow.beginCreate(player);
    await flow.confirmCreate(player, { first: "Poppy" });
    const saved = await flow.onAppearanceChanged(player, makeLook("final"), 3);
    assert.strictEqual(saved, characters[0]);
    assert.deepStrictEqual(clientEvents.map(event => event.name), [
        "hmp-characters:create", "hmp-characters:close", "hmp-characters:saved",
    ]);
});

test("reconnecting on the same character does not deliver an old creator confirmation", async () => {
    const { flow, core, player, session, clientEvents } = setup();
    core.metadata.setAccount = async () => {
        flow.disconnect(player);
        clientEvents.length = 0;
        core.sessions.get = () => ({ ...session, sessionId: "reconnected" });
        throw new Error("connection closed");
    };
    await flow.beginCreate(player);
    await flow.confirmCreate(player, { first: "Poppy" });
    await flow.onAppearanceChanged(player, makeLook("final"), 3);
    assert.deepStrictEqual(clientEvents, []);
});

test("a delayed badge read cannot reopen the selector after a character loads", async () => {
    const { flow, core, player, clientEvents } = setup();
    const character = await core.characters.create(player, { name: "Poppy" });
    core.metadata.getAccount = async () => {
        await flow.select(player, character.id);
        throw new Error("read timed out");
    };
    await flow.open(player, { mode: "join" });
    assert.deepStrictEqual(clientEvents.map(event => event.name), ["hmp-characters:close"]);
});

test("a late last played failure cannot open or close the next session's selector", async () => {
    const { flow, core, player, session, clientEvents } = setup();
    const character = await core.characters.create(player, { name: "Poppy" });
    let current: typeof session | null = session;
    core.sessions.get = (target) => {
        if (!current && typeof target !== "number") throw new Error("Invalid player handle");
        return current;
    };
    core.metadata.getAccount = async () => {
        flow.disconnect(player);
        current = null;
        throw new Error("session ended during read");
    };
    await flow.open(player);
    current = session;
    core.metadata.setAccount = async () => {
        flow.disconnect(player);
        clientEvents.length = 0;
        current = { ...session, sessionId: "reconnected" };
        throw new Error("session ended during write");
    };
    assert.deepStrictEqual(clientEvents, []);
    await flow.select(player, character.id);
    assert.deepStrictEqual(clientEvents, []);
});

test("a failed character load still rejects and leaves the selector open", async () => {
    const { flow, core, player, clientEvents, metadata } = setup();
    const character = await core.characters.create(player, { name: "Poppy" });
    core.characters.select = () => { throw new Error("load failed"); };
    await assert.rejects(flow.select(player, character.id), /load failed/);
    assert.deepStrictEqual(clientEvents, []);
    assert.strictEqual(metadata.size, 0);
});

test("a late badge cleanup cannot reopen the selector after reconnect", async () => {
    const { flow, core, player, session, metadata, clientEvents } = setup();
    const character = await core.characters.create(player, { name: "Poppy" });
    metadata.set("account:10:hmp-characters:last", character.id);
    core.metadata.deleteAccount = async () => {
        flow.disconnect(player);
        core.sessions.get = () => ({ ...session, sessionId: "reconnected" });
        throw new Error("connection closed");
    };
    await flow.remove(player, character.id);
    assert.deepStrictEqual(clientEvents, []);
});

test("streams saved looks separately after the lightweight card model", async () => {
    const { flow, core, player, metadata, clientEvents } = setup();
    const first = await core.characters.create(player, { name: "Poppy Sweeting" });
    const second = await core.characters.create(player, { name: "Garreth Weasley" });
    const savedLook = makeLook("saved-look");
    metadata.set(`character:${first.id}:look`, savedLook);
    metadata.set(`character:${first.id}:transmog`, "ProfessorGarlick");
    metadata.set(`character:${second.id}:look`, makeLook("x".repeat(60_001)));

    await flow.open(player, { mode: "wardrobe", autoCreate: false });

    const opened = clientEvents.find((event) => event.name === "hmp-characters:open");
    assert.deepStrictEqual(opened?.payload.characters, [
        { id: first.id, slot: first.slot, name: first.name },
        { id: second.id, slot: second.slot, name: second.name },
    ]);
    const looks = clientEvents.filter((event) => event.name === "hmp-characters:look").map((event) => event.payload);
    assert.deepStrictEqual(looks, [
        { characterId: first.id, look: savedLook, transmog: "ProfessorGarlick" },
        { characterId: second.id, look: null, transmog: "" },
    ]);
});

test("migrates JSON looks stored under the transitional appearance key", async () => {
    const { flow, core, player, metadata, clientEvents } = setup();
    const character = await core.characters.create(player, { name: "Amit Thakkar" });
    const savedLook = makeLook("transitional-look");
    metadata.set(`character:${character.id}:appearance`, JSON.stringify(savedLook));

    await flow.open(player, { mode: "wardrobe", autoCreate: false });

    const published = clientEvents.find((event) => event.name === "hmp-characters:look");
    assert.deepStrictEqual(published?.payload, { characterId: character.id, look: savedLook, transmog: "" });
    assert.deepStrictEqual(metadata.get(`character:${character.id}:look`), savedLook);
    assert.strictEqual(metadata.has(`character:${character.id}:appearance`), false);
});

test("creates a character with the post-creator appearance and selects it", async () => {
    const { flow, player, characters, metadata, emitted, clientEvents } = setup();
    await flow.beginCreate(player);
    assert.strictEqual(flow.pending(player), true);
    assert.ok(clientEvents.some((event) => event.name === "hmp-characters:create"));

    player.look = makeLook("intermediate");
    assert.strictEqual(await flow.confirmCreate(player, { first: " Poppy ", last: " Sweeting<script> " }), true);
    assert.strictEqual(await flow.onAppearanceChanged(player, makeLook("intermediate"), 2), null);
    assert.strictEqual(characters.length, 0);

    const after = makeLook("after");
    const character = await flow.onAppearanceChanged(player, after, 3);
    assert.ok(character);
    assert.strictEqual(character.name, "Poppy Sweetingscript");
    assert.strictEqual(characters.length, 1);
    assert.deepStrictEqual(metadata.get(`character:${character.id}:look`), after);
    assert.strictEqual(metadata.get("account:10:hmp-characters:last"), character.id);
    assert.ok(clientEvents.some((event) => event.name === "hmp-characters:close"));
    assert.ok(clientEvents.some((event) => event.name === "hmp-characters:saved"));
    assert.ok(emitted.some((event) => event.name === "hmp:character:selected"));
});

test("saves the creator's Witch/Wizard pick and a picked hair colour with the new look", async () => {
    const { flow, player, session, metadata, clientEvents } = setup();
    await flow.beginCreate(player);
    await flow.confirmCreate(player, { first: "Natsai", last: "Onai", pronoun: "witch" });
    // The commit publishes the pronoun the game had; the pick replaces it in the saved look.
    const character = await flow.onAppearanceChanged(player, makeCurrentLook("after", "wizard", "#4a3020"), 3);
    assert.ok(character);
    const saved = makeCurrentLook("after", "witch", "#4a3020");
    assert.deepStrictEqual(metadata.get(`character:${character.id}:look`), saved);

    assert.strictEqual(await flow.applyAppearance({ session, character }), true);
    assert.deepStrictEqual(player.appliedLook, saved);
    await flow.open(player, { mode: "wardrobe", autoCreate: false });
    const streamed = clientEvents.find((event) => event.name === "hmp-characters:look");
    assert.deepStrictEqual(streamed?.payload, { characterId: character.id, look: saved, transmog: "" });
});

test("keeps the published pronoun when the creator sent none or an unknown one", async () => {
    for (const pronoun of [undefined, "dragon", "Witch"]) {
        const { flow, player, metadata } = setup();
        await flow.beginCreate(player);
        await flow.confirmCreate(player, { first: "Natsai", last: "Onai", pronoun });
        const published = makeCurrentLook("after", "wizard", "#1c1410");
        const character = await flow.onAppearanceChanged(player, published, 3);
        assert.ok(character);
        assert.deepStrictEqual(metadata.get(`character:${character.id}:look`), published);
    }
});

test("saves an older host's look without a pronoun", async () => {
    const { flow, player, metadata } = setup();
    await flow.beginCreate(player);
    await flow.confirmCreate(player, { first: "Natsai", last: "Onai", pronoun: "witch" });
    const published: HogwartsMpLook = { ...makeLook("after"), version: 4 };
    const character = await flow.onAppearanceChanged(player, published, 3);
    assert.ok(character);
    const saved = metadata.get(`character:${character.id}:look`) as HogwartsMpLook;
    assert.deepStrictEqual(saved, published);
    assert.strictEqual("pronoun" in saved, false);
});

// What an ArcaneMP 1.12 host publishes: the same look under the renamed format id.
test("saves and re-applies an ArcaneMP host's look", async () => {
    const { flow, player, session, metadata } = setup();
    await flow.beginCreate(player);
    await flow.confirmCreate(player, { first: "Natsai", last: "Onai", pronoun: "witch" });
    const published: HogwartsMpLook = { ...makeCurrentLook("after", "witch", "#4a3020"), format: "arcanemp-look" };
    const character = await flow.onAppearanceChanged(player, published, 3);
    assert.ok(character);
    assert.deepStrictEqual(metadata.get(`character:${character.id}:look`), published);
    assert.strictEqual(await flow.applyAppearance({ session, character }), true);
    assert.deepStrictEqual(player.appliedLook, published);
});

test("loads each character's own pronoun and hair colour across switches", async () => {
    const { flow, core, player, session, metadata } = setup();
    const witch = await core.characters.create(player, { name: "Poppy Sweeting" });
    const wizard = await core.characters.create(player, { name: "Amit Thakkar" });
    const older = await core.characters.create(player, { name: "Garreth Weasley" });
    metadata.set(`character:${witch.id}:look`, makeCurrentLook("poppy", "witch", "#b03a2e"));
    metadata.set(`character:${wizard.id}:look`, makeCurrentLook("amit", "wizard", "#d9c27a"));
    // Saved before the pronoun existed: the host has it follow the body.
    metadata.set(`character:${older.id}:look`, makeLook("garreth"));
    for (const character of [witch, wizard, older, witch]) {
        await flow.applyAppearance({ session, character });
        assert.deepStrictEqual(player.appliedLook, metadata.get(`character:${character.id}:look`));
    }
    assert.strictEqual((player.appliedLook as HogwartsMpLook).pronoun, "witch");
    assert.strictEqual((player.appliedLook as HogwartsMpLook).presets.hairColour, "#b03a2e");
});

test("applies stored appearance during the loading lifecycle", async () => {
    const { flow, player, session, metadata } = setup();
    const character = makeCharacter(3, 1, "Natsai Onai");
    const savedLook = makeLook("saved-look");
    metadata.set("character:3:look", savedLook);
    metadata.set("character:3:transmog", "EleazarFig");
    assert.strictEqual(await flow.applyAppearance({ session, character }), true);
    assert.deepStrictEqual(player.appliedLook, savedLook);
    assert.strictEqual(player.appliedTransmog, "EleazarFig");
    assert.deepStrictEqual(player.applyOrder, ["look", "transmog"]);
});

test("does not restore transmog when native appearance reload fails", async () => {
    const { flow, player, session, metadata } = setup();
    const character = makeCharacter(4, 1, "Sebastian Sallow");
    metadata.set("character:4:look", makeLook("saved-look"));
    metadata.set("character:4:transmog", "EleazarFig");
    player.lookError = { code: "APPEARANCE_APPLY_FAILED", message: "reload failed" };
    await assert.rejects(() => flow.applyAppearance({ session, character }), (error: unknown) => hasCode(error, "APPEARANCE_APPLY_FAILED"));
    assert.deepStrictEqual(player.applyOrder, ["look"]);
    assert.strictEqual(player.appliedTransmog, undefined);
});

test("validates, applies, persists, and clears transmog for an active character", async () => {
    const { flow, core, player, metadata } = setup();
    const character = await core.characters.create(player, { name: "Poppy Sweeting" });
    await core.characters.select(player, character.id);

    assert.deepStrictEqual(flow.listTransmogs(), ["EleazarFig", "MirabelGarlick"]);
    assert.strictEqual(await flow.getTransmog(player), "");
    assert.strictEqual(await flow.setTransmog(player, "EleazarFig"), true);
    assert.strictEqual(player.appliedTransmog, "EleazarFig");
    assert.strictEqual(metadata.get(`character:${character.id}:transmog`), "EleazarFig");
    assert.strictEqual(await flow.getTransmog(player), "EleazarFig");
    assert.strictEqual(await flow.setTransmog(player, "EleazarFig"), false);
    await assert.rejects(() => flow.setTransmog(player, "NotACharacter"), /Unknown or disallowed transmog character/);

    assert.strictEqual(await flow.clearTransmog(player), true);
    assert.strictEqual(player.appliedTransmog, "");
    assert.strictEqual(metadata.has(`character:${character.id}:transmog`), false);
    assert.strictEqual(await flow.getTransmog(player), "");
});

test("honors switch objections and protects the active character from deletion", async () => {
    const { flow, core, player, characters } = setup({ onSwitch: (request) => request.deny("Finish your current activity first.") });
    const first = await core.characters.create(player, { name: "First" });
    const second = await core.characters.create(player, { name: "Second" });
    await core.characters.select(player, first.id);
    await assert.rejects(() => flow.select(player, second.id), /Finish your current activity/);
    await assert.rejects(() => flow.remove(player, first.id), /Switch characters/);
    assert.strictEqual(await flow.remove(player, second.id).then(() => true), true);
    assert.strictEqual(characters.find((entry) => entry.id === second.id)?.status, "deleted");
});

test("hears a switch objection that comes after an await, without a reason, or beside a failing listener", async () => {
    const objections: Array<[(request: HmpCharacterSwitchRequest) => unknown, RegExp]> = [
        [async (request) => { await new Promise((resolve) => setImmediate(resolve)); request.deny("In custody."); }, /In custody\./],
        [(request) => { request.deny(); }, /You cannot change character right now\./],
        [(request) => { request.deny("In custody."); throw new Error("listener failed"); }, /In custody\./],
    ];
    for (const [onSwitch, reason] of objections) {
        const { flow, core, player } = setup({ onSwitch });
        const first = await core.characters.create(player, { name: "First" });
        const second = await core.characters.create(player, { name: "Second" });
        await core.characters.select(player, first.id);
        await assert.rejects(() => flow.select(player, second.id), (error) => reason.test(String(error)) && (error as { code?: string }).code === "HMP_CHARACTERS_SWITCH_DENIED");
        assert.strictEqual(core.characters.active(player)?.id, first.id);
    }
});

test("waits 5 seconds for a switch listener, and keeps an objection it made before", async (t) => {
    const waits = new Map<number, { end: () => void; ms: number }>();
    t.mock.method(globalThis, "setTimeout", (end: () => void, ms: number) => { waits.set(waits.size + 1, { end, ms }); return waits.size; });
    t.mock.method(globalThis, "clearTimeout", (timer: number) => { waits.delete(timer); });
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    const never = new Promise(() => {});
    const late: Array<() => void> = [];
    const cases: Array<[string, (request: HmpCharacterSwitchRequest) => unknown, boolean, string]> = [
        ["never answers", () => never, true, "switched"],
        ["refuses, then never settles", (request) => { request.deny("In custody."); return never; }, true, "HMP_CHARACTERS_SWITCH_DENIED"],
        ["refuses when its time is up", (request) => { late.push(() => request.deny("Too late.")); return never; }, true, "switched"],
        ["fails when its time is up", () => new Promise((_resolve, reject) => { late.push(() => reject(new Error("too late"))); }), true, "switched"],
        ["answers in time", settle, false, "switched"],
        ["fails in time", async () => { throw new Error("listener failed"); }, false, "switched"],
    ];
    for (const [label, listener, timesOut, outcome] of cases) {
        const { core, player } = setup();
        const errors: string[] = [];
        const flow = createCharacterFlow({
            core, events: { emit: async (_name: string, request: unknown) => listener(request as HmpCharacterSwitchRequest) },
            logger: { warn: () => true, error: (message: string) => { errors.push(message); return true; } },
        });
        const first = await core.characters.create(player, { name: "First" });
        const second = await core.characters.create(player, { name: "Second" });
        await core.characters.select(player, first.id);
        let result = "waiting";
        flow.select(player, second.id).then(() => { result = "switched"; }, (error: { code?: string }) => { result = String(error.code); });
        for (let turn = 0; turn < 3; turn++) await settle();
        if (timesOut) {
            assert.deepStrictEqual([result, [...waits.values()].map((wait) => wait.ms)], ["waiting", [5000]], label);
            for (const wait of waits.values()) wait.end();
            await settle();
            for (const answer of late.splice(0)) answer();
            await settle();
        }
        assert.deepStrictEqual([result, waits.size], [outcome, 0], `${label}, and no timer is left`);
        assert.strictEqual(core.characters.active(player)?.id, outcome === "switched" ? second.id : first.id, label);
        assert.strictEqual(errors.filter((line) => /may-switch listener has not answered in 5 s/.test(line)).length, timesOut ? 1 : 0, label);
    }
});

test("gives the active character its own look back when a new one does not take over", async () => {
    const failures: Array<[string, TestConfig, (core: Core) => void, RegExp, number]> = [
        ["the switch is refused", { onSwitch: (request) => request.deny("You are in custody.") }, () => {}, /You are in custody\./, 2],
        ["it cannot be saved", {}, (core) => { core.characters.create = async () => { throw new Error("database went away"); }; }, /database went away/, 1],
    ];
    for (const [label, config, breakIt, reason, saved] of failures) {
        const { flow, core, player, characters, metadata, clientEvents } = setup(config);
        const first = await core.characters.create(player, { name: "First" });
        metadata.set(`character:${first.id}:look`, makeLook("first"));
        await core.characters.select(player, first.id);
        breakIt(core);
        await flow.beginCreate(player);
        await flow.confirmCreate(player, { first: "Second", last: "Student" });
        // The selector lets them pick another character, whose look would then be applied beside this one.
        let openBefore: boolean | undefined;
        const setLook = player.setLook!;
        player.setLook = function (look, callback) { openBefore = clientEvents.some((event) => event.name === "hmp-characters:open"); return setLook.call(this, look, callback); };
        await assert.rejects(() => flow.onAppearanceChanged(player, makeLook("second"), 3), reason, label);
        assert.deepStrictEqual([player.appliedLook, openBefore], [makeLook("first"), false], label);
        assert.strictEqual(core.characters.active(player)?.id, first.id, label);
        assert.strictEqual(characters.length, saved, label);
        assert.strictEqual(clientEvents.at(-1)?.name, "hmp-characters:look", "the selector opens afterwards");
        // One that fails too is logged, and hides neither the selector nor the reason.
        clientEvents.length = 0;
        player.lookError = { code: "APPEARANCE_APPLY_FAILED", message: "reload failed" };
        await flow.beginCreate(player);
        await flow.confirmCreate(player, { first: "Third", last: "Student" });
        await assert.rejects(() => flow.onAppearanceChanged(player, makeLook("third"), 4), reason, label);
        assert.ok(clientEvents.some((event) => event.name === "hmp-characters:open"), label);
    }
});

test("the creation timeout checks the saved id after a player leaves", async (t) => {
    const { flow, core, player, clientEvents } = setup();
    let expire!: () => void;
    t.mock.method(globalThis, "setTimeout", (callback: () => void) => { expire = callback; return 1; });
    await flow.beginCreate(player);
    await flow.confirmCreate(player, { first: "Poppy" });
    const id = player.id;
    expire();
    const lookups: unknown[] = [];
    core.sessions.get = (key) => { lookups.push(key); return null; };
    let reads = 0;
    Object.defineProperty(player, "id", { get() { reads++; return id; } });
    await Promise.resolve();
    assert.deepStrictEqual(lookups, [id]);
    assert.strictEqual(reads, 0);
    assert.ok(!clientEvents.some((event) => event.name === "hmp-characters:error"));
});

test("gives the active character its own look back when the new one's never arrives", async () => {
    const { flow, core, player, characters, metadata, clientEvents } = setup({ appearanceTimeoutMs: 5 });
    const first = await core.characters.create(player, { name: "First" });
    metadata.set(`character:${first.id}:look`, makeLook("first"));
    metadata.set(`character:${first.id}:transmog`, "EleazarFig");
    await core.characters.select(player, first.id);
    await flow.beginCreate(player);
    await flow.confirmCreate(player, { first: "Second", last: "Student" });
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.deepStrictEqual([player.appliedLook, player.appliedTransmog], [makeLook("first"), "EleazarFig"]);
    assert.strictEqual(clientEvents.at(-1)?.payload.message, "Your look did not finish applying, so the character was not saved.");
    assert.strictEqual(await flow.onAppearanceChanged(player, makeLook("second"), 3), null, "a look that comes too late makes no character");
    assert.strictEqual(characters.length, 1);
});

test("leaves a player's look alone once the failed creation no longer concerns it", async () => {
    // A first character has no look to go back to, and one that took over keeps its own.
    const joining = setup();
    joining.core.characters.create = async () => { throw new Error("database went away"); };
    await joining.flow.beginCreate(joining.player);
    await joining.flow.confirmCreate(joining.player, { first: "First", last: "Student" });
    await assert.rejects(() => joining.flow.onAppearanceChanged(joining.player, makeLook("first"), 3), /database went away/);
    assert.strictEqual(joining.player.appliedLook, undefined);

    for (const during of ["read", "apply"] as const) for (const change of ["leaves", "switches"] as const) {
        const { flow, core, player, metadata, clientEvents } = setup({ onSwitch: (request) => request.deny("You are in custody.") });
        const first = await core.characters.create(player, { name: "First" });
        const other = await core.characters.create(player, { name: "Other" });
        metadata.set(`character:${first.id}:look`, makeLook("first"));
        metadata.set(`character:${first.id}:transmog`, "EleazarFig");
        await core.characters.select(player, first.id);
        await flow.beginCreate(player);
        await flow.confirmCreate(player, { first: "Second", last: "Student" });
        const happen = () => {
            if (change === "switches") { void core.characters.select(player, other.id); return; }
            core.sessions.get = ((target: unknown) => { if (typeof target !== "number") throw new Error("Entity handle '7' is not valid!"); return null; }) as never;
        };
        const label = `${change} during the ${during}`;
        if (during === "read") {
            const read = core.metadata.getCharacter;
            core.metadata.getCharacter = (async (id: number, key: string) => { const value = await read(id, key); if (id === first.id && key === "transmog") happen(); return value; }) as never;
        } else {
            const setLook = player.setLook!;
            player.setLook = function (look, callback) { happen(); return setLook.call(this, look, callback); };
        }
        await assert.rejects(() => flow.onAppearanceChanged(player, makeLook("second"), 3), /You are in custody\./, label);
        assert.deepStrictEqual([player.appliedLook, player.appliedTransmog], [during === "read" ? undefined : makeLook("first"), undefined], label);
        assert.strictEqual(clientEvents.some((event) => event.name === "hmp-characters:open"), change === "switches", label);
    }
});

test("cancelling mandatory creation returns to a non-closing selector without reopening it", async () => {
    const { flow, player, clientEvents } = setup();
    await flow.beginCreate(player);
    const model = await flow.cancelCreate(player);
    assert.strictEqual(model.mode, "join");
    assert.strictEqual(model.canClose, false);
    assert.strictEqual(flow.pending(player), false);
    assert.strictEqual(clientEvents.filter((event) => event.name === "hmp-characters:create").length, 1);
});
// Source-level TypeScript tests.
