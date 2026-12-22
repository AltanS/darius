/**
 * Lut Gholein carved glyph set on a 24x24 grid, the 5-facet cut-diamond Gem emblem,
 * and color-blind-safe distinct-shape StateMarks for the darius v2 web UI.
 *
 * Every glyph has chiseled miter strokes plus an optional solid inlay and a soft wash.
 * Nouns use Act 2 objects: a lamp for Djinns, an anvil for workers, a crystal for models,
 * a papyrus scroll for memory, a waypoint for workspaces, and a wax seal for approvals.
 *
 * Every state has a unique geometric shape plus a calibrated tone and plain word
 * so two states never differ by color alone.
 */

export type Tone = "ok" | "wait" | "bad" | "run" | "late" | "idle" | "gold" | "ritual" | "vigil" | "manual";

interface GlyphArt {
  /** Stroked outline paths. */
  readonly line: readonly string[];
  /** Solid details, drawn in the full stroke color. */
  readonly inlay?: readonly string[];
  /** Large areas, drawn as a faint tint so the shape reads at a glance. */
  readonly wash?: readonly string[];
  /** The one path that may flicker (`.flame` in the stylesheet). */
  readonly flame?: string;
}

const RING = "M12 3A9 9 0 1 0 12 21A9 9 0 1 0 12 3Z";
const BUBBLE = "M3 4H21V16H12.5L7.5 20.5V16H3Z";
const SLAB = "M4 4H20V20H4Z";
const CHECK = "M7.8 12.3L10.8 15.3L16.3 9";
const DISH = "M5 18.5H19L17 21.5H7Z";
const TAPER = "M9 12H15V18.5H9Z";

const GLYPH_ENTRIES = [
  // Core domain nouns
  ["candle", { line: [TAPER, DISH, "M12 12V10.6"], flame: "M12 1.5C14.2 4 15.2 5.5 15.2 7.1A3.2 3.2 0 0 1 8.8 7.1C8.8 5.5 9.8 4 12 1.5Z" }],
  ["ritual", { line: ["M4.6 9A8 8 0 0 1 19.4 9", "M20.5 4V9H15.5", "M19.4 15A8 8 0 0 1 4.6 15", "M3.5 20V15H8.5"], inlay: ["M12 9.4L14.6 12L12 14.6L9.4 12Z"] }],
  ["vigil", { line: ["M2.5 10.5C5 6.8 8.3 5 12 5S19 6.8 21.5 10.5C19 14.2 15.7 15.8 12 15.8S5 14.2 2.5 10.5Z", "M8.6 16L7.5 21", "M13.5 16C14 18.6 16 20.2 19 19.6"], inlay: ["M12 8A2.6 2.6 0 1 0 12 13.2A2.6 2.6 0 1 0 12 8Z"] }],
  ["run", { line: ["M7 4.5L19 12L7 19.5Z"], wash: ["M7 4.5L19 12L7 19.5Z"] }],
  ["machine", { line: ["M2.5 6H21V10H17.5C15.4 10 14.5 11.4 14.5 13C14.5 14.8 15.6 15.8 17.5 16.2V19.5H6.5V16.2C8.4 15.8 9.5 14.8 9.5 13V11.6C6 11.2 3.4 9.4 2.5 6Z"], wash: ["M2.5 6H21V10H17.5C15.4 10 14.5 11.4 14.5 13C14.5 14.8 15.6 15.8 17.5 16.2V19.5H6.5V16.2C8.4 15.8 9.5 14.8 9.5 13V11.6C6 11.2 3.4 9.4 2.5 6Z"] }],
  ["workspace", { line: ["M3.5 3.5H20.5V20.5H3.5Z"], inlay: ["M12 7.4L16.6 12L12 16.6L7.4 12Z"] }],
  ["milestone", { line: ["M5 22V2.5", "M5 4H20L16.2 8.6L20 13.2H5"], wash: ["M5 4H20L16.2 8.6L20 13.2H5Z"] }],
  ["overview", { line: ["M12 3.6V1.5", "M5.6 11C5.6 7 9 5.8 12 3.6C15 5.8 18.4 7 18.4 11", "M3.5 11H20.5V21H3.5Z", "M9.4 21V16.4L12 13.8L14.6 16.4V21"], wash: ["M5.6 11C5.6 7 9 5.8 12 3.6C15 5.8 18.4 7 18.4 11Z"] }],
  ["activity", { line: ["M10.5 5.5H20.5", "M10.5 12H17.5", "M10.5 18.5H20.5"], inlay: ["M5 3L7.5 5.5L5 8L2.5 5.5Z", "M5 9.5L7.5 12L5 14.5L2.5 12Z", "M5 16L7.5 18.5L5 21L2.5 18.5Z"] }],
  ["density", { line: ["M4 3.5H20", "M4 20.5H20", "M12 7.5V16.5", "M9 10L12 7L15 10", "M9 14L12 17L15 14"] }],
  ["key", { line: ["M7 7.2L11.8 12L7 16.8L2.2 12Z", "M11.8 12H21.5", "M17.4 12V16", "M21 12V15"], inlay: ["M7 10.6L8.4 12L7 13.4L5.6 12Z"] }],
  ["lock", { line: ["M4.5 10.5H19.5V21H4.5Z", "M8 10.5V7A4 4 0 0 1 16 7V10.5"], inlay: ["M12 13L14 15.4L12 18.6L10 15.4Z"] }],
  ["search", { line: ["M10.5 3.5A7 7 0 1 0 10.5 17.5A7 7 0 1 0 10.5 3.5Z", "M15.8 15.8L21 21"], inlay: ["M10.5 7.6L13.4 10.5L10.5 13.4L7.6 10.5Z"] }],
  ["chevron", { line: ["M5 9L12 16L19 9"] }],
  ["close", { line: ["M5.5 5.5L18.5 18.5", "M18.5 5.5L5.5 18.5"] }],
  ["menu", { line: ["M3.5 6H20.5", "M3.5 12H20.5", "M3.5 18H20.5"] }],
  // v2-native nouns
  ["djinn", { line: ["M2.5 11.5L7.5 13H18C18 16.4 15.6 18.4 12.6 18.4C8.6 18.4 6.4 15.8 2.5 11.5Z", "M18 13.4C22 12.4 22 17.2 17 16.8", "M9 21.5H16", "M12.5 18.4V21.5", "M12 10.4C12 7.6 16 8.2 16 5.4C16 3.4 13.8 2.4 12 3.6"], wash: ["M2.5 11.5L7.5 13H18C18 16.4 15.6 18.4 12.6 18.4C8.6 18.4 6.4 15.8 2.5 11.5Z"] }],
  ["model", { line: ["M12 2L16 7V17L12 22L8 17V7Z", "M8 7L12 9.6L16 7", "M12 9.6V22", "M8 11L4 13.6V17.6L8 17", "M16 11L20 13.6V17.6L16 17"], wash: ["M12 9.6L16 7V17L12 22Z"] }],
  ["memory", { line: ["M3 3.5H21V7.5H3Z", "M3 16.5H21V20.5H3Z", "M5.5 7.5V16.5", "M18.5 7.5V16.5", "M9 10.5H15", "M9 13.5H13"], wash: ["M3 3.5H21V7.5H3Z", "M3 16.5H21V20.5H3Z"] }],
  ["approval", { line: ["M8.7 2H15.3L20 6.7V13.3L15.3 18H8.7L4 13.3V6.7Z", "M8 10L11 13L16 7.4", "M8 18V22.4L12 20.2L16 22.4V18"], wash: ["M8.7 2H15.3L20 6.7V13.3L15.3 18H8.7L4 13.3V6.7Z"] }],
  ["branch", { line: ["M6 8.4V15.6", "M18 10.4V12L15.4 14.2H6"], inlay: ["M6 2.6L8.9 5.5L6 8.4L3.1 5.5Z", "M6 15.6L8.9 18.5L6 21.4L3.1 18.5Z", "M18 4.6L20.9 7.5L18 10.4L15.1 7.5Z"] }],
  ["sun", { line: ["M12 2V4.6", "M12 19.4V22", "M2 12H4.6", "M19.4 12H22", "M4.9 4.9L6.8 6.8", "M17.2 17.2L19.1 19.1", "M19.1 4.9L17.2 6.8", "M6.8 17.2L4.9 19.1"], inlay: ["M12 7.8A4.2 4.2 0 1 0 12 16.2A4.2 4.2 0 1 0 12 7.8Z"] }],
  ["moon", { line: ["M18.8 15.4A8 8 0 1 1 9.6 4.4A6.6 6.6 0 0 0 18.8 15.4Z"], inlay: ["M17 2.6L18.2 5.8L21.4 7L18.2 8.2L17 11.4L15.8 8.2L12.6 7L15.8 5.8Z"] }],
  ["auto", { line: [RING], inlay: ["M12 3A9 9 0 0 1 12 21Z"] }],
  ["refresh", { line: ["M19.5 12A7.5 7.5 0 1 1 17.2 6.6", "M19.5 3V7.5H15"] }],
  // Distinct-shape state marks
  ["waits", { line: [BUBBLE], inlay: ["M12 6.6L15.4 10L12 13.4L8.6 10Z"] }],
  ["late", { line: ["M5 2.5H19", "M5 21.5H19", "M7 2.5V6.4L12 12L17 6.4V2.5", "M7 21.5V17.6L12 12L17 17.6V21.5"], inlay: ["M9 20.5L12 16.6L15 20.5Z"] }],
  ["failed", { line: ["M12 3L21.5 20.5H2.5Z", "M12 9.6V14.2", "M12 17.4V17.5"] }],
  ["ok", { line: [RING, CHECK] }],
  ["schedule", { line: ["M3.5 5H20.5V20.5H3.5Z", "M3.5 10H20.5", "M8 2.5V6.4", "M16 2.5V6.4"], inlay: ["M12 12.4L14.8 15.2L12 18L9.2 15.2Z"] }],
  ["stuck", { line: ["M4 21V9.4L12 3L20 9.4V21", "M9.3 7.4V21", "M14.7 7.4V21", "M4 14H20"] }],
  ["pause", { line: ["M6.5 4.5H9.5V19.5H6.5Z", "M14.5 4.5H17.5V19.5H14.5Z"] }],
  ["online", { line: [RING], inlay: ["M12 8.4A3.6 3.6 0 1 0 12 15.6A3.6 3.6 0 1 0 12 8.4Z"] }],
  ["offline", { line: [RING, "M5.7 18.3L18.3 5.7"] }],
  ["quiet", { line: [RING, "M8 12H16"] }],
  ["checkopen", { line: [SLAB] }],
  ["checkdone", { line: [SLAB, CHECK] }],
  ["flagged", { line: ["M12 2.5L21.5 12L12 21.5L2.5 12Z", "M12 7.6V12.8", "M12 16V16.1"] }],
  ["attention", { line: [RING, "M12 7.4V12.8", "M12 16.2V16.3"] }],
  ["answered", { line: [BUBBLE, "M8 9.8L11 12.8L16 7.4"] }],
  ["accepted", { line: ["M4 12.6L9.6 18.2L20 6.4"] }],
  ["out", { line: [TAPER, DISH, "M12 12V9.4C12 7.4 14.4 7.4 14.4 5.4S12 3.6 12 1.8"] }],
  ["progress", { line: [RING], inlay: ["M9.6 7.4L16.6 12L9.6 16.6Z"] }],
  ["notstarted", { line: ["M13.6 3.1A9 9 0 0 1 18.9 6.2", "M20.9 13.6A9 9 0 0 1 17.8 18.9", "M10.4 20.9A9 9 0 0 1 5.1 17.8", "M3.1 10.4A9 9 0 0 1 6.2 5.1"] }],
  ["open", { line: ["M12 4L20 12L12 20L4 12Z"] }],
] as const satisfies readonly (readonly [string, GlyphArt])[];

export type GlyphName = (typeof GLYPH_ENTRIES)[number][0];

const GLYPH_MAP = new Map<GlyphName, GlyphArt>(GLYPH_ENTRIES);

/** Optional motion for a state that is live right now. The stylesheet gates it on reduced motion. */
export type StateMotion = "flame" | "pulse";

export interface StateMarkSpec {
  readonly icon: GlyphName;
  readonly tone: Tone;
  readonly word: string;
  readonly motion?: StateMotion;
}

const STATE_MARK_ENTRIES = [
  ["lit", { icon: "candle", tone: "wait", word: "Lit", motion: "flame" }],
  ["answered", { icon: "answered", tone: "ok", word: "Answered" }],
  ["accepted", { icon: "accepted", tone: "idle", word: "Accepted" }],
  ["out", { icon: "out", tone: "ok", word: "Out" }],
  ["waits", { icon: "waits", tone: "wait", word: "Waiting" }],
  ["waiting_human", { icon: "waits", tone: "wait", word: "Waiting on you" }],
  ["pending", { icon: "approval", tone: "wait", word: "Pending" }],
  ["approved", { icon: "ok", tone: "ok", word: "Approved" }],
  ["denied", { icon: "failed", tone: "bad", word: "Denied" }],
  ["running", { icon: "run", tone: "run", word: "Running", motion: "pulse" }],
  ["online", { icon: "online", tone: "ok", word: "Online" }],
  ["draining", { icon: "late", tone: "late", word: "Draining" }],
  ["offline", { icon: "offline", tone: "bad", word: "Offline" }],
  ["ok", { icon: "ok", tone: "ok", word: "OK" }],
  ["idle", { icon: "quiet", tone: "idle", word: "Idle" }],
  ["quiet", { icon: "quiet", tone: "idle", word: "Quiet" }],
  ["failed", { icon: "failed", tone: "bad", word: "Failed" }],
  ["blocked", { icon: "stuck", tone: "bad", word: "Blocked" }],
  ["paused", { icon: "pause", tone: "idle", word: "Paused" }],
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

/** Render one 24x24 Lut Gholein carved SVG icon. Small sizes get a heavier stroke. */
export function renderIcon(name: GlyphName, size = 16, className = "ico"): string {
  const art = GLYPH_MAP.get(name);
  if (art === undefined) return "";
  const wash = (art.wash ?? []).map((d) => `<path d="${d}" fill="currentColor" stroke="none" opacity="0.22"/>`).join("");
  const line = art.line.map((d) => `<path d="${d}"/>`).join("");
  const inlay = (art.inlay ?? []).map((d) => `<path d="${d}" fill="currentColor" stroke="none"/>`).join("");
  const flame = art.flame === undefined ? "" : `<path class="flame" d="${art.flame}" fill="currentColor" stroke="none"/>`;
  const strokeWidth = size <= 16 ? "2.1" : size <= 20 ? "1.9" : "1.7";
  return `<svg class="${className}" width="${String(size)}" height="${String(size)}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">${wash}${line}${inlay}${flame}</svg>`;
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
