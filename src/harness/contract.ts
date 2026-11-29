/**
 * The harness contract (docs/concept.md, "Harnesses, profiles and
 * surfaces"). A harness is the agent CLI that drives a model session:
 * Claude Code today; Codex, opencode and pi later. darius owns the run: the
 * lease, the ledger lines, the prompt and protocol, the policy, the timeout.
 * An adapter only translates between darius and one harness.
 */

import type { BoxHarnessPath, HostPort } from "../core/box.ts";
import type { JsonValue, LoginSetting, Ritual, RunLoginKind, WatchSetting } from "../core/model.ts";
import type { GateScope } from "./gate.ts";

export type HarnessId = "claude";

/**
 * What a tool call does, whatever the harness calls the tool. The gate
 * (src/harness/gate.ts) decides per class.
 *
 *   read      reads files (Read, Grep, Glob)
 *   shell     runs a shell command
 *   write     writes or edits files
 *   web       fetches from or searches the web
 *   agent     starts a subagent
 *   internal  harness bookkeeping with no effect outside the session (a to-do list)
 *   other     anything else, MCP tools included
 */
export type ToolClass = "read" | "shell" | "write" | "web" | "agent" | "internal" | "other";

/** One tool call as the gate sees it. `name` is the harness's own tool name. */
export interface ToolCall {
  class: ToolClass;
  name: string;
  command?: string;
  /** The harness session that made the call, for the ledger's `who`. */
  sessionId?: string;
  /** Set when a subagent made the call: the harness's id for that subagent. */
  agentId?: string;
  /** A subagent call's `isolation` (Claude Code: worktree, remote): where the subagent would run. */
  isolation?: string;
  /** The file a read or write tool targets, or the folder a search starts in, as the harness gave it. */
  path?: string;
  /** Set when `path` is the root of a search that walks the tree below it (Claude Code: Grep, Glob). */
  isSearch?: boolean;
  /** The session's working dir at the call, as the harness gave it (0.47.1): a grant holds only in the run's dir. */
  cwd?: string;
}

/** The files one run needs, under `<store>/<project>/runs/<run>/`. */
export interface RunFiles {
  dir: string;
  policy: string;
  prompt: string;
}

/**
 * A profile after resolution (src/harness/profile.ts): every field the
 * launch needs, with the defaults filled in.
 */
export interface ResolvedProfile {
  /** The profile's name, or undefined for the built-in default. */
  name?: string;
  harness: HarnessId;
  model?: string;
  effort?: string;
  permissions: "gated" | "skip";
  surface: "headless" | "herdr" | "hc";
  maxTurns?: number;
  args: string[];
  /** The profile's `env_pass` (0.117.0): variables a run in the box gets. Absent when none. */
  envPass?: string[];
  /** The profile's `login` (0.146.0): `key`, `plan`, an order such as `["plan", "key"]` (0.147.0), or absent (src/runner/login.ts). */
  login?: LoginSetting;
  /** The profile's `max_usd` (0.146.0): the spend limit of one headless run, in USD. */
  maxUsd?: number;
  /** The profile's `watch` (0.148.0): `hc` or `off`; absent when the profile sets none (src/core/watch-default.ts). */
  watch?: WatchSetting;
}

export interface PlanInput {
  ritual: Ritual;
  run: string;
  files: RunFiles;
  profile: ResolvedProfile;
  /** How much the gate enforces for this run; the hook must see every tool when it is `full`. */
  scope: GateScope;
  /** The `darius policy-check ...` argv the harness hook runs, program first. */
  gate: readonly string[];
  /** The first message, when not the adapter's own "run the ritual now" (a resume). */
  message?: string;
  /** Go on with this harness session instead of a new one (`darius run resume`). */
  sessionId?: string;
  /** A new session gets this id (0.148.0), so a viewer knows its transcript. Headless only; never together with `sessionId`. */
  newSessionId?: string;
  /**
   * Keep no session on disk (0.150.0), for the harness check only: a real run's transcript is read by the watch viewer and
   * the Collie agent. Claude Code: `--no-session-persistence`, print mode only. Headless only; never together with `sessionId`.
   */
  isEphemeral?: boolean;
}

/**
 * Facts read from a headless run's stdout (0.151.0: from every line of the stream). Every field
 * may be absent. A session reports at the end of each turn, and a session that wakes up for a
 * background job reports again, so one process can give several results.
 */
export interface ResultFacts {
  /** The harness's last result object, when it gave one. Failure classification reads this one. */
  result: { readonly [key: string]: JsonValue } | null;
  sessionId?: string;
  /**
   * The cost figure of the last result as the harness gives it: for Claude Code `total_cost_usd`, which counts the
   * whole session, also the part before a `--resume`. The runner subtracts what the session had spent before.
   */
  totalUsd?: number;
  /** The harness's API time of the last result, counted the same way (Claude Code: `duration_api_ms`). */
  totalApiMs?: number;
  /** The harness's turn count, summed over the results (Claude Code: `num_turns` counts the turns since the last result). */
  turns?: number;
  /** How many results the process gave. 0 when it gave none. */
  results: number;
  /** Some result said the session used all its turns (Claude Code: subtype `error_max_turns`). */
  isTurnLimit?: boolean;
  /** A turn ended on a line too long to read (OutputReader.missed): the figures may be too low. */
  isMissed?: boolean;
}

/**
 * Reads a headless run's stdout one line at a time (0.151.0). The headless surface feeds each
 * line as it arrives and keeps no more than a tail of the output itself.
 */
export interface OutputReader {
  /** Reads one line, without its newline. True when the line ended a turn of the session (Claude Code: a `result` event). */
  line(text: string): boolean;
  /**
   * True when a line that starts with `head` (its first characters) would end a turn. The surface lets such
   * a line grow larger before it cuts it, as it carries the session's figures.
   */
  endsTurn(head: string): boolean;
  /** The surface cut a line that `endsTurn` named: a turn ended, and its figures were not read. */
  missed(): void;
  /**
   * The facts of every line read so far. `tail` is the end of stdout that the surface kept: when no line was a result,
   * the reader may read it as one JSON object (an older harness, or output over several lines).
   */
  facts(tail: string): ResultFacts;
}

/**
 * How to start one run. `headless` is the whole argv of a background run,
 * first message included. `interactive` starts the harness's own UI in a
 * terminal pane, and `message` is then typed into it as the first prompt.
 * `prompted` is `interactive` with `message` already in it as the first task
 * (0.133.0): the hc surface starts the harness with it, because a send to an
 * agent that is still booting can be dropped.
 */
export interface HarnessLaunch {
  headless: string[];
  interactive: string[];
  prompted: string[];
  message: string;
}

/** What the hook prints to deny a call, and the exit code that makes the harness block it. */
export interface DenyOutput {
  stdout: string;
  exitCode: number;
}

export interface HarnessAdapter {
  id: HarnessId;
  /**
   * The login sources this harness offers (0.147.0, docs/keys.md): `plan`, its own login,
   * and `key`, an API key darius stores. A profile whose `login` names another is refused;
   * an operator default that names another passes that source over.
   */
  logins: readonly RunLoginKind[];
  /** The `effort` values this harness takes. */
  efforts: readonly string[];
  /**
   * Flags a profile's `args` may not carry: the ones darius sets itself, and
   * the ones that could remove or bypass the gate. `--flag=value` counts too.
   */
  reservedArgs: readonly string[];
  /** How much the gate must enforce for this profile (src/harness/gate.ts). */
  gateScope(profile: ResolvedProfile): GateScope;
  /** The executable: host config, else the harness's env variable, else its name on PATH. */
  resolveBin(configured: string | undefined): string;
  /** Writes the harness's own run files (the gate wiring) and returns the argv for each surface. */
  prepare(input: PlanInput): HarnessLaunch;
  /** The harness's hook payload as one neutral tool call. Throws on a payload it cannot read. */
  gateInput(payload: JsonValue): ToolCall;
  /** `isHeld`: the run is held and the model must stop; else the model is told to go on within the policy. */
  denyOutput(reason: string, isHeld: boolean): DenyOutput;
  /** A payload the preflight feeds to the gate; any well-formed call will do. */
  preflightPayload: string;
  /** A new reader for the stdout of one headless launch. */
  outputReader(): OutputReader;
  /** True when this host still has the session, so `sessionId` can resume it. */
  canResume(sessionId: string): boolean;
  /**
   * The file that holds the transcript of a session (0.148.0): the one that exists, else where the
   * harness will write it for a run in `workDir`. undefined when darius cannot know the path.
   * `isBox`: the run is in the box, whose home and config dir are the fixed ones. `home` replaces the
   * user's home (tests: Bun does not re-read HOME).
   */
  sessionFile(input: { workDir: string; sessionId: string; isBox: boolean; home?: string }): string | undefined;
  /**
   * The folder the harness keeps for a run in `workDir` (0.150.0), with the `projects` folder that holds it: the
   * folder is `<root>/<name>`. undefined when darius cannot know the name. The harness check removes it when empty.
   */
  sessionFolder(input: { workDir: string; isBox: boolean; home?: string }): { root: string; folder: string } | undefined;
  /** The arguments that make the harness print its version (src/runner/harness-check.ts). */
  versionArgs: readonly string[];
  /** The version from that output, or undefined when the output has none. */
  parseVersion(stdout: string): string | undefined;
  /** The cheapest model, for the gate check per harness version. */
  checkModel: string;
  /**
   * The box (src/core/box.ts, 0.117.0). `boxWritable`: the paths of the
   * harness login and session state that persist after a run in the box, in
   * bind order: writable, or read-only over a writable one listed before it,
   * and made outside when missing if the entry says so. Everything else of the
   * harness config stays read-only, because it runs in the operator's next
   * session, outside the box. `workDir` is the work dir's real path (0.122.0):
   * a harness that keeps state per work dir names only that one.
   */
  boxWritable(home: string, workDir: string): BoxHarnessPath[];
  /**
   * Per-run folders (0.122.0): each is an empty tmpfs over the real one, so
   * the run can write there and nothing reaches the operator's sessions. For
   * folders the harness loads from later, unboxed, such as Claude Code's shell
   * snapshots, which every Bash call sources.
   */
  boxScratch(home: string): string[];
  /** Files the box gets as a per-run copy, bound at their own path: the run may write them, the original stays. */
  boxCopies(home: string): string[];
  /** The hosts the harness must reach in every `net` mode: its API and login endpoints. */
  boxHosts: readonly HostPort[];
  /** Variables of the runner's environment the harness needs inside the box. */
  boxEnv: readonly string[];
}
