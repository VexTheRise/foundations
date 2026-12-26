import breakablesModule = require("./breakables");
import commonRoomsModule = require("./commonrooms");
import configModule = require("./config");
import repositoryModule = require("./repository");
import schemaModule = require("./schema");
import serviceModule = require("./service");
import type { HmpCore } from "../../hmp-core/types";
import type { HmpLibServer } from "../../hmp-lib/types";
import type { HmpMySQL } from "../../hmp-mysql/types";
import type { HmpWorldStatePlayer } from "../types";

declare const World: Partial<HogwartsMpServerCommonRoomEntrances> | undefined;

const { loadConfig } = configModule;
const { createRepository } = repositoryModule;
const { createWorldStateService } = serviceModule;
const { migrations } = schemaModule;
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);

const Hmp = Imports.get<HmpLibServer<HmpWorldStatePlayer>>("hmp-lib");
const database = Imports.get<HmpMySQL>("hmp-mysql");
const core = Imports.get<HmpCore<HmpWorldStatePlayer>>("hmp-core");
const logger = Hmp.logger.create("hmp-worldstate");
const config = loadConfig(Hmp);
const service = createWorldStateService<HmpWorldStatePlayer>({
    repository: createRepository(database),
    migrations,
    core,
    players: () => PlayerManager.getAll() as HmpWorldStatePlayer[],
    logger,
});
const breakables = breakablesModule.attach(service);
const commonRooms = config.commonRooms.enabled
    ? commonRoomsModule.attach(service, commonRoomsModule.nativeOf(typeof World === "undefined" ? null : World), logger)
    : commonRoomsModule.disabled<HmpWorldStatePlayer>();
const reports = Hmp.rateLimit.create<number>(config.breakables.reportLimit);
let warnedFull = false;
let pendingAdditions = 0;

Exports.register("state", service.state);
Exports.register("systems", service.systems);
Exports.register("breakables", breakables);
Exports.register("commonRooms", commonRooms.api);
Exports.register("status", service.status);

function playerFromCharacterPayload(payload: unknown): HmpWorldStatePlayer | null {
    if (!payload || typeof payload !== "object" || !("session" in payload)) return null;
    const session = payload.session;
    return session && typeof session === "object" && "player" in session ? session.player as HmpWorldStatePlayer : null;
}

function safeSync(player: HmpWorldStatePlayer): void {
    if (service.status().state !== "ready") return; // the resourceStart hook syncs everyone once loaded
    try { service.state.sync(player); }
    catch (error) { logger.warn(`Could not sync world state to #${player.id}: ${messageOf(error)}`); }
}

const readies = Hmp.rateLimit.create<number>({ limit: 3, windowMs: 10_000 });
Events.onClient("hmp-worldstate:ready", (player: HmpWorldStatePlayer) => {
    if (!readies.allow(Number(player.id))) return;
    safeSync(player);
});
Events.on("playerDisconnect", (player: HmpWorldStatePlayer) => {
    readies.reset(Number(player.id));
    reports.reset(Number(player.id));
    service.forget(player);
});
Events.on("hmp:character:loaded", (payload: unknown) => { const player = playerFromCharacterPayload(payload); if (player) safeSync(player); });

async function reportBreakable(player: HmpWorldStatePlayer, raw: unknown): Promise<void> {
    const policy = config.breakables;
    if (!policy.enabled || player.connected === false) return;
    const session = core.sessions.get(player);
    if (!session || (policy.requireCharacter && !session.character)) return;
    const report = breakablesModule.parseReport(raw);
    if (!report) { logger.warn(`Dropped malformed breakable report from #${player.id}`); return; }
    if (!reports.allow(Number(player.id))) return;

    const name = player.nickname || `#${player.id}`;
    const adding = breakables.get(report.uid) === null;
    if (adding) {
        // Reserve space before starting the write. The store counts only committed entries.
        if (service.entryCount(breakablesModule.SYSTEM) + pendingAdditions >= policy.maxEntries) {
            if (!warnedFull) {
                warnedFull = true;
                logger.warn(`breakables.maxEntries (${policy.maxEntries}) reached. New objects will not be recorded until space is available.`);
            }
            return;
        }
        pendingAdditions++;
    }
    try {
        const changed = await breakables.set(report.uid, report.state, { actor: player });
        if (changed) logger.info(`${name} ${report.state} object ${report.uid}${report.cls ? ` [${report.cls}]` : ""}`);
    } finally {
        if (adding) pendingAdditions--;
    }
}

Events.onClient("hmp-worldstate:breakable", (player: HmpWorldStatePlayer, raw: unknown) => {
    const id = player.id;
    reportBreakable(player, raw).catch((error) => logger.warn(`Breakable report from #${id} rejected: ${messageOf(error)}`));
});
Events.on("resourceStop", async (name?: string) => {
    if (name && name !== "hmp-worldstate") return;
    reports.clear();
    readies.clear();
    await service.stop();
    commonRooms.release();
});
Events.on("resourceStart", (name?: string) => {
    if (name && name !== "hmp-worldstate") return;
    service.ready()
        .then(() => {
            const status = service.status();
            logger.info(`World state ready: ${status.entries} entr${status.entries === 1 ? "y" : "ies"} across ${status.systems.join(", ") || "no systems"}`);
            service.state.syncAll();
            applyCommonRooms();
        })
        .catch((error) => logger.error(`Startup failed: ${messageOf(error)}`));
});

// The host holds an entrance for every client, late joiners included, but not across a restart: apply the stored holds.
function applyCommonRooms(): void {
    if (!config.commonRooms.enabled) return;
    const stored = service.state.list(commonRoomsModule.SYSTEM).length;
    if (!commonRooms.api.available()) {
        if (stored) logger.info(`${stored} common room entrance hold(s) kept but not applied: this host has no World.setCommonRoomEntrance (ArcaneMP 1.16)`);
        return;
    }
    if (commonRooms.apply()) logger.info(`Common room entrances held: ${describeCommonRooms(true)}`);
}

function describeCommonRooms(heldOnly = false): string {
    return Object.entries(commonRooms.api.list())
        .filter(([, state]) => !heldOnly || state !== "game")
        .map(([house, state]) => `${house} ${state}`)
        .join(", ");
}

async function commonRoomCommand(context: { args: string[]; player: HmpWorldStatePlayer; reply(message: string): unknown }): Promise<void> {
    const { args, reply } = context;
    if (!config.commonRooms.enabled) { reply("common room entrances are turned off (commonRooms.enabled)"); return; }
    if (!commonRooms.api.available()) { reply("common room entrances need ArcaneMP 1.16 or newer (World.setCommonRoomEntrance)"); return; }
    if (!args[1]) { reply(`common room entrances: ${describeCommonRooms()}`); return; }
    const house = commonRoomsModule.houseOf(args[1]);
    const state = commonRoomsModule.stateOf(args[2]);
    if (!house || !state) { reply(`/${config.command} commonroom [gryffindor|hufflepuff|ravenclaw|slytherin] [game|open|closed]`); return; }
    const changed = await commonRooms.api.set(house, state, { actor: context.player });
    if (changed) logger.info(`${context.player.nickname || `#${context.player.id}`} set the ${house} common room entrance to ${state}`);
    reply(`${house} common room entrance -> ${state}${changed ? "" : " (no change)"}`);
}

async function isAdmin(player: HmpWorldStatePlayer): Promise<boolean> {
    return core.groups.staff(player, config.adminGroups);
}

if (config.enableCommands) {
    const router = Hmp.command.createRouter({ logger });
    router.register(config.command, {
        description: "Inspect or correct persisted world state (repairable objects, common room entrances and other registered systems).",
        usage: `/${config.command} <status|list <system>|set <system> <key> <value>|delete <system> <key>|clear <system>|commonroom [house] [game|open|closed]|nearby [radius]|resync>`,
        guard: async ({ player }) => await isAdmin(player) || "You do not have permission to manage world state.",
    }, async (context) => {
        const { args, reply } = context;
        const action = (args[0] || "status").toLowerCase();
        if (action === "status") {
            const status = service.status();
            reply(`${status.state}; ${status.entries} entries in ${status.systems.length} system(s): ${status.systems.join(", ") || "none"}; ${status.syncedPlayers} player(s) synced`);
            return;
        }
        if (action === "list") {
            const system = (args[1] || "breakables").toLowerCase();
            if (!service.systems.has(system)) { reply(`unknown system '${system}'`); return; }
            const entries = service.state.list(system);
            reply(`${system}: ${entries.length} entr${entries.length === 1 ? "y" : "ies"}`);
            for (const entry of entries.slice(0, 15)) reply(`  ${entry.key} = ${entry.value}`);
            if (entries.length > 15) reply(`  … ${entries.length - 15} more`);
            return;
        }
        if (action === "set" || action === "delete") {
            const system = (args[1] || "").toLowerCase();
            const key = args[2] || "";
            const value = args.slice(3).join(" ");
            if (!system || !key || (action === "set" && !value)) { reply(context.usage); return; }
            const changed = action === "set" ? await service.state.set(system, key, value, { actor: context.player }) : await service.state.delete(system, key, { actor: context.player });
            reply(`${system}/${key} ${action === "set" ? `-> ${value}` : "deleted"}${changed ? "" : " (no change)"}`);
            return;
        }
        if (action === "clear") {
            const system = (args[1] || "").toLowerCase();
            if (!system) { reply(context.usage); return; }
            reply(`cleared ${await service.state.clear(system, { actor: context.player })} entr(ies) from ${system}`);
            return;
        }
        if (action === "commonroom") { await commonRoomCommand(context); return; }
        if (action === "nearby") {
            context.player.emit("hmp-worldstate:diagnostic", JSON.stringify({ action: "nearby", radius: Number(args[1]) || undefined }));
            reply("listing nearby repairable objects in the client console");
            return;
        }
        if (action === "resync") { reply(`world state re-sent to ${service.state.syncAll()} player(s)`); return; }
        reply(context.usage);
    });
    Events.on("chatCommand", (player: HmpWorldStatePlayer, message: string, command: string, args: string[]) => {
        void router.handle(player, message, command, args);
    });
}

logger.info(`World state loading (breakables ${config.breakables.enabled ? "on" : "off"}, common rooms ${!config.commonRooms.enabled ? "off" : commonRooms.api.available() ? "on" : "unavailable on this host"})`);
