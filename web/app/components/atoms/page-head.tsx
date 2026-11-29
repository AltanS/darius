/**
 * PageHead (0.145.0): the head of every page that lists things: the title
 * with the icon of its noun, the scope it covers, the `Headline` sentence that
 * counts what needs a look, and the `DefLine` of the words the page uses. One
 * atom in place of `SectionPageHead`, the hand-built `page-head` and the
 * `ms-head` of Milestones. The title is the only gold of the head.
 */

import { isValidElement } from "react";

import { Crumbs } from "../crumbs.tsx";
import { Icon } from "../icon.tsx";
import type { GlyphName } from "../../lib/glyphs.ts";
import { TERMS, type TermKey } from "../../lib/terms.ts";
import { DefLine } from "./def-line.tsx";

/** Pixels of the mark before the title. */
export const PAGE_HEAD_ICON = 24;

interface PageHeadProps {
  title: string;
  /** The noun the page is about: its icon is the title mark. */
  term?: TermKey;
  /** The title mark when it is no noun (Overview, Activity) or the noun's own is not right: a glyph name, or a node of the page, such as the own icon of a workspace. It wins over `term`. */
  icon?: GlyphName | React.ReactElement;
  /** The workspace the page covers; null for all workspaces; absent for a page outside any scope. */
  workspace?: string | null;
  /** The sentence: a `Headline`, or a `Sentence` for a page that has no counts. */
  headline: React.ReactNode;
  /** Something after the title, on its line and outside the heading: the health mark of a workspace. */
  after?: React.ReactNode;
  /** The words the page uses, defined under the headline: only the ones used below. */
  defs?: readonly TermKey[];
  /** The breadcrumb trail above the title; on by default. */
  crumbs?: boolean;
  /** The heading level of the title: `h1` by default; a tab of Settings, which sits under the h1 "Settings", says `h2`. */
  as?: "h1" | "h2";
}

export function PageHead({ title, term, icon, workspace, headline, after, defs = [], crumbs = true, as: Level = "h1" }: PageHeadProps): React.ReactNode {
  const glyph = icon ?? (term === undefined ? undefined : TERMS[term].icon);
  const heading = (
    <Level className={glyph === undefined ? "page-title" : "page-title has-title-icon"}>
      {glyph === undefined ? null : isValidElement(glyph) ? glyph : <Icon name={glyph} size={PAGE_HEAD_ICON} />}
      {title}
    </Level>
  );
  return (
    <header className="page-head page-head-tight proj-head">
      {crumbs ? <Crumbs /> : null}
      {after === undefined ? heading : <div className="page-title-row">{heading}{after}</div>}
      {workspace === undefined ? null : (
        <p className="page-meta proj-meta meta-dots">
          <span>{workspace ?? "All workspaces"}</span>
        </p>
      )}
      {headline}
      <DefLine terms={defs} />
    </header>
  );
}
