import type { HmpCoreCharacter, HmpCoreGroup } from "../hmp-core/types";

export interface HmpSpellPlayer {
    id: number;
    nickname: string;
    connected?: boolean;
    emit(eventName: string, payload?: unknown): void;
    sendChat?(message: string): void;
    /** The host's spell cooldown on the player's own client; ArcaneMP 1.18 or newer. */
    setSpellCooldown?(spell: string, seconds: number): void;
}

export interface HmpSpellDefinition {
    name: string;
    lockId: string;
}

export interface HmpSpellGroupRequirement {
    key: string;
    minimumGrade?: number;
}

export interface HmpSpellMatch {
    groups: ReadonlyArray<HmpSpellGroupRequirement>;
    groupMode?: "any" | "all";
}

export interface HmpSpellRule {
    id: string;
    resource: string;
    priority: number;
    action: "allow" | "deny";
    spells?: "*" | ReadonlyArray<string>;
    /** Allow rules may grant this many bonus diamonds. Omit to leave the count unspecified by this rule. */
    bonusLoadouts?: number;
    match?: HmpSpellMatch;
}

export interface HmpResolvedSpellPolicy {
    unlockSpells: string[];
    /** Active characters resolve to 0-3 bonus diamonds, defaulting to 0. null leaves native perks unmanaged. */
    bonusLoadouts: number | null;
    /** Every catalog spell the rules do not allow. An unlock sticks, so a revoke has to name the lock
     * for the client to take it back; dropping it from unlockSpells changes nothing. */
    lockSpells: string[];
}

export interface HmpSpellEntitlements {
    spells: string[];
    /** null means no character override; applicable rules or the one-loadout default determine the count. */
    bonusLoadouts: number | null;
}

export type HmpSpellLoadoutSlots = [string | null, string | null, string | null, string | null];
export type HmpSpellLoadoutAssignments = [HmpSpellLoadoutSlots, HmpSpellLoadoutSlots, HmpSpellLoadoutSlots, HmpSpellLoadoutSlots];

export interface HmpProvidedSpell {
    /** Stable provider-local identifier used in saved slots as provider:id. */
    id: string;
    label: string;
    /** native uses registered gameplay names (including modded spells); record is explicit API casting only. */
    kind: "record" | "native";
    /** Required for record spells: plugin-rooted Package.Object SpellToolRecord path. */
    recordPath?: string;
    /** Required for native compatibility spells: the native gameplay spell name. */
    nativeName?: string;
    /** Optional provider-owned icon URL/path for custom HUDs. */
    icon?: string;
}

export interface HmpSpellProviderDefinition {
    /** Globally unique stable id; "native" and "record" are reserved compatibility providers. */
    id: string;
    /** Resource owning this registration; it is removed automatically when that resource stops. */
    resource: string;
    label?: string;
    spells: ReadonlyArray<HmpProvidedSpell>;
}

export interface HmpSpellProviderInfo extends HmpSpellProviderDefinition {
    label: string;
    spells: HmpProvidedSpell[];
}

export interface HmpResolvedProvidedSpell extends HmpProvidedSpell {
    provider: string;
    ref: string;
}

/** Numbers replacing the base spell's; a missing key keeps the base's, and the host clamps each to its game-data range. */
export interface HmpDefinedSpellStats {
    damage?: number;
    objectDamage?: number;
    cooldown?: number;
    range?: number;
    projectileSpeed?: number;
    projectileGravity?: number;
    duration?: number;
    playerDuration?: number;
    chargeTime?: number;
    impulse?: number;
    /** How fast its cooldown drains out of a fight (the game's NonCombatCooldownMultiplier); 1 drains as in one. ArcaneMP 1.18 or newer. */
    outOfCombatCooldownRate?: number;
}

/**
 * Parts taken from other player spells, each named as in its DA_<spell>SpellRecord; a missing key keeps the base's.
 * From ArcaneMP 1.18, `"none"` (projectile, onHit, muzzle) leaves that part out, and an asset path ("/Game/Dir/Asset",
 * at most 160 characters) plays an effect in its place, or for `cast` an Able ability.
 */
export interface HmpDefinedSpellParts {
    projectile?: string;
    onHit?: string;
    cast?: string;
    muzzle?: string;
}

/** A server-defined spell (host `Spells.define`): its own name, lock, slot and numbers, running a player spell's class. */
export interface HmpDefinedSpell {
    /** 3-32 characters, a letter then letters, digits or _. It is granted, slotted and cast by this id and locks as Spell_<id>. */
    id: string;
    /** Resource owning this definition; it is removed when that resource stops. */
    resource: string;
    /** The player spell whose class it runs, as in its DA_<base>SpellRecord, e.g. Confringo. */
    base: string;
    /** Spell menu and bar title, at most 48 bytes. Default: the id. */
    name?: string;
    /** Spell menu text, at most 300 bytes. */
    description?: string;
    /** A PNG for its symbol, as "<resource>/<path>.png" shipped in that resource's `files`. Default: the base's. */
    icon?: string;
    /** Another player spell whose line the caster speaks, or "none". Default: the base's. */
    incantation?: string;
    stats?: HmpDefinedSpellStats;
    parts?: HmpDefinedSpellParts;
    /** false lets a spell built on Crucio, Imperius or Avada Kedavra cast with nothing locked on. ArcaneMP 1.18 or newer. */
    needsTarget?: boolean;
    /** Its spell-bar colour and spell-menu tab instead of its base's; nothing it does. ArcaneMP 1.18 or newer. */
    category?: HmpDefinedSpellCategory;
    /** A mod pak's own SpellToolRecord to run in place of the base's, as a plugin-rooted Package.Object path. ArcaneMP 1.16 or newer. */
    record?: string;
}

export type HmpDefinedSpellCategory = "control" | "force" | "damage" | "utility" | "darkArts";

/** A defined spell as the host holds it; `resource` is null for one defined outside hmp-spells. */
export interface HmpDefinedSpellInfo {
    id: string;
    resource: string | null;
    base: string;
    lock: string;
    name: string;
    description: string;
    icon: string | null;
    incantation: string | null;
    stats: HmpDefinedSpellStats;
    parts: HmpDefinedSpellParts;
    /** null for the base's rule, and on a host older than ArcaneMP 1.18. */
    needsTarget: boolean | null;
    /** null for the base's, and on a host older than ArcaneMP 1.18. */
    category: HmpDefinedSpellCategory | null;
    /** null for the base's record, and on a host older than ArcaneMP 1.16. */
    record: string | null;
}

export interface HmpSpellResolution<P = HmpSpellPlayer> {
    player: P;
    character: HmpCoreCharacter | null;
    groups: HmpCoreGroup[];
    entitlements: HmpSpellEntitlements;
    assignments: HmpSpellLoadoutAssignments | null;
    providers: HmpSpellProviderInfo[];
    policy: HmpResolvedSpellPolicy;
}

/** The game's spell lesson, reshaped (host `SpellLessonDefinition`); points are on its 1024 x 1024 canvas, x right, y down. */
export interface HmpSpellLessonDefinition {
    /** Up to 128 characters. */
    title: string;
    /** A stock lesson (SpellLearning.supportedSpells) to start from: its path, art, checkpoints, delays and icon. */
    look?: string;
    /** 3-65 points, 800-4000 px in all; the stroke is drawn from them. */
    path?: Array<[number, number]>;
    /** Up to 16, each `at` 0-1 along the path. */
    checkpoints?: Array<{ at: number; button?: 1 | 2 | 3 | 4; window?: [number, number] }>;
    finalButton?: 1 | 2 | 3 | 4;
    /** The bad spark's head start in seconds on Normal, null for none (the lesson then can't be failed), or per difficulty. */
    chaser?: number | null | { story?: number | null; easy?: number | null; normal?: number | null; hard?: number | null };
    /** A spell whose spell-bar icon to show. */
    icon?: string;
    /** Drawn stroke width, 8-160. */
    stroke?: number;
}

/** A lesson a player runs to learn a spell; completing it grants the spell. */
export interface HmpSpellLesson {
    /** Letters, digits and _, up to 32; not a stock lesson's name. */
    id: string;
    /** The lock a completed lesson grants. */
    spell: string;
    lesson: HmpSpellLessonDefinition;
}

/** The `hmp:spells:lesson` payload: how an offered lesson ended. */
export interface HmpSpellLessonOutcome<P = HmpSpellPlayer> {
    player: P;
    /** The character the lesson was offered to, whoever the player is on now. */
    character: HmpCoreCharacter | null;
    lesson: string;
    spell: string;
    status: "completed" | "cancelled" | "failed";
    /** Why it was cancelled or failed: the host's reason, `unsupported` on a host without SpellLearning.define, or `withdrawn`. */
    failure: string | null;
    /** True when completing it granted the spell. */
    granted: boolean;
    resource: string;
    actor: P | null;
    reason: string;
}

/** The `hmp:spells:cast` payload. Every report is the caster's client's word: never authorize consequences with it. */
export interface HmpSpellCastReport<P = HmpSpellPlayer> {
    player: P;
    character: HmpCoreCharacter | null;
    /** A game spell's record path, or a server-defined spell's id. */
    spell: string;
    name: string;
    lockId: string | null;
    /** Whether the resolved policy unlocks `lockId` for the caster. */
    entitled: boolean;
    advisory: true;
    /**
     * Server-defined spells only, from the host's playerSpellCast: the aim's world yaw in degrees and the wand tip as the cast
     * began. `target` (ArcaneMP 1.16 or newer) is what the game aimed at, after the server's target check.
     */
    cast?: {
        aimYaw: number;
        wand: { x: number; y: number; z: number };
        target?: { kind: HogwartsMpSpellCastTarget["kind"]; id: number | null; point: { x: number; y: number; z: number } } | null;
    };
    receivedAt: string;
}

/** Why the server refused a reported cast. */
export type HmpSpellCastRefusal = "casting-locked" | "spell-blocked" | "cooling-down" | "target-missing" | "target-world" | "target-hidden" | "target-range";

/** The `hmp:spells:cast-refused` payload: a reported cast the server would not count, so no `hmp:spells:cast` follows. */
export interface HmpSpellCastRefusedReport<P = HmpSpellPlayer> {
    player: P;
    spell: string;
    name: string;
    reason: HmpSpellCastRefusal;
    receivedAt: string;
}

export interface HmpSpellCastingLockOptions {
    /** The owning resource; its locks go when it stops. */
    resource: string;
    /** Several locks of one resource stay apart by id. Default `"default"`. */
    id?: string;
    /** Also hold aim mode off. Default true. */
    aim?: boolean;
    reason?: string;
}

export interface HmpSpellCastingLockInfo {
    resource: string;
    id: string;
    aim: boolean;
    reason: string;
    since: string;
}

export interface HmpSpellCastBlockOptions {
    /** The owning resource; its blocks go when it stops. */
    resource: string;
    /** Several blocks of one resource stay apart by id. Default `"default"`. */
    id?: string;
    /**
     * 1-128 spells as the host's `localSpellCast` names them: a record's path or object name
     * (`"DA_LumosSpellRecord"`), or a defined spell's id. Case is ignored.
     */
    spells: ReadonlyArray<string>;
    reason?: string;
}

export interface HmpSpellCastBlockInfo {
    resource: string;
    id: string;
    spells: string[];
    reason: string;
    since: string;
}

/** What a client holds: casting off while any lock stands, aim off while any of them takes aim too. */
export interface HmpSpellCastingState {
    casting: boolean;
    aim: boolean;
}

export interface HmpSpellCastingApi<P = HmpSpellPlayer> {
    /** False when `castingLock.enabled` is off or hmp-spells stopped; every lock is refused then. */
    enabled(): boolean;
    /** Adds or updates this owner's lock; true when it changed anything. */
    lock(player: P, options: HmpSpellCastingLockOptions): boolean;
    /** Drops only this owner's lock; true when it held one. */
    unlock(player: P, resource: string, id?: string): boolean;
    /** Drops every lock and block the resource holds, on every player. */
    clear(resource: string): number;
    list(player: P): HmpSpellCastingLockInfo[];
    isLocked(player: P): boolean;
    state(player: P): HmpSpellCastingState;
    /** Adds or replaces this owner's block of some spells; true when it changed anything. Refused like `lock`. */
    block(player: P, options: HmpSpellCastBlockOptions): boolean;
    /** Drops only this owner's block; true when it held one. */
    unblock(player: P, resource: string, id?: string): boolean;
    blocks(player: P): HmpSpellCastBlockInfo[];
    /** Whether any block refuses this spell, named as `block` takes it or as a reported cast's `spell`. */
    isBlocked(player: P, spell: string): boolean;
}

/** The `hmp:spells:incantation` payload: a spoken incantation the server mapped to a spell the caster's policy unlocks. Still the client's word. */
export interface HmpSpellIncantationReport<P = HmpSpellPlayer> {
    player: P;
    character: HmpCoreCharacter | null;
    /** The incantation id the client heard: the spell's gameplay name. */
    id: string;
    name: string;
    lockId: string;
    advisory: true;
    receivedAt: string;
}

/** The `hmp:spells:stopped` payload: a toggle spell the caster had on went off. The caster's client's word too. */
export type HmpSpellStopReport<P = HmpSpellPlayer> = Omit<HmpSpellCastReport<P>, "cast">;

export interface HmpSpellCooldownOptions {
    /** The owning resource: its cooldowns stand apart from other resources' on the same spell. */
    resource: string;
}

/** A slotted spell cooling down (client `cooldowns()`), in seconds at the rate the game drains it now. */
export interface HmpSpellCooldown {
    /** The gameplay name the slot projects and the game keys its cooldown by. */
    spell: string;
    remaining: number;
    /** `remaining / total` is the game's own spell-bar fill. */
    total: number;
    /** The game holds it rather than draining it. */
    paused: boolean;
}

export interface HmpSpellCatalogApi {
    resolve(spell: string): string | null;
    get(spell: string): HmpSpellDefinition | null;
    list(search?: string): HmpSpellDefinition[];
}

export interface HmpSpellPolicyApi<P = HmpSpellPlayer> {
    resolve(player: P): Promise<HmpSpellResolution<P>>;
    // null when the player has no hmp-core session yet; hmp:session:ready syncs them.
    sync(player: P): Promise<HmpResolvedSpellPolicy | null>;
    syncAll(): Promise<number>;
}

export interface HmpSpellRulesApi<P = HmpSpellPlayer> {
    register(rule: HmpSpellRule): () => boolean;
    unregister(id: string, resource: string): boolean;
    clear(resource: string): number;
    list(resource?: string): HmpSpellRule[];
    refresh(): Promise<number>;
}

export interface HmpSpellGrantsApi<P = HmpSpellPlayer> {
    list(player: P): Promise<string[]>;
    grant(player: P, spell: string, context?: { resource?: string; actor?: P; reason?: string }): Promise<boolean>;
    revoke(player: P, spell: string, context?: { resource?: string; actor?: P; reason?: string }): Promise<boolean>;
    clear(player: P, context?: { resource?: string; actor?: P; reason?: string }): Promise<number>;
}

export interface HmpSpellLoadoutsApi<P = HmpSpellPlayer> {
    /** Returns the stored character override, or null when unset (not the resolved count). */
    get(player: P): Promise<number | null>;
    /** Sets 0-3 bonus diamonds, for 1-4 total loadouts. */
    set(player: P, bonusLoadouts: number, context?: { resource?: string; actor?: P; reason?: string }): Promise<boolean>;
    /** Clears the character override, restoring applicable rules or the one-loadout default. */
    unmanage(player: P, context?: { resource?: string; actor?: P; reason?: string }): Promise<boolean>;
    getAssignments(player: P): Promise<HmpSpellLoadoutAssignments | null>;
    setAssignments(player: P, assignments: HmpSpellLoadoutAssignments, context?: { resource?: string; actor?: P; reason?: string }): Promise<boolean>;
    setSlot(player: P, loadout: number, slot: number, spellRef: string | null, context?: { resource?: string; actor?: P; reason?: string }): Promise<boolean>;
}

export interface HmpSpellProvidersApi {
    register(provider: HmpSpellProviderDefinition): () => boolean;
    unregister(id: string, resource: string): boolean;
    clear(resource: string): number;
    get(id: string): HmpSpellProviderInfo | null;
    list(resource?: string): HmpSpellProviderInfo[];
    resolve(spellRef: string): HmpResolvedProvidedSpell | null;
}

export interface HmpSpellDefinitionsApi {
    /** False on a host without `Spells.define`, where register throws. */
    supported(): boolean;
    /** Defines the spell on every client; throws on a bad definition or an id already defined. */
    register(definition: HmpDefinedSpell): () => boolean;
    unregister(id: string, resource: string): boolean;
    clear(resource: string): number;
    get(id: string): HmpDefinedSpellInfo | null;
    /** Every spell the host has defined, or only those `resource` registered here. */
    list(resource?: string): HmpDefinedSpellInfo[];
}

export interface HmpSpellLessonsApi<P = HmpSpellPlayer> {
    /** The configured lessons. */
    list(): HmpSpellLesson[];
    /** Runs the lesson on the player's screen; completing it grants its spell. False while one is pending or the spell is already unlocked. */
    offer(player: P, lesson: string, context?: { resource?: string; actor?: P; reason?: string }): Promise<boolean>;
    /** Withdraws the player's pending lesson and closes it on their screen; false when none is pending. */
    cancel(player: P): boolean;
}

export interface HmpSpellsStatus {
    state: "ready" | "stopped";
    catalogSize: number;
    configuredRules: number;
    runtimeRules: number;
    providers: number;
    definitions: number;
    syncedPlayers: number;
    castingLocks: number;
    uptimeMs: number;
}

export interface HmpSpellsServer<P = HmpSpellPlayer> {
    catalog: HmpSpellCatalogApi;
    policy: HmpSpellPolicyApi<P>;
    rules: HmpSpellRulesApi<P>;
    providers: HmpSpellProvidersApi;
    definitions: HmpSpellDefinitionsApi;
    grants: HmpSpellGrantsApi<P>;
    lessons: HmpSpellLessonsApi<P>;
    loadouts: HmpSpellLoadoutsApi<P>;
    casting: HmpSpellCastingApi<P>;
    /**
     * Puts a spell (its gameplay name, as `Spells.loadout()` names it, or a defined spell's id: the names the host takes)
     * on cooldown for 0-3600 seconds under the owner resource; 0 ends that owner's. The host is given the longest any
     * owner holds under the same name. The server refuses that spell's reported casts while any owner's runs, matched by
     * name, id or lock (`Spell_*`), keeps it on the character and sends it to the client again. True when the host also
     * took it (ArcaneMP 1.18 or newer).
     */
    cooldown(player: P, spell: string, seconds: number, options: HmpSpellCooldownOptions): boolean;
    /**
     * Ends the owner resource's entries, and sends the player's own client 0 for every native spell their saved loadouts
     * slot, every defined spell their policy unlocks and every spell the owner held, which ends the game's own cast
     * cooldowns on them too. Another hmp-spells owner's entry stands, and the client gets what is left of it on that
     * spell instead of 0. How many spells the host was told about: 0 before ArcaneMP 1.18, where nothing changes.
     */
    clearCooldowns(player: P, options: HmpSpellCooldownOptions): Promise<number>;
    /**
     * Tells the player's client to cast one of the game's spells through `Spells.castRecord`: a record path, a short name
     * ("Lumos", "Accio") or "Nox" to put out a lit Lumos (short names and Nox: ArcaneMP 1.18 or newer). The server's word,
     * so the spell policy is not consulted. False, and nothing sent, while a casting lock holds the player, a block names
     * the spell (a short name counts as its DA_<name>SpellRecord) or a server cooldown covers it, except for "Nox". True
     * means sent: an older client casts only a plugin-rooted mod record.
     */
    castRecord(player: P, spell: string): boolean;
    status(): HmpSpellsStatus;
}
