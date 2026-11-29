/**
 * The terminal-multiplexer markers a run must never inherit (0.149.0). A multiplexer tells the processes in
 * one of its panes which pane they are in, by environment variables. A run that kept the markers of the pane
 * `darius run now` was typed in made the multiplexer's session hook report the run's Claude session for that
 * pane, and the phone then showed the run in place of the real session.
 *
 * ONE list and ONE function. Every place that builds the environment of a harness child takes the parent's
 * environment through `withoutMultiplexerMarkers`: the headless launch and the gate check (`buildEnv`,
 * src/runner/launch.ts), the box (src/core/box-host.ts) and the login probe (src/runner/plan-login.ts).
 * test/multiplexer-env.test.ts keeps the list in this file alone.
 *
 * Not in the list: a variable that names a program (`HERDR_BIN_PATH`), and `HC_SESSION`, which darius itself
 * passes when it calls `hc` from the runner. The attended surfaces (src/surface/herdr.ts, hc.ts) hand the
 * multiplexer only the run's own variables (`tabEnv`), so the NEW pane keeps the markers the multiplexer sets
 * for it; the parent's values are never written over them.
 */

/** The names that identify a pane or a terminal of a multiplexer: herdr, tmux, zellij, hc, tern and rex. */
export const MULTIPLEXER_MARKERS: readonly string[] = [
  "HERDR_ENV",
  "HERDR_PANE_ID",
  "HERDR_SOCKET_PATH",
  "HERDR_TAB_ID",
  "HERDR_WORKSPACE_ID",
  "TMUX",
  "TMUX_PANE",
  "ZELLIJ",
  "ZELLIJ_PANE_ID",
  "ZELLIJ_SESSION_NAME",
  "HC_TERMINAL_ID",
  "HC_TERMINAL_SOCKET",
  "TERN_PANE",
  "TERN_PANE_SOCKET",
  "REX_BLOCK",
  "REX_SERVER",
];

/** An environment: names to values, a value being absent for a name that is unset. */
export interface Env {
  [name: string]: string | undefined;
}

/** A copy of `env` without the multiplexer markers. Every other variable stays as it is. */
export function withoutMultiplexerMarkers(env: Env): Env {
  const copy = { ...env };
  for (const name of MULTIPLEXER_MARKERS) delete copy[name];
  return copy;
}
