/**
 * `darius login show|set|unset` (0.147.0, docs/keys.md, "Which login a run uses"): the
 * operator's login default, which login order a run takes when its profile sets no
 * `login`. One default for all workspaces and one per workspace; each is a
 * `login.default` line in `_global` (src/core/login-default.ts), so it syncs.
 *
 *   login show [--json]   the defaults, this host's plan login (`claude auth status`:
 *                         present or not and the plan type, never the email or the
 *                         organization) and the plan blocks of every host; for the
 *                         project here or --project, each ritual with its order and
 *                         where it comes from, with the marker of the project's checkout
 *                         on this host (as run-due). No checkout here: no order. No key
 *                         is read.
 *   set and unset refuse --project (exit 2): a default is for --workspace <project>.
 *   login set <order> [--workspace <project>] [--json]
 *                         <order> is plan, key, plan,key or key,plan. Without
 *                         --workspace: the global default
 *   login unset [--workspace <project>] [--json]
 *
 * A person's command: no `audience`. A run must not change the login: `set` and
 * `unset` refuse while DARIUS_RUN or DARIUS_RUN_POLICY is set, as `darius key`
 * does, and the gate denies the line (src/harness/gate.ts, changesLogin).
 */

import { findMarker, type Marker } from "../core/marker.ts";
import { GLOBAL_SCOPE, workspaceScope } from "../core/keys.ts";
import { orderWords, readLoginDefaults, setLoginDefault, type LoginDefaultView } from "../core/login-default.ts";
import { loginOrderProblem, type LoginOrder, type Profile, type Ritual } from "../core/model.ts";
import { ritualLifecycle } from "../core/due.ts";
import { readLedger } from "../core/ledger.ts";
import { GLOBAL_PROJECT, listProjects, openProject, type Project } from "../core/store.ts";
import { projectWorkdir } from "../core/workdir.ts";
import { resolveProfile, type RepoProfiles } from "../harness/profile.ts";
import { chooseLogin } from "../runner/login.ts";
import { planLoginWords } from "../runner/plan-login.ts";
import { errorMessage } from "../runtime.ts";
import type { LoginStatus } from "../web/api.ts";
import { collectLogin } from "../web/login.ts";
import { UsageError, type Command, type ParsedArgs } from "./registry.ts";

const VERBS = "show | set | unset";
const VERB_FLAGS = new Map<string, readonly string[]>([
  ["show", []],
  ["set", ["workspace"]],
  ["unset", ["workspace"]],
]);
const ALWAYS_FLAGS = new Set(["json", "help", "project"]);

/** One ritual of the project here, with the order a run of it takes and where that comes from. */
interface RitualLogin {
  slug: string;
  /** The order; null on the built-in path (nothing set anywhere). */
  order: string[] | null;
  from: string;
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
    if (!known.has(name) && !ALWAYS_FLAGS.has(name)) throw new UsageError(`unknown option --${name} for login ${verb}`);
  }
  // --project names the project of `show`; a default is for a workspace, by --workspace (it once wrote the global default).
  if (args.flags.project !== undefined && verb !== "show") throw new UsageError(`login ${verb} does not take --project: use --workspace <project>, or leave it out for all workspaces`);
}

function workspaceFlag(args: ParsedArgs): string | undefined {
  const value = args.flags.workspace;
  if (value === undefined || value === false) return undefined;
  if (value === true) throw new UsageError("--workspace needs a project name");
  return value;
}

/** `plan`, `key`, `plan,key` or `key,plan` as an order; a usage error otherwise. */
export function parseOrderArg(text: string | undefined): LoginOrder {
  if (text === undefined || text === "") throw new UsageError("login set needs an order: plan, key, plan,key or key,plan");
  const words = text.split(",").map((word) => word.trim());
  const problem = loginOrderProblem(words);
  if (problem !== undefined) throw new UsageError(`'${text}' is not a login order (${problem}): use plan, key, plan,key or key,plan`);
  return words.filter((word): word is "plan" | "key" => word === "plan" || word === "key");
}

// --- show ------------------------------------------------------------------------------

function when(at: string): string {
  return `${at.slice(0, 16).replace("T", " ")} UTC`;
}

/** The project `show` reports on: `--project`, else the marker of the checkout here; null outside one. */
function hereProject(args: ParsedArgs): string | null {
  const named = args.flags.project;
  if (named !== undefined && named !== true && named !== false && named !== "") return named;
  try {
    return findMarker(process.cwd())?.project ?? null;
  } catch {
    return null;
  }
}

/** Where a run of the project finds its marker on this host, as run-due finds it: the marker, or why there is no checkout here. */
type ProjectMarker = { marker: Marker | null } | { missing: string };

function projectMarker(project: Project): ProjectMarker {
  try {
    const where = projectWorkdir(project, readLedger(project));
    return "missing" in where ? { missing: where.detail } : { marker: where.marker };
  } catch (cause) {
    return { missing: errorMessage(cause) };
  }
}

function repoProfiles(marker: Marker | null): RepoProfiles | null {
  if (marker === null) return null;
  const repo: RepoProfiles = { profiles: marker.profiles, file: marker.file };
  if (marker.defaultRitual !== undefined) repo.defaultRitual = marker.defaultRitual;
  return repo;
}

/** The rituals of a project and, when its checkout is not on this host, why their order is not known here. */
interface ProjectLogins {
  project: string;
  rituals: RitualLogin[];
  /** Why the orders are not shown: no checkout of the project on this host. Absent when they are. */
  noCheckout?: string;
}

/**
 * Each ritual of the project with its order and origin: the resolution a run uses, with the
 * marker of the project's checkout on this host (projectWorkdir, as run-due), and no key. With
 * no checkout here a run would not start, so no order is shown, only the slugs.
 */
function projectLogins(name: string, defaults: LoginDefaultView): ProjectLogins {
  if (!listProjects().includes(name)) return { project: name, rituals: [] };
  const project = openProject(name);
  const found = projectMarker(project);
  const slugs = unretiredSlugs(project);
  if ("missing" in found) return { project: name, noCheckout: found.missing, rituals: slugs.map((slug) => ({ slug, order: null, from: "unknown" })) };
  return { project: name, rituals: ritualLogins(slugs, { project, marker: found.marker, defaults }) };
}

/** The rituals that can still run. A retired ritual is terminal and never runs, so it has no login order to show. */
function unretiredSlugs(project: Project): string[] {
  const ledger = readLedger(project);
  return project.listItems("ritual").filter((slug) => ritualLifecycle(ledger, slug) !== "retired");
}

function ritualLogins(slugs: string[], input: { project: Project; marker: Marker | null; defaults: LoginDefaultView }): RitualLogin[] {
  const { project, marker, defaults } = input;
  const global = listProjects().includes(GLOBAL_PROJECT) ? openProject(GLOBAL_PROJECT) : null;
  return slugs.map((slug): RitualLogin => {
    const doc = project.readItem<Ritual>("ritual", slug);
    if (doc === null) return { slug, order: null, from: "built-in", problem: "the ritual cannot be read" };
    try {
      const { profile } = resolveProfile({ policy: doc.header.policy, repo: repoProfiles(marker), global: (name) => global?.readItem<Profile>("profile", name)?.header });
      const choice = chooseLogin({ login: profile.login, project: project.name, defaults });
      return { slug, order: choice.order === null ? null : [...choice.order], from: choice.from };
    } catch (cause) {
      return { slug, order: null, from: "built-in", problem: errorMessage(cause) };
    }
  });
}

function originWords(from: string): string {
  if (from === "profile") return "from its profile";
  if (from === "workspace") return "the workspace default";
  if (from === "global") return "the global default";
  return "nothing set: the key when one resolves, else the plan";
}

function ritualLine(ritual: RitualLogin): string {
  if (ritual.problem !== undefined) return `  ${ritual.slug}: ! ${ritual.problem}`;
  if (ritual.order === null) return `  ${ritual.slug}: ${originWords(ritual.from)}`;
  return `  ${ritual.slug}: ${ritual.order.join(", ")} (${originWords(ritual.from)})`;
}

function showText(status: LoginStatus, here: ProjectLogins | null): void {
  const { global, workspaces } = status.defaults;
  console.log(global === null ? "global default: not set (the key when one resolves, else the plan)" : `global default: ${orderWords(global.order)} (set ${when(global.at)} on ${global.host})`);
  for (const row of workspaces) console.log(`workspace ${row.workspace ?? "?"}: ${orderWords(row.order)} (set ${when(row.at)} on ${row.host})`);
  const method = status.planLogin.method === null ? "" : `, ${status.planLogin.method}`;
  console.log(`plan login on ${status.host}: ${planLoginWords(status.planLogin)}${status.planLogin.present === true ? method : ""}`);
  if (status.planBlock !== null) console.log(`! the plan login on ${status.host} is blocked until ${when(status.planBlock.until)}. End it early: darius key unblock plan`);
  for (const block of status.otherBlocks) console.log(`· the plan login on ${block.host} is blocked until ${when(block.until)}`);
  if (here === null) return;
  if (here.noCheckout !== undefined) {
    console.log(`! no checkout of ${here.project} on this host, so its runs do not start here and their login order is not known: ${here.noCheckout}`);
    if (here.rituals.length > 0) console.log(`rituals of ${here.project} in the store: ${here.rituals.map((ritual) => ritual.slug).join(", ")}`);
    return;
  }
  console.log(here.rituals.length === 0 ? `no rituals of ${here.project} on this host` : `rituals of ${here.project}:`);
  for (const ritual of here.rituals) console.log(ritualLine(ritual));
}

function showVerb(args: ParsedArgs): number {
  const status = collectLogin();
  const name = hereProject(args);
  const here = name === null ? null : projectLogins(name, readLoginDefaults());
  if (args.json) {
    // Only the three fields of the plan login: never an email or an organization.
    const json = { ok: true, host: status.host, defaults: status.defaults, planLogin: status.planLogin, planBlock: status.planBlock, otherBlocks: status.otherBlocks };
    printJson(here === null ? json : { ...json, project: here.project, rituals: here.rituals, noCheckout: here.noCheckout ?? null });
    return 0;
  }
  showText(status, here);
  return 0;
}

// --- set and unset -----------------------------------------------------------------------

function setVerb(args: ParsedArgs, order: LoginOrder | null): number {
  const workspace = workspaceFlag(args);
  const scope = workspace === undefined ? GLOBAL_SCOPE : workspaceScope(workspace);
  try {
    setLoginDefault({ scope, order });
  } catch (cause) {
    return refuse(args, errorMessage(cause));
  }
  const where = workspace === undefined ? "all workspaces" : `the workspace ${workspace}`;
  const message =
    order === null
      ? `The login default for ${where} is unset: its runs take ${workspace === undefined ? "the key when one resolves, else the plan" : "the global default when one is set"}.`
      : `Runs in ${where} now take the login order ${orderWords(order)}, unless a profile sets login.`;
  if (args.json) {
    printJson({ ok: true, scope: workspace === undefined ? "global" : `workspace:${workspace}`, order: order === null ? null : [...order], message });
    return 0;
  }
  console.log(`✓ ${message}`);
  return 0;
}

const HELP = `usage: darius login show|set|unset

  login show [--json]
  login set <order> [--workspace <project>] [--json]
  login unset [--workspace <project>] [--json]

<order> is plan, key, plan,key or key,plan: a run takes the first login that can start now.
Without --workspace, set and unset change the default for all workspaces.
A profile's login in .darius.toml wins over both defaults. See docs/keys.md.`;

export const loginCommand: Command = {
  name: "login",
  summary: "the login order of runs, for a person: show, set, unset (plan login or API key)",
  usage: `login ${VERBS.replaceAll(" | ", "|")}`,
  help: HELP,
  run(args: ParsedArgs): Promise<number> {
    const verb = args.positional[0];
    if (verb === undefined || !VERB_FLAGS.has(verb)) throw new UsageError(`login needs a verb: ${VERBS}`);
    checkFlags(args, verb);
    if (verb === "show") {
      if (args.positional.length > 1) throw new UsageError("login show takes no argument");
      return Promise.resolve(showVerb(args));
    }
    // A run must not choose how runs log in.
    if (isSet("DARIUS_RUN") || isSet("DARIUS_RUN_POLICY")) return Promise.resolve(refuse(args, "darius login set and unset are for a person; a run does not change how runs log in"));
    if (verb === "unset") {
      if (args.positional.length > 1) throw new UsageError("login unset takes no order");
      return Promise.resolve(setVerb(args, null));
    }
    if (args.positional.length > 2) throw new UsageError("login set takes one order, such as plan,key");
    return Promise.resolve(setVerb(args, parseOrderArg(args.positional[1])));
  },
};
