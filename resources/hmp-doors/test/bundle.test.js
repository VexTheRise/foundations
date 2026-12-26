const assert = require("node:assert");
const path = require("node:path");

const serverExports = new Map();
const serverHandlers = new Map();
const warnings = [];
const logger = { info() {}, warn: (message) => warnings.push(message), error() {}, debug() {} };
const lockRule = { priority: 100, action: "lock", doors: ["BP_Smoke_Door"], lockLevel: 2, pickable: true };
const replies = [];
const player = { id: 1, nickname: "Smoke", emit() {}, sendChat: (message) => replies.push(message) };
const core = {
    sessions: { isReady: () => true, get: () => ({ sessionId: "smoke" }) },
    characters: { active: () => null },
    groups: { effective: async () => [], has: async () => true, staff: async () => true },
    metadata: { getCharacter: async () => [], setCharacter: async (_id, _key, value) => value },
};
let clock = 1000;
function createTestRateLimiter({ limit, windowMs }) {
    const buckets = new Map();
    return {
        allow(key) {
            let bucket = buckets.get(key);
            if (!bucket || clock >= bucket.resetAt) {
                bucket = { used: 0, resetAt: clock + windowMs };
                buckets.set(key, bucket);
            }
            if (bucket.used >= limit) return false;
            bucket.used += 1;
            return true;
        },
        reset(key) { return buckets.delete(key); },
        clear() { buckets.clear(); },
    };
}
global.Exports = { register: (name, value) => serverExports.set(name, value) };
global.Imports = { get: (name) => {
    if (name === "hmp-lib") return {
        logger: { create: () => logger },
        config: {
            load: (_path, options) => ({ ...options.defaults, heldGates: { BP_Smoke_Gate: { open: true } }, rules: [...options.defaults.rules, lockRule] }),
            env: { boolean: (_value, fallback) => fallback },
        },
        rateLimit: { create: createTestRateLimiter },
        player: { find: () => player },
    };
    if (name === "hmp-core") return core;
    throw new Error(`Unexpected import ${name}`);
} };
global.PlayerManager = { getAll: () => [player] };
global.Events = {
    on: (name, handler) => serverHandlers.set(name, handler),
    onClient: (name, handler) => serverHandlers.set(`client:${name}`, handler),
};

// The command answers once the admin check settles.
async function command(...args) {
    replies.length = 0;
    serverHandlers.get("chatCommand")(player, "", "doors", args);
    await new Promise((resolve) => setImmediate(resolve));
    return replies.at(-1);
}

void (async () => {
    const serverBundle = path.resolve(__dirname, "..", "dist", "server.js");
    // A host without the server Doors and Gates builtins still starts, lock-level and pickable rule, held gate and all.
    require(serverBundle);
    assert.deepStrictEqual([...serverExports.keys()], ["policy", "grants", "status"]);
    assert.ok(serverHandlers.has("client:hmp-doors:ready"));
    assert.ok(serverHandlers.has("hmp:groups:changed"));
    // The host throws on any use of a player who left while their policy was read. A rejection nothing handles ends
    // this test, as it stops the resource on the host.
    const known = warnings.length;
    const staff = core.groups.staff;
    core.groups.staff = async () => { throw new Error("the player left"); };
    let left = false;
    const gone = () => { if (left) throw new Error("Entity handle '4' is not valid!"); };
    const leaver = { get id() { gone(); return 4; }, get nickname() { gone(); return "Left"; }, emit() { gone(); }, sendChat() { gone(); } };
    const effective = core.groups.effective;
    core.groups.effective = async () => { throw new Error("the player left"); };
    serverHandlers.get("client:hmp-doors:ready")(leaver);
    serverHandlers.get("chatCommand")(leaver, "", "doors", []);
    left = true;
    await new Promise((resolve) => setImmediate(resolve));
    core.groups.staff = staff;
    core.groups.effective = effective;
    assert.strictEqual(warnings.splice(known).length, 2, "both failures are logged");
    const synced = [];
    const owner = { id: 2, nickname: "Owner", emit: (name) => { if (name === "hmp-doors:policy") synced.push(2); } };
    const other = { id: 3, nickname: "Other", emit: (name) => { if (name === "hmp-doors:policy") synced.push(3); } };
    core.sessions.all = () => [{ player: owner, playerId: 2, account: { id: 20 }, character: { id: 200 } }, { player: other, playerId: 3, account: { id: 30 }, character: { id: 300 } }];
    const everyone = global.PlayerManager.getAll;
    global.PlayerManager.getAll = () => [owner, other];
    const groupsChanged = async (change) => { synced.length = 0; serverHandlers.get("hmp:groups:changed")(change); await new Promise((resolve) => setImmediate(resolve)); return [...synced].sort(); };
    assert.deepStrictEqual(await groupsChanged({ action: "set", ownerId: 200, group: { scope: "character", key: "auror", grade: 1 } }), [2], "a character group change syncs its character");
    assert.deepStrictEqual(await groupsChanged({ action: "remove", scope: "account", ownerId: 30, key: "admin" }), [3], "an account group removal syncs its account");
    assert.deepStrictEqual(await groupsChanged({ action: "set", ownerId: 999, group: { scope: "character", key: "auror", grade: 1 } }), [], "a change for nobody online syncs nobody");
    assert.deepStrictEqual(await groupsChanged(undefined), [2, 3], "a change that names nobody syncs everyone");
    global.PlayerManager.getAll = everyone;
    delete core.sessions.all;
    assert.ok(serverHandlers.has("doorUnlockRequest"));
    assert.strictEqual(warnings.length, 3);
    assert.match(await command("gateset", "open", "BP_Smoke_Gate"), /needs a HogwartsMP host with the server Gates builtin/);

    // Bursting hmp-doors:ready is rate-limited per player, reset on disconnect, and bypassed by server invalidations.
    let effCalls = 0;
    const origEffective = core.groups.effective;
    core.groups.effective = async () => { effCalls += 1; return []; };
    const guest1 = { id: 51, nickname: "Burst1", emit() {}, sendChat() {} };
    const guest2 = { id: 52, nickname: "Burst2", emit() {}, sendChat() {} };
    clock += 20_000;
    for (let i = 0; i < 8; i += 1) {
        serverHandlers.get("client:hmp-doors:ready")(guest1);
        await new Promise((resolve) => setImmediate(resolve));
        await new Promise((resolve) => setImmediate(resolve));
    }
    assert.strictEqual(effCalls, 3, "sequential hmp-doors:ready burst is bounded to 3 per window");
    serverHandlers.get("client:hmp-doors:ready")(guest2);
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(effCalls, 4, "another player has an independent ready budget");
    // Server-side invalidation still runs even while client ready budget is exhausted.
    serverHandlers.get("hmp:character:loaded")({ session: { player: guest1 } });
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(effCalls, 5, "server-side character load bypasses client ready limiter");
    // Disconnect resets the ready bucket so reconnect sync succeeds immediately.
    assert.ok(serverHandlers.has("playerDisconnect"), "hmp-doors handles playerDisconnect to reset limiters");
    const beforeDisconnect = serverExports.get("status")().syncedPlayers;
    serverHandlers.get("playerDisconnect")(guest1);
    assert.strictEqual(serverExports.get("status")().syncedPlayers, beforeDisconnect - 1);
    serverHandlers.get("client:hmp-doors:ready")(guest1);
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(effCalls, 6, "playerDisconnect resets the ready limiter");
    core.groups.effective = origEffective;

    // A newer host gets the rule's level and lock, unlocks kept private and the held gate at start, each given back at stop.
    const held = [];
    const levels = new Map();
    const shares = [];
    const allowed = [];
    global.Doors = {
        set: (selector, state) => {
            held.push([selector, state]);
            if (state.lockLevel) levels.set(selector, state.lockLevel);
            else if (state.lockLevel === null) levels.delete(selector);
            return true;
        },
        get: (selector) => levels.has(selector) ? { selector, kind: "name", locked: null, open: null, lockLevel: levels.get(selector) } : null,
        getShareUnlocks: () => true,
        setShareUnlocks: (share) => shares.push(share),
        allowUnlock: (who, selector) => { allowed.push([who.id, selector]); return true; },
    };
    const gateSets = [];
    const gates = new Map();
    global.Gates = {
        set: (selector, state) => {
            gateSets.push([selector, state]);
            const next = { ...gates.get(selector) };
            for (const axis of ["locked", "open"]) {
                if (state[axis] === null) delete next[axis];
                else if (state[axis] !== undefined) next[axis] = state[axis];
            }
            if (Object.keys(next).length) gates.set(selector, next);
            else gates.delete(selector);
            return true;
        },
        get: (selector) => gates.has(selector) ? { selector, kind: "name", locked: gates.get(selector).locked ?? null, open: gates.get(selector).open ?? null } : null,
        list: () => [...gates.keys()].map((selector) => global.Gates.get(selector)),
    };
    delete require.cache[serverBundle];
    require(serverBundle);
    assert.deepStrictEqual(held, [["BP_Smoke_Door", { lockLevel: 2 }], ["BP_Smoke_Door", { locked: true }]]);
    serverHandlers.get("doorUnlockRequest")(player, { selector: "BP_Smoke_Door", name: "BP_Smoke_Door", id: "" });
    serverHandlers.get("doorUnlockRequest")(player, { selector: "", name: "BP_Other_Door", id: "" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(allowed, [[1, "BP_Smoke_Door"]]);
    assert.deepStrictEqual(shares, [false]);
    assert.deepStrictEqual(gateSets, [["BP_Smoke_Gate", { open: true }]]);
    assert.strictEqual(await command("gateset", "locked", "BP_Smoke_Gate"), "[doors] held for everyone: BP_Smoke_Gate [name] locked=true open=true");
    assert.strictEqual(await command("gatesheld"), "[doors] 1 gate(s) held: BP_Smoke_Gate [name] locked=true open=true");
    assert.match(await command("gateset", "ajar", "BP_Smoke_Gate"), /Usage: \/doors gateset <locked\|unlocked\|open\|closed\|release>/);
    const setsBeforeSolve = gateSets.length;
    serverHandlers.get("gateSolved")(player, { name: "BP_ArithmancyDoor", path: "/Game/Arith.Arith:PersistentLevel.BP_ArithmancyDoor" });
    assert.strictEqual(gateSets.length, setsBeforeSolve, "a solved Arithmancy door stays in the solver's game unless arithmancy.share is on");
    serverHandlers.get("resourceStop")("hmp-doors");
    assert.deepStrictEqual(held.slice(-2), [["BP_Smoke_Door", { lockLevel: null }], ["BP_Smoke_Door", { locked: null }]]);
    assert.deepStrictEqual(shares, [false, true]);
    // Only the config's own axis is let go; the lock an admin held stays.
    assert.deepStrictEqual(gateSets.at(-1), ["BP_Smoke_Gate", { open: null }]);
    assert.deepStrictEqual(gates.get("BP_Smoke_Gate"), { locked: true });
    assert.strictEqual(warnings.length, 3);

    const clientExports = new Map();
    const clientHandlers = new Map();
    const clientEmits = [];
    global.Exports = { register: (name, value) => clientExports.set(name, value) };
    global.Events = {
        on: (name, handler) => clientHandlers.set(name, handler),
        emitServer: (name, payload) => clientEmits.push({ name, payload }),
    };
    global.Doors = {
        setLock: () => true, superAlohomora: () => true, openNearby: () => 0,
        list: () => [{ name: "BP_Smoke_Door", cls: "Door", dist: 250, bearing: 0, lockLevel: 2, path: "/Game/Smoke.Smoke:PersistentLevel.BP_Smoke_Door" }],
        unlockNearby: () => 0, setOpen: () => true, setPolicy() {}, setLocked: () => 1,
    };
    const gatePolicies = [];
    let olderHost = false;
    global.Gates = {
        setPolicy: (policy) => {
            if (olderHost && [...(policy.unlockAll ?? []), ...(policy.openAll ?? [])].includes("arithmancyDoor")) throw new RangeError("unknown gate kind arithmancyDoor");
            gatePolicies.push(policy);
            return 0;
        },
        list: () => [{ name: "BP_Smoke_Gate", cls: "BP_Portcullis_C", path: "", kind: "portcullis", dist: 400, bearing: 0, isOpen: false, isLocked: false }],
        setOpen: () => 1, setLocked: () => 1,
    };
    const notices = [];
    const clipboard = [];
    global.Game = { notify: (message) => notices.push(message), setClipboard: (text) => clipboard.push(text) > 0 };
    const prompts = [];
    global.Hud = { showPrompt: (...args) => prompts.push(args), hidePrompt() {} };
    global.LocalPlayer = {
        getPosition: () => ({ x: 0, y: 0, z: 0 }),
        getRotation: () => ({ pitch: 0, yaw: 0, roll: 0 }),
    };
    require(path.resolve(__dirname, "..", "dist", "client.js"));
    assert.deepStrictEqual([...clientExports.keys()], ["status", "list", "labels"]);
    assert.ok(clientHandlers.has("hmp-doors:policy"));
    assert.deepStrictEqual(clientEmits.map((event) => event.name), ["hmp-doors:ready"]);
    clientHandlers.get("hmp-doors:policy")({ unlockAll: true, unlockGateKinds: ["portcullis"], lockGates: ["BP_Vault_Gate"] });
    assert.deepStrictEqual(gatePolicies, [{ unlockAll: ["portcullis"], openAll: [], freezeSchedule: false, unlockGates: [], openGates: [], allExcept: [], lockGates: ["BP_Vault_Gate"] }]);
    clientHandlers.get("hmp-doors:policy")({ unlockGateKinds: ["portcullis", "arithmancyDoor"], openGateKinds: ["arithmancyDoor"] });
    assert.deepStrictEqual(gatePolicies.at(-1).unlockAll, ["portcullis", "arithmancyDoor"], "a 1.17 host takes the Arithmancy doors");
    olderHost = true;
    clientHandlers.get("hmp-doors:policy")({ unlockGateKinds: ["portcullis", "arithmancyDoor"], openGateKinds: ["arithmancyDoor"] });
    assert.deepStrictEqual([gatePolicies.at(-1).unlockAll, gatePolicies.at(-1).openAll], [["portcullis"], []], "an older host gets the policy without them");
    olderHost = false;
    clientHandlers.get("hmp-doors:diagnostic")(JSON.stringify({ action: "list" }));
    assert.ok(notices.includes("250cm BP_Smoke_Door [Door] Lv.2"));
    assert.deepStrictEqual(clipboard, ["/Game/Smoke.Smoke:PersistentLevel.BP_Smoke_Door"], "the nearest path goes to the clipboard through Game.setClipboard");
    clientHandlers.get("hmp-doors:diagnostic")(JSON.stringify({ action: "gates" }));
    assert.ok(notices.includes("400cm BP_Smoke_Gate [portcullis, shut]"));
    clientHandlers.get("hmp-doors:diagnostic")(JSON.stringify({ action: "label" }));
    assert.deepStrictEqual(prompts, [["2.5m", "BP_Smoke_Door", 250, 0, 120]]);
    assert.strictEqual(clientHandlers.get("hmp-doors:diagnostic")(JSON.stringify({ action: "label-off" })), true);
    clientHandlers.get("resourceStop")("hmp-doors");
    assert.deepStrictEqual(gatePolicies.at(-1), {});
    console.log("hmp-doors bundle contract passed");
})().catch((error) => { console.error(error); process.exit(1); });
