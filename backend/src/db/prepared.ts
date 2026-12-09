import type { Sql } from "postgres";

/**
 * EVERY DRIZZLE QUERY AS A NAMED PREPARED STATEMENT.
 *
 * Drizzle's postgres-js driver prepares a statement only when the query is
 * given a NAME (`.prepare("name")`, drizzle-orm postgres-js/session.js:
 * `prepare: name !== undefined`); everything else, `ctx.tx.execute(sql...)`
 * included, goes through postgres.js `unsafe()`, which defaults to
 * `prepare: false`. So no query this service sends was ever prepared, and
 * `prepare: !transactionPooling` in src/db/client.ts never reached Drizzle.
 *
 * WHY IT MATTERS: an unnamed statement is parsed, REWRITTEN and planned on
 * every call, and the rewrite is where Postgres expands the RLS policies into
 * the query (drizzle/0001 onward). Measured in the launch load test on
 * 2026-12-02 (pg_stat_statements with track_planning, 1,000 users): planning
 * was 72 % of the statement time on every instance, 10-20 ms of planning
 * against 0.4-1.6 ms of execution for the hot reads, and `plans` equalled
 * `calls`. Named, a statement is parsed and rewritten once per connection,
 * and Postgres's `plan_cache_mode = auto` moves it to a cached generic plan
 * after five executions where that is no worse, keeping custom plans where it
 * is (forcing generic plans on every statement made the test slower).
 *
 * WHAT HOLDS IT IN CHECK:
 *   · Memory: postgres.js keeps a connection's statements until the
 *     connection is replaced, after `max_lifetime` (30-60 min by default),
 *     so the cache cannot grow without bound.
 *   · Migrations: a statement whose plan a migration invalidated fails once
 *     (`cached plan must not change result type`). postgres.js 4.x marks it
 *     stale and prepares it afresh on its next use, and retries at once when
 *     no transaction is open (connection.js `failed`/`stale`).
 *   · Transaction pooling (PgBouncer) cannot carry named statements, so
 *     client.ts does not wrap when DATABASE_TRANSACTION_POOLING=1.
 *   · `DATABASE_PREPARE=0` switches it off without a deploy.
 *
 * HOW: Drizzle sends everything through `unsafe(query, params, options)` on
 * the client it was given, and in a transaction on the client postgres.js
 * hands `begin` (and `savepoint`) callbacks. This wraps those three so every
 * `unsafe` asks for `prepare: true`; anything else passes straight through.
 */
export function preparing<T extends Sql>(sql: T): T {
  return new Proxy(sql, {
    get(target, prop, receiver) {
      if (prop === "unsafe") {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const unsafe = target.unsafe as any;
        return (query: string, args?: unknown[], options?: Record<string, unknown>) =>
          // nosemgrep: theta-postgres-unsafe-dynamic -- a pass-through: `query` is the text Drizzle already built from a sql`...` template, its values in `args`; only `prepare` changes
          unsafe(query, args ?? [], { ...(options ?? {}), prepare: true });
      }
      if (prop === "begin" || prop === "savepoint") {
        return (...rest: unknown[]) => {
          const last = rest.length - 1;
          const fn = rest[last];
          if (typeof fn === "function") {
            rest[last] = (tx: Sql) => (fn as (tx: Sql) => unknown)(preparing(tx));
          }
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          return (Reflect.get(target, prop, receiver) as any).apply(target, rest);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
