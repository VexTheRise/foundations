import type { HmpActivities, HmpActivityInvitation, HmpActivitySession } from "../../hmp-activities/types";
import type { HmpPvp, HmpPvpHit } from "../../hmp-pvp/types";
import type { HmpDuelChallenge, HmpDuelClashConfig, HmpDuelClashEvent, HmpDuelClashReason, HmpDuelClashes, HmpDuelPlayer } from "../types";
import type { ClashLink, ClashView } from "./internal";

const CLASH_ACTIVITY = "duel:clash";

const DEFAULT_CLASH: Readonly<HmpDuelClashConfig> = Object.freeze({
    enabled: true,
    command: "clash",
    maxDistance: 1200,
    pushesToWin: 30,
    minPushIntervalMs: 75,
    connectTimeoutSeconds: 10,
    maxSeconds: 120,
    loserHealthShare: 0.25,
    stunSeconds: 4,
    cooldownSeconds: 300,
    pushKey: "e",
});

// The game refuses to link two players closer than 1.5 m.
const MIN_DISTANCE = 150;
// How often a running clash checks its link: met, timed out, or ended by the game.
const TICK_MS = 500;
// The contest strip shows the clash point at most this often; presses in between are folded into the next update.
const VIEW_MS = 100;
// The strip closes itself when it hears nothing for a while, so a quiet clash refreshes it.
const REFRESH_MS = 2000;
// After a declined or expired offer, the same challenger waits this long before offering the same player again.
const OFFER_REST_MS = 30_000;
// Health older than this may have changed since; the clash still never heals with it, and says so in the log.
const STALE_VITALS_MS = 1500;
// The clash point is a float: within this of a wand's end counts as there.
const RATIO_EPSILON = 1e-6;
// A key name as Key.bind gives it, which a client reports after a rebind on the game's Controls page.
const KEY_NAME = /^[a-z0-9_]{1,24}$/;
// How often one side may report its key in one clash; it only changes its own strip.
const MAX_KEY_REPORTS = 4;

function number(value: unknown, fallback: number, min: number, max: number, label: string, integer = true): number {
    if (value === undefined || value === null) return fallback;
    const result = Number(value);
    if (!Number.isFinite(result) || (integer && !Number.isSafeInteger(result)) || result < min || result > max) {
        throw new RangeError(`hmp-duels clash.${label} must be ${integer ? "an integer" : "a number"} between ${min} and ${max}`);
    }
    return result;
}

/** Validates `clash` from data/hmp-duels.json against the defaults; a bad value stops the resource, as other settings do. */
function clashConfig(raw: unknown, duelCommand?: string): HmpDuelClashConfig {
    const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Partial<Record<keyof HmpDuelClashConfig, unknown>> : {};
    const command = source.command === undefined ? DEFAULT_CLASH.command : String(source.command).trim().toLowerCase();
    if (!/^[a-z][a-z0-9_-]{0,31}$/.test(command)) throw new TypeError("hmp-duels clash.command must be a chat command name");
    if (duelCommand && command === String(duelCommand).trim().toLowerCase()) throw new TypeError(`hmp-duels clash.command must differ from the duel's command '${command}'`);
    const pushKey = source.pushKey === undefined ? DEFAULT_CLASH.pushKey : String(source.pushKey).trim().toLowerCase();
    if (!/^[a-z0-9]{1,16}$/.test(pushKey)) throw new TypeError("hmp-duels clash.pushKey must be a key name such as \"e\"");
    return {
        enabled: source.enabled === undefined ? DEFAULT_CLASH.enabled : source.enabled === true,
        command,
        maxDistance: number(source.maxDistance, DEFAULT_CLASH.maxDistance, 200, 4000, "maxDistance"),
        pushesToWin: number(source.pushesToWin, DEFAULT_CLASH.pushesToWin, 5, 200, "pushesToWin"),
        minPushIntervalMs: number(source.minPushIntervalMs, DEFAULT_CLASH.minPushIntervalMs, 30, 1000, "minPushIntervalMs"),
        connectTimeoutSeconds: number(source.connectTimeoutSeconds, DEFAULT_CLASH.connectTimeoutSeconds, 5, 60, "connectTimeoutSeconds"),
        maxSeconds: number(source.maxSeconds, DEFAULT_CLASH.maxSeconds, 10, 600, "maxSeconds"),
        loserHealthShare: number(source.loserHealthShare, DEFAULT_CLASH.loserHealthShare, 0, 1, "loserHealthShare", false),
        stunSeconds: number(source.stunSeconds, DEFAULT_CLASH.stunSeconds, 0, 30, "stunSeconds", false),
        cooldownSeconds: number(source.cooldownSeconds, DEFAULT_CLASH.cooldownSeconds, 0, 86_400, "cooldownSeconds"),
        pushKey,
    };
}

interface Vector { x: number; y: number; z: number }

interface ClashDependencies<P extends HmpDuelPlayer> {
    activities: HmpActivities<P>;
    config: HmpDuelClashConfig;
    invitationTtlSeconds: number;
    player(id: number): P | null;
    /** Starts the game's wand link (WandLink.start); null when the host has none, which keeps the mode off. */
    startLink: ((a: P, b: P, maxDistance: number) => ClashLink) | null;
    /** link.push(member, amount): the new ratio, or null when the link is over. */
    pushLink(link: ClashLink, member: P, amount: number): number | null;
    /** link.end(winner); null cancels. */
    endLink(link: ClashLink, winner: P | null): void;
    /** Whether a player is already in a wand link another resource started. */
    linked?(player: P): boolean;
    position(player: P): Vector | null;
    dead?(player: P): boolean;
    /** The host's view of a player's health (Pvp.getVitals); null when it has none yet. */
    vitals(playerId: number): { hp: number; max: number; ageMs?: number } | null;
    setHealth(playerId: number, hp: number): boolean;
    /** Holds a player where they stand for `ms` (player.hold); false when the host refused. */
    hold(playerId: number, ms: number): boolean;
    release(playerId: number): void;
    /** hmp-pvp: while stunned, a player takes no hit from another player. */
    pvp?: HmpPvp;
    /** One bucket per challenger: false refuses another offer for now (hmp-lib rateLimit). */
    allowOffer?(challengerId: number): boolean;
    character?(playerId: number): { id: number; name: string } | null;
    emit(player: P, event: string, payload: Record<string, unknown>): void;
    /** Tells a player something outside the strip: an offer of theirs that could not start. */
    notify(player: P, message: string, tone?: "inform" | "success" | "warning" | "error"): void;
    /** Shows, updates or (null) closes a player's contest strip (hmp-ui). */
    view?(player: P, view: ClashView | null): void;
    /** A clash with a winner ended; called once, after its own teardown. */
    finished?(event: HmpDuelClashEvent): void;
    warn?(message: string): void;
    now?: () => number;
    setTimer?: (handler: () => void, ms: number) => ReturnType<typeof setTimeout>;
    clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}

interface Side {
    playerId: number; nickname: string; characterId: number | null; characterName: string | null;
    /**
     * The key this side's client pushes with, when it reported one other than `pushKey`; "" when its push row sits on no
     * key it can name.
     */
    key: string | null;
    keyReports: number;
}

interface Clash {
    sessionId: string;
    /** Side a is WandLink's playerA: the ratio rises toward 1 while a is winning. */
    a: Side;
    b: Side;
    link: ClashLink | null;
    startedAt: number;
    connectedAt: number | null;
    done: boolean;
    tick: ReturnType<typeof setTimeout> | null;
    viewTimer: ReturnType<typeof setTimeout> | null;
    viewedAt: number;
    lastPush: Map<number, number>;
    presses: Map<number, number>;
    /** The game ended the link for a leaver or a fall; the decision waits a tick for hmp-duels' own events. */
    settling: ReturnType<typeof setTimeout> | null;
}

function createClashService<P extends HmpDuelPlayer>(dependencies: Dependencies<P>): HmpDuelClashes<P> & {
    push(player: P): boolean;
    reportKey(player: P, key: unknown): boolean;
    linkEnded(link: unknown, reason: string): void;
    expired(payload: unknown): Promise<void>;
    died(player: P): Promise<void>;
    disconnected(player: P): Promise<void>;
    stop(): Promise<void>;
} {
    const { activities, config } = dependencies;
    const now = dependencies.now || Date.now;
    const schedule = dependencies.setTimer || setTimeout;
    const unschedule = dependencies.clearTimer || clearTimeout;
    const available = config.enabled && dependencies.startLink !== null;
    const clashes = new Map<number, Clash>();
    // Keyed by character where there is one, so switching player slots does not reset it.
    const cooldowns = new Map<string, number>();
    const stuns = new Map<number, ReturnType<typeof setTimeout>>();
    // Challenger>target pairs resting after a declined or expired offer.
    const offerRests = new Map<string, number>();
    const step = 0.5 / config.pushesToWin;
    let state: "ready" | "off" | "stopped" = available ? "ready" : "off";
    let dispose: (() => Promise<unknown>) | null = null;

    const cooldownKey = (playerId: number) => {
        const character = dependencies.character?.(playerId);
        return character && Number.isSafeInteger(character.id) && character.id > 0 ? `c:${character.id}` : `p:${playerId}`;
    };
    // The character captured as the clash began: one who quits has already lost it to hmp-core when the clash ends.
    const sideKey = (side: Side) => side.characterId !== null ? `c:${side.characterId}` : `p:${side.playerId}`;
    const idOf = (player: P | number) => typeof player === "number" ? player : Number(player.id);
    const clashInvitations = (playerId: number, direction: "incoming" | "outgoing") => activities.invitations.list({ playerId, direction }).filter((invite) => invite.activityId === CLASH_ACTIVITY);

    function ensureReady(): void {
        if (state === "stopped") throw new Error("hmp-duels is stopped");
        if (!config.enabled) throw new Error("Wand clashes are turned off on this server");
        if (state === "off") throw new Error("Wand clashes need HogwartsMP 1.9 or newer");
    }

    function cooldownLeft(playerId: number): number {
        const until = cooldowns.get(cooldownKey(playerId)) || 0;
        const left = until - now();
        if (left <= 0) { cooldowns.delete(cooldownKey(playerId)); return 0; }
        return Math.ceil(left / 1000);
    }

    function distance(a: P, b: P): number | null {
        const left = dependencies.position(a), right = dependencies.position(b);
        if (!left || !right) return null;
        return Math.hypot(left.x - right.x, left.y - right.y, left.z - right.z);
    }

    /** Every check the server makes before two players may clash; the first failure, or null. */
    function refusal(challenger: P, target: P): string | null {
        if (Number(challenger.id) === Number(target.id)) return "You cannot clash with yourself";
        for (const player of [challenger, target]) {
            const self = player === challenger;
            if (player.connected === false || !dependencies.player(Number(player.id))) return `${player.nickname} is not connected`;
            if (dependencies.dead?.(player)) return self ? "You cannot clash while down" : `${player.nickname} is down`;
            if (clashes.has(Number(player.id)) || dependencies.linked?.(player)) return self ? "You are already in a wand clash" : `${player.nickname} is already in a wand clash`;
            const left = cooldownLeft(Number(player.id));
            if (left > 0) return self ? `Your wand needs ${left} s before another clash` : `${player.nickname} needs ${left} s before another clash`;
        }
        if (Number(challenger.virtualWorld || 0) !== Number(target.virtualWorld || 0)) return `${target.nickname} is in another world`;
        const areaOf = (player: P) => { try { return player.location?.()?.areaId ?? null; } catch (_) { return null; } };
        const here = areaOf(challenger), there = areaOf(target);
        if (here && there && here !== there) return `${target.nickname} is in another game area`;
        const gap = distance(challenger, target);
        if (gap === null) return `${target.nickname}'s position is unknown`;
        if (gap < MIN_DISTANCE) return `Step back from ${target.nickname}: wands need at least 1.5 m between them`;
        if (gap > config.maxDistance) return `${target.nickname} is too far away for a wand clash (at most ${Math.round(config.maxDistance / 100)} m)`;
        return null;
    }

    function viewFor(clash: Clash, viewerId: number, result?: ClashView["result"], detail?: string): ClashView {
        const viewerIsA = viewerId === clash.a.playerId;
        const self = viewerIsA ? clash.a : clash.b, other = viewerIsA ? clash.b : clash.a;
        let ratio = 0.5, connected = false;
        try { if (clash.link) { ratio = Number(clash.link.ratio); connected = clash.link.connected; } } catch (_) { /* the link is gone */ }
        if (!Number.isFinite(ratio)) ratio = 0.5;
        const value = Math.min(1, Math.max(0, viewerIsA ? ratio : 1 - ratio));
        const base = { left: self.characterName || self.nickname, right: other.characterName || other.nickname, value, connected: clash.connectedAt !== null || connected };
        return result ? { ...base, result, ...(detail ? { detail } : {}) } : { ...base, key: self.key ?? config.pushKey };
    }

    function show(clash: Clash): void {
        if (clash.viewTimer) { unschedule(clash.viewTimer); clash.viewTimer = null; }
        clash.viewedAt = now();
        for (const side of [clash.a, clash.b]) {
            const player = dependencies.player(side.playerId);
            if (player) dependencies.view?.(player, viewFor(clash, side.playerId));
        }
    }

    // Presses move the clash point many times a second; the strip follows at most every VIEW_MS.
    function showSoon(clash: Clash): void {
        if (clash.viewTimer || clash.done) return;
        const wait = VIEW_MS - (now() - clash.viewedAt);
        if (wait <= 0) { show(clash); return; }
        clash.viewTimer = schedule(() => { clash.viewTimer = null; if (!clash.done) show(clash); }, wait);
    }

    function stun(playerId: number): void {
        const seconds = config.stunSeconds;
        const player = dependencies.player(playerId);
        if (seconds <= 0 || !player || dependencies.dead?.(player)) return;
        const ms = Math.round(seconds * 1000);
        const pending = stuns.get(playerId); if (pending) unschedule(pending);
        // The server's hold pins them; their client also stops its own input until the stun ends.
        dependencies.hold(playerId, ms);
        // While it lasts, the hmp-pvp rule below refuses every player's hit on them.
        dependencies.emit(player, "hmp-duels:clash:stun", { seconds });
        stuns.set(playerId, schedule(() => unstun(playerId), ms));
    }

    function unstun(playerId: number): void {
        const pending = stuns.get(playerId); if (!pending) return;
        unschedule(pending); stuns.delete(playerId);
        dependencies.release(playerId);
        const player = dependencies.player(playerId);
        if (player) dependencies.emit(player, "hmp-duels:clash:stun", { seconds: 0 });
    }

    // A stunned player cannot defend themselves, so no other player may hit them until the stun ends; nor may they hit
    // anyone, a spell still in flight included, while nobody can hit back. Only PvP hits
    // are refused: the game's creatures, falls and the rest still apply, so a stun is no shelter from the world.
    const disposeGuard = !available || !dependencies.pvp ? null : dependencies.pvp.policy.register({
        id: "clash-stun", resource: "hmp-duels", priority: 1100,
        decide(hit: Readonly<HmpPvpHit>) { return stuns.has(hit.victimId) || stuns.has(hit.casterId) ? false : undefined; },
    });

    // The loser loses a share of their maximum health, never the last point of it. setHealth is absolute, so the
    // clash never sets more than the latest health it knows: a stale reading must not heal.
    function wound(playerId: number): number {
        const vitals = dependencies.vitals(playerId);
        if (!vitals || !(vitals.max > 0) || !(vitals.hp > 0) || config.loserHealthShare <= 0) return 0;
        if (Number(vitals.ageMs) > STALE_VITALS_MS) dependencies.warn?.(`Wand clash health for #${playerId} is ${Math.round(Number(vitals.ageMs))} ms old`);
        const computed = Math.max(1, Math.floor(vitals.hp - vitals.max * config.loserHealthShare));
        const fresh = dependencies.vitals(playerId);
        const latest = Math.min(vitals.hp, fresh && fresh.hp > 0 ? fresh.hp : vitals.hp);
        const next = Math.min(computed, latest);
        if (next >= latest || !dependencies.setHealth(playerId, next)) return 0;
        return Math.round(latest - next);
    }

    /** Ends a clash once: a winner (chosen here, from the link's ratio, or by a forfeit or departure) or a draw. */
    async function finish(clash: Clash, winnerId: number | null, reason: HmpDuelClashReason | "draw" | "timeout" | "cancelled", options: { endLink?: boolean; complete?: boolean } = {}): Promise<void> {
        if (clash.done) return;
        clash.done = true;
        if (clash.tick) unschedule(clash.tick);
        if (clash.viewTimer) unschedule(clash.viewTimer);
        if (clash.settling) unschedule(clash.settling);
        clash.tick = null; clash.viewTimer = null; clash.settling = null;
        for (const side of [clash.a, clash.b]) if (clashes.get(side.playerId) === clash) clashes.delete(side.playerId);
        const winner = winnerId === clash.a.playerId ? clash.a : winnerId === clash.b.playerId ? clash.b : null;
        const loser = winner ? (winner === clash.a ? clash.b : clash.a) : null;
        let linkActive = true;
        try { linkActive = clash.link?.active !== false; } catch (_) { linkActive = false; }
        if (clash.link && linkActive && options.endLink !== false) {
            try { dependencies.endLink(clash.link, winner ? dependencies.player(winner.playerId) : null); }
            catch (error) { dependencies.warn?.(`Could not end wand clash '${clash.sessionId}': ${error instanceof Error ? error.message : String(error)}`); }
        }
        // A clash whose beams met, or that has a winner, rests both characters; one called off before the beams met is no contest.
        if (clash.connectedAt !== null || winner) {
            for (const side of [clash.a, clash.b]) if (config.cooldownSeconds > 0) cooldowns.set(sideKey(side), now() + config.cooldownSeconds * 1000);
        }
        // A clash fought out or given up costs the loser health; a player who left or fell takes nothing more. Only
        // one pushed out with beams that met stuns both: a forfeit stuns nobody, so two friends cannot buy each
        // other a stun's protection from a fight by offering and forfeiting at once.
        const decided = winner && loser && (reason === "push" || reason === "forfeit");
        const healthLost = decided ? wound(loser.playerId) : 0;
        if (decided && reason === "push" && clash.connectedAt !== null) { stun(winner.playerId); stun(loser.playerId); }
        for (const side of [clash.a, clash.b]) {
            const player = dependencies.player(side.playerId); if (!player) continue;
            const opponent = side === clash.a ? clash.b : clash.a;
            const result = !winner ? "draw" : side === winner ? "won" : "lost";
            dependencies.emit(player, "hmp-duels:clash:end", { result, reason, opponentId: opponent.playerId, opponentName: opponent.nickname, healthLost: side === loser ? healthLost : 0 });
            const detail = result === "lost" && healthLost ? `${healthLost} health lost` : result === "draw" ? (reason === "timeout" ? "The beams never met" : reason === "draw" ? "Time ran out" : "Clash cancelled") : undefined;
            dependencies.view?.(player, viewFor(clash, side.playerId, result, detail));
        }
        if (options.complete !== false && activities.sessions.get(clash.sessionId)) {
            const context = { resource: "hmp-duels", reason };
            try {
                if (winner && loser) await activities.sessions.complete(clash.sessionId, { winnerId: winner.playerId, loserId: loser.playerId, reason }, context);
                else await activities.sessions.cancel(clash.sessionId, context);
            } catch (error) { dependencies.warn?.(`Could not close wand clash '${clash.sessionId}': ${error instanceof Error ? error.message : String(error)}`); }
        }
        if (winner && loser && dependencies.finished) {
            const event: HmpDuelClashEvent = {
                reference: clash.sessionId, winnerPlayerId: winner.playerId, loserPlayerId: loser.playerId,
                winnerCharacterId: winner.characterId, loserCharacterId: loser.characterId,
                reason: reason as HmpDuelClashReason, healthLost, presses: { winner: clash.presses.get(winner.playerId) || 0, loser: clash.presses.get(loser.playerId) || 0 },
                foughtMs: clash.connectedAt === null ? null : Math.max(0, now() - clash.connectedAt),
            };
            try { dependencies.finished(event); }
            catch (error) { dependencies.warn?.(`Could not report wand clash '${clash.sessionId}': ${error instanceof Error ? error.message : String(error)}`); }
        }
    }

    function tick(clash: Clash): void {
        clash.tick = null;
        if (clash.done) return;
        let active = false, connected = false;
        try { active = !!clash.link?.active; connected = !!clash.link?.connected; } catch (_) { /* the link is gone */ }
        const elapsed = now() - clash.startedAt;
        if (!active) { if (!clash.settling) void finish(clash, null, "cancelled", { endLink: false }); return; }
        // The strip swaps "reaching out" for the push key as soon as the beams meet.
        if (connected && clash.connectedAt === null) { clash.connectedAt = now(); show(clash); }
        if (clash.connectedAt === null && elapsed > config.connectTimeoutSeconds * 1000) { void finish(clash, null, "timeout"); return; }
        if (elapsed > config.maxSeconds * 1000) { void finish(clash, null, "draw"); return; }
        if (now() - clash.viewedAt >= REFRESH_MS) show(clash);
        clash.tick = schedule(() => tick(clash), TICK_MS);
    }

    async function begin(session: HmpActivitySession): Promise<void> {
        const [left, right] = session.participants;
        const a = left && dependencies.player(left.playerId), b = right && dependencies.player(right.playerId);
        if (!a || !b) throw new Error("A wand clash requires two connected players");
        // Everything is checked again: the world may have moved on while the invitation waited.
        const refused = refusal(a, b);
        if (refused) throw new Error(refused);
        // The challenger's own offer is a session too; any other activity of either one refuses the clash.
        for (const player of [a, b]) {
            if (activities.sessions.forPlayer(player).some((entry) => entry.id !== session.id)) throw new Error(`${player.nickname} is busy with another activity`);
        }
        const side = (player: P): Side => {
            const character = dependencies.character?.(Number(player.id));
            const valid = character && Number.isSafeInteger(character.id) && character.id > 0;
            return { playerId: Number(player.id), nickname: player.nickname, characterId: valid ? character.id : null, characterName: valid ? character.name || null : null, key: null, keyReports: 0 };
        };
        let link: ClashLink;
        try { link = dependencies.startLink!(a, b, config.maxDistance); }
        catch (error) {
            dependencies.warn?.(`Wand clash could not link #${a.id} and #${b.id}: ${error instanceof Error ? error.message : String(error)}`);
            throw new Error("Your wands could not lock: stand on foot, facing each other, 1.5 m or more apart");
        }
        const clash: Clash = {
            sessionId: session.id, a: side(a), b: side(b), link, startedAt: now(), connectedAt: null, done: false,
            tick: null, viewTimer: null, viewedAt: 0, lastPush: new Map(), presses: new Map(), settling: null,
        };
        clashes.set(clash.a.playerId, clash); clashes.set(clash.b.playerId, clash);
        for (const [self, other] of [[a, clash.b], [b, clash.a]] as const) {
            dependencies.emit(self, "hmp-duels:clash:start", { opponentId: other.playerId, opponentName: other.nickname, key: config.pushKey, minPushIntervalMs: config.minPushIntervalMs });
        }
        show(clash);
        clash.tick = schedule(() => tick(clash), TICK_MS);
    }

    function offerRestLeft(fromId: number, toId: number): number {
        const key = `${fromId}>${toId}`;
        const left = (offerRests.get(key) || 0) - now();
        if (left <= 0) { offerRests.delete(key); return 0; }
        return Math.ceil(left / 1000);
    }

    function restOffer(fromId: number, toId: number): void {
        if (fromId && toId) offerRests.set(`${fromId}>${toId}`, now() + OFFER_REST_MS);
    }

    async function challenge(challenger: P, target: P): Promise<HmpDuelChallenge> {
        ensureReady();
        const refused = refusal(challenger, target);
        if (refused) throw new Error(refused);
        const resting = offerRestLeft(Number(challenger.id), Number(target.id));
        if (resting > 0) throw new Error(`${target.nickname} turned down your last clash; wait ${resting} s before offering again`);
        if (dependencies.allowOffer && !dependencies.allowOffer(Number(challenger.id))) throw new Error("You are offering clashes too fast; wait a moment");
        if (activities.sessions.forPlayer(challenger).length) throw new Error("Leave your current activity before offering a clash");
        if (activities.sessions.forPlayer(target).length) throw new Error(`${target.nickname} is already in an activity`);
        let session: HmpActivitySession | null = null;
        try {
            session = await activities.sessions.create(challenger, CLASH_ACTIVITY, { title: `${challenger.nickname} vs ${target.nickname}`, visibility: "private" });
            const invitation = await activities.invitations.invite(session.id, target, { message: `${challenger.nickname} raises a wand for a clash.`, ttlSeconds: dependencies.invitationTtlSeconds }, { actor: challenger });
            return { sessionId: session.id, invitationId: invitation.id, challengerId: Number(challenger.id), targetId: Number(target.id), expiresAt: invitation.expiresAt };
        } catch (error) {
            if (session && activities.sessions.get(session.id)) await activities.sessions.cancel(session.id, { resource: "hmp-duels", reason: "clash setup failed" }).catch(() => undefined);
            throw error;
        }
    }

    /** The offer from that challenger, or the newest when none is named. */
    function pickInvitation(target: P, challenger?: P | number): HmpActivityInvitation | null {
        const invitations = clashInvitations(Number(target.id), "incoming");
        if (challenger !== undefined && challenger !== null) return invitations.find((entry) => entry.fromPlayerId === idOf(challenger)) || null;
        return invitations.reduce<HmpActivityInvitation | null>((newest, entry) => !newest || Date.parse(entry.createdAt) >= Date.parse(newest.createdAt) ? entry : newest, null);
    }

    async function answer(target: P, accept: boolean, reason = "declined", challenger?: P | number): Promise<boolean> {
        if (state === "stopped") return false;
        const invitation = pickInvitation(target, challenger);
        if (!invitation) return false;
        if (!accept) {
            await activities.invitations.decline(target, invitation.id, reason);
            restOffer(invitation.fromPlayerId, invitation.toPlayerId);
            if (activities.sessions.get(invitation.sessionId)) await activities.sessions.cancel(invitation.sessionId, { resource: "hmp-duels", reason });
            return true;
        }
        try {
            const joined = await activities.invitations.accept(target, invitation.id);
            const running = await activities.sessions.start(joined.id, { resource: "hmp-duels", reason: "clash accepted" });
            await begin(running); return true;
        } catch (error) {
            if (activities.sessions.get(invitation.sessionId)) await activities.sessions.cancel(invitation.sessionId, { resource: "hmp-duels", reason: "clash acceptance failed" }).catch(() => undefined);
            // The one who accepted hears it from the caller; the challenger, waiting, hears it here.
            const from = dependencies.player(invitation.fromPlayerId);
            if (from) dependencies.notify(from, `Your clash with ${target.nickname} could not start: ${error instanceof Error ? error.message : String(error)}`, "warning");
            throw error;
        }
    }

    async function cancel(challenger: P): Promise<boolean> {
        const invitations = clashInvitations(Number(challenger.id), "outgoing");
        if (invitations.length !== 1) return false;
        const invitation = invitations[0];
        await activities.invitations.cancel(invitation.id, { actor: challenger, reason: "clash withdrawn" });
        if (activities.sessions.get(invitation.sessionId)) await activities.sessions.cancel(invitation.sessionId, { actor: challenger, reason: "clash withdrawn" });
        return true;
    }

    async function forfeit(player: P): Promise<boolean> {
        const clash = clashes.get(Number(player.id)); if (!clash || clash.done) return false;
        await finish(clash, clash.a.playerId === Number(player.id) ? clash.b.playerId : clash.a.playerId, "forfeit"); return true;
    }

    /**
     * One press from a player's client. Only the press is taken from the client: the server rate-limits it, moves the
     * link's clash point and reads the winner off the ratio. Nothing a client sends can name a winner.
     */
    function push(player: P): boolean {
        const id = Number(player.id);
        const clash = clashes.get(id);
        if (!clash || clash.done || !clash.link) return false;
        const at = now();
        if (at - (clash.lastPush.get(id) ?? -Infinity) < config.minPushIntervalMs) return false;
        let connected = false;
        try { connected = clash.link.connected && clash.link.active; } catch (_) { /* the link is gone */ }
        if (!connected) return false;
        const member = dependencies.player(id); if (!member) return false;
        clash.lastPush.set(id, at);
        if (clash.connectedAt === null) clash.connectedAt = at;
        const ratio = dependencies.pushLink(clash.link, member, step);
        if (ratio === null || !Number.isFinite(ratio)) return false;
        clash.presses.set(id, (clash.presses.get(id) || 0) + 1);
        if (ratio >= 1 - RATIO_EPSILON) void finish(clash, clash.a.playerId, "push");
        else if (ratio <= RATIO_EPSILON) void finish(clash, clash.b.playerId, "push");
        else showSoon(clash);
        return true;
    }

    /**
     * The key a player's client pushes with, once the player rebound it on the game's Controls page, or "" when they
     * left the row on no key the client can name. It changes only what that player's own strip shows; a press counts the
     * same whichever key sent it.
     */
    function reportKey(player: P, raw: unknown): boolean {
        const id = Number(player.id);
        const clash = clashes.get(id);
        if (!clash || clash.done || typeof raw !== "string") return false;
        const key = raw.trim().toLowerCase();
        if (key && !KEY_NAME.test(key)) return false;
        const side = clash.a.playerId === id ? clash.a : clash.b;
        if ((side.key ?? config.pushKey) === key || side.keyReports >= MAX_KEY_REPORTS) return false;
        side.keyReports++;
        side.key = key;
        showSoon(clash);
        return true;
    }

    /**
     * The game ended a link before this service did. For a leaver or a fall the decision waits one tick: the host may
     * raise wandLinkEnded before playerDisconnect or playerDied, and those name who left or fell. Only a clash still
     * undecided then, with nobody visibly gone, is called off.
     */
    function linkEnded(link: unknown, reason: string): void {
        const id = (value: unknown) => (value as { id?: unknown } | null)?.id;
        const clash = [...new Set(clashes.values())].find((entry) => entry.link === link || (id(entry.link) !== undefined && id(entry.link) === id(link)));
        if (!clash || clash.done || clash.settling) return;
        const settle = () => {
            clash.settling = null;
            if (clash.done) return;
            const gone = [clash.a, clash.b].find((side) => {
                const player = dependencies.player(side.playerId);
                return reason === "playerLeft" ? !player || player.connected === false : reason === "playerDied" ? !!player && !!dependencies.dead?.(player) : false;
            });
            const winner = gone ? (gone === clash.a ? clash.b : clash.a).playerId : null;
            void finish(clash, winner, winner === null ? "cancelled" : reason === "playerLeft" ? "disconnect" : "died", { endLink: false });
        };
        if (reason === "playerLeft" || reason === "playerDied") clash.settling = schedule(settle, 0);
        else settle();
    }

    async function expired(payload: unknown): Promise<void> {
        if (!payload || typeof payload !== "object" || !("invitation" in payload)) return;
        const invitation = (payload as { invitation?: HmpActivityInvitation }).invitation;
        if (!invitation || invitation.activityId !== CLASH_ACTIVITY) return;
        restOffer(Number(invitation.fromPlayerId), Number(invitation.toPlayerId));
        if (activities.sessions.get(invitation.sessionId)) await activities.sessions.cancel(invitation.sessionId, { resource: "hmp-duels", reason: "clash expired" });
    }

    async function died(player: P): Promise<void> {
        unstun(Number(player.id));
        const clash = clashes.get(Number(player.id)); if (!clash) return;
        await finish(clash, clash.a.playerId === Number(player.id) ? clash.b.playerId : clash.a.playerId, "died");
    }

    async function disconnected(player: P): Promise<void> {
        const id = Number(player.id);
        const pending = stuns.get(id); if (pending) unschedule(pending);
        stuns.delete(id);
        const clash = clashes.get(id); if (!clash) return;
        await finish(clash, clash.a.playerId === id ? clash.b.playerId : clash.a.playerId, "disconnect");
    }

    async function stop(): Promise<void> {
        if (state === "stopped") return;
        state = "stopped";
        for (const clash of [...new Set(clashes.values())]) await finish(clash, null, "cancelled", { complete: false });
        for (const id of [...stuns.keys()]) unstun(id);
        disposeGuard?.();
        if (dispose) await dispose();
        clashes.clear(); cooldowns.clear(); offerRests.clear();
    }

    if (config.enabled) {
        dispose = activities.definitions.register({
            id: CLASH_ACTIVITY, resource: "hmp-duels", label: "Wand clash",
            description: "A consensual wand-link contest: the stronger push wins, nobody dies.", minimumPlayers: 2, maximumPlayers: 2,
            requireReady: false, requiresCharacter: true, exclusive: true, disconnectPolicy: "remove",
            defaultVisibility: "private", scope: "areaAndVirtualWorld", lobbyTtlSeconds: Math.max(30, dependencies.invitationTtlSeconds + 10),
            // Ended from outside (an admin, hmp-activities stopping): the link is let go and nobody wins. One of the two
            // who cancels it through hmp-activities gives it up.
            onCancelled: ({ session, player }) => {
                const clash = [...new Set(clashes.values())].find((entry) => entry.sessionId === session.id);
                if (!clash || clash.done) return;
                const winner = Number(player?.id) === clash.a.playerId ? clash.b : Number(player?.id) === clash.b.playerId ? clash.a : null;
                void finish(clash, winner?.playerId ?? null, winner ? "forfeit" : "cancelled", { complete: false });
            },
        }) as () => Promise<unknown>;
    }

    return Object.freeze({
        challenge,
        accept: (player: P, challenger?: P | number) => answer(player, true, "accepted", challenger),
        decline: (player: P, reason?: string, challenger?: P | number) => answer(player, false, reason, challenger),
        cancel, forfeit,
        status: () => ({
            state, pending: activities.invitations.list().filter((entry) => entry.activityId === CLASH_ACTIVITY).length,
            live: new Set(clashes.values()).size, stunned: stuns.size,
        }),
        cooldown: (player: P) => cooldownLeft(Number(player.id)),
        push, reportKey, linkEnded, expired, died, disconnected, stop,
    });
}

type Dependencies<P extends HmpDuelPlayer> = ClashDependencies<P>;

export = { createClashService, clashConfig, DEFAULT_CLASH, CLASH_ACTIVITY };
