const assert = require("node:assert");
const path = require("node:path");

const exportsSeen = new Map();
const registered = [];
const handlers = new Map();
const logger = { debug() {}, info() {}, warn() {}, error() {} };
const database = {
    ready: async () => true,
    migrate: async () => ({ applied: [1] }),
    query: async () => [], single: async () => null,
    insert: async () => 1, update: async () => 1,
};
const sent = [];
const readyPlayer = { id: 1, nickname: "Ready", emit: (event, payload) => sent.push({ id: 1, event, payload }) };
const joiningPlayer = { id: 2, nickname: "Joining", emit: (event, payload) => sent.push({ id: 2, event, payload }) };
const core = {
    sessions: { get: () => null, all: () => [{ player: readyPlayer, playerId: 1 }] },
    groups: { effective: async () => [] },
};
const ui = { notify: () => true, input: async () => null, context: async () => null, close: () => true };
const banking = { transactions: { pending: async () => [] } };
const spells = { catalog: { get: () => null, list: () => [] }, grants: { list: async () => [], grant: async () => false, revoke: async () => false } };
const characters = { appearance: { getTransmog: async () => "", listTransmogs: () => [], setTransmog: async () => true, clearTransmog: async () => true } };
const environmentState = { weather: "Clear", hour: 9, minute: 0, second: 0, day: 1, month: 9, year: 0, season: 2, timeScale: 1, revision: 1 };
const world = {
    environment: {
        baseline: () => ({ weather: "Clear", time: { hour: 9, minute: 0, second: 0, scale: 1 }, date: { day: 1, month: 9, year: 0 }, season: "autumn" }),
        state: () => ({ ...environmentState }), reset: () => ({ ...environmentState }),
        setWeather: () => true, setTime: () => true, setDate: () => true, setSeason: () => true, setTimeScale: () => true,
    },
};

global.Exports = { register: (name, value) => exportsSeen.set(name, value) };
global.Imports = {
    get(name) {
        if (name === "hmp-mysql") return database;
        if (name === "hmp-core") return core;
        if (name === "hmp-ui") return ui;
        if (name === "hmp-inventory") return { inventory: {} };
        if (name === "hmp-characters") return characters;
        if (name === "hmp-banking") return banking;
        if (name === "hmp-jobs") return { employment: {} };
        if (name === "hmp-spells") return spells;
        if (name === "hmp-world") return world;
        if (name === "hmp-lib") return {
            logger: { create: () => logger },
            config: { load: (_path, options) => ({ ...options.defaults, silenceAtStart: true, silenceCommand: "ambience" }), env: { boolean: (_value, fallback) => fallback } },
            command: { createRouter: () => ({ register(name) { registered.push(name); }, handle() {} }) },
        };
        throw new Error(`Unexpected import ${name}`);
    },
};
global.Events = { on: (name, handler) => handlers.set(name, handler) };
global.PlayerManager = { getAll: () => [readyPlayer, joiningPlayer], getById: () => null };
delete process.env.HMP_ADMIN_BOOTSTRAP_SECRET;
delete process.env.HMP_ADMIN_SILENCE_COMMAND;

require(path.resolve(__dirname, "..", "dist", "server.js"));

assert.deepStrictEqual([...exportsSeen.keys()], ["permissions", "players", "actions", "moderation", "audit", "noclip", "status", "ui"]);
assert.strictEqual(exportsSeen.get("noclip").isActive(1), false);
assert.ok(handlers.has("hmp:session:ready"));
assert.ok(handlers.has("hmp:session:ended"));
assert.ok(handlers.has("hmp:groups:changed"));
assert.ok(handlers.has("playerDisconnect"));
assert.ok(handlers.has("playerTeleportComplete"));
assert.ok(handlers.has("playerMapTravelComplete"));
assert.ok(handlers.has("playerHoldEnded"));
assert.ok(handlers.has("playerMoveEnded"));
handlers.get("playerMoveEnded")({ id: 9, nickname: "Elsewhere" }, "rp-escort#1", "arrived");
assert.ok(handlers.has("chatCommand"));
assert.deepStrictEqual(registered, ["admin", "ambience"], "the silence command is registered under its configured name");
assert.ok(handlers.has("resourceStart"));
assert.ok(handlers.has("resourceStop"));
const clientHandlers = new Map();
const intervals = [];
const keys = new Set();
const positions = [];
const visibility = [];
const input = [];
let collision = true;
const fallResets = [];
global.Events = { on: (name, handler) => clientHandlers.set(name, handler) };
global.setInterval = (callback, ms) => { intervals.push({ callback, ms }); return intervals.length; };
global.clearInterval = () => {};
const realSetTimeout = global.setTimeout;
const realClearTimeout = global.clearTimeout;
const timeouts = [];
global.setTimeout = (callback, ms) => { const timer = { callback, ms, cleared: false }; timeouts.push(timer); return timer; };
global.clearTimeout = (timer) => { if (timer) timer.cleared = true; };
let invulnerable = false;
global.Key = { isDown: (key) => keys.has(key) };
const notices = [];
global.Game = { areControlsLocked: () => false, notify: (message) => { notices.push(message); } };
global.Camera = { capture: () => ({ rotation: { pitch: 0, yaw: 0, roll: 0 } }) };
global.LocalPlayer = {
    getPosition: () => ({ x: 0, y: 0, z: 0 }),
    setPosition: (x, y, z) => { positions.push({ x, y, z }); return true; },
    setCollision: (enabled) => { collision = enabled; return true; },
    clearVelocity: () => true,
    resetFall: () => { fallResets.push({ collision }); return true; },
    getControlRotation: () => ({ pitch: 0, yaw: 0, roll: 0 }),
    setVisibility: (visible) => { visibility.push(visible); return true; },
    stopPlayerInput: () => { input.push("stop"); return true; },
    restorePlayerInput: () => { input.push("restore"); return true; },
    stateInfo: { setInvulnerableToDamage: (value) => { invulnerable = value; return true; } },
};
require(path.resolve(__dirname, "..", "dist", "client.js"));
assert.ok(clientHandlers.has("hmp-admin:noclip"));
assert.ok(clientHandlers.has("hmp-admin:freeze"));
assert.ok(clientHandlers.has("resourceStop"));
clientHandlers.get("hmp-admin:warning")(JSON.stringify({ id: 7, reason: "Language" }));
assert.deepStrictEqual(notices.splice(0), ["Staff warning: Language"], "a warning reaches the player it is for");
clientHandlers.get("hmp-admin:noclip")(JSON.stringify({ enabled: false }));
assert.deepStrictEqual(fallResets, [], "a disable outside no-clip leaves the game's fall alone");
clientHandlers.get("hmp-admin:freeze")(JSON.stringify({ frozen: false }));
assert.deepStrictEqual(input, [], "an unfrozen client leaves another resource's input stop alone");
clientHandlers.get("hmp-admin:freeze")(JSON.stringify({ frozen: true }));
clientHandlers.get("hmp-admin:freeze")(JSON.stringify({ frozen: false }));
clientHandlers.get("hmp-admin:freeze")(JSON.stringify({ frozen: false }));
assert.deepStrictEqual(input, ["stop", "restore"]);
clientHandlers.get("hmp-admin:freeze")(JSON.stringify({ frozen: true }));
const movement = { forward: "w", back: "s", left: "a", right: "d", up: "space", down: "ctrl", boost: "shift", slow: "alt" };
function flyOneTick(held, options = {}) {
    clientHandlers.get("hmp-admin:noclip")(JSON.stringify({ enabled: true, speed: 1000, boost: 3, slow: 0.25, tickMs: 10, movement, ...options }));
    keys.clear();
    for (const key of held) keys.add(key);
    intervals.at(-1).callback();
    return positions.at(-1).x;
}
assert.strictEqual(flyOneTick(["w"]), 10);
assert.strictEqual(flyOneTick(["w", "shift"]), 30);
assert.strictEqual(flyOneTick(["w", "alt"]), 2.5);
assert.strictEqual(flyOneTick(["w", "shift", "alt"]), 2.5);
clientHandlers.get("hmp-admin:noclip")(JSON.stringify({ enabled: false }));
assert.deepStrictEqual(visibility, [], "local hiding is opt-in");
flyOneTick([], { hideLocal: true });
assert.deepStrictEqual(visibility, [false]);
clientHandlers.get("hmp-admin:noclip")(JSON.stringify({ enabled: false }));
assert.deepStrictEqual(visibility, [false, true]);
flyOneTick([], { hideLocal: true });
clientHandlers.get("resourceStop")("hmp-admin");
assert.deepStrictEqual(visibility, [false, true, false, true]);
assert.deepStrictEqual(input, ["stop", "restore", "stop", "restore"], "stopping the resource restores a frozen client's input");
assert.deepStrictEqual(fallResets, [{ collision: false }, { collision: false }, { collision: false }], "every way out of no-clip resets the fall before collision returns");
assert.strictEqual(collision, true);
const shown = [];
global.LocalPlayer.setVisible = (visible) => { shown.push(visible); return true; };
flyOneTick([], { hideLocal: true });
clientHandlers.get("hmp-admin:noclip")(JSON.stringify({ enabled: false }));
assert.deepStrictEqual(shown, [false, true], "an ArcaneMP 1.16 host hides the admin with setVisible");
assert.strictEqual(visibility.length, 4, "the deprecated setVisibility is left alone when setVisible exists");
delete global.LocalPlayer.setVisible;

const lastTimeout = (ms) => timeouts.filter((timer) => timer.ms === ms).at(-1);
function leaveNoclip() {
    flyOneTick([]);
    const before = intervals.length;
    clientHandlers.get("hmp-admin:noclip")(JSON.stringify({ enabled: false }));
    assert.strictEqual(invulnerable, true, "leaving no-clip keeps the fall protection");
    return before;
}
let before = leaveNoclip();
assert.strictEqual(intervals.length, before + 1, "a host before ArcaneMP 1.17 polls the height");
for (let tick = 0; tick < 6; tick++) intervals.at(-1).callback();
assert.strictEqual(invulnerable, false, "a height held still ends the protection");
leaveNoclip();
lastTimeout(10000).callback();
assert.strictEqual(invulnerable, false, "the protection never outlasts 10 s");

let inAir = true;
global.LocalPlayer.isInAir = () => inAir;
before = leaveNoclip();
assert.strictEqual(intervals.length, before, "an ArcaneMP 1.17 host does not poll the height");
lastTimeout(250).callback();
assert.strictEqual(intervals.length, before, "a player in the air waits for the landing");
assert.strictEqual(invulnerable, true);
let height = 0;
global.LocalPlayer.getPosition = () => ({ x: 0, y: 0, z: height });
clientHandlers.get("localLanded")({ fallCm: 1200 });
assert.strictEqual(invulnerable, true, "localLanded keeps the protection while the height settles");
assert.strictEqual(intervals.length, before + 1, "and watches the height from the landing");
// Off the ledge and down a cliff: the height keeps changing, so the protection holds through the second landing.
for (let tick = 0; tick < 8; tick++) { height -= 300; intervals.at(-1).callback(); }
assert.strictEqual(invulnerable, true, "a fall right after the landing stays protected");
clientHandlers.get("localLanded")({ fallCm: 2400 });
assert.strictEqual(intervals.length, before + 1, "a second landing watches with the same timer");
for (let tick = 0; tick < 6; tick++) intervals.at(-1).callback();
assert.strictEqual(invulnerable, false, "a height held still after the landing ends the protection");
assert.ok(lastTimeout(10000).cleared && lastTimeout(250).cleared === false, "the end clears the cap");
global.LocalPlayer.getPosition = () => ({ x: 0, y: 0, z: 0 });
before = leaveNoclip();
clientHandlers.get("localLanded")({ fallCm: 100 });
lastTimeout(250).callback();
assert.strictEqual(intervals.length, before + 1, "a landing before the first check starts one watch, not two");
lastTimeout(10000).callback();
assert.strictEqual(invulnerable, false);
inAir = false;
before = leaveNoclip();
lastTimeout(250).callback();
assert.strictEqual(intervals.length, before + 1, "a player not in the air, mounted or in an animal form is watched by height");
for (let tick = 0; tick < 6; tick++) intervals.at(-1).callback();
assert.strictEqual(invulnerable, false);
flyOneTick([]);
clientHandlers.get("localLanded")({ fallCm: 0 });
assert.strictEqual(invulnerable, true, "a landing outside the watch leaves no-clip's protection alone");
clientHandlers.get("hmp-admin:noclip")(JSON.stringify({ enabled: false }));
clientHandlers.get("resourceStop")("hmp-admin");
assert.strictEqual(invulnerable, false);
delete global.LocalPlayer.isInAir;

let stopAlls = 0;
global.Audio = { stopAll: () => { stopAlls++; return true; } };
const silenceMode = (enabled) => clientHandlers.get("hmp-admin:silence-mode")(JSON.stringify({ enabled }));
const enterRegion = (region) => clientHandlers.get("playerRegionChanged")(region);
assert.ok(clientHandlers.has("hmp-admin:silence"));
assert.ok(clientHandlers.has("hmp-admin:silence-mode"));
assert.ok(clientHandlers.has("playerRegionChanged"));
const timersBefore = intervals.length;
clientHandlers.get("hmp-admin:silence")("{}");
assert.strictEqual(stopAlls, 1);
enterRegion("HOG_GreatHall");
assert.strictEqual(stopAlls, 1, "a one-off stop leaves later rooms alone");
silenceMode(true);
silenceMode(true);
assert.strictEqual(stopAlls, 2, "silence mode stops the sounds once when it starts");
enterRegion("HOG_GreatHall");
assert.strictEqual(stopAlls, 3, "each room the player enters is silenced as its ambience starts");
assert.strictEqual(intervals.length, timersBefore, "silence mode never stops sounds on a timer, so the player's own sounds keep playing");
silenceMode(false);
enterRegion("HOG_Courtyard");
assert.strictEqual(stopAlls, 3, "turning silence mode off lets the game's ambience play again");
silenceMode(true);
clientHandlers.get("resourceStop")("hmp-admin");
enterRegion("HOG_GreatHall");
assert.strictEqual(stopAlls, 4, "stopping the resource ends silence mode");

global.setTimeout = realSetTimeout;
global.clearTimeout = realClearTimeout;

void (async () => {
    await handlers.get("resourceStart")("hmp-admin");
    assert.strictEqual(exportsSeen.get("status")().state, "ready");
    assert.strictEqual(exportsSeen.get("status")().bootstrapEnabled, false);
    assert.strictEqual(exportsSeen.get("status")().activeNoclip, 0);
    assert.deepStrictEqual(sent, [{ id: 1, event: "hmp-admin:silence-mode", payload: JSON.stringify({ enabled: true }) }], "a start with silenceAtStart sends the mode to every ready session, and to nobody still joining");
    assert.strictEqual(exportsSeen.get("status")().silenceMuting, false, "a host without Audio.setMutedEvents falls back to the clients");

    let accountId = 20, selected = null;
    core.sessions.get = (player) => ({
        player, playerId: player.id, account: { id: player.id === 1 ? 10 : accountId },
        principal: { trust: "verified" }, character: player.id === 1 ? null : selected,
    });
    core.groups.effective = async () => [{ key: "admin", grade: 1 }];
    for (const change of ["account", "character"]) {
        const menus = [], notices = [];
        const replies = ["players", "player:2", null];
        ui.context = async (_player, menu) => {
            menus.push(menu.title);
            if (menu.title === "Connected players") {
                if (change === "account") accountId++;
                else selected = { id: 501, name: "Poppy" };
            }
            return replies.shift() ?? null;
        };
        ui.notify = (_player, notice) => notices.push(notice.description);
        await exportsSeen.get("ui").open(readyPlayer);
        assert.strictEqual(menus.includes("Player administration"), change === "character");
        if (change === "account") assert.match(notices.at(-1), /no longer Joining/);
        else assert.deepStrictEqual(notices, []);
    }

    // An ArcaneMP 1.16 host mutes the configured events on every client instead, and they are unmuted on stop.
    let muted = ["other_resource_event"];
    global.Audio = {
        stopAll() {},
        get mutedEvents() { return [...muted]; },
        setMutedEvents(events) { muted = [...new Set(events.map((event) => event.toLowerCase()))]; return [...muted]; },
    };
    assert.strictEqual(exportsSeen.get("status")().silenceMuting, true);
    await handlers.get("resourceStart")("hmp-admin");
    assert.strictEqual(muted.length, 17, "the sixteen default events join the host's list");
    assert.ok(muted.includes("amb_2d_hogwarts_lerp_location_loop_start"));
    assert.strictEqual(sent.length, 1, "no client is asked to stop its sounds");
    handlers.get("resourceStop")("hmp-admin");
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepStrictEqual(muted, ["other_resource_event"]);
    console.log("hmp-admin bundle contract passed");
})().catch((error) => { console.error(error); process.exitCode = 1; });
