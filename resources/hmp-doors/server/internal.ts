import type { HmpCore, HmpCoreGroup } from "../../hmp-core/types";
import type { HmpLogger } from "../../hmp-lib/types";
import type { HmpDoorHeldGate, HmpDoorPlayer, HmpDoorRule, HmpDoorsServer } from "../types";

/** The host's server-held door state, as far as this resource uses it. */
export interface NativeServerDoors {
    /** An axis left out stays as it is and null releases it. A host older than `lockLevel` ignores that axis. */
    set(selector: string, state: { locked?: boolean | null; lockLevel?: 1 | 2 | 3 | null }): boolean;
    /** `lockLevel` is absent on a host older than it. */
    get(selector: string): { lockLevel?: 1 | 2 | 3 | null } | null;
    /** Whether a lock a player opens by key or Alohomora is held unlocked for everyone. Absent on an older host. */
    setShareUnlocks?(share: boolean): void;
    getShareUnlocks?(): boolean;
    /** Lets one player open a lock the server holds with their game's own key or Alohomora. Absent on an older host. */
    allowUnlock?(player: HmpDoorPlayer, selector: string): boolean;
}

/** Gate state the host's server `Gates` builtin holds for one selector. */
export interface NativeGateState {
    selector: string;
    kind: "name" | "path";
    locked: boolean | null;
    open: boolean | null;
}

/** The host's server-held gate state; absent on a host older than it. */
export interface NativeServerGates {
    /** An axis left out stays as it is and null releases it; a selector left holding nothing is released. */
    set(selector: string, state: { locked?: boolean | null; open?: boolean | null }): boolean;
    get(selector: string): NativeGateState | null;
    list(): NativeGateState[];
}

export interface DoorConfig {
    command: string;
    enableCommands: boolean;
    adminGroups: Array<{ key: string; minimumGrade?: number }>;
    /** false keeps a key or Alohomora unlock in the opener's game; true lets the host hold it unlocked for all. */
    shareUnlocks: boolean;
    /** "freeze" takes every portcullis off its clock; "local" leaves each client's own schedule moving them. */
    gateSchedule: "local" | "freeze";
    /** Gate state the server holds for every player while the resource runs, by selector. */
    heldGates: Record<string, HmpDoorHeldGate>;
    /** "session" holds an Arithmancy door a player solves open for everyone until the resource stops. */
    arithmancy: { share: "off" | "session" };
    rules: HmpDoorRule[];
}

export interface DoorDependencies<P extends HmpDoorPlayer> {
    core: HmpCore<P>;
    config: DoorConfig;
    players(): P[];
    now?: () => number;
    /** Absent where the host has no server `Doors` builtin. */
    doors?: NativeServerDoors;
    gates?: NativeServerGates;
    logger?: Pick<HmpLogger, "warn"> & Partial<Pick<HmpLogger, "info">>;
}

/** The host's `gateSolved` payload (ArcaneMP `1.17` or newer): a gate the player's own game reports solved. */
export interface GateSolve {
    /** Actor name; may match several placements. */
    name: string;
    /** Path name, which matches this placement alone. */
    path: string;
}

/** The host's `doorUnlockRequest` payload; `selector` is empty for a lock only the player's own policy holds. */
export interface DoorUnlockRequest {
    selector: string;
    name: string;
    id: string;
}

export interface DoorService<P extends HmpDoorPlayer> extends HmpDoorsServer<P> {
    disconnect(player: P): void;
    /** Answers a request on a pickable lock this resource holds with `Doors.allowUnlock`; true once allowed. */
    unlockRequested(player: P, door: DoorUnlockRequest): Promise<boolean>;
    /** Holds a solved Arithmancy door open for everyone when `arithmancy.share` allows it; true once held. */
    gateSolved(player: P, gate: GateSolve): boolean;
    /** Drops a shared door a staff hold on `selector` takes over, letting go of its hold unless `selector` is its path. */
    forgetShared(selector: string): void;
    stop(): void;
}

export type EffectiveGroups = ReadonlyArray<Pick<HmpCoreGroup, "key" | "grade">>;
