/**
 * The WebContext as React Router's load context. AppLoadContext carries a
 * string index signature, which an interface does not satisfy, so this
 * copies the members into a plain object with the methods bound.
 */

import type { AppLoadContext } from "react-router";

import type { WebContext } from "../../src/web/api.ts";

export function loadContext(context: WebContext): AppLoadContext {
  return {
    viewer: context.viewer,
    nonce: context.nonce,
    canWrite: context.canWrite,
    status: () => context.status(),
    inbox: () => context.inbox(),
    ritual: (project, slug) => context.ritual(project, slug),
    vigil: (project, slug) => context.vigil(project, slug),
    run: (project, run) => context.run(project, run),
    milestone: (project, milestone) => context.milestone(project, milestone),
    system: () => context.system(),
    backups: () => context.backups(),
    findings: () => context.findings(),
    candles: () => context.candles(),
    candle: (project, key) => context.candle(project, key),
    emailSetUp: () => context.emailSetUp(),
    emailProblem: () => context.emailProblem(),
    activity: (project, options) => context.activity(project, options),
    pending: (project) => context.pending(project),
    followUp: (project, run) => context.followUp(project, run),
    peers: () => context.peers(),
    fleet: () => context.fleet(),
    workspaces: () => context.workspaces(),
    keys: () => context.keys(),
    login: () => context.login(),
  };
}
