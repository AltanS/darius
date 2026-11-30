/**
 * `GET /api/inbox.json` (0.153.0, docs/concept.md, "Inbox and digest"): what waits for the operator, built on the
 * server by src/core/inbox.ts, in the style of `/api/status.json`. `?project=<name>` narrows it to one workspace.
 * Reads only, behind the same Host and identity checks as every page. Every text in an item is cleaned, masked and
 * clipped (`inboxLine`). It is not an input of the web build: the app does not read it yet.
 */

import { inboxJson, type InboxJson } from "../core/inbox.ts";
import { listProjects } from "../core/store.ts";

/** The one read address of the inbox. */
export const INBOX_JSON_PATH = "/api/inbox.json";

export type InboxReply = { status: 200; body: InboxJson } | { status: 400 | 404; body: { error: string } };

/** The answer for a request's query: the inbox, or why not. */
export function inboxApi(query: URLSearchParams, now: Date = new Date()): InboxReply {
  const project = query.get("project");
  if (project === null) return { status: 200, body: inboxJson({ now }) };
  if (project === "") return { status: 400, body: { error: "project needs a name" } };
  if (!listProjects().includes(project)) return { status: 404, body: { error: "no such project" } };
  return { status: 200, body: inboxJson({ project, now }) };
}
