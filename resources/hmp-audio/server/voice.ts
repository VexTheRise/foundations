import sharedVoice = require("../shared/voice");

const { roundVoiceVolume } = sharedVoice;

/** Where volumes are kept, per account: hmp-core metadata in the resource. */
export interface VoiceVolumeStore {
    get(accountId: number): Promise<unknown>;
    set(accountId: number, volume: number): Promise<unknown>;
}

export interface VoiceVolumeStoreOptions {
    /** The store, or null while hmp-core is not there; looked up on each use. */
    store(): VoiceVolumeStore | null;
    now(): number;
    after(handler: () => void, ms: number): unknown;
    /** At most one write per account in this many milliseconds; later changes wait and only the last is kept. */
    minIntervalMs: number;
    warn(message: string): void;
}

/**
 * Each account's volume, read from the store once and kept in memory. A client sends its volume when its
 * panel hides, but a modified client can send as often as it likes: an unchanged value is dropped, and an
 * account is written at most once per `minIntervalMs`, with the last value of the wait.
 */
export function createVoiceVolumeStore(options: VoiceVolumeStoreOptions) {
    const known = new Map<number, number | null>();
    const reading = new Map<number, Promise<number | null>>();
    const lastWrite = new Map<number, number>();
    const pending = new Map<number, number>();
    const timers = new Set<number>();

    async function read(accountId: number): Promise<number | null> {
        if (known.has(accountId)) return known.get(accountId) ?? null;
        const running = reading.get(accountId);
        if (running) return running;
        const store = options.store();
        if (!store) return null;
        const promise = store.get(accountId)
            .then((value) => {
                const volume = roundVoiceVolume(value);
                if (!known.has(accountId)) known.set(accountId, volume);
                return known.get(accountId) ?? null;
            })
            .finally(() => reading.delete(accountId));
        reading.set(accountId, promise);
        return promise;
    }

    function flush(accountId: number): void {
        timers.delete(accountId);
        const volume = pending.get(accountId);
        pending.delete(accountId);
        const store = options.store();
        if (volume === undefined || !store) return;
        lastWrite.set(accountId, options.now());
        store.set(accountId, volume).catch((error: unknown) => {
            if (!pending.has(accountId) && known.get(accountId) === volume) pending.set(accountId, volume);
            options.warn(`Could not save a voice volume: ${error instanceof Error ? error.message : String(error)}`);
        });
    }

    /** Takes a volume from a client; returns false for a value that is not a volume. */
    function save(accountId: number, value: unknown): boolean {
        const volume = roundVoiceVolume(value);
        if (volume === null) return false;
        const waiting = pending.has(accountId);
        if (!waiting && known.get(accountId) === volume) return true;
        known.set(accountId, volume);
        pending.set(accountId, volume);
        if (timers.has(accountId)) return true;
        const wait = (lastWrite.get(accountId) ?? -Infinity) + options.minIntervalMs - options.now();
        if (wait <= 0) {
            flush(accountId);
        } else {
            timers.add(accountId);
            options.after(() => flush(accountId), wait);
        }
        return true;
    }

    /** Writes pending volumes, including failed saves, as the resource stops; a later timer finds nothing. */
    function flushAll(): number {
        const waiting = [...pending.keys()];
        for (const accountId of waiting) flush(accountId);
        return waiting.length;
    }

    return { read, save, flush: flushAll };
}
