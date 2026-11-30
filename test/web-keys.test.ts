/**
 * The Keys tab and the key lines of the machine pages (0.146.0): the status
 * sentence for each mix of states, what needs attention and its fix, the
 * spend against a budget, the "Keys" line of a machine, the Needs you count
 * and its list (they must agree), the key items of a machine page, the
 * loader of src/web/keys.ts on a real sandbox store, and the page rendered
 * from the demo. Every key and fingerprint here is a placeholder.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { webcrypto } from "node:crypto";

const sandbox = mkdtempSync(join(tmpdir(), "darius-web-keys-test-"));
process.env.DARIUS_CONFIG_DIR = join(sandbox, "config");
process.env.DARIUS_STATE_DIR = join(sandbox, "state");
delete process.env.DARIUS_RUN;
delete process.env.DARIUS_RUN_POLICY;
test.after(() => rmSync(sandbox, { recursive: true, force: true }));

import type { HostStatus, KeyNeed, KeyRow, KeysStatus, LoginStatus, ProjectStatus } from "../src/web/api.ts";

const lib = await import("../web/app/lib/keys.ts");
const { needGroups, needHeadline } = await import("../web/app/lib/home.ts");
const { homeView, needCounts } = await import("./helpers/home-inbox.ts");
const { headlineWords } = await import("../web/app/lib/headline.ts");
const { machineAttention, machineFacts } = await import("../web/app/lib/machines.ts");
const look = await import("../web/app/lib/look.ts");
const { sentenceText } = await import("../web/app/lib/sentence.ts");

const NEXT = "2026-12-01T00:00:00.000Z";

function row(change: Partial<KeyRow> = {}): KeyRow {
  return { host: "host-a", self: true, provider: "anthropic", providerLabel: "Anthropic", workspace: null, label: "", fingerprint: "a1b2c3d4e5f6", state: "accepted", words: "accepted, credit unknown", checkedAt: "2026-11-28T08:00:00.000Z", blockedUntil: null, budget: null, ...change };
}

function keys(rows: KeyRow[], change: Partial<KeysStatus> = {}): KeysStatus {
  return { host: "host-a", providers: [{ id: "anthropic", label: "Anthropic" }], workspaces: ["shop"], keys: rows, unreadable: null, budgetWarn: 0.8, ...change };
}

const REJECTED = row({ provider: "openai", providerLabel: "OpenAI", workspace: "shop", fingerprint: "0f9e8d7c6b5a", state: "rejected", words: "rejected by the provider" });
const NO_CREDIT = row({ provider: "openrouter", providerLabel: "OpenRouter", fingerprint: "222222222222", state: "no-credit", words: "no credit left" });
const USED_UP = row({ provider: "google", providerLabel: "Google Gemini", fingerprint: "333333333333", state: "budget", words: "budget used up until 2026-12-01", blockedUntil: "2026-12-01", budget: { monthlyUsd: 20, resetDay: 1, spendUsd: 20.5, nextReset: NEXT } });

// --- the status sentence ---------------------------------------------------------------------------

test("the status sentence for each mix of states", () => {
  assert.equal(lib.keysSentence(keys([])), "No key is set on this machine. Runs use the Claude plan login.");
  assert.equal(lib.keysSentence(keys([row()])), "1 key on this machine: 1 accepted.");
  assert.equal(lib.keysSentence(keys([row(), REJECTED])), "2 keys on this machine: 1 accepted, 1 rejected by the provider.");
  assert.equal(lib.keysSentence(keys([row(), REJECTED, NO_CREDIT, USED_UP])), "4 keys on this machine: 1 accepted, 1 rejected by the provider, 1 with no credit left, 1 with the budget used up.");
  assert.equal(lib.keysSentence(keys([row({ state: "unreachable", words: "provider not reachable (does not block)" }), row({ fingerprint: "444444444444", provider: "openai", providerLabel: "OpenAI", state: "not-checked", words: "not checked yet" })])), "2 keys on this machine: 1 not reachable at the last check, 1 not checked yet.");
  assert.equal(lib.keysSentence(keys([row()], { unreadable: "keys.json is readable by others" })), "The keys of this machine cannot be read.");
  assert.equal(lib.keysSentence(keys([row({ self: false, host: "host-b" })])), "No key is set on this machine. Runs use the Claude plan login.", "a key of another machine is not a key of this one");
});

// --- the table words -------------------------------------------------------------------------------

test("a budget reads as spend of budget, with the reset day as an ordinal; no budget and another machine's budget say so", () => {
  const budget = (spendUsd: number | null, resetDay = 1) => ({ monthlyUsd: 200, resetDay, spendUsd, nextReset: NEXT });
  assert.equal(lib.budgetWords(row({ budget: budget(12.4) })), "12.40 of 200 USD, resets on the 1st");
  assert.equal(lib.budgetWords(row({ budget: budget(0, 22) })), "0.00 of 200 USD, resets on the 22nd");
  assert.equal(lib.budgetWords(row({ budget: { monthlyUsd: 7.5, resetDay: 3, spendUsd: 1, nextReset: NEXT } })), "1.00 of 7.50 USD, resets on the 3rd");
  assert.equal(lib.budgetWords(row()), "no budget");
  assert.equal(lib.budgetWords(row({ self: false, budget: budget(null, 15) })), "budget 200 USD, resets on the 15th", "the spend of another machine is not known here");
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 28].map(lib.ordinal), ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "28th"]);
  assert.equal(lib.budgetShare(row({ budget: budget(50) })), 0.25);
  assert.equal(lib.budgetShare(row()), null);
  assert.equal(lib.budgetShare(row({ budget: budget(null) })), null);
});

test("each state has its mark, and the words keep the CLI's wording with a capital", () => {
  assert.deepEqual([row(), REJECTED, NO_CREDIT, USED_UP, row({ state: "unreachable" }), row({ state: "not-checked" })].map(lib.keyMark), ["ok", "failed", "failed", "attention", "quiet", "quiet"]);
  assert.equal(lib.keyWords(REJECTED), "Rejected by the provider");
  assert.equal(lib.usedFor(row()), "all workspaces");
  assert.equal(lib.usedFor(REJECTED), "the workspace shop");
});

// --- needs attention -------------------------------------------------------------------------------

test("needs attention: a rejected key, no credit, a used up budget and a budget above 80 percent, each with its fix; a healthy key adds nothing", () => {
  const near = row({ fingerprint: "555555555555", provider: "openai", providerLabel: "OpenAI", workspace: "shop", budget: { monthlyUsd: 100, resetDay: 1, spendUsd: 85, nextReset: NEXT } });
  const calm = row({ fingerprint: "666666666666", budget: { monthlyUsd: 100, resetDay: 1, spendUsd: 40, nextReset: NEXT } });
  assert.deepEqual(lib.keyAttention(keys([row(), calm])), []);
  const items = lib.keyAttention(keys([REJECTED, NO_CREDIT, USED_UP, near, calm]));
  assert.deepEqual(items.map((item) => [item.lead, item.fix, item.state]), [
    ["Rejected", "replace", "failed"],
    ["No credit", "check", "failed"],
    ["Budget used up", "budget", "attention"],
    ["Budget nearly used", "budget", "attention"],
  ]);
  assert.equal(items[0]?.text, "The OpenAI key for the workspace shop was rejected by the provider. Runs that need it stop. Set a new key.");
  assert.equal(items[1]?.text, "The OpenRouter key for all workspaces has no credit left. Add credit with the provider, then check it again.");
  assert.equal(items[2]?.text, "The Google Gemini key for all workspaces has used up its monthly budget until 2026-12-01. Raise the budget or unblock it.");
  assert.equal(items[3]?.text, "The OpenAI key for the workspace shop has used 85 percent of its monthly budget. Raise the budget before it runs out.");
  const unreadable = lib.keyAttention(keys([], { unreadable: "keys.json is readable by others: chmod 600 it" }));
  assert.deepEqual(unreadable.map((item) => [item.lead, item.fix]), [["Cannot be read", "none"]]);
  assert.deepEqual(lib.keyAttention(keys([row({ self: false, host: "host-b", state: "rejected", words: "rejected by the provider" })])), [], "another machine's key is that machine's to fix");
});

test("the page warns from the budgetWarn of its data, the share the server sends, not a value of its own", () => {
  const near = row({ budget: { monthlyUsd: 10, resetDay: 1, spendUsd: 6, nextReset: NEXT } });
  assert.deepEqual(lib.keyAttention(keys([near])), [], "60 percent is below 80");
  const early = lib.keyAttention(keys([near], { budgetWarn: 0.5 }));
  assert.equal(early.length, 1);
  assert.equal(early[0]?.lead, "Budget nearly used");
});

// --- the Keys line of a machine --------------------------------------------------------------------

test("the Keys line of a machine: the count and the worst state in words", () => {
  assert.deepEqual(lib.machineKeys([]), { count: 0, worst: null, text: "none set" });
  assert.equal(lib.machineKeys([row()]).text, "1 key, accepted, credit unknown");
  assert.equal(lib.machineKeys([row(), row({ fingerprint: "777777777777", provider: "openai", providerLabel: "OpenAI" })]).text, "2 keys, accepted, credit unknown");
  assert.equal(lib.machineKeys([row(), REJECTED]).text, "2 keys, 1 rejected by the provider");
  assert.equal(lib.machineKeys([row(), USED_UP, NO_CREDIT]).worst, "no credit left", "no credit outranks a used up budget");
  assert.equal(lib.machineKeys([row(), row({ state: "not-checked", words: "not checked yet" })]).worst, "not checked yet");
});

// --- Needs you ---------------------------------------------------------------------------------------

function project(name: string): ProjectStatus {
  return { name, icon: null, checkout: null, maxMode: null, lastSync: null, rituals: [], runs: [], vigils: [], milestones: [], milestonesArchived: 0, findings: { needsYou: 0, open: 0 }, candles: { lit: 0 }, error: null };
}

function statusOf(needs: KeyNeed[]): HostStatus {
  return { host: "host-a", version: "9.9.9", generatedAt: "2026-11-28T09:00:00.000Z", today: "2026-11-28", utcOffset: 0, profiles: [], projects: [project("shop"), project("docs")], hosts: [], keys: needs };
}

const GLOBAL_NEED: KeyNeed = { provider: "anthropic", providerLabel: "Anthropic", workspace: null, reason: "no-credit", until: null };
const SHOP_NEED: KeyNeed = { provider: "openai", providerLabel: "OpenAI", workspace: "shop", reason: "rejected", until: null };
const BUDGET_NEED: KeyNeed = { provider: "google", providerLabel: "Google Gemini", workspace: "docs", reason: "budget", until: "2026-12-01" };

test("Needs you: one card for each blocked key, and the badge, the headline and the list agree", () => {
  const status = statusOf([GLOBAL_NEED, SHOP_NEED, BUDGET_NEED]);
  const view = homeView(status, () => null);
  assert.equal(view.needs.length, 3, "one card for each key");
  assert.equal(view.needTotal, 3);
  assert.equal(needCounts(status).total, 3, "the badge of Places says the same number");
  assert.deepEqual(needCounts(status).byProject, { shop: 1, docs: 1 }, "a key for all workspaces belongs to no workspace");
  assert.equal(headlineWords(needHeadline(view.needParts, null)), "3 keys to fix");
  const [group] = needGroups(view.needs);
  assert.equal(needGroups(view.needs).length, 1);
  assert.equal(group?.lead, "Key blocked");
  assert.deepEqual(view.needs.map((card) => card.title), ["Anthropic key", "Google Gemini key", "OpenAI key"]);
  assert.equal(view.needs[0]?.sentence, "No credit left, so runs that need it stop. Add credit with the provider, then check it again.");
  assert.equal(view.needs[1]?.sentence, "Monthly budget used up until 2026-12-01, so runs that need it stop. Raise the budget or unblock the key.");
  assert.equal(view.needs[2]?.sentence, "Rejected by the provider, so runs that need it stop. Set a new key.");
  assert.ok(view.needs.every((card) => card.href === "/settings/keys"));
});

test("a workspace Overview counts only the keys of its own workspace; the all-workspaces Overview adds the keys for all workspaces", () => {
  const status = statusOf([GLOBAL_NEED, SHOP_NEED]);
  const shop = homeView(status, () => null, { workspace: "shop", includeSelftest: false });
  assert.equal(shop.needTotal, 1);
  assert.equal(shop.needs.length, 1);
  assert.equal(shop.needs[0]?.project, "shop");
  const docs = homeView(status, () => null, { workspace: "docs", includeSelftest: false });
  assert.equal(docs.needTotal, 0);
  assert.equal(homeView(status, () => null).needTotal, 2);
  assert.equal(needCounts(status).partsByProject.shop?.[0]?.kind, "key");
  assert.equal(headlineWords(needHeadline(shop.needParts, "shop")), "1 key to fix");
});

test("no blocked key, no key card, no key part", () => {
  const view = homeView(statusOf([]), () => null);
  assert.deepEqual([view.needs, view.needParts, view.needTotal], [[], [], 0]);
});

// --- a machine page -----------------------------------------------------------------------------------

test("a machine's blocked keys are items of its Needs a look, one each; a key of another machine is set there", () => {
  const input = { name: "host-b", peer: undefined, host: undefined, workspaces: [], selfVersion: null };
  const other = [row({ host: "host-b", self: false }), { ...REJECTED, host: "host-b", self: false }, { ...USED_UP, host: "host-b", self: false }];
  const facts = machineFacts({ ...input, keys: [...other, row({ host: "host-c", self: false, state: "rejected", words: "rejected by the provider" })] });
  assert.equal(facts.keys.length, 3, "the machine takes its own keys only");
  const items = machineAttention(facts, null);
  assert.deepEqual(items.map((item) => [item.key, item.lead]), [["key", "Key rejected"], ["key", "Key budget used up"]]);
  assert.equal(items[0]?.text, "The OpenAI key for the workspace shop was rejected by the provider. Set it on host-b: a key is set on each machine by itself.");
  assert.equal(items[0]?.command, "darius key set openai --workspace shop");
  assert.equal(items[1]?.command, "darius key unblock google --global");
  const listed = look.lookItems({ machine: "host-b", rituals: [], attention: items, page: "machine" });
  assert.equal(new Set(listed.map((item) => item.id)).size, 2, "two keys of one machine keep two anchors");
  assert.equal(listed[0]?.action, null, "a key of another machine has no page here to fix it on");
  assert.equal(listed[1]?.state, "attention", "a used up budget waits for you; the others failed");
  assert.equal(listed[0]?.state, "failed");
});

test("a key of this machine links to the Keys page, from the machine page and the Machines page", () => {
  const facts = machineFacts({ name: "host-a", peer: undefined, host: undefined, workspaces: [], selfVersion: null, keys: [REJECTED] });
  const items = machineAttention(facts, null);
  assert.equal(items[0]?.text, "The OpenAI key for the workspace shop was rejected by the provider.");
  for (const where of ["machine", "machines"] as const) {
    const [item] = look.lookItems({ machine: "host-a", rituals: [], attention: items, page: where });
    assert.deepEqual(item?.action, { text: "Open the keys", to: { to: "host", page: "settings/keys" } }, where);
  }
  assert.equal(look.lookItems({ machine: "host-a", rituals: [], attention: [], page: "machine" }).length, 0);
});

test("the Machines headline names a key that needs a look", () => {
  const facts = machineFacts({ name: "host-b", peer: undefined, host: undefined, workspaces: [], selfVersion: null, keys: [{ ...REJECTED, host: "host-b", self: false }] });
  const listed = look.lookItems({ machine: "host-b", rituals: [], attention: machineAttention(facts, null), page: "machines" });
  const text = sentenceText(look.machinesHeadline({ items: listed, states: ["online"], onSchedule: 0 }), (iso) => iso);
  assert.match(text, /A key of host-b needs a look\./u);
});

// --- src/web/keys.ts on a real store -------------------------------------------------------------------------

function fakeKey(): string {
  return `sk-ant-test-${Buffer.from(webcrypto.getRandomValues(new Uint8Array(18))).toString("hex")}`;
}

test("collectKeys and keyNeeds read the sandbox store: state, budget and block, this machine and another", async () => {
  const { BUDGET_WARN_SHARE, GLOBAL_SCOPE, setKey, setBudget, workspaceScope } = await import("../src/core/keys.ts");
  const { appendLine, hostId } = await import("../src/core/ledger.ts");
  const { GLOBAL_PROJECT, openProject } = await import("../src/core/store.ts");
  const { collectKeys, keyNeeds } = await import("../src/web/keys.ts");
  openProject("shop", { create: true });
  const globalKey = fakeKey();
  const shopKey = fakeKey();
  const stored = await setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, label: "team", secret: globalKey });
  const second = await setKey({ provider: "openai", scope: workspaceScope("shop"), label: "", secret: shopKey });
  setBudget("anthropic", GLOBAL_SCOPE, 200, 5);
  const now = new Date("2026-11-28T10:00:00.000Z");
  assert.deepEqual(keyNeeds(now), [], "nothing is blocked yet");
  const before = collectKeys(now);
  assert.deepEqual(before.keys.map((key) => [key.provider, key.workspace, key.state, key.words, key.self]), [["anthropic", null, "not-checked", "not checked yet", true], ["openai", "shop", "not-checked", "not checked yet", true]]);
  assert.deepEqual(before.keys[0]?.budget, { monthlyUsd: 200, resetDay: 5, spendUsd: 0, nextReset: "2026-12-05T00:00:00.000Z" });
  assert.equal(before.keys[1]?.budget, null);
  assert.deepEqual(before.providers.map((entry) => entry.id), ["anthropic", "openai", "openrouter", "google"]);
  assert.ok(before.workspaces.includes("shop"));
  assert.equal(before.unreadable, null);

  const global = openProject(GLOBAL_PROJECT);
  appendLine(global, { who: "t", type: "key.checked", at: "2026-11-28T09:00:00.000Z", provider: "anthropic", scope: "global", fingerprint: stored.record.fingerprint, state: "accepted", credit: "unknown", detail: "HTTP 200." });
  appendLine(global, { who: "t", type: "key.checked", at: "2026-11-28T09:30:00.000Z", provider: "openai", scope: "workspace:shop", fingerprint: second.record.fingerprint, state: "rejected", credit: "unknown", detail: "HTTP 401." });
  appendLine(global, { who: "t", type: "key.blocked", at: "2026-11-28T09:30:00.000Z", fingerprint: second.record.fingerprint, reason: "rejected", detail: "HTTP 401." });
  // Another machine writes its own line into the shared ledger: it names itself by its config's host.
  const here = process.env.DARIUS_CONFIG_DIR ?? "";
  const there = join(sandbox, "config-b");
  mkdirSync(there, { recursive: true });
  writeFileSync(join(there, "config.toml"), 'host = "host-b"\n');
  process.env.DARIUS_CONFIG_DIR = there;
  try {
    appendLine(global, { who: "t", type: "key.set", at: "2026-11-27T09:00:00.000Z", provider: "google", scope: "global", fingerprint: "aaaaaaaaaaaa", label: "other" });
  } finally {
    process.env.DARIUS_CONFIG_DIR = here;
  }
  const after = collectKeys(now);
  assert.deepEqual(after.keys.map((key) => [key.host === hostId() ? "here" : key.host, key.provider, key.state, key.words]), [
    ["here", "anthropic", "accepted", "accepted, credit unknown"],
    ["here", "openai", "rejected", "rejected by the provider"],
    ["host-b", "google", "not-checked", "not checked yet"],
  ]);
  assert.equal(after.budgetWarn, BUDGET_WARN_SHARE, "the page gets the one constant of src/core/keys.ts through the loader data");
  assert.equal(after.keys[1]?.checkedAt, "2026-11-28T09:30:00.000Z");
  assert.deepEqual(keyNeeds(now), [{ provider: "openai", providerLabel: "OpenAI", workspace: "shop", reason: "rejected", until: null }]);
  for (const text of [JSON.stringify(after), JSON.stringify(keyNeeds(now))]) {
    assert.equal(text.includes(globalKey) || text.includes(shopKey), false, "no value holds a key");
  }
});

// --- GET /api/keys.json ----------------------------------------------------------------------------------

test("GET /api/keys.json holds the Keys page model field by field and no key material: no plaintext, no ciphertext, no nonce, no master key, no path", async () => {
  const { GLOBAL_SCOPE, setKey, setBudget } = await import("../src/core/keys.ts");
  const { appendLine } = await import("../src/core/ledger.ts");
  const { GLOBAL_PROJECT, openProject } = await import("../src/core/store.ts");
  const { WebApp, respond } = await import("../src/cli/serve.ts");
  const { KEYS_JSON_PATH, keysJson } = await import("../src/web/keys.ts");
  const secret = fakeKey();
  const stored = await setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, label: "team", secret });
  setBudget("anthropic", GLOBAL_SCOPE, 10, 1);
  const global = openProject(GLOBAL_PROJECT);
  appendLine(global, { who: "t", type: "key.checked", at: "2026-11-28T09:00:00.000Z", provider: "anthropic", scope: "global", fingerprint: stored.record.fingerprint, state: "accepted", credit: "unknown", detail: "HTTP 200." });

  assert.equal(KEYS_JSON_PATH, "/api/keys.json");
  const reply = await respond("GET", new URL("http://host-a:4747/api/keys.json"), new Headers(), "owner on host-b", new WebApp(join(sandbox, "no-build")));
  assert.equal(reply.status, 200);
  assert.match(reply.headers.get("content-type") ?? "", /^application\/json/u);
  assert.equal(reply.headers.get("cache-control"), "no-store");
  const text = reply.body instanceof Uint8Array ? new TextDecoder().decode(reply.body) : reply.body;
  const body = JSON.parse(text);
  assert.deepEqual(Object.keys(body).toSorted(), ["host", "keys", "needs", "otherMachines", "unreadable"]);
  const mine = body.keys.find((key: { fingerprint: string }) => key.fingerprint === stored.record.fingerprint);
  assert.deepEqual(Object.keys(mine).toSorted(), ["block", "budget", "fingerprint", "host", "label", "lastCheck", "provider", "scope", "self", "spendUsd", "state", "words"]);
  assert.deepEqual(mine.budget && Object.keys(mine.budget).toSorted(), ["monthlyUsd", "nextReset", "resetDay"]);
  assert.equal(mine.provider, "anthropic");
  assert.equal(mine.scope, "global");
  assert.equal(mine.label, "team");
  assert.equal(mine.state, "accepted");
  assert.equal(mine.lastCheck, "2026-11-28T09:00:00.000Z");
  assert.equal(mine.budget.monthlyUsd, 10);
  assert.equal(mine.budget.resetDay, 1);
  assert.equal(mine.spendUsd, 0);
  assert.equal(mine.block, null);
  assert.deepEqual(body.keys.map((key: { self: boolean }) => key.self), body.keys.map(() => true), "keys holds this machine's keys only");
  assert.ok(body.otherMachines.every((key: { self: boolean }) => !key.self));
  assert.deepEqual(body.needs.map((need: { reason: string }) => need.reason).filter((reason: string) => reason !== "rejected"), [], "only the rejected key of the earlier test needs a look");

  // The plaintext, and every stored byte string of the key file and the master key, are absent from the answer.
  const folder = join(process.env.DARIUS_CONFIG_DIR ?? "", "keys");
  const file: { keys?: { iv: string; ct: string }[] } = JSON.parse(readFileSync(join(folder, "keys.json"), "utf8"));
  const material = [secret, readFileSync(join(folder, "master.key"), "utf8").trim(), ...(file.keys ?? []).flatMap((record) => [record.iv, record.ct])];
  assert.ok(material.length >= 4 && material.every((piece) => piece.length >= 16), "the test found the stored pieces");
  for (const piece of material) assert.equal(text.includes(piece), false, `the answer holds no stored piece (${piece.length} chars)`);
  assert.equal(text.includes(sandbox), false, "no path of the config or the state folder");
  assert.equal(/keys\.json|master\.key|"ct"|"iv"/u.test(text), false, "no file name, no ciphertext field");
  assert.equal(JSON.stringify(keysJson()).includes(secret), false);
});

test("GET /api/keys.json adds a budget-near need from BUDGET_WARN_SHARE of the budget: 79 percent none, exactly the share one", async () => {
  const { BUDGET_WARN_SHARE, GLOBAL_SCOPE, listKeys, setBudget } = await import("../src/core/keys.ts");
  const { appendLine } = await import("../src/core/ledger.ts");
  const { openProject } = await import("../src/core/store.ts");
  const { keysJson } = await import("../src/web/keys.ts");
  const record = listKeys().find((one) => one.provider === "anthropic" && one.scope === "global");
  assert.ok(record !== undefined, "the key of the test before");
  setBudget("anthropic", GLOBAL_SCOPE, 100, 1);
  const spend = openProject("shop", { create: true });
  const nearOf = (): number => keysJson().needs.filter((need) => need.reason === "budget-near" && need.fingerprint === record.fingerprint).length;
  appendLine(spend, { who: "t", type: "run.cost", run: "R-near-1", key: record.fingerprint, cost_usd: BUDGET_WARN_SHARE * 100 - 1, cost_source: "harness", login: "key", provider: "anthropic" });
  assert.equal(nearOf(), 0, "one dollar below the share");
  appendLine(spend, { who: "t", type: "run.cost", run: "R-near-2", key: record.fingerprint, cost_usd: 1, cost_source: "harness", login: "key", provider: "anthropic" });
  assert.equal(nearOf(), 1, "at the share");
});

// --- the pages, from the demo ----------------------------------------------------------------------------

const built: { default: import("../src/web/api.ts").WebHandler } = await import("../web/build/server/index.js");
const { demoContext } = await import("../web/server/demo.ts");
const { webContext } = await import("../src/web/context.ts");
const demo = demoContext(webContext("owner on phone"));

async function page(path: string, context = demo): Promise<{ status: number; html: string }> {
  const response = await built.default(new Request(`http://darius.test${path}`), context);
  const body = (await response.text()).replaceAll("<!-- -->", "");
  return { status: response.status, html: body.slice(0, body.indexOf("<script")) };
}

test("the demo shows every part of the Keys tab: sentence, explanation, attention, table, form, other machines", async () => {
  const shown = await page("/settings/keys");
  assert.equal(shown.status, 200);
  const { html } = shown;
  for (const text of [
    ">Keys</h2>",
    "2 keys on this machine: 1 accepted, 1 rejected by the provider.",
    "A key lets darius start runs with a provider account instead of the Claude plan login. A run takes the key of its workspace first, then the key for all workspaces. darius stores the key encrypted on this machine and never syncs it.",
    "Needs attention",
    "Rejected",
    "The OpenAI key for the workspace atlas-docs was rejected by the provider. Runs that need it stop. Set a new key.",
    "Keys on this machine",
    "a1b2c3d4e5f6",
    "0f9e8d7c6b5a",
    "81.40 of 200 USD, resets on the 1st",
    "no budget",
    "Accepted, credit unknown",
    "Rejected by the provider",
    "all workspaces",
    'href="/w/atlas-docs"',
    "Check now",
    "Set budget",
    "Unblock",
    "Remove",
    "A fingerprint is a short hash that identifies a key without revealing it.",
    "Add or replace a key",
    "Other machines",
    "A key is set on each machine by itself.",
    'href="/machines/host-b"',
    "Anthropic, all workspaces, ",
  ]) {
    assert.ok(html.includes(text), text);
  }
  assert.match(html, /<input[^>]*type="password"[^>]*autoComplete="off"[^>]*spellCheck="false"|<input[^>]*type="password"[^>]*autocomplete="off"[^>]*spellcheck="false"/u, "the key input is a password field, with no autocomplete and no spell check");
  assert.equal(html.includes("<form"), false, "no <form>: a page that did not hydrate cannot put the key in a URL");
  assert.equal((html.match(/>Unblock</gu) ?? []).length, 1, "Unblock only on the blocked key");
  assert.equal((html.match(/>Check now</gu) ?? []).length, 2, "one for each key of this machine");
  assert.equal(/\bsk-[A-Za-z0-9]/u.test(html), false, "no key on the page");
  assert.ok(html.includes('class="st-tab on"') && html.includes(">Keys</a>"), "the tab is in the Settings navigation and lit");
});

test("the Keys tab for the loopback viewer: no form, no button, and the sentence that says why", async () => {
  const { html } = await page("/settings/keys", { ...demo, canWrite: false });
  assert.ok(html.includes("This page was opened from this machine, so it cannot change keys."));
  assert.ok(!html.includes("Add or replace a key") && !html.includes(">Check now<") && !html.includes(">Remove<"));
  assert.ok(html.includes("Keys on this machine"), "it still reads");
});

test("the Keys tab with no key: the empty state and the form", async () => {
  const none = { ...demo, keys: () => keys([]) };
  const { html } = await page("/settings/keys", none);
  assert.ok(html.includes("No key is set on this machine. Runs use the Claude plan login."));
  assert.ok(html.includes("No key is stored on this machine yet. Add one below to start runs with a provider account."));
  assert.ok(html.includes("Add or replace a key"));
  assert.ok(!html.includes("Keys on this machine"));
  assert.ok(!html.includes("Needs attention"));
  assert.ok(html.includes("No other machine reports a key."));
});

test("the machine pages: the Keys line, and the blocked key of this machine in Needs a look", async () => {
  const own = await page("/machines/demo");
  assert.match(own.html, /<dt>Keys<\/dt><dd><a [^>]*href="\/settings\/keys"[^>]*>2 keys, 1 rejected by the provider<\/a><\/dd>/u, "this machine: the line links to the Keys page");
  assert.ok(own.html.includes("The OpenAI key for the workspace atlas-docs was rejected by the provider."));
  assert.ok(own.html.includes("Key rejected"));
  assert.ok(own.html.includes(">Open the keys<"));
  const other = await page("/machines/host-b");
  assert.match(other.html, /<dt>Keys<\/dt><dd>1 key, accepted<\/dd>/u, "another machine: the words, no link");
  const none = await page("/machines/host-c");
  assert.match(none.html, /<dt>Keys<\/dt><dd><span class="text-muted">none set<\/span><\/dd>/u);
});

test("the Overview of all workspaces lists the blocked key, and its count is in the headline and the badge", async () => {
  const all = await page("/all");
  assert.ok(all.html.includes("1 key to fix"), "the headline counts it");
  assert.ok(all.html.includes("Key blocked"), "its card");
  assert.ok(all.html.includes("Rejected by the provider, so runs that need it stop. Set a new key."));
  assert.ok(all.html.includes('href="/settings/keys"'));
  const atlas = await page("/w/atlas-docs");
  assert.ok(atlas.html.includes("1 key to fix"), "the workspace of the key counts it too");
  const shop = await page("/w/demo-shop");
  assert.ok(!shop.html.includes("Key blocked"));
});

// --- the Login section of the Keys tab (0.147.0) ---------------------------------------------------------

const loginLib = await import("../web/app/lib/login.ts");

const LOGIN_AT = "2026-11-28T08:00:00.000Z";

function loginStatus(change: Partial<LoginStatus> = {}): LoginStatus {
  return {
    host: "demo",
    defaults: {
      global: { workspace: null, order: ["plan", "key"], at: LOGIN_AT, host: "demo" },
      workspaces: [{ workspace: "mail-relay", order: ["key"], at: LOGIN_AT, host: "demo" }],
    },
    planLogin: { present: true, plan: "max", method: "claude.ai" },
    planBlock: null,
    otherBlocks: [{ host: "host-b", until: "2099-01-01T02:00:00.000Z", detail: "plan-limit" }],
    workspaces: ["atlas-docs", "mail-relay"],
    sources: ["plan", "key"],
    ...change,
  };
}

test("the Login words of a row: its own default, the global one, the built-in path", () => {
  const status = loginStatus();
  assert.equal(loginLib.defaultWords(status, "mail-relay"), "Uses its own default: key.");
  assert.equal(loginLib.defaultWords(status, "atlas-docs"), "Uses the global default: plan login, then key.");
  assert.equal(loginLib.defaultWords(status, null), "Set for all workspaces: plan login, then key.");
  const bare = loginStatus({ defaults: { global: null, workspaces: [] } });
  assert.equal(loginLib.defaultWords(bare, "atlas-docs"), "Uses the built-in path: the key when one is set, else the plan login.");
  assert.equal(loginLib.defaultWords(bare, null), "Not set. Runs use the built-in path: the key when one is set, else the plan login.");
});

test("the Login consequence sentence is for the plan alone and for the plan then the key", () => {
  assert.equal(loginLib.consequenceWords(["plan"]), "With the plan login alone, runs wait while the plan is at its limit.");
  assert.equal(loginLib.consequenceWords(["plan", "key"]), "While the plan is at its limit, runs go to the key and cost money, within the budget of the key.");
  assert.equal(loginLib.consequenceWords(["key"]), null);
  assert.equal(loginLib.consequenceWords(["key", "plan"]), null);
  assert.equal(loginLib.consequenceWords(null), null);
});

test("the Login workspaces: the keys list, the login list, then a workspace that has a default and is in neither", () => {
  const status = loginStatus({ workspaces: ["atlas-docs"], defaults: { global: null, workspaces: [{ workspace: "gone", order: ["plan"], at: LOGIN_AT, host: "demo" }] } });
  assert.deepEqual(loginLib.loginWorkspaces(["shop", "atlas-docs"], status), ["shop", "atlas-docs", "gone"]);
});

test("the Login choices come from LOGIN_ORDERS, and a source the harness does not offer drops its orders", () => {
  assert.deepEqual(loginLib.offeredOrders({ sources: ["plan", "key"] }).map(loginLib.orderLabel), ["Plan login", "Key", "Plan login, then key", "Key, then plan login"]);
  assert.deepEqual(loginLib.offeredOrders({ sources: ["plan"] }).map(loginLib.orderLabel), ["Plan login"]);
  assert.deepEqual(loginLib.orderOfValue("key,plan"), ["key", "plan"]);
  assert.equal(loginLib.orderOfValue(loginLib.UNSET_VALUE), null);
});

test("the Login section: intro, plan login, other machines, the global row and one row for each workspace", async () => {
  const sample = { ...demo, keys: () => keys([row()], { workspaces: ["atlas-docs", "mail-relay"] }), login: () => loginStatus() };
  const shown = await page("/settings/keys", sample);
  assert.equal(shown.status, 200);
  const { html } = shown;
  for (const text of [
    ">Login</h2>",
    "A run logs in with the plan login (the Claude subscription) or with an API key. A ritual&#x27;s profile can say which, and where it does not, the default here applies.",
    "Plan login on this machine",
    "Present (max)",
    "Not at its usage limit.",
    "Plan login on other machines",
    "1 blocked",
    'href="/machines/host-b"',
    "At its usage limit. The limit ends",
    "All workspaces",
    "Set for all workspaces: plan login, then key.",
    "Uses its own default: key.",
    "Uses the global default: plan login, then key.",
    'href="/w/mail-relay"',
    'href="/w/atlas-docs"',
    "Not set (the key when one is set, else the plan login)",
    "Use the global default",
    "While the plan is at its limit, runs go to the key and cost money, within the budget of the key.",
    "Save the login order for all workspaces",
    "Save the login order for mail-relay",
  ]) {
    assert.ok(html.includes(text), text);
  }
  assert.equal(html.split("cost money, within the budget of the key.").length - 1, 1, "the sentence is under the global row only: atlas-docs follows it and mail-relay uses the key alone");
  const selects = html.match(/<select[^>]*aria-labelledby[^>]*>[\s\S]*?<\/select>/gu) ?? [];
  assert.equal(selects.length, 3, "all workspaces and the two workspaces");
  for (const select of selects) {
    for (const choice of [">Plan login<", ">Key<", ">Plan login, then key<", ">Key, then plan login<"]) assert.ok(select.includes(choice), choice);
  }
  assert.match(selects[0] ?? "", /<option value="plan,key" selected="">/u, "the global row shows its saved order");
  assert.match(selects[1] ?? "", /<option value="" selected="">Use the global default/u, "atlas-docs shows no default of its own");
  assert.match(selects[2] ?? "", /<option value="key" selected="">/u, "mail-relay shows its own order");
  assert.equal((html.match(/>Save</gu) ?? []).length, 3, "a Save button for each row");
  assert.equal(html.includes("<form"), false, "no <form>, as for the key section");
});

test("the Login section never shows an account email or an organization", async () => {
  const { html } = await page("/settings/keys", { ...demo, login: () => loginStatus() });
  const start = html.indexOf('id="login"');
  const login = html.slice(start, html.indexOf("</section>", start));
  assert.ok(login.length > 500, "the section is there");
  assert.equal(/[\w.+-]+@[\w-]+\.[\w.-]+/u.test(login), false, "no email address");
  assert.equal(/organi[sz]ation|\bemail\b|\baccount\b/iu.test(login), false, "no word for an organization or an email");
});

test("the Login section when this machine's plan login is blocked, and when it is not present or not known", async () => {
  const blocked = await page("/settings/keys", { ...demo, login: () => loginStatus({ planBlock: { host: "demo", until: "2099-01-01T02:00:00.000Z", detail: "plan-limit" }, otherBlocks: [] }) });
  assert.ok(blocked.html.includes("At its usage limit. The limit ends"), "this machine's block");
  assert.ok(blocked.html.includes("No other machine reports a blocked plan login."));
  assert.ok(blocked.html.includes("None blocked"));
  const absent = await page("/settings/keys", { ...demo, login: () => loginStatus({ planLogin: { present: false, plan: null, method: null }, otherBlocks: [] }) });
  assert.ok(absent.html.includes("Not present"));
  assert.ok(!absent.html.includes("Not at its usage limit."));
  const unknown = await page("/settings/keys", { ...demo, login: () => loginStatus({ planLogin: { present: null, plan: null, method: null }, otherBlocks: [] }) });
  assert.ok(unknown.html.includes("Not known"));
});

test("the Login section with no default and one workspace: the built-in path, and a Save that waits for a change", async () => {
  const { html } = await page("/settings/keys", { ...demo, keys: () => keys([row()], { workspaces: ["shop"] }), login: () => loginStatus({ defaults: { global: null, workspaces: [] }, workspaces: ["shop"], otherBlocks: [] }) });
  assert.ok(html.includes("Not set. Runs use the built-in path: the key when one is set, else the plan login."));
  assert.ok(html.includes("Uses the built-in path: the key when one is set, else the plan login."));
  assert.equal((html.match(/<button[^>]*disabled=""[^>]*>[^<]*(?:<[^>]*>)*Save</gu) ?? []).length, 2, "Save is off while the select shows the saved choice");
});

test("the Login section for the loopback viewer: the words, no select and no Save", async () => {
  const { html } = await page("/settings/keys", { ...demo, canWrite: false, login: () => loginStatus() });
  const login = html.slice(html.indexOf('id="login"'));
  assert.ok(login.includes("Set for all workspaces: plan login, then key."));
  assert.ok(login.includes("Uses its own default: key."));
  assert.equal(/<select[^>]*aria-labelledby/u.test(login), false);
  assert.equal(login.includes("Save the login order"), false);
});

test("the demo shows the Login section with its sample data", async () => {
  const { html } = await page("/settings/keys");
  for (const text of [">Login</h2>", "Present (max)", "Set for all workspaces: plan login, then key.", "Uses its own default: key."]) assert.ok(html.includes(text), text);
});
