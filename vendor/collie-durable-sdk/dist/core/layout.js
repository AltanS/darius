// The layout store and the handles a program holds: workspace, tab, pane.
// No Pi Durable import here, and no runtime import: it runs in Bun and in a Cloudflare Worker. A program (or an adapter) calls these methods; the server reads the store.
// Every id a program passes in is checked against the id rule, and every string is cleaned and cut to
// its byte cap (WIRE.md section 6) before it is stored, so the wire never carries a string over a cap.
import { randomHex, sha256Hex } from "./hash.js";
import { Receipts } from "./receipts.js";
import { ACTION_ICONS } from "./types.js";
/** The icon names the phone draws, for a lookup by any string. */
const ICON_NAMES = new Set(ACTION_ICONS);
import { actionLabelOf, ANSWER_TEXT_DEFAULT, assertId, badgeOf, bytes, CAPS, cut, cwdOf, hrefOf, langOf, LIMITS, LINK_LABEL_MAX, maxLengthOf, PLACEHOLDER_MAX, progressOf, pushTextOf, shortLine, subtitleOf, tsOf, } from "./rules.js";
export const DEFAULT_TAIL = 500;
/** The newest events a pane keeps. The wire promises no more than 1000. */
export const MAX_TAIL = LIMITS.eventsPerReply;
/** At least 128 bits of randomness, as 32 hex characters. */
export const mintId = () => randomHex(16);
/**
 * The ask id of a tool call: SHA-256 over the pane id and the tool call id, as hex, the first 32 characters
 * (128 bits). It is not random on purpose. A program that raises the same tool call again after a restart gets
 * the same id, so an answer the phone sent across the wake lands (WIRE.md section 6, ADR 0100). The two ids are
 * joined with a newline, which the id rule keeps out of both, so no two pairs share an input.
 */
export const askIdFor = (paneId, toolCallId) => sha256Hex(`${paneId}\n${toolCallId}`).slice(0, 32);
/**
 * An ask closed with no answer from the phone. `by` is the wire's word (`stopped`); `decidedBy` says who closed it: the
 * program (a stop, a close, an abort signal) or the clock past the ask's `expiresAt` (`timeout`, WIRE.md 7.3).
 */
export class AskClosed extends Error {
    by;
    decidedBy;
    constructor(by, decidedBy = by === "phone" ? "phone" : "program") {
        super(decidedBy === "timeout" ? "ask closed: timeout" : `ask closed: ${by}`);
        this.by = by;
        this.decidedBy = decidedBy;
    }
}
/** How many decided asks a pane remembers, newest first, so a second answer gets 409 `decided` with the first outcome. */
export const DECIDED_KEPT = 500;
/** The phone sent an answer that picks an id the ask does not offer. The server maps it to 400 `bad-option`. */
export class BadAnswer extends Error {
    code = "bad-option";
}
/** The phone sent an answer of the wrong shape for the ask: a text over its `maxLength`, a missing required field. 400 `bad-body`. */
export class BadAnswerBody extends BadAnswer {
    code = "bad-body";
}
/** An answer through a sink found the ask decided already. The server maps it to 409 `decided` with the first outcome. */
export class AnswerDecided extends Error {
    outcome;
    constructor(outcome) {
        super("ask decided");
        this.outcome = outcome;
    }
}
// ── cleaning ──────────────────────────────────────────────────────────────────
function cleanTool(t) {
    const out = { kind: "other", name: cut(t.name, CAPS.toolName), summary: cut(t.summary, CAPS.summary, true) };
    if (t.output !== undefined && t.output !== null)
        out.output = cut(t.output, CAPS.output, true);
    return out;
}
export function cleanItem(item) {
    assertId(item.id, "item id");
    const ts = tsOf(item.ts);
    const head = { id: item.id };
    if (ts)
        head.ts = ts;
    if (item.kind === "tool")
        return { ...head, kind: "tool", tool: cleanTool(item.tool), status: item.status };
    if (item.kind === "markdown")
        return { ...head, kind: "markdown", text: cut(item.text, CAPS.richText, true), ...partialOf(item) };
    if (item.kind === "code") {
        // A part of its own, so `lang` keeps its place between `kind` and `text`.
        const lang = {};
        if (item.lang !== undefined)
            lang.lang = langOf(item.lang);
        return { ...head, kind: "code", ...lang, text: cut(item.text, CAPS.richText, true) };
    }
    if (item.kind === "link") {
        const label = item.label === undefined ? undefined : shortLine(item.label, LINK_LABEL_MAX);
        const link = { ...head, kind: "link", href: hrefOf(item.href) };
        if (label !== undefined)
            link.label = label;
        return link;
    }
    if (item.kind === "user") {
        if (item.requestId !== undefined)
            assertId(item.requestId, "item requestId");
        const user = { ...head, kind: "user", text: cut(item.text, CAPS.text, true) };
        if (item.requestId !== undefined)
            user.requestId = item.requestId;
        return user;
    }
    return { ...head, kind: item.kind, text: cut(item.text, CAPS.text, true), ...partialOf(item) };
}
/**
 * One row of the program's conversation list (WIRE.md 7.16), checked and cut to the wire's caps. An id that breaks the
 * id rule, a start that is not an ISO stamp, an unknown state or an item count that is not a whole number is a
 * TypeError: the program made a mistake, and the wire never carries what the adapter would drop.
 */
export function cleanConversationRow(row) {
    assertId(row.id, "conversation id");
    const startedAt = tsOf(row.startedAt);
    if (startedAt === undefined)
        throw new TypeError(`a conversation's startedAt is an ISO 8601 stamp: ${JSON.stringify(row.startedAt)}`);
    if (row.state !== "open" && row.state !== "closed")
        throw new TypeError(`a conversation's state is open or closed: ${JSON.stringify(row.state)}`);
    if (!Number.isSafeInteger(row.items) || row.items < 0)
        throw new TypeError(`a conversation's item count is a whole number: ${JSON.stringify(row.items)}`);
    const out = { id: row.id, title: cut(row.title, CAPS.title), startedAt, state: row.state, items: row.items };
    const subtitle = row.subtitle === undefined ? undefined : subtitleOf(row.subtitle);
    if (subtitle !== undefined)
        out.subtitle = subtitle;
    if (row.workspaceId !== undefined)
        out.workspaceId = assertId(row.workspaceId, "conversation workspaceId");
    if (row.tabId !== undefined)
        out.tabId = assertId(row.tabId, "conversation tabId");
    const endedAt = tsOf(row.endedAt);
    if (endedAt !== undefined)
        out.endedAt = endedAt;
    return out;
}
/** `partial: true` only when the program set exactly that. Anything else reads as a finished text (WIRE.md 7.15). */
const partialOf = (item) => (item.partial === true ? { partial: true } : {});
/** An ask's `expiresAt` as the wire carries it: ISO 8601 with a zone. A value that is no time is a TypeError. */
function expiresAtOf(value) {
    if (value === undefined || value === null)
        return undefined;
    const iso = value instanceof Date ? (Number.isNaN(value.getTime()) ? "" : value.toISOString()) : value;
    const stamp = tsOf(iso);
    if (stamp === undefined || Number.isNaN(Date.parse(stamp)))
        throw new TypeError(`an ask's expiresAt is an ISO 8601 stamp with a zone: ${JSON.stringify(value)}`);
    return stamp;
}
/** Ids of a list are unique and pass the id rule. `what` names them in the error. */
function checkIds(list, what) {
    const seen = new Set();
    for (const entry of list) {
        assertId(entry.id, `${what} id`);
        if (seen.has(entry.id))
            throw new TypeError(`${what} id used twice: ${entry.id}`);
        seen.add(entry.id);
    }
}
/** The options of a `choice` ask or of a choice field: 1 to 8, no effect (WIRE.md 7.14). */
function cleanPlainOptions(raw, what) {
    if (!Array.isArray(raw) || raw.length === 0)
        throw new TypeError(`${what} needs at least one option (WIRE.md 7.14)`);
    if (raw.length > LIMITS.choiceOptions)
        throw new RangeError(`${what} has at most ${LIMITS.choiceOptions} options (WIRE.md 7.14)`);
    checkIds(raw, "option");
    return raw.map((o) => {
        if (o.effect !== undefined)
            throw new TypeError(`${what} option has no effect: only a permission option does (WIRE.md 7.14)`);
        return { id: o.id, label: cut(o.label, CAPS.optionLabel) };
    });
}
function cleanField(raw) {
    assertId(raw.id, "field id");
    if (raw.kind !== "text" && raw.kind !== "choice" && raw.kind !== "toggle")
        throw new TypeError(`a field has kind text, choice or toggle (WIRE.md 7.14): ${String(raw.kind)}`);
    const field = { id: raw.id, label: cut(raw.label, CAPS.optionLabel), kind: raw.kind };
    if (raw.required === true)
        field.required = true;
    if (raw.kind === "text") {
        if (raw.options !== undefined)
            throw new TypeError("a text field has no options (WIRE.md 7.14)");
        if (raw.maxLength !== undefined)
            field.maxLength = maxLengthOf(raw.maxLength);
    }
    else if (raw.kind === "toggle") {
        if (raw.options !== undefined || raw.maxLength !== undefined)
            throw new TypeError("a toggle field has no options and no maxLength (WIRE.md 7.14)");
    }
    else {
        if (raw.maxLength !== undefined)
            throw new TypeError("a choice field has no maxLength (WIRE.md 7.14)");
        field.options = cleanPlainOptions(raw.options, "a choice field");
    }
    return field;
}
function cleanAsk(input) {
    const kind = input.kind;
    if (kind !== "permission" && kind !== "choice" && kind !== "text" && kind !== "form") {
        throw new TypeError(`an ask has kind permission, choice, text or form (WIRE.md 7.14): ${String(kind)}`);
    }
    assertId(input.id, "ask id");
    assertId(input.toolCallId, "ask toolCallId");
    assertId(input.itemId, "ask itemId");
    if (!Number.isSafeInteger(input.revision) || input.revision < 1)
        throw new RangeError("an ask revision starts at 1");
    const extra = {};
    let options = [];
    if (kind === "permission") {
        if (!Array.isArray(input.options) || input.options.length === 0)
            throw new TypeError("an ask needs at least one option");
        checkIds(input.options, "option");
        options = input.options.slice(0, LIMITS.options).map((o) => {
            if (!["allow", "allow-always", "deny", "cancel"].includes(String(o.effect)))
                throw new TypeError(`bad option effect: ${String(o.effect)}`);
            return { id: o.id, label: cut(o.label, CAPS.optionLabel), effect: o.effect };
        });
    }
    else if (kind === "choice") {
        options = cleanPlainOptions(input.options, "a choice ask");
        if (input.multiple === true)
            extra.multiple = true;
    }
    else if (kind === "text") {
        if (input.options !== undefined && input.options.length > 0)
            throw new TypeError("a text ask has no options (WIRE.md 7.14)");
        if (input.placeholder !== undefined) {
            const hint = shortLine(input.placeholder, PLACEHOLDER_MAX);
            if (hint !== undefined)
                extra.placeholder = hint;
        }
        if (input.maxLength !== undefined)
            extra.maxLength = maxLengthOf(input.maxLength);
    }
    else {
        if (input.options !== undefined && input.options.length > 0)
            throw new TypeError("a form ask has fields, not options (WIRE.md 7.14)");
        if (!Array.isArray(input.fields) || input.fields.length === 0)
            throw new TypeError("a form ask needs at least one field (WIRE.md 7.14)");
        if (input.fields.length > LIMITS.formFields)
            throw new RangeError(`a form ask has at most ${LIMITS.formFields} fields (WIRE.md 7.14)`);
        checkIds(input.fields, "field");
        extra.fields = input.fields.map(cleanField);
    }
    const title = cut(input.title, CAPS.askTitle);
    const ask = {
        id: input.id,
        kind,
        toolCallId: input.toolCallId,
        revision: input.revision,
        title,
        itemId: input.itemId,
        options,
    };
    Object.assign(ask, extra);
    // `cleaned` (WIRE.md section 4): the title or the reason is not what the program passed in. It stays once set.
    let cleaned = input.cleaned === true || title !== String(input.title ?? "");
    if (input.reason !== undefined && input.reason !== null) {
        ask.reason = cut(input.reason, CAPS.reason, true);
        cleaned ||= ask.reason !== String(input.reason);
    }
    if (cleaned)
        ask.cleaned = true;
    if (input.tool)
        ask.tool = cleanTool(input.tool);
    const push = pushTextOf(input.push);
    if (push !== undefined)
        ask.push = push;
    const expiresAt = expiresAtOf(input.expiresAt);
    if (expiresAt !== undefined)
        ask.expiresAt = expiresAt;
    return ask;
}
/** The characters of a string, counted as the wire counts them (code points). */
const lengthOf = (text) => [...text].length;
/**
 * Whether the phone's answer fits the ask (WIRE.md 7.3 and 7.14): an id the ask does not offer is `BadAnswer`; the wrong
 * shape for the kind, a text over its `maxLength`, a missing required field, or a pick count the ask does not take
 * is `BadAnswerBody`.
 */
function checkAnswer(ask, answer) {
    if (ask.kind === "choice") {
        if (!("optionIds" in answer))
            throw new BadAnswerBody("a choice ask takes optionIds");
        const ids = answer.optionIds;
        if (ids.length === 0 || new Set(ids).size !== ids.length)
            throw new BadAnswerBody("optionIds are one or more distinct ids");
        if (ids.some((id) => !ask.options.some((o) => o.id === id)))
            throw new BadAnswer("unknown option");
        if (ids.length > 1 && ask.multiple !== true)
            throw new BadAnswerBody("this choice takes one option");
        return;
    }
    if (ask.kind === "text") {
        if (!("text" in answer))
            throw new BadAnswerBody("a text ask takes text");
        const size = lengthOf(answer.text);
        if (size < 1 || size > (ask.maxLength ?? ANSWER_TEXT_DEFAULT))
            throw new BadAnswerBody("the text is empty or over the ask's maxLength");
        return;
    }
    if (ask.kind === "form") {
        if (!("values" in answer))
            throw new BadAnswerBody("a form ask takes values");
        checkForm(ask.fields ?? [], answer.values);
        return;
    }
    if (!("optionId" in answer))
        throw new BadAnswerBody("a permission takes an optionId");
    if (!ask.options.some((o) => o.id === answer.optionId))
        throw new BadAnswer("unknown option");
}
/** The values of a form against its fields. */
function checkForm(fields, values) {
    for (const key of Object.keys(values)) {
        if (!fields.some((f) => f.id === key))
            throw new BadAnswerBody(`no field ${key}`);
    }
    for (const field of fields) {
        const value = values[field.id];
        if (value === undefined) {
            if (field.required === true)
                throw new BadAnswerBody(`field ${field.id} is required`);
            continue;
        }
        if (field.kind === "toggle") {
            if (value !== true && value !== false)
                throw new BadAnswerBody(`field ${field.id} is a toggle`);
        }
        else if (value === true || value === false || Array.isArray(value)) {
            throw new BadAnswerBody(`field ${field.id} takes one string`);
        }
        else if (field.kind === "text") {
            if (lengthOf(value) > (field.maxLength ?? ANSWER_TEXT_DEFAULT) || (field.required === true && value === ""))
                throw new BadAnswerBody(`field ${field.id} is over its maxLength or empty`);
        }
        else if (!(field.options ?? []).some((o) => o.id === value)) {
            throw new BadAnswer("unknown option");
        }
    }
}
function cleanEvent(e) {
    // Read before the switch: past the last case the types say nothing is left, and a caller past the types still sent a type.
    const named = e.type;
    switch (e.type) {
        case "item":
            return { type: "item", item: cleanItem(e.item) };
        case "remove":
            return { type: "remove", id: assertId(e.id, "remove id") };
        case "settled": {
            const out = { type: "settled", inputId: assertId(e.inputId, "settled inputId"), status: e.status };
            if (e.requestId !== undefined && e.requestId !== null)
                out.requestId = assertId(e.requestId, "settled requestId");
            if (e.reason !== undefined && e.reason !== null)
                out.reason = cut(e.reason, CAPS.settledReason);
            return out;
        }
        case "reset":
        case "synced":
            return { type: e.type };
        default:
            throw new TypeError(`a program may not append a ${named} event`);
    }
}
export class Pane {
    base = "idle";
    lastActiveAt = Date.now();
    turnId;
    /** True when the host fixed the turn id: `state()` never mints one. */
    turnFixed;
    sendWhenIdleOnly;
    /** The host's cursor ({@link PaneOptions.cursor}), or undefined for a pane that counts its own events. */
    fixedCursor;
    /** The raw tail: the newest `limit` events. `total` counts every event ever, so a cursor is `total` at read time. */
    tail = [];
    total = 0;
    /** The compacted history: the latest version of each item, in order of first appearance. */
    items = new Map();
    asks = new Map();
    /** The first decision of each ask closed in this process, newest last, at most {@link DECIDED_KEPT}. */
    decided = new Map();
    closed = false;
    subtitleText;
    badgeValue;
    progressValue;
    sendFn;
    abortFn;
    actionFn;
    actionList = [];
    /** The state last put in the log. Unset until the first sync, so the log always starts with one. */
    shown;
    limit;
    store;
    id;
    tabId;
    workspaceId;
    title;
    harness;
    cwd;
    /** The program's own session id, when it passed one. Undefined: the default of {@link sessionId}. */
    session;
    // Plain fields, no parameter properties: the SDK is erasable TypeScript, so Node runs it with its type stripping.
    constructor(store, id, tabId, workspaceId, title, harness, cwd, limit = DEFAULT_TAIL, session, extra = {}) {
        this.store = store;
        this.id = id;
        this.tabId = tabId;
        this.workspaceId = workspaceId;
        this.title = title;
        this.harness = harness;
        this.cwd = cwd;
        this.session = session;
        this.turnFixed = extra.turnId !== undefined;
        this.turnId = extra.turnId === undefined ? mintId() : assertId(extra.turnId, "pane turnId");
        this.sendWhenIdleOnly = extra.sendWhenIdleOnly === true;
        if (extra.cursor !== undefined && (!Number.isSafeInteger(extra.cursor) || extra.cursor < 0))
            throw new RangeError(`a pane's cursor is a whole number from 0: ${extra.cursor}`);
        this.fixedCursor = extra.cursor;
        this.limit = Math.min(limit, MAX_TAIL);
    }
    /** The conversation id of this pane's history: the program's own, else the pane id once history is served, else null. */
    get sessionId() {
        if (this.session !== undefined)
            return this.session;
        return this.store.history === undefined ? null : this.id;
    }
    append(e) {
        this.total++;
        this.tail.push(e);
        while (this.tail.length > this.limit)
            this.tail.shift();
        if (e.type === "item")
            this.items.set(e.item.id, e.item);
        else if (e.type === "remove")
            this.items.delete(e.id);
        else if (e.type === "reset")
            this.items.clear();
    }
    /**
     * The events past a cursor (WIRE.md 7.2). A cursor inside the tail gets plain events, at most 1000 and
     * at most 8 MiB, with `more` when it stopped early. A stale epoch, a cursor older than the tail or a
     * cursor past the count gets `reset: true` and the whole current view of the pane. A pane with a host's
     * cursor ({@link PaneOptions.cursor}) answers nothing at that cursor and the reset view at any other.
     */
    eventsAfter(after, staleEpoch) {
        if (this.fixedCursor !== undefined) {
            // A host's cursor names a whole view, not a place in a tail: the same cursor is nothing new, any other one a reset.
            if (!staleEpoch && after === this.fixedCursor)
                return { events: [], next: this.fixedCursor };
            return { ...this.resetView(), next: this.fixedCursor };
        }
        const start = this.total - this.tail.length;
        if (!staleEpoch && after >= start && after <= this.total) {
            const events = [];
            let size = 0;
            for (let i = after - start; i < this.tail.length && events.length < LIMITS.eventsPerReply; i++) {
                const n = bytes(JSON.stringify(this.tail[i]));
                if (events.length > 0 && size + n > LIMITS.replyBytes)
                    break;
                events.push(this.tail[i]);
                size += n;
            }
            const next = after + events.length;
            const reply = { events, next };
            if (next < this.total)
                reply.more = true;
            return reply;
        }
        return this.resetView();
    }
    /** The whole current view of the pane (WIRE.md 7.2): its items, its open asks, its state, with `next` at the count. */
    resetView() {
        // The newest items that fit: at most 2000, and inside the reply budget with room for the asks.
        const asks = this.openAsks;
        let budget = LIMITS.replyBytes - asks.reduce((n, a) => n + bytes(JSON.stringify(a)), 0) - 1024;
        const kept = [];
        const all = [...this.items.values()];
        for (let i = all.length - 1; i >= 0 && kept.length < LIMITS.resetItems; i--) {
            const n = bytes(JSON.stringify(all[i]));
            if (kept.length > 0 && n > budget)
                break;
            kept.push(all[i]);
            budget -= n;
        }
        kept.reverse();
        const events = [{ type: "reset" }];
        for (const item of kept)
            events.push({ type: "item", item });
        for (const ask of asks)
            events.push({ type: "ask", ask });
        events.push({ type: "state", state: this.effective }, { type: "synced" });
        const trimmed = all.length - kept.length;
        const reply = { events, next: this.total, reset: true };
        if (trimmed > 0)
            reply.trimmed = trimmed;
        return reply;
    }
    /** What the phone sees: waiting while any ask is open, else the program's own state. */
    get effective() {
        return this.asks.size > 0 ? "waiting" : this.base;
    }
    /** Every open ask, oldest first, at most 50. A Map keeps insertion order, which holds when two asks share a millisecond. */
    get openAsks() {
        return [...this.asks.values()].slice(0, LIMITS.openAsksPerPane).map((o) => o.ask);
    }
    /** Every open ask id, for a `stale` reply. */
    get openAskIds() {
        return [...this.asks.keys()];
    }
    info() {
        // Two parts of their own, so each field keeps its place in the snapshot: `actions` before `sessionId`, the rest after.
        const actions = {};
        if (this.actionList.length > 0)
            actions.actions = this.actionList.map((a) => ({ ...a }));
        const rest = {};
        if (this.cwd)
            rest.cwd = this.cwd;
        if (this.subtitleText !== undefined)
            rest.subtitle = this.subtitleText;
        if (this.badgeValue !== undefined)
            rest.badge = this.badgeValue;
        if (this.progressValue !== undefined)
            rest.progress = this.progressValue;
        return {
            id: this.id,
            workspaceId: this.workspaceId,
            tabId: this.tabId,
            title: this.title,
            harness: this.harness,
            state: this.effective,
            lastActiveAt: this.lastActiveAt,
            turnId: this.turnId,
            openAsks: this.openAsks,
            ...actions,
            // The conversation id the program's history serves this pane under (WIRE.md 7.16), or null.
            sessionId: this.sessionId,
            ...rest,
        };
    }
    touch() {
        this.lastActiveAt = Date.now();
        this.store.rev++;
    }
    sync() {
        if (this.effective === this.shown)
            return;
        this.shown = this.effective;
        this.append({ type: "state", state: this.shown });
    }
    state(s) {
        // A new turn starts when the pane goes from not working to working.
        if (s === "working" && this.base !== "working" && !this.turnFixed)
            this.turnId = mintId();
        this.base = s;
        this.sync();
        this.touch();
    }
    subtitle(text) {
        const next = text === null ? undefined : subtitleOf(text);
        if (next === this.subtitleText)
            return;
        this.subtitleText = next;
        this.store.rev++;
    }
    badge(value) {
        const next = value === null ? undefined : badgeOf(value);
        const same = next === undefined || this.badgeValue === undefined ? next === this.badgeValue : JSON.stringify(next) === JSON.stringify(this.badgeValue);
        if (same)
            return;
        this.badgeValue = next;
        this.store.rev++;
    }
    progress(value) {
        const next = value === null ? undefined : progressOf(value);
        const same = next === undefined || this.progressValue === undefined ? next === this.progressValue : JSON.stringify(next) === JSON.stringify(this.progressValue);
        if (same)
            return;
        this.progressValue = next;
        this.store.rev++;
    }
    event(e) {
        this.append(cleanEvent(e));
        this.touch();
    }
    ask(input, opts = {}) {
        // Revision 1 on every raise: a tool call raised again after a restart has the same options by construction.
        const ask = cleanAsk({ ...input, id: input.id ?? askIdFor(this.id, input.toolCallId), revision: 1 });
        this.refuseAllowAlways(ask.options);
        if (this.asks.has(ask.id))
            throw new TypeError(`ask id already open: ${ask.id}`);
        return new Promise((resolve, reject) => {
            const open = { ask, openedAt: Date.now(), resolve, reject };
            this.asks.set(ask.id, open);
            this.append({ type: "ask", ask });
            this.sync();
            this.touch();
            const stop = () => this.closeAsk(ask.id, "stopped", "program", new AskClosed("stopped", "program"));
            if (opts.signal?.aborted)
                stop();
            else
                opts.signal?.addEventListener("abort", stop, { once: true });
            if (ask.expiresAt !== undefined && this.asks.has(ask.id)) {
                open.timer = setTimeout(() => this.sweep(), Math.max(0, Date.parse(ask.expiresAt) - Date.now()));
            }
        });
    }
    seedAsk(record, sink) {
        if (record.askId !== record.ask.id)
            throw new TypeError(`a seeded ask's record names ${record.askId} but its ask is ${record.ask.id}`);
        const ask = cleanAsk({ ...record.ask, expiresAt: record.expiresAt ?? record.ask.expiresAt });
        this.refuseAllowAlways(ask.options);
        if (this.asks.has(ask.id))
            throw new TypeError(`ask id already open: ${ask.id}`);
        const openedAt = Date.parse(record.openedAt);
        this.asks.set(ask.id, { ask, openedAt: Number.isNaN(openedAt) ? Date.now() : openedAt, sink });
        this.append({ type: "ask", ask });
        this.sync();
    }
    seedDecided(outcomes) {
        for (const [askId, o] of outcomes) {
            const kept = { decidedBy: o.decidedBy, decidedAt: o.decidedAt };
            if (o.optionId !== undefined)
                kept.optionId = o.optionId;
            if (o.effect !== undefined)
                kept.effect = o.effect;
            this.decided.delete(askId);
            this.decided.set(askId, kept);
        }
        while (this.decided.size > DECIDED_KEPT)
            this.decided.delete(this.decided.keys().next().value);
    }
    /**
     * Close every open ask whose `expiresAt` has passed, as decided by `timeout` (WIRE.md 7.3). The timer of each ask
     * calls it, and so does every snapshot and every answer, so an ask reads as timed out on the next read even on a
     * host that put its timers to sleep.
     */
    sweep(now = Date.now()) {
        // A Map walk survives `closeAsk` deleting the entry it stands on.
        for (const [id, open] of this.asks) {
            if (open.ask.expiresAt !== undefined && Date.parse(open.ask.expiresAt) <= now) {
                // A seeded ask closes AT its expiry, not at the read, so the instances of a host with no process say the same thing.
                this.closeAsk(id, "stopped", "timeout", new AskClosed("stopped", "timeout"), undefined, open.sink === undefined ? undefined : open.ask.expiresAt);
            }
        }
    }
    /** The first decision of an ask this pane closed, or undefined for one it never raised or no longer remembers. */
    outcomeOf(askId) {
        return this.decided.get(askId);
    }
    /** A core made with `allowAlways: false` takes no `allow-always` option: over TLS the token is the only gate. */
    refuseAllowAlways(options) {
        if (this.store.allowAlways || !options.some((o) => o.effect === "allow-always"))
            return;
        throw new TypeError("an ask option with effect allow-always is refused: this durable agent is reached over TLS with a token (WIRE.md 1B), so it offers Allow and Deny only");
    }
    updateAsk(askId, patch) {
        const open = this.asks.get(askId);
        if (!open)
            return false;
        const { ask } = open;
        const next = cleanAsk({ ...ask, ...patch, revision: ask.revision + 1 });
        this.refuseAllowAlways(next.options);
        open.ask = next;
        this.append({ type: "ask", ask: open.ask });
        this.touch();
        return true;
    }
    decideAsk(askId, answer) {
        const open = this.asks.get(askId);
        if (!open)
            return false;
        if (answer === undefined) {
            this.closeAsk(askId, "stopped", "program", new AskClosed("stopped", "program"));
            return true;
        }
        checkAnswer(open.ask, answer);
        open.resolve?.(answer);
        this.closeAsk(askId, "stopped", "program", undefined, answer);
        return true;
    }
    closeAsk(askId, by, decidedBy, err, answer, decidedAt = new Date().toISOString()) {
        const open = this.asks.get(askId);
        if (!open)
            return;
        // The receipt of the decision: who and when, and for a permission the option and its effect.
        const outcome = { decidedBy, decidedAt };
        if (answer !== undefined && "optionId" in answer) {
            outcome.optionId = answer.optionId;
            const effect = open.ask.options.find((o) => o.id === answer.optionId)?.effect;
            if (effect !== undefined)
                outcome.effect = effect;
        }
        this.settle(askId, open, by, outcome, err);
    }
    /** Take an ask out of the open ones with its outcome: the receipt, the event, the state. */
    settle(askId, open, by, outcome, err) {
        this.asks.delete(askId);
        if (open.timer !== undefined)
            clearTimeout(open.timer);
        this.decided.set(askId, outcome);
        if (this.decided.size > DECIDED_KEPT)
            this.decided.delete(this.decided.keys().next().value);
        this.append({ type: "ask-closed", askId, by, waitedMs: Date.now() - open.openedAt, decidedBy: outcome.decidedBy, decidedAt: outcome.decidedAt });
        this.sync();
        this.touch();
        if (err)
            open.reject?.(err);
    }
    /**
     * The phone answers (WIRE.md 7.3). The caller has checked the revision. A closed or unknown ask is
     * `too-late`; an option that is not offered throws `BadAnswer` (400 `bad-option`), and an answer of the wrong
     * shape for the ask's kind throws `BadAnswerBody` (400 `bad-body`, WIRE.md 7.14). An ask raised again after a restart has its
     * old id, so an answer to the id the phone saw before the wake lands here.
     */
    answer(askId, answer, requestId = "") {
        const open = this.asks.get(askId);
        if (!open)
            return "too-late";
        checkAnswer(open.ask, answer);
        if (open.sink !== undefined)
            return this.answerThrough(open, open.sink, answer, requestId);
        open.resolve?.(answer);
        this.closeAsk(askId, "phone", "phone", undefined, answer);
        return "taken";
    }
    /**
     * An answer to a seeded ask goes to its sink, and the pane believes the sink: `taken` closes the ask as the phone's,
     * `decided` closes it with the first outcome and throws {@link AnswerDecided}, and `too-late` changes nothing.
     */
    async answerThrough(open, sink, answer, requestId) {
        const askId = open.ask.id;
        const reply = await sink.answer(askId, open.ask.revision, answer, requestId);
        if (reply.taken) {
            if (this.asks.get(askId) === open)
                this.closeAsk(askId, "phone", "phone", undefined, answer, reply.at);
            return "taken";
        }
        if ("decided" in reply) {
            if (this.asks.get(askId) === open)
                this.settle(askId, open, reply.decided.decidedBy === "phone" ? "phone" : "stopped", reply.decided);
            throw new AnswerDecided(reply.decided);
        }
        return "too-late";
    }
    onSend(fn) {
        this.sendFn = fn;
    }
    onAbort(fn) {
        this.abortFn = fn;
    }
    actions(list) {
        const seen = new Set();
        const next = [];
        for (const given of list ?? []) {
            if (next.length >= LIMITS.actions)
                break;
            const id = assertId(given.id, "action id");
            const label = actionLabelOf(given.label);
            if (label === "" || seen.has(id))
                continue;
            seen.add(id);
            const action = { id, label };
            if (given.icon !== undefined && ICON_NAMES.has(given.icon))
                action.icon = given.icon;
            if (given.busy === true)
                action.busy = true;
            if (given.disabled === true)
                action.disabled = true;
            next.push(action);
        }
        if (JSON.stringify(next) === JSON.stringify(this.actionList))
            return;
        this.actionList = next;
        this.store.rev++;
    }
    onAction(fn) {
        this.actionFn = fn;
    }
    /** The actions the phone may tap now: listed, and neither busy nor disabled. */
    get actionRows() {
        return this.actionList;
    }
    /** A pane runs an action when it has its own handler or the program has an `onAction` hook (the fallback). */
    get canAct() {
        return this.actionFn !== undefined || this.store.hooks.onAction !== undefined;
    }
    /** The pane's own handler wins; the program's `onAction` hook runs for a pane that has none. False: the program refused. */
    async act(o) {
        const said = this.actionFn ? await this.actionFn(o) : await this.store.hooks.onAction?.(this.ref, o);
        this.touch();
        return said !== false;
    }
    /** A pane takes text when it has its own handler or the program has an `onSend` hook (the fallback). */
    get canSend() {
        if (this.sendWhenIdleOnly && this.effective !== "idle")
            return false;
        return this.sendFn !== undefined || this.store.hooks.onSend !== undefined;
    }
    get canAbort() {
        return this.abortFn !== undefined || this.store.hooks.onAbort !== undefined;
    }
    /** This pane as a hook sees it. */
    get ref() {
        // A part of its own, so `cwd` keeps its place before `turnId`.
        const cwd = {};
        if (this.cwd)
            cwd.cwd = this.cwd;
        return {
            id: this.id,
            workspaceId: this.workspaceId,
            tabId: this.tabId,
            title: this.title,
            harness: this.harness,
            ...cwd,
            turnId: this.turnId,
        };
    }
    /** The pane's own handler wins; the program's `onSend` hook runs for a pane that has none. */
    async send(text, o) {
        if (this.sendFn)
            await this.sendFn(text, o);
        else
            await this.store.hooks.onSend?.(this.ref, { text, steer: o.steer, turnId: this.turnId, requestId: o.requestId });
        this.touch();
    }
    async abort(o) {
        if (this.abortFn)
            await this.abortFn(o);
        else
            await this.store.hooks.onAbort?.(this.ref, { turnId: this.turnId, requestId: o.requestId });
        this.touch();
    }
    close() {
        this.closed = true;
        // A Map walk survives `closeAsk` deleting the entry it stands on.
        for (const id of this.asks.keys())
            this.closeAsk(id, "stopped", "program", new AskClosed("stopped", "program"));
        this.store.panes.delete(this.id);
        this.store.rememberClosed(this);
        this.store.rev++;
    }
}
export class Store {
    /** New and random on every start, 128 bits, unless the host names one ({@link StoreSeams.epoch}). */
    epoch;
    revOf;
    receipts;
    /** `receipts`: where finished request ids are kept. Default: in memory, gone with the process. */
    tailLimit;
    /** False: an ask option with effect `allow-always` is a TypeError (a program behind TLS, WIRE.md 1B). */
    allowAlways;
    constructor(tailLimit = DEFAULT_TAIL, receipts, allowAlways = true, seams = {}) {
        this.epoch = seams.epoch === undefined ? mintId() : assertId(seams.epoch, "epoch");
        this.revOf = seams.rev;
        this.tailLimit = tailLimit;
        this.allowAlways = allowAlways;
        this.receipts = new Receipts(receipts);
    }
    /** The program's hooks (`createCore` sets them once). */
    hooks = {};
    /** Where the program's history comes from (WIRE.md 7.16). Unset: `caps.history` is false. */
    history;
    /**
     * The panes closed in this process, by conversation id, newest last, so a reopen without a hook can put the same
     * pane back. At most {@link LIMITS.panes}. A restart forgets them: the program's own hook reopens those.
     */
    closedPanes = new Map();
    rev = 1;
    /** False until the program says its layout is complete. A restarting program must not show a half-empty one. */
    ready = false;
    workspaces = new Map();
    tabs = new Map();
    panes = new Map();
    starters = new Map();
    workspace(id, o) {
        assertId(id, "workspace id");
        if (id.includes(":"))
            throw new TypeError(`a workspace id may not hold ":" (it joins tab ids): ${id}`);
        if (!this.workspaces.has(id)) {
            const cwd = cwdOf(o.cwd);
            const workspace = { id, title: cut(o.title, CAPS.title) };
            if (cwd)
                workspace.cwd = cwd;
            this.workspaces.set(id, workspace);
            this.rev++;
        }
        return {
            id,
            tab: (tabId, t) => this.tab(id, tabId, t),
        };
    }
    tab(workspaceId, id, o) {
        assertId(id, "tab id");
        if (id.includes(":"))
            throw new TypeError(`a tab id may not hold ":" (it joins the workspace id): ${id}`);
        // Tab ids are scoped to their workspace on the program's side, global on the wire: `<workspace>:<tab>`.
        const key = assertId(`${workspaceId}:${id}`, "tab id on the wire");
        if (!this.tabs.has(key)) {
            this.tabs.set(key, { id: key, workspaceId, title: cut(o.title, CAPS.title) });
            this.rev++;
        }
        return {
            id: key,
            pane: (paneId, p) => this.pane(workspaceId, key, paneId, p),
        };
    }
    /** Idempotent: the same id returns the live pane, so a restarted program can re-attach. */
    pane(workspaceId, tabId, id, o) {
        assertId(id, "pane id");
        if (o.sessionId !== undefined && o.sessionId !== null)
            assertId(o.sessionId, "pane sessionId");
        const have = this.panes.get(id);
        if (have)
            return have;
        const host = {};
        if (o.turnId !== undefined)
            host.turnId = o.turnId;
        if (o.sendWhenIdleOnly !== undefined)
            host.sendWhenIdleOnly = o.sendWhenIdleOnly;
        if (o.cursor !== undefined)
            host.cursor = o.cursor;
        const pane = new Pane(this, id, tabId, workspaceId, cut(o.title, CAPS.title), cut(o.harness, CAPS.harness), cwdOf(o.cwd), this.tailLimit, o.sessionId, host);
        // A pane shown again is open: it is no longer one a reopen could put back.
        for (const [key, closed] of this.closedPanes)
            if (closed.id === id)
                this.closedPanes.delete(key);
        this.panes.set(id, pane);
        this.rev++;
        return pane;
    }
    /**
     * What a close of this workspace, tab or pane takes with it (WIRE.md 7.9), or undefined when there is no such
     * target. The panes are listed in layout order.
     */
    closeTarget(kind, id) {
        if (kind === "pane")
            return this.panes.has(id) ? { kind, id, paneIds: [id] } : undefined;
        if (kind === "tab")
            return this.tabs.has(id) ? { kind, id, paneIds: this.paneIdsIn((p) => p.tabId === id) } : undefined;
        return this.workspaces.has(id) ? { kind, id, paneIds: this.paneIdsIn((p) => p.workspaceId === id) } : undefined;
    }
    paneIdsIn(inside) {
        return [...this.panes.values()].filter(inside).map((p) => p.id);
    }
    /**
     * Take a workspace, a tab or a pane out of the layout, with everything inside it (WIRE.md 7.9). Every open ask
     * on those panes closes as `stopped`, so nothing is left waiting for an answer that cannot come, and `rev`
     * rises once the target is gone. False when there is no such target.
     */
    close(kind, id) {
        const target = this.closeTarget(kind, id);
        if (target === undefined)
            return false;
        for (const paneId of target.paneIds)
            this.panes.get(paneId)?.close();
        if (kind === "tab")
            this.tabs.delete(id);
        if (kind === "workspace") {
            for (const [tabId, tab] of this.tabs)
                if (tab.workspaceId === id)
                    this.tabs.delete(tabId);
            this.workspaces.delete(id);
        }
        this.rev++;
        return true;
    }
    /**
     * Give a workspace or a tab a new title (WIRE.md 7.8). False when there is no such target. The id of a tab is
     * the wire's `<workspace>:<tab>`. The title is cleaned and cut like every other, and `rev` rises only when
     * what a reader sees changes.
     */
    rename(kind, id, title) {
        const rec = kind === "workspace" ? this.workspaces.get(id) : this.tabs.get(id);
        if (rec === undefined)
            return false;
        const next = cut(title, CAPS.title);
        if (rec.title !== next) {
            rec.title = next;
            this.rev++;
        }
        return true;
    }
    /** Keep a closed pane, so a reopen in this process can put it back (WIRE.md 7.16). */
    rememberClosed(pane) {
        const key = pane.sessionId ?? pane.id;
        this.closedPanes.delete(key);
        this.closedPanes.set(key, pane);
        while (this.closedPanes.size > LIMITS.panes)
            this.closedPanes.delete(this.closedPanes.keys().next().value);
    }
    /** The pane id of a conversation: the open pane that shows it, or the one this process closed for it. */
    paneOfConversation(id) {
        for (const pane of this.panes.values())
            if ((pane.sessionId ?? pane.id) === id)
                return { paneId: pane.id, open: true };
        const closed = this.closedPanes.get(id);
        return closed === undefined ? undefined : { paneId: closed.id, open: false };
    }
    /**
     * Put back the pane this process closed for a conversation (WIRE.md 7.16): the same pane id, its tail and its
     * items, in its tab, and `rev` rises. False when there is no such pane, or its tab is gone.
     */
    reopen(id) {
        const pane = this.closedPanes.get(id);
        if (pane === undefined || !this.tabs.has(pane.tabId) || this.panes.has(pane.id))
            return false;
        this.closedPanes.delete(id);
        pane.closed = false;
        this.panes.set(pane.id, pane);
        this.rev++;
        return true;
    }
    setStarters(list) {
        const rows = list.map((s) => ({ ...s, id: assertId(s.id, "starter id"), label: cut(s.label, CAPS.starterLabel) }));
        this.starters = new Map(rows.slice(0, LIMITS.starters).map((s) => [s.id, s]));
        this.rev++;
    }
    currentRev() {
        if (this.revOf === undefined)
            return this.rev;
        const rev = this.revOf();
        if (!Number.isSafeInteger(rev) || rev < 1)
            throw new RangeError(`the host's rev is a whole number from 1: ${rev}`);
        return rev;
    }
    snapshot() {
        // An ask past its `expiresAt` reads as decided by `timeout` from this read on (WIRE.md 7.3).
        for (const pane of this.panes.values())
            pane.sweep();
        return {
            rev: this.currentRev(),
            epoch: this.epoch,
            workspaces: [...this.workspaces.values()].slice(0, LIMITS.workspaces),
            tabs: [...this.tabs.values()].slice(0, LIMITS.tabs),
            panes: [...this.panes.values()].slice(0, LIMITS.panes).map((p) => p.info()),
            starters: [...this.starters.values()].map(({ id, label }) => ({ id, label })),
        };
    }
}
