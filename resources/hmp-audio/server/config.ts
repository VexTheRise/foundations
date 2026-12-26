import defaultsModule = require("../shared/defaults");
import normalizeModule = require("../shared/normalize");
import dialogueModule = require("./dialogue");
import type { HmpLibServer } from "../../hmp-lib/types";
import type { HmpAudioPlayer } from "../types";
import type { AudioConfig, VoiceVolumeConfig } from "./internal";

const { aliases: defaultAliases } = defaultsModule;
const { aliases: normalizeAliases } = normalizeModule;
const { normalizeDialogue } = dialogueModule;

function finite(value: unknown, label: string, minimum: number, maximum: number): number {
    const result = Number(value);
    if (!Number.isFinite(result) || result < minimum || result > maximum) throw new RangeError(`${label} must be between ${minimum} and ${maximum}`);
    return result;
}

function cleanId(value: unknown, label: string, maximum = 64): string {
    const result = String(value || "").trim();
    if (!result || result.length > maximum) throw new TypeError(`${label} must be a non-empty string up to ${maximum} characters`);
    return result;
}

// Key names as Key.bind takes them: letters, digits, f1-f12, numpad, arrows and the named keys.
const KEY_NAME = /^(?:[a-z0-9]|f(?:[1-9]|1[0-2])|num(?:pad)?[0-9]|up|down|left|right|space|enter|return|escape|esc|tab|backspace|capslock|insert|delete|home|end|pageup|pagedown|mouse[1-5])$/;

function keyName(value: unknown, label: string): string {
    const key = String(value ?? "").trim().toLowerCase();
    if (!KEY_NAME.test(key)) throw new TypeError(`${label} must be a key name such as "pageup", "f9" or "num8"`);
    return key;
}

function normalizeVoiceVolume(value: unknown): VoiceVolumeConfig {
    const source = value && typeof value === "object" ? value as Partial<VoiceVolumeConfig> : {};
    const upKey = keyName(source.upKey ?? "pageup", "hmp-audio voiceVolume.upKey");
    const downKey = keyName(source.downKey ?? "pagedown", "hmp-audio voiceVolume.downKey");
    if (upKey === downKey) throw new TypeError("hmp-audio voiceVolume.upKey and downKey must be different keys");
    const label = String(source.label ?? "Voices").replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 24) || "Voices";
    if (source.enabled !== undefined && typeof source.enabled !== "boolean") throw new TypeError("hmp-audio voiceVolume.enabled must be true or false");
    return { enabled: source.enabled !== false, upKey, downKey, step: Math.trunc(finite(source.step ?? 10, "hmp-audio voiceVolume.step", 1, 100)), label };
}

function loadConfig(Hmp: HmpLibServer<HmpAudioPlayer>, options: { env?: NodeJS.ProcessEnv; cwd?: string } = {}): AudioConfig {
    const env = options.env || process.env;
    const defaults: AudioConfig = {
        aliases: { ...defaultAliases },
        defaultRange: 10_000,
        maxActivePerOwner: 128,
        oneShotHandleMs: 60_000,
        enableCommands: true,
        command: "audio",
        adminGroups: [{ key: "admin", minimumGrade: 1 }],
        dialogue: {},
        voiceVolume: { enabled: true, upKey: "pageup", downKey: "pagedown", step: 10, label: "Voices" },
    };
    const loaded = Hmp.config.load<AudioConfig & Record<string, unknown>>(env.HMP_AUDIO_CONFIG || "data/hmp-audio.json", {
        cwd: options.cwd || process.cwd(),
        defaults: defaults as AudioConfig & Record<string, unknown>,
    });
    const command = Hmp.text.clean(env.HMP_AUDIO_COMMAND || loaded.command || "audio", 32).toLowerCase();
    if (!/^[a-z0-9_-]+$/.test(command)) throw new TypeError("hmp-audio command contains unsupported characters");
    if (!Array.isArray(loaded.adminGroups)) throw new TypeError("hmp-audio adminGroups must be an array");
    const adminGroups = loaded.adminGroups.map((entry, index) => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
            throw new TypeError(`hmp-audio adminGroups[${index}] must be an object`);
        }
        const raw = entry as { key?: unknown; minimumGrade?: unknown };
        return {
            key: cleanId(raw.key, `hmp-audio admin group ${index} key`).toLowerCase(),
            minimumGrade: Number.isSafeInteger(Number(raw.minimumGrade)) ? Number(raw.minimumGrade) : 0,
        };
    });
    return {
        aliases: normalizeAliases(loaded.aliases),
        defaultRange: finite(env.HMP_AUDIO_RANGE ?? loaded.defaultRange, "hmp-audio defaultRange", 0, 10_000_000),
        maxActivePerOwner: Math.trunc(finite(env.HMP_AUDIO_MAX_ACTIVE ?? loaded.maxActivePerOwner, "hmp-audio maxActivePerOwner", 1, 10_000)),
        oneShotHandleMs: Math.trunc(finite(env.HMP_AUDIO_HANDLE_MS ?? loaded.oneShotHandleMs, "hmp-audio oneShotHandleMs", 1_000, 3_600_000)),
        enableCommands: env.HMP_AUDIO_COMMANDS === undefined ? loaded.enableCommands !== false : Hmp.config.env.boolean(env.HMP_AUDIO_COMMANDS, true),
        command,
        adminGroups,
        dialogue: normalizeDialogue(loaded.dialogue ?? {}, "hmp-audio dialogue"),
        voiceVolume: normalizeVoiceVolume(loaded.voiceVolume),
    };
}

export = { loadConfig };
