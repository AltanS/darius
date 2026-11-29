// The SDK core (`@colliepwa/durable-sdk/core`): the layout a program shows, and the wire that serves it, as
// `handle(request)`. It imports no runtime module (no Bun, no Node, no Cloudflare), so it runs wherever a web `Request`
// does. A server hands each request to `core.handle`: `../server.ts` does it over a private Unix socket in Bun,
// `../node/index.ts` in Node, and `experiments/durable-member-cloudflare` does it in a Durable Object. No Pi Durable
// import here either.
import { handle } from "./handle.js";
import { Store } from "./layout.js";
export { handle, hello, versionLine } from "./handle.js";
export { AnswerDecided, AskClosed, askIdFor, cleanConversationRow, cleanItem, mintId, Store } from "./layout.js";
export { foldJournal, isTerminal, parseJournal } from "./journal.js";
export { digestOf, HttpError, isDropped, MemoryReceiptStore, PENDING_WAIT_MS, RECEIPTS_PER_GROUP, Receipts, CLOSE_GROUP, RENAME_GROUP, REOPEN_GROUP, STARTER_GROUP, } from "./receipts.js";
export { ACTION_LABEL_MAX, actionLabelOf, ANSWER_TEXT_BYTES, ANSWER_TEXT_DEFAULT, ANSWER_TEXT_MAX, assertId, BADGE_COUNT_MAX, BADGE_TEXT_MAX, badgeOf, bytes, CAPS, cursorOk, cut, hrefOf, idOk, langOf, LIMITS, PROGRESS_LABEL_MAX, PROGRESS_STEPS_MAX, LINK_LABEL_MAX, maxLengthOf, PLACEHOLDER_MAX, progressOf, PUSH_LINE_MAX, PUSH_TITLE_MAX, pushTextOf, RENAME_TITLE_MAX, renameTitleOf, safeId, SUBTITLE_MAX, subtitleOf, } from "./rules.js";
export * from "./types.js";
export { summaryOf, toAskSpec } from "./ask-policy.js";
export { argumentsView, callSummary, requireApproval } from "./approval.js";
export { SDK_VERSION } from "./version.js";
/** The durable wire version this SDK speaks (WIRE.md section 2). The package's own version is {@link SDK_VERSION}. */
export const WIRE_VERSION = 1;
/** Every cap the SDK can serve, on. `history` among them, which a program serves once `history()` has a provider. */
export const ALL_CAPS = {
    asks: true,
    starters: true,
    send: true,
    steer: true,
    abort: true,
    rename: true,
    close: true,
    actions: true,
    history: true,
    reopen: true,
};
/** Every cap off: what a given `caps` list starts from, since an absent cap is false (WIRE.md section 4). */
const NO_CAPS = {
    asks: false,
    starters: false,
    send: false,
    steer: false,
    abort: false,
    rename: false,
    close: false,
    actions: false,
    history: false,
    reopen: false,
};
export function createCore(o) {
    const seams = {};
    if (o.epoch !== undefined)
        seams.epoch = o.epoch;
    if (o.rev !== undefined)
        seams.rev = o.rev;
    const store = new Store(o.tailLimit, o.receipts, o.allowAlways ?? true, seams);
    // The alias fills `onRename` only when the hooks do not set it.
    const alias = o.onRename;
    const fromAlias = {};
    if (alias)
        fromAlias.onRename = (target) => alias(target);
    const hooks = { ...fromAlias, ...o.hooks };
    store.hooks = hooks;
    const state = {
        store,
        hostName: o.hostName,
        // Left out: everything on, history once a provider is set. Given: exactly the caps it names as true.
        caps: o.caps === undefined ? { ...ALL_CAPS, history: false, terminal: false } : { ...NO_CAPS, ...o.caps, terminal: false },
        hooks,
    };
    if (o.warn !== undefined)
        state.warn = o.warn;
    return {
        epoch: store.epoch,
        workspace: (id, w) => store.workspace(id, w),
        starters: (list) => store.setStarters(list),
        history(provider) {
            store.history = provider;
            state.caps.history = o.caps === undefined || o.caps.history === true;
            store.rev++;
        },
        ready() {
            store.ready = true;
            store.rev++;
        },
        get isReady() {
            return store.ready;
        },
        handle: (request, call) => handle(request, state, call),
    };
}
