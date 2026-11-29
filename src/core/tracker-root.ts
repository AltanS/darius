/**
 * Where the tracker tree of a checkout is, and the one place that answers it
 * for native code (0.78.0, docs/concept.md, "No .tracker link").
 *
 *   store  the nearest `.darius.toml` lists `milestone` in `kinds`: the tree is
 *          `<state dir>/<project>/tracker` (`treeDir`). The checkout holds no
 *          `.tracker` path at all; darius never creates one and never reads one.
 *   git    a real `.tracker/` folder in the checkout, kept in git (deprecated).
 *   none   neither.
 *
 * The router hands the store tree to the vendored engine in two env vars
 * (`TRACKER_ROOT_ENV`, `CHECKOUT_ROOT_ENV`); src/legacy/lib/tracker-root.ts
 * reads them.
 *
 * Migration: a checkout from before 0.78.0 has a `.tracker` symlink into the
 * store. `removeOwnTreeLink` removes it, and only it: never a real folder,
 * never a link that points anywhere else.
 */

import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { findMarker, MARKER_FILE } from "./marker.ts";
import { findTrackerDir, projectDir } from "./paths.ts";
import { sandboxWarning } from "./sandbox.ts";
import { treeDir } from "./tree.ts";

/** The env var that names the store tree for the legacy engine. */
export const TRACKER_ROOT_ENV = "DARIUS_TRACKER_ROOT";
/** The env var that names the checkout for the legacy engine. */
export const CHECKOUT_ROOT_ENV = "DARIUS_CHECKOUT_ROOT";

/** The old name of the tree in a checkout: a git-mode folder, or the pre-0.78.0 link. */
export const TRACKER_FOLDER = ".tracker";

/** The `.gitignore` line that kept the old link out of git. darius no longer writes it. */
export const TRACKER_IGNORE = "/.tracker";

/** Where the tracker tree of a checkout is. */
export type TrackerWhere =
  | { mode: "store"; trackerRoot: string; checkout: string; project: string }
  | { mode: "git"; trackerRoot: string; checkout: string; project: string | null }
  | { mode: "none"; trackerRoot: null; checkout: null; project: string | null };

/** The store tree of `project` on this host: `<state dir>/<project>/tracker`. */
export function storeTreeOf(project: string): string {
  return treeDir({ root: projectDir(project) });
}

/**
 * The tracker tree for `cwd`. The nearest marker decides store mode; else
 * the nearest `.tracker/` folder is git mode. Reads only. A marker that does
 * not parse throws, as `findMarker` does.
 */
export function resolveTrackerRoot(cwd: string): TrackerWhere {
  const marker = findMarker(cwd);
  if (marker !== null && marker.kinds.includes("milestone")) {
    return { mode: "store", trackerRoot: storeTreeOf(marker.project), checkout: marker.dir, project: marker.project };
  }
  const project = marker === null ? null : marker.project;
  const folder = findTrackerDir(cwd);
  if (folder === null) return { mode: "none", trackerRoot: null, checkout: null, project };
  return { mode: "git", trackerRoot: folder, checkout: dirname(folder), project };
}

/**
 * Sets (store mode) or clears (otherwise) the engine env in this process, so
 * a value inherited from a parent darius never points the engine at another
 * project's tree.
 */
export function applyEngineEnv(where: TrackerWhere | null): void {
  delete process.env[TRACKER_ROOT_ENV];
  delete process.env[CHECKOUT_ROOT_ENV];
  if (where === null || where.mode !== "store") return;
  process.env[TRACKER_ROOT_ENV] = where.trackerRoot;
  process.env[CHECKOUT_ROOT_ENV] = where.checkout;
}

function realOrResolved(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** `path` relative to `root` with `/` separators when it lies inside it (`""` for the root), else null. */
function inside(root: string, path: string): string | null {
  const rel = relative(root, path);
  if (rel === "") return "";
  if (rel.startsWith("..") || isAbsolute(rel)) return null;
  return rel.split(sep).join("/");
}

/** What `<checkout>/.tracker` is, seen from store mode. */
export type TreeLinkState =
  | { kind: "missing" }
  /** The pre-0.78.0 link into this project's store tree: safe to remove. */
  | { kind: "own-link"; path: string; target: string }
  /** A link to anywhere else: never touched. */
  | { kind: "foreign-link"; path: string; target: string }
  /** A real folder or file: never touched. */
  | { kind: "real"; path: string };

/** Classifies `<checkout>/.tracker` against the store tree `tree`. Reads only. */
export function treeLinkState(checkout: string, tree: string): TreeLinkState {
  const path = join(checkout, TRACKER_FOLDER);
  const stats = lstatSync(path, { throwIfNoEntry: false });
  if (stats === undefined) return { kind: "missing" };
  if (!stats.isSymbolicLink()) return { kind: "real", path };
  const target = resolve(dirname(path), readlinkSync(path));
  const same = target === resolve(tree) || realOrResolved(path) === realOrResolved(tree);
  return same ? { kind: "own-link", path, target } : { kind: "foreign-link", path, target };
}

/**
 * Removes the pre-0.78.0 `.tracker` link of a store-mode checkout when it
 * points into this project's store tree. Returns the one notice line to
 * print on stderr, or null when nothing was removed (no store mode, no link,
 * a real folder, a foreign link, or an error: migration never stops a verb).
 */
export function removeOwnTreeLink(cwd: string): string | null {
  try {
    const where = resolveTrackerRoot(cwd);
    if (where.mode !== "store") return null;
    const state = treeLinkState(where.checkout, where.trackerRoot);
    if (state.kind !== "own-link") return null;
    unlinkSync(state.path);
    return `darius: removed the old .tracker link in ${where.checkout}; the tracker tree is in ${where.trackerRoot} (darius root)`;
  } catch {
    return null;
  }
}

/** True when `<checkout>/.gitignore` still has the `/.tracker` line the old link needed. */
export function hasStaleIgnoreLine(checkout: string): boolean {
  try {
    const text = readFileSync(join(checkout, ".gitignore"), "utf8");
    return text.split(/\r?\n/u).some((line) => line.trim() === TRACKER_IGNORE);
  } catch {
    return false;
  }
}

/** The part after the last `.tracker` segment of a path (`../.tracker/M1/x` gives `M1/x`), or null. */
function afterTrackerSegment(path: string): string | null {
  const parts = path.split(/[\\/]+/u);
  const at = parts.lastIndexOf(TRACKER_FOLDER);
  if (at < 0) return null;
  return parts.slice(at + 1).filter((part) => part !== "").join("/");
}

/**
 * The tracker-relative path (`M1-x/01-y.md`, `""` for the root) a path
 * argument names in store mode, or null when it names nothing in the tree.
 * Accepts the tracker-relative form, the old `.tracker/...` form (also with
 * `./`, `../` or an absolute checkout path before it), and an absolute path
 * into the store tree.
 */
export function treeRelative(input: string, where: { trackerRoot: string; checkout: string }): string | null {
  const trimmed = input.trim();
  if (isAbsolute(trimmed)) {
    const direct = inside(resolve(where.trackerRoot), resolve(trimmed));
    if (direct !== null) return direct;
    const real = inside(realOrResolved(where.trackerRoot), realOrResolved(trimmed));
    if (real !== null) return real;
    const inCheckout = inside(resolve(where.checkout), resolve(trimmed));
    return inCheckout === null ? null : afterTrackerSegment(inCheckout);
  }
  const after = afterTrackerSegment(trimmed);
  if (after !== null) return after;
  const rel = trimmed.replace(/^(?:\.\/)+/u, "");
  return rel === "." ? "" : rel;
}

/**
 * The one key of a spec: the tracker-relative path with `/` separators and no
 * `.tracker/` prefix (`M1-x/01-y.md`), whichever form names it. The twin of
 * `specKey` in src/legacy/lib/tracker-root.ts; both give the same key. Every
 * place that matches a thread, claim or ledger line to a spec compares these
 * keys. Stored forms are never rewritten: an old thread keeps `.tracker/...`.
 * A reference that names nothing in the tree comes back trimmed.
 */
export function specKey(input: string, where: { trackerRoot: string; checkout: string }): string {
  const trimmed = input.trim();
  return (treeRelative(trimmed, where) ?? trimmed).split("\\").join("/");
}

/** Folders of the tree that hold no specs. */
const NON_SPEC_DIRS: ReadonlySet<string> = new Set(["archive", "worklog"]);

/**
 * The specs a bare file name (`01-y.md`) names: one tracker-relative path
 * per milestone folder that holds it, sorted. Empty for a name with a `/`
 * or without `.md`.
 */
export function bareSpecMatches(trackerRoot: string, name: string): string[] {
  if (name === "" || name.includes("/") || !name.endsWith(".md")) return [];
  const found: string[] = [];
  try {
    for (const entry of readdirSync(trackerRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name.startsWith("_") || NON_SPEC_DIRS.has(entry.name)) continue;
      if (lstatSync(join(trackerRoot, entry.name, name), { throwIfNoEntry: false }) !== undefined) found.push(`${entry.name}/${name}`);
    }
  } catch {
    return [];
  }
  return found.toSorted();
}

/** The file of tracker-relative `rel` when it exists, or the one spec a bare name names; else null. */
function findInTree(trackerRoot: string, rel: string): string | null {
  if (rel === "") return trackerRoot;
  const joined = join(trackerRoot, rel);
  if (lstatSync(joined, { throwIfNoEntry: false }) !== undefined) return joined;
  const bare = bareSpecMatches(trackerRoot, rel);
  return bare.length === 1 ? join(trackerRoot, bare[0] ?? rel) : null;
}

/**
 * The absolute file a path argument names (0.101.0: one resolver for every
 * mode). The forms: tracker-relative (`M1-x/01-y.md`), a bare name
 * (`01-y.md`, when exactly one milestone holds it), the old `.tracker/` form
 * and an absolute path inside the tree. A relative path with no `.tracker`
 * segment that exists from `cwd` keeps that meaning. Else it is read from the
 * tree. Store mode never looks at a `.tracker` path in the checkout. Without
 * a tree, or for a name that matches nothing, the answer is a path that
 * does not exist; the verb says so with `missingTreePathMessage`.
 */
export function resolveTreeArg(input: string, cwd: string, where: TrackerWhere = resolveTrackerRoot(cwd)): string {
  const trimmed = input.trim();
  if (where.mode === "none") return resolve(cwd, trimmed);
  if (where.mode === "git") {
    const direct = resolve(cwd, trimmed);
    if (lstatSync(direct, { throwIfNoEntry: false }) !== undefined) return direct;
    const gitRel = treeRelative(trimmed, where);
    return (gitRel === null ? null : findInTree(where.trackerRoot, gitRel)) ?? direct;
  }
  if (!isAbsolute(trimmed) && afterTrackerSegment(trimmed) === null) {
    const fromCwd = resolve(cwd, trimmed);
    if (lstatSync(fromCwd, { throwIfNoEntry: false }) !== undefined) return fromCwd;
  }
  const rel = treeRelative(trimmed, where);
  if (rel === null) return resolve(cwd, trimmed);
  return findInTree(where.trackerRoot, rel) ?? join(where.trackerRoot, rel);
}

/**
 * The text after `<verb>: ` when a path argument names nothing. It names
 * the tracker-relative form it looked for, the tracker root and the next
 * command. A bare name that several milestones hold lists them all. With no
 * tree it names the directory that has none.
 */
export function missingTreePathMessage(input: string, kind: string, cwd: string, where: TrackerWhere = resolveTrackerRoot(cwd)): string {
  if (where.mode === "none") return `${kind} not found: ${input.trim()} (${noTreeReason(cwd)})`;
  const rel = treeRelative(input, where) ?? input.trim();
  const same = bareSpecMatches(where.trackerRoot, rel);
  if (same.length > 1) {
    return `${kind} name is ambiguous: ${rel} matches ${same.join(", ")} (tracker root ${where.trackerRoot})\n  next: run the same command with one of those paths`;
  }
  return `${kind} not found: ${rel} (tracker root ${where.trackerRoot}; paths are tracker-relative, e.g. M1-x/01-y.md)\n  next: darius list specs`;
}

/** The most direct child folders `noTreeReason` names. */
const UMBRELLA_MAX = 5;

/**
 * The direct child folders of `cwd` that hold a `.darius.toml`, sorted, at
 * most `UMBRELLA_MAX` (0.138.0). Dot folders and `node_modules` are skipped.
 * An agent started in an umbrella folder above the repos finds its way down.
 */
function projectsBelow(cwd: string): string[] {
  let names: string[];
  try {
    names = readdirSync(resolve(cwd)).toSorted();
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const name of names) {
    if (found.length === UMBRELLA_MAX) break;
    if (name.startsWith(".") || name === "node_modules") continue;
    if (holdsMarker(join(resolve(cwd), name))) found.push(name);
  }
  return found;
}

/**
 * True when `dir` is a folder (a link to one counts) with a `.darius.toml` file in it. Any
 * error on the entry is false: a plain file such as CLAUDE.md (Bun throws ENOTDIR for a stat
 * below it), a folder this user cannot read (EACCES), a link loop (ELOOP).
 */
function holdsMarker(dir: string): boolean {
  try {
    if (statSync(dir, { throwIfNoEntry: false })?.isDirectory() !== true) return false;
    return statSync(join(dir, MARKER_FILE), { throwIfNoEntry: false })?.isFile() === true;
  } catch {
    return false;
  }
}

/** `a darius project is below: klaracase/ (cd klaracase); ` for the folders `cwd` holds, or an empty text. */
function belowHint(cwd: string): string {
  const below = projectsBelow(cwd);
  if (below.length === 0) return "";
  const list = below.map((name) => `${name}/ (cd ${name})`).join(", ");
  return `${below.length === 1 ? "a darius project is" : "darius projects are"} below: ${list}; or `;
}

/**
 * Why `cwd` has no tracker, in one sentence with the fix (0.101.0). The case
 * of an agent that runs from a directory outside the project: no marker
 * above it, or a marker of a project whose tracker lives elsewhere. When a
 * direct child folder holds a `.darius.toml`, the sentence names it (0.138.0).
 */
export function noTreeReason(cwd: string): string {
  let marker: ReturnType<typeof findMarker> = null;
  try {
    marker = findMarker(cwd);
  } catch {
    // A marker that does not parse is reported by the verbs that need it.
  }
  const hint = belowHint(cwd);
  if (marker === null) {
    return `${resolve(cwd)} has no .darius.toml and no .tracker/ above it, so this is not a darius project; ${hint}cd into the repo that holds the tracker, then run: darius root`;
  }
  return `${marker.dir} is the darius project ${marker.project} but has no tracker: no .tracker/ folder and "milestone" is not in kinds; ${hint}cd into the repo that holds the tracker (a clone below this directory?), then run: darius root`;
}

/**
 * A real `.tracker/` folder in `cwd` or in a dir between it and `markerDir`
 * (the marker's own dir excluded), or null (0.105.0). That is the legacy tree
 * of a nested repo with no marker of its own: the marker's project does not
 * own it, and onboard there would act on the marker's checkout instead. Only
 * a diagnostic for `onboard` and `doctor`: it never resolves a tree, and
 * nothing reads the folder it finds.
 */
export function nestedLegacyTracker(cwd: string, markerDir: string): string | null {
  const top = resolve(markerDir);
  let dir = resolve(cwd);
  if (inside(top, dir) === null) return null;
  while (dir !== top) {
    const path = join(dir, TRACKER_FOLDER);
    const stats = lstatSync(path, { throwIfNoEntry: false });
    if (stats !== undefined && stats.isDirectory()) return path;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

/** The fix for a nested legacy tree at `folder`: its own project, then the move. */
export function nestedLegacyFix(folder: string): string {
  const repo = dirname(folder);
  return `cd ${repo}, darius init --project <name> (a new project for that repo), then darius onboard`;
}

/**
 * The notes the full `doctor` adds about where the tree is (0.78.0). They go
 * to stdout after the report, or to stderr with `--json`. A note never
 * changes the exit code.
 *
 *   store mode  a `/.tracker` line left in `.gitignore` (the old link needed
 *               it; darius does not edit `.gitignore`), and a `.tracker` path
 *               left in the checkout (never read, never removed by darius)
 *   git mode    the mode is deprecated: `darius onboard` moves the tree
 *   nested      a legacy `.tracker/` below the marker's dir that the marker's
 *               project does not own (0.105.0), with the fix
 */
export function doctorNotes(cwd: string): string[] {
  // Per host, not per tree (0.114.0): a run without the mask can read darius secret files.
  const sandbox = sandboxWarning();
  const notes: string[] = sandbox === undefined ? [] : [sandbox];
  let where: TrackerWhere;
  let marker: ReturnType<typeof findMarker>;
  try {
    where = resolveTrackerRoot(cwd);
    marker = findMarker(cwd);
  } catch {
    return notes;
  }
  const nested = marker === null ? null : nestedLegacyTracker(cwd, marker.dir);
  if (nested !== null && marker !== null) {
    notes.push(`NOTE: ${nested} is a legacy tracker folder in a repo below the project ${marker.project} (${marker.dir}), and that project does not own it. To move it into the store: ${nestedLegacyFix(nested)}.`);
  }
  if (where.mode === "store") {
    if (hasStaleIgnoreLine(where.checkout)) {
      notes.push(`NOTE: .gitignore has a ${TRACKER_IGNORE} line. darius no longer makes a .tracker link, so you can remove the line.`);
    }
    const state = treeLinkState(where.checkout, where.trackerRoot);
    if (state.kind === "real") notes.push(`NOTE: ${state.path} is in this checkout. darius does not read it; the tracker tree is in ${where.trackerRoot}.`);
    if (state.kind === "foreign-link") notes.push(`NOTE: ${state.path} links to ${state.target}. darius does not read it; the tracker tree is in ${where.trackerRoot}.`);
  } else if (where.mode === "git" && nested === null) {
    notes.push("NOTE: this tracker is in git (.tracker/). Git mode is deprecated. Run darius onboard scan, then darius onboard, to move it into the darius store.");
  }
  return notes;
}

/**
 * The tracker tree of a checkout dir: the store tree when the checkout's
 * marker lists `milestone`, else `<checkout>/.tracker` (git mode). A marker
 * that does not parse counts as git mode here: the readers that use this only read.
 */
export function trackerDirOfCheckout(checkout: string): string {
  try {
    const where = resolveTrackerRoot(checkout);
    if (where.mode === "store" && resolve(where.checkout) === resolve(checkout)) return where.trackerRoot;
  } catch {
    // Fall through to the folder.
  }
  return join(checkout, TRACKER_FOLDER);
}
