/**
 * The list table (0.142.0): one row grammar for the lists of the machine
 * pages, the Runs page and the "Recent runs" lists. A real table with
 * header cells, so the columns line up down the whole list. The name cell
 * holds the row's link, stretched over the whole row; other links in a row
 * sit above it. On a phone each row stacks into two lines: the state and the
 * name, then the other cells as small labelled values.
 *
 *     State      Name (muted phrase)               Where     When       extras
 *     (clock) late   (ritual) Nightly report  demo-shop   -   2 h ago
 */

import { Link } from "react-router";

import type { WorkspaceIcon } from "../../../src/web/api.ts";
import { useClock } from "../lib/clock.tsx";
import { fullMoment } from "../lib/lists.ts";
import { badgeMark, type StateKey } from "../lib/state-marks.ts";
import type { Rail } from "../lib/state-words.ts";
import type { Badge } from "../lib/tone.ts";
import { EntityLink, type EntityKind } from "./atoms/entity-link.tsx";
import { RelTime } from "./atoms/rel-time.tsx";
import { StateMark } from "./atoms/state-mark.tsx";

/** A column of a list table: its header word and the kind of cell under it. */
export interface Column {
  label: string;
  /** `state` and `name` lead a row on a phone; `num` and `took` align right. */
  kind: "state" | "name" | "text" | "num" | "time" | "extra";
}

interface ListTableProps {
  /** What the table lists, for a screen reader: "Workspaces it runs". */
  caption: string;
  columns: readonly Column[];
  children: React.ReactNode;
  className?: string;
}

/** A table of rows that share their columns. Put `ListRow`s in it, or `tbody`s of them. */
export function ListTable({ caption, columns, children, className }: ListTableProps): React.ReactNode {
  return (
    <table className={`lt${className === undefined ? "" : ` ${className}`}`}>
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr>
          {columns.map((column) => (
            <th key={column.label} scope="col" className={`lt-h lt-${column.kind}`}>
              {column.label}
            </th>
          ))}
        </tr>
      </thead>
      {children}
    </table>
  );
}

interface ListRowProps {
  children: React.ReactNode;
  /** A state that needs attention draws a square rail at the left edge. */
  rail?: Rail | null;
  className?: string;
}

/** One row. Its name cell holds the link that covers the row. */
export function ListRow({ children, rail = null, className }: ListRowProps): React.ReactNode {
  const classes = ["lt-row", rail === null ? "" : `lt-rail tone-${rail}`, className ?? ""].filter((part) => part !== "");
  return <tr className={classes.join(" ")}>{children}</tr>;
}

interface StateCellProps {
  state: Badge;
  /** The state's own mark, when the page knows it: a workspace health, a machine state. Else the mark of the badge's tone. */
  mark?: StateKey;
}

/** The state: the icon of its mark and one word, in its tone. A fixed width, so the names start at one x. */
export function StateCell({ state, mark }: StateCellProps): React.ReactNode {
  const own = badgeMark(state);
  return (
    <td className="lt-c lt-state">
      <StateMark state={mark ?? own.state} label={own.label} tone={own.tone} className="lt-word" />
    </td>
  );
}

interface NameCellProps {
  /** The title, one line; it ends in an ellipsis when too long, with the full title on hover. */
  title: string;
  /** Where the row goes; without it the title is plain text. */
  to?: string;
  /** What the name is: the title then carries the icon of its noun, as an entity link (a ritual, a workspace). */
  entity?: EntityKind;
  /** The icon of the workspace, when the entity is a workspace that has one. */
  workspaceIcon?: WorkspaceIcon | null;
  /** At most one muted phrase: beside the title, or under it with `below`. */
  phrase?: React.ReactNode;
  below?: boolean;
  /** Small muted marks after the title: "manual", "pinned". They keep their width; the title is cut first. */
  marks?: React.ReactNode;
  /** A second muted line under the title, in the same cell: a mark too long to sit beside it. */
  sub?: React.ReactNode;
  /** The title wraps to more lines instead of ending in an ellipsis (0.143.0). */
  wrap?: boolean;
}

/** The name: the title as the row's link, and at most one muted phrase. */
export function NameCell({ title, to, entity, workspaceIcon, phrase, below = false, marks, sub, wrap = false }: NameCellProps): React.ReactNode {
  const className = to === undefined ? "lt-title" : "lt-title lt-link";
  const plain = to === undefined ? <span className={className} title={title}>{title}</span> : (
    <Link to={to} className={className} title={title}>
      {title}
    </Link>
  );
  return (
    <td className={`lt-c lt-name${below ? " lt-below" : ""}${wrap ? " lt-wrap" : ""}`}>
      <div className="lt-namebox">
        {entity === undefined ? plain : <EntityLink kind={entity} name={title} to={to} workspaceIcon={workspaceIcon} className={className} title={title} bare />}
        {marks === undefined || marks === null ? null : <span className="lt-marks">{marks}</span>}
        {phrase === undefined || phrase === null ? null : <span className="lt-phrase">{phrase}</span>}
      </div>
      {sub === undefined || sub === null ? null : (
        <div className="lt-sub">
          <span className="lt-sub-text">{sub}</span>
        </div>
      )}
    </td>
  );
}

interface CellProps {
  /** The column word: a phone shows it before the value. */
  label: string;
  kind?: Column["kind"];
  children: React.ReactNode;
  /** The text wraps instead of staying on one line (0.143.0): a Why cell. */
  wrap?: boolean;
}

/** Any other cell: a value with its column word for the phone. */
export function Cell({ label, kind = "text", children, wrap = false }: CellProps): React.ReactNode {
  return (
    <td className={`lt-c lt-${kind}${wrap ? " lt-wrap" : ""}`} data-label={label}>
      {children}
    </td>
  );
}

/** An empty value or a zero: a muted dash, never a bright 0. `title` says why it is empty: "no run yet". */
export function Dash({ title }: { title?: string }): React.ReactNode {
  return (
    <span className="lt-dash" title={title}>
      -
    </span>
  );
}

/** A count: the number, or a dash for zero. */
export function Count({ n }: { n: number }): React.ReactNode {
  return n === 0 ? <Dash /> : <span className="lt-n">{n}</span>;
}

/** A relative time ("6 h ago", "in 3 h") with the absolute local time in its title: the one `RelTime`. */
export function When({ iso }: { iso: string | null }): React.ReactNode {
  const { offset } = useClock();
  if (iso === null) return <Dash />;
  return <RelTime iso={iso} title={fullMoment(iso, offset)} />;
}

/** The order of a list in a section heading line: small and muted. */
export function OrderNote({ children }: { children: string }): React.ReactNode {
  return <span className="lt-order">{children}</span>;
}
