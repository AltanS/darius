/**
 * Pure Lut Gholein HTML rendering atoms and safe AST Markdown renderer
 * for the darius v2 Control Plane web UI.
 *
 * Security invariant: every untrusted string passes through `escapeHtml`,
 * and Markdown renders strictly from `parseMarkdown` AST nodes with zero raw HTML.
 */

import type { MdBlock, MdLine } from "../../web/api.ts";
import { parseMarkdown } from "../../web/markdown.ts";
import type { WorkspaceRecord } from "../control-plane/store.ts";
import { renderIcon, resolveStateMark, type GlyphName, type StateMarkSpec, type Tone } from "./glyphs.ts";

/** Strict HTML entity escaping for all untrusted text inserted into markup or attributes. */
export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Safely serialize JSON for embedding inside a `<script type="application/json">` tag. */
export function safeJsonScript(value: string): string {
  return value.replaceAll("<", "\\u003c").replaceAll(">", "\\u003e").replaceAll("&", "\\u0026");
}

/** Compact relative timestamp (plain text, exact ISO on title hover). */
export function renderRelTime(iso: string | null, nowMs: number = Date.now()): string {
  if (iso === null || iso.trim().length === 0) return `<span class="muted">never</span>`;
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return `<span class="mono muted">${escapeHtml(iso)}</span>`;
  const diffSec = Math.round((nowMs - parsed) / 1000);
  let label: string;
  if (Math.abs(diffSec) < 45) label = "just now";
  else if (diffSec > 0 && diffSec < 3600) label = `${String(Math.round(diffSec / 60))}m ago`;
  else if (diffSec > 0 && diffSec < 86_400) label = `${String(Math.round(diffSec / 3600))}h ago`;
  else if (diffSec > 0 && diffSec < 86_400 * 30) label = `${String(Math.round(diffSec / 86_400))}d ago`;
  else if (diffSec < 0 && -diffSec < 3600) label = `in ${String(Math.round(-diffSec / 60))}m`;
  else if (diffSec < 0 && -diffSec < 86_400) label = `in ${String(Math.round(-diffSec / 3600))}h`;
  else label = iso.slice(0, 10);
  return `<time class="muted small" datetime="${escapeHtml(iso)}" title="${escapeHtml(iso)}">${escapeHtml(label)}</time>`;
}

/** Class for a state that is live right now: a lit flame or a running pulse. */
function motionClass(spec: StateMarkSpec): string {
  return spec.motion === undefined ? "" : ` mo-${spec.motion}`;
}

/** Render a color-blind-safe Lut Gholein StateMark (unique shape + tone + word). */
export function renderStateMark(state: string, customLabel?: string): string {
  const spec = resolveStateMark(state);
  const label = customLabel ?? spec.word;
  return `<span class="sm tone-${spec.tone}${motionClass(spec)}">${renderIcon(spec.icon, 16, "ico")}${escapeHtml(label)}</span>`;
}

/** Render a compact count badge using a state's distinct shape and tone. Draws nothing for 0. */
export function renderStateBadge(state: string, count: number): string {
  if (count <= 0) return "";
  const spec = resolveStateMark(state);
  return `<span class="sm-badge tone-${spec.tone}">${renderIcon(spec.icon, 12, "ico")}${String(count)}</span>`;
}

/** Render a section divider: carved label, diamond, and a rule that fades out. */
export function renderSectHead(label: string, icon?: GlyphName, id?: string): string {
  const idAttr = id === undefined ? "" : ` id="${escapeHtml(id)}"`;
  const icoHtml = icon === undefined ? "" : renderIcon(icon, 18, "ico");
  return `<div class="sect-head"${idAttr}><h2 class="sect-label">${icoHtml}${escapeHtml(label)}</h2><span class="sect-rule" aria-hidden="true"></span></div>`;
}

export interface PageHeadOptions {
  readonly title: string;
  readonly iconHtml: string;
  readonly metaHtml?: string;
  readonly headlineHtml?: string;
  readonly actionHtml?: string;
}

export function renderPageHead(opts: PageHeadOptions): string {
  const meta = opts.metaHtml !== undefined && opts.metaHtml.length > 0 ? `<div class="page-meta">${opts.metaHtml}</div>` : "";
  const headline = opts.headlineHtml !== undefined && opts.headlineHtml.length > 0 ? `<p class="headline">${opts.headlineHtml}</p>` : "";
  const action = opts.actionHtml !== undefined && opts.actionHtml.length > 0 ? `<div>${opts.actionHtml}</div>` : "";
  return `<header class="page-head">
    <div class="page-head-row">
      <div class="page-title-wrap">
        <span class="page-seal" aria-hidden="true">${opts.iconHtml}</span>
        <div class="page-title-text"><h1 class="page-title">${escapeHtml(opts.title)}</h1>${meta}</div>
      </div>
      ${action}
    </div>
    ${headline}
  </header>`;
}

export interface AttentionCardOptions {
  readonly tone: Tone;
  /** State key for the niche icon, its motion, and the state word. */
  readonly state: string;
  readonly stateLabel?: string;
  readonly subLabel: string;
  readonly title: string;
  /** Full text of the request, for a page where the operator decides. */
  readonly body?: string;
  readonly note?: string;
  readonly actionHtml?: string;
  readonly controlsHtml: string;
  /** Text of the fold that hides the controls. Without it the controls are always visible. */
  readonly foldLabel?: string;
}

/** Render one item that waits for the operator: a lit wall niche, the facts, then the decision. */
export function renderAttentionCard(opts: AttentionCardOptions): string {
  const spec = resolveStateMark(opts.state);
  const body = opts.body !== undefined && opts.body.trim().length > 0 ? `<p class="att-text">${escapeHtml(opts.body)}</p>` : "";
  const note = opts.note !== undefined && opts.note.length > 0 ? `<p class="att-note">${escapeHtml(opts.note)}</p>` : "";
  const action = opts.actionHtml === undefined ? "" : `<div class="att-act">${opts.actionHtml}</div>`;
  const foot =
    opts.foldLabel === undefined
      ? `<div class="att-foot att-foot-open">${opts.controlsHtml}</div>`
      : `<details class="att-foot"><summary>${escapeHtml(opts.foldLabel)}</summary>${opts.controlsHtml}</details>`;
  return `<article class="att tone-${opts.tone}${motionClass(spec)}">
    <div class="att-niche">${renderIcon(spec.icon, 28, "ico")}</div>
    <div class="att-body">
      <div class="att-lead"><span class="sm">${escapeHtml(opts.stateLabel ?? spec.word)}</span><span class="att-sub mono">${escapeHtml(opts.subLabel)}</span></div>
      <h3 class="att-title">${escapeHtml(opts.title)}</h3>
      ${body}${note}
    </div>
    ${action}
    ${foot}
  </article>`;
}

export interface FactRow {
  readonly label: string;
  readonly valueHtml: string;
}

export function renderFactsTable(rows: readonly FactRow[]): string {
  const inner = rows
    .map((r) => `<dt>${escapeHtml(r.label)}</dt><dd>${r.valueHtml}</dd>`)
    .join("");
  return `<dl class="facts">${inner}</dl>`;
}

export function renderEmptyState(icon: GlyphName, sentence: string, nextHtml?: string): string {
  const next = nextHtml === undefined ? "" : `<div>${nextHtml}</div>`;
  return `<div class="empty">${renderIcon(icon, 28, "ico")}<div class="empty-msg">${escapeHtml(sentence)}</div>${next}</div>`;
}

export function renderWorkspaceBadge(ws: WorkspaceRecord): string {
  if (ws.iconKind === "emoji" && ws.iconValue !== null && ws.iconValue.trim().length > 0) {
    return `<span class="ws-badge" aria-hidden="true">${escapeHtml(ws.iconValue)}</span>`;
  }
  if (ws.iconKind === "icon" && ws.iconValue !== null && ws.iconValue.trim().length > 0) {
    return `<span class="ws-badge mono" aria-hidden="true">${escapeHtml(ws.iconValue.slice(0, 2).toUpperCase())}</span>`;
  }
  const initials = ws.displayName.trim().slice(0, 2).toUpperCase() || "WS";
  return `<span class="ws-badge mono" aria-hidden="true">${escapeHtml(initials)}</span>`;
}

export function renderProgressBar(verified: number, total: number): string {
  const safeMax = Math.max(1, total);
  const safeVal = Math.min(safeMax, Math.max(0, verified));
  return `<span class="prog"><progress class="prog-bar" value="${String(safeVal)}" max="${String(safeMax)}" aria-label="${String(verified)} of ${String(total)} checks verified"></progress><span>${String(verified)}/${String(total)}</span></span>`;
}

function renderMdLine(spans: MdLine): string {
  return spans
    .map((span) => {
      if (span.kind === "code") return `<code>${escapeHtml(span.text)}</code>`;
      if (span.kind === "bold") return `<strong>${escapeHtml(span.text)}</strong>`;
      if (span.kind === "italic") return `<em>${escapeHtml(span.text)}</em>`;
      return escapeHtml(span.text);
    })
    .join("");
}

function renderMdBlock(block: MdBlock): string {
  switch (block.kind) {
    case "heading": {
      const level = Math.min(4, Math.max(1, block.level));
      const tag = `h${String(level)}`;
      return `<${tag}>${renderMdLine(block.content)}</${tag}>`;
    }
    case "paragraph":
      return `<p>${block.lines.map(renderMdLine).join("<br>")}</p>`;
    case "code":
      return `<pre><code>${escapeHtml(block.text)}</code></pre>`;
    case "list": {
      const tag = block.ordered ? "ol" : "ul";
      const items = block.items
        .map((line, idx) => {
          const check = block.checks?.[idx] ?? null;
          const prefix =
            check === "done"
              ? `${renderStateMark("verified", "")} `
              : check === "blocked"
                ? `${renderStateMark("blocked", "")} `
                : check === "doing"
                  ? `${renderStateMark("in_progress", "")} `
                  : check === "open"
                    ? `${renderStateMark("checks-open", "")} `
                    : "";
          return `<li>${prefix}${renderMdLine(line)}</li>`;
        })
        .join("");
      return `<${tag}>${items}</${tag}>`;
    }
    case "table": {
      const head = block.head.map((c) => `<th>${renderMdLine(c)}</th>`).join("");
      const body = block.rows
        .map((row) => `<tr>${row.map((c) => `<td>${renderMdLine(c)}</td>`).join("")}</tr>`)
        .join("");
      return `<div class="tbl-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
    }
  }
}

/** Strip leading YAML frontmatter (`--- ... ---`) so rendered milestone/spec prose stays clean. */
function stripLeadingFrontmatter(source: string): string {
  const normalized = source.trimStart();
  if (!normalized.startsWith("---\n") && !normalized.startsWith("---\r\n")) return normalized;
  const endIdx = normalized.indexOf("\n---", 3);
  if (endIdx < 0) return normalized;
  const after = normalized.slice(endIdx + 4);
  if (after.length > 0 && !after.startsWith("\n") && !after.startsWith("\r\n")) return normalized;
  return after.trimStart();
}

/** Render untrusted Markdown strictly from AST blocks (zero raw HTML, zero javascript: links). */
export function renderMarkdown(source: string): string {
  const trimmed = stripLeadingFrontmatter(source).trim();
  if (trimmed.length === 0) return "";
  const blocks = parseMarkdown(trimmed);
  return `<div class="md">${blocks.map(renderMdBlock).join("")}</div>`;
}
