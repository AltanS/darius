import type { Route } from "./+types/overview";
import { AllOverview } from "../components/all-overview.tsx";
import { WorkspaceOverview } from "../components/workspace-overview.tsx";
import { useFollowStarts, startIdOf } from "../lib/follow-starts.ts";
import { homeView, workspaceRows } from "../lib/home.ts";
import { scopeOfRequest } from "../lib/scope.ts";
import { statusOf, workspacesOf } from "../lib/status.ts";
import { activity } from "../lib/view.ts";
import { workspaceExtras } from "../lib/workspace.ts";

export { RouteError as ErrorBoundary } from "../components/route-error.tsx";

const DAY = 24 * 3_600_000;

/**
 * One loader for two addresses: `/all` (all workspaces) and `/w/:ws` (one
 * workspace). `/` redirects to one of them (routes/index.tsx).
 */
export async function loader({ context, request, params }: Route.LoaderArgs) {
  const status = statusOf(context);
  const { scope, projects } = scopeOfRequest(status, request, params.ws);
  const read = (project: string, run: string) => context.run(project, run);
  const only = scope.workspace === null ? undefined : projects[0];
  // The ledger events and the starts of the last day: they are the receipts of Done lately.
  const since = new Date(Date.parse(status.generatedAt) - DAY).toISOString();
  // The lit candles are cards in Needs you (0.112.0). The status holds their count, so a scope with none reads no ledger for them.
  const hasLitCandles = projects.some((project) => project.candles.lit > 0);
  const candles = hasLitCandles ? await context.candles() : [];
  const feed = { activity: context.activity(scope.workspace, { since }), pending: context.pending(scope.workspace), canWrite: context.canWrite, candles };
  return {
    workspace: scope.workspace,
    home: homeView(status, read, scope, feed),
    workspaces: scope.workspace === null ? workspaceRows(status, scope) : null,
    extras: only === undefined ? null : workspaceExtras(only, read),
    // How many runs the workspace has: its Overview shows the newest few and says "and n more".
    runTotal: only === undefined ? 0 : activity([only], { withImported: false }).length,
    // The workspace head (0.140.0, 0.141.0): the name, its health, the status sentence, the counts and the djinns.
    fleet: only === undefined ? null : (workspacesOf(context).workspaces.find((one) => one.name === only.name) ?? null),
    self: status.host,
    canWrite: context.canWrite,
  };
}

export const meta: Route.MetaFunction = ({ data }) => [{ title: data?.workspace === null || data === undefined ? "Overview | darius" : `Overview · ${data.workspace} | darius` }];

/**
 * The Overview of a scope. `/w/:ws` is one workspace and has its own page
 * (components/workspace-overview.tsx); `/all` is every workspace
 * (components/all-overview.tsx). The loader reads both the same way, and one
 * light poll follows every start that waits, in Now or in a flagged card.
 */
export default function Overview({ loaderData }: Route.ComponentProps): React.ReactNode {
  const { home, extras, workspaces, canWrite, fleet, self, runTotal } = loaderData;
  const { starting, needs } = home;
  // Every start that waits, in Now or in a flagged card: one light poll for all (`follow-starts.ts`). A card's own button follows its check too, and the ids are shared.
  useFollowStarts([...starting.map((start) => startIdOf(start.id)), ...needs.flatMap((card) => (card.check?.pending?.state === "starting" ? [card.check.pending.id] : []))]);
  // One workspace (`/w/:ws`) has its own page: components/workspace-overview.tsx.
  if (fleet !== null && extras !== null) return <WorkspaceOverview home={home} extras={extras} fleet={fleet} self={self} canWrite={canWrite} runTotal={runTotal} />;
  return <AllOverview home={home} workspaces={workspaces ?? []} canWrite={canWrite} />;
}
