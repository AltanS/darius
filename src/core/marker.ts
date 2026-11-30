/**
 * A repo's `.darius.toml`, the one file darius keeps in git (docs/concept.md,
 * "Git"). It holds identity and limits only; the bucket holds what happened.
 *
 *   v = 1                              format version; absent means 1
 *   project = "acme-web"   the project this checkout belongs to
 *   max_mode = "report"                optional ceiling for a ritual's policy mode
 *
 * Version 2 adds harness profiles (docs/concept.md, "Profiles"), which
 * override the store-wide ones field by field:
 *
 *   [profiles.opus-skip]               harness, model, effort, permissions,
 *   model = "opus"                     surface, max_turns, args, env_pass,
 *                                      login ("key", "plan" or ["plan", "key"]), max_usd,
 *                                      watch ("hc" or "off", 0.148.0)
 *   [defaults]
 *   ritual = "opus-skip"               the profile a ritual uses when it names none
 *   follow_up = "opus-skip"            the profile of `darius run follow-up` (0.47.0)
 *
 * Version 3 (docs/concept.md, "Marker v3") keeps rituals and
 * policies in git. It adds a required root `tz` (an IANA
 * zone), `[policies.<name>]` and `[rituals.<slug>]`:
 *
 *   tz = "Europe/Berlin"               the zone of every ritual's `at` and day
 *   kinds = ["ritual", "vigil"]        optional: the kinds the store owns (below)
 *   icon = "🎯"                        optional: the workspace icon (below)
 *   [policies.read-only]               mode, may, hold, notes, on_hold, follow_up_may
 *   [rituals.daily-report]             title, skill, and optionally cadence,
 *   at = "07:00"                       anchor, at, tz, from, args, timeout,
 *   skill = "daily-report"             profile, model, max_turns, follow_up, and either
 *   args = "--site acme"               `policy` or mode, may, hold, notes, on_hold, follow_up_may
 *   policy = "read-only"
 *   notes = "Reports only."            optional next to `policy`, see below
 *   may_extra = ["Bash(git log *)"]    adds to the policy's may (or the own may)
 *   hold_extra = ['\bpush\b']          adds to the policy's hold (or the own hold)
 *   follow_up_may_extra = [...]        adds to the policy's follow_up_may (or the own)
 *
 * `kinds` (v = 3 only) says which kinds the darius store owns in this
 * project. The only valid values are `["ritual"]` (the default),
 * `["ritual", "vigil"]` and `["ritual", "vigil", "milestone"]`. `vigil`: the
 * store owns this project's vigils. `milestone`: the store owns the whole
 * tracker tree (milestones, specs, worklogs, archive). A host on an older
 * darius refuses the unknown key, so update every host first.
 *
 * `icon` (v = 3 only, 0.70.0) is the workspace icon the web app shows next
 * to the project name. It is one emoji (`icon = "🎯"`: one grapheme with a
 * pictographic character, a flag or a keycap, at most 16 UTF-16 units) or a
 * path to an image in the repo (`icon = "assets/logo.svg"`: relative, no `..`
 * part, no backslash, no control characters, at most 200 characters, ending
 * in .svg, .png or .webp). Anything else is an error. The parser checks the
 * text only; `marker check` and the web check the file. A host on an older
 * darius refuses the unknown key and skips the project, so update every
 * host before a marker with `icon` is pulled.
 *
 * `args` is input for the skill, one line of at most 256 characters. The
 * run prompt passes it on under `## Arguments`. It is part of the definition
 * hash and is mirrored into the store item, so every host must run 0.57.0
 * before a marker uses it.
 *
 * `may_extra` and `hold_extra` only add: the effective `may` is the base
 * `may` and then the extra rules, the effective `hold` the same, each with
 * duplicates dropped and the first place kept. They can never remove a
 * rule, so a ritual never has fewer `hold` patterns than its base policy.
 * The ritual's `policy` holds the effective lists, so reconcile, the hash,
 * the run, export and the web all read one resolved policy.
 *
 * `on_hold = "stop" | "deny"` (0.66.0) says what a hold-list match does in
 * a run. "stop", the default, holds the run until a person answers. "deny"
 * refuses that one call and the run goes on; the model records it as a
 * needs-decision item. It is part of the policy: a ritual that names a
 * `policy` takes the policy's, and setting it next to `policy` is an error,
 * as for `mode`, `may` and `hold`. "stop" is stored as no key, so the
 * definition hash of a ritual without it does not change.
 *
 * `follow_up_may` (0.69.0) lists rules that only a follow-up run of the
 * ritual may use, on top of `may`: the writes an approved proposal needs,
 * which the scheduled run must not make. It is part of the policy, like
 * `may`: next to `policy` it is an error, and `follow_up_may_extra` adds to
 * the named policy's list. A scheduled run never sees it; `hold` still wins
 * over it. An empty list is stored as no key, so the definition hash of a
 * ritual without it does not change.
 *
 * `follow_up = "headless" | "attended"` (0.69.0) is a ritual key: how a
 * follow-up of the ritual runs. "attended", the default, opens a herdr tab;
 * "headless" runs without herdr, as `--headless` does. "attended" is stored
 * as no key, so the hash of a ritual without it does not change.
 *
 * `candle_deliver = ["push", "email"]` (0.108.0) is a ritual key: the channels
 * for the candles that a run of the ritual lights. `[]` means the app only.
 * Absent means the default, push, and is stored as no key, so the hash of a
 * ritual without it does not change. A host older than 0.108.0 refuses the key.
 *
 * `report_deliver = ["email"]` (0.127.0) is a ritual key: a complete run of the
 * ritual sends its findings as a report mail (src/core/report-email.ts). `email`
 * is the only channel. Absent and `[]` both mean no report mail and are stored
 * as no key, so the hash of a ritual without it does not change. A host older
 * than 0.127.0 refuses the key.
 *
 * The box keys (0.117.0) say what a run of the ritual may do in the box
 * (`[run] sandbox = "box"`, src/core/box.ts): `net = "public" | "listed" |
 * "none"`, `reach = ["host:port", ...]`, `writable = ["~/path", ...]`,
 * `ssh_agent = true` and `tools = ["gh", "aws"]`. A profile's
 * `env_pass = ["NAME"]` passes those variables into the box. An unknown
 * value, a `writable` path in or holding a protected path, or an `env_pass`
 * name the box sets itself is an error with its line. Absent keys are stored
 * as no key, so the hash of a ritual without them does not change. A host
 * older than 0.117.0 refuses the keys, and one older than 0.124.0 refuses
 * `"aws"` in `tools`.
 *
 * `sandbox = "off"` (0.124.0) opts one ritual out of the box: on a host with
 * `[run] sandbox = "box"` it runs as on an `off` host. Any other value is an
 * error with its line. It is the operator's, in a reviewed commit: the box
 * mounts `.darius.toml` read-only, so a boxed run cannot add it for a later
 * run. A host older than 0.124.0 refuses the key.
 *
 * `[email] to = ["ops@example.com"]` (v = 3 only, 0.128.0) is a project key:
 * the recipients of this project's candle and report mail, in the address
 * grammar of `email.json` (src/core/email-address.ts). It replaces the host's
 * default `to` for this project; `to = []` means no mail for it. Absent: the
 * host's default. The sending host reads it at send time from its own
 * checkout (src/core/email-recipients.ts); it is never mirrored into the
 * store. No error here quotes an address. The box mounts `.darius.toml`
 * read-only, so a boxed run cannot choose its recipients. A host older than
 * 0.128.0 refuses the section, so update every host first.
 *
 * `[orders]` (v = 3 only, 0.155.0) turns on orders for the project
 * (src/core/orders.ts): `ritual = "<slug>"` names an on-demand ritual (no
 * cadence) in mode act whose skill, policy, profile and box keys every order
 * run uses; `base = "<branch>"` (optional) is where a new worktree starts,
 * else the checkout's HEAD; `per_day = <n>` (optional, default 20) caps
 * `order add` plus `order continue` per day. A ritual it does not name, one
 * with a cadence, or one not in mode act is an error with its line. A host
 * older than 0.155.0 refuses the section.
 *
 * `notes` is advice for the prompt, not a gate, so a ritual that names a
 * `policy` may carry its own `notes` (0.58.0). The effective notes are the
 * policy's notes, a blank line, then the ritual's. `mode`, `may` and `hold`
 * are gates: next to `policy` they are an error.
 *
 * A file with profiles or defaults must say `v = 2` or `v = 3`. Rituals,
 * policies and `tz` need `v = 3`. An older darius refuses a newer
 * file with its "upgrade darius" error, so a host that cannot read the
 * tables skips the project instead of running it with the wrong ones.
 *
 * `max_mode` is a review gate, not a trust boundary: anyone with a bucket key
 * can already write the Commands darius runs. It moves the step up to `act`
 * into a reviewed commit. run-due skips a ritual above the ceiling
 * (`policy-capped`), and `ritual add|set --mode` refuses one.
 *
 * Parsing is strict. An unknown key, a section, or a newer `v` is an error
 * that names the file and line, so a typo such as `max-mode` cannot silently
 * lift the ceiling.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { isEmailAddress } from "./email-address.ts";
import { BOX_NETS, BOX_TOOLS, envPassProblem, hostPortText, parseHostPort, writableProblem, type BoxNet, type BoxTool, type ProtectedDirs } from "./box.ts";
import type { OwnedKind } from "./kinds.ts";
import { isRunLoginKind, isSurfaceId, isWatchSetting, loginOrderProblem, toLoginOrder, type LoginSetting, type Policy, type ProfileFields } from "./model.ts";
import { parseToml, type TomlDocument, type TomlValue } from "./toml.ts";
import { isZone } from "./zone.ts";

export const MARKER_FILE = ".darius.toml";
/** The `v` `darius init` writes (from 0.54.0: 3, with the host's `tz`). */
export const MARKER_VERSION = 3;
/** The newest `v` this darius reads. 1, 2 and 3 are all read. */
export const MARKER_MAX_VERSION = 3;
const PROFILES_VERSION = 2;
const REPO_VERSION = 3;

export type Mode = Policy["mode"];

/** What a hold-list match does in a run (0.66.0): absent or "stop" holds the run, "deny" refuses the one call. */
export type OnHold = "stop" | "deny";

/** A `[policies.<name>]` table, or the policy a repo ritual resolves to. */
export interface MarkerPolicy {
  mode: Mode;
  may: string[];
  hold: string[];
  notes?: string;
  /** Only "deny" is kept; "stop" is the default and is stored as no key. */
  on_hold?: "deny";
  /** Rules only a follow-up run may use (0.69.0). Absent when empty. */
  follow_up_may?: string[];
}

/** A ritual's `may_extra` and `hold_extra` as written: rules it adds to its base policy. */
export interface PolicyExtra {
  may: string[];
  hold: string[];
}

/** One `[rituals.<slug>]` table with its policy inlined and its defaults filled. */
export interface RepoRitual {
  slug: string;
  title: string;
  /** Absent means on demand: never due by schedule. */
  cadence?: string;
  anchor: "due" | "completion";
  at?: string;
  tz?: string;
  from?: string;
  skill: string;
  /** Input for the skill, one line (`args = "--site acme"`). The run prompt passes it on; it is not procedure. */
  args?: string;
  timeoutMs?: number;
  profile?: string;
  model?: string;
  maxTurns?: number;
  /** `follow_up = "headless"` (0.69.0): a follow-up runs without herdr. Absent: attended. */
  followUp?: "headless";
  /**
   * `candle_deliver` (0.108.0): the channels for the candles a run of this ritual
   * lights, `["push"]`, `["email"]` or both. `[]` means the app only. Absent:
   * the default, push. It is the one place a run's candle channel is chosen, so a
   * model cannot raise its own.
   */
  candleDeliver?: string[];
  /**
   * `report_deliver` (0.127.0): the channels a complete run of this ritual sends
   * its report on, `["email"]`. Absent or `[]` in the file: no key, no report.
   * The one place a report is asked for, so a run cannot ask for its own.
   */
  reportDeliver?: string[];
  /** `net` (0.117.0): what a run in the box may reach. Absent: "public". */
  net?: BoxNet;
  /** `reach` (0.117.0): `host:port` pairs a run in the box may reach, lower case, deduped. */
  reach?: string[];
  /** `writable` (0.117.0): paths a run in the box may write, as written (`~/...` or absolute). */
  writable?: string[];
  /** `ssh_agent = true` (0.117.0): the run in the box gets the ssh agent. */
  sshAgent?: true;
  /** `tools` (0.117.0): logins the box shows; `gh` unmasks `~/.config/gh/hosts.yml`, `aws` (0.124.0) `~/.aws/credentials`. */
  tools?: BoxTool[];
  /**
   * `sandbox = "off"` (0.124.0): on a host with `[run] sandbox = "box"` this
   * ritual runs with no box and no mask, and skips the box check gate. No
   * effect on an `off` or `mask` host. The operator sets it in a reviewed
   * commit; the box keeps `.darius.toml` read-only, so a run cannot add it.
   */
  sandbox?: "off";
  /** The `[policies.*]` name, for display. */
  policyName?: string;
  /** `may_extra` and `hold_extra` as written, when either is. Already in `policy`; for display only. */
  policyExtra?: PolicyExtra;
  /** The ritual's own `notes` when it also names a `policy`. Already joined into `policy.notes`; for the length warning only. */
  ownNotes?: string;
  /** The effective policy: the base lists plus the extras, deduped. */
  policy: MarkerPolicy;
  /** The `[rituals.<slug>]` header line, for messages. */
  line: number;
}

/**
 * A root `icon` as parsed: one emoji, or the path of an image file relative
 * to the checkout root. The path is checked as text only; whether the file is
 * there and is a real image is for `readWorkspaceIcon` (src/web/workspace-icon.ts).
 */
export type MarkerIcon = { kind: "emoji"; text: string } | { kind: "image"; path: string };

export interface Marker {
  /** The directory holding the file: the checkout root. */
  dir: string;
  file: string;
  /** The file's `v`: 1 when absent. */
  version: 1 | 2 | 3;
  project: string;
  maxMode?: Mode;
  /** Root `tz`: required in a v3 file, absent below it. */
  tz?: string;
  /**
   * Root `kinds` (v3 only): the kinds the darius store owns in this project.
   * `["ritual"]` when the key is absent. `vigil` means the store owns this
   * project's vigils. `milestone` means the store owns the whole tracker tree
   * (milestones, specs, worklogs, archive).
   */
  kinds: readonly OwnedKind[];
  /** Root `icon` (v3 only, 0.70.0): the workspace icon. Absent when the key is. */
  icon?: MarkerIcon;
  /** `[rituals.<slug>]` tables in file order. Empty below v3. */
  rituals: RepoRitual[];
  /** `[policies.<name>]` tables, by name. Empty below v3. */
  policies: Record<string, MarkerPolicy>;
  /** `[profiles.<name>]` tables, by name. Empty for a v1 file. */
  profiles: Record<string, ProfileFields>;
  /** `[defaults] ritual`. */
  defaultRitual?: string;
  /** `[defaults] follow_up`: the profile a follow-up run uses, over the ritual's. */
  defaultFollowUp?: string;
  /**
   * `[email] to` (v3 only, 0.128.0): this project's mail recipients, deduped.
   * `[]` means no mail. Absent when the key is: the host's default applies.
   */
  emailTo?: string[];
  /** `[orders]` (v3 only, 0.155.0): orders are on, with this ritual's walls. Absent when the section is. */
  orders?: MarkerOrders;
}

/** The `[orders]` table as parsed (0.155.0). */
export interface MarkerOrders {
  ritual: string;
  base?: string;
  /** `per_day`: at most this many `order add` plus `order continue` per day. */
  perDay: number;
  /** The `[orders]` header line, for messages. */
  line: number;
}

/** `per_day` when the key is absent. */
export const ORDERS_PER_DAY = 20;

const KEYS: ReadonlySet<string> = new Set(["v", "project", "max_mode", "tz", "kinds", "icon"]);
/** The longest emoji `icon`, in UTF-16 code units: room for a ZWJ family or a subdivision flag. */
export const MAX_ICON_EMOJI_UNITS = 16;
/** The longest image path `icon`, in characters. */
export const MAX_ICON_PATH_LENGTH = 200;
/** The image types an `icon` path may name, by its extension (lowercase, without the dot). */
export const ICON_IMAGE_EXTENSIONS = ["svg", "png", "webp"] as const;
export type IconImageExtension = (typeof ICON_IMAGE_EXTENSIONS)[number];
const PICTOGRAPHIC = /\p{Extended_Pictographic}/u;
const FLAG_PAIR = /^\p{Regional_Indicator}{2}$/u;
const KEYCAP = /^[0-9#*]️?⃣$/u;
/** A control character: C0 (NUL included), DEL or C1. */
const CONTROL = /\p{Cc}/u;
const ICON_EXAMPLES = 'for example icon = "🎯" or icon = "assets/logo.svg"';
/** The only valid `kinds` lists, in this order: each one adds a kind to the one before. */
const VALID_KINDS: readonly (readonly OwnedKind[])[] = [["ritual"], ["ritual", "vigil"], ["ritual", "vigil", "milestone"]];
const ABSENT_KINDS: readonly OwnedKind[] = ["ritual"];
const PROFILE_KEYS: ReadonlySet<string> = new Set(["harness", "model", "effort", "permissions", "surface", "max_turns", "args", "env_pass", "login", "max_usd", "watch"]);
const DEFAULTS_KEYS: ReadonlySet<string> = new Set(["ritual", "follow_up"]);
const EMAIL_KEYS: ReadonlySet<string> = new Set(["to"]);
const EMAIL_SECTION = "email";
const ORDERS_SECTION = "orders";
const ORDERS_KEYS: ReadonlySet<string> = new Set(["ritual", "base", "per_day"]);
/** A branch name `base` may give: no space, no `..`, no leading `-`, nothing git refuses in a ref. */
const BRANCH_TEXT = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)[A-Za-z0-9._/-]{1,200}(?<![./])$/u;
const RITUAL_KEYS: ReadonlySet<string> = new Set([
  "title", "cadence", "anchor", "at", "tz", "from", "skill", "args", "timeout", "profile", "model", "max_turns",
  "policy", "mode", "may", "hold", "notes", "on_hold", "may_extra", "hold_extra",
  "follow_up_may", "follow_up_may_extra", "follow_up", "candle_deliver", "report_deliver",
  "net", "reach", "writable", "ssh_agent", "tools", "sandbox",
]);
/** The channels a candle notice can use. `src/core/alerts.ts` sends on them; `candle light --deliver` takes the same words. */
const CANDLE_CHANNELS: readonly string[] = ["push", "email"];
/** The channels a run report can use (0.127.0). `src/core/alerts.ts` sends on them. */
const REPORT_CHANNELS: readonly string[] = ["email"];
const POLICY_TABLE_KEYS: ReadonlySet<string> = new Set(["mode", "may", "hold", "notes", "on_hold", "follow_up_may"]);
const PROFILE_NAME = /^[a-z0-9][a-z0-9._-]{0,127}$/u;
/** A repo ritual's slug. No dots: the TOML subset allows one dot in a header, the table separator. */
export const REPO_SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/u;
const SKILL_NAME = /^[a-z0-9][a-z0-9._-]{0,127}$/u;
const CADENCE_TEXT = /^(\d+)[dwm]$/u;
const AT_TEXT = /^([01]\d|2[0-3]):[0-5]\d$/u;
const DATE_TEXT = /^(\d{4})-(\d{2})-(\d{2})$/u;
const TIMEOUT_TEXT = /^(\d+)(m|h)$/u;
const MAX_TIMEOUT_MINUTES = 12 * 60;
/** The longest `args` text of a ritual, in characters. */
export const MAX_ARGS_LENGTH = 256;
/**
 * A Claude Code permission rule: a bare tool name, or `Tool(pattern)`. A
 * name may hold `-` after its first character (0.66.0), as an MCP tool of a
 * server with a hyphen in its name does: `mcp__some-server__get_thing`.
 */
export const PERMISSION_RULE_RE = /^[A-Za-z_][A-Za-z0-9_-]*(\([^]*\))?$/u;
const MODES: readonly Mode[] = ["off", "report", "act"];
const MAX_SEARCH_DEPTH = 64;

function isText(value: TomlValue | undefined): value is string {
  return typeof value === "string";
}

/** An amount of US dollars above 0: a whole number, or a quoted decimal (the TOML reader has no floats). */
function usdAmount(value: TomlValue): number | undefined {
  let amount = Number.NaN;
  if (isText(value) && /^\d+(?:\.\d+)?$/u.test(value)) amount = Number(value);
  if (isTomlNumber(value)) amount = value;
  return Number.isFinite(amount) && amount > 0 ? amount : undefined;
}

function isTomlNumber(value: TomlValue): value is number {
  return typeof value === "number";
}

function isPositiveInteger(value: TomlValue): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function isMode(value: TomlValue): value is Mode {
  return typeof value === "string" && MODES.some((mode) => mode === value);
}

function where(file: string, line: number | undefined): string {
  return line === undefined ? file : `${file}:${String(line)}`;
}

type Lines = Readonly<Record<string, number>>;

function checkKeys(table: Readonly<Record<string, TomlValue>>, known: ReadonlySet<string>, at: { file: string; lines: Lines; prefix: string }): void {
  for (const key of Object.keys(table)) {
    if (!known.has(key)) {
      const line = at.lines[at.prefix === "" ? key : `${at.prefix}.${key}`];
      throw new Error(`${where(at.file, line)}: unknown key "${key}" (known: ${[...known].join(", ")})`);
    }
  }
}

/** A profile's `login`: one source as text, or a list of distinct sources (0.147.0). `fail` gets the reason after a colon, or nothing. */
function decodeLogin(value: TomlValue, fail: (why: string) => Error): LoginSetting {
  if (isText(value)) {
    if (!isRunLoginKind(value)) throw fail("");
    return value;
  }
  if (!Array.isArray(value)) throw fail("");
  const problem = loginOrderProblem(value);
  if (problem !== undefined) throw fail(`: ${problem}`);
  return toLoginOrder(value);
}

/** One `[profiles.<name>]` table as ProfileFields. Shapes only; the harness checks come at resolution. */
function decodeProfile(table: Readonly<Record<string, TomlValue>>, at: { file: string; lines: Lines; prefix: string }): ProfileFields {
  checkKeys(table, PROFILE_KEYS, at);
  const fail = (key: string, expected: string): Error => new Error(`${where(at.file, at.lines[`${at.prefix}.${key}`])}: ${key} must be ${expected}`);
  const fields: ProfileFields = {};
  for (const key of ["harness", "model", "effort"] as const) {
    const value = table[key];
    if (value === undefined) continue;
    if (!isText(value)) throw fail(key, "a string");
    fields[key] = value;
  }
  const { permissions, surface, max_turns: maxTurns, args, login, max_usd: maxUsd, watch } = table;
  if (login !== undefined) fields.login = decodeLogin(login, (why) => fail("login", `"key" or "plan", or a list such as ["plan", "key"]${why}`));
  if (maxUsd !== undefined) {
    const amount = usdAmount(maxUsd);
    if (amount === undefined) throw fail("max_usd", 'US dollars above 0: a whole number such as 2, or a quoted decimal such as "0.50"');
    fields.max_usd = amount;
  }
  if (permissions !== undefined) {
    if (permissions !== "gated" && permissions !== "skip") throw fail("permissions", '"gated" or "skip"');
    fields.permissions = permissions;
  }
  if (surface !== undefined) {
    if (!isText(surface) || !isSurfaceId(surface)) throw fail("surface", '"headless", "herdr" or "hc"');
    fields.surface = surface;
  }
  if (watch !== undefined) {
    if (!isText(watch) || !isWatchSetting(watch)) throw fail("watch", '"hc" or "off"');
    fields.watch = watch;
  }
  if (maxTurns !== undefined) {
    if (!isPositiveInteger(maxTurns)) throw fail("max_turns", "a positive integer");
    fields.max_turns = maxTurns;
  }
  if (args !== undefined) {
    if (!Array.isArray(args)) throw fail("args", 'a list of strings: args = ["--flag"]');
    fields.args = [...args];
  }
  const envPass: unknown = table.env_pass;
  if (envPass !== undefined) {
    if (!Array.isArray(envPass)) throw fail("env_pass", 'a list of variable names: env_pass = ["ACME_TOKEN"]');
    const names: string[] = [];
    for (const name of envPass) {
      const problem = isText(name) ? envPassProblem(name) : `${JSON.stringify(name)} is not a name`;
      if (problem !== undefined) throw fail("env_pass", `a list of variable names the box may pass in, but ${problem}`);
      if (isText(name) && !names.includes(name)) names.push(name);
    }
    if (names.length > 0) fields.env_pass = names;
  }
  return fields;
}

/** `[defaults] <key>` when set: it must name a profile. */
function profileName(table: Readonly<Record<string, TomlValue>>, key: string, at: { file: string; lines: Lines }): string | undefined {
  const value = table[key];
  if (value === undefined) return undefined;
  if (!isText(value) || !PROFILE_NAME.test(value)) throw new Error(`${where(at.file, at.lines[`defaults.${key}`])}: ${key} must name a profile`);
  return value;
}

type Table = Readonly<Record<string, TomlValue>>;

interface Source {
  file: string;
  lines: Lines;
  sectionLines: Lines;
}

function isTextList(value: TomlValue): value is readonly string[] {
  return Array.isArray(value);
}

function isRealDate(text: string): boolean {
  const match = DATE_TEXT.exec(text);
  if (match === null) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function validRegex(pattern: string): boolean {
  try {
    return new RegExp(pattern, "u") instanceof RegExp;
  } catch {
    return false;
  }
}

/** The `[policies.*]` and `[rituals.*]` shared fields: mode, may, hold, notes, on_hold, follow_up_may. */
interface Rules {
  mode?: Mode;
  may?: string[];
  hold?: string[];
  notes?: string;
  onHold?: "deny";
  followUpMay?: string[];
}

type Fail = (key: string, expected: string) => Error;

function failAt(section: string, source: Source): Fail {
  return (key, expected) => new Error(`${where(source.file, source.lines[`${section}.${key}`])}: ${key} must be ${expected}`);
}

/** A `may` or `may_extra` value: a list of Claude Code permission rules. */
function decodeMay(value: TomlValue, key: string, fail: Fail): string[] {
  if (!isTextList(value)) throw fail(key, `a list of strings: ${key} = ["Bash(date *)"]`);
  const bad = value.find((rule) => !PERMISSION_RULE_RE.test(rule));
  if (bad !== undefined) throw fail(key, `a list of Claude Code permission rules ("Tool" or "Tool(pattern)"), got "${bad}"`);
  return [...value];
}

/** A `hold` or `hold_extra` value: a list of patterns that compile with the `u` flag. */
function decodeHold(value: TomlValue, key: string, fail: Fail): string[] {
  if (!isTextList(value)) throw fail(key, "a list of regular expressions");
  const bad = value.find((pattern) => !validRegex(pattern));
  if (bad !== undefined) throw fail(key, `a list of regular expressions that compile, got "${bad}"`);
  return [...value];
}

function decodeRules(table: Table, section: string, source: Source): Rules {
  const fail = failAt(section, source);
  const rules: Rules = {};
  const { mode, may, hold, notes, on_hold: onHold, follow_up_may: followUpMay } = table;
  if (mode !== undefined) {
    if (!isMode(mode)) throw fail("mode", '"off", "report" or "act"');
    rules.mode = mode;
  }
  if (may !== undefined) rules.may = decodeMay(may, "may", fail);
  if (hold !== undefined) rules.hold = decodeHold(hold, "hold", fail);
  if (notes !== undefined) {
    if (!isText(notes)) throw fail("notes", "a string");
    rules.notes = notes;
  }
  if (onHold !== undefined) {
    if (onHold !== "stop" && onHold !== "deny") throw fail("on_hold", '"stop" or "deny"');
    if (onHold === "deny") rules.onHold = onHold;
  }
  if (followUpMay !== undefined) rules.followUpMay = decodeMay(followUpMay, "follow_up_may", fail);
  return rules;
}

/** One `[policies.<name>]` table. `mode` is required here. */
function decodePolicyTable(table: Table, section: string, source: Source): MarkerPolicy {
  checkKeys(table, POLICY_TABLE_KEYS, { file: source.file, lines: source.lines, prefix: section });
  const rules = decodeRules(table, section, source);
  if (rules.mode === undefined) {
    throw new Error(`${where(source.file, source.sectionLines[section])}: [${section}] needs mode = "off", "report" or "act"`);
  }
  const policy: MarkerPolicy = { mode: rules.mode, may: rules.may ?? [], hold: rules.hold ?? [] };
  if (rules.notes !== undefined) policy.notes = rules.notes;
  if (rules.onHold !== undefined) policy.on_hold = rules.onHold;
  if (rules.followUpMay !== undefined && rules.followUpMay.length > 0) policy.follow_up_may = [...new Set(rules.followUpMay)];
  return policy;
}

/** A string key of a ritual table when set: a non-empty string matching `pattern` when one is given. */
function ritualText(table: Table, key: string, at: { section: string; source: Source }, check?: { pattern: RegExp; expected: string }): string | undefined {
  const value = table[key];
  if (value === undefined) return undefined;
  const line = at.source.lines[`${at.section}.${key}`];
  if (!isText(value) || value === "") {
    throw new Error(`${where(at.source.file, line)}: ${key} must be ${check?.expected ?? "a non-empty string"}`);
  }
  if (check !== undefined && !check.pattern.test(value)) {
    throw new Error(`${where(at.source.file, line)}: ${key} must be ${check.expected}, got "${value}"`);
  }
  return value;
}

/** A ritual's `args`: a non-empty one-line string of at most 256 characters. */
function decodeArgs(table: Table, at: { section: string; source: Source }): string | undefined {
  const value = table.args;
  if (value === undefined) return undefined;
  const line = at.source.lines[`${at.section}.args`];
  const fail = (expected: string): Error => new Error(`${where(at.source.file, line)}: args must be ${expected}`);
  if (!isText(value)) throw fail('a string: args = "--site acme"');
  if (value === "") throw fail("not empty; leave the key out for no arguments");
  if (value.includes("\n") || value.includes("\r")) throw fail("one line, with no newline");
  if (value.length > MAX_ARGS_LENGTH) throw fail(`at most ${String(MAX_ARGS_LENGTH)} characters, got ${String(value.length)}`);
  return value;
}

/** A ritual's `candle_deliver`: a list of `push` and `email`, empty for the app only; undefined when the key is absent. */
function decodeCandleDeliver(table: Table, at: { section: string; source: Source }): string[] | undefined {
  const value: unknown = table.candle_deliver;
  if (value === undefined) return undefined;
  const line = at.source.lines[`${at.section}.candle_deliver`];
  const fail = (expected: string): Error => new Error(`${where(at.source.file, line)}: candle_deliver must be ${expected}`);
  if (!Array.isArray(value)) throw fail('a list: candle_deliver = ["push", "email"], or [] for the app only');
  const channels: string[] = [];
  for (const entry of value) {
    if (!isText(entry) || !CANDLE_CHANNELS.includes(entry)) throw fail(`a list of ${CANDLE_CHANNELS.join(" and ")}, got ${JSON.stringify(entry)}`);
    if (!channels.includes(entry)) channels.push(entry);
  }
  return channels;
}

/** A ritual's `report_deliver`: a list of `email`; undefined when the key is absent or the list is empty, both of which mean no report. */
function decodeReportDeliver(table: Table, at: { section: string; source: Source }): string[] | undefined {
  const value: unknown = table.report_deliver;
  if (value === undefined) return undefined;
  const line = at.source.lines[`${at.section}.report_deliver`];
  const fail = (expected: string): Error => new Error(`${where(at.source.file, line)}: report_deliver must be ${expected}`);
  if (!Array.isArray(value)) throw fail('a list: report_deliver = ["email"], or [] for no report');
  const channels: string[] = [];
  for (const entry of value) {
    if (!isText(entry) || !REPORT_CHANNELS.includes(entry)) throw fail(`a list of ${REPORT_CHANNELS.join(" and ")}, got ${JSON.stringify(entry)}`);
    if (!channels.includes(entry)) channels.push(entry);
  }
  return channels.length === 0 ? undefined : channels;
}

/** An env value, where an empty string counts as unset, as in src/core/paths.ts. */
function envOr(name: string, fallback: string): string {
  const value = process.env[name];
  return value === undefined || value === "" ? fallback : value;
}

/**
 * The dirs a ritual's `writable` is checked against at load. src/core/paths.ts
 * owns these locations, but it imports this file; the same env overrides and
 * defaults are read here. `protectedPaths` adds the home defaults in any case.
 */
function markerProtectedDirs(): ProtectedDirs {
  const home = homedir();
  const dirs: ProtectedDirs = {
    home,
    store: envOr("DARIUS_STATE_DIR", join(home, ".local", "share", "darius")),
    config: envOr("DARIUS_CONFIG_DIR", join(home, ".config", "darius")),
    app: envOr("DARIUS_APP_DIR", join(home, ".local", "opt", "darius")),
  };
  const runtimeDir = process.env.XDG_RUNTIME_DIR;
  if (runtimeDir?.startsWith("/") === true) dirs.runtimeDir = runtimeDir;
  return dirs;
}

/** A list key of a ritual or profile table: each entry a string, deduped, first place kept. undefined when absent. */
function textList(table: Table, key: string, fail: (expected: string) => Error, expected: string): string[] | undefined {
  const value: unknown = table[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw fail(expected);
  const list: string[] = [];
  for (const entry of value) {
    if (!isText(entry)) throw fail(expected);
    if (!list.includes(entry)) list.push(entry);
  }
  return list;
}

/** The box keys of a ritual table (0.117.0), each checked; absent keys stay absent. */
function decodeBoxKeys(table: Table, at: { section: string; source: Source }): Pick<RepoRitual, "net" | "reach" | "writable" | "sshAgent" | "tools" | "sandbox"> {
  const failFor = (key: string) => (expected: string): Error => new Error(`${where(at.source.file, at.source.lines[`${at.section}.${key}`])}: ${key} must be ${expected}`);
  const keys: Pick<RepoRitual, "net" | "reach" | "writable" | "sshAgent" | "tools" | "sandbox"> = {};
  const { net, ssh_agent: sshAgent, sandbox } = table;
  if (sandbox !== undefined) {
    if (sandbox !== "off") throw failFor("sandbox")(`"off", got ${JSON.stringify(sandbox)}; leave the key out to use the host's sandbox`);
    keys.sandbox = "off";
  }
  if (net !== undefined) {
    const known = BOX_NETS.find((value) => value === net);
    if (known === undefined) throw failFor("net")(`"public", "listed" or "none", got ${JSON.stringify(net)}`);
    keys.net = known;
  }
  const reach = textList(table, "reach", failFor("reach"), 'a list of "host:port" pairs: reach = ["git.example.com:22"]');
  if (reach !== undefined) {
    const pairs: string[] = [];
    for (const entry of reach) {
      let text: string;
      try {
        text = hostPortText(parseHostPort(entry));
      } catch (cause) {
        throw failFor("reach")(`a list of "host:port" pairs, but ${cause instanceof Error ? cause.message : String(cause)}`);
      }
      if (!pairs.includes(text)) pairs.push(text);
    }
    if (pairs.length > 0) keys.reach = pairs;
  }
  const writable = textList(table, "writable", failFor("writable"), 'a list of paths: writable = ["~/.cache/acme"]');
  if (writable !== undefined) {
    const dirs = markerProtectedDirs();
    for (const path of writable) {
      const problem = writableProblem(path, dirs);
      if (problem !== undefined) throw failFor("writable")(`a list of paths the box may write, but "${path}" is refused: ${problem}`);
    }
    if (writable.length > 0) keys.writable = writable;
  }
  if (sshAgent !== undefined) {
    if (sshAgent !== true) throw failFor("ssh_agent")("true; leave the key out for no agent");
    keys.sshAgent = true;
  }
  const tools = textList(table, "tools", failFor("tools"), `a list of ${BOX_TOOLS.join(", ")}`);
  if (tools !== undefined) {
    const known: BoxTool[] = [];
    for (const tool of tools) {
      const found = BOX_TOOLS.find((name) => name === tool);
      if (found === undefined) throw failFor("tools")(`a list of ${BOX_TOOLS.join(", ")}, got "${tool}"`);
      known.push(found);
    }
    if (known.length > 0) keys.tools = known;
  }
  return keys;
}

function decodeTimeout(table: Table, at: { section: string; source: Source }): number | undefined {
  const text = ritualText(table, "timeout", at, { pattern: TIMEOUT_TEXT, expected: 'like "30m" or "2h"' });
  if (text === undefined) return undefined;
  const match = TIMEOUT_TEXT.exec(text);
  const minutes = Number(match?.[1] ?? "0") * (match?.[2] === "h" ? 60 : 1);
  if (minutes < 1 || minutes > MAX_TIMEOUT_MINUTES) {
    throw new Error(`${where(at.source.file, at.source.lines[`${at.section}.timeout`])}: timeout must be from "1m" to "12h", got "${text}"`);
  }
  return minutes * 60_000;
}

interface ResolvedPolicy {
  policy: MarkerPolicy;
  policyName?: string;
  policyExtra?: PolicyExtra;
  ownNotes?: string;
}

/** `base`, then each entry of `extra` it does not hold yet. Duplicates go; the first place stays. */
function addRules(base: readonly string[], extra: readonly string[]): string[] {
  return [...new Set([...base, ...extra])];
}

/** `may_extra` and `hold_extra` of a ritual table, when either is written. */
function decodeExtra(table: Table, section: string, source: Source): PolicyExtra | undefined {
  const { may_extra: mayExtra, hold_extra: holdExtra } = table;
  if (mayExtra === undefined && holdExtra === undefined) return undefined;
  const fail = failAt(section, source);
  return {
    may: mayExtra === undefined ? [] : decodeMay(mayExtra, "may_extra", fail),
    hold: holdExtra === undefined ? [] : decodeHold(holdExtra, "hold_extra", fail),
  };
}

/**
 * The effective policy of a ritual: `base` with the extras added. Mode
 * stays the base's. Every base rule stays, in its place: an extra can
 * only add, so `hold` never loses a pattern. Notes are the base's; a ritual
 * that names a policy appends its own after that (`resolveRitualPolicy`).
 */
function withExtra(base: MarkerPolicy, extra: PolicyExtra | undefined, followUpExtra: readonly string[] = []): ResolvedPolicy {
  const policy: MarkerPolicy = { mode: base.mode, may: addRules(base.may, extra?.may ?? []), hold: addRules(base.hold, extra?.hold ?? []) };
  if (base.notes !== undefined) policy.notes = base.notes;
  if (base.on_hold !== undefined) policy.on_hold = base.on_hold;
  const followUpMay = addRules(base.follow_up_may ?? [], followUpExtra);
  if (followUpMay.length > 0) policy.follow_up_may = followUpMay;
  return extra === undefined ? { policy } : { policy, policyExtra: { may: [...extra.may], hold: [...extra.hold] } };
}

/**
 * The policy of a ritual: the named `[policies.*]` table, or its own mode,
 * may, hold and notes; then `may_extra` and `hold_extra` added to it. With a
 * named policy, the ritual's own `notes` follow the policy's, after a blank line.
 */
function resolveRitualPolicy(
  table: Table,
  at: { section: string; source: Source; policies: Readonly<Record<string, MarkerPolicy>> },
): ResolvedPolicy {
  const { section, source } = at;
  const named = table.policy;
  const own = decodeRules(table, section, source);
  const extra = decodeExtra(table, section, source);
  const followUpExtra = table.follow_up_may_extra === undefined ? [] : decodeMay(table.follow_up_may_extra, "follow_up_may_extra", failAt(section, source));
  if (named === undefined) {
    const base: MarkerPolicy = { mode: own.mode ?? "off", may: own.may ?? [], hold: own.hold ?? [] };
    if (own.notes !== undefined) base.notes = own.notes;
    if (own.onHold !== undefined) base.on_hold = own.onHold;
    if (own.followUpMay !== undefined) base.follow_up_may = own.followUpMay;
    return withExtra(base, extra, followUpExtra);
  }
  const line = source.lines[`${section}.policy`];
  if (!isText(named) || named === "") throw new Error(`${where(source.file, line)}: policy must name a [policies.<name>] table`);
  const clash = ["mode", "may", "hold", "on_hold", "follow_up_may"].find((key) => table[key] !== undefined);
  if (clash !== undefined) {
    throw new Error(`${where(source.file, source.lines[`${section}.${clash}`])}: ${clash} cannot be combined with policy = "${named}"; put it in [policies.${named}]`);
  }
  const found = at.policies[named];
  if (found === undefined) throw new Error(`${where(source.file, line)}: policy = "${named}" names no [policies.${named}] table`);
  const resolved = { ...withExtra(found, extra, followUpExtra), policyName: named };
  if (own.notes === undefined) return resolved;
  resolved.policy.notes = found.notes === undefined ? own.notes : `${found.notes}\n\n${own.notes}`;
  return { ...resolved, ownNotes: own.notes };
}

/** `mode` against `max_mode`: above the ceiling, or `act` with none, is an error. */
function checkCeiling(ritual: RepoRitual, section: string, source: Source, maxMode: Mode | undefined): void {
  const { mode } = ritual.policy;
  const key = source.lines[`${section}.mode`] === undefined ? "policy" : "mode";
  const line = where(source.file, source.lines[`${section}.${key}`] ?? source.sectionLines[section]);
  if (mode === "act" && maxMode === undefined) {
    throw new Error(`${line}: mode "act" needs max_mode = "act" at the top of ${MARKER_FILE}`);
  }
  if (maxMode !== undefined && MODE_RANK[mode] > MODE_RANK[maxMode]) {
    throw new Error(`${line}: mode "${mode}" is above max_mode "${maxMode}"`);
  }
}

/** One `[rituals.<slug>]` table as a RepoRitual. */
function decodeRitual(
  slug: string,
  table: Table,
  context: { source: Source; policies: Readonly<Record<string, MarkerPolicy>>; maxMode: Mode | undefined },
): RepoRitual {
  const { source } = context;
  const section = `rituals.${slug}`;
  const header = source.sectionLines[section];
  if (!REPO_SLUG.test(slug)) {
    throw new Error(`${where(source.file, header)}: [${section}]: a ritual slug is lowercase letters, digits, '-' or '_', at most 64 characters`);
  }
  checkKeys(table, RITUAL_KEYS, { file: source.file, lines: source.lines, prefix: section });
  const at = { section, source };
  const missing = (key: string): Error => new Error(`${where(source.file, header)}: [${section}] needs ${key}`);
  const title = ritualText(table, "title", at);
  if (title === undefined) throw missing('title = "<text>"');
  const cadence = ritualText(table, "cadence", at, { pattern: CADENCE_TEXT, expected: 'like "1d", "2w" or "1m"' });
  if (cadence !== undefined && Number.parseInt(cadence, 10) <= 0) {
    throw new Error(`${where(source.file, source.lines[`${section}.cadence`])}: cadence must be above zero, got "${cadence}"`);
  }
  const skill = ritualText(table, "skill", at, { pattern: SKILL_NAME, expected: "a skill name: lowercase letters, digits, '.', '_' or '-'" });
  if (skill === undefined) throw missing('skill = "<name>"');
  const anchor = ritualText(table, "anchor", at);
  if (anchor !== undefined && anchor !== "due" && anchor !== "completion") {
    throw new Error(`${where(source.file, source.lines[`${section}.anchor`])}: anchor must be "due" or "completion", got "${anchor}"`);
  }
  const hhmm = ritualText(table, "at", at, { pattern: AT_TEXT, expected: 'a time "HH:MM", 00:00 to 23:59' });
  const zone = ritualText(table, "tz", at);
  if (zone !== undefined && !isZone(zone)) {
    throw new Error(`${where(source.file, source.lines[`${section}.tz`])}: tz must be an IANA time zone name, got "${zone}"`);
  }
  const from = ritualText(table, "from", at);
  if (from !== undefined && !isRealDate(from)) {
    throw new Error(`${where(source.file, source.lines[`${section}.from`])}: from must be a date "YYYY-MM-DD", got "${from}"`);
  }
  if (cadence === undefined) {
    for (const key of ["at", "from"] as const) {
      if (table[key] !== undefined) {
        throw new Error(`${where(source.file, source.lines[`${section}.${key}`])}: ${key} needs cadence; a ritual without cadence is on demand`);
      }
    }
  }
  const args = decodeArgs(table, at);
  const timeoutMs = decodeTimeout(table, at);
  const profile = ritualText(table, "profile", at, { pattern: PROFILE_NAME, expected: "a profile name" });
  const model = ritualText(table, "model", at);
  const maxTurns = table.max_turns;
  if (maxTurns !== undefined && !isPositiveInteger(maxTurns)) {
    throw new Error(`${where(source.file, source.lines[`${section}.max_turns`])}: max_turns must be a positive integer`);
  }
  const followUp = table.follow_up;
  if (followUp !== undefined && followUp !== "headless" && followUp !== "attended") {
    throw new Error(`${where(source.file, source.lines[`${section}.follow_up`])}: follow_up must be "headless" or "attended"`);
  }
  const candleDeliver = decodeCandleDeliver(table, at);
  const reportDeliver = decodeReportDeliver(table, at);
  const box = decodeBoxKeys(table, at);
  const { policy, policyName, policyExtra, ownNotes } = resolveRitualPolicy(table, { section, source, policies: context.policies });
  const ritual: RepoRitual = { slug, title, anchor: anchor === "completion" ? "completion" : "due", skill, policy, line: header ?? 0 };
  if (cadence !== undefined) ritual.cadence = cadence;
  if (hhmm !== undefined) ritual.at = hhmm;
  if (zone !== undefined) ritual.tz = zone;
  if (from !== undefined) ritual.from = from;
  if (args !== undefined) ritual.args = args;
  if (timeoutMs !== undefined) ritual.timeoutMs = timeoutMs;
  if (profile !== undefined) ritual.profile = profile;
  if (model !== undefined) ritual.model = model;
  if (maxTurns !== undefined) ritual.maxTurns = maxTurns;
  if (followUp === "headless") ritual.followUp = followUp;
  if (candleDeliver !== undefined) ritual.candleDeliver = candleDeliver;
  if (reportDeliver !== undefined) ritual.reportDeliver = reportDeliver;
  Object.assign(ritual, box);
  if (policyName !== undefined) ritual.policyName = policyName;
  if (policyExtra !== undefined) ritual.policyExtra = policyExtra;
  if (ownNotes !== undefined) ritual.ownNotes = ownNotes;
  checkCeiling(ritual, section, source, context.maxMode);
  return ritual;
}

/** The profile, defaults, policy and ritual tables into `marker`. Any other section is an error. */
function decodeSections(document: TomlDocument, file: string, marker: Marker): void {
  const { lines, sectionLines } = document;
  const source: Source = { file, lines, sectionLines };
  const rituals: [string, Table][] = [];
  let orders: Table | undefined;
  for (const [section, table] of Object.entries(document.sections)) {
    const at = { file, lines, prefix: section };
    const firstLine = lines[`${section}.${Object.keys(table)[0] ?? ""}`] ?? sectionLines[section];
    const isProfile = section.startsWith("profiles.");
    const isPolicy = section.startsWith("policies.");
    const isRitual = section.startsWith("rituals.");
    if (!isProfile && !isPolicy && !isRitual && section !== "defaults" && section !== EMAIL_SECTION && section !== ORDERS_SECTION) {
      throw new Error(
        `${where(file, firstLine)}: [${section}] is not a ${MARKER_FILE} section (known: [profiles.<name>], [defaults], [rituals.<slug>], [policies.<name>], [email], [orders])`,
      );
    }
    if (section === ORDERS_SECTION) {
      if (marker.version !== REPO_VERSION) throw new Error(`${where(file, firstLine)}: [orders] needs v = ${String(REPO_VERSION)} at the top of ${MARKER_FILE}`);
      orders = table;
      continue;
    }
    if (section === EMAIL_SECTION) {
      if (marker.version !== REPO_VERSION) throw new Error(`${where(file, firstLine)}: [email] needs v = ${String(REPO_VERSION)} at the top of ${MARKER_FILE}`);
      marker.emailTo = decodeEmailTo(table, source);
      continue;
    }
    if (isPolicy || isRitual) {
      if (marker.version !== REPO_VERSION) {
        throw new Error(`${where(file, firstLine)}: [${section}] needs v = ${String(REPO_VERSION)} at the top of ${MARKER_FILE}`);
      }
      if (isRitual) rituals.push([section.slice("rituals.".length), table]);
      else marker.policies[checkedName(section, "policies.", file, firstLine)] = decodePolicyTable(table, section, source);
      continue;
    }
    if (marker.version < PROFILES_VERSION) {
      throw new Error(`${where(file, firstLine)}: [${section}] needs v = ${String(PROFILES_VERSION)} at the top of ${MARKER_FILE}`);
    }
    if (section === "defaults") {
      checkKeys(table, DEFAULTS_KEYS, at);
      const ritual = profileName(table, "ritual", { file, lines });
      if (ritual !== undefined) marker.defaultRitual = ritual;
      const followUp = profileName(table, "follow_up", { file, lines });
      if (followUp !== undefined) marker.defaultFollowUp = followUp;
      continue;
    }
    marker.profiles[checkedName(section, "profiles.", file, firstLine)] = decodeProfile(table, at);
  }
  for (const [slug, table] of rituals) {
    marker.rituals.push(decodeRitual(slug, table, { source, policies: marker.policies, maxMode: marker.maxMode }));
  }
  if (orders !== undefined) marker.orders = decodeOrders(orders, source, marker.rituals);
}

/**
 * `[orders]` (0.155.0), after the rituals: `ritual` must name one of them,
 * on demand (no cadence) and in mode act, since an order run edits files.
 */
function decodeOrders(table: Table, source: Source, rituals: readonly RepoRitual[]): MarkerOrders {
  checkKeys(table, ORDERS_KEYS, { file: source.file, lines: source.lines, prefix: ORDERS_SECTION });
  const header = source.sectionLines[ORDERS_SECTION] ?? 0;
  const at = (key: string): string => where(source.file, source.lines[`${ORDERS_SECTION}.${key}`] ?? header);
  const slug = table.ritual;
  if (!isText(slug) || slug === "") throw new Error(`${where(source.file, header)}: [orders] needs ritual = "<slug>", an on-demand ritual in mode act`);
  const ritual = rituals.find((one) => one.slug === slug);
  if (ritual === undefined) throw new Error(`${at("ritual")}: [orders] ritual = "${slug}" names no [rituals.${slug}] table`);
  if (ritual.cadence !== undefined) throw new Error(`${at("ritual")}: [orders] ritual "${slug}" has cadence = "${ritual.cadence}"; an order ritual runs on demand only, so remove its cadence`);
  if (ritual.policy.mode !== "act") throw new Error(`${at("ritual")}: [orders] ritual "${slug}" is in mode ${ritual.policy.mode}; an order ritual needs mode "act"`);
  const orders: MarkerOrders = { ritual: slug, perDay: ORDERS_PER_DAY, line: header };
  const base = table.base;
  if (base !== undefined) {
    if (!isText(base) || !BRANCH_TEXT.test(base)) throw new Error(`${at("base")}: [orders] base must be a branch name, such as "main"`);
    orders.base = base;
  }
  const perDay = table.per_day;
  if (perDay !== undefined) {
    if (!isPositiveInteger(perDay) || perDay > 1000) throw new Error(`${at("per_day")}: [orders] per_day must be a whole number from 1 to 1000`);
    orders.perDay = perDay;
  }
  return orders;
}

/**
 * `[email] to`: a list of addresses, deduped, first place kept; `[]` is
 * allowed and means no mail. An error names the entry by its index and never
 * quotes it: an address must not reach a log or a ledger line.
 */
function decodeEmailTo(table: Table, source: Source): string[] {
  checkKeys(table, EMAIL_KEYS, { file: source.file, lines: source.lines, prefix: EMAIL_SECTION });
  const line = source.lines[`${EMAIL_SECTION}.to`] ?? source.sectionLines[EMAIL_SECTION];
  const fail = (what: string): Error => new Error(`${where(source.file, line)}: ${what}`);
  const value: unknown = table.to;
  if (value === undefined) throw fail('[email] needs to = ["name@example.com"], or to = [] for no mail');
  if (!Array.isArray(value)) throw fail('[email] to must be a list of addresses: to = ["name@example.com"], or [] for no mail');
  const list: string[] = [];
  for (const [index, entry] of value.entries()) {
    if (!isText(entry) || !isEmailAddress(entry)) throw fail(`[email] to[${String(index)}] must be an email address`);
    if (!list.includes(entry)) list.push(entry);
  }
  return list;
}

/** The name after `prefix` in `section`, which must follow the profile-name rule. */
function checkedName(section: string, prefix: string, file: string, line: number | undefined): string {
  const name = section.slice(prefix.length);
  if (!PROFILE_NAME.test(name)) {
    const noun = prefix === "profiles." ? "a profile" : "a policy";
    throw new Error(`${where(file, line)}: [${section}]: ${noun} name is lowercase letters, digits, '-', '_' or '.'`);
  }
  return name;
}

/** Parses marker `text` as if it were the file `file`. `readMarker` reads the file; `marker factor` checks a proposed text with this. */
export function decodeMarker(text: string, file: string): Marker {
  const document = parseToml(text, file);
  const { root, lines } = document;
  checkKeys(root, KEYS, { file, lines, prefix: "" });
  const version = root.v ?? 1;
  if (version !== 1 && version !== 2 && version !== MARKER_MAX_VERSION) {
    throw new Error(
      `${where(file, lines.v)}: v = ${String(version)} is not a version this darius reads (it reads 1 to ${String(MARKER_MAX_VERSION)}); upgrade darius`,
    );
  }
  const project = root.project;
  if (!isText(project) || project === "") {
    throw new Error(`${where(file, lines.project)}: project = "<name>" is required`);
  }
  const marker: Marker = { dir: dirname(file), file, version, project, kinds: ABSENT_KINDS, profiles: {}, rituals: [], policies: {} };
  const maxMode = root.max_mode;
  if (maxMode !== undefined) {
    if (!isMode(maxMode)) {
      throw new Error(`${where(file, lines.max_mode)}: max_mode must be "off", "report" or "act"`);
    }
    marker.maxMode = maxMode;
  }
  decodeRootZone(root.tz, version, { file, lines }, marker);
  decodeKinds(root.kinds, { file, lines }, marker);
  decodeIcon(root.icon, { file, lines }, marker);
  decodeSections(document, file, marker);
  return marker;
}

/** Root `tz`: required and valid at v = 3, not allowed below it. */
function decodeRootZone(tz: TomlValue | undefined, version: 1 | 2 | 3, at: { file: string; lines: Lines }, marker: Marker): void {
  if (version !== REPO_VERSION) {
    if (tz !== undefined) throw new Error(`${where(at.file, at.lines.tz)}: tz needs v = ${String(REPO_VERSION)} at the top of ${MARKER_FILE}`);
    return;
  }
  if (tz === undefined) {
    throw new Error(`${where(at.file, at.lines.v)}: v = 3 needs tz = "<IANA zone>" at the top of ${MARKER_FILE}, for example tz = "Europe/Berlin"`);
  }
  if (!isText(tz) || !isZone(tz)) {
    throw new Error(`${where(at.file, at.lines.tz)}: tz must be an IANA time zone name, such as "Europe/Berlin"`);
  }
  marker.tz = tz;
}

/** Root `kinds`: one of the three valid lists, and only at v = 3. Absent means `["ritual"]`. */
function decodeKinds(kinds: TomlValue | undefined, at: { file: string; lines: Lines }, marker: Marker): void {
  if (kinds === undefined) return;
  const line = at.lines.kinds;
  if (marker.version !== REPO_VERSION) {
    throw new Error(`${where(at.file, line)}: kinds needs v = ${String(REPO_VERSION)} at the top of ${MARKER_FILE}`);
  }
  const given = Array.isArray(kinds) ? kinds : [];
  const valid = VALID_KINDS.find((list) => list.length === given.length && list.every((kind, index) => kind === given[index]));
  if (valid === undefined) {
    const forms = VALID_KINDS.map((list) => `[${list.map((kind) => `"${kind}"`).join(", ")}]`).join(", ");
    throw new Error(`${where(at.file, line)}: kinds must be one of ${forms}, in this order`);
  }
  marker.kinds = valid;
}

function graphemeCount(text: string): number {
  return [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].length;
}

/** True when `text` is one emoji: one grapheme with a pictographic character, a flag pair or a keycap, at most 16 code units. */
export function isIconEmoji(text: string): boolean {
  if (text === "" || text.length > MAX_ICON_EMOJI_UNITS || CONTROL.test(text)) return false;
  if (graphemeCount(text) !== 1) return false;
  return PICTOGRAPHIC.test(text) || FLAG_PAIR.test(text) || KEYCAP.test(text);
}

/** The extension of an image `icon` path, lowercased, when it is one of the three; else undefined. */
export function iconImageExtension(path: string): IconImageExtension | undefined {
  const dot = path.lastIndexOf(".");
  const extension = dot === -1 ? "" : path.slice(dot + 1).toLowerCase();
  return ICON_IMAGE_EXTENSIONS.find((known) => known === extension);
}

/** Why `path` is not a valid image `icon` path, or undefined when it is. */
export function iconPathProblem(path: string): string | undefined {
  if (path.length > MAX_ICON_PATH_LENGTH) return `a path is at most ${String(MAX_ICON_PATH_LENGTH)} characters`;
  if (CONTROL.test(path)) return "a path may not hold a control character";
  if (path.includes("\\")) return "a path uses / and may not hold a backslash";
  if (path.startsWith("/") || path.startsWith("~")) return "a path must be relative to the repo root, not start with / or ~";
  const parts = path.split("/");
  if (parts.includes("..")) return "a path may not hold a .. part";
  if (parts.some((part) => part === "" || part === ".")) return "a path may not hold an empty or . part";
  if (iconImageExtension(path) === undefined) return `a path must end in ${ICON_IMAGE_EXTENSIONS.map((extension) => `.${extension}`).join(", ")}`;
  return undefined;
}

/** Why `text` is neither one emoji nor a valid image path; a path-like text gets the path rule it breaks. */
function iconProblem(text: string): string {
  if (text === "") return "it is empty";
  const isPathLike = text.includes("/") || text.includes(".") || text.includes("\\");
  if (isPathLike) return iconPathProblem(text) ?? "it is not valid";
  if (graphemeCount(text) > 1) return "it is more than one emoji, or a word";
  return "it is one character but not an emoji";
}

/** Root `icon`: one emoji or an image path in the repo, and only at v = 3. Absent means no icon. */
function decodeIcon(icon: TomlValue | undefined, at: { file: string; lines: Lines }, marker: Marker): void {
  if (icon === undefined) return;
  const line = at.lines.icon;
  if (marker.version !== REPO_VERSION) {
    throw new Error(`${where(at.file, line)}: icon needs v = ${String(REPO_VERSION)} at the top of ${MARKER_FILE}`);
  }
  const rule = `icon must be one emoji or a relative path to a ${ICON_IMAGE_EXTENSIONS.map((extension) => `.${extension}`).join(", ")} file in the repo, ${ICON_EXAMPLES}`;
  if (!isText(icon)) throw new Error(`${where(at.file, line)}: ${rule}`);
  if (isIconEmoji(icon)) {
    marker.icon = { kind: "emoji", text: icon };
    return;
  }
  if (iconPathProblem(icon) === undefined) {
    marker.icon = { kind: "image", path: icon };
    return;
  }
  throw new Error(`${where(at.file, line)}: ${rule}; ${iconProblem(icon)}`);
}

/** The marker in `dir` itself, or null. A malformed file throws. */
export function readMarker(dir: string): Marker | null {
  const file = join(resolve(dir), MARKER_FILE);
  if (!existsSync(file)) return null;
  return decodeMarker(readFileSync(file, "utf8"), file);
}

/** The nearest marker at `start` or above it, or null. */
export function findMarker(start: string): Marker | null {
  let dir = resolve(start);
  for (let depth = 0; depth < MAX_SEARCH_DEPTH; depth += 1) {
    const found = readMarker(dir);
    if (found !== null) return found;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

const MODE_RANK = { off: 0, report: 1, act: 2 } as const satisfies Record<Mode, number>;

/** True when `mode` is above the marker's `max_mode`. No marker or no `max_mode`: no ceiling. */
export function isAboveCap(mode: Mode, marker: Marker | null): boolean {
  if (marker?.maxMode === undefined) return false;
  return MODE_RANK[mode] > MODE_RANK[marker.maxMode];
}

function sortedKeys<T extends object>(value: T): T {
  // SAFETY: the same entries in a new order; the shape is unchanged.
  return Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => byCodeUnit(a, b))) as T;
}

/**
 * The sha256 hex of a repo ritual's definition: canonical JSON with the keys
 * sorted at both levels, `line`, `policyName`, `policyExtra` and `ownNotes` left out. It
 * hashes the effective policy, the one a run uses, not how the file writes
 * it: a policy inline or factored into `[policies.*]` plus extras gives the
 * same hash when its lists come out in the same order. The same content
 * gives the same hash on every host and commit, whatever the key order or
 * comments in the file. List order counts; `resolvedPolicy` is the
 * order-free view.
 */
export function definitionHash(ritual: RepoRitual): string {
  const { line: _line, policyName: _policyName, policyExtra: _policyExtra, ownNotes: _ownNotes, policy, ...rest } = ritual;
  void _line;
  void _policyName;
  void _policyExtra;
  void _ownNotes;
  const canonical = sortedKeys({ ...rest, policy: sortedKeys({ ...policy }) });
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/**
 * The first literal shell operator in a hold pattern, outside a character
 * class: `\|`, `;` or `&&` (0.66.0). Undefined when there is none. An
 * unescaped `|` is an alternation, and `[^|;&]` or `[;&|(]` is a class, so
 * neither counts. Since 0.66.0 a pattern is matched per command, so such a
 * pattern can match only a line that is read whole (one with a loader).
 */
export function shellOperatorIn(pattern: string): string | undefined {
  let inClass = false;
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i] ?? "";
    if (ch === "\\") {
      const next = pattern[i + 1] ?? "";
      i += 1;
      if (inClass) continue;
      if (next === "|") return "\\|";
      if (next === ";") return ";";
      if (next === "&" && (pattern.slice(i + 1, i + 2) === "&" || pattern.slice(i + 1, i + 3) === "\\&")) return "&&";
      continue;
    }
    if (inClass) {
      if (ch === "]") inClass = false;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      // A `]` right after `[` or `[^` is a literal member of the class.
      if (pattern[i + 1] === "^") i += 1;
      if (pattern[i + 1] === "]") i += 1;
      continue;
    }
    if (ch === ";") return ";";
    if (ch === "&" && pattern[i + 1] === "&") return "&&";
  }
  return undefined;
}

/** A ritual's effective policy, sorted: what `marker check --resolved` prints. */
export interface ResolvedView {
  mode: Mode;
  /** The effective on_hold (0.66.0): "stop" when the policy sets none. */
  on_hold: OnHold;
  may: string[];
  hold: string[];
  /** What only a follow-up run may add to `may` (0.69.0); empty when the policy sets none. */
  follow_up_may: string[];
}

/** Two `hold` lists overlap when the shorter one has at least this many patterns ... */
export const OVERLAP_MIN_PATTERNS = 5;
/** ... and at least this share of it is in the other one. */
export const OVERLAP_MIN_SHARE = 0.8;

/** How two `hold` lists overlap: the shared patterns and the size of the shorter list, each counted without duplicates. */
export interface HoldOverlap {
  shared: number;
  smaller: number;
}

/**
 * The overlap of two `hold` lists when it is large enough to factor: the
 * shorter list has at least 5 patterns and at least 80 percent of them are in
 * the other. Undefined below that. `marker check` warns with this rule, and
 * `marker factor` groups rituals with it.
 */
export function holdOverlap(first: readonly string[], second: readonly string[]): HoldOverlap | undefined {
  const left = new Set(first);
  const right = new Set(second);
  const smaller = Math.min(left.size, right.size);
  const shared = [...left].filter((pattern) => right.has(pattern)).length;
  if (smaller < OVERLAP_MIN_PATTERNS || shared < smaller * OVERLAP_MIN_SHARE) return undefined;
  return { shared, smaller };
}

export function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The effective mode, on_hold, may and hold of `ritual`, each list sorted by code unit. Two forms of one policy give the same view. */
export function resolvedPolicy(ritual: RepoRitual): ResolvedView {
  const { mode, may, hold, on_hold: onHold, follow_up_may: followUpMay } = ritual.policy;
  return { mode, on_hold: onHold ?? "stop", may: may.toSorted(byCodeUnit), hold: hold.toSorted(byCodeUnit), follow_up_may: (followUpMay ?? []).toSorted(byCodeUnit) };
}

/**
 * The resolved view as plain lines: `mode: <mode>`, `on_hold: deny` when
 * set (the default "stop" prints nothing), then `may: <rule>`,
 * `hold: <pattern>` and `follow_up_may: <rule>`, one per line.
 */
export function resolvedLines(view: ResolvedView): string[] {
  return [
    `mode: ${view.mode}`,
    ...(view.on_hold === "deny" ? ["on_hold: deny"] : []),
    ...view.may.map((rule) => `may: ${rule}`),
    ...view.hold.map((pattern) => `hold: ${pattern}`),
    ...view.follow_up_may.map((rule) => `follow_up_may: ${rule}`),
  ];
}
