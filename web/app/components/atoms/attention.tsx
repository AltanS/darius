/**
 * Attention (0.144.0): items that need a look, as one card. The state, in its
 * icon and word, leads once; then one row for each item: the subject (the
 * ritual and its workspace, as entity links), one sentence, and the next step
 * as a button at the right end. A card of one item is one row beside its
 * lead. On a phone the button goes under the sentence. The button covers
 * its row.
 *
 * 0.145.0: the `action` may be a node of the page (a "Check now" button, a
 * form) in place of a link, and a row may carry a `foot`: a form (an answer,
 * an acknowledge) folded under the row, closed until asked for. Without an
 * `action` the foot's summary is the button.
 */

import { isValidElement } from "react";

import { ActionButton } from "./action-button.tsx";
import { StateMark } from "./state-mark.tsx";
import { STATE_MARKS, type StateKey } from "../../lib/state-marks.ts";

export interface AttentionRow {
  /** The anchor of the row, unique on the page: a headline links to it. */
  id: string;
  /** Who it is about: entity links. Absent for a problem of the machine itself. */
  subject?: React.ReactNode;
  /** The one sentence: what and why. */
  children: React.ReactNode;
  /** The next step: a link as text and place, or a node of the page (a button or a form); absent where the item is already on the page it points to. */
  action?: { text: string; to: string } | React.ReactElement;
  /** A form folded under the row: closed until the reader opens it with `label`. */
  foot?: { label: string; children: React.ReactNode; open?: boolean };
}

interface AttentionProps {
  state: StateKey;
  /** The lead word: "Waits for your answer", "Late". */
  lead: string;
  /** One row for each item; two or more share the lead. */
  rows: readonly AttentionRow[];
}

function Row({ row, tag }: { row: AttentionRow; tag: "li" | "div" }): React.ReactNode {
  const body = (
    <>
      <div className="att-body">
        {row.subject === undefined ? null : (
          <p className="att-subject">
            {row.subject}
            <span className="sr-only">. </span>
          </p>
        )}
        <p className="att-text">{row.children}</p>
      </div>
      {row.action === undefined ? null : isValidElement(row.action) ? row.action : (
        <ActionButton to={row.action.to} cover>
          {row.action.text}
        </ActionButton>
      )}
      {row.foot === undefined ? null : (
        <details className="att-foot" open={row.foot.open}>
          <summary className={row.action === undefined ? "act-btn att-foot-sum" : "att-foot-sum"}>{row.foot.label}</summary>
          <div className="att-foot-body">{row.foot.children}</div>
        </details>
      )}
    </>
  );
  if (tag === "div") return <div className="att-row">{body}</div>;
  return (
    <li id={row.id} className="att-row">
      {body}
    </li>
  );
}

export function Attention({ state, lead, rows }: AttentionProps): React.ReactNode {
  const only = rows.length === 1 ? rows[0] : undefined;
  const classes = `att tone-${STATE_MARKS[state].tone}${only === undefined ? " att-group" : ""}`;
  const head = (
    <div className="att-lead">
      <StateMark state={state} label={lead} />
      <span className="sr-only">: </span>
    </div>
  );
  if (only !== undefined) {
    return (
      <li id={only.id} className={classes}>
        {head}
        <Row row={only} tag="div" />
      </li>
    );
  }
  return (
    <li className={classes}>
      {head}
      <ul className="att-rows">
        {rows.map((row) => (
          <Row key={row.id} row={row} tag="li" />
        ))}
      </ul>
    </li>
  );
}
