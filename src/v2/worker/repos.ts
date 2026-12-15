/**
 * Worker local repository discovery for repo-affinity routing.
 * Parses `DARIUS_WORKER_REPOS` (`slug=/abs/path,slug2=/abs/path2`) and
 * optionally scans `DARIUS_WORKER_REPO_ROOTS` (default `~/projects` if present)
 * for `.darius.toml` (`project = "..."`) and git repositories.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";

export interface DiscoveredWorkerRepos {
  readonly bySlug: ReadonlyMap<string, string>;
  readonly slugs: readonly string[];
}

function parseProjectSlugFromDariusToml(tomlPath: string): string | null {
  try {
    const content = readFileSync(tomlPath, "utf8");
    const match = /^\s*project\s*=\s*"([^"]+)"/mu.exec(content);
    const slug = match?.[1]?.trim() ?? "";
    return slug.length > 0 ? slug : null;
  } catch {
    return null;
  }
}

function scanDirectoryForRepos(rootDir: string, out: Map<string, string>, maxDepth = 2, depth = 0): void {
  if (!existsSync(rootDir)) return;
  let entries: string[];
  try {
    entries = readdirSync(rootDir);
  } catch {
    return;
  }

  const tomlPath = join(rootDir, ".darius.toml");
  const gitPath = join(rootDir, ".git");
  if (existsSync(tomlPath)) {
    const slug = parseProjectSlugFromDariusToml(tomlPath) ?? basename(rootDir);
    if (!out.has(slug)) out.set(slug, resolve(rootDir));
  } else if (depth > 0 && existsSync(gitPath)) {
    const slug = basename(rootDir);
    if (!out.has(slug)) out.set(slug, resolve(rootDir));
  }

  if (depth >= maxDepth) return;
  for (const name of entries) {
    if (name.startsWith(".") || name === "node_modules" || name === "dist" || name === "build") continue;
    const child = join(rootDir, name);
    try {
      if (statSync(child).isDirectory()) {
        scanDirectoryForRepos(child, out, maxDepth, depth + 1);
      }
    } catch {
      // ignore unreadable entries
    }
  }
}

/** Discover local workspace repositories available on this machine worker. */
export function discoverWorkerRepos(
  env: Readonly<Record<string, string | undefined>>,
  homeDir: string = homedir(),
): DiscoveredWorkerRepos {
  const bySlug = new Map<string, string>();

  // 1. Explicit `DARIUS_WORKER_REPOS="slug=/path,slug2=/path2"` takes precedence.
  const explicit = env.DARIUS_WORKER_REPOS?.trim() ?? "";
  if (explicit.length > 0) {
    for (const pair of explicit.split(",")) {
      const idx = pair.indexOf("=");
      if (idx <= 0) continue;
      const slug = pair.slice(0, idx).trim();
      const repoPath = pair.slice(idx + 1).trim();
      if (slug.length > 0 && repoPath.length > 0) {
        bySlug.set(slug, resolve(repoPath));
      }
    }
  }

  // 2. Scan `DARIUS_WORKER_REPO_ROOTS` (comma-separated) or `~/projects` if present.
  const rawRoots = env.DARIUS_WORKER_REPO_ROOTS?.trim() ?? "";
  const roots =
    rawRoots.length > 0
      ? rawRoots
          .split(",")
          .map((r) => r.trim())
          .filter((r) => r.length > 0)
      : [join(homeDir, "projects")];

  for (const root of roots) {
    scanDirectoryForRepos(root, bySlug, 2, 0);
  }

  const slugs = [...bySlug.keys()].toSorted((a, b) => a.localeCompare(b));
  return { bySlug, slugs };
}
