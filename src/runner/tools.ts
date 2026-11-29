/**
 * The tool check before a run (docs/concept.md, "The unattended runner").
 * A ritual's `may` rules name the programs it needs: `Bash(pnpm cli *)`
 * needs `pnpm`. When one of them is not on the runner's PATH, every call to
 * it fails with exit 127 and the run is money spent on nothing (the first
 * timer run of `daily-report`, 2026-09-29). So run-due looks each one up
 * first and skips the ritual as `tool-missing` when one is not found.
 *
 * That check reads the RUNNER's PATH. The box has its own, so a tool can be on the host and
 * missing in the box, and the model then finds that out at a cost. Since 0.150.0 `boxMissingTools`
 * asks again inside the run's sandbox, before `run.started` and before any model call.
 */

import { spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

import { clean, TEXT_LIMITS } from "../core/result.ts";
import { errorMessage } from "../runtime.ts";
import type { ChildEnv } from "../surface/headless.ts";

/** Shell builtins and keywords: never on PATH, always there. */
const BUILTINS: ReadonlySet<string> = new Set([
  ".", ":", "[", "alias", "break", "builtin", "cd", "command", "continue", "declare", "echo", "eval", "exec", "exit",
  "export", "false", "for", "if", "local", "printf", "pwd", "read", "return", "set", "shift", "source", "test", "true",
  "type", "ulimit", "umask", "unset", "wait", "while",
]);

const BASH_RULE = /^Bash\((.*)\)$/su;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u;

/** The program a `Bash(...)` rule starts with, or null for other rules, builtins and patterns. */
function ruleTool(rule: string): string | null {
  const inner = BASH_RULE.exec(rule.trim())?.[1];
  if (inner === undefined) return null;
  const word = inner.trim().split(/\s+/u).find((token) => !ASSIGNMENT.test(token)) ?? "";
  if (word === "" || BUILTINS.has(word) || /[*?$`'"(){}<>|;&]/u.test(word)) return null;
  return word;
}

/** The programs `may` names, each once, in rule order. */
export function namedTools(may: readonly string[]): string[] {
  const tools = may.map((rule) => ruleTool(rule)).filter((tool) => tool !== null);
  return [...new Set(tools)];
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * The tools of `may` that `envPath` does not find. A tool with a `/` is
 * looked up as a path; a relative one (`./tools/x.sh`) against `dir`, the
 * run's checkout, because the run starts there and the timer does not
 * (0.66.0: the timer runs in $HOME). A tool that is `~` or starts with `~/`
 * is looked up under `home`, as the shell expands it; `~user/...` is not.
 */
export function missingTools(
  may: readonly string[],
  envPath: string,
  dir: string,
  found: (path: string) => boolean = isExecutable,
  home: string = homedir(),
): string[] {
  const dirs = envPath.split(":").filter((entry) => entry.startsWith("/"));
  return namedTools(may).filter((tool) => {
    if (!tool.includes("/") && tool !== "~") return !dirs.some((entry) => found(join(entry, tool)));
    if (tool === "~" || tool.startsWith("~/")) return !found(join(home, tool.slice(1)));
    return !found(isAbsolute(tool) ? tool : resolve(dir, tool));
  });
}

// --- the same check inside the run's sandbox (0.150.0) ----------------------------------------

/** The longest the in-box check may take. */
export const BOX_TOOLS_TIMEOUT_MS = 30_000;

/**
 * Prints each tool this shell does not find, one per line. The tools are arguments, never
 * script text, so no name can run anything. A path with `/` is looked up as a path, from
 * the run's work dir; `~` and `~/` start at HOME, as the shell expands them.
 */
// One line when joined: a scope's log, a process list and an error text show a command on one line.
const BOX_TOOLS_SCRIPT = [
  'for tool in "$@"; do',
  '  case "$tool" in',
  '    "~") path="$HOME" ;;',
  '    "~/"*) path="$HOME/${tool#"~/"}" ;;',
  '    *) path="$tool" ;;',
  "  esac;",
  '  command -v -- "$path" >/dev/null 2>&1 || printf \'%s\\n\' "$tool";',
  "done",
].join(" ");

/** What the in-box check found: the tools it did not find, or why it could not run. */
export type BoxToolsResult = { missing: string[] } | { broken: string };

/**
 * ONE spawn through the run's sandbox prefix (`sandbox.gatePrefix`, as the gate preflight,
 * src/runner/launch.ts, with a scope unit of its own: `freshGatePrefix`), at most BOX_TOOLS_TIMEOUT_MS, that runs `command -v` for every tool and prints
 * the missing ones. With no prefix (no box, or no mask) the same command runs plainly. `sh` is
 * the shell: POSIX `command -v` is all it needs, and a `bash` in the box read the system's start-up files and rewrote PATH
 * there (measured on NixOS with the real bwrap), so it would have looked at another PATH than the harness has. No tools: no spawn.
 * The names it returns are always names of `tools`, never text the sandbox printed.
 */
export function boxMissingTools(tools: readonly string[], run: { prefix: readonly string[] | undefined; env: ChildEnv; cwd: string }): BoxToolsResult {
  if (tools.length === 0) return { missing: [] };
  const [program = "", ...args] = [...(run.prefix ?? []), "sh", "-c", BOX_TOOLS_SCRIPT, "sh", ...tools];
  const result = spawnSync(program, args, { env: run.env, cwd: run.cwd, encoding: "utf8", timeout: BOX_TOOLS_TIMEOUT_MS });
  if (result.error !== undefined) return { broken: `the tool check inside the box did not run: ${errorMessage(result.error)}` };
  if (result.status !== 0) {
    const stderr = clean(result.stderr.trim().slice(-300), 300);
    return { broken: `the tool check inside the box exited ${String(result.status ?? result.signal ?? "none")}${stderr === "" ? "" : `: ${stderr}`}` };
  }
  const printed = new Set(result.stdout.split("\n"));
  return { missing: tools.filter((tool) => printed.has(tool)) };
}

/** `inside the box: pnpm, jq`: the skip detail of a tool the box lacks. The names come from the ritual's `may`, and go through the same cleaning as any stored text. */
export function boxMissingDetail(missing: readonly string[]): string {
  return `inside the box: ${clean(missing.join(", "), TEXT_LIMITS.detail)}`;
}
