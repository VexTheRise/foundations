import assert = require("node:assert");
import { test } from "node:test";
import normalizeModule = require("../shared/normalize");
import serverModule = require("../server/ui");
import clientModule = require("../client/ui");
import clientFontsModule = require("../client/fonts");
import serverFontsModule = require("../server/fonts");
import type { HmpUiPlayer } from "../types";

const { normalizeNotification, normalizeInput, normalizeContext, normalizeProgress } = normalizeModule;
const { createUiService } = serverModule;
const { createUiClient } = clientModule;
const { createWorldFonts } = clientFontsModule;
const { loadConfig, createWorldFontsService } = serverFontsModule;

const parse = (value: unknown): Record<string, unknown> => JSON.parse(String(value)) as Record<string, unknown>;
const logger = { warn: () => true, error: () => true };

test("normalizes bounded plain-text UI contracts", () => {
    assert.deepStrictEqual(normalizeNotification("Welcome"), { title: undefined, description: "Welcome", tone: "inform", duration: 4500 });
    assert.throws(() => normalizeInput({ title: "Bad", fields: [{ name: "same", label: "One" }, { name: "same", label: "Two" }] }), /duplicate/);
    assert.strictEqual(normalizeInput({ title: "Secret", fields: [{ name: "secret", label: "Secret", type: "password" }] }).fields[0].type, "password");
    const catalog = normalizeInput({
        title: "Catalog",
        fields: [{
            name: "item", label: "Item", type: "select", searchable: true,
            options: Array.from({ length: 200 }, (_, index) => ({ label: `Item ${index}`, value: `item:${index}`, description: `Catalog row ${index}` })),
        }],
    }).fields[0];
    assert.strictEqual(catalog.searchable, true);
    assert.strictEqual(catalog.options?.length, 192);
    assert.strictEqual(catalog.options?.[191].description, "Catalog row 191");
    assert.throws(() => normalizeContext({ title: "Bad", options: [{ id: "spaces are invalid", title: "No" }] }), /invalid/);
    const icons = normalizeContext({ title: "Icons", options: [{ id: "safe", title: "Safe", icon: "fw://resources/items/icon.svg" }, { id: "unsafe", title: "Unsafe", icon: "javascript:alert(1)" }] });
    assert.strictEqual(icons.options[0].icon, "fw://resources/items/icon.svg");
    assert.strictEqual(icons.options[1].icon, undefined);
    assert.strictEqual(normalizeProgress({ label: "Casting", duration: 999999 }).duration, 600000);
});

test("server correlates responses and revalidates client selections", async () => {
    const sent: Array<{ name: string; payload: unknown }> = [];
    const player: HmpUiPlayer = { id: 7, emit: (name, payload) => sent.push({ name, payload }) };
    const ui = createUiService<HmpUiPlayer>({ logger, now: () => 100 });

    const alert = ui.alert(player, { title: "Leave?", content: "Unsaved work", cancel: true });
    const alertRequest = parse(sent.at(-1)?.payload);
    assert.strictEqual(alertRequest.type, "alert");
    assert.strictEqual(ui.onResponse(player, JSON.stringify({ id: alertRequest.id, result: "confirm" })), true);
    assert.strictEqual(await alert, "confirm");

    const context = ui.context(player, { title: "Actions", options: [{ id: "inspect", title: "Inspect" }, { id: "locked", title: "Locked", disabled: true }] });
    const contextRequest = parse(sent.at(-1)?.payload);
    assert.strictEqual(ui.onResponse(player, { id: contextRequest.id, result: "locked" }), true);
    await assert.rejects(context, /not offered/);

    const input = ui.input(player, { title: "Amount", fields: [{ name: "amount", label: "Amount", type: "number", min: 1, max: 5 }] });
    const inputRequest = parse(sent.at(-1)?.payload);
    ui.onResponse(player, { id: inputRequest.id, result: { amount: "3", ignored: "no" } });
    assert.deepStrictEqual(await input, { amount: 3 });
    assert.strictEqual(ui.status().pending, 0);

    const oversized = Array.from({ length: 16 }, (_, field) => ({
        name: `field_${field}`, label: `Field ${field}`, type: "select" as const,
        options: Array.from({ length: 32 }, (_, option) => ({
            label: `Option ${option} ${"L".repeat(70)}`,
            value: `value:${field}:${option}:${"V".repeat(90)}`,
            description: "D".repeat(180),
        })),
    }));
    assert.throws(() => ui.input(player, { title: "Too large", fields: oversized }), /safe event payload/);
    assert.strictEqual(ui.status().pending, 0);
});

test("range fields need bounds and clamp their default", () => {
    assert.throws(() => normalizeInput({ title: "Bad", fields: [{ name: "size", label: "Size", type: "range", min: 5 }] }), /min below max/);
    assert.throws(() => normalizeInput({ title: "Bad", fields: [{ name: "size", label: "Size", type: "range", min: 5, max: 5 }] }), /min below max/);
    const field = normalizeInput({ title: "Tune", fields: [{ name: "size", label: "Size", type: "range", min: 0.5, max: 6, step: 0.1, default: 40, unit: "times bigger" }] }).fields[0];
    assert.deepStrictEqual({ min: field.min, max: field.max, step: field.step, default: field.default, unit: field.unit }, { min: 0.5, max: 6, step: 0.1, default: 6, unit: "times bigger" });
    assert.strictEqual(normalizeInput({ title: "Tune", fields: [{ name: "size", label: "Size", type: "range", min: 0, max: 1, step: -1 }] }).fields[0].step, undefined);
    assert.strictEqual(normalizeInput({ title: "Tune", fields: [{ name: "a", label: "A" }] }).live, undefined);
    assert.strictEqual(normalizeInput({ title: "Tune", live: true, fields: [{ name: "a", label: "A" }] }).live, true);
});

test("server forwards validated live changes for the dialog's own player only", async () => {
    const sent: Array<{ name: string; payload: unknown }> = [];
    const player: HmpUiPlayer = { id: 3, emit: (name, payload) => sent.push({ name, payload }) };
    const stranger: HmpUiPlayer = { id: 4, emit: () => undefined };
    let clock = 1000;
    const ui = createUiService<HmpUiPlayer>({ logger, now: () => clock });
    const changes: Array<[string, unknown]> = [];
    const answer = ui.input(player, {
        title: "Tune",
        fields: [
            { name: "speed", label: "Speed", type: "range", min: 0, max: 10, step: 0.5, default: 2 },
            { name: "frozen", label: "Frozen", type: "checkbox" },
            { name: "mode", label: "Mode", type: "select", options: [{ label: "Calm", value: "calm" }, { label: "Wild", value: "wild" }] },
            { name: "note", label: "Note" },
        ],
    }, { onChange: (name, value) => changes.push([name, value]) });
    const request = parse(sent.at(-1)?.payload);
    const id = request.id;
    assert.strictEqual((request.payload as { live?: boolean }).live, true);

    assert.strictEqual(ui.onChange(player, { id, name: "speed", value: "3.5" }), true);
    assert.strictEqual(ui.onChange(player, { id, name: "speed", value: 4 }), false, "inside the per-field interval");
    assert.strictEqual(ui.onChange(player, { id, name: "frozen", value: true }), true, "other fields keep their own interval");
    clock += 100;
    assert.strictEqual(ui.onChange(player, { id, name: "speed", value: 3.3 }), false, "off its step");
    assert.strictEqual(ui.onChange(player, { id, name: "speed", value: 11 }), false, "above its maximum");
    assert.strictEqual(ui.onChange(player, JSON.stringify({ id, name: "mode", value: "wild" })), true);
    assert.strictEqual(ui.onChange(player, { id, name: "mode", value: "invented" }), false);
    assert.strictEqual(ui.onChange(player, { id, name: "note", value: "typed" }), false, "text reports on submit only");
    assert.strictEqual(ui.onChange(player, { id, name: "missing", value: 1 }), false);
    assert.strictEqual(ui.onChange(stranger, { id, name: "speed", value: 1 }), false);
    assert.deepStrictEqual(changes, [["speed", 3.5], ["frozen", true], ["mode", "wild"]]);

    ui.onResponse(player, { id, result: { speed: 6, frozen: false, mode: "calm", note: "done" } });
    assert.deepStrictEqual(await answer, { speed: 6, frozen: false, mode: "calm", note: "done" });
    clock += 100;
    assert.strictEqual(ui.onChange(player, { id, name: "speed", value: 1 }), false, "a settled dialog takes no more edits");

    const plain = ui.input(player, { title: "Plain", fields: [{ name: "speed", label: "Speed", type: "range", min: 0, max: 10 }] });
    const plainRequest = parse(sent.at(-1)?.payload);
    assert.strictEqual((plainRequest.payload as { live?: boolean }).live, undefined);
    assert.strictEqual(ui.onChange(player, { id: plainRequest.id, name: "speed", value: 1 }), false);
    ui.onResponse(player, { id: plainRequest.id, result: { speed: 12 } });
    await assert.rejects(plain, /above its maximum/);
});

test("server notifications are fire-and-forget and disconnect settles pending work", async () => {
    const sent: Array<{ name: string; payload: unknown }> = [];
    const player: HmpUiPlayer = { id: 9, emit: (name, payload) => sent.push({ name, payload }) };
    const ui = createUiService<HmpUiPlayer>({ logger });
    assert.strictEqual(ui.notify(player, { description: "Done", tone: "success" }), true);
    assert.strictEqual(sent[0].name, "hmp-ui:notify");
    const progress = ui.progress(player, { label: "Working", duration: 1000 });
    assert.strictEqual(ui.disconnect(player), 1);
    assert.strictEqual(await progress, false);
});

test("server finishes a progress only once its duration has passed", async () => {
    let clock = 1_000;
    const sent: Array<{ name: string; payload: unknown }> = [];
    const player: HmpUiPlayer = { id: 4, emit: (name, payload) => sent.push({ name, payload }) };
    const ui = createUiService<HmpUiPlayer>({ logger, now: () => clock });
    const early = ui.progress(player, { label: "Brewing", duration: 5000 });
    clock += 200;
    ui.onResponse(player, { id: parse(sent.at(-1)!.payload).id, result: true });
    assert.strictEqual(await early, false, "a completion before the duration is a cancel");
    const done = ui.progress(player, { label: "Brewing", duration: 5000 });
    clock += 5050;
    ui.onResponse(player, { id: parse(sent.at(-1)!.payload).id, result: true });
    assert.strictEqual(await done, true, "a completion after the duration stands");
    const cancelled = ui.progress(player, { label: "Brewing", duration: 5000, canCancel: true });
    clock += 10;
    ui.onResponse(player, { id: parse(sent.at(-1)!.payload).id, result: false });
    assert.strictEqual(await cancelled, false, "a cancel is accepted at any time");
    ui.stop();
});

test("server closes a timed-out request on the client too", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const sent: Array<{ name: string; payload: unknown }> = [];
    const player: HmpUiPlayer = { id: 3, emit: (name, payload) => sent.push({ name, payload }) };
    const ui = createUiService<HmpUiPlayer>({ logger });
    const answer = ui.alert(player, { title: "Still there?", timeoutMs: 5000 });
    const id = parse(sent[0].payload).id;
    t.mock.timers.tick(5000);
    assert.strictEqual(await answer, null);
    assert.strictEqual(sent.at(-1)?.name, "hmp-ui:close");
    assert.deepStrictEqual(parse(sent.at(-1)?.payload), { id, reason: "timed out" });
    assert.strictEqual(ui.status().pending, 0);
});

test("client drops a timed-out server request unanswered and shows the next", () => {
    const handlers = new Map<string, (payload?: unknown) => unknown>();
    const pageEvents: Array<{ name: string; payload: unknown }> = [];
    const serverEvents: Array<{ name: string; payload: unknown }> = [];
    const web = {
        createView: () => 5,
        destroyView: () => true,
        showView: () => true,
        hideView: () => true,
        focusView: () => true,
        emit: (_view: number, name: string, payload?: unknown) => { pageEvents.push({ name, payload }); return true; },
        on: (_view: number, name: string, listener: (payload?: unknown) => unknown) => handlers.set(name, listener),
    };
    const ui = createUiClient({ web, events: { emitServer: (name, payload) => serverEvents.push({ name, payload }) }, transitionGraceMs: 0 });
    ui.receiveRequest({ id: "remote:old", type: "alert", payload: { title: "Old" } });
    ui.receiveRequest({ id: "remote:queued", type: "alert", payload: { title: "Queued" } });
    ui.receiveRequest({ id: "remote:next", type: "alert", payload: { title: "Next" } });
    handlers.get("ready")?.();

    assert.strictEqual(ui.receiveClose(JSON.stringify({ id: "remote:queued", reason: "timed out" })), true);
    assert.strictEqual(ui.status().queued, 1);
    // The page shows one request at a time, so the expired one must be cleared before the next is sent.
    assert.strictEqual(ui.receiveClose(JSON.stringify({ id: "remote:old", reason: "timed out" })), true);
    assert.deepStrictEqual(pageEvents.slice(-2).map((event) => event.name), ["clear", "request"]);
    assert.strictEqual((pageEvents.at(-1)?.payload as { id: string }).id, "remote:next");
    assert.strictEqual(ui.status().queued, 0);
    assert.strictEqual(ui.receiveClose(JSON.stringify({ id: "remote:gone", reason: "timed out" })), false);
    assert.strictEqual(ui.status().active, "alert");
    assert.strictEqual(serverEvents.length, 0);
});

test("client queues until the page is ready and balances focus on completion", async () => {
    const handlers = new Map<string, (payload?: unknown) => unknown>();
    const pageEvents: Array<{ name: string; payload: unknown }> = [];
    const serverEvents: Array<{ name: string; payload: unknown }> = [];
    let shown = 0;
    let hidden = 0;
    let focused = 0;
    let leases = 0;
    let releases = 0;
    const web = {
        createView: () => 4,
        destroyView: () => true,
        showView: () => { shown++; return true; },
        hideView: () => { hidden++; return true; },
        focusView: () => { focused++; return true; },
        emit: (_view: number, name: string, payload?: unknown) => { pageEvents.push({ name, payload }); return true; },
        on: (_view: number, name: string, listener: (payload?: unknown) => unknown) => handlers.set(name, listener),
    };
    const ui = createUiClient({
        web,
        events: { emitServer: (name, payload) => serverEvents.push({ name, payload }) },
        input: { controls: { acquire() { leases++; return { release() { releases++; return true; } }; } } },
        transitionGraceMs: 0,
    });
    const answer = ui.alert({ title: "Question" });
    assert.strictEqual(pageEvents.length, 0);
    handlers.get("ready")?.();
    const request = pageEvents.find((event) => event.name === "request")?.payload as { id: string };
    assert.ok(request.id);
    assert.strictEqual(focused, 1);
    assert.strictEqual(leases, 1);
    handlers.get("response")?.({ id: request.id, result: "confirm" });
    assert.strictEqual(await answer, "confirm");
    assert.ok(shown >= 1);
    assert.strictEqual(hidden, 1);
    assert.strictEqual(releases, 1);

    assert.strictEqual(ui.receiveRequest(JSON.stringify({ id: "remote:1", type: "context", payload: { title: "Pick", options: [{ id: "yes", title: "Yes" }] } })), true);
    const remote = pageEvents.filter((event) => event.name === "request").at(-1)?.payload as { id: string };
    handlers.get("response")?.({ id: remote.id, result: "yes" });
    assert.deepStrictEqual(parse(serverEvents.at(-1)?.payload), { id: "remote:1", result: "yes" });

    const first = ui.alert({ title: "First" });
    const second = ui.alert({ title: "Second" });
    assert.strictEqual(ui.close(), true);
    assert.strictEqual(await first, "cancel");
    assert.strictEqual(await second, "cancel");
    assert.strictEqual(ui.status().queued, 0);
    assert.strictEqual(ui.status().active, null);
});

test("client bridges chained server menus without dropping the backdrop or focus", () => {
    const handlers = new Map<string, (payload?: unknown) => unknown>();
    const pageEvents: Array<{ name: string; payload: unknown }> = [];
    const timers = new Map<number, () => void>();
    let nextTimer = 0;
    let hidden = 0;
    let focused = 0;
    let leases = 0;
    let releases = 0;
    const setTimer = ((callback: () => void) => {
        const id = ++nextTimer;
        timers.set(id, callback);
        return id as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout;
    const clearTimer = ((timer: ReturnType<typeof setTimeout>) => {
        timers.delete(timer as unknown as number);
    }) as typeof clearTimeout;
    const web = {
        createView: () => 8,
        destroyView: () => true,
        showView: () => true,
        hideView: () => { hidden++; return true; },
        focusView: () => { focused++; return true; },
        emit: (_view: number, name: string, payload?: unknown) => { pageEvents.push({ name, payload }); return true; },
        on: (_view: number, name: string, listener: (payload?: unknown) => unknown) => handlers.set(name, listener),
    };
    const ui = createUiClient({
        web,
        events: { emitServer: () => true },
        input: { controls: { acquire() { leases++; return { release() { releases++; return true; } }; } } },
        transitionGraceMs: 160,
        setTimer,
        clearTimer,
    });

    ui.receiveRequest({ id: "remote:one", type: "context", payload: { title: "First", options: [{ id: "next", title: "Next" }] } });
    handlers.get("ready")?.();
    handlers.get("response")?.({ id: "remote:one", result: "next" });
    assert.strictEqual(hidden, 0);
    assert.strictEqual(releases, 0);
    assert.strictEqual(timers.size, 1);

    ui.receiveRequest({ id: "remote:two", type: "context", payload: { title: "Second", options: [{ id: "done", title: "Done" }] } });
    assert.strictEqual(timers.size, 0);
    assert.strictEqual(focused, 1);
    assert.strictEqual(leases, 1);
    assert.strictEqual(pageEvents.filter((event) => event.name === "clear").length, 0);

    handlers.get("response")?.({ id: "remote:two", result: "done" });
    assert.strictEqual(timers.size, 1);
    const release = [...timers.values()][0];
    timers.clear();
    release();
    assert.strictEqual(hidden, 1);
    assert.strictEqual(releases, 1);
    assert.strictEqual(pageEvents.filter((event) => event.name === "clear").length, 1);
});

test("client gives the controls back for an uncancellable progress chained after a menu", () => {
    const handlers = new Map<string, (payload?: unknown) => unknown>();
    const pageEvents: Array<{ name: string; payload: unknown }> = [];
    const timers = new Map<number, () => void>();
    let nextTimer = 0;
    const view = { shown: false, focused: false };
    let held = 0;
    let leases = 0;
    const setTimer = ((callback: () => void) => { timers.set(++nextTimer, callback); return nextTimer as unknown as ReturnType<typeof setTimeout>; }) as typeof setTimeout;
    const clearTimer = ((timer: ReturnType<typeof setTimeout>) => { timers.delete(timer as unknown as number); }) as typeof clearTimeout;
    // As the host's Web builtin: hiding a view also blurs it.
    const web = {
        createView: () => 6,
        destroyView: () => true,
        showView: () => { view.shown = true; return true; },
        hideView: () => { view.shown = false; view.focused = false; return true; },
        focusView: () => { view.focused = true; return true; },
        emit: (_view: number, name: string, payload?: unknown) => { pageEvents.push({ name, payload }); return true; },
        on: (_view: number, name: string, listener: (payload?: unknown) => unknown) => handlers.set(name, listener),
    };
    const ui = createUiClient({
        web,
        events: { emitServer: () => true },
        input: { controls: { acquire() { leases++; held++; return { release() { held--; return true; } }; } } },
        transitionGraceMs: 160,
        setTimer,
        clearTimer,
    });
    const menu = (id: string) => ({ id, type: "context", payload: { title: "Cauldron", options: [{ id: "brew", title: "Brew" }] } });

    // hmp-interact: a pick from a menu, answered by a progress one round trip later, inside the handoff window.
    ui.receiveRequest(menu("remote:menu"));
    handlers.get("ready")?.();
    assert.deepStrictEqual([view.focused, held], [true, 1]);
    handlers.get("response")?.({ id: "remote:menu", result: "brew" });
    ui.receiveRequest({ id: "remote:brew", type: "progress", payload: { label: "Brewing", duration: 15000 } });
    assert.strictEqual((pageEvents.at(-1)?.payload as { id: string }).id, "remote:brew");
    assert.deepStrictEqual({ shown: view.shown, focused: view.focused, held }, { shown: true, focused: false, held: 0 });
    assert.strictEqual(timers.size, 0);
    handlers.get("response")?.({ id: "remote:brew", result: true });
    assert.deepStrictEqual({ shown: view.shown, focused: view.focused, held }, { shown: false, focused: false, held: 0 });

    // A progress the player may cancel still takes over the menu's focus without a gap.
    ui.receiveRequest(menu("remote:menu-2"));
    handlers.get("response")?.({ id: "remote:menu-2", result: "brew" });
    ui.receiveRequest({ id: "remote:cancellable", type: "progress", payload: { label: "Brewing", duration: 15000, canCancel: true } });
    assert.deepStrictEqual({ shown: view.shown, focused: view.focused, held, leases }, { shown: true, focused: true, held: 1, leases: 2 });
    handlers.get("response")?.({ id: "remote:cancellable", result: false });
    [...timers.values()][0]();
    assert.deepStrictEqual({ shown: view.shown, focused: view.focused, held }, { shown: false, focused: false, held: 0 });
});

test("client validates local live edits and forwards remote ones untouched", async () => {
    const handlers = new Map<string, (payload?: unknown) => unknown>();
    const pageEvents: Array<{ name: string; payload: unknown }> = [];
    const serverEvents: Array<{ name: string; payload: unknown }> = [];
    const web = {
        createView: () => 5,
        destroyView: () => true,
        showView: () => true,
        hideView: () => true,
        focusView: () => true,
        emit: (_view: number, name: string, payload?: unknown) => { pageEvents.push({ name, payload }); return true; },
        on: (_view: number, name: string, listener: (payload?: unknown) => unknown) => handlers.set(name, listener),
    };
    const ui = createUiClient({ web, events: { emitServer: (name, payload) => serverEvents.push({ name, payload }) }, transitionGraceMs: 0 });
    const changes: Array<[string, unknown]> = [];
    const local = ui.input({ title: "Tune", fields: [{ name: "gap", label: "Gap", type: "range", min: 0, max: 100, step: 5 }] }, {
        onChange: (name, value) => changes.push([name, value]),
    });
    handlers.get("ready")?.();
    const request = pageEvents.find((event) => event.name === "request")?.payload as { id: string; payload: { live?: boolean } };
    assert.strictEqual(request.payload.live, true);
    assert.strictEqual(handlers.get("change")?.({ id: request.id, name: "gap", value: "35" }), true);
    assert.strictEqual(handlers.get("change")?.({ id: request.id, name: "gap", value: 36 }), false);
    assert.strictEqual(handlers.get("change")?.({ id: "stale", name: "gap", value: 40 }), false);
    assert.deepStrictEqual(changes, [["gap", 35]]);
    handlers.get("response")?.({ id: request.id, result: { gap: 40 } });
    assert.deepStrictEqual(await local, { gap: 40 });
    assert.strictEqual(serverEvents.length, 0);

    ui.receiveRequest({ id: "remote:live", type: "input", payload: { title: "Tune", live: true, fields: [{ name: "gap", label: "Gap", type: "range", min: 0, max: 100 }] } });
    assert.strictEqual(handlers.get("change")?.({ id: "remote:live", name: "gap", value: 999 }), true);
    assert.deepStrictEqual(parse(serverEvents.at(-1)?.payload), { id: "remote:live", name: "gap", value: 999 });
    assert.strictEqual(serverEvents.at(-1)?.name, "hmp-ui:change");
    handlers.get("response")?.({ id: "remote:live", result: null });

    ui.receiveRequest({ id: "remote:plain", type: "input", payload: { title: "Tune", fields: [{ name: "gap", label: "Gap", type: "range", min: 0, max: 100 }] } });
    const before = serverEvents.length;
    assert.strictEqual(handlers.get("change")?.({ id: "remote:plain", name: "gap", value: 5 }), false);
    assert.strictEqual(serverEvents.length, before);
});

test("client notifications remain unfocused and hide after the page reports idle", () => {
    const handlers = new Map<string, (payload?: unknown) => unknown>();
    let focused = 0;
    let hidden = 0;
    const web = {
        createView: () => 2,
        destroyView: () => true,
        showView: () => true,
        hideView: () => { hidden++; return true; },
        focusView: () => { focused++; return true; },
        emit: () => true,
        on: (_view: number, name: string, listener: (payload?: unknown) => unknown) => handlers.set(name, listener),
    };
    const ui = createUiClient({ web, events: { emitServer: () => true } });
    ui.notify("Hello");
    handlers.get("ready")?.();
    assert.strictEqual(focused, 0);
    handlers.get("idle")?.();
    assert.strictEqual(hidden, 1);
});

test("client keeps a toast on screen when the page's idle for the previous one arrives after it", () => {
    const handlers = new Map<string, (payload?: unknown) => unknown>();
    const page: Array<{ name: string; payload: unknown }> = [];
    let shown = false;
    let hidden = 0;
    const web = {
        createView: () => 3, destroyView: () => true,
        showView: () => { shown = true; return true; }, hideView: () => { shown = false; hidden++; return true; }, focusView: () => true,
        emit: (_view: number, name: string, payload?: unknown) => { page.push({ name, payload }); return true; },
        on: (_view: number, name: string, listener: (payload?: unknown) => unknown) => handlers.set(name, listener),
    };
    const ui = createUiClient({ web, events: { emitServer: () => true } });
    ui.notify("First");
    handlers.get("ready")?.();
    assert.strictEqual((page.at(-1)?.payload as { version?: number }).version, 1);
    // The page's last toast left and its idle is on the way when the next toast is sent.
    ui.notify("Second");
    assert.strictEqual((page.at(-1)?.payload as { version?: number }).version, 2);
    handlers.get("idle")?.(JSON.stringify({ contest: 0, toast: 1 }));
    assert.deepStrictEqual({ shown, hidden, visible: ui.status().notificationsVisible }, { shown: true, hidden: 0, visible: true });
    handlers.get("idle")?.(JSON.stringify({ contest: 0, toast: 2 }));
    assert.deepStrictEqual({ shown, hidden, visible: ui.status().notificationsVisible }, { shown: false, hidden: 1, visible: false });
    // A replaced page that names no toast is taken at its word, as before.
    ui.notify("Third");
    handlers.get("idle")?.();
    assert.deepStrictEqual({ shown, hidden }, { shown: false, hidden: 2 });
});

test("contest strips are normalized, server-sent and closed with null", () => {
    const { normalizeContest } = normalizeModule;
    assert.deepStrictEqual(normalizeContest({ left: " Poppy ", right: "Natsai", value: 3, key: "E", hint: "Press to push" }), {
        left: "Poppy", right: "Natsai", value: 1, title: undefined, key: "e", hint: "Press to push", result: undefined, detail: undefined, timeoutMs: 10000,
    });
    // A result closes sooner by default, and a key that is no key name is dropped rather than shown.
    const ended = normalizeContest({ left: "A", right: "B", value: Number.NaN, result: "lost", detail: "50 health lost", key: "<b>" });
    assert.deepStrictEqual([ended.value, ended.result, ended.timeoutMs, ended.key], [0.5, "lost", 4000, undefined]);
    assert.strictEqual(normalizeContest({ left: "A", right: "B", value: 0.5, result: "maybe" as never }).result, undefined);
    assert.throws(() => normalizeContest({ left: "", right: "B", value: 0.5 }), /sides/);
    const sent: Array<{ name: string; payload: unknown }> = [];
    const player: HmpUiPlayer = { id: 3, emit: (name, payload) => sent.push({ name, payload }) };
    const ui = createUiService<HmpUiPlayer>({ logger });
    assert.strictEqual(ui.contest(player, { left: "A", right: "B", value: 0.25, title: "Wand clash" }), true);
    assert.strictEqual(sent[0].name, "hmp-ui:contest");
    assert.strictEqual(parse(sent[0].payload).value, 0.25);
    ui.contest(player, null);
    assert.strictEqual(sent[1].payload, "null");
    // Nothing waits on a strip: it is no pending request.
    assert.strictEqual(ui.status().pending, 0);
});

test("client contest strips stay unfocused, name keys by layout and outlive dialogs", () => {
    const handlers = new Map<string, (payload?: unknown) => unknown>();
    const page: Array<{ name: string; payload: unknown }> = [];
    let focused = 0, hidden = 0, shown = 0;
    const web = {
        createView: () => 4, destroyView: () => true,
        showView: () => { shown++; return true; }, hideView: () => { hidden++; return true; }, focusView: () => { focused++; return true; },
        emit: (_view: number, name: string, payload?: unknown) => { page.push({ name, payload }); return true; },
        on: (_view: number, name: string, listener: (payload?: unknown) => unknown) => handlers.set(name, listener),
    };
    const ui = createUiClient({ web, events: { emitServer: () => true }, keyLabel: (key) => `[${key}]` });
    // One sent before the page is ready waits for it.
    assert.strictEqual(ui.receiveContest(JSON.stringify({ left: "A", right: "B", value: 0.7, key: "e", hint: "Press to push" })), true);
    assert.strictEqual(page.length, 0);
    handlers.get("ready")?.();
    assert.deepStrictEqual(page.at(-1), { name: "contest", payload: { left: "A", right: "B", value: 0.7, title: undefined, key: "e", keyLabel: "[e]", hint: "Press to push", result: undefined, detail: undefined, timeoutMs: 10000, version: 1 } });
    assert.strictEqual(focused, 0);
    assert.strictEqual(ui.status().contestVisible, true);
    // Closing dialogs leaves the strip on screen.
    ui.close("dialog answered");
    assert.strictEqual(hidden, 0);
    assert.notStrictEqual(page.at(-1)?.name, "contest");
    // A malformed strip is refused; null closes it, and the page's idle hides the view.
    assert.strictEqual(ui.receiveContest({ left: "", right: "B" }), false);
    assert.strictEqual(ui.receiveContest("null"), true);
    assert.deepStrictEqual(page.at(-1), { name: "contest", payload: null });
    // An idle the page sent before it saw the newest strip leaves that strip, and the view, alone.
    ui.receiveContest({ left: "A", right: "B", value: 0.4 });
    handlers.get("idle")?.(JSON.stringify({ contest: 1 }));
    assert.strictEqual(ui.status().contestVisible, true);
    assert.strictEqual(hidden, 0);
    handlers.get("idle")?.(JSON.stringify({ contest: 2 }));
    assert.strictEqual(ui.status().contestVisible, false);
    assert.strictEqual(hidden, 1);
    // A client resource can show one too; a layout table that throws falls back to the key's own name.
    const local = createUiClient({ web, events: { emitServer: () => true }, keyLabel: () => { throw new Error("unknown key"); } });
    local.contest({ left: "A", right: "B", value: 0.5, key: "f" });
    handlers.get("ready")?.();
    assert.strictEqual((page.at(-1)?.payload as { keyLabel?: string }).keyLabel, "F");
    assert.ok(shown >= 2);
});

test("registers the Arcanum world fonts once the server allows it", () => {
    const calls: Array<[string, unknown]> = [];
    const warnings: unknown[][] = [];
    const fonts = createWorldFonts({ fonts: { register: (family, faces) => { calls.push([family, faces]); } }, logger: { warn: (...args) => warnings.push(args) } });
    // Off on the server: nothing is registered, and a malformed message is ignored.
    assert.strictEqual(fonts.apply(JSON.stringify({ enabled: false })), false);
    assert.strictEqual(fonts.apply("{"), false);
    assert.deepStrictEqual(calls, []);
    // On: both families, from the files the build copies into dist/arcanum/fonts, once per session.
    assert.strictEqual(fonts.apply(JSON.stringify({ enabled: true })), true);
    assert.deepStrictEqual(calls, [
        ["arcanum-display", "dist/arcanum/fonts/Cinzel-Variable.ttf"],
        ["arcanum-body", { regular: "dist/arcanum/fonts/Spectral-Regular.ttf", bold: "dist/arcanum/fonts/Spectral-SemiBold.ttf" }],
    ]);
    assert.strictEqual(fonts.apply({ enabled: true }), false);
    assert.strictEqual(calls.length, 2);
    assert.deepStrictEqual(fonts.registered(), ["arcanum-display", "arcanum-body"]);
    assert.deepStrictEqual(warnings, []);

    // A host without Fonts registers nothing and does not throw.
    const older = createWorldFonts({ fonts: null, logger });
    assert.strictEqual(older.apply({ enabled: true }), false);
    assert.deepStrictEqual(older.registered(), []);

    // A face the host refuses is logged; the other family still registers.
    const refusals: unknown[][] = [];
    const refusing = createWorldFonts({
        fonts: { register: (family) => { if (family === "arcanum-display") throw new Error("not a font"); } },
        logger: { warn: (...args) => refusals.push(args) },
    });
    assert.strictEqual(refusing.apply({ enabled: true }), true);
    assert.deepStrictEqual(refusing.registered(), ["arcanum-body"]);
    assert.strictEqual(refusals.length, 1);
});

test("answers each client's world-font question once per connection", () => {
    const player = { id: 7, emit: (name: string, payload?: unknown) => { sent.push([name, payload]); return true; } };
    const sent: Array<[string, unknown]> = [];
    const on = createWorldFontsService({ enabled: true });
    assert.deepStrictEqual(on.fonts(), { display: "arcanum-display", body: "arcanum-body" });
    assert.strictEqual(on.ready(player), true);
    assert.strictEqual(on.ready(player), false, "a repeated ready is not answered again");
    assert.deepStrictEqual(sent, [["hmp-ui:world-fonts", JSON.stringify({ enabled: true })]]);
    on.disconnect(player);
    assert.strictEqual(on.ready(player), true);

    const off = createWorldFontsService({ enabled: false });
    assert.deepStrictEqual(off.fonts(), { display: "", body: "" });
    off.ready({ ...player, id: 8 });
    assert.deepStrictEqual(sent.at(-1), ["hmp-ui:world-fonts", JSON.stringify({ enabled: false })]);
});

test("loads worldFonts from the config file and the environment", () => {
    const Hmp = (file: Record<string, unknown>) => ({
        config: {
            load: <T>(_candidates: string | string[], options?: { defaults?: Partial<T> }) => ({ ...options?.defaults, ...file }) as T,
            merge: () => ({}) as never,
            env: { boolean: (value: unknown, fallback = false) => value === undefined ? fallback : /^(1|true|yes|on)$/i.test(String(value)), number: () => undefined, json: <T>(_value: unknown, fallback?: T) => fallback as T },
        },
    });
    assert.deepStrictEqual(loadConfig(Hmp({}), { env: {} }), { worldFonts: true });
    assert.deepStrictEqual(loadConfig(Hmp({ worldFonts: false }), { env: {} }), { worldFonts: false });
    assert.deepStrictEqual(loadConfig(Hmp({ worldFonts: true }), { env: { HMP_UI_WORLD_FONTS: "false" } }), { worldFonts: false });
});
