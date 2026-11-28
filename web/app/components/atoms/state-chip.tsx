/**
 * StateChip (0.145.0): a filter chip that carries a state mark: the icon of
 * the state in front of its word, so a filter by state looks like the state
 * everywhere else. A link that sets the filter; lit when it is the one on.
 */

import { Link } from "react-router";

import type { StateKey } from "../../lib/state-marks.ts";
import { chipClass } from "../chip-row.tsx";
import { StateMark } from "./state-mark.tsx";

interface StateChipProps {
  state: StateKey;
  /** Where the filter goes. */
  to: string;
  /** The chip that is on. */
  active: boolean;
  /** The words, when they differ from the word of the state. */
  label?: string;
}

export function StateChip({ state, to, active, label }: StateChipProps): React.ReactNode {
  return (
    <Link to={to} className={`${chipClass(active)} state-chip`} aria-current={active ? "true" : undefined}>
      <StateMark state={state} label={label} tint="icon" />
    </Link>
  );
}
