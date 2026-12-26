const assert = require("node:assert");
const path = require("node:path");

const exportsMap = new Map();
const handlers = new Map();
const clientHandlers = new Map();
const logger = { info() {}, warn() {}, error() {} };
const database = {
    transaction: async (work) => typeof work === "function" ? work(database) : [],
    migrate: async () => ({ applied: [], skipped: [], currentVersion: 1 }),
    query: async () => [], single: async () => null, scalar: async () => null, insert: async () => 1,
    update: async (sql) => sql.includes("INSERT IGNORE INTO hmp_progression_profiles") ? 1 : 0,
};
const core = {
    characters: { active: () => null }, sessions: { all: () => [] }, groups: { has: async () => true, staff: async () => true },
};
global.Exports = { register: (name, value) => exportsMap.set(name, value) };
global.Imports = { get: (name) => {
    if (name === "hmp-lib") return {
        logger: { create: () => logger },
        config: { load: (_path, options) => options.defaults, env: { boolean: (_value, fallback) => fallback } },
        player: { find: (name, player) => name === "me" ? player : null },
    };
    if (name === "hmp-mysql") return database;
    if (name === "hmp-core") return core;
    throw new Error(`Unexpected import ${name}`);
} };
global.Events = {
    on: (name, handler) => handlers.set(name, handler),
    onClient: (name, handler) => clientHandlers.set(name, handler),
    emit() {},
};
require(path.resolve(__dirname, "..", "dist", "server.js"));
assert.deepStrictEqual([...exportsMap.keys()], ["progression", "talents", "flooFlames", "status"]);
assert.ok(handlers.has("hmp:character:loaded"));
assert.ok(handlers.has("worldReady"));
assert.ok(handlers.has("playerDisconnect"));
assert.ok(handlers.has("playerFastTravelUnlocked"));
assert.ok(handlers.has("playerSaveDataWritten"));
assert.ok(handlers.has("playerBeaconCompleted"));
assert.ok(clientHandlers.has("hmp-progression:native-report"));
assert.ok(clientHandlers.has("hmp-progression:native-result"));
assert.ok(clientHandlers.has("hmp-progression:field-guide-result"));
assert.ok(clientHandlers.has("hmp-progression:field-guide-save"));

const clientBundle = path.resolve(__dirname, "..", "dist", "client.js");
function loadClient(fieldGuide) {
    delete require.cache[clientBundle];
    const loaded = { exports: new Map(), handlers: new Map(), emits: [] };
    global.Exports = { register: (name, value) => loaded.exports.set(name, value) };
    global.Events = {
        on: (name, handler) => loaded.handlers.set(name, handler),
        emitServer: (name, payload) => loaded.emits.push({ name, payload: JSON.parse(payload) }),
    };
    if (fieldGuide) global.FieldGuide = fieldGuide;
    else delete global.FieldGuide;
    require(clientBundle);
    return loaded;
}

// A host without FieldGuide answers the restore as unsupported.
const older = loadClient(null);
older.handlers.get("hmp-progression:field-guide")(JSON.stringify({ characterId: 42, token: 1, restore: false, snapshot: null }));
assert.deepStrictEqual(older.emits, [{ name: "hmp-progression:field-guide-result", payload: { characterId: 42, token: 1, ok: false, unsupported: true } }]);
assert.strictEqual(older.exports.get("clientStatus")().fieldGuide, "unsupported");

const restored = [];
const current = loadClient({ ready: () => true, snapshot: () => null, restore: (value) => { restored.push(value); return { ok: true, mismatches: [], needsTravel: false }; } });
assert.ok(current.handlers.has("fieldGuideCollectionChanged"));
assert.ok(current.handlers.has("fieldGuideChallengeChanged"));
current.handlers.get("hmp-progression:field-guide")(JSON.stringify({ characterId: 42, token: 1, restore: true, snapshot: null }));
assert.deepStrictEqual(restored, [null]);
assert.strictEqual(current.emits[0].payload.ok, true);
current.handlers.get("resourceStop")("hmp-progression");
async function commandFailures() {
    const references = [];
    const replies = [];
    const admin = {
        id: 7, nickname: "Admin",
        sendChat: (message) => replies.push(message),
        emit(name, raw) {
            assert.strictEqual(name, "hmp-progression:request");
            const request = JSON.parse(raw);
            assert.strictEqual(request.operation, "levelBounds");
            clientHandlers.get("hmp-progression:native-result")(admin, JSON.stringify({ ...request, ok: true, bounds: { start: 100 } }));
        },
    };
    core.characters.active = () => ({ id: 42 });
    database.update = async (sql, values) => {
        assert.match(sql, /INSERT IGNORE INTO hmp_progression_rewards/);
        references.push(values[0]);
        throw new Error("lost reply");
    };
    for (const command of ["add", "set", "level"]) {
        handlers.get("chatCommand")(admin, "", "progression", [command, "2"]);
        await new Promise((resolve) => setImmediate(resolve));
        assert.strictEqual(references.length, 1);
        const reference = references.pop();
        assert.ok(reference.startsWith(`progression:command:${command}:`));
        assert.strictEqual(replies.length, 1);
        const message = replies.pop();
        assert.ok(message.includes(reference));
        assert.match(message, /lost reply/);
    }
    // Refused before anything is written, so there is no reference to check.
    for (const [command, value] of [["add", "abc"], ["add", "0"], ["set", "-1"], ["level", "0"], ["level", "abc"]]) {
        handlers.get("chatCommand")(admin, "", "progression", [command, value]);
        await new Promise((resolve) => setImmediate(resolve));
        assert.strictEqual(references.length, 0);
        assert.strictEqual(replies.length, 1);
        assert.doesNotMatch(replies.pop(), /reference/, `/progression ${command} ${value}`);
    }
    core.groups.has = async () => false;
    core.groups.staff = async () => false;
    handlers.get("chatCommand")(admin, "", "progression", ["add", "2"]);
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(references.length, 0);
    assert.deepStrictEqual(replies, ["[progression] You do not have permission to administer progression."]);

    // Malformed native-result payloads from a characterless client must never trigger an unhandledRejection.
    const unhandled = [];
    const onUnhandled = (error) => unhandled.push(error);
    process.on("unhandledRejection", onUnhandled);
    core.characters.active = () => null;
    const guest = { id: 9, emit() {} };
    clientHandlers.get("hmp-progression:native-result")(guest, { requestId: "missing", operation: "purchase" });
    clientHandlers.get("hmp-progression:native-result")(guest, JSON.stringify({ requestId: { toString: null }, operation: "none" }));
    clientHandlers.get("hmp-progression:native-result")(guest, JSON.stringify({ requestId: "missing", operation: { toString: null } }));
    // Even if player.id throws on a disconnected handle matching a real pending request, onClient catches the rejection cleanly.
    const warnings = [];
    const realWarn = logger.warn;
    logger.warn = (message) => warnings.push(message);
    core.characters.active = () => ({ id: 42 });
    const capturedRequests = [];
    const requester = { id: 12, nickname: "Req", emit(name, raw) { if (name === "hmp-progression:request") capturedRequests.push(JSON.parse(raw)); } };
    database.update = async () => 1;
    database.single = async (sql) => sql.includes("hmp_progression_profiles")
        ? { character_id: 42, experience_points: 0, level: 1, talent_points: 1, revision: 1, applied_revision: 1, last_synced_at: null, updated_at: null }
        : null;
    const pendingPurchase = exportsMap.get("talents").purchase(requester, "Talent_Spell_Accio", { resource: "test" });
    for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve));
    const req = capturedRequests.pop();
    assert.ok(req && req.operation === "purchase");
    const brokenHandle = { get id() { throw new Error("Entity handle gone"); }, emit() {} };
    clientHandlers.get("hmp-progression:native-result")(brokenHandle, JSON.stringify({ requestId: req.requestId, operation: "purchase", ok: true }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(warnings.some((message) => message.includes("Native result rejected") && message.includes("Entity handle gone")));
    // Resolve the pending purchase cleanly so no timer remains open.
    clientHandlers.get("hmp-progression:native-result")(requester, JSON.stringify({ requestId: req.requestId, operation: "purchase", ok: false, detail: "cancelled" }));
    await assert.rejects(pendingPurchase, /cancelled/);
    logger.warn = realWarn;
    process.off("unhandledRejection", onUnhandled);
    assert.deepStrictEqual(unhandled, [], "malformed hmp-progression:native-result must not cause unhandledRejection");
}

commandFailures().then(() => console.log("hmp-progression bundle contract passed")).catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
