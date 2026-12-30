import configModule = require("./config");
import permissionsModule = require("./permissions");
import repositoryModule = require("./repository");
import schemaModule = require("./schema");
import serviceModule = require("./service");
import uiModule = require("./ui");
import type { HmpCoreSession } from "../../hmp-core/types";
import type { HmpAdminSilenceScope } from "../types";
import type { AdminAudio, Player } from "./internal";

// stopAll and the muted events are ArcaneMP 1.16 or newer; stopAllSounds is the older name of stopAll.
declare const Audio: (Partial<HogwartsMpServerAudioMuting> & { stopAll?(): void; stopAllSounds?(): void }) | undefined;
// ArcaneMP's AntiCheat.grantClaims; an older server has none.
declare const AntiCheat: { grantClaims?(player: Player, granted: boolean): void } | undefined;

const { loadConfig } = configModule;
const { createPermissions } = permissionsModule;
const { createRepository } = repositoryModule;
const { migrations } = schemaModule;
const { createAdminService } = serviceModule;
const { createAdminUi } = uiModule;
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);

const Hmp = Imports.get("hmp-lib");
const database = Imports.get("hmp-mysql");
const core = Imports.get("hmp-core");
const ui = Imports.get("hmp-ui");
const inventory = Imports.get("hmp-inventory");
const characters = Imports.get("hmp-characters");
const banking = Imports.get("hmp-banking");
const jobs = Imports.get("hmp-jobs");
const spells = Imports.get("hmp-spells");
const world = Imports.get("hmp-world");
const logger = Hmp.logger.create("hmp-admin");
const config = loadConfig(Hmp);
const repository = createRepository(database);
const permissions = createPermissions({ core, config });
const audio: AdminAudio = {
    stopAll() {
        if (typeof Audio === "undefined") throw new Error("this server build has no Audio builtin");
        if (typeof Audio.stopAll === "function") Audio.stopAll();
        else Audio.stopAllSounds!();
    },
    muting: () => typeof Audio !== "undefined" && typeof Audio.setMutedEvents === "function" ? Audio as HogwartsMpServerAudioMuting : null,
};
const admin = createAdminService({
    repository, permissions, core, inventory, banking, characters, jobs, spells, world, audio, config, logger, migrations,
    noclipGrant: typeof AntiCheat !== "undefined" && typeof AntiCheat.grantClaims === "function" ? (player, granted) => AntiCheat.grantClaims!(player, granted) : null,
    listPlayers: () => PlayerManager.getAll(),
    getPlayer: (id) => PlayerManager.getById(id) || PlayerManager.getAll().find((player) => player.id === id) || null,
});
const adminUi = createAdminUi({ admin, ui, banking, inventory, spells });

for (const name of ["permissions", "players", "actions", "moderation", "audit", "noclip", "status"] as const) Exports.register(name, admin[name]);
Exports.register("ui", adminUi);

Events.on("hmp:session:ready", (session: unknown) => {
    admin.onSessionReady(session as HmpCoreSession<Player>).catch((error: unknown) => logger.error(`Ban check failed: ${messageOf(error)}`));
});
Events.on("playerDisconnect", (player: Player) => { adminUi.close(player); admin.disconnect(player); });
Events.on("hmp:session:ended", (session: unknown) => { const player = (session as HmpCoreSession<Player>)?.player; if (player) { adminUi.close(player); admin.disconnect(player); } });
Events.on("hmp:groups:changed", () => { admin.revalidateNoclip().catch((error: unknown) => logger.error(`No-clip permission refresh failed: ${messageOf(error)}`)); });
Events.on("playerTeleportComplete", (player: Player, requestId: number, status: number, completion: HogwartsMpTeleportCompletion) => admin.onTeleportComplete(player, requestId, status, completion));
Events.on("playerMapTravelComplete", (player: Player, requestId: number, status: number, completion: HogwartsMpMapTravelCompletion) => admin.onMapTravelComplete(player, requestId, status, completion));
Events.on("playerHoldEnded", (player: Player, owner: string, reason: string) => admin.onHoldEnded(player, owner, reason));
Events.on("playerMoveEnded", (player: Player, owner: string, reason: HogwartsMpPlayerMoveEnd) => {
    const ended = admin.onMoveEnded(owner);
    if (ended) adminUi.moveEnded(ended.actor, player, ended.mode, reason);
});

if (config.command || config.silenceCommand) {
    const commands = Hmp.command.createRouter({ logger, prefix: "[admin]" });
    if (config.command) commands.register(config.command, { description: "Open the HMP administration menu." }, ({ player }) => adminUi.open(player));
    if (config.silenceCommand) {
        const silence = `/${config.silenceCommand}`;
        const silenceUsage = `Usage: ${silence} [room|server|on|off] [reason], or ${silence} restore [room|server] [reason]`;
        const scopeOf = (value: string | undefined): HmpAdminSilenceScope | null => value === undefined ? "room" : value === "room" || value === "server" ? value : null;
        commands.register(config.silenceCommand, {
            usage: `${silence} [room|server|on|off|restore] [reason]`,
            description: `Stop the game's ambience once in your room or on the server, keep it off until ${silence} off, or bring it back in your room or on the server with ${silence} restore.`,
            guard: async ({ player }) => (await admin.permissions.has(player, "admin.environment")) || `Only administrators can use ${silence}.`,
        }, async ({ player, args, reply }) => {
            const action = args[0] === undefined ? "room" : args[0];
            try {
                if (action === "on" || action === "off") {
                    const enabled = await admin.actions.environment.silenceMode(player, action === "on", args.slice(1).join(" "));
                    if (admin.status().silenceMuting) reply(enabled ? `The game's ambience is muted for every player, in every room and for those who join or reconnect, until ${silence} off.` : `Silence mode is off, with no loading screen: the ambience plays again. An area a player entered while it was muted stays quiet until their next load, or now with ${silence} restore [room|server].`);
                    else reply(enabled ? `The game's ambience is stopped for every player, in each room they enter and for those who join or reconnect, until ${silence} off.` : `Silence mode is off, with no loading screen. The ambience comes back at each player's next load, or now with ${silence} restore [room|server].`);
                    return;
                }
                if (action === "restore") {
                    const scope = scopeOf(args[1]);
                    if (!scope) return void reply(silenceUsage);
                    const result = await admin.actions.environment.restoreAmbience(player, scope, args.slice(2).join(" "));
                    reply(result.scope === "server" ? `Reloading the area of ${result.players} player(s) in Overland where they stand, so the ambience comes back.` : `Reloading the area of ${result.players} player(s) in ${result.region} where they stand, so the ambience comes back.`);
                    return;
                }
                const scope = scopeOf(action);
                if (!scope) return void reply(silenceUsage);
                const result = await admin.actions.environment.silence(player, scope, args.slice(1).join(" "));
                reply(result.scope === "server" ? `Stopped every sound for ${result.players} player(s) on the server.` : `Stopped every sound for ${result.players} player(s) in ${result.region}.`);
            } catch (error) {
                reply(messageOf(error));
            }
        });
    }
    Events.on("chatCommand", commands.handle);
}

Events.on("resourceStop", (name?: string) => {
    if (!name || name === "hmp-admin") admin.stop().catch((error: unknown) => logger.error(`Shutdown failed: ${messageOf(error)}`));
});

Events.on("resourceStart", async (name?: string) => {
    if (name && name !== "hmp-admin") return;
    await admin.ready();
    if (config.bootstrapSecret) logger.warn("Closed-test bootstrap access is enabled. Remove HMP_ADMIN_BOOTSTRAP_SECRET after verified staff identities are available.");
    if (config.allowUnsafeAssertedBans) logger.warn("Unsafe asserted-identity bans are enabled. This must not be used in production.");
    if (config.silenceAtStart) logger.info(`Silence mode is on from startup (silenceAtStart): the game's ambience stays off until ${config.silenceCommand ? `/${config.silenceCommand} off` : "it is turned off in the environment menu"}.`);
    if (!admin.status().silenceMuting) logger.info(config.silenceEvents.length ? "This host has no Audio.setMutedEvents (ArcaneMP 1.16 or newer), so silence mode stops every sound on each client in each room it enters." : "silenceEvents is empty, so silence mode stops every sound on each client in each room it enters.");
    admin.syncSilenceMode();
    logger.info("Moderation, administration, recovery, and audit services ready");
});
