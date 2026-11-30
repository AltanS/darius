/**
 * The acts of orders (0.155.0, docs/concept.md, "Orders"): add, continue,
 * work, done and cancel. The reads are in src/core/orders.ts, the git calls
 * in src/runner/order-git.ts.
 *
 * `addOrder` makes the order's branch and worktree, writes `order.created`
 * and starts `darius order work` detached. `continueOrder` writes
 * `order.said` and starts it again. Both answer at once with the order id
 * and its state. `--wait` (`isWait`) runs the work in this process instead.
 *
 * `workOrder` runs the order's pending texts through run-due (option
 * `order`, src/runner/run-due.ts): every check before the model call stays.
 * The one open run per ritual gives one active order per workspace: while a
 * run of the order ritual is open or held, another order waits in `queued`.
 * When a run ends, the same process starts the oldest queued order of the
 * project, at most MAX_WORK_RUNS in one process.
 *
 * Every act is a person's. Inside a run the store is read-only and the box
 * broker passes only `run hold` and `run complete`; outside the box a run's
 * call is refused too, by DARIUS_RUN and DARIUS_RUN_POLICY, as for
 * `darius run answer`.
 */

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, statSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";

import { findSystemdRun } from "../core/box-scope.ts";
import type { Config } from "../core/config.ts";
import { appendLine, hostId, readLedger } from "../core/ledger.ts";
import { readMarker } from "../core/marker.ts";
import type { Document, Ritual } from "../core/model.ts";
import {
  nextQueued,
  ORDER_CLOSED,
  ORDER_CREATED,
  ORDER_ID,
  ORDER_SAID,
  listOrders,
  orderBranch,
  orderByKey,
  ordersConfigOf,
  ordersToday,
  orderTitle,
  orderView,
  pendingTurns,
  type OrdersConfig,
  type OrderState,
  type OrderView,
} from "../core/orders.ts";
import { projectDir } from "../core/paths.ts";
import { sshDariusLine } from "../core/ssh.ts";
import { isProjectName, itemRef, openProject, type Project } from "../core/store.ts";
import { localToday } from "../core/sweep.ts";
import { unitPath } from "../core/unit-path.ts";
import { checkoutDir, checkoutHosts, ritualHost } from "../core/workdir.ts";
import { errorMessage } from "../runtime.ts";
import { dariusBin } from "./launch.ts";
import { addOrderWorktree, currentBranch, orderWorktreePath, removeOrderWorktree } from "./order-git.ts";
import type { BatchReport, RitualEntry } from "./report.ts";
import { DEFAULT_RUN_TIMEOUT_MS, runDue, viewRun } from "./run-due.ts";

export type OrderAct = { order: string; state: OrderState; replayed?: true } | { refused: string };

/** Why an act did not happen, in one sentence for the operator. */
interface Refusal {
  refused: string;
}

/** The most runs one `order work` process starts: its own order, then the queue. */
export const MAX_WORK_RUNS = 10;
/** The longest operator text darius takes, in characters. The prompt carries every text of the order. */
export const ORDER_TEXT_MAX = 20_000;

/** What a caller of the acts may add: the report of each run, for the CLI to deliver (src/cli/order.ts). */
export interface OrderHooks {
  onReport?: (report: BatchReport, cfg: Config | null) => Promise<void>;
  onStarted?: (run: string) => void;
  /** Starts `order work` detached; tests replace it. Default: startOrderWork. */
  start?: (start: WorkStart) => void;
}

/** One detached start of `darius order work`. */
export interface WorkStart {
  project: Project;
  order: string;
  /** How many texts the order has: it names the transient unit, so each start has its own. */
  turn: number;
  who: string;
}

function isSet(name: string): boolean {
  const value = process.env[name];
  return value !== undefined && value !== "";
}

/** The refusal inside a run: an order is the operator's, never a djinn's. */
function insideRun(): Refusal | undefined {
  if (!isSet("DARIUS_RUN") && !isSet("DARIUS_RUN_POLICY")) return undefined;
  return { refused: "darius order is for a person; a run never adds, continues, works or closes an order" };
}

/** Where orders of a project start: its store, checkout, marker config and ritual, on this host. */
interface Place {
  project: Project;
  checkout: string;
  config: OrdersConfig;
  ritual: Document<Ritual>;
}

/** The `ssh <host> darius ...` line for a verb that must run on `host`. */
function elsewhere(host: string, argv: readonly string[], why: string): Refusal {
  return { refused: `orders of this workspace run on ${host} (${why}): ${sshDariusLine(host, argv)}` };
}

/**
 * The project's place on this host, or why orders cannot start here: no such
 * project, its checkout is on another host (with the ssh line), no
 * `[orders]` in its marker, or the order ritual is not in the store.
 */
function placeOf(name: string, argv: readonly string[]): Place | Refusal {
  if (!isProjectName(name) || !existsSync(projectDir(name))) return { refused: `no project ${name} in the store on this host` };
  const project = openProject(name);
  const ledger = readLedger(project);
  const checkout = checkoutDir(project, ledger);
  if (checkout === undefined) {
    const other = [...checkoutHosts(ledger)].find((host) => host !== hostId());
    if (other !== undefined) return elsewhere(other, argv, "its checkout is linked there");
    return { refused: `no checkout of ${name} is linked on this host: run darius link inside one` };
  }
  let config: OrdersConfig | undefined;
  try {
    config = ordersConfigOf(readMarker(checkout));
  } catch (cause) {
    return { refused: errorMessage(cause) };
  }
  if (config === undefined) return { refused: `orders are off in ${name}: add an [orders] table with an on-demand act ritual to .darius.toml in ${checkout}` };
  const ritual = project.readItem<Ritual>("ritual", config.ritual);
  if (ritual === null) return { refused: `the order ritual ${config.ritual} of ${name} is not in the store yet: commit .darius.toml, then darius ritual reconcile` };
  const right = ritualHost(project, ledger, ritual);
  if (right !== null && right.host !== hostId()) return elsewhere(right.host, argv, right.why === "pinned" ? `ritual ${config.ritual} is pinned there` : "its checkout is linked there");
  return { project, checkout, config, ritual };
}

/** The text an act takes: trimmed, not empty, not too long. */
function textProblem(text: string): string | undefined {
  if (text.trim() === "") return "an order needs a text: what the djinn should do";
  if ([...text].length > ORDER_TEXT_MAX) return `the text has more than ${String(ORDER_TEXT_MAX)} characters; put long material in a file of the repo and name it`;
  return undefined;
}

/** The per_day refusal, or undefined while the project is below its limit. */
function perDayProblem(project: Project, config: OrdersConfig, now: Date): string | undefined {
  const taken = ordersToday(readLedger(project), { today: localToday(now), dayOf: localToday });
  if (taken < config.perDay) return undefined;
  return `${project.name} took ${String(taken)} order texts today, its per_day limit in [orders] of .darius.toml; try again tomorrow, or raise per_day`;
}

/** A new order id, unique in the project: `o-<YYYYMMDD>-<4 lowercase base36>`. */
function newOrderId(project: Project, now: Date): string {
  const day = localToday(now).replaceAll("-", "");
  const taken = new Set(listOrders(project, readLedger(project), { includeClosed: true }).map((view) => view.order));
  for (let attempt = 0; attempt < 64; attempt += 1) {
    const tail = [...randomBytes(4)].map((byte) => (byte % 36).toString(36)).join("");
    const id = `o-${day}-${tail}`;
    if (ORDER_ID.test(id) && !taken.has(id) && !existsSync(orderWorktreePath(project.name, id))) return id;
  }
  throw new Error(`cannot find a free order id for ${day} in ${project.name}`);
}

function stateOf(project: Project, order: string): OrderState {
  return orderView(project, readLedger(project), order)?.state ?? "queued";
}

/** Starts the work of an order: in this process with `isWait`, else detached. */
async function startWork(place: { project: Project; order: string; who: string; isWait: boolean }, hooks: OrderHooks): Promise<void> {
  const { project, order, who } = place;
  if (place.isWait) {
    await workOrder({ project: project.name, order, who }, hooks);
    return;
  }
  const turn = orderView(project, readLedger(project), order)?.turns.length ?? 1;
  try {
    (hooks.start ?? startOrderWork)({ project, order, turn, who });
  } catch (cause) {
    throw new Error(`order ${order} is queued, but its run did not start (${errorMessage(cause)}); start it with darius order work ${order} --project ${project.name}`, { cause });
  }
}

/** The order `addOrder` minted under the lock, or the one a repeated key names. */
interface Minted {
  order: string;
  replayed?: true;
  branch?: string;
  worktree?: string;
  base?: string;
}

/** `darius order add`: a new order with its branch and worktree, and its first run started. */
export async function addOrder(req: { project: string; text: string; who: string; key?: string; isWait?: boolean }, hooks: OrderHooks = {}): Promise<OrderAct> {
  const refusal = insideRun() ?? (textProblem(req.text) === undefined ? undefined : { refused: textProblem(req.text) ?? "" });
  if (refusal !== undefined) return refusal;
  const place = placeOf(req.project, ["order", "add", "--project", req.project, req.text]);
  if ("refused" in place) return place;
  const { project, config, checkout } = place;
  const now = new Date();
  const text = req.text.trim();
  // The key check, the limit and the line under one lock: two calls with one key make one order.
  const made = project.withLock((): Minted | Refusal => {
    const key = req.key;
    const replayed = key === undefined ? undefined : orderByKey(readLedger(project), key);
    if (replayed !== undefined) return { order: replayed, replayed: true };
    const limit = perDayProblem(project, config, now);
    if (limit !== undefined) return { refused: limit };
    const order = newOrderId(project, now);
    const branch = orderBranch(order);
    const worktree = orderWorktreePath(project.name, order);
    const base = config.base ?? currentBranch(checkout);
    return { order, branch, worktree, base };
  });
  if ("refused" in made) return made;
  if (made.replayed === true) return { order: made.order, state: stateOf(project, made.order), replayed: true };
  const { order, branch = orderBranch(order), worktree = orderWorktreePath(project.name, order), base = "HEAD" } = made;
  // Outside the lock: a worktree of a large repo takes longer than the lock may be held.
  let baseSha: string;
  try {
    mkdirSync(dirname(worktree), { recursive: true });
    baseSha = addOrderWorktree({ checkout, path: worktree, branch, base });
  } catch (cause) {
    return { refused: `cannot make the worktree of the order: ${errorMessage(cause)}` };
  }
  const line = { who: req.who, type: ORDER_CREATED, order, title: orderTitle(text), text, ritual: config.ritual, branch, base, base_sha: baseSha, worktree };
  appendLine(project, req.key === undefined ? line : { ...line, key: req.key });
  await startWork({ project, order, who: req.who, isWait: req.isWait === true }, hooks);
  return { order, state: stateOf(project, order) };
}

/** Why the operator cannot write to an order in `view` now, or undefined when they can. */
function continueProblem(view: OrderView): string | undefined {
  if (view.state === "running") return `the djinn is still working on order ${view.order}; wait until its run ends`;
  if (view.state === "held") {
    const held = view.runs.at(-1)?.run ?? "";
    return `order ${view.order} is held: answer the hold first (darius run show ${held} --project ${view.project})`;
  }
  if (view.state === "closed") return `order ${view.order} is closed`;
  return undefined;
}

/** `darius order continue`: the operator's next text, and the next run started in the same worktree. */
export async function continueOrder(req: { project: string; order: string; text: string; who: string; key?: string; isWait?: boolean }, hooks: OrderHooks = {}): Promise<OrderAct> {
  const refusal = insideRun() ?? (textProblem(req.text) === undefined ? undefined : { refused: textProblem(req.text) ?? "" });
  if (refusal !== undefined) return refusal;
  const place = placeOf(req.project, ["order", "continue", req.order, "--project", req.project, req.text]);
  if ("refused" in place) return place;
  const { project, config } = place;
  const now = new Date();
  const said = project.withLock((): { replayed?: true } | Refusal => {
    const ledger = readLedger(project);
    const key = req.key;
    const replayed = key === undefined ? undefined : orderByKey(ledger, key);
    if (replayed !== undefined) return replayed === req.order ? { replayed: true } : { refused: `key ${key ?? ""} belongs to order ${replayed}, not ${req.order}` };
    const view = orderView(project, ledger, req.order);
    if (view === undefined) return { refused: `no order ${req.order} in ${project.name}` };
    const problem = continueProblem(view) ?? perDayProblem(project, config, now);
    if (problem !== undefined) return { refused: problem };
    const line = { who: req.who, type: ORDER_SAID, order: req.order, text: req.text.trim() };
    appendLine(project, key === undefined ? line : { ...line, key });
    return {};
  });
  if ("refused" in said) return said;
  if (said.replayed === true) return { order: req.order, state: stateOf(project, req.order), replayed: true };
  await startWork({ project, order: req.order, who: req.who, isWait: req.isWait === true }, hooks);
  return { order: req.order, state: stateOf(project, req.order) };
}

/** What one `order work` process did: the entry of each run it asked run-due for. */
export interface WorkResult {
  entries: RitualEntry[];
  refused?: string;
}

/**
 * `darius order work`: runs order `order` when a text of it waits, then the
 * oldest queued order of the project, until one does not start or none waits,
 * at most MAX_WORK_RUNS runs.
 */
export async function workOrder(req: { project: string; order: string; who: string; timeoutMs?: number }, hooks: OrderHooks = {}): Promise<WorkResult> {
  const inRun = insideRun();
  if (inRun !== undefined) return { entries: [], refused: inRun.refused };
  const place = placeOf(req.project, ["order", "work", req.order, "--project", req.project]);
  if ("refused" in place) return { entries: [], refused: place.refused };
  const { project } = place;
  if (orderView(project, readLedger(project), req.order) === undefined) return { entries: [], refused: `no order ${req.order} in ${project.name}` };
  const entries: RitualEntry[] = [];
  let next: OrderView | undefined = queuedView(project, req.order) ?? nextQueued(project, readLedger(project));
  for (let count = 0; count < MAX_WORK_RUNS && next !== undefined; count += 1) {
    const entry = await workOne(place, next, req, hooks);
    if (entry === undefined) break;
    entries.push(entry);
    if (entry.action !== "started") break;
    next = nextQueued(project, readLedger(project));
  }
  return { entries };
}

/** The order when a text of it waits for a run, else undefined. */
function queuedView(project: Project, order: string): OrderView | undefined {
  const view = orderView(project, readLedger(project), order);
  return view?.state === "queued" ? view : undefined;
}

/** One run of `view` through run-due, with the order's ritual and worktree. */
async function workOne(place: Place, view: OrderView, req: { who: string; timeoutMs?: number }, hooks: OrderHooks): Promise<RitualEntry | undefined> {
  const { project } = place;
  const text = pendingTurns(project, readLedger(project), view.order).map((turn) => turn.text).join("\n\n");
  const { report, cfg } = await runDue({
    projects: [project.name],
    only: view.ritual,
    isDryRun: false,
    who: req.who,
    timeoutMs: req.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS,
    now: {},
    order: { id: view.order, cwd: view.worktree, text },
    onStarted: (run) => hooks.onStarted?.(run),
  });
  await hooks.onReport?.(report, cfg);
  const entry = report.projects[0]?.rituals[0];
  if (entry !== undefined) return entry;
  const error = report.errors[0]?.error;
  return error === undefined ? undefined : { slug: view.ritual, action: "skipped", reason: "error", detail: error };
}

/** `darius order done|cancel`: closes the order; with `remove`, removes its worktree first (the branch stays). */
export function closeOrder(req: { project: string; order: string; why: "done" | "cancelled"; who: string; remove?: boolean }): OrderAct {
  const inRun = insideRun();
  if (inRun !== undefined) return inRun;
  const verb = req.why === "done" ? "done" : "cancel";
  const place = placeOf(req.project, ["order", verb, req.order, "--project", req.project, ...(req.remove === true ? ["--remove"] : [])]);
  if ("refused" in place) return place;
  const { project, checkout } = place;
  const view = orderView(project, readLedger(project), req.order);
  if (view === undefined) return { refused: `no order ${req.order} in ${project.name}` };
  if (view.state === "closed") return { refused: `order ${req.order} is closed already` };
  if (view.state === "running") return { refused: `the djinn is still working on order ${req.order}; wait until its run ends` };
  if (req.remove === true && existsSync(view.worktree)) {
    try {
      removeOrderWorktree({ checkout, path: view.worktree });
    } catch (cause) {
      return { refused: `git did not remove the worktree ${view.worktree}: ${errorMessage(cause)}; commit or drop its changes there, or close the order without --remove` };
    }
  }
  return project.withLock((): OrderAct => {
    const ledger = readLedger(project);
    const now = orderView(project, ledger, req.order);
    if (now === undefined || now.state === "closed") return { refused: `order ${req.order} is closed already` };
    // A held run of the order would hold the queue for good: closing the order abandons it.
    const held = now.state === "held" ? now.runs.at(-1)?.run : undefined;
    if (held !== undefined && viewRun(ledger, held).phase === "held") {
      appendLine(project, { who: req.who, type: "run.completed", item: itemRef("ritual", now.ritual), run: held, outcome: "abandoned", findings_sha: null });
    }
    appendLine(project, { who: req.who, type: ORDER_CLOSED, order: req.order, why: req.why });
    return { order: req.order, state: "closed" };
  });
}

// --- the detached start ----------------------------------------------------------------

function isDir(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() === true;
}

/** The PATH of a transient unit: the one `darius setup --systemd` gives the timer units (src/core/unit-path.ts). */
function unitPathHere(): string {
  return unitPath({ home: homedir(), user: process.env.USER ?? userInfo().username, envPath: process.env.PATH ?? "", tmpDir: tmpdir(), runtimeDir: process.env.XDG_RUNTIME_DIR, isDir, isFile });
}

/** The store and config dirs, when this process has them set: the unit must use the same store. */
const PASSED_ENV: readonly string[] = ["DARIUS_STATE_DIR", "DARIUS_CONFIG_DIR"];

/**
 * Starts `darius order work <order>` detached: a transient user unit
 * (`systemd-run --user --collect --quiet --unit=darius-order-<order>-<n>`)
 * with the PATH the timer units have, so the run gets the timer's
 * environment and not the caller's shell. Without systemd-run, or when it
 * fails, a detached child with its output in `<store>/<project>/orders/<order>.log`.
 */
export function startOrderWork(start: WorkStart): void {
  const argv = ["order", "work", start.order, "--project", start.project.name, "--who", start.who];
  const systemdRun = findSystemdRun();
  if (systemdRun !== undefined) {
    const setenv = [`--setenv=PATH=${unitPathHere()}`, ...PASSED_ENV.flatMap((name) => (isSet(name) ? [`--setenv=${name}=${process.env[name] ?? ""}`] : []))];
    const unit = `--unit=darius-order-${start.order}-${String(start.turn)}`;
    const ran = spawnSync(systemdRun, ["--user", "--collect", "--quiet", unit, ...setenv, "--", dariusBin(), ...argv], { stdio: "ignore", timeout: 30_000 });
    if (ran.error === undefined && ran.status === 0) return;
  }
  const dir = join(start.project.root, "orders");
  mkdirSync(dir, { recursive: true });
  const fd = openSync(join(dir, `${start.order}.log`), "a", 0o600);
  try {
    const child = spawn(dariusBin(), argv, { detached: true, stdio: ["ignore", fd, fd] });
    child.on("error", () => {
      // The order stays queued; `order show` says so, and `order work` starts it by hand.
    });
    child.unref();
  } finally {
    closeSync(fd);
  }
}
