const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const serverExports = new Map();
const serverHandlers = new Map();
const serverBroadcasts = [];
const logger = { info() {}, warn() {}, error() {}, debug() {} };
global.Exports = { register: (name, value) => serverExports.set(name, value) };
const input = { controls: { acquire: () => ({ release: () => true }) } };
global.Imports = { get: (name) => {
    if (name === "hmp-lib") return {
        logger: { create: () => logger },
        input,
        config: { load: (_candidates, options) => ({ ...options.defaults }), env: { boolean: (_value, fallback) => fallback } },
    };
    throw new Error(`Unexpected import ${name}`);
} };
global.Events = {
    on: (name, handler) => serverHandlers.set(name, handler),
    onClient: (name, handler) => serverHandlers.set(`client:${name}`, handler),
    emitAllClients: (name, payload) => serverBroadcasts.push({ name, payload }),
};

require(path.resolve(__dirname, "..", "dist", "server.js"));
assert.deepStrictEqual([...serverExports.keys()], ["notify", "alert", "input", "context", "progress", "contest", "close", "status", "fonts"]);
assert.deepStrictEqual(serverExports.get("fonts")(), { display: "arcanum-display", body: "arcanum-body" });
assert.deepStrictEqual(serverBroadcasts, [{ name: "hmp-ui:world-fonts", payload: JSON.stringify({ enabled: true }) }]);
const fontAnswers = [];
assert.strictEqual(serverHandlers.get("client:hmp-ui:ready")({ id: 1, emit: (name, payload) => fontAnswers.push({ name, payload }) }), true);
assert.deepStrictEqual(fontAnswers, [{ name: "hmp-ui:world-fonts", payload: JSON.stringify({ enabled: true }) }]);
assert.ok(serverHandlers.has("client:hmp-ui:response"));
assert.ok(serverHandlers.has("client:hmp-ui:change"));
assert.ok(serverHandlers.has("playerDisconnect"));

const clientExports = new Map();
const clientHandlers = new Map();
const webHandlers = new Map();
const pageEvents = [];
global.Exports = { register: (name, value) => clientExports.set(name, value) };
const clientEmits = [];
const registeredFonts = [];
global.Events = {
    on: (name, handler) => clientHandlers.set(name, handler),
    emitServer: (name, payload) => clientEmits.push({ name, payload }),
};
global.Fonts = { register: (family, faces) => registeredFonts.push({ family, faces }) };
global.Web = {
    createView: () => 1,
    destroyView: () => true,
    showView: () => true,
    hideView: () => true,
    focusView: () => true,
    emit: (_view, name, payload) => pageEvents.push({ name, payload }),
    on: (_view, name, handler) => webHandlers.set(name, handler),
};
global.Game = { notify() {}, lockControls() {}, areControlsLocked: () => false };

require(path.resolve(__dirname, "..", "dist", "client.js"));
assert.deepStrictEqual([...clientExports.keys()], ["notify", "alert", "input", "context", "progress", "contest", "close", "status"]);
assert.ok(clientHandlers.has("hmp-ui:request"));
assert.ok(clientHandlers.has("hmp-ui:notify"));
assert.ok(clientHandlers.has("hmp-ui:contest"));
// The client asks the server about world fonts, and registers them from files its build shipped.
assert.deepStrictEqual(clientEmits, [{ name: "hmp-ui:ready", payload: "{}" }]);
clientHandlers.get("hmp-ui:world-fonts")(JSON.stringify({ enabled: true }));
assert.deepStrictEqual(registeredFonts.map((font) => font.family), ["arcanum-display", "arcanum-body"]);
const fontFiles = registeredFonts.flatMap((font) => typeof font.faces === "string" ? [font.faces] : Object.values(font.faces));
for (const file of fontFiles) assert.ok(fs.existsSync(path.resolve(__dirname, "..", file)), `${file} ships with the resource`);
assert.deepStrictEqual(clientExports.get("status")().worldFonts, ["arcanum-display", "arcanum-body"]);
// The strip names its key by the layout's own label, from Key.getLabel.
global.Key = { getLabel: (key) => `layout-${key}` };
clientHandlers.get("hmp-ui:contest")(JSON.stringify({ left: "A", right: "B", value: 0.6, key: "e", hint: "Press to push" }));
clientExports.get("notify")("Bundle ready");
assert.ok(webHandlers.has("ready"));
assert.ok(webHandlers.has("response"));
assert.ok(webHandlers.has("change"));
webHandlers.get("ready")();
assert.strictEqual(pageEvents.find((entry) => entry.name === "contest").payload.keyLabel, "layout-e");
const pagePath = path.resolve(__dirname, "..", "dist", "index.html");
assert.ok(fs.existsSync(pagePath));
const page = fs.readFileSync(pagePath, "utf8");
assert.match(page, /className=\"select-option\"|node\(\"button\",\"select-option\"/);
assert.match(page, /select-search/);
assert.match(page, /Showing 80 of/);
assert.doesNotMatch(page, /node\(\"select\"\)/);
assert.match(page, /input\.type="range"/);
assert.match(page, /send\("change"/);
assert.doesNotMatch(page, /<select\b/i);
assert.match(page, /href="arcanum\/tokens\.css"/);
assert.doesNotMatch(page, /reportValidity/);
assert.match(page, /aria-describedby/);
// An input dialog starts in its first field, and Enter submits it whatever the number of fields.
assert.match(page, /\(field\|\|confirm\)\.focus\(\)/);
assert.match(page, /payload\.allowCancel!==false,rows\[0\]\?\.target\)/);
assert.match(page, /enter\.type="submit";enter\.hidden=true;form\.appendChild\(enter\)/);
// The contest strip never takes the pointer and keeps still for players who ask for reduced motion.
assert.match(page, /id="contest"/);
assert.match(page, /#contest \{[^}]*pointer-events:none/);
assert.match(page, /@media \(prefers-reduced-motion: reduce\) \{.*#contest\.open,#contest\.leave/);
assert.match(page, /addEventListener\("contest"/);
// The strip sits under the dialog overlay, and the page's idle names the last strip it saw.
assert.match(page, /#contest \{[^}]*z-index:5;/);
assert.match(page, /#overlay \{[^}]*z-index:10;/);
// Both ways the page goes idle (last toast gone, strip closed) name the newest toast and strip it saw.
assert.strictEqual(page.match(/send\("idle",\{contest:contestSeen,toast:toastSeen\}\)/g)?.length, 2);
assert.doesNotMatch(page, /send\("idle",\{contest:contestSeen\}\)/);
assert.match(page, /toastSeen=Math\.max\(toastSeen,Number\(payload\.version\)\)/);
const inlineScript = page.match(/<script>([\s\S]*)<\/script>/)?.[1];
assert.ok(inlineScript);
new Function(inlineScript);
assert.ok(fs.existsSync(path.resolve(__dirname, "..", "dist", "arcanum", "tokens.css")));
assert.ok(fs.existsSync(path.resolve(__dirname, "..", "dist", "arcanum", "fonts", "Cinzel-Variable.ttf")));
assert.ok(fs.existsSync(path.resolve(__dirname, "..", "dist", "arcanum", "fonts", "Spectral-Regular.ttf")));
assert.ok(!fs.existsSync(path.resolve(__dirname, "..", "dist", "fonts")));
console.log("hmp-ui bundle contract passed");
