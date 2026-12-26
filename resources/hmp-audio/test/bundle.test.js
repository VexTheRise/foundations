const assert = require("node:assert");
const path = require("node:path");

const serverExports = new Map();
const serverHandlers = new Map();
const player = { id: 1, nickname: "Smoke", position: { x: 1, y: 2, z: 3 }, emit() {}, sendChat() {} };
const warnings = [];
const errors = [];
const logger = { info() {}, warn(message) { warnings.push(message); }, error(message) { errors.push(message); }, debug() {} };
let configured = {};
let commandSpec = null;
let commandHandler = null;
const router = {
    register(_name, spec, handler) { commandSpec = spec; commandHandler = handler; },
    async handle(caller, message, command, args) {
        const replies = [];
        const context = {
            player: caller,
            message: String(message || ""),
            command: "audio",
            invokedAs: String(command || "audio").toLowerCase(),
            args: Array.isArray(args) ? [...args] : [],
            reply: (text) => { replies.push(String(text)); return true; },
            usage: (commandSpec && commandSpec.usage) || "usage",
        };
        if (commandSpec && typeof commandSpec.guard === "function") {
            const verdict = await commandSpec.guard(context);
            if (verdict !== true) {
                if (typeof verdict === "string" && verdict) context.reply(verdict);
                return replies;
            }
        }
        await commandHandler(context);
        return replies;
    },
};
const libApi = {
    logger: { create: () => logger },
    text: { clean: (value) => String(value).trim() },
    config: { load: (_path, options) => ({ ...options.defaults, ...configured }), env: { boolean: (_value, fallback) => fallback } },
    command: { createRouter: () => router },
};
let coreApi = null;
global.Exports = { register: (name, value) => serverExports.set(name, value) };
global.Imports = { get: (name) => {
    if (name === "hmp-lib") return libApi;
    if (name === "hmp-core" && coreApi) return coreApi;
    throw new Error(`Unexpected import ${name}`);
} };
global.PlayerManager = { getAll: () => [player] };
global.Events = {
    on: (name, handler) => serverHandlers.set(name, handler),
    onClient: (name, handler) => serverHandlers.set(`client:${name}`, handler),
    emit() {},
};
let serverSoundId = 10;
const positional = [];
const privateSounds = [];
const stoppedSounds = [];
global.Audio = {
    playSoundAt: (event, _x, _y, _z, options) => { positional.push({ event, range: options && options.range }); return ++serverSoundId; },
    playSoundOnPlayer: () => ++serverSoundId,
    playSoundForPlayer: (target, event) => { privateSounds.push({ playerId: target.id, event }); return ++serverSoundId; },
    playSoundForAll: () => ++serverSoundId,
    stopSound: (id) => { stoppedSounds.push(id); return true; },
    stopEventFor: () => "",
    bankFor: () => "",
    loadBank() {},
    unloadBank() {},
};
const serverBundle = path.resolve(__dirname, "..", "dist", "server.js");
require(serverBundle);
assert.deepStrictEqual([...serverExports.keys()], ["sounds", "catalog", "banks", "dialogue", "status"]);
assert.strictEqual(serverExports.get("dialogue").current(), null);
assert.strictEqual(warnings.length, 0, "an unconfigured dialogue policy says nothing on an older host");
assert.ok(serverHandlers.has("client:hmp-audio:ready"));
assert.ok(serverHandlers.has("resourceStop"));
const serverHandle = serverExports.get("sounds").playAt({ resource: "smoke" }, "click", player.position);
assert.ok(serverHandle);
assert.strictEqual(serverExports.get("sounds").stop({ resource: "smoke" }, serverHandle), true);

async function checkCommands() {
    const runCommand = (caller, ...args) => router.handle(caller, `/audio ${args.join(" ")}`, "audio", args);
    const ordinary = { id: 9, nickname: "Guest", position: { x: 4, y: 5, z: 6 }, emit() {}, sendChat() {} };

    // Without hmp-core, /audio fails closed.
    positional.length = 0;
    privateSounds.length = 0;
    let replies = await runCommand(player, "play", "click");
    assert.strictEqual(positional.length, 0, "without hmp-core, /audio play fails closed");
    assert.match(replies[0] || "", /permission/i);
    replies = await runCommand(player, "local", "click");
    assert.strictEqual(privateSounds.length, 0, "without hmp-core, /audio local fails closed");
    assert.match(replies[0] || "", /permission/i);

    // With hmp-core, only configured staff may use /audio; ordinary players and failing checks are denied.
    let staffCheck = async (target, rules) => {
        assert.deepStrictEqual(rules, [{ key: "admin", minimumGrade: 1 }]);
        return target.id === player.id;
    };
    coreApi = { groups: { staff: (target, rules) => staffCheck(target, rules) } };
    for (const args of [["play", "click", "0"], ["play", "click"], ["local", "click"], ["stop", "hmpaud:1"], ["list"], ["status"]]) {
        replies = await runCommand(ordinary, ...args);
        assert.match(replies[0] || "", /permission/i, `ordinary player denied for /audio ${args.join(" ")}`);
    }
    assert.strictEqual(positional.length, 0);
    assert.strictEqual(privateSounds.length, 0);

    // Connecting player without a session is denied quietly; unexpected lookup failures warn and deny.
    warnings.length = 0;
    staffCheck = async () => { throw Object.assign(new Error("no session"), { code: "HMP_CORE_SESSION_MISSING" }); };
    replies = await runCommand(player, "play", "click");
    assert.match(replies[0] || "", /permission/i);
    assert.strictEqual(warnings.length, 0, "missing session denies quietly");
    staffCheck = async () => { throw new Error("db down"); };
    replies = await runCommand(player, "play", "click");
    assert.match(replies[0] || "", /permission/i);
    assert.strictEqual(warnings.length, 1, "unexpected permission lookup failure logs a warning");
    assert.strictEqual(positional.length, 0);

    // Authorized staff: range is capped at defaultRange, shorter positive range is kept, and 0/negative/NaN are rejected.
    staffCheck = async (target) => target.id === player.id;
    stoppedSounds.length = 0;
    errors.length = 0;
    await runCommand(player, "play", "click", "10000000");
    assert.strictEqual(positional.at(-1).range, 10_000, "a range above the configured one is cut to it");
    await runCommand(player, "play", "click", "500");
    assert.strictEqual(positional.at(-1).range, 500, "a shorter positive range is kept");
    const activeId = serverSoundId;
    assert.deepStrictEqual(stoppedSounds, [activeId - 1], "a new test sound stops the caller's last");

    const countBeforeInvalid = positional.length;
    for (const badRange of ["0", "-0", "-50", "abc", "Infinity"]) {
        replies = await runCommand(player, "play", "click", badRange);
        assert.strictEqual(positional.length, countBeforeInvalid, `invalid range '${badRange}' does not play`);
        assert.match(replies[0] || "", /positive/i, `invalid range '${badRange}' reports why it was refused`);
    }
    assert.deepStrictEqual(stoppedSounds, [activeId - 1], "invalid range leaves the caller's current sound untouched");
    assert.strictEqual(errors.length, 0, "invalid range does not raise an unhandled error");

    // Malformed or overlong event names are rejected cleanly without stopping the caller's active sound.
    replies = await runCommand(player, "play", "x".repeat(201), "200");
    assert.strictEqual(positional.length, countBeforeInvalid);
    assert.match(replies[0] || "", /200 characters/i);
    assert.deepStrictEqual(stoppedSounds, [activeId - 1]);
    replies = await runCommand(player, "local", "\u0000");
    assert.strictEqual(privateSounds.length, 0);
    assert.match(replies[0] || "", /200 characters/i);
    assert.deepStrictEqual(stoppedSounds, [activeId - 1]);

    // Raw Wwise event names still work for authorized staff within bounded range.
    await runCommand(player, "play", "Custom_Raw_Wwise_Event", "250");
    assert.deepStrictEqual(positional.at(-1), { event: "Custom_Raw_Wwise_Event", range: 250 });

    const beforeRepeat = positional.length;
    for (let index = 0; index < 6; index++) await runCommand(player, "play", "click");
    assert.strictEqual(positional.length - beforeRepeat, 6, "staff can repeat the sound test");
    assert.strictEqual(serverExports.get("sounds").list({ resource: "hmp-audio", id: `command-${player.id}` }).length, 1, "the caller holds one test sound at a time");
    serverHandlers.get("playerDisconnect")(player);
    assert.strictEqual(serverExports.get("sounds").list({ resource: "hmp-audio", id: `command-${player.id}` }).length, 0, "disconnect stops command sounds");
    // /audio local also replaces the caller's last test sound instead of accumulating handles.
    for (let index = 0; index < 6; index += 1) {
        await runCommand(player, "local", "click");
    }
    assert.strictEqual(serverExports.get("sounds").list({ resource: "hmp-audio", id: `command-${player.id}` }).length, 1, "local playback replaces the caller's last test sound");
    serverHandlers.get("resourceStop")("hmp-audio");

    // When defaultRange is 0, positional /audio play is refused rather than broadcasting server-wide; /audio local still works.
    configured = { defaultRange: 0 };
    delete require.cache[serverBundle];
    require(serverBundle);
    const beforeZeroDefault = positional.length;
    replies = await runCommand(player, "play", "click");
    assert.strictEqual(positional.length, beforeZeroDefault, "defaultRange 0 refuses /audio play without range");
    assert.match(replies[0] || "", /defaultRange/i);
    replies = await runCommand(player, "play", "click", "500");
    assert.strictEqual(positional.length, beforeZeroDefault, "defaultRange 0 refuses /audio play with explicit range");
    const beforeLocalZero = privateSounds.length;
    await runCommand(player, "local", "click");
    assert.strictEqual(privateSounds.length, beforeLocalZero + 1, "/audio local still works when defaultRange is 0");
    serverHandlers.get("resourceStop")("hmp-audio");
    configured = {};
    coreApi = null;
}

checkCommands().then(() => {
// HogwartsMP 1.10 has no Audio.setDialoguePolicy: a configured dialogue is warned about and ignored.
configured = { dialogue: { world: false } };
delete require.cache[serverBundle];
require(serverBundle);
assert.ok(warnings.some((message) => message.includes("Audio.setDialoguePolicy")));
const host = { player: true, players: true, npcs: true, characters: true, world: true, floo: true };
global.Audio = {
    ...global.Audio,
    get dialoguePolicy() { return { ...host }; },
    setDialoguePolicy: (patch) => { Object.assign(host, patch); return true; },
};
delete require.cache[serverBundle];
require(serverBundle);
assert.strictEqual(host.world, false, "the configured dialogue is applied at start");
assert.strictEqual(serverExports.get("dialogue").set({ resource: "smoke" }, { floo: "nonverbal" }), true);
serverHandlers.get("resourceStop")("smoke");
assert.strictEqual(host.floo, true, "a stopped resource's hold is dropped");
serverHandlers.get("resourceStop")("hmp-audio");
assert.strictEqual(host.world, true, "stopping hmp-audio restores the host's own");

// voiceVolume: the keys go out when the client is ready; with enabled false nothing goes out and nothing is saved.
const sent = [];
const voicePlayer = { id: 2, nickname: "Voice", emit: (name, payload) => sent.push([name, payload]) };
configured = {};
delete require.cache[serverBundle];
require(serverBundle);
serverHandlers.get("client:hmp-audio:ready")(voicePlayer);
assert.deepStrictEqual(JSON.parse(sent.find(([name]) => name === "hmp-audio:voice-keys")[1]), { enabled: true, upKey: "pageup", downKey: "pagedown", step: 10, label: "Voices" });
configured = { voiceVolume: { enabled: false } };
delete require.cache[serverBundle];
require(serverBundle);
sent.length = 0;
serverHandlers.get("client:hmp-audio:ready")(voicePlayer);
serverHandlers.get("loadingFinished")(voicePlayer);
assert.deepStrictEqual(sent.filter(([name]) => name.startsWith("hmp-audio:voice")), [], "a server that turns the feature off binds no key for anyone");
assert.doesNotThrow(() => serverHandlers.get("client:hmp-audio:voice-volume")(voicePlayer, JSON.stringify({ volume: 2 })), "a volume sent anyway is ignored");
configured = {};

const savedVolumes = [];
const libImports = global.Imports;
global.Imports = { get: (name) => name === "hmp-core"
    ? {
        accounts: { getByPlayer: (target) => ({ id: target.id * 10 }) },
        metadata: { getAccount: async () => null, setAccount: async (accountId, key, value) => { savedVolumes.push([accountId, key, value]); } },
    }
    : libImports.get(name) };
delete require.cache[serverBundle];
require(serverBundle);
serverHandlers.get("client:hmp-audio:voice-volume")({ id: 3, emit() {} }, { volume: 1.5 });
serverHandlers.get("client:hmp-audio:voice-volume")({ id: 4, emit() {} }, JSON.stringify({ volume: 0.75 }));
serverHandlers.get("client:hmp-audio:voice-volume")({ id: 5, emit() {} }, "not json");
assert.deepStrictEqual(savedVolumes, [[30, "hmp-audio.voiceVolume", 1.5], [40, "hmp-audio.voiceVolume", 0.75]], "a parsed and a string payload are both saved, a broken one is not");
global.Imports = libImports;

const clientExports = new Map();
const clientHandlers = new Map();
const clientEmits = [];
global.Exports = { register: (name, value) => clientExports.set(name, value) };
// hmp-lib's shortcuts, used only with the Controls page (ArcaneMP 1.18): a labelled one is a row the player can rebind.
const registered = [];
const rows = new Map();
const shortcuts = {
    register(definition) {
        if (definition.key === "badkey") throw new Error("unknown key");
        registered.push(definition);
        rows.set(definition.key, definition.handler);
        return () => rows.delete(definition.key);
    },
};
global.Imports = { get: () => ({ logger: { create: () => logger }, input: { shortcuts } }) };
global.Events = {
    on: (name, handler) => clientHandlers.set(name, handler),
    emitServer: (name, payload) => clientEmits.push({ name, payload }),
};
let clientSoundId = 20;
global.Audio = {
    playSound: () => ++clientSoundId,
    playSoundAt: () => ++clientSoundId,
    stopSound: () => true,
    stopEventFor: () => "",
    bankFor: () => "",
    loadBank: () => true,
    unloadBank: () => true,
};
require(path.resolve(__dirname, "..", "dist", "client.js"));
assert.deepStrictEqual([...clientExports.keys()], ["sounds", "catalog", "banks", "status"]);
assert.deepStrictEqual(clientEmits.map((entry) => entry.name), ["hmp-audio:ready"]);
assert.ok(clientHandlers.has("hmp-audio:catalog"));
assert.strictEqual(clientHandlers.get("hmp-audio:catalog")({ aliases: { custom: "Custom_Play" } }), undefined);
const localHandle = clientExports.get("sounds").play({ resource: "smoke" }, "custom");
assert.ok(localHandle);
clientHandlers.get("resourceStop")("smoke");
assert.strictEqual(clientExports.get("sounds").get(localHandle), null);
clientHandlers.get("resourceStop")("hmp-audio");

// Voice volume: the server's two keys turn the voices up and down by its step; a panel shows the
// percentage for a moment without taking focus, then hides and saves.
const views = new Map();
const volumes = [];
const bindings = new Map();
const timers = [];
let binds = 0;
let nextView = 0;
let gain = 1.2;
global.Voice = { setVolume: (volume) => { volumes.push(volume); gain = volume; }, getVolume: () => gain };
global.Key = {
    bind: (key, state, handler) => { if (key === "badkey") throw new Error("unknown key"); binds++; bindings.set(key, handler); return true; },
    unbind: (key) => bindings.delete(key),
};
global.Web = {
    createView: (url, options) => { const id = ++nextView; views.set(id, { url, options, handlers: new Map(), emitted: [] }); return id; },
    destroyView: (id) => views.delete(id),
    on: (id, name, handler) => views.get(id).handlers.set(name, handler),
    emit: (id, name, payload) => { views.get(id).emitted.push({ name, payload }); return true; },
};
global.setTimeout = (handler) => { timers.push(handler); return timers.length; };
global.clearTimeout = (id) => { timers[id - 1] = null; };
clientEmits.length = 0;
delete require.cache[path.resolve(__dirname, "..", "dist", "client.js")];
require(path.resolve(__dirname, "..", "dist", "client.js"));
const keys = JSON.stringify({ upKey: "pageup", downKey: "pagedown", step: 10, label: "Voix" });
clientHandlers.get("hmp-audio:voice-keys")(keys);
clientHandlers.get("hmp-audio:voice-keys")(keys);
clientHandlers.get("hmp-audio:voice-keys")(keys);
assert.deepStrictEqual([...bindings.keys()], ["pageup", "pagedown"], "the server's two keys are bound");
assert.strictEqual(binds, 2, "keys sent again on each step of a join are not bound again");
assert.deepStrictEqual(registered, [], "an older host binds the keys with Key.bind, outside hmp-lib's shortcuts");
bindings.get("pageup")();
assert.deepStrictEqual(volumes, [1.3], "the first press starts from the gain the host already holds");
clientHandlers.get("hmp-audio:voice-volume")(JSON.stringify({ volume: 1.5 }));
assert.deepStrictEqual(volumes, [1.3, 1.5], "the saved volume is applied when the server sends it");
assert.strictEqual(views.size, 1, "a press shows the panel");
const [viewId, view] = [...views.entries()][0];
assert.match(view.url, /hmp-audio\/dist\/voice\.html$/);
assert.strictEqual(view.options.focus, false, "the panel never takes focus: the player keeps moving and no cursor shows");
view.handlers.get("voice:ready")();
bindings.get("pageup")();
bindings.get("pagedown")();
assert.deepStrictEqual(volumes, [1.3, 1.5, 1.6, 1.5], "each press moves the voices by 10 %");
assert.deepStrictEqual(view.emitted.at(-1), { name: "voice:show", payload: { volume: 1.5, max: 4, label: "Voix" } }, "the panel shows the configured label");
assert.strictEqual(views.size, 1, "presses in a row keep one panel");
timers.filter(Boolean).at(-1)();
assert.strictEqual(views.has(viewId), false, "the panel hides a moment after the last press");
assert.deepStrictEqual(clientEmits.at(-1), { name: "hmp-audio:voice-volume", payload: JSON.stringify({ volume: 1.5 }) });
gain = 2;
bindings.get("pagedown")();
assert.strictEqual(volumes.at(-1), 1.9, "a gain another resource changed meanwhile is where the next press starts");
clientHandlers.get("hmp-audio:voice-keys")(JSON.stringify({ upKey: "num8", downKey: "num2", step: 25 }));
assert.deepStrictEqual([...bindings.keys()], ["num8", "num2"], "new keys replace the old ones");
bindings.get("num2")();
assert.strictEqual(volumes.at(-1), 1.65, "the step comes from the config");
clientHandlers.get("hmp-audio:voice-keys")(JSON.stringify({ upKey: "badkey", downKey: "f9", step: 10 }));
assert.deepStrictEqual([...bindings.keys()], ["f9"], "a key the host does not know is skipped, the other still works");
clientHandlers.get("resourceStop")("hmp-audio");

// On ArcaneMP 1.18 the keys are Controls rows the player can rebind, with the server's keys as defaults.
global.Keybinds = { define() {}, undefine() {}, getKey: () => null };
bindings.clear(); binds = 0;
delete require.cache[path.resolve(__dirname, "..", "dist", "client.js")];
require(path.resolve(__dirname, "..", "dist", "client.js"));
clientHandlers.get("hmp-audio:voice-keys")(keys);
clientHandlers.get("hmp-audio:voice-keys")(keys);
assert.strictEqual(binds, 0, "no Key.bind of their own");
assert.deepStrictEqual(registered.map(({ resource, id, key, label, category }) => [resource, id, key, label, category]), [
    ["hmp-audio", "voice-up", "pageup", "Turn voices up", "Voice chat"],
    ["hmp-audio", "voice-down", "pagedown", "Turn voices down", "Voice chat"],
]);
const before = volumes.length;
rows.get("pageup")();
assert.strictEqual(volumes.length, before + 1, "a row's press turns the voices up");
clientHandlers.get("hmp-audio:voice-keys")(JSON.stringify({ upKey: "num8", downKey: "num2", step: 25 }));
assert.deepStrictEqual([...rows.keys()], ["num8", "num2"], "new defaults replace the old rows");
clientHandlers.get("resourceStop")("hmp-audio");
delete global.Keybinds;
console.log("hmp-audio bundle contract passed");
}).catch((error) => {
    console.error(error);
    process.exit(1);
});
