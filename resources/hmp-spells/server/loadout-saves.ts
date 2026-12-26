export interface LoadoutSave<P, C> {
    player: P;
    /** The character the loadouts were sent for, whoever the player is on by the time they are saved. */
    character: C;
    assignments: unknown;
    /** The client's number for them. */
    revision: number;
}

export interface LoadoutSavesOptions<P, C> {
    save(entry: LoadoutSave<P, C>): void;
    now(): number;
    after(handler: () => void, ms: number): unknown;
    cancel(timer: unknown): void;
    /** At most one save per player in this many milliseconds; of what comes in between, only the last is kept. */
    minIntervalMs: number;
}

/**
 * The loadouts clients send. A client sends all of them on every slot its player fills, and a modified one can send as
 * often as it likes. The first is saved at once, the last of a burst when its wait ends or `flush` is called.
 */
export function createLoadoutSaves<P extends { id: number }, C extends { id: number }>(options: LoadoutSavesOptions<P, C>) {
    const lastSave = new Map<number, number>();
    const waiting = new Map<number, LoadoutSave<P, C> & { timer: unknown }>();

    function save(playerId: number, { player, character, assignments, revision }: LoadoutSave<P, C>): void {
        lastSave.set(playerId, options.now());
        options.save({ player, character, assignments, revision });
    }

    /** Saves what still waits: for a character about to unload, for another one's loadouts, and before another resource's change. */
    function flush(playerId: number): void {
        const entry = waiting.get(playerId);
        if (!entry) return;
        waiting.delete(playerId);
        options.cancel(entry.timer);
        save(playerId, entry);
    }

    function accept(player: P, character: C, assignments: unknown, revision: number): void {
        const playerId = Number(player.id);
        if (waiting.get(playerId)?.character.id !== character.id) flush(playerId);
        const entry = waiting.get(playerId);
        if (entry) { entry.assignments = assignments; entry.revision = revision; return; }
        const wait = (lastSave.get(playerId) ?? -Infinity) + options.minIntervalMs - options.now();
        if (wait <= 0) { save(playerId, { player, character, assignments, revision }); return; }
        waiting.set(playerId, { player, character, assignments, revision, timer: options.after(() => flush(playerId), wait) });
    }

    return {
        accept,
        flush,
        flushAll: () => { for (const playerId of [...waiting.keys()]) flush(playerId); },
        /** For a player who left: what waited is still saved. */
        forget(playerId: number): void { flush(playerId); lastSave.delete(playerId); },
    };
}
