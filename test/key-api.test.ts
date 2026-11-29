/**
 * `POST /api/key/...` (src/web/key-api.ts, docs/keys.md): the guards it shares with the other writes,
 * the argv it builds, the secret on stdin and nowhere else, the refusals before anything is spawned,
 * the sentences it answers with, and that no reply ever holds the key. The CLI is a stub except in
 * the last tests, which run the real CLI against a sandbox store for the verbs that make no network
 * request. Every key here is a fake built at run time.
 *
 * SAFETY: the state and config dirs are `mkdtemp` dirs, and no test reaches a provider.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { webcrypto } from "node:crypto";

const sandbox = mkdtempSync(join(tmpdir(), "darius-key-api-test-"));
process.env.DARIUS_CONFIG_DIR = join(sandbox, "config");
process.env.DARIUS_STATE_DIR = join(sandbox, "state");
delete process.env.DARIUS_WEB_URL;
delete process.env.DARIUS_RUN;
delete process.env.DARIUS_RUN_POLICY;
mkdirSync(process.env.DARIUS_CONFIG_DIR, { recursive: true });
writeFileSync(join(process.env.DARIUS_CONFIG_DIR, "config.toml"), 'host = "host-a"\n');

const { GLOBAL_SCOPE, listKeys, setKey, workspaceScope } = await import("../src/core/keys.ts");
const { openProject } = await import("../src/core/store.ts");
const { runCli } = await import("../src/web/action-api.ts");
const { KEY_API_PREFIX, LOOPBACK_KEY, keyApi } = await import("../src/web/key-api.ts");
const { WEB_WRITE_CHECK } = await import("./helpers/web-write-paths.ts");

import type { JsonValue } from "../src/core/model.ts";
import type { CliAnswer, CliRunner } from "../src/web/action-api.ts";
import type { PushApiReply } from "../src/web/push-api.ts";

// Two projects, so a workspace key can name one.
openProject("shop-a", { create: true });
openProject("shop-b", { create: true });

function fakeKey(): string {
  return `sk-ant-test-${Buffer.from(webcrypto.getRandomValues(new Uint8Array(18))).toString("hex")}`;
}

function post(verb: string, body: JsonValue, overrides: { path?: string; method?: string; headers?: Record<string, string> } = {}) {
  return {
    method: overrides.method ?? "POST",
    path: overrides.path ?? `${KEY_API_PREFIX}${verb}`,
    headers: new Headers({ origin: "http://127.0.0.1:4747", host: "127.0.0.1:4747", "content-type": "application/json", ...overrides.headers }),
    body: JSON.stringify(body),
  };
}

const PERSON = { who: "owner on phone" };

interface Call {
  argv: readonly string[];
  input: string | undefined;
}

/** A CLI that records what it was given and answers with `stdout` and `code`. */
function stub(stdout: string, code = 0, error = "") {
  const calls: Call[] = [];
  const run: CliRunner = (argv, input) => {
    calls.push({ argv, input });
    const answer: CliAnswer = { code, error, stdout };
    return Promise.resolve(answer);
  };
  return { run, calls };
}

type Record = { readonly [key: string]: JsonValue };

function isRecord(value: JsonValue): value is Record {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function bodyOf(reply: PushApiReply): Record {
  assert.ok(isRecord(reply.body), "the reply is a JSON object");
  return reply.body;
}

const CHECKED = JSON.stringify({ ok: true, host: "host-a", provider: "anthropic", scope: "global", fingerprint: "a1b2c3d4e5f6", notes: [], check: { state: "accepted", words: "accepted, credit unknown", detail: "HTTP 200." } });

test("the paths the page posts to are in the gate's list of web write paths", () => {
  for (const verb of ["set", "check", "remove", "budget", "unblock"]) assert.ok(WEB_WRITE_CHECK(`${KEY_API_PREFIX}${verb}`), verb);
});

test("set: the key goes to the CLI on stdin, never in argv, and the reply says the check without the key", async () => {
  const secret = fakeKey();
  const cli = stub(CHECKED);
  const reply = await keyApi(post("set", { provider: "anthropic", key: secret, label: "team account", budget: 200, resetDay: 15 }), PERSON, cli.run);
  assert.equal(reply.status, 200);
  assert.deepEqual(cli.calls.map((call) => call.argv), [["key", "set", "anthropic", "--global", "--stdin", "--json", "--label=team account", "--budget=200", "--reset-day=15"]]);
  assert.equal(cli.calls[0]?.input, `${secret}\n`, "the key is the stdin of the CLI");
  for (const word of cli.calls[0]?.argv ?? []) assert.equal(word.includes(secret), false, "no argv word holds the key");
  const body = bodyOf(reply);
  assert.equal(body.ok, true);
  assert.equal(body.message, "The Anthropic key is stored for all workspaces. The check: accepted, credit unknown. HTTP 200.");
  assert.equal(body.state, "accepted");
  assert.equal(JSON.stringify(reply).includes(secret), false, "the reply never holds the key");
});

test("set for a workspace names it with --workspace= and says so in the sentence", async () => {
  const cli = stub(CHECKED);
  const reply = await keyApi(post("set", { provider: "openai", workspace: "shop-a", key: fakeKey() }), PERSON, cli.run);
  assert.deepEqual(cli.calls[0]?.argv, ["key", "set", "openai", "--workspace=shop-a", "--stdin", "--json"]);
  assert.match(String(bodyOf(reply).message), /^The OpenAI key is stored for the workspace shop-a\./u);
});

test("set: a CLI that echoes the key in a sentence or a note is scrubbed", async () => {
  const secret = fakeKey();
  const leaking = JSON.stringify({ ok: true, notes: [`weird: ${secret}`], check: { state: "rejected", words: "rejected by the provider", detail: `provider said ${secret}` } });
  const reply = await keyApi(post("set", { provider: "anthropic", key: secret }), PERSON, stub(leaking, 1).run);
  assert.equal(reply.status, 200, "a rejected key is stored, so the answer is a sentence, not a failure");
  assert.equal(bodyOf(reply).state, "rejected");
  assert.equal(JSON.stringify(reply).includes(secret), false);
  const failure = await keyApi(post("set", { provider: "anthropic", key: secret }), PERSON, stub(JSON.stringify({ ok: false, error: `cannot store ${secret}` }), 1).run);
  assert.equal(failure.status, 409);
  assert.equal(JSON.stringify(failure).includes(secret), false, "an error text is scrubbed too");
  const noJson = await keyApi(post("set", { provider: "anthropic", key: secret }), PERSON, stub("", 2, `bad ${secret}`).run);
  assert.equal(noJson.status, 409);
  assert.equal(JSON.stringify(noJson).includes(secret), false);
});

test("refusals before anything is spawned: provider, workspace, fields, key shape, budget, reset day, label", async () => {
  const cli = stub(CHECKED);
  const refuse = async (verb: string, body: JsonValue, status: number, pattern: RegExp): Promise<void> => {
    const reply = await keyApi(post(verb, body), PERSON, cli.run);
    assert.equal(reply.status, status, JSON.stringify(body).replace(/sk-ant-\S+/u, "KEY"));
    assert.match(String(bodyOf(reply).error), pattern);
    assert.equal(JSON.stringify(reply).includes("sk-ant-"), false, "a refusal never quotes a key");
  };
  const key = fakeKey();
  await refuse("set", { provider: "nobody", key }, 400, /provider must be one of anthropic, openai, openrouter, google/u);
  await refuse("set", { key }, 400, /provider must be/u);
  await refuse("check", { provider: "anthropic", workspace: "no-such-project" }, 400, /workspace must name a workspace/u);
  await refuse("check", { provider: "anthropic", workspace: 7 }, 400, /workspace must name a workspace/u);
  await refuse("check", { provider: "anthropic", extra: 1 }, 400, /unknown field extra/u);
  await refuse("set", { provider: "anthropic", key, grant: "x" }, 400, /unknown field grant/u);
  await refuse("set", { provider: "anthropic", key: "two words" }, 400, /not a key/u);
  await refuse("set", { provider: "anthropic", key: `${key}\nsecond line` }, 400, /not a key/u);
  await refuse("set", { provider: "anthropic", key: "   " }, 400, /key is empty/u);
  await refuse("set", { provider: "anthropic", key: 12 }, 400, /send the key as text/u);
  await refuse("set", { provider: "anthropic", key: "k".repeat(1001) }, 400, /not a key/u);
  await refuse("set", { provider: "anthropic", key, budget: -1 }, 400, /budget must be a number/u);
  await refuse("set", { provider: "anthropic", key, budget: "ten" }, 400, /budget must be a number/u);
  await refuse("set", { provider: "anthropic", key, resetDay: 15 }, 400, /set a budget to set a reset day/u);
  await refuse("set", { provider: "anthropic", key, budget: 10, resetDay: 29 }, 400, /reset day must be a whole number from 1 to 28/u);
  await refuse("set", { provider: "anthropic", key, label: "a\nb" }, 400, /label is one line/u);
  await refuse("budget", { provider: "anthropic", monthlyUsd: 2_000_000 }, 400, /budget must be a number/u);
  await refuse("budget", { provider: "anthropic" }, 400, /budget must be a number/u);
  assert.deepEqual(cli.calls, [], "nothing was spawned");
});

test("the guards: POST only, a tailnet identity, the page's Origin, JSON, size, a JSON object; an unknown verb is 404", async () => {
  const cli = stub(CHECKED);
  const body = { provider: "anthropic" };
  assert.equal((await keyApi(post("check", body, { method: "GET" }), PERSON, cli.run)).status, 405);
  const local = await keyApi(post("check", body), { who: "this host", local: true }, cli.run);
  assert.equal(local.status, 403);
  assert.equal(bodyOf(local).error, LOOPBACK_KEY);
  assert.equal((await keyApi(post("check", body, { headers: { origin: "http://evil.example" } }), PERSON, cli.run)).status, 403);
  assert.equal((await keyApi(post("check", body, { headers: { "content-type": "text/plain" } }), PERSON, cli.run)).status, 415);
  assert.equal((await keyApi({ ...post("check", body), body: "{nope" }, PERSON, cli.run)).status, 400);
  assert.equal((await keyApi({ ...post("check", body), body: "[1]" }, PERSON, cli.run)).status, 400);
  assert.equal((await keyApi({ ...post("check", body), body: JSON.stringify({ provider: "anthropic", pad: "x".repeat(20_000) }) }, PERSON, cli.run)).status, 413);
  assert.equal((await keyApi(post("nothing", body), PERSON, cli.run)).status, 404);
  assert.equal((await keyApi(post("check", body, { path: "/api/key/" }), PERSON, cli.run)).status, 404);
  assert.deepEqual(cli.calls, []);
});

test("a body that is not valid JSON is answered without echoing any of its text", async () => {
  const secret = fakeKey();
  const reply = await keyApi({ ...post("set", {}), body: `{"provider":"anthropic","key":"${secret}` }, PERSON, stub(CHECKED).run);
  assert.equal(reply.status, 400);
  assert.equal(JSON.stringify(reply).includes(secret), false);
});

test("check, remove, unblock and budget build their argv as a list and answer in words", async () => {
  const check = stub(JSON.stringify({ ok: false, host: "host-a", keys: [{ provider: "anthropic", scope: "workspace:shop-a", state: "rejected", words: "rejected by the provider", detail: "HTTP 401." }] }), 1);
  const checked = await keyApi(post("check", { provider: "anthropic", workspace: "shop-a" }), PERSON, check.run);
  assert.deepEqual(check.calls[0]?.argv, ["key", "check", "anthropic", "--workspace=shop-a", "--live", "--json"]);
  assert.equal(check.calls[0]?.input, undefined, "no stdin for a check");
  assert.equal(bodyOf(checked).message, "The Anthropic key for the workspace shop-a: rejected by the provider. HTTP 401.");
  assert.equal(bodyOf(checked).state, "rejected");

  const removed = stub(JSON.stringify({ ok: true, provider: "openai", scope: "global", notes: [] }));
  const gone = await keyApi(post("remove", { provider: "openai" }), PERSON, removed.run);
  assert.deepEqual(removed.calls[0]?.argv, ["key", "remove", "openai", "--global", "--json"]);
  assert.equal(bodyOf(gone).message, "The OpenAI key for all workspaces is removed from this machine.");

  const unblocked = stub(JSON.stringify({ ok: true, was_blocked: true }));
  assert.equal(bodyOf(await keyApi(post("unblock", { provider: "google" }), PERSON, unblocked.run)).message, "The Google Gemini key for all workspaces is unblocked.");
  assert.deepEqual(unblocked.calls[0]?.argv, ["key", "unblock", "google", "--global", "--json"]);
  const notBlocked = stub(JSON.stringify({ ok: true, was_blocked: false }));
  assert.equal(bodyOf(await keyApi(post("unblock", { provider: "google" }), PERSON, notBlocked.run)).message, "The Google Gemini key for all workspaces was not blocked.");

  const budget = stub(JSON.stringify({ ok: true, monthly_usd: 12.5, reset_day: 3 }));
  const set = await keyApi(post("budget", { provider: "openrouter", workspace: "shop-b", monthlyUsd: 12.5, resetDay: 3 }), PERSON, budget.run);
  assert.deepEqual(budget.calls[0]?.argv, ["key", "budget", "openrouter", "12.5", "--workspace=shop-b", "--json", "--reset-day=3"]);
  assert.equal(bodyOf(set).message, "The OpenRouter key for the workspace shop-b may spend 12.5 USD a month.");
  const cleared = stub(JSON.stringify({ ok: true, monthly_usd: 0, reset_day: 1 }));
  assert.equal(bodyOf(await keyApi(post("budget", { provider: "openrouter", monthlyUsd: 0 }), PERSON, cleared.run)).message, "The OpenRouter key for all workspaces has no budget now.");
});

test("a refusal of the CLI comes back as 409 with its sentence", async () => {
  const refused = stub(JSON.stringify({ ok: false, error: "no Anthropic key for global on host-a" }), 1);
  const reply = await keyApi(post("remove", { provider: "anthropic" }), PERSON, refused.run);
  assert.equal(reply.status, 409);
  assert.equal(bodyOf(reply).error, "no Anthropic key for global on host-a");
  const silent = await keyApi(post("remove", { provider: "anthropic" }), PERSON, stub("", 1).run);
  assert.equal(bodyOf(silent).error, "the command failed");
});

// --- the real CLI, for the verbs that make no network request ---------------------------------

test("the real CLI: budget, unblock and remove change the sandbox store; the page's reply holds no key", async () => {
  const secret = fakeKey();
  const stored = await setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, label: "real", secret });
  const record = stored.record;
  const budget = await keyApi(post("budget", { provider: "anthropic", monthlyUsd: 25, resetDay: 5 }), PERSON, runCli);
  assert.equal(budget.status, 200, JSON.stringify(budget.body));
  assert.equal(bodyOf(budget).message, "The Anthropic key for all workspaces may spend 25 USD a month.");
  const unblock = await keyApi(post("unblock", { provider: "anthropic" }), PERSON, runCli);
  assert.equal(bodyOf(unblock).message, "The Anthropic key for all workspaces was not blocked.");
  const missing = await keyApi(post("budget", { provider: "openai", monthlyUsd: 5 }), PERSON, runCli);
  assert.equal(missing.status, 409);
  assert.match(String(bodyOf(missing).error), /no OpenAI key for global/u);
  const gone = await keyApi(post("remove", { provider: "anthropic" }), PERSON, runCli);
  assert.equal(bodyOf(gone).message, "The Anthropic key for all workspaces is removed from this machine.");
  assert.deepEqual(listKeys(), []);
  for (const reply of [budget, unblock, missing, gone]) assert.equal(JSON.stringify(reply).includes(secret), false);
  assert.ok(record.fingerprint.length === 12);
});

test("the real CLI answers a workspace key and refuses the loopback viewer before it runs", async () => {
  await setKey({ provider: "openai", scope: workspaceScope("shop-a"), label: "", secret: `sk-test-${Buffer.from(webcrypto.getRandomValues(new Uint8Array(18))).toString("hex")}` });
  const reply = await keyApi(post("unblock", { provider: "openai", workspace: "shop-a" }), PERSON, runCli);
  assert.equal(reply.status, 200);
  assert.equal(bodyOf(reply).message, "The OpenAI key for the workspace shop-a was not blocked.");
  const calls: Call[] = [];
  const spy: CliRunner = (argv, input) => {
    calls.push({ argv, input });
    return Promise.resolve({ code: 0, error: "" });
  };
  assert.equal((await keyApi(post("remove", { provider: "openai", workspace: "shop-a" }), { who: "this host", local: true }, spy)).status, 403);
  assert.deepEqual(calls, []);
});

// --- no request logging of a body ----------------------------------------------------------------

test("darius serve never logs a request body: no console call of serve.ts or key-api.ts names a body", () => {
  for (const file of ["../src/cli/serve.ts", "../src/web/key-api.ts"]) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    const logging = source.split("\n").filter((line) => /console\.(log|error|warn|info|debug)\(/u.test(line));
    for (const line of logging) assert.equal(/\bbody\b|readBody|request\.body/u.test(line), false, `${file}: ${line.trim()}`);
  }
});
