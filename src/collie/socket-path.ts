/**
 * Where darius's Collie agent listens (0.149.0, docs/collie.md): `$XDG_RUNTIME_DIR/darius-collie/agent.sock`.
 * The SDK makes the folder with mode 0700. The box (src/core/box.ts) gives a run an empty tmpfs over
 * `$XDG_RUNTIME_DIR`, so a run cannot reach the socket; the box check step `collie-socket` proves it.
 * This file imports no SDK, so the box check and the CLI can name the path cheaply.
 */

import { join } from "node:path";

/** The folder under the runtime dir. */
export const COLLIE_DIR_NAME = "darius-collie";
/** The socket's file name. */
export const COLLIE_SOCKET_NAME = "agent.sock";
/** The agent's own status note, next to the folder in the runtime dir: why it did not open, how many panes it shows. */
export const COLLIE_STATUS_NAME = "darius-collie-status.json";

/** The socket path under the runtime dir `dir`. */
export function collieSocketIn(dir: string): string {
  return join(dir, COLLIE_DIR_NAME, COLLIE_SOCKET_NAME);
}

/** `$XDG_RUNTIME_DIR`, or undefined when it is not set to an absolute path. */
export function runtimeDir(env: Readonly<Record<string, string | undefined>> = process.env): string | undefined {
  const dir = env.XDG_RUNTIME_DIR;
  return dir !== undefined && dir.startsWith("/") ? dir : undefined;
}

/** The socket path on this host, or undefined without a runtime dir. */
export function collieSocketPath(env: Readonly<Record<string, string | undefined>> = process.env): string | undefined {
  const dir = runtimeDir(env);
  return dir === undefined ? undefined : collieSocketIn(dir);
}

/** The status note's path, or undefined without a runtime dir. */
export function collieStatusPath(env: Readonly<Record<string, string | undefined>> = process.env): string | undefined {
  const dir = runtimeDir(env);
  return dir === undefined ? undefined : join(dir, COLLIE_STATUS_NAME);
}

/** The one command the operator runs to attach the agent to Collie. darius never runs it. */
export function attachCommand(socket: string): string {
  return `collie durable attach darius --socket ${socket} --restart`;
}
