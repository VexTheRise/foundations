import type { InventoryContainer, Registry } from "./internal";

function totalWeight<T>(rows: readonly T[], limit: number, weight: (row: T) => number): number {
    const total = rows.reduce((sum, row) => sum + weight(row), 0);
    // Fractional stack weights can accumulate rounding error at the scale of the full container.
    const roundoff = limit * Number.EPSILON * rows.length;
    return Math.abs(total - limit) <= roundoff ? limit : total;
}

function containerWeight(container: InventoryContainer, registry: Registry): number {
    return totalWeight(container.items, container.maxWeight, (row) => (registry.get(row.name)?.weight || 0) * row.amount);
}

export = { totalWeight, containerWeight };
