import commandsModule = require("./commands");
import configModule = require("./config");
import repositoryModule = require("./repository");
import schemaModule = require("./schema");
import serviceModule = require("./service");
import screenModule = require("./screen");
import type { DutyEvent, Player, ShopTradeEvent, SwitchRequest } from "./internal";

const { registerCommands } = commandsModule;
const { loadConfig } = configModule;
const { createRepository } = repositoryModule;
const { migrations } = schemaModule;
const { createBusinessService } = serviceModule;
const { createBusinessScreen } = screenModule;
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);

const Hmp = Imports.get("hmp-lib");
const database = Imports.get("hmp-mysql");
const core = Imports.get("hmp-core");
const inventory = Imports.get("hmp-inventory");
const interact = Imports.get("hmp-interact");
const ui = Imports.get("hmp-ui");
const banking = Imports.get("hmp-banking");
const shops = Imports.get("hmp-shops");
const jobs = Imports.get("hmp-jobs");
const logger = Hmp.logger.create("hmp-business");
const config = loadConfig(Hmp);
const repository = createRepository(database);
const business = createBusinessService({ repository, core, inventory, interact, ui, banking, shops, jobs, lib: Hmp, events: Events, logger, migrations, config });
const screen = createBusinessScreen({ service: business, core, inventory, banking, jobs, prices: config.prices, adminGroups: config.commands.adminGroups, logger });
const screenActions = Hmp.rateLimit.create<number>({ limit: 8, windowMs: 2000 });

for (const name of ["businesses", "shops", "offers", "stock", "books", "ui", "audit", "status"] as const) Exports.register(name, business[name]);

Events.on("hmp:jobs:duty", (event: DutyEvent) => { business.onDuty(event); screen.refreshAll(); });
Events.on("hmp:shop:purchased", (event: ShopTradeEvent) => {
    business.onPurchased(event)
        .then(() => screen.refreshAll())
        .catch((error) => logger.warn(`Purchase listener failed: ${messageOf(error)}`));
});
Events.on("hmp:shop:sold", (event: ShopTradeEvent) => { business.onSold(event); screen.refreshAll(); });
Events.on("playerDisconnect", (player: Player) => { screen.disconnect(player); business.disconnect(player); });
Events.on("hmp:character:may-switch", (request: SwitchRequest) => business.maySwitch(request));
function sendError(player: Player, error: unknown): void {
    try { player.emit("hmp-business:error", JSON.stringify({ message: messageOf(error) })); } catch (_) { /* left */ }
}
Events.onClient("hmp-business:ready", () => undefined);
Events.onClient("hmp-business:close", (player: Player) => screen.hide(player));
Events.onClient("hmp-business:refresh", (player: Player) => { if (screenActions.allow(player.id)) screen.refresh(player).catch((error) => sendError(player, error)); });
Events.onClient("hmp-business:action", (player: Player, raw: unknown) => {
    if (!screenActions.allow(player.id)) { player.emit("hmp-business:error", JSON.stringify({ message: "Please slow down." })); return; }
    let payload: unknown = raw;
    if (typeof raw === "string") { try { payload = JSON.parse(raw) as unknown; } catch (_) { payload = {}; } }
    void screen.perform(player, payload).catch((error) => {
        logger.warn(`Screen action failed: ${messageOf(error)}`);
        sendError(player, error);
    });
});
Events.on("resourceStop", (name?: string) => {
    if (!name || name === "hmp-business") business.stop().catch((error) => logger.error(`Shutdown failed: ${messageOf(error)}`));
});

if (config.commands.enabled) {
    const router = Hmp.command.createRouter({ logger, prefix: "[business]" });
    registerCommands({ router, service: business, core, config: config.commands, logger, open: screen.show });
    Events.on("chatCommand", router.handle);
}

Events.on("resourceStart", async (name?: string) => {
    if (name && name !== "hmp-business") { business.onResourceStart(name); return; }
    try {
        await business.start();
    } catch (error) {
        logger.error("Start failed, the next call will retry: " + messageOf(error));
        return;
    }
    logger.info("Businesses, counters, offers and the management ledger ready");
});
