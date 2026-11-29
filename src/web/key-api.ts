/**
 * The write endpoints of the Keys page (docs/keys.md). Each one runs the CLI
 * as an argv list and answers with its sentence:
 *
 *   POST /api/key/set      body { provider, workspace?, label?, key, budget?, resetDay? }
 *   POST /api/key/check    body { provider, workspace? }
 *   POST /api/key/remove   body { provider, workspace? }
 *   POST /api/key/budget   body { provider, workspace?, monthlyUsd, resetDay? }
 *   POST /api/key/unblock  body { provider, workspace? }
 *
 * Answers: 200 { ok: true, message, state?, notes } | 400, 403, 404, 405, 409, 413, 415 { ok: false, error }.
 * `workspace` absent or null means the key for all workspaces.
 *
 * The guards are the finding endpoints': the Origin of the page, JSON, MAX_BODY,
 * a tailnet identity (a request over loopback is refused), a body with no other
 * key, a provider from the known list and a workspace that exists.
 *
 * THE TRUST BOUNDARY. These guards do not stop a process that runs as the
 * operator on this machine: it can reach the page through the machine's own
 * tailnet address and pass as the operator, as it can run `darius key remove`
 * itself. That is the same boundary as every other write endpoint and the CLI.
 * Refusing the machine's own tailnet address would also refuse the operator's
 * own browser on it. A boxed run has no network path to the web app (the box
 * proxy refuses this machine's addresses). An unboxed run (`sandbox = "off"`, or
 * the mask) is stopped only by the gate's text check (src/harness/gate.ts,
 * callsWebWrite), which stops a confused run, not a hostile one.
 *
 * The secret of `set` reaches the CLI on STDIN (`darius key set ... --stdin
 * --json`) and nowhere else: not in argv, not in the environment, not in a
 * file. No reply holds it: every text comes from the CLI's `--json` answer,
 * which never holds a key, and each one is scrubbed of the secret once more.
 * No error text of this module quotes a value of the body. The server logs a
 * path, never a body (src/cli/serve.ts).
 */

import type { JsonValue } from "../core/model.ts";
import { PROVIDER_IDS, isProviderId, provider } from "../core/key-providers.ts";
import { listProjects } from "../core/store.ts";
import { runCli, flagArg, type ActionViewer, type CliRunner } from "./action-api.ts";
import { MAX_BODY, isSameOrigin, type PushApiReply } from "./push-api.ts";

export const KEY_API_PREFIX = "/api/key/";

/** Why a request over loopback cannot change a key: loopback names no person, only this machine. */
export const LOOPBACK_KEY = "changing a key needs a tailnet identity; open the page by its tailnet address, or use darius key on this machine";

const VERBS = ["set", "check", "remove", "budget", "unblock"] as const;
type Verb = (typeof VERBS)[number];

const BODY_KEYS = {
  set: new Set(["provider", "workspace", "label", "key", "budget", "resetDay"]),
  check: new Set(["provider", "workspace"]),
  remove: new Set(["provider", "workspace"]),
  budget: new Set(["provider", "workspace", "monthlyUsd", "resetDay"]),
  unblock: new Set(["provider", "workspace"]),
} as const satisfies Record<Verb, ReadonlySet<string>>;

const LABEL_MAX = 80;
const KEY_MAX = 1000;
const BUDGET_MAX = 1_000_000;

/** A JSON object: the request body, or the `--json` line of the CLI. */
type Body = { readonly [key: string]: JsonValue };

/** What reading one field gave: its value, or the sentence that says what is wrong. */
type Read<T> = { ok: true; value: T } | { ok: false; error: string };

function good<T>(value: T): Read<T> {
  return { ok: true, value };
}

function bad(error: string): Read<never> {
  return { ok: false, error };
}

function isRecord(value: JsonValue | undefined): value is Body {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

function isNumber(value: JsonValue | undefined): value is number {
  return typeof value === "number";
}

function isVerb(word: string): word is Verb {
  return VERBS.some((verb) => verb === word);
}

function fail(status: number, error: string): PushApiReply {
  return { status, body: { ok: false, error } };
}

/** `words` with every copy of `secret` cut out. */
function scrub(words: string, secret: string | undefined): string {
  if (secret === undefined || secret === "") return words;
  return words.replaceAll(secret, "…");
}

/** The words of a JSON value that is a string; empty for any other value. */
function text(value: JsonValue | undefined): string {
  return isText(value) ? value : "";
}

// --- the fields of a body -----------------------------------------------------------------

/** The workspace a request names: a project of this machine, or null for all workspaces. */
function readWorkspace(value: JsonValue | undefined): Read<string | null> {
  if (value === undefined || value === null) return good(null);
  if (!isText(value) || !listProjects().includes(value)) return bad("workspace must name a workspace of this machine, or be left out for all workspaces");
  return good(value);
}

function scopeArgv(workspace: string | null): string {
  return workspace === null ? "--global" : flagArg("workspace", workspace);
}

/** A US dollar amount as the CLI reads it: digits with at most two decimals. */
function readUsd(value: JsonValue | undefined, what: string): Read<string> {
  if (!isNumber(value) || !Number.isFinite(value) || value < 0 || value > BUDGET_MAX) return bad(`${what} must be a number of US dollars from 0 to ${String(BUDGET_MAX)}`);
  return good(String(Math.round(value * 100) / 100));
}

function readOptionalUsd(value: JsonValue | undefined): Read<string | undefined> {
  if (value === undefined || value === null) return good(undefined);
  return readUsd(value, "the budget");
}

function readResetDay(value: JsonValue | undefined): Read<string | undefined> {
  if (value === undefined || value === null) return good(undefined);
  if (!isNumber(value) || !Number.isInteger(value) || value < 1 || value > 28) return bad("the reset day must be a whole number from 1 to 28");
  return good(String(value));
}

function readLabel(value: JsonValue | undefined): Read<string | undefined> {
  if (value === undefined || value === null) return good(undefined);
  if (!isText(value) || [...value].length > LABEL_MAX || /\p{Cc}/u.test(value)) return bad(`the label is one line of plain text, at most ${String(LABEL_MAX)} characters`);
  const label = value.trim();
  return good(label === "" ? undefined : label);
}

function readSecret(value: JsonValue | undefined): Read<string> {
  if (!isText(value)) return bad("send the key as text");
  const secret = value.trim();
  if (secret === "") return bad("the key is empty");
  if (secret.length > KEY_MAX || /[\p{Cc}\s]/u.test(secret)) return bad("that is not a key: a key is one word with no blank or line break in it");
  return good(secret);
}

// --- the plan ------------------------------------------------------------------------------

/** What a request asks the CLI to do: its argv, the stdin it gets, and the secret to scrub from every reply. */
interface Plan {
  argv: string[];
  input?: string;
  secret?: string;
}

function planSet(providerId: string, workspace: string | null, body: Body): Read<Plan> {
  const secret = readSecret(body.key);
  if (!secret.ok) return secret;
  const label = readLabel(body.label);
  if (!label.ok) return label;
  const budget = readOptionalUsd(body.budget);
  if (!budget.ok) return budget;
  const resetDay = readResetDay(body.resetDay);
  if (!resetDay.ok) return resetDay;
  if (resetDay.value !== undefined && budget.value === undefined) return bad("set a budget to set a reset day");
  const argv = ["key", "set", providerId, scopeArgv(workspace), "--stdin", "--json"];
  if (label.value !== undefined) argv.push(flagArg("label", label.value));
  if (budget.value !== undefined) argv.push(flagArg("budget", budget.value));
  if (resetDay.value !== undefined) argv.push(flagArg("reset-day", resetDay.value));
  return good({ argv, input: `${secret.value}\n`, secret: secret.value });
}

function planBudget(providerId: string, workspace: string | null, body: Body): Read<Plan> {
  const amount = readUsd(body.monthlyUsd, "the budget");
  if (!amount.ok) return amount;
  const resetDay = readResetDay(body.resetDay);
  if (!resetDay.ok) return resetDay;
  const argv = ["key", "budget", providerId, amount.value, scopeArgv(workspace), "--json"];
  if (resetDay.value !== undefined) argv.push(flagArg("reset-day", resetDay.value));
  return good({ argv });
}

function plan(verb: Verb, providerId: string, workspace: string | null, body: Body): Read<Plan> {
  if (verb === "set") return planSet(providerId, workspace, body);
  if (verb === "budget") return planBudget(providerId, workspace, body);
  if (verb === "check") return good({ argv: ["key", "check", providerId, scopeArgv(workspace), "--live", "--json"] });
  return good({ argv: ["key", verb, providerId, scopeArgv(workspace), "--json"] });
}

// --- the answer ----------------------------------------------------------------------------

/** The `--json` line of the CLI, or null when its stdout holds none. */
function readAnswer(stdout: string | undefined): Body | null {
  for (const line of (stdout ?? "").split("\n").toReversed()) {
    if (!line.startsWith("{")) continue;
    try {
      const parsed: JsonValue = JSON.parse(line);
      if (isRecord(parsed)) return parsed;
    } catch {
      // Not the answer: look at the line above.
    }
  }
  return null;
}

/** One checked key of the CLI's answer as a sentence: "accepted, credit unknown. HTTP 200." */
function checkSentence(check: JsonValue | undefined): { sentence: string; state: string } | null {
  if (!isRecord(check)) return null;
  const words = text(check.words) || text(check.state);
  const detail = text(check.detail);
  return { sentence: detail === "" ? `${words}.` : `${words}. ${detail}`, state: text(check.state) };
}

function notesOf(answer: Body): string[] {
  const { notes } = answer;
  return Array.isArray(notes) ? notes.filter(isText) : [];
}

function scopeWords(workspace: string | null): string {
  return workspace === null ? "all workspaces" : `the workspace ${workspace}`;
}

/** What a CLI answer says to the page: one sentence, the state when a check ran, and the notes of the CLI. */
interface Said {
  message: string;
  state?: string;
  notes: string[];
}

/** The sentence for a CLI answer that came back. */
function say(verb: Verb, label: string, workspace: string | null, answer: Body): Said {
  const notes = notesOf(answer);
  const where = scopeWords(workspace);
  if (verb === "set") {
    const checked = checkSentence(answer.check);
    const stored = `The ${label} key is stored for ${where}.`;
    if (checked === null) return { message: `${stored} It was not checked.`, state: "not-checked", notes };
    return { message: `${stored} The check: ${checked.sentence}`, state: checked.state, notes };
  }
  if (verb === "check") {
    const [first] = Array.isArray(answer.keys) ? answer.keys : [];
    const checked = checkSentence(first);
    if (checked === null) return { message: `The ${label} key for ${where} was not checked.`, state: "not-checked", notes };
    return { message: `The ${label} key for ${where}: ${checked.sentence}`, state: checked.state, notes };
  }
  if (verb === "remove") return { message: `The ${label} key for ${where} is removed from this machine.`, notes };
  if (verb === "budget") {
    const monthly = isNumber(answer.monthly_usd) ? answer.monthly_usd : 0;
    return { message: monthly === 0 ? `The ${label} key for ${where} has no budget now.` : `The ${label} key for ${where} may spend ${String(monthly)} USD a month.`, notes };
  }
  return { message: answer.was_blocked === true ? `The ${label} key for ${where} is unblocked.` : `The ${label} key for ${where} was not blocked.`, notes };
}

interface KeyRequest {
  method: string;
  path: string;
  headers: Headers;
  body: string;
}

/** The body of a request that passed the shared guards, or the reply that refuses it. */
function guardedBody(request: KeyRequest, verb: Verb, viewer: ActionViewer): Read<Body> | { reply: PushApiReply } {
  if (request.method !== "POST") return { reply: fail(405, "POST only") };
  if (viewer.local === true) return { reply: fail(403, LOOPBACK_KEY) };
  if (!isSameOrigin(request.headers, process.env.DARIUS_WEB_URL?.trim())) return { reply: fail(403, "the request must come from the darius page") };
  if (!(request.headers.get("content-type") ?? "").startsWith("application/json")) return { reply: fail(415, "send JSON") };
  if (request.body.length > MAX_BODY) return { reply: fail(413, "too large") };
  let parsed: JsonValue;
  try {
    parsed = JSON.parse(request.body);
  } catch {
    return { reply: fail(400, "not valid JSON") };
  }
  if (!isRecord(parsed)) return { reply: fail(400, "send a JSON object") };
  const allowed: ReadonlySet<string> = BODY_KEYS[verb];
  const extra = Object.keys(parsed).find((name) => !allowed.has(name));
  if (extra !== undefined) return { reply: fail(400, `unknown field ${extra.slice(0, 40)}`) };
  return good(parsed);
}

/** One request under KEY_API_PREFIX, already past the access check. `run` is the CLI; tests stub it. */
export async function keyApi(request: KeyRequest, viewer: ActionViewer, run: CliRunner = runCli): Promise<PushApiReply> {
  const verb = request.path.slice(KEY_API_PREFIX.length);
  if (!request.path.startsWith(KEY_API_PREFIX) || !isVerb(verb)) return fail(404, "no such endpoint");
  const guarded = guardedBody(request, verb, viewer);
  if ("reply" in guarded) return guarded.reply;
  if (!guarded.ok) return fail(400, guarded.error);
  const body = guarded.value;
  const providerId = body.provider;
  if (!isText(providerId) || !isProviderId(providerId)) return fail(400, `provider must be one of ${PROVIDER_IDS.join(", ")}`);
  const workspace = readWorkspace(body.workspace);
  if (!workspace.ok) return fail(400, workspace.error);
  const planned = plan(verb, providerId, workspace.value, body);
  if (!planned.ok) return fail(400, planned.error);
  const { argv, input, secret } = planned.value;
  const answer = await run(argv, input);
  const json = readAnswer(answer.stdout);
  // A check or a set that finds a bad key exits 1 and still says so in its JSON: that is an answer. A refusal has an `error`.
  if (json === null || json.error !== undefined) {
    const reason = (json === null ? "" : text(json.error)) || answer.error;
    return fail(409, scrub(reason === "" ? "the command failed" : reason, secret));
  }
  const said = say(verb, provider(providerId).label, workspace.value, json);
  const message = scrub(said.message, secret);
  const notes = said.notes.map((note) => scrub(note, secret));
  return { status: 200, body: said.state === undefined ? { ok: true, message, notes } : { ok: true, message, state: said.state, notes } };
}
