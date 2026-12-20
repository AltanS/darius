/**
 * Control Plane SQL executor seam and idempotent migration runner for `sql/v2/`.
 * Zero runtime dependencies; works under both Node and Bun.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { JsonValue } from "../../core/model.ts";
import { isBoolean, isFiniteNumber, isJsonRecord, isString, parseJsonRecord, type JsonRecord } from "../contracts/json.ts";

export type SqlParam = string | number | boolean | null;

export interface SqlExecutor {
  exec(sql: string): Promise<void>;
  queryRows(sql: string, params?: readonly SqlParam[]): Promise<readonly JsonRecord[]>;
  transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T>;
}

export interface MigrationFile {
  readonly name: string;
  readonly sql: string;
  readonly sha256: string;
}

export interface MigrationReport {
  readonly applied: readonly string[];
  readonly skipped: readonly string[];
}

const MIGRATION_FILE_RE = /^\d{3}_.+\.sql$/u;

/** Strip outer `BEGIN;` / `COMMIT;` wrappers so migrations execute atomically inside one transaction. */
export function stripOuterTransaction(sql: string): string {
  return sql
    .replace(/^\s*(?:--[^\n]*\n|\s)*BEGIN\s*;\s*/iu, "")
    .replace(/\s*COMMIT\s*;\s*(?:--[^\n]*\n|\s)*$/iu, "")
    .trim();
}

/** SHA-256 hex digest of UTF-8 text. */
export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Load numbered PostgreSQL migrations (`NNN_*.sql`) in lexical order from `dir`. */
export function loadMigrationFiles(dir: string): readonly MigrationFile[] {
  const names = readdirSync(dir)
    .filter((name) => MIGRATION_FILE_RE.test(name))
    .toSorted();
  return names.map((name) => {
    const sql = readFileSync(join(dir, name), "utf8");
    return { name, sql, sha256: sha256Hex(sql) };
  });
}

/**
 * Apply pending migrations transactionally, verifying SHA-256 digests of already-applied files.
 * Throws if an applied historical migration changed on disk.
 */
export async function applyMigrations(
  db: SqlExecutor,
  migrations: readonly MigrationFile[],
): Promise<MigrationReport> {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name       TEXT PRIMARY KEY,
      sha256     TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  const existing = await db.queryRows("SELECT name, sha256 FROM schema_migrations ORDER BY name ASC");
  const seen = new Map<string, string>();
  for (const row of existing) {
    if (isString(row.name) && isString(row.sha256)) {
      seen.set(row.name, row.sha256);
    }
  }

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const migration of migrations) {
    const prevDigest = seen.get(migration.name);
    if (prevDigest !== undefined) {
      if (prevDigest !== migration.sha256) {
        throw new Error(
          `migration ${migration.name} digest mismatch (recorded ${prevDigest}, current ${migration.sha256}); never edit an applied migration`,
        );
      }
      skipped.push(migration.name);
      continue;
    }

    await db.transaction(async (tx) => {
      await tx.exec(stripOuterTransaction(migration.sql));
      await tx.queryRows("INSERT INTO schema_migrations (name, sha256) VALUES ($1, $2)", [
        migration.name,
        migration.sha256,
      ]);
    });
    applied.push(migration.name);
  }

  return { applied, skipped };
}

export function sqlLiteral(param: SqlParam): string {
  if (param === null) return "NULL";
  if (isBoolean(param)) return param ? "TRUE" : "FALSE";
  if (isFiniteNumber(param)) return String(param);
  if (param.includes("\0")) {
    throw new Error("SQL string parameter must not contain NUL byte (U+0000)");
  }
  return `'${param.replaceAll("'", "''")}'`;
}

/** Serialize a string array as a safe PostgreSQL `TEXT[]` literal. */
export function sqlTextArray(values: readonly string[]): string {
  if (values.length === 0) return "ARRAY[]::TEXT[]";
  return `ARRAY[${values.map((v) => sqlLiteral(v)).join(", ")}]::TEXT[]`;
}

/** Serialize a JSON value as a safe PostgreSQL `JSONB` literal. */
export function sqlJsonb(value: JsonValue): string {
  return `${sqlLiteral(JSON.stringify(value))}::JSONB`;
}

/** Serialize a hex string as a PostgreSQL `BYTEA` literal using `decode(..., 'hex')`. */
export function sqlByteaHex(hex: string): string {
  if (!/^[0-9a-f]*$/iu.test(hex) || hex.length % 2 !== 0) {
    throw new Error("invalid hex string for BYTEA");
  }
  return `decode(${sqlLiteral(hex)}, 'hex')`;
}

/**
 * Parse a `postgres://` or `postgresql://` URL into `PG*` environment entries so
 * credentials stay out of child process argv (`/proc/<pid>/cmdline`).
 */
export function buildPsqlEnv(
  databaseUrl: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  env.PGCONNECT_TIMEOUT = env.PGCONNECT_TIMEOUT ?? "10";

  const parsed = new URL(databaseUrl);
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(`unsupported database URL protocol: ${parsed.protocol}`);
  }
  if (parsed.hostname.length > 0) env.PGHOST = parsed.hostname;
  if (parsed.port.length > 0) env.PGPORT = parsed.port;
  const dbName = decodeURIComponent(parsed.pathname.replace(/^\//u, ""));
  if (dbName.length > 0) env.PGDATABASE = dbName;
  if (parsed.username.length > 0) env.PGUSER = decodeURIComponent(parsed.username);
  if (parsed.password.length > 0) env.PGPASSWORD = decodeURIComponent(parsed.password);
  const sslMode = parsed.searchParams.get("sslmode");
  if (sslMode !== null && sslMode.length > 0) env.PGSSLMODE = sslMode;
  return env;
}

function interpolateParams(sql: string, params: readonly SqlParam[]): string {
  return sql.replace(/\$(\d+)/gu, (_match, rawIdx: string) => {
    const idx = Number(rawIdx) - 1;
    const value = params[idx];
    if (value === undefined) throw new Error(`missing SQL parameter $${rawIdx}`);
    return sqlLiteral(value);
  });
}

/** Maximum stdout/stderr bytes captured from a single `psql` invocation (128 MiB). */
export const PSQL_MAX_BUFFER_BYTES = 128 * 1024 * 1024;

/** Execute SQL via `psql` over stdin with credentials passed via `PG*` env (never argv). */
export function runPsqlSync(databaseUrl: string, sql: string): string {
  const res = spawnSync("psql", ["-X", "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A"], {
    input: sql,
    encoding: "utf8",
    maxBuffer: PSQL_MAX_BUFFER_BYTES,
    env: buildPsqlEnv(databaseUrl),
  });
  if (res.error !== undefined) throw res.error;
  if (res.status !== 0) {
    throw new Error(`psql exited with code ${String(res.status)}: ${(res.stderr || res.stdout).trim()}`);
  }
  return res.stdout;
}

/** Zero-dependency PostgreSQL executor using `psql` over stdin (no secrets in argv). */
export function createPsqlExecutor(databaseUrl: string): SqlExecutor {
  const executor: SqlExecutor = {
    async exec(sql: string): Promise<void> {
      runPsqlSync(databaseUrl, sql);
    },
    async queryRows(sql: string, params: readonly SqlParam[] = []): Promise<readonly JsonRecord[]> {
      const resolved = params.length === 0 ? sql : interpolateParams(sql, params);
      const wrapped = `SELECT COALESCE(json_agg(t), '[]'::json)::text FROM (${resolved.replace(/;\s*$/u, "")}) t;`;
      const stdout = runPsqlSync(databaseUrl, wrapped).trim();
      if (stdout.length === 0) return [];
      const parsed: JsonValue = JSON.parse(stdout);
      if (!Array.isArray(parsed)) return [];
      const rows: JsonRecord[] = [];
      for (const item of parsed) {
        if (isJsonRecord(item)) rows.push(item);
      }
      return rows;
    },
    async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      const statements: string[] = [];
      const tx: SqlExecutor = {
        async exec(sql: string): Promise<void> {
          statements.push(sql);
        },
        async queryRows(sql: string, params: readonly SqlParam[] = []): Promise<readonly JsonRecord[]> {
          statements.push(params.length === 0 ? sql : interpolateParams(sql, params));
          return [];
        },
        async transaction<U>(nested: (inner: SqlExecutor) => Promise<U>): Promise<U> {
          return nested(tx);
        },
      };
      const result = await fn(tx);
      if (statements.length > 0) {
        runPsqlSync(databaseUrl, `BEGIN;\n${statements.join(";\n")};\nCOMMIT;`);
      }
      return result;
    },
  };
  return executor;
}

export interface FakeMigrationDb {
  readonly db: SqlExecutor;
  readonly executedSql: string[];
}

/** Helper used by tests to build an in-memory fake SqlExecutor for schema_migrations. */
export function createFakeMigrationDb(): FakeMigrationDb {
  const rows: { name: string; sha256: string }[] = [];
  const executedSql: string[] = [];
  const db: SqlExecutor = {
    async exec(sql: string): Promise<void> {
      executedSql.push(sql);
    },
    async queryRows(sql: string, params: readonly SqlParam[] = []): Promise<readonly JsonRecord[]> {
      if (sql.includes("SELECT name, sha256 FROM schema_migrations")) {
        return rows.map((r) => ({ name: r.name, sha256: r.sha256 }));
      }
      if (sql.includes("INSERT INTO schema_migrations")) {
        const name = params[0];
        const digest = params[1];
        if (isString(name) && isString(digest)) {
          rows.push({ name, sha256: digest });
        }
        return [];
      }
      const parsed = parseJsonRecord("{}");
      return parsed.ok ? [parsed.value] : [];
    },
    async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return fn(db);
    },
  };
  return { db, executedSql };
}
