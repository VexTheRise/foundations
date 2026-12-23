export {};

declare global {
    interface HogwartsMpVector3 {
        x: number;
        y: number;
        z: number;
    }

    interface HogwartsMpPlayerLocation extends HogwartsMpVector3 {
        readonly areaId: string;
        readonly regionId: string;
        readonly destinationId: string | null;
        readonly yaw: number;
        readonly revision: number;
    }

    interface HogwartsMpNativeInventoryRow {
        itemId: string;
        holder: string;
        count: number;
        variation?: string;
        identified?: boolean;
        equipped?: boolean;
        hoodUp?: boolean;
        unique?: boolean;
        kind?: "item" | "gear" | "tool" | "mount";
        itemType?: string;
    }

    interface HogwartsMpNativeItemOptions {
        variation?: string;
        identified?: boolean;
        equipped?: boolean;
        hoodUp?: boolean;
        unique?: boolean;
    }

    interface HogwartsMpNativeInventoryResult {
        readonly revision: number;
        readonly rows: number;
        readonly item?: HogwartsMpNativeInventoryRow;
    }

    interface HogwartsMpNativeInventoryApplyError {
        readonly itemId: string;
        readonly holder: string;
        readonly code: string;
    }

    interface HogwartsMpNativeInventoryState {
        readonly items: HogwartsMpNativeInventoryRow[];
        readonly sequence: number;
        readonly appliedRevision: number;
        readonly applyErrors: HogwartsMpNativeInventoryApplyError[];
    }

    interface HogwartsMpInventoryOperationError {
        readonly code: string;
        readonly message: string;
    }

    interface HogwartsMpInventoryRevisionError {
        readonly code: "PLAYER_DISCONNECTED" | "REVISION_NOT_PUBLISHED" | "NATIVE_APPLY_FAILED" | "NATIVE_APPLY_TIMEOUT";
        readonly message: string;
        readonly requestedRevision: number;
        readonly appliedRevision: number;
        readonly applyErrors: HogwartsMpNativeInventoryApplyError[];
    }

    type HogwartsMpNativeInventoryCallback<TResult = HogwartsMpNativeInventoryResult> = (error: HogwartsMpInventoryOperationError | null, result: TResult | null) => void;

    type HogwartsMpInventoryPatchOperation =
        | ({ op: "give"; itemId: string; count?: number } & HogwartsMpNativeItemOptions)
        | { op: "remove"; itemId: string; count?: number; variation?: string; unique?: boolean }
        | { op: "move"; itemId: string; count?: number; fromHolder: string; toHolder: string; variation?: string; unique?: boolean };

    interface HogwartsMpInventoryPatchOptions { expectedRevision?: number }

    interface HogwartsMpInventoryMoveOptions extends HogwartsMpInventoryPatchOptions {
        fromHolder: string;
        toHolder: string;
        count?: number;
        variation?: string;
        unique?: boolean;
    }

    interface HogwartsMpNativeInventoryAdoptionOptions {
        additionsOnly?: true;
        holders?: string[];
        itemIds?: string[];
    }

    interface HogwartsMpNativeInventory {
        readonly revision: number;
        /** Gear slots (HogwartsMP 1.11 or newer), 1-200 per connection; null keeps the game's 20 plus Merlin upgrades. Set it before granting gear. */
        gearCapacity?: number | null;
        list(): HogwartsMpNativeInventoryRow[];
        count(itemId: string): number;
        has(itemId: string, amount?: number): boolean;
        clear(callback?: HogwartsMpNativeInventoryCallback): void;
        native(): HogwartsMpNativeInventoryState | null;
        waitForRevision(revision: number): Promise<HogwartsMpNativeInventoryState>;
        replace(rows: HogwartsMpNativeInventoryRow[], callback?: HogwartsMpNativeInventoryCallback): void;
        give(itemId: string, amount: number, options?: HogwartsMpNativeItemOptions, callback?: HogwartsMpNativeInventoryCallback): void;
        remove(itemId: string, amount: number, options?: HogwartsMpNativeItemOptions, callback?: HogwartsMpNativeInventoryCallback): void;
        patch(operations: HogwartsMpInventoryPatchOperation[], options?: HogwartsMpInventoryPatchOptions, callback?: HogwartsMpNativeInventoryCallback): void;
        move(itemId: string, options: HogwartsMpInventoryMoveOptions, callback?: HogwartsMpNativeInventoryCallback): void;
        adoptNative(adoptionId: string, options?: HogwartsMpNativeInventoryAdoptionOptions, callback?: HogwartsMpNativeInventoryCallback): void;
        use(itemId: string, options?: Pick<HogwartsMpNativeItemOptions, "variation">, callback?: HogwartsMpNativeInventoryCallback): number;
    }

    /**
     * A look as plain ids: the only appearance form exposed to scripts. This is what
     * `Creator.exportLook`, `player.getLook`, and `playerAppearanceChanged` return, and what the
     * matching import APIs accept. It never carries a transmog.
     */
    interface HogwartsMpLook {
        /** `"arcanemp-look"` from ArcaneMP 1.12; earlier hosts, and looks they saved, say `"hogwartsmp-look"`. */
        readonly format: "arcanemp-look" | "hogwartsmp-look";
        readonly version: number;
        readonly gender: "male" | "female";
        /** Creator category -> preset id. From format 6, `hairColour` may be a `"#rrggbb"` colour in place of a preset. */
        readonly presets: Readonly<Record<string, string>>;
        readonly gear: readonly string[];
        readonly faceGear?: string;
        /** Beard-slot character piece, e.g. `"M_Facial_zBase_FullBeard"`; absent or `""` is clean-shaven. */
        readonly facialHair?: string;
        /** `"hair"` to match the hair, or a `"#rrggbb"` colour; absent keeps the piece's own colour. */
        readonly facialHairColor?: string;
        readonly house?: string;
        readonly scale?: number;
        readonly boneScales?: Readonly<Record<string, number>>;
        readonly voice?: { readonly tone: number; readonly pitch: number };
        readonly name?: { readonly first: string; readonly last: string };
        /** Format 5: the Witch/Wizard pick the game's dormitory staircases check. Absent follows the body. */
        readonly pronoun?: "witch" | "wizard";
        readonly hood?: boolean;
        readonly wandStyle?: string;
    }
    interface HogwartsMpCreatorCapabilities {
        readonly version: number;
        readonly session: boolean;
        readonly sessionHolder: "none" | "overlay" | "script" | string;
        readonly schema: boolean;
        readonly state: boolean;
        readonly patch: boolean;
        readonly preview: boolean;
        readonly look: boolean;
        /** Creator API 4: the facialHair and facialHairColor categories. Absent on older clients. */
        readonly facialHair?: boolean;
        /** Creator API 5: looks and the creator state carry the Witch/Wizard `pronoun`. Absent on older clients. */
        readonly pronoun?: boolean;
        /** Creator API 6: `hairColour` also takes a `"#rrggbb"` colour, in `applyPatch` and a look's presets. Absent on older clients. */
        readonly hairColourHex?: boolean;
        /** Creator API 9: `Creator.previewVoice`. Absent on older clients. */
        readonly voicePreview?: boolean;
    }
    interface HogwartsMpCreatorCategory {
        readonly options: readonly string[];
        readonly count: number;
    }
    interface HogwartsMpCreatorSchema {
        readonly version: number;
        readonly gender: number;
        readonly categories: Readonly<Record<string, HogwartsMpCreatorCategory>>;
    }
    interface HogwartsMpCreatorState {
        readonly gender: number;
        /** `hairColour` is a `"#rrggbb"` while a picked colour is worn. */
        readonly selections: Readonly<Record<string, string>>;
        readonly faceGear: string;
        readonly facialHair?: string;
        readonly facialHairColor?: string;
        readonly voice?: { readonly tone: number; readonly pitch: number };
        readonly name?: { readonly first: string; readonly last: string };
        readonly pronoun?: "witch" | "wizard";
        readonly change?: { readonly category: string; readonly id: string; readonly ok: boolean };
    }
    interface HogwartsMpAppearanceOperationResult { readonly revision: number }
    interface HogwartsMpAppearanceOperationError { readonly code: string; readonly message: string }
    type HogwartsMpAppearanceCallback = (error: HogwartsMpAppearanceOperationError | null, result: HogwartsMpAppearanceOperationResult | null) => void;

    interface HogwartsMpTeleportOptions {
        yaw?: number;
        snapToGround?: boolean;
        groundSnapDistance?: number;
    }

    /** An Overland point a world load stands a player on (World.setSpawn, player.setSpawn), facing `yaw` degrees (default 0). */
    interface HogwartsMpSpawnPoint {
        position: HogwartsMpVector3;
        yaw?: number;
    }

    interface HogwartsMpTeleportCompletion {
        requestId: number;
        status: number;
        requested: HogwartsMpVector3 & { yaw: number | null; snapToGround: boolean; groundSnapDistance: number };
        destination: (HogwartsMpVector3 & { yaw: number }) | null;
        groundSnapped: boolean;
    }

    /** Where player.travelToMap stands the player: a position, or a PlayerStart tag; neither is the map's own start. */
    interface HogwartsMpMapTravelOptions {
        position?: HogwartsMpVector3;
        yaw?: number;
        playerStart?: string;
        levels?: string[];
    }

    /** How player.moveTo and player.follow walk a player. One drive per player: a new one ends the running one as "replaced". */
    interface HogwartsMpPlayerMoveOptions {
        owner: string;
        gait?: "walk" | "jog";
        speed?: number;
        ttlMs?: number;
        path?: "nav" | "direct";
        lockInput?: boolean;
        acceptRadius?: number;
        distanceCm?: number;
    }

    /** The drive a player is walking, as player.moving() reads it. */
    interface HogwartsMpPlayerMoving {
        readonly owner: string;
        readonly mode: "to" | "follow";
        readonly x?: number;
        readonly y?: number;
        readonly z?: number;
        readonly targetId?: number;
        readonly gait: "walk" | "jog";
        readonly speed: number | null;
        readonly radius: number;
        readonly expiresAt: number;
    }

    /** Why a drive ended. The player's client reports arrived, blocked, targetLost, interrupted, travel and died. */
    type HogwartsMpPlayerMoveEnd = "arrived" | "blocked" | "targetLost" | "interrupted" | "travel" | "died" | "released" | "replaced" | "expired" | "disconnect";

    /** How a travelToMap or travelToPlace request ended. status: 0 arrived, 1 superseded, 2 unavailable, 3 declined, 4 timed out, 5 failed, 6 level failed. */
    interface HogwartsMpMapTravelCompletion {
        requestId: number;
        status: number;
        map: string;
        place: string | null;
        areaId: string | null;
        destination: (HogwartsMpVector3 & { yaw: number }) | null;
    }

    interface HogwartsMpInventoryCatalogDefinition {
        readonly itemId: string;
        readonly itemType: string;
        readonly holder: string;
        readonly maxStack: number;
        readonly kind: "item" | "gear" | "tool" | "mount";
        readonly inventoryable: boolean;
        readonly persistent: boolean;
        readonly consumable: boolean;
        readonly usableFromInventory: boolean;
        /** The game's `ItemDefinition.EconomyValue`, when the host catalog exposes it. */
        readonly economyValue?: number;
    }

    interface HogwartsMpInventoryCatalog {
        info(): { readonly schemaVersion: 1; readonly gameBuild: string; readonly definitions: number };
        get(itemId: string): HogwartsMpInventoryCatalogDefinition | null;
        has(itemId: string): boolean;
        list(filter?: {
            inventoryable?: boolean;
            persistent?: boolean;
            consumable?: boolean;
            usableFromInventory?: boolean;
            kind?: "item" | "gear" | "tool" | "mount";
            itemType?: string;
            holder?: string;
        }): HogwartsMpInventoryCatalogDefinition[];
        holderPair(holder: string): { readonly storageHolder: string; readonly activeHolder: string } | null;
    }

    interface HogwartsMpGearOperationError {
        readonly code: "GEAR_NOT_REGISTERED" | "GEAR_NOT_OWNED" | "GEAR_UNKNOWN_SLOT" | "GEAR_SLOT_MISMATCH"
            | "GEAR_SLOT_EMPTY" | "GEAR_UNAVAILABLE" | "GEAR_TIMEOUT" | "GEAR_FAILED";
        readonly message: string;
        readonly slot: string;
    }

    interface HogwartsMpGearOperationResult { readonly slot: string }

    type HogwartsMpGearCallback = (error: HogwartsMpGearOperationError | null, result: HogwartsMpGearOperationResult | null) => void;

    interface HogwartsMpPlayerGear {
        /** Equippable slots, from the game's GearSlotTypes table. Empty until the client has reported. */
        slots(): string[];
        /** Worn gear keyed by slot, null per empty slot. null before the first client report. */
        equipped(): Record<string, HogwartsMpGearItem | null> | null;
        /** Owned gear fitting one slot, the worn one flagged. Slot matched case-insensitively. */
        available(slot: string): HogwartsMpGearItem[];
        /** Wears an item. The game derives the slot; expectedSlot is only asserted against it. */
        equip(itemId: string, options?: { variation?: string; expectedSlot?: string }, callback?: HogwartsMpGearCallback): number;
        /** Clears one slot. Reports GEAR_SLOT_EMPTY rather than succeeding on an empty slot. */
        unequip(slot: string, callback?: HogwartsMpGearCallback): number;
    }

    /** Where a held prop sits against its socket: degrees, each held within 360, and cm, each held within 500. */
    interface HogwartsMpPropOffset {
        pitch?: number;
        yaw?: number;
        roll?: number;
        x?: number;
        y?: number;
        z?: number;
        /** One number, or `{ x, y, z }` per axis (a missing axis is 1); a negative axis mirrors. Each axis held to 0.01-100 in size. */
        scale?: number | Partial<HogwartsMpVector3>;
    }

    /** How `equipProp` holds a mesh. */
    interface HogwartsMpPropOptions {
        /** The prop's slot: equipping under a key replaces only what that key held. Default "", the keyless prop; at most 32 characters. */
        key?: string;
        /** Body-mesh socket to attach at. Default "WandSocket". */
        socket?: string;
        offset?: HogwartsMpPropOffset;
        /** A material per slot, by slot index 0-63 (at most 4): `{ 0: "/Game/.../MI_X.MI_X" }`. */
        materials?: Record<number, string>;
    }

    /** A held prop, as `getProp` and `getProps` read it. */
    interface HogwartsMpHeldProp {
        /** "" for the keyless prop. */
        key: string;
        path: string;
        socket: string;
        /** `scale` is one number while every axis agrees. */
        offset: { pitch: number; yaw: number; roll: number; x: number; y: number; z: number; scale: number | HogwartsMpVector3 };
        materials: Record<number, string>;
    }

    /** A mesh `player.setCosmetic` attaches, held as `equipProp` holds a prop. */
    interface HogwartsMpCosmeticMesh {
        /** A StaticMesh or SkeletalMesh asset path. */
        path: string;
        /** Body-mesh socket or bone to attach at. Default "head", the body's head bone. */
        socket?: string;
        offset?: HogwartsMpPropOffset;
        /** A material per slot, by slot index 0-63 (at most 4): `{ 0: "/Game/.../MI_X.MI_X" }`. */
        materials?: Record<number, string>;
    }

    /** What `player.setCosmetic` puts in a cosmetic slot: the look of a GearID, or 1-4 meshes. */
    type HogwartsMpCosmeticOptions =
        | {
            /** The GearID whose look is worn, whatever slot that gear belongs to. */
            gear: string;
            /** Other cosmetic slots that show nothing while this one is worn, at most 8. */
            hides?: string[];
        }
        | {
            meshes: HogwartsMpCosmeticMesh[];
            /** Other cosmetic slots that show nothing while this one is worn, at most 8. */
            hides?: string[];
        };

    interface HogwartsMpPlayer {
        id: number;
        nickname: string;
        connected?: boolean;
        position: HogwartsMpVector3;
        virtualWorld?: number;
        house?: "Gryffindor" | "Hufflepuff" | "Ravenclaw" | "Slytherin" | "Unaffiliated";
        /** Other houses' common rooms this player may enter besides their own; assign [] to take it away. Throws once disconnected. */
        commonRooms?: Array<"Gryffindor" | "Hufflepuff" | "Ravenclaw" | "Slytherin">;
        /**
         * Common rooms whose entrance stays shut for this player, their own house's included; wins over `commonRooms`, and
         * `World.setCommonRoomEntrance("open")` still opens it. Assign [] to lift it. ArcaneMP `1.18` or newer.
         */
        commonRoomsBarred?: Array<"Gryffindor" | "Hufflepuff" | "Ravenclaw" | "Slytherin">;
        /** The host's account ID, signed with that account's key; not client-reported. */
        accountId?: string;
        steamId?: string;
        discordId?: string;
        hardwareId?: string;
        /** Client-reported Epic Games account ID; a linked identifier, not proof of ownership. */
        epicId?: string;
        ping?: number;
        ip?: string;
        inventory?: HogwartsMpNativeInventory;
        gear?: HogwartsMpPlayerGear;
        /** How much of their worn gear's Offense, Defense and Cooldown this player gets, 0-1 (see setGearStatMultiplier). */
        readonly gearStatMultiplier?: number;
        /** 0 makes worn gear cosmetic, 1 is native; null restores server.json's `mod.gearStatMultiplier`. Throws outside 0-1. */
        setGearStatMultiplier?(multiplier: number | null): void;
        /** Whether this player's worn gear traits apply (see setGearTraits). */
        readonly gearTraits?: boolean;
        /** false strips the traits of this player's worn gear; null restores server.json's `mod.gearTraits`. */
        setGearTraits?(on: boolean | null): void;
        readonly appearanceRevision?: number;
        getLook?(): HogwartsMpLook | null;
        setLook?(look: HogwartsMpLook | string, callback?: HogwartsMpAppearanceCallback): number;
        getTransmog?(): string;
        setTransmog?(transmog: string): void;
        /** Fills a cosmetic slot with a GearID's look or 1-4 meshes on top of what they wear, on every client; null empties it. ArcaneMP 1.16 or newer. */
        setCosmetic?(slot: string, cosmetic: HogwartsMpCosmeticOptions | null): void;
        /** Attaches a mesh to a socket of this player's body, replacing the prop held under the same key; the key is ArcaneMP 1.16 or newer. */
        equipProp?(path: string, options?: HogwartsMpPropOptions): void;
        /** Takes the prop held under that key (omitted, the keyless prop) off this player's body; the key is ArcaneMP 1.16 or newer. */
        clearProp?(key?: string): void;
        /** Every prop this player holds, keyed or not, as their client last reported them. ArcaneMP 1.16 or newer. */
        getProps?(): HogwartsMpHeldProp[];
        emit(eventName: string, payload?: unknown): void;
        teleport(x: number, y: number, z: number, options?: HogwartsMpTeleportOptions): number;
        /** Where this player's loads stand them, ahead of World.spawn: the connect load if set in playerConnect, then respawns without a position. null falls back to World.spawn. */
        setSpawn?(spawn: HogwartsMpSpawnPoint | null): void;
        /** Loads a map by package path on this player's client; the request id is reported by playerMapTravelComplete. */
        travelToMap?(map: string, options?: HogwartsMpMapTravelOptions): number;
        /** Map travel to a place the game builds from several maps; 0 when the name is no place. */
        travelToPlace?(name: "intro.gringotts" | "intro.vault" | "intro.cliffside"): number;
        sendChat?(message: string): void;
        kick?(reason?: string): void;
        getIP?(): string;
        hold?(options: { owner: string; x?: number; y?: number; z?: number; radius?: number; radiusZ?: number; mode?: "clamp" | "reject"; ttlMs?: number }): boolean;
        release?(owner: string): boolean;
        holds?(): Array<{ owner: string }>;
        /** Walks this player to a point with the game's own walk; false without a live character. Ends with playerMoveEnded. */
        moveTo?(x: number, y: number, z: number, options: HogwartsMpPlayerMoveOptions): boolean;
        /** Walks this player after another, distanceCm behind, until stopped; a follow never arrives. */
        follow?(target: HogwartsMpPlayer | number, options: HogwartsMpPlayerMoveOptions): boolean;
        /** Ends the drive as "released", only this owner's when given; false when none matched. */
        stopMoving?(owner?: string): boolean;
        moving?(): HogwartsMpPlayerMoving | null;
        /**
         * Rides a world object on every client: `offset` (cm, the object's frame) is where the feet go, `yaw` is against the
         * object and `pose` an AnimSequence held meanwhile. Ends with detach, the object's destruction, a disconnect, a death
         * or travel, which playerDetached reports. False on a broom or a beast, dead, or for an object that is gone. ArcaneMP 1.17 or newer.
         */
        attachTo?(object: HogwartsMpEntity, options?: { offset?: HogwartsMpVector3; yaw?: number; pose?: string }): boolean;
        /** Takes this player off the object they ride (playerDetached reports "script"); false when they rode nothing. ArcaneMP 1.17 or newer. */
        detach?(exit?: { x: number; y: number; z: number; yaw?: number }): boolean;
        /** The world object this player rides and the offset, or null. ArcaneMP 1.17 or newer. */
        attachment?(): { object: HogwartsMpEntity; offset: HogwartsMpVector3 } | null;
        location?(): HogwartsMpPlayerLocation | null;
        /** Whether `viewer` sees this player: their setVisibleFor override, else setVisible. True for the player themselves. */
        isVisibleFor?(viewer: HogwartsMpPlayer): boolean;
        setHealthRecovery?(on: boolean): void;
        /** Sets this player's health on their own client, which reports it back as usual; the game clamps it to their maximum. */
        setHealth?(amount: number | "max"): void;
        /** Allows or stops this player's own fast travel from their map, for this connection. On by default. */
        setFastTravelEnabled?(on: boolean): void;
        getFastTravelEnabled?(): boolean;
        /** Lights Floo flames by FastTravelLocations id on this player's map, for this connection, once their world settles; `false` dims them. Raises no playerFastTravelUnlocked. Throws when not connected. */
        setFastTravelUnlocked?(ids: string | string[], unlocked?: boolean): number;
        /** Writes one row of the game's misc save data into this player's game, now and after every load, for this connection; null stops writing it. Throws when not connected. ArcaneMP 1.18 or newer. */
        setSaveData?(owner: string, name: string, value: string | null): void;
        /** Keeps one of the game's beacons (a Merlin trial, a Levioso statue...) completed in this player's game for this connection; false stops holding it. Throws when not connected. ArcaneMP 1.18 or newer. */
        setBeaconComplete?(name: string, complete?: boolean): void;
        /** Carries this player's health over map loads; a respawn after a death still starts full. Off by default. */
        setKeepHealthOnTravel?(on: boolean): void;
        getKeepHealthOnTravel?(): boolean;
        /** Stands a kneeling player up now; false when they are not kneeling. A kneel held by `kneelSeconds: 0` waits for this. */
        endKneel?(): boolean;
        /**
         * Puts one of this player's spells (as `Spells.loadout()` names it, or a defined spell's id) on cooldown for 0-3600 s
         * on their own client, replacing one running; 0 ends it. Throws for a name empty or over 64 characters, or seconds out
         * of range. The client can ignore it, and a rejoin forgets it. ArcaneMP `1.18` or newer.
         */
        setSpellCooldown?(spell: string, seconds: number): void;
        /** Takes this player out of player collision (World.setPlayerCollision) or puts them back; server-owned. */
        setCollidable?(collidable: boolean): void;
        /** Whether this player takes part in player collision; true unless setCollidable(false). */
        isCollidable?(): boolean;
        /** True from playerDied until the player is back up (playerDownedEnd). */
        isDead?(): boolean;
        /** Stands a dead player up where they lie, with no reload. False unless dead with no respawn or revive on its way. */
        revive?(options?: { health?: number | "max" }): boolean;
        /** Starts an activity (kite, fireworks, raincloud, snitch, band, howler, livingbook, cards) on this player for everyone, replacing one under way. HogwartsMP 1.11 or newer. */
        startActivity?(id: string, variant?: string): void;
        /** Ends this player's activity: its companion goes off and the outro plays. */
        finishActivity?(): void;
        /** This player's activity and variant (`""` for none) as their client last reported it, or null. */
        getActivity?(): { id: string; variant: string } | null;
    }

    /** One point of a movement path, at a player's origin height (as `player.position`). */
    interface HogwartsMpMoveWaypoint extends HogwartsMpVector3 {
        /** Seconds to stand here on arrival, 0-3600. */
        wait?: number;
        /** The speed of the leg that arrives here. */
        gait?: "walk" | "jog" | "sprint";
    }
    interface HogwartsMpNpcMoveOptions {
        gait?: "walk" | "jog" | "sprint";
        loop?: "once" | "loop" | "pingpong";
        /** How near a point counts as reached, 0-5000 cm; the game's own (about 50) when omitted. */
        radius?: number;
        /** The game's speed scale for every leg, 0.25-3; jog and sprint follow it. */
        speedScale?: number;
        /** The idle a "once" path ends in at its last point, which becomes `home`. Default "stand". */
        then?: "native" | "stand" | "wander";
    }
    /** Where an entity's path stands; `waypoints` counts the path's points. */
    interface HogwartsMpMovementState {
        mode: "idle" | "path" | "follow";
        waypoint: number;
        waypoints: number;
        lap: number;
        paused: boolean;
        /** The followed entity's id, 0 otherwise. HogwartsMP 1.11 or newer. */
        targetId?: number;
    }
    /** How `npc.follow` walks after its target. */
    interface HogwartsMpNpcFollowOptions {
        gait?: "walk" | "jog" | "sprint";
        /** The game's speed scale, 0.25-3; jog and sprint follow it. */
        speedScale?: number;
        /** 100-3000 cm, default 200: it rests inside this and walks again once the target pulls 100 cm past it. */
        distanceCm?: number;
        /** Metres behind the target past which the server puts the NPC beside it; 0 never. Default 60. */
        teleportBeyond?: number;
        /** The idle it takes up where it stands once the follow ends, which becomes `home`. Default "stand". */
        then?: "native" | "stand" | "wander";
    }

    interface HogwartsMpNpc {
        readonly id: number;
        /** Where it stands now, in world cm. */
        readonly position: HogwartsMpVector3;
        readonly enemyId: string;
        readonly disposition: "hostile" | "friendly" | undefined;
        readonly alive: boolean;
        readonly ownerId?: number;
        readonly scale: number;
        readonly health: number;
        readonly maxHealth: number;
        setScale(scale: number): void;
        setMaxHealth(health: number): void;
        setHealth(health: number): void;
        destroy(): void;
        kill(): void;
        setDisposition(disposition: "hostile" | "friendly"): void;
        forceTarget(playerId: number, holdSeconds?: number, applyTicks?: number): void;
        /**
         * Has that player's client run its AI (`ownerId`) while they stay in its world within 400 m; 0 or null gives it
         * back. False when it is dead or the player is not in its world within 300 m. ArcaneMP 1.18 or newer (the
         * contract declares it static; it is called on the NPC).
         */
        setOwner?(playerId: number | null): boolean;
        /** The virtual world scripts put it in; outside Overland it replicates combined with its map. */
        readonly virtualWorld: number;
        /** Moves it into a world within `map` (a `location().areaId`; left out, its current map). An older host ignores `map`. */
        setVirtualWorld(world: number, map?: string): void;
        /** Walks 1-64 waypoints with the game's own pathfinding, replacing a running path; false when gone or dead, throws on bad input. */
        moveAlong(waypoints: HogwartsMpMoveWaypoint[], options?: HogwartsMpNpcMoveOptions): boolean;
        /** `moveAlong` with one point. */
        moveTo(x: number, y: number, z: number, options?: HogwartsMpNpcMoveOptions): boolean;
        /** Walks after a live player, beast, NPC or Character until `stop`; ends "targetGone" when it leaves. HogwartsMP 1.11 or newer. */
        follow?(target: { id: number }, options?: HogwartsMpNpcFollowOptions): boolean;
        /** Ends the running path or follow as "stopped", leaving the NPC to its idle. */
        stop(): void;
        /** Holds the running path or follow where it is until `resume`. */
        pause(): void;
        resume(): void;
        readonly movement: HogwartsMpMovementState;
        /** The running path's points as given, gait resolved; empty when idle. */
        readonly waypoints: HogwartsMpMoveWaypoint[];
        /** While no path runs: the game's own wander, hold at `home`, or roam around it. */
        idle: "native" | "stand" | "wander";
        /** Where the stand and wander idles keep it; null until set. */
        home: HogwartsMpVector3 | null;
    }

    const NPC: {
        new(id: number): HogwartsMpNpc;
        /**
         * HogwartsMP 1.11 or newer; an older host throws a TypeError for it. `enemyId` is a catalog id or a class path, a
         * mod's own enemy class included from ArcaneMP 1.16.
         */
        create(
            enemyId: string,
            options: { x: number; y: number; z: number; yaw?: number; disposition?: "hostile" | "friendly"; preferredOwnerId?: number },
        ): HogwartsMpNpc | undefined;
        /** @deprecated Pass the options form, which alone takes a `yaw`. */
        create(
            enemyId: string,
            x: number,
            y: number,
            z: number,
            disposition?: "hostile" | "friendly",
            preferredOwnerId?: number,
        ): HogwartsMpNpc | undefined;
    };
    const NPCManager: { getAll(): HogwartsMpNpc[] };
    /** Server: what every live replicated entity shares, as its manager's `getAll()` lists it. */
    interface HogwartsMpEntity {
        /** Network id, stable for the entity's lifetime. */
        readonly id: number;
        /** World position in cm. */
        readonly position: HogwartsMpVector3;
        readonly virtualWorld: number;
    }
    /** Server: every live replicated beast. */
    const BeastManager: { getAll(): HogwartsMpEntity[] };
    /** Server: every live world-object entity. */
    const WorldObjectManager: { getAll(): HogwartsMpEntity[] };
    /** Server: every live character entity. */
    const CharacterManager: { getAll(): HogwartsMpEntity[] };

    /** Server `World.hogwartsExpress`: the train every client draws at one spot; positions are a t from 0 to 1 or a stop id. */
    interface HogwartsMpHogwartsExpress {
        /** Metres of track from t = 0 to t = 1. */
        readonly length: number;
        /** Named spots along the track, such as `hogsmeade`. */
        readonly stops: Array<{ id: string; t: number }>;
        /** Stands the train there (default 0), replacing one already out; trainSpawned follows. */
        spawn(at?: number | string): boolean;
        /** Runs it from where it is and brakes onto the spot; trainStopped follows. */
        moveTo(at: number | string, options?: { speed?: number; accel?: number; decel?: number }): boolean;
        /** Runs it off the far end of the track, where it despawns; trainEnded "end" follows. */
        depart(options?: { speed?: number; accel?: number; decel?: number }): boolean;
        /** Brakes a moving train to a stop, never past a moveTo's spot; `decel: Infinity` stops it dead. */
        halt(options?: { decel?: number }): boolean;
        /** Removes it at once; trainEnded "despawned" follows. */
        despawn(): boolean;
        /** Where it is now; `target` and `seconds` only while it moves. */
        get(): { spawned: boolean; moving: boolean; departing: boolean; t: number; speed: number; target: number | null; seconds: number | null };
    }

    /** Who spawns a family of the Overland's moonstone deposits and foragables: each client's game, nobody, or the server (`LootSpots`). */
    type HogwartsMpLootPolicy = "native" | "suppressed" | "server";

    /**
     * Server `World`'s loot policy (HogwartsMP `1.11` or newer). ArcaneMP `1.16` removed `World.suppressLoot` and
     * `World.lootSuppressed`; the game's chests, coin pouches and Knuts are refused on each client through
     * `worldLootRequest` instead.
     */
    interface HogwartsMpServerWorldLoot {
        readonly lootPolicy: { moonstones: HogwartsMpLootPolicy; foragables: HogwartsMpLootPolicy };
        /** Families left out keep their setting; false for a non-object or any other value, and nothing changes then. */
        setLootPolicy(policy: { moonstones?: HogwartsMpLootPolicy; foragables?: HogwartsMpLootPolicy }): boolean;
    }

    /** Server `Audio`'s muted Wwise events (ArcaneMP `1.16` or newer). */
    interface HogwartsMpServerAudioMuting {
        /** The Wwise events every client refuses to play, lowercased. */
        readonly mutedEvents: string[];
        /**
         * Replaces the whole list on every client, players who join later included; what the events are playing fades out,
         * and unmuting plays it again. At most 64 distinct names: throws a TypeError for a non-array or an entry that is not a
         * non-empty string, and a RangeError for more than 64, leaving the list as it was. Returns the list as applied,
         * lowercased and deduplicated.
         */
        setMutedEvents(events: string[]): string[];
    }

    /** A house whose common-room entrance the server can hold. */
    type HogwartsMpCommonRoomHouse = "Gryffindor" | "Hufflepuff" | "Ravenclaw" | "Slytherin";

    /** A common-room entrance hold: "game" leaves it to its own trigger, which opens it for its own house. */
    type HogwartsMpCommonRoomEntranceState = "game" | "open" | "closed";

    /** Server `World`'s common-room entrances (ArcaneMP `1.16` or newer). */
    interface HogwartsMpServerCommonRoomEntrances {
        /** Each house's entrance as setCommonRoomEntrance holds it on every client; "game" by default. */
        readonly commonRoomEntrances: Record<HogwartsMpCommonRoomHouse, HogwartsMpCommonRoomEntranceState>;
        /**
         * Holds a house's entrance open or closed on every client, with its own animation, sound and collision; a loaded
         * entrance follows at once and one that streams in later comes in that way. While held, `player.commonRooms` does
         * not open it; "closed" keeps out the house's own members and professors too. "game" hands it back to its trigger.
         * False for an unknown house or state, or an unavailable server.
         */
        setCommonRoomEntrance(house: HogwartsMpCommonRoomHouse, state: HogwartsMpCommonRoomEntranceState): boolean;
    }

    /** A kind of Room of Requirement station: the potting table, the potion station or the enchanting loom. */
    type HogwartsMpSanctuaryStationType = "planter" | "potionStation" | "loom";

    /** Server `Sanctuary`'s native stations (ArcaneMP `1.16` or newer). */
    interface HogwartsMpServerSanctuaryStations {
        /**
         * Whether the room's stations offer the game's own F prompt and menu; on by default. Off, no player gets them in
         * any room, and the client's `objectInteracted` does not fire on them. Plots and benches from `Herbology.place`
         * and `Brewing.place` keep theirs. `types` limits it to those kinds; every kind when left out.
         */
        setNativeStations(enabled: boolean, types?: HogwartsMpSanctuaryStationType[]): void;
    }

    /** Client: one of the game's own loot actors, as `worldLootRequest` asks about it (ArcaneMP `1.16` or newer). */
    interface HogwartsMpWorldLootInfo {
        /** A coin pouch ("Search Pouch") is `pouch`, a loose Knut stack `coins`, any other item pickup lying in the world `item`. */
        kind: "chest" | "pouch" | "coins" | "foragable" | "moonstone" | "item";
        /** The actor's name, stable while it stays loaded. */
        actor: string;
        class: string;
        /** What a pickup grants ("Knuts" for coins); empty for chests and moonstones. */
        item: string;
        /** How many of `item` a pickup grants; 0 when unknown. */
        count: number;
        position: HogwartsMpVector3;
    }

    /** Client `Blips.waypoint()`: the local player's map waypoint in world cm; `target` is the map icon's beacon name, null on open ground. */
    interface HogwartsMpWaypoint {
        readonly x: number;
        readonly y: number;
        readonly z: number;
        readonly target: string | null;
    }

    /** A player asking to join, handed to `playerConnecting`; every field but `ticket` and `accountId` is client-reported. */
    interface HogwartsMpPendingConnection {
        /** The host's account ID, signed with that account's key; absent on hosts that do not supply it. */
        readonly accountId?: string;
        readonly nickname: string;
        readonly steamId: string;
        readonly epicId: string;
        readonly discordId: string;
        readonly hardwareId: string;
        /** The `ticket` of the `hogwartsmp://` link the client was launched with, or `""`. Empty on every join before HogwartsMP 1.11. */
        readonly ticket: string;
        readonly ip: string;
        /** Turns the player away before they take a slot. */
        reject(reason?: string): void;
    }

    interface HogwartsMpEvents {
        /** A join, before the player takes a slot; a handler may return a Promise. */
        on(eventName: "playerConnecting", listener: (connection: HogwartsMpPendingConnection) => unknown): void;
        on(eventName: "chatCommand", listener: (player: HogwartsMpPlayer, message: string, command: string, args: string[]) => unknown): void;
        /** Client: the local player placed, moved or removed their map waypoint. */
        on(eventName: "waypointChanged", listener: (waypoint: HogwartsMpWaypoint | null, previous: HogwartsMpWaypoint | null) => unknown): void;
        /** Client: the game wrote a collection item's state; not raised by `FieldGuide.restore` or a save load. */
        on(eventName: "fieldGuideCollectionChanged", listener: (item: HogwartsMpFieldGuideCollectionItem) => unknown): void;
        /** Client: a challenge record changed, at most once per record per frame; not raised by a restore. */
        on(eventName: "fieldGuideChallengeChanged", listener: (challenge: HogwartsMpFieldGuideChallenge) => unknown): void;
        on(eventName: "playerConnect" | "playerDisconnect" | "worldReady", listener: (player: HogwartsMpPlayer) => unknown): void;
        on(eventName: "playerInventoryUpdated", listener: (player: HogwartsMpPlayer, rows: unknown, revision: number) => unknown): void;
        on(eventName: "playerGearChanged", listener: (player: HogwartsMpPlayer) => unknown): void;
        on(eventName: "playerAppearanceChanged", listener: (player: HogwartsMpPlayer, look: HogwartsMpLook, revision: number) => unknown): void;
        on(eventName: "playerTeleportComplete", listener: (player: HogwartsMpPlayer, requestId: number, status: number, completion: HogwartsMpTeleportCompletion) => unknown): void;
        on(eventName: "playerMapTravelComplete", listener: (player: HogwartsMpPlayer, requestId: number, status: number, completion: HogwartsMpMapTravelCompletion) => unknown): void;
        on(eventName: "playerHoldEnded", listener: (player: HogwartsMpPlayer, owner: string, reason: string) => unknown): void;
        /** A player stopped riding a world object (`player.attachTo`); with "objectDestroyed" the object is already gone. ArcaneMP 1.17 or newer. */
        on(eventName: "playerDetached", listener: (player: HogwartsMpPlayer, object: HogwartsMpEntity, reason: "script" | "objectDestroyed" | "disconnect" | "death" | "teleport") => unknown): void;
        /** A key or Alohomora the player's client refused: on a lock the server holds (`selector`), or one only their policy locks (`selector` empty). */
        on(eventName: "doorUnlockRequest", listener: (player: HogwartsMpPlayer, door: { selector: string; name: string; id: string }) => unknown): void;
        /**
         * ArcaneMP `1.17` or newer: a player solved an Arithmancy door in their own game and it opened there only.
         * `name` may match several placements, `path` this one alone. Client-reported.
         */
        on(eventName: "gateSolved", listener: (player: HogwartsMpPlayer, gate: { name: string; path: string }) => unknown): void;
        on(eventName: "playerMoveEnded", listener: (player: HogwartsMpPlayer, owner: string, reason: HogwartsMpPlayerMoveEnd) => unknown): void;
        /** An NPC's path reached `waypoints[index]`, before its wait; `lap` counts completed laps. */
        on(eventName: "npcWaypoint", listener: (npc: HogwartsMpNpc, index: number, lap: number) => unknown): void;
        /** An NPC's path or follow ended; "replaced" is raised before the new path's events. */
        on(eventName: "npcMoveEnded", listener: (npc: HogwartsMpNpc, reason: "arrived" | "stopped" | "replaced" | "unreachable" | "targetGone") => unknown): void;
        /**
         * A player's game reported their death. `killerNpcId` (ArcaneMP 1.18 or newer; absent before) is the server NPC
         * whose hit within the last 10 seconds killed them, null for any other death. Client-reported.
         */
        on(eventName: "playerDied", listener: (player: HogwartsMpPlayer, killerNpcId?: number | null) => unknown): void;
        /** A server NPC's hit cost a player `amount` health (ArcaneMP 1.18 or newer). Client-reported. */
        on(eventName: "playerDamaged", listener: (player: HogwartsMpPlayer, amount: number, npcId: number, enemyId: string) => unknown): void;
        /** A player's spell struck a server NPC; `damage` is the caster's game's price for it (ArcaneMP 1.18 or newer). Client-reported. */
        on(eventName: "npcSpellHit", listener: (casterId: number, npcId: number, spell: string, damage: number) => unknown): void;
        /** Client: the local player's anchor ended, the frame after; `reason` is "script" for a `releaseAnchor`. */
        on(eventName: "anchorReleased", listener: (reason: string, at: HogwartsMpVector3) => unknown): void;
        /**
         * Client (ArcaneMP `1.17` or newer): the local player landed after a jump or a fall; `fallCm` is the drop from the
         * highest point. Never while mounted, on a broom or in an animal form.
         */
        on(eventName: "localLanded", listener: (info: { fallCm: number }) => unknown): void;
        on(eventName: "playerLocationChanged", listener: (player: HogwartsMpPlayer, current: HogwartsMpPlayerLocation | null, previous: HogwartsMpPlayerLocation | null) => unknown): void;
        /** A player's own map pick, held until every handler has run; one returning `false` refuses it. */
        on(eventName: "playerFastTravelRequest", listener: (player: HogwartsMpPlayer, request: { destinationId: string; from: "map" }) => boolean | void): void;
        /** A Floo flame the player's own game lit as they found it; not for setFastTravelUnlocked or the flames lit at world load. Client-reported. */
        on(eventName: "playerFastTravelUnlocked", listener: (player: HogwartsMpPlayer, unlock: { destinationId: string }) => unknown): void;
        /** The player's game wrote a row of its misc save data; not for the rows setSaveData writes. Client-reported. ArcaneMP 1.18 or newer. */
        on(eventName: "playerSaveDataWritten", listener: (player: HogwartsMpPlayer, owner: string, name: string, value: string) => unknown): void;
        /** The player's game counts a beacon as completed, including ones already done when their world loaded; not for beacons setBeaconComplete holds. Client-reported. ArcaneMP 1.18 or newer. */
        on(eventName: "playerBeaconCompleted", listener: (player: HogwartsMpPlayer, name: string) => unknown): void;
        on(eventName: "resourceStop", listener: (name?: string) => unknown): void;
        on(eventName: "pvpDefeat", listener: (victim: HogwartsMpPlayer, killer: HogwartsMpPlayer, kind: "death" | "kneel") => unknown): void;
        on(eventName: "pvpRulesChanged", listener: (rules: HogwartsMpPvpRules) => unknown): void;
        /** A wand link ended; `winner` is the player a script ended it in favour of, null for every other reason. */
        on(eventName: "wandLinkEnded", listener: (link: HogwartsMpWandLink, winner: HogwartsMpPlayer | null, reason: "ended" | "cancelled" | "playerLeft" | "playerDied") => unknown): void;
        /** A server-defined spell's cast, by id; reported by the caster's client and rate-limited to 4 a second. */
        on(eventName: "playerSpellCast", listener: (player: HogwartsMpPlayer, spell: string, cast: HogwartsMpSpellCastInfo) => unknown): void;
        /** Client: a lesson this resource started ended. */
        on(eventName: "spellLearningFinished", listener: (result: HogwartsMpSpellLearningResult) => unknown): void;
        /**
         * Client (ArcaneMP `1.16` or newer): may this client collect one of the game's own loot actors? A handler returning
         * false refuses it: no prompt, and the interact button does nothing on it. The answer holds until `WorldLoot.refresh()`.
         */
        on(eventName: "worldLootRequest", listener: (loot: HogwartsMpWorldLootInfo) => boolean | void): void;
        /** Client (ArcaneMP `1.18` or newer): a key this resource defined with `Keybinds.define`, pressed or let go. */
        on(eventName: "keybindPressed" | "keybindReleased", listener: (id: string) => unknown): void;
        /** Client (ArcaneMP `1.18` or newer): the local player picked a defined slot of the emote wheel. */
        on(eventName: "emoteWheelSlotSelected", listener: (selection: HogwartsMpEmoteWheelSelection) => unknown): void;
        on<TArgs extends unknown[]>(eventName: string, listener: (...args: TArgs) => unknown): void;
        onClient<TArgs extends unknown[]>(eventName: string, listener: (player: HogwartsMpPlayer, ...args: TArgs) => unknown): void;
        emit(eventName: string, ...args: unknown[]): unknown;
        emitServer(eventName: string, ...args: unknown[]): unknown;
        emitAllClients(eventName: string, payload?: unknown): void;
    }

    const Events: HogwartsMpEvents;
    interface HogwartsMpProgressionSetPointsOptions {
        preserveTalentPoints?: boolean;
        source?: string;
        detail?: string;
    }
    interface HogwartsMpProgressionSetPointsResult {
        accepted: boolean;
        requested: number;
        target: number;
        clamped: boolean;
        changed: boolean;
        level: number;
        points: number;
        talentPoints: number;
    }
    const Progression: {
        getLevel(): number;
        getPoints(): number;
        setLevel(level: number): boolean;
        addExperience(points: number, source?: string, detail?: string): boolean;
        setPoints(points: number, options?: HogwartsMpProgressionSetPointsOptions): HogwartsMpProgressionSetPointsResult | null;
        getLevelBounds(level: number): { start: number; end: number } | null;
    };
    interface HogwartsMpTalentEntry {
        id: string;
        type: string;
        category: string;
        ability: string;
        level: number;
        levelRequirement: number;
        lockId: string;
        prerequisite: string;
        state: "unavailable" | "available" | "purchased" | "upgradeUnavailable";
    }
    const Talents: {
        available(): boolean;
        list(category?: string): HogwartsMpTalentEntry[] | null;
        getPoints(): number;
        addPoints(amount: number): boolean;
        getState(id: string): HogwartsMpTalentEntry["state"] | null;
        has(id: string): boolean;
        getLevel(id: string): number;
        purchase(id: string): boolean;
        upgrade(id: string): boolean;
        setLevel(id: string, level?: number): boolean;
        grant(id: string): boolean;
        abilityTags(): string[];
        remove(id: string): boolean;
        refund(id: string): boolean;
        reset(category?: string): boolean;
    };
    /** Client `FieldGuide`: one collection entry (a page, trait, beast...) in the game's own ids. */
    interface HogwartsMpFieldGuideCollectionItem {
        id: string;
        category: string;
        subcategory: string;
        state: "Unknown" | "Known" | "Obtained";
        updated: number;
    }
    /** Client `FieldGuide`: one challenge tier, homework or acknowledgement record. */
    interface HogwartsMpFieldGuideChallenge {
        id: string;
        instances: number;
        goal: number;
        complete: boolean;
        counted: string[];
        unclaimedRewards: number;
    }
    /** What `FieldGuide.snapshot()` returns and `restore` takes back. */
    interface HogwartsMpFieldGuideSnapshot {
        version: 1;
        collections: HogwartsMpFieldGuideCollectionItem[];
        challenges: HogwartsMpFieldGuideChallenge[];
        locks: Array<{ id: string; unlocked: boolean }>;
        pages: {
            investigated: Array<{ id: string; count: number }>;
            beacons: Array<{ id: string; state: number }>;
            keys: Array<{ name: string; value: string }>;
        };
    }
    interface HogwartsMpFieldGuideRestoreResult {
        ok: boolean;
        /** Why the snapshot was refused or a write failed. */
        reason?: string;
        /** Readback differences, at most 50. */
        mismatches: string[];
        /** The world was already loaded: page actors and map icons follow on the next map load. */
        needsTravel: boolean;
    }
    /** Client: the local character's Field Guide collections and challenges; absent on a host without it. */
    const FieldGuide: {
        ready(): boolean;
        snapshot(): HogwartsMpFieldGuideSnapshot | null;
        /** Absolute, the way a save load is: nothing is collected, paid or granted again; `null` resets the character. */
        restore(snapshot: HogwartsMpFieldGuideSnapshot | null): HogwartsMpFieldGuideRestoreResult;
    };
    interface HogwartsMpPvpHit {
        casterId: number;
        victimId: number;
        spellId: number;
        spell: string;
        damage: number;
        duration: number;
        minHp?: number;
        dotSeconds?: number;
        defeat?: "death" | "kneel";
        victimHp?: number;
        victimMax?: number;
    }
    type HogwartsMpPvpDecision = void | boolean | number | { allow?: boolean; damage?: number; duration?: number; minHp?: number };
    interface HogwartsMpPvpRules {
        enabled: boolean;
        who: "none" | "flagged" | "teams" | "everyone";
        aim: "lock" | "skillshot";
        defeat: "death" | "kneel";
        friendlyFire: boolean;
        /** `"crosshair"` (HogwartsMP 1.11 or newer) also lets the curses hit a hostile skill-shot player under the crosshair while no lock is held. */
        curses: "on" | "off" | "crosshair";
        kneelHp: number;
        flagCombatLockSeconds: number;
        spawnProtectionSeconds: number;
        damageScale: number;
        /** How long a kneel defeat keeps the player down (default 4); 0 holds it until `player.endKneel`. Absent on an older host. */
        kneelSeconds?: number;
    }
    interface HogwartsMpPvpRelation {
        hostile: boolean;
        aim: "lock" | "skillshot";
        defeat: "death" | "kneel";
        reason: string;
    }
    /** Server and client builtins share the global; the server owns who may hurt whom. */
    const Pvp: {
        configure(patch: Partial<HogwartsMpPvpRules>): HogwartsMpPvpRules;
        getRules(): HogwartsMpPvpRules;
        setPair(a: HogwartsMpPlayer | number, b: HogwartsMpPlayer | number, options?: { hostile?: boolean; aim?: "lock" | "skillshot"; defeat?: "death" | "kneel" } | null): boolean;
        relation(a: HogwartsMpPlayer | number, b?: HogwartsMpPlayer | number): HogwartsMpPvpRelation | null;
        setPolicy(fn?: ((hit: HogwartsMpPvpHit) => HogwartsMpPvpDecision) | null): boolean;
        setSpellDamage(spell: string, damage?: number | null): boolean;
        getVitals(playerId: number): { hp: number; max: number; level: number; ageMs: number } | null;
        /** Client: the opponent health meter. */
        showMeter(playerId?: number | "auto" | null): string;
    };
    /** Starting state for `WandLink.start`. */
    interface HogwartsMpWandLinkStartOptions {
        /** Where the clash point starts: 0 at the first player's wand, 1 at the second's. Default 0.5. */
        ratio?: number;
        /** Farthest the two may stand apart, in world units. Default 4000 (40 m). */
        maxDistance?: number;
    }
    /** Server: two players' beams locked in the game's own wand link; the script runs the contest through `push` and decides it with `end`. */
    interface HogwartsMpWandLink {
        readonly id: number;
        /** The clash point: 0 at playerA's wand, 1 at playerB's, so it rises while playerA is winning. Clamped to [0, 1]. */
        ratio: number;
        /** True until `end()` or a member leaves or dies. */
        readonly active: boolean;
        /** True once the beams have met, about 3.7 s after `start()`. */
        readonly connected: boolean;
        readonly playerA: HogwartsMpPlayer | null;
        readonly playerB: HogwartsMpPlayer | null;
        readonly winner: HogwartsMpPlayer | null;
        /** Moves the clash point toward that member's opponent; the new ratio, or null when inactive or not a member. */
        push(player: HogwartsMpPlayer, amount: number): number | null;
        /** With a winner the beam surges into the loser; omitted or null cancels. False when already ended or the winner is no member. Raises wandLinkEnded. */
        end(winner?: HogwartsMpPlayer | null): boolean;
    }
    /** Server: the game's wand link (HogwartsMP 1.9 or newer; absent before). */
    const WandLink: {
        /** Throws when they cannot link: not connected, dead, mounted, already linked, in different worlds, or not 1.5 m to maxDistance apart. */
        start(a: HogwartsMpPlayer, b: HogwartsMpPlayer, options?: HogwartsMpWandLinkStartOptions): HogwartsMpWandLink;
        of(player: HogwartsMpPlayer): HogwartsMpWandLink | null;
    };
    const InventoryCatalog: HogwartsMpInventoryCatalog;
    interface HogwartsMpPortraitCaptureOptions {
        subjectId?: number;
        look?: HogwartsMpLook | string;
        transmog?: string;
        framing?: "face" | "bust" | "waist" | "body";
        pose?: string;
        name?: string;
        gaze?: boolean;
        matte?: boolean;
        size?: number;
    }
    const Portrait: {
        capture(options: HogwartsMpPortraitCaptureOptions): boolean;
        busy(): boolean;
        result(): string;
        lastImage(maxBytes?: number): string;
    };
    /** Client: the game's own world loot (ArcaneMP `1.16` or newer); see `worldLootRequest`. */
    const WorldLoot: {
        /** Raises `worldLootRequest` again for every loaded loot actor on the next frame. */
        refresh(): void;
    };
    const Exports: {
        register<T>(name: string, value: T): void;
    };
    const ExecutionEnvironment: {
        /** The HogwartsMP release, such as `"1.10.0"`. */
        readonly modVersion: string;
    };
    const Imports: {
        get(name: "hmp-lib"): import("../resources/hmp-lib/types").HmpLibServer<HogwartsMpPlayer>;
        get(name: "hmp-mysql"): import("../resources/hmp-mysql/types").HmpMySQL;
        get(name: "hmp-core"): import("../resources/hmp-core/types").HmpCore<HogwartsMpPlayer>;
        get(name: "hmp-characters"): import("../resources/hmp-characters/types").HmpCharacters<HogwartsMpPlayer>;
        get(name: "hmp-houses"): import("../resources/hmp-houses/types").HmpHouses<HogwartsMpPlayer>;
        get(name: "hmp-ui"): import("../resources/hmp-ui/types").HmpUiServer<HogwartsMpPlayer>;
        get(name: "hmp-inventory"): import("../resources/hmp-inventory/types").HmpInventory<HogwartsMpPlayer>;
        get(name: "hmp-interact"): import("../resources/hmp-interact/types").HmpInteractServer<HogwartsMpPlayer>;
        get(name: "hmp-shops"): import("../resources/hmp-shops/types").HmpShops<HogwartsMpPlayer>;
        get(name: "hmp-banking"): import("../resources/hmp-banking/types").HmpBanking<HogwartsMpPlayer>;
        get(name: "hmp-jobs"): import("../resources/hmp-jobs/types").HmpJobs<HogwartsMpPlayer>;
        get(name: "hmp-business"): import("../resources/hmp-business/types").HmpBusinesses<HogwartsMpPlayer>;
        get(name: "hmp-admin"): import("../resources/hmp-admin/types").HmpAdmin<HogwartsMpPlayer>;
        get(name: "hmp-audio"): import("../resources/hmp-audio/types").HmpAudioServer<HogwartsMpPlayer>;
        get(name: "hmp-blips"): import("../resources/hmp-blips/types").HmpBlipsServer<HogwartsMpPlayer>;
        get(name: "hmp-spells"): import("../resources/hmp-spells/types").HmpSpellsServer<HogwartsMpPlayer>;
        get(name: "hmp-world"): import("../resources/hmp-world/types").HmpWorld<HogwartsMpPlayer>;
        get(name: "hmp-express"): import("../resources/hmp-express/types").HmpExpressServer;
        get(name: "hmp-activities"): import("../resources/hmp-activities/types").HmpActivities<HogwartsMpPlayer>;
        get(name: "hmp-pvp"): import("../resources/hmp-pvp/types").HmpPvp<HogwartsMpPlayer>;
        get(name: "hmp-duels"): import("../resources/hmp-duels/types").HmpDuels<HogwartsMpPlayer>;
        get(name: "hmp-npcs"): import("../resources/hmp-npcs/types").HmpNpcs;
        get(name: "hmp-beasts"): import("../resources/hmp-beasts/types").HmpBeastsServer<HogwartsMpPlayer>;
        get<T = unknown>(name: string): T;
    };
    const PlayerManager: {
        getAll(): HogwartsMpPlayer[];
        getById(id: number): HogwartsMpPlayer | null;
    };
    interface HogwartsMpChatOptions {
        author?: string;
        /** Packed 0xRRGGBBAA. */
        color?: number;
    }
    /** Server only. */
    const Chat: {
        sendToAll(text: string, options?: HogwartsMpChatOptions): void;
        sendToPlayer(player: HogwartsMpPlayer, text: string, options?: HogwartsMpChatOptions): void;
    };
    const Web: {
        createView(url: string, options?: { width?: number; height?: number; x?: number; y?: number; zIndex?: number; visible?: boolean; focus?: boolean }): number;
        destroyView(view: number): boolean;
        on(view: number, eventName: string, listener: (payload?: unknown) => unknown): void;
        off(view: number, eventName: string, listener: (payload?: unknown) => unknown): void;
        emit(view: number, eventName: string, payload?: unknown): boolean;
        showView(view: number): boolean;
        hideView(view: number): boolean;
        focusView(view: number): boolean;
        isViewVisible(view: number): boolean;
        loadURL(view: number, url: string): boolean;
        resizeView(view: number, width: number, height: number): boolean;
        setViewPosition(view: number, x: number, y: number): boolean;
        getScreenSize(): { width: number; height: number };
    };
    const Game: {
        lockControls(locked: boolean): void;
        areControlsLocked(): boolean;
        notify(message: string): void;
        /**
         * Takes a key the game uses away from it, so a `Key.bind` handler sees its presses and the game does not; one hold
         * per resource and key, dropped when the resource stops and on disconnect. ArcaneMP `1.16` or newer.
         */
        setKeySwallowed?(key: string, swallowed: boolean): void;
        /**
         * Puts plain text (at most 65536 characters) on the player's clipboard. False when it could not be written:
         * another program holds it open, or there is no game window yet. ArcaneMP `1.18` or newer.
         */
        setClipboard?(text: string): boolean;
    };
    const Key: {
        bind(key: string, state: "down" | "up" | "both", handler: (key: string, state: "down" | "up") => void): boolean;
        bind(key: string, handler: (key: string, state: "down" | "up") => void): boolean;
        unbind(key: string, state?: "down" | "up" | "both", handler?: (key: string, state: "down" | "up") => void): boolean;
        isDown(key: string): boolean;
        /** The current keyboard layout's label for a physical key, as `bind` names it (uppercase text or a name such as Enter). Throws for an unknown key. */
        getLabel(key: string): string;
    };
    /**
     * Client (ArcaneMP `1.18` or newer): keys a resource offers on the game's Controls page, where the player rebinds them.
     * `keybindPressed`/`keybindReleased` name the id and reach only the resource that defined it; a rebind raises nothing.
     */
    const Keybinds: {
        /** Defines or redefines a row; `key` is the default, and the player's pick wins. Throws for escape, f9, f12, f13-f24, the wheel, a field over 64 bytes or a 257th keybind. */
        define(id: string, options: { label: string; category: string; key: string }): void;
        undefine(id: string): void;
        /** The key that fires it now, named as `Key.bind` names keys; null when it sits on nothing `Key.bind` can name. Throws for an id this resource has not defined. */
        getKey(id: string): string | null;
    };
    /** Client: one slot of the emote wheel. Without `animation`, picking it only raises `emoteWheelSlotSelected`. */
    interface HogwartsMpEmoteWheelSlotDefinition {
        /** Shown under the wheel while the slot is highlighted, up to 64 characters. */
        name: string;
        /** Up to 256 characters. */
        description?: string;
        /** A row of the game's icon table (UI_DT_Icons); another name is refused as `unknown-icon`. */
        icon?: string;
    }
    /** Client: a slot the local player picked. */
    interface HogwartsMpEmoteWheelSelection {
        readonly slot: number;
        readonly name: string;
        /** Whether the slot's animation started. */
        readonly played: boolean;
    }
    /**
     * Client (ArcaneMP `1.18` or newer): eight slots on the game's own radial wheel, 0 at the top, then clockwise.
     * Open it on a key's press and close it on its release, as the game does.
     */
    const EmoteWheel: {
        /** Fills or replaces a slot, whoever defined it; takes effect the next time the wheel opens, gone when the resource stops. */
        define(slot: number, definition: HogwartsMpEmoteWheelSlotDefinition): { readonly ok: boolean; readonly reason: string | null };
        /** Empties a slot this resource defined; false otherwise. */
        undefine(slot: number): boolean;
        /** The defined slots, every resource's. */
        list(): Array<{ readonly slot: number; readonly name: string; readonly resource: string }>;
        /** False when it is open already, without a pawn, or while the game's own item wheel is up. */
        open(): boolean;
        /** Hides it and, selecting (the default), picks the highlighted slot; the slot picked, or null. */
        close(options?: { select?: boolean }): number | null;
        isOpen(): boolean;
    };
    const Hud: {
        showPrompt(key: string, label: string, x: number, y: number, z: number): void;
        /**
         * Shows the prompt over an entity's body and follows it every frame, replacing any prompt shown; it hides itself
         * once the entity has no body here. `heightCm` is above the body's origin, 110 by default. False when this client
         * has no body of that kind and id now. ArcaneMP `1.16` or newer.
         */
        showPromptOn?(entityKind: "player" | "npc" | "beast" | "worldObject" | "character", networkId: number, key: string, label: string, heightCm?: number): boolean;
        hidePrompt(): void;
    };
    interface HogwartsMpGearItem {
        readonly itemId: string;
        readonly variation: string;
        readonly slot: string;
        readonly equipped: boolean;
    }

    const LocalPlayer: {
        getPosition(): HogwartsMpVector3 | null;
        setPosition(x: number, y: number, z: number): boolean;
        setCollision(enabled: boolean): boolean;
        /** Shows or hides the local body, wand and held prop on this screen only. Holds through respawns and travel. */
        setVisibility(visible: boolean): boolean;
        /** The name `setVisibility` has from ArcaneMP `1.16`, which deprecates the old one. */
        setVisible?(visible: boolean): boolean;
        /** Whether the local player is off the ground in a jump or a fall; false while mounted, on a broom or in an animal form. ArcaneMP `1.17` or newer. */
        isInAir?(): boolean;
        clearVelocity(): boolean;
        /** Skips the next landing's fall damage and measures a fall from here, as the game does after a teleport past 1 m. */
        resetFall(): boolean;
        /**
         * Seats the player exactly on a floor-level point, held there with collision on until released; `false` while it cannot.
         * `seated: true` also refuses the player's spells and Protego until the anchor ends (ArcaneMP `1.16` or newer).
         */
        anchor(at: { x: number; y: number; z: number; yaw?: number; camera?: boolean; seated?: boolean }): boolean;
        /** Ends an anchor, standing up at a floor-level `exit` or in place; `anchorReleased` follows. */
        releaseAnchor(exit?: { x: number; y: number; z: number; yaw?: number }): boolean;
        /** Plays an AnimSequence on the local body, replicated as state; `loop: false, hold: true` holds its last frame, `""` clears it. */
        playClip(clipPath?: string, options?: { loop?: boolean; hold?: boolean; rate?: number }): boolean;
        /** Freezes movement and actions through the game's own suppressor; camera look stays. `null` without a pawn. */
        stopPlayerInput(): boolean | null;
        restorePlayerInput(): boolean | null;
        /** `false` takes this resource's hold on jumping, `true` gives it back; jump stays off while any resource holds. */
        setJumpEnabled(enabled: boolean): void;
        /** False while any resource holds jump off. */
        isJumpEnabled(): boolean;
        /** As `setJumpEnabled`, for sprinting; a sprint already running stops. */
        setSprintEnabled(enabled: boolean): void;
        isSprintEnabled(): boolean;
        /** As `setJumpEnabled`, for dodging: the roll, the combat dodge and the Swift dash. Absent before HogwartsMP 1.11. */
        setDodgeEnabled?(enabled: boolean): void;
        /**
         * As `setJumpEnabled`, for casting: the cast button and the spell buttons do nothing, wand drawn or stowed. Aim and
         * Protego have locks of their own. ArcaneMP `1.16` or newer.
         */
        setCastingEnabled?(enabled: boolean): void;
        /** As `setJumpEnabled`, for aim mode: the aim button does nothing and an aim already up ends. ArcaneMP `1.16` or newer. */
        setAimEnabled?(enabled: boolean): void;
        getRotation(): { pitch: number; yaw: number; roll: number } | null;
        getControlRotation(): { pitch: number; yaw: number; roll: number } | null;
        /** Equippable gear slots from the game's GearSlotTypes table; empty until the GearManager is up. */
        gearSlots(): string[];
        /** What the local player wears, keyed by slot, null per empty slot. null if the GearManager isn't up. */
        equippedGear(): Record<string, HogwartsMpGearItem | null> | null;
        /** Owned gear fitting one slot, each flagged if worn. null for an unknown slot or no GearManager. */
        availableGear(slot: string): HogwartsMpGearItem[] | null;
        stateInfo: {
            setInvulnerableToDamage(invulnerable: boolean): boolean;
        };
    };
    const WorldObject: {
        create(key: string, model: string | number, options: {
            x?: number;
            y?: number;
            z?: number;
            pitch?: number;
            yaw?: number;
            roll?: number;
            scale?: number;
            collision?: boolean;
            promptText?: string;
            promptHeight?: number;
            promptRange?: number;
            /** Interest radius in cm, 100-200000: only players this close receive the object. Default 50000. */
            streamRange?: number;
            /** Client cull distance in cm; 0 never culls. Omitted, a mesh never culls. */
            drawDistance?: number;
            /** A looped animation for a skeletal mesh, on the mesh's own skeleton. */
            animation?: string;
            /** A material on every slot of the mesh. */
            material?: string;
            /** An effect each client plays where the object appears, when it streams in within half a second of creation. */
            startFx?: string;
        }): unknown;
        destroy(key: string): boolean;
    };
    /** A server-placed character; its clip, wand and prop are HogwartsMP 1.11 or newer, and absent on an older host. */
    interface HogwartsMpCharacter {
        /** Loops (by default) an AnimSequence for the human skeleton on every client; throws on a body `canPlayClip` refuses. */
        playClip?(clipPath: string, options?: { loop?: boolean; hold?: boolean; rate?: number }): boolean;
        /** Shows the plain base wand, or a `DT_CustomWandStyle` row, in its right hand; throws on a body `canHoldWand` refuses. */
        setWand?(shown: boolean, style?: string): void;
        /** Attaches a mesh to a socket of its body (default "WandSocket"), replacing the prop it held. */
        equipProp?(path: string, options?: {
            socket?: string;
            offset?: { pitch?: number; yaw?: number; roll?: number; x?: number; y?: number; z?: number; scale?: number };
        }): void;
    }
    const Character: {
        create(key: string, characterId: string, options: {
            x?: number;
            y?: number;
            z?: number;
            yaw?: number;
            scale?: number;
            label?: string;
            promptText?: string;
            promptHeight?: number;
            promptRange?: number;
            /** A look a human id's body wears instead of its own; throws on one `player.setLook` would refuse. An older host ignores it. */
            look?: HogwartsMpLook | string;
        }): HogwartsMpCharacter | undefined;
        destroy(key: string): boolean;
        isAllowed(characterId: string): boolean;
        /** HogwartsMP 1.11 or newer. */
        canPlayClip?(characterId: string): boolean;
        /** HogwartsMP 1.11 or newer. */
        canHoldWand?(characterId: string): boolean;
    };
    const Creator: {
        getCapabilities(): HogwartsMpCreatorCapabilities;
        begin(options?: { preserveCurrent?: boolean }): boolean;
        commit(): boolean;
        cancel(): boolean;
        getSchema(): HogwartsMpCreatorSchema | null;
        getState(): HogwartsMpCreatorState | null;
        applyPatch(patch: Record<string, string>): number;
        setVoice(voice: { tone?: number; pitch?: number }): boolean;
        /**
         * Creator API 9 (`voicePreview`): says the game creator's voice sample in the voice and pitch set now, cutting off
         * one still playing. Requires an active session.
         */
        previewVoice?(): boolean;
        setName(first: string, last?: string): boolean;
        exportLook(): HogwartsMpLook | null;
        importLook(look: HogwartsMpLook | string): boolean;
        isActive(): boolean;
    };
    const CreatorPreview: {
        setCamera(frame: { dist?: number; height?: number; pitch?: number; fov?: number; shift?: number }): void;
        restoreCamera(): void;
        rotate(deltaYaw: number): void;
        freeze(frozen?: boolean): void;
        playIdle(abilityClassPath: string, channel?: "FullBody" | "PartialBody"): boolean;
    };
    /** A shape colour, linear 0-1 (above 1 glows); `a` defaults to 1. */
    interface HogwartsMpShapeColor { r: number; g: number; b: number; a?: number }
    interface HogwartsMpShapeOptions {
        type: "ring" | "sphere" | "box" | "cylinder" | "polygon" | "line";
        /** World cm; with `attachTo`, an offset from it. A ring's or sphere's centre, a cylinder's base. */
        center?: HogwartsMpVector3;
        radius?: number;
        /** Outline width, 0-1000. Default 8. */
        thickness?: number;
        /** Outline colour, default opaque white; `null` draws none. */
        color?: HogwartsMpShapeColor | null;
        /** Colour of what the outline encloses; default none. */
        fill?: HogwartsMpShapeColor | null;
        /** Drop the shape onto the ground below it. */
        ground?: boolean;
    }
    /** Client-only world-space shapes; keys belong to the calling resource, and its shapes go when it stops. */
    const Shapes: {
        /** Creates or replaces a shape. Throws a TypeError on a bad shape, and an Error at 1024 shapes on this client. */
        create(key: string, shape: HogwartsMpShapeOptions): boolean;
        destroy(key: string): boolean;
        /** Destroys every shape this resource made, returning how many. */
        destroyAll(): number;
    };
    /** Client: the game's own map icons. Rules and labels belong to the calling resource and go when it stops. */
    const MapIcons: {
        /** Hides a category, or else an icon id, on the map and the minimap; `false` lifts this resource's rule. */
        setHidden(target: string, hidden: boolean): void;
        /** Retitles an icon's map tooltip; `""` hides the description, leaving it out keeps the game's. */
        setLabel(id: string, title: string, description?: string | null): void;
        /** Drops every hide rule and label this resource set. */
        reset(): void;
    };
    const Camera: {
        capture(): {
            position: HogwartsMpVector3;
            rotation: { pitch: number; yaw: number; roll: number };
        } | null;
        fade(options: { from: number; to: number; duration: number; hold: boolean; fadeAudio: boolean }): void;
        stopFade(): void;
    };
    /** Client: font families world text (a TextLabel's `font`) draws in, from TTF or OTF files a resource ships. HogwartsMP 1.14 or newer. */
    const Fonts: {
        /** Names a family after files inside this resource; throws for a missing, WOFF/WOFF2 or non-font file. */
        register(family: string, faces: string | { regular: string; bold?: string; italic?: string; boldItalic?: string }): void;
    };
    /** What server `Spells.define` takes: a missing stat or part keeps the base spell's, an unknown key throws. */
    interface HogwartsMpSpellDefinitionInput {
        id: string;
        base: string;
        name?: string;
        description?: string;
        icon?: string;
        incantation?: string;
        /** `outOfCombatCooldownRate` is ArcaneMP `1.18` or newer. */
        stats?: Partial<Record<"damage" | "objectDamage" | "cooldown" | "range" | "projectileSpeed" | "projectileGravity" | "duration" | "playerDuration" | "chargeTime" | "impulse" | "outOfCombatCooldownRate", number>>;
        /** A player spell's name; from ArcaneMP `1.18` also `"none"` (not `cast`) or an effect's, or for `cast` an Able ability's, asset path. */
        parts?: Partial<Record<"projectile" | "onHit" | "cast" | "muzzle", string>>;
        /** ArcaneMP `1.18` or newer: false lets a Crucio, Imperius or Avada Kedavra base cast with nothing locked on. */
        needsTarget?: boolean;
        /** ArcaneMP `1.18` or newer: the spell-bar colour and spell-menu tab, nothing it does. */
        category?: "control" | "force" | "damage" | "utility" | "darkArts";
        /** ArcaneMP `1.16` or newer: a mod pak's own SpellToolRecord to run, as a plugin-rooted Package.Object path. */
        record?: string;
    }
    /** A cast's target, client-reported like aimYaw: the entity's kind and network id, or a point no entity owns. */
    interface HogwartsMpSpellCastTarget {
        readonly kind: "player" | "npc" | "worldObject" | "beast" | "character" | "point";
        /** null for a point. */
        readonly id: number | null;
        /** The entity's position as the server holds it, or the reported point. */
        readonly point: HogwartsMpVector3;
    }
    /** Where a defined spell's cast was aimed: camera yaw in degrees, and the wand tip (the caster's position past 5 m). */
    interface HogwartsMpSpellCastInfo {
        readonly aimYaw: number;
        readonly wand: HogwartsMpVector3;
        /** ArcaneMP `1.16` or newer: what the game aimed at; null for nothing, or one the host dropped (unknown, or past 80 m). */
        readonly target?: HogwartsMpSpellCastTarget | null;
    }
    /** A defined spell as the server holds it; `lock` is `Spell_<id>`, `base` and parts in the game's spelling. */
    interface HogwartsMpSpellDefinitionInfo extends Required<Pick<HogwartsMpSpellDefinitionInput, "id" | "base" | "name" | "description" | "stats" | "parts">> {
        readonly lock: string;
        readonly icon: string | null;
        readonly incantation: string | null;
        /** null for the base's rule; absent before ArcaneMP `1.18`. */
        readonly needsTarget?: boolean | null;
        /** null for the base's; absent before ArcaneMP `1.18`. */
        readonly category?: HogwartsMpSpellDefinitionInput["category"] | null;
        /** null for the base's record; absent before ArcaneMP `1.16`. */
        readonly record?: string | null;
    }
    const Spells: {
        setPolicy(lockIds: string[], bonusLoadouts?: number): void;
        loadout(loadoutIndex?: number): { index: number; current: number; slots: Array<string | null> } | null;
        setLoadoutSlot(slot: number, spellName: string | null, loadoutIndex?: number, emitAssignmentEvent?: boolean): boolean;
        cast(slot: number): { accepted: boolean; slot: number; spellName: string | null; reason: string | null };
        /** Server: adds or replaces a spell running a player spell's class, on every client now and later. Throws on a bad definition or a full table: 32, 128 from ArcaneMP `1.17`. */
        define(definition: HogwartsMpSpellDefinitionInput): HogwartsMpSpellDefinitionInfo;
        /** Server: removes a defined spell for later joiners; connected clients keep it until they reconnect. */
        remove(id: string): boolean;
        /** Server: one defined spell by id, case-blind. */
        get(id: string): HogwartsMpSpellDefinitionInfo | null;
        list(): HogwartsMpSpellDefinitionInfo[];
    };
    /** Client: how a lesson ended, delivered only to the resource that started it. */
    interface HogwartsMpSpellLearningResult {
        readonly requestId: number;
        readonly spell: string;
        readonly status: "completed" | "cancelled" | "failed";
        readonly reason: string | null;
    }
    /**
     * Client (ArcaneMP `1.16` or newer): spoken incantations from a fixed list, heard on the voice chat's microphone.
     * Nothing is cast; the `incantation` event names an id this resource listens for, and is the client's claim.
     */
    const Speech: {
        /** Replaces this resource's list; throws a TypeError for an id `incantations()` does not list. */
        listen(ids: string[]): void;
        stop(): void;
        /** The speech model is installed and loaded, and the voice chat microphone is open. */
        isAvailable(): boolean;
        /** Every id this client can hear: the spell's gameplay name, as `Spells.loadout()` names it. */
        incantations(): string[];
    };
    /** Client: the game's spell lesson, run on this client only; it grants nothing. */
    const SpellLearning: {
        /** A stock lesson or an id this resource defined; one lesson runs client-wide, and a refusal says why. */
        start(spell: string): { readonly started: boolean; readonly requestId: number | null; readonly reason: string | null };
        cancel(requestId: number): boolean;
        /** Adds or replaces one of this resource's lessons (a title, then a stock look, a path, checkpoints...), gone when it stops. */
        define(id: string, lesson: { title: string; [key: string]: unknown }): { readonly ok: boolean; readonly reason: string | null };
        /** False when this resource has no such lesson, or it is running. */
        undefine(id: string): boolean;
        lessons(): string[];
    };
}
