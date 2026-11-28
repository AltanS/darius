import { Link } from "react-router";

import type { Route } from "./+types/vigils";
import { ComingUp, Waiting } from "../components/agenda.tsx";
import { Headline } from "../components/atoms/headline.tsx";
import { MoreLink } from "../components/atoms/more-link.tsx";
import { PageHead } from "../components/atoms/page-head.tsx";
import { Row, RowList } from "../components/row.tsx";
import { ProblemBlock } from "../components/section-attention.tsx";
import { Fold } from "../components/ui.tsx";
import { buildAgenda } from "../lib/agenda.ts";
import { rowState } from "../lib/agenda-state.ts";
import { checkKey } from "../lib/check-poll.ts";
import { href, vigilAnchor } from "../lib/paths.ts";
import { scopeOfRequest } from "../lib/scope.ts";
import { lookVerb, problemTotal, vigilHeadParts, vigilProblems, withoutProblems } from "../lib/section-attention.ts";
import { vigilWord } from "../lib/state-words.ts";
import { statusOf } from "../lib/status.ts";
import { useHashTarget } from "../lib/target.ts";
import { closedVigils } from "../lib/workspace.ts";

export { RouteError as ErrorBoundary } from "../components/route-error.tsx";

/** Rows of Waiting on an event before its fold. */
const WAITING_SHOWN = 3;

/** Closed vigils shown in their fold; a long-running workspace has dozens. The rest are one link away (`?closed=all`). */
const CLOSED_SHOWN = 50;

/** The Vigils section, for `/vigils` (all workspaces) and `/w/:ws/vigils`. */
export function loader({ context, request, params }: Route.LoaderArgs) {
  const status = statusOf(context);
  const { scope, projects } = scopeOfRequest(status, request, params.ws);
  const closed = closedVigils(projects);
  const showAllClosed = new URL(request.url).searchParams.get("closed") === "all";
  const agenda = buildAgenda({ projects, today: status.today, offset: status.utcOffset, only: "vigil" });
  // Flagged and late vigils lead in their own block; the calm agenda keeps the rest (0.145.0).
  const problems = vigilProblems(agenda);
  return {
    workspace: scope.workspace,
    problems,
    agenda: withoutProblems(agenda, problems),
    open: agenda.armed,
    showAllClosed,
    closed: showAllClosed ? closed : closed.slice(0, CLOSED_SHOWN),
    closedCount: closed.length,
    showProject: projects.length > 1,
    canWrite: context.canWrite,
    // The checks that run now (0.95.0), by `project/slug`: their rows say "Checking" and the button follows them.
    checks: Object.fromEntries(context.pending(scope.workspace).toReversed().flatMap((start) => (start.kind === "vigil-check" && start.state === "starting" && start.vigil !== undefined ? [[checkKey(start.project, start.vigil), start] as const] : []))),
  };
}

export const meta: Route.MetaFunction = ({ data }) => [{ title: data?.workspace === null || data === undefined ? "Vigils | darius" : `Vigils · ${data.workspace} | darius` }];

/** Flagged and late vigils first, then the dated ones by day, the ones that wait for an event, and the closed ones in a fold. */
export default function Vigils({ loaderData }: Route.ComponentProps): React.ReactNode {
  const { workspace, problems, agenda, open, showAllClosed, closed, closedCount, showProject, canWrite, checks } = loaderData;
  const target = useHashTarget();
  const closedTarget = showAllClosed || closed.some(({ vigil }) => vigilAnchor(vigil.slug) === target);
  const total = problemTotal(problems);
  const here = (hash: string): string => href({ to: "section", ws: workspace, section: "vigils", hash });
  return (
    <div className="proj">
      <PageHead
        title="Vigils"
        term="vigil"
        workspace={workspace}
        headline={
          <Headline
            parts={vigilHeadParts(problems, workspace)}
            verb={lookVerb(total)}
            calm={
              <>
                {total === 0 ? "Nothing needs a look. " : ""}
                <Link to={here("coming-up")}>{`${String(open)} open ${open === 1 ? "vigil" : "vigils"}`}</Link>
                {closedCount === 0 ? null : (
                  <>
                    , <Link to={here("closed")}>{`${String(closedCount)} closed`}</Link>
                  </>
                )}
                .
              </>
            }
          />
        }
        defs={["vigil"]}
      />
      <div className="proj-body">
        <div className="board">
          <div className="board-main">
            <ProblemBlock groups={problems} showProject={showProject} canCheck={canWrite} checks={checks} />
            <ComingUp agenda={agenda} anchors target={target} canCheck={canWrite} checks={checks} empty={total === 0 ? "Nothing is scheduled." : "Nothing else is scheduled."} />
          </div>
          <aside className="board-rail">
            <Waiting rows={agenda.waiting} shown={WAITING_SHOWN} showProject={showProject} anchors target={target} canCheck={canWrite} checks={checks} />
            {closed.length === 0 ? null : (
              <div id="closed" className="folds proj-closed">
                <Fold open={closedTarget} summary={`Closed vigils (${closedCount})`}>
                  <RowList bare>
                    {closed.map(({ project, vigil }) => {
                      const id = vigilAnchor(vigil.slug);
                      const word = vigilWord(vigil);
                      const closedMark = word === null ? null : rowState(word);
                      return <Row key={`${project}/${vigil.slug}`} id={id} kind="vigil" href={href({ to: "vigil", ws: project, slug: vigil.slug })} title={vigil.title} state={closedMark?.state ?? null} stateLabel={closedMark?.label} meta={[showProject ? project : null, vigil.lastOutcome === null ? null : `last check ${vigil.lastOutcome}`].filter((part) => part !== null)} className={`target-row${target === id ? " is-target" : ""}`} />;
                    })}
                  </RowList>
                  <MoreLink shown={closed.length} total={closedCount} to={href({ to: "section", ws: workspace, section: "vigils", query: { closed: "all" }, hash: "closed" })} noun="vigil" />
                </Fold>
              </div>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}
