import assert = require("node:assert");
import position = require("../../hmp-lib/shared/position");
import { test } from "node:test";
import configModule = require("../server/config");
import normalizeModule = require("../shared/normalize");
import serviceModule = require("../server/service");
import type { HmpShopTransaction } from "../types";
import type { Player, ShopsRepository, TransactionDraft } from "../server/internal";

const { normalizeConfig } = configModule;
const { normalizeShop } = normalizeModule;
const { createShopsService } = serviceModule;

function setup() {
    let clock = 1000;
    let nextTransactionId = 1;
    let activeCharacterId: number | null = 12;
    let currentLocation: { areaId: string; regionId: string } | null | undefined = undefined;
    const player = {
        id: 7,
        nickname: "Poppy",
        connected: true,
        position: { x: 0, y: 0, z: 0 },
        virtualWorld: 0,
        location: () => currentLocation ?? { areaId: "Hogsmeade", regionId: "HighStreet" },
        emit() {},
        teleport: () => 0,
    } as unknown as Player;
    const counts = new Map<string, number>([["native:galleons", 100], ["potion", 2], ["ingredient", 0]]);
    const stocks = new Map<string, number>();
    const transactions = new Map<string, HmpShopTransaction>();
    const interactions = new Map<string, unknown>();
    const notifications: unknown[] = [];
    const menus: unknown[] = [];
    const inputs: unknown[] = [];
    const alerts: unknown[] = [];
    const emitted: Array<{ name: string; payload: unknown }> = [];
    const contextChoices: Array<string | null> = [];
    const inputChoices: Array<Record<string, string | number | boolean> | null> = [];
    const alertChoices: Array<"confirm" | "cancel" | null> = [];
    const failAdds = new Map<string, number>();
    const hooks: { onContext?: (call: number) => void; onAlert?: () => "confirm"; resolvePlayer?: (id: number) => Player | null } = {};

    const repository: ShopsRepository = {
        async migrate() {},
        async ensureStock(shopId, offerId, quantity) {
            const key = `${shopId}:${offerId}`;
            if (!stocks.has(key)) stocks.set(key, quantity);
            return stocks.get(key)!;
        },
        async getStock(shopId, offerId) { return stocks.get(`${shopId}:${offerId}`) ?? null; },
        async reserveStock(shopId, offerId, quantity) {
            const key = `${shopId}:${offerId}`;
            const current = stocks.get(key);
            if (current === undefined || current < quantity) return false;
            stocks.set(key, current - quantity);
            return true;
        },
        async adjustStock(shopId, offerId, delta) {
            const key = `${shopId}:${offerId}`;
            const next = (stocks.get(key) ?? 0) + delta;
            if (next < 0) throw new Error("negative stock");
            stocks.set(key, next);
            return next;
        },
        async transferStock() { throw new Error("unexpected stock transfer"); },
        async setStock(shopId, offerId, quantity) { stocks.set(`${shopId}:${offerId}`, quantity); return quantity; },
        async begin(draft: TransactionDraft) {
            const existing = transactions.get(draft.reference);
            if (existing) return { created: false, transaction: existing };
            const transaction: HmpShopTransaction = {
                id: nextTransactionId++, reference: draft.reference, characterId: draft.characterId, shopId: draft.shopId,
                offerId: draft.offerId, item: draft.item, direction: draft.direction, quantity: draft.quantity,
                unitPrice: draft.unitPrice, totalPrice: draft.totalPrice, currency: draft.currency, status: "pending",
                error: "", createdAt: new Date(0), completedAt: null,
            };
            transactions.set(draft.reference, transaction);
            return { created: true, transaction };
        },
        async finish(reference, status, error = "") {
            const transaction = transactions.get(reference)!;
            transaction.status = status;
            transaction.error = error;
            transaction.completedAt = new Date(1);
            return { ...transaction };
        },
        async history(characterId, limit) { return [...transactions.values()].filter((entry) => entry.characterId === characterId).slice(-limit).reverse(); },
    };

    const inventory = {
        items: {
            get(name: string) {
                if (!["native:galleons", "potion", "ingredient"].includes(name)) return null;
                return { name, label: name === "native:galleons" ? "Galleons" : name === "potion" ? "Potion" : "Ingredient", description: `${name} description`, icon: "" };
            },
        },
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

    const service = createShopsService({
        position,
        repository,
        core: { characters: { active: () => (activeCharacterId === null ? null : { id: activeCharacterId }) }, groups: { has: async () => true } } as never,
        inventory: inventory as never,
        interact: {
            register(definition: { id: string }) {
                interactions.set(definition.id, definition);
                return () => interactions.delete(definition.id);
            },
        } as never,
        ui: {
            notify(_player: Player, value: unknown) { notifications.push(value); return true; },
            async context(_player: Player, value: unknown) {
                menus.push(value);
                const choice = contextChoices.shift() ?? null;
                hooks.onContext?.(menus.length);
                return choice;
            },
            async input(_player: Player, value: unknown) { inputs.push(value); return inputChoices.shift() ?? null; },
            async alert(_player: Player, value: unknown) { alerts.push(value); return hooks.onAlert?.() ?? alertChoices.shift() ?? null; },
        } as never,
        events: { emit(name, payload) { emitted.push({ name, payload }); } },
        logger: { info: () => true, warn: () => true, error: () => true },
        migrations: [],
        now: () => clock,
        resolvePlayer: (id) => (hooks.resolvePlayer ? hooks.resolvePlayer(id) : null),
    });

    return {
        service, repository, player, counts, stocks, transactions, interactions, notifications, menus, inputs, alerts, emitted,
        contextChoices, inputChoices, alertChoices, hooks, failAdd(name: string, times = 1) { failAdds.set(name, times); },
        setCharacter(id: number | null) { activeCharacterId = id; },
        setLocation(next: { areaId: string; regionId: string } | null | undefined) { currentLocation = next; },
        advance(ms: number) { clock += ms; },
    };
}

function shop() {
    return {
        id: "potions",
        resource: "hmp-potions",
        label: "J. Pippin's Potions",
        description: "Potions and ingredients",
        interaction: { position: { x: 0, y: 0, z: 0 }, radius: 250, character: { characterId: "PercivalPippin", label: "Parry Pippin" } },
        offers: [
            { id: "potion", item: "potion", buyPrice: 10, sellPrice: 4, stock: 5, maxQuantity: 10 },
            { id: "ingredient", item: "ingredient", buyPrice: 2 },
        ],
    } as const;
}

test("normalizes bounded catalogs and rejects ambiguous offers", () => {
    const normalized = normalizeShop(shop());
    assert.strictEqual(normalized.currency, "galleons");
    assert.strictEqual(normalized.offers[0].stock, 5);
    assert.throws(() => normalizeShop({ ...shop(), offers: [shop().offers[0], shop().offers[0]] }), /duplicated/);
    assert.throws(() => normalizeShop({ ...shop(), offers: [{ id: "none", item: "potion" }] }), /buyPrice or sellPrice/);
});

test("normalizes data-configured shops and rejects malformed entries", () => {
    const config = normalizeConfig({ shops: [{ ...shop(), resource: "ignored" }] });
    assert.strictEqual(config.shops.length, 1);
    assert.strictEqual(config.shops[0].resource, "hmp-shops");
    assert.strictEqual(config.shops[0].interaction?.character?.characterId, "PercivalPippin");
    assert.deepStrictEqual(normalizeConfig({}).shops, []);
    assert.throws(() => normalizeConfig({ shops: {} }), /must be an array/);
    assert.throws(() => normalizeConfig({ shops: [{ ...shop(), offers: [] }] }), /at least one offer/);
    assert.throws(() => normalizeConfig({ shops: [shop(), shop()] }), /twice/);
});

test("registers an interaction, initializes persistent stock and cleans by owner", async () => {
    const state = setup();
    await state.service.start();
    const dispose = state.service.shops.register(shop());
    await Promise.resolve();
    await Promise.resolve();
    assert.ok(state.interactions.has("shop:potions"));
    const registered = state.interactions.get("shop:potions") as { character?: { characterId: string; label?: string } };
    assert.deepStrictEqual(registered.character, { characterId: "PercivalPippin", label: "Parry Pippin" });
    assert.strictEqual(await state.service.stock.get("potions", "potion"), 5);
    assert.strictEqual(dispose(), true);
    assert.strictEqual(dispose(), false);
    assert.strictEqual(state.interactions.has("shop:potions"), false);
});

test("buys limited stock, debits native Galleons and replays completed references", async () => {
    const state = setup();
    await state.service.start();
    state.service.shops.register(shop());
    const transaction = await state.service.transactions.buy(state.player, "potions", "potion", 2, { reference: "buy-once" });
    assert.strictEqual(transaction.status, "completed");
    assert.strictEqual(state.counts.get("native:galleons"), 80);
    assert.strictEqual(state.counts.get("potion"), 4);
    assert.strictEqual(await state.service.stock.get("potions", "potion"), 3);
    const replay = await state.service.transactions.buy(state.player, "potions", "potion", 2, { reference: "buy-once" });
    assert.strictEqual(replay.id, transaction.id);
    assert.strictEqual(state.counts.get("native:galleons"), 80);
});

test("rolls stock back on insufficient funds and compensates failed grants", async () => {
    const state = setup();
    await state.service.start();
    state.service.shops.register(shop());
    state.counts.set("native:galleons", 5);
    await assert.rejects(state.service.transactions.buy(state.player, "potions", "potion", 1, { reference: "poor" }), /enough Galleons/);
    assert.strictEqual(await state.service.stock.get("potions", "potion"), 5);
    assert.strictEqual(state.transactions.get("poor")?.status, "failed");

    state.counts.set("native:galleons", 100);
    state.failAdd("potion");
    await assert.rejects(state.service.transactions.buy(state.player, "potions", "potion", 1, { reference: "grant-fails" }), /failed to add potion/);
    assert.strictEqual(state.counts.get("native:galleons"), 100);
    assert.strictEqual(await state.service.stock.get("potions", "potion"), 5);
    assert.strictEqual(state.transactions.get("grant-fails")?.status, "compensated");

    state.failAdd("potion");
    state.failAdd("native:galleons");
    await assert.rejects(state.service.transactions.buy(state.player, "potions", "potion", 1, { reference: "refund-fails" }), /failed to add potion/);
    assert.strictEqual(await state.service.stock.get("potions", "potion"), 5, "a failed refund kept the stock out of the shop");
    assert.strictEqual(state.transactions.get("refund-fails")?.status, "failed");
});

test("sells items, raises limited stock and compensates refused payment", async () => {
    const state = setup();
    await state.service.start();
    state.service.shops.register(shop());
    const sold = await state.service.transactions.sell(state.player, "potions", "potion", 1, { reference: "sell-one" });
    assert.strictEqual(sold.status, "completed");
    assert.strictEqual(state.counts.get("potion"), 1);
    assert.strictEqual(state.counts.get("native:galleons"), 104);
    assert.strictEqual(await state.service.stock.get("potions", "potion"), 6);

    state.failAdd("native:galleons");
    await assert.rejects(state.service.transactions.sell(state.player, "potions", "potion", 1, { reference: "pay-fails" }), /failed to add native:galleons/);
    assert.strictEqual(state.counts.get("potion"), 1);
    assert.strictEqual(await state.service.stock.get("potions", "potion"), 6);
    assert.strictEqual(state.transactions.get("pay-fails")?.status, "compensated");
});

test("refuses a price that changed while the player was confirming it", async () => {
    const state = setup();
    await state.service.start();
    state.service.shops.register(shop());
    const reprice = (buyPrice: number, sellPrice: number) => state.service.shops.register({ ...shop(), offers: [{ ...shop().offers[0], buyPrice, sellPrice }] });

    state.contextChoices.push("potion", "buy");
    state.inputChoices.push({ quantity: 2 });
    state.hooks.onAlert = () => { reprice(40, 1); return "confirm"; };
    assert.strictEqual(await state.service.shops.open(state.player, "potions"), null);
    assert.strictEqual(state.counts.get("native:galleons"), 100, "the player paid a price they never saw");
    assert.match(JSON.stringify(state.notifications.at(-1)), /price has changed/);

    reprice(10, 4);
    state.contextChoices.push("potion", "sell");
    state.inputChoices.push({ quantity: 2 });
    state.hooks.onAlert = () => { reprice(10, 1); return "confirm"; };
    assert.strictEqual(await state.service.shops.open(state.player, "potions"), null);
    assert.strictEqual(state.counts.get("potion"), 2);
    assert.strictEqual(state.transactions.size, 0, "a refused price left a ledger row");
});

test("drives the whole purchase menu from server-held catalog and prices", async () => {
    const state = setup();
    await state.service.start();
    state.service.shops.register(shop());
    state.contextChoices.push("potion", "buy");
    state.inputChoices.push({ quantity: 2 });
    state.alertChoices.push("confirm");
    const transaction = await state.service.shops.open(state.player, "potions");
    assert.strictEqual(transaction?.status, "completed");
    assert.strictEqual(transaction?.totalPrice, 20);
    assert.strictEqual(state.menus.length, 2);
    assert.strictEqual(state.inputs.length, 1);
    assert.strictEqual(state.alerts.length, 1);
    assert.ok(state.notifications.some((value) => JSON.stringify(value).includes("Purchased")));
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

test("a shop registered during a failed start can sell after recovery", async () => {
    const state = setup();
    failMigrateOnce(state.repository);
    const starting = state.service.start();
    state.service.shops.register(shop());
    await assert.rejects(starting, /connection lost/);
    await state.service.start();
    const transaction = await state.service.transactions.buy(state.player, "potions", "potion", 2, { reference: "buy-after-retry" });
    assert.strictEqual(transaction.status, "completed");
    assert.strictEqual(await state.service.stock.get("potions", "potion"), 3);
});

function multiCharacterSetup() {
    let clock = 1000;
    let nextTransactionId = 1;
    const seller = { id: 7, nickname: "Seller", position: { x: 0, y: 0, z: 0 }, emit() {}, teleport: () => 0 } as Player;
    const buyer = { id: 8, nickname: "Buyer", position: { x: 0, y: 0, z: 0 }, emit() {}, teleport: () => 0 } as Player;
    const activeByPlayer = new Map<number, { id: number } | null>([[7, { id: 12 }], [8, { id: 20 }]]);
    const bags = new Map<number, Map<string, number>>([
        [12, new Map([["native:galleons", 0], ["potion", 1]])],
        [13, new Map([["native:galleons", 0], ["potion", 0]])],
        [20, new Map([["native:galleons", 100], ["potion", 0]])],
    ]);
    const stocks = new Map<string, number>();
    const transactions = new Map<string, HmpShopTransaction>();
    const notifications: unknown[] = [];
    const contextChoices: Array<string | null> = [];
    const inputChoices: Array<Record<string, string | number | boolean> | null> = [];
    const alertChoices: Array<"confirm" | "cancel" | null> = [];
    const hooks: {
        onAdjustStock?: (delta: number) => Promise<void> | void;
        onRemove?: (target: Player | number, name: string) => Promise<void> | void;
        onAdd?: (target: Player | number, name: string) => Promise<void> | void;
        onFinish?: (reference: string, status: HmpShopTransaction["status"]) => Promise<void> | void;
        onAlert?: () => "confirm";
    } = {};

    const bagOf = (target: Player | number): Map<string, number> => {
        const charId = typeof target === "number" ? target : activeByPlayer.get(target.id)?.id;
        if (!charId || !bags.has(charId)) throw Object.assign(new Error("No character is active"), { code: "HMP_INVENTORY_NO_CHARACTER" });
        return bags.get(charId)!;
    };

    const repository: ShopsRepository = {
        async migrate() {},
        async ensureStock(shopId, offerId, quantity) {
            const key = `${shopId}:${offerId}`;
            if (!stocks.has(key)) stocks.set(key, quantity);
            return stocks.get(key)!;
        },
        async getStock(shopId, offerId) { return stocks.get(`${shopId}:${offerId}`) ?? null; },
        async reserveStock(shopId, offerId, quantity) {
            const key = `${shopId}:${offerId}`;
            const current = stocks.get(key);
            if (current === undefined || current < quantity) return false;
            stocks.set(key, current - quantity);
            return true;
        },
        async adjustStock(shopId, offerId, delta) {
            const key = `${shopId}:${offerId}`;
            const next = (stocks.get(key) ?? 0) + delta;
            if (next < 0) throw Object.assign(new Error("shop stock is unavailable or would become negative"), { code: "HMP_SHOP_STOCK" });
            stocks.set(key, next);
            await hooks.onAdjustStock?.(delta);
            return next;
        },
        async transferStock() { throw new Error("unexpected stock transfer"); },
        async setStock(shopId, offerId, quantity) { stocks.set(`${shopId}:${offerId}`, quantity); return quantity; },
        async begin(draft: TransactionDraft) {
            const existing = transactions.get(draft.reference);
            if (existing) return { created: false, transaction: existing };
            const transaction: HmpShopTransaction = {
                id: nextTransactionId++, reference: draft.reference, characterId: draft.characterId, shopId: draft.shopId,
                offerId: draft.offerId, item: draft.item, direction: draft.direction, quantity: draft.quantity,
                unitPrice: draft.unitPrice, totalPrice: draft.totalPrice, currency: draft.currency, status: "pending",
                error: "", createdAt: new Date(0), completedAt: null,
            };
            transactions.set(draft.reference, transaction);
            return { created: true, transaction };
        },
        async finish(reference, status, error = "") {
            await hooks.onFinish?.(reference, status);
            const transaction = transactions.get(reference)!;
            transaction.status = status;
            transaction.error = error;
            transaction.completedAt = new Date(1);
            return { ...transaction };
        },
        async history(characterId, limit) { return [...transactions.values()].filter((entry) => entry.characterId === characterId).slice(-limit).reverse(); },
    };

    const inventory = {
        items: {
            get(name: string) {
                if (name === "native:galleons") return { name, label: "Galleons", native: true, nativeId: "Knuts", resource: "hmp-inventory" };
                if (name === "potion") return { name, label: "Potion", native: false, resource: "hmp-potions" };
                return null;
            },
        },
        inventory: {
            async count(target: Player | number, name: string) { return bagOf(target).get(name) || 0; },
            async has(target: Player | number, name: string, amount = 1) { return (bagOf(target).get(name) || 0) >= amount; },
            async add(target: Player | number, name: string, amount = 1) {
                await hooks.onAdd?.(target, name);
                const bag = bagOf(target);
                bag.set(name, (bag.get(name) || 0) + amount);
                return amount;
            },
            async remove(target: Player | number, name: string, amount = 1) {
                await hooks.onRemove?.(target, name);
                const bag = bagOf(target);
                const current = bag.get(name) || 0;
                if (current < amount) throw new Error(`not enough ${name}`);
                bag.set(name, current - amount);
                return amount;
            },
        },
    };

    const service = createShopsService({
        position,
        repository,
        core: {
            characters: { active: (target: Player | number) => activeByPlayer.get(typeof target === "number" ? target : target.id) ?? null },
            groups: { has: async () => true },
        } as never,
        inventory: inventory as never,
        interact: { register: () => () => true } as never,
        ui: {
            notify(_player: Player, value: unknown) { notifications.push(value); return true; },
            async context() { return contextChoices.shift() ?? null; },
            async input() { return inputChoices.shift() ?? null; },
            async alert() { return hooks.onAlert?.() ?? alertChoices.shift() ?? null; },
        } as never,
        events: { emit() {} },
        logger: { info: () => true, warn: () => true, error: () => true },
        migrations: [],
        now: () => clock,
    });

    const finiteShop = {
        id: "rare",
        resource: "hmp-potions",
        label: "Rare Potions",
        offers: [{ id: "potion", item: "potion", buyPrice: 10, sellPrice: 4, stock: 0, maxQuantity: 5 }],
    } as const;

    const totalPotions = () => (bags.get(12)!.get("potion") || 0) + (bags.get(13)!.get("potion") || 0) + (bags.get(20)!.get("potion") || 0) + (stocks.get("rare:potion") || 0);

    return { service, seller, buyer, activeByPlayer, bags, stocks, transactions, notifications, contextChoices, inputChoices, alertChoices, hooks, finiteShop, totalPotions };
}

test("does not duplicate finite-stock items when a seller switches characters during a sale", async () => {
    const state = multiCharacterSetup();
    await state.service.start();
    state.service.shops.register(state.finiteShop);
    await Promise.resolve();
    await Promise.resolve();

    let buyerError: unknown = null;
    let buyerRan = false;
    const runConcurrentBuy = async () => {
        if (buyerRan) return;
        buyerRan = true;
        state.activeByPlayer.set(7, { id: 13 });
        try { await state.service.transactions.buy(state.buyer, "rare", "potion", 1, { reference: "buyer-race" }); }
        catch (error) { buyerError = error; }
    };
    state.hooks.onAdjustStock = async (delta) => { if (delta > 0) await runConcurrentBuy(); };
    state.hooks.onRemove = async (_target, name) => { if (name === "potion") await runConcurrentBuy(); };

    await assert.rejects(state.service.transactions.sell(state.seller, "rare", "potion", 1, { reference: "seller-race" }));
    assert.strictEqual(buyerRan, true, "concurrent buyer attempt should have run");
    assert.match(String(buyerError), /out of stock/i, "buyer must not buy unremoved stock");
    assert.strictEqual(state.bags.get(12)!.get("potion"), 1, "original seller character keeps the item");
    assert.strictEqual(state.bags.get(13)!.get("potion"), 0, "switched character receives nothing");
    assert.strictEqual(state.bags.get(20)!.get("potion"), 0, "colluding buyer receives no duplicate");
    assert.strictEqual(state.bags.get(20)!.get("native:galleons"), 100, "buyer keeps Galleons");
    assert.strictEqual(state.stocks.get("rare:potion"), 0, "finite stock stays at 0");
    assert.strictEqual(state.totalPotions(), 1, "total item count is conserved");
});

test("does not expose stock before payout succeeds and returns custom items to the original seller", async () => {
    const state = multiCharacterSetup();
    await state.service.start();
    state.service.shops.register(state.finiteShop);
    await Promise.resolve();
    await Promise.resolve();

    let buyerError: unknown = null;
    let buyerRan = false;
    state.hooks.onAdd = async (_target, name) => {
        if (name === "native:galleons" && !buyerRan) {
            buyerRan = true;
            // Seller switches to character 13 before payout settles; buyer tries to buy any credited stock.
            state.activeByPlayer.set(7, { id: 13 });
            try { await state.service.transactions.buy(state.buyer, "rare", "potion", 1, { reference: "buyer-during-pay" }); }
            catch (error) { buyerError = error; }
            throw new Error("payment refused");
        }
    };

    await assert.rejects(state.service.transactions.sell(state.seller, "rare", "potion", 1, { reference: "sell-pay-fail" }));
    assert.strictEqual(buyerRan, true);
    assert.match(String(buyerError), /out of stock/i, "buyer must not buy stock before payout succeeds");
    assert.strictEqual(state.bags.get(12)!.get("potion"), 1, "custom item restored to original character 12");
    assert.strictEqual(state.bags.get(13)!.get("potion"), 0, "switched character 13 did not get the item");
    assert.strictEqual(state.bags.get(20)!.get("potion"), 0, "buyer did not get a duplicate");
    assert.strictEqual(state.stocks.get("rare:potion"), 0);
    assert.strictEqual(state.transactions.get("sell-pay-fail")?.status, "compensated");
    assert.strictEqual(state.totalPotions(), 1);
});

test("does not duplicate items if finishing a sale fails after a buyer consumes the raised stock", async () => {
    const state = multiCharacterSetup();
    await state.service.start();
    state.service.shops.register(state.finiteShop);
    await Promise.resolve();
    await Promise.resolve();

    state.hooks.onFinish = async (reference, status) => {
        if (reference === "sell-finish-fail" && status === "completed") {
            const bought = await state.service.transactions.buy(state.buyer, "rare", "potion", 1, { reference: "buyer-legit" });
            assert.strictEqual(bought.status, "completed");
            throw new Error("ledger write lost");
        }
    };

    await assert.rejects(state.service.transactions.sell(state.seller, "rare", "potion", 1, { reference: "sell-finish-fail" }), /ledger write lost/);
    assert.strictEqual(state.bags.get(12)!.get("potion"), 0, "seller does not get the sold item back after buyer took it");
    assert.strictEqual(state.bags.get(12)!.get("native:galleons"), 4, "seller keeps the sale payout");
    assert.strictEqual(state.bags.get(20)!.get("potion"), 1, "buyer holds the single sold item");
    assert.strictEqual(state.stocks.get("rare:potion"), 0);
    assert.strictEqual(state.totalPotions(), 1, "total item count is conserved");
});

test("keeps purchases and open shop menus bound to the character that started them", async () => {
    const state = multiCharacterSetup();
    await state.service.start();
    const bankBalances = new Map<number, number>([[12, 50], [13, 0]]);
    state.service.currencies.register({
        id: "bank",
        resource: "hmp-test",
        label: "Bank",
        balance: (player) => bankBalances.get(state.activeByPlayer.get(player.id)!.id) || 0,
        debit: async (_player, amount, context) => {
            const bal = bankBalances.get(context.characterId) || 0;
            if (bal < amount) return false;
            bankBalances.set(context.characterId, bal - amount);
            // Player switches to character 13 right as debit completes.
            state.activeByPlayer.set(7, { id: 13 });
            return true;
        },
        credit: async (_player, amount, context) => {
            bankBalances.set(context.characterId, (bankBalances.get(context.characterId) || 0) + amount);
            return true;
        },
    });
    state.service.shops.register({
        id: "bank-shop",
        resource: "hmp-potions",
        label: "Bank Shop",
        currency: "bank",
        offers: [{ id: "potion", item: "potion", buyPrice: 10, stock: 2 }],
    });
    await Promise.resolve();
    await Promise.resolve();

    await assert.rejects(state.service.transactions.buy(state.seller, "bank-shop", "potion", 1, { reference: "buy-switch" }), /character changed/i);
    assert.strictEqual(bankBalances.get(12), 50, "original character refunded");
    assert.strictEqual(state.bags.get(13)!.get("potion"), 0, "switched character did not receive the item");
    assert.strictEqual(state.stocks.get("bank-shop:potion"), 2, "reserved stock returned");
    assert.strictEqual(state.transactions.get("buy-switch")?.status, "compensated");

    // Switching characters while the confirmation dialog is open cancels the menu trade.
    state.activeByPlayer.set(7, { id: 12 });
    state.contextChoices.push("potion", "buy");
    state.inputChoices.push({ quantity: 1 });
    state.hooks.onAlert = () => {
        state.activeByPlayer.set(7, { id: 13 });
        return "confirm";
    };
    assert.strictEqual(await state.service.shops.open(state.seller, "bank-shop"), null);
    assert.strictEqual(bankBalances.get(12), 50);
    assert.strictEqual(state.bags.get(13)!.get("potion"), 0);
    assert.strictEqual(state.stocks.get("bank-shop:potion"), 2);
});

test("drains active transactions on character unload and blocks cross-character Galleons refunds", async () => {
    const state = multiCharacterSetup();
    await state.service.start();
    state.service.shops.register(state.finiteShop);
    await Promise.resolve();
    await Promise.resolve();

    let releaseSale!: () => void;
    let enteredRemove!: () => void;
    const atRemove = new Promise<void>((resolve) => { enteredRemove = resolve; });
    state.hooks.onRemove = async (_target, name) => {
        if (name === "potion") {
            enteredRemove();
            await new Promise<void>((resolve) => { releaseSale = resolve; });
        }
    };

    const salePromise = state.service.transactions.sell(state.seller, "rare", "potion", 1, { reference: "drain-sale" });
    await atRemove;

    // Unloading an unrelated character returns immediately; unloading character 12 waits for the active sale.
    await state.service.onCharacterUnloading(99);
    let unloaded = false;
    const unloading = state.service.onCharacterUnloading(12).then(() => { unloaded = true; });
    await Promise.resolve();
    assert.strictEqual(unloaded, false, "character unload must wait for in-flight shop transaction");

    // The next player given this id is not locked out by the trade of the one who left.
    await assert.rejects(state.service.transactions.buy(state.seller, "rare", "potion", 1, { reference: "locked" }), /already in progress/i);
    state.service.disconnect(state.seller);
    await assert.rejects(state.service.transactions.buy(state.seller, "rare", "potion", 1, { reference: "after-dc" }), /out of stock/i);

    releaseSale();
    const completed = await salePromise;
    await unloading;
    assert.strictEqual(unloaded, true);
    assert.strictEqual(completed.status, "completed");
    assert.strictEqual(state.bags.get(12)!.get("native:galleons"), 4);
    assert.strictEqual(state.stocks.get("rare:potion"), 1);

    // Built-in Galleons provider must not refund character 12's purchase to character 13 after a switch.
    state.hooks.onRemove = undefined;
    state.bags.get(12)!.set("native:galleons", 20);
    state.bags.get(13)!.set("native:galleons", 0);
    state.hooks.onAdd = (_target, name) => {
        if (name === "potion") {
            state.activeByPlayer.set(7, { id: 13 });
            throw new Error("inventory full");
        }
    };
    await assert.rejects(state.service.transactions.buy(state.seller, "rare", "potion", 1, { reference: "galleons-refund-switch" }), /inventory full/);
    assert.strictEqual(state.bags.get(13)!.get("native:galleons"), 0, "character 13 must not receive character 12's Galleons refund");
    assert.strictEqual(state.stocks.get("rare:potion"), 1, "reserved stock is still returned when item was not granted");
    assert.strictEqual(state.transactions.get("galleons-refund-switch")?.status, "failed");
});

test("a trade that never ends holds up a character switch for ten seconds at most", async (context) => {
    const state = multiCharacterSetup();
    await state.service.start();
    state.service.shops.register(state.finiteShop);
    await Promise.resolve();
    await Promise.resolve();
    const atRemove = new Promise<void>((resolve) => {
        state.hooks.onRemove = () => { resolve(); return new Promise<void>(() => undefined); };
    });
    void state.service.transactions.sell(state.seller, "rare", "potion", 1, { reference: "stuck-sale" });
    await atRemove;

    context.mock.timers.enable({ apis: ["setTimeout"] });
    let unloaded = false;
    void state.service.onCharacterUnloading(12).then(() => { unloaded = true; });
    context.mock.timers.tick(9_999);
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(unloaded, false);
    context.mock.timers.tick(1);
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(unloaded, true);
});

test("rejects buy and sell confirmation after leaving the shop radius, and still succeeds in range", async () => {
    const state = setup();
    await state.service.start();
    state.service.shops.register(shop());

    // Buy: walk out of radius while confirmation alert is open.
    state.contextChoices.push("potion", "buy");
    state.inputChoices.push({ quantity: 2 });
    state.hooks.onAlert = () => { state.player.position = { x: 600, y: 0, z: 0 }; return "confirm"; };
    assert.strictEqual(await state.service.shops.open(state.player, "potions"), null);
    assert.strictEqual(state.counts.get("native:galleons"), 100, "remote buy must not debit Galleons");
    assert.strictEqual(state.counts.get("potion"), 2, "remote buy must not add items");
    assert.strictEqual(await state.service.stock.get("potions", "potion"), 5, "remote buy must not reserve stock");
    assert.strictEqual(state.transactions.size, 0, "remote buy must not create a ledger row");
    assert.match(JSON.stringify(state.notifications.at(-1)), /too far|left|range/i);

    // Sell: walk back in range to open, then walk out before confirming.
    state.player.position = { x: 50, y: 0, z: 0 };
    state.contextChoices.push("potion", "sell");
    state.inputChoices.push({ quantity: 1 });
    state.hooks.onAlert = () => { state.player.position = { x: 0, y: 300, z: 0 }; return "confirm"; };
    assert.strictEqual(await state.service.shops.open(state.player, "potions"), null);
    assert.strictEqual(state.counts.get("native:galleons"), 100, "remote sell must not credit Galleons");
    assert.strictEqual(state.counts.get("potion"), 2, "remote sell must not remove items");
    assert.strictEqual(await state.service.stock.get("potions", "potion"), 5, "remote sell must not change stock");
    assert.strictEqual(state.transactions.size, 0, "remote sell must not create a ledger row");

    // Early cancel: walking away after offer selection cancels before later prompts appear.
    state.player.position = { x: 0, y: 0, z: 0 };
    state.hooks.onAlert = undefined;
    const menusBefore = state.menus.length;
    const alertsBefore = state.alerts.length;
    state.contextChoices.push("potion", "buy");
    state.hooks.onContext = (call) => { if (call === menusBefore + 1) state.player.position = { x: 500, y: 0, z: 0 }; };
    assert.strictEqual(await state.service.shops.open(state.player, "potions"), null);
    assert.strictEqual(state.menus.length, menusBefore + 1, "direction menu must not open once out of range");
    assert.strictEqual(state.alerts.length, alertsBefore);
    state.hooks.onContext = undefined;
    state.contextChoices.length = 0;

    // Positive control: returning within radius lets normal purchase succeed.
    state.player.position = { x: 200, y: 0, z: 0 };
    state.contextChoices.push("potion", "buy");
    state.inputChoices.push({ quantity: 2 });
    state.alertChoices.push("confirm");
    const completed = await state.service.shops.open(state.player, "potions");
    assert.strictEqual(completed?.status, "completed");
    assert.strictEqual(state.counts.get("native:galleons"), 80);
    assert.strictEqual(state.counts.get("potion"), 4);
    assert.strictEqual(await state.service.stock.get("potions", "potion"), 3);
});

test("cancels pending shop flow on world, area, character change, or disconnect before confirmation", async () => {
    const state = setup();
    await state.service.start();
    state.service.shops.register({
        ...shop(),
        interaction: { position: { x: 0, y: 0, z: 0 }, radius: 250, areaId: "Hogsmeade", regionId: "HighStreet" },
    });

    // Virtual world change before confirmation.
    state.contextChoices.push("potion", "buy");
    state.inputChoices.push({ quantity: 1 });
    state.hooks.onAlert = () => { state.player.virtualWorld = 7; return "confirm"; };
    assert.strictEqual(await state.service.shops.open(state.player, "potions"), null);
    assert.strictEqual(state.transactions.size, 0, "world change must cancel before ledger write");

    // Area/region change at the same coordinates before confirmation.
    state.player.virtualWorld = 0;
    state.contextChoices.push("potion", "buy");
    state.inputChoices.push({ quantity: 1 });
    state.hooks.onAlert = () => { state.setLocation({ areaId: "Hogwarts", regionId: "GreatHall" }); return "confirm"; };
    assert.strictEqual(await state.service.shops.open(state.player, "potions"), null);
    assert.strictEqual(state.transactions.size, 0, "area change must cancel before ledger write");

    // Character switch before confirmation.
    state.setLocation({ areaId: "Hogsmeade", regionId: "HighStreet" });
    state.contextChoices.push("potion", "buy");
    state.inputChoices.push({ quantity: 1 });
    state.hooks.onAlert = () => { state.setCharacter(13); return "confirm"; };
    assert.strictEqual(await state.service.shops.open(state.player, "potions"), null);
    assert.strictEqual(state.transactions.size, 0, "character switch must cancel before ledger write");

    // Disconnect before confirmation cancels quietly without mutating state.
    state.setCharacter(12);
    const noticesBefore = state.notifications.length;
    state.contextChoices.push("potion", "buy");
    state.inputChoices.push({ quantity: 1 });
    state.hooks.onAlert = () => { state.service.disconnect(state.player); return "confirm"; };
    assert.strictEqual(await state.service.shops.open(state.player, "potions"), null);
    assert.strictEqual(state.transactions.size, 0);
    assert.strictEqual(state.notifications.length, noticesBefore, "disconnect cancels quietly");
    assert.strictEqual(state.counts.get("native:galleons"), 100);
    assert.strictEqual(await state.service.stock.get("potions", "potion"), 5);
});

test("revalidates proximity after async access checks inside buy before mutating state", async () => {
    const state = setup();
    await state.service.start();
    let allowCalls = 0;
    state.service.shops.register({
        ...shop(),
        requirements: {
            allow: async ({ direction }) => {
                allowCalls += 1;
                if (direction === "buy") {
                    await Promise.resolve();
                    // Player teleports away while async requirements check is in flight after confirmation.
                    state.player.position = { x: 900, y: 0, z: 0 };
                }
                return true;
            },
        },
    });
    state.contextChoices.push("potion", "buy");
    state.inputChoices.push({ quantity: 1 });
    state.alertChoices.push("confirm");
    assert.strictEqual(await state.service.shops.open(state.player, "potions"), null);
    assert.ok(allowCalls >= 2);
    assert.strictEqual(state.alerts.length, 1, "the final access check ran after confirmation");
    assert.strictEqual(state.counts.get("native:galleons"), 100);
    assert.strictEqual(state.counts.get("potion"), 2);
    assert.strictEqual(await state.service.stock.get("potions", "potion"), 5);
    assert.strictEqual(state.transactions.size, 0);
});

test("preserves remote shop opens, API-only shops and direct transactions", async () => {
    const state = setup();
    await state.service.start();
    state.service.shops.register(shop());
    state.service.shops.register({
        id: "remote-api",
        resource: "hmp-potions",
        label: "Owl Order",
        offers: [{ id: "potion", item: "potion", buyPrice: 10, stock: 5, maxQuantity: 10 }],
    });

    // Commands, quests and NPCs can open a shop away from its registered counter.
    state.player.position = { x: 9999, y: 0, z: 0 };
    state.contextChoices.push("potion", "buy");
    state.inputChoices.push({ quantity: 1 });
    state.alertChoices.push("confirm");
    const remote = await state.service.shops.open(state.player, "potions");
    assert.strictEqual(remote?.status, "completed");
    assert.strictEqual(state.transactions.size, 1);

    // Direct programmatic transactions on a physical shop still work for server scripts (e.g. quests).
    const direct = await state.service.transactions.buy(state.player, "potions", "potion", 1, { reference: "quest-direct" });
    assert.strictEqual(direct.status, "completed");

    // API-only shop (no interaction) still opens and completes at any coordinates while world/character stay unchanged.
    state.contextChoices.push("potion", "buy");
    state.inputChoices.push({ quantity: 1 });
    state.alertChoices.push("confirm");
    const apiOrder = await state.service.shops.open(state.player, "remote-api");
    assert.strictEqual(apiOrder?.status, "completed");

    // Even on an API-only shop, changing virtualWorld before confirmation cancels.
    state.contextChoices.push("potion", "buy");
    state.inputChoices.push({ quantity: 1 });
    state.hooks.onAlert = () => { state.player.virtualWorld = 9; return "confirm"; };
    assert.strictEqual(await state.service.shops.open(state.player, "remote-api"), null);
});

test("reads live player position, world, and presence via resolvePlayer even if the passed player object is stale", async () => {
    const state = setup();
    await state.service.start();
    state.service.shops.register(shop());
    let live: Player | null = { ...state.player, position: { x: 0, y: 0, z: 0 }, virtualWorld: 0 };
    const staleSnapshot = { ...state.player, position: { x: 0, y: 0, z: 0 }, virtualWorld: 0 };
    state.hooks.resolvePlayer = (id) => (id === staleSnapshot.id ? live : null);

    // Move only the live player; staleSnapshot keeps (0,0,0).
    state.contextChoices.push("potion", "buy");
    state.inputChoices.push({ quantity: 1 });
    state.hooks.onAlert = () => { live = { ...live!, position: { x: 700, y: 0, z: 0 } }; return "confirm"; };
    assert.strictEqual(await state.service.shops.open(staleSnapshot, "potions"), null);
    assert.strictEqual(state.transactions.size, 0);

    // Change virtualWorld on live player only.
    live = { ...staleSnapshot, position: { x: 0, y: 0, z: 0 }, virtualWorld: 0 };
    state.contextChoices.push("potion", "buy");
    state.inputChoices.push({ quantity: 1 });
    state.hooks.onAlert = () => { live = { ...live!, virtualWorld: 4 }; return "confirm"; };
    assert.strictEqual(await state.service.shops.open(staleSnapshot, "potions"), null);
    assert.strictEqual(state.transactions.size, 0);

    // Live player disappears from PlayerManager before playerDisconnect fires.
    live = { ...staleSnapshot, position: { x: 0, y: 0, z: 0 }, virtualWorld: 0 };
    state.contextChoices.push("potion", "buy");
    state.inputChoices.push({ quantity: 1 });
    state.hooks.onAlert = () => { live = null; return "confirm"; };
    assert.strictEqual(await state.service.shops.open(staleSnapshot, "potions"), null);
    assert.strictEqual(state.transactions.size, 0);
});
