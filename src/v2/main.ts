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
import { startControlPlaneServer } from "./server.ts";

export interface ControlPlaneEnvConfig {
  readonly host: string;
  readonly port: number;
  readonly databaseUrl: string | null;
  readonly authConfig: AuthConfig;
  readonly passkeyBootstrapSecret?: string | null;
  readonly bayWriteAllowedDomains?: readonly string[];
}

interface MutableControlPlaneEnvConfig {
  host: string;
  port: number;
  databaseUrl: string | null;
  authConfig: AuthConfig;
  passkeyBootstrapSecret?: string | null;
  bayWriteAllowedDomains?: readonly string[];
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
  if (passkeyBootstrapSecret !== null) {
    result.passkeyBootstrapSecret = passkeyBootstrapSecret;
  }
  if (bayWriteAllowedDomains.length > 0) {
    result.bayWriteAllowedDomains = bayWriteAllowedDomains;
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
      vaultConfigured: cfg.authConfig.vaultMasterKeyHex !== null,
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
