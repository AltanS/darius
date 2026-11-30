/**
 * `darius inbox [--project P] [--json]` (0.153.0, docs/concept.md, "Inbox and digest"): everything that waits
 * for the operator, across all workspaces, from the store of this host. Read only, no model call. Works from
 * any folder: the project of the folder you stand in does not narrow it, only --project does.
 *
 * A person's command, with the guard of `darius watch set`: no `audience`, and it refuses while DARIUS_RUN or
 * DARIUS_RUN_POLICY is set. A run does not read the waiting list of other workspaces.
 *
 * Text: one line per item `SEVERITY  kind  project  title  (since, age)`, the command to run indented under
 * it, and a last line with the count per kind. Exit 0 for a successful read, also when nothing waits.
 */

import { ageWords, collectInbox, INBOX_KINDS, inboxCounts, inboxJson, type InboxItem, type InboxOptions } from "../core/inbox.ts";
import { listProjects } from "../core/store.ts";
import { errorMessage } from "../runtime.ts";
import { UsageError, type Command, type ParsedArgs } from "./registry.ts";

function isSet(name: string): boolean {
  const value = process.env[name];
  return value !== undefined && value !== "";
}

/** Refuses a read inside a run. Shared with `darius digest`. */
export function refuseInRun(args: ParsedArgs, verb: string, what = "read the waiting list of other workspaces"): number | null {
  if (!isSet("DARIUS_RUN") && !isSet("DARIUS_RUN_POLICY")) return null;
  const reason = `darius ${verb} is for a person; a run does not ${what}`;
  if (args.json) console.log(JSON.stringify({ ok: false, error: reason }));
  else console.log(`! ${reason}`);
  return 1;
}

/** The project the flag names; undefined for all. A usage error for a bare flag. */
export function projectOnly(args: ParsedArgs): string | undefined {
  const value = args.flags.project;
  if (value === undefined || value === false) return undefined;
  if (value === true || value === "") throw new UsageError("--project needs a project name");
  return value;
}

function stamp(iso: string): string {
  return `${iso.slice(0, 16).replace("T", " ")} UTC`;
}

function itemLines(item: InboxItem, now: Date): string[] {
  const head = `${item.severity.toUpperCase().padEnd(8)}  ${item.kind}  ${item.project ?? "all"}  ${item.title}  (${stamp(item.since)}, ${ageWords(item.since, now)})`;
  const lines = [head];
  if (item.detail !== undefined && item.detail !== "") lines.push(`    ${item.detail}`);
  lines.push(`    ${item.act}`);
  return lines;
}

/** The text form: the item lines and one line of counts, or "Nothing waits for you.". */
export function inboxText(items: readonly InboxItem[], now: Date): string[] {
  if (items.length === 0) return ["Nothing waits for you."];
  const counts = inboxCounts(items);
  const parts = INBOX_KINDS.filter((kind) => counts[kind] > 0).map((kind) => `${String(counts[kind])} ${kind}`);
  return [...items.flatMap((item) => itemLines(item, now)), `${String(items.length)} waiting: ${parts.join(", ")}`];
}

export const inboxCommand: Command = {
  name: "inbox",
  summary: "list everything that waits for you, across all workspaces, for a person: --project P, --json",
  flags: ["project", "json"],
  help: `usage: darius inbox [--project P] [--json]

Lists what waits for you in every workspace of this host's store: held runs, runs that ask questions,
failed runs nobody acknowledged, stuck runs, lit candles, flagged vigils, blocked keys and workspaces
darius cannot read. It is the list of "Needs you" in the web app, built on the server.
Critical first, then the oldest first. Under each item is the one command to run for it.
Read only, with no model call. It refuses inside a run. It works from any folder.
--project P lists one workspace only.`,
  run(args: ParsedArgs): Promise<number> {
    if (args.positional.length > 0) throw new UsageError("inbox takes no argument");
    const refused = refuseInRun(args, "inbox");
    if (refused !== null) return Promise.resolve(refused);
    const only = projectOnly(args);
    if (only !== undefined && !listProjects().includes(only)) {
      if (args.json) console.log(JSON.stringify({ ok: false, error: `no project '${only}' in this store` }));
      else console.log(`! no project '${only}' in this store`);
      return Promise.resolve(1);
    }
    const options: InboxOptions = { now: new Date() };
    if (only !== undefined) options.project = only;
    const now = options.now ?? new Date();
    try {
      if (args.json) {
        console.log(JSON.stringify({ ok: true, ...inboxJson(options) }));
        return Promise.resolve(0);
      }
      for (const line of inboxText(collectInbox(options), now)) console.log(line);
      return Promise.resolve(0);
    } catch (cause) {
      console.error(`darius inbox: ${errorMessage(cause)}`);
      return Promise.resolve(1);
    }
  },
};
