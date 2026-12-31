/**
 * The gate's word rules for a darius command line (0.152.0, docs/concept.md "What the gate does not stop"). The text
 * rules of src/harness/gate.ts read a line with its quotes dropped; these read it as the shell splits it into
 * commands and words, so they see WHERE a word stands and whether the shell builds it:
 *
 *   names a darius command plainly   in a command whose program is darius (the name, a path that ends in
 *                                    `/darius`, or after bun, node, tsx or deno a `cli.ts` that resolves, against the
 *                                    call's cwd, to darius's own entry or another darius checkout's), the command
 *                                    word (the first positional of the CLI's own parser) is a literal `[a-z0-9-]` word
 *                                    that darius knows; the verb of `run`, `ritual`, `collie`, `watch`, `login`,
 *                                    `key` and `v2` is a literal word too. A `$`, a backtick or a `{` there, an unknown word,
 *                                    words the parser refuses, and a darius with no command that `xargs` feeds are
 *                                    a deny. `darius --version`, `-v`, `--help`, `-h` and `--skill` pass, and words
 *                                    the parser refuses pass unless the shell builds one of them
 *   person verb behind indirection   a command whose program word the shell builds (`$D`, `$(command -v darius)`)
 *                                    and whose words name a person's verb pair (`run answer`, `ritual unblock`,
 *                                    `collie on`, `watch set`, `login set`, `key ...`, `candle light`, `email set`)
 *
 * The text inside quotes and inside `$(...)` and backticks is read again as a line of its own, so `bash -c '...'`,
 * `git -c alias.x='!...'` and `--exec '...'` are covered; inside quotes only the two rules about built words apply,
 * so a commit message that starts with "darius" and an unknown word passes. HEURISTICS FOR A MISTAKEN RUN: a run
 * with an interpreter in `may` is held by nothing but `may` outside the box. They only add denies.
 */

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parseArgs } from "../cli/args.ts";
import { LEGACY_VERBS } from "../core/kinds.ts";
import { UsageError } from "../core/model.ts";

/**
 * The commands of src/cli/commands.ts, plus `help`. test/run-verbs-gate.test.ts checks this list against the registry,
 * so a new command must be added here in the same change.
 */
export const DARIUS_COMMANDS: ReadonlySet<string> = new Set([
  "acp",
  "admin",
  "box",
  "candle",
  "collie",
  "console",
  "digest",
  "due",
  "email",
  "finding",
  "harness",
  "help",
  "import",
  "inbox",
  "init",
  "key",
  "link",
  "login",
  "marker",
  "mcp",
  "memory",
  "milestone",
  "onboard",
  "order",
  "pair",
  "policy-check",
  "profile",
  "push",
  "restore",
  "ritual",
  "root",
  "run",
  "run-due",
  "selftest",
  "serve",
  "setup",
  "skill",
  "snapshot",
  "spec",
  "sync",
  "tree",
  "tui",
  "unlink",
  "update",
  "v2",
  "vault",
  "vigil",
  "watch",
  "work",
]);

/** The commands whose verb (the second positional) must be a literal word as well. */
const VERB_COMMANDS: ReadonlySet<string> = new Set(["admin", "run", "ritual", "collie", "watch", "login", "key", "memory", "v2", "vault"]);
/** A literal command or verb word. */
const PLAIN_WORD = /^[a-z][a-z0-9-]*$/u;

/** One word of a command: its text with the quotes removed, and whether the shell builds any of it. */
interface Word {
  text: string;
  isBuilt: boolean;
}

/** What one pass over a line found: its commands as words, and the texts to read again as lines of their own. */
interface Split {
  commands: Word[][];
  inner: string[];
}

/** The text of a substitution and the index of its closing `)`. */
interface Inner {
  text: string;
  end: number;
}

/** The text of a `$(...)` that starts at `from` (just after the `(`), up to its matching `)`, and where it ends. */
function substitution(line: string, from: number): Inner {
  let depth = 1;
  for (let at = from; at < line.length; at += 1) {
    const char = line[at];
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (depth === 0) return { text: line.slice(from, at), end: at };
  }
  return { text: line.slice(from), end: line.length };
}

/** Splits a line as the shell would into commands and words, enough for the word rules. Never throws. */
function splitWords(line: string): Split {
  const commands: Word[][] = [];
  const inner: string[] = [];
  let words: Word[] = [];
  let word: Word | undefined;
  const add = (text: string, isBuilt: boolean): void => {
    word ??= { text: "", isBuilt: false };
    word.text += text;
    if (isBuilt) word.isBuilt = true;
  };
  const endWord = (): void => {
    if (word !== undefined) words.push(word);
    word = undefined;
  };
  const endCommand = (): void => {
    endWord();
    if (words.length > 0) commands.push(words);
    words = [];
  };
  for (let at = 0; at < line.length; at += 1) {
    const char = line[at] ?? "";
    if (char === "\\") {
      add(line[at + 1] ?? "", false);
      at += 1;
      continue;
    }
    if (char === "'") {
      const end = line.indexOf("'", at + 1);
      const text = line.slice(at + 1, end === -1 ? line.length : end);
      inner.push(text.replace(/^!/u, ""));
      add(text, false);
      at = end === -1 ? line.length : end;
      continue;
    }
    if (char === '"') {
      const end = line.indexOf('"', at + 1);
      const text = line.slice(at + 1, end === -1 ? line.length : end);
      inner.push(text.replace(/^!/u, ""));
      add(text, /[$`]/u.test(text));
      at = end === -1 ? line.length : end;
      continue;
    }
    if (char === "$" && line[at + 1] === "(") {
      const found = substitution(line, at + 2);
      inner.push(found.text);
      add(`$(${found.text})`, true);
      at = found.end;
      continue;
    }
    if (char === "`") {
      const end = line.indexOf("`", at + 1);
      const text = line.slice(at + 1, end === -1 ? line.length : end);
      inner.push(text);
      add(`\`${text}\``, true);
      at = end === -1 ? line.length : end;
      continue;
    }
    if (char === "$" || char === "{" || char === "}") {
      add(char, true);
      continue;
    }
    if (/[;&|()<>\n]/u.test(char)) {
      endCommand();
      continue;
    }
    if (/\s/u.test(char)) {
      endWord();
      continue;
    }
    add(char, false);
  }
  endCommand();
  return { commands, inner };
}

/** Wrappers that run the command after them; a value-taking short flag of each takes the next word. */
const WRAPPERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["env", new Set(["-u", "-C", "-S", "--unset", "--chdir", "--split-string"])],
  ["sudo", new Set(["-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-U"])],
  ["doas", new Set(["-u", "-C"])],
  ["nohup", new Set<string>()],
  ["setsid", new Set<string>()],
  ["time", new Set(["-f", "-o"])],
  ["command", new Set<string>()],
  ["builtin", new Set<string>()],
  ["exec", new Set(["-a"])],
  ["eval", new Set<string>()],
  ["nice", new Set(["-n"])],
  ["ionice", new Set(["-c", "-n", "-p"])],
  ["stdbuf", new Set(["-i", "-o", "-e"])],
  ["timeout", new Set(["-s", "-k", "--signal", "--kill-after"])],
  ["xargs", new Set(["-I", "-n", "-d", "-a", "-E", "-L", "-P", "-s", "--max-args", "--arg-file", "--delimiter", "--max-procs", "--replace"])],
]);
/** A shell assignment word: `NAME=value`. */
const ASSIGNMENT_WORD = /^[A-Za-z_][A-Za-z0-9_]*=/u;
/** The runtimes that may run the CLI entry by hand. */
const RUNTIMES: ReadonlySet<string> = new Set(["bun", "node", "tsx", "deno"]);

/** Where the program of a command stands, and whether `xargs` feeds it. */
interface Program {
  at: number;
  isFedByXargs: boolean;
}

/** The program word of a command after its assignments and wrappers, or undefined for a command that is only those. */
function programOf(words: readonly Word[]): Program | undefined {
  let at = 0;
  let isFedByXargs = false;
  for (;;) {
    while (at < words.length && ASSIGNMENT_WORD.test(words[at]?.text ?? "")) at += 1;
    const head = words[at];
    if (head === undefined) return undefined;
    const name = head.text.slice(head.text.lastIndexOf("/") + 1);
    const flags = WRAPPERS.get(name);
    if (flags === undefined || head.isBuilt) return { at, isFedByXargs };
    if (name === "xargs") isFedByXargs = true;
    at += 1;
    if (name === "timeout") {
      while (at < words.length && (words[at]?.text ?? "").startsWith("-")) at += flags.has(words[at]?.text ?? "") ? 2 : 1;
      at += 1;
      continue;
    }
    while (at < words.length && (words[at]?.text ?? "").startsWith("-")) at += flags.has(words[at]?.text ?? "") ? 2 : 1;
  }
}

/** True when the word names the darius CLI: `darius`, a path that ends in `/darius`. */
function isDariusWord(word: Word): boolean {
  return !word.isBuilt && (word.text === "darius" || word.text.endsWith("/darius"));
}

/** darius's own CLI entry, the file next to the gate's module tree, with its links resolved. */
const OWN_ENTRY = ((): string | undefined => {
  try {
    return realpathSync(fileURLToPath(new URL("../cli.ts", import.meta.url)));
  } catch {
    return undefined;
  }
})();

/**
 * True when `path`, resolved against the call's cwd, is a darius CLI entry: darius's own `src/cli.ts`, or the
 * `src/cli.ts` of another darius checkout (its root's package.json names `darius`). Another project's
 * `tools/src/cli.ts` or `packages/x/src/cli.ts` is not. A relative path with no cwd is not.
 */
function isDariusEntry(path: string, cwd: string | undefined): boolean {
  if (!path.endsWith("cli.ts")) return false;
  if (!path.startsWith("/") && cwd === undefined) return false;
  try {
    const file = realpathSync(resolve(cwd ?? "/", path));
    if (file === OWN_ENTRY) return true;
    const manifest = join(dirname(file), "..", "package.json");
    if (!file.endsWith("/src/cli.ts") || !existsSync(manifest)) return false;
    return /"name"\s*:\s*"darius"/u.test(readFileSync(manifest, "utf8"));
  } catch {
    return false;
  }
}

/** Where darius's own words start in the command, or undefined when its program is not darius. */
function dariusArgsAt(words: readonly Word[], program: Program, cwd: string | undefined): number | undefined {
  const head = words[program.at];
  if (head === undefined) return undefined;
  if (isDariusWord(head)) return program.at + 1;
  if (head.isBuilt || !RUNTIMES.has(head.text.slice(head.text.lastIndexOf("/") + 1))) return undefined;
  for (let at = program.at + 1; at < words.length; at += 1) {
    const entry = words[at];
    if (entry === undefined || entry.isBuilt) return undefined;
    if (!entry.text.startsWith("-")) return isDariusEntry(entry.text, cwd) ? at + 1 : undefined;
  }
  return undefined;
}

/** The positionals of darius's words by the CLI's own parser, as words, or undefined when the parser refuses them. */
function positionals(words: readonly Word[]): Word[] | undefined {
  try {
    const parsed = parseArgs(words.map((entry) => entry.text));
    const left = [...words];
    return parsed.positional.map((text) => {
      const index = left.findIndex((entry) => entry.text === text);
      const found = index === -1 ? { text, isBuilt: false } : (left.splice(index, 1)[0] ?? { text, isBuilt: false });
      return found;
    });
  } catch (error) {
    if (error instanceof UsageError) return undefined;
    throw error;
  }
}

/** Why one darius command does not name its command plainly, or undefined when it does. */
function plainCommandProblem(words: readonly Word[], program: Program, context: { isInner: boolean; cwd: string | undefined }): string | undefined {
  const { isInner } = context;
  const start = dariusArgsAt(words, program, context.cwd);
  if (start === undefined) return undefined;
  const args = words.slice(start);
  if (args.some((entry) => entry.text === "--help" || entry.text === "-h") && !args.some((entry) => entry.text === "--")) {
    if (!args.some((entry) => entry.isBuilt)) return undefined;
  }
  // `darius --version`, `-v`, `--help`, `-h`, `--skill`: the CLI answers these before any command (src/cli.ts).
  if (["--version", "-v", "--help", "-h", "--skill"].includes(args[0]?.text ?? "")) return undefined;
  const found = positionals(args);
  // Words the parser refuses run nothing; only a word the shell builds there could make them run something.
  if (found === undefined) return args.some((entry) => entry.isBuilt) ? "the shell builds words the CLI's parser would refuse" : undefined;
  const [command, verb] = found;
  if (command === undefined) return program.isFedByXargs ? "xargs would feed it its command" : undefined;
  if (command.isBuilt || !PLAIN_WORD.test(command.text)) return "the shell builds its command word";
  if (!DARIUS_COMMANDS.has(command.text) && !LEGACY_VERBS.has(command.text) && !isInner) return `'${command.text.slice(0, 40)}' is no darius command`;
  if (verb !== undefined && VERB_COMMANDS.has(command.text) && (verb.isBuilt || !PLAIN_WORD.test(verb.text))) return `the shell builds the verb of darius ${command.text}`;
  return undefined;
}

/** The person-only word pairs of the gate's rules, read after a program word the shell builds. */
const PERSON_PAIR =
  /(?:^|\s)(?:run\s+(?:answer|resume|ack|ack-earlier|now|start|follow-up)|ritual\s+unblock|collie\s+(?:on|off|unset|cards)|watch\s+(?:set|unset)|login\s+(?:set|unset)|key\s+\S+|candle\s+(?:light|answer|accept|blow-out|relight)|email\s+(?:set|test)|v2\s+push-tracker|mcp)(?=\s|$)/u;

/** True when the command's program word is built by the shell and its words name a person's verb pair. */
function hidesPersonVerb(words: readonly Word[], program: Program): boolean {
  const head = words[program.at];
  if (head === undefined || !head.isBuilt) return false;
  return PERSON_PAIR.test(words.slice(program.at + 1).map((entry) => entry.text).join(" "));
}

/** How deep quoted and substituted text is read again. */
const MAX_DEPTH = 4;

function wordProblem(line: string, depth: number, cwd: string | undefined): string | undefined {
  const { commands, inner } = splitWords(line);
  for (const words of commands) {
    const program = programOf(words);
    if (program === undefined) continue;
    const problem = plainCommandProblem(words, program, { isInner: depth > 0, cwd });
    if (problem !== undefined) return `a run names a darius command plainly: ${problem}`;
    if (hidesPersonVerb(words, program)) return "a run names darius by its name: the program word is built by the shell, and the words name a person's verb";
  }
  if (depth >= MAX_DEPTH) return undefined;
  for (const text of inner) {
    const problem = wordProblem(text, depth + 1, cwd);
    if (problem !== undefined) return problem;
  }
  return undefined;
}

/**
 * Why the line breaks a word rule (the header of this file), or undefined. The line is read as written and again
 * with the shell's expansions made (`expand`, src/harness/gate.ts expandShell).
 */
export function dariusWordProblem(command: string, context: { expand: (line: string) => string; cwd: string | undefined }): string | undefined {
  return wordProblem(command, 0, context.cwd) ?? wordProblem(context.expand(command), 0, context.cwd);
}

/** The socket folder of the Collie agent and a cgroup's process list: a run has no business with either. */
const AGENT_PATH_WORD = /darius-collie|cgroup\.procs/u;

/** True when the line names the Collie agent's socket folder or a cgroup's `cgroup.procs`. */
export function namesAgentPath(command: string): boolean {
  return AGENT_PATH_WORD.test(command);
}
