const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const exportsSeen = new Map();
const handlers = new Map();
const logger = { info() {}, warn() {}, error() {}, debug() {} };
const registeredInteractions = new Map();
let inserts = 0;
let ledger = null;
let contextQueue = [];
let inputQueue = [];
let onAlert = null;
const database = {
    transaction: async (work) => typeof work === "function" ? work(database) : [],
    migrate: async () => ({ applied: [], skipped: [1], currentVersion: 1 }),
    update: async (sql, args) => {
        if (sql.includes("INSERT IGNORE INTO hmp_shop_transactions")) {
            inserts++;
            const [reference_id, character_id, shop_id, offer_id, item_name, direction, quantity, unit_price, total_price, currency_id] = args;
            ledger = { id: inserts, reference_id, character_id, shop_id, offer_id, item_name, direction, quantity, unit_price, total_price, currency_id, status: "pending" };
        }
        if (sql.includes("UPDATE hmp_shop_transactions SET status")) ledger.status = args[0];
        return 1;
    },
    query: async () => [],
    single: async (_sql, [reference]) => ledger?.reference_id === reference ? ledger : null,
    scalar: async () => null,
};
const inventory = {
    items: { get: (name) => ["native:galleons", "potion"].includes(name) ? { name, label: name === "native:galleons" ? "Galleons" : "Potion" } : null },
    inventory: { count: async (_p, name) => name === "native:galleons" ? 100 : 1, has: async () => true, add: async (_player, _name, amount) => amount, remove: async (_player, _name, amount) => amount },
};
global.Exports = { register: (name, value) => exportsSeen.set(name, value) };
global.Imports = { get: (name) => {
    if (name === "hmp-lib") return {
        position: { within: ({ position: p }, q, radius) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) <= radius },
        logger: { create: () => logger }, config: { load: () => ({ shops: [{ id: "configured", label: "Configured", offers: [{ id: "coins", item: "native:galleons", buyPrice: 1 }] }] }) } };
    if (name === "hmp-mysql") return database;
    if (name === "hmp-core") return { characters: { active: () => ({ id: 1 }) }, groups: { has: async () => true } };
    if (name === "hmp-inventory") return inventory;
    if (name === "hmp-interact") return { register: (def) => { registeredInteractions.set(def.id, def); return () => registeredInteractions.delete(def.id); } };
    if (name === "hmp-ui") return { notify: () => true, context: async () => contextQueue.shift() ?? null, input: async () => inputQueue.shift() ?? null, alert: async () => onAlert ? onAlert() : null };
    throw new Error(`Unexpected import ${name}`);
} };
global.Events = { on: (name, handler) => handlers.set(name, handler), emit() {} };

require(path.resolve(__dirname, "..", "dist", "server.js"));
assert.deepStrictEqual([...exportsSeen.keys()], ["shops", "currencies", "transactions", "stock", "status"]);
assert.ok(handlers.has("hmp:character:unloading"));
assert.ok(handlers.has("playerDisconnect"));
assert.ok(handlers.has("resourceStop"));
assert.strictEqual(exportsSeen.get("currencies").get("galleons").label, "Galleons");
const clientSource = fs.readFileSync(path.resolve(__dirname, "..", "dist", "client.js"), "utf8");
assert.ok(clientSource.includes("client dependency shim ready"));
async function failedStart() {
    const errors = [];
    logger.error = (message) => errors.push(message);
    const migrate = database.migrate;
    database.migrate = async () => {
        database.migrate = migrate;
        throw new Error("connection lost");
    };
    await handlers.get("resourceStart")("hmp-shops");
    assert.ok(errors.some((message) => /retry.*connection lost/.test(message)));
    assert.ok(exportsSeen.get("shops").get("configured"), "a failed start skipped the configured shops");
}

async function proximityCheck() {
    const dispose = exportsSeen.get("shops").register({
        id: "counter",
        resource: "smoke",
        label: "Counter",
        interaction: { position: { x: 0, y: 0, z: 0 }, radius: 250 },
        offers: [{ id: "potion", item: "potion", buyPrice: 10, stock: null, maxQuantity: 5 }],
    });
    const interaction = registeredInteractions.get("shop:counter");
    assert.ok(interaction);

    // Simulate a stale cross-isolate player snapshot passed by hmp-interact while PlayerManager holds the live player.
    const livePlayer = { id: 4, nickname: "Walker", connected: true, position: { x: 0, y: 0, z: 0 }, virtualWorld: 0, emit() {} };
    const staleSnapshot = { id: 4, nickname: "Walker", connected: true, position: { x: 0, y: 0, z: 0 }, virtualWorld: 0, emit() {} };
    let managed = livePlayer;
    global.PlayerManager = { getById: (id) => (id === 4 ? managed : null), getAll: () => (managed ? [managed] : []) };

    // Confirm a normal purchase first so an unused or broken ledger stub fails the test.
    contextQueue = ["potion", "buy"];
    inputQueue = [{ quantity: 1 }];
    onAlert = () => "confirm";
    assert.strictEqual((await interaction.handler({ player: staleSnapshot }))?.status, "completed");
    assert.strictEqual(inserts, 1);

    // Live player walks out of radius while staleSnapshot stays at (0, 0, 0).
    contextQueue = ["potion", "buy"];
    inputQueue = [{ quantity: 1 }];
    onAlert = () => { livePlayer.position = { x: 800, y: 0, z: 0 }; return "confirm"; };
    const insertsBefore = inserts;
    const cancelled = await interaction.handler({ player: staleSnapshot });
    assert.strictEqual(inserts, insertsBefore, "leaving range must cancel before writing to the ledger");
    assert.strictEqual(cancelled, null);

    // Live player switches virtualWorld while staleSnapshot still reports world 0.
    livePlayer.position = { x: 0, y: 0, z: 0 };
    contextQueue = ["potion", "buy"];
    inputQueue = [{ quantity: 1 }];
    onAlert = () => { livePlayer.virtualWorld = 5; return "confirm"; };
    assert.strictEqual(await interaction.handler({ player: staleSnapshot }), null);
    assert.strictEqual(inserts, insertsBefore, "world change on live PlayerManager handle cancels");

    // Live player leaves PlayerManager before playerDisconnect fires.
    livePlayer.virtualWorld = 0;
    contextQueue = ["potion", "buy"];
    inputQueue = [{ quantity: 1 }];
    onAlert = () => { managed = null; return "confirm"; };
    assert.strictEqual(await interaction.handler({ player: staleSnapshot }), null);
    assert.strictEqual(inserts, insertsBefore, "missing PlayerManager entry cancels quietly");

    onAlert = null;
    delete global.PlayerManager;
    dispose();
}

failedStart().then(proximityCheck).then(() => console.log("hmp-shops bundle contract passed"), (error) => {
    console.error(error);
    process.exitCode = 1;
});
