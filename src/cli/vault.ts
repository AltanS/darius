/**
 * `darius vault push --label <name> [--workspace <slug> | --global] [--provider <name>] [--file <path>] [--json-prefix <prefix>] [--budget <usd>] [--url <url>] [--no-wait] [--json]`
 *
 * Stage an encrypted secret from this workstation to the darius v2 Control Plane
 * vault and print a terminal QR code so your approver phone can confirm it with
 * a single 1-second hold.
 *
 * Security invariants:
 * - Refused inside unattended ritual/sandbox runs (`DARIUS_RUN`, `DARIUS_RUN_POLICY`, or mask).
 * - Never accepts a secret as a CLI argument (use `--file`, piped stdin, or hidden TTY prompt).
 * - Never puts secrets in QR codes, approval URLs, stdout, or error messages.
 * - Staged secrets stay encrypted and inert until confirmed on an approver device.
 */

import { readFileSync } from "node:fs";

import { readMarker } from "../core/marker.ts";
import { isInsideMask } from "../core/sandbox.ts";
import { errorMessage } from "../runtime.ts";
import {
  extractJsonPathSecret,
  HandoffHttpError,
  matchJsonPrefixSecret,
  readHandoffMetaNumber,
  readHandoffMetaString,
  stageStoreKeyHandoff,
  waitForHandoffResult,
} from "../v2/handoff-client.ts";
import { resolveControlPlaneConnection } from "../v2/mcp/origin.ts";
import { tryRenderQrTerminal } from "../v2/qr.ts";
import { looksLikeKey, promptHidden } from "./key.ts";
import { UsageError, type Command, type ParsedArgs } from "./registry.ts";

const USAGE = [
  "usage: darius vault push --label <name> [--workspace <slug> | --global] [--provider <name>]",
  "                         [--file <path>] [--json-path <a.b.c> | --json-prefix <prefix>]",
  "                         [--budget <usd>] [--url <url>] [--no-wait] [--json]",
  "",
  "Stage a secret from --file, piped stdin, or a hidden terminal prompt into the Control Plane",
  "vault, then confirm it in one scan on your approver phone. Never pass secrets as CLI flags.",
].join("\n");

export interface ExecuteVaultPushOptions {
  readonly cwd: string;
  readonly label: string;
  readonly workspace?: string;
  readonly global?: boolean;
  readonly provider?: string;
  readonly file?: string;
  readonly jsonPath?: string;
  readonly jsonPrefix?: string;
  readonly budgetUsd?: number | null;
  readonly url?: string;
  readonly stdinText?: string;
  readonly noWait?: boolean;
  readonly json?: boolean;
  readonly isTerminal?: () => boolean;
  readonly promptHiddenFn?: (question: string) => Promise<string>;
  readonly readStdinRaw?: () => string;
  readonly fetchFn?: typeof fetch;
  readonly pollIntervalMs?: number;
  readonly signal?: AbortSignal;
  readonly writeOut?: (text: string) => void;
  readonly writeErr?: (text: string) => void;
}

export interface ExecuteVaultPushOutcome {
  readonly exitCode: number;
  readonly status: "approved" | "pending" | "denied" | "expired" | "cancelled" | "error";
  readonly handoffId?: string;
  readonly verifyCode?: string;
  readonly approveUrl?: string;
  readonly provider?: string;
  readonly label?: string;
  readonly workspaceId?: string | null;
  readonly secretSha256Prefix?: string;
  readonly secretLength?: number;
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

function parseBudgetFlag(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  if (!/^\d+(?:\.\d+)?$/u.test(raw.trim())) {
    throw new UsageError("--budget must be a positive number of US dollars");
  }
  const n = Number(raw.trim());
  if (!Number.isFinite(n) || n <= 0) {
    throw new UsageError("--budget must be greater than 0");
  }
  return n;
}

function looksLikeSecretWord(word: string): boolean {
  const trimmed = word.trim();
  if (trimmed.length < 16) return false;
  if (trimmed.startsWith("dk_") || trimmed.startsWith("dar_") || trimmed.startsWith("ghp_")) return true;
  return looksLikeKey(trimmed);
}

function refuseSecretArgs(args: ParsedArgs): void {
  const checkedValues: string[] = [...args.positional];
  for (const [flagName, values] of Object.entries(args.repeated)) {
    if (flagName === "file" || flagName === "url" || flagName === "json-path" || flagName === "json-prefix") continue;
    checkedValues.push(...values);
  }
  if (checkedValues.some(looksLikeSecretWord)) {
    throw new UsageError(
      "a secret on the command line is refused. Pass it via --file <path>, piped stdin, or the hidden terminal prompt instead.",
    );
  }
}

function resolveDefaultWorkspace(cwd: string): string | null {
  try {
    const marker = readMarker(cwd);
    if (marker !== null && marker.project.trim().length > 0) {
      return marker.project.trim();
    }
  } catch {
    // Ignore invalid marker and fall back to env.
  }
  const envProj = process.env.DARIUS_PROJECT?.trim();
  return envProj !== undefined && envProj.length > 0 ? envProj : null;
}

function extractSecretFromContent(
  rawContent: string,
  jsonPath: string | undefined,
  jsonPrefix: string | undefined,
  sourceName: string,
): string {
  if (jsonPath !== undefined && jsonPrefix !== undefined) {
    throw new UsageError("use --json-path or --json-prefix, not both");
  }
  if (jsonPath !== undefined) {
    const trimmedPath = jsonPath.trim();
    if (trimmedPath.length === 0) throw new UsageError("--json-path must not be empty");
    const found = extractJsonPathSecret(rawContent, trimmedPath);
    if (found === null) {
      throw new UsageError(`no non-empty JSON string found at path '${trimmedPath}' in ${sourceName}`);
    }
    return found;
  }
  if (jsonPrefix !== undefined) {
    const prefix = jsonPrefix.trim();
    if (prefix.length === 0) throw new UsageError("--json-prefix must not be empty");
    const matched = matchJsonPrefixSecret(rawContent, prefix);
    if (matched.status === "ambiguous") {
      throw new UsageError(
        `found ${String(matched.count)} distinct JSON values starting with '${prefix}' in ${sourceName}; pass --json-path <a.b.c> to select the exact key`,
      );
    }
    if (matched.status === "none") {
      throw new UsageError(`no JSON string starting with '${prefix}' was found in ${sourceName}`);
    }
    return matched.value;
  }

  const lines = rawContent
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) {
    throw new UsageError(`${sourceName} is empty; no secret found`);
  }
  if (lines.length === 1 && lines[0] !== undefined) {
    return lines[0];
  }
  throw new UsageError(
    `${sourceName} has ${String(lines.length)} lines; pass a single-line secret or use --json-path / --json-prefix for JSON config files`,
  );
}

async function resolveVaultSecret(opts: ExecuteVaultPushOptions): Promise<string> {
  if (opts.file !== undefined) {
    let raw: string;
    try {
      raw = readFileSync(opts.file, "utf8");
    } catch (cause) {
      throw new UsageError(`cannot read ${opts.file}: ${errorMessage(cause)}`);
    }
    return extractSecretFromContent(raw, opts.jsonPath, opts.jsonPrefix, opts.file);
  }

  if (opts.stdinText !== undefined) {
    return extractSecretFromContent(opts.stdinText, opts.jsonPath, opts.jsonPrefix, "stdin");
  }

  const isTerminal = opts.isTerminal ?? (() => process.stdin.isTTY === true);
  if (!isTerminal()) {
    const readRaw = opts.readStdinRaw ?? (() => readFileSync(0, "utf8"));
    return extractSecretFromContent(readRaw(), opts.jsonPath, opts.jsonPrefix, "stdin");
  }

  const promptFn = opts.promptHiddenFn ?? promptHidden;
  const entered = (await promptFn(`Paste secret for '${opts.label}' and press Enter (hidden): `)).trim();
  if (entered.length === 0) {
    throw new UsageError("secret must not be empty");
  }
  return entered;
}

export async function executeVaultPush(opts: ExecuteVaultPushOptions): Promise<ExecuteVaultPushOutcome> {
  const writeOut = opts.writeOut ?? ((text: string) => console.log(text));
  const writeErr = opts.writeErr ?? ((text: string) => process.stderr.write(`${text}\n`));
  const label = opts.label.trim();
  if (label.length === 0) {
    throw new UsageError("--label <name> is required");
  }
  if (opts.workspace !== undefined && opts.global === true) {
    throw new UsageError("use --workspace <slug> or --global, not both");
  }

  const workspace =
    opts.global === true
      ? null
      : opts.workspace !== undefined
        ? opts.workspace.trim()
        : resolveDefaultWorkspace(opts.cwd);

  const provider = (opts.provider ?? "external-http").trim().toLowerCase() || "external-http";
  const conn = resolveControlPlaneConnection({ urlOverride: opts.url ?? null });
  if (conn.controlPlaneUrl === null) {
    throw new UsageError(
      "Control Plane URL is not configured. Pass --url https://<control-plane>, set DARIUS_V2_URL, or run `darius pair` first.",
    );
  }
  const controlPlaneUrl = conn.controlPlaneUrl;

  const secret = await resolveVaultSecret(opts);

  let staged;
  try {
    staged = await stageStoreKeyHandoff({
      controlPlaneUrl,
      bearerToken: conn.bearerToken,
      workspace,
      provider,
      label,
      secret,
      monthlyBudgetUsd: opts.budgetUsd ?? null,
      fetchFn: opts.fetchFn,
    });
  } catch (cause) {
    const msg = cause instanceof HandoffHttpError ? cause.message : errorMessage(cause);
    return { exitCode: 1, status: "error", error: msg };
  }

  const shaPrefix = readHandoffMetaString(staged.meta, "secretSha256Prefix");
  const secretLen = readHandoffMetaNumber(staged.meta, "secretLength");
  const scopeText = staged.workspaceId === null ? "global" : `workspace ${staged.workspaceId}`;

  if (opts.noWait === true) {
    return {
      exitCode: 0,
      status: "pending",
      handoffId: staged.id,
      verifyCode: staged.verifyCode,
      approveUrl: staged.approveUrl,
      provider,
      label,
      workspaceId: staged.workspaceId,
      secretSha256Prefix: shaPrefix,
      secretLength: secretLen,
    };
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
    writeOut(`  Vault target: ${provider}/${label} (${scopeText})`);
    writeOut(`  Verify code:  ${staged.verifyCode}`);
    writeOut(`  Fingerprint:  hmac:${shaPrefix} (${String(secretLen)} chars)`);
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
      error: "vault credential request was denied on approver device",
    };
  }
  if (claimResult.status === "expired") {
    return {
      exitCode: 1,
      status: "expired",
      handoffId: staged.id,
      verifyCode: staged.verifyCode,
      approveUrl: staged.approveUrl,
      error: "vault handoff expired after 5 minutes; re-run darius vault push",
    };
  }
  if (claimResult.status === "already_claimed") {
    return {
      exitCode: 1,
      status: "error",
      handoffId: staged.id,
      error: "handoff was already claimed",
    };
  }
  if (claimResult.status !== "approved" || claimResult.kind !== "store_key") {
    return {
      exitCode: 1,
      status: "error",
      handoffId: staged.id,
      error: "unexpected claim result for vault push",
    };
  }

  return {
    exitCode: 0,
    status: "approved",
    handoffId: staged.id,
    verifyCode: staged.verifyCode,
    approveUrl: staged.approveUrl,
    provider: claimResult.provider,
    label: claimResult.label,
    workspaceId: claimResult.workspaceId,
    secretSha256Prefix: shaPrefix,
    secretLength: secretLen,
  };
}

export const vaultCommand: Command = {
  name: "vault",
  summary: "Stage encrypted credentials into the darius v2 vault with one-scan phone QR confirmation",
  usage: "vault push --label <name> [--workspace <slug> | --global] [--provider <name>] [--file <path>] [--json-path <a.b.c> | --json-prefix <prefix>]",
  help: USAGE,
  flags: ["label", "workspace", "global", "provider", "file", "json-path", "json-prefix", "budget", "url", "no-wait"],
  async run(args: ParsedArgs): Promise<number> {
    if (isEnvSet("DARIUS_RUN") || isEnvSet("DARIUS_RUN_POLICY") || isInsideMask()) {
      const msg = "darius vault is disabled inside unattended runs and sandboxes";
      if (args.json) console.log(JSON.stringify({ ok: false, error: msg }));
      else console.log(`! ${msg}`);
      return 1;
    }

    refuseSecretArgs(args);

    const sub = args.positional[0];
    if (sub !== "push") {
      throw new UsageError(USAGE);
    }
    if (args.positional.length > 1) {
      throw new UsageError(`unexpected positional argument '${args.positional[1] ?? ""}'\n${USAGE}`);
    }

    const label = stringFlag(args, "label");
    if (label === undefined || label.trim().length === 0) {
      throw new UsageError(`--label <name> is required\n${USAGE}`);
    }

    const controller = new AbortController();
    const onSigInt = (): void => controller.abort();
    process.once("SIGINT", onSigInt);

    try {
      const outcome = await executeVaultPush({
        cwd: process.cwd(),
        label,
        workspace: stringFlag(args, "workspace"),
        global: args.flags.global === true,
        provider: stringFlag(args, "provider"),
        file: stringFlag(args, "file"),
        jsonPath: stringFlag(args, "json-path"),
        jsonPrefix: stringFlag(args, "json-prefix"),
        budgetUsd: parseBudgetFlag(stringFlag(args, "budget")),
        url: stringFlag(args, "url"),
        stdinText: args.flags.stdin === true ? (args.stdin ?? "") : undefined,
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
            provider: outcome.provider ?? null,
            label: outcome.label ?? null,
            workspaceId: outcome.workspaceId ?? null,
            secretSha256Prefix: outcome.secretSha256Prefix ?? null,
            secretLength: outcome.secretLength ?? null,
            error: outcome.error ?? null,
          }),
        );
        return outcome.exitCode;
      }

      if (outcome.status === "pending" && outcome.approveUrl !== undefined && outcome.verifyCode !== undefined) {
        const qr = tryRenderQrTerminal(outcome.approveUrl, { maxColumns: process.stdout.columns });
        if (qr.ok) console.log(qr.rendered);
        console.log(`Verify code: ${outcome.verifyCode}`);
        console.log(`Approve URL: ${outcome.approveUrl}`);
        return 0;
      }

      if (outcome.status === "approved") {
        const scopeText = outcome.workspaceId === null || outcome.workspaceId === undefined ? "global" : outcome.workspaceId;
        console.log(`✓ Stored ${outcome.provider ?? "external-http"}/${outcome.label ?? label} in Control Plane vault (${scopeText}).`);
        return 0;
      }

      if (outcome.status === "cancelled") {
        console.log("! Cancelled; staged credential remains inactive until approved or expired.");
        return 130;
      }

      console.log(`! ${outcome.error ?? "vault push failed"}`);
      return outcome.exitCode;
    } finally {
      process.off("SIGINT", onSigInt);
    }
  },
};
