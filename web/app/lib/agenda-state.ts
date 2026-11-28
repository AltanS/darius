/**
 * The state mark of an agenda row or a vigil row (0.145.0): a `Badge` of
 * `state-words.ts` (a tone and a word) as the `StateKey` a `Row` draws and the
 * words it says. The word of the badge stays ("13 days late", "Paused until 20
 * Oct"); the key picks the shape. Pure.
 */

import { STATE_MARKS, type StateKey } from "./state-marks.ts";
import type { Badge } from "./tone.ts";

export interface RowState {
  state: StateKey;
  /** The words of the mark. */
  label: string;
}

/** Words that name a state of their own, whatever the tone of the badge says. */
const BY_LABEL = new Map<string, StateKey>([
  ["Running", "running"],
  ["Checking", "running"],
  ["Starting", "running"],
  ["Due today", "due-today"],
  ["Check broken", "failed"],
  ["Flagged", "flagged"],
  ["Failed", "failed"],
  ["Pending", "waits"],
  ["Complete", "ok"],
]);

/** A label that is a date phrase: "today", "tomorrow", "Fri 2 Oct", "15 Nov". */
const DATE_WORDS = /^(today|tomorrow|[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}|\d{1,2} [A-Z][a-z]{2})$/u;

/** The state of a badge: its label when the label is a state word, else the shape of its tone. */
export function rowState(badge: Badge): RowState {
  const named = BY_LABEL.get(badge.label);
  if (named !== undefined) return { state: named, label: badge.label };
  if (badge.label.startsWith("Paused")) return { state: "off", label: badge.label };
  if (badge.label === "Waiting for you" || badge.label.toLowerCase() === STATE_MARKS.waits.word) return { state: "waits", label: badge.label };
  if (badge.tone === "late") return { state: "late", label: badge.label };
  if (badge.tone === "wait") return { state: "waits", label: badge.label };
  if (badge.tone === "bad") return { state: "failed", label: badge.label };
  if (badge.tone === "run") return { state: "running", label: badge.label };
  if (badge.tone === "ok") return { state: "ok", label: badge.label };
  if (badge.tone === "gold") return { state: "due-today", label: badge.label };
  // A date ("tomorrow", "Fri 2 Oct", "15 Nov") is when it is next due; any other quiet word ("No schedule", "Abandoned") is a quiet state.
  return { state: DATE_WORDS.test(badge.label) ? "next-due" : "quiet", label: badge.label };
}
