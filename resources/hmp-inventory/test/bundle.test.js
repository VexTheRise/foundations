const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const exportsSeen = new Map();
const serverHandlers = new Map();
const clientHandlers = new Map();
const webHandlers = new Map();
const emittedToServer = [];
let createdViewUrl = "";
let destroyedViews = 0;
const logger = { info() {}, error() {}, warn() {}, debug() {} };
const database = {
    ready: async () => true,
    migrate: async () => ({ applied: [1] }),
    transaction: async (work) => work(database),
    query: async () => [],
    single: async (sql, params) => (String(sql).includes("FROM hmp_inventory_containers") && params[0] === "character:90"
        ? { id: 1, container_key: "character:90", owner_character_id: 90, label: "Inventory", slots: 36, max_weight: 60, metadata_json: "{}" }
        : null),
    scalar: async () => null,
    insert: async () => 1,
    update: async () => 1,
};
const core = { characters: { active: (player) => (player && player.id === 9 ? { id: 90, accountId: 1, name: "Potion Tester" } : null) } };

global.Exports = { register: (name, value) => exportsSeen.set(name, value) };
global.Imports = {
    get(name) {
        if (name === "hmp-mysql") return database;
        if (name === "hmp-core") return core;
        if (name === "hmp-lib") return {
            logger: { create: () => logger },
            config: { load: (_path, options) => ({ ...options.defaults }), env: { boolean: (value) => value === "true" } },
            rateLimit: { create: () => ({ allow: () => true }) },
            input: { controls: { acquire: () => ({ release: () => true }) } },
        };
        throw new Error(`Unexpected import ${name}`);
    },
};
global.Events = {
    on: (name, handler) => serverHandlers.set(name, handler),
    onClient: (name, handler) => serverHandlers.set(`client:${name}`, handler),
    emit: async () => {},
};
global.PlayerManager = { getAll: () => [] };
global.InventoryCatalog = {
    info: () => ({ schemaVersion: 1, gameBuild: "test", definitions: 2 }),
    get: () => null,
    has: () => false,
    list: () => [
        { itemId: "WoundCleaning", itemType: "PotionUsable", holder: "HealthPotionStorage", maxStack: 25, kind: "item", inventoryable: true, persistent: true, consumable: true, usableFromInventory: true },
        { itemId: "Knuts", itemType: "SPECIAL", holder: "ResourceInventory", maxStack: 999999, kind: "item", inventoryable: true, persistent: false, consumable: false, usableFromInventory: false },
    ],
    holderPair: () => null,
};

const intervals = [];
const realSetInterval = global.setInterval;
global.setInterval = (...args) => {
    const timer = realSetInterval(...args);
    intervals.push(timer);
    return timer;
};
require(path.resolve(__dirname, "..", "dist", "server.js"));
global.setInterval = realSetInterval;
assert.deepStrictEqual([...exportsSeen.keys()], ["items", "inventory", "containers", "transfers", "native", "ui", "status"]);
assert.ok(serverHandlers.has("hmp:character:loading"));
assert.ok(serverHandlers.has("playerInventoryUpdated"));
assert.ok(serverHandlers.has("playerInventoryChanged"));
// A resource's own loop never runs an unref'd timer, so the autosave has to stay referenced.
assert.strictEqual(intervals.length, 1);
assert.strictEqual(intervals[0].hasRef(), true);
serverHandlers.get("resourceStop")("hmp-inventory");
assert.ok(serverHandlers.has("client:hmp-inventory:use"));
const nativeUses = [];
const usePlayer = {
    id: 9,
    emit() {},
    inventory: { use: (itemId, _options, done) => { nativeUses.push(itemId); done({ message: "stopped by the test" }, null); } },
};
serverHandlers.get("client:hmp-inventory:use")(usePlayer, { source: "native", itemId: "WoundCleaning" });
const usedAsText = new Promise((resolve) => setImmediate(resolve)).then(() => {
    serverHandlers.get("client:hmp-inventory:use")(usePlayer, JSON.stringify({ source: "native", itemId: "WoundCleaning" }));
    return new Promise((resolve) => setImmediate(resolve));
});
const screenPlayer = { id: 9, sent: [], emit(name) { this.sent.push(name); }, inventory: { list: () => [] } };
serverHandlers.get("client:hmp-inventory:ready")(screenPlayer);
const screenRefreshed = exportsSeen.get("ui").open(screenPlayer).then(() => {
    screenPlayer.sent.length = 0;
    serverHandlers.get("playerInventoryUpdated")(screenPlayer, [], 2);
    return new Promise((resolve) => setImmediate(resolve));
}).then(() => screenPlayer.sent.includes("hmp-inventory:model"));
assert.strictEqual(exportsSeen.get("items").get("native:galleons").nativeId, "Knuts");
assert.strictEqual(exportsSeen.get("items").get("native:knuts").name, "native:galleons");
assert.strictEqual(exportsSeen.get("items").fromNative("Knuts").name, "native:galleons");
assert.strictEqual(exportsSeen.get("items").list().filter((item) => item.nativeId === "Knuts").length, 1);
const capacityPlayer = { id: 3, inventory: { gearCapacity: null } };
assert.strictEqual(exportsSeen.get("native").setGearCapacity(capacityPlayer, 60), true);
assert.strictEqual(exportsSeen.get("native").gearCapacity(capacityPlayer), 60);
assert.strictEqual(exportsSeen.get("native").setGearCapacity({ id: 4, inventory: {} }, 60), false, "a host without gearCapacity");

global.Events = {
    on: (name, handler) => clientHandlers.set(name, handler),
    emitServer: (name, payload) => emittedToServer.push({ name, payload }),
};
global.Web = {
    createView: (url) => { createdViewUrl = url; return 1; },
    destroyView: () => { destroyedViews++; return true; },
    on: (_view, name, handler) => webHandlers.set(name, handler),
    emit() {}, showView() {}, hideView() {}, focusView() {},
};
global.Game = { lockControls() {}, notify() {} };

require(path.resolve(__dirname, "..", "dist", "client.js"));
assert.ok(clientHandlers.has("hmp-inventory:open"));
assert.ok(clientHandlers.has("hmp-inventory:configure"));
clientHandlers.get("hmp-inventory:open")(JSON.stringify({ items: [], container: {} }));
assert.strictEqual(createdViewUrl, "fw://resources/hmp-inventory/dist/index.html");
clientHandlers.get("hmp-inventory:configure")(JSON.stringify({
    contract: "hmp.inventory.ui/v1",
    url: "fw://resources/my-inventory-ui/dist/index.html",
}));
assert.strictEqual(createdViewUrl, "fw://resources/my-inventory-ui/dist/index.html");
assert.strictEqual(destroyedViews, 1);
assert.ok(webHandlers.has("use"));
assert.ok(emittedToServer.some((event) => event.name === "hmp-inventory:ready"));
const pagePath = path.resolve(__dirname, "..", "dist", "index.html");
assert.ok(fs.existsSync(pagePath));
const page = fs.readFileSync(pagePath, "utf8");
assert.match(page, /event\.key==="Escape"\)\{event\.preventDefault\(\);send\("close"/, "Escape closes the screen");
assert.match(page, /selected=selected&&visible\(\)\.find\(item=>sameItem\(item,selected\)\)\|\|null;render\(\)/, "a refresh keeps the selected item");
new Function(page.match(/<script>([\s\S]*)<\/script>/)[1]);
assert.ok(fs.existsSync(path.resolve(__dirname, "..", "dist", "icons", "potion.svg")));
assert.ok(fs.existsSync(path.resolve(__dirname, "..", "dist", "arcanum", "fonts", "Cinzel-Variable.ttf")));
assert.ok(fs.existsSync(path.resolve(__dirname, "..", "dist", "arcanum", "fonts", "Spectral-Regular.ttf")));
Promise.all([screenRefreshed, usedAsText]).then(([refreshed]) => {
    assert.deepStrictEqual(nativeUses, ["WoundCleaning", "WoundCleaning"], "a use payload reaches the item whether the host parsed it or not");
    assert.strictEqual(refreshed, true, "an open screen is sent a new model when the authoritative native rows change");
    console.log("hmp-inventory bundle contract passed");
});
