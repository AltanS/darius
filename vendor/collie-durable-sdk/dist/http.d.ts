import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import type { CollieCore } from "./core/index.ts";
/** How long `close()` waits for the replies in flight before it cuts the connections. */
export declare const DRAIN_MS = 2000;
/** node:http's request as a web `Request`. The body streams through, so the core's 64 KiB cap reads it once. */
export declare function toRequest(req: IncomingMessage): Request;
/** A web `Response` written to node:http's response. */
export declare function send(res: ServerResponse, response: Response): Promise<void>;
/** The wire as a node:http request listener, with a count of the replies still on their way. */
export interface WireListener {
    readonly listener: RequestListener;
    /** Resolves once every reply in flight has gone out, or after `ms`, whichever is first. */
    drained(ms?: number): Promise<void>;
}
/**
 * Serve `core` through node:http: `createServer(wireListener(core).listener)`. `refuseAct`, when the host can tell who
 * calls, throws or rejects with 403 `caller-refused` for a caller that may read but not act (WIRE.md 1A); it gets the request.
 */
export declare function wireListener(core: CollieCore, refuseAct?: (req: IncomingMessage) => void | Promise<void>): WireListener;
