/**
 * The one seam to Collie's durable agent SDK (0.149.0, docs/collie.md). Only src/collie/ imports the
 * vendored copy in `vendor/collie-durable-sdk/` (package `@colliepwa/durable-sdk`, version in its VERSION
 * file), and only through this file: everything else in darius talks to src/collie/ with darius's own types.
 * The wire is experimental, so a change of the SDK touches this file, the vendored folder and src/collie/.
 *
 * The SDK is plain JavaScript with its types beside it. It is not part of darius's lint or tsc program (its
 * `.js` is excluded, its `.d.ts` is used). It has no runtime dependency: on Bun it serves the socket with the
 * Bun server, elsewhere with node:http.
 */

import { readFileSync } from "node:fs";
import { userInfo } from "node:os";

import { ALL_CAPS, askIdFor, createCore, HttpError, openCollie, safeId, SDK_VERSION, WIRE_VERSION } from "../../vendor/collie-durable-sdk/dist/index.js";
import type {
  Answer,
  Badge,
  CallerCheck,
  CallerInfo,
  Collie,
  CollieCore,
  ConversationRow,
  FormAskInput,
  HistoryProvider,
  Item,
  PaneHandle,
  OpenOptions,
  PaneState,
  SendContext,
  Starter,
  TextAskInput,
  WorkspaceHandle,
} from "../../vendor/collie-durable-sdk/dist/index.js";

export { ALL_CAPS, askIdFor, createCore, HttpError, openCollie, safeId, SDK_VERSION, WIRE_VERSION };
export type { Answer, Badge, CallerCheck, CallerInfo, Collie, CollieCore, ConversationRow, FormAskInput, HistoryProvider, PaneHandle, PaneState, SendContext, Starter, TextAskInput, WorkspaceHandle };

/** One item of a conversation as the phone shows it. */
export type ChatItem = Item;

/** The wire's own name for what this agent is. */
export const HOST_NAME = "darius";
/** The single SDK workspace. */
export const WORKSPACE_ID = "darius";

/** What darius needs of an opened SDK: the core (for tests and for the wire), the layout and the end. */
export interface AgentSdk {
  readonly address: string;
  readonly core: CollieCore;
  workspace(id: string, o: { title: string; cwd?: string }): WorkspaceHandle;
  /** The starters the phone may tap (0.155.0, orders); they work only with the `starters` cap. */
  starters(list: Starter[]): void;
  history(provider: HistoryProvider): void;
  ready(): void;
  close(): Promise<void>;
}

/**
 * The caps darius declares when it is read only: history only. Every act route but answer (send, stop, action,
 * rename, close, reopen, starter) then answers 409 `not-supported` by the SDK itself; an answer finds no ask and
 * is `too-late`. No hooks, no asks, no starters.
 */
export const AGENT_CAPS = { history: true } as const;

/**
 * The caps with question cards on (0.152.0): history and asks. The caps given to the SDK are the whole list, so
 * every other act stays `not-supported`. darius raises only `text` and `form` asks, one per hold.
 */
export const CARDS_CAPS = { history: true, asks: true } as const;

/**
 * The caps with orders on (0.155.0): question cards, plus text to an order pane (`send`) and one starter per project
 * for a new order (`starters`). Orders need the cards' caller rule, so these caps exist only with a `CardsRule`:
 * send and starters are never declared under the SDK's default caller check.
 */
export const ORDERS_CAPS = { history: true, asks: true, send: true, starters: true } as const;

/** What the caller rule needs: the units that may act, and, for a test, the uid and a reader of `/proc/<pid>/cgroup`. */
export interface CardsRule {
  units: readonly string[];
  /** Orders on (0.155.0): the same rule also guards send and starters, and the caps are ORDERS_CAPS. */
  isOrders?: boolean;
  /** darius's own uid; default: this process's. */
  uid?: number;
  /** Reads `/proc/<pid>/cgroup`; default: the file. A throw is a refusal. */
  readCgroup?: (pid: number) => string;
}

/** One path segment of a cgroup: no slash, not empty, not `.` or `..`. */
const SEGMENT = /^(?!\.\.?$)[^/]+$/u;

/**
 * The unit of a process of user `uid`, read from its cgroup file (0.152.0), or undefined when the file does not fit
 * the one shape the rule allows: cgroup v2 only (exactly one line, `0::<path>`), and the path is exactly
 * `/user.slice/user-<uid>.slice/user@<uid>.service/<zero or more segments that end in .slice>/<unit>`. The unit is
 * the LAST segment and must end in `.service` or `.scope`. So a system unit, another user's manager, a path below a
 * unit (`.../collie.service/sub`), a fake nesting (`.../evil.service/collie.service`) and a v1 or hybrid file all give
 * undefined. darius does not use the SDK's `systemdUnitOf`, which takes the last `.service` or `.scope` segment of
 * any path.
 */
export function userUnitOf(cgroup: string, uid: number): string | undefined {
  const lines = cgroup.split("\n").filter((line) => line !== "");
  if (lines.length !== 1) return undefined;
  const line = lines[0] ?? "";
  if (!line.startsWith("0::")) return undefined;
  const segments = line.slice(3).split("/");
  if (segments[0] !== "") return undefined;
  const rest = segments.slice(1);
  const head = [`user.slice`, `user-${String(uid)}.slice`, `user@${String(uid)}.service`];
  if (rest.length < head.length + 1 || head.some((segment, index) => rest[index] !== segment)) return undefined;
  const below = rest.slice(head.length);
  const unit = below.at(-1) ?? "";
  const slices = below.slice(0, -1);
  if (!below.every((segment) => SEGMENT.test(segment))) return undefined;
  if (!slices.every((segment) => segment.endsWith(".slice"))) return undefined;
  return unit.endsWith(".service") || unit.endsWith(".scope") ? unit : undefined;
}

/**
 * The SDK's `callerCheck` with cards on: true only when the caller's cgroup puts it directly in one of `units` of
 * darius's own user manager (`userUnitOf`), by exact name. The SDK refuses `self`, `descendant` and `unknown` callers
 * before it asks this function, and only an exact `true` lets an act through. No pid, an unreadable file, a file of
 * another shape and any throw are false. A HEURISTIC: a process of the same user can enter that unit (docs/collie.md,
 * "Security"), so the box stays the wall.
 */
export function cardsCallerCheck(rule: CardsRule): (caller: CallerInfo) => boolean {
  const allowed = new Set(rule.units);
  const uid = rule.uid ?? userInfo().uid;
  const read = rule.readCgroup ?? ((pid: number): string => readFileSync(`/proc/${String(pid)}/cgroup`, "utf8"));
  return (caller: CallerInfo): boolean => {
    try {
      if (caller.relation !== "other" || caller.pid === undefined || !Number.isSafeInteger(caller.pid) || caller.pid < 1) return false;
      const unit = userUnitOf(read(caller.pid), uid);
      return unit !== undefined && allowed.has(unit);
    } catch {
      return false;
    }
  };
}

/** The SDK's options for darius's core. */
export interface AgentCoreOptions {
  hostName: string;
  caps: typeof AGENT_CAPS | typeof CARDS_CAPS | typeof ORDERS_CAPS;
  tailLimit: number;
  warn: (line: string) => void;
}

/** The caps for a rule: none, read only; cards; cards and orders. */
function capsOf(cards: CardsRule | undefined): AgentCoreOptions["caps"] {
  if (cards === undefined) return AGENT_CAPS;
  return cards.isOrders === true ? ORDERS_CAPS : CARDS_CAPS;
}

/** The SDK's options for darius's core: its name, the caps and a raw tail long enough for a long run. */
export function coreOptions(warn: (line: string) => void, cards?: CardsRule): AgentCoreOptions {
  return { hostName: HOST_NAME, caps: capsOf(cards), tailLimit: 1000, warn };
}

/** A new core with no socket, for tests and for anything that brings its own transport. With `cards`, it declares asks. */
export function newCore(warn: (line: string) => void, cards?: CardsRule): CollieCore {
  return createCore(coreOptions(warn, cards));
}

/**
 * The SDK's open options for `socket`. Read only, the SDK keeps its default `descendant` check and the caps are
 * history only. With `cards` (and with orders, which ride on the cards' rule), the caller rule is the function of
 * `cardsCallerCheck` with the cards' units, for every act: answer, send and starter alike. No other path declares
 * an act cap.
 */
export function openOptions(socket: string, warn: (line: string) => void, cards?: CardsRule): OpenOptions {
  if (cards === undefined) return { ...coreOptions(warn), socket };
  const callerCheck: CallerCheck = cardsCallerCheck(cards);
  return { ...coreOptions(warn, cards), socket, callerCheck };
}

/**
 * Opens the private socket at `socket` and serves a new core on it (`openOptions`). Throws the SDK's error (bad
 * folder mode, path too long, ...). The SDK takes a caller rule on Bun on Linux only; elsewhere the start throws an
 * error that names `callerCheck`.
 */
export async function openAgentSdk(socket: string, warn: (line: string) => void, cards?: CardsRule): Promise<AgentSdk> {
  return openCollie(openOptions(socket, warn, cards));
}

/** True when this runtime can run the caller rule at all: Bun on Linux (the SDK's own rule). */
export function canRunCallerRule(runtime: { isBun: boolean; platform: string }): boolean {
  return runtime.isBun && runtime.platform === "linux";
}

/** One ask as darius raises it: a text or a form. */
export type CardInput = TextAskInput | FormAskInput;

/** The answer of a card: the text of a text card, the values of a form. */
export type CardAnswer = Answer;
