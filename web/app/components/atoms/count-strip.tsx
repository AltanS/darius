/**
 * CountStrip (0.144.0): a row of terms that counts one thing and sums to its
 * badge: "[bubble] 2 runs to answer  [eye] 2 flagged vigils  [flame] 1 lit
 * candle". It is the Why of a workspace that needs you; the numbers are the
 * parts of the need-you count of Places (`needItems` in `lib/look.ts`), so
 * they add up to the badge. A part with a list is a link to it.
 */

import { Fragment } from "react";

import { href } from "../../lib/paths.ts";
import { countLead, type CountItem } from "../../lib/look.ts";
import { StateMark } from "./state-mark.tsx";
import { Term } from "./term.tsx";

interface CountStripProps {
  items: readonly CountItem[];
  /** A class for every link: `lt-above` lifts it over a link that covers its row. */
  linkClass?: string;
}

export function CountStrip({ items, linkClass }: CountStripProps): React.ReactNode {
  if (items.length === 0) return null;
  return (
    <span className="count-strip">
      <span className="sr-only">{`${countLead(items)}: `}</span>
      {items.map((item, index) => (
        <Fragment key={item.kind}>
          {index === 0 ? null : <span className="sr-only">, </span>}
          {item.term === null ? (
            <StateMark state="unreadable" label={item.text} tint="icon" />
          ) : (
            <Term kind={item.term} icon={item.icon ?? undefined} count={item.count} state={item.state ?? undefined} after={item.after} href={item.to === null ? undefined : href(item.to)} className={linkClass} />
          )}
        </Fragment>
      ))}
    </span>
  );
}
