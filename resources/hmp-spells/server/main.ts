import configModule = require("./config");
import loadoutSavesModule = require("./loadout-saves");
import serviceModule = require("./service");
import targetsModule = require("./targets");
import type { HmpCore, HmpCoreCharacter } from "../../hmp-core/types";
import type { HmpLibServer } from "../../hmp-lib/types";
import type { HmpSpellCastRefusal, HmpSpellCastRefusedReport, HmpSpellCastReport, HmpSpellIncantationReport, HmpSpellLoadoutAssignments, HmpSpellPlayer } from "../types";
import type { TargetEntity, TargetLookup, TargetPlayer } from "./internal";

const { loadConfig } = configModule;
const { createLoadoutSaves } = loadoutSavesModule;
const { createSpellService, ASSIGNMENTS_METADATA_KEY, METADATA_KEY } = serviceModule;
const { checkCastTarget } = targetsModule;
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);
const Hmp = Imports.get<HmpLibServer<HmpSpellPlayer>>("hmp-lib");
const core = Imports.get<HmpCore<HmpSpellPlayer>>("hmp-core");
const logger = Hmp.logger.create("hmp-spells");
function emitEvent(name: string, ...args: unknown[]): void {
    // Async, so a payload naming a player who has just left fails here too, not in the caller.
    (async () => Events.emit(name, ...args))().catch((error: unknown) => { logger.warn(`A ${name} listener failed: ${messageOf(error)}`); });
}
const config = loadConfig(Hmp);
// The server's Spells global arrived with Spells.define; an older host has no defined spells at all.
const definitions = typeof Spells !== "undefined" && Spells !== null
    && (["define", "remove", "get", "list"] as const).every((name) => typeof Spells[name] === "function")
    ? Spells
    : null;
// Who kneels near death, for putOutLumos: no Nox for a lock while kneeling. Kept before any lock reads it.
const downed = new Set<number>();
if (config.castingLock.putOutLumos) {
    Events.on("playerDowned", (player: HmpSpellPlayer) => { downed.add(Number(player.id)); });
    for (const name of ["playerDownedEnded", "playerDownedEnd"]) Events.on(name, (player: HmpSpellPlayer) => { downed.delete(Number(player.id)); });
}
// player.setSpellCooldown came with the 1.18 definition fields; the class has it before anyone connects, if exposed.
function newerDefinitionFields(): boolean {
    const playerClass = (globalThis as { Player?: { prototype?: { setSpellCooldown?: unknown } } }).Player;
    if (typeof playerClass?.prototype?.setSpellCooldown === "function") return true;
    return PlayerManager.getAll().some((player) => typeof player.setSpellCooldown === "function");
}
const spells = createSpellService<HmpSpellPlayer>({
    core, config, definitions, players: () => PlayerManager.getAll(), emit: (name, ...args) => emitEvent(name, ...args),
    warn: (message) => logger.warn(message), newerDefinitionFields, downed: (player) => downed.has(Number(player.id)),
    flushClientLoadouts: (playerId) => loadoutSaves.flush(playerId),
});

// The host checks the base, stats, parts and texts; one it refuses leaves the others defined.
if (definitions) for (const definition of config.definitions) {
    try { spells.definitions.register(definition); }
    catch (error) { logger.warn(`Could not define spell '${definition.id}': ${messageOf(error)}`); }
}
else if (config.definitions.length) logger.warn(`${config.definitions.length} configured spell definition(s) need a HogwartsMP host with Spells.define; this host skips them`);

Exports.register("catalog", spells.catalog);
Exports.register("policy", spells.policy);
Exports.register("rules", spells.rules);
Exports.register("providers", spells.providers);
Exports.register("definitions", spells.definitions);
Exports.register("grants", spells.grants);
Exports.register("lessons", spells.lessons);
Exports.register("loadouts", spells.loadouts);
Exports.register("casting", spells.casting);
Exports.register("cooldown", spells.cooldown);
Exports.register("clearCooldowns", spells.clearCooldowns);
Exports.register("castRecord", spells.castRecord);
Exports.register("status", spells.status);

function playerFromCharacterPayload(payload: unknown): HmpSpellPlayer | null {
    if (!payload || typeof payload !== "object" || !("session" in payload)) return null;
    const session = payload.session;
    return session && typeof session === "object" && "player" in session ? session.player as HmpSpellPlayer : null;
}

function safeSync(player: HmpSpellPlayer): void {
    const id = player.id;
    spells.policy.sync(player).catch((error) => logger.warn(`Could not sync spell policy for #${id}: ${messageOf(error)}`));
}

function syncCooldowns(player: HmpSpellPlayer): void {
    const id = player.id;
    spells.syncCooldowns(player).catch((error) => logger.warn(`Could not sync spell cooldowns for #${id}: ${messageOf(error)}`));
}

// A restarted hmp-spells reads the stored cooldowns of whoever is already here.
for (const player of PlayerManager.getAll()) void spells.loadCooldowns(player);

Events.onClient("hmp-spells:ready", (player: HmpSpellPlayer) => {
    spells.syncCasting(player);
    syncCooldowns(player);
    safeSync(player);
});
Events.on("playerConnect", safeSync);
Events.on("playerDisconnect", (player: HmpSpellPlayer) => {
    castWindows.delete(Number(player.id));
    speechWindows.delete(Number(player.id));
    loadoutSaves.forget(Number(player.id));
    downed.delete(Number(player.id));
    spells.forgetPlayer(player);
});
Events.on("hmp:session:ready", (session: unknown) => {
    const player = session && typeof session === "object" && "player" in session ? session.player as HmpSpellPlayer : null;
    if (player) safeSync(player);
});
// The cooldowns are read here and sent as soon as they are, as a character is often chosen after the world is ready;
// they are sent again once it is, as the game may not have its spells before then.
Events.on("hmp:character:loaded", (payload: unknown) => {
    const player = playerFromCharacterPayload(payload);
    if (!player) return;
    syncCooldowns(player);
    safeSync(player);
});
// The client keeps one cooldown table for whoever plays: the unloaded character's end there.
Events.on("hmp:character:unloaded", (payload: unknown) => {
    const player = playerFromCharacterPayload(payload);
    if (!player) return;
    const characterId = Number((payload as { character?: { id?: unknown } }).character?.id);
    try { spells.releaseCooldowns(player, characterId); }
    catch (error) { logger.warn(`Could not end spell cooldowns for #${player.id}: ${messageOf(error)}`); }
    safeSync(player);
});
// Character selection can complete before the client has rebuilt its native spell manager.
// Re-send after both gameplay readiness boundaries so persisted slots are restored after any
// world-load reset instead of only during the early account/character handshake.
for (const name of ["worldReady", "loadingFinished"]) Events.on(name, (player: HmpSpellPlayer) => { syncCooldowns(player); safeSync(player); });
function groupChangePlayers(change: unknown): HmpSpellPlayer[] | undefined {
    const value = change as { scope?: unknown; ownerId?: unknown; group?: { scope?: unknown } } | null;
    const scope = value?.group?.scope ?? value?.scope;
    const ownerId = Number(value?.ownerId);
    if ((scope !== "account" && scope !== "character") || !Number.isSafeInteger(ownerId)) return undefined;
    try {
        return core.sessions.all()
            .filter((session) => (scope === "account" ? session.account?.id : session.character?.id) === ownerId)
            .map((session) => session.player);
    } catch (_) { return undefined; }
}
// Grants and loadout slots are character metadata, which another resource may write through hmp-core.
Events.on("hmp:metadata:changed", (change: unknown) => {
    const value = change as { scope?: unknown; ownerId?: unknown; key?: unknown } | null;
    if (value?.scope === "character" && (value.key === METADATA_KEY || value.key === ASSIGNMENTS_METADATA_KEY)) spells.forgetPolicies(Number(value.ownerId));
});
Events.on("hmp:groups:changed", (change: unknown) => {
    const players = groupChangePlayers(change);
    (players ? Promise.all(players.map((player) => spells.policy.sync(player))) : spells.policy.syncAll())
        .catch((error) => logger.warn(`Could not refresh spell policies: ${messageOf(error)}`));
});
Events.on("resourceStop", (name?: string) => {
    if (!name || name === "hmp-spells") {
        if (holdScan) clearInterval(holdScan);
        loadoutSaves.flushAll();
        spells.stop();
    }
    else {
        spells.rules.clear(name);
        spells.providers.clear(name);
        spells.definitions.clear(name);
        spells.casting.clear(name);
    }
});

// The built-in casting locks: the near-death kneel, and the holds of configured owners (an admin freeze, say).
const lockOptions = (id: string, reason: string) => ({ resource: "hmp-spells", id, aim: config.castingLock.aim, reason });
if (config.castingLock.enabled && config.castingLock.whileDowned) {
    Events.on("playerDowned", (player: HmpSpellPlayer) => { spells.casting.lock(player, lockOptions("downed", "downed")); });
    // ArcaneMP 1.16 renamed playerDownedEnd and raises both; an unlock is idempotent.
    const standUp = (player: HmpSpellPlayer) => { spells.casting.unlock(player, "hmp-spells", "downed"); };
    Events.on("playerDownedEnded", standUp);
    Events.on("playerDownedEnd", standUp);
}
const heldBy = config.castingLock.enabled ? config.castingLock.whileHeldBy : [];
function scanHolds(player: HmpSpellPlayer): void {
    const holds = (player as { holds?: () => Array<{ owner: string }> }).holds;
    if (typeof holds !== "function") return;
    let owners: string[] = [];
    try { owners = holds.call(player).map((hold) => String(hold.owner)); }
    catch (_) { return; }
    for (const owner of heldBy) {
        if (owners.includes(owner)) spells.casting.lock(player, lockOptions(`hold:${owner}`, `held by ${owner}`));
        else spells.casting.unlock(player, "hmp-spells", `hold:${owner}`);
    }
}
// The host reports a hold ending but not one starting, so holds are read twice a second while an owner is configured.
const holdScan = heldBy.length ? setInterval(() => { for (const player of PlayerManager.getAll()) scanHolds(player); }, 500) : null;
if (heldBy.length) Events.on("playerHoldEnded", (player: HmpSpellPlayer, owner: string) => { if (heldBy.includes(String(owner))) scanHolds(player); });

function parsePayload(raw: unknown): Record<string, unknown> {
    if (typeof raw === "string") {
        try { return JSON.parse(raw) as Record<string, unknown>; }
        catch (_) { return {}; }
    }
    return raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
}

Events.onClient("hmp-spells:assignments", (player: HmpSpellPlayer, raw: unknown) => {
    const payload = parsePayload(raw);
    const character = core.characters.active(player);
    if (character && Number(payload.characterId) === character.id) loadoutSaves.accept(player, character, payload.assignments, Number(payload.revision) || 0);
});
const loadoutSaves = createLoadoutSaves<HmpSpellPlayer, HmpCoreCharacter>({
    save({ player, character, assignments, revision }) {
        spells.acceptClientAssignments(player, character, assignments as HmpSpellLoadoutAssignments, {
            resource: "hmp-spells:client",
            actor: player,
            reason: "Foundations spell loadout changed",
        }, revision).then((changed) => {
            logger.debug(`Assignments ${changed ? "persisted" : "already stored"} for character ${character.id}`);
            try { player.emit("hmp-spells:assignments-saved", JSON.stringify({ characterId: character.id, assignments })); }
            catch (_) { /* left; the loadouts are saved */ }
        }).catch((error) => logger.warn(`Could not persist the spell assignments of character ${character.id}: ${messageOf(error)}`));
    },
    now: Date.now,
    after: setTimeout,
    cancel: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    minIntervalMs: 1000,
});
Events.on("hmp:character:unloading", (payload: unknown) => { const player = playerFromCharacterPayload(payload); if (player) loadoutSaves.flush(Number(player.id)); });

Events.onClient("hmp-spells:lesson-finished", (player: HmpSpellPlayer, raw: unknown) => {
    const id = player.id;
    void spells.acceptLessonResult(player, parsePayload(raw)).catch((error) => logger.warn(`Could not settle a spell lesson for #${id}: ${messageOf(error)}`));
});

// Each kind of target the host can report, found by network id; null where this host has no such manager.
function managerOf(kind: "npc" | "worldObject" | "beast" | "character"): { getAll(): unknown[] } | null {
    const manager = kind === "npc" ? (typeof NPCManager !== "undefined" ? NPCManager : null)
        : kind === "beast" ? (typeof BeastManager !== "undefined" ? BeastManager : null)
            : kind === "character" ? (typeof CharacterManager !== "undefined" ? CharacterManager : null)
                : (typeof WorldObjectManager !== "undefined" ? WorldObjectManager : null);
    return manager && typeof manager.getAll === "function" ? manager : null;
}
const targetLookup: TargetLookup = {
    player: (id) => PlayerManager.getById(id) as TargetPlayer | null,
    entity(kind, id) {
        const manager = managerOf(kind);
        if (!manager) return undefined;
        try { return (manager.getAll() as Array<TargetEntity & { id: number }>).find((entity) => Number(entity.id) === id) ?? null; }
        catch (_) { return undefined; }
    },
};

// A refused cast reaches no hmp:spells:cast listener, and its caster sees the game's own failed cast.
function refuseCast(player: HmpSpellPlayer, spell: string, name: string, reason: HmpSpellCastRefusal, now: number, fizzle = config.fizzleRefusedCasts): void {
    const report: HmpSpellCastRefusedReport<HmpSpellPlayer> = { player, spell, name, reason, receivedAt: new Date(now).toISOString() };
    emitEvent("hmp:spells:cast-refused", report);
    if (fizzle) player.emit("hmp-spells:fizzle", JSON.stringify({ spell: name, reason }));
    logger.debug(`Refused ${name || spell} from #${player.id}: ${reason}`);
}

// The spell a Nox reports under, by what the client reported it as: Nox itself, or Lumos going out. Never its name.
function putsLumosOut(spell: string): boolean {
    const value = spell.trim().toLowerCase();
    return value === "nox" || /\/spells\/(?:lumos|nox)\//.test(value) || /(?:^|[/.])da_(?:lumos|nox)spellrecord(?:\.|$)/.test(value);
}

function castRefusal(player: HmpSpellPlayer, spell: string, name: string, cast?: HogwartsMpSpellCastInfo): HmpSpellCastRefusal | null {
    // A Nox the server sent a moment ago, through a lock (putOutLumos, castRecord), puts a light out: never refused.
    if (putsLumosOut(spell) && spells.noxPending(player)) return null;
    if (spells.casting.isLocked(player)) return "casting-locked";
    if (spells.casting.isBlocked(player, spell)) return "spell-blocked";
    if (spells.coolingDown(player, spell, name)) return "cooling-down";
    if (!cast?.target || !config.castTargets.enabled) return null;
    const range = Number(spells.definitions.get(spell)?.stats?.range);
    try {
        return checkCastTarget(player as unknown as TargetPlayer, cast.target, {
            maxDistance: config.castTargets.maxDistance,
            range: Number.isFinite(range) && range > 0 ? range : null,
            rangeSlack: config.castTargets.rangeSlack,
        }, targetLookup);
    }
    catch (error) {
        logger.debug(`Could not check a cast target for #${player.id}: ${messageOf(error)}`);
        return null;
    }
}

const castWindows = new Map<number, { startedAt: number; count: number }>();
function withinCastRate(player: HmpSpellPlayer, now: number): boolean {
    const id = Number(player.id);
    const current = castWindows.get(id);
    const window = !current || now - current.startedAt >= 1000 ? { startedAt: now, count: 0 } : current;
    window.count++;
    castWindows.set(id, window);
    return window.count <= config.maxCastReportsPerSecond;
}

// Every source is the caster's client's word, so every report stays advisory. The server still refuses a cast it
// knows can't be: one under a casting lock, a block or a cooldown it set, or one aimed at a target it can't reach.
function reportSpell(eventName: "hmp:spells:cast" | "hmp:spells:stopped", player: HmpSpellPlayer, spell: string, name: string, cast?: HogwartsMpSpellCastInfo): void {
    const now = Date.now();
    const id = Number(player.id);
    if (!withinCastRate(player, now)) return;
    const refusal = eventName === "hmp:spells:cast" ? castRefusal(player, spell, name, cast) : null;
    if (refusal) { refuseCast(player, spell, name, refusal, now); return; }
    const target = cast?.target;
    const lockId = spells.catalog.resolve(name);
    void spells.currentPolicy(player).then((resolution) => {
        const report: HmpSpellCastReport<HmpSpellPlayer> = {
            player,
            character: resolution.character,
            spell,
            name,
            lockId,
            entitled: !!lockId && resolution.policy.unlockSpells.includes(lockId),
            advisory: true,
            ...(cast ? { cast: {
                aimYaw: cast.aimYaw,
                wand: { x: cast.wand.x, y: cast.wand.y, z: cast.wand.z },
                ...(target !== undefined ? { target: target && { kind: target.kind, id: target.id, point: { x: target.point.x, y: target.point.y, z: target.point.z } } } : {}),
            } } : {}),
            receivedAt: new Date(now).toISOString(),
        };
        emitEvent(eventName, report);
    }).catch((error) => logger.debug(`Ignored spell report for #${id}: ${messageOf(error)}`));
}

Events.onClient("hmp-spells:cast", (player: HmpSpellPlayer, raw: unknown) => {
    const payload = parsePayload(raw);
    const spell = String(payload.spell || "").slice(0, 500);
    // spellCast names a server-defined spell by its id, and the host reports that cast itself.
    if (spells.definitions.get(spell)) return;
    reportSpell("hmp:spells:cast", player, spell, String(payload.name || "").slice(0, 100));
});
// The client's game refused a cast under one of our blocks (ArcaneMP 1.17 or newer) and fizzled it there. Only a
// spell the server blocks for this player counts, so it reports a refusal the server would have made itself.
Events.onClient("hmp-spells:blocked", (player: HmpSpellPlayer, raw: unknown) => {
    const payload = parsePayload(raw);
    const spell = String(payload.spell || "").slice(0, 500);
    const now = Date.now();
    if (!spell || !withinCastRate(player, now) || !spells.casting.isBlocked(player, spell)) return;
    refuseCast(player, spell, spells.definitions.get(spell) ? spell : String(payload.name || "").slice(0, 100), "spell-blocked", now, false);
});
// Only server-defined spells, checked against the host's own table, with the aim and wand tip.
Events.on("playerSpellCast", (player: HmpSpellPlayer, spell: string, cast: HogwartsMpSpellCastInfo) => reportSpell("hmp:spells:cast", player, String(spell), String(spell), cast));
// No host event reports a toggle going off, defined or not, so the client relays every one.
Events.onClient("hmp-spells:stopped", (player: HmpSpellPlayer, raw: unknown) => {
    const payload = parsePayload(raw);
    const spell = String(payload.spell || "").slice(0, 500);
    const name = spells.definitions.get(spell) ? spell : String(payload.name || "").slice(0, 100);
    reportSpell("hmp:spells:stopped", player, spell, name);
});

// A spoken incantation is the client's claim that its player said it. The server maps it only to a game spell
// the caster's policy unlocks; anything else is dropped.
const speechWindows = new Map<number, { startedAt: number; count: number }>();
Events.onClient("hmp-spells:incantation", (player: HmpSpellPlayer, raw: unknown) => {
    if (!config.speech.enabled) return;
    const now = Date.now();
    const current = speechWindows.get(Number(player.id));
    const window = !current || now - current.startedAt >= 1000 ? { startedAt: now, count: 0 } : current;
    window.count++;
    speechWindows.set(Number(player.id), window);
    if (window.count > config.speech.maxPerSecond) return;
    const id = String(parsePayload(raw).id || "");
    if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(id)) return;
    // Only a name the catalog knows; a raw lock id or an unknown name maps to nothing.
    const spell = spells.catalog.list().find((entry) => entry.name.toLowerCase() === id.toLowerCase());
    if (!spell) return;
    // The server tells the client to cast here, so the policy is read afresh rather than taken as last resolved.
    const playerId = player.id;
    void spells.policy.resolve(player).then((resolution) => {
        if (!resolution.character || !resolution.policy.unlockSpells.includes(spell.lockId)) {
            logger.debug(`Ignored incantation ${id} from #${player.id}: not unlocked`);
            return;
        }
        const report: HmpSpellIncantationReport<HmpSpellPlayer> = {
            player, character: resolution.character, id, name: spell.name, lockId: spell.lockId,
            advisory: true, receivedAt: new Date(now).toISOString(),
        };
        emitEvent("hmp:spells:incantation", report);
        // A player under a casting lock is never told to cast; Spells.cast on their client need not honour the hold.
        if (config.speech.cast && !spells.casting.isLocked(player)) player.emit("hmp-spells:speech-cast", JSON.stringify({ id }));
    }).catch((error) => logger.debug(`Ignored incantation from #${playerId}: ${messageOf(error)}`));
});

async function isAdmin(player: HmpSpellPlayer): Promise<boolean> {
    return core.groups.staff(player, config.adminGroups);
}

if (config.enableCommands) Events.on("chatCommand", (player: HmpSpellPlayer, _message: unknown, rawCommand: unknown, rawArgs: unknown) => {
    if (String(rawCommand || "").toLowerCase() !== config.command) return;
    const args = Array.isArray(rawArgs) ? rawArgs.map(String) : [];
    const reply = (message: string) => { try { player.sendChat?.(`[spells] ${message}`); } catch (_) { /* left */ } };
    void (async () => {
        const action = (args.shift() || "status").toLowerCase();
        if (action === "status") {
            const resolved = await spells.policy.resolve(player);
            reply(`${resolved.policy.unlockSpells.length} spell(s), ${resolved.policy.bonusLoadouts === null ? "native loadouts unmanaged" : `${resolved.policy.bonusLoadouts} bonus loadout(s)`}, ${resolved.entitlements.spells.length} personal grant(s)`);
            return;
        }
        if (action === "list") {
            const found = spells.catalog.list(args.join(" "));
            reply(`${found.length} spell(s): ${found.slice(0, 16).map((spell) => spell.name).join(", ") || "none"}${found.length > 16 ? " …" : ""}`);
            return;
        }
        if (action === "loadout" && !args.length) {
            player.emit("hmp-spells:diagnostic", JSON.stringify({ action: "loadout" }));
            return;
        }
        if (!await isAdmin(player)) { reply("You do not have permission to manage spells."); return; }
        if (action === "reload") { reply(`policy re-applied to ${await spells.policy.syncAll()} player(s)`); return; }
        if (["grant", "revoke", "grants", "clear", "loadouts", "unmanage-loadouts", "teach"].includes(action)) {
            const target = Hmp.player.find(args[0] || "me", player);
            if (!target) { reply("Player not found. Use me, an exact nickname, or #id."); return; }
            const context = { resource: "hmp-spells:command", actor: player, reason: "closed-testing command" };
            if (action === "grants") {
                const grants = await spells.grants.list(target);
                reply(`${target.nickname || `#${target.id}`}: ${grants.map((lockId) => spells.catalog.get(lockId)?.name || lockId).join(", ") || "none"}`);
                return;
            }
            if (action === "clear") {
                const count = await spells.grants.clear(target, context);
                reply(`cleared ${count} spell grant(s) for ${target.nickname || `#${target.id}`}`);
                return;
            }
            if (action === "loadouts") {
                const count = Number(args[1]);
                if (!Number.isSafeInteger(count) || count < 0 || count > 3) { reply(`Usage: /${config.command} loadouts <me|nick|#id> <0-3>`); return; }
                const changed = await spells.loadouts.set(target, count, context);
                reply(`${changed ? "set" : "already had"} ${target.nickname || `#${target.id}`} at ${count} bonus loadout(s)`);
                return;
            }
            if (action === "unmanage-loadouts") {
                const changed = await spells.loadouts.unmanage(target, context);
                reply(`${changed ? "returned" : "already left"} ${target.nickname || `#${target.id}`} loadouts to native progression ownership`);
                return;
            }
            if (action === "teach") {
                const lesson = String(args[1] || "").trim();
                if (!lesson) { reply(`Usage: /${config.command} teach <me|nick|#id> <lesson>`); return; }
                const offered = await spells.lessons.offer(target, lesson, context);
                reply(offered
                    ? `offered the '${lesson}' lesson to ${target.nickname || `#${target.id}`}`
                    : `${target.nickname || `#${target.id}`} already has that spell or a lesson pending`);
                return;
            }
            const spellName = args.slice(1).join(" ").trim();
            if (!spellName) { reply(`Usage: /${config.command} ${action} <me|nick|#id> <SpellName>`); return; }
            const changed = action === "grant"
                ? await spells.grants.grant(target, spellName, context)
                : await spells.grants.revoke(target, spellName, context);
            const label = spells.catalog.get(spellName)?.name || spellName;
            reply(`${changed ? action === "grant" ? "granted" : "revoked" : "no change for"} '${label}' ${action === "grant" ? "to" : "from"} ${target.nickname || `#${target.id}`}`);
            return;
        }
        reply(`Usage: /${config.command} <status|list|loadout|reload|grant|revoke|grants|clear|loadouts|unmanage-loadouts|teach>`);
    })().catch((error) => { logger.warn(`Spell command failed: ${messageOf(error)}`); reply(messageOf(error)); });
});

logger.info(`Spell entitlement service ready with ${spells.catalog.list().length} catalog entries and ${config.rules.length} configured rule(s)`);
