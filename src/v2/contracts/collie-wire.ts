/**
 * Collie v2 Wire v2 adapter contract for darius v2.
 * Covers Djinn registration, workspace avatars, streaming items,
 * Candle and hold FormAsk cards, and inbound operator steering messages.
 */

import type { CandleSeverity, DjinnRole, DjinnStatus } from "./events.ts";
import type { ParseResult } from "./json.ts";
import { err, isNonEmptyString, isString, ok, parseJsonRecord } from "./json.ts";

export const WIRE_PROTOCOL_VERSION = 2;
export const MAX_AVATAR_BYTES = 65_536;
export const MAX_BADGE_BYTES = 24;

export const ALLOWED_ICON_NAMES: ReadonlySet<string> = new Set([
  "djinn",
  "lamp",
  "candle",
  "shield",
  "terminal",
  "database",
  "globe",
  "wrench",
  "spark",
  "clock",
]);

export type DjinnAvatar =
  | { readonly kind: "emoji"; readonly value: string }
  | { readonly kind: "icon"; readonly name: string }
  | {
      readonly kind: "image";
      readonly mime: "image/png" | "image/webp";
      readonly sha256: string;
      readonly sizeBytes: number;
    };

export type DjinnAccent = "violet" | "blue" | "green" | "amber" | "rose" | "muted" | `#${string}`;

export interface DjinnRegisterParams {
  readonly requestId: string;
  readonly canonicalId: string;
  readonly workspaceSlug: string;
  readonly role: DjinnRole;
  readonly title: string;
  readonly status: DjinnStatus;
  readonly avatar?: DjinnAvatar;
  readonly accent?: DjinnAccent;
  readonly badge?: string;
}

export interface FormAskOption {
  readonly id: string;
  readonly label: string;
}

export interface FormAskPayload {
  readonly askId: string;
  readonly kind: "candle" | "approval";
  readonly title: string;
  readonly body: string;
  readonly severity: CandleSeverity;
  readonly djinnId: string;
  readonly options: readonly FormAskOption[];
  readonly allowFreeText: boolean;
}

export type DjinnEmitItem =
  | { readonly kind: "AssistantMarkdown"; readonly markdown: string }
  | { readonly kind: "ToolCall"; readonly toolName: string; readonly summary: string; readonly status: "running" | "ok" | "error" }
  | { readonly kind: "FormAsk"; readonly ask: FormAskPayload }
  | { readonly kind: "StateUpdate"; readonly status: DjinnStatus; readonly detail?: string };

export interface CandleFormAskInput {
  readonly candleId: string;
  readonly workspaceSlug: string;
  readonly key: string;
  readonly title: string;
  readonly body: string;
  readonly severity: CandleSeverity;
  readonly owningDjinnId: string;
  readonly options: readonly FormAskOption[];
}

export interface DjinnOperatorMessage {
  readonly requestId: string;
  readonly canonicalId: string;
  readonly operatorDevice: string;
  readonly body: string;
  readonly sentAt: string;
}

const CANONICAL_ID_RE = /^[A-Za-z0-9._-]{1,64}\/djinn:[A-Za-z0-9._-]{1,64}$/u;
const SHA256_RE = /^[0-9a-f]{64}$/u;
const HEX_ACCENT_RE = /^#[0-9a-fA-F]{6}$/u;
const NAMED_ACCENTS: ReadonlySet<string> = new Set(["violet", "blue", "green", "amber", "rose", "muted"]);

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** Validate `<member_id>/djinn:<opaque>` (1..64 ASCII each, no path traversal). */
export function validateCanonicalDjinnId(id: string): ParseResult<string> {
  if (id.includes("..")) return err("canonical Djinn ID must not contain '..'");
  if (!CANONICAL_ID_RE.test(id)) {
    return err("canonical Djinn ID must match <member_id>/djinn:<opaque> (1..64 ASCII)");
  }
  return ok(id);
}

/** Validate optional Wire v2 avatar: emoji, allowlisted icon, or raster PNG/WebP <= 64 KB. */
export function validateAvatar(avatar: DjinnAvatar): ParseResult<DjinnAvatar> {
  if (avatar.kind === "emoji") {
    const trimmed = avatar.value.trim();
    if (trimmed.length === 0 || Buffer.byteLength(trimmed, "utf8") > 32) {
      return err("emoji avatar must be 1 to 32 UTF-8 bytes");
    }
    if (hasControlChar(trimmed)) return err("emoji avatar must not contain control characters");
    return ok(avatar);
  }
  if (avatar.kind === "icon") {
    if (!ALLOWED_ICON_NAMES.has(avatar.name)) {
      return err(`icon '${avatar.name}' is not in the Wire v2 allowlist`);
    }
    return ok(avatar);
  }
  if (avatar.mime !== "image/png" && avatar.mime !== "image/webp") {
    return err("only image/png and image/webp raster avatars are allowed");
  }
  if (!SHA256_RE.test(avatar.sha256)) return err("image avatar sha256 must be 64 lowercase hex chars");
  if (!Number.isInteger(avatar.sizeBytes) || avatar.sizeBytes <= 0 || avatar.sizeBytes > MAX_AVATAR_BYTES) {
    return err(`image avatar sizeBytes must be between 1 and ${String(MAX_AVATAR_BYTES)}`);
  }
  return ok(avatar);
}

/** Validate Wire v2 accent token or `#RRGGBB` hex color. */
export function validateAccent(accent: string): ParseResult<DjinnAccent> {
  if (NAMED_ACCENTS.has(accent)) {
    if (accent === "violet" || accent === "blue" || accent === "green" || accent === "amber" || accent === "rose" || accent === "muted") {
      return ok(accent);
    }
  }
  if (HEX_ACCENT_RE.test(accent) && accent.startsWith("#")) {
    const hex: `#${string}` = `#${accent.slice(1)}`;
    return ok(hex);
  }
  return err("accent must be a semantic token or #RRGGBB");
}

/** Validate sanitized short badge label (<= 24 UTF-8 bytes, no control chars). */
export function validateBadge(badge: string): ParseResult<string> {
  const trimmed = badge.trim();
  if (trimmed.length === 0) return err("badge must not be empty");
  if (hasControlChar(trimmed)) return err("badge must not contain control characters");
  if (Buffer.byteLength(trimmed, "utf8") > MAX_BADGE_BYTES) {
    return err(`badge exceeds ${String(MAX_BADGE_BYTES)} UTF-8 bytes`);
  }
  return ok(trimmed);
}

/** Build a Wire v2 Hill FormAsk payload for a lit Candle linked to its owning Djinn. */
export function candleToFormAsk(input: CandleFormAskInput): FormAskPayload {
  const defaults: readonly FormAskOption[] =
    input.options.length > 0
      ? input.options
      : [
          { id: "accept", label: "Accept risk" },
          { id: "out", label: "Blow out candle" },
        ];
  return {
    askId: `candle:${input.candleId}`,
    kind: "candle",
    title: `[${input.workspaceSlug}] ${input.title}`,
    body: `${input.body}\n\nKey: ${input.key}`,
    severity: input.severity,
    djinnId: input.owningDjinnId,
    options: defaults,
    allowFreeText: true,
  };
}

/** Parse an operator chat or steering message routed back from Collie v2. */
export function parseOperatorMessageJson(raw: string): ParseResult<DjinnOperatorMessage> {
  const parsed = parseJsonRecord(raw);
  if (!parsed.ok) return parsed;
  const rec = parsed.value;
  if (!isNonEmptyString(rec.requestId)) return err("requestId must be non-empty");
  if (!isString(rec.canonicalId)) return err("canonicalId must be a string");
  const idCheck = validateCanonicalDjinnId(rec.canonicalId);
  if (!idCheck.ok) return idCheck;
  if (!isNonEmptyString(rec.operatorDevice)) return err("operatorDevice must be non-empty");
  if (!isNonEmptyString(rec.body)) return err("body must be non-empty");
  if (!isNonEmptyString(rec.sentAt) || Number.isNaN(Date.parse(rec.sentAt))) {
    return err("sentAt must be a valid ISO timestamp");
  }
  return ok({
    requestId: rec.requestId,
    canonicalId: idCheck.value,
    operatorDevice: rec.operatorDevice,
    body: rec.body,
    sentAt: rec.sentAt,
  });
}
