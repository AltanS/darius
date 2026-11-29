/**
 * What `darius login show` and `darius watch show` share (0.148.0): which project a show reports
 * on, where that project's marker is on this host, and the rituals of it that can still run.
 * Moved from src/cli/login.ts as it was.
 */

import { ritualLifecycle } from "../core/due.ts";
import { readLedger } from "../core/ledger.ts";
import { findMarker, type Marker } from "../core/marker.ts";
import { projectWorkdir } from "../core/workdir.ts";
import type { Project } from "../core/store.ts";
import type { RepoProfiles } from "../harness/profile.ts";
import { errorMessage } from "../runtime.ts";
import type { ParsedArgs } from "./registry.ts";

/** The project `show` reports on: `--project`, else the marker of the checkout here; null outside one. */
export function hereProject(args: ParsedArgs): string | null {
  const named = args.flags.project;
  if (named !== undefined && named !== true && named !== false && named !== "") return named;
  try {
    return findMarker(process.cwd())?.project ?? null;
  } catch {
    return null;
  }
}

/** Where a run of the project finds its marker on this host, as run-due finds it: the marker, or why there is no checkout here. */
export type ProjectMarker = { marker: Marker | null } | { missing: string };

export function projectMarker(project: Project): ProjectMarker {
  try {
    const where = projectWorkdir(project, readLedger(project));
    return "missing" in where ? { missing: where.detail } : { marker: where.marker };
  } catch (cause) {
    return { missing: errorMessage(cause) };
  }
}

export function repoProfiles(marker: Marker | null): RepoProfiles | null {
  if (marker === null) return null;
  const repo: RepoProfiles = { profiles: marker.profiles, file: marker.file };
  if (marker.defaultRitual !== undefined) repo.defaultRitual = marker.defaultRitual;
  return repo;
}

/** The rituals that can still run. A retired ritual is terminal and never runs, so it has no login order or watch value to show. */
export function unretiredSlugs(project: Project): string[] {
  const ledger = readLedger(project);
  return project.listItems("ritual").filter((slug) => ritualLifecycle(ledger, slug) !== "retired");
}
