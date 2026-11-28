/**
 * The Overview of one workspace (0.145.0), for `/w/:ws`. The head is the
 * `PageHead` of every page: the title, one headline that counts what needs a
 * look (the parts of the need-you count, problems first, each a link to the
 * block below, summing to the badge in Places), the calm counts and the next
 * item in a line under it, the facts of the workspace, and the words below.
 * Then Needs you as `Attention` cards, what runs now, the rituals darius
 * starts, the latest reports and the recent runs as tables with "and n more",
 * and in the rail Done lately, the health line and where the checkout is.
 */

import { Link } from "react-router";

import type { FleetWorkspace } from "../../../src/web/api.ts";
import { needVerb } from "../lib/fleet.ts";
import { needHeadline, type Home } from "../lib/home.ts";
import { href } from "../lib/paths.ts";
import { badgeMark } from "../lib/state-marks.ts";
import { TERMS, type TermKey } from "../lib/terms.ts";
import { useClock } from "../lib/clock.tsx";
import { railOf } from "../lib/state-words.ts";
import { ackText, decisionText, runState } from "../lib/view.ts";
import { type WorkspaceExtras } from "../lib/workspace.ts";
import { BlockHead } from "./atoms/block-head.tsx";
import { Headline } from "./atoms/headline.tsx";
import { MoreLink } from "./atoms/more-link.tsx";
import { PAGE_HEAD_ICON, PageHead } from "./atoms/page-head.tsx";
import { StateMark } from "./atoms/state-mark.tsx";
import { CalmLine, DoneRows, HealthLine, NeedsYou, NextInline, NowList } from "./board.tsx";
import { HealthWord, WorkspaceFacts, WorkspaceRituals } from "./fleet.tsx";
import { Icon } from "./icon.tsx";
import { Cell, Dash, ListRow, ListTable, NameCell, When } from "./list-table.tsx";
import { RunTable } from "./runs.tsx";
import { WorkspaceGlyph } from "./workspace-icon.tsx";
import { SectHead, Time } from "./ui.tsx";

/** Rows of a list on an overview before its "and n more" link. */
const OVERVIEW_ROWS = 5;

interface PathTextProps {
  path: string;
}

/** A path that may break after each slash, so a long checkout wraps at a folder. */
function PathText({ path }: PathTextProps): React.ReactNode {
  return path.split("/").map((part, index) => (
    <span key={`${index}`}>
      {index === 0 ? "" : "/"}
      <wbr />
      {part}
    </span>
  ));
}

interface WorkspaceMetaProps {
  extras: WorkspaceExtras;
}

/** The facts of a workspace, at the end of the rail: its limits, its last sync and where its checkout is. */
function WorkspaceMeta({ extras }: WorkspaceMetaProps): React.ReactNode {
  return (
    <section className="section sec-facts">
      <SectHead title="Workspace" />
      <div className="ws-meta">
        <p className="page-meta meta-dots">
          {extras.maxMode === null ? null : <span>at most {extras.maxMode} mode</span>}
          <span>
            synced <Time iso={extras.lastSync} />
          </span>
          {extras.checkout === null ? <span>not linked on this machine</span> : null}
        </p>
        {extras.checkout === null ? null : (
          <p className="ws-path">
            <code>
              <PathText path={extras.checkout} />
            </code>
          </p>
        )}
      </div>
    </section>
  );
}

interface ReportsProps {
  extras: WorkspaceExtras;
}

/** The newest start of a ritual's last run, for the order of the table: newest first, a ritual with no run last. */
function lastStart(djinn: WorkspaceExtras["djinns"][number]): string {
  return djinn.last === null ? "" : djinn.last.startedAt;
}

/** The latest report of each ritual darius starts here: Ritual, State, When, newest first, five rows and "and n more". A completed run is muted; the row opens the run with the report. */
function LatestReports({ extras }: ReportsProps): React.ReactNode {
  const clock = useClock();
  const { djinns } = extras;
  if (djinns.length === 0 && extras.hasUnattendedWithoutDjinn) return null;
  const sorted = djinns.toSorted((left, right) => lastStart(right).localeCompare(lastStart(left)));
  const shown = sorted.slice(0, OVERVIEW_ROWS);
  return (
    <section id="reports" className="section sec-reports">
      <BlockHead icon="finding" label="Latest reports" count={djinns.length} order="newest first" />
      {djinns.length === 0 ? (
        <p className="panel-empty">darius runs no ritual of this workspace yet.</p>
      ) : (
        <div className="panel">
          <ListTable
            caption="Latest reports, newest first"
            className="lt-reports lt-capped"
            columns={[
              { label: "Ritual", kind: "name" },
              { label: "State", kind: "state" },
              { label: "When", kind: "time" },
            ]}
          >
            <tbody>
              {shown.map(({ ritual, last }) => {
                const badge = last === null ? null : runState(last, [last]);
                const mark = badge === null ? null : badgeMark(badge);
                const seen = last?.acknowledged ?? null;
                // Who saw a failure or answered a question: one muted line under the name.
                const seenLine = last === null || seen === null ? undefined : (last.result?.questions ?? 0) > 0 ? decisionText(seen, clock) : ackText(seen, clock);
                return (
                  <ListRow key={ritual.slug} rail={railOf(badge)}>
                    <NameCell title={ritual.title} to={last === null ? href({ to: "ritual", ws: extras.name, slug: ritual.slug }) : href({ to: "run", ws: extras.name, run: last.run })} entity="ritual" wrap sub={seenLine} />
                    <Cell label="State" kind="state">
                      {mark === null ? <Dash title="no run yet" /> : mark.state === "ok" ? <span className="lt-word-muted">{mark.label.toLowerCase()}</span> : <StateMark {...mark} className="lt-word" />}
                    </Cell>
                    <Cell label="When" kind="time">
                      <When iso={last === null ? null : last.startedAt} />
                    </Cell>
                  </ListRow>
                );
              })}
            </tbody>
          </ListTable>
          <MoreLink shown={shown.length} total={djinns.length} to={href({ to: "section", ws: extras.name, section: "rituals" })} noun="ritual" />
        </div>
      )}
    </section>
  );
}

interface RecentProps {
  extras: WorkspaceExtras;
  /** How many runs the workspace has: the list shows the newest few. */
  runTotal: number;
}

/** The recent runs of the workspace, newest first, five rows and "and n more" to the Runs page. */
function RecentRuns({ extras, runTotal }: RecentProps): React.ReactNode {
  const shown = extras.recent.slice(0, OVERVIEW_ROWS);
  return (
    <section id="recent" className="section sec-recent">
      <BlockHead icon="run" label="Recent runs" count={runTotal} order="newest first" />
      <div className="panel">
        <RunTable runs={shown} showProject={false} caption="Recent runs, newest first" empty="darius has not run anything here yet." />
        <MoreLink shown={shown.length} total={runTotal} to={href({ to: "section", ws: extras.name, section: "runs" })} noun="run" />
      </div>
    </section>
  );
}

/** The words the page uses, defined under the headline: only the ones that show below it. */
function usedTerms(home: Home, fleet: FleetWorkspace): TermKey[] {
  const parts = new Set(home.needParts.map((part) => part.kind));
  const calm = new Set(home.calm.map((part) => part.key));
  const terms: TermKey[] = [];
  if (fleet.djinns.length > 0) terms.push("ritual");
  if (parts.has("vigil") || calm.has("vigils")) terms.push("vigil");
  if (parts.has("candle")) terms.push("candle");
  if (calm.has("findings")) terms.push("finding");
  return terms;
}

interface WorkspaceOverviewProps {
  home: Home;
  extras: WorkspaceExtras;
  fleet: FleetWorkspace;
  self: string;
  canWrite: boolean;
  runTotal: number;
}

export function WorkspaceOverview({ home, extras, fleet, self, canWrite, runTotal }: WorkspaceOverviewProps): React.ReactNode {
  const ws = fleet.name;
  const { needs, needParts, needTotal, calm, next, now, starting, doneLately, health } = home;
  const parts = needHeadline(needParts, ws);
  const calmEnd = needTotal === 0 || next !== null ? (
    <>
      {needTotal === 0 ? "Nothing needs you. " : ""}
      {next === null ? null : <NextInline next={next} />}
    </>
  ) : undefined;
  return (
    <div className="proj ov">
      <PageHead
        title={ws}
        term="workspace"
        icon={<WorkspaceGlyph icon={fleet.icon} className="ws-page-icon" fallback={<Icon name={TERMS.workspace.icon} size={PAGE_HEAD_ICON} />} />}
        after={<HealthWord health={fleet.health} />}
        headline={
          <>
            <Headline parts={parts} total={needTotal} verb={needVerb(needTotal)} calm={calmEnd} />
            <CalmLine parts={calm} />
            <WorkspaceFacts workspace={fleet} self={self} />
          </>
        }
        defs={usedTerms(home, fleet)}
      />
      <div className="board board-home">
        <div className="board-main">
          {needs.length === 0 ? null : <NeedsYou cards={needs} canWrite={canWrite} workspace={ws} />}
          {now.length === 0 && starting.length === 0 ? null : (
            <section className="section sec-now" id="now">
              <BlockHead icon="run" label="Now" count={now.length + starting.length} />
              <NowList runs={now} starts={starting} />
            </section>
          )}
          {fleet.djinns.length === 0 ? null : (
            <section id="djinns" className="section sec-rituals">
              <BlockHead icon="ritual" label="Rituals darius starts" count={fleet.djinns.length} />
              <div className="panel">
                <WorkspaceRituals workspace={fleet} self={self} />
              </div>
            </section>
          )}
          <LatestReports extras={extras} />
          <RecentRuns extras={extras} runTotal={runTotal} />
        </div>
        <aside className="board-rail">
          {doneLately.length === 0 ? null : (
            <section className="section sec-last" id="done">
              <BlockHead icon="activity" label="Done lately" count={doneLately.length} order="newest first" />
              <div className="panel">
                <DoneRows rows={doneLately} />
              </div>
              <p className="more-link">
                <Link to={href({ to: "section", ws, section: "activity" })}>All activity</Link>
              </p>
            </section>
          )}
          <p className="health sec-health">
            <HealthLine pieces={health} />
          </p>
          <WorkspaceMeta extras={extras} />
        </aside>
      </div>
    </div>
  );
}
