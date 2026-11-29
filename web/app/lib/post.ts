/**
 * The one way the page writes to darius: a JSON POST to a same-origin path
 * (the server checks the Origin header, so nothing here sets one). The
 * answer is `{ ok: true, ... }` or `{ ok: false, error }`; a network error and
 * an answer that is not JSON both come back as `ok: false` with a plain
 * sentence, so a caller never needs a try block. The body can hold a secret
 * (the key pair), so nothing here logs it or puts it in an error text.
 *
 * Actions fail fast and nothing is queued. While the connection store says
 * lost, a POST is not sent at all; a real POST gets 20 s. Both, and a network
 * failure, answer "No connection. Nothing was sent." A failure also marks the
 * connection lost (lib/connection.ts), so the strip shows.
 */

import { connectionNow, markSendFailed } from "./connection.ts";

export interface PostOk {
  ok: true;
  status: number;
  /** `started` of a run request. */
  started: boolean;
  /** `count` of a bucket check; null when the answer has none. */
  count: number | null;
  /** `run` of a follow-up start (0.69.0): the new run; null when the answer has none. */
  run: string | null;
  /** `host` of a follow-up start: where the run started. */
  host: string | null;
  /** `message` of an answer that is ok but not done yet, such as a follow-up still starting. */
  message: string | null;
  /** `runNow.error` of an acknowledgement (0.80.0): the answer is saved, the run did not start. Null when the answer has none. */
  runNowError: string | null;
  /** `resumed` of an answer to a held run (0.80.0): the run went on. */
  resumed: boolean;
  /** `resume.error` of an answer to a held run: the answers are saved, the resume was refused. Null when the answer has none. */
  resumeError: string | null;
  /** `id` of a start reply: the registry entry that `GET /api/pending?ids=` follows. Null when the answer has none. */
  id: string | null;
  /** `at` of a start reply: when the start was asked, an ISO time. */
  at: string | null;
  /** `pending` of a start reply: the host has not confirmed the start yet. */
  pending: boolean;
  /** `state` of a key reply (0.146.0): the state the check found (`accepted`, `rejected`, `no-credit`, `unreachable`); null when the answer has none. */
  state: string | null;
}

export interface PostFailed {
  ok: false;
  /** The HTTP status; 0 when the request never got an answer. */
  status: number;
  error: string;
  /** `retryAt` of a check inside its cooldown (409): an ISO time. */
  retryAt?: string;
  /** `lastCheckedAt` of a check inside its cooldown (409): an ISO time. */
  lastCheckedAt?: string;
}

export type PostResult = PostOk | PostFailed;

/** What the endpoints take as a body: JSON values only. */
export type PostBody = {
  readonly [key: string]:
    | string
    | number
    | boolean
    | null
    | readonly number[]
    | readonly string[]
    | { readonly [key: string]: string | number | boolean | null }
    | readonly { readonly [key: string]: string | number | boolean | null }[];
};

type Scalar = string | number | boolean | null;

function failed(status: number, error: string): PostFailed {
  return { ok: false, status, error };
}

/** Read an answer: the endpoints send one JSON object, anything else is a failure. */
function parse(status: number, text: string): PostResult {
  let reply: Map<string, Scalar | { readonly [key: string]: Scalar }>;
  try {
    reply = new Map(Object.entries(Object(JSON.parse(text))));
  } catch {
    return failed(status, `The machine answered ${status} with text that is not JSON.`);
  }
  const error = reply.get("error");
  const textOf = (key: string): string | null => {
    const value = reply.get(key);
    return value === undefined || value === null || value === "" ? null : String(value);
  };
  if (reply.get("ok") !== true) {
    const refusal = failed(status, error === undefined || error === null || error === "" ? `The machine answered ${status}.` : String(error));
    const retryAt = textOf("retryAt");
    const lastCheckedAt = textOf("lastCheckedAt");
    if (retryAt !== null) refusal.retryAt = retryAt;
    if (lastCheckedAt !== null) refusal.lastCheckedAt = lastCheckedAt;
    return refusal;
  }
  const count = reply.get("count");
  const nestedError: Scalar | undefined = new Map<string, Scalar>(Object.entries(Object(reply.get("runNow")))).get("error");
  const resumeError: Scalar | undefined = new Map<string, Scalar>(Object.entries(Object(reply.get("resume")))).get("error");
  return {
    ok: true,
    status,
    started: reply.get("started") === true,
    count: count === undefined || count === null || !Number.isInteger(count) ? null : Number(count),
    run: textOf("run"),
    host: textOf("host"),
    message: textOf("message"),
    resumed: reply.get("resumed") === true,
    resumeError: resumeError === undefined || resumeError === null || resumeError === "" ? null : String(resumeError),
    runNowError: nestedError === undefined || nestedError === null || nestedError === "" ? null : String(nestedError),
    id: textOf("id"),
    at: textOf("at"),
    pending: reply.get("pending") === true,
    state: textOf("state"),
  };
}

/** How long a POST may take before it counts as no connection. */
export const POST_DEADLINE_MS = 20_000;

export const NOT_SENT = "No connection. Nothing was sent.";

/** POST `body` as JSON to `path` on this origin. */
export async function postJson(path: string, body: PostBody): Promise<PostResult> {
  if (connectionNow().lost) return failed(0, NOT_SENT);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), POST_DEADLINE_MS);
  let response: Response;
  try {
    response = await fetch(path, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body), signal: abort.signal });
  } catch {
    markSendFailed();
    return failed(0, NOT_SENT);
  } finally {
    clearTimeout(timer);
  }
  let text: string;
  try {
    text = await response.text();
  } catch {
    return failed(response.status, `The machine answered ${response.status}, but the answer could not be read.`);
  }
  return parse(response.status, text);
}
