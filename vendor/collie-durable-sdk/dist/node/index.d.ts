import { type Collie, type OpenOptions } from "../open.ts";
export * from "../core/index.ts";
export { SOCKET_ENV, type Collie, type OpenOptions } from "../open.ts";
export { wireListener, type WireListener } from "../http.ts";
export { type CallerCheck, type CallerInfo, type CallerRule, type Relation, systemdUnitOf } from "../caller.ts";
/** The line the Node entry writes at start (WIRE.md 1A, "What the socket does not protect against"). */
export declare const NO_DESCENDANT_CHECK = "collie: Node cannot read the caller of a Unix socket (SO_PEERCRED), so the descendant check is off: any process of this user, a tool the agent runs included, can act through the socket. Sandbox the tools, or run on Bun.";
/** The start error for a caller rule on Node: the rule runs after the descendant check, and Node cannot run that check. */
export declare const NO_CALLER_RULE = "collie: callerCheck as a function needs the descendant check, and Node cannot read the caller of a Unix socket (SO_PEERCRED); the start stops. Run on Bun on Linux, or drop the function.";
export declare function openCollie(o: OpenOptions): Promise<Collie>;
