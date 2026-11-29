/**
 * `darius unlink` (src/cli/unlink.ts, 0.146.0): the reverse of `darius link`.
 * After it this host treats the workspace as a mirrored copy: no checkout, no
 * import path, no store dir (src/core/workdir.ts). A later `darius link` brings
 * it back, and the other machines read the newest link line of each host.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseArgs } from "../src/cli/args.ts";
import { linkCommand } from "../src/cli/link.ts";
import type { Command } from "../src/cli/registry.ts";
import { UsageError } from "../src/cli/registry.ts";
import { unlinkCommand } from "../src/cli/unlink.ts";
import { appendLine, readLedger } from "../src/core/ledger.ts";
import { readLinks, writeLink } from "../src/core/links.ts";
import type { Document, JsonValue, LedgerLine, Ritual } from "../src/core/model.ts";
import { openProject } from "../src/core/store.ts";
import { ulid } from "../src/core/ulid.ts";
import { checkoutDir, checkoutHosts, LINKED_LINE, projectWorkdir, ritualHost, UNLINKED_LINE } from "../src/core/workdir.ts";
import { placesFromLedger } from "../src/web/workspaces.ts";
import { getCommand } from "../src/cli/registry.ts";
import { registerCommands } from "../src/cli/commands.ts";

const SANDBOX = mkdtempSync(join(tmpdir(), "darius-unlink-"));
process.env.DARIUS_STATE_DIR = join(SANDBOX, "state");
process.env.DARIUS_CONFIG_DIR = join(SANDBOX, "config");
mkdirSync(process.env.DARIUS_CONFIG_DIR, { recursive: true });
writeFileSync(join(process.env.DARIUS_CONFIG_DIR, "config.toml"), 'host = "host-a"\n');
delete process.env.DARIUS_PROJECT;

interface CliRun {
  code: number;
  stdout: string;
  stderr: string;
}

async function runCli(command: Command, argv: string[]): Promise<CliRun> {
  const args = parseArgs(argv);
  const out: string[] = [];
  const err: string[] = [];
  const { log, error } = console;
  console.log = (...parts: string[]) => out.push(parts.join(" "));
  console.error = (...parts: string[]) => err.push(parts.join(" "));
  try {
    const code = await command.run(args);
    return { code, stdout: out.join("\n"), stderr: err.join("\n") };
  } finally {
    console.log = log;
    console.error = error;
  }
}

function checkout(name: string, project: string): string {
  const dir = join(SANDBOX, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".darius.toml"), `v = 1\nproject = "${project}"\n`);
  return dir;
}

function unlinkedLines(project: string): LedgerLine[] {
  return readLedger(openProject(project)).filter((line) => line.type === UNLINKED_LINE);
}

/** One ledger line from another host, as a sync brings it. */
function lineFrom(project: string, host: string, payload: Record<string, JsonValue>): void {
  const ms = Date.now();
  const line = { v: 1, id: ulid(ms), at: new Date(ms).toISOString(), host, who: "test", project, ...payload };
  const dir = join(openProject(project).root, "ledger", host);
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, "open.jsonl"), `${JSON.stringify(line)}\n`);
}

function workdir(name: string): ReturnType<typeof projectWorkdir> {
  const project = openProject(name);
  return projectWorkdir(project, readLedger(project));
}

function ritualDoc(): Document<Ritual> {
  const header: Ritual = {
    id: "01HZZZZZZZZZZZZZZZZZZZZZZZ",
    kind: "ritual",
    slug: "daily",
    title: "Daily",
    created: "2026-10-01T08:00:00Z",
    updated: "2026-10-01T08:00:00Z",
    tags: [],
    cadence: "1d",
    anchor: "due",
    policy: { mode: "report", may: [], hold: [] },
  };
  return { header, body: "" };
}

test("unlink is registered next to link, for a person", () => {
  registerCommands();
  const command = getCommand("unlink");
  assert.equal(command?.audience, getCommand("link")?.audience);
  assert.equal(command?.name, "unlink");
});

test("unlink removes the entry and appends one project.unlinked line; the workdir is missing, in new words", async () => {
  const dir = checkout("ul-a", "ul-one");
  assert.equal((await runCli(linkCommand, [dir])).code, 0);
  assert.ok("dir" in workdir("ul-one"));

  const result = await runCli(unlinkCommand, ["--project", "ul-one", "--json"]);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { ok: true, project: "ul-one", outcome: "unlinked", dir, removed: true });
  assert.equal(readLinks().has("ul-one"), false);
  assert.equal(unlinkedLines("ul-one").length, 1);
  assert.equal(unlinkedLines("ul-one")[0]?.path, dir);

  const where = workdir("ul-one");
  assert.ok("missing" in where, JSON.stringify(where));
  assert.match(where.detail, /ul-one was unlinked on this host/u);
  assert.match(where.detail, /darius link.*inside a checkout.*bring it back/u);
  const project = openProject("ul-one");
  assert.equal(checkoutDir(project, readLedger(project)), undefined);
});

test("unlink runs inside the checkout, in words, without --project", async () => {
  const dir = checkout("ul-b", "ul-cwd");
  await runCli(linkCommand, [dir]);
  const before = process.cwd();
  process.chdir(dir);
  try {
    const result = await runCli(unlinkCommand, []);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /^✓ unlinked ul-cwd from .*ul-b\. This machine now treats it as a copy/u);
  } finally {
    process.chdir(before);
  }
  assert.equal(readLinks().has("ul-cwd"), false);
});

test("an existing import path does not bring an unlinked workspace back", async () => {
  const repo = join(SANDBOX, "ul-import-repo");
  mkdirSync(join(repo, ".tracker"), { recursive: true });
  const project = openProject("ul-import", { create: true });
  appendLine(project, { who: "test", type: "import", source: join(repo, ".tracker") });
  const control = workdir("ul-import");
  assert.ok("dir" in control && control.from === "import" && control.dir === repo, "the import path is the workdir before");
  assert.equal((await runCli(unlinkCommand, ["--project", "ul-import"])).code, 0, "a checkout found through an import counts as linked here");
  assert.ok(existsSync(repo));
  const after = workdir("ul-import");
  assert.ok("missing" in after, JSON.stringify(after));
  assert.equal(checkoutDir(project, readLedger(project)), undefined);

  // A hand-written links.toml entry is still a link: the file wins, as before.
  const dir = checkout("ul-import-checkout", "ul-import");
  writeLink("ul-import", dir);
  const linked = workdir("ul-import");
  assert.ok("dir" in linked && linked.from === "link");
});

test("darius link again makes it a checkout, and records a new project.linked line", async () => {
  const dir = checkout("ul-c", "ul-back");
  await runCli(linkCommand, [dir]);
  await runCli(unlinkCommand, ["--project", "ul-back"]);
  assert.ok("missing" in workdir("ul-back"));
  const again = await runCli(linkCommand, [dir, "--json"]);
  assert.deepEqual(JSON.parse(again.stdout), { project: "ul-back", dir, outcome: "linked", recorded: true }, "the same dir records a new line after an unlink");
  const where = workdir("ul-back");
  assert.ok("dir" in where && where.from === "link" && where.dir === dir);
  const lines = readLedger(openProject("ul-back"));
  assert.deepEqual(
    lines.filter((line) => line.type === LINKED_LINE || line.type === UNLINKED_LINE).map((line) => line.type),
    [LINKED_LINE, UNLINKED_LINE, LINKED_LINE],
  );
  assert.equal(checkoutHosts(lines).has("host-a"), true);
});

test("a second machine: an unlinked host is a copy, never the place a ritual runs; a later link makes it a checkout again", async () => {
  const dir = checkout("ul-d", "ul-two");
  await runCli(linkCommand, [dir]);
  const project = openProject("ul-two");
  lineFrom("ul-two", "host-b", { type: LINKED_LINE, path: "/srv/ul-two" });
  const both = readLedger(project);
  assert.deepEqual(placesFromLedger(both, "host-b", true).map((place) => [place.host, place.kind]), [["host-b", "checkout"], ["host-a", "checkout"]]);

  await runCli(unlinkCommand, ["--project", "ul-two"]);
  const unlinked = readLedger(project);
  assert.deepEqual(placesFromLedger(unlinked, "host-b", true).map((place) => [place.host, place.kind]), [["host-b", "checkout"], ["host-a", "copy"]], "host-a shows as a copy");
  assert.deepEqual(ritualHost(project, unlinked, ritualDoc()), { host: "host-b", why: "linked" }, "the ritual runs where a checkout is");

  // host-b unlinks too: nobody holds a checkout, so no machine is named.
  await new Promise((resolve) => setTimeout(resolve, 5));
  lineFrom("ul-two", "host-b", { type: UNLINKED_LINE });
  const none = readLedger(project);
  assert.deepEqual(placesFromLedger(none, "host-a", false).map((place) => [place.host, place.kind]), [["host-a", "copy"], ["host-b", "copy"]]);
  assert.equal(ritualHost(project, none, ritualDoc()), null, "no host is named as the place a ritual runs");
  assert.deepEqual([...checkoutHosts(none)], []);

  await new Promise((resolve) => setTimeout(resolve, 5));
  lineFrom("ul-two", "host-b", { type: LINKED_LINE, path: "/srv/ul-two-new" });
  assert.deepEqual(ritualHost(project, readLedger(project), ritualDoc()), { host: "host-b", why: "linked" });
});

test("unlink refuses when a run of the workspace is open or held on this machine, and changes nothing", async () => {
  const dir = checkout("ul-e", "ul-busy");
  await runCli(linkCommand, [dir]);
  const project = openProject("ul-busy");
  appendLine(project, { who: "timer", type: "run.started", item: "ritual/daily", run: "01RUNOPEN" });
  const open = await runCli(unlinkCommand, ["--project", "ul-busy"]);
  assert.equal(open.code, 1);
  assert.equal(open.stderr, "darius: Run 01RUNOPEN is open on this machine. Finish it before you unlink ul-busy.");
  assert.equal(readLinks().get("ul-busy"), dir, "the link stays");
  assert.equal(unlinkedLines("ul-busy").length, 0);

  appendLine(project, { who: "claude", type: "run.held", item: "ritual/daily", run: "01RUNOPEN", questions: ["ok?"] });
  const held = await runCli(unlinkCommand, ["--project", "ul-busy", "--json"]);
  assert.equal(held.code, 1);
  assert.deepEqual(JSON.parse(held.stdout), { ok: false, project: "ul-busy", reason: "open-run", detail: "Run 01RUNOPEN is held on this machine. Finish it before you unlink ul-busy." });

  appendLine(project, { who: "claude", type: "run.completed", item: "ritual/daily", run: "01RUNOPEN", outcome: "complete" });
  assert.equal((await runCli(unlinkCommand, ["--project", "ul-busy"])).code, 0, "a closed run does not block");
});

test("an open run that another machine runs does not block unlink here", async () => {
  const dir = checkout("ul-f", "ul-other");
  await runCli(linkCommand, [dir]);
  lineFrom("ul-other", "host-b", { type: "run.started", item: "ritual/daily", run: "01RUNELSEWHERE" });
  const result = await runCli(unlinkCommand, ["--project", "ul-other"]);
  assert.equal(result.code, 0, result.stderr);
});

test("unlink refuses a workspace that is not linked here, in one sentence", async () => {
  openProject("ul-none", { create: true });
  const plain = await runCli(unlinkCommand, ["--project", "ul-none"]);
  assert.equal(plain.code, 1);
  assert.equal(plain.stderr, "darius: ul-none is not linked on this machine, so there is nothing to unlink.");
  const json = await runCli(unlinkCommand, ["--project", "ul-none", "--json"]);
  assert.equal(json.code, 1);
  assert.deepEqual(JSON.parse(json.stdout), { ok: false, project: "ul-none", reason: "not-linked", detail: "ul-none is not linked on this machine, so there is nothing to unlink." });
  assert.equal(unlinkedLines("ul-none").length, 0);

  // A second unlink after a first one is also "not linked".
  const dir = checkout("ul-g", "ul-twice");
  await runCli(linkCommand, [dir]);
  assert.equal((await runCli(unlinkCommand, ["--project", "ul-twice"])).code, 0);
  const second = await runCli(unlinkCommand, ["--project", "ul-twice"]);
  assert.equal(second.code, 1);
  assert.equal(unlinkedLines("ul-twice").length, 1, "no second line");
});

test("unlink without a workspace is a usage error", async () => {
  const before = process.cwd();
  process.chdir(SANDBOX);
  try {
    await assert.rejects(runCli(unlinkCommand, []), (cause: Error) => cause instanceof UsageError && /no project here/u.test(cause.message));
    await assert.rejects(runCli(unlinkCommand, ["extra"]), (cause: Error) => cause instanceof UsageError);
  } finally {
    process.chdir(before);
  }
});

test("unlink --json after a success has the shape of the other verbs", async () => {
  const dir = checkout("ul-h", "ul-json");
  await runCli(linkCommand, [dir]);
  const result = await runCli(unlinkCommand, ["--project", "ul-json", "--json"]);
  const body = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(body).toSorted(), ["dir", "ok", "outcome", "project", "removed"]);
});
