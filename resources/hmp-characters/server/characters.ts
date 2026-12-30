import type { HmpCharacterSwitchRequest, HmpCharacterUiModel } from "../types";
import type { HmpCoreCharacter, HmpCoreSession } from "../../hmp-core/types";
import type {
    CharacterConfirmInput,
    CharacterEventPayload,
    CharacterFlowOptions,
    CharacterNameInput,
    CharacterOpenOptions,
    Player,
} from "./internal";
import transmogsModule = require("./transmogs");
import lookModule = require("../shared/look");

const { TRANSMOG_IDS } = transmogsModule;
const { pronounOf, withPronoun } = lookModule;

interface PendingCreation {
    confirming: boolean;
    name?: string;
    pronoun?: string;
    revision?: number;
    timer?: ReturnType<typeof setTimeout>;
}

const MAX_LOOK_BYTES = 60_000;
/** How long the `hmp:character:may-switch` listeners have to answer. */
const SWITCH_ANSWER_MS = 5_000;
const LOOK_KEY = "look";
const LEGACY_APPEARANCE_KEY = "appearance";

function appearanceError(value: HogwartsMpAppearanceOperationError | unknown): Error {
    if (value instanceof Error) return value;
    const message = value && typeof value === "object" && "message" in value ? String(value.message) : String(value);
    return Object.assign(new Error(message), value && typeof value === "object" ? value : {});
}

// ArcaneMP 1.12 publishes looks as arcanemp-look; earlier hosts, and looks saved by them, say hogwartsmp-look.
const LOOK_FORMATS: readonly string[] = ["arcanemp-look", "hogwartsmp-look"];

function parseLook(value: unknown): HogwartsMpLook | null {
    let look = value;
    if (typeof look === "string") {
        try { look = JSON.parse(look); }
        catch (_) { return null; }
    }
    if (!look || typeof look !== "object" || Array.isArray(look)) return null;
    const candidate = look as Partial<HogwartsMpLook>;
    if (!LOOK_FORMATS.includes(candidate.format as string) || !Number.isSafeInteger(candidate.version) || Number(candidate.version) < 1) return null;
    if (candidate.gender !== "male" && candidate.gender !== "female") return null;
    if (!candidate.presets || typeof candidate.presets !== "object" || Array.isArray(candidate.presets)) return null;
    if (!Array.isArray(candidate.gear)) return null;
    return candidate as HogwartsMpLook;
}

function applyLook(player: Player, look: HogwartsMpLook): Promise<HogwartsMpAppearanceOperationResult> {
    return new Promise((resolve, reject) => {
        if (typeof player?.setLook !== "function") {
            reject(Object.assign(new Error("native appearance application is unavailable"), { code: "HMP_CHARACTERS_APPEARANCE_UNAVAILABLE" }));
            return;
        }
        let settled = false;
        const done: HogwartsMpAppearanceCallback = (error, result) => {
            if (settled) return;
            settled = true;
            if (error) reject(appearanceError(error));
            else if (result) resolve(result);
            else reject(Object.assign(new Error("native appearance application returned no result"), { code: "HMP_CHARACTERS_APPEARANCE_INVALID_RESULT" }));
        };
        try { player.setLook(look, done); }
        catch (error) { settled = true; reject(error); }
    });
}

function createCharacterFlow(options: CharacterFlowOptions) {
    const core = options.core;
    const events = options.events || null;
    const logger = options.logger || console;
    const config = options.config || {};
    const isTransmogAllowed = options.isTransmogAllowed || (() => false);
    if (!core?.sessions || !core?.characters || !core?.metadata) throw new TypeError("hmp-core API is required");

    const worldReady = new Set<number>();
    const loadingDone = new Set<number>();
    const initialOpened = new Set<number>();
    const pendingCreation = new Map<number, PendingCreation>();
    const legacyBlobWarnings = new Set<number>();

    const playerId = (player: Player) => Number(player?.id);
    // Asked by id: a player who has left cannot be passed to another resource.
    const connected = (player: Player) => Boolean(core.sessions.get(playerId(player)));

    function send(player: Player, event: string, payload: unknown = {}): boolean {
        if (!player || typeof player.emit !== "function") return false;
        player.emit(event, JSON.stringify(payload));
        return true;
    }

    function notifyError(player: Player, error: unknown): void {
        const message = error instanceof Error ? error.message : String(error);
        let who = "a player who left";
        try {
            who = `#${playerId(player)}`;
            send(player, "hmp-characters:error", { message });
        } catch (_) { /* left */ }
        if (logger && typeof logger.warn === "function") logger.warn(`Character action for ${who} failed: ${message}`);
    }

    function clearPending(player: Player): PendingCreation | null {
        const id = playerId(player);
        const pending = pendingCreation.get(id) || null;
        if (pending?.timer) clearTimeout(pending.timer);
        pendingCreation.delete(id);
        return pending;
    }

    async function storedLook(characterId: number): Promise<HogwartsMpLook | null> {
        const current = parseLook(await core.metadata.getCharacter(characterId, LOOK_KEY));
        if (current) return current;

        const legacyValue = await core.metadata.getCharacter(characterId, LEGACY_APPEARANCE_KEY);
        if (legacyValue === undefined || legacyValue === null || legacyValue === "") return null;
        const legacyLook = parseLook(legacyValue);
        if (!legacyLook) {
            if (!legacyBlobWarnings.has(characterId) && logger && typeof logger.warn === "function") {
                legacyBlobWarnings.add(characterId);
                logger.warn(`Character ${characterId} has a legacy appearance blob that the JSON-only look API cannot import`);
            }
            return null;
        }

        // A short-lived Foundation build stored JSON text under the old key. Migrate that form
        // lazily; opaque blobs deliberately remain untouched because the converter no longer exists.
        try {
            await core.metadata.setCharacter(characterId, LOOK_KEY, legacyLook);
            await core.metadata.deleteCharacter(characterId, LEGACY_APPEARANCE_KEY);
        } catch (error) {
            if (logger && typeof logger.warn === "function") {
                logger.warn(`Could not migrate the stored JSON look for character ${characterId}: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
        return legacyLook;
    }

    async function askMaySwitch(player: Player, character: HmpCoreCharacter): Promise<void> {
        const active = core.characters.active(player);
        if (!active || active.id === character.id || !events || typeof events.emit !== "function") return;
        // Another resource gets a copy of the request, so what it sets there never arrives here; a call to deny does.
        const request: HmpCharacterSwitchRequest<Player> = {
            player, from: active, to: character, allow: true, reason: "",
            deny(reason) { request.allow = false; request.reason = String(reason || ""); },
        };
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const answered = Promise.resolve(events.emit("hmp:character:may-switch", request)).then(() => true);
            // A listener that never settles would keep the player off every other character until they reconnect.
            const timeUp = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), SWITCH_ANSWER_MS); });
            if (!await Promise.race([answered, timeUp])) throw new Error(`a hmp:character:may-switch listener has not answered in ${SWITCH_ANSWER_MS / 1000} s`);
        } catch (error) {
            if (logger && typeof logger.error === "function") logger.error(`Character switch policy failed: ${error instanceof Error ? error.message : String(error)}`);
        } finally { clearTimeout(timer); }
        if (request.allow === false) {
            const denied = new Error(String(request.reason || "You cannot change character right now."));
            throw Object.assign(denied, { code: "HMP_CHARACTERS_SWITCH_DENIED" });
        }
    }

    // "Last played" is a badge. Its metadata is not part of loading or deleting a character.
    async function lastPlayed<T>(action: string, work: (key: string) => Promise<T>): Promise<T | undefined> {
        try { return await work("hmp-characters:last"); }
        catch (error) {
            logger.warn(`Could not ${action} last played character: ${error instanceof Error ? error.message : String(error)}`);
            return undefined;
        }
    }

    function sameSelection(id: number, session: HmpCoreSession<Player>, characterId: number | undefined): boolean {
        const current = core.sessions.get(id);
        return !!current && current.sessionId === session.sessionId
            && current.character?.id === characterId;
    }

    async function open(player: Player, options: CharacterOpenOptions = {}, deletedId?: number): Promise<HmpCharacterUiModel> {
        const id = playerId(player);
        const session = core.sessions.get(id);
        if (!session) throw new Error("Your account session is not ready yet.");
        const active = session.character;
        const characters = await core.characters.list(player);
        const mode = !characters.length && options.autoCreate !== false ? "create" : String(options.mode || "wardrobe");
        const last = Number(await lastPlayed("read", key => core.metadata.getAccount(session.account.id, key)));
        if (last === deletedId) await lastPlayed("clear", key => core.metadata.deleteAccount(session.account.id, key));
        const limit = core.characters.limit();
        const payload: HmpCharacterUiModel = {
            mode,
            title: String(config.title || "Choose Your Wizard"),
            subtitle: String(config.subtitle || "Every story begins with a name."),
            characters: characters.map((character) => ({
                id: character.id,
                slot: character.slot,
                name: character.name,
            })),
            activeCharacterId: active?.id || null,
            lastCharacterId: characters.some(character => character.id === last) ? last : null,
            limit,
            full: characters.length >= limit,
            allowDelete: config.allowDelete !== false,
            canClose: mode !== "join" && mode !== "create" && Boolean(active) && config.allowCloseWithActiveCharacter === true,
        };
        if (!sameSelection(id, session, active?.id)) return payload;
        send(player, "hmp-characters:open", payload);
        await sendLooks(player, payload.characters);
        return payload;
    }

    async function sendLooks(player: Player, characters: HmpCharacterUiModel["characters"]): Promise<void> {
        for (const character of characters) {
            let look: HogwartsMpLook | null = null;
            let transmog = "";
            try {
                look = await storedLook(character.id);
                transmog = String(await core.metadata.getCharacter(character.id, "transmog") || "");
            } catch (error) {
                if (logger && typeof logger.warn === "function") {
                    logger.warn(`Could not load portrait data for character ${character.id}: ${error instanceof Error ? error.message : String(error)}`);
                }
            }
            if (!connected(player)) return;
            if (look && Buffer.byteLength(JSON.stringify(look), "utf8") > MAX_LOOK_BYTES) {
                if (logger && typeof logger.warn === "function") {
                    logger.warn(`Character ${character.id} look exceeds the portrait event limit; using the initials fallback`);
                }
                look = null;
                transmog = "";
            }
            send(player, "hmp-characters:look", { characterId: character.id, look, transmog });
        }
    }

    function close(player: Player): boolean {
        clearPending(player);
        send(player, "hmp-characters:close");
        return true;
    }

    async function tryInitialOpen(player: Player): Promise<boolean> {
        const id = playerId(player);
        if (!config.autoOpenOnJoin || initialOpened.has(id) || !worldReady.has(id) || !loadingDone.has(id) || !connected(player)) return false;
        if (core.characters.active(player)) {
            initialOpened.add(id);
            return false;
        }
        initialOpened.add(id);
        try {
            await open(player, { mode: "join" });
            return true;
        } catch (error) {
            initialOpened.delete(id);
            throw error;
        }
    }

    async function onWorldReady(player: Player): Promise<boolean> {
        worldReady.add(playerId(player));
        return tryInitialOpen(player);
    }

    async function onLoadingFinished(player: Player): Promise<boolean> {
        const id = playerId(player);
        loadingDone.add(id);
        return tryInitialOpen(player);
    }

    async function onSessionReady(session: HmpCoreSession<Player>): Promise<boolean> {
        return tryInitialOpen(session.player);
    }

    async function select(player: Player, characterId: unknown): Promise<HmpCoreCharacter> {
        const id = playerId(player);
        const wanted = Number(characterId);
        const character = (await core.characters.list(player)).find((entry) => entry.id === wanted);
        if (!character) throw new Error("That character is no longer available.");
        await askMaySwitch(player, character);
        const session = core.sessions.get(id);
        const selected = await core.characters.select(player, wanted);
        if (!session || !sameSelection(id, session, selected.id)) return selected;
        // Spawn already owns the next screen. Release the selector before waiting on the badge.
        close(player);
        await lastPlayed("save", key => core.metadata.setAccount(session.account.id, key, selected.id));
        return selected;
    }

    async function beginCreate(player: Player): Promise<boolean> {
        const list = await core.characters.list(player);
        if (list.length >= core.characters.limit()) throw new Error("All character slots are already in use.");
        clearPending(player);
        pendingCreation.set(playerId(player), { confirming: false });
        send(player, "hmp-characters:create");
        return true;
    }

    function cleanPart(value: unknown): string {
        return String(value ?? "")
            .normalize("NFKC")
            .replace(/[^\p{L}\p{M}' -]/gu, "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 32);
    }

    function characterName(player: Player, input: CharacterNameInput): string {
        const first = cleanPart(input?.first);
        const last = cleanPart(input?.last);
        const creatorName = `${first} ${last}`.trim();
        const fallback = cleanPart(player?.nickname) || "New Student";
        return (creatorName || fallback).slice(0, 80);
    }

    async function confirmCreate(player: Player, input: CharacterConfirmInput): Promise<boolean> {
        const id = playerId(player);
        const pending = pendingCreation.get(id);
        if (!pending || pending.confirming) throw new Error("No character creation is pending.");
        pending.confirming = true;
        pending.name = characterName(player, input);
        pending.pronoun = pronounOf(input?.pronoun);
        pending.revision = Math.max(0, Math.trunc(Number(player.appearanceRevision)) || 0);
        pending.timer = setTimeout(() => {
            if (pendingCreation.get(id) !== pending) return;
            pendingCreation.delete(id);
            void restoreLook(player, core.characters.active(id)).then(() => {
                if (core.sessions.get(id)) notifyError(player, new Error("Your look did not finish applying, so the character was not saved."));
            });
        }, Number(config.appearanceTimeoutMs || 6000));
        return true;
    }

    async function onAppearanceChanged(player: Player, look: unknown, revision: unknown): Promise<HmpCoreCharacter | null> {
        const id = playerId(player);
        const pending = pendingCreation.get(id);
        const publishedRevision = Math.max(0, Math.trunc(Number(revision)) || 0);
        if (!pending?.confirming || !pending.name || publishedRevision <= Number(pending.revision || 0)) return null;
        const publishedLook = parseLook(look);
        if (!publishedLook) return null;
        clearPending(player);
        const previous = core.characters.active(id);
        try {
            const session = core.sessions.get(id);
            if (!session) return null;
            const character = await core.characters.create(player, { name: pending.name });
            // The published look holds the pronoun the game had; the creator's pick lands when this look loads.
            await core.metadata.setCharacter(character.id, LOOK_KEY, withPronoun(publishedLook, pending.pronoun));
            let transmog = "";
            try { transmog = String(player.getTransmog?.() || ""); }
            catch (_) { transmog = ""; }
            if (transmog) await core.metadata.setCharacter(character.id, "transmog", transmog);
            await select(player, character.id);
            if (sameSelection(id, session, character.id)) {
                send(player, "hmp-characters:saved", { character: { id: character.id, slot: character.slot, name: character.name } });
            }
            return character;
        } catch (error) {
            await restoreLook(player, previous);
            if (connected(player)) await open(player, { mode: core.characters.active(player) ? "wardrobe" : "join", autoCreate: false });
            throw error;
        }
    }

    async function cancelCreate(player: Player): Promise<HmpCharacterUiModel> {
        clearPending(player);
        return open(player, { mode: core.characters.active(player) ? "wardrobe" : "join", autoCreate: false });
    }

    async function remove(player: Player, characterId: unknown): Promise<HmpCharacterUiModel> {
        if (config.allowDelete === false) throw new Error("Character deletion is disabled.");
        const wanted = Number(characterId);
        const active = core.characters.active(player);
        if (active?.id === wanted) throw new Error("Switch characters before deleting this one.");
        const deleted = await core.characters.delete(player, wanted);
        if (!deleted) throw new Error("That character is no longer available.");
        return open(player, { mode: active ? "wardrobe" : "join" }, wanted);
    }

    async function applyAppearance(payload: CharacterEventPayload, wanted: () => boolean = () => true): Promise<boolean> {
        const player = payload?.session?.player;
        const character = payload?.character;
        if (!player || !character) return false;
        const look = await storedLook(character.id);
        const transmog = await core.metadata.getCharacter(character.id, "transmog");
        if (!wanted()) return false;
        if (look) await applyLook(player, look);
        if (!wanted()) return false;
        if (typeof player.setTransmog === "function") player.setTransmog(transmog ? String(transmog) : "");
        return Boolean(look || transmog);
    }

    // The creator changes the body the player is in. When its character does not take over, the one they are still on
    // gets its own look back, before anything on the screen lets them pick another.
    async function restoreLook(player: Player, character: HmpCoreCharacter | null): Promise<void> {
        if (!character) return;
        const id = playerId(player);
        try {
            const session = core.sessions.get(id);
            const wanted = () => connected(player) && core.characters.active(id)?.id === character.id;
            if (session && wanted()) await applyAppearance({ session, character }, wanted);
        } catch (error) {
            if (logger && typeof logger.warn === "function") logger.warn(`Could not restore the look of character ${character.id}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    function activeCharacter(player: Player): HmpCoreCharacter {
        const session = core.sessions.get(player);
        const character = session?.character || core.characters.active(player);
        if (!session || !character) throw new Error("That player has no active character.");
        return character;
    }

    async function getTransmog(player: Player): Promise<string> {
        const character = activeCharacter(player);
        return String(await core.metadata.getCharacter(character.id, "transmog") || "");
    }

    function listTransmogs(): string[] {
        return TRANSMOG_IDS.filter((characterId) => isTransmogAllowed(characterId));
    }

    async function changeTransmog(player: Player, transmog: string): Promise<boolean> {
        const character = activeCharacter(player);
        if (typeof player.setTransmog !== "function") throw new Error("Native player transmog is unavailable.");
        const previous = String(await core.metadata.getCharacter(character.id, "transmog") || "");
        let livePrevious = previous;
        try { livePrevious = String(player.getTransmog?.() || previous); }
        catch (_) { /* the persisted value is the safest rollback */ }
        player.setTransmog(transmog);
        try {
            if (transmog) await core.metadata.setCharacter(character.id, "transmog", transmog);
            else await core.metadata.deleteCharacter(character.id, "transmog");
        } catch (error) {
            try { player.setTransmog(livePrevious); }
            catch (_) { /* preserve the original persistence error */ }
            throw error;
        }
        return previous !== transmog;
    }

    async function setTransmog(player: Player, rawTransmog: string): Promise<boolean> {
        const transmog = String(rawTransmog || "").trim();
        if (!transmog) throw new TypeError("transmog character id is required");
        if (!isTransmogAllowed(transmog)) throw new TypeError(`Unknown or disallowed transmog character '${transmog}'`);
        return changeTransmog(player, transmog);
    }

    async function clearTransmog(player: Player): Promise<boolean> {
        return changeTransmog(player, "");
    }

    function disconnect(player: Player): void {
        const id = playerId(player);
        worldReady.delete(id);
        loadingDone.delete(id);
        initialOpened.delete(id);
        clearPending(player);
    }

    return Object.freeze({
        open,
        close,
        select,
        beginCreate,
        confirmCreate,
        onAppearanceChanged,
        cancelCreate,
        remove,
        applyAppearance,
        getTransmog,
        listTransmogs,
        setTransmog,
        clearTransmog,
        onWorldReady,
        onLoadingFinished,
        onSessionReady,
        disconnect,
        notifyError,
        pending: (player: Player) => pendingCreation.has(playerId(player)),
    });
}

export = { createCharacterFlow };
// TypeScript source.
