/**
 * Break-glass `darius admin` SSH CLI for human operators on Bay.
 *
 * Subcommands:
 *   darius admin answer-candle --workspace <ws> --key <key> --action <answer|accept|out> [--note <text>] [--actor <actor>]
 *   darius admin set-key --provider <p> --label <l> [--workspace <ws>] [--monthly-budget <usd>]  (reads secret strictly from stdin)
 *   darius admin pause-all-jobs [--workspace <ws>]
 *   darius admin resume-all-jobs [--workspace <ws>]
 *   darius admin set-spend-cap --workspace <ws> [--daily <usd>] [--monthly <usd>]
 *   darius admin reissue-warrant --scope <dispatch|candle_push> --subject <id> [--ttl-hours <n>]
 */

import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { JsonValue } from "../core/model.ts";
import { errorMessage } from "../runtime.ts";
import { encryptVaultSecret } from "../v2/control-plane/auth.ts";
import { applyCandleAction } from "../v2/control-plane/candles.ts";
import { PostgresControlPlaneStore } from "../v2/control-plane/pg-store.ts";
import type { ControlPlaneStore } from "../v2/control-plane/store.ts";
import { UsageError, type Command, type ParsedArgs } from "./registry.ts";

const USAGE = [
  "usage: darius admin answer-candle --workspace <ws> --key <key> [--action answer|accept|out] [--note <text>] [--answer <text>] [--actor <id>] [--json]",
  "       darius admin set-key --provider <provider> --label <label> [--workspace <ws>] [--monthly-budget <usd>] [--json]  (reads secret from stdin)",
  "       darius admin pause-all-jobs [--workspace <ws>] [--json]",
  "       darius admin resume-all-jobs [--workspace <ws>] [--json]",
  "       darius admin set-spend-cap --workspace <ws> [--daily-usd <usd>] [--monthly-usd <usd>] [--json]",
  "       darius admin reissue-warrant --scope <dispatch|candle_push> --subject <id> [--ttl-hours <n>] [--json]",
].join("\n");

export interface AdminExecContext {
  readonly store: ControlPlaneStore;
  readonly vaultMasterKeyHex?: string | null;
  readonly readSecretStdin?: () => string;
  readonly nowIso?: string;
}

export interface AdminExecResult {
  readonly exitCode: number;
  readonly output: JsonValue;
  readonly summary: string;
}

function stringFlag(args: ParsedArgs, name: string): string | undefined {
  const val = args.flags[name];
  if (val === undefined || val === false) return undefined;
  if (val === true) throw new UsageError(`--${name} needs a value`);
  return val;
}

function envText(name: string): string | undefined {
  const raw = process.env[name]?.trim();
  return raw === undefined || raw.length === 0 ? undefined : raw;
}

function parsePositiveNumberFlag(raw: string | undefined, flagName: string): number | undefined {
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new UsageError(`--${flagName} must be a non-negative number`);
  }
  return parsed;
}

/** Pure break-glass admin dispatcher testable directly against any `ControlPlaneStore`. */
export function executeAdminCommand(args: ParsedArgs, ctx: AdminExecContext): AdminExecResult {
  const sub = args.positional[0];
  const nowIso = ctx.nowIso ?? new Date().toISOString();

  if (sub === "answer-candle") {
    const wsArg = stringFlag(args, "workspace")?.trim() ?? "";
    const key = stringFlag(args, "key")?.trim() ?? "";
    if (wsArg.length === 0 || key.length === 0) {
      throw new UsageError("darius admin answer-candle requires --workspace <ws> and --key <key>");
    }
    const ws = ctx.store.getWorkspace(wsArg);
    const workspaceId = ws?.id ?? wsArg;
    const answerShorthand = stringFlag(args, "answer");
    const rawAction = stringFlag(args, "action") ?? (answerShorthand !== undefined ? "answer" : "");
    if (rawAction !== "answer" && rawAction !== "accept" && rawAction !== "out") {
      throw new UsageError("darius admin answer-candle requires --action <answer|accept|out> (or --answer <text>)");
    }
    const note = stringFlag(args, "note") ?? answerShorthand ?? null;
    if (rawAction === "answer" && (note === null || note.trim().length === 0)) {
      throw new UsageError("answer action requires --note <text> or --answer <text>");
    }
    const actor = stringFlag(args, "actor")?.trim() || "ssh:admin";
    const resolved = applyCandleAction(ctx.store, {
      workspaceId,
      key,
      action: rawAction,
      note,
      actorId: actor,
      isHumanOperator: true,
      resolvedVia: "cli",
      nowIso,
    });
    return {
      exitCode: 0,
      output: {
        ok: true,
        candleId: resolved.candle.id,
        workspaceId: resolved.candle.workspaceId,
        key: resolved.candle.key,
        state: resolved.candle.state,
        trustedEventId: resolved.event.event_id,
      },
      summary: `Resolved Candle '${resolved.candle.key}' in '${resolved.candle.workspaceId}' -> ${resolved.candle.state} (${resolved.event.event_id}).`,
    };
  }

  if (sub === "set-key") {
    const provider = stringFlag(args, "provider")?.trim().toLowerCase() ?? "";
    const label = stringFlag(args, "label")?.trim() ?? "";
    if (provider.length === 0 || label.length === 0) {
      throw new UsageError("darius admin set-key requires --provider <provider> and --label <label>");
    }
    const masterKey = ctx.vaultMasterKeyHex ?? null;
    if (masterKey === null || !/^[0-9a-f]{64}$/iu.test(masterKey)) {
      return {
        exitCode: 1,
        output: { ok: false, error: "VAULT_MASTER_KEY_HEX (64 hex chars) is required to encrypt workspace keys" },
        summary: "VAULT_MASTER_KEY_HEX (64 hex chars) is required to encrypt workspace keys",
      };
    }
    const readSecret = ctx.readSecretStdin ?? (() => readFileSync(0, "utf8"));
    const secret = readSecret().replace(/\r?\n$/u, "");
    if (secret.trim().length === 0) {
      throw new UsageError("darius admin set-key reads the secret strictly from stdin (empty stdin received)");
    }
    const wsFlag = stringFlag(args, "workspace")?.trim();
    const workspaceId = wsFlag !== undefined && wsFlag.length > 0 ? (ctx.store.getWorkspace(wsFlag)?.id ?? wsFlag) : null;
    const monthlyBudgetUsd = parsePositiveNumberFlag(stringFlag(args, "monthly-budget"), "monthly-budget") ?? null;
    const encrypted = encryptVaultSecret(secret, masterKey);
    const saved = ctx.store.upsertWorkspaceKey({
      id: `key_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
      workspaceId,
      provider,
      label,
      ciphertextHex: encrypted.ciphertextHex,
      nonceHex: encrypted.nonceHex,
      tagHex: encrypted.tagHex,
      monthlyBudgetUsd,
      updatedAt: nowIso,
    });
    ctx.store.appendGlobalAudit({
      id: `aud_${randomUUID().slice(0, 12)}`,
      ruling: "admin.set_key",
      actorId: stringFlag(args, "actor")?.trim() || "ssh:admin",
      workspaceId,
      payload: { keyId: saved.id, provider: saved.provider, label: saved.label, monthlyBudgetUsd },
      createdAt: nowIso,
    });
    return {
      exitCode: 0,
      output: {
        ok: true,
        keyId: saved.id,
        workspaceId: saved.workspaceId,
        provider: saved.provider,
        label: saved.label,
        monthlyBudgetUsd: saved.monthlyBudgetUsd,
      },
      summary: `Stored encrypted key '${saved.label}' for provider '${saved.provider}' (${saved.workspaceId ?? "global"}).`,
    };
  }

  if (sub === "pause-all-jobs" || sub === "resume-all-jobs") {
    const pause = sub === "pause-all-jobs";
    const wsFlag = stringFlag(args, "workspace")?.trim();
    const workspaceId = wsFlag !== undefined && wsFlag.length > 0 ? (ctx.store.getWorkspace(wsFlag)?.id ?? wsFlag) : undefined;
    const jobs = ctx.store.listJobs(workspaceId);
    const touchedIds: string[] = [];
    for (const job of jobs) {
      if (job.paused !== pause) {
        ctx.store.upsertJob({ ...job, paused: pause });
        touchedIds.push(job.id);
      }
    }
    ctx.store.appendGlobalAudit({
      id: `aud_${randomUUID().slice(0, 12)}`,
      ruling: pause ? "admin.pause_all_jobs" : "admin.resume_all_jobs",
      actorId: stringFlag(args, "actor")?.trim() || "ssh:admin",
      workspaceId: workspaceId ?? null,
      payload: { affectedCount: touchedIds.length, jobIds: touchedIds },
      createdAt: nowIso,
    });
    return {
      exitCode: 0,
      output: {
        ok: true,
        action: sub,
        workspaceId: workspaceId ?? null,
        affectedCount: touchedIds.length,
        totalJobs: jobs.length,
      },
      summary: `${pause ? "Paused" : "Resumed"} ${String(touchedIds.length)} of ${String(jobs.length)} job(s).`,
    };
  }

  if (sub === "set-spend-cap") {
    const wsArg = stringFlag(args, "workspace")?.trim() ?? "";
    if (wsArg.length === 0) {
      throw new UsageError("darius admin set-spend-cap requires --workspace <ws>");
    }
    const ws = ctx.store.getWorkspace(wsArg);
    if (ws === null) {
      return {
        exitCode: 1,
        output: { ok: false, error: `workspace '${wsArg}' not found` },
        summary: `workspace '${wsArg}' not found`,
      };
    }
    const daily = parsePositiveNumberFlag(
      stringFlag(args, "daily-usd") ?? stringFlag(args, "daily"),
      "daily-usd",
    );
    const monthly = parsePositiveNumberFlag(
      stringFlag(args, "monthly-usd") ?? stringFlag(args, "monthly"),
      "monthly-usd",
    );
    if (daily === undefined && monthly === undefined) {
      throw new UsageError("darius admin set-spend-cap requires --daily-usd <usd> and/or --monthly-usd <usd>");
    }
    const updated = ctx.store.upsertWorkspace({
      ...ws,
      dailySpendCap: daily !== undefined ? daily : ws.dailySpendCap,
      monthlyBudgetUsd: monthly !== undefined ? monthly : (ws.monthlyBudgetUsd ?? null),
    });
    ctx.store.appendEvent({
      workspaceId: ws.id,
      djinnId: null,
      runId: null,
      kind: "operator.ruling",
      zone: "trusted",
      trustLabel: "trusted",
      originTrust: "human_verified",
      parentEventIds: [],
      isHumanOperator: true,
      sourceEventIds: [],
      payload: {
        ruling: "admin.set_spend_cap",
        dailySpendCap: updated.dailySpendCap,
        monthlyBudgetUsd: updated.monthlyBudgetUsd ?? null,
      },
      createdAt: nowIso,
    });
    return {
      exitCode: 0,
      output: {
        ok: true,
        workspaceId: updated.id,
        dailySpendCap: updated.dailySpendCap,
        monthlyBudgetUsd: updated.monthlyBudgetUsd ?? null,
      },
      summary: `Updated spend caps for '${updated.slug}': daily=${String(updated.dailySpendCap)}, monthly=${String(updated.monthlyBudgetUsd ?? null)}.`,
    };
  }

  if (sub === "reissue-warrant") {
    const scope = stringFlag(args, "scope")?.trim() ?? "";
    const subject = stringFlag(args, "subject")?.trim() ?? "";
    if ((scope !== "dispatch" && scope !== "candle_push") || subject.length === 0) {
      throw new UsageError(
        "darius admin reissue-warrant requires --scope <dispatch|candle_push> and --subject <id>",
      );
    }
    const ttlHours = parsePositiveNumberFlag(stringFlag(args, "ttl-hours"), "ttl-hours") ?? 24;
    const signingKey = ctx.vaultMasterKeyHex ?? null;
    if (signingKey === null || !/^[0-9a-f]{64}$/iu.test(signingKey)) {
      return {
        exitCode: 1,
        output: { ok: false, error: "VAULT_MASTER_KEY_HEX (64 hex chars) is required to sign reissued warrants" },
        summary: "VAULT_MASTER_KEY_HEX (64 hex chars) is required to sign reissued warrants",
      };
    }
    const warrantId = `wrt_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const issuedAtMs = Date.parse(nowIso);
    const expiresAt = new Date(issuedAtMs + Math.max(1, ttlHours) * 3_600_000).toISOString();
    const headerPayload = Buffer.from(
      JSON.stringify({ v: 2, id: warrantId, scope, subject, issuedAt: nowIso, expiresAt }),
      "utf8",
    ).toString("base64url");
    const mac = createHmac("sha256", Buffer.from(signingKey, "hex"))
      .update(headerPayload)
      .digest("base64url");
    const token = `cw2.${headerPayload}.${mac}`;
    ctx.store.appendGlobalAudit({
      id: `aud_${randomUUID().slice(0, 12)}`,
      ruling: "admin.reissue_warrant",
      actorId: stringFlag(args, "actor")?.trim() || "ssh:admin",
      workspaceId: null,
      payload: { warrantId, scope, subject, expiresAt },
      createdAt: nowIso,
    });
    return {
      exitCode: 0,
      output: {
        ok: true,
        warrantId,
        scope,
        subject,
        expiresAt,
        token,
      },
      summary: `Reissued ${scope} warrant ${warrantId} for '${subject}' (expires ${expiresAt}).`,
    };
  }

  throw new UsageError(
    sub === undefined
      ? "admin requires a subcommand: answer-candle, set-key, pause-all-jobs, resume-all-jobs, set-spend-cap, or reissue-warrant"
      : `unknown admin subcommand '${sub}'`,
  );
}

const ADMIN_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "answer-candle",
  "set-key",
  "pause-all-jobs",
  "resume-all-jobs",
  "set-spend-cap",
  "reissue-warrant",
]);

export const adminCommand: Command = {
  name: "admin",
  summary: "Break-glass SSH operator CLI for Bay (Candles, keys via stdin, job pause/resume, spend caps, warrants).",
  usage: "admin answer-candle|set-key|pause-all-jobs|resume-all-jobs|set-spend-cap|reissue-warrant",
  help: USAGE,
  flags: [
    "workspace",
    "key",
    "action",
    "note",
    "answer",
    "actor",
    "provider",
    "label",
    "monthly-budget",
    "daily-usd",
    "monthly-usd",
    "daily",
    "monthly",
    "scope",
    "subject",
    "ttl-hours",
    "database-url",
  ],
  async run(args: ParsedArgs): Promise<number> {
    const sub = args.positional[0];
    if (sub === undefined || !ADMIN_SUBCOMMANDS.has(sub)) {
      throw new UsageError(
        sub === undefined
          ? "admin requires a subcommand: answer-candle, set-key, pause-all-jobs, resume-all-jobs, set-spend-cap, or reissue-warrant"
          : `unknown admin subcommand '${sub}'`,
      );
    }
    const databaseUrl = stringFlag(args, "database-url") ?? envText("DATABASE_URL");
    if (databaseUrl === undefined) {
      throw new UsageError("darius admin requires --database-url <url> or DATABASE_URL");
    }
    try {
      const store = PostgresControlPlaneStore.connect(databaseUrl);
      const res = executeAdminCommand(args, {
        store,
        vaultMasterKeyHex: envText("VAULT_MASTER_KEY_HEX") ?? null,
      });
      if (args.json) {
        process.stdout.write(`${JSON.stringify(res.output)}\n`);
      } else {
        const stream = res.exitCode === 0 ? process.stdout : process.stderr;
        stream.write(`${res.summary}\n`);
      }
      return res.exitCode;
    } catch (cause) {
      if (cause instanceof UsageError) throw cause;
      const msg = errorMessage(cause);
      if (args.json) {
        process.stdout.write(`${JSON.stringify({ ok: false, error: msg, code: 1 })}\n`);
      } else {
        process.stderr.write(`darius admin failed: ${msg}\n`);
      }
      return 1;
    }
  },
};
