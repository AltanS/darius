/**
 * EntityLink (0.144.0): the name of a ritual, a workspace, a machine, a run,
 * a vigil or a candle with the icon of its noun, as a link. A workspace
 * that has its own icon (an emoji or an image, `workspace-icon.tsx`) draws that
 * one and the noun's icon when it has none. The icon is decoration: the name
 * is what a screen reader hears.
 */

import { Link } from "react-router";

import type { WorkspaceIcon } from "../../../../src/web/api.ts";
import { Icon } from "../icon.tsx";
import { WorkspaceGlyph } from "../workspace-icon.tsx";
import { TERMS, type TermKey } from "../../lib/terms.ts";

export type EntityKind = Extract<TermKey, "ritual" | "workspace" | "machine" | "run" | "vigil" | "candle">;

interface EntityLinkProps {
  kind: EntityKind;
  name: string;
  /** Where it goes; without it the name is plain text. */
  to?: string;
  /** The workspace's own icon; null or absent for the icon of the noun. */
  workspaceIcon?: WorkspaceIcon | null;
  /** A class for the name, such as `lt-title lt-link` in a table row, or `lt-above` over a row link. */
  className?: string;
  /** Hint on hover: the full title of a name that is cut. */
  title?: string;
  /** No wrapper: the icon and the name are two siblings of the parent, which lays them out (a table name cell). */
  bare?: boolean;
}

export function EntityLink({ kind, name, to, workspaceIcon = null, className, title, bare = false }: EntityLinkProps): React.ReactNode {
  const own = <Icon name={TERMS[kind].icon} size={16} className={`entity-ico entity-ico-${kind}`} />;
  const icon = kind === "workspace" ? <WorkspaceGlyph icon={workspaceIcon} className="fl-icon" fallback={own} /> : own;
  const label = to === undefined ? (
    <span className={className} title={title}>{name}</span>
  ) : (
    <Link to={to} className={className} title={title}>
      {name}
    </Link>
  );
  if (bare) {
    return (
      <>
        {icon}
        {label}
      </>
    );
  }
  return (
    <span className={`entity entity-${kind}`}>
      {icon}
      {label}
    </span>
  );
}
