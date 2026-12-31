/**
 * Minimal Per-Project Djinn Harness on Bay (`eu`).
 *
 * Hard anti-bloat invariants:
 * - Concise single module (<= 3,000 lines), <= 12 typed tools, ZERO shell/file tools,
 *   ZERO UI code, ZERO sub-agent spawning.
 * - Trust-split 30-second wake coalescing: human_verified triggers NEVER merge with
 *   internal_tool or external_untrusted events in the same wake context.
 * - Server-side provenance: computes monotonic wake_trust = min(origin_trust) and
 *   wake_reads strictly inside the harness, clamping all emitted records <= wake_trust.
 * - Daily + monthly USD spend cap enforcement (fail-closed 402 + Candle).
 * - Tiered ladder: deterministic rule -> small triage -> large plan, with deterministic
 *   no-model cassette replay support.
 * - Human Hold / Steer respect (refuses dispatching/sending to human_held orders,
 *   passes run_epoch, reads human_verified steer events as newest truth).
 * - Hardened runner_propose via ask_post: strictly requires wake_trust === "human_verified"
 *   and a candidateId present in host runners.discover (zero arbitrary argv/env/egress_allow).
 */

import { randomUUID } from "node:crypto";

import type { CollieWireV2Client } from "../collie/schema-client.ts";
import type { CandleSeverity, OriginTrust } from "../contracts/events.ts";
import {
  isFiniteNumber,
  isNonEmptyString,
  isString,
  type JsonRecord,
} from "../contracts/json.ts";
import {
  computeWakeTrust,
  minOriginTrust,
  originTrustRank,
  proposeBelief,
  resolveWakeProvenance,
} from "../memory/beliefs.ts";
import {
  queryMemoryTemplate,
  type DuckDbSqlBackend,
} from "../memory/duckdb-memory.ts";
import { createHybridMemoryBackend } from "../memory/hybrid-backend.ts";
import { renderProjectMemoryCard } from "../memory/memory-card.ts";
import { formatMemoryResultForModel } from "../memory/pi-tool.ts";
import { acquireWakeLease, markWakePending, releaseWakeLease } from "../memory/wake-lease.ts";
import type {
  PiModelProvider,
  PiToolCall,
  PiToolDefinition,
  PiTurnMessage,
  PiTurnOutput,
} from "../worker/pi-runtime.ts";
import { lightCandle } from "./candles.ts";
import { computeWorkspaceSpendToday } from "./djinn-runner.ts";
import type { McpEventsHub } from "./mcp-events-hub.ts";
import type {
  CandleRecord,
  ControlPlaneStore,
  OrderRecord,
} from "./store.ts";

export const WAKE_COALESCE_WINDOW_MS = 30_000;
export const MAX_HARNESS_TOOLS = 12;
const DEFAULT_MAX_TURNS = 6;
const DEFAULT_MAX_WAKE_SPEND_USD = 0.5;

const FORBIDDEN_RUNNER_PROPOSE_KEYS: readonly string[] = [
  "argv",
  "args",
  "env",
  "egress_allow",
  "egressAllow",
  "command",
  "cmd",
  "shell",
];

/** Exact 12-tool catalog for the minimal Per-Project Djinn Harness (zero shell/file/UI/sub-agent tools). */
export const DJINN_HARNESS_TOOLS: readonly PiToolDefinition[] = [
  {
    name: "runners_list",
    description: "List sanitized Collie runners available for this project.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "sessions_list",
    description: "List active and recent durable Collie orders and sessions in this workspace.",
    parameters: {
      type: "object",
      properties: {
        status: { type: "string", description: "Optional order status filter." },
      },
    },
  },
  {
    name: "session_read",
    description: "Read status, hold reason, and summary of one durable order in this workspace.",
    parameters: {
      type: "object",
      properties: {
        orderId: { type: "string", description: "Durable order ID." },
      },
      required: ["orderId"],
    },
  },
  {
    name: "order_start",
    description: "Start a new Collie order on an allowlisted runner (refuses if job is human_held).",
    parameters: {
      type: "object",
      properties: {
        runnerId: { type: "string", description: "Target Collie runner ID." },
        prompt: { type: "string", description: "Order prompt." },
        jobId: { type: "string", description: "Optional associated job ID." },
      },
      required: ["runnerId", "prompt"],
    },
  },
  {
    name: "order_send",
    description: "Send steering text to a running order with run_epoch fencing (refuses human_held orders).",
    parameters: {
      type: "object",
      properties: {
        orderId: { type: "string", description: "Target order ID." },
        body: { type: "string", description: "Follow-up message." },
      },
      required: ["orderId", "body"],
    },
  },
  {
    name: "order_stop",
    description: "Stop an active Collie order cleanly.",
    parameters: {
      type: "object",
      properties: {
        orderId: { type: "string", description: "Target order ID." },
        reason: { type: "string", description: "Optional stop reason." },
      },
      required: ["orderId"],
    },
  },
  {
    name: "board",
    description: "Read current Candles and pending belief proposals for this workspace.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "tracker",
    description: "Read milestone and spec verification counts for this workspace.",
    parameters: {
      type: "object",
      properties: {
        status: { type: "string", description: "Optional milestone status filter." },
      },
    },
  },
  {
    name: "job_upsert",
    description: "Create or update a scheduled Collie job (paused/schedule/checkCommand/onOffline).",
    parameters: {
      type: "object",
      properties: {
        slug: { type: "string", description: "Job slug." },
        title: { type: "string", description: "Job title." },
        scheduleCron: { type: "string", description: "Optional 5-field UTC cron schedule." },
        checkCommand: { type: "string", description: "Optional net-none check command." },
        runnerId: { type: "string", description: "Optional target runner ID." },
        onOffline: { type: "string", description: "skip, queue, or fallback:<runner>." },
        paused: { type: "boolean", description: "Whether job is paused." },
      },
      required: ["slug", "title"],
    },
  },
  {
    name: "ask_post",
    description: "Post a durable Candle or candidate-ID-only runner_propose ask to Collie Hill.",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", description: "'candle' or 'runner_propose'." },
        key: { type: "string", description: "Candle deduplication key." },
        title: { type: "string", description: "Short ask title." },
        body: { type: "string", description: "Clear ask body." },
        severity: { type: "string", description: "low, medium, high, critical, or info." },
        candidateId: { type: "string", description: "Discovered runner candidate ID (for runner_propose)." },
        machineId: { type: "string", description: "Host machine ID (for runner_propose)." },
        targetRole: { type: "string", description: "Intended runner role (for runner_propose)." },
      },
      required: ["title"],
    },
  },
  {
    name: "propose_belief",
    description: "Propose a durable belief update (human-gated promotion into current_beliefs).",
    parameters: {
      type: "object",
      properties: {
        topic: { type: "string", description: "Belief topic enum." },
        key: { type: "string", description: "Belief key." },
        value: { type: "string", description: "Belief value." },
        quote: { type: "string", description: "Optional <=300 char supporting quote." },
        supersedesId: { type: "string", description: "Optional belief ID superseded by this proposal." },
      },
      required: ["topic", "key", "value"],
    },
  },
  {
    name: "query_memory",
    description: "Query workspace memory using a fixed parameterized template.",
    parameters: {
      type: "object",
      properties: {
        template: { type: "string", description: "recent_events, search_text, trusted_rulings, lit_candles, recent_findings, vigil_latest, or by_kind." },
        query: { type: "string", description: "Search string for search_text." },
        kind: { type: "string", description: "EventKind for by_kind." },
        limit: { type: "number", description: "Max rows." },
      },
      required: ["template"],
    },
  },
];

/** Compute total USD spent during the current UTC month (YYYY-MM) across all runs in a workspace. */
export function computeWorkspaceSpendMonth(
  store: ControlPlaneStore,
  workspaceId: string,
  nowIso: string = new Date().toISOString(),
): number {
  const monthPrefix = nowIso.slice(0, 7);
  let total = 0;
  for (const run of store.listRuns(workspaceId)) {
    if (run.createdAt.startsWith(monthPrefix)) {
      total += run.costUsd;
    }
  }
  return Math.round(total * 1_000_000) / 1_000_000;
}

/** Resolve effective monthly USD budget cap from workspace record or active workspace/global keys. */
export function resolveWorkspaceMonthlyBudgetUsd(
  store: ControlPlaneStore,
  workspaceId: string,
  provider?: string,
): number | null {
  const ws = store.getWorkspace(workspaceId);
  if (ws !== null && ws.monthlyBudgetUsd !== undefined && ws.monthlyBudgetUsd !== null) {
    return ws.monthlyBudgetUsd;
  }
  const wsKeys = store.listWorkspaceKeys(workspaceId);
  const matchedWsKey =
    provider !== undefined
      ? wsKeys.find((k) => k.provider.toLowerCase() === provider.toLowerCase() && k.monthlyBudgetUsd !== null)
      : wsKeys.find((k) => k.monthlyBudgetUsd !== null);
  if (matchedWsKey !== undefined && matchedWsKey.monthlyBudgetUsd !== null) {
    return matchedWsKey.monthlyBudgetUsd;
  }
  const globalKeys = store.listWorkspaceKeys(null);
  const matchedGlobalKey =
    provider !== undefined
      ? globalKeys.find((k) => k.provider.toLowerCase() === provider.toLowerCase() && k.monthlyBudgetUsd !== null)
      : globalKeys.find((k) => k.monthlyBudgetUsd !== null);
  return matchedGlobalKey?.monthlyBudgetUsd ?? null;
}

export type SpendCapCheckResult =
  | { readonly allowed: true; readonly spentTodayUsd: number; readonly spentMonthUsd: number }
  | {
      readonly allowed: false;
      readonly httpStatus: 402;
      readonly capKind: "daily" | "monthly";
      readonly spentUsd: number;
      readonly capUsd: number;
      readonly error: string;
      readonly candle: CandleRecord | null;
    };

/** Enforce both daily and monthly USD spend caps fail-closed (HTTP 402 + optional Candle). */
export function checkWorkspaceSpendCaps(
  store: ControlPlaneStore,
  opts: {
    readonly workspaceId: string;
    readonly provider?: string;
    readonly nowIso?: string;
    readonly lightCapCandle?: boolean;
  },
): SpendCapCheckResult {
  const nowIso = opts.nowIso ?? new Date().toISOString();
  const ws = store.getWorkspace(opts.workspaceId);
  const spentTodayUsd = computeWorkspaceSpendToday(store, opts.workspaceId, nowIso);
  const spentMonthUsd = computeWorkspaceSpendMonth(store, opts.workspaceId, nowIso);

  if (ws !== null && ws.dailySpendCap !== null && spentTodayUsd >= ws.dailySpendCap) {
    const error = `workspace daily spend cap reached ($${spentTodayUsd.toFixed(4)} >= $${ws.dailySpendCap.toFixed(2)})`;
    const candle =
      opts.lightCapCandle === true
        ? lightCandle(store, {
            workspaceId: opts.workspaceId,
            key: "spend-cap:daily",
            title: "Daily spend cap reached",
            body: error,
            severity: "high",
            nowIso,
          }).candle
        : null;
    return {
      allowed: false,
      httpStatus: 402,
      capKind: "daily",
      spentUsd: spentTodayUsd,
      capUsd: ws.dailySpendCap,
      error,
      candle,
    };
  }

  const monthlyCap = resolveWorkspaceMonthlyBudgetUsd(store, opts.workspaceId, opts.provider);
  if (monthlyCap !== null && spentMonthUsd >= monthlyCap) {
    const error = `workspace monthly spend cap reached ($${spentMonthUsd.toFixed(4)} >= $${monthlyCap.toFixed(2)})`;
    const candle =
      opts.lightCapCandle === true
        ? lightCandle(store, {
            workspaceId: opts.workspaceId,
            key: "spend-cap:monthly",
            title: "Monthly spend cap reached",
            body: error,
            severity: "high",
            nowIso,
          }).candle
        : null;
    return {
      allowed: false,
      httpStatus: 402,
      capKind: "monthly",
      spentUsd: spentMonthUsd,
      capUsd: monthlyCap,
      error,
      candle,
    };
  }

  return { allowed: true, spentTodayUsd, spentMonthUsd };
}

export interface WakeTriggerInput {
  readonly triggerId: string;
  readonly workspaceId: string;
  readonly originTrust: OriginTrust;
  readonly sourceEventIds: readonly string[];
  readonly summary: string;
  readonly receivedAtMs: number;
}

export interface CoalescedWakeBatch {
  readonly workspaceId: string;
  readonly trustCeiling: OriginTrust;
  readonly triggerIds: readonly string[];
  readonly sourceEventIds: readonly string[];
  readonly summaries: readonly string[];
  readonly firstAtMs: number;
  readonly lastAtMs: number;
}

interface MutableWakeBatch {
  readonly workspaceId: string;
  readonly trustCeiling: OriginTrust;
  readonly triggerIds: string[];
  readonly sourceEventIds: Set<string>;
  readonly summaries: string[];
  readonly firstAtMs: number;
  lastAtMs: number;
}

/**
 * Trust-split 30-second wake coalescer.
 * Coalesces triggers within `windowMs` strictly inside the same `(workspaceId, originTrust)`
 * trust ceiling so `human_verified` triggers NEVER merge with untrusted triggers.
 */
export class TrustSplitWakeCoalescer {
  private readonly windowMs: number;
  private readonly batches: MutableWakeBatch[] = [];

  constructor(windowMs: number = WAKE_COALESCE_WINDOW_MS) {
    this.windowMs = Math.max(1, windowMs);
  }

  enqueue(trigger: WakeTriggerInput): void {
    const match = this.batches.find(
      (b) =>
        b.workspaceId === trigger.workspaceId &&
        b.trustCeiling === trigger.originTrust &&
        trigger.receivedAtMs >= b.firstAtMs &&
        trigger.receivedAtMs - b.firstAtMs <= this.windowMs,
    );
    if (match !== undefined) {
      match.triggerIds.push(trigger.triggerId);
      for (const id of trigger.sourceEventIds) {
        if (id.length > 0) match.sourceEventIds.add(id);
      }
      match.summaries.push(trigger.summary);
      if (trigger.receivedAtMs > match.lastAtMs) match.lastAtMs = trigger.receivedAtMs;
      return;
    }
    this.batches.push({
      workspaceId: trigger.workspaceId,
      trustCeiling: trigger.originTrust,
      triggerIds: [trigger.triggerId],
      sourceEventIds: new Set(trigger.sourceEventIds.filter((id) => id.length > 0)),
      summaries: [trigger.summary],
      firstAtMs: trigger.receivedAtMs,
      lastAtMs: trigger.receivedAtMs,
    });
  }

  /** Drain queued trust-pure batches for a workspace ordered highest trust first. */
  drainForWorkspace(workspaceId: string): readonly CoalescedWakeBatch[] {
    const ready: CoalescedWakeBatch[] = [];
    for (let i = this.batches.length - 1; i >= 0; i -= 1) {
      const batch = this.batches[i];
      if (batch === undefined || batch.workspaceId !== workspaceId) continue;
      this.batches.splice(i, 1);
      ready.push({
        workspaceId: batch.workspaceId,
        trustCeiling: batch.trustCeiling,
        triggerIds: [...batch.triggerIds],
        sourceEventIds: [...batch.sourceEventIds],
        summaries: [...batch.summaries],
        firstAtMs: batch.firstAtMs,
        lastAtMs: batch.lastAtMs,
      });
    }
    return ready.toSorted(
      (a, b) =>
        originTrustRank(b.trustCeiling) - originTrustRank(a.trustCeiling) ||
        a.firstAtMs - b.firstAtMs,
    );
  }
}

export interface WakeReplayCassette {
  readonly providerName: string;
  readonly model: string;
  readonly turns: readonly PiTurnOutput[];
}

/** Deterministic zero-network stub model provider driven by a recorded wake cassette. */
export function createReplayModelProvider(cassette: WakeReplayCassette): PiModelProvider {
  let cursor = 0;
  return {
    providerName: cassette.providerName,
    model: cassette.model,
    async step(_messages: readonly PiTurnMessage[], _tools?: readonly PiToolDefinition[]): Promise<PiTurnOutput> {
      const turn = cassette.turns[cursor];
      cursor += 1;
      if (turn === undefined) {
        return {
          assistantText: "Done.",
          toolCalls: [],
          done: true,
          costUsd: 0,
          inputTokens: 0,
          outputTokens: 0,
        };
      }
      return turn;
    },
  };
}

export type HarnessWakeTier = "deterministic_rule" | "small_triage" | "large_plan";

export interface DjinnHarnessDeps {
  readonly store: ControlPlaneStore;
  readonly collieClient?: CollieWireV2Client;
  readonly memoryBackend?: DuckDbSqlBackend;
  readonly eventsHub?: McpEventsHub;
  readonly triageProvider?: PiModelProvider;
  readonly planProvider?: PiModelProvider;
  readonly deterministicRule?: (batch: CoalescedWakeBatch) => string | null;
  readonly maxTurns?: number;
  readonly maxWakeSpendUsd?: number;
}

export interface HarnessWakeResult {
  readonly ok: boolean;
  readonly workspaceId: string;
  readonly wakeId: string | null;
  readonly wakeTrust: OriginTrust;
  readonly tier: HarnessWakeTier;
  readonly reply: string;
  readonly costUsd: number;
  readonly httpStatus: number;
  readonly toolsUsed: readonly string[];
  readonly emittedEventIds: readonly string[];
}

function isCandleSeverity(raw: string): raw is CandleSeverity {
  return raw === "critical" || raw === "high" || raw === "medium" || raw === "low" || raw === "info";
}

function parseJobOnOffline(raw: string | undefined): "skip" | "queue" | `fallback:${string}` {
  if (raw === "queue") return "queue";
  if (raw !== undefined && raw.startsWith("fallback:") && raw.length > "fallback:".length) {
    return `fallback:${raw.slice("fallback:".length)}`;
  }
  return "skip";
}

async function executeHarnessTool(opts: {
  readonly deps: DjinnHarnessDeps;
  readonly workspaceId: string;
  readonly wakeTrust: OriginTrust;
  readonly sourceEventIds: readonly string[];
  readonly call: PiToolCall;
  readonly nowIso: string;
}): Promise<{ readonly output: string; readonly readEventIds: readonly string[]; readonly observedTrust: OriginTrust }> {
  const { deps, workspaceId, wakeTrust, sourceEventIds, call, nowIso } = opts;
  const { store, collieClient } = deps;
  const binding = store.getProjectBinding(workspaceId);

  if (call.name === "runners_list") {
    if (collieClient === undefined) return { output: JSON.stringify({ runners: [] }), readEventIds: [], observedTrust: wakeTrust };
    const listed = await collieClient.runnersList({ projectId: binding?.projectId });
    return { output: JSON.stringify({ runners: listed.runners }), readEventIds: [], observedTrust: wakeTrust };
  }

  if (call.name === "sessions_list") {
    const statusFilter = isString(call.input.status) ? call.input.status : undefined;
    const orders = store.listOrders(workspaceId).filter((o) => statusFilter === undefined || o.status === statusFilter);
    return { output: JSON.stringify({ count: orders.length, orders }), readEventIds: [], observedTrust: "internal_tool" };
  }

  if (call.name === "session_read") {
    const orderId = isString(call.input.orderId) ? call.input.orderId : "";
    const order = store.getOrder(orderId);
    if (order === null || order.workspaceId !== workspaceId) {
      return { output: `error: order '${orderId}' not found`, readEventIds: [], observedTrust: "internal_tool" };
    }
    return { output: JSON.stringify(order), readEventIds: [], observedTrust: "internal_tool" };
  }

  if (call.name === "order_start") {
    const runnerId = isNonEmptyString(call.input.runnerId) ? call.input.runnerId.trim() : "";
    const prompt = isNonEmptyString(call.input.prompt) ? call.input.prompt.trim() : "";
    const jobId = isNonEmptyString(call.input.jobId) ? call.input.jobId.trim() : null;
    if (runnerId.length === 0 || prompt.length === 0) {
      return { output: "error: runnerId and prompt are required", readEventIds: [], observedTrust: "internal_tool" };
    }
    if (jobId !== null) {
      const held = store.listOrders(workspaceId, { jobId, status: "human_held" })[0];
      if (held !== undefined) {
        return {
          output: `error: order '${held.orderId}' is in human_held state; refusing to start overlapping order`,
          readEventIds: [],
          observedTrust: "internal_tool",
        };
      }
    }
    if (binding === null || collieClient === undefined) {
      return { output: "error: Collie dispatch client or project_bindings not configured", readEventIds: [], observedTrust: "internal_tool" };
    }
    const orderId = `ord_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const order: OrderRecord = store.createOrder({
      orderId,
      workspaceId,
      projectId: binding.projectId,
      cause: "djinn_wake",
      jobId,
      runnerId,
      machineId: null,
      collieSessionId: null,
      status: "running",
      runEpoch: 1,
      chainDepth: 1,
      originPrincipal: `djinn:${workspaceId}:${wakeTrust}`,
      holdReason: null,
      resultSummary: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    const runRes = await collieClient.sessionRun({
      projectId: binding.projectId,
      orderId: order.orderId,
      runnerId,
      cause: "djinn_wake",
      originPrincipal: order.originPrincipal,
      prompt,
      runEpoch: order.runEpoch,
      chainDepth: order.chainDepth,
    });
    const updated = store.updateOrder(order.orderId, {
      collieSessionId: runRes.sessionId,
      status: runRes.status === "human_held" ? "human_held" : runRes.ok ? (runRes.status === "completed" ? "completed" : "running") : "failed",
      holdReason: runRes.holdReason,
      resultSummary: runRes.summary ?? runRes.failureReason,
      updatedAt: nowIso,
    });
    return { output: JSON.stringify({ ok: runRes.ok, order: updated }), readEventIds: [], observedTrust: "internal_tool" };
  }

  if (call.name === "order_send") {
    const orderId = isNonEmptyString(call.input.orderId) ? call.input.orderId.trim() : "";
    const body = isNonEmptyString(call.input.body) ? call.input.body.trim() : "";
    const order = store.getOrder(orderId);
    if (order === null || order.workspaceId !== workspaceId) {
      return { output: `error: order '${orderId}' not found`, readEventIds: [], observedTrust: "internal_tool" };
    }
    if (order.status === "human_held") {
      return {
        output: `error: cannot send to human_held order '${order.orderId}'`,
        readEventIds: [],
        observedTrust: "internal_tool",
      };
    }
    if (collieClient === undefined || order.collieSessionId === null) {
      return { output: "error: order has no active Collie session", readEventIds: [], observedTrust: "internal_tool" };
    }
    const res = await collieClient.sessionSend({
      sessionId: order.collieSessionId,
      body: `[run_epoch=${String(order.runEpoch)}] ${body}`,
    });
    return {
      output: JSON.stringify({ ok: res.ok, delivered: res.delivered, runEpoch: order.runEpoch }),
      readEventIds: [],
      observedTrust: "internal_tool",
    };
  }

  if (call.name === "order_stop") {
    const orderId = isNonEmptyString(call.input.orderId) ? call.input.orderId.trim() : "";
    const order = store.getOrder(orderId);
    if (order === null || order.workspaceId !== workspaceId) {
      return { output: `error: order '${orderId}' not found`, readEventIds: [], observedTrust: "internal_tool" };
    }
    if (collieClient !== undefined && order.collieSessionId !== null) {
      await collieClient.sessionStop({
        sessionId: order.collieSessionId,
        reason: isString(call.input.reason) ? call.input.reason : undefined,
      });
    }
    const updated = store.updateOrder(order.orderId, { status: "cancelled", updatedAt: nowIso });
    return { output: JSON.stringify({ ok: true, order: updated }), readEventIds: [], observedTrust: "internal_tool" };
  }

  if (call.name === "board") {
    const candles = store.listCandles(workspaceId);
    const proposals = store.listProposals(workspaceId, "pending");
    return { output: JSON.stringify({ candles, pendingProposals: proposals }), readEventIds: [], observedTrust: "internal_tool" };
  }

  if (call.name === "tracker") {
    const statusFilter = isString(call.input.status) ? call.input.status : undefined;
    const milestones = store
      .listMilestones(workspaceId)
      .filter((m) => statusFilter === undefined || m.status === statusFilter)
      .map((m) => {
        const specs = store.listSpecs(m.id);
        let verified = 0;
        let total = 0;
        for (const s of specs) {
          const checks = store.listSpecChecks(s.id);
          total += checks.length;
          verified += checks.filter((c) => c.status === "verified").length;
        }
        return { number: m.number, slug: m.slug, title: m.title, status: m.status, verified, total };
      });
    return { output: JSON.stringify({ milestones }), readEventIds: [], observedTrust: "internal_tool" };
  }

  if (call.name === "job_upsert") {
    const slug = isNonEmptyString(call.input.slug) ? call.input.slug.trim() : "";
    const title = isNonEmptyString(call.input.title) ? call.input.title.trim() : "";
    if (slug.length === 0 || title.length === 0) {
      return { output: "error: slug and title are required", readEventIds: [], observedTrust: "internal_tool" };
    }
    const existing = store.listJobs(workspaceId).find((j) => j.slug === slug);
    const saved = store.upsertJob({
      id: existing?.id ?? `job_${randomUUID().slice(0, 12)}`,
      workspaceId,
      djinnId: existing?.djinnId ?? store.findMasterDjinn(workspaceId)?.id ?? null,
      slug,
      title,
      triggerKind: existing?.triggerKind ?? "schedule",
      scheduleCron: isString(call.input.scheduleCron) ? call.input.scheduleCron : (existing?.scheduleCron ?? null),
      checkCommand: isString(call.input.checkCommand) ? call.input.checkCommand : (existing?.checkCommand ?? null),
      isolationOverride: existing?.isolationOverride ?? null,
      readsUntrustedExt: existing?.readsUntrustedExt ?? false,
      paused: call.input.paused === true ? true : call.input.paused === false ? false : (existing?.paused ?? false),
      blockedReason: existing?.blockedReason ?? null,
      consecutiveSameFailures: existing?.consecutiveSameFailures ?? 0,
      lastFailureReason: existing?.lastFailureReason ?? null,
      nextDueAt: existing?.nextDueAt ?? null,
      executor: "collie",
      onOffline: isString(call.input.onOffline) ? parseJobOnOffline(call.input.onOffline) : (existing?.onOffline ?? "skip"),
      runnerId: isString(call.input.runnerId) ? call.input.runnerId : (existing?.runnerId ?? null),
      missedPeriods: existing?.missedPeriods ?? 0,
      consecutiveEqualFailures: existing?.consecutiveEqualFailures ?? 0,
      lastFailureHash: existing?.lastFailureHash ?? null,
    });
    return { output: JSON.stringify({ ok: true, jobId: saved.id, slug: saved.slug }), readEventIds: [], observedTrust: "internal_tool" };
  }

  if (call.name === "ask_post") {
    const kind = isString(call.input.kind) ? call.input.kind : "candle";
    if (kind === "runner_propose") {
      // Hardened runner_propose: ONLY when wakeTrust === "human_verified", candidateId-only, verified against runners.discover!
      if (wakeTrust !== "human_verified") {
        return {
          output: `error: runner_propose requires wake_trust='human_verified' (current wake_trust='${wakeTrust}')`,
          readEventIds: [],
          observedTrust: wakeTrust,
        };
      }
      for (const forbidden of FORBIDDEN_RUNNER_PROPOSE_KEYS) {
        if (call.input[forbidden] !== undefined) {
          return {
            output: `error: runner_propose forbids arbitrary '${forbidden}'; pass candidateId, machineId, and targetRole only`,
            readEventIds: [],
            observedTrust: wakeTrust,
          };
        }
      }
      const candidateId = isNonEmptyString(call.input.candidateId) ? call.input.candidateId.trim() : "";
      const machineId = isNonEmptyString(call.input.machineId) ? call.input.machineId.trim() : "";
      const targetRole = isNonEmptyString(call.input.targetRole) ? call.input.targetRole.trim() : "";
      if (candidateId.length === 0 || machineId.length === 0 || targetRole.length === 0) {
        return {
          output: "error: runner_propose requires candidateId, machineId, and targetRole",
          readEventIds: [],
          observedTrust: wakeTrust,
        };
      }
      if (collieClient === undefined || binding === null) {
        return { output: "error: Collie client and project_bindings required for runner_propose", readEventIds: [], observedTrust: wakeTrust };
      }
      const discovered = await collieClient.runnersDiscover({ machineId });
      const match = discovered.runners.find((r) => r.runnerId === candidateId && r.machineId === machineId);
      if (match === undefined) {
        return {
          output: `error: candidateId '${candidateId}' was not found in runners.discover on host '${machineId}'`,
          readEventIds: [],
          observedTrust: wakeTrust,
        };
      }
      const { candle } = lightCandle(store, {
        workspaceId,
        key: `runner-propose:${machineId}:${candidateId}`,
        title: isNonEmptyString(call.input.title) ? call.input.title : `Approve runner '${candidateId}' on '${machineId}'`,
        body: JSON.stringify({ candidateId, machineId, targetRole }),
        severity: "medium",
        nowIso,
      });
      await collieClient.asksPost({
        externalId: candle.id,
        projectId: binding.projectId,
        kind: "approval",
        key: candle.key,
        title: candle.title,
        body: candle.body,
        severity: candle.severity,
      });
      return {
        output: JSON.stringify({ ok: true, candleId: candle.id, candidateId, machineId, targetRole }),
        readEventIds: [],
        observedTrust: wakeTrust,
      };
    }

    const key = isNonEmptyString(call.input.key) ? call.input.key.trim() : `ask:${randomUUID().slice(0, 8)}`;
    const title = isNonEmptyString(call.input.title) ? call.input.title.trim() : "";
    const body = isNonEmptyString(call.input.body) ? call.input.body.trim() : title;
    const sevRaw = isString(call.input.severity) ? call.input.severity : "medium";
    const severity: CandleSeverity = isCandleSeverity(sevRaw) ? sevRaw : "medium";
    const { candle } = lightCandle(store, { workspaceId, key, title, body, severity, nowIso });
    if (collieClient !== undefined && binding !== null) {
      await collieClient.asksPost({
        externalId: candle.id,
        projectId: binding.projectId,
        kind: "candle",
        key: candle.key,
        title: candle.title,
        body: candle.body,
        severity: candle.severity,
      });
    }
    return { output: JSON.stringify({ ok: true, candleId: candle.id, key: candle.key }), readEventIds: [], observedTrust: "internal_tool" };
  }

  if (call.name === "propose_belief") {
    const topic = isString(call.input.topic) ? call.input.topic : "";
    const key = isString(call.input.key) ? call.input.key : "";
    const value = isString(call.input.value) ? call.input.value : "";
    const quote = isString(call.input.quote) ? call.input.quote : null;
    const supersedesId = isString(call.input.supersedesId) ? call.input.supersedesId : null;
    // Clamp proposal trust strictly to <= wakeTrust (non-human Djinn can never self-approve beliefs).
    const clampedCallerTrust: OriginTrust =
      wakeTrust === "human_verified" ? "internal_tool" : wakeTrust;
    const res = proposeBelief(store, {
      workspaceId,
      topic,
      key,
      value,
      quote,
      supersedesId,
      sourceEventIds,
      callerTrust: clampedCallerTrust,
      isHumanOperator: false,
      nowIso,
    });
    if (!res.ok) return { output: `error: ${res.error}`, readEventIds: [], observedTrust: wakeTrust };
    return {
      output: JSON.stringify({ ok: true, proposalId: res.value.proposal.proposalId, originTrust: res.value.proposal.originTrust }),
      readEventIds: [],
      observedTrust: wakeTrust,
    };
  }

  if (call.name === "query_memory") {
    const template = isString(call.input.template) ? call.input.template : "";
    const backend = deps.memoryBackend ?? createHybridMemoryBackend({ store });
    const res = await queryMemoryTemplate(backend, {
      workspaceId,
      template,
      query: isString(call.input.query) ? call.input.query : undefined,
      kind: isString(call.input.kind) ? call.input.kind : undefined,
      limit: isFiniteNumber(call.input.limit) ? call.input.limit : 25,
    });
    if (!res.ok) return { output: `error: ${res.error}`, readEventIds: [], observedTrust: "internal_tool" };
    const readIds: string[] = [];
    let observedTrust: OriginTrust = "human_verified";
    for (const row of res.value.rows) {
      if (isNonEmptyString(row.event_id)) {
        readIds.push(row.event_id);
        const lin = store.getEventLineage(row.event_id);
        observedTrust = minOriginTrust(observedTrust, lin?.originTrust ?? "external_untrusted");
      }
    }
    if (res.value.dataset === "all_untrusted" && observedTrust === "human_verified") {
      observedTrust = "internal_tool";
    }
    return { output: formatMemoryResultForModel(res.value), readEventIds: readIds, observedTrust };
  }

  return { output: `error: unknown harness tool '${call.name}'`, readEventIds: [], observedTrust: "internal_tool" };
}

function collectHumanSteerTruth(store: ControlPlaneStore, workspaceId: string): readonly string[] {
  return store
    .listEventsSince(0, workspaceId)
    .filter(
      (ev) =>
        (ev.originTrust ?? ev.origin_trust) === "human_verified" &&
        (ev.quarantinedAt ?? ev.quarantined_at ?? null) === null &&
        (ev.kind === "djinn.message" || ev.kind === "operator.ruling" || ev.kind === "candle.answered"),
    )
    .slice(-5)
    .map((ev) => {
      const body = isString(ev.payload.body)
        ? ev.payload.body
        : isString(ev.payload.note)
          ? ev.payload.note
          : JSON.stringify(ev.payload);
      return `[seq=${String(ev.seq)} ${ev.kind}] ${body}`;
    });
}

function emitClampedWakeReply(opts: {
  readonly store: ControlPlaneStore;
  readonly workspaceId: string;
  readonly wakeTrust: OriginTrust;
  readonly sourceEventIds: readonly string[];
  readonly body: string;
  readonly tier: HarnessWakeTier;
  readonly costUsd: number;
  readonly nowIso: string;
}): string {
  // Djinn replies are non-human; clamp emitted originTrust strictly <= min(wakeTrust, internal_tool).
  const emittedTrust: OriginTrust =
    opts.wakeTrust === "external_untrusted" ? "external_untrusted" : "internal_tool";
  const ev = opts.store.appendEvent({
    workspaceId: opts.workspaceId,
    djinnId: opts.store.findMasterDjinn(opts.workspaceId)?.id ?? null,
    runId: null,
    kind: "djinn.reply",
    zone: "untrusted",
    trustLabel: emittedTrust === "external_untrusted" ? "untrusted_external" : "untrusted_internal",
    originTrust: emittedTrust,
    parentEventIds: opts.sourceEventIds,
    isHumanOperator: false,
    sourceEventIds: opts.sourceEventIds,
    payload: {
      body: opts.body,
      tier: opts.tier,
      costUsd: opts.costUsd,
      wakeTrust: opts.wakeTrust,
    },
    createdAt: opts.nowIso,
  });
  return ev.event_id;
}

/**
 * Execute one trust-pure coalesced wake batch through the minimal 3-tier
 * Per-Project Djinn Harness under a durable workspace wake lease.
 */
export async function runProjectDjinnWake(
  deps: DjinnHarnessDeps,
  batch: CoalescedWakeBatch,
  opts?: { readonly nowIso?: string; readonly claudeMdContent?: string | null },
): Promise<HarnessWakeResult> {
  const { store } = deps;
  const nowIso = opts?.nowIso ?? new Date().toISOString();
  const holderId = `harness:${batch.workspaceId}:${randomUUID().slice(0, 8)}`;

  const lease = acquireWakeLease(store, {
    workspaceId: batch.workspaceId,
    holderId,
    nowIso,
  });
  if (!lease.acquired) {
    markWakePending(store, batch.workspaceId);
    return {
      ok: false,
      workspaceId: batch.workspaceId,
      wakeId: null,
      wakeTrust: batch.trustCeiling,
      tier: "deterministic_rule",
      reply: "Wake coalesced behind active workspace lease.",
      costUsd: 0,
      httpStatus: 202,
      toolsUsed: [],
      emittedEventIds: [],
    };
  }

  try {
    // 1. Render deterministic L3 Memory Card and compute server-side wake_trust + wake_reads.
    const card = renderProjectMemoryCard(store, {
      workspaceId: batch.workspaceId,
      claudeMdContent: opts?.claudeMdContent ?? null,
    });
    const extraTrusts: OriginTrust[] = [batch.trustCeiling];
    if (card.claudeMdTrust !== null) extraTrusts.push(card.claudeMdTrust);

    const initialWakeRead = resolveWakeProvenance(store, {
      workspaceId: batch.workspaceId,
      inputEventIds: batch.sourceEventIds,
      inputBeliefIds: card.includedBeliefIds,
      cardHash: card.cardHash,
      extraTrusts,
      nowIso,
    });
    let currentWakeTrust = computeWakeTrust([initialWakeRead.wakeTrust, batch.trustCeiling]);
    const observedEventIds = new Set<string>(batch.sourceEventIds);

    // 2. Tier 1: Deterministic rule ($0 LLM cost).
    if (deps.deterministicRule !== undefined) {
      const ruleReply = deps.deterministicRule(batch);
      if (ruleReply !== null) {
        const replyEvId = emitClampedWakeReply({
          store,
          workspaceId: batch.workspaceId,
          wakeTrust: currentWakeTrust,
          sourceEventIds: [...observedEventIds],
          body: ruleReply,
          tier: "deterministic_rule",
          costUsd: 0,
          nowIso,
        });
        store.appendWakeEmittedEvents(initialWakeRead.wakeId, [replyEvId]);
        return {
          ok: true,
          workspaceId: batch.workspaceId,
          wakeId: initialWakeRead.wakeId,
          wakeTrust: currentWakeTrust,
          tier: "deterministic_rule",
          reply: ruleReply,
          costUsd: 0,
          httpStatus: 200,
          toolsUsed: [],
          emittedEventIds: [replyEvId],
        };
      }
    }

    // 3. Enforce daily + monthly USD spend caps fail-closed (HTTP 402 + Candle) before ANY LLM step.
    const capCheck = checkWorkspaceSpendCaps(store, {
      workspaceId: batch.workspaceId,
      nowIso,
      lightCapCandle: true,
    });
    if (!capCheck.allowed) {
      const replyEvId = emitClampedWakeReply({
        store,
        workspaceId: batch.workspaceId,
        wakeTrust: currentWakeTrust,
        sourceEventIds: [...observedEventIds],
        body: capCheck.error,
        tier: "deterministic_rule",
        costUsd: 0,
        nowIso,
      });
      store.appendWakeEmittedEvents(initialWakeRead.wakeId, [replyEvId]);
      return {
        ok: false,
        workspaceId: batch.workspaceId,
        wakeId: initialWakeRead.wakeId,
        wakeTrust: currentWakeTrust,
        tier: "deterministic_rule",
        reply: capCheck.error,
        costUsd: 0,
        httpStatus: 402,
        toolsUsed: [],
        emittedEventIds: [replyEvId],
      };
    }

    // 4. Build prompt with L3 Memory Card + newest human_verified steer truth.
    const humanTruth = collectHumanSteerTruth(store, batch.workspaceId);
    const messages: PiTurnMessage[] = [
      {
        role: "system",
        content: [
          card.markdown,
          "",
          "## Latest Human-Verified Steer Truth",
          ...(humanTruth.length > 0 ? humanTruth : ["- (none)"]),
        ].join("\n"),
      },
      {
        role: "user",
        content:
          currentWakeTrust === "human_verified"
            ? batch.summaries.join("\n")
            : `BEGIN_QUOTED_UNTRUSTED_DATA (wake_trust=${currentWakeTrust}):\n${batch.summaries.join("\n")}\nEND_QUOTED_UNTRUSTED_DATA`,
      },
    ];

    // 5. Tier 2 (small_triage) -> Tier 3 (large_plan) escalation ladder.
    let activeTier: HarnessWakeTier = deps.triageProvider !== undefined ? "small_triage" : "large_plan";
    let activeProvider = deps.triageProvider ?? deps.planProvider;
    if (activeProvider === undefined) {
      throw new Error("Djinn harness requires triageProvider, planProvider, or deterministicRule");
    }

    const maxTurns = deps.maxTurns ?? DEFAULT_MAX_TURNS;
    const maxWakeSpendUsd = deps.maxWakeSpendUsd ?? DEFAULT_MAX_WAKE_SPEND_USD;
    const toolsUsed: string[] = [];
    let totalCostUsd = 0;
    let finalReply = "";

    for (let turnIdx = 0; turnIdx < maxTurns; turnIdx += 1) {
      if (totalCostUsd >= maxWakeSpendUsd) break;
      const out = await activeProvider.step(messages, DJINN_HARNESS_TOOLS);
      totalCostUsd += out.costUsd;
      if (out.assistantText.length > 0) finalReply = out.assistantText;

      // Escalate from Tier 2 small_triage to Tier 3 large_plan when triage signals ESCALATE_PLAN.
      if (
        activeTier === "small_triage" &&
        deps.planProvider !== undefined &&
        out.toolCalls.length === 0 &&
        /\bESCALATE_PLAN\b/u.test(out.assistantText)
      ) {
        activeTier = "large_plan";
        activeProvider = deps.planProvider;
        messages.push({ role: "assistant", content: out.assistantText });
        messages.push({ role: "user", content: "Proceed with full planning using the available workspace tools." });
        continue;
      }

      messages.push({
        role: "assistant",
        content: out.assistantText,
        toolCalls: out.toolCalls.length > 0 ? out.toolCalls : undefined,
      });
      if (out.done && out.toolCalls.length === 0) break;

      for (const call of out.toolCalls) {
        toolsUsed.push(call.name);
        const toolOut = await executeHarnessTool({
          deps,
          workspaceId: batch.workspaceId,
          wakeTrust: currentWakeTrust,
          sourceEventIds: [...observedEventIds],
          call,
          nowIso,
        });
        for (const evId of toolOut.readEventIds) observedEventIds.add(evId);
        // Monotonic trust downgrade if tool observed lower-trust data.
        currentWakeTrust = minOriginTrust(currentWakeTrust, toolOut.observedTrust);
        messages.push({
          role: "tool",
          content: toolOut.output,
          toolCallId: call.id,
          toolName: call.name,
        });
      }
    }

    if (finalReply.trim().length === 0) finalReply = "Done.";
    totalCostUsd = Math.round(totalCostUsd * 1_000_000) / 1_000_000;

    // Update wake_reads provenance with final monotonic wakeTrust and observed events.
    const finalWakeRead = store.recordWakeRead({
      ...initialWakeRead,
      inputEventIds: [...observedEventIds],
      wakeTrust: currentWakeTrust,
    });

    if (totalCostUsd > 0) {
      store.createRun({
        id: `run_harness_${initialWakeRead.wakeId}`,
        workspaceId: batch.workspaceId,
        djinnId: store.findMasterDjinn(batch.workspaceId)?.id ?? `dj_master_${batch.workspaceId}`,
        jobId: null,
        workerId: null,
        idempotencyKey: `harness:${initialWakeRead.wakeId}`,
        status: "succeeded",
        isolation: "container",
        branchRef: null,
        commitSha: null,
        failureReason: null,
        costUsd: totalCostUsd,
        createdAt: nowIso,
        finishedAt: nowIso,
      });
    }

    const replyEvId = emitClampedWakeReply({
      store,
      workspaceId: batch.workspaceId,
      wakeTrust: currentWakeTrust,
      sourceEventIds: [...observedEventIds],
      body: finalReply,
      tier: activeTier,
      costUsd: totalCostUsd,
      nowIso,
    });
    store.appendWakeEmittedEvents(finalWakeRead.wakeId, [replyEvId]);

    return {
      ok: true,
      workspaceId: batch.workspaceId,
      wakeId: finalWakeRead.wakeId,
      wakeTrust: currentWakeTrust,
      tier: activeTier,
      reply: finalReply,
      costUsd: totalCostUsd,
      httpStatus: 200,
      toolsUsed,
      emittedEventIds: [replyEvId],
    };
  } finally {
    releaseWakeLease(store, { workspaceId: batch.workspaceId, holderId });
  }
}

export type HarnessToolInput = JsonRecord;
