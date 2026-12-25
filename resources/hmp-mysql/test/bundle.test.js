const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const exportsSeen = new Map();
const handlers = new Map();
global.Exports = { register: (name, value) => exportsSeen.set(name, value) };
global.Events = { on: (name, handler) => handlers.set(name, handler) };

const bundle = path.resolve(__dirname, "..", "dist", "main.js");
require(bundle);

const expected = ["query", "prepare", "single", "scalar", "insert", "update", "transaction", "migrate", "ready", "status"];
assert.deepStrictEqual([...exportsSeen.keys()], expected);
for (const name of expected) assert.strictEqual(typeof exportsSeen.get(name), "function");
assert.strictEqual(exportsSeen.get("status")().state, "disabled");
assert.ok(handlers.has("resourceStart"));
const clientSource = fs.readFileSync(path.resolve(__dirname, "..", "dist", "client.js"), "utf8");
assert.ok(clientSource.includes("client dependency shim ready"));
void (async () => {
    await assert.rejects(() => handlers.get("resourceStart")("hmp-mysql"), /hmp-mysql is not configured/);

    // A failed connection names its reason. Nothing listens on port 1.
    for (const host of ["127.0.0.1", "localhost"]) {
        Object.assign(process.env, { HMP_MYSQL_HOST: host, HMP_MYSQL_PORT: "1", HMP_MYSQL_CONNECT_TIMEOUT: "5000" });
        delete require.cache[bundle];
        require(bundle);
        await assert.rejects(() => handlers.get("resourceStart")("hmp-mysql"), new RegExp(`could not connect to ${host}:1/hogwartsmp: .*ECONNREFUSED`));
        await handlers.get("resourceStop")("hmp-mysql");
    }
    console.log("hmp-mysql bundle contract passed");
})().catch((error) => { console.error(error); process.exitCode = 1; });
