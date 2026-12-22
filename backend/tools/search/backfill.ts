/** Run after 0226, as the maintenance role. See README.md in this directory. */
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import postgres from "postgres";
import { databaseSsl } from "../../src/db/tls.ts";

const kinds = ["user", "group", "event", "post", "comment"] as const;
type Kind = typeof kinds[number];
type Mode = "audit" | "repair" | "backfill";
type Progress = { mode: Mode; kind: Kind; count: number; ms: number; cursor?: string; differences?: number };

function parseCursor(value: string) {
  const [version, kind, after, high] = value.split(":");
  if (version !== "v1" || !kinds.includes(kind as Kind) || !after || !high ||
      !/^v1:[a-z]+:[1-9]\d{0,18}:[1-9]\d{0,18}$/.test(value) ||
      BigInt(after) > BigInt(high) || BigInt(high) > 9223372036854775807n) {
    throw new Error("Invalid --resume cursor; expected v1:kind:lastId:highId");
  }
  return { kind: kind as Kind, after, high };
}

// The type and ID, not text or a snapshot of the scopes, cross transaction boundaries.
function source(tx: postgres.TransactionSql, kind: Kind) {
  switch (kind) {
    case "user": return tx`SELECT id FROM users`;
    case "group": return tx`SELECT id FROM groups`;
    case "event": return tx`SELECT id FROM events`;
    case "post": return tx`SELECT id FROM posts WHERE parent_id IS NULL`;
    case "comment": return tx`SELECT id FROM posts WHERE parent_id IS NOT NULL`;
  }
}

async function refresh(tx: postgres.TransactionSql, kind: Kind, ids: string[]) {
  if (ids.length) await tx`SELECT refresh_search_document(${kind}, i) FROM unnest(${ids}::bigint[]) i ORDER BY i`;
}

async function batch(db: postgres.Sql, kind: Kind, size: number, after: string, high?: string) {
  return db.begin("isolation level read committed", async (tx) => {
    // Freeze the upper bound once per kind, including across restarts. Keep bigint IDs as strings.
    const bound = high ?? (await tx<{ high: string }[]>`SELECT coalesce(max(id),0)::text AS high
      FROM (${source(tx, kind)}) s`)[0]!.high;
    const ids = await tx<{id: string}[]>`SELECT id FROM (${source(tx, kind)}) s
      WHERE id > ${after} AND id <= ${bound} ORDER BY id LIMIT ${size}`;
    await refresh(tx, kind, ids.map((row) => row.id));
    return { last: ids.at(-1)?.id, high: bound, count: ids.length };
  });
}

// Audit both directions in the same statement snapshot, including indexed IDs
// whose source disappeared. Repair re-reads under the refresh lock, never from here.
async function reconcile(db: postgres.Sql, kind: Kind, size: number, after: string, repair: boolean) {
  return db.begin(repair ? "read write" : "read only", async (tx) => {
    const rows = await tx<{ id: string; differs: boolean }[]>`
      WITH ids AS MATERIALIZED (
        SELECT id FROM (${source(tx, kind)}) s WHERE id > ${after}
        UNION SELECT source_id FROM search_documents WHERE kind=${kind} AND source_id > ${after}
        ORDER BY id LIMIT ${size}
      )
      SELECT i.id, (d.title,d.body,d.words,d.sort_at,d.version,d.group_ids) IS DISTINCT FROM
        (e.title,e.body,e.words,e.sort_at,e.version,e.scopes) AS differs
      FROM ids i LEFT JOIN LATERAL search_expected(${kind},i.id) e ON true
      LEFT JOIN search_documents d ON d.kind=${kind} AND d.source_id=i.id ORDER BY i.id`;
    const stale = rows.filter((r) => r.differs);
    if (repair) await refresh(tx, kind, stale.map((r) => r.id));
    return { last: rows.at(-1)?.id, count: rows.length, differences: stale.length };
  });
}

async function retry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await fn(); } catch (error) {
      if (attempt >= 3 || !(error instanceof postgres.PostgresError) || !["40001", "40P01"].includes(error.code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100 * 2 ** attempt));
    }
  }
}

export async function maintain(db: postgres.Sql, mode: Mode, size: number,
  progress: (info: Progress) => void = console.log, resume?: string) {
  if (resume !== undefined && mode !== "backfill") throw new Error("--resume is for backfill only");
  const cursor = resume === undefined ? undefined : parseCursor(resume);
  if (!Number.isSafeInteger(size) || size < 1 || size > 10000) throw new Error("--batch must be 1..10000");
  let differences = 0;
  for (const kind of kinds.slice(cursor ? kinds.indexOf(cursor.kind) : 0)) {
    const startAt = cursor?.kind === kind ? cursor : undefined;
    let after = startAt?.after ?? "0";
    let high = startAt?.high;
    for (;;) {
      const start = performance.now();
      if (mode === "backfill") {
        if (after === high) break;
        const result = await retry(() => batch(db, kind, size, after, high));
        if (!result.last) break;
        after = result.last;
        high = result.high;
        // Only publish after COMMIT. Replaying a previous cursor is safe.
        progress({ mode, kind, count: result.count, ms: Math.round(performance.now() - start),
          cursor: `v1:${kind}:${after}:${high}` });
      } else {
        const result = await retry(() => reconcile(db, kind, size, after, mode === "repair"));
        if (!result.last) break;
        after = result.last;
        differences += result.differences;
        progress({ mode, kind, count: result.count, differences: result.differences, ms: Math.round(performance.now() - start) });
      }
    }
  }
  return differences;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { resume: { type: "string" }, batch: { type: "string", default: "500" }, audit: { type: "boolean" }, repair: { type: "boolean" } } });
  if (values.audit && values.repair) throw new Error("Choose either --audit or --repair");
  if (values.resume !== undefined) {
    if (values.audit || values.repair) throw new Error("--resume is for backfill only");
    parseCursor(values.resume);
  }
  const url = process.env.DATABASE_ADMIN_URL;
  if (!url) throw new Error("DATABASE_ADMIN_URL is required");
  const db = postgres(url, { max: 1, ssl: databaseSsl(), onnotice: () => {} });
  try {
    const mode = values.audit ? "audit" : values.repair ? "repair" : "backfill";
    const differences = await maintain(db, mode, Number(values.batch), (info) => {
      if (info.cursor) console.log(`${info.kind}: ${info.count} rows in ${info.ms}ms  --resume ${info.cursor}`);
      else console.log(info);
    }, values.resume);
    console.log({ mode, complete: true, differences });
    if (values.audit && differences) process.exitCode = 1;
  } catch (error) {
    console.error("Search maintenance stopped", error instanceof postgres.PostgresError ? error.code : "check configuration");
    process.exitCode = 1;
  } finally { await db.end(); }
}
