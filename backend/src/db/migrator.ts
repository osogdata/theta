import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readMigrationFiles } from "drizzle-orm/migrator";
import type { Sql, TransactionSql } from "postgres";

/**
 * A migration whose journal tag (its file name without `.sql`) ends in this
 * runs OUTSIDE a transaction, one statement at a time.
 */
export const NO_TX_SUFFIX = ".no-tx";

/**
 * Drizzle's migrator, plus migrations that must not run in a transaction.
 *
 * WHY. Drizzle's `migrate()` runs every pending migration in ONE transaction,
 * and `CREATE INDEX CONCURRENTLY` (or `DROP INDEX CONCURRENTLY`, `ALTER TYPE
 * ... ADD VALUE` before PG 12, `VACUUM`) refuses to run inside one. So every
 * index so far was built plainly, holding the table's write lock for the whole
 * build (0171, 0225 say so in their headers). On a big table that is an outage
 * for every write to it.
 *
 * HOW. The bookkeeping is drizzle's, unchanged: the same
 * `drizzle.__drizzle_migrations` table, the same hash (sha256 of the file),
 * the same rule (apply an entry whose `when` is later than the newest applied
 * one). A database migrated by drizzle's runner continues here and back.
 * Pending migrations run in order:
 *
 *   - a run of ordinary migrations: one transaction, as drizzle does;
 *   - a `*.no-tx.sql` migration: each `--> statement-breakpoint` chunk on its
 *     own, autocommitted, then its bookkeeping row.
 *
 * WRITING A NO-TX MIGRATION.
 *   - ONE statement per chunk. Two statements in one chunk run as an implicit
 *     transaction, and CONCURRENTLY refuses that too.
 *   - IDEMPOTENT. It can fail half way, or succeed and crash before its row is
 *     written; either way the next deploy runs it again from the top. A failed
 *     `CREATE INDEX CONCURRENTLY` leaves an INVALID index behind, which
 *     `IF NOT EXISTS` would then happily skip: drop it first
 *     (`DROP INDEX CONCURRENTLY IF EXISTS`), then create.
 *   - Keep it to what needs it. Nothing in it rolls back.
 */
export async function runMigrations(
  sql: Sql,
  opts: { migrationsFolder?: string; migrationsSchema?: string } = {},
): Promise<{ applied: string[] }> {
  const folder = opts.migrationsFolder ?? "./drizzle";
  const schema = opts.migrationsSchema ?? "drizzle";

  const files = readMigrationFiles({ migrationsFolder: folder });
  const { entries } = JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8")) as {
    entries: { tag: string }[];
  };
  // readMigrationFiles returns the journal's entries in the journal's order.
  const migrations = files.map((m, i) => ({ ...m, tag: entries[i]!.tag }));

  const table = sql`${sql(schema)}.__drizzle_migrations`;
  await sql`CREATE SCHEMA IF NOT EXISTS ${sql(schema)}`;
  await sql`CREATE TABLE IF NOT EXISTS ${table} (
    id SERIAL PRIMARY KEY,
    hash text NOT NULL,
    created_at bigint
  )`;
  const [last] = await sql<{ created_at: string }[]>`
    SELECT created_at FROM ${table} ORDER BY created_at DESC LIMIT 1`;
  const pending = migrations.filter((m) => !last || Number(last.created_at) < m.folderMillis);

  const record = (q: Sql | TransactionSql, m: (typeof pending)[number]) =>
    q`INSERT INTO ${table} (hash, created_at) VALUES (${m.hash}, ${m.folderMillis})`;
  const noTx = (m: (typeof pending)[number]) => m.tag.endsWith(NO_TX_SUFFIX);

  let i = 0;
  while (i < pending.length) {
    const m = pending[i]!;
    if (noTx(m)) {
      // nosemgrep: theta-postgres-unsafe-dynamic -- the text is a migration file from drizzle/, as drizzle's own runner sends it
      for (const stmt of m.sql) await sql.unsafe(stmt);
      await record(sql, m);
      i++;
      continue;
    }
    let j = i;
    while (j < pending.length && !noTx(pending[j]!)) j++;
    const batch = pending.slice(i, j);
    await sql.begin(async (tx) => {
      for (const b of batch) {
        // nosemgrep: theta-postgres-unsafe-dynamic -- the text is a migration file from drizzle/, as drizzle's own runner sends it
        for (const stmt of b.sql) await tx.unsafe(stmt);
        await record(tx, b);
      }
    });
    i = j;
  }
  return { applied: pending.map((m) => m.tag) };
}
