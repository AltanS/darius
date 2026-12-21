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
import { renderQrTerminal } from "../v2/qr.ts";
import { UsageError, type Command, type ParsedArgs } from "./registry.ts";

const USAGE = [
  "usage: darius pair [--url <url>] [--name <device>] [--scope read|order] [--workspace <slug>] [--no-wait] [--json]",
  "",
  "Pair this device with your darius v2 Control Plane via a 1-scan phone QR approval.",
  "Mints a scoped read/order API token (never approve) and writes v2-console.json + 0600 v2-secrets.json.",
].join("\n");

export interface ExecutePairOptions {
  readonly url?: string;
  readonly name?: string;
  readonly scope?: string;
  readonly workspace?: string;
  readonly noWait?: boolean;
  readonly json?: boolean;
  readonly fetchFn?: typeof fetch;
  readonly pollIntervalMs?: number;
  readonly signal?: AbortSignal;
  readonly writeOut?: (text: string) => void;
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

  const conn = resolveControlPlaneConnection({ urlOverride: opts.url ?? null });
  if (conn.controlPlaneUrl === null) {
    throw new UsageError(
      "Control Plane URL is not configured. Pass --url https://<control-plane> or set DARIUS_V2_URL.",
    );
  }
  const controlPlaneUrl = conn.controlPlaneUrl;

  let staged;
  try {
    staged = await stagePairDeviceHandoff({
      controlPlaneUrl,
      bearerToken: conn.bearerToken,
      deviceName,
      scope,
      workspace: opts.workspace?.trim() || null,
      fetchFn: opts.fetchFn,
    });
  } catch (cause) {
    const msg = cause instanceof HandoffHttpError ? cause.message : errorMessage(cause);
    return { exitCode: 1, status: "error", error: msg };
  }

  if (opts.noWait === true) {
    return {
      exitCode: 0,
      status: "pending",
      handoffId: staged.id,
      verifyCode: staged.verifyCode,
      approveUrl: staged.approveUrl,
      deviceName,
      scope,
      workspaceId: staged.workspaceId,
    };
  }

  if (opts.json !== true) {
    writeOut("");
    writeOut(renderQrTerminal(staged.approveUrl));
    writeOut("");
    writeOut(`  Pair device:  ${deviceName} (scope: ${scope}${staged.workspaceId !== null ? `, workspace: ${staged.workspaceId}` : ", fleet-wide"})`);
    writeOut(`  Verify code:  ${staged.verifyCode}`);
    writeOut(`  Approve URL:  ${staged.approveUrl}`);
    writeOut("");
    writeOut("Scan the QR code on your approver phone and hold 1 second to confirm (expires in 5 min)...");
  }

  let claimResult;
  try {
    claimResult = await waitForHandoffResult({
      controlPlaneUrl,
      bearerToken: conn.bearerToken,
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
  saveConsoleSecret("control_plane_token", claimResult.token);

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

export const pairCommand: Command = {
  name: "pair",
  summary: "Pair this device with a darius v2 Control Plane via one-scan phone QR approval",
  usage: "pair [--url <url>] [--name <device>] [--scope read|order] [--workspace <slug>] [--no-wait] [--json]",
  help: USAGE,
  flags: ["url", "name", "scope", "workspace", "no-wait"],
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
        noWait: args.flags["no-wait"] === true,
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

      if (outcome.status === "pending" && outcome.approveUrl !== undefined && outcome.verifyCode !== undefined) {
        console.log(renderQrTerminal(outcome.approveUrl));
        console.log(`Verify code: ${outcome.verifyCode}`);
        console.log(`Approve URL: ${outcome.approveUrl}`);
        return 0;
      }

      if (outcome.status === "approved") {
        console.log(
          `✓ Paired '${outcome.deviceName ?? "device"}' (scope: ${outcome.scope ?? "order"}). Saved token to ${outcome.secretsPath ?? "v2-secrets.json"} (0600) and config to ${outcome.configPath ?? "v2-console.json"}.`,
        );
        return 0;
      }

      if (outcome.status === "cancelled") {
        console.log("! Cancelled; no local token was written.");
        return 130;
      }

      console.log(`! ${outcome.error ?? "pairing failed"}`);
      return outcome.exitCode;
    } finally {
      process.off("SIGINT", onSigInt);
    }
  },
};
