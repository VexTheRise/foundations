const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const exportsSeen = new Map();
const handlers = new Map();
const clientHandlers = new Map();
const localHandlers = new Map();
const webHandlers = new Map();
const emittedToServer = [];
const commands = new Map();
const logger = { info() {}, warn() {}, error() {}, debug() {} };
const businessRows = new Map();
const shopRows = new Map();
const offerRows = new Map();
const auditRows = new Map();
let nextAuditId = 1;
const database = {
    transaction: async (work) => typeof work === "function" ? work(database) : [],
    migrate: async () => ({ applied: [], skipped: [1], currentVersion: 1 }),
    update: async (sql, params = []) => {
        const text = String(sql);
        if (text.includes("INSERT IGNORE INTO hmp_business")) {
            businessRows.set(params[0], { id: params[0], job_id: params[1], label: params[2], currency_id: params[3], enabled: params[4], created_at: new Date(0), updated_at: new Date(0) });
        } else if (text.includes("INSERT INTO hmp_business_shop")) {
            shopRows.set(`${params[0]}/${params[1]}`, { x: params[4], staffing: params[17] });
        } else if (text.includes("INSERT INTO hmp_business_offer")) {
            offerRows.set(`${params[0]}/${params[1]}/${params[2]}`, { unlimited: params[9], enabled: params[10] });
        }
        return 1;
    },
    query: async () => [],
    single: async (sql, params = []) => {
        if (String(sql).includes("FROM hmp_business WHERE id = ?")) return businessRows.get(params[0]) || null;
        if (String(sql).includes("FROM hmp_business_audit WHERE id = ?")) return auditRows.get(params[0]) || null;
        return null;
    },
    scalar: async () => null,
    insert: async (sql, params = []) => {
        if (String(sql).includes("INTO hmp_business_audit")) {
            const id = nextAuditId++;
            auditRows.set(id, { id, business_id: params[0], shop_id: params[1], offer_id: params[2], action: params[3], actor_character_id: params[4], before_json: params[5], after_json: params[6], reason: params[7], created_at: new Date(0) });
            return id;
        }
        return 1;
    },
};
global.Exports = { register: (name, value) => exportsSeen.set(name, value) };
global.Imports = { get: (name) => {
    if (name === "hmp-lib") return {
        logger: { create: () => logger },
        config: { load: () => ({}) },
        player: { byId: () => null },
        position: { within: () => false },
        command: { createRouter: () => ({ register: (name, _options, handler) => { commands.set(name, handler); return () => true; }, handle: async () => false }) },
        rateLimit: { create: () => ({ allow: () => true }) },
        input: { controls: { acquire: () => ({ release: () => true }) } },
    };
    if (name === "hmp-mysql") return database;
    if (name === "hmp-core") return { characters: { active: () => ({ id: activeChar }) }, groups: { has: async () => true, staff: async () => true } };
    if (name === "hmp-inventory") return {
        items: { get: (id) => id === "custom:tonic" ? { name: id, label: "Tonic", native: false } : null, list: () => [] },
        inventory: {
            count: async () => 0,
            has: async () => false,
            add: async (target, _n, amount) => {
                const charId = typeof target === "number" ? target : activeChar;
                inventoryAdds.push({ charId, amount });
                return amount;
            },
            remove: async (_p, _n, amount) => amount,
        },
    };
    if (name === "hmp-interact") return { register: () => () => true };
    if (name === "hmp-ui") return { notify: () => true, context: async () => null, input: async () => null, alert: async () => null, close: () => true };
    if (name === "hmp-banking") return { accounts: { personal: async () => ({ id: 1, balance: 0 }), organization: async () => null }, organizations: { register: () => () => true, get: () => null }, currencies: { get: () => ({ id: "galleons", label: "Galleons" }), list: () => [] }, transactions: { transfer: async () => ({ status: "completed" }) } };
    if (name === "hmp-shops") return {
        shops: { register: () => () => true },
        currencies: { register: () => () => true },
        stock: {
            get: async () => shelfStock,
            set: async (_s, _o, q) => { shelfStock = q; return q; },
            adjust: async (_s, _o, delta) => {
                if (onStockAdjust) await onStockAdjust(delta);
                shelfStock += delta;
                return shelfStock;
            },
        },
    };
    if (name === "hmp-jobs") return {
        jobs: { get: (id) => id === "pippins" ? { id: "pippins", group: "job:pippins", grades: [], banking: null } : null, list: () => [] },
        permissions: {
            has: async (target) => {
                if (onPermissionCheck) await onPermissionCheck();
                return (typeof target === "number" ? target : activeChar) === 1;
            },
        },
        duty: { list: () => [], toggle: async () => null },
        employment: { employees: async () => [] },
    };
    throw new Error(`Unexpected import ${name}`);
} };
let activeChar = 1;
let shelfStock = 5;
let onStockAdjust = null;
let onPermissionCheck = null;
const inventoryAdds = [];
global.Events = { on: (name, handler) => handlers.set(name, handler), onClient: (name, handler) => clientHandlers.set(name, handler), emit() {} };
global.PlayerManager = { getById: () => null };

require(path.resolve(__dirname, "..", "dist", "server.js"));
assert.deepStrictEqual([...exportsSeen.keys()], ["businesses", "shops", "offers", "stock", "books", "ui", "audit", "status"]);
assert.ok(handlers.has("hmp:jobs:duty"));
assert.ok(handlers.has("hmp:shop:purchased"));
assert.ok(handlers.has("playerDisconnect"));
assert.ok(handlers.has("hmp:character:may-switch"));
assert.ok(handlers.has("resourceStop"));
assert.ok(handlers.has("chatCommand"));
assert.ok(clientHandlers.has("hmp-business:action"));
assert.strictEqual(exportsSeen.get("status")().state, "starting");
const manager = { id: 5, sent: [], emit(name, payload) { this.sent.push({ name, payload }); } };
// A rejection nothing handles stops the resource on the host, and fails this test: Node ends the process with an error.
const screenAction = commands.get("business")({ player: manager, args: [], reply() {} }).then(async () => {
    // Positive control: a normal withdraw increments inventoryAdds for char 1 and decrements shelf stock.
    await exportsSeen.get("businesses").create({ id: "pippins", jobId: "pippins", label: "Pippins" });
    await exportsSeen.get("shops").add("pippins", { id: "hogsmeade", position: { x: 0, y: 0, z: 0 } });
    await exportsSeen.get("offers").set("pippins", "hogsmeade", { id: "tonic", item: "custom:tonic", buyPrice: 20, stock: 5 });
    activeChar = 1;
    shelfStock = 5;
    inventoryAdds.length = 0;
    assert.strictEqual(await exportsSeen.get("stock").withdraw(manager, "pippins", "hogsmeade", "tonic", 1), 4);
    assert.deepStrictEqual(inventoryAdds, [{ charId: 1, amount: 1 }], "positive control must record inventory add");
    const withdrawAudits = () => [...auditRows.values()].filter((row) => row.action === "stock.withdraw");
    assert.strictEqual(withdrawAudits().length, 1, "positive control must record stock.withdraw audit");

    // Switching characters while withdraw waits must be denied by may-switch and abort without delivering to char 2.
    let releaseAdjust;
    const atAdjust = new Promise((resolve) => {
        onStockAdjust = (delta) => delta < 0 ? (resolve(), new Promise((done) => { releaseAdjust = done; })) : undefined;
    });
    const pending = exportsSeen.get("stock").withdraw(manager, "pippins", "hogsmeade", "tonic", 2);
    await atAdjust;
    const denied = [];
    handlers.get("hmp:character:may-switch")({ player: manager, deny: (reason) => denied.push(reason) });
    assert.strictEqual(denied.length, 1, "hmp:character:may-switch must deny while stock movement is active");
    activeChar = 2;
    releaseAdjust();
    await assert.rejects(pending, (error) => error?.code === "HMP_BUSINESS_CHARACTER");
    assert.strictEqual(inventoryAdds.filter((entry) => entry.charId === 2).length, 0, "switched character must not receive items");
    assert.strictEqual(shelfStock, 4, "aborted withdraw must restore shelf stock");
    assert.strictEqual(withdrawAudits().length, 1, "aborted withdraw must not write a stock.withdraw audit");
    onStockAdjust = null;
    activeChar = 1;

    // Hold the permission check until a concurrent edit has reached the SQL adapter.
    async function duringCheck(edit, concurrent) {
        let release;
        const entered = new Promise((resolve) => {
            onPermissionCheck = () => {
                onPermissionCheck = null;
                resolve();
                return new Promise((done) => { release = done; });
            };
        });
        const pending = edit();
        await entered;
        await concurrent();
        release();
        return pending;
    }
    const offers = exportsSeen.get("offers");
    const counters = exportsSeen.get("shops");
    const tonic = { id: "unlimited-tonic", item: "custom:tonic", buyPrice: 25 };
    const offerRow = () => offerRows.get("pippins/hogsmeade/unlimited-tonic");
    const counterRow = () => shopRows.get("pippins/hogsmeade");
    await offers.set("pippins", "hogsmeade", { ...tonic, unlimited: true });
    assert.strictEqual(offerRow().unlimited, 1);
    assert.strictEqual(counterRow().x, 0);
    await duringCheck(
        () => offers.retire("pippins", "hogsmeade", tonic.id, { actor: manager }),
        () => offers.set("pippins", "hogsmeade", { ...tonic, unlimited: false }),
    );
    await duringCheck(
        () => counters.update("pippins", "hogsmeade", { staffing: "kiosk" }, { actor: manager }),
        () => counters.update("pippins", "hogsmeade", { position: { x: 900, y: 800, z: 700 } }),
    );
    assert.deepStrictEqual({ offer: offerRow(), counter: counterRow() }, {
        offer: { unlimited: 0, enabled: 0 },
        counter: { x: 900, staffing: "kiosk" },
    });

    manager.sent.length = 0;
    clientHandlers.get("hmp-business:action")(manager, JSON.stringify({ action: { toString: null } }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(manager.sent.at(-1)?.name, "hmp-business:error");
    // The host throws on any use of a player who has left, which may be while an action or a refresh waits.
    for (const [name, payload] of [["hmp-business:action", { action: "refresh" }], ["hmp-business:refresh", undefined]]) {
        let left = false;
        const gone = () => { if (left) throw new Error("Entity handle '5' is not valid!"); };
        const leaver = { get id() { gone(); return 5; }, get nickname() { gone(); return "Left"; }, emit() { gone(); } };
        clientHandlers.get(name)(leaver, payload);
        left = true;
        await new Promise((resolve) => setImmediate(resolve));
    }
    manager.sent.length = 0;
    clientHandlers.get("hmp-business:action")(manager, { action: "refresh" });
    await new Promise((resolve) => setImmediate(resolve));
    return manager.sent;
});

global.Events = { on: (name, handler) => localHandlers.set(name, handler), emitServer: (name, payload) => emittedToServer.push({ name, payload }) };
global.Imports = { get: () => ({ input: { controls: { acquire: () => ({ release: () => true }) } } }) };
global.Web = { createView: () => 1, on: (_view, name, handler) => webHandlers.set(name, handler), emit() {}, showView() {}, hideView() {}, focusView() {} };
global.Game = { notify() {} };
require(path.resolve(__dirname, "..", "dist", "client.js"));
assert.ok(localHandlers.has("hmp-business:open"));
localHandlers.get("hmp-business:open")(JSON.stringify({ businesses: [], shops: [], offers: [] }));
assert.ok(webHandlers.has("action"));
assert.ok(emittedToServer.some((event) => event.name === "hmp-business:ready"));
const pagePath = path.resolve(__dirname, "..", "dist", "index.html");
assert.ok(fs.existsSync(pagePath));
const page = fs.readFileSync(pagePath, "utf8");
// A model that arrives while a counter form is being filled in puts the typed values back after it renders.
assert.match(page, /addEventListener\("model",event=>\{const draft=formDraft\(\);.*render\(\);restoreDraft\(draft\)\}\)/);
new Function(page.match(/<script>([\s\S]*)<\/script>/)[1]);
screenAction.then((sent) => {
    assert.deepStrictEqual(sent.map((event) => event.name), ["hmp-business:model"], "a screen action the host delivered as an object runs");
    console.log("hmp-business bundle contract passed");
});
