const assert = require("node:assert"); const path = require("node:path");
const manifest = require("../package.json").mafiahub;
assert.ok(manifest.resourceDependencies.some((dependency) => dependency.name === "hmp-mysql"), "the manifest still declares hmp-mysql");
const serverExports = new Map(), serverHandlers = new Map();
const kneels = [], timers = [], gearCalls = [], dodgeEmits = [], chat = [];
const recordDodge = (id) => (event, payload) => { if (event === "hmp-duels:dodge") dodgeEmits.push([id, JSON.parse(payload).enabled]); };
const player = {
  id: 1, nickname: "Smoke", emit: recordDodge(1), sendChat(message) { chat.push(message); }, endKneel: () => { kneels.push(1); return true; },
  gearStatMultiplier: 0.75, gearTraits: true,
  setGearStatMultiplier(value) { this.gearStatMultiplier = value; gearCalls.push(["multiplier", value]); },
  setGearTraits(value) { this.gearTraits = value; gearCalls.push(["traits", value]); },
};
const rival = { id: 2, nickname: "Rival", emit: recordDodge(2), sendChat() {} }; // an older host's player: no gear rules
const session = { id: "s", participants: [{ playerId: 1, nickname: "Smoke" }, { playerId: 2, nickname: "Rival" }] };
let definition = null, clashDefinition = null, rules = {}, defaults = null;
const serverWarnings = [], clientEvents = new Map();
const activity = {
  definitions: { register: (value) => { if (value.id === "duel:standard") definition = value; else clashDefinition = value; return async () => 0; } },
  sessions: { forPlayer: () => [], get: () => null, create: async () => { throw new Error("unused"); }, cancel: async () => {}, complete: async () => {}, start: async () => session },
  invitations: { list: () => [{ id: "i", sessionId: "s", activityId: "duel:standard" }], invite: async () => {}, accept: async () => session, decline: async () => {}, cancel: async () => {} },
};
const pvp = { policy: { register: () => () => true }, status: () => ({}) };
const ui = { notify() {}, alert: async () => null, close() {} };
const migrated = [];
const database = { transaction: async () => { throw new Error("unused"); }, migrate: async (resource, list) => { migrated.push([resource, list.length]); return {}; } };
global.Exports = { register: (name, value) => serverExports.set(name, value) };
const rateLimiter = () => { const used = new Map(); return { allow: (id) => { const count = used.get(id) || 0; if (count >= 5) return false; used.set(id, count + 1); return true; } }; };
global.Imports = { get: (name) => name === "hmp-lib" ? { logger: { create: () => ({ info() {}, warn: (message) => serverWarnings.push(message), error() {} }) }, config: { load: (_p, o) => { defaults = o.defaults; return { ...o.defaults, cosmeticGear: true, dodge: false }; } }, player: { find: () => null }, rateLimit: { create: rateLimiter } } : name === "hmp-core" ? {} : name === "hmp-mysql" ? database : name === "hmp-activities" ? activity : name === "hmp-pvp" ? pvp : ui };
global.PlayerManager = { getById: (id) => id === 2 ? rival : player };
let clashCommand = null; // the second chatCommand handler: /clash beside /duel
global.Events = { on: (name, handler) => { if (name === "chatCommand" && serverHandlers.has(name)) clashCommand = handler; else serverHandlers.set(name, handler); }, onClient: (name, handler) => clientEvents.set(name, handler) };
global.Pvp = { getRules: () => rules };
const realSetTimeout = global.setTimeout;
global.setTimeout = (handler, ms) => { timers.push({ handler, ms }); return timers.length; };
require(path.resolve(__dirname, "..", "dist", "server.js"));
global.setTimeout = realSetTimeout;
assert.deepStrictEqual([...serverExports.keys()], ["challenge", "accept", "decline", "cancel", "forfeit", "status", "clash", "ranking"]);
// A host without WandLink (before HogwartsMP 1.9) keeps the clash mode off with one warning; duels carry on.
assert.strictEqual(serverExports.get("clash").status().state, "off");
assert.deepStrictEqual(serverWarnings.filter((message) => /WandLink/.test(message)).length, 1);
assert.match(serverWarnings[0], /HogwartsMP 1\.9/);
assert.strictEqual(clashDefinition.id, "duel:clash");
// The client's press, and its key after a Controls-page rebind, are the only clash events the server takes from it.
assert.deepStrictEqual([...clientEvents.keys()], ["hmp-duels:clash:push", "hmp-duels:clash:key", "hmp-duels:ready"]);
// A client with the Controls page asks for the push key's default: none while clashes are off (here, without WandLink).
const configSent = [];
clientEvents.get("hmp-duels:ready")({ id: 7, emit: (event, payload) => configSent.push([event, payload]) });
assert.deepStrictEqual(configSent, [["hmp-duels:clash:config", JSON.stringify({ key: "" })]]);
assert.ok(serverHandlers.has("wandLinkEnded"));
assert.strictEqual(serverExports.get("ranking").config().initialRating, 1000);
// The ranking migrates its own tables when the resource starts.
serverHandlers.get("resourceStart")("hmp-duels");
assert.ok(serverHandlers.has("playerDied")); assert.ok(serverHandlers.has("pvpDefeat")); assert.ok(serverHandlers.has("hmp:activities:invitation:expired"));
// A knock-out's loser is stood up with endKneel only when the host's rules hold kneels; an older host's have no kneelSeconds.
const ko = { session: { id: "s", participants: [{ playerId: 1, nickname: "Smoke" }, { playerId: 2, nickname: "Rival" }] }, result: { winnerId: 2, loserId: 1, reason: "ko" } };
definition.onCompleted(ko);
assert.strictEqual(timers.length, 0);
rules = { kneelSeconds: 0 };
definition.onCompleted(ko);
assert.strictEqual(timers.at(-1).ms, 4000);
timers.at(-1).handler();
assert.deepStrictEqual(kneels, [1]);
delete player.endKneel; // and a player object without it is left alone
definition.onCompleted(ko); timers.at(-1).handler();

// The client uses the host's client Pvp surface, the opponent meter, and holds dodge when the server says.
const clientHandlers = new Map(), calls = [], meters = [], warnings = [];
global.Events = { on: (name, handler) => clientHandlers.set(name, handler), emitServer() {} };
global.Pvp = { showMeter: (id) => { meters.push(id); return "ok"; } };
// hmp-lib's shortcuts: a labelled one is a Controls row on ArcaneMP 1.18, where the player may have rebound it.
const shortcuts = new Map(), cleaned = [];
let playerKey = null, unbound = false;
const input = { shortcuts: {
  register: (definition) => { shortcuts.set(definition.id, { ...definition }); return () => shortcuts.delete(definition.id); },
  rebind: (id, key) => { shortcuts.get(id).key = key; return true; },
  get: (id) => shortcuts.has(id) ? { key: playerKey || shortcuts.get(id).key, bound: !unbound } : null,
}, cleanup: (resource) => cleaned.push(resource) };
// An older host's client (no Keybinds) never reads hmp-lib, as before the Controls page.
global.Imports = { get: () => { throw new Error("hmp-lib is not read without Keybinds"); } };
delete global.LocalPlayer; global.Game = { notify: (value) => calls.push(value) };
const realWarn = console.warn;
console.warn = (...args) => warnings.push(args.join(" "));
const clientBundle = path.resolve(__dirname, "..", "dist", "client.js");
require(clientBundle);
assert.ok(clientHandlers.has("hmp-duels:countdown")); assert.ok(clientHandlers.has("hmp-duels:end"));
clientHandlers.get("hmp-duels:countdown")({ seconds: 3, opponentId: 2, opponentName: "Smoke" });
clientHandlers.get("hmp-duels:start")({ opponentId: 2, opponentName: "Smoke" });
clientHandlers.get("hmp-duels:end")({ result: "win", opponentName: "Smoke" });
assert.ok(calls.some((value) => String(value).includes("Victory")));
assert.deepStrictEqual(meters, [null, 2, 2, null]);
// An older host has no LocalPlayer.setDodgeEnabled: duelists still dodge, and the client says so once.
clientHandlers.get("hmp-duels:dodge")(JSON.stringify({ enabled: false }));
clientHandlers.get("hmp-duels:dodge")(JSON.stringify({ enabled: false }));
assert.strictEqual(warnings.length, 1);
assert.match(warnings[0], /1\.11.*setDodgeEnabled/);
const dodgeCalls = [];
global.LocalPlayer = { setDodgeEnabled: (enabled) => dodgeCalls.push(enabled) };
delete require.cache[clientBundle];
require(clientBundle);
clientHandlers.get("hmp-duels:dodge")(JSON.stringify({ enabled: false }));
clientHandlers.get("hmp-duels:end")({ result: "lose", opponentName: "Smoke" });
clientHandlers.get("hmp-duels:end")({ result: "cancelled" });
clientHandlers.get("hmp-duels:dodge")({ enabled: false });
clientHandlers.get("resourceStop")("hmp-duels");
assert.deepStrictEqual(dodgeCalls, [false, true, false, true]);
// Wand clash on an older host: the client binds the server's push key for each clash, sends presses no faster than the
// server takes them, and holds its input only while the server stuns it; hmp-ui's contest strip shows the rest.
const binds = [], pushes = [], inputs = [];
global.Key = { bind: (key, state, handler) => { binds.push([key, state, handler]); return true; }, unbind: (key) => { binds.push(["unbind", key]); return true; } };
global.Events.emitServer = (name, payload) => pushes.push([name, payload]);
global.LocalPlayer = { ...global.LocalPlayer, stopPlayerInput: () => inputs.push("stop"), restorePlayerInput: () => inputs.push("restore") };
calls.length = 0;
clientHandlers.get("hmp-duels:clash:config")(JSON.stringify({ key: "e" }));
assert.deepStrictEqual(binds, [], "no key is held between clashes");
clientHandlers.get("hmp-duels:clash:start")(JSON.stringify({ opponentName: "Rival", key: "f", minPushIntervalMs: 75 }));
assert.deepStrictEqual(binds[0].slice(0, 2), ["f", "down"]);
assert.deepStrictEqual(calls, [], "the strip, not a game notice, shows the clash");
binds[0][2](); binds[0][2]();
assert.deepStrictEqual(pushes, [["hmp-duels:clash:push", undefined]]);
clientHandlers.get("hmp-duels:clash:end")(JSON.stringify({ result: "lost", opponentName: "Rival", healthLost: 50 }));
assert.deepStrictEqual(binds.at(-1), ["unbind", "f"]);
clientHandlers.get("hmp-duels:clash:stun")(JSON.stringify({ seconds: 4 }));
clientHandlers.get("hmp-duels:clash:stun")(JSON.stringify({ seconds: 4 }));
clientHandlers.get("hmp-duels:clash:stun")(JSON.stringify({ seconds: 0 }));
clientHandlers.get("resourceStop")("hmp-duels");
assert.deepStrictEqual(inputs, ["stop", "restore"]);

// ArcaneMP 1.18: the push key is an hmp-lib shortcut, a Controls row with the server's key as its default, offered once
// the server says clashes are on.
global.Keybinds = { define() {}, undefine() {}, getKey: () => null };
global.Imports = { get: () => ({ input }) };
pushes.length = 0; binds.length = 0;
delete require.cache[clientBundle];
require(clientBundle);
assert.deepStrictEqual(pushes, [["hmp-duels:ready", undefined]], "the client asks for the push key's default");
assert.strictEqual(shortcuts.has("clash-push"), false, "no row before the server answers");
clientHandlers.get("hmp-duels:clash:config")(JSON.stringify({ key: "" }));
assert.strictEqual(shortcuts.has("clash-push"), false, "no row while clashes are off");
clientHandlers.get("hmp-duels:clash:config")(JSON.stringify({ key: "Q" }));
const push = shortcuts.get("clash-push");
const pressPush = () => { if (push.when()) push.handler(push.key, "down"); };
assert.deepStrictEqual([push.resource, push.key, push.label, push.category], ["hmp-duels", "q", "Push in a wand clash", "Duels"], "pushKey is the default before any clash");
pressPush();
assert.deepStrictEqual(pushes.length, 1, "outside a clash the key does nothing");
clientHandlers.get("hmp-duels:clash:start")(JSON.stringify({ opponentName: "Rival", key: "f", minPushIntervalMs: 75 }));
assert.strictEqual(push.key, "f", "a new pushKey moves the default");
assert.deepStrictEqual(binds, [], "a row needs no Key.bind of its own");
pressPush(); pressPush();
assert.deepStrictEqual(pushes.slice(1), [["hmp-duels:clash:push", undefined]], "the key is unchanged, so nothing reports it");
clientHandlers.get("hmp-duels:clash:end")(JSON.stringify({ result: "lost", opponentName: "Rival", healthLost: 50 }));
pressPush();
assert.strictEqual(pushes.length, 2, "after the clash the key does nothing");
// A player who rebound it on the Controls page pushes with their own key, and the server's strip is told which, or
// that the row sits on no key the client can name.
playerKey = "g";
clientHandlers.get("hmp-duels:clash:start")(JSON.stringify({ opponentName: "Rival", key: "f", minPushIntervalMs: 75 }));
assert.deepStrictEqual(pushes.at(-1), ["hmp-duels:clash:key", JSON.stringify({ key: "g" })]);
clientHandlers.get("hmp-duels:clash:end")(JSON.stringify({ result: "won", opponentName: "Rival" }));
playerKey = null; unbound = true;
clientHandlers.get("hmp-duels:clash:start")(JSON.stringify({ opponentName: "Rival", key: "f", minPushIntervalMs: 75 }));
assert.deepStrictEqual(pushes.at(-1), ["hmp-duels:clash:key", JSON.stringify({ bound: false })]);
clientHandlers.get("hmp-duels:clash:end")(JSON.stringify({ result: "won", opponentName: "Rival" }));
clientHandlers.get("resourceStop")("hmp-duels");
assert.ok(cleaned.includes("hmp-duels"), "stopping takes the key off the Controls page");
delete global.Keybinds;
console.warn = realWarn;

// cosmeticGear, off by default, makes a new host's duelist's gear cosmetic for the duel and gives their own rules back
// when it ends; an older host's player is left alone.
void (async () => {
  assert.strictEqual(defaults.cosmeticGear, false);
  assert.strictEqual(defaults.dodge, true);
  global.Pvp = { setPair: () => true, getRules: () => rules };
  assert.strictEqual(await serverExports.get("accept")(rival), true);
  assert.deepStrictEqual(gearCalls, [["multiplier", 0], ["traits", false]]);
  definition.onCompleted({ session, result: { winnerId: 1, loserId: 2, reason: "forfeit" } });
  assert.deepStrictEqual(gearCalls.slice(2), [["multiplier", 0.75], ["traits", true]]);
  // dodge: false holds both duelists' dodge from the countdown to the end.
  assert.deepStrictEqual(dodgeEmits, [[1, false], [2, false], [1, true], [2, true]]);
  // Chat ranking queries are throttled per player: the sixth /duel top in a burst is refused.
  const command = serverHandlers.get("chatCommand");
  for (let i = 0; i < 6; i++) command(player, "duel top", "duel", ["top"]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(chat.filter((message) => message.includes("Please slow down.")).length, 1);
  // /clash answers on its own command, and says the mode is off on this host.
  clashCommand(player, "clash status", "clash", ["status"]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(chat.includes("[clash] off: 0 pending, 0 live"));
  // `/clash accept <player>` names the challenger; one it cannot find is refused, not guessed.
  clashCommand(player, "clash accept Nobody", "clash", ["accept", "Nobody"]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(chat.includes("[clash] Usage: /clash accept [#playerId|nickname]"));

  // A rating notice goes only to a player still in the character that fought: player ids get reused.
  const ratedHandlers = new Map(), ratedExports = new Map(), ratedEvents = [], ratedNotes = [];
  const active = new Map([[1, { id: 10, name: "Poppy", accountId: 7 }], [2, { id: 20, name: "Natsai", accountId: 8 }]]);
  const ratedPlayers = [1, 2].map((id) => ({ id, nickname: `Player ${id}`, sendChat() {}, emit: (name, payload) => { if (name === "hmp-duels:rated") ratedNotes.push([id, JSON.parse(payload).note]); } }));
  const ratedSession = { id: "s", participants: [{ playerId: 1, nickname: "Player 1" }, { playerId: 2, nickname: "Player 2" }] };
  let ratedDefinition;
  const ratedActivities = {
    definitions: { register: (value) => { if (value.id === "duel:standard") ratedDefinition = value; return async () => {}; } },
    sessions: { forPlayer: () => [], get: () => session, create: async () => { throw new Error("unused"); }, cancel: async () => {}, complete: async () => {}, start: async () => session },
    invitations: { list: () => [{ id: "i", sessionId: "s", activityId: "duel:standard" }], invite: async () => {}, accept: async () => session, decline: async () => {}, cancel: async () => {} },
  };
  let stored = null;
  const transaction = {
    async single(sql) { return sql.includes("reference_id = ?") ? stored : null; },
    async query(_sql, ids) { return ids.map((id) => ({ character_id: id, rating: 1000, wins: 0, losses: 0, streak: 0, best_streak: 0 })); },
    async scalar() { return 0; }, async update() { return 1; },
    async insert(_sql, values) {
      stored = { id: 1, reference_id: values[0], winner_character_id: values[1], loser_character_id: values[2], winner_name: "Poppy", loser_name: "Natsai", reason: values[5], rated: values[6], winner_before: values[7], winner_after: values[8], loser_before: values[9], loser_after: values[10], created_at: "2026-11-27" };
      return 1;
    },
  };
  const ratedDb = { ...transaction, transaction: async (work) => work(transaction), migrate: async () => ({}) };
  const lib = { logger: { create: () => ({ info() {}, warn() {}, error() {} }) }, config: { load: (_path, options) => ({ ...options.defaults }) }, player: { find: () => null }, rateLimit: { create: rateLimiter } };
  global.Exports = { register: (name, value) => ratedExports.set(name, value) };
  global.Events = { on: (name, handler) => ratedHandlers.set(name, handler), onClient() {}, emit: (name, payload) => ratedEvents.push([name, payload]) };
  // A host with WandLink turns the clash mode on.
  global.WandLink = { start: () => ({ active: true, connected: false, ratio: 0.5 }), of: () => null };
  global.PlayerManager = { getById: (id) => ratedPlayers.find((entry) => entry.id === id) || null };
  global.Imports = { get: (name) => name === "hmp-lib" ? lib : name === "hmp-core" ? { characters: { active: (value) => active.get(typeof value === "number" ? value : value.id) || null } } : name === "hmp-mysql" ? ratedDb : name === "hmp-activities" ? ratedActivities : name === "hmp-pvp" ? { policy: { register: () => () => {} }, setPair: () => true, getRules: () => ({}) } : ui };
  const realTimeout = global.setTimeout;
  global.setTimeout = (handler) => { handler(); return 1; }; // run the countdown at once
  const bundlePath = path.resolve(__dirname, "..", "dist", "server.js");
  delete require.cache[bundlePath];
  require(bundlePath);
  global.setTimeout = realTimeout;
  assert.strictEqual(ratedExports.get("clash").status().state, "ready");
  delete global.WandLink;
  ratedHandlers.get("resourceStart")("hmp-duels");
  assert.strictEqual(await ratedExports.get("accept")(ratedPlayers[1]), true);
  ratedDefinition.onCompleted({ session: ratedSession, result: { winnerId: 1, loserId: 2, reason: "ko" } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(ratedNotes, [[1, "Duel rating 1024 (+24)"], [2, "Duel rating 976 (-24)"]]);
  assert.strictEqual(ratedEvents.length, 1);
  assert.deepStrictEqual([ratedEvents[0][0], ratedEvents[0][1].winnerPlayerId, ratedEvents[0][1].loserPlayerId], ["hmp:duels:rated", 1, 2]);
  stored = null;
  assert.strictEqual(await ratedExports.get("accept")(ratedPlayers[1]), true);
  ratedDefinition.onCompleted({ session: ratedSession, result: { winnerId: 1, loserId: 2, reason: "ko" } });
  active.set(1, { id: 99, name: "Someone else", accountId: 7 }); // that player id now belongs to another character while the DB write finishes
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(ratedNotes[2], [2, "Duel rating 976 (-24)"]);
  assert.strictEqual(ratedNotes.length, 3);
  assert.deepStrictEqual([ratedEvents[1][1].winnerPlayerId, ratedEvents[1][1].loserPlayerId], [null, 2], "the stale player id is nulled");
  assert.strictEqual(ratedEvents[1][1].match.winnerCharacterId, 10, "the character id is still trusted");

  const typedHandlers = new Map(), answers = [];
  const challenger = { id: 1, nickname: "Smoke", emit() {}, sendChat() {} }, challenged = { id: 2, nickname: "Rival", emit() {}, sendChat() {} };
  const typedInvitation = { id: "t", sessionId: "ts", activityId: "duel:standard", fromPlayerId: 1, toPlayerId: 2, createdAt: "2026-12-12T00:00:00.000Z", expiresAt: "2026-12-12T00:00:30.000Z" };
  const typedSession = { id: "ts", participants: session.participants };
  let openInvitations = [], closePrompt = () => {};
  const typedUi = { notify() {}, alert: () => new Promise((resolve) => { closePrompt = () => resolve(null); }), close: () => closePrompt() };
  const typedActivities = {
    definitions: { register: () => async () => 0 },
    sessions: { forPlayer: () => [], get: () => typedSession, create: async () => typedSession, cancel: async () => { answers.push("cancel"); }, complete: async () => {}, start: async () => typedSession },
    invitations: {
      list: () => openInvitations,
      invite: async () => { openInvitations = [typedInvitation]; return typedInvitation; },
      accept: async () => { await new Promise((resolve) => setImmediate(resolve)); answers.push("accept"); openInvitations = []; return typedSession; },
      decline: async () => { answers.push("decline"); openInvitations = []; return typedInvitation; },
      cancel: async () => {},
    },
  };
  global.PlayerManager = { getById: (id) => id === 2 ? challenged : challenger };
  global.Exports = { register() {} };
  global.Events = { on: (name, handler) => { if (!typedHandlers.has(name)) typedHandlers.set(name, handler); }, onClient() {} };
  global.Imports = { get: (name) => {
    if (name === "hmp-lib") return { ...lib, player: { find: () => challenged }, config: { load: (_path, options) => ({ ...options.defaults, countdownSeconds: 1, ranking: { enabled: false } }) } };
    if (name === "hmp-mysql") throw new Error("hmp-mysql is not installed");
    if (name === "hmp-core") return {};
    if (name === "hmp-activities") return typedActivities;
    if (name === "hmp-pvp") return { policy: { register: () => () => {} } };
    return typedUi;
  } };
  delete require.cache[bundlePath];
  require(bundlePath);
  const typedCommand = typedHandlers.get("chatCommand");
  const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve)); };
  typedCommand(challenger, "duel Rival", "duel", ["Rival"]);
  await settle();
  typedCommand(challenged, "duel accept", "duel", ["accept"]);
  await settle();
  assert.deepStrictEqual(answers, ["accept"], "the closed prompt declined the challenge being accepted");

  // Activities drops a departing target's invitation, but only the challenger belongs to the lobby.
  const lobbies = new Map();
  const closed = [];
  typedActivities.sessions.get = (id) => lobbies.get(id) || null;
  typedActivities.sessions.cancel = async (id, context) => {
    assert.strictEqual(context.resource, "hmp-duels");
    closed.push(id);
    lobbies.delete(id);
  };
  const cancelled = (sessionId, activityId, reason = "player disconnected") =>
    typedHandlers.get("hmp:activities:invitation:cancelled")?.({ invitation: { ...typedInvitation, sessionId, activityId, state: "cancelled" }, reason });
  const lobby = { state: "forming", participants: [session.participants[0]] };
  for (const activityId of ["duel:standard", "duel:clash"]) {
    lobbies.set(activityId, { ...lobby, id: activityId, activityId });
    await cancelled(activityId, activityId);
    await cancelled(activityId, activityId); // late delivery after cleanup
  }
  assert.deepStrictEqual(closed, ["duel:standard", "duel:clash"], "release both challengers' exclusive lobbies");
  lobbies.set("other", { ...lobby, id: "other", activityId: "other" });
  lobbies.set("live", { ...typedSession, id: "live", activityId: "duel:standard", state: "running" });
  lobbies.set("next", { ...lobby, id: "next", activityId: "duel:clash" });
  await cancelled("other", "other");
  await cancelled("live", "duel:standard");
  await cancelled("next", "duel:clash", "clash withdrawn");
  openInvitations = [{ ...typedInvitation, sessionId: "next", activityId: "duel:clash" }];
  await cancelled("next", "duel:clash");
  assert.deepStrictEqual([...lobbies.keys()], ["other", "live", "next"]);

  // The host hands the client's key report over already parsed; the strip shows that key, or none.
  const clashHandlers = new Map(), strips = [];
  const clashers = [1, 2].map((id) => ({ id, nickname: `Player ${id}`, connected: true, position: { x: id * 500, y: 0, z: 0 }, emit() {}, sendChat() {} }));
  const clashExports = new Map();
  const clashSession = { id: "c", participants: [{ playerId: 1, nickname: "Player 1" }, { playerId: 2, nickname: "Player 2" }] };
  const clashActivities = {
    definitions: { register: () => async () => 0 },
    sessions: { forPlayer: () => [], get: () => null, create: async () => clashSession, cancel: async () => {}, complete: async () => {}, start: async () => clashSession },
    invitations: { list: () => [{ id: "ci", sessionId: "c", activityId: "duel:clash", fromPlayerId: 1, toPlayerId: 2, createdAt: "2026-12-13T00:00:00.000Z" }], invite: async () => {}, accept: async () => clashSession, decline: async () => {}, cancel: async () => {} },
  };
  global.WandLink = { start: () => ({ active: true, connected: true, ratio: 0.5 }), of: () => null };
  global.PlayerManager = { getById: (id) => clashers.find((entry) => entry.id === id) || null };
  global.Exports = { register: (name, value) => clashExports.set(name, value) };
  global.Events = { on() {}, onClient: (name, handler) => clashHandlers.set(name, handler), emit() {} };
  global.Imports = { get: (name) => {
    if (name === "hmp-lib") return { ...lib, config: { load: (_path, options) => ({ ...options.defaults, ranking: { enabled: false } }) } };
    if (name === "hmp-core") return {};
    if (name === "hmp-activities") return clashActivities;
    if (name === "hmp-pvp") return { policy: { register: () => () => {} } };
    return { ...ui, contest: (target, view) => { if (target.id === 1) strips.push(view); } };
  } };
  delete require.cache[bundlePath];
  require(bundlePath);
  assert.strictEqual(await clashExports.get("clash").accept(clashers[1]), true);
  const shownAfter = async (report) => {
    clashHandlers.get("hmp-duels:clash:key")(clashers[0], report);
    await new Promise((resolve) => setTimeout(resolve, 200));
    return strips.at(-1);
  };
  assert.strictEqual((await shownAfter({ key: "g" })).key, "g", "a parsed key report is read");
  assert.strictEqual((await shownAfter(JSON.stringify({ key: "h" }))).key, "h", "and so is a string one");
  assert.strictEqual((await shownAfter("not json")).key, "h", "a broken report changes nothing");
  assert.match((await shownAfter({ bound: false })).hint, /^No push key/);
  await clashExports.get("clash").forfeit(clashers[0]);
  delete global.WandLink;

  // Ranking off loads without hmp-mysql at all.
  const offExports = new Map(), offHandlers = new Map();
  global.Exports = { register: (name, value) => offExports.set(name, value) };
  global.Events = { on: (name, handler) => offHandlers.set(name, handler), onClient() {} };
  global.Imports = { get: (name) => {
    if (name === "hmp-mysql") throw new Error("hmp-mysql is not installed");
    if (name === "hmp-lib") return { ...lib, config: { load: (_path, options) => ({ ...options.defaults, ranking: { enabled: false } }) } };
    if (name === "hmp-core") return {};
    if (name === "hmp-activities") return ratedActivities;
    if (name === "hmp-pvp") return { policy: { register: () => () => {} } };
    return ui;
  } };
  delete require.cache[bundlePath];
  require(bundlePath);
  assert.strictEqual(offExports.get("ranking").config().enabled, false);
  offHandlers.get("resourceStart")("hmp-duels");
  assert.strictEqual(offExports.get("ranking").status().state, "disabled");
  console.log("hmp-duels bundle contract passed");
})();
