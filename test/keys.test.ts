/**
 * The key store (src/core/keys.ts) and the provider checks
 * (src/core/key-providers.ts): encryption, the bound additional data, file
 * modes, the lock, resolution, every check mapping, the 24 hour cache, the
 * block rules of the ledger view and the monthly spend. No test touches the
 * network: every check runs on a fake fetch. Every key here is a fake built
 * at run time.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { webcrypto } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";

import { checkWith, PROVIDERS, type CheckRequest, type CheckResponse, type FetchImpl, type ProviderId } from "../src/core/key-providers.ts";
import {
  activeBlock,
  checkKey,
  cleanSecret,
  fingerprint,
  GLOBAL_SCOPE,
  BrokenKeysFileError,
  keysFile,
  keyView,
  listKeys,
  masterKeyFile,
  masterKeyProblem,
  monthSpend,
  nextReset,
  operatorAllowsOverBudget,
  periodStart,
  readKeyView,
  readMonthSpend,
  removeKey,
  resolveKey,
  Secret,
  setBudget,
  setKey,
  unblockKey,
  workspaceScope,
} from "../src/core/keys.ts";
import { appendLine, hostId, readLedger } from "../src/core/ledger.ts";
import type { JsonValue, LedgerLine } from "../src/core/model.ts";
import { GLOBAL_PROJECT, openProject } from "../src/core/store.ts";
import { ulid } from "../src/core/ulid.ts";

const SANDBOX = mkdtempSync(join(tmpdir(), "darius-keys-"));
process.env.DARIUS_STATE_DIR = join(SANDBOX, "state");
process.env.DARIUS_CONFIG_DIR = join(SANDBOX, "config");
delete process.env.DARIUS_RUN;
delete process.env.DARIUS_RUN_POLICY;

test.after(() => rmSync(SANDBOX, { recursive: true, force: true }));

/** A fake key of the given provider's usual shape, random each time. */
function fakeKey(prefix = "sk-ant-"): string {
  return `${prefix}test-${Buffer.from(webcrypto.getRandomValues(new Uint8Array(18))).toString("hex")}`;
}

/** Points the config and state dirs at a fresh folder, so each test starts with no key. */
function freshDirs(): string {
  const dir = mkdtempSync(join(SANDBOX, "case-"));
  process.env.DARIUS_STATE_DIR = join(dir, "state");
  process.env.DARIUS_CONFIG_DIR = join(dir, "config");
  return dir;
}

interface FakeCall {
  url: string;
  headers: Record<string, string>;
}

/** A fetch that answers every request with one status and body, and records the calls. */
function fakeFetch(status: number, body: JsonValue = {}, calls: FakeCall[] = []): FetchImpl {
  return fakeFetchText(status, JSON.stringify(body), calls);
}

function fakeFetchText(status: number, body: string, calls: FakeCall[] = []): FetchImpl {
  return async (url: string, init: CheckRequest): Promise<CheckResponse> => {
    calls.push({ url, headers: init.headers });
    return { status, text: async () => body };
  };
}

/** A fetch that never answers: it rejects when the check's signal aborts. */
const neverAnswers: FetchImpl = (_url, init) =>
  new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(init.signal.reason));
  });

function line(type: string, host: string, at: string, payload: { [key: string]: JsonValue }): LedgerLine {
  return { v: 1, id: ulid(Date.parse(at)), at, host, who: "t", project: GLOBAL_PROJECT, type, ...payload };
}

// --- the Secret wrapper ---------------------------------------------------------------

test("a Secret prints as [secret] in a template, in JSON, in inspect and in a spread; reveal gives the value", () => {
  const value = fakeKey();
  const secret = new Secret(value);
  assert.equal(`${secret}`, "[secret]");
  assert.equal(String(secret), "[secret]");
  assert.equal(JSON.stringify({ secret }), '{"secret":"[secret]"}');
  assert.equal(inspect(secret), "[secret]");
  assert.equal(inspect({ nested: secret }).includes(value), false);
  assert.equal(JSON.stringify({ ...secret }).includes(value), false);
  assert.equal(secret.reveal(), value);
});

// --- encryption and files ---------------------------------------------------------------

test("setKey seals the key: it round-trips through resolveKey, and neither file nor record holds it", async () => {
  freshDirs();
  const value = fakeKey();
  const { record, warnings, ledger } = await setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, label: "laptop", secret: `  ${value}\n` });
  assert.deepEqual(warnings, []);
  assert.deepEqual(ledger, { ok: true });
  assert.equal(record.fingerprint, fingerprint(value));
  assert.match(record.fingerprint, /^[0-9a-f]{12}$/u);
  assert.equal(JSON.stringify(record).includes(value), false);
  assert.equal(readFileSync(keysFile(), "utf8").includes(value), false);
  const resolved = await resolveKey("anthropic", "any-project");
  assert.equal(resolved.ok, true);
  if (resolved.ok) assert.equal(resolved.secret.reveal(), value);
  const file = JSON.parse(readFileSync(keysFile(), "utf8"));
  assert.equal(file.v, 1);
  assert.equal(Buffer.from(file.keys[0].iv, "base64").length, 12);
  assert.equal(Buffer.from(readFileSync(masterKeyFile(), "utf8").trim(), "base64").length, 32);
});

test("every write uses a fresh IV, and setKey replaces the key for the same provider and scope", async () => {
  freshDirs();
  await setKey({ provider: "openai", scope: GLOBAL_SCOPE, secret: fakeKey("sk-") });
  const first = JSON.parse(readFileSync(keysFile(), "utf8")).keys[0].iv;
  const second = fakeKey("sk-");
  await setKey({ provider: "openai", scope: GLOBAL_SCOPE, secret: second });
  const keys = JSON.parse(readFileSync(keysFile(), "utf8")).keys;
  assert.equal(keys.length, 1);
  assert.notEqual(keys[0].iv, first);
  assert.equal(listKeys()[0]?.fingerprint, fingerprint(second));
});

test("a record moved to another scope or provider does not decrypt: the additional data binds it", async () => {
  freshDirs();
  await setKey({ provider: "anthropic", scope: workspaceScope("alpha"), secret: fakeKey() });
  const file = JSON.parse(readFileSync(keysFile(), "utf8"));
  file.keys[0].scope = "workspace:beta";
  writeFileSync(keysFile(), JSON.stringify(file), { mode: 0o600 });
  const moved = await resolveKey("anthropic", "beta");
  assert.equal(moved.ok, false);
  if (!moved.ok) {
    assert.equal(moved.reason, "unreadable");
    assert.match(moved.detail, /the key file does not match this machine's master key/u);
    assert.ok(moved.detail.includes(keysFile()), "the message names the file");
  }
  file.keys[0].scope = "workspace:alpha";
  file.keys[0].provider = "openai";
  writeFileSync(keysFile(), JSON.stringify(file), { mode: 0o600 });
  const swapped = await resolveKey("openai", "alpha");
  assert.equal(swapped.ok ? "ok" : swapped.reason, "unreadable");
});

test("another machine's master key cannot read the file", async () => {
  freshDirs();
  await setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, secret: fakeKey() });
  writeFileSync(masterKeyFile(), `${Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString("base64")}\n`, { mode: 0o600 });
  const resolved = await resolveKey("anthropic", "p");
  assert.equal(resolved.ok ? "ok" : resolved.reason, "unreadable");
  if (!resolved.ok) assert.match(resolved.detail, /does not match this machine's master key/u);
});

test("both files are 0600, and a mode that grants group or other is refused with the chmod fix", async () => {
  freshDirs();
  await setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, secret: fakeKey() });
  assert.equal(statSync(keysFile()).mode & 0o777, 0o600);
  assert.equal(statSync(masterKeyFile()).mode & 0o777, 0o600);
  assert.equal(statSync(process.env.DARIUS_CONFIG_DIR ?? "").mode & 0o777, 0o700);
  chmodSync(keysFile(), 0o644);
  assert.throws(() => listKeys(), /must be readable by its owner only.*found 0644.*chmod 600/u);
  chmodSync(keysFile(), 0o400);
  assert.equal(listKeys().length, 1, "0400 passes, as for credentials");
  chmodSync(keysFile(), 0o600);
  chmodSync(masterKeyFile(), 0o640);
  const resolved = await resolveKey("anthropic", "p");
  assert.equal(resolved.ok ? "ok" : resolved.reason, "unreadable");
  if (!resolved.ok) assert.match(resolved.detail, /master key must be readable by its owner only/u);
  await assert.rejects(setKey({ provider: "openai", scope: GLOBAL_SCOPE, secret: fakeKey("sk-") }), /chmod 600/u);
});

test("a malformed key file or an unknown version is an error that names the path, never an empty list", () => {
  freshDirs();
  mkdirSync(join(process.env.DARIUS_CONFIG_DIR ?? "", "keys"), { recursive: true });
  for (const [content, pattern] of [
    ["{not json", /not valid JSON/u],
    [JSON.stringify({ v: 2, keys: [] }), /version 2; this darius reads version 1/u],
    [JSON.stringify({ v: 1 }), /needs a keys list/u],
    [JSON.stringify({ v: 1, keys: [{ provider: "nope" }] }), /key 1: '.*' must be a string|unknown provider/u],
  ] as const) {
    writeFileSync(keysFile(), content, { mode: 0o600 });
    assert.throws(() => listKeys(), (error: Error) => pattern.test(error.message) && error.message.includes(keysFile()), content);
  }
});

test("setKey refuses an empty key, a key with a blank or line break, and a short key, and never quotes it", async () => {
  freshDirs();
  for (const bad of ["", "   ", "sk-ant-abc def-0123456789", "sk-ant-abc\ndef-0123456789", "sk-short"]) {
    await assert.rejects(setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, secret: bad }), (error: Error) => error.name === "UsageError" && (bad.trim() === "" || !error.message.includes(bad.trim())));
  }
  assert.throws(() => cleanSecret("x".repeat(15)), /shorter than 16/u);
  const odd = await setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, secret: "abcdefghijklmnopqrstuvwxyz" });
  assert.match(odd.warnings.join(" "), /usually starts with sk-ant-/u);
  const other = await setKey({ provider: "openai", scope: GLOBAL_SCOPE, secret: "abcdefghijklmnopqrstuvwxyz" });
  assert.deepEqual(other.warnings, []);
});

test("removeKey drops the record and writes key.removed; a key that is not there removes nothing", async () => {
  freshDirs();
  await setKey({ provider: "google", scope: workspaceScope("w"), secret: fakeKey("AIza") });
  assert.equal(removeKey("google", GLOBAL_SCOPE).removed, null);
  const result = removeKey("google", workspaceScope("w"));
  assert.equal(result.removed?.provider, "google");
  assert.deepEqual(listKeys(), []);
  const types = readLedger(openProject(GLOBAL_PROJECT)).map((entry) => entry.type);
  assert.deepEqual(types, ["key.set", "key.removed"]);
});

test("a ledger that cannot be written leaves the file change in place and says so", async () => {
  const dir = freshDirs();
  writeFileSync(join(dir, "state"), "not a folder");
  const result = await setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, secret: fakeKey() });
  assert.equal(result.ledger.ok, false);
  assert.equal(listKeys().length, 1, "the key is stored");
});

test("concurrent setKey in eight processes under the lock: one master key, every record kept and readable", async () => {
  const dir = freshDirs();
  const module = join(import.meta.dirname, "..", "src", "core", "keys.ts");
  const jobs: { provider: ProviderId; project: string | null; secret: string }[] = [];
  for (const entry of PROVIDERS) {
    jobs.push({ provider: entry.id, project: null, secret: fakeKey("sk-") });
    jobs.push({ provider: entry.id, project: "shared", secret: fakeKey("sk-") });
  }
  const code = `const k = await import(${JSON.stringify(module)});
const scope = process.env.KEY_PROJECT === "" ? k.GLOBAL_SCOPE : k.workspaceScope(process.env.KEY_PROJECT);
await k.setKey({ provider: process.env.KEY_PROVIDER, scope, secret: process.env.KEY_SECRET });`;
  const results = await Promise.all(
    jobs.map(
      (job) =>
        new Promise<number>((resolve) => {
          const child = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", code], {
            env: { ...process.env, DARIUS_STATE_DIR: join(dir, "state"), DARIUS_CONFIG_DIR: join(dir, "config"), KEY_PROVIDER: job.provider, KEY_PROJECT: job.project ?? "", KEY_SECRET: job.secret },
            stdio: ["ignore", "ignore", "inherit"],
          });
          child.on("exit", (status) => resolve(status ?? 1));
        }),
    ),
  );
  assert.deepEqual(results, jobs.map(() => 0));
  assert.equal(listKeys().length, jobs.length);
  for (const job of jobs) {
    const resolved = await resolveKey(job.provider, job.project ?? "elsewhere");
    assert.equal(resolved.ok && resolved.secret.reveal(), job.secret, `${job.provider} ${job.project ?? "global"}`);
  }
});

// --- resolution -----------------------------------------------------------------------

test("resolveKey takes the workspace key first, then the global key, and names the fix when there is none", async () => {
  freshDirs();
  const none = await resolveKey("anthropic", "alpha");
  assert.equal(none.ok ? "ok" : none.reason, "no-key");
  if (!none.ok) assert.match(none.detail, /darius key set anthropic --global \(or --workspace alpha\)/u);
  const global = fakeKey();
  const own = fakeKey();
  await setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, secret: global });
  await setKey({ provider: "anthropic", scope: workspaceScope("alpha"), secret: own });
  const forAlpha = await resolveKey("anthropic", "alpha");
  const forBeta = await resolveKey("anthropic", "beta");
  assert.equal(forAlpha.ok && forAlpha.secret.reveal(), own);
  assert.equal(forBeta.ok && forBeta.secret.reveal(), global);
  assert.equal(forAlpha.ok && forAlpha.record.scope, "workspace:alpha");
});

test("a blocked key is refused with the fix, and the run does not fall back to the global key", async () => {
  freshDirs();
  await setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, secret: fakeKey() });
  await setKey({ provider: "anthropic", scope: workspaceScope("alpha"), secret: fakeKey() });
  const outcome = await checkKey("anthropic", workspaceScope("alpha"), { live: true, fetchImpl: fakeFetch(401, { type: "error", error: { type: "authentication_error" } }) });
  assert.equal(outcome.ok && outcome.check.state, "rejected");
  const resolved = await resolveKey("anthropic", "alpha");
  assert.equal(resolved.ok ? "ok" : resolved.reason, "blocked");
  if (!resolved.ok) assert.match(resolved.detail, /rejected by the provider.*darius key set anthropic --workspace alpha/u);
  const other = await resolveKey("anthropic", "beta");
  assert.equal(other.ok, true, "the global key still serves other projects");
});

// --- provider checks --------------------------------------------------------------------

interface Mapping {
  status: number;
  body?: JsonValue;
  state: string;
  credit: string;
}

const LISTING: Mapping[] = [
  { status: 200, state: "accepted", credit: "unknown" },
  { status: 401, state: "rejected", credit: "unknown" },
  { status: 403, state: "rejected", credit: "unknown" },
  { status: 402, state: "no-credit", credit: "none" },
  { status: 429, state: "accepted", credit: "unknown" },
  { status: 500, state: "unreachable", credit: "unknown" },
  { status: 503, state: "unreachable", credit: "unknown" },
  { status: 404, state: "unreachable", credit: "unknown" },
];

const EXPECTED_REQUEST = {
  anthropic: { url: "https://api.anthropic.com/v1/models?limit=1", header: "x-api-key" },
  openai: { url: "https://api.openai.com/v1/models", header: "authorization" },
  openrouter: { url: "https://openrouter.ai/api/v1/key", header: "authorization" },
  google: { url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", header: "x-goog-api-key" },
} satisfies Record<ProviderId, { url: string; header: string }>;

test("every provider makes one GET to its read-only URL, with the key in a header and never in the URL", async () => {
  for (const entry of PROVIDERS) {
    const secret = fakeKey("sk-");
    const calls: FakeCall[] = [];
    await checkWith(entry.id, secret, fakeFetch(200, {}, calls));
    assert.equal(calls.length, 1);
    const [call] = calls;
    const expected = EXPECTED_REQUEST[entry.id];
    assert.equal(call?.url, expected.url, entry.id);
    assert.equal(call?.url.includes(secret), false);
    assert.ok(call?.headers[expected.header]?.includes(secret), entry.id);
    if (entry.id === "anthropic") assert.equal(call?.headers["anthropic-version"], "2023-06-01");
  }
});

test("anthropic and openai map 200, 401, 403, 402, 429, 5xx and other answers", async () => {
  for (const id of ["anthropic", "openai"] as const) {
    for (const mapping of LISTING) {
      const check = await checkWith(id, fakeKey(), fakeFetch(mapping.status, mapping.body ?? {}));
      assert.equal(check.state, mapping.state, `${id} ${String(mapping.status)}`);
      assert.equal(check.credit, mapping.credit, `${id} ${String(mapping.status)}`);
    }
    const limited = await checkWith(id, fakeKey(), fakeFetch(429));
    assert.equal(limited.detail, "rate limited");
    const rejected = await checkWith(id, fakeKey(), fakeFetch(401, { error: { type: "authentication_error", message: "invalid x-api-key" } }));
    assert.match(rejected.detail, /HTTP 401 \(authentication_error\)/u);
  }
  assert.equal((await checkWith("anthropic", fakeKey(), fakeFetch(400))).state, "unreachable", "a 400 does not reject an Anthropic key");
});

test("google rejects on 400, 401 and 403 and accepts on 200", async () => {
  const cases: Mapping[] = [
    { status: 200, state: "accepted", credit: "unknown" },
    { status: 400, body: { error: { code: 400, status: "INVALID_ARGUMENT", message: "API key not valid" } }, state: "rejected", credit: "unknown" },
    { status: 401, state: "rejected", credit: "unknown" },
    { status: 403, state: "rejected", credit: "unknown" },
    { status: 429, state: "accepted", credit: "unknown" },
    { status: 500, state: "unreachable", credit: "unknown" },
  ];
  for (const mapping of cases) {
    const check = await checkWith("google", fakeKey("AIza"), fakeFetch(mapping.status, mapping.body ?? {}));
    assert.equal(check.state, mapping.state, String(mapping.status));
  }
  const invalid = await checkWith("google", fakeKey("AIza"), fakeFetch(400, { error: { code: 400, status: "INVALID_ARGUMENT" } }));
  assert.match(invalid.detail, /INVALID_ARGUMENT/u);
});

test("openrouter reads limit and limit_remaining: no limit is unknown credit, room is ok, nothing left is no credit", async () => {
  const cases: [string, string, string][] = [
    [JSON.stringify({ data: { limit: null, limit_remaining: null, usage: 3.2 } }), "accepted", "unknown"],
    [JSON.stringify({ data: { limit: 50, limit_remaining: 12.5, usage: 37.5 } }), "accepted", "ok"],
    [JSON.stringify({ data: { limit: 50, limit_remaining: 0, usage: 50 } }), "no-credit", "none"],
    [JSON.stringify({ data: { limit: 50, limit_remaining: -1, usage: 51 } }), "no-credit", "none"],
    ["not json", "accepted", "unknown"],
  ];
  for (const [body, state, credit] of cases) {
    const check = await checkWith("openrouter", fakeKey("sk-or-"), fakeFetchText(200, body));
    assert.equal(check.state, state, body);
    assert.equal(check.credit, credit, body);
  }
  for (const mapping of LISTING.filter((entry) => entry.status !== 200)) {
    assert.equal((await checkWith("openrouter", fakeKey("sk-or-"), fakeFetch(mapping.status))).state, mapping.state, String(mapping.status));
  }
});

test("a network error and a timeout are unreachable, and the detail says no more than the error name", async () => {
  const secret = fakeKey();
  const broken: FetchImpl = async (url) => {
    throw new TypeError(`fetch failed for ${url} with ${secret}`);
  };
  const failed = await checkWith("anthropic", secret, broken);
  assert.equal(failed.state, "unreachable");
  assert.match(failed.detail, /failed before an answer \(TypeError\)/u);
  assert.equal(failed.detail.includes(secret), false);
  const timedOut = await checkWith("openai", secret, neverAnswers, 30);
  assert.equal(timedOut.state, "unreachable");
  assert.match(timedOut.detail, /did not answer within/u);
});

test("a body that echoes the key never brings it into the detail", async () => {
  const secret = fakeKey();
  const echoes = [
    { error: { type: secret, message: `bad key ${secret}` } },
    { error: { type: "authentication_error", message: secret, code: secret } },
    { error: { status: secret.slice(0, 20) } },
  ];
  for (const body of echoes) {
    for (const status of [400, 401, 402, 403]) {
      for (const entry of PROVIDERS) {
        const check = await checkWith(entry.id, secret, fakeFetch(status, body));
        assert.equal(check.detail.includes(secret), false, `${entry.id} ${String(status)}`);
        assert.equal(check.detail.includes(secret.slice(7)), false, `${entry.id} ${String(status)}`);
      }
    }
  }
});

// --- the check flow ---------------------------------------------------------------------

test("checkKey writes key.checked, and a check younger than a day is reused without a request unless live", async () => {
  freshDirs();
  await setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, secret: fakeKey() });
  const calls: FakeCall[] = [];
  const fetchImpl = fakeFetch(200, {}, calls);
  const start = new Date("2026-11-20T10:00:00Z");
  const first = await checkKey("anthropic", GLOBAL_SCOPE, { fetchImpl, now: () => start });
  assert.equal(first.ok && first.cached, false);
  const later = await checkKey("anthropic", GLOBAL_SCOPE, { fetchImpl, now: () => new Date("2026-11-21T09:59:00Z") });
  assert.equal(later.ok && later.cached, true);
  assert.equal(later.ok && later.check.state, "accepted");
  assert.equal(calls.length, 1, "the cached check made no request");
  await checkKey("anthropic", GLOBAL_SCOPE, { fetchImpl, live: true, now: () => new Date("2026-11-21T09:59:30Z") });
  assert.equal(calls.length, 2, "--live asks again");
  const dayAfter = await checkKey("anthropic", GLOBAL_SCOPE, { fetchImpl, now: () => new Date("2026-11-22T10:00:00Z") });
  assert.equal(dayAfter.ok && dayAfter.cached, false);
  assert.equal(calls.length, 3);
  const checks = readLedger(openProject(GLOBAL_PROJECT)).filter((entry) => entry.type === "key.checked");
  assert.equal(checks.length, 3);
  assert.equal(checks[0]?.host, hostId());
});

test("a new key is a new fingerprint: the old key's check is not reused for it", async () => {
  freshDirs();
  const calls: FakeCall[] = [];
  await setKey({ provider: "openai", scope: GLOBAL_SCOPE, secret: fakeKey("sk-") });
  await checkKey("openai", GLOBAL_SCOPE, { fetchImpl: fakeFetch(200, {}, calls) });
  await setKey({ provider: "openai", scope: GLOBAL_SCOPE, secret: fakeKey("sk-") });
  const fresh = await checkKey("openai", GLOBAL_SCOPE, { fetchImpl: fakeFetch(200, {}, calls) });
  assert.equal(fresh.ok && fresh.cached, false);
  assert.equal(calls.length, 2);
});

test("rejected and no credit block the key; accepted ends the block; unreachable never blocks and never unblocks", async () => {
  freshDirs();
  await setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, secret: fakeKey() });
  const print = listKeys()[0]?.fingerprint ?? "";
  const live = { live: true };
  await checkKey("anthropic", GLOBAL_SCOPE, { ...live, fetchImpl: fakeFetch(503) });
  assert.equal(activeBlock(readKeyView(), print), undefined, "unreachable does not block");
  await checkKey("anthropic", GLOBAL_SCOPE, { ...live, fetchImpl: fakeFetch(401) });
  assert.equal(activeBlock(readKeyView(), print)?.reason, "rejected");
  await checkKey("anthropic", GLOBAL_SCOPE, { ...live, fetchImpl: fakeFetch(401) });
  await checkKey("anthropic", GLOBAL_SCOPE, { ...live, fetchImpl: fakeFetch(500) });
  assert.equal(activeBlock(readKeyView(), print)?.reason, "rejected", "unreachable does not unblock");
  await checkKey("anthropic", GLOBAL_SCOPE, { ...live, fetchImpl: fakeFetch(200) });
  assert.equal(activeBlock(readKeyView(), print), undefined);
  await checkKey("anthropic", GLOBAL_SCOPE, { ...live, fetchImpl: fakeFetch(402) });
  assert.equal(activeBlock(readKeyView(), print)?.reason, "no-credit");
  const types = readLedger(openProject(GLOBAL_PROJECT)).map((entry) => entry.type);
  assert.deepEqual(types, ["key.set", "key.checked", "key.checked", "key.blocked", "key.checked", "key.checked", "key.checked", "key.unblocked", "key.checked", "key.blocked"], "a repeated rejection writes no second block");
});

test("an accepted check does not end a budget block; the operator and a higher budget do", async () => {
  freshDirs();
  await setKey({ provider: "openrouter", scope: GLOBAL_SCOPE, secret: fakeKey("sk-or-") });
  const print = listKeys()[0]?.fingerprint ?? "";
  setBudget("openrouter", GLOBAL_SCOPE, 10);
  appendLine(openProject(GLOBAL_PROJECT), { who: "t", type: "key.blocked", fingerprint: print, reason: "budget", until: "2099-01-01T00:00:00.000Z", detail: "spent 10.20 of 10" });
  await checkKey("openrouter", GLOBAL_SCOPE, { live: true, fetchImpl: fakeFetch(200, { data: { limit: null, limit_remaining: null } }) });
  assert.equal(activeBlock(readKeyView(), print)?.reason, "budget");
  setBudget("openrouter", GLOBAL_SCOPE, 5);
  assert.equal(activeBlock(readKeyView(), print)?.reason, "budget", "a lower budget does not end it");
  setBudget("openrouter", GLOBAL_SCOPE, 20);
  assert.equal(activeBlock(readKeyView(), print), undefined, "a higher budget ends it");
  appendLine(openProject(GLOBAL_PROJECT), { who: "t", type: "key.blocked", fingerprint: print, reason: "budget", until: "2099-01-01T00:00:00.000Z", detail: "spent" });
  assert.equal(unblockKey("openrouter", GLOBAL_SCOPE)?.reason, "budget");
  assert.equal(activeBlock(readKeyView(), print), undefined);
  assert.equal(unblockKey("openrouter", GLOBAL_SCOPE), null, "nothing to unblock");
});

// --- the view (pure) --------------------------------------------------------------------

test("keyView: per host, provider and scope the current key; removed keys go; the last check is per host", () => {
  const lines = [
    line("key.set", "host-a", "2026-11-01T00:00:00.000Z", { provider: "anthropic", scope: "global", label: "a", fingerprint: "aaaaaaaaaaaa" }),
    line("key.set", "host-b", "2026-11-01T00:01:00.000Z", { provider: "anthropic", scope: "global", label: "b", fingerprint: "aaaaaaaaaaaa" }),
    line("key.set", "host-b", "2026-11-01T00:02:00.000Z", { provider: "openai", scope: "workspace:w", label: "", fingerprint: "bbbbbbbbbbbb" }),
    line("key.checked", "host-a", "2026-11-02T00:00:00.000Z", { provider: "anthropic", scope: "global", fingerprint: "aaaaaaaaaaaa", state: "accepted", credit: "unknown", detail: "ok" }),
    line("key.removed", "host-b", "2026-11-03T00:00:00.000Z", { provider: "openai", scope: "workspace:w" }),
    line("key.set", "host-a", "2026-11-04T00:00:00.000Z", { provider: "anthropic", scope: "global", label: "a2", fingerprint: "cccccccccccc" }),
  ];
  const view = keyView(lines, new Date("2026-11-05T00:00:00Z"));
  const slots = view.keys.map((fact) => `${fact.host} ${fact.provider} ${fact.scope} ${fact.fingerprint} ${fact.lastCheck?.state ?? "-"}`);
  assert.deepEqual(slots.toSorted(), ["host-a anthropic global cccccccccccc -", "host-b anthropic global aaaaaaaaaaaa -"]);
});

test("keyView: a block is per fingerprint on every host and ends at until, on key.unblocked, or with a later accepted check anywhere", () => {
  const print = "aaaaaaaaaaaa";
  const set = line("key.set", "host-a", "2026-11-01T00:00:00.000Z", { provider: "anthropic", scope: "global", label: "", fingerprint: print });
  const setB = line("key.set", "host-b", "2026-11-01T00:00:01.000Z", { provider: "anthropic", scope: "global", label: "", fingerprint: print });
  const blocked = line("key.blocked", "host-a", "2026-11-02T00:00:00.000Z", { fingerprint: print, reason: "rejected", detail: "401" });
  const now = new Date("2026-11-10T00:00:00Z");
  const view = keyView([set, setB, blocked], now);
  assert.deepEqual(view.keys.map((fact) => fact.blocked?.reason), ["rejected", "rejected"], "both hosts see the block");
  const acceptedOnB = line("key.checked", "host-b", "2026-11-03T00:00:00.000Z", { fingerprint: print, state: "accepted", credit: "unknown", detail: "" });
  assert.equal(activeBlock(keyView([set, blocked, acceptedOnB], now), print), undefined, "a later accepted check on another host ends it");
  const acceptedBefore = line("key.checked", "host-b", "2026-11-01T12:00:00.000Z", { fingerprint: print, state: "accepted", credit: "unknown", detail: "" });
  assert.equal(activeBlock(keyView([set, acceptedBefore, blocked], now), print)?.reason, "rejected", "an earlier one does not");
  const unreachable = line("key.checked", "host-b", "2026-11-03T00:00:00.000Z", { fingerprint: print, state: "unreachable", credit: "unknown", detail: "" });
  assert.equal(activeBlock(keyView([set, blocked, unreachable], now), print)?.reason, "rejected");
  const unblocked = line("key.unblocked", "host-b", "2026-11-03T00:00:00.000Z", { fingerprint: print, by: "operator" });
  assert.equal(activeBlock(keyView([set, blocked, unblocked], now), print), undefined);
  const timed = line("key.blocked", "host-a", "2026-11-02T00:00:00.000Z", { fingerprint: print, reason: "no-credit", until: "2026-11-05T00:00:00.000Z", detail: "" });
  assert.equal(activeBlock(keyView([set, timed], new Date("2026-11-04T23:59:00Z")), print)?.reason, "no-credit");
  assert.equal(activeBlock(keyView([set, timed], new Date("2026-11-05T00:00:00Z")), print), undefined, "it ends at until");
});

test("keyView: a budget block ends only at until, by the operator or reset, or by a higher budget", () => {
  const print = "dddddddddddd";
  const budget = line("key.budget", "host-a", "2026-11-01T00:00:00.000Z", { fingerprint: print, monthly_usd: 10, reset_day: 1 });
  const blocked = line("key.blocked", "host-b", "2026-11-02T00:00:00.000Z", { fingerprint: print, reason: "budget", until: "2026-12-01T00:00:00.000Z", detail: "spent" });
  const now = new Date("2026-11-10T00:00:00Z");
  const after = (type: string, payload: { [key: string]: JsonValue }): LedgerLine => line(type, "host-a", "2026-11-03T00:00:00.000Z", payload);
  assert.equal(activeBlock(keyView([budget, blocked], now), print)?.reason, "budget");
  assert.equal(activeBlock(keyView([budget, blocked, after("key.checked", { fingerprint: print, state: "accepted", credit: "ok", detail: "" })], now), print)?.reason, "budget", "an accepted check does not end it");
  assert.equal(activeBlock(keyView([budget, blocked, after("key.unblocked", { fingerprint: print, by: "check" })], now), print)?.reason, "budget", "nor an unblock by check");
  assert.equal(activeBlock(keyView([budget, blocked, after("key.unblocked", { fingerprint: print, by: "operator" })], now), print), undefined);
  assert.equal(activeBlock(keyView([budget, blocked, after("key.unblocked", { fingerprint: print, by: "reset" })], now), print), undefined);
  assert.equal(activeBlock(keyView([budget, blocked, after("key.budget", { fingerprint: print, monthly_usd: 10, reset_day: 1 })], now), print)?.reason, "budget", "the same budget does not end it");
  assert.equal(activeBlock(keyView([budget, blocked, after("key.budget", { fingerprint: print, monthly_usd: 15, reset_day: 1 })], now), print), undefined, "a higher one does");
  assert.equal(activeBlock(keyView([budget, blocked, after("key.budget", { fingerprint: print, monthly_usd: 0, reset_day: 1 })], now), print), undefined, "clearing the budget does");
  assert.equal(activeBlock(keyView([budget, blocked], new Date("2026-12-01T00:00:00Z")), print), undefined, "until ends it");
  const view = keyView([budget, after("key.budget", { fingerprint: print, monthly_usd: 0, reset_day: 1 })], now);
  assert.equal(view.budgets[print], undefined, "monthly_usd 0 clears the budget");
});

// --- spend ------------------------------------------------------------------------------

test("periodStart and nextReset follow the reset day in UTC, across a month and a year", () => {
  assert.equal(periodStart(new Date("2026-11-20T10:00:00Z"), 15).toISOString(), "2026-11-15T00:00:00.000Z");
  assert.equal(periodStart(new Date("2026-11-10T10:00:00Z"), 15).toISOString(), "2026-10-15T00:00:00.000Z");
  assert.equal(periodStart(new Date("2026-01-03T00:00:00Z"), 5).toISOString(), "2025-12-05T00:00:00.000Z");
  assert.equal(periodStart(new Date("2026-11-15T00:00:00Z"), 15).toISOString(), "2026-11-15T00:00:00.000Z");
  assert.equal(nextReset(new Date("2026-12-20T00:00:00Z"), 15).toISOString(), "2027-01-15T00:00:00.000Z");
});

test("monthSpend sums cost_usd of run.cost lines with this key since the last reset day; run.completed does not count", () => {
  const print = "eeeeeeeeeeee";
  const run = (at: string, payload: { [key: string]: JsonValue }): LedgerLine => ({ ...line("run.cost", "host-a", at, payload), project: "p" });
  const lines = [
    run("2026-11-14T23:59:59.000Z", { key: print, cost_usd: 100 }),
    run("2026-11-15T00:00:00.000Z", { key: print, cost_usd: 1.25 }),
    run("2026-11-16T00:00:00.000Z", { key: print, cost_usd: 2 }),
    run("2026-11-16T01:00:00.000Z", { key: print }),
    run("2026-11-16T02:00:00.000Z", { key: "ffffffffffff", cost_usd: 50 }),
    run("2026-11-16T03:00:00.000Z", { cost_usd: 50 }),
    { ...line("run.started", "host-a", "2026-11-16T04:00:00.000Z", { key: print, cost_usd: 9 }), project: "p" },
    { ...line("run.completed", "host-a", "2026-11-16T05:00:00.000Z", { key: print, cost_usd: 11 }), project: "p" },
    run("2026-11-20T12:00:00.000Z", { key: print, cost_usd: 0.5 }),
    run("2026-11-21T00:00:00.000Z", { key: print, cost_usd: 0.25 }),
    run("2026-11-21T00:00:01.000Z", { key: print, cost_usd: 7 }),
    run("2026-11-16T06:00:00.000Z", { key: print, cost_usd: -40 }),
    run("2026-11-16T07:00:00.000Z", { key: print, cost_usd: "12" }),
    { ...run("2026-11-16T08:00:00.000Z", { key: print, cost_usd: 30 }), at: "not a time" },
  ];
  const now = new Date("2026-11-20T00:00:00Z");
  assert.equal(monthSpend(lines, print, now, 15), 4, "a line up to one day ahead counts (another machine's clock); later ones, negative and non-number costs do not");
  assert.equal(monthSpend(lines, print, new Date("2026-11-14T23:59:59Z"), 15), 101.25, "before the reset, the old month, and a line up to a day ahead");
  assert.equal(monthSpend(lines, print, now, 1), 104);
  const odd = [run("2026-11-16T00:00:00.000Z", { key: print, cost_usd: 1 }), { ...run("2026-11-16T00:00:00.000Z", { key: print }), cost_usd: Number.NaN }, { ...run("2026-11-16T00:00:00.000Z", { key: print }), cost_usd: Number.POSITIVE_INFINITY }];
  assert.equal(monthSpend(odd, print, now, 15), 1, "NaN and Infinity cost nothing");
});

test("readMonthSpend walks every project's ledger and _global, and a resumed run's two lines both count", () => {
  freshDirs();
  const print = "121212121212";
  for (const [name, cost] of [["one", 1.5], ["two", 2.5]] as const) {
    appendLine(openProject(name, { create: true }), { who: "t", type: "run.cost", run: "R1", key: print, cost_usd: cost });
  }
  appendLine(openProject("two"), { who: "t", type: "run.cost", run: "R1", key: print, cost_usd: 0.5 });
  appendLine(openProject(GLOBAL_PROJECT, { create: true }), { who: "t", type: "run.cost", run: "CHECK", key: print, cost_usd: 0.25 });
  const now = new Date(Date.now() + 1000);
  assert.equal(readMonthSpend(print, now, now.getUTCDate() > 28 ? 28 : now.getUTCDate()), 4.75);
});

test("the key files live in <config>/keys (0700); files left directly in the config dir by an earlier build move there once", async () => {
  freshDirs();
  const config = process.env.DARIUS_CONFIG_DIR ?? "";
  const value = fakeKey();
  await setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, secret: value });
  assert.equal(keysFile(), join(config, "keys", "keys.json"));
  assert.equal(masterKeyFile(), join(config, "keys", "master.key"));
  assert.equal(statSync(join(config, "keys")).mode & 0o777, 0o700);
  for (const name of ["keys.json", "master.key"]) renameSync(join(config, "keys", name), join(config, name));
  const resolved = await resolveKey("anthropic", "p");
  assert.equal(resolved.ok ? resolved.secret.reveal() : resolved.detail, value, "the old files are read after the move");
  for (const name of ["keys.json", "master.key"]) {
    assert.equal(existsSync(join(config, name)), false, `${name} left the config dir`);
    assert.equal(statSync(join(config, "keys", name)).mode & 0o777, 0o600);
  }
  // A file the folder holds already wins: an old copy next to it stays where it is.
  writeFileSync(join(config, "keys.json"), "{stale", { mode: 0o600 });
  assert.equal(listKeys().length, 1);
  assert.equal(existsSync(join(config, "keys.json")), true);
});

// --- review fixes (0.146.0) ---------------------------------------------------------------

test("keyView: a no-credit block ends only on an accepted check that reports credit ok, by the operator, or at until; credit unknown never ends it", () => {
  const print = "abababababab";
  const set = line("key.set", "host-a", "2026-11-01T00:00:00.000Z", { provider: "anthropic", scope: "global", label: "", fingerprint: print });
  const blocked = line("key.blocked", "host-a", "2026-11-02T00:00:00.000Z", { fingerprint: print, reason: "no-credit", until: "2026-11-03T00:00:00.000Z", detail: "" });
  const now = new Date("2026-11-02T12:00:00Z");
  const after = (type: string, payload: { [key: string]: JsonValue }): LedgerLine => line(type, "host-b", "2026-11-02T06:00:00.000Z", payload);
  const unknown = after("key.checked", { fingerprint: print, state: "accepted", credit: "unknown", detail: "" });
  assert.equal(activeBlock(keyView([set, blocked, unknown], now), print)?.reason, "no-credit", "Anthropic's check cannot see credit");
  assert.equal(activeBlock(keyView([set, blocked, unknown, after("key.unblocked", { fingerprint: print, by: "check" })], now), print)?.reason, "no-credit", "nor an old unblock by check");
  assert.equal(activeBlock(keyView([set, blocked, after("key.checked", { fingerprint: print, state: "accepted", credit: "ok", detail: "" })], now), print), undefined);
  assert.equal(activeBlock(keyView([set, blocked, after("key.unblocked", { fingerprint: print, by: "operator" })], now), print), undefined);
  assert.equal(activeBlock(keyView([set, blocked], new Date("2026-11-03T00:00:00Z")), print), undefined, "it ends after a day, so darius tries again");
});

test("checkKey: an Anthropic check with credit unknown does not end a no-credit block and writes no unblock; OpenRouter with credit ok does", async () => {
  freshDirs();
  await setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, secret: fakeKey() });
  const print = listKeys()[0]?.fingerprint ?? "";
  appendLine(openProject(GLOBAL_PROJECT, { create: true }), { who: "t", type: "key.blocked", fingerprint: print, reason: "no-credit", until: "2099-01-01T00:00:00.000Z", detail: "no credit" });
  await checkKey("anthropic", GLOBAL_SCOPE, { live: true, fetchImpl: fakeFetch(200) });
  assert.equal(activeBlock(readKeyView(), print)?.reason, "no-credit");
  assert.equal(readLedger(openProject(GLOBAL_PROJECT)).filter((entry) => entry.type === "key.unblocked").length, 0);
  await setKey({ provider: "openrouter", scope: GLOBAL_SCOPE, secret: fakeKey("sk-or-") });
  const orPrint = listKeys().find((record) => record.provider === "openrouter")?.fingerprint ?? "";
  appendLine(openProject(GLOBAL_PROJECT), { who: "t", type: "key.blocked", fingerprint: orPrint, reason: "no-credit", detail: "no credit" });
  await checkKey("openrouter", GLOBAL_SCOPE, { live: true, fetchImpl: fakeFetch(200, { data: { limit: 10, limit_remaining: 4 } }) });
  assert.equal(activeBlock(readKeyView(), orPrint), undefined);
});

test("operatorAllowsOverBudget: only an operator unblock after both the newest budget block of the period and the newest budget change", () => {
  const print = "cdcdcdcdcdcd";
  const from = new Date("2026-11-01T00:00:00Z");
  let minute = 0;
  const at = (type: string, payload: { [key: string]: JsonValue } = {}): LedgerLine => {
    minute += 1;
    return line(type, "host-a", new Date(Date.parse("2026-11-05T00:00:00Z") + minute * 60_000).toISOString(), { fingerprint: print, ...payload });
  };
  const budget = (usd: number): LedgerLine => at("key.budget", { monthly_usd: usd, reset_day: 1 });
  const block = (): LedgerLine => at("key.blocked", { reason: "budget", monthly_usd: 25, detail: "" });
  const operator = (): LedgerLine => at("key.unblocked", { by: "operator" });
  const allows = (lines: LedgerLine[]): boolean => operatorAllowsOverBudget(lines, print, from);
  assert.equal(allows([budget(25), block()]), false, "a block alone");
  assert.equal(allows([budget(25), block(), operator()]), true, "the plain unblock");
  assert.equal(allows([budget(25), block(), budget(50), budget(25)]), false, "raised and lowered again: no unblock");
  assert.equal(allows([budget(25), block(), budget(0), budget(25)]), false, "cleared and set again: no unblock");
  assert.equal(allows([budget(25), block(), operator(), budget(20)]), false, "a budget change after the unblock ends it");
  assert.equal(allows([budget(25), operator()]), false, "nothing to unblock in this period");
  assert.equal(allows([budget(25), block(), at("key.unblocked", { by: "check" })]), false, "only the operator");
  const lastMonth = line("key.blocked", "host-a", "2026-10-20T00:00:00.000Z", { fingerprint: print, reason: "budget", detail: "" });
  const lastUnblock = line("key.unblocked", "host-a", "2026-10-21T00:00:00.000Z", { fingerprint: print, by: "operator" });
  assert.equal(operatorAllowsOverBudget([line("key.budget", "host-a", "2026-10-01T00:00:00.000Z", { fingerprint: print, monthly_usd: 25 }), lastMonth, lastUnblock], print, from), false, "last period's unblock does not carry over");
});

test("readMonthSpend: one key on two hosts spends one budget, from the lines of both host ledgers", () => {
  freshDirs();
  const print = "efefefefefef";
  const project = openProject("two-hosts", { create: true });
  appendLine(project, { who: "t", type: "run.cost", run: "R1", key: print, cost_usd: 1.5 });
  const at = new Date(Date.now() - 1000).toISOString();
  const other = { v: 1, id: ulid(Date.parse(at)), at, host: "host-other", who: "t", project: "two-hosts", type: "run.cost", run: "R2", key: print, cost_usd: 2.25 };
  mkdirSync(join(project.root, "ledger", "host-other"), { recursive: true });
  writeFileSync(join(project.root, "ledger", "host-other", "open.jsonl"), `${JSON.stringify(other)}\n`);
  const now = new Date();
  assert.equal(readMonthSpend(print, now, 1), 3.75);
});

test("a symlinked keys folder is refused with a clear message, and so is a symlinked key file before a write", async () => {
  const dir = freshDirs();
  const config = process.env.DARIUS_CONFIG_DIR ?? "";
  const elsewhere = join(dir, "elsewhere");
  mkdirSync(elsewhere, { recursive: true, mode: 0o700 });
  mkdirSync(config, { recursive: true, mode: 0o700 });
  symlinkSync(elsewhere, join(config, "keys"));
  await assert.rejects(setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, secret: fakeKey() }), /the keys folder is a symlink/u);
  assert.throws(() => listKeys(), /the keys folder is a symlink/u);
  assert.deepEqual(readdirSync(elsewhere), [], "nothing was written through the link");
  rmSync(join(config, "keys"));
  writeFileSync(join(config, "keys"), "");
  await assert.rejects(setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, secret: fakeKey() }), /the keys folder is not a folder/u);
  rmSync(join(config, "keys"));
  await setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, secret: fakeKey() });
  const target = join(dir, "target.json");
  writeFileSync(target, readFileSync(keysFile()), { mode: 0o600 });
  rmSync(keysFile());
  symlinkSync(target, keysFile());
  await assert.rejects(setKey({ provider: "openai", scope: GLOBAL_SCOPE, secret: fakeKey("sk-") }), /symlink or not a plain file/u);
  rmSync(keysFile());
  rmSync(masterKeyFile());
  symlinkSync(join(dir, "nowhere.key"), masterKeyFile());
  await assert.rejects(setKey({ provider: "openai", scope: GLOBAL_SCOPE, secret: fakeKey("sk-") }), /symlink or not a plain file/u);
  assert.equal(existsSync(join(dir, "nowhere.key")), false, "no master key was made through the link");
});

test("an empty or broken keys.json is a BrokenKeysFileError with the path and the remedy; --replace-broken moves it aside (0600) and starts a new one", async () => {
  freshDirs();
  await setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, secret: fakeKey() });
  for (const content of ["", "   \n", "{half", JSON.stringify([1])]) {
    writeFileSync(keysFile(), content, { mode: 0o600 });
    assert.throws(() => listKeys(), (error: Error) => error instanceof BrokenKeysFileError && error.message.includes(keysFile()) && /--replace-broken/u.test(error.message), JSON.stringify(content));
    await assert.rejects(setKey({ provider: "openai", scope: GLOBAL_SCOPE, secret: fakeKey("sk-") }), BrokenKeysFileError);
  }
  writeFileSync(keysFile(), "", { mode: 0o600 });
  const secret = fakeKey("sk-");
  await setKey({ provider: "openai", scope: GLOBAL_SCOPE, secret, replaceBroken: true });
  assert.deepEqual(listKeys().map((record) => record.provider), ["openai"]);
  const resolved = await resolveKey("openai", "p");
  assert.ok(resolved.ok && resolved.secret.reveal() === secret);
  const aside = readdirSync(join(process.env.DARIUS_CONFIG_DIR ?? "", "keys")).filter((name) => name.startsWith("keys.json.broken-"));
  assert.equal(aside.length, 1);
  assert.equal(statSync(join(process.env.DARIUS_CONFIG_DIR ?? "", "keys", aside[0] ?? "")).mode & 0o777, 0o600);
});

test("a missing or broken master.key while keys exist is its own message: the stored keys must be set again", async () => {
  freshDirs();
  await setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, secret: fakeKey() });
  assert.equal(masterKeyProblem(), undefined);
  writeFileSync(masterKeyFile(), "too short\n", { mode: 0o600 });
  assert.match(masterKeyProblem() ?? "", /the master key is broken, so the 1 stored key\(s\) in .* cannot be read any more and must be set again\. Run darius key set <provider> --replace-broken/u);
  const broken = await resolveKey("anthropic", "p");
  assert.ok(!broken.ok && broken.reason === "unreadable" && /master key is broken/u.test(broken.detail));
  await assert.rejects(setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, secret: fakeKey() }), /master key is broken/u);
  const secret = fakeKey();
  await setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, secret, replaceBroken: true });
  const fixed = await resolveKey("anthropic", "p");
  assert.ok(fixed.ok && fixed.secret.reveal() === secret, "a new master key, and the key set again");
  rmSync(masterKeyFile());
  assert.match(masterKeyProblem() ?? "", /the master key is missing, so the 1 stored key\(s\) .* must be set again/u);
});

test("the key file write flushes before the rename: the folder holds no temp file after a write", async () => {
  freshDirs();
  await setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, secret: fakeKey() });
  await setKey({ provider: "openai", scope: GLOBAL_SCOPE, secret: fakeKey("sk-") });
  assert.deepEqual(readdirSync(join(process.env.DARIUS_CONFIG_DIR ?? "", "keys")).filter((name) => name.includes(".tmp-")), []);
});

/** What fetch does with redirect "error" when the server redirects: it rejects with a TypeError. */
const refusesRedirect: FetchImpl = async () => {
  throw new TypeError("redirect mode is set to error");
};

test("a live check never follows a redirect: every request says redirect error, and a redirect or a refused one is unreachable", async () => {
  for (const entry of PROVIDERS) {
    const seen: CheckRequest[] = [];
    const recording: FetchImpl = async (_url, init) => {
      seen.push(init);
      return { status: 200, text: async () => "{}" };
    };
    await checkWith(entry.id, fakeKey("sk-"), recording);
    assert.equal(seen[0]?.redirect, "error", entry.id);
    for (const status of [301, 302, 307, 308]) {
      const check = await checkWith(entry.id, fakeKey("sk-"), fakeFetch(status));
      assert.equal(check.state, "unreachable", `${entry.id} ${String(status)}`);
    }
    const check = await checkWith(entry.id, fakeKey("sk-"), refusesRedirect);
    assert.equal(check.state, "unreachable");
    assert.match(check.detail, /failed before an answer \(TypeError\)/u);
  }
});
