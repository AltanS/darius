/**
 * MCP Events (SEP-3415) contracts for darius v2:
 * - Outbound: agents subscribe to darius events via poll, stream, or webhook.
 * - Inbound: darius subscribes to external MCP servers as job triggers.
 * - Cross-workspace: human-approved allowlisted edges between Master Djinns.
 */

import type { JsonRecord, ParseResult } from "./json.ts";
import { err, isBoolean, isJsonRecord, isNonEmptyString, isString, ok, parseJsonRecord } from "./json.ts";

export type McpEventDeliveryMode = "poll" | "stream" | "webhook";

export type DariusOutboundEventName =
  | "candle.lit"
  | "candle.updated"
  | "vigil.flagged"
  | "djinn.completed"
  | "approval.requested"
  | "workspace.contract_event";

export interface McpEventDescriptor {
  readonly name: DariusOutboundEventName;
  readonly description: string;
  readonly deliveryModes: readonly McpEventDeliveryMode[];
}

export const DARIUS_MCP_EVENT_CATALOG: readonly McpEventDescriptor[] = [
  {
    name: "candle.lit",
    description: "A workspace problem was lit as a keyed Candle needing operator judgment.",
    deliveryModes: ["poll", "stream", "webhook"],
  },
  {
    name: "candle.updated",
    description: "A Candle changed state to answered, accepted, or out.",
    deliveryModes: ["poll", "stream", "webhook"],
  },
  {
    name: "vigil.flagged",
    description: "A deterministic vigil check failed and woke the Workspace Master Djinn.",
    deliveryModes: ["poll", "stream", "webhook"],
  },
  {
    name: "djinn.completed",
    description: "A Task Djinn finished a run and committed its branch or summary.",
    deliveryModes: ["poll", "stream", "webhook"],
  },
  {
    name: "approval.requested",
    description: "A Djinn paused on a capability requiring human approval.",
    deliveryModes: ["poll", "stream", "webhook"],
  },
  {
    name: "workspace.contract_event",
    description: "A typed contract event routed across an approved cross-workspace edge.",
    deliveryModes: ["poll", "stream"],
  },
];

export interface McpEventEnvelope {
  readonly eventId: string;
  readonly name: string;
  readonly timestamp: string;
  readonly cursor: string;
  readonly untrustedData: true;
  readonly data: JsonRecord;
  readonly truncated?: boolean;
}

export interface McpPollRequest {
  readonly name: string;
  readonly cursor: string | null;
  readonly limit: number;
}

export interface McpPollResponse {
  readonly events: readonly McpEventEnvelope[];
  readonly nextCursor: string | null;
  readonly truncated: boolean;
}

export interface McpSubscribeRequest {
  readonly name: string;
  readonly deliveryMode: McpEventDeliveryMode;
  readonly webhookUrl?: string;
  readonly ttlSeconds?: number;
  readonly workspaceId?: string;
}

export interface WorkspaceEventEdge {
  readonly id: string;
  readonly fromWorkspaceId: string;
  readonly toWorkspaceId: string;
  readonly eventName: string;
  readonly enabled: boolean;
}

/** Check whether an allowlisted, enabled edge permits routing a cross-workspace event. */
export function canRouteWorkspaceEvent(opts: {
  readonly edges: readonly WorkspaceEventEdge[];
  readonly fromWorkspaceId: string;
  readonly toWorkspaceId: string;
  readonly eventName: string;
}): boolean {
  if (opts.fromWorkspaceId === opts.toWorkspaceId) return false;
  return opts.edges.some(
    (edge) =>
      edge.enabled &&
      edge.fromWorkspaceId === opts.fromWorkspaceId &&
      edge.toWorkspaceId === opts.toWorkspaceId &&
      edge.eventName === opts.eventName,
  );
}

/** Parse and validate a SEP-3415 MCP event envelope from JSON text. */
export function parseMcpEventEnvelopeJson(raw: string): ParseResult<McpEventEnvelope> {
  const parsed = parseJsonRecord(raw);
  if (!parsed.ok) return parsed;
  const rec = parsed.value;
  if (!isNonEmptyString(rec.eventId)) return err("eventId must be non-empty");
  if (!isNonEmptyString(rec.name)) return err("name must be non-empty");
  if (!isNonEmptyString(rec.timestamp) || Number.isNaN(Date.parse(rec.timestamp))) {
    return err("timestamp must be a valid ISO timestamp");
  }
  if (!isNonEmptyString(rec.cursor)) return err("cursor must be non-empty");
  if (!isJsonRecord(rec.data)) return err("data must be a JSON object");
  if (rec.truncated !== undefined && !isBoolean(rec.truncated)) return err("truncated must be a boolean");
  if (rec.untrustedData !== undefined && rec.untrustedData !== true) {
    return err("MCP event payloads are always untrustedData: true");
  }
  if (rec.truncated === undefined) {
    return ok({
      eventId: rec.eventId,
      name: rec.name,
      timestamp: rec.timestamp,
      cursor: rec.cursor,
      untrustedData: true,
      data: rec.data,
    });
  }
  return ok({
    eventId: rec.eventId,
    name: rec.name,
    timestamp: rec.timestamp,
    cursor: rec.cursor,
    untrustedData: true,
    data: rec.data,
    truncated: rec.truncated,
  });
}

/** Validate a SEP-3415 subscribe request. */
export function validateMcpSubscribeRequest(req: McpSubscribeRequest): ParseResult<McpSubscribeRequest> {
  if (!isString(req.name) || req.name.trim().length === 0) return err("name must be non-empty");
  if (req.deliveryMode === "webhook") {
    if (req.webhookUrl === undefined || !req.webhookUrl.startsWith("https://")) {
      return err("webhook delivery requires an https:// webhookUrl");
    }
    if (req.ttlSeconds !== undefined && (req.ttlSeconds <= 0 || req.ttlSeconds > 86_400)) {
      return err("ttlSeconds must be between 1 and 86400");
    }
  }
  return ok(req);
}
