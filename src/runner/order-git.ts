/**
 * The git half of orders (0.155.0, src/core/orders.ts). darius runs every
 * call here outside the box, never inside a run:
 *
 *   - `addOrderWorktree`: `git -C <checkout> worktree add -b <branch> <path> <base>`
 *     when the order is created. The worktree lives under
 *     `$XDG_DATA_HOME/darius-orders/<project>/<order>`, outside the store (the
 *     snapshot must not pick it up) and outside the checkout.
 *   - `commitOrderRun`: after a run (after the box's plants check), `git add -A`
 *     and one commit by "darius djinn", with no hooks, only when
 *     `git status --porcelain` lists something.
 *   - `removeOrderWorktree`: `git worktree remove`, never `rm`, and never
 *     `--force`: a worktree with changes git refuses to remove stays.
 *
 * darius never pushes and never merges an order branch. The operator does.
 * The run itself cannot commit: the worktree's `.git` file and the main
 * repo's `.git` are read-only in the box.
 */

import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

/** How long one git call may take. A worktree add of a large repo checks out every file. */
const GIT_TIMEOUT_MS = 120_000;
/** The author and committer of an order commit. `.invalid` is reserved: no mail can reach it. */
const DJINN_NAME = "darius djinn";
const DJINN_EMAIL = "djinn@darius.invalid";

/** Where order worktrees live: `$XDG_DATA_HOME/darius-orders`, else `~/.local/share/darius-orders`. */
export function orderWorktreeRoot(): string {
  const xdg = process.env.XDG_DATA_HOME;
  const base = xdg !== undefined && xdg !== "" && isAbsolute(xdg) ? xdg : join(homedir(), ".local", "share");
  return join(base, "darius-orders");
}

/** The worktree path of order `order` of `project`. */
export function orderWorktreePath(project: string, order: string): string {
  return join(orderWorktreeRoot(), project, order);
}

/**
 * The environment of every git call: the runner's, without the `GIT_*`
 * variables a caller may have set (GIT_DIR or GIT_WORK_TREE would point the
 * call at another repo), with prompts off and git's own words in English.
 */
function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) if (!key.startsWith("GIT_") && value !== undefined) env[key] = value;
  env.GIT_TERMINAL_PROMPT = "0";
  env.LC_ALL = "C";
  return env;
}

/** Runs git in `dir` and returns its stdout, trimmed at the end. Throws with git's first stderr line on any failure. */
function git(dir: string, args: readonly string[]): string {
  const result = spawnSync("git", ["-C", dir, ...args], { env: gitEnv(), encoding: "utf8", timeout: GIT_TIMEOUT_MS, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  if (result.error !== undefined) throw new Error(`git ${args[0] ?? ""}: ${result.error.message}`);
  if (result.status !== 0) {
    const first = result.stderr.trim().split("\n")[0]?.trim() ?? "";
    throw new Error(`git ${args[0] ?? ""}: ${first === "" ? `exited ${String(result.status)}` : first}`);
  }
  return result.stdout.trimEnd();
}

/** The commit `rev` names in `dir`, as a full id. Throws when it names none. */
export function commitOf(dir: string, rev: string): string {
  return git(dir, ["rev-parse", "--verify", "--end-of-options", `${rev}^{commit}`]).trim();
}

/** The branch the checkout has out, or "HEAD" when it is detached. */
export function currentBranch(dir: string): string {
  const name = git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  return name === "" ? "HEAD" : name;
}

/**
 * Makes the order's branch and worktree from `base` (a branch name, or the
 * checkout's HEAD). Returns the commit id the branch starts at. The commit is
 * read first and handed to git, so the branch starts exactly where `base_sha` says.
 */
export function addOrderWorktree(at: { checkout: string; path: string; branch: string; base: string }): string {
  const sha = commitOf(at.checkout, at.base);
  git(at.checkout, ["worktree", "add", "-b", at.branch, "--", at.path, sha]);
  return sha;
}

/** What one order commit holds. */
export interface OrderCommit {
  sha: string;
  /** How many files the commit changed. */
  files: number;
}

/**
 * Commits what the run changed in worktree `cwd`, as "darius djinn", with no
 * hooks (`core.hooksPath=/dev/null`, `--no-verify`). Undefined when
 * `git status --porcelain` lists nothing: no empty commit.
 */
export function commitOrderRun(at: { cwd: string; order: string; run: string; title: string }): OrderCommit | undefined {
  if (git(at.cwd, ["status", "--porcelain"]).trim() === "") return undefined;
  git(at.cwd, ["add", "-A"]);
  const names = git(at.cwd, ["diff", "--cached", "--name-only"]).split("\n").filter((name) => name !== "");
  git(at.cwd, [
    "-c", "core.hooksPath=/dev/null",
    "-c", `user.name=${DJINN_NAME}`,
    "-c", `user.email=${DJINN_EMAIL}`,
    "-c", "commit.gpgsign=false",
    "commit", "--no-verify", "-q",
    "-m", `order ${at.order}: run ${at.run}`,
    "-m", at.title,
  ]);
  return { sha: commitOf(at.cwd, "HEAD"), files: names.length };
}

/** `git worktree remove` of the order's worktree, without `--force`. Throws with git's reason when it refuses. */
export function removeOrderWorktree(at: { checkout: string; path: string }): void {
  git(at.checkout, ["worktree", "remove", "--", at.path]);
}

/** `git diff --stat <base_sha> <branch>` in the checkout: what the order's commits changed. Undefined when git cannot say. */
export function orderDiffStat(at: { checkout: string; baseSha: string; branch: string }): string | undefined {
  try {
    return git(at.checkout, ["diff", "--stat", at.baseSha, at.branch, "--"]);
  } catch {
    return undefined;
  }
}
