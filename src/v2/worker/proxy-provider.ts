/**
 * Control Plane LLM Proxy provider for Machine Workers.
 * Workers never receive raw decrypted provider API keys; instead every model
 * step is proxied through `POST /v2/worker/llm-step` using the worker's
 * scoped Bearer token.
 */

import type { JsonValue } from "../../core/model.ts";
import { isBoolean, isFiniteNumber, isJsonRecord, isString } from "../contracts/json.ts";
import type {
  PiModelProvider,
  PiToolCall,
  PiToolDefinition,
  PiTurnMessage,
  PiTurnOutput,
} from "./pi-runtime.ts";

export interface ControlPlaneProxyProviderOptions {
  readonly httpBaseUrl: string;
  readonly authToken?: string | null;
  readonly runId: string;
  readonly workspaceId: string;
  readonly attempt?: number;
  readonly requestedModel?: string;
  readonly getExternalTaintEventIds?: () => readonly string[];
  readonly fetchFn?: typeof fetch;
}

/** Derive the HTTP(S) base URL of the Control Plane from a worker WebSocket URL. */
export function wsUrlToHttpBase(wsUrl: string): string {
  const parsed = new URL(wsUrl);
  parsed.protocol = parsed.protocol === "wss:" ? "https:" : "http:";
  parsed.pathname = "";
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString().replace(/\/+$/u, "");
}

interface ProxyToolCallPayload {
  id: string;
  name: string;
  input: Record<string, JsonValue>;
  thoughtSignature?: string;
}

interface ProxyStepMessage {
  role: string;
  content: string;
  toolCalls?: readonly ProxyToolCallPayload[];
  toolCallId?: string;
  toolName?: string;
}

interface ProxyStepPayload {
  runId: string;
  workspaceId: string;
  attempt?: number;
  messages: readonly ProxyStepMessage[];
  requestedModel?: string;
  tools?: readonly { name: string; description: string; parameters: Record<string, JsonValue> }[];
  externalTaintEventIds?: readonly string[];
}

function collectUniqueEventIds(rawIds: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of rawIds) {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/** Build a PiModelProvider that proxies every model turn through the Control Plane. */
export function createControlPlaneProxyProvider(opts: ControlPlaneProxyProviderOptions): PiModelProvider {
  const base = opts.httpBaseUrl.replace(/\/+$/u, "");
  const doFetch = opts.fetchFn ?? fetch;

  return {
    providerName: "control-plane-proxy",
    model: opts.requestedModel ?? "balanced",
    async step(messages: readonly PiTurnMessage[], tools?: readonly PiToolDefinition[]): Promise<PiTurnOutput> {
      const headers = new Headers();
      headers.set("content-type", "application/json");
      if (opts.authToken !== undefined && opts.authToken !== null && opts.authToken.trim().length > 0) {
        headers.set("authorization", `Bearer ${opts.authToken.trim()}`);
      }

      const formattedMessages: ProxyStepMessage[] = messages.map((m) => {
        const entry: ProxyStepMessage = {
          role: m.role,
          content: m.content,
        };
        if (m.toolCalls !== undefined && m.toolCalls.length > 0) {
          entry.toolCalls = m.toolCalls.map((c) => {
            const call: ProxyToolCallPayload = { id: c.id, name: c.name, input: c.input };
            if (c.thoughtSignature !== undefined) call.thoughtSignature = c.thoughtSignature;
            return call;
          });
        }
        if (m.toolCallId !== undefined) entry.toolCallId = m.toolCallId;
        if (m.toolName !== undefined) entry.toolName = m.toolName;
        return entry;
      });
      const payload: ProxyStepPayload = {
        runId: opts.runId,
        workspaceId: opts.workspaceId,
        messages: formattedMessages,
      };
      if (opts.attempt !== undefined) {
        payload.attempt = opts.attempt;
      }
      if (opts.requestedModel !== undefined) {
        payload.requestedModel = opts.requestedModel;
      }
      if (tools !== undefined && tools.length > 0) {
        payload.tools = tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        }));
      }
      if (opts.getExternalTaintEventIds !== undefined) {
        const taintIds = collectUniqueEventIds(opts.getExternalTaintEventIds());
        if (taintIds.length > 0) {
          payload.externalTaintEventIds = taintIds;
        }
      }

      const res = await doFetch(`${base}/v2/worker/llm-step`, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      });
      const text = await res.text();
      if (!res.ok) {
        throw new Error(`Control Plane LLM proxy failed (${String(res.status)}): ${text.slice(0, 300)}`);
      }

      const parsed: JsonValue = JSON.parse(text);
      const root = isJsonRecord(parsed) ? parsed : {};
      const out = isJsonRecord(root.output) ? root.output : {};
      const rawCalls = Array.isArray(out.toolCalls) ? out.toolCalls : [];
      const toolCalls: PiToolCall[] = [];
      for (const c of rawCalls) {
        if (!isJsonRecord(c) || !isString(c.id) || !isString(c.name)) continue;
        const parsedCall: PiToolCall = isString(c.thoughtSignature)
          ? {
              id: c.id,
              name: c.name,
              input: isJsonRecord(c.input) ? c.input : {},
              thoughtSignature: c.thoughtSignature,
            }
          : {
              id: c.id,
              name: c.name,
              input: isJsonRecord(c.input) ? c.input : {},
            };
        toolCalls.push(parsedCall);
      }

      return {
        assistantText: isString(out.assistantText) ? out.assistantText : "",
        toolCalls,
        done: isBoolean(out.done) ? out.done : toolCalls.length === 0,
        costUsd: isFiniteNumber(out.costUsd) ? out.costUsd : 0,
        inputTokens: isFiniteNumber(out.inputTokens) ? out.inputTokens : 0,
        outputTokens: isFiniteNumber(out.outputTokens) ? out.outputTokens : 0,
      };
    },
  };
}
