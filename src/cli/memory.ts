/**
 * `darius memory purge --workspace <ws> --event-id <id> [--archive-dir <dir>] [--database-url <url>] [--prefix <prefix>] [--json]`
 *
 * Purges one or more event IDs from cold Parquet/NDJSON archives (rewriting
 * affected Hive partitions without the purged rows) and tombstones matching
 * hot PostgreSQL rows while preserving permanent payload-free `event_lineage`.
 */

import { errorMessage } from "../runtime.ts";
import { runPsqlSync, sqlJsonb, sqlLiteral } from "../v2/control-plane/db.ts";
import {
  createLocalParquetArchiveStorage,
  createS3ParquetArchiveStorage,
  purgeEventsFromParquet,
  type ParquetArchiveStorage,
} from "../v2/memory/purge.ts";
import { UsageError, type Command, type ParsedArgs } from "./registry.ts";

const USAGE = [
  "usage: darius memory purge --workspace <ws> --event-id <id> [--event-id <id> ...] [--archive-dir <dir>] [--database-url <url>] [--prefix <prefix>] [--json]",
  "",
  "Purge event_id(s) from Parquet/NDJSON archives and tombstone hot Postgres rows.",
].join("\n");

function stringFlag(args: ParsedArgs, name: string): string | undefined {
  const val = args.flags[name];
  if (val === undefined || val === false) return undefined;
  if (val === true) throw new UsageError(`--${name} needs a value`);
  return val;
}

function envText(name: string): string | undefined {
  const raw = process.env[name]?.trim();
  return raw === undefined || raw.length === 0 ? undefined : raw;
}

function resolveS3ArchiveStorageFromEnv(): ParquetArchiveStorage | null {
  const bucket = envText("DARIUS_S3_BUCKET");
  const region = envText("DARIUS_S3_REGION");
  const accessKeyId = envText("DARIUS_S3_ACCESS_KEY_ID");
  const secretAccessKey = envText("DARIUS_S3_SECRET_ACCESS_KEY");
  if (bucket === undefined || region === undefined || accessKeyId === undefined || secretAccessKey === undefined) {
    return null;
  }
  const endpoint = envText("DARIUS_S3_ENDPOINT") ?? `https://s3.${region}.amazonaws.com`;
  return createS3ParquetArchiveStorage({
    bucket,
    region,
    endpoint,
    accessKeyId,
    secretAccessKey,
    prefix: envText("DARIUS_S3_EVENTS_PREFIX") ?? "darius/events/",
    flushIntervalMs: 300_000,
    sse: envText("DARIUS_S3_SSE") !== "0",
    allowHttp: envText("DARIUS_S3_ALLOW_HTTP") === "1",
  });
}

function tombstoneEventsInPostgres(
  databaseUrl: string,
  workspaceId: string,
  eventIds: readonly string[],
  nowIso: string,
): number {
  const tombstonePayload = { tombstone: true, purgedAt: nowIso };
  let count = 0;
  for (const eventId of eventIds) {
    const out = runPsqlSync(
      databaseUrl,
      `
        WITH upd AS (
          UPDATE events
          SET payload_json = ${sqlJsonb(tombstonePayload)},
              quarantined_at = COALESCE(quarantined_at, ${sqlLiteral(nowIso)}::TIMESTAMPTZ)
          WHERE workspace_id = ${sqlLiteral(workspaceId)} AND event_id = ${sqlLiteral(eventId)}
          RETURNING event_id
        ),
        lin AS (
          UPDATE event_lineage
          SET quarantined_at = COALESCE(quarantined_at, ${sqlLiteral(nowIso)}::TIMESTAMPTZ)
          WHERE workspace_id = ${sqlLiteral(workspaceId)} AND event_id = ${sqlLiteral(eventId)}
        )
        SELECT COUNT(*)::text FROM upd;
      `,
    ).trim();
    const parsed = Number.parseInt(out, 10);
    if (Number.isFinite(parsed) && parsed > 0) count += parsed;
  }
  return count;
}

export const memoryCommand: Command = {
  name: "memory",
  summary: "Purge event IDs from Parquet/NDJSON memory archives and tombstone hot Postgres rows.",
  usage: "memory purge --workspace <ws> --event-id <id>",
  help: USAGE,
  flags: ["workspace", "event-id", "archive-dir", "database-url", "prefix", "duckdb-bin"],
  async run(args: ParsedArgs): Promise<number> {
    const sub = args.positional[0];
    if (sub !== "purge") {
      throw new UsageError(
        sub === undefined
          ? "memory requires a subcommand: purge"
          : `unknown memory subcommand '${sub}' (expected 'purge')`,
      );
    }

    const workspaceId = stringFlag(args, "workspace")?.trim() ?? "";
    if (workspaceId.length === 0) {
      throw new UsageError("darius memory purge requires --workspace <ws>");
    }

    const repeatedIds = args.repeated["event-id"] ?? [];
    const singleId = stringFlag(args, "event-id");
    const rawIds = repeatedIds.length > 0 ? repeatedIds : singleId !== undefined ? [singleId] : [];
    const eventIds = [...new Set(rawIds.map((id) => id.trim()).filter((id) => id.length > 0))];
    if (eventIds.length === 0) {
      throw new UsageError("darius memory purge requires at least one --event-id <id>");
    }

    const archiveDir = stringFlag(args, "archive-dir") ?? envText("DARIUS_MEMORY_ARCHIVE_DIR");
    const databaseUrl = stringFlag(args, "database-url") ?? envText("DATABASE_URL");
    const prefix = stringFlag(args, "prefix") ?? envText("DARIUS_S3_EVENTS_PREFIX") ?? "darius/events/";
    const duckdbBin = stringFlag(args, "duckdb-bin") ?? "duckdb";

    const storage =
      archiveDir !== undefined
        ? createLocalParquetArchiveStorage(archiveDir)
        : resolveS3ArchiveStorageFromEnv();

    if (storage === null && databaseUrl === undefined) {
      throw new UsageError(
        "darius memory purge needs --archive-dir <dir>, configured S3 env vars, or --database-url / DATABASE_URL",
      );
    }

    try {
      const nowIso = new Date().toISOString();
      const report = await purgeEventsFromParquet({
        workspaceId,
        eventIds,
        storage: storage ?? undefined,
        prefix,
        duckdbBin,
        nowIso,
      });

      let pgTombstoned = 0;
      if (databaseUrl !== undefined) {
        pgTombstoned = tombstoneEventsInPostgres(databaseUrl, workspaceId, eventIds, nowIso);
      }

      const output = {
        ok: true,
        workspaceId: report.workspaceId,
        purgedEventIds: report.purgedEventIds,
        partitionsScanned: report.partitionsScanned,
        partitionsRewritten: report.partitionsRewritten,
        partitionsDeleted: report.partitionsDeleted,
        hotRowsTombstoned: report.hotRowsTombstoned + pgTombstoned,
      };

      if (args.json) {
        process.stdout.write(`${JSON.stringify(output)}\n`);
      } else {
        process.stdout.write(
          `Purged ${String(output.purgedEventIds.length)} event(s) in workspace '${output.workspaceId}': ` +
            `${String(output.partitionsRewritten.length)} partition(s) rewritten, ` +
            `${String(output.partitionsDeleted.length)} deleted, ` +
            `${String(output.hotRowsTombstoned)} hot row(s) tombstoned.\n`,
        );
      }
      return 0;
    } catch (cause) {
      const message = errorMessage(cause);
      if (args.json) {
        process.stdout.write(`${JSON.stringify({ ok: false, error: message, code: 1 })}\n`);
      } else {
        process.stderr.write(`darius memory purge failed: ${message}\n`);
      }
      return 1;
    }
  },
};
