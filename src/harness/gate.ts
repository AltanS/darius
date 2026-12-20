/**
 * The gate: the one place that decides whether an unattended run may make a
 * tool call (docs/concept.md, "Harnesses, profiles and surfaces" > "One gate,
 * thin shims"). `darius policy-check` feeds it one neutral ToolCall per hook
 * call, whatever the harness.
 *
 * Two scopes, set per run in policy.json as `gate`:
 *
 *   shell  (default) the harness's own allowlist enforces `may`, so the gate
 *          checks shell calls for `hold` and the report-mode write verbs and
 *          leaves every other tool to the allowlist, but for the secret path
 *          check of read tools, which runs first in both scopes (0.114.0).
 *   full   the harness's permission system is off or cannot express the
 *          policy, so the gate enforces all of it: `may` for shell and other
 *          tools, `hold`, the write verbs, and a decision per ToolClass.
 *
 * The gate never second-guesses an allowlist that is on: two matchers that
 * disagree about one command would hold runs that pass today.
 *
 * A decision is allow, deny or hold. `hold` is for what needs a person: a
 * `hold` pattern, a report-mode write verb, any call after the run is held.
 * A policy with `on_hold: "deny"` (0.66.0) turns a `hold` pattern match and
 * a report-mode write verb into a deny that names the rule: the call is
 * refused, the run goes on, and the model records the command as a
 * needs-decision item. Then no gate verdict holds a run that is not held
 * yet; only the run's own `darius run hold` does.
 * The run is then held and the model must stop. A match only inside quoted
 * text is a deny instead (holdView, 0.64.0). `deny` is for a call the
 * policy does not allow (outside `may`, a file write, a subagent): the model
 * is told why and goes on within the policy, as it does when a native
 * allowlist refuses a call. Holding on those would end a run on its first
 * stray `ls` (architect review, 2026-09-28).
 *
 * The gate is no boundary against a hostile run: a run is the operator's own
 * Unix user (docs/concept.md, "What the gate does not stop"). The path rule
 * for read tools is exact within the gate. The text rules for shell commands
 * only stop a confused run.
 */

import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

import { OLD_HARNESS_ENV_PATH } from "../core/box-inside.ts";
import { loadConfigIfPresent } from "../core/config.ts";
import { PROVIDERS } from "../core/key-providers.ts";
import { UsageError } from "../core/model.ts";
import type { Policy } from "../core/model.ts";
import { claudeDir, configDir } from "../core/paths.ts";
import { parseArgs } from "../cli/args.ts";
import { dariusWordProblem, namesAgentPath } from "./gate-words.ts";
import type { ToolCall } from "./contract.ts";

/** What `policy.json` holds; `darius policy-check` reads it back. */
export interface RunPolicy {
  v: 1;
  project: string;
  ritual: string;
  run: string;
  mode: Policy["mode"];
  may: string[];
  hold: string[];
  /** Absent means "shell". */
  gate?: GateScope;
  /** "deny" (0.66.0): a hold-list match denies the call instead of holding the run. Absent means "stop". */
  on_hold?: "deny";
  /** "required": `run complete --outcome complete` needs a valid darius-result block (src/core/result.ts). */
  result?: "required";
  /**
   * Command lines an operator approved for this run (`darius run follow-up`,
   * 0.46.0). Each passes the gate as written (isGranted). Empty for every
   * other run.
   */
  grants: string[];
  /** The run this one follows up, when it is a follow-up. */
  follow_up_of?: string;
  /**
   * The run's working dir (0.47.1), written with the grants. A granted
   * line passes only when the hook payload's cwd is this dir: the line was
   * approved for one checkout, and a `cd` must not move it elsewhere.
   */
  cwd?: string;
  /**
   * The order's worktree (0.155.0), an absolute real path. darius sets it only
   * for a run of an order (src/runner/orders.ts): a write tool may then write
   * a file strictly inside it (isInWriteRoot). The run cannot change it:
   * policy.json is in the run dir, read-only in the box.
   */
  write_root?: string;
}

export type GateScope = "shell" | "full";

/**
 * Write verbs `report` mode denies on top of the policy's `hold` list. Short
 * and explicit on purpose: the allowlist is the hard gate in `shell` scope,
 * this is the second layer.
 */
export const REPORT_MODE_WRITE_VERBS: readonly string[] = [
  String.raw`\bgit\b.*\s(commit|push)\b`,
  String.raw`(^|[\s;&|(])rm\s`,
  String.raw`\bdeploy\b`,
  String.raw`\btrellis\b`,
  String.raw`\bcurl\b.*\s(-X\s*|--request[\s=]+)(POST|PUT|DELETE|PATCH)\b`,
  String.raw`\bpnpm\s+cli\b.*\s--confirm\b`,
];

/** True when `may` lets the run start subagents (0.21.0): it names the subagent tool, `Agent`. */
export function allowsSubagents(may: readonly string[]): boolean {
  return may.includes("Agent");
}

/**
 * Tells whether an absolute path is the darius binary the hook itself runs
 * (0.66.0). policy-check passes one that compares resolved paths; without
 * one, only the bare word `darius` names the binary.
 */
export type DariusBinCheck = (path: string) => boolean;

/** The program, the verb, the run id and the rest of a protocol line. The rest starts with a blank. */
const PROTOCOL_START = /^\s*(\S+)\s+run\s+(hold|complete)\s+(\S+)(\s.*)$/u;
/** An absolute path to a file named `darius`, as one plain word. */
const DARIUS_PATH = /^\/(?:[\w.+,@%:=-]+\/)*darius$/u;

/**
 * True when `text` is plain arguments: no shell operator, no substitution,
 * no newline outside quotes (0.66.0). Inside single quotes anything but a
 * newline is text. Inside double quotes `( ) ; & | < >` are text, but `$`
 * and a backtick expand, so they are refused unless escaped. An unclosed
 * quote or a trailing backslash is refused.
 */
function plainArguments(text: string): boolean {
  let quote: "'" | '"' | undefined;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] ?? "";
    if (ch === "\n") return false;
    if (quote === "'") {
      if (ch === "'") quote = undefined;
      continue;
    }
    if (ch === "\\") {
      const next = text[i + 1] ?? "";
      if (next === "" || next === "\n") return false;
      i += 1;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = undefined;
      else if (ch === "$" || ch === "`") return false;
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    else if (/[;&|`$()<>]/u.test(ch)) return false;
  }
  return quote === undefined;
}

/**
 * The verb when `line` is `darius run hold|complete <run> ...` of THIS run
 * with plain arguments (plainArguments), else undefined. The program is the
 * word `darius`, or an absolute path whose last part is `darius` and that
 * `isDariusBin` accepts.
 */
function protocolHead(line: string, run: string, isDariusBin: DariusBinCheck): string | undefined {
  const match = PROTOCOL_START.exec(line);
  if (match === null || match[3] !== run || !plainArguments(match[4] ?? "")) return undefined;
  const program = match[1] ?? "";
  if (program !== "darius" && !(DARIUS_PATH.test(program) && !program.split("/").includes("..") && isDariusBin(program))) return undefined;
  return match[2];
}

/**
 * A quoted heredoc at the end of a `run complete` line: the head, the quote
 * around the delimiter, the delimiter. Only `<<'X'` and `<<"X"`: the shell
 * expands nothing in their body. An unquoted delimiter is never the
 * protocol: bash joins a backslash and a newline in that body, so a body
 * line `EO\` and a line `F` end it early, and `$\` before a newline and
 * `(` still runs a command.
 */
const HEREDOC_HEAD = /^(.*)<<-?[ \t]*(['"])(\w+)\2\s*$/u;

/**
 * True for `darius run hold|complete <run> ...` of THIS run with plain
 * arguments, optionally feeding findings through a heredoc that ends the
 * command (protocolVerb).
 */
export function isProtocolCommand(command: string, run: string, isDariusBin: DariusBinCheck = () => false): boolean {
  return protocolVerb(command, run, isDariusBin) !== undefined;
}

/**
 * A leading `cd <dir> &&` (0.64.1). Models often write it before the
 * protocol; it changes nothing the protocol does. The dir is one plain word
 * or one single-quoted word, so no operator or substitution can hide in it.
 */
const CD_PREFIX = /^\s*cd\s+(?:'[^'\n]*'|[^\s;&|`$()<>'"\\]+)\s*&&\s*/u;

/**
 * `hold` or `complete` when the command is the protocol of THIS run, else
 * undefined. One line (protocolHead), or `run complete` with a quoted
 * heredoc (HEREDOC_HEAD) whose body ends at its first delimiter line, which
 * must be the last line (0.66.0). A delimiter line is matched after a trim:
 * that finds every line bash ends the body at, and maybe an earlier one, so
 * the rule that it must be the last line never lets a line after the body
 * through.
 */
function protocolVerb(command: string, run: string, isDariusBin: DariusBinCheck): string | undefined {
  const lines = command.replace(/\n+$/u, "").split("\n");
  const first = (lines[0] ?? "").replace(CD_PREFIX, "");
  if (lines.length === 1) return protocolHead(first, run, isDariusBin);
  const heredoc = HEREDOC_HEAD.exec(first);
  if (heredoc === null) return undefined;
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === heredoc[3]);
  if (end !== lines.length - 1) return undefined;
  const verb = protocolHead(heredoc[1] ?? "", run, isDariusBin);
  return verb === "complete" ? verb : undefined;
}

/**
 * Why a `run complete` heredoc of THIS run is not the protocol, when only its
 * end is wrong: no delimiter line, or lines after it (the shell runs them).
 * Undefined for anything else, which gets the usual verdict. Seen on a real
 * run (0.136.2): the model pasted a code fence and tool-call markup after the
 * delimiter, and the generic deny told it to quote the delimiter it had quoted.
 */
function heredocEndProblem(command: string, run: string, isDariusBin: DariusBinCheck): string | undefined {
  const lines = command.replace(/\n+$/u, "").split("\n");
  const first = (lines[0] ?? "").replace(CD_PREFIX, "");
  const heredoc = lines.length > 1 ? HEREDOC_HEAD.exec(first) : null;
  if (heredoc === null || protocolHead(heredoc[1] ?? "", run, isDariusBin) !== "complete") return undefined;
  const delimiter = heredoc[3] ?? "";
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === delimiter);
  if (end === -1) return `the heredoc has no closing ${delimiter} line; end the findings with a line that is only ${delimiter}`;
  const after = lines.length - 1 - end;
  return `the heredoc ends at the line ${delimiter}, but ${String(after)} more line(s) follow it, which the shell would run as commands. Make the ${delimiter} line the last line of the command, with nothing after it, and run it again`;
}

// --- `may` rules ---------------------------------------------------------------------

/**
 * What `*` matches in a shell rule: anything but a shell operator. So
 * `Bash(pnpm cli fc *)` never matches `pnpm cli fc x; rm -rf ~`. A rule that
 * needs an operator spells it out: `Bash(cd tools && pnpm cli fc *)`.
 */
const STAR = "(?:[^;&|\\n`<>$]|\\$(?!\\())*";

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
}

/**
 * A rule body as an anchored regex source, `star` standing for `*`. The
 * legacy `prefix:*` form is the prefix alone, or the prefix and arguments.
 * So is one program word and ` *` (`prog *`, 0.66.0): it also allows the bare
 * `prog`, as `prog:*` does. A rule with more words (`pnpm cli *`) does not
 * change.
 */
function ruleSource(pattern: string, star: string): string {
  const legacy = pattern.endsWith(":*");
  const bare = !legacy && /^[^\s*]+ \*$/u.test(pattern);
  const body = legacy || bare ? pattern.slice(0, -2) : pattern;
  const source = body.split("*").map(escapeRegex).join(star);
  // [ \t], not \s: a newline is a second command (0.66.0).
  if (legacy) return `^${source}(?:[ \\t]${star})?$`;
  return bare ? `^${source}(?: ${star})?$` : `^${source}$`;
}

/** A Claude permission rule body (`git status`, `pnpm cli *`, `npm run test:*`) as an anchored regex. */
export function shellRuleRegex(pattern: string): RegExp {
  return new RegExp(ruleSource(pattern, STAR), "u");
}

const SHELL_RULE = /^Bash(?:\((.*)\))?$/su;

function ruleAllows(command: string, may: readonly string[]): boolean {
  return may.some((rule) => {
    const match = SHELL_RULE.exec(rule);
    if (match === null) return false;
    const pattern = match[1];
    if (pattern === undefined) return true;
    return shellRuleRegex(pattern).test(command);
  });
}

/** Where an output redirection may write: a file under /tmp, or /dev/null. */
const REDIRECT_TARGET = /^(?:\/dev\/null|\/tmp\/[\w.,+=@%:/-]+)$/u;

/**
 * True for a scratch file: an absolute path under /tmp with no `..` step
 * (0.23.0). A run may write there with a redirection or a write tool; it
 * changes nothing in a repo or a product.
 */
export function isScratchPath(path: string): boolean {
  return path.startsWith("/tmp/") && path.length > "/tmp/".length && !path.split("/").includes("..") && !path.includes("\0");
}
/** The names a write tool never writes below a write root, as a path segment: the box keeps them read-only too. */
const WRITE_ROOT_GUARDS: ReadonlySet<string> = new Set([".git", ".claude", ".darius.toml", ".mcp.json"]);

/**
 * True when a write tool's `path` lies strictly inside the order's worktree
 * `root` (0.155.0): made absolute against the call's `cwd`, with no `..`
 * step, no NUL, and no `.git`, `.claude`, `.darius.toml` or `.mcp.json`
 * segment below the root. A relative path without a cwd is never inside.
 */
export function isInWriteRoot(path: string, at: { root: string; cwd?: string | undefined }): boolean {
  const { root, cwd } = at;
  if (!isAbsolute(root) || path === "" || path.includes("\0")) return false;
  if (path.split("/").includes("..")) return false;
  if (!isAbsolute(path) && (cwd === undefined || !isAbsolute(cwd) || cwd.split("/").includes(".."))) return false;
  const full = resolve(cwd ?? "/", path);
  const top = resolve(root);
  if (!full.startsWith(`${top}/`)) return false;
  return full.slice(top.length + 1).split("/").every((segment) => segment !== "" && !WRITE_ROOT_GUARDS.has(segment));
}
/** Where a redirection target ends. */
const TARGET_END = /[\s;&|<>()]/u;

type Scan = { parts: string[] } | { refused: string };
type Redirect = { part: string; end: number } | { refused: string };

/**
 * Reads the output redirection that starts at `line[at]` (`>`, `>>`, `&>`,
 * `N>`, `N>&M`). `part` is the command text so far; digits that form a word
 * of their own right before the `>` are its file descriptor and leave it.
 * Returns the part without the redirection and the index after it.
 */
function readRedirect(line: string, at: number, part: string): Redirect {
  const both = line[at] === "&";
  const fd = both ? null : /(?:^|\s)(\d+)$/u.exec(part);
  const before = fd === null ? part : part.slice(0, part.length - (fd[1] ?? "").length);
  let i = both ? at + 2 : at + 1;
  const append = line[i] === ">";
  if (append) i += 1;
  if (line[i] === "&") {
    const digits = /^\d+/u.exec(line.slice(i + 1))?.[0] ?? "";
    const after = line[i + 1 + digits.length] ?? "";
    if (both || append || digits === "" || (after !== "" && !TARGET_END.test(after))) {
      return { refused: "an output redirection darius cannot check; use > /tmp/<file>, 2> /tmp/<file> or 2>&1" };
    }
    return { part: before, end: i + 1 + digits.length };
  }
  while (line[i] === " " || line[i] === "\t") i += 1;
  let end = i;
  while (end < line.length && !TARGET_END.test(line[end] ?? "")) end += 1;
  const target = line.slice(i, end);
  if (!REDIRECT_TARGET.test(target) || target.split("/").includes("..")) {
    return { refused: `an output redirection to "${clip(target)}"; output may go only to a file under /tmp or to /dev/null` };
  }
  return { part: before, end };
}

/**
 * Splits a shell line into the commands it runs, reading quotes the way the
 * shell does: an operator inside quotes is plain text. An output redirection
 * to a file under /tmp or to /dev/null, or from one descriptor to another
 * (`2>&1`), leaves its command (0.18.1). Anything whose meaning a split
 * cannot keep is refused with the reason: command substitution (`$(`,
 * backticks, also inside double quotes), any other redirection, a lone `&`
 * (background), a subshell parenthesis, a trailing backslash, an unclosed
 * quote, an empty command.
 */
function scanShell(line: string): Scan {
  const parts: string[] = [];
  let part = "";
  let quote: "'" | '"' | undefined;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i] ?? "";
    const next = line[i + 1] ?? "";
    if (quote === "'") {
      if (ch === "'") quote = undefined;
      part += ch;
      continue;
    }
    if (ch === "\\") {
      if (next === "" || next === "\n") return { refused: "a trailing backslash" };
      part += ch + next;
      i += 1;
      continue;
    }
    if (ch === "`" || (ch === "$" && next === "(")) {
      return { refused: "command substitution ($(...) or backticks); run the inner command on its own first" };
    }
    if (quote === '"') {
      if (ch === '"') quote = undefined;
      part += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      part += ch;
      continue;
    }
    if (ch === ">" || (ch === "&" && next === ">")) {
      const redirect = readRedirect(line, i, part);
      if ("refused" in redirect) return redirect;
      part = `${redirect.part} `;
      i = redirect.end - 1;
      continue;
    }
    if (ch === "<") {
      return { refused: "an input redirection (< or <<); pass the file as an argument. For darius run complete --findings-stdin, quote the heredoc delimiter: <<'FINDINGS'" };
    }
    if (ch === "(" || ch === ")") return { refused: "a subshell parenthesis" };
    const operator = ch === "&" && next === "&" ? 2 : ch === "|" && next === "|" ? 2 : ch === "|" || ch === ";" || ch === "\n" ? 1 : 0;
    if (ch === "&" && operator === 0) return { refused: "a background job (a lone &)" };
    if (operator === 0) {
      part += ch;
      continue;
    }
    parts.push(part.trim());
    part = "";
    i += operator - 1;
  }
  if (quote !== undefined) return { refused: "an unclosed quote" };
  parts.push(part.trim());
  return parts.some((command) => command === "") ? { refused: "an empty command" } : { parts };
}

/** The commands of a shell line (scanShell), or null when the split cannot keep its meaning. */
export function splitShell(line: string): string[] | null {
  const scan = scanShell(line);
  return "parts" in scan ? scan.parts : null;
}

/** One command, already free of unquoted operators: `*` may match anything here, quotes included. */
function ruleAllowsCommand(command: string, may: readonly string[]): boolean {
  return may.some((rule) => {
    const match = SHELL_RULE.exec(rule);
    if (match === null) return false;
    const pattern = match[1];
    if (pattern === undefined) return true;
    return new RegExp(ruleSource(pattern, "[\\s\\S]*"), "u").test(command);
  });
}

/**
 * One leading shell assignment: a POSIX name, `=`, then a value made of
 * single-quoted text, double-quoted text, escaped characters and plain word
 * characters. Command substitution never reaches here: scanShell refuses it
 * on the whole line first. A `$VAR` in the value is the shell's business.
 */
const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)=((?:'[^']*'|"(?:[^"\\]|\\[\s\S])*"|\\[\s\S]|[^\s'"\\])*)(?:\s+|$)/u;

/**
 * Names whose value changes which program a later command runs or which
 * config it reads (a search path, a preload, a shell hook, a home or config
 * directory, a tool's own settings). An assignment to one of them never
 * passes on its own; the part then needs a rule that matches it whole, as
 * before 0.42.3.
 */
const STEERING_NAME =
  /^(?:PATH|IFS|ENV|BASH_ENV|CDPATH|FPATH|PROMPT_COMMAND|PS4|SHELLOPTS|BASHOPTS|GLOBIGNORE|HOME|TMPDIR|EDITOR|VISUAL|PAGER|LESSOPEN|LESSCLOSE|CURL_HOME|WGETRC|NODE_OPTIONS|NODE_PATH|LD_\w*|DYLD_\w*|XDG_\w*|GIT_\w*|SSH_\w*|PYTHON\w*|PERL\w*|RUBY\w*|BUN_\w*|NPM_\w*|npm_\w*|DARIUS_\w*)$/u;

/** The names a command's leading assignments set, and the command after them. */
export interface Assignments {
  names: string[];
  rest: string;
}

/** The leading assignments of one split command, and the command after them ("" for a bare assignment). */
export function stripAssignments(command: string): Assignments {
  const names: string[] = [];
  let rest = command;
  for (let match = ASSIGNMENT.exec(rest); match !== null && match[0] !== ""; match = ASSIGNMENT.exec(rest)) {
    names.push(match[1] ?? "");
    rest = rest.slice(match[0].length);
  }
  return { names, rest };
}

/**
 * Why `may` refuses one split command, or undefined. A bare assignment
 * (`UA="..."`) runs nothing and needs no rule; an assignment prefix
 * (`X=1 cmd`) leaves the rules to the command after it (0.42.3). An
 * assignment to a STEERING_NAME is not stripped.
 */
function partRefusal(part: string, may: readonly string[]): string | undefined {
  if (ruleAllowsCommand(part, may)) return undefined;
  const { names, rest } = stripAssignments(part);
  const steering = names.find((name) => STEERING_NAME.test(name));
  if (steering !== undefined) return `no may rule allows "${clip(part)}" (an assignment to ${steering} changes what commands run)`;
  if (rest === "" || (names.length > 0 && ruleAllowsCommand(rest, may))) return undefined;
  return `no may rule allows "${clip(part)}"`;
}

/**
 * Why `may` refuses the line, or undefined when it allows it: one rule
 * matches it whole (`*` never crossing an operator), or the shell split of
 * the line (scanShell) gives commands that each match a rule. Inside one
 * split command `*` may match quoted text with operators in it, because the
 * shell passes that as an argument and never runs it. A bare assignment
 * passes and an assignment prefix leaves its command (partRefusal). The
 * reason goes to the model, so it names the construct or the command that
 * failed.
 */
export function mayRefusal(command: string, may: readonly string[]): string | undefined {
  const trimmed = command.trim();
  if (ruleAllows(trimmed, may)) return undefined;
  const scan = scanShell(trimmed);
  if ("refused" in scan) return `the line has ${scan.refused}`;
  for (const part of scan.parts) {
    const refused = partRefusal(part, may);
    if (refused !== undefined) return refused;
  }
  return undefined;
}

/** True when `may` allows the line (mayRefusal). */
export function mayAllowsShell(command: string, may: readonly string[]): boolean {
  return mayRefusal(command, may) === undefined;
}

// --- grants ----------------------------------------------------------------------------

/** The longest granted line, in characters. */
export const GRANT_MAX = 300;

/** Shell words that expand outside quotes: a glob, a brace list, a home dir. */
const EXPANDING = new Set(["*", "?", "[", "]", "{", "}", "~"]);

/**
 * A command line with the spaces and tabs outside quotes collapsed to one
 * space, trimmed. Quoted text stays as it is: there the spaces are part of
 * an argument. A newline is never collapsed: the shell runs it as a second
 * command.
 */
export function normalizeGrant(line: string): string {
  let out = "";
  let quote: "'" | '"' | undefined;
  let gap = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i] ?? "";
    if (quote === undefined && (ch === " " || ch === "\t")) {
      gap = true;
      continue;
    }
    if (gap && out !== "") out += " ";
    gap = false;
    out += ch;
    if (ch === "\\" && quote !== "'") {
      out += line[i + 1] ?? "";
      i += 1;
    } else if (quote === undefined && (ch === "'" || ch === '"')) quote = ch;
    else if (quote === ch) quote = undefined;
  }
  return out;
}

/** The first shell word outside quotes that expands (EXPANDING), or undefined. */
function unquotedExpansion(line: string): string | undefined {
  let quote: "'" | '"' | undefined;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i] ?? "";
    if (quote === undefined && ch === "\\") i += 1;
    else if (quote === undefined && (ch === "'" || ch === '"')) quote = ch;
    else if (quote === ch) quote = undefined;
    else if (quote === undefined && EXPANDING.has(ch)) return ch;
  }
  return undefined;
}

/** True for a control character other than a tab, which counts as a space. */
function hasControl(line: string): boolean {
  for (const char of line) {
    const code = char.codePointAt(0) ?? 0;
    if (char === "\t") continue;
    if (code < 0x20 || (code >= 0x7f && code < 0xa0)) return true;
  }
  return false;
}

/**
 * Programs that run code the operator did not read: a shell, a script
 * loader, or a wrapper that runs the command it is given. A grant names the
 * command itself instead. `pnpm`, `node` and the like stay grantable: their
 * line names what they run.
 */
const LOADERS: ReadonlySet<string> = new Set(["bash", "sh", "zsh", "dash", "fish", "eval", "source", ".", "exec", "env", "xargs", "nohup", "setsid", "sudo", "time", "command", "builtin"]);

/** The program word of a line after its assignments, unquoted, without its dir. */
function programWord(line: string): string {
  const first = stripAssignments(line).rest.trim().split(/\s+/u)[0] ?? "";
  const bare = first.replaceAll(/["'\\]/gu, "");
  return bare.slice(bare.lastIndexOf("/") + 1);
}

/**
 * Why `line` cannot be a granted command, or undefined when it can. A grant
 * is one plain command, so what the operator read is what runs: one line of
 * at most GRANT_MAX characters, one part in the shell split (no &&, ||, ;,
 * |), no redirection, no substitution, no $ at all, no glob, brace or ~
 * outside quotes, no assignment that steers which program runs, and no
 * shell or loader as the program (LOADERS). A command
 * that needs another dir names it with a flag (`pnpm -C tools ...`).
 */
export function grantRefusal(line: string): string | undefined {
  const trimmed = line.trim();
  if (trimmed === "") return "an empty command";
  const length = [...trimmed].length;
  if (length > GRANT_MAX) return `at most ${String(GRANT_MAX)} characters, got ${String(length)}`;
  if (hasControl(trimmed)) return "a newline or another control character; give one command on one line";
  if (trimmed.includes("$")) return "a $ (a variable or a substitution); write the value out";
  const scan = scanShell(trimmed);
  if ("refused" in scan) return scan.refused;
  if (scan.parts.length !== 1) return "more than one command (&&, ||, ; or |); give each command on its own, and a dir with a flag such as -C, not cd";
  if (normalizeGrant(scan.parts[0] ?? "") !== normalizeGrant(trimmed)) return "an output redirection; a granted command writes no file";
  const expansion = unquotedExpansion(trimmed);
  if (expansion !== undefined) return `a ${expansion} outside quotes; the shell would expand it`;
  const steering = stripAssignments(trimmed).names.find((name) => STEERING_NAME.test(name));
  if (steering !== undefined) return `an assignment to ${steering}, which changes what commands run`;
  const program = programWord(trimmed);
  if (LOADERS.has(program)) return `${/^[aeiou]/u.test(program) ? "an" : "a"} ${program} line runs code the operator does not see; grant the command itself`;
  return undefined;
}

/**
 * True when the main session runs a line an operator granted: the line is
 * one plain command (grantRefusal), the session's dir is the run's dir
 * (policy.cwd, 0.47.1), and the line equals a grant once both are
 * normalized (normalizeGrant). A line that holds a grant as one part of a
 * chain is not granted. A subagent never gets a grant: the operator
 * approved what the session they started runs, and the hook tells the two
 * apart by the payload's agent id (src/harness/claude.ts).
 */
function isGranted(command: string, policy: RunPolicy, call: { agentId?: string | undefined; cwd?: string | undefined }): boolean {
  const { grants } = policy;
  if (grants.length === 0 || call.agentId !== undefined) return false;
  // 0.47.1: only in the run's working dir. No cwd on either side: no grant.
  if (policy.cwd === undefined || call.cwd === undefined || call.cwd !== policy.cwd) return false;
  if (grantRefusal(command) !== undefined) return false;
  const line = normalizeGrant(command.trim());
  return grants.some((grant) => normalizeGrant(grant.trim()) === line);
}

// --- follow-up from inside a run --------------------------------------------------------

/**
 * True when the line starts a follow-up run (`darius run follow-up ...`)
 * anywhere in it, under any prefix: `env -u DARIUS_RUN`, `FOO=1`, `sudo`,
 * `nohup`, `setsid`, a path to the binary, `bash -c "..."`. Quotes and
 * backslashes are dropped first, so `"run" follow-up` counts too. Broad on
 * purpose: a run must never grant itself lines, and a false match is only
 * a deny, never a hold. The CLI refuses inside a run as well (DARIUS_RUN),
 * but `env -u` clears that, so the gate is the second wall (0.47.1).
 */
export function startsFollowUp(command: string): boolean {
  return allReadings(command).some((plain) => /\brun follow-up\b/u.test(plain));
}

/** The verbs that write a candle. A run reports a candle in its result block, and a person settles it. */
const CANDLE_WRITE_VERBS: ReadonlySet<string> = new Set(["light", "answer", "accept", "blow-out", "relight"]);
/** The word `candle`, not `candle-index.ts`. */
const CANDLE_WORD = /\bcandle(?=[ ;&|()`<>]|$)/gu;
/** What ends one command on a plain line. A line break is a blank by then, and the next `candle` word is judged on its own. */
const SHELL_BREAK = /[;&|()`<>]/u;
/** A read: a read verb right after `candle`, after only the global flags a read takes. */
const CANDLE_READ = /^(?:--json |--project[= ]\S+ )*(?:list|show|--help|-h)(?: |$)/u;
/** `darius` and its flags right before the word, under any path, or the CLI entry run by hand. */
const DARIUS_BEFORE = /\b(?:darius|cli\.ts)(?: --?\S+(?: [^- ]\S*)?)* $/u;

/**
 * True when the line may write a candle (`darius candle light|answer|accept|blow-out|relight`),
 * under any prefix, as startsFollowUp reads a line. A read passes only in its
 * plain form. After `darius`, anything else after `candle` is denied too, so a
 * verb from a variable, a substitution or xargs cannot pass. After another
 * program a write verb must be named, so `grep candle src` passes. Broad on
 * purpose: a false match is only a deny. The CLI refuses inside a run as well
 * (DARIUS_RUN), and the gate is the second wall (0.107.0).
 */
export function writesCandle(command: string): boolean {
  return allReadings(command).some((plain) => writesCandleIn(plain));
}

function writesCandleIn(plain: string): boolean {
  for (const match of plain.matchAll(CANDLE_WORD)) {
    const words = (plain.slice(match.index + "candle".length).split(SHELL_BREAK)[0] ?? "").trim();
    if (CANDLE_READ.test(words)) continue;
    if (DARIUS_BEFORE.test(plain.slice(0, match.index))) return true;
    if (words.split(" ").some((word) => CANDLE_WRITE_VERBS.has(word))) return true;
  }
  return false;
}

/** The word `email`, not `email.ts`. */
const EMAIL_WORD = /\bemail(?=[ ;&|()`<>]|$)/gu;
/** A read: `status` right after `email`, after only the global flags a read takes. */
const EMAIL_READ = /^(?:--json |--project[= ]\S+ )*(?:status|--help|-h)(?: |$)/u;

/**
 * True when the line may send mail or change the channel (`darius email set`,
 * `darius email test`), under any prefix. Built as writesCandle, with one
 * difference: the word must come right after `darius` or the CLI entry. "email",
 * "set" and "test" are common words, so `git commit -m "fix email test"` must
 * pass. A name hidden in a variable passes the gate, as for writesCandle, and
 * meets the CLI wall (DARIUS_RUN), which clearsRunMarker keeps up (0.109.0).
 */
export function writesEmail(command: string): boolean {
  return allReadings(command).some((plain) => writesEmailIn(plain));
}

function writesEmailIn(plain: string): boolean {
  for (const match of plain.matchAll(EMAIL_WORD)) {
    const words = (plain.slice(match.index + "email".length).split(SHELL_BREAK)[0] ?? "").trim();
    if (EMAIL_READ.test(words)) continue;
    if (DARIUS_BEFORE.test(plain.slice(0, match.index))) return true;
  }
  return false;
}

/** The word `key`, not `key-providers.ts` or `keys.json`. */
const KEY_WORD = /\bkey(?=[ ;&|()`<>]|$)/gu;

/**
 * True when the line calls `darius key` with any verb, reads included, under any prefix
 * (docs/keys.md). Keys are for a person: a run gets its key from the runner, and must
 * neither read the list of keys nor set, check, remove, budget or unblock one. Built as
 * writesEmail: the word must come right after `darius` or the CLI entry, because "key" is a
 * common word (`grep key src` passes). The CLI refuses inside a run as well (DARIUS_RUN).
 */
export function callsKey(command: string): boolean {
  return allReadings(command).some((plain) => callsKeyIn(plain));
}

function callsKeyIn(plain: string): boolean {
  for (const match of plain.matchAll(KEY_WORD)) {
    if (DARIUS_BEFORE.test(plain.slice(0, match.index))) return true;
  }
  return false;
}

/** The word `login` as a darius verb, not `login.ts` or `gh auth login` (that needs `darius` right before it). */
const LOGIN_WORD = /\blogin(?=[ ;&|()`<>]|$)/gu;
/** A read: `show` right after `login`, after only the global flags a read takes. */
const LOGIN_READ_VERB = /^(?:--json |--project[= ]\S+ )*(?:show|--help|-h)(?: |$)/u;

/**
 * True when the line may change a login default (`darius login set|unset`, 0.147.0), under any
 * prefix. Built as writesEmail: the word must come right after `darius` or the CLI entry, and
 * `login show` passes. A run must not choose how runs log in. The CLI refuses inside a run as
 * well (DARIUS_RUN).
 */
export function changesLogin(command: string): boolean {
  return allReadings(command).some((plain) => changesDefault(plain, LOGIN_WORD, LOGIN_READ_VERB));
}

/** The word `watch` as a darius verb, not `watch ls` of procps (that needs `darius` right before it) or `darius run watch`. */
const WATCH_WORD = /\bwatch(?=[ ;&|()`<>]|$)/gu;
/** A read: `show` right after `watch`, after only the global flags a read takes. */
const WATCH_READ_VERB = /^(?:--json |--project[= ]\S+ )*(?:show|--help|-h)(?: |$)/u;

/**
 * True when the line may change a watch default (`darius watch set|unset`, 0.148.0), under any
 * prefix. Built as changesLogin: the word must come right after `darius` or the CLI entry, and
 * `watch show` passes. `darius run watch` is the viewer and reads only. A run must not choose
 * which runs get a viewer. The CLI refuses inside a run as well (DARIUS_RUN).
 */
export function changesWatch(command: string): boolean {
  return allReadings(command).some((plain) => changesDefault(plain, WATCH_WORD, WATCH_READ_VERB));
}

/** A bare `--` as a word: after it the CLI sees no `--help` or `-h`, so a read word after it is no read. */
const BARE_DOUBLE_DASH = /(?:^| )--(?: |$)/u;

/**
 * The shared body of changesLogin, changesWatch and changesCollie on one reading of the line: true when `word` comes
 * right after `darius` or the CLI entry and the words up to the end of the command are no read (`read`). A bare
 * `--` makes them no read, because the CLI stops looking for help there (`darius watch --project -- --help set hc`).
 */
function changesDefault(plain: string, word: RegExp, read: RegExp): boolean {
  for (const match of plain.matchAll(word)) {
    const words = (plain.slice(match.index + match[0].length).split(SHELL_BREAK)[0] ?? "").trim();
    if (read.test(words) && !BARE_DOUBLE_DASH.test(words)) continue;
    if (DARIUS_BEFORE.test(plain.slice(0, match.index))) return true;
  }
  return false;
}

/** The word `ritual` as a darius verb (it needs `darius` right before it, so `grep -n ritual src/cli/ritual.ts` passes). */
const RITUAL_WORD = /\britual(?=[ ;&|()`<>]|$)/gu;
/** The verbs of `darius ritual` a run may use. `unblock` is not one: a run must not lift a stop darius put on it. Every other verb of the CLI is here, and the gate denies what it must elsewhere (`reconcile --force`, a candle, a follow-up). */
const RITUAL_RUN_VERBS: ReadonlySet<string> = new Set(["add", "list", "show", "set", "pause", "resume", "retire", "reconcile", "export"]);

/** True when the CLI prints help for these words and runs nothing: a `--help` or `-h` before any bare `--` (helpAsk in src/cli.ts). */
function asksHelp(words: readonly string[]): boolean {
  for (const word of words) {
    if (word === "--") return false;
    if (word === "--help" || word === "-h") return true;
  }
  return false;
}

/**
 * The verb the CLI reads from the words after `ritual`: the first positional word of the CLI's own parser
 * (src/cli/args.ts), so a flag takes the next word exactly when the CLI says so (`--note list unblock x` has the verb
 * `unblock`). Undefined when the parser refuses the words: then the CLI runs nothing.
 */
function ritualVerb(words: readonly string[]): string | undefined {
  try {
    return parseArgs([...words]).positional[0];
  } catch (error) {
    if (error instanceof UsageError) return undefined;
    throw error;
  }
}

/** changesRitualBlock on one reading of the line. */
function liftsRitualBlock(plain: string): boolean {
  for (const match of plain.matchAll(RITUAL_WORD)) {
    if (!DARIUS_BEFORE.test(plain.slice(0, match.index))) continue;
    const words = (plain.slice(match.index + "ritual".length).split(SHELL_BREAK)[0] ?? "").trim().split(" ").filter((word) => word !== "");
    if (words.includes("unblock")) return true;
    if (asksHelp(words)) continue;
    const verb = ritualVerb(words);
    if (verb !== undefined && RITUAL_RUN_VERBS.has(verb)) continue;
    return true;
  }
  return false;
}

/**
 * True when the line may lift the block that three equal failures put on a ritual (`darius ritual unblock`,
 * 0.150.0), under any prefix. Built as changesCollie, with the list turned round: the word `ritual` right after
 * `darius` or the CLI entry, and the words up to the end of the command. The word `unblock` anywhere in them is
 * denied. Else the line passes when the CLI would print help, or when the verb the CLI's parser reads is one a run
 * may use (`RITUAL_RUN_VERBS`). Anything else is denied: a verb built by the shell (`$V`, `$(echo unblock)`, a pipe
 * into `xargs darius ritual`) and an unknown word. Both readings of the line must pass (allReadings). A false match
 * is only a deny. The CLI refuses inside a run as well (DARIUS_RUN).
 */
export function changesRitualBlock(command: string): boolean {
  return allReadings(command).some((plain) => liftsRitualBlock(plain));
}

/** The word `run` as a darius verb (it needs `darius` or the CLI entry right before it, so `bun run test` passes). */
const RUN_WORD = /\brun(?=[ ;&|()`<>]|$)/gu;
/**
 * The verbs of `darius run` a run may use (0.152.0). `hold` and `complete` are the protocol, `show`, `list` and
 * `proposal` read, `watch` is the read-only viewer. Every other verb is a person's: `answer` and `resume` take the
 * person's place at a hold, `ack` and `ack-earlier` settle a failure for the person, `now`, `start` and `follow-up`
 * start runs, and `follow-up` and `--on` have their own rules too.
 */
export const RUN_RUN_VERBS: ReadonlySet<string> = new Set(["hold", "complete", "show", "list", "proposal", "watch"]);

/**
 * `run answer` or `run resume` after ANY program word: the program may come from a variable or a substitution
 * (`$D run answer`, `$(echo darius) run resume`), which the `darius` rule cannot see. `npm run resume` is denied
 * too; a false match is only a deny.
 */
const NAMES_ANSWER_OR_RESUME = /\brun (?:answer|resume)(?=[ ;&|()`<>]|$)/u;

/** answersOrResumesRun on one reading of the line. */
function personRunVerb(plain: string): boolean {
  for (const match of plain.matchAll(RUN_WORD)) {
    const before = plain.slice(0, match.index);
    if (!DARIUS_BEFORE.test(before)) continue;
    const words = (plain.slice(match.index + "run".length).split(SHELL_BREAK)[0] ?? "").trim().split(" ").filter((word) => word !== "");
    if (asksHelp(words)) continue;
    const verb = ritualVerb(words);
    if (verb !== undefined && RUN_RUN_VERBS.has(verb)) continue;
    // After a `cli.ts` that may be another project's CLI, only a person's verb of darius is denied here: its own
    // verbs (`run resume-import`, `run list`) pass as at main. darius's own entry is judged by the word rules.
    if (!DARIUS_WORD_BEFORE.test(before) && (verb === undefined || !PERSON_RUN_VERBS.has(verb))) continue;
    return true;
  }
  return false;
}

/** `darius` itself (any path) and its flags right before the word: DARIUS_BEFORE without the runtime entry. */
const DARIUS_WORD_BEFORE = /\bdarius(?: --?\S+(?: [^- ]\S*)?)* $/u;
/** The verbs of `darius run` that are a person's. */
const PERSON_RUN_VERBS: ReadonlySet<string> = new Set(["answer", "resume", "ack", "ack-earlier", "now", "start", "follow-up"]);

/**
 * True when the line may call a verb of `darius run` that is a person's (0.152.0): `answer` and `resume` above all,
 * so a run never answers or resumes a hold, its own or another's. Built as changesRitualBlock: the word `run` right
 * after `darius` or the CLI entry, and the words up to the end of the command. The line passes when the CLI would
 * print help, or when the verb the CLI's parser reads is in `RUN_RUN_VERBS`. Anything else is denied: `answer`,
 * `resume`, `ack`, `now`, `start`, an unknown word, a verb the shell builds (`$V`, `$(echo answer)`, a pipe into
 * `xargs darius run`) and words the parser refuses. The words `run answer` and `run resume` are denied after any program. Both readings of the line must pass (allReadings). The
 * protocol lines of this run are allowed before this rule (protocolVerb). A false match is only a deny. The CLI
 * refuses `answer` and `resume` inside a run as well (DARIUS_RUN).
 */
export function answersOrResumesRun(command: string): boolean {
  return allReadings(command).some((plain) => personRunVerb(plain) || NAMES_ANSWER_OR_RESUME.test(plain));
}

/** The word `collie` as a darius verb, not the Collie app's own CLI (`collie durable attach ...`: that needs `darius` right before it). */
const COLLIE_WORD = /\bcollie(?=[ ;&|()`<>]|$)/gu;
/** A read: `status` right after `collie`, after only the global flags a read takes. */
const COLLIE_READ_VERB = /^(?:--json |--project[= ]\S+ )*(?:status|--help|-h)(?: |$)/u;

/**
 * True when the line may change the Collie agent's switch (`darius collie on|off|unset`, 0.149.0), under any
 * prefix. Built as changesWatch: the word must come right after `darius` or the CLI entry, and `collie status`
 * passes. A run must not choose what the phone shows. The CLI refuses inside a run as well (DARIUS_RUN).
 */
export function changesCollie(command: string): boolean {
  return allReadings(command).some((plain) => changesDefault(plain, COLLIE_WORD, COLLIE_READ_VERB));
}

/** The word `order` as a darius verb (0.155.0): it needs `darius` or the CLI entry right before it, so `sort --order` or `git log --order` is no match. */
const ORDER_WORD = /\border(?=[ ;&|()`<>]|$)/gu;
/** No order verb is a read a run may make: every one is denied, `list`, `show` and `--help` too. */
const NO_ORDER_READ = /(?!)/u;

/**
 * True when the line calls `darius order ...` (0.155.0), under any prefix. Built as changesCollie, with no read that
 * passes. An order is the operator's: a run never adds, continues, closes or works one, and no `may` rule can let it.
 * The CLI refuses inside a run as well (DARIUS_RUN), and in the box the broker passes only run hold and run complete.
 */
export function callsOrder(command: string): boolean {
  return allReadings(command).some((plain) => changesDefault(plain, ORDER_WORD, NO_ORDER_READ));
}

/** The word `mcp` as a darius command; only `--help`/`-h` passes. */
const MCP_WORD = /\bmcp(?=[ ;&|()`<>]|$)/gu;
const MCP_HELP_ONLY = /^(?:--help|-h)(?: |$)/u;

/** True when the line starts the local stdio MCP server (`darius mcp`), which is refused inside unattended runs. */
export function callsMcp(command: string): boolean {
  return allReadings(command).some((plain) => changesDefault(plain, MCP_WORD, MCP_HELP_ONLY));
}

/**
 * True when one command of the line forces a reconcile (`darius ritual
 * reconcile --force`, 0.129.0), under any prefix, as startsFollowUp reads a
 * line: the words `ritual`, `reconcile` and `--force` in one command, in any
 * order. `--force` reconciles a stale checkout and may retire rituals, so it
 * is a person's verb. Broad on purpose: a false match is only a deny. The
 * CLI refuses inside a run as well (DARIUS_RUN), and the gate is the second
 * wall.
 */
export function forcesReconcile(command: string): boolean {
  return allReadings(command).some((plain) =>
    plain
      .split(SHELL_BREAK)
      .some((part) => /\britual\b/u.test(part) && /\breconcile\b/u.test(part) && /(?:^|\s)--force(?=\s|=|$)/u.test(part)),
  );
}

/** True when the line forwards a run verb to another host (`darius run now X --on HOST`, 0.50.0): ssh drops DARIUS_RUN, so the gate stops it here. */
export function forwardsRun(command: string): boolean {
  return allReadings(command).some((plain) => /\brun (?:now|resume|follow-up)\b.*\s--on(?:[\s=]|$)/u.test(plain));
}

/** The line without quotes, backslashes and `$` (so `$'follow-up'` reads as `follow-up`), runs of blanks as one space: what the shell would read as words. */
function plainShell(command: string): string {
  return command.replaceAll(/["'\\$]/gu, "").replaceAll(/\s+/gu, " ");
}

/** A long flag and its quoted value (`--who 'a b'`, `--project="a b"`). A short flag is not matched: `bash -c 'darius ...'` holds a command. */
const LONG_FLAG_QUOTED = /(--[\w-]+(?:=|\s+))(?:'([^']*)'|"([^"]*)")/gu;
/** A long flag and an unquoted value with an escaped blank in it (`--who=a\ b`). `\\` is a backslash and ends nothing. */
const LONG_FLAG_ESCAPED = /(--[\w-]+(?:=|\s+))((?:\\.|[^\s"'\\])*\\ (?:\\.|[^\s"'\\])*)/gu;
/** Stands for a blank inside a flag value, so `\S` still matches it. */
const GLUED_BLANK = "\u0001";

function keepQuotedTogether(_whole: string, flag: string, single: string | undefined, double: string | undefined): string {
  return `${flag}${(single ?? double ?? "").replaceAll(/\s/gu, GLUED_BLANK)}`;
}

function keepEscapedTogether(_whole: string, flag: string, value: string): string {
  return `${flag}${value.replaceAll(/\\./gu, (pair) => (pair === "\\ " ? GLUED_BLANK : pair))}`;
}

/**
 * The line as plainShell reads it, but a blank inside a long flag's value is no word break: `--who 'a b'`,
 * `--project="a b"`, `--who=a\ b`. This reading does not follow the shell's quotes (a `'` inside `"..."` can pair
 * with a later one), so it never stands alone: a rule tests it beside plainShell and denies when either matches
 * (allReadings). It can only add a deny.
 */
function gluedShell(command: string): string {
  return plainShell(command.replaceAll(LONG_FLAG_QUOTED, keepQuotedTogether).replaceAll(LONG_FLAG_ESCAPED, keepEscapedTogether));
}

/** `${NAME:-w}`, `${NAME-w}`, `${NAME:=w}`, `${NAME=w}`, `${NAME:+w}`, `${NAME+w}`: the word the shell may put there. */
const PARAMETER_DEFAULT = /\$\{[A-Za-z_][A-Za-z0-9_]*:?[-=+]([^{}]*)\}/gu;
/** `$IFS` and `${IFS}`: a blank, as the shell splits it. */
const IFS_WORD = /\$\{IFS\}|\$IFS(?![A-Za-z0-9_])/gu;
/** One brace list in a word: `x{a,b}y`. Its parts may be empty (`x{,}`). */
const BRACE_LIST = /([^\s{}'"]*)\{([^{}\s]*,[^{}\s]*)\}([^\s{}'"]*)/u;
/** How many brace lists one line may expand; a longer line keeps the rest as it is. */
const BRACE_ROUNDS = 16;

/**
 * The line with the expansions the shell makes before it runs a word (0.152.0): a parameter with a default or an
 * alternative is its word (`${X:-run}` reads `run`), `$IFS` is a blank, and a brace list is its words (`{run,answer}`
 * reads `run answer`, `run{,}` reads `run run`). It reads what the shell COULD run, so it never stands alone: a rule
 * tests it beside the other readings and denies when any matches (allReadings). It can only add a deny.
 */
export function expandShell(command: string): string {
  let line = command.replaceAll(PARAMETER_DEFAULT, "$1").replaceAll(IFS_WORD, " ");
  for (let round = 0; round < BRACE_ROUNDS; round += 1) {
    const match = BRACE_LIST.exec(line);
    if (match === null) break;
    const [whole, head = "", list = "", tail = ""] = match;
    line = `${line.slice(0, match.index)}${list.split(",").map((part) => `${head}${part}${tail}`).join(" ")}${line.slice(match.index + whole.length)}`;
  }
  return line;
}

/**
 * Every reading of the line, plainShell first: plain, glued (a long flag's quoted value is one word), and both again
 * after expandShell. A rule that tests them denies when any matches; an allow-list rule denies when any reading
 * fails it. The extra readings only add denies.
 */
function allReadings(command: string): readonly string[] {
  const expanded = expandShell(command);
  return [...new Set([plainShell(command), gluedShell(command), plainShell(expanded), gluedShell(expanded)])];
}

/**
 * `DARIUS_RUN=`, `unset DARIUS_RUN`, `env -u DARIUS_RUN`, `env --unset=...`,
 * `env -i` (also in a cluster, `env -iu X`), `env -` and bash's `exec -c` (0.152.0): a line that clears the variables that tell darius it
 * runs inside a run. With them gone, `darius run follow-up` would not know.
 */
const CLEARS_RUN_MARKER =
  /\bDARIUS_RUN(?:_POLICY)?\s*=|\bunset\b[^;&|\n]*\bDARIUS_RUN|(?:^|\s)(?:-\w*u\s*|--unset[=\s]\s*)DARIUS_RUN|\benv(?:\s+-\S+)*\s+(?:-\w*i\w*\b|--ignore-environment\b|-(?:\s|$))|\bexec(?:\s+-[A-Za-z]+)*\s+-[A-Za-z]*c/u;

/** True when the line clears the run's own markers (CLEARS_RUN_MARKER). */
export function clearsRunMarker(command: string): boolean {
  return allReadings(command).some((plain) => CLEARS_RUN_MARKER.test(plain));
}

// --- the key in the environment ---------------------------------------------------------

const KEY_VARS = escapedAlternatives(PROVIDERS.map((entry) => entry.envVar));
/** `$ANTHROPIC_API_KEY`, `${ANTHROPIC_API_KEY}`, `${ANTHROPIC_API_KEY:-x}`: an expansion of a key variable. */
const EXPANDS_KEY = new RegExp(String.raw`\$\{?(?:${KEY_VARS})(?![\w])`, "u");
const NAMES_KEY = new RegExp(String.raw`(?<![\w])(?:${KEY_VARS})(?![\w])`, "u");
/** A program that prints the environment: `printenv`, `env`, `set`, `export -p`, `declare -p`/`-x`, or `/proc/<pid>/environ`. */
const PRINTS_ENV = /(?<![\w./-])(?:printenv|env|set|export|declare|typeset|compgen)(?![\w.-])|\/proc\/[^\s/]+\/environ\b/u;

/**
 * True when the line reads an API key variable of the run's own environment (docs/keys.md):
 * it expands `$ANTHROPIC_API_KEY` or `${ANTHROPIC_API_KEY}` (or another provider's
 * variable), or it names the variable next to `printenv`, `env` and the like. A key run's
 * harness holds its key in its environment, and a program it starts inherits it. Quotes and
 * backslashes are dropped first. THIS IS A HEURISTIC FOR A CONFUSED RUN: python, a name built
 * from parts, or a bare `env` pass it. A false match is only a deny.
 */
export function readsKeyVariable(command: string): boolean {
  const text = command.replaceAll(/["'\\]/gu, "");
  if (EXPANDS_KEY.test(text)) return true;
  return NAMES_KEY.test(text) && PRINTS_ENV.test(text);
}

// --- secret paths ----------------------------------------------------------------------

/** The paths a run does not read (secretPaths). Each is as it was configured; the checks resolve them. */
export interface SecretPaths {
  /** Whole folders: everything inside is secret. */
  dirs: string[];
  /** Single files. */
  files: string[];
  /** `~/.ssh`: only the private material inside it is secret (isSshSecret). */
  sshDir: string;
  /** The home folder, for the spellings in shell text. */
  home: string;
}

/** An env value, where an empty string counts as unset. */
function envValue(name: string): string | undefined {
  const value = process.env[name];
  return value === undefined || value === "" ? undefined : value;
}

/** `remote.credentials` from config.toml. A config that cannot be read must not change a verdict: it names no path. */
function configuredCredentials(): string[] {
  try {
    const credentials = loadConfigIfPresent()?.remote?.credentials;
    return credentials === undefined ? [] : [credentials];
  } catch {
    return [];
  }
}

/**
 * The one list of secret paths: the darius config dir as a whole folder, so a
 * new file is covered, wherever DARIUS_CONFIG_DIR and XDG_CONFIG_HOME point;
 * the configured `remote.credentials`; ssh private keys; the AWS, Claude and
 * GitHub login files. The gate reads only names here. It opens none of these
 * files. `config.toml` is the one exception: it holds no secret, every darius
 * verb reads it for the host id, and only it can name `remote.credentials`.
 */
export function secretPaths(): SecretPaths {
  const home = homedir();
  const xdg = envValue("XDG_CONFIG_HOME");
  const configHomes = [join(home, ".config"), ...(xdg === undefined ? [] : [xdg])];
  return {
    dirs: [configDir(), ...configHomes.map((dir) => join(dir, "darius"))],
    files: [
      ...configuredCredentials(),
      join(home, ".aws", "credentials"),
      join(claudeDir(home), ".credentials.json"),
      join(home, ".claude", ".credentials.json"),
      ...configHomes.map((dir) => join(dir, "gh", "hosts.yml")),
      // The box's secret file of a build before the key went on box enter's stdin (src/core/box-inside.ts).
      OLD_HARNESS_ENV_PATH,
    ],
    sshDir: join(home, ".ssh"),
    home,
  };
}

/** `~`, `$HOME` and `${HOME}` at the start of a path, as the home folder. */
function expandHomeWord(path: string, home: string): string {
  const word = /^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/u.exec(path)?.[0];
  return word === undefined ? path : `${home}${path.slice(word.length)}`;
}

/** The path with symlinks resolved in the longest part that exists. `..` in the rest is resolved by its text. */
function realLongest(path: string): string {
  let head = path;
  const rest: string[] = [];
  while (head.length > 1) {
    try {
      return resolve(realpathSync(head), ...rest);
    } catch {
      rest.unshift(head.slice(head.lastIndexOf("/") + 1));
      head = head.slice(0, head.lastIndexOf("/")) || "/";
    }
  }
  return resolve("/", ...rest);
}

/** A tool's path as an absolute one with `~`, `$HOME`, `..` and symlinks resolved; a relative path starts at the call's cwd. */
function canonicalPath(path: string, cwd: string | undefined, home: string): string {
  const expanded = expandHomeWord(path, home);
  return realLongest(isAbsolute(expanded) ? expanded : `${cwd ?? process.cwd()}/${expanded}`);
}

function isInside(path: string, folder: string): boolean {
  return path === folder || path.startsWith(folder === "/" ? "/" : `${folder}/`);
}

/** What a run may read in `~/.ssh`. A key can have any name, so everything else there is secret. */
const SSH_PUBLIC_NAME = /^(?:known_hosts(?:\.old)?|config|authorized_keys|.*\.pub)$/u;

function isSshSecret(path: string, sshDir: string): boolean {
  return path !== sshDir && isInside(path, sshDir) && !SSH_PUBLIC_NAME.test(path.slice(path.lastIndexOf("/") + 1));
}

/** A path as an absolute one with `~`, `$HOME` and `..` resolved by its text only, so a symlink stays a symlink. */
function lexicalPath(path: string, cwd: string | undefined, home: string): string {
  return resolve(cwd ?? process.cwd(), expandHomeWord(path, home));
}

/**
 * Why a read tool may not touch this call's path, or undefined. A search with
 * no path walks the working dir. A read with no path is allowed. The path
 * counts as written and as resolved: a key in `~/.ssh` may be a symlink to a
 * folder that is not secret, and a link elsewhere may lead into a secret one.
 */
function secretReadRefusal(call: ToolCall, secrets: SecretPaths): string | undefined {
  if (call.class !== "read") return undefined;
  const asked = call.path === undefined || call.path === "" ? (call.isSearch === true ? call.cwd : undefined) : call.path;
  if (asked === undefined) return undefined;
  const paths = [lexicalPath(asked, call.cwd, secrets.home), canonicalPath(asked, call.cwd, secrets.home)];
  const both = (path: string): string[] => [path, realLongest(path)];
  const dirs = secrets.dirs.flatMap(both);
  const files = secrets.files.flatMap(both);
  const sshDirs = both(secrets.sshDir);
  const isSecret = paths.some((path) => dirs.some((dir) => isInside(path, dir)) || files.includes(path) || sshDirs.some((sshDir) => isSshSecret(path, sshDir)));
  if (isSecret) return `a run does not read secret paths (${call.name} ${clip(asked)}); use a darius verb, or report what is missing in the result block`;
  // A search walks the tree below its root, so a root above a secret would read it.
  if (call.isSearch !== true || !paths.some((path) => [...dirs, ...files, ...sshDirs].some((secret) => isInside(secret, path)))) return undefined;
  return `${call.name} in ${clip(asked)} would also search secret paths; search a narrower folder`;
}

/** The characters a path word can go on with: `.config/darius-x` is another folder. */
const PATH_ENDS = String.raw`(?![\w.-])`;
/** Nothing that belongs to a longer path before the word: `/tmp/home/me/.ssh` is not the home folder's. */
const PATH_STARTS = String.raw`(?<![\w./~$-])`;
/** One path segment in shell text. */
const SEGMENT = String.raw`[^\s/;&|()<>]*`;

function escapedAlternatives(words: readonly string[]): string {
  return [...new Set(words)].map((word) => escapeRegex(word)).join("|");
}

/** The ways a shell line can spell the home folder: `~`, `~me`, `$HOME`, `${HOME}`, the absolute path. `/home` and `/var/home` are one folder on some systems. */
function homeSpellings(home: string): string {
  const absolute = [home, realLongest(home)].flatMap((path) => (path.startsWith("/var/home/") ? [path, path.slice("/var".length)] : [path]));
  return String.raw`(?:~[\w.-]*|\$HOME|\$\{HOME\}|${escapedAlternatives(absolute)})`;
}

/** The text form of secretPaths: every path as a shell line spells it. */
function secretPathText(secrets: SecretPaths): RegExp {
  const home = homeSpellings(secrets.home);
  const ssh = String.raw`\.ssh/(?!(?:known_hosts(?:\.old)?|config|authorized_keys|${SEGMENT}\.pub)${PATH_ENDS})(?:${SEGMENT}/)*${SEGMENT}[\w*?]`;
  const underHome = [String.raw`\.config/darius`, ssh, String.raw`\.aws/credentials`, String.raw`\.claude/\.credentials\.json`, String.raw`\.config/gh/hosts\.yml`];
  const variables = [
    String.raw`\$\{?DARIUS_CONFIG_DIR\}?`,
    String.raw`\$\{?XDG_CONFIG_HOME\}?/(?:darius|gh/hosts\.yml)`,
    String.raw`\$\{?CLAUDE_CONFIG_DIR\}?/\.credentials\.json`,
  ];
  const named = [...secrets.dirs, ...secrets.files].flatMap((path) => [path, realLongest(path)]);
  return new RegExp(`${PATH_STARTS}(?:${home}/(?:${underHome.join("|")})|${variables.join("|")}|${escapedAlternatives(named)})${PATH_ENDS}`, "u");
}

/**
 * An ssh client told which key to use: `ssh -i KEY`, `scp -i KEY`, `-o
 * IdentityFile=KEY`. The client uses the key and prints nothing of it, so this
 * is no read, and rituals rely on it. Only the path after the option is taken
 * out. Another path on the line still counts.
 */
const SSH_USES_KEY = /(\b(?:ssh|scp|sftp)\b[^;&|\n]*?)\s(?:-i\s*|-o\s*IdentityFile[=\s]\s*)[^\s;&|]+/gu;

/**
 * True when the line names a secret path in a usual spelling: `~/`, `$HOME/`,
 * `${HOME}/`, the absolute home path, `$XDG_CONFIG_HOME/darius`,
 * `$DARIUS_CONFIG_DIR`, or the configured path itself. Quotes and backslashes
 * are dropped first, so `"$HOME"/.ssh/id_rsa` counts.
 *
 * THIS IS A HEURISTIC FOR A CONFUSED RUN, AND NO MORE. `cd ~/.config; cat
 * darius/*`, a `cd ~/.ssh` first, a name in a variable and python all
 * pass it. A bare file name never counts, because a run that works on darius
 * names `push.json` and `credentials.ts` in source paths. A repo path never
 * counts, because the words must follow a spelling of the home folder.
 * `darius push status` passes: it names no path, and the verb reads what it
 * needs. A false match is only a deny (0.114.0).
 */
export function namesSecretPath(command: string, secrets: SecretPaths = secretPaths()): boolean {
  const text = command.replaceAll(/["'\\]/gu, "");
  return secretPathText(secrets).test(text.replaceAll(SSH_USES_KEY, "$1"));
}

// --- web writes ------------------------------------------------------------------------

/**
 * Every write path of the web API: src/web/action-api.ts, push-api.ts and
 * snapshot-api.ts. A test holds this list to the `POST` lines of those files.
 */
const WEB_WRITE_PATHS: readonly string[] = [
  "/api/candle/light",
  "/api/candle/answer",
  "/api/candle/accept",
  "/api/run/follow-up",
  "/api/run/ack",
  "/api/run/ack-earlier",
  "/api/run/answer",
  "/api/finding/close",
  "/api/finding/reopen",
  "/api/vigil/check",
  "/api/push/subscribe",
  "/api/push/unsubscribe",
  "/api/snapshots/run",
  "/api/snapshots/settings",
  "/api/snapshots/credentials",
  "/api/snapshots/credentials/clear",
  "/api/snapshots/check",
  "/api/snapshots/delete",
  "/api/key/set",
  "/api/key/check",
  "/api/key/remove",
  "/api/key/budget",
  "/api/key/unblock",
  "/api/login/set",
  "/api/login/unset",
];

/** A write path, and not a longer one: `/api/run/follow-up/ready`, `/api/candles` and `/api/candle?key=` read. */
const WEB_WRITE = new RegExp(String.raw`(?:${escapedAlternatives(WEB_WRITE_PATHS)})(?![\w/-])`, "u");

/**
 * True when the line names a write path of the web API, with quotes and
 * backslashes dropped. Read paths pass. The README documents these endpoints,
 * so a run denied at `darius candle light` may try them next. THIS IS A
 * HEURISTIC FOR A CONFUSED RUN: a path built from a variable passes, and the
 * web app cannot tell a run from the operator's browser on the same device
 * (docs/concept.md, "What the gate does not stop"). A false match is only a
 * deny (0.114.0).
 */
export function callsWebWrite(command: string): boolean {
  return WEB_WRITE.test(command.replaceAll(/["'\\]/gu, ""));
}

/**
 * The read address of the key state (src/web/keys.ts, `GET /api/keys.json`). It holds no key, but
 * a run has no use for the state of its own key, so the gate denies it as it denies `/api/key/`.
 * `/api/keys.json` and a longer path under it name the address; `/api/keys` alone does not exist.
 */
const KEYS_READ = /\/api\/keys\.json(?![\w/-])/u;

/** The read address of the login state (0.147.0, src/web/login.ts, `GET /api/login.json`): denied as `/api/keys.json` is. */
const LOGIN_READ = /\/api\/login\.json(?![\w/-])/u;

/** True when the line names `/api/keys.json` or `/api/login.json`, with quotes and backslashes dropped. Same heuristic as callsWebWrite. */
export function readsKeyState(command: string): boolean {
  const plain = command.replaceAll(/["'\\]/gu, "");
  return KEYS_READ.test(plain) || LOGIN_READ.test(plain);
}

// --- decision ------------------------------------------------------------------------

function firstMatch(command: string, patterns: readonly string[]): string | undefined {
  return patterns.find((pattern) => new RegExp(pattern, "u").test(command));
}

/**
 * Programs that run their arguments as a command, here or on another host.
 * When a line names one outside quotes, its quoted text is a command after
 * all, and the hold check reads the line as written (holdView).
 */
const RUNS_ARGUMENTS: ReadonlySet<string> = new Set([
  ...LOADERS,
  "ssh",
  "su",
  "doas",
  "timeout",
  "watch",
  "nice",
  "ionice",
  "stdbuf",
  "parallel",
  "flock",
  "chroot",
  "nsenter",
  "unshare",
  "script",
  "trap",
]);

/**
 * Words the shell reads before the program of a command: a negation, a
 * group brace, and the keywords of `if`, `while`, `until` and `for` bodies.
 * The hold check looks past them for the program (holdProgram).
 */
const SHELL_KEYWORDS: ReadonlySet<string> = new Set(["!", "{", "}", "if", "then", "elif", "else", "fi", "do", "done", "while", "until", "coproc"]);

/** The program of one split command for the hold check: programWord, after any SHELL_KEYWORDS. */
function holdProgram(part: string): string {
  let rest = stripAssignments(part.trim()).rest.trim();
  for (let word = rest.split(/\s+/u)[0] ?? ""; SHELL_KEYWORDS.has(word); word = rest.split(/\s+/u)[0] ?? "") {
    rest = stripAssignments(rest.slice(word.length).trim()).rest.trim();
  }
  return programWord(rest);
}

/**
 * True when one split command may run code from its arguments, so its
 * quoted text is a command after all: its program is in RUNS_ARGUMENTS
 * (after SHELL_KEYWORDS), or one of its unquoted words is, as in
 * `find . -exec sh -c '...'`. Only a `.` that is not the program is left
 * out: there it names a dir (`find . -name x`), not the loader.
 */
function runsArguments(part: string): boolean {
  if (RUNS_ARGUMENTS.has(holdProgram(part))) return true;
  return blankQuotes(part)
    .split(/\s+/u)
    .some((word) => {
      const bare = word.replaceAll("\\", "");
      const name = bare.slice(bare.lastIndexOf("/") + 1);
      return name !== "." && RUNS_ARGUMENTS.has(name);
    });
}

/**
 * Quoted text with a blank in it becomes `_`; quoted text without a blank
 * loses its quotes (holdView).
 */
function blankQuotes(command: string): string {
  let out = "";
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i] ?? "";
    // An unquoted backslash only escapes the next character: `w\p` runs `wp` (0.66.0).
    if (ch === "\\") {
      out += command[i + 1] ?? "";
      i += 1;
      continue;
    }
    if (ch !== "'" && ch !== '"') {
      out += ch;
      continue;
    }
    let text = "";
    for (i += 1; i < command.length && command[i] !== ch; i += 1) {
      const inner = command[i] ?? "";
      if (ch === '"' && inner === "\\" && /["\\$`]/u.test(command[i + 1] ?? "")) i += 1;
      text += command[i] ?? "";
    }
    out += /\s/u.test(text) ? "_" : text;
  }
  return out;
}

/**
 * The line as the hold check reads it (0.64.0), or undefined when only the
 * line as written will do. Quoted text with a blank in it is one argument
 * (a jq filter, a commit message, a search text) and becomes `_`: the
 * program gets it as data, so `jq '.posts // .wp // null'` does not read as
 * a `wp` command. Quoted text without a blank loses its quotes, so
 * `"wp" plugin list` still reads `wp plugin list`. Undefined when scanShell
 * refuses the line, or when the program of one of its commands runs its
 * arguments (RUNS_ARGUMENTS: `bash -c "..."`, `ssh host "..."`). Since
 * 0.66.0 only the program word of each command counts, so a `.` that names
 * a dir (`find . -name x`) is not the `.` loader. The gate reads each
 * command apart (holdMatch); this is the view of a whole line.
 */
export function holdView(command: string): string | undefined {
  const scan = scanShell(command);
  if ("refused" in scan) return undefined;
  return scan.parts.some((part) => runsArguments(part)) ? undefined : blankQuotes(command);
}

/**
 * A line that ends in a quoted heredoc (`cmd <<'EOF'`, body, `EOF`): the
 * shell never expands that body, so it is text the command reads, like
 * quoted text (0.64.1). Returns the command before `<<` and the body, or
 * undefined. The hold check reads only that command, so a body that names
 * a hold word denies instead of holding, and `bash <<'EOF'` still holds.
 */
function heredocHead(command: string): { head: string; body: string } | undefined {
  const lines = command.replace(/\n+$/u, "").split("\n");
  const head = /^([^\n]*?)<<-?(['"])(\w+)\2[ \t]*$/u.exec(lines[0] ?? "");
  if (head === null) return undefined;
  // The body ends at the first line that is the delimiter; that must be the last line.
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === head[3]);
  return end === lines.length - 1 ? { head: head[1] ?? "", body: lines.slice(1, -1).join("\n") } : undefined;
}

/**
 * What a hold list does with a line: undefined when no pattern matches it.
 *
 * A line the split refuses, or a line where any command may run code from
 * its arguments (runsArguments: `bash`, `sh`, `ssh`, `eval`, `xargs`,
 * `sudo`, `coproc bash`, `find -exec sh`, a pipe into a shell, a shell that
 * reads a heredoc), is read whole and as written, as before 0.64.0: every
 * pattern against the whole line, body included, and a match holds. So
 * `echo 'wp x' | bash` and `curl URL | sh` (with `curl.*\|\s*(ba)?sh`) hold.
 *
 * Any other line is split into its commands (scanShell) and each is read
 * apart (0.66.0), so a pattern never matches across `|`, `;`, `&&` or
 * `||`: `curl URL | tr -d x` is not `curl ... -d`. Per command, as in
 * 0.64.0: a pattern that matches the command as the hold check reads it
 * (blankQuotes) holds, so `"wp" plugin list` holds too; one that matches
 * only the command as written matched inside quoted text: `quotedOnly`,
 * which is denied, not held. A quoted heredoc body is quoted text.
 */
function holdMatch(command: string, patterns: readonly string[]): { pattern: string; quotedOnly: boolean } | undefined {
  const heredoc = heredocHead(command);
  const parts = splitShell(heredoc?.head ?? command);
  if (parts === null || parts.some((part) => runsArguments(part))) {
    const whole = firstMatch(command, patterns);
    return whole === undefined ? undefined : { pattern: whole, quotedOnly: false };
  }
  let quoted: string | undefined;
  for (const part of parts) {
    const held = firstMatch(blankQuotes(part), patterns);
    if (held !== undefined) return { pattern: held, quotedOnly: false };
    quoted ??= firstMatch(part, patterns);
  }
  if (heredoc !== undefined) quoted ??= firstMatch(heredoc.body, patterns);
  return quoted === undefined ? undefined : { pattern: quoted, quotedOnly: true };
}

/**
 * The deny for a hold rule that matched only inside quoted text (0.64.0,
 * reworded 0.66.0). It must not teach a way around the rule: it names no
 * other form of the command. The only hint is for data, such as a search
 * text or a jq filter, which a command can read from a file.
 */
export function quotedOnlyReason(pattern: string, command: string): string {
  return (
    `quoted text in this command matched the hold rule /${pattern}/, so darius refused the call. Do not run it in another form. ` +
    "If the command itself is needed, record it as a needs-decision item with the exact command and go on. " +
    `If the quoted text is only data the command reads, such as a search text or a jq filter, the command may read that data from a file under /tmp instead: ${clip(command)}`
  );
}

function quotedOnlyDeny(pattern: string, command: string): GateDecision {
  return deny(quotedOnlyReason(pattern, command));
}

/** The deny reason of a hold under `on_hold: "deny"` (0.66.0): `hold rule: <pattern>` or `report mode: <verb>`. The model reads it and goes on. */
export function onHoldDenyReason(pattern: string, cause: HoldCause = "hold-rule"): string {
  const rule = cause === "hold-rule" ? "hold rule" : "report mode";
  return (
    `outside this run's scope (${rule}: ${pattern}). Do not try another form of this command. ` +
    "Record it as a needs-decision item with the exact command, and go on with the rest of the work."
  );
}

/** A hold for `pattern` of `cause`, or under `on_hold: "deny"` the deny in its place. */
function holdOrDeny(policy: RunPolicy, cause: HoldCause, pattern: string, holdReason: string): GateDecision {
  if (policy.on_hold === "deny") return { verdict: "deny", reason: onHoldDenyReason(pattern, cause), holdPattern: pattern, holdCause: cause };
  return { verdict: "hold", reason: holdReason, holdPattern: pattern, holdCause: cause };
}

function clip(command: string): string {
  return command.slice(0, 300);
}

/**
 * Why a call was held, or denied in its place under `on_hold: "deny"`
 * (0.66.0): a `hold` pattern, or a report-mode write verb.
 */
export type HoldCause = "hold-rule" | "report-mode";

/**
 * What the gate decided. On a hold, and on the deny an `on_hold: "deny"`
 * policy gives in its place, `holdCause` names the cause and `holdPattern`
 * the pattern that matched, so the gate log can count them.
 */
export type GateDecision = { verdict: "allow" } | { verdict: "deny" | "hold"; reason: string; holdPattern?: string; holdCause?: HoldCause };

const ALLOW: GateDecision = { verdict: "allow" };

function deny(reason: string): GateDecision {
  return { verdict: "deny", reason };
}

function hold(reason: string): GateDecision {
  return { verdict: "hold", reason };
}

/**
 * One shell command. Throws on an invalid regex. A subagent may hold the
 * run (fail closed) but not complete it: the main session collects the
 * findings, and the ledger cannot tell the two apart. A granted line
 * (isGranted) passes the hold list, `may` and the report-mode verbs; a run
 * that is held stays held (decide checks that first). A line that starts a
 * follow-up, writes a candle (0.107.0), writes or tests the email channel
 * (0.109.0), calls `darius key` or `darius login set|unset` (0.147.0), lifts a ritual's block with `darius ritual unblock` (0.150.0), calls a person's verb of `darius run` such as `answer` or `resume` (0.152.0), names a secret path or a web write path (0.114.0, both only
 * heuristics for a confused run) or clears the run's markers is denied in
 * every run, whatever `may` says (0.47.1).
 */
function decideShell(command: string, policy: RunPolicy, scope: GateScope, call: ToolCall, context: { isDariusBin: DariusBinCheck; secrets: SecretPaths }): GateDecision {
  const { isDariusBin, secrets } = context;
  const { agentId } = call;
  const protocol = protocolVerb(command, policy.run, isDariusBin);
  if (protocol === "complete" && agentId !== undefined) {
    return deny("only the main session completes the run; return your findings to it");
  }
  // The protocol's heredoc body is text the shell never runs, so it may name a follow-up.
  if (protocol !== undefined) return ALLOW;
  // Before `may`, hold and grants (0.47.1): `Bash(darius *)` must not let a run start a follow-up.
  if (startsFollowUp(command)) return deny(`a run never starts a follow-up; a person does, outside the run: ${clip(command)}`);
  if (writesCandle(command)) return deny(`a run never lights or settles a candle by command; report it in the result block with "candle": true: ${clip(command)}`);
  if (writesEmail(command)) return deny(`a run never sends mail or changes the email channel: ${clip(command)}`);
  if (callsKey(command)) return deny(`a run never uses darius key; API keys are for a person, outside the run: ${clip(command)}`);
  if (changesLogin(command)) return deny(`a run never changes the login default; a person does, outside the run: ${clip(command)}`);
  if (changesWatch(command)) return deny(`a run never changes the watch default; a person does, outside the run: ${clip(command)}`);
  if (changesRitualBlock(command)) return deny(`a run never lifts the block on a ritual; a person does, outside the run: ${clip(command)}`);
  if (changesCollie(command)) return deny(`a run never changes the Collie agent's switch; a person does, outside the run: ${clip(command)}`);
  if (callsOrder(command)) return deny(`a run never adds, continues, closes or works an order; orders are for a person, outside the run: ${clip(command)}`);
  if (callsMcp(command)) return deny(`a run never starts darius mcp; the MCP server is for interactive sessions outside unattended runs: ${clip(command)}`);
  if (readsKeyVariable(command)) return deny(`a run does not read its API key from the environment; the harness uses it, and the run needs nothing more: ${clip(command)}`);
  if (namesSecretPath(command, secrets)) return deny(`a run does not read secret paths; use a darius verb, or report what is missing in the result block: ${clip(command)}`);
  if (callsWebWrite(command)) return deny(`a run never writes through the web API; report it in the result block: ${clip(command)}`);
  if (readsKeyState(command)) return deny(`a run never reads the state of its API keys through the web API; API keys are for a person, outside the run: ${clip(command)}`);
  if (forwardsRun(command)) return deny(`a run never forwards a run to another host: ${clip(command)}`);
  if (forcesReconcile(command)) return deny(`a run never forces a reconcile; a person does, outside the run: ${clip(command)}`);
  if (clearsRunMarker(command)) return deny(`a run keeps DARIUS_RUN and DARIUS_RUN_POLICY as they are: ${clip(command)}`);
  if (answersOrResumesRun(command)) return deny(`a run uses only darius run hold, complete, show, list, proposal and watch; answering, resuming, acknowledging and starting runs are for a person, outside the run. The words 'run answer' and 'run resume' are denied after any program; to search for them, write them apart, such as grep -n 'run.resume': ${clip(command)}`);
  if (namesAgentPath(command)) return deny(`a run never touches the Collie agent's socket folder or a cgroup's process list: ${clip(command)}`);
  const wordProblem = dariusWordProblem(command, { expand: expandShell, cwd: call.cwd });
  if (wordProblem !== undefined) return deny(`${wordProblem}. Write the darius command and its verb as plain words: ${clip(command)}`);
  // After the denies above, which name a worse problem in the lines after the body.
  const heredocEnd = heredocEndProblem(command, policy.run, isDariusBin);
  if (heredocEnd !== undefined) return deny(`${heredocEnd}: ${clip(command)}`);
  if (isGranted(command, policy, call)) return ALLOW;
  const held = holdMatch(command, policy.hold);
  if (held?.quotedOnly === true) return quotedOnlyDeny(held.pattern, command);
  if (held !== undefined) return holdOrDeny(policy, "hold-rule", held.pattern, `the command matches the hold pattern /${held.pattern}/: ${clip(command)}`);
  const refusal = scope === "full" ? mayRefusal(command, policy.may) : undefined;
  if (refusal !== undefined) return deny(`the command is not allowed by the policy's may rules (${refusal}): ${clip(command)}`);
  if (policy.mode !== "report") return ALLOW;
  const verb = holdMatch(command, REPORT_MODE_WRITE_VERBS);
  if (verb === undefined) return ALLOW;
  if (verb.quotedOnly) return quotedOnlyDeny(verb.pattern, command);
  return holdOrDeny(policy, "report-mode", verb.pattern, `report mode denies write verbs (/${verb.pattern}/): ${clip(command)}`);
}

/** The `full` scope's decision for a call that is not a shell command. */
function decideTool(call: ToolCall, policy: RunPolicy): GateDecision {
  switch (call.class) {
    case "read":
    case "internal":
      return ALLOW;
    case "write":
      if (call.path !== undefined && isScratchPath(call.path)) return ALLOW;
      // 0.155.0: an order run writes its own worktree; report mode never writes there.
      if (policy.write_root !== undefined && policy.mode !== "report" && call.path !== undefined && isInWriteRoot(call.path, { root: policy.write_root, cwd: call.cwd })) return ALLOW;
      return deny(`unattended runs write files only under /tmp (${call.name} ${clip(call.path ?? "without a path")}); put proposed changes in the findings`);
    case "agent":
      return decideSubagent(call, policy);
    case "web":
      if (policy.mode === "report") return deny(`report mode denies web access (${call.name})`);
      return policy.may.includes(call.name) ? ALLOW : deny(`${call.name} is not in the policy's may rules`);
    case "other":
      return policy.may.includes(call.name) ? ALLOW : deny(`${call.name} is not in the policy's may rules`);
    case "shell":
      return deny(`${call.name} came without a command`);
  }
}

/**
 * A call that starts a subagent (0.21.0). Allowed only when `may` names
 * Agent, never from a subagent (no nesting), and never with `isolation`: a
 * remote subagent runs where this gate cannot see it, and a worktree writes
 * a branch into the checkout.
 */
function decideSubagent(call: ToolCall, policy: RunPolicy): GateDecision {
  if (!allowsSubagents(policy.may)) return deny(`unattended runs start subagents only when the policy's may names Agent (${call.name})`);
  if (call.agentId !== undefined) return deny(`a subagent may not start another subagent (${call.name})`);
  if (call.isolation !== undefined) return deny(`unattended subagents run in this session only; start it without isolation "${call.isolation}"`);
  return ALLOW;
}

/** What the gate does with this tool call. Throws on an invalid regex. */
export function decide(call: ToolCall, context: { policy: RunPolicy; isHeld: boolean; isDariusBin?: DariusBinCheck; secrets?: SecretPaths }): GateDecision {
  const { policy } = context;
  const scope = policy.gate ?? "shell";
  const secrets = context.secrets ?? secretPaths();
  // First, in both scopes (0.114.0): a read tool never opens a secret path, held or not.
  const secretRead = secretReadRefusal(call, secrets);
  if (secretRead !== undefined) return deny(secretRead);
  if (scope === "shell" && (call.class !== "shell" || call.command === undefined)) return ALLOW;
  if (context.isHeld) return hold(`run ${policy.run} is held; stop now and wait for an operator`);
  if (call.class === "shell" && call.command !== undefined) return decideShell(call.command, policy, scope, call, { isDariusBin: context.isDariusBin ?? (() => false), secrets });
  return decideTool(call, policy);
}
