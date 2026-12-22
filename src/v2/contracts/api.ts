/**
 * Three-scope HTTP and MCP API contracts, read-only DuckDB memory query guard,
 * Candle actions, and Automation Dashboard snapshot types.
 */

import type { CandleSeverity, CandleState, DjinnRole, DjinnStatus, TokenScope } from "./events.ts";
import type { JsonRecord, ParseResult } from "./json.ts";
import { err, isFiniteNumber, isJsonRecord, isNonEmptyString, isString, ok, parseJsonRecord } from "./json.ts";

/** Canonical workspace slug: lowercase ASCII alphanumerics plus `.`, `_`, `-`, max 64 chars. */
export const WORKSPACE_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/u;

/** Returns a human-readable validation error when `raw` is not a valid workspace slug, else null. */
export function workspaceSlugProblem(raw: string): string | null {
  if (raw.length === 0) return "workspace slug must not be empty";
  if (raw.length > 64) return "workspace slug must be at most 64 characters";
  if (raw.includes("..")) return "workspace slug must not contain '..'";
  if (raw.startsWith("ws_")) return "workspace slug must not start with reserved prefix 'ws_'";
  if (!WORKSPACE_SLUG_RE.test(raw)) {
    return "workspace slug must use lowercase letters, digits, '.', '_' or '-', starting with a letter or digit";
  }
  return null;
}

export type ApiOperation =
  | "fleet.read"
  | "dashboard.read"
  | "djinn.status"
  | "memory.query"
  | "tracker.read"
  | "djinn.steer"
  | "djinn.order"
  | "djinn.handoff"
  | "tracker.write"
  | "candle.light"
  | "candle.answer"
  | "candle.accept"
  | "candle.out"
  | "approval.deny"
  | "approval.resolve"
  | "policy.write"
  | "mcp_edge.approve";

export const OPERATION_SCOPE = {
  "fleet.read": "read",
  "dashboard.read": "read",
  "djinn.status": "read",
  "memory.query": "read",
  "tracker.read": "read",
  "djinn.steer": "order",
  "djinn.order": "order",
  "djinn.handoff": "order",
  "tracker.write": "order",
  "candle.light": "order",
  "candle.answer": "approve",
  "candle.accept": "approve",
  "candle.out": "approve",
  "approval.deny": "order",
  "approval.resolve": "approve",
  "policy.write": "approve",
  "mcp_edge.approve": "approve",
} as const satisfies { readonly [K in ApiOperation]: TokenScope };

const SCOPE_RANK = {
  read: 1,
  order: 2,
  approve: 3,
} as const satisfies { readonly [K in TokenScope]: number };

export interface AuthCheck {
  readonly heldScope: TokenScope;
  readonly isHumanSession: boolean;
  readonly operation: ApiOperation;
  readonly tokenWorkspaceId: string | null;
  readonly targetWorkspaceId: string | null;
}

/**
 * Enforce the three-scope rule:
 * - `approve` is strictly human-only (agents can never hold or execute `approve`).
 * - A workspace-scoped token cannot mutate another workspace.
 */
export function canAuthorizeOperation(check: AuthCheck): boolean {
  const required = OPERATION_SCOPE[check.operation];
  if (required === "approve" && !check.isHumanSession) return false;
  if (check.heldScope === "approve" && !check.isHumanSession) return false;
  if (SCOPE_RANK[check.heldScope] < SCOPE_RANK[required]) return false;
  if (check.tokenWorkspaceId !== null && check.targetWorkspaceId === null) {
    return false;
  }
  if (
    check.tokenWorkspaceId !== null &&
    check.targetWorkspaceId !== null &&
    check.tokenWorkspaceId !== check.targetWorkspaceId
  ) {
    return false;
  }
  return true;
}

export interface DjinnSteerRequest {
  readonly djinnId: string;
  readonly body: string;
  readonly branchRef: string | null;
}

export type CandleActionKind = "answer" | "accept" | "out";

export interface CandleActionRequest {
  readonly workspaceId: string;
  readonly key: string;
  readonly action: CandleActionKind;
  readonly note: string | null;
}

export interface MemoryQueryRequest {
  readonly workspaceId: string;
  readonly sql: string;
  readonly maxRows: number;
}

export interface MilestoneFinderItem {
  readonly id: string;
  readonly number: number;
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  readonly status: string;
  readonly lastWorkAt: string | null;
  readonly createdAt: string;
}

export interface DashboardDjinnSummary {
  readonly id: string;
  readonly workspaceId: string;
  readonly role: DjinnRole;
  readonly title: string;
  readonly status: DjinnStatus;
  readonly harness: string;
  readonly model: string | null;
  readonly pendingMessages: number;
  readonly activeRunId: string | null;
  readonly spendTodayUsd: number;
  readonly branchRef?: string | null;
  readonly latestCommitSha?: string | null;
  readonly lastSummary?: string | null;
  readonly lastRunStatus?: string | null;
}

export interface DashboardCandleSummary {
  readonly id: string;
  readonly workspaceId: string;
  readonly key: string;
  readonly title: string;
  readonly severity: CandleSeverity;
  readonly state: CandleState;
  readonly owningDjinnId: string | null;
  readonly litAt: string;
}

export interface DashboardSnapshot {
  readonly generatedAt: string;
  readonly djinns: readonly DashboardDjinnSummary[];
  readonly litCandles: readonly DashboardCandleSummary[];
  readonly pendingApprovals: number;
  readonly dueJobs: number;
  readonly failingVigils: number;
  readonly onlineWorkers: number;
}

const READ_ONLY_SQL_START = /^(SELECT|WITH)\b/iu;
const FORBIDDEN_SQL_TOKENS =
  /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|TRUNCATE|ATTACH|DETACH|COPY|EXPORT|IMPORT|PRAGMA|CALL|LOAD|INSTALL|SET|GETENV|READ_TEXT|READ_BLOB|READ_CSV|READ_CSV_AUTO|READ_JSON|READ_JSON_AUTO|READ_NDJSON|READ_NDJSON_AUTO|READ_PARQUET|READ_PARQUET_METADATA|PARQUET_SCAN|GLOB|CURRENT_SETTING|HTTPFS|DUCKDB_SETTINGS|DUCKDB_SECRETS|WHICH_SECRET)\b/iu;

function validateReadOnlySqlSyntax(sql: string): string | null {
  if (sql.includes("--") || sql.includes("/*") || sql.includes("*/")) {
    return "SQL comments are not allowed";
  }
  let inSingleQuote = false;
  let depth = 0;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (inSingleQuote) {
      if (ch === "'") {
        if (sql[i + 1] === "'") {
          i += 1;
          continue;
        }
        inSingleQuote = false;
      }
      continue;
    }
    if (ch === "'") {
      inSingleQuote = true;
      continue;
    }
    if (ch === "(") {
      depth += 1;
      continue;
    }
    if (ch === ")") {
      depth -= 1;
      if (depth < 0) {
        return "unbalanced parentheses in SQL query";
      }
    }
  }
  if (inSingleQuote) {
    return "unterminated SQL string literal";
  }
  if (depth !== 0) {
    return "unbalanced parentheses in SQL query";
  }
  return null;
}

/** Ensure a DuckDB memory query is a single read-only SELECT or WITH statement. */
export function validateReadOnlyMemorySql(sql: string): ParseResult<string> {
  const trimmed = sql.trim().replace(/;+\s*$/u, "");
  if (trimmed.length === 0) return err("SQL query must not be empty");
  if (trimmed.includes(";")) return err("multi-statement SQL is not allowed");
  const syntaxError = validateReadOnlySqlSyntax(trimmed);
  if (syntaxError !== null) return err(syntaxError);
  if (!READ_ONLY_SQL_START.test(trimmed)) return err("only SELECT or WITH read-only queries are allowed");
  if (FORBIDDEN_SQL_TOKENS.test(trimmed)) return err("SQL contains a forbidden mutating or host-access keyword");
  return ok(trimmed);
}

/** Parse and validate a Candle operator action request from JSON text. */
export function parseCandleActionJson(raw: string): ParseResult<CandleActionRequest> {
  const parsed = parseJsonRecord(raw);
  if (!parsed.ok) return parsed;
  const rec = parsed.value;
  if (!isNonEmptyString(rec.workspaceId)) return err("workspaceId must be non-empty");
  if (!isNonEmptyString(rec.key)) return err("key must be non-empty");
  if (rec.action !== "answer" && rec.action !== "accept" && rec.action !== "out") {
    return err("action must be 'answer', 'accept', or 'out'");
  }
  const note = rec.note;
  if (note !== undefined && note !== null && !isString(note)) return err("note must be a string or null");
  if (rec.action === "answer" && !isNonEmptyString(note)) {
    return err("answer action requires a non-empty note");
  }
  return ok({
    workspaceId: rec.workspaceId,
    key: rec.key,
    action: rec.action,
    note: note ?? null,
  });
}

function parseDjinnSummary(rec: JsonRecord): DashboardDjinnSummary | null {
  if (!isNonEmptyString(rec.id) || !isNonEmptyString(rec.workspaceId) || !isNonEmptyString(rec.title)) return null;
  if (rec.role !== "master" && rec.role !== "task") return null;
  if (
    rec.status !== "idle" &&
    rec.status !== "running" &&
    rec.status !== "waiting_human" &&
    rec.status !== "blocked" &&
    rec.status !== "completed" &&
    rec.status !== "failed" &&
    rec.status !== "cancelled"
  ) {
    return null;
  }
  if (!isString(rec.harness)) return null;
  const model = rec.model === null || rec.model === undefined ? null : isString(rec.model) ? rec.model : undefined;
  const activeRunId = rec.activeRunId === null || rec.activeRunId === undefined ? null : isString(rec.activeRunId) ? rec.activeRunId : undefined;
  if (model === undefined || activeRunId === undefined) return null;
  if (!isFiniteNumber(rec.pendingMessages) || !isFiniteNumber(rec.spendTodayUsd)) return null;
  return {
    id: rec.id,
    workspaceId: rec.workspaceId,
    role: rec.role,
    title: rec.title,
    status: rec.status,
    harness: rec.harness,
    model,
    pendingMessages: rec.pendingMessages,
    activeRunId,
    spendTodayUsd: rec.spendTodayUsd,
  };
}

function parseCandleSummary(rec: JsonRecord): DashboardCandleSummary | null {
  if (!isNonEmptyString(rec.id) || !isNonEmptyString(rec.workspaceId) || !isNonEmptyString(rec.key) || !isNonEmptyString(rec.title)) return null;
  if (rec.severity !== "critical" && rec.severity !== "high" && rec.severity !== "medium" && rec.severity !== "low" && rec.severity !== "info") return null;
  if (rec.state !== "lit" && rec.state !== "answered" && rec.state !== "accepted" && rec.state !== "out") return null;
  const owningDjinnId = rec.owningDjinnId === null || rec.owningDjinnId === undefined ? null : isString(rec.owningDjinnId) ? rec.owningDjinnId : undefined;
  if (owningDjinnId === undefined || !isNonEmptyString(rec.litAt)) return null;
  return {
    id: rec.id,
    workspaceId: rec.workspaceId,
    key: rec.key,
    title: rec.title,
    severity: rec.severity,
    state: rec.state,
    owningDjinnId,
    litAt: rec.litAt,
  };
}

/** Parse and validate a DashboardSnapshot response from JSON text. */
export function parseDashboardSnapshotJson(raw: string): ParseResult<DashboardSnapshot> {
  const parsed = parseJsonRecord(raw);
  if (!parsed.ok) return parsed;
  const rec = parsed.value;
  if (!isNonEmptyString(rec.generatedAt)) return err("generatedAt must be non-empty");
  if (!Array.isArray(rec.djinns) || !Array.isArray(rec.litCandles)) return err("djinns and litCandles must be arrays");
  if (!isFiniteNumber(rec.pendingApprovals) || !isFiniteNumber(rec.dueJobs) || !isFiniteNumber(rec.failingVigils) || !isFiniteNumber(rec.onlineWorkers)) {
    return err("dashboard counts must be finite numbers");
  }
  const djinns: DashboardDjinnSummary[] = [];
  for (const item of rec.djinns) {
    if (!isJsonRecord(item)) return err("invalid djinn entry");
    const summary = parseDjinnSummary(item);
    if (summary === null) return err("invalid djinn summary fields");
    djinns.push(summary);
  }
  const litCandles: DashboardCandleSummary[] = [];
  for (const item of rec.litCandles) {
    if (!isJsonRecord(item)) return err("invalid candle entry");
    const summary = parseCandleSummary(item);
    if (summary === null) return err("invalid candle summary fields");
    litCandles.push(summary);
  }
  return ok({
    generatedAt: rec.generatedAt,
    djinns,
    litCandles,
    pendingApprovals: rec.pendingApprovals,
    dueJobs: rec.dueJobs,
    failingVigils: rec.failingVigils,
    onlineWorkers: rec.onlineWorkers,
  });
}
