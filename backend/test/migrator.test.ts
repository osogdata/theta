import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../src/db/migrator.ts";

/**
 * src/db/migrator.ts: drizzle's bookkeeping, plus `*.no-tx.sql` migrations run
 * outside a transaction so an index can be built CONCURRENTLY. Each test
 * writes its own migrations folder and keeps its bookkeeping and tables in
 * schemas of its own, away from the suite's `drizzle` and `public`.
 */
const admin = postgres(process.env.DATABASE_ADMIN_URL!, { max: 1, prepare: false, onnotice: () => {} });
const BOOK = "migrator_test_book";
const DATA = "migrator_test_data";
let folder: string;

function writeFolder(migrations: { tag: string; sql: string }[]): void {
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(join(folder, "meta"), { recursive: true });
  const entries = migrations.map((m, i) => ({
    idx: i,
    version: "7",
    when: 1_700_000_000_000 + i * 1000,
    tag: m.tag,
    breakpoints: true,
  }));
  writeFileSync(join(folder, "meta", "_journal.json"), JSON.stringify({ version: "7", dialect: "postgresql", entries }));
  for (const m of migrations) writeFileSync(join(folder, `${m.tag}.sql`), m.sql);
}

const TABLE = {
  tag: "0000_table",
  sql: `CREATE TABLE ${DATA}.t (id int, k text);\n--> statement-breakpoint\nINSERT INTO ${DATA}.t VALUES (1, 'a');`,
};
const INDEX = {
  tag: "0001_index.no-tx",
  sql:
    `DROP INDEX CONCURRENTLY IF EXISTS ${DATA}.t_k_idx;\n--> statement-breakpoint\n` +
    `CREATE INDEX CONCURRENTLY t_k_idx ON ${DATA}.t (k);`,
};
const COLUMN = { tag: "0002_column", sql: `ALTER TABLE ${DATA}.t ADD COLUMN extra int;` };

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "migrator-test-"));
  await admin.unsafe(`DROP SCHEMA IF EXISTS ${BOOK} CASCADE; DROP SCHEMA IF EXISTS ${DATA} CASCADE; CREATE SCHEMA ${DATA}`);
});

afterAll(async () => {
  await admin.unsafe(`DROP SCHEMA IF EXISTS ${BOOK} CASCADE; DROP SCHEMA IF EXISTS ${DATA} CASCADE`);
  await admin.end();
});

const opts = () => ({ migrationsFolder: folder, migrationsSchema: BOOK });
const booked = async () =>
  (await admin.unsafe(`SELECT created_at FROM ${BOOK}.__drizzle_migrations ORDER BY created_at`)).length;

describe("runMigrations", () => {
  it("builds a .no-tx migration's index CONCURRENTLY, between ordinary ones, and books all three", async () => {
    writeFolder([TABLE, INDEX, COLUMN]);
    // Inside a transaction CREATE INDEX CONCURRENTLY throws, so getting here
    // at all says the no-tx migration ran outside one.
    expect((await runMigrations(admin, opts())).applied).toEqual([TABLE.tag, INDEX.tag, COLUMN.tag]);

    const [ix] = await admin`
      SELECT i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE c.relname = 't_k_idx'`;
    expect(ix?.indisvalid).toBe(true);
    expect(await booked()).toBe(3);

    expect((await runMigrations(admin, opts())).applied).toEqual([]);
    expect(await booked()).toBe(3);
  });

  it("picks up where drizzle's own migrator stopped, with the same bookkeeping", async () => {
    writeFolder([TABLE]);
    await migrate(drizzle(admin), opts());
    writeFolder([TABLE, INDEX, COLUMN]);
    expect((await runMigrations(admin, opts())).applied).toEqual([INDEX.tag, COLUMN.tag]);
    expect(await booked()).toBe(3);
  });

  it("rolls back an ordinary migration that fails, and books nothing for it", async () => {
    writeFolder([TABLE, { tag: "0001_broken", sql: `INSERT INTO ${DATA}.t VALUES (2, 'b');\n--> statement-breakpoint\nSELECT 1/0;` }]);
    await expect(runMigrations(admin, opts())).rejects.toThrow(/division by zero/);
    // TABLE and the broken one shared a transaction: neither landed.
    expect(await booked()).toBe(0);
    const [t] = await admin`SELECT to_regclass(${`${DATA}.t`}) AS t`;
    expect(t?.t).toBeNull();
  });
});
