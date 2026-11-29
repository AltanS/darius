import type { Json, Problem } from "./types.ts";
/** A digest of what a request asks for. The same request id with another digest is `request-id-reused`. */
export declare const digestOf: (payload: Json) => string;
/** An error the server answers with a status and a `Problem` body. */
export declare class HttpError extends Error {
    readonly status: number;
    readonly code: string;
    /** More fields of the `Problem`: `message`, `turnId`, `askIds`, `ask`, `range`. */
    readonly extra: Omit<Problem, "code">;
    constructor(status: number, code: string, extra?: Omit<Problem, "code">);
}
/** One finished request: the digest of its payload and the reply it got. Never the payload itself. */
export interface ReceiptRecord {
    digest: string;
    reply: object;
}
/**
 * What a store answers for a request id it dropped past its cap: the digest the id was used for, and no reply.
 * A repeat of that id is refused with an unknown outcome (a 5xx, WIRE.md 7.6) and never runs again.
 */
export interface DroppedReceipt {
    dropped: true;
    digest: string;
}
/**
 * What {@link ReceiptStore.claim} answers for a request id and a digest:
 *
 * - `new`: nobody has used the id. The caller now owns it and runs the act. A store that writes a `pending` record does
 *   so before it answers `new`, so two requests with one id cannot both be told `new`.
 * - `pending`: another request is running the act under this id. `digest` is the one it claimed the id for.
 * - `done`: the act ran. `digest` and `reply` are what it was given and what it answered.
 * - `dropped`: the store kept the id's digest and forgot its reply ({@link DroppedReceipt}).
 */
export type Claim = {
    state: "new";
} | {
    state: "pending";
    digest: string;
} | {
    state: "done";
    digest: string;
    reply: object;
} | {
    state: "dropped";
    digest: string;
};
/** The receipts of one pane share a cap. A starter's receipts share the group `starter`. */
export declare const STARTER_GROUP = "starter";
/** A rename's receipts share the group `rename`. */
export declare const RENAME_GROUP = "rename";
/** A close's receipts share the group `close`. */
export declare const CLOSE_GROUP = "close";
/** A reopen's receipts share the group `reopen` (WIRE.md 7.16). */
export declare const REOPEN_GROUP = "reopen";
/** How many receipts a store keeps per group (per pane, the starters, the renames, the closes and the reopens), newest first. */
export declare const RECEIPTS_PER_GROUP = 1000;
/**
 * Where finished request ids are kept. The wire asks for at least the last 500 of an epoch, and SHOULD keep them
 * across a restart: a store on disk or in a database does, the memory store does not. Either method may return a
 * promise. Only successes reach `put`.
 *
 * A store with a cap keeps the newest {@link RECEIPTS_PER_GROUP} per `group` (the pane id, or {@link STARTER_GROUP}),
 * drops the older ones in the same write, and remembers each dropped id as a {@link DroppedReceipt}.
 */
export interface ReceiptStore {
    get(requestId: string): ReceiptRecord | DroppedReceipt | undefined | Promise<ReceiptRecord | DroppedReceipt | undefined>;
    put(requestId: string, record: ReceiptRecord, group: string): void | Promise<void>;
    /**
     * Optional. For a store shared by several processes that serve the same program, where "get, then act, then put" lets
     * two of them run one request. `claim` is the atomic first step: it answers {@link Claim} for the id and, for `new`,
     * has already recorded that this caller owns the act (a `pending` record). When a store has `claim`, {@link Receipts}
     * calls it instead of `get`, runs the act on `new`, and calls `put` after a success as before. A failure leaves the
     * claim as it is: the store decides when a `pending` that never finished may be claimed again.
     */
    claim?(requestId: string, digest: string, group: string): Claim | Promise<Claim>;
}
/** Is this what a store answers for an id it dropped? */
export declare const isDropped: (kept: ReceiptRecord | DroppedReceipt | undefined) => kept is DroppedReceipt;
/**
 * The default store: a map per group that drops its oldest receipts past `limit` (per group). Gone when the process
 * ends. The ids it dropped are kept as their digest only, at most `limit * 10` per group, so a repeat of one is
 * refused; past that the oldest of them go too, and the act's own check (a closed ask, a turn that moved) is
 * what is left.
 */
export declare class MemoryReceiptStore implements ReceiptStore {
    private readonly groups;
    private readonly dropped;
    private readonly where;
    private readonly limit;
    /** Never below 500 (WIRE.md 7.6). */
    constructor(limit?: number);
    /** Receipts kept, over every group. Dropped ids do not count. */
    get size(): number;
    /** The memory store has no other process to race: `new`, `done` or `dropped`, never `pending`. The ids in flight are {@link Receipts}'s. */
    claim(requestId: string, _digest: string, _group: string): Claim;
    get(requestId: string): ReceiptRecord | DroppedReceipt | undefined;
    put(requestId: string, record: ReceiptRecord, group?: string): void;
}
/** How long a repeat waits for another process's `pending` act before it answers 500 `receipt-dropped`: under the 5000 ms the adapter allows over TLS (WIRE.md 7.6). */
export declare const PENDING_WAIT_MS = 4000;
export interface ReceiptsOptions {
    /** Only for a store with `claim`. Default {@link PENDING_WAIT_MS}. */
    pendingWaitMs?: number;
    /** How often the wait asks the store again. Default 100 ms. */
    pollMs?: number;
}
/**
 * The request id memory. A repeat of a `requestId` returns the first reply with `replayed: true` and runs nothing.
 * A repeat that arrives while the first still runs waits for it. Only a success is kept: a failure leaves nothing
 * behind, so the same id may run again. The same id with a different payload (another route, pane, ask, revision,
 * option, note, turn, text or starter) is `request-id-reused`, also while the first is still running.
 *
 * The ids in flight live in memory. Finished ones go to the `ReceiptStore`.
 */
export declare class Receipts {
    private readonly flying;
    private readonly store;
    private readonly pendingWaitMs;
    private readonly pollMs;
    constructor(store?: ReceiptStore, o?: ReceiptsOptions);
    /** `group`: the pane id, or {@link STARTER_GROUP}. The store caps its receipts per group. */
    run<T extends object>(requestId: string, digest: string, act: () => Promise<T>, group?: string): Promise<T & {
        replayed?: true;
    }>;
    /**
     * `claim` of a store that has one, asked again while another process's `pending` stands, until it is `done`, or the
     * store hands the id over (`new`), or the wait is over. A `pending` that outlasts the wait is an unknown outcome: the
     * same answer as an id the store dropped, a 5xx the phone offers again with the same id, and the act is not run twice.
     */
    private claim;
    private first;
}
