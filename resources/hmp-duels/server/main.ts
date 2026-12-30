import serviceModule = require("./service");
import clashModule = require("./clash");
import rankingModule = require("./ranking");
import ratingModule = require("./rating");
import repositoryModule = require("./repository");
import schemaModule = require("./schema");
import type { HmpMySQL } from "../../hmp-mysql/types";
import type { HmpActivities, HmpActivityInvitation } from "../../hmp-activities/types";
import type { HmpCore } from "../../hmp-core/types";
import type { HmpLibServer } from "../../hmp-lib/types";
import type { HmpPvp } from "../../hmp-pvp/types";
import type { HmpSpellsServer } from "../../hmp-spells/types";
import type { HmpUiServer } from "../../hmp-ui/types";
import type { HmpDuelClashEvent, HmpDuelMatchRecord, HmpDuelPlayer, HmpDuelRatedEvent, HmpDuelStanding } from "../types";
import type { MatchDraft, RecordedDuel } from "./internal";

const { createDuelService } = serviceModule;
const { createClashService, clashConfig } = clashModule;
const { createRanking } = rankingModule;
const { rankingConfig } = ratingModule;
const { createRepository } = repositoryModule;
const { migrations } = schemaModule;
const Hmp = Imports.get<HmpLibServer<HmpDuelPlayer>>("hmp-lib");
const core = Imports.get<HmpCore<HmpDuelPlayer>>("hmp-core");
const activities = Imports.get<HmpActivities<HmpDuelPlayer>>("hmp-activities");
const pvp = Imports.get<HmpPvp>("hmp-pvp");
const ui = Imports.get<HmpUiServer<HmpDuelPlayer>>("hmp-ui");
const logger = Hmp.logger.create("hmp-duels");
const loaded = Hmp.config.load<{ command: string; enableCommands: boolean; countdownSeconds: number; invitationTtlSeconds: number; koHp: number; cosmeticGear: boolean; dodge: boolean; resetCooldowns: boolean; ranking?: unknown } & Record<string, unknown>>(process.env.HMP_DUELS_CONFIG || "data/hmp-duels.json", { defaults: { command: "duel", enableCommands: true, countdownSeconds: 3, invitationTtlSeconds: 30, koHp: 1, cosmeticGear: false, dodge: true, resetCooldowns: true } });
const command = String(loaded.command || "duel").trim().toLowerCase();
const countdownSeconds = Math.max(1, Math.min(10, Math.floor(Number(loaded.countdownSeconds) || 3)));
const invitationTtlSeconds = Math.max(10, Math.min(300, Math.floor(Number(loaded.invitationTtlSeconds) || 30)));
const koHp = Math.max(1, Math.min(100, Number(loaded.koHp) || 1));
const rankingSettings = rankingConfig(loaded.ranking);
const clashSettings = clashConfig(loaded.clash, String(loaded.command || "duel"));
// An off ranking needs no database at all; hmp-mysql is imported only when there is something to store.
const ranking = createRanking({ repository: rankingSettings.enabled ? createRepository(Imports.get<HmpMySQL>("hmp-mysql")) : null, migrations, config: rankingSettings });
const rankingQueries = Hmp.rateLimit.create<number>({ limit: 5, windowMs: 5000 });
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);
const signed = (value: number): string => value >= 0 ? `+${value}` : String(value);

// hmp-spells is optional here, and may start after hmp-duels: it is looked up as a fight starts.
function spellsOf(): HmpSpellsServer<HmpDuelPlayer> | null {
    try { return Imports.get<HmpSpellsServer<HmpDuelPlayer>>("hmp-spells"); } catch { return null; }
}

function characterOf(id: number): { id: number; name: string; accountId?: number } | null {
    try {
        const character = core.characters?.active(id);
        if (!character) return null;
        const accountId = Number(character.accountId);
        return { id: character.id, name: character.name, accountId: Number.isSafeInteger(accountId) && accountId > 0 ? accountId : undefined };
    } catch (_) { return null; }
}

function announceRating(recorded: RecordedDuel, draft: MatchDraft): void {
    const { match } = recorded;
    // Player ids get reused: only a player still in the character that fought may still be named.
    const winnerHeld = characterOf(draft.winner.playerId)?.id === match.winnerCharacterId;
    const loserHeld = characterOf(draft.loser.playerId)?.id === match.loserCharacterId;
    const payload: HmpDuelRatedEvent = {
        match,
        winnerPlayerId: winnerHeld ? draft.winner.playerId : null,
        loserPlayerId: loserHeld ? draft.loser.playerId : null,
        unrated: recorded.unrated,
    };
    void Promise.resolve(Events.emit("hmp:duels:rated", payload)).catch((error: unknown) => logger.warn(`A duel rating listener failed: ${messageOf(error)}`));
    for (const [side, held, change] of [[draft.winner, winnerHeld, match.winner], [draft.loser, loserHeld, match.loser]] as const) {
        if (!held) continue;
        const player = PlayerManager.getById(side.playerId);
        if (!player) continue;
        const note = change
            ? `Duel rating ${change.after} (${signed(change.delta)})`
            : recorded.unrated === "repeat" ? "Unrated: you have dueled this opponent often lately"
                : recorded.unrated === "daily" ? "Unrated: daily duel limit reached with this opponent"
                    : recorded.unrated === "early" ? "Unrated: the fight had not begun" : "Unrated duel";
        player.emit("hmp-duels:rated", JSON.stringify({ rated: match.rated, rating: change?.after ?? null, delta: change?.delta ?? 0, note }));
    }
}

// Three challenges or clash offers per player in 30 s each: enough to retry, too few to flood anyone with prompts.
const duelOffers = Hmp.rateLimit.create<number>({ limit: 3, windowMs: 30_000 });
const clashOffers = Hmp.rateLimit.create<number>({ limit: 3, windowMs: 30_000 });
const duels = createDuelService({
    activities, pvp, countdownSeconds, invitationTtlSeconds, koHp,
    allowOffer: (id) => duelOffers.allow(id),
    player: (id) => PlayerManager.getById(id),
    pair: (a, b, options) => Pvp.setPair(a, b, options),
    setRecovery: (id, on) => { try { PlayerManager.getById(id)?.setHealthRecovery?.(on); } catch (_) { /* left mid-duel */ } },
    // An older host's rules have no kneelSeconds, and its kneel always ends by itself.
    kneelHeld: () => Pvp.getRules().kneelSeconds === 0,
    endKneel: (id) => { try { PlayerManager.getById(id)?.endKneel?.(); } catch (_) { /* left while kneeling */ } },
    cosmeticGear: loaded.cosmeticGear === true,
    // An older host has no gear rules, and worn gear counts as it always has.
    gearRules: (id) => {
        const player = PlayerManager.getById(id);
        if (typeof player?.setGearStatMultiplier !== "function" || typeof player.setGearTraits !== "function") return null;
        return { multiplier: Number(player.gearStatMultiplier ?? 1), traits: player.gearTraits !== false };
    },
    setGearRules: (id, rules) => {
        const player = PlayerManager.getById(id);
        try { player?.setGearStatMultiplier?.(rules.multiplier); player?.setGearTraits?.(rules.traits); }
        catch (_) { /* left mid-duel */ }
    },
    // The game's cooldowns are the client's (player.setSpellCooldown, ArcaneMP 1.18); hmp-spells knows which spells
    // a duelist can have cooling down. Without it, or on an older host, cooldowns run on as before.
    resetCooldowns: loaded.resetCooldowns === false ? undefined : (id) => {
        const player = PlayerManager.getById(id);
        const spells = spellsOf();
        if (!player || typeof player.setSpellCooldown !== "function" || typeof spells?.clearCooldowns !== "function") return;
        spells.clearCooldowns(player, { resource: "hmp-duels" }).catch((error) => logger.warn(`Could not reset spell cooldowns for #${id}: ${messageOf(error)}`));
    },
    // Each duelist's client holds its own dodge, through LocalPlayer.setDodgeEnabled.
    dodge: loaded.dodge !== false,
    emit: (player, event, payload) => player.emit(event, JSON.stringify(payload)),
    notify: (player, message, tone = "inform") => { ui.notify(player, { title: "Wizard's duel", description: message, tone }); },
    warn: (message) => logger.warn(message),
    // A duel without both characters is fought as before and left unrated.
    character: (id) => characterOf(id),
    finished: (draft) => {
        ranking.record(draft).then((recorded) => { if (recorded) announceRating(recorded, draft); })
            .catch((error) => logger.warn(`Could not rate duel '${draft.reference}': ${messageOf(error)}`));
    },
});

// The game's wand link arrived in HogwartsMP 1.9; without it the clash mode stays off and duels carry on.
const hostLink = typeof WandLink !== "undefined" && typeof WandLink?.start === "function" ? WandLink : null;
if (clashSettings.enabled && !hostLink) logger.warn("Wand clashes need HogwartsMP 1.9 or newer for WandLink; the clash mode is off");
const CLASH_HOLD = "hmp-duels:clash";
const host = (player: HmpDuelPlayer) => player as unknown as HogwartsMpPlayer;
const clashes = createClashService<HmpDuelPlayer>({
    activities, config: clashSettings, invitationTtlSeconds,
    player: (id) => PlayerManager.getById(id),
    startLink: hostLink ? (a, b, maxDistance) => hostLink.start(host(a), host(b), { maxDistance }) : null,
    pushLink: (link, member, amount) => (link as HogwartsMpWandLink).push(host(member), amount),
    endLink: (link, winner) => { (link as HogwartsMpWandLink).end(winner ? host(winner) : null); },
    linked: (player) => { try { return !!hostLink?.of(host(player)); } catch (_) { return false; } },
    position: (player) => player.position ? { x: Number(player.position.x), y: Number(player.position.y), z: Number(player.position.z) } : null,
    dead: (player) => { try { return host(player).isDead?.() === true; } catch (_) { return false; } },
    vitals: (id) => { try { return Pvp.getVitals(id); } catch (_) { return null; } },
    setHealth: (id, hp) => {
        const player = PlayerManager.getById(id);
        if (typeof player?.setHealth !== "function") return false;
        try { player.setHealth(hp); return true; } catch (_) { return false; }
    },
    // The stun: a server-owned hold where they stand, which also ends by itself after `ms`.
    hold: (id, ms) => {
        const player = PlayerManager.getById(id);
        if (typeof player?.hold !== "function" || !player.position) return false;
        try { return player.hold({ owner: CLASH_HOLD, x: player.position.x, y: player.position.y, z: player.position.z, radius: 25, radiusZ: 100, mode: "clamp", ttlMs: ms }); }
        catch (_) { return false; }
    },
    release: (id) => { try { PlayerManager.getById(id)?.release?.(CLASH_HOLD); } catch (_) { /* left while stunned */ } },
    // The stun's guard is an hmp-pvp rule: no player may hit a stunned one.
    pvp,
    allowOffer: (id) => clashOffers.allow(id),
    character: (id) => characterOf(id),
    emit: (player, event, payload) => player.emit(event, JSON.stringify(payload)),
    notify: (player, message, tone = "inform") => { ui.notify(player, { title: "Wand clash", description: message, tone }); },
    // hmp-ui's contest strip: the viewer on the left, the clash point as the bar, then the push key or the result.
    view: (player, view) => {
        try {
            ui.contest(player, !view ? null : {
                title: "Wand clash", left: view.left, right: view.right, value: view.value, result: view.result, detail: view.detail,
                ...(view.result ? {} : !view.connected ? { hint: "The beams are reaching out" }
                    : view.key ? { key: view.key, hint: "Press to push" } : { hint: "No push key: bind one under Controls" }),
            });
        } catch (error) { logger.warn(`Could not show the clash strip: ${messageOf(error)}`); }
    },
    finished: (event: HmpDuelClashEvent) => { void Promise.resolve(Events.emit("hmp:duels:clashed", event)).catch((error: unknown) => logger.warn(`A clash listener failed: ${messageOf(error)}`)); },
    warn: (message) => logger.warn(message),
});

for (const name of ["challenge", "accept", "decline", "cancel", "forfeit", "status"] as const) Exports.register(name, duels[name]);
Exports.register("clash", Object.freeze({
    challenge: clashes.challenge, accept: clashes.accept, decline: clashes.decline, cancel: clashes.cancel, forfeit: clashes.forfeit, cooldown: clashes.cooldown, status: clashes.status,
}));
Exports.register("ranking", Object.freeze({
    standing: ranking.standing, leaderboard: ranking.leaderboard, history: ranking.history, status: ranking.status, config: ranking.config,
}));

function describeStanding(standing: HmpDuelStanding | null, fallbackName: string): string {
    if (!standing || !standing.matches) return `${fallbackName} has no rated duels yet`;
    const streak = standing.streak > 1 ? `, ${standing.streak} wins in a row` : standing.streak < -1 ? `, ${-standing.streak} losses in a row` : "";
    const rank = standing.rank ? `#${standing.rank}` : "unranked";
    return `${standing.name}: ${rank}, rating ${standing.rating}, ${standing.wins}W ${standing.losses}L${streak} (best streak ${standing.bestStreak})`;
}

function describeMatch(match: HmpDuelMatchRecord, characterId: number): string {
    const won = match.winnerCharacterId === characterId;
    const opponent = (won ? match.loserName : match.winnerName) || "a deleted character";
    const change = won ? match.winner : match.loser;
    return `${won ? "W" : "L"} vs ${opponent} (${match.reason})${change ? ` ${signed(change.delta)} → ${change.after}` : " unrated"}`;
}

async function rankCommand(player: HmpDuelPlayer, action: string, args: string[], reply: (message: string) => void): Promise<void> {
    if (action === "top") {
        const board = await ranking.leaderboard();
        if (!board.length) { reply("nobody has a rated duel yet"); return; }
        reply(`top ${board.length} duelists:`);
        for (const entry of board) reply(`#${entry.rank} ${entry.name} ${entry.rating} (${entry.wins}W ${entry.losses}L)`);
        return;
    }
    const target = args.length > 1 ? Hmp.player.find(args.slice(1).join(" "), player) : player;
    if (!target) { reply(`Usage: /${command} ${action} [#playerId|nickname]`); return; }
    const character = core.characters.active(target);
    if (!character) { reply(`${target.nickname} has no character loaded`); return; }
    if (action === "rank") { reply(describeStanding(await ranking.standing(character.id), character.name)); return; }
    const matches = await ranking.history(character.id, 5);
    if (!matches.length) { reply(`${character.name} has no recorded duels`); return; }
    reply(`${character.name}'s last ${matches.length} duels:`);
    for (const match of matches) reply(describeMatch(match, character.id));
}

async function promptChallenge(target: HmpDuelPlayer, challenger: HmpDuelPlayer): Promise<void> {
    const answer = await ui.alert(target, {
        title: "Wizard's duel",
        content: `${challenger.nickname} challenges you to a non-lethal duel. The loser kneels; nobody dies.`,
        confirmLabel: "Accept", cancelLabel: "Decline", cancel: true, timeoutMs: invitationTtlSeconds * 1000,
    });
    if (answer === null) return;
    if (answer === "confirm") {
        if (await duels.accept(target, challenger)) ui.notify(target, { title: "Wizard's duel", description: "Challenge accepted.", tone: "success" });
    } else await duels.decline(target, "challenge declined", challenger);
}

if (loaded.enableCommands !== false) Events.on("chatCommand", (player: HmpDuelPlayer, _message: unknown, rawCommand: unknown, rawArgs: unknown) => {
    if (String(rawCommand || "").toLowerCase() !== command) return;
    const args = Array.isArray(rawArgs) ? rawArgs.map(String) : [];
    const reply = (message: string) => { try { player.sendChat?.(`[duels] ${message}`); } catch (_) { /* left */ } };
    void (async () => {
        const action = String(args[0] || "").toLowerCase();
        if (action === "accept") { ui.close(player, "challenge answered"); reply(await duels.accept(player) ? "challenge accepted" : "no pending challenge"); return; }
        if (action === "decline") { ui.close(player, "challenge answered"); reply(await duels.decline(player) ? "challenge declined" : "no pending challenge"); return; }
        if (action === "cancel") { reply(await duels.cancel(player) ? "challenge withdrawn" : "no outgoing challenge"); return; }
        if (action === "forfeit") { reply(await duels.forfeit(player) ? "duel forfeited" : "you are not in a duel"); return; }
        if (action === "status") { const status = duels.status(); reply(`${status.pending} pending, ${status.countdowns} countdown, ${status.live} live`); return; }
        if (action === "rank" || action === "top" || action === "history") {
            if (!rankingQueries.allow(player.id)) { reply("Please slow down."); return; }
            await rankCommand(player, action, args, reply); return;
        }
        const target = action ? Hmp.player.find(args.join(" "), player) : null;
        if (!target || target.id === player.id) { reply(`Usage: /${command} <#playerId|nickname> | accept | decline | cancel | forfeit | status | rank [player] | top | history [player]`); return; }
        const challenge = await duels.challenge(player, target);
        reply(`challenge sent to ${target.nickname}; expires ${new Date(challenge.expiresAt).toLocaleTimeString()}`);
        void promptChallenge(target, player).catch((error) => logger.warn(`Challenge prompt failed: ${error instanceof Error ? error.message : String(error)}`));
    })().catch((error) => reply(error instanceof Error ? error.message : String(error)));
});

async function promptClash(target: HmpDuelPlayer, challenger: HmpDuelPlayer): Promise<void> {
    const answer = await ui.alert(target, {
        title: "Wand clash",
        content: `${challenger.nickname} raises a wand for a clash. Your beams lock and the harder push wins; the loser loses some health, nobody dies.`,
        confirmLabel: "Accept", cancelLabel: "Decline", cancel: true, timeoutMs: invitationTtlSeconds * 1000,
    });
    // A prompt closed without an answer (a typed /clash accept, or its time running out) decides nothing: the
    // invitation still stands until it is answered or expires on its own.
    if (answer === null) return;
    try {
        if (answer === "confirm") await clashes.accept(target, challenger);
        else await clashes.decline(target, "clash declined", challenger);
    } catch (error) {
        ui.notify(target, { title: "Wand clash", description: `The clash could not start: ${messageOf(error)}`, tone: "warning" });
    }
}

if (loaded.enableCommands !== false && clashSettings.enabled) Events.on("chatCommand", (player: HmpDuelPlayer, _message: unknown, rawCommand: unknown, rawArgs: unknown) => {
    if (String(rawCommand || "").toLowerCase() !== clashSettings.command) return;
    const args = Array.isArray(rawArgs) ? rawArgs.map(String) : [];
    const reply = (message: string) => { try { player.sendChat?.(`[clash] ${message}`); } catch (_) { /* left */ } };
    void (async () => {
        const action = String(args[0] || "").toLowerCase();
        if (action === "accept" || action === "decline") {
            // `/clash accept <player>` answers that challenger; without one, the newest offer.
            const from = args.length > 1 ? Hmp.player.find(args.slice(1).join(" "), player) : null;
            if (args.length > 1 && !from) { reply(`Usage: /${clashSettings.command} ${action} [#playerId|nickname]`); return; }
            ui.close(player, "clash answered");
            const answered = action === "accept" ? await clashes.accept(player, from ?? undefined) : await clashes.decline(player, "clash declined", from ?? undefined);
            reply(answered ? `clash ${action}d` : from ? `no pending clash from ${from.nickname}` : "no pending clash"); return;
        }
        if (action === "cancel") { reply(await clashes.cancel(player) ? "clash withdrawn" : "no outgoing clash"); return; }
        if (action === "forfeit") { reply(await clashes.forfeit(player) ? "clash forfeited" : "you are not in a wand clash"); return; }
        if (action === "status") { const status = clashes.status(); reply(`${status.state}: ${status.pending} pending, ${status.live} live`); return; }
        const target = action ? Hmp.player.find(args.join(" "), player) : null;
        if (!target || target.id === player.id) { reply(`Usage: /${clashSettings.command} <#playerId|nickname> | accept [player] | decline [player] | cancel | forfeit | status`); return; }
        const challenge = await clashes.challenge(player, target);
        reply(`clash offered to ${target.nickname}; expires ${new Date(challenge.expiresAt).toLocaleTimeString()}`);
        void promptClash(target, player).catch((error) => logger.warn(`Clash prompt failed: ${messageOf(error)}`));
    })().catch((error) => reply(error instanceof Error ? error.message : String(error)));
});

// A press is all a client may say; the server rate-limits it and reads the winner off the link.
Events.onClient("hmp-duels:clash:push", (player: HmpDuelPlayer) => { clashes.push(player); });
// After a rebind on the game's Controls page the client names its key, or says it has none, for its own strip only.
Events.onClient("hmp-duels:clash:key", (player: HmpDuelPlayer, raw: unknown) => {
    let payload: unknown = raw;
    if (typeof raw === "string") { try { payload = JSON.parse(raw) as unknown; } catch (_) { payload = null; } }
    const value = payload && typeof payload === "object" ? payload as { bound?: unknown; key?: unknown } : {};
    clashes.reportKey(player, value.bound === false ? "" : value.key);
});
// A client with the game's Controls page (ArcaneMP 1.18) offers the push key there, with pushKey as its default, only
// while clashes are on.
const configRequests = Hmp.rateLimit.create<number>({ limit: 3, windowMs: 10_000 });
Events.onClient("hmp-duels:ready", (player: HmpDuelPlayer) => {
    if (!configRequests.allow(Number(player.id))) return;
    try { player.emit("hmp-duels:clash:config", JSON.stringify({ key: clashSettings.enabled && hostLink ? clashSettings.pushKey : "" })); }
    catch (_) { /* left */ }
});
Events.on("wandLinkEnded", (link: unknown, _winner: unknown, reason: unknown) => { clashes.linkEnded(link, String(reason || "")); });
Events.on("hmp:activities:invitation:expired", (payload: unknown) => { void duels.expired(payload); void clashes.expired(payload); });
// An invited player is not a participant yet. Activities removes the invitation on disconnect
// but leaves the challenger alone in an exclusive lobby with nothing left to withdraw.
Events.on("hmp:activities:invitation:cancelled", async ({ invitation, reason }: { invitation: HmpActivityInvitation; reason: string }) => {
    if (reason !== "player disconnected" || (invitation.activityId !== "duel:standard" && invitation.activityId !== clashModule.CLASH_ACTIVITY)) return;
    const { sessionId } = invitation;
    try {
        const session = activities.sessions.get(sessionId);
        if (session?.state !== "forming" || session.participants.length !== 1 || activities.invitations.list({ sessionId }).length) return;
        await activities.sessions.cancel(sessionId, { resource: "hmp-duels", reason });
    } catch (error) {
        // The challenger's own disconnect may have closed the lobby first.
        if ((error as { code?: string })?.code !== "HMP_ACTIVITY_SESSION_NOT_FOUND") logger.warn(`Could not close challenge '${sessionId}': ${messageOf(error)}`);
    }
});
Events.on("pvpDefeat", (victim: HmpDuelPlayer, killer: HmpDuelPlayer) => { void duels.defeated(victim, killer); });
Events.on("playerDied", (player: HmpDuelPlayer) => { void duels.died(player); void clashes.died(player); });
Events.on("playerDisconnect", (player: HmpDuelPlayer) => { void duels.disconnected(player); void clashes.disconnected(player); });
Events.on("resourceStop", (name?: string) => { if (!name || name === "hmp-duels") { void duels.stop(); void clashes.stop(); } });
Events.on("resourceStart", (name?: string) => {
    if (name && name !== "hmp-duels") return;
    ranking.start().then(() => { if (ranking.status().state === "ready") logger.info("Duel ranking ready"); })
        .catch((error) => logger.error(`Duel ranking unavailable: ${messageOf(error)}`));
});
logger.info("Consensual non-lethal duel service ready");
