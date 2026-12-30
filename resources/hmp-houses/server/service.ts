import normalizeModule = require("../shared/normalize");
import type { HmpCoreGroup } from "../../hmp-core/types";
import type { HmpHouseId, HmpHouseMutationOptions, HmpHousePointFilter, HmpHousePointOptions, HmpHousePointTransaction, HmpHouseStanding } from "../types";
import type { HousesDependencies, HousesService, Player, PointDraft, PointFilter } from "./internal";

const { HOUSES, house: normalizeHouse, nativeHouse, clean, positiveId, limit, signedAmount, metadata } = normalizeModule;
const COMMON_ROOMS_KEY = "hmp-houses:commonRooms";
const BARRED_ROOMS_KEY = "hmp-houses:commonRoomsBarred";
const HOURGLASS_LIMIT = 1_000_000;

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** The one house with the most points; null on a tie at the top, which includes no house having any. */
function leader(standings: ReadonlyArray<HmpHouseStanding>): HmpHouseId | null {
    const top = Math.max(...standings.map((row) => row.points));
    const leaders = standings.filter((row) => row.points === top);
    return leaders.length === 1 ? leaders[0].house : null;
}

function grantedRooms(value: unknown): HmpHouseId[] {
    return Array.isArray(value) ? HOUSES.filter((entry) => value.includes(entry)) : [];
}

function createHousesService(dependencies: HousesDependencies): HousesService {
    const { repository, core, events, logger, config, migrations } = dependencies;
    function emit(eventName: string, payload: Record<string, unknown>): void {
        void Promise.resolve(events.emit(eventName, payload)).catch((error: unknown) => { logger.warn(`[hmp-houses] a ${eventName} listener failed: ${messageOf(error)}`); });
    }
    const now = dependencies.now || Date.now;
    const startedAt = now();
    const syncedPlayers = new Set<number>();
    const commonRoomPlayers = new Map<number, Player>();
    const barredPlayers = new Map<number, Player>();
    let state: "starting" | "ready" | "degraded" | "stopped" = "starting";
    let lastError = "";
    let pendingTransactions = 0;
    let startPromise: Promise<void> | null = null;
    let warnedCommonRooms = false;
    let warnedBarred = false;
    let warnedBanners = false;
    let hungBanners: HmpHouseId | "none" | null = null;
    let bannerQueue = Promise.resolve();
    let hourglassQueue = Promise.resolve();
    const roomChanges = new Map<number, Promise<void>>();

    function start(): Promise<void> {
        if (state === "stopped") return Promise.reject(new Error("hmp-houses is stopped"));
        if (startPromise) return startPromise;
        state = "starting";
        startPromise = repository.migrate(migrations).then(async () => {
            pendingTransactions = (await repository.pendingPoints(200)).length;
            state = "ready";
            lastError = "";
            await queueBanners();
            await queueHourglasses();
        }).catch((error) => {
            state = "degraded";
            lastError = messageOf(error).slice(0, 191);
            startPromise = null;
            throw error;
        });
        return startPromise;
    }

    function playerId(player: Player): number {
        const id = Number(player?.id);
        if (!Number.isSafeInteger(id) || id < 0) throw new TypeError("a connected player is required");
        return id;
    }

    function activeCharacter(player: Player) {
        playerId(player);
        const character = core.characters.active(player);
        if (!character) throw new Error("Select a character before using houses");
        return character;
    }

    function characterId(target: Player | number): number {
        return typeof target === "number" ? positiveId(target, "character id") : activeCharacter(target).id;
    }

    function actorCharacterId(actor: Player | number | null | undefined): number | null {
        if (actor === undefined || actor === null) return null;
        return characterId(actor);
    }

    function onlinePlayer(characterId: number): Player | null {
        return core.sessions.all().find((session) => session.character?.id === characterId)?.player || null;
    }

    // The host's house and common rooms belong to the connection, so what was read for one character must not be
    // applied once the player is on another. Made before the read and asked by id: a player who left meanwhile cannot
    // be passed to another resource.
    function stillPlaying(player: Player, characterId: number): () => boolean {
        const id = playerId(player);
        return () => core.characters.active(id)?.id === characterId;
    }

    function optionalText(value: unknown, maximum: number): string {
        return String(value || "").trim().slice(0, maximum);
    }

    function resource(value: unknown): string {
        return clean(value, "source resource", 64);
    }

    async function project(characterId: number, house: HmpHouseId | null): Promise<void> {
        const groups = await core.groups.listCharacter(characterId);
        const ownedKeys = new Set(HOUSES.map((entry) => `${config.groupPrefix}${entry}`));
        for (const group of groups) if (ownedKeys.has(group.key.toLowerCase()) && group.key.toLowerCase() !== (house ? `${config.groupPrefix}${house}` : "")) await core.groups.removeCharacter(characterId, group.key);
        if (house) await core.groups.setCharacter(characterId, `${config.groupPrefix}${house}`, 0, { source: "hmp-houses", house });
    }

    function applyNative(player: Player, house: HmpHouseId | null): void {
        player.house = nativeHouse(house);
        syncedPlayers.add(playerId(player));
    }

    async function sync(player: Player) {
        await start();
        const character = activeCharacter(player);
        const current = stillPlaying(player, character.id);
        const membership = await repository.membership(character.id);
        await project(character.id, membership?.house || null);
        if (current()) applyNative(player, membership?.house || null);
        return membership;
    }

    async function getMembership(target: Player | number) {
        await start();
        return repository.membership(characterId(target));
    }

    async function setMembership(target: Player | number, rawHouse: HmpHouseId, options: HmpHouseMutationOptions<Player>) {
        await start();
        if (!options) throw new TypeError("house mutation options are required");
        const targetCharacterId = characterId(target);
        const house = normalizeHouse(rawHouse);
        const result = await repository.setMembership({
            characterId: targetCharacterId,
            house,
            actorCharacterId: actorCharacterId(options.actor),
            resource: resource(options.resource),
            reason: optionalText(options.reason, 191),
        });
        await project(targetCharacterId, house);
        const player = onlinePlayer(targetCharacterId);
        if (player) applyNative(player, house);
        if (result.previousHouse !== house) emit("hmp:houses:changed", { player, character: player ? core.characters.active(player) : null, membership: result.membership, previousHouse: result.previousHouse });
        return result.membership;
    }

    async function clearMembership(target: Player | number, options: HmpHouseMutationOptions<Player>): Promise<boolean> {
        await start();
        if (!options) throw new TypeError("house mutation options are required");
        const targetCharacterId = characterId(target);
        const previousHouse = await repository.clearMembership(targetCharacterId, actorCharacterId(options.actor), resource(options.resource), optionalText(options.reason, 191));
        await project(targetCharacterId, null);
        const player = onlinePlayer(targetCharacterId);
        if (player) applyNative(player, null);
        if (previousHouse) emit("hmp:houses:changed", { player, character: player ? core.characters.active(player) : null, membership: null, previousHouse });
        return previousHouse !== null;
    }

    function pointReference(value: unknown): string {
        const reference = clean(value, "house point reference", 96);
        if (!/^[A-Za-z0-9_.:-]+$/.test(reference)) throw new TypeError("house point reference may contain only letters, numbers, dot, underscore, colon, and dash");
        return reference;
    }

    function pointDraft(rawHouse: HmpHouseId, rawAmount: number, options: HmpHousePointOptions<Player>): PointDraft {
        if (!options) throw new TypeError("house point options are required");
        return {
            reference: pointReference(options.reference),
            house: normalizeHouse(rawHouse),
            amount: signedAmount(rawAmount),
            actorCharacterId: actorCharacterId(options.actor),
            resource: resource(options.resource),
            reason: optionalText(options.reason, 191),
            metadata: metadata(options.metadata),
        };
    }

    function pointFilter(filter: HmpHousePointFilter | undefined): PointFilter {
        if (filter === undefined || filter === null) return {};
        if (typeof filter !== "object") throw new TypeError("house point filter must be an object");
        const result: PointFilter = {};
        if (filter.resource !== undefined) result.resource = resource(filter.resource);
        if (filter.since !== undefined) {
            const since = new Date(filter.since).getTime();
            if (!Number.isFinite(since)) throw new TypeError("house point filter since must be a date");
            // Rounded up, so a row from the second the window opens is never left out.
            result.ageSeconds = Math.max(0, Math.ceil((now() - since) / 1000));
        }
        return result;
    }

    function assertReplay(transaction: HmpHousePointTransaction, draft: PointDraft): void {
        if (transaction.house !== draft.house || transaction.amount !== draft.amount || transaction.actorCharacterId !== draft.actorCharacterId || transaction.resource !== draft.resource) {
            throw Object.assign(new Error(`House point reference '${draft.reference}' was reused for a different operation`), { code: "HMP_HOUSES_REFERENCE" });
        }
    }

    async function refreshPending(): Promise<void> {
        try { pendingTransactions = (await repository.pendingPoints(200)).length; }
        catch (error) { logger.warn(`[hmp-houses] could not refresh pending points: ${messageOf(error)}`); }
    }

    async function announcePoint(transaction: HmpHousePointTransaction, recovered = false): Promise<void> {
        let standing: HmpHouseStanding;
        try { standing = await repository.standing(transaction.house); }
        catch (error) {
            logger.warn(`[hmp-houses] could not refresh ${transaction.house} after ${transaction.reference}: ${messageOf(error)}`);
            // applyPoint returns the balance and completion time from the committed ledger row.
            standing = { house: transaction.house, points: transaction.balanceAfter!, updatedAt: transaction.completedAt! };
        }
        emit("hmp:houses:points", recovered ? { transaction, standing, recovered } : { transaction, standing });
        await followLeader();
        await queueHourglasses();
    }

    async function adjust(rawHouse: HmpHouseId, rawAmount: number, options: HmpHousePointOptions<Player>): Promise<HmpHousePointTransaction> {
        await start();
        const draft = pointDraft(rawHouse, rawAmount, options);
        const begun = await repository.beginPoint(draft);
        assertReplay(begun.transaction, draft);
        if (begun.transaction.status === "failed") throw new Error(`House point transaction '${draft.reference}' failed: ${begun.transaction.error}`);
        let applied = false;
        let transaction: HmpHousePointTransaction = begun.transaction;
        try { if (begun.transaction.status !== "completed") ({ applied, transaction } = await repository.applyPoint(draft.reference, config.allowNegativePoints)); }
        catch (error) {
            if (begun.transaction.status === "pending") await repository.failPoint(draft.reference, messageOf(error));
            await refreshPending();
            throw error;
        }
        await refreshPending();
        if (transaction.status === "failed") throw new Error(transaction.error);
        if (applied) await announcePoint(transaction);
        return transaction;
    }

    async function recover(rawReference: string): Promise<HmpHousePointTransaction> {
        await start();
        const reference = pointReference(rawReference);
        const existing = await repository.pointTransaction(reference);
        if (!existing) throw new Error(`House point transaction '${reference}' does not exist`);
        if (existing.status === "failed") throw new Error(`House point transaction '${reference}' failed: ${existing.error}`);
        const { applied, transaction } = existing.status === "completed" ? { applied: false, transaction: existing } : await repository.applyPoint(reference, config.allowNegativePoints);
        await refreshPending();
        if (transaction.status === "failed") throw new Error(transaction.error);
        if (applied) await announcePoint(transaction, true);
        return transaction;
    }

    // Banners are server-wide, so hanging them queues behind any earlier hang and reads the latest standings.
    function queueBanners(): Promise<void> {
        bannerQueue = bannerQueue.then(hangBanners).catch((error) => { logger.warn(`[hmp-houses] could not hang the Great Hall banners: ${messageOf(error)}`); });
        return bannerQueue;
    }

    function followLeader(): Promise<void> {
        return config.greatHallBanners === "leader" ? queueBanners() : Promise.resolve();
    }

    async function hangBanners(): Promise<void> {
        if (config.greatHallBanners === "game") return;
        const world = dependencies.world;
        if (typeof world?.setGreatHallBanners !== "function") {
            if (!warnedBanners) {
                warnedBanners = true;
                logger.warn("[hmp-houses] greatHallBanners needs a HogwartsMP host with World.setGreatHallBanners; the Great Hall keeps the game's banners");
            }
            return;
        }
        const banners = config.greatHallBanners === "leader" ? leader(await repository.standings()) : config.greatHallBanners;
        if (!banners || banners === hungBanners || state === "stopped") return;
        if (world.setGreatHallBanners(banners === "none" ? "none" : nativeHouse(banners))) hungBanners = banners;
    }

    // The hourglasses are server-wide too, so filling them queues behind any earlier fill and reads the latest standings.
    function queueHourglasses(): Promise<void> {
        if (!config.hourglasses || typeof dependencies.housePoints?.setAll !== "function") return Promise.resolve();
        hourglassQueue = hourglassQueue.then(fillHourglasses).catch((error) => { logger.warn(`[hmp-houses] could not fill the Reception Hall hourglasses: ${messageOf(error)}`); });
        return hourglassQueue;
    }

    async function fillHourglasses(): Promise<void> {
        const standings = await repository.standings();
        if (state === "stopped") return;
        dependencies.housePoints?.setAll?.(Object.fromEntries(standings.map((row) => [nativeHouse(row.house), Math.max(-HOURGLASS_LIMIT, Math.min(HOURGLASS_LIMIT, row.points))])));
    }

    function releaseBanners(): void {
        if (hungBanners === null) return;
        hungBanners = null;
        try { dependencies.world?.setGreatHallBanners?.("game"); }
        catch (error) { logger.warn(`[hmp-houses] could not release the Great Hall banners: ${messageOf(error)}`); }
    }

    async function listCommonRooms(target: Player | number): Promise<HmpHouseId[]> {
        await start();
        return grantedRooms(await core.metadata.getCharacter(characterId(target), COMMON_ROOMS_KEY));
    }

    function inCommonRoomGroups(groups: HmpCoreGroup[]): boolean {
        const grades = new Map(groups.map((group) => [group.key.toLowerCase(), Number(group.grade) || 0]));
        return config.commonRoomGroups.some((required) => (grades.get(required.key) ?? Number.NEGATIVE_INFINITY) >= required.minimumGrade);
    }

    async function syncCommonRooms(player: Player): Promise<HmpHouseId[] | null> {
        await start();
        const character = activeCharacter(player);
        const current = stillPlaying(player, character.id);
        const granted = grantedRooms(await core.metadata.getCharacter(character.id, COMMON_ROOMS_KEY));
        const access = config.commonRoomGroups.length && granted.length < HOUSES.length && inCommonRoomGroups(await core.groups.effective(player)) ? [...HOUSES] : granted;
        if (!current()) return null;
        if (!Array.isArray(player.commonRooms)) {
            if (access.length && !warnedCommonRooms) {
                warnedCommonRooms = true;
                logger.warn("[hmp-houses] common-room access needs a HogwartsMP host with player.commonRooms; players enter only their own house's");
            }
            return null;
        }
        player.commonRooms = access.map((house) => nativeHouse(house));
        if (access.length) commonRoomPlayers.set(playerId(player), player);
        else commonRoomPlayers.delete(playerId(player));
        await syncBarredRooms(player);
        return access;
    }

    async function listBarredRooms(target: Player | number): Promise<HmpHouseId[]> {
        await start();
        return grantedRooms(await core.metadata.getCharacter(characterId(target), BARRED_ROOMS_KEY));
    }

    // ArcaneMP 1.18 keeps a barred entrance shut for this player alone, their own house's included.
    async function syncBarredRooms(player: Player): Promise<HmpHouseId[] | null> {
        const character = activeCharacter(player);
        const current = stillPlaying(player, character.id);
        const barred = grantedRooms(await core.metadata.getCharacter(character.id, BARRED_ROOMS_KEY));
        if (!current()) return null;
        if (!Array.isArray(player.commonRoomsBarred)) {
            if (barred.length && !warnedBarred) {
                warnedBarred = true;
                logger.warn("[hmp-houses] barring a common room needs a HogwartsMP host with player.commonRoomsBarred; every entrance opens as the game decides");
            }
            return null;
        }
        player.commonRoomsBarred = barred.map((house) => nativeHouse(house));
        if (barred.length) barredPlayers.set(playerId(player), player);
        else barredPlayers.delete(playerId(player));
        return barred;
    }

    // Bars and grants are lists read, changed and written whole, so one character's changes run one after another.
    function changeRooms<T>(target: Player | number, change: (id: number) => Promise<T>): Promise<T> {
        const id = characterId(target);
        const result = (roomChanges.get(id) || Promise.resolve()).then(() => change(id));
        const settled = result.then(() => undefined, () => undefined);
        roomChanges.set(id, settled);
        void settled.then(() => { if (roomChanges.get(id) === settled) roomChanges.delete(id); });
        return result;
    }

    async function writeBarredRooms(target: Player | number, rooms: HmpHouseId[]): Promise<void> {
        const id = characterId(target);
        await core.metadata.setCharacter(id, BARRED_ROOMS_KEY, rooms);
        const player = typeof target === "number" ? onlinePlayer(id) : target;
        if (player) await syncBarredRooms(player);
    }

    async function barCommonRoom(target: Player | number, rawHouse: HmpHouseId): Promise<boolean> {
        const house = normalizeHouse(rawHouse);
        return changeRooms(target, async (id) => {
            const rooms = await listBarredRooms(id);
            if (rooms.includes(house)) return false;
            await writeBarredRooms(id, HOUSES.filter((entry) => entry === house || rooms.includes(entry)));
            return true;
        });
    }

    async function unbarCommonRoom(target: Player | number, rawHouse: HmpHouseId): Promise<boolean> {
        const house = normalizeHouse(rawHouse);
        return changeRooms(target, async (id) => {
            const rooms = await listBarredRooms(id);
            if (!rooms.includes(house)) return false;
            await writeBarredRooms(id, rooms.filter((entry) => entry !== house));
            return true;
        });
    }

    async function writeCommonRooms(target: Player | number, rooms: HmpHouseId[]): Promise<void> {
        const id = characterId(target);
        await core.metadata.setCharacter(id, COMMON_ROOMS_KEY, rooms);
        const player = typeof target === "number" ? onlinePlayer(id) : target;
        if (player) await syncCommonRooms(player);
    }

    async function grantCommonRoom(target: Player | number, rawHouse: HmpHouseId): Promise<boolean> {
        const house = normalizeHouse(rawHouse);
        return changeRooms(target, async (id) => {
            const rooms = await listCommonRooms(id);
            if (rooms.includes(house)) return false;
            await writeCommonRooms(id, HOUSES.filter((entry) => entry === house || rooms.includes(entry)));
            return true;
        });
    }

    async function revokeCommonRoom(target: Player | number, rawHouse: HmpHouseId): Promise<boolean> {
        const house = normalizeHouse(rawHouse);
        return changeRooms(target, async (id) => {
            const rooms = await listCommonRooms(id);
            if (!rooms.includes(house)) return false;
            await writeCommonRooms(id, rooms.filter((entry) => entry !== house));
            return true;
        });
    }

    async function clearCommonRooms(target: Player | number): Promise<number> {
        return changeRooms(target, async (id) => {
            const rooms = await listCommonRooms(id);
            if (rooms.length) await writeCommonRooms(id, []);
            return rooms.length;
        });
    }

    async function groupsChanged(change: unknown): Promise<void> {
        if (!config.commonRoomGroups.length || state === "stopped") return;
        const value = change && typeof change === "object" ? change as { key?: unknown; group?: { key?: unknown } } : {};
        const key = String(value.group?.key ?? value.key ?? "").toLowerCase();
        if (key && !config.commonRoomGroups.some((group) => group.key === key)) return;
        await Promise.all(core.sessions.all().filter((session) => session.character && session.player).map(async (session) => {
            try { await syncCommonRooms(session.player); }
            catch (error) { logger.warn(`[hmp-houses] could not refresh common rooms for #${session.player.id}: ${messageOf(error)}`); }
        }));
    }

    // A stop takes every grant and bar back, so a restarted hmp-houses gives them again to whoever is already playing.
    async function resume(): Promise<void> {
        await start();
        await Promise.all(core.sessions.all().filter((session) => session.character && session.player).map(async (session) => {
            try { await syncCommonRooms(session.player); }
            catch (error) { logger.warn(`[hmp-houses] could not reapply common rooms for #${session.player.id}: ${messageOf(error)}`); }
        }));
    }

    async function characterLoaded(player: Player): Promise<void> {
        const id = player.id;
        try { await sync(player); }
        catch (error) { logger.warn(`[hmp-houses] could not synchronize #${id}: ${messageOf(error)}`); }
        try { await syncCommonRooms(player); }
        catch (error) { logger.warn(`[hmp-houses] could not apply common rooms for #${id}: ${messageOf(error)}`); }
    }

    function disconnect(player: Player): boolean {
        syncedPlayers.delete(Number(player.id));
        commonRoomPlayers.delete(Number(player.id));
        barredPlayers.delete(Number(player.id));
        return true;
    }

    async function stop(): Promise<void> {
        state = "stopped";
        syncedPlayers.clear();
        for (const player of commonRoomPlayers.values()) {
            try { player.commonRooms = []; }
            catch (error) { logger.warn(`[hmp-houses] could not take common rooms back from #${player.id}: ${messageOf(error)}`); }
        }
        commonRoomPlayers.clear();
        for (const player of barredPlayers.values()) {
            try { player.commonRoomsBarred = []; }
            catch (error) { logger.warn(`[hmp-houses] could not lift the common-room bars on #${player.id}: ${messageOf(error)}`); }
        }
        barredPlayers.clear();
        releaseBanners();
    }

    return Object.freeze({
        membership: Object.freeze({
            get: getMembership, set: setMembership, clear: clearMembership,
            members: async (rawHouse: HmpHouseId, rawLimit = 50) => { await start(); return repository.members(normalizeHouse(rawHouse), limit(rawLimit)); },
            history: async (rawCharacterId: number, rawLimit = 50) => { await start(); return repository.membershipHistory(positiveId(rawCharacterId, "character id"), limit(rawLimit)); },
            sync,
        }),
        points: Object.freeze({
            get: async (rawHouse: HmpHouseId) => { await start(); return repository.standing(normalizeHouse(rawHouse)); },
            standings: async () => { await start(); return repository.standings(); },
            adjust,
            award: (house: HmpHouseId, amount: number, options: HmpHousePointOptions<Player>) => {
                const value = signedAmount(amount);
                if (value < 0) throw new TypeError("award amount must be positive");
                return adjust(house, value, options);
            },
            deduct: (house: HmpHouseId, amount: number, options: HmpHousePointOptions<Player>) => {
                const value = signedAmount(amount);
                if (value < 0) throw new TypeError("deduct amount must be positive");
                return adjust(house, -value, options);
            },
            transaction: async (reference: string) => { await start(); return repository.pointTransaction(pointReference(reference)); },
            history: async (rawHouse?: HmpHouseId, rawLimit = 50, filter?: HmpHousePointFilter) => {
                await start();
                return repository.pointHistory(rawHouse ? normalizeHouse(rawHouse) : undefined, limit(rawLimit), pointFilter(filter));
            },
            total: async (rawHouse: HmpHouseId, filter?: HmpHousePointFilter) => { await start(); return repository.pointTotal(normalizeHouse(rawHouse), pointFilter(filter)); },
            pending: async (rawLimit = 50) => { await start(); const rows = await repository.pendingPoints(limit(rawLimit)); pendingTransactions = rows.length; return rows; },
            recover,
        }),
        commonRooms: Object.freeze({
            list: listCommonRooms, grant: grantCommonRoom, revoke: revokeCommonRoom, clear: clearCommonRooms, sync: syncCommonRooms,
            barred: listBarredRooms, bar: barCommonRoom, unbar: unbarCommonRoom,
        }),
        status: () => ({ state, lastError, syncedPlayers: syncedPlayers.size, pendingTransactions, uptimeMs: Math.max(0, now() - startedAt) }),
        start, resume, characterLoaded, groupsChanged, disconnect, stop,
    });
}

export = { createHousesService, leader, COMMON_ROOMS_KEY, BARRED_ROOMS_KEY };
