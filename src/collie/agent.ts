/**
 * The Collie agent's layout (0.149.0, docs/collie.md): one SDK workspace `darius`, one tab per darius
 * project that has runs on this host (`djinn <project>`), one pane per run. READ ONLY: darius declares only
 * the `history` cap, so the SDK itself answers every act of the phone without effect: send, stop, action,
 * rename, close and reopen with 409 `not-supported`, an answer with 200 `too-late` (darius raises no ask), a
 * starter with 404.
 *
 * `CollieAgent` has no timer, no socket and no clock of its own. The service (src/collie/service.ts) calls
 * `rebuild()` once before `ready()`, then `discover()` at most every 10 s and `poll()` at most every 2 s; a
 * test calls them with a clock it moves.
 *
 *   discover()  finds the runs that have a pane now and are not shown (new runs, and after a restart), and
 *               takes the panes that no longer have one out of the layout
 *   poll()      for each open pane: the ledger's state of its run (a cached read), the new lines of its
 *               transcript and gate log, and the pane's state, subtitle, badge and items
 *
 * A pane of a run that is running: `working`, subtitle `<login>, <model>`. Held: `waiting`, badge `held`,
 * and a notice with the questions and how to answer in darius. Failed: `idle`, badge `failed`, a notice with
 * the reason; the pane stays until the run is acknowledged, a newer run of the ritual started or 48 hours
 * passed. Complete: `idle`, subtitle the result line, one markdown item with the result line and the
 * findings; the pane closes 60 s after the end. When the ledger first shows the end, the agent reads the
 * files once more at the next poll, so the session's last lines are not cut.
 *
 * Every text goes through `safeText` (clean, then the secret mask, then the clip) before the SDK sees it.
 *
 * QUESTION CARDS (0.152.0, `cards` given): a held run also gets ONE card for its current hold (src/collie/cards.ts),
 * raised once per ask id. The phone's answer goes through the web app's own answer path (`cards.answer`, which is
 * src/runner/answer-held.ts) with `who` `collie:phone`, as a guarded async step, so the poll never waits for it.
 * One notice says what happened. A card whose hold was answered elsewhere (web app, CLI) or that is no longer held
 * is closed with `decideAsk`. After a restart `rebuild()` raises the cards of every still-held, unanswered run again,
 * with the same ids, before the service calls `ready()`.
 *
 * ORDERS (0.155.0, `orders` given): a second set of panes in the same tabs, one per open order, with a starter per
 * project for a new order (src/collie/order-panes.ts). The agent only calls it in `discover()` and `poll()`, so
 * `rebuild()` lays out the order panes before `ready()` too, and no new timer exists.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { readLedgerShared } from "../core/ledger.ts";
import { resultLineOf } from "../core/signoff.ts";
import { isAtEnd, readNewLines, type Tail } from "../core/tail.ts";
import { safeText } from "../core/transcript.ts";
import { getBlobText, openProject } from "../core/store.ts";
import { readSessionNote } from "../runner/resume.ts";
import { projectWords } from "../surface/watch.ts";
import { isRecord, parseJson, textOf } from "./json.ts";
import { ItemStream, MARKDOWN_CHARS, REPLY_CHARS } from "./items.ts";
import { infoOf, hasPane, projectRuns, ritualTitle, runDirOf, runsOfLedger, workDirOf, type AgentRun, allRuns } from "./runs.ts";
import { claudeHarness } from "../harness/claude.ts";
import { askIdFor, safeId, type Badge, type CardAnswer, type ChatItem, type PaneHandle, type PaneState, type WorkspaceHandle } from "./sdk.ts";
import { ANSWERED_ELSEWHERE, answersOf, CARD_NOTE, cappedHolds, cardFor, NOT_USABLE, PHONE_WHO, replyOfLedger, resumeRefused, SAVED_CONTINUES, SAVED_SOON } from "./cards.ts";
import { endedSentence, type HeldAnswerOutcome, type HeldAnswerRequest, type ResumeOutcome } from "../runner/answer-held.ts";

/** The most panes the agent shows: the wire allows 256 per snapshot. */
export const MAX_PANES = 200;
/** The most bytes of one file a poll reads for one pane. */
export const READ_CHUNK = 2 * 1024 * 1024;
/** How long after the ledger first shows an end the agent waits before it finalizes the pane. */
export const END_SETTLE_MS = 1_500;
/** The `harness` word of every pane. */
export const PANE_HARNESS = "darius";
/** The one sentence of a held run's notice. */
export const HELD_SENTENCE = "Answer in darius: darius run answer, or the web app.";

/** What a pane is made with. */
interface PaneArgs {
  title: string;
  harness: string;
  cwd?: string;
}

/** What question cards need: the shared answer path (src/runner/answer-held.ts with the web app's processes). */
export interface CardHooks {
  answer: (request: HeldAnswerRequest) => Promise<HeldAnswerOutcome<ResumeOutcome>>;
}

/** More panes the agent lays out in its own ticks: the order panes (0.155.0, src/collie/order-panes.ts). */
export interface PaneSet {
  discover(): void;
  poll(): void;
  paneCount(): number;
}

export interface AgentOptions {
  workspace: WorkspaceHandle;
  host: string;
  now: () => number;
  /** Where the agent says what went wrong with one run; the service writes it to the journal. */
  log?: (line: string) => void;
  /** Question cards: given only when they are active (both switches on, a unit named, the caller rule taken). */
  cards?: CardHooks;
  /** Order panes: given only when orders are active (cards active, the orders switch on, an order core). */
  orders?: PaneSet;
}

/** The most cards one hold gets: the first, and the raises after an answer that was not usable or not saved. */
export const MAX_CARD_RAISES = 6;

/** The card a pane has raised. */
interface OpenCard {
  askId: string;
  holdFrom: number;
  numbers: number[];
  /** True until the phone answered it or darius closed it. */
  isOpen: boolean;
  /** darius closed it (answered elsewhere, no longer held): the promise's answer is not the phone's. */
  isClosedHere: boolean;
}

interface LivePane {
  run: AgentRun;
  handle: PaneHandle;
  stream: ItemStream;
  transcript: Tail | undefined;
  gate: Tail;
  sent: Map<string, string>;
  /** When the ledger first showed the end, in ms; the pane is finalized at the poll after END_SETTLE_MS. */
  endSeenAt: number | undefined;
  isFinal: boolean;
  /** When a finished pane closes, in ms. */
  closeAt: number | undefined;
  /** What the pane shows now, so the SDK is told only about a change: each call would raise the snapshot's revision. */
  shown: ShownView;
  /** The read offsets at the previous end poll: a reader that cannot move (an unfinished last line) must not hold the pane open for ever. */
  lastOffsets: string;
  stalls: number;
  /** Question cards: the card raised for the current hold, if any. */
  card: OpenCard | undefined;
  /** The hold whose card was raised (or that gets none); a hold gets its first card once. */
  cardHold: number | undefined;
  /** How many cards the current hold got. */
  cardRaises: number;
  /** An answer from the phone is being saved. */
  isAnswering: boolean;
  /** The count of card notices, for their item ids. */
  cardNotices: number;
}

/** The state, subtitle and badge a pane shows. */
interface ShownView {
  state: PaneState | undefined;
  subtitle: string | null;
  /** The badge as JSON, or `none`. */
  badge: string;
}

/** What a pane should show. */
interface View {
  state: PaneState;
  subtitle: string | null;
  badge: Badge | null;
}

/** How many reads at the end of a run may make no progress before the pane finalizes anyway. */
const MAX_STALLS = 2;
/** The run dir's note of what the agent sent: `{ items: N }`, read by the history list so it opens no transcript. */
export const COLLIE_NOTE = "collie.json";

/** The workspace's tab id of a project: its name made safe. */
export function tabIdOf(project: string): string {
  return safeId(project);
}

/** The tab's title. */
export function tabTitleOf(project: string): string {
  return `djinn ${projectWords(project)}`;
}

/** `plan login`, or `key 0123456789ab`. */
function loginWords(run: AgentRun, info: ReturnType<typeof infoOf>): string | undefined {
  if (info?.login.kind === "key") return `key ${info.login.fingerprint}`;
  if (info !== undefined) return "plan login";
  if (run.login === "key") return `key ${run.key ?? "?"}`;
  return run.login === "plan" ? "plan login" : undefined;
}

/** The subtitle of a running, held or failed run: the login and the model. */
export function runSubtitle(run: AgentRun, info: ReturnType<typeof infoOf>): string | null {
  const parts = [loginWords(run, info), info?.model].filter((part) => part !== undefined);
  return parts.length === 0 ? null : parts.join(", ");
}

/** The questions as one numbered text, as `run answer` numbers them. */
export function questionsText(run: AgentRun): string {
  const lines = run.questions.map((question, index) => `${String(run.holdFrom + index + 1)}. ${question}`);
  return `The run is held with ${String(run.questions.length)} question(s):\n${lines.join("\n")}\n\n${HELD_SENTENCE}`;
}

/** The reason a failed run gives: its record's `reason`, else the failure word, else its outcome. */
export function failureReason(run: AgentRun): string {
  if (run.findingsSha !== undefined) {
    try {
      const blob = getBlobText(openProject(run.project), run.findingsSha);
      const parsed = blob === null ? undefined : parseJson(blob);
      const reason = isRecord(parsed) ? textOf(parsed.reason) : undefined;
      if (reason !== undefined && reason !== "") return reason;
    } catch {
      // A findings text that is not the failure record: the failure word says it.
    }
  }
  return run.failure === undefined ? `The run ${run.outcome ?? "failed"}.` : `The run failed: ${run.failure}.`;
}

/** The result line of an ended run: `result: ok | 2 fixed`. */
export function endLine(run: AgentRun): string {
  const outcome = run.outcome === "failed" || run.outcome === "abandoned" ? run.outcome : "complete";
  return resultLineOf(run.summary === undefined ? { outcome } : { outcome, summary: run.summary });
}

/** The findings text of a run that completed, or "" when it has none. */
export function findingsText(run: AgentRun): string {
  if (run.findingsSha === undefined) return "";
  try {
    return getBlobText(openProject(run.project), run.findingsSha) ?? "";
  } catch {
    return "";
  }
}

/** The one markdown item that ends a conversation: the result line, then the findings. */
export function endItem(run: AgentRun): ChatItem {
  const findings = run.outcome === "failed" ? "" : findingsText(run).trim();
  const text = findings === "" ? endLine(run) : `${endLine(run)}\n\n${findings}`;
  const item: ChatItem = { id: "result", kind: "markdown", text: safeText(text, MARKDOWN_CHARS) };
  if (run.completedAt !== undefined) item.ts = run.completedAt;
  return item;
}

/** The id of a held run's notice item: the card's `itemId` too. */
export function heldItemId(run: AgentRun): string {
  return safeId(`held-${String(run.holdFrom)}`);
}

/** The notice after the answers were saved: the run went on, is starting, or the resume was refused. */
export function resumeWords(resumed: ResumeOutcome): string {
  if ("started" in resumed) return SAVED_CONTINUES;
  if ("pending" in resumed) return SAVED_SOON;
  if ("failed" in resumed) return resumeRefused(resumed.failed);
  return resumeRefused(endedSentence(resumed));
}

/** The transcript file of a run: the one the runner recorded, else the one its session note names. */
export function transcriptFileOf(run: AgentRun, info: ReturnType<typeof infoOf>): string | undefined {
  if (info?.transcript !== undefined) return info.transcript.file;
  const note = readSessionNote(runDirOf(run));
  if (note === null || note.harness !== claudeHarness.id) return undefined;
  const workDir = workDirOf(run, info) ?? process.cwd();
  return claudeHarness.sessionFile({ workDir, sessionId: note.session_id, isBox: false });
}

export class CollieAgent {
  private readonly live = new Map<string, LivePane>();
  private readonly opts: AgentOptions;

  constructor(opts: AgentOptions) {
    this.opts = opts;
  }

  /** How many panes are open. */
  paneCount(): number {
    return this.live.size;
  }

  /** How many items the agent holds for its open panes. */
  sentItemCount(): number {
    let count = 0;
    for (const pane of this.live.values()) count += pane.sent.size;
    return count;
  }

  /** The ids of the runs that have a pane. */
  runIds(): string[] {
    return [...this.live.keys()];
  }

  /** Shows the panes of every run that has one now. Call before `ready()`. */
  rebuild(): void {
    this.discover();
    this.poll();
  }

  /** Opens the panes the layout lacks and takes out the ones that no longer have a run to show. */
  discover(): void {
    const now = this.opts.now();
    const wanted: AgentRun[] = [];
    for (const project of new Set(allRuns(this.opts.host).map((run) => run.project))) {
      const runs = projectRuns(project, this.opts.host);
      for (const run of runs) if (hasPane(run, runs, now)) wanted.push(run);
    }
    wanted.sort((left, right) => (left.startedAt < right.startedAt ? 1 : left.startedAt > right.startedAt ? -1 : 0));
    const keep = wanted.slice(0, MAX_PANES);
    const keepIds = new Set(keep.map((run) => run.run));
    // A pane whose run has no pane any more goes: the run ended 60 s ago, was acknowledged, has a newer run or is 48 hours old, or it is gone from the store.
    for (const id of this.live.keys()) if (!keepIds.has(id)) this.drop(id);
    for (const run of keep) if (!this.live.has(run.run)) this.open(run);
    this.guardOrders("discover", () => this.opts.orders?.discover());
  }

  /** The order panes fail on their own: a throw there must not stop the run panes. */
  private guardOrders(what: string, run: () => void): void {
    try {
      run();
    } catch (cause) {
      this.opts.log?.(`collie: orders ${what}: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  private open(run: AgentRun): void {
    try {
      const info = infoOf(run);
      const tab = this.opts.workspace.tab(tabIdOf(run.project), { title: tabTitleOf(run.project) });
      const cwd = workDirOf(run, info);
      const options: PaneArgs = { title: ritualTitle(run), harness: PANE_HARNESS };
      if (cwd !== undefined) options.cwd = cwd;
      const handle = tab.pane(run.run, options);
      const file = transcriptFileOf(run, info);
      const pane: LivePane = {
        run,
        handle,
        stream: new ItemStream(this.opts.now),
        transcript: file === undefined ? undefined : { file, offset: 0 },
        gate: { file: join(runDirOf(run), "gate.jsonl"), offset: 0 },
        sent: new Map(),
        endSeenAt: undefined,
        isFinal: false,
        closeAt: undefined,
        shown: { state: undefined, subtitle: null, badge: "none" },
        lastOffsets: "",
        stalls: 0,
        card: undefined,
        cardHold: undefined,
        cardRaises: 0,
        isAnswering: false,
        cardNotices: 0,
      };
      this.live.set(run.run, pane);
      this.refresh(pane);
    } catch (cause) {
      this.opts.log?.(`collie: cannot show run ${run.run}: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  private drop(id: string): void {
    const pane = this.live.get(id);
    if (pane === undefined) return;
    this.live.delete(id);
    // darius's own copy of the pane's items goes with the pane.
    pane.sent.clear();
    try {
      pane.handle.close();
    } catch (cause) {
      this.opts.log?.(`collie: cannot close the pane of run ${id}: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  /** Reads what changed for every open pane and updates it. A pane that fails to read is logged and tried again at the next poll. */
  poll(): void {
    const now = this.opts.now();
    for (const [id, pane] of this.live) {
      try {
        this.refresh(pane);
        if (pane.closeAt !== undefined && now >= pane.closeAt) this.drop(id);
      } catch (cause) {
        this.opts.log?.(`collie: cannot read run ${id}: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
    }
    this.guardOrders("poll", () => this.opts.orders?.poll());
  }

  private emit(pane: LivePane, items: readonly ChatItem[]): void {
    for (const item of items) {
      const signature = JSON.stringify(item);
      if (pane.sent.get(item.id) === signature) continue;
      pane.sent.set(item.id, signature);
      pane.handle.event({ type: "item", item });
    }
  }

  /** The run as the ledger shows it now. */
  private current(pane: LivePane): AgentRun {
    const ledger = readLedgerShared(openProject(pane.run.project));
    return runsOfLedger(pane.run.project, ledger, this.opts.host).find((run) => run.run === pane.run.run) ?? pane.run;
  }

  /** Reads the next chunk of the pane's files; true when both are read to their end. */
  private readFiles(pane: LivePane): boolean {
    const info = infoOf(pane.run);
    if (pane.transcript === undefined) {
      const file = transcriptFileOf(pane.run, info);
      if (file !== undefined) pane.transcript = { file, offset: 0 };
    }
    if (pane.transcript !== undefined) for (const line of readNewLines(pane.transcript, READ_CHUNK)) this.emit(pane, pane.stream.feedTranscript(line));
    for (const line of readNewLines(pane.gate, READ_CHUNK)) this.emit(pane, pane.stream.feedGate(line));
    this.emit(pane, pane.stream.sweep());
    return (pane.transcript === undefined || isAtEnd(pane.transcript)) && isAtEnd(pane.gate);
  }

  /** Tells the SDK only what changed: every call to `state`, `subtitle` or `badge` could raise the snapshot's revision. */
  private show(pane: LivePane, view: View): void {
    const { shown, handle } = pane;
    const badge = view.badge === null ? "none" : JSON.stringify(view.badge);
    if (shown.badge !== badge) {
      handle.badge(view.badge);
      shown.badge = badge;
    }
    if (shown.subtitle !== view.subtitle) {
      handle.subtitle(view.subtitle);
      shown.subtitle = view.subtitle;
    }
    if (shown.state !== view.state) {
      handle.state(view.state);
      shown.state = view.state;
    }
  }

  private refresh(pane: LivePane): void {
    const now = this.opts.now();
    pane.run = this.current(pane);
    const { run } = pane;
    if (this.opts.cards !== undefined) this.closeStaleCard(pane);
    if (pane.isFinal && run.phase === "closed") return;
    if (pane.isFinal) pane.isFinal = false;
    const isDrained = this.readFiles(pane);
    if (run.phase === "running") this.showRunning(pane);
    if (run.phase === "held") this.showHeld(pane);
    if (run.phase === "closed") this.showEnd(pane, { now, isDrained });
  }

  private subtitleOf(run: AgentRun): string | null {
    return safeText(runSubtitle(run, infoOf(run)) ?? "", 120) || null;
  }

  private showRunning(pane: LivePane): void {
    pane.endSeenAt = undefined;
    pane.closeAt = undefined;
    pane.stalls = 0;
    this.show(pane, { state: "working", subtitle: this.subtitleOf(pane.run), badge: null });
  }

  private showHeld(pane: LivePane): void {
    const { run } = pane;
    pane.endSeenAt = undefined;
    pane.closeAt = undefined;
    pane.stalls = 0;
    this.emit(pane, [{ id: heldItemId(run), kind: "notice", text: safeText(questionsText(run), REPLY_CHARS) }]);
    this.show(pane, { state: "waiting", subtitle: this.subtitleOf(run), badge: { text: "held" } });
    if (this.opts.cards !== undefined && pane.cardHold !== run.holdFrom && !run.isAnswered && !pane.isAnswering) {
      pane.cardHold = run.holdFrom;
      pane.cardRaises = 0;
      this.raiseCard(pane);
    }
  }

  // --- question cards (0.152.0) --------------------------------------------------------------

  /** The ask ids of the cards that are open now. */
  openCardIds(): string[] {
    return [...this.live.values()].flatMap((pane) => (pane.card?.isOpen === true ? [pane.card.askId] : []));
  }

  /** Raises the next card of the pane's current hold, when it fits and the hold has raises left. */
  private raiseCard(pane: LivePane): void {
    const { run } = pane;
    if (pane.card?.isOpen === true) return;
    if (pane.cardRaises >= MAX_CARD_RAISES) {
      this.noteCapped(pane);
      return;
    }
    const card = cardFor(run, ritualTitle(run), heldItemId(run), pane.cardRaises);
    // More than 6 questions or a text that does not fit: the held notice stays the only way, as before.
    if (card === undefined) return;
    const askId = askIdFor(run.run, card.input.toolCallId);
    pane.cardRaises += 1;
    const open: OpenCard = { askId, holdFrom: run.holdFrom, numbers: card.numbers, isOpen: true, isClosedHere: false };
    pane.card = open;
    try {
      pane.handle.ask(card.input).then(
        (reply) => this.onReply(pane, open, reply),
        () => {
          // Closed without an answer: by darius (answered elsewhere, no longer held), or the pane went. Nothing to do.
          open.isOpen = false;
        },
      );
    } catch (cause) {
      open.isOpen = false;
      this.opts.log?.(`collie: cannot raise the card of run ${run.run}: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  /**
   * The hold reached the raise cap: one notice, and a note in the run dir, so darius's own push for the hold goes out
   * at the next flush even with `own_push` false (src/core/alerts.ts).
   */
  private noteCapped(pane: LivePane): void {
    const { run } = pane;
    const file = join(runDirOf(run), CARD_NOTE);
    try {
      const capped = cappedHolds(file);
      if (capped.includes(run.holdFrom)) return;
      writeFileSync(file, `${JSON.stringify({ capped: [...capped, run.holdFrom] })}\n`);
      this.cardNotice(pane, run.holdFrom, "No more cards for this hold. Answer in darius or the web app.");
    } catch (cause) {
      this.opts.log?.(`collie: cannot write ${CARD_NOTE} for run ${run.run}: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  /** Closes the pane's open card when its hold is over: no longer held, a newer hold, or answered in the ledger. */
  private closeStaleCard(pane: LivePane): void {
    const { card, run } = pane;
    if (card === undefined || !card.isOpen) return;
    const isOver = run.phase !== "held" || run.holdFrom !== card.holdFrom;
    if (!isOver && !run.isAnswered) return;
    card.isClosedHere = true;
    card.isOpen = false;
    const reply = isOver ? undefined : replyOfLedger(card, run.answers);
    try {
      if (reply === undefined || !pane.handle.decideAsk(card.askId, reply)) pane.handle.decideAsk(card.askId);
    } catch {
      // An answer the card's shape refuses: close it without one.
      pane.handle.decideAsk(card.askId);
    }
  }

  /** One notice of the answer path, with an id of its own. */
  private cardNotice(pane: LivePane, holdFrom: number, text: string): void {
    pane.cardNotices += 1;
    this.emit(pane, [{ id: safeId(`card-${String(holdFrom)}-${String(pane.cardNotices)}`), kind: "notice", text: safeText(text, REPLY_CHARS) }]);
  }

  /** The phone answered a card. Never blocks the poll: the save runs as its own guarded step. */
  private onReply(pane: LivePane, card: OpenCard, reply: CardAnswer): void {
    card.isOpen = false;
    if (card.isClosedHere || this.live.get(pane.run.run) !== pane) return;
    pane.isAnswering = true;
    void this.saveReply(pane, card, reply)
      .catch((cause: unknown) => {
        const message = cause instanceof Error ? cause.message : String(cause);
        this.opts.log?.(`collie: the answer to run ${pane.run.run} could not be saved: ${message}`);
        this.cardNotice(pane, card.holdFrom, `The answer could not be saved: ${message}`);
      })
      .finally(() => {
        pane.isAnswering = false;
      });
  }

  private async saveReply(pane: LivePane, card: OpenCard, reply: CardAnswer): Promise<void> {
    const hooks = this.opts.cards;
    if (hooks === undefined) return;
    const answers = answersOf(card, reply);
    if (answers === undefined) {
      this.cardNotice(pane, card.holdFrom, NOT_USABLE);
      this.raiseCard(pane);
      return;
    }
    // Answered elsewhere since the card was raised: write nothing.
    const now = this.current(pane);
    if (now.phase !== "held" || now.holdFrom !== card.holdFrom || now.isAnswered) {
      this.cardNotice(pane, card.holdFrom, ANSWERED_ELSEWHERE);
      return;
    }
    const outcome = await hooks.answer({ project: now.project, run: now.run, answers, who: PHONE_WHO });
    if ("refused" in outcome) {
      if (outcome.refused.notHeld) {
        this.cardNotice(pane, card.holdFrom, ANSWERED_ELSEWHERE);
        return;
      }
      this.opts.log?.(`collie: the answer to run ${now.run} was refused: ${outcome.refused.error}`);
      this.cardNotice(pane, card.holdFrom, `The answer was not saved: ${outcome.refused.error.replace(/[.\s]+$/u, "")}. Answer again.`);
      pane.run = this.current(pane);
      if (pane.run.phase === "held" && pane.run.holdFrom === card.holdFrom && !pane.run.isAnswered) this.raiseCard(pane);
      return;
    }
    this.cardNotice(pane, card.holdFrom, resumeWords(outcome.resumed));
  }

  /** True when the pane may be finalized: its files are read to the end, or a reader that cannot move has stood still for MAX_STALLS polls. */
  private canFinalize(pane: LivePane, isDrained: boolean): boolean {
    if (isDrained) return true;
    const offsets = `${String(pane.transcript?.offset ?? -1)}:${String(pane.gate.offset)}`;
    pane.stalls = offsets === pane.lastOffsets ? pane.stalls + 1 : 0;
    pane.lastOffsets = offsets;
    return pane.stalls >= MAX_STALLS;
  }

  /** `{ items: N }` in the run dir: the count the history list shows without opening a transcript. A failure to write is not the run's. */
  private writeNote(pane: LivePane): void {
    try {
      writeFileSync(join(runDirOf(pane.run), COLLIE_NOTE), `${JSON.stringify({ items: pane.sent.size })}\n`);
    } catch (cause) {
      this.opts.log?.(`collie: cannot write ${COLLIE_NOTE} for run ${pane.run.run}: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  private showEnd(pane: LivePane, at: { now: number; isDrained: boolean }): void {
    const { run } = pane;
    const { now } = at;
    pane.endSeenAt ??= now;
    // The first poll that sees the end only read the files; a later one, after the settle time and once the
    // files are read to their end (a long transcript takes several polls), finalizes.
    if (now - pane.endSeenAt < END_SETTLE_MS) return;
    if (!this.canFinalize(pane, at.isDrained)) return;
    this.emit(pane, pane.stream.flush());
    if (run.outcome === "failed") {
      this.emit(pane, [{ id: "failed", kind: "notice", text: safeText(failureReason(run), REPLY_CHARS) }]);
      this.show(pane, { state: "idle", subtitle: this.subtitleOf(run), badge: { text: "failed" } });
      this.writeNote(pane);
      pane.isFinal = true;
      return;
    }
    this.emit(pane, [endItem(run)]);
    this.show(pane, { state: "idle", subtitle: safeText(endLine(run), 120), badge: null });
    this.writeNote(pane);
    pane.isFinal = true;
    const endedMs = run.completedAt === undefined ? now : Date.parse(run.completedAt);
    pane.closeAt = (Number.isNaN(endedMs) ? now : endedMs) + 60_000;
  }
}
