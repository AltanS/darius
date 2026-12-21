/**
 * `darius pair [--url <url>] [--name <device>] [--scope read|order] [--workspace <slug>] [--no-wait] [--json]`
 *
 * Pair this device with a darius v2 Control Plane by scanning a terminal QR
 * code on your approver phone and holding 1 second to confirm. Automatically
 * stores `v2-console.json` and the minted `dar_...` token in `0o600
 * v2-secrets.json`.
 *
 * Security invariants:
 * - Refused inside unattended ritual/sandbox runs (`DARIUS_RUN`, `DARIUS_RUN_POLICY`, or mask).
 * - Paired tokens are strictly capped at `read` or `order` scope (never `approve`).
 * - Raw tokens are never printed to stdout or JSON output.
 */

import { hostname } from "node:os";

import { isInsideMask } from "../core/sandbox.ts";
import { errorMessage } from "../runtime.ts";
import {
  consoleConfigPath,
  consoleSecretsPath,
  loadConsoleConfig,
  saveConsoleConfig,
  saveConsoleSecret,
} from "../v2/console/config-store.ts";
import {
  HandoffHttpError,
  stagePairDeviceHandoff,
  waitForHandoffResult,
} from "../v2/handoff-client.ts";
import { resolveControlPlaneConnection } from "../v2/mcp/origin.ts";
import { tryRenderQrTerminal } from "../v2/qr.ts";
import { UsageError, type Command, type ParsedArgs } from "./registry.ts";

const USAGE = [
  "usage: darius pair [--url <url>] [--name <device>] [--scope read|order] [--workspace <slug>] [--ttl-days <1..365>] [--json]",
  "",
  "Pair this device with your darius v2 Control Plane via a 1-scan phone QR approval.",
  "Generates a scoped read/order API token locally (never approve, raw token never crosses the wire),",
  "activates its hash on confirmation, and writes v2-console.json + 0600 v2-secrets.json.",
].join("\n");

export interface ExecutePairOptions {
  readonly url?: string;
  readonly name?: string;
  readonly scope?: string;
  readonly workspace?: string;
  readonly ttlDays?: number;
  readonly json?: boolean;
  readonly fetchFn?: typeof fetch;
  readonly pollIntervalMs?: number;
  readonly signal?: AbortSignal;
  readonly writeOut?: (text: string) => void;
  readonly writeErr?: (text: string) => void;
}

export interface ExecutePairOutcome {
  readonly exitCode: number;
  readonly status: "approved" | "pending" | "denied" | "expired" | "cancelled" | "error";
  readonly handoffId?: string;
  readonly verifyCode?: string;
  readonly approveUrl?: string;
  readonly deviceName?: string;
  readonly scope?: "read" | "order";
  readonly workspaceId?: string | null;
  readonly configPath?: string;
  readonly secretsPath?: string;
  readonly error?: string;
}

function isEnvSet(name: string): boolean {
  const val = process.env[name];
  return val !== undefined && val.trim().length > 0;
}

function stringFlag(args: ParsedArgs, name: string): string | undefined {
  const value = args.flags[name];
  if (value === undefined || value === false) return undefined;
  if (value === true) throw new UsageError(`--${name} needs a value`);
  return value;
}

function defaultDeviceName(): string {
  const raw = hostname().trim();
  const clean = raw.length > 0 ? raw.slice(0, 64) : "paired-device";
  return clean;
}

export async function executePair(opts: ExecutePairOptions): Promise<ExecutePairOutcome> {
  const writeOut = opts.writeOut ?? ((text: string) => console.log(text));
  const writeErr = opts.writeErr ?? ((text: string) => process.stderr.write(`${text}\n`));
  const rawScope = (opts.scope ?? "order").trim().toLowerCase();
  if (rawScope === "approve") {
    throw new UsageError("paired device tokens are strictly limited to 'read' or 'order' scope (never 'approve')");
  }
  if (rawScope !== "read" && rawScope !== "order") {
    throw new UsageError(`--scope must be 'read' or 'order', got '${rawScope}'`);
  }
  const scope: "read" | "order" = rawScope;

  const deviceName = (opts.name ?? defaultDeviceName()).trim();
  if (deviceName.length === 0 || deviceName.length > 64) {
    throw new UsageError("--name must be 1 to 64 characters");
  }

  const ttlDays = opts.ttlDays ?? 90;
  if (!Number.isInteger(ttlDays) || ttlDays < 1 || ttlDays > 365) {
    throw new UsageError("--ttl-days must be an integer between 1 and 365");
  }

  const conn = resolveControlPlaneConnection({ urlOverride: opts.url ?? null });
  if (conn.controlPlaneUrl === null) {
    throw new UsageError(
      "Control Plane URL is not configured. Pass --url https://<control-plane> or set DARIUS_V2_URL.",
    );
  }
  const controlPlaneUrl = conn.controlPlaneUrl;

  // If a previously stored console token was revoked or downgraded to read-only,
  // retry once without the Bearer header so Tailscale device identity can re-pair.
  let activeBearerToken: string | null = conn.bearerToken;
  let staged;
  try {
    staged = await stagePairDeviceHandoff({
      controlPlaneUrl,
      bearerToken: activeBearerToken,
      deviceName,
      scope,
      workspace: opts.workspace?.trim() || null,
      ttlDays,
      fetchFn: opts.fetchFn,
    });
  } catch (cause) {
    if (
      cause instanceof HandoffHttpError &&
      (cause.status === 401 || cause.status === 403) &&
      conn.tokenSource === "console_secret" &&
      activeBearerToken !== null
    ) {
      activeBearerToken = null;
      try {
        staged = await stagePairDeviceHandoff({
          controlPlaneUrl,
          bearerToken: null,
          deviceName,
          scope,
          workspace: opts.workspace?.trim() || null,
          ttlDays,
          fetchFn: opts.fetchFn,
        });
      } catch (retryCause) {
        const msg = retryCause instanceof HandoffHttpError ? retryCause.message : errorMessage(retryCause);
        return { exitCode: 1, status: "error", error: msg };
      }
    } else {
      const msg = cause instanceof HandoffHttpError ? cause.message : errorMessage(cause);
      return { exitCode: 1, status: "error", error: msg };
    }
  }

  if (opts.json === true) {
    writeErr(
      JSON.stringify({
        event: "handoff_staged",
        handoffId: staged.id,
        verifyCode: staged.verifyCode,
        approveUrl: staged.approveUrl,
        expiresAt: staged.expiresAt,
      }),
    );
  } else {
    const qr = tryRenderQrTerminal(staged.approveUrl, { maxColumns: process.stdout.columns });
    writeOut("");
    if (qr.ok) {
      writeOut(qr.rendered);
      writeOut("");
    } else if (qr.reason === "terminal_too_narrow") {
      writeOut(`  (Terminal is narrower than ${String(qr.requiredColumns ?? 45)} columns; open the URL below on your approver phone.)`);
      writeOut("");
    }
    writeOut(`  Pair device:  ${deviceName} (scope: ${scope}, expires in ${String(ttlDays)}d${staged.workspaceId !== null ? `, workspace: ${staged.workspaceId}` : ", fleet-wide"})`);
    writeOut(`  Verify code:  ${staged.verifyCode}`);
    writeOut(`  Approve URL:  ${staged.approveUrl}`);
    writeOut("");
    writeOut("Scan the QR code on your approver phone and hold 1 second to confirm (expires in 5 min)...");
  }

  let claimResult;
  try {
    claimResult = await waitForHandoffResult({
      controlPlaneUrl,
      bearerToken: activeBearerToken,
      handoffId: staged.id,
      claimSecret: staged.claimSecret,
      expiresAt: staged.expiresAt,
      pollIntervalMs: opts.pollIntervalMs,
      fetchFn: opts.fetchFn,
      signal: opts.signal,
    });
  } catch (cause) {
    const msg = cause instanceof HandoffHttpError ? cause.message : errorMessage(cause);
    return {
      exitCode: 1,
      status: "error",
      handoffId: staged.id,
      verifyCode: staged.verifyCode,
      approveUrl: staged.approveUrl,
      error: msg,
    };
  }

  if (claimResult.status === "cancelled") {
    return {
      exitCode: 130,
      status: "cancelled",
      handoffId: staged.id,
      verifyCode: staged.verifyCode,
      approveUrl: staged.approveUrl,
    };
  }
  if (claimResult.status === "denied") {
    return {
      exitCode: 1,
      status: "denied",
      handoffId: staged.id,
      verifyCode: staged.verifyCode,
      approveUrl: staged.approveUrl,
      error: "pairing request was denied on approver device",
    };
  }
  if (claimResult.status === "expired") {
    return {
      exitCode: 1,
      status: "expired",
      handoffId: staged.id,
      verifyCode: staged.verifyCode,
      approveUrl: staged.approveUrl,
      error: "pairing handoff expired after 5 minutes; re-run darius pair",
    };
  }
  if (claimResult.status === "already_claimed") {
    return {
      exitCode: 1,
      status: "error",
      handoffId: staged.id,
      error: "handoff token was already claimed",
    };
  }
  if (claimResult.status !== "approved" || claimResult.kind !== "pair_device") {
    return {
      exitCode: 1,
      status: "error",
      handoffId: staged.id,
      error: "unexpected claim result for device pairing",
    };
  }

  const finalToken = claimResult.token ?? staged.clientToken;
  if (finalToken === undefined || finalToken.length === 0) {
    return {
      exitCode: 1,
      status: "error",
      handoffId: staged.id,
      error: "paired token missing from claim response",
    };
  }

  const existingCfg = loadConsoleConfig();
  const savedCfg = saveConsoleConfig({
    ...existingCfg,
    mode: "remote",
    activeWorkspace: opts.workspace?.trim() || existingCfg.activeWorkspace,
    db: {
      ...existingCfg.db,
      remoteUrl: controlPlaneUrl,
    },
    auth: {
      ...existingCfg.auth,
      mode: "token",
      tokenLabel: claimResult.deviceName,
    },
  });
  if (!savedCfg.ok) {
    return { exitCode: 1, status: "error", handoffId: staged.id, error: savedCfg.error };
  }
  saveConsoleSecret("control_plane_token", finalToken);

  return {
    exitCode: 0,
    status: "approved",
    handoffId: staged.id,
    verifyCode: staged.verifyCode,
    approveUrl: staged.approveUrl,
    deviceName: claimResult.deviceName,
    scope: claimResult.scope,
    workspaceId: claimResult.workspaceId,
    configPath: consoleConfigPath(),
    secretsPath: consoleSecretsPath(),
  };
}

function parseTtlDaysFlag(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+$/u.test(raw.trim())) throw new UsageError("--ttl-days must be an integer between 1 and 365");
  const n = Number(raw.trim());
  if (!Number.isInteger(n) || n < 1 || n > 365) throw new UsageError("--ttl-days must be an integer between 1 and 365");
  return n;
}

export const pairCommand: Command = {
  name: "pair",
  summary: "Pair this device with a darius v2 Control Plane via one-scan phone QR approval",
  usage: "pair [--url <url>] [--name <device>] [--scope read|order] [--workspace <slug>] [--ttl-days <1..365>] [--json]",
  help: USAGE,
  flags: ["url", "name", "scope", "workspace", "ttl-days"],
  async run(args: ParsedArgs): Promise<number> {
    if (isEnvSet("DARIUS_RUN") || isEnvSet("DARIUS_RUN_POLICY") || isInsideMask()) {
      const msg = "darius pair is disabled inside unattended runs and sandboxes";
      if (args.json) console.log(JSON.stringify({ ok: false, error: msg }));
      else console.log(`! ${msg}`);
      return 1;
    }
    if (args.positional.length > 0) {
      throw new UsageError(`unexpected positional argument '${args.positional[0] ?? ""}'\n${USAGE}`);
    }

    const controller = new AbortController();
    const onSigInt = (): void => controller.abort();
    process.once("SIGINT", onSigInt);

    try {
      const outcome = await executePair({
        url: stringFlag(args, "url"),
        name: stringFlag(args, "name"),
        scope: stringFlag(args, "scope"),
        workspace: stringFlag(args, "workspace"),
        ttlDays: parseTtlDaysFlag(stringFlag(args, "ttl-days")),
        json: args.json,
        signal: controller.signal,
      });

      if (args.json) {
        console.log(
          JSON.stringify({
            ok: outcome.exitCode === 0,
            status: outcome.status,
            handoffId: outcome.handoffId ?? null,
            verifyCode: outcome.verifyCode ?? null,
            approveUrl: outcome.approveUrl ?? null,
            deviceName: outcome.deviceName ?? null,
            scope: outcome.scope ?? null,
            workspaceId: outcome.workspaceId ?? null,
            configPath: outcome.configPath ?? null,
            secretsPath: outcome.secretsPath ?? null,
            error: outcome.error ?? null,
          }),
        );
        return outcome.exitCode;
      }

      if (outcome.status === "approved") {
        console.log(
          `✓ Paired '${outcome.deviceName ?? "device"}' (scope: ${outcome.scope ?? "order"}). Saved token to ${outcome.secretsPath ?? "v2-secrets.json"} (0600) and config to ${outcome.configPath ?? "v2-console.json"}.`,
        );
        return 0;
      }

      if (outcome.status === "cancelled") {
        console.log("! Cancelled; pending pairing request cancelled and no local token was written.");
        return 130;
      }

      console.log(`! ${outcome.error ?? "pairing failed"}`);
      return outcome.exitCode;
    } finally {
      process.off("SIGINT", onSigInt);
    }
  },
};
