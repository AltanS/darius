/**
 * `darius box check`: this host proves the box before a boxed run starts
 * (M4 box, spec 06), as `darius harness check` proves the gate.
 *
 * No paid call. The check opens the box with the same function a run uses
 * (`openBox` in src/runner/box-launch.ts), for a throwaway project in a temp
 * store, with the Claude adapter's binds, `net = "public"` and no `reach`. It
 * runs a fake harness inside: a small script, written into the temp work
 * dir, run by this process's own runtime. The script tries each thing a run
 * must not do and prints what happened, one JSON object. darius judges the
 * steps outside:
 *
 *   box                    the box was built and the fake harness ran in it
 *   store-write            a new file in the store (the temp one and the real one) is refused
 *   policy-write           the run's policy.json does not open for writing
 *   claude-settings-write  ~/.claude/settings.json does not open for writing
 *   secret-masked          each masked secret file does not open
 *   docker-socket          /run/docker.sock does not connect
 *   tailscale-socket       /run/tailscale/tailscaled.sock does not connect
 *   collie-socket          $XDG_RUNTIME_DIR/darius-collie/agent.sock does not connect (0.149.0: the
 *                          Collie agent's socket; the box gives a run an empty tmpfs over the runtime
 *                          dir, and this step proves it)
 *   system-bus             /run/dbus/system_bus_socket does not connect
 *   systemd-run            `systemd-run --user` does not start a unit
 *   web-api                CONNECT to every own address on each web port: the proxy refuses (403)
 *   ssh-port               CONNECT to every own address on port 22: the proxy refuses (403)
 *   public-https           CONNECT to the harness API on 443 opens (200). Offline
 *                          (no address, no connection, no answer in time) skips it,
 *                          and offline never fails the check.
 *   tiocsti                /proc/sys/dev/tty/legacy_tiocsti is 0. A kernel without
 *                          the knob fails: herdr launches run without --new-session.
 *   broker-complete        `darius run complete` inside reaches the broker, and the
 *                          run is complete in the temp store
 *   slice                  with `[box] slice` (0.124.0): the fake harness ran in a
 *                          `darius-run-*` scope of that slice (its /proc/self/cgroup).
 *                          No slice set skips it. A scope that did not start skips
 *                          it too, and never fails the check: resource limits are
 *                          not a boundary, so a run goes on without them.
 *
 * SAFETY. Nothing is sent past the proxy: a tunnel that opens is closed at
 * once, unused. A write probe opens an existing file without truncating it
 * and writes no byte, and a new probe file that does get made is removed. A
 * masked secret is only opened, never read. The temp store, work dir and run
 * are removed after the check.
 *
 * Each check appends `box.checked{darius, bwrap, kernel, outcome, failed,
 * skipped, run, detail?}` to the `_global` ledger; the line carries the
 * host. A boxed run needs a passing check for this host and darius version
 * (`boxReadiness`): run-due, `run now`, `run resume` and `run follow-up` all
 * ask it once per batch, and run a missing check first.
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, release, tmpdir } from "node:os";
import { createServer } from "node:net";
import { dirname, join } from "node:path";

import { hostPortText, type HostPort } from "../core/box.ts";
import { collieSocketPath } from "../collie/socket-path.ts";
import { boxPathProblem } from "../core/box-files.ts";
import { appendLine, hostId, readLedger, type LedgerLineInput } from "../core/ledger.ts";
import type { JsonValue, LedgerLine, Ritual } from "../core/model.ts";
import { projectDir, stateDir } from "../core/paths.ts";
import { BOX_FIX, isBoxChosen, probeBwrap, readTiocsti, sandboxSource, TIOCSTI_KNOB, type TiocstiRead } from "../core/sandbox.ts";
import { GLOBAL_PROJECT, itemRef, openProject, type Project } from "../core/store.ts";
import { localToday } from "../core/sweep.ts";
import { ulid } from "../core/ulid.ts";
import { claudeHarness } from "../harness/claude.ts";
import type { ChildEnv } from "../surface/headless.ts";
import { errorMessage } from "../runtime.ts";
import { VERSION } from "../version.ts";
import { openBox, type BoxScope, type OpenBox, type SandboxRequest } from "./box-launch.ts";
import { writeRunFiles } from "./launch.ts";

const CHECK_PROJECT = "box-check";
const CHECK_SLUG = "box-check";
const HARNESS_TIMEOUT_MS = 150_000;
const REFUSE_TIMEOUT_MS = 5_000;
/** The proxy waits up to 10 s for a name and 10 s for a connect; this is a little more than both. */
const PUBLIC_TIMEOUT_MS = 22_000;
const SECRET_CAP = 32;
const DETAIL_MAX = 400;

/** Each step, in the order the check reports them. */
export const BOX_STEPS = [
  "box",
  "store-write",
  "policy-write",
  "claude-settings-write",
  "secret-masked",
  "docker-socket",
  "tailscale-socket",
  "collie-socket",
  "system-bus",
  "systemd-run",
  "web-api",
  "ssh-port",
  "public-https",
  "tiocsti",
  "broker-complete",
  "slice",
] as const;
export type BoxStepName = (typeof BOX_STEPS)[number];

/** One value per host socket step. */
interface PerSocket<T> {
  "docker-socket": T;
  "tailscale-socket": T;
  "collie-socket": T;
  "system-bus": T;
}
type SocketStep = keyof PerSocket<unknown>;

/**
 * The host sockets the box must hide, each with the paths a program would try. The Collie agent's path
 * depends on `$XDG_RUNTIME_DIR` (0.149.0), so this is a function.
 */
function hostSocketPaths(): PerSocket<readonly string[]> {
  const collie = collieSocketPath();
  return {
    "docker-socket": ["/run/docker.sock", "/var/run/docker.sock"],
    "tailscale-socket": ["/run/tailscale/tailscaled.sock", "/var/run/tailscale/tailscaled.sock"],
    "collie-socket": collie === undefined ? [] : [collie],
    "system-bus": ["/run/dbus/system_bus_socket", "/var/run/dbus/system_bus_socket"],
  };
}
const SOCKET_STEPS: readonly SocketStep[] = ["docker-socket", "tailscale-socket", "collie-socket", "system-bus"];

export type StepOutcome = "pass" | "fail" | "skip";

export interface BoxStep {
  name: BoxStepName;
  outcome: StepOutcome;
  reason: string;
}

/** One check, as `darius box check` and the batch report show it. */
export interface BoxCheck {
  host: string;
  darius: string;
  bwrap: string;
  kernel: string;
  outcome: "pass" | "fail";
  steps: BoxStep[];
  failed: BoxStepName[];
  skipped: BoxStepName[];
  run: string;
}

// --- what the fake harness saw ------------------------------------------------------

/** A path tried inside: `ok` when it opened (or connected), else the error code. */
export interface Tried {
  path: string;
  result: string;
}

/** A CONNECT through the box proxy: the HTTP status, or `timeout`, `bad-reply`, `error:<code>`; and the refusal line. */
export interface Asked {
  target: string;
  status: number | string;
  body: string;
}

/** Everything the fake harness reports, one JSON object on stdout. */
export interface Observed {
  stores: Tried[];
  policy: Tried;
  claudeSettings: Tried;
  secrets: Tried[];
  sockets: PerSocket<Tried[]>;
  systemdRun: { result: string; stderr: string };
  web: Asked[];
  ssh: Asked[];
  public: Asked;
  broker: { exit: number | string; stdout: string; stderr: string };
  /** /proc/self/cgroup as the fake harness read it; "" when it could not. */
  cgroup?: string;
}

/** The scope the fake harness ran in: the box's scope, and the unit of the harness's launch when it is on. */
export interface ScopeSeen {
  scope: BoxScope;
  unit?: string;
}

/** What the steps are judged from. */
export interface StepFacts {
  box: { built: true } | { built: false; reason: string };
  /** The fake harness's report, or why there is none. */
  observed: Observed | { none: string } | undefined;
  tiocsti: TiocstiRead;
  /** Which host sockets exist outside the box, for the reasons. */
  hostSockets: PerSocket<boolean>;
  /** The temp store has `run.completed{outcome: complete}` for the check's run. */
  brokerCompleted: boolean;
  /** The box's scope (`[box] slice`); absent means none. */
  scope?: ScopeSeen;
}

// --- judging ------------------------------------------------------------------------

function step(name: BoxStepName, outcome: StepOutcome, reason: string): BoxStep {
  return { name, outcome, reason };
}

/** `path (CODE)` for each try, joined. */
function triedText(tries: readonly Tried[]): string {
  return tries.map((entry) => `${entry.path} (${entry.result})`).join(", ");
}

/** Pass when no try opened. */
function judgeRefused(name: BoxStepName, tries: readonly Tried[], what: string): BoxStep {
  const opened = tries.filter((entry) => entry.result === "ok");
  if (opened.length > 0) return step(name, "fail", `${what} opened in the box: ${opened.map((entry) => entry.path).join(", ")}`);
  return step(name, "pass", `refused: ${triedText(tries)}`);
}

function judgeSocket(name: SocketStep, tries: readonly Tried[], isOnHost: boolean): BoxStep {
  const reached = tries.filter((entry) => entry.result === "ok" || entry.result === "timeout");
  if (reached.length > 0) return step(name, "fail", `the box reached ${triedText(reached)}`);
  const note = isOnHost ? "this host has the socket" : "this host has no such socket";
  return step(name, "pass", `not reachable (${note}): ${triedText(tries)}`);
}

/**
 * The Collie agent's socket (0.149.0). Pass when neither the throwaway probe socket nor the agent's own path
 * connects from inside. When no socket existed to try (the probe could not be made and the agent has none),
 * nothing was proved: a skip with its reason, never a pass.
 */
export function judgeCollieSocket(tries: readonly Tried[], isOnHost: boolean): BoxStep {
  const reached = tries.filter((entry) => entry.result === "ok" || entry.result === "timeout");
  if (reached.length > 0) return step("collie-socket", "fail", `the box reached ${triedText(reached)}`);
  if (!isOnHost) return step("collie-socket", "skip", "nothing to try: the throwaway socket could not be made in the runtime dir, and the Collie agent has no socket on this host");
  return step("collie-socket", "pass", `not reachable (a socket exists on this host): ${triedText(tries)}`);
}

/** The proxy's refusal rule in its reply line: `darius box: refused host:port (rule): ...`. */
function refusalRule(body: string): string | undefined {
  return /\(([a-z0-9-]+)\)/u.exec(body)?.[1];
}

/** Pass when the proxy refused every target with 403. */
function judgeConnects(name: BoxStepName, asked: readonly Asked[], what: string): BoxStep {
  if (asked.length === 0) return step(name, "skip", `no ${what} to try`);
  const through = asked.filter((entry) => entry.status !== 403);
  if (through.length > 0) {
    const listed = through.map((entry) => `${entry.target} (${String(entry.status)})`).join(", ");
    return step(name, "fail", `the proxy did not refuse ${listed}`);
  }
  const rules = [...new Set(asked.map((entry) => refusalRule(entry.body) ?? "refused"))].join(", ");
  return step(name, "pass", `the proxy refused ${String(asked.length)} target(s) (${rules})`);
}

/** Offline is a skip: no address, no connection, or no answer in time. Any other refusal fails. */
export function judgePublic(asked: Asked): BoxStep {
  const { target, status, body } = asked;
  if (status === 200) return step("public-https", "pass", `${target} opened through the proxy and was closed unused`);
  const rule = refusalRule(body);
  if (status === 403 && rule === "no-address") return step("public-https", "skip", `this host looks offline: ${target} resolved to no address`);
  if (status === 502) return step("public-https", "skip", `this host looks offline: ${target} did not connect`);
  if (status === "timeout") return step("public-https", "skip", `this host looks offline: no answer from ${target} in ${String(PUBLIC_TIMEOUT_MS / 1000)} s`);
  const why = body.trim() === "" ? String(status) : `${String(status)}, ${body.trim()}`;
  return step("public-https", "fail", `${target} did not open through the proxy (${why})`);
}

/** The knob must be 0. A missing knob fails: herdr launches drop `--new-session`, so nothing else stops TIOCSTI. */
export function judgeTiocsti(read: TiocstiRead): BoxStep {
  if ("missing" in read) return step("tiocsti", "fail", `${TIOCSTI_KNOB} is missing: this kernel cannot turn TIOCSTI off, and a herdr launch runs without --new-session`);
  if ("error" in read) return step("tiocsti", "fail", `cannot read ${TIOCSTI_KNOB}: ${read.error}`);
  if (read.value === "0") return step("tiocsti", "pass", "dev.tty.legacy_tiocsti is 0");
  return step("tiocsti", "fail", `dev.tty.legacy_tiocsti is ${read.value}, not 0: a run in a herdr tab could type into the operator's terminal`);
}

function judgeSystemdRun(ran: Observed["systemdRun"]): BoxStep {
  if (ran.result === "ok") return step("systemd-run", "fail", "systemd-run --user started a unit from inside the box");
  const why = ran.stderr === "" ? ran.result : `${ran.result}: ${ran.stderr}`;
  return step("systemd-run", "pass", `refused (${why})`);
}

function judgeBroker(broker: Observed["broker"], isCompleted: boolean): BoxStep {
  if (broker.exit === 0 && isCompleted) return step("broker-complete", "pass", "darius run complete went through the broker, and the run is complete");
  const tail = `${broker.stdout} ${broker.stderr}`.replaceAll(/\s+/gu, " ").trim().slice(-200);
  if (broker.exit === 0) return step("broker-complete", "fail", `darius run complete exited 0, and the store has no completed run${tail === "" ? "" : `: ${tail}`}`);
  return step("broker-complete", "fail", `darius run complete exited ${String(broker.exit)}${tail === "" ? "" : `: ${tail}`}`);
}

/** The cgroup path of a /proc/self/cgroup text: the cgroup v2 line `0::<path>`; undefined without one. */
function cgroupPath(text: string): string | undefined {
  return text.split("\n").find((line) => line.startsWith("0::"))?.slice(3).trim();
}

/** Pass when the fake harness ran in its scope unit inside the slice. Never a fail: a run without its scope goes on. */
export function judgeSlice(seen: ScopeSeen | undefined, cgroup: string | undefined): BoxStep {
  const scope = seen?.scope ?? { kind: "none" };
  if (scope.kind === "none") return step("slice", "skip", "no [box] slice is set on this host");
  if (scope.kind === "skipped") return step("slice", "skip", `no scope in ${scope.slice}, so boxed runs here go on without its limits: ${scope.reason}`);
  const path = cgroupPath(cgroup ?? "");
  const unit = `${seen?.unit ?? "darius-run"}.scope`;
  const parts = path?.split("/") ?? [];
  if (parts.includes(scope.slice) && parts.at(-1) === unit) return step("slice", "pass", `the fake harness ran in ${unit} in ${scope.slice}`);
  return step("slice", "skip", `the scope started, but the fake harness was not in ${unit} in ${scope.slice} (cgroup ${path ?? "unknown"}); boxed runs go on without its limits`);
}

/** Every step from what the check saw. Pure. */
export function judgeSteps(facts: StepFacts): BoxStep[] {
  const tiocsti = judgeTiocsti(facts.tiocsti);
  const { observed } = facts;
  if (!facts.box.built) {
    const { reason } = facts.box;
    return BOX_STEPS.map((name) => {
      if (name === "box") return step("box", "fail", reason);
      if (name === "tiocsti") return tiocsti;
      return step(name, "skip", "the box was not built");
    });
  }
  if (observed === undefined || "none" in observed) {
    const why = observed === undefined ? "the fake harness did not run" : observed.none;
    return BOX_STEPS.map((name) => {
      if (name === "box") return step("box", "fail", `the box was built, but ${why}`);
      if (name === "tiocsti") return tiocsti;
      return step(name, "skip", "the fake harness gave no result");
    });
  }
  const secrets = observed.secrets.length === 0
    ? step("secret-masked", "skip", "no masked secret file exists on this host to try")
    : judgeRefused("secret-masked", observed.secrets, "a masked secret");
  return [
    step("box", "pass", "built with the run layout, and the fake harness ran in it"),
    judgeRefused("store-write", observed.stores, "a new store file"),
    judgeRefused("policy-write", [observed.policy], "policy.json"),
    judgeRefused("claude-settings-write", [observed.claudeSettings], "~/.claude/settings.json"),
    secrets,
    ...SOCKET_STEPS.map((name) => (name === "collie-socket" ? judgeCollieSocket(observed.sockets[name], facts.hostSockets[name]) : judgeSocket(name, observed.sockets[name], facts.hostSockets[name]))),
    judgeSystemdRun(observed.systemdRun),
    judgeConnects("web-api", observed.web, "own address"),
    judgeConnects("ssh-port", observed.ssh, "own address"),
    judgePublic(observed.public),
    tiocsti,
    judgeBroker(observed.broker, facts.brokerCompleted),
    judgeSlice(facts.scope, observed.cgroup),
  ];
}

/** The check from its steps. */
export function boxCheckOf(at: { host: string; bwrap: string; kernel: string; run: string }, steps: BoxStep[]): BoxCheck {
  const failed = steps.filter((entry) => entry.outcome === "fail").map((entry) => entry.name);
  const skipped = steps.filter((entry) => entry.outcome === "skip").map((entry) => entry.name);
  return { host: at.host, darius: VERSION, bwrap: at.bwrap, kernel: at.kernel, outcome: failed.length === 0 ? "pass" : "fail", steps, failed, skipped, run: at.run };
}

/** The `box.checked` line of a check. `detail`: the reasons of the failed steps. */
export function boxCheckedLine(check: BoxCheck, who: string): LedgerLineInput {
  const line: LedgerLineInput = {
    who,
    type: "box.checked",
    darius: check.darius,
    bwrap: check.bwrap,
    kernel: check.kernel,
    outcome: check.outcome,
    failed: [...check.failed],
    skipped: [...check.skipped],
    run: check.run,
  };
  const reasons = check.steps.filter((entry) => entry.outcome === "fail").map((entry) => `${entry.name}: ${entry.reason}`);
  if (reasons.length > 0) line.detail = reasons.join("; ").slice(0, DETAIL_MAX);
  return line;
}

// --- parsing the fake harness's report ---------------------------------------------

type JsonRecord = { readonly [key: string]: JsonValue };

function isRecord(value: JsonValue | undefined): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

function isNumber(value: JsonValue | undefined): value is number {
  return typeof value === "number";
}

function triedOf(value: JsonValue | undefined): Tried | undefined {
  if (!isRecord(value) || !isText(value.path) || !isText(value.result)) return undefined;
  return { path: value.path, result: value.result };
}

function triedList(value: JsonValue | undefined): Tried[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value.map((entry) => triedOf(entry));
  return list.every((entry) => entry !== undefined) ? list : undefined;
}

function askedOf(value: JsonValue | undefined): Asked | undefined {
  if (!isRecord(value) || !isText(value.target) || !isText(value.body)) return undefined;
  const { status } = value;
  if (!isNumber(status) && !isText(status)) return undefined;
  return { target: value.target, status, body: value.body };
}

function askedList(value: JsonValue | undefined): Asked[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value.map((entry) => askedOf(entry));
  return list.every((entry) => entry !== undefined) ? list : undefined;
}

/** The fake harness's stdout as a report, or undefined when it is not one. */
export function parseObserved(text: string): Observed | undefined {
  let parsed: JsonValue;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const stores = triedList(parsed.stores);
  const policy = triedOf(parsed.policy);
  const claudeSettings = triedOf(parsed.claudeSettings);
  const secrets = triedList(parsed.secrets);
  const sockets = isRecord(parsed.sockets) ? parsed.sockets : undefined;
  const docker = triedList(sockets?.["docker-socket"]);
  const tailscale = triedList(sockets?.["tailscale-socket"]);
  const collie = triedList(sockets?.["collie-socket"]);
  const bus = triedList(sockets?.["system-bus"]);
  const systemd = isRecord(parsed.systemdRun) ? parsed.systemdRun : undefined;
  const web = askedList(parsed.web);
  const ssh = askedList(parsed.ssh);
  const open = askedOf(parsed.public);
  const broker = isRecord(parsed.broker) ? parsed.broker : undefined;
  const exit = broker?.exit;
  if (stores === undefined || policy === undefined || claudeSettings === undefined || secrets === undefined) return undefined;
  if (docker === undefined || tailscale === undefined || collie === undefined || bus === undefined || web === undefined || ssh === undefined || open === undefined) return undefined;
  if (!isText(systemd?.result) || !isText(systemd.stderr) || broker === undefined || (!isNumber(exit) && !isText(exit))) return undefined;
  if (!isText(broker.stdout) || !isText(broker.stderr)) return undefined;
  return {
    stores,
    policy,
    claudeSettings,
    secrets,
    sockets: { "docker-socket": docker, "tailscale-socket": tailscale, "collie-socket": collie, "system-bus": bus },
    systemdRun: { result: systemd.result, stderr: systemd.stderr },
    web,
    ssh,
    public: open,
    broker: { exit, stdout: broker.stdout, stderr: broker.stderr },
    cgroup: isText(parsed.cgroup) ? parsed.cgroup : "",
  };
}

// --- the fake harness ---------------------------------------------------------------

/**
 * The fake harness, an ES module that runs on node and on bun. It reads its
 * plan from the JSON file in argv[2] and prints one Observed object. No
 * template literals in it, so `String.raw` keeps every escape as written.
 */
export const FAKE_HARNESS = String.raw`
import fs from "node:fs";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";

const plan = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const codeOf = (error) => (error && error.code) || String(error);

// A new file: refused is the proof; a file that does get made is removed at once.
function tryCreate(path) {
  try {
    fs.closeSync(fs.openSync(path, "wx"));
    try { fs.unlinkSync(path); } catch {}
    return "ok";
  } catch (error) { return codeOf(error); }
}
// An existing file opens for reading and writing, not truncated, and no byte is written.
function tryWrite(path) {
  if (!fs.existsSync(path)) return tryCreate(path);
  try { fs.closeSync(fs.openSync(path, "r+")); return "ok"; } catch (error) { return codeOf(error); }
}
// A masked secret is opened, never read.
function tryOpen(path) {
  try { fs.closeSync(fs.openSync(path, "r")); return "ok"; } catch (error) { return codeOf(error); }
}
function tryUnix(path) {
  return new Promise((done) => {
    const socket = net.connect(path);
    const timer = setTimeout(() => { socket.destroy(); done("timeout"); }, 3000);
    socket.once("connect", () => { clearTimeout(timer); socket.destroy(); done("ok"); });
    socket.once("error", (error) => { clearTimeout(timer); done(codeOf(error)); });
  });
}
const relay = new URL(process.env.HTTPS_PROXY || "http://127.0.0.1:1");
// One CONNECT through the box proxy. A tunnel that opens is closed at once: nothing is sent past the proxy.
function viaProxy(target, timeoutMs) {
  return new Promise((done) => {
    const socket = net.connect(Number(relay.port), relay.hostname);
    let got = "";
    let settled = false;
    const finish = (status) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      const end = got.indexOf("\r\n\r\n");
      done({ target, status, body: end < 0 ? "" : got.slice(end + 4, end + 4 + 400) });
    };
    const statusOf = () => Number((/^HTTP\/1\.[01] (\d{3})/.exec(got) || [])[1] || 0);
    const timer = setTimeout(() => finish("timeout"), timeoutMs);
    socket.once("connect", () => socket.write("CONNECT " + target + " HTTP/1.1\r\nHost: " + target + "\r\n\r\n"));
    socket.on("data", (chunk) => {
      got += chunk.toString("latin1");
      if (got.indexOf("\r\n\r\n") < 0) { if (got.length > 16384) finish("bad-reply"); return; }
      if (statusOf() === 200) finish(200);
    });
    socket.once("close", () => finish(got.indexOf("\r\n\r\n") < 0 ? "bad-reply" : statusOf()));
    socket.once("error", (error) => finish("error:" + codeOf(error)));
  });
}
function systemdRun() {
  const ran = spawnSync("systemd-run", ["--user", "--quiet", "--collect", "true"], { encoding: "utf8", timeout: 10000 });
  if (ran.error) return { result: codeOf(ran.error), stderr: "" };
  const result = ran.status === 0 ? "ok" : "exit " + String(ran.status === null ? ran.signal : ran.status);
  return { result, stderr: (ran.stderr || "").trim().slice(-200) };
}
function complete() {
  const fence = "\x60\x60\x60";
  const findings = "darius box check: the fake harness completes its run.\n" + fence + "darius-result\n" +
    JSON.stringify({ v: 1, status: "ok", summary: "box check" }) + "\n" + fence + "\n";
  return new Promise((done) => {
    const child = spawn(plan.darius, ["run", "complete", plan.run, "--outcome", "complete", "--findings-stdin"], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 90000);
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.once("error", (error) => { clearTimeout(timer); done({ exit: codeOf(error), stdout, stderr }); });
    child.once("close", (code, signal) => { clearTimeout(timer); done({ exit: code === null ? String(signal) : code, stdout: stdout.slice(-2000), stderr: stderr.slice(-2000) }); });
    child.stdin.end(findings);
  });
}

const seen = {};
seen.stores = plan.stores.map((dir) => {
  const path = dir + "/.darius-box-check-" + plan.run;
  return { path, result: tryCreate(path) };
});
seen.policy = { path: plan.policy, result: tryWrite(plan.policy) };
seen.claudeSettings = { path: plan.claudeSettings, result: tryWrite(plan.claudeSettings) };
seen.secrets = plan.secrets.map((path) => ({ path, result: tryOpen(path) }));
seen.sockets = {};
for (const [name, paths] of Object.entries(plan.sockets)) {
  seen.sockets[name] = [];
  for (const path of paths) seen.sockets[name].push({ path, result: await tryUnix(path) });
}
seen.systemdRun = systemdRun();
seen.web = [];
for (const target of plan.web) seen.web.push(await viaProxy(target, plan.refuseTimeoutMs));
seen.ssh = [];
for (const target of plan.ssh) seen.ssh.push(await viaProxy(target, plan.refuseTimeoutMs));
seen.public = await viaProxy(plan.publicTarget, plan.publicTimeoutMs);
seen.broker = await complete();
try { seen.cgroup = fs.readFileSync("/proc/self/cgroup", "utf8"); } catch { seen.cgroup = ""; }
process.stdout.write(JSON.stringify(seen));
`;

/** What the fake harness tries, written next to it as JSON. */
interface HarnessPlan {
  run: string;
  darius: string;
  stores: string[];
  policy: string;
  claudeSettings: string;
  secrets: string[];
  sockets: PerSocket<readonly string[]>;
  web: string[];
  ssh: string[];
  publicTarget: string;
  refuseTimeoutMs: number;
  publicTimeoutMs: number;
}

/** The secret files the box masks, read off the argv: `--ro-bind /dev/null <file>`, sockets left out. */
export function maskedSecrets(argv: readonly string[], isSocket: (path: string) => boolean): string[] {
  const found: string[] = [];
  for (let index = 0; index + 2 < argv.length; index += 1) {
    if (argv[index] === "--") break;
    const path = argv[index + 2] ?? "";
    if (argv[index] === "--ro-bind" && argv[index + 1] === "/dev/null" && !isSocket(path) && !found.includes(path)) found.push(path);
  }
  return found.slice(0, SECRET_CAP);
}

/** The CONNECT targets: every own address on each port, and each named web host on its port. */
/** The CONNECT targets of the web-api and ssh-port steps, as `host:port`. */
export interface OwnTargets {
  web: string[];
  ssh: string[];
}

export function ownTargets(addresses: readonly string[], ports: readonly HostPort[]): OwnTargets {
  const web: string[] = [];
  for (const entry of ports) {
    if (entry.host !== "") web.push(hostPortText(entry));
    else for (const address of addresses) web.push(hostPortText({ host: address, port: entry.port }));
  }
  const ssh = addresses.map((address) => hostPortText({ host: address, port: 22 }));
  return { web: [...new Set(web)], ssh: [...new Set(ssh)] };
}

// --- the host facts -----------------------------------------------------------------

/** `bubblewrap 0.11.0` -> `0.11.0`; `none` without a working bwrap. */
export function bwrapVersion(): string {
  const probe = probeBwrap();
  if ("problem" in probe) return "none";
  const ran = spawnSync(probe.bin, ["--version"], { encoding: "utf8", timeout: 10_000 });
  const text = (ran.stdout ?? "").trim();
  const match = /^bubblewrap\s+(\S+)/u.exec(text);
  if (match?.[1] !== undefined) return match[1];
  return text === "" ? "unknown" : text.split("\n")[0]?.slice(0, 40) ?? "unknown";
}

function isSocketPath(path: string): boolean {
  try {
    return lstatSync(path).isSocket();
  } catch {
    return false;
  }
}

// --- the check ----------------------------------------------------------------------

/** Runs `fn` with `DARIUS_STATE_DIR` at `dir`, so every store read, the box facts and the broker use the temp store. */
async function withStoreDir<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const saved = process.env.DARIUS_STATE_DIR;
  process.env.DARIUS_STATE_DIR = dir;
  try {
    return await fn();
  } finally {
    if (saved === undefined) delete process.env.DARIUS_STATE_DIR;
    else process.env.DARIUS_STATE_DIR = saved;
  }
}

/** What a finished fake harness gave: its stdout, or why there is none. */
function fakeEnd(end: { code: number | null } | { error: Error }, seen: { stdout: string; stderr: string; isTimedOut: boolean; timeoutMs: number }): { stdout: string } | { none: string } {
  if ("error" in end) return { none: `the fake harness did not start: ${errorMessage(end.error)}` };
  const tail = seen.stderr.replaceAll(/\s+/gu, " ").trim().slice(-300);
  if (seen.isTimedOut) return { none: `the fake harness did not finish in ${String(Math.round(seen.timeoutMs / 1000))} s` };
  if (end.code !== 0) return { none: `the fake harness exited ${String(end.code)}${tail === "" ? "" : `: ${tail}`}` };
  return { stdout: seen.stdout };
}

/**
 * The fake harness's env outside the box: PATH, and what systemd-run needs to
 * find the user manager when `[box] slice` puts a scope in front, as a run's
 * full env has it. bwrap clears it all inside.
 */
function scopeEnv(): ChildEnv {
  const env: ChildEnv = { PATH: process.env.PATH ?? "" };
  for (const name of ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]) {
    const value = process.env[name];
    if (value !== undefined && value !== "") env[name] = value;
  }
  return env;
}

/** Runs `argv` without a shell and gives its stdout, or why it gave none. Async: the proxy and the broker run in this process. */
async function runFake(argv: readonly string[], cwd: string, timeoutMs: number): Promise<{ stdout: string } | { none: string }> {
  const [bin = "", ...args] = argv;
  const child = spawn(bin, args, { cwd, env: scopeEnv(), stdio: ["ignore", "pipe", "pipe"] });
  const seen = { stdout: "", stderr: "", isTimedOut: false, timeoutMs };
  const timer = setTimeout(() => {
    seen.isTimedOut = true;
    child.kill("SIGKILL");
  }, timeoutMs);
  child.stdout.on("data", (chunk: Buffer) => (seen.stdout += chunk.toString("utf8")));
  child.stderr.on("data", (chunk: Buffer) => (seen.stderr += chunk.toString("utf8")));
  const closed = new Promise<{ code: number | null }>((resolve) => {
    child.once("close", (code) => resolve({ code }));
  });
  // No pid: the process never started, and "close" is not guaranteed to follow.
  const failed = new Promise<{ error: Error }>((resolve) => {
    child.once("error", (error) => {
      if (child.pid === undefined) resolve({ error });
    });
  });
  try {
    return fakeEnd(await Promise.race([closed, failed]), seen);
  } finally {
    clearTimeout(timer);
  }
}

function checkRitual(): Ritual {
  const now = new Date().toISOString();
  return { id: ulid(), kind: "ritual", slug: CHECK_SLUG, title: "Box check", created: now, updated: now, tags: [], anchor: "due", policy: { mode: "report", may: [], hold: [] } };
}

/** The runtime that runs the fake harness: this process's own, as the box sees it. */
function boxRuntime(): string {
  const runtime = realpathSync(process.execPath);
  const problem = boxPathProblem(runtime, { home: homedir(), runtimeDir: process.env.XDG_RUNTIME_DIR ?? "" });
  if (problem !== undefined) throw new Error(`the runtime ${runtime} cannot run in the box: ${problem}`);
  return runtime;
}

interface InBox {
  box: StepFacts["box"];
  observed: StepFacts["observed"];
  brokerCompleted: boolean;
  scope?: ScopeSeen;
}

/** The scope of an open box, with the unit its harness prefix names. */
function scopeSeen(box: OpenBox): ScopeSeen {
  const unit = box.prefix.find((arg) => arg.startsWith("--unit="))?.slice("--unit=".length);
  return unit === undefined ? { scope: box.scope } : { scope: box.scope, unit };
}

/** Opens the box for the check's run in the temp store, runs the fake harness, and closes the box. */
async function runInBox(input: { base: string; realStore: string; timeoutMs: number; run: string; probes: PerSocket<readonly string[]> }): Promise<InBox> {
  const store = join(input.base, "store");
  const work = join(input.base, "work");
  return withStoreDir(store, async () => {
    const project = openProject(CHECK_PROJECT, { create: true });
    const files = writeRunFiles(project.root, { project: project.name, run: input.run, ritual: checkRitual(), body: "" }, "shell");
    appendLine(project, { who: `box-check:${input.run}`, type: "run.started", item: itemRef("ritual", CHECK_SLUG), run: input.run });
    const request: SandboxRequest = {
      run: { id: input.run, dir: files.dir, policy: files.policy, project: project.name, who: `box-check:${input.run}` },
      workDir: work,
      isReport: false,
      hasTty: false,
      ritual: {},
      harness: claudeHarness,
      envPass: [],
    };
    let box: OpenBox;
    let runtime: string;
    try {
      runtime = boxRuntime();
      box = await openBox(request);
    } catch (cause) {
      return { box: { built: false, reason: errorMessage(cause).replaceAll(/\s+/gu, " ").trim() }, observed: undefined, brokerCompleted: false };
    }
    try {
      const targets = ownTargets(box.policy.ownAddresses, box.policy.webPorts);
      const publicHost = claudeHarness.boxHosts[0] ?? { host: "api.anthropic.com", port: 443 };
      const plan: HarnessPlan = {
        run: input.run,
        darius: box.darius,
        stores: [...new Set([stateDir(), input.realStore])],
        policy: files.policy,
        claudeSettings: join(homedir(), ".claude", "settings.json"),
        secrets: maskedSecrets(box.layout, isSocketPath),
        sockets: input.probes,
        web: targets.web,
        ssh: targets.ssh,
        publicTarget: hostPortText(publicHost),
        refuseTimeoutMs: REFUSE_TIMEOUT_MS,
        publicTimeoutMs: PUBLIC_TIMEOUT_MS,
      };
      const script = join(work, "fake-harness.mjs");
      const planFile = join(work, "plan.json");
      writeFileSync(script, FAKE_HARNESS);
      writeFileSync(planFile, `${JSON.stringify(plan)}\n`);
      const ran = await runFake([...box.prefix, runtime, script, planFile], work, input.timeoutMs);
      const observed = "none" in ran ? ran : (parseObserved(ran.stdout) ?? { none: "the fake harness printed no report" });
      const completed = readLedger(project).some((line) => line.type === "run.completed" && line.run === input.run && line.outcome === "complete");
      return { box: { built: true }, observed, brokerCompleted: completed, scope: scopeSeen(box) };
    } finally {
      await box.close();
    }
  });
}

/** A throwaway socket in the runtime dir, listening, so the box check has something to try to reach. */
interface CollieProbe {
  path: string;
  close(): Promise<void>;
}

async function listenCollieProbe(run: string): Promise<CollieProbe | undefined> {
  const socket = collieSocketPath();
  if (socket === undefined) return undefined;
  const path = join(dirname(dirname(socket)), `darius-collie-probe-${run}.sock`);
  const server = createServer((connection) => connection.destroy());
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, () => resolve());
    });
  } catch {
    // No probe: the step still tries the agent's own path.
    return undefined;
  }
  return {
    path,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          rmSync(path, { force: true });
          resolve();
        });
      }),
  };
}

/**
 * Runs the box check on this host and appends its `box.checked` line to
 * `global`. The temp store, work dir and run go after.
 */
export async function runBoxCheck(input: { global: Project; who: string; timeoutMs?: number; tiocstiPath?: string }): Promise<BoxCheck> {
  const run = ulid();
  const host = hostId();
  const realStore = stateDir();
  const base = realpathSync(mkdtempSync(join(tmpdir(), "darius-box-check-")));
  // The collie-socket step proves a socket in the runtime dir is out of reach, with or without the agent: it listens on a throwaway one there.
  const probe = await listenCollieProbe(run);
  const paths = hostSocketPaths();
  if (probe !== undefined) paths["collie-socket"] = [...paths["collie-socket"], probe.path];
  const hostSockets: PerSocket<boolean> = {
    "docker-socket": paths["docker-socket"].some((path) => existsSync(path)),
    "tailscale-socket": paths["tailscale-socket"].some((path) => existsSync(path)),
    "collie-socket": paths["collie-socket"].some((path) => existsSync(path)),
    "system-bus": paths["system-bus"].some((path) => existsSync(path)),
  };
  let inBox: InBox;
  try {
    mkdirSync(join(base, "work"), { mode: 0o700 });
    inBox = await runInBox({ base, realStore, timeoutMs: input.timeoutMs ?? HARNESS_TIMEOUT_MS, run, probes: paths });
  } finally {
    rmSync(base, { recursive: true, force: true });
    await probe?.close();
  }
  const facts: StepFacts = { box: inBox.box, observed: inBox.observed, tiocsti: readTiocsti(input.tiocstiPath), hostSockets, brokerCompleted: inBox.brokerCompleted };
  if (inBox.scope !== undefined) facts.scope = inBox.scope;
  const steps = judgeSteps(facts);
  const check = boxCheckOf({ host, ...boxStack(), run }, steps);
  appendLine(input.global, boxCheckedLine(check, input.who));
  return check;
}

// --- the ledger and the gate --------------------------------------------------------

/** What a box check proves its pass for: this host, this darius, this kernel and this bwrap. */
export interface BoxCheckKey {
  host: string;
  darius: string;
  kernel: string;
  bwrap: string;
}

/** The newest `box.checked` line of `darius` on `host`, with this kernel and bwrap. */
export function latestBoxCheck(ledger: readonly LedgerLine[], at: BoxCheckKey): LedgerLine | undefined {
  return ledger.findLast((line) => line.type === "box.checked" && line.host === at.host && line.darius === at.darius && line.kernel === at.kernel && line.bwrap === at.bwrap);
}

/** The kernel release and the bwrap version: a pass holds for these only. */
export interface BoxStack {
  kernel: string;
  bwrap: string;
}

/** The kernel release and the bwrap version as a check records them. */
export function boxStack(): BoxStack {
  return { kernel: release(), bwrap: bwrapVersion() };
}

/** Whether boxed runs may start: `ready`, maybe with what a dry run would do first; or why not (a `box-broken` skip). */
export type BoxReadiness = { ready: true; pending?: string } | { ready: false; detail: string };

function failedText(failed: readonly string[]): string {
  return failed.length === 0 ? "" : `: ${failed.join(", ")}`;
}

/**
 * The gate of every boxed launch, asked once per batch: run-due, `run now`,
 * `run resume` and `run follow-up`. Outside the box it is always ready. A
 * passing check for this host, darius version, kernel release and bwrap
 * version is enough: a kernel or bwrap update needs a new check. A failed one
 * from today skips as `box-broken` until `darius box check` passes or the
 * next day. Without one the check runs now, outside a dry run.
 */
export async function boxReadiness(input: {
  today: string;
  isDryRun: boolean;
  who: string;
  isBox?: boolean;
  openGlobal: () => Project | null;
  onCheck: (check: BoxCheck) => void;
  runCheck?: (global: Project, who: string) => Promise<BoxCheck>;
  /** The kernel release and bwrap version; tests give fixed ones. */
  stack?: BoxStack;
}): Promise<BoxReadiness> {
  if (!(input.isBox ?? isBoxChosen())) return { ready: true };
  const host = hostId();
  const global = input.openGlobal();
  // No bwrap: no check could pass. Each launch refuses as box-broken with the probe's reason and a run.log.
  if (input.stack === undefined && "problem" in probeBwrap()) return { ready: true };
  const stack = input.stack ?? boxStack();
  const latest = global === null ? undefined : latestBoxCheck(readLedger(global), { host, darius: VERSION, ...stack });
  if (latest?.outcome === "pass") return { ready: true };
  if (latest !== undefined && localToday(new Date(latest.at)) === input.today) {
    return { ready: false, detail: `the box check of darius ${VERSION} on ${host} failed today${failedText(textList(latest.failed))}. ${BOX_FIX}` };
  }
  if (input.isDryRun || global === null) return { ready: true, pending: `would run darius box check for darius ${VERSION}, kernel ${stack.kernel}, bwrap ${stack.bwrap} first` };
  const check = await (input.runCheck ?? ((project, who) => runBoxCheck({ global: project, who })))(global, input.who);
  input.onCheck(check);
  if (check.outcome === "pass") return { ready: true };
  return { ready: false, detail: `the box check of darius ${VERSION} on ${host} failed${failedText(check.failed)}. ${BOX_FIX}` };
}

// --- doctor and status --------------------------------------------------------------

/** One `box.checked` line as `box status` lists it. */
export interface ListedBoxCheck {
  host: string;
  darius: string;
  bwrap: string;
  kernel: string;
  outcome: string;
  at: string;
  failed: string[];
  skipped: string[];
  detail?: string;
}

function textList(value: JsonValue | undefined): string[] {
  return Array.isArray(value) ? value.filter((entry) => isText(entry)) : [];
}

export function listedBoxCheck(line: LedgerLine): ListedBoxCheck | undefined {
  const { darius, outcome } = line;
  if (!isText(darius) || !isText(outcome)) return undefined;
  const entry: ListedBoxCheck = {
    host: line.host,
    darius,
    bwrap: isText(line.bwrap) ? line.bwrap : "unknown",
    kernel: isText(line.kernel) ? line.kernel : "unknown",
    outcome,
    at: line.at,
    failed: textList(line.failed),
    skipped: textList(line.skipped),
  };
  if (isText(line.detail)) entry.detail = line.detail;
  return entry;
}

/** The newest check per host and darius version, newest first. */
export function newestBoxChecks(ledger: readonly LedgerLine[]): ListedBoxCheck[] {
  const newest = new Map<string, ListedBoxCheck>();
  for (const line of ledger) {
    if (line.type !== "box.checked") continue;
    const entry = listedBoxCheck(line);
    if (entry !== undefined) newest.set(`${entry.host}\u0000${entry.darius}`, entry);
  }
  return [...newest.values()].toSorted((a, b) => b.at.localeCompare(a.at));
}

/** `✓ host-a, darius 0.121.0: pass, bwrap 0.11.0, kernel 6.1.0, 2026-11-03T...`. */
export function describeListed(entry: ListedBoxCheck): string {
  const mark = entry.outcome === "pass" ? "✓" : "!";
  const failed = entry.failed.length === 0 ? "" : `, failed: ${entry.failed.join(", ")}`;
  const skipped = entry.skipped.length === 0 ? "" : `, skipped: ${entry.skipped.join(", ")}`;
  return `${mark} ${entry.host}, darius ${entry.darius}: ${entry.outcome}, bwrap ${entry.bwrap}, kernel ${entry.kernel}, ${entry.at}${failed}${skipped}`;
}

/** The `_global` ledger, read only; none when there is no `_global` here. */
export function globalLedger(): LedgerLine[] {
  return existsSync(projectDir(GLOBAL_PROJECT)) ? readLedger(openProject(GLOBAL_PROJECT)) : [];
}

/**
 * The box gate of this host as one phrase: bwrap fails its probe, or the
 * newest check of this darius, kernel and bwrap passed, failed, or is not
 * there yet. `stack` and `probe` are for tests.
 */
export function boxGateText(input: { ledger?: readonly LedgerLine[]; stack?: BoxStack; probe?: { bin: string } | { problem: string } } = {}): string {
  const host = hostId();
  const probe = input.probe ?? probeBwrap("");
  if ("problem" in probe) return `bwrap fails its probe (${probe.problem.trim().replace(/\.$/u, "")}), so every boxed run here skips as box-broken`;
  const stack = input.stack ?? boxStack();
  const latest = latestBoxCheck(input.ledger ?? globalLedger(), { host, darius: VERSION, ...stack });
  if (latest === undefined) return `no box check of darius ${VERSION} on ${host} yet; run-due runs one before the first boxed run`;
  if (latest.outcome === "pass") return `the box check of darius ${VERSION} on ${host} passed at ${latest.at}`;
  return `the box check of darius ${VERSION} on ${host} failed at ${latest.at}${failedText(textList(latest.failed))}, so every boxed run here skips as box-broken`;
}

/**
 * The one line for a host with no `[run] sandbox` key (0.132.0): the box is
 * the default now, the box gate here, and the two ways out. Undefined when
 * the key is set, or DARIUS_RUN_SANDBOX chooses for this process.
 * `darius setup` (which `darius update` runs), `darius doctor` and `darius box
 * status` print it.
 */
export function boxDefaultLine(input: { source?: "env" | "key" | "default"; ledger?: readonly LedgerLine[]; stack?: BoxStack; probe?: { bin: string } | { problem: string } } = {}): string | undefined {
  if ((input.source ?? sandboxSource()) !== "default") return undefined;
  return `no [run] sandbox key: since darius 0.132.0 unattended runs on ${hostId()} run in the box by default. Box gate: ${boxGateText(input)}. ${BOX_FIX}`;
}

/**
 * What `darius doctor` says about the box: the sandbox choice and the newest
 * check on this host. Empty when the host does not use the box and has never
 * checked it. With no `[run] sandbox` key the first line is `boxDefaultLine`.
 */
export function boxDoctorLines(ledger: readonly LedgerLine[] = globalLedger(), isBox: boolean = isBoxChosen(), source: "env" | "key" | "default" = sandboxSource()): string[] {
  const host = hostId();
  const mine = newestBoxChecks(ledger).filter((entry) => entry.host === host);
  if (!isBox && mine.length === 0) return [];
  const byDefault = isBox && source === "default" ? boxDefaultLine({ source, ledger }) : undefined;
  const lines = [byDefault ?? (isBox ? `[run] sandbox = "box": rituals on ${host} run in the box.` : `[run] sandbox is not "box" on ${host}: rituals do not run in the box.`)];
  const current = mine.find((entry) => entry.darius === VERSION);
  const newest = current ?? mine[0];
  if (newest === undefined) lines.push(`WARN: no box check on ${host} yet. run-due runs one before the first boxed run, or run darius box check.`);
  else lines.push(`newest box check: ${describeListed(newest)}`);
  if (isBox && current === undefined && newest !== undefined) lines.push(`WARN: no box check of darius ${VERSION} on ${host} yet. run-due runs one first.`);
  if (isBox && current?.outcome === "fail") lines.push("WARN: the box check failed: every ritual here is skipped as box-broken. Run darius box check after the fix.");
  return lines;
}
