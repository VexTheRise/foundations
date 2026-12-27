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
let unlockedSpells = ["Spell_Protego", "Spell_Stupefy", "Spell_AimMode", "Spell_Accio"];
const spells = {
    policy: { resolve: async () => ({ policy: { unlockSpells: [...unlockedSpells] } }) },
};
global.Exports = { register: (name, value) => exportsMap.set(name, value) };
global.Imports = { get: (name) => {
    if (name === "hmp-lib") return {
        logger: { create: () => logger },
        config: { load: (_path, options) => ({ ...options.defaults, nativeRequestTimeoutMs: 1000 }), env: { boolean: (_value, fallback) => fallback } },
        player: { find: (name, player) => name === "me" ? player : null },
    };
    if (name === "hmp-mysql") return database;
    if (name === "hmp-core") return core;
    if (name === "hmp-spells") return spells;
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
        ? { character_id: 42, experience_points: 2195, native_level: 5, talent_points: 1, revision: 1, applied_revision: 1, last_synced_at: null, updated_at: null }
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

    // Player /progression buy rejects unmet level and non-tree rewards before a native purchase.
    replies.length = 0;
    const savedProfile = { character_id: 42, experience_points: 2195, native_level: 5, talent_points: 1, revision: 1, applied_revision: 1, created_at: "now", updated_at: "now" };
    const ownedTalents = new Map();
    const origSingle = database.single;
    const origUpdate = database.update;
    const origQuery = database.query;
    database.single = async (sql, params) => {
        if (sql.includes("FROM hmp_progression_profiles")) return { ...savedProfile };
        if (sql.includes("FROM hmp_progression_talents")) return ownedTalents.get(params[1]) || null;
        return null;
    };
    database.query = async (sql) => {
        if (sql.includes("FROM hmp_progression_talents")) return [...ownedTalents.values()];
        return [];
    };
    database.update = async (sql, params) => {
        if (sql.includes("INSERT INTO hmp_progression_talents")) {
            ownedTalents.set(params[1], {
                character_id: params[0], talent_id: params[1], talent_level: params[2], status: params[3],
                acquisition: params[4], actor_character_id: params[5], source_resource: params[6], reason_text: params[7],
                created_at: "now", updated_at: "now",
            });
            return 1;
        }
        if (sql.includes("SET talent_points = talent_points - 1")) {
            savedProfile.talent_points -= 1;
            savedProfile.revision += 1;
            return 1;
        }
        return 1;
    };
    const buyer = {
        id: 12, nickname: "Forger",
        sendChat: (message) => replies.push(message),
        emit(name, raw) {
            if (name === "hmp-progression:request") {
                const req = JSON.parse(raw);
                if (req.operation === "purchase") {
                    clientHandlers.get("hmp-progression:native-result")(buyer, JSON.stringify({ ...req, ok: true }));
                }
            }
        },
    };
    const origSessionsAll = core.sessions.all;
    core.sessions.all = () => [{ player: buyer, character: { id: 42 } }];
    const flush = async () => { for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
    handlers.get("chatCommand")(buyer, "", "progression", ["buy", "Talent_Core_ProtegoBlast"]);
    await flush();
    assert.match(replies.at(-1), /level 22/i, "level 22 talent is unavailable at level 5");
    assert.strictEqual(savedProfile.talent_points, 1);
    assert.strictEqual(ownedTalents.size, 0);

    handlers.get("chatCommand")(buyer, "", "progression", ["buy", "GEN_Inventory_1"]);
    await flush();
    assert.match(replies.at(-1), /unknown|non-purchasable/i, "non-tree challenge rewards cannot be purchased");
    assert.strictEqual(savedProfile.talent_points, 1);

    handlers.get("chatCommand")(buyer, "", "progression", ["buy", "Talent_Spell_Confringo"]);
    await flush();
    assert.match(replies.at(-1), /requires spell 'Spell_Confringo'/i, "missing hmp-spells lock rejects purchase");
    assert.strictEqual(savedProfile.talent_points, 1);

    // Exercise both bundles, keeping the native reply local instead of forwarding it to the server.
    const game = loadClient(null);
    const local = new Set(["Mod_AlreadyKnown"]);
    let points = 1;
    global.Talents = {
        available: () => true, has: (id) => local.has(id), getPoints: () => points, getLevel: () => 1,
        purchase(id) { points--; local.add(id); return true; },
        remove: (id) => local.delete(id),
        addPoints(delta) { points += delta; return true; },
    };
    global.Progression = { setPoints: () => ({ accepted: true }), getPoints: () => 2195, getLevel: () => 5 };
    const emit = buyer.emit;
    buyer.emit = (name, payload) => game.handlers.get(name)?.(payload);
    for (const talent of ["Talent_Core_DodgeFast", "Mod_AlreadyKnown"]) {
        const pending = exportsMap.get("talents").purchase(buyer, talent, { resource: "test" });
        await flush();
        assert.ok(local.has(talent));
        await assert.rejects(pending, /timed out/);
        await flush();
        assert.deepStrictEqual([...local], ["Mod_AlreadyKnown"]);
        assert.strictEqual(points, 1);
        assert.strictEqual(savedProfile.talent_points, 1);
        assert.strictEqual(ownedTalents.size, 0);
    }
    // The game may have accepted a newer purchase or already synchronized its durable grant.
    const native = game.handlers.get("hmp-progression:request");
    const purchase = { operation: "purchase", talentId: "Mod_Pending", requestId: "current" };
    native(purchase);
    native({ ...purchase, operation: "cancelPurchase", requestId: "earlier" });
    assert.ok(local.has(purchase.talentId));
    game.handlers.get("hmp-progression:sync")({
        characterId: 42, revision: 2, experiencePoints: 2195, talentPoints: 0,
        talents: [{ id: purchase.talentId, status: "owned", level: 1 }],
    });
    native({ ...purchase, operation: "cancelPurchase" });
    assert.ok(local.has(purchase.talentId));
    buyer.emit = emit;
    delete global.Talents;
    delete global.Progression;

    handlers.get("chatCommand")(buyer, "", "progression", ["buy", "Talent_Core_DodgeFast"]);
    await flush();
    assert.strictEqual(replies.at(-1), "[progression] Purchased Talent_Core_DodgeFast.");
    assert.strictEqual(savedProfile.talent_points, 0);
    assert.ok(ownedTalents.has("Talent_Core_DodgeFast"));

    savedProfile.talent_points = 1;
    handlers.get("chatCommand")(buyer, "", "progression", ["buy", "Mod_CustomTalent"]);
    await flush();
    assert.ok(ownedTalents.has("Mod_CustomTalent"));
    assert.strictEqual(savedProfile.talent_points, 0);

    core.sessions.all = origSessionsAll;
    database.single = origSingle;
    database.update = origUpdate;
    database.query = origQuery;
}

async function rewardHistory() {
    const original = database.query;
    const calls = [];
    database.query = async (sql, params) => { calls.push({ sql, params }); return []; };
    try {
        const progression = exportsMap.get("progression");
        await progression.history(42);
        await progression.history(42, 200, 3600);
        assert.deepStrictEqual(calls.map((call) => call.params), [[42], [42, 3600]]);
        assert.match(calls[0].sql, /ORDER BY id DESC LIMIT 50/);
        assert.match(calls[1].sql, /LIMIT 200.*UNIX_TIMESTAMP\(created_at\) \+ \? > UNIX_TIMESTAMP\(\)/s);
        await assert.rejects(progression.history(42, 200, -1), /non-negative/);
    } finally {
        database.query = original;
    }
}

commandFailures().then(rewardHistory).then(() => console.log("hmp-progression bundle contract passed")).catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
