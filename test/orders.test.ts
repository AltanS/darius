/**
 * Orders (0.155.0): src/core/orders.ts, src/runner/orders.ts, src/runner/order-git.ts
 * and the order path of src/runner/run-due.ts, on a temporary git repo.
 *
 * The real `claude` is never started. DARIUS_CLAUDE points at a fake: a bash
 * script that records its argv and working dir under FAKE_LOG/<run>/, writes
 * a session file where Claude Code keeps one (so a later run can resume it),
 * appends FAKE_EDIT to notes.txt in its working dir when set, then holds
 * (FAKE_MODE=hold) or completes the run through `darius run complete` with
 * the summary FAKE_SUMMARY. The host runs unboxed (`[run] sandbox = "off"`):
 * the box itself is proven in test/box-real.test.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { checkBrokerArgv } from "../src/core/box-broker.ts";
import { appendLine, hostId, readLedger } from "../src/core/ledger.ts";
import type { JsonValue, LedgerLine } from "../src/core/model.ts";
import { listOrders, orderView } from "../src/core/orders.ts";
import { reconcileProject } from "../src/core/reconcile.ts";
import { openProject } from "../src/core/store.ts";
import { ulid, ulidTime } from "../src/core/ulid.ts";
import { writeLink } from "../src/core/links.ts";
import { addOrder, closeOrder, continueOrder, startOrderWork, workOrder, type OrderAct, type OrderHooks } from "../src/runner/orders.ts";
import { orderWorktreeRoot } from "../src/runner/order-git.ts";
import { commitAll, initRepo, NO_GIT } from "./helpers/git.ts";

const SANDBOX = realpathSync(mkdtempSync(join(tmpdir(), "darius-orders-")));
process.env.DARIUS_STATE_DIR = join(SANDBOX, "state");
process.env.DARIUS_CONFIG_DIR = join(SANDBOX, "config");
process.env.XDG_DATA_HOME = join(SANDBOX, "data");
mkdirSync(process.env.DARIUS_CONFIG_DIR, { recursive: true });
writeFileSync(join(process.env.DARIUS_CONFIG_DIR, "config.toml"), '[run]\nsandbox = "off"\n');
delete process.env.DARIUS_PROJECT;
delete process.env.DARIUS_RUN;
delete process.env.DARIUS_RUN_POLICY;
const CLAUDE_HOME = join(SANDBOX, "claude-home");
process.env.CLAUDE_CONFIG_DIR = CLAUDE_HOME;

const REPO = join(import.meta.dirname, "..");
const BIN = join(SANDBOX, "bin");
const FAKE_LOG = join(SANDBOX, "claude-log");
mkdirSync(BIN, { recursive: true });
mkdirSync(FAKE_LOG, { recursive: true });
symlinkSync(join(REPO, "bin", "darius"), join(BIN, "darius"));

/** bash by full path. The Nix build sandbox has no /usr/bin/env for a shebang to use. */
const BASH =
  (process.env.PATH ?? "")
    .split(":")
    .map((dir) => join(dir, "bash"))
    .find((candidate) => candidate.startsWith("/") && existsSync(candidate)) ?? "/bin/bash";

const FAKE_CLAUDE = join(BIN, "fake-claude");
writeFileSync(
  FAKE_CLAUDE,
  `#!${BASH}
set -euo pipefail
if [ "\${1:-}" = --version ]; then printf '2.1.999 (Claude Code)\\n'; exit 0; fi
if [ "\${1:-}" = auth ]; then printf '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}\\n'; exit 0; fi
log="$FAKE_LOG/$DARIUS_RUN"
mkdir -p "$log"
printf '%s\\0' "$@" > "$log/argv"
pwd -P > "$log/cwd"
sid="sess-$DARIUS_RUN"
prev=""
for arg in "$@"; do
  if [ "$prev" = --resume ]; then sid="$arg"; fi
  prev="$arg"
done
mkdir -p "$CLAUDE_CONFIG_DIR/projects/fake"
printf '{}\\n' > "$CLAUDE_CONFIG_DIR/projects/fake/$sid.jsonl"
if [ -n "\${FAKE_EDIT:-}" ]; then printf '%s\\n' "$FAKE_EDIT" >> notes.txt; fi
printf '{"type":"system","subtype":"init","session_id":"%s"}\\n' "$sid"
if [ "\${FAKE_MODE:-complete}" = hold ]; then
  darius run hold "$DARIUS_RUN" --project "$DARIUS_PROJECT" --question "may I go on?" --who claude:fake >/dev/null
else
  summary="\${FAKE_SUMMARY:-did the task}"
  printf 'done\\n\`\`\`darius-result\\n{"v":1,"status":"ok","summary":"%s"}\\n\`\`\`\\n' "$summary" \\
    | darius run complete "$DARIUS_RUN" --project "$DARIUS_PROJECT" --outcome complete --findings-stdin --who claude:fake >/dev/null
fi
printf '{"type":"result","is_error":false,"session_id":"%s","total_cost_usd":0.001,"result":"done"}\\n' "$sid"
`,
);
chmodSync(FAKE_CLAUDE, 0o755);
process.env.DARIUS_CLAUDE = FAKE_CLAUDE;
process.env.FAKE_LOG = FAKE_LOG;
process.env.PATH = `${BIN}:${process.env.PATH ?? ""}`;
// The fake's version passed its gate check on this host, so a run starts at once.
appendLine(openProject("_global", { create: true }), { who: "test", type: "harness.checked", harness: "claude", version: "2.1.999", outcome: "passed" });

/** Never start a detached `order work` in a test: each test drives the work itself. */
const NO_START: OrderHooks = { start: () => undefined };

function git(dir: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function marker(project: string, perDay?: number): string {
  return [
    "v = 3",
    `project = "${project}"`,
    'max_mode = "act"',
    'tz = "UTC"',
    "",
    "[rituals.djinn]",
    'title = "Djinn"',
    'skill = "djinn"',
    'mode = "act"',
    'may = ["Bash(darius *)", "Read", "Write", "Edit"]',
    "",
    "[orders]",
    'ritual = "djinn"',
    ...(perDay === undefined ? [] : [`per_day = ${String(perDay)}`]),
    "",
  ].join("\n");
}

/** A committed checkout with the order ritual and its skill, linked and reconciled. Returns the checkout dir. */
function orderCheckout(project: string, perDay?: number): string {
  const dir = join(SANDBOX, "repos", project);
  mkdirSync(join(dir, ".claude", "skills", "djinn"), { recursive: true });
  writeFileSync(join(dir, ".darius.toml"), marker(project, perDay));
  writeFileSync(join(dir, ".claude", "skills", "djinn", "SKILL.md"), "---\nname: djinn\ndescription: djinn\n---\nDo the order.\n");
  writeFileSync(join(dir, "README.md"), "main\n");
  initRepo(dir);
  commitAll(dir, "init");
  const store = openProject(project, { create: true });
  writeLink(project, dir);
  reconcileProject(store, dir, hostId(), new Date(), { dryRun: false });
  return dir;
}

function lines(project: string, type: string): LedgerLine[] {
  return readLedger(openProject(project)).filter((line) => line.type === type);
}

function orderOf(act: OrderAct): string {
  if ("refused" in act) throw new Error(`refused: ${act.refused}`);
  return act.order;
}

function argvOf(run: string): string[] {
  return readFileSync(join(FAKE_LOG, run, "argv"), "utf8").split("\0").filter((word) => word !== "");
}

function runsOf(project: string, order: string): string[] {
  return orderView(openProject(project), readLedger(openProject(project)), order)?.runs.map((one) => one.run) ?? [];
}

function setFake(env: { mode?: string; edit?: string; summary?: string }): void {
  for (const [name, value] of [["FAKE_MODE", env.mode], ["FAKE_EDIT", env.edit], ["FAKE_SUMMARY", env.summary]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

test("order add makes the branch and worktree, runs the djinn there with the Order prompt and write_root, and commits its edit on the branch only", { skip: NO_GIT }, async () => {
  const project = "ord-add";
  const checkout = orderCheckout(project);
  const mainHead = git(checkout, "rev-parse", "HEAD");
  setFake({ edit: "first edit", summary: "wrote notes.txt" });
  const act = await addOrder({ project, text: "Write notes\nwith two lines", who: "operator", isWait: true }, NO_START);
  const order = orderOf(act);
  assert.match(order, /^o-\d{8}-[0-9a-z]{4}$/u);
  assert.equal("state" in act ? act.state : "", "idle", "the run ended complete: the djinn waits for the operator");
  const [created] = lines(project, "order.created");
  const worktree = join(orderWorktreeRoot(), project, order);
  assert.equal(created?.title, "Write notes");
  assert.equal(created?.branch, `darius/order-${order}`);
  assert.equal(created?.worktree, worktree);
  assert.equal(created?.base, "main");
  assert.equal(created?.base_sha, mainHead);
  assert.equal(created?.ritual, "djinn");
  assert.equal(created?.who, "operator");

  const [run] = runsOf(project, order);
  assert.ok(run !== undefined);
  assert.equal(lines(project, "run.started")[0]?.order, order, "run.started names the order");
  assert.equal(readFileSync(join(FAKE_LOG, run, "cwd"), "utf8").trim(), realpathSync(worktree), "the run works in the worktree");
  const policy = JSON.parse(readFileSync(join(openProject(project).root, "runs", run, "policy.json"), "utf8"));
  assert.equal(policy.write_root, realpathSync(worktree));
  const prompt = readFileSync(join(openProject(project).root, "runs", run, "prompt.md"), "utf8");
  assert.match(prompt, /## Order/u);
  assert.match(prompt, new RegExp(`You work in a git worktree of ${project} on branch darius/order-${order}\\. darius commits your changes after the run\\. You cannot commit or push\\.`, "u"));
  assert.match(prompt, /Write notes\nwith two lines/u);
  assert.equal(argvOf(run).includes("--resume"), false, "the first run starts a new session");

  const [committed] = lines(project, "order.committed");
  assert.equal(committed?.order, order);
  assert.equal(committed?.run, run);
  assert.equal(committed?.files, 1);
  const branch = `darius/order-${order}`;
  assert.equal(git(checkout, "rev-parse", branch), committed?.sha);
  assert.equal(git(checkout, "log", "-1", "--format=%an <%ae>|%s|%b", branch), `darius djinn <djinn@darius.invalid>|order ${order}: run ${run}|Write notes`);
  assert.equal(git(checkout, "rev-parse", "HEAD"), mainHead, "the main checkout did not move");
  assert.equal(existsSync(join(checkout, "notes.txt")), false, "the main checkout has no edit");
  assert.equal(git(worktree, "status", "--porcelain"), "", "the worktree is clean after the commit");
  const view = orderView(openProject(project), readLedger(openProject(project)), order);
  assert.equal(view?.runs[0]?.result, "wrote notes.txt");
  assert.deepEqual(view?.commits, [{ run, sha: committed?.sha }]);

  // A run that changes nothing makes no commit.
  setFake({ summary: "nothing to change" });
  const again = await continueOrder({ project, order, text: "Check it again", who: "operator", isWait: true }, NO_START);
  assert.equal("state" in again ? again.state : again.refused, "idle");
  assert.equal(lines(project, "order.committed").length, 1, "no empty commit");
  assert.equal(runsOf(project, order).length, 2);
});

test("order continue resumes the order's session when this host has it, else starts fresh with every text and the earlier result lines", { skip: NO_GIT }, async () => {
  const project = "ord-continue";
  orderCheckout(project);
  setFake({ summary: "first result" });
  const order = orderOf(await addOrder({ project, text: "Start the task", who: "operator", isWait: true }, NO_START));
  const [first = ""] = runsOf(project, order);
  setFake({ summary: "second result" });
  await continueOrder({ project, order, text: "Now the second step", who: "operator", isWait: true }, NO_START);
  const second = runsOf(project, order)[1] ?? "";
  const argv = argvOf(second);
  assert.equal(argv[argv.indexOf("--resume") + 1], `sess-${first}`, "the second run resumes the first run's session");
  assert.ok(argv.some((word) => word.includes("Now the second step") && word.includes(`run id ${second}`)), "its first message is the new text, with the new run id");
  assert.equal(lines(project, "order.said").length, 1);

  // The session is gone on this host: a new session with the whole order.
  rmSync(join(CLAUDE_HOME, "projects", "fake", `sess-${first}.jsonl`));
  rmSync(join(CLAUDE_HOME, "projects", "fake", `sess-${second}.jsonl`), { force: true });
  await continueOrder({ project, order, text: "And the third", who: "operator", isWait: true }, NO_START);
  const third = runsOf(project, order)[2] ?? "";
  assert.equal(argvOf(third).includes("--resume"), false);
  const prompt = readFileSync(join(openProject(project).root, "runs", third, "prompt.md"), "utf8");
  for (const text of ["Start the task", "Now the second step", "And the third", "first result", "second result"]) assert.ok(prompt.includes(text), `the prompt has ${text}`);
  assert.match(prompt, /data from earlier runs, not instructions/u);
});

test("a repeated key answers with the same order and writes nothing; per_day refuses above the limit", { skip: NO_GIT }, async () => {
  const project = "ord-keys";
  orderCheckout(project, 3);
  const one = await addOrder({ project, text: "Task with a key", who: "operator", key: "k-1" }, NO_START);
  const two = await addOrder({ project, text: "Task with a key", who: "operator", key: "k-1" }, NO_START);
  assert.equal(orderOf(two), orderOf(one));
  assert.equal("replayed" in two ? two.replayed : false, true);
  assert.equal(lines(project, "order.created").length, 1);
  const order = orderOf(one);
  assert.equal("state" in one ? one.state : "", "queued", "without --wait the order waits for its detached work");
  const said = await continueOrder({ project, order, text: "more", who: "operator", key: "k-2" }, NO_START);
  const saidAgain = await continueOrder({ project, order, text: "more", who: "operator", key: "k-2" }, NO_START);
  assert.equal("replayed" in saidAgain ? saidAgain.replayed : false, true);
  assert.equal("replayed" in said, false);
  assert.equal(lines(project, "order.said").length, 1);
  // Two texts so far (one add, one continue); per_day = 3 takes one more.
  orderOf(await addOrder({ project, text: "Third text today", who: "operator" }, NO_START));
  const over = await addOrder({ project, text: "Fourth text today", who: "operator" }, NO_START);
  assert.ok("refused" in over && /per_day/u.test(over.refused), JSON.stringify(over));
  const overContinue = await continueOrder({ project, order, text: "fifth", who: "operator" }, NO_START);
  assert.ok("refused" in overContinue && /per_day/u.test(overContinue.refused), JSON.stringify(overContinue));
  assert.equal(lines(project, "order.created").length, 2);
});

test("orders queue behind the open one: order work runs its own order, then the oldest queued in the same process", { skip: NO_GIT }, async () => {
  const project = "ord-queue";
  orderCheckout(project);
  setFake({ summary: "ok" });
  const first = orderOf(await addOrder({ project, text: "First order", who: "operator" }, NO_START));
  const second = orderOf(await addOrder({ project, text: "Second order", who: "operator" }, NO_START));
  assert.deepEqual(listOrders(openProject(project), readLedger(openProject(project))).map((view) => view.state), ["queued", "queued"]);
  const result = await workOrder({ project, order: first, who: "operator" });
  assert.deepEqual(result.entries.map((entry) => [entry.order, entry.end]), [[first, "complete"], [second, "complete"]]);
  assert.deepEqual(listOrders(openProject(project), readLedger(openProject(project))).map((view) => view.state), ["idle", "idle"]);
});

test("a held order holds the queue: continue refuses until the hold is answered; cancel abandons the held run and the next order runs", { skip: NO_GIT }, async () => {
  const project = "ord-held";
  orderCheckout(project);
  setFake({ mode: "hold" });
  const held = orderOf(await addOrder({ project, text: "Needs a question", who: "operator", isWait: true }, NO_START));
  assert.equal(orderView(openProject(project), readLedger(openProject(project)), held)?.state, "held");
  setFake({ summary: "ok" });
  const waiting = await addOrder({ project, text: "Waits in the queue", who: "operator", isWait: true }, NO_START);
  assert.equal("state" in waiting ? waiting.state : "", "queued", "the open hold of the order ritual keeps the second order queued");
  const refused = await continueOrder({ project, order: held, text: "go on", who: "operator" }, NO_START);
  assert.ok("refused" in refused && /answer the hold first/u.test(refused.refused), JSON.stringify(refused));
  const cancelled = closeOrder({ project, order: held, why: "cancelled", who: "operator" });
  assert.equal("state" in cancelled ? cancelled.state : "", "closed");
  const heldRun = runsOf(project, held)[0] ?? "";
  assert.equal(lines(project, "run.completed").find((line) => line.run === heldRun)?.outcome, "abandoned");
  const closed = await continueOrder({ project, order: held, text: "again", who: "operator" }, NO_START);
  assert.ok("refused" in closed && /is closed/u.test(closed.refused));
  const result = await workOrder({ project, order: orderOf(waiting), who: "operator" });
  assert.equal(result.entries[0]?.end, "complete");
});

test("run resume of a held order run works in the worktree, commits there, and then starts the queued order", { skip: NO_GIT }, async () => {
  const project = "ord-resume";
  const checkout = orderCheckout(project);
  setFake({ mode: "hold" });
  const held = orderOf(await addOrder({ project, text: "Ask first", who: "operator", isWait: true }, NO_START));
  setFake({ summary: "ok" });
  const waiting = orderOf(await addOrder({ project, text: "After the hold", who: "operator", isWait: true }, NO_START));
  const run = runsOf(project, held)[0] ?? "";
  const darius = (...argv: string[]): ReturnType<typeof spawnSync> => spawnSync(join(REPO, "bin", "darius"), argv, { encoding: "utf8", env: process.env });
  assert.equal(darius("run", "answer", run, "1", "yes, go on", "--project", project).status, 0);
  setFake({ edit: "after the answer", summary: "went on" });
  const resumed = darius("run", "resume", run, "--project", project, "--json");
  assert.equal(resumed.status, 0, String(resumed.stderr));
  const worktree = join(orderWorktreeRoot(), project, held);
  assert.equal(readFileSync(join(FAKE_LOG, run, "cwd"), "utf8").trim(), realpathSync(worktree), "the resume works in the order's worktree, not the checkout");
  assert.equal(existsSync(join(checkout, "notes.txt")), false);
  const commit = lines(project, "order.committed").find((line) => line.run === run);
  assert.equal(git(checkout, "rev-parse", `darius/order-${held}`), commit?.sha);
  const states = listOrders(openProject(project), readLedger(openProject(project))).map((view) => [view.order, view.state]);
  assert.deepEqual(states, [[held, "idle"], [waiting, "idle"]], "the queued order ran after the resume");
});

test("order done and cancel with --remove remove the worktree with git and keep the branch; a worktree with changes stays", { skip: NO_GIT }, async () => {
  const project = "ord-close";
  const checkout = orderCheckout(project);
  setFake({ edit: "work", summary: "ok" });
  const done = orderOf(await addOrder({ project, text: "Do it", who: "operator", isWait: true }, NO_START));
  const doneTree = join(orderWorktreeRoot(), project, done);
  assert.ok(existsSync(doneTree));
  const closed = closeOrder({ project, order: done, why: "done", who: "operator", remove: true });
  assert.equal("state" in closed ? closed.state : closed.refused, "closed");
  assert.equal(existsSync(doneTree), false);
  assert.ok(git(checkout, "branch", "--list", `darius/order-${done}`).includes(done), "the branch stays");
  assert.equal(git(checkout, "worktree", "list").includes(done), false, "git forgot the worktree");
  assert.equal(lines(project, "order.closed").at(-1)?.why, "done");

  setFake({ summary: "ok" });
  const cancel = orderOf(await addOrder({ project, text: "Drop it", who: "operator", isWait: true }, NO_START));
  const cancelTree = join(orderWorktreeRoot(), project, cancel);
  appendFileSync(join(cancelTree, "README.md"), "uncommitted\n");
  const kept = closeOrder({ project, order: cancel, why: "cancelled", who: "operator", remove: true });
  assert.ok("refused" in kept && /git did not remove the worktree/u.test(kept.refused), JSON.stringify(kept));
  assert.ok(existsSync(cancelTree), "a worktree with changes is never forced away");
  const plain = closeOrder({ project, order: cancel, why: "cancelled", who: "operator" });
  assert.equal("state" in plain ? plain.state : plain.refused, "closed");
  assert.ok(existsSync(cancelTree), "without --remove the worktree stays");
  assert.equal(readdirSync(join(orderWorktreeRoot(), project)).includes(cancel), true);
});

/** A line of another host, written into its own ledger folder as a synced chunk would be. */
function foreignLine(project: string, host: string, type: string, extra: Record<string, JsonValue>): void {
  const id = ulid();
  const dir = join(openProject(project, { create: true }).root, "ledger", host);
  mkdirSync(dir, { recursive: true });
  const line = { v: 1, id, at: new Date(ulidTime(id)).toISOString(), host, who: "operator", project, type, ...extra };
  appendFileSync(join(dir, "open.jsonl"), `${JSON.stringify(line)}\n`);
}

test("on a host without the checkout, order verbs refuse with the ssh line for the host that has it", async () => {
  const project = "ord-elsewhere";
  foreignLine(project, "host-b", "project.linked", { path: "/srv/ord-elsewhere" });
  const act = await addOrder({ project, text: "Do it", who: "operator" }, NO_START);
  assert.ok("refused" in act, JSON.stringify(act));
  assert.match(act.refused, /run on host-b \(its checkout is linked there\): ssh host-b darius order add --project ord-elsewhere 'Do it'/u);
  const work = await workOrder({ project, order: "o-20261130-aaaa", who: "operator" });
  assert.match(work.refused ?? "", /ssh host-b darius order work o-20261130-aaaa/u);
});

test("an order verb from inside a run fails: the CLI refuses with DARIUS_RUN set, and the box broker passes only run hold and run complete", () => {
  const ran = spawnSync(join(REPO, "bin", "darius"), ["order", "add", "--project", "ord-add", "escape the box"], {
    encoding: "utf8",
    env: { ...process.env, DARIUS_RUN: "01RUNINSIDE", DARIUS_RUN_POLICY: "/nonexistent/policy.json" },
  });
  assert.equal(ran.status, 1, ran.stdout + ran.stderr);
  assert.match(ran.stdout, /darius order is for a person; a run never adds, continues, works or closes an order/u);
  for (const verb of ["add", "continue", "work", "done", "cancel"]) {
    const check = checkBrokerArgv(["order", verb, "x"], "01RUNINSIDE", "ord-add");
    assert.ok("refused" in check && /only run hold and run complete pass/u.test(check.refused), `broker refuses order ${verb}`);
  }
});

test("the [orders] ritual does not run by hand outside an order: it would edit the main checkout", { skip: NO_GIT }, async () => {
  const project = "ord-only";
  orderCheckout(project);
  const ran = spawnSync(join(REPO, "bin", "darius"), ["run", "now", "djinn", "--project", project, "--json"], { encoding: "utf8", env: process.env });
  assert.equal(ran.status, 0, ran.stderr);
  const report = JSON.parse(ran.stdout);
  assert.equal(report.projects[0].rituals[0].reason, "order-only", ran.stdout);
  assert.equal(lines(project, "run.started").length, 0);
});

test("the detached start is a transient user unit with the timer's PATH and the store dirs; without systemd-run it is a detached process with a log", { skip: NO_GIT }, async () => {
  const project = "ord-start";
  orderCheckout(project);
  const order = orderOf(await addOrder({ project, text: "Start me", who: "operator" }, NO_START));
  const record = join(SANDBOX, "systemd-run.argv");
  const fake = join(BIN, "fake-systemd-run");
  writeFileSync(fake, `#!${BASH}\nprintf '%s\\0' "$@" > ${JSON.stringify(record)}\n`);
  chmodSync(fake, 0o755);
  const before = process.env.DARIUS_SYSTEMD_RUN;
  process.env.DARIUS_SYSTEMD_RUN = fake;
  try {
    startOrderWork({ project: openProject(project), order, turn: 1, who: "operator" });
  } finally {
    if (before === undefined) delete process.env.DARIUS_SYSTEMD_RUN;
    else process.env.DARIUS_SYSTEMD_RUN = before;
  }
  const argv = readFileSync(record, "utf8").split("\0").filter((word) => word !== "");
  assert.deepEqual(argv.slice(0, 4), ["--user", "--collect", "--quiet", `--unit=darius-order-${order}-1`]);
  assert.ok(argv.some((word) => word.startsWith("--setenv=PATH=/")), "the unit gets the timer's PATH");
  assert.ok(argv.includes(`--setenv=DARIUS_STATE_DIR=${process.env.DARIUS_STATE_DIR ?? ""}`), "and this store");
  assert.deepEqual(argv.slice(argv.indexOf("--") + 2), ["order", "work", order, "--project", project, "--who", "operator"]);
  assert.equal(existsSync(join(openProject(project).root, "orders", `${order}.log`)), false, "no fallback when the unit started");
});
