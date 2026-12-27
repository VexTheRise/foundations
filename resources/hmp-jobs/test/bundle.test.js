const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const bundle = path.join(__dirname, "..", "dist", "server.js");
assert.ok(fs.existsSync(bundle), "server bundle is missing");
const source = fs.readFileSync(bundle, "utf8");
assert.ok(source.includes("hmp:jobs:hired"), "server bundle does not contain the jobs service");
assert.ok(source.includes("Exports.register"), "server bundle does not register exports");
const clientSource = fs.readFileSync(path.resolve(__dirname, "..", "dist", "client.js"), "utf8");
assert.ok(clientSource.includes("client dependency shim ready"));
const api = new Map(), handlers = new Map();
const locks = [], writes = [], audits = [];
let ranks = [0, 10];
const row = (id, grade) => ({ character_id: id, job_id: "school", grade, status: "employed", hired_by: null });
const db = {
    migrate: async () => {},
    query: async () => [],
    single: async (_sql, [id]) => row(id, id === 20 ? 10 : 0),
    transaction: async (work) => work({
        single: async (sql, [id]) => {
            if (sql.includes("hmp_job_audit")) return { id, character_id: 10, actor_character_id: 20, from_grade: 0, to_grade: null };
            assert.match(sql, /FOR UPDATE/);
            locks.push(id);
            return row(id, ranks[id === 10 ? 0 : 1]);
        },
        update: async (sql) => { writes.push(sql); return 1; },
        insert: async (_sql, args) => audits.push(args[2]),
    }),
};
global.Exports = { register: (key, value) => api.set(key, value) };
global.Events = { on: (key, fn) => handlers.set(key, fn), emit() {} };
global.Imports = { get: (name) => ({
    "hmp-lib": { logger: { create: () => console } },
    "hmp-mysql": db,
    "hmp-banking": { transactions: {} },
    "hmp-ui": { context() {} },
    "hmp-interact": { register() {} },
    "hmp-core": { characters: {}, groups: { setCharacter() {}, removeCharacter() {} } },
}[name] || {}) };
require(bundle);

async function checkRanks() {
    api.get("jobs").register({ id: "school", label: "School", resource: "test", grades: [
        { level: 0, label: "Assistant" }, { level: 5, label: "Teacher" }, { level: 10, label: "Head" },
    ] });
    const employment = api.get("employment");
    const options = { actor: 20, resource: "test" };
    await employment.setGrade(10, "school", 5, options);
    assert.strictEqual(writes.length, 1);
    locks.length = 0;
    ranks = [10, 10];
    await assert.rejects(employment.fire(10, "school", options), /dismiss/);
    assert.deepStrictEqual(locks, [10, 20]);
    ranks = [0, 5];
    await assert.rejects(employment.setGrade(10, "school", 5, options), /appoint/);
    assert.strictEqual(writes.length, 1);
    assert.deepStrictEqual(audits, ["grade", "denied", "denied"]);
    console.log("hmp-jobs bundle smoke test passed");
}
checkRanks().finally(() => handlers.get("resourceStop")("hmp-jobs"));
