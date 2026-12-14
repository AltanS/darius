import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MemoryControlPlaneStore } from "../src/v2/control-plane/store.ts";
import {
  createLocalDirSinkTarget,
  flushEventsToSink,
  partitionEventKey,
  serializeEventsNdjson,
} from "../src/v2/memory/event-sink.ts";

test("partitionEventKey formats Hive partitions and rejects path traversal", () => {
  assert.equal(
    partitionEventKey({
      prefix: "darius/events/",
      workspaceId: "demo-ws",
      utcDate: "2026-12-14",
      firstSeq: 1,
      lastSeq: 5,
      format: "parquet",
    }),
    "darius/events/demo-ws/dt=2026-12-14/events-1-5.parquet",
  );
  assert.throws(() =>
    partitionEventKey({
      prefix: "darius/events/",
      workspaceId: "../escape",
      utcDate: "2026-12-14",
      firstSeq: 1,
      lastSeq: 1,
      format: "ndjson",
    }),
  );
});

test("flushEventsToSink partitions by workspace + UTC date, preserves lossless rows, and is idempotent", async () => {
  const dir = mkdtempSync(join(tmpdir(), "darius-v2-sink-"));
  try {
    const store = new MemoryControlPlaneStore();
    store.appendEvent({
      workspaceId: "ws_a",
      djinnId: "dj_a",
      runId: "r1",
      kind: "finding.recorded",
      zone: "untrusted",
      isHumanOperator: false,
      sourceEventIds: [],
      payload: { key: "k1", severity: "medium", summary: "Cache hit dropped" },
      createdAt: "2026-12-13T22:00:00Z",
    });
    store.appendEvent({
      workspaceId: "ws_a",
      djinnId: "dj_a",
      runId: null,
      kind: "operator.ruling",
      zone: "trusted",
      isHumanOperator: true,
      sourceEventIds: ["ev_prev"],
      payload: { key: "k1", decision: "keep", note: "Keep cache TTL at 5m." },
      createdAt: "2026-12-14T08:00:00Z",
    });
    store.appendEvent({
      workspaceId: "ws_b",
      djinnId: "dj_b",
      runId: null,
      kind: "vigil.checked",
      zone: "untrusted",
      isHumanOperator: false,
      sourceEventIds: [],
      payload: { vigil_slug: "daily", outcome: "pass", detail: "ok" },
      createdAt: "2026-12-14T09:00:00Z",
    });

    const target = createLocalDirSinkTarget(dir);
    const report = await flushEventsToSink(store, { target });
    assert.equal(report.flushedCount, 3);
    assert.equal(report.partitions.length, 3);

    for (const part of report.partitions) {
      const fullPath = join(dir, part.key);
      assert.equal(existsSync(fullPath), true);
      const raw = readFileSync(fullPath, "utf8").trim();
      assert.match(raw, /"workspace_id":"/);
    }

    // Re-running flush is idempotent (0 new objects, 0 events).
    const second = await flushEventsToSink(store, { target });
    assert.equal(second.flushedCount, 0);
    assert.equal(second.partitions.length, 0);

    // Optional Parquet converter produces `.parquet` keys.
    const ev4 = store.appendEvent({
      workspaceId: "ws_a",
      djinnId: "dj_a",
      runId: null,
      kind: "finding.recorded",
      zone: "untrusted",
      isHumanOperator: false,
      sourceEventIds: [],
      payload: { key: "k2", severity: "low", summary: "Minor drift" },
      createdAt: "2026-12-14T10:00:00Z",
    });
    assert.match(serializeEventsNdjson([ev4]), /"source_event_ids":\[\]/);
    const pqReport = await flushEventsToSink(store, {
      target,
      convertToParquet: () => new Uint8Array([0x50, 0x41, 0x52, 0x31]),
    });
    assert.equal(pqReport.partitions[0]?.format, "parquet");
    assert.match(pqReport.partitions[0]?.key ?? "", /\.parquet$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
