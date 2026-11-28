/**
 * The Overview of all workspaces (0.145.0), for `/all`. The head is the
 * `PageHead` of every page: the title, one headline that counts what needs
 * you (the parts of the need-you count, problems first, each a link to the
 * Needs you block below, summing to the badges of Places), and the words the
 * page uses. A muted line under it holds the calm counts, the next item and
 * one link to Machines. Then Needs you as `Attention` cards, the workspaces
 * that need you (five at most), what runs now, and in the rail Done lately,
 * the health line and the way to every run.
 */

import { Link, useRouteLoaderData } from "react-router";

import type { loader as rootLoader } from "../root.tsx";
import { needVerb } from "../lib/fleet.ts";
import { needHeadline, type Home, type WorkspaceRow } from "../lib/home.ts";
import { href } from "../lib/paths.ts";
import { stateLine, stateSplit } from "../lib/machines.ts";
import type { TermKey } from "../lib/terms.ts";
import { BlockHead } from "./atoms/block-head.tsx";
import { Headline } from "./atoms/headline.tsx";
import { PageHead } from "./atoms/page-head.tsx";
import { CalmLine, DoneRows, NeedsYou, NowList, Pieces } from "./board.tsx";
import { WorkspaceList } from "./workspaces.tsx";

/** The one link to Machines: "3 machines: 2 online, 1 unreachable." Nothing when the store knows no machine. */
function MachinesLink(): React.ReactNode {
  const root = useRouteLoaderData<typeof rootLoader>("root");
  if (root === undefined || root.peers.length === 0) return null;
  return <Link to={href({ to: "host", page: "machines" })}>{stateLine(stateSplit(root.peers.map((peer) => peer.state)))}</Link>;
}

/** The words the page uses, defined under the headline: only the ones that show on it. */
function usedTerms(home: Home, workspaces: readonly WorkspaceRow[]): TermKey[] {
  const parts = new Set(home.needParts.map((part) => part.kind));
  const calm = new Set(home.calm.map((part) => part.key));
  const terms: TermKey[] = [];
  if (workspaces.some((row) => row.needs > 0)) terms.push("workspace");
  if (parts.has("vigil") || calm.has("vigils")) terms.push("vigil");
  if (parts.has("candle")) terms.push("candle");
  if (calm.has("findings")) terms.push("finding");
  return terms;
}

interface AllOverviewProps {
  home: Home;
  workspaces: readonly WorkspaceRow[];
  canWrite: boolean;
}

export function AllOverview({ home, workspaces, canWrite }: AllOverviewProps): React.ReactNode {
  const { needs, needParts, needTotal, calm, next, now, starting, doneLately, health } = home;
  return (
    <div className="proj ov">
      <PageHead
        title="Overview"
        icon="overview"
        workspace={null}
        headline={
          <>
            <Headline parts={needHeadline(needParts, null)} total={needTotal} verb={needVerb(needTotal)} calm={needTotal === 0 ? "Nothing needs you." : undefined} />
            <CalmLine parts={calm} next={next}>
              <MachinesLink />
            </CalmLine>
          </>
        }
        defs={usedTerms(home, workspaces)}
      />
      <div className="board board-home">
        <div className="board-main">
          {needs.length === 0 ? null : <NeedsYou cards={needs} canWrite={canWrite} />}
          <WorkspaceList rows={workspaces} />
          {now.length === 0 && starting.length === 0 ? null : (
            <section className="section sec-now" id="now">
              <BlockHead icon="run" label="Now" count={now.length + starting.length} />
              <NowList runs={now} starts={starting} />
            </section>
          )}
        </div>
        <aside className="board-rail">
          {doneLately.length === 0 ? null : (
            <section className="section sec-last" id="done">
              <BlockHead icon="activity" label="Done lately" count={doneLately.length} order="newest first" />
              <div className="panel">
                <DoneRows rows={doneLately} />
              </div>
              <p className="more-link">
                <Link to={href({ to: "section", ws: null, section: "activity" })}>All activity</Link>
              </p>
            </section>
          )}
          <p className="health sec-health">
            <Pieces pieces={health} />
          </p>
          <p className="more-link sec-runs">
            <Link to={href({ to: "section", ws: null, section: "runs" })}>All runs</Link>
          </p>
        </aside>
      </div>
    </div>
  );
}
