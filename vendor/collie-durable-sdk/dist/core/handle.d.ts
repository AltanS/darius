import { type Store } from "./layout.ts";
import { type Caps, type Hello, type ProgramHooks, type VersionRefusal } from "./types.ts";
/** What `handle` reads and changes. One per program. */
export interface CoreState {
    store: Store;
    hostName: string;
    caps: Caps;
    /**
     * The program's hooks. `onRename` is asked before a workspace or a tab takes a new title (WIRE.md 7.8): `false`
     * refuses it (422 `rename-refused`, nothing changes, the same request id may try again). Absent: every rename the
     * wire accepts is applied. `onSend` and `onAbort` are the pane's fallback, see `PaneHandle.onSend`.
     */
    hooks: ProgramHooks;
    /** Where the core writes its one-line notes, for example a Collie that speaks another wire version. */
    warn?: (line: string) => void;
    /** The Collie versions a refusal was already written for, so each is named once. */
    warned?: Set<number>;
}
/** Per request, from the server that accepted it. */
export interface CallInfo {
    /** Throws, or rejects with, an `HttpError` (403 `caller-refused`) when this caller may read but not act. */
    refuseAct?: () => void | Promise<void>;
}
/** The line a program writes for a refusal: Collie's version first, then the program's own, as Collie's notice row words it. */
export declare function versionLine(refusal: VersionRefusal): string;
export declare function hello(state: CoreState): Hello;
/** Serve one request of the wire. Never throws: a named error becomes its `Problem`, anything else a 500 `internal`. */
export declare function handle(request: Request, state: CoreState, call?: CallInfo): Promise<Response>;
