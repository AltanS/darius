/**
 * Event purge utility for cold Parquet/NDJSON archives and hot Postgres/store rows.
 *
 * Rewrites affected Hive partitions cleanly without purged event_ids (deleting
 * partitions that become empty) and tombstones hot rows while preserving the
 * permanent payload-free `event_lineage` quarantine tombstone.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

import type { JsonValue } from "../../core/model.ts";
import { createS3 } from "../../core/s3.ts";
import { isFiniteNumber, isJsonRecord, isString } from "../contracts/json.ts";
import type { ControlPlaneStore } from "../control-plane/store.ts";
import { buildStrippedDuckDbEnv } from "./duckdb-memory.ts";
import { isDuckDbCliAvailable, type S3EventSinkConfig } from "./event-sink.ts";

export interface ParquetArchiveStorage {
  listKeys(prefix: string): Promise<readonly string[]>;
  getObject(key: string): Promise<Uint8Array | null>;
  putObject(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  deleteObject(key: string): Promise<void>;
}

export interface ParquetRewriteOutcome {
  readonly changed: boolean;
  readonly remainingRows: number;
  readonly bytes: Uint8Array;
}

export interface PurgeEventsOptions {
  readonly workspaceId: string;
  readonly eventIds: readonly string[];
  readonly store?: ControlPlaneStore;
  readonly storage?: ParquetArchiveStorage;
  readonly archiveDir?: string;
  readonly prefix?: string;
  readonly duckdbBin?: string;
  readonly rewriteParquetBytes?: (
    bytes: Uint8Array,
    purgeIds: ReadonlySet<string>,
  ) => ParquetRewriteOutcome;
  readonly nowIso?: string;
}

export interface PurgeReport {
  readonly workspaceId: string;
  readonly purgedEventIds: readonly string[];
  readonly partitionsScanned: number;
  readonly partitionsRewritten: readonly string[];
  readonly partitionsDeleted: readonly string[];
  readonly hotRowsTombstoned: number;
}

function sqlQuote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function cleanPrefix(raw: string): string {
  if (raw.length === 0) return "";
  return raw.endsWith("/") ? raw : `${raw}/`;
}

function walkFiles(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
}

/** Local filesystem `ParquetArchiveStorage` for local archives and deterministic tests. */
export function createLocalParquetArchiveStorage(rootDir: string): ParquetArchiveStorage {
  return {
    async listKeys(prefix: string): Promise<readonly string[]> {
      const startDir = join(rootDir, prefix);
      const files: string[] = [];
      walkFiles(startDir, files);
      return files
        .map((full) => relative(rootDir, full).replaceAll("\\", "/"))
        .toSorted();
    },
    async getObject(key: string): Promise<Uint8Array | null> {
      const dest = join(rootDir, key);
      if (!existsSync(dest)) return null;
      return new Uint8Array(readFileSync(dest));
    },
    async putObject(key: string, bytes: Uint8Array): Promise<void> {
      const dest = join(rootDir, key);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, bytes);
    },
    async deleteObject(key: string): Promise<void> {
      const dest = join(rootDir, key);
      if (existsSync(dest)) unlinkSync(dest);
    },
  };
}

/** S3-backed `ParquetArchiveStorage` using the zero-dependency SigV4 client (`src/core/s3.ts`). */
export function createS3ParquetArchiveStorage(cfg: S3EventSinkConfig): ParquetArchiveStorage {
  const s3 = createS3(
    {
      endpoint: cfg.endpoint,
      bucket: cfg.bucket,
      region: cfg.region,
      path_style: true,
      allow_http: cfg.allowHttp === true,
      sse: cfg.sse !== false,
      credentials: "",
    },
    {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
  );
  return {
    async listKeys(prefix: string): Promise<readonly string[]> {
      const listed = await s3.list(prefix);
      return listed.map((item) => item.key).toSorted();
    },
    async getObject(key: string): Promise<Uint8Array | null> {
      const res = await s3.get(key);
      return res === null ? null : res.body;
    },
    async putObject(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
      const res = await s3.put(key, bytes, { contentType });
      if ("conflict" in res) {
        throw new Error(`unexpected conflict rewriting partition ${key}`);
      }
    },
    async deleteObject(key: string): Promise<void> {
      await s3.del(key);
    },
  };
}

function rewriteNdjsonBytes(
  bytes: Uint8Array,
  purgeIds: ReadonlySet<string>,
): ParquetRewriteOutcome {
  const text = new TextDecoder().decode(bytes);
  const rawLines = text.split("\n");
  const kept: string[] = [];
  let changed = false;

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) continue;
    try {
      const parsed: JsonValue = JSON.parse(trimmed);
      if (isJsonRecord(parsed) && isString(parsed.event_id) && purgeIds.has(parsed.event_id)) {
        changed = true;
        continue;
      }
    } catch {
      // Keep unparseable lines untouched unless explicitly matched.
    }
    kept.push(trimmed);
  }

  const outBytes = kept.length === 0 ? new Uint8Array(0) : new TextEncoder().encode(`${kept.join("\n")}\n`);
  return { changed, remainingRows: kept.length, bytes: outBytes };
}

function rewriteParquetWithDuckDbCli(
  bytes: Uint8Array,
  purgeIds: ReadonlySet<string>,
  duckdbBin: string,
): ParquetRewriteOutcome {
  if (!isDuckDbCliAvailable(duckdbBin)) {
    throw new Error(`cannot rewrite .parquet partition without '${duckdbBin}' CLI on PATH`);
  }
  const tmp = mkdtempSync(join(tmpdir(), "darius-purge-"));
  try {
    const inPath = join(tmp, "in.parquet");
    const outPath = join(tmp, "out.parquet");
    writeFileSync(inPath, bytes);
    const idList = [...purgeIds].map((id) => sqlQuote(id)).join(", ");
    const countSql = `SELECT COUNT(*)::BIGINT AS total, SUM(CASE WHEN event_id IN (${idList}) THEN 1 ELSE 0 END)::BIGINT AS matched FROM read_parquet(${sqlQuote(inPath)});`;
    const probe = spawnSync(duckdbBin, [":memory:", "-json", "-c", countSql], {
      encoding: "utf8",
      env: { ...buildStrippedDuckDbEnv(), HOME: tmp },
    });
    if (probe.error !== undefined) throw probe.error;
    if (probe.status !== 0) {
      throw new Error(`duckdb purge probe failed: ${(probe.stderr || probe.stdout).trim()}`);
    }
    const parsed: JsonValue = JSON.parse(probe.stdout.trim() || "[]");
    const first = Array.isArray(parsed) && isJsonRecord(parsed[0]) ? parsed[0] : {};
    const total = isFiniteNumber(first.total) ? first.total : Number(first.total ?? 0);
    const matched = isFiniteNumber(first.matched) ? first.matched : Number(first.matched ?? 0);
    if (matched === 0) {
      return { changed: false, remainingRows: total, bytes };
    }
    const remainingRows = Math.max(0, total - matched);
    if (remainingRows === 0) {
      return { changed: true, remainingRows: 0, bytes: new Uint8Array(0) };
    }
    const rewriteSql = `SET memory_limit='256MB'; SET threads=1; COPY (SELECT * FROM read_parquet(${sqlQuote(inPath)}) WHERE event_id NOT IN (${idList})) TO ${sqlQuote(outPath)} (FORMAT PARQUET, COMPRESSION ZSTD);`;
    const rewrite = spawnSync(duckdbBin, [":memory:", "-c", rewriteSql], {
      encoding: "utf8",
      env: { ...buildStrippedDuckDbEnv(), HOME: tmp },
    });
    if (rewrite.error !== undefined) throw rewrite.error;
    if (rewrite.status !== 0) {
      throw new Error(`duckdb purge rewrite failed: ${(rewrite.stderr || rewrite.stdout).trim()}`);
    }
    return {
      changed: true,
      remainingRows,
      bytes: new Uint8Array(readFileSync(outPath)),
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * Purge one or more `eventIds` from affected cold Parquet/NDJSON partitions
 * and tombstone matching hot rows in `store` (preserving payload-free `event_lineage`).
 */
export async function purgeEventsFromParquet(opts: PurgeEventsOptions): Promise<PurgeReport> {
  if (opts.workspaceId.trim().length === 0) {
    throw new Error("workspaceId must be non-empty");
  }
  const uniqueIds = [...new Set(opts.eventIds.map((id) => id.trim()).filter((id) => id.length > 0))];
  if (uniqueIds.length === 0) {
    throw new Error("at least one eventId is required to purge");
  }
  const purgeSet = new Set(uniqueIds);
  const nowIso = opts.nowIso ?? new Date().toISOString();
  const storage =
    opts.storage ?? (opts.archiveDir !== undefined ? createLocalParquetArchiveStorage(opts.archiveDir) : null);
  const duckdbBin = opts.duckdbBin ?? "duckdb";
  const prefix = `${cleanPrefix(opts.prefix ?? "darius/events/")}${opts.workspaceId}/`;

  const partitionsRewritten: string[] = [];
  const partitionsDeleted: string[] = [];
  let partitionsScanned = 0;

  if (storage !== null) {
    const keys = await storage.listKeys(prefix);
    for (const key of keys) {
      const isParquet = key.endsWith(".parquet");
      const isNdjson = key.endsWith(".ndjson");
      if (!isParquet && !isNdjson) continue;
      partitionsScanned += 1;

      const bytes = await storage.getObject(key);
      if (bytes === null) continue;

      const rewritten = isNdjson
        ? rewriteNdjsonBytes(bytes, purgeSet)
        : opts.rewriteParquetBytes !== undefined
          ? opts.rewriteParquetBytes(bytes, purgeSet)
          : rewriteParquetWithDuckDbCli(bytes, purgeSet, duckdbBin);

      if (!rewritten.changed) continue;

      if (rewritten.remainingRows === 0) {
        await storage.deleteObject(key);
        partitionsDeleted.push(key);
      } else {
        const contentType = isParquet ? "application/vnd.apache.parquet" : "application/x-ndjson";
        await storage.putObject(key, rewritten.bytes, contentType);
        partitionsRewritten.push(key);
      }
    }
  }

  let hotRowsTombstoned = 0;
  if (opts.store !== undefined) {
    for (const eventId of uniqueIds) {
      if (opts.store.tombstoneEvent(opts.workspaceId, eventId, nowIso)) {
        hotRowsTombstoned += 1;
      }
    }
  }

  return {
    workspaceId: opts.workspaceId,
    purgedEventIds: uniqueIds,
    partitionsScanned,
    partitionsRewritten,
    partitionsDeleted,
    hotRowsTombstoned,
  };
}
