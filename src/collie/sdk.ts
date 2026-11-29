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

import { ALL_CAPS, createCore, openCollie, safeId, SDK_VERSION, WIRE_VERSION } from "../../vendor/collie-durable-sdk/dist/index.js";
import type { Badge, Collie, CollieCore, ConversationRow, HistoryProvider, Item, PaneHandle, PaneState, WorkspaceHandle } from "../../vendor/collie-durable-sdk/dist/index.js";

export { ALL_CAPS, createCore, openCollie, safeId, SDK_VERSION, WIRE_VERSION };
export type { Badge, Collie, CollieCore, ConversationRow, HistoryProvider, PaneHandle, PaneState, WorkspaceHandle };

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
  history(provider: HistoryProvider): void;
  ready(): void;
  close(): Promise<void>;
}

/**
 * The caps darius declares: history only. Every act route (answer, send, stop, action, rename, close,
 * reopen, starter) then answers 409 `not-supported` by the SDK itself. No hooks, no asks, no starters.
 */
export const AGENT_CAPS = { history: true } as const;

/** The SDK's options for darius's core. */
export interface AgentCoreOptions {
  hostName: string;
  caps: typeof AGENT_CAPS;
  tailLimit: number;
  warn: (line: string) => void;
}

/** The SDK's options for darius's core: its name, the caps and a raw tail long enough for a long run. */
export function coreOptions(warn: (line: string) => void): AgentCoreOptions {
  return { hostName: HOST_NAME, caps: AGENT_CAPS, tailLimit: 1000, warn };
}

/** A new core with no socket, for tests and for anything that brings its own transport. */
export function newCore(warn: (line: string) => void): CollieCore {
  return createCore(coreOptions(warn));
}

/** Opens the private socket at `socket` and serves a new core on it. Throws the SDK's error (bad folder mode, path too long, ...). */
export async function openAgentSdk(socket: string, warn: (line: string) => void): Promise<AgentSdk> {
  return openCollie({ ...coreOptions(warn), socket });
}
