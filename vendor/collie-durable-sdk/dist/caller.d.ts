/** `self`: the program's own pid. `descendant`: a child, grandchild and so on. `other`: neither. `unknown`: the walk broke. */
export type Relation = "self" | "descendant" | "other" | "unknown";
/** The caller of one act, as the program's own rule sees it. */
export interface CallerInfo {
    /** The peer's process id, as the kernel recorded it at connect time. Undefined when it could not be read. */
    readonly pid: number | undefined;
    /** The peer against the program's own pid. The rule only ever sees `other`. */
    readonly relation: Relation;
}
/** A program's own rule: `true` lets the act through, anything else refuses it. */
export type CallerRule = (caller: CallerInfo) => boolean | Promise<boolean>;
/** `descendant` (the default), `off`, or a rule that runs after the descendant check, for a caller that passed it. */
export type CallerCheck = "descendant" | "off" | CallerRule;
/** How long a program's rule may take before the act is refused. */
export declare const CALLER_RULE_MS = 2000;
/** The message of a refusal by the program's own rule. */
export declare const CALLER_RULE_REFUSED = "the program's own caller rule refused this caller";
/**
 * The program's own rule in a check, or undefined for `descendant` and `off`. Any other value counts as a rule, so a
 * value that is not a function fails closed: calling it throws, and every act from an `other` caller is refused.
 */
export declare function ruleOf(check: CallerCheck): CallerRule | undefined;
/**
 * Stop the start when `check` needs the peer's credentials and this runtime cannot read them. `descendant` and a rule
 * both need them; `off` does not. The message names `callerCheck`.
 */
export declare function assertCallerCheck(check: CallerCheck, peerCreds: boolean): void;
/**
 * Throw 403 `caller-refused` when this caller may read but not act. The descendant check runs first and refuses
 * `self`, `descendant` and `unknown` without asking the rule. Only an `other` reaches a rule, and only `true` within
 * `ruleMs` lets it through: `false`, any other value, a throw, a rejection or a rule that takes longer is a refusal.
 */
export declare function refuseCaller(check: CallerCheck, caller: CallerInfo, ruleMs?: number): Promise<void>;
/**
 * The systemd unit a process runs in, from `/proc/<pid>/cgroup`: the last path segment that ends in `.service` or
 * `.scope`, for example `collie.service`. Undefined when the process is gone, the file cannot be read or no segment
 * fits. It never throws.
 *
 * This identifies a process of the same user by its unit. It is not a wall: a program of the same user can start
 * itself in a unit of that name (`systemd-run --user --unit=<name>`). The box (a sandbox that keeps the agent's
 * tools away from the socket) stays the real gate.
 */
export declare function systemdUnitOf(pid: number, read?: (path: string) => string): string | undefined;
