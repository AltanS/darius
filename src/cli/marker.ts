/**
 * `darius marker check [<dir>] [--json]`: parse a repo's `.darius.toml` with
 * the same code run-due uses, and say what is wrong before a commit does.
 *
 * Without `<dir>` it takes the nearest marker at or above the working
 * directory. With one it reads the marker in that directory. Exit 0 and
 * `ok: v3, 2 rituals, 1 policies` and a `kinds: ritual` line (the kinds the
 * store owns, `kinds` in the JSON) when the file parses, 1 with the first
 * error as `file:line: message` when it does not, 2 when there is no file.
 * A ritual whose skill file is missing in this checkout is an error too
 * (exit 1): run-due would skip it as `skill-missing`. Warnings never change
 * the exit code: a policy no ritual names, a v3 marker with no rituals, two
 * rituals whose resolved `hold` lists mostly overlap (factor them into a
 * `[policies.<name>]` with `hold_extra`), and a `notes` text over 300
 * characters (procedure belongs in the skill, rules in `hold`). A root
 * `icon` prints an `icon:` line (`icon` in the JSON); an image `icon` whose
 * file is missing here or is not a valid image is a warning, because the web
 * then shows no icon (src/web/workspace-icon.ts holds the file rules). An
 * `[email] to` (0.128.0) prints an `email: N recipients` line
 * (`email_recipients` in the JSON): the count, never an address.
 *
 * The parser never touches the file system; the skill-file and icon-file
 * checks live here (and in run-due's preflight and the web).
 *
 * `--resolved <slug>` prints the effective policy of one ritual instead: the
 * policy it names plus its `may_extra` and `hold_extra`, which is what a run
 * uses. `mode: <mode>`, then one `may: <rule>` line per rule and one
 * `hold: <pattern>` line per pattern, each list sorted. Two forms of one
 * policy (inline, or factored into `[policies.*]`) print the same bytes. An
 * unknown slug is a usage error that names the known ones.
 *
 * `darius marker factor [<dir>] [--write] [--json]` proposes moving the
 * `may` and `hold` rules that inline rituals share into new
 * `[policies.<name>]` tables (src/core/marker-factor.ts). It prints a summary
 * and a unified diff, or `nothing to factor`. The proposal is parsed and
 * checked ritual by ritual before anything is printed; a difference exits 1.
 * `--write` writes `.darius.toml` (tmp file and rename). It refuses (exit 2)
 * a marker that is not v3, that `marker check` fails, or that has
 * uncommitted changes. It never runs a git write command and never commits.
 */

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { findMarker, holdOverlap, MARKER_FILE, shellOperatorIn, readMarker, resolvedLines, resolvedPolicy, type Marker, type MarkerIcon, type ResolvedView } from "../core/marker.ts";
import { planFactor, type FactorGroup } from "../core/marker-factor.ts";
import { markerLogin, type RepoProfiles } from "../harness/profile.ts";
import { harnessById } from "../harness/registry.ts";
import { loginOrderOf, loginSettingWords, type LoginSetting } from "../core/model.ts";
import { markerDirty } from "../core/reconcile.ts";
import { DEFAULT_KEY_LIMIT_USD } from "../runner/login.ts";
import { unifiedDiff } from "../core/text-diff.ts";
import { errorMessage } from "../runtime.ts";
import { readWorkspaceIcon } from "../web/workspace-icon.ts";
import { NotFoundError, UsageError, type Command, type ParsedArgs } from "./registry.ts";
import { atomicWrite } from "./ritual-export.ts";

const USAGE = "usage: darius marker check [<dir>] [--resolved <slug>] [--json] | darius marker factor [<dir>] [--write] [--json]";

interface CheckReport {
  ok: boolean;
  file?: string;
  version?: number;
  kinds?: readonly string[];
  /** The root `icon` as parsed, when the marker has one. */
  icon?: MarkerIcon;
  /** The count in `[email] to` (0.128.0), when the marker has the key. Never the addresses. */
  email_recipients?: number;
  rituals?: number;
  policies?: number;
  errors: string[];
  warnings: string[];
}

/** The errors that need the file system: a ritual whose skill file is not in this checkout. */
/**
 * A profile whose `login` names a source its harness does not offer (0.147.0). A profile
 * with a harness darius does not know is left to the run: its resolution says so.
 */
function loginErrorsFor(marker: Marker): string[] {
  return Object.entries(marker.profiles).flatMap(([name, fields]) => {
    if (fields.login === undefined) return [];
    const id = fields.harness ?? "claude";
    const harness = harnessById(id);
    if (harness === undefined) return [];
    const unoffered = loginOrderOf(fields.login).find((source) => !harness.logins.includes(source));
    if (unoffered === undefined) return [];
    return [`${marker.file}: profile "${name}": the ${id} harness offers the logins ${harness.logins.join(", ")}, not "${unoffered}"`];
  });
}

function skillErrorsFor(marker: Marker): string[] {
  const errors: string[] = [];
  if (marker.version !== 3) return errors;
  for (const ritual of marker.rituals) {
    const skillFile = join(".claude", "skills", ritual.skill, "SKILL.md");
    if (!existsSync(join(marker.dir, skillFile))) {
      errors.push(`[rituals.${ritual.slug}] skill "${ritual.skill}" has no ${skillFile} in this checkout`);
    }
  }
  return errors;
}

/** A `notes` text longer than this many characters is a warning. */
const NOTES_MAX_LENGTH = 300;

/** One warning per pair of rituals whose resolved `hold` lists overlap. A pair that names the same policy is skipped. */
function overlapWarnings(marker: Marker): string[] {
  const warnings: string[] = [];
  const { rituals } = marker;
  rituals.forEach((first, index) => {
    for (const second of rituals.slice(index + 1)) {
      if (first.policyName !== undefined && first.policyName === second.policyName) continue;
      const overlap = holdOverlap(first.policy.hold, second.policy.hold);
      if (overlap === undefined) continue;
      warnings.push(
        `[rituals.${first.slug}] and [rituals.${second.slug}] share ${String(overlap.shared)} of ${String(overlap.smaller)} hold patterns: factor into [policies.<name>] with hold_extra`,
      );
    }
  });
  return warnings;
}

/** A warning for each policy `notes` and each ritual's own `notes` over 300 characters. The two are counted apart, not joined. */
function notesWarnings(marker: Marker): string[] {
  const warnings: string[] = [];
  const tell = (section: string, notes: string | undefined): void => {
    if (notes === undefined || notes.length <= NOTES_MAX_LENGTH) return;
    warnings.push(`[${section}] notes is ${String(notes.length)} characters: procedure belongs in the skill, rules in hold`);
  };
  for (const [name, policy] of Object.entries(marker.policies)) tell(`policies.${name}`, policy.notes);
  // A ritual that names a policy carries that policy's notes, which are reported once above. Its own notes are counted alone.
  for (const ritual of marker.rituals) tell(`rituals.${ritual.slug}`, ritual.policyName === undefined ? ritual.policy.notes : ritual.ownNotes);
  return warnings;
}

/**
 * A warning for each hold pattern with a literal shell operator (0.66.0):
 * in a policy, in a ritual's own hold, and in its hold_extra. A pattern
 * that a ritual takes from its policy is reported once, at the policy.
 */
function operatorWarnings(marker: Marker): string[] {
  const warnings: string[] = [];
  const tell = (section: string, patterns: readonly string[]): void => {
    for (const pattern of patterns) {
      const operator = shellOperatorIn(pattern);
      if (operator === undefined) continue;
      warnings.push(
        `[${section}] hold pattern '${pattern}' holds the shell operator ${operator}: since 0.66.0 a pattern is matched per command and cannot span commands unless the line has a loader (bash, sh, xargs, ssh and the like)`,
      );
    }
  };
  for (const [name, policy] of Object.entries(marker.policies)) tell(`policies.${name}`, policy.hold);
  for (const ritual of marker.rituals) {
    tell(`rituals.${ritual.slug}`, ritual.policyName === undefined ? ritual.policy.hold : (ritual.policyExtra?.hold ?? []));
  }
  return warnings;
}

/** A warning when an image `icon` does not resolve to a valid image file in this checkout: the web then shows none. */
function iconWarnings(marker: Marker): string[] {
  const { icon } = marker;
  if (icon?.kind !== "image") return [];
  const read = readWorkspaceIcon(marker.dir, icon.path);
  return read.ok ? [] : [`icon "${icon.path}": ${read.reason}; the web shows no icon`];
}

/** The warnings for a parsed marker. */
function warningsFor(marker: Marker): string[] {
  const warnings: string[] = [];
  if (marker.version !== 3) return warnings;
  warnings.push(...iconWarnings(marker));
  if (marker.rituals.length === 0) warnings.push("no [rituals.<slug>] tables: this v3 marker defines no rituals");
  const used = new Set(marker.rituals.map((ritual) => ritual.policyName));
  for (const name of Object.keys(marker.policies)) {
    if (!used.has(name)) warnings.push(`[policies.${name}] is not used by any ritual`);
  }
  return [...warnings, ...overlapWarnings(marker), ...notesWarnings(marker), ...operatorWarnings(marker)];
}

interface Target {
  marker: Marker | null;
  where: string;
}

function readTarget(dir: string | undefined): Target {
  if (dir === undefined) {
    const start = process.cwd();
    return { marker: findMarker(start), where: `${start} or above it` };
  }
  const target = resolve(dir);
  return { marker: readMarker(target), where: target };
}

function check(dir: string | undefined): CheckReport {
  const report: CheckReport = { ok: true, errors: [], warnings: [] };
  let found: Target;
  try {
    found = readTarget(dir);
  } catch (cause) {
    return { ok: false, errors: [errorMessage(cause)], warnings: [] };
  }
  const { marker } = found;
  if (marker === null) throw new UsageError(`no ${MARKER_FILE} in ${found.where}`);
  report.file = marker.file;
  report.version = marker.version;
  report.kinds = marker.kinds;
  if (marker.icon !== undefined) report.icon = marker.icon;
  if (marker.emailTo !== undefined) report.email_recipients = marker.emailTo.length;
  report.rituals = marker.rituals.length;
  report.policies = Object.keys(marker.policies).length;
  report.errors = [...skillErrorsFor(marker), ...loginErrorsFor(marker)];
  report.ok = report.errors.length === 0;
  report.warnings = warningsFor(marker);
  return report;
}

function printReport(report: CheckReport): void {
  for (const error of report.errors) console.error(`error: ${error}`);
  for (const warning of report.warnings) console.log(`warning: ${warning}`);
  if (!report.ok) return;
  const counts = report.version === 3 ? `, ${String(report.rituals)} rituals, ${String(report.policies)} policies` : "";
  console.log(`ok: v${String(report.version)}${counts}`);
  if (report.kinds !== undefined) console.log(`kinds: ${report.kinds.join(", ")}`);
  if (report.icon !== undefined) console.log(`icon: ${report.icon.kind === "emoji" ? report.icon.text : `${report.icon.path} (image)`}`);
  if (report.email_recipients !== undefined) {
    const count = report.email_recipients;
    console.log(count === 0 ? "email: no mail ([email] to = [])" : `email: ${String(count)} recipient${count === 1 ? "" : "s"}`);
  }
}

/** What `--resolved <slug> --json` prints. */
interface ResolvedReport extends ResolvedView {
  ok: true;
  file: string;
  slug: string;
  /** The `[policies.*]` name, when the ritual names one. */
  policy?: string;
  /** The profile that applies to the ritual, when one does (0.146.2). */
  profile?: string;
  /** The profile's `login` as the marker sets it: a source, an order (0.147.0), or null when it sets none (0.146.2). */
  login: LoginSetting | null;
  /** The profile's `max_usd`; null when it sets none (0.146.2). */
  max_usd: number | null;
}

const LOGIN_WORDS = "not set (the operator's default, else the key when one resolves, else the plan)";

/** The `login:` and `max_usd:` lines of `--resolved`: what the marker says, never what the key store holds. */
function loginLines(view: Pick<ResolvedReport, "login" | "max_usd">): string[] {
  const limit = view.max_usd === null ? `not set (a key run gets ${String(DEFAULT_KEY_LIMIT_USD)} USD)` : String(view.max_usd);
  return [`login: ${view.login === null ? LOGIN_WORDS : loginSettingWords(view.login)}`, `max_usd: ${limit}`];
}

/** `--resolved <slug>`: the effective policy of one ritual, sorted, or the parse error. */
function printResolved(dir: string | undefined, slug: string, isJson: boolean): number {
  let found: Target;
  try {
    found = readTarget(dir);
  } catch (cause) {
    const report: CheckReport = { ok: false, errors: [errorMessage(cause)], warnings: [] };
    if (isJson) console.log(JSON.stringify(report));
    else printReport(report);
    return 1;
  }
  const { marker } = found;
  if (marker === null) throw new UsageError(`no ${MARKER_FILE} in ${found.where}`);
  const ritual = marker.rituals.find((one) => one.slug === slug);
  if (ritual === undefined) {
    const known = marker.rituals.map((one) => one.slug);
    throw new NotFoundError(`no [rituals.${slug}] in ${marker.file}; known: ${known.length === 0 ? "none" : known.join(", ")}`);
  }
  const view = resolvedPolicy(ritual);
  const repo: RepoProfiles = { profiles: marker.profiles, file: marker.file };
  if (marker.defaultRitual !== undefined) repo.defaultRitual = marker.defaultRitual;
  const named = markerLogin(ritual.profile, repo);
  const login = { login: named.login, max_usd: named.maxUsd };
  if (isJson) {
    const json: ResolvedReport = { ok: true, file: marker.file, slug, ...view, ...login };
    if (ritual.policyName !== undefined) json.policy = ritual.policyName;
    if (named.profile !== undefined) json.profile = named.profile;
    console.log(JSON.stringify(json));
  } else {
    for (const line of [...resolvedLines(view), ...loginLines(login)]) console.log(line);
  }
  return 0;
}

async function runCheck(args: ParsedArgs): Promise<number> {
  const [, dir, ...extra] = args.positional;
  if (extra.length > 0) throw new UsageError(USAGE);
  const resolved = args.repeated.resolved?.at(-1);
  if (resolved !== undefined) {
    if (resolved === "") throw new UsageError(USAGE);
    return printResolved(dir, resolved, args.json);
  }
  const report = check(dir);
  if (args.json) console.log(JSON.stringify(report));
  else printReport(report);
  return report.ok ? 0 : 1;
}

/** What `marker factor --json` prints per group. */
interface GroupJson {
  policy: string;
  rituals: string[];
  may: string[];
  hold: string[];
}

function groupJson(group: FactorGroup): GroupJson {
  return { policy: group.policy, rituals: group.members.map((member) => member.slug), may: group.may, hold: group.hold };
}

function lineCount(text: string): number {
  return text === "" ? 0 : text.replace(/\n$/u, "").split("\n").length;
}

/** The `--write` refusals, before anything is read for the proposal. */
function assertFactorWritable(marker: Marker): void {
  const [error] = skillErrorsFor(marker);
  if (error !== undefined) throw new UsageError(`${marker.file} fails marker check: ${error}; fix it first`);
  if (markerDirty(marker.dir)) throw new UsageError(`${marker.file} has uncommitted changes; commit or discard them first`);
}

function printProposal(file: string, groups: readonly FactorGroup[], text: { before: string; after: string; diff: string }): void {
  console.log(`${String(groups.length)} ${groups.length === 1 ? "group" : "groups"} to factor in ${file}:`);
  for (const group of groups) {
    const slugs = group.members.map((member) => member.slug).join(", ");
    console.log(`  [policies.${group.policy}] mode ${group.mode}, ${String(group.may.length)} may, ${String(group.hold.length)} hold: ${slugs}`);
  }
  console.log(`lines: ${String(lineCount(text.before))} before, ${String(lineCount(text.after))} after`);
  console.log("The policy names are placeholders: rename each [policies.<name>] and its policy = \"<name>\" lines by hand.");
  console.log(text.diff.replace(/\n$/u, ""));
}

async function runFactor(args: ParsedArgs): Promise<number> {
  const [, dir, ...extra] = args.positional;
  if (extra.length > 0) throw new UsageError(USAGE);
  const isWrite = args.flags.write === true;
  let found: Target;
  try {
    found = readTarget(dir);
  } catch (cause) {
    const error = errorMessage(cause);
    if (args.json) console.log(JSON.stringify({ ok: false, error }));
    else console.error(`error: ${error}`);
    return 1;
  }
  const { marker } = found;
  if (marker === null) throw new UsageError(`no ${MARKER_FILE} in ${found.where}`);
  if (marker.version !== 3) throw new UsageError(`${marker.file} is v = ${String(marker.version)}; marker factor needs v = 3 (ritual export moves a project to it)`);
  if (isWrite) assertFactorWritable(marker);
  const before = readFileSync(marker.file, "utf8");
  const plan = planFactor(before, marker.file);
  if (!plan.ok) {
    if (args.json) console.log(JSON.stringify({ ok: false, error: plan.error }));
    else console.error(`error: ${plan.error}; nothing written`);
    return 1;
  }
  const { groups, proposed } = plan;
  const diff = unifiedDiff(before, proposed, MARKER_FILE);
  const written = isWrite && groups.length > 0;
  if (written) atomicWrite(marker.file, proposed);
  if (args.json) {
    console.log(JSON.stringify({ ok: true, groups: groups.map(groupJson), proposed, diff, written, file: marker.file }));
    return 0;
  }
  if (groups.length === 0) {
    console.log("nothing to factor");
    return 0;
  }
  printProposal(marker.file, groups, { before, after: proposed, diff });
  if (!written) {
    console.log("Nothing written. Run with --write to write it; darius never runs git.");
    return 0;
  }
  console.log(`✓ wrote ${marker.file}`);
  for (const group of groups) {
    for (const member of group.members) console.log(`Check: darius marker check --resolved ${member.slug}`);
  }
  console.log("Then review the diff and commit. darius did not run git.");
  return 0;
}

export const markerCommand: Command = {
  name: "marker",
  help: USAGE,
  flags: ["write", "resolved"],
  summary:
    "check .darius.toml as run-due reads it; marker factor [--write] moves shared rules into [policies.*]",
  audience: "session",
  usage: "marker check [dir] [--resolved <slug>]",
  async run(args: ParsedArgs): Promise<number> {
    if (args.positional[0] === "check") return runCheck(args);
    if (args.positional[0] === "factor") return runFactor(args);
    throw new UsageError(USAGE);
  },
};
