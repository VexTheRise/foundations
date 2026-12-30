const assert = require("node:assert");
const path = require("node:path");

const manifest = require(path.resolve(__dirname, "..", "package.json"));
assert.deepStrictEqual(manifest.mafiahub.clientScripts, ["dist/client.js"]);
assert.ok(!manifest.mafiahub.files.some((file) => file.endsWith(".html")));

const serverExports = new Map();
const serverHandlers = new Map();
const warnings = [];
const logger = { info() {}, warn(message) { warnings.push(message); }, error() {}, debug() {} };
const configured = {
    definitions: [{ id: "Firestorm", base: "Confringo", stats: { damage: 40 } }, { id: "Icebolt", base: "Typo" }],
    lessons: [{ id: "FirestormLesson", spell: "Firestorm", lesson: { title: "Firestorm", look: "Incendio" } }],
    speech: { enabled: true },
    castTargets: { enabled: true },
};
const serverReplies = [];
const chat = [];
const metadata = new Map();
let activeCharacter = null;
const player = { id: 1, nickname: "Smoke", emit(name, payload) { serverReplies.push({ name, payload }); }, sendChat(message) { chat.push(message); } };
const coreSession = { playerId: 1, sessionId: "test" };
const core = {
    sessions: { isReady: () => true, get: () => ({ ...coreSession }) },
    characters: { active: () => activeCharacter },
    groups: { effective: async () => [], has: async () => true, staff: async () => true },
    metadata: {
        getCharacter: async (id, key) => metadata.get(`${id}:${key}`),
        setCharacter: async (id, key, value) => { metadata.set(`${id}:${key}`, value); return value; },
    },
};
global.Exports = { register: (name, value) => serverExports.set(name, value) };
global.Imports = { get: (name) => {
    if (name === "hmp-lib") return {
        logger: { create: () => logger },
        config: { load: (_path, options) => ({ ...options.defaults, ...configured }), env: { boolean: (_value, fallback) => fallback } },
        player: { find: () => player },
    };
    if (name === "hmp-core") return core;
    throw new Error(`Unexpected import ${name}`);
} };
global.PlayerManager = { getAll: () => [player], getById: (id) => id === player.id ? player : null };
const serverEmits = [];
global.Events = {
    on: (name, handler) => serverHandlers.set(name, handler),
    onClient: (name, handler) => serverHandlers.set(`client:${name}`, handler),
    emit: (name, payload) => serverEmits.push({ name, payload }),
};
const serverEventApi = global.Events;
const serverBundle = path.resolve(__dirname, "..", "dist", "server.js");
// HogwartsMP 1.9.2 has no server Spells global: configured definitions are skipped, not fatal.
require(serverBundle);
assert.ok(warnings.some((message) => message.includes("need a HogwartsMP host with Spells.define")));
assert.strictEqual(serverExports.get("definitions").supported(), false);
assert.strictEqual(serverExports.get("catalog").resolve("Firestorm"), null);
const olderCastRelay = serverHandlers.get("client:hmp-spells:cast");
delete require.cache[serverBundle];
const definedSpells = new Map();
const removedSpells = [];
global.Spells = {
    define(definition) {
        if (definition.base !== "Confringo") throw new TypeError(`Spells.define: base '${definition.base}' is not a player spell`);
        const stored = { ...definition, lock: `Spell_${definition.id}` };
        definedSpells.set(definition.id.toLowerCase(), stored);
        return stored;
    },
    remove(id) { removedSpells.push(id); return definedSpells.delete(id.toLowerCase()); },
    get: (id) => definedSpells.get(id.toLowerCase()) || null,
    list: () => [...definedSpells.values()],
};
warnings.length = 0;
require(serverBundle);
assert.deepStrictEqual([...definedSpells.keys()], ["firestorm"], "configured definitions reach the host");
assert.ok(warnings.some((message) => message.includes("Could not define spell 'Icebolt'")), "a definition the host refuses leaves the others");
assert.strictEqual(serverExports.get("catalog").resolve("firestorm"), "Spell_Firestorm");
assert.strictEqual(serverExports.get("definitions").list("hmp-spells")[0].resource, "hmp-spells");
assert.deepStrictEqual([...serverExports.keys()], ["catalog", "policy", "rules", "providers", "definitions", "grants", "lessons", "loadouts", "casting", "cooldown", "clearCooldowns", "castRecord", "status"]);
assert.ok(serverHandlers.has("client:hmp-spells:ready"));
assert.ok(serverHandlers.has("client:hmp-spells:assignments"));
assert.ok(serverHandlers.has("client:hmp-spells:cast"));
assert.ok(serverHandlers.has("client:hmp-spells:stopped"));
assert.ok(serverHandlers.has("client:hmp-spells:lesson-finished"));
assert.ok(serverHandlers.has("playerSpellCast"));
assert.ok(serverHandlers.has("worldReady"));
assert.ok(serverHandlers.has("loadingFinished"));
assert.ok(serverHandlers.has("hmp:groups:changed"));

const clientExports = new Map();
const clientHandlers = new Map();
const clientEmits = [];
global.Exports = { register: (name, value) => clientExports.set(name, value) };
global.Imports = { get: (name) => {
    if (name === "hmp-lib") return {
        logger: { create: () => logger },
        get input() { throw new Error("spell persistence must not install custom key bindings"); },
    };
    throw new Error(`Unexpected client import ${name}`);
} };
global.Events = {
    on: (name, handler) => clientHandlers.set(name, handler),
    emitServer: (name, payload) => clientEmits.push({ name, payload }),
};
global.Spells = {
    setPolicy() {}, currentLoadout: () => 0,
    loadout: (index = 0) => ({
        index, current: 0, source: "quick-actions",
        slots: index === 0 ? ["Bombarda", null, null, null] : [null, null, null, null],
    }), setLoadoutSlot: () => true,
    cast: (slot) => ({ accepted: true, slot, spellName: "Lumos", reason: null }),
    castRecord: (path) => ({ accepted: true, slot: -1, spellName: path, reason: null }),
};
global.Game = { notify() {} };
require(path.resolve(__dirname, "..", "dist", "client.js"));
assert.deepStrictEqual([...clientExports.keys()], ["clientStatus", "loadout", "cooldowns", "setLoadoutSlot", "cast", "castSpell", "importNativeAssignments", "castingState"]);
// A HogwartsMP 1.15 client has no LocalPlayer casting holds and no fizzle: the server's word is kept, nothing throws.
clientHandlers.get("hmp-spells:casting")(JSON.stringify({ casting: true, aim: true }));
assert.deepStrictEqual(clientExports.get("castingState")(), { casting: true, aim: true });
assert.strictEqual(clientHandlers.get("hmp-spells:fizzle")(JSON.stringify({ spell: "Lumos", reason: "casting-locked" })), false);
assert.ok(clientHandlers.has("hmp-spells:policy"));
assert.ok(clientHandlers.has("hmp-spells:assignments-saved"));
assert.ok(clientHandlers.has("spellAssignment"));
assert.ok(clientHandlers.has("spellCast"));
assert.deepStrictEqual(clientEmits.map((event) => event.name), ["hmp-spells:ready"]);
clientHandlers.get("hmp-spells:policy")({
    unlockSpells: ["Spell_Lumos"], bonusLoadouts: null, characterId: 1,
    assignments: [[null, null, null, null], [null, null, null, null], [null, null, null, null], [null, null, null, null]],
});
clientHandlers.get("spellAssignment")({ source: "native-menu" });
assert.strictEqual(clientEmits.at(-1).name, "hmp-spells:assignments");
assert.strictEqual(JSON.parse(clientEmits.at(-1).payload).assignments[0][0], "native:Bombarda");
clientHandlers.get("spellCast")("/Game/Spells/Lumos/DA_LumosSpellRecord");
clientHandlers.get("spellStopped")("/Game/Spells/Lumos/DA_LumosSpellRecord");
assert.deepStrictEqual(JSON.parse(clientEmits.at(-1).payload), { spell: "/Game/Spells/Lumos/DA_LumosSpellRecord", name: "Lumos" });
assert.strictEqual(clientEmits.at(-1).name, "hmp-spells:stopped");
// HogwartsMP 1.10 has no Spells.cooldowns: there are none to report, and a press goes to the game.
assert.strictEqual(clientExports.get("cooldowns")(), null);
assert.strictEqual(clientExports.get("cast")(0).accepted, true);
assert.ok(clientHandlers.has("hmp-spells:lesson-cancel"));
assert.ok(clientHandlers.has("spellLearningFinished"));
// HogwartsMP 1.9.2 has no SpellLearning.define, so an offered lesson fails as unsupported.
clientHandlers.get("hmp-spells:lesson")(JSON.stringify({ token: 1, id: "FirestormLesson", lesson: { title: "Firestorm" } }));
assert.deepStrictEqual([clientEmits.at(-1).name, JSON.parse(clientEmits.at(-1).payload)], ["hmp-spells:lesson-finished", { token: 1, status: "failed", reason: "unsupported" }]);
// HogwartsMP 1.15 has no Speech: a policy that turns it on changes nothing and throws nothing.
clientHandlers.get("hmp-spells:policy")({ unlockSpells: ["Spell_Lumos"], bonusLoadouts: null, characterId: 1, assignments: null, speech: true });
assert.strictEqual(clientHandlers.get("hmp-spells:speech-cast")(JSON.stringify({ id: "Lumos" })), false);
clientHandlers.get("resourceStop")("hmp-spells");
// ArcaneMP 1.16: the lock goes through the host's own casting and aim holds, and a refused cast fizzles.
const holds = [];
let fizzles = 0;
global.LocalPlayer = {
    setCastingEnabled: (enabled) => holds.push(`casting ${enabled}`),
    setAimEnabled: (enabled) => holds.push(`aim ${enabled}`),
};
global.Spells.fizzle = () => { fizzles++; return true; };
clientExports.clear();
clientHandlers.clear();
delete require.cache[path.resolve(__dirname, "..", "dist", "client.js")];
require(path.resolve(__dirname, "..", "dist", "client.js"));
clientHandlers.get("hmp-spells:casting")(JSON.stringify({ casting: true, aim: false }));
assert.deepStrictEqual(holds.splice(0), ["casting false"]);
assert.strictEqual(clientHandlers.get("hmp-spells:fizzle")(JSON.stringify({ spell: "Lumos", reason: "casting-locked" })), true);
assert.strictEqual(fizzles, 1);
// ArcaneMP 1.16 has no Spells.blockCasts: the client keeps the list, and the server refuses those casts itself.
assert.deepStrictEqual(clientHandlers.get("hmp-spells:blocks")(JSON.stringify({ spells: ["DA_LumosSpellRecord"], fizzle: true })), ["DA_LumosSpellRecord"]);
clientHandlers.get("resourceStop")("hmp-spells");
assert.deepStrictEqual(holds.splice(0), ["casting true"], "stopping hmp-spells gives the casting hold back");
// ArcaneMP 1.17: one host block holds every spell the server sends, and a cast it refused is relayed.
const hostBlocks = [];
global.Spells.blockCasts = (spells, options) => hostBlocks.push([spells, options]);
global.Spells.unblockCasts = () => { hostBlocks.push("unblock"); return true; };
clientHandlers.clear();
clientEmits.length = 0;
delete require.cache[path.resolve(__dirname, "..", "dist", "client.js")];
require(path.resolve(__dirname, "..", "dist", "client.js"));
clientHandlers.get("localSpellCastBlocked")("/Game/Spells/Lumos/DA_LumosSpellRecord");
assert.deepStrictEqual(clientEmits.map((event) => event.name), ["hmp-spells:ready"], "another resource's block is not ours to report");
assert.strictEqual(clientHandlers.get("hmp-spells:cast-record")(JSON.stringify({ spell: "Nox" })), true, "the server's own cast goes to Spells.castRecord");
clientHandlers.get("hmp-spells:blocks")(JSON.stringify({ spells: ["DA_LumosSpellRecord"], fizzle: true }));
assert.deepStrictEqual(hostBlocks.splice(0), [[["DA_LumosSpellRecord"], { fizzle: true }]]);
clientHandlers.get("localSpellCastBlocked")("/Game/Spells/Lumos/DA_LumosSpellRecord");
assert.deepStrictEqual([clientEmits.at(-1).name, JSON.parse(clientEmits.at(-1).payload)], ["hmp-spells:blocked", { spell: "/Game/Spells/Lumos/DA_LumosSpellRecord", name: "Lumos" }]);
clientHandlers.get("resourceStop")("hmp-spells");
assert.deepStrictEqual(hostBlocks.splice(0), ["unblock"], "stopping hmp-spells ends its block");
holds.length = 0;
// ArcaneMP 1.16: the client listens for the unlocked spells, forwards what it hears and casts what the server agrees to.
const heardLists = [];
global.Speech = {
    listen: (ids) => heardLists.push([...ids]), stop: () => heardLists.push([]),
    isAvailable: () => true, incantations: () => ["Lumos", "Accio"],
};
clientHandlers.clear();
clientEmits.length = 0;
delete require.cache[path.resolve(__dirname, "..", "dist", "client.js")];
require(path.resolve(__dirname, "..", "dist", "client.js"));
clientHandlers.get("hmp-spells:policy")({
    unlockSpells: ["Spell_Lumos"], bonusLoadouts: null, characterId: 1, speech: true,
    assignments: [["native:Lumos", null, null, null], [null, null, null, null], [null, null, null, null], [null, null, null, null]],
});
assert.deepStrictEqual(heardLists.splice(0), [["Lumos"]]);
clientHandlers.get("incantation")({ id: "Lumos" });
assert.deepStrictEqual([clientEmits.at(-1).name, JSON.parse(clientEmits.at(-1).payload)], ["hmp-spells:incantation", { id: "Lumos" }]);
assert.strictEqual(clientHandlers.get("hmp-spells:speech-cast")(JSON.stringify({ id: "Lumos" })), true);
// A client under a casting lock casts nothing it is told to, even if a cast crossed the lock on its way.
clientHandlers.get("hmp-spells:casting")(JSON.stringify({ casting: true, aim: false }));
assert.strictEqual(clientHandlers.get("hmp-spells:speech-cast")(JSON.stringify({ id: "Lumos" })), false, "a locked client casts nothing it heard");
clientHandlers.get("hmp-spells:casting")(JSON.stringify({ casting: false, aim: false }));
assert.deepStrictEqual(holds.splice(0), ["casting false", "casting true"]);
clientHandlers.get("resourceStop")("hmp-spells");
assert.deepStrictEqual(heardLists.splice(0), [[]], "stopping hmp-spells stops listening");
async function assignmentSaveContract() {
    // Defining the configured spells re-syncs connected players; start from a quiet reply log.
    await new Promise(setImmediate);
    serverReplies.length = 0;
    global.Events = serverEventApi;
    activeCharacter = { id: 1 };
    const assignments = [
        ["native:Expulso", null, null, null], [null, null, null, null],
        [null, null, null, null], [null, null, null, null],
    ];
    const save = serverHandlers.get("client:hmp-spells:assignments");
    save(player, JSON.stringify({ characterId: 1, assignments, revision: 1 }));
    // The network handler is fire-and-forget; let its in-memory persistence chain finish.
    await new Promise(setImmediate);
    assert.deepStrictEqual(metadata.get("1:hmp-spells:loadout-assignments").assignments, assignments);
    assert.deepStrictEqual(serverReplies.map((reply) => reply.name), ["hmp-spells:assignments-saved"],
        "native/API client saves must acknowledge without echoing a policy that rewrites the open menu");
    assert.deepStrictEqual(JSON.parse(serverReplies[0].payload), { characterId: 1, assignments });
    // One more within the second waits, and is saved before the character unloads.
    save(player, JSON.stringify({ characterId: 1, assignments, revision: 2 }));
    await new Promise(setImmediate);
    assert.strictEqual(serverReplies.length, 1);
    serverHandlers.get("hmp:character:unloading")({ session: { player }, character: activeCharacter });
    await new Promise(setImmediate);
    assert.deepStrictEqual(serverReplies.map((reply) => reply.name), ["hmp-spells:assignments-saved", "hmp-spells:assignments-saved"]);
    save(player, JSON.stringify({ characterId: 2, assignments }));
    await new Promise(setImmediate);
    assert.strictEqual(serverReplies.length, 2, "stale-character submissions remain rejected");
    assert.strictEqual(metadata.has("2:hmp-spells:loadout-assignments"), false);
    // Another resource's slot comes after the ones the client sent before it, and its policy names the last of those.
    const filled = [["native:Expulso", null, null, "native:Lumos"], ...assignments.slice(1)];
    save(player, JSON.stringify({ characterId: 1, assignments: filled, revision: 3 }));
    await serverExports.get("loadouts").setSlot(player, 0, 1, "native:Accio");
    assert.deepStrictEqual(metadata.get("1:hmp-spells:loadout-assignments").assignments[0], ["native:Expulso", "native:Accio", null, "native:Lumos"]);
    assert.strictEqual(JSON.parse(serverReplies.at(-1).payload).assignmentsRevision, 3);
    assert.strictEqual(serverReplies.at(-1).name, "hmp-spells:policy", "server API mutations still update the client");
    assert.strictEqual(JSON.parse(serverReplies.at(-1).payload).bonusLoadouts, 0);
    await serverExports.get("loadouts").set(player, 3);
    assert.strictEqual(JSON.parse(serverReplies.at(-1).payload).bonusLoadouts, 3);
    activeCharacter = { id: 2 };
    await serverExports.get("policy").sync(player);
    assert.strictEqual(JSON.parse(serverReplies.at(-1).payload).bonusLoadouts, 0);
    activeCharacter = { id: 1 };
    await serverExports.get("policy").sync(player);
    assert.strictEqual(JSON.parse(serverReplies.at(-1).payload).bonusLoadouts, 3);
    assert.ok(JSON.parse(serverReplies.at(-1).payload).lockSpells.includes("Spell_Firestorm"), "an ungranted defined spell is re-locked");
    // The lesson is how it is learned: /spells teach offers it and the client's result settles it.
    serverHandlers.get("chatCommand")(player, "", "spells", ["teach", "me", "FirestormLesson"]);
    await new Promise(setImmediate);
    assert.ok(chat.at(-1).includes("offered the 'FirestormLesson' lesson"), chat.at(-1));
    const offer = serverReplies.at(-1);
    assert.strictEqual(offer.name, "hmp-spells:lesson");
    assert.deepStrictEqual(JSON.parse(offer.payload).lesson, { title: "Firestorm", look: "Incendio" });
    serverHandlers.get("client:hmp-spells:lesson-finished")(player, JSON.stringify({ token: JSON.parse(offer.payload).token, status: "completed", reason: null }));
    await new Promise(setImmediate);
    assert.ok(JSON.parse(serverReplies.at(-1).payload).unlockSpells.includes("Spell_Firestorm"));
    assert.strictEqual(serverEmits.find((event) => event.name === "hmp:spells:lesson").payload.granted, true);

    // A missed policy push must not leave a saved lesson without its outcome.
    activeCharacter = { id: 2 };
    assert.strictEqual(await serverExports.get("lessons").offer(player, "FirestormLesson"), true);
    const token = JSON.parse(serverReplies.at(-1).payload).token;
    const before = serverEmits.length;
    const send = player.emit;
    player.emit = () => { throw new Error("send failed"); };
    serverHandlers.get("client:hmp-spells:lesson-finished")(player, JSON.stringify({ token, status: "completed" }));
    await new Promise(setImmediate);
    player.emit = send;
    assert.ok(metadata.get("2:hmp-spells:entitlements").spells.includes("Spell_Firestorm"));
    assert.deepStrictEqual(serverEmits.slice(before).map(({ name }) => name), ["hmp:spells:granted", "hmp:spells:lesson"]);
    assert.strictEqual(serverEmits.at(-1).payload.status, "completed");
    assert.strictEqual(serverEmits.at(-1).payload.granted, true);
    assert.ok(warnings.some((message) => message.includes("character 2: send failed")));
    activeCharacter = { id: 1 };

    // A defined spell's cast comes from the host's playerSpellCast alone; the client relay still
    // reports the game's spells, as it does on an older host.
    const casts = () => serverEmits.filter((event) => event.name === "hmp:spells:cast").map((event) => event.payload);
    olderCastRelay(player, JSON.stringify({ spell: "/Game/Spells/Lumos/DA_LumosSpellRecord", name: "Lumos" }));
    await new Promise(setImmediate);
    assert.deepStrictEqual(casts().map((report) => [report.name, report.lockId, report.advisory]), [["Lumos", "Spell_Lumos", true]]);
    serverEmits.length = 0;
    serverHandlers.get("client:hmp-spells:cast")(player, JSON.stringify({ spell: "Firestorm", name: "" }));
    serverHandlers.get("client:hmp-spells:cast")(player, JSON.stringify({ spell: "/Game/Spells/Lumos/DA_LumosSpellRecord", name: "Lumos" }));
    serverHandlers.get("playerSpellCast")(player, "Firestorm", { aimYaw: 90, wand: { x: 1, y: 2, z: 3 } });
    await new Promise(setImmediate);
    assert.deepStrictEqual(casts().map((report) => report.name), ["Lumos", "Firestorm"], "each defined cast is reported once");
    assert.deepStrictEqual(casts()[1], {
        ...casts()[1], spell: "Firestorm", lockId: "Spell_Firestorm", entitled: true, advisory: true,
        cast: { aimYaw: 90, wand: { x: 1, y: 2, z: 3 } },
    });
    assert.strictEqual(casts()[0].cast, undefined);

    // No host event reports a toggle going off: the client relays each, a defined one by its id.
    const stops = () => serverEmits.filter((event) => event.name === "hmp:spells:stopped").map((event) => event.payload);
    serverHandlers.get("client:hmp-spells:stopped")(player, JSON.stringify({ spell: "/Game/Spells/Lumos/DA_LumosSpellRecord", name: "Lumos" }));
    serverHandlers.get("client:hmp-spells:stopped")(player, JSON.stringify({ spell: "Firestorm", name: "" }));
    await new Promise(setImmediate);
    assert.deepStrictEqual(stops().map((report) => [report.spell, report.name, report.lockId, report.entitled, report.advisory, "cast" in report]), [
        ["/Game/Spells/Lumos/DA_LumosSpellRecord", "Lumos", "Spell_Lumos", false, true, false],
        ["Firestorm", "Firestorm", "Spell_Firestorm", true, true, false],
    ]);

    // The casting lock: owner-scoped, sent to the client, and a cast under it is refused with a fizzle.
    const casting = serverExports.get("casting");
    serverReplies.length = 0;
    serverEmits.length = 0;
    assert.strictEqual(casting.lock(player, { resource: "hmp-arena", reason: "countdown" }), true);
    assert.deepStrictEqual(serverReplies.map((reply) => [reply.name, JSON.parse(reply.payload)]), [["hmp-spells:casting", { casting: true, aim: true }]]);
    serverHandlers.get("playerSpellCast")(player, "Firestorm", { aimYaw: 0, wand: { x: 0, y: 0, z: 0 }, target: null });
    await new Promise(setImmediate);
    assert.deepStrictEqual(casts(), [], "a cast under a casting lock is not reported");
    assert.strictEqual(serverEmits.at(-1).name, "hmp:spells:cast-refused");
    assert.strictEqual(serverEmits.at(-1).payload.reason, "casting-locked");
    assert.deepStrictEqual(JSON.parse(serverReplies.at(-1).payload), { spell: "Firestorm", reason: "casting-locked" });
    assert.strictEqual(serverReplies.at(-1).name, "hmp-spells:fizzle");
    // A Nox under a lock: refused on a client that can't cast Nox, as before. On ArcaneMP 1.18 the Nox the server sent
    // reports as Nox or as Lumos and is never refused, but a client's name for a cast changes nothing.
    const refusals = () => serverEmits.filter((event) => event.name === "hmp:spells:cast-refused").map((event) => event.payload.spell);
    serverEmits.length = 0;
    serverHandlers.get("client:hmp-spells:cast")(player, JSON.stringify({ spell: "/Game/Spells/Nox/DA_NoxSpellRecord", name: "Nox" }));
    assert.deepStrictEqual(refusals(), ["/Game/Spells/Nox/DA_NoxSpellRecord"], "an older client's Nox is refused");
    player.setSpellCooldown = () => undefined;
    assert.strictEqual(serverExports.get("castRecord")(player, "Nox"), true);
    serverEmits.length = 0;
    serverHandlers.get("client:hmp-spells:cast")(player, JSON.stringify({ spell: "/Game/Spells/Lumos/DA_LumosSpellRecord", name: "Lumos" }));
    serverHandlers.get("client:hmp-spells:cast")(player, JSON.stringify({ spell: "Nox", name: "" }));
    serverHandlers.get("client:hmp-spells:cast")(player, JSON.stringify({ spell: "/Game/Spells/Accio/DA_AccioSpellRecord", name: "Nox" }));
    await new Promise(setImmediate);
    assert.deepStrictEqual(refusals(), ["/Game/Spells/Accio/DA_AccioSpellRecord"], "only the reported spell is taken for Nox");
    assert.deepStrictEqual(serverEmits.filter((event) => event.name === "hmp:spells:cast").map((event) => event.payload.spell), ["/Game/Spells/Lumos/DA_LumosSpellRecord", "Nox"]);
    delete player.setSpellCooldown;
    serverReplies.length = 0;
    serverHandlers.get("client:hmp-spells:ready")(player);
    assert.deepStrictEqual(serverReplies[0] && JSON.parse(serverReplies[0].payload), { casting: true, aim: true }, "a restarted client gets the standing lock back");
    serverHandlers.get("resourceStop")("hmp-arena");
    assert.strictEqual(casting.isLocked(player), false, "a stopping resource takes its locks with it");
    // A block refuses only its spells: the client is told, a reported cast of one is refused, and the client's own
    // refusal is reported without a second fizzle.
    serverReplies.length = 0;
    serverEmits.length = 0;
    assert.strictEqual(casting.block(player, { resource: "hmp-arena", spells: ["Firestorm", "DA_LumosSpellRecord"] }), true);
    assert.deepStrictEqual(serverReplies.map((reply) => [reply.name, JSON.parse(reply.payload)]), [["hmp-spells:blocks", { spells: ["Firestorm", "DA_LumosSpellRecord"], fizzle: true }]]);
    serverHandlers.get("playerSpellCast")(player, "Firestorm", { aimYaw: 0, wand: { x: 0, y: 0, z: 0 }, target: null });
    serverHandlers.get("client:hmp-spells:cast")(player, JSON.stringify({ spell: "/Game/Spells/Accio/DA_AccioSpellRecord", name: "Accio" }));
    await new Promise(setImmediate);
    assert.deepStrictEqual(serverEmits.map((event) => [event.name, event.payload.reason ?? event.payload.name]), [["hmp:spells:cast-refused", "spell-blocked"], ["hmp:spells:cast", "Accio"]]);
    serverReplies.length = 0;
    serverEmits.length = 0;
    serverHandlers.get("client:hmp-spells:blocked")(player, JSON.stringify({ spell: "/Game/Spells/Lumos/DA_LumosSpellRecord", name: "Lumos" }));
    serverHandlers.get("client:hmp-spells:blocked")(player, JSON.stringify({ spell: "/Game/Spells/Accio/DA_AccioSpellRecord", name: "Accio" }));
    assert.deepStrictEqual(serverEmits.map((event) => [event.payload.name, event.payload.reason]), [["Lumos", "spell-blocked"]], "only a spell the server blocks");
    assert.deepStrictEqual(serverReplies, [], "the client fizzled it already");
    serverHandlers.get("resourceStop")("hmp-arena");
    assert.deepStrictEqual(casting.blocks(player), [], "a stopping resource takes its blocks with it");
    assert.deepStrictEqual(JSON.parse(serverReplies.at(-1).payload).spells, []);
    // A fresh second of cast reports for what follows.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    // ArcaneMP 1.16 reports the target: with castTargets on, one past maxDistance (80 m), or one the server can't find, is refused.
    player.position = { x: 0, y: 0, z: 0 };
    player.virtualWorld = 0;
    serverEmits.length = 0;
    serverHandlers.get("playerSpellCast")(player, "Firestorm", { aimYaw: 0, wand: { x: 0, y: 0, z: 0 }, target: { kind: "point", id: null, point: { x: 8100, y: 0, z: 0 } } });
    serverHandlers.get("playerSpellCast")(player, "Firestorm", { aimYaw: 0, wand: { x: 0, y: 0, z: 0 }, target: { kind: "player", id: 99, point: { x: 10, y: 0, z: 0 } } });
    serverHandlers.get("playerSpellCast")(player, "Firestorm", { aimYaw: 0, wand: { x: 0, y: 0, z: 0 }, target: { kind: "point", id: null, point: { x: 2900, y: 0, z: 0 } } });
    await new Promise(setImmediate);
    assert.deepStrictEqual(serverEmits.filter((event) => event.name === "hmp:spells:cast-refused").map((event) => event.payload.reason), ["target-range", "target-missing"]);
    assert.deepStrictEqual(casts().map((report) => report.cast.target), [{ kind: "point", id: null, point: { x: 2900, y: 0, z: 0 } }]);

    // An incantation maps only to a spell the caster's policy unlocks, and the server tells the client to cast it.
    serverReplies.length = 0;
    serverEmits.length = 0;
    const incantation = serverHandlers.get("client:hmp-spells:incantation");
    incantation(player, JSON.stringify({ id: "Stupefy" }));
    incantation(player, JSON.stringify({ id: "Incendio" }));
    await new Promise(setImmediate);
    const heard = serverEmits.filter((event) => event.name === "hmp:spells:incantation").map((event) => event.payload);
    assert.deepStrictEqual(heard.map((report) => [report.id, report.lockId, report.advisory]), [["Stupefy", "Spell_Stupefy", true]]);
    assert.deepStrictEqual(serverReplies.map((reply) => [reply.name, JSON.parse(reply.payload)]), [["hmp-spells:speech-cast", { id: "Stupefy" }]]);
    incantation(player, JSON.stringify({ id: "Stupefy" }));
    incantation(player, JSON.stringify({ id: "Spell_Stupefy" }));
    await new Promise(setImmediate);
    assert.strictEqual(serverReplies.length, 1, "past maxPerSecond, and a raw lock id, map to nothing");
    // A cooldown the server set: kept here on a host without setSpellCooldown, and checked once it is half a second old.
    assert.strictEqual(serverExports.get("cooldown")(player, "Lumos", 30, { resource: "hmp-arena" }), false);
    // A locked caster's incantation is still raised, but the server tells their client to cast nothing.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    serverReplies.length = 0;
    serverEmits.length = 0;
    assert.strictEqual(casting.lock(player, { resource: "hmp-arena", id: "speech", aim: false }), true);
    serverReplies.length = 0;
    incantation(player, JSON.stringify({ id: "Stupefy" }));
    await new Promise(setImmediate);
    assert.deepStrictEqual(serverEmits.filter((event) => event.name === "hmp:spells:incantation").map((event) => event.payload.id), ["Stupefy"]);
    assert.deepStrictEqual(serverReplies.map((reply) => reply.name), [], "a locked caster is not told to cast");
    assert.strictEqual(casting.unlock(player, "hmp-arena", "speech"), true);
    serverEmits.length = 0;
    serverHandlers.get("client:hmp-spells:cast")(player, JSON.stringify({ spell: "/Game/Spells/Lumos/DA_LumosSpellRecord", name: "Lumos" }));
    await new Promise(setImmediate);
    assert.deepStrictEqual(serverEmits.map((event) => [event.name, event.payload.reason]), [["hmp:spells:cast-refused", "cooling-down"]]);
    assert.strictEqual(serverExports.get("cooldown")(player, "Lumos", 0, { resource: "hmp-arena" }), false);
    // ArcaneMP 1.18: an unloaded character's cooldowns end on the client, and a loaded one's are sent at once, as a
    // character is often chosen after the world is ready.
    const hostCooldowns = [];
    player.setSpellCooldown = (spell, seconds) => hostCooldowns.push(`${spell} ${Math.round(seconds)}`);
    assert.strictEqual(serverExports.get("cooldown")(player, "Apparition", 60, { resource: "hmp-jail" }), true);
    hostCooldowns.length = 0;
    activeCharacter = null;
    serverHandlers.get("hmp:character:unloaded")({ session: { player }, character: { id: 1 } });
    assert.deepStrictEqual(hostCooldowns.splice(0), ["Apparition 0"]);
    activeCharacter = { id: 1 };
    serverHandlers.get("hmp:character:loaded")({ session: { player }, character: { id: 1 } });
    await new Promise(setImmediate);
    assert.deepStrictEqual(hostCooldowns.splice(0), ["Apparition 60"]);
    assert.strictEqual(serverExports.get("cooldown")(player, "Apparition", 0, { resource: "hmp-jail" }), true);
    delete player.setSpellCooldown;

    serverHandlers.get("resourceStop")("hmp-spells");
    assert.deepStrictEqual(removedSpells, ["Firestorm"], "stopping hmp-spells removes the spells it defined");
}

async function groupChangeContract() {
    const synced = [];
    const owner = { id: 2, nickname: "Owner", emit: (name) => { if (name === "hmp-spells:policy") synced.push(2); } };
    const other = { id: 3, nickname: "Other", emit: (name) => { if (name === "hmp-spells:policy") synced.push(3); } };
    core.sessions.all = () => [{ player: owner, playerId: 2, account: { id: 20 }, character: { id: 200 } }, { player: other, playerId: 3, account: { id: 30 }, character: { id: 300 } }];
    const everyone = global.PlayerManager.getAll;
    global.PlayerManager.getAll = () => [owner, other];
    const groupsChanged = async (change) => { synced.length = 0; serverHandlers.get("hmp:groups:changed")(change); await new Promise((resolve) => setTimeout(resolve, 20)); return [...synced].sort(); };
    assert.deepStrictEqual(await groupsChanged({ action: "set", ownerId: 200, group: { scope: "character", key: "auror", grade: 1 } }), [2], "a character group change syncs its character");
    assert.deepStrictEqual(await groupsChanged({ action: "remove", scope: "account", ownerId: 30, key: "admin" }), [3], "an account group removal syncs its account");
    assert.deepStrictEqual(await groupsChanged(undefined), [2, 3], "a change that names nobody syncs everyone");
    global.PlayerManager.getAll = everyone;
    delete core.sessions.all;
}

// Cast and stop reports go by the policy last resolved; every change made through Foundations reaches the next one,
// and an incantation, which the server answers by telling the client to cast, always reads the database.
async function policyCacheContract() {
    let reads = 0;
    let groups = [];
    let session = { playerId: 5, sessionId: "first", connectedAt: "same" };
    const character = { id: 50 };
    const stored = new Map();
    const handlers = new Map();
    const emits = [];
    const replies = [];
    const exported = new Map();
    const caster = { id: 5, nickname: "Caster", emit: (name, payload) => replies.push({ name, payload }) };
    const cacheCore = {
        sessions: { isReady: () => !!session, get: () => session && { ...session }, all: () => session ? [{ player: caster, ...session, account: { id: 500 }, character: { ...character } }] : [] },
        characters: { active: () => session ? { ...character } : null },
        groups: {
            effective: async () => { reads++; if (!session) throw new Error("no session"); return groups.map((group) => ({ ...group })); },
            has: async () => false,
        },
        metadata: {
            getCharacter: async (id, key) => stored.get(`${id}:${key}`),
            setCharacter: async (id, key, value) => { stored.set(`${id}:${key}`, value); return value; },
        },
    };
    const auror = [{ scope: "character", key: "auror", grade: 1, metadata: {} }];
    delete require.cache[serverBundle];
    const hostSpells = global.Spells;
    delete global.Spells;
    global.Exports = { register: (name, value) => exported.set(name, value) };
    global.Imports = { get: (name) => name === "hmp-lib" ? {
        logger: { create: () => logger },
        config: {
            load: (_path, options) => ({ ...options.defaults, maxCastReportsPerSecond: 60, speech: { enabled: true, maxPerSecond: 10 },
                rules: [{ id: "aurors", resource: "hmp-spells", priority: 100, action: "allow", spells: ["Incendio"], match: { groups: [{ key: "auror", minimumGrade: 1 }] } }] }),
            env: { boolean: (_value, fallback) => fallback },
        },
        player: { find: () => caster },
    } : cacheCore };
    global.PlayerManager = { getAll: () => [caster], getById: (id) => id === caster.id ? caster : null };
    global.Events = {
        on: (name, handler) => handlers.set(name, handler),
        onClient: (name, handler) => handlers.set(`client:${name}`, handler),
        emit: (name, payload) => emits.push({ name, payload }),
    };
    require(serverBundle);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
    const report = async (event, payload) => {
        emits.length = 0;
        handlers.get(`client:hmp-spells:${event}`)(caster, JSON.stringify(payload));
        await settle();
        return emits.find((entry) => entry.name === `hmp:spells:${event === "cast" ? "cast" : "stopped"}`)?.payload;
    };
    const incendio = async () => (await report("cast", { spell: "/Game/Spells/Incendio/DA_IncendioSpellRecord", name: "Incendio" }))?.entitled;

    handlers.get("client:hmp-spells:ready")(caster);
    await settle();
    const afterReady = reads;
    assert.strictEqual(await incendio(), false);
    assert.strictEqual(await incendio(), false);
    assert.strictEqual(reads, afterReady, "casts after the join-time sync read nothing");

    groups = auror;
    handlers.get("hmp:groups:changed")({ action: "set", ownerId: 50, group: { scope: "character", key: "auror", grade: 1 } });
    assert.strictEqual(await incendio(), true, "a group joined through hmp-core reaches the very next cast");
    assert.strictEqual((await report("stopped", { spell: "/Game/Spells/Incendio/DA_IncendioSpellRecord", name: "Incendio" })).entitled, true, "a stop report agrees with the cast");
    groups = [];
    handlers.get("hmp:groups:changed")({ action: "remove", scope: "character", ownerId: 50, key: "auror" });
    assert.strictEqual(await incendio(), false, "a group left through hmp-core takes the spell from the very next cast");
    groups = auror;
    handlers.get("hmp:groups:changed")(undefined);
    assert.strictEqual(await incendio(), true, "a change that names nobody reaches everyone's next cast");
    groups = [];
    handlers.get("hmp:groups:changed")(undefined);

    stored.set(`50:hmp-spells:entitlements`, { version: 1, spells: ["Spell_Incendio"] });
    handlers.get("hmp:metadata:changed")({ action: "set", scope: "character", ownerId: 50, key: "hmp-spells:entitlements" });
    assert.strictEqual(await incendio(), true, "a grant another resource wrote through hmp-core reaches the very next cast");
    stored.delete(`50:hmp-spells:entitlements`);
    handlers.get("hmp:metadata:changed")({ action: "delete", scope: "character", ownerId: 50, key: "hmp-spells:entitlements" });
    assert.strictEqual(await incendio(), false, "and so does its revoke");
    const beforeUnrelated = reads;
    handlers.get("hmp:metadata:changed")({ action: "set", scope: "character", ownerId: 50, key: "hmp-houses:house" });
    handlers.get("hmp:metadata:changed")({ action: "set", scope: "account", ownerId: 50, key: "hmp-spells:entitlements" });
    await incendio();
    assert.strictEqual(reads, beforeUnrelated, "other metadata, or an account's, leaves the policy kept");

    const forged = await report("cast", { spell: "/Game/Spells/Incendio/DA_IncendioSpellRecord", name: "Incendio", entitled: true, characterId: 1, policy: { unlockSpells: ["Spell_Incendio"] } });
    assert.strictEqual(forged.entitled, false, "nothing the client sends reaches the verdict");
    assert.strictEqual(forged.character.id, 50);

    // A database edit made around Foundations: the incantation reads it at once; a cast report's advisory verdict
    // within 30 s.
    groups = auror;
    replies.length = 0;
    assert.strictEqual(await incendio(), false, "a cast report may still carry the verdict from before an edit made straight in the database");
    handlers.get("client:hmp-spells:incantation")(caster, JSON.stringify({ id: "Incendio" }));
    await settle();
    assert.deepStrictEqual(replies.map((reply) => reply.name), ["hmp-spells:speech-cast"], "an incantation reads the edit at once");
    groups = [];
    replies.length = 0;
    const beforeIncantation = reads;
    handlers.get("client:hmp-spells:incantation")(caster, JSON.stringify({ id: "Incendio" }));
    await settle();
    assert.strictEqual(reads, beforeIncantation + 1, "every incantation reads the policy from the database");
    assert.deepStrictEqual(replies.map((reply) => reply.name), [], "a revoke made straight in the database stops the next incantation's cast");

    const beforeLock = reads;
    assert.strictEqual(exported.get("casting").lock(caster, { resource: "hmp-arena", id: "match", aim: false }), true);
    emits.length = 0;
    handlers.get("client:hmp-spells:cast")(caster, JSON.stringify({ spell: "/Game/Spells/Incendio/DA_IncendioSpellRecord", name: "Incendio" }));
    await settle();
    assert.deepStrictEqual(emits.map((entry) => [entry.name, entry.payload.reason]), [["hmp:spells:cast-refused", "casting-locked"]], "a casting lock still refuses first");
    assert.strictEqual(reads, beforeLock);
    exported.get("casting").unlock(caster, "hmp-arena", "match");

    await incendio();
    const beforeDisconnect = reads;
    handlers.get("playerDisconnect")(caster);
    await incendio();
    assert.strictEqual(reads, beforeDisconnect + 1, "a player who leaves is forgotten at once, so nothing is kept for them");
    session = { playerId: 5, sessionId: "second", connectedAt: "same" };
    const beforeReconnect = reads;
    await incendio();
    assert.strictEqual(reads, beforeReconnect + 1, "a player who left and came back is read again");
    session = { playerId: 5, sessionId: "third", connectedAt: "same" };
    await incendio();
    assert.strictEqual(reads, beforeReconnect + 2, "a new session on the same player id is read again");
    session = null;
    emits.length = 0;
    handlers.get("client:hmp-spells:cast")(caster, JSON.stringify({ spell: "/Game/Spells/Incendio/DA_IncendioSpellRecord", name: "Incendio" }));
    await settle();
    assert.strictEqual(emits.filter((entry) => entry.name === "hmp:spells:cast").length, 0, "no report goes out for a player whose session ended");

    handlers.get("resourceStop")("hmp-spells");
    global.Spells = hostSpells;
}

// A contract left waiting on a promise that never settles would otherwise end the process as a pass.
process.exitCode = 1;
groupChangeContract().then(assignmentSaveContract).then(policyCacheContract).then(() => { process.exitCode = 0; console.log("hmp-spells bundle contract passed"); }).catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
