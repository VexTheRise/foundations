import type { GameSave, GameSaveDependencies, Player } from "./internal";

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);
/** Reports a connection may send at once, and how many more each second after that. */
const BURST = 256;
const PER_SECOND = 8;
const PRINTABLE = /^[\x20-\x7e]+$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

/** A row owner, row name or beacon name: printable ASCII, no edge spaces, as the game's names are. */
function name(value: unknown, maximum: number): string | null {
    return typeof value === "string" && value.length <= maximum && PRINTABLE.test(value) && value.trim() === value ? value : null;
}
function rowValue(value: unknown): string | null {
    return typeof value === "string" && value.length <= 255 && !CONTROL.test(value) ? value : null;
}
const rowKey = (owner: string, row: string): string => `${owner}\n${row}`;

/** A row or beacon in a player's game this connection: the character it belongs to (null: none selected), and whether this resource holds it there. */
interface Entry { characterId: number | null; value: string; held: boolean }

interface Connection {
    rows: Map<string, Entry>;
    beacons: Map<string, Entry>;
    tokens: number;
    refilledAt: number;
    limited: boolean;
    /** The character whose kept rows and beacons are being read and given back; its game's reports wait for none of it and are dropped. */
    restoring: number | null;
}

function createGameSave(dependencies: GameSaveDependencies): GameSave {
    const { repository, core, logger, enabled, limit, ready } = dependencies;
    const now = dependencies.now || Date.now;
    // The game keeps every row and beacon for the whole connection, so they are tracked per connection, not per character.
    const connections = new Map<number, Connection>();
    const full = new Set<string>();
    let writing: Promise<void> = Promise.resolve();
    let warned = false;

    function connectionFor(player: Player): Connection {
        const id = Number(player.id);
        let connection = connections.get(id);
        if (!connection) connections.set(id, connection = { rows: new Map(), beacons: new Map(), tokens: BURST, refilledAt: now(), limited: false, restoring: null });
        return connection;
    }

    /** Client reports are rate-limited per connection; what is over the limit is not kept. */
    function take(player: Player, connection: Connection): boolean {
        const time = now();
        connection.tokens = Math.min(BURST, connection.tokens + Math.max(0, time - connection.refilledAt) * PER_SECOND / 1000);
        connection.refilledAt = time;
        if (connection.tokens >= 1) {
            connection.tokens -= 1;
            return true;
        }
        if (!connection.limited) {
            connection.limited = true;
            logger.warn(`#${player.id} reports game save data faster than ${PER_SECOND} a second; the rest is not kept`);
        }
        return false;
    }

    function write(characterId: number, kind: "rows" | "beacons", task: () => Promise<boolean>): void {
        writing = writing.then(async () => {
            await ready();
            if (await task()) return;
            if (full.has(`${kind}:${characterId}`)) return;
            full.add(`${kind}:${characterId}`);
            logger.warn(`Character ${characterId} keeps ${limit} game save ${kind === "rows" ? "rows" : "beacons"}, the gameSaveLimit; new ones are not kept`);
        }).catch((error) => { logger.warn(`Could not keep character ${characterId}'s game save ${kind}: ${messageOf(error)}`); });
    }

    /**
     * Whether a report belongs to the selected character: never one another character had in this connection's game, and
     * one no character had only once the selected character's game changes its value.
     */
    function claim(player: Player, entries: Map<string, Entry>, key: string, value: string): number | null {
        const character = core.characters.active(player);
        // Until its kept rows are given back, the game still reads unsolved puzzles and may report stale values.
        if (character && connectionFor(player).restoring === character.id) return null;
        const known = entries.get(key);
        const unowned = known?.characterId === null && known.value !== value;
        if (known && (!character || (known.characterId !== character.id && !unowned) || known.value === value)) return null;
        // What one connection's game reports is bounded too, whoever it is for.
        if (!known && entries.size >= limit * 2) return null;
        if (!take(player, connectionFor(player))) return null;
        entries.set(key, { characterId: character?.id ?? null, value, held: known?.held ?? false });
        return character ? character.id : null;
    }

    function saveDataWritten(player: Player, rawOwner: unknown, rawName: unknown, rawValue: unknown): void {
        if (!enabled) return;
        const owner = name(rawOwner, 64);
        const row = name(rawName, 128);
        const value = rowValue(rawValue);
        if (owner === null || row === null || value === null) return;
        const characterId = claim(player, connectionFor(player).rows, rowKey(owner, row), value);
        if (characterId !== null) write(characterId, "rows", () => repository.writeSaveRow(characterId, { owner, name: row, value }, limit));
    }

    function beaconCompleted(player: Player, rawName: unknown): void {
        if (!enabled) return;
        const beacon = name(rawName, 128);
        if (beacon === null) return;
        const characterId = claim(player, connectionFor(player).beacons, beacon, "");
        if (characterId !== null) write(characterId, "beacons", () => repository.completeBeacon(characterId, beacon, limit));
    }

    function supported(player: Player): { rows: boolean; beacons: boolean } {
        const result = { rows: typeof player.setSaveData === "function", beacons: typeof player.setBeaconComplete === "function" };
        if (!result.rows && !result.beacons && !warned) {
            warned = true;
            logger.warn("gameSave needs ArcaneMP 1.18 or newer for player.setSaveData and player.setBeaconComplete; this host keeps no game save data");
        }
        return result;
    }

    async function characterLoaded(player: Player): Promise<void> {
        if (!enabled) return;
        const id = player.id;
        const support = supported(player);
        if (!support.rows && !support.beacons) return;
        const character = core.characters.active(player);
        if (!character) return;
        const tracked = connectionFor(player);
        tracked.restoring = character.id;
        try {
            await ready();
            const [rows, beacons] = await Promise.all([
                support.rows ? repository.saveRows(character.id, limit) : Promise.resolve([]),
                support.beacons ? repository.beacons(character.id, limit) : Promise.resolve([]),
            ]);
            if (core.characters.active(player)?.id !== character.id) return;
            const connection = connectionFor(player);
            let failed = 0;
            const apply = (call: () => void): void => {
                try { call(); }
                catch (_) { failed++; }
            };
            const keepRows = new Set(rows.map((row) => rowKey(row.owner, row.name)));
            const keepBeacons = new Set(beacons);
            // An earlier character's rows and beacons stop being held; what that character's game wrote itself stays until reconnect.
            for (const [key, entry] of connection.rows) {
                if (!entry.held || entry.characterId === character.id || keepRows.has(key)) continue;
                const [owner, row] = key.split("\n");
                apply(() => player.setSaveData!(owner, row, null));
                entry.held = false;
            }
            for (const [beacon, entry] of connection.beacons) {
                if (!entry.held || entry.characterId === character.id || keepBeacons.has(beacon)) continue;
                apply(() => player.setBeaconComplete!(beacon, false));
                entry.held = false;
            }
            for (const row of rows) {
                apply(() => player.setSaveData!(row.owner, row.name, row.value));
                connection.rows.set(rowKey(row.owner, row.name), { characterId: character.id, value: row.value, held: true });
            }
            for (const beacon of beacons) {
                apply(() => player.setBeaconComplete!(beacon, true));
                connection.beacons.set(beacon, { characterId: character.id, value: "", held: true });
            }
            if (failed) logger.warn(`Could not give back ${failed} of #${player.id}'s game save rows and beacons`);
        } catch (error) {
            logger.warn(`Could not restore #${id}'s game save data: ${messageOf(error)}`);
        } finally {
            if (tracked.restoring === character.id) tracked.restoring = null;
        }
    }

    function disconnect(player: Player): void {
        connections.delete(Number(player.id));
    }

    return { characterLoaded, saveDataWritten, beaconCompleted, disconnect, idle: () => writing };
}

export = { createGameSave };
