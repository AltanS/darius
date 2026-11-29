import type { Answer, Ask, AskOutcome } from "./types.ts";
/** An ask was raised. The first record for an ask id fixes its text, its options and its `expiresAt`. */
export interface JournalAsk {
    t: "ask";
    askId: string;
    /** The tool call the ask stands for. The same across a rerun. */
    toolCallId: string;
    /** A hash of the call's arguments, so a rerun that asks about other arguments is told apart. */
    argsHash: string;
    /** The ask as the wire shows it, with its arguments already redacted by the ask policy. */
    ask: Ask;
    /** ISO 8601. */
    openedAt: string;
    /** ISO 8601, the same as `ask.expiresAt`. Absent: the ask does not expire. */
    expiresAt?: string;
}
/** The phone answered. Whether it won is decided by the order of the stream, not by the record. */
export interface JournalAnswer {
    t: "answer";
    askId: string;
    /** The revision the phone saw. */
    revision: number;
    answer: Answer;
    /** The request id the answer came with. */
    requestId: string;
    /** Minted per attempt: the writer reads the stream back and compares it to the winner to know it won. */
    nonce: string;
    /** ISO 8601. */
    at: string;
}
/** An ask closed with no answer from the phone: the clock passed `expiresAt`, or the turn was stopped. */
export interface JournalExpire {
    t: "expire";
    askId: string;
    /** ISO 8601. */
    at: string;
    /** Who closed it. Absent reads as `timeout`. A stop of the turn writes `program`. */
    decidedBy?: "timeout" | "program";
}
/**
 * The memory of one request id. `pending` is written before the act, `done` after it. `failed` is written after an act
 * that refused (a stale turn, a bad option): the request id is free again, as the memory path keeps no failure.
 */
export interface JournalReceipt {
    t: "receipt";
    phase: "pending" | "done" | "failed";
    /** The receipt group: the pane id, or one of the named groups. */
    group: string;
    requestId: string;
    digest: string;
    /** Only a `done` carries the reply. */
    reply?: object;
    /**
     * Minted per `pending`, so two writers that append a `pending` for one request id at once can read the stream back and
     * tell whose stands. A `done` or `failed` carries the nonce of the `pending` it closes. Optional: a record without one
     * folds as before.
     */
    nonce?: string;
    /** ISO 8601. */
    at: string;
}
export type JournalRecord = JournalAsk | JournalAnswer | JournalExpire | JournalReceipt;
/** An ask the fold found open: its record without the tag, ready for `Pane.seedAsk`. */
export type SeededAsk = Omit<JournalAsk, "t">;
/** What the fold keeps of a receipt: the record without the tag. */
export type FoldedReceipt = Omit<JournalReceipt, "t">;
/** The result of {@link foldJournal}. */
export interface FoldedJournal {
    /** The asks no terminal record has closed, in the order of their `ask` records. */
    open: SeededAsk[];
    /** The first outcome of every ask a terminal record closed, in the order of those records. Ready for `Pane.seedDecided`. */
    decided: Map<string, AskOutcome>;
    /** The terminal record that won each decided ask, so a writer can tell whether its own record is the one that stands. */
    winners: Map<string, JournalAnswer | JournalExpire>;
    /** The request ids: `done` once a `done` record closed the `pending`, else `pending`. */
    receipts: Map<string, FoldedReceipt>;
}
/** Is this a terminal record: one that closes an ask? */
export declare const isTerminal: (r: JournalRecord) => r is JournalAnswer | JournalExpire;
/**
 * Fold a journal, in stream order, into the state it describes. Pure: the same records give the same result on every
 * instance.
 *
 * - The first `ask` record of an id stands. A later one is ignored.
 * - The first terminal record (`answer` or `expire`) of an id wins, whatever its `revision`. A later one is ignored.
 * - An `ask` that comes after a terminal record of its id is ignored: the ask is decided and never opens.
 * - A `receipt` with `phase: "done"` closes the `pending` of its request id, when the digest is the same. The first
 *   `pending` of an id stands; a `done` stands once, and a `pending` after it is ignored.
 * - A `receipt` with `phase: "failed"` takes the standing `pending` of its id away, when the nonce is the same: the act
 *   refused, and the next `pending` of the id stands as if it were the first.
 */
export declare function foldJournal(records: readonly JournalRecord[]): FoldedJournal;
/**
 * The records of a journal from its text: one JSON object per line. A reader splits on newlines, never on the chunks
 * the text came in, and drops a line it cannot parse or whose fields do not fit its tag (WIRE.md appendix A.2), so one
 * bad line costs that line and nothing else.
 */
export declare function parseJournal(text: string): JournalRecord[];
