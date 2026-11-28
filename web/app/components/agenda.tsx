/**
 * Coming up and Waiting on an event: the two lists of `lib/agenda.ts`, drawn
 * the same on the home page and on the project page. Every row is the shared
 * `Row`: one link over its whole width, the icon of its kind, the title in
 * full, and a second line of chips, state word and facts. A rail marks the
 * rows that need attention.
 */

import { useEffect, useState } from "react";

import type { PendingStart } from "../../../src/web/api.ts";
import { checkKey } from "../lib/check-poll.ts";
import { isFolded, phoneHidden, type Agenda, type AgendaGroup, type AgendaRow, type WaitingRow } from "../lib/agenda.ts";
import { shortDate } from "../lib/format.ts";
import { vigilAnchor } from "../lib/paths.ts";
import { CHECKING, railOf } from "../lib/state-words.ts";
import { rowState } from "../lib/agenda-state.ts";
import { BlockHead } from "./atoms/block-head.tsx";
import { CheckNow, Follow } from "./check-now.tsx";
import { Row, RowList } from "./row.tsx";
import { Fold } from "./ui.tsx";

/** Rows of Waiting on an event before its fold. */
export const WAITING_SHOWN = 5;

/** No check runs. */
const NO_CHECKS: Readonly<Record<string, PendingStart>> = {};

/** Why a paused row's "Check now" is off; the row's state word already says "Paused". */
const PAUSED = "This vigil is paused. Resume it to check it.";

interface RowProps {
  row: AgendaRow;
  group: AgendaGroup;
  showProject: boolean;
  /** Give the row the id a `#vigil-...` link points at (the project page). */
  anchors: boolean;
  target: string;
  /** The phone hides this row until "Show more". */
  extra: boolean;
  /** A flagged vigil row gets a "Check now" button (0.86.0); false for the loopback viewer and for pages that offer none. */
  canCheck: boolean;
  /** The checks that run now, by `project/slug` (0.95.0): such a row says "Checking" and shows the busy gem. */
  checks: Readonly<Record<string, PendingStart>>;
}

function AgendaItem({ row, group, showProject, anchors, target, extra, canCheck, checks }: RowProps): React.ReactNode {
  const id = anchors && row.kind === "vigil" ? vigilAnchor(row.slug) : undefined;
  const classes = [extra ? "phone-extra" : "", id !== undefined && target === id ? "target-row is-target" : id === undefined ? "" : "target-row"].filter((part) => part !== "");
  // A row in Later names its date in the place of a state; under a day label the label says it.
  const check = row.kind === "vigil" ? (checks[checkKey(row.project, row.slug)] ?? null) : null;
  const isChecking = check?.state === "starting";
  // A row with its own checking line (the button's place) carries the gem there; the state word alone says "Checking" (one gem for one wait).
  const hasLine = canCheck && row.kind === "vigil" && row.flagged;
  const badge = isChecking ? CHECKING : (row.state ?? (group.kind === "later" && row.date !== null ? { tone: "idle" as const, label: shortDate(row.date) } : null));
  const mark = badge === null ? null : rowState(badge);
  const meta = [showProject ? row.project : null, row.manual ? "manual" : null, ...(row.facts === "" ? [] : row.facts.split(", ")), row.note].filter((part) => part !== null);
  return <Row id={id} kind={row.kind} manual={row.manual} href={row.href} title={row.title} rail={row.rail} state={mark === null ? null : mark.state} stateLabel={mark === null ? undefined : mark.label} meta={meta} detail={row.until === null ? undefined : `waits for: ${row.until}`} foot={canCheck && row.kind === "vigil" && row.flagged ? <CheckNow project={row.project} slug={row.slug} subject={row.title} canWrite blocked={row.paused ? PAUSED : null} explain={false} pending={check} /> : canCheck && check !== null ? <Follow pending={check} /> : undefined} className={classes.join(" ")} busy={isChecking && !hasLine} />;
}

/** The label of a day group: "Overdue · 6", "Today · 2", "Tomorrow · 4", "Later · 5", or the weekday date as it is. */
function groupLabel(group: AgendaGroup): string {
  const counted = group.kind === "overdue" || group.kind === "today" || group.kind === "tomorrow" || group.kind === "later";
  return counted ? `${group.label} · ${group.rows.length}` : group.label;
}

interface ComingUpProps {
  agenda: Agenda;
  anchors: boolean;
  /** The hash target of the page, so a link to a hidden vigil opens the list. */
  target: string;
  /** Flagged vigil rows get "Check now"; the Vigils page sets it for a viewer who may write. */
  canCheck?: boolean;
  /** The checks that run now, by `project/slug`. */
  checks?: Readonly<Record<string, PendingStart>>;
  /** What the list says when it has no row: "Nothing else is scheduled." where problems were pulled out of it. */
  empty?: string;
}

/**
 * The time-ordered agenda. A phone shows Overdue, Today and Tomorrow in full,
 * a few more rows, then one button. A desktop shows every day and keeps Later
 * and No schedule in a fold under the list.
 */
export function ComingUp({ agenda, anchors, target, canCheck = false, checks = NO_CHECKS, empty = "Nothing is scheduled." }: ComingUpProps): React.ReactNode {
  const hidden = phoneHidden(agenda);
  const folded = agenda.groups.filter((group) => isFolded(group));
  const foldedCount = folded.reduce((sum, group) => sum + group.rows.length, 0);
  const pointed = anchors && agenda.groups.some((group) => group.rows.some((row) => row.kind === "vigil" && vigilAnchor(row.slug) === target && (hidden.has(row.key) || isFolded(group))));
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (pointed) setExpanded(true);
  }, [pointed]);
  const toggle = () => setExpanded(!expanded);
  return (
    <section id="coming-up" className="section sec-coming">
      <BlockHead icon="schedule" label="Coming up" count={agenda.groups.reduce((sum, group) => sum + group.rows.length, 0)} order="by day" />
      <div className={`panel ag phone-more${expanded ? " is-open" : ""}`}>
        {agenda.groups.length === 0 ? (
          <p className="panel-empty">{empty}</p>
        ) : (
          agenda.groups.map((group) => {
            const gone = group.rows.every((row) => hidden.has(row.key));
            return (
              <div key={group.key} className={`ag-group${isFolded(group) ? " desk-extra" : ""}${gone ? " phone-extra" : ""}`}>
                <h3 className={`ag-day ag-day-${group.kind}`}>{groupLabel(group)}</h3>
                <RowList bare>
                  {group.rows.map((row) => (
                    <AgendaItem key={row.key} row={row} group={group} showProject={agenda.showProject} anchors={anchors} target={target} extra={hidden.has(row.key)} canCheck={canCheck} checks={checks} />
                  ))}
                </RowList>
              </div>
            );
          })
        )}
        {hidden.size === 0 ? null : (
          <button type="button" className="phone-toggle" aria-expanded={expanded} onClick={toggle}>
            {expanded ? "Show fewer" : `Show ${hidden.size} more`}
          </button>
        )}
        {foldedCount === 0 ? null : (
          <button type="button" className="desk-toggle" aria-expanded={expanded} onClick={toggle}>
            {expanded ? "Show fewer" : `Show ${foldedCount} later or without a schedule`}
          </button>
        )}
      </div>
    </section>
  );
}

interface WaitingItemProps {
  row: WaitingRow;
  showProject: boolean;
  anchors: boolean;
  target: string;
  canCheck: boolean;
  checks: Readonly<Record<string, PendingStart>>;
}

function WaitingItem({ row, showProject, anchors, target, canCheck, checks }: WaitingItemProps): React.ReactNode {
  const id = anchors ? vigilAnchor(row.slug) : undefined;
  const cls = id === undefined ? "" : target === id ? "target-row is-target" : "target-row";
  const meta = [showProject ? row.project : null, row.note].filter((part) => part !== null);
  const check = checks[checkKey(row.project, row.slug)] ?? null;
  const isChecking = check?.state === "starting";
  const badge = isChecking ? CHECKING : row.state;
  const mark = badge === null ? null : rowState(badge);
  return <Row id={id} kind="vigil" href={row.href} title={row.title} rail={railOf(row.state)} state={mark === null ? null : mark.state} stateLabel={mark === null ? undefined : mark.label} meta={meta} detail={row.until} foot={canCheck && row.flagged ? <CheckNow project={row.project} slug={row.slug} subject={row.title} canWrite blocked={row.paused ? PAUSED : null} explain={false} pending={check} /> : canCheck && check !== null ? <Follow pending={check} /> : undefined} className={cls} busy={isChecking && !(canCheck && row.flagged)} />;
}

interface WaitingProps {
  rows: readonly WaitingRow[];
  /** Rows before the fold. */
  shown: number;
  showProject: boolean;
  anchors: boolean;
  target: string;
  canCheck?: boolean;
  /** The checks that run now, by `project/slug`. */
  checks?: Readonly<Record<string, PendingStart>>;
}

/** The armed vigils without a due date: flagged first, a few in view, the rest in a fold. */
export function Waiting({ rows, shown, showProject, anchors, target, canCheck = false, checks = NO_CHECKS }: WaitingProps): React.ReactNode {
  if (rows.length === 0) return null;
  const head = rows.slice(0, shown);
  const rest = rows.slice(shown);
  const pointed = anchors && rest.some((row) => vigilAnchor(row.slug) === target);
  return (
    <section id="waiting" className="section sec-waiting">
      <BlockHead icon="vigil" label="Waiting on an event" count={rows.length} order="flagged first" />
      <div className="panel ag">
        <RowList bare>
          {head.map((row) => (
            <WaitingItem key={row.key} row={row} showProject={showProject} anchors={anchors} target={target} canCheck={canCheck} checks={checks} />
          ))}
        </RowList>
        {rest.length === 0 ? null : (
          <Fold open={pointed} summary={`${rest.length} more waiting`}>
            <RowList bare>
              {rest.map((row) => (
                <WaitingItem key={row.key} row={row} showProject={showProject} anchors={anchors} target={target} canCheck={canCheck} checks={checks} />
              ))}
            </RowList>
          </Fold>
        )}
      </div>
    </section>
  );
}
