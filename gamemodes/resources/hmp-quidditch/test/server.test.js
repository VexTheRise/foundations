// Runs the server script against fakes: what a session puts in the world, who may manage it, and the
// live tuning dialog. The game itself is not involved; that is the in-game QA suite's job.
const assert = require("node:assert");
const path = require("node:path");

const CONFIG = require("../quidditch.config.js");
const RING = "/Game/Gameplay/BroomRaces/Blueprints/BP_RaceRing.BP_RaceRing_C";
const SNITCH = "/Game/Levels/WorldEvents/Blueprints/LooseSnitch/BP_Loose_Snitch.BP_Loose_Snitch_C";

const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve)); };

// ---------------------------------------------------------------- world objects
const objects = new Map();
let nextId = 100;
global.WorldObject = {
    create(key, model, opts) {
        const state = new Map();
        const object = {
            id: nextId++, key, model, opts, ownerId: 0,
            position: { x: opts.x, y: opts.y, z: opts.z },
            state: { set: (k, v) => { state.set(k, v); return true; }, get: (k) => state.get(k) },
            stateMap: state,
            attachTo: () => true, detach: () => true, setVelocity: () => true, setVirtualWorld() {},
        };
        objects.set(key, object);
        return object;
    },
    destroy: (key) => objects.delete(key),
};
global.Vector3 = class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } };
global.World = { state: { set() {}, remove() {} } };

// ---------------------------------------------------------------- players
const makePlayer = (id, nickname) => ({
    id, nickname, house: "", chats: [], events: [], position: { x: 0, y: 0, z: 0 },
    emit(name, payload) { this.events.push({ name, payload }); }, sendChat(text) { this.chats.push(text); }, teleport: () => 1,
});
const emitted = (player, name) => player.events.filter((e) => e.name === name).map((e) => JSON.parse(e.payload));
const admin = makePlayer(1, "Admin");
const guest = makePlayer(2, "Guest");
let online = [admin, guest];
global.PlayerManager = { getAll: () => online, getById: (id) => online.find((p) => p.id === id) || null };

// ---------------------------------------------------------------- foundations
const logger = { info() {}, warn() {}, error() {}, debug() {} };
const markers = new Map();
const uiAnswers = [];
let inputCall = null;
let contextCalls = 0;
let activityDefinition = null;
const services = {
    "hmp-lib": { logger: { create: () => logger }, input: { shortcuts: { register: () => () => true }, cleanup() {} } },
    "hmp-core": {
        characters: { active: () => null },
        metadata: { getCharacter: async () => ({}), setCharacter: async () => ({}) },
        groups: { has: async (player, key, grade) => key === "admin" && grade === 1 && (player.id ?? player) === admin.id },
    },
    "hmp-activities": {
        definitions: { register: (definition) => { activityDefinition = definition; return async () => 0; } },
        sessions: {
            create: async () => ({ id: "activity-1", participants: [] }), get: () => null,
            join: async () => ({}), start: async () => ({}), complete: async () => ({}), cancel: async () => ({}),
        },
        status: () => ({ state: "ready" }),
    },
    "hmp-ui": {
        notify() {}, close() {},
        context: async () => { contextCalls++; return uiAnswers.shift() ?? null; },
        input: (player, dialog, options) => new Promise((resolve) => { inputCall = { player, dialog, options, resolve }; }),
    },
    "hmp-houses": { membership: { sync: async () => null }, status: () => ({ state: "ready" }) },
    "hmp-inventory": { native: { list: () => [], give: async () => 1 } },
    "hmp-interact": { register: () => () => true },
    "hmp-audio": { sounds: { playForAll: () => null, playAt: () => null, playForPlayer: () => null, stop: () => true, release: () => 0 } },
    "hmp-blips": { markers: { clear: () => 0, upsert: async (marker) => { markers.set(marker.id, marker); return marker; }, remove: (id) => markers.delete(id) } },
    // A match never changes the server-wide world policy; any call here throws.
    "hmp-world": { status: () => ({ state: "ready" }) },
};

const exportsMap = new Map();
const handlers = new Map();
global.Imports = { get: (name) => services[name] };
global.Exports = { register: (name, value) => exportsMap.set(name, value) };
global.Events = {
    on: (name, handler) => handlers.set(name, handler),
    onClient: (name, handler) => handlers.set(`client:${name}`, handler),
    listenerCount: () => 0,
    emit() {},
};
const intervals = [];
const realSetInterval = global.setInterval;
const realSetTimeout = global.setTimeout;
global.setInterval = (fn, ms) => { intervals.push({ fn, ms }); return { unref() {} }; };
let finishCelebration;
global.setTimeout = (fn, ms) => {
    if (ms === CONFIG.scoring.celebrateMs) finishCelebration = fn;
    return ms > 1000 ? { unref() {} } : realSetTimeout(fn, ms);
};

require(path.resolve(__dirname, "..", "server", "main.js"));
const tickMs = Math.max(20, Math.floor(1000 / (CONFIG.scoring.tickHz || 20)));
const tick = intervals.find((entry) => entry.ms === tickMs).fn;
const start = exportsMap.get("start");
const stop = exportsMap.get("stop");
const chat = (player, ...args) => handlers.get("chatCommand")(player, `/quidditch ${args.join(" ")}`, "quidditch", args);

(async () => {
    // A trip to the pitch can still be waiting on inventory when practice starts.
    const native = services["hmp-inventory"].native;
    const grants = [];
    let finishBroom;
    const pending = new Promise((resolve) => { finishBroom = resolve; });
    native.give = (player, item, count) => {
        grants.push([player.id, item, count]);
        return player === guest ? pending : Promise.resolve(1);
    };
    chat(guest, "pitch");

    // Practice: the quaffle is a physics object, the hoops are race-ring Blueprints, nothing else.
    start(admin, "practice", true);
    await flush();
    assert.deepStrictEqual(grants, [[guest.id, CONFIG.broomItem, 1], [admin.id, CONFIG.broomItem, 1]], "kickoff shares the pending broom");
    assert.strictEqual(emitted(guest, "quidditch:setup").length, 1, "setup did not wait for inventory");
    finishBroom(1);
    await flush();
    native.list = () => [{ itemId: CONFIG.broomItem, count: 1 }];
    chat(guest, "pitch");
    assert.strictEqual(grants.length, 2, "keep the broom already in inventory");
    native.list = () => [];
    native.give = async () => 1;
    const quaffle = objects.get("quidditch:quaffle");
    assert.ok(quaffle, "practice spawned no quaffle");
    assert.strictEqual(quaffle.model, CONFIG.ball.mesh);
    assert.strictEqual(quaffle.opts.physics, true);
    const rings = [...objects.values()].filter((o) => o.model === RING);
    assert.strictEqual(rings.length, CONFIG.pitch.hoopGeometry.heights.length * 2);
    assert.ok(![...objects.values()].some((o) => o.model === SNITCH), "practice released a snitch");
    // Seen from anywhere on the pitch: every object carries the configured draw distance.
    const drawsWrong = () => [...objects.values()].filter((o) => o.opts.drawDistance !== CONFIG.pitch.propDrawDistance).map((o) => o.key);
    assert.deepStrictEqual(drawsWrong(), [], "a practice object missed pitch.propDrawDistance");

    // The scoreboard counts down from the time left, which holds whatever the player's own clock says.
    const board = emitted(admin, "quidditch:scoreboard").at(-1);
    assert.ok(board.remainingMs > 0 && board.remainingMs <= (CONFIG.scoring.matchSeconds || 900) * 1000);
    assert.ok(!("endsAt" in board), "the scoreboard was sent the server's clock time");
    assert.ok(!handlers.has("playerConnect"), "a connecting player has no character to take a house from");

    stop("test");
    await flush();
    assert.strictEqual(objects.size, 0, `stopping left ${[...objects.keys()].join(", ")}`);

    // Snitch hunt: one simulated snitch Blueprint and the configured bludgers.
    start(admin, "snitchHunt", true);
    await flush();
    const snitch = [...objects.values()].find((o) => o.model === SNITCH);
    assert.ok(snitch, "the snitch hunt released no snitch");
    assert.strictEqual(snitch.opts.simulated, true);
    assert.strictEqual([...objects.values()].filter((o) => o.model === CONFIG.bludgers.mesh).length, CONFIG.bludgers.count);
    assert.deepStrictEqual(drawsWrong(), [], "a snitch-hunt object missed pitch.propDrawDistance");

    // The marker follows the snitch its simulator flies, not the server's steering point.
    handlers.get("client:quidditch:snitchCmd")(admin, { blip: true });
    await flush();
    snitch.position = { x: 1234, y: 5678, z: 910 };
    for (let i = 0; i < 10; i++) tick();
    await flush();
    assert.deepStrictEqual(markers.get("snitch")?.position, { x: 1234, y: 5678, z: 910 });
    assert.strictEqual(typeof snitch.stateMap.get("snitch.x"), "number", "the snitch was never steered");

    // Match control: staff only while staff is online, anyone once nobody qualifies.
    handlers.get("client:quidditch:manageStart")(guest, { stop: true });
    await flush();
    assert.ok([...objects.values()].some((o) => o.model === SNITCH), "a guest stopped the match while an admin was online");
    assert.match(guest.chats.at(-1), /admin group/);
    const groups = services["hmp-core"].groups;
    const has = groups.has;
    groups.has = async (player, key, grade) => {
        if ((player.id ?? player) === admin.id) throw new Error("connection lost");
        return has(player, key, grade);
    };
    handlers.get("client:quidditch:manageStart")(guest, { stop: true });
    await flush();
    assert.ok([...objects.values()].some((o) => o.model === SNITCH), "a guest stopped the match when the staff check failed");
    const joining = makePlayer(3, "Joining");
    online = [guest, joining];
    groups.has = async (player, key, grade) => {
        if (player.id === joining.id) throw Object.assign(new Error("not ready"), { code: "HMP_CORE_SESSION_MISSING" });
        return has(player, key, grade);
    };
    handlers.get("client:quidditch:manageStart")(guest, { stop: true });
    await flush();
    assert.strictEqual(objects.size, 0, "a connecting player counted as staff");
    groups.has = has;
    start(admin, "snitchHunt", true);
    await flush();
    assert.ok([...objects.values()].some((o) => o.model === SNITCH));
    online = [guest];
    handlers.get("client:quidditch:manageStart")(guest, { stop: true });
    await flush();
    assert.strictEqual(objects.size, 0, "with no admin online the guest could not stop the match");
    online = [admin, guest];

    // Tuning: a slider applies live and Revert puts it back.
    const before = CONFIG.snitch.catchRadius;
    uiAnswers.push("tune", "snitch");
    await chat(admin, "manager");
    await flush();
    assert.ok(inputCall, "the tuning dialog never opened");
    const field = inputCall.dialog.fields.find((f) => f.name === "catchradius");
    assert.ok(field && field.type === "range", "the snitch tab has no catch-radius slider");
    assert.strictEqual(field.default, before);
    inputCall.options.onChange("catchradius", 1200);
    assert.strictEqual(CONFIG.snitch.catchRadius, 1200, "the slider did not apply live");
    inputCall.resolve(null);
    await flush();
    assert.strictEqual(CONFIG.snitch.catchRadius, before, "Revert did not restore the slider");

    // A call shows each eligible player a card and nothing that takes their screen.
    const contextsBefore = contextCalls;
    exportsMap.get("call")(admin, "match", "gryffindor", "slytherin", true);
    await flush();
    assert.strictEqual(contextCalls, contextsBefore, "calling a match opened a dialog on someone's screen");
    const card = emitted(guest, "quidditch:lobbyCard").at(-1);
    assert.strictEqual(card.title, "Open match");
    assert.strictEqual(card.key, "J");
    assert.strictEqual(card.referee, false);
    assert.ok(card.remainingMs > 0 && card.teams.length === 2);
    assert.strictEqual(emitted(admin, "quidditch:lobbyCard").at(-1).referee, true);

    // The card's key opens the picker, and a pick reaches every card.
    uiAnswers.push("join:gryffindor:seeker");
    handlers.get("client:quidditch:lobbyOpen")(guest);
    await flush();
    assert.strictEqual(contextCalls, contextsBefore + 1, "the key did not open the picker");
    assert.strictEqual(emitted(guest, "quidditch:lobbyCard").at(-1).pick, "Gryffindor Seeker");
    assert.strictEqual(emitted(admin, "quidditch:lobbyCard").at(-1).teams[0].filled, 1, "the referee's card missed the pick");

    // Calling it off takes every card down.
    await chat(admin, "cancel");
    await flush();
    assert.deepStrictEqual(emitted(guest, "quidditch:lobbyCard").at(-1), { closed: true });
    assert.strictEqual(contextCalls, contextsBefore + 1, "calling off opened a dialog");

    // While a match is called, every way of starting starts that match with the sides people picked.
    const status = exportsMap.get("status");
    const callMatch = async (pick) => {
        exportsMap.get("call")(admin, "match", "gryffindor", "slytherin", true);
        await flush();
        if (!pick) return;
        uiAnswers.push("join:slytherin:keeper");
        handlers.get("client:quidditch:lobbyOpen")(guest);
        await flush();
    };
    const calledMatchStarted = (how) => {
        assert.deepStrictEqual([status().state, status().mode, status().players], ["running", "match", 1], `${how} did not start the called match`);
        assert.deepStrictEqual(emitted(guest, "quidditch:lobbyCard").at(-1), { closed: true }, `${how} left the call open`);
    };
    const manage = () => chat(admin, "manager");

    await callMatch(true);
    start(admin, "practice", true);
    await flush();
    calledMatchStarted("the start export");
    stop("test");
    await flush();

    await callMatch(true);
    inputCall = null;
    uiAnswers.push("start");
    await manage();
    await flush();
    assert.strictEqual(inputCall, null, "the manager asked for a mode the called match already has");
    calledMatchStarted("the manager");
    stop("test");
    await flush();

    // A match called while the manager is still choosing a mode.
    uiAnswers.push("start");
    const choosing = manage();
    await flush();
    await callMatch(true);
    inputCall.resolve({ mode: "practice" });
    await choosing;
    await flush();
    calledMatchStarted("a mode chosen before the call");
    stop("test");
    await flush();

    // Nobody picked: nothing starts, and whoever tried is told why.
    await callMatch(false);
    admin.chats = [];
    start(admin, "practice", true);
    await flush();
    assert.strictEqual(status().state, "forming", "an empty lineup started a session");
    assert.deepStrictEqual(admin.chats, ["Nobody has picked a side yet."]);
    await chat(admin, "cancel");
    await flush();

    const finite = (args) => args.every((n) => Number.isFinite(n));
    start(admin, "practice", true);
    await flush();
    const ball = objects.get("quidditch:quaffle");
    const launches = [];
    ball.setVelocity = (...args) => { launches.push(args); return true; };
    admin.position = { x: ball.opts.x, y: ball.opts.y, z: ball.opts.z };
    tick();
    handlers.get("client:quidditch:pickup")(admin);
    const pickupPosition = admin.position;
    admin.position = null;
    tick();
    handlers.get("client:quidditch:throw")(admin, { x: 1, y: 0, z: 0 });
    assert.deepStrictEqual(launches, [], "a throw used a stale position");
    admin.position = pickupPosition;
    tick();
    handlers.get("client:quidditch:throw")(admin, { x: 1 });
    assert.deepStrictEqual(launches, [], "a throw with a partial aim launched the quaffle");
    handlers.get("client:quidditch:throw")(admin, { x: 1, y: 0, z: 0 });
    assert.ok(launches.length === 1 && finite(launches[0]), "a whole aim no longer throws");
    await chat(admin, "role", "keeper");
    handlers.get("client:quidditch:block")(admin, { x: 1, z: NaN });
    assert.strictEqual(launches.length, 2, "the keeper did not clear the ball");
    assert.ok(finite(launches[1]), `a partial aim cleared the ball at ${launches[1]}`);
    stop("test");
    await flush();

    start(admin, "snitchHunt", true);
    await flush();
    const bludgers = [...objects.values()].filter((o) => o.model === CONFIG.bludgers.mesh);
    const home = { ...bludgers[0].position };
    admin.position = { x: home.x + 300, y: home.y, z: home.z };
    guest.position = { x: home.x + 50000, y: home.y, z: home.z };
    tick();
    await chat(admin, "role", "beater");
    handlers.get("client:quidditch:swing")(admin, { x: 1 });
    for (let i = 0; i < 3; i++) tick();
    assert.ok(bludgers.every((o) => finite([o.position.x, o.position.y, o.position.z])), "a bludger flew on NaN");
    const gap = Math.max(...bludgers.map((o) => Math.hypot(o.position.x - admin.position.x, o.position.y - admin.position.y, o.position.z - admin.position.z)));
    assert.ok(gap > 300, `a partial aim left the batted bludger parked at the centre (${Math.round(gap)} from the beater)`);
    stop("test");
    await flush();
    admin.position = guest.position = { x: 0, y: 0, z: 0 };

    start(admin, "snitchHunt", true);
    await flush();
    const prey = [...objects.values()].find((o) => o.model === SNITCH).position;
    const holdTicks = Math.ceil(CONFIG.snitch.catchHoldMs / tickMs);
    admin.events = [];
    guest.events = [];
    admin.position = { ...prey };
    for (let i = 0; i < 5; i++) tick();
    guest.position = { ...prey };
    for (let i = 0; i < holdTicks - 5; i++) tick();
    assert.deepStrictEqual(emitted(guest, "quidditch:snitchCaught"), [], "the Snitch was caught before anyone held it long enough");
    tick();
    assert.deepStrictEqual(emitted(guest, "quidditch:snitchCaught"), [{ by: admin.id }], "a second seeker reset the first one's hold");
    assert.deepStrictEqual([admin, guest].map((p) => emitted(p, "quidditch:catching").length), [1, 1], "a held catch was announced again");
    const previousCelebration = finishCelebration;
    stop("test");
    await flush();
    admin.position = guest.position = { x: 0, y: 0, z: 0 };

    // A missed sample breaks the hold immediately. A fresh position starts a full new hold.
    chat(admin, "bludgers", "0"); // Keep a random knock from interrupting either shot.
    await flush();
    start(admin, "snitchHunt", true);
    chat(admin, "bludgers", String(CONFIG.bludgers.count));
    await flush();
    const target = [...objects.values()].find((o) => o.model === SNITCH).position;
    admin.events = [];
    for (const bad of [null, { ...target, x: NaN }, { ...target, y: Infinity }, { get z() { throw new Error("unavailable"); } }]) {
        admin.position = { ...target };
        for (let i = 0; i < holdTicks; i++) tick();
        admin.position = bad;
        tick();
        tick();
        assert.deepStrictEqual(emitted(admin, "quidditch:snitchCaught"), []);
        assert.deepStrictEqual(emitted(admin, "quidditch:catching").map(event => event.on), [true, false]);
        admin.events = [];
    }
    // The same shot counts before the catch, but not once the catch has decided the match.
    chat(guest, "role", "chaser");
    const matchBall = objects.get("quidditch:quaffle");
    const hoop = [...objects.values()].find((o) => o.model === RING).position;
    const shoot = () => {
        handlers.get("client:quidditch:pickup")(guest);
        const from = guest.position;
        handlers.get("client:quidditch:throw")(guest, { x: hoop.x - from.x, y: hoop.y - from.y, z: hoop.z - from.z });
        matchBall.position = { ...hoop };
        tick();
    };
    guest.position = { ...matchBall.position };
    tick();
    shoot();
    assert.strictEqual(emitted(admin, "quidditch:goal").length, 1);
    guest.position = { x: 0, y: 0, z: 0 };
    admin.position = { ...target };
    for (let i = 0; i < holdTicks - 1; i++) tick();
    guest.position = { ...matchBall.position };
    tick();
    assert.deepStrictEqual(emitted(admin, "quidditch:snitchCaught"), []);
    shoot();
    assert.deepStrictEqual(emitted(admin, "quidditch:snitchCaught"), [{ by: admin.id }]);
    assert.strictEqual(emitted(admin, "quidditch:ballThrow").length, 2);
    assert.strictEqual(emitted(admin, "quidditch:goal").length, 1, "a goal landed after the final score");

    // The first match was stopped during its celebration. Its timer cannot close the next one.
    const completed = [];
    const sessions = services["hmp-activities"].sessions;
    sessions.complete = async (id, result) => { completed.push({ id, result }); };
    previousCelebration();
    assert.strictEqual(exportsMap.get("status")().state, "ending", "the old timer ended the new match");

    // Losing a seat after the catch cannot change the results already shown to both players.
    const shown = emitted(admin, "quidditch:results").at(-1);
    assert.strictEqual(shown.players[0].name, admin.nickname);
    assert.strictEqual(shown.players[0].snitch, 1);
    assert.strictEqual(shown.players[1].goals, 1);
    handlers.get("playerDisconnect")(admin);
    assert.strictEqual(exportsMap.get("status")().players, 1);
    chat(guest, "results");
    await flush();
    assert.deepStrictEqual(emitted(guest, "quidditch:results").at(-1), { ...shown, afterMs: 200 });
    finishCelebration();
    await flush();
    assert.deepStrictEqual(completed, [{ id: "activity-1", result: shown }]);
    assert.strictEqual(exportsMap.get("status")().state, "idle");
    admin.position = guest.position = { x: 0, y: 0, z: 0 };

    // The activity queue can still be creating the first match when the next one takes the pitch.
    const calls = [];
    let release;
    sessions.create = async () => {
        calls.push("create");
        if (calls.length === 1) return new Promise((resolve) => { release = resolve; });
        return { id: "next" };
    };
    sessions.get = () => ({ participants: [{ playerId: admin.id }] });
    sessions.join = async (player, id) => { calls.push(`join ${id}`); };
    sessions.start = async (id) => { calls.push(`start ${id}`); };
    sessions.cancel = async (id) => { calls.push(`cancel ${id}`); };
    start(admin, "practice");
    await flush();
    stop("manager");
    start(admin, "practice");
    release({ id: "old" });
    await flush();
    assert.deepStrictEqual(calls, ["create", "cancel old", "create", "join next", "start next"]);
    assert.strictEqual(exportsMap.get("status")().activitySessionId, "next");
    stop("manager");
    await flush();
    assert.strictEqual(calls.at(-1), "cancel next");

    // If the match ends during seating, endSession already owns the cancellation.
    calls.length = 0;
    sessions.create = async () => ({ id: "seating" });
    sessions.join = () => new Promise((resolve) => { release = resolve; });
    start(admin, "practice");
    await flush();
    stop("manager");
    release();
    await flush();
    assert.deepStrictEqual(calls, ["cancel seating"]);

    // Somebody who leaves while the activity is still being created is not joined to it.
    calls.length = 0;
    sessions.create = () => new Promise((resolve) => { release = resolve; });
    sessions.get = () => ({ participants: [{ playerId: admin.id }] });
    sessions.join = async (player, id) => { calls.push(`join ${player.nickname} ${id}`); };
    const late = makePlayer(3, "Late");
    online = [admin, guest, late];
    start(admin, "practice");
    await flush();
    online = [admin, late];
    handlers.get("playerDisconnect")(guest);
    // As on the host, nothing can be read off a player who left.
    const guestId = guest.id;
    Object.defineProperty(guest, "id", { configurable: true, get() { throw new Error("Entity handle '2' is not valid!"); } });
    release({ id: "created" });
    await flush();
    assert.deepStrictEqual(calls, ["join Late created", "start created"]);
    Object.defineProperty(guest, "id", { configurable: true, writable: true, value: guestId });
    stop("manager");
    await flush();
    online = [admin, guest];

    // Only Quidditch starts the activity of its own match: started through /activities, it would close the lobby
    // without a match.
    sessions.create = async () => ({ id: "called" });
    const mayStart = (id, resource) => activityDefinition.canStart({ session: { id }, resource });
    exportsMap.get("call")(admin, "match", "gryffindor", "slytherin", true);
    await flush();
    assert.strictEqual(mayStart("called"), "Use /quidditch start to start this match");
    assert.strictEqual(mayStart("called", "hmp-quidditch"), true);
    assert.strictEqual(mayStart("other"), true, "a session of somebody else's is left alone");

    // The players of a match with short sides are told so, once they are seated.
    uiAnswers.push("join:gryffindor:seeker");
    handlers.get("client:quidditch:lobbyOpen")(guest);
    await flush();
    guest.chats = [];
    start(admin);
    await flush();
    assert.strictEqual(exportsMap.get("status")().state, "running");
    assert.strictEqual(guest.chats.filter((text) => text.startsWith("Short sides")).length, 1, "nobody was told the sides are short");
    assert.strictEqual(typeof mayStart("called"), "string", "the match's activity can still be starting");
    stop("manager");
    await flush();
    assert.strictEqual(mayStart("called"), true);

    // A failed grant can be retried, even when the inventory resource throws before returning a promise.
    for (const sync of [true, false]) {
        let attempts = 0;
        native.give = () => {
            if (++attempts > 1) return Promise.resolve(1);
            if (sync) throw new Error("inventory unavailable");
            return Promise.reject(new Error("inventory unavailable"));
        };
        chat(guest, "pitch");
        await flush();
        chat(guest, "pitch");
        await flush();
        assert.strictEqual(attempts, 2);
    }

    // A late callback from a disconnected player must leave the replacement's grant alone.
    const waiting = [];
    native.give = () => new Promise((resolve) => waiting.push(resolve));
    const former = makePlayer(9, "Former");
    const current = makePlayer(9, "Current");
    chat(former, "pitch");
    handlers.get("playerDisconnect")(former);
    chat(current, "pitch");
    assert.strictEqual(waiting.length, 2, "a reused player id can receive a broom");
    waiting[0](1);
    await flush();
    chat(current, "pitch");
    assert.strictEqual(waiting.length, 2, "the replacement is still waiting");
    handlers.get("hmp:character:unloaded")({ session: { playerId: current.id } });
    chat(current, "pitch");
    assert.strictEqual(waiting.length, 3, "the next character can receive a broom");
    waiting[1](1);
    await flush();
    chat(current, "pitch");
    assert.strictEqual(waiting.length, 3, "the new character is still waiting");
    handlers.get("hmp:session:ended")({ playerId: current.id });
    chat(current, "pitch");
    assert.strictEqual(waiting.length, 4, "a new session is not blocked");
    waiting[2](1);
    waiting[3](1);
    await flush();
    native.give = async () => 1;

    // A rejection nothing handles stops the resource on the host, and ends this test.
    handlers.get("client:quidditch:manageStart")(admin, JSON.stringify({ mode: { toString: null } }));
    handlers.get("client:quidditch:snitchCmd")(admin, "null");
    await flush();

    handlers.get("resourceStop")("hmp-quidditch");
    global.setInterval = realSetInterval;
    global.setTimeout = realSetTimeout;
    console.log("hmp-quidditch server behaviour passed");
})().catch((error) => { console.error(error); process.exit(1); });
