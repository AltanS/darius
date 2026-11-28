/**
 * The icons of the frame: the brand gem, the marks of Places (the settings gear, the profile,
 * the overview house, the shield of a finding, the candle, the event list of Activity, the stack of
 * Workspaces and the mark of one workspace, the milestone flag and the screen of Machines), the
 * chevron and close marks, the lock of a setting the environment sets, and the lens of the finder.
 * All the strokes are in the one table `lib/glyphs.ts`, drawn by `Icon` (`icon.tsx`); `NavIcon` is a thin wrapper
 * over it, as is `KindIcon` (`kind.tsx`). The colour comes from the text colour around them.
 */

import type { GlyphName } from "../lib/glyphs.ts";
import { Icon } from "./icon.tsx";

export type NavIconName = GlyphName;

interface NavIconProps {
  name: NavIconName;
  /** Pixels; 16 by default. */
  size?: number;
  className?: string;
}

/** A glyph of the frame in the text colour: a thin wrapper over `Icon`; the strokes are in `lib/glyphs.ts`. */
export function NavIcon({ name, size = 16, className }: NavIconProps): React.ReactNode {
  return <Icon name={name} size={size} className={className === undefined ? "nav-icon" : `nav-icon ${className}`} />;
}

interface GemProps {
  size?: number;
  /** The emblem loader (0.97.0): each outer facet comes into focus in turn, then the centre. CSS only; still under reduced motion. */
  busy?: boolean;
  /** A name for the gem when it says something ("Working"); without it the gem is decoration and hidden from screen readers. */
  label?: string;
}

/** The brand mark: a cut gem, in four facets and a bright heart. The colours follow the theme. */
export function Gem({ size = 28, busy = false, label }: GemProps): React.ReactNode {
  const name = label === undefined ? { "aria-hidden": true } : { role: "img", "aria-label": label };
  return (
    <svg className={busy ? "gem gem-busy" : "gem"} width={size} height={size} viewBox="0 0 32 32" focusable="false" {...name}>
      <g strokeWidth="2" strokeLinejoin="miter" className="gem-g">
        <path d="M16 2 30 16 22 16 16 10Z" className="gem-a" />
        <path d="M30 16 16 30 16 22 22 16Z" className="gem-b1" />
        <path d="M16 30 2 16 10 16 16 22Z" className="gem-c" />
        <path d="M2 16 16 2 16 10 10 16Z" className="gem-b2" />
        <path d="M16 10 22 16 16 22 10 16Z" className="gem-d" />
      </g>
    </svg>
  );
}
