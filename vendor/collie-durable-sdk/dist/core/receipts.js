// The named errors of the wire (WIRE.md section 3), and the request id memory (WIRE.md 7.6).
// No runtime import: the digest is the core's own SHA-256.
import { sha256Hex } from "./hash.js";
import { LIMITS } from "./rules.js";
/** A digest of what a request asks for. The same request id with another digest is `request-id-reused`. */
export const digestOf = (payload) => sha256Hex(JSON.stringify(payload));
/** An error the server answers with a status and a `Problem` body. */
export class HttpError extends Error {
    status;
    code;
    /** More fields of the `Problem`: `message`, `turnId`, `askIds`, `ask`, `range`. */
    extra;
    constructor(status, code, extra = {}) {
        super(code);
        this.status = status;
        this.code = code;
        this.extra = extra;
    }
}
const DROPPED_MESSAGE = "this request id is older than the receipts this durable agent keeps; it does not run again";
/** The receipts of one pane share a cap. A starter's receipts share the group `starter`. */
export const STARTER_GROUP = "starter";
/** A rename's receipts share the group `rename`. */
export const RENAME_GROUP = "rename";
/** A close's receipts share the group `close`. */
export const CLOSE_GROUP = "close";
/** A reopen's receipts share the group `reopen` (WIRE.md 7.16). */
export const REOPEN_GROUP = "reopen";
/** How many receipts a store keeps per group (per pane, the starters, the renames, the closes and the reopens), newest first. */
export const RECEIPTS_PER_GROUP = 1000;
/** Is this what a store answers for an id it dropped? */
export const isDropped = (kept) => kept !== undefined && "dropped" in kept;
/**
 * The default store: a map per group that drops its oldest receipts past `limit` (per group). Gone when the process
 * ends. The ids it dropped are kept as their digest only, at most `limit * 10` per group, so a repeat of one is
 * refused; past that the oldest of them go too, and the act's own check (a closed ask, a turn that moved) is
 * what is left.
 */
export class MemoryReceiptStore {
    groups = new Map();
    dropped = new Map();
    where = new Map();
    limit;
    /** Never below 500 (WIRE.md 7.6). */
    constructor(limit = RECEIPTS_PER_GROUP) {
        this.limit = limit;
        if (limit < LIMITS.requestIds)
            throw new RangeError(`the request id memory must hold at least ${LIMITS.requestIds} ids`);
    }
    /** Receipts kept, over every group. Dropped ids do not count. */
    get size() {
        let n = 0;
        for (const group of this.groups.values())
            n += group.size;
        return n;
    }
    /** The memory store has no other process to race: `new`, `done` or `dropped`, never `pending`. The ids in flight are {@link Receipts}'s. */
    claim(requestId, _digest, _group) {
        const kept = this.get(requestId);
        if (kept === undefined)
            return { state: "new" };
        return isDropped(kept) ? { state: "dropped", digest: kept.digest } : { state: "done", digest: kept.digest, reply: kept.reply };
    }
    get(requestId) {
        const group = this.where.get(requestId);
        if (group === undefined)
            return undefined;
        const kept = this.groups.get(group)?.get(requestId);
        if (kept !== undefined)
            return kept;
        const digest = this.dropped.get(group)?.get(requestId);
        return digest === undefined ? undefined : { dropped: true, digest };
    }
    put(requestId, record, group = "") {
        const live = this.groups.get(group) ?? new Map();
        this.groups.set(group, live);
        const gone = this.dropped.get(group) ?? new Map();
        this.dropped.set(group, gone);
        live.set(requestId, record);
        this.where.set(requestId, group);
        for (const [id, old] of live) {
            if (live.size <= this.limit)
                break;
            live.delete(id);
            gone.set(id, old.digest);
        }
        for (const id of gone.keys()) {
            if (gone.size <= this.limit * 10)
                break;
            gone.delete(id);
            this.where.delete(id);
        }
    }
}
/** How long a repeat waits for another process's `pending` act before it answers 500 `receipt-dropped`: under the 5000 ms the adapter allows over TLS (WIRE.md 7.6). */
export const PENDING_WAIT_MS = 4000;
const PENDING_POLL_MS = 100;
/**
 * The request id memory. A repeat of a `requestId` returns the first reply with `replayed: true` and runs nothing.
 * A repeat that arrives while the first still runs waits for it. Only a success is kept: a failure leaves nothing
 * behind, so the same id may run again. The same id with a different payload (another route, pane, ask, revision,
 * option, note, turn, text or starter) is `request-id-reused`, also while the first is still running.
 *
 * The ids in flight live in memory. Finished ones go to the `ReceiptStore`.
 */
export class Receipts {
    flying = new Map();
    store;
    pendingWaitMs;
    pollMs;
    constructor(store = new MemoryReceiptStore(), o = {}) {
        this.store = store;
        this.pendingWaitMs = o.pendingWaitMs ?? PENDING_WAIT_MS;
        this.pollMs = o.pollMs ?? PENDING_POLL_MS;
    }
    /** `group`: the pane id, or {@link STARTER_GROUP}. The store caps its receipts per group. */
    async run(requestId, digest, act, group = "") {
        const have = this.flying.get(requestId);
        if (have) {
            if (have.digest !== digest)
                throw new HttpError(409, "request-id-reused");
            // SAFETY: the digest names the route and the payload, so the reply under this id and digest came from the same act, which returns T.
            return { ...(await have.promise).reply, replayed: true };
        }
        // The entry is in the map before the first await, so a repeat that arrives a moment later waits for this one.
        const entry = { digest, promise: this.first(requestId, digest, act, group) };
        this.flying.set(requestId, entry);
        try {
            const { reply, replayed } = await entry.promise;
            // SAFETY: a replayed reply was kept under this id and digest, and the digest names the route, so the act that made it returns T too.
            return replayed ? { ...reply, replayed: true } : reply;
        }
        finally {
            if (this.flying.get(requestId) === entry)
                this.flying.delete(requestId);
        }
    }
    /**
     * `claim` of a store that has one, asked again while another process's `pending` stands, until it is `done`, or the
     * store hands the id over (`new`), or the wait is over. A `pending` that outlasts the wait is an unknown outcome: the
     * same answer as an id the store dropped, a 5xx the phone offers again with the same id, and the act is not run twice.
     */
    async claim(claim, requestId, digest, group) {
        const until = Date.now() + this.pendingWaitMs;
        for (;;) {
            const claimed = await claim.call(this.store, requestId, digest, group);
            if (claimed.state === "new")
                return undefined;
            if (claimed.digest !== digest)
                throw new HttpError(409, "request-id-reused");
            if (claimed.state === "done")
                return { reply: claimed.reply, replayed: true };
            if (claimed.state === "dropped")
                throw new HttpError(500, "receipt-dropped", { message: DROPPED_MESSAGE });
            const left = until - Date.now();
            if (left <= 0)
                throw new HttpError(500, "receipt-dropped", { message: "this request id is still being written; its outcome is unknown, and it does not run again" });
            await new Promise((resolve) => setTimeout(resolve, Math.min(this.pollMs, left)));
        }
    }
    async first(requestId, digest, act, group) {
        if (this.store.claim !== undefined) {
            const seen = await this.claim(this.store.claim, requestId, digest, group);
            if (seen !== undefined)
                return seen;
            const reply = await act();
            await this.store.put(requestId, { digest, reply }, group);
            return { reply, replayed: false };
        }
        const kept = await this.store.get(requestId);
        if (kept) {
            if (kept.digest !== digest)
                throw new HttpError(409, "request-id-reused");
            // Dropped past the cap: the reply is gone, so it cannot be replayed, and running it again could run it
            // twice. A 5xx leaves the outcome unknown (WIRE.md 7.6): the phone offers the same id again, and it is
            // refused again, never run.
            if (isDropped(kept))
                throw new HttpError(500, "receipt-dropped", { message: DROPPED_MESSAGE });
            return { reply: kept.reply, replayed: true };
        }
        const reply = await act();
        await this.store.put(requestId, { digest, reply }, group);
        return { reply, replayed: false };
    }
}
