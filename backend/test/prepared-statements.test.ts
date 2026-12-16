import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { db } from "../src/db/client.ts";
import { users } from "../src/db/schema/index.ts";
import { closeFactories } from "./factories.ts";

/**
 * src/db/prepared.ts: every Drizzle query, in a transaction or not, reaches
 * Postgres as a NAMED prepared statement, so RLS is expanded and the query
 * planned once per connection (launch load test 2026-12-02: planning was
 * 72 % of the database's statement time while nothing was prepared).
 *
 * `pg_prepared_statements` lists the statements of the CURRENT connection, so
 * each check runs inside one transaction, which holds one connection.
 */

afterAll(async () => {
  await closeFactories();
});

const MARK = "prepared-statements-test";

describe("Drizzle queries are prepared", () => {
  it("prepares a query-builder SELECT and a raw execute, inside a transaction", async () => {
    const names = await db.transaction(async (tx) => {
      await tx.select({ id: users.id }).from(users).where(sql`${users.id} = ${-1}`);
      await tx.execute(sql`SELECT ${MARK}::text AS mark, ${1}::int AS n`);
      const rows = await tx.execute<{ statement: string }>(
        sql`SELECT statement FROM pg_prepared_statements`,
      );
      return [...rows].map((r) => r.statement);
    });
    expect(names.some((s) => s.includes(`from "users"`))).toBe(true);
    expect(names.some((s) => s.includes("AS mark"))).toBe(true);
  });

  it("prepares inside a nested transaction (savepoint) too", async () => {
    const names = await db.transaction(async (tx) =>
      tx.transaction(async (inner) => {
        await inner.execute(sql`SELECT ${MARK}::text AS nested_mark`);
        const rows = await inner.execute<{ statement: string }>(
          sql`SELECT statement FROM pg_prepared_statements`,
        );
        return [...rows].map((r) => r.statement);
      }),
    );
    expect(names.some((s) => s.includes("AS nested_mark"))).toBe(true);
  });

  it("re-uses the statement: a second call does not prepare it again", async () => {
    const counts = await db.transaction(async (tx) => {
      for (let i = 0; i < 3; i++) await tx.execute(sql`SELECT ${i}::int AS reuse_mark`);
      const rows = await tx.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM pg_prepared_statements WHERE statement LIKE '%reuse_mark%' AND statement NOT LIKE '%pg_prepared_statements%'`,
      );
      return [...rows][0]!.n;
    });
    expect(counts).toBe(1);
  });
});
