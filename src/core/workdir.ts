/**
 * Where a project's work runs on this host: the cwd of its vigil Commands
 * (src/core/sweep.ts) and of the claude sessions run-due starts
 * (src/runner/run-due.ts). In order:
 *
 *   1. The checkout `darius link` recorded in links.toml on this host.
 *   2. The repo an import came from (the parent of the `.tracker` dir on the
 *      latest `import` line), when that path exists on this host. This keeps a
 *      host that imported before `darius link` existed working unchanged.
 *      A mirrored copy (`[sync] mirror`, src/core/mirror.ts) skips this step,
 *      and so does a host that unlinked the project (`darius unlink`, 0.146.0):
 *      its newest `project.unlinked` line is newer than its newest
 *      `project.linked` line.
 *   3. Nowhere, when another host linked or imported the project: its work
 *      needs a checkout this host does not have. Callers skip it here
 *      (`no-workdir`) instead of running repo-relative Commands in the wrong
 *      dir.
 *   4. The project's store dir, for a project with no repo at all (for
 *      example `darius-selftest`). A mirrored copy never gets this: the mirror
 *      made the project here, so its work belongs in a checkout (0.140.0).
 *
 * The checkout's `.darius.toml` comes back with the dir, for `max_mode`. A
 * marker that names another project is an error: the link points at the
 * wrong repo.
 */

import { existsSync } from "node:fs";
import { dirname } from "node:path";

import { hostId } from "./ledger.ts";
import { linkedDir, linksFile } from "./links.ts";
import { isMirroredHere } from "./mirror.ts";
import { readMarker, type Marker } from "./marker.ts";
import type { Document, JsonValue, LedgerLine, Ritual } from "./model.ts";
import type { Project } from "./store.ts";

/** The ledger line `darius link` appends: `{path}` on this host. */
export const LINKED_LINE = "project.linked";

/** The ledger line `darius unlink` appends (0.146.0): this host holds no checkout of the project any more. */
export const UNLINKED_LINE = "project.unlinked";

export type Workdir =
  | { dir: string; from: "link" | "import" | "store"; marker: Marker | null }
  | { missing: string; detail: string };

function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string" && value !== "";
}

function checkedMarker(project: Project, dir: string): Marker | null {
  const marker = readMarker(dir);
  if (marker !== null && marker.project !== project.name) {
    throw new Error(`${marker.file} names project "${marker.project}", but darius uses that dir for ${project.name}`);
  }
  return marker;
}

/** The repo of the latest import, from its `.tracker` source path. */
function importedRepo(ledger: readonly LedgerLine[]): string | undefined {
  const line = ledger.findLast((one) => one.type === "import" && isText(one.source));
  return line !== undefined && isText(line.source) ? dirname(line.source) : undefined;
}

/**
 * The newest `project.linked` or `project.unlinked` line of each host (0.146.0). The newer line says
 * what the host holds now: a checkout (linked) or nothing (unlinked). A tie goes to the line that
 * comes later in the ledger.
 */
export function linkStates(ledger: readonly LedgerLine[]): Map<string, LedgerLine> {
  const states = new Map<string, LedgerLine>();
  for (const line of ledger) {
    const isLink = line.type === LINKED_LINE && isText(line.path);
    if (!isLink && line.type !== UNLINKED_LINE) continue;
    const seen = states.get(line.host);
    if (seen === undefined || line.at >= seen.at) states.set(line.host, line);
  }
  return states;
}

/** The hosts whose newest link line is a `project.linked`: they hold a checkout. */
function linkedHosts(ledger: readonly LedgerLine[]): LedgerLine[] {
  return [...linkStates(ledger).values()].filter((line) => line.type === LINKED_LINE);
}

/** True when this host unlinked the project and has not linked it again since (`darius unlink`). */
export function isUnlinkedHere(ledger: readonly LedgerLine[]): boolean {
  return linkStates(ledger).get(hostId())?.type === UNLINKED_LINE;
}

/**
 * The hosts that hold a checkout of the project, by the ledger (0.146.0): a host whose newest link
 * line is `project.linked`, or that imported the project and did not unlink it since. A host that
 * unlinked is a copy.
 */
export function checkoutHosts(ledger: readonly LedgerLine[]): Set<string> {
  const states = linkStates(ledger);
  const hosts = new Set(linkedHosts(ledger).map((line) => line.host));
  for (const line of ledger) {
    if (line.type === "import" && isText(line.source) && states.get(line.host)?.type !== UNLINKED_LINE) hosts.add(line.host);
  }
  return hosts;
}

/** The newest `project.linked` line of any host whose newest link line is still a link: where a checkout is. */
function linkedElsewhere(ledger: readonly LedgerLine[]): LedgerLine | undefined {
  const current = new Set(linkedHosts(ledger));
  return ledger.findLast((line) => current.has(line));
}

/** True when this host holds no checkout of the project by the ledger: a mirrored copy, or one it unlinked. */
function hasNoCheckoutHere(ledger: readonly LedgerLine[]): boolean {
  return isUnlinkedHere(ledger) || isMirroredHere(ledger);
}

/**
 * The checkout dir of `project` on this host (a link, else an import's repo)
 * that exists, or undefined. It never reads the marker, so a broken
 * `.darius.toml` still finds its dir (reconcile, 0.54.0).
 */
export function checkoutDir(project: Project, ledger: readonly LedgerLine[]): string | undefined {
  const linked = linkedDir(project.name);
  if (linked !== undefined) return existsSync(linked) ? linked : undefined;
  if (hasNoCheckoutHere(ledger)) return undefined;
  const imported = importedRepo(ledger);
  return imported !== undefined && existsSync(imported) ? imported : undefined;
}

export function projectWorkdir(project: Project, ledger: readonly LedgerLine[]): Workdir {
  const linked = linkedDir(project.name);
  if (linked !== undefined) {
    if (existsSync(linked)) return { dir: linked, from: "link", marker: checkedMarker(project, linked) };
    return {
      missing: linked,
      detail: `${linked}, linked in ${linksFile()}, is gone: run \`darius link\` in a checkout of ${project.name}`,
    };
  }
  if (isUnlinkedHere(ledger)) {
    return {
      missing: project.name,
      detail: `${project.name} was unlinked on this host: run \`darius link\` inside a checkout of it here to bring it back`,
    };
  }
  if (isMirroredHere(ledger)) {
    return {
      missing: project.name,
      detail: `${project.name} is a mirrored copy on this host: run \`darius link\` inside a checkout here to run its work`,
    };
  }
  const imported = importedRepo(ledger);
  if (imported !== undefined && existsSync(imported)) {
    return { dir: imported, from: "import", marker: checkedMarker(project, imported) };
  }
  const other = linkedElsewhere(ledger);
  const recorded = other !== undefined && isText(other.path) ? `${other.path} on ${other.host}` : imported;
  if (recorded !== undefined) {
    return {
      missing: recorded,
      detail: `${project.name} lives in a checkout (${recorded}) that is not on this host: run \`darius link\` inside one here`,
    };
  }
  return { dir: project.root, from: "store", marker: null };
}

/** The host a ritual's work belongs to, and why: its `host` pin, or the host that linked its checkout. */
export interface RitualHost {
  host: string;
  why: "pinned" | "linked";
}

/**
 * Where a ritual runs (docs/concept.md, "Host pin"; 0.50.0). There is no
 * control host: the answer is per ritual.
 *
 *   1. Its `host` pin, when it has one.
 *   2. This host, when the project has a checkout here: a link in
 *      links.toml, or the repo of its latest import (not for a mirrored copy,
 *      and not for a host that unlinked it).
 *   3. The host of the latest `project.linked` line from another host whose
 *      newest link line is still a `project.linked` (a host that unlinked
 *      holds no checkout): the checkout is there.
 *   4. null: no pin and no checkout anywhere darius knows of. Any host may
 *      run it (a project with no repo runs in its store dir).
 *
 * `run now`, `run resume` and `run follow-up` refuse on another host and name
 * this one; the timer and the vigil sweep skip quietly instead.
 */
export function ritualHost(project: Project, ledger: readonly LedgerLine[], doc: Document<Ritual>): RitualHost | null {
  const pin = doc.header.host;
  if (pin !== undefined && pin !== "") return { host: pin, why: "pinned" };
  const here = hostId();
  const imported = hasNoCheckoutHere(ledger) ? undefined : importedRepo(ledger);
  if (linkedDir(project.name) !== undefined || (imported !== undefined && existsSync(imported))) return { host: here, why: "linked" };
  const current = new Set(linkedHosts(ledger));
  const other = ledger.findLast((one) => current.has(one) && one.host !== here);
  return other === undefined ? null : { host: other.host, why: "linked" };
}
