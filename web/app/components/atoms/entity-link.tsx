/**
 * EntityLink (0.144.0): the name of a ritual, a workspace, a machine, a run,
 * a vigil or a candle with the icon of its noun, as a link. A workspace
 * that has its own icon (an emoji or an image, `workspace-icon.tsx`) draws that
 * one and the noun's icon when it has none. The icon is decoration: the name
 * is what a screen reader hears. A run shows its short id (the tail of the
 * ULID), the full id on hover (0.145.0).
 */

import { Link } from "react-router";

import type { WorkspaceIcon } from "../../../../src/web/api.ts";
import { Icon } from "../icon.tsx";
import { WorkspaceGlyph } from "../workspace-icon.tsx";
import { shortRun } from "../../lib/format.ts";
import { TERMS, type TermKey } from "../../lib/terms.ts";

export type EntityKind = Extract<TermKey, "ritual" | "workspace" | "machine" | "run" | "vigil" | "candle" | "milestone">;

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

export function EntityLink({ kind, name, to, workspaceIcon = null, className, title: given, bare = false }: EntityLinkProps): React.ReactNode {
  const shown = kind === "run" ? shortRun(name) : name;
  const title = given ?? (shown === name ? undefined : name);
  const own = <Icon name={TERMS[kind].icon} size={16} className={`entity-ico entity-ico-${kind}`} />;
  const icon = kind === "workspace" ? <WorkspaceGlyph icon={workspaceIcon} className="fl-icon" fallback={own} /> : own;
  const label = to === undefined ? (
    <span className={className} title={title}>{shown}</span>
  ) : (
    <Link to={to} className={className} title={title}>
      {shown}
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
