/**
 * Offline Herdr thaw session planner for darius v2 workers.
 * Hydrates a verified git bundle onto `darius/thaw-<runId>-t<turnIndex>`, prepares an
 * isolated git worktree and mode-0600 cassette file, and builds a sealed `--network=none`
 * container shell command with zero host `$HOME` and zero secrets.
 */

import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { hydrateRunBundle } from "./git-bundle.ts";
import { parseCassette } from "./http-fetch.ts";
import { prepareRepoWorktree } from "./worktree.ts";

export interface ThawPlanInput {
  readonly runId: string;
  readonly turnIndex: number;
  readonly repoPath: string;
  readonly repoSlug: string;
  readonly targetDir: string;
  readonly bundleBytes: Uint8Array;
  readonly bundleSha256: string;
  readonly pinnedImageDigest: string;
  readonly cassetteJson: string;
  readonly runtimeBin?: string;
}

export interface ThawSessionPlan {
  readonly branchRef: string;
  readonly hydratedSha: string;
  readonly worktreePath: string;
  readonly cassettePath: string;
  readonly ociCommand: readonly string[];
  readonly summary: string;
}

const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/u;

function validateInput(input: ThawPlanInput): number {
  const runId = input.runId.trim();
  if (runId.length === 0 || !SAFE_SEGMENT_RE.test(runId) || runId.includes("..")) {
    throw new Error(`invalid runId for thaw branch: ${input.runId}`);
  }
  if (!Number.isInteger(input.turnIndex) || input.turnIndex < 0) {
    throw new Error("turnIndex must be a non-negative integer");
  }
  const slug = input.repoSlug.trim();
  if (slug.length === 0 || !SAFE_SEGMENT_RE.test(slug) || slug.includes("..")) {
    throw new Error(`invalid repoSlug for thaw worktree: ${input.repoSlug}`);
  }
  const digest = input.pinnedImageDigest.trim();
  if (digest.length === 0 || /\s/u.test(digest)) {
    throw new Error("pinnedImageDigest must be a non-empty image reference without whitespace");
  }
  if (input.targetDir.trim().length === 0) {
    throw new Error("targetDir must be non-empty");
  }
  const parsedCassette = parseCassette(input.cassetteJson);
  if (!parsedCassette.ok) {
    throw new Error(`invalid cassetteJson: ${parsedCassette.error}`);
  }
  return parsedCassette.value.entries.length;
}

/**
 * Hydrate a run bundle and prepare a sealed offline container thaw session.
 * Never mounts host `$HOME`, never injects secrets, and enforces `--network=none`
 * with `DARIUS_HTTP_MODE=strict_replay`.
 */
export function prepareOfflineThawSession(input: ThawPlanInput): ThawSessionPlan {
  const cassetteCount = validateInput(input);
  const runId = input.runId.trim();
  const repoSlug = input.repoSlug.trim();
  const pinnedImageDigest = input.pinnedImageDigest.trim();
  const runtimeBin = input.runtimeBin ?? "podman";
  const resolvedTargetDir = resolve(input.targetDir);
  const branchRef = `darius/thaw-${runId}-t${String(input.turnIndex)}`;

  const hydrated = hydrateRunBundle({
    repoPath: input.repoPath,
    bundleBytes: input.bundleBytes,
    expectedSha256: input.bundleSha256,
    targetBranchRef: branchRef,
  });

  mkdirSync(resolvedTargetDir, { recursive: true, mode: 0o700 });

  const lease = prepareRepoWorktree({
    repoPath: input.repoPath,
    repoSlug,
    worktreeRoot: resolvedTargetDir,
    branchRef: hydrated.branchRef,
    baseRef: hydrated.hydratedSha,
    source: "djinn",
  });

  const cassettePath = join(resolvedTargetDir, "cassette.json");
  writeFileSync(cassettePath, input.cassetteJson, { encoding: "utf8", mode: 0o600 });
  chmodSync(cassettePath, 0o600);

  const workDir = `/workspace/${repoSlug}`;
  const ociCommand: string[] = [
    runtimeBin,
    "run",
    "--rm",
    "-it",
    "--network=none",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,size=512m",
    "--tmpfs",
    "/work/home:rw,nosuid,nodev,size=256m",
    "-e",
    "HOME=/work/home",
    "-e",
    "DARIUS_HTTP_MODE=strict_replay",
    "-e",
    "DARIUS_CASSETTE_PATH=/run/darius/cassette.json",
    "-e",
    `DARIUS_THAW_RUN_ID=${runId}`,
    "-e",
    `DARIUS_THAW_TURN=${String(input.turnIndex)}`,
    "-w",
    workDir,
    "-v",
    `${lease.worktreePath}:${workDir}:rw`,
  ];

  const dotGit = join(lease.worktreePath, ".git");
  if (existsSync(dotGit)) {
    ociCommand.push("-v", `${dotGit}:${workDir}/.git:ro`);
  }

  ociCommand.push("-v", `${cassettePath}:/run/darius/cassette.json:ro`);
  ociCommand.push(pinnedImageDigest, "/bin/sh");

  const summary = `Offline thaw ready for run ${runId} turn ${String(input.turnIndex)} on ${hydrated.branchRef} (${hydrated.hydratedSha.slice(0, 12)}) with ${String(cassetteCount)} cassette entries.`;

  return {
    branchRef: hydrated.branchRef,
    hydratedSha: hydrated.hydratedSha,
    worktreePath: lease.worktreePath,
    cassettePath,
    ociCommand,
    summary,
  };
}
