import { type CallerCheck } from "./caller.ts";
import type { CollieCore } from "./core/index.ts";
export interface ServerOptions {
    core: CollieCore;
    /**
     * The same-user defence. `descendant` (the default): every act (`answer`, `send`, `abort`, `action`, `rename`,
     * `close`, `reopen` and starters) is refused with 403 `caller-refused` when the caller is the program itself or one
     * of its descendants, or cannot be told apart from one. Reads stay open. It needs Bun on Linux. Where it cannot read the peer, the start fails; `off` is the
     * program's explicit choice to run without it.
     *
     * A function is the program's own rule, ON TOP of the descendant check: an act from the program, a descendant or a
     * caller it cannot place is refused as with `descendant`, and the rule is never asked. Every other caller's act asks
     * the rule with the caller's pid; only `true` within 2 s lets it through. `false`, a throw, a rejection or a slower
     * answer is 403 `caller-refused`. Reads never ask it. It needs Bun on Linux too.
     */
    callerCheck?: CallerCheck;
}
export interface Running {
    /** The socket path. */
    address: string;
    /** Stop taking connections, let the replies in flight go out (at most 2 s), then cut what is left. */
    close(): Promise<void>;
}
export declare function startServer(socketPath: string, o: ServerOptions): Promise<Running>;
