/**
 * The process tree of a launch, read from /proc (0.151.0). The headless surface
 * uses it to stop a session the way a harness expects: SIGTERM to the harness
 * itself first, so it can end its own background commands and save its state,
 * and at the end SIGKILL to whatever of the tree is still alive.
 *
 * Measured on Claude Code 2.1.332 (2026-11-30): a background command runs in
 * its own session and process group, so a signal to the launch's group does
 * not reach it; the harness ends it itself on SIGTERM. Behind bwrap a group
 * SIGTERM kills bwrap first, and `--die-with-parent` then gives the harness a
 * SIGKILL with no grace. So the signal goes to the first process behind the
 * sandbox prefix, not to the group.
 *
 * A process is named by its pid and its start time (field 22 of
 * `/proc/<pid>/stat`), so a pid that the kernel gave to a new process is never
 * signalled. Where /proc cannot be read, every function returns nothing, and
 * the caller falls back to the group signal.
 */

import { readdirSync, readFileSync } from "node:fs";

/** One process: its pid, its start time in clock ticks since boot, and its `comm`. */
export interface ProcessMark {
  pid: number;
  start: string;
  comm: string;
}

/** The process's mark, or undefined when it is gone or /proc cannot be read. */
export function readMark(pid: number): ProcessMark | undefined {
  let stat: string;
  try {
    stat = readFileSync(`/proc/${String(pid)}/stat`, "utf8");
  } catch {
    return undefined;
  }
  const open = stat.indexOf("(");
  const close = stat.lastIndexOf(")");
  if (open === -1 || close === -1) return undefined;
  // After the comm: state is field 3, so the start time (field 22) is the 20th word.
  const start = stat.slice(close + 2).split(" ")[19];
  if (start === undefined) return undefined;
  return { pid, start, comm: stat.slice(open + 1, close) };
}

/** The pids of the process's children, from every thread's `children` file. */
function childPids(pid: number): number[] {
  const tasks = `/proc/${String(pid)}/task`;
  let threads: string[];
  try {
    threads = readdirSync(tasks);
  } catch {
    return [];
  }
  const pids = threads.flatMap((thread) => {
    try {
      return readFileSync(`${tasks}/${thread}/children`, "utf8").trim().split(/\s+/u).filter((word) => /^\d+$/u.test(word)).map(Number);
    } catch {
      return [];
    }
  });
  return [...new Set(pids)];
}

/** The process and every process below it, root first. Empty when the root is gone. */
export function processTree(root: number): ProcessMark[] {
  const marks: ProcessMark[] = [];
  const seen = new Set<number>();
  const queue = [root];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    if (seen.has(next)) continue;
    seen.add(next);
    const mark = readMark(next);
    if (mark === undefined) continue;
    marks.push(mark);
    queue.push(...childPids(next));
  }
  return marks;
}

/**
 * The first processes of the tree whose `comm` is not a wrapper: the root itself when
 * it is none, else the topmost non-wrappers below the wrappers. In the box that is
 * `darius box enter`, which passes the signal to the harness and its exit code back.
 */
export function behindWrappers(root: number, wrappers: ReadonlySet<string>): ProcessMark[] {
  const found: ProcessMark[] = [];
  const queue = [root];
  const seen = new Set<number>();
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    if (seen.has(next)) continue;
    seen.add(next);
    const mark = readMark(next);
    if (mark === undefined) continue;
    if (wrappers.has(mark.comm)) queue.push(...childPids(next));
    else found.push(mark);
  }
  return found;
}

/** Sends `signal` to the process when it is still the same one (same start time). True when it was sent. */
export function signalMark(mark: ProcessMark, signal: NodeJS.Signals): boolean {
  if (readMark(mark.pid)?.start !== mark.start) return false;
  try {
    process.kill(mark.pid, signal);
    return true;
  } catch {
    return false;
  }
}
