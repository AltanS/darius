/**
 * Immutable event log sink and partitioned Parquet/NDJSON flusher.
 * Partitions unflushed events by `(workspace_id, YYYY-MM-DD)` without lossy compression,
 * converts batches to ZSTD Parquet when DuckDB CLI is present (with NDJSON fallback),
 * uploads via an injectable target, and marks flushed rows idempotently.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { ControlPlaneStore, StoredEventRecord } from "../control-plane/store.ts";

export interface EventSinkTarget {
  putObject(opts: {
    readonly key: string;
    readonly bytes: Uint8Array;
    readonly contentType: string;
  }): Promise<void>;
}

export interface FlushPartitionResult {
  readonly workspaceId: string;
  readonly utcDate: string;
  readonly key: string;
  readonly format: "parquet" | "ndjson";
  readonly eventCount: number;
  readonly byteLength: number;
}

export interface FlushReport {
  readonly flushedCount: number;
  readonly partitions: readonly FlushPartitionResult[];
}

export interface FlushOptions {
  readonly target: EventSinkTarget;
  readonly prefix?: string;
  readonly batchLimit?: number;
  readonly convertToParquet?: (ndjsonText: string) => Uint8Array | null;
}

const SAFE_WORKSPACE_RE = /^[A-Za-z0-9._-]{1,64}$/u;

/** Build a deterministic Hive-partitioned object key for one workspace + UTC date batch. */
export function partitionEventKey(opts: {
  readonly prefix: string;
  readonly workspaceId: string;
  readonly utcDate: string;
  readonly firstSeq: number;
  readonly lastSeq: number;
  readonly format: "parquet" | "ndjson";
}): string {
  if (!SAFE_WORKSPACE_RE.test(opts.workspaceId) || opts.workspaceId.includes("..")) {
    throw new Error(`illegal workspaceId for event partition key: ${opts.workspaceId}`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(opts.utcDate)) {
    throw new Error(`utcDate must be YYYY-MM-DD, got: ${opts.utcDate}`);
  }
  const cleanPrefix = opts.prefix.endsWith("/") || opts.prefix.length === 0 ? opts.prefix : `${opts.prefix}/`;
  return `${cleanPrefix}${opts.workspaceId}/dt=${opts.utcDate}/events-${String(opts.firstSeq)}-${String(opts.lastSeq)}.${opts.format}`;
}

/** Serialize immutable events losslessly into NDJSON aligned with `sql/v2/duckdb_views.sql`. */
export function serializeEventsNdjson(events: readonly StoredEventRecord[]): string {
  const lines: string[] = [];
  for (const ev of events) {
    lines.push(
      JSON.stringify({
        event_id: ev.event_id,
        seq: ev.seq,
        workspace_id: ev.workspace_id,
        djinn_id: ev.djinn_id,
        run_id: ev.run_id,
        kind: ev.kind,
        zone: ev.zone,
        source_event_ids: ev.source_event_ids,
        payload_json: JSON.stringify(ev.payload),
        created_at: ev.created_at,
      }),
    );
  }
  return `${lines.join("\n")}\n`;
}

/** Optional converter using `duckdb` CLI to produce ZSTD Parquet bytes; returns null if `duckdb` is absent. */
export function tryConvertNdjsonWithDuckDbCli(ndjsonText: string, duckdbBin: string = "duckdb"): Uint8Array | null {
  const probe = spawnSync(duckdbBin, ["--version"], { stdio: "ignore" });
  if (probe.error !== undefined || probe.status !== 0) return null;

  const tmp = mkdtempSync(join(tmpdir(), "darius-parquet-"));
  try {
    const inPath = join(tmp, "events.ndjson");
    const outPath = join(tmp, "events.parquet");
    writeFileSync(inPath, ndjsonText, "utf8");
    const sql = `COPY (SELECT * FROM read_json_auto('${inPath.replaceAll("'", "''")}')) TO '${outPath.replaceAll("'", "''")}' (FORMAT PARQUET, COMPRESSION ZSTD);`;
    const run = spawnSync(duckdbBin, [":memory:", "-c", sql], { encoding: "utf8" });
    if (run.error !== undefined || run.status !== 0) return null;
    return new Uint8Array(readFileSync(outPath));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Local filesystem `EventSinkTarget` for local mode, backups, and deterministic tests. */
export function createLocalDirSinkTarget(rootDir: string): EventSinkTarget {
  return {
    async putObject(opts): Promise<void> {
      const dest = join(rootDir, opts.key);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, opts.bytes);
    },
  };
}

function utcDateOf(isoTimestamp: string): string {
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) return "1970-01-01";
  return parsed.toISOString().slice(0, 10);
}

/** Partition and flush unflushed store events to the object sink, marking them flushed idempotently. */
export async function flushEventsToSink(store: ControlPlaneStore, opts: FlushOptions): Promise<FlushReport> {
  const prefix = opts.prefix ?? "darius/events/";
  const unflushed = store.listUnflushedEvents(opts.batchLimit ?? 1_000);
  if (unflushed.length === 0) return { flushedCount: 0, partitions: [] };

  const grouped = new Map<string, StoredEventRecord[]>();
  for (const ev of unflushed) {
    const day = utcDateOf(ev.created_at);
    const bucketKey = `${ev.workspace_id}\0${day}`;
    const list = grouped.get(bucketKey);
    if (list === undefined) {
      grouped.set(bucketKey, [ev]);
    } else {
      list.push(ev);
    }
  }

  const partitions: FlushPartitionResult[] = [];
  let flushedCount = 0;

  for (const [bucketKey, batch] of grouped.entries()) {
    const splitAt = bucketKey.indexOf("\0");
    const workspaceId = bucketKey.slice(0, splitAt);
    const utcDate = bucketKey.slice(splitAt + 1);
    const sorted = batch.toSorted((a, b) => a.seq - b.seq);
    const firstSeq = sorted[0]?.seq ?? 0;
    const lastSeq = sorted[sorted.length - 1]?.seq ?? firstSeq;

    const ndjson = serializeEventsNdjson(sorted);
    const parquetBytes = opts.convertToParquet === undefined ? null : opts.convertToParquet(ndjson);
    const format: "parquet" | "ndjson" = parquetBytes !== null ? "parquet" : "ndjson";
    const bytes = parquetBytes ?? new TextEncoder().encode(ndjson);
    const contentType = format === "parquet" ? "application/vnd.apache.parquet" : "application/x-ndjson";

    const key = partitionEventKey({ prefix, workspaceId, utcDate, firstSeq, lastSeq, format });
    await opts.target.putObject({ key, bytes, contentType });

    const marked = store.markEventsFlushed(
      sorted.map((ev) => ev.event_id),
      key,
    );
    flushedCount += marked;
    partitions.push({
      workspaceId,
      utcDate,
      key,
      format,
      eventCount: sorted.length,
      byteLength: bytes.byteLength,
    });
  }

  return { flushedCount, partitions };
}
