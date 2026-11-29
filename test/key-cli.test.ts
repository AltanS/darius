/**
 * `darius key` (src/cli/key.ts): every verb and exit code, the forms of
 * `--from-file` and `--stdin`, the hidden prompt, the refusal of a key on the
 * command line, the wall inside a run, and one test that runs every verb,
 * failure paths included, and proves that a known fake key appears in no
 * output and in no file darius wrote. Checks run on a fake fetch; every key is
 * a fake built at run time.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { webcrypto } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseArgs } from "../src/cli/args.ts";
import { looksLikeKey, makeKeyCommand, secretFromText, type KeyDeps } from "../src/cli/key.ts";
import { UsageError } from "../src/cli/registry.ts";
import type { CheckRequest, CheckResponse, FetchImpl } from "../src/core/key-providers.ts";
import { keysFile, listKeys, masterKeyFile } from "../src/core/keys.ts";
import { appendLine } from "../src/core/ledger.ts";
import type { JsonValue } from "../src/core/model.ts";
import { GLOBAL_PROJECT, openProject } from "../src/core/store.ts";
import { ulid } from "../src/core/ulid.ts";
import { errorMessage } from "../src/runtime.ts";

const BIN = join(import.meta.dirname, "..", "bin", "darius");
const SANDBOX = mkdtempSync(join(tmpdir(), "darius-key-cli-"));
delete process.env.DARIUS_RUN;
delete process.env.DARIUS_RUN_POLICY;
delete process.env.DARIUS_PROJECT;

test.after(() => rmSync(SANDBOX, { recursive: true, force: true }));

function fakeKey(prefix = "sk-ant-"): string {
  return `${prefix}test-${Buffer.from(webcrypto.getRandomValues(new Uint8Array(18))).toString("hex")}`;
}

function freshDirs(): string {
  const dir = mkdtempSync(join(SANDBOX, "case-"));
  process.env.DARIUS_STATE_DIR = join(dir, "state");
  process.env.DARIUS_CONFIG_DIR = join(dir, "config");
  return dir;
}

function answer(status: number, body: JsonValue = {}): FetchImpl {
  return async (_url: string, _init: CheckRequest): Promise<CheckResponse> => ({ status, text: async () => JSON.stringify(body) });
}

interface CliRun {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs `darius key <argv>` in this process, with the dispatcher's mapping of errors to exit codes (src/cli.ts). */
async function key(argv: string[], options: { stdin?: string; deps?: Partial<KeyDeps> } = {}): Promise<CliRun> {
  const out: string[] = [];
  const err: string[] = [];
  const { log, error } = console;
  console.log = (...parts: string[]) => out.push(parts.join(" "));
  console.error = (...parts: string[]) => err.push(parts.join(" "));
  try {
    const command = makeKeyCommand({ fetchImpl: answer(200), isTerminal: () => false, promptHidden: async () => "", ...options.deps });
    let code: number;
    try {
      const args = parseArgs(argv);
      if (args.flags.stdin === true) args.stdin = options.stdin ?? "";
      code = await command.run(args);
    } catch (cause) {
      err.push(`darius: ${errorMessage(cause)}`);
      code = cause instanceof UsageError ? 2 : 1;
    }
    return { code, stdout: out.join("\n"), stderr: err.join("\n") };
  } finally {
    console.log = log;
    console.error = error;
  }
}

// --- the guard against a key on the command line --------------------------------------

test("looksLikeKey: sk- and AIza words and 30 key characters; not paths, names or numbers", () => {
  for (const word of ["sk-ant-x", "sk-proj-abc", "AIzaSyExample", "a".repeat(30), "abc_DEF-123".repeat(3)]) assert.equal(looksLikeKey(word), true, word);
  for (const word of ["anthropic", "global", "my-project", "20", "/home/u/.config/secrets/anthropic.env", "a".repeat(29), "laptop key", "workspace"]) assert.equal(looksLikeKey(word), false, word);
});

test("a key on the command line is refused with exit 2, in any place, and the message never quotes it", async () => {
  freshDirs();
  const secret = fakeKey();
  const lines = [
    ["set", "anthropic", secret],
    ["set", "anthropic", "--label", secret],
    ["set", "anthropic", `--label=${secret}`],
    ["set", "anthropic", "--key", secret],
    ["set", "openai", "--stdin", secret.slice(7)],
    ["check", secret],
    ["list", secret],
    [secret],
  ];
  for (const argv of lines) {
    const run = await key(argv);
    assert.equal(run.code, 2, argv.join(" "));
    assert.match(run.stderr, /now in your shell history: rotate that key/u);
    assert.equal(`${run.stdout}${run.stderr}`.includes(secret.slice(7)), false);
  }
  assert.deepEqual(listKeys(), []);
});

test("the real CLI refuses a key on the command line with exit 2 and lists key in help", () => {
  const dir = freshDirs();
  const env = { ...process.env, DARIUS_STATE_DIR: join(dir, "state"), DARIUS_CONFIG_DIR: join(dir, "config") };
  const secret = fakeKey();
  const refused = spawnSync(BIN, ["key", "set", "anthropic", secret], { env, encoding: "utf8" });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /shell history/u);
  assert.equal(`${refused.stdout}${refused.stderr}`.includes(secret), false);
  const listed = spawnSync(BIN, ["key", "list"], { env, encoding: "utf8" });
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, /no API keys on .*darius key set anthropic --stdin/u);
  const help = spawnSync(BIN, ["help"], { env, encoding: "utf8" });
  assert.match(help.stdout, /\bkey\b/u);
  const usage = spawnSync(BIN, ["key", "--help"], { env, encoding: "utf8" });
  assert.equal(usage.status, 0);
  assert.match(usage.stdout, /never from the command line/u);
});

// --- set ------------------------------------------------------------------------------

test("secretFromText takes a bare key or the provider's line of an env file, with quotes and export dropped", () => {
  const secret = fakeKey();
  assert.equal(secretFromText(`${secret}\n`, "ANTHROPIC_API_KEY"), secret);
  assert.equal(secretFromText(`# my key\n\n${secret}\r\n`, "ANTHROPIC_API_KEY"), secret);
  assert.equal(secretFromText(`OTHER=1\nANTHROPIC_API_KEY=${secret}\n`, "ANTHROPIC_API_KEY"), secret);
  assert.equal(secretFromText(`ANTHROPIC_API_KEY="${secret}"`, "ANTHROPIC_API_KEY"), secret);
  assert.equal(secretFromText(`export ANTHROPIC_API_KEY='${secret}'`, "ANTHROPIC_API_KEY"), secret);
  assert.equal(secretFromText(`ANTHROPIC_API_KEY = ${secret}`, "ANTHROPIC_API_KEY"), secret);
  assert.throws(() => secretFromText(`OTHER=1\nOPENAI_API_KEY=${secret}\n`, "ANTHROPIC_API_KEY"), (error: Error) => /no ANTHROPIC_API_KEY= line/u.test(error.message) && !error.message.includes(secret));
  assert.throws(() => secretFromText("\n# nothing\n", "ANTHROPIC_API_KEY"), /empty/u);
});

test("key set --stdin stores the key, checks it live and says the state in one sentence", async () => {
  freshDirs();
  const secret = fakeKey();
  const run = await key(["set", "anthropic", "--stdin", "--label", "laptop"], { stdin: `${secret}\n` });
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stdout, /✓ the Anthropic key is stored for global on .* \(fingerprint [0-9a-f]{12}\)\./u);
  assert.match(run.stdout, /✓ Anthropic, global: accepted, credit unknown\./u);
  assert.equal(listKeys()[0]?.label, "laptop");
});

test("key set --from-file reads a bare key file and an env file, for a workspace scope", async () => {
  const dir = freshDirs();
  const bare = join(dir, "key.txt");
  const env = join(dir, "app.env");
  writeFileSync(bare, `${fakeKey()}\n`);
  writeFileSync(env, `FOO=bar\nOPENAI_API_KEY="${fakeKey("sk-")}"\n`);
  assert.equal((await key(["set", "anthropic", "--from-file", bare, "--no-check"])).code, 0);
  const run = await key(["set", "openai", "--from-file", env, "--workspace", "demo", "--no-check", "--json"]);
  assert.equal(run.code, 0, run.stderr);
  const json = JSON.parse(run.stdout);
  assert.equal(json.scope, "workspace:demo");
  assert.equal(json.check, null);
  assert.deepEqual(listKeys().map((record) => `${record.provider} ${record.scope}`), ["anthropic global", "openai workspace:demo"]);
  const missing = await key(["set", "anthropic", "--from-file", join(dir, "nope")]);
  assert.equal(missing.code, 2);
  writeFileSync(env, "FOO=bar\nBAR=baz\n");
  assert.equal((await key(["set", "anthropic", "--from-file", env])).code, 2, "an env file without the provider's line");
});

test("key set with no source and no terminal is a usage error; on a terminal it uses the hidden prompt", async () => {
  freshDirs();
  const none = await key(["set", "anthropic"]);
  assert.equal(none.code, 2);
  assert.match(none.stderr, /--from-file <path>, --stdin, or a terminal/u);
  const secret = fakeKey();
  let asked = "";
  const run = await key(["set", "anthropic", "--no-check"], {
    deps: {
      isTerminal: () => true,
      promptHidden: async (question) => {
        asked = question;
        return secret;
      },
    },
  });
  assert.equal(run.code, 0, run.stderr);
  assert.match(asked, /it does not show/u);
  assert.equal(listKeys().length, 1);
  assert.equal((await key(["set", "anthropic", "--stdin", "--from-file", "x"], { stdin: secret })).code, 2, "two sources");
});

test("key set: a rejected check exits 1, bad input exits 2, --budget sets a budget, an Anthropic key without sk-ant- warns", async () => {
  freshDirs();
  const rejected = await key(["set", "anthropic", "--stdin"], { stdin: fakeKey(), deps: { fetchImpl: answer(401, { error: { type: "authentication_error" } }) } });
  assert.equal(rejected.code, 1);
  assert.match(rejected.stdout, /! Anthropic, global: rejected by the provider\. Anthropic rejected the key with HTTP 401 \(authentication_error\)\./u);
  assert.equal((await key(["set", "anthropic", "--stdin"], { stdin: "short" })).code, 2);
  assert.equal((await key(["set", "nope", "--stdin"], { stdin: fakeKey() })).code, 2);
  assert.equal((await key(["set", "anthropic", "--stdin", "--budget", "ten"], { stdin: fakeKey() })).code, 2);
  assert.equal((await key(["set", "anthropic", "--stdin", "--reset-day", "3"], { stdin: fakeKey() })).code, 2, "--reset-day needs --budget");
  assert.equal((await key(["set", "anthropic", "--stdin", "--global", "--workspace", "w"], { stdin: fakeKey() })).code, 2);
  const budgeted = await key(["set", "openrouter", "--stdin", "--budget", "20", "--reset-day", "5"], { stdin: fakeKey("sk-or-"), deps: { fetchImpl: answer(200, { data: { limit: 30, limit_remaining: 4 } }) } });
  assert.equal(budgeted.code, 0, budgeted.stderr);
  assert.match(budgeted.stdout, /budget: \$20\.00 a month, from day 5/u);
  assert.match(budgeted.stdout, /OpenRouter, global: accepted\./u);
  const odd = await key(["set", "anthropic", "--stdin", "--no-check"], { stdin: "abcdefghijklmnopqrstuvwx" });
  assert.match(odd.stdout, /! an Anthropic key usually starts with sk-ant-/u);
});

// --- list and check -------------------------------------------------------------------

test("key list shows each key of this host with state, check time and spend, then other hosts", async () => {
  freshDirs();
  const none = await key(["list"]);
  assert.equal(none.code, 0);
  assert.match(none.stdout, /no API keys on .*\. Add one: darius key set anthropic --stdin/u);
  await key(["set", "anthropic", "--stdin", "--budget", "10"], { stdin: fakeKey() });
  const print = listKeys()[0]?.fingerprint ?? "";
  appendLine(openProject("work", { create: true }), { who: "t", type: "run.cost", run: "R1", key: print, cost_usd: 2.5 });
  const global = openProject(GLOBAL_PROJECT);
  const at = new Date().toISOString();
  const other = { v: 1, id: ulid(Date.parse(at)), at, host: "host-b", who: "t", project: GLOBAL_PROJECT, type: "key.set", provider: "openai", scope: "workspace:x", label: "", fingerprint: "abcabcabcabc" };
  const hostB = join(global.root, "ledger", "host-b");
  mkdirSync(hostB, { recursive: true });
  writeFileSync(join(hostB, "open.jsonl"), `${JSON.stringify(other)}\n`);
  const run = await key(["list"]);
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stdout, new RegExp(`Anthropic, global, ${print}: accepted, credit unknown, checked .* UTC; spent \\$2\\.50 of \\$10\\.00 this month\\.`, "u"));
  assert.match(run.stdout, /Other hosts:\n {2}host-b: OpenAI, workspace:x: not checked yet/u);
  const json = JSON.parse((await key(["list", "--json"])).stdout);
  assert.equal(json.keys[0].state, "accepted");
  assert.equal(json.keys[0].spend_usd, 2.5);
  assert.deepEqual(json.keys[0].budget, { monthly_usd: 10, reset_day: 1 });
  assert.deepEqual(json.others, [{ host: "host-b", provider: "openai", scope: "workspace:x", fingerprint: "abcabcabcabc", state: "not-checked" }]);
});

test("key check: exit 0 when accepted or unreachable, 1 when rejected, no credit, unreadable or not set", async () => {
  freshDirs();
  assert.equal((await key(["check"])).code, 0, "nothing to check");
  await key(["set", "anthropic", "--stdin", "--no-check"], { stdin: fakeKey() });
  await key(["set", "google", "--stdin", "--no-check", "--workspace", "w"], { stdin: fakeKey("AIza") });
  const accepted = await key(["check"]);
  assert.equal(accepted.code, 0, accepted.stdout);
  assert.match(accepted.stdout, /Anthropic, global: accepted, credit unknown/u);
  assert.match(accepted.stdout, /Google Gemini, workspace:w: accepted, credit unknown/u);
  const cached = await key(["check", "anthropic"], { deps: { fetchImpl: answer(401) } });
  assert.equal(cached.code, 0, "the cached check is reused");
  assert.match(cached.stdout, /from the check at .*--live asks again/u);
  const unreachable = await key(["check", "anthropic", "--live"], { deps: { fetchImpl: answer(503) } });
  assert.equal(unreachable.code, 0);
  assert.match(unreachable.stdout, /provider not reachable \(does not block\)/u);
  const rejected = await key(["check", "google", "--workspace", "w", "--live", "--json"], { deps: { fetchImpl: answer(400, { error: { status: "INVALID_ARGUMENT" } }) } });
  assert.equal(rejected.code, 1);
  const json = JSON.parse(rejected.stdout);
  assert.equal(json.ok, false);
  assert.equal(json.keys.length, 1);
  assert.equal(json.keys[0].state, "rejected");
  assert.equal((await key(["check", "anthropic", "--live"], { deps: { fetchImpl: answer(402) } })).code, 1, "no credit");
  assert.equal((await key(["check", "openai"])).code, 1, "not set");
  chmodSync(keysFile(), 0o644);
  const unreadable = await key(["check"]);
  assert.equal(unreadable.code, 1);
  assert.match(unreadable.stdout, /chmod 600/u);
  chmodSync(keysFile(), 0o600);
  assert.equal((await key(["check", "--bogus", "x"])).code, 2);
});

// --- remove, budget, unblock ----------------------------------------------------------

test("key remove, budget and unblock: their exit codes and words", async () => {
  freshDirs();
  assert.equal((await key(["remove", "anthropic"])).code, 1, "nothing to remove");
  assert.equal((await key(["remove"])).code, 2);
  assert.equal((await key(["budget", "anthropic", "10"])).code, 2, "no key to budget");
  await key(["set", "anthropic", "--stdin"], { stdin: fakeKey(), deps: { fetchImpl: answer(401) } });
  assert.equal((await key(["budget", "anthropic"])).code, 2, "no amount");
  assert.equal((await key(["budget", "anthropic", "-3"])).code, 2);
  assert.equal((await key(["budget", "anthropic", "10", "--reset-day", "29"])).code, 2);
  const budget = await key(["budget", "anthropic", "12.5", "--reset-day", "3"]);
  assert.equal(budget.code, 0);
  assert.match(budget.stdout, /may spend \$12\.50 a month, counted from day 3/u);
  assert.match((await key(["budget", "anthropic", "0"])).stdout, /has no budget now/u);
  const unblock = await key(["unblock", "anthropic"]);
  assert.equal(unblock.code, 0);
  assert.match(unblock.stdout, /is unblocked\. It was: rejected by the provider\./u);
  assert.match((await key(["unblock", "anthropic"])).stdout, /is not blocked/u);
  assert.equal((await key(["unblock", "openai"])).code, 2, "no such key");
  const removed = await key(["remove", "anthropic", "--global", "--json"]);
  assert.equal(removed.code, 0);
  assert.equal(JSON.parse(removed.stdout).ok, true);
  assert.deepEqual(listKeys(), []);
  assert.equal((await key(["nope"])).code, 2);
  assert.equal((await key([])).code, 2);
});

test("every verb refuses inside a run", async () => {
  freshDirs();
  process.env.DARIUS_RUN = "01RUN";
  try {
    for (const argv of [["list"], ["check"], ["set", "anthropic", "--stdin"], ["remove", "anthropic"], ["budget", "anthropic", "1"], ["unblock", "anthropic"]]) {
      const run = await key(argv, { stdin: fakeKey() });
      assert.equal(run.code, 1, argv.join(" "));
      assert.match(run.stdout, /darius key is for a person/u);
    }
  } finally {
    delete process.env.DARIUS_RUN;
  }
  assert.deepEqual(listKeys(), []);
});

// --- no secret anywhere ---------------------------------------------------------------

function filesUnder(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

test("a known fake key appears in no output, no --json, no ledger line and no file darius wrote, failure paths included", async () => {
  const dir = freshDirs();
  const secret = fakeKey();
  const tail = secret.slice("sk-ant-".length);
  const echo: FetchImpl = async (_url, init) => ({
    status: 401,
    text: async () => JSON.stringify({ type: "error", error: { type: secret, message: `invalid key ${secret}`, code: tail }, echoed: init.headers }),
  });
  const keyFile = join(dir, "anthropic.env");
  writeFileSync(keyFile, `ANTHROPIC_API_KEY="${secret}"\n`);
  const runs: CliRun[] = [];
  const both = async (argv: string[], options: { stdin?: string; deps?: Partial<KeyDeps> } = {}): Promise<void> => {
    runs.push(await key(argv, options));
    runs.push(await key([...argv, "--json"], options));
  };
  await both(["set", "anthropic", "--stdin", "--label", "laptop", "--budget", "5"], { stdin: secret, deps: { fetchImpl: echo } });
  await both(["set", "anthropic", "--from-file", keyFile, "--workspace", "w"], { deps: { fetchImpl: echo } });
  await both(["list"]);
  await both(["check", "--live"], { deps: { fetchImpl: echo } });
  await both(["check"], { deps: { fetchImpl: echo } });
  await both(["budget", "anthropic", "3"]);
  await both(["unblock", "anthropic"]);
  await both(["check", "anthropic", "--live"], { deps: { fetchImpl: answer(200) } });
  await both(["set", "anthropic", secret]);
  await both(["set", "anthropic", "--stdin", `--label=${secret}`], { stdin: secret });
  chmodSync(keysFile(), 0o644);
  await both(["list"]);
  await both(["check", "--live"], { deps: { fetchImpl: echo } });
  await both(["set", "openai", "--stdin"], { stdin: secret });
  chmodSync(keysFile(), 0o600);
  chmodSync(masterKeyFile(), 0o644);
  await both(["check", "--live"], { deps: { fetchImpl: echo } });
  chmodSync(masterKeyFile(), 0o600);
  writeFileSync(masterKeyFile(), `${Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString("base64")}\n`);
  await both(["check", "--live"], { deps: { fetchImpl: echo } });
  await both(["list"]);
  await both(["remove", "anthropic", "--workspace", "w"]);
  await both(["remove", "anthropic", "--workspace", "w"]);
  await both(["set", "anthropic", "--stdin"], { stdin: `${secret} trailing words` });
  writeFileSync(join(dir, "multi.env"), `A=1\nB=${secret}\n`);
  await both(["set", "anthropic", "--from-file", join(dir, "multi.env")]);
  const codes = new Set(runs.map((run) => run.code));
  assert.deepEqual([...codes].toSorted(), [0, 1, 2], "the runs cover success, failure and usage");
  for (const run of runs) {
    for (const stream of [run.stdout, run.stderr]) {
      assert.equal(stream.includes(secret), false, stream);
      assert.equal(stream.includes(tail), false, stream);
    }
  }
  const written = filesUnder(join(dir, "state")).concat(filesUnder(join(dir, "config")));
  assert.ok(written.some((path) => path.endsWith("open.jsonl")), "the ledger was written");
  assert.ok(written.some((path) => path.endsWith("keys.json")));
  for (const path of written) {
    const content = readFileSync(path, "utf8");
    assert.equal(content.includes(secret), false, path);
    assert.equal(content.includes(tail), false, path);
  }
});

// --- a broken key file (0.146.0 review) ---------------------------------------------------

test("key list and key set name an empty or broken keys.json with its path and the remedy; key set --replace-broken moves it aside and starts a new one", async () => {
  freshDirs();
  assert.equal((await key(["set", "anthropic", "--stdin", "--no-check"], { stdin: fakeKey() })).code, 0);
  writeFileSync(keysFile(), "", { mode: 0o600 });
  const listed = await key(["list"]);
  assert.equal(listed.code, 1);
  assert.ok(listed.stdout.includes(keysFile()), listed.stdout);
  assert.match(listed.stdout, /the key file is empty\. Run darius key set <provider> --replace-broken/u);
  const refused = await key(["set", "openai", "--stdin", "--no-check"], { stdin: fakeKey("sk-") });
  assert.equal(refused.code, 1);
  assert.match(refused.stdout, /--replace-broken/u);
  const replaced = await key(["set", "openai", "--stdin", "--no-check", "--replace-broken"], { stdin: fakeKey("sk-") });
  assert.equal(replaced.code, 0, replaced.stderr);
  assert.deepEqual(listKeys().map((record) => record.provider), ["openai"]);
  assert.equal(readdirSync(join(process.env.DARIUS_CONFIG_DIR ?? "", "keys")).filter((name) => name.startsWith("keys.json.broken-")).length, 1);
  assert.equal((await key(["list"])).code, 0);
});

test("key list says when master.key is missing or broken while keys exist: the stored keys must be set again", async () => {
  freshDirs();
  assert.equal((await key(["set", "anthropic", "--stdin", "--no-check"], { stdin: fakeKey() })).code, 0);
  writeFileSync(masterKeyFile(), "broken\n", { mode: 0o600 });
  const listed = await key(["list"]);
  assert.equal(listed.code, 1);
  assert.match(listed.stdout, /! .*master\.key: the master key is broken, so the 1 stored key\(s\) .* cannot be read any more and must be set again/u);
  const json = await key(["list", "--json"]);
  assert.equal(json.code, 1);
  assert.match(JSON.parse(json.stdout).problem, /must be set again/u);
});
