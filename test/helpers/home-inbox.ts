/**
 * The Overview helpers of web/app/lib/home.ts, with the inbox taken from the status fixture (0.154.0).
 * The app reads the inbox from the server (`WebContext.inbox`); a test that has a `HostStatus` and no store
 * gets the items `inboxOfStatus` (web/server/status-inbox.ts) derives from it. The signatures are the ones
 * the tests had before 0.154.0, so a test reads as it did.
 */

import type { CandleRow, HostStatus } from "../../src/web/api.ts";
import { homeView as homeViewOf, workspaceRows as workspaceRowsOf, ALL_WORKSPACES, type HomeFeed, type HomeScope } from "../../web/app/lib/home.ts";
import { needCounts as needCountsOf, scopeInbox } from "../../web/app/lib/inbox.ts";
import { inboxOfStatus } from "../../web/server/status-inbox.ts";

type ReadRun = Parameters<typeof homeViewOf>[1];

const NO_FEED: HomeFeed = { activity: [], pending: [] };

export function homeView(status: HostStatus, readRun: ReadRun, scope: HomeScope = ALL_WORKSPACES, feed: HomeFeed = NO_FEED): ReturnType<typeof homeViewOf> {
  return homeViewOf(status, readRun, scope, { ...feed, inbox: feed.inbox ?? inboxOfStatus(status, feed.candles) });
}

export function workspaceRows(status: HostStatus, scope: HomeScope = ALL_WORKSPACES, candles: readonly CandleRow[] = []): ReturnType<typeof workspaceRowsOf> {
  return workspaceRowsOf(status, scopeInbox(inboxOfStatus(status, candles), scope), scope);
}

export function needCounts(status: HostStatus, includeSelftest = false): ReturnType<typeof needCountsOf> {
  return needCountsOf(inboxOfStatus(status), includeSelftest);
}
