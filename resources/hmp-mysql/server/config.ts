import fs = require("node:fs");
import path = require("node:path");
import type { MySqlConfig } from "./internal";

const DEFAULT_CONFIG_PATH = path.join("data", "hmp-mysql.json");

function own(object: object, key: PropertyKey): boolean {
    return Object.prototype.hasOwnProperty.call(object, key);
}

function booleanValue(value: unknown, fallback: boolean): boolean {
    if (value === undefined || value === null || value === "") return fallback;
    if (typeof value === "boolean") return value;
    const normalized = String(value).trim().toLowerCase();
    if (["1", "true", "yes", "on"].includes(normalized)) return true;
    if (["0", "false", "no", "off"].includes(normalized)) return false;
    throw new TypeError(`Expected a boolean value, received '${value}'`);
}

function integerValue(value: unknown, fallback: number, name: string, minimum: number, maximum: number): number {
    if (value === undefined || value === null || value === "") return fallback;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
        throw new TypeError(`${name} must be an integer from ${minimum} to ${maximum}`);
    }
    return parsed;
}

function decode(value: string): string {
    try { return decodeURIComponent(value); }
    catch (_) { return value; }
}

/** The database runs on this machine, so nobody on a network sits between it and the server. */
function isLoopback(host: string): boolean {
    const name = host.toLowerCase();
    return name === "localhost" || name === "::1" || /^127(\.\d{1,3}){3}$/.test(name);
}

function parseConnectionUrl(value: unknown): { host?: string; port?: string; user?: string; password?: string; database?: string } {
    if (!value) return {};
    const url = new URL(String(value));
    if (url.protocol !== "mysql:" && url.protocol !== "mariadb:") {
        throw new TypeError("HMP_MYSQL_URL must use mysql:// or mariadb://");
    }
    return {
        host: url.hostname || undefined,
        port: url.port || undefined,
        user: url.username ? decode(url.username) : undefined,
        password: url.password ? decode(url.password) : undefined,
        database: url.pathname && url.pathname !== "/" ? decode(url.pathname.slice(1)) : undefined,
    };
}

function readJsonConfig(configPath: string): { exists: boolean; value: Record<string, unknown> } {
    if (!fs.existsSync(configPath)) return { exists: false, value: {} };
    // PowerShell 5.1 and some Windows editors prefix UTF-8 JSON with a BOM.
    // JSON.parse does not accept it even though the file is otherwise valid JSON.
    const contents = fs.readFileSync(configPath, "utf8").replace(/^\uFEFF/, "");
    const parsed: unknown = JSON.parse(contents);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new TypeError(`${configPath} must contain a JSON object`);
    }
    return { exists: true, value: parsed as Record<string, unknown> };
}

function envOrFile(
    env: NodeJS.ProcessEnv,
    envName: string,
    file: Record<string, unknown>,
    fileName: string,
    fallback: unknown,
): unknown {
    if (own(env, envName) && env[envName] !== "") return env[envName];
    if (own(file, fileName)) return file[fileName];
    return fallback;
}

function loadConfig(options: { env?: NodeJS.ProcessEnv; cwd?: string; configPath?: string } = {}): MySqlConfig {
    const env = options.env || process.env;
    const cwd = options.cwd || process.cwd();
    const requestedPath = env.HMP_MYSQL_CONFIG || options.configPath || DEFAULT_CONFIG_PATH;
    const configPath = path.resolve(cwd, requestedPath);
    const loaded = readJsonConfig(configPath);
    const connectionUrl = env.HMP_MYSQL_URL || loaded.value.url || "";
    const fromUrl = parseConnectionUrl(connectionUrl);
    const named = Object.fromEntries(Object.entries(fromUrl).filter(([, value]) => value !== undefined));
    // A URL without a port means the default port, not the one the file gives its own host.
    const file: Record<string, unknown> = env.HMP_MYSQL_URL ? { ...loaded.value, port: undefined, ...named } : loaded.value;

    const explicitlyEnabled = envOrFile(env, "HMP_MYSQL_ENABLED", file, "enabled", undefined);
    const connectionEnvNames = [
        "HMP_MYSQL_HOST",
        "HMP_MYSQL_PORT",
        "HMP_MYSQL_USER",
        "HMP_MYSQL_PASSWORD",
        "HMP_MYSQL_DATABASE",
    ];
    const configuredByEnvironment = connectionEnvNames.some((name) => own(env, name) && env[name] !== "");
    const configured = Boolean(connectionUrl || loaded.exists || configuredByEnvironment);
    const enabled = booleanValue(explicitlyEnabled, configured);

    // A URL keeps the brackets around an IPv6 address, which are no part of the address itself.
    const host = String(envOrFile(env, "HMP_MYSQL_HOST", file, "host", fromUrl.host) || "127.0.0.1").trim().replace(/^\[(.*)\]$/, "$1");
    const port = integerValue(
        envOrFile(env, "HMP_MYSQL_PORT", file, "port", fromUrl.port),
        3306,
        "port",
        1,
        65535,
    );
    const user = envOrFile(env, "HMP_MYSQL_USER", file, "user", fromUrl.user || "root");
    const password = envOrFile(env, "HMP_MYSQL_PASSWORD", file, "password", fromUrl.password || "");
    const database = envOrFile(env, "HMP_MYSQL_DATABASE", file, "database", fromUrl.database || "hogwartsmp");
    const connectionLimit = integerValue(
        envOrFile(env, "HMP_MYSQL_CONNECTION_LIMIT", file, "connectionLimit", undefined),
        10,
        "connectionLimit",
        1,
        1000,
    );
    const queueLimit = integerValue(
        envOrFile(env, "HMP_MYSQL_QUEUE_LIMIT", file, "queueLimit", undefined),
        0,
        "queueLimit",
        0,
        1000000,
    );
    const connectTimeout = integerValue(
        envOrFile(env, "HMP_MYSQL_CONNECT_TIMEOUT", file, "connectTimeout", undefined),
        10000,
        "connectTimeout",
        100,
        300000,
    );
    const sslEnabled = booleanValue(
        envOrFile(env, "HMP_MYSQL_SSL", file, "ssl", false),
        false,
    );
    // Without TLS a MySQL 8 login may need the server's public key. Over a network a forged key gives the password away,
    // so any other host has to be allowed explicitly.
    const allowPublicKeyRetrieval = booleanValue(
        envOrFile(env, "HMP_MYSQL_ALLOW_PUBLIC_KEY_RETRIEVAL", file, "allowPublicKeyRetrieval", undefined),
        isLoopback(host),
    );

    const pool: MySqlConfig["pool"] = {
        host,
        port,
        user,
        password,
        database,
        waitForConnections: true,
        connectionLimit,
        queueLimit,
        connectTimeout,
        enableKeepAlive: true,
        keepAliveInitialDelay: 0,
        charset: envOrFile(env, "HMP_MYSQL_CHARSET", file, "charset", "utf8mb4"),
        timezone: envOrFile(env, "HMP_MYSQL_TIMEZONE", file, "timezone", "Z"),
        namedPlaceholders: true,
        supportBigNumbers: true,
        bigNumberStrings: true,
        dateStrings: booleanValue(file.dateStrings, true),
        multipleStatements: false,
        allowPublicKeyRetrieval,
    };
    if (sslEnabled) pool.ssl = { rejectUnauthorized: true };

    return {
        enabled,
        source: env.HMP_MYSQL_URL ? "environment" : loaded.exists ? configPath : (connectionUrl || configuredByEnvironment ? "environment" : "none"),
        target: `${host.includes(":") ? `[${host}]` : host}:${port}/${database}`,
        pool,
    };
}

export = { DEFAULT_CONFIG_PATH, loadConfig, parseConnectionUrl };
// TypeScript source.
