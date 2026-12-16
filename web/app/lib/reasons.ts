/**
 * The words for the skip reasons and the failure reasons that keys and logins
 * added (0.146.0, docs/keys.md). A skip reason says why a due ritual did not
 * start. It has a short label (lower case, as a sentence needs it) and one plain
 * sentence that says what to do. A failure reason says why a failed run failed
 * and has the sentence only. Pure: tests read the sentences.
 */

interface ReasonWords {
  label: string;
  sentence: string;
}

/** Why a due ritual did not start, from `src/runner/report.ts`. */
export const SKIP_REASONS: ReadonlyMap<string, ReasonWords> = new Map<string, ReasonWords>([
  ["no-key", { label: "no key", sentence: "No key is set for this workspace. Set one in Settings, Keys." }],
  ["key-blocked", { label: "key blocked", sentence: "The key for this workspace is blocked. Open Settings, Keys to see why and fix it." }],
  ["key-unreadable", { label: "key unreadable", sentence: "darius cannot read the key file on this machine. Set the key again in Settings, Keys." }],
  ["budget-used-up", { label: "budget used up", sentence: "The key spent its monthly budget. Raise the budget in Settings, Keys, or wait for the reset day." }],
  ["plan-limit", { label: "plan limit", sentence: "The Claude plan is at its usage limit on this machine. The ritual starts again after the limit resets." }],
  ["no-plan", { label: "no plan login", sentence: "This machine has no Claude plan login. Log in with claude, or run darius login set key." }],
  ["plan-auth", { label: "plan login failed", sentence: "The Claude plan login failed authentication on this machine. Log in with claude, then run darius key unblock plan." }],
  ["no-login", { label: "no login", sentence: "The login order names no login that this harness offers. Set another order in Settings, Keys, or with darius login set." }],
  ["ritual-blocked", { label: "ritual blocked", sentence: "Three runs in a row failed for the same reason, so darius stopped this ritual on this machine. Fix the cause, then run darius ritual unblock." }],
]);

/** Why a failed run failed (0.150.0: every reason the runner names), from `src/runner/failure.ts`. */
export const FAILURE_REASONS: ReadonlyMap<string, string> = new Map<string, string>([
  ["key-rejected", "The provider rejected the key, so the run stopped. Set a new key in Settings, Keys."],
  ["no-credit", "The key has no credit left, so the run stopped. Add credit with the provider, then unblock the key in Settings, Keys."],
  ["plan-limit", "The Claude plan hit its usage limit, so the run stopped. Runs on the plan start again after the limit resets."],
  ["rate-limit", "The provider said there were too many requests, so the run stopped. Nothing is blocked. The next due run tries again."],
  ["spend-limit", "The run stopped at its spend limit. Nothing is blocked. The default is 5 USD for one run. Set max_usd in the profile if the run needs more."],
  // 0.150.0: the other reasons of src/runner/failure.ts. `unknown` has no sentence: it says nothing the run page does not.
  ["no-hand-in", "The harness ended, and the run neither completed nor held. Read the findings of the run to see where it stopped."],
  ["timeout", "darius stopped the run after the run timeout. Raise the timeout of the ritual if the work needs more time."],
  ["auth-failed", "The harness could not log in on this machine. Log in to it there, then start the ritual again."],
  ["box-broken", "The box could not run the harness on this machine. Run darius box check there."],
  ["not-started", "The harness did not start. Check that it is installed on this machine."],
  ["turn-limit", "The run used all its turns before it completed or held. Raise max_turns in the profile if the run needs more."],
  ["harness-error", "The harness ended with an error. Read the findings of the run for what it said."],
]);

/** The sentence of a blocked ritual: why three runs in a row failed, and what ends the block. */
export function blockedSentence(reason: string, command: string): string {
  const why = FAILURE_REASONS.get(reason);
  return `Three runs in a row failed for the same reason (${reason}), so darius stopped this ritual on this machine.${why === undefined ? "" : ` ${why}`} After you fix the cause, run ${command}.`;
}

/** The short label of a skip reason this file words, in lower case; null for any other word. */
export function skipLabel(reason: string): string | null {
  return SKIP_REASONS.get(reason)?.label ?? null;
}

/** The sentence for a skip reason this file words; null for any other word. */
export function skipSentence(reason: string): string | null {
  return SKIP_REASONS.get(reason)?.sentence ?? null;
}

/** The sentence for a failure reason of a failed run; null when the run has none or it is a word this file does not know. */
export function failureSentence(reason: string | null): string | null {
  if (reason === null) return null;
  return FAILURE_REASONS.get(reason) ?? null;
}
