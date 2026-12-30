import assert = require("node:assert");
import configModule = require("../server/config");
import discordModule = require("../server/providers/discord");
import routesModule = require("../server/routes");
import serviceModule = require("../server/service");
import type { HmpLibServer } from "../../hmp-lib/types";
import type { HmpWebhookMessage } from "../types";
import type { Logger, WebhookDestinationConfig, WebhooksConfig } from "../server/internal";

const { loadConfig } = configModule;
const { createDiscordProvider } = discordModule;
const { registerRoutes } = routesModule;
const { createWebhookService } = serviceModule;

const logger: Logger = { debug() {}, info() {}, warn() {}, error() {} };
const routes = {
    gauntlet: { enabled: true, destination: "discord", only: [] },
    activities: { enabled: true, destination: "discord", only: ["duel:standard"] },
    spells: { enabled: true, destination: "discord", only: ["Crucio"] },
    housewars: { enabled: true, destination: "discord", only: ["courtyard"] },
    housePoints: { enabled: true, destination: "discord", only: ["hmp-housewars"] },
    duels: { enabled: true, destination: "discord", only: ["rated"] },
    moderation: { enabled: true, destination: "discord", only: ["warn", "ban", "unban"] },
};

function destination(overrides: Partial<WebhookDestinationConfig> = {}): WebhookDestinationConfig {
    return {
        id: "discord", enabled: true, provider: "discord",
        url: "https://discord.com/api/webhooks/123/token", urlEnv: "HMP_WEBHOOKS_DISCORD_URL",
        username: "Hogwarts MP", avatarUrl: "", minIntervalMs: 0, queueLimit: 10,
        maxAttempts: 3, retryBaseMs: 100, requestTimeoutMs: 5000,
        ...overrides,
    };
}

function serviceConfig(overrides: Partial<WebhookDestinationConfig> = {}): WebhooksConfig {
    const configured = destination(overrides);
    return { enabled: true, destinations: { [configured.id]: configured }, routes };
}

async function run(): Promise<void> {
    const provider = createDiscordProvider();
    assert.strictEqual(provider.validate(destination()), null);
    assert.match(provider.validate(destination({ url: "http://discord.com/api/webhooks/1/token" })) || "", /HTTPS/);
    assert.match(provider.validate(destination({ url: "https://example.com/hook" })) || "", /Discord/);
    const formatted = provider.request(destination(), {
        content: "hello",
        title: "A".repeat(300),
        description: "world",
        fields: [{ name: "Score", value: "42", inline: true }],
        color: 0x123456,
    });
    const discordBody = JSON.parse(formatted.body);
    assert.strictEqual(Array.from(discordBody.embeds[0].title).length, 256);
    assert.deepStrictEqual(discordBody.allowed_mentions, { parse: [] });
    assert.strictEqual(discordBody.embeds[0].fields[0].inline, true);

    const posted: Array<{ url: string; body: HmpWebhookMessage }> = [];
    const service = createWebhookService({
        config: serviceConfig(), logger, providers: [provider], sleep: async () => undefined,
        fetch: (async (url, init) => {
            posted.push({ url: String(url), body: JSON.parse(String(init?.body)) });
            return new Response(null, { status: 204 });
        }) as typeof fetch,
    });
    assert.strictEqual(service.send("discord", { title: "Duel complete", description: "Smoke won" }), true);
    assert.strictEqual(service.send("missing", { content: "ignored" }), false);
    assert.strictEqual(service.send("discord", {}), false);
    await service.idle();
    assert.strictEqual(posted.length, 1);
    assert.strictEqual(service.status().destinations[0].delivered, 1);
    assert.strictEqual(service.status().destinations[0].lastStatus, 204);

    const cooldowns: number[] = [];
    const paced = createWebhookService({
        config: serviceConfig({ minIntervalMs: 25 }), logger, providers: [provider],
        sleep: async (milliseconds) => { cooldowns.push(milliseconds); },
        fetch: (async () => new Response(null, { status: 204 })) as typeof fetch,
    });
    paced.send("discord", { content: "paced" });
    await paced.idle();
    assert.deepStrictEqual(cooldowns, [25]);

    const delays: number[] = [];
    let attempts = 0;
    const retrying = createWebhookService({
        config: serviceConfig(), logger, providers: [provider], sleep: async (milliseconds) => { delays.push(milliseconds); },
        fetch: (async () => {
            attempts++;
            return attempts === 1
                ? new Response(JSON.stringify({ retry_after: 0.25 }), { status: 429, headers: { "retry-after": "0.25" } })
                : new Response(null, { status: 204 });
        }) as typeof fetch,
    });
    assert.strictEqual(retrying.send("discord", { content: "retry me" }), true);
    await retrying.idle();
    assert.strictEqual(attempts, 2);
    assert.deepStrictEqual(delays, [250]);
    assert.strictEqual(retrying.status().destinations[0].delivered, 1);

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const deliveredTitles: string[] = [];
    let requestCount = 0;
    const bounded = createWebhookService({
        config: serviceConfig({ queueLimit: 2 }), logger, providers: [provider], sleep: async () => undefined,
        fetch: (async (_url, init) => {
            const body = JSON.parse(String(init?.body));
            deliveredTitles.push(body.embeds[0].title);
            requestCount++;
            if (requestCount === 1) await firstGate;
            return new Response(null, { status: 204 });
        }) as typeof fetch,
    });
    bounded.send("discord", { title: "first" });
    bounded.send("discord", { title: "oldest pending" });
    bounded.send("discord", { title: "third" });
    bounded.send("discord", { title: "newest" });
    releaseFirst();
    await bounded.idle();
    assert.deepStrictEqual(deliveredTitles, ["first", "third", "newest"]);
    assert.strictEqual(bounded.status().destinations[0].accepted, 4);
    assert.strictEqual(bounded.status().destinations[0].dropped, 1);

    // The built-in sleep: stop() must wake a pending backoff rather than leave its timer running.
    let offlineAttempts = 0;
    const offline = createWebhookService({
        config: serviceConfig({ retryBaseMs: 60000 }), logger, providers: [provider],
        fetch: (async () => { offlineAttempts++; throw new Error("offline"); }) as typeof fetch,
    });
    offline.send("discord", { content: "backs off for a minute" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(offlineAttempts, 1);
    const stoppedAt = Date.now();
    offline.stop();
    await offline.idle();
    assert.ok(Date.now() - stoppedAt < 1000, "stop() left the backoff sleeping");
    assert.strictEqual(offlineAttempts, 1);

    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const routed: Array<{ destination: string; message: HmpWebhookMessage }> = [];
    registerRoutes({
        events: { on: (name, handler) => handlers.set(name, handler) }, routes,
        send: (target, message) => { routed.push({ destination: target, message }); return true; },
    });
    handlers.get("hmp:activities:completed")?.({
        session: {
            activityId: "duel:standard", endedAt: "2026-09-05T12:00:00.000Z",
            participants: [{ playerId: 1, nickname: "Smoke", characterName: "Harry" }],
        },
        reason: "ko", result: { winnerId: 1 },
    });
    handlers.get("hmp:activities:completed")?.({ session: { activityId: "not-selected" } });
    handlers.get("hmp:spells:cast")?.({
        name: "crucio", player: { nickname: "Smoke" }, character: { name: "Harry" },
        entitled: false, advisory: true, receivedAt: "2026-09-05T12:00:00.000Z",
    });
    handlers.get("hmp-gauntlet:complete")?.({
        won: true, cancelled: false, wave: 5, waves: 5, score: 100,
        participants: [{ playerId: 1, nickname: "Smoke", character: "Harry" }],
    });
    assert.strictEqual(routed.length, 3);
    // One caster repeating one spell raises one alert in 30 seconds; another caster still raises their own.
    const cast = (id: number, name: string, receivedAt: string) => handlers.get("hmp:spells:cast")?.({ name, player: { id, nickname: `#${id}` }, advisory: true, receivedAt });
    for (let index = 0; index < 50; index++) cast(4, "Crucio", "2026-09-05T12:00:10.000Z");
    cast(5, "Crucio", "2026-09-05T12:00:10.000Z");
    assert.strictEqual(routed.length, 5);
    cast(4, "crucio", "2026-09-05T12:00:39.000Z");
    assert.strictEqual(routed.length, 5);
    cast(4, "Crucio", "2026-09-05T12:00:40.000Z");
    assert.strictEqual(routed.length, 6);
    assert.match(routed[0].message.fields?.[2].value || "", /Harry \(Smoke\)/);
    assert.match(routed[1].message.footer || "", /advisory/);
    assert.strictEqual(routed[2].message.title, "🏆 Gauntlet cleared");

    handlers.get("hmp-housewars:finished")?.({ stopped: true, arena: "courtyard", winner: "gryffindor" });
    handlers.get("hmp-housewars:finished")?.({ stopped: false, arena: "other", winner: "gryffindor" });
    handlers.get("hmp-housewars:finished")?.({
        stopped: false, arena: "Courtyard", winner: "slytherin",
        score: { slytherin: 2, gryffindor: 1, ravenclaw: null }, housePoints: { slytherin: 60, gryffindor: 10 },
        finishedAt: "2026-09-05T12:01:00.000Z",
    });
    handlers.get("hmp-housewars:finished")?.({
        stopped: false, arena: "courtyard", winner: null,
        score: { slytherin: 1, gryffindor: 1 }, housePoints: {},
        finishedAt: "2026-09-05T12:01:30.000Z",
    });
    assert.strictEqual(routed.length, 8);
    assert.strictEqual(routed[6].message.title, "Slytherin wins house battle");
    assert.strictEqual(routed[6].message.color, 0x2a623d);
    assert.strictEqual(routed[6].message.timestamp, "2026-09-05T12:01:00.000Z");
    assert.deepStrictEqual(routed[6].message.fields?.map((field) => field.value), ["Slytherin", "Slytherin 2 · Gryffindor 1", "Courtyard", "Slytherin 60 · Gryffindor 10"]);
    assert.strictEqual(routed[7].message.title, "House battle ends level");
    assert.strictEqual(routed[7].message.color, 0x5865f2);

    handlers.get("hmp:houses:points")?.({ transaction: { house: "gryffindor", amount: 50, resource: "other", reason: "skip" } });
    handlers.get("hmp:houses:points")?.({ transaction: { house: "gryffindor", amount: null, resource: "hmp-housewars", reason: "bad" } });
    handlers.get("hmp:houses:points")?.({
        transaction: { house: "gryffindor", amount: -15, resource: "hmp-housewars", reason: "penalty", balanceAfter: 99, completedAt: new Date("2026-09-05T12:02:00.000Z") },
        standing: { points: 85 },
    });
    handlers.get("hmp:houses:points")?.({
        transaction: { house: "ravenclaw", amount: 25, resource: "hmp-housewars", reason: "win", balanceAfter: 120, completedAt: "2026-09-05 12:02:30" },
    });
    assert.strictEqual(routed.length, 10);
    assert.strictEqual(routed[8].message.title, "-15 points for Gryffindor");
    assert.strictEqual(routed[8].message.color, 0xed4245);
    assert.strictEqual(routed[8].message.timestamp, "2026-09-05T12:02:00.000Z");
    assert.deepStrictEqual(routed[8].message.fields?.map((field) => field.value), ["Gryffindor", "-15", "85", "hmp-housewars", "penalty"]);
    assert.strictEqual(routed[9].message.title, "+25 points for Ravenclaw");
    assert.strictEqual(routed[9].message.color, 0x3ba55d);
    assert.strictEqual(routed[9].message.timestamp, "2026-09-05T12:02:30.000Z");
    assert.deepStrictEqual(routed[9].message.fields?.map((field) => field.value), ["Ravenclaw", "+25", "120", "hmp-housewars", "win"]);

    handlers.get("hmp:duels:rated")?.({ match: { rated: false, winnerName: "Harry", loserName: "Draco", reason: "ko" }, unrated: "repeat" });
    handlers.get("hmp:duels:rated")?.({
        match: {
            rated: true, winnerName: "Harry", loserName: "Draco", reason: "ko",
            winner: { before: 1000, after: 1016, delta: 16 }, loser: { before: 1000, after: 984, delta: -16 },
            createdAt: new Date("2026-09-05T12:03:00.000Z"),
        },
        unrated: null,
    });
    assert.strictEqual(routed.length, 11);
    assert.strictEqual(routed[10].message.title, "Harry won a duel");
    assert.strictEqual(routed[10].message.timestamp, "2026-09-05T12:03:00.000Z");
    assert.deepStrictEqual(routed[10].message.fields?.map((field) => field.value), ["Harry (1016, +16)", "Draco (984, -16)", "ko", "Yes"]);

    handlers.get("hmp:admin:moderation")?.({ action: "constructor", actorName: "Bad" });
    handlers.get("hmp:admin:moderation")?.({ action: "kick", actorName: "Minerva", targetName: "Harry", reason: "AFK" });
    handlers.get("hmp:admin:moderation")?.({
        action: "WARN", actorName: "Minerva", targetName: "Harry", warningId: 4, reason: "Spam",
        at: "2026-09-05T12:05:00.000Z",
    });
    handlers.get("hmp:admin:moderation")?.({
        action: "ban", actorName: "Minerva", targetName: "Harry", banId: 7, hours: 2,
        reason: "Griefing", expiresAt: "2026-09-05 14:05:00", at: "2026-09-05T12:05:10.000Z",
    });
    handlers.get("hmp:admin:moderation")?.({
        action: "ban", actorName: "Minerva", targetName: "Harry", banId: 8, hours: 0,
        reason: "Severe", expiresAt: null, at: "2026-09-05T12:05:20.000Z",
    });
    handlers.get("hmp:admin:moderation")?.({
        action: "ban", actorName: "Minerva", targetName: "Harry", banId: 9, hours: Number.NaN,
        reason: "Malformed", expiresAt: "not-a-date", at: "2026-09-05T12:05:25.000Z",
    });
    handlers.get("hmp:admin:moderation")?.({
        action: "unban", actorName: "Minerva", targetName: null, banId: 7,
        reason: "Appeal accepted", at: "2026-09-05T12:05:30.000Z",
    });
    assert.strictEqual(routed.length, 16);
    assert.strictEqual(routed[11].message.title, "Player warned");
    assert.strictEqual(routed[11].message.color, 0xfee75c);
    assert.strictEqual(routed[11].message.timestamp, "2026-09-05T12:05:00.000Z");
    assert.deepStrictEqual(routed[11].message.fields?.map((field) => [field.name, field.value]), [["Staff", "Minerva"], ["Target", "Harry"], ["Warning ID", "4"], ["Reason", "Spam"]]);
    assert.strictEqual(routed[12].message.title, "Player banned");
    assert.strictEqual(routed[12].message.color, 0xed4245);
    assert.strictEqual(routed[12].message.timestamp, "2026-09-05T12:05:10.000Z");
    assert.deepStrictEqual(routed[12].message.fields?.map((field) => [field.name, field.value]), [["Staff", "Minerva"], ["Target", "Harry"], ["Ban ID", "7"], ["Duration", "2h"], ["Expires", "2026-09-05T14:05:00.000Z"], ["Reason", "Griefing"]]);
    assert.strictEqual(routed[13].message.timestamp, "2026-09-05T12:05:20.000Z");
    assert.deepStrictEqual(routed[13].message.fields?.map((field) => [field.name, field.value]), [["Staff", "Minerva"], ["Target", "Harry"], ["Ban ID", "8"], ["Duration", "Permanent"], ["Reason", "Severe"]]);
    assert.deepStrictEqual(routed[14].message.fields?.map((field) => [field.name, field.value]), [["Staff", "Minerva"], ["Target", "Harry"], ["Ban ID", "9"], ["Duration", "—"], ["Reason", "Malformed"]]);
    assert.strictEqual(routed[15].message.title, "Ban revoked");
    assert.strictEqual(routed[15].message.color, 0x3ba55d);
    assert.strictEqual(routed[15].message.timestamp, "2026-09-05T12:05:30.000Z");
    assert.deepStrictEqual(routed[15].message.fields?.map((field) => [field.name, field.value]), [["Staff", "Minerva"], ["Ban ID", "7"], ["Reason", "Appeal accepted"]]);

    const disabledEvents: string[] = [];
    registerRoutes({
        events: { on: (name) => disabledEvents.push(name) },
        routes: {
            ...routes,
            housewars: { enabled: false, destination: "discord", only: [] },
            housePoints: { enabled: false, destination: "discord", only: [] },
            duels: { enabled: false, destination: "discord", only: [] },
            moderation: { enabled: false, destination: "discord", only: [] },
        },
        send: () => true,
    });
    assert.deepStrictEqual(disabledEvents, ["hmp-gauntlet:complete", "hmp:activities:completed", "hmp:spells:cast"]);

    const kickRouted: HmpWebhookMessage[] = [];
    const kickHandlers = new Map<string, (...args: unknown[]) => unknown>();
    registerRoutes({
        events: { on: (name, handler) => kickHandlers.set(name, handler) },
        routes: { ...routes, moderation: { enabled: true, destination: "discord", only: [] } },
        send: (_target, message) => { kickRouted.push(message); return true; },
    });
    kickHandlers.get("hmp:admin:moderation")?.({
        action: "kick", actorName: "Minerva", targetName: "Harry", reason: "AFK", at: "2026-09-05T12:06:00.000Z",
    });
    assert.strictEqual(kickRouted.length, 1);
    assert.strictEqual(kickRouted[0].title, "Player kicked");
    assert.strictEqual(kickRouted[0].color, 0xf0b232);
    assert.strictEqual(kickRouted[0].timestamp, "2026-09-05T12:06:00.000Z");
    assert.deepStrictEqual(kickRouted[0].fields?.map((field) => [field.name, field.value]), [["Staff", "Minerva"], ["Target", "Harry"], ["Reason", "AFK"]]);

    const unratedRouted: HmpWebhookMessage[] = [];
    const unratedHandlers = new Map<string, (...args: unknown[]) => unknown>();
    registerRoutes({
        events: { on: (name, handler) => unratedHandlers.set(name, handler) },
        routes: { ...routes, duels: { enabled: true, destination: "discord", only: [] } },
        send: (_target, message) => { unratedRouted.push(message); return true; },
    });
    unratedHandlers.get("hmp:duels:rated")?.({
        match: { rated: false, winnerName: "Harry", loserName: "Draco", reason: "ko", winner: { after: null, delta: null }, loser: null, createdAt: "2026-09-05 12:04:00" },
        unrated: "repeat",
    });
    assert.strictEqual(unratedRouted.length, 1);
    assert.strictEqual(unratedRouted[0].color, 0x5865f2);
    assert.strictEqual(unratedRouted[0].timestamp, "2026-09-05T12:04:00.000Z");
    assert.deepStrictEqual(unratedRouted[0].fields?.map((field) => field.value), ["Harry", "Draco", "ko", "No (repeat)"]);

    const fakeHmp = {
        config: {
            load: (_path: string, options: { defaults: Record<string, unknown> }) => ({ ...options.defaults, enabled: true }),
            env: { boolean: (value: unknown, fallback: boolean) => value === undefined ? fallback : String(value) === "true" },
        },
    } as unknown as HmpLibServer;
    const loaded = loadConfig(fakeHmp, { env: { HMP_WEBHOOKS_DISCORD_URL: destination().url } });
    assert.strictEqual(loaded.enabled, true);
    assert.strictEqual(loaded.destinations.discord.url, destination().url);
    assert.strictEqual(loaded.routes.housewars.enabled, false);
    assert.strictEqual(loaded.routes.housePoints.enabled, false);
    assert.strictEqual(loaded.routes.duels.enabled, false);
    assert.strictEqual(loaded.routes.moderation.enabled, false);
    assert.strictEqual(loaded.routes.moderation.destination, "discord");
    assert.deepStrictEqual(loaded.routes.moderation.only, []);

    assert.strictEqual(service.stop(), 0);
    assert.strictEqual(service.status().state, "stopped");
    assert.strictEqual(service.send("discord", { content: "after stop" }), false);
    console.log("hmp-webhooks tests passed");
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
