const assert = require("node:assert");
const path = require("node:path");

const serverExports = new Map();
const serverHandlers = new Map();
const commands = new Map();
const logger = { info() {}, warn() {}, error() {}, debug() {} };
const sent = [];
const player = { id: 1, nickname: "Smoke", sendChat() {}, emit: (name, payload) => sent.push([name, payload]) };
const placed = [];
const views = [];
const policies = [];
const emitted = [];
const clientHandlers = new Map();
const database = {
    ready: async () => true, migrate: async () => ({}), update: async () => 1,
    query: async () => [{ lootable_key: "courtyard-chest", character_id: 0, account_id: null, taken_at: Date.now(), respawn_at: null }],
};
const core = { accounts: { getByPlayer: () => ({ id: 1 }) }, characters: { active: () => ({ id: 7 }) }, groups: { has: async () => true, staff: async () => true } };
const lootables = [
    { key: "courtyard-chest", kind: "chest", position: { x: 1, y: 2, z: 3 }, items: [{ itemId: "AshwinderEggs", count: 2 }], scope: "shared", respawnSeconds: 600 },
    { key: "courtyard-eggs", kind: "foragable", position: { x: 4, y: 5, z: 6 }, items: [{ itemId: "AshwinderEggs", count: 1 }], respawnSeconds: 60 },
];
global.Exports = { register: (name, value) => serverExports.set(name, value) };
global.Imports = { get: (name) => {
    if (name === "hmp-mysql") return database;
    if (name === "hmp-core") return core;
    if (name === "hmp-lib") return {
        logger: { create: () => logger },
        config: { load: (_path, options) => ({ ...options.defaults, suppressGameLoot: { chests: true, moonstones: true, foragables: true, pouches: true, coins: false }, lootables }), env: { boolean: (_value, fallback) => fallback } },
        command: { createRouter: () => ({
            register: (name, _options, handler) => commands.set(name, handler),
            handle: async (p, message, command, args) => { const h = commands.get(command); if (!h) return false; await h({ player: p, message, command, invokedAs: command, args, usage: "usage", reply() { return true; } }); return true; },
        }) },
    };
    throw new Error(`Unexpected import ${name}`);
} };
global.PlayerManager = { getAll: () => [player] };
global.Events = {
    on: (name, handler) => serverHandlers.set(name, handler),
    onClient: (name, handler) => clientHandlers.set(name, handler),
    emit: (name, payload) => emitted.push([name, payload]),
};
global.Lootables = {
    place: (kind, x, y, z, yaw, options) => { placed.push({ kind, options }); return placed.length; },
    setItems: () => true,
    setView: (id, p, view) => { views.push({ id, player: p.id, view }); return true; },
    remove: () => true,
};
// An ArcaneMP 1.16 host: no World.suppressLoot, so the game's chests and pouches are refused on each client.
const policy = { moonstones: "native", foragables: "native" };
global.World = { get lootPolicy() { return { ...policy }; }, setLootPolicy: (change) => { policies.push(change); Object.assign(policy, change); return true; } };

require(path.resolve(__dirname, "..", "dist", "server.js"));
assert.deepStrictEqual([...serverExports.keys()], ["lootables", "status"]);
for (const name of ["lootableTaken", "lootSpotTaken", "playerConnect", "hmp:session:ready", "hmp:character:loaded", "hmp:character:unloaded", "resourceStart", "resourceStop", "chatCommand"]) {
    assert.ok(serverHandlers.has(name), `no handler for ${name}`);
}
assert.ok(commands.has("loot"));
assert.ok(clientHandlers.has("hmp-loot:ready"), "the client asks which of the game's loot to refuse");

(async () => {
    serverHandlers.get("resourceStart")("hmp-loot");
    await new Promise((resolve) => setTimeout(resolve, 20));
    const status = serverExports.get("status")();
    assert.strictEqual(status.state, "ready", status.lastError);
    assert.strictEqual(status.lootables, 2);
    assert.deepStrictEqual(policies, [{ moonstones: "suppressed", foragables: "suppressed" }]);
    assert.deepStrictEqual(status.suppressedGameLoot, { chests: true, moonstones: true, foragables: true, pouches: true, coins: false });
    const refuse = JSON.stringify({ refuse: ["chest", "pouch"] });
    assert.deepStrictEqual(sent, [["hmp-loot:world-loot", refuse]], "connected clients are told once startup is done");
    clientHandlers.get("hmp-loot:ready")(player);
    assert.deepStrictEqual(sent.at(-1), ["hmp-loot:world-loot", refuse], "a client that starts later asks and is told");
    assert.deepStrictEqual(placed.map((p) => [p.kind, p.options.mode, p.options.items.length]), [["chest", "shared", 0], ["foragable", "perPlayer", 1]]);
    assert.deepStrictEqual(views.at(-1), { id: 2, player: 1, view: null });
    views.length = 0;
    serverHandlers.get("hmp:session:ready")({ player, playerId: 1 });
    assert.deepStrictEqual(views, [{ id: 2, player: 1, view: null }], "hmp:session:ready carries the session itself");
    serverHandlers.get("hmp:character:loaded")({ session: { player }, character: { id: 7 } });
    assert.strictEqual(views.length, 2, "hmp:character:loaded carries { session, character }");
    serverHandlers.get("lootableTaken")(player, 2, [{ itemId: "AshwinderEggs", count: 1 }]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(serverExports.get("lootables").record("courtyard-eggs", 7));
    const api = serverExports.get("lootables");
    const take = api.record("courtyard-eggs", 7);
    const deletes = [];
    database.update = async (sql, args) => { deletes.push({ sql, args }); return 1; };
    assert.strictEqual(await api.reset("courtyard-eggs", 7), 1);
    assert.strictEqual(api.record("courtyard-eggs", 7), null);
    assert.deepStrictEqual(deletes[0].args, ["courtyard-eggs", 7, take.takenAt, take.respawnAt]);
    assert.match(deletes[0].sql, /taken_at = \? AND respawn_at <=> \?/);
    const shared = api.record("courtyard-chest", null);
    assert.strictEqual(shared.respawnAt, null);
    await api.reset("courtyard-chest");
    assert.deepStrictEqual(deletes[1].args, ["courtyard-chest", 0, shared.takenAt, shared.respawnAt]);
    await serverHandlers.get("chatCommand")(player, "/loot list", "loot", ["list"]);
    serverHandlers.get("lootSpotTaken")(player, "12_34:Horklump_7", [{ itemId: "Horklump", count: 1 }]);
    assert.deepStrictEqual(emitted.map(([name, take]) => [name, take.characterId, take.spotId, take.kind]), [["hmp:loot:spotTaken", 7, "12_34:Horklump_7", null]], "a host without LootSpots names no kind");
    serverHandlers.get("resourceStop")("hmp-loot");
    assert.deepStrictEqual(policies.at(-1), { moonstones: "native", foragables: "native" }, "stop hands back the policy it found");

    // The client: it refuses the kinds the server names, asks again when they change, and refuses nothing once stopped.
    const handlers = new Map();
    const asked = [];
    let refreshes = 0;
    global.Events = { on: (name, handler) => handlers.set(name, handler), emitServer: (name, payload) => asked.push([name, payload]) };
    global.WorldLoot = { refresh: () => { refreshes++; } };
    require(path.resolve(__dirname, "..", "dist", "client.js"));
    assert.deepStrictEqual(asked, [["hmp-loot:ready", "{}"]]);
    const request = (kind) => handlers.get("worldLootRequest")({ kind, actor: "A", class: "C", item: "", count: 0, position: { x: 0, y: 0, z: 0 } });
    assert.strictEqual(request("chest"), true, "nothing is refused before the server says so");
    handlers.get("hmp-loot:world-loot")(JSON.stringify({ refuse: ["chest", "pouch", "item"] }));
    assert.strictEqual(refreshes, 1, "a change asks the game again about loaded loot");
    assert.deepStrictEqual([request("chest"), request("pouch"), request("coins"), request("item"), request("moonstone")], [false, false, true, true, true]);
    handlers.get("hmp-loot:world-loot")(JSON.stringify({ refuse: ["pouch", "chest"] }));
    assert.strictEqual(refreshes, 1, "the same kinds ask nothing again");
    handlers.get("resourceStop")("hmp-loot");
    assert.strictEqual(refreshes, 2);
    assert.strictEqual(request("chest"), true, "a stopped resource refuses nothing");
    handlers.get("hmp-loot:world-loot")(JSON.stringify({ refuse: ["coins"] }));
    assert.deepStrictEqual([request("coins"), request("chest")], [false, true], "loose Knuts are refused only when the server names them");
    delete global.WorldLoot;
    handlers.get("hmp-loot:world-loot")(JSON.stringify({ refuse: ["chest"] }));
    assert.strictEqual(request("chest"), false, "a host without WorldLoot still answers the event");
    console.log("hmp-loot bundle contract passed");
})().catch((error) => { console.error(error); process.exit(1); });
