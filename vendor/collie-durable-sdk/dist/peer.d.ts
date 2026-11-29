export interface PeerCred {
    pid: number;
    uid: number;
    gid: number;
}
/** `self`: the program's own pid. `descendant`: a child, grandchild and so on. `other`: neither. `unknown`: the walk broke. */
export type Relation = "self" | "descendant" | "other" | "unknown";
/** True when this runtime and platform can read the peer's credentials. */
export declare const peerCredsAvailable: () => boolean;
/** The peer of an accepted Unix socket, or undefined when it cannot be read. */
export declare function peerOf(fd: number): PeerCred | undefined;
/** The parent of a process, from `/proc/<pid>/status`. Undefined when the process is gone or unreadable. */
export declare function parentOf(pid: number): number | undefined;
/**
 * Walk up from `pid` through parent links. Reaching `self` means the peer is the program or below it. The walk
 * ends at pid 1 (or 0) with `other`. A process that is gone before the walk starts, or a broken link on the way,
 * is `unknown`: the caller must not read that as `other`.
 */
export declare function relationOf(pid: number, self?: number, parent?: (p: number) => number | undefined): Relation;
