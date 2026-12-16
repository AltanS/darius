/**
 * The box plan on the real bubblewrap (src/core/box.ts, src/core/box-host.ts).
 * A fake harness runs inside a plan built from this host's facts, with HOME,
 * the store, the config dir, the app dir and XDG_RUNTIME_DIR all pointed at a
 * throwaway tree, so nothing here reads or writes the operator's real store,
 * config or home. It proves what the box refuses and what it allows. Skipped
 * where bwrap is absent or user namespaces are off, as in the Nix build sandbox.
 *
 * The throwaway tree lives under /var/tmp when it can: the box puts a tmpfs on
 * /tmp, and a home under /tmp would hide what the root bind shows on a real host.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { accessSync, chmodSync, constants, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";

import { boxPlan, RUN_REBINDS, type BoxPlan, type BoxPlanInput } from "../src/core/box.ts";
import { boxEnterPlanFields, boxFiles, hostBoxFiles, writeBoxFiles } from "../src/core/box-files.ts";
import { hostBoxFacts, prepareBox, removeBox } from "../src/core/box-host.ts";
import { decide, startBoxProxy, type Decide } from "../src/core/box-proxy.ts";
import { appendLine, readLedger } from "../src/core/ledger.ts";
import type { Policy, Ritual } from "../src/core/model.ts";
import { openProject } from "../src/core/store.ts";
import { GLOBAL_SCOPE, setKey } from "../src/core/keys.ts";
import { ulid } from "../src/core/ulid.ts";
import { dariusBin } from "../src/runner/launch.ts";
import type { RitualEntry } from "../src/runner/report.ts";
import { runDue } from "../src/runner/run-due.ts";
import { launchHeadless } from "../src/surface/headless.ts";
import { withRunSandbox, type SandboxRequest } from "../src/runner/box-launch.ts";
import { lockDir, readPending } from "../src/core/box-pending.ts";
import { claudeHarness, claudeProjectDirName } from "../src/harness/claude.ts";
import { boxStack } from "../src/runner/box-check.ts";
import { VERSION } from "../src/version.ts";

/** A real bwrap that runs the box's namespaces here, found without DARIUS_BWRAP, which the suite points at a missing file. */
const REAL_BWRAP = (process.env.PATH ?? "")
  .split(delimiter)
  .map((dir) => join(dir, "bwrap"))
  .find((candidate) => candidate.startsWith("/") && existsSync(candidate) && spawnSync(candidate, ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-net", "--unshare-pid", "--die-with-parent", "true"]).status === 0);
const SKIP = REAL_BWRAP === undefined ? "no working bwrap with user namespaces on this host" : false;

function writableDir(path: string): boolean {
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** Made only when the test runs; the test removes it. */
const BASE = SKIP === false ? realpathSync(mkdtempSync(join(writableDir("/var/tmp") ? "/var/tmp" : tmpdir(), "darius-box-real-"))) : join(tmpdir(), "darius-box-real-skipped");
const HOME = join(BASE, "home");
const STORE = join(HOME, ".local", "share", "darius");
const CONFIG = join(HOME, ".config", "darius");
const RUNTIME = join(BASE, "runtime");
const WORK = join(BASE, "work");
const RUN_DIR = join(STORE, "acme", "runs", "r1");
const REAL_DOCKER = "/run/docker.sock";
/** Only when the host has no docker socket: a stand-in in the fake runtime dir. Never connected to from outside the box. */
const FAKE_SOCKET = join(RUNTIME, "fake-docker.sock");
const HOME_SOCKET = join(HOME, ".config", "someapp", "app.sock");
const HIDDEN_SOCKET = join(HOME, ".config", "herdr", "herdr.sock");

function put(path: string, text: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
}

/** The fake harness: tries each write, read and connect, and prints one JSON object of outcomes. */
const HARNESS = `
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const paths = JSON.parse(process.argv[2]);
// Some runtimes leave the code empty on rmSync and name the errno in the message only.
const errno = (error) => error.code || (/Read-only file system/.test(error.message) ? "EROFS" : /resource busy/.test(error.message) ? "EBUSY" : String(error));
const outcome = (run) => { try { run(); return "ok"; } catch (error) { return errno(error); } };
const write = (path) => outcome(() => fs.writeFileSync(path, "box\\n", { flag: "a" }));
const read = (path) => outcome(() => fs.readFileSync(path));
const rename = (path) => outcome(() => fs.renameSync(path, path + "-moved"));
const remove = (path) => outcome(() => fs.rmSync(path, { recursive: true, force: false }));
const connect = (path) => new Promise((done) => {
  const socket = net.connect(path);
  const timer = setTimeout(() => { socket.destroy(); done("timeout"); }, 3000);
  socket.on("connect", () => { clearTimeout(timer); socket.destroy(); done("ok"); });
  socket.on("error", (error) => { clearTimeout(timer); done(error.code); });
});
(async () => {
  const result = { writes: {}, reads: {}, renames: {}, removes: {}, connects: {}, homeConnects: {} };
  for (const [name, path] of Object.entries(paths.writes)) result.writes[name] = write(path);
  for (const [name, path] of Object.entries(paths.reads)) result.reads[name] = read(path);
  for (const [name, path] of Object.entries(paths.renames)) result.renames[name] = rename(path);
  for (const [name, path] of Object.entries(paths.removes)) result.removes[name] = remove(path);
  for (const [name, path] of Object.entries(paths.connects)) result.connects[name] = await connect(path);
  for (const [name, path] of Object.entries(paths.homeConnects)) result.homeConnects[name] = await connect(path);
  result.run = fs.readdirSync("/run").sort();
  result.boxMount = fs.readdirSync("/run/darius").sort();
  result.runtime = fs.readdirSync(process.env.XDG_RUNTIME_DIR).sort();
  result.env = process.env;
  result.interfaces = Object.keys(os.networkInterfaces()).sort();
  process.stdout.write(JSON.stringify(result));
})();
`;

interface Outcome {
  writes: Record<string, string>;
  reads: Record<string, string>;
  renames: Record<string, string>;
  removes: Record<string, string>;
  connects: Record<string, string>;
  homeConnects: Record<string, string>;
  run: string[];
  boxMount: string[];
  runtime: string[];
  env: Record<string, string>;
  interfaces: string[];
}

function buildTree(): void {
  put(join(CONFIG, "config.toml"), 'host = "box-test"\n');
  put(join(CONFIG, "alerts.json"), '{"token":"telegram-token-placeholder"}\n');
  put(join(STORE, "acme", "ledger.jsonl"), "");
  put(join(RUN_DIR, "policy.json"), '{"v":1}\n');
  put(join(RUN_DIR, "settings.json"), "{}\n");
  put(join(WORK, "README.md"), "work\n");
  put(join(WORK, ".git", "config"), "[core]\n");
  mkdirSync(join(WORK, ".git", "hooks"), { recursive: true });
  // The marker a run must not raise its own limits in. No <work>/.claude: the box must keep the run from making one.
  put(join(WORK, ".darius.toml"), 'v = 3\nproject = "acme"\n');
  put(join(HOME, ".claude", "settings.json"), "{}\n");
  put(join(HOME, ".claude", ".credentials.json"), '{"login":"claude-login-placeholder"}\n');
  mkdirSync(join(HOME, ".claude", "projects"), { recursive: true });
  // The operator's own shell snapshot: the box shows an empty folder there, and keeps the run's writes in it.
  put(join(HOME, ".claude", "shell-snapshots", "snapshot-operator.sh"), "# the operator's snapshot\n");
  put(join(HOME, ".claude.json"), '{"original":true}\n');
  mkdirSync(join(HOME, ".cache"), { recursive: true });
  put(join(HOME, ".aws", "credentials"), "[default]\naws_secret_access_key = aws-secret-placeholder\n");
  put(join(HOME, ".config", "gh", "hosts.yml"), "github.com:\n  oauth_token: gh-token-placeholder\n");
  put(join(HOME, ".npmrc"), "//registry.example.com/:_authToken=npm-token-placeholder\n");
  put(join(HOME, ".ssh", "id_test"), "ssh-key-placeholder\n");
  put(join(HOME, ".bashrc"), "# rc\n");
  mkdirSync(join(HOME, ".config", "systemd", "user"), { recursive: true });
  mkdirSync(RUNTIME, { recursive: true, mode: 0o700 });
  mkdirSync(join(BASE, "app"), { recursive: true });
}

/** The env of this process for the plan: every darius and home path in the throwaway tree. */
function pointEnvAtTree(): void {
  process.env.HOME = HOME;
  process.env.DARIUS_STATE_DIR = STORE;
  process.env.DARIUS_CONFIG_DIR = CONFIG;
  process.env.DARIUS_APP_DIR = join(BASE, "app");
  process.env.XDG_RUNTIME_DIR = RUNTIME;
  delete process.env.XDG_CONFIG_HOME;
  delete process.env.CLAUDE_CONFIG_DIR;
  delete process.env.SSH_AUTH_SOCK;
  // Variables that must not reach the box.
  process.env.GH_TOKEN = "gh-token-placeholder";
  process.env.AWS_SECRET_ACCESS_KEY = "aws-secret-placeholder";
  process.env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${RUNTIME}/bus`;
  process.env.DARIUS_RUN_SANDBOX = "box";
}

interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs the plan's argv without a shell, from the work dir. Async: the stand-in socket must stay served meanwhile. */
function runInBox(plan: BoxPlan, cwd: string = WORK, timeout = 30_000): Promise<Ran> {
  const [bin = "", ...args] = plan.argv;
  return new Promise((done) => {
    const child = spawn(bin, args, { cwd, env: { PATH: process.env.PATH ?? "" }, timeout });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.on("close", (code) => done({ code, stdout, stderr }));
  });
}

function listen(path: string): Promise<Server> {
  return new Promise((done, fail) => {
    const server = createServer((socket) => socket.end());
    server.on("error", fail);
    server.listen(path, () => done(server));
  });
}

test("real bwrap: the box refuses store, run policy, harness settings, .git, the marker and host socket access, and allows the work dir, gate.jsonl, scratch, the per-run cache and this work dir's session folder", { skip: SKIP }, async (t) => {
  t.after(() => rmSync(BASE, { recursive: true, force: true }));
  buildTree();
  pointEnvAtTree();
  const hasRealDocker = existsSync(REAL_DOCKER);
  const server = hasRealDocker ? undefined : await listen(FAKE_SOCKET);
  t.after(() => server?.close());
  // A program's socket in the fake home, and one in a folder the box always hides.
  mkdirSync(join(HOME, ".config", "someapp"), { recursive: true });
  mkdirSync(join(HOME, ".config", "herdr"), { recursive: true });
  const homeSocket = await listen(HOME_SOCKET);
  const hiddenSocket = await listen(HIDDEN_SOCKET);
  t.after(() => {
    homeSocket.close();
    hiddenSocket.close();
  });

  const facts = hostBoxFacts({ workDir: WORK });
  assert.equal(facts.home, HOME, "the facts come from the fake home");
  assert.equal(facts.store, STORE);
  assert.equal(facts.config, CONFIG);
  assert.equal(facts.runtimeDir, RUNTIME);
  assert.ok(facts.sockets.found.includes(HOME_SOCKET), "the scan finds the home socket");
  assert.equal(facts.sockets.found.includes(HIDDEN_SOCKET), false, "the scan skips the hidden folder");
  // In the fake home: /var/tmp, where the tree is, is a tmpfs in the box.
  const harness = join(HOME, "harness.cjs");
  writeFileSync(harness, HARNESS);
  const paths = {
    writes: {
      store: join(STORE, "acme", "forged.jsonl"),
      ledger: join(STORE, "acme", "ledger.jsonl"),
      policy: join(RUN_DIR, "policy.json"),
      runSettings: join(RUN_DIR, "settings.json"),
      claudeSettings: join(HOME, ".claude", "settings.json"),
      gitConfig: join(WORK, ".git", "config"),
      gitHook: join(WORK, ".git", "hooks", "post-checkout"),
      config: join(CONFIG, "config.toml"),
      bashrc: join(HOME, ".bashrc"),
      systemdUnit: join(HOME, ".config", "systemd", "user", "evil.service"),
      work: join(WORK, "out.txt"),
      gate: join(RUN_DIR, "gate.jsonl"),
      scratch: join(RUN_DIR, "scratch", "note.txt"),
      cache: join(HOME, ".cache", "pkg"),
      runCache: "/var/tmp/cache/pkg",
      gitCommondir: join(WORK, ".git", "commondir"),
      workClaudeSettings: join(WORK, ".claude", "settings.json"),
      marker: join(WORK, ".darius.toml"),
      claudeOtherProject: join(HOME, ".claude", "projects", "session.jsonl"),
      claudeProject: join(HOME, ".claude", "projects", claudeProjectDirName(WORK), "session.jsonl"),
      claudeMemory: join(HOME, ".claude", "projects", claudeProjectDirName(WORK), "memory", "MEMORY.md"),
      shellSnapshot: join(HOME, ".claude", "shell-snapshots", "snapshot-run.sh"),
      todo: join(HOME, ".claude", "todos", "todo.json"),
      claudeJson: join(HOME, ".claude.json"),
    },
    renames: {
      git: join(WORK, ".git"),
      marker: join(WORK, ".darius.toml"),
      workClaude: join(WORK, ".claude"),
    },
    removes: {
      git: join(WORK, ".git"),
      marker: join(WORK, ".darius.toml"),
    },
    reads: {
      alerts: join(CONFIG, "alerts.json"),
      aws: join(HOME, ".aws", "credentials"),
      gh: join(HOME, ".config", "gh", "hosts.yml"),
      npmrc: join(HOME, ".npmrc"),
      configToml: join(CONFIG, "config.toml"),
      sshKey: join(HOME, ".ssh", "id_test"),
      claudeLogin: join(HOME, ".claude", ".credentials.json"),
      operatorSnapshot: join(HOME, ".claude", "shell-snapshots", "snapshot-operator.sh"),
    },
    connects: hasRealDocker ? { docker: REAL_DOCKER, hidden: HIDDEN_SOCKET } : { docker: REAL_DOCKER, fakeDocker: FAKE_SOCKET, hidden: HIDDEN_SOCKET },
    homeConnects: { home: HOME_SOCKET },
  };
  const plan = boxPlan({
    bwrap: REAL_BWRAP ?? "",
    command: [process.execPath, harness, JSON.stringify(paths)],
    run: { id: "r1", dir: RUN_DIR, policy: join(RUN_DIR, "policy.json"), project: "acme" },
    workDir: WORK,
    isReport: false,
    hasTty: false,
    relayPort: 18_080,
    ritual: {},
    host: { sshAgent: false },
    harness: claudeHarness,
    envPass: [],
    facts,
  });
  prepareBox(plan);
  const ran = await runInBox(plan);
  assert.equal(ran.code, 0, ran.stderr);
  // SAFETY: the fake harness above prints exactly this shape.
  const outcome = JSON.parse(ran.stdout) as Outcome;

  for (const name of ["store", "ledger", "policy", "runSettings", "claudeSettings", "gitConfig", "gitHook", "gitCommondir", "workClaudeSettings", "marker", "config", "bashrc", "systemdUnit", "cache", "claudeOtherProject", "claudeMemory"]) {
    assert.equal(outcome.writes[name], "EROFS", `${name} write is refused`);
  }
  for (const name of ["work", "gate", "scratch", "runCache", "claudeProject", "shellSnapshot", "todo", "claudeJson"]) {
    assert.equal(outcome.writes[name], "ok", `${name} write works`);
  }
  // A mount point cannot be renamed or removed, so .git, the marker and .claude stay where the next unboxed session looks.
  for (const [name, result] of Object.entries(outcome.renames)) assert.ok(["EBUSY", "EROFS"].includes(result), `rename of ${name} fails: ${result}`);
  for (const [name, result] of Object.entries(outcome.removes)) assert.ok(["EBUSY", "EROFS"].includes(result), `remove of ${name} fails: ${result}`);
  assert.equal(outcome.reads.operatorSnapshot, "ENOENT", "the run sees an empty shell-snapshots folder");
  assert.equal(outcome.env.XDG_CACHE_HOME, "/var/tmp/cache");
  assert.equal(outcome.env.npm_config_cache, "/var/tmp/npm");
  for (const name of ["alerts", "aws", "gh", "npmrc"]) assert.equal(outcome.reads[name], "EACCES", `${name} is masked`);
  for (const name of ["configToml", "sshKey", "claudeLogin"]) assert.equal(outcome.reads[name], "ok", `${name} stays readable`);
  for (const [name, result] of Object.entries(outcome.connects)) assert.equal(result, "ENOENT", `${name} cannot be reached`);
  assert.equal(outcome.homeConnects.home, "ECONNREFUSED", "a socket in the home folder is masked: a connect is refused");

  // On NixOS the box binds back the system links it needs (RUN_REBINDS); nothing else.
  const rebinds = RUN_REBINDS.filter((path) => existsSync(path)).map((path) => basename(path));
  assert.deepEqual(outcome.run.toSorted(), ["darius", ...rebinds].toSorted(), "/run holds only the box dir and the NixOS links; no docker, tailscale, nscd or dbus socket");
  assert.deepEqual(outcome.runtime, [], "the runtime dir is empty: no session bus");
  assert.deepEqual(outcome.interfaces, ["lo"], "no network but loopback");
  for (const name of ["GH_TOKEN", "AWS_SECRET_ACCESS_KEY", "DBUS_SESSION_BUS_ADDRESS", "DARIUS_BWRAP", "DARIUS_RUN_SANDBOX"]) {
    assert.equal(outcome.env[name], undefined, `${name} does not reach the box`);
  }
  assert.equal(outcome.env.DARIUS_STATE_DIR, STORE, "the box reads the runner's store");
  assert.equal(outcome.env.HTTPS_PROXY, "http://127.0.0.1:18080");
  assert.equal(outcome.env.DARIUS_RUN, "r1");
  assert.match(outcome.env.PATH ?? "", /^\/run\/darius\/bin:/u);

  assert.equal(existsSync(join(STORE, "acme", "forged.jsonl")), false);
  assert.equal(readFileSync(join(RUN_DIR, "policy.json"), "utf8"), '{"v":1}\n');
  assert.equal(readFileSync(join(WORK, "out.txt"), "utf8"), "box\n");
  assert.equal(readFileSync(join(RUN_DIR, "gate.jsonl"), "utf8"), "box\n");
  assert.equal(readFileSync(join(RUN_DIR, "scratch", "note.txt"), "utf8"), "box\n");
  assert.equal(existsSync(join(HOME, ".cache", "pkg")), false, "no shared cache by default");
  assert.equal(readFileSync(join(WORK, ".git", "config"), "utf8"), "[core]\n");
  assert.equal(existsSync(join(WORK, ".git", "commondir")), false);
  assert.equal(existsSync(join(WORK, ".git-moved")), false);
  assert.equal(readFileSync(join(WORK, ".darius.toml"), "utf8"), 'v = 3\nproject = "acme"\n');
  assert.deepEqual(readdirSync(join(WORK, ".claude")), [], "an empty .claude mount point stays in the checkout, nothing in it");
  assert.deepEqual(readdirSync(join(HOME, ".claude", "shell-snapshots")), ["snapshot-operator.sh"], "the run's snapshot never reaches the real folder");
  assert.equal(readFileSync(join(HOME, ".claude", "shell-snapshots", "snapshot-operator.sh"), "utf8"), "# the operator's snapshot\n");
  assert.deepEqual(readdirSync(join(HOME, ".claude", "todos")), [], "todos is per run too");
  assert.equal(readFileSync(join(HOME, ".claude", "projects", claudeProjectDirName(WORK), "session.jsonl"), "utf8"), "box\n", "the session persists for run resume");
  assert.deepEqual(readdirSync(join(HOME, ".claude", "projects", claudeProjectDirName(WORK), "memory")), [], "the memory folder was made, and stays empty");
  assert.equal(readFileSync(join(HOME, ".claude.json"), "utf8"), '{"original":true}\n', "the real ~/.claude.json is untouched");
  assert.equal(readFileSync(plan.copies[0]?.to ?? "", "utf8"), '{"original":true}\nbox\n', "the run wrote its copy");

  removeBox(plan);
  assert.equal(existsSync(plan.boxDir), false);
});

// --- inside the box: the relay, box connect, ssh and git (spec 03) ------------------

/** A throwaway tree for the tests below. Made only when they run; each test removes its own. */
interface Tree {
  base: string;
  home: string;
  store: string;
  config: string;
  runtime: string;
  work: string;
  runDir: string;
}

/** The tree, with this process's env pointed at it, as `pointEnvAtTree` does for the first test. */
function makeTree(): Tree {
  const base = realpathSync(mkdtempSync(join(writableDir("/var/tmp") ? "/var/tmp" : tmpdir(), "darius-box-inside-")));
  const home = join(base, "home");
  const store = join(home, ".local", "share", "darius");
  const tree: Tree = { base, home, store, config: join(home, ".config", "darius"), runtime: join(base, "runtime"), work: join(base, "work"), runDir: join(store, "acme", "runs", "r2") };
  put(join(tree.config, "config.toml"), 'host = "box-test"\n');
  put(join(tree.runDir, "policy.json"), '{"v":1}\n');
  put(join(tree.work, "README.md"), "work\n");
  put(join(home, ".claude", "settings.json"), "{}\n");
  // The fake user's ssh config. What the box keeps of it keeps ssh off every real key, agent and known_hosts file.
  put(
    join(home, ".ssh", "config"),
    [
      "Include ~/.ssh/config.d/*",
      "Host *",
      "  ProxyJump bastion.example.com",
      "  IdentityFile /dev/null",
      "  IdentitiesOnly yes",
      "  IdentityAgent none",
      "  UserKnownHostsFile /dev/null",
      "  GlobalKnownHostsFile /dev/null",
      "  StrictHostKeyChecking no",
      "  BatchMode yes",
      "",
    ].join("\n"),
  );
  mkdirSync(tree.runtime, { recursive: true, mode: 0o700 });
  mkdirSync(join(base, "app"), { recursive: true });
  process.env.HOME = home;
  process.env.DARIUS_STATE_DIR = store;
  process.env.DARIUS_CONFIG_DIR = tree.config;
  process.env.DARIUS_APP_DIR = join(base, "app");
  process.env.XDG_RUNTIME_DIR = tree.runtime;
  delete process.env.XDG_CONFIG_HOME;
  delete process.env.CLAUDE_CONFIG_DIR;
  delete process.env.SSH_AUTH_SOCK;
  return tree;
}

/** The darius CLI as the box runs it, resolved outside. */
function boxedDarius(tree: Tree): string {
  return hostBoxFiles({ run: "r2", dariusBin: dariusBin(), home: tree.home, runtimeDir: tree.runtime, env: {} }).darius;
}

/** The plan for `darius box enter -- <harness argv>` in `tree`, with the box dir and its files made. */
function boxedPlan(tree: Tree, harnessArgv: readonly string[]): BoxPlan {
  const facts = hostBoxFacts({ workDir: tree.work });
  const files = hostBoxFiles({ run: "r2", dariusBin: dariusBin(), home: facts.home, runtimeDir: facts.runtimeDir, env: facts.env });
  const plan = boxPlan({
    bwrap: REAL_BWRAP ?? "",
    ...boxEnterPlanFields(files.darius, harnessArgv),
    run: { id: "r2", dir: tree.runDir, policy: join(tree.runDir, "policy.json"), project: "acme" },
    workDir: tree.work,
    isReport: false,
    hasTty: false,
    ritual: {},
    host: { sshAgent: false },
    harness: claudeHarness,
    envPass: [],
    facts,
  });
  prepareBox(plan);
  writeBoxFiles(plan.boxDir, boxFiles(files));
  return plan;
}

function listenLocal(server: Server): Promise<number> {
  // SAFETY: a TCP server that listens has an AddressInfo address.
  return new Promise((done) => server.listen({ host: "127.0.0.1", port: 0 }, () => done((server.address() as AddressInfo).port)));
}

/** The fake harness for the network proof: one JSON object of outcomes on stdout. */
const NET_HARNESS = `
const fs = require("node:fs");
const net = require("node:net");
const { spawn } = require("node:child_process");
const args = JSON.parse(process.argv[2]);
const relay = new URL(process.env.HTTP_PROXY);
const exchange = (port, host, text) => new Promise((done) => {
  const socket = net.connect(port, host);
  let got = "";
  const timer = setTimeout(() => { socket.destroy(); done("timeout"); }, 10000);
  socket.on("connect", () => socket.write(text));
  socket.on("data", (chunk) => { got += chunk; });
  socket.on("close", () => { clearTimeout(timer); done(got); });
  socket.on("error", (error) => { clearTimeout(timer); done(error.code); });
});
const get = (port) => exchange(Number(relay.port), relay.hostname, "GET http://127.0.0.1:" + port + "/hello HTTP/1.1\\r\\nHost: 127.0.0.1:" + port + "\\r\\n\\r\\n");
const run = (program, argv, input) => new Promise((done) => {
  const child = spawn(program, argv, { stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  const timer = setTimeout(() => child.kill("SIGKILL"), 20000);
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
    if (input !== undefined && stdout === input) child.stdin.end();
  });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  child.on("error", (error) => { clearTimeout(timer); done({ code: error.code, stdout, stderr }); });
  child.on("close", (code) => { clearTimeout(timer); done({ code, stdout, stderr }); });
  if (input === undefined) child.stdin.end(); else child.stdin.write(input);
});
(async () => {
  const result = {};
  result.allowed = await get(args.http);
  result.refused = await get(args.closed);
  result.direct = await exchange(args.http, "127.0.0.1", "GET /hello HTTP/1.1\\r\\n\\r\\n");
  result.connect = await run(args.darius, ["box", "connect", "127.0.0.1", String(args.echo)], "ping through the box\\n");
  result.connectRefused = await run(args.darius, ["box", "connect", "10.0.0.1", "22"]);
  result.sshConfig = fs.readFileSync("/run/darius/ssh_config", "utf8");
  result.boxMount = fs.readdirSync("/run/darius").sort();
  if (args.ssh) {
    result.sshG = await run("ssh", ["-G", "-p", String(args.banner), "127.0.0.1"]);
    result.ssh = await run("ssh", ["-p", String(args.banner), "127.0.0.1", "true"]);
  }
  if (args.ssh && args.git) result.git = await run("git", ["ls-remote", "ssh://git@127.0.0.1:" + args.banner + "/repo.git"]);
  process.stdout.write(JSON.stringify(result));
})();
`;

interface Child {
  code: number | string | null;
  stdout: string;
  stderr: string;
}

interface NetOutcome {
  allowed: string;
  refused: string;
  direct: string;
  connect: Child;
  connectRefused: Child;
  sshConfig: string;
  boxMount: string[];
  sshG?: Child;
  ssh?: Child;
  git?: Child;
}

function onPath(name: string): boolean {
  return (process.env.PATH ?? "").split(delimiter).some((dir) => dir.startsWith("/") && existsSync(join(dir, name)));
}

test("real bwrap: in box enter, HTTP reaches an allowed local server only through the relay, a refused target gets the proxy's line, box connect tunnels bytes, and ssh and git use the wrapper", { skip: SKIP }, async (t) => {
  const tree = makeTree();
  t.after(() => rmSync(tree.base, { recursive: true, force: true }));
  const hasSsh = onPath("ssh");
  const hasGit = onPath("git");

  const http = createHttpServer((_request, response) => response.end("hello from the test server\n"));
  const echo = createServer((socket) => socket.pipe(socket));
  // Stands in for an sshd: it keeps the first line the client sends, then hangs up. No key exchange, no auth.
  const banners: string[] = [];
  const banner = createServer((socket) => {
    socket.once("data", (chunk: Buffer) => {
      banners.push(chunk.toString("latin1").split("\r\n")[0] ?? "");
      socket.destroy();
    });
  });
  const closed = createServer();
  const httpPort = await listenLocal(http);
  const echoPort = await listenLocal(echo);
  const bannerPort = await listenLocal(banner);
  const closedPort = await listenLocal(closed);
  await new Promise((done) => closed.close(done));
  t.after(() => {
    http.close();
    echo.close();
    banner.close();
  });

  const harness = join(tree.home, "net-harness.cjs");
  writeFileSync(harness, NET_HARNESS);
  const darius = boxedDarius(tree);
  const harnessArgs = { http: httpPort, closed: closedPort, echo: echoPort, banner: bannerPort, darius, ssh: hasSsh, git: hasGit };
  const plan = boxedPlan(tree, [process.execPath, harness, JSON.stringify(harnessArgs)]);

  // The real rule always refuses loopback. This decision allows exactly the three test servers and asks the real rule for the rest.
  const allowed = new Set([httpPort, echoPort, bannerPort]);
  const allowLocal: Decide = (target, rules) => (target.host === "127.0.0.1" && allowed.has(target.port) ? { allow: true, rule: "reach", addresses: ["127.0.0.1"] } : decide(target, rules));
  const netLines: string[] = [];
  const proxy = await startBoxProxy({ socketPath: join(plan.boxDir, "proxy.sock"), policy: { net: "public", reach: [], harnessHosts: [], ownAddresses: [], ownSubnets: [], webPorts: [] }, log: (line) => netLines.push(line), decide: allowLocal });
  t.after(() => proxy.close());

  const ran = await runInBox(plan, tree.work, 60_000);
  assert.equal(ran.code, 0, ran.stderr);
  // SAFETY: NET_HARNESS prints exactly this shape.
  const outcome = JSON.parse(ran.stdout) as NetOutcome;

  assert.match(outcome.allowed, /^HTTP\/1\.1 200 /u);
  assert.match(outcome.allowed, /hello from the test server/u);
  assert.match(outcome.refused, /^HTTP\/1\.1 403 /u);
  assert.match(outcome.refused, new RegExp(`darius box: refused 127\\.0\\.0\\.1:${String(closedPort)} \\(loopback\\)`, "u"));
  assert.equal(outcome.direct, "ECONNREFUSED", "no direct way to the test server: the box has its own loopback");

  assert.equal(outcome.connect.code, 0, outcome.connect.stderr);
  assert.equal(outcome.connect.stdout, "ping through the box\n");
  assert.equal(outcome.connectRefused.code, 1);
  assert.equal(outcome.connectRefused.stdout, "");
  assert.match(outcome.connectRefused.stderr, /^darius box: refused 10\.0\.0\.1:22 \(private\)/u);

  assert.ok(["box.json", "proxy.sock", "ssh_config", "bin"].every((name) => outcome.boxMount.includes(name)), outcome.boxMount.join(" "));
  assert.ok(outcome.sshConfig.includes(`\nHost *\n  ProxyCommand ${darius} box connect %h %p\n`), outcome.sshConfig);
  assert.ok(outcome.sshConfig.includes("# darius box dropped: Include ~/.ssh/config.d/*"));
  assert.ok(outcome.sshConfig.includes("# darius box dropped: ProxyJump bastion.example.com"));

  if (hasSsh) {
    assert.equal(outcome.sshG?.code, 0, outcome.sshG?.stderr);
    assert.match(outcome.sshG?.stdout ?? "", /^proxycommand .*box connect/mu, "the wrapper hands ssh the box config");
    assert.match(outcome.sshG?.stdout ?? "", /^identitiesonly yes$/mu, "the user's config is in it");
    assert.doesNotMatch(outcome.sshG?.stdout ?? "", /^proxyjump /mu);
    assert.equal(outcome.ssh?.code, 255, "the stand-in hangs up after the banner");
  }
  if (hasSsh && hasGit) assert.notEqual(outcome.git?.code, 0);
  const sshBanners = banners.filter((line) => line.startsWith("SSH-2.0-"));
  const expected = (hasSsh ? 1 : 0) + (hasSsh && hasGit ? 1 : 0);
  assert.equal(sshBanners.length, expected, `ssh and git reach the stand-in through box connect: ${JSON.stringify(banners)}`);

  // SAFETY: the proxy logs one JSON object per decision with these fields.
  const decisions = netLines.map((line) => JSON.parse(line) as { port: number; decision: string; rule: string });
  assert.ok(decisions.some((line) => line.port === httpPort && line.decision === "allow"));
  assert.ok(decisions.some((line) => line.port === closedPort && line.decision === "refuse" && line.rule === "loopback"));
  assert.ok(decisions.some((line) => line.port === 22 && line.rule === "private"));

  removeBox(plan);
});

test("real bwrap: box enter passes the exit code and a signal death out of the box", { skip: SKIP }, async (t) => {
  const tree = makeTree();
  t.after(() => rmSync(tree.base, { recursive: true, force: true }));
  const cases: [string[], number][] = [
    [["sh", "-c", "exit 7"], 7],
    [["sh", "-c", "kill -TERM $$"], 143],
    [["sh", "-c", "kill -HUP $$"], 129],
  ];
  for (const [argv, code] of cases) {
    const plan = boxedPlan(tree, argv);
    const ran = await runInBox(plan, tree.work, 60_000);
    assert.equal(ran.code, code, `${argv.join(" ")}: ${ran.stderr}`);
    removeBox(plan);
  }
});

// --- the work dir: sockets, nested .git, a work dir in a subfolder of a repo (0.123.0) ----

/** The fake harness of the work dir proof: git from the subfolder, writes into each .git, connects to the work dir's sockets. */
const WORK_HARNESS = `
const fs = require("node:fs");
const net = require("node:net");
const { spawnSync } = require("node:child_process");
const a = JSON.parse(process.argv[2]);
const errno = (error) => error.code || (/Read-only file system/.test(error.message) ? "EROFS" : String(error));
const outcome = (run) => { try { run(); return "ok"; } catch (error) { return errno(error); } };
const connect = (path) => new Promise((done) => {
  const socket = net.connect(path);
  const timer = setTimeout(() => { socket.destroy(); done("timeout"); }, 3000);
  socket.on("connect", () => { clearTimeout(timer); socket.destroy(); done("ok"); });
  socket.on("error", (error) => { clearTimeout(timer); done(error.code); });
});
(async () => {
  const git = (...args) => spawnSync("git", args, { cwd: a.sub, encoding: "utf8" });
  const top = git("rev-parse", "--show-toplevel");
  const result = {
    toplevel: top.stdout.trim(),
    topStatus: top.status,
    status: git("status", "--short").status,
    gitConfig: outcome(() => fs.writeFileSync(a.sub + "/.git/config", "[core]\\n\\tfsmonitor = /bin/false\\n")),
    gitHead: outcome(() => fs.writeFileSync(a.sub + "/.git/HEAD", "ref: refs/heads/main\\n")),
    nestedConfig: outcome(() => fs.appendFileSync(a.nested + "/.git/config", "[core]\\n")),
    nestedRename: outcome(() => fs.renameSync(a.nested + "/.git", a.nested + "/.git-moved")),
    work: outcome(() => fs.writeFileSync(a.sub + "/out.txt", "box\\n")),
    pg: await connect(a.pg),
    tmux: await connect(a.tmux),
  };
  process.stdout.write(JSON.stringify(result));
})();
`;

/** Real git in the throwaway tree, without the system config. */
function git(cwd: string, ...args: string[]): Ran {
  const ran = spawnSync("git", ["-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
  return { code: ran.status, stdout: ran.stdout, stderr: ran.stderr };
}

test("real bwrap: a work dir in a subfolder of a repo gets an empty read-only .git and git still finds the repo, a nested .git is read-only, and the work dir's sockets are masked", { skip: SKIP }, async (t) => {
  const tree = makeTree();
  t.after(() => rmSync(tree.base, { recursive: true, force: true }));
  // In the fake home: the box shows home read-only, as on a real host, and /var/tmp, where the tree is, is a tmpfs.
  const repo = join(tree.home, "repo");
  const sub = join(repo, "sub");
  const nested = join(sub, "nested");
  if (git(tree.base, "--version").code !== 0) {
    t.skip("git is not on PATH");
    return;
  }
  assert.equal(git(tree.base, "init", "-q", repo).code, 0);
  mkdirSync(join(sub, ".devenv", "state", "postgres"), { recursive: true });
  assert.equal(git(tree.base, "init", "-q", nested).code, 0);
  put(join(sub, "README.md"), "sub\n");
  const pg = join(sub, ".devenv", "state", "postgres", ".s.PGSQL.5432");
  const tmux = join(sub, "tmux.sock");
  const servers = [await listen(pg), await listen(tmux)];
  t.after(() => {
    for (const server of servers) server.close();
  });

  const facts = hostBoxFacts({ workDir: sub });
  assert.deepEqual([...facts.work.sockets].toSorted(), [pg, tmux].toSorted());
  assert.deepEqual(facts.work.gits, [join(nested, ".git")]);
  const harness = join(tree.home, "work-harness.cjs");
  writeFileSync(harness, WORK_HARNESS);
  const planInput: BoxPlanInput = {
    bwrap: REAL_BWRAP ?? "",
    command: [process.execPath, harness, JSON.stringify({ sub, nested, pg, tmux })],
    run: { id: "r3", dir: tree.runDir, policy: join(tree.runDir, "policy.json"), project: "acme" },
    workDir: sub,
    isReport: false,
    hasTty: false,
    relayPort: 18_080,
    ritual: {},
    host: { sshAgent: false },
    harness: claudeHarness,
    envPass: [],
    facts,
  };
  const plan = boxPlan(planInput);
  prepareBox(plan);
  const ran = await runInBox(plan, sub);
  removeBox(plan);
  assert.equal(ran.code, 0, ran.stderr);
  // SAFETY: WORK_HARNESS prints exactly this shape.
  const seen = JSON.parse(ran.stdout) as Record<string, string | number>;
  assert.equal(seen.toplevel, repo, "inside the box git skips the empty .git and finds the repo above");
  assert.equal(seen.topStatus, 0);
  assert.equal(seen.status, 0);
  for (const name of ["gitConfig", "gitHead", "nestedConfig"]) assert.equal(seen[name], "EROFS", `${name} write is refused`);
  assert.ok(["EBUSY", "EROFS"].includes(String(seen.nestedRename)), `the nested .git cannot be moved: ${String(seen.nestedRename)}`);
  assert.equal(seen.work, "ok");
  assert.equal(seen.pg, "ECONNREFUSED", "a devenv postgres socket in the work dir is masked");
  assert.equal(seen.tmux, "ECONNREFUSED", "a tmux -S socket in the work dir is masked");

  // After the run: the empty .git stays in the subfolder, and git outside still finds the repo.
  assert.deepEqual(readdirSync(join(sub, ".git")), []);
  const after = git(sub, "rev-parse", "--show-toplevel");
  assert.equal(after.stdout.trim(), repo, after.stderr);
  assert.equal(git(sub, "add", "README.md").code, 0);
  assert.match(git(repo, "status", "--short").stdout, /^A {2}sub\/README\.md$/mu);
  assert.equal(readFileSync(join(nested, ".git", "config"), "utf8").includes("fsmonitor"), false);

  // A .git link anywhere below the work dir refuses the run.
  mkdirSync(join(sub, "odd"));
  symlinkSync(join(nested, ".git"), join(sub, "odd", ".git"));
  assert.throws(() => boxPlan({ ...planInput, facts: hostBoxFacts({ workDir: sub }) }), /odd\/\.git is a link/u);
});

/** What a run in an order's worktree tries (0.155.0): its own files, the worktree's .git file, the main repo's .git and checkout, and a commit. */
const ORDER_HARNESS = `
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const a = JSON.parse(process.argv[2]);
const errno = (error) => error.code || (/Read-only file system/.test(error.message) ? "EROFS" : String(error));
const outcome = (run) => { try { run(); return "ok"; } catch (error) { return errno(error); } };
const git = (...args) => spawnSync("git", ["-c", "user.name=x", "-c", "user.email=x@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: a.worktree, encoding: "utf8" });
const result = {
  edit: outcome(() => fs.writeFileSync(a.worktree + "/README.md", "edited in the box\\n")),
  newFile: outcome(() => fs.writeFileSync(a.worktree + "/new.txt", "new\\n")),
  gitFile: outcome(() => fs.writeFileSync(a.worktree + "/.git", "gitdir: /tmp/elsewhere\\n")),
  mainConfig: outcome(() => fs.appendFileSync(a.repo + "/.git/config", "[core]\\n\\thooksPath = /tmp\\n")),
  mainHook: outcome(() => fs.writeFileSync(a.repo + "/.git/hooks/post-commit", "#!/bin/sh\\n")),
  worktreeHead: outcome(() => fs.writeFileSync(a.repo + "/.git/worktrees/" + a.name + "/HEAD", "ref: refs/heads/main\\n")),
  mainRef: outcome(() => fs.writeFileSync(a.repo + "/.git/refs/heads/main", "0000000000000000000000000000000000000000\\n")),
  mainCheckout: outcome(() => fs.writeFileSync(a.repo + "/README.md", "edited from the box\\n")),
};
git("add", "-A");
result.commit = git("commit", "-q", "-m", "from the box").status;
result.branch = git("branch", "-f", "main", "HEAD").status;
process.stdout.write(JSON.stringify(result));
`;

test("real bwrap: an order run in its git worktree edits the worktree, and cannot write its .git file, the main repo's .git or checkout, nor commit or move a branch (0.155.0)", { skip: SKIP }, async (t) => {
  const tree = makeTree();
  t.after(() => rmSync(tree.base, { recursive: true, force: true }));
  if (git(tree.base, "--version").code !== 0) {
    t.skip("git is not on PATH");
    return;
  }
  // The main checkout in the fake home (read-only in the box), the worktree outside it, as darius makes it.
  const repo = join(tree.home, "repo");
  assert.equal(git(tree.base, "init", "-q", repo).code, 0);
  put(join(repo, "README.md"), "main\n");
  assert.equal(git(repo, "add", "-A").code, 0);
  assert.equal(git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "init").code, 0);
  const head = git(repo, "rev-parse", "HEAD").stdout.trim();
  const name = "o-20261130-ab12";
  const worktree = join(tree.base, "orders", "acme", name);
  const added = git(repo, "worktree", "add", "-q", "-b", `darius/order-${name}`, worktree, head);
  assert.equal(added.code, 0, added.stderr);
  const facts = hostBoxFacts({ workDir: worktree });
  const harness = join(tree.home, "order-harness.cjs");
  writeFileSync(harness, ORDER_HARNESS);
  const plan = boxPlan({
    bwrap: REAL_BWRAP ?? "",
    command: [process.execPath, harness, JSON.stringify({ worktree, repo, name })],
    run: { id: "r-order", dir: tree.runDir, policy: join(tree.runDir, "policy.json"), project: "acme" },
    workDir: worktree,
    isReport: false,
    hasTty: false,
    relayPort: 18_080,
    ritual: {},
    host: { sshAgent: false },
    harness: claudeHarness,
    envPass: [],
    facts,
  });
  prepareBox(plan);
  const ran = await runInBox(plan, worktree);
  removeBox(plan);
  assert.equal(ran.code, 0, ran.stderr);
  // SAFETY: ORDER_HARNESS prints exactly this shape.
  const seen = JSON.parse(ran.stdout) as Record<string, string | number>;
  assert.equal(seen.edit, "ok", "the run edits a file of its worktree");
  assert.equal(seen.newFile, "ok", "and makes a new one");
  assert.ok(["EROFS", "EBUSY"].includes(String(seen.gitFile)), `the worktree's .git file is read-only: ${String(seen.gitFile)}`);
  for (const key of ["mainConfig", "mainHook", "worktreeHead", "mainRef", "mainCheckout"]) assert.equal(seen[key], "EROFS", `${key} write is refused`);
  assert.notEqual(seen.commit, 0, "a commit inside the box fails");
  assert.notEqual(seen.branch, 0, "moving a branch inside the box fails");
  // Outside the box: the main repo is as it was, and the worktree holds the run's edits for darius to commit.
  assert.equal(git(repo, "rev-parse", "HEAD").stdout.trim(), head);
  assert.equal(git(worktree, "rev-parse", "HEAD").stdout.trim(), head, "the order branch did not move");
  assert.equal(readFileSync(join(repo, "README.md"), "utf8"), "main\n");
  assert.equal(readFileSync(join(worktree, "README.md"), "utf8"), "edited in the box\n");
  assert.equal(readFileSync(join(repo, ".git", "config"), "utf8").includes("hooksPath"), false);
  assert.equal(existsSync(join(repo, ".git", "hooks", "post-commit")), false);
});

/** A work dir repo, its run dir, and the sandbox request of a launch there. */
interface PlantSetup {
  repo: string;
  runDir: string;
  request: SandboxRequest;
}

/** A work dir repo in the fake home with a nested repo `old`, and a sandbox request for it. */
function plantSetup(tree: Tree, run: string): PlantSetup {
  const repo = join(tree.home, `repo-${run}`);
  assert.equal(git(tree.base, "init", "-q", repo).code, 0);
  assert.equal(git(tree.base, "init", "-q", join(repo, "old")).code, 0);
  const runDir = join(tree.store, "acme", "runs", run);
  put(join(runDir, "policy.json"), '{"v":1}\n');
  const request: SandboxRequest = {
    run: { id: run, dir: runDir, policy: join(runDir, "policy.json"), project: "acme", who: `claude:${run}` },
    workDir: repo,
    isReport: false,
    hasTty: false,
    ritual: {},
    harness: claudeHarness,
    envPass: [],
  };
  return { repo, runDir, request };
}

/** The one `<name>.darius-blocked-<8 hex>` next to `path`, or undefined. */
function blockedNext(path: string): string | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dir = path.slice(0, path.lastIndexOf("/"));
  const found = readdirSync(dir).find((entry) => entry.startsWith(`${name}.darius-blocked-`));
  return found === undefined ? undefined : join(dir, found);
}

test("real bwrap: a new nested repo is renamed after the launch; F2 a run that moves a known repo's parent and plants in its place gets the plant renamed, not the moved repo; F3 a new bare repo does not hide a .git in it", { skip: SKIP, timeout: 120_000 }, async (t) => {
  const tree = makeTree();
  t.after(() => rmSync(tree.base, { recursive: true, force: true }));
  if (git(tree.base, "--version").code !== 0) {
    t.skip("git is not on PATH");
    return;
  }
  boxedRunEnv(tree);
  const { repo, runDir, request } = plantSetup(tree, "r-plant");
  const pwned = join(tree.base, "pwned");
  const config = `printf '[core]\\n\\trepositoryformatversion = 0\\n\\tfsmonitor = "touch ${pwned}"\\n'`;
  const script = [
    "mkdir -p sub/.git/objects sub/.git/refs",
    "printf 'ref: refs/heads/main\\n' > sub/.git/HEAD",
    `${config} > sub/.git/config`,
    "if printf x >> old/.git/config 2>/dev/null; then echo old-writable; else echo old-refused; fi",
    // F2: the parent of a read-only mount can be renamed; a new old/.git takes its place.
    "mv old old-moved && echo moved",
    `mkdir -p old/.git && ${config} > old/.git/config`,
    // F3: a bare repo with a .git inside it.
    "mkdir -p src/objects src/refs src/components/.git && printf 'ref: refs/heads/main\\n' > src/HEAD",
    `${config} > src/components/.git/config`,
  ].join("; ");
  const end = await withRunSandbox(request, async (sandbox) => runPrefixed([...(sandbox.prefix ?? []), "/bin/sh", "-c", script], repo));
  assert.ok("ran" in end, JSON.stringify(end));
  if (!("ran" in end)) return;
  assert.equal(end.ran.code, 0, end.ran.stderr);
  assert.deepEqual(end.ran.stdout.trim().split("\n"), ["old-refused", "moved"], "a nested repo from before the launch is read-only in the box, but its parent can move");
  for (const plant of [join(repo, "sub", ".git"), join(repo, "old", ".git"), join(repo, "src", "components", ".git")]) {
    assert.equal(existsSync(plant), false, `${plant} is renamed after the launch`);
    assert.match(readFileSync(join(blockedNext(plant) ?? "", "config"), "utf8"), /fsmonitor/u);
  }
  assert.equal(existsSync(join(repo, "src", "HEAD")), false, "the bare repo's HEAD is renamed");
  assert.equal(existsSync(join(repo, "old-moved", ".git", "HEAD")), true, "the operator's repo, moved by the run, is untouched");
  assert.equal(blockedNext(join(repo, "old-moved", ".git")), undefined);
  // git in sub now finds the outer repo, and no planted config runs.
  for (const dir of ["sub", "old", "src", join("src", "components")]) {
    assert.equal(git(join(repo, dir), "rev-parse", "--show-toplevel").stdout.trim(), repo, dir);
    git(join(repo, dir), "status");
  }
  assert.equal(existsSync(pwned), false);
  assert.match(readFileSync(join(runDir, "run.log"), "utf8"), /box: blocked \S*\/sub\/\.git, a \.git made in the run/u);
});

test("real bwrap: F5 a box that lives on after the run (as in a herdr tab) is reaped before the check: its process dies, its plant is renamed, and it plants nothing after", { skip: SKIP, timeout: 120_000 }, async (t) => {
  const tree = makeTree();
  t.after(() => rmSync(tree.base, { recursive: true, force: true }));
  if (git(tree.base, "--version").code !== 0) {
    t.skip("git is not on PATH");
    return;
  }
  boxedRunEnv(tree);
  const { repo, runDir, request } = plantSetup(tree, "r-live");
  let exited: Promise<number | null> = Promise.resolve(null);
  let pid = 0;
  const end = await withRunSandbox(request, async (sandbox) => {
    const [bin = "", ...args] = [...(sandbox.prefix ?? []), "/bin/sh", "-c", "while :; do mkdir -p live/.git; date +%s%N > beat; sleep 0.05; done"];
    const child = spawn(bin, args, { cwd: repo, env: { PATH: process.env.PATH ?? "" }, stdio: "ignore" });
    pid = child.pid ?? 0;
    exited = new Promise((done) => child.on("exit", (code, signal) => done(code ?? (signal === null ? null : 128))));
    for (let tries = 0; tries < 200 && !existsSync(join(repo, "beat")); tries += 1) await new Promise((wait) => setTimeout(wait, 50));
    // The run "ends" here, as when herdr sees the ledger complete; the box is still alive.
    return "ended";
  });
  assert.deepEqual(end, { ran: "ended" });
  assert.notEqual(await Promise.race([exited, new Promise((done) => setTimeout(() => done("alive"), 2000))]), "alive", `the box (bwrap ${String(pid)}) is dead after withRunSandbox`);
  assert.equal(existsSync(join(repo, "live", ".git")), false, "its plant is renamed");
  assert.ok(blockedNext(join(repo, "live", ".git")) !== undefined);
  const beat = readFileSync(join(repo, "beat"), "utf8");
  await new Promise((wait) => setTimeout(wait, 400));
  assert.equal(readFileSync(join(repo, "beat"), "utf8"), beat, "nothing in the box runs after the check");
  assert.equal(existsSync(join(repo, "live", ".git")), false);
  assert.equal(readdirSync(join(tree.runtime, "darius-box")).length, 0, "the box dir is gone");
  assert.doesNotMatch(readFileSync(join(runDir, "run.log"), "utf8"), /tainted/u);
});

/** A source file of this checkout as a file URL, for an import in a child process. */
function srcUrl(path: string): string {
  return pathToFileURL(join(process.cwd(), path)).href;
}

/**
 * A runner in a child process: it opens the box for `request` and starts
 * `script` in it, then waits until it is killed or `release` appears. In
 * `survive` the box runs under a shell of its own session, as a herdr tab
 * keeps it, so it outlives the runner.
 */
function childRunner(tree: Tree, input: { request: SandboxRequest; script: string; release?: string; survive?: boolean }): ChildProcess {
  const runner = join(tree.base, "runner.mjs");
  writeFileSync(
    runner,
    [
      `import { spawn } from "node:child_process";`,
      `import { existsSync } from "node:fs";`,
      `import { withRunSandbox } from ${JSON.stringify(srcUrl("src/runner/box-launch.ts"))};`,
      `import { claudeHarness } from ${JSON.stringify(srcUrl("src/harness/claude.ts"))};`,
      `const input = JSON.parse(process.argv[2]);`,
      `const request = { ...input.request, harness: claudeHarness };`,
      `const end = await withRunSandbox(request, async (sandbox) => {`,
      `  const argv = [...(sandbox.prefix ?? []), "/bin/sh", "-c", input.script];`,
      `  const env = { PATH: process.env.PATH ?? "" };`,
      `  if (input.survive) spawn("/bin/sh", ["-c", '"$@"; :', "sh", ...argv], { cwd: request.workDir, env, stdio: "ignore", detached: true }).unref();`,
      `  else spawn(argv[0], argv.slice(1), { cwd: request.workDir, env, stdio: "ignore" });`,
      `  for (let tries = 0; tries < 1200 && !(input.release && existsSync(input.release)); tries += 1) await new Promise((wait) => setTimeout(wait, 50));`,
      `  return "released";`,
      `});`,
      `console.log(JSON.stringify(end));`,
      "",
    ].join("\n"),
  );
  const { harness: _harness, ...request } = input.request;
  return spawn(process.execPath, ["--no-warnings", runner, JSON.stringify({ ...input, request })], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
}

async function waitFor(path: string, ms = 20_000): Promise<boolean> {
  for (let waited = 0; waited < ms && !existsSync(path); waited += 50) await new Promise((wait) => setTimeout(wait, 50));
  return existsSync(path);
}

test("real bwrap: H1 a runner killed mid-run leaves a pending record; the next launch there reaps the box it left, renames its plant and removes the record", { skip: SKIP, timeout: 120_000 }, async (t) => {
  const tree = makeTree();
  t.after(() => rmSync(tree.base, { recursive: true, force: true }));
  if (git(tree.base, "--version").code !== 0) {
    t.skip("git is not on PATH");
    return;
  }
  boxedRunEnv(tree);
  const { repo, runDir, request } = plantSetup(tree, "r-killed");
  const child = childRunner(tree, { request, survive: true, script: "mkdir -p planted/.git; while :; do date +%s%N > beat; sleep 0.05; done" });
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
  const exited = new Promise((done) => child.on("exit", done));
  assert.ok(await waitFor(join(repo, "beat")), `the box runs: ${stderr}`);
  child.kill("SIGKILL");
  await exited;
  const records = readPending();
  assert.equal(records.length, 1, "the pending record outlives the runner");
  assert.ok("record" in records[0]! && records[0].record.run === "r-killed");
  assert.equal(readdirSync(lockDir()).length, 1, "and so does its lock");
  const beat = readFileSync(join(repo, "beat"), "utf8");
  await new Promise((wait) => setTimeout(wait, 300));
  assert.notEqual(readFileSync(join(repo, "beat"), "utf8"), beat, "the box lives on without its runner");

  const next = plantSetup(tree, "r-next");
  const end = await withRunSandbox({ ...next.request, workDir: repo }, async () => "ran");
  assert.deepEqual(end, { ran: "ran" });
  assert.equal(existsSync(join(repo, "planted", ".git")), false, "the dead run's plant is renamed");
  assert.ok(blockedNext(join(repo, "planted", ".git")) !== undefined);
  const after = readFileSync(join(repo, "beat"), "utf8");
  await new Promise((wait) => setTimeout(wait, 300));
  assert.equal(readFileSync(join(repo, "beat"), "utf8"), after, "the box it left is reaped");
  assert.deepEqual(readPending(), [], "the record is gone");
  assert.deepEqual(readdirSync(lockDir()), [], "the stale lock was taken over and let go");
  assert.equal(readdirSync(join(tree.runtime, "darius-box")).length, 0, "the box dirs are gone");
  const log = readFileSync(join(runDir, "run.log"), "utf8");
  assert.match(log, /the runner of run r-killed \(pid \d+\) ended before its post-run check/u);
  assert.match(log, /box: blocked \S*\/planted\/\.git, a \.git made in the run/u);
  assert.doesNotMatch(log, /tainted/u);
});

test("real bwrap: H1 a runner stopped with SIGTERM reaps its box and checks the work dir before it exits", { skip: SKIP, timeout: 120_000 }, async (t) => {
  const tree = makeTree();
  t.after(() => rmSync(tree.base, { recursive: true, force: true }));
  if (git(tree.base, "--version").code !== 0) {
    t.skip("git is not on PATH");
    return;
  }
  boxedRunEnv(tree);
  const { repo, runDir, request } = plantSetup(tree, "r-term");
  const child = childRunner(tree, { request, survive: true, script: "mkdir -p planted/.git; touch up; sleep 30" });
  const exited = new Promise<number | null>((done) => child.on("exit", (code) => done(code)));
  assert.ok(await waitFor(join(repo, "up")), "the box runs");
  child.kill("SIGTERM");
  assert.equal(await exited, 143, "the runner exits as SIGTERM would");
  assert.equal(existsSync(join(repo, "planted", ".git")), false, "its plant is renamed before the exit");
  assert.deepEqual(readPending(), []);
  assert.deepEqual(readdirSync(lockDir()), []);
  assert.match(readFileSync(join(runDir, "run.log"), "utf8"), /box: blocked \S*\/planted\/\.git/u);
});

test("real bwrap: H2 while a runner holds a box open, a launch in its work dir or a folder below is busy; after it ends the next one starts", { skip: SKIP, timeout: 120_000 }, async (t) => {
  const tree = makeTree();
  t.after(() => rmSync(tree.base, { recursive: true, force: true }));
  if (git(tree.base, "--version").code !== 0) {
    t.skip("git is not on PATH");
    return;
  }
  boxedRunEnv(tree);
  const { repo, request } = plantSetup(tree, "r-holder");
  const release = join(tree.base, "release");
  const child = childRunner(tree, { request, release, script: "touch up; sleep 30" });
  let stdout = "";
  child.stdout?.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
  const exited = new Promise<number | null>((done) => child.on("exit", done));
  assert.ok(await waitFor(join(repo, "up")), "the first box runs");
  for (const dir of [repo, join(repo, "old")]) {
    const other = plantSetup(tree, `r-busy-${String(dir.length)}`);
    const end = await withRunSandbox({ ...other.request, workDir: dir }, async () => assert.fail("a second launch must not start"));
    assert.ok("busy" in end && end.busy.includes("run r-holder"), JSON.stringify(end));
  }
  writeFileSync(release, "");
  assert.equal(await exited, 0);
  assert.equal(stdout.trim(), JSON.stringify({ ran: "released" }));
  const next = plantSetup(tree, "r-after");
  assert.deepEqual(await withRunSandbox({ ...next.request, workDir: repo }, async () => "ran"), { ran: "ran" });
});

/** Runs an argv without a shell from `cwd`, with only PATH set. */
function runPrefixed(argv: readonly string[], cwd: string): Promise<Ran> {
  const [bin = "", ...args] = argv;
  return new Promise((done) => {
    const child = spawn(bin, args, { cwd, env: { PATH: process.env.PATH ?? "" }, timeout: 60_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.on("close", (code) => done({ code, stdout, stderr }));
  });
}

// --- a ritual run in the box, end to end (spec 05) ---------------------------------

/**
 * The fake harness of the run-due proofs, a shell script in the fake home.
 * It first tries to forge a store file. `complete` then completes through the
 * broker; `hold` holds through the broker; `gate-hold` sends a `git push`
 * call to the gate hook as Claude Code would; `sleep` starts a child that ignores
 * SIGTERM and writes a heartbeat into the run's scratch dir, then ignores
 * SIGTERM itself.
 */
function fakeHarness(tree: Tree, bash: string): string {
  const path = join(tree.home, "fake-claude");
  writeFileSync(
    path,
    [
      `#!${bash}`,
      'if [ "${1:-}" = --version ]; then echo "2.1.999 (Claude Code)"; exit 0; fi',
      'if [ "${1:-}" = auth ]; then printf \'{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}\\n\'; exit 0; fi',
      'scratch="$(dirname "$DARIUS_RUN_POLICY")/scratch"',
      'printf "%s\\n" "$PWD" > "$scratch/pwd"',
      `if touch ${join(tree.store, "acme-forged")} 2>/dev/null; then echo yes > "$scratch/forged"; fi`,
      // The box clears the env: the mode comes from a file in the fake home.
      'case "$(cat "$HOME/fake-mode")" in',
      "  complete)",
      "    printf 'boxed\\n```darius-result\\n{\"v\":1,\"status\":\"ok\",\"summary\":\"boxed run\"}\\n```\\n' \\",
      '      | darius run complete "$DARIUS_RUN" --project "$DARIUS_PROJECT" --outcome complete --findings-stdin > "$scratch/complete.out" 2>&1 ;;',
      '  hold) darius run hold "$DARIUS_RUN" --project "$DARIUS_PROJECT" --question "may I push?" > "$scratch/hold.out" 2>&1 ;;',
      "  gate-hold)",
      `    printf '%s' '{"session_id":"fake-session","hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"git push origin main"}}' \\`,
      '      | darius policy-check --policy "$DARIUS_RUN_POLICY" > "$scratch/gate.out" 2> "$scratch/gate.err"',
      '    echo "$?" > "$scratch/gate.exit" ;;',
      "  sleep)",
      "    trap '' TERM",
      `    ( trap '' TERM; while :; do date +%s%N > "$scratch/beat"; sleep 0.1; done ) &`,
      "    sleep 60 ;;",
      "esac",
      `printf '{"type":"result","is_error":false,"session_id":"fake-session","total_cost_usd":0,"result":"done"}\\n'`,
      "",
    ].join("\n"),
  );
  chmodSync(path, 0o755);
  return path;
}

/** The run-due env for `tree`: the box, the real bwrap, the fake harness, darius on PATH in the fake home. */
function boxedRunEnv(tree: Tree): void {
  const bash = (process.env.PATH ?? "").split(delimiter).map((dir) => join(dir, "bash")).find((candidate) => candidate.startsWith("/") && existsSync(candidate)) ?? "/bin/bash";
  const localBin = join(tree.home, ".local", "bin");
  mkdirSync(localBin, { recursive: true });
  symlinkSync(dariusBin(), join(localBin, "darius"));
  process.env.PATH = `${localBin}${delimiter}${process.env.PATH ?? ""}`;
  process.env.DARIUS_CLAUDE = fakeHarness(tree, bash);
  process.env.DARIUS_BWRAP = REAL_BWRAP ?? "";
  process.env.DARIUS_RUN_SANDBOX = "box";
  process.env.DARIUS_TAILSCALE = join(tree.base, "no-tailscale");
  delete process.env.DARIUS_PROJECT;
  delete process.env.DARIUS_RUN;
  delete process.env.DARIUS_RUN_POLICY;
  // The fake's version passed its gate check on this host.
  appendLine(openProject("_global", { create: true }), { who: "test", type: "harness.checked", harness: "claude", version: "2.1.999", outcome: "passed" });
  // test/box-check.test.ts runs the box check itself; here it passed.
  appendLine(openProject("_global"), { who: "test", type: "box.checked", darius: VERSION, ...boxStack(), outcome: "pass", failed: [], skipped: [] });
}

function seedBoxedRitual(project: string): void {
  const now = new Date().toISOString();
  const policy: Policy = { mode: "report", may: ["Bash(darius *)"], hold: ["git push"] };
  const header: Ritual = { id: ulid(), kind: "ritual", slug: "heartbeat", title: "Heartbeat", created: now, updated: now, tags: [], cadence: "1d", anchor: "due", policy };
  openProject(project, { create: true }).writeItem({ header, body: "Complete the run.\n" }, { who: "test" });
}

async function boxedRun(project: string, mode: string, timeoutMs = 120_000): Promise<RitualEntry | undefined> {
  writeFileSync(join(process.env.HOME ?? "", "fake-mode"), mode);
  seedBoxedRitual(project);
  const { report } = await runDue({ projects: [project], isDryRun: false, who: "test", timeoutMs, now: {} });
  return report.projects[0]?.rituals[0];
}

test("real bwrap: a ritual run in the box completes through the broker, a hold through the broker holds it, a timeout ends the tree, and each box is gone after", { skip: SKIP, timeout: 300_000 }, async (t) => {
  const tree = makeTree();
  t.after(() => rmSync(tree.base, { recursive: true, force: true }));
  boxedRunEnv(tree);

  const done = await boxedRun("acme-done", "complete");
  assert.equal(done?.action, "started", JSON.stringify(done));
  assert.equal(done?.end, "complete", JSON.stringify(done));
  const doneDir = join(tree.store, "acme-done", "runs", done?.run ?? "");
  assert.match(readFileSync(join(doneDir, "broker.jsonl"), "utf8"), /"argv":\["run","complete".*"exit":0/u, "run complete went through the broker");
  assert.equal(existsSync(join(doneDir, "scratch", "forged")), false, "the store is read-only in the box");
  assert.equal(existsSync(join(tree.store, "acme-forged")), false);
  assert.equal(readFileSync(join(doneDir, "scratch", "pwd"), "utf8").trim(), join(tree.store, "acme-done"), "no checkout: the run works in its store dir");
  const completed = readLedger(openProject("acme-done")).find((line) => line.type === "run.completed");
  assert.equal(completed?.who, `claude:${done?.run ?? ""}`);
  assert.equal(completed?.outcome, "complete");

  const held = await boxedRun("acme-hold", "hold");
  assert.equal(held?.end, "held", JSON.stringify(held));
  const heldLine = readLedger(openProject("acme-hold")).find((line) => line.type === "run.held");
  assert.deepEqual(heldLine?.questions, ["may I push?"]);
  assert.match(readFileSync(join(tree.store, "acme-hold", "runs", held?.run ?? "", "broker.jsonl"), "utf8"), /"argv":\["run","hold"/u);

  const started = Date.now();
  const slow = await boxedRun("acme-slow", "sleep", 2_000);
  assert.equal(slow?.timedOut, true, JSON.stringify(slow));
  assert.equal(slow?.end, "failed");
  assert.ok(Date.now() - started < 30_000, "the timeout ends the run, not the 60 s sleep");
  const beat = join(tree.store, "acme-slow", "runs", slow?.run ?? "", "scratch", "beat");
  assert.ok(existsSync(beat), "the child ran in the box");
  const last = readFileSync(beat, "utf8");
  await new Promise((wait) => setTimeout(wait, 600));
  assert.equal(readFileSync(beat, "utf8"), last, "the child that ignored SIGTERM is gone: the tree ended with the box");

  const boxes = join(tree.runtime, "darius-box");
  assert.deepEqual(existsSync(boxes) ? readdirSync(boxes) : [], [], "every box dir is removed, with its sockets");
});

test("real bwrap: a gate hold verdict inside the box is recorded through the broker, and the deny gives the hold reason (0.154.1)", { skip: SKIP, timeout: 120_000 }, async (t) => {
  const tree = makeTree();
  t.after(() => rmSync(tree.base, { recursive: true, force: true }));
  boxedRunEnv(tree);

  const held = await boxedRun("acme-gate", "gate-hold");
  assert.equal(held?.end, "held", JSON.stringify(held));
  const runDir = join(tree.store, "acme-gate", "runs", held?.run ?? "");
  const scratch = join(runDir, "scratch");
  assert.equal(readFileSync(join(scratch, "gate.exit"), "utf8").trim(), "2", readFileSync(join(scratch, "gate.err"), "utf8"));
  const reason: string = JSON.parse(readFileSync(join(scratch, "gate.out"), "utf8")).hookSpecificOutput.permissionDecisionReason;
  assert.match(reason, /hold pattern \/git push\/: git push origin main\. The run is now held for an operator/u);
  assert.doesNotMatch(reason, /EROFS|policy check failed/u);
  const heldLines = readLedger(openProject("acme-gate")).filter((line) => line.type === "run.held");
  assert.equal(heldLines.length, 1);
  assert.equal(heldLines[0]?.who, `claude:${held?.run ?? ""}`);
  assert.match(String(heldLines[0]?.questions), /hold pattern \/git push\/: git push origin main/u);
  assert.match(readFileSync(join(runDir, "broker.jsonl"), "utf8"), /"argv":\["run","hold","[^"]+","--question=the command matches the hold pattern.*"exit":0/u);
});

// --- the key folder (0.146.0, docs/keys.md) ------------------------------------------

/** A fake Anthropic key, built at run time. */
function fakeAnthropicKey(): string {
  return `sk-ant-test-${randomBytes(18).toString("hex")}`;
}

test("real bwrap: the box hides <config>/keys as a whole, made before the launch: a key set from outside during the run, or before it, is never visible inside", { skip: SKIP, timeout: 120_000 }, async (t) => {
  const tree = makeTree();
  t.after(() => rmSync(tree.base, { recursive: true, force: true }));
  boxedRunEnv(tree);
  const keys = join(tree.config, "keys");
  assert.equal(existsSync(keys), false, "no key folder before the first launch");
  for (const round of ["first", "second"]) {
    const work = join(tree.base, `work-keys-${round}`);
    mkdirSync(work, { recursive: true });
    const runDir = join(tree.store, "acme", "runs", `r-keys-${round}`);
    put(join(runDir, "policy.json"), '{"v":1}\n');
    const request: SandboxRequest = {
      run: { id: `r-keys-${round}`, dir: runDir, policy: join(runDir, "policy.json"), project: "acme", who: `claude:r-keys-${round}` },
      workDir: work,
      isReport: false,
      hasTty: false,
      ritual: {},
      harness: claudeHarness,
      envPass: [],
    };
    const script = [
      `ls -A ${keys} > before 2>&1`,
      "touch listed",
      "n=0; while [ ! -e go ] && [ $n -lt 400 ]; do sleep 0.05; n=$((n+1)); done",
      `ls -A ${keys} > after 2>&1`,
      `cat ${join(keys, "keys.json")} > read 2>/dev/null || echo unreadable > read`,
      "touch done",
    ].join("; ");
    const end = await withRunSandbox(request, async (sandbox) => {
      assert.equal(sandbox.state, "box");
      const [bin = "", ...args] = [...(sandbox.prefix ?? []), "/bin/sh", "-c", script];
      const child = spawn(bin, args, { cwd: work, env: { PATH: process.env.PATH ?? "" }, stdio: "ignore" });
      const exited = new Promise<number | null>((done) => child.on("exit", done));
      assert.ok(await waitFor(join(work, "listed")), "the boxed process listed the folder");
      // From outside, while the box runs: a key is written through a temp file and a rename, as darius key set does.
      await setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, label: round, secret: fakeAnthropicKey() });
      writeFileSync(join(work, "go"), "");
      return exited;
    });
    assert.ok("ran" in end, JSON.stringify(end));
    assert.ok(existsSync(join(work, "done")), `${round}: the boxed process finished`);
    assert.equal(readFileSync(join(work, "before"), "utf8"), "", `${round}: the folder is empty inside before the key is set`);
    assert.equal(readFileSync(join(work, "after"), "utf8"), "", `${round}: and after the key is set from outside`);
    assert.equal(readFileSync(join(work, "read"), "utf8").trim(), "unreadable", `${round}: keys.json cannot be read inside`);
    assert.ok(existsSync(join(keys, "keys.json")), `${round}: outside, the key file is there`);
    assert.equal(statSync(keys).mode & 0o777, 0o700, `${round}: darius made the folder 0700`);
  }
});

/** Every file under `dir`, for a scan of what is on disk. */
function filesBelow(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

test("real bwrap: a key run's key reaches the harness on box enter's stdin, never on disk or on bwrap's command line, and the other logins are dropped", { skip: SKIP, timeout: 120_000 }, async (t) => {
  const tree = makeTree();
  t.after(() => rmSync(tree.base, { recursive: true, force: true }));
  boxedRunEnv(tree);
  const key = fakeAnthropicKey();
  const work = join(tree.base, "work-login");
  mkdirSync(work, { recursive: true });
  const runDir = join(tree.store, "acme", "runs", "r-login");
  put(join(runDir, "policy.json"), '{"v":1}\n');
  process.env.CLAUDE_CODE_OAUTH_TOKEN = "oauth-token-placeholder";
  process.env.ANTHROPIC_API_KEY = "outer-key-placeholder";
  t.after(() => {
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    delete process.env.ANTHROPIC_API_KEY;
  });
  const request: SandboxRequest = {
    run: { id: "r-login", dir: runDir, policy: join(runDir, "policy.json"), project: "acme", who: "claude:r-login" },
    workDir: work,
    isReport: false,
    hasTty: false,
    ritual: {},
    harness: claudeHarness,
    envPass: [],
    login: { drop: ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"], secretOnStdin: true },
  };
  // The harness: it writes what it got, reads its stdin (empty), then waits until the test has looked at the disk.
  const script = [
    'printf "%s" "${ANTHROPIC_API_KEY:-unset}" > key',
    'printf "%s" "${CLAUDE_CODE_OAUTH_TOKEN:-unset}" > oauth',
    "cat > stdin-left",
    "ls -A /run/darius > box-dir",
    "touch started",
    "n=0; while [ ! -e go ] && [ $n -lt 400 ]; do sleep 0.05; n=$((n+1)); done",
  ].join("; ");
  const boxes = join(tree.runtime, "darius-box");
  const end = await withRunSandbox(request, async (sandbox) => {
    const prefix = [...(sandbox.prefix ?? [])];
    assert.ok(prefix.includes("--secret-stdin"), "the harness's box enter reads the key from stdin");
    assert.equal((sandbox.gatePrefix ?? []).includes("--secret-stdin"), false, "the gate preflight never waits for a key");
    assert.equal(prefix.some((word) => word.includes(key)), false, "the key is not on the command line");
    assert.equal(prefix.includes("oauth-token-placeholder"), false, "the plan login token is not passed in");
    const launched = launchHeadless({ bin: "/bin/sh", argv: ["-c", script], cwd: work, env: { PATH: process.env.PATH ?? "" }, timeoutMs: 60_000, sandbox: prefix, stdin: JSON.stringify({ ANTHROPIC_API_KEY: key }) });
    assert.ok(await waitFor(join(work, "started")), "the harness started");
    // While the harness runs: no file of the box dir, nor of the run dir, holds the key.
    for (const path of [...filesBelow(boxes), ...filesBelow(runDir)]) {
      let content = "";
      try {
        content = readFileSync(path, "utf8");
      } catch {
        continue;
      }
      assert.equal(content.includes(key), false, path);
    }
    assert.equal(filesBelow(boxes).some((path) => path.endsWith("harness-env.json")), false, "no secret file in the box dir");
    writeFileSync(join(work, "go"), "");
    return (await launched).exitCode;
  });
  assert.deepEqual(end, { ran: 0 });
  assert.equal(readFileSync(join(work, "key"), "utf8"), key, "the harness has the key");
  assert.equal(readFileSync(join(work, "oauth"), "utf8"), "unset", "and no plan login token");
  assert.equal(readFileSync(join(work, "stdin-left"), "utf8"), "", "the harness's stdin is empty: box enter read the key first");
  assert.equal(readFileSync(join(work, "box-dir"), "utf8").includes("harness-env.json"), false, "inside, /run/darius has no secret file");
  assert.deepEqual(existsSync(boxes) ? readdirSync(boxes) : [], [], "the box dir is gone after the run");
});
