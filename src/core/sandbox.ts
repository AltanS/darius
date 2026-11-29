/**
 * The mask: an unattended run's whole process tree cannot open darius secret
 * files (docs/concept.md, "The mask"). A run starts through bubblewrap, which
 * gives it a private mount namespace with those files hidden. This is about
 * the launch only. The harness and the gate do not know about it.
 *
 *   bwrap --dev-bind / / --die-with-parent
 *         --ro-bind /dev/null <file> ... --tmpfs <dir> ... -- <argv>
 *
 * A masked file cannot be opened at all: `--ro-bind` mounts it without device
 * access, so a read of the bound /dev/null gets EACCES, not an empty file.
 *
 * THE MASK IS OFF BY DEFAULT since 0.114.1. It breaks ssh: an unprivileged user
 * namespace maps only this user, so a root-owned file reads as owned by nobody,
 * and ssh refuses a config it reaches that way ("Bad owner or permissions").
 * Turn it on only on a host whose runs use no ssh.
 *
 * The mask is not a boundary. `systemd-run --user`, or ssh to the same host,
 * starts a process outside it. A file the operator replaces by rename during
 * a run, or a new file, is not masked for that run. A sandbox failure never
 * stops a ritual: the run starts unmasked and says so in its log. bwrap creates
 * a bind target that is missing, so a file removed between the listing and the
 * launch comes back empty and read-only; that window is short and the file's
 * reader then refuses it loudly.
 */

import { spawnSync } from "node:child_process";
import { accessSync, appendFileSync, constants, existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import { delimiter, join } from "node:path";

import { boxMarkerPath } from "./box-inside.ts";
import { DEFAULT_RUN_SANDBOX, loadConfigIfPresent, type Config } from "./config.ts";
import { isMaskedFile } from "./credentials.ts";
import { configDir, ensureKeysDir, KEYS_DIR_NAME } from "./paths.ts";
import { errorMessage } from "../runtime.ts";

/**
 * How this launch runs: masked behind `prefix`, off by the host's choice,
 * unmasked because the mask failed, or in the box (0.120.0). The box is built
 * per launch (src/runner/box-launch.ts) and fails closed: a box that cannot be
 * built skips the ritual as `box-broken`, it never runs unboxed.
 */
export type Sandbox = { state: "mask"; prefix: string[] } | { state: "off" } | { state: "unmasked"; problem: string } | { state: "box" };

/** What the mask hides: files behind the bound /dev/null, folders behind a tmpfs. */
export interface MaskedPaths {
  files: string[];
  dirs: string[];
}

const PROBE_TIMEOUT_MS = 10_000;
const BASE_ARGS: readonly string[] = ["--dev-bind", "/", "/"];
/** What stays visible in the config dir: a run needs the host id and its checkout links. `config.toml` can hold `notify.webhook`, a URL that may act as a key; the gate's text rule is all that stands before it. */
const KEPT_FILE = /^(?:config|links)\.toml(?:$|[.~])/u;
/** Where a run's launcher writes what the report does not need. */
const RUN_LOG = "run.log";
const FIX = 'Install bubblewrap and allow unprivileged user namespaces, or set [run] sandbox = "off" in config.toml.';
/** The two ways out of a box that cannot work on this host (0.132.0): fix it and prove it, or turn it off for the host. */
export const BOX_FIX = 'Install or fix bubblewrap (and allow unprivileged user namespaces), then run darius box check; or set [run] sandbox = "off" in config.toml to run without the box.';

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function runsTrue(bin: string, args: readonly string[]): string | undefined {
  const probe = spawnSync(bin, [...args, "true"], { encoding: "utf8", timeout: PROBE_TIMEOUT_MS });
  if (probe.error === undefined && probe.status === 0) return undefined;
  const stderr = (probe.stderr ?? "").trim().slice(-200);
  return `${bin} ${args.join(" ")} true failed (${probe.error?.message ?? `exit ${String(probe.status ?? probe.signal)}`}${stderr === "" ? "" : `: ${stderr}`})`;
}

/**
 * The bwrap program of this host, proved to work, or what is wrong: PATH
 * first, then the NixOS profiles, which a systemd unit's PATH may leave out.
 * `$DARIUS_BWRAP` replaces the search; the test suite points it at a missing
 * file or a fake. `fix` ends the problem text: the mask's by default, `BOX_FIX`
 * for the box.
 */
export function probeBwrap(fix: string = FIX): { bin: string } | { problem: string } {
  const override = process.env.DARIUS_BWRAP;
  const isOverridden = override !== undefined && override !== "";
  const dirs = (process.env.PATH ?? "").split(delimiter).filter((dir) => dir.startsWith("/"));
  const user = process.env.USER ?? userInfo().username;
  const candidates = isOverridden ? [override] : [...dirs, `/etc/profiles/per-user/${user}/bin`, "/run/current-system/sw/bin"].map((dir) => join(dir, "bwrap"));
  const bin = candidates.find((candidate) => isExecutable(candidate));
  if (bin === undefined) return { problem: `bwrap is not on PATH or in the NixOS profiles. ${fix}` };
  const failed = runsTrue(bin, BASE_ARGS);
  return failed === undefined ? { bin } : { problem: `${failed}. ${fix}` };
}

/** The target of a path with symlinks resolved, and its type; undefined when nothing is there. */
function realEntry(path: string): { real: string; isFile: boolean; isDir: boolean } | undefined {
  try {
    const real = realpathSync(path);
    const stat = statSync(real);
    return { real, isFile: stat.isFile(), isDir: stat.isDirectory() };
  } catch {
    return undefined;
  }
}

/**
 * What the mask hides, listed now, so a new file is masked by default: every
 * regular file directly in the config dir but config.toml, links.toml and
 * their backups, `<config>/keys/`, and `remote.credentials` wherever it lies.
 * `~/.ssh` and `~/.claude` stay: runs need ssh, and the harness its login.
 *
 * `<config>/keys/` (the API keys, docs/keys.md) is made here, mode 0700, when
 * it is missing, and hidden as a whole on every launch, so a key that is set
 * or renamed into place while the run goes on is never visible inside it. A
 * folder that cannot be made is still listed: the box then fails to build and
 * the ritual skips as box-broken, it never runs with the folder in view.
 */
export function maskedPaths(cfg: Config | null): MaskedPaths {
  const files = new Set<string>();
  const dirs = new Set<string>();
  let keys = join(configDir(), KEYS_DIR_NAME);
  try {
    keys = realEntry(ensureKeysDir())?.real ?? keys;
  } catch {
    // Listed as written: a tmpfs on a path that cannot be made fails the launch, closed.
  }
  dirs.add(keys);
  let names: string[] = [];
  try {
    names = readdirSync(configDir());
  } catch {
    // No config dir, nothing in it to mask.
  }
  for (const name of names) {
    if (KEPT_FILE.test(name)) continue;
    const entry = realEntry(join(configDir(), name));
    if (entry?.isFile === true) files.add(entry.real);
  }
  const credentials = cfg?.remote === undefined ? undefined : realEntry(cfg.remote.credentials);
  if (credentials?.isFile === true) files.add(credentials.real);
  if (credentials?.isDir === true) dirs.add(credentials.real);
  return { files: [...files], dirs: [...dirs] };
}

/** The `DARIUS_RUN_SANDBOX` override, when it names a mode. */
function envSandbox(): string | undefined {
  const env = process.env.DARIUS_RUN_SANDBOX?.trim();
  return env === "mask" || env === "off" || env === "box" ? env : undefined;
}

/**
 * `DARIUS_RUN_SANDBOX` (`mask`, `off` or `box`) overrides `[run] sandbox` for
 * one process, as the suite does. Any other value is ignored. With no key, and
 * with no config.toml at all, the host runs in the box (0.132.0).
 */
function sandboxChoice(cfg: Config | null | undefined): string {
  return envSandbox() ?? cfg?.run.sandbox ?? DEFAULT_RUN_SANDBOX;
}

/**
 * Where this process's sandbox choice comes from: `env` (DARIUS_RUN_SANDBOX),
 * `key` (`[run] sandbox` in config.toml), or `default` (no key, or no
 * config.toml: the box since 0.132.0).
 */
export function sandboxSource(cfg: Config | null = loadConfigIfPresent()): "env" | "key" | "default" {
  if (envSandbox() !== undefined) return "env";
  return cfg?.run.sandboxFrom ?? "default";
}

/** True when this host runs its rituals in the box (`[run] sandbox = "box"`, no key, or `DARIUS_RUN_SANDBOX=box`). Probes nothing. */
export function isBoxChosen(cfg: Config | null = loadConfigIfPresent()): boolean {
  return sandboxChoice(cfg) === "box";
}

/**
 * How to launch a run on this host now. Never throws for a mask failure: a
 * bwrap that is missing or fails its probe, with or without the masks, gives
 * `unmasked`. `box` is returned as chosen: the launch builds and probes the
 * box itself (src/runner/box-launch.ts). An unknown `[run] sandbox` throws in
 * loadConfig, as any bad key.
 */
export function resolveSandbox(): Sandbox {
  const cfg = loadConfigIfPresent();
  const choice = sandboxChoice(cfg);
  if (choice === "box") return { state: "box" };
  // Opt-in: inside the namespace root-owned files read as another owner, and ssh then refuses its own config (0.114.1).
  if (choice !== "mask") return { state: "off" };
  const probe = probeBwrap();
  if ("problem" in probe) return { state: "unmasked", problem: probe.problem };
  const { files, dirs } = maskedPaths(cfg);
  const args = [...BASE_ARGS, "--die-with-parent", ...dirs.flatMap((dir) => ["--tmpfs", dir]), ...files.flatMap((file) => ["--ro-bind", "/dev/null", file]), "--"];
  const failed = runsTrue(probe.bin, args);
  if (failed !== undefined) return { state: "unmasked", problem: `${failed}. ${FIX}` };
  return { state: "mask", prefix: [probe.bin, ...args] };
}

/** The argv prefix of a masked launch, else undefined. */
export function sandboxPrefix(sandbox: Sandbox): readonly string[] | undefined {
  return sandbox.state === "mask" ? sandbox.prefix : undefined;
}

/** One line in `<run>/run.log`. Best effort: a full disk must not stop the run. */
export function appendRunLog(runDir: string, line: string): void {
  try {
    appendFileSync(join(runDir, RUN_LOG), `${new Date().toISOString()} ${line}\n`);
  } catch {
    // The run matters more than its log.
  }
}

/** The one line a run gets when it starts without the mask it should have. */
export function noteSandbox(runDir: string, sandbox: Sandbox): void {
  if (sandbox.state === "unmasked") appendRunLog(runDir, `sandbox: this run starts UNMASKED, it can read darius secret files. ${sandbox.problem}`);
}

/** What `darius doctor` warns about on this host, or undefined. */
export function sandboxWarning(): string | undefined {
  try {
    const sandbox = resolveSandbox();
    if (sandbox.state === "box") {
      const probe = probeBwrap(BOX_FIX);
      const chosen = sandboxSource() === "default" ? 'no [run] sandbox key, so the box is on by default' : '[run] sandbox = "box"';
      return "problem" in probe ? `WARN: ${chosen}, and every unattended run on this host is skipped as box-broken. ${probe.problem}` : undefined;
    }
    return sandbox.state === "unmasked" ? `WARN: unattended runs on this host start unmasked and can read darius secret files. ${sandbox.problem}` : undefined;
  } catch (cause) {
    return `WARN: cannot read the sandbox setting: ${cause instanceof Error ? cause.message : String(cause)}`;
  }
}

/**
 * True when this process runs inside the mask: a direct file of the config dir
 * is the bound /dev/null. Alerts must not flush here. The channels look "not
 * set up", which would use up a notice's tries. The runner flushes after the
 * run, outside the mask. The same holds in the box (0.120.0): its marker file
 * is there only inside one.
 */
export function isInsideMask(): boolean {
  if (existsSync(boxMarkerPath())) return true;
  try {
    return readdirSync(configDir()).some((name) => isMaskedFile(join(configDir(), name)));
  } catch {
    return false;
  }
}

/** The kernel knob that lets TIOCSTI push input into a terminal; 0 turns it off. */
export const TIOCSTI_KNOB = "/proc/sys/dev/tty/legacy_tiocsti";

/** The tiocsti knob as read on this host. */
export type TiocstiRead = { value: string } | { missing: true } | { error: string };

/** The tiocsti knob at `path`. `DARIUS_TIOCSTI` points the default at another file (tests). */
export function readTiocsti(path: string = process.env.DARIUS_TIOCSTI ?? TIOCSTI_KNOB): TiocstiRead {
  if (!existsSync(path)) return { missing: true };
  try {
    return { value: readFileSync(path, "utf8").trim() };
  } catch (cause) {
    return { error: errorMessage(cause) };
  }
}
