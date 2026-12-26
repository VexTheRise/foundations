import type { HmpRacingCheckpoint, HmpRacingRecord, HmpRacingTrack } from "../types";
import { LIMITS, TRACK_ID, checkpoint, normalizeTrack } from "./config";
import { createCourseStore, partKey, type KeyValueStore } from "../../../shared/course-store";

export type { KeyValueStore };

export const TRACKS_SYSTEM = "racing-tracks";
export const RECORDS_SYSTEM = "racing-records";

function parseJson(value: string | null): unknown {
    if (!value) return null;
    try { return JSON.parse(value); } catch { return null; }
}

/** Metadata and one value per checkpoint. The course store chooses the published keys. */
export function serializeTrack(track: HmpRacingTrack): Array<[string, string]> {
    const entries: Array<[string, string]> = [[`${track.id}:meta`, JSON.stringify({
        l: track.label, n: track.laps, a: track.areaId, c: track.checkpoints.length,
        s: [track.start.x, track.start.y, track.start.z, Math.round(track.start.yaw)],
    })]];
    track.checkpoints.forEach((gate, index) => entries.push([`${track.id}:${index}`, JSON.stringify([gate.x, gate.y, gate.z, gate.radius])]));
    return entries;
}

export function parseWorldTrack(id: string, read: (key: string) => string | null): HmpRacingTrack {
    const meta = parseJson(read(`${id}:meta`)) as { l?: unknown; n?: unknown; a?: unknown; c?: unknown; b?: unknown; s?: unknown } | null;
    if (!meta) throw new RangeError(`track ${id} has no metadata`);
    const count = Number(meta.c);
    if (!Number.isSafeInteger(count) || count < 0 || count > LIMITS.checkpoints[1]) throw new RangeError(`track ${id} has a bad checkpoint count`);
    const start = Array.isArray(meta.s) ? meta.s : [];
    const checkpoints = Array.from({ length: count }, (_, index) => {
        const gate = parseJson(read(partKey(id, index, meta.b)));
        if (!Array.isArray(gate)) throw new RangeError(`track ${id} is missing checkpoint ${index}`);
        return { x: gate[0], y: gate[1], z: gate[2], radius: gate[3] };
    });
    return normalizeTrack(id, { label: meta.l, laps: meta.n, areaId: meta.a, start: { x: start[0], y: start[1], z: start[2], yaw: start[3] }, checkpoints }, "world");
}

/** A track being authored: the editor's own until saved. */
export interface TrackDraft {
    id: string;
    label: string;
    laps: number;
    areaId: string;
    start: HmpRacingTrack["start"];
    checkpoints: HmpRacingCheckpoint[];
}

export function createTrackStore(options: {
    store: KeyValueStore;
    configTracks: HmpRacingTrack[];
    warn?(message: string): void;
}) {
    const { store } = options;
    const courses = createCourseStore(store, TRACKS_SYSTEM, RECORDS_SYSTEM, options.warn);
    const configured = new Map(options.configTracks.map((track) => [track.id, track]));
    const queues = new Map<string, Promise<unknown>>();

    function worldIds(): string[] {
        return [...new Set(store.list(TRACKS_SYSTEM).map((entry) => entry.key).filter((key) => key.endsWith(":meta")).map((key) => key.slice(0, -5)))]
            .filter((id) => TRACK_ID.test(id));
    }

    function get(id: string): HmpRacingTrack | null {
        const key = String(id || "").trim().toLowerCase();
        const fromConfig = configured.get(key);
        if (fromConfig) return fromConfig;
        if (!TRACK_ID.test(key) || !store.get(TRACKS_SYSTEM, `${key}:meta`)) return null;
        try { return parseWorldTrack(key, (entry) => store.get(TRACKS_SYSTEM, entry)); }
        catch (error) { options.warn?.(`Track ${key} is unreadable: ${error instanceof Error ? error.message : String(error)}`); return null; }
    }

    function list(): HmpRacingTrack[] {
        const ids = new Set([...configured.keys(), ...worldIds()]);
        return [...ids].sort().flatMap((id) => { const track = get(id); return track ? [track] : []; });
    }

    async function save(draft: TrackDraft): Promise<HmpRacingTrack> {
        if (configured.has(draft.id)) throw new Error(`Track ${draft.id} comes from data/hmp-racing.json; edit it there`);
        const track = normalizeTrack(draft.id, draft, "world");
        await courses.save(track.id, serializeTrack(track));
        return track;
    }

    async function remove(id: string): Promise<boolean> {
        if (configured.has(id)) throw new Error(`Track ${id} comes from data/hmp-racing.json; remove it there`);
        return courses.remove(id);
    }

    function record(id: string): HmpRacingRecord | null {
        const value = parseJson(store.get(RECORDS_SYSTEM, id)) as { t?: unknown; c?: unknown; n?: unknown; at?: unknown } | null;
        const timeMs = Number(value?.t);
        if (!value || !Number.isSafeInteger(timeMs) || timeMs <= 0) return null;
        const characterId = Number(value.c);
        return { track: id, timeMs, characterId: Number.isSafeInteger(characterId) && characterId > 0 ? characterId : null, name: String(value.n || "?"), at: String(value.at || "") };
    }

    async function saveRecord(id: string, timeMs: number, characterId: number | null, name: string, at: string): Promise<boolean> {
        const current = record(id);
        if (current && current.timeMs <= timeMs) return false;
        await store.set(RECORDS_SYSTEM, id, JSON.stringify({ t: Math.round(timeMs), c: characterId, n: name.slice(0, 64), at }));
        return true;
    }

    /** Stores a time when it beats the track's record; true when it did. One write per track at a time. */
    function submit(id: string, timeMs: number, characterId: number | null, name: string, at: string): Promise<boolean> {
        const run = (queues.get(id) || Promise.resolve()).catch(() => undefined)
            .then(() => saveRecord(id, timeMs, characterId, name, at));
        queues.set(id, run);
        return run.finally(() => { if (queues.get(id) === run) queues.delete(id); });
    }

    return { get, list, save, remove, record, submit, checkpoint };
}

export type TrackStore = ReturnType<typeof createTrackStore>;
