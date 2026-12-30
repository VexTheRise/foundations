import configModule = require("./config");
import serviceModule = require("./service");
import type { HmpLibServer } from "../../hmp-lib/types";
import type { HmpWorldPlayer } from "../types";
import type { NativeSanctuaryStations, NativeWorld } from "./internal";

declare const World: NativeWorld;
declare const Sanctuary: Partial<HogwartsMpServerSanctuaryStations> | undefined;

const { loadConfig } = configModule;
const { createWorldService } = serviceModule;
const Hmp = Imports.get<HmpLibServer<HmpWorldPlayer>>("hmp-lib");
const logger = Hmp.logger.create("hmp-world");
const config = loadConfig(Hmp);
const world = createWorldService({
    config,
    native: World,
    sanctuary: typeof Sanctuary !== "undefined" && typeof Sanctuary.setNativeStations === "function" ? Sanctuary as NativeSanctuaryStations : null,
    events: Events,
    players: () => PlayerManager.getAll() as HmpWorldPlayer[],
});

Exports.register("environment", world.environment);
Exports.register("policy", world.policy);
Exports.register("status", world.status);

const readies = Hmp.rateLimit.create<number>({ limit: 3, windowMs: 10_000 });
let stopped = false;

Events.onClient("hmp-world:ready", (player: HmpWorldPlayer) => {
    if (!stopped && readies.allow(Number(player.id))) world.clientReady(player);
});
Events.on("worldReady", (player: HmpWorldPlayer) => {
    if (!stopped) world.policy.sync(player);
});
Events.on("hmp:character:loaded", (payload: unknown) => {
    if (stopped) return;
    const session = payload && typeof payload === "object" && "session" in payload ? payload.session : null;
    const player = session && typeof session === "object" && "player" in session ? session.player as HmpWorldPlayer : null;
    if (player) world.policy.sync(player);
});
Events.on("playerConnect", (player: HmpWorldPlayer) => world.connect(player));
Events.on("playerDisconnect", (player: HmpWorldPlayer) => {
    readies.reset(Number(player.id));
    world.disconnect(player);
});
Events.on("resourceStop", (name?: string) => {
    if (!name || name === "hmp-world") {
        stopped = true;
        readies.clear();
        world.stop();
    }
});

const policy = world.policy.current();
logger.info(`World ready: ${config.environment.weather}, ${String(config.environment.time.hour).padStart(2, "0")}:${String(config.environment.time.minute).padStart(2, "0")}, boundaries ${policy.removeBoundaryVolumes ? "removed" : "preserved"}, encounters ${policy.encounters}`);
