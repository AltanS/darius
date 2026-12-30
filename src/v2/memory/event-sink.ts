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

import { createS3 } from "../../core/s3.ts";
import { errorMessage } from "../../runtime.ts";
import type { ControlPlaneStore, StoredEventRecord } from "../control-plane/store.ts";

export interface S3EventSinkConfig {
  readonly bucket: string;
  readonly region: string;
  readonly endpoint: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly prefix: string;
  readonly flushIntervalMs: number;
  readonly sse?: boolean;
  readonly allowHttp?: boolean;
}

export interface EventSinkStatus {
  readonly configured: boolean;
  readonly bucket: string | null;
  readonly region: string | null;
  readonly endpoint: string | null;
  readonly prefix: string;
  readonly flushIntervalMs: number | null;
  readonly duckdbAvailable: boolean;
  readonly unflushedCount: number;
  readonly lastFlushAt: string | null;
  readonly lastFlushedCount: number;
  readonly lastFormat: "parquet" | "ndjson" | null;
  readonly lastError: string | null;
}

export interface EventSinkController {
  flush(): Promise<FlushReport>;
  status(): EventSinkStatus;
}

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
    const originTrust =
      ev.originTrust ?? ev.origin_trust ?? (ev.zone === "trusted" ? "human_verified" : "external_untrusted");
    lines.push(
      JSON.stringify({
        event_id: ev.event_id,
        seq: ev.seq,
        workspace_id: ev.workspace_id,
        djinn_id: ev.djinn_id,
        run_id: ev.run_id,
        kind: ev.kind,
        zone: ev.zone,
        trust_label: ev.trust_label ?? ev.zone,
        origin_trust: originTrust,
        parent_event_ids: ev.parentEventIds ?? ev.parent_event_ids ?? ev.source_event_ids,
        source_event_ids: ev.source_event_ids,
        payload_json: JSON.stringify(ev.payload),
        created_at: ev.created_at,
      }),
    );
  }
  return `${lines.join("\n")}\n`;
}

let cachedDefaultDuckDbAvailable: boolean | null = null;

/** Probe whether the `duckdb` CLI binary is executable on PATH (cached for default binary). */
export function isDuckDbCliAvailable(duckdbBin: string = "duckdb"): boolean {
  if (duckdbBin === "duckdb" && cachedDefaultDuckDbAvailable !== null) {
    return cachedDefaultDuckDbAvailable;
  }
  const probe = spawnSync(duckdbBin, ["--version"], {
    stdio: "ignore",
    env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin" },
  });
  const ok = probe.error === undefined && probe.status === 0;
  if (duckdbBin === "duckdb") cachedDefaultDuckDbAvailable = ok;
  return ok;
}

/** Optional converter using `duckdb` CLI to produce ZSTD Parquet bytes; returns null if `duckdb` is absent. */
export function tryConvertNdjsonWithDuckDbCli(ndjsonText: string, duckdbBin: string = "duckdb"): Uint8Array | null {
  if (!isDuckDbCliAvailable(duckdbBin)) return null;

  const tmp = mkdtempSync(join(tmpdir(), "darius-parquet-"));
  try {
    const inPath = join(tmp, "events.ndjson");
    const outPath = join(tmp, "events.parquet");
    writeFileSync(inPath, ndjsonText, "utf8");
    const sql = `SET memory_limit='256MB'; SET threads=1; COPY (SELECT * FROM read_json_auto('${inPath.replaceAll("'", "''")}')) TO '${outPath.replaceAll("'", "''")}' (FORMAT PARQUET, COMPRESSION ZSTD);`;
    const run = spawnSync(duckdbBin, [":memory:", "-c", sql], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
        HOME: tmp,
      },
    });
    if (run.error !== undefined || run.status !== 0) return null;
    return new Uint8Array(readFileSync(outPath));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** S3-backed `EventSinkTarget` using the zero-dependency SigV4 client (`src/core/s3.ts`). */
export function createS3EventSinkTarget(cfg: S3EventSinkConfig): EventSinkTarget {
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
    async putObject(opts): Promise<void> {
      const res = await s3.put(opts.key, opts.bytes, { contentType: opts.contentType });
      if ("conflict" in res) {
        throw new Error(`unexpected conflict uploading event partition ${opts.key}`);
      }
    },
  };
}

export interface EventSinkControllerOptions {
  readonly store: ControlPlaneStore;
  readonly target: EventSinkTarget;
  readonly bucket: string | null;
  readonly region: string | null;
  readonly endpoint: string | null;
  readonly prefix?: string;
  readonly flushIntervalMs?: number | null;
  readonly batchLimit?: number;
  readonly convertToParquet?: (ndjsonText: string) => Uint8Array | null;
  readonly duckdbAvailable?: boolean;
}

/**
 * Create an in-flight-locked controller that flushes unflushed events to an
 * `EventSinkTarget` and tracks live status for operators and HTTP/MCP routes.
 */
export function createEventSinkController(opts: EventSinkControllerOptions): EventSinkController {
  const prefix = opts.prefix ?? "darius/events/";
  const duckdbAvailable = opts.duckdbAvailable ?? isDuckDbCliAvailable();
  const convert =
    opts.convertToParquet ??
    (duckdbAvailable ? (ndjsonText: string) => tryConvertNdjsonWithDuckDbCli(ndjsonText) : undefined);

  let inFlight: Promise<FlushReport> | null = null;
  let lastFlushAt: string | null = null;
  let lastFlushedCount = 0;
  let lastFormat: "parquet" | "ndjson" | null = null;
  let lastError: string | null = null;

  async function runFlush(): Promise<FlushReport> {
    const batchLimit = opts.batchLimit ?? 250;
    const maxBatches = 8;
    const allPartitions: FlushPartitionResult[] = [];
    let totalFlushed = 0;
    try {
      for (let pass = 0; pass < maxBatches; pass += 1) {
        const report = await flushEventsToSink(opts.store, {
          target: opts.target,
          prefix,
          batchLimit,
          convertToParquet: convert,
        });
        totalFlushed += report.flushedCount;
        allPartitions.push(...report.partitions);
        if (report.flushedCount < batchLimit) break;
      }
      lastFlushAt = new Date().toISOString();
      lastFlushedCount = totalFlushed;
      const firstPart = allPartitions[0];
      if (firstPart !== undefined) {
        lastFormat = firstPart.format;
      }
      lastError = null;
      return { flushedCount: totalFlushed, partitions: allPartitions };
    } catch (cause) {
      lastError = errorMessage(cause);
      throw cause;
    }
  }

  return {
    async flush(): Promise<FlushReport> {
      if (inFlight !== null) return await inFlight;
      const run = runFlush();
      inFlight = run;
      try {
        return await run;
      } finally {
        if (inFlight === run) inFlight = null;
      }
    },
    status(): EventSinkStatus {
      return {
        configured: true,
        bucket: opts.bucket,
        region: opts.region,
        endpoint: opts.endpoint,
        prefix,
        flushIntervalMs: opts.flushIntervalMs ?? null,
        duckdbAvailable,
        unflushedCount: opts.store.listUnflushedEvents(1_000).length,
        lastFlushAt,
        lastFlushedCount,
        lastFormat,
        lastError,
      };
    },
  };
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
  const unflushed = store.listUnflushedEvents(opts.batchLimit ?? 250);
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
  const touchedWorkspaces = new Set<string>();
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
    touchedWorkspaces.add(workspaceId);
    partitions.push({
      workspaceId,
      utcDate,
      key,
      format,
      eventCount: sorted.length,
      byteLength: bytes.byteLength,
    });
  }

  // Advance atomic hot/cold watermark per flushed workspace strictly to the contiguous flushed seq prefix.
  const nowIso = new Date().toISOString();
  for (const workspaceId of touchedWorkspaces) {
    const wsEvents = store.listEventsSince(0, workspaceId).toSorted((a, b) => a.seq - b.seq);
    let contiguousFlushedMaxSeq = 0;
    for (const ev of wsEvents) {
      if (ev.flushedParquetKey === null) break;
      contiguousFlushedMaxSeq = ev.seq;
    }
    if (contiguousFlushedMaxSeq > 0) {
      store.advanceMemoryWatermark(workspaceId, contiguousFlushedMaxSeq, nowIso);
    }
  }

  return { flushedCount, partitions };
}
