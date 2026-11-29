/**
 * The write endpoints of the login default (0.147.0, docs/keys.md, "The web API").
 * Each one runs the CLI as an argv list and answers with its sentence:
 *
 *   POST /api/login/set    body { order: ["plan", "key"], workspace? }
 *   POST /api/login/unset  body { workspace? }
 *
 * Answers: 200 { ok: true, message } | 400, 403, 404, 405, 409, 413, 415 { ok: false, error }.
 * `workspace` absent or null means the default for all workspaces.
 *
 * The guards are the key endpoints' (src/web/key-api.ts): POST, a tailnet identity (a
 * request over loopback is refused), the Origin of the page, JSON, MAX_BODY, a body with
 * no other field, an order of known distinct sources and a workspace that exists. The
 * same trust boundary holds: a process that runs as the operator on this machine can
 * pass, as it can run `darius login set` itself, and the run gate's text check
 * (src/harness/gate.ts, callsWebWrite) stops a confused unboxed run.
 */

import { loginOrderProblem, type JsonValue } from "../core/model.ts";
import { listProjects } from "../core/store.ts";
import { flagArg, runCli, type ActionViewer, type CliRunner } from "./action-api.ts";
import { MAX_BODY, isSameOrigin, type PushApiReply } from "./push-api.ts";

export const LOGIN_API_PREFIX = "/api/login/";

/** Why a request over loopback cannot change the login default: loopback names no person. */
export const LOOPBACK_LOGIN = "changing the login default needs a tailnet identity; open the page by its tailnet address, or use darius login on this machine";

const VERBS = ["set", "unset"] as const;
type Verb = (typeof VERBS)[number];

const BODY_KEYS = {
  set: new Set(["order", "workspace"]),
  unset: new Set(["workspace"]),
} as const satisfies Record<Verb, ReadonlySet<string>>;

type Body = { readonly [key: string]: JsonValue };

function isRecord(value: JsonValue | undefined): value is Body {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

function isTextList(value: JsonValue | undefined): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => isText(entry));
}

function isVerb(word: string): word is Verb {
  return VERBS.some((verb) => verb === word);
}

function fail(status: number, error: string): PushApiReply {
  return { status, body: { ok: false, error } };
}

interface LoginRequest {
  method: string;
  path: string;
  headers: Headers;
  body: string;
}

/** The body of a request that passed the shared guards, or the reply that refuses it. */
function guardedBody(request: LoginRequest, verb: Verb, viewer: ActionViewer): { body: Body } | { reply: PushApiReply } {
  if (request.method !== "POST") return { reply: fail(405, "POST only") };
  if (viewer.local === true) return { reply: fail(403, LOOPBACK_LOGIN) };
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
  return { body: parsed };
}

/** The workspace a request names: a project of this machine, or null for all workspaces. Undefined: not valid. */
function readWorkspace(value: JsonValue | undefined): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (!isText(value) || !listProjects().includes(value)) return undefined;
  return value;
}

/** The argv for one request, or the sentence that says what is wrong with the body. */
function plan(verb: Verb, body: Body, workspace: string | null): { argv: string[] } | { error: string } {
  const scope = workspace === null ? [] : [flagArg("workspace", workspace)];
  if (verb === "unset") return { argv: ["login", "unset", ...scope, "--json"] };
  const { order } = body;
  if (!isTextList(order)) return { error: 'order must be a list of login sources, such as ["plan", "key"]' };
  const problem = loginOrderProblem(order);
  if (problem !== undefined) return { error: `order is not a login order: ${problem}` };
  return { argv: ["login", "set", order.join(","), ...scope, "--json"] };
}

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

/** One request under LOGIN_API_PREFIX, already past the access check. `run` is the CLI; tests stub it. */
export async function loginApi(request: LoginRequest, viewer: ActionViewer, run: CliRunner = runCli): Promise<PushApiReply> {
  const verb = request.path.slice(LOGIN_API_PREFIX.length);
  if (!request.path.startsWith(LOGIN_API_PREFIX) || !isVerb(verb)) return fail(404, "no such endpoint");
  const guarded = guardedBody(request, verb, viewer);
  if ("reply" in guarded) return guarded.reply;
  const workspace = readWorkspace(guarded.body.workspace);
  if (workspace === undefined) return fail(400, "workspace must name a workspace of this machine, or be left out for all workspaces");
  const planned = plan(verb, guarded.body, workspace);
  if ("error" in planned) return fail(400, planned.error);
  const answer = await run(planned.argv);
  const json = readAnswer(answer.stdout);
  if (json === null || json.ok !== true) {
    const said = json !== null && isText(json.error) ? json.error : "";
    const reason = said || answer.error;
    return fail(409, reason === "" ? "the command failed" : reason);
  }
  return { status: 200, body: { ok: true, message: isText(json.message) ? json.message : "The login default is changed." } };
}
