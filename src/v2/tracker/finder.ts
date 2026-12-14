/**
 * Fast workspace milestone finder ranking:
 * - "Last worked on" (top 5 by lastWorkAt DESC, nulls last)
 * - "Newest" (top 5 by milestone number DESC)
 * - Instant search matches ranked by exact ID/number -> prefix -> substring -> summary.
 */

import type { MilestoneFinderItem } from "../contracts/api.ts";
import type { MilestoneRecord } from "../control-plane/store.ts";

export interface MilestoneFinderResult {
  readonly query: string;
  readonly total: number;
  readonly lastWorkedOn: readonly MilestoneFinderItem[];
  readonly newest: readonly MilestoneFinderItem[];
  readonly matches: readonly MilestoneFinderItem[];
}

interface ScoredItem {
  readonly item: MilestoneFinderItem;
  readonly score: number;
}

const DEFAULT_SECTION_LIMIT = 5;

/** Project a stored MilestoneRecord to a compact MilestoneFinderItem. */
export function milestoneToFinderItem(record: MilestoneRecord): MilestoneFinderItem {
  return {
    id: record.id,
    number: record.number,
    slug: record.slug,
    title: record.title,
    summary: record.summary,
    status: record.status,
    lastWorkAt: record.lastWorkAt,
    createdAt: record.createdAt,
  };
}

function compareByLastWorkDesc(a: MilestoneFinderItem, b: MilestoneFinderItem): number {
  const aTime = a.lastWorkAt ?? "";
  const bTime = b.lastWorkAt ?? "";
  if (aTime !== bTime) return bTime.localeCompare(aTime);
  if (a.number !== b.number) return b.number - a.number;
  return b.createdAt.localeCompare(a.createdAt);
}

function compareByNewestDesc(a: MilestoneFinderItem, b: MilestoneFinderItem): number {
  if (a.number !== b.number) return b.number - a.number;
  return b.createdAt.localeCompare(a.createdAt);
}

function scoreMatch(item: MilestoneFinderItem, rawQuery: string): number {
  const q = rawQuery.trim().toLowerCase();
  if (q.length === 0) return 1;

  const numStr = String(item.number);
  const mTag = `m${numStr}`;
  const slug = item.slug.toLowerCase();
  const title = item.title.toLowerCase();
  const summary = item.summary.toLowerCase();
  const id = item.id.toLowerCase();

  if (q === id || q === slug || q === mTag || q === numStr) return 100;
  if (slug.startsWith(q) || title.startsWith(q) || `${mTag}-`.startsWith(q)) return 80;
  if (slug.includes(q) || title.includes(q)) return 60;
  if (summary.includes(q)) return 40;

  const tokens = q.split(/\s+/u).filter((t) => t.length > 0);
  if (tokens.length > 1) {
    const haystack = `${mTag} ${slug} ${title} ${summary} ${item.status.toLowerCase()}`;
    if (tokens.every((token) => haystack.includes(token))) return 30;
  }
  return 0;
}

/** Build the Milestone Finder payload for a workspace's milestones and optional search query. */
export function buildMilestoneFinder(
  milestones: readonly MilestoneRecord[],
  query: string = "",
): MilestoneFinderResult {
  const items = milestones.map(milestoneToFinderItem);
  const lastWorkedOn = items.toSorted(compareByLastWorkDesc).slice(0, DEFAULT_SECTION_LIMIT);
  const newest = items.toSorted(compareByNewestDesc).slice(0, DEFAULT_SECTION_LIMIT);

  const trimmed = query.trim();
  if (trimmed.length === 0) {
    return {
      query: "",
      total: items.length,
      lastWorkedOn,
      newest,
      matches: items.toSorted(compareByLastWorkDesc),
    };
  }

  const scored: ScoredItem[] = [];
  for (const item of items) {
    const score = scoreMatch(item, trimmed);
    if (score > 0) scored.push({ item, score });
  }
  const ordered = scored.toSorted((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    return compareByLastWorkDesc(a.item, b.item);
  });

  return {
    query: trimmed,
    total: items.length,
    lastWorkedOn,
    newest,
    matches: ordered.map((entry) => entry.item),
  };
}
