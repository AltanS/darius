/**
 * The state marks (0.144.0): how a state looks wherever the app shows one. A
 * state has one glyph, one tone and one plain word. The glyphs differ in
 * shape, so two states never differ by colour alone: in grayscale a clock is
 * still a clock and a triangle still a triangle. The tones are the ones of
 * `tone.ts`. `StateMark` (components/atoms/state-mark.tsx) draws them. Pure.
 */

import type { CandleRowStatus, HostBackupState, PeerState, ResultStatus, WorkspaceHealth } from "../../../src/web/api.ts";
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
  // 0.145.0: the states the pages had drawn by hand. A word that means a state above uses that state (a result that failed is "failed").
  /** A ritual or vigil whose date is today. */
  "due-today": { icon: "today", tone: "wait", word: "due today" },
  /** The date a ritual is next due, when nothing is wrong. */
  "next-due": { icon: "next", tone: "idle", word: "next due" },
  /** A report nobody refreshed: its data is older than it should be. Also a backup that did not run in time. */
  stale: { icon: "stale", tone: "late", word: "stale" },
  /** A finding that was closed and came back. */
  reopened: { icon: "reopened", tone: "late", word: "reopened" },
  /** A finding or a candle a new run reported again. */
  "reported-again": { icon: "again", tone: "wait", word: "reported again" },
  /** The checks of a milestone that are not done. */
  "checks-open": { icon: "checkopen", tone: "idle", word: "checks open" },
  /** The checks of a milestone that are done. */
  "checks-done": { icon: "checkdone", tone: "ok", word: "checks done" },
  /** A vigil that is open (armed), a finding not yet fixed. */
  open: { icon: "open", tone: "idle", word: "open" },
  /** A vigil whose check failed: it needs a look, and its shape (a diamond) is its own. */
  flagged: { icon: "flagged", tone: "bad", word: "flagged" },
  /** A result that is not a failure and not ok: it needs a look. */
  attention: { icon: "attention", tone: "wait", word: "needs attention" },
  /** A candle that burns: it needs a decision. */
  lit: { icon: "candle", tone: "wait", word: "lit" },
  /** A candle someone answered. */
  answered: { icon: "answered", tone: "ok", word: "answered" },
  /** A candle someone accepted as a risk. */
  accepted: { icon: "accepted", tone: "idle", word: "accepted" },
  /** A candle that went out. */
  out: { icon: "out", tone: "ok", word: "out" },
  /** A milestone that has begun. */
  "in-progress": { icon: "progress", tone: "run", word: "in progress" },
  /** A milestone no work has begun. */
  "not-started": { icon: "notstarted", tone: "idle", word: "not started" },
  /** Off on purpose: a mode, a backup, a follow-up. */
  off: { icon: "power", tone: "idle", word: "off" },
  /** A backup line that nothing has written for a long time. */
  silent: { icon: "silent", tone: "idle", word: "silent" },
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

/** The state of a candle by its status. */
const CANDLE_STATES = { lit: "lit", answered: "answered", accepted: "accepted", out: "out" } as const satisfies Record<CandleRowStatus, StateKey>;

export function candleState(status: CandleRowStatus): StateKey {
  return CANDLE_STATES[status];
}

/** The state of a run result: ok, needs attention, failed. */
const RESULT_STATES = { ok: "ok", attention: "attention", failed: "failed" } as const satisfies Record<ResultStatus, StateKey>;

export function resultState(status: ResultStatus): StateKey {
  return RESULT_STATES[status];
}

/** The state of a host's backups: ok, stale, failed, off, silent. */
const BACKUP_STATES = { ok: "ok", stale: "stale", failed: "failed", off: "off", silent: "silent" } as const satisfies Record<HostBackupState, StateKey>;

export function backupState(state: HostBackupState): StateKey {
  return BACKUP_STATES[state];
}

/** The state of a milestone by its group: in progress, not started, complete (ok), closed (quiet). */
export function milestoneState(group: "progress" | "notstarted" | "complete" | "closed"): StateKey {
  if (group === "progress") return "in-progress";
  if (group === "notstarted") return "not-started";
  return group === "complete" ? "ok" : "quiet";
}

/** What a badge says aloud and on hover: "3 lit candles". Null for a count of zero: a badge of zero is not drawn. */
export function badgeText(count: number, words: string): string | null {
  return count <= 0 ? null : `${String(count)} ${words}`;
}
