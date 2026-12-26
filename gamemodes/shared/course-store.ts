/** The part of hmp-worldstate used by the racing and expedition editors. */
export interface KeyValueStore {
    get(system: string, key: string): string | null;
    list(system: string): Array<{ key: string; value: string }>;
    set(system: string, key: string, value: string): Promise<boolean>;
    delete(system: string, key: string): Promise<boolean>;
}

export function partKey(id: string, index: number, bank: unknown): string {
    return bank === 1 ? `${id}:b:${index}` : `${id}:${index}`;
}

/** An edited course is published by a single metadata write. Unmarked metadata reads the original keys. */
export function createCourseStore(store: KeyValueStore, system: string, records: string, warn?: (message: string) => void) {
    const busy = new Set<string>();

    async function edit<T>(id: string, work: () => Promise<T>): Promise<T> {
        if (busy.has(id)) throw new Error(`Already editing ${id}, try again in a moment`);
        busy.add(id);
        try { return await work(); }
        finally { busy.delete(id); }
    }

    async function clean(keys: string[]): Promise<void> {
        for (const key of keys) {
            try { await store.delete(system, key); }
            catch (error) { warn?.(`Could not remove unused ${system}/${key}: ${error instanceof Error ? error.message : String(error)}`); }
        }
    }

    async function save(id: string, entries: Array<[string, string]>): Promise<void> {
        return edit(id, async () => {
            const [[metaKey, metadata], ...parts] = entries;
            const previous = store.get(system, metaKey);
            let bank = 0;
            if (previous) {
                try { if (JSON.parse(previous)?.b === 1) bank = 1; }
                catch { /* a new save can replace unreadable metadata */ }
            }
            // A label or lap edit can keep its gates. Never overwrite a part a reader can still see.
            const changed = parts.some(([, value], i) => store.get(system, partKey(id, i, bank)) !== value);
            if (previous && changed) bank = 1 - bank;
            const next = bank ? JSON.stringify({ ...JSON.parse(metadata), b: 1 }) : metadata;
            if (next.length > 256) throw new RangeError(`${metaKey} is too long to store`);
            const keys = parts.map((_, i) => partKey(id, i, bank));
            const obsolete = store.list(system).map((row) => row.key)
                .filter((key) => key.startsWith(`${id}:`) && key !== metaKey && !keys.includes(key));
            if (changed) {
                try {
                    for (let i = 0; i < parts.length; i++) await store.set(system, keys[i], parts[i][1]);
                } catch (error) {
                    await clean(keys);
                    throw error;
                }
            }
            await store.set(system, metaKey, next);
            // Cleanup cannot turn a published edit into a failed save.
            await clean(obsolete);
        });
    }

    async function remove(id: string): Promise<boolean> {
        return edit(id, async () => {
            const keys = store.list(system).map((row) => row.key).filter((key) => key.startsWith(`${id}:`));
            // Hide the course before deleting either set of parts.
            keys.sort((a, b) => Number(b.endsWith(":meta")) - Number(a.endsWith(":meta")));
            for (const key of keys) await store.delete(system, key);
            await store.delete(records, id);
            return keys.length > 0;
        });
    }

    return { save, remove };
}
