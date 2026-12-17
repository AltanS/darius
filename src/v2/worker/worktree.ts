/**
 * Multi-repo git worktree manager executed strictly OUTSIDE the sandbox.
 * Creates isolated worktrees on `darius/...` or handoff branches, enforces
 * commit path safety guards, tracks true `runStartSha`, commits edits as
 * `darius djinn` with hooks disabled, and never pushes or merges.
 */

import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { validateBranchHandoff } from "../contracts/sandbox.ts";

export type WorktreeTrustLabel = "trusted" | "untrusted_internal" | "untrusted_external";

export const TAINTED_BRANCH_PREFIX = "darius/tainted/";

export const FORBIDDEN_COMMIT_SEGMENTS: ReadonlySet<string> = new Set([
  ".git",
  ".claude",
  ".darius.toml",
  ".mcp.json",
  ".envrc",
]);

export interface WorktreeLease {
  readonly repoPath: string;
  readonly repoSlug: string;
  readonly worktreePath: string;
  readonly branchRef: string;
  readonly baseCommitSha: string;
  readonly runStartSha: string;
  readonly trustLabel?: WorktreeTrustLabel;
}

export interface PrepareWorktreeOptions {
  readonly repoPath: string;
  readonly repoSlug: string;
  readonly worktreeRoot: string;
  readonly branchRef: string;
  readonly baseRef?: string;
  readonly source: "operator_manual" | "djinn";
  readonly trustLabel?: WorktreeTrustLabel;
  readonly sourceEventIds?: readonly string[];
}

export interface CommitWorktreeOptions {
  readonly lease: WorktreeLease;
  readonly message: string;
  readonly trustLabel?: WorktreeTrustLabel;
  readonly sourceEventIds?: readonly string[];
}

export interface CommitWorktreeResult {
  readonly committed: boolean;
  readonly commitSha: string;
  readonly changedFiles: readonly string[];
}

export type CommitPathValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly blockedPaths: readonly string[]; readonly reason: string };

/** Convert any branch ref into a `darius/tainted/...` branch ref for untrusted external runs. */
export function taintedBranchRefFor(branchRef: string): string {
  const trimmed = branchRef.trim();
  if (trimmed.length === 0) {
    throw new Error("branchRef must be non-empty");
  }
  if (trimmed.startsWith(TAINTED_BRANCH_PREFIX)) return trimmed;
  const withoutDarius = trimmed.startsWith("darius/") ? trimmed.slice("darius/".length) : trimmed;
  const cleaned = withoutDarius.replace(/^\/+/u, "");
  if (cleaned.length === 0) {
    throw new Error("branchRef must be non-empty");
  }
  return `${TAINTED_BRANCH_PREFIX}${cleaned}`;
}

const SAFE_GIT_ARGS: readonly string[] = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.sshCommand=false",
  "-c",
  "protocol.ext.allow=never",
  "-c",
  "core.hooksPath=/dev/null",
];

const MAX_WORKTREE_DOT_GIT_BYTES = 8192;

function runGitRaw(cwd: string, args: readonly string[]): string {
  const res = spawnSync("git", [...SAFE_GIT_ARGS, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  if (res.error !== undefined) throw res.error;
  if (res.status !== 0) {
    throw new Error(`git ${args[0] ?? ""} failed (${String(res.status)}): ${(res.stderr || res.stdout).trim()}`);
  }
  return res.stdout;
}

function runGit(cwd: string, args: readonly string[]): string {
  return runGitRaw(cwd, args).trim();
}

function branchExists(repoPath: string, branchRef: string): boolean {
  const res = spawnSync("git", [...SAFE_GIT_ARGS, "show-ref", "--verify", "--quiet", `refs/heads/${branchRef}`], {
    cwd: repoPath,
    stdio: "ignore",
  });
  return res.status === 0;
}

/**
 * Verify that `<worktreePath>/.git` is an un-tampered linked worktree pointer file
 * (not a symlink or crafted directory) whose `gitdir:` target resolves strictly
 * inside `<repoPath>/.git/worktrees/`. Fails closed before host `git` runs.
 */
export function verifyWorktreeDotGit(worktreePath: string, repoPath: string): void {
  const dotGitPath = join(worktreePath, ".git");
  const st = lstatSync(dotGitPath, { throwIfNoEntry: false });
  if (st === undefined) {
    throw new Error(`worktree .git pointer missing: ${dotGitPath}`);
  }
  if (st.isSymbolicLink()) {
    throw new Error(`worktree .git must not be a symlink: ${dotGitPath}`);
  }
  if (!st.isFile()) {
    throw new Error(`worktree .git must be a regular worktree pointer file: ${dotGitPath}`);
  }
  if (st.size > MAX_WORKTREE_DOT_GIT_BYTES) {
    throw new Error(`worktree .git pointer exceeds maximum size: ${dotGitPath}`);
  }

  const raw = readFileSync(dotGitPath, "utf8");
  const lines = raw.trim().split(/\r?\n/u);
  if (lines.length !== 1) {
    throw new Error(`worktree .git pointer has invalid format: ${dotGitPath}`);
  }
  const match = /^gitdir:\s+(.+)$/u.exec(lines[0] ?? "");
  if (match === null) {
    throw new Error(`worktree .git pointer missing gitdir directive: ${dotGitPath}`);
  }
  const rawGitDir = (match[1] ?? "").trim();
  if (rawGitDir.length === 0) {
    throw new Error(`worktree .git pointer has empty gitdir target: ${dotGitPath}`);
  }

  const expectedWorktreesDir = join(resolve(repoPath), ".git", "worktrees");
  if (!existsSync(expectedWorktreesDir)) {
    throw new Error(`repository .git/worktrees directory not found: ${expectedWorktreesDir}`);
  }
  const realWorktreesDir = realpathSync(expectedWorktreesDir);
  const candidateGitDir = resolve(resolve(worktreePath), rawGitDir);

  let realCandidateGitDir: string;
  try {
    realCandidateGitDir = realpathSync(candidateGitDir);
  } catch {
    throw new Error(`worktree .git gitdir target does not exist: ${rawGitDir}`);
  }

  const candidateStat = lstatSync(realCandidateGitDir, { throwIfNoEntry: false });
  if (candidateStat === undefined || !candidateStat.isDirectory()) {
    throw new Error(`worktree .git gitdir target is not a directory: ${rawGitDir}`);
  }

  if (!realCandidateGitDir.startsWith(`${realWorktreesDir}/`)) {
    throw new Error(`worktree .git gitdir escapes repository worktrees directory: ${rawGitDir}`);
  }
}

function parsePorcelainStatusPaths(raw: string): readonly string[] {
  const parts = raw.split("\0");
  const seen = new Set<string>();
  const paths: string[] = [];

  for (let i = 0; i < parts.length; i += 1) {
    const entry = parts[i];
    if (entry === undefined || entry.length < 4) continue;
    const x = entry[0] ?? " ";
    const y = entry[1] ?? " ";
    const firstPath = entry.slice(3);
    if (firstPath.length > 0 && !seen.has(firstPath)) {
      seen.add(firstPath);
      paths.push(firstPath);
    }
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      const secondPath = parts[i + 1];
      if (secondPath !== undefined && secondPath.length > 0 && !seen.has(secondPath)) {
        seen.add(secondPath);
        paths.push(secondPath);
      }
      i += 1;
    }
  }

  return paths;
}

function symlinkEscapesWorktree(linkPath: string, realRoot: string): string | null {
  try {
    const resolvedReal = realpathSync(linkPath);
    if (resolvedReal !== realRoot && !resolvedReal.startsWith(`${realRoot}/`)) {
      return "symlink points outside worktree";
    }
    return null;
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") {
      const linkTarget = readlinkSync(linkPath);
      const parentDir = dirname(linkPath);
      const realParent = existsSync(parentDir) ? realpathSync(parentDir) : resolve(parentDir);
      const resolvedDangling = resolve(realParent, linkTarget);
      if (resolvedDangling !== realRoot && !resolvedDangling.startsWith(`${realRoot}/`)) {
        return "dangling symlink points outside worktree";
      }
      return null;
    }
    return "unresolvable symlink inside worktree";
  }
}

/**
 * Validate changed worktree paths before `git add`.
 * Rejects forbidden control segments (`.git`, `.claude`, `.darius.toml`, `.mcp.json`, `.envrc`),
 * path traversal, and symlinks pointing outside the worktree.
 */
export function validateCommitPaths(
  changedFiles: readonly string[],
  worktreePath: string,
): CommitPathValidationResult {
  const root = resolve(worktreePath);
  const realRoot = existsSync(root) ? realpathSync(root) : root;
  const blockedPaths: string[] = [];
  const reasons: string[] = [];

  for (const file of changedFiles) {
    const normalized = file.replace(/\\/gu, "/");
    const segments = normalized.split("/").filter((seg) => seg.length > 0);

    if (normalized.startsWith("/") || segments.includes("..")) {
      blockedPaths.push(file);
      reasons.push(`${file} escapes worktree root`);
      continue;
    }

    const forbidden = segments.find((seg) => FORBIDDEN_COMMIT_SEGMENTS.has(seg));
    if (forbidden !== undefined) {
      blockedPaths.push(file);
      reasons.push(`${file} contains forbidden segment '${forbidden}'`);
      continue;
    }

    let current = root;
    let symlinkIssue: string | null = null;
    for (const seg of segments) {
      current = join(current, seg);
      const st = lstatSync(current, { throwIfNoEntry: false });
      if (st === undefined) {
        break;
      }
      if (st.isSymbolicLink()) {
        symlinkIssue = symlinkEscapesWorktree(current, realRoot);
        if (symlinkIssue !== null) break;
      }
    }

    if (symlinkIssue !== null) {
      blockedPaths.push(file);
      reasons.push(`${file}: ${symlinkIssue}`);
    }
  }

  if (blockedPaths.length > 0) {
    return {
      ok: false,
      blockedPaths,
      reason: reasons.join("; "),
    };
  }

  return { ok: true };
}

/** Create an isolated git worktree for a Djinn run or plain git branch handoff. */
export function prepareRepoWorktree(opts: PrepareWorktreeOptions): WorktreeLease {
  if (opts.trustLabel === "untrusted_external" && !opts.branchRef.startsWith(TAINTED_BRANCH_PREFIX)) {
    throw new Error(
      `untrusted_external runs require branchRef starting with '${TAINTED_BRANCH_PREFIX}', got '${opts.branchRef}'`,
    );
  }

  const existing = branchExists(opts.repoPath, opts.branchRef);
  const baseRef = opts.baseRef ?? "HEAD";
  const runStartSha = existing
    ? runGit(opts.repoPath, ["rev-parse", `refs/heads/${opts.branchRef}`])
    : runGit(opts.repoPath, ["rev-parse", baseRef]);

  const check = validateBranchHandoff({
    repoSlug: opts.repoSlug,
    branchRef: opts.branchRef,
    baseCommitSha: runStartSha,
    source: opts.source,
  });
  if (!check.ok) throw new Error(check.error);

  const worktreePath = join(opts.worktreeRoot, opts.repoSlug);
  mkdirSync(dirname(worktreePath), { recursive: true });
  if (existsSync(worktreePath)) {
    throw new Error(`worktree path already exists: ${worktreePath}`);
  }

  if (existing) {
    runGit(opts.repoPath, ["worktree", "add", worktreePath, opts.branchRef]);
  } else {
    runGit(opts.repoPath, ["worktree", "add", "-b", opts.branchRef, worktreePath, runStartSha]);
  }

  return {
    repoPath: opts.repoPath,
    repoSlug: opts.repoSlug,
    worktreePath,
    branchRef: opts.branchRef,
    baseCommitSha: runStartSha,
    runStartSha,
    trustLabel: opts.trustLabel,
  };
}

/**
 * Remove a dirty temp worktree cleanly and recreate a fresh clean worktree at `lease.runStartSha`.
 * Never runs `git reset --hard` and never rewinds earlier commits on the branch.
 */
export function recreateWorktreeFromStartSha(lease: WorktreeLease): WorktreeLease {
  removeRepoWorktree(lease);
  mkdirSync(dirname(lease.worktreePath), { recursive: true });

  if (branchExists(lease.repoPath, lease.branchRef)) {
    const currentTip = runGit(lease.repoPath, ["rev-parse", `refs/heads/${lease.branchRef}`]);
    if (currentTip === lease.runStartSha) {
      runGit(lease.repoPath, ["worktree", "add", lease.worktreePath, lease.branchRef]);
    } else {
      runGit(lease.repoPath, ["worktree", "add", "-B", lease.branchRef, lease.worktreePath, lease.runStartSha]);
    }
  } else {
    runGit(lease.repoPath, ["worktree", "add", "-b", lease.branchRef, lease.worktreePath, lease.runStartSha]);
  }

  return {
    repoPath: lease.repoPath,
    repoSlug: lease.repoSlug,
    worktreePath: lease.worktreePath,
    branchRef: lease.branchRef,
    baseCommitSha: lease.runStartSha,
    runStartSha: lease.runStartSha,
    trustLabel: lease.trustLabel,
  };
}

/** Commit all working-tree changes outside the sandbox as `darius djinn`, never pushing or merging. */
export function commitWorktreeChanges(opts: CommitWorktreeOptions): CommitWorktreeResult {
  verifyWorktreeDotGit(opts.lease.worktreePath, opts.lease.repoPath);
  const statusRaw = runGitRaw(opts.lease.worktreePath, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  const candidateFiles = parsePorcelainStatusPaths(statusRaw);
  if (candidateFiles.length === 0) {
    const head = runGit(opts.lease.worktreePath, ["rev-parse", "HEAD"]);
    return { committed: false, commitSha: head, changedFiles: [] };
  }

  const effectiveTrustLabel = opts.trustLabel ?? opts.lease.trustLabel;
  if (effectiveTrustLabel === "untrusted_external" && !opts.lease.branchRef.startsWith(TAINTED_BRANCH_PREFIX)) {
    throw new Error(
      `untrusted_external commits require branchRef starting with '${TAINTED_BRANCH_PREFIX}', got '${opts.lease.branchRef}'`,
    );
  }

  const preValidation = validateCommitPaths(candidateFiles, opts.lease.worktreePath);
  if (!preValidation.ok) {
    throw new Error(
      `blocked commit paths (${preValidation.blockedPaths.join(", ")}): ${preValidation.reason}`,
    );
  }

  runGit(opts.lease.worktreePath, ["add", "-A"]);
  const namesRaw = runGit(opts.lease.worktreePath, ["diff", "--cached", "--name-only"]);
  const changedFiles = namesRaw.length === 0 ? [] : namesRaw.split("\n").filter((f) => f.length > 0);

  const postValidation = validateCommitPaths(changedFiles, opts.lease.worktreePath);
  if (!postValidation.ok) {
    throw new Error(
      `blocked commit paths (${postValidation.blockedPaths.join(", ")}): ${postValidation.reason}`,
    );
  }

  let commitMessage = opts.message.trimEnd();
  if (effectiveTrustLabel === "untrusted_external") {
    const eventIds = (opts.sourceEventIds ?? []).map((id) => id.trim()).filter((id) => id.length > 0);
    const trailers = [
      `Darius-Trust-Label: ${effectiveTrustLabel}`,
      `Darius-Source-Events: ${eventIds.length > 0 ? eventIds.join(",") : "none"}`,
    ];
    commitMessage = `${commitMessage}\n\n${trailers.join("\n")}`;
  }

  runGit(opts.lease.worktreePath, [
    "-c",
    "user.name=darius djinn",
    "-c",
    "user.email=djinn@darius.local",
    "commit",
    "--no-verify",
    "-m",
    commitMessage,
  ]);

  const commitSha = runGit(opts.lease.worktreePath, ["rev-parse", "HEAD"]);
  return { committed: true, commitSha, changedFiles };
}

/** Remove the temporary git worktree cleanly (branch remains intact in the repository). */
export function removeRepoWorktree(lease: WorktreeLease): void {
  if (existsSync(lease.worktreePath)) {
    const res = spawnSync("git", [...SAFE_GIT_ARGS, "worktree", "remove", "--force", lease.worktreePath], {
      cwd: lease.repoPath,
      encoding: "utf8",
    });
    if (res.status !== 0 && existsSync(lease.worktreePath)) {
      rmSync(lease.worktreePath, { recursive: true, force: true });
    }
  }
  spawnSync("git", [...SAFE_GIT_ARGS, "worktree", "prune"], {
    cwd: lease.repoPath,
    stdio: "ignore",
  });
}
