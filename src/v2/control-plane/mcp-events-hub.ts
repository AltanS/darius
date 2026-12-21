/**
 * Cursor-backed SEP-3415 MCP Events hub with bounded retention (`truncated: true`),
 * live stream subscriptions, and allowlisted cross-workspace event routing.
 */

import { randomUUID } from "node:crypto";

import type { JsonRecord } from "../contracts/json.ts";
import {
  canRouteWorkspaceEvent,
  DARIUS_MCP_EVENT_CATALOG,
  type DariusOutboundEventName,
  type McpEventDescriptor,
  type McpEventEnvelope,
  type McpPollRequest,
  type McpPollResponse,
} from "../contracts/mcp-events.ts";
import type { ControlPlaneStore } from "./store.ts";

interface RetainedEntry {
  readonly seq: number;
  readonly workspaceId: string | null;
  readonly envelope: McpEventEnvelope;
}

export type StreamListener = (envelope: McpEventEnvelope) => void;

export class McpEventsHub {
  private readonly maxRetained: number;
  private readonly retained: RetainedEntry[] = [];
  private readonly listeners = new Map<
    string,
    {
      readonly name: string | null;
      readonly workspaceId: string | null;
      readonly listener: StreamListener;
    }
  >();
  private seq = 0;

  constructor(maxRetained: number = 1_000) {
    this.maxRetained = Math.max(1, maxRetained);
  }

  listDescriptors(): readonly McpEventDescriptor[] {
    return DARIUS_MCP_EVENT_CATALOG;
  }

  publish(opts: {
    readonly name: DariusOutboundEventName;
    readonly workspaceId: string | null;
    readonly data: JsonRecord;
    readonly timestamp?: string;
  }): McpEventEnvelope {
    this.seq += 1;
    const envelope: McpEventEnvelope = {
      eventId: `mev_${String(this.seq)}_${randomUUID().slice(0, 8)}`,
      name: opts.name,
      timestamp: opts.timestamp ?? new Date().toISOString(),
      cursor: `cur_${String(this.seq)}`,
      untrustedData: true,
      data: opts.data,
    };

    this.retained.push({ seq: this.seq, workspaceId: opts.workspaceId, envelope });
    while (this.retained.length > this.maxRetained) {
      this.retained.shift();
    }

    for (const entry of this.listeners.values()) {
      if (entry.name !== null && entry.name !== envelope.name) continue;
      if (entry.workspaceId !== null && entry.workspaceId !== opts.workspaceId) continue;
      entry.listener(envelope);
    }
    return envelope;
  }

  /** Publish a cross-workspace contract event only if an approved edge allows it. */
  routeWorkspaceEvent(
    store: ControlPlaneStore,
    opts: {
      readonly fromWorkspaceId: string;
      readonly toWorkspaceId: string;
      readonly eventName: string;
      readonly data: JsonRecord;
    },
  ): McpEventEnvelope | null {
    const allowed = canRouteWorkspaceEvent({
      edges: store.listMcpEdges(),
      fromWorkspaceId: opts.fromWorkspaceId,
      toWorkspaceId: opts.toWorkspaceId,
      eventName: opts.eventName,
    });
    if (!allowed) return null;
    return this.publish({
      name: "workspace.contract_event",
      workspaceId: opts.toWorkspaceId,
      data: {
        fromWorkspaceId: opts.fromWorkspaceId,
        toWorkspaceId: opts.toWorkspaceId,
        eventName: opts.eventName,
        payload: opts.data,
      },
    });
  }

  /** Poll events after an opaque cursor (`cur_<seq>`), flagging `truncated: true` if fallen behind. */
  poll(req: McpPollRequest, scopeWorkspaceId: string | null = null): McpPollResponse {
    const requestedSeq = parseCursorSeq(req.cursor);
    const oldestSeq = this.retained[0]?.seq ?? this.seq + 1;
    const truncated = requestedSeq !== null && requestedSeq > 0 && requestedSeq < oldestSeq - 1;

    const matching = this.retained.filter((entry) => {
      if (requestedSeq !== null && entry.seq <= requestedSeq) return false;
      if (req.name !== "*" && entry.envelope.name !== req.name) return false;
      if (scopeWorkspaceId !== null && entry.workspaceId !== scopeWorkspaceId) return false;
      return true;
    });

    const limit = Math.max(1, Math.min(req.limit, 200));
    const page = matching.slice(0, limit).map((e) => e.envelope);
    const last = page[page.length - 1];
    return {
      events: page,
      nextCursor: last?.cursor ?? req.cursor,
      truncated,
    };
  }

  /** Register a live stream subscriber and return an unsubscribe callback. */
  subscribeStream(
    name: string | null,
    listener: StreamListener,
    scopeWorkspaceId: string | null = null,
  ): () => void {
    const id = randomUUID();
    this.listeners.set(id, { name, workspaceId: scopeWorkspaceId, listener });
    return () => {
      this.listeners.delete(id);
    };
  }
}

function parseCursorSeq(cursor: string | null): number | null {
  if (cursor === null || cursor.trim().length === 0) return null;
  if (!cursor.startsWith("cur_")) return null;
  const num = Number(cursor.slice("cur_".length));
  return Number.isInteger(num) && num >= 0 ? num : null;
}
