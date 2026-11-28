/**
 * The kinds (`lib/kind.ts`) as drawn things: an icon and chips. The icon is
 * decoration (two arrows chasing each other for a ritual, an eye for a vigil
 * that keeps watch, an open hand for the manual modifier); the word carries the
 * meaning (the chips are in `chip.tsx`). Where only an icon shows, `titled`
 * gives it a name for screen readers.
 */

import type { Kind } from "../lib/kind.ts";
import { Icon } from "./icon.tsx";

/** What an icon can draw: a kind, or the manual modifier. */
export type Glyph = Kind | "manual";

interface KindIconProps {
  kind: Glyph;
  /** Pixels; 16 by default. */
  size?: number;
  /** Name the icon for screen readers: use it where no word sits next to the icon. */
  titled?: boolean;
  className?: string;
}

/** The icon of a kind, in the kind's colour. A thin wrapper over `Icon`; the strokes are in `lib/glyphs.ts`. */
export function KindIcon({ kind, size = 16, titled = false, className }: KindIconProps): React.ReactNode {
  return <Icon name={kind} size={size} label={titled ? kind : undefined} className={`kind-icon kind-${kind}${className === undefined ? "" : ` ${className}`}`} />;
}
