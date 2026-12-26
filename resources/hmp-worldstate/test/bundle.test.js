const assert = require("node:assert");
const path = require("node:path");

const serverExports = new Map();
const serverHandlers = new Map();
const commands = new Map();
const warnings = [];
const logger = { info() {}, warn(message) { warnings.push(message); }, error() {}, debug() {} };
const player = { id: 1, nickname: "Smoke", emitted: [], emit(name, payload) { this.emitted.push({ name, payload }); }, sendChat() {} };
const database = {
    ready: async () => true, migrate: async () => ({}), update: async () => 1,
    query: async () => [
        { system_name: "breakables", state_key: "42", state_value: "broken", updated_by_account_id: null, updated_at: null },
        { system_name: "commonrooms", state_key: "slytherin", state_value: "closed", updated_by_account_id: null, updated_at: null },
    ],
};
const entranceCalls = [];
global.World = { setCommonRoomEntrance: (house, state) => { entranceCalls.push(`${house} ${state}`); return true; } };
let session = null;
const core = {
    sessions: { get: () => session },
    accounts: { getByPlayer: () => session?.account || null },
    groups: { has: async () => true, staff: async () => true },
};
global.Exports = { register: (name, value) => serverExports.set(name, value) };
global.Imports = { get: (name) => {
    if (name === "hmp-mysql") return database;
    if (name === "hmp-core") return core;
    if (name === "hmp-lib") return {
        logger: { create: () => logger },
        config: { load: (_path, { defaults }) => ({
            ...defaults, breakables: { ...defaults.breakables, maxEntries: 3 },
        }), env: { boolean: (_value, fallback) => fallback } },
        rateLimit: { create: ({ limit }) => {
            const used = new Map();
            return {
                allow(key) { used.set(key, (used.get(key) || 0) + 1); return used.get(key) <= limit; },
                reset: (key) => used.delete(key), clear: () => used.clear(), sweep() {},
            };
        } },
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
    onClient: (name, handler) => serverHandlers.set(`client:${name}`, handler),
};
require(path.resolve(__dirname, "..", "dist", "server.js"));
assert.deepStrictEqual([...serverExports.keys()], ["state", "systems", "breakables", "commonRooms", "status"]);
assert.ok(serverHandlers.has("client:hmp-worldstate:ready"));
assert.ok(serverHandlers.has("client:hmp-worldstate:breakable"));
assert.ok(serverHandlers.has("hmp:character:loaded"));
assert.ok(serverHandlers.has("resourceStart"));
assert.ok(commands.has("worldstate"));

async function checkReportLimits() {
    const objects = serverExports.get("breakables");
    const report = serverHandlers.get("client:hmp-worldstate:breakable");
    const flush = () => new Promise((resolve) => setImmediate(resolve));
    const update = database.update;
    let writes = 0;
    database.update = async () => ++writes;
    report(player, { uid: 42, state: "repaired" });
    session = { account: { id: 10 }, character: null };
    report(player, { uid: 7, state: "broken" });
    await flush();
    assert.strictEqual(writes, 0, "no writes before session and character selection");
    assert.strictEqual(player.emitted.at(-1).name, "hmp-worldstate:sync");
    session.character = { id: 100 };
    report(player, { uid: 7, state: "repaired" });
    await flush();
    assert.strictEqual(objects.get(7), "repaired");
    serverHandlers.get("playerDisconnect")(player);
    const rejoined = { ...player, id: 2 };
    report(rejoined, { uid: 42, state: "repaired" });
    await flush();
    assert.strictEqual(objects.get(42), "repaired", "existing objects can still change");

    // Reserve the last place while the database is busy. Both failure paths must return it.
    let failures = 0;
    for (const fail of [() => { throw Error("sync"); }, () => Promise.reject(Error("async"))]) {
        session = { account: { id: session.account.id + 1 }, character: { id: 101 } };
        database.update = () => { failures++; return fail(); };
        report(player, { uid: 8, state: "broken" });
        await flush();
        assert.strictEqual(objects.get(8), null);
    }
    assert.strictEqual(failures, 2);
    let finish;
    database.update = () => new Promise((resolve) => { writes++; finish = resolve; });
    session = { account: { id: 20 }, character: { id: 200 } };
    report(player, { uid: 8, state: "repaired" });
    session = { account: { id: 30 }, character: { id: 300 } };
    report(rejoined, { uid: 9, state: "broken" });
    await flush();
    assert.strictEqual(writes, 3, "only one insert fits alongside the loaded and repaired objects");
    finish(1);
    await flush();
    database.update = update;
    report(rejoined, { uid: 9, state: "broken" });
    report(rejoined, { uid: 8, state: "broken" });
    await flush();
    assert.strictEqual(objects.get(9), null);
    assert.strictEqual(warnings.filter(message => message.includes("breakables.maxEntries")).length, 1);
    await serverExports.get("state").delete("breakables", "7");
    report(rejoined, { uid: 7, state: "broken" });
    await flush();
    assert.strictEqual(objects.get(7), "broken", "new reports resume when a place becomes available");
    assert.strictEqual(objects.get(8), "broken");
    assert.strictEqual(await objects.set(9, "repaired"), true, "server writes retain their own policy");

    // Put the original snapshot back for the remaining bundle checks.
    for (const uid of [7, 8, 9]) await serverExports.get("state").delete("breakables", String(uid));
    await objects.set(42, "broken");
    session = { account: { id: 40 }, character: { id: 400 } };

    // Valid and malformed reports share one per-player budget.
    const malformedWarnings = () => warnings.filter((message) => message.includes("Dropped malformed breakable report"));
    const reporter = { ...player, id: 3 };
    assert.strictEqual(malformedWarnings().length, 0);
    report(reporter, "not json");
    await flush();
    assert.strictEqual(malformedWarnings().length, 1, "the first malformed report logs a warning");
    report(reporter, { uid: 11, state: "broken" });
    await flush();
    assert.strictEqual(objects.get(11), "broken", "a valid report within the same budget is stored");
    for (let i = 0; i < 25; i++) report(reporter, { uid: -1, state: "broken" });
    await flush();
    assert.strictEqual(malformedWarnings().length, 19, "malformed reports must stop logging once the 20-report budget is spent");
    report(reporter, { uid: 12, state: "broken" });
    await flush();
    assert.strictEqual(objects.get(12), null, "reports past the budget stay dropped");
    serverHandlers.get("playerDisconnect")(reporter);
    report({ ...player, id: 3 }, { uid: 12, state: "broken" });
    await flush();
    assert.strictEqual(objects.get(12), "broken", "disconnect resets the limiter for a reused player id");

    // Reports before login are silent and leave the budget intact.
    for (const uid of [11, 12]) await serverExports.get("state").delete("breakables", String(uid));
    const joining = { ...player, id: 4 };
    session = null;
    for (let i = 0; i < 25; i++) report(joining, "not json");
    await flush();
    assert.strictEqual(malformedWarnings().length, 19, "pre-session malformed reports must not log warnings");
    session = { account: { id: 40 }, character: { id: 400 } };
    report(joining, { uid: 11, state: "broken" });
    await flush();
    assert.strictEqual(objects.get(11), "broken", "pre-session drops must not consume the post-login report budget");
    await serverExports.get("state").delete("breakables", "11");
}

(async () => {
    serverHandlers.get("resourceStart")("hmp-worldstate");
    await new Promise((resolve) => setTimeout(resolve, 20));
    const status = serverExports.get("status")();
    assert.strictEqual(status.state, "ready");
    assert.deepStrictEqual(status.systems, ["breakables", "commonrooms"]);
    assert.strictEqual(status.entries, 2);
    assert.deepStrictEqual(entranceCalls, ["Slytherin closed"], "a stored hold is applied once the store loads");
    assert.strictEqual(player.emitted.at(-1).name, "hmp-worldstate:sync");
    await checkReportLimits();
    serverHandlers.get("client:hmp-worldstate:breakable")(player, JSON.stringify({ uid: 7, state: "repaired", cls: "BP_Statue_C" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.strictEqual(serverExports.get("breakables").get(7), "repaired");
    assert.strictEqual(player.emitted.at(-1).name, "hmp-worldstate:change");
    const breakables = serverExports.get("breakables");
    const state = serverExports.get("state");
    const changes = [];
    const unsubscribe = state.subscribe("breakables", (change) => changes.push([change.previous, change.value]));
    assert.deepStrictEqual(await Promise.all([
        breakables.set(42, "repaired"), breakables.set(42, "broken"), breakables.set(42, "broken"),
    ]), [true, true, false]);
    assert.strictEqual(breakables.get(42), "broken");
    assert.deepStrictEqual(changes, [["broken", "repaired"], ["repaired", "broken"]]);
    unsubscribe();

    const systems = serverExports.get("systems");
    systems.register("doors", { maxEntries: 1 });
    assert.deepStrictEqual(await Promise.all([state.set("doors", "a", "open"), state.delete("doors", "a")]), [true, true]);
    assert.deepStrictEqual(await Promise.all([state.set("doors", "b", "open"), state.clear("doors")]), [true, 1]);
    assert.deepStrictEqual(state.list("doors"), []);
    const first = state.set("doors", "a", "open");
    await assert.rejects(state.set("doors", "b", "open"), /is full/);
    assert.strictEqual(await first, true);

    // A new registration must see the pending change before deciding that "open" is a no-op.
    const closing = state.set("doors", "a", "closed");
    systems.unregister("doors");
    systems.register("doors");
    assert.deepStrictEqual(await Promise.all([closing, state.set("doors", "a", "open")]), [true, true]);
    assert.strictEqual(state.get("doors", "a"), "open");
    assert.strictEqual(await state.delete("doors", "a"), true);

    // The first insert is still pending when the empty system is unregistered.
    const inserting = state.set("doors", "b", "open");
    systems.unregister("doors");
    systems.register("doors");
    assert.deepStrictEqual(await Promise.all([inserting, state.delete("doors", "b")]), [true, true]);
    assert.deepStrictEqual(state.list("doors"), []);

    await serverHandlers.get("chatCommand")(player, "/worldstate status", "worldstate", ["status"]);
    await serverHandlers.get("chatCommand")(player, "/worldstate commonroom gryffindor open", "worldstate", ["commonroom", "gryffindor", "open"]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.strictEqual(serverExports.get("commonRooms").get("Gryffindor"), "open");
    assert.deepStrictEqual(entranceCalls.at(-1), "Gryffindor open");

    // Stop must wait for accepted writes, including a hold that could otherwise outlive release().
    const saved = [];
    state.subscribe("doors", (change) => saved.push(change.value));
    const writes = ["1", "2", "3", "4", "5"].map((value) => state.set("doors", "a", value));
    writes.push(state.set("commonrooms", "ravenclaw", "closed"));
    const results = Promise.allSettled(writes);
    const stopping = serverHandlers.get("resourceStop")("hmp-worldstate");
    assert.ok(stopping instanceof Promise, "resourceStop returns the pending writes");
    await assert.rejects(state.set("doors", "a", "late"), /stopped/);
    await assert.rejects(state.delete("doors", "a"), /stopped/);
    await assert.rejects(state.clear("doors"), /stopped/);
    await stopping;
    assert.deepStrictEqual(saved, ["1", "2", "3", "4", "5"], "resourceStop waits for every accepted write in order");
    assert.strictEqual(state.get("doors", "a"), "5");
    assert.deepStrictEqual(await results, writes.map(() => ({ status: "fulfilled", value: true })));
    assert.deepStrictEqual(entranceCalls.slice(-3).sort(), ["Gryffindor game", "Ravenclaw game", "Slytherin game"], "stopping hands the entrances back");
    delete global.World;

    const clientExports = new Map();
    const clientHandlers = new Map();
    const clientEmits = [];
    const nativeCalls = [];
    global.Exports = { register: (name, value) => clientExports.set(name, value) };
    global.Events = {
        on: (name, handler) => clientHandlers.set(name, handler),
        emitServer: (name, payload) => clientEmits.push({ name, payload }),
    };
    global.Imports = { get: () => ({ logger: { create: () => logger } }) };
    global.Game = { notify() {} };
    global.Breakables = {
        arm: () => true, isInstalled: () => true, list: () => [], clear: () => nativeCalls.push("clear"), rescan: () => 0,
        setState: (uid, state) => { nativeCalls.push(`set ${uid} ${state}`); return true; },
        applyStates: (states) => { nativeCalls.push(`apply ${states.length}`); return states.length; },
    };
    require(path.resolve(__dirname, "..", "dist", "client.js"));
    assert.deepStrictEqual([...clientExports.keys()], ["status", "state", "breakables"]);
    assert.deepStrictEqual(clientEmits.map((event) => event.name), ["hmp-worldstate:ready"]);
    clientHandlers.get("hmp-worldstate:sync")(JSON.stringify({ systems: { breakables: [["42", "broken"]] } }));
    clientHandlers.get("hmp-worldstate:change")(JSON.stringify({ system: "breakables", key: "7", value: "repaired" }));
    clientHandlers.get("breakableState")(9, "broken", "BP_Statue_C");
    assert.deepStrictEqual(nativeCalls, ["clear", "apply 1", "set 7 repaired"]);
    assert.strictEqual(clientEmits.at(-1).name, "hmp-worldstate:breakable");
    assert.strictEqual(clientExports.get("state").get("breakables", "7"), "repaired");
    clientHandlers.get("resourceStop")("hmp-worldstate");
    console.log("hmp-worldstate bundle contract passed");
})().catch((error) => { console.error(error); process.exit(1); });
