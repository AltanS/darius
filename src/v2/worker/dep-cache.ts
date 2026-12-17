/**
 * Offline read-only dependency cache manager for sealed Task Djinn sandboxes.
 * Hashes repository lockfiles with the container image digest, populates
 * `<cacheRootDir>/<key>/node_modules` atomically outside the sandbox, and
 * produces a `DepCacheMount` ready to bind read-only at `/workspace/<repoSlug>/node_modules`.
 */

import { createHash, randomUUID } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";

import type { DepCacheMount } from "../contracts/sandbox.ts";

export const LOCKFILE_CANDIDATES = [
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "pnpm-lock.yaml",
] as const;

export type LockfileName = (typeof LOCKFILE_CANDIDATES)[number];

export interface LockfileHashResult {
  readonly lockfileName: LockfileName;
  readonly sha256: string;
}

export interface EnsureDepCacheMountOptions {
  readonly repoPath: string;
  readonly repoSlug?: string;
  readonly cacheRootDir: string;
  readonly imageDigest: string;
  readonly provisionFn?: (targetNodeModulesDir: string, lockfile: LockfileHashResult) => void;
}

/** Hash the first supported lockfile found in `repoPath`, ignoring symlinks. */
export function computeLockfileHash(repoPath: string): LockfileHashResult | null {
  const root = resolve(repoPath);
  for (const lockfileName of LOCKFILE_CANDIDATES) {
    const candidate = join(root, lockfileName);
    const st = lstatSync(candidate, { throwIfNoEntry: false });
    if (st === undefined || st.isSymbolicLink() || !st.isFile()) continue;
    const sha256 = createHash("sha256").update(readFileSync(candidate)).digest("hex");
    return { lockfileName, sha256 };
  }
  return null;
}

/** Derive a deterministic filesystem-safe cache key from lockfile hash and image digest. */
export function resolveDepCacheKey(lockfileHash: string, imageDigest: string): string {
  const trimmedLock = lockfileHash.trim();
  const trimmedImage = imageDigest.trim();
  if (trimmedLock.length === 0) {
    throw new Error("lockfileHash must be non-empty");
  }
  if (trimmedImage.length === 0) {
    throw new Error("imageDigest must be non-empty");
  }
  return createHash("sha256").update(`${trimmedLock}\n${trimmedImage}`).digest("hex");
}

function resolveRepoSlug(repoPath: string, explicitSlug?: string): string {
  const slug = (explicitSlug ?? basename(resolve(repoPath))).trim();
  if (slug.length === 0 || slug.includes("/") || slug.includes("\\") || slug === "." || slug === "..") {
    throw new Error(`invalid repoSlug for dependency cache mount: '${slug}'`);
  }
  return slug;
}

/**
 * Ensure `<cacheRootDir>/<key>/node_modules` exists for the repository's lockfile
 * and image digest, populating atomically via temp dir + rename on cache miss.
 */
export function ensureDepCacheMount(opts: EnsureDepCacheMountOptions): DepCacheMount | null {
  const lockfile = computeLockfileHash(opts.repoPath);
  if (lockfile === null) return null;

  const slug = resolveRepoSlug(opts.repoPath, opts.repoSlug);
  const key = resolveDepCacheKey(lockfile.sha256, opts.imageDigest);
  const entryDir = join(resolve(opts.cacheRootDir), key);
  const finalNodeModules = join(entryDir, "node_modules");
  const containerPath = `/workspace/${slug}/node_modules`;

  const existing = lstatSync(finalNodeModules, { throwIfNoEntry: false });
  if (existing !== undefined && !existing.isSymbolicLink() && existing.isDirectory()) {
    return {
      hostPath: finalNodeModules,
      containerPath,
      lockfileHash: lockfile.sha256,
    };
  }

  const repoNodeModules = join(resolve(opts.repoPath), "node_modules");
  const repoModulesStat = lstatSync(repoNodeModules, { throwIfNoEntry: false });
  const hasLocalNodeModules =
    repoModulesStat !== undefined && !repoModulesStat.isSymbolicLink() && repoModulesStat.isDirectory();

  if (opts.provisionFn === undefined && !hasLocalNodeModules) {
    return null;
  }

  mkdirSync(entryDir, { recursive: true });
  const stagingDir = join(entryDir, `.node_modules.tmp-${randomUUID()}`);
  mkdirSync(stagingDir, { recursive: true });

  try {
    if (opts.provisionFn !== undefined) {
      opts.provisionFn(stagingDir, lockfile);
    } else {
      cpSync(repoNodeModules, stagingDir, { recursive: true, verbatimSymlinks: true });
    }

    try {
      renameSync(stagingDir, finalNodeModules);
    } catch (cause) {
      rmSync(stagingDir, { recursive: true, force: true });
      if (!existsSync(finalNodeModules)) {
        throw cause;
      }
    }
  } catch (cause) {
    rmSync(stagingDir, { recursive: true, force: true });
    throw cause;
  }

  return {
    hostPath: finalNodeModules,
    containerPath,
    lockfileHash: lockfile.sha256,
  };
}
