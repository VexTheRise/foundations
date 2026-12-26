import assert = require("node:assert");
import fs = require("node:fs");
import os = require("node:os");
import path = require("node:path");
import text = require("../shared/text");
import number = require("../shared/number");
import position = require("../shared/position");
import validation = require("../shared/validation");
import rateLimit = require("../shared/rate-limit");
import locale = require("../shared/locale");
import logger = require("../shared/logger");
import config = require("../server/config");
import playerModule = require("../server/player");
import commandModule = require("../server/command");
import inputModule = require("../client/input");
import type { HmpPlayerLike } from "../types";

const { createPlayerApi } = playerModule;
const { createCommandApi } = commandModule;
const { createInputApi } = inputModule;

function hasCode(error: unknown, code: string): boolean {
    return error instanceof Error && "code" in error && error.code === code;
}

function sharedContracts() {
    assert.strictEqual(text.clean("  hello\t\u0000world  ", 20), "hello world");
    assert.strictEqual(text.clean("one\r\n two\n\n\nthree", { multiline: true, maxLength: 100, maxLines: 3 }), "one\ntwo\n");
    assert.strictEqual(text.slug("  Déjà Vu & Accio!  "), "deja-vu-accio");
    assert.strictEqual(text.isId("robes:open_1"), true);
    assert.strictEqual(text.isId("bad id"), false);
    assert.strictEqual(text.truncate("abcdefgh", 5), "abcd…");

    assert.strictEqual(number.finite("4.5"), 4.5);
    assert.strictEqual(number.finite("bad", 7), 7);
    assert.strictEqual(number.integer("4", 0), 4);
    assert.strictEqual(number.clamp(11, 0, 10), 10);
    assert.strictEqual(number.between(10, 0, 10), true);
    assert.throws(() => number.clamp(1, 2, 1), /minimum/);

    assert.deepStrictEqual(position.read({ position: { x: "1", y: 2, z: 3 } }), { x: 1, y: 2, z: 3 });
    assert.strictEqual(position.distance({ x: 0, y: 0, z: 0 }, { x: 3, y: 4, z: 0 }), 5);
    assert.strictEqual(position.within({ x: 0, y: 0, z: 0 }, { x: 3, y: 4, z: 0 }, 5), true);
    assert.strictEqual(position.distance(null as unknown as { x: number; y: number; z: number }, {} as { x: number; y: number; z: number }), Infinity);

    assert.strictEqual(validation.string("  Accio ", { minLength: 2, maxLength: 10 }), "Accio");
    assert.strictEqual(validation.number("7", { coerce: true, integer: true, min: 1 }), 7);
    assert.strictEqual(validation.boolean("off", { coerce: true }), false);
    assert.deepStrictEqual(validation.array(["1", "2"], {
        item: (value, options) => validation.number(value, { ...options, coerce: true, integer: true }),
    }), [1, 2]);
    assert.strictEqual(validation.oneOf("red", ["red", "blue"]), "red");
    assert.throws(() => validation.string("", { name: "spell", minLength: 1 }), /spell/);
    assert.throws(() => validation.number(NaN), /finite number/);

    let clock = 1000;
    let dropped = 0;
    const limiter = rateLimit.create({ limit: 2, windowMs: 100, now: () => clock, onDrop: () => dropped++ });
    assert.strictEqual(limiter.allow("wizard"), true);
    assert.strictEqual(limiter.allow("wizard"), true);
    assert.strictEqual(limiter.allow("wizard"), false);
    assert.strictEqual(dropped, 1);
    assert.deepStrictEqual(limiter.check("wizard"), {
        key: "wizard", allowed: false, limit: 2, used: 2, remaining: 0, dropped: 1, resetAt: 1100,
    });
    clock = 1100;
    assert.strictEqual(limiter.allow("wizard"), true);
    clock = 1400;
    assert.strictEqual(limiter.sweep(), 1);

    const language = locale.create({
        en: { greeting: "Welcome, {name}.", nested: { value: "fallback" } },
        fr: { greeting: "Bienvenue, {name}." },
    }, { locale: "fr", fallback: "en" });
    assert.strictEqual(language.t("greeting", { name: "Poppy" }), "Bienvenue, Poppy.");
    assert.strictEqual(language.t("nested.value"), "fallback");
    assert.strictEqual(language.t("missing.key"), "missing.key");
    language.setLocale("en");
    assert.strictEqual(language.getLocale(), "en");

    const calls: unknown[][] = [];
    const write = (level: string, args: unknown[]): void => { calls.push([level, ...args]); };
    const sink: Pick<Console, "debug" | "info" | "warn" | "error" | "log"> = {
        debug: (...args: unknown[]) => write("debug", args),
        info: (...args: unknown[]) => write("info", args),
        warn: (...args: unknown[]) => write("warn", args),
        error: (...args: unknown[]) => write("error", args),
        log: (...args: unknown[]) => write("log", args),
    };
    const log = logger.create("robes", { level: "warn", sink });
    assert.strictEqual(log.info("hidden"), false);
    assert.strictEqual(log.warn("visible"), true);
    log.child("shop", { id: 7 }).error("failed");
    assert.deepStrictEqual(calls[0], ["warn", "[robes]", "visible"]);
    assert.deepStrictEqual(calls[1], ["error", "[robes:shop]", "failed", { id: 7 }]);
}

function configContract() {
    const merged = config.merge<Record<string, unknown>>(
        { enabled: true, nested: { first: 1 }, list: [1] },
        { nested: { second: 2 }, list: [2] },
        JSON.parse('{"__proto__":{"polluted":true}}'),
    );
    assert.deepStrictEqual(merged, { enabled: true, nested: { first: 1, second: 2 }, list: [2] });
    assert.strictEqual(({} as Record<string, unknown>).polluted, undefined);
    assert.strictEqual(config.env.boolean("yes"), true);
    assert.strictEqual(config.env.boolean("off"), false);
    assert.strictEqual(config.env.number("12", 0, { integer: true, min: 1 }), 12);
    assert.deepStrictEqual(config.env.json('{"house":"Ravenclaw"}'), { house: "Ravenclaw" });

    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "hmp-lib-test-"));
    try {
        const file = path.join(temp, "resource.config.js");
        fs.writeFileSync(file, "module.exports = { nested: { configured: true }, limit: 4 };\n");
        const loaded = config.load(file, { defaults: { enabled: true, nested: { defaulted: true } }, required: true });
        assert.deepStrictEqual(loaded, {
            enabled: true,
            nested: { defaulted: true, configured: true },
            limit: 4,
        });
        assert.deepStrictEqual(config.load("missing.js", { cwd: temp, defaults: { enabled: false } }), { enabled: false });
        assert.throws(() => config.load("missing.js", { cwd: temp, required: true }), (error) => hasCode(error, "HMP_CONFIG_NOT_FOUND"));
    } finally {
        fs.rmSync(temp, { recursive: true, force: true });
    }
}

async function playerAndCommandContract() {
    const chats: Array<[number, string]> = [];
    const players: HmpPlayerLike[] = [
        { id: 1, nickname: "Poppy", connected: true, sendChat: (message: string) => { chats.push([1, message]); } },
        { id: 2, nickname: "Natsai", connected: true, sendChat: (message: string) => { chats.push([2, message]); } },
        { id: 3, nickname: "natsai", connected: true, sendChat: (message: string) => { chats.push([3, message]); } },
    ];
    const player = createPlayerApi(() => players);
    assert.strictEqual(player.byId("1"), players[0]);
    assert.strictEqual(player.find("me", players[1]), players[1]);
    assert.strictEqual(player.find("#2"), players[1]);
    assert.strictEqual(player.resolve("NATSAI").reason, "ambiguous");
    assert.strictEqual(player.find("Natsai", null, { caseSensitive: true }), players[1]);
    assert.strictEqual(player.format(players[0]), "Poppy (#1)");

    const errors: unknown[] = [];
    const commands = createCommandApi({ player, logger: { error: (message: unknown) => errors.push(message) > 0 } });
    const router = commands.createRouter({ prefix: "[test]" });
    let handled = 0;
    const remove = router.register("greet", {
        aliases: ["hello"],
        usage: "/greet <player>",
        guard: ({ args }) => args[0] ? true : "Choose a player.",
    }, ({ args, findPlayer, reply }) => {
        handled++;
        reply(`Hello ${findPlayer(args[0])?.nickname}.`);
    });

    assert.strictEqual(await router.handle(players[0], "/hello #2", "hello", ["#2"]), true);
    assert.strictEqual(handled, 1);
    assert.deepStrictEqual(chats.pop(), [1, "[test] Hello Natsai."]);
    assert.strictEqual(await router.handle(players[0], "/greet", "greet", []), true);
    assert.deepStrictEqual(chats.pop(), [1, "[test] Choose a player."]);
    assert.strictEqual(await router.handle(players[0], "/unknown", "unknown", []), false);
    assert.strictEqual(router.list().length, 1);
    assert.strictEqual(remove(), true);
    assert.strictEqual(router.get("greet"), null);

    router.register("fail", () => { throw new Error("expected command failure"); });
    await router.handle(players[0], "/fail", "fail", []);
    assert.match(String(errors[0]), /expected command failure/);
    assert.deepStrictEqual(chats.pop(), [1, "[test] The command could not be completed."]);

    // The host throws on any use of a player who left while the command waited.
    router.register("slow", async ({ reply }) => { await Promise.resolve(); reply("done"); });
    const leaver = { ...players[0], sendChat() { throw new Error("Entity handle '1' is not valid!"); } };
    assert.strictEqual(await router.handle(leaver, "/slow", "slow", []), true);
    assert.strictEqual(await router.handle(leaver, "/fail", "fail", []), true);
}

function inputContract() {
    const bound = new Map<string, (key: string, state: "down" | "up") => void>();
    const controlCalls: boolean[] = [];
    const warnings: unknown[][] = [];
    let physicalDown = false;
    const input = createInputApi({
        key: {
            bind(key: string, _state: "both", handler: (key: string, state: "down" | "up") => void) { bound.set(key, handler); return true; },
            unbind(key: string, _state: "both", handler: (key: string, state: "down" | "up") => void) { if (bound.get(key) !== handler) return false; return bound.delete(key); },
            isDown: () => physicalDown,
        },
        game: { lockControls(value: boolean) { controlCalls.push(value); }, areControlsLocked: () => controlCalls.at(-1) === true },
        console: { warn: (...args: unknown[]) => warnings.push(args), error: () => undefined },
    });

    const inventory = input.controls.acquire({ resource: "hmp-inventory", id: "screen" });
    const characters = input.controls.acquire({ resource: "hmp-characters", id: "screen" });
    assert.deepStrictEqual(controlCalls, [true]);
    assert.strictEqual(inventory.release(), true);
    assert.deepStrictEqual(controlCalls, [true]);
    assert.strictEqual(input.cleanup("hmp-characters"), 1);
    assert.deepStrictEqual(controlCalls, [true, false]);
    assert.strictEqual(characters.release(), false);
    assert.throws(() => input.controls.acquire({ resource: "bad resource", id: "screen" }), /namespaced identifier/);

    const fired: string[] = [];
    input.shortcuts.register({ resource: "hmp-interact", id: "use", key: "f", priority: 0, handler: () => fired.push("interact") });
    input.shortcuts.register({ resource: "hmp-spell", id: "cast", key: "f", priority: 10, handler: () => fired.push("spell") });
    bound.get("f")?.("f", "down");
    assert.deepStrictEqual(fired, ["spell"]);
    input.shortcuts.register({ resource: "hmp-duel", id: "cast", key: "f", priority: 10, handler: () => fired.push("duel") });
    bound.get("f")?.("f", "down");
    assert.deepStrictEqual(fired, ["spell"]);
    assert.strictEqual(warnings.length, 1);
    assert.strictEqual(input.status().conflicts, 1);
    assert.strictEqual(input.shortcuts.setEnabled("cast", false, "hmp-duel"), true);
    bound.get("f")?.("f", "down");
    assert.deepStrictEqual(fired, ["spell", "spell"]);
    assert.strictEqual(input.shortcuts.rebind("cast", "g", "hmp-spell"), true);
    assert.ok(bound.has("g"));
    assert.strictEqual(input.cleanup("hmp-spell"), 1);
    assert.strictEqual(bound.has("g"), false);
    physicalDown = true;
    assert.strictEqual(input.shortcuts.isDown("f"), true);
    input.stop();
    assert.strictEqual(bound.size, 0);
}

function keybindContract() {
    const bound = new Map<string, (key: string, state: "down" | "up") => void>();
    const defined = new Map<string, { label: string; category: string; key: string }>();
    const playerKeys = new Map<string, string | null>();
    const listeners = new Map<string, (id: string) => unknown>();
    const warnings: unknown[][] = [];
    const keybinds = {
        define(id: string, options: { label: string; category: string; key: string }) {
            if (["escape", "f9", "f12"].includes(options.key)) throw new RangeError(`the Controls page cannot offer '${options.key}'`);
            defined.set(id, options);
        },
        undefine(id: string) { defined.delete(id); },
        getKey(id: string) {
            if (!defined.has(id)) throw new TypeError(`no keybind '${id}'`);
            return playerKeys.has(id) ? playerKeys.get(id)! : defined.get(id)!.key;
        },
    };
    const input = createInputApi({
        key: {
            bind(key: string, _state: "both", handler: (key: string, state: "down" | "up") => void) { bound.set(key, handler); return true; },
            unbind(key: string, _state: "both", handler: (key: string, state: "down" | "up") => void) { if (bound.get(key) !== handler) return false; return bound.delete(key); },
            isDown: () => false,
        },
        game: { lockControls() {}, areControlsLocked: () => false },
        console: { warn: (...args: unknown[]) => warnings.push(args), error: () => undefined },
        keybinds,
        events: { on(eventName: string, listener: (id: string) => unknown) { listeners.set(eventName, listener); } },
    });
    const press = (id: string) => { listeners.get("keybindPressed")!(id); listeners.get("keybindReleased")!(id); };

    const fired: string[] = [];
    // A labelled shortcut becomes a Controls row and is dispatched by id; an unlabelled one stays on Key.bind.
    input.shortcuts.register({ resource: "hmp-interact", id: "interact", key: "f", label: "Interact", category: "Interaction", handler: () => fired.push("interact") });
    assert.deepStrictEqual(defined.get("hmp-interact.interact"), { label: "Interact", category: "Interaction", key: "f" });
    assert.strictEqual(bound.has("f"), false, "a keybind binds no raw key");
    assert.deepStrictEqual(input.shortcuts.get("interact", "hmp-interact"), { id: "interact", resource: "hmp-interact", key: "f", bound: true, state: "down", priority: 0, enabled: true, label: "Interact", category: "Interaction", keybind: "hmp-interact.interact" });
    press("hmp-interact.interact");
    assert.deepStrictEqual(fired, ["interact"], "down fires; up is not this shortcut's state");
    press("someone-else.interact");
    assert.deepStrictEqual(fired, ["interact"], "an id hmp-lib never defined is ignored");

    // The player's pick from Controls is read when needed: no event announces it.
    playerKeys.set("hmp-interact.interact", "G");
    assert.strictEqual(input.shortcuts.get("interact", "hmp-interact")?.key, "g");
    // A row left on no key Key.bind can name reports its default, unbound.
    playerKeys.set("hmp-interact.interact", null);
    assert.deepStrictEqual(input.shortcuts.list("hmp-interact").map(({ key, bound }) => ({ key, bound })), [{ key: "f", bound: false }]);
    // The Controls page matched the press to its row, from the primary or the alternative key, and getKey names only
    // one of them: a keybind press runs its own row and is never ranked against Key.bind shortcuts.
    playerKeys.set("hmp-interact.interact", "f");
    let guarding = true;
    input.shortcuts.register({ resource: "hmp-emotes", id: "place", key: "f", priority: 1000, when: () => guarding, handler: () => fired.push("place") });
    press("hmp-interact.interact"); // the player's alternative key, G
    assert.deepStrictEqual(fired, ["interact", "interact"], "a higher-priority Key.bind on the primary key neither swallows it nor runs");
    bound.get("f")!("f", "down");
    assert.deepStrictEqual(fired, ["interact", "interact", "place"], "Key.bind shortcuts still rank among themselves");
    guarding = false;
    press("hmp-interact.interact");
    assert.deepStrictEqual(fired, ["interact", "interact", "place", "interact"]);
    // A row's `when` and `enabled` still hold.
    assert.strictEqual(input.shortcuts.setEnabled("interact", false, "hmp-interact"), true);
    press("hmp-interact.interact");
    assert.strictEqual(fired.length, 4);
    assert.strictEqual(input.shortcuts.setEnabled("interact", true, "hmp-interact"), true);

    // Rows sharing a key are the player's to settle on the Controls page: each press runs the row it names.
    input.shortcuts.register({ resource: "hmp-spell", id: "cast", key: "f", label: "Cast", handler: () => fired.push("cast") });
    press("hmp-interact.interact");
    press("hmp-spell.cast");
    assert.deepStrictEqual(fired.slice(4), ["interact", "cast"]);
    assert.strictEqual(input.status().conflicts, 0);
    assert.strictEqual(warnings.length, 0);
    assert.strictEqual(input.shortcuts.setEnabled("cast", false, "hmp-spell"), true);
    playerKeys.set("hmp-interact.interact", "g");

    // Two owners whose names join to one row id: the second stays on Key.bind and says why.
    input.shortcuts.register({ resource: "hmp-spell.cast", id: "x", key: "j", label: "One", handler: () => undefined });
    input.shortcuts.register({ resource: "hmp-spell", id: "cast.x", key: "k", label: "Two", handler: () => undefined });
    assert.strictEqual(input.shortcuts.get("cast.x", "hmp-spell")?.keybind, null);
    assert.ok(bound.has("k"));
    assert.match(String(warnings.at(-1)?.[0]), /hmp-spell:cast\.x stays on Key\.bind 'k'.*hmp-spell\.cast:x already holds the row 'hmp-spell\.cast\.x'/);
    assert.strictEqual(input.cleanup("hmp-spell.cast"), 1);
    assert.strictEqual(input.shortcuts.unregister("cast.x", "hmp-spell"), true);
    assert.strictEqual(bound.has("k"), false);

    // A key the Controls page refuses stays on Key.bind, as on an older host.
    input.shortcuts.register({ resource: "hmp-audio", id: "voice-up", key: "f12", label: "Voices louder", handler: () => fired.push("louder") });
    assert.strictEqual(input.shortcuts.get("voice-up", "hmp-audio")?.keybind, null);
    assert.ok(bound.has("f12"));
    assert.match(String(warnings.at(-1)?.[0]), /stays on Key\.bind 'f12'/);
    bound.get("f12")!("f12", "down");
    assert.strictEqual(fired.at(-1), "louder");

    // A server rebind changes the default; the player's own pick still wins.
    assert.strictEqual(input.shortcuts.rebind("interact", "e", "hmp-interact"), true);
    assert.strictEqual(defined.get("hmp-interact.interact")?.key, "e");
    assert.strictEqual(input.shortcuts.get("interact", "hmp-interact")?.key, "g");
    playerKeys.delete("hmp-interact.interact");
    assert.strictEqual(input.shortcuts.get("interact", "hmp-interact")?.key, "e");
    // Rebound to a key Controls refuses, it moves to Key.bind.
    assert.strictEqual(input.shortcuts.rebind("interact", "escape", "hmp-interact"), true);
    assert.strictEqual(defined.has("hmp-interact.interact"), false);
    assert.ok(bound.has("escape"));

    assert.strictEqual(input.status().keybinds, 1);
    assert.strictEqual(input.cleanup("hmp-spell"), 1);
    assert.strictEqual(defined.has("hmp-spell.cast"), false, "a stopped resource's rows leave the Controls page");
    input.shortcuts.register({ resource: "hmp-duels", id: "clash-push", key: "e", label: "Push", handler: () => undefined });
    input.stop();
    assert.strictEqual(defined.size, 0);
    assert.strictEqual(bound.size, 0);
    listeners.get("keybindPressed")!("hmp-duels.clash-push");

    // A host without Keybinds (before ArcaneMP 1.18) keeps every shortcut on Key.bind, labels or not.
    const older = new Map<string, unknown>();
    const legacy = createInputApi({
        key: { bind(key: string) { older.set(key, true); return true; }, unbind(key: string) { return older.delete(key); }, isDown: () => false },
        game: { lockControls() {}, areControlsLocked: () => false },
        events: { on() {} },
    });
    legacy.shortcuts.register({ resource: "hmp-interact", id: "interact", key: "f", label: "Interact", handler: () => undefined });
    assert.ok(older.has("f"));
    assert.strictEqual(legacy.shortcuts.get("interact")?.keybind, null);
    assert.strictEqual(legacy.shortcuts.get("interact")?.bound, true);
    assert.strictEqual(legacy.status().keybinds, 0);
    legacy.stop();
}

(async () => {
    sharedContracts();
    configContract();
    inputContract();
    keybindContract();
    await playerAndCommandContract();
    console.log("hmp-lib source contract passed");
})().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
});
// Source-level TypeScript tests.
