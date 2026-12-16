import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema/index.ts";
import { preparing } from "./prepared.ts";
import { databaseSsl } from "./tls.ts";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set (see backend/.env.example)`);
  return value;
}

const transactionPooling = process.env.DATABASE_TRANSACTION_POOLING === "1";

/**
 * Drizzle's queries as named prepared statements (src/db/prepared.ts): RLS
 * is expanded and the query planned once per connection, not once per call.
 * On unless DATABASE_PREPARE=0, and never behind a transaction pooler.
 */
const prepareAll = !transactionPooling && process.env.DATABASE_PREPARE !== "0";
const forDrizzle = <T extends postgres.Sql>(client: T): T => (prepareAll ? preparing(client) : client);

/** Verified TLS to Postgres when DATABASE_CA_FILE is set (src/db/tls.ts). */
const ssl = databaseSsl();

/**
 * The APPLICATION connection. This role is not the table owner and does not
 * hold BYPASSRLS, so every policy in drizzle/0001_rls.sql applies to it.
 *
 * `prepare: false` when running behind PgBouncer in transaction pooling mode:
 * a prepared statement does not survive being handed a different backend, and
 * neither does a `SET` outside a transaction — which is precisely why the
 * viewer is set with `set_config(..., true)` INSIDE the transaction.
 */
const appSql = postgres(required("DATABASE_URL"), {
  max: Number(process.env.DATABASE_POOL_MAX ?? 10),
  prepare: !transactionPooling,
  /**
   * JIT OFF, ON THE REQUEST PATH ONLY.
   *
   * Postgres JIT-compiles a statement whose ESTIMATED cost clears
   * `jit_above_cost` (100,000 by default), and the estimates in this schema are
   * not a guide to real work: every visibility predicate calls an RLS function
   * (`app_can_see_group_content` and friends, drizzle/0001), each costed at the
   * planner's default 100 per call. Multiply that by a table scan's row
   * estimate and an ordinary read clears the threshold on arithmetic alone.
   *
   * Measured on stage: `groupFeedFingerprint` for a group with ZERO posts,
   * touching 1,569 buffers and returning one row, spent 158 ms of its 182 ms
   * emitting 469 JIT functions (estimated cost 314,500). That is a fixed tax,
   * independent of how much data there is, on a statement the client polls once
   * a second.
   *
   * Nothing this connection runs is an analytical query that could win the
   * compile back — it serves HTTP reads and writes, and the longest of them is
   * milliseconds of index scans. The ADMIN connection below is left alone: a
   * batch job or a migration backfill is exactly the shape JIT is for.
   */
  connection: { jit: "off" },
  ssl,
});

/**
 * NO `schema` HERE, ON PURPOSE. Passing it only buys the relational API
 * (`db.query.x.findMany`), which nothing in src/ uses, and in exchange every
 * transaction and every query builder carries the whole relational config
 * (about 120 tables). The perf review (2026-12-03) measured that as a real
 * share of the per-request CPU on the polling path. Every repository builds
 * its queries from the table objects, which need no registry. If you want
 * the relational API back, measure first.
 */
export const db = drizzle(forDrizzle(appSql), { casing: "snake_case" });

/**
 * THE READ POOL — a streaming replica, for the handler bodies of GET and HEAD
 * requests (src/data/context.ts `withReplicaData`, wired in
 * src/auth/plugin.ts). Unset `DATABASE_READ_URL` and there is none: every
 * request runs on the primary, exactly as before.
 *
 * Why: the 2026-12-01 launch load test saturated the primary's CPU on reads
 * (polls, feeds, comment trees) while the replica CNPG keeps beside it sat
 * idle. Postgres scales writes on one primary only; reads scale by replicas.
 *
 * `default_transaction_read_only`: a replica refuses writes anyway (SQLSTATE
 * 25006); saying so here makes the pool refuse them the same way wherever it
 * points — which is what lets the test suite run every GET through this path
 * against an ordinary database (vitest.config.ts) and prove that a GET which
 * writes falls back to the primary instead of failing.
 *
 * Same role, same RLS, same TLS and JIT setting as the primary pool above.
 */
const readUrl = process.env.DATABASE_READ_URL;
const readSql = readUrl
  ? postgres(readUrl, {
      max: Number(process.env.DATABASE_READ_POOL_MAX ?? process.env.DATABASE_POOL_MAX ?? 10),
      prepare: !transactionPooling,
      connection: { jit: "off", default_transaction_read_only: true },
      ssl,
    })
  : null;

export const readDb = readSql
  ? drizzle(forDrizzle(readSql), { casing: "snake_case" })
  : null;

/**
 * The ADMIN connection: table owner, BYPASSRLS. For migrations, pg-boss and
 * offline jobs ONLY. Never give this to a request handler — nothing it reads
 * is filtered.
 */
export function adminClient() {
  const sqlClient = postgres(
    process.env.DATABASE_ADMIN_URL ?? required("DATABASE_URL"),
    { max: 2, prepare: false, ssl },
  );
  return { sql: sqlClient, db: drizzle(sqlClient, { casing: "snake_case" }) };
}

export { appSql, readSql };
export { schema };
