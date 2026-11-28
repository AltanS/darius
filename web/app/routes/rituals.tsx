import { Link } from "react-router";

import type { Route } from "./+types/rituals";
import { ComingUp } from "../components/agenda.tsx";
import { BlockHead } from "../components/atoms/block-head.tsx";
import { Headline } from "../components/atoms/headline.tsx";
import { MoreLink } from "../components/atoms/more-link.tsx";
import { PageHead } from "../components/atoms/page-head.tsx";
import { PhoneMore } from "../components/pulse.tsx";
import { RunTable } from "../components/runs.tsx";
import { ProblemBlock } from "../components/section-attention.tsx";
import { buildAgenda } from "../lib/agenda.ts";
import { scopeOfRequest } from "../lib/scope.ts";
import { href } from "../lib/paths.ts";
import { lookVerb, problemTotal, ritualHeadParts, ritualProblems, withoutProblems } from "../lib/section-attention.ts";
import { statusOf } from "../lib/status.ts";
import { activity } from "../lib/view.ts";
import { RECENT } from "../lib/workspace.ts";

export { RouteError as ErrorBoundary } from "../components/route-error.tsx";

/** Recent runs a phone shows before its own button. */
const RECENT_PHONE = 3;

/** The Rituals section, for `/rituals` (all workspaces) and `/w/:ws/rituals`. */
export function loader({ context, request, params }: Route.LoaderArgs) {
  const status = statusOf(context);
  const { scope, projects } = scopeOfRequest(status, request, params.ws);
  const agenda = buildAgenda({ projects, today: status.today, only: "ritual" });
  const problems = ritualProblems(agenda);
  const runs = activity(projects, { withImported: false }).filter((run) => run.kind === "ritual");
  return {
    workspace: scope.workspace,
    // Late, waiting and failed rituals lead in their own block; the calm agenda keeps the rest (0.145.0).
    problems,
    agenda: withoutProblems(agenda, problems),
    showProject: agenda.showProject,
    active: agenda.groups.reduce((sum, group) => sum + group.rows.length, 0),
    dueToday: agenda.dueToday,
    recent: runs.slice(0, RECENT),
    recentTotal: runs.length,
  };
}

export const meta: Route.MetaFunction = ({ data }) => [{ title: data?.workspace === null || data === undefined ? "Rituals | darius" : `Rituals · ${data.workspace} | darius` }];

/** Rituals that need a look first, then by day, the late ones leading, then the recent runs and the way to all of them. */
export default function Rituals({ loaderData }: Route.ComponentProps): React.ReactNode {
  const { workspace, problems, agenda, showProject, active, dueToday, recent, recentTotal } = loaderData;
  const runsPath = href({ to: "section", ws: workspace, section: "runs" });
  const total = problemTotal(problems);
  return (
    <div className="proj">
      <PageHead
        title="Rituals"
        term="ritual"
        workspace={workspace}
        headline={
          <Headline
            parts={ritualHeadParts(problems, workspace)}
            verb={lookVerb(total)}
            calm={
              <>
                {total === 0 ? "Nothing needs a look. " : ""}
                <Link to={href({ to: "section", ws: workspace, section: "rituals", hash: "coming-up" })}>{`${String(active)} active ${active === 1 ? "ritual" : "rituals"}`}</Link>
                {dueToday === 0 ? "" : `, ${String(dueToday)} due today`}.
              </>
            }
          />
        }
        defs={["ritual"]}
      />
      <div className="proj-body">
        <div className="board">
          <div className="board-main">
            <ProblemBlock groups={problems} showProject={showProject} canCheck={false} checks={{}} />
            <ComingUp agenda={agenda} anchors={false} target="" empty={total === 0 ? "Nothing is scheduled." : "Nothing else is scheduled."} />
            <section id="recent" className="section">
              <BlockHead icon="run" label="Recent runs" count={recentTotal} order="newest first" />
              <div className="panel">
                <PhoneMore hidden={recent.length - RECENT_PHONE} noun="run">
                  <RunTable runs={recent} showProject={workspace === null} caption="Recent runs, newest first" empty="darius has not run anything here yet." phoneShown={RECENT_PHONE} />
                </PhoneMore>
                <MoreLink shown={recent.length} total={recentTotal} to={runsPath} noun="run" />
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
