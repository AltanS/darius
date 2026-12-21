/**
 * Production Control Plane entrypoint for the darius v2 server (`bun src/v2/main.ts`).
 * Reads fail-closed auth configuration from environment variables, verifies Postgres
 * reachability when `DATABASE_URL` is configured, and handles SIGTERM/SIGINT cleanly.
 */

import { join } from "node:path";

import { errorMessage } from "../runtime.ts";
import type { AuthConfig } from "./control-plane/auth.ts";
import { applyMigrations, createPsqlExecutor, loadMigrationFiles } from "./control-plane/db.ts";
import { PostgresControlPlaneStore } from "./control-plane/pg-store.ts";
import { MemoryControlPlaneStore, type ControlPlaneStore } from "./control-plane/store.ts";
import type { S3EventSinkConfig } from "./memory/event-sink.ts";
import { startControlPlaneServer } from "./server.ts";

export interface ControlPlaneEnvConfig {
  readonly host: string;
  readonly port: number;
  readonly databaseUrl: string | null;
  readonly authConfig: AuthConfig;
  readonly passkeyBootstrapSecret?: string | null;
  readonly bayWriteAllowedDomains?: readonly string[];
  readonly eventSink?: S3EventSinkConfig | null;
}

interface MutableControlPlaneEnvConfig {
  host: string;
  port: number;
  databaseUrl: string | null;
  authConfig: AuthConfig;
  passkeyBootstrapSecret?: string | null;
  bayWriteAllowedDomains?: readonly string[];
  eventSink?: S3EventSinkConfig | null;
}

interface MutableAuthConfig {
  proxyIps: readonly string[];
  allowedHosts: readonly string[];
  allowedDevices: readonly string[];
  approverDevices?: readonly string[];
  requirePasskeyForApprove?: boolean;
  webauthnRpId?: string | null;
  vaultMasterKeyHex: string | null;
}

function splitCsv(raw: string | undefined): readonly string[] {
  if (raw === undefined || raw.trim().length === 0) return [];
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function parseS3EventSinkEnv(
  env: Readonly<Record<string, string | undefined>>,
): S3EventSinkConfig | null {
  const bucket = env.DARIUS_S3_BUCKET?.trim() ?? "";
  if (bucket.length === 0) return null;

  const region = env.DARIUS_S3_REGION?.trim() ?? "";
  if (region.length === 0) {
    throw new Error("DARIUS_S3_REGION is required when DARIUS_S3_BUCKET is set");
  }
  const accessKeyId = env.DARIUS_S3_ACCESS_KEY_ID?.trim() ?? "";
  const secretAccessKey = env.DARIUS_S3_SECRET_ACCESS_KEY?.trim() ?? "";
  if (accessKeyId.length === 0 || secretAccessKey.length === 0) {
    throw new Error("DARIUS_S3_ACCESS_KEY_ID and DARIUS_S3_SECRET_ACCESS_KEY are required when DARIUS_S3_BUCKET is set");
  }

  const rawEndpoint = env.DARIUS_S3_ENDPOINT?.trim() ?? "";
  const endpoint = rawEndpoint.length > 0 ? rawEndpoint : `https://s3.${region}.amazonaws.com`;
  let parsedEndpoint: URL;
  try {
    parsedEndpoint = new URL(endpoint);
  } catch {
    throw new Error(`invalid DARIUS_S3_ENDPOINT: ${endpoint}`);
  }
  if (parsedEndpoint.username.length > 0 || parsedEndpoint.password.length > 0) {
    throw new Error("DARIUS_S3_ENDPOINT must not contain embedded credentials");
  }
  const allowHttp = env.DARIUS_S3_ALLOW_HTTP?.trim() === "1";
  if (parsedEndpoint.protocol === "http:") {
    const bareHost = parsedEndpoint.hostname.replace(/^\[|\]$/gu, "").toLowerCase();
    const isLoopback = bareHost === "127.0.0.1" || bareHost === "localhost" || bareHost === "::1";
    if (!allowHttp || !isLoopback) {
      throw new Error("DARIUS_S3_ENDPOINT must use https:// (http:// is allowed only for loopback with DARIUS_S3_ALLOW_HTTP=1)");
    }
  } else if (parsedEndpoint.protocol !== "https:") {
    throw new Error(`DARIUS_S3_ENDPOINT must use https://, got ${parsedEndpoint.protocol}`);
  }

  const rawPrefix = env.DARIUS_S3_EVENTS_PREFIX?.trim() ?? "";
  const prefix = rawPrefix.length > 0 ? rawPrefix : "darius/events/";
  const rawFlush = env.DARIUS_S3_FLUSH_INTERVAL_MS?.trim() ?? "300000";
  const flushIntervalMs = Number.parseInt(rawFlush, 10);
  if (!Number.isInteger(flushIntervalMs) || flushIntervalMs < 5_000) {
    throw new Error(`invalid DARIUS_S3_FLUSH_INTERVAL_MS: ${rawFlush} (must be an integer >= 5000)`);
  }
  const sse = env.DARIUS_S3_SSE?.trim() !== "0";

  return {
    bucket,
    region,
    endpoint,
    accessKeyId,
    secretAccessKey,
    prefix,
    flushIntervalMs,
    sse,
    allowHttp,
  };
}

/** Parse and validate Control Plane environment variables fail-closed in production. */
export function parseControlPlaneEnv(env: Readonly<Record<string, string | undefined>>): ControlPlaneEnvConfig {
  const isProd = env.NODE_ENV === "production";
  const host = (env.HOST ?? "0.0.0.0").trim() || "0.0.0.0";
  const rawPort = env.PORT ?? "4747";
  const port = Number.parseInt(rawPort, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`invalid PORT: ${rawPort}`);
  }

  const proxyIps = splitCsv(env.PROXY_IPS);
  const allowedHosts = splitCsv(env.ALLOWED_HOSTS);
  const allowedDevices = splitCsv(env.ALLOWED_DEVICES);
  const approverDevices = splitCsv(env.APPROVER_DEVICES);
  const rawRequirePasskey = env.REQUIRE_PASSKEY_APPROVE?.trim() ?? "";
  const rawWebauthnRpId = env.WEBAUTHN_RP_ID?.trim() ?? "";
  const rawVaultKey = env.VAULT_MASTER_KEY_HEX?.trim() ?? "";
  const vaultMasterKeyHex = rawVaultKey.length > 0 ? rawVaultKey : null;
  const rawPasskeyBoot = env.PASSKEY_BOOTSTRAP_SECRET?.trim() ?? "";
  const passkeyBootstrapSecret = rawPasskeyBoot.length > 0 ? rawPasskeyBoot : null;
  const bayWriteAllowedDomains = splitCsv(env.BAY_WRITE_ALLOWED_DOMAINS);
  const rawDb = env.DATABASE_URL?.trim() ?? "";
  const databaseUrl = rawDb.length > 0 ? rawDb : null;

  if (vaultMasterKeyHex !== null && !/^[0-9a-f]{64}$/iu.test(vaultMasterKeyHex)) {
    throw new Error("VAULT_MASTER_KEY_HEX must be 64 hex characters");
  }

  if (isProd) {
    if (proxyIps.length === 0) throw new Error("PROXY_IPS is required in production");
    if (allowedHosts.length === 0) throw new Error("ALLOWED_HOSTS is required in production");
    if (allowedDevices.length === 0) throw new Error("ALLOWED_DEVICES is required in production");
    if (rawRequirePasskey === "0" && approverDevices.length === 0) {
      throw new Error("production with REQUIRE_PASSKEY_APPROVE=0 requires non-empty APPROVER_DEVICES");
    }
    if (approverDevices.length > 0) {
      const allowedLower = new Set(allowedDevices.map((d) => d.toLowerCase()));
      const hasAnyOverlap = approverDevices.some((d) => allowedLower.has(d.toLowerCase()));
      if (!hasAnyOverlap) {
        throw new Error("APPROVER_DEVICES contains no device present in ALLOWED_DEVICES");
      }
    }
  }

  const authConfig: MutableAuthConfig = {
    proxyIps,
    allowedHosts,
    allowedDevices,
    vaultMasterKeyHex,
  };
  if (approverDevices.length > 0) {
    authConfig.approverDevices = approverDevices;
  }
  if (rawRequirePasskey.length > 0) {
    authConfig.requirePasskeyForApprove = rawRequirePasskey === "1";
  }
  if (rawWebauthnRpId.length > 0) {
    authConfig.webauthnRpId = rawWebauthnRpId;
  }

  const result: MutableControlPlaneEnvConfig = {
    host,
    port,
    databaseUrl,
    authConfig,
  };
  const eventSink = parseS3EventSinkEnv(env);
  if (passkeyBootstrapSecret !== null) {
    result.passkeyBootstrapSecret = passkeyBootstrapSecret;
  }
  if (bayWriteAllowedDomains.length > 0) {
    result.bayWriteAllowedDomains = bayWriteAllowedDomains;
  }
  if (eventSink !== null) {
    result.eventSink = eventSink;
  }
  return result;
}

async function runMain(): Promise<void> {
  const cfg = parseControlPlaneEnv(process.env);

  let store: ControlPlaneStore;
  let storageKind: "postgres" | "memory" = "memory";
  let hydratedSummary: { readonly workspaces: number; readonly djinns: number; readonly candles: number; readonly milestones: number; readonly events: number } | null = null;

  if (cfg.databaseUrl !== null) {
    const sqlDir = join(import.meta.dirname, "..", "..", "sql", "v2");
    const migReport = await applyMigrations(createPsqlExecutor(cfg.databaseUrl), loadMigrationFiles(sqlDir));
    console.log(
      JSON.stringify({
        event: "darius.v2.migrations",
        applied: migReport.applied,
        skipped: migReport.skipped,
      }),
    );
    const pgStore = PostgresControlPlaneStore.connect(cfg.databaseUrl);
    const counts = pgStore.hydrateCounts();
    store = pgStore;
    storageKind = "postgres";
    hydratedSummary = {
      workspaces: counts.workspaces,
      djinns: counts.djinns,
      candles: counts.candles,
      milestones: counts.milestones,
      events: counts.events,
    };
  } else {
    store = new MemoryControlPlaneStore();
  }

  const running = await startControlPlaneServer({
    host: cfg.host,
    port: cfg.port,
    store,
    authConfig: cfg.authConfig,
    requireWorkerAuth: cfg.authConfig.allowedHosts.length > 0,
    passkeyBootstrapSecret: cfg.passkeyBootstrapSecret,
    bayWriteAllowedDomains: cfg.bayWriteAllowedDomains,
    eventSinkConfig: cfg.eventSink ?? null,
  });

  console.log(
    JSON.stringify({
      event: "darius.v2.listening",
      host: cfg.host,
      port: running.port,
      storage: storageKind,
      hydrated: hydratedSummary,
      allowedHostCount: cfg.authConfig.allowedHosts.length,
      allowedDeviceCount: cfg.authConfig.allowedDevices.length,
      approverDeviceCount: cfg.authConfig.approverDevices?.length ?? 0,
      requirePasskeyForApprove: cfg.authConfig.requirePasskeyForApprove === true,
      vaultConfigured: cfg.authConfig.vaultMasterKeyHex !== null,
      eventSinkConfigured: running.eventSink !== null,
      eventSinkBucket: cfg.eventSink?.bucket ?? null,
      duckdbAvailable: running.eventSink?.status().duckdbAvailable ?? false,
    }),
  );

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(JSON.stringify({ event: "darius.v2.shutdown", signal }));
    const forceTimer = setTimeout(() => process.exit(1), 8_000);
    forceTimer.unref();
    void (async () => {
      try {
        await running.close();
        process.exit(0);
      } catch (cause) {
        console.error(JSON.stringify({ event: "darius.v2.shutdown_error", error: errorMessage(cause) }));
        process.exit(1);
      }
    })();
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

if (import.meta.main) {
  try {
    await runMain();
  } catch (cause) {
    console.error(`darius-v2 boot failed: ${errorMessage(cause)}`);
    process.exit(1);
  }
}
