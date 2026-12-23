/**
 * Turns `argv` (already stripped of the top-level command name) into a
 * `ParsedArgs`. Supported syntax:
 *
 *   --flag value      value is the next token, whatever it looks like
 *                      (`--hold '--confirm\b'` holds `--confirm\b`),
 *                      UNLESS the flag is in BOOLEAN_FLAGS. A valued flag
 *                      with no token after it is a UsageError (0.42.3:
 *                      before, a value starting with "--" was dropped
 *                      silently and the flag read as true).
 *   --flag=value      always a value, whatever it looks like.
 *   --flag            a flag in BOOLEAN_FLAGS: true.
 *   --question a --question b
 *                      both values are kept, in order, in `repeated.question`;
 *                      `flags.question` holds only the last one ("b").
 *   --                everything after this token is positional, even a
 *                      token that looks like a flag.
 *
 * Reading stdin is a separate step (`readStdin`) so `parseArgs` itself stays
 * synchronous and side-effect free -- src/cli.ts calls `readStdin()` only
 * when the parsed flags say `--stdin` was given, so a command that never
 * asks for it never blocks on a caller who did not intend to pipe anything.
 */

import { readFileSync } from "node:fs";

import { UsageError } from "../core/model.ts";
import type { ParsedArgs } from "./registry.ts";

/**
 * Flags that never take a value. Without this list `darius import --json
 * /path/.tracker` would bind the path to `json` and drop the positional.
 * Every flag not listed here takes the next token as its value. A new
 * boolean flag joins this list in the same change that introduces it.
 */
export const BOOLEAN_FLAGS: ReadonlySet<string> = new Set([
  "json",
  "stdin",
  "findings-stdin",
  "output-stdin",
  "dry-run",
  "write",
  "all-projects",
  "all-workspaces",
  "remote-only",
  "include-heavy",
  "classify-only",
  "unattended",
  "open",
  "all",
  "heavy",
  "no-heavy",
  "no-candle",
  "remote",
  "systemd",
  "keep-stopped",
  "pull-only",
  "reseed",
  "preflight",
  "stop",
  "check",
  "major",
  "help",
  "brief",
  "no-import",
  "force",
  "list",
  "daily",
  "headless",
  "banner",
  "keep",
  "overwrite",
  "yes",
  "runs-only",
  "skip-commit-first",
  "follow-up",
  "report",
  "amend",
  "global",
  "live",
  "no-check",
  "replace-broken",
  "secret-stdin",
  "all-hosts",
  "no-own-push",
  "email",
  "wait",
  "no-wait",
  "remove",
]);

/** Flags every command accepts: `src/cli.ts` reads them before the command runs. */
export const GLOBAL_FLAGS: ReadonlySet<string> = new Set(["json", "help", "stdin", "project"]);

/**
 * Flags that take a value but may stand bare: `snapshot status --hosts` is a
 * switch, `snapshot config push --hosts a,b` and `update --hosts a,b` carry a
 * list. Bare means last, or followed by another flag; the commands that need
 * the list refuse `true` themselves.
 */
const VALUE_OR_BARE_FLAGS: ReadonlySet<string> = new Set(["hosts"]);

/** True for a flag that never takes a value (`--json`), by its name without the dashes. */
export function isBooleanFlag(name: string): boolean {
  return BOOLEAN_FLAGS.has(name);
}

function looksLikeFlag(token: string): boolean {
  return token.startsWith("--") && token.length > 2;
}

/**
 * `known`: the flags the command reads (`Command.flags`). With it, a flag
 * outside it and `GLOBAL_FLAGS` is a UsageError "unknown option --x" at once,
 * which also stops a stray `--bogus` at the end from reading as "needs a
 * value". Without it, any flag name is accepted.
 */
export function parseArgs(argv: string[], known?: readonly string[]): ParsedArgs {
  const accepted = known === undefined ? null : new Set(known);
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  const repeated: Record<string, string[]> = {};
  let flagsEnded = false;

  const setValue = (name: string, value: string): void => {
    flags[name] = value;
    (repeated[name] ??= []).push(value);
  };

  let index = 0;
  while (index < argv.length) {
    const token = argv[index];
    if (token === undefined) break;

    if (!flagsEnded && token === "--") {
      flagsEnded = true;
      index += 1;
      continue;
    }

    if (flagsEnded || !looksLikeFlag(token)) {
      positional.push(token);
      index += 1;
      continue;
    }

    const body = token.slice(2);
    const equalsAt = body.indexOf("=");
    const name = equalsAt >= 0 ? body.slice(0, equalsAt) : body;
    if (accepted !== null && !accepted.has(name) && !GLOBAL_FLAGS.has(name)) throw new UsageError(`unknown option --${name}`);
    if (equalsAt >= 0) {
      setValue(body.slice(0, equalsAt), body.slice(equalsAt + 1));
      index += 1;
      continue;
    }

    if (BOOLEAN_FLAGS.has(body)) {
      flags[body] = true;
      index += 1;
      continue;
    }

    const next = argv[index + 1];
    if (VALUE_OR_BARE_FLAGS.has(body) && (next === undefined || looksLikeFlag(next))) {
      flags[body] = true;
      index += 1;
      continue;
    }
    if (next === undefined) throw new UsageError(`--${body} needs a value`);
    setValue(body, next);
    index += 2;
  }

  return { positional, flags, json: flags.json === true, repeated };
}

/**
 * Reads all of stdin, blocking until EOF. Only called when `--stdin` was
 * given (src/cli.ts checks the parsed flag first), so a command that never
 * asks for stdin never waits on a caller who piped nothing in.
 */
export function readStdin(): string {
  return readFileSync(0, "utf8");
}
