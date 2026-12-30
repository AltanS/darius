/**
 * Live hybrid memory query backend uniting:
 * - Cold S3/local Parquet or NDJSON archives via locked-down DuckDB CLI (`seq <= cold_max_seq`)
 * - Hot Postgres/ControlPlaneStore (`seq > cold_max_seq`)
 *
 * Guarantees zero overlap and zero gaps at the `memory_watermarks.cold_max_seq`
 * boundary, anti-joins quarantined `event_id`s from `event_lineage` across BOTH
 * tiers, and falls back cleanly to the hot store when no cold archive is active.
 */

import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { createS3 } from "../../core/s3.ts";
import { isFiniteNumber, isString, type JsonRecord } from "../contracts/json.ts";
import type { ControlPlaneStore } from "../control-plane/store.ts";
import {
  createDuckDbCliBackend,
  createStoreMemoryBackend,
  type DuckDbSqlBackend,
} from "./duckdb-memory.ts";
import { isDuckDbCliAvailable, type S3EventSinkConfig } from "./event-sink.ts";

export interface ColdArchiveDescriptor {
  readonly sourceGlob: string;
  readonly format: "parquet" | "ndjson";
}

export interface HybridMemoryBackendOptions {
  readonly store: ControlPlaneStore;
  /** Local root directory containing Hive-partitioned `<prefix><workspaceId>/dt=.../*.parquet|*.ndjson`. */
  readonly coldArchiveDir?: string | null;
  /** Object prefix inside coldArchiveDir or S3 bucket (default `darius/events/`). */
  readonly archivePrefix?: string;
  /** Optional S3 event sink config used to sync cold partitions into `coldArchiveDir` on demand. */
  readonly s3Config?: S3EventSinkConfig | null;
  /** Optional custom duckdb binary path (default `duckdb`). */
  readonly duckdbBin?: string;
  /** Optional injected cold backend factory (defaults to live `createDuckDbCliBackend`). */
  readonly createColdBackend?: (opts: {
    readonly workspaceId: string;
    readonly sourceGlob: string;
    readonly format: "parquet" | "ndjson";
  }) => DuckDbSqlBackend;
}

const CANDLE_KINDS: ReadonlySet<string> = new Set([
  "candle.lit",
  "candle.answered",
  "candle.accepted",
  "candle.out",
]);

function walkArchiveFiles(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkArchiveFiles(full, out);
    } else if (entry.isFile() && (entry.name.endsWith(".parquet") || entry.name.endsWith(".ndjson"))) {
      out.push(full);
    }
  }
}

function cleanPrefix(raw: string): string {
  if (raw.length === 0) return "";
  return raw.endsWith("/") ? raw : `${raw}/`;
}

/** Discover cold Parquet or NDJSON partition globs for a single workspace under `rootDir`. */
export function discoverWorkspaceColdArchives(
  rootDir: string,
  prefix: string,
  workspaceId: string,
): readonly ColdArchiveDescriptor[] {
  const wsDir = join(rootDir, cleanPrefix(prefix), workspaceId);
  if (!existsSync(wsDir)) return [];
  const files: string[] = [];
  walkArchiveFiles(wsDir, files);
  if (files.length === 0) return [];

  const descriptors: ColdArchiveDescriptor[] = [];
  if (files.some((f) => f.endsWith(".parquet"))) {
    descriptors.push({ sourceGlob: join(wsDir, "**", "*.parquet"), format: "parquet" });
  }
  if (files.some((f) => f.endsWith(".ndjson"))) {
    descriptors.push({ sourceGlob: join(wsDir, "**", "*.ndjson"), format: "ndjson" });
  }
  return descriptors;
}

async function syncS3WorkspaceArchiveToLocal(
  s3Cfg: S3EventSinkConfig,
  localRootDir: string,
  workspaceId: string,
): Promise<void> {
  const s3 = createS3(
    {
      endpoint: s3Cfg.endpoint,
      bucket: s3Cfg.bucket,
      region: s3Cfg.region,
      path_style: true,
      allow_http: s3Cfg.allowHttp === true,
      sse: s3Cfg.sse !== false,
      credentials: "",
    },
    {
      accessKeyId: s3Cfg.accessKeyId,
      secretAccessKey: s3Cfg.secretAccessKey,
    },
  );
  const wsPrefix = `${cleanPrefix(s3Cfg.prefix)}${workspaceId}/`;
  const listed = await s3.list(wsPrefix);
  for (const item of listed) {
    if (!item.key.endsWith(".parquet") && !item.key.endsWith(".ndjson")) continue;
    const dest = join(localRootDir, item.key);
    if (existsSync(dest)) continue;
    const fetched = await s3.get(item.key);
    if (fetched === null) continue;
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, fetched.body);
  }
}

function extractViewName(validatedSql: string): string {
  const fromMatch = /\bFROM\s+([a-z_][a-z0-9_]*)/iu.exec(validatedSql);
  return (fromMatch?.[1] ?? "").toLowerCase();
}

function sortMergedRows(rows: JsonRecord[], validatedSql: string): void {
  const orderMatch = /\bORDER\s+BY\s+([a-z_][a-z0-9_]*)(?:\s+(ASC|DESC))?/iu.exec(validatedSql);
  if (orderMatch === null) return;
  const col = orderMatch[1] ?? "";
  const dir = (orderMatch[2] ?? "ASC").toUpperCase();
  rows.sort((left, right) => {
    const aVal = left[col];
    const bVal = right[col];
    if (isFiniteNumber(aVal) && isFiniteNumber(bVal)) {
      return dir === "DESC" ? bVal - aVal : aVal - bVal;
    }
    const a = String(aVal ?? "");
    const b = String(bVal ?? "");
    return dir === "DESC" ? b.localeCompare(a) : a.localeCompare(b);
  });
}

function countFromRow(row: JsonRecord | undefined): number {
  if (row === undefined) return 0;
  for (const val of Object.values(row)) {
    if (isFiniteNumber(val)) return val;
  }
  return 0;
}

/**
 * Create a live hybrid memory backend uniting cold DuckDB CLI queries (`seq <= cold_max_seq`)
 * with hot ControlPlaneStore queries (`seq > cold_max_seq`).
 *
 * Falls back cleanly to the hot store whenever no cold archive exists for the workspace,
 * `cold_max_seq` is 0, or the `duckdb` CLI binary is unavailable (unless an explicit
 * `createColdBackend` factory is supplied).
 */
export function createHybridMemoryBackend(opts: HybridMemoryBackendOptions): DuckDbSqlBackend {
  const hotBackend = createStoreMemoryBackend(opts.store);
  const archivePrefix = opts.archivePrefix ?? opts.s3Config?.prefix ?? "darius/events/";
  const duckdbBin = opts.duckdbBin ?? "duckdb";

  return {
    async queryScoped(req): Promise<readonly JsonRecord[]> {
      const quarantinedIds = [
        ...new Set([
          ...opts.store.listQuarantinedEventIds(req.workspaceId),
          ...(req.quarantinedEventIds ?? []),
        ]),
      ];
      const quarantinedSet = new Set(quarantinedIds);

      const watermark = opts.store.getMemoryWatermark(req.workspaceId);
      const coldMaxSeq = watermark?.coldMaxSeq ?? 0;

      const archiveDir = opts.coldArchiveDir ?? null;
      const canRunColdCli = opts.createColdBackend !== undefined || isDuckDbCliAvailable(duckdbBin);

      if (coldMaxSeq > 0 && archiveDir !== null && canRunColdCli) {
        if (opts.s3Config !== undefined && opts.s3Config !== null) {
          await syncS3WorkspaceArchiveToLocal(opts.s3Config, archiveDir, req.workspaceId);
        }
        const archives = discoverWorkspaceColdArchives(archiveDir, archivePrefix, req.workspaceId);
        if (archives.length > 0) {
          const coldRows: JsonRecord[] = [];
          for (const archive of archives) {
            const coldBackend =
              opts.createColdBackend !== undefined
                ? opts.createColdBackend({
                    workspaceId: req.workspaceId,
                    sourceGlob: archive.sourceGlob,
                    format: archive.format,
                  })
                : createDuckDbCliBackend({
                    sourceGlob: archive.sourceGlob,
                    format: archive.format,
                    duckdbBin,
                  });
            const partRows = await coldBackend.queryScoped({
              ...req,
              quarantinedEventIds: quarantinedIds,
              maxSeq: req.maxSeq !== undefined ? Math.min(req.maxSeq, coldMaxSeq) : coldMaxSeq,
            });
            coldRows.push(...partRows);
          }

          const hotRows =
            req.maxSeq !== undefined && req.maxSeq <= coldMaxSeq
              ? []
              : await hotBackend.queryScoped({
                  ...req,
                  quarantinedEventIds: quarantinedIds,
                  minSeq: Math.max(req.minSeq ?? 0, coldMaxSeq),
                });

          // Handle aggregate COUNT(*) queries cleanly across hot + cold partitions.
          if (/^SELECT\s+COUNT\(\*\)/iu.test(req.validatedSql)) {
            const coldTotal = coldRows.reduce((acc, row) => acc + countFromRow(row), 0);
            const hotTotal = countFromRow(hotRows[0]);
            return [{ count: coldTotal + hotTotal }];
          }

          const viewName = extractViewName(req.validatedSql);

          // Reconcile stateful latest-row views where hot events supersede cold state.
          if (viewName === "v_lit_candles") {
            const hotCandleEvents = opts.store
              .listEventsSince(coldMaxSeq, req.workspaceId)
              .filter(
                (ev) =>
                  CANDLE_KINDS.has(ev.kind) &&
                  !quarantinedSet.has(ev.event_id) &&
                  (ev.quarantinedAt ?? ev.quarantined_at ?? null) === null,
              );
            const closedInHot = new Set<string>();
            for (const ev of hotCandleEvents) {
              const key = ev.payload.key;
              const state = ev.payload.state;
              if (isString(key) && state !== "lit") {
                closedInHot.add(key);
              }
            }
            const byKey = new Map<string, JsonRecord>();
            for (const row of coldRows) {
              const key = row.candle_key;
              const evId = row.event_id;
              if (isString(evId) && quarantinedSet.has(evId)) continue;
              if (isString(key) && !closedInHot.has(key)) byKey.set(key, row);
            }
            for (const row of hotRows) {
              const key = row.candle_key;
              const evId = row.event_id;
              if (isString(evId) && quarantinedSet.has(evId)) continue;
              if (isString(key)) byKey.set(key, row);
            }
            const merged = [...byKey.values()];
            sortMergedRows(merged, req.validatedSql);
            return merged.slice(0, req.limit + 1);
          }

          if (viewName === "v_vigil_latest") {
            const bySlug = new Map<string, JsonRecord>();
            for (const row of coldRows) {
              const slug = row.vigil_slug;
              const evId = row.event_id;
              if (isString(evId) && quarantinedSet.has(evId)) continue;
              if (isString(slug)) bySlug.set(slug, row);
            }
            for (const row of hotRows) {
              const slug = row.vigil_slug;
              const evId = row.event_id;
              if (isString(evId) && quarantinedSet.has(evId)) continue;
              if (isString(slug)) bySlug.set(slug, row);
            }
            const merged = [...bySlug.values()];
            sortMergedRows(merged, req.validatedSql);
            return merged.slice(0, req.limit + 1);
          }

          // Event-list views: deduplicate by event_id across cold + hot, enforce quarantine, sort, cap.
          const deduped: JsonRecord[] = [];
          const seenEventIds = new Set<string>();
          for (const row of [...coldRows, ...hotRows]) {
            const evId = row.event_id;
            if (isString(evId)) {
              if (quarantinedSet.has(evId) || seenEventIds.has(evId)) continue;
              seenEventIds.add(evId);
            }
            deduped.push(row);
          }
          sortMergedRows(deduped, req.validatedSql);
          return deduped.slice(0, req.limit + 1);
        }
      }

      // Clean hot-store fallback when no cold archive exists or cold_max_seq is 0.
      return hotBackend.queryScoped({
        ...req,
        quarantinedEventIds: quarantinedIds,
      });
    },
  };
}
