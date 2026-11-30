/**
 * The `WebContext` (src/web/api.ts) that `darius serve` hands the web app
 * with each request. The web dev server (`web/server/dev.ts`) uses it too,
 * so dev and production read the store the same way.
 */

import { randomBytes } from "node:crypto";

import type { ActivityOptions, FindingRow, HostStatus, PendingStart, ProjectActivityEntry, VigilDetail, WebContext } from "./api.ts";
import { emailStatus } from "../core/email.ts";
import { collectFindings, type Finding } from "../core/finding-index.ts";
import { candleOpenings, type CandleOpening } from "../core/candle-index.ts";
import type { LedgerLine, Ritual, Vigil } from "../core/model.ts";
import { configDir, stateDir } from "../core/paths.ts";
import { listProjects, openProject, type Project } from "../core/store.ts";
import { resolveSnapshotSettings } from "../core/snapshot-settings.ts";
import { hostId, readLedger, readLedgerShared } from "../core/ledger.ts";
import { followUpReadiness } from "../runner/follow-up-ready.ts";
import { LOOPBACK_FOLLOW_UP } from "./action-api.ts";
import { activityOf, pendingActivity } from "./activity.ts";
import { collectBackups } from "./backups.ts";
import { collectCandleRows, candleDetail } from "./candles.ts";
import { collectFleet } from "./fleet.ts";
import { collectInbox, type InboxItem } from "../core/inbox.ts";
import { collectKeys } from "./keys.ts";
import { webLogin } from "./login.ts";
import { collectWorkspaces } from "./workspaces.ts";
import { pendingStarts, vigilCheckOf } from "./pending.ts";
import { currentPeerHosts } from "./peers.ts";
import { collectSystem } from "./system.ts";
import { collectStatus, milestoneDetail, ritualDetail, runDetail, vigilDetail } from "./status.ts";

/** A finding the web shows: every status but `lapsed` (0.66.0), which the CLI shows only under `--all`. */
function isShown(finding: Finding): finding is Finding & { status: FindingRow["status"] } {
  return finding.status !== "lapsed";
}

/**
 * The findings of every project of this host, project by project, worst
 * first within each. A project that cannot be read adds none. Lapsed
 * findings are left out.
 */
export function collectFindingRows(): FindingRow[] {
  return listProjects().flatMap((name) => {
    try {
      const project = openProject(name);
      return collectFindings(project, readLedger(project))
        .filter((finding) => isShown(finding))
        .map((finding): FindingRow => Object.assign({ project: name }, finding));
    } catch {
      return [];
    }
  });
}

/** A reader of project ledgers that reads each one once. It throws for a project that cannot be read. */
function cachedLedgers(): (name: string) => readonly LedgerLine[] {
  const ledgers = new Map<string, readonly LedgerLine[]>();
  return (name) => {
    let lines = ledgers.get(name);
    if (lines === undefined) {
      lines = readLedgerShared(openProject(name));
      ledgers.set(name, lines);
    }
    return lines;
  };
}

/**
 * The activity of one project, or of every project of this host (0.88.0), newest first.
 * A project that cannot be read adds none. Titles of rituals and vigils come from the store.
 * Since 0.89.0 the starts the web asked for that show no start yet (starting, refused, lost) are in it.
 */
export function collectActivity(project: string | null, options: ActivityOptions = {}): ProjectActivityEntry[] {
  const names = project === null ? listProjects() : listProjects().filter((name) => name === project);
  const ledgerOf = cachedLedgers();
  const starts = pendingStarts(project, (name) => (names.includes(name) ? safeLedger(ledgerOf, name) : []));
  const entries = names.flatMap((name): ProjectActivityEntry[] => {
    try {
      const store = openProject(name);
      // One read per title for the whole call, not one per entry.
      const titles = new Map<string, string | undefined>();
      const titleOf = (type: "ritual" | "vigil", id: string): string | undefined => {
        const key = `${type}/${id}`;
        if (!titles.has(key)) titles.set(key, (type === "ritual" ? store.readItem<Ritual>("ritual", id) : store.readItem<Vigil>("vigil", id))?.header.title);
        return titles.get(key);
      };
      // Each project gives at most `limit` entries: the merged newest `limit` come from those.
      const own = withRunCandles(name, store, ledgerOf(name), { ...options, titleOf });
      const waiting = pendingActivity(starts.filter((start) => start.project === name), { ...options, titleOf });
      const merged = [...own, ...waiting].toSorted(newestFirst);
      const cut = options.limit === undefined ? merged : merged.slice(0, Math.max(0, options.limit));
      return cut.map((entry) => Object.assign({ project: name }, entry));
    } catch {
      return [];
    }
  });
  const merged = project === null ? entries.toSorted(newestFirst) : entries;
  return options.limit === undefined ? merged : merged.slice(0, Math.max(0, options.limit));
}

/**
 * `activityOf`, with the candle rows of the runs in it. Finding what a run opened reads
 * every result of the project (about 50 ms for 2000 runs under Node, more under Bun), so it
 * runs only when the window holds a row of a completed run: a window without one holds no
 * candle row of a run either.
 */
function withRunCandles(name: string, store: Project, ledger: readonly LedgerLine[], input: Parameters<typeof activityOf>[2]): ReturnType<typeof activityOf> {
  const plain = activityOf(name, ledger, input);
  if (!plain.some((entry) => entry.kind === "run-completed" || entry.kind === "run-failed")) return plain;
  return activityOf(name, ledger, { ...input, openings: runOpenings(store, ledger) });
}

/**
 * The candles of the runs, by ledger state (0.141.4): keyed on the array of `readLedgerShared`,
 * which stays the same until a line is added. The results a run names are blobs named by their
 * hash, so the openings stay right as long as the ledger.
 */
const openingsByLedger = new WeakMap<readonly LedgerLine[], readonly CandleOpening[]>();

/** The candles a project's runs opened or raised, once per ledger state. A ledger or a result that does not read gives none, not an error. */
function runOpenings(store: Project, ledger: readonly LedgerLine[]): readonly CandleOpening[] {
  const known = openingsByLedger.get(ledger);
  if (known !== undefined) return known;
  try {
    const openings = candleOpenings(store, ledger);
    openingsByLedger.set(ledger, openings);
    return openings;
  } catch {
    // Not kept: a result that does not read now may read on the next page.
    return [];
  }
}

function newestFirst(left: { at: string }, right: { at: string }): number {
  if (left.at < right.at) return 1;
  return left.at > right.at ? -1 : 0;
}

/** The ledger of a project, or nothing when it cannot be read. */
function safeLedger(ledgerOf: (name: string) => readonly LedgerLine[], name: string): readonly LedgerLine[] {
  try {
    return ledgerOf(name);
  } catch {
    return [];
  }
}

/** The starts the web asked for on this host in the last 24 hours (0.89.0), for one project or all. */
export function collectPending(project: string | null): PendingStart[] {
  const names = new Set(listProjects());
  if (project !== null && !names.has(project)) return [];
  const ledgerOf = cachedLedgers();
  return pendingStarts(project, (name) => (names.has(name) ? safeLedger(ledgerOf, name) : []));
}

/** The vigil with its pending check (0.95.0), from the registry of this host. */
function withCheck(detail: VigilDetail | null): VigilDetail | null {
  if (detail === null) return null;
  // A sweep that skipped the vigil is how a refused check answers (`pending.ts`): it must not hide that refusal.
  const sweptAt = detail.sweeps.find((sweep) => sweep.outcome !== "skipped")?.at ?? null;
  return { ...detail, pending: vigilCheckOf(collectPending(detail.project), detail.row.slug, sweptAt) };
}

/** How long a status read is reused: a navigation or a poll inside this window skips the 0.5 to 0.7 s read. */
export const STATUS_TTL_MS = 10_000;

let statusCache: { key: string; at: number; value: HostStatus } | null = null;
let inboxCache: { key: string; at: number; value: InboxItem[] } | null = null;
let statusCacheOn = false;

/** Turns the status cache on or off, and forgets what it holds. `darius serve` turns it on while it listens; the dev server and tests leave it off, so they always read the store. */
export function useStatusCache(on: boolean): void {
  statusCacheOn = on;
  statusCache = null;
  inboxCache = null;
}

/**
 * `collectStatus()`, reused for STATUS_TTL_MS across requests (module-wide) while `useStatusCache(true)` holds.
 * The key holds the state and config folders, so a process that switches stores never reads the other's status.
 * `darius serve` clears it after every write POST, so a page after an action sees the result.
 * `GET /api/status.json` does not use it.
 */
export function cachedStatus(now: number = Date.now()): HostStatus {
  if (!statusCacheOn) return collectStatus();
  const key = `${stateDir()}\0${configDir()}`;
  if (statusCache !== null && statusCache.key === key && now - statusCache.at >= 0 && now - statusCache.at < STATUS_TTL_MS) return statusCache.value;
  const value = collectStatus();
  statusCache = { key, at: now, value };
  return value;
}

/** Forgets the cached status: the next read is fresh. */
export function clearStatusCache(): void {
  statusCache = null;
  inboxCache = null;
}

/**
 * The inbox of every project, self-test included (0.154.0), reused for STATUS_TTL_MS like the status: the root loader
 * reads it on every page, and a read walks every ledger. Cleared with the status cache after every write POST.
 */
export function cachedInbox(now: number = Date.now()): InboxItem[] {
  if (!statusCacheOn) return collectInbox({ includeSelftest: true });
  const key = `${stateDir()}\0${configDir()}`;
  if (inboxCache !== null && inboxCache.key === key && now - inboxCache.at >= 0 && now - inboxCache.at < STATUS_TTL_MS) return inboxCache.value;
  const value = collectInbox({ includeSelftest: true });
  inboxCache = { key, at: now, value };
  return value;
}

export function newNonce(): string {
  return randomBytes(16).toString("base64");
}

/** `local` is the loopback viewer: its pages offer no follow-up and no Acknowledge button, as the POST would refuse it. */
export function webContext(viewer: string, nonce: string = newNonce(), local = false): WebContext {
  return {
    viewer,
    nonce,
    canWrite: !local,
    status: () => cachedStatus(),
    inbox: () => cachedInbox(),
    ritual: (project, slug) => ritualDetail(project, slug),
    vigil: (project, slug) => withCheck(vigilDetail(project, slug)),
    run: (project, run) => runDetail(project, run),
    milestone: (project, milestone) => milestoneDetail(project, milestone),
    system: () => collectSystem({ backupDir: resolveSnapshotSettings().settings.dir }),
    backups: () => collectBackups(),
    findings: () => Promise.resolve(collectFindingRows()),
    candles: () => Promise.resolve(collectCandleRows()),
    candle: (project, key) => candleDetail(project, key),
    emailSetUp: () => emailStatus().isSetUp,
    emailProblem: () => emailStatus().problem,
    activity: (project, options) => collectActivity(project, options),
    pending: (project) => collectPending(project),
    // No page waits for a probe (0.140.0): the cache answers, a stale or a cold one probes in the background.
    peers: () => Promise.resolve(currentPeerHosts()),
    fleet: () => collectFleet(),
    workspaces: () => collectWorkspaces(cachedStatus()),
    keys: () => collectKeys(),
    login: () => webLogin(),
    followUp: (project, run) => (local ? Promise.resolve({ ready: false, host: hostId(), reason: LOOPBACK_FOLLOW_UP }) : followUpReadiness(project, run)),
  };
}
