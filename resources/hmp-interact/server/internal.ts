import type { HmpCore } from "../../hmp-core/types";
import type { HmpInventory } from "../../hmp-inventory/types";
import type { HmpUiServer } from "../../hmp-ui/types";
import type {
    HmpInteractPlayer,
    HmpInteractServer,
    HmpInteractionCharacterProp,
    HmpInteractionDefinition,
    HmpInteractionEntityKind,
    HmpInteractVector3,
} from "../types";

/** Every text this resource shows a player itself. */
export interface InteractMessages {
    /** The prompt while seated. */
    standUp: string;
    seatTaken: string;
    /** An `exclusive` interaction someone else is running. */
    inUse: string;
    /** Takes {seconds}. */
    cooldown: string;
    characterRequired: string;
    groupRequired: string;
    /** Takes {amount} and {item}. */
    itemRequired: string;
    /** `requirements.allow` refused without a reason of its own. */
    unavailable: string;
    /** The handler threw. */
    failed: string;
}

export interface InteractConfig {
    /** Registers the closed-test command that toggles a player's zone outlines. */
    enableCommands: boolean;
    command: string;
    /** Interactions that follow a moving entity; off, they register but never prompt or run. */
    entityPrompts: boolean;
    /** How often the server measures each player against the entities they can interact with, 100-2000 ms. */
    entityScanMs: number;
    /** Takes F from the game while a prompt of this resource offers it (ArcaneMP 1.16 or newer). */
    swallowKey: boolean;
    messages: InteractMessages;
}

export interface InteractLogger {
    info(...args: unknown[]): unknown;
    warn(...args: unknown[]): unknown;
    error(...args: unknown[]): unknown;
}

export interface InteractEvents {
    emit(eventName: string, ...args: unknown[]): unknown;
}

export interface InteractWorldObjects {
    create(key: string, model: string | number, options: {
        x: number;
        y: number;
        z: number;
        pitch?: number;
        yaw?: number;
        roll?: number;
        scale?: number;
        collision?: boolean;
        streamRange?: number;
        drawDistance?: number;
        animation?: string;
        material?: string;
        startFx?: string;
    }): unknown;
    destroy(key: string): boolean;
}

/** A created character's handle; a host before character clips has none of these. */
export interface InteractCharacter {
    playClip?(clipPath: string): boolean;
    setWand?(shown: boolean, style?: string): void;
    equipProp?(path: string, options?: { socket?: string; offset?: HmpInteractionCharacterProp["offset"] }): void;
}

export interface InteractCharacters {
    create(key: string, characterId: string, options: {
        x: number;
        y: number;
        z: number;
        yaw?: number;
        scale?: number;
        label?: string;
        promptHeight?: number;
        look?: HogwartsMpLook | string;
    }): InteractCharacter | undefined;
    destroy(key: string): boolean;
    canPlayClip?(characterId: string): boolean;
    canHoldWand?(characterId: string): boolean;
}

/** Where a live entity is now, from the host's entity managers; null once it is gone. */
export interface InteractEntities {
    /** `handle` is the host's own entity, which a seat on a world object hands to `player.attachTo`. */
    resolve(kind: HmpInteractionEntityKind, id: number): { position: HmpInteractVector3; virtualWorld?: number; handle?: unknown } | null;
}

export interface InteractTimers {
    setInterval(handler: () => void, milliseconds: number): unknown;
    clearInterval(timer: unknown): void;
}

export interface InteractDependencies<P extends HmpInteractPlayer> {
    core: HmpCore<P>;
    inventory: HmpInventory<P>;
    ui: HmpUiServer<P>;
    players(): P[];
    events: InteractEvents;
    worldObjects?: InteractWorldObjects;
    characters?: InteractCharacters;
    /** Resolves the entities moving interactions follow; without it they never prompt or run. */
    entities?: InteractEntities;
    /** Off, moving interactions register but stay inert. Default on. */
    entityPrompts?: boolean;
    /** Default 250 ms. */
    entityScanMs?: number;
    timers?: InteractTimers;
    /** Default on: each client takes F from the game while one of these prompts offers it. */
    swallowKey?: boolean;
    /** Player-facing texts; any left out stays English. */
    messages?: Partial<InteractMessages>;
    logger: InteractLogger;
    now?: () => number;
}

export interface InteractService<P extends HmpInteractPlayer> extends HmpInteractServer<P> {
    unregisterResource(resource: string): number;
    /** The host's `playerLocationChanged`: sends the player's snapshot again when the new place changes it. */
    relocated(player: P): boolean;
    disconnect(player: P): boolean;
    /**
     * The player's client reports them standing up from the interaction's seat, or never seated. On a seat that rides a
     * world object it only asks: the server takes them off and frees the seat once the host reports `playerDetached`.
     */
    stand(player: P, id: string): boolean;
    /** The host's `playerDetached`: the player no longer rides the world object with this network id. */
    detached(player: P, objectId: number): boolean;
    /** Outlines each zone in the player's snapshot on their screen, or stops; toggles when `enabled` is omitted. */
    setOutlines(player: P, enabled?: boolean): boolean;
    /** Tells each player which moving interactions are within their prompt distance now; the entity timer runs it. */
    scanEntities(): number;
    stop(): number;
}

export type StoredInteraction<P extends HmpInteractPlayer> = HmpInteractionDefinition<P>;
