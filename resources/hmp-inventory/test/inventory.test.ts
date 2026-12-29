import assert = require("node:assert");
import { test } from "node:test";
import registryModule = require("../server/registry");
import inventoryModule = require("../server/inventory");
import transfersModule = require("../server/transfers");
import nativeModule = require("../server/native");
import catalogModule = require("../server/native-catalog");
import resourceModule = require("../server/resource");
import configModule = require("../server/config");
import type { HmpInventoryUseContext, HmpNativeInventoryRow } from "../types";
import type { CharacterPayload, Core, Database, InventoryConfig, InventoryContainer, NativeBridge, Player, Repository } from "../server/internal";

const { createItemRegistry } = registryModule;
const { createInventory } = inventoryModule;
const { createTransferService } = transfersModule;
const { createNativeBridge } = nativeModule;
const { createNativeItems } = catalogModule;
const { createInventoryResource } = resourceModule;
const { loadConfig } = configModule;

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function hasCode(error: unknown, code: string): boolean {
    return error instanceof Error && "code" in error && error.code === code;
}

function catalogOf(definitions: HogwartsMpInventoryCatalogDefinition[]): HogwartsMpInventoryCatalog {
    return {
        info: () => ({ schemaVersion: 1, gameBuild: "test", definitions: definitions.length }),
        get: (itemId) => definitions.find((item) => item.itemId.toLowerCase() === itemId.toLowerCase()) || null,
        has: (itemId) => definitions.some((item) => item.itemId.toLowerCase() === itemId.toLowerCase()),
        list: () => definitions,
        holderPair: () => null,
    };
}

function setup(options: { useTimeoutMs?: number } = {}) {
    const stores = new Map<string, InventoryContainer>();
    let nextId = 1;
    const repository: Repository = {
        async ensureContainer(spec) {
            if (!stores.has(spec.key)) stores.set(spec.key, { id: nextId++, ...clone(spec), characterId: spec.characterId ?? null, metadata: spec.metadata ?? {}, items: [] });
            return clone(stores.get(spec.key)!);
        },
        async createNamedContainer(spec) { return this.ensureContainer(spec); },
        async getContainer(key) { return stores.has(key) ? clone(stores.get(key)!) : null; },
        async mutateContainer<T>(key: string, work: (container: InventoryContainer) => T | Promise<T>) {
            const draft = clone(stores.get(key)!);
            const result = await work(draft);
            stores.set(key, draft);
            return { container: clone(draft), result };
        },
        async mutateContainers<T>(keys: string[], work: (containers: Map<string, InventoryContainer>) => T | Promise<T>) {
            const wanted = [...new Set(keys)].sort();
            const drafts = new Map(wanted.map((key) => [key, clone(stores.get(key)!)]));
            if ([...drafts.values()].some((container) => !container)) throw new Error("test container not found");
            const result = await work(drafts);
            for (const [key, container] of drafts) stores.set(key, clone(container));
            return { containers: wanted.map((key) => clone(drafts.get(key)!)), result };
        },
        async deleteContainer(key) { return stores.delete(key); },
        async loadNative() { return []; },
        async saveNative(_characterId, rows) { return clone(rows); },
    };
    const registry = createItemRegistry();
    for (const item of createNativeItems(catalogOf([
        { itemId: "WoundCleaning", itemType: "PotionUsable", holder: "HealthPotionStorage", maxStack: 25, kind: "item", inventoryable: true, persistent: true, consumable: true, usableFromInventory: true },
    ]))) registry.register(item);
    const nativeRows: HmpNativeInventoryRow[] = [];
    const nativeUses: Array<{ itemId: string; variation?: string }> = [];
    const native: NativeBridge = {
        list: () => clone(nativeRows),
        async give(_player, definition, amount) { nativeRows.push({ itemId: String(definition?.nativeId), holder: String(definition?.holder), count: amount }); return amount; },
        async remove(_player, definition, amount) {
            const row = nativeRows.find((item) => item.itemId === definition?.nativeId);
            if (!row || row.count < amount) throw new Error("not enough");
            row.count -= amount;
            if (!row.count) nativeRows.splice(nativeRows.indexOf(row), 1);
            return amount;
        },
        async use(_player, definition, options) {
            nativeUses.push({ itemId: String(definition?.nativeId), variation: options?.variation });
            const row = nativeRows.find((item) => item.itemId === definition?.nativeId && (!options?.variation || item.variation === options.variation));
            if (!row || row.count < 1) throw new Error("not enough");
            row.count--;
            if (!row.count) nativeRows.splice(nativeRows.indexOf(row), 1);
            return true;
        },
        async attach() { return true; },
        async save() { return true; },
        async onUpdated() { return true; },
        async onChanged() { return true; },
        detach() { return true; },
        setGearCapacity: () => false,
        gearCapacity: () => null,
        async flush() {},
        status: () => ({ active: 0, pendingWrites: 0 }),
    };
    const clientEvents: Array<{ name: string; payload: unknown }> = [];
    const player: Player = { id: 7, nickname: "Poppy", position: { x: 0, y: 0, z: 0 }, emit(name, payload) { clientEvents.push({ name, payload }); }, teleport: () => 0 };
    const character = { id: 12, name: "Poppy Sweeting" };
    const emitted: Array<{ name: string; payload: unknown }> = [];
    const core = { characters: { active: (candidate: Player) => candidate === player ? character : null } } as unknown as Core;
    const events = { emit: (name: string, payload: unknown) => emitted.push({ name, payload }) };
    const config: InventoryConfig = {
        slots: 3,
        maxWeight: 5,
        autoSaveMs: 0,
        allowInventoryCommand: true,
        items: [],
        startingItems: [],
        gearCapacity: null,
        ui: { url: "fw://resources/hmp-inventory/dist/index.html" },
    };
    const service = createInventory({ repository, registry, native, core, events, config, useTimeoutMs: options.useTimeoutMs });
    const transfers = createTransferService({ repository, registry, core, events, config });
    return { inventory: service.api, service, transfers, repository, registry, native, nativeRows, nativeUses, stores, player, character, core, events, config, emitted, clientEvents };
}

test("builds native definitions from InventoryCatalog while preserving curated aliases", () => {
    const definitions: HogwartsMpInventoryCatalogDefinition[] = [
        { itemId: "WoundCleaning", itemType: "PotionUsable", holder: "HealthPotionStorage", maxStack: 25, kind: "item", inventoryable: true, persistent: true, consumable: true, usableFromInventory: true, economyValue: 20 },
        { itemId: "Back_001_Common", itemType: "GearStated", holder: "ActorBackpack", maxStack: 1, kind: "gear", inventoryable: true, persistent: true, consumable: false, usableFromInventory: false },
        { itemId: "Knuts", itemType: "SPECIAL", holder: "ResourceInventory", maxStack: 999999, kind: "item", inventoryable: true, persistent: false, consumable: false, usableFromInventory: false },
    ];
    const items = createNativeItems(catalogOf(definitions));
    assert.strictEqual(items[0].name, "native:wiggenweld_potion");
    assert.strictEqual(items[0].usable, true);
    assert.strictEqual(items[0].referenceValue, 20);
    assert.strictEqual(items[1].referenceValue, undefined);
    const catalogRegistry = createItemRegistry();
    assert.strictEqual(catalogRegistry.register(items[0]).referenceValue, 20);
    assert.strictEqual(catalogRegistry.register({ name: "tonic", resource: "test", referenceValue: 12.9 }).referenceValue, 12);
    assert.strictEqual(catalogRegistry.register({ name: "scrap", resource: "test", referenceValue: 0 }).referenceValue, undefined);
    assert.strictEqual(items[1].name, "native:back_001_common");
    assert.strictEqual(items[1].kind, "gear");
    assert.strictEqual(items[2].name, "native:galleons");
    assert.deepStrictEqual(items[2].aliases, ["native:knuts"]);
    assert.match(String(items[2].icon), /coin\.svg$/);
    const registry = createItemRegistry();
    registry.register(items[2]);
    assert.strictEqual(registry.get("native:galleons")?.name, "native:galleons");
    assert.strictEqual(registry.get("native:knuts")?.name, "native:galleons");
    assert.strictEqual(registry.get("Knuts")?.name, "native:galleons");
    assert.strictEqual(registry.get("KNUTS")?.name, "native:galleons");
    assert.strictEqual(registry.fromNative("Knuts")?.name, "native:galleons");
    assert.strictEqual(registry.list().length, 1);
    assert.throws(() => registry.register({ name: "native:knuts", nativeId: "OtherCurrency", resource: "test" }), /already an alias/);
});

test("custom items stack by name and metadata and expose icon-ready rows", async () => {
    const { inventory, registry, player } = setup();
    registry.register({ name: "sealed_letter", label: "Sealed Letter", icon: "http://example/items/letter.png", maxStack: 2, weight: 1, resource: "test" });
    await inventory.add(player, "sealed_letter", 3, { metadata: { seal: "red" } });
    let view = await inventory.get(player);
    assert.deepStrictEqual(view.custom.map((row) => [row.slot, row.amount, row.metadata.seal]), [[1, 2, "red"], [2, 1, "red"]]);
    assert.strictEqual(view.weight, 3);
    assert.strictEqual(view.custom[0].icon, "http://example/items/letter.png");

    await inventory.add(player, "sealed_letter", 1, { metadata: { seal: "blue" } });
    view = await inventory.get(player);
    assert.strictEqual(view.usedSlots, 3);
    assert.strictEqual(await inventory.count(player, "sealed_letter"), 4);
    assert.strictEqual(await inventory.count(player, "sealed_letter", { metadata: { seal: "blue" } }), 1);
});

test("reading a character's inventory writes nothing once its container exists", async () => {
    const { inventory, registry, repository, player } = setup();
    registry.register({ name: "sealed_letter", label: "Sealed Letter", maxStack: 2, weight: 1, resource: "test" });
    const ensureContainer = repository.ensureContainer.bind(repository);
    let created = 0;
    repository.ensureContainer = async (spec) => { created++; return ensureContainer(spec); };
    assert.deepStrictEqual((await inventory.get(player)).custom, []);
    assert.strictEqual(created, 1, "a container that does not exist yet is still created");
    await inventory.add(player, "sealed_letter", 1);
    assert.strictEqual(await inventory.count(player, "sealed_letter"), 1);
    assert.strictEqual(await inventory.has(player, "sealed_letter", 2), false);
    assert.deepStrictEqual((await inventory.get(player)).custom.map((row) => row.name), ["sealed_letter"]);
    await inventory.remove(player, "sealed_letter", 1);
    assert.strictEqual(created, 1);
});

test("an exact fit does not depend on the order of fractional weights", async () => {
    const { inventory, registry, config } = setup();
    config.maxWeight = 60;
    config.slots = 4;
    for (const [name, weight] of Object.entries({ copper: 16.1, brass: 16.3, crystal: 27.6, paper: 0.00001 })) {
        registry.register({ name, label: name, weight, resource: "test" });
    }
    for (const [id, order] of [[12, ["copper", "crystal", "brass"]], [13, ["copper", "brass", "crystal"]]] as const) {
        for (const name of order) await inventory.add(id, name, 1);
        assert.strictEqual((await inventory.get(id)).weight, 60);
        await assert.rejects(() => inventory.add(id, "paper", 1), (error) => hasCode(error, "HMP_INVENTORY_OVERWEIGHT"));
        assert.strictEqual(await inventory.count(id, "paper"), 0);
    }
});

test("the last fractional stack fits a full-weight transfer and the next unit stays at its source", async () => {
    const { transfers, registry, repository, stores } = setup();
    registry.register({ name: "tonic", label: "Tonic", weight: 0.6, maxStack: 6, resource: "test" });
    for (const key of ["stash:source", "stash:shelf"]) {
        await repository.createNamedContainer({ key, label: key, slots: 36, maxWeight: 60, metadata: {} });
    }
    const row = (slot: number, amount: number) => ({ slot, name: "tonic", amount, metadata: {} });
    stores.get("stash:source")!.items.push(row(1, 2));
    stores.get("stash:shelf")!.items.push(...Array.from({ length: 16 }, (_, i) => row(i + 1, 6)), row(17, 3));
    const move = () => transfers.move({ from: "stash:source", to: "stash:shelf", fromSlot: 1, amount: 1 });
    await move();
    assert.strictEqual(stores.get("stash:shelf")!.items[16].amount, 4);
    assert.strictEqual(stores.get("stash:source")!.items[0].amount, 1);
    const full = clone([...stores.entries()]);
    await assert.rejects(move, (error) => hasCode(error, "HMP_INVENTORY_OVERWEIGHT"));
    assert.deepStrictEqual([...stores.entries()], full);
});

test("capacity failures are atomic", async () => {
    const { inventory, registry, player } = setup();
    registry.register({ name: "stone", label: "Heavy Stone", maxStack: 10, weight: 3, resource: "test" });
    await inventory.add(player, "stone", 1);
    await assert.rejects(() => inventory.add(player, "stone", 1), (error) => hasCode(error, "HMP_INVENTORY_OVERWEIGHT"));
    assert.strictEqual(await inventory.count(player, "stone"), 1);

    registry.register({ name: "unique_note", unique: true, weight: 0, resource: "test" });
    await inventory.add(player, "unique_note", 2);
    await assert.rejects(() => inventory.add(player, "unique_note", 1), (error) => hasCode(error, "HMP_INVENTORY_FULL"));
    assert.strictEqual(await inventory.count(player, "unique_note"), 2);
});

test("native potion grants stay in the game bridge and appear in the unified view", async () => {
    const { inventory, nativeRows, player } = setup();
    await inventory.add(player, "native:wiggenweld_potion", 3);
    assert.deepStrictEqual(nativeRows, [{ itemId: "WoundCleaning", holder: "HealthPotionStorage", count: 3 }]);
    const view = await inventory.get(player);
    assert.strictEqual(view.custom.length, 0);
    assert.strictEqual(view.native[0].label, "Wiggenweld Potion");
    assert.strictEqual(view.native[0].source, "native");
    assert.strictEqual(await inventory.has(player, "native:wiggenweld_potion", 3), true);
});

test("the unified view counts native rows toward usedSlots and weight", async () => {
    const { inventory, registry, player } = setup();
    registry.register({ name: "sealed_letter", label: "Sealed Letter", maxStack: 5, weight: 1, resource: "test" });
    await inventory.add(player, "sealed_letter", 2);
    assert.strictEqual((await inventory.get(player)).usedSlots, 1);

    await inventory.add(player, "native:wiggenweld_potion", 3);
    const view = await inventory.get(player);
    assert.strictEqual(view.native.length, 1);
    assert.strictEqual(view.usedSlots, 2);
    assert.strictEqual(view.weight, 2);
});

test("a failing change listener does not undo a committed add, remove, move or use", async () => {
    const { inventory, registry, player, events } = setup();
    const failing = events as unknown as { emit: (name: string) => unknown };
    failing.emit = (name: string) => {
        if (name === "hmp:inventory:using") return undefined;
        return Promise.reject(new AggregateError([new Error("listener failed")]));
    };
    registry.register({ name: "tonic", maxStack: 4, consumable: true, resource: "test", use: async () => {} });
    assert.strictEqual(await inventory.add(player, "tonic", 3), 3);
    assert.strictEqual(await inventory.remove(player, "tonic", 1), 1);
    assert.strictEqual(await inventory.move(player, 1, 2), true);
    assert.strictEqual(await inventory.use(player, 2), true);
    assert.strictEqual(await inventory.add(player, "native:wiggenweld_potion", 2), 2);
    assert.strictEqual(await inventory.remove(player, "native:wiggenweld_potion", 1), 1);
    assert.strictEqual(await inventory.count(player, "tonic"), 1);
    assert.strictEqual(await inventory.count(player, "native:wiggenweld_potion"), 1);
});

test("native use routes through the Framework and waits for its accepted decrement", async () => {
    const { inventory, nativeRows, nativeUses, player, emitted } = setup();
    await inventory.add(player, "native:wiggenweld_potion", 2);
    assert.strictEqual((await inventory.get(player)).native[0].usable, true);
    assert.strictEqual(await inventory.use(player, { source: "native", itemId: "WoundCleaning" }), true);
    assert.deepStrictEqual(nativeUses, [{ itemId: "WoundCleaning", variation: "" }]);
    assert.strictEqual(nativeRows[0].count, 1);
    assert.ok(emitted.some((event) => event.name === "hmp:inventory:used"));
});

test("usable custom items are consumed only after an accepted server handler", async () => {
    const { inventory, registry, player, emitted } = setup();
    let uses = 0;
    registry.register({ name: "tonic", maxStack: 4, consumable: true, resource: "test", use: async () => { uses++; } });
    await inventory.add(player, "tonic", 2);
    assert.strictEqual(await inventory.use(player, 1), true);
    assert.strictEqual(uses, 1);
    assert.strictEqual(await inventory.count(player, "tonic"), 1);
    assert.ok(emitted.some((event) => event.name === "hmp:inventory:used"));
});

test("a use is cancelled or kept from another resource, whose handler gets a copy of the context", async () => {
    const { inventory, registry, player, emitted, events, nativeRows, nativeUses } = setup();
    // As on the host: what another resource changes on the context is lost, but functions still call back.
    let listener: (context: HmpInventoryUseContext<Player>) => unknown = () => {};
    const emit = events.emit;
    events.emit = ((name: string, payload: unknown) => {
        emit(name, payload);
        return name === "hmp:inventory:using" ? listener({ ...payload as HmpInventoryUseContext<Player> }) : undefined;
    }) as never;
    let handler = listener;
    registry.register({ name: "tonic", maxStack: 4, consumable: true, resource: "test", use: (context: HmpInventoryUseContext<Player>) => handler({ ...context }) });
    registry.register({ name: "lantern", maxStack: 4, consumable: false, usable: true, resource: "test", use: (context: HmpInventoryUseContext<Player>) => handler({ ...context }) });
    await inventory.add(player, "tonic", 1);
    await inventory.add(player, "lantern", 1);
    const used = () => emitted.splice(0).filter((event) => event.name === "hmp:inventory:used").length;

    handler = (context) => context.cancel();
    assert.strictEqual(await inventory.use(player, 1), false);
    let effects = 0;
    handler = () => { effects++; };
    listener = async (context) => { await new Promise((resolve) => setImmediate(resolve)); context.cancel(); };
    assert.strictEqual(await inventory.use(player, 1), false);
    assert.strictEqual(effects, 0, "a use a listener refused still had its effect");
    assert.deepStrictEqual([await inventory.count(player, "tonic"), used()], [1, 0], "a cancelled use still took the item");

    listener = (context) => context.setConsume(false);
    assert.strictEqual(await inventory.use(player, 1), true);
    assert.deepStrictEqual([await inventory.count(player, "tonic"), used()], [1, 1], "a use that keeps its item took it");
    listener = (context) => context.setConsume(true);
    assert.strictEqual(await inventory.use(player, 2), true);
    assert.strictEqual(await inventory.count(player, "lantern"), 0);

    await inventory.add(player, "native:wiggenweld_potion", 2);
    listener = (context) => context.cancel();
    const rows = structuredClone(nativeRows);
    assert.strictEqual(await inventory.use(player, { source: "native", itemId: "WoundCleaning" }), false);
    assert.deepStrictEqual([nativeRows, nativeUses], [rows, []], "a cancelled native use still reached the game");
});

test("a use has no effect when its item or its hold is gone by the time the listeners answer", async () => {
    const { service, inventory, registry, player, events, emitted, nativeUses } = setup({ useTimeoutMs: 30 });
    let answer = () => {};
    events.emit = ((name: string) => name === "hmp:inventory:using" ? new Promise<void>((resolve) => { answer = resolve; }) : emitted.push({ name, payload: null })) as never;
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    let effects = 0;
    registry.register({ name: "tonic", maxStack: 4, consumable: true, resource: "test", use: () => { effects++; } });
    await inventory.add(player, "tonic", 1, { metadata: { brewer: "Poppy" } });
    await inventory.add(player, "tonic", 1, { metadata: { brewer: "Garreth" } });
    await inventory.add(player, "native:wiggenweld_potion", 1);

    const given = inventory.use(player, 1);
    await settle();
    await inventory.remove(player, "tonic", 1, { metadata: { brewer: "Poppy" } });
    answer();
    assert.deepStrictEqual([await given, effects], [false, 0], "a tonic given away was still drunk");

    for (const target of [2, { source: "native" as const, itemId: "WoundCleaning" }]) {
        const switched = inventory.use(player, target);
        await settle();
        service.releaseUses(player);
        answer();
        assert.deepStrictEqual([await switched, effects, nativeUses.length], [false, 0, 0], "a use went on after its character unloaded");

        const slow = inventory.use(player, target);
        await new Promise((resolve) => setTimeout(resolve, 60));
        answer();
        assert.deepStrictEqual([await slow, effects, nativeUses.length], [false, 0, 0], "a use went on after another one could start");
    }

    const moved = inventory.use(player, 2);
    await settle();
    await inventory.move(player, 2, 3);
    answer();
    assert.deepStrictEqual([await moved, effects, await inventory.count(player, "tonic")], [true, 1, 0], "an item moved to another slot could not be used");
});

test("a character uses one item at a time, so a second pick cannot run an effect again", async () => {
    const { inventory, registry, player } = setup();
    let uses = 0;
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    registry.register({ name: "tonic", maxStack: 4, consumable: true, resource: "test", use: async () => { uses++; await held; } });
    await inventory.add(player, "tonic", 1);
    const picks = Promise.allSettled([inventory.use(player, 1), inventory.use(player, 1)]);
    await new Promise((resolve) => setImmediate(resolve));
    release();
    const [first, second] = await picks;
    assert.deepStrictEqual(first, { status: "fulfilled", value: true });
    assert.strictEqual(second.status === "rejected" && (second.reason as { code?: string }).code, "HMP_INVENTORY_BUSY");
    assert.strictEqual(uses, 1);
    assert.strictEqual(await inventory.count(player, "tonic"), 0);
    await assert.rejects(inventory.use(player, 1), /That slot is empty/);
});

test("a used item is taken from the character who used it, after a switch or a disconnect", async () => {
    const { inventory, registry, player, core, emitted } = setup();
    const gates: Array<() => void> = [];
    registry.register({ name: "tonic", maxStack: 4, consumable: true, resource: "test", use: () => new Promise<void>((resolve) => { gates.push(resolve); }) });
    const play = (id: number | null) => { core.characters.active = (() => id === null ? null : { id, name: `Character ${id}` }) as never; };
    await inventory.add(12, "tonic", 2);
    await inventory.add(13, "tonic", 2);
    const settle = () => new Promise((resolve) => setImmediate(resolve));

    const switched = inventory.use(player, 1);
    await settle();
    play(13);
    gates[0]();
    assert.strictEqual(await switched, true);
    assert.deepStrictEqual([await inventory.count(12, "tonic"), await inventory.count(13, "tonic")], [1, 2], "the new character paid for the old one's tonic");
    const change = emitted.filter((event) => event.name === "hmp:inventory:changed").at(-1)!.payload as { player: unknown; character: { id: number } };
    assert.deepStrictEqual([change.player, change.character.id], [null, 12]);

    play(12);
    const left = inventory.use(player, 1);
    await settle();
    play(null);
    gates[1]();
    assert.strictEqual(await left, true);
    assert.strictEqual(await inventory.count(12, "tonic"), 0, "a player who left kept the tonic they drank");
});

test("a use that never settles stops holding the character once the timeout passes", async () => {
    const { inventory, registry, player } = setup({ useTimeoutMs: 20 });
    const gates: Array<() => void> = [];
    registry.register({ name: "tonic", maxStack: 4, resource: "test", use: () => new Promise<void>((resolve) => { gates.push(resolve); }) });
    await inventory.add(player, "tonic", 1);
    const first = inventory.use(player, 1);
    await assert.rejects(inventory.use(player, 1), (error) => hasCode(error, "HMP_INVENTORY_BUSY"));
    await new Promise((resolve) => setTimeout(resolve, 40));
    const second = inventory.use(player, 1);
    await new Promise((resolve) => setImmediate(resolve));
    gates[0]();
    assert.strictEqual(await first, true);
    await assert.rejects(inventory.use(player, 1), (error) => hasCode(error, "HMP_INVENTORY_BUSY"));
    gates[1]();
    assert.strictEqual(await second, true);
});

test("a player who unloads or leaves during a use does not keep the character's lock", async () => {
    const { service, transfers, repository, registry, native, player, character, core, events, config } = setup({ useTimeoutMs: 1000 });
    const database = { ready: async () => true, migrate: async () => ({ applied: [] }) } as unknown as Database;
    const resource = createInventoryResource({
        database, repository, registry, inventory: service, transfers, native, core, events, config,
        migrations: [], logger: { info: () => true, warn: () => true, error: () => true }, listPlayers: () => [player],
    });
    let hang = true;
    registry.register({ name: "tonic", maxStack: 4, resource: "test", use: async () => { if (hang) await new Promise<void>(() => {}); } });
    await service.api.add(player, "tonic", 1);
    void service.api.use(player, 1);
    await assert.rejects(service.api.use(player, 1), (error) => hasCode(error, "HMP_INVENTORY_BUSY"));
    await resource.onCharacterUnloading({ session: { player }, character } as unknown as CharacterPayload);
    void service.api.use(player, 1);
    await assert.rejects(service.api.use(player, 1), (error) => hasCode(error, "HMP_INVENTORY_BUSY"));
    resource.disconnect(player);
    hang = false;
    assert.strictEqual(await service.api.use(player, 1), true);
});

test("slot moves swap occupied custom slots without touching native rows", async () => {
    const { inventory, registry, player } = setup();
    registry.register({ name: "letter", maxStack: 1, resource: "test" });
    registry.register({ name: "badge", maxStack: 1, resource: "test" });
    await inventory.add(player, "letter");
    await inventory.add(player, "badge");
    await inventory.move(player, 1, 2);
    assert.deepStrictEqual((await inventory.get(player)).custom.map((row) => [row.slot, row.name]), [[1, "badge"], [2, "letter"]]);
});

test("atomically transfers exact custom stacks between character and named containers", async () => {
    const { inventory, transfers, repository, registry, player, stores, emitted } = setup();
    registry.register({ name: "sealed_letter", label: "Sealed Letter", maxStack: 2, weight: 1, resource: "test" });
    await inventory.add(player, "sealed_letter", 3, { metadata: { seal: "red" } });
    await repository.createNamedContainer({ key: "stash:owlery", label: "Owlery", slots: 4, maxWeight: 10, metadata: { kind: "stash" } });

    const moved = await transfers.move({ from: player, to: "stash:owlery", fromSlot: 1, amount: 1, toSlot: 3 });
    assert.strictEqual(moved.item, "sealed_letter");
    assert.strictEqual(moved.amount, 1);
    assert.deepStrictEqual(moved.metadata, { seal: "red" });
    assert.deepStrictEqual(stores.get("character:12")?.items.map((row) => [row.slot, row.amount]), [[1, 1], [2, 1]]);
    assert.deepStrictEqual(stores.get("stash:owlery")?.items.map((row) => [row.slot, row.amount]), [[3, 1]]);
    assert.ok(emitted.some((event) => event.name === "hmp:inventory:transferred"));
});

test("rolls both containers back when destination capacity rejects a transfer", async () => {
    const { inventory, transfers, repository, registry, player, stores } = setup();
    registry.register({ name: "stone", label: "Heavy Stone", maxStack: 10, weight: 2, resource: "test" });
    await inventory.add(player, "stone", 2);
    await repository.createNamedContainer({ key: "stash:tiny", label: "Tiny Box", slots: 1, maxWeight: 1, metadata: {} });
    const before = clone([...stores.entries()]);
    await assert.rejects(() => transfers.move({ from: player, to: "stash:tiny", fromSlot: 1, amount: 1 }), (error) => hasCode(error, "HMP_INVENTORY_OVERWEIGHT"));
    assert.deepStrictEqual([...stores.entries()], before);
});

test("refuses to treat a native definition as a database-container item", async () => {
    const { transfers, repository, player, stores } = setup();
    await repository.ensureContainer({ key: "character:12", characterId: 12, label: "Inventory", slots: 3, maxWeight: 5, metadata: {} });
    await repository.createNamedContainer({ key: "stash:test", label: "Test", slots: 3, maxWeight: 5, metadata: {} });
    stores.get("character:12")!.items.push({ slot: 1, name: "native:wiggenweld_potion", amount: 1, metadata: {} });
    await assert.rejects(() => transfers.move({ from: player, to: "stash:test", fromSlot: 1 }), (error) => hasCode(error, "HMP_INVENTORY_NATIVE_TRANSFER_UNSUPPORTED"));
    assert.strictEqual(stores.get("character:12")!.items[0].amount, 1);
    assert.strictEqual(stores.get("stash:test")!.items.length, 0);
});

test("native snapshots restore per character and save through Foundations", async () => {
    const calls: unknown[][] = [];
    const saved: Array<{ characterId: number; rows: HmpNativeInventoryRow[] }> = [];
    interface TestInventory extends HogwartsMpNativeInventory { rows: HmpNativeInventoryRow[] }
    const inventory: TestInventory = {
            rows: [],
            revision: 1,
            replace(rows, callback) { calls.push(["replace", clone(rows)]); this.rows = clone(rows); Object.defineProperty(this, "revision", { value: 2, writable: true }); callback?.(null, { revision: this.revision, rows: this.rows.length }); },
            list() { return clone(this.rows); },
            count: () => 0,
            has: () => false,
            clear(callback) { this.rows = []; callback?.(null, { revision: this.revision, rows: 0 }); },
            native: () => ({ items: clone(inventory.rows), sequence: 1, appliedRevision: inventory.revision, applyErrors: [] }),
            async waitForRevision(revision) { calls.push(["waitForRevision", revision]); return { items: clone(this.rows), sequence: 1, appliedRevision: revision, applyErrors: [] }; },
            give(_itemId, _amount, _options, callback) { callback?.(null, { revision: this.revision, rows: this.rows.length }); },
            remove(_itemId, _amount, _options, callback) { callback?.(null, { revision: this.revision, rows: this.rows.length }); },
            patch(_operations, _options, callback) { callback?.(null, { revision: this.revision, rows: this.rows.length }); },
            move(_itemId, _options, callback) { callback?.(null, { revision: this.revision, rows: this.rows.length }); },
            adoptNative(_adoptionId, _options, callback) { callback?.(null, { revision: this.revision, rows: this.rows.length }); },
            use(_itemId, _options, callback) { callback?.(null, { revision: this.revision, rows: this.rows.length }); return 1; },
    };
    const player: Player = {
        id: 4,
        nickname: "Poppy",
        position: { x: 0, y: 0, z: 0 },
        emit() {},
        teleport: () => 0,
        inventory,
    };
    const repository: Repository = {
        async ensureContainer() { throw new Error("unused test repository method"); },
        async createNamedContainer() { throw new Error("unused test repository method"); },
        async getContainer() { return null; },
        async mutateContainer() { throw new Error("unused test repository method"); },
        async mutateContainers() { throw new Error("unused test repository method"); },
        async deleteContainer() { return false; },
        loadNative: async () => [{ itemId: "WoundCleaning", holder: "HealthPotionStorage", count: 2, kind: "item" }],
        saveNative: async (characterId: number, rows: HmpNativeInventoryRow[]) => { saved.push({ characterId, rows: clone(rows) }); return rows; },
    };
    const core = { characters: { active: () => ({ id: 9 }) } } as unknown as Core;
    const bridge = createNativeBridge({ repository, core, logger: { info: () => true, warn: () => true, error: () => true } });
    assert.strictEqual(await bridge.attach(player, { id: 9 }), true);
    assert.deepStrictEqual(calls, [
        ["replace", [{ itemId: "WoundCleaning", holder: "HealthPotionStorage", count: 2, kind: "item" }]],
        ["waitForRevision", 2],
    ]);
    inventory.rows[0].count = 1;
    await bridge.onUpdated(player, inventory.rows);
    await bridge.flush();
    assert.deepStrictEqual(saved.at(-1), { characterId: 9, rows: [{ itemId: "WoundCleaning", holder: "HealthPotionStorage", count: 1, kind: "item" }] });

    const savedBeforeDisconnect = clone(saved);
    inventory.rows = [];
    Object.defineProperty(inventory, "revision", { value: 0, writable: true });
    assert.strictEqual(await bridge.save(player, { id: 9 }), false);
    await bridge.flush();
    assert.deepStrictEqual(saved, savedBeforeDisconnect);

    Object.defineProperty(inventory, "revision", { value: 3, writable: true });
    assert.strictEqual(await bridge.save(player, { id: 9 }), true);
    await bridge.flush();
    assert.deepStrictEqual(saved.at(-1), { characterId: 9, rows: [] });
});

test("a give, remove or use the host committed counts whether or not the client confirms it", async () => {
    const warnings: string[] = [];
    let revision = 1;
    const committed = (callback?: (error: null, result: { revision: number; rows: number }) => void) => { revision++; callback?.(null, { revision, rows: 0 }); };
    const inventory = {
        get revision() { return revision; },
        give(_itemId: string, _amount: number, _options: unknown, callback?: (error: null, result: { revision: number; rows: number }) => void) { committed(callback); },
        remove(_itemId: string, _amount: number, _options: unknown, callback?: (error: null, result: { revision: number; rows: number }) => void) { committed(callback); },
        use(_itemId: string, _options: unknown, callback?: (error: null, result: { revision: number; rows: number }) => void) { committed(callback); },
        waitForRevision: async () => { throw Object.assign(new Error("Player disconnected before the requested inventory revision settled"), { code: "PLAYER_DISCONNECTED" }); },
    };
    const player = { id: 7, nickname: "Imelda", position: { x: 0, y: 0, z: 0 }, emit() {}, teleport: () => 0, inventory } as unknown as Player;
    const bridge = createNativeBridge({ repository: {} as Repository, core: {} as Core, logger: { info: () => true, warn: (message: string) => { warnings.push(message); return true; }, error: () => true } });
    const galleons = { name: "galleons", label: "Galleons", native: true, nativeId: "Galleons" } as never;

    assert.strictEqual(await bridge.give(player, galleons, 500), 500);
    assert.strictEqual(await bridge.remove(player, galleons, 200), 200);
    assert.strictEqual(await bridge.use(player, galleons), true);
    assert.strictEqual(warnings.length, 3);
    assert.match(warnings[0], /#7.*give.*revision 2/);

    // A change the host itself refuses is still an error: nothing was committed.
    inventory.give = (_itemId, _amount, _options, callback) => { (callback as unknown as (error: Error, result: null) => void)(new Error("stack limit"), null); };
    await assert.rejects(bridge.give(player, galleons, 1), /stack limit/);
});

test("a worn item's appearance override survives a save and restore, and a non-GearID is dropped alone", async () => {
    const replaced: HmpNativeInventoryRow[][] = [];
    const saved: HmpNativeInventoryRow[][] = [];
    interface TestInventory extends HogwartsMpNativeInventory { rows: HmpNativeInventoryRow[] }
    const inventory = {
        rows: [],
        revision: 1,
        replace(rows: HmpNativeInventoryRow[], callback?: (error: null, result: { revision: number; rows: number }) => void) {
            replaced.push(clone(rows));
            inventory.rows = clone(rows);
            Object.defineProperty(inventory, "revision", { value: 2, writable: true });
            callback?.(null, { revision: 2, rows: rows.length });
        },
        list: () => clone(inventory.rows),
        native: () => ({ items: clone(inventory.rows), sequence: 1, appliedRevision: inventory.revision, applyErrors: [] }),
        waitForRevision: async (revision: number) => ({ items: clone(inventory.rows), sequence: 1, appliedRevision: revision, applyErrors: [] }),
    } as unknown as TestInventory;
    const player = { id: 5, nickname: "Ominis", position: { x: 0, y: 0, z: 0 }, emit() {}, teleport: () => 0, inventory } as unknown as Player;
    const cloak = { itemId: "Back_002_Rare", holder: "ActorBackpack", count: 1, variation: "v1", kind: "gear" as const, identified: true, equipped: true };
    const robe = { itemId: "Outfit_002_Basic", holder: "ActorBackpack", count: 1, variation: "v2", kind: "gear" as const, identified: true, equipped: true };
    const repository = {
        loadNative: async () => [{ ...cloak, appearanceOverride: "Back_112_Legendary" }, { ...robe, appearanceOverride: "Outfit_072' OR '1'='1" }],
        saveNative: async (_characterId: number, rows: HmpNativeInventoryRow[]) => { saved.push(clone(rows)); return rows; },
    } as unknown as Repository;
    const core = { characters: { active: () => ({ id: 9 }) } } as unknown as Core;
    const bridge = createNativeBridge({ repository, core, logger: { info: () => true, warn: () => true, error: () => true } });

    assert.strictEqual(await bridge.attach(player, { id: 9 }), true);
    assert.deepStrictEqual(replaced.at(-1), [{ ...cloak, appearanceOverride: "Back_112_Legendary" }, robe]);

    inventory.rows = [{ ...cloak, appearanceOverride: "Back_010_Rare" }, robe];
    await bridge.onUpdated(player, inventory.rows);
    await bridge.flush();
    assert.deepStrictEqual(saved.at(-1), [{ ...cloak, appearanceOverride: "Back_010_Rare" }, robe]);
});

test("gearCapacity is null by default and otherwise a whole number from 1 to 200", () => {
    const Hmp = (loaded: Record<string, unknown>) => ({ config: { load: (_path: string, options: { defaults: Record<string, unknown> }) => ({ ...options.defaults, ...loaded }), env: { boolean: () => true } } }) as never;
    assert.strictEqual(loadConfig(Hmp({}), { env: {} }).gearCapacity, null);
    assert.strictEqual(loadConfig(Hmp({ gearCapacity: 40 }), { env: {} }).gearCapacity, 40);
    for (const bad of [0, 201, 2.5, "40"]) {
        assert.throws(() => loadConfig(Hmp({ gearCapacity: bad }), { env: {} }), /gearCapacity must be null or a whole number from 1 to 200/);
    }
});

test("gear capacity lands ahead of a character's restore, and only where the host has it", async () => {
    const order: string[] = [];
    const warnings: string[] = [];
    let capacity: number | null = null;
    const gear = { itemId: "Back_002_Rare", holder: "ActorBackpack", count: 1, kind: "gear" as const };
    const restorable = (withCapacity: boolean) => {
        const inventory = {
            revision: 1,
            replace(rows: HmpNativeInventoryRow[], callback?: (error: null, result: { revision: number; rows: number }) => void) {
                order.push(`replace ${rows.length}`);
                callback?.(null, { revision: 2, rows: rows.length });
            },
            list: () => [],
            waitForRevision: async (revision: number) => ({ items: [], sequence: 1, appliedRevision: revision, applyErrors: [] }),
        };
        if (withCapacity) Object.defineProperty(inventory, "gearCapacity", {
            get: () => capacity,
            set: (value: number | null) => { order.push(`gearCapacity ${value}`); capacity = value; },
            enumerable: true,
        });
        return { id: 6, nickname: "Natsai", position: { x: 0, y: 0, z: 0 }, emit() {}, teleport: () => 0, inventory } as unknown as Player;
    };
    const repository = { loadNative: async () => [gear], saveNative: async (_id: number, rows: HmpNativeInventoryRow[]) => rows } as unknown as Repository;
    const core = { characters: { active: () => ({ id: 9 }) } } as unknown as Core;
    const logger = { info: () => true, warn: (message: string) => { warnings.push(message); return true; }, error: () => true };

    const player = restorable(true);
    const bridge = createNativeBridge({ repository, core, logger, gearCapacity: 40 });
    assert.strictEqual(await bridge.attach(player, { id: 9 }), true);
    assert.deepStrictEqual(order, ["gearCapacity 40", "replace 1"]);
    assert.strictEqual(bridge.gearCapacity(player), 40);

    // A runtime change holds until the next character load puts the configured capacity back.
    assert.strictEqual(bridge.setGearCapacity(player, 60), true);
    assert.strictEqual(bridge.gearCapacity(player), 60);
    assert.strictEqual(bridge.setGearCapacity(player, null), true);
    assert.strictEqual(bridge.gearCapacity(player), null);
    for (const bad of [0, 201, 2.5]) assert.throws(() => bridge.setGearCapacity(player, bad), /from 1 to 200/);
    await bridge.attach(player, { id: 10 });
    assert.strictEqual(bridge.gearCapacity(player), 40);

    // Left at null, the resource never sets it, so a capacity another resource set stands.
    order.length = 0;
    capacity = 80;
    await createNativeBridge({ repository, core, logger }).attach(player, { id: 9 });
    assert.deepStrictEqual(order, ["replace 1"]);
    assert.strictEqual(capacity, 80);

    // An older host restores as before and warns once; the export reports it could not.
    order.length = 0;
    const older = restorable(false);
    const olderBridge = createNativeBridge({ repository, core, logger, gearCapacity: 40 });
    await olderBridge.attach(older, { id: 9 });
    await olderBridge.attach(older, { id: 10 });
    assert.deepStrictEqual(order, ["replace 1", "replace 1"]);
    assert.strictEqual(warnings.filter((message) => message.includes("gearCapacity needs HogwartsMP 1.11")).length, 1);
    assert.strictEqual(olderBridge.setGearCapacity(older, 40), false);
    assert.strictEqual(olderBridge.gearCapacity(older), null);
});

test("gear stats survive a save and restore, and a roll the host would refuse is dropped alone", async () => {
    const replaced: HmpNativeInventoryRow[][] = [];
    const saved: HmpNativeInventoryRow[][] = [];
    interface TestInventory extends HogwartsMpNativeInventory { rows: HmpNativeInventoryRow[] }
    const inventory = {
        rows: [],
        revision: 1,
        replace(rows: HmpNativeInventoryRow[], callback?: (error: null, result: { revision: number; rows: number }) => void) {
            replaced.push(clone(rows));
            inventory.rows = clone(rows);
            Object.defineProperty(inventory, "revision", { value: 2, writable: true });
            callback?.(null, { revision: 2, rows: rows.length });
        },
        list: () => clone(inventory.rows),
        native: () => ({ items: clone(inventory.rows), sequence: 1, appliedRevision: inventory.revision, applyErrors: [] }),
        waitForRevision: async (revision: number) => ({ items: clone(inventory.rows), sequence: 1, appliedRevision: revision, applyErrors: [] }),
    } as unknown as TestInventory;
    const player = { id: 5, nickname: "Ominis", position: { x: 0, y: 0, z: 0 }, emit() {}, teleport: () => 0, inventory } as unknown as Player;
    const cloak = { itemId: "Back_002_Rare", holder: "ActorBackpack", count: 1, variation: "v1", kind: "gear" as const, identified: true };
    const robe = { itemId: "Outfit_002_Basic", holder: "ActorBackpack", count: 1, variation: "v2", kind: "gear" as const, identified: true };
    const hat = { itemId: "Head_034_Basic", holder: "ActorBackpack", count: 1, variation: "v3", kind: "gear" as const, identified: true };
    const roll = { level: 18, offense: 120, defense: 95, cooldown: 0, upgrades: 2, traits: ["Trait_Offense_Fire_02", "Mod.Trait-1"] };
    const repository = {
        loadNative: async () => [
            { ...cloak, stats: roll },
            { ...robe, stats: { ...roll, offense: 1.5 } },
            { ...hat, stats: { level: 7 } },
            { itemId: "Potion_Edurus", holder: "ActorBackpack", count: 2, kind: "item", stats: null },
        ],
        saveNative: async (_characterId: number, rows: HmpNativeInventoryRow[]) => { saved.push(clone(rows)); return rows; },
    } as unknown as Repository;
    const core = { characters: { active: () => ({ id: 9 }) } } as unknown as Core;
    const bridge = createNativeBridge({ repository, core, logger: { info: () => true, warn: () => true, error: () => true } });

    assert.strictEqual(await bridge.attach(player, { id: 9 }), true);
    assert.deepStrictEqual(replaced.at(-1), [
        { ...cloak, stats: roll },
        robe,
        { ...hat, stats: { level: 7, offense: 0, defense: 0, cooldown: 0, upgrades: 0, traits: [] } },
        { itemId: "Potion_Edurus", holder: "ActorBackpack", count: 2, kind: "item" },
    ]);

    // A Loom upgrade reported by the host, and a roll it doesn't know yet.
    inventory.rows = [{ ...cloak, stats: { ...roll, upgrades: 3 } }, { ...robe, stats: null }, { ...hat, stats: { ...roll, traits: ["Trait' OR '1'='1"] } }];
    assert.strictEqual(await bridge.save(player), true);
    assert.deepStrictEqual(saved.at(-1), [{ ...cloak, stats: { ...roll, upgrades: 3 } }, robe, hat]);
});

function changedReportHarness(options: { saveNative?: (characterId: number, rows: HmpNativeInventoryRow[]) => Promise<HmpNativeInventoryRow[]> } = {}) {
    const saved: Array<{ characterId: number; rows: HmpNativeInventoryRow[] }> = [];
    const warnings: string[] = [];
    let release: (rows: HmpNativeInventoryRow[]) => void = () => {};
    const loaded = new Promise<HmpNativeInventoryRow[]>((resolve) => { release = resolve; });
    let load = () => loaded;
    let replaceError: Error | null = null;
    let waitError: Error | null = null;
    let revision = 0;
    let live: HmpNativeInventoryRow[] = [];
    let reads = 0;
    const inventory = {
        get rows() { return live; },
        set rows(rows: HmpNativeInventoryRow[]) { live = rows; revision++; }, // the host's moves with every change
        get revision() { return revision; },
        replace(rows: HmpNativeInventoryRow[], callback?: (error: Error | null, result: { revision: number; rows: number } | null) => void) {
            if (replaceError) return callback?.(replaceError, null);
            inventory.rows = clone(rows);
            callback?.(null, { revision, rows: rows.length });
        },
        list: () => { reads++; return clone(inventory.rows); },
        waitForRevision: async (applied: number) => {
            if (waitError) throw waitError;
            return { items: clone(inventory.rows), sequence: 1, appliedRevision: applied, applyErrors: [] };
        },
    };
    const player = { id: 6, nickname: "Natsai", position: { x: 0, y: 0, z: 0 }, emit() {}, teleport: () => 0, inventory } as unknown as Player;
    const repository = {
        loadNative: () => load(),
        saveNative: options.saveNative ?? (async (characterId: number, rows: HmpNativeInventoryRow[]) => { saved.push({ characterId, rows: clone(rows) }); return rows; }),
    } as unknown as Repository;
    let character: { id: number } | null = null;
    const core = { characters: { active: () => character } } as unknown as Core;
    const logger = { info: () => true, warn: (message: string) => { warnings.push(message); return true; }, error: () => true };
    const bridge = createNativeBridge({ repository, core, logger });
    return {
        bridge, inventory, player, saved, warnings, release,
        reads: () => reads,
        setRevision: (value: number) => { revision = value; },
        setCharacter: (value: { id: number } | null) => { character = value; },
        setLoad: (next: () => Promise<HmpNativeInventoryRow[]>) => { load = next; },
        failReplace: (error: Error | null) => { replaceError = error; },
        failWait: (error: Error | null) => { waitError = error; },
    };
}

test("gear changed in game menus is saved from the authoritative rows when the client reports it", async () => {
    const { bridge, inventory, player, saved, release, setRevision, setCharacter } = changedReportHarness();
    const cloak = { itemId: "Back_002_Rare", holder: "ActorBackpack", count: 1, variation: "v1", kind: "gear" as const, identified: true, equipped: true, appearanceOverride: "Back_112_Legendary" };

    assert.strictEqual(await bridge.onChanged(player), false, "nothing is saved before a character is attached");
    const attaching = bridge.attach(player, { id: 9 });
    assert.strictEqual(await bridge.onChanged(player), false, "nothing is saved while the attach is in flight");
    release([cloak]);
    assert.strictEqual(await attaching, true);
    assert.deepStrictEqual(saved, []);

    // What Observe adopts with no Commit: the look picked in the Equipment menu, then the cloak taken off.
    inventory.rows = [{ ...cloak, appearanceOverride: "Back_010_Rare" }];
    assert.strictEqual(await bridge.onChanged(player), true);
    const { equipped: _worn, ...unworn } = cloak;
    inventory.rows = [{ ...unworn, appearanceOverride: "Back_010_Rare", equipped: false }];
    assert.strictEqual(await bridge.onChanged(player), true);
    assert.deepStrictEqual(saved, [
        { characterId: 9, rows: [{ ...cloak, appearanceOverride: "Back_010_Rare" }] },
        { characterId: 9, rows: [{ ...unworn, appearanceOverride: "Back_010_Rare" }] },
    ]);

    // The host clears a leaving player's inventory before anything else hears about it.
    inventory.rows = [];
    setRevision(0);
    assert.strictEqual(await bridge.onChanged(player), false);
    assert.strictEqual(saved.length, 2);

    bridge.detach(player);
    setRevision(4);
    assert.strictEqual(await bridge.onChanged(player), false, "a detached player with no active character is not saved");
    setCharacter({ id: 11 });
    inventory.rows = [cloak];
    assert.strictEqual(await bridge.onChanged(player), true, "an active character is saved even if this resource restarted after it loaded");
    assert.deepStrictEqual(saved.at(-1), { characterId: 11, rows: [cloak] });
});

test("a character whose saved inventory never loaded is not saved over with the rows still live", async () => {
    const harness = changedReportHarness();
    const { bridge, inventory, player, saved, warnings } = harness;
    const cloak = { itemId: "Back_002_Rare", holder: "ActorBackpack", count: 1, variation: "v1", kind: "gear" as const, identified: true, equipped: true };
    const potion = { itemId: "WoundCleaning", holder: "HealthPotionStorage", count: 3, kind: "item" as const };
    harness.release([cloak]);
    await bridge.attach(player, { id: 9 });

    // Switching to character 11: hmp-core makes it active even when this resource fails to load it.
    bridge.detach(player);
    harness.setCharacter({ id: 11 });
    harness.setLoad(() => Promise.reject(new Error("database unavailable")));
    await assert.rejects(bridge.attach(player, { id: 11 }), /database unavailable/);
    assert.strictEqual(await bridge.onChanged(player), false);
    assert.strictEqual(await bridge.onUpdated(player, inventory.rows), false);
    assert.strictEqual(await bridge.save(player, { id: 11 }), false, "the autosave passes hmp-core's active character");
    assert.deepStrictEqual(saved, []);
    assert.strictEqual(warnings.length, 1);
    assert.match(warnings[0], /#6's native inventory/);

    harness.setLoad(async () => [potion]);
    harness.failReplace(new Error("replace refused"));
    await assert.rejects(bridge.attach(player, { id: 11 }), /replace refused/);
    assert.strictEqual(await bridge.onChanged(player), false);
    assert.deepStrictEqual(saved, []);
    assert.strictEqual(warnings.length, 2);

    // Once the replace lands the rows are character 11's, so an unconfirmed client changes nothing.
    harness.failReplace(null);
    harness.failWait(new Error("revision timed out"));
    await assert.rejects(bridge.attach(player, { id: 11 }), /revision timed out/);
    inventory.rows = [{ ...potion, count: 2 }];
    assert.strictEqual(await bridge.onChanged(player), true);
    assert.deepStrictEqual(saved, [{ characterId: 11, rows: [{ ...potion, count: 2 }] }]);
    assert.strictEqual(warnings.length, 2);
});

test("a burst of native reports writes the newest rows once behind the write in flight", async () => {
    const writes: HmpNativeInventoryRow[][] = [];
    const gates: Array<() => void> = [];
    const { bridge, inventory, player, release } = changedReportHarness({
        saveNative: (_characterId, rows) => new Promise((resolve) => {
            writes.push(clone(rows));
            gates.push(() => resolve(rows));
        }),
    });
    const potion = (count: number) => ({ itemId: "WoundCleaning", holder: "HealthPotionStorage", count, kind: "item" as const });
    release([potion(5)]);
    await bridge.attach(player, { id: 9 });

    const first = bridge.onUpdated(player, [potion(4)]);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(writes, [[potion(4)]]);
    inventory.rows = [potion(3)];
    const second = bridge.onChanged(player);
    const third = bridge.onUpdated(player, [potion(2)]);
    inventory.rows = [potion(1)];
    const fourth = bridge.onChanged(player);
    assert.deepStrictEqual(bridge.status().pendingWrites, 1);

    gates.shift()!();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(writes, [[potion(4)], [potion(1)]]);
    gates.shift()!();
    assert.deepStrictEqual(await Promise.all([first, second, third, fourth]), [true, true, true, true]);
    await bridge.flush();
    assert.strictEqual(writes.length, 2);
});

test("a save of the rows the database already holds writes nothing", async () => {
    const { bridge, inventory, player, saved, release } = changedReportHarness();
    const potion = (count: number) => ({ itemId: "WoundCleaning", holder: "HealthPotionStorage", count, kind: "item" as const });
    release([potion(3)]);
    await bridge.attach(player, { id: 9 });
    assert.strictEqual(await bridge.save(player, { id: 9 }), true);
    assert.strictEqual(await bridge.onUpdated(player, inventory.rows), true);
    assert.deepStrictEqual(saved, [], "the rows just loaded are not written back");

    inventory.rows = [potion(2)];
    await bridge.save(player, { id: 9 });
    await bridge.save(player, { id: 9 });
    assert.deepStrictEqual(saved, [{ characterId: 9, rows: [potion(2)] }], "a change is written once");
    inventory.rows = [potion(3)];
    await bridge.onChanged(player);
    assert.deepStrictEqual(saved, [{ characterId: 9, rows: [potion(2)] }, { characterId: 9, rows: [potion(3)] }], "rows the database no longer holds are written, though it held them once");
});

test("rows at the revision last saved are not read again, and a failed write or a new character forgets it", async () => {
    let fail = false;
    const writes: number[] = [];
    const { bridge, inventory, player, reads, release } = changedReportHarness({
        saveNative: async (_characterId, rows) => {
            if (fail) throw new Error("database unavailable");
            writes.push(rows[0].count);
            return rows;
        },
    });
    const potion = (count: number) => ({ itemId: "WoundCleaning", holder: "HealthPotionStorage", count, kind: "item" as const });
    release([potion(3)]);
    await bridge.attach(player, { id: 9 });
    await bridge.save(player, { id: 9 });
    await bridge.save(player, { id: 9 });
    assert.strictEqual(reads(), 1, "the rows the host made of the loaded ones are read once");

    inventory.rows = [potion(2)];
    await bridge.onUpdated(player, inventory.rows, inventory.revision);
    await bridge.save(player, { id: 9 });
    assert.strictEqual(reads(), 1, "an update brings its rows, so the autosave behind it reads nothing");
    assert.deepStrictEqual(writes, [2]);

    inventory.rows = [potion(1)];
    fail = true;
    await assert.rejects(bridge.onUpdated(player, inventory.rows, inventory.revision), /database unavailable/);
    fail = false;
    await bridge.save(player, { id: 9 });
    assert.strictEqual(reads(), 2);
    assert.deepStrictEqual(writes, [2, 1], "the autosave makes up for the write that failed");

    bridge.detach(player);
    await bridge.attach(player, { id: 9 });
    await bridge.save(player, { id: 9 });
    assert.strictEqual(reads(), 3, "a character loaded again starts over");
});

test("a native write that failed is made again for the same rows", async () => {
    let fail = true;
    const writes: number[] = [];
    const { bridge, inventory, player, release } = changedReportHarness({
        saveNative: async (_characterId, rows) => {
            if (fail) throw new Error("database unavailable");
            writes.push(rows[0].count);
            return rows;
        },
    });
    const potion = (count: number) => ({ itemId: "WoundCleaning", holder: "HealthPotionStorage", count, kind: "item" as const });
    release([potion(3)]);
    await bridge.attach(player, { id: 9 });
    inventory.rows = [potion(2)];
    await assert.rejects(bridge.save(player, { id: 9 }), /database unavailable/);
    fail = false;
    await bridge.save(player, { id: 9 });
    await bridge.save(player, { id: 9 });
    assert.deepStrictEqual(writes, [2]);
});

test("a write that failed may still have landed, so the rows before it are written again", async () => {
    let stored: HmpNativeInventoryRow[] = [];
    let fail = false;
    const { bridge, inventory, player, release } = changedReportHarness({
        saveNative: async (_characterId, rows) => {
            stored = clone(rows);
            if (fail) throw new Error("connection lost after commit");
            return rows;
        },
    });
    const potion = (count: number) => ({ itemId: "WoundCleaning", holder: "HealthPotionStorage", count, kind: "item" as const });
    release([potion(3)]);
    await bridge.attach(player, { id: 9 });
    inventory.rows = [potion(2)];
    fail = true;
    await assert.rejects(bridge.save(player, { id: 9 }), /connection lost/);
    fail = false;
    inventory.rows = [potion(3)];
    await bridge.save(player, { id: 9 });
    assert.deepStrictEqual(stored, [potion(3)]);
});

test("a relog restores the newest queued inventory and saves later changes behind it", async () => {
    const gates: Array<() => void> = [];
    const writes: number[] = [];
    const { bridge, inventory, player, setLoad } = changedReportHarness({
        saveNative: (_characterId, rows) => new Promise((resolve) => gates.push(() => { writes.push(rows[0].count); resolve(rows); })),
    });
    const potion = (count: number) => ({ itemId: "WoundCleaning", holder: "HealthPotionStorage", count, kind: "item" as const });
    setLoad(async () => [potion(3)]);
    await bridge.attach(player, { id: 9 });
    inventory.rows = [potion(2)];
    const first = bridge.save(player, { id: 9 });
    await new Promise((resolve) => setImmediate(resolve));
    inventory.rows = [potion(5)];
    const latest = bridge.save(player, { id: 9 });
    bridge.detach(player);
    await bridge.attach(player, { id: 10 });
    assert.deepStrictEqual(inventory.rows, [potion(3)], "another character still loads its own rows");
    bridge.detach(player);
    await bridge.attach(player, { id: 9 });
    assert.deepStrictEqual(inventory.rows, [potion(5)], "the database still holds the old count");
    inventory.rows = [potion(6)];
    const saving = bridge.save(player, { id: 9 });
    let flushed = false;
    const draining = bridge.flush().then(() => { flushed = true; });
    await new Promise((resolve) => setImmediate(resolve));
    gates.shift()!();
    await first;
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(flushed, false, "flush still waits for the newest rows");
    gates.shift()!();
    await Promise.all([latest, saving, draining]);
    assert.deepStrictEqual(writes, [2, 6], "the rows now in play end up in the database");
    assert.strictEqual(bridge.status().pendingWrites, 0);
});

test("a relog retries the restored rows after a failed write", async () => {
    const potion = (count: number) => ({ itemId: "WoundCleaning", holder: "HealthPotionStorage", count, kind: "item" as const });
    for (const sync of [true, false]) {
        let calls = 0;
        const { bridge, inventory, player, release } = changedReportHarness({
            saveNative: (_id, rows) => {
                if (++calls > 1) return Promise.resolve(rows);
                if (sync) throw new Error("write refused");
                return Promise.reject(new Error("write refused"));
            },
        });
        release([potion(2)]);
        await bridge.attach(player, { id: 9 });
        inventory.rows = [potion(5)];
        const failed = assert.rejects(bridge.save(player), /write refused/);
        bridge.detach(player);
        await bridge.attach(player, { id: 9 });
        await failed;
        assert.strictEqual(bridge.status().pendingWrites, 0);
        assert.deepStrictEqual(inventory.rows, [potion(5)]);
        await bridge.save(player);
        await bridge.save(player);
        assert.strictEqual(calls, 2, "retry once, then skip the unchanged rows");
    }
});

test("a relog cannot mark pending rows as stored when an unload commits but loses its reply", async () => {
    const potion = (count: number) => ({ itemId: "WoundCleaning", holder: "HealthPotionStorage", count, kind: "item" as const });
    for (const failDuringLoad of [true, false]) {
        let stored: HmpNativeInventoryRow[] = [potion(3)];
        let commit!: () => void;
        let writes = 0;
        const { bridge, inventory, player, setLoad } = changedReportHarness({
            saveNative: async (_id, rows) => {
                if (++writes === 1) {
                    await new Promise<void>((resolve) => { commit = resolve; });
                    stored = rows;
                    throw new Error("lost commit reply");
                }
                stored = rows;
                return rows;
            },
        });
        setLoad(async () => stored);
        await bridge.attach(player, { id: 9 });
        inventory.rows = [potion(2)];
        const failed = assert.rejects(bridge.save(player, { id: 9 }), /lost commit reply/);
        bridge.detach(player);
        await new Promise((resolve) => setImmediate(resolve));
        const attaching = bridge.attach(player, { id: 9 });
        if (failDuringLoad) { commit(); await failed; }
        await attaching;
        if (!failDuringLoad) { commit(); await failed; }
        assert.deepStrictEqual(stored, [potion(2)]);
        assert.deepStrictEqual(inventory.rows, [potion(2)]);
        await bridge.save(player, { id: 9 });
        assert.deepStrictEqual(stored, inventory.rows);
        await bridge.save(player, { id: 9 });
        assert.strictEqual(writes, 2);
    }
});

test("a relog during a save does not carry the old connection's revision into the new one", async () => {
    const potion = (count: number) => ({ itemId: "WoundCleaning", holder: "HealthPotionStorage", count, kind: "item" as const });
    const writes: number[] = [];
    let finish!: () => void;
    const { bridge, inventory, player, release, setRevision } = changedReportHarness({
        saveNative: async (_id, rows) => {
            if (!writes.length) await new Promise<void>((resolve) => { finish = resolve; });
            writes.push(rows[0].count);
            return rows;
        },
    });
    release([potion(2)]);
    await bridge.attach(player, { id: 9 });
    inventory.rows = [potion(5)];
    const unloading = bridge.save(player);
    bridge.detach(player);
    await new Promise((resolve) => setImmediate(resolve));
    setRevision(0);
    await bridge.attach(player, { id: 9 });
    finish();
    await unloading;
    inventory.rows = [potion(6)]; // revision 2 again, this time on the new connection
    await bridge.save(player);
    assert.deepStrictEqual(writes, [5, 6]);
});

test("nothing is kept for a character that unloaded, though its last write lands after", async () => {
    const gates: Array<() => void> = [];
    const writes: number[] = [];
    const { bridge, inventory, player, release } = changedReportHarness({
        saveNative: (_characterId, rows) => new Promise((resolve) => gates.push(() => { writes.push(rows[0].count); resolve(rows); })),
    });
    const potion = (count: number) => ({ itemId: "WoundCleaning", holder: "HealthPotionStorage", count, kind: "item" as const });
    release([potion(3)]);
    await bridge.attach(player, { id: 9 });
    bridge.detach(player);
    const unchanged = bridge.save(player, { id: 9 });
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(gates.length, 1, "what was loaded is forgotten with the character");
    gates.shift()!();
    await unchanged;

    await bridge.attach(player, { id: 9 });
    inventory.rows = [potion(2)];
    const unloading = bridge.save(player, { id: 9 });
    bridge.detach(player);
    await new Promise((resolve) => setImmediate(resolve));
    gates.shift()!();
    await unloading;
    const later = bridge.save(player, { id: 9 });
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(gates.length, 1, "a detached character's rows are written, not compared with what it had");
    gates.shift()!();
    await later;
    assert.deepStrictEqual(writes, [3, 2, 2]);
});

test("a failed custom container read still restores the selected character's native items", async () => {
    const { service, transfers, repository, registry, character, core, events, config } = setup();
    const { bridge, inventory, player, saved, setLoad, setCharacter } = changedReportHarness();
    const database = { ready: async () => true, migrate: async () => ({ applied: [] }) } as unknown as Database;
    const resource = createInventoryResource({
        database, repository, registry, inventory: service, transfers, native: bridge, core, events, config,
        migrations: [], logger: { info: () => true, warn: () => true, error: () => true }, listPlayers: () => [player],
    });
    const payload = { session: { player }, character } as unknown as CharacterPayload;
    const potion = (count: number) => ({ itemId: "WoundCleaning", holder: "HealthPotionStorage", count, kind: "item" as const });
    inventory.rows = [potion(2)]; // the previous character's rows
    const read = repository.getContainer;
    repository.getContainer = async () => { throw new Error("container unavailable"); };
    setLoad(async () => [potion(5)]);
    await assert.rejects(resource.onCharacterLoading(payload), /container unavailable/);
    setCharacter(character);
    assert.deepStrictEqual(inventory.rows, [potion(5)]);
    inventory.rows = [potion(4)];
    await resource.onNativeUpdated(player, inventory.rows, inventory.revision);
    await resource.onCharacterUnloading(payload);
    assert.deepStrictEqual(saved, [{ characterId: character.id, rows: [potion(4)] }]);

    // If neither store can be read, leave the saved rows alone until a successful load.
    repository.getContainer = () => { throw new Error("container unavailable"); };
    setLoad(() => Promise.reject(new Error("native unavailable")));
    await assert.rejects(resource.onCharacterLoading(payload), /native unavailable/);
    assert.strictEqual(await resource.onNativeUpdated(player, inventory.rows), false);
    await resource.onCharacterUnloading(payload);
    assert.strictEqual(saved.length, 1);
    repository.getContainer = read;
    setLoad(async () => [potion(4)]);
    await resource.onCharacterLoading(payload);
    inventory.rows = [potion(3)];
    await resource.onCharacterUnloading(payload);
    assert.deepStrictEqual(saved.at(-1), { characterId: character.id, rows: [potion(3)] });
});

test("a failed start still restores the selected character's native items", async () => {
    const { service, transfers, repository, registry, character, core, events, config } = setup();
    const { bridge, inventory, player, saved, setLoad, setCharacter } = changedReportHarness();
    const database = { ready: async () => true, migrate: async () => { throw new Error("migration lock timeout"); } } as unknown as Database;
    const resource = createInventoryResource({
        database, repository, registry, inventory: service, transfers, native: bridge, core, events, config,
        migrations: [], logger: { info: () => true, warn: () => true, error: () => true }, listPlayers: () => [player],
    });
    const payload = { session: { player }, character } as unknown as CharacterPayload;
    const potion = (count: number) => ({ itemId: "WoundCleaning", holder: "HealthPotionStorage", count, kind: "item" as const });
    inventory.rows = []; // what the game holds before any character's rows arrive
    setLoad(async () => [potion(5)]);
    await assert.rejects(resource.onCharacterLoading(payload), /migration lock timeout/);
    setCharacter(character);
    assert.deepStrictEqual(inventory.rows, [potion(5)]);
    inventory.rows = [potion(6)];
    await resource.onNativeUpdated(player, inventory.rows, inventory.revision);
    assert.deepStrictEqual(saved, [{ characterId: character.id, rows: [potion(6)] }]);
});

test("a late container read cannot attach the old character to a reused player id", async () => {
    const { service, transfers, repository, registry, native, player, character, core, events, config } = setup();
    const database = { ready: async () => true, migrate: async () => ({ applied: [] }) } as unknown as Database;
    const first = { session: { player, playerId: player.id, sessionId: "old" }, character } as unknown as CharacterPayload;
    const next = { session: { ...first.session, sessionId: "new", player: { ...player } }, character: { ...first.character, id: 13 } };
    let current = first.session;
    core.sessions = { get: (id) => id === player.id ? current : null } as Core["sessions"];
    const attached: number[] = [];
    native.attach = async (_player, selected) => { attached.push(selected.id); return true; };
    const resource = createInventoryResource({
        database, repository, registry, inventory: service, transfers, native, core, events, config,
        migrations: [], logger: { info: () => true, warn: () => true, error: () => true }, listPlayers: () => [],
    });
    const read = repository.getContainer;
    let finish!: () => void;
    repository.getContainer = () => new Promise((resolve) => { finish = () => resolve(null); });
    const loading = resource.onCharacterLoading(first);
    await new Promise((resolve) => setImmediate(resolve));
    resource.disconnect(player);
    current = next.session;
    repository.getContainer = read;
    await resource.onCharacterLoading(next);
    finish();
    await loading;
    assert.deepStrictEqual(attached, [next.character.id]);
});

test("inventory UI opens through the public service without relying on flattened methods", async () => {
    const { service, transfers, repository, registry, native, player, core, events, config, clientEvents } = setup();
    const database = {
        ready: async () => true,
        migrate: async () => ({ applied: [] }),
    } as unknown as Database;
    const resource = createInventoryResource({
        database,
        repository,
        registry,
        inventory: service,
        transfers,
        native,
        core,
        events,
        config,
        migrations: [],
        logger: { info: () => true, warn: () => true, error: () => true },
        listPlayers: () => [player],
    });
    const view = await resource.ui.open(player);
    assert.strictEqual(view.characterId, 12);
    assert.strictEqual(resource.ui.isOpen(player), true);
    const opened = clientEvents.find((event) => event.name === "hmp-inventory:open");
    assert.ok(opened);
    assert.strictEqual(JSON.parse(String(opened.payload)).title, "Poppy Sweeting");
    await resource.onClientReady(player);
    const configured = clientEvents.find((event) => event.name === "hmp-inventory:configure");
    assert.deepStrictEqual(JSON.parse(String(configured?.payload)), {
        contract: "hmp.inventory.ui/v1",
        url: "fw://resources/hmp-inventory/dist/index.html",
    });
});

test("refreshes that land while one reads fold into one more read", async () => {
    const { service, transfers, repository, registry, native, player, core, events, config, clientEvents } = setup();
    const database = {
        ready: async () => true,
        migrate: async () => ({ applied: [] }),
    } as unknown as Database;
    const gates: Array<() => void> = [];
    let reads = 0;
    const gated = {
        ...service,
        api: {
            ...service.api,
            get: async (target: Parameters<typeof service.api.get>[0]) => {
                reads++;
                await new Promise<void>((resolve) => gates.push(resolve));
                return service.api.get(target);
            },
        },
    } as typeof service;
    const resource = createInventoryResource({
        database, repository, registry, inventory: gated, transfers, native, core, events, config,
        migrations: [], logger: { info: () => true, warn: () => true, error: () => true }, listPlayers: () => [player],
    });
    await resource.onClientReady(player);
    const first = resource.ui.refresh(player);
    await new Promise((resolve) => setImmediate(resolve));
    const rest = [resource.ui.refresh(player), resource.ui.refresh(player), resource.ui.refresh(player)];
    assert.strictEqual(reads, 1);
    gates.shift()!();
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(reads, 2);
    gates.shift()!();
    assert.deepStrictEqual(await Promise.all([first, ...rest]), [true, true, true, true]);
    assert.strictEqual(reads, 2);
    assert.strictEqual(clientEvents.filter((event) => event.name === "hmp-inventory:model").length, 2);
    gates.length = 0;
    const later = resource.ui.refresh(player);
    await new Promise((resolve) => setImmediate(resolve));
    gates.shift()!();
    assert.strictEqual(await later, true);
    assert.strictEqual(reads, 3);
});
// Source-level TypeScript tests.
