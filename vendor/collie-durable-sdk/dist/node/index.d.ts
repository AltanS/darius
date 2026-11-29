import { type Collie, type OpenOptions } from "../open.ts";
export * from "../core/index.ts";
export { SOCKET_ENV, type Collie, type OpenOptions } from "../open.ts";
export { wireListener, type WireListener } from "../http.ts";
/** The line the Node entry writes at start (WIRE.md 1A, "What the socket does not protect against"). */
export declare const NO_DESCENDANT_CHECK = "collie: Node cannot read the caller of a Unix socket (SO_PEERCRED), so the descendant check is off: any process of this user, a tool the agent runs included, can act through the socket. Sandbox the tools, or run on Bun.";
export declare function openCollie(o: OpenOptions): Promise<Collie>;
