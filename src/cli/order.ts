/**
 * `darius order add|continue|list|show|done|cancel|work` (0.155.0,
 * docs/concept.md, "Orders"): talk to the djinn of a workspace. An order is a
 * job with a branch, a git worktree, the operator's texts and its runs. The
 * reads are in src/core/orders.ts, the acts in src/runner/orders.ts.
 *
 * A person's command: no `audience`, and every verb that writes refuses
 * inside a run (src/runner/orders.ts). In the box the store is read-only and
 * the broker passes only `run hold` and `run complete`, so it fails there too.
 */

import { join } from "node:path";

import { defaultWho, readLedger } from "../core/ledger.ts";
import type { JsonValue } from "../core/model.ts";
import { listOrders, ORDER_CREATED, orderView, type OrderView } from "../core/orders.ts";
import { resolveProject } from "../core/paths.ts";
import { isProjectName, openProject, type Project } from "../core/store.ts";
import { checkoutDir } from "../core/workdir.ts";
import { orderDiffStat } from "../runner/order-git.ts";
import { addOrder, closeOrder, continueOrder, workOrder, type OrderAct, type OrderHooks } from "../runner/orders.ts";
import { deliverReport, FAILING_SKIPS } from "../runner/report.ts";
import { alertBatch } from "./run-due.ts";
import { NotFoundError, UsageError, type Command, type ParsedArgs } from "./registry.ts";
import { createRunProgressSlot } from "./run-progress.ts";

const VERBS = "add | continue | list | show | done | cancel | work";
const EXIT_OK = 0;
const EXIT_FAILED = 1;

function stringFlag(args: ParsedArgs, name: string): string | undefined {
  const value = args.flags[name];
  if (value === undefined || value === false) return undefined;
  if (value === true || value === "") throw new UsageError(`--${name} needs a value`);
  return value;
}

function projectOf(args: ParsedArgs): string {
  return resolveProject(stringFlag(args, "project"));
}

function whoOf(args: ParsedArgs): string {
  return stringFlag(args, "who") ?? defaultWho();
}

/** The operator's text: the words after the verb (and the order id), or stdin with `--stdin`. */
function textOf(args: ParsedArgs, from: number): string {
  const words = args.positional.slice(from);
  if (args.flags.stdin === true) {
    if (words.length > 0) throw new UsageError("give the text as words or with --stdin, not both");
    return args.stdin ?? "";
  }
  if (words.length === 0) throw new UsageError("missing <text>: what the djinn should do (or --stdin)");
  return words.join(" ");
}

function orderArg(args: ParsedArgs, verb: string): string {
  const order = args.positional[1];
  if (order === undefined || order === "") throw new UsageError(`order ${verb}: missing <order>`);
  return order;
}

function refuse(args: ParsedArgs, reason: string): number {
  if (args.json) console.log(JSON.stringify({ ok: false, error: reason }));
  else console.log(`! ${reason}`);
  return EXIT_FAILED;
}

interface WaitHooksHandle {
  readonly hooks: OrderHooks;
  readonly stop: () => void;
}

/** The hooks of a run in this process (`--wait`): the report goes to stderr, so stdout keeps the one answer. */
function waitHooks(verb: string, project: string, isJson: boolean): WaitHooksHandle {
  const progress = createRunProgressSlot();
  const store = openProject(project);
  return {
    hooks: {
      onReport: async (report, cfg) => {
        progress.stop();
        await deliverReport(report, {
          webhook: cfg?.notify.webhook ?? "",
          isJson: false,
          scope: "all",
          print: (line) => {
            process.stderr.write(`${line}\n`);
          },
        });
        await alertBatch(report, `order ${verb}`);
      },
      onStarted: (run) => {
        progress.start({
          prefix: `darius order ${verb}: started run `,
          run,
          label: `order ${verb}`,
          runDir: join(store.root, "runs", run),
          isJson,
        });
      },
    },
    stop: () => {
      progress.stop();
    },
  };
}

/** The `--json` answer of add and continue. */
interface ActJson {
  ok: true;
  project: string;
  order: string;
  state: string;
  replayed?: true;
  branch?: string;
  worktree?: string;
}

/** What `order show` adds to the view: where the branch started, and what it changed since. */
interface ShowExtra {
  base?: string;
  baseSha?: string;
  diffStat?: string;
}

function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

/** The answer of add and continue: the order and its state, or the refusal. */
function printAct(args: ParsedArgs, project: string, act: OrderAct): number {
  if ("refused" in act) return refuse(args, act.refused);
  const view = orderView(openProject(project), readLedger(openProject(project)), act.order);
  if (args.json) {
    const out: ActJson = { ok: true, project, order: act.order, state: act.state };
    if (act.replayed === true) out.replayed = true;
    if (view !== undefined) {
      out.branch = view.branch;
      out.worktree = view.worktree;
    }
    console.log(JSON.stringify(out));
    return EXIT_OK;
  }
  const replay = act.replayed === true ? " (the same key: nothing new)" : "";
  console.log(`order ${act.order}: ${act.state}${replay}`);
  if (view !== undefined) console.log(`  branch ${view.branch}, worktree ${view.worktree}`);
  return EXIT_OK;
}

async function orderAdd(args: ParsedArgs): Promise<number> {
  const project = projectOf(args);
  const text = textOf(args, 1);
  const req: Parameters<typeof addOrder>[0] = { project, text, who: whoOf(args), isWait: args.flags.wait === true };
  const key = stringFlag(args, "key");
  if (key !== undefined) req.key = key;
  const wait = waitHooks("add", project, args.json);
  try {
    return printAct(args, project, await addOrder(req, wait.hooks));
  } finally {
    wait.stop();
  }
}

async function orderContinue(args: ParsedArgs): Promise<number> {
  const project = projectOf(args);
  const order = orderArg(args, "continue");
  const text = textOf(args, 2);
  const req: Parameters<typeof continueOrder>[0] = { project, order, text, who: whoOf(args), isWait: args.flags.wait === true };
  const key = stringFlag(args, "key");
  if (key !== undefined) req.key = key;
  const wait = waitHooks("continue", project, args.json);
  try {
    return printAct(args, project, await continueOrder(req, wait.hooks));
  } finally {
    wait.stop();
  }
}

function storeOf(name: string): Project {
  if (!isProjectName(name)) throw new UsageError(`'${name}' is not a project name`);
  return openProject(name);
}

function orderList(args: ParsedArgs): number {
  const project = storeOf(projectOf(args));
  const orders = listOrders(project, readLedger(project), { includeClosed: args.flags.all === true });
  if (args.json) {
    console.log(JSON.stringify({ ok: true, project: project.name, orders }));
    return EXIT_OK;
  }
  if (orders.length === 0) {
    console.log(args.flags.all === true ? "No orders." : "No open orders. darius order list --all shows the closed ones too.");
    return EXIT_OK;
  }
  for (const view of orders) console.log(`${view.order}  ${view.state.padEnd(7)}  ${view.title}  (${String(view.runs.length)} run(s), ${String(view.commits.length)} commit(s))`);
  return EXIT_OK;
}

/** `base` and `base_sha` of the order, from its `order.created` line. */
function baseOf(project: Project, order: string): { base: string; baseSha: string } | undefined {
  const line = readLedger(project).find((one) => one.type === ORDER_CREATED && one.order === order);
  const base = line?.base;
  const baseSha = line?.base_sha;
  if (!isText(base) || !isText(baseSha)) return undefined;
  return { base, baseSha };
}

function showLines(view: OrderView, extra: ShowExtra): string[] {
  const lines = [`order ${view.order}: ${view.state}`, `  ${view.title}`, `  branch ${view.branch}${extra.base === undefined ? "" : ` from ${extra.base} (${(extra.baseSha ?? "").slice(0, 12)})`}`, `  worktree ${view.worktree}`, "", "Texts:"];
  for (const [index, turn] of view.turns.entries()) lines.push(`  ${String(index + 1)}. ${turn.who}, ${turn.at}`, ...turn.text.split("\n").map((line) => `     ${line}`));
  lines.push("", "Runs:");
  if (view.runs.length === 0) lines.push("  (none yet)");
  for (const run of view.runs) lines.push(`  ${run.run}  ${run.phase}${run.outcome === undefined ? "" : ` ${run.outcome}`}${run.result === undefined ? "" : `: ${run.result}`}`);
  lines.push("", "Commits:");
  if (view.commits.length === 0) lines.push("  (none)");
  for (const commit of view.commits) lines.push(`  ${commit.sha.slice(0, 12)}  run ${commit.run}`);
  if (extra.diffStat !== undefined && extra.diffStat !== "") lines.push("", "Changes against the base:", ...extra.diffStat.split("\n").map((line) => `  ${line}`));
  return lines;
}

function orderShow(args: ParsedArgs): number {
  const project = storeOf(projectOf(args));
  const order = orderArg(args, "show");
  const view = orderView(project, readLedger(project), order);
  if (view === undefined) throw new NotFoundError(`no order '${order}' in ${project.name}`);
  const base = baseOf(project, order);
  const checkout = checkoutDir(project, readLedger(project));
  const diffStat = base === undefined || checkout === undefined ? undefined : orderDiffStat({ checkout, baseSha: base.baseSha, branch: view.branch });
  if (args.json) {
    console.log(JSON.stringify({ ok: true, ...view, base: base?.base ?? null, base_sha: base?.baseSha ?? null, diff_stat: diffStat ?? null }));
    return EXIT_OK;
  }
  const extra: ShowExtra = {};
  if (base !== undefined) {
    extra.base = base.base;
    extra.baseSha = base.baseSha;
  }
  if (diffStat !== undefined) extra.diffStat = diffStat;
  for (const line of showLines(view, extra)) console.log(line);
  return EXIT_OK;
}

function orderClose(args: ParsedArgs, why: "done" | "cancelled"): number {
  const project = projectOf(args);
  const order = orderArg(args, why === "done" ? "done" : "cancel");
  const act = closeOrder({ project, order, why, who: whoOf(args), remove: args.flags.remove === true });
  if ("refused" in act) return refuse(args, act.refused);
  if (args.json) console.log(JSON.stringify({ ok: true, project, order, state: act.state, why, removed: args.flags.remove === true }));
  else console.log(`order ${order}: closed (${why})${args.flags.remove === true ? "; worktree removed, the branch stays" : "; the worktree and the branch stay"}`);
  return EXIT_OK;
}

/** `order work`: the internal verb a detached start runs. Its report goes to stdout (the log) and the alerts go out. */
async function orderWork(args: ParsedArgs): Promise<number> {
  const project = projectOf(args);
  const order = orderArg(args, "work");
  const progress = createRunProgressSlot();
  const store = openProject(project);
  const hooks: OrderHooks = {
    onReport: async (report, cfg) => {
      progress.stop();
      await deliverReport(report, { webhook: cfg?.notify.webhook ?? "", isJson: args.json, scope: "all" });
      await alertBatch(report, "order work");
    },
    onStarted: (run) => {
      progress.start({
        prefix: "darius order work: started run ",
        run,
        label: `order ${order}`,
        runDir: join(store.root, "runs", run),
        isJson: args.json,
      });
    },
  };
  let result: Awaited<ReturnType<typeof workOrder>>;
  try {
    result = await workOrder({ project, order, who: whoOf(args) }, hooks);
  } finally {
    progress.stop();
  }
  if (result.refused !== undefined) return refuse(args, result.refused);
  const failed = result.entries.some((entry) => entry.end === "failed" || FAILING_SKIPS.has(entry.reason ?? ""));
  return failed ? EXIT_FAILED : EXIT_OK;
}

export const orderCommand: Command = {
  name: "order",
  summary: "talk to the djinn of a workspace: an order is a job with a branch and a worktree (add, continue, list, show, done, cancel)",
  usage: `order ${VERBS.replaceAll(" | ", "|")}`,
  flags: ["project", "json", "stdin", "key", "wait", "all", "remove", "who"],
  help: `usage: darius order add <text> [--project P] [--key K] [--wait] [--json]   (text also by --stdin)
       darius order continue <order> <text> [--key K] [--wait] [--json]
       darius order list [--all] [--json]
       darius order show <order> [--json]
       darius order done <order> [--remove]
       darius order cancel <order> [--remove]
       darius order work <order>            internal: darius starts it

An order is a job for the djinn of a workspace: an id, a branch, a git worktree, your texts and
its runs. The workspace's .darius.toml names the ritual every order run uses, in [orders].

add makes the branch darius/order-<order> and its worktree, then starts a run at once and
answers with the order id and its state. continue adds your next text and starts the next run in
the same worktree, in the same session when this host still has it. The djinn edits files in
the worktree only. It cannot commit or push: darius commits its changes after each run. darius
never pushes and never merges an order branch. You merge it.

One order of a workspace runs at a time. The others wait as queued, and start when a run ends.
States: queued, running, held, idle (the djinn waits for you), failed, closed.

--key K makes a repeated add or continue safe: with a key that exists, darius answers with that
order and writes nothing new. --wait runs the work in this terminal instead of in the background.
continue refuses while the djinn works or the order is held, and on a closed order.
done and cancel close the order. With --remove they also remove its worktree with
git worktree remove; the branch stays. An order verb refuses inside a run.
work is the internal verb the background start runs; you do not need it.`,
  run(args: ParsedArgs): Promise<number> {
    const verb = args.positional[0];
    switch (verb) {
      case "add":
        return orderAdd(args);
      case "continue":
        return orderContinue(args);
      case "list":
        return Promise.resolve(orderList(args));
      case "show":
        return Promise.resolve(orderShow(args));
      case "done":
        return Promise.resolve(orderClose(args, "done"));
      case "cancel":
        return Promise.resolve(orderClose(args, "cancelled"));
      case "work":
        return orderWork(args);
      default:
        throw new UsageError(`order needs a verb: ${VERBS}`);
    }
  },
};
