import configModule = require("./config");
import serviceModule = require("./service");
import type { HmpCore } from "../../hmp-core/types";
import type { HmpLibServer } from "../../hmp-lib/types";
import type { HmpDoorPlayer } from "../types";
import type { DoorUnlockRequest, GateSolve, NativeGateState, NativeServerDoors, NativeServerGates } from "./internal";

declare const Doors: NativeServerDoors | undefined;
declare const Gates: NativeServerGates | undefined;

const { loadConfig } = configModule;
const { createDoorService } = serviceModule;
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);
const Hmp = Imports.get<HmpLibServer<HmpDoorPlayer>>("hmp-lib");
const core = Imports.get<HmpCore<HmpDoorPlayer>>("hmp-core");
const logger = Hmp.logger.create("hmp-doors");
const config = loadConfig(Hmp);
const doors = createDoorService<HmpDoorPlayer>({
    core,
    config,
    players: () => PlayerManager.getAll(),
    doors: typeof Doors === "undefined" ? undefined : Doors,
    gates: typeof Gates === "undefined" ? undefined : Gates,
    logger,
});
// What each /doors gateset verb holds; release lets go of both axes.
const GATE_AXES: Record<string, { locked?: boolean | null; open?: boolean | null }> = {
    locked: { locked: true }, unlocked: { locked: false }, open: { open: true }, closed: { open: false }, release: { locked: null, open: null },
};
const describeGate = (held: NativeGateState) => `${held.selector} [${held.kind}] locked=${held.locked ?? "-"} open=${held.open ?? "-"}`;

Exports.register("policy", doors.policy);
Exports.register("grants", doors.grants);
Exports.register("status", doors.status);

function playerFromCharacterPayload(payload: unknown): HmpDoorPlayer | null {
    if (!payload || typeof payload !== "object" || !("session" in payload)) return null;
    const session = payload.session;
    return session && typeof session === "object" && "player" in session ? session.player as HmpDoorPlayer : null;
}

const readies = Hmp.rateLimit.create<number>({ limit: 3, windowMs: 10_000 });

function safeSync(player: HmpDoorPlayer): void {
    const id = player.id;
    doors.policy.sync(player).catch((error) => logger.warn(`Could not sync door policy for #${id}: ${messageOf(error)}`));
}

Events.onClient("hmp-doors:ready", (player: HmpDoorPlayer) => {
    if (readies.allow(Number(player.id))) safeSync(player);
});
Events.on("playerConnect", safeSync);
Events.on("playerDisconnect", (player: HmpDoorPlayer) => {
    readies.reset(Number(player.id));
    doors.disconnect(player);
});
Events.on("hmp:session:ready", (session: unknown) => {
    const player = session && typeof session === "object" && "player" in session ? session.player as HmpDoorPlayer : null;
    if (player) safeSync(player);
});
Events.on("hmp:character:loaded", (payload: unknown) => { const player = playerFromCharacterPayload(payload); if (player) safeSync(player); });
Events.on("hmp:character:unloaded", (payload: unknown) => { const player = playerFromCharacterPayload(payload); if (player) safeSync(player); });
function groupChangePlayers(change: unknown): HmpDoorPlayer[] | undefined {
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
Events.on("hmp:groups:changed", (change: unknown) => {
    const players = groupChangePlayers(change);
    (players ? Promise.all(players.map((player) => doors.policy.sync(player))) : doors.policy.syncAll())
        .catch((error) => logger.warn(`Could not refresh door policies: ${messageOf(error)}`));
});
Events.on("doorUnlockRequest", (player: HmpDoorPlayer, door: DoorUnlockRequest) => {
    const id = player.id;
    doors.unlockRequested(player, door).catch((error) => logger.warn(`Could not answer #${id}'s unlock request: ${messageOf(error)}`));
});
// ArcaneMP 1.17 raises it as a player's own game solves an Arithmancy door; an older host never does.
Events.on("gateSolved", (player: HmpDoorPlayer, gate: GateSolve) => { doors.gateSolved(player, gate); });
Events.on("resourceStop", (name?: string) => {
    if (!name || name === "hmp-doors") {
        readies.clear();
        doors.stop();
    }
});

async function isAdmin(player: HmpDoorPlayer): Promise<boolean> {
    return core.groups.staff(player, config.adminGroups);
}

if (config.enableCommands) Events.on("chatCommand", (player: HmpDoorPlayer, _message: unknown, rawCommand: unknown, rawArgs: unknown) => {
    if (String(rawCommand || "").toLowerCase() !== config.command) return;
    const args = Array.isArray(rawArgs) ? rawArgs.map(String) : [];
    const reply = (message: string) => { try { player.sendChat?.(`[doors] ${message}`); } catch (_) { /* left */ } };
    void (async () => {
        if (!await isAdmin(player)) { reply("You do not have permission to manage doors."); return; }
        const action = (args.shift() || "status").toLowerCase();
        if (action === "status") {
            const resolved = await doors.policy.resolve(player);
            reply(`${resolved.policy.unlockAll ? "all physical doors unlocked" : `${resolved.policy.unlockDoors.length} named physical door(s) unlocked`}; ${resolved.policy.lockDoors.length} locked; ${resolved.policy.unlockLocks.length} logical lock(s); ${resolved.grants.length} personal grant(s)`);
            return;
        }
        if (action === "lock" || action === "unlock") {
            const selector = args.join(" ").trim();
            if (!selector) { reply(`Usage: /${config.command} ${action} <DoorActorName|/Game/...asset path>`); return; }
            player.emit("hmp-doors:diagnostic", JSON.stringify({ action: "set-locked", selector, locked: action === "lock" }));
            reply(`${action} requested for '${selector}'; this is a live diagnostic, not durable policy — use an action '${action === "lock" ? "lock" : "allow"}' rule to persist it.`);
            return;
        }
        if (action === "label") {
            const off = (args[0] || "").toLowerCase() === "off";
            player.emit("hmp-doors:diagnostic", JSON.stringify(off ? { action: "label-off" } : { action: "label", radius: Number(args[0]) || undefined }));
            reply(off ? "door labels off" : "labelling the nearest door; walk up to one.");
            return;
        }
        if (action === "gates") {
            player.emit("hmp-doors:diagnostic", JSON.stringify({ action: "gates", radius: Number(args[0]) || undefined }));
            reply("gates requested; see the client console for gate names.");
            return;
        }
        if (action === "gate" || action === "gateset") {
            const verb = (args.shift() || "").toLowerCase();
            const selector = args.join(" ").trim();
            const verbs = action === "gate" ? ["open", "close", "lock", "unlock"] : Object.keys(GATE_AXES);
            if (!selector || !verbs.includes(verb)) { reply(`Usage: /${config.command} ${action} <${verbs.join("|")}> <GateActorName|path name>`); return; }
            if (action === "gate") {
                player.emit("hmp-doors:diagnostic", JSON.stringify({ action: "set-gate", selector, verb }));
                reply(`gate ${verb} requested for '${selector}'; this is a live diagnostic on your client only — use a gates rule or gateset to persist it.`);
                return;
            }
            if (typeof Gates === "undefined") { reply("gateset needs a HogwartsMP host with the server Gates builtin."); return; }
            // A shared door's own hold goes first, so a staff hold under another case or the actor name is not let go.
            doors.forgetShared(selector);
            Gates.set(selector, GATE_AXES[verb]);
            const held = Gates.get(selector);
            reply(held ? `held for everyone: ${describeGate(held)}` : `'${selector}' released`);
            return;
        }
        if (action === "gatesheld") {
            if (typeof Gates === "undefined") { reply("gatesheld needs a HogwartsMP host with the server Gates builtin."); return; }
            const held = Gates.list();
            reply(`${held.length} gate(s) held: ${held.map(describeGate).join("; ") || "none"}`);
            return;
        }
        if (["list", "open-nearby", "unlock-nearby"].includes(action)) {
            player.emit("hmp-doors:diagnostic", JSON.stringify({ action, radius: Number(args[0]) || undefined }));
            reply(`${action} requested; see the client console for door names when listing.`);
            return;
        }
        if (action === "reload") { reply(`policy re-applied to ${await doors.policy.syncAll()} player(s)`); return; }
        if (["grant", "revoke", "grants", "clear"].includes(action)) {
            const target = Hmp.player.find(args[0] || "me", player);
            if (!target) { reply("Player not found. Use me, an exact nickname, or #id."); return; }
            if (action === "grants") { reply(`${target.nickname || `#${target.id}`}: ${(await doors.grants.list(target)).join(", ") || "none"}`); return; }
            if (action === "clear") { reply(`cleared ${await doors.grants.clear(target)} grant(s) for ${target.nickname || `#${target.id}`}`); return; }
            const name = args.slice(1).join(" ").trim();
            if (!name) { reply(`Usage: /${config.command} ${action} <me|nick|#id> <DoorActorName>`); return; }
            const changed = action === "grant" ? await doors.grants.grant(target, name) : await doors.grants.revoke(target, name);
            reply(`${changed ? action === "grant" ? "granted" : "revoked" : "no change for"} '${name}' ${action === "grant" ? "to" : "from"} ${target.nickname || `#${target.id}`}`);
            return;
        }
        reply(`Usage: /${config.command} <status|list|label|lock|unlock|open-nearby|unlock-nearby|gates|gate|gateset|gatesheld|reload|grant|revoke|grants|clear>`);
    })().catch((error) => { logger.warn(`Door command failed: ${messageOf(error)}`); reply(messageOf(error)); });
});

if (config.arithmancy.share !== "off" && typeof Gates === "undefined") logger.warn("arithmancy.share needs a HogwartsMP host with the server Gates builtin; every solved door stays in the solver's game");
logger.info(`Door policy ready with ${config.rules.length} rule(s)`);
