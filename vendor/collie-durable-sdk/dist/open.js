// What `openCollie` takes and gives, the same for the Bun entry (bun/index.ts) and the Node entry (node/index.ts).
// No runtime import: each entry brings its own server.
import { createCore } from "./core/index.js";
/** The variable both sides read to find the socket. */
export const SOCKET_ENV = "COLLIE_DURABLE_SOCKET";
/** The socket path the options name, or the variable's. */
export function socketOf(o, env) {
    const socket = o.socket ?? env[SOCKET_ENV];
    if (!socket)
        throw new Error(`openCollie needs a socket path: pass socket or set ${SOCKET_ENV}`);
    return socket;
}
/** The core the options describe. */
export function coreOf(o) {
    return createCore({ hostName: o.hostName, tailLimit: o.tailLimit, caps: o.caps, hooks: o.hooks, onRename: o.onRename, warn: o.warn });
}
/** A running server and its core, as the handle a program holds. */
export function collieOf(core, running) {
    return {
        address: running.address,
        epoch: core.epoch,
        core,
        workspace: (id, w) => core.workspace(id, w),
        starters: (list) => core.starters(list),
        history: (provider) => core.history(provider),
        ready: () => core.ready(),
        // Stops the server only. Open asks stay open on purpose: a shutdown is not an answer, and the
        // program decides what happens to the work that waits on one.
        close: () => running.close(),
    };
}
