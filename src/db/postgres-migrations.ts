import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Pool } from "pg";

const migrationDirectory = fileURLToPath(new URL("./migrations/", import.meta.url));
const migrationFilePattern = /^\d{3}_[a-z0-9_]+\.sql$/;
const migrationLockId = 1_897_202_026;

export async function runPostgresMigrations(
  pool: Pool,
  directory = migrationDirectory
): Promise<void> {
  const files = readdirSync(directory)
    .filter((file) => migrationFilePattern.test(file))
    .sort();
  if (files.length === 0) throw new Error(`No PostgreSQL migrations found in ${directory}`);

  const client = await pool.connect();
  try {
    await client.query("CREATE SCHEMA IF NOT EXISTS platform");
    await client.query(`
      CREATE TABLE IF NOT EXISTS platform.schema_migrations (
        version text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    for (const file of files) {
      const version = file.slice(0, file.indexOf("_"));
      await client.query("BEGIN");
      try {
        await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [migrationLockId]);
        const applied = await client.query(
          "SELECT version FROM platform.schema_migrations WHERE version = $1",
          [version]
        );
        if (applied.rowCount) {
          await client.query("COMMIT");
          continue;
        }

        const sql = readFileSync(join(directory, file), "utf8");
        await client.query(sql);
        await client.query("INSERT INTO platform.schema_migrations (version) VALUES ($1)", [version]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
  } finally {
    client.release();
  }
}
