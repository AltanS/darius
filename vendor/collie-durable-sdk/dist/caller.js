// Who may act through the socket: the descendant check, and a program's own rule on top of it. The Bun server
// (server.ts) reads the peer of each connection (peer.ts) and calls `refuseCaller` before every act. No runtime
// import but node:fs, and nothing of Bun: the Node entry loads this file to refuse a rule it cannot run.
import { readFileSync } from "node:fs";
import { HttpError } from "./core/receipts.js";
/** How long a program's rule may take before the act is refused. */
export const CALLER_RULE_MS = 2000;
/** The message of a refusal by the program's own rule. */
export const CALLER_RULE_REFUSED = "the program's own caller rule refused this caller";
/**
 * The program's own rule in a check, or undefined for `descendant` and `off`. Any other value counts as a rule, so a
 * value that is not a function fails closed: calling it throws, and every act from an `other` caller is refused.
 */
export function ruleOf(check) {
    return check === "descendant" || check === "off" ? undefined : check;
}
/**
 * Stop the start when `check` needs the peer's credentials and this runtime cannot read them. `descendant` and a rule
 * both need them; `off` does not. The message names `callerCheck`.
 */
export function assertCallerCheck(check, peerCreds) {
    if (check === "off" || peerCreds)
        return;
    if (ruleOf(check) !== undefined) {
        throw new Error('callerCheck as a function needs Bun on Linux to read the peer of a socket, and runs after the descendant check; this runtime cannot read it, so the start stops. Pass callerCheck: "off" to run without any check');
    }
    throw new Error('the descendant check needs Bun on Linux to read the peer of a socket; pass callerCheck: "off" to run without it');
}
/**
 * Throw 403 `caller-refused` when this caller may read but not act. The descendant check runs first and refuses
 * `self`, `descendant` and `unknown` without asking the rule. Only an `other` reaches a rule, and only `true` within
 * `ruleMs` lets it through: `false`, any other value, a throw, a rejection or a rule that takes longer is a refusal.
 */
export async function refuseCaller(check, caller, ruleMs = CALLER_RULE_MS) {
    if (check === "off")
        return;
    if (caller.relation === "unknown")
        throw new HttpError(403, "caller-refused", { message: "the caller could not be told apart from the program or its tools" });
    if (caller.relation !== "other")
        throw new HttpError(403, "caller-refused", { message: "the caller is the program itself or one of its descendants" });
    const rule = ruleOf(check);
    if (rule === undefined)
        return;
    if (!(await allows(rule, caller, ruleMs)))
        throw new HttpError(403, "caller-refused", { message: CALLER_RULE_REFUSED });
}
/** True only when the rule answers exactly `true` within `ms`. A throw, a rejection or a later answer is false. */
async function allows(rule, caller, ms) {
    let timer;
    const late = new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), ms);
    });
    try {
        // A JavaScript program can return anything; only `true` counts.
        return (await Promise.race([Promise.resolve().then(() => rule(caller)), late])) === true;
    }
    catch {
        return false;
    }
    finally {
        clearTimeout(timer);
    }
}
/**
 * The systemd unit a process runs in, from `/proc/<pid>/cgroup`: the last path segment that ends in `.service` or
 * `.scope`, for example `collie.service`. Undefined when the process is gone, the file cannot be read or no segment
 * fits. It never throws.
 *
 * This identifies a process of the same user by its unit. It is not a wall: a program of the same user can start
 * itself in a unit of that name (`systemd-run --user --unit=<name>`). The box (a sandbox that keeps the agent's
 * tools away from the socket) stays the real gate.
 */
export function systemdUnitOf(pid, read = (path) => readFileSync(path, "utf8")) {
    try {
        if (!Number.isSafeInteger(pid) || pid <= 0)
            return undefined;
        let unit;
        // One line per hierarchy, `<id>:<controllers>:<path>`; cgroup v2 has the one line `0::<path>`.
        for (const line of read(`/proc/${pid}/cgroup`).split("\n")) {
            const path = line.split(":").slice(2).join(":");
            for (const segment of path.split("/")) {
                if (segment.endsWith(".service") || segment.endsWith(".scope"))
                    unit = segment;
            }
        }
        return unit;
    }
    catch {
        return undefined;
    }
}
