/**
 * The Workspaces block of the all-workspaces Overview (0.145.0): only the
 * workspaces that need you, as a table, the worst first: the workspace, why
 * (the parts of its need-you count, which add up to its badge in Places) and
 * what comes next. It shows at most five and ends with "and n more
 * workspaces", a link to the Workspaces page, which lists every one with its
 * health. Nothing in it is colour alone: the state is a mark with a shape.
 */

import { Link } from "react-router";

import type { WorkspaceRow } from "../lib/home.ts";
import { needItems } from "../lib/look.ts";
import { href } from "../lib/paths.ts";
import { termCount } from "../lib/terms.ts";
import { BlockHead } from "./atoms/block-head.tsx";
import { CountStrip } from "./atoms/count-strip.tsx";
import { MoreLink } from "./atoms/more-link.tsx";
import { Cell, Dash, ListRow, ListTable, NameCell } from "./list-table.tsx";

/** Rows of the block on an overview before its "and n more" link. */
const OVERVIEW_ROWS = 5;

const WORKSPACES_PAGE = href({ to: "host", page: "workspaces" });

interface WorkspaceListProps {
  rows: readonly WorkspaceRow[];
}

/** What a row says in its Why cell: the parts of its need-you count, which add up to its badge; a workspace darius cannot read is one part, "1 unreadable store". */
function Why({ row }: { row: WorkspaceRow }): React.ReactNode {
  return <CountStrip items={needItems(row.needParts, row.name)} total={row.needs} linkClass="lt-above lt-why-link" />;
}

/** The Workspaces block; with no workspace it says how to link one; with none that needs you it is one link to the page. */
export function WorkspaceList({ rows }: WorkspaceListProps): React.ReactNode {
  if (rows.length === 0) {
    return (
      <section id="workspaces" className="section sec-workspaces">
        <BlockHead icon="workspace" label="Workspaces" count={0} />
        <p className="panel-empty">
          No workspace is linked on this machine. Run <code>darius link</code> in a checkout.
        </p>
      </section>
    );
  }
  const needing = rows.filter((row) => row.needs > 0);
  if (needing.length === 0) {
    return (
      <section id="workspaces" className="section sec-workspaces">
        <p className="more-link">
          <Link to={WORKSPACES_PAGE}>{`All ${termCount("workspace", rows.length)}, none needs you`}</Link>
        </p>
      </section>
    );
  }
  const shown = needing.slice(0, OVERVIEW_ROWS);
  return (
    <section id="workspaces" className="section sec-workspaces">
      <BlockHead icon="workspace" label="Workspaces that need you" count={needing.length} order="most first" />
      <div className="panel">
        <ListTable
          caption="Workspaces that need you, most first"
          className="lt-ws lt-capped"
          columns={[
            { label: "Workspace", kind: "name" },
            { label: "Why", kind: "text" },
            { label: "Next", kind: "time" },
          ]}
        >
          <tbody>
            {shown.map((row) => (
              <ListRow key={row.name}>
                <NameCell title={row.name} to={row.href} entity="workspace" workspaceIcon={row.icon} />
                <Cell label="Why" wrap>
                  <Why row={row} />
                </Cell>
                <Cell label="Next" kind="time">
                  {row.next === null ? <Dash title="nothing dated" /> : <span className="lt-muted">{`${row.next.title}, ${row.next.when}`}</span>}
                </Cell>
              </ListRow>
            ))}
          </tbody>
        </ListTable>
        <MoreLink shown={shown.length} total={rows.length} to={WORKSPACES_PAGE} noun="workspace" />
      </div>
    </section>
  );
}
