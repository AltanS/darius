/**
 * The Overview, "the command board": one read of the status, across all
 * workspaces or for one (`HomeScope`), that answers the operator's questions in the order they matter.
 * Does anything need me (the headline sentence and the Needs you
 * cards)? What runs now (the Now rows)? What is coming (Coming up, one
 * time-ordered list of every active ritual and every dated vigil, and Waiting
 * on an event, the vigils without a date; both built by `lib/agenda.ts`, which
 * the Rituals and Vigils sections draw; the Overview links there)? What happened lately (the Done lately
 * rows)? Is darius itself healthy (one quiet line: Timer, Sync, last ritual
 * run)? Every value here comes from the status. The Next line is the calm end
 * of the headline sentence.
 *
 * Three filters keep noise off the page. Only djinns (rituals darius runs
 * that follow a repo skill) get a line. Imported and acceptance runs never
 * show. The projects that test darius itself shrink to one line in the host line of Places, and
 * their flagged vigils never count as "needs you".
 *
 * The headline counts things that need a person: held runs, runs whose result
 * asks a question, unacknowledged failures, stuck runs, flagged vigils, lit
 * candles and unreadable projects. `needCounts` gives the same number per
 * project and in total, so the Places counts and the headline cannot drift
 * apart (0.145.0: the headline is built from the same parts, `needHeadline`).
 *
 * A failed run that a person acknowledged (`darius run ack`) needs nobody
 * any more: it leaves Needs you and shows as a plain Done lately card with
 * the acknowledgement, so the headline stops counting it, and its row in
 * Coming up says "Failed, acknowledged" in grey.
 *
 * A complete run whose result asks the operator something (0.22.0) is an
 * "Asks you" card, like a held run, until someone answers it in the card or
 * with `darius run ack --answer`. Then it is a plain Done lately card with the
 * decision. Since 0.80.0 the card is the newest open ask of the ritual, and
 * older open asks fold under it.
 */

import type { ActivityEntry, CandleRow, HostStatus, KeyNeed, MdBlock, PendingStart, ProjectActivityEntry, ProjectStatus, ResultQuestion, RitualRow, RunDetail, RunRow, VigilRow, WorkspaceIcon } from "../../../src/web/api.ts";
import { buildAgenda, nextLine, vigilsDue, type Agenda, type NextLine } from "./agenda.ts";
import { startingCheck } from "./check-poll.ts";
import { answerCommand, clockTime, decideCommand, duration, hostDate, relativeDate, roughDuration, shortDate, shortRun } from "./format.ts";
import { seenText as candleSeenText, statusBadge, worstFirst } from "./candles.ts";
import type { HeadlinePart } from "./headline.ts";
import { needItems } from "./look.ts";
import { href, type Target } from "./paths.ts";
import { isManual, type Kind } from "./kind.ts";
import { answerBefore, pendingText, readerOf, readsAnswers, receiptText, type ReceiptFacts } from "./receipt.ts";
import { ASKS_YOU, CHECKING, datePhrase, FLAGGED, NOT_STARTED, RUNNING, STARTING, vigilWord, WAITING_FOR_YOU } from "./state-words.ts";
import type { StateKey } from "./state-marks.ts";
import { outcomeTone, type Badge, type Tone } from "./tone.ts";
import { ackText, activity, askStacks, asksYou, decisionText, excerpt, isDjinn, nextRunText, runState, stuckFor, stuckText, checkBlocked, vigilFailureText, type ActivityRun, type AskStack, type Excerpt } from "./view.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** A sync older than this shows in the overdue colour. */
const SYNC_STALE_MS = 2 * HOUR;

/** Report excerpts of a failed card: the characters sent, and the size past which the last line fades out. Done lately rows carry no excerpt. */
const NEED_CHARS = 480;
const NEED_FADE = 260;

/** Done lately shows this many rows, one line each. The Activity place has the rest. */
export const DONE_ROWS = 8;

/** The project that tests darius itself (`darius selftest`). A project named `darius` is a real project, not a test. */
const SELFTEST_PROJECTS: ReadonlySet<string> = new Set(["darius-selftest"]);

export function isSelftest(project: string): boolean {
  return SELFTEST_PROJECTS.has(project);
}

/** Runs home never shows: copies from the legacy tracker and install proofs. */
function isNoise(run: RunRow): boolean {
  return run.who === "import" || run.who === "acceptance";
}

/** How a piece of text is coloured: a state tone, the muted label colour, or plain text. */
export type Ink = Tone | "mute" | "plain";

export interface Piece {
  text: string;
  ink: Ink;
}

export interface Action {
  text: string;
  href: string;
}

export interface Question {
  text: string;
  command: string;
}

/** One older open ask of the same ritual, to fold under the main card (0.80.0). */
export interface EarlierRun {
  run: string;
  /** "12 h ago" or "27 Sep". */
  when: string;
  summary: string | null;
  questions: ResultQuestion[];
}

/**
 * The questions of a result and what the answer form needs (0.80.0): the run
 * to answer, when the answer takes effect, whether "Send and run now" is
 * offered, the command for a terminal, and the older open asks of the ritual.
 */
export interface Ask {
  questions: ResultQuestion[];
  command: string;
  project: string;
  run: string;
  /** "Fri 16 Oct 09:00 Europe/Berlin", "on demand" or "due now". */
  nextRun: string;
  canRunNow: boolean;
  earlier: EarlierRun[];
}

/** The run an Acknowledge button names (a failed or abandoned run). */
export interface AckTarget {
  project: string;
  run: string;
}

export type CardKind = "candle" | "held" | "asks" | "failed" | "stuck" | "flagged" | "unreadable" | "key" | "done";

/** One card in the main column: a thing that needs the operator, or a djinn that completed last night. */
export interface Card {
  id: string;
  kind: CardKind;
  /** The workspace the card is about. */
  project: string;
  /** The one sentence of the Needs you row (0.145.0): what happened and why it needs you, in plain words; empty on a Done lately card. */
  sentence: string;
  /** What the card is about: a ritual or a vigil. Null for a project that cannot be read. */
  item: Kind | null;
  /** The ritual is done by hand (mode off): it reads "manual ritual" with the hand icon. */
  manual: boolean;
  /** The colour of the left border; null for a plain card. */
  edge: Tone | null;
  word: Piece;
  /** A line under the status word: when, or how long stuck. */
  side: Piece | null;
  title: string;
  href: string;
  /** The pieces of the meta line: project, who, how long. */
  meta: string[];
  meta2: string | null;
  questions: Question[];
  /** Set on a held card (0.80.0): the run whose current hold the answer form asks. */
  held: { project: string; row: RunRow } | null;
  /** Set on an "Asks you" card. */
  ask: Ask | null;
  /** The run the Acknowledge button acknowledges (0.68.0): a failed card; null on any other card. An "Asks you" card has the answer form in `ask` instead (0.80.0). */
  ack: AckTarget | null;
  report: Excerpt | null;
  /** True when the report excerpt runs past its lines, so its end fades out. */
  fades: boolean;
  error: string | null;
  actions: Action[];
  /** Set on a flagged vigil's card (0.95.0): "Check now" and the check that runs now. Null on any other card. */
  check: CardCheck | null;
  /** Set on a lit candle's card (0.112.0): the candle, for its severity and its Answer and Accept buttons. Null on any other card. */
  candle: CandleRow | null;
}

/** What a card needs to offer "Check now" for its vigil. */
export interface CardCheck {
  project: string;
  slug: string;
  /** Why a check cannot start (paused, closed); null when it can. */
  blocked: string | null;
  /** The check of the vigil that the web asked for and that has not started a sweep yet. */
  pending: PendingStart | null;
  /** The newest sweep that was no skip: its time and outcome, for the cooldown and the line "Checked 07:24: still failing." Null before the first sweep. */
  latest: { at: string; outcome: string | null } | null;
}

/** One count of the calm line under Needs you (0.145.0): what is going on and is not a problem. Each one is a link to what it counts. */
export interface CalmPart {
  key: "running" | "late" | "today" | "vigils" | "findings";
  /** The words after the count: "running", "late", "due today", "vigils due", "open findings". */
  label: string;
  count: number;
  /** A `#block` on this page or a path to a section. */
  href: string;
}

/** A run that runs now, for the Now rows. */
export interface NowRun {
  id: string;
  title: string;
  project: string;
  href: string;
  startedAt: string;
  who: string;
  kind: Kind;
  manual: boolean;
  /** A line under the row: "follow-up of 8SXQ2ABC" or "after your answer", with the run it points to (0.90.0). */
  note: { text: string; href: string } | null;
}

export interface Home {
  /** The first item that is not late, for the Next line; null when nothing is dated. */
  next: NextLine | null;
  /** What the need-you count of the scope is made of, summed over its workspaces: the parts of the headline, which add up to `needTotal`. */
  needParts: NeedPart[];
  /** The things that need the operator in the scope: the same number as the badges of Places. */
  needTotal: number;
  /** The calm counts under Needs you: running, late, due today, vigils due, open findings. Only the ones above zero. */
  calm: CalmPart[];
  /** The runs that run now and are not stuck (a stuck run has its card in Needs you). */
  now: NowRun[];
  /** The starts the web asked for that wait for their run: a check or a run that has not begun. */
  starting: NowStart[];
  needs: Card[];
  /** Done lately (0.90.0): what finished and what the operator decided in the last day, newest first, refused starts on top. At most `DONE_ROWS`. */
  doneLately: DoneRow[];
  /** Coming up and Waiting on an event: the same agenda the project page draws. */
  agenda: Agenda;
  /** "Timer ok, last run 6 min ago. Synced 2 min ago. Last ritual run 18 h ago, complete." in parts; the page marks a late or bad part with a state mark. */
  health: Piece[];
}

type ReadRun = (project: string, run: string) => RunDetail | null;

// --- words ---------------------------------------------------------------------------------

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function byText(who: string): string {
  return who === "timer" ? "by timer" : `by ${who}`;
}

interface Clock {
  now: number;
  today: string;
  offset: number;
}

/** "12 h ago" within a day, otherwise "27 Sep". */
function when(clock: Clock, iso: string): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return iso;
  const size = clock.now - at;
  if (size >= DAY) return shortDate(hostDate(iso, clock.offset));
  if (size < 60_000) return "just now";
  return `${roughDuration(size)} ago`;
}

/** "12 h ago" or "on 27 Sep", to follow a verb. */
function whenPhrase(clock: Clock, iso: string): string {
  const text = when(clock, iso);
  return /\d{1,2} [A-Z][a-z]{2}$/u.test(text) ? `on ${text}` : text;
}

/** "today 00:05" or "28 Sep 23:42". */
function startedText(clock: Clock, iso: string): string {
  const date = hostDate(iso, clock.offset);
  const day = date === clock.today ? "today" : shortDate(date);
  return `${day} ${clockTime(iso, clock.offset)}`;
}

function blocksSize(blocks: readonly MdBlock[]): number {
  return blocks.reduce((sum, block) => {
    if (block.kind === "paragraph") return sum + block.lines.flat().reduce((size, span) => size + span.text.length, 0);
    if (block.kind === "list") return sum + block.items.flat().reduce((size, span) => size + span.text.length, 0) + block.items.length * 40;
    return sum;
  }, 0);
}

// --- djinns --------------------------------------------------------------------------------

interface DjinnState {
  project: string;
  ritual: RitualRow;
  last: ActivityRun | null;
  /** The ritual's runs, newest first; `last` is the first. */
  own: ActivityRun[];
  /** Due since a day or more, not started today, nothing open: the timer did not start it. */
  missed: boolean;
}

function djinnState(clock: Clock, project: string, ritual: RitualRow, runs: readonly ActivityRun[]): DjinnState {
  const own = runs.filter((run) => run.project === project && run.item === `ritual/${ritual.slug}`);
  const last = own[0] ?? null;
  const waiting = ritual.heldRun !== null || ritual.openRun !== null;
  const ranToday = own.some((run) => hostDate(run.startedAt, clock.offset) === clock.today);
  const missed = ritual.isDue && ritual.overdueDays >= 1 && !waiting && !ranToday;
  return { project, ritual, last, own, missed };
}

// --- cards ---------------------------------------------------------------------------------

function blank(id: string, kind: CardKind, item: Kind | null, manual = false): Card {
  return { id, kind, project: "", sentence: "", item, manual, edge: null, word: { text: "", ink: "plain" }, side: null, title: "", href: "", meta: [], meta2: null, questions: [], held: null, ask: null, ack: null, report: null, fades: false, error: null, actions: [], check: null, candle: null };
}

function historyHref(run: ActivityRun): string {
  return run.item.startsWith("vigil/") ? href({ to: "vigil", ws: run.project, slug: run.slug }) : href({ to: "ritual", ws: run.project, slug: run.slug });
}

/** A short number from a text, for an element id: a candle key is free text and may hold spaces or colons. */
function shortHash(text: string): string {
  let hash = 5381;
  for (const char of text) hash = ((hash * 33) ^ (char.codePointAt(0) ?? 0)) >>> 0;
  return hash.toString(36);
}

/** The anchor of a candle's card: the strip's "candles" count links to the first one. */
export function candleCardId(row: Pick<CandleRow, "project" | "key">): string {
  return `candle-${shortHash(`${row.project}/${row.key}`)}`;
}

/** A lit candle in Needs you (0.112.0): it comes first, with its severity, where it is, how often it was seen and the two buttons. */
function candleCard(clock: Clock, row: CandleRow): Card {
  const target = href({ to: "candle", ws: row.project, key: row.key });
  const badge = statusBadge(row.status);
  return {
    ...blank(candleCardId(row), "candle", null),
    project: row.project,
    sentence: `Lit ${whenPhrase(clock, row.firstSeen.at)}${[row.target ?? null, candleSeenText(row.reports)].filter((part) => part !== null).map((part, index) => `${index === 0 ? ": " : ", "}${part}`).join("")}.`,
    edge: "wait",
    word: { text: badge.label, ink: badge.tone },
    side: { text: when(clock, row.firstSeen.at), ink: "plain" },
    title: row.title,
    href: target,
    meta: [row.project, row.target ?? null, candleSeenText(row.reports)].filter((part) => part !== null),
    candle: row,
    actions: [{ text: "Open the candle", href: target }],
  };
}

function heldCard(clock: Clock, run: ActivityRun): Card {
  return {
    ...blank(`held-${run.run}`, "held", run.kind, run.manual),
    project: run.project,
    sentence: run.questions.length === 0 ? `It stopped ${whenPhrase(clock, run.startedAt)} and waits for your answer, but it has no question. Resume or close it from the command line.` : `It stopped to ask you ${plural(run.questions.length, "question")} ${whenPhrase(clock, run.startedAt)}.`,
    edge: "wait",
    word: { text: WAITING_FOR_YOU.label, ink: WAITING_FOR_YOU.tone },
    side: { text: when(clock, run.startedAt), ink: "plain" },
    title: run.label,
    href: href({ to: "run", ws: run.project, run: run.run }),
    meta: [run.project, byText(run.who), run.questions.length === 0 ? null : plural(run.questions.length, "question")].filter((part) => part !== null),
    questions: run.questions.map((text, index) => ({ text, command: answerCommand(run.run, index + 1, run.project) })),
    held: run.questions.length > (run.holdFrom ?? 0) ? { project: run.project, row: run } : null,
    actions: [{ text: "History", href: historyHref(run) }],
  };
}

/**
 * A complete run whose result asks the operator something: its questions,
 * the answer form's facts and the older open asks of the same ritual
 * (0.80.0). The main run is the newest open ask, which is not always the
 * newest run: a later run that asked nothing leaves the older ask open.
 */
function asksCard(clock: Clock, readRun: ReadRun, stack: AskStack<ActivityRun>, ritual: RitualRow | undefined): Card {
  const run = stack.main;
  const count = run.result?.questions ?? 0;
  const result = readRun(run.project, run.run)?.result ?? null;
  const earlier = stack.earlier.map((older): EarlierRun => {
    const detail = readRun(older.project, older.run)?.result ?? null;
    return { run: older.run, when: when(clock, older.endedAt ?? older.startedAt), summary: detail === null ? null : detail.summary, questions: detail === null ? [] : detail.questions };
  });
  return {
    ...blank(`asks-${run.run}`, "asks", run.kind, run.manual),
    project: run.project,
    sentence: `It finished ${whenPhrase(clock, run.endedAt ?? run.startedAt)} and asks you ${plural(count, "question")}.`,
    edge: "wait",
    word: { text: ASKS_YOU.label, ink: ASKS_YOU.tone },
    side: { text: when(clock, run.endedAt ?? run.startedAt), ink: "plain" },
    title: run.label,
    href: href({ to: "run", ws: run.project, run: run.run }),
    meta: [run.project, byText(run.who), plural(count, "question")],
    meta2: result === null ? null : result.summary,
    ask: { questions: result === null ? [] : result.questions, command: decideCommand(run.run, run.project), project: run.project, run: run.run, nextRun: nextRunText(ritual, clock), canRunNow: run.kind === "ritual", earlier },
    actions: [
      { text: "Open the run", href: href({ to: "run", ws: run.project, run: run.run }) },
      { text: "History", href: historyHref(run) },
    ],
  };
}

interface ReportCard {
  report: Excerpt | null;
  fades: boolean;
}

function reportOf(readRun: ReadRun, run: ActivityRun, chars: number, fade: number): ReportCard {
  if (run.findingsSha === null) return { report: null, fades: false };
  const report = excerpt(readRun(run.project, run.run)?.findings ?? null, chars);
  return { report, fades: report !== null && blocksSize(report.blocks) > fade };
}

function tookText(run: RunRow): string | null {
  return run.endedAt === null ? null : `took ${duration(run.startedAt, run.endedAt)}`;
}

/** A failed run nobody acknowledged yet: it needs the operator. */
function isOpenFailure(run: RunRow): boolean {
  return run.phase === "closed" && outcomeTone(run.outcome) === "bad" && run.acknowledged === null;
}

/** A run for the Done lately cards: it completed and asks nothing open, or it failed and a person acknowledged it. */
function isDone(run: RunRow, runs: readonly RunRow[]): boolean {
  if (asksYou(run, runs)) return false;
  return run.phase === "closed" && (run.outcome === "complete" || (outcomeTone(run.outcome) === "bad" && run.acknowledged !== null));
}

/** Who acknowledged a run: the decision on a result's questions, or who saw a failure. */
function seenText(run: RunRow, clock: Clock): string | null {
  const seen = run.acknowledged;
  if (seen === null) return null;
  return (run.result?.questions ?? 0) > 0 ? decisionText(seen, clock) : ackText(seen, clock);
}

function finishedCard(clock: Clock, readRun: ReadRun, state: DjinnState, run: ActivityRun): Card {
  const failed = isOpenFailure(run);
  const badge = runState(run, state.own);
  // A done row is one line: no excerpt, so the payload stays small.
  const report: ReportCard = failed ? reportOf(readRun, run, NEED_CHARS, NEED_FADE) : { report: null, fades: false };
  // An acknowledged failure is a plain card: runState() makes its word grey, and the acknowledgement says who saw it.
  return {
    ...blank(`${failed ? "failed" : "done"}-${state.project}-${state.ritual.slug}`, failed ? "failed" : "done", "ritual", isManual(state.ritual)),
    project: state.project,
    sentence: failed ? `Its last run ${badge.label.toLowerCase()} ${whenPhrase(clock, run.startedAt)}${tookText(run) === null ? "" : `, ${tookText(run) ?? ""}`}.` : "",
    edge: failed ? "bad" : null,
    word: { text: badge.label, ink: badge.tone },
    side: { text: when(clock, run.startedAt), ink: "plain" },
    title: state.ritual.title,
    href: href({ to: "run", ws: run.project, run: run.run }),
    meta: [state.project, byText(run.who), tookText(run)].filter((part) => part !== null),
    meta2: seenText(run, clock),
    // `darius run ack` takes a failed or abandoned run; the other bad outcomes (a refused start) it does not, so they get no button.
    ack: failed && (run.outcome === "failed" || run.outcome === "abandoned") ? { project: run.project, run: run.run } : null,
    ...report,
    actions: [
      { text: run.findingsSha === null ? "Open the run" : "Read the report", href: href({ to: "run", ws: run.project, run: run.run }) },
      { text: "History", href: href({ to: "ritual", ws: state.project, slug: state.ritual.slug }) },
    ],
  };
}

function stuckCard(clock: Clock, run: ActivityRun, stuck: string): Card {
  return {
    ...blank(`stuck-${run.run}`, "stuck", run.kind, run.manual),
    project: run.project,
    sentence: stuckText(stuck),
    edge: "late",
    word: { text: RUNNING.label, ink: RUNNING.tone },
    side: { text: `stuck, ${stuck}`, ink: "late" },
    title: run.label,
    href: href({ to: "run", ws: run.project, run: run.run }),
    meta: [run.project, byText(run.who), `started ${startedText(clock, run.startedAt)}`],
    actions: [
      { text: "Open the run", href: href({ to: "run", ws: run.project, run: run.run }) },
      { text: "History", href: historyHref(run) },
    ],
  };
}

function vigilWaitText(vigil: VigilRow, today: string): string[] {
  return [vigil.due === null ? null : `due ${relativeDate(vigil.due, today)}`, vigil.until === null ? null : `waits for ${vigil.until}`].filter((part) => part !== null);
}

function flaggedCard(clock: Clock, project: ProjectStatus, vigil: VigilRow, runs: readonly ActivityRun[], generatedAt: string, starts: readonly PendingStart[]): Card {
  const check = runs.find((run) => run.project === project.name && run.item === `vigil/${vigil.slug}` && run.phase === "running");
  const meta = [project.name, vigilFailureText(vigil, clock.today, clock.offset), ...vigilWaitText(vigil, clock.today)].filter((part) => part !== null);
  const size = check === undefined ? 0 : clock.now - Date.parse(check.startedAt);
  const word = vigilWord(vigil) ?? FLAGGED;
  const facts = [vigilFailureText(vigil, clock.today, clock.offset) ?? "Its check is flagged", ...vigilWaitText(vigil, clock.today)].map((text) => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`);
  const running = check === undefined ? "" : ` A new check is running, ${byText(check.who)}, ${roughDuration(size)} so far.${stuckFor(check, generatedAt) === null ? "" : " It may be stuck."}`;
  return {
    ...blank(`flagged-${project.name}-${vigil.slug}`, "flagged", "vigil"),
    project: project.name,
    sentence: `${facts.join(" ")}${running}`,
    edge: word.tone,
    word: { text: word.label, ink: word.tone },
    title: vigil.title,
    href: href({ to: "vigil", ws: project.name, slug: vigil.slug }),
    meta,
    actions: [{ text: "Open the vigil", href: href({ to: "vigil", ws: project.name, slug: vigil.slug }) }],
    check: { project: project.name, slug: vigil.slug, blocked: checkBlocked(vigil), pending: startingCheck(starts, project.name, vigil.slug), latest: vigil.lastCheckedAt === undefined ? null : { at: vigil.lastCheckedAt, outcome: vigil.lastOutcome } },
  };
}

function unreadableCard(project: ProjectStatus): Card {
  return {
    ...blank(`unreadable-${project.name}`, "unreadable", null),
    project: project.name,
    sentence: "darius could not read this workspace.",
    edge: "bad",
    word: { text: "Unreadable", ink: "bad" },
    title: project.name,
    href: href({ to: "overview", ws: project.name }),
    meta: ["darius could not read this project"],
    error: project.error,
    actions: [{ text: "Open the workspace", href: href({ to: "overview", ws: project.name }) }],
  };
}

/** What a blocked key says in Needs you: why it blocks and the fix. The sentence names no workspace: the subject does. */
export function keySentence(key: KeyNeed): string {
  if (key.reason === "rejected") return "The provider rejected it, so runs that need it stop. Set a new key.";
  if (key.reason === "no-credit") return "It has no credit left, so runs that need it stop. Add credit with the provider, then check it again.";
  return `Its monthly budget is used up${key.until === null ? "" : ` until ${key.until}`}, so runs that need it stop. Raise the budget or unblock the key.`;
}

/** The Keys page: where every fix of a key is. */
function keysHref(): string {
  return href({ to: "host", page: "settings/keys" });
}

/** A key that blocks runs, in Needs you (0.146.0): rejected, no credit, or budget used up. One card for each key. */
function keyCard(key: KeyNeed): Card {
  return {
    ...blank(`key-${key.provider}-${key.workspace ?? "all"}`, "key", null),
    project: key.workspace ?? "",
    sentence: keySentence(key),
    edge: "bad",
    word: { text: "Key blocked", ink: "bad" },
    title: `${key.providerLabel} key`,
    href: keysHref(),
    meta: [key.workspace ?? "all workspaces"],
    actions: [{ text: "Open the keys", href: keysHref() }],
  };
}

// --- health --------------------------------------------------------------------------------

/**
 * The run-due timer, which fires every 15 minutes. The status has no timer log, so the line reads
 * the runs: the newest run the timer started anywhere (the self-test counts,
 * it proves the timer fires), and the djinns that are overdue but did not
 * start today.
 */
function timerPiece(clock: Clock, status: HostStatus, states: readonly DjinnState[]): Piece {
  const timed = status.projects
    .flatMap((project) => project.runs)
    .filter((run) => run.who === "timer")
    .toSorted((left, right) => right.startedAt.localeCompare(left.startedAt));
  const last = timed[0];
  const missed = states.filter((state) => state.missed).length;
  if (missed > 0) {
    if (last === undefined) return { text: "Timer never ran.", ink: "late" };
    if (hostDate(last.startedAt, clock.offset) !== clock.today) return { text: `Timer silent since ${shortDate(hostDate(last.startedAt, clock.offset))}.`, ink: "late" };
    return { text: `Timer: ${plural(missed, "ritual")} not started.`, ink: "late" };
  }
  if (last === undefined) return { text: "Timer has no run yet.", ink: "mute" };
  return { text: `Timer ok, last run ${when(clock, last.startedAt)}.`, ink: "plain" };
}

function syncPiece(clock: Clock, status: HostStatus): Piece {
  const last = status.projects
    .map((project) => project.lastSync)
    .filter((sync) => sync !== null)
    .toSorted()
    .at(-1);
  if (last === undefined) return { text: " Never synced.", ink: "mute" };
  const stale = clock.now - Date.parse(last) > SYNC_STALE_MS;
  return { text: ` Synced ${when(clock, last)}.`, ink: stale ? "late" : "plain" };
}

// --- what needs the operator ---------------------------------------------------------------

/** What waits for a person in one project, and the rows it came from. */
interface ProjectNeeds {
  project: ProjectStatus;
  runs: ActivityRun[];
  states: DjinnState[];
  held: ActivityRun[];
  asks: Array<AskStack<ActivityRun>>;
  failed: DjinnState[];
  stuck: Array<{ run: ActivityRun; size: string }>;
  flagged: VigilRow[];
  unreadable: boolean;
  /** The keys of this workspace that block runs (a key for all workspaces belongs to no workspace: `globalKeys`). */
  keys: KeyNeed[];
}

function projectNeeds(clock: Clock, generatedAt: string, project: ProjectStatus, keys: readonly KeyNeed[]): ProjectNeeds {
  const runs = activity([project], { withImported: false }).filter((run) => !isNoise(run));
  const states = project.rituals.filter((ritual) => isDjinn(ritual)).map((ritual) => djinnState(clock, project.name, ritual, runs));
  // A paused vigil is snoozed on purpose: it keeps its flag but asks nothing of the operator until it resumes.
  const flagged = project.vigils.filter((vigil) => vigil.flagged && !vigil.paused);
  // A stuck check of a flagged vigil shows on the vigil's card, so the run shows once.
  const flaggedChecks = new Set(flagged.map((vigil) => `vigil/${vigil.slug}`));
  const stuck = runs.flatMap((run) => {
    const size = stuckFor(run, generatedAt);
    return size === null || flaggedChecks.has(run.item) ? [] : [{ run, size }];
  });
  return {
    project,
    runs,
    states,
    held: runs.filter((run) => run.phase === "held"),
    asks: askStacks(runs),
    failed: states.filter((state) => state.last !== null && isOpenFailure(state.last)),
    stuck,
    flagged,
    unreadable: project.error !== null,
    keys: keys.filter((key) => key.workspace === project.name),
  };
}

/** The keys for all workspaces that block runs. They belong to the machine, so only the Overview of all workspaces and its badge count them (0.146.0). */
export function globalKeys(status: HostStatus): KeyNeed[] {
  return status.keys.filter((key) => key.workspace === null);
}

/** One kind of thing that needs the operator in a project, and how many (0.143.0): the parts the badge count is the sum of. */
export interface NeedPart {
  kind: "answer" | "failed" | "stuck" | "vigil" | "candle" | "key" | "unreadable";
  count: number;
}

/** What makes up the need-you count of a project, the kinds with a count above zero, in a fixed order. The count is their sum, nothing else. */
function needPartsOf(needs: ProjectNeeds): NeedPart[] {
  const parts: NeedPart[] = [
    { kind: "answer", count: needs.held.length + needs.asks.length },
    { kind: "failed", count: needs.failed.length },
    { kind: "stuck", count: needs.stuck.length },
    { kind: "vigil", count: needs.flagged.length },
    { kind: "candle", count: needs.project.candles.lit },
    { kind: "key", count: needs.keys.length },
    { kind: "unreadable", count: needs.unreadable ? 1 : 0 },
  ];
  return parts.filter((part) => part.count > 0);
}

function needsSize(needs: ProjectNeeds): number {
  return needPartsOf(needs).reduce((sum, part) => sum + part.count, 0);
}

export interface NeedCounts {
  /** The things that need the operator over the workspaces the all-workspaces Overview counts, and the keys for all workspaces that block runs: the number in its verdict. */
  total: number;
  /** The same count for each project by name, self-test projects included (they add to the total only when the operator shows them). */
  byProject: Record<string, number>;
  /** What each count is made of, by project: the parts sum to `byProject` (0.143.0). */
  partsByProject: Record<string, NeedPart[]>;
}

/** The things that need the operator, per project and in total: what the verdict says and the badges show. */
export function needCounts(status: HostStatus, includeSelftest = false): NeedCounts {
  const clock: Clock = { now: Date.parse(status.generatedAt), today: status.today, offset: status.utcOffset };
  const byProject: Record<string, number> = {};
  const partsByProject: Record<string, NeedPart[]> = {};
  let total = 0;
  for (const project of status.projects) {
    const needs = projectNeeds(clock, status.generatedAt, project, status.keys);
    const size = needsSize(needs);
    byProject[project.name] = size;
    partsByProject[project.name] = needPartsOf(needs);
    if (includeSelftest || !isSelftest(project.name)) total += size;
  }
  // A key for all workspaces is no workspace's: it counts in the total only, as the all-workspaces Overview lists it.
  return { total: total + globalKeys(status).length, byProject, partsByProject };
}

/** The parts of several workspaces as one list: the same kinds added up, in the order of `needPartsOf`. */
function sumNeedParts(lists: readonly (readonly NeedPart[])[]): NeedPart[] {
  const kinds: readonly NeedPart["kind"][] = ["answer", "failed", "stuck", "vigil", "candle", "key", "unreadable"];
  return kinds.map((kind) => ({ kind, count: lists.flat().filter((part) => part.kind === kind).reduce((sum, part) => sum + part.count, 0) })).filter((part) => part.count > 0);
}

/** The anchor of the Needs you block on an Overview: every counted part of its headline links to it. */
export const NEEDS_ANCHOR = "needs";

/**
 * The need-you count as the counted parts of a headline (0.145.0): "2 runs to
 * answer, 2 flagged vigils and 1 lit candle", each a link to the Needs you
 * block right below (`ws` null: of every workspace). The words and the sum
 * are the ones of `needItems`, so the headline, the Why of the Workspaces
 * table and the badges of Places count the same things. An unreadable
 * workspace is a part of its own, "1 unreadable workspace".
 */
export function needHeadline(parts: readonly NeedPart[], ws: string | null): HeadlinePart[] {
  const to: Target = { to: "overview", ws, hash: NEEDS_ANCHOR };
  return needItems(parts, ws ?? "").map((item): HeadlinePart => {
    if (item.term === null) return { count: item.count, term: "workspace", state: "unreadable", to };
    return { count: item.count, term: item.term, state: item.state ?? undefined, after: item.after, to };
  });
}

/** The Needs you cards that share one state and one lead word: they are one `Attention` card with a row for each. */
export interface NeedGroup {
  state: StateKey;
  /** "Waits for your answer", "Lit", "Failed", "Flagged", "Stuck", "Unreadable". */
  lead: string;
  cards: Card[];
}

const NEED_GROUPS = {
  candle: { state: "lit", lead: "Lit" },
  held: { state: "waits", lead: "Waits for your answer" },
  asks: { state: "waits", lead: "Waits for your answer" },
  failed: { state: "failed", lead: "Failed" },
  stuck: { state: "stuck", lead: "Stuck" },
  flagged: { state: "flagged", lead: "Flagged" },
  key: { state: "failed", lead: "Key blocked" },
  unreadable: { state: "unreadable", lead: "Unreadable" },
} as const satisfies Record<Exclude<CardKind, "done">, { state: StateKey; lead: string }>;

/** The cards of Needs you in groups of one state, in the order of their first card. A held run and a run that asks share a group. */
export function needGroups(cards: readonly Card[]): NeedGroup[] {
  const groups: NeedGroup[] = [];
  for (const card of cards) {
    if (card.kind === "done") continue;
    const { state, lead } = NEED_GROUPS[card.kind];
    const group = groups.find((entry) => entry.lead === lead);
    if (group === undefined) groups.push({ state, lead, cards: [card] });
    if (group !== undefined) group.cards.push(card);
  }
  return groups;
}

/** "3 things need you", for the badge title. */
export function needsText(count: number): string {
  return count === 1 ? "1 thing needs you" : `${count} things need you`;
}

// --- Done lately (0.90.0) --------------------------------------------------------------------

/** A run that finished lately: the card the Overview always drew for it. */
export interface DoneRun {
  kind: "run";
  id: string;
  at: string;
  card: Card;
}

/** What the operator did lately, as a receipt built from the ledger (`ActivityEntry`). */
export interface DoneReceipt {
  kind: "receipt";
  id: string;
  at: string;
  project: string;
  entry: ActivityEntry;
  facts: ReceiptFacts;
  /** The sentence: what, by whom, when, what comes next. The Activity place shows it; Done lately shows the state word. */
  text: string;
  /** The state word of the row: "Answered", "Dismissed", "Noted". */
  word: Badge;
  item: Kind;
  manual: boolean;
  title: string;
  href: string;
  /** Small links at the end of the row: the ritual or vigil, and the run a decision started. */
  links: Action[];
}

/** A start the web asked for that the command refused, or that shows no run after 15 minutes (`PendingStart`). A start that waits for its run is a Now row (`NowStart`). */
export interface DonePending {
  kind: "pending";
  id: string;
  at: string;
  project: string;
  start: PendingStart;
  text: string;
  word: Badge;
  item: Kind;
  manual: boolean;
  title: string;
  href: string;
  /** The page where the operator can ask again; null while it still starts. */
  retry: Action | null;
}

export type DoneRow = DoneRun | DoneReceipt | DonePending;

/** The ledger events and the pending starts the Overview reads besides the status. */
export interface HomeFeed {
  activity: readonly ProjectActivityEntry[];
  pending: readonly PendingStart[];
  /** The candles of the scope, every status: the lit ones are cards in Needs you (0.112.0). Absent: none. */
  candles?: readonly CandleRow[];
  /** False for the loopback viewer, whose cards draw no check line; a pending check then keeps its Now row. Default true. */
  canWrite?: boolean;
}

const NO_FEED: HomeFeed = { activity: [], pending: [] };

/** What `doneLately` needs besides its four inputs: the workspaces it covers and the way to read a run. */
export interface DoneOptions {
  scope?: HomeScope;
  readRun?: ReadRun;
}

/** Dismissals by one person of one ritual within this many milliseconds read as one: "Dismissed 3 asks". */
const DISMISS_GROUP_MS = 2 * 60 * 1000;

/** Whether an activity entry is something a person did (or its direct result) and so belongs in a receipt. */
function isReceiptKind(entry: ActivityEntry): boolean {
  switch (entry.kind) {
    case "ack-answered":
    case "ack-dismissed":
    case "ack-note":
    case "follow-up-started":
    case "finding-closed":
    case "vigil-closed":
      return true;
    case "vigil-swept":
      return entry.actor === "web" || entry.actor === "cli";
    case "run-started":
      return entry.actor === "web";
    default:
      return false;
  }
}

/** Dismissals of the same ritual by the same hand, close in time, as one entry with a count. */
function groupDismissals(entries: readonly ProjectActivityEntry[]): ProjectActivityEntry[] {
  const out: ProjectActivityEntry[] = [];
  const counts = new Map<ProjectActivityEntry, number>();
  for (const entry of entries) {
    const open = entry.kind === "ack-dismissed" ? out.find((candidate) => candidate.kind === "ack-dismissed" && candidate.project === entry.project && candidate.links.ritual === entry.links.ritual && candidate.who === entry.who && Math.abs(Date.parse(candidate.at) - Date.parse(entry.at)) <= DISMISS_GROUP_MS) : undefined;
    if (open === undefined) {
      out.push(entry);
      counts.set(entry, 1);
      continue;
    }
    counts.set(open, (counts.get(open) ?? 1) + 1);
  }
  return out.map((entry) => {
    const count = counts.get(entry) ?? 1;
    return count > 1 ? Object.assign({}, entry, { text: `Dismissed ${count} asks by ${entry.who}` }) : entry;
  });
}

/** The state word of a receipt row. A decision is quiet; a start is blue; a check takes the tone of its result. */
function receiptWord(entry: ActivityEntry): Badge {
  switch (entry.kind) {
    case "ack-answered":
      return { tone: "idle", label: "Answered" };
    case "ack-dismissed":
      return { tone: "idle", label: "Dismissed" };
    case "ack-note":
      return { tone: "idle", label: "Noted" };
    case "follow-up-started":
      return { tone: "run", label: "Follow-up" };
    case "run-started":
      return { tone: "run", label: "Started" };
    case "finding-closed":
      return { tone: "idle", label: "Finding closed" };
    case "vigil-closed":
      return { tone: "idle", label: "Vigil closed" };
    case "vigil-swept":
      return { tone: entry.tone, label: "Checked" };
    default:
      return { tone: "idle", label: "Done" };
  }
}

/** Where a receipt row points and what it is called. */
interface ReceiptPlace {
  item: Kind;
  manual: boolean;
  title: string;
  href: string;
  links: Action[];
}

function receiptPlace(project: ProjectStatus | undefined, entry: ProjectActivityEntry): ReceiptPlace {
  const ws = entry.project;
  const ritual = entry.links.ritual === undefined ? undefined : project?.rituals.find((candidate) => candidate.slug === entry.links.ritual);
  const item: Kind = entry.links.vigil === undefined ? "ritual" : "vigil";
  const own: Action | null =
    entry.links.vigil !== undefined
      ? { text: "Open the vigil", href: href({ to: "vigil", ws, slug: entry.links.vigil }) }
      : entry.links.ritual !== undefined
        ? { text: "History", href: href({ to: "ritual", ws, slug: entry.links.ritual }) }
        : entry.links.finding !== undefined || entry.item.type === "finding"
          ? { text: "Findings", href: href({ to: "section", ws, section: "findings" }) }
          : null;
  const runLink: Action | null = entry.links.run === undefined ? null : { text: "Open the run", href: href({ to: "run", ws, run: entry.links.run }) };
  const first = runLink ?? own;
  return {
    item,
    manual: ritual !== undefined && isManual(ritual),
    title: ritual?.title ?? entry.item.title,
    href: first?.href ?? href({ to: "overview", ws }),
    links: runLink === null || own === null ? [] : [own],
  };
}

function followFacts(project: ProjectStatus | undefined, entry: ProjectActivityEntry, hosts: ReadonlyMap<string, string>): ReceiptFacts["follow"] {
  const row = entry.run === undefined ? undefined : project?.runs.find((candidate) => candidate.run === entry.run);
  if (row === undefined) return null;
  const host = hosts.get(`${entry.project}/${row.run}`) ?? null;
  if (row.phase === "running") return { state: "running", host, changed: 0 };
  if (row.phase === "held") return { state: "held", host, changed: 0 };
  return row.outcome === "complete" ? { state: "done", host, changed: row.result?.fixed ?? 0 } : { state: "failed", host, changed: 0 };
}

/** The answered run behind "after your answer": the run the newest earlier answer of the ritual was given on. */
function answeredBefore(run: RunRow, project: string, events: readonly ProjectActivityEntry[]): string | null {
  const started = events.find((entry) => entry.project === project && entry.kind === "run-started" && entry.run === run.run);
  if (started === undefined || !readsAnswers(started)) return null;
  return answerBefore(started, events)?.links.run ?? null;
}

/** What a start is about: the ritual or vigil it names, with the page of it. */
interface StartTarget {
  item: Kind;
  manual: boolean;
  title: string;
  href: string;
  /** The page where the operator can ask again; null when the start names nothing. */
  retry: Action | null;
}

function startTarget(byName: ReadonlyMap<string, ProjectStatus>, start: PendingStart): StartTarget {
  const project = byName.get(start.project);
  const ritual = start.ritual === undefined ? undefined : project?.rituals.find((candidate) => candidate.slug === start.ritual);
  const vigil = start.vigil === undefined ? undefined : project?.vigils.find((candidate) => candidate.slug === start.vigil);
  const ws = start.project;
  const place: Action | null =
    start.kind === "vigil-check" && start.vigil !== undefined
      ? { text: "Try again", href: href({ to: "vigil", ws, slug: start.vigil }) }
      : start.parent !== undefined
        ? { text: "Try again", href: href({ to: "run", ws, run: start.parent }) }
        : start.ritual !== undefined
          ? { text: "Try again", href: href({ to: "ritual", ws, slug: start.ritual }) }
          : null;
  const target = start.vigil !== undefined ? href({ to: "vigil", ws, slug: start.vigil }) : start.ritual !== undefined ? href({ to: "ritual", ws, slug: start.ritual }) : (place?.href ?? href({ to: "overview", ws }));
  return {
    item: start.vigil === undefined ? "ritual" : "vigil",
    manual: ritual !== undefined && isManual(ritual),
    title: ritual?.title ?? vigil?.title ?? start.vigil ?? start.ritual ?? start.parent ?? "run",
    href: target,
    retry: place,
  };
}

/** The ritual or vigil a start is about, as the key of the item in the status (`ritual/slug`); null when it names neither. */
function startItem(start: PendingStart): string | null {
  if (start.vigil !== undefined) return `vigil/${start.vigil}`;
  return start.ritual === undefined ? null : `ritual/${start.ritual}`;
}

/** Whether a later start of the same item worked: a `started` entry, or a run of the item that began after the ask. */
function laterStartWorked(byName: ReadonlyMap<string, ProjectStatus>, pending: readonly PendingStart[], start: PendingStart): boolean {
  const item = startItem(start);
  if (item === null) return false;
  const asked = Date.parse(start.at);
  if (pending.some((other) => other.state === "started" && other.project === start.project && startItem(other) === item && Date.parse(other.at) > asked)) return true;
  return byName.get(start.project)?.runs.some((run) => run.item === item && Date.parse(run.startedAt) > asked) ?? false;
}

function pendingRow(clock: Clock, byName: ReadonlyMap<string, ProjectStatus>, start: PendingStart): DonePending {
  const target = startTarget(byName, start);
  return {
    kind: "pending",
    id: `pending-${start.id}`,
    at: start.at,
    project: start.project,
    start,
    text: pendingText(start, clock),
    word: NOT_STARTED,
    item: target.item,
    manual: target.manual,
    title: target.title,
    href: target.href,
    retry: target.retry,
  };
}

/** A start the web asked for that has not become a run yet: one row in Now. */
export interface NowStart {
  id: string;
  project: string;
  /** "Checking" for a vigil, "Starting" for a run. */
  word: Badge;
  item: Kind;
  manual: boolean;
  title: string;
  href: string;
  /** "asked 07:18 from the web". */
  tail: string;
}

/**
 * The starts that wait for their run (`starting`), as Now rows, newest first.
 * A vigil check is "Checking", a run is "Starting". A check whose flagged card
 * is in Needs you on this page shows no row: the card draws its own line.
 */
export function nowStarts(status: HostStatus, pending: readonly PendingStart[], needs: readonly Card[], scope: HomeScope = ALL_WORKSPACES, canWrite = true): NowStart[] {
  const clock: Clock = { now: Date.parse(status.generatedAt), today: status.today, offset: status.utcOffset };
  const byName = new Map(scopeProjects(status, scope).map((project) => [project.name, project]));
  const carded = new Set(needs.flatMap((card) => (card.check === null || card.check.pending === null || card.check.blocked !== null || !canWrite ? [] : [`${card.check.project}/${card.check.slug}`])));
  return pending
    .filter((start) => start.state === "starting" && byName.has(start.project) && Date.parse(start.at) >= clock.now - DAY)
    .filter((start) => !(start.kind === "vigil-check" && start.vigil !== undefined && carded.has(`${start.project}/${start.vigil}`)))
    .toSorted((left, right) => right.at.localeCompare(left.at))
    .map((start) => {
      const target = startTarget(byName, start);
      return {
        id: `start-${start.id}`,
        project: start.project,
        word: start.kind === "vigil-check" ? CHECKING : STARTING,
        item: target.item,
        manual: target.manual,
        title: target.title,
        href: target.href,
        tail: `asked ${clockTime(start.at, clock.offset)} from the web`,
      };
    });
}

/**
 * Done lately (0.90.0): what finished and what the operator decided in the
 * last 24 hours, for every ritual and every kind of decision, newest first.
 * A start the web asked for that was refused or never showed a run sits on top
 * with the CLI's sentence. A start that waits is in Now (`nowStarts`). The rows
 * come from the status (finished runs), the activity model (answers, dismissals, notes, follow-ups, run now, checks,
 * finding closes) and the pending registry, never from client state, so a
 * reload shows the same. `now` is in milliseconds.
 */
export function doneLately(status: HostStatus, pending: readonly PendingStart[], events: readonly ProjectActivityEntry[], now: number, options: DoneOptions = {}): DoneRow[] {
  const scope = options.scope ?? ALL_WORKSPACES;
  const readRun = options.readRun ?? (() => null);
  const clock: Clock = { now, today: status.today, offset: status.utcOffset };
  const projects = scopeProjects(status, scope);
  const byName = new Map(projects.map((project) => [project.name, project]));
  const since = now - DAY;
  const recent = (iso: string): boolean => Date.parse(iso) >= since;

  const lately = events.filter((entry) => byName.has(entry.project) && recent(entry.at));
  const hosts = new Map(pending.filter((start) => start.state === "started" && start.run !== undefined).map((start) => [`${start.project}/${start.run ?? ""}`, start.host]));
  const grouped = groupDismissals(lately.filter((entry) => isReceiptKind(entry)));
  // A run that "Send and run now" started is part of the answer's receipt: it shows once.
  const absorbed = new Set<string>();
  const receipts: DoneReceipt[] = [];
  for (const entry of grouped) {
    const project = byName.get(entry.project);
    const readBy = entry.kind === "ack-answered" ? readerOf(entry, lately) : null;
    if (readBy?.isNow === true) absorbed.add(`${entry.project}/${readBy.run}`);
    const ritual = entry.links.ritual === undefined ? undefined : project?.rituals.find((candidate) => candidate.slug === entry.links.ritual);
    const nextRun = ritual === undefined ? null : nextRunText(ritual, clock);
    const facts: ReceiptFacts = { nextRun: nextRun === "on demand" ? null : nextRun, follow: entry.kind === "follow-up-started" ? followFacts(project, entry, hosts) : null, readBy };
    const place = receiptPlace(project, entry);
    const started: Action[] = readBy === null || !readBy.isNow ? [] : [{ text: "Started run", href: href({ to: "run", ws: entry.project, run: readBy.run }) }];
    receipts.push({ kind: "receipt", id: `receipt-${entry.project}-${entry.kind}-${entry.at}-${entry.run ?? entry.item.id}`, at: entry.at, project: entry.project, entry, facts, text: receiptText(entry, facts, clock), word: receiptWord(entry), ...place, links: [...place.links, ...started] });
  }
  const shown = receipts.filter((receipt) => !(receipt.entry.kind === "run-started" && receipt.entry.run !== undefined && absorbed.has(`${receipt.project}/${receipt.entry.run}`)));
  // A run a receipt already covers has no card of its own: a decision on it, the follow-up it is, or the run an answer started. One row per run.
  const covered = new Set(lately.filter((entry) => entry.kind.startsWith("ack-") && entry.run !== undefined).map((entry) => `${entry.project}/${entry.run ?? ""}`));
  for (const receipt of shown) {
    if (receipt.entry.run !== undefined) covered.add(`${receipt.project}/${receipt.entry.run}`);
  }
  for (const key of absorbed) covered.add(key);

  const finished: DoneRun[] = projects.flatMap((project) => {
    const needs = projectNeeds(clock, status.generatedAt, project, status.keys);
    return needs.states.flatMap((state) => {
      const last = state.last;
      if (last === null || !isDone(last, state.own) || now - Date.parse(last.startedAt) >= DAY || covered.has(`${project.name}/${last.run}`)) return [];
      return [{ kind: "run" as const, id: `done-${state.project}-${state.ritual.slug}`, at: last.startedAt, card: finishedCard(clock, readRun, state, last) }];
    });
  });

  // A refused or lost start stays a row until a later start of the same item worked.
  const starts = pending
    .filter((start) => byName.has(start.project) && (start.state === "refused" || start.state === "lost") && recent(start.at) && !laterStartWorked(byName, pending, start))
    .toSorted((left, right) => right.at.localeCompare(left.at))
    .map((start) => pendingRow(clock, byName, start));
  const rest = [...shown, ...finished].toSorted((left, right) => right.at.localeCompare(left.at));
  return [...starts, ...rest];
}

// --- the page ------------------------------------------------------------------------------

/** "Last ritual run 18 h ago, complete." The newest run of any ritual; nothing when no ritual is tracked. */
function lastRunPiece(clock: Clock, states: readonly DjinnState[]): Piece[] {
  if (states.length === 0) return [];
  const last = states
    .map((state) => state.last)
    .filter((run) => run !== null)
    .toSorted((left, right) => right.startedAt.localeCompare(left.startedAt))[0];
  if (last === undefined) return [{ text: " No ritual has run yet.", ink: "mute" }];
  const state = runState(last, states.flatMap((entry) => entry.own));
  return [{ text: ` Last ritual run ${when(clock, last.startedAt)}, ${state.label.toLowerCase()}.`, ink: state.tone === "bad" ? "bad" : "plain" }];
}

/** The open findings of the projects: the ones that need a decision and the ones still open. The one number the Findings badge of Places and the calm line of an Overview both show. */
export function openFindings(projects: readonly ProjectStatus[]): number {
  return projects.reduce((sum, project) => sum + project.findings.open, 0);
}

/**
 * The calm counts under Needs you (0.145.0): what runs now, what is late or
 * due today (rituals and dated vigils), the vigils due (the number of the
 * Vigils badge) and the open findings (the number of the Findings badge). None
 * of them is a problem the need-you count holds; a part shows only above
 * zero. The order is the order of a reader's questions: running, late, due
 * today, vigils due, findings.
 */
function calmParts(running: number, agenda: Agenda, workspace: string | null, findings: number, vigilsDueCount: number): CalmPart[] {
  const vigilsHref = `${href({ to: "section", ws: workspace, section: "vigils" })}#coming-up`;
  const parts: CalmPart[] = [
    { key: "running", label: "running", count: running, href: "#now" },
    { key: "late", label: "late", count: agenda.overdue, href: groupHref(agenda, "overdue", workspace) },
    { key: "today", label: "due today", count: agenda.dueToday, href: groupHref(agenda, "today", workspace) },
    { key: "vigils", label: vigilsDueCount === 1 ? "vigil due" : "vigils due", count: vigilsDueCount, href: vigilsHref },
    { key: "findings", label: findings === 1 ? "open finding" : "open findings", count: findings, href: href({ to: "section", ws: workspace, section: "findings" }) },
  ];
  return parts.filter((part) => part.count > 0);
}

/** Where a day group of the agenda lives: the Rituals section when it holds a ritual, else the Vigils section. */
function groupHref(agenda: Agenda, kind: "overdue" | "today", workspace: string | null): string {
  const rows = agenda.groups.find((group) => group.kind === kind)?.rows ?? [];
  const section = rows.some((row) => row.kind === "ritual") ? "rituals" : "vigils";
  return `${href({ to: "section", ws: workspace, section: section })}#coming-up`;
}

function newest(left: ActivityRun, right: ActivityRun): number {
  return right.startedAt.localeCompare(left.startedAt);
}

/** The line under a running row: a follow-up names its parent run, a run an answer started names the answered run. */
function nowNote(run: ActivityRun, events: readonly ProjectActivityEntry[]): NowRun["note"] {
  if (run.followUpOf !== null) return { text: `follow-up of ${shortRun(run.followUpOf)}`, href: href({ to: "run", ws: run.project, run: run.followUpOf }) };
  const answered = answeredBefore(run, run.project, events);
  return answered === null ? null : { text: "after your answer", href: href({ to: "run", ws: run.project, run: answered }) };
}

function nowRun(run: ActivityRun, events: readonly ProjectActivityEntry[]): NowRun {
  return { id: run.run, title: run.label, project: run.project, href: href({ to: "run", ws: run.project, run: run.run }), startedAt: run.startedAt, who: run.who, kind: run.kind, manual: run.manual, note: nowNote(run, events) };
}

/** What an Overview covers: one workspace (whatever it is), or all of them without the self-test one unless it is shown. */
export interface HomeScope {
  workspace: string | null;
  includeSelftest: boolean;
}

export const ALL_WORKSPACES: HomeScope = { workspace: null, includeSelftest: false };

/** The projects an Overview covers. */
export function scopeProjects(status: HostStatus, scope: HomeScope): ProjectStatus[] {
  if (scope.workspace !== null) return status.projects.filter((project) => project.name === scope.workspace);
  return status.projects.filter((project) => scope.includeSelftest || !isSelftest(project.name));
}

export function homeView(status: HostStatus, readRun: ReadRun, scope: HomeScope = ALL_WORKSPACES, feed: HomeFeed = NO_FEED): Home {
  const clock: Clock = { now: Date.parse(status.generatedAt), today: status.today, offset: status.utcOffset };
  const scoped = scopeProjects(status, scope);
  const all = scoped.map((project) => projectNeeds(clock, status.generatedAt, project, status.keys));
  // The keys for all workspaces are the machine's: only the Overview of all workspaces lists them.
  const machineKeys = scope.workspace === null ? globalKeys(status) : [];
  const states = all.flatMap((needs) => needs.states);
  const runs = all.flatMap((needs) => needs.runs).toSorted(newest);

  const inScope = new Set(scoped.map((project) => project.name));
  const needs: Card[] = [
    ...(feed.candles ?? []).filter((row) => row.status === "lit" && inScope.has(row.project)).toSorted(worstFirst).map((row) => candleCard(clock, row)),
    ...all.flatMap((entry) => entry.held).toSorted(newest).map((run) => heldCard(clock, run)),
    ...all
      .flatMap((entry) => entry.asks.map((stack) => ({ stack, ritual: entry.project.rituals.find((candidate) => `ritual/${candidate.slug}` === stack.main.item) })))
      .toSorted((left, right) => newest(left.stack.main, right.stack.main))
      .map(({ stack, ritual }) => asksCard(clock, readRun, stack, ritual)),
    ...all.flatMap((entry) => entry.failed).flatMap((state) => (state.last === null ? [] : [finishedCard(clock, readRun, state, state.last)])),
    ...all.flatMap((entry) => entry.stuck).toSorted((left, right) => newest(left.run, right.run)).map(({ run, size }) => stuckCard(clock, run, size)),
    ...all.flatMap((entry) => entry.flagged.map((vigil) => flaggedCard(clock, entry.project, vigil, runs, status.generatedAt, feed.pending))),
    ...[...machineKeys, ...all.flatMap((entry) => entry.keys)].map((key) => keyCard(key)),
    ...all.filter((entry) => entry.unreadable).map((entry) => unreadableCard(entry.project)),
  ];
  const done = doneLately(status, feed.pending, feed.activity, clock.now, { scope, readRun }).slice(0, DONE_ROWS);
  const agenda = buildAgenda({ projects: all.map((entry) => entry.project), today: clock.today, offset: clock.offset });
  const now = runs.filter((run) => run.phase === "running" && stuckFor(run, status.generatedAt) === null).map((run) => nowRun(run, feed.activity));

  return {
    next: nextLine(agenda, clock.today),
    needParts: sumNeedParts([...all.map(needPartsOf), ...(machineKeys.length === 0 ? [] : [[{ kind: "key" as const, count: machineKeys.length }]])]),
    needTotal: all.reduce((sum, entry) => sum + needsSize(entry), 0) + machineKeys.length,
    calm: calmParts(now.length, agenda, scope.workspace, openFindings(scoped), vigilsDue(scoped, clock.today)),
    now,
    starting: nowStarts(status, feed.pending, needs, scope, feed.canWrite ?? true),
    needs,
    doneLately: done,
    agenda,
    health: [timerPiece(clock, status, states), syncPiece(clock, status), ...lastRunPiece(clock, states)],
  };
}

// --- the workspace rows --------------------------------------------------------------------

/** The next dated item of a workspace: what it is, the YYYY-MM-DD it comes up on, and that day in words. */
export interface WorkspaceNext {
  title: string;
  date: string;
  /** "today", "tomorrow", "Fri 2 Oct" or "15 Nov". */
  when: string;
}

/** One row of the Workspaces list on the all-workspaces Overview. */
export interface WorkspaceRow {
  name: string;
  /** The things that need the operator here: the same count as the verdict and the badges. */
  needs: number;
  /** What `needs` is made of (0.145.0): the parts sum to it, and the Why of the row says them. */
  needParts: NeedPart[];
  /** darius could not read the workspace; `needs` then counts it as one. */
  unreadable: boolean;
  /** The first dated item that is not late; null when there is none. */
  next: WorkspaceNext | null;
  /** The Overview of the workspace. */
  href: string;
  /** The icon its marker names; null when it has none or is unreadable. */
  icon: WorkspaceIcon | null;
}

/** The icon a workspace shows: none when darius could not read it, or when the status has none. */
export function workspaceIcon(project: ProjectStatus): WorkspaceIcon | null {
  return project.error === null ? (project.icon ?? null) : null;
}

/**
 * One row per workspace in the scope, the ones that need you first (most
 * first), then by name. A workspace that cannot be read has no next item.
 */
export function workspaceRows(status: HostStatus, scope: HomeScope = ALL_WORKSPACES): WorkspaceRow[] {
  const clock: Clock = { now: Date.parse(status.generatedAt), today: status.today, offset: status.utcOffset };
  const rows = scopeProjects(status, scope).map((project): WorkspaceRow => {
    const needs = projectNeeds(clock, status.generatedAt, project, status.keys);
    const row = project.error === null ? buildAgenda({ projects: [project], today: clock.today, offset: clock.offset }).next : null;
    const next = row === null || row.date === null ? null : { title: row.title, date: row.date, when: datePhrase(clock.today, row.date) };
    return { name: project.name, needs: needsSize(needs), needParts: needPartsOf(needs), unreadable: needs.unreadable, next, href: href({ to: "overview", ws: project.name }), icon: workspaceIcon(project) };
  });
  return rows.toSorted((left, right) => right.needs - left.needs || left.name.localeCompare(right.name));
}

// --- the self-test line --------------------------------------------------------------------

export interface SelftestLine {
  text: string;
  href: string;
}

/** "Self-test: heartbeat ran 12 h ago. 1 vigil flagged." for each self-test project on this host. */
export function selftestLines(status: HostStatus): SelftestLine[] {
  const clock: Clock = { now: Date.parse(status.generatedAt), today: status.today, offset: status.utcOffset };
  return status.projects
    .filter((project) => isSelftest(project.name))
    .map((project) => {
      const link = href({ to: "overview", ws: project.name });
      if (project.error !== null) return { text: `Self-test: darius could not read ${project.name}.`, href: link };
      const last = project.runs.find((run) => run.who !== "import");
      const slug = last === undefined ? null : (last.item.split("/")[1] ?? last.item);
      const ran = (() => {
        if (last === undefined || slug === null) return "no run yet.";
        if (last.phase === "closed" && last.outcome === "complete") return `${slug} ran ${whenPhrase(clock, last.startedAt)}.`;
        return `${slug} ${runState(last, project.runs).label.toLowerCase()}, started ${whenPhrase(clock, last.startedAt)}.`;
      })();
      const flagged = project.vigils.filter((vigil) => vigil.flagged).length;
      return { text: `Self-test: ${ran} ${flagged === 0 ? "Nothing flagged." : `${plural(flagged, "vigil")} flagged.`}`, href: link };
    });
}
