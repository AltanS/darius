/**
 * BlockHead (0.144.0): the heading of a list inside a block, with an icon, a
 * label, its count and, small and muted after it, its order:
 * "[calendar] On schedule 9 of 11, next due first". The icon is decoration.
 */

import { Icon } from "../icon.tsx";
import type { GlyphName } from "../../lib/glyphs.ts";

interface BlockHeadProps {
  icon: GlyphName;
  label: string;
  /** The number after the label: 3, or "9 of 11". */
  count?: number | string;
  /** How the list is ordered: "next due first". */
  order?: string;
}

export function BlockHead({ icon, label, count, order }: BlockHeadProps): React.ReactNode {
  return (
    <h3 className="block-head">
      <Icon name={icon} size={14} className="block-head-ico" />
      <span className="block-head-label">{label}</span>
      {count === undefined ? null : <span className="block-head-count">{` ${String(count)}`}</span>}
      {order === undefined ? null : <span className="block-head-order">{` ${order}`}</span>}
    </h3>
  );
}
