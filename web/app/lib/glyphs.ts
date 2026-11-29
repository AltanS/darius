/**
 * The one table of strokes of the app (0.144.0): the three things darius
 * tells about (a lit candle, an eye that keeps watch for a vigil, two arrows
 * chasing each other for a ritual), the manual modifier, the marks of the
 * places and of the nouns, the state marks and the small marks of the frame.
 * The one source of these paths: `Icon` (components/icon.tsx) draws them, and
 * `KindIcon` (components/kind.tsx) and `NavIcon` (components/nav-icons.tsx) are
 * thin wrappers over it. `web/scripts/mail-logo.ts` renders the mail icons
 * from the same table, so the app and the mail show the same marks.
 *
 * A 16 by 16 grid, no fill, round caps and joins, the stroke below. The
 * colour comes from the place that draws them.
 */

/** The side of the grid. */
export const GLYPH_GRID = 16;
/** The stroke width on that grid. */
export const GLYPH_STROKE = 1.6;

const GEAR = "M6.54 2.91L6.78 1.11L9.22 1.11L9.46 2.91L10.57 3.36L12.02 2.27L13.73 3.98L12.64 5.43L13.09 6.54L14.89 6.78L14.89 9.22L13.09 9.46L12.64 10.57L13.73 12.02L12.02 13.73L10.57 12.64L9.46 13.09L9.22 14.89L6.78 14.89L6.54 13.09L5.43 12.64L3.98 13.73L2.27 12.02L3.36 10.57L2.91 9.46L1.11 9.22L1.11 6.78L2.91 6.54L3.36 5.43L2.27 3.98L3.98 2.27L5.43 3.36Z";
/** The ring of the state marks: a circle of radius 6 in the middle of the grid. */
const RING = "M8 2A6 6 0 1 0 8 14A6 6 0 1 0 8 2Z";

export const GLYPHS = {
  // The kinds and the manual modifier.
  candle: ["M8 1.4C9.2 2.7 9.9 3.6 9.9 4.6A1.9 1.9 0 0 1 6.1 4.6C6.1 3.6 6.8 2.7 8 1.4Z", "M8 6.6V8.2", "M5.2 8.2H10.8V14.6H5.2Z"],
  ritual: ["M3.3 5.8A5.2 5.2 0 0 1 12.7 5.8M13.4 2.9L12.7 5.8L10 4.4", "M12.7 10.2A5.2 5.2 0 0 1 3.3 10.2M2.6 13.1L3.3 10.2L6 11.6"],
  manual: ["M3.2 6.2V10.4C3.2 12.8 5 14.4 7.5 14.4C9.8 14.4 11.3 13.3 12.4 11.6L14.1 8.9A1.1 1.1 0 0 0 12.3 7.7L10.7 9.6", "M5.7 8.2V4M8.2 8.2V2.6M10.7 9.2V4", "M3.2 6.2V7.8"],
  vigil: ["M1.4 8C3 4.9 5.3 3.6 8 3.6C10.7 3.6 13 4.9 14.6 8C13 11.1 10.7 12.4 8 12.4C5.3 12.4 3 11.1 1.4 8Z", "M8 6.1A1.9 1.9 0 1 0 8 9.9A1.9 1.9 0 1 0 8 6.1Z"],
  // The nouns and the places of the frame.
  finding: ["M8 1.8L13 3.6V7.8C13 10.9 10.9 13.2 8 14.4C5.1 13.2 3 10.9 3 7.8V3.6Z", "M8 5.3V8.5", "M8 10.8H8.01"],
  run: ["M5.2 3.2L12.6 8L5.2 12.8Z"],
  machine: ["M2.2 2.8H13.8V10.2H2.2Z", "M5.6 13.4H10.4", "M8 10.2V13.4"],
  workspace: ["M2.4 3.4H13.6V12.6H2.4Z", "M2.4 6.4H13.6"],
  milestone: ["M3.5 14.6V1.8", "M3.5 2.8H12.4L10.2 5.6L12.4 8.4H3.5"],
  all: ["M8 2L14.4 5.4L8 8.8L1.6 5.4Z", "M1.6 8.4L8 11.8L14.4 8.4", "M1.6 11.2L8 14.6L14.4 11.2"],
  overview: ["M1.8 7.6L8 2.3L14.2 7.6", "M3.6 6.6V13.7H12.4V6.6", "M6.6 13.7V9.6H9.4V13.7"],
  activity: ["M4.2 2.6V13.4", "M4.2 4.6H4.21", "M4.2 8H4.21", "M4.2 11.4H4.21", "M7.4 4.6H13", "M7.4 8H11", "M7.4 11.4H13"],
  profile: ["M8 2.6A2.6 2.6 0 1 0 8 7.8A2.6 2.6 0 1 0 8 2.6Z", "M2.8 14C3.2 11.2 5.2 9.8 8 9.8C10.8 9.8 12.8 11.2 13.2 14"],
  gear: [GEAR, "M8 5.9A2.1 2.1 0 1 0 8 10.1A2.1 2.1 0 1 0 8 5.9Z"],
  key: ["M5 5.2A2.6 2.6 0 1 0 5 10.4A2.6 2.6 0 1 0 5 5.2Z", "M7.6 7.8H14", "M11.6 7.8V10.2", "M13.8 7.8V9.8"],
  lock: ["M3.4 7.2H12.6V14.2H3.4Z", "M5.4 7.2V4.9A2.6 2.6 0 0 1 10.6 4.9V7.2"],
  search: ["M7 2.4A4.6 4.6 0 1 0 7 11.6A4.6 4.6 0 1 0 7 2.4Z", "M10.4 10.4L13.8 13.8"],
  chevron: ["M3.5 6L8 10.5L12.5 6"],
  close: ["M4 4L12 12", "M12 4L4 12"],
  // The state marks (0.144.0): one shape per state, so two states never differ by colour alone.
  waits: ["M3 2.6H13A1.2 1.2 0 0 1 14.2 3.8V9.6A1.2 1.2 0 0 1 13 10.8H7.4L4.4 13.6V10.8H3A1.2 1.2 0 0 1 1.8 9.6V3.8A1.2 1.2 0 0 1 3 2.6Z", "M6.6 5.6A1.5 1.5 0 1 1 8.6 6.9C8.2 7.1 8 7.4 8 7.8", "M8 9.2H8.01"],
  late: [RING, "M8 5V8L10 9.4"],
  failed: ["M8 2L14.4 13.4H1.6Z", "M8 6.4V9.4", "M8 11.5H8.01"],
  ok: [RING, "M5.2 8.2L7.2 10.2L10.8 6"],
  schedule: ["M2.6 3.8H13.4V13.4H2.6Z", "M2.6 6.8H13.4", "M5.4 2V4.6", "M10.6 2V4.6"],
  stuck: ["M4.6 3.4H6.8V12.6H4.6Z", "M9.2 3.4H11.4V12.6H9.2Z"],
  unreadable: ["M3.8 7V1.8H9.6L12.4 4.6V7", "M9.6 1.8V4.6H12.4", "M3.8 9.4V14.2H12.4V9.4", "M2 8.2L5 7.2L7 9.2L9.2 7.2L11.2 9.2L14 8"],
  online: [RING, "M8 6.4A1.6 1.6 0 1 0 8 9.6A1.6 1.6 0 1 0 8 6.4Z"],
  offline: [RING, "M3.8 12.2L12.2 3.8"],
  quiet: [RING, "M5.4 8H10.6"],
  checking: ["M8 2A6 6 0 1 1 2 8", "M2 8H2.01"],
  // The states of 0.145.0: due today, next due, stale, reopened, reported again, checks, results, candles, milestones, backups, off.
  today: ["M2.6 3.8H13.4V13.4H2.6Z", "M2.6 6.8H13.4", "M5.4 2V4.6", "M10.6 2V4.6", "M6.6 9H9.4V11.6H6.6Z"],
  next: ["M2 8H10.6", "M7.8 4.8L11 8L7.8 11.2", "M13.6 3.6V12.4"],
  stale: ["M4.2 2.4H11.8L8 8Z", "M4.2 13.6H11.8L8 8Z"],
  reopened: ["M3.2 8A4.8 4.8 0 1 1 5 11.7", "M2.4 4.4V8.4H6.4"],
  again: ["M4 6.4L8 2.8L12 6.4", "M4 13L8 9.4L12 13"],
  checkopen: ["M3 3H13V13H3Z"],
  checkdone: ["M3 3H13V13H3Z", "M5.4 8.2L7.2 10L10.8 6"],
  flagged: ["M8 1.8L14.2 8L8 14.2L1.8 8Z", "M8 5.2V8.4", "M8 10.6H8.01"],
  attention: [RING, "M8 5V8.6", "M8 10.6H8.01"],
  answered: ["M3 2.6H13A1.2 1.2 0 0 1 14.2 3.8V9.6A1.2 1.2 0 0 1 13 10.8H7.4L4.4 13.6V10.8H3A1.2 1.2 0 0 1 1.8 9.6V3.8A1.2 1.2 0 0 1 3 2.6Z", "M5.8 6.6L7.4 8.2L10.4 5.2"],
  accepted: ["M3 8.4L6.4 11.8L13 4.2"],
  out: ["M5.2 8.2H10.8V14.6H5.2Z", "M8 8.2V6.4", "M6.4 2.4C7.6 3 8.4 3.6 9.6 4.2"],
  progress: [RING, "M6.6 5.6L10.4 8L6.6 10.4Z"],
  notstarted: ["M9.04 2.09A6 6 0 0 1 12.6 4.14", "M13.91 9.04A6 6 0 0 1 11.86 12.6", "M6.96 13.91A6 6 0 0 1 3.4 11.86", "M2.09 6.96A6 6 0 0 1 4.14 3.4"],
  power: ["M8 2V7.6", "M4.6 4.6A5.4 5.4 0 1 0 11.4 4.6"],
  silent: ["M1.8 8H3.8", "M5.8 8H7.8", "M9.8 8H11.8", "M13.8 8H14.2"],
  open: ["M8 2.6L13.4 8L8 13.4L2.6 8Z"],
} as const satisfies Record<string, readonly string[]>;

export type GlyphName = keyof typeof GLYPHS;
