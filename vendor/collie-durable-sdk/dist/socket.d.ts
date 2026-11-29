import type { Json } from "./core/types.ts";
/** The socket path must be absolute and at most 103 bytes. */
export declare function checkSocketPath(path: Json | undefined): string;
/**
 * Make the socket's own folder, mode exactly 0700, or check the one that is there. An existing folder must be a
 * real folder (no symlink), owned by this user, with mode 0700. Anything else stops the start: the program does
 * not chmod or take over a folder it did not make.
 */
export declare function preparePrivateDir(dir: string): void;
/**
 * Clear the way to bind. Nothing at the path: fine. A file that is not a socket, or a socket that is not ours:
 * stop. A socket that answers a connect: another instance is live, stop. Only a dead socket is unlinked.
 */
export declare function clearStaleSocket(path: string, probeMs?: number): Promise<void>;
/** After bind: the socket must be ours and mode 0600, never wider. */
export declare function assertPrivateSocket(path: string): void;
/** Run `bind` with umask 0177, so the socket is created 0600 and never wider, not even for a moment. */
export declare function withNarrowUmask<T>(bind: () => T): T;
