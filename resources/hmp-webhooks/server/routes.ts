import type { HmpWebhookField, HmpWebhookMessage } from "../types";
import type { RouteOptions, WebhookRouteConfig } from "./internal";

interface Participant {
    playerId?: unknown;
    nickname?: unknown;
    character?: unknown;
    characterName?: unknown;
}

const text = (value: unknown, fallback = "—"): string => {
    const output = String(value ?? "").trim();
    return output || fallback;
};

function safeJson(value: unknown, maximum = 1000): string {
    try {
        const encoded = JSON.stringify(value);
        return encoded ? Array.from(encoded).slice(0, maximum).join("") : "—";
    } catch (_) {
        return "—";
    }
}

function nameList(value: unknown): string {
    if (!Array.isArray(value) || !value.length) return "—";
    return value.map((raw) => {
        const participant = raw && typeof raw === "object" ? raw as Participant : {};
        const character = text(participant.characterName ?? participant.character, "");
        const nickname = text(participant.nickname, "");
        const fallback = participant.playerId === undefined ? "unknown" : `#${participant.playerId}`;
        const primary = character || nickname || fallback;
        return character && nickname && character !== nickname ? `${character} (${nickname})` : primary;
    }).join(", ");
}

const SPELL_ALERT_INTERVAL_MS = 30_000;
const HOUSE_COLORS: Record<string, number> = {
    gryffindor: 0xae0001,
    slytherin: 0x2a623d,
    ravenclaw: 0x222f5b,
    hufflepuff: 0xecb939,
};
const MODERATION_META: Record<string, { title: string; color: number }> = {
    kick: { title: "Player kicked", color: 0xf0b232 },
    warn: { title: "Player warned", color: 0xfee75c },
    ban: { title: "Player banned", color: 0xed4245 },
    unban: { title: "Ban revoked", color: 0x3ba55d },
};
const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const parseIsoTimestamp = (value: unknown): string | null => {
    if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : null;
    if (typeof value !== "string") return null;
    const raw = value.trim();
    if (!raw) return null;
    const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(raw) ? `${raw.replace(" ", "T")}Z` : raw;
    const parsed = new Date(normalized);
    return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
};
const isoTimestamp = (value: unknown): string => parseIsoTimestamp(value) ?? new Date().toISOString();
const houseLabel = (value: unknown): string => {
    const raw = text(value, "");
    return raw ? `${raw[0].toUpperCase()}${raw.slice(1).toLowerCase()}` : "—";
};
const formatPairs = (value: unknown): string => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return "—";
    const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, amount]) => isFiniteNumber(amount))
        .map(([house, amount]) => `${houseLabel(house)} ${amount}`);
    return entries.length ? entries.join(" · ") : "—";
};
const formatFighter = (name: unknown, change: unknown): string => {
    const label = text(name);
    if (!change || typeof change !== "object") return label;
    const { after, delta } = change as { after?: unknown; delta?: unknown };
    if (!isFiniteNumber(after) || !isFiniteNumber(delta)) return label;
    const signed = delta >= 0 ? `+${delta}` : `${delta}`;
    return `${label} (${after}, ${signed})`;
};

function allowed(config: WebhookRouteConfig, value: unknown, caseInsensitive = false): boolean {
    if (!config.only.length) return true;
    const candidate = String(value ?? "");
    return caseInsensitive
        ? config.only.some((entry) => entry.toLowerCase() === candidate.toLowerCase())
        : config.only.includes(candidate);
}

function registerRoutes(options: RouteOptions): void {
    const { events, routes, send } = options;

    if (routes.gauntlet.enabled) events.on("hmp-gauntlet:complete", (raw: unknown) => {
        if (!raw || typeof raw !== "object") return;
        const payload = raw as Record<string, unknown>;
        if (payload.cancelled) return;
        const won = payload.won === true;
        const waves = payload.endless ? text(payload.wave) : `${text(payload.wave, "0")}/${text(payload.waves, "0")}`;
        send(routes.gauntlet.destination, {
            title: won ? "🏆 Gauntlet cleared" : "💀 Gauntlet over",
            color: won ? 0x3ba55d : 0xed4245,
            fields: [
                { name: "Waves", value: waves, inline: true },
                { name: "Score", value: text(payload.score, "0"), inline: true },
                { name: "Preset", value: text(payload.preset, "?"), inline: true },
                { name: "Fighters", value: nameList(payload.participants) },
            ],
            timestamp: text(payload.finishedAt, new Date().toISOString()),
        });
    });

    if (routes.activities.enabled) events.on("hmp:activities:completed", (raw: unknown) => {
        if (!raw || typeof raw !== "object") return;
        const payload = raw as Record<string, unknown>;
        const session = payload.session && typeof payload.session === "object" ? payload.session as Record<string, unknown> : null;
        const activityId = session?.activityId;
        if (!session || !allowed(routes.activities, activityId)) return;
        const message: HmpWebhookMessage = {
            title: `⚔ ${text(activityId, "Activity")} finished`,
            color: 0x5865f2,
            fields: [
                { name: "Result", value: safeJson(payload.result) },
                { name: "Reason", value: text(payload.reason), inline: true },
                { name: "Participants", value: nameList(session.participants) },
            ],
            timestamp: text(session.endedAt, new Date().toISOString()),
        };
        send(routes.activities.destination, message);
    });

    // When each caster's alert for a spell last went out. A cast report is the caster's own word, at their own pace.
    const alerted = new Map<string, number>();
    if (routes.spells.enabled) events.on("hmp:spells:cast", (raw: unknown) => {
        if (!raw || typeof raw !== "object") return;
        const payload = raw as Record<string, unknown>;
        if (!allowed(routes.spells, payload.name, true)) return;
        const player = payload.player && typeof payload.player === "object" ? payload.player as Record<string, unknown> : null;
        const character = payload.character && typeof payload.character === "object" ? payload.character as Record<string, unknown> : null;
        const at = Date.parse(String(payload.receivedAt)) || Date.now();
        const caster = `${player?.id}:${String(payload.name).toLowerCase()}`;
        if (at - (alerted.get(caster) ?? -SPELL_ALERT_INTERVAL_MS) < SPELL_ALERT_INTERVAL_MS) return;
        for (const [key, last] of alerted) if (at - last >= SPELL_ALERT_INTERVAL_MS) alerted.delete(key);
        alerted.set(caster, at);
        const who = text(character?.name ?? player?.nickname, "someone");
        const name = text(payload.name, "Unknown spell");
        send(routes.spells.destination, {
            title: `✨ ${name}`,
            description: `${who} reportedly cast **${name}**${payload.entitled ? "" : " _(not entitled)_"}`,
            color: 0x9b59b6,
            footer: payload.advisory === false ? "Server event" : "Client-reported advisory event",
            timestamp: text(payload.receivedAt, new Date().toISOString()),
        });
    });

    if (routes.housewars.enabled) events.on("hmp-housewars:finished", (raw: unknown) => {
        if (!raw || typeof raw !== "object") return;
        const payload = raw as Record<string, unknown>;
        if (payload.stopped === true) return;
        if (!allowed(routes.housewars, payload.arena, true)) return;
        const winnerKey = text(payload.winner, "").toLowerCase();
        const winner = winnerKey ? houseLabel(winnerKey) : "Draw";
        send(routes.housewars.destination, {
            title: winnerKey ? `${winner} wins house battle` : "House battle ends level",
            color: HOUSE_COLORS[winnerKey] ?? 0x5865f2,
            fields: [
                { name: "Winner", value: winner, inline: true },
                { name: "Score", value: formatPairs(payload.score), inline: true },
                { name: "Arena", value: text(payload.arena), inline: true },
                { name: "House Cup", value: formatPairs(payload.housePoints) },
            ],
            timestamp: isoTimestamp(payload.finishedAt),
        });
    });

    if (routes.housePoints.enabled) events.on("hmp:houses:points", (raw: unknown) => {
        if (!raw || typeof raw !== "object") return;
        const payload = raw as Record<string, unknown>;
        const transaction = payload.transaction && typeof payload.transaction === "object"
            ? payload.transaction as Record<string, unknown>
            : null;
        if (!transaction || !allowed(routes.housePoints, transaction.resource, true)) return;
        if (!isFiniteNumber(transaction.amount)) return;
        const amount = transaction.amount;
        const standing = payload.standing && typeof payload.standing === "object"
            ? (payload.standing as Record<string, unknown>).points
            : undefined;
        const balance = standing ?? transaction.balanceAfter;
        const signed = amount >= 0 ? `+${amount}` : `${amount}`;
        const house = houseLabel(transaction.house);
        send(routes.housePoints.destination, {
            title: `${signed} points for ${house}`,
            color: amount >= 0 ? 0x3ba55d : 0xed4245,
            fields: [
                { name: "House", value: house, inline: true },
                { name: "Amount", value: signed, inline: true },
                { name: "Balance", value: text(balance), inline: true },
                { name: "Source", value: text(transaction.resource), inline: true },
                { name: "Reason", value: text(transaction.reason) },
            ],
            timestamp: isoTimestamp(transaction.completedAt),
        });
    });

    if (routes.duels.enabled) events.on("hmp:duels:rated", (raw: unknown) => {
        if (!raw || typeof raw !== "object") return;
        const payload = raw as Record<string, unknown>;
        const match = payload.match && typeof payload.match === "object"
            ? payload.match as Record<string, unknown>
            : null;
        if (!match) return;
        const rated = match.rated === true;
        if (!allowed(routes.duels, rated ? "rated" : "unrated", true)) return;
        const unratedReason = text(payload.unrated, "");
        const ratingNote = rated ? "Yes" : (unratedReason ? `No (${unratedReason})` : "No");
        const winnerName = text(match.winnerName, "Unknown");
        send(routes.duels.destination, {
            title: `${winnerName} won a duel`,
            color: rated ? 0xf0b232 : 0x5865f2,
            fields: [
                { name: "Winner", value: formatFighter(match.winnerName, match.winner), inline: true },
                { name: "Loser", value: formatFighter(match.loserName, match.loser), inline: true },
                { name: "Reason", value: text(match.reason), inline: true },
                { name: "Rated", value: ratingNote, inline: true },
            ],
            timestamp: isoTimestamp(match.createdAt),
        });
    });

    if (routes.moderation.enabled) events.on("hmp:admin:moderation", (raw: unknown) => {
        if (!raw || typeof raw !== "object") return;
        const payload = raw as Record<string, unknown>;
        const action = text(payload.action, "").toLowerCase();
        const meta = Object.prototype.hasOwnProperty.call(MODERATION_META, action) ? MODERATION_META[action] : undefined;
        if (!meta || !allowed(routes.moderation, action, true)) return;
        const fields: HmpWebhookField[] = [
            { name: "Staff", value: text(payload.actorName), inline: true },
        ];
        if (action === "unban") {
            fields.push({ name: "Ban ID", value: text(payload.banId), inline: true });
        } else {
            fields.push({ name: "Target", value: text(payload.targetName), inline: true });
            if (action === "warn") fields.push({ name: "Warning ID", value: text(payload.warningId), inline: true });
            if (action === "ban") {
                fields.push({ name: "Ban ID", value: text(payload.banId), inline: true });
                const duration = isFiniteNumber(payload.hours) && payload.hours >= 0
                    ? (payload.hours > 0 ? `${payload.hours}h` : "Permanent")
                    : "—";
                fields.push({ name: "Duration", value: duration, inline: true });
                const expiresAt = parseIsoTimestamp(payload.expiresAt);
                if (expiresAt) fields.push({ name: "Expires", value: expiresAt, inline: true });
            }
        }
        fields.push({ name: "Reason", value: text(payload.reason) });
        send(routes.moderation.destination, {
            title: meta.title,
            color: meta.color,
            fields,
            timestamp: isoTimestamp(payload.at),
        });
    });
}

export = { registerRoutes, nameList, safeJson };
