import assert = require("node:assert");
import activityModule = require("../../hmp-activities/server/service");
import rateLimitModule = require("../../hmp-lib/shared/rate-limit");
import pvpModule = require("../../hmp-pvp/server/service");
import clashModule = require("../server/clash");
import type { HmpDuelClashEvent, HmpDuelPlayer } from "../types";
import type { ClashView } from "../server/internal";

const { createActivityService } = activityModule;
const { createClashService, clashConfig, CLASH_ACTIVITY } = clashModule;

interface Player extends HmpDuelPlayer { area: string; dead?: boolean }
interface FakeLink { active: boolean; connected: boolean; ratio: number; a: number; b: number; ended: Array<number | null> }
interface Timer { handler: () => void; ms: number; cancelled: boolean }

const makePlayer = (id: number, x = id * 300, area = "Hogwarts"): Player => ({
    id, nickname: `Player ${id}`, virtualWorld: 0, area, position: { x, y: 0, z: 0 }, connected: true, emit() {},
    location() { return { areaId: this.area, regionId: "GreatHall" }; },
});

function harness(options: { host?: boolean; config?: Record<string, unknown>; offers?: number } = {}) {
    // Players 1-3 stand 3 m apart in a row; 4 is in another area, 5 in another world, 6 far away, 7 too close to 1.
    const players = [makePlayer(1), makePlayer(2), makePlayer(3), makePlayer(4, 1200, "Overland"), { ...makePlayer(5), virtualWorld: 2 }, makePlayer(6, 50_000), makePlayer(7, 400)];
    const byId = (id: number) => players.find((entry) => entry.id === id && entry.connected !== false) || null;
    const core = { characters: { active: (player: Player | number) => { const id = typeof player === "number" ? player : player.id; return { id: id * 10, accountId: id, slot: 1, name: `Character ${id}`, status: "active", createdAt: "", updatedAt: "", deletedAt: null }; } } };
    let sequence = 0;
    let clock = 1_000_000;
    const activities = createActivityService<Player>({ core: core as never, config: { command: "activities", enableCommands: false, maxDefinitions: 10, maxSessions: 10, maxMetadataBytes: 1024, maxInvitations: 20, defaultInvitationTtlSeconds: 30, maximumInvitationTtlSeconds: 60, defaultLobbyTtlSeconds: 300, maximumLobbyTtlSeconds: 600, sweepIntervalSeconds: 30, enableTestActivity: false }, id: () => `clash-${++sequence}` });
    const timers: Timer[] = [];
    const links: FakeLink[] = [];
    const emitted: Array<{ player: number; event: string; payload: Record<string, unknown> }> = [];
    const views: Array<{ player: number; view: ClashView | null }> = [];
    const health = new Map<number, { hp: number; max: number }>([[1, { hp: 200, max: 200 }], [2, { hp: 200, max: 200 }], [3, { hp: 200, max: 200 }]]);
    const holds: Array<[number, number]> = [];
    const released: number[] = [];
    const finished: HmpDuelClashEvent[] = [];
    const warnings: string[] = [];
    const config = clashConfig(options.config || {});
    // Characters hmp-core has already let go of (a player who quit).
    const unloaded = new Set<number>();
    // The host's PvP policy, as hmp-pvp installs it: open-world hits are allowed unless a rule says otherwise.
    let hostPolicy: ((hit: Record<string, unknown>) => unknown) | null = null;
    const pvp = pvpModule.createPvpService({ defaultDecision: "allow", initialLethalMode: false, install: (fn) => { hostPolicy = fn as never; }, clearPolicy: () => { hostPolicy = null; }, vitals: () => null, applyMode: () => undefined });
    const hit = (casterId: number, victimId: number) => hostPolicy!({ casterId, victimId, spellId: 1, spell: "BasicCast", damage: 10, duration: 0, victimHp: 100 });
    const notices: Array<[number, string]> = [];
    const hooks: { vitals?: (id: number) => { hp: number; max: number; ageMs?: number } | null } = {};
    const offers = rateLimitModule.create<number>({ limit: options.offers ?? 100, windowMs: 30_000, now: () => clock });
    const clashes = createClashService<Player>({
        activities, config, invitationTtlSeconds: 30,
        player: byId,
        startLink: options.host === false ? null : (a, b) => {
            const link: FakeLink = { active: true, connected: false, ratio: 0.5, a: a.id, b: b.id, ended: [] };
            links.push(link); return link;
        },
        pushLink: (raw, member, amount) => {
            const link = raw as FakeLink;
            if (!link.active || (member.id !== link.a && member.id !== link.b)) return null;
            link.ratio = Math.min(1, Math.max(0, link.ratio + (member.id === link.a ? amount : -amount)));
            return link.ratio;
        },
        endLink: (raw, winner) => { const link = raw as FakeLink; link.active = false; link.ended.push(winner ? winner.id : null); },
        position: (player) => player.position || null,
        dead: (player) => player.dead === true,
        vitals: (id) => hooks.vitals ? hooks.vitals(id) : health.get(id) || null,
        setHealth: (id, hp) => { const entry = health.get(id); if (!entry) return false; entry.hp = hp; return true; },
        hold: (id, ms) => { holds.push([id, ms]); return true; },
        release: (id) => { released.push(id); },
        pvp: pvp as never,
        allowOffer: (id) => offers.allow(id),
        character: (id) => unloaded.has(id) ? null : { id: id * 10, name: `Character ${id}` },
        emit: (player, event, payload) => emitted.push({ player: player.id, event, payload }),
        notify: (player, message) => { notices.push([player.id, message]); },
        view: (player, view) => views.push({ player: player.id, view }),
        finished: (event) => finished.push(event),
        warn: (message) => warnings.push(message),
        now: () => clock,
        setTimer: ((handler: () => void, ms: number) => { const timer = { handler, ms, cancelled: false }; timers.push(timer); return timer as unknown as NodeJS.Timeout; }),
        clearTimer: (timer) => { (timer as unknown as Timer).cancelled = true; },
    });
    const advance = (ms: number) => { clock += ms; };
    // Runs every timer due so far, oldest first, including ones they schedule.
    const runTimers = (predicate: (timer: Timer) => boolean = () => true) => {
        for (let guard = 0; guard < 1000; guard++) {
            const next = timers.find((timer) => !timer.cancelled && predicate(timer));
            if (!next) return;
            next.cancelled = true; next.handler();
        }
    };
    const start = async (a = players[0], b = players[1]) => { await clashes.challenge(a, b); assert.strictEqual(await clashes.accept(b), true); return links.at(-1)!; };
    // Presses spaced past the rate limit.
    const press = (player: Player, count: number) => { let counted = 0; for (let i = 0; i < count; i++) { advance(config.minPushIntervalMs); if (clashes.push(player)) counted++; } return counted; };
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    return { players, activities, clashes, config, timers, links, emitted, views, health, holds, released, finished, warnings, advance, runTimers, start, press, settle, unloaded, notices, hooks, hit, activityService: activities };
}

async function inviteAndRefusals(): Promise<void> {
    const h = harness();
    const [p1, p2, p3, p4, p5, p6, p7] = h.players;
    // The invitation is a private hmp-activities one, as a duel's is.
    const challenge = await h.clashes.challenge(p1, p2);
    const invitations = h.activities.invitations.list();
    assert.strictEqual(invitations.length, 1);
    assert.strictEqual(invitations[0].activityId, CLASH_ACTIVITY);
    assert.strictEqual(h.links.length, 0, "nothing links before the target accepts");
    // One clash at a time: the challenger's session is exclusive.
    await assert.rejects(h.clashes.challenge(p1, p3), /Leave your current activity/);
    assert.strictEqual(await h.clashes.accept(p2), true);
    assert.strictEqual(h.activities.sessions.get(challenge.sessionId)?.state, "running");
    assert.strictEqual(h.links.length, 1);
    assert.deepStrictEqual([h.links[0].a, h.links[0].b], [1, 2]);
    assert.ok(h.emitted.some((entry) => entry.player === 2 && entry.event === "hmp-duels:clash:start" && entry.payload.key === "e"));
    // Each player's strip puts themselves on the left.
    assert.deepStrictEqual(h.views.filter((entry) => entry.view).map((entry) => [entry.player, entry.view!.left, entry.view!.right]), [[1, "Character 1", "Character 2"], [2, "Character 2", "Character 1"]]);
    await assert.rejects(h.clashes.challenge(p3, p1), /already in a wand clash/);

    // Range, world and area are checked on the server, before the invitation and again on acceptance.
    await assert.rejects(h.clashes.challenge(p3, p6), /too far away/);
    await assert.rejects(h.clashes.challenge(p3, p5), /another world/);
    await assert.rejects(h.clashes.challenge(p3, p4), /game area/);
    await assert.rejects(h.clashes.challenge(p3, p3), /yourself/);
    h.players[6].position = { x: 3 * 300 + 100, y: 0, z: 0 };
    await assert.rejects(h.clashes.challenge(p3, p7), /at least 1\.5 m/);
    // A target who walks away while the invitation waits is refused at acceptance, and the session is let go.
    const h2 = harness();
    const pending = await h2.clashes.challenge(h2.players[0], h2.players[1]);
    h2.players[1].position = { x: 90_000, y: 0, z: 0 };
    await assert.rejects(h2.clashes.accept(h2.players[1]), /too far away/);
    assert.strictEqual(h2.activities.sessions.get(pending.sessionId), null);
    assert.strictEqual(h2.links.length, 0);
    // A down player cannot clash.
    h2.players[2].dead = true;
    await assert.rejects(h2.clashes.challenge(h2.players[0], h2.players[2]), /is down/);
    // Declining leaves nothing behind.
    h2.players[1].position = { x: 600, y: 0, z: 0 };
    await h2.clashes.challenge(h2.players[0], h2.players[1]);
    assert.strictEqual(await h2.clashes.decline(h2.players[1]), true);
    assert.strictEqual(h2.activities.sessions.forPlayer(h2.players[0]).length, 0);
}

async function serverDecides(): Promise<void> {
    const h = harness();
    const [p1, p2, p3] = h.players;
    const link = await h.start();
    // Presses before the beams meet count for nothing.
    assert.strictEqual(h.press(p1, 3), 0);
    assert.strictEqual(link.ratio, 0.5);
    link.connected = true;
    // The strip shows "reaching out" until a tick sees the beams meet, then the push key.
    assert.strictEqual(h.views.at(-1)?.view?.connected, false);
    const tick = h.timers.find((timer) => !timer.cancelled && timer.ms === 500)!;
    tick.cancelled = true; tick.handler();
    assert.deepStrictEqual(h.views.slice(-2).map((entry) => [entry.view?.connected, entry.view?.key]), [[true, "e"], [true, "e"]]);
    // A player who rebound the push key on the game's Controls page sees their own key; only their strip changes.
    assert.strictEqual(h.clashes.reportKey(p1, "G"), true);
    h.runTimers((timer) => timer.ms !== 500);
    assert.deepStrictEqual(h.views.slice(-2).map((entry) => [entry.player, entry.view?.key]), [[1, "g"], [2, "e"]]);
    assert.strictEqual(h.clashes.reportKey(p1, "g"), false, "the same key again changes nothing");
    assert.strictEqual(h.clashes.reportKey(p1, "not a key!"), false);
    assert.strictEqual(h.clashes.reportKey(p3, "h"), false, "someone outside the clash has no strip to change");
    assert.strictEqual(h.clashes.reportKey(p1, null), false, "no key named is not a report");
    // A push row left on no key the client can name shows no key on that player's strip.
    assert.strictEqual(h.clashes.reportKey(p1, ""), true);
    h.runTimers((timer) => timer.ms !== 500);
    assert.deepStrictEqual(h.views.slice(-2).map((entry) => [entry.player, entry.view?.key]), [[1, ""], [2, "e"]]);
    for (const key of ["h", "j"]) assert.strictEqual(h.clashes.reportKey(p1, key), true);
    assert.strictEqual(h.clashes.reportKey(p1, "l"), false, "a client reports its key a few times a clash, not without end");
    // Presses closer together than minPushIntervalMs are dropped, however fast a client sends them.
    h.advance(1000);
    assert.strictEqual(h.clashes.push(p1), true);
    for (let i = 0; i < 50; i++) assert.strictEqual(h.clashes.push(p1), false);
    assert.ok(Math.abs(link.ratio - (0.5 + 0.5 / 30)) < 1e-9);
    // Someone outside the clash pushes nothing.
    assert.strictEqual(h.clashes.push(p3), false);
    // A forged "win" is only ever one more press: the server reads the winner off the link's ratio.
    h.press(p2, 10);
    assert.ok(link.ratio < 0.5);
    assert.strictEqual(h.finished.length, 0);
    assert.strictEqual(link.active, true);
    // The strip follows the ratio, at most every 100 ms.
    h.runTimers((timer) => timer.ms <= 100);
    const latest = h.views.filter((entry) => entry.player === 2 && entry.view && !entry.view.result).at(-1)!.view!;
    assert.ok(latest.value > 0.5, "player 2 sees themselves ahead");
    const pressesA = h.press(p1, 39);
    assert.strictEqual(pressesA, 39);
    await h.settle();
    assert.deepStrictEqual(link.ended, [1], "the server ends the link in the winner's favour");
    assert.strictEqual(h.finished.length, 1);
    const result = h.finished[0];
    assert.deepStrictEqual([result.winnerPlayerId, result.loserPlayerId, result.reason, result.winnerCharacterId, result.loserCharacterId], [1, 2, "push", 10, 20]);
    assert.deepStrictEqual(result.presses, { winner: 40, loser: 10 });
    // The loser loses a quarter of their maximum health.
    assert.strictEqual(h.health.get(2)!.hp, 150);
    assert.strictEqual(result.healthLost, 50);
    assert.strictEqual(h.health.get(1)!.hp, 200);
    assert.ok(h.emitted.some((entry) => entry.player === 2 && entry.event === "hmp-duels:clash:end" && entry.payload.result === "lost" && entry.payload.healthLost === 50));
    assert.deepStrictEqual(h.views.filter((entry) => entry.view?.result).map((entry) => [entry.player, entry.view!.result, entry.view!.detail]), [[1, "won", undefined], [2, "lost", "50 health lost"]]);
    // The session is completed with the server's result, and presses after the end do nothing.
    assert.strictEqual(h.activities.sessions.forPlayer(p1).length, 0);
    assert.strictEqual(h.press(p2, 5), 0);
    // Both players are stunned: held where they stand, and told to hold their input, until the stun ends.
    assert.deepStrictEqual(h.holds, [[1, 4000], [2, 4000]]);
    assert.deepStrictEqual(h.emitted.filter((entry) => entry.event === "hmp-duels:clash:stun").map((entry) => [entry.player, entry.payload.seconds]), [[1, 4], [2, 4]]);
    h.runTimers((timer) => timer.ms === 4000);
    assert.deepStrictEqual(h.released, [1, 2]);
    assert.deepStrictEqual(h.emitted.filter((entry) => entry.event === "hmp-duels:clash:stun").slice(2).map((entry) => [entry.player, entry.payload.seconds]), [[1, 0], [2, 0]]);
    assert.strictEqual(h.clashes.status().stunned, 0);
}

async function healthAndCooldown(): Promise<void> {
    const h = harness({ config: { loserHealthShare: 0.5, cooldownSeconds: 60 } });
    const [p1, p2, p3] = h.players;
    // Health never reaches zero: a loser on 30 of 200 is left on 1.
    h.health.set(2, { hp: 30, max: 200 });
    let link = await h.start();
    link.connected = true;
    await h.clashes.forfeit(p2);
    await h.settle();
    assert.strictEqual(h.health.get(2)!.hp, 1);
    assert.strictEqual(h.finished[0].healthLost, 29);
    assert.strictEqual(h.finished[0].reason, "forfeit");
    // ...and one already on 1 loses nothing more.
    // Both players rest before another clash, each against anyone.
    await assert.rejects(h.clashes.challenge(p1, p3), /Your wand needs 60 s/);
    await assert.rejects(h.clashes.challenge(p3, p2), /Player 2 needs 60 s/);
    assert.strictEqual(h.clashes.cooldown(p1), 60);
    h.advance(61_000);
    assert.strictEqual(h.clashes.cooldown(p1), 0);
    link = await h.start();
    link.connected = true;
    await h.clashes.forfeit(p2);
    assert.strictEqual(h.health.get(2)!.hp, 1);
    assert.strictEqual(h.finished[1].healthLost, 0);

    // Beams that never meet: the clash is called off with no winner, no health lost and no rest.
    const quiet = harness();
    const idle = await quiet.start();
    quiet.advance(11_000);
    quiet.runTimers((timer) => timer.ms === 500);
    await quiet.settle();
    assert.deepStrictEqual(idle.ended, [null]);
    assert.strictEqual(quiet.finished.length, 0);
    assert.strictEqual(quiet.clashes.cooldown(quiet.players[0]), 0);
    assert.deepStrictEqual(quiet.holds, []);
    assert.ok(quiet.views.some((entry) => entry.view?.result === "draw" && entry.view.detail === "The beams never met"));
    // A clash still undecided at maxSeconds is a draw.
    const long = harness();
    const stalled = await long.start();
    stalled.connected = true;
    long.runTimers((timer) => timer.ms === 500 && (long.advance(500), true));
    await long.settle();
    assert.deepStrictEqual(stalled.ended, [null]);
    assert.strictEqual(long.finished.length, 0);
    assert.ok(long.clashes.cooldown(long.players[0]) > 0, "a clash that met costs its rest even as a draw");
}

async function departures(): Promise<void> {
    // A player who leaves mid-clash loses it; the one who stays takes no stun, and nobody is hurt.
    const h = harness();
    const [p1, p2] = h.players;
    let link = await h.start();
    link.connected = true;
    h.press(p1, 3);
    p2.connected = false;
    await h.clashes.disconnected(p2);
    await h.settle();
    assert.deepStrictEqual([h.finished[0].winnerPlayerId, h.finished[0].loserPlayerId, h.finished[0].reason, h.finished[0].healthLost], [1, 2, "disconnect", 0]);
    assert.deepStrictEqual(link.ended, [1]);
    assert.deepStrictEqual(h.holds, []);
    assert.strictEqual(h.clashes.status().live, 0);
    assert.strictEqual(h.activities.sessions.forPlayer(p1).length, 0);
    assert.strictEqual(h.timers.filter((timer) => !timer.cancelled).length, 0, "no clash timer outlives it");
    p2.connected = true;

    // A member who cancels the session through hmp-activities gives the clash up; a cancel from outside has no winner.
    const called = harness();
    link = await called.start();
    link.connected = true;
    const sessionOf = (player: Player) => called.activities.sessions.forPlayer(player)[0].id;
    await called.activities.sessions.cancel(sessionOf(called.players[0]), { actor: called.players[0], reason: "cancelled by leader" });
    await called.settle();
    assert.deepStrictEqual([called.finished[0].winnerPlayerId, called.finished[0].loserPlayerId, called.finished[0].reason, called.finished[0].healthLost], [2, 1, "forfeit", 50]);
    assert.deepStrictEqual(link.ended, [2]);
    called.advance(called.config.cooldownSeconds * 1000 + 30_000);
    link = await called.start();
    await called.activities.sessions.cancel(sessionOf(called.players[0]), { resource: "hmp-duels", reason: "event over" });
    await called.settle();
    assert.strictEqual(called.finished.length, 1, "a clash called off from outside has no winner");
    assert.deepStrictEqual(link.ended, [null]);

    // The game ending the link because a member fell decides it for the other, without ending it twice.
    const fell = harness();
    link = await fell.start();
    link.connected = true;
    fell.players[0].dead = true;
    link.active = false;
    fell.clashes.linkEnded(link, "playerDied");
    fell.runTimers((timer) => timer.ms === 0);
    await fell.settle();
    assert.deepStrictEqual([fell.finished[0].winnerPlayerId, fell.finished[0].reason], [2, "died"]);
    assert.deepStrictEqual(link.ended, []);

    // Stopping the resource lets every link go and stands every stunned player up.
    const stopping = harness();
    link = await stopping.start();
    link.connected = true;
    link.ratio = 1 - 0.5 / 30;
    stopping.press(stopping.players[0], 1);
    await stopping.settle();
    const running = await stopping.start(stopping.players[2], stopping.players[6]);
    await stopping.clashes.stop();
    assert.deepStrictEqual(running.ended, [null]);
    assert.deepStrictEqual(stopping.released.sort(), [1, 2]);
    assert.strictEqual(stopping.clashes.status().stunned, 0);
    assert.strictEqual(stopping.clashes.status().state, "stopped");
    await assert.rejects(stopping.clashes.challenge(stopping.players[0], stopping.players[1]), /stopped/);
}

async function olderHostAndConfig(): Promise<void> {
    // Without the host's WandLink the mode is off: no link, a clear refusal, nothing else touched.
    const h = harness({ host: false });
    assert.strictEqual(h.clashes.status().state, "off");
    await assert.rejects(h.clashes.challenge(h.players[0], h.players[1]), /HogwartsMP 1\.9/);
    assert.strictEqual(h.activities.invitations.list().length, 0);
    const off = harness({ config: { enabled: false } });
    await assert.rejects(off.clashes.challenge(off.players[0], off.players[1]), /turned off/);
    assert.deepStrictEqual(clashConfig({}).loserHealthShare, 0.25);
    assert.throws(() => clashConfig({ loserHealthShare: 1.5 }), /loserHealthShare/);
    assert.throws(() => clashConfig({ pushesToWin: 2 }), /pushesToWin/);
    assert.throws(() => clashConfig({ command: "two words" }), /command/);
    assert.strictEqual(clashConfig({ stunSeconds: 0 }).stunSeconds, 0);
}

inviteAndRefusals().then(serverDecides).then(healthAndCooldown).then(departures).then(olderHostAndConfig).then(reviewFixes).then(() => console.log("hmp-duels clash tests passed"));

async function reviewFixes(): Promise<void> {
    // A player who quits mid-clash rests on their character, which hmp-core has already let go of by then.
    const quit = harness();
    let link = await quit.start();
    link.connected = true;
    quit.players[1].connected = false;
    quit.unloaded.add(2);
    await quit.clashes.disconnected(quit.players[1]);
    quit.players[1].connected = true;
    quit.unloaded.delete(2);
    assert.strictEqual(quit.clashes.cooldown(quit.players[1]), 300, "coming back does not skip the rest");
    await assert.rejects(quit.clashes.challenge(quit.players[1], quit.players[2]), /Your wand needs/);

    // wandLinkEnded before playerDied: hmp-duels waits a tick, and the death names the loser.
    const order = harness();
    link = await order.start();
    link.connected = true;
    link.active = false;
    order.clashes.linkEnded(link, "playerDied");
    assert.strictEqual(order.finished.length, 0, "nothing is decided on the game's word alone");
    // The link's own tick, meanwhile, does not call it off.
    order.runTimers((timer) => timer.ms === 500);
    assert.strictEqual(order.clashes.status().live, 1);
    order.players[0].dead = true;
    await order.clashes.died(order.players[0]);
    order.runTimers((timer) => timer.ms === 0);
    await order.settle();
    assert.deepStrictEqual(order.finished.map((entry) => [entry.winnerPlayerId, entry.reason]), [[2, "died"]]);
    // wandLinkEnded before the leaver is gone from PlayerManager: the next tick finds them gone.
    const leave = harness();
    link = await leave.start();
    link.connected = true;
    link.active = false;
    leave.clashes.linkEnded(link, "playerLeft");
    leave.players[1].connected = false;
    leave.runTimers((timer) => timer.ms === 0);
    await leave.settle();
    assert.deepStrictEqual(leave.finished.map((entry) => [entry.winnerPlayerId, entry.reason]), [[1, "disconnect"]]);
    // playerDisconnect first: the game's report after it changes nothing.
    const first = harness();
    link = await first.start();
    link.connected = true;
    first.players[1].connected = false;
    await first.clashes.disconnected(first.players[1]);
    link.active = false;
    first.clashes.linkEnded(link, "playerLeft");
    first.runTimers((timer) => timer.ms === 0);
    await first.settle();
    assert.deepStrictEqual(first.finished.map((entry) => entry.reason), ["disconnect"]);
    // Nobody visibly gone a tick later: the clash is called off, as before.
    const unclear = harness();
    link = await unclear.start();
    link.active = false;
    unclear.clashes.linkEnded(link, "playerLeft");
    unclear.runTimers((timer) => timer.ms === 0);
    await unclear.settle();
    assert.strictEqual(unclear.finished.length, 0);
    assert.strictEqual(unclear.clashes.status().live, 0);

    // A forfeit stuns nobody and guards nobody: offering and forfeiting at once buys no protection from a fight.
    const quick = harness();
    link = await quick.start();
    link.connected = true;
    await quick.clashes.forfeit(quick.players[1]);
    assert.deepStrictEqual(quick.holds, []);
    assert.ok(!quick.emitted.some((entry) => entry.event === "hmp-duels:clash:stun"));
    assert.notStrictEqual(quick.hit(3, 2), false);
    assert.notStrictEqual(quick.hit(3, 1), false);
    assert.strictEqual(quick.finished[0].healthLost, 50, "a forfeit still costs the loser");
    // A pushed win stuns both, and no player may hit them until the stun ends; nobody else is guarded.
    const guard = harness();
    link = await guard.start();
    link.connected = true;
    link.ratio = 1 - 0.5 / 30;
    guard.press(guard.players[0], 1);
    await guard.settle();
    assert.deepStrictEqual(guard.holds, [[1, 4000], [2, 4000]]);
    assert.strictEqual(guard.hit(3, 1), false);
    assert.strictEqual(guard.hit(3, 2), false);
    assert.strictEqual(guard.hit(1, 2), false);
    // Nor may a stunned player hit anyone meanwhile, a spell still in flight included.
    assert.strictEqual(guard.hit(1, 3), false);
    assert.strictEqual(guard.hit(2, 3), false);
    assert.notStrictEqual(guard.hit(3, 4), false, "players outside the clash are left alone");
    guard.runTimers((timer) => timer.ms === 4000);
    assert.notStrictEqual(guard.hit(3, 1), false);
    assert.notStrictEqual(guard.hit(3, 2), false);
    assert.notStrictEqual(guard.hit(1, 3), false);
    // Stopping the resource takes its rule away with it.
    await guard.clashes.stop();
    assert.notStrictEqual(guard.hit(3, 1), false);

    // A challenger busy with another activity may not offer a clash.
    const busy = harness();
    busy.activityService.definitions.register({ id: "test:busy", resource: "test", label: "Busy", minimumPlayers: 1, maximumPlayers: 4, exclusive: false, scope: "global" } as never);
    await busy.activityService.sessions.create(busy.players[0], "test:busy", {});
    await assert.rejects(busy.clashes.challenge(busy.players[0], busy.players[1]), /Leave your current activity/);
    await assert.rejects(busy.clashes.challenge(busy.players[1], busy.players[0]), /already in an activity/);

    // Offers: one bucket per challenger.
    const spam = harness({ offers: 2 });
    const [s1, s2, s3] = spam.players;
    await spam.clashes.challenge(s1, s2);
    await spam.clashes.cancel(s1);
    await spam.clashes.challenge(s1, s3);
    await spam.clashes.cancel(s1);
    await assert.rejects(spam.clashes.challenge(s1, s2), /too fast/);
    // A declined offer rests that challenger against that target, and only that pair.
    const rest = harness();
    const [r1, r2, r3] = rest.players;
    await rest.clashes.challenge(r1, r2);
    assert.strictEqual(await rest.clashes.decline(r2), true);
    await assert.rejects(rest.clashes.challenge(r1, r2), /turned down your last clash; wait 30 s/);
    await rest.clashes.challenge(r2, r1);
    await rest.clashes.cancel(r2);
    rest.advance(31_000);
    await rest.clashes.challenge(r1, r2);
    await rest.clashes.cancel(r1);
    // So does one left to expire.
    const pending = await rest.clashes.challenge(r3, r2);
    const invitation = rest.activities.invitations.list().find((entry) => entry.id === pending.invitationId)!;
    await rest.clashes.expired({ invitation });
    await assert.rejects(rest.clashes.challenge(r3, r2), /turned down/);

    // Two offers at once: the target picks one by challenger, or takes the newest.
    const pick = harness();
    const [k1, k2, k3] = pick.players;
    await pick.clashes.challenge(k1, k2);
    await pick.clashes.challenge(k3, k2);
    assert.strictEqual(await pick.clashes.accept(k2, k1), true);
    assert.deepStrictEqual([pick.links[0].a, pick.links[0].b], [1, 2]);
    const newest = harness();
    const [n1, n2, n3] = newest.players;
    await newest.clashes.challenge(n1, n2);
    newest.advance(5);
    await newest.clashes.challenge(n3, n2);
    assert.strictEqual(await newest.clashes.accept(n2, 99), false, "no offer from that player");
    assert.strictEqual(await newest.clashes.decline(n2, "no", n1.id), true);
    assert.strictEqual(await newest.clashes.accept(n2), true);
    assert.deepStrictEqual([newest.links[0].a, newest.links[0].b], [3, 2]);

    // Acceptance refused after the invitation: the waiting challenger is told; the area is checked again too.
    const moved = harness();
    await moved.clashes.challenge(moved.players[0], moved.players[1]);
    // hmp-activities checks the target against the session's area; hmp-duels checks the two players against each other.
    moved.players[0].area = "Overland";
    await assert.rejects(moved.clashes.accept(moved.players[1]), /another game area/);
    assert.deepStrictEqual(moved.notices.map(([id]) => id), [1]);
    assert.match(moved.notices[0][1], /could not start: .*another game area/);

    // Health: a stale reading is logged, and the clash never sets more than the latest health it knows.
    const stale = harness();
    link = await stale.start();
    link.connected = true;
    const readings = [{ hp: 200, max: 200, ageMs: 2500 }, { hp: 120, max: 200, ageMs: 0 }];
    stale.hooks.vitals = (id) => id === 2 ? readings.shift() || null : { hp: 200, max: 200 };
    await stale.clashes.forfeit(stale.players[1]);
    assert.strictEqual(stale.health.get(2)!.hp, 200, "no setHealth that would heal from 120 to 150");
    assert.strictEqual(stale.finished[0].healthLost, 0);
    assert.ok(stale.warnings.some((message) => /2500 ms old/.test(message)));

    // A clash point a float's width from the end is there.
    const edge = harness();
    link = await edge.start();
    link.connected = true;
    link.ratio = 1 - 0.5 / 30 - 1e-9;
    edge.press(edge.players[0], 1);
    await edge.settle();
    assert.deepStrictEqual(edge.finished.map((entry) => entry.winnerPlayerId), [1]);

    // The clash command must not take the duel's.
    assert.throws(() => clashConfig({ command: "Duel" }, "duel"), /differ from the duel's command/);
    assert.strictEqual(clashConfig({}, "duel").command, "clash");
}
