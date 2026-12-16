import { is } from "drizzle-orm";
import { PgTransaction } from "drizzle-orm/pg-core";
import type { Sql } from "postgres";
import type { db } from "./client.ts";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * THE postgres.js CLIENT UNDER A DRIZZLE TRANSACTION: the same connection,
 * inside the same transaction, so whatever runs on it sees the RLS viewer
 * `withViewer` pinned and commits or rolls back with the rest.
 *
 * For the few statements that skip drizzle's query builder: pg-boss's own
 * INSERT (`pgboss-tx.ts`), and the session lookup every request makes
 * (`findSessionUser`), where building and mapping the query cost four times
 * what the statement itself does.
 *
 * Drizzle turns the client's date parsers off when it wraps it (drizzle-orm
 * postgres-js/driver.js), so a `timestamptz` comes back as text here and an
 * `int8` as text too (postgres.js's default). Map them as drizzle would.
 *
 * `session.client` is drizzle's own field, not its API. If an upgrade moves
 * it, this throws before any statement, so the caller's transaction is not
 * aborted, and `test/enqueue-in-tx.test.ts` and
 * `test/find-session-user.test.ts` fail.
 */
export function txSql(tx: Tx): Sql {
  // The pool-level `db` has the same shape and would run outside any transaction.
  if (!is(tx, PgTransaction)) {
    throw new Error("txSql was given something that is not a transaction");
  }
  const client: unknown = (tx as unknown as { session?: { client?: unknown } }).session?.client;
  if (typeof client !== "function" || typeof (client as Partial<Sql>).unsafe !== "function") {
    throw new Error("the transaction's postgres.js client is not where src/db/tx-sql.ts expects it");
  }
  return client as Sql;
}
