/**
 * The chip: a small square-cornered box with a tinted border and ground, a
 * sentence-case word and an optional icon. Since 0.145.0 it is only the
 * severity of a result, a candle or a finding ("high", "medium"). A state is a
 * `StateMark`, a kind is the icon of its row (`Term`), and a filter is a
 * `StateChip`.
 */

import type { Tone } from "../lib/tone.ts";
import { type Glyph } from "./kind.tsx";
import { KindIcon } from "./kind.tsx";

export type ChipColor = Tone | Glyph;

interface ChipProps {
  color: ChipColor;
  /** An icon in front of the word: a kind glyph. */
  glyph?: Glyph;
  children: React.ReactNode;
}

/** A chip. `color` picks the tint; `glyph` adds a 12 px icon with a 4 px gap. */
export function Chip({ color, glyph, children }: ChipProps): React.ReactNode {
  return (
    <span className={`chip-x c-${color}`}>
      {glyph === undefined ? null : <KindIcon kind={glyph} size={12} />}
      {children}
    </span>
  );
}
