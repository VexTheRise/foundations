const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const exportsSeen = new Map();
const handlers = new Map();
const logger = { info() {}, warn() {}, error() {}, debug() {} };
const database = {
    transaction: async (work) => typeof work === "function" ? work(database) : [],
    migrate: async () => ({ applied: [], skipped: [1], currentVersion: 1 }),
    update: async () => 1,
    query: async () => [],
    single: async () => null,
    scalar: async () => null,
    insert: async () => 1,
};
const inventory = {
    items: { get: (name) => name === "native:galleons" ? { name, label: "Galleons" } : null },
    inventory: { count: async () => 0, has: async () => false, add: async (_player, _name, amount) => amount, remove: async (_player, _name, amount) => amount },
};
global.Exports = { register: (name, value) => exportsSeen.set(name, value) };
global.Imports = { get: (name) => {
    if (name === "hmp-lib") return { logger: { create: () => logger }, config: { load: () => ({ shops: [{ id: "configured", label: "Configured", offers: [{ id: "coins", item: "native:galleons", buyPrice: 1 }] }] }) } };
    if (name === "hmp-mysql") return database;
    if (name === "hmp-core") return { characters: { active: () => ({ id: 1 }) }, groups: { has: async () => true } };
    if (name === "hmp-inventory") return inventory;
    if (name === "hmp-interact") return { register: () => () => true };
    if (name === "hmp-ui") return { notify: () => true, context: async () => null, input: async () => null, alert: async () => null };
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

failedStart().then(() => console.log("hmp-shops bundle contract passed"), (error) => {
    console.error(error);
    process.exitCode = 1;
});
