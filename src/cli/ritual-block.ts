/**
 * `darius ritual unblock <slug>` and the doctor line of a blocked ritual (0.150.0, docs/concept.md,
 * "Three equal failures block the ritual").
 *
 * The runner blocks a ritual after three equal ritual-level failures in a row on a host
 * (src/runner/ritual-block.ts). `unblock` ends the block: it ends EVERY active block of the ritual, on all
 * hosts. It appends one `ritual.unblocked` per blocked host (the line names that host in `block_host`; the line's
 * own `host` is the writer's) and puts each block's candle out (`candle.blown-out`, key
 * `ritual-blocked:<host>:<slug>`), and it prints which hosts it unblocked. On a ritual that is not blocked it says so
 * and exits 0. A block applies on the host that wrote it; the unblock lines sync, so each host sees its block end.
 *
 * A person's verb: it refuses while DARIUS_RUN or DARIUS_RUN_POLICY is set, as `darius watch set` does,
 * and the gate denies the line (src/harness/gate.ts, changesRitualBlock). A run must not lift a stop that
 * darius put on it.
 *
 * The doctor line is a pure function over the blocks of the project at cwd, one WARN line each.
 */

import { blowOutOwnCandle } from "../core/candle-light.ts";
import { appendLine, defaultWho, hostId, readLedger } from "../core/ledger.ts";
import { findMarker } from "../core/marker.ts";
import type { Ritual } from "../core/model.ts";
import { resolveProject } from "../core/paths.ts";
import { activeBlocksOf, blockCandleKey, blockedRituals, RITUAL_UNBLOCKED, unblockCommand, type RitualBlock } from "../core/ritual-block.ts";
import { itemRef, listProjects, openProject } from "../core/store.ts";
import { isRunReason, REASON_WORDS } from "../runner/failure.ts";
import { NotFoundError, UsageError, type ParsedArgs } from "./registry.ts";

function stringFlag(args: ParsedArgs, name: string): string | undefined {
  const value = args.flags[name];
  if (value === undefined || value === false) return undefined;
  if (value === true) throw new UsageError(`--${name} needs a value`);
  return value;
}

function isSet(name: string): boolean {
  const value = process.env[name];
  return value !== undefined && value !== "";
}

function printJson<T>(value: T): void {
  console.log(JSON.stringify(value));
}

/** The reason word in plain words; a word this darius does not know is shown as it is. */
export function reasonSentence(reason: string): string {
  return isRunReason(reason) ? REASON_WORDS[reason] : `The runs failed for the reason ${reason}.`;
}

/** The block as a person reads it: since when, on which host, why, and the command that ends it. */
export function blockSentence(block: RitualBlock, project?: string): string {
  return `blocked since ${block.since} on ${block.host}: 3 equal failures in a row (${block.reason}). ${reasonSentence(block.reason)} After you fix the cause: ${unblockCommand(block.slug, project)}`;
}

export function runUnblock(args: ParsedArgs): number {
  // The first wall: a run never lifts a block. The second is changesRitualBlock in src/harness/gate.ts.
  if (isSet("DARIUS_RUN") || isSet("DARIUS_RUN_POLICY")) {
    const reason = "darius ritual unblock is for a person; a run does not lift the block darius put on a ritual";
    if (args.json) printJson({ ok: false, error: reason });
    else console.log(`! ${reason}`);
    return 1;
  }
  const slug = args.positional[1];
  if (slug === undefined || slug === "") throw new UsageError("ritual: missing <slug>");
  if (args.positional.length > 2) throw new UsageError("ritual unblock takes one slug");
  const project = openProject(resolveProject(stringFlag(args, "project")));
  if (project.readItem<Ritual>("ritual", slug) === null) throw new NotFoundError(`no ritual '${slug}' in ${project.name}`);
  const who = stringFlag(args, "who") ?? defaultWho();
  const host = hostId();
  // Every active block of the ritual, on every host: a person who unblocks has fixed the cause, and a block that stayed on
  // another host would stop the ritual there with the notice already read. One line per blocked host, naming it in `block_host`.
  const done = project.withLock(() =>
    activeBlocksOf(readLedger(project), slug).map((block) => {
      appendLine(project, { who, type: RITUAL_UNBLOCKED, item: itemRef("ritual", slug), block_host: block.host });
      const isCandleOut = blowOutOwnCandle(project, { key: blockCandleKey(block.host, slug), who, note: `ritual unblocked by ${who} on ${host}` });
      return { block, isCandleOut };
    }),
  );
  if (done.length === 0) {
    if (args.json) printJson({ ok: true, project: project.name, ritual: slug, blocked: false });
    else console.log(`ritual ${slug} is not blocked`);
    return 0;
  }
  const hosts = done.map((one) => one.block.host);
  if (args.json) printJson({ ok: true, project: project.name, ritual: slug, blocked: false, unblocked: true, hosts, blocks: done.map((one) => ({ host: one.block.host, reason: one.block.reason, candleOut: one.isCandleOut })) });
  else console.log(`✓ ritual ${slug} is unblocked on ${hosts.join(", ")}; it runs again there when it is due${done.some((one) => one.isCandleOut) ? ", and its candle is out" : ""}`);
  return 0;
}

// --- doctor ----------------------------------------------------------------------------------

/** One WARN line per blocked ritual, each with the command that ends the block. */
export function blockedDoctorLines(project: string, blocks: readonly RitualBlock[]): string[] {
  return blocks.map((block) => `WARN: ritual ${block.slug} of ${project} is ${blockSentence(block, project)}`);
}

/** The project of the marker at `cwd`, or null outside one or when the marker does not parse (it has its own doctor line). */
function projectAt(cwd: string): string | null {
  try {
    return findMarker(cwd)?.project ?? null;
  } catch {
    return null;
  }
}

/** The blocked rituals of this host in the project at `cwd`; none outside a project. */
export function blockedDoctorLinesAt(cwd: string, host: string = hostId()): string[] {
  const name = projectAt(cwd);
  if (name === null || !listProjects().includes(name)) return [];
  return blockedDoctorLines(name, blockedRituals(readLedger(openProject(name)), host));
}
