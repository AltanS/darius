/**
 * MoreLink (0.145.0): the end of a capped list, "and 3 more vigils", a link
 * to the full list. Every list that shows only some of its items ends with
 * it: 5 on an overview, 50 on a list page. It draws nothing when the list
 * shows everything.
 */

import { Link } from "react-router";

import { moreText } from "../../lib/headline.ts";
import type { TermKey } from "../../lib/terms.ts";

interface MoreLinkProps {
  /** How many items the list shows. */
  shown: number;
  /** How many items there are. */
  total: number;
  /** The full list. */
  to: string;
  /** The noun of the items, for the singular and the plural. */
  noun: TermKey;
  className?: string;
}

export function MoreLink({ shown, total, to, noun, className = "more-link" }: MoreLinkProps): React.ReactNode {
  const text = moreText(shown, total, noun);
  if (text === null) return null;
  return (
    <p className={className}>
      <Link to={to}>{text}</Link>
    </p>
  );
}
