/** Small parts of the pages: a list that is short on a phone, a run clock. */

import { useEffect, useState } from "react";

import { useClock } from "../lib/clock.tsx";
import { duration } from "../lib/format.ts";

interface PhoneMoreProps {
  /** How many rows the phone hides until the button is pressed. */
  hidden: number;
  /** What one row is, for the button: "Show 6 more runs". */
  noun: string;
  /** Start open, for a link that points at a hidden row. */
  open?: boolean;
  children: React.ReactNode;
}

/**
 * A list that is short on a phone: rows marked `phone-extra` stay hidden until
 * the button under them is pressed. On a wide screen every row shows and the button does not.
 */
export function PhoneMore({ hidden, noun, open = false, children }: PhoneMoreProps): React.ReactNode {
  const [expanded, setExpanded] = useState(open);
  useEffect(() => {
    if (open) setExpanded(true);
  }, [open]);
  if (hidden <= 0) return children;
  return (
    <div className={`phone-more${expanded ? " is-open" : ""}`}>
      {children}
      <button type="button" className="phone-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? "Show fewer" : `Show ${hidden} more ${noun}${hidden === 1 ? "" : "s"}`}
      </button>
    </div>
  );
}

interface ElapsedProps {
  since: string;
}

/** How long a run has run, against the page clock (it ticks every 30 s). */
export function Elapsed({ since }: ElapsedProps): React.ReactNode {
  const { now } = useClock();
  return <span>{duration(since, new Date(now).toISOString()) || "just now"}</span>;
}
