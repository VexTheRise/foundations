import type { HmpLibServer } from "../../hmp-lib/types";
import type {
    HmpWorldEncounters, HmpWorldPlayer, HmpWorldPopulationPolicy, HmpWorldPopulationType, HmpWorldSanctuaryStations, HmpWorldSeason,
} from "../types";
import { POPULATION_TYPES, SANCTUARY_STATIONS, SEASONS, type WorldConfig } from "./internal";

// The game's own crowd, which each client has until hmp-world is set otherwise.
const DEFAULT_POPULATION: Readonly<HmpWorldPopulationPolicy> = Object.freeze({ density: 1, exclusions: Object.freeze({ names: [], types: [] }) });

function finiteInteger(value: unknown, label: string, minimum: number, maximum: number): number {
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < minimum || number > maximum) {
        throw new TypeError(`${label} must be an integer from ${minimum} to ${maximum}`);
    }
    return number;
}

function finiteNumber(value: unknown, label: string, minimum: number, maximum: number): number {
    const number = Number(value);
    if (!Number.isFinite(number) || number < minimum || number > maximum) {
        throw new TypeError(`${label} must be a number from ${minimum} to ${maximum}`);
    }
    return number;
}

function boolean(value: unknown, label: string, fallback?: boolean): boolean {
    if (value === undefined && fallback !== undefined) return fallback;
    if (typeof value !== "boolean") throw new TypeError(`${label} must be a boolean`);
    return value;
}

function encounters(value: unknown, label: string): HmpWorldEncounters {
    if (value === undefined) return "suppressed";
    if (value !== "suppressed" && value !== "server") throw new TypeError(`${label} must be "suppressed" or "server"`);
    return value;
}

function exclusionList(value: unknown, label: string, known?: ReadonlySet<string>): string[] {
    if (value === undefined) return [];
    if (!Array.isArray(value)) throw new TypeError(`${label} must be an array of strings`);
    const result = new Set<string>();
    for (const entry of value) {
        const name = typeof entry === "string" ? entry.trim() : "";
        if (!name || name.length > 128) throw new TypeError(`${label} must hold non-empty strings up to 128 characters`);
        if (known && !known.has(name)) throw new TypeError(`${label} has unknown type '${name}'`);
        result.add(name);
    }
    return [...result];
}

// Merges onto `current`; exclusions replace both lists, as the host's do.
function population(value: unknown, label: string, current: HmpWorldPopulationPolicy = DEFAULT_POPULATION): HmpWorldPopulationPolicy {
    if (value !== undefined && (!value || typeof value !== "object" || Array.isArray(value))) throw new TypeError(`${label} must be an object`);
    const raw = (value || {}) as Record<string, unknown>;
    let exclusions = current.exclusions;
    if (raw.exclusions !== undefined) {
        const lists = raw.exclusions as Record<string, unknown>;
        if (!lists || typeof lists !== "object" || Array.isArray(lists)) throw new TypeError(`${label}.exclusions must be an object`);
        exclusions = {
            names: exclusionList(lists.names, `${label}.exclusions.names`),
            types: exclusionList(lists.types, `${label}.exclusions.types`, POPULATION_TYPES) as HmpWorldPopulationType[],
        };
    }
    return {
        density: raw.density === undefined ? current.density : finiteNumber(raw.density, `${label}.density`, 0, 1),
        exclusions: { names: [...exclusions.names], types: [...exclusions.types] },
    };
}

// The game's own stations, which every room has until hmp-world is set otherwise.
const DEFAULT_SANCTUARY_STATIONS: Readonly<HmpWorldSanctuaryStations> = Object.freeze({ planter: true, potionStation: true, loom: true });

// Merges onto `current`: kinds left out keep their setting.
function sanctuaryStations(value: unknown, label: string, current: HmpWorldSanctuaryStations = DEFAULT_SANCTUARY_STATIONS): HmpWorldSanctuaryStations {
    if (value !== undefined && (!value || typeof value !== "object" || Array.isArray(value))) throw new TypeError(`${label} must be an object`);
    const raw = (value || {}) as Record<string, unknown>;
    for (const key of Object.keys(raw)) {
        if (!(SANCTUARY_STATIONS as readonly string[]).includes(key)) throw new TypeError(`${label} has unknown station '${key}'; use ${SANCTUARY_STATIONS.join(", ")}`);
    }
    const result = { ...current };
    for (const kind of SANCTUARY_STATIONS) {
        if (raw[kind] !== undefined) result[kind] = boolean(raw[kind], `${label}.${kind}`);
    }
    return result;
}

function weather(value: unknown): string {
    const result = String(value || "").trim();
    if (!result || result.length > 128) throw new TypeError("hmp-world environment.weather must be a non-empty string up to 128 characters");
    return result;
}

function season(value: unknown): HmpWorldSeason {
    if (typeof value === "string") {
        const normalized = value.trim().toLowerCase();
        if (Object.prototype.hasOwnProperty.call(SEASONS, normalized)) return normalized as keyof typeof SEASONS;
        if (!normalized) throw new TypeError("hmp-world environment.season must be an integer from 0 to 3");
    }
    if (value === null || typeof value === "boolean") throw new TypeError("hmp-world environment.season must be an integer from 0 to 3");
    return finiteInteger(value, "hmp-world environment.season", 0, 3) as 0 | 1 | 2 | 3;
}

function normalizeConfig(raw: unknown): WorldConfig {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new TypeError("hmp-world configuration must be an object");
    const value = raw as Record<string, unknown>;
    if (!value.environment || typeof value.environment !== "object" || Array.isArray(value.environment)) throw new TypeError("hmp-world environment must be an object");
    if (!value.policy || typeof value.policy !== "object" || Array.isArray(value.policy)) throw new TypeError("hmp-world policy must be an object");
    const environment = value.environment as Record<string, unknown>;
    const time = environment.time as Record<string, unknown>;
    const date = environment.date as Record<string, unknown>;
    const policy = value.policy as Record<string, unknown>;
    if (!time || typeof time !== "object" || Array.isArray(time)) throw new TypeError("hmp-world environment.time must be an object");
    if (!date || typeof date !== "object" || Array.isArray(date)) throw new TypeError("hmp-world environment.date must be an object");
    return {
        environment: {
            weather: weather(environment.weather),
            time: {
                hour: finiteInteger(time.hour, "hmp-world environment.time.hour", 0, 23),
                minute: finiteInteger(time.minute, "hmp-world environment.time.minute", 0, 59),
                second: finiteInteger(time.second, "hmp-world environment.time.second", 0, 59),
                scale: finiteNumber(time.scale, "hmp-world environment.time.scale", 0, 600),
            },
            date: {
                day: finiteInteger(date.day, "hmp-world environment.date.day", 1, 31),
                month: finiteInteger(date.month, "hmp-world environment.date.month", 1, 12),
                year: finiteInteger(date.year, "hmp-world environment.date.year", 0, 65535),
            },
            season: season(environment.season),
        },
        policy: {
            removeBoundaryVolumes: boolean(policy.removeBoundaryVolumes, "hmp-world policy.removeBoundaryVolumes"),
            ambientPopulation: boolean(policy.ambientPopulation, "hmp-world policy.ambientPopulation"),
            encounters: encounters(policy.encounters, "hmp-world policy.encounters"),
            playerCollision: boolean(policy.playerCollision, "hmp-world policy.playerCollision", false),
            fastTravel: boolean(policy.fastTravel, "hmp-world policy.fastTravel", true),
            keepHealthOnTravel: boolean(policy.keepHealthOnTravel, "hmp-world policy.keepHealthOnTravel", false),
            jump: boolean(policy.jump, "hmp-world policy.jump", true),
            sprint: boolean(policy.sprint, "hmp-world policy.sprint", true),
            population: population(policy.population, "hmp-world policy.population"),
            sanctuaryStations: sanctuaryStations(policy.sanctuaryStations, "hmp-world policy.sanctuaryStations"),
        },
    };
}

function loadConfig(Hmp: HmpLibServer<HmpWorldPlayer>, options: { env?: NodeJS.ProcessEnv; cwd?: string } = {}): WorldConfig {
    const env = options.env || process.env;
    const defaults: WorldConfig = {
        environment: {
            weather: "Clear",
            time: { hour: 9, minute: 0, second: 0, scale: 1 },
            date: { day: 1, month: 9, year: 0 },
            season: "autumn",
        },
        policy: {
            removeBoundaryVolumes: true,
            ambientPopulation: false,
            encounters: "suppressed",
            playerCollision: false,
            fastTravel: true,
            keepHealthOnTravel: false,
            jump: true,
            sprint: true,
            population: population(undefined, "hmp-world policy.population"),
            sanctuaryStations: sanctuaryStations(undefined, "hmp-world policy.sanctuaryStations"),
        },
    };
    const loaded = Hmp.config.load<WorldConfig & Record<string, unknown>>(env.HMP_WORLD_CONFIG || "data/hmp-world.json", {
        cwd: options.cwd || process.cwd(),
        defaults: defaults as WorldConfig & Record<string, unknown>,
    });
    return normalizeConfig(loaded);
}

export = { loadConfig, normalizeConfig, season, population, sanctuaryStations };
