/**
 * Answering a held run and starting it again (0.80.0; moved here in 0.152.0): the ONE path both the web app's
 * `POST /api/run/answer` (src/web/action-api.ts) and a question card answered on the phone (src/collie/agent.ts)
 * take. Neither copies it.
 *
 *   1. The checks, before anything is written: the project and the run exist, the run belongs to a ritual, it is
 *      held, every answer is a question of the current hold, and the ritual's machine reads.
 *   2. `darius run answer --project P --who W --json --answer N=TEXT ... [--on HOST] -- <run>`, run and waited for
 *      (all answers or none; each value one argv word through `flagArg`, the run id after `--`).
 *   3. `darius run resume --project P --who W [--on HOST] -- <run>`, started detached by the caller's `resume`,
 *      which waits for its "started run" line (src/web/action-api.ts, spawnWatched).
 *
 * The caller passes the processes in (`HeldAnswerDeps`): the web app passes its own, a test passes fakes. The
 * answers are never rolled back: a refused resume leaves the hold answered, and the person may answer again.
 */

import type { QuestionAnswer } from "../core/answers.ts";
import { hostId, readLedger } from "../core/ledger.ts";
import { listProjects, openProject } from "../core/store.ts";
import { errorMessage } from "../runtime.ts";
import { viewRun } from "./run-due.ts";

/** ssh exits 255 when it cannot connect (src/core/ssh.ts). */
export const SSH_EXIT = 255;

const ITEM_RITUAL = "ritual/";
/** A ritual slug as the web endpoints accept one. */
export const RITUAL_SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

/** The ritual slug of a run's ledger item, or undefined for a run that is not a ritual run. */
export function ritualSlug(item: string): string | undefined {
  if (!item.startsWith(ITEM_RITUAL)) return undefined;
  const slug = item.slice(ITEM_RITUAL.length);
  return RITUAL_SLUG.test(slug) ? slug : undefined;
}

/**
 * One argv word that sets a flag: `--name=value`. The only way a value that came from a request reaches the CLI's
 * argv, so a text that starts with `-` or reads as a flag stays the value of this flag and nothing else.
 */
export function flagArg(name: string, value: string): string {
  return `--${name}=${value}`;
}

/** What a detached `darius run resume` did within the wait: started, still starting, ended without a run, or could not start. */
export type ResumeOutcome = { started: string; host: string } | { pending: true } | { ended: number | null; sentence: string; forwarded: boolean } | { failed: string };

/** The sentence of a resume that ended without a run: the CLI's own, or its exit code. */
export function endedSentence(outcome: { ended: number | null; sentence: string }): string {
  return outcome.sentence === "" ? `darius ended with exit code ${String(outcome.ended)} and no message` : outcome.sentence;
}

/** What the answer path needs from the host. */
export interface HeldAnswerDeps<R extends ResumeOutcome> {
  /** Runs the CLI with `argv` and waits for it (src/web/action-api.ts, runCli). */
  run: (argv: readonly string[]) => Promise<{ code: number; killed?: boolean; error: string }>;
  /** The host the ritual's verbs go to with `--on`, or why they cannot go. `on` is undefined when this host is right. Throws when the ritual cannot be read. */
  targetHost: (project: string, slug: string) => { on: string | undefined } | { failed: string };
  /** Starts `darius run <argv>` detached and waits for its "started run" line. Never throws: a failure is `{ failed }`. */
  resume: (start: { project: string; run: string; slug: string; who: string; host: string; on: string | undefined; argv: string[] }) => Promise<R>;
}

/** One request to answer a held run. `who` goes on the `run.answered` lines and the resume (`web:<name>`, `collie:phone`). */
export interface HeldAnswerRequest {
  project: string;
  run: string;
  answers: readonly QuestionAnswer[];
  who: string;
}

/**
 * What the path did. `refused`: nothing was written (`status` is the web app's HTTP status; `notHeld` is true when
 * the run does not wait for an answer any more, so it was answered elsewhere or ended). `written`: the answers are
 * saved, and `resumed` says what the resume did on `host`.
 */
export type HeldAnswerOutcome<R extends ResumeOutcome> = HeldAnswerRefused | { written: true; host: string; resumed: R };

/** Nothing was written, and why. */
export interface HeldAnswerRefused {
  refused: { status: number; error: string; notHeld: boolean };
}

function refused(status: number, error: string, notHeld = false): HeldAnswerRefused {
  return { refused: { status, error, notHeld } };
}

/** True when the run is in the project's ledger now and does not wait for an answer. */
function isNotHeld(project: string, run: string): boolean {
  try {
    const view = viewRun(readLedger(openProject(project)), run);
    return view.item !== undefined && view.phase !== "held";
  } catch {
    return false;
  }
}

/** Answers a held run and starts it again: the checks, the answers, then the resume. Never throws for a run's own reasons. */
export async function answerHeldRun<R extends ResumeOutcome>(request: HeldAnswerRequest, deps: HeldAnswerDeps<R>): Promise<HeldAnswerOutcome<R>> {
  if (!listProjects().includes(request.project)) return refused(400, `no project ${request.project}`);
  const view = viewRun(readLedger(openProject(request.project)), request.run);
  if (view.item === undefined) return refused(400, `no run ${request.run} in ${request.project}`);
  const slug = ritualSlug(view.item);
  if (slug === undefined) return refused(400, "only a run of a ritual can be resumed");
  if (view.phase !== "held") return refused(409, `run ${request.run} does not wait for your answer (phase: ${view.phase ?? "unknown"})`, true);
  const first = view.holdFrom + 1;
  const last = view.questions.length;
  const stray = request.answers.find((answer) => answer.n < first || answer.n > last);
  if (stray !== undefined) return refused(400, `question ${String(stray.n)} is not a question of the current hold (${String(first)} to ${String(last)})`);
  let host: { on: string | undefined } | { failed: string };
  try {
    host = deps.targetHost(request.project, slug);
  } catch (cause) {
    return refused(500, `the ritual's machine could not be read: ${errorMessage(cause)}`);
  }
  if ("failed" in host) return refused(409, `nothing written: ${host.failed}`);
  const { on } = host;
  const argv = ["run", "answer", flagArg("project", request.project), flagArg("who", request.who), "--json"];
  for (const answer of request.answers) argv.push(flagArg("answer", `${String(answer.n)}=${answer.text}`));
  if (on !== undefined) argv.push(flagArg("on", on));
  argv.push("--", request.run);
  const written = await deps.run(argv);
  // ssh failed or a signal ended the CLI: the host did not answer, which is not the run's refusal.
  if (written.killed === true || (on !== undefined && written.code === SSH_EXIT)) {
    return refused(502, on === undefined ? `darius did not finish: ${written.error}` : `${on} did not answer: ${written.error}`);
  }
  // The CLI refused. When the run stopped waiting in the meantime (answered and resumed elsewhere), say so.
  if (written.code !== 0) return refused(409, written.error, on === undefined && isNotHeld(request.project, request.run));
  const resumeArgv = ["run", "resume", flagArg("project", request.project), flagArg("who", request.who)];
  if (on !== undefined) resumeArgv.push(flagArg("on", on));
  resumeArgv.push("--", request.run);
  const where = on ?? hostId();
  const resumed = await deps.resume({ project: request.project, run: request.run, slug, who: request.who, host: where, on, argv: resumeArgv });
  return { written: true, host: where, resumed };
}
