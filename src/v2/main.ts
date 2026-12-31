/**
 * Production Control Plane entrypoint for the darius v2 server (`bun src/v2/main.ts`).
 * Reads fail-closed auth configuration from environment variables, verifies Postgres
 * reachability when `DATABASE_URL` is configured, and handles SIGTERM/SIGINT cleanly.
 */

import { join } from "node:path";

import { errorMessage } from "../runtime.ts";
import { isNonEmptyString, parseJsonRecord } from "./contracts/json.ts";
import { createCollieWireV2Client } from "./collie/schema-client.ts";
import { publishHubTreeScreens } from "./collie/tree-screens.ts";
import {
  createCollieWsRpcTransport,
  parseCollieDeviceKeyJson,
  resolveCollieEndpoints,
  type CloseableCollieWsRpcTransport,
  type CollieDeviceKeyBundle,
} from "./collie/ws-transport.ts";
import type { AuthConfig } from "./control-plane/auth.ts";
import { CollieJobDispatcher } from "./control-plane/collie-dispatcher.ts";
import { applyMigrations, createPsqlExecutor, loadMigrationFiles } from "./control-plane/db.ts";
import { PostgresControlPlaneStore } from "./control-plane/pg-store.ts";
import { MemoryControlPlaneStore, type ControlPlaneStore } from "./control-plane/store.ts";
import type { S3EventSinkConfig } from "./memory/event-sink.ts";
import { startControlPlaneServer } from "./server.ts";

export type ProjectWarrantMap = ReadonlyMap<string, string>;

export interface CollieDispatcherEnvConfig {
  readonly baseUrl: string;
  readonly machineId: string;
  readonly dispatchWarrant: string;
  readonly dispatchWarrantsByProject: ProjectWarrantMap;
  readonly candlePushWarrant: string | null;
  readonly deviceKey: CollieDeviceKeyBundle | null;
  readonly deviceId: string | null;
  readonly bearerToken: string | null;
  readonly hubProjectId: string | null;
  readonly treePublishIntervalMs: number;
}

export interface ControlPlaneEnvConfig {
  readonly host: string;
  readonly port: number;
  readonly databaseUrl: string | null;
  readonly authConfig: AuthConfig;
  readonly passkeyBootstrapSecret?: string | null;
  readonly bayWriteAllowedDomains?: readonly string[];
  readonly eventSink?: S3EventSinkConfig | null;
  readonly collieDispatch?: CollieDispatcherEnvConfig | null;
}

interface MutableControlPlaneEnvConfig {
  host: string;
  port: number;
  databaseUrl: string | null;
  authConfig: AuthConfig;
  passkeyBootstrapSecret?: string | null;
  bayWriteAllowedDomains?: readonly string[];
  eventSink?: S3EventSinkConfig | null;
  collieDispatch?: CollieDispatcherEnvConfig | null;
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

function parseProjectWarrantsJson(raw: string): ProjectWarrantMap {
  const out = new Map<string, string>();
  const trimmed = raw.trim();
  if (trimmed.length === 0) return out;
  const jsonText = trimmed.startsWith("{")
    ? trimmed
    : Buffer.from(trimmed, "base64").toString("utf8").trim();
  const parsed = parseJsonRecord(jsonText);
  if (!parsed.ok) {
    throw new Error("COLLIE_PROJECT_DISPATCH_WARRANTS_JSON must be a JSON object mapping project_id -> warrant_id");
  }
  for (const [k, v] of Object.entries(parsed.value)) {
    if (!isNonEmptyString(v) || k.trim().length === 0) {
      throw new Error(`COLLIE_PROJECT_DISPATCH_WARRANTS_JSON has invalid entry for '${k}'`);
    }
    out.set(k.trim(), v.trim());
  }
  return out;
}

function parseCollieDispatchEnv(
  env: Readonly<Record<string, string | undefined>>,
): CollieDispatcherEnvConfig | null {
  const baseUrl = env.COLLIE_BASE_URL?.trim() ?? "";
  if (baseUrl.length === 0) return null;

  resolveCollieEndpoints(baseUrl);

  const dispatchWarrantsByProject = parseProjectWarrantsJson(
    env.COLLIE_PROJECT_DISPATCH_WARRANTS_JSON ?? "",
  );
  const rawDefaultWarrant = env.COLLIE_DISPATCH_WARRANT?.trim() ?? "";
  const firstScopedWarrant = dispatchWarrantsByProject.values().next().value ?? "";
  const dispatchWarrant = rawDefaultWarrant.length > 0 ? rawDefaultWarrant : firstScopedWarrant;
  if (dispatchWarrant.length === 0) {
    throw new Error(
      "COLLIE_DISPATCH_WARRANT or COLLIE_PROJECT_DISPATCH_WARRANTS_JSON is required when COLLIE_BASE_URL is set",
    );
  }
  const rawCandleWarrant = env.COLLIE_CANDLE_WARRANT?.trim() ?? "";
  const candlePushWarrant = rawCandleWarrant.length > 0 ? rawCandleWarrant : null;

  const rawDeviceId = env.COLLIE_DEVICE_ID?.trim() ?? "";
  const deviceId = rawDeviceId.length > 0 ? rawDeviceId : null;

  const rawKeyJson = env.COLLIE_DEVICE_KEY_JSON?.trim() ?? "";
  const rawAuthToken = env.COLLIE_AUTH_TOKEN?.trim() ?? "";
  let deviceKey: CollieDeviceKeyBundle | null = null;
  let bearerToken: string | null = null;
  if (rawKeyJson.length > 0) {
    deviceKey = parseCollieDeviceKeyJson(rawKeyJson, deviceId);
  } else if (rawAuthToken.length > 0) {
    bearerToken = rawAuthToken;
  } else {
    throw new Error("COLLIE_DEVICE_KEY_JSON or COLLIE_AUTH_TOKEN is required when COLLIE_BASE_URL is set");
  }

  const machineId = env.COLLIE_MACHINE_ID?.trim() || "minibuch-v2";
  const rawHubProjectId = env.COLLIE_HUB_PROJECT_ID?.trim() ?? "";
  const hubProjectId = rawHubProjectId.length > 0 ? rawHubProjectId : null;

  const rawTreeInterval = env.COLLIE_TREE_PUBLISH_INTERVAL_MS?.trim() ?? "60000";
  const treePublishIntervalMs = Number.parseInt(rawTreeInterval, 10);
  if (!Number.isInteger(treePublishIntervalMs) || (treePublishIntervalMs !== 0 && treePublishIntervalMs < 10_000)) {
    throw new Error(
      `invalid COLLIE_TREE_PUBLISH_INTERVAL_MS: ${rawTreeInterval} (must be 0 or an integer >= 10000)`,
    );
  }

  return {
    baseUrl,
    machineId,
    dispatchWarrant,
    dispatchWarrantsByProject,
    candlePushWarrant,
    deviceKey,
    deviceId: deviceKey?.deviceId ?? deviceId,
    bearerToken,
    hubProjectId,
    treePublishIntervalMs,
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
  const collieDispatch = parseCollieDispatchEnv(env);
  if (passkeyBootstrapSecret !== null) {
    result.passkeyBootstrapSecret = passkeyBootstrapSecret;
  }
  if (bayWriteAllowedDomains.length > 0) {
    result.bayWriteAllowedDomains = bayWriteAllowedDomains;
  }
  if (eventSink !== null) {
    result.eventSink = eventSink;
  }
  if (collieDispatch !== null) {
    result.collieDispatch = collieDispatch;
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

  let collieWsTransport: CloseableCollieWsRpcTransport | null = null;
  let collieDispatcher: CollieJobDispatcher | null = null;
  let collieClient: ReturnType<typeof createCollieWireV2Client> | null = null;
  if (cfg.collieDispatch !== undefined && cfg.collieDispatch !== null) {
    const c = cfg.collieDispatch;
    collieWsTransport = createCollieWsRpcTransport({
      baseUrl: c.baseUrl,
      deviceKey: c.deviceKey,
      deviceId: c.deviceId,
      bearerToken: c.bearerToken,
      machineId: c.machineId,
    });
    collieClient = createCollieWireV2Client({
      dispatchWarrant: c.dispatchWarrant,
      dispatchWarrantsByProject: c.dispatchWarrantsByProject,
      candlePushWarrant: c.candlePushWarrant,
      transport: collieWsTransport,
    });
    collieDispatcher = new CollieJobDispatcher({
      store,
      collieClient,
    });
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
    collieDispatcher,
  });

  let treePublishTimer: ReturnType<typeof setInterval> | null = null;
  if (
    collieClient !== null &&
    cfg.collieDispatch !== undefined &&
    cfg.collieDispatch !== null &&
    cfg.collieDispatch.treePublishIntervalMs > 0
  ) {
    const activeClient = collieClient;
    const configuredHubProject = cfg.collieDispatch.hubProjectId;
    const publishOnce = async (): Promise<void> => {
      const targetProjectId =
        configuredHubProject ??
        store.getProjectBinding("ws_darius")?.projectId ??
        null;
      if (targetProjectId === null) return;
      try {
        await publishHubTreeScreens(store, activeClient, { projectId: targetProjectId });
      } catch (cause) {
        console.error(
          JSON.stringify({
            event: "darius.v2.collie_tree_publish_error",
            error: errorMessage(cause),
          }),
        );
      }
    };
    treePublishTimer = setInterval(() => {
      void publishOnce();
    }, cfg.collieDispatch.treePublishIntervalMs);
    treePublishTimer.unref();
  }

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
      collieDispatcherConfigured: collieDispatcher !== null,
      collieBaseUrl: cfg.collieDispatch?.baseUrl ?? null,
      collieAuthMode:
        cfg.collieDispatch === undefined || cfg.collieDispatch === null
          ? null
          : cfg.collieDispatch.deviceKey !== null
            ? "ed25519"
            : "bearer",
      collieSeparateCandleWarrant:
        cfg.collieDispatch !== undefined &&
        cfg.collieDispatch !== null &&
        cfg.collieDispatch.candlePushWarrant !== null,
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
        if (treePublishTimer !== null) clearInterval(treePublishTimer);
        if (collieWsTransport !== null) collieWsTransport.close();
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
