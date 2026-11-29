// The policy that turns a tool call into the question the phone sees: the words, the two buttons, and the call's
// arguments cut to one line the person can read. One place, so a program that asks from a hook in its own process
// (`riskGuard` in `../pi`) and a host that writes the question to a journal and asks from another (spec M66)
// raise the same card for the same call. The card is built from the tool's name and its arguments, never from text the
// model wrote about the call (WIRE.md 7.3). No runtime import, like the rest of core/.
import { argumentsView } from "./approval.js";
import { isRecord, isText } from "./rules.js";
/** A string cut at `n` characters, with `...` when it was longer. */
export const clip = (s, n = 200) => (s.length > n ? `${s.slice(0, n)}...` : s);
/**
 * A tool call's arguments in words: the one text a call carries (a note, a task) as it is, else the call as
 * `name(key: value, key: value)` with each value as JSON. A person reads "Order 5521 was charged twice." where the JSON
 * would say `{"note":"Order 5521 was charged twice."}`, and `refund(order: "5521", amount: 40)` for a call with more.
 * Without a name, the arguments' JSON. Cut at 200 characters.
 */
export function summaryOf(args, name) {
    if (isRecord(args)) {
        const values = Object.values(args);
        const first = values[0];
        if (values.length === 1 && isText(first))
            return clip(first);
        if (name !== undefined)
            return clip(`${name}(${argumentsView(args)})`);
    }
    return clip(JSON.stringify(args) ?? "");
}
function defaultWords(tool, summary) {
    return { title: `${tool} wants to run`, push: { title: `${tool} needs a yes`, line: summary }, allow: "Allow", deny: "Deny" };
}
/**
 * The ask a risky call raises. The arguments go through {@link summaryOf} and nowhere else, so the card and the journal
 * carry the same redacted text. `words` (the program's own) may name the question; left out, or undefined for a tool,
 * the question names the tool: "write_note wants to run", with Allow and Deny.
 */
export function toAskSpec(o) {
    const summary = summaryOf(o.args, o.toolName);
    const words = o.words?.(o.toolName, summary) ?? defaultWords(o.toolName, summary);
    return {
        kind: "permission",
        title: words.title,
        options: [
            { id: "allow", label: words.allow, effect: "allow" },
            { id: "deny", label: words.deny, effect: "deny" },
        ],
        tool: { kind: "other", name: o.toolName, summary },
        // The words of the notification (WIRE.md section 6). The pane's name goes in front of the title.
        push: words.push,
        redactedArgs: summary,
    };
}
