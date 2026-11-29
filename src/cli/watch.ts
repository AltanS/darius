/**
 * `darius watch show|set|unset` (0.148.0, docs/concept.md, "Harnesses, profiles and surfaces" >
 * "Surfaces"): the operator's watch default, whether a headless run gets a viewer in an hc terminal
 * when its profile sets no `watch`. One default for all workspaces and one per workspace; each is
 * a `watch.default` line in `_global` (src/core/watch-default.ts), so it syncs. Built as `darius
 * login` (src/cli/login.ts).
 *
 *   watch show [--json]   the defaults, whether an hc core answers on this machine, and, for the
 *                         project here or --project, each ritual that can still run with its
 *                         watch value and where it comes from, with the marker of the project's
 *                         checkout on this host (as run-due). No checkout here: no value.
 *   set and unset refuse --project (exit 2): a default is for --workspace <project>.
 *   watch set hc|off [--workspace <project>] [--json]
 *                         Without --workspace: the global default
 *   watch unset [--workspace <project>] [--json]
 *
 * A person's command: no `audience`. A run must not choose which runs get a viewer: `set` and
 * `unset` refuse while DARIUS_RUN or DARIUS_RUN_POLICY is set, and the gate denies the line
 * (src/harness/gate.ts, changesWatch). The viewer itself is `darius run watch <run>`.
 */

import { findMarker, type Marker } from "../core/marker.ts";
import { GLOBAL_SCOPE, workspaceScope } from "../core/keys.ts";
import { isWatchSetting, type Profile, type Ritual, type WatchSetting } from "../core/model.ts";
import { GLOBAL_PROJECT, listProjects, openProject, type Project } from "../core/store.ts";
import { chooseWatch, readWatchDefaults, setWatchDefault, type WatchDefaultView, type WatchFrom } from "../core/watch-default.ts";
import { resolveProfile } from "../harness/profile.ts";
import { errorMessage } from "../runtime.ts";
import { hcUnavailable, hcUnavailableSync } from "../surface/hc-rpc.ts";
import { hereProject, projectMarker, repoProfiles, unretiredSlugs } from "./project-view.ts";
import { UsageError, type Command, type ParsedArgs } from "./registry.ts";

const VERBS = "show | set | unset";
const VERB_FLAGS = new Map<string, readonly string[]>([
  ["show", []],
  ["set", ["workspace"]],
  ["unset", ["workspace"]],
]);
const ALWAYS_FLAGS = new Set(["json", "help", "project"]);

/** One ritual of the project here, with the watch value a run of it takes and where that comes from. */
interface RitualWatch {
  slug: string;
  /** The value; null when it is not known (no checkout here, or the profile does not resolve). */
  watch: WatchSetting | null;
  from: WatchFrom | "unknown";
  /** The surface its profile names: `watch` has an effect only on `headless`. */
  surface: string | null;
  /** Why its profile does not resolve; the run would skip as profile-invalid. */
  problem?: string;
}

function printJson<T>(value: T): void {
  console.log(JSON.stringify(value));
}

function refuse(args: ParsedArgs, reason: string): number {
  if (args.json) printJson({ ok: false, error: reason });
  else console.log(`! ${reason}`);
  return 1;
}

function isSet(name: string): boolean {
  const value = process.env[name];
  return value !== undefined && value !== "";
}

function checkFlags(args: ParsedArgs, verb: string): void {
  const known = new Set(VERB_FLAGS.get(verb) ?? []);
  for (const name of Object.keys(args.flags)) {
    if (!known.has(name) && !ALWAYS_FLAGS.has(name)) throw new UsageError(`unknown option --${name} for watch ${verb}`);
  }
  // --project names the project of `show`; a default is for a workspace, by --workspace (login once wrote the global default for it).
  if (args.flags.project !== undefined && verb !== "show") throw new UsageError(`watch ${verb} does not take --project: use --workspace <project>, or leave it out for all workspaces`);
}

function workspaceFlag(args: ParsedArgs): string | undefined {
  const value = args.flags.workspace;
  if (value === undefined || value === false) return undefined;
  if (value === true) throw new UsageError("--workspace needs a project name");
  return value;
}

/** `hc` or `off` as a setting; a usage error otherwise. */
export function parseWatchArg(text: string | undefined): WatchSetting {
  if (text === undefined || text === "") throw new UsageError("watch set needs a value: hc or off");
  if (!isWatchSetting(text)) throw new UsageError(`'${text}' is not a watch value: use hc or off`);
  return text;
}

// --- show ------------------------------------------------------------------------------

function when(at: string): string {
  return `${at.slice(0, 16).replace("T", " ")} UTC`;
}

export interface ProjectWatches {
  project: string;
  rituals: RitualWatch[];
  /** Why the values are not shown: no checkout of the project on this host. Absent when they are. */
  noCheckout?: string;
}

/**
 * Each ritual of the project with its watch value and origin: the resolution a run uses, with
 * the marker of the project's checkout on this host (projectWorkdir, as run-due). With no checkout
 * here a run would not start, so no value is shown, only the slugs.
 */
export function projectWatches(name: string, defaults: WatchDefaultView): ProjectWatches {
  if (!listProjects().includes(name)) return { project: name, rituals: [] };
  const project = openProject(name);
  const found = projectMarker(project);
  const slugs = unretiredSlugs(project);
  if ("missing" in found) return { project: name, noCheckout: found.missing, rituals: slugs.map((slug) => ({ slug, watch: null, from: "unknown", surface: null })) };
  return { project: name, rituals: ritualWatches(slugs, { project, marker: found.marker, defaults }) };
}

function ritualWatches(slugs: string[], input: { project: Project; marker: Marker | null; defaults: WatchDefaultView }): RitualWatch[] {
  const { project, marker, defaults } = input;
  const global = listProjects().includes(GLOBAL_PROJECT) ? openProject(GLOBAL_PROJECT) : null;
  return slugs.map((slug): RitualWatch => {
    const doc = project.readItem<Ritual>("ritual", slug);
    if (doc === null) return { slug, watch: null, from: "unknown", surface: null, problem: "the ritual cannot be read" };
    try {
      const { profile } = resolveProfile({ policy: doc.header.policy, repo: repoProfiles(marker), global: (name) => global?.readItem<Profile>("profile", name)?.header });
      const choice = chooseWatch({ watch: profile.watch, project: project.name, defaults });
      return { slug, watch: choice.value, from: choice.from, surface: profile.surface };
    } catch (cause) {
      return { slug, watch: null, from: "unknown", surface: null, problem: errorMessage(cause) };
    }
  });
}

function originWords(from: RitualWatch["from"]): string {
  if (from === "profile") return "from its profile";
  if (from === "workspace") return "the workspace default";
  if (from === "global") return "the global default";
  if (from === "built-in") return "nothing set";
  return "not known";
}

function ritualLine(ritual: RitualWatch): string {
  if (ritual.problem !== undefined) return `  ${ritual.slug}: ! ${ritual.problem}`;
  if (ritual.watch === null) return `  ${ritual.slug}: ${originWords(ritual.from)}`;
  const ignored = ritual.watch === "hc" && ritual.surface !== "headless" ? `; ignored, its surface is ${ritual.surface ?? "not headless"}` : "";
  return `  ${ritual.slug}: ${ritual.watch} (${originWords(ritual.from)}${ignored})`;
}

/** What `watch show` reads of this machine's hc: null when a core answers, else why not. */
interface HcState {
  answers: boolean;
  why: string | null;
}

function showText(input: { defaults: WatchDefaultView; hc: HcState; here: ProjectWatches | null }): void {
  const { defaults, hc, here } = input;
  const { global, workspaces } = defaults;
  console.log(global === null ? "global default: not set (off)" : `global default: ${global.value} (set ${when(global.at)} on ${global.host})`);
  for (const row of workspaces) console.log(`workspace ${row.scope.replace("workspace:", "")}: ${row.value} (set ${when(row.at)} on ${row.host})`);
  console.log(hc.answers ? "hc core on this machine: answers" : `hc core on this machine: ! ${hc.why ?? "does not answer"}`);
  if (here === null) return;
  if (here.noCheckout !== undefined) {
    console.log(`! no checkout of ${here.project} on this host, so its runs do not start here and their watch value is not known: ${here.noCheckout}`);
    if (here.rituals.length > 0) console.log(`rituals of ${here.project} in the store: ${here.rituals.map((ritual) => ritual.slug).join(", ")}`);
    return;
  }
  console.log(here.rituals.length === 0 ? `no rituals of ${here.project} on this host` : `rituals of ${here.project}:`);
  for (const ritual of here.rituals) console.log(ritualLine(ritual));
}

async function showVerb(args: ParsedArgs): Promise<number> {
  const defaults = readWatchDefaults();
  const why = await hcUnavailable();
  const hc: HcState = { answers: why === null, why };
  const name = hereProject(args);
  const here = name === null ? null : projectWatches(name, defaults);
  if (args.json) {
    const rows = {
      global: defaults.global === null ? null : { value: defaults.global.value, at: defaults.global.at, host: defaults.global.host, who: defaults.global.who },
      workspaces: defaults.workspaces.map((row) => ({ workspace: row.scope.replace("workspace:", ""), value: row.value, at: row.at, host: row.host, who: row.who })),
    };
    const json = { ok: true, defaults: rows, hc };
    printJson(here === null ? json : { ...json, project: here.project, rituals: here.rituals, noCheckout: here.noCheckout ?? null });
    return 0;
  }
  showText({ defaults, hc, here });
  return 0;
}

// --- doctor ------------------------------------------------------------------------------

/** The project of the marker at `cwd`, or null outside one or when the marker does not parse (it has its own doctor line). */
function projectAt(cwd: string): string | null {
  try {
    return findMarker(cwd)?.project ?? null;
  } catch {
    return null;
  }
}

/** What would start a viewer: in a project, each ritual that can still run and resolves to `hc` on a headless surface; outside one, a global `hc` default. */
function viewedBy(cwd: string, defaults: WatchDefaultView): string[] {
  const name = projectAt(cwd);
  if (name === null) return defaults.global?.value === "hc" ? ["the global default"] : [];
  const rituals = projectWatches(name, defaults).rituals;
  return rituals.filter((ritual) => ritual.watch === "hc" && ritual.surface === "headless").map((ritual) => `ritual ${ritual.slug} (${originWords(ritual.from)})`);
}

/**
 * The doctor line of watch (0.148.0): one warning when a ritual of the project here would get a viewer
 * in hc (its value resolves to `hc` by the real precedence on a headless surface; a workspace `off` over
 * a global `hc` gives none, nor does an unused profile) and no hc core answers on this machine. Outside
 * a project it warns when the global default is `hc`. hc is asked only then, once per doctor call. Any
 * hc call starts a core when none runs (`hc server status` too, checked on hc 0.1.14), so the check may
 * start one.
 */
export function watchDoctorLines(input: { cwd: string; check?: () => string | null; defaults?: WatchDefaultView }): string[] {
  const viewed = viewedBy(input.cwd, input.defaults ?? readWatchDefaults());
  if (viewed.length === 0) return [];
  const why = (input.check ?? hcUnavailableSync)();
  if (why === null) return [];
  return [`WARN: ${viewed.join(", ")} would get a viewer in hc (watch = hc), and no hc core answers on this machine (${why}): those runs go on without a viewer, with a watch-fallback warning. Start hc, or run darius watch set off`];
}

// --- set and unset -----------------------------------------------------------------------

function setVerb(args: ParsedArgs, value: WatchSetting | null): number {
  const workspace = workspaceFlag(args);
  const scope = workspace === undefined ? GLOBAL_SCOPE : workspaceScope(workspace);
  try {
    setWatchDefault({ scope, value });
  } catch (cause) {
    return refuse(args, errorMessage(cause));
  }
  const where = workspace === undefined ? "all workspaces" : `the workspace ${workspace}`;
  const message =
    value === null
      ? `The watch default for ${where} is unset: its runs take ${workspace === undefined ? "off" : "the global default when one is set, else off"}.`
      : `Headless runs in ${where} now take watch ${value}, unless a profile sets watch.`;
  if (args.json) {
    printJson({ ok: true, scope: workspace === undefined ? "global" : `workspace:${workspace}`, value, message });
    return 0;
  }
  console.log(`✓ ${message}`);
  return 0;
}

const HELP = `usage: darius watch show|set|unset

  watch show [--json]
  watch set hc|off [--workspace <project>] [--json]
  watch unset [--workspace <project>] [--json]

hc: a headless run gets a viewer in an hc terminal. The run itself does not change.
Without --workspace, set and unset change the default for all workspaces.
A profile's watch in .darius.toml wins over both defaults. Watch has an effect only on a run
whose surface is headless. The viewer is darius run watch <run>.`;

export const watchCommand: Command = {
  name: "watch",
  summary: "show a headless run in an hc terminal, for a person: show, set, unset",
  usage: `watch ${VERBS.replaceAll(" | ", "|")}`,
  help: HELP,
  run(args: ParsedArgs): Promise<number> {
    const verb = args.positional[0];
    if (verb === undefined || !VERB_FLAGS.has(verb)) throw new UsageError(`watch needs a verb: ${VERBS}`);
    checkFlags(args, verb);
    if (verb === "show") {
      if (args.positional.length > 1) throw new UsageError("watch show takes no argument");
      return showVerb(args);
    }
    // A run must not choose which runs get a viewer.
    if (isSet("DARIUS_RUN") || isSet("DARIUS_RUN_POLICY")) return Promise.resolve(refuse(args, "darius watch set and unset are for a person; a run does not change which runs get a viewer"));
    if (verb === "unset") {
      if (args.positional.length > 1) throw new UsageError("watch unset takes no value");
      return Promise.resolve(setVerb(args, null));
    }
    if (args.positional.length > 2) throw new UsageError("watch set takes one value: hc or off");
    return Promise.resolve(setVerb(args, parseWatchArg(args.positional[1])));
  },
};
