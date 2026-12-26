import type { HmpCore, HmpCoreCharacter, HmpCoreGroup } from "../../hmp-core/types";
import type { HmpDefinedSpell, HmpSpellLesson, HmpSpellLoadoutAssignments, HmpSpellPlayer, HmpSpellRule, HmpSpellsServer } from "../types";

export interface SpellConfig {
    command: string;
    enableCommands: boolean;
    adminGroups: Array<{ key: string; minimumGrade?: number }>;
    rules: HmpSpellRule[];
    definitions: HmpDefinedSpell[];
    lessons: HmpSpellLesson[];
    maxCastReportsPerSecond: number;
    /** Plays the game's own failed cast on the caster when the server refuses a reported cast. */
    fizzleRefusedCasts: boolean;
    castingLock: {
        enabled: boolean;
        /** The built-in locks below hold aim mode off too. */
        aim: boolean;
        /** Lock while the player's game reports the near-death kneel. */
        whileDowned: boolean;
        /** Hold owners (player.hold) whose hold also locks casting, such as "hmp-admin". */
        whileHeldBy: string[];
        /** A lock that begins also puts out the player's lit Lumos with the game's Nox (ArcaneMP 1.18 or newer). */
        putOutLumos: boolean;
    };
    castTargets: {
        /** Refuse a defined spell's cast whose reported target the server can't reach. Off by default. */
        enabled: boolean;
        maxDistance: number;
        rangeSlack: number;
    };
    speech: {
        /** Clients listen for the incantations of the spells their policy unlocks. */
        enabled: boolean;
        /** A checked incantation casts the spell from the caster's active set. */
        cast: boolean;
        maxPerSecond: number;
    };
}

// The server half of the host's Spells global; a host without Spells.define has none of it.
export type HostSpellDefinitions = Pick<typeof Spells, "define" | "remove" | "get" | "list">;

export interface SpellDependencies<P extends HmpSpellPlayer> {
    core: HmpCore<P>;
    config: SpellConfig;
    definitions?: HostSpellDefinitions | null;
    players(): P[];
    emit?(eventName: string, ...args: unknown[]): unknown;
    warn?(message: string): void;
    /** The player kneels near death; no Nox is cast for a lock then. */
    downed?(player: P): boolean;
    /** Saves the loadouts of a player's client that still wait for their turn. */
    flushClientLoadouts?(playerId: number): void;
    /** True when the host is known to take the ArcaneMP 1.18 definition fields; a refusal then is never retried without them. */
    newerDefinitionFields?(): boolean;
    now?: () => number;
}

export interface SpellService<P extends HmpSpellPlayer> extends HmpSpellsServer<P> {
    // Client-originated slots are already applied locally; persist without replaying policy. For the character they were
    // sent for: the player may have left it by the time they are saved. `revision` is the client's number for them; every
    // policy names the last one handled when it was read, so the client keeps the slots it filled since.
    acceptClientAssignments(player: P, character: HmpCoreCharacter, assignments: HmpSpellLoadoutAssignments, context?: Parameters<HmpSpellsServer<P>["loadouts"]["setAssignments"]>[2], revision?: number): Promise<boolean>;
    // The client's word that an offered lesson ended; only the pending offer's token counts.
    acceptLessonResult(player: P, result: { token?: unknown; status?: unknown; reason?: unknown }): Promise<boolean>;
    forgetPlayer(player: P): void;
    // The policy a cast or stop report is checked against: the one last resolved in the player's session for their
    // character, while it is fresh.
    currentPolicy: HmpSpellsServer<P>["policy"]["resolve"];
    // Another resource changed a character's grants or loadout slots through hmp-core: its next report reads them.
    forgetPolicies(characterId: number): void;
    // A client (re)started hmp-spells and holds nothing; re-send any casting lock the server keeps.
    syncCasting(player: P): void;
    // Whether a reported cast falls in a cooldown the server set, by the spell's path or id or its name.
    coolingDown(player: P, spell: string, name: string): boolean;
    // Reads the character's stored cooldowns once, so the server refuses by them.
    loadCooldowns(player: P): Promise<void>;
    // The game forgets a cooldown on a rejoin; send the player's character's running ones again.
    syncCooldowns(player: P): Promise<number>;
    // The server sent this player Nox a moment ago, so a reported Lumos or Nox cast is that Nox.
    noxPending(player: P): boolean;
    // A character was unloaded: end its cooldowns on the client, which the next character would otherwise inherit.
    releaseCooldowns(player: P, characterId: number): number;
    stop(): void;
}

export type EffectiveGroups = ReadonlyArray<Pick<HmpCoreGroup, "key" | "grade">>;

// What the cast target check reads of the server's world.
export interface TargetPosition { x: number; y: number; z: number }

/** What the target check reads of a player: the server's own position, world and map. */
export interface TargetPlayer {
    id: number;
    connected?: boolean;
    position: TargetPosition;
    virtualWorld?: number;
    location?(): { areaId: string } | null;
    isVisibleFor?(viewer: never): boolean;
}

export interface TargetEntity {
    position: TargetPosition;
    virtualWorld?: number;
}

export interface TargetLookup {
    player(id: number): TargetPlayer | null;
    /** An entity of that kind by network id; undefined when this host can't list that kind, so it goes unchecked. */
    entity(kind: "npc" | "worldObject" | "beast" | "character", id: number): TargetEntity | null | undefined;
}

export interface TargetLimits {
    /** Farthest a target may be from the caster, in cm. */
    maxDistance: number;
    /** A defined spell's own range stat, in cm, or null for the base spell's. */
    range: number | null;
    /** Added to `range` for movement between the cast and its report. */
    rangeSlack: number;
}
