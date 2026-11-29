/**
 * The domain model every other module reads and writes: item headers
 * (ritual, vigil), the append-only ledger line shape, and the one error
 * type a command throws to mean "the caller invoked this wrong."
 *
 * Kept intentionally thin. Status is never stored here: due dates, run
 * state and vigil verdicts are computed from ledger lines elsewhere
 * (docs/concept.md, "Domain model": "Store facts, compute status").
 */

import type { Severity } from "./result.ts";

export type Kind = "ritual" | "vigil" | "profile";

export interface ItemHeader {
  id: string;
  kind: Kind;
  slug: string;
  title: string;
  created: string;
  updated: string;
  tags: string[];
  imported_from?: string;
}

export interface Policy {
  mode: "off" | "report" | "act";
  may: string[];
  hold: string[];
  notes?: string;
  /** "deny" (0.66.0): a hold-list match refuses the one call and the run goes on. Absent: it holds the run. */
  on_hold?: "deny";
  /**
   * Rules a follow-up run of the ritual may use on top of `may` (0.69.0).
   * Merged into `may` only in a follow-up's run files, never in a scheduled
   * run. `hold` still wins over them. Absent when empty.
   */
  follow_up_may?: string[];
  model?: string;
  max_turns?: number;
  /** A harness profile by name (docs/concept.md, "Profiles"). */
  profile?: string;
}

export interface Ritual extends ItemHeader {
  kind: "ritual";
  cadence?: string;
  anchor: "due" | "completion";
  agent?: string;
  owner?: string;
  /**
   * A skill of the project's repo this ritual invokes (docs/concept.md,
   * "Djinns"). The checkout supplies the skill; the prompt names it.
   */
  skill?: string;
  /**
   * The one host whose runner may start this ritual (docs/concept.md,
   * "Unattended runner" > "Host pin"). It lives in the store item, never in
   * the repo: decision 9 keeps host names out of git.
   */
  host?: string;
  /**
   * `"repo"` when the git-owned fields below and in `policy` mirror a
   * `[rituals.<slug>]` table of the marker (docs/concept.md, "Marker v3").
   * Absent: a store ritual. Reconcile writes it; no verb does.
   */
  source?: "repo";
  /** The mirrored schedule of a repo ritual: `HH:MM`, an IANA zone, a `YYYY-MM-DD` grid origin. */
  at?: string;
  tz?: string;
  from?: string;
  /** The mirrored input for the skill (`args` in the marker): one line, passed on in the run prompt. */
  args?: string;
  /** The mirrored per-run budget, as written: `30m`, `2h`. */
  timeout?: string;
  /**
   * `follow_up = "headless"` in the marker (0.69.0): a follow-up of this
   * ritual runs headless, without herdr. Absent: attended, in a herdr tab.
   */
  follow_up?: "headless";
  /**
   * `candle_deliver` in the marker (0.108.0): the channels for the candles a run
   * of this ritual lights (`push`, `email`). `[]` is the app only. Absent: push.
   */
  candle_deliver?: string[];
  /**
   * `report_deliver` in the marker (0.127.0): the channels a complete run of
   * this ritual sends its report on (`email`). Absent: no report. A host older
   * than 0.127.0 refuses a ritual item that carries this key.
   */
  report_deliver?: string[];
  /** `definitionHash` of the mirrored definition. */
  def_hash?: string;
  /** The short commit of the checkout that reconcile read; absent outside git. */
  def_commit?: string;
  /** `.darius.toml` had uncommitted changes when reconcile read it. */
  def_dirty?: boolean;
  /** The host that reconciled, and when (ISO instant). */
  def_host?: string;
  def_at?: string;
  policy: Policy;
}

export interface Vigil extends ItemHeader {
  kind: "vigil";
  from?: string;
  due?: string;
  until?: string;
  gate_command?: string;
  heavy: boolean;
  agent?: string;
  /**
   * The severity of the candle a failing sweep lights (0.110.0, docs/concept.md,
   * "Candles"). Absent: a failing check lights nothing. A host older than
   * 0.110.0 refuses a vigil that carries this key.
   */
  candle?: Severity;
  /** The channels for that candle (`push`, `email`). `[]` is the app only. Absent: push. */
  candle_deliver?: string[];
}

/**
 * A named preset for starting a harness (docs/concept.md, "Harnesses,
 * profiles and surfaces" > "Profiles"). Store-wide profiles live in the
 * reserved `_global` project; a repo's `.darius.toml` may override them.
 */
/** Where a run's harness runs: in the background, in a herdr tab, or in an hc (herdr-core) terminal (0.133.0). */
export type SurfaceId = "headless" | "herdr" | "hc";

/** Every surface id, in the order the help texts name them. */
export const SURFACE_IDS: readonly SurfaceId[] = ["headless", "herdr", "hc"];

/** True when `value` names a surface. */
export function isSurfaceId(value: string): value is SurfaceId {
  return SURFACE_IDS.some((id) => id === value);
}

/**
 * `watch` (0.148.0, docs/concept.md, "Harnesses, profiles and surfaces" > "Surfaces"): whether a
 * headless run gets a viewer in an hc terminal. `hc` starts one next to the run, `off` does not.
 */
export type WatchSetting = "hc" | "off";

/** Every watch setting, in the order the help texts name them. */
export const WATCH_SETTINGS: readonly WatchSetting[] = ["hc", "off"];

/** True when `value` is a watch setting. */
export function isWatchSetting(value: string): value is WatchSetting {
  return WATCH_SETTINGS.some((setting) => setting === value);
}

export interface Profile extends ItemHeader, ProfileFields {
  kind: "profile";
}

/** What a profile sets. Every field is optional: resolution fills the gaps field by field. */
export interface ProfileFields {
  harness?: string;
  model?: string;
  effort?: string;
  permissions?: "gated" | "skip";
  surface?: SurfaceId;
  max_turns?: number;
  args?: string[];
  /**
   * `env_pass` (0.117.0): variables of the runner's environment a run in the
   * box gets. Only a `[profiles.<name>]` table in `.darius.toml` sets it, so
   * what reaches the box is in a reviewed commit.
   */
  env_pass?: string[];
  /**
   * `login` (0.146.0, docs/keys.md): how a run of the harness logs in. `key`: the API key
   * darius stores for the run's project, and no run without one. `plan`: the harness's own
   * login (the Claude plan), never a key. Since 0.147.0 also an order, `["plan", "key"]`:
   * the first source that can start now. Absent: the operator's default for the workspace,
   * else the global one, else the key when one resolves, else the plan, with a warning.
   */
  login?: LoginSetting;
  /** `max_usd` (0.146.0): the most one headless run may spend; Claude Code stops there (`--max-budget-usd`). */
  max_usd?: number;
  /**
   * `watch` (0.148.0): `hc` starts a viewer of the run in an hc terminal next to a headless run;
   * `off` does not. Ignored on the surfaces `hc` and `herdr`. Absent: the operator's default
   * for the workspace, else the global one, else `off` (src/core/watch-default.ts).
   */
  watch?: WatchSetting;
}

/** The values of a profile's `login`. */
export type RunLoginKind = "key" | "plan";

/** True for `key` and `plan`. */
export function isRunLoginKind(value: string): value is RunLoginKind {
  return value === "key" || value === "plan";
}

/**
 * A login order (0.147.0, docs/keys.md): one or two distinct login sources, first
 * choice first. A run takes the first source that can start now.
 */
export type LoginOrder = readonly RunLoginKind[];

/** A profile's `login` as the marker sets it: one source (`"plan"`), or an order (`["plan", "key"]`). */
export type LoginSetting = RunLoginKind | LoginOrder;

/** The order a setting names: a single source is the order of one. */
export function loginOrderOf(setting: LoginSetting): LoginOrder {
  return isLoginOrderList(setting) ? setting : [setting];
}

function isLoginOrderList(setting: LoginSetting): setting is LoginOrder {
  return Array.isArray(setting);
}

/** A setting as people read it: `plan`, or `plan, key` for an order. */
export function loginSettingWords(setting: LoginSetting): string {
  return loginOrderOf(setting).join(", ");
}

/**
 * Why a list of words is not a login order, or undefined when it is one: it is
 * empty, names a source twice, or names an unknown source.
 */
export function loginOrderProblem(words: readonly string[]): string | undefined {
  if (words.length === 0) return "the list is empty";
  const unknown = words.find((word) => !isRunLoginKind(word));
  if (unknown !== undefined) return `"${unknown}" is not a login source`;
  const twice = words.find((word, index) => words.indexOf(word) !== index);
  if (twice !== undefined) return `"${twice}" is in the list twice`;
  return undefined;
}

/** The words as a login order; throws a plain Error with the problem when they are not one. */
export function toLoginOrder(words: readonly string[]): LoginOrder {
  const problem = loginOrderProblem(words);
  if (problem !== undefined) throw new Error(problem);
  return words.filter(isRunLoginKind);
}

export type Item = Ritual | Vigil | Profile;

export interface Document<T extends Item = Item> {
  header: T;
  body: string;
}

/**
 * A JSON value with no unsafe escape hatch. A ledger line is, per
 * docs/plan-tonight.md's "Ledger line" section, literally "one JSON object
 * per line" — this is that object's value type.
 */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/**
 * One line of an append-only, per-host ledger file. The eight named fields
 * are on every line (docs/plan-tonight.md, "Ledger line"); everything else
 * is the payload for `type`, for example `run.held`'s `questions`.
 *
 * DEVIATION from the module contract in docs/plan-tonight.md, which spells
 * the index signature `[k: string]: unknown`: `unknown` as a dictionary's
 * value type is exactly what the vendored oxlint rule
 * `anti-slop/no-unsafe-dictionary-type` exists to catch, and it reports on
 * this exact shape. `JsonValue` carries the same "any extra field" intent
 * the contract wants, with a value contract a caller can actually switch
 * on instead of casting away.
 */
export interface LedgerLine {
  v: 1;
  id: string;
  at: string;
  host: string;
  who: string;
  project: string;
  type: string;
  item?: string;
  [k: string]: JsonValue | undefined;
}

/**
 * The caller invoked darius wrong: an unresolvable project, a missing
 * required flag, a malformed argument. `src/cli.ts` maps this to exit code
 * 2, the probe contract's "usage" (never 1, "refused or failed").
 */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

/**
 * The caller named something that does not exist: a ritual, a run, a profile,
 * a finding. `src/cli.ts` maps this to exit code 1 ("refused or failed"), not
 * 2: the command line was well formed, the item is missing (since 0.77.0).
 */
export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotFoundError";
  }
}
