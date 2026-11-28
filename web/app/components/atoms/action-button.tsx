/**
 * ActionButton (0.144.0): the small bordered gold button that is the next
 * step of an item: "Answer", "Open run". The only gold in an item. With
 * `cover` it stretches over the whole item (the item must be `position:
 * relative`), so the item is one tap target; other links in the item sit above it.
 */

import { Link } from "react-router";

interface ActionButtonProps {
  to: string;
  children: React.ReactNode;
  cover?: boolean;
  className?: string;
}

export function ActionButton({ to, children, cover = false, className }: ActionButtonProps): React.ReactNode {
  return (
    <Link to={to} className={`act-btn${cover ? " act-btn-cover" : ""}${className === undefined ? "" : ` ${className}`}`}>
      {children}
    </Link>
  );
}
