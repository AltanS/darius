/**
 * Multi-repo git worktree manager executed strictly OUTSIDE the sandbox.
 * Creates isolated worktrees on `darius/...` or handoff branches, commits edits
 * as `darius djinn` with hooks disabled, and never pushes or merges.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { validateBranchHandoff } from "../contracts/sandbox.ts";

export interface WorktreeLease {
  readonly repoPath: string;
  readonly repoSlug: string;
  readonly worktreePath: string;
  readonly branchRef: string;
  readonly baseCommitSha: string;
}

export interface PrepareWorktreeOptions {
  readonly repoPath: string;
  readonly repoSlug: string;
  readonly worktreeRoot: string;
  readonly branchRef: string;
  readonly baseRef?: string;
  readonly source: "operator_manual" | "djinn";
}

function runGit(cwd: string, args: readonly string[]): string {
  const res = spawnSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  if (res.error !== undefined) throw res.error;
  if (res.status !== 0) {
    throw new Error(`git ${args[0] ?? ""} failed (${String(res.status)}): ${(res.stderr || res.stdout).trim()}`);
  }
  return res.stdout.trim();
}

function branchExists(repoPath: string, branchRef: string): boolean {
  const res = spawnSync("git", ["show-ref", "--verify", "--quiet", `refs/heads/${branchRef}`], {
    cwd: repoPath,
    stdio: "ignore",
  });
  return res.status === 0;
}

/** Create an isolated git worktree for a Djinn run or plain git branch handoff. */
export function prepareRepoWorktree(opts: PrepareWorktreeOptions): WorktreeLease {
  const baseRef = opts.baseRef ?? "HEAD";
  const baseCommitSha = runGit(opts.repoPath, ["rev-parse", baseRef]);
  const check = validateBranchHandoff({
    repoSlug: opts.repoSlug,
    branchRef: opts.branchRef,
    baseCommitSha,
    source: opts.source,
  });
  if (!check.ok) throw new Error(check.error);

  const worktreePath = join(opts.worktreeRoot, opts.repoSlug);
  mkdirSync(dirname(worktreePath), { recursive: true });
  if (existsSync(worktreePath)) {
    throw new Error(`worktree path already exists: ${worktreePath}`);
  }

  if (branchExists(opts.repoPath, opts.branchRef)) {
    runGit(opts.repoPath, ["worktree", "add", worktreePath, opts.branchRef]);
  } else {
    runGit(opts.repoPath, ["worktree", "add", "-b", opts.branchRef, worktreePath, baseCommitSha]);
  }

  return {
    repoPath: opts.repoPath,
    repoSlug: opts.repoSlug,
    worktreePath,
    branchRef: opts.branchRef,
    baseCommitSha,
  };
}

export interface CommitWorktreeOptions {
  readonly lease: WorktreeLease;
  readonly message: string;
}

export interface CommitWorktreeResult {
  readonly committed: boolean;
  readonly commitSha: string;
  readonly changedFiles: readonly string[];
}

/** Commit all working-tree changes outside the sandbox as `darius djinn`, never pushing or merging. */
export function commitWorktreeChanges(opts: CommitWorktreeOptions): CommitWorktreeResult {
  const status = runGit(opts.lease.worktreePath, ["status", "--porcelain"]);
  if (status.length === 0) {
    const head = runGit(opts.lease.worktreePath, ["rev-parse", "HEAD"]);
    return { committed: false, commitSha: head, changedFiles: [] };
  }

  runGit(opts.lease.worktreePath, ["add", "-A"]);
  const namesRaw = runGit(opts.lease.worktreePath, ["diff", "--cached", "--name-only"]);
  const changedFiles = namesRaw.length === 0 ? [] : namesRaw.split("\n").filter((f) => f.length > 0);

  runGit(opts.lease.worktreePath, [
    "-c",
    "user.name=darius djinn",
    "-c",
    "user.email=djinn@darius.local",
    "commit",
    "--no-verify",
    "-m",
    opts.message,
  ]);

  const commitSha = runGit(opts.lease.worktreePath, ["rev-parse", "HEAD"]);
  return { committed: true, commitSha, changedFiles };
}

/** Remove the temporary git worktree cleanly (branch remains intact in the repository). */
export function removeRepoWorktree(lease: WorktreeLease): void {
  if (!existsSync(lease.worktreePath)) return;
  const res = spawnSync("git", ["worktree", "remove", "--force", lease.worktreePath], {
    cwd: lease.repoPath,
    encoding: "utf8",
  });
  if (res.status !== 0 && existsSync(lease.worktreePath)) {
    rmSync(lease.worktreePath, { recursive: true, force: true });
    spawnSync("git", ["worktree", "prune"], { cwd: lease.repoPath, stdio: "ignore" });
  }
}
