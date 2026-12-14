/**
 * Production Control Plane entrypoint for the darius v2 server (`bun src/v2/main.ts`).
 * Reads fail-closed auth configuration from environment variables, verifies Postgres
 * reachability when `DATABASE_URL` is configured, and handles SIGTERM/SIGINT cleanly.
 */

import { errorMessage } from "../runtime.ts";
import type { AuthConfig } from "./control-plane/auth.ts";
import { createPsqlExecutor } from "./control-plane/db.ts";
import { MemoryControlPlaneStore } from "./control-plane/store.ts";
import { startControlPlaneServer } from "./server.ts";

export interface ControlPlaneEnvConfig {
  readonly host: string;
  readonly port: number;
  readonly databaseUrl: string | null;
  readonly authConfig: AuthConfig;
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
  const rawVaultKey = env.VAULT_MASTER_KEY_HEX?.trim() ?? "";
  const vaultMasterKeyHex = rawVaultKey.length > 0 ? rawVaultKey : null;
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

  return {
    host,
    port,
    databaseUrl,
    authConfig: {
      proxyIps,
      allowedHosts,
      allowedDevices,
      vaultMasterKeyHex,
    },
  };
}

async function runMain(): Promise<void> {
  const cfg = parseControlPlaneEnv(process.env);

  if (cfg.databaseUrl !== null) {
    const db = createPsqlExecutor(cfg.databaseUrl);
    await db.queryRows("SELECT 1 AS ok");
  }

  const store = new MemoryControlPlaneStore();
  const running = await startControlPlaneServer({
    host: cfg.host,
    port: cfg.port,
    store,
    authConfig: cfg.authConfig,
  });

  console.log(
    JSON.stringify({
      event: "darius.v2.listening",
      host: cfg.host,
      port: running.port,
      postgresConfigured: cfg.databaseUrl !== null,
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
