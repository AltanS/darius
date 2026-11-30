/**
 * Order panes (0.155.0, docs/collie.md, "Orders"): the operator talks to a djinn from the phone. One pane per open
 * order of a project whose order ritual has its home on this host, created in the last ORDER_DAYS_MS; one starter
 * per such project for a new order; and draft panes, which the starter makes and which become an order's pane at
 * their first text. The run panes of src/collie/agent.ts stay as they are: a run of an order shows there too, live.
 *
 * Like the agent, `OrderPanes` has no timer and no clock of its own: the agent calls `discover()` and `poll()` in
 * its own ticks. The reads are the injected hooks (src/collie/order-hooks.ts), each a cached ledger read. The two
 * acts (`addOrder`, `continueOrder`) may take seconds (a worktree is made), so a send starts them as a guarded async
 * step and returns: the poll never waits for an act.
 *
 * Every text goes through `safeText` before the SDK sees it. Send and starters exist only with the cards' caller
 * rule (src/collie/sdk.ts, ORDERS_CAPS); this file never opens a cap itself.
 */

import { safeText } from "../core/transcript.ts";
import { endLine, failureReason, findingsText, PANE_HARNESS, runSubtitle, tabIdOf, tabTitleOf, type PaneSet } from "./agent.ts";
import { PHONE_WHO } from "./cards.ts";
import { MARKDOWN_CHARS, REPLY_CHARS } from "./items.ts";
import type { OrderAct, OrderHooks, OrderView } from "./order-hooks.ts";
import { infoOf, projectRuns, type AgentRun } from "./runs.ts";
import { HttpError, safeId, type Badge, type ChatItem, type PaneHandle, type PaneState, type Starter, type WorkspaceHandle } from "./sdk.ts";
import { GLOBAL_PROJECT, listProjects } from "../core/store.ts";

/** How old an open order may be and still get a pane. */
export const ORDER_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
/** How long a draft without a text stays open. */
export const DRAFT_MS = 60 * 60 * 1000;
/** The most order panes shown: with the agent's MAX_PANES and MAX_DRAFTS it stays under the wire's 256. */
export const MAX_ORDER_PANES = 40;
/** The most drafts open at once. */
export const MAX_DRAFTS = 8;
/** The id of a draft's one notice. */
const HINT_ID = "draft-hint";

/** The refusals of a send, by order state. The SDK hands each to the phone as an error of the send. */
export const STILL_WORKING = "The djinn is still working. Send your text when it waits for you.";
export const ANSWER_HOLD = "The djinn waits for an answer to its hold. Answer the card on the run's pane first.";
export const ORDER_CLOSED = "This order is closed.";
export const STILL_SENDING = "darius is still passing on your last text. Wait a moment.";

/** The one notice of a draft pane. */
export function draftHint(project: string): string {
  return `Type the task for the djinn of ${project}. darius starts it at once in a new worktree.`;
}

/** The pane id of an order. */
export function orderPaneId(order: string): string {
  return safeId(`order-${order}`);
}

/** The starter id of a project's new order. */
export function starterIdOf(project: string): string {
  return safeId(`order-new-${project}`);
}

/** `3 commits on darius/order-o-20261130-ab12`. */
export function commitsWords(view: Pick<OrderView, "commits" | "branch">): string {
  const count = view.commits.length;
  return `${String(count)} commit${count === 1 ? "" : "s"} on ${view.branch}`;
}

export interface OrderPanesOptions {
  workspace: WorkspaceHandle;
  host: string;
  now: () => number;
  log?: (line: string) => void;
  hooks: OrderHooks;
  /** Sets the phone's starters (the SDK's `starters`). */
  starters: (list: Starter[]) => void;
}

interface OrderPane {
  paneId: string;
  project: string;
  /** The order it shows; undefined while it is a draft. */
  order: string | undefined;
  handle: PaneHandle;
  /** The order as the last read showed it. */
  view: OrderView | undefined;
  /** What darius sent per item id, so an unchanged item is not sent again. */
  sent: Map<string, string>;
  shown: { state: PaneState | undefined; subtitle: string | null; badge: string };
  /** An act of this pane is on its way: a second text waits. */
  isActing: boolean;
  /** A draft closes at this time (ms) when it got no text. */
  draftUntil: number | undefined;
  notices: number;
}

/** What an order pane is made with: never sent while it works or waits (`sendWhenIdleOnly`). */
interface OrderPaneArgs {
  title: string;
  harness: string;
  cwd?: string;
  sessionId: string | null;
  sendWhenIdleOnly: boolean;
}

/** What a pane shows. */
interface View {
  state: PaneState;
  subtitle: string | null;
  badge: Badge | null;
}

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** True when `text` may stand as a request id on a user item: the phone's own ids always do. */
function isSafeId(text: string): boolean {
  return safeId(text) === text;
}

export class OrderPanes implements PaneSet {
  private readonly opts: OrderPanesOptions;
  /** The open panes by pane id: order panes and drafts. */
  private readonly panes = new Map<string, OrderPane>();
  /** The pane that shows an order, by order id: `order-<id>`, or the draft it came from. */
  private readonly byOrder = new Map<string, string>();
  private startersShown = "";
  private drafts = 0;

  constructor(opts: OrderPanesOptions) {
    this.opts = opts;
  }

  paneCount(): number {
    return this.panes.size;
  }

  /** The ids of the open panes, for a test. */
  paneIds(): string[] {
    return [...this.panes.keys()];
  }

  /** The projects whose orders this host shows: an `[orders]` table and the order ritual's home here. */
  private homeProjects(): string[] {
    const projects: string[] = [];
    for (const project of listProjects()) {
      if (project === GLOBAL_PROJECT) continue;
      try {
        const config = this.opts.hooks.ordersConfigOf(project);
        if (config !== undefined && this.opts.hooks.homeHostOf(project, config.ritual) === this.opts.host) projects.push(project);
      } catch (cause) {
        this.opts.log?.(`collie: cannot read the orders of ${project}: ${errorText(cause)}`);
      }
    }
    return projects;
  }

  /** Lays out the starters and the panes of the open orders; takes out the panes of closed, old or gone orders. */
  discover(): void {
    const now = this.opts.now();
    const since = new Date(now - ORDER_DAYS_MS).toISOString();
    const projects = this.homeProjects();
    this.showStarters(projects);
    const wanted: OrderView[] = [];
    for (const project of projects) {
      try {
        for (const view of this.opts.hooks.listOrders(project)) if (view.state !== "closed" && view.createdAt >= since) wanted.push(view);
      } catch (cause) {
        this.opts.log?.(`collie: cannot list the orders of ${project}: ${errorText(cause)}`);
      }
    }
    wanted.sort((left, right) => (left.createdAt < right.createdAt ? 1 : left.createdAt > right.createdAt ? -1 : 0));
    const keep = new Map(wanted.slice(0, MAX_ORDER_PANES).map((view) => [view.order, view]));
    for (const pane of this.panes.values()) if (pane.order !== undefined && !keep.has(pane.order) && !pane.isActing) this.drop(pane);
    for (const view of keep.values()) if (!this.byOrder.has(view.order)) this.open(view);
  }

  /** Reads the open orders again and updates each pane; closes drafts that got no text in time. */
  poll(): void {
    const now = this.opts.now();
    const lists = new Map<string, readonly OrderView[]>();
    for (const pane of this.panes.values()) {
      try {
        if (pane.order === undefined) {
          if (pane.draftUntil !== undefined && now >= pane.draftUntil && !pane.isActing) this.drop(pane);
          continue;
        }
        const list = lists.get(pane.project) ?? this.opts.hooks.listOrders(pane.project);
        lists.set(pane.project, list);
        const view = list.find((one) => one.order === pane.order);
        // A closed or gone order keeps what it shows until the next discover takes it out.
        if (view !== undefined) pane.view = view;
        this.refresh(pane);
      } catch (cause) {
        this.opts.log?.(`collie: cannot read order pane ${pane.paneId}: ${errorText(cause)}`);
      }
    }
  }

  // --- the layout ----------------------------------------------------------------------------

  /** One starter per home project; the SDK is told only about a change, as each call raises the snapshot's revision. */
  private showStarters(projects: readonly string[]): void {
    const list: Starter[] = projects.map((project) => ({
      id: starterIdOf(project),
      label: safeText(`New order: ${project}`, 120),
      run: () => Promise.resolve({ paneId: this.openDraft(project) }),
    }));
    const signature = JSON.stringify(list.map((starter) => [starter.id, starter.label]));
    if (signature === this.startersShown) return;
    this.startersShown = signature;
    this.opts.starters(list);
  }

  private newPane(project: string, paneId: string, options: { title: string; cwd?: string; sessionId: string | null }): OrderPane {
    const tab = this.opts.workspace.tab(tabIdOf(project), { title: tabTitleOf(project) });
    const args: OrderPaneArgs = {
      title: options.title,
      harness: PANE_HARNESS,
      sessionId: options.sessionId,
      sendWhenIdleOnly: true,
    };
    if (options.cwd !== undefined) args.cwd = options.cwd;
    const handle = tab.pane(paneId, args);
    const pane: OrderPane = {
      paneId,
      project,
      order: undefined,
      handle,
      view: undefined,
      sent: new Map(),
      shown: { state: undefined, subtitle: null, badge: "none" },
      isActing: false,
      draftUntil: undefined,
      notices: 0,
    };
    handle.onSend((text, context) => this.onSend(pane, text, context.requestId));
    this.panes.set(paneId, pane);
    return pane;
  }

  private open(view: OrderView): void {
    try {
      const paneId = orderPaneId(view.order);
      const pane = this.newPane(view.project, paneId, { title: safeText(`order: ${view.title}`, 200), cwd: view.worktree, sessionId: safeId(view.order) });
      pane.order = view.order;
      pane.view = view;
      this.byOrder.set(view.order, paneId);
      this.refresh(pane);
    } catch (cause) {
      this.opts.log?.(`collie: cannot show order ${view.order}: ${errorText(cause)}`);
    }
  }

  /** The starter's act: a new draft pane in the project's tab, idle, with one notice. Returns its pane id. */
  private openDraft(project: string): string {
    const open = [...this.panes.values()].filter((pane) => pane.order === undefined).length;
    if (open >= MAX_DRAFTS) throw new Error(`${String(MAX_DRAFTS)} drafts are open already. Type into one of them.`);
    this.drafts += 1;
    const now = this.opts.now();
    // Drafts are not rebuilt after a restart, so the pane id need only be new in this process.
    const paneId = safeId(`draft-${project}-${now.toString(36)}-${String(this.drafts)}`);
    const pane = this.newPane(project, paneId, { title: safeText(`New order: ${project}`, 200), sessionId: null });
    pane.draftUntil = now + DRAFT_MS;
    this.emit(pane, [{ id: HINT_ID, kind: "notice", text: safeText(draftHint(project), REPLY_CHARS) }]);
    this.show(pane, { state: "idle", subtitle: null, badge: null });
    return paneId;
  }

  private drop(pane: OrderPane): void {
    this.panes.delete(pane.paneId);
    if (pane.order !== undefined && this.byOrder.get(pane.order) === pane.paneId) this.byOrder.delete(pane.order);
    pane.sent.clear();
    try {
      pane.handle.close();
    } catch (cause) {
      this.opts.log?.(`collie: cannot close order pane ${pane.paneId}: ${errorText(cause)}`);
    }
  }

  // --- what a pane shows -----------------------------------------------------------------------

  private emit(pane: OrderPane, items: readonly ChatItem[]): void {
    for (const item of items) {
      const signature = JSON.stringify(item);
      if (pane.sent.get(item.id) === signature) continue;
      pane.sent.set(item.id, signature);
      pane.handle.event({ type: "item", item });
    }
  }

  private show(pane: OrderPane, view: View): void {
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

  private notice(pane: OrderPane, text: string): void {
    pane.notices += 1;
    this.emit(pane, [{ id: safeId(`notice-${String(pane.notices)}`), kind: "notice", text: safeText(text, REPLY_CHARS) }]);
  }

  /** The runs of the order's project that this host started, by id: for the findings, the failure reason, the login. */
  private runsOf(project: string): Map<string, AgentRun> {
    return new Map(projectRuns(project, this.opts.host).map((run) => [run.run, run]));
  }

  private refresh(pane: OrderPane): void {
    const { view } = pane;
    if (view === undefined) return;
    const runs = this.runsOf(view.project);
    this.emit(pane, itemsOf(view, runs));
    // While an act is on its way the pane says so; the ledger has the new state once the act returned.
    if (pane.isActing) {
      this.show(pane, { state: "working", subtitle: "sending", badge: null });
      return;
    }
    this.show(pane, viewOf(view, runs));
  }

  // --- talking ------------------------------------------------------------------------------------

  /**
   * The phone sent text to an order pane or a draft. A refusal by state throws (the SDK answers the send with it).
   * Otherwise the act starts as its own guarded step and the send returns at once; the act's refusal is a notice.
   */
  private onSend(pane: OrderPane, text: string, requestId: string): void {
    if (this.panes.get(pane.paneId) !== pane) throw refusal("This conversation is closed.");
    if (pane.isActing) throw refusal(STILL_SENDING);
    const order = pane.order;
    if (order !== undefined) {
      // A fresh read: the phone may have seen the pane idle before the last poll. The list holds open orders only.
      const view = this.freshView(pane.project, order);
      if (view !== undefined) pane.view = view;
      const why = sendRefusal(view);
      if (why !== undefined) throw refusal(why);
    }
    if (pane.draftUntil !== undefined) pane.draftUntil = this.opts.now() + DRAFT_MS;
    const item: ChatItem = { id: saidId(requestId), kind: "user", text: safeText(text, REPLY_CHARS), ts: new Date(this.opts.now()).toISOString() };
    if (isSafeId(requestId)) item.requestId = requestId;
    this.emit(pane, [item]);
    pane.isActing = true;
    this.show(pane, { state: "working", subtitle: "sending", badge: null });
    void this.act(pane, text, requestId)
      .then((outcome) => this.settle(pane, outcome))
      .catch((cause: unknown) => {
        this.opts.log?.(`collie: the text to order pane ${pane.paneId} could not be passed on: ${errorText(cause)}`);
        this.notice(pane, `darius could not pass on the text: ${errorText(cause)}`);
      })
      .finally(() => {
        pane.isActing = false;
        if (this.panes.get(pane.paneId) !== pane) return;
        if (pane.view === undefined) {
          this.show(pane, { state: "idle", subtitle: null, badge: null });
          return;
        }
        this.refreshQuietly(pane);
      });
  }

  /** The open order as the ledger has it now; undefined when it is closed or gone. A read that fails refuses the send. */
  private freshView(project: string, order: string): OrderView | undefined {
    try {
      return this.opts.hooks.listOrders(project).find((one) => one.order === order);
    } catch (cause) {
      this.opts.log?.(`collie: cannot read the orders of ${project}: ${errorText(cause)}`);
      throw refusal("darius cannot read this order now. Try again in a moment.");
    }
  }

  private act(pane: OrderPane, text: string, requestId: string): Promise<OrderAct> {
    const { hooks } = this.opts;
    if (pane.order === undefined) return hooks.addOrder({ project: pane.project, text, who: PHONE_WHO, key: requestId });
    return hooks.continueOrder({ project: pane.project, order: pane.order, text, who: PHONE_WHO, key: requestId });
  }

  /** The act's answer: a refusal is a notice (a draft stays a draft); a new order turns the draft into its pane. */
  private settle(pane: OrderPane, outcome: OrderAct): void {
    if ("refused" in outcome) {
      this.notice(pane, outcome.refused);
      return;
    }
    if (pane.order === undefined) this.adopt(pane, outcome.order);
    const view = this.opts.hooks.listOrders(pane.project).find((one) => one.order === outcome.order);
    if (view !== undefined) pane.view = view;
  }

  /** A draft becomes the pane of its new order: same pane id. An order shown elsewhere already keeps that pane. */
  private adopt(pane: OrderPane, order: string): void {
    const other = this.byOrder.get(order);
    if (other !== undefined && other !== pane.paneId) {
      this.notice(pane, `This text belongs to order ${order}, which has its own conversation.`);
      pane.draftUntil = this.opts.now() + DRAFT_MS;
      return;
    }
    pane.order = order;
    pane.draftUntil = undefined;
    this.byOrder.set(order, pane.paneId);
  }

  private refreshQuietly(pane: OrderPane): void {
    try {
      this.refresh(pane);
    } catch (cause) {
      this.opts.log?.(`collie: cannot read order pane ${pane.paneId}: ${errorText(cause)}`);
    }
  }
}

/** An error the SDK answers a send with: 409, with the sentence as its message. */
function refusal(message: string): Error {
  return new HttpError(409, "not-supported", { message });
}

/** Why a send to an order in this state is refused; undefined when it may go on (idle or failed). */
export function sendRefusal(view: OrderView | undefined): string | undefined {
  if (view === undefined) return ORDER_CLOSED;
  switch (view.state) {
    case "idle":
    case "failed":
      return undefined;
    case "queued":
    case "running":
      return STILL_WORKING;
    case "held":
      return ANSWER_HOLD;
    case "closed":
      return ORDER_CLOSED;
  }
}

/** The item id of a text the phone sent: the same before and after the ledger has it, and after a restart. */
function saidId(key: string): string {
  return safeId(`said-${key}`);
}

/** One ended run as one item: a failed run's reason as a notice, else the result line and the findings. */
function runItem(run: OrderView["runs"][number], agentRun: AgentRun | undefined): ChatItem | undefined {
  if (run.phase !== "closed") return undefined;
  const id = safeId(`run-${run.run}`);
  if (run.outcome === "failed") {
    const reason = agentRun === undefined ? `The run failed.${run.result === undefined ? "" : ` ${run.result}`}` : failureReason(agentRun);
    return { id, kind: "notice", text: safeText(reason, REPLY_CHARS), ts: run.at };
  }
  const line = agentRun === undefined ? (run.result ?? `result: ${run.outcome ?? "complete"}`) : endLine(agentRun);
  const findings = agentRun === undefined ? "" : findingsText(agentRun).trim();
  const item: ChatItem = { id, kind: "markdown", text: safeText(findings === "" ? line : `${line}\n\n${findings}`, MARKDOWN_CHARS) };
  item.ts = agentRun?.completedAt ?? run.at;
  return item;
}

/** The items of an order, oldest first: each operator text, each ended run. */
export function itemsOf(view: OrderView, runs: ReadonlyMap<string, AgentRun>): ChatItem[] {
  const timed: { at: string; rank: number; item: ChatItem }[] = [];
  for (const [index, turn] of view.turns.entries()) {
    const isPhone = turn.who === PHONE_WHO && turn.key !== undefined;
    const item: ChatItem = { id: isPhone ? saidId(turn.key ?? "") : safeId(`turn-${String(index)}`), kind: "user", text: safeText(turn.text, REPLY_CHARS), ts: turn.at };
    if (isPhone && turn.key !== undefined && isSafeId(turn.key)) item.requestId = turn.key;
    timed.push({ at: turn.at, rank: 0, item });
  }
  for (const run of view.runs) {
    const item = runItem(run, runs.get(run.run));
    if (item !== undefined) timed.push({ at: run.at, rank: 1, item });
  }
  timed.sort((left, right) => (left.at < right.at ? -1 : left.at > right.at ? 1 : left.rank - right.rank));
  return timed.map((entry) => entry.item);
}

/** The state, subtitle and badge of an order. */
export function viewOf(view: OrderView, runs: ReadonlyMap<string, AgentRun>): View {
  const current = view.runs.findLast((run) => run.phase !== "closed");
  const agentRun = current === undefined ? undefined : runs.get(current.run);
  const login = agentRun === undefined ? null : safeText(runSubtitle(agentRun, infoOf(agentRun)) ?? "", 120) || null;
  const commits = safeText(commitsWords(view), 120);
  switch (view.state) {
    case "queued":
      return { state: "working", subtitle: "queued", badge: null };
    case "running":
      return { state: "working", subtitle: login, badge: null };
    case "held":
      return { state: "waiting", subtitle: login, badge: { text: "held" } };
    case "idle":
      return { state: "idle", subtitle: commits, badge: null };
    case "failed":
      return { state: "idle", subtitle: commits, badge: { text: "failed" } };
    case "closed":
      return { state: "idle", subtitle: commits, badge: { text: "closed" } };
  }
}
