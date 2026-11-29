/**
 * `darius unlink [--project <name>] [--json]` (0.146.0)
 *
 * The reverse of `darius link`. It takes away the record that this host holds
 * a checkout of a workspace: it removes the entry from `links.toml` and appends
 * one `project.unlinked` ledger line for this host. After it this host treats
 * the workspace as a mirrored copy (src/core/workdir.ts): no checkout, no
 * import path, no store dir. The work of the workspace skips here as
 * `no-workdir`, and other hosts see this host as a copy, never as the place a
 * ritual runs. `darius link` inside a checkout brings it back.
 *
 * Run it inside the checkout, or name the workspace with `--project`. It
 * refuses, with exit 1 and one plain sentence, when a run of the workspace is
 * open or held on this host, and when the workspace is not linked here (no
 * entry in `links.toml`, and no checkout found through an import either).
 * With `--json` a refusal is `{ok: false, project, reason, detail}` on stdout.
 * It also deletes `behind.json`, the record about the old checkout. A usage
 * error (no workspace named, none known) exits 2.
 */

import { clearBehindRecord } from "../core/checkout-behind.ts";
import { appendLine, defaultWho, hostId, readLedger } from "../core/ledger.ts";
import { readLinks, removeLink } from "../core/links.ts";
import type { LedgerLine } from "../core/model.ts";
import { resolveProject } from "../core/paths.ts";
import { openProject } from "../core/store.ts";
import { checkoutDir, UNLINKED_LINE } from "../core/workdir.ts";
import { viewRun } from "../runner/run-due.ts";
import { UsageError, type Command, type ParsedArgs } from "./registry.ts";

const USAGE = "usage: darius unlink [--project <name>] [--json]";

/** Why `unlink` refused. */
type Refusal = { reason: "open-run" | "not-linked"; detail: string };

/** The host of the newest start or resume line of a run: where it runs now. */
function runHost(lines: readonly LedgerLine[], run: string): string | undefined {
  return lines.findLast((line) => line.run === run && (line.type === "run.started" || line.type === "run.resumed"))?.host;
}

/** A run of the workspace that is open or held on this host, as `run <id> is held`; undefined when there is none. */
function openRunHere(lines: readonly LedgerLine[]): string | undefined {
  const here = hostId();
  const runs = [...new Set(lines.flatMap((line) => (line.type.startsWith("run.") && line.run !== undefined ? [String(line.run)] : [])))];
  for (const run of runs) {
    if (runHost(lines, run) !== here) continue;
    const { phase } = viewRun(lines, run);
    if (phase === "running" || phase === "held") return `${run} is ${phase === "held" ? "held" : "open"}`;
  }
  return undefined;
}

interface UnlinkResult {
  ok: true;
  project: string;
  outcome: "unlinked";
  /** The checkout dir this host held, when known. */
  dir?: string;
  /** An entry was removed from `links.toml`. */
  removed: boolean;
}

function refuse(args: ParsedArgs, project: string, refusal: Refusal): number {
  if (args.json) console.log(JSON.stringify({ ok: false, project, ...refusal }));
  else console.error(`darius: ${refusal.detail}`);
  return 1;
}

function runUnlink(args: ParsedArgs): number {
  if (args.positional.length > 0) throw new UsageError(USAGE);
  const flag = args.flags.project;
  if (flag === true || flag === false) throw new UsageError("--project needs a workspace name");
  const name = resolveProject(flag);
  const project = openProject(name);
  const ledger = readLedger(project);
  const entry = readLinks().get(name);
  const found = entry ?? checkoutDir(project, ledger);
  if (found === undefined) return refuse(args, name, { reason: "not-linked", detail: `${name} is not linked on this machine, so there is nothing to unlink.` });
  const open = openRunHere(ledger);
  if (open !== undefined) return refuse(args, name, { reason: "open-run", detail: `Run ${open} on this machine. Finish it before you unlink ${name}.` });
  const removed = removeLink(name) !== undefined;
  clearBehindRecord(project);
  appendLine(project, { who: defaultWho(), type: UNLINKED_LINE, path: found });
  if (args.json) {
    const result: UnlinkResult = { ok: true, project: name, outcome: "unlinked", dir: found, removed };
    console.log(JSON.stringify(result));
    return 0;
  }
  console.log(`✓ unlinked ${name} from ${found}. This machine now treats it as a copy; run darius link inside a checkout to bring it back.`);
  return 0;
}

export const unlinkCommand: Command = {
  name: "unlink",
  help: USAGE,
  flags: [],
  summary: "take away this host's checkout of a project, the reverse of link; run it inside the checkout or pass --project",
  async run(args: ParsedArgs): Promise<number> {
    return runUnlink(args);
  },
};
