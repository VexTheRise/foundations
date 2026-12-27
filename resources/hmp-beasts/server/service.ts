import { randomUUID } from "node:crypto";
import type { HmpBeastContext, HmpBeastGender, HmpBeastInit, HmpBeastPlayer, HmpBeastPosition, HmpBeastsStatus, HmpStoredBeast } from "../types";
import type { BeastsDependencies, BeastsService, NativeBeastHandle, NativeCapturedBeast } from "./internal";

/** What one player's game holds for their current character. */
interface PlayerBag<P> {
    player: P;
    characterId: number;
    /** The game's bag entry id for each stored beast's uid; entry ids are only good for this connection. */
    entries: Map<number, string>;
}

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);
const copy = (beast: HmpStoredBeast): HmpStoredBeast => ({ ...beast });
/** How far in front of the player `bag.release` lets a beast go, in game units (centimetres). */
const RELEASE_DISTANCE = 300;

function createBeastService<P extends HmpBeastPlayer>(deps: BeastsDependencies<P>): BeastsService<P> {
    const { config, native, repository, core } = deps;
    const now = deps.now || Date.now;
    const uid = deps.uid || randomUUID;
    const startedAt = now();
    let state: HmpBeastsStatus["state"] = "starting";
    let lastError = "";
    let readyPromise: Promise<void> | null = null;
    const bags = new Map<number, PlayerBag<P>>();
    // Bumped on every attach and detach, so a bag still loading for a character the player has left gives up.
    const generations = new Map<number, number>();
    // Only while a character is loaded; everything else reads the database.
    const cache = new Map<number, HmpStoredBeast[]>();
    // Saves for one character run one after another, so an older bag never lands on a newer one.
    const writes = new Map<number, Promise<void>>();
    const loads = new Map<number, Promise<{ found: boolean; beasts: HmpStoredBeast[] }>>();
    // Beasts caught while the player's bag was still loading: the game's entry id and the uid each was stored under.
    const early = new Map<number, Map<number, string>>();

    const warn = (message: string) => deps.logger?.warn(message);
    let warnedWild = false;
    // A function, not a narrowed read: stop() can land during any await.
    const stopped = () => state === "stopped";
    const bump = (playerId: number) => {
        const next = (generations.get(playerId) || 0) + 1;
        generations.set(playerId, next);
        early.delete(playerId);
        return next;
    };
    const characterOf = (player: P): number | null => core.characters.active(player)?.id ?? null;
    /** Who has this character's bag in their game right now. Read it after an await: the bag may have loaded or left meanwhile. */
    const playing = (characterId: number): P | null => {
        for (const bag of bags.values()) if (bag.characterId === characterId) return bag.player;
        return null;
    };

    async function settled(): Promise<void> {
        if (state === "starting" && readyPromise) await readyPromise.catch(() => undefined);
    }

    function load(characterId: number): Promise<{ found: boolean; beasts: HmpStoredBeast[] }> {
        const cached = cache.get(characterId);
        if (cached) return Promise.resolve({ found: true, beasts: cached });
        const running = loads.get(characterId);
        if (running) return running;
        const loading = (async () => {
            // A refused change saves its undo behind it, so one write can follow another.
            while (writes.has(characterId)) await writes.get(characterId)!.catch(() => undefined);
            const row = await repository.load(characterId);
            return { found: row !== null, beasts: row ?? [] };
        })();
        loads.set(characterId, loading);
        const clear = () => { if (loads.get(characterId) === loading) loads.delete(characterId); };
        loading.then(clear, clear);
        return loading;
    }
    const stored = async (characterId: number): Promise<HmpStoredBeast[]> => (await load(characterId)).beasts;

    function persist(characterId: number, beasts: HmpStoredBeast[]): Promise<void> {
        const snapshot = beasts.map(copy);
        const previous = writes.get(characterId) || Promise.resolve();
        const next = previous.catch(() => undefined).then(() => repository.save(characterId, snapshot));
        writes.set(characterId, next);
        next.then(
            () => { if (writes.get(characterId) === next) writes.delete(characterId); },
            (error) => {
                lastError = `Could not save the bag of character ${characterId}: ${messageOf(error)}`;
                warn(lastError);
                if (writes.get(characterId) === next) writes.delete(characterId);
            },
        );
        return next;
    }

    /** Saves a bag change; one the database refuses is undone and rejects, so a caller may try it again. */
    async function commit(characterId: number, beasts: HmpStoredBeast[], undo: () => void): Promise<void> {
        try { await persist(characterId, beasts); }
        catch (error) {
            undo();
            // A later change saved in the meantime, or a commit whose answer was lost, wrote the undone change too.
            void persist(characterId, beasts).catch(() => undefined);
            throw error;
        }
    }

    function giveToGame(player: P, bag: PlayerBag<P>, beast: HmpStoredBeast): boolean {
        if (!native) return false;
        try {
            const entry = native.giveCaptured(player, {
                species: beast.species,
                gender: beast.gender,
                ...(beast.color ? { color: beast.color } : {}),
                ...(beast.name ? { name: beast.name } : {}),
            });
            if (!entry) return false;
            bag.entries.set(entry.id, beast.uid);
            if (!beast.color) beast.color = entry.color;
            return true;
        } catch (error) {
            warn(`Could not put ${beast.species} ${beast.uid} into #${player.id}'s bag: ${messageOf(error)}`);
            return false;
        }
    }

    function takeFromGame(player: P, entryId: number): void {
        if (!native) return;
        try { native.takeCaptured(player, entryId); }
        catch (error) { warn(`Could not take bag entry ${entryId} from #${player.id}: ${messageOf(error)}`); }
    }

    async function attachNow(player: P, characterId: number, generation = bump(player.id), adopt = false): Promise<void> {
        if (state === "stopped") return;
        let row: { found: boolean; beasts: HmpStoredBeast[] };
        try { row = await load(characterId); }
        catch (error) {
            lastError = `Could not load the bag of character ${characterId}: ${messageOf(error)}`;
            warn(lastError);
            return;
        }
        if (generations.get(player.id) !== generation || stopped()) return;
        const bag: PlayerBag<P> = { player, characterId, entries: new Map() };
        bags.set(player.id, bag);
        const caught = early.get(player.id);
        early.delete(player.id);
        if (native && !row.found && adopt) {
            // Started mid-session with nothing stored for this character yet: keep what its game already holds.
            const kept = row.beasts;
            for (const entry of native.bagOf(player)) {
                const known = caught?.get(entry.id);
                if (known && kept.some((beast) => beast.uid === known)) {
                    bag.entries.set(entry.id, known);
                    continue;
                }
                const beast: HmpStoredBeast = { uid: uid(), species: entry.species, color: entry.color, gender: entry.gender, name: entry.name || "", caughtAt: now() };
                bag.entries.set(entry.id, beast.uid);
                kept.push(beast);
            }
            cache.set(characterId, kept);
            if (kept.length) await persist(characterId, kept).catch(() => undefined);
            return;
        }
        const beasts = row.beasts;
        cache.set(characterId, beasts);
        if (!native) return;
        // Whatever this connection's bag already holds (a restart with a stored bag, a switch whose unload went unseen)
        // gives way to what is stored, so nothing is doubled.
        for (const entry of native.bagOf(player)) takeFromGame(player, entry.id);
        let rolled = false;
        for (const beast of beasts) {
            const hadColor = Boolean(beast.color);
            if (giveToGame(player, bag, beast) && !hadColor) rolled = true;
        }
        if (rolled) await persist(characterId, beasts).catch(() => undefined);
    }

    function respawn(player: P, beast: Pick<HmpStoredBeast, "species" | "gender" | "color" | "name">, at: HmpBeastPosition, yaw?: number): number | null {
        if (!config.release.respawn || !native) return null;
        try {
            const spawned = native.create(beast.species, {
                x: at.x, y: at.y, z: at.z,
                ...(yaw === undefined ? {} : { yaw }),
                gender: beast.gender,
                ...(beast.color ? { color: beast.color } : {}),
                ...(beast.name ? { name: beast.name } : {}),
                preferredOwnerId: player.id,
            });
            if (config.release.capturable) spawned.capturable = true;
            if (config.release.wild) makeWild(spawned);
            return spawned.id;
        } catch (error) {
            warn(`Could not bring back the ${beast.species} #${player.id} released: ${messageOf(error)}`);
            return null;
        }
    }

    // ArcaneMP 1.18 lets a beast's AI notice players and flee them; an older host's beasts have no such switch.
    function makeWild(spawned: NativeBeastHandle): void {
        if ("wild" in spawned) { spawned.wild = true; return; }
        if (warnedWild) return;
        warnedWild = true;
        warn("release.wild needs a HogwartsMP host with beast.wild; released beasts stay tame");
    }

    /** Drops a beast's game entry, if this connection's bag holds one. */
    function unmap(player: P | null, bag: PlayerBag<P> | undefined, beastUid: string): boolean {
        if (!player || !bag) return false;
        for (const [entryId, entryUid] of bag.entries) {
            if (entryUid !== beastUid) continue;
            takeFromGame(player, entryId);
            bag.entries.delete(entryId);
            return true;
        }
        return false;
    }

    /** Puts a beast back where it was in the bag, and into the game of whoever plays the character now. */
    function putBack(characterId: number, beasts: HmpStoredBeast[], beast: HmpStoredBeast, index: number): void {
        beasts.splice(index, 0, beast);
        const player = playing(characterId);
        if (player) giveToGame(player, bags.get(player.id)!, beast);
    }

    function resolve(target: P | number): number {
        if (typeof target === "number") {
            if (!Number.isSafeInteger(target) || target <= 0) throw new TypeError("A character id must be a positive integer");
            return target;
        }
        const characterId = bags.get(target.id)?.characterId ?? characterOf(target);
        if (characterId === null) throw new Error(`${target.nickname} has no character loaded`);
        return characterId;
    }

    function ensureUsable(): void {
        if (state === "stopped") throw new Error("hmp-beasts is stopped");
        if (state === "starting") throw new Error("hmp-beasts is not ready yet");
    }

    function validate(init: HmpBeastInit): { species: string; color: string; gender: HmpBeastGender | undefined; name: string } {
        if (!init || typeof init !== "object") throw new TypeError("A beast must be an object");
        const species = typeof init.species === "string" ? init.species.trim() : "";
        if (!species) throw new TypeError("beast.species is required");
        if (init.gender !== undefined && init.gender !== "male" && init.gender !== "female") throw new TypeError('beast.gender must be "male" or "female"');
        if (init.color !== undefined && typeof init.color !== "string") throw new TypeError("beast.color must be a string");
        if (init.name !== undefined && typeof init.name !== "string") throw new TypeError("beast.name must be a string");
        if (init.name && Buffer.byteLength(init.name, "utf8") > 64) throw new RangeError("beast.name is over 64 bytes");
        const catalog = native?.catalog?.();
        if (catalog) {
            const info = catalog.find((entry) => entry.id === species);
            if (!info) throw new TypeError(`Unknown beast species '${species}'`);
            if (init.color && !info.colors.some((color) => color.id === init.color)) throw new TypeError(`${species} has no colour '${init.color}'`);
        }
        return { species, color: init.color || "", gender: init.gender, name: init.name || "" };
    }

    const describe = (context?: HmpBeastContext<P>) => context?.resource ? ` for ${context.resource}${context.reason ? ` (${context.reason})` : ""}` : "";

    const service: BeastsService<P> = {
        bag: Object.freeze({
            async list(target: P | number) {
                ensureUsable();
                return (await stored(resolve(target))).map(copy);
            },
            async give(target: P | number, init: HmpBeastInit, context?: HmpBeastContext<P>) {
                ensureUsable();
                const value = validate(init);
                const characterId = resolve(target);
                const beasts = await stored(characterId);
                const player = playing(characterId);
                const beast: HmpStoredBeast = {
                    uid: uid(),
                    species: value.species,
                    color: value.color,
                    gender: value.gender ?? (Math.random() < 0.5 ? "male" : "female"),
                    name: value.name,
                    caughtAt: now(),
                };
                if (player) giveToGame(player, bags.get(player.id)!, beast);
                beasts.push(beast);
                await commit(characterId, beasts, () => {
                    const index = beasts.indexOf(beast);
                    if (index < 0) return;
                    beasts.splice(index, 1);
                    const holder = playing(characterId);
                    unmap(holder, holder ? bags.get(holder.id) : undefined, beast.uid);
                });
                deps.logger?.info(`Gave a ${beast.species} to character ${characterId}${describe(context)}`);
                return copy(beast);
            },
            async take(target: P | number, beastUid: string, context?: HmpBeastContext<P>) {
                ensureUsable();
                const characterId = resolve(target);
                const beasts = await stored(characterId);
                const player = playing(characterId);
                const index = beasts.findIndex((beast) => beast.uid === beastUid);
                if (index < 0) return false;
                const [beast] = beasts.splice(index, 1);
                unmap(player, player ? bags.get(player.id) : undefined, beastUid);
                await commit(characterId, beasts, () => putBack(characterId, beasts, beast, index));
                deps.logger?.info(`Took a ${beast.species} from character ${characterId}${describe(context)}`);
                return true;
            },
            async release(player: P, beastUid: string, context?: HmpBeastContext<P>) {
                ensureUsable();
                const bag = bags.get(player.id);
                if (!bag) throw new Error(`${player.nickname} has no character loaded`);
                const where = deps.positionOf(player);
                if (!where) throw new Error(`${player.nickname}'s position is not known yet`);
                const beasts = await stored(bag.characterId);
                if (bags.get(player.id) !== bag) throw new Error(`${player.nickname} left that character`);
                const index = beasts.findIndex((beast) => beast.uid === beastUid);
                if (index < 0) return null;
                const [beast] = beasts.splice(index, 1);
                unmap(player, bag, beastUid);
                await commit(bag.characterId, beasts, () => putBack(bag.characterId, beasts, beast, index));
                // In front of the player and facing them, so it does not spawn inside them.
                const radians = where.yaw * Math.PI / 180;
                const at = { x: where.x + Math.cos(radians) * RELEASE_DISTANCE, y: where.y + Math.sin(radians) * RELEASE_DISTANCE, z: where.z };
                const respawnedBeastId = respawn(player, beast, at, where.yaw + 180);
                deps.logger?.info(`Released a ${beast.species} from character ${bag.characterId}${describe(context)}`);
                deps.emit("hmp:beasts:released", { player, characterId: bag.characterId, beast: copy(beast), at, respawnedBeastId, source: "api" });
                return { beast: copy(beast), respawnedBeastId };
            },
            async rename(target: P | number, beastUid: string, name: string, context?: HmpBeastContext<P>) {
                ensureUsable();
                if (typeof name !== "string") throw new TypeError("A beast name must be a string");
                const next = name.trim();
                if (Buffer.byteLength(next, "utf8") > 64) throw new RangeError("beast.name is over 64 bytes");
                const characterId = resolve(target);
                const beasts = await stored(characterId);
                const beast = beasts.find((entry) => entry.uid === beastUid);
                if (!beast) return null;
                if (beast.name === next) return copy(beast);
                const previous = beast.name;
                const call = (value: string) => {
                    beast.name = value;
                    // The game's bag has no rename, so its entry is swapped for one carrying the new name.
                    const player = playing(characterId);
                    const bag = player ? bags.get(player.id) : undefined;
                    if (player && bag && unmap(player, bag, beastUid)) giveToGame(player, bag, beast);
                };
                call(next);
                await commit(characterId, beasts, () => { if (beast.name === next) call(previous); });
                deps.logger?.info(`Renamed a ${beast.species} of character ${characterId}${describe(context)}`);
                return copy(beast);
            },
        }),

        status: () => ({ state, lastError, loadedBags: bags.size, uptimeMs: now() - startedAt }),

        ready() {
            readyPromise ??= (async () => {
                try { await repository.start(deps.migrations); }
                catch (error) {
                    state = "degraded";
                    lastError = messageOf(error);
                    throw error;
                }
                state = native ? "ready" : "degraded";
                if (!native) lastError = "this server build has no beast capture; bags are not kept";
                for (const player of deps.players()) {
                    const characterId = characterOf(player);
                    if (characterId !== null) await attachNow(player, characterId, bump(player.id), true);
                }
            })();
            return readyPromise;
        },

        async attach(player: P, characterId: number) {
            // Taken before waiting on startup, so an unload during the wait still cancels this load.
            const generation = bump(player.id);
            await settled();
            if (generations.get(player.id) !== generation) return;
            await attachNow(player, characterId, generation);
        },

        detach(player: P) {
            bump(player.id);
            const bag = bags.get(player.id);
            if (!bag) return;
            bags.delete(player.id);
            for (const entryId of bag.entries.keys()) takeFromGame(player, entryId);
            cache.delete(bag.characterId);
        },

        async captured(player: P, captured: NativeCapturedBeast) {
            await settled();
            if (state === "stopped") return;
            const generation = generations.get(player.id);
            const characterId = bags.get(player.id)?.characterId ?? characterOf(player);
            if (characterId === null) {
                warn(`#${player.id} caught a ${captured.species} with no character loaded; it is not kept`);
                return;
            }
            const loaded = bags.has(player.id);
            const beasts = await stored(characterId);
            const current = bags.get(player.id);
            const bag = current?.characterId === characterId ? current : undefined;
            const adopted = bag?.entries.get(captured.id);
            const kept = adopted ? beasts.find((entry) => entry.uid === adopted) : undefined;
            if (kept) {
                deps.emit("hmp:beasts:captured", { player, characterId, beast: copy(kept) });
                return;
            }
            const beast: HmpStoredBeast = {
                uid: uid(),
                species: captured.species,
                color: captured.color,
                gender: captured.gender,
                name: captured.name || "",
                caughtAt: now(),
            };
            beasts.push(beast);
            if (!bag) {
                if (generations.get(player.id) === generation) {
                    if (!early.has(player.id)) early.set(player.id, new Map());
                    early.get(player.id)!.set(captured.id, beast.uid);
                }
            } else if (loaded || !native || native.bagOf(player).some((entry) => entry.id === captured.id)) {
                bag.entries.set(captured.id, beast.uid);
            } else {
                // The bag finished loading first and emptied the game's, this catch included.
                giveToGame(player, bag, beast);
            }
            try { await persist(characterId, beasts); }
            catch { return; }
            deps.emit("hmp:beasts:captured", { player, characterId, beast: copy(beast) });
        },

        async released(player: P, released: NativeCapturedBeast, at: HmpBeastPosition) {
            await settled();
            if (state === "stopped") return;
            const bag = bags.get(player.id);
            const characterId = bag?.characterId ?? characterOf(player);
            let beast: HmpStoredBeast | null = null;
            if (characterId !== null) {
                const beasts = await stored(characterId);
                const mapped = bag?.entries.get(released.id);
                // A loaded bag maps each game entry once. The menu may already have claimed it.
                // Matching by appearance here could take a different beast with the same traits.
                if (bag && !mapped) return;
                bag?.entries.delete(released.id);
                const index = mapped
                    ? beasts.findIndex((entry) => entry.uid === mapped)
                    : beasts.findIndex((entry) => entry.species === released.species && entry.gender === released.gender
                        && entry.color === released.color && entry.name === (released.name || ""));
                if (index >= 0) {
                    beast = beasts.splice(index, 1)[0];
                    await persist(characterId, beasts).catch(() => undefined);
                }
            }
            // Before a bag loads, the game can still release a beast without a stored record.
            const respawnedBeastId = respawn(player, { ...released, name: released.name || "" }, at);
            if (characterId === null) return;
            const record = beast ?? { uid: "", species: released.species, color: released.color, gender: released.gender, name: released.name || "", caughtAt: 0 };
            deps.emit("hmp:beasts:released", { player, characterId, beast: copy(record), at: { x: at.x, y: at.y, z: at.z }, respawnedBeastId, source: "fieldGuide" });
        },

        disconnect(player: P) {
            bump(player.id);
            const bag = bags.get(player.id);
            if (!bag) return;
            bags.delete(player.id);
            cache.delete(bag.characterId);
        },

        stop() {
            state = "stopped";
            bags.clear();
            cache.clear();
            loads.clear();
            early.clear();
        },
    };
    return service;
}

export = { createBeastService };
