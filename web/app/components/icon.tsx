/**
 * The one icon (0.144.0): any glyph of `lib/glyphs.ts` in the 16 grid, round
 * strokes, in the text colour around it. `KindIcon` and `NavIcon` are thin
 * wrappers over it; the atoms (components/atoms) take their icons from the
 * terms and the state marks, never from a page.
 *
 * The icon is decoration where a word sits next to it: it is hidden from
 * screen readers. Alone, give it a `label`.
 */

import { GLYPH_GRID, GLYPH_STROKE, GLYPHS, type GlyphName } from "../lib/glyphs.ts";

interface IconProps {
  name: GlyphName;
  /** Pixels; 16 by default. */
  size?: number;
  /** Name the icon for screen readers: use it where no word sits next to the icon. */
  label?: string;
  className?: string;
}

export function Icon({ name, size = 16, label, className }: IconProps): React.ReactNode {
  const named = label === undefined ? { "aria-hidden": true } : { role: "img", "aria-label": label };
  return (
    <svg className={className} width={size} height={size} viewBox={`0 0 ${String(GLYPH_GRID)} ${String(GLYPH_GRID)}`} fill="none" stroke="currentColor" strokeWidth={GLYPH_STROKE} strokeLinecap="round" strokeLinejoin="round" focusable="false" {...named}>
      {GLYPHS[name].map((path) => (
        <path key={path} d={path} />
      ))}
    </svg>
  );
}
