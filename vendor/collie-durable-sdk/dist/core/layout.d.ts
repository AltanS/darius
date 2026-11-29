import type { SeededAsk } from "./journal.ts";
import { type ReceiptStore, Receipts } from "./receipts.ts";
import type { ActionContext, Answer, AnswerResult, Ask, AskInput, AskOutcome, Badge, ChoiceAnswer, ChoiceAskInput, CloseTarget, ClosedBy, ConversationRow, DecidedBy, EventsReply, Field, FormAnswer, FormAskInput, HistoryProvider, Item, Option, PaneAction, PaneInfo, PaneRef, PermissionAnswer, PermissionAskInput, Progress, TextAnswer, TextAskInput, PaneState, ProgramEvent, ProgramHooks, SessionEvent, Snapshot, Starter, ToolCall } from "./types.ts";
export declare const DEFAULT_TAIL = 500;
/** The newest events a pane keeps. The wire promises no more than 1000. */
export declare const MAX_TAIL: 1000;
/** At least 128 bits of randomness, as 32 hex characters. */
export declare const mintId: () => string;
/**
 * The ask id of a tool call: SHA-256 over the pane id and the tool call id, as hex, the first 32 characters
 * (128 bits). It is not random on purpose. A program that raises the same tool call again after a restart gets
 * the same id, so an answer the phone sent across the wake lands (WIRE.md section 6, ADR 0100). The two ids are
 * joined with a newline, which the id rule keeps out of both, so no two pairs share an input.
 */
export declare const askIdFor: (paneId: string, toolCallId: string) => string;
/**
 * An ask closed with no answer from the phone. `by` is the wire's word (`stopped`); `decidedBy` says who closed it: the
 * program (a stop, a close, an abort signal) or the clock past the ask's `expiresAt` (`timeout`, WIRE.md 7.3).
 */
export declare class AskClosed extends Error {
    readonly by: ClosedBy;
    readonly decidedBy: DecidedBy;
    constructor(by: ClosedBy, decidedBy?: DecidedBy);
}
/** How many decided asks a pane remembers, newest first, so a second answer gets 409 `decided` with the first outcome. */
export declare const DECIDED_KEPT = 500;
/** The phone sent an answer that picks an id the ask does not offer. The server maps it to 400 `bad-option`. */
export declare class BadAnswer extends Error {
    readonly code: "bad-option" | "bad-body";
}
/** The phone sent an answer of the wrong shape for the ask: a text over its `maxLength`, a missing required field. 400 `bad-body`. */
export declare class BadAnswerBody extends BadAnswer {
    readonly code = "bad-body";
}
/**
 * What a host with no process of its own gives an ask it seeded ({@link PaneHandle.seedAsk}): the place an answer goes.
 * The pane has no promise to resolve for such an ask, so `answer` writes the answer where the host keeps its facts,
 * reads back who won, and says so.
 */
export interface AskSink {
    /** `revision` is the one of the open ask; the caller has checked it against the phone's. Either method may return a promise. */
    answer(askId: string, revision: number, answer: Answer, requestId: string): SinkReply | Promise<SinkReply>;
}
/**
 * What an {@link AskSink} says. `taken`: this answer stands (`at`, an ISO stamp, is when the host recorded it; absent,
 * the pane reads the clock). Not taken: the ask was decided first, with that outcome (409 `decided`), or the host does
 * not know the ask any more (`too-late`).
 */
export type SinkReply = {
    taken: true;
    at?: string;
} | {
    taken: false;
    decided: AskOutcome;
} | {
    taken: false;
    tooLate: true;
};
/** An answer through a sink found the ask decided already. The server maps it to 409 `decided` with the first outcome. */
export declare class AnswerDecided extends Error {
    readonly outcome: AskOutcome;
    constructor(outcome: AskOutcome);
}
/** What a pane can be made with besides its title and harness. Every field is optional; left out, the pane is the memory pane. */
export interface PaneOptions {
    cwd?: string;
    sessionId?: string | null;
    /**
     * The pane's turn id, fixed by the host. A pane made without one mints a new id whenever it goes from not working to
     * working. A pane made with one keeps it: a host that derives its state from a log rebuilds the pane on every
     * request, so the turn id is a fact it computes, not an event the pane sees.
     */
    turnId?: string;
    /** True: `canSend` is false while the pane works or waits. For a host that cannot steer a running turn. */
    sendWhenIdleOnly?: boolean;
    /**
     * The pane's events cursor, fixed by the host: a whole number that rises whenever anything the pane shows changes. A
     * host that rebuilds the pane from its log on every request cannot replay the events between two cursors, so a read
     * at exactly this cursor (and this epoch) gets no events, and any other read gets the reset view with this cursor as
     * `next` (WIRE.md 7.2 allows a reset for any cursor). Left out, the pane counts its own events.
     */
    cursor?: number;
}
export declare function cleanItem(item: Item): Item;
/**
 * One row of the program's conversation list (WIRE.md 7.16), checked and cut to the wire's caps. An id that breaks the
 * id rule, a start that is not an ISO stamp, an unknown state or an item count that is not a whole number is a
 * TypeError: the program made a mistake, and the wire never carries what the adapter would drop.
 */
export declare function cleanConversationRow(row: ConversationRow): ConversationRow;
/** What a program may change in an open ask (WIRE.md 7.14). Its kind and its ids stay. */
export interface AskPatch {
    title?: string;
    reason?: string;
    tool?: ToolCall;
    options?: Option[];
    placeholder?: string;
    maxLength?: number;
    fields?: Field[];
}
export interface SendContext {
    /** Join the running turn (true) or wait for the next one (false). On an idle pane: no effect. */
    steer: boolean;
    /** Pass it on to the program's own input call, for example Pi Durable's `submit({ requestId })`. */
    requestId: string;
}
export interface PaneHandle {
    readonly id: string;
    /** The conversation id the program's history serves this pane under (WIRE.md 7.16), or null. */
    readonly sessionId: string | null;
    /** The newest turn: the running one, or the last one that ran. */
    readonly turnId: string;
    /** Every open ask, oldest first, at most 50. */
    readonly openAsks: Ask[];
    state(s: PaneState): void;
    /**
     * One line under the conversation's title (WIRE.md 7.11), cut to 120 characters. `null` clears it. The revision
     * rises only when what the phone reads changes.
     */
    subtitle(text: string | null): void;
    /**
     * A small mark next to the title (WIRE.md 7.11): `{ count }` with an integer from 0 to 9999, or `{ text }` of at
     * most 12 characters. `null` clears it. A bad count is a RangeError. The revision rises only on a change.
     */
    badge(value: Badge | null): void;
    /**
     * How far a working conversation is (WIRE.md 7.12): `{ kind: "steps", steps }` with 1 to 12 steps (more are left
     * out), or `{ kind: "percent", value, label? }` with a value from 0 to 100. `null` clears it; the program owns
     * clearing, and the phone draws it only while the pane works or waits. A bad shape is a TypeError or RangeError.
     * The revision rises only on a change.
     */
    progress(value: Progress | null): void;
    event(e: ProgramEvent): void;
    /**
     * Sets the pane to `waiting`, emits `ask`, resolves with the phone's answer. Without an `id`, the ask id comes
     * from the pane and the tool call ({@link askIdFor}), so it is the same after a restart.
     */
    ask(ask: PermissionAskInput, opts?: {
        signal?: AbortSignal;
    }): Promise<PermissionAnswer>;
    /** A `choice` ask (WIRE.md 7.14): resolves with `{ optionIds }`, one id unless the ask is `multiple`. */
    ask(ask: ChoiceAskInput, opts?: {
        signal?: AbortSignal;
    }): Promise<ChoiceAnswer>;
    /** A `text` ask: resolves with `{ text }`. */
    ask(ask: TextAskInput, opts?: {
        signal?: AbortSignal;
    }): Promise<TextAnswer>;
    /** A `form` ask: resolves with `{ values }`, keyed by field id. */
    ask(ask: FormAskInput, opts?: {
        signal?: AbortSignal;
    }): Promise<FormAnswer>;
    ask(ask: AskInput, opts?: {
        signal?: AbortSignal;
    }): Promise<Answer>;
    /** Change an open ask in place. Its revision rises by one. False when the ask is not open. */
    updateAsk(askId: string, patch: AskPatch): boolean;
    /**
     * The program decided an open ask itself, somewhere other than the phone (WIRE.md 7.3): it closes with
     * `decidedBy: "program"`, so the phone says it was decided in the program, not that it stopped. With `answer`, the
     * waiting `ask()` resolves with it, as if the phone had sent it; without, it rejects with `AskClosed` (`decidedBy`
     * `program`). A later answer from the phone gets 409 `decided`. False when the ask is not open.
     */
    decideAsk(askId: string, answer?: Answer): boolean;
    /** The first decision of an ask this pane closed, with who and when, or undefined for one it never raised or forgot. */
    outcomeOf(askId: string): AskOutcome | undefined;
    /**
     * Open an ask a host read from its own durable record (`foldJournal`), not one a program raised: it has no promise
     * and no timer. The pane goes to `waiting` and shows the ask, as `ask()` would. An answer from the phone goes to
     * `sink.answer`, and is `taken` only when the sink says this answer stands. An ask past its `expiresAt` closes at the
     * next read, decided by `timeout` at exactly `expiresAt`, so every instance of the host says the same. The ask is
     * checked as `ask()` checks it: a bad record is a TypeError. Nothing else moves: no `lastActiveAt`, no revision.
     */
    seedAsk(record: SeededAsk, sink: AskSink): void;
    /** Remember the first outcome of asks decided before this pane existed, oldest first, so a late tap gets 409 `decided`. */
    seedDecided(outcomes: ReadonlyMap<string, AskOutcome>): void;
    onSend(fn: (text: string, o: SendContext) => void | Promise<void>): void;
    onAbort(fn: (o: {
        requestId: string;
    }) => void | Promise<void>): void;
    /**
     * Set the pane's belt actions (WIRE.md 7.10): at most 4, each with an id, a label of at most 16 characters
     * and an optional icon, `busy` and `disabled`. `null` or an empty list clears them. `rev` rises only when the
     * list changed. An id that breaks the id rule throws.
     */
    actions(list: PaneAction[] | null): void;
    /** Run a tap on one of the pane's actions. Return `false` to refuse it (422 `action-refused`). */
    onAction(fn: (o: ActionContext) => boolean | void | Promise<boolean | void>): void;
    close(): void;
}
export interface TabHandle {
    readonly id: string;
    /**
     * `sessionId`: the conversation id the program's history serves this pane under (WIRE.md 7.16). Left out, it is
     * the pane id once a history provider is set, and null before. Pass `null` when the id does not stay the same
     * across a restart.
     */
    pane(id: string, o: PaneOptions & {
        title: string;
        harness: string;
    }): PaneHandle;
}
export interface WorkspaceHandle {
    readonly id: string;
    tab(id: string, o: {
        title: string;
    }): TabHandle;
}
interface OpenAsk {
    ask: Ask;
    openedAt: number;
    /** Absent on a seeded ask: the host that seeded it has no promise to resolve. */
    resolve?: (a: Answer) => void;
    reject?: (e: Error) => void;
    /** Present on a seeded ask: where an answer goes. */
    sink?: AskSink;
    /** The timer that closes the ask at its `expiresAt`. A snapshot or an answer sweeps it too, for a host whose timers sleep. */
    timer?: ReturnType<typeof setTimeout>;
}
export declare class Pane implements PaneHandle {
    base: PaneState;
    lastActiveAt: number;
    turnId: string;
    /** True when the host fixed the turn id: `state()` never mints one. */
    private readonly turnFixed;
    private readonly sendWhenIdleOnly;
    /** The host's cursor ({@link PaneOptions.cursor}), or undefined for a pane that counts its own events. */
    private readonly fixedCursor;
    /** The raw tail: the newest `limit` events. `total` counts every event ever, so a cursor is `total` at read time. */
    readonly tail: SessionEvent[];
    private total;
    /** The compacted history: the latest version of each item, in order of first appearance. */
    private readonly items;
    readonly asks: Map<string, OpenAsk>;
    /** The first decision of each ask closed in this process, newest last, at most {@link DECIDED_KEPT}. */
    private readonly decided;
    closed: boolean;
    private subtitleText;
    private badgeValue;
    private progressValue;
    sendFn?: (text: string, o: SendContext) => void | Promise<void>;
    abortFn?: (o: {
        requestId: string;
    }) => void | Promise<void>;
    actionFn?: (o: ActionContext) => boolean | void | Promise<boolean | void>;
    private actionList;
    /** The state last put in the log. Unset until the first sync, so the log always starts with one. */
    private shown?;
    private readonly limit;
    private store;
    readonly id: string;
    readonly tabId: string;
    readonly workspaceId: string;
    title: string;
    readonly harness: string;
    readonly cwd: string | undefined;
    /** The program's own session id, when it passed one. Undefined: the default of {@link sessionId}. */
    private readonly session?;
    constructor(store: Store, id: string, tabId: string, workspaceId: string, title: string, harness: string, cwd: string | undefined, limit?: number, session?: string | null, extra?: Pick<PaneOptions, "turnId" | "sendWhenIdleOnly" | "cursor">);
    /** The conversation id of this pane's history: the program's own, else the pane id once history is served, else null. */
    get sessionId(): string | null;
    private append;
    /**
     * The events past a cursor (WIRE.md 7.2). A cursor inside the tail gets plain events, at most 1000 and
     * at most 8 MiB, with `more` when it stopped early. A stale epoch, a cursor older than the tail or a
     * cursor past the count gets `reset: true` and the whole current view of the pane. A pane with a host's
     * cursor ({@link PaneOptions.cursor}) answers nothing at that cursor and the reset view at any other.
     */
    eventsAfter(after: number, staleEpoch: boolean): Omit<EventsReply, "epoch">;
    /** The whole current view of the pane (WIRE.md 7.2): its items, its open asks, its state, with `next` at the count. */
    private resetView;
    /** What the phone sees: waiting while any ask is open, else the program's own state. */
    get effective(): PaneState;
    /** Every open ask, oldest first, at most 50. A Map keeps insertion order, which holds when two asks share a millisecond. */
    get openAsks(): Ask[];
    /** Every open ask id, for a `stale` reply. */
    get openAskIds(): string[];
    info(): PaneInfo;
    private touch;
    private sync;
    state(s: PaneState): void;
    subtitle(text: string | null): void;
    badge(value: Badge | null): void;
    progress(value: Progress | null): void;
    event(e: ProgramEvent): void;
    ask(ask: PermissionAskInput, opts?: {
        signal?: AbortSignal;
    }): Promise<PermissionAnswer>;
    ask(ask: ChoiceAskInput, opts?: {
        signal?: AbortSignal;
    }): Promise<ChoiceAnswer>;
    ask(ask: TextAskInput, opts?: {
        signal?: AbortSignal;
    }): Promise<TextAnswer>;
    ask(ask: FormAskInput, opts?: {
        signal?: AbortSignal;
    }): Promise<FormAnswer>;
    ask(ask: AskInput, opts?: {
        signal?: AbortSignal;
    }): Promise<Answer>;
    seedAsk(record: SeededAsk, sink: AskSink): void;
    seedDecided(outcomes: ReadonlyMap<string, AskOutcome>): void;
    /**
     * Close every open ask whose `expiresAt` has passed, as decided by `timeout` (WIRE.md 7.3). The timer of each ask
     * calls it, and so does every snapshot and every answer, so an ask reads as timed out on the next read even on a
     * host that put its timers to sleep.
     */
    sweep(now?: number): void;
    /** The first decision of an ask this pane closed, or undefined for one it never raised or no longer remembers. */
    outcomeOf(askId: string): AskOutcome | undefined;
    /** A core made with `allowAlways: false` takes no `allow-always` option: over TLS the token is the only gate. */
    private refuseAllowAlways;
    updateAsk(askId: string, patch: AskPatch): boolean;
    decideAsk(askId: string, answer?: Answer): boolean;
    private closeAsk;
    /** Take an ask out of the open ones with its outcome: the receipt, the event, the state. */
    private settle;
    /**
     * The phone answers (WIRE.md 7.3). The caller has checked the revision. A closed or unknown ask is
     * `too-late`; an option that is not offered throws `BadAnswer` (400 `bad-option`), and an answer of the wrong
     * shape for the ask's kind throws `BadAnswerBody` (400 `bad-body`, WIRE.md 7.14). An ask raised again after a restart has its
     * old id, so an answer to the id the phone saw before the wake lands here.
     */
    answer(askId: string, answer: Answer, requestId?: string): AnswerResult | Promise<AnswerResult>;
    /**
     * An answer to a seeded ask goes to its sink, and the pane believes the sink: `taken` closes the ask as the phone's,
     * `decided` closes it with the first outcome and throws {@link AnswerDecided}, and `too-late` changes nothing.
     */
    private answerThrough;
    onSend(fn: (text: string, o: SendContext) => void | Promise<void>): void;
    onAbort(fn: (o: {
        requestId: string;
    }) => void | Promise<void>): void;
    actions(list: PaneAction[] | null): void;
    onAction(fn: (o: ActionContext) => boolean | void | Promise<boolean | void>): void;
    /** The actions the phone may tap now: listed, and neither busy nor disabled. */
    get actionRows(): readonly PaneAction[];
    /** A pane runs an action when it has its own handler or the program has an `onAction` hook (the fallback). */
    get canAct(): boolean;
    /** The pane's own handler wins; the program's `onAction` hook runs for a pane that has none. False: the program refused. */
    act(o: ActionContext): Promise<boolean>;
    /** A pane takes text when it has its own handler or the program has an `onSend` hook (the fallback). */
    get canSend(): boolean;
    get canAbort(): boolean;
    /** This pane as a hook sees it. */
    get ref(): PaneRef;
    /** The pane's own handler wins; the program's `onSend` hook runs for a pane that has none. */
    send(text: string, o: SendContext): Promise<void>;
    abort(o: {
        requestId: string;
    }): Promise<void>;
    close(): void;
}
interface TabRec {
    id: string;
    workspaceId: string;
    title: string;
}
interface WsRec {
    id: string;
    title: string;
    cwd?: string;
}
/** What a host with no process of its own may fix in a store. Left out, the store is the memory store: a random epoch and its own counter. */
export interface StoreSeams {
    /** Used as is, and checked against the id rule. */
    epoch?: string;
    /** The snapshot's `rev`, read at every snapshot, instead of the store's counter. The counter still runs. A whole number from 1. */
    rev?: () => number;
}
export declare class Store {
    /** New and random on every start, 128 bits, unless the host names one ({@link StoreSeams.epoch}). */
    readonly epoch: string;
    private readonly revOf;
    readonly receipts: Receipts;
    /** `receipts`: where finished request ids are kept. Default: in memory, gone with the process. */
    readonly tailLimit: number;
    /** False: an ask option with effect `allow-always` is a TypeError (a program behind TLS, WIRE.md 1B). */
    readonly allowAlways: boolean;
    constructor(tailLimit?: number, receipts?: ReceiptStore, allowAlways?: boolean, seams?: StoreSeams);
    /** The program's hooks (`createCore` sets them once). */
    hooks: ProgramHooks;
    /** Where the program's history comes from (WIRE.md 7.16). Unset: `caps.history` is false. */
    history: HistoryProvider | undefined;
    /**
     * The panes closed in this process, by conversation id, newest last, so a reopen without a hook can put the same
     * pane back. At most {@link LIMITS.panes}. A restart forgets them: the program's own hook reopens those.
     */
    readonly closedPanes: Map<string, Pane>;
    rev: number;
    /** False until the program says its layout is complete. A restarting program must not show a half-empty one. */
    ready: boolean;
    readonly workspaces: Map<string, WsRec>;
    readonly tabs: Map<string, TabRec>;
    readonly panes: Map<string, Pane>;
    starters: Map<string, Starter>;
    workspace(id: string, o: {
        title: string;
        cwd?: string;
    }): WorkspaceHandle;
    private tab;
    /** Idempotent: the same id returns the live pane, so a restarted program can re-attach. */
    private pane;
    /**
     * What a close of this workspace, tab or pane takes with it (WIRE.md 7.9), or undefined when there is no such
     * target. The panes are listed in layout order.
     */
    closeTarget(kind: "pane" | "tab" | "workspace", id: string): CloseTarget | undefined;
    private paneIdsIn;
    /**
     * Take a workspace, a tab or a pane out of the layout, with everything inside it (WIRE.md 7.9). Every open ask
     * on those panes closes as `stopped`, so nothing is left waiting for an answer that cannot come, and `rev`
     * rises once the target is gone. False when there is no such target.
     */
    close(kind: "pane" | "tab" | "workspace", id: string): boolean;
    /**
     * Give a workspace or a tab a new title (WIRE.md 7.8). False when there is no such target. The id of a tab is
     * the wire's `<workspace>:<tab>`. The title is cleaned and cut like every other, and `rev` rises only when
     * what a reader sees changes.
     */
    rename(kind: "workspace" | "tab", id: string, title: string): boolean;
    /** Keep a closed pane, so a reopen in this process can put it back (WIRE.md 7.16). */
    rememberClosed(pane: Pane): void;
    /** The pane id of a conversation: the open pane that shows it, or the one this process closed for it. */
    paneOfConversation(id: string): {
        paneId: string;
        open: boolean;
    } | undefined;
    /**
     * Put back the pane this process closed for a conversation (WIRE.md 7.16): the same pane id, its tail and its
     * items, in its tab, and `rev` rises. False when there is no such pane, or its tab is gone.
     */
    reopen(id: string): boolean;
    setStarters(list: Starter[]): void;
    private currentRev;
    snapshot(): Snapshot;
}
export {};
