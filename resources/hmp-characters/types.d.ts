import type { HmpCoreCharacter } from "../hmp-core/types";

export interface HmpCharacterUiPlayer {
    id: number;
    emit(eventName: string, payloadJson?: string): void;
}

/** The `hmp:character:may-switch` payload. */
export interface HmpCharacterSwitchRequest<P = HmpCharacterUiPlayer> {
    player: P;
    from: HmpCoreCharacter;
    to: HmpCoreCharacter;
    /** False once refused. Setting it works only in `hmp-characters` itself: another resource holds a copy. */
    allow: boolean;
    reason: string;
    /** Refuses the switch, from any resource, until the listener returns or its promise settles, 5 seconds at most; the player is shown `reason`. */
    deny(reason?: string): void;
}

export interface HmpCharacterAppearancePlayer extends HmpCharacterUiPlayer {
    getTransmog?(): string;
    setTransmog?(transmog: string): void;
    setCosmetic?(slot: string, cosmetic: HogwartsMpCosmeticOptions | null): void;
    equipProp?(path: string, options?: HogwartsMpPropOptions): void;
    clearProp?(key?: string): void;
    getProps?(): HogwartsMpHeldProp[];
}

export interface HmpCharacterUiOpenOptions {
    mode?: "join" | "create" | "wardrobe" | string;
}

export interface HmpCharacterCard {
    id: number;
    slot: number;
    name: string;
}

export interface HmpCharacterLook {
    characterId: number;
    look: HogwartsMpLook | null;
    transmog: string;
}

export interface HmpCharacterUiModel {
    mode: string;
    title: string;
    subtitle: string;
    characters: HmpCharacterCard[];
    activeCharacterId: number | null;
    lastCharacterId: number | null;
    limit: number;
    full: boolean;
    allowDelete: boolean;
    canClose: boolean;
}

export interface HmpCharactersUi<P extends HmpCharacterUiPlayer = HmpCharacterUiPlayer> {
    open(player: P, options?: HmpCharacterUiOpenOptions): Promise<HmpCharacterUiModel>;
    close(player: P): boolean;
}

export interface HmpCharactersAppearance<P extends HmpCharacterAppearancePlayer = HmpCharacterAppearancePlayer> {
    getTransmog(player: P): Promise<string>;
    listTransmogs(): string[];
    setTransmog(player: P, transmog: string): Promise<boolean>;
    clearTransmog(player: P): Promise<boolean>;
    /** The active character's saved cosmetic slots, in the order they were filled. */
    getCosmetics(player: P): Promise<Record<string, HogwartsMpCosmeticOptions>>;
    /**
     * Wears a gear look or 1-4 meshes in a cosmetic slot and saves it with the active character; null
     * empties the slot. Resolves false on a host without cosmetics (before ArcaneMP 1.16) or with
     * `cosmetics` off; rejects input the host would refuse and a slot outside `cosmeticSlots`.
     */
    setCosmetic(player: P, slot: string, cosmetic: HogwartsMpCosmeticOptions | null): Promise<boolean>;
    /** Empties every saved cosmetic slot of the active character; false when there was none or cosmetics are unavailable. */
    clearCosmetics(player: P): Promise<boolean>;
}

export interface HmpCharactersProps<P extends HmpCharacterAppearancePlayer = HmpCharacterAppearancePlayer> {
    /** Whether this player's host holds props under keys (ArcaneMP 1.16 or newer) and `keyedProps` is on. */
    keyed(player: P): boolean;
    /**
     * Holds a mesh on the body. Without a key it replaces the keyless prop, as `player.equipProp` always
     * has; under a key it replaces only what that key held. False for a keyed prop the host cannot hold,
     * a seventh prop, or a host without props. Throws for input the host would refuse.
     */
    equip(player: P, path: string, options?: HogwartsMpPropOptions): boolean;
    /** Takes off the prop held under that key, or the keyless prop; props under other keys stay. */
    clear(player: P, key?: string): boolean;
    /** Every prop the player's client reports, keyed or not; empty before ArcaneMP 1.16. */
    list(player: P): HogwartsMpHeldProp[];
}

export interface HmpCharacters<P extends HmpCharacterAppearancePlayer = HmpCharacterAppearancePlayer> {
    ui: HmpCharactersUi<P>;
    appearance: HmpCharactersAppearance<P>;
    props: HmpCharactersProps<P>;
}
