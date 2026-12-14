/**
 * One-shot PostgreSQL migration entrypoint for Bay `release = "bun src/v2/migrate.ts"`.
 * Exits non-zero on failure so Bay keeps the previous container serving.
 */

import { join } from "node:path";

import { errorMessage } from "../runtime.ts";
import { applyMigrations, createPsqlExecutor, loadMigrationFiles } from "./control-plane/db.ts";

export async function runMigrateCli(): Promise<number> {
  const databaseUrl = process.env.DATABASE_URL;
  if (databaseUrl === undefined || databaseUrl.trim().length === 0) {
    console.error("darius migrate: DATABASE_URL is required");
    return 1;
  }
  const sqlDir = join(import.meta.dirname, "..", "..", "sql", "v2");
  try {
    const files = loadMigrationFiles(sqlDir);
    const db = createPsqlExecutor(databaseUrl);
    const report = await applyMigrations(db, files);
    console.log(
      `darius migrate: applied ${String(report.applied.length)} migration(s), skipped ${String(report.skipped.length)}`,
    );
    return 0;
  } catch (cause) {
    console.error(`darius migrate: ${errorMessage(cause)}`);
    return 1;
  }
}

if (import.meta.main) {
  const code = await runMigrateCli();
  process.exit(code);
}
