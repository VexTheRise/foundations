const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const serverExports = new Map();
const serverHandlers = new Map();
const commands = new Map();
const logger = { info() {}, warn() {}, error() {}, debug() {} };
const player = { id: 1, nickname: "Smoke", emit() {}, sendChat() {} };
const database = {
    ready: async () => true, migrate: async () => ({}), query: async () => [], update: async () => 1,
};
const core = {
    accounts: { getByPlayer: () => ({ id: 1 }) },
    groups: { has: async () => true, staff: async () => true },
    metadata: { getAccount: async () => [], setAccount: async (_id, _key, value) => value },
};
global.Exports = { register: (name, value) => serverExports.set(name, value) };
global.Imports = { get: (name) => {
    if (name === "hmp-mysql") return database;
    if (name === "hmp-core") return core;
    if (name === "hmp-lib") return {
        logger: { create: () => logger },
        config: { load: (_path, options) => options.defaults, env: { boolean: (_value, fallback) => fallback } },
        rateLimit: { create: () => ({ allow: () => true }) },
        command: { createRouter: () => ({
            register: (name, options, handler) => { commands.set(name, { options, handler }); return () => true; },
            handle: async () => false,
        }) },
    };
    throw new Error(`Unexpected import ${name}`);
} };
global.PlayerManager = { getAll: () => [player] };
global.Events = {
    on: (name, handler) => serverHandlers.set(name, handler),
    onClient: (name, handler) => serverHandlers.set(`client:${name}`, handler),
    emit() {},
};
require(path.resolve(__dirname, "..", "dist", "server.js"));
const menuPath = path.resolve(__dirname, "..", "dist", "menu.html");
assert.ok(fs.statSync(menuPath).size > 1000);
assert.ok(fs.statSync(path.resolve(__dirname, "..", "dist", "emote_assets.json")).size > 500000);
const menu = fs.readFileSync(menuPath, "utf8");
assert.match(menu, /allowToggle/);
assert.match(menu, /server-wide allowAll policy/);
assert.match(menu, /Click to set the server-level \/e alias/);
const menuScript = menu.match(/<script>([\s\S]*)<\/script>/)?.[1];
assert.ok(menuScript);
new Function(menuScript);
assert.match(menuScript, /keepPlace\(\(\) => \{ favs = new Set/, "a star keeps the player's place in the list");
assert.deepStrictEqual([...serverExports.keys()], ["emotes", "aliases", "favorites", "ui", "activities", "status"]);
assert.match(menu, /em:activities/);
assert.ok(serverHandlers.has("client:hmp-emotes:ready"));
assert.ok(serverHandlers.has("client:hmp-emotes:alias-set"));
assert.ok(serverHandlers.has("client:hmp-emotes:allow-toggle"));
assert.ok(serverHandlers.has("client:hmp-emotes:menu-request"));
assert.ok(serverHandlers.has("client:hmp-emotes:wheel-play"));
assert.ok(commands.has("emote"));
assert.ok(serverHandlers.has("hmp:groups:changed"));

async function groupChanges() {
    const groupsChanged = serverHandlers.get("hmp:groups:changed");
    const synced = [];
    const listener = (id) => ({ id, nickname: `Player ${id}`, emit: (name) => { if (name === "hmp-emotes:aliases") synced.push(id); }, sendChat() {} });
    const owner = listener(2), other = listener(3);
    core.sessions = { all: () => [{ player: owner, playerId: 2, account: { id: 20 }, character: { id: 200 } }, { player: other, playerId: 3, account: { id: 30 }, character: { id: 300 } }] };
    global.PlayerManager = { getAll: () => [owner, other] };
    const changed = async (change) => { synced.length = 0; groupsChanged(change); for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve)); return [...synced].sort(); };
    assert.deepStrictEqual(await changed({ action: "set", ownerId: 200, group: { scope: "character", key: "auror", grade: 1 } }), [2], "a character group change refreshes its character");
    assert.deepStrictEqual(await changed({ action: "remove", scope: "account", ownerId: 30, key: "admin" }), [3], "an account group removal refreshes its account");
    assert.deepStrictEqual(await changed({ action: "set", ownerId: 999, group: { scope: "character", key: "auror", grade: 1 } }), [], "a change for nobody online refreshes nobody");
    assert.deepStrictEqual(await changed(undefined), [2, 3], "a change that names nobody refreshes everyone");
}

const clientExports = new Map();
const clientHandlers = new Map();
const webHandlers = new Map();
const webEmits = [];
const clientEmits = [];
const shortcuts = [];
global.Exports = { register: (name, value) => clientExports.set(name, value) };
global.Events = {
    on: (name, handler) => clientHandlers.set(name, handler),
    emitServer: (name, payload) => clientEmits.push({ name, payload }),
};
global.Imports = { get: (name) => {
    if (name === "hmp-lib") return { input: {
        controls: { acquire: () => ({ release: () => true }) },
        shortcuts: { register: (definition) => { shortcuts.push(definition); return () => true; }, isDown: () => false },
        cleanup: () => 0,
    } };
    throw new Error(`Unexpected client import ${name}`);
} };
global.LocalPlayer = {
    stopEmote: () => true, playClip: () => true, playAbility: () => true,
    stopPlayerInput: () => true, restorePlayerInput: () => true,
    emotePreview: () => ({ ok: true, visible: false, ready: true, placeable: false, committed: false, anchored: false, status: "" }),
};
global.Web = {
    createView: () => 2, on: (_view, name, handler) => webHandlers.set(name, handler), emit: (_view, name, payload) => webEmits.push({ name, payload }),
    showView() {}, focusView() {}, hideView() {}, destroyView() {},
};
global.Game = { notify() {} };
const clientBundle = path.resolve(__dirname, "..", "dist", "client.js");
require(clientBundle);
assert.ok(clientHandlers.has("hmp-emotes:open"));
assert.ok(clientHandlers.has("hmp-emotes:play"));
clientHandlers.get("hmp-emotes:open")();
assert.ok(webHandlers.has("allowToggle"));
assert.strictEqual(shortcuts.length, 5);
assert.deepStrictEqual(clientEmits.map((entry) => entry.name), ["hmp-emotes:ready"]);
// No menuKey, no row; one becomes a Controls row on ArcaneMP 1.18 whose press asks the server for the menu.
// A host without the game's emote wheel (before ArcaneMP 1.18) says so, and binds no wheel key.
assert.deepStrictEqual(JSON.parse(clientEmits[0].payload), { wheel: false });
clientHandlers.get("hmp-emotes:keys")(JSON.stringify({ menu: "", wheel: "k" }));
assert.strictEqual(shortcuts.length, 5);
clientHandlers.get("hmp-emotes:keys")(JSON.stringify({ menu: "o" }));
const menuKey = shortcuts.at(-1);
assert.deepStrictEqual([menuKey.id, menuKey.key, menuKey.label, menuKey.category], ["menu", "o", "Open the emote menu", "Emotes"]);
assert.strictEqual(menuKey.when(), false, "the menu is open already");
const previews = [];
const emotePreview = global.LocalPlayer.emotePreview;
global.LocalPlayer.emotePreview = (options) => { previews.push(options); return emotePreview(options); };
clientHandlers.get("hmp-emotes:close")("{}");
assert.deepStrictEqual(previews, [{ show: false }], "a menu the server closed left its preview figure standing");
previews.length = 0;
clientHandlers.get("hmp-emotes:open")();
webHandlers.get("place")(JSON.stringify({ path: "Emote_Wave" }));
clientHandlers.get("hmp-emotes:close")("{}");
assert.ok(!previews.some((options) => options.show === false), "the server's reply to Place hid the figure being placed");
shortcuts.find((definition) => definition.id === "place-cancel").handler("escape", "down");
global.LocalPlayer.emotePreview = emotePreview;
assert.strictEqual(menuKey.when(), true);
menuKey.handler("o", "down");
assert.strictEqual(clientEmits.at(-1).name, "hmp-emotes:menu-request");
clientHandlers.get("hmp-emotes:open")();
// An older host has no player activities: the menu is offered none.
const offered = JSON.stringify({ activities: [{ id: "kite", variants: ["ravenclaw"] }, { id: "cards", variants: [] }] });
clientHandlers.get("hmp-emotes:activities")(offered);
webHandlers.get("ready")();
assert.deepStrictEqual(webEmits.filter((entry) => entry.name === "em:activities").at(-1).payload, { activities: [] });
clientHandlers.get("resourceStop")("hmp-emotes");

// A host with them passes the server's offer to the menu and starts what the page picks.
const activityCalls = [];
global.LocalPlayer = { ...global.LocalPlayer, startActivity: (id, variant) => { activityCalls.push([id, variant]); return true; }, finishActivity: () => { activityCalls.push(["finish"]); return true; } };
delete require.cache[clientBundle];
require(clientBundle);
clientHandlers.get("hmp-emotes:open")();
webHandlers.get("ready")();
clientHandlers.get("hmp-emotes:activities")(offered);
assert.deepStrictEqual(webEmits.at(-1), { name: "em:activities", payload: JSON.parse(offered) });
webHandlers.get("activity")(JSON.stringify({ id: "kite", variant: "ravenclaw" }));
webHandlers.get("activity")(JSON.stringify({ id: "cards", variant: "" }));
webHandlers.get("activity")(JSON.stringify({ id: "snitch" }));
webHandlers.get("activityFinish")();
assert.deepStrictEqual(activityCalls, [["kite", "ravenclaw"], ["cards", undefined], ["finish"]]);
clientHandlers.get("resourceStop")("hmp-emotes");

// ArcaneMP 1.18: the server's slots fill the game's wheel without animations; holding the key opens it, letting go
// picks, and only the slot number of one this resource holds goes to the server.
const wheelCalls = [];
const wheelDefined = new Map();
global.EmoteWheel = {
    define: (slot, definition) => {
        wheelCalls.push(["define", slot, definition]);
        if (definition.icon === "NoSuchRow") return { ok: false, reason: "unknown-icon" };
        wheelDefined.set(slot, { slot, name: definition.name, resource: "hmp-emotes" });
        return { ok: true, reason: null };
    },
    undefine: (slot) => { wheelCalls.push(["undefine", slot]); return wheelDefined.delete(slot); },
    list: () => [...wheelDefined.values()],
    open: () => { wheelCalls.push(["open"]); return true; },
    close: (options) => { wheelCalls.push(["close", options]); return null; },
    isOpen: () => wheelCalls.filter(([name]) => name === "open").length > wheelCalls.filter(([name]) => name === "close").length,
};
global.Game = { notify: (text) => wheelCalls.push(["notify", text]) };
shortcuts.length = 0; clientEmits.length = 0;
delete require.cache[clientBundle];
require(clientBundle);
assert.deepStrictEqual(JSON.parse(clientEmits[0].payload), { wheel: true });
clientHandlers.get("hmp-emotes:keys")(JSON.stringify({ menu: "", wheel: "k" }));
const wheelKey = shortcuts.find((entry) => entry.id === "wheel");
assert.deepStrictEqual([wheelKey.key, wheelKey.label, wheelKey.category, wheelKey.state], ["k", "Emote wheel (hold)", "Emotes", "both"]);
wheelKey.handler("k", "down");
assert.deepStrictEqual(wheelCalls.splice(0), [["notify", "[emotes] Star emotes in the emote menu to fill the wheel."]], "an empty wheel does not open");
clientHandlers.get("hmp-emotes:wheel")(JSON.stringify({ slots: [{ name: "sit", icon: "NoSuchRow" }, { name: "wave" }] }));
assert.deepStrictEqual(wheelCalls.splice(0), [
    ["define", 0, { name: "sit", icon: "NoSuchRow" }], ["define", 0, { name: "sit" }], ["define", 1, { name: "wave" }],
], "an unknown icon falls back to none, and no slot carries an animation");
assert.ok(wheelKey.when());
wheelKey.handler("k", "down");
wheelKey.handler("k", "up");
assert.deepStrictEqual(wheelCalls.splice(0), [["open"], ["close", undefined]]);
clientHandlers.get("emoteWheelSlotSelected")({ slot: 1, name: "wave", played: false });
assert.deepStrictEqual(clientEmits.at(-1), { name: "hmp-emotes:wheel-play", payload: JSON.stringify({ slot: 1, name: "wave" }) });
clientEmits.length = 0;
wheelDefined.set(1, { slot: 1, name: "wave", resource: "someone-else" });
clientHandlers.get("emoteWheelSlotSelected")({ slot: 1, name: "wave", played: true });
clientHandlers.get("emoteWheelSlotSelected")({ slot: 5, name: "dance", played: true });
assert.deepStrictEqual(clientEmits, [], "another resource's slot is not this resource's to play");
clientHandlers.get("hmp-emotes:wheel")(JSON.stringify({ slots: [{ name: "sit" }] }));
assert.deepStrictEqual(wheelCalls.splice(0), [["undefine", 1], ["define", 0, { name: "sit" }]], "a shorter list empties the slots past it");
clientHandlers.get("resourceStop")("hmp-emotes");
delete global.EmoteWheel;

// /e <activity> [variant] starts it on the server's player; an older host's player is told what it needs.
void (async () => {
    await groupChanges();
    const started = [], replies = [];
    const reply = (text) => replies.push(text);
    const flier = { ...player, startActivity: (id, variant) => started.push([id, variant]) };
    await commands.get("emote").handler({ player: flier, args: ["kite", "Slytherin"], invokedAs: "e", reply });
    await commands.get("emote").handler({ player: flier, args: ["howler", "banshee"], invokedAs: "e", reply });
    assert.deepStrictEqual(started, [["kite", "slytherin"]]);
    assert.match(replies.at(-1), /howler takes female, male/);
    await commands.get("emote").handler({ player, args: ["kite"], invokedAs: "e", reply });
    assert.match(replies.at(-1), /1\.11/);
    console.log("hmp-emotes bundle contract passed");
})().catch((error) => { console.error(error); process.exit(1); });
