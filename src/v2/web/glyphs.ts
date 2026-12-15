/**
 * Lut Gholein 16x16 round-stroke glyph table, 5-facet cut-diamond Gem emblem,
 * and color-blind-safe distinct-shape StateMarks for the darius v2 web UI.
 *
 * Every state has a unique geometric shape plus a calibrated tone and plain word
 * so two states never differ by color alone.
 */

export type Tone = "ok" | "wait" | "bad" | "run" | "late" | "idle" | "gold" | "ritual" | "vigil" | "manual";

const RING = "M8 2A6 6 0 1 0 8 14A6 6 0 1 0 8 2Z";
const GEAR =
  "M6.54 2.91L6.78 1.11L9.22 1.11L9.46 2.91L10.57 3.36L12.02 2.27L13.73 3.98L12.64 5.43L13.09 6.54L14.89 6.78L14.89 9.22L13.09 9.46L12.64 10.57L13.73 12.02L12.02 13.73L10.57 12.64L9.46 13.09L9.22 14.89L6.78 14.89L6.54 13.09L5.43 12.64L3.98 13.73L2.27 12.02L3.36 10.57L2.91 9.46L1.11 9.22L1.11 6.78L2.91 6.54L3.36 5.43L2.27 3.98L3.98 2.27L5.43 3.36Z";

const GLYPH_ENTRIES = [
  // Core domain nouns (exact Lut Gholein 16x16 strokes)
  ["candle", ["M8 1.4C9.2 2.7 9.9 3.6 9.9 4.6A1.9 1.9 0 0 1 6.1 4.6C6.1 3.6 6.8 2.7 8 1.4Z", "M8 6.6V8.2", "M5.2 8.2H10.8V14.6H5.2Z"]],
  ["ritual", ["M3.3 5.8A5.2 5.2 0 0 1 12.7 5.8M13.4 2.9L12.7 5.8L10 4.4", "M12.7 10.2A5.2 5.2 0 0 1 3.3 10.2M2.6 13.1L3.3 10.2L6 11.6"]],
  ["vigil", ["M1.4 8C3 4.9 5.3 3.6 8 3.6C10.7 3.6 13 4.9 14.6 8C13 11.1 10.7 12.4 8 12.4C5.3 12.4 3 11.1 1.4 8Z", "M8 6.1A1.9 1.9 0 1 0 8 9.9A1.9 1.9 0 1 0 8 6.1Z"]],
  ["finding", ["M8 1.8L13 3.6V7.8C13 10.9 10.9 13.2 8 14.4C5.1 13.2 3 10.9 3 7.8V3.6Z", "M8 5.3V8.5", "M8 10.8H8.01"]],
  ["run", ["M5.2 3.2L12.6 8L5.2 12.8Z"]],
  ["machine", ["M2.2 2.8H13.8V10.2H2.2Z", "M5.6 13.4H10.4", "M8 10.2V13.4"]],
  ["workspace", ["M2.4 3.4H13.6V12.6H2.4Z", "M2.4 6.4H13.6"]],
  ["milestone", ["M3.5 14.6V1.8", "M3.5 2.8H12.4L10.2 5.6L12.4 8.4H3.5"]],
  ["overview", ["M1.8 7.6L8 2.3L14.2 7.6", "M3.6 6.6V13.7H12.4V6.6", "M6.6 13.7V9.6H9.4V13.7"]],
  ["activity", ["M4.2 2.6V13.4", "M4.2 4.6H4.21", "M4.2 8H4.21", "M4.2 11.4H4.21", "M7.4 4.6H13", "M7.4 8H11", "M7.4 11.4H13"]],
  ["gear", [GEAR, "M8 5.9A2.1 2.1 0 1 0 8 10.1A2.1 2.1 0 1 0 8 5.9Z"]],
  ["key", ["M5 5.2A2.6 2.6 0 1 0 5 10.4A2.6 2.6 0 1 0 5 5.2Z", "M7.6 7.8H14", "M11.6 7.8V10.2", "M13.8 7.8V9.8"]],
  ["lock", ["M3.4 7.2H12.6V14.2H3.4Z", "M5.4 7.2V4.9A2.6 2.6 0 0 1 10.6 4.9V7.2"]],
  ["search", ["M7 2.4A4.6 4.6 0 1 0 7 11.6A4.6 4.6 0 1 0 7 2.4Z", "M10.4 10.4L13.8 13.8"]],
  ["chevron", ["M3.5 6L8 10.5L12.5 6"]],
  ["close", ["M4 4L12 12", "M12 4L4 12"]],
  ["menu", ["M2.4 4.2H13.6", "M2.4 8H13.6", "M2.4 11.8H13.6"]],
  // v2-native glyphs on the same 16x16 round-stroke grid
  ["djinn", ["M8 2L9.4 6.2L13.6 7.6L9.4 9L8 13.2L6.6 9L2.4 7.6L6.6 6.2Z", "M12.6 2.4V4.4", "M11.6 3.4H13.6"]],
  ["model", ["M2.4 4.2H13.6", "M2.4 8H13.6", "M2.4 11.8H13.6", "M5.6 2.6V5.8", "M10.4 6.4V9.6", "M7 10.2V13.4"]],
  ["memory", ["M3 4.2C3 3 5.2 2.2 8 2.2C10.8 2.2 13 3 13 4.2C13 5.4 10.8 6.2 8 6.2C5.2 6.2 3 5.4 3 4.2Z", "M3 4.2V11.8C3 13 5.2 13.8 8 13.8C10.8 13.8 13 13 13 11.8V4.2", "M3 8C3 9.2 5.2 10 8 10C10.8 10 13 9.2 13 8"]],
  ["approval", ["M8 1.8L13 3.6V7.8C13 10.9 10.9 13.2 8 14.4C5.1 13.2 3 10.9 3 7.8V3.6Z", "M5.6 8.2L7.3 9.9L10.6 6.2"]],
  ["branch", ["M4.6 3.6A1.4 1.4 0 1 0 4.6 6.4A1.4 1.4 0 1 0 4.6 3.6Z", "M4.6 10.4A1.4 1.4 0 1 0 4.6 13.2A1.4 1.4 0 1 0 4.6 10.4Z", "M11.4 5.2A1.4 1.4 0 1 0 11.4 8A1.4 1.4 0 1 0 11.4 5.2Z", "M4.6 6.4V10.4", "M11.4 8C11.4 10 9.4 11.4 6 11.8"]],
  ["sun", ["M8 5A3 3 0 1 0 8 11A3 3 0 1 0 8 5Z", "M8 1.6V2.8", "M8 13.2V14.4", "M1.6 8H2.8", "M13.2 8H14.4", "M3.4 3.4L4.3 4.3", "M11.7 11.7L12.6 12.6", "M12.6 3.4L11.7 4.3", "M4.3 11.7L3.4 12.6"]],
  ["moon", ["M12.2 10.2A5 5 0 0 1 5.8 3.8A5.4 5.4 0 1 0 12.2 10.2Z"]],
  ["refresh", ["M12.8 8A4.8 4.8 0 1 1 11.2 4.4", "M12.8 2.4V5.4H9.8"]],
  // Distinct-shape state marks (exact Lut Gholein geometry)
  ["waits", ["M3 2.6H13A1.2 1.2 0 0 1 14.2 3.8V9.6A1.2 1.2 0 0 1 13 10.8H7.4L4.4 13.6V10.8H3A1.2 1.2 0 0 1 1.8 9.6V3.8A1.2 1.2 0 0 1 3 2.6Z", "M6.6 5.6A1.5 1.5 0 1 1 8.6 6.9C8.2 7.1 8 7.4 8 7.8", "M8 9.2H8.01"]],
  ["late", [RING, "M8 5V8L10 9.4"]],
  ["failed", ["M8 2L14.4 13.4H1.6Z", "M8 6.4V9.4", "M8 11.5H8.01"]],
  ["ok", [RING, "M5.2 8.2L7.2 10.2L10.8 6"]],
  ["schedule", ["M2.6 3.8H13.4V13.4H2.6Z", "M2.6 6.8H13.4", "M5.4 2V4.6", "M10.6 2V4.6"]],
  ["stuck", ["M4.6 3.4H6.8V12.6H4.6Z", "M9.2 3.4H11.4V12.6H9.2Z"]],
  ["online", [RING, "M8 6.4A1.6 1.6 0 1 0 8 9.6A1.6 1.6 0 1 0 8 6.4Z"]],
  ["offline", [RING, "M3.8 12.2L12.2 3.8"]],
  ["quiet", [RING, "M5.4 8H10.6"]],
  ["checkopen", ["M3 3H13V13H3Z"]],
  ["checkdone", ["M3 3H13V13H3Z", "M5.4 8.2L7.2 10L10.8 6"]],
  ["flagged", ["M8 1.8L14.2 8L8 14.2L1.8 8Z", "M8 5.2V8.4", "M8 10.6H8.01"]],
  ["attention", [RING, "M8 5V8.6", "M8 10.6H8.01"]],
  ["answered", ["M3 2.6H13A1.2 1.2 0 0 1 14.2 3.8V9.6A1.2 1.2 0 0 1 13 10.8H7.4L4.4 13.6V10.8H3A1.2 1.2 0 0 1 1.8 9.6V3.8A1.2 1.2 0 0 1 3 2.6Z", "M5.8 6.6L7.4 8.2L10.4 5.2"]],
  ["accepted", ["M3 8.4L6.4 11.8L13 4.2"]],
  ["out", ["M5.2 8.2H10.8V14.6H5.2Z", "M8 8.2V6.4", "M6.4 2.4C7.6 3 8.4 3.6 9.6 4.2"]],
  ["progress", [RING, "M6.6 5.6L10.4 8L6.6 10.4Z"]],
  ["notstarted", ["M9.04 2.09A6 6 0 0 1 12.6 4.14", "M13.91 9.04A6 6 0 0 1 11.86 12.6", "M6.96 13.91A6 6 0 0 1 3.4 11.86", "M2.09 6.96A6 6 0 0 1 4.14 3.4"]],
  ["power", ["M8 2V7.6", "M4.6 4.6A5.4 5.4 0 1 0 11.4 4.6"]],
  ["open", ["M8 2.6L13.4 8L8 13.4L2.6 8Z"]],
] as const;

export type GlyphName = (typeof GLYPH_ENTRIES)[number][0];

const GLYPH_MAP = new Map<GlyphName, readonly string[]>(GLYPH_ENTRIES);

export function getGlyphPaths(name: GlyphName): readonly string[] {
  return GLYPH_MAP.get(name) ?? [];
}

export interface StateMarkSpec {
  readonly icon: GlyphName;
  readonly tone: Tone;
  readonly word: string;
}

const STATE_MARK_ENTRIES = [
  ["lit", { icon: "candle", tone: "wait", word: "Lit" }],
  ["answered", { icon: "answered", tone: "ok", word: "Answered" }],
  ["accepted", { icon: "accepted", tone: "idle", word: "Accepted" }],
  ["out", { icon: "out", tone: "ok", word: "Out" }],
  ["waits", { icon: "waits", tone: "wait", word: "Waiting" }],
  ["waiting_human", { icon: "waits", tone: "wait", word: "Waiting on you" }],
  ["pending", { icon: "approval", tone: "wait", word: "Pending" }],
  ["approved", { icon: "ok", tone: "ok", word: "Approved" }],
  ["denied", { icon: "failed", tone: "bad", word: "Denied" }],
  ["running", { icon: "run", tone: "run", word: "Running" }],
  ["online", { icon: "online", tone: "ok", word: "Online" }],
  ["draining", { icon: "late", tone: "late", word: "Draining" }],
  ["offline", { icon: "offline", tone: "bad", word: "Offline" }],
  ["ok", { icon: "ok", tone: "ok", word: "OK" }],
  ["idle", { icon: "quiet", tone: "idle", word: "Idle" }],
  ["quiet", { icon: "quiet", tone: "idle", word: "Quiet" }],
  ["failed", { icon: "failed", tone: "bad", word: "Failed" }],
  ["blocked", { icon: "stuck", tone: "bad", word: "Blocked" }],
  ["paused", { icon: "power", tone: "idle", word: "Paused" }],
  ["flagged", { icon: "flagged", tone: "bad", word: "Flagged" }],
  ["schedule", { icon: "schedule", tone: "idle", word: "On schedule" }],
  ["in_progress", { icon: "progress", tone: "run", word: "In progress" }],
  ["not_started", { icon: "notstarted", tone: "idle", word: "Not started" }],
  ["complete", { icon: "ok", tone: "ok", word: "Complete" }],
  ["archived", { icon: "quiet", tone: "idle", word: "Archived" }],
  ["deferred", { icon: "late", tone: "late", word: "Deferred" }],
  ["closed", { icon: "quiet", tone: "idle", word: "Closed" }],
  ["verified", { icon: "checkdone", tone: "ok", word: "Verified" }],
  ["skipped", { icon: "quiet", tone: "idle", word: "Skipped" }],
  ["checks-open", { icon: "checkopen", tone: "idle", word: "Open" }],
  ["checks-done", { icon: "checkdone", tone: "ok", word: "Verified" }],
  ["trusted", { icon: "approval", tone: "ok", word: "Trusted" }],
  ["untrusted", { icon: "attention", tone: "late", word: "Untrusted" }],
  ["open", { icon: "open", tone: "idle", word: "Open" }],
  ["done", { icon: "ok", tone: "ok", word: "Done" }],
] as const;

export type StateKey = (typeof STATE_MARK_ENTRIES)[number][0];

const STATE_MARK_MAP = new Map<string, StateMarkSpec>(STATE_MARK_ENTRIES);

export function resolveStateMark(raw: string): StateMarkSpec {
  const exact = STATE_MARK_MAP.get(raw.trim().toLowerCase());
  if (exact !== undefined) return exact;
  return { icon: "quiet", tone: "idle", word: raw };
}

/** Render one 16x16 Lut Gholein round-stroke SVG icon. */
export function renderIcon(name: GlyphName, size = 16, className = "ico"): string {
  const paths = getGlyphPaths(name)
    .map((d) => `<path d="${d}"/>`)
    .join("");
  return `<svg class="${className}" width="${String(size)}" height="${String(size)}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

/** Render the Lut Gholein 5-facet cut-diamond Gem emblem. */
export function renderGem(size = 28): string {
  return `<svg class="gem" width="${String(size)}" height="${String(size)}" viewBox="0 0 32 32" fill="none" aria-hidden="true">
    <path class="gem-edge" d="M16 1L31 16L16 31L1 16Z"/>
    <path class="gem-a" d="M16 3L29 16L22 16L16 10Z"/>
    <path class="gem-b" d="M16 3L16 10L10 16L3 16Z"/>
    <path class="gem-b" d="M29 16L16 29L16 22L22 16Z"/>
    <path class="gem-c" d="M3 16L10 16L16 22L16 29Z"/>
    <path class="gem-d" d="M16 10L22 16L16 22L10 16Z"/>
  </svg>`;
}
