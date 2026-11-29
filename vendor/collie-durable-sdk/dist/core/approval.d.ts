import { type PaneHandle } from "./layout.ts";
import type { DecidedBy, Json } from "./types.ts";
/** The arguments of a call in one line, as `name(key: value, key: value)`, each value as JSON, cut to `max` bytes. */
export declare function callSummary(name: string, args: Json | undefined, max?: number): string;
/**
 * The arguments as the card shows them: an object as `key: value` pairs with each value as JSON, anything else as its
 * JSON. A value JSON cannot write (a cycle, a bigint) reads `(cannot be shown)`, never something softer.
 */
export declare function argumentsView(args: Json | undefined): string;
export interface ApprovalOptions {
    /** The pane that asks: the conversation the call belongs to. */
    pane: PaneHandle;
    /**
     * The tool call's own id, the same across a restart, so the ask keeps its id and an answer sent across a restart
     * lands (WIRE.md section 6). Any string: one that breaks the id rule is made safe.
     */
    toolCallId: string;
    /** The item the card sits under, usually the tool call's item. Default: the tool call id. */
    itemId?: string;
    /** How long the phone has, in milliseconds. Past it the ask closes as decided by `timeout` and the call is denied. */
    timeoutMs?: number;
    /** Abort it from the program's side: the ask closes as decided by the program and the call is denied. */
    signal?: AbortSignal;
    /** The two buttons' words. Default "Allow" and "Deny". */
    labels?: {
        allow?: string;
        deny?: string;
    };
}
/** What the phone, the program or the clock decided, with the receipt: who and when. */
export interface Approval {
    readonly approved: boolean;
    readonly decidedBy: DecidedBy;
    /** ISO 8601. */
    readonly decidedAt: string;
    /** The ask's id on the wire, for the program's own record. */
    readonly askId: string;
}
/**
 * Ask the phone whether `toolName` may run with `args`, wait, and return the decision. The card's title is
 * "<toolName> wants to run", its tool line is the call as `toolName(key: value, ...)`, and the push says
 * "<toolName> needs a yes". Nothing on it comes from the model's prose. A deny, a timeout, a stop and an abort all
 * return `approved: false`; only Allow from the phone returns true.
 */
export declare function requireApproval(toolName: string, args: Json | undefined, o: ApprovalOptions): Promise<Approval>;
