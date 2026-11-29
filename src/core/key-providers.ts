/**
 * The providers darius stores an API key for (docs/keys.md), and the one free,
 * read-only request that tells whether a provider accepts a key.
 *
 * A check never spends money: it lists models (Anthropic, OpenAI, Google) or
 * reads the key's own record (OpenRouter). The key goes in a request header,
 * never in the URL, so no error text of the runtime can carry it. `detail` is
 * a short plain sentence for a person and for the synced ledger: it holds the
 * HTTP status and at most one error type word of the provider, never the
 * response body, a header or the key. `checkWith` scrubs the key from it once
 * more, in case a provider ever echoed it in that word.
 *
 * `fetchImpl` is injected, so no test touches the network.
 */

import type { JsonValue } from "./model.ts";

export type ProviderId = "anthropic" | "openai" | "openrouter" | "google";

/** What one check found. `unreachable` never blocks a key. */
export type KeyState = "accepted" | "rejected" | "no-credit" | "unreachable";

/** What the provider said about the money behind the key. Most providers do not say. */
export type KeyCredit = "unknown" | "ok" | "none";

export interface KeyCheck {
  state: KeyState;
  credit: KeyCredit;
  detail: string;
}

/** The part of a fetch answer a check reads. The global `Response` has it. */
export interface CheckResponse {
  status: number;
  text(): Promise<string>;
}

/** The part of a fetch request a check makes. */
export interface CheckRequest {
  method: "GET";
  headers: Record<string, string>;
  signal: AbortSignal;
  /** Always "error": the key header never follows a redirect to another host. A redirect is unreachable. */
  redirect: "error";
}

/** `fetch`, or a fake of it in tests. */
export type FetchImpl = (url: string, init: CheckRequest) => Promise<CheckResponse>;

export interface KeyProvider {
  id: ProviderId;
  /** The name shown to people. */
  label: string;
  /** The variable a harness reads the key from, and the line `--from-file` takes from an env file. */
  envVar: string;
  check(secret: string, fetchImpl: FetchImpl, signal: AbortSignal): Promise<KeyCheck>;
}

/** How long a check waits for the provider. */
export const CHECK_TIMEOUT_MS = 5000;

const ERROR_WORD = /^[A-Za-z][A-Za-z_]{1,39}$/u;

type JsonObject = { readonly [key: string]: JsonValue };

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNumber(value: JsonValue | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseJson(text: string): JsonValue | undefined {
  try {
    const parsed: JsonValue = JSON.parse(text);
    return parsed;
  } catch {
    return undefined;
  }
}

/**
 * The provider's error type word (`authentication_error`, `INVALID_ARGUMENT`), when the
 * body has one that is a plain word and not part of the key. Never anything else of the body.
 */
function errorWord(body: string, secret: string): string | undefined {
  const parsed = parseJson(body);
  if (!isObject(parsed)) return undefined;
  const error = parsed.error;
  if (!isObject(error)) return undefined;
  const word = [error.type, error.status, error.code].find((value): value is string => typeof value === "string" && ERROR_WORD.test(value));
  if (word === undefined) return undefined;
  if (secret.includes(word) || word.includes(secret)) return undefined;
  return word;
}

async function readBody(response: CheckResponse): Promise<string> {
  try {
    return await response.text();
  } catch {
    return "";
  }
}

function withWord(sentence: string, word: string | undefined): string {
  return word === undefined ? `${sentence}.` : `${sentence} (${word}).`;
}

/** The mapping every provider shares: 401 and 403 reject, 402 is no credit, 429 is accepted, 5xx is unreachable. */
async function commonMapping(response: CheckResponse, secret: string, label: string): Promise<KeyCheck | undefined> {
  const { status } = response;
  const code = String(status);
  if (status === 401 || status === 403) {
    return { state: "rejected", credit: "unknown", detail: withWord(`${label} rejected the key with HTTP ${code}`, errorWord(await readBody(response), secret)) };
  }
  if (status === 402) {
    return { state: "no-credit", credit: "none", detail: withWord(`${label} answered HTTP 402: no credit left`, errorWord(await readBody(response), secret)) };
  }
  if (status === 429) return { state: "accepted", credit: "unknown", detail: "rate limited" };
  // A redirect must not happen (redirect "error"); a fetch that hands one back cannot judge the key.
  if (status >= 300 && status < 400) return { state: "unreachable", credit: "unknown", detail: `${label} answered with a redirect, HTTP ${code}; darius does not follow it with the key.` };
  if (status >= 500) return { state: "unreachable", credit: "unknown", detail: `${label} answered HTTP ${code}, a server error.` };
  return undefined;
}

/** An answer no rule maps. It cannot judge the key, so it must not block it. */
function unexpected(status: number, label: string): KeyCheck {
  return { state: "unreachable", credit: "unknown", detail: `${label} gave an unexpected answer, HTTP ${String(status)}.` };
}

/** A provider whose check lists models: 200 is accepted, and the credit stays unknown. */
function listingProvider(spec: { id: ProviderId; label: string; envVar: string; url: string; headers: (secret: string) => Record<string, string>; rejects?: readonly number[] }): KeyProvider {
  const { id, label, envVar, url, headers } = spec;
  const extraRejects = spec.rejects ?? [];
  return {
    id,
    label,
    envVar,
    async check(secret, fetchImpl, signal) {
      const response = await fetchImpl(url, { method: "GET", headers: headers(secret), signal, redirect: "error" });
      if (response.status === 200) return { state: "accepted", credit: "unknown", detail: `${label} accepted the key; this check cannot see the credit.` };
      if (extraRejects.includes(response.status)) {
        return { state: "rejected", credit: "unknown", detail: withWord(`${label} rejected the key with HTTP ${String(response.status)}`, errorWord(await readBody(response), secret)) };
      }
      return (await commonMapping(response, secret, label)) ?? unexpected(response.status, label);
    },
  };
}

/**
 * OpenRouter's `GET /api/v1/key` (checked 2026-11-28 against
 * openrouter.ai/docs/api-reference/limits): `{ data: { limit, limit_remaining, usage, ... } }`,
 * where `limit` and `limit_remaining` are null for a key without a credit limit.
 */
function openRouterCredit(body: string): Pick<KeyCheck, "state" | "credit" | "detail"> {
  const parsed = parseJson(body);
  const data = isObject(parsed) ? parsed.data : undefined;
  const limit = isObject(data) ? data.limit : undefined;
  const remaining = isObject(data) ? data.limit_remaining : undefined;
  if (isNumber(limit) && isNumber(remaining)) {
    if (remaining <= 0) return { state: "no-credit", credit: "none", detail: "OpenRouter accepted the key, but its credit limit is used up." };
    return { state: "accepted", credit: "ok", detail: "OpenRouter accepted the key, and its credit limit has room." };
  }
  return { state: "accepted", credit: "unknown", detail: "OpenRouter accepted the key; it has no credit limit of its own." };
}

const openrouter: KeyProvider = {
  id: "openrouter",
  label: "OpenRouter",
  envVar: "OPENROUTER_API_KEY",
  async check(secret, fetchImpl, signal) {
    const response = await fetchImpl("https://openrouter.ai/api/v1/key", { method: "GET", headers: { authorization: `Bearer ${secret}` }, signal, redirect: "error" });
    if (response.status === 200) return openRouterCredit(await readBody(response));
    return (await commonMapping(response, secret, "OpenRouter")) ?? unexpected(response.status, "OpenRouter");
  },
};

export const PROVIDERS: readonly KeyProvider[] = [
  listingProvider({
    id: "anthropic",
    label: "Anthropic",
    envVar: "ANTHROPIC_API_KEY",
    url: "https://api.anthropic.com/v1/models?limit=1",
    headers: (secret) => ({ "x-api-key": secret, "anthropic-version": "2023-06-01" }),
  }),
  listingProvider({
    id: "openai",
    label: "OpenAI",
    envVar: "OPENAI_API_KEY",
    url: "https://api.openai.com/v1/models",
    headers: (secret) => ({ authorization: `Bearer ${secret}` }),
  }),
  openrouter,
  // Google answers 400 API_KEY_INVALID for a key it does not know (checked 2026-11-28:
  // the key goes in x-goog-api-key, aistudio.google.com/docs/api-key).
  listingProvider({
    id: "google",
    label: "Google Gemini",
    envVar: "GEMINI_API_KEY",
    url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1",
    headers: (secret) => ({ "x-goog-api-key": secret }),
    rejects: [400],
  }),
];

export const PROVIDER_IDS: readonly ProviderId[] = PROVIDERS.map((entry) => entry.id);

export function isProviderId(value: string): value is ProviderId {
  return PROVIDER_IDS.some((id) => id === value);
}

export function provider(id: ProviderId): KeyProvider {
  const found = PROVIDERS.find((entry) => entry.id === id);
  if (found === undefined) throw new Error(`no provider ${id}`);
  return found;
}

/** The error name only (`TimeoutError`, `TypeError`): a runtime's message can quote the request. */
function failureName(name: string): string {
  return /^[A-Za-z]{1,40}$/u.test(name) ? name : "an error";
}

/**
 * Runs one provider check with a 5 second timeout. A network error or a timeout is
 * `unreachable`. The detail never holds the key.
 */
export async function checkWith(id: ProviderId, secret: string, fetchImpl: FetchImpl, timeoutMs: number = CHECK_TIMEOUT_MS): Promise<KeyCheck> {
  const entry = provider(id);
  let result: KeyCheck;
  try {
    result = await entry.check(secret, fetchImpl, AbortSignal.timeout(timeoutMs));
  } catch (cause) {
    const name = cause instanceof Error ? cause.name : "";
    const isTimeout = name === "TimeoutError" || name === "AbortError";
    result = isTimeout
      ? { state: "unreachable", credit: "unknown", detail: `${entry.label} did not answer within ${String(timeoutMs / 1000)} seconds.` }
      : { state: "unreachable", credit: "unknown", detail: `The request to ${entry.label} failed before an answer (${failureName(name)}).` };
  }
  return { ...result, detail: secret === "" ? result.detail : result.detail.replaceAll(secret, "[secret]") };
}
