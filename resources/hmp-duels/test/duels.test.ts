import assert = require("node:assert");
import activityModule = require("../../hmp-activities/server/service");
import pvpModule = require("../../hmp-pvp/server/service");
import duelModule = require("../server/service");
import type { HmpDuelPlayer } from "../types";

const { createActivityService } = activityModule;
const { createPvpService } = pvpModule;
const { createDuelService } = duelModule;
interface Player extends HmpDuelPlayer { area: string }
const makePlayer = (id: number, area = "Hogwarts"): Player => ({ id, nickname: `Player ${id}`, virtualWorld: 0, area, emit() {}, location() { return { areaId: this.area, regionId: "GreatHall" }; } });

async function run(): Promise<void> {
    const players = [makePlayer(1), makePlayer(2), makePlayer(3), makePlayer(4, "Overland")];
    const core = { characters: { active: (player: Player | number) => { const id = typeof player === "number" ? player : player.id; return { id: id * 10, accountId: id, slot: 1, name: `Character ${id}`, status: "active", createdAt: "", updatedAt: "", deletedAt: null }; } } };
    let sequence = 0;
    const activities = createActivityService<Player>({ core: core as never, config: { command: "activities", enableCommands: false, maxDefinitions: 10, maxSessions: 10, maxMetadataBytes: 1024, maxInvitations: 20, defaultInvitationTtlSeconds: 30, maximumInvitationTtlSeconds: 60, defaultLobbyTtlSeconds: 300, maximumLobbyTtlSeconds: 600, sweepIntervalSeconds: 30, enableTestActivity: false }, id: () => `id-${++sequence}` });
    let nativePolicy: ((hit: any) => any) | null = null;
    const pvp = createPvpService({ defaultDecision: "deny", initialLethalMode: false, install: (fn) => { nativePolicy = fn; }, clearPolicy: () => { nativePolicy = null; }, vitals: () => null, applyMode: () => undefined });
    const timers: Array<() => void> = [];
    const emitted: Array<{ player: number; event: string; payload: Record<string, unknown> }> = [];
    const pairs: Array<[number, number, unknown]> = [];
    const recovery: Array<[number, boolean]> = [];
    const delays: number[] = [];
    const stoodUp: number[] = [];
    const gearSets: Array<[number, { multiplier: number; traits: boolean }]> = [];
    let pairRoom = true;
    let kneelHeld = false;
    let gearHost = true;
    const duels = createDuelService<Player>({
        activities, pvp, player: (id) => players.find((entry) => entry.id === id) || null,
        pair: (a, b, options) => { pairs.push([a, b, options]); return pairRoom || options === null; },
        setRecovery: (id, on) => { recovery.push([id, on]); },
        kneelHeld: () => kneelHeld, endKneel: (id) => { stoodUp.push(id); },
        cosmeticGear: true,
        gearRules: (id) => !gearHost ? null : id === 2 ? { multiplier: 0.5, traits: false } : { multiplier: 1, traits: true },
        setGearRules: (id, rules) => { gearSets.push([id, rules]); },
        emit: (player, event, payload) => emitted.push({ player: player.id, event, payload }), notify() {},
        countdownSeconds: 3, invitationTtlSeconds: 30, koHp: 1,
        setTimer: ((handler: () => void, ms: number) => { timers.push(handler); delays.push(ms); return {} as NodeJS.Timeout; }), clearTimer() {},
    });
    const duel = async (a = players[0], b = players[1]) => { await duels.challenge(a, b); await duels.accept(b); timers.pop()!(); };
    const cosmetic = { multiplier: 0, traits: false };

    const challenge = await duels.challenge(players[0], players[1]);
    assert.strictEqual(activities.invitations.list().length, 1);
    await assert.rejects(duels.challenge(players[0], players[2]), /exclusive activity/);
    await assert.rejects(duels.challenge(players[2], players[3]), /game area/);
    assert.strictEqual(await duels.accept(players[1]), true);
    assert.strictEqual(activities.sessions.get(challenge.sessionId)?.state, "running");
    // The countdown reserves the pair peaceful and holds recovery off.
    assert.deepStrictEqual(pairs, [[1, 2, { hostile: false }]]);
    assert.deepStrictEqual(recovery, [[1, false], [2, false]]);
    // With cosmetic gear on, it also makes both duelists' gear count for nothing.
    assert.deepStrictEqual(gearSets, [[1, cosmetic], [2, cosmetic]]);
    const hit = { casterId: 1, victimId: 2, spellId: 1, spell: "BasicCast", damage: 10, duration: 0, victimHp: 20 };
    assert.strictEqual(nativePolicy!(hit), false);
    timers.shift()!();
    assert.deepStrictEqual(pairs.at(-1), [1, 2, { hostile: true, aim: "lock", defeat: "kneel" }]);
    assert.deepStrictEqual(nativePolicy!(hit), { minHp: 1 });
    // A finishing hit is only floored; the victim's own kneel, reported as pvpDefeat, ends the duel.
    assert.deepStrictEqual(nativePolicy!({ ...hit, damage: 25 }), { minHp: 1 });
    assert.ok(activities.sessions.get(challenge.sessionId));
    await duels.defeated(players[2], players[0]);
    assert.ok(activities.sessions.get(challenge.sessionId));
    await duels.defeated(players[1], players[0]);
    assert.strictEqual(activities.sessions.get(challenge.sessionId), null);
    assert.ok(emitted.some((entry) => entry.event === "hmp-duels:end" && entry.payload.result === "win"));
    assert.ok(emitted.some((entry) => entry.event === "hmp-duels:end" && entry.payload.result === "lose"));
    assert.deepStrictEqual(pairs.at(-1), [1, 2, null]);
    assert.deepStrictEqual(recovery.slice(-2), [[1, true], [2, true]]);
    // The end puts back each duelist's own gear rules.
    assert.deepStrictEqual(gearSets.slice(2), [[1, { multiplier: 1, traits: true }], [2, { multiplier: 0.5, traits: false }]]);
    // Rules whose kneel ends by itself, an older host's among them, leave the loser to it.
    assert.strictEqual(timers.length, 0);

    // A host with no room for another pair refuses the duel instead of starting an unprotected one.
    pairRoom = false;
    const refused = await duels.challenge(players[0], players[1]);
    await assert.rejects(duels.accept(players[1]), /no room/);
    assert.strictEqual(activities.sessions.get(refused.sessionId), null);
    pairRoom = true;

    await duels.challenge(players[0], players[1]);
    assert.strictEqual(await duels.decline(players[1]), true);
    assert.strictEqual(activities.sessions.forPlayer(players[0]).length, 0);
    // Neither a refused nor a declined challenge touched anyone's gear.
    assert.strictEqual(gearSets.length, 4);

    // A disconnected duelist's gear rules leave with them; the one still here gets theirs back.
    gearSets.length = 0;
    await duel();
    await duels.disconnected(players[1]);
    assert.deepStrictEqual(gearSets, [[1, cosmetic], [2, cosmetic], [1, { multiplier: 1, traits: true }]]);
    // A host without gear rules leaves gear as it is.
    gearHost = false; gearSets.length = 0;
    await duel();
    await duels.forfeit(players[0]);
    assert.deepStrictEqual(gearSets, []);
    gearHost = true;

    // Rules that hold kneels leave the duel to stand its loser up, after the rules' default kneel.
    kneelHeld = true;
    await duel();
    await duels.defeated(players[0], players[1]);
    assert.strictEqual(delays.at(-1), 4000);
    timers.shift()!();
    assert.deepStrictEqual(stoodUp, [1]);
    // A forfeit kneels nobody.
    await duel();
    await duels.forfeit(players[1]);
    assert.strictEqual(timers.length, 0);
    // A duelist who cancels the running duel through hmp-activities forfeits it; a cancel from outside has no winner.
    const ends = () => emitted.filter((entry) => entry.event === "hmp-duels:end").slice(-2).map((entry) => [entry.player, entry.payload.result, entry.payload.reason]);
    await duel();
    await activities.sessions.cancel(activities.sessions.forPlayer(players[0])[0].id, { actor: players[0], reason: "cancelled by leader" });
    assert.deepStrictEqual(ends(), [[1, "lose", "forfeit"], [2, "win", "forfeit"]]);
    await duel();
    await activities.sessions.cancel(activities.sessions.forPlayer(players[0])[0].id, { resource: "hmp-duels", reason: "event over" });
    assert.deepStrictEqual(ends(), [[1, "cancelled", "event over"], [2, "cancelled", "event over"]]);
    const withdrawn = await duels.challenge(players[0], players[1]);
    await activities.sessions.cancel(withdrawn.sessionId, { actor: players[0], reason: "cancelled by leader" });
    assert.deepStrictEqual(emitted.at(-1)?.payload.result, "cancelled", "a challenge nobody accepted is no duel to give up");
    // Stopping the resource stands a loser still held down up at once, and gives a running duel's gear back.
    await duel();
    await duels.defeated(players[1], players[0]);
    assert.strictEqual(timers.length, 1);
    await duel(players[0], players[2]);
    gearSets.length = 0;
    await duels.stop(); await activities.stop(); pvp.stop();
    assert.deepStrictEqual(stoodUp, [1, 2]);
    assert.deepStrictEqual(gearSets, [[1, { multiplier: 1, traits: true }], [3, { multiplier: 1, traits: true }]]);
    assert.strictEqual(duels.status().state, "stopped");
    assert.ok(!emitted.some((entry) => entry.event === "hmp-duels:dodge"), "duelists may dodge by default");
}
async function dodgeRule(): Promise<void> {
    const players = [makePlayer(1), makePlayer(2), makePlayer(3)];
    const core = { characters: { active: (player: Player | number) => { const id = typeof player === "number" ? player : player.id; return { id: id * 10, accountId: id, slot: 1, name: `Character ${id}`, status: "active", createdAt: "", updatedAt: "", deletedAt: null }; } } };
    let sequence = 0;
    const activities = createActivityService<Player>({ core: core as never, config: { command: "activities", enableCommands: false, maxDefinitions: 10, maxSessions: 10, maxMetadataBytes: 1024, maxInvitations: 20, defaultInvitationTtlSeconds: 30, maximumInvitationTtlSeconds: 60, defaultLobbyTtlSeconds: 300, maximumLobbyTtlSeconds: 600, sweepIntervalSeconds: 30, enableTestActivity: false }, id: () => `dodge-${++sequence}` });
    const pvp = createPvpService({ defaultDecision: "deny", initialLethalMode: false, install: () => undefined, clearPolicy: () => undefined, vitals: () => null, applyMode: () => undefined });
    const timers: Array<() => void> = [];
    const dodges: Array<[number, unknown]> = [];
    const resets: number[] = [];
    const duels = createDuelService<Player>({
        activities, pvp, player: (id) => players.find((entry) => entry.id === id) || null,
        pair: () => true, setRecovery() {},
        dodge: false,
        resetCooldowns: (id) => resets.push(id),
        emit: (player, event, payload) => { if (event === "hmp-duels:dodge") dodges.push([player.id, payload.enabled]); }, notify() {},
        countdownSeconds: 3, invitationTtlSeconds: 30, koHp: 1,
        setTimer: ((handler: () => void) => { timers.push(handler); return {} as NodeJS.Timeout; }), clearTimer() {},
    });
    const duel = async (a = players[0], b = players[1]) => { await duels.challenge(a, b); await duels.accept(b); timers.pop()!(); };

    // dodge: false holds both duelists' dodge off from the countdown, and gives it back however the duel ends.
    await duels.challenge(players[0], players[1]);
    await duels.accept(players[1]);
    assert.deepStrictEqual(dodges, [[1, false], [2, false]]);
    assert.deepStrictEqual(resets, [], "cooldowns run on through the countdown");
    timers.pop()!();
    assert.deepStrictEqual(resets, [1, 2], "both duelists start the fight with every spell ready");
    await duels.defeated(players[1], players[0]);
    assert.deepStrictEqual(dodges.slice(2), [[1, true], [2, true]]);

    // A declined challenge never held anyone's dodge.
    dodges.length = 0;
    await duels.challenge(players[0], players[1]);
    await duels.decline(players[1]);
    assert.deepStrictEqual(dodges, []);
    assert.deepStrictEqual(resets, [1, 2], "a declined challenge resets nothing");

    // A duelist who leaves takes their client's hold with them; the one still here gets dodge back.
    await duel();
    await duels.disconnected(players[1]);
    assert.deepStrictEqual(dodges, [[1, false], [2, false], [1, true]]);

    // Stopping hmp-duels gives a running duel's dodge back at once.
    dodges.length = 0;
    await duel(players[0], players[2]);
    await duels.stop(); await activities.stop(); pvp.stop();
    assert.deepStrictEqual(dodges, [[1, false], [3, false], [1, true], [3, true]]);
}

async function twoChallengers(): Promise<void> {
    const offers: number[] = [];
    const players = [makePlayer(1), makePlayer(2), makePlayer(3)];
    const core = { characters: { active: (player: Player | number) => { const id = typeof player === "number" ? player : player.id; return { id: id * 10, accountId: id, slot: 1, name: `Character ${id}`, status: "active", createdAt: "", updatedAt: "", deletedAt: null }; } } };
    let sequence = 0;
    const activities = createActivityService<Player>({ core: core as never, config: { command: "activities", enableCommands: false, maxDefinitions: 10, maxSessions: 10, maxMetadataBytes: 1024, maxInvitations: 20, defaultInvitationTtlSeconds: 30, maximumInvitationTtlSeconds: 60, defaultLobbyTtlSeconds: 300, maximumLobbyTtlSeconds: 600, sweepIntervalSeconds: 30, enableTestActivity: false }, id: () => `dodge-${++sequence}` });
    const pvp = createPvpService({ defaultDecision: "deny", initialLethalMode: false, install: () => undefined, clearPolicy: () => undefined, vitals: () => null, applyMode: () => undefined });
    const duels = createDuelService<Player>({
        activities, pvp, player: (id) => players.find((entry) => entry.id === id) || null,
        pair: () => true, setRecovery() {}, emit() {}, notify() {},
        countdownSeconds: 3, invitationTtlSeconds: 30, koHp: 1,
        allowOffer: (id) => { offers.push(id); return offers.filter((entry) => entry === id).length <= 3; },
        setTimer: (() => ({}) as NodeJS.Timeout), clearTimer() {},
    });
    const [first, target, second] = players;
    // Each challenge puts a prompt on the target's screen, so one that repeats too fast is refused before it makes one.
    for (let i = 0; i < 3; i++) { await duels.challenge(first, target); assert.strictEqual(await duels.cancel(first), true); }
    await assert.rejects(duels.challenge(first, target), /sending challenges too fast/);
    assert.strictEqual(activities.sessions.forPlayer(first).length, 0);
    assert.strictEqual(activities.invitations.list().length, 0);
    await assert.rejects(duels.challenge(second, second), /cannot challenge yourself/);
    assert.deepStrictEqual(offers, [1, 1, 1, 1], "a challenge that could never be sent uses up none");
    offers.length = 0;
    const fromFirst = await duels.challenge(first, target);
    const fromSecond = await duels.challenge(second, target);
    assert.strictEqual(activities.invitations.list({ playerId: target.id, direction: "incoming" }).length, 2);

    assert.strictEqual(await duels.decline(target, "challenge declined", first), true);
    assert.strictEqual(activities.sessions.get(fromFirst.sessionId), null);
    assert.deepStrictEqual(activities.invitations.list({ playerId: target.id, direction: "incoming" }).map((entry) => entry.id), [fromSecond.invitationId]);
    assert.strictEqual(await duels.accept(target), true);
    assert.strictEqual(activities.sessions.get(fromSecond.sessionId)?.state, "running");
    await duels.stop(); await activities.stop(); pvp.stop();
}

run().then(dodgeRule).then(twoChallengers).then(() => console.log("hmp-duels tests passed"));
