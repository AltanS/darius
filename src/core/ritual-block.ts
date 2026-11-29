/**
 * What the ledger says about a blocked ritual (0.150.0, docs/concept.md, "Three equal failures
 * block the ritual"). The runner writes `ritual.blocked{reason, runs}` when three runs of a
 * ritual that this host started failed for the same ritual-level reason (src/runner/ritual-block.ts),
 * and `darius ritual unblock` writes one `ritual.unblocked` for each blocked host. A block applies on
 * the host that wrote it only. A line is about a host (`blockHostOf`): a block is about its writer, an unblock
 * about the host in its `block_host` (the writer's own host when it has none). A ritual is blocked on a
 * host when the newest of these two lines about that host is a `ritual.blocked`.
 *
 * This file only reads, so the web page, `darius due`, `darius doctor` and the runner agree.
 * An older darius that reads these lines ignores them.
 */

import { createHash } from "node:crypto";

import type { JsonValue, LedgerLine } from "./model.ts";
import { KEY_MAX } from "./result.ts";

export const RITUAL_BLOCKED = "ritual.blocked";
export const RITUAL_UNBLOCKED = "ritual.unblocked";

/** How many equal failures in a row block a ritual. */
export const BLOCK_AFTER = 3;

const RITUAL_PREFIX = "ritual/";

/** A ritual that is blocked on a host. `reason` is the run reason word the three runs share. */
export interface RitualBlock {
  slug: string;
  host: string;
  reason: string;
  /** The three run ids, oldest first. */
  runs: string[];
  /** When the block was written (ISO time). */
  since: string;
  /** The id of the `ritual.blocked` line. */
  line: string;
}

const KEY_PREFIX = "ritual-blocked:";
/** Room that the shortened slug leaves for `-` and the eight characters of the hash. */
const HASH_ROOM = 9;

/**
 * The candle key of a ritual's block on a host: `ritual-blocked:<host>:<slug>`, so each host's block makes its own notice. A key over
 * KEY_MAX characters would be refused, and a block is never written without its candle, so then the slug part is cut and `-` and
 * eight characters of the sha256 of the full slug follow it: two long slugs with the same start stay apart.
 */
export function blockCandleKey(host: string, slug: string): string {
  const key = `${KEY_PREFIX}${host}:${slug}`;
  if ([...key].length <= KEY_MAX) return key;
  const room = KEY_MAX - KEY_PREFIX.length - host.length - 1 - HASH_ROOM;
  return `${KEY_PREFIX}${host}:${[...slug].slice(0, room).join("")}-${createHash("sha256").update(slug).digest("hex").slice(0, 8)}`;
}

/** The command that unblocks the ritual, for the candle, the skip detail and the doctor line. */
export function unblockCommand(slug: string, project?: string): string {
  return `darius ritual unblock ${slug}${project === undefined ? "" : ` --project ${project}`}`;
}

function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

function textList(value: JsonValue | undefined): string[] {
  return Array.isArray(value) ? value.filter((entry) => isText(entry)) : [];
}

function slugOf(item: string | undefined): string | undefined {
  return item?.startsWith(RITUAL_PREFIX) === true ? item.slice(RITUAL_PREFIX.length) : undefined;
}

function toBlock(line: LedgerLine, slug: string): RitualBlock {
  return { slug, host: line.host, reason: isText(line.reason) ? line.reason : "unknown", runs: textList(line.runs), since: line.at, line: line.id };
}

/**
 * The host a block or unblock line is about. A block is about the host that wrote it. `darius ritual unblock` ends the blocks of every host
 * and writes one `ritual.unblocked` per blocked host, naming it in `block_host`: the line's own `host` is the writer's.
 */
export function blockHostOf(line: LedgerLine): string {
  return line.type === RITUAL_UNBLOCKED && isText(line.block_host) ? line.block_host : line.host;
}

/** The newest block or unblock line per ritual and host, in ledger order. */
function newestLines(ledger: readonly LedgerLine[], only?: { host?: string; slug?: string }): Map<string, LedgerLine> {
  const newest = new Map<string, LedgerLine>();
  for (const line of ledger) {
    if (line.type !== RITUAL_BLOCKED && line.type !== RITUAL_UNBLOCKED) continue;
    const slug = slugOf(line.item);
    const host = blockHostOf(line);
    if (slug === undefined || (only?.host !== undefined && host !== only.host) || (only?.slug !== undefined && slug !== only.slug)) continue;
    newest.set(`${host}\u0000${slug}`, line);
  }
  return newest;
}

function activeOf(newest: Map<string, LedgerLine>): RitualBlock[] {
  return [...newest.values()].flatMap((line) => {
    const slug = slugOf(line.item);
    return line.type === RITUAL_BLOCKED && slug !== undefined ? [toBlock(line, slug)] : [];
  });
}

/** The blocks of `host`: per ritual the newest block or unblock line about that host decides. */
export function blockedRituals(ledger: readonly LedgerLine[], host: string): RitualBlock[] {
  return activeOf(newestLines(ledger, { host }));
}

/** The block of ritual `slug` on `host`, or undefined when it is not blocked there. */
export function activeBlock(ledger: readonly LedgerLine[], slug: string, host: string): RitualBlock | undefined {
  return activeOf(newestLines(ledger, { host, slug }))[0];
}

/** Every active block of ritual `slug`, one per blocked host. */
export function activeBlocksOf(ledger: readonly LedgerLine[], slug: string): RitualBlock[] {
  return activeOf(newestLines(ledger, { slug }));
}
