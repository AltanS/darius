/**
 * The one place that builds or parses an internal URL of the web app. Every
 * link goes through `href()`; `placeOf()` reads a path back into the place it
 * names. test/web-paths.test.ts checks that the two agree, and scans the
 * source for hand-built links.
 */

import type { ActivityKind } from "../../../src/web/api.ts";

export type Section = "vigils" | "rituals" | "findings" | "candles" | "milestones" | "runs" | "activity";

const SECTIONS: readonly Section[] = ["vigils", "rituals", "findings", "candles", "milestones", "runs", "activity"];

// --- the filters of the Runs list (0.93.0) ----------------------------------------------------

/** Where a run came from: `follow-up` (`darius run follow-up`), `scheduled` (the timer), or `manual` (a hand: the web, the CLI). */
export const RUN_KINDS = ["follow-up", "scheduled", "manual"] as const;
/** Who started a run, as `RunRow.startedBy` says. */
export const RUN_STARTERS = ["web", "timer", "cli"] as const;
/** What became of the questions of a run: answered, dismissed, or still open. */
export const RUN_ACKS = ["answered", "dismissed", "open"] as const;

/** The query of the Runs list. An empty string means "any". */
export interface RunsFilter {
  /** `held`, `running`, or an outcome (`complete`, `failed`, `abandoned`); any other text is kept as the outcome to match. */
  state: string;
  /** Include the imported runs. */
  imported: boolean;
  kind: (typeof RUN_KINDS)[number] | "";
  by: (typeof RUN_STARTERS)[number] | "";
  ack: (typeof RUN_ACKS)[number] | "";
}

/** The filter that matches every run. */
export const ANY_RUNS: RunsFilter = { state: "", imported: false, kind: "", by: "", ack: "" };

function oneOf<T extends string>(words: readonly T[], text: string | null): T | "" {
  return words.find((word) => word === text) ?? "";
}

/** The filter a query names. A value that is not one of the words is ignored, so an old or a hand-made link shows the plain list. */
export function runsFilterOf(params: { get(name: string): string | null }): RunsFilter {
  return {
    state: params.get("state") ?? "",
    imported: params.get("imported") === "1",
    kind: oneOf(RUN_KINDS, params.get("kind")),
    by: oneOf(RUN_STARTERS, params.get("by")),
    ack: oneOf(RUN_ACKS, params.get("ack")),
  };
}

/** The query of a filter: only what narrows the list, so the plain list has none. `runsFilterOf` reads it back. */
export function runsQuery(filter: RunsFilter) {
  const entries: Array<[string, string]> = [
    ["state", filter.state],
    ["kind", filter.kind],
    ["by", filter.by],
    ["ack", filter.ack],
    ["imported", filter.imported ? "1" : ""],
  ];
  return Object.fromEntries(entries.filter(([, value]) => value !== ""));
}

// --- the filters of the Activity place (0.94.0) -----------------------------------------------

/**
 * The kinds of an activity entry, as `ActivityKind` lists them. The type exists only at build time, so the
 * page keeps this list to validate `?kind=`. `satisfies` makes a word that is not a kind a type error; the
 * test in test/web-paths.test.ts makes a kind missing from the list a test failure.
 */
export const ACTIVITY_KINDS = [
  "run-started",
  "follow-up-started",
  "run-held",
  "run-answered",
  "run-resumed",
  "run-completed",
  "run-failed",
  "ack-answered",
  "ack-dismissed",
  "ack-note",
  "ack-follow-up",
  "vigil-swept",
  "vigil-paused",
  "vigil-resumed",
  "vigil-closed",
  "finding-closed",
  "finding-reopened",
  "finding-reset",
  "candle-lit",
  "candle-answered",
  "candle-accepted",
  "candle-blown-out",
  "candle-relit",
  "ritual-lifecycle",
  "ritual-rescheduled",
  "ritual-blocked",
  "ritual-unblocked",
  "start-requested",
  "start-refused",
  "start-lost",
] as const satisfies readonly ActivityKind[];
/** Who acted, as the filter offers it: the web, the timer, the CLI, or a run. A system entry (an import) has no chip. */
export const ACTIVITY_ACTORS = ["web", "timer", "cli", "run"] as const;
/** The windows of the Activity place, in days. The first is the default; "Show older" goes to the next. */
export const ACTIVITY_DAYS = [7, 30, 90] as const;

/** The query of the Activity place. An empty `kind` or `by` means "any". */
export interface ActivityFilter {
  kind: (typeof ACTIVITY_KINDS)[number] | "";
  by: (typeof ACTIVITY_ACTORS)[number] | "";
  days: (typeof ACTIVITY_DAYS)[number];
}

/** The filter that lists the last week of everything. */
export const ANY_ACTIVITY: ActivityFilter = { kind: "", by: "", days: ACTIVITY_DAYS[0] };

/** The filter a query names. `kind=all` and any value that is not one of the words give "any", so a hand-made link shows the plain list. */
export function activityFilterOf(params: { get(name: string): string | null }): ActivityFilter {
  const days = ACTIVITY_DAYS.find((candidate) => String(candidate) === params.get("days"));
  return { kind: oneOf(ACTIVITY_KINDS, params.get("kind")), by: oneOf(ACTIVITY_ACTORS, params.get("by")), days: days ?? ACTIVITY_DAYS[0] };
}

/** The query of a filter: only what narrows or widens the plain list. `activityFilterOf` reads it back. */
export function activityQuery(filter: ActivityFilter) {
  const entries: Array<[string, string]> = [
    ["kind", filter.kind],
    ["by", filter.by],
    ["days", filter.days === ACTIVITY_DAYS[0] ? "" : String(filter.days)],
  ];
  return Object.fromEntries(entries.filter(([, value]) => value !== ""));
}

/** The pages in no workspace (0.141.0): the Machines list, the Workspaces list, Profiles and Settings. */
export type HostPage = "profiles" | "settings" | "settings/notifications" | "settings/backups" | "settings/keys" | "settings/about" | "machines" | "workspaces" | "kit";

export type Target =
  | { to: "overview"; ws: string | null; hash?: string }
  | { to: "section"; ws: string | null; section: Section; query?: Record<string, string>; hash?: string }
  | { to: "ritual"; ws: string; slug: string; hash?: string }
  | { to: "run"; ws: string; run: string; hash?: string }
  | { to: "milestone"; ws: string; ref: string; hash?: string }
  | { to: "vigil"; ws: string; slug: string; hash?: string }
  | { to: "candle"; ws: string; key: string; hash?: string }
  | { to: "host"; page: HostPage; hash?: string; query?: Record<string, string> }
  /** One machine of the synced store (0.139.0), at `/machines/<name>` since 0.141.0. */
  | { to: "machine"; host: string; hash?: string };

function enc(text: string): string {
  return encodeURIComponent(text);
}

/** The id of a vigil row on the Vigils page, for a link that points at the row. */
export function vigilAnchor(slug: string): string {
  return `vigil-${slug}`;
}

function queryText(query: Record<string, string> | undefined): string {
  if (query === undefined) return "";
  const text = new URLSearchParams(Object.entries(query)).toString();
  return text === "" ? "" : `?${text}`;
}

function hashText(hash: string | undefined): string {
  return hash === undefined ? "" : `#${enc(hash)}`;
}

function sectionHref(ws: string | null, section: Section, query: Record<string, string> | undefined, hash?: string): string {
  return `${ws === null ? "" : `/w/${enc(ws)}`}/${section}${queryText(query)}${hashText(hash)}`;
}

/** The address of a place. */
export function href(target: Target): string {
  switch (target.to) {
    case "overview":
      return `${target.ws === null ? "/all" : `/w/${enc(target.ws)}`}${hashText(target.hash)}`;
    case "section":
      return sectionHref(target.ws, target.section, target.query, target.hash);
    case "ritual":
      return `/w/${enc(target.ws)}/rituals/${enc(target.slug)}${hashText(target.hash)}`;
    case "run":
      return `/w/${enc(target.ws)}/runs/${enc(target.run)}${hashText(target.hash)}`;
    case "milestone":
      return `/w/${enc(target.ws)}/milestones/${enc(target.ref)}${hashText(target.hash)}`;
    case "vigil":
      return `/w/${enc(target.ws)}/vigils/${enc(target.slug)}${hashText(target.hash)}`;
    case "candle":
      return `/w/${enc(target.ws)}/candles/${enc(target.key)}${hashText(target.hash)}`;
    case "host":
      return `/${target.page}${queryText(target.query)}${target.hash === undefined ? "" : `#${enc(target.hash)}`}`;
    case "machine":
      return `/machines/${enc(target.host)}${target.hash === undefined ? "" : `#${enc(target.hash)}`}`;
  }
}

/** Where an item (`ritual/<slug>` or `vigil/<slug>`) of a workspace lives. */
export function itemTarget(ws: string, item: string): Target {
  const [kind = "", slug = ""] = item.split("/");
  return kind === "ritual" ? { to: "ritual", ws, slug } : { to: "vigil", ws, slug };
}

/**
 * What a path is. `scope` is the workspace name, or null for all workspaces
 * (and for a path that has no scope). `section` is the section the page
 * belongs to, whatever the kind: a ritual page is in Rituals, a run page in
 * Runs (the run loader knows the item kind and may pass a different section
 * to `crumbsOf`).
 */
export interface Place {
  scope: string | null;
  kind: "overview" | "section" | "detail" | "host" | "unknown";
  section: Section | null;
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function isSection(text: string | undefined): text is Section {
  return SECTIONS.some((section) => section === text);
}

const HOST_ROOTS = new Set(["profiles", "settings", "machines", "workspaces"]);

function placeOfWorkspace(scope: string, rest: readonly string[]): Place {
  const [first, second] = rest;
  if (first === undefined) return { scope, kind: "overview", section: null };
  if (!isSection(first)) return { scope, kind: "unknown", section: null };
  if (second === undefined) return { scope, kind: "section", section: first };
  const hasDetail = first === "rituals" || first === "runs" || first === "milestones" || first === "vigils" || first === "candles";
  return { scope, kind: hasDetail && rest.length === 2 ? "detail" : "unknown", section: hasDetail ? first : null };
}

/**
 * The place of a path. It reads the path only: no search string, no default
 * workspace, and `/` is an overview of no scope (it is a redirect).
 */
export function placeOf(pathname: string): Place {
  const parts = pathname.split("/").filter((part) => part !== "");
  const [first, second, ...rest] = parts;
  if (first === undefined || first === "all") return { scope: null, kind: "overview", section: null };
  if (first === "w" && second !== undefined) return placeOfWorkspace(decoded(second), rest);
  if (isSection(first)) return { scope: null, kind: parts.length === 1 ? "section" : "unknown", section: parts.length === 1 ? first : null };
  if (HOST_ROOTS.has(first)) return { scope: null, kind: "host", section: null };
  return { scope: null, kind: "unknown", section: null };
}

/** The machine whose page a path opens (`/machines/<name>`, with or without a closing slash); null for every other path, the Machines list included. */
export function machineOfPath(pathname: string): string | null {
  const [first, second, ...rest] = pathname.split("/").filter((part) => part !== "");
  if (first !== "machines" || second === undefined || rest.length > 0) return null;
  return decoded(second);
}

const SECTION_LABELS = {
  vigils: "Vigils",
  rituals: "Rituals",
  findings: "Findings",
  candles: "Candles",
  milestones: "Milestones",
  runs: "Runs",
  activity: "Activity",
} satisfies Record<Section, string>;

const HOST_LABELS = new Map([
  ["profiles", "Profiles"],
  ["settings", "Settings"],
  ["machines", "Machines"],
  ["workspaces", "Workspaces"],
]);

const DETAIL_WORDS = new Map<Section, string>([
  ["rituals", "ritual"],
  ["vigils", "vigil"],
  ["runs", "run"],
  ["milestones", "milestone"],
  ["candles", "candle"],
]);

/**
 * The label of the page a path opens, for the loading line (0.140.0): "Workspaces", "Vigils",
 * "vigil odds-empty-record", "machine host-b", "demo-shop" (a workspace Overview),
 * "Overview" (all workspaces). Null for a path that names no page.
 */
export function pageLabel(pathname: string): string | null {
  const place = placeOf(pathname);
  const parts = pathname.split("/").filter((part) => part !== "");
  if (place.kind === "overview") return place.scope ?? "Overview";
  if (place.kind === "section" && place.section !== null) return SECTION_LABELS[place.section];
  if (place.kind === "detail" && place.section !== null) {
    const word = DETAIL_WORDS.get(place.section) ?? place.section;
    return `${word} ${decoded(parts.at(-1) ?? "")}`;
  }
  if (place.kind === "host") {
    const [first = "", second] = parts;
    if (first === "machines" && second !== undefined) return `machine ${decoded(second)}`;
    return HOST_LABELS.get(first) ?? null;
  }
  return null;
}

/** One step of the trail above a page. The last step is the current page and has no `href`. */
export interface Crumb {
  label: string;
  href: string | null;
}

/** The first step of the trail of a scope: Workspaces for a workspace (0.141.0), Overview for all workspaces. */
function scopeRoot(scope: string | null): Crumb[] {
  if (scope === null) return [{ label: "Overview", href: href({ to: "overview", ws: null }) }];
  return [
    { label: "Workspaces", href: href({ to: "host", page: "workspaces" }) },
    { label: scope, href: href({ to: "overview", ws: scope }) },
  ];
}

/**
 * The trail above a page: Workspaces and the workspace (or Overview for all
 * workspaces), the section, the parent when there is one (a run's ritual),
 * and the page's own title. Only the last step is not a link, so a page that
 * gives no `title` (the Runs list) ends in its section. The Overview of a
 * workspace has the trail "Workspaces / name"; the Overview of all
 * workspaces, a host page and an unknown path have none.
 */
export function crumbsOf(place: Place, parent?: { label: string; target: Target }, title?: string): Crumb[] {
  if (place.kind === "overview" && place.scope !== null) return [{ label: "Workspaces", href: href({ to: "host", page: "workspaces" }) }, { label: place.scope, href: null }];
  if (place.kind !== "section" && place.kind !== "detail") return [];
  const trail: Crumb[] = scopeRoot(place.scope);
  if (place.section !== null) trail.push({ label: SECTION_LABELS[place.section], href: href({ to: "section", ws: place.scope, section: place.section }) });
  if (parent !== undefined) trail.push({ label: parent.label, href: href(parent.target) });
  if (title !== undefined) trail.push({ label: title, href: null });
  const last = trail.at(-1);
  if (last !== undefined) last.href = null;
  return trail;
}

/** The trail of a machine page: "Machines / host-b". */
export function machineCrumbs(name: string): Crumb[] {
  return [
    { label: "Machines", href: href({ to: "host", page: "machines" }) },
    { label: name, href: null },
  ];
}

/**
 * The section a page lights in the navigation, for the tab bar and for the
 * Places tree alike. A list or a ritual or milestone page lights its own
 * section. A run page lights the section of its item: `itemKind` is the kind
 * of the run's ritual or vigil (the run loader returns it as `kind`), and a
 * run of a ritual lights Rituals, of a vigil Vigils; `placeOf` alone cannot
 * tell, it only reports "runs". The Runs list lights "runs", which the phone
 * tab bar has no tab for, so it lights a Places row and no tab. An overview,
 * a host page and an unknown path light nothing (null).
 */
export function litSection(place: Place, itemKind?: "ritual" | "vigil"): Section | null {
  if (place.kind !== "section" && place.kind !== "detail") return null;
  if (place.kind === "detail" && place.section === "runs") return itemKind === undefined ? null : itemKind === "vigil" ? "vigils" : "rituals";
  return place.section;
}

/** The same place in another scope: a section stays, a detail page goes to its list, anything else to the Overview. */
export function switchTarget(place: Place, ws: string | null): Target {
  if ((place.kind === "section" || place.kind === "detail") && place.section !== null) return { to: "section", ws, section: place.section };
  return { to: "overview", ws };
}

// --- the Places tree (0.141.0) ------------------------------------------------------------------

/** A row of Places that a page lights: a primary row, a page of the foot, or a place of the open branch ("overview" or a section). */
export type LitRow = "overview" | Section | "machines" | "workspaces" | "profiles" | "settings";

/** The branch of Places that is open: the seven places of all workspaces under Overview, or the eight places of one workspace. */
export type Branch = { kind: "overview" } | { kind: "workspace"; ws: string };

export interface NavState {
  /** The one lit row; null on a page that names none (a 404). With an open branch, "overview" and a section are rows of that branch. */
  lit: LitRow | null;
  /** The one open branch; null on Machines, Workspaces, Profiles, Settings and a 404 with no scope. */
  branch: Branch | null;
}

const ROOT_ROWS = new Map<string, LitRow>([
  ["machines", "machines"],
  ["workspaces", "workspaces"],
  ["profiles", "profiles"],
  ["settings", "settings"],
]);

/**
 * Which row of Places is lit and which branch is open, from the address
 * alone. `/all` lights Overview and opens its branch; `/vigils` lights
 * Vigils in it. `/w/<ws>` opens that workspace and lights its Overview;
 * `/w/<ws>/rituals/x` lights Rituals there. A run page lights the section of
 * its item when `itemKind` says it, else Runs. Machines, Workspaces,
 * Profiles and Settings light their own row and open no branch.
 */
export function navOf(pathname: string, itemKind?: "ritual" | "vigil"): NavState {
  const place = placeOf(pathname);
  if (place.kind === "host") return { lit: ROOT_ROWS.get(pathname.split("/").find((part) => part !== "") ?? "") ?? null, branch: null };
  const branch: Branch = place.scope === null ? { kind: "overview" } : { kind: "workspace", ws: place.scope };
  if (place.kind === "overview") return { lit: "overview", branch };
  if (place.kind === "unknown") return { lit: null, branch: place.scope === null ? null : branch };
  return { lit: litSection(place, itemKind) ?? place.section, branch };
}

// --- old addresses (0.141.0) ----------------------------------------------------------------------

/**
 * Where an address that 0.141.0 renamed lives now: `/fleet` and `/topology`
 * are Workspaces, `/hosts` is Machines, `/hosts/<name>` is that machine,
 * and `/status` is the page of this machine (`self`). The query stays. Null
 * for any other address.
 */
export function movedTo(pathname: string, search: string, self: string): string | null {
  const [first, second, ...rest] = pathname.split("/").filter((part) => part !== "");
  if (rest.length > 0) return null;
  const keep = search === "?" ? "" : search;
  if ((first === "fleet" || first === "topology") && second === undefined) return `${href({ to: "host", page: "workspaces" })}${keep}`;
  if (first === "hosts" && second === undefined) return `${href({ to: "host", page: "machines" })}${keep}`;
  if (first === "hosts" && second !== undefined) return `${href({ to: "machine", host: decoded(second) })}${keep}`;
  if (first === "status" && second === undefined) return `${href({ to: "machine", host: self })}${keep}`;
  return null;
}
