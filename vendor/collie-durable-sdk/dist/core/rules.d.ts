import type { Json, JsonObject, Progress } from "./types.ts";
/** Bytes per field. UTF-8 bytes, not code points. */
export declare const CAPS: {
    readonly id: 128;
    readonly hostName: 64;
    readonly title: 256;
    readonly askTitle: 256;
    readonly starterLabel: 128;
    readonly optionLabel: 128;
    readonly harness: 64;
    readonly cwd: 4096;
    readonly reason: 2048;
    readonly toolName: 128;
    readonly summary: 1024;
    readonly output: 16384;
    readonly text: 65536;
    /** `markdown` and `code` item text. */
    readonly richText: 32768;
    readonly ts: 40;
    readonly settledReason: 128;
    readonly message: 512;
    readonly sendText: 32768;
    readonly note: 2048;
    readonly body: 65536;
    /** A history cursor (WIRE.md 7.16): printable ASCII, no space. */
    readonly historyCursor: 512;
    /** The smallest `sun_path` limit of the platforms Collie runs on (macOS 104), less the closing NUL. */
    readonly socketPath: 103;
};
/** List caps. */
export declare const LIMITS: {
    /** Options of a `choice` ask or of a choice field (WIRE.md 7.14). A `permission` has `options`. */
    readonly choiceOptions: 8;
    /** Fields of a `form` ask. */
    readonly formFields: 6;
    readonly workspaces: 64;
    readonly tabs: 256;
    readonly panes: 256;
    readonly openAsksPerPane: 50;
    readonly options: 6;
    readonly starters: 50;
    /** Belt actions per pane (WIRE.md section 4, `PaneAction`). */
    readonly actions: 4;
    readonly eventsPerReply: 1000;
    readonly resetItems: 2000;
    /** The program keeps at least this many request ids per epoch. */
    readonly requestIds: 500;
    /** Conversations per page of `GET /conversations` (WIRE.md 7.16). */
    readonly conversationsPerPage: 100;
    /** Items per page of `GET /conversation/:id/items` (WIRE.md 7.16). */
    readonly historyItems: 1000;
    /** The events reply may not pass 8 MiB. This leaves room for the envelope. */
    readonly replyBytes: 8000000;
};
/** UTF-8 bytes of a string, without encoding it. A lone surrogate counts 3, as its U+FFFD replacement does. */
export declare function bytes(s: string): number;
/** A string. */
export declare function isText(value: Json | undefined): value is string;
/** A JSON object: not null and not a list. */
export declare function isRecord(value: Json | undefined): value is JsonObject;
/** A list. */
export declare function isList(value: Json | undefined): value is readonly Json[];
/** `true` or `false`. */
export declare function isFlag(value: Json | undefined): value is boolean;
/** A whole number no larger than 2^53 - 1 either way. */
export declare function isSafeInteger(value: Json | undefined): value is number;
/** 1 to 128 bytes, no control character, no whitespace, none of `/`, `?` or `#`. */
export declare function idOk(id: Json | undefined): boolean;
/** A history cursor: 1 to 512 bytes of printable ASCII with no space (WIRE.md 7.16). */
export declare function cursorOk(cursor: Json | undefined): cursor is string;
export declare function assertId(id: Json | undefined, what: string): string;
/**
 * An id a program may use for something it did not mint itself (a tool call id from a model, say).
 * A valid id comes back unchanged. Anything else maps to a valid id, the same one every time.
 */
export declare function safeId(raw: Json | undefined): string;
/**
 * Clean a display string, then cut it to `max` bytes at the last whole code point that leaves room
 * for the 3-byte `…`. Multi-line fields keep `\n` and `\t`; every other string keeps neither.
 */
export declare function cut(text: Json | undefined, max: number, multiline?: boolean): string;
/**
 * An absolute path inside the cap, else undefined (it reads as absent). Absolute is the POSIX rule, a leading
 * `/`, which is what `node:path` says on Linux, the one system the local example runs on.
 */
export declare function cwdOf(cwd: Json | undefined): string | undefined;
/** The longest title a rename may carry, in characters (code points). WIRE.md 7.8. */
export declare const RENAME_TITLE_MAX = 120;
/**
 * The title a rename asked for: trimmed, 1 to {@link RENAME_TITLE_MAX} characters, no control character.
 * A title that fails is undefined (the wire answers 400 `bad-body`). Direction marks and zero-width
 * characters are not refused; `cut` removes them like it does from every display string, and a title
 * that is nothing but those reads as empty and is refused too.
 */
export declare function renameTitleOf(title: Json | undefined): string | undefined;
/** The longest subtitle, in characters (code points). WIRE.md 7.11. */
export declare const SUBTITLE_MAX = 120;
/** The longest text badge, in characters. */
export declare const BADGE_TEXT_MAX = 12;
/** The largest count badge. */
export declare const BADGE_COUNT_MAX = 9999;
/** Clean a display string capped in characters: controls and invisibles out, trimmed, cut with `…` as the last character. Empty after cleaning: undefined. */
export declare function shortLine(text: Json | undefined, maxChars: number): string | undefined;
/** A pane's subtitle as the wire carries it (WIRE.md 7.11), or undefined when nothing is left of it. */
export declare function subtitleOf(text: Json | undefined): string | undefined;
/**
 * A pane's badge as the wire carries it (WIRE.md 7.11): `{ count }` with an integer from 0 to 9999, or `{ text }` cut to
 * 12 characters. A program that passes a count out of range or a shape with both keys made a mistake: it is a TypeError
 * here, so the wire never carries what the adapter would drop. A text with nothing left after cleaning is undefined.
 */
export declare function badgeOf(value: {
    count?: number;
    text?: string;
}): {
    count: number;
} | {
    text: string;
} | undefined;
/** The longest `placeholder` of a text ask, in characters. WIRE.md 7.14. */
export declare const PLACEHOLDER_MAX = 60;
/** The largest `maxLength` of a text ask or field. */
export declare const ANSWER_TEXT_MAX = 2000;
/** The `maxLength` of a text ask or field that names none. */
export declare const ANSWER_TEXT_DEFAULT = 500;
/** The most bytes of an answer's text or field value: {@link ANSWER_TEXT_MAX} characters at four bytes each. */
export declare const ANSWER_TEXT_BYTES: number;
/** A `maxLength` as a program passes it: a whole number from 1 to 2000, else a RangeError (WIRE.md 7.14). */
export declare function maxLengthOf(value: number): number;
/** The longest code language, in characters. WIRE.md 7.13. */
export declare const LANG_MAX = 24;
/** The longest link target, in characters. */
export declare const HREF_MAX = 2048;
/** The longest link label, in characters. */
export declare const LINK_LABEL_MAX = 120;
/** A code item's language (WIRE.md 7.13): 1 to 24 of letters, digits and `_ + # . -`. Anything else is a TypeError, because the adapter would drop the name. */
export declare function langOf(lang: Json | undefined): string;
/**
 * A link item's target (WIRE.md 7.13): an `https://` URL of at most 2048 characters, with a host, no user or password
 * and no whitespace, control or invisible character. Anything else is a TypeError, because the adapter would drop the
 * whole item.
 */
export declare function hrefOf(href: Json | undefined): string;
/** The most steps a progress carries. WIRE.md 7.12. */
export declare const PROGRESS_STEPS_MAX = 12;
/** The longest step or percent label, in characters. */
export declare const PROGRESS_LABEL_MAX = 60;
/**
 * A pane's progress as the wire carries it (WIRE.md 7.12). Steps past the 12th are left out. A program that passes an
 * unknown kind, no steps, a step with an unknown state or with no label left, or a value outside 0 to 100 made a
 * mistake: it is a TypeError or RangeError here, so the wire never carries what the adapter would drop. A percent
 * label with nothing left after cleaning is left out alone.
 */
export declare function progressOf(value: Progress): Progress;
/** The longest belt action label, in characters (code points). WIRE.md section 4. */
export declare const ACTION_LABEL_MAX = 16;
/** A belt action label: cleaned, trimmed and cut to {@link ACTION_LABEL_MAX} characters. Empty when nothing is left. */
export declare function actionLabelOf(label: Json | undefined): string;
/** The longest push title and push line an ask may carry, in characters (code points). WIRE.md section 6. */
export declare const PUSH_TITLE_MAX = 60;
export declare const PUSH_LINE_MAX = 120;
/** The push words of an ask, each part cleaned and cut. A part with nothing left is absent. */
export interface PushText {
    title?: string;
    line?: string;
}
/**
 * The words a program wants a notification for its ask to use (WIRE.md section 6): each cleaned, trimmed and cut
 * to its limit in characters. A part that is empty once cleaned is left out; undefined when neither is left.
 */
export declare function pushTextOf(push: Json | undefined): PushText | undefined;
/** ISO 8601 with a zone, at most 40 bytes, else undefined (it reads as absent). */
export declare function tsOf(ts: Json | undefined): string | undefined;
