/**
 * Zero-dependency git bundle creation and fail-closed hydration for darius v2 workers.
 * Includes unpushed local base commits when bundling across machines, verifies SHA-256
 * hashes on hydration, blocks protected branches, and refuses history rewinds.
 */

import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FORBIDDEN_COMMIT_SEGMENTS } from "./worktree.ts";

export interface CreateRunBundleInput {
  readonly repoPath: string;
  readonly branchRef: string;
  readonly baseSha?: string;
}

export interface CreatedGitBundle {
  readonly bundleBytes: Uint8Array;
  readonly sha256: string;
  readonly headSha: string;
  readonly baseSha: string;
  readonly fullHistory: boolean;
}

export interface HydrateRunBundleInput {
  readonly repoPath: string;
  readonly bundleBytes: Uint8Array;
  readonly expectedSha256: string;
  readonly targetBranchRef: string;
  readonly expectedHeadSha?: string;
}

export interface HydratedGitBundle {
  readonly hydratedSha: string;
  readonly branchRef: string;
}

interface GitExecOutput {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

interface SharedRemoteRefs {
  readonly remoteRefs: readonly string[];
  readonly mergeBases: readonly string[];
}

const PROTECTED_BRANCHES: ReadonlySet<string> = new Set(["main", "master", "HEAD"]);
const SHA256_HEX_RE = /^[0-9a-f]{64}$/u;

function hasControlChar(value: string): boolean {
  for (let idx = 0; idx < value.length; idx += 1) {
    const code = value.charCodeAt(idx);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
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

function runGitRaw(cwd: string, args: readonly string[]): GitExecOutput {
  const res = spawnSync("git", [...SAFE_GIT_ARGS, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  if (res.error !== undefined) throw res.error;
  return {
    status: res.status ?? 1,
    stdout: res.stdout,
    stderr: res.stderr,
  };
}

function runGit(cwd: string, args: readonly string[]): string {
  const res = runGitRaw(cwd, args);
  if (res.status !== 0) {
    throw new Error(`git ${args[0] ?? ""} failed (${String(res.status)}): ${(res.stderr || res.stdout).trim()}`);
  }
  return res.stdout.trim();
}

function normalizeBranchName(rawRef: string): string {
  const trimmed = rawRef.trim();
  const branch = trimmed.startsWith("refs/heads/") ? trimmed.slice("refs/heads/".length) : trimmed;
  if (branch.length === 0) throw new Error("branchRef must be non-empty");
  if (
    branch.startsWith("-") ||
    branch.startsWith("/") ||
    branch.endsWith("/") ||
    branch.endsWith(".lock") ||
    branch.includes("..") ||
    branch.includes("//") ||
    branch.includes("@{") ||
    /[~^:?*[\\\s]/u.test(branch) ||
    hasControlChar(branch)
  ) {
    throw new Error(`branchRef contains illegal git characters: ${rawRef}`);
  }
  return branch;
}

function findSharedRemoteRefs(repoPath: string, fullBranchRef: string): SharedRemoteRefs {
  const raw = runGit(repoPath, ["for-each-ref", "--format=%(refname)", "refs/remotes/"]);
  if (raw.length === 0) return { remoteRefs: [], mergeBases: [] };

  const remoteRefs: string[] = [];
  const mergeBases: string[] = [];
  for (const line of raw.split("\n")) {
    const ref = line.trim();
    if (ref.length === 0) continue;
    const mb = runGitRaw(repoPath, ["merge-base", fullBranchRef, ref]);
    if (mb.status === 0 && mb.stdout.trim().length > 0) {
      remoteRefs.push(ref);
      mergeBases.push(mb.stdout.trim());
    }
  }
  return { remoteRefs, mergeBases };
}

function resolveBaseSha(opts: {
  readonly repoPath: string;
  readonly fullBranchRef: string;
  readonly headSha: string;
  readonly explicitBaseSha?: string;
  readonly mergeBases: readonly string[];
}): string {
  if (opts.explicitBaseSha !== undefined && opts.explicitBaseSha.trim().length > 0) {
    return runGit(opts.repoPath, ["rev-parse", "--verify", `${opts.explicitBaseSha.trim()}^{commit}`]);
  }
  if (opts.mergeBases.length === 1) {
    const only = opts.mergeBases[0];
    if (only !== undefined) return only;
  }
  if (opts.mergeBases.length > 1) {
    const newest = runGit(opts.repoPath, ["rev-list", "-n", "1", ...opts.mergeBases]);
    if (newest.length > 0) return newest;
  }
  const root = runGit(opts.repoPath, ["rev-list", "--max-parents=0", opts.fullBranchRef])
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return root ?? opts.headSha;
}

/**
 * Create a git bundle for `branchRef` containing all commits not yet on remote tracking refs.
 * Unpushed local base commits stay inside the bundle so cross-machine hydration succeeds without a push.
 * Falls back to bundling full branch history when no remote tracking refs apply or delta count is zero.
 */
export function createRunBundle(input: CreateRunBundleInput): CreatedGitBundle {
  const branchName = normalizeBranchName(input.branchRef);
  const fullRef = `refs/heads/${branchName}`;
  const headSha = runGit(input.repoPath, ["rev-parse", "--verify", `${fullRef}^{commit}`]);
  const { remoteRefs, mergeBases } = findSharedRemoteRefs(input.repoPath, fullRef);
  const baseSha = resolveBaseSha({
    repoPath: input.repoPath,
    fullBranchRef: fullRef,
    headSha,
    explicitBaseSha: input.baseSha,
    mergeBases,
  });

  const tempDir = mkdtempSync(join(tmpdir(), "darius-bundle-create-"));
  const bundlePath = join(tempDir, "run.bundle");

  try {
    let fullHistory = true;
    if (remoteRefs.length > 0) {
      const exclusions = remoteRefs.map((ref) => `^${ref}`);
      const countRaw = runGit(input.repoPath, ["rev-list", "--count", ...exclusions, fullRef]);
      const commitCount = Number.parseInt(countRaw, 10);
      if (Number.isFinite(commitCount) && commitCount > 0) {
        const incremental = runGitRaw(input.repoPath, ["bundle", "create", bundlePath, ...exclusions, fullRef]);
        if (incremental.status === 0) {
          fullHistory = false;
        }
      }
    }

    if (fullHistory) {
      runGit(input.repoPath, ["bundle", "create", bundlePath, fullRef]);
    }

    const bundleBytes = new Uint8Array(readFileSync(bundlePath));
    return {
      bundleBytes,
      sha256: sha256Hex(bundleBytes),
      headSha,
      baseSha,
      fullHistory,
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

interface BundleHeadEntry {
  readonly sha: string;
  readonly ref: string;
}

function parseBundleHeads(raw: string): readonly BundleHeadEntry[] {
  const out: BundleHeadEntry[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const spaceIdx = trimmed.indexOf(" ");
    if (spaceIdx <= 0) continue;
    const sha = trimmed.slice(0, spaceIdx).trim();
    const ref = trimmed.slice(spaceIdx + 1).trim();
    if (sha.length > 0 && ref.length > 0) {
      out.push({ sha, ref });
    }
  }
  return out;
}

function selectBundleSourceRef(heads: readonly BundleHeadEntry[], expectedHeadSha?: string): string {
  if (heads.length === 0) {
    throw new Error("git bundle contains no branch heads");
  }
  if (expectedHeadSha !== undefined) {
    const normalizedExpected = expectedHeadSha.trim().toLowerCase();
    const exact = heads.find((entry) => entry.sha.toLowerCase() === normalizedExpected);
    if (exact !== undefined) return exact.ref;
  }
  const branchHead = heads.find((entry) => entry.ref.startsWith("refs/heads/"));
  const chosen = branchHead ?? heads[0];
  if (chosen === undefined) throw new Error("git bundle contains no branch heads");
  return chosen.ref;
}

function findForbiddenBundlePaths(repoPath: string, commitSha: string): readonly string[] {
  const raw = runGitRaw(repoPath, ["ls-tree", "-r", "-t", "-z", "--name-only", commitSha]);
  if (raw.status !== 0) {
    throw new Error(`git ls-tree failed (${String(raw.status)}): ${(raw.stderr || raw.stdout).trim()}`);
  }
  const blocked: string[] = [];
  for (const entry of raw.stdout.split("\0")) {
    if (entry.length === 0) continue;
    const normalized = entry.replace(/\\/gu, "/");
    const segments = normalized.split("/").filter((seg) => seg.length > 0);
    if (
      normalized.startsWith("/") ||
      segments.includes("..") ||
      segments.some((seg) => FORBIDDEN_COMMIT_SEGMENTS.has(seg))
    ) {
      blocked.push(entry);
    }
  }
  return blocked;
}

/**
 * Verify and hydrate a git bundle onto `targetBranchRef` fail-closed.
 * Refuses SHA-256 mismatches, protected branch names, forbidden config paths,
 * head SHA mismatches, and non-fast-forward rewinds.
 */
export function hydrateRunBundle(input: HydrateRunBundleInput): HydratedGitBundle {
  if (input.bundleBytes.length === 0) {
    throw new Error("bundleBytes must be non-empty");
  }
  const expectedDigest = input.expectedSha256.trim().toLowerCase();
  if (!SHA256_HEX_RE.test(expectedDigest)) {
    throw new Error("expectedSha256 must be a 64-character lowercase hex digest");
  }
  const actualDigest = sha256Hex(input.bundleBytes);
  if (actualDigest !== expectedDigest) {
    throw new Error(`bundle SHA-256 mismatch: expected ${expectedDigest}, got ${actualDigest}`);
  }

  const branchName = normalizeBranchName(input.targetBranchRef);
  if (PROTECTED_BRANCHES.has(branchName)) {
    throw new Error(`refusing to hydrate protected branch: ${branchName}`);
  }

  const tempDir = mkdtempSync(join(tmpdir(), "darius-bundle-hydrate-"));
  const bundlePath = join(tempDir, "in.bundle");
  const tempRef = `refs/darius-bundles/${randomUUID()}`;

  try {
    writeFileSync(bundlePath, input.bundleBytes, { mode: 0o600 });

    const headsRaw = runGit(input.repoPath, ["bundle", "list-heads", bundlePath]);
    const heads = parseBundleHeads(headsRaw);
    const sourceRef = selectBundleSourceRef(heads, input.expectedHeadSha);

    runGit(input.repoPath, ["fetch", "--no-tags", bundlePath, `+${sourceRef}:${tempRef}`]);
    const hydratedSha = runGit(input.repoPath, ["rev-parse", "--verify", `${tempRef}^{commit}`]);

    if (input.expectedHeadSha !== undefined) {
      const wantedHead = input.expectedHeadSha.trim().toLowerCase();
      if (hydratedSha.toLowerCase() !== wantedHead) {
        throw new Error(`bundle head SHA mismatch: expected ${wantedHead}, got ${hydratedSha}`);
      }
    }

    const forbiddenPaths = findForbiddenBundlePaths(input.repoPath, hydratedSha);
    if (forbiddenPaths.length > 0) {
      throw new Error(`refusing to hydrate bundle with forbidden paths: ${forbiddenPaths.join(", ")}`);
    }

    const targetFullRef = `refs/heads/${branchName}`;
    const existingCheck = runGitRaw(input.repoPath, ["show-ref", "--verify", "--quiet", targetFullRef]);
    if (existingCheck.status === 0) {
      const existingSha = runGit(input.repoPath, ["rev-parse", "--verify", `${targetFullRef}^{commit}`]);
      const ancestorCheck = runGitRaw(input.repoPath, ["merge-base", "--is-ancestor", existingSha, hydratedSha]);
      if (ancestorCheck.status !== 0) {
        throw new Error(
          `refusing to rewind existing branch ${branchName}: ${existingSha.slice(0, 12)} is not an ancestor of ${hydratedSha.slice(0, 12)}`,
        );
      }
      runGit(input.repoPath, ["update-ref", targetFullRef, hydratedSha, existingSha]);
    } else {
      runGit(input.repoPath, ["update-ref", targetFullRef, hydratedSha, ""]);
    }

    return { hydratedSha, branchRef: branchName };
  } finally {
    const exists = runGitRaw(input.repoPath, ["show-ref", "--verify", "--quiet", tempRef]);
    if (exists.status === 0) {
      runGitRaw(input.repoPath, ["update-ref", "-d", tempRef]);
    }
    rmSync(tempDir, { recursive: true, force: true });
  }
}
