/**
 * The state marks (0.144.0): how a state looks wherever the app shows one. A
 * state has one glyph, one tone and one plain word. The glyphs differ in
 * shape, so two states never differ by colour alone: in grayscale a clock is
 * still a clock and a triangle still a triangle. The tones are the ones of
 * `tone.ts`. `StateMark` (components/atoms/state-mark.tsx) draws them. Pure.
 */

import type { PeerState, WorkspaceHealth } from "../../../src/web/api.ts";
import type { GlyphName } from "./glyphs.ts";
import { STATE_WORDS } from "./terms.ts";
import type { Badge, Tone } from "./tone.ts";

export interface StateMark {
  icon: GlyphName;
  tone: Tone;
  /** The word, lower case; `StateMark` shows it with a capital unless it is given a label. */
  word: string;
}

export const STATE_MARKS = {
  /** A run that waits for a person to answer. */
  waits: { icon: "waits", tone: "wait", word: STATE_WORDS.waits },
  /** Its due time has passed. */
  late: { icon: "late", tone: "late", word: STATE_WORDS.late },
  failed: { icon: "failed", tone: "bad", word: STATE_WORDS.failed },
  ok: { icon: "ok", tone: "ok", word: "OK" },
  /** A ritual with nothing to say: it is due later. */
  schedule: { icon: "schedule", tone: "idle", word: STATE_WORDS.onSchedule },
  running: { icon: "run", tone: "run", word: STATE_WORDS.running },
  /** A run that does not move on. */
  stuck: { icon: "stuck", tone: "bad", word: "stuck" },
  /** A store darius cannot read. */
  unreadable: { icon: "unreadable", tone: "bad", word: "unreadable" },
  /** A machine that answers. */
  online: { icon: "online", tone: "ok", word: "online" },
  /** A machine that did not answer. */
  offline: { icon: "offline", tone: "bad", word: "unreachable" },
  /** A machine the first probe is still asking. */
  checking: { icon: "checking", tone: "idle", word: "checking" },
  /** Nothing to report: a quiet workspace, a state with no verdict. */
  quiet: { icon: "quiet", tone: "idle", word: "quiet" },
} as const satisfies Record<string, StateMark>;

export type StateKey = keyof typeof STATE_MARKS;

/** The state of a workspace health: failing is a failure, "needs you" is a wait. */
const HEALTH_STATES = {
  unreadable: "unreadable",
  failing: "failed",
  "needs-you": "waits",
  ok: "ok",
  quiet: "quiet",
} as const satisfies Record<WorkspaceHealth, StateKey>;

export function healthState(health: WorkspaceHealth): StateKey {
  return HEALTH_STATES[health];
}

/** The state of a machine: online (this machine too), unreachable (it did not answer), checking; no state is a machine nobody asked. */
export function machineState(state: PeerState | null): StateKey {
  if (state === null) return "quiet";
  if (state === "self" || state === "online") return "online";
  if (state === "checking") return "checking";
  return "offline";
}

/** The mark of a tone, for a word that has no state of its own ("Abandoned", "Fri 2 Oct"): the tone picks the shape. */
const TONE_STATES = {
  ok: "ok",
  wait: "waits",
  bad: "failed",
  run: "running",
  late: "late",
  idle: "quiet",
  gold: "schedule",
} as const satisfies Record<Tone, StateKey>;

/** The props of a `StateMark` that a badge gives: its state, its words and its tone. */
export interface BadgeMark {
  state: StateKey;
  label: string;
  tone: Tone;
}

/** A badge (`state-words.ts`) as a mark: its own word and tone, the shape of its tone. */
export function badgeMark(badge: Badge): BadgeMark {
  return { state: TONE_STATES[badge.tone], label: badge.label, tone: badge.tone };
}

/** The word of a state with a capital: "Waits for your answer". */
export function stateLabel(key: StateKey): string {
  const { word } = STATE_MARKS[key];
  return `${word.charAt(0).toUpperCase()}${word.slice(1)}`;
}
