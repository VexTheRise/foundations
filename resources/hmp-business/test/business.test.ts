import assert = require("node:assert");
import { test } from "node:test";
import configModule = require("../server/config");
import commandsModule = require("../server/commands");
import normalizeModule = require("../shared/normalize");
import serviceModule = require("../server/service");
import screenModule = require("../server/screen");
import shopRepository = require("../../hmp-shops/server/repository");
import shopService = require("../../hmp-shops/server/service");
import type { HmpMySQLTransaction } from "../../hmp-mysql/types";
import type { HmpShopCurrencyProvider, HmpShopDefinition } from "../../hmp-shops/types";
import type { HmpBusiness, HmpBusinessAuditEntry, HmpBusinessOffer, HmpBusinessShop } from "../types";
import type { AuditDraft, BusinessRepository, BusinessService, CommandConfig, Core, Logger, Player, SeedBusiness } from "../server/internal";
import type { HmpCommandContext, HmpCommandRouter } from "../../hmp-lib/types";

const { normalizeConfig } = configModule;
const { registerCommands } = commandsModule;
const { normalizeBusiness, normalizeShop, normalizeOffer, shopKey } = normalizeModule;
const { createBusinessService, compactReference } = serviceModule;
const { createBusinessScreen } = screenModule;

test("opens the business console from the bare command while keeping fallbacks administrator-only", async () => {
    let guard: ((context: HmpCommandContext<Player>) => unknown) | null = null;
    let handler: ((context: HmpCommandContext<Player>) => unknown) | null = null;
    const router = {
        register(_name: string, options: { guard: (context: HmpCommandContext<Player>) => unknown }, callback: (context: HmpCommandContext<Player>) => unknown) {
            guard = options.guard;
            handler = callback;
            return () => true;
        },
    } as unknown as HmpCommandRouter<Player>;
    const player = { id: 77, nickname: "Manager", position: { x: 0, y: 0, z: 0 } } as unknown as Player;
    const opened: Array<string | undefined> = [];
    const service = { businesses: { managed: async () => [{ id: "pippins" }] } } as unknown as BusinessService;
    const core = { groups: { staff: async () => false } } as unknown as Core;
    const config = { enabled: true, command: "business", adminGroups: [{ key: "admin", minimumGrade: 1 }] } as CommandConfig;
    const logger = { info() {}, warn() {}, error() {} } as Logger;
    registerCommands({ router, service, core, config, logger, open: async (_player, businessId) => { opened.push(businessId); return true; } });
    const context = { player, args: [], command: "business", invokedAs: "business", message: "/business", usage: "/business [action]", reply: () => true } as unknown as HmpCommandContext<Player>;
    assert.strictEqual(await guard!(context), true);
    await handler!(context);
    assert.deepStrictEqual(opened, [undefined]);
    assert.strictEqual(await guard!({ ...context, args: ["list"] }), "You are not allowed to administer businesses.");
});

const COUNTER = { x: 1000, y: 2000, z: 300 };
const JOB = { id: "pippins", resource: "hmp-hogsmeade", label: "J. Pippin's Potions", group: "job:pippins", grades: [], banking: { organizationId: "pippins", currency: "galleons" } };

function setup(overrides: { houseCutPercent?: number; jobRegistered?: boolean; buybacks?: boolean; businesses?: SeedBusiness[] } = {}) {
    let clock = 1_000_000;
    let nextAuditId = 1;
    const josh = { id: 7, nickname: "Josh", position: { x: 0, y: 0, z: 0 }, emit() {}, teleport: () => 0 } as unknown as Player;
    const clerk = { id: 8, nickname: "Clerk", position: { x: 1050, y: 2000, z: 300 }, emit() {}, teleport: () => 0 } as unknown as Player;
    const customer = { id: 9, nickname: "Customer", position: { x: 0, y: 0, z: 0 }, emit() {}, teleport: () => 0 } as unknown as Player;
    const players = new Map<number, Player>([[7, josh], [8, clerk], [9, customer]]);
    const characterOf = (player: Player | number) => ({ 7: 12, 8: 13, 9: 14 } as Record<number, number>)[typeof player === "number" ? player : player.id];
    const managers = new Set<number>([12]);
    const permissions = { has: async (target: Player | number, permission: string, jobId: string) => permission === "shop.manage" && jobId === "pippins" && managers.has(typeof target === "number" ? target : characterOf(target)) };
    const staff = new Set<number>([12, 13]);
    const duties: Array<{ playerId: number; characterId: number; jobId: string; since: Date }> = [];
    let jobRegistered = overrides.jobRegistered !== false;

    const businesses = new Map<string, HmpBusiness>();
    const shopRows = new Map<string, HmpBusinessShop>();
    const offerRows = new Map<string, HmpBusinessOffer>();
    const audits: HmpBusinessAuditEntry[] = [];
    const repository: BusinessRepository = {
        async migrate() {},
        async loadAll() { return { businesses: [...businesses.values()], shops: [...shopRows.values()], offers: [...offerRows.values()] }; },
        async createBusiness(values) {
            if (businesses.has(values.id)) return null;
            const business = { ...values, createdAt: new Date(clock), updatedAt: new Date(clock) };
            businesses.set(values.id, business);
            return business;
        },
        async updateBusiness(values) {
            const business = { ...businesses.get(values.id)!, ...values, updatedAt: new Date(clock) };
            businesses.set(values.id, business);
            return business;
        },
        async deleteBusiness(id) {
            const existed = businesses.delete(id);
            for (const key of [...shopRows.keys()]) if (key.startsWith(`${id}/`)) shopRows.delete(key);
            for (const key of [...offerRows.keys()]) if (key.startsWith(`${id}/`)) offerRows.delete(key);
            return existed;
        },
        async saveShop(shop) { shopRows.set(`${shop.businessId}/${shop.id}`, shop); },
        async deleteShop(businessId, shopId) {
            for (const key of [...offerRows.keys()]) if (key.startsWith(`${businessId}/${shopId}/`)) offerRows.delete(key);
            return shopRows.delete(`${businessId}/${shopId}`);
        },
        async saveOffer(offer, seedStock) {
            await seedStock?.({} as never);
            offerRows.set(`${offer.businessId}/${offer.shopId}/${offer.id}`, offer);
        },
        async audit(draft: AuditDraft) {
            const entry: HmpBusinessAuditEntry = { id: nextAuditId++, businessId: draft.businessId, shopId: draft.shopId ?? null, offerId: draft.offerId ?? null, action: draft.action, actorCharacterId: draft.actorCharacterId ?? null, before: draft.before ?? null, after: draft.after ?? null, reason: draft.reason || "", createdAt: new Date(clock) };
            audits.push(entry);
            return entry;
        },
        async history(businessId, limit) { return audits.filter((entry) => entry.businessId === businessId).slice(-limit).reverse(); },
    };

    const registrations = new Map<string, HmpShopDefinition<Player>>();
    const currencies = new Map<string, HmpShopCurrencyProvider<Player>>();
    const stocks = new Map<string, number>();
    let failAdjust = 0;
    const shops = {
        shops: {
            register(definition: HmpShopDefinition<Player>) {
                registrations.set(definition.id, definition);
                return () => registrations.get(definition.id) === definition && registrations.delete(definition.id);
            },
        },
        currencies: {
            register(provider: HmpShopCurrencyProvider<Player>) {
                currencies.set(provider.id, provider);
                return () => currencies.get(provider.id) === provider && currencies.delete(provider.id);
            },
            get: (id: string) => currencies.get(id) || null,
        },
        stock: {
            async get(shopId: string, offerId: string) { return stocks.get(`${shopId}:${offerId}`) ?? null; },
            async set(shopId: string, offerId: string, quantity: number) { stocks.set(`${shopId}:${offerId}`, quantity); return quantity; },
            async adjust(shopId: string, offerId: string, delta: number) {
                if (failAdjust > 0) { failAdjust--; throw new Error("shelf is unavailable"); }
                const key = `${shopId}:${offerId}`;
                const next = (stocks.get(key) ?? 0) + delta;
                if (next < 0) throw Object.assign(new Error("shop stock is unavailable or would become negative"), { code: "HMP_SHOP_STOCK" });
                stocks.set(key, next);
                return next;
            },
        },
    };

    const balances = new Map<string, number>([["personal:12", 100], ["personal:13", 0], ["personal:14", 50], ["org:pippins", 200], ["org:treasury", 0]]);
    const transfers = new Map<string, { from: string; to: string; amount: number }>();
    const organizations = new Map<string, { id: string; currency: string }>([["pippins", { id: "pippins", currency: "galleons" }], ["treasury", { id: "treasury", currency: "galleons" }]]);
    const accountFor = (key: string, currency = "galleons") => ({ id: [...balances.keys()].indexOf(key) + 1, number: key, type: key.startsWith("org:") ? "organization" : "personal", characterId: null, organizationId: null, label: key, currency, balance: balances.get(key) ?? 0, status: "active", createdAt: new Date(0), updatedAt: new Date(0), key });
    const banking = {
        accounts: {
            async personal(target: Player | number, currency = "galleons") { return accountFor(`personal:${typeof target === "number" ? target : characterOf(target)}`, currency); },
            async organization(id: string) { return organizations.has(id) ? accountFor(`org:${id}`, organizations.get(id)!.currency) : null; },
        },
        organizations: { get: (id: string) => organizations.get(id) || null, register(definition: { id: string; currency?: string }) { organizations.set(definition.id, { id: definition.id, currency: definition.currency || "galleons" }); return () => organizations.delete(definition.id); } },
        currencies: { get: (id: string) => id === "galleons" ? { id, resource: "hmp-banking", label: "Galleons", symbol: "Ⓖ" } : null },
        transactions: {
            async transfer(from: { key: string }, to: { key: string }, amount: number, options: { reference?: string }) {
                const reference = options.reference || `auto:${transfers.size}`;
                if (transfers.has(reference)) return { status: "completed", reference };
                if ((balances.get(from.key) ?? 0) < amount) throw Object.assign(new Error("Insufficient funds."), { code: "HMP_BANK_FUNDS" });
                balances.set(from.key, (balances.get(from.key) ?? 0) - amount);
                balances.set(to.key, (balances.get(to.key) ?? 0) + amount);
                transfers.set(reference, { from: from.key, to: to.key, amount });
                return { status: "completed", reference };
            },
        },
    };

    const counts = new Map<string, number>([["native:wiggenweld_potion", 3], ["native:edurus_potion", 0]]);
    const customItems = new Set<string>();
    const logs: string[] = [];
    const failAdds = new Map<string, number>();
    const inventory = {
        items: { get: (name: string) => ({
            "native:wiggenweld_potion": { name, label: "Wiggenweld Potion" },
            "native:edurus_potion": { name, label: "Edurus Potion", referenceValue: 30 },
            "native:horklump_juice": { name, label: "Horklump Juice" },
        } as Record<string, unknown>)[name] || (customItems.has(name) ? { name, label: name } : null) },
        inventory: {
            async count(_player: Player, name: string) { return counts.get(name) || 0; },
            async has(_player: Player, name: string, amount = 1) { return (counts.get(name) || 0) >= amount; },
            async add(_player: Player, name: string, amount = 1) {
                const failures = failAdds.get(name) || 0;
                if (failures > 0) { failAdds.set(name, failures - 1); throw new Error(`failed to add ${name}`); }
                counts.set(name, (counts.get(name) || 0) + amount);
                return amount;
            },
            async remove(_player: Player, name: string, amount = 1) {
                const current = counts.get(name) || 0;
                if (current < amount) throw new Error(`not enough ${name}`);
                counts.set(name, current - amount);
                return amount;
            },
        },
    };

    const interactions = new Map<string, { id: string; handler?: (context: { player: Player }) => unknown }>();
    const notifications: Array<{ description: string; tone?: string }> = [];
    const menus: Array<{ title: string; options: Array<{ id: string }> }> = [];
    const inputs: unknown[] = [];
    const alerts: unknown[] = [];
    const contextChoices: Array<string | null> = [];
    const inputChoices: Array<Record<string, string | number | boolean> | null> = [];
    const alertChoices: Array<"confirm" | "cancel" | null> = [];
    const emitted: Array<{ name: string; payload: unknown }> = [];

    const service = createBusinessService({
        repository,
        core: { characters: { active: (player: Player) => ({ id: characterOf(player) }) }, groups: { has: async (player: Player, key: string) => key === "job:pippins" && staff.has(characterOf(player)) } } as never,
        inventory: inventory as never,
        interact: { register(definition: { id: string }) { interactions.set(definition.id, definition); return () => interactions.delete(definition.id); } } as never,
        ui: {
            notify(_player: Player, value: { description: string }) { notifications.push(value); return true; },
            async context(_player: Player, value: { title: string; options: Array<{ id: string }> }) { menus.push(value); return contextChoices.shift() ?? null; },
            async input(_player: Player, value: unknown) { inputs.push(value); return inputChoices.shift() ?? null; },
            async alert(_player: Player, value: unknown) { alerts.push(value); return alertChoices.shift() ?? null; },
            close: () => true,
        } as never,
        banking: banking as never,
        shops: shops as never,
        jobs: {
            jobs: { get: (id: string) => jobRegistered && id === "pippins" ? JOB : null },
            permissions,
            duty: { list: (jobId?: string) => duties.filter((duty) => !jobId || duty.jobId === jobId), toggle: async (player: Player, jobId: string) => ({ playerId: player.id, jobId }) },
        } as never,
        lib: {
            player: { byId: (id: number | string) => players.get(Number(id)) || null },
            position: { within: (left: { position?: { x: number; y: number; z: number }; x?: number }, right: { x: number; y: number; z: number }, radius: number) => {
                const point = "position" in left && left.position ? left.position : left as { x: number; y: number; z: number };
                return Math.hypot(point.x - right.x, point.y - right.y, point.z - right.z) <= radius;
            } },
        } as never,
        events: { emit(name, payload) { emitted.push({ name, payload }); } },
        logger: { info: () => true, warn: (message: string) => { logs.push(`warn ${message}`); return true; }, error: (message: string) => { logs.push(`error ${message}`); return true; } } as never,
        migrations: [],
        config: { businesses: overrides.businesses ?? [], prices: { floor: 1, ceiling: 100000, ceilings: {}, buybacks: { enabled: overrides.buybacks === true, maxRatio: 0.5, referenceValues: { "native:wiggenweld_potion": 20 } } }, houseCut: { percent: overrides.houseCutPercent ?? 0, organizationId: "treasury", label: "Treasury", currency: "galleons" } },
        now: () => clock,
        today: () => "2026-09-05",
    });

    return {
        service, repository, josh, clerk, customer, audits, registrations, currencies, stocks, balances, transfers, counts, interactions, notifications, menus, inputs, alerts, emitted,
        contextChoices, inputChoices, alertChoices, duties, customItems, logs, permissions, shopRows, offerRows,
        failAdd(name: string, times = 1) { failAdds.set(name, times); },
        failAdjustOnce() { failAdjust = 1; },
        shopStock: shops.stock,
        registerJob(value: boolean) { jobRegistered = value; },
        clockIn(player: Player) { duties.push({ playerId: player.id, characterId: characterOf(player), jobId: "pippins", since: new Date(clock) }); service.onDuty({ player, job: JOB, onDuty: true }); },
        clockOut(player: Player) { const index = duties.findIndex((duty) => duty.playerId === player.id); if (index >= 0) duties.splice(index, 1); service.onDuty({ player, job: JOB, onDuty: false }); },
        advance(ms: number) { clock += ms; },
    };
}

async function pippins(state: ReturnType<typeof setup>, staffing: "always" | "staffed" | "kiosk" = "always") {
    await state.service.start();
    await state.service.businesses.create({ id: "pippins", jobId: "pippins", label: "J. Pippin's Potions" });
    await state.service.shops.add("pippins", { id: "hogsmeade", label: "Hogsmeade counter", position: COUNTER, areaId: "Overland", radius: 300, staffRadius: 500, vendor: { characterId: "PercivalPippin", yaw: 30 }, staffing, dutyPoint: { x: 1100, y: 2000, z: 300 } });
    await state.service.offers.set("pippins", "hogsmeade", { id: "wiggenweld", item: "native:wiggenweld_potion", buyPrice: 25, buybackRatio: 0.4, maxQuantity: 6, stock: 5 });
}

function consoleFor(state: ReturnType<typeof setup>) {
    return createBusinessScreen({
        service: state.service,
        core: { characters: { active: () => ({ id: 12 }) }, groups: { staff: async () => false } } as never,
        inventory: { items: { list: () => [] } } as never,
        banking: { currencies: { get: () => null, list: () => [] } } as never,
        jobs: { jobs: { get: () => null, list: () => [] }, employment: { employees: async () => [] }, duty: { list: () => [] } } as never,
        prices: { floor: 1, ceiling: 100000, ceilings: {}, buybacks: { enabled: false, maxRatio: 0.5, referenceValues: {} } },
        adminGroups: [],
        logger: { info() {}, warn() {}, error() {} } as never,
    });
}

const key = shopKey("pippins", "hogsmeade");

test("a failed initial stock write leaves the offer new on retry", async () => {
    const state = setup();
    await pippins(state);
    const input = { id: "batch", item: "native:wiggenweld_potion", buyPrice: 20, stock: 9 };
    const add = () => state.service.offers.set("pippins", "hogsmeade", input);
    const set = state.shopStock.set;
    state.shopStock.set = async () => { throw new Error("shelf is unavailable"); };
    await assert.rejects(add(), /shelf is unavailable/);
    assert.strictEqual(state.service.offers.get("pippins", "hogsmeade", input.id), null);
    assert.strictEqual(state.offerRows.has("pippins/hogsmeade/batch"), false);

    state.shopStock.set = set;
    await add();
    assert.strictEqual(state.offerRows.has("pippins/hogsmeade/batch"), true);
    assert.strictEqual(state.stocks.get(`${key}:batch`), 9);
    assert.strictEqual(state.audits.at(-1)!.action, "offer.add");
    await state.service.stock.set("pippins", "hogsmeade", input.id, 4);
    await add();
    assert.strictEqual(state.stocks.get(`${key}:batch`), 4, "editing does not refill sold stock");
});

test("normalizes businesses, counters and offers within price bounds", () => {
    assert.deepStrictEqual(normalizeBusiness({ id: "pippins", jobId: "pippins" }), { id: "pippins", jobId: "pippins", label: "pippins", currency: "galleons", enabled: true });
    assert.throws(() => normalizeBusiness({ id: "a-very-long-business-identifier", jobId: "pippins" }), /business id is invalid/);
    const shop = normalizeShop("pippins", { id: "stall", position: COUNTER, staffing: "STAFFED" as never, vendor: { characterId: "PercivalPippin" } });
    assert.strictEqual(shop.staffing, "staffed");
    assert.strictEqual(shop.staffRadius, 1000);
    assert.strictEqual(shop.dutyPoint, null);
    assert.deepStrictEqual(shop.vendor, { characterId: "PercivalPippin", yaw: undefined, label: undefined });
    assert.throws(() => normalizeShop("pippins", { id: "stall", position: { x: Number.NaN, y: 0, z: 0 } }), /finite position/);
    assert.throws(() => normalizeShop("pippins", { id: "stall", position: COUNTER, staffing: "sometimes" as never }), /staffing policy/);
    const bounds = { floor: 1, ceiling: 500 };
    const { offer, stock } = normalizeOffer("pippins", "stall", { id: "wiggenweld", item: "native:wiggenweld_potion", buyPrice: 25, stock: 12 }, bounds);
    assert.strictEqual(offer.sellPrice, undefined);
    assert.strictEqual(stock, 12);
    assert.throws(() => normalizeOffer("pippins", "stall", { id: "free", item: "native:wiggenweld_potion", buyPrice: 0 }, bounds), /between 1 and 500/);
    assert.throws(() => normalizeOffer("pippins", "stall", { id: "dear", item: "native:wiggenweld_potion", buyPrice: 501 }, bounds), /between 1 and 500/);
    assert.throws(() => normalizeOffer("pippins", "stall", { id: "none", item: "native:wiggenweld_potion" }, bounds), /buy price or a sell price/);
    assert.throws(() => normalizeOffer("pippins", "stall", { id: "both", item: "native:wiggenweld_potion", buyPrice: 5, sellPrice: 3 }, bounds), /beside a buy price/);
    assert.throws(() => normalizeOffer("pippins", "stall", { id: "ratio", item: "native:wiggenweld_potion", buyPrice: 5, buybackRatio: 1.5 }, bounds), /between 0 and 1/);
    assert.strictEqual(normalizeOffer("pippins", "stall", { id: "ratio", item: "native:wiggenweld_potion", buyPrice: 5, buybackRatio: 0.3333 }, bounds).offer.buybackRatio, 0.333);
    assert.strictEqual(normalizeOffer("pippins", "stall", { id: "pawn", item: "native:wiggenweld_potion", sellPrice: 3 }, bounds).offer.buyPrice, undefined);
    assert.strictEqual(shopKey("pippins", "stall"), "business:pippins:stall");
    assert.ok(compactReference("bizd", "x".repeat(200)).length <= 96);
    assert.strictEqual(compactReference("bizd", "shop:7:abc"), "bizd:shop:7:abc");
});

test("normalizes data-declared businesses and rejects malformed entries", () => {
    const config = normalizeConfig({
        prices: { floor: 1, ceiling: 5000, ceilings: { galleons: 900 } },
        houseCut: { percent: 5 },
        businesses: [{ id: "pippins", jobId: "pippins", shops: [{ id: "hogsmeade", position: COUNTER, offers: [{ id: "wiggenweld", item: "native:wiggenweld_potion", buyPrice: 25, stock: 12 }] }] }],
    });
    assert.strictEqual(config.prices.ceilings.galleons, 900);
    assert.strictEqual(config.houseCut.percent, 5);
    assert.strictEqual(config.houseCut.organizationId, "treasury");
    assert.strictEqual(config.commands.command, "business");
    assert.deepStrictEqual(config.prices.buybacks, { enabled: false, maxRatio: 0.5, referenceValues: {} });
    assert.deepStrictEqual(normalizeConfig({ prices: { buybacks: { enabled: true, maxRatio: 0.25, referenceValues: { "native:wiggenweld_potion": 20.7 } } } }).prices.buybacks, { enabled: true, maxRatio: 0.25, referenceValues: { "native:wiggenweld_potion": 20 } });
    assert.throws(() => normalizeConfig({ prices: { buybacks: { maxRatio: 2 } } }), /between 0 and 1/);
    assert.throws(() => normalizeConfig({ prices: { buybacks: { referenceValues: { potion: 0 } } } }), /positive number/);
    assert.deepStrictEqual(config.commands.adminGroups, [{ key: "admin", minimumGrade: 1 }]);
    assert.strictEqual(config.businesses[0].shops[0].offers[0].stock, 12);
    assert.deepStrictEqual(normalizeConfig({}).businesses, []);
    assert.throws(() => normalizeConfig({ businesses: {} }), /must be an array/);
    assert.throws(() => normalizeConfig({ businesses: [{ id: "pippins", jobId: "pippins", shops: [{ id: "a", position: COUNTER, offers: [{ id: "w", item: "x", buyPrice: 5000 }] }] }], prices: { ceilings: { galleons: 900 } } }), /between 1 and 900/);
    assert.throws(() => normalizeConfig({ businesses: [{ id: "pippins", jobId: "pippins" }, { id: "pippins", jobId: "pippins" }] }), /twice/);
});

test("registers counters with hmp-shops under the business id, bound to the job group and till", async () => {
    const state = setup();
    await pippins(state);
    const registered = state.registrations.get(key)!;
    assert.ok(registered, "counter is registered with hmp-shops");
    assert.strictEqual(registered.resource, "hmp-business");
    assert.strictEqual(registered.currency, "business:pippins");
    assert.strictEqual(registered.offers[0].stock, 0);
    assert.strictEqual(registered.offers[0].buyPrice, 25);
    assert.strictEqual(state.stocks.get(`${key}:wiggenweld`), 5);
    assert.deepStrictEqual(registered.interaction?.character, { characterId: "PercivalPippin", yaw: 30, label: undefined });
    assert.ok(state.currencies.has("business:pippins"));
    assert.ok(state.interactions.has("business:pippins:hogsmeade:duty"));
    assert.strictEqual(registered.offers[0].sellPrice, undefined, "buybacks are off by default");
    assert.strictEqual(registered.offers[0].requirements, undefined);
    assert.strictEqual(state.service.offers.buybackPrice("pippins", "hogsmeade", "wiggenweld"), null);
    assert.strictEqual(state.service.shops.shopId("pippins", "hogsmeade"), key);
    assert.deepStrictEqual(state.audits.map((entry) => entry.action), ["business.create", "shop.add", "offer.add"]);
    assert.strictEqual(state.service.status().liveShops, 1);
});

test("waits for the job to register before publishing a counter", async () => {
    const state = setup({ jobRegistered: false });
    await pippins(state);
    assert.strictEqual(state.registrations.has(key), false);
    assert.strictEqual(state.service.status().liveShops, 0);
    state.registerJob(true);
    state.service.onResourceStart("hmp-hogsmeade");
    assert.strictEqual(state.registrations.has(key), true);
    assert.strictEqual(state.service.status().liveShops, 1);
});

test("staffed counters refuse customers and swap the vendor body for on-duty staff", async () => {
    const state = setup();
    await pippins(state, "staffed");
    const closed = state.registrations.get(key)!;
    assert.ok(closed.interaction?.character, "vendor body stands in while nobody is on duty");
    assert.strictEqual(await closed.requirements!.allow!({ player: state.customer, character: { id: 14 }, shop: closed, offer: null, direction: null }), "Nobody is at the counter.");
    assert.strictEqual(state.service.shops.isStaffed("pippins", "hogsmeade"), false);

    state.clockIn(state.clerk);
    const open = state.registrations.get(key)!;
    assert.notStrictEqual(open, closed, "duty change re-registers the counter");
    assert.strictEqual(open.interaction?.character, undefined);
    assert.strictEqual(await open.requirements!.allow!({ player: state.customer, character: { id: 14 }, shop: open, offer: null, direction: null }), true);
    assert.strictEqual(state.service.shops.isStaffed("pippins", "hogsmeade"), true);

    state.clockOut(state.clerk);
    assert.ok(state.registrations.get(key)!.interaction?.character, "vendor body returns when staff clock out");

    state.clockIn(state.josh);
    assert.ok(state.registrations.get(key)!.interaction?.character, "an on-duty employee far from the counter does not staff it");
});

test("enforces shop.manage, administrator-only placement and price bounds, and audits price changes", async () => {
    const state = setup();
    await pippins(state);
    await assert.rejects(state.service.offers.setPrices("pippins", "hogsmeade", "wiggenweld", { buyPrice: 30 }, { actor: state.clerk }), /cannot manage/);
    await assert.rejects(state.service.offers.setPrices("pippins", "hogsmeade", "wiggenweld", { buyPrice: 0 }, { actor: state.josh }), /between 1 and 100000/);
    const updated = await state.service.offers.setPrices("pippins", "hogsmeade", "wiggenweld", { buyPrice: 30 }, { actor: state.josh, reason: "Winter prices" });
    assert.strictEqual(updated.buyPrice, 30);
    assert.strictEqual(updated.sellPrice, undefined);
    const entry = state.audits.at(-1)!;
    assert.strictEqual(entry.action, "offer.price");
    assert.strictEqual(entry.actorCharacterId, 12);
    assert.strictEqual(entry.reason, "Winter prices");
    assert.strictEqual((entry.before as { buyPrice: number }).buyPrice, 25);
    assert.strictEqual(state.registrations.get(key)!.offers[0].buyPrice, 30);
    assert.strictEqual(state.registrations.get(key)!.offers[0].requirements, undefined);

    await assert.rejects(state.service.shops.add("pippins", { id: "stall", position: COUNTER }, { actor: state.josh }), /administrator/);
    await assert.rejects(state.service.shops.update("pippins", "hogsmeade", { position: { x: 0, y: 0, z: 0 } }, { actor: state.josh }), /Moving a counter needs an administrator/);
    await assert.rejects(state.service.offers.set("pippins", "hogsmeade", { id: "edurus", item: "native:edurus_potion", buyPrice: 40, unlimited: true }, { actor: state.josh }), /unlimited/);
    await assert.rejects(state.service.offers.set("pippins", "hogsmeade", { id: "brooms", item: "native:broom", buyPrice: 40 }, { actor: state.josh }), /does not exist/);
    await assert.rejects(state.service.stock.set("pippins", "hogsmeade", "wiggenweld", 99, { actor: state.josh }), /administrator/);
    await assert.rejects(state.service.businesses.create({ id: "rival", jobId: "pippins" }, { actor: state.josh }), /administrator/);
    const admin = await state.service.shops.add("pippins", { id: "stall", position: { x: 0, y: 0, z: 0 } }, { actor: state.josh, admin: true });
    assert.strictEqual(state.audits.at(-1)!.actorCharacterId, 12);
    assert.strictEqual(admin.id, "stall");
    const closed = await state.service.shops.update("pippins", "hogsmeade", { enabled: false }, { actor: state.josh });
    assert.strictEqual(closed.enabled, false);
    assert.strictEqual(state.audits.at(-1)!.action, "shop.close");
    assert.strictEqual(state.registrations.has(key), false);
    await state.service.shops.update("pippins", "hogsmeade", { enabled: true, staffing: "kiosk" }, { actor: state.josh });
    assert.strictEqual(state.registrations.get(key)!.interaction?.character, undefined, "kiosks never show a vendor body");
    assert.deepStrictEqual((await state.service.businesses.managed(state.josh)).map((business) => business.id), ["pippins"]);
    assert.deepStrictEqual(await state.service.businesses.managed(state.clerk), []);
});

test("keeps an administrator's unlimited offer unlimited when a manager edits it", async () => {
    const state = setup();
    await pippins(state);
    await state.service.offers.set("pippins", "hogsmeade", { id: "edurus", item: "native:edurus_potion", buyPrice: 40, unlimited: true }, { actor: state.josh, admin: true });
    const repriced = await state.service.offers.setPrices("pippins", "hogsmeade", "edurus", { buyPrice: 45 }, { actor: state.josh });
    assert.strictEqual(repriced.buyPrice, 45);
    assert.strictEqual(repriced.unlimited, true);

    const errors: string[] = [];
    const manager = { ...state.josh, emit: (name: string, payload: string) => { if (name === "hmp-business:error") errors.push(JSON.parse(payload).message); } } as Player;
    const screen = consoleFor(state);
    assert.strictEqual(await screen.show(manager), true);
    assert.strictEqual(await screen.perform(manager, { action: "set-offer", shopId: "hogsmeade", offerId: "edurus", buyPrice: 50, buybackRatio: null, maxQuantity: 10 }), true, errors.join("; "));
    assert.strictEqual(state.service.offers.get("pippins", "hogsmeade", "edurus")!.unlimited, true);
    assert.strictEqual(state.service.offers.get("pippins", "hogsmeade", "edurus")!.buyPrice, 50);

    assert.strictEqual(await screen.perform(manager, { action: "set-offer", shopId: "hogsmeade", offerId: "wiggenweld", buyPrice: 26, buybackRatio: 0.4, maxQuantity: 6, unlimited: true }), true, errors.join("; "));
    assert.strictEqual(state.service.offers.get("pippins", "hogsmeade", "wiggenweld")!.unlimited, false);
    await assert.rejects(state.service.offers.set("pippins", "hogsmeade", { id: "wiggenweld", item: "native:wiggenweld_potion", buyPrice: 25, unlimited: true }, { actor: state.josh }), /unlimited/);
});

test("the console keeps what its forms do not send", async () => {
    const state = setup();
    await pippins(state);
    await state.service.shops.update("pippins", "hogsmeade", { description: "Potions on the high street." });
    await state.service.offers.set("pippins", "hogsmeade", { id: "wiggenweld", item: "native:wiggenweld_potion", label: "House Special", buyPrice: 25, buybackRatio: 0.4, maxQuantity: 6 });
    const errors: string[] = [];
    const manager = { ...state.josh, emit: (name: string, payload: string) => { if (name === "hmp-business:error") errors.push(JSON.parse(payload).message); } } as Player;
    const screen = consoleFor(state);
    assert.strictEqual(await screen.show(manager), true);
    const shop = () => state.service.shops.get("pippins", "hogsmeade")!;
    const offer = () => state.service.offers.get("pippins", "hogsmeade", "wiggenweld")!;
    // What client/index.html sends for a counter, and for an offer while buybacks are off.
    const counter = { action: "update-shop", shopId: "hogsmeade", label: "Hogsmeade counter", staffing: "kiosk", vendorCharacterId: "PercivalPippin", vendorLabel: "", vendorYaw: "30", staffRadius: "500", enabled: true };
    const priced = { action: "set-offer", shopId: "hogsmeade", offerId: "wiggenweld", item: "native:wiggenweld_potion", buyPrice: "26", maxQuantity: "6", enabled: true };
    assert.strictEqual(await screen.perform(manager, counter), true, errors.join("; "));
    assert.deepStrictEqual([shop().staffing, shop().description], ["kiosk", "Potions on the high street."]);
    assert.strictEqual(await screen.perform(manager, priced), true, errors.join("; "));
    assert.deepStrictEqual([offer().buyPrice, offer().label, offer().buybackRatio], [26, "House Special", 0.4]);
    // A field that is sent empty is cleared.
    assert.strictEqual(await screen.perform(manager, { ...counter, description: "" }), true, errors.join("; "));
    assert.strictEqual(await screen.perform(manager, { ...priced, label: "", buybackRatio: "" }), true, errors.join("; "));
    assert.deepStrictEqual([shop().description, offer().label, offer().buybackRatio], [undefined, undefined, null]);
});

test("restocks from inventory and compensates a failed shelf write", async () => {
    const state = setup();
    await pippins(state);
    assert.strictEqual(await state.service.stock.restock(state.josh, "pippins", "hogsmeade", "wiggenweld", 2), 7);
    assert.strictEqual(state.counts.get("native:wiggenweld_potion"), 1);
    assert.strictEqual(state.audits.at(-1)!.action, "stock.restock");
    await assert.rejects(state.service.stock.restock(state.josh, "pippins", "hogsmeade", "wiggenweld", 5), /do not carry/);
    await assert.rejects(state.service.stock.restock(state.clerk, "pippins", "hogsmeade", "wiggenweld", 1), /cannot manage/);
    state.failAdjustOnce();
    await assert.rejects(state.service.stock.restock(state.josh, "pippins", "hogsmeade", "wiggenweld", 1), /shelf is unavailable/);
    assert.strictEqual(state.counts.get("native:wiggenweld_potion"), 1, "items return to the inventory when the shelf write fails");
    assert.strictEqual(state.stocks.get(`${key}:wiggenweld`), 7);
});

test("withdraws capped at current stock and compensates a failed inventory grant", async () => {
    const state = setup();
    await pippins(state);
    assert.strictEqual(await state.service.stock.withdraw(state.josh, "pippins", "hogsmeade", "wiggenweld", 10), 0);
    assert.strictEqual(state.counts.get("native:wiggenweld_potion"), 8);
    await assert.rejects(state.service.stock.withdraw(state.josh, "pippins", "hogsmeade", "wiggenweld", 1), /holds no/);
    await state.service.stock.set("pippins", "hogsmeade", "wiggenweld", 4);
    state.failAdd("native:wiggenweld_potion");
    await assert.rejects(state.service.stock.withdraw(state.josh, "pippins", "hogsmeade", "wiggenweld", 2), /failed to add/);
    assert.strictEqual(state.stocks.get(`${key}:wiggenweld`), 4, "stock returns to the shelf when the grant fails");
});

test("transfers stock between counters of one business", async () => {
    const state = setup();
    await pippins(state);
    await state.service.shops.add("pippins", { id: "stall", label: "Courtyard stall", position: { x: 5000, y: 5000, z: 300 } });
    await state.service.offers.set("pippins", "stall", { id: "wiggenweld", item: "native:wiggenweld_potion", buyPrice: 28, stock: 0 }, { actor: state.josh });
    // Run the shops repository against a private copy of the shelves until each transaction commits.
    const totals: number[] = [];
    const repository = shopRepository.createRepository({
        async transaction(work: (tx: HmpMySQLTransaction) => Promise<unknown>) {
            const pending = new Map(state.stocks);
            const result = await work({
                async update(sql: string, [amount, shop, offer]: [number, string, string]) {
                    const id = `${shop}:${offer}`;
                    const stock = pending.get(id);
                    const delta = sql.includes("quantity -") ? -amount : amount;
                    if (stock === undefined || stock + delta < 0) return 0;
                    pending.set(id, stock + delta);
                    return 1;
                },
                async scalar(_sql: string, [shop, offer]: string[]) { return pending.get(`${shop}:${offer}`); },
            } as never);
            for (const [id, stock] of pending) state.stocks.set(id, stock);
            totals.push([...pending.values()].reduce((sum, stock) => sum + stock, 0));
            return result;
        },
    } as never);
    Object.assign(state.shopStock, shopService.createShopsService({ repository } as never).stock);
    assert.deepStrictEqual(await state.service.stock.transfer("pippins", "hogsmeade", "stall", "wiggenweld", 3, { actor: state.josh }), { from: 2, to: 3 });
    assert.deepStrictEqual(totals, [5], "no commit may leave items between counters");
    await assert.rejects(state.service.stock.transfer("pippins", "hogsmeade", "stall", "wiggenweld", 5, { actor: state.josh }), /negative/);
    await assert.rejects(state.service.stock.transfer("pippins", "stall", "hogsmeade", "wiggenweld", 5, { actor: state.josh }), /negative/);
    assert.deepStrictEqual(totals, [5], "neither direction may commit a partial move");
    assert.strictEqual(state.stocks.get(`${key}:wiggenweld`), 2);
    assert.strictEqual(state.stocks.get(`${shopKey("pippins", "stall")}:wiggenweld`), 3);
    await assert.rejects(state.service.stock.transfer("pippins", "hogsmeade", "hogsmeade", "wiggenweld", 1), /two different counters/);
    await assert.rejects(state.service.stock.transfer("pippins", "hogsmeade", "stall", "edurus", 1), /no offer/);
});

test("the till moves money between the buyer and the organization account", async () => {
    const state = setup();
    await pippins(state);
    const till = state.currencies.get("business:pippins")!;
    assert.strictEqual(till.label, "Galleons");
    assert.strictEqual(await till.balance(state.customer), 50);
    const context = { player: state.customer, characterId: 14, shop: state.registrations.get(key)!, offer: state.registrations.get(key)!.offers[0], direction: "buy" as const, reference: "shop:9:abc:wiggenweld:buy" };
    assert.strictEqual(await till.debit(state.customer, 30, context), true);
    assert.strictEqual(state.balances.get("personal:14"), 20);
    assert.strictEqual(state.balances.get("org:pippins"), 230);
    assert.strictEqual(await till.debit(state.customer, 30, { ...context, reference: "shop:9:def:wiggenweld:buy" }), false, "insufficient funds refuse without throwing");
    assert.strictEqual(await till.credit(state.customer, 8, { ...context, direction: "sell", reference: "shop:9:ghi:wiggenweld:sell" }), true);
    assert.strictEqual(state.balances.get("personal:14"), 28);
    assert.strictEqual(state.balances.get("org:pippins"), 222);
    state.balances.set("org:pippins", 0);
    assert.strictEqual(await till.credit(state.customer, 8, { ...context, direction: "sell", reference: "shop:9:jkl:wiggenweld:sell" }), false, "an empty till cannot pay staff");
    assert.strictEqual([...state.transfers.keys()].every((reference) => reference.length <= 96), true);

    state.balances.set("org:pippins", 10);
    const gone = { ...state.customer, id: 99 } as typeof state.customer;
    assert.strictEqual(await till.credit(gone, 10, { ...context, player: gone, reference: "shop:9:mno:wiggenweld:buy" }), true);
    assert.strictEqual(state.balances.get("personal:14"), 38, "the refund did not reach the character who paid");
});

test("takes the house cut once per purchase reference and keeps the books", async () => {
    const state = setup({ houseCutPercent: 10 });
    await pippins(state);
    const shop = { id: key, resource: "hmp-business" };
    await state.service.onPurchased({ player: state.customer, shop, transaction: { reference: "shop:9:one", totalPrice: 30, direction: "buy" } });
    await state.service.onPurchased({ player: state.customer, shop, transaction: { reference: "shop:9:one", totalPrice: 30, direction: "buy" } });
    await state.service.onPurchased({ player: state.customer, shop, transaction: { reference: "shop:9:two", totalPrice: 25, direction: "buy" } });
    await state.service.onPurchased({ player: state.customer, shop: { id: "pippins", resource: "hmp-shops" }, transaction: { reference: "shop:9:other", totalPrice: 100, direction: "buy" } });
    state.service.onSold({ player: state.clerk, shop, transaction: { reference: "shop:8:sell", totalPrice: 8, direction: "sell" } });
    assert.strictEqual(state.balances.get("org:treasury"), 5, "3 + 2 galleons of cut, the replayed reference moves nothing");
    assert.strictEqual(state.balances.get("org:pippins"), 195);
    const books = await state.service.books.summary("pippins", { actor: state.josh });
    assert.strictEqual(books.balance, 195);
    assert.strictEqual(books.day, "2026-09-05");
    assert.deepStrictEqual(books.shops, [{ shopId: "hogsmeade", label: "Hogsmeade counter", purchases: 3, revenue: 85, buybacks: 1, spent: 8 }]);
    await assert.rejects(state.service.books.summary("pippins", { actor: state.clerk }), /cannot manage/);
});

test("retires offers without losing stock and closes a counter that has nothing left to sell", async () => {
    const state = setup();
    await pippins(state);
    const retired = await state.service.offers.retire("pippins", "hogsmeade", "wiggenweld", { actor: state.josh });
    assert.strictEqual(retired.enabled, false);
    assert.strictEqual(state.registrations.has(key), false, "a counter without offers is withdrawn from hmp-shops");
    assert.strictEqual(state.stocks.get(`${key}:wiggenweld`), 5);
    assert.deepStrictEqual(state.service.offers.list("pippins", "hogsmeade").length, 0);
    assert.deepStrictEqual(state.service.offers.list("pippins", "hogsmeade", true).length, 1);
    await state.service.offers.restore("pippins", "hogsmeade", "wiggenweld", { actor: state.josh });
    assert.strictEqual(state.registrations.get(key)!.offers.length, 1);
    assert.deepStrictEqual(state.audits.slice(-2).map((entry) => entry.action), ["offer.retire", "offer.restore"]);
});

test("drives the management menu to set prices and restock", async () => {
    const state = setup();
    await pippins(state);
    state.contextChoices.push("prices", "wiggenweld");
    state.inputChoices.push({ buyPrice: 32, reason: "" });
    const updated = await state.service.ui.manage(state.josh) as HmpBusinessOffer;
    assert.strictEqual(updated.buyPrice, 32);
    assert.strictEqual(updated.sellPrice, undefined);
    assert.strictEqual(state.menus[0].title, "J. Pippin's Potions");
    assert.ok(state.notifications.some((entry) => entry.description.includes("sells for Ⓖ32")));

    state.contextChoices.push("restock", "wiggenweld");
    state.inputChoices.push({ quantity: 3 });
    assert.strictEqual(await state.service.ui.manage(state.josh, "pippins"), 8);
    assert.strictEqual(state.counts.get("native:wiggenweld_potion"), 0);

    assert.strictEqual(await state.service.ui.manage(state.clerk), null);
    assert.ok(state.notifications.some((entry) => entry.description === "You do not manage any business."));
});

test("a counter refuses an offer past the 24 its menu shows", async () => {
    const state = setup();
    await pippins(state);
    const add = (index: number, options: object = { actor: state.josh }) => state.service.offers.set("pippins", "hogsmeade", { id: `offer-${index}`, item: "native:wiggenweld_potion", buyPrice: 20 + index, stock: 0 }, options);
    for (let index = state.service.offers.list("pippins", "hogsmeade").length; index < 24; index++) await add(index);
    assert.strictEqual(state.registrations.get(key)!.offers.length, 24);
    await assert.rejects(add(24), { code: "HMP_BUSINESS_OFFER_LIMIT" });
    await assert.rejects(add(24, { actor: state.josh, admin: true }), { code: "HMP_BUSINESS_OFFER_LIMIT" });
    assert.strictEqual(state.service.offers.get("pippins", "hogsmeade", "offer-24"), null);
    assert.strictEqual((await add(5)).buyPrice, 25, "an offer already listed can still be changed");

    await state.service.offers.retire("pippins", "hogsmeade", "offer-5", { actor: state.josh });
    await add(24);
    await assert.rejects(state.service.offers.restore("pippins", "hogsmeade", "offer-5", { actor: state.josh }), { code: "HMP_BUSINESS_OFFER_LIMIT" });
});

test("a configured counter with more offers keeps its first 24 and its neighbours", async () => {
    const state = setup();
    const offers = Array.from({ length: 26 }, (_, index) => ({ id: `offer-${index}`, item: "native:wiggenweld_potion", buyPrice: 25, stock: 1 }));
    assert.strictEqual(await state.service.seed([{ id: "pippins", jobId: "pippins", label: "J. Pippin's Potions", shops: [{ id: "hogsmeade", position: COUNTER, offers }, { id: "stall", position: COUNTER, offers: offers.slice(0, 1) }] }]), 1);
    assert.strictEqual(state.service.offers.list("pippins", "hogsmeade").length, 24);
    assert.strictEqual(state.service.offers.list("pippins", "stall").length, 1);
});

test("seeds configured businesses once and tears everything down on stop", async () => {
    const state = setup();
    const seed = [{ id: "pippins", jobId: "pippins", label: "J. Pippin's Potions", shops: [{ id: "hogsmeade", position: COUNTER, offers: [{ id: "wiggenweld", item: "native:wiggenweld_potion", buyPrice: 25, stock: 12 }] }] }];
    assert.strictEqual(await state.service.seed(seed), 1);
    assert.strictEqual(await state.service.seed(seed), 0);
    assert.strictEqual(state.stocks.get(`${key}:wiggenweld`), 12);
    assert.strictEqual(state.registrations.has(key), true);
    assert.strictEqual(await state.service.businesses.sync(), 1);
    await state.service.businesses.remove("pippins");
    assert.strictEqual(state.registrations.has(key), false);
    assert.strictEqual(state.currencies.has("business:pippins"), false);
    assert.strictEqual(state.service.businesses.get("pippins"), null);
    await state.service.seed(seed);
    await state.service.stop();
    assert.strictEqual(state.registrations.size, 0);
    assert.strictEqual(state.currencies.size, 0);
    assert.strictEqual(state.interactions.size, 0);
    assert.strictEqual(state.service.status().state, "stopped");
});

test("a configured business waits for its items and is then created whole, once", async () => {
    const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve)); };
    const offer = (id: string, item: string) => ({ id, item, buyPrice: 25, stock: 1 });
    const seed = [
        { id: "pippins", jobId: "pippins", label: "J. Pippin's Potions", shops: [{ id: "bar", position: COUNTER, offers: [offer("pie", "native:wiggenweld_potion"), offer("beer", "butterbeer")] }, { id: "terrace", position: COUNTER, offers: [offer("pie", "native:wiggenweld_potion")] }] },
        { id: "honeydukes", jobId: "honeydukes", label: "Honeydukes", shops: [{ id: "till", position: COUNTER, offers: [offer("sweets", "native:edurus_potion")] }] },
    ];
    const state = setup({ businesses: seed });
    await state.service.start();
    await settle();
    assert.deepStrictEqual(state.service.businesses.list().map((business) => business.id), ["honeydukes"], "nothing is made of a business that would lack an offer");
    state.service.onResourceStart("hmp-doors");
    await settle();
    assert.deepStrictEqual(state.logs.filter((line) => line.includes("butterbeer")), ["warn [hmp-business] configured business 'pippins' waits for items no resource has registered: butterbeer"], "said once");

    state.customItems.add("butterbeer");
    state.service.onResourceStart("my-drinks");
    state.service.onResourceStart("my-other-drinks");
    await settle();
    assert.deepStrictEqual(state.service.shops.list("pippins").map((shop) => shop.id), ["bar", "terrace"]);
    assert.deepStrictEqual(state.service.offers.list("pippins").map((entry) => `${entry.shopId}/${entry.id}`), ["bar/pie", "bar/beer", "terrace/pie"]);
    assert.strictEqual(state.audits.filter((entry) => entry.action === "business.create").length, 2);
    assert.deepStrictEqual(state.logs.filter((line) => line.startsWith("error")), []);
});

test("a configured business that fails halfway is taken back, and nobody else's is", async () => {
    const seed = [{ id: "pippins", jobId: "pippins", label: "J. Pippin's Potions", shops: [{ id: "bar", position: COUNTER, offers: [{ id: "pie", item: "native:wiggenweld_potion", buyPrice: 25, stock: 1 }, { id: "free", item: "native:edurus_potion", buyPrice: 0 }] }] }];
    const state = setup();
    assert.strictEqual(await state.service.seed(seed), 0);
    assert.deepStrictEqual([state.service.businesses.list(), state.registrations.size], [[], 0]);
    seed[0].shops[0].offers[1].buyPrice = 30;
    assert.strictEqual(await state.service.seed(seed), 1, "the corrected file is not ignored");
    assert.strictEqual(state.service.offers.list("pippins").length, 2);

    // An administrator creates it at the same moment: theirs stays.
    const other = setup();
    await other.service.start();
    const create = other.repository.createBusiness;
    other.repository.createBusiness = async (values) => { other.repository.createBusiness = create; await other.service.businesses.create({ id: "pippins", jobId: "pippins", label: "By hand" }); return create(values); };
    assert.strictEqual(await other.service.seed(seed), 0);
    assert.strictEqual(other.service.businesses.get("pippins")?.label, "By hand");

    // The database goes away for good: the half that is left is named.
    const down = setup();
    const gone = async () => { throw new Error("database went away"); };
    down.repository.saveOffer = gone; down.repository.deleteBusiness = gone;
    assert.strictEqual(await down.service.seed(seed), 0);
    assert.match(down.logs.at(-1)!, /'pippins' stays half made, remove it .*database went away/);
});

test("keeps counters buy-only while buybacks are disabled", async () => {
    const state = setup();
    await pippins(state);
    await assert.rejects(state.service.offers.setPrices("pippins", "hogsmeade", "wiggenweld", { buybackRatio: 0.3 }, { actor: state.josh }), /disabled/);
    await state.service.offers.set("pippins", "hogsmeade", { id: "scraps", item: "native:horklump_juice", sellPrice: 3 });
    const registered = state.registrations.get(key)!;
    assert.deepStrictEqual(registered.offers.map((offer) => offer.id), ["wiggenweld"], "a sell-only offer is not published while buybacks are off");
    assert.strictEqual(registered.offers[0].sellPrice, undefined);
    assert.strictEqual(state.service.offers.buybackPrice("pippins", "hogsmeade", "scraps"), null);
    assert.strictEqual(state.service.offers.get("pippins", "hogsmeade", "wiggenweld")?.buybackRatio, 0.4, "the seeded share is kept for when buybacks are enabled");
});

test("derives buyback prices from reference values and keeps managers off their own counters", async () => {
    const state = setup({ buybacks: true });
    await pippins(state);
    const allow = (player: Player, direction: "buy" | "sell", offerId = "wiggenweld") => {
        const shop = state.registrations.get(key)!;
        const offer = shop.offers.find((entry) => entry.id === offerId)!;
        return offer.requirements!.allow!({ player, character: { id: 1 }, shop, offer, direction });
    };
    assert.strictEqual(state.registrations.get(key)!.offers[0].sellPrice, 8, "0.4 of the configured reference value 20");
    assert.strictEqual(state.service.offers.buybackPrice("pippins", "hogsmeade", "wiggenweld"), 8);
    assert.strictEqual(await allow(state.customer, "sell"), "Only staff may sell to this counter.");
    assert.strictEqual(await allow(state.josh, "sell"), "Managers cannot sell to their own counters.");
    assert.strictEqual(await allow(state.clerk, "sell"), true);
    assert.strictEqual(await allow(state.customer, "buy"), true);

    await assert.rejects(state.service.offers.setPrices("pippins", "hogsmeade", "wiggenweld", { buybackRatio: 0.6 }, { actor: state.josh }), /may not exceed 0.5/);
    await assert.rejects(state.service.offers.setPrices("pippins", "hogsmeade", "wiggenweld", { sellPrice: 90 }, { actor: state.josh }), /beside a buy price/);
    const raised = await state.service.offers.setPrices("pippins", "hogsmeade", "wiggenweld", { buybackRatio: 0.5 }, { actor: state.josh });
    assert.strictEqual(raised.buybackRatio, 0.5);
    assert.strictEqual(state.registrations.get(key)!.offers[0].sellPrice, 10);
    assert.strictEqual(state.audits.at(-1)!.action, "offer.price");
    const dropped = await state.service.offers.setPrices("pippins", "hogsmeade", "wiggenweld", { buybackRatio: null }, { actor: state.josh });
    assert.strictEqual(dropped.buybackRatio, null);
    assert.strictEqual(state.registrations.get(key)!.offers[0].sellPrice, undefined);

    await state.service.offers.set("pippins", "hogsmeade", { id: "edurus", item: "native:edurus_potion", buyPrice: 40, buybackRatio: 0.5 }, { actor: state.josh });
    assert.strictEqual(state.service.offers.referenceValue("native:edurus_potion"), 30, "item definitions supply reference values when the config has none");
    assert.strictEqual(state.registrations.get(key)!.offers.find((offer) => offer.id === "edurus")!.sellPrice, 15);
    await state.service.offers.set("pippins", "hogsmeade", { id: "horklump", item: "native:horklump_juice", buyPrice: 5, buybackRatio: 0.5 }, { actor: state.josh });
    assert.strictEqual(state.service.offers.referenceValue("native:horklump_juice"), null);
    assert.strictEqual(state.registrations.get(key)!.offers.find((offer) => offer.id === "horklump")!.sellPrice, undefined, "no reference value means no buyback");

    await state.service.offers.set("pippins", "hogsmeade", { id: "scraps", item: "native:horklump_juice", sellPrice: 3 });
    const pawn = state.registrations.get(key)!.offers.find((offer) => offer.id === "scraps")!;
    assert.strictEqual(pawn.buyPrice, undefined);
    assert.strictEqual(pawn.sellPrice, 3, "administrator-set sell-only offers keep their raw price");
    assert.strictEqual(await allow(state.josh, "sell", "scraps"), "Managers cannot sell to their own counters.");

    state.contextChoices.push("prices", "wiggenweld");
    state.inputChoices.push({ buyPrice: 25, buybackRatio: 0.25, reason: "" });
    const menu = await state.service.ui.manage(state.josh, "pippins") as HmpBusinessOffer;
    assert.strictEqual(menu.buybackRatio, 0.25);
    assert.ok(state.inputs.some((dialog) => JSON.stringify(dialog).includes("Buyback share")));
    assert.ok(state.notifications.some((entry) => entry.description.includes("buys back at Ⓖ5")));
});

test("keeps the item of an existing offer, so shelved stock never becomes another item", async () => {
    const state = setup();
    await pippins(state);
    await state.service.stock.restock(state.josh, "pippins", "hogsmeade", "wiggenweld", 3);
    assert.strictEqual(state.stocks.get(`${key}:wiggenweld`), 8);

    await assert.rejects(
        state.service.offers.set("pippins", "hogsmeade", { id: "wiggenweld", item: "native:edurus_potion", buyPrice: 25, maxQuantity: 6 }, { actor: state.josh }),
        { code: "HMP_BUSINESS_OFFER" },
    );
    assert.strictEqual(state.service.offers.get("pippins", "hogsmeade", "wiggenweld")?.item, "native:wiggenweld_potion");

    await state.service.stock.withdraw(state.josh, "pippins", "hogsmeade", "wiggenweld", 8);
    assert.strictEqual(state.counts.get("native:edurus_potion") ?? 0, 0);
});

function failMigrateOnce(target: unknown): void {
    const repository = target as { migrate(...args: unknown[]): Promise<unknown> };
    const migrate = repository.migrate.bind(repository);
    let failures = 1;
    repository.migrate = async (...args: unknown[]) => {
        if (failures-- > 0) throw new Error("connection lost");
        return migrate(...args);
    };
}

test("retries a start that failed once", async () => {
    const state = setup();
    failMigrateOnce(state.repository);
    await assert.rejects(state.service.start(), /connection lost/);
    await state.service.start();
});

test("creates the configured businesses when a later start succeeds", async () => {
    const configured = [{ id: "pippins", jobId: "pippins", label: "J. Pippin's Potions", shops: [{ id: "hogsmeade", position: COUNTER, offers: [{ id: "wiggenweld", item: "native:wiggenweld_potion", buyPrice: 25, stock: 12 }] }] }];
    const state = setup({ businesses: configured });
    failMigrateOnce(state.repository);
    await assert.rejects(state.service.start(), /connection lost/);
    assert.deepStrictEqual(state.service.businesses.list(), []);
    await state.service.start();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(state.service.businesses.list().map((business) => business.id), ["pippins"]);
    assert.strictEqual(state.stocks.get(`${key}:wiggenweld`), 12);
    await state.service.start();
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(state.service.businesses.list().length, 1);
});

test("rejects malformed console action payloads without unhandled rejections and keeps subsequent actions working", async () => {
    const state = setup();
    await pippins(state);
    const errors: string[] = [];
    const models: unknown[] = [];
    let failEmit = false;
    const manager = {
        ...state.josh,
        emit: (name: string, payload: string) => {
            if (failEmit) throw new Error("Entity handle gone");
            if (name === "hmp-business:error") errors.push(JSON.parse(payload).message);
            if (name === "hmp-business:model") models.push(JSON.parse(payload));
        },
    } as Player;
    const screen = createBusinessScreen({
        service: state.service,
        core: { characters: { active: () => ({ id: 12 }) }, groups: { staff: async () => false } } as never,
        inventory: { items: { list: () => [] } } as never,
        banking: { currencies: { get: () => null, list: () => [] } } as never,
        jobs: { jobs: { get: () => null, list: () => [] }, employment: { employees: async () => [] }, duty: { list: () => [] } } as never,
        prices: { floor: 1, ceiling: 100000, ceilings: {}, buybacks: { enabled: false, maxRatio: 0.5, referenceValues: {} } },
        adminGroups: [],
        logger: { info() {}, warn() {}, error() {} } as never,
    });
    assert.strictEqual(await screen.show(manager), true);

    // Non-primitive objects in action, string, and numeric fields must not reject the Promise.
    assert.strictEqual(await screen.perform(manager, JSON.parse('{"action":{"toString":null}}')), false);
    assert.strictEqual(await screen.perform(manager, JSON.parse('{"action":"set-offer","shopId":{"toString":null},"offerId":{"toString":null},"buyPrice":{"valueOf":null,"toString":null}}')), false);
    assert.ok(errors.length >= 2);

    // Even if player.emit throws while reporting a failed action (disconnected player), perform resolves false cleanly.
    failEmit = true;
    assert.strictEqual(await screen.perform(manager, { action: "unknown" }), false);
    failEmit = false;

    // A healthy management action immediately afterwards still succeeds.
    assert.strictEqual(await screen.perform(manager, { action: "set-offer", shopId: "hogsmeade", offerId: "wiggenweld", buyPrice: 31, maxQuantity: 8 }), true);
    assert.strictEqual(state.service.offers.get("pippins", "hogsmeade", "wiggenweld")!.buyPrice, 31);
    assert.ok(models.length >= 1);
});

function multiCharacterStockSetup() {
    let clock = 1_000_000;
    let nextAuditId = 1;
    let activeCharId: number | null = 12;
    const manager = { id: 7, nickname: "Josh", position: { x: 0, y: 0, z: 0 }, emit() {}, teleport: () => 0 } as unknown as Player;
    const managers = new Set<number>([12, 22]);
    const businesses = new Map<string, HmpBusiness>();
    const shopRows = new Map<string, HmpBusinessShop>();
    const offerRows = new Map<string, HmpBusinessOffer>();
    const audits: HmpBusinessAuditEntry[] = [];
    const stocks = new Map<string, number>();
    const bags = new Map<number, Map<string, number>>([
        [12, new Map([["custom:tonic", 4], ["native:wiggenweld_potion", 4]])],
        [22, new Map([["custom:tonic", 1], ["native:wiggenweld_potion", 1]])],
        [99, new Map([["custom:tonic", 4], ["native:wiggenweld_potion", 4]])],
    ]);
    const logs: string[] = [];
    const hooks: {
        onGet?: () => Promise<void> | void;
        onAdjust?: (delta: number) => Promise<void> | void;
        onHas?: () => Promise<void> | void;
        onRemove?: () => Promise<void> | void;
    } = {};

    const bagOf = (characterId: number) => {
        let bag = bags.get(characterId);
        if (!bag) { bag = new Map(); bags.set(characterId, bag); }
        return bag;
    };
    const resolveTarget = (target: Player | number, itemName: string): number => {
        if (typeof target === "number") {
            if (itemName.startsWith("native:")) throw Object.assign(new Error("Native items require an online player"), { code: "HMP_INVENTORY_NATIVE_OFFLINE" });
            return target;
        }
        if (activeCharId === null) throw Object.assign(new Error("No character is active"), { code: "HMP_INVENTORY_NO_CHARACTER" });
        return activeCharId;
    };

    const repository: BusinessRepository = {
        async migrate() {},
        async loadAll() { return { businesses: [...businesses.values()], shops: [...shopRows.values()], offers: [...offerRows.values()] }; },
        async createBusiness(values) { const b = { ...values, createdAt: new Date(clock), updatedAt: new Date(clock) }; businesses.set(values.id, b); return b; },
        async updateBusiness(values) { const b = { ...businesses.get(values.id)!, ...values, updatedAt: new Date(clock) }; businesses.set(values.id, b); return b; },
        async deleteBusiness(id) { return businesses.delete(id); },
        async saveShop(shop) { shopRows.set(`${shop.businessId}/${shop.id}`, shop); },
        async deleteShop(businessId, shopId) { return shopRows.delete(`${businessId}/${shopId}`); },
        async saveOffer(offer, seedStock) {
            await seedStock?.({} as never);
            offerRows.set(`${offer.businessId}/${offer.shopId}/${offer.id}`, offer);
        },
        async audit(draft: AuditDraft) {
            const entry: HmpBusinessAuditEntry = { id: nextAuditId++, businessId: draft.businessId, shopId: draft.shopId ?? null, offerId: draft.offerId ?? null, action: draft.action, actorCharacterId: draft.actorCharacterId ?? null, before: draft.before ?? null, after: draft.after ?? null, reason: draft.reason || "", createdAt: new Date(clock) };
            audits.push(entry);
            return entry;
        },
        async history(businessId, limit) { return audits.filter((entry) => entry.businessId === businessId).slice(-limit).reverse(); },
    };

    const service = createBusinessService({
        repository,
        core: {
            characters: { active: (target: Player | number) => (typeof target === "number" ? target === manager.id : target.id === manager.id) && activeCharId !== null ? { id: activeCharId } : null },
            groups: { has: async () => false },
        } as never,
        inventory: {
            items: {
                get: (name: string) => ({
                    "custom:tonic": { name: "custom:tonic", label: "Custom Tonic", native: false },
                    "native:wiggenweld_potion": { name: "native:wiggenweld_potion", label: "Wiggenweld Potion", native: true },
                } as Record<string, unknown>)[name] || null,
            },
            inventory: {
                async count(target: Player | number, name: string) { return bagOf(resolveTarget(target, name)).get(name) || 0; },
                async has(target: Player | number, name: string, amount = 1) {
                    if (hooks.onHas) await hooks.onHas();
                    return (bagOf(resolveTarget(target, name)).get(name) || 0) >= amount;
                },
                async add(target: Player | number, name: string, amount = 1) {
                    const id = resolveTarget(target, name);
                    const bag = bagOf(id);
                    bag.set(name, (bag.get(name) || 0) + amount);
                    return amount;
                },
                async remove(target: Player | number, name: string, amount = 1) {
                    if (hooks.onRemove) await hooks.onRemove();
                    const id = resolveTarget(target, name);
                    const bag = bagOf(id);
                    const current = bag.get(name) || 0;
                    if (current < amount) throw new Error(`not enough ${name}`);
                    bag.set(name, current - amount);
                    return amount;
                },
            },
        } as never,
        interact: { register: () => () => true } as never,
        ui: { notify: () => true, context: async () => null, input: async () => null, alert: async () => null, close: () => true } as never,
        banking: {
            accounts: { personal: async () => ({ id: 1, balance: 0 }), organization: async () => null },
            organizations: { get: () => null, register: () => () => true },
            currencies: { get: () => ({ id: "galleons", resource: "hmp-banking", label: "Galleons", symbol: "Ⓖ" }) },
            transactions: { transfer: async () => ({ status: "completed" }) },
        } as never,
        shops: {
            shops: { register: () => () => true },
            currencies: { register: () => () => true, get: () => null },
            stock: {
                get(shopId: string, offerId: string) {
                    if (hooks.onGet) {
                        const result = hooks.onGet();
                        if (result && typeof result.then === "function") return result.then(() => stocks.get(`${shopId}:${offerId}`) ?? null);
                    }
                    return Promise.resolve(stocks.get(`${shopId}:${offerId}`) ?? null);
                },
                async set(shopId: string, offerId: string, quantity: number) { stocks.set(`${shopId}:${offerId}`, quantity); return quantity; },
                async adjust(shopId: string, offerId: string, delta: number) {
                    if (hooks.onAdjust) await hooks.onAdjust(delta);
                    const k = `${shopId}:${offerId}`;
                    const next = (stocks.get(k) ?? 0) + delta;
                    if (next < 0) throw Object.assign(new Error("negative stock"), { code: "HMP_SHOP_STOCK" });
                    stocks.set(k, next);
                    return next;
                },
            },
        } as never,
        jobs: {
            jobs: { get: (id: string) => id === "pippins" ? JOB : null },
            permissions: { has: async (target: Player | number, permission: string, jobId: string) => permission === "shop.manage" && jobId === "pippins" && managers.has(typeof target === "number" ? target : (activeCharId ?? -1)) },
            duty: { list: () => [], toggle: async () => null },
        } as never,
        lib: { player: { byId: () => manager }, position: { within: () => false } } as never,
        events: { emit() {} },
        logger: { info: () => true, warn: (m: string) => { logs.push(`warn ${m}`); return true; }, error: (m: string) => { logs.push(`error ${m}`); return true; } } as never,
        migrations: [],
        config: { businesses: [], prices: { floor: 1, ceiling: 100000, ceilings: {}, buybacks: { enabled: false, maxRatio: 0.5, referenceValues: {} } }, houseCut: { percent: 0, organizationId: "treasury", label: "Treasury", currency: "galleons" } },
        now: () => clock,
        today: () => "2026-09-05",
    });

    const init = async () => {
        await service.start();
        await service.businesses.create({ id: "pippins", jobId: "pippins", label: "J. Pippin's Potions" });
        await service.shops.add("pippins", { id: "hogsmeade", label: "Hogsmeade counter", position: COUNTER });
        await service.offers.set("pippins", "hogsmeade", { id: "tonic", item: "custom:tonic", buyPrice: 25, maxQuantity: 6, stock: 5 });
        await service.offers.set("pippins", "hogsmeade", { id: "wiggenweld", item: "native:wiggenweld_potion", buyPrice: 25, maxQuantity: 6, stock: 5 });
    };

    return {
        service, manager, audits, stocks, bags, logs, hooks, init,
        setActive(id: number | null) { activeCharId = id; },
        advance(ms: number) { clock += ms; },
        count(characterId: number, item: string) { return bagOf(characterId).get(item) || 0; },
    };
}

test("refuses character switch during stock movement and never delivers withdrawn stock to another character", async () => {
    const state = multiCharacterStockSetup();
    await state.init();

    // Positive control: a normal withdraw by the authorized character updates stock, inventory, and audit.
    assert.strictEqual(await state.service.stock.withdraw(state.manager, "pippins", "hogsmeade", "tonic", 1), 4);
    assert.strictEqual(state.count(12, "custom:tonic"), 5);
    assert.strictEqual(state.count(99, "custom:tonic"), 4);
    assert.strictEqual(state.audits.filter((entry) => entry.action === "stock.withdraw").length, 1);

    // Pause withdraw right after shelf stock is decremented.
    let releaseAdjust!: () => void;
    let atAdjust!: () => void;
    const adjustReached = new Promise<void>((resolve) => { atAdjust = resolve; });
    state.hooks.onAdjust = (delta) => {
        if (delta < 0) {
            atAdjust();
            return new Promise<void>((resolve) => { releaseAdjust = resolve; });
        }
    };

    const withdrawPromise = state.service.stock.withdraw(state.manager, "pippins", "hogsmeade", "tonic", 2);
    await adjustReached;

    // hmp:character:may-switch denies while a stock movement is active.
    const denials: string[] = [];
    assert.strictEqual(state.service.maySwitch({ player: state.manager, deny: (reason) => denials.push(String(reason || "")) }), false);
    assert.strictEqual(denials.length, 1);

    // Even if a character switch bypasses may-switch (direct select or older hmp-characters), withdraw aborts and compensates.
    state.setActive(99);
    releaseAdjust();
    await assert.rejects(withdrawPromise, (error: { code?: string }) => error?.code === "HMP_BUSINESS_CHARACTER");
    assert.strictEqual(state.count(99, "custom:tonic"), 4, "unauthorized character must not receive withdrawn items");
    assert.strictEqual(state.count(12, "custom:tonic"), 5);
    assert.strictEqual(state.stocks.get(`${key}:tonic`), 4, "shelf stock must be restored after aborted withdraw");
    assert.strictEqual(state.audits.filter((entry) => entry.action === "stock.withdraw").length, 1, "aborted withdraw must not write a misleading audit");

    // Switching back to the authorized character immediately recovers for normal stock operations.
    state.hooks.onAdjust = undefined;
    state.setActive(12);
    assert.strictEqual(await state.service.stock.withdraw(state.manager, "pippins", "hogsmeade", "tonic", 1), 3);
    assert.strictEqual(state.count(12, "custom:tonic"), 6);
    assert.strictEqual(state.audits.filter((entry) => entry.action === "stock.withdraw").length, 2);
});

test("keeps restock and its compensation bound to the starting character", async () => {
    const state = multiCharacterStockSetup();
    await state.init();

    // Switching before inventory removal aborts without taking items from the new character.
    let releaseHas!: () => void;
    let atHas!: () => void;
    const hasReached = new Promise<void>((resolve) => { atHas = resolve; });
    state.hooks.onHas = () => {
        atHas();
        return new Promise<void>((resolve) => { releaseHas = resolve; });
    };
    const earlySwitch = state.service.stock.restock(state.manager, "pippins", "hogsmeade", "tonic", 2);
    await hasReached;
    state.setActive(99);
    releaseHas();
    await assert.rejects(earlySwitch, (error: { code?: string }) => error?.code === "HMP_BUSINESS_CHARACTER");
    assert.strictEqual(state.count(12, "custom:tonic"), 4);
    assert.strictEqual(state.count(99, "custom:tonic"), 4);
    assert.strictEqual(state.stocks.get(`${key}:tonic`), 5);

    // Switching during shelf adjustment refunds a custom item back to the original character (12), never the new one (99).
    state.hooks.onHas = undefined;
    state.setActive(12);
    let releaseAdjust!: () => void;
    let atAdjust!: () => void;
    const adjustReached = new Promise<void>((resolve) => { atAdjust = resolve; });
    state.hooks.onAdjust = () => {
        atAdjust();
        return new Promise<void>((_resolve, reject) => { releaseAdjust = () => reject(new Error("shelf failed")); });
    };
    const customRefund = state.service.stock.restock(state.manager, "pippins", "hogsmeade", "tonic", 2);
    await adjustReached;
    state.setActive(99);
    releaseAdjust();
    await assert.rejects(customRefund, /shelf failed/);
    assert.strictEqual(state.count(12, "custom:tonic"), 4, "custom item refund returns to the starting character");
    assert.strictEqual(state.count(99, "custom:tonic"), 4, "switched character never receives the refund");

    // For a native item, a switched character never receives the refund either (logged as a compensation error).
    state.setActive(12);
    const nativeAdjustReached = new Promise<void>((resolve) => { atAdjust = resolve; });
    state.hooks.onAdjust = () => {
        atAdjust();
        return new Promise<void>((_resolve, reject) => { releaseAdjust = () => reject(new Error("native shelf failed")); });
    };
    const nativeRefund = state.service.stock.restock(state.manager, "pippins", "hogsmeade", "wiggenweld", 2);
    await nativeAdjustReached;
    state.setActive(99);
    releaseAdjust();
    await assert.rejects(nativeRefund, /native shelf failed/);
    assert.strictEqual(state.count(99, "native:wiggenweld_potion"), 4, "switched character never receives a native restock refund");
    assert.ok(state.logs.some((line) => line.includes("restock compensation failed")));
});

test("bounds switch hold to ten seconds, frees locks on disconnect for reused player ids, and recovers from sync/async dependency errors", async () => {
    const state = multiCharacterStockSetup();
    await state.init();

    // Hanging stock movement holds may-switch for at most 10 seconds and releases on disconnect for the next player reusing the id.
    let releaseStuck!: () => void;
    let atStuck!: () => void;
    const stuckReached = new Promise<void>((resolve) => { atStuck = resolve; });
    state.hooks.onAdjust = (delta) => {
        if (delta < 0) {
            atStuck();
            return new Promise<void>((resolve) => { releaseStuck = resolve; });
        }
    };
    const stuck = state.service.stock.withdraw(state.manager, "pippins", "hogsmeade", "tonic", 1);
    await stuckReached;

    let denied = 0;
    assert.strictEqual(state.service.maySwitch({ player: state.manager, deny: () => { denied++; } }), false);
    assert.strictEqual(denied, 1);
    state.advance(9_999);
    assert.strictEqual(state.service.maySwitch({ player: state.manager, deny: () => { denied++; } }), false);
    assert.strictEqual(denied, 2);
    state.advance(1);
    assert.strictEqual(state.service.maySwitch({ player: state.manager, deny: () => { denied++; } }), true);
    assert.strictEqual(denied, 2);

    // Disconnecting releases the player-id lock so the next player reusing id 7 is not locked out.
    state.hooks.onAdjust = undefined;
    state.service.disconnect(state.manager);
    state.setActive(22);
    assert.strictEqual(await state.service.stock.withdraw(state.manager, "pippins", "hogsmeade", "tonic", 1), 4);
    assert.strictEqual(state.count(22, "custom:tonic"), 2);

    // When the departed player's old call finally settles, it aborts cleanly and restores its own decrement without touching char 22.
    releaseStuck();
    await assert.rejects(stuck, (error: { code?: string }) => error?.code === "HMP_BUSINESS_CHARACTER");
    assert.strictEqual(state.count(22, "custom:tonic"), 2);

    // Transient synchronous throw from a dependency rejects via Promise (no sync escape), cleans up the lock, and recovers.
    state.hooks.onGet = () => { throw new Error("sync stock read boom"); };
    let caughtSync = "";
    await state.service.stock.withdraw(state.manager, "pippins", "hogsmeade", "tonic", 1).catch((error: unknown) => {
        caughtSync = error instanceof Error ? error.message : String(error);
    });
    assert.match(caughtSync, /sync stock read boom/);

    // Transient async rejection cleans up and recovers on the very next call.
    state.hooks.onGet = async () => { throw new Error("async stock read boom"); };
    await assert.rejects(state.service.stock.withdraw(state.manager, "pippins", "hogsmeade", "tonic", 1), /async stock read boom/);

    state.hooks.onGet = undefined;
    assert.strictEqual(await state.service.stock.withdraw(state.manager, "pippins", "hogsmeade", "tonic", 1), 3);
    assert.strictEqual(state.count(22, "custom:tonic"), 3);
});

function gate() {
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => { enter = resolve; });
    const wait = new Promise<void>((resolve) => { release = resolve; });
    return { entered, release, pause() { enter(); return wait; } };
}

function pausePermission(state: ReturnType<typeof setup>) {
    const permission = gate();
    const has = state.permissions.has;
    state.permissions.has = async (...args) => {
        state.permissions.has = has;
        await permission.pause();
        return has(...args);
    };
    return permission;
}

for (const action of ["retire", "reprice"] as const) {
    test(`${action} uses the stock setting in effect after the permission check`, async () => {
        const state = setup();
        await pippins(state);
        const { offers } = state.service;
        const input = { id: "wiggenweld", item: "native:wiggenweld_potion", buyPrice: 25 };
        await offers.set("pippins", "hogsmeade", { ...input, unlimited: true });
        assert.strictEqual(state.registrations.get(key)?.offers[0]?.stock, null);

        const permission = pausePermission(state);
        const pending = action === "retire"
            ? offers.retire("pippins", "hogsmeade", input.id, { actor: state.josh })
            : offers.setPrices("pippins", "hogsmeade", input.id, { buyPrice: 55 }, { actor: state.josh });
        await permission.entered;
        await offers.set("pippins", "hogsmeade", { ...input, unlimited: false });
        permission.release();
        const saved = await pending;
        assert.strictEqual(saved.unlimited, false);
        assert.strictEqual(saved.enabled, action !== "retire");
        assert.strictEqual(saved.buyPrice, action === "retire" ? 25 : 55);
        assert.strictEqual(state.offerRows.get("pippins/hogsmeade/wiggenweld")?.unlimited, false);
        if (action === "retire") await offers.restore("pippins", "hogsmeade", input.id, { actor: state.josh });
        assert.strictEqual(state.registrations.get(key)?.offers[0]?.stock, 0);
    });
}

test("a slow price save cannot overwrite a later price", async () => {
    const state = setup();
    await pippins(state);
    const first = gate();
    const saved: number[] = [];
    const save = state.repository.saveOffer;
    state.repository.saveOffer = async (offer) => {
        if (offer.buyPrice === 50) await first.pause();
        await save(offer);
        saved.push(offer.buyPrice!);
    };
    const edit = (buyPrice: number) => state.service.offers.setPrices("pippins", "hogsmeade", "wiggenweld", { buyPrice }, { actor: state.josh });
    const earlier = edit(50);
    await first.entered;
    const later = edit(55);
    await new Promise((resolve) => setImmediate(resolve));
    first.release();
    await Promise.all([earlier, later]);
    assert.deepStrictEqual(saved, [50, 55]);
    assert.strictEqual(state.offerRows.get("pippins/hogsmeade/wiggenweld")?.buyPrice, 55);
    assert.strictEqual(state.service.offers.get("pippins", "hogsmeade", "wiggenweld")?.buyPrice, 55);
});

test("a staffing change keeps a move made during the permission check", async () => {
    const state = setup();
    await pippins(state);
    const permission = pausePermission(state);
    const { shops } = state.service;
    const edit = shops.update("pippins", "hogsmeade", { staffing: "kiosk" }, { actor: state.josh });
    await permission.entered;
    const position = { x: 9000, y: 8000, z: 400 };
    const dutyPoint = { ...position, x: 9100 };
    await shops.update("pippins", "hogsmeade", { position, radius: 450, dutyPoint });
    permission.release();
    const result = await edit;
    assert.strictEqual(result.staffing, "kiosk");
    assert.deepStrictEqual(result.position, position);
    assert.deepStrictEqual(result.dutyPoint, dutyPoint);
    assert.strictEqual(result.radius, 450);
    assert.deepStrictEqual(state.shopRows.get("pippins/hogsmeade")?.position, position);
});

test("a third counter edit waits for the second save after the first completes", async () => {
    const state = setup();
    await pippins(state);
    const first = gate(), second = gate();
    const save = state.repository.saveShop;
    const writes: string[] = [];
    state.repository.saveShop = async (shop) => {
        writes.push(shop.label);
        if (writes.length === 1) await first.pause();
        else if (writes.length === 2) await second.pause();
        await save(shop);
    };
    const { shops } = state.service;
    const rename = shops.update("pippins", "hogsmeade", { label: "New name" }, { actor: state.josh });
    await first.entered;
    const move = shops.update("pippins", "hogsmeade", { radius: 450 });
    await new Promise((resolve) => setImmediate(resolve));
    first.release();
    await rename;
    await second.entered;
    const edit = shops.update("pippins", "hogsmeade", { staffing: "kiosk" }, { actor: state.josh });
    await new Promise((resolve) => setImmediate(resolve));
    const started = writes.length;
    second.release();
    await Promise.all([move, edit]);
    assert.strictEqual(started, 2);
    assert.deepStrictEqual(writes, ["New name", "New name", "New name"]);
    const final = state.shopRows.get("pippins/hogsmeade");
    assert.strictEqual(final?.staffing, "kiosk");
    assert.strictEqual(final?.radius, 450);
});

test("a failed offer save leaves the next edit free to retry", async () => {
    const state = setup();
    await pippins(state);
    const save = state.repository.saveOffer;
    const edit = (buyPrice: number) => state.service.offers.setPrices("pippins", "hogsmeade", "wiggenweld", { buyPrice });
    for (const sync of [true, false]) {
        state.repository.saveOffer = () => {
            if (sync) throw new Error("sync failure");
            return Promise.reject(new Error("rejected save"));
        };
        await assert.rejects(edit(40), sync ? /sync failure/ : /rejected save/);
        state.repository.saveOffer = save;
        const price = sync ? 45 : 50;
        assert.strictEqual((await edit(price)).buyPrice, price);
    }
});

test("counter edits recover after a throw or rejection and skip a removed counter", async () => {
    const state = setup();
    await pippins(state);
    const { shops } = state.service;
    const edit = (label: string) => shops.update("pippins", "hogsmeade", { label }, { actor: state.josh });
    const save = state.repository.saveShop;
    for (const sync of [true, false]) {
        state.repository.saveShop = () => {
            if (sync) throw new Error("sync failure");
            return Promise.reject(new Error("rejected save"));
        };
        await assert.rejects(edit("Failed"), sync ? /sync failure/ : /rejected save/);
        state.repository.saveShop = save;
        const name = sync ? "First retry" : "Second retry";
        assert.strictEqual((await edit(name)).label, name);
    }
    const permission = pausePermission(state);
    const stale = edit("Gone");
    await permission.entered;
    await shops.remove("pippins", "hogsmeade");
    permission.release();
    await assert.rejects(stale, (error: { code?: string }) => error.code === "HMP_BUSINESS_SHOP");
    assert.strictEqual(state.shopRows.size, 0);
});

test("stop releases all queued edits without waiting for the active save", async () => {
    const state = setup();
    await pippins(state);
    const first = gate();
    const writes: string[] = [];
    const save = state.repository.saveShop;
    state.repository.saveShop = async (shop) => {
        writes.push(shop.label);
        if (writes.length === 1) await first.pause();
        await save(shop);
    };
    const edit = (label: string) => state.service.shops.update("pippins", "hogsmeade", { label });
    const active = edit("Active");
    await first.entered;
    const waiting = Promise.allSettled([edit("Second"), edit("Third")]);
    await new Promise((resolve) => setImmediate(resolve));
    await state.service.stop();
    const results = await Promise.race([waiting, new Promise<null>((resolve) => setImmediate(() => resolve(null)))]);
    first.release();
    await active;
    assert.ok(results, "queued edits are still waiting for the active save");
    for (const result of results) {
        assert.strictEqual(result.status, "rejected");
        assert.match(result.reason.message, /stopped/);
    }
    assert.deepStrictEqual(writes, ["Active"]);
});
