const assert = require("node:assert");
const path = require("node:path");

const tick = () => new Promise((resolve) => setImmediate(resolve));
const logger = { debug() {}, info() {}, warn() {}, error() {} };
const commands = new Map();
const serverHandlers = new Map();
const chat = [];
const emitted = [];
const timers = [];

const makePlayer = (id) => ({
    id, nickname: `Player ${id}`, position: { x: 100, y: 200, z: 300 }, sent: [], messages: [],
    emit(event, payload) { this.sent.push({ event, payload: JSON.parse(payload) }); },
    sendChat(message) { this.messages.push(message); },
});
const host = makePlayer(1);
const guest = makePlayer(2);
const players = [host, guest];

const spawned = [];
const destroyed = [];
const npcs = {
    catalog: {
        list: () => [
            { id: "Goblin_Melee", label: "Goblin" },
            { id: "Spider_Small", label: "Spider" },
            { id: "Troll_Forest", label: "Forest Troll" },
            { id: "Mandrake", label: "Mandrake" },
        ],
    },
    spawn: (input) => { if (spawnsLeft <= 0) throw new Error("hmp-npcs managed NPC limit reached"); spawnsLeft -= 1; const npc = { id: 1000 + spawned.length, enemyId: input.enemyId }; spawned.push({ ...input, id: npc.id }); return npc; },
    destroy: (id, resource) => { if (npcsStopped) throw new Error("hmp-npcs is stopped"); destroyed.push({ id, resource }); return true; },
    clear: () => 0,
    // An ArcaneMP 1.18 host: owners move, and a claim is possible for any NPC still standing.
    get: (id) => { if (npcsStopped) throw new Error("hmp-npcs is stopped"); const npc = gone.has(id) ? null : spawned.find((entry) => entry.id === id); return npc ? { id, enemyId: npc.enemyId, ownerId: npc.ownerId, alive: true } : null; },
    setOwner: (id, resource, playerId) => { owned.push([id, resource, playerId]); spawned.find((entry) => entry.id === id).ownerId = playerId; return true; },
    verifyClaim: (id) => { const npc = spawned.find((entry) => entry.id === id); return npc && !destroyed.some((entry) => entry.id === id) ? { id, enemyId: npc.enemyId } : null; },
};
const owned = [];
let spawnsLeft = Infinity;
/** Enemies hmp-npcs no longer knows. */
const gone = new Set();
let npcsStopped = false;

const definitions = [];
const lifecycle = [];
let session = null;
const member = (player) => ({ playerId: player.id, nickname: player.nickname, characterId: player.id * 10, characterName: `Character ${player.id}` });
const activities = {
    definitions: { register: (definition) => { definitions.push(definition); return async () => 1; } },
    sessions: {
        create: async (player, activityId, input) => {
            session = { id: `session-${lifecycle.length}`, activityId, leaderPlayerId: player.id, participants: [member(player)], input };
            lifecycle.push({ type: "create", id: session.id });
            return session;
        },
        join: async (player, id) => { session.participants.push(member(player)); lifecycle.push({ type: "join", id }); return session; },
        start: async (id) => { lifecycle.push({ type: "start", id }); return session; },
        complete: async (id, result) => { lifecycle.push({ type: "complete", id, result }); return session; },
        cancel: async (id, context) => { lifecycle.push({ type: "cancel", id, reason: context.reason }); return session; },
        get: () => session,
    },
};

let nameFails = false;
let boardFails = false;
const board = new Map();
const bests = new Map();
const services = {
    "hmp-lib": {
        logger: { create: () => logger },
        config: { load: (_candidates, options) => options.defaults },
        command: { createRouter: () => ({ register: (name, handler) => { commands.set(name, handler); return () => true; }, handle: async () => false }) },
    },
    "hmp-core": {
        characters: { active: (player) => { if (nameFails) throw new Error("hmp-core is restarting"); return { id: player.id * 10, name: `Character ${player.id}` }; } },
        metadata: {
            getCharacter: async (id, key) => bests.get(`${id}:${key}`),
            setCharacter: async (id, key, value) => { bests.set(`${id}:${key}`, value); return value; },
        },
    },
    "hmp-activities": activities,
    "hmp-interact": { register: () => { throw new Error("the altar is disabled by default"); } },
    "hmp-worldstate": {
        systems: { register: (name) => { assert.strictEqual(name, "gauntlet-board"); return () => true; } },
        state: { get: (_system, key) => { if (boardFails) throw new Error("hmp-worldstate is stopped"); return board.get(key) ?? null; }, set: async (_system, key, value) => { board.set(key, value); return true; } },
    },
    "hmp-npcs": npcs,
};

global.Imports = { get: (name) => services[name] };
global.PlayerManager = { getAll: () => players, getById: (id) => players.find((player) => player.id === id) || null };
global.Chat = { sendToAll: (message) => chat.push(message) };
global.Events = {
    on: (name, handler) => serverHandlers.set(name, handler),
    onClient: (name, handler) => serverHandlers.set(`client:${name}`, handler),
    emit: (name, payload) => emitted.push({ name, payload }),
};
const realSetTimeout = global.setTimeout;
global.setTimeout = (handler) => { timers.push(handler); return { unref() {} }; };
const realSetInterval = global.setInterval;
const realClearInterval = global.clearInterval;
const realNow = Date.now;
const intervals = new Map();
let skipped = 0;
global.setInterval = (handler, ms) => { const id = intervals.size + skipped + 1; intervals.set(id, { handler, ms }); return id; };
global.clearInterval = (id) => { if (intervals.delete(id)) skipped += 1; };
/** Moves the clock on, running the enemy check as often as it asks to be. */
const elapse = (ms) => {
    const until = Date.now() + ms;
    while (intervals.size) {
        const [{ handler, ms: every }] = intervals.values();
        if (Date.now() + every > until) break;
        const at = Date.now() + every;
        Date.now = () => at;
        handler();
    }
    Date.now = () => until;
};

async function runServer() {
    require(path.resolve(__dirname, "..", "dist", "server.js"));
    const gauntlet = commands.get("gauntlet");
    assert.ok(gauntlet, "the /gauntlet command must be registered");
    assert.strictEqual(definitions[0].id, "hmp-gauntlet:survival");
    for (const name of ["npcDied", "playerDied", "playerDowned", "playerDownedEnd", "chatCommand", "resourceStop", "client:hmp-gauntlet:start", "hmp:activities:cancelled"]) {
        assert.ok(serverHandlers.has(name), `missing ${name} handler`);
    }

    await gauntlet({ player: host, args: ["menu"] });
    const menu = host.sent.find((entry) => entry.event === "hmp-gauntlet:configure").payload;
    assert.deepStrictEqual(menu.enemies.map((entry) => entry.id), ["Goblin_Melee", "Spider_Small"], "bosses and hidden enemies stay out of the pool");
    assert.deepStrictEqual(menu.presets, ["easy", "normal", "nightmare"]);

    await gauntlet({ player: host, args: ["start"] });
    const canStart = (target, resource) => definitions[0].canStart?.({ session: target, resource }) ?? true;
    assert.strictEqual(canStart(session), "Use /gauntlet begin to start this lobby");
    assert.strictEqual(canStart(session, "hmp-gauntlet"), true);
    assert.strictEqual(canStart({ id: "other" }), true, "leave generic activity sessions alone");
    await gauntlet({ player: guest, args: ["join"] });
    serverHandlers.get("playerDied")(host, null);
    serverHandlers.get("playerDied")(guest, null);
    await tick();
    assert.deepStrictEqual(lifecycle.map((entry) => entry.type), ["create", "join"], "every fighter falling in the lobby ends nothing");
    await gauntlet({ player: host, args: ["begin"] });
    assert.deepStrictEqual(lifecycle.map((entry) => entry.type), ["create", "join", "start"]);

    // Normal wave 1: 4 enemies, scaled by 1.75 for the second fighter, owners alternating.
    assert.strictEqual(spawned.length, 7);
    assert.ok(spawned.every((npc) => npc.resource === "hmp-gauntlet" && npc.disposition === "hostile" && npc.maxHealth === 200));
    assert.deepStrictEqual(spawned.slice(0, 4).map((npc) => npc.ownerId), [1, 2, 1, 2]);
    assert.deepStrictEqual(host.sent.at(-1), { event: "hmp-gauntlet:hud", payload: { active: true, wave: 1, waves: 10, enemies: 7, score: 0 } });

    for (const npc of [...spawned]) serverHandlers.get("npcDied")(npc.id);
    assert.strictEqual(timers.length, 1, "a cleared wave schedules the intermission");
    timers.shift()();
    assert.strictEqual(spawned.length, 7 + 8, "wave 2 spawns up to maxAlive");

    // The host falls to a wave-2 enemy: the fighters hear what felled them, and the host's enemies move to the guest.
    const killer = spawned[7];
    const hostRun = spawned.slice(7).filter((npc) => npc.ownerId === host.id).map((npc) => npc.id);
    serverHandlers.get("playerDied")(host, killer.id);
    const felledLine = `[GAUNTLET] Character 1 was felled by ${killer.enemyId === "Goblin_Melee" ? "Goblin" : "Spider"}`;
    assert.ok(host.messages.includes(felledLine) && guest.messages.includes(felledLine));
    assert.ok(hostRun.length > 0);
    assert.deepStrictEqual(owned, hostRun.map((id) => [id, "hmp-gauntlet", guest.id]));
    // The host is back up; the guest falls while the felled line cannot be written, and still goes down.
    serverHandlers.get("playerDownedEnd")(host);
    nameFails = true;
    serverHandlers.get("playerDied")(guest, killer.id);
    nameFails = false;
    assert.ok(!guest.messages.some((line) => line.startsWith("[GAUNTLET] Character 2 was felled")), "the line failed");
    assert.deepStrictEqual(owned.at(-1).slice(1), ["hmp-gauntlet", host.id], "the guest counts as down: their enemies move to the host");
    serverHandlers.get("playerDied")(host, null);
    // The run is over. The guest disconnects before the leaderboard write resolves.
    assert.strictEqual(emitted.at(-1).name, "hmp-gauntlet:complete");
    players.pop();
    await tick();
    players.push(guest);
    assert.deepStrictEqual(lifecycle.at(-1).result, { won: false, score: 7, wave: 2 });
    assert.deepStrictEqual(destroyed.map((entry) => entry.id).sort(), spawned.map((npc) => npc.id).sort());
    assert.deepStrictEqual(guest.sent.at(-1), { event: "hmp-gauntlet:hud", payload: { active: false } });
    const completion = emitted.find((entry) => entry.name === "hmp-gauntlet:complete").payload;
    assert.strictEqual(completion.ranked, true);
    assert.strictEqual(completion.bucket, "duo");
    assert.deepStrictEqual(completion.participants.map((entry) => entry.character), ["Character 1", "Character 2"]);
    assert.strictEqual(JSON.parse(board.get("normal:duo")).score, 7);
    assert.deepStrictEqual(bests.get("10:hmp-gauntlet:bests"), { "normal:duo": { score: 7, wave: 2 } });
    assert.deepStrictEqual(bests.get("20:hmp-gauntlet:bests"), { "normal:duo": { score: 7, wave: 2 } });

    await gauntlet({ player: guest, args: ["top"] });
    assert.ok(guest.messages.some((line) => line.includes("7 pts (wave 2) by Player 1")));

    // Reject a selection larger than the current menu before creating a lobby. A retry can use every enemy.
    const start = serverHandlers.get("client:hmp-gauntlet:start");
    const roster = menu.enemies.map((entry) => entry.id);
    const beforeStart = lifecycle.length;
    start(host, JSON.stringify({ pool: [...roster, "Wolf"] }));
    await tick();
    assert.strictEqual(lifecycle.length, beforeStart, "an overfull selection must not open a lobby");
    assert.match(host.messages.at(-1), /gauntlet menu/);
    for (const [pool, ranked] of [[roster.slice().reverse(), true], [[], true], [[roster[0], roster[0]], false]]) {
        start(host, { pool });
        await tick();
        assert.strictEqual(lifecycle.at(-1).type, "create");
        await gauntlet({ player: host, args: ["stop"] });
        await tick();
        assert.strictEqual(lifecycle.at(-1).type, "cancel");
        assert.strictEqual(emitted.at(-1).payload.ranked, ranked, "only a full roster counts for ranking");
    }

    // A menu run with a trimmed pool is custom: never ranked, and a stop cancels the activity.
    start(host, JSON.stringify({ preset: "easy", pool: ["Goblin_Melee"] }));
    await tick();
    const bystander = makePlayer(3);
    const cancels = lifecycle.filter((entry) => entry.type === "cancel").length;
    await gauntlet({ player: bystander, args: ["stop"] });
    await tick();
    assert.strictEqual(lifecycle.filter((entry) => entry.type === "cancel").length, cancels, "a bystander cancelled the run");
    assert.ok(bystander.messages.includes("[GAUNTLET] only the host can stop the run"));
    await gauntlet({ player: host, args: ["stop"] });
    await tick();
    assert.strictEqual(lifecycle.at(-1).type, "cancel");
    assert.strictEqual(emitted.at(-1).payload.cancelled, true);
    assert.strictEqual(emitted.at(-1).payload.ranked, false);
    assert.strictEqual(board.size, 1);

    await gauntlet({ player: host, args: ["start"] });
    await gauntlet({ player: guest, args: ["join"] });
    await gauntlet({ player: host, args: ["begin"] });
    const completions = () => emitted.filter((entry) => entry.name === "hmp-gauntlet:complete").length;
    const before = completions();
    serverHandlers.get("playerDied")(guest, null);
    assert.strictEqual(completions(), before, "one fighter is still up");
    session.participants = [member(guest)];
    serverHandlers.get("hmp:activities:left")({ session });
    await tick();
    assert.strictEqual(completions(), before + 1, "the run went on with nobody up");
    assert.strictEqual(emitted.at(-1).payload.cancelled, false);
    host.messages.length = 0;
    await gauntlet({ player: host, args: ["status"] });
    assert.deepStrictEqual(host.messages, ["[GAUNTLET] idle"]);

    // Refused spawns wait for room: wave 1 brings all 4 enemies, though hmp-npcs has room for 2 at first.
    const solo = async () => {
        chat.length = 0; timers.length = 0; board.clear();
        await gauntlet({ player: host, args: ["start"] });
        await gauntlet({ player: host, args: ["begin"] });
    };
    let from = spawned.length;
    spawnsLeft = 2;
    await solo();
    assert.strictEqual(spawned.length, from + 2);
    spawnsLeft = 1;
    serverHandlers.get("npcDied")(spawned[from].id);
    assert.strictEqual(spawned.length, from + 3, "a death makes room for a waiting enemy");
    assert.strictEqual(host.sent.at(-1).payload.enemies, 3);
    spawnsLeft = 1;
    serverHandlers.get("npcDied")(spawned[from + 1].id);
    for (const npc of spawned.slice(from + 2)) serverHandlers.get("npcDied")(npc.id);
    assert.ok(chat.some((line) => line.includes("Wave 1 cleared! Score 4")));

    // With no enemy left to make room, a refused wave ends the run as a loss instead of counting as cleared.
    let ended = completions();
    spawnsLeft = 0;
    timers.shift()();
    await tick();
    assert.strictEqual(completions(), ended + 1);
    const refused = emitted.at(-1).payload;
    assert.deepStrictEqual([refused.won, refused.cancelled, refused.wave, refused.score], [false, false, 2, 4]);
    assert.ok(chat.some((line) => line.includes("could not be summoned")) && !chat.some((line) => line.includes("Wave 2 cleared")));
    assert.strictEqual(intervals.size, 0, "a run that ended checks nothing");
    spawnsLeft = Infinity;

    // npcDied comes half a second after a death, so an enemy only just gone is given time.
    from = spawned.length;
    await solo();
    ended = completions();
    gone.add(spawned[from].id);
    elapse(4000);
    serverHandlers.get("npcDied")(spawned[from].id);
    elapse(20000);
    assert.strictEqual(completions(), ended, "a late npcDied is a kill, not a vanished enemy");
    // An hmp-npcs restart removes every enemy with no npcDied.
    for (const npc of spawned.slice(from)) gone.add(npc.id);
    elapse(10000);
    await tick();
    assert.strictEqual(completions(), ended + 1, "a run whose enemies are gone cannot go on");
    assert.deepStrictEqual([emitted.at(-1).payload.won, emitted.at(-1).payload.score], [false, 1]);
    assert.ok(chat.some((line) => line.includes("vanished")));
    assert.strictEqual(intervals.size, 0);

    // A stopped hmp-npcs throws at every call. The run still ends whole: score, completion, activity and HUD.
    from = spawned.length;
    await solo();
    ended = completions();
    serverHandlers.get("npcDied")(spawned[from].id);
    npcsStopped = true;
    elapse(10000);
    await tick();
    npcsStopped = false;
    assert.strictEqual(completions(), ended + 1, "the run ended halfway");
    assert.deepStrictEqual([emitted.at(-1).payload.won, emitted.at(-1).payload.score], [false, 1]);
    assert.strictEqual(JSON.parse(board.get("normal:solo")).score, 1);
    assert.deepStrictEqual([lifecycle.at(-1).type, lifecycle.at(-1).result], ["complete", { won: false, score: 1, wave: 1 }]);
    assert.deepStrictEqual(host.sent.at(-1), { event: "hmp-gauntlet:hud", payload: { active: false } });
    assert.strictEqual(intervals.size, 0);

    // The last fighter leaves the server. hmp-activities cancels the session it empties, and the player can no longer be
    // named to another resource; the run counts all the same, for the character that fought it.
    const cancelledBy = async (participants) => { serverHandlers.get("hmp:activities:cancelled")({ session: { ...session, participants }, reason: "disconnected" }); await tick(); };
    from = spawned.length;
    await solo();
    bests.clear();
    ended = completions();
    for (const npc of spawned.slice(from, from + 3)) serverHandlers.get("npcDied")(npc.id);
    let calls = lifecycle.length;
    nameFails = true;
    await cancelledBy([]);
    nameFails = false;
    assert.strictEqual(completions(), ended + 1, "a run nobody is left in never ended");
    const deserted = emitted.at(-1).payload;
    assert.deepStrictEqual([deserted.won, deserted.cancelled, deserted.score, deserted.host, deserted.participants, deserted.participantCount], [false, false, 3, "Player 1", [], 1]);
    assert.deepStrictEqual([JSON.parse(board.get("normal:solo")).score, JSON.parse(board.get("normal:solo")).name], [3, "Player 1"]);
    assert.deepStrictEqual(bests.get("10:hmp-gauntlet:bests"), { "normal:solo": { score: 3, wave: 1 } });
    assert.strictEqual(lifecycle.length, calls, "an activity that has ended is not ended again");
    assert.deepStrictEqual(spawned.slice(from).filter((npc) => !destroyed.some((entry) => entry.id === npc.id)), [], "enemies stayed behind");
    assert.deepStrictEqual([intervals.size, host.sent.at(-1).payload], [0, { active: false }]);

    // The host's /activities cancel is a stop: announced, not scored.
    from = spawned.length;
    await solo();
    bests.clear();
    ended = completions();
    serverHandlers.get("npcDied")(spawned[from].id);
    await cancelledBy(session.participants);
    assert.strictEqual(completions(), ended + 1);
    assert.deepStrictEqual([emitted.at(-1).payload.cancelled, emitted.at(-1).payload.score, board.size, bests.size], [true, 1, 0, 0]);

    // A lobby was no run yet.
    await gauntlet({ player: host, args: ["start"] });
    await cancelledBy(session.participants);
    assert.strictEqual(completions(), ended + 1);
    await gauntlet({ player: host, args: ["status"] });
    assert.strictEqual(host.messages.at(-1), "[GAUNTLET] idle");

    // A leaderboard that cannot be read costs the record, not the resource: an unhandled rejection would stop it.
    from = spawned.length;
    await solo();
    serverHandlers.get("npcDied")(spawned[from].id);
    boardFails = true;
    await cancelledBy([]);
    boardFails = false;
    assert.strictEqual(completions(), ended + 2);

    // Stopping the resource ends the run it carries.
    await solo();
    calls = lifecycle.length;
    serverHandlers.get("resourceStop")("hmp-gauntlet");
    await tick();
    assert.deepStrictEqual([completions(), emitted.at(-1).payload.cancelled, lifecycle.length, intervals.size], [ended + 3, true, calls, 0]);
}

function runClient() {
    const handlers = new Map();
    const views = new Map();
    const toServer = [];
    let released = 0;
    global.Events = { on: (name, handler) => handlers.set(name, handler), emitServer: (name, payload) => toServer.push({ name, payload }) };
    global.Imports = { get: () => ({ input: { controls: { acquire: () => ({ release: () => { released += 1; return true; } }) } } }) };
    global.Game = { notify: (message) => { throw new Error(`unexpected notice: ${message}`); } };
    global.Web = {
        createView: (url) => { const id = views.size + 1; views.set(id, { url, listeners: new Map(), destroyed: false }); return id; },
        on: (id, name, listener) => views.get(id).listeners.set(name, listener),
        emit: () => true,
        showView: () => true,
        hideView: () => true,
        focusView: () => true,
        destroyView: (id) => { views.get(id).destroyed = true; return true; },
    };
    require(path.resolve(__dirname, "..", "dist", "client.js"));

    const preset = { waves: 10, baseSpawns: 4, spawnGrowth: 2, hpGrowth: 1.15, scaleStep: 0.06, scaleMax: 1.9, bossEvery: 5, maxAlive: 8, intermission: 5 };
    handlers.get("hmp-gauntlet:configure")(JSON.stringify({ presets: ["normal"], presetParams: { normal: preset }, defaultPreset: "normal", enemies: [], running: false }));
    const menu = views.get(1);
    assert.strictEqual(menu.url, "fw://resources/hmp-gauntlet/dist/config.html");
    menu.listeners.get("start")({ preset: "normal", pool: [] });
    assert.deepStrictEqual(toServer, [{ name: "hmp-gauntlet:start", payload: JSON.stringify({ preset: "normal", pool: [] }) }]);
    assert.ok(menu.destroyed && released === 1, "starting closes the menu and returns the controls");

    handlers.get("hmp-gauntlet:hud")(JSON.stringify({ active: true, wave: 1, waves: 10, enemies: 7, score: 0 }));
    assert.strictEqual(views.get(2).url, "fw://resources/hmp-gauntlet/dist/hud.html");
    handlers.get("hmp-gauntlet:hud")(JSON.stringify({ active: false }));
    assert.ok(views.get(2).destroyed);
}

runServer()
    .then(runClient)
    .then(() => console.log("hmp-gauntlet bundle contract passed"))
    .finally(() => { global.setTimeout = realSetTimeout; global.setInterval = realSetInterval; global.clearInterval = realClearInterval; Date.now = realNow; })
    .catch((error) => { console.error(error); process.exitCode = 1; });
