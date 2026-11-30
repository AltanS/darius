/**
 * One status read per request. The root loader and a page loader run with
 * the same context object, so they share the read instead of reading the
 * store twice.
 */

import type { AppLoadContext } from "react-router";

import type { InboxItem } from "../../../src/core/inbox.ts";
import type { FleetWorkspaces, HostStatus, ProjectStatus, RunRow } from "../../../src/web/api.ts";

const cache = new WeakMap<AppLoadContext, HostStatus>();
const workspacesCache = new WeakMap<AppLoadContext, FleetWorkspaces>();
const inboxCache = new WeakMap<AppLoadContext, InboxItem[]>();

export function statusOf(context: AppLoadContext): HostStatus {
  const cached = cache.get(context);
  if (cached !== undefined) return cached;
  const status = context.status();
  cache.set(context, status);
  return status;
}

/**
 * What waits for the operator, read once per request (0.154.0): the root loader and the page loader share it,
 * so the badge of Places and the Needs you list come from one read of the server inbox.
 */
export function inboxOf(context: AppLoadContext): InboxItem[] {
  const cached = inboxCache.get(context);
  if (cached !== undefined) return cached;
  const items = context.inbox();
  inboxCache.set(context, items);
  return items;
}

/**
 * Every workspace with its health, read once per request (0.141.0): Places
 * in the root loader and the Workspaces, machine and workspace pages share it.
 */
export function workspacesOf(context: AppLoadContext): FleetWorkspaces {
  const cached = workspacesCache.get(context);
  if (cached !== undefined) return cached;
  const workspaces = context.workspaces();
  workspacesCache.set(context, workspaces);
  return workspaces;
}

/** A run with the project it belongs to. */
export interface ProjectRun extends RunRow {
  project: string;
}

/** The recent runs of every project, newest first. */
export function allRuns(projects: readonly ProjectStatus[]): ProjectRun[] {
  return projects
    .flatMap((project) => project.runs.map((run) => ({ ...run, project: project.name })))
    .toSorted((left, right) => right.startedAt.localeCompare(left.startedAt));
}
