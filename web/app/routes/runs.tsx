import { data, Link, redirect } from "react-router";

import type { Route } from "./+types/runs";
import { BlockHead } from "../components/atoms/block-head.tsx";
import { Headline } from "../components/atoms/headline.tsx";
import { MoreLink } from "../components/atoms/more-link.tsx";
import { PageHead } from "../components/atoms/page-head.tsx";
import { StateChip } from "../components/atoms/state-chip.tsx";
import { ChipRow, chipClass } from "../components/chip-row.tsx";
import { RunTable } from "../components/runs.tsx";
import { Section } from "../components/ui.tsx";
import { scopeProjects } from "../lib/home.ts";
import { href, RUN_ACKS, RUN_KINDS, RUN_STARTERS, runsFilterOf, runsQuery, type RunsFilter } from "../lib/paths.ts";
import type { HeadlinePart } from "../lib/headline.ts";
import { filterSentence, runCounts, runMatches, RUNS_CAP, type RunCounts } from "../lib/runs-filter.ts";
import type { StateKey } from "../lib/state-marks.ts";
import { STATE_WORDS } from "../lib/terms.ts";
import { readSettings } from "../lib/settings.ts";
import { statusOf } from "../lib/status.ts";
import { activity } from "../lib/view.ts";

export { RouteError as ErrorBoundary } from "../components/route-error.tsx";

const STATES = ["held", "running", "complete", "failed", "abandoned"] as const;

/** The state mark of each state chip, and its words when they are not the word of the mark (a held run "waits for your answer"; a mark of OK says "complete"). */
const STATE_CHIPS = {
  held: { state: "waits", label: STATE_WORDS.waits },
  running: { state: "running", label: undefined },
  complete: { state: "ok", label: "complete" },
  failed: { state: "failed", label: undefined },
  abandoned: { state: "quiet", label: "abandoned" },
} as const satisfies Record<(typeof STATES)[number], { state: StateKey; label: string | undefined }>;

/**
 * The Runs list, for `/runs` (all workspaces) and `/w/:ws/runs` (one). The old
 * `/runs?project=<ws>` redirects to the second; its other parameters stay.
 */
export function loader({ context, request, params: route }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const params = url.searchParams;
  const legacy = params.get("project") ?? "";
  if (route.ws === undefined && legacy !== "") {
    params.delete("project");
    throw redirect(href({ to: "section", ws: legacy, section: "runs", query: Object.fromEntries(params) }), 301);
  }
  const project = route.ws ?? "";
  const filter = runsFilterOf(params);
  const status = statusOf(context);
  if (project !== "" && !status.projects.some((candidate) => candidate.name === project)) throw data(`No workspace named ${project} on this machine.`, { status: 404 });
  // The self-test workspace stays out of the list of every project, as in all other lists, unless the settings show it (or the address names it).
  const { showSelftest } = readSettings(request.headers.get("cookie"));
  const projects = project === "" ? scopeProjects(status, { workspace: null, includeSelftest: showSelftest }) : status.projects;
  const scoped = activity(
    projects.filter((candidate) => project === "" || candidate.name === project),
    { withImported: filter.imported },
  );
  const matching = scoped.filter((run) => runMatches(run, filter));
  // The list shows the newest 50 and says "and n more"; `?all=1` is the link that shows them all.
  const all = params.get("all") === "1";
  return { runs: all ? matching : matching.slice(0, RUNS_CAP), total: matching.length, all, counts: runCounts(scoped), project, filter, projects: projects.map((candidate) => candidate.name) };
}

export const meta: Route.MetaFunction = ({ data: loaded }) => [{ title: loaded === undefined || loaded.project === "" ? "Runs | darius" : `Runs · ${loaded.project} | darius` }];

/** The address of the list for a workspace ("" for all) and a filter: the query holds only what narrows it. */
function runsHref(project: string, filter: RunsFilter, all = false): string {
  return href({ to: "section", ws: project === "" ? null : project, section: "runs", query: all ? { ...runsQuery(filter), all: "1" } : runsQuery(filter) });
}

/** The counted parts of the headline: problems first, each a link to the list of those runs. */
function headlineParts(counts: RunCounts, project: string, filter: RunsFilter): HeadlinePart[] {
  const to = (part: Partial<RunsFilter>) => ({ to: "section", ws: project === "" ? null : project, section: "runs", query: runsQuery({ ...filter, ...part }) }) as const;
  return [
    { count: counts.failed, term: "run", state: "failed", to: to({ state: "failed" }) },
    { count: counts.held, term: "run", state: counts.held === 1 ? "that waits for your answer" : "that wait for your answer", after: true, to: to({ state: "held" }) },
    { count: counts.asks, term: "run", state: "with an open question", after: true, to: to({ ack: "open" }) },
  ];
}

export default function Runs({ loaderData }: Route.ComponentProps): React.ReactNode {
  const { runs, total, all, counts, project, filter, projects } = loaderData;
  const change = (part: Partial<RunsFilter>): string => runsHref(project, { ...filter, ...part });
  return (
    <div>
      <PageHead
        title="Runs"
        term="run"
        workspace={project === "" ? null : project}
        headline={
          <>
            <Headline
              parts={headlineParts(counts, project, filter)}
              calm={counts.running === 0 ? undefined : <>{`${String(counts.running)} ${counts.running === 1 ? "run is" : "runs are"} running now.`}</>}
            />
            <p className="page-meta">
              <span>{filterSentence(filter, project)}</span>
            </p>
          </>
        }
        defs={["run"]}
      />
      <div className="board">
        <div className="board-main">
          <BlockHead icon="run" label="Runs" count={total} order="newest first" />
          <div className="panel">
            <RunTable runs={runs} showProject={project === ""} byDay caption={project === "" ? "Runs of every workspace, by day, newest first" : `Runs in ${project}, by day, newest first`} empty="No run matches this filter." />
            {all ? null : <MoreLink shown={runs.length} total={total} to={runsHref(project, filter, true)} noun="run" />}
          </div>
        </div>
        <aside className="board-rail rail-first rail-filter">
          <Section title="Filter">
            <nav aria-label="Filter" className="filters panel panel-pad">
              {project !== "" || projects.length < 2 ? null : (
                <ChipRow label="Workspace" current={project}>
                  <Link to={runsHref("", filter)} className={chipClass(project === "")} aria-current={project === "" ? "true" : undefined}>
                    all workspaces
                  </Link>
                  {projects.map((name) => (
                    <Link key={name} to={runsHref(name, filter)} className={chipClass(project === name)} aria-current={project === name ? "true" : undefined}>
                      {name}
                    </Link>
                  ))}
                </ChipRow>
              )}
              <ChipRow label="State" current={filter.state}>
                <Link to={change({ state: "" })} className={chipClass(filter.state === "")} aria-current={filter.state === "" ? "true" : undefined}>
                  any state
                </Link>
                {STATES.map((name) => (
                  <StateChip key={name} state={STATE_CHIPS[name].state} label={STATE_CHIPS[name].label} to={change({ state: name })} active={name === filter.state} />
                ))}
                <Link to={change({ imported: !filter.imported })} className={chipClass(filter.imported, true)} aria-current={filter.imported ? "true" : undefined}>
                  {filter.imported ? "with imported runs" : "show imported runs"}
                </Link>
              </ChipRow>
              <ChipRow label="Kind" current={filter.kind}>
                {(["", ...RUN_KINDS] as const).map((name) => (
                  <Link key={name} to={change({ kind: name })} className={chipClass(name === filter.kind)} aria-current={name === filter.kind ? "true" : undefined}>
                    {name === "" ? "any kind" : name}
                  </Link>
                ))}
              </ChipRow>
              <ChipRow label="Started by" current={filter.by}>
                {(["", ...RUN_STARTERS] as const).map((name) => (
                  <Link key={name} to={change({ by: name })} className={chipClass(name === filter.by)} aria-current={name === filter.by ? "true" : undefined}>
                    {name === "" ? "anyone" : name}
                  </Link>
                ))}
              </ChipRow>
              <ChipRow label="Your answer" current={filter.ack}>
                {(["", ...RUN_ACKS] as const).map((name) => (
                  <Link key={name} to={change({ ack: name })} className={chipClass(name === filter.ack)} aria-current={name === filter.ack ? "true" : undefined}>
                    {name === "" ? "any" : name}
                  </Link>
                ))}
              </ChipRow>
            </nav>
          </Section>
        </aside>
      </div>
    </div>
  );
}
