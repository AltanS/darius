/**
 * FactsTable (0.145.0): the facts of one item as label and value, where a
 * value is an atom and never loose text: an `EntityLink` (a machine, a run, a
 * ritual), a `RelTime`, a `StateMark`, or plain text. Raw ids are folded
 * under "Ids", so the table shows names. The rail of a run or a candle, the
 * "Why flagged" block of a vigil and the schedule of a ritual use it.
 */

import type { WorkspaceIcon } from "../../../../src/web/api.ts";
import { Fold } from "../ui.tsx";
import type { StateKey } from "../../lib/state-marks.ts";
import { EntityLink, type EntityKind } from "./entity-link.tsx";
import { RelTime } from "./rel-time.tsx";
import { StateMark } from "./state-mark.tsx";

export type FactValue =
  | { kind: "entity"; entity: EntityKind; name: string; to?: string; workspaceIcon?: WorkspaceIcon | null }
  | { kind: "time"; iso: string | null }
  | { kind: "state"; state: StateKey; label?: string }
  | { kind: "text"; text: React.ReactNode };

export interface FactRow {
  label: string;
  value: FactValue;
}

/** A raw id the page keeps but does not lead with: a run id, a hash. */
export interface FactId {
  label: string;
  value: string;
  /** The full value on hover, when `value` is a short form of it (12 characters of a hash). */
  title?: string;
}

interface FactsTableProps {
  facts: readonly FactRow[];
  /** Folded under "Ids". */
  ids?: readonly FactId[];
}

function ValueView({ value }: { value: FactValue }): React.ReactNode {
  if (value.kind === "entity") return <EntityLink kind={value.entity} name={value.name} to={value.to} workspaceIcon={value.workspaceIcon} />;
  if (value.kind === "time") return <RelTime iso={value.iso} />;
  if (value.kind === "state") return <StateMark state={value.state} label={value.label} />;
  return value.text;
}

export function FactsTable({ facts, ids = [] }: FactsTableProps): React.ReactNode {
  return (
    <div className="facts-table">
      <dl className="facts">
        {facts.map((fact) => (
          <div key={fact.label} className="contents">
            <dt>{fact.label}</dt>
            <dd>
              <ValueView value={fact.value} />
            </dd>
          </div>
        ))}
      </dl>
      {ids.length === 0 ? null : (
        <Fold summary="Ids">
          <dl className="facts">
            {ids.map((id) => (
              <div key={id.label} className="contents">
                <dt>{id.label}</dt>
                <dd>
                  <code title={id.title}>{id.value}</code>
                </dd>
              </div>
            ))}
          </dl>
        </Fold>
      )}
    </div>
  );
}
