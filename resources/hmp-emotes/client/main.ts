import type { HmpControlLease, HmpLibClient } from "../../hmp-lib/types";
import type { HmpEmoteChannel, HmpEmoteKind } from "../types";

interface EmoteRow {
    path: string;
    alias?: string;
    kind: HmpEmoteKind;
    channel: HmpEmoteChannel;
    loop?: boolean;
    hold?: boolean;
}

interface PreviewOptions {
    show?: boolean;
    mode?: "screen" | "world";
    nudge?: number;
    commit?: boolean;
    release?: boolean;
    anchor?: boolean;
    clip?: string;
    loop?: boolean;
    dump?: boolean;
    tune?: Record<string, number>;
    world?: Record<string, unknown>;
}

interface PreviewState {
    ok: boolean;
    visible: boolean;
    ready: boolean;
    placeable: boolean;
    committed: boolean;
    anchored: boolean;
    status: string;
}

declare const LocalPlayer: {
    stopEmote(): boolean;
    playClip(path?: string, options?: { loop?: boolean; hold?: boolean; rate?: number }): boolean;
    playAbility(path: string, channel?: string): boolean;
    stopPlayerInput(): boolean | null;
    restorePlayerInput(): boolean | null;
    emotePreview(options?: PreviewOptions): PreviewState;
    /** Missing on a host before HogwartsMP 1.11. */
    startActivity?(id: string, variant?: string): boolean;
    finishActivity?(): boolean;
};

const DEFAULT_VIEW_URL = "fw://resources/hmp-emotes/dist/menu.html";
const UI_CONTRACT = "hmp.emotes.ui/v1";
const Input = Imports.get<HmpLibClient>("hmp-lib").input;
let view = -1;
let viewUrl = DEFAULT_VIEW_URL;
let pageReady = false;
let visible = false;
let previewOn = true;
let controls: HmpControlLease | null = null;
let placing: EmoteRow | null = null;
let stopped = false;
let menuKey = "";
let removeMenuKey: (() => boolean) | null = null;
// ArcaneMP 1.18 or newer: the game's own radial wheel, filled by the server with the player's first favourites.
const wheel = typeof EmoteWheel !== "undefined" && EmoteWheel !== null
    && (["define", "undefine", "list", "open", "close", "isOpen"] as const).every((name) => typeof EmoteWheel[name] === "function") ? EmoteWheel : null;
/** Slot -> the name this resource put there. */
const wheelSlots = new Map<number, string>();
let wheelKey = "";
let removeWheelKey: (() => boolean) | null = null;
let warnedIcon = false;
let hintedWheel = false;
// A host before HogwartsMP 1.11 has no player activities, so the menu offers none.
const canStartActivities = typeof LocalPlayer.startActivity === "function";
let activities: Array<{ id: string; variants: string[] }> = [];

function parse(raw: unknown): Record<string, unknown> {
    if (typeof raw === "string") { try { return JSON.parse(raw) as Record<string, unknown>; } catch (_) { return {}; } }
    return raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
}

function rowOf(raw: unknown): EmoteRow | null {
    const value = parse(raw);
    const path = String(value.path || "").trim();
    if (!path) return null;
    return {
        path,
        alias: String(value.alias || ""),
        kind: value.kind === "ability" ? "ability" : "pose",
        channel: value.channel === "PartialBody" ? "PartialBody" : "FullBody",
        loop: value.loop !== false,
        hold: value.hold !== false,
    };
}

function server(name: string, payload: unknown = {}): void {
    try { Events.emitServer(name, JSON.stringify(payload)); }
    catch (_) {}
}

function reply(text: string): void {
    server("hmp-emotes:result", { text });
}

function preview(options: PreviewOptions): PreviewState | null {
    try {
        const result = LocalPlayer.emotePreview(options);
        if (result?.status) reply(result.status);
        return result;
    } catch (error) {
        console.warn(`[hmp-emotes] preview failed: ${error instanceof Error ? error.message : String(error)}`);
        return null;
    }
}

function stopEmote(): void {
    preview({ anchor: false });
    LocalPlayer.stopEmote();
}

function play(row: EmoteRow): boolean {
    if (row.kind === "ability") return LocalPlayer.playAbility(row.path, row.channel);
    return LocalPlayer.playClip(row.path, { loop: row.loop !== false, hold: row.hold !== false });
}

function activitiesOf(raw: unknown): Array<{ id: string; variants: string[] }> {
    const list = parse(raw).activities;
    if (!Array.isArray(list)) return [];
    return list.filter((entry) => entry && typeof entry.id === "string")
        .map((entry) => ({ id: String(entry.id), variants: Array.isArray(entry.variants) ? entry.variants.map(String) : [] }));
}

function pushActivities(): void {
    if (view >= 0 && pageReady) Web.emit(view, "em:activities", { activities: canStartActivities ? activities : [] });
}

function startActivity(raw: unknown): void {
    const value = parse(raw);
    const offered = activities.find((entry) => entry.id === value.id);
    if (!offered || !canStartActivities) return;
    const variant = typeof value.variant === "string" && offered.variants.includes(value.variant) ? value.variant : undefined;
    if (!LocalPlayer.startActivity!(offered.id, variant)) reply(`could not start ${offered.id} while dead, mounted or loading`);
}

function lockControls(enable: boolean): void {
    if (enable && !controls) controls = Input.controls.acquire({ resource: "hmp-emotes", id: "menu" });
    else if (!enable && controls) { controls.release(); controls = null; }
}

function wire(): void {
    Web.on(view, "ready", () => {
        pageReady = true;
        Web.emit(view, "configure", { contract: UI_CONTRACT });
        server("hmp-emotes:favorites-request");
        server("hmp-emotes:aliases-request");
        pushActivities();
        if (visible) Web.emit(view, "em:focus", {});
    });
    Web.on(view, "play", (raw: unknown) => {
        const row = rowOf(raw);
        if (!row) return;
        if (!play(row)) reply(row.kind === "ability" ? `ability failed (${row.channel}): ${row.path}` : `posed but not animating: ${row.path}`);
    });
    Web.on(view, "stop", stopEmote);
    Web.on(view, "preview", (raw: unknown) => {
        const row = rowOf(raw);
        if (previewOn) preview({ clip: row?.kind === "pose" ? row.path : "", loop: true });
    });
    Web.on(view, "previewTune", (raw: unknown) => {
        const value = parse(raw);
        if (value.tune && typeof value.tune === "object") preview({ tune: value.tune as Record<string, number> });
        if (value.world && typeof value.world === "object") preview({ world: value.world as Record<string, unknown> });
    });
    Web.on(view, "previewDump", () => {
        const result = preview({ dump: true });
        Web.emit(view, "em:dump", { text: result?.status || "(no answer)" });
    });
    Web.on(view, "previewToggle", (raw: unknown) => {
        previewOn = parse(raw).on === true;
        preview({ show: previewOn && visible });
    });
    Web.on(view, "place", (raw: unknown) => { const row = rowOf(raw); if (row) placeStart(row); });
    Web.on(view, "favToggle", (raw: unknown) => { const path = String(parse(raw).path || ""); if (path) server("hmp-emotes:favorite-toggle", { path }); });
    Web.on(view, "allowToggle", (raw: unknown) => {
        const row = rowOf(raw);
        if (!row) return;
        server("hmp-emotes:allow-toggle", { ...row, allowed: parse(raw).allowed === true });
    });
    Web.on(view, "aliasSet", (raw: unknown) => {
        const row = rowOf(raw);
        if (!row) return;
        server("hmp-emotes:alias-set", { ...row, alias: String(parse(raw).alias || "").trim().toLowerCase() });
    });
    Web.on(view, "activity", startActivity);
    Web.on(view, "activityFinish", () => { if (canStartActivities) LocalPlayer.finishActivity?.(); });
    Web.on(view, "close", () => hideMenu());
}

function destroyView(): void {
    if (view >= 0) { try { Web.destroyView(view); } catch (_) {} }
    view = -1;
    pageReady = false;
}

function ensureView(): number {
    if (view >= 0) return view;
    try { view = Web.createView(viewUrl, { visible: false }); if (view >= 0) wire(); }
    catch (_) { view = -1; }
    return view;
}

function configure(raw: unknown): void {
    const value = parse(raw);
    if (value.contract !== UI_CONTRACT) return;
    const next = String(value.url || "").trim();
    if (!next || (next !== DEFAULT_VIEW_URL && !next.startsWith("fw://resources/") && !next.startsWith("https://")) || next === viewUrl) return;
    const reopen = visible;
    hideMenu();
    destroyView();
    viewUrl = next;
    if (reopen) showMenu();
}

function showMenu(): void {
    if (visible || stopped) return;
    if (ensureView() < 0) { Game.notify("[emotes] The emote menu is unavailable."); return; }
    visible = true;
    Web.showView(view);
    Web.focusView(view);
    lockControls(true);
    if (previewOn) preview({ show: true });
    if (pageReady) Web.emit(view, "em:focus", {});
}

function hideMenu(keepFigure = false): void {
    if (visible) server("hmp-emotes:menu-closed");
    visible = false;
    if (view >= 0) Web.hideView(view);
    if (!keepFigure) preview({ show: false });
    lockControls(false);
}

function releaseInputWhenKeysUp(waitedMs = 0): void {
    const keys = ["q", "e", "mouse1", "enter", "escape"];
    if (keys.some((key) => Input.shortcuts.isDown(key)) && waitedMs < 3000) {
        setTimeout(() => releaseInputWhenKeysUp(waitedMs + 40), 40);
        return;
    }
    LocalPlayer.restorePlayerInput();
}

function placeStop(commit: boolean): void {
    if (!placing) return;
    const row = placing;
    placing = null;
    const state = commit ? preview({ commit: true }) : null;
    preview({ mode: "screen", show: false });
    releaseInputWhenKeysUp();
    if (commit && state?.committed) {
        play({ ...row, loop: true, hold: true });
        Game.notify("[emotes] Use /e stop to get up.");
    } else if (commit) Game.notify("[emotes] Couldn't place you there.");
}

function placeStart(row: EmoteRow): void {
    if (placing || stopped) return;
    placing = row;
    preview({ mode: "world", clip: row.kind === "ability" ? "" : row.path, loop: true, show: true });
    LocalPlayer.stopPlayerInput();
    hideMenu(true);
    Game.notify("[emotes] Q/E turn · click or Enter to place · Esc to cancel");
}

for (const definition of [
    { id: "place-left", key: "q", handler: () => preview({ nudge: -15 }) },
    { id: "place-right", key: "e", handler: () => preview({ nudge: 15 }) },
    { id: "place-click", key: "mouse1", handler: () => placeStop(true) },
    { id: "place-enter", key: "enter", handler: () => placeStop(true) },
    { id: "place-cancel", key: "escape", handler: () => placeStop(false) },
]) Input.shortcuts.register({ resource: "hmp-emotes", id: definition.id, key: definition.key, state: "down", priority: 1000, when: () => placing !== null, handler: definition.handler });

/**
 * The server's menuKey, a row of the game's Controls page on ArcaneMP 1.18 or newer (a plain Key.bind before);
 * a press asks the server, which opens the menu as /emote menu does.
 */
function setMenuKey(key: string): void {
    if (key === menuKey) return;
    removeMenuKey?.();
    removeMenuKey = null;
    menuKey = "";
    if (!key || stopped) return;
    try {
        removeMenuKey = Input.shortcuts.register({
            resource: "hmp-emotes", id: "menu", key, label: "Open the emote menu", category: "Emotes", state: "down",
            when: () => !visible && placing === null && !stopped, handler: () => server("hmp-emotes:menu-request"),
        });
        menuKey = key;
    } catch (error) {
        console.warn(`[hmp-emotes] could not bind the menu key '${key}': ${error instanceof Error ? error.message : String(error)}`);
    }
}

/**
 * The server's slots, each a name and perhaps an icon but never an animation: picking one only raises
 * emoteWheelSlotSelected, and the server plays it through its own checks.
 */
function defineWheel(raw: unknown): void {
    if (!wheel || stopped) return;
    const list = parse(raw).slots;
    const slots = Array.isArray(list) ? list.slice(0, 8) : [];
    for (const slot of [...wheelSlots.keys()]) {
        if (slot < slots.length) continue;
        try { wheel.undefine(slot); } catch (_) {}
        wheelSlots.delete(slot);
    }
    slots.forEach((entry: unknown, slot: number) => {
        const value = entry && typeof entry === "object" ? entry as Record<string, unknown> : {};
        const name = String(value.name || "").slice(0, 64);
        const icon = typeof value.icon === "string" ? value.icon : "";
        wheelSlots.delete(slot);
        if (!name) { try { wheel.undefine(slot); } catch (_) {} return; }
        try {
            let result = wheel.define(slot, icon ? { name, icon } : { name });
            // An icon the game's UI_DT_Icons table lacks: the slot still shows, without one.
            if (!result.ok && result.reason === "unknown-icon") {
                if (!warnedIcon) { console.warn(`[hmp-emotes] the wheel icon '${icon}' is not a UI_DT_Icons row; slots show without it`); warnedIcon = true; }
                result = wheel.define(slot, { name });
            }
            if (result.ok) wheelSlots.set(slot, name);
            else console.warn(`[hmp-emotes] the wheel refused slot ${slot}: ${result.reason}`);
        } catch (error) {
            console.warn(`[hmp-emotes] the wheel refused slot ${slot}: ${error instanceof Error ? error.message : String(error)}`);
        }
    });
}

function holdWheel(state: "down" | "up"): void {
    if (!wheel) return;
    if (state === "up") { if (wheel.isOpen()) wheel.close(); return; }
    if (!wheelSlots.size) {
        if (!hintedWheel) { Game.notify("[emotes] Star emotes in the emote menu to fill the wheel."); hintedWheel = true; }
        return;
    }
    wheel.open();
}

/** The server's wheel key, a row of the game's Controls page: hold it to open the wheel, let go to pick. */
function setWheelKey(key: string): void {
    if (key === wheelKey) return;
    removeWheelKey?.();
    removeWheelKey = null;
    wheelKey = "";
    if (!key || !wheel || stopped) return;
    try {
        removeWheelKey = Input.shortcuts.register({
            resource: "hmp-emotes", id: "wheel", key, label: "Emote wheel (hold)", category: "Emotes", state: "both",
            when: () => !stopped && (wheel.isOpen() || (!visible && placing === null)), handler: (_key, state) => holdWheel(state),
        });
        wheelKey = key;
    } catch (error) {
        console.warn(`[hmp-emotes] could not bind the wheel key '${key}': ${error instanceof Error ? error.message : String(error)}`);
    }
}

Events.on("hmp-emotes:configure", configure);
Events.on("hmp-emotes:keys", (raw: unknown) => {
    const value = parse(raw);
    setMenuKey(typeof value.menu === "string" ? value.menu.trim().toLowerCase() : "");
    setWheelKey(typeof value.wheel === "string" ? value.wheel.trim().toLowerCase() : "");
});
Events.on("hmp-emotes:wheel", defineWheel);
// Only a slot this resource holds is sent, with the name the wheel showed: the server plays what it put there, if that
// is still the emote it holds there.
Events.on("emoteWheelSlotSelected", (selection: { slot: number; name: string }) => {
    const slot = Number(selection?.slot);
    if (!wheelSlots.has(slot) || wheelSlots.get(slot) !== selection.name) return;
    try { if (wheel && !wheel.list().some((entry) => entry.slot === slot && entry.resource === "hmp-emotes")) return; } catch (_) { return; }
    server("hmp-emotes:wheel-play", { slot, name: selection.name });
});
Events.on("hmp-emotes:open", showMenu);
Events.on("hmp-emotes:close", () => hideMenu(placing !== null));
Events.on("hmp-emotes:stop", stopEmote);
Events.on("hmp-emotes:play", (raw: unknown) => { const row = rowOf(raw); if (row) play(row); });
Events.on("hmp-emotes:favorites", (raw: unknown) => { if (view >= 0) Web.emit(view, "em:favs", { paths: parse(raw).paths || [] }); });
Events.on("hmp-emotes:aliases", (raw: unknown) => {
    const value = parse(raw);
    if (view >= 0) Web.emit(view, "em:aliases", {
        aliases: value.aliases || {},
        ...(typeof value.canEdit === "boolean" ? { canEdit: value.canEdit } : {}),
        ...(typeof value.allowAll === "boolean" ? { allowAll: value.allowAll } : {}),
        ...(typeof value.browseUnaliased === "boolean" ? { browseUnaliased: value.browseUnaliased } : {}),
    });
});
Events.on("hmp-emotes:activities", (raw: unknown) => { activities = activitiesOf(raw); pushActivities(); });
Events.on("hmp-emotes:play-ability", (raw: unknown) => {
    const value = parse(raw);
    const path = String(value.path || "");
    const channel = value.channel === "PartialBody" ? "PartialBody" : "FullBody";
    reply(path && LocalPlayer.playAbility(path, channel) ? `ability ok (${channel}): ${path}` : `ability failed (${channel}): ${path}`);
});
Events.on("resourceStop", (name?: string) => {
    if (name && name !== "hmp-emotes") return;
    stopped = true;
    try { if (wheel?.isOpen()) wheel.close({ select: false }); } catch (_) {}
    if (placing) placeStop(false);
    hideMenu();
    stopEmote();
    preview({ release: true });
    destroyView();
    Input.cleanup("hmp-emotes");
});

// Recover a pawn stranded by a prior disconnect during placement. Resource startup can precede pawn
// creation, so retry briefly instead of treating the first null-pawn response as authoritative.
let releaseAttempts = 0;
function releaseStranded(): void {
    const result = preview({ release: true });
    if (!result?.ok && ++releaseAttempts < 30) setTimeout(releaseStranded, 1000);
}
releaseStranded();
server("hmp-emotes:ready", { wheel: wheel !== null });
console.info("[hmp-emotes] client emote coordinator ready");
