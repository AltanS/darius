/**
 * Term (0.144.0): a noun of the app with its icon and, when it counts
 * something, its count: "[eye] 2 flagged vigils". The icon is the one of the
 * noun in `lib/terms.ts`, never chosen by a page. The singular or the plural
 * follows the count. A link when it has an `href`; the whole phrase is the
 * link. The icon is decoration: the words beside it say the same.
 */

import { Link } from "react-router";

import { Icon } from "../icon.tsx";
import type { GlyphName } from "../../lib/glyphs.ts";
import { termPhrase, TERMS, type TermKey } from "../../lib/terms.ts";

interface TermProps {
  kind: TermKey;
  /** How many: "2 vigils". Without it the noun stands alone, in the singular. */
  count?: number;
  /** An adjective of the noun: "flagged", "lit". */
  state?: string;
  /** Put the state after the noun: "runs to answer". */
  after?: boolean;
  /** The plural with no count: "rituals". */
  plural?: boolean;
  /** The words as the caller has them ("3 rituals need a look"), instead of the phrase the count builds. The icon stays the noun's. */
  text?: string;
  /** Where the phrase goes; without it the phrase is not a link. */
  href?: string;
  /** The definition or another hint, as the title of the link. */
  title?: string;
  /** The icon of a state the count is about, in place of the noun's (a bubble for runs to answer). Set where the counts are made, never by a page. `false` draws the words only: running prose has no icons. */
  icon?: GlyphName | false;
  /** Pixels; 14 by default. */
  size?: number;
  /** A class for the link, such as `lt-above` over a row link. */
  className?: string;
}

export function Term({ kind, count, state, after, plural, text, href, title, icon, size = 14, className }: TermProps): React.ReactNode {
  const words = text ?? termPhrase({ key: kind, count, state, after, plural });
  const classes = ["term", `term-${kind}`, href === undefined ? "" : "term-link", className ?? ""].filter((part) => part !== "").join(" ");
  const body = (
    <>
      {icon === false ? null : <Icon name={icon ?? TERMS[kind].icon} size={size} className={icon === undefined ? "term-ico" : "term-ico term-ico-state"} />}
      <span className="term-text">{words}</span>
    </>
  );
  if (href === undefined) return <span className={classes} title={title}>{body}</span>;
  return (
    <Link to={href} className={classes} title={title}>
      {body}
    </Link>
  );
}
