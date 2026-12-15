/**
 * Zero-dependency multi-provider HTTP adapters implementing `PiModelProvider`
 * for Anthropic, Google Gemini, OpenAI, and OpenRouter.
 *
 * Uses built-in `fetch` with explicit API keys injected strictly outside the sandbox.
 */

import type { JsonValue } from "../../core/model.ts";
import { isFiniteNumber, isJsonRecord, isString } from "../contracts/json.ts";
import type { ModelProvider } from "../control-plane/model-routing.ts";
import type {
  PiModelProvider,
  PiToolCall,
  PiToolDefinition,
  PiTurnMessage,
  PiTurnOutput,
} from "./pi-runtime.ts";

export interface ProviderAdapterOptions {
  readonly provider: ModelProvider;
  readonly model: string;
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly fetchFn?: typeof fetch;
}

const GEMINI_DEFAULT_BASE = "https://generativelanguage.googleapis.com/v1beta";
const ANTHROPIC_DEFAULT_BASE = "https://api.anthropic.com/v1";
const OPENAI_DEFAULT_BASE = "https://api.openai.com/v1";
const OPENROUTER_DEFAULT_BASE = "https://openrouter.ai/api/v1";

function toRecordOrEmpty(raw: JsonValue | undefined): Record<string, JsonValue> {
  return isJsonRecord(raw) ? { ...raw } : {};
}

interface GeminiPayload {
  contents: { role: "user" | "model"; parts: Record<string, JsonValue>[] }[];
  systemInstruction?: { parts: { text: string }[] };
  tools?: readonly { functionDeclarations: readonly { name: string; description: string; parameters: Record<string, JsonValue> }[] }[];
}

interface AnthropicPayload {
  model: string;
  max_tokens: number;
  messages: { role: "user" | "assistant"; content: Record<string, JsonValue>[] }[];
  system?: string;
  tools?: readonly { name: string; description: string; input_schema: Record<string, JsonValue> }[];
}

type OpenAiMessage =
  | {
      role: "assistant";
      content: string | null;
      tool_calls: { id: string; type: "function"; function: { name: string; arguments: string } }[];
    }
  | { role: "tool"; tool_call_id: string; content: string }
  | { role: string; content: string };

interface OpenAiPayload {
  model: string;
  messages: readonly OpenAiMessage[];
  tools?: readonly { type: "function"; function: { name: string; description: string; parameters: Record<string, JsonValue> } }[];
}

/** Build a Google Gemini `generateContent` PiModelProvider adapter. */
export function createGeminiProvider(opts: {
  readonly model: string;
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly fetchFn?: typeof fetch;
}): PiModelProvider {
  const base = (opts.baseUrl ?? GEMINI_DEFAULT_BASE).replace(/\/+$/u, "");
  const doFetch = opts.fetchFn ?? fetch;

  return {
    providerName: "gemini",
    model: opts.model,
    async step(messages: readonly PiTurnMessage[], tools?: readonly PiToolDefinition[]): Promise<PiTurnOutput> {
      const systemParts = messages.filter((m) => m.role === "system").map((m) => ({ text: m.content }));
      const contents: { role: "user" | "model"; parts: Record<string, JsonValue>[] }[] = [];

      for (const m of messages) {
        if (m.role === "system") continue;
        const role: "user" | "model" = m.role === "assistant" ? "model" : "user";
        const parts: Record<string, JsonValue>[] = [];

        if (m.role === "assistant" && m.toolCalls !== undefined && m.toolCalls.length > 0) {
          if (m.content.trim().length > 0) {
            parts.push({ text: m.content });
          }
          for (const call of m.toolCalls) {
            if (call.thoughtSignature !== undefined) {
              parts.push({
                functionCall: { name: call.name, args: call.input },
                thoughtSignature: call.thoughtSignature,
              });
            } else {
              parts.push({ functionCall: { name: call.name, args: call.input } });
            }
          }
        } else if (m.role === "tool" && m.toolName !== undefined && m.toolName.length > 0) {
          parts.push({
            functionResponse: {
              name: m.toolName,
              response: { result: m.content },
            },
          });
        } else {
          parts.push({ text: m.content.length > 0 ? m.content : "(empty)" });
        }

        const prev = contents[contents.length - 1];
        if (prev !== undefined && prev.role === role) {
          prev.parts.push(...parts);
        } else {
          contents.push({ role, parts });
        }
      }

      const payload: GeminiPayload = { contents };
      if (systemParts.length > 0) {
        payload.systemInstruction = { parts: systemParts };
      }
      if (tools !== undefined && tools.length > 0) {
        payload.tools = [
          {
            functionDeclarations: tools.map((t) => ({
              name: t.name,
              description: t.description,
              parameters: t.parameters,
            })),
          },
        ];
      }

      const url = `${base}/models/${encodeURIComponent(opts.model)}:generateContent`;
      const headers = new Headers();
      headers.set("content-type", "application/json");
      headers.set("x-goog-api-key", opts.apiKey);

      const res = await doFetch(url, { method: "POST", headers, body: JSON.stringify(payload) });
      const text = await res.text();
      if (!res.ok) throw new Error(`Gemini API failed (${String(res.status)}): ${text.slice(0, 300)}`);

      const parsed: JsonValue = JSON.parse(text);
      const root = isJsonRecord(parsed) ? parsed : {};
      const candidates = Array.isArray(root.candidates) ? root.candidates : [];
      const first = candidates[0];
      const content = isJsonRecord(first) && isJsonRecord(first.content) ? first.content : {};
      const parts = Array.isArray(content.parts) ? content.parts : [];

      const textChunks: string[] = [];
      const toolCalls: PiToolCall[] = [];
      for (let i = 0; i < parts.length; i += 1) {
        const part = parts[i];
        if (!isJsonRecord(part)) continue;
        if (isString(part.text)) textChunks.push(part.text);
        if (isJsonRecord(part.functionCall) && isString(part.functionCall.name)) {
          const callEntry: PiToolCall = isString(part.thoughtSignature)
            ? {
                id: `gem_call_${String(i)}`,
                name: part.functionCall.name,
                input: toRecordOrEmpty(part.functionCall.args),
                thoughtSignature: part.thoughtSignature,
              }
            : {
                id: `gem_call_${String(i)}`,
                name: part.functionCall.name,
                input: toRecordOrEmpty(part.functionCall.args),
              };
          toolCalls.push(callEntry);
        }
      }

      const usage = isJsonRecord(root.usageMetadata) ? root.usageMetadata : {};
      const inputTokens = isFiniteNumber(usage.promptTokenCount) ? usage.promptTokenCount : 0;
      const outputTokens = isFiniteNumber(usage.candidatesTokenCount) ? usage.candidatesTokenCount : 0;

      return {
        assistantText: textChunks.join("\n").trim(),
        toolCalls,
        done: toolCalls.length === 0,
        costUsd: (inputTokens * 0.00000125) + (outputTokens * 0.000005),
        inputTokens,
        outputTokens,
      };
    },
  };
}

/** Build an Anthropic `/v1/messages` PiModelProvider adapter. */
export function createAnthropicProvider(opts: {
  readonly model: string;
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly fetchFn?: typeof fetch;
}): PiModelProvider {
  const base = (opts.baseUrl ?? ANTHROPIC_DEFAULT_BASE).replace(/\/+$/u, "");
  const doFetch = opts.fetchFn ?? fetch;

  return {
    providerName: "anthropic",
    model: opts.model,
    async step(messages: readonly PiTurnMessage[], tools?: readonly PiToolDefinition[]): Promise<PiTurnOutput> {
      const systemText = messages
        .filter((m) => m.role === "system")
        .map((m) => m.content)
        .join("\n\n");
      const conv: { role: "user" | "assistant"; content: Record<string, JsonValue>[] }[] = [];

      for (const m of messages) {
        if (m.role === "system") continue;
        const role: "user" | "assistant" = m.role === "assistant" ? "assistant" : "user";
        const blocks: Record<string, JsonValue>[] = [];

        if (m.role === "assistant" && m.toolCalls !== undefined && m.toolCalls.length > 0) {
          if (m.content.trim().length > 0) {
            blocks.push({ type: "text", text: m.content });
          }
          for (const call of m.toolCalls) {
            blocks.push({ type: "tool_use", id: call.id, name: call.name, input: call.input });
          }
        } else if (m.role === "tool" && m.toolCallId !== undefined && m.toolCallId.length > 0) {
          blocks.push({ type: "tool_result", tool_use_id: m.toolCallId, content: m.content });
        } else {
          blocks.push({ type: "text", text: m.content.length > 0 ? m.content : "(empty)" });
        }

        const prev = conv[conv.length - 1];
        if (prev !== undefined && prev.role === role) {
          prev.content.push(...blocks);
        } else {
          conv.push({ role, content: blocks });
        }
      }

      const payload: AnthropicPayload = {
        model: opts.model,
        max_tokens: 4096,
        messages: conv,
      };
      if (systemText.length > 0) {
        payload.system = systemText;
      }
      if (tools !== undefined && tools.length > 0) {
        payload.tools = tools.map((t) => ({
          name: t.name,
          description: t.description,
          input_schema: t.parameters,
        }));
      }

      const headers = new Headers();
      headers.set("content-type", "application/json");
      headers.set("x-api-key", opts.apiKey);
      headers.set("anthropic-version", "2023-06-01");

      const res = await doFetch(`${base}/messages`, { method: "POST", headers, body: JSON.stringify(payload) });
      const text = await res.text();
      if (!res.ok) throw new Error(`Anthropic API failed (${String(res.status)}): ${text.slice(0, 300)}`);

      const parsed: JsonValue = JSON.parse(text);
      const root = isJsonRecord(parsed) ? parsed : {};
      const blocks = Array.isArray(root.content) ? root.content : [];

      const textChunks: string[] = [];
      const toolCalls: PiToolCall[] = [];
      for (const blk of blocks) {
        if (!isJsonRecord(blk)) continue;
        if (blk.type === "text" && isString(blk.text)) textChunks.push(blk.text);
        if (blk.type === "tool_use" && isString(blk.id) && isString(blk.name)) {
          toolCalls.push({ id: blk.id, name: blk.name, input: toRecordOrEmpty(blk.input) });
        }
      }

      const usage = isJsonRecord(root.usage) ? root.usage : {};
      const inputTokens = isFiniteNumber(usage.input_tokens) ? usage.input_tokens : 0;
      const outputTokens = isFiniteNumber(usage.output_tokens) ? usage.output_tokens : 0;

      return {
        assistantText: textChunks.join("\n").trim(),
        toolCalls,
        done: toolCalls.length === 0,
        costUsd: (inputTokens * 0.000003) + (outputTokens * 0.000015),
        inputTokens,
        outputTokens,
      };
    },
  };
}

/** Build an OpenAI-compatible (`/chat/completions`) adapter for OpenAI or OpenRouter. */
export function createOpenAiCompatibleProvider(opts: {
  readonly providerName: "openai" | "openrouter";
  readonly model: string;
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly fetchFn?: typeof fetch;
}): PiModelProvider {
  const defaultBase = opts.providerName === "openrouter" ? OPENROUTER_DEFAULT_BASE : OPENAI_DEFAULT_BASE;
  const base = (opts.baseUrl ?? defaultBase).replace(/\/+$/u, "");
  const doFetch = opts.fetchFn ?? fetch;

  return {
    providerName: opts.providerName,
    model: opts.model,
    async step(messages: readonly PiTurnMessage[], tools?: readonly PiToolDefinition[]): Promise<PiTurnOutput> {
      const formattedMessages: OpenAiMessage[] = messages.map((m): OpenAiMessage => {
        if (m.role === "assistant" && m.toolCalls !== undefined && m.toolCalls.length > 0) {
          return {
            role: "assistant",
            content: m.content.length > 0 ? m.content : null,
            tool_calls: m.toolCalls.map((call) => ({
              id: call.id,
              type: "function",
              function: {
                name: call.name,
                arguments: JSON.stringify(call.input),
              },
            })),
          };
        }
        if (m.role === "tool" && m.toolCallId !== undefined && m.toolCallId.length > 0) {
          return {
            role: "tool",
            tool_call_id: m.toolCallId,
            content: m.content,
          };
        }
        return {
          role: m.role === "tool" ? "user" : m.role,
          content: m.content,
        };
      });

      const payload: OpenAiPayload = {
        model: opts.model,
        messages: formattedMessages,
      };
      if (tools !== undefined && tools.length > 0) {
        payload.tools = tools.map((t) => ({
          type: "function",
          function: {
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          },
        }));
      }

      const headers = new Headers();
      headers.set("content-type", "application/json");
      headers.set("authorization", `Bearer ${opts.apiKey}`);

      const res = await doFetch(`${base}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`${opts.providerName} API failed (${String(res.status)}): ${text.slice(0, 300)}`);

      const parsed: JsonValue = JSON.parse(text);
      const root = isJsonRecord(parsed) ? parsed : {};
      const choices = Array.isArray(root.choices) ? root.choices : [];
      const first = choices[0];
      const msg = isJsonRecord(first) && isJsonRecord(first.message) ? first.message : {};
      const assistantText = isString(msg.content) ? msg.content.trim() : "";

      const toolCalls: PiToolCall[] = [];
      const rawCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
      for (let i = 0; i < rawCalls.length; i += 1) {
        const entry = rawCalls[i];
        if (!isJsonRecord(entry) || !isJsonRecord(entry.function) || !isString(entry.function.name)) continue;
        let input: Record<string, JsonValue> = {};
        if (isString(entry.function.arguments)) {
          try {
            const parsedArgs: JsonValue = JSON.parse(entry.function.arguments);
            input = toRecordOrEmpty(parsedArgs);
          } catch {
            input = {};
          }
        }
        toolCalls.push({
          id: isString(entry.id) ? entry.id : `call_${String(i)}`,
          name: entry.function.name,
          input,
        });
      }

      const usage = isJsonRecord(root.usage) ? root.usage : {};
      const inputTokens = isFiniteNumber(usage.prompt_tokens) ? usage.prompt_tokens : 0;
      const outputTokens = isFiniteNumber(usage.completion_tokens) ? usage.completion_tokens : 0;

      return {
        assistantText,
        toolCalls,
        done: toolCalls.length === 0,
        costUsd: (inputTokens * 0.000002) + (outputTokens * 0.000008),
        inputTokens,
        outputTokens,
      };
    },
  };
}

/** Construct the matching PiModelProvider for any resolved `(provider, model, apiKey)`. */
export function createPiModelProvider(opts: ProviderAdapterOptions): PiModelProvider {
  switch (opts.provider) {
    case "gemini":
      return createGeminiProvider(opts);
    case "anthropic":
      return createAnthropicProvider(opts);
    case "openai":
      return createOpenAiCompatibleProvider({ ...opts, providerName: "openai" });
    case "openrouter":
      return createOpenAiCompatibleProvider({ ...opts, providerName: "openrouter" });
  }
}
