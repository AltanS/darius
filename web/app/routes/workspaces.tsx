/**
 * Workspaces (0.140.0 as Fleet, renamed in 0.141.0, reworked in 0.145.0):
 * how many workspaces, and how healthy. The head is the `PageHead` of every
 * page: one headline that counts the problems first, each count a link that
 * filters the list, and the words the page uses. Workspaces that need a look
 * (unreadable, failing, needs you) are `Attention` cards grouped by health,
 * each with why (the parts of its need-you count, which add up to its badge)
 * and the machines that run it. The calm ones (OK, quiet) are a muted table.
 * A page in no workspace. Read-only. `/fleet` and `/topology` redirect here.
 */

import { Link } from "react-router";

import type { FleetMirrorFailure, FleetWorkspace, FleetWorkspaces, WorkspaceHealth } from "../../../src/web/api.ts";
import type { Route } from "./+types/workspaces";
import { Attention, type AttentionRow } from "../components/atoms/attention.tsx";
import { BlockHead } from "../components/atoms/block-head.tsx";
import { CountStrip } from "../components/atoms/count-strip.tsx";
import { EmptyState } from "../components/atoms/empty-state.tsx";
import { EntityLink } from "../components/atoms/entity-link.tsx";
import { Headline } from "../components/atoms/headline.tsx";
import { PageHead } from "../components/atoms/page-head.tsx";
import { StateMark } from "../components/atoms/state-mark.tsx";
import { HealthWord } from "../components/fleet.tsx";
import { Cell, Count, ListRow, ListTable, NameCell, When } from "../components/list-table.tsx";
import { Parts } from "../components/sentence.tsx";
import { Section, Time } from "../components/ui.tsx";
import { healthFilterOf, headlineOf, healthWord, hostCount, runsOnOf, copiesMark } from "../lib/fleet.ts";
import type { HeadlinePart } from "../lib/headline.ts";
import { isSelftest, needCounts, type NeedPart } from "../lib/home.ts";
import { needItems, reasonParts } from "../lib/look.ts";
import { href } from "../lib/paths.ts";
import { peersOf } from "../lib/peers.ts";
import { readSettings } from "../lib/settings.ts";
import { healthState } from "../lib/state-marks.ts";
import { statusOf, workspacesOf } from "../lib/status.ts";
import { LABELS, type TermKey } from "../lib/terms.ts";

export { RouteError as ErrorBoundary } from "../components/route-error.tsx";

export async function loader({ context, request }: Route.LoaderArgs) {
  const fleet = workspacesOf(context);
  const peers = await peersOf(context);
  // All workspaces, as the settings show them: the self-test workspace only when the operator shows it.
  const showSelftest = readSettings(request.headers.get("cookie")).showSelftest;
  const workspaces = fleet.workspaces.filter((workspace) => showSelftest || !isSelftest(workspace.name));
  // What each workspace's need-you count is made of: the parts add up to its badge in Places.
  const needs = needCounts(statusOf(context), showSelftest).partsByProject;
  return { fleet: { ...fleet, workspaces }, hosts: hostCount(peers, fleet.hosts), filter: healthFilterOf(new URL(request.url).searchParams), needs };
}

export const meta: Route.MetaFunction = () => [{ title: "Workspaces | darius" }];

/** The address of the list filtered by a health: the counts of the headline are these links. */
function healthHref(health: WorkspaceHealth): string {
  return href({ to: "host", page: "workspaces", query: { health }, hash: "workspaces" });
}

/** The health states that need a look, worst first: each is one `Attention` card. */
const PROBLEMS = ["unreadable", "failing", "needs-you"] as const satisfies readonly WorkspaceHealth[];

function isProblem(health: WorkspaceHealth): boolean {
  return PROBLEMS.some((problem) => problem === health);
}

/** The state word of a problem count in the headline sentence: "2 failing workspaces", "1 workspace that needs you". */
function problemPart(health: (typeof PROBLEMS)[number], count: number): HeadlinePart {
  const to = { to: "host", page: "workspaces", query: { health }, hash: "workspaces" } as const;
  if (health === "needs-you") return { count, term: "workspace", state: count === 1 ? "that needs you" : "that need you", after: true, to };
  return { count, term: "workspace", state: health, to };
}

interface HeadProps {
  fleet: FleetWorkspaces;
  hosts: number;
}

/** The headline: the problems first, each count a link that filters the list, then the calm counts: "11 workspaces on 3 machines, 6 OK and 2 quiet." */
function WorkspacesHeadline({ fleet, hosts }: HeadProps): React.ReactNode {
  const line = headlineOf(fleet.workspaces, hosts);
  const counts = new Map(line.parts.map((part) => [part.health, part.count]));
  const parts = PROBLEMS.map((health) => problemPart(health, counts.get(health) ?? 0));
  const calm = [...(counts.has("ok") ? [{ health: "ok", text: `${String(counts.get("ok"))} OK` } as const] : []), ...(line.quiet === null ? [] : [{ health: "quiet", text: line.quiet.text } as const])];
  return (
    <Headline
      parts={parts}
      calm={
        <>
          {line.lead}
          {calm.length === 0 ? "" : ", "}
          {calm.map((part, index) => (
            <span key={part.health}>
              {index === 0 ? "" : " and "}
              <Link to={healthHref(part.health)}>{part.text}</Link>
            </span>
          ))}
          .
        </>
      }
    />
  );
}

/** The terms the page uses below its headline, defined once: only the ones that show. */
function usedTerms(workspaces: readonly FleetWorkspace[]): TermKey[] {
  const terms: TermKey[] = ["workspace", "machine"];
  if (workspaces.some((workspace) => runsOnOf(workspace).copies.length > 0)) terms.push("copy");
  terms.push("ritual", "vigil", "candle");
  return terms;
}

/** The machines that run a workspace as entity links, then "+2 copies" muted with their names in the title; "no machine" when none runs it. */
function RunsOn({ workspace }: { workspace: FleetWorkspace }): React.ReactNode {
  const { runs, copies } = runsOnOf(workspace);
  const mark = copiesMark(copies);
  return (
    <span className="fl-runs">
      {runs.length === 0 ? (
        <span className="text-muted">no machine</span>
      ) : (
        runs.map((host, index) => (
          <span key={host}>
            {index === 0 ? "" : ", "}
            <EntityLink kind="machine" name={host} to={href({ to: "machine", host })} className="lt-above" />
          </span>
        ))
      )}
      {mark === null ? null : (
        <span className="fl-copies" title={mark.title}>
          {` ${mark.text}`}
        </span>
      )}
    </span>
  );
}

/** Why a workspace is not fine: the parts of its need-you count (they add up to its badge), else its worst health reasons. */
function Why({ workspace, parts, linkClass }: { workspace: FleetWorkspace; parts: readonly NeedPart[]; linkClass: string }): React.ReactNode {
  const strip = needItems(parts, workspace.name);
  if (strip.length > 0) return <CountStrip items={strip} linkClass={linkClass} />;
  const reasons = reasonParts(workspace.reasons, workspace.name);
  return (
    <>
      <Parts parts={reasons.parts} linkClass={linkClass} />
      {reasons.more === 0 ? null : (
        <>
          {" and "}
          <Link to={href({ to: "overview", ws: workspace.name })} className={linkClass} title={workspace.reasons.join(", ")}>{`${String(reasons.more)} more`}</Link>
        </>
      )}
    </>
  );
}

function problemRow(workspace: FleetWorkspace, parts: readonly NeedPart[]): AttentionRow {
  return {
    id: `workspace-${workspace.name}`,
    subject: <EntityLink kind="workspace" name={workspace.name} to={href({ to: "overview", ws: workspace.name })} workspaceIcon={workspace.icon} className="att-above" />,
    children: (
      <>
        <Why workspace={workspace} parts={parts} linkClass="att-above" />
        {". Runs on "}
        <RunsOn workspace={workspace} />.
      </>
    ),
    action: { text: "Open workspace", to: href({ to: "overview", ws: workspace.name }) },
  };
}

/** The workspaces that need a look: one `Attention` card for each health, a row in it for each workspace. */
function NeedsALook({ workspaces, needs }: { workspaces: readonly FleetWorkspace[]; needs: Record<string, NeedPart[]> }): React.ReactNode {
  const problems = workspaces.filter((workspace) => isProblem(workspace.health));
  if (problems.length === 0) return null;
  return (
    <div className="nl-group" id="needs-a-look">
      <BlockHead icon="workspace" label={LABELS.needsLook} count={problems.length} order="worst first" />
      <ul className="nl-list">
        {PROBLEMS.flatMap((health) => {
          const rows = problems.filter((workspace) => workspace.health === health);
          return rows.length === 0 ? [] : [<Attention key={health} state={healthState(health)} lead={healthWord(health).label} rows={rows.map((workspace) => problemRow(workspace, needs[workspace.name] ?? []))} />];
        })}
      </ul>
    </div>
  );
}

/** A count that is zero is a dash; the alarm part of a count (late, flagged) is a state mark. */
function AlarmCount({ value, alarm, state, label }: { value: number; alarm: number; state: "late" | "flagged"; label: string }): React.ReactNode {
  return (
    <>
      <Count n={value} />
      {alarm === 0 ? null : <StateMark state={state} label={`${String(alarm)} ${label}`} tint="icon" className="fl-alarm" />}
    </>
  );
}

/** The workspaces that are fine (OK, quiet) as a muted table: the health word, the name, the machines, the counts, the last activity. */
function CalmTable({ workspaces }: { workspaces: readonly FleetWorkspace[] }): React.ReactNode {
  if (workspaces.length === 0) return null;
  return (
    <div className="nl-group">
      <BlockHead icon="workspace" label="Workspaces" count={workspaces.length} order="the ones that are fine" />
      <ListTable
        caption="Workspaces that are fine"
        className="lt-ws lt-capped"
        columns={[
          { label: LABELS.columnHealth, kind: "state" },
          { label: LABELS.columnWorkspace, kind: "name" },
          { label: "Runs on", kind: "text" },
          { label: LABELS.columnRituals, kind: "num" },
          { label: "Vigils", kind: "num" },
          { label: "Candles", kind: "num" },
          { label: LABELS.lastActivity, kind: "time" },
        ]}
      >
        <tbody>
          {workspaces.map((workspace) => (
            <ListRow key={workspace.name}>
              <Cell label={LABELS.columnHealth} kind="state">
                {workspace.health === "ok" ? <span className="lt-word-muted">{healthWord("ok").label}</span> : <HealthWord health={workspace.health} />}
              </Cell>
              <NameCell title={workspace.name} to={href({ to: "overview", ws: workspace.name })} entity="workspace" workspaceIcon={workspace.icon} />
              <Cell label="Runs on">
                <RunsOn workspace={workspace} />
              </Cell>
              <Cell label={LABELS.columnRituals} kind="num">
                <AlarmCount value={workspace.counts.djinns} alarm={workspace.counts.djinnsLate} state="late" label="late" />
              </Cell>
              <Cell label="Vigils" kind="num">
                <AlarmCount value={workspace.counts.vigilsOpen} alarm={workspace.counts.vigilsFlagged} state="flagged" label="flagged" />
              </Cell>
              <Cell label="Candles" kind="num">
                <Count n={workspace.counts.candlesLit} />
              </Cell>
              <Cell label={LABELS.lastActivity} kind="time">
                <When iso={workspace.lastActivity} />
              </Cell>
            </ListRow>
          ))}
        </tbody>
      </ListTable>
    </div>
  );
}

function MirrorFailures({ failures }: { failures: readonly FleetMirrorFailure[] }): React.ReactNode {
  return (
    <Section title="Not copied to this machine yet">
      <ul className="sy-list panel">
        {failures.map((failure) => (
          <li key={failure.project} className="sy-item">
            <p className="sy-item-head">
              <span className="sy-name">{failure.project}</span>
              <Time iso={failure.at} />
            </p>
            <p className="sy-meta ink-bad">{failure.error}</p>
          </li>
        ))}
      </ul>
      <p className="text-muted">The mirror tries each one again 24 hours after it failed.</p>
    </Section>
  );
}

export default function WorkspacesPage({ loaderData }: Route.ComponentProps): React.ReactNode {
  const { fleet, hosts, filter, needs } = loaderData;
  const shown = filter === null ? fleet.workspaces : fleet.workspaces.filter((workspace) => workspace.health === filter);
  return (
    <div className="stack">
      <PageHead title="Workspaces" term="workspace" headline={<WorkspacesHeadline fleet={fleet} hosts={hosts} />} defs={usedTerms(fleet.workspaces)} />
      <div id="workspaces" className="fl-list">
        {filter === null ? null : (
          <p className="fl-legend">
            <Link to={href({ to: "host", page: "workspaces", hash: "workspaces" })}>{`Only ${healthWord(filter).label}. Show all`}</Link>
          </p>
        )}
        {shown.length === 0 ? (
          <EmptyState noun="workspace" text={filter === null ? "No workspace is linked on this machine." : `No workspace is ${healthWord(filter).label.toLowerCase()}.`} command={filter === null ? "darius link" : undefined} action={filter === null ? undefined : { text: "Show all", to: href({ to: "host", page: "workspaces", hash: "workspaces" }) }} />
        ) : (
          <>
            <NeedsALook workspaces={shown} needs={needs} />
            <CalmTable workspaces={shown.filter((workspace) => !isProblem(workspace.health))} />
          </>
        )}
      </div>
      {fleet.mirrorFailures.length === 0 ? null : <MirrorFailures failures={fleet.mirrorFailures} />}
    </div>
  );
}
