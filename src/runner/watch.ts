/**
 * The runner's half of watch (0.148.0, src/surface/watch.ts): start a viewer in an hc terminal next
 * to a headless run, and settle what it said after the run. It is the one place that decides which
 * transcript the viewer follows.
 *
 * `beginWatch` runs before the harness spawns and returns at once with a promise that never rejects
 * and never takes longer than the hc limit; the harness spawn does not wait for it. `endWatch` runs
 * after the harness exited: it logs one `run.log` line and returns one `watch-fallback` warning when
 * the viewer did not start, and logs one line when the harness's session id is not the one darius
 * passed. Neither ever fails a run.
 */

import { join } from "node:path";

import { appendRunLog } from "../core/sandbox.ts";
import { errorMessage } from "../runtime.ts";
import type { HarnessAdapter } from "../harness/contract.ts";
import type { ChildEnv } from "../surface/headless.ts";
import { hcTarget, type HcTarget } from "../surface/hc-rpc.ts";
import { fileSize } from "../surface/watch-view.ts";
import { startWatchTerminal, writeWatchInfo, type WatchInfo, type WatchPlan, type WatchStart } from "../surface/watch.ts";
import { dariusBin } from "./launch.ts";

/** What `beginWatch` needs to know about one launch. */
export interface WatchLaunch {
  harness: HarnessAdapter;
  project: string;
  slug: string;
  run: string;
  /** The run's work dir: the viewer's cwd and the base of the transcript path. */
  cwd: string;
  runDir: string;
  /** The run's environment: only the store dirs go to the viewer. */
  env: ChildEnv;
  timeoutMs: number;
  login: { kind: "plan" } | { kind: "key"; fingerprint: string };
  /** The session of this launch: the new id darius passed, or the one a resume goes on with. Absent: no transcript is followed. */
  sessionId: string | undefined;
  /** The run is in the box: its home and config dir are the fixed ones. */
  isBox: boolean;
  /** The profile's model, for a viewer's subtitle (the Collie agent shows it). */
  model?: string | undefined;
  /** The launch goes on with a held run: the viewer must not show the lines of the earlier launches. */
  isResume?: boolean;
  target?: HcTarget;
  dariusBin?: string;
  limitMs?: number;
}

/** A viewer being started. `start` never rejects. */
export interface Watching {
  start: Promise<WatchStart>;
}

/**
 * The transcript path of this launch, or undefined when darius cannot know it, and the offset to
 * start from: a resumed session appends to its file, so the viewer starts at the end of what is there.
 */
function transcriptOf(launch: WatchLaunch): { file: string; offset: number } | undefined {
  if (launch.sessionId === undefined) return undefined;
  const file = launch.harness.sessionFile({ workDir: launch.cwd, sessionId: launch.sessionId, isBox: launch.isBox });
  return file === undefined ? undefined : { file, offset: fileSize(file) };
}

/**
 * Writes `watch-run.json` in the run dir (0.149.0: also for a run only the Collie agent follows): the
 * run's timeout, login, model, work dir and transcript, which a viewer or the agent cannot read from the
 * ledger. Throws when the file cannot be written; `beginWatch` catches that. Returns the transcript.
 */
export function recordRunInfo(launch: WatchLaunch): { file: string; offset: number } | undefined {
  const transcript = transcriptOf(launch);
  const info: WatchInfo = { timeoutMs: launch.timeoutMs, login: launch.login, cwd: launch.cwd };
  if (launch.model !== undefined) info.model = launch.model;
  if (transcript !== undefined) info.transcript = transcript;
  if (launch.isResume === true) info.offsets = { log: fileSize(join(launch.runDir, "run.log")), gate: fileSize(join(launch.runDir, "gate.jsonl")) };
  writeWatchInfo(launch.runDir, info);
  return transcript;
}

/** Starts the viewer. Never throws; any failure is in the answer of `start`. */
export function beginWatch(launch: WatchLaunch): Watching {
  try {
    const transcript = recordRunInfo(launch);
    const plan: WatchPlan = {
      target: launch.target ?? hcTarget(),
      dariusBin: launch.dariusBin ?? dariusBin(),
      project: launch.project,
      slug: launch.slug,
      run: launch.run,
      cwd: launch.cwd,
      runDir: launch.runDir,
      env: launch.env,
      sessionFile: transcript?.file,
    };
    if (launch.limitMs !== undefined) plan.limitMs = launch.limitMs;
    return { start: startWatchTerminal(plan) };
  } catch (cause) {
    return { start: Promise.resolve({ isStarted: false, why: errorMessage(cause) }) };
  }
}

/** Writes one `run.log` line when the result's session id is not the one darius passed; a viewer or the agent may then follow another transcript. Never fails a run. */
export function noteSession(input: { runDir: string; passed: string | undefined; reported: string | undefined }): void {
  if (input.passed === undefined || input.reported === undefined || input.reported === input.passed) return;
  appendRunLog(input.runDir, `watch: the result's session_id ${input.reported} is not the session id darius passed (${input.passed}); the viewer may follow another transcript`);
}

/**
 * Settles the viewer after the harness exited: waits for the answer the limit still allows, logs it,
 * and returns the warning for the batch report, or undefined when all went well. `reported` is the
 * session id the result carries; it should be the one darius passed.
 */
export async function endWatch(watching: Watching, input: { runDir: string; passed: string | undefined; reported: string | undefined }): Promise<string | undefined> {
  const started = await watching.start;
  noteSession(input);
  if (started.isStarted) return undefined;
  appendRunLog(input.runDir, `watch: no viewer started: ${started.why}`);
  return `watch-fallback: no viewer in hc: ${started.why}; the run went on without one`;
}
