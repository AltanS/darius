import type { Json, PermissionOption, ToolCall } from "./types.ts";
/** A string cut at `n` characters, with `...` when it was longer. */
export declare const clip: (s: string, n?: number) => string;
/**
 * A tool call's arguments in words: the one text a call carries (a note, a task) as it is, else the call as
 * `name(key: value, key: value)` with each value as JSON. A person reads "Order 5521 was charged twice." where the JSON
 * would say `{"note":"Order 5521 was charged twice."}`, and `refund(order: "5521", amount: 40)` for a call with more.
 * Without a name, the arguments' JSON. Cut at 200 characters.
 */
export declare function summaryOf(args: Json | undefined, name?: string): string;
/** The words of the question a risky call raises: its title, its notification, and the labels of its two buttons. */
export interface RiskWords {
    title: string;
    push: {
        title: string;
        line: string;
    };
    allow: string;
    deny: string;
}
/** The words for a call, from its summary. Undefined for a tool: the question names the tool. */
export type RiskWordsFor = (tool: string, summary: string) => RiskWords | undefined;
/** The question for one tool call, ready to become a `permission` ask once it has an id and an item. */
export interface AskSpec {
    kind: "permission";
    title: string;
    options: PermissionOption[];
    tool: ToolCall;
    push: {
        title: string;
        line: string;
    };
    /** The call's arguments as the card shows them: the one text, or `name(key: value, ...)`, cut at 200 characters. The same text is in `tool.summary`. */
    redactedArgs: string;
}
/**
 * The ask a risky call raises. The arguments go through {@link summaryOf} and nowhere else, so the card and the journal
 * carry the same redacted text. `words` (the program's own) may name the question; left out, or undefined for a tool,
 * the question names the tool: "write_note wants to run", with Allow and Deny.
 */
export declare function toAskSpec(o: {
    toolName: string;
    args: Json | undefined;
    words?: RiskWordsFor;
}): AskSpec;
