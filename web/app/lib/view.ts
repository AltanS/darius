/**
 * What the pages show, derived from the status. The rule behind every
 * helper: show what the operator acts on, hide the rest. darius runs only
 * rituals with a mode other than `off`; the imported rituals of the legacy
 * tracker are tracked by hand, so they stay out of the main views, and so
 * do the runs `darius import` copied over.
 */

import type { Acknowledgement, MdBlock, MdLine, MdSpan, ProjectStatus, RitualRow, RunDetail, RunRow, VigilFailKind, VigilRow } from "../../../src/web/api.ts";
import { ackCommand, hostDate, momentText, relativeDate, relativeTime, roughDuration, runNowCommand, shortDate, zonedMoment } from "./format.ts";
import { isUnattended, itemKind, itemManual, type Kind } from "./kind.ts";
import { runWord } from "./state-words.ts";
import type { Badge, Tone } from "./tone.ts";

export { isUnattended };

/** A djinn: a ritual darius runs that follows a repo skill. */
export function isDjinn(ritual: RitualRow): boolean {
  return isUnattended(ritual) && ritual.skill !== null;
}

/** A scheduled check: a ritual darius runs without a skill (a selftest heartbeat, say). */
export function isScheduledCheck(ritual: RitualRow): boolean {
  return isUnattended(ritual) && ritual.skill === null;
}

/** Runs that `darius import` copied from the legacy tracker: history, not activity. */
export function isImported(run: RunRow): boolean {
  return run.who === "import";
}

/** A run with the project and the human name of its item. */
export interface ActivityRun extends RunRow {
  project: string;
  /** The ritual title, or the item slug when the item is unknown. */
  label: string;
  /** The ritual or vigil slug. */
  slug: string;
  /** What the item is: a ritual or a vigil. */
  kind: Kind;
  /** A ritual darius never starts (mode off): it reads "manual ritual" with the hand icon. */
  manual: boolean;
}

export function itemSlug(item: string): string {
  return item.split("/")[1] ?? item;
}

/** The human name of an item (`ritual/<slug>` or `vigil/<slug>`) in a project, or its slug. */
export function itemLabel(project: ProjectStatus | undefined, item: string): string {
  const [kind = "", slug = item] = item.split("/");
  const found = kind === "vigil" ? project?.vigils.find((vigil) => vigil.slug === slug) : project?.rituals.find((ritual) => ritual.slug === slug);
  return found?.title ?? slug;
}

/** One run of a project with its label, kind and manual mark. `project` is the status of the project, when this host has it. */
export function activityRun(name: string, project: ProjectStatus | undefined, run: RunRow): ActivityRun {
  return Object.assign({}, run, { project: name, slug: itemSlug(run.item), label: itemLabel(project, run.item), kind: itemKind(run.item), manual: itemManual(run.item, project?.rituals.find((ritual) => ritual.slug === itemSlug(run.item))) });
}

/** The runs of these projects, newest first, each with a readable label. */
export function activity(projects: readonly ProjectStatus[], opts: { withImported: boolean }): ActivityRun[] {
  return projects
    .flatMap((project) => project.runs.filter((run) => opts.withImported || !isImported(run)).map((run) => activityRun(project.name, project, run)))
    .toSorted((left, right) => right.startedAt.localeCompare(left.startedAt));
}

/**
 * The runs that wait for an answer (0.143.0), as `project/run`: a held run
 * with the questions of its newest hold, and a complete run whose question
 * nobody answered (`asksYou`). The machine lists say "waits for your answer"
 * for both, from this one map.
 */
export function openAsks(projects: readonly ProjectStatus[]): Map<string, { questions: number; at: string }> {
  const asks = new Map<string, { questions: number; at: string }>();
  for (const project of projects) {
    const runs = project.runs.map((run) => Object.assign({ project: project.name }, run));
    for (const run of runs) {
      if (run.phase === "held") asks.set(`${project.name}/${run.run}`, { questions: Math.max(1, run.questions.length - (run.holdFrom ?? 0)), at: run.startedAt });
      if (asksYou(run, runs)) asks.set(`${project.name}/${run.run}`, { questions: run.result?.questions ?? 1, at: run.endedAt ?? run.startedAt });
    }
  }
  return asks;
}

/** A run row that may name its project (an activity run does). Runs of two projects never replace each other. */
type SiblingRun = RunRow & { project?: string | undefined };

/** A newer run of the same ritual in the same project that closed complete: it replaces this run's questions. */
function supersededBy(run: SiblingRun, other: SiblingRun): boolean {
  return other.item === run.item && other.project === run.project && other.run !== run.run && other.phase === "closed" && other.outcome === "complete" && other.startedAt.localeCompare(run.startedAt) > 0;
}

/**
 * A complete run whose result asks the operator something (0.22.0), and
 * nobody answered yet: it waits for `darius run ack --note`, like a held run
 * waits for an answer. It stops asking once a newer run of the same ritual
 * (a follow-up counts) closed complete, since that run answers it. `runs` are
 * the runs to look through: the same project's, or any list that holds them.
 */
export function asksYou(run: SiblingRun, runs: readonly SiblingRun[]): boolean {
  return isOpenAsk(run) && !runs.some((other) => supersededBy(run, other));
}

// --- open asks, newest card and the earlier ones (0.80.0) ------------------------------------

/** A complete run that asked questions and nobody answered or dismissed. A newer run may have replaced it (`asksYou`), and it stays open until someone does. */
export function isOpenAsk(run: RunRow): boolean {
  return run.phase === "closed" && run.outcome === "complete" && (run.result?.questions ?? 0) > 0 && run.acknowledged === null;
}

/** At most this many earlier asks show under the main card; the bulk dismissal acts on those shown, never on more. */
export const EARLIER_MAX = 10;

/** The open asks of one ritual: the newest is the card, the older ones fold under it. */
export interface AskStack<T extends SiblingRun> {
  main: T;
  /** Older open asks, newest first, at most EARLIER_MAX. */
  earlier: T[];
}

/**
 * The open asks per item, newest first. The main card is the newest open
 * ask: the newest run when it asks, else the newest older run that still
 * has an open ask, so nothing open is hidden. Runs of two projects never
 * mix. The order of the stacks is the order of their main runs in `runs`.
 */
export function askStacks<T extends SiblingRun>(runs: readonly T[]): Array<AskStack<T>> {
  const groups = new Map<string, T[]>();
  for (const run of runs) {
    if (!isOpenAsk(run)) continue;
    const key = `${run.project ?? ""}\u0000${run.item}`;
    groups.set(key, [...(groups.get(key) ?? []), run]);
  }
  return [...groups.values()].flatMap((group) => {
    const [main, ...older] = group.toSorted((left, right) => right.startedAt.localeCompare(left.startedAt));
    return main === undefined ? [] : [{ main, earlier: older.slice(0, EARLIER_MAX) }];
  });
}

/** What the confirm box of "Dismiss all earlier asks" says, with the number of asks the page shows. */
export function dismissAllText(count: number): string {
  return `Dismiss ${count} earlier ask${count === 1 ? "" : "s"}? This cannot be undone.`;
}

/** The fold's summary: "1 earlier ask", "4 earlier asks". */
export function earlierText(count: number): string {
  return `${count} earlier ask${count === 1 ? "" : "s"}`;
}

/**
 * When an answer takes effect: the next scheduled run of the ritual, in the
 * ritual's zone; "on demand" for a ritual with no cadence or one darius
 * never starts (mode off); "due now" when the time has passed.
 */
export function nextRunText(ritual: RitualRow | undefined, host: { now: number; today: string; offset: number }): string {
  if (ritual === undefined || ritual.cadence === null || ritual.mode === "off" || ritual.nextDueAt === null) return "on demand";
  if (Date.parse(ritual.nextDueAt) <= host.now) return "due now";
  return zonedMoment(ritual.nextDueAt, ritual.zone, host);
}

/** How a run ended, in words and a tone (the table in `state-words.ts`). `runs` are as for `asksYou`. */
export function runState(run: SiblingRun, runs: readonly SiblingRun[]): Badge {
  return runWord(run, asksYou(run, runs));
}

// --- stuck runs ------------------------------------------------------------------------

/** darius stops a run after this many minutes by default (DEFAULT_RUN_TIMEOUT_MS in src/runner/run-due.ts). */
export const RUN_TIMEOUT_MINUTES = 20;

/** A run still open after this long has outlived the timeout by far: it may be stuck. */
const STUCK_AFTER_MS = 2 * 60 * 60_000;

/**
 * How long a running run has run, in words, when that is past the stuck
 * limit; null otherwise. Measured against the status time, not the browser
 * clock, so server and client render the same text.
 */
export function stuckFor(run: RunRow, generatedAt: string): string | null {
  if (run.phase !== "running") return null;
  const size = Date.parse(generatedAt) - Date.parse(run.startedAt);
  if (Number.isNaN(size) || size < STUCK_AFTER_MS) return null;
  return roughDuration(size);
}

/** The warning line for a stuck run. */
export function stuckText(runningFor: string): string {
  return `Running for ${runningFor}. Runs stop after ${RUN_TIMEOUT_MINUTES} min, so this one may be stuck.`;
}

// --- vigils and questions -----------------------------------------------------------

/** What a vigil waits for, in words: "due in 3 d", "waits for: the first batch", or both. */
export function vigilWaits(vigil: VigilRow, today: string): string[] {
  return [vigil.due === null ? null : `due ${relativeDate(vigil.due, today)}`, vigil.until === null ? null : `waits for: ${vigil.until}`].filter((part) => part !== null);
}

/** Why a vigil is flagged, in one line: "step 1 failed, exit 1, 06:31". Without the evidence on this host it is "last check failed"; null when no check was judged. */
export function vigilFailureText(vigil: VigilRow, today: string, offset: number): string | null {
  const { lastFailure } = vigil;
  if (lastFailure === null) return vigil.lastOutcome === null ? null : `last check ${vigil.lastOutcome}`;
  const step = `step ${lastFailure.index} ${lastFailure.outcome === "timeout" ? "timed out" : "failed"}`;
  return [step, lastFailure.exit === null ? null : `exit ${lastFailure.exit}`, momentText(lastFailure.at, today, offset)].filter((part) => part !== null).join(", ");
}

/** Why "Check now" is off for a vigil: it is only in the legacy tracker, closed or paused. Null when a check can start. */
export function checkBlocked(vigil: VigilRow): string | null {
  if (vigil.legacy === true) return "This vigil is only in the old .tracker folder. darius checks only the vigils in its store.";
  if (vigil.state === "closed") return "This vigil is closed. There is nothing to check.";
  if (vigil.paused) return "This vigil is paused. Resume it to check it.";
  return null;
}

/** What a failure kind means, for the failure block of the vigil page. */
export function failKindText(kind: VigilFailKind): string {
  if (kind === "pending") return "Pending: the check failed the way it does while the event is still ahead.";
  if (kind === "broken") return "Check broken: the check itself failed, or gave a result it does not expect.";
  return "A check failed: the command ran and did not meet its expected result.";
}

/** The questions that wait for the operator: a held run's (one without a question counts as one), and a result's nobody answered. */
export function questionCount(runs: readonly RunRow[]): number {
  const held = runs.filter((run) => run.phase === "held").reduce((sum, run) => sum + Math.max(run.questions.length, 1), 0);
  return runs.filter((run) => asksYou(run, runs)).reduce((sum, run) => sum + (run.result?.questions ?? 0), held);
}

/** "2 questions wait for you". */
export function questionsText(count: number): string {
  return `${count} question${count === 1 ? "" : "s"} wait${count === 1 ? "s" : ""} for you`;
}

/** "every day", "every 7 days", "every week"; null without a cadence. */
export function cadenceText(cadence: string | null): string | null {
  if (cadence === null) return null;
  const match = /^(\d+)\s*([hdwm])$/u.exec(cadence.trim());
  if (match === null) return `every ${cadence}`;
  const count = Number(match[1]);
  const unit = { h: "hour", d: "day", w: "week", m: "month" }[match[2] ?? "d"] ?? "day";
  return count === 1 ? `every ${unit}` : `every ${count} ${unit}s`;
}

/** The source line of a ritual page: where the definition lives, and when it was last read. Null for a store ritual. Same facts as `darius ritual show`. */
export function sourceText(ritual: RitualRow, now: number): string | null {
  if (ritual.source === "unmanaged") return "Not in .darius.toml. This ritual never runs unattended.";
  if (ritual.source !== "repo") return null;
  const commit = ritual.defCommit === null ? "no commit" : `commit ${ritual.defCommit}`;
  const host = ritual.defHost === null ? "" : `, machine ${ritual.defHost}`;
  const age = ritual.defAt === null ? "" : `, ${relativeTime(ritual.defAt, now)}`;
  const dirty = ritual.defDirty ? " (uncommitted changes)" : "";
  return `Defined in .darius.toml at ${commit}${host}${age}${dirty}`;
}

/** "07:00 Europe/Berlin", or null for a ritual with no time of day. */
export function atText(ritual: RitualRow): string | null {
  if (ritual.at === null) return null;
  return ritual.zone === null ? ritual.at : `${ritual.at} ${ritual.zone}`;
}

// --- failed runs: what happens next ------------------------------------------------------

/** The host's date and UTC offset, for clock times that read the same on the server and in the browser. */
export interface HostClock {
  today: string;
  offset: number;
}

/** "Acknowledged by owner at 09:12: known outage." Store text, shown as text. */
export function ackText(ack: Acknowledgement, clock: HostClock): string {
  const lead = `Acknowledged by ${ack.who} at ${momentText(ack.at, clock.today, clock.offset)}`;
  if (ack.note === null || ack.note.trim() === "") return `${lead}.`;
  const note = ack.note.trim();
  return /[.!?]$/u.test(note) ? `${lead}: ${note}` : `${lead}: ${note}.`;
}

/** "Answered by owner at 09:12: yes, delete them." The decision on a result's questions, from the acknowledgement. */
export function decisionText(ack: Acknowledgement, clock: HostClock): string {
  const lead = `Answered by ${ack.who} at ${momentText(ack.at, clock.today, clock.offset)}`;
  if (ack.note === null || ack.note.trim() === "") return `${lead}, without a note.`;
  const note = ack.note.trim();
  return /[.!?]$/u.test(note) ? `${lead}: ${note}` : `${lead}: ${note}.`;
}

/** A ritual run that failed or was abandoned. */
export interface Failure {
  project: string;
  slug: string;
  run: string;
  /** "failed" or "abandoned". */
  outcome: string;
  /** The host date the run ended, YYYY-MM-DD. */
  endedOn: string;
  acknowledged: Acknowledgement | null;
}

/** The "What happens next" card: the two commands, or who saw the failure. */
export type NextStep = { kind: "open"; tone: Tone; text: string; runNow: string; ack: string; project: string; run: string } | { kind: "seen"; text: string };

export function nextStep(failure: Failure, clock: HostClock): NextStep {
  if (failure.acknowledged !== null) return { kind: "seen", text: ackText(failure.acknowledged, clock) };
  const failed = failure.outcome === "failed";
  const verb = failed ? "failed" : "was abandoned";
  const text =
    failure.endedOn === clock.today
      ? `This run ${verb}. darius does not retry it today. The timer starts the ritual again when it is next due, tomorrow for a daily ritual.`
      : `This run ${verb} on ${shortDate(failure.endedOn)}. The timer starts the ritual again when it is next due.`;
  return { kind: "open", tone: failed ? "bad" : "idle", text, runNow: runNowCommand(failure.slug, failure.project), ack: ackCommand(failure.run, failure.project), project: failure.project, run: failure.run };
}

/** The failure a run page shows a next step for: a closed ritual run that failed or was abandoned; null for any other run. */
export function runFailure(project: string, run: RunRow, offset: number): Failure | null {
  const { phase, outcome, item } = run;
  if (phase !== "closed" || (outcome !== "failed" && outcome !== "abandoned") || !item.startsWith("ritual/")) return null;
  return { project, slug: itemSlug(item), run: run.run, outcome, endedOn: hostDate(run.endedAt ?? run.startedAt, offset), acknowledged: run.acknowledged };
}

/** The failure a ritual page shows a next step for: its run that failed today; null when none did. */
export function ritualFailure(project: string, ritual: RitualRow, runs: readonly RunRow[], today: string): Failure | null {
  const failed = ritual.failedToday;
  if (failed === null) return null;
  const outcome = runs.find((run) => run.run === failed.run)?.outcome ?? "failed";
  return { project, slug: ritual.slug, run: failed.run, outcome, endedOn: today, acknowledged: failed.acknowledged };
}

// --- report excerpts -------------------------------------------------------------------

function lineText(line: MdLine): string {
  return line.map((span) => span.text).join("");
}

/** The first heading of a report, as plain text. */
export interface Excerpt {
  headline: string | null;
  /** The first paragraph or list after the headline, at most three list items. */
  blocks: MdBlock[];
}

const EXCERPT_ITEMS = 3;
/** The most characters an excerpt shows: about four lines on a phone. */
const EXCERPT_CHARS = 200;

interface ClippedLine {
  line: MdLine;
  used: number;
  clipped: boolean;
}

interface ClippedBlock {
  block: MdBlock;
  used: number;
}

/** The spans of a line that fit in `budget` characters, cut at a word boundary. */
function clipLine(line: MdLine, budget: number): ClippedLine {
  const kept: MdSpan[] = [];
  let used = 0;
  for (const span of line) {
    if (used + span.text.length <= budget) {
      kept.push(span);
      used += span.text.length;
      continue;
    }
    const room = budget - used;
    // One character past the room tells whether the last word ends there; a word never breaks.
    const head = span.text.slice(0, room + 1);
    const cut = span.kind === "code" || !/\s/u.test(head) ? "" : head.replace(/\s+\S*$/u, "").replace(/[\s,;:.(-]+$/u, "");
    if (cut !== "") kept.push({ kind: span.kind, text: cut });
    kept.push({ kind: "text", text: "…" });
    return { line: kept, used: budget, clipped: true };
  }
  return { line: kept, used, clipped: false };
}

/** A paragraph or list clipped to `budget` characters. */
function clipBlock(block: MdBlock, budget: number): ClippedBlock {
  if (block.kind !== "paragraph" && block.kind !== "list") return { block, used: 0 };
  const source = block.kind === "paragraph" ? block.lines : block.items;
  const lines: MdLine[] = [];
  let used = 0;
  for (const line of source) {
    if (used >= budget) break;
    const clip = clipLine(line, budget - used);
    lines.push(clip.line);
    used += clip.used;
    if (clip.clipped) break;
  }
  return { block: block.kind === "paragraph" ? { ...block, lines } : { ...block, items: lines }, used };
}

/** The first heading and paragraph of a report, the paragraph cut to `chars` characters. */
export function excerpt(findings: readonly MdBlock[] | null, chars: number = EXCERPT_CHARS): Excerpt | null {
  if (findings === null || findings.length === 0) return null;
  const first = findings[0];
  const headline = first?.kind === "heading" ? lineText(first.content) : null;
  const rest = headline === null ? findings : findings.slice(1);
  const blocks: MdBlock[] = [];
  for (const block of rest) {
    if (block.kind === "heading") {
      if (blocks.length > 0) break;
      continue;
    }
    if (block.kind === "list") blocks.push(clipBlock({ ...block, items: block.items.slice(0, EXCERPT_ITEMS) }, chars).block);
    else if (block.kind === "paragraph") blocks.push(clipBlock(block, chars).block);
    if (blocks.length >= 1) break;
  }
  return { headline, blocks };
}

/** The report of a run, when it has one. */
export function reportExcerpt(detail: RunDetail | null): Excerpt | null {
  return detail === null ? null : excerpt(detail.findings);
}
