import { data, Link } from "react-router";

import type { Route } from "./+types/milestones";
import { EmptyState } from "../components/atoms/empty-state.tsx";
import { Headline } from "../components/atoms/headline.tsx";
import { PageHead } from "../components/atoms/page-head.tsx";
import { Workspace } from "../components/milestones.tsx";
import { isSelftest } from "../lib/home.ts";
import { hasMilestones, workspaceMilestones, type GroupKey, type WorkspaceMilestones } from "../lib/milestones.ts";
import { href } from "../lib/paths.ts";
import { readSettings } from "../lib/settings.ts";
import { statusOf } from "../lib/status.ts";

export { RouteError as ErrorBoundary } from "../components/route-error.tsx";

/**
 * Serves `/w/:ws/milestones` (one workspace) and `/milestones` (all of them,
 * grouped by workspace). The loader hands over only the milestones of the
 * scope, not the status. The all-workspaces page leaves out a workspace with
 * nothing to show, and the self-test workspace unless the settings ask for it.
 */
export function loader({ context, params, request }: Route.LoaderArgs) {
  const status = statusOf(context);
  const wanted = params.ws;
  if (wanted !== undefined) {
    const project = status.projects.find((candidate) => candidate.name === wanted);
    if (project === undefined) throw data(`No workspace named ${wanted} on this machine.`, { status: 404 });
    return { scope: wanted, workspaces: [workspaceMilestones(project, status.today)] };
  }
  const { showSelftest } = readSettings(request.headers.get("cookie"));
  const workspaces = status.projects
    .filter((project) => showSelftest || !isSelftest(project.name))
    .map((project) => workspaceMilestones(project, status.today))
    .filter((workspace) => hasMilestones(workspace) || workspace.error !== null);
  return { scope: null, workspaces };
}

export const meta: Route.MetaFunction = ({ data: loaded }) => [{ title: `Milestones${loaded === undefined || loaded.scope === null ? "" : ` · ${loaded.scope}`} | darius` }];

/** How many milestones each group holds, over all the workspaces of the page. */
function groupCounts(workspaces: readonly WorkspaceMilestones[]) {
  const counts = { progress: 0, notstarted: 0, complete: 0, closed: 0 } satisfies Record<GroupKey, number>;
  for (const workspace of workspaces) for (const group of workspace.groups) counts[group.key] += group.rows.length;
  return counts;
}

/** The open milestones whose target date has passed. */
function pastTargets(workspaces: readonly WorkspaceMilestones[]): number {
  return workspaces.flatMap((workspace) => workspace.groups.flatMap((group) => group.rows)).filter((row) => row.target?.past === true).length;
}

const GROUP_WORDS: ReadonlyArray<{ key: GroupKey; text: string }> = [
  { key: "progress", text: "in progress" },
  { key: "notstarted", text: "not started" },
  { key: "complete", text: "complete" },
  { key: "closed", text: "closed" },
];

/** Read-only: the legacy tracker's milestones, one row each, opening in place to their specs. */
export default function Milestones({ loaderData }: Route.ComponentProps): React.ReactNode {
  const { scope, workspaces } = loaderData;
  const counts = groupCounts(workspaces);
  const past = pastTargets(workspaces);
  const unreadable = workspaces.filter((workspace) => workspace.error !== null).length;
  const here = (hash: string): string => href({ to: "section", ws: scope, section: "milestones", hash });
  const calm = GROUP_WORDS.filter((group) => counts[group.key] > 0);
  return (
    <div className="ms-page">
      <PageHead
        title="Milestones"
        term="milestone"
        workspace={scope}
        headline={
          <>
            <Headline
              parts={[
                { count: past, term: "milestone", state: "past target", after: true, to: { to: "section", ws: scope, section: "milestones", hash: "ms-group-progress" } },
                { count: unreadable, term: "workspace", state: "unreadable", to: { to: "section", ws: scope, section: "milestones" } },
              ]}
              calm={
                <>
                  {past + unreadable === 0 ? "No milestone is past its target. " : ""}
                  {calm.map((group, index) => (
                    <span key={group.key}>
                      {index === 0 ? "" : ", "}
                      <Link to={here(`ms-group-${group.key}`)}>{`${String(counts[group.key])} ${group.text}`}</Link>
                    </span>
                  ))}
                  {calm.length === 0 ? null : "."}
                </>
              }
            />
            <p className="page-meta">Plans from the project tracker. You cannot edit them here.</p>
          </>
        }
        defs={["milestone", "spec"]}
      />
      {workspaces.length === 0 ? <EmptyState noun="milestone" text="No milestones in any workspace." /> : workspaces.map((workspace) => <Workspace key={workspace.name} workspace={workspace} named={scope === null} />)}
    </div>
  );
}
