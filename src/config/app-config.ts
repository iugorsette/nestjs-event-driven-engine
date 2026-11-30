import { isIP } from "node:net";
import { RedisOptions } from "ioredis";

export type AppEnvironment = "development" | "test" | "production";

export interface AppConfig {
  environment: AppEnvironment;
  port: number;
  corsOrigins: string[];
  trustedProxyCidrs: string[];
  redis: RedisOptions;
  workerConcurrency: number;
  ingestApiKey: string | undefined;
  previousIngestApiKey: string | undefined;
  metricsBearerToken: string | undefined;
}

export const APP_CONFIG = Symbol("APP_CONFIG");

export function loadIngestRateLimit(value = process.env.INGEST_RATE_LIMIT_PER_MINUTE): number {
  if (value === undefined || value === "") return 30;
  const limit = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(limit) || limit < 1) {
    throw new Error("INGEST_RATE_LIMIT_PER_MINUTE must be a positive integer.");
  }
  return limit;
}

const validEnvironments: AppEnvironment[] = [
  "development",
  "test",
  "production",
];

function parsePort(value: string | undefined): number {
  if (value === undefined || value.trim() === "") {
    return 3000;
  }

  if (!/^\d+$/.test(value)) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }

  const port = Number(value);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }

  return port;
}

function parseWorkerConcurrency(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return 5;
  if (!/^\d+$/.test(value)) {
    throw new Error("WORKER_CONCURRENCY must be an integer between 1 and 100.");
  }

  const concurrency = Number(value);
  if (
    !Number.isSafeInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > 100
  ) {
    throw new Error("WORKER_CONCURRENCY must be an integer between 1 and 100.");
  }

  return concurrency;
}

function parseSecret(
  value: string | undefined,
  name: string,
): string | undefined {
  const apiKey = value === "" ? undefined : value;
  if (apiKey !== undefined && !/^[\x21-\x7E]{32,256}$/.test(apiKey)) {
    throw new Error(
      `${name} must contain 32 to 256 printable ASCII characters.`,
    );
  }

  return apiKey;
}

export function loadWorkerMetricsConfig(environment = process.env) {
  const configuredPort = environment.WORKER_METRICS_PORT?.trim();
  if (!configuredPort) return;

  const port = Number(configuredPort);
  if (!/^\d+$/.test(configuredPort) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("WORKER_METRICS_PORT must be an integer between 1 and 65535.");
  }
  const host = environment.WORKER_METRICS_HOST ?? "127.0.0.1";
  if (!isIP(host)) throw new Error("WORKER_METRICS_HOST must be an IP address.");
  const token = parseSecret(environment.METRICS_BEARER_TOKEN, "METRICS_BEARER_TOKEN");
  if (!token) throw new Error("METRICS_BEARER_TOKEN is required when WORKER_METRICS_PORT is set.");
  return { host, port, token };
}

function parseTrustedProxyCidrs(value: string | undefined): string[] {
  if (value === undefined || value.trim() === "") return [];

  return value.split(",").map((entry) => {
    const cidr = entry.trim();
    const [address, prefix, ...extraParts] = cidr.split("/");
    const family = isIP(address);
    const maxPrefix = family === 4 ? 32 : 128;

    if (
      family === 0 ||
      extraParts.length > 0 ||
      (prefix !== undefined &&
        (!/^\d+$/.test(prefix) ||
          Number(prefix) === 0 ||
          Number(prefix) > maxPrefix))
    ) {
      throw new Error(
        "TRUSTED_PROXY_CIDRS entries must be valid IP addresses or CIDRs.",
      );
    }

    return cidr;
  });
}

function parseCorsOrigins(value: string | undefined): string[] {
  if (value === undefined || value.trim() === "") {
    return [];
  }

  return value.split(",").map((entry) => {
    const origin = entry.trim();
    let parsed: URL;

    try {
      parsed = new URL(origin);
    } catch {
      throw new Error(`CORS_ORIGINS contains an invalid origin: "${origin}".`);
    }

    if (
      !["http:", "https:"].includes(parsed.protocol) ||
      parsed.origin !== origin
    ) {
      throw new Error(
        `CORS_ORIGINS entries must be HTTP(S) origins without paths: "${origin}".`,
      );
    }

    return parsed.origin;
  });
}

function parseRedisUrl(
  value: string | undefined,
  appEnvironment: AppEnvironment,
): RedisOptions {
  const redisUrl = value ?? "redis://localhost:6379/0";
  let parsed: URL;

  try {
    parsed = new URL(redisUrl);
  } catch {
    throw new Error("REDIS_URL must be a valid redis:// or rediss:// URL.");
  }

  if (
    !["redis:", "rediss:"].includes(parsed.protocol) ||
    !parsed.hostname ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    !/^\/?\d*$/.test(parsed.pathname)
  ) {
    throw new Error("REDIS_URL must be a valid redis:// or rediss:// URL.");
  }

  if (appEnvironment === "production" && parsed.protocol !== "rediss:") {
    throw new Error("REDIS_URL must use TLS (rediss://) in production.");
  }

  const database = parsed.pathname.replace(/^\//, "");
  const port = parsed.port === "" ? 6379 : Number(parsed.port);
  const db = database === "" ? 0 : Number(database);

  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !Number.isSafeInteger(db) ||
    db < 0
  ) {
    throw new Error("REDIS_URL contains an invalid port or database number.");
  }

  return {
    host: parsed.hostname,
    port,
    db,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    ...(parsed.username
      ? { username: decodeURIComponent(parsed.username) }
      : {}),
    ...(parsed.password
      ? { password: decodeURIComponent(parsed.password) }
      : {}),
    ...(parsed.protocol === "rediss:" ? { tls: {} } : {}),
  };
}

export function loadAppConfig(
  environment: NodeJS.ProcessEnv = process.env,
): AppConfig {
  const configuredEnvironment = environment.NODE_ENV ?? "development";

  if (!validEnvironments.includes(configuredEnvironment as AppEnvironment)) {
    throw new Error(
      `NODE_ENV must be one of: ${validEnvironments.join(", ")}.`,
    );
  }

  const appEnvironment = configuredEnvironment as AppEnvironment;
  const ingestApiKey = parseSecret(
    environment.INGEST_API_KEY,
    "INGEST_API_KEY",
  );
  const previousIngestApiKey = parseSecret(
    environment.INGEST_API_KEY_PREVIOUS,
    "INGEST_API_KEY_PREVIOUS",
  );
  const metricsBearerToken = parseSecret(
    environment.METRICS_BEARER_TOKEN,
    "METRICS_BEARER_TOKEN",
  );

  if (previousIngestApiKey && !ingestApiKey) {
    throw new Error(
      "INGEST_API_KEY is required when INGEST_API_KEY_PREVIOUS is set.",
    );
  }

  return {
    environment: appEnvironment,
    port: parsePort(environment.PORT),
    corsOrigins: parseCorsOrigins(environment.CORS_ORIGINS),
    trustedProxyCidrs: parseTrustedProxyCidrs(environment.TRUSTED_PROXY_CIDRS),
    redis: parseRedisUrl(environment.REDIS_URL, appEnvironment),
    workerConcurrency: parseWorkerConcurrency(environment.WORKER_CONCURRENCY),
    ingestApiKey,
    previousIngestApiKey,
    metricsBearerToken,
  };
}

/** The API needs producer credentials; standalone workers do not. */
export function assertApiConfiguration(config: AppConfig): void {
  if (config.environment === "production" && !config.ingestApiKey) {
    throw new Error("INGEST_API_KEY is required for the API in production.");
  }
}
