/**
 * Zero-dependency multi-provider HTTP adapters implementing `PiModelProvider`
 * for Anthropic, Google Gemini, OpenAI, and OpenRouter.
 *
 * Uses built-in `fetch` with explicit API keys injected strictly outside the sandbox.
 */

import type { JsonValue } from "../../core/model.ts";
import { isFiniteNumber, isJsonRecord, isString } from "../contracts/json.ts";
import type { ModelProvider } from "../control-plane/model-routing.ts";
import type { PiModelProvider, PiToolCall, PiTurnMessage, PiTurnOutput } from "./pi-runtime.ts";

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
    async step(messages: readonly PiTurnMessage[]): Promise<PiTurnOutput> {
      const systemParts = messages.filter((m) => m.role === "system").map((m) => ({ text: m.content }));
      const contents = messages
        .filter((m) => m.role !== "system")
        .map((m) => ({
          role: m.role === "assistant" ? "model" : "user",
          parts: [{ text: m.content }],
        }));

      const payload =
        systemParts.length > 0
          ? { contents, systemInstruction: { parts: systemParts } }
          : { contents };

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
          toolCalls.push({
            id: `gem_call_${String(i)}`,
            name: part.functionCall.name,
            input: toRecordOrEmpty(part.functionCall.args),
          });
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
    async step(messages: readonly PiTurnMessage[]): Promise<PiTurnOutput> {
      const systemText = messages
        .filter((m) => m.role === "system")
        .map((m) => m.content)
        .join("\n\n");
      const conv = messages
        .filter((m) => m.role !== "system")
        .map((m) => ({
          role: m.role === "assistant" ? "assistant" : "user",
          content: m.content,
        }));

      const payload =
        systemText.length > 0
          ? { model: opts.model, max_tokens: 4096, messages: conv, system: systemText }
          : { model: opts.model, max_tokens: 4096, messages: conv };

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
    async step(messages: readonly PiTurnMessage[]): Promise<PiTurnOutput> {
      const payload = {
        model: opts.model,
        messages: messages.map((m) => ({
          role: m.role === "tool" ? "user" : m.role,
          content: m.content,
        })),
      };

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
