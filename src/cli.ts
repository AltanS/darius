/**
 * The `darius` command line: the dispatcher.
 *
 * `--version` and bare `help` stay special-cased here -- the version line's
 * exact format (`darius <version> (<bun|node>)`) is a compatibility
 * contract with scripts/test.sh and the operator's scripts, not just a
 * command. Every other verb is a `Command` registered by a module under
 * src/cli/ (src/cli/commands.ts holds the fixed import list; a command
 * module calls `register()` once, at import time), or a verb of the vendored
 * legacy CLI: `routeVerb` in src/core/kinds.ts decides, from the verb and
 * the kinds the repo's marker says the store owns (`ownedKinds`), and a
 * legacy verb gets the whole argv, its output and its exit code unchanged. Exit codes follow the
 * operator's probe contract: 0 ok, 1 refused or failed, 2 usage, 3
 * inconclusive environment.
 */

import { existsSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

import { isBooleanFlag, parseArgs, readStdin } from "./cli/args.ts";
import { registerCommands } from "./cli/commands.ts";
import { commandHelp, getCommand, listCommands, register, UsageError, type Command, type ParsedArgs } from "./cli/registry.ts";
import { isInteractive } from "./cli/tui.ts";
import { summarizeSkillState } from "./cli/skill.ts";
import { DEFAULT_KINDS, kindOfVerb, LEGACY_VERBS, routeVerb } from "./core/kinds.ts";
import { rebuildTrackerIndex, runLegacy } from "./core/legacy-entry.ts";
import { writeJsonAnswer, withJsonErrors, wantsJson } from "./core/json-errors.ts";
import { readLedger } from "./core/ledger.ts";
import { linkedDir } from "./core/links.ts";
import { findTrackerDir, hasProjectFlag, isUnlinkedTrackerRepo, ownedKinds, projectDir, projectFlag, type OwnedKinds } from "./core/paths.ts";
import { openProject, type Project } from "./core/store.ts";
import { closestNames } from "./core/suggest.ts";
import { captureTree, ensureTreeDir, isIndexMissing, syncTree, TREE_INDEX_FILE, treeDir } from "./core/tree.ts";
import { channelProblems } from "./core/alerts.ts";
import { reportChannelNote } from "./core/report-email.ts";
import { boxDoctorLines } from "./runner/box-check.ts";
import { keyDoctorLines } from "./core/key-doctor.ts";
import { planDoctorLines } from "./runner/plan-login.ts";
import { watchDoctorLines } from "./cli/watch.ts";
import { digestDoctorLines } from "./core/digest-daily.ts";
import { blockedDoctorLinesAt } from "./cli/ritual-block.ts";
import { collieDoctorLines } from "./cli/collie.ts";
import { readCollieAgent } from "./collie/switch.ts";
import { syncGuardLines, type SyncGuardLines } from "./core/host-versions.ts";
import { holdStdout, mergeDoctorJson, type DoctorParts, type StdoutHold } from "./core/doctor-json.ts";
import { applyEngineEnv, doctorNotes, noTreeReason, removeOwnTreeLink, resolveTrackerRoot, type TrackerWhere } from "./core/tracker-root.ts";
import { conflictAdvice, readTreeConflicts } from "./core/tree-conflicts.ts";
import { projectVigils } from "./core/vigil-projection.ts";
import { errorMessage, exitQuietlyOnBrokenPipe, isBun, writeStdoutBeforeExit } from "./runtime.ts";
import { VERSION } from "./version.ts";

const HELP_INTRO = `darius ${VERSION}: rituals, vigils and milestones for agent-driven projects`;

interface HelpEntry {
  name: string;
  summary: string;
}

function helpEntries(): HelpEntry[] {
  return listCommands().map((command) => ({ name: command.name, summary: command.summary }));
}

function printHelpText(): void {
  console.log(`${HELP_INTRO}\n`);
  console.log("Usage:");
  console.log("  darius               open the Due and Run screens (in a terminal; else this help)");
  console.log("  darius --version     print the version and the runtime");
  console.log("  darius --skill       print the Claude Code skill (darius skill)");
  console.log("  darius <command>     run a registered command\n");
  console.log("Commands:");
  for (const entry of helpEntries()) {
    console.log(`  darius ${entry.name.padEnd(12)} ${entry.summary}`);
  }
  console.log("\nTracker verbs (milestones, specs, worklogs, vigils). They act on the tracker tree: in the darius");
  console.log("store when the marker's kinds list milestone (darius root prints where), else in .tracker/:");
  console.log(`  ${[...LEGACY_VERBS].join(", ")}`);
  console.log("\nSee docs/v2/architecture.md and 'darius help <command>' for command details.");
}

const helpCommand: Command = {
  name: "help",
  summary: "list every registered command",
  usage: "help [<command>]",
  async run(args) {
    const topic = args.positional[0];
    const asked = topic === undefined ? undefined : getCommand(topic);
    if (asked !== undefined) {
      console.log(commandHelp(asked));
      return 0;
    }
    if (args.json) {
      console.log(JSON.stringify({ version: VERSION, commands: helpEntries() }));
      return 0;
    }
    printHelpText();
    return 0;
  },
};

registerCommands();
register(helpCommand);

/** Bare `darius` opens the TUI in a terminal; in a pipe or a script it prints help, as it always did. */
function resolveCommandName(first: string | undefined): string {
  if (first === undefined) return isInteractive() ? "tui" : "help";
  if (first === "--help" || first === "-h") return "help";
  if (first === "--skill") return "skill";
  return first;
}

/** What the words after the command say about help. `ambiguous` names the flag whose value `-h` may be. */
type HelpAsk = { kind: "none" } | { kind: "help" } | { kind: "ambiguous"; flag: string };

/** The name of a bare `--flag` that takes a value, else undefined: `--note` yes; `--note=x`, `--json`, `-h` and text no. */
function valueFlagName(token: string | undefined): string | undefined {
  if (token === undefined || !token.startsWith("--") || token.length <= 2 || token.includes("=")) return undefined;
  const name = token.slice(2);
  return isBooleanFlag(name) ? undefined : name;
}

/**
 * Looks for `--help` and `-h` before a bare `--`, as the CLI does before it
 * parses the line. `--help` is help. A bare `-h` is help too, unless the word
 * right before it is a bare `--flag` that takes a value: `--note -h` may mean
 * the note `-h`, and guessing would print help and write nothing (or write
 * what nobody meant), so it is `ambiguous` and nothing runs. `--note=-h` is
 * never help.
 */
function helpAsk(args: readonly string[]): HelpAsk {
  let previous: string | undefined;
  for (const token of args) {
    if (token === "--") return { kind: "none" };
    if (token === "--help") return { kind: "help" };
    if (token === "-h") {
      const flag = valueFlagName(previous);
      return flag === undefined ? { kind: "help" } : { kind: "ambiguous", flag };
    }
    previous = token;
  }
  return { kind: "none" };
}

function wantsHelp(args: readonly string[]): boolean {
  return helpAsk(args).kind === "help";
}

/** The line for a verb nobody knows: the closest verbs when there are any (docs/concept.md, "CLI contract"). */
function unknownCommandMessage(name: string): string {
  const known = [...listCommands().map((command) => command.name), ...LEGACY_VERBS];
  const near = closestNames(name, known);
  if (near.length === 0) return `darius: unknown command: ${name}. Run 'darius help'.`;
  return `darius: unknown command: ${name}. Did you mean: ${near.join(", ")}?`;
}

/**
 * The command line, with the JSON error contract around it (src/core/json-errors.ts):
 * with `--json` a failure that printed no JSON prints `{"ok":false,...}` on stdout.
 */
async function main(argv: string[]): Promise<number> {
  return withJsonErrors(wantsJson(argv), () => dispatch(argv));
}

async function dispatch(argv: string[]): Promise<number> {
  const first = argv[0];

  if (first === "--version" || first === "-v") {
    console.log(`darius ${VERSION} (${isBun ? "bun" : "node"})`);
    return 0;
  }

  const name = resolveCommandName(first);
  // `box enter` and `box connect` run inside the box: they read no marker, link or store, and write nothing.
  // `box check` and `box status` run outside and take the normal path.
  if (name === "box" && (argv[1] === "enter" || argv[1] === "connect")) return runBoxed(argv);
  const ask = helpAsk(argv.slice(1));
  if (ask.kind === "ambiguous") {
    console.error(`darius: -h after --${ask.flag} is ambiguous. For help, put -h first. For a value, write --${ask.flag}=-h.`);
    return 2;
  }
  const owned = ownedKinds(argv, process.cwd());
  // A broken marker must never send a vigil write to the legacy writer.
  if (!owned.ok && name === "vigil" && argv[1] !== "sweep" && !wantsHelp(argv.slice(1))) {
    console.error(`darius: ${owned.error}`);
    return 1;
  }
  const kinds = owned.ok ? owned.kinds : DEFAULT_KINDS;
  const projectScoped = hasProjectFlag(argv.slice(1));
  const route = routeVerb(name, argv[1], (verb) => getCommand(verb) !== undefined, kinds, { hasProjectFlag: projectScoped });
  const command = getCommand(name);
  // --help prints the usage and does nothing else: no store, no tree, no link.
  if (name !== "help" && wantsHelp(argv.slice(1))) {
    if (route === "legacy") return runLegacy(argv);
    if (command !== undefined) {
      console.log(commandHelp(command));
      return 0;
    }
  }
  if (name === "doctor" && projectScoped) return runDoctorForProject(argv);
  const legacyProject = projectScoped ? projectFlag(argv.slice(1)) : undefined;
  if (route === "legacy" && projectScoped && legacyProject === undefined) {
    console.error(`darius ${name}: --project needs a project name`);
    return 2;
  }
  // `root` and `help` read only (`root` reports `linked`), so they never migrate.
  if (route !== "unknown" && name !== "root" && name !== "help") migrateTreeLink(legacyProject);
  if (route === "legacy") return runLegacyVerb(projectScoped ? stripProjectFlag(argv) : argv, owned, legacyProject);
  if (route === "unknown" || command === undefined) {
    console.error(unknownCommandMessage(name));
    return 2;
  }

  let args: ParsedArgs;
  try {
    args = parseArgs(argv.slice(1), command.flags);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`darius: ${error.message}`);
    return 2;
  }
  const kind = kindOfVerb(name);
  const project = args.flags.project;
  const named = project !== undefined && project !== false && project !== true ? project : undefined;
  // Single-writer guard: a --project vigil write must not write into the store when that project's linked
  // checkout explicitly keeps vigils in .tracker/ (kinds omits "vigil").
  if (name === "vigil" && projectScoped && !kinds.has("vigil") && owned.ok && owned.marker !== null) {
    const sub = args.positional[0];
    if (sub === "add" || sub === "set-body" || sub === "close") {
      console.error(
        `darius: project '${owned.marker.project}' keeps its vigils in .tracker/ (${owned.marker.file} does not list "vigil" in kinds); run darius vigil ${sub} inside ${owned.marker.dir} without --project, or run darius onboard --only vigil`,
      );
      return 1;
    }
  }
  if (kind !== null && kinds.has(kind) && isUnlinkedTrackerRepo(named, process.cwd())) {
    console.error("darius: this repo is not linked: run darius init");
    return 1;
  }
  if (args.flags.stdin === true) {
    args.stdin = readStdin();
  }
  // A native verb may call into the vendored engine (the index, worklogs):
  // it gets the same store tree a legacy verb gets.
  applyEngineEnv(storeWhere(process.cwd(), named));

  try {
    return await command.run(args);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(error.message.startsWith("usage: ") ? error.message : `darius: ${error.message}`);
      return 2;
    }
    console.error(`darius: ${errorMessage(error)}`);
    return 1;
  }
}

/** `darius box enter|connect ...`: help or the command itself, with nothing read before it. */
async function runBoxed(argv: string[]): Promise<number> {
  const command = getCommand("box");
  if (command === undefined) throw new Error("darius: the box command is not registered");
  const ask = helpAsk(argv.slice(1));
  if (ask.kind === "ambiguous") {
    console.error(`darius: -h after --${ask.flag} is ambiguous. For help, put -h first. For a value, write --${ask.flag}=-h.`);
    return 2;
  }
  if (ask.kind === "help") {
    console.log(commandHelp(command));
    return 0;
  }
  try {
    return await command.run(parseArgs(argv.slice(1), command.flags));
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(error.message.startsWith("usage: ") ? error.message : `darius: ${error.message}`);
      return 2;
    }
    console.error(`darius: ${errorMessage(error)}`);
    return 1;
  }
}

/**
 * Migration (0.78.0): a checkout from before 0.78.0 has a `.tracker` link
 * into the store. The next verb removes it (only a link into this project's
 * own store tree) and says so in one stderr line, never on stdout.
 */
function migrateTreeLink(project?: string): void {
  const notice = removeOwnTreeLink(process.cwd(), project);
  if (notice !== null) console.error(notice);
}

/**
 * Legacy verbs that run as before when the store owns the tracker tree. The
 * hooks must stay fast and fail open; they read the tree the router hands
 * over (`DARIUS_TRACKER_ROOT`). The others read no tree, or only read it.
 */
const TREE_PLAIN_VERBS: ReadonlySet<string> = new Set(["hook-stop", "hook-drift", "delegation", "agents", "scan", "counsel-gate"]);
const TREE_HOOKS: ReadonlySet<string> = new Set(["hook-stop", "hook-drift"]);

/**
 * How a legacy verb meets the tracker tree. `where` is the store tree the
 * engine gets in its env (null: the engine walks up for a `.tracker/` folder).
 */
type TreeRoute =
  | { mode: "plain"; where: TrackerWhere | null }
  | { mode: "refuse"; message: string }
  | { mode: "tree"; project: Project; checkout: string; where: TrackerWhere };

function isInsideDir(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function selectedEnvProject(): string | undefined {
  const value = process.env.DARIUS_PROJECT;
  return value === undefined || value === "" ? undefined : value;
}

/**
 * The tracker tree a legacy verb acts on. An explicit `--project` or
 * `DARIUS_PROJECT` resolves through `links.toml` (unless `cwd` is already
 * inside a checkout or worktree of that project); otherwise the marker found
 * from `cwd` decides (src/core/tracker-root.ts). With `milestone` in its kinds
 * the tree is in the store, and the engine gets it through `DARIUS_TRACKER_ROOT`;
 * the checkout has no `.tracker` path. A broken marker stops every verb that
 * may write, so nothing writes a `.tracker/` the store may own.
 */
function treeRoute(verb: string, owned: OwnedKinds, cwd: string, project?: string): TreeRoute {
  const plain = TREE_PLAIN_VERBS.has(verb);
  if (!owned.ok) return plain ? { mode: "plain", where: null } : { mode: "refuse", message: owned.error };
  const selected = project ?? selectedEnvProject();
  try {
    const where = resolveTrackerRoot(cwd, project);
    if (where.mode === "none") {
      if (selected !== undefined && !plain) return { mode: "refuse", message: noTreeReason(cwd, selected) };
      return { mode: "plain", where: null };
    }
    if (where.mode === "git") return { mode: "plain", where };
    if (TREE_HOOKS.has(verb)) {
      // A hook is fast and fails open: no sync, no store writes, only the tree's path.
      return { mode: "plain", where };
    }
    if (plain) return { mode: "plain", where };
    return { mode: "tree", project: openProject(where.project, { create: true }), checkout: where.checkout, where };
  } catch (cause) {
    return plain ? { mode: "plain", where: null } : { mode: "refuse", message: errorMessage(cause) };
  }
}

function noop(): void {}

/** The store-mode tree for `cwd` (or `project`), or null (git mode, none, or a marker that does not parse). */
function storeWhere(cwd: string, project?: string): TrackerWhere | null {
  try {
    const where = resolveTrackerRoot(cwd, project);
    return where.mode === "store" ? where : null;
  } catch {
    return null;
  }
}

/** Rebuilds a missing `00-INDEX.md` of the tree, quietly: a failure is one stderr line, never a stop. */
async function rebuildMissingIndex(project: Project): Promise<void> {
  if (!isIndexMissing(project)) return;
  try {
    await rebuildTrackerIndex(treeDir(project));
  } catch (cause) {
    console.error(`darius: cannot rebuild ${TREE_INDEX_FILE} in ${treeDir(project)}: ${errorMessage(cause)}`);
  }
}

function printProblems(problems: readonly string[]): void {
  for (const problem of problems) console.error(`darius: ${problem}`);
}

/**
 * Prepares the tree for a legacy verb: the tree dir, a capture and an apply,
 * the vigil files, and a missing `00-INDEX.md` (a host that got the tree by
 * sync has none). Returns the capture to run after the verb (once), or an
 * error message when the verb must not run.
 */
async function openTree(route: { project: Project }): Promise<{ finish: () => void } | { error: string }> {
  const { project } = route;
  try {
    ensureTreeDir(project);
    const synced = syncTree(project);
    printProblems([...synced.capture.problems, ...synced.apply.problems]);
    projectVigils(project, treeDir(project));
  } catch (cause) {
    return { error: errorMessage(cause) };
  }
  await rebuildMissingIndex(project);
  let done = false;
  const finish = (): void => {
    if (done) return;
    done = true;
    try {
      printProblems(captureTree(project).problems);
    } catch (cause) {
      console.error(`darius: the tracker change is in ${treeDir(project)} but not in the store yet: ${errorMessage(cause)}`);
    }
  };
  return { finish };
}

/**
 * The open tree conflicts of a tree in the store, as warning lines, each with
 * the commands that end it (src/core/tree-conflicts.ts). A warning never
 * changes the exit code. The advice lines after the first are indented.
 */
function treeConflictLines(project: Project): string[] {
  const lines: string[] = [];
  for (const conflict of readTreeConflicts(readLedger(project)).open) {
    const [first = "", ...rest] = conflictAdvice(conflict);
    lines.push(`WARN: ${first}`, ...rest.map((line) => `  ${line}`));
  }
  return lines;
}

function isFullDoctor(argv: readonly string[]): boolean {
  return argv[0] === "doctor" && !argv.includes("--quick") && !argv.includes("--help") && !argv.includes("-h");
}

/** The alert channel problems, as `[problem, text line]` pairs. */
function channelFindings(): { problem: string; text: string }[] {
  const found = channelProblems().map((problem) => ({ problem: `alert channel: ${problem}`, text: `WARN: ${problem}. Alerts on that channel wait until the file is fixed.` }));
  const report = reportChannelNote(process.cwd());
  return report === null ? found : [...found, { problem: `alert channel: ${report}`, text: `WARN: ${report}.` }];
}

/** The box state and the newest box check on this host (0.121.0), as lines. */
function boxLines(): string[] {
  try {
    return boxDoctorLines();
  } catch (cause) {
    return [`WARN: cannot read the box state: ${errorMessage(cause)}`];
  }
}

/** This host's API keys, their spend, the plan login block (0.146.0), a plan login that is named but missing (0.147.0), and a watch of hc with no hc core (0.148.0), the Collie agent on with no socket served (0.149.0), and the daily digest on with no channel on the watcher host (0.153.0). */
function keyLines(): string[] {
  try {
    return [...keyDoctorLines(), ...planDoctorLines({ cwd: process.cwd() }), ...watchDoctorLines({ cwd: process.cwd() }), ...collieDoctorLines({ view: readCollieAgent() }), ...digestDoctorLines()];
  } catch (cause) {
    return [`WARN: cannot read the keys: ${errorMessage(cause)}`];
  }
}

/** A ritual that three equal failures blocked on this host (0.150.0), in the project at cwd, with the command that ends the block. */
function blockedLines(): string[] {
  try {
    return blockedDoctorLinesAt(process.cwd());
  } catch (cause) {
    return [`WARN: cannot read the blocked rituals: ${errorMessage(cause)}`];
  }
}

/** Which darius each host synced with, and how far this checkout was behind at the last run-due (0.126.0). */
function syncLines(): SyncGuardLines {
  try {
    return syncGuardLines(process.cwd());
  } catch (cause) {
    return { hosts: [`WARN: cannot read the host versions: ${errorMessage(cause)}`], checkout: [] };
  }
}

function section(title: string, lines: readonly string[]): string {
  return lines.length === 0 ? "" : `\n## ${title}\n\n${lines.map((line) => `  ${line}`).join("\n")}\n`;
}

/**
 * After a full text `doctor`: the tree conflicts, alert channels, box, hosts,
 * checkout and tracker location sections. A problem is printed, never an exit
 * code: the exit code stays the legacy one.
 */
function printDoctorText(project: Project | null): void {
  let conflicts: string[] = [];
  try {
    conflicts = project === null ? [] : treeConflictLines(project);
  } catch (cause) {
    console.error(`darius: cannot read the tree conflicts: ${errorMessage(cause)}`);
  }
  const sync = syncLines();
  process.stdout.write(
    [
      conflicts.length === 0 ? "" : `\n## Tree conflicts\n\n${conflicts.map((line) => `  ${line}`).join("\n")}\n`,
      section("Alert channels", channelFindings().map((finding) => finding.text)),
      section("Box", boxLines()),
      section("Keys", keyLines()),
      section("Blocked rituals", blockedLines()),
      section("Hosts", sync.hosts),
      section("Checkout", sync.checkout),
      section("Tracker location", doctorNotes(process.cwd())),
    ].join(""),
  );
}

/** The parts of a full `doctor --json`, the new `darius` field (0.138.0). */
function doctorParts(project: Project | null): DoctorParts {
  let treeConflicts: string[] = [];
  try {
    treeConflicts = project === null ? [] : treeConflictLines(project);
  } catch (cause) {
    treeConflicts = [`WARN: cannot read the tree conflicts: ${errorMessage(cause)}`];
  }
  const sync = syncLines();
  return {
    channels: channelFindings().map((finding) => `WARN: ${finding.problem}`),
    box: boxLines(),
    keys: keyLines(),
    blocked: blockedLines(),
    hosts: sync.hosts,
    checkout: sync.checkout,
    notes: doctorNotes(process.cwd()),
    treeConflicts,
  };
}

/** When the legacy stdout is not a JSON object: the parts go to stderr, as before 0.138.0. */
function printPartsToStderr(parts: DoctorParts): void {
  for (const line of parts.channels) console.error(`darius: ${line}`);
  for (const line of parts.box) console.error(`darius: box: ${line}`);
  for (const line of parts.keys) console.error(`darius: keys: ${line}`);
  for (const line of parts.blocked) console.error(`darius: blocked rituals: ${line}`);
  for (const line of parts.hosts) console.error(`darius: hosts: ${line}`);
  for (const line of parts.checkout) console.error(`darius: checkout: ${line}`);
  for (const line of parts.notes) console.error(`darius: ${line}`);
  for (const line of parts.treeConflicts) console.error(`darius: tree conflicts: ${line}`);
}

/** Releases the held legacy stdout and writes it once: merged with the `darius` field, or unchanged when it is no JSON object. */
function writeDoctorJson(hold: StdoutHold, project: Project | null): void {
  const captured = hold.release();
  const parts = doctorParts(project);
  const merged = mergeDoctorJson(captured, parts);
  if (merged !== null) {
    writeJsonAnswer(merged);
    return;
  }
  writeJsonAnswer(captured);
  printPartsToStderr(parts);
}

/** Removes `--project <name>` / `--project=<name>` tokens from `argv` before forwarding to the legacy CLI. */
function stripProjectFlag(argv: readonly string[]): string[] {
  const out: string[] = [];
  let literal = false;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] ?? "";
    if (literal) {
      out.push(token);
      continue;
    }
    if (token === "--") {
      literal = true;
      out.push(token);
      continue;
    }
    if (token === "--project") {
      index += 1;
      continue;
    }
    if (token.startsWith("--project=")) continue;
    out.push(token);
  }
  return out;
}

/**
 * `darius doctor --project <name>`: the legacy tracker doctor has no `--project` flag,
 * yet `darius inbox` prints this command for unreadable projects (and people run it from
 * outside a checkout). When the project is linked locally and its store reads cleanly, this
 * runs the full doctor in that checkout; otherwise it checks the project's store and prints
 * a clear diagnostic (plus the host's darius sections) without failing with unknown option.
 */
async function runDoctorForProject(argv: string[]): Promise<number> {
  const name = projectFlag(argv.slice(1));
  const isJson = argv.includes("--json");
  if (name === undefined) {
    console.error("darius doctor: --project needs a project name");
    return 2;
  }
  const linked = linkedDir(name);
  const hasCheckout = linked !== undefined && existsSync(linked);
  const hasStore = existsSync(projectDir(name));
  if (!hasStore && !hasCheckout) {
    const message = `no project '${name}' in this store`;
    if (isJson) writeJsonAnswer(JSON.stringify({ ok: false, project: name, error: message }));
    else console.error(`darius doctor: ${message}`);
    return 1;
  }

  let storeProject: Project | null = null;
  let storeError: string | null = null;
  let ledgerLines = 0;
  if (hasStore) {
    try {
      storeProject = openProject(name);
      ledgerLines = readLedger(storeProject).length;
    } catch (cause) {
      storeError = errorMessage(cause);
    }
  }

  if (storeError !== null) {
    const parts = doctorParts(null);
    if (isJson) {
      writeJsonAnswer(JSON.stringify({ ok: false, project: name, error: storeError, darius: parts }));
    } else {
      console.log(`FAIL: project ${name} is unreadable: ${storeError}`);
      printDoctorText(null);
    }
    return 1;
  }

  if (hasCheckout && linked !== undefined) {
    const prior = process.cwd();
    const stripped = stripProjectFlag(argv);
    const owned = ownedKinds(stripped, linked);
    process.chdir(linked);
    try {
      return await runLegacyVerb(stripped, owned);
    } finally {
      process.chdir(prior);
    }
  }

  const parts = doctorParts(storeProject);
  if (isJson) {
    writeJsonAnswer(JSON.stringify({ ok: true, project: name, ledgerLines, darius: parts }));
  } else {
    console.log(`OK: project ${name} store is readable (${String(ledgerLines)} ledger line${ledgerLines === 1 ? "" : "s"}, no local checkout linked)`);
    printDoctorText(storeProject);
  }
  return 0;
}

/**
 * A verb darius does not own: the legacy CLI gets the argv as given, and its
 * exit code passes through. When it fails and there is no `.tracker/` here
 * or above, one more stderr line names the fix. It hooks `exit` because a
 * legacy verb may end the process itself. `delegation` is a pure validator and
 * needs no `.tracker/`, so it never gets the line.
 *
 * When the store owns the tracker tree (`treeRoute`), the verb runs on the
 * store tree, which the engine gets in `DARIUS_TRACKER_ROOT` (the checkout
 * in `DARIUS_CHECKOUT_ROOT`): first the tree is captured and applied, then
 * the verb runs, then the change is captured, also when the verb ends the
 * process itself.
 */
function warnOutdatedSkillsOnStatus(argv: readonly string[], code: number): void {
  if (code !== 0 || argv[0] !== "status" || argv.includes("--json")) return;
  try {
    const summary = summarizeSkillState();
    if (summary.source === "user" && summary.needsRefresh) {
      process.stderr.write(`darius: Claude Code skills need refresh (${summary.label})\n`);
    }
  } catch {
    // `darius status` never fails over a skill freshness check.
  }
}

async function runLegacyVerb(argv: string[], owned: OwnedKinds, project?: string): Promise<number> {
  const selected = project ?? selectedEnvProject();
  const route = treeRoute(argv[0] ?? "", owned, process.cwd(), project);
  if (route.mode === "refuse") {
    console.error(`darius: ${route.message}`);
    return 1;
  }
  applyEngineEnv(route.where);
  let finish = noop;
  let doctorDone = false;
  const fullDoctor = isFullDoctor(argv);
  // In `--json` mode the legacy stdout is held until the parts are added (0.138.0).
  const json = fullDoctor && argv.includes("--json");
  let hold: StdoutHold | null = null;
  let doctorProject: Project | null = null;
  const afterDoctor = (): void => {
    if (doctorDone) return;
    doctorDone = true;
    if (hold !== null) writeDoctorJson(hold, doctorProject);
    else printDoctorText(doctorProject);
  };
  if (route.mode === "tree") {
    const opened = await openTree(route);
    if ("error" in opened) {
      console.error(`darius: ${opened.error}`);
      return 1;
    }
    doctorProject = route.project;
    finish = fullDoctor
      ? (): void => {
          opened.finish();
          afterDoctor();
        }
      : opened.finish;
  } else if (fullDoctor) {
    finish = afterDoctor;
  }
  if (json) hold = holdStdout(finish);
  const storeTree = route.where?.mode === "store";
  const priorCwd = process.cwd();
  const verb = argv[0] ?? "";
  const shouldChdir =
    selected !== undefined &&
    !TREE_HOOKS.has(verb) &&
    route.where !== null &&
    route.where.mode !== "none" &&
    !isInsideDir(route.where.checkout, priorCwd);
  process.once("exit", (code) => {
    finish();
    warnOutdatedSkillsOnStatus(argv, code);
    if (code === 1 && !storeTree && argv[0] !== "delegation" && findTrackerDir(process.cwd()) === null) {
      console.error(`darius: ${noTreeReason(process.cwd(), project)}. To start a tracker in this directory instead: darius init`);
    }
  });
  const priorProject = process.env.DARIUS_PROJECT;
  if (project !== undefined) process.env.DARIUS_PROJECT = project;
  if (shouldChdir && route.where !== null && route.where.mode !== "none") {
    process.chdir(route.where.checkout);
  }
  try {
    return await runLegacy(argv);
  } catch (error) {
    console.error(`darius: ${errorMessage(error)}`);
    return 1;
  } finally {
    if (shouldChdir) process.chdir(priorCwd);
    if (project !== undefined) {
      if (priorProject === undefined) delete process.env.DARIUS_PROJECT;
      else process.env.DARIUS_PROJECT = priorProject;
    }
    finish();
  }
}

exitQuietlyOnBrokenPipe();
writeStdoutBeforeExit();
process.exitCode = await main(process.argv.slice(2));
