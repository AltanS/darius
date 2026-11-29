/**
 * Three equal failures in a row block the ritual (0.150.0, docs/concept.md, "Three equal
 * failures block the ritual"). In November about a third of the runs failed, most of them for the
 * same reason day after day, and each failure cost a model session.
 *
 * After the runner wrote a failed `run.completed` with a `reason` (src/runner/failure.ts), it looks
 * at the last three runs of that ritual that THIS host started (follow-ups are a person's and do
 * not count). When all three failed with the same ritual-level reason, it writes `ritual.blocked`
 * and lights one candle, under the project lock, and sends the notice at once. A run counts only
 * when its own `run.completed` line carries a `reason`: a run a model failed by itself, a run
 * from before 0.150.0 and a run that completed break the streak. Runs before the newest
 * `ritual.blocked` or `ritual.unblocked` of this host never count.
 *
 * The block is a skip (`ritual-blocked`, src/runner/run-due.ts) and ends with
 * `darius ritual unblock` (src/cli/ritual-block.ts). It applies on the host that wrote it.
 */

import { flushAlerts } from "../core/alerts.ts";
import { candleLitLine } from "../core/candle-light.ts";
import { appendLines, readLedger, type LedgerLineInput } from "../core/ledger.ts";
import { maskSecrets } from "../core/mask-secrets.ts";
import type { JsonValue, LedgerLine } from "../core/model.ts";
import { clean, TEXT_LIMITS } from "../core/result.ts";
import { activeBlock, BLOCK_AFTER, blockCandleKey, blockHostOf, RITUAL_BLOCKED, RITUAL_UNBLOCKED, unblockCommand } from "../core/ritual-block.ts";
import { itemRef, type Project } from "../core/store.ts";
import { errorMessage } from "../runtime.ts";
import { isRitualLevel, isRunReason, REASON_WORDS, type RunReason } from "./failure.ts";

function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

/** The three runs that would block, oldest first, and the reason they share. */
export interface BlockCandidate {
  reason: RunReason;
  runs: { run: string; startedAt: string }[];
}

/**
 * Whether the ledger holds a block now for ritual `slug` on `host`: its last three runs that `host`
 * started, since the newest block or unblock line of that host, all failed with the same
 * ritual-level `reason` of their own. Pure.
 */
export function blockCheck(ledger: readonly LedgerLine[], slug: string, host: string): BlockCandidate | undefined {
  const ref = itemRef("ritual", slug);
  const since = ledger.findLastIndex((line) => line.item === ref && blockHostOf(line) === host && (line.type === RITUAL_UNBLOCKED || line.type === RITUAL_BLOCKED));
  const starts = ledger.filter((line, index) => index > since && line.item === ref && line.host === host && line.type === "run.started" && !isText(line.follow_up_of) && isText(line.run));
  const lastThree = starts.slice(-BLOCK_AFTER);
  if (lastThree.length < BLOCK_AFTER) return undefined;
  const reasons = lastThree.map((start): RunReason | undefined => {
    const completed = ledger.findLast((line) => line.run === start.run && line.type === "run.completed");
    if (completed === undefined || completed.outcome !== "failed") return undefined;
    return isRunReason(completed.reason) ? completed.reason : undefined;
  });
  const [first] = reasons;
  if (first === undefined || !isRitualLevel(first) || reasons.some((reason) => reason !== first)) return undefined;
  return { reason: first, runs: lastThree.map((start) => ({ run: isText(start.run) ? start.run : "", startedAt: start.at })) };
}

/** The candle body: the reason in plain words, the three runs with their start times, and the two commands. */
function blockBody(input: { project: string; slug: string; title: string; host: string; candidate: BlockCandidate }): string {
  const { project, slug, title, host, candidate } = input;
  const newest = candidate.runs.at(-1)?.run ?? "";
  const lines = [
    "## Blocked after 3 equal failures",
    "",
    `darius stopped the ritual ${title} (${slug}) on ${host}. Its last ${String(BLOCK_AFTER)} runs there failed for the same reason: ${candidate.reason}.`,
    "",
    REASON_WORDS[candidate.reason],
    "",
    "The runs, oldest first:",
    ...candidate.runs.map((one) => `- ${one.run}, started ${one.startedAt}`),
    "",
    `Read the newest run: darius run show ${newest} --project ${project}`,
    `After you fix the cause, start the ritual again: ${unblockCommand(slug, project)}`,
  ];
  return `${clean(maskSecrets(lines.join("\n")), Number.MAX_SAFE_INTEGER, true)}\n`;
}

/** What the runner did after a failed run. */
export interface BlockOutcome {
  blocked?: { reason: RunReason; runs: string[] };
}

/**
 * Called after a failed run with a reason. Under the project lock it reads the ledger again; when three
 * equal ritual-level failures make a block it writes `ritual.blocked` and lights the candle in one
 * append. The candle is lit once per block and host, by key `ritual-blocked:<host>:<slug>` (a long slug is
 * shortened, never refused: a block always has its candle). The notice is sent by `sendBlockNotice`, once the run's
 * sandbox has closed, so the box lock is not held during a network call.
 */
export function blockAfterFailure(project: Project, input: { slug: string; title: string; host: string; who: string }): BlockOutcome {
  const { slug, title, host, who } = input;
  const key = blockCandleKey(host, slug);
  return project.withLock((): BlockOutcome => {
    const ledger = readLedger(project);
    if (activeBlock(ledger, slug, host) !== undefined) return {};
    const candidate = blockCheck(ledger, slug, host);
    if (candidate === undefined) return {};
    const runs = candidate.runs.map((one) => one.run);
    const blocked: LedgerLineInput = { who, type: RITUAL_BLOCKED, item: itemRef("ritual", slug), reason: candidate.reason, runs };
    const candle = candleLitLine(project, {
      who,
      key,
      title: clean(maskSecrets(`${title}: blocked after ${String(BLOCK_AFTER)} equal failures`), TEXT_LIMITS.title),
      severity: "high",
      source: key,
      target: slug,
      body: blockBody({ project: project.name, slug, title, host, candidate }),
    });
    appendLines(project, [blocked, candle]);
    return { blocked: { reason: candidate.reason, runs } };
  });
}

/** Sends the notice of a block at once. Returns one line for the report when it could not go out; never throws. */
export async function sendBlockNotice(project: Project): Promise<string | undefined> {
  try {
    const failed = (await flushAlerts({ projects: [project.name] }))?.failed ?? [];
    return failed.length === 0 ? undefined : `the notice of the block did not go out: ${failed.join("; ")}`;
  } catch (cause) {
    return `the notice of the block did not go out: ${errorMessage(cause)}`;
  }
}
