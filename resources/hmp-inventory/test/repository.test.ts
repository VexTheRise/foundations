import assert = require("node:assert");
import { test } from "node:test";
import repositoryModule = require("../server/repository");
import type { Database, InventoryItemRow } from "../server/internal";

const { createRepository } = repositoryModule;

interface StoredRow { container_id: number; slot: number; item_name: string; amount: number; metadata_json: string }

/** The two item statements a change may write with, over a table that refuses a second row for a slot as MySQL does. */
function setup(contents: Record<string, InventoryItemRow[]>) {
    const keys = Object.keys(contents);
    let table: StoredRow[] = keys.flatMap((key, index) => contents[key].map((item) => ({
        container_id: index + 1, slot: item.slot, item_name: item.name, amount: item.amount, metadata_json: JSON.stringify(item.metadata),
    })));
    const writes: Array<{ kind: "delete" | "insert"; container: number; slots: number[] }> = [];
    const tx = {
        async single(_sql: string, [key]: [string]) {
            const index = keys.indexOf(key);
            return index < 0 ? null : { id: String(index + 1), container_key: key, owner_character_id: null, label: key, slots: 500, max_weight: 0, metadata_json: "{}" };
        },
        async query(_sql: string, [container]: [number]) {
            return table.filter((row) => row.container_id === Number(container)).sort((left, right) => left.slot - right.slot).map((row) => ({ ...row }));
        },
        async update(sql: string, [container, slots]: [number, number[]]) {
            assert.match(sql, /^DELETE FROM hmp_inventory_items WHERE container_id = \? AND slot IN \(\?\)$/);
            writes.push({ kind: "delete", container, slots });
            table = table.filter((row) => row.container_id !== container || !slots.includes(row.slot));
            return slots.length;
        },
        async insert(sql: string, values: unknown[]) {
            assert.strictEqual(sql.split("(?, ?, ?, ?, ?)").length - 1, values.length / 5);
            const rows = Array.from({ length: values.length / 5 }, (_, index) => values.slice(index * 5, index * 5 + 5) as [number, number, string, number, string]);
            writes.push({ kind: "insert", container: rows[0][0], slots: rows.map((row) => row[1]) });
            for (const [container_id, slot, item_name, amount, metadata_json] of rows) {
                if (table.some((row) => row.container_id === container_id && row.slot === slot)) throw Object.assign(new Error(`Duplicate entry '${container_id}-${slot}'`), { code: "ER_DUP_ENTRY" });
                table.push({ container_id, slot, item_name, amount, metadata_json });
            }
            return 0;
        },
    };
    const repository = createRepository({ ...tx, transaction: (work: (tx: unknown) => unknown) => work(tx) } as unknown as Database);
    const stored = async (key: string) => (await repository.getContainer(key))!.items;
    return { repository, writes, stored };
}

const item = (slot: number, name: string, amount = 1, metadata: Record<string, unknown> = {}): InventoryItemRow => ({ slot, name, amount, metadata });

test("a change writes only the slots it touches", async () => {
    const bag = Array.from({ length: 30 }, (_, index) => item(index + 1, `item_${index}`, 2, { note: index }));
    const { repository, writes, stored } = setup({ bag });

    await repository.mutateContainer("bag", (container) => { container.items[4].amount += 1; });
    assert.deepStrictEqual(writes.splice(0), [{ kind: "delete", container: 1, slots: [5] }, { kind: "insert", container: 1, slots: [5] }]);
    // Metadata counts as content, however deep the change.
    await repository.mutateContainer("bag", (container) => { container.items[0].metadata.note = { opened: true }; });
    assert.deepStrictEqual(writes.splice(0).map((write) => write.slots), [[1], [1]]);
    await repository.mutateContainer("bag", (container) => { container.items.splice(9, 1); });
    assert.deepStrictEqual(writes.splice(0), [{ kind: "delete", container: 1, slots: [10] }]);
    await repository.mutateContainer("bag", (container) => { container.items.push(item(40, "letter")); });
    assert.deepStrictEqual(writes.splice(0), [{ kind: "insert", container: 1, slots: [40] }]);
    // Two slots swapped: both are cleared before either is written.
    await repository.mutateContainer("bag", (container) => { container.items[1].slot = 3; container.items[2].slot = 2; });
    assert.deepStrictEqual(writes.splice(0), [{ kind: "delete", container: 1, slots: [2, 3] }, { kind: "insert", container: 1, slots: [2, 3] }]);
    await repository.mutateContainer("bag", () => undefined);
    assert.deepStrictEqual(writes, [], "a change that alters nothing writes nothing");

    const expected = bag.map((entry) => ({ ...entry })).filter((entry) => entry.slot !== 10);
    expected[4].amount = 3;
    expected[0].metadata = { note: { opened: true } };
    [expected[1], expected[2]] = [{ ...expected[2], slot: 2 }, { ...expected[1], slot: 3 }];
    assert.deepStrictEqual(await stored("bag"), [...expected, item(40, "letter")]);
});

test("a transfer writes only the slots it touches on both sides, and returns them in slot order", async () => {
    const { repository, writes, stored } = setup({ bag: [item(1, "potion", 5), item(2, "letter")], stash: [item(1, "robe"), item(3, "hat")] });
    const { containers } = await repository.mutateContainers(["stash", "bag"], (both) => {
        both.get("bag")!.items[0].amount -= 2;
        both.get("stash")!.items.push(item(2, "potion", 2));
    });
    assert.deepStrictEqual(writes, [
        { kind: "delete", container: 1, slots: [1] }, { kind: "insert", container: 1, slots: [1] },
        { kind: "insert", container: 2, slots: [2] },
    ]);
    assert.deepStrictEqual(containers.map((container) => container.items.map((entry) => entry.slot)), [[1, 2], [1, 2, 3]]);
    assert.deepStrictEqual([await stored("bag"), await stored("stash")], [[item(1, "potion", 3), item(2, "letter")], [item(1, "robe"), item(2, "potion", 2), item(3, "hat")]]);
});

test("two items in one slot are refused, not merged", async () => {
    for (const second of [item(1, "potion", 5), item(1, "letter")]) {
        const { repository } = setup({ bag: [item(1, "potion", 5)] });
        await assert.rejects(repository.mutateContainer("bag", (container) => { container.items.push(second); }), /Duplicate entry '1-1'/);
        await assert.rejects(repository.mutateContainer("bag", (container) => { container.items.unshift(second); }), /Duplicate entry '1-1'/);
    }
});

test("fills a large container in batches", async () => {
    const { repository, writes, stored } = setup({ stash: [] });
    await repository.mutateContainer("stash", (container) => { for (let slot = 250; slot > 0; slot--) container.items.push(item(slot, "feather")); });
    assert.deepStrictEqual(writes.map((write) => [write.kind, write.slots.length]), [["insert", 100], ["insert", 100], ["insert", 50]]);
    assert.strictEqual((await stored("stash")).length, 250);
});
