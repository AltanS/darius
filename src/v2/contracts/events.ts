/**
 * Core v2 domain unions, immutable event envelope, and trust-zone guards.
 * Pure contract module with zero runtime dependencies.
 */

import type { JsonRecord, ParseResult } from "./json.ts";
import { err, isJsonRecord, isNonEmptyString, isString, ok, parseJsonRecord, readStringArray } from "./json.ts";

export type TrustZone = "trusted" | "untrusted";
export type DjinnRole = "master" | "task";
export type DjinnStatus = "idle" | "running" | "waiting_human" | "blocked" | "completed" | "failed" | "cancelled";
export type CandleState = "lit" | "answered" | "accepted" | "out";
export type CandleSeverity = "critical" | "high" | "medium" | "low" | "info";
export type TokenScope = "read" | "order" | "approve";
export type IsolationDriver = "container" | "microvm";

export type EventKind =
  | "djinn.turn"
  | "djinn.tool_call"
  | "djinn.message"
  | "djinn.reply"
  | "djinn.completed"
  | "vigil.checked"
  | "finding.recorded"
  | "candle.lit"
  | "candle.answered"
  | "candle.accepted"
  | "candle.out"
  | "approval.requested"
  | "approval.resolved"
  | "operator.ruling"
  | "workspace.contract_event";

const TRUST_ZONES: ReadonlySet<string> = new Set<TrustZone>(["trusted", "untrusted"]);
const EVENT_KINDS: ReadonlySet<string> = new Set<EventKind>([
  "djinn.turn",
  "djinn.tool_call",
  "djinn.message",
  "djinn.reply",
  "djinn.completed",
  "vigil.checked",
  "finding.recorded",
  "candle.lit",
  "candle.answered",
  "candle.accepted",
  "candle.out",
  "approval.requested",
  "approval.resolved",
  "operator.ruling",
  "workspace.contract_event",
]);

export interface ImmutableEvent {
  readonly event_id: string;
  readonly workspace_id: string;
  readonly djinn_id: string | null;
  readonly run_id: string | null;
  readonly kind: EventKind;
  readonly zone: TrustZone;
  readonly source_event_ids: readonly string[];
  readonly payload: JsonRecord;
  readonly created_at: string;
}

export function isTrustZone(value: string): value is TrustZone {
  return TRUST_ZONES.has(value);
}

export function isEventKind(value: string): value is EventKind {
  return EVENT_KINDS.has(value);
}

/** Only verified human operator sessions may write `trusted` events. */
export function canWriteTrustZone(zone: TrustZone, isHumanOperator: boolean): boolean {
  if (zone === "untrusted") return true;
  return isHumanOperator;
}

/** Parse and validate an immutable event envelope from a JSON string. */
export function parseImmutableEventJson(raw: string): ParseResult<ImmutableEvent> {
  const rec = parseJsonRecord(raw);
  if (!rec.ok) return rec;
  return parseImmutableEventRecord(rec.value);
}

/** Parse and validate an immutable event envelope from a JSON record. */
export function parseImmutableEventRecord(record: JsonRecord): ParseResult<ImmutableEvent> {
  if (!isNonEmptyString(record.event_id)) return err("event_id must be a non-empty string");
  if (!isNonEmptyString(record.workspace_id)) return err("workspace_id must be a non-empty string");

  const djinnRaw = record.djinn_id;
  if (djinnRaw !== undefined && djinnRaw !== null && !isNonEmptyString(djinnRaw)) {
    return err("djinn_id must be a non-empty string or null");
  }
  const runRaw = record.run_id;
  if (runRaw !== undefined && runRaw !== null && !isNonEmptyString(runRaw)) {
    return err("run_id must be a non-empty string or null");
  }

  if (!isString(record.kind) || !isEventKind(record.kind)) return err("kind is not a valid EventKind");
  if (!isString(record.zone) || !isTrustZone(record.zone)) return err("zone must be 'trusted' or 'untrusted'");

  const sources = readStringArray(record.source_event_ids);
  if (sources === null) return err("source_event_ids must be an array of strings");

  if (!isJsonRecord(record.payload)) return err("payload must be a JSON object");
  if (!isNonEmptyString(record.created_at) || Number.isNaN(Date.parse(record.created_at))) {
    return err("created_at must be an ISO timestamp string");
  }

  return ok({
    event_id: record.event_id,
    workspace_id: record.workspace_id,
    djinn_id: djinnRaw ?? null,
    run_id: runRaw ?? null,
    kind: record.kind,
    zone: record.zone,
    source_event_ids: sources,
    payload: record.payload,
    created_at: record.created_at,
  });
}
