import type { HmpMySQLMigration, HmpMySQLTransaction } from "../../hmp-mysql/types";
import type { HmpManagedTalent, HmpProgressionProfile, HmpProgressionRewardTransaction } from "../types";
import type { Database, GameSaveRow, ProgressionRepository, RewardDraft, TalentMutation } from "./internal";
import levelsModule = require("../shared/levels");

const { levelFor, talentPointsBetween } = levelsModule;

interface ProfileRow {
    character_id: number | string; experience_points: number | string; native_level: number | string;
    talent_points: number | string; revision: number | string; applied_revision: number | string;
    created_at: string | Date; updated_at: string | Date;
}
interface RewardRow {
    id: number | string; reference_id: string; character_id: number | string; operation: "add" | "set";
    amount: number | string; balance_before: number | string | null; balance_after: number | string | null;
    actor_character_id: number | string | null; source_resource: string; reason_text: string;
    metadata_json: string | null; status: "pending" | "completed" | "failed"; error_text: string;
    created_at: string | Date; completed_at: string | Date | null;
}
interface TalentRow {
    character_id: number | string; talent_id: string; talent_level: number | string; status: "owned" | "revoked";
    acquisition: "grant" | "purchase"; actor_character_id: number | string | null; source_resource: string;
    reason_text: string; created_at: string | Date; updated_at: string | Date;
}

function integer(value: number | string, label: string): number {
    const result = Number(value);
    if (!Number.isSafeInteger(result)) throw new Error(`${label} exceeds the JavaScript safe integer range`);
    return result;
}
function parseMetadata(raw: string | null): Record<string, unknown> {
    if (!raw) return {};
    try { const value: unknown = JSON.parse(raw); return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
    catch { return {}; }
}
function mapProfile(row: ProfileRow): HmpProgressionProfile {
    return {
        characterId: integer(row.character_id, "progression character id"),
        experiencePoints: integer(row.experience_points, "experience points"),
        level: levelFor(integer(row.experience_points, "experience points")),
        talentPoints: integer(row.talent_points, "talent points"),
        revision: integer(row.revision, "progression revision"),
        appliedRevision: integer(row.applied_revision, "applied progression revision"),
        createdAt: row.created_at, updatedAt: row.updated_at,
    };
}
function mapReward(row: RewardRow): HmpProgressionRewardTransaction {
    return {
        id: integer(row.id, "progression reward id"), reference: row.reference_id,
        characterId: integer(row.character_id, "progression reward character id"), operation: row.operation,
        amount: integer(row.amount, "progression reward amount"),
        balanceBefore: row.balance_before === null ? null : integer(row.balance_before, "progression balance before"),
        balanceAfter: row.balance_after === null ? null : integer(row.balance_after, "progression balance after"),
        actorCharacterId: row.actor_character_id === null ? null : integer(row.actor_character_id, "progression actor id"),
        resource: row.source_resource, reason: row.reason_text || "", metadata: parseMetadata(row.metadata_json),
        status: row.status, error: row.error_text || "", createdAt: row.created_at, completedAt: row.completed_at,
    };
}
function mapTalent(row: TalentRow): HmpManagedTalent {
    return {
        characterId: integer(row.character_id, "talent character id"), talentId: row.talent_id,
        level: integer(row.talent_level, "talent level"), status: row.status, acquisition: row.acquisition,
        actorCharacterId: row.actor_character_id === null ? null : integer(row.actor_character_id, "talent actor id"),
        resource: row.source_resource, reason: row.reason_text || "", createdAt: row.created_at, updatedAt: row.updated_at,
    };
}

function createRepository(database: Database): ProgressionRepository {
    if (!database || typeof database.transaction !== "function") throw new TypeError("database API is required");

    async function profile(characterId: number, tx: HmpMySQLTransaction = database, lock = false): Promise<HmpProgressionProfile> {
        const select = "SELECT * FROM hmp_progression_profiles WHERE character_id = ?";
        // INSERT IGNORE takes a shared lock even when the profile exists. A read after
        // committing XP must not wait for the next writer just to initialize that row.
        if (!lock) {
            const existing = await tx.single<ProfileRow>(select, [characterId]);
            if (existing) return mapProfile(existing);
        }
        // Writers take the exclusive lock from the start to avoid a lock upgrade.
        await tx.update(lock
            ? "INSERT INTO hmp_progression_profiles (character_id) VALUES (?) ON DUPLICATE KEY UPDATE character_id = character_id"
            : "INSERT IGNORE INTO hmp_progression_profiles (character_id) VALUES (?)", [characterId]);
        const row = await tx.single<ProfileRow>(lock ? `${select} FOR UPDATE` : select, [characterId]);
        if (!row) throw new Error(`progression profile for character ${characterId} could not be initialized`);
        return mapProfile(row);
    }
    async function reward(reference: string, tx: HmpMySQLTransaction = database, lock = false): Promise<HmpProgressionRewardTransaction | null> {
        const row = await tx.single<RewardRow>(`SELECT * FROM hmp_progression_rewards WHERE reference_id = ?${lock ? " FOR UPDATE" : ""}`, [reference]);
        return row ? mapReward(row) : null;
    }
    async function beginReward(draft: RewardDraft): Promise<{ created: boolean; transaction: HmpProgressionRewardTransaction }> {
        const created = (await database.update(
            `INSERT IGNORE INTO hmp_progression_rewards
                (reference_id, character_id, operation, amount, actor_character_id, source_resource, reason_text, metadata_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [draft.reference, draft.characterId, draft.operation, draft.amount, draft.actorCharacterId, draft.resource, draft.reason, JSON.stringify(draft.metadata)],
        )) > 0;
        const transaction = await reward(draft.reference);
        if (!transaction) throw new Error(`progression reward '${draft.reference}' was not found`);
        return { created, transaction };
    }
    async function applyReward(referenceId: string, maximumExperience: number): Promise<{ applied: boolean; transaction: HmpProgressionRewardTransaction }> {
        return database.transaction(async (tx) => {
            const transaction = await reward(referenceId, tx, true);
            if (!transaction) throw new Error(`progression reward '${referenceId}' was not found`);
            if (transaction.status === "completed") return { applied: false, transaction };
            if (transaction.status === "failed") throw new Error(`progression reward '${referenceId}' failed: ${transaction.error}`);
            const current = await profile(transaction.characterId, tx, true);
            const next = transaction.operation === "set" ? transaction.amount : current.experiencePoints + transaction.amount;
            if (!Number.isSafeInteger(next) || next < 0 || next > maximumExperience) {
                // Only a definitive refusal consumes the reference. Record it while both rows are locked.
                const error = `experience balance must remain between 0 and ${maximumExperience}`;
                await tx.update("UPDATE hmp_progression_rewards SET status = 'failed', error_text = ?, completed_at = CURRENT_TIMESTAMP WHERE reference_id = ? AND status = 'pending'", [error, referenceId]);
                return { applied: false, transaction: (await reward(referenceId, tx, true))! };
            }
            await tx.update("UPDATE hmp_progression_profiles SET experience_points = ?, revision = revision + 1 WHERE character_id = ?", [next, transaction.characterId]);
            await tx.update("UPDATE hmp_progression_rewards SET status = 'completed', balance_before = ?, balance_after = ?, completed_at = CURRENT_TIMESTAMP WHERE reference_id = ?", [current.experiencePoints, next, referenceId]);
            return { applied: true, transaction: (await reward(referenceId, tx, true))! };
        });
    }
    async function rewardHistory(characterId: number, limit: number, ageSeconds?: number): Promise<HmpProgressionRewardTransaction[]> {
        const page = `SELECT * FROM hmp_progression_rewards WHERE character_id = ? ORDER BY id DESC LIMIT ${limit}`;
        if (ageSeconds === undefined) return (await database.query<RewardRow[]>(page, [characterId])).map(mapReward);
        // Bound the read first, then compare the TIMESTAMP on the database clock.
        return (await database.query<RewardRow[]>(
            `SELECT * FROM (${page}) AS recent WHERE UNIX_TIMESTAMP(created_at) + ? > UNIX_TIMESTAMP() ORDER BY id DESC`,
            [characterId, ageSeconds],
        )).map(mapReward);
    }
    async function pendingRewards(limit: number): Promise<HmpProgressionRewardTransaction[]> {
        return (await database.query<RewardRow[]>(`SELECT * FROM hmp_progression_rewards WHERE status = 'pending' ORDER BY id LIMIT ${limit}`)).map(mapReward);
    }
    async function acknowledge(characterId: number, revision: number): Promise<HmpProgressionProfile> {
        await database.update(
            "UPDATE hmp_progression_profiles SET applied_revision = ? WHERE character_id = ? AND revision = ? AND applied_revision <= ?",
            [revision, characterId, revision, revision],
        );
        return profile(characterId);
    }
    // native_level holds the highest level whose talent points are already in talent_points.
    async function payLevels(characterId: number, maximumTalentPoints: number): Promise<void> {
        const unpaid = (row: ProfileRow | null): row is ProfileRow => !!row && levelFor(integer(row.experience_points, "experience points")) > integer(row.native_level, "paid level");
        const select = "SELECT * FROM hmp_progression_profiles WHERE character_id = ?";
        if (!unpaid(await database.single<ProfileRow>(select, [characterId]))) return;
        await database.transaction(async (tx) => {
            const row = await tx.single<ProfileRow>(`${select} FOR UPDATE`, [characterId]);
            if (!unpaid(row)) return;
            const level = levelFor(integer(row.experience_points, "experience points"));
            const points = Math.min(maximumTalentPoints, integer(row.talent_points, "talent points") + talentPointsBetween(integer(row.native_level, "paid level"), level));
            await tx.update("UPDATE hmp_progression_profiles SET talent_points = ?, native_level = ?, revision = revision + 1 WHERE character_id = ?", [points, level, characterId]);
        });
    }
    async function talents(characterId: number, includeRevoked: boolean): Promise<HmpManagedTalent[]> {
        const rows = await database.query<TalentRow[]>(`SELECT * FROM hmp_progression_talents WHERE character_id = ?${includeRevoked ? "" : " AND status = 'owned'"} ORDER BY talent_id`, [characterId]);
        return rows.map(mapTalent);
    }
    async function talent(characterId: number, talentId: string, tx: HmpMySQLTransaction = database, lock = false): Promise<HmpManagedTalent | null> {
        const row = await tx.single<TalentRow>(`SELECT * FROM hmp_progression_talents WHERE character_id = ? AND talent_id = ?${lock ? " FOR UPDATE" : ""}`, [characterId, talentId]);
        return row ? mapTalent(row) : null;
    }
    async function writeTalent(tx: HmpMySQLTransaction, mutation: TalentMutation): Promise<void> {
        await tx.update(
            `INSERT INTO hmp_progression_talents
                (character_id, talent_id, talent_level, status, acquisition, actor_character_id, source_resource, reason_text)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE talent_level = VALUES(talent_level), status = VALUES(status), acquisition = VALUES(acquisition), actor_character_id = VALUES(actor_character_id), source_resource = VALUES(source_resource), reason_text = VALUES(reason_text)`,
            [mutation.characterId, mutation.talentId, mutation.level, mutation.status, mutation.acquisition, mutation.actorCharacterId, mutation.resource, mutation.reason],
        );
    }
    async function mutateTalent(mutation: TalentMutation): Promise<HmpManagedTalent> {
        return database.transaction(async (tx) => {
            await profile(mutation.characterId, tx, true);
            await writeTalent(tx, mutation);
            await tx.update("UPDATE hmp_progression_profiles SET revision = revision + 1 WHERE character_id = ?", [mutation.characterId]);
            return (await talent(mutation.characterId, mutation.talentId, tx, true))!;
        });
    }
    async function purchaseTalent(mutation: TalentMutation, levelRequirement?: number): Promise<HmpManagedTalent> {
        return database.transaction(async (tx) => {
            const existing = await talent(mutation.characterId, mutation.talentId, tx, true);
            if (existing?.status === "owned") return existing;
            const current = await profile(mutation.characterId, tx, true);
            if (levelRequirement !== undefined && current.level < levelRequirement) {
                throw new Error(`Talent '${mutation.talentId}' requires level ${levelRequirement} (character is level ${current.level})`);
            }
            if (current.talentPoints < 1) throw new Error("No Foundations talent points are available");
            await writeTalent(tx, { ...mutation, status: "owned", acquisition: "purchase" });
            await tx.update("UPDATE hmp_progression_profiles SET talent_points = talent_points - 1, revision = revision + 1 WHERE character_id = ?", [mutation.characterId]);
            return (await talent(mutation.characterId, mutation.talentId, tx, true))!;
        });
    }
    async function resetTalents(characterId: number, mutation: Omit<TalentMutation, "characterId" | "talentId" | "level" | "status" | "acquisition">): Promise<number> {
        return database.transaction(async (tx) => {
            await profile(characterId, tx, true);
            const changed = await tx.update(
                "UPDATE hmp_progression_talents SET status = 'revoked', actor_character_id = ?, source_resource = ?, reason_text = ? WHERE character_id = ? AND status = 'owned'",
                [mutation.actorCharacterId, mutation.resource, mutation.reason, characterId],
            );
            if (changed > 0) await tx.update("UPDATE hmp_progression_profiles SET revision = revision + 1 WHERE character_id = ?", [characterId]);
            return changed;
        });
    }
    async function setTalentPoints(characterId: number, points: number): Promise<HmpProgressionProfile> {
        return database.transaction(async (tx) => {
            const current = await profile(characterId, tx, true);
            if (current.talentPoints !== points) await tx.update("UPDATE hmp_progression_profiles SET talent_points = ?, revision = revision + 1 WHERE character_id = ?", [points, characterId]);
            return profile(characterId, tx, true);
        });
    }

    async function flooFlames(characterId: number): Promise<string[]> {
        const rows = await database.query<Array<{ destination_id: string }>>("SELECT destination_id FROM hmp_progression_floo_flames WHERE character_id = ? ORDER BY destination_id", [characterId]);
        return rows.map((row) => row.destination_id);
    }
    async function lightFlooFlames(characterId: number, ids: string[], limit?: number): Promise<number> {
        if (!ids.length) return 0;
        const light = (tx: HmpMySQLTransaction) => tx.update(
            `INSERT IGNORE INTO hmp_progression_floo_flames (character_id, destination_id) VALUES ${ids.map(() => "(?, ?)").join(", ")}`,
            ids.flatMap((id) => [characterId, id]),
        );
        if (limit === undefined) return light(database);
        return database.transaction(async (tx) => {
            // The profile lock serialises a character's writes, so the cap holds.
            await profile(characterId, tx, true);
            const held = await tx.single<{ total: number | string }>("SELECT COUNT(*) AS total FROM hmp_progression_floo_flames WHERE character_id = ?", [characterId]);
            return integer(held?.total ?? 0, "Floo flame count") + ids.length > limit ? 0 : light(tx);
        });
    }
    async function dimFlooFlames(characterId: number, ids: string[]): Promise<number> {
        if (!ids.length) return 0;
        return database.update(`DELETE FROM hmp_progression_floo_flames WHERE character_id = ? AND destination_id IN (${ids.map(() => "?").join(", ")})`, [characterId, ...ids]);
    }

    async function fieldGuide(characterId: number): Promise<string | null> {
        const row = await database.single<{ snapshot_json: string }>("SELECT snapshot_json FROM hmp_progression_field_guides WHERE character_id = ?", [characterId]);
        return row ? row.snapshot_json : null;
    }
    async function saveFieldGuide(characterId: number, snapshotJson: string): Promise<void> {
        await database.update(
            "INSERT INTO hmp_progression_field_guides (character_id, snapshot_json) VALUES (?, ?) ON DUPLICATE KEY UPDATE snapshot_json = VALUES(snapshot_json)",
            [characterId, snapshotJson],
        );
    }

    async function saveRows(characterId: number, limit: number): Promise<GameSaveRow[]> {
        const rows = await database.query<Array<{ owner_name: string; row_name: string; row_value: string }>>(
            `SELECT owner_name, row_name, row_value FROM hmp_progression_save_rows WHERE character_id = ? ORDER BY owner_name, row_name LIMIT ${limit}`,
            [characterId],
        );
        return rows.map((row) => ({ owner: row.owner_name, name: row.row_name, value: row.row_value }));
    }
    async function writeSaveRow(characterId: number, row: GameSaveRow, limit: number): Promise<boolean> {
        return database.transaction(async (tx) => {
            // The profile lock serialises a character's writes, so the cap holds.
            await profile(characterId, tx, true);
            const existing = await tx.single<{ row_value: string }>(
                "SELECT row_value FROM hmp_progression_save_rows WHERE character_id = ? AND owner_name = ? AND row_name = ?",
                [characterId, row.owner, row.name],
            );
            if (existing) {
                if (existing.row_value !== row.value) {
                    await tx.update("UPDATE hmp_progression_save_rows SET row_value = ? WHERE character_id = ? AND owner_name = ? AND row_name = ?", [row.value, characterId, row.owner, row.name]);
                }
                return true;
            }
            const count = await tx.single<{ total: number | string }>("SELECT COUNT(*) AS total FROM hmp_progression_save_rows WHERE character_id = ?", [characterId]);
            if (Number(count?.total || 0) >= limit) return false;
            await tx.update("INSERT INTO hmp_progression_save_rows (character_id, owner_name, row_name, row_value) VALUES (?, ?, ?, ?)", [characterId, row.owner, row.name, row.value]);
            return true;
        });
    }
    async function beacons(characterId: number, limit: number): Promise<string[]> {
        const rows = await database.query<Array<{ beacon_name: string }>>(
            `SELECT beacon_name FROM hmp_progression_beacons WHERE character_id = ? ORDER BY beacon_name LIMIT ${limit}`,
            [characterId],
        );
        return rows.map((row) => row.beacon_name);
    }
    async function completeBeacon(characterId: number, name: string, limit: number): Promise<boolean> {
        return database.transaction(async (tx) => {
            await profile(characterId, tx, true);
            if (await tx.single("SELECT beacon_name FROM hmp_progression_beacons WHERE character_id = ? AND beacon_name = ?", [characterId, name])) return true;
            const count = await tx.single<{ total: number | string }>("SELECT COUNT(*) AS total FROM hmp_progression_beacons WHERE character_id = ?", [characterId]);
            if (Number(count?.total || 0) >= limit) return false;
            await tx.update("INSERT INTO hmp_progression_beacons (character_id, beacon_name) VALUES (?, ?)", [characterId, name]);
            return true;
        });
    }

    return Object.freeze({
        migrate: (migrations: HmpMySQLMigration[]) => database.migrate("hmp-progression", migrations),
        profile, reward, beginReward, applyReward, rewardHistory, pendingRewards, acknowledge, payLevels,
        talents, talent, mutateTalent, purchaseTalent, resetTalents, setTalentPoints,
        flooFlames, lightFlooFlames, dimFlooFlames, fieldGuide, saveFieldGuide,
        saveRows, writeSaveRow, beacons, completeBeacon,
    });
}

export = { createRepository, mapProfile, mapReward, mapTalent };
