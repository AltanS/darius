/**
 * Pre-insert deterministic secret scrubber for darius v2 memory writes.
 *
 * Redacts standard provider/cloud/auth token formats, PEM private key blocks,
 * Bearer JWTs, high-entropy credential assignments, and known vault secrets
 * across exact, base64 (standard, unpadded, base64url), hex, and URL-encoded
 * representations before any row enters Postgres events, beliefs, proposals,
 * or S3 Parquet archives.
 */

import type { JsonValue } from "../../core/model.ts";
import { isJsonRecord, isString, type JsonRecord } from "../contracts/json.ts";

export interface SecretScrubOptions {
  readonly knownSecrets?: readonly string[];
}

export interface SecretScrubResult {
  readonly text: string;
  readonly redactedCount: number;
  readonly matchedKinds: readonly string[];
}

interface SecretPatternRule {
  readonly kind: string;
  readonly pattern: RegExp;
  readonly replacement: string;
}

const MIN_KNOWN_SECRET_LENGTH = 6;
const MIN_ASSIGNMENT_VALUE_LENGTH = 8;
const MIN_ASSIGNMENT_ENTROPY = 2.4;

const SENSITIVE_OBJECT_KEYS: ReadonlySet<string> = new Set([
  "password",
  "passwd",
  "pwd",
  "secret",
  "secret_key",
  "secretkey",
  "api_key",
  "apikey",
  "private_key",
  "privatekey",
  "access_token",
  "accesstoken",
  "refresh_token",
  "refreshtoken",
  "client_secret",
  "clientsecret",
  "auth_token",
  "authtoken",
  "bearer_token",
  "bearertoken",
]);

const STANDARD_SECRET_RULES: readonly SecretPatternRule[] = [
  {
    kind: "pem_private_key",
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gu,
    replacement: "[REDACTED:pem_private_key]",
  },
  {
    kind: "pem_private_key_partial",
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*/gu,
    replacement: "[REDACTED:pem_private_key]",
  },
  {
    kind: "anthropic_key",
    pattern: /\bsk-ant-[A-Za-z0-9_-]{12,}\b/gu,
    replacement: "[REDACTED:anthropic_key]",
  },
  {
    kind: "openrouter_key",
    pattern: /\bsk-or-(?:v1-)?[A-Za-z0-9_-]{12,}\b/gu,
    replacement: "[REDACTED:openrouter_key]",
  },
  {
    kind: "stripe_key",
    pattern: /\b(?:sk|rk)_live_[A-Za-z0-9]{12,}\b/gu,
    replacement: "[REDACTED:stripe_key]",
  },
  {
    kind: "openai_key",
    pattern: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}\b/gu,
    replacement: "[REDACTED:openai_key]",
  },
  {
    kind: "aws_access_key",
    pattern: /\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b/gu,
    replacement: "[REDACTED:aws_access_key]",
  },
  {
    kind: "github_token",
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/gu,
    replacement: "[REDACTED:github_token]",
  },
  {
    kind: "github_pat",
    pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/gu,
    replacement: "[REDACTED:github_token]",
  },
  {
    kind: "bearer_jwt",
    pattern: /\bBearer\s+eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/giu,
    replacement: "Bearer [REDACTED:jwt]",
  },
  {
    kind: "jwt",
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/gu,
    replacement: "[REDACTED:jwt]",
  },
];

const ASSIGNMENT_RE =
  /(\b(?:password|passwd|pwd|token|secret|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?token)\b\s*[:=]\s*)(["']?)([^\s"',;}{]{8,})(\2)/giu;

function escapeRegexLiteral(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function shannonEntropy(value: string): number {
  if (value.length === 0) return 0;
  const counts = new Map<string, number>();
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i] ?? "";
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function rfc3986Encode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/gu,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function fullPercentEncode(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) {
    out += `%${byte.toString(16).padStart(2, "0")}`;
  }
  return out;
}

interface EncodedVariant {
  readonly needle: string;
  readonly caseInsensitive: boolean;
  readonly kind: string;
}

function buildKnownSecretVariants(secrets: readonly string[]): readonly EncodedVariant[] {
  const seen = new Set<string>();
  const variants: EncodedVariant[] = [];

  const push = (needle: string, caseInsensitive: boolean, kind: string): void => {
    if (needle.length < MIN_KNOWN_SECRET_LENGTH) return;
    const dedupeKey = `${caseInsensitive ? "i" : "s"}:${caseInsensitive ? needle.toLowerCase() : needle}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    variants.push({ needle, caseInsensitive, kind });
  };

  for (const raw of secrets) {
    if (raw.length < MIN_KNOWN_SECRET_LENGTH) continue;
    const buf = Buffer.from(raw, "utf8");
    const stdB64 = buf.toString("base64");
    const unpaddedB64 = stdB64.replace(/=+$/u, "");
    const urlB64 = buf.toString("base64url");
    const hex = buf.toString("hex");
    const urlEncoded = encodeURIComponent(raw);
    const rfcEncoded = rfc3986Encode(raw);
    const fullPct = fullPercentEncode(buf);

    push(raw, false, "vault_secret");
    push(stdB64, false, "vault_secret_base64");
    push(unpaddedB64, false, "vault_secret_base64");
    push(urlB64, false, "vault_secret_base64url");
    push(hex, true, "vault_secret_hex");
    push(urlEncoded, true, "vault_secret_url");
    push(rfcEncoded, true, "vault_secret_url");
    push(fullPct, true, "vault_secret_url");
  }

  return variants.toSorted((a, b) => b.needle.length - a.needle.length);
}

/** Deterministically redact secrets and encoded known vault secrets from text. */
export function scrubSecretsInText(text: string, opts: SecretScrubOptions = {}): SecretScrubResult {
  if (text.length === 0) {
    return { text, redactedCount: 0, matchedKinds: [] };
  }

  let current = text;
  let redactedCount = 0;
  const matchedKinds = new Set<string>();

  // 1. Scrub known vault secrets first (exact, base64, base64url, hex, URL-encoded).
  if (opts.knownSecrets !== undefined && opts.knownSecrets.length > 0) {
    const variants = buildKnownSecretVariants(opts.knownSecrets);
    for (const variant of variants) {
      const flags = variant.caseInsensitive ? "giu" : "gu";
      const re = new RegExp(escapeRegexLiteral(variant.needle), flags);
      let hits = 0;
      current = current.replace(re, () => {
        hits += 1;
        return "[REDACTED:vault_secret]";
      });
      if (hits > 0) {
        redactedCount += hits;
        matchedKinds.add(variant.kind);
      }
    }
  }

  // 2. Scrub standard provider/cloud/auth token formats and PEM blocks.
  for (const rule of STANDARD_SECRET_RULES) {
    const re = new RegExp(rule.pattern.source, rule.pattern.flags);
    let hits = 0;
    current = current.replace(re, () => {
      hits += 1;
      return rule.replacement;
    });
    if (hits > 0) {
      redactedCount += hits;
      matchedKinds.add(rule.kind);
    }
  }

  // 3. Scrub high-entropy credential assignments (`password=`, `token=`, `secret=`, `api_key=`, etc.).
  const assignRe = new RegExp(ASSIGNMENT_RE.source, ASSIGNMENT_RE.flags);
  current = current.replace(assignRe, (fullMatch, prefix: string, quote: string, val: string, closeQuote: string) => {
    if (val.startsWith("[REDACTED")) return fullMatch;
    if (val.length < MIN_ASSIGNMENT_VALUE_LENGTH) return fullMatch;
    if (shannonEntropy(val) < MIN_ASSIGNMENT_ENTROPY) return fullMatch;
    redactedCount += 1;
    matchedKinds.add("high_entropy_assignment");
    return `${prefix}${quote}[REDACTED:secret]${closeQuote}`;
  });

  return {
    text: current,
    redactedCount,
    matchedKinds: [...matchedKinds],
  };
}

function isSensitiveObjectKey(key: string): boolean {
  return SENSITIVE_OBJECT_KEYS.has(key.trim().toLowerCase());
}

/** Recursively scrub all string values (and sensitive secret fields) inside a JsonValue. */
export function scrubJsonValue(value: JsonValue, opts: SecretScrubOptions = {}): JsonValue {
  if (isString(value)) {
    return scrubSecretsInText(value, opts).text;
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubJsonValue(item, opts));
  }
  if (isJsonRecord(value)) {
    return scrubJsonRecord(value, opts);
  }
  return value;
}

/** Recursively scrub all secrets inside a JSON object record without mutating the input. */
export function scrubJsonRecord(record: JsonRecord, opts: SecretScrubOptions = {}): JsonRecord {
  const out: { [key: string]: JsonValue } = {};
  for (const [key, value] of Object.entries(record)) {
    if (isSensitiveObjectKey(key) && isString(value) && value.length > 0 && !value.startsWith("[REDACTED")) {
      out[key] = "[REDACTED:secret_field]";
      continue;
    }
    out[key] = scrubJsonValue(value, opts);
  }
  return out;
}
