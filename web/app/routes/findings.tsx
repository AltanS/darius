import { Link, redirect } from "react-router";

import type { Route } from "./+types/findings";
import { BlockHead } from "../components/atoms/block-head.tsx";
import { EmptyState } from "../components/atoms/empty-state.tsx";
import { Headline } from "../components/atoms/headline.tsx";
import { MoreLink } from "../components/atoms/more-link.tsx";
import { PageHead } from "../components/atoms/page-head.tsx";
import { StateChip } from "../components/atoms/state-chip.tsx";
import { ChipRow, chipClass } from "../components/chip-row.tsx";
import { FindingList, FindingsNeedingYou } from "../components/findings.tsx";
import { Section } from "../components/ui.tsx";
import { emptyText, facetOptions, filterFindings, findingsHref, readQuery, viewCount, VIEWS, type FindingQuery } from "../lib/findings.ts";
import { scopeOfRequest } from "../lib/scope.ts";
import { ATTENTION_ANCHOR, LIST_CAP, readAll, withAll } from "../lib/section-attention.ts";
import { statusOf } from "../lib/status.ts";

export { RouteError as ErrorBoundary } from "../components/route-error.tsx";

/**
 * The Findings page, for `/findings` (all workspaces) and `/w/:ws/findings`
 * (one workspace). The filters are in the address: view, ritual and severity
 * (lib/findings.ts). The old `/findings?project=<ws>` redirects to the second.
 */
export async function loader({ context, request, params }: Route.LoaderArgs) {
  const status = statusOf(context);
  const { projects } = scopeOfRequest(status, request, params.ws);
  const searchParams = new URL(request.url).searchParams;
  const query = readQuery(searchParams);
  const all = readAll(searchParams);
  if (params.ws === undefined && query.project !== "") throw redirect(findingsHref(query.project, { ...query, project: "" }), 301);
  const names = new Set(projects.map((project) => project.name));
  const scope = params.ws ?? null;
  const rows = (await context.findings()).filter((row) => names.has(row.project));
  // The page is one workspace or all of them; its own `project` filter is moot.
  const effective: FindingQuery = { ...query, project: "" };
  const shown = filterFindings(rows, effective);
  const calm = shown.filter((row) => row.status !== "needs-you");
  return {
    scope,
    query: effective,
    needsYou: shown.filter((row) => row.status === "needs-you"),
    calm: all ? calm : calm.slice(0, LIST_CAP),
    calmTotal: calm.length,
    counts: VIEWS.map(({ view }) => viewCount(rows, effective, view)),
    projectOptions: scope === null ? facetOptions(rows, effective, "project") : [],
    ritualOptions: facetOptions(rows, effective, "ritual"),
    severityOptions: facetOptions(rows, effective, "severity"),
    many: new Set(rows.map((row) => row.project)).size > 1,
  };
}

export const meta: Route.MetaFunction = ({ data }) => [{ title: data?.scope === null || data === undefined ? "Findings | darius" : `Findings · ${data.scope} | darius` }];

export default function Findings({ loaderData }: Route.ComponentProps): React.ReactNode {
  const { scope, query, needsYou, calm, calmTotal, counts, projectOptions, ritualOptions, severityOptions, many } = loaderData;
  const to = (change: Partial<FindingQuery>): string => findingsHref(scope, { ...query, ...change });
  const showProject = scope === null && query.project === "" && many;
  const [needs = 0, open = 0, everything = 0] = counts;
  return (
    <div>
      <PageHead
        title="Findings"
        term="finding"
        workspace={scope}
        headline={
          <Headline
            parts={[{ count: needs, term: "finding", state: "to decide", after: true, to: { to: "section", ws: scope, section: "findings", hash: ATTENTION_ANCHOR } }]}
            total={needs}
            calm={
              <>
                {needs === 0 ? "No finding needs a decision. " : ""}
                <Link to={to({ view: "open" })}>{`${String(open)} open ${open === 1 ? "finding" : "findings"}`}</Link>, <Link to={to({ view: "all" })}>{`${String(everything)} in all`}</Link>.
              </>
            }
          />
        }
        defs={["finding"]}
      />
      <div className="board">
        <div className="board-main">
          {needsYou.length === 0 ? null : (
            <section id={ATTENTION_ANCHOR} className="section sec-needs">
              <BlockHead icon="finding" label="Findings that need you" count={needsYou.length} order="worst first" />
              <FindingsNeedingYou rows={needsYou} showProject={showProject} />
            </section>
          )}
          {calm.length === 0 ? null : (
            <section className="section">
              <BlockHead icon="finding" label={query.view === "all" ? "Other findings" : "Open findings"} count={calmTotal} order="worst first" />
              <div className="panel">
                <FindingList rows={calm} showProject={showProject} empty="" />
                <MoreLink shown={calm.length} total={calmTotal} to={withAll(to({}))} noun="finding" />
              </div>
            </section>
          )}
          {needsYou.length === 0 && calm.length === 0 ? <EmptyState noun="finding" text={emptyText(query)} /> : null}
        </div>
        <aside className="board-rail rail-first rail-filter">
          <Section title="Filter">
            <nav aria-label="Filter" className="filters panel panel-pad">
              <ChipRow label="View" current={query.view}>
                {VIEWS.map(({ view, label }, index) =>
                  view === "all" ? (
                    <Link key={view} to={to({ view })} className={chipClass(view === query.view)} aria-current={view === query.view ? "true" : undefined}>
                      {`${label} (${counts[index] ?? 0})`}
                    </Link>
                  ) : (
                    <StateChip key={view} state={view === "open" ? "open" : "attention"} to={to({ view })} active={view === query.view} label={`${label} (${counts[index] ?? 0})`} />
                  ),
                )}
              </ChipRow>
              {projectOptions.length < 2 ? null : (
                <ChipRow label="Workspace" current="">
                  <Link to={to({})} className={chipClass(true)} aria-current="true">
                    all workspaces
                  </Link>
                  {projectOptions.map((name) => (
                    <Link key={name} to={findingsHref(name, query)} className={chipClass(false)}>
                      {name}
                    </Link>
                  ))}
                </ChipRow>
              )}
              {ritualOptions.length < 2 && query.ritual === "" ? null : (
                <ChipRow label="Ritual" current={query.ritual}>
                  <Link to={to({ ritual: "" })} className={chipClass(query.ritual === "")} aria-current={query.ritual === "" ? "true" : undefined}>
                    any ritual
                  </Link>
                  {ritualOptions.map((name) => (
                    <Link key={name} to={to({ ritual: name })} className={chipClass(query.ritual === name)} aria-current={query.ritual === name ? "true" : undefined}>
                      {name}
                    </Link>
                  ))}
                </ChipRow>
              )}
              {severityOptions.length < 2 && query.severity === "" ? null : (
                <ChipRow label="Severity" current={query.severity}>
                  <Link to={to({ severity: "" })} className={chipClass(query.severity === "")} aria-current={query.severity === "" ? "true" : undefined}>
                    any severity
                  </Link>
                  {severityOptions.map((name) => (
                    <Link key={name} to={to({ severity: name })} className={chipClass(query.severity === name)} aria-current={query.severity === name ? "true" : undefined}>
                      {name}
                    </Link>
                  ))}
                </ChipRow>
              )}
            </nav>
          </Section>
        </aside>
      </div>
    </div>
  );
}
