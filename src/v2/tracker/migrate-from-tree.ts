/**
 * Lossless, idempotent importer, parity checker, and markdown snapshot exporter
 * for migrating legacy markdown tracker trees into the central ControlPlaneStore.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";

import { capText, milestoneSummary } from "../../web/milestone-summary.ts";
import type {
  ControlPlaneStore,
  MilestoneRecord,
  MilestoneStatus,
  SpecCheckRecord,
  SpecRecord,
  SpecStatus,
  WorklogEntryRecord,
  WorklogThreadRecord,
} from "../control-plane/store.ts";

export interface ImportTrackerTreeOptions {
  readonly treeDir: string;
  readonly workspaceId: string;
  readonly nowIso?: string;
}

export interface TrackerImportReport {
  readonly workspaceId: string;
  readonly activeMilestones: number;
  readonly archivedMilestones: number;
  readonly specs: number;
  readonly specChecks: number;
  readonly worklogThreads: number;
  readonly worklogEntries: number;
}

export interface TrackerParityCounts {
  readonly activeMilestones: number;
  readonly archivedMilestones: number;
  readonly specs: number;
  readonly specChecks: number;
  readonly worklogThreads: number;
}

export interface TrackerParityReport {
  readonly ok: boolean;
  readonly mismatches: readonly string[];
  readonly expected: TrackerParityCounts;
  readonly actual: TrackerParityCounts;
}

interface ParsedFrontmatter {
  readonly fields: ReadonlyMap<string, string>;
  readonly lists: ReadonlyMap<string, readonly string[]>;
  readonly body: string;
}

interface ParsedChecklistItem {
  readonly itemIndex: number;
  readonly description: string;
  readonly checked: boolean;
  readonly command: string;
  readonly expected: string;
  readonly verifiedAt: string | null;
}

const ACTIVE_MILESTONE_RE = /^M(\d+)-(.+)$/u;
const ARCHIVED_MILESTONE_RE = /^M(\d+)-(.+)\.md$/u;
const CHECKLIST_ITEM_RE = /^\s*-\s+\[([ xX])\]\s+(.+)$/u;
const SUB_FIELD_RE = /^\s+-\s+(Command|Expected|Verified):\s*(.+)$/u;
const H1_RE = /^#\s+(.+)$/mu;
const HTML_TAG_RE = /<[a-z!/][^>]*>/iu;

function stripBackticks(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith("`") && trimmed.endsWith("`") && trimmed.length >= 2) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function stripHtmlTags(text: string): string {
  return text.replace(/<[^>]*>/gu, " ").replace(/\s+/gu, " ").trim();
}

/** Unquote a valid single- or double-quoted YAML scalar while leaving plain strings untouched. */
export function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length < 2) return trimmed;
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    const inner = trimmed.slice(1, -1);
    if (inner.replaceAll("''", "").includes("'")) return trimmed;
    return inner.replaceAll("''", "'");
  }
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    const inner = trimmed.slice(1, -1);
    let out = "";
    for (let i = 0; i < inner.length; i += 1) {
      const ch = inner[i] ?? "";
      if (ch === '"') return trimmed;
      if (ch === "\\") {
        if (i + 1 >= inner.length) return trimmed;
        const next = inner[i + 1] ?? "";
        if (next === '"') out += '"';
        else if (next === "\\") out += "\\";
        else if (next === "n") out += "\n";
        else if (next === "r") out += "\r";
        else if (next === "t") out += "\t";
        else if (next === "/") out += "/";
        else out += `\\${next}`;
        i += 1;
        continue;
      }
      out += ch;
    }
    return out;
  }
  return trimmed;
}

function nonEmptyField(frontmatter: ParsedFrontmatter, key: string): string | null {
  const value = frontmatter.fields.get(key);
  return value !== undefined && value.length > 0 ? value : null;
}

function parseFrontmatter(raw: string): ParsedFrontmatter {
  const fields = new Map<string, string>();
  const lists = new Map<string, string[]>();
  const lines = raw.split(/\r?\n/u);
  if (lines[0]?.trim() !== "---") {
    return { fields, lists, body: raw };
  }
  let endIndex = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i]?.trim() === "---") {
      endIndex = i;
      break;
    }
  }
  if (endIndex === -1) {
    return { fields, lists, body: raw };
  }

  let currentListKey: string | null = null;
  for (let i = 1; i < endIndex; i += 1) {
    const line = lines[i] ?? "";
    const listMatch = /^\s+-\s+(.+)$/u.exec(line);
    if (listMatch !== null && currentListKey !== null) {
      const target = lists.get(currentListKey);
      if (target !== undefined) target.push(unquoteYamlScalar(listMatch[1] ?? ""));
      continue;
    }
    const kvMatch = /^([A-Za-z0-9_-]+):\s*(.*)$/u.exec(line);
    if (kvMatch === null) {
      currentListKey = null;
      continue;
    }
    const key = (kvMatch[1] ?? "").trim().toLowerCase();
    const val = (kvMatch[2] ?? "").trim();
    if (val === "") {
      currentListKey = key;
      lists.set(key, []);
    } else if (val === "[]") {
      currentListKey = null;
      lists.set(key, []);
    } else {
      currentListKey = null;
      fields.set(key, unquoteYamlScalar(val));
    }
  }
  const body = lines.slice(endIndex + 1).join("\n");
  return { fields, lists, body };
}

function extractTitle(frontmatter: ParsedFrontmatter, body: string, fallback: string): string {
  const name = frontmatter.fields.get("name");
  if (name !== undefined && name.length > 0) return name;
  const h1 = H1_RE.exec(body);
  if (h1 !== null && (h1[1] ?? "").trim().length > 0) return (h1[1] ?? "").trim();
  return fallback;
}

function extractPlainSummary(frontmatter: ParsedFrontmatter, body: string, fallbackTitle: string): string {
  const fromGoal = frontmatter.fields.get("goal");
  const raw = milestoneSummary(body) ?? (fromGoal !== undefined && fromGoal.length > 0 ? fromGoal : fallbackTitle);
  return capText(stripHtmlTags(raw));
}

function parseChecklistItems(body: string): readonly ParsedChecklistItem[] {
  const lines = body.split(/\r?\n/u);
  const items: ParsedChecklistItem[] = [];
  let inVerification = false;
  let current: {
    itemIndex: number;
    description: string;
    checked: boolean;
    command: string;
    expected: string;
    verifiedAt: string | null;
  } | null = null;

  const flush = (): void => {
    if (current !== null) {
      items.push(current);
      current = null;
    }
  };

  for (const line of lines) {
    if (/^##\s+Verification Checklist\b/iu.test(line)) {
      inVerification = true;
      continue;
    }
    if (inVerification && /^##\s+/u.test(line)) {
      flush();
      inVerification = false;
      continue;
    }
    if (!inVerification) continue;

    const itemMatch = CHECKLIST_ITEM_RE.exec(line);
    if (itemMatch !== null) {
      flush();
      const mark = itemMatch[1] ?? " ";
      current = {
        itemIndex: items.length,
        description: (itemMatch[2] ?? "").trim(),
        checked: mark === "x" || mark === "X",
        command: "",
        expected: "",
        verifiedAt: null,
      };
      continue;
    }

    if (current !== null) {
      const subMatch = SUB_FIELD_RE.exec(line);
      if (subMatch !== null) {
        const key = (subMatch[1] ?? "").toLowerCase();
        const val = stripBackticks(subMatch[2] ?? "");
        if (key === "command") current.command = val;
        if (key === "expected") current.expected = val;
        if (key === "verified") {
          const isoMatch = /\d{4}-\d{2}-\d{2}(?:T[0-9:.+-]+Z?)?/u.exec(val);
          current.verifiedAt = isoMatch !== null ? isoMatch[0] : val;
        }
      }
    }
  }
  flush();
  return items;
}

function toIsoDateOrFallback(raw: string | undefined, fallback: string): string {
  if (raw === undefined || raw.trim().length === 0 || raw.trim().toUpperCase() === "TBD") {
    return fallback;
  }
  const trimmed = raw.trim();
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
  return fallback;
}

function parseOptionalTargetDate(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.toUpperCase() === "TBD") return null;
  return /^\d{4}-\d{2}-\d{2}$/u.test(trimmed) ? trimmed : null;
}

function parseSpecStatus(frontmatter: ParsedFrontmatter, items: readonly ParsedChecklistItem[]): SpecStatus {
  const explicit = frontmatter.fields.get("status");
  if (explicit === "pending" || explicit === "in_progress" || explicit === "blocked" || explicit === "complete" || explicit === "skipped") {
    return explicit;
  }
  if (items.length === 0) return "pending";
  const verifiedCount = items.filter((item) => item.checked).length;
  if (verifiedCount === items.length) return "complete";
  if (verifiedCount > 0) return "in_progress";
  return "pending";
}

function deriveMilestoneStatus(frontmatter: ParsedFrontmatter, specs: readonly SpecRecord[]): MilestoneStatus {
  const explicit = frontmatter.fields.get("status");
  if (
    explicit === "not_started" ||
    explicit === "in_progress" ||
    explicit === "blocked" ||
    explicit === "complete" ||
    explicit === "archived" ||
    explicit === "deferred" ||
    explicit === "closed"
  ) {
    return explicit;
  }
  if (specs.length === 0) return "not_started";
  if (specs.every((s) => s.status === "complete" || s.status === "skipped")) return "complete";
  if (specs.some((s) => s.status === "blocked")) return "blocked";
  if (specs.some((s) => s.status === "complete" || s.status === "in_progress")) return "in_progress";
  return "not_started";
}

function listActiveMilestoneDirs(treeDir: string): readonly string[] {
  if (!existsSync(treeDir)) return [];
  return readdirSync(treeDir)
    .filter((entry) => {
      if (!ACTIVE_MILESTONE_RE.test(entry)) return false;
      const full = join(treeDir, entry);
      return statSync(full).isDirectory();
    })
    .toSorted((a, b) => a.localeCompare(b));
}

function listSpecFilesInDir(dirPath: string): readonly string[] {
  return readdirSync(dirPath)
    .filter((file) => {
      if (!file.endsWith(".md")) return false;
      const lower = file.toLowerCase();
      if (lower === "00-readme.md" || lower === "readme.md" || lower === "00-index.md") return false;
      return statSync(join(dirPath, file)).isFile();
    })
    .toSorted((a, b) => a.localeCompare(b));
}

function listArchivedFiles(treeDir: string): readonly string[] {
  const archiveDir = join(treeDir, "archive");
  if (!existsSync(archiveDir) || !statSync(archiveDir).isDirectory()) return [];
  return readdirSync(archiveDir)
    .filter((file) => ARCHIVED_MILESTONE_RE.test(file) && statSync(join(archiveDir, file)).isFile())
    .toSorted((a, b) => a.localeCompare(b));
}

function listWorklogFiles(treeDir: string): readonly string[] {
  const wlDir = join(treeDir, "worklog");
  if (!existsSync(wlDir) || !statSync(wlDir).isDirectory()) return [];
  return readdirSync(wlDir)
    .filter((file) => file.endsWith(".md") && file.toLowerCase() !== "00-index.md" && statSync(join(wlDir, file)).isFile())
    .toSorted((a, b) => a.localeCompare(b));
}

/** Import active milestones, archived milestones, specs, checks, and worklogs idempotently. */
export function importTrackerTree(store: ControlPlaneStore, opts: ImportTrackerTreeOptions): TrackerImportReport {
  const fallbackNow = opts.nowIso ?? new Date().toISOString();
  let activeMilestones = 0;
  let archivedMilestones = 0;
  let totalSpecs = 0;
  let totalChecks = 0;
  let totalWorklogThreads = 0;
  let totalWorklogEntries = 0;

  const milestoneByDirSlug = new Map<string, MilestoneRecord>();

  for (const dirName of listActiveMilestoneDirs(opts.treeDir)) {
    const match = ACTIVE_MILESTONE_RE.exec(dirName);
    if (match === null) continue;
    const msNumber = Number.parseInt(match[1] ?? "0", 10);
    const dirPath = join(opts.treeDir, dirName);
    const readmePath = existsSync(join(dirPath, "00-README.md"))
      ? join(dirPath, "00-README.md")
      : join(dirPath, "README.md");
    const readmeRaw = existsSync(readmePath) ? readFileSync(readmePath, "utf8") : "";
    const readmeMtime = existsSync(readmePath) ? statSync(readmePath).mtime.toISOString() : fallbackNow;
    const fm = parseFrontmatter(readmeRaw);
    const title = extractTitle(fm, fm.body, dirName);
    const summary = extractPlainSummary(fm, fm.body, title);
    const milestoneId = `ms:${opts.workspaceId}:${dirName}`;

    const specFiles = listSpecFilesInDir(dirPath);
    const importedSpecs: SpecRecord[] = [];
    let latestWorkIso = toIsoDateOrFallback(fm.fields.get("updated") ?? fm.fields.get("started"), readmeMtime);

    for (const specFile of specFiles) {
      const fullSpecPath = join(dirPath, specFile);
      const specRaw = readFileSync(fullSpecPath, "utf8");
      const specMtime = statSync(fullSpecPath).mtime.toISOString();
      const specFm = parseFrontmatter(specRaw);
      const specSlug = basename(specFile, ".md");
      const specId = `sp:${milestoneId}:${specSlug}`;
      const specTitle = extractTitle(specFm, specFm.body, specSlug);
      const items = parseChecklistItems(specFm.body);
      const specStatus = parseSpecStatus(specFm, items);
      const specUpdated = toIsoDateOrFallback(specFm.fields.get("updated"), specMtime);
      if (specUpdated > latestWorkIso) latestWorkIso = specUpdated;

      const deps = specFm.lists.get("depends_on") ?? [];
      const specRecord: SpecRecord = {
        id: specId,
        milestoneId,
        slug: specSlug,
        title: specTitle,
        status: specStatus,
        dependsOn: deps,
        bodyMd: specRaw,
        updatedAt: specUpdated,
      };
      store.upsertSpec(specRecord);
      importedSpecs.push(specRecord);
      totalSpecs += 1;

      for (const item of items) {
        const checkRecord: SpecCheckRecord = {
          id: `chk:${specId}:${String(item.itemIndex)}`,
          specId,
          itemIndex: item.itemIndex,
          description: item.description,
          command: item.command,
          expected: item.expected,
          status: item.checked ? "verified" : "pending",
          verifiedAt: item.checked ? (item.verifiedAt ?? specUpdated) : null,
        };
        store.upsertSpecCheck(checkRecord);
        totalChecks += 1;
      }
    }

    const createdAt = toIsoDateOrFallback(fm.fields.get("started"), readmeMtime);
    const msRecord: MilestoneRecord = {
      id: milestoneId,
      workspaceId: opts.workspaceId,
      number: msNumber,
      slug: dirName,
      title,
      summary,
      status: deriveMilestoneStatus(fm, importedSpecs),
      owner: nonEmptyField(fm, "owner"),
      targetDate: parseOptionalTargetDate(fm.fields.get("target")),
      readmeMd: readmeRaw,
      lastWorkAt: latestWorkIso,
      createdAt,
      updatedAt: latestWorkIso,
    };
    store.upsertMilestone(msRecord);
    milestoneByDirSlug.set(dirName, msRecord);
    activeMilestones += 1;
  }

  for (const archiveFile of listArchivedFiles(opts.treeDir)) {
    const match = ARCHIVED_MILESTONE_RE.exec(archiveFile);
    if (match === null) continue;
    const msNumber = Number.parseInt(match[1] ?? "0", 10);
    const stem = basename(archiveFile, ".md");
    const fullPath = join(opts.treeDir, "archive", archiveFile);
    const raw = readFileSync(fullPath, "utf8");
    const mtime = statSync(fullPath).mtime.toISOString();
    const fm = parseFrontmatter(raw);
    const title = extractTitle(fm, fm.body, stem);
    const summary = extractPlainSummary(fm, fm.body, title);
    const milestoneId = `ms:${opts.workspaceId}:${stem}`;
    const createdAt = toIsoDateOrFallback(fm.fields.get("started"), mtime);
    const completedAt = toIsoDateOrFallback(fm.fields.get("completed") ?? fm.fields.get("archived"), mtime);

    const msRecord: MilestoneRecord = {
      id: milestoneId,
      workspaceId: opts.workspaceId,
      number: msNumber,
      slug: stem,
      title,
      summary,
      status: "archived",
      owner: nonEmptyField(fm, "owner"),
      targetDate: null,
      readmeMd: raw,
      lastWorkAt: completedAt,
      createdAt,
      updatedAt: completedAt,
    };
    store.upsertMilestone(msRecord);
    milestoneByDirSlug.set(stem, msRecord);
    archivedMilestones += 1;
  }

  for (const wlFile of listWorklogFiles(opts.treeDir)) {
    const stem = basename(wlFile, ".md");
    const fullPath = join(opts.treeDir, "worklog", wlFile);
    const raw = readFileSync(fullPath, "utf8");
    const mtime = statSync(fullPath).mtime.toISOString();
    const fm = parseFrontmatter(raw);
    const title = extractTitle(fm, fm.body, `${stem} Worklog`);
    const linkedMs = milestoneByDirSlug.get(stem) ?? store.getMilestone(opts.workspaceId, stem);
    const threadId = `wl:${opts.workspaceId}:${stem}`;

    const thread: WorklogThreadRecord = {
      id: threadId,
      workspaceId: opts.workspaceId,
      milestoneId: linkedMs?.id ?? null,
      specId: null,
      title,
      stage: linkedMs?.status === "archived" || linkedMs?.status === "complete" ? "done" : "open",
      createdAt: mtime,
      updatedAt: mtime,
    };
    store.upsertWorklogThread(thread);
    totalWorklogThreads += 1;

    const entry: WorklogEntryRecord = {
      id: `wle:${threadId}:0`,
      threadId,
      kind: "note",
      body: raw.trim(),
      createdAt: mtime,
    };
    store.appendWorklogEntry(entry);
    totalWorklogEntries += 1;
  }

  return {
    workspaceId: opts.workspaceId,
    activeMilestones,
    archivedMilestones,
    specs: totalSpecs,
    specChecks: totalChecks,
    worklogThreads: totalWorklogThreads,
    worklogEntries: totalWorklogEntries,
  };
}

/** Verify lossless parity between a markdown tracker tree and the imported store state. */
export function verifyTrackerMigrationParity(
  treeDir: string,
  store: ControlPlaneStore,
  workspaceId: string,
): TrackerParityReport {
  const activeDirs = listActiveMilestoneDirs(treeDir);
  const archivedFiles = listArchivedFiles(treeDir);
  const wlFiles = listWorklogFiles(treeDir);

  let expectedSpecs = 0;
  let expectedChecks = 0;
  for (const dirName of activeDirs) {
    const dirPath = join(treeDir, dirName);
    for (const specFile of listSpecFilesInDir(dirPath)) {
      expectedSpecs += 1;
      const raw = readFileSync(join(dirPath, specFile), "utf8");
      const fm = parseFrontmatter(raw);
      expectedChecks += parseChecklistItems(fm.body).length;
    }
  }

  const milestones = store.listMilestones(workspaceId);
  const actualActive = milestones.filter((m) => m.status !== "archived").length;
  const actualArchived = milestones.filter((m) => m.status === "archived").length;

  let actualSpecs = 0;
  let actualChecks = 0;
  for (const ms of milestones) {
    const specs = store.listSpecs(ms.id);
    actualSpecs += specs.length;
    for (const spec of specs) {
      actualChecks += store.listSpecChecks(spec.id).length;
    }
  }
  const actualThreads = store.listWorklogThreads(workspaceId).length;

  const expected: TrackerParityCounts = {
    activeMilestones: activeDirs.length,
    archivedMilestones: archivedFiles.length,
    specs: expectedSpecs,
    specChecks: expectedChecks,
    worklogThreads: wlFiles.length,
  };
  const actual: TrackerParityCounts = {
    activeMilestones: actualActive,
    archivedMilestones: actualArchived,
    specs: actualSpecs,
    specChecks: actualChecks,
    worklogThreads: actualThreads,
  };

  const mismatches: string[] = [];
  if (expected.activeMilestones !== actual.activeMilestones) {
    mismatches.push(`active milestones mismatch: expected ${String(expected.activeMilestones)}, got ${String(actual.activeMilestones)}`);
  }
  if (expected.archivedMilestones !== actual.archivedMilestones) {
    mismatches.push(`archived milestones mismatch: expected ${String(expected.archivedMilestones)}, got ${String(actual.archivedMilestones)}`);
  }
  if (expected.specs !== actual.specs) {
    mismatches.push(`specs mismatch: expected ${String(expected.specs)}, got ${String(actual.specs)}`);
  }
  if (expected.specChecks !== actual.specChecks) {
    mismatches.push(`spec checks mismatch: expected ${String(expected.specChecks)}, got ${String(actual.specChecks)}`);
  }
  if (expected.worklogThreads !== actual.worklogThreads) {
    mismatches.push(`worklog threads mismatch: expected ${String(expected.worklogThreads)}, got ${String(actual.worklogThreads)}`);
  }
  for (const ms of milestones) {
    if (ms.summary.trim().length === 0) {
      mismatches.push(`milestone ${ms.slug} has an empty summary`);
    }
    if (ms.summary.length > 281) {
      mismatches.push(`milestone ${ms.slug} summary exceeds 280 chars`);
    }
    if (HTML_TAG_RE.test(ms.summary)) {
      mismatches.push(`milestone ${ms.slug} summary contains raw HTML tags`);
    }
  }

  return {
    ok: mismatches.length === 0,
    mismatches,
    expected,
    actual,
  };
}

/** Export a deterministic human-readable markdown snapshot of a workspace tracker. */
export function exportTrackerSnapshotMarkdown(store: ControlPlaneStore, workspaceId: string): string {
  const milestones = store.listMilestones(workspaceId).toSorted((a, b) => a.number - b.number || a.slug.localeCompare(b.slug));
  const lines: string[] = [`# Tracker Snapshot (${workspaceId})`, ""];

  for (const ms of milestones) {
    lines.push(`## ${ms.slug}: ${ms.title}`);
    lines.push(`- Status: ${ms.status}`);
    if (ms.owner !== null) lines.push(`- Owner: ${ms.owner}`);
    if (ms.lastWorkAt !== null) lines.push(`- Last work: ${ms.lastWorkAt}`);
    lines.push(`- Summary: ${ms.summary}`);
    const specs = store.listSpecs(ms.id);
    if (specs.length > 0) {
      lines.push("", "### Specs");
      for (const spec of specs) {
        const checks = store.listSpecChecks(spec.id);
        const verified = checks.filter((c) => c.status === "verified").length;
        lines.push(`- ${spec.slug} (${spec.status}, ${String(verified)}/${String(checks.length)} verified): ${spec.title}`);
      }
    }
    lines.push("");
  }

  const threads = store.listWorklogThreads(workspaceId);
  if (threads.length > 0) {
    lines.push("## Worklogs", "");
    for (const thread of threads) {
      const entries = store.listWorklogEntries(thread.id);
      lines.push(`- ${thread.title} (${thread.stage}, ${String(entries.length)} entries)`);
    }
    lines.push("");
  }

  return `${lines.join("\n").trimEnd()}\n`;
}
