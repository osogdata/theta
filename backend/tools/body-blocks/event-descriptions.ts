/**
 * OSO-838 — fill `events.description_blocks` for events written before it
 * existed. `backfill.ts` beside this does the same for posts and messages, and
 * this reuses its two load-bearing pieces rather than restating them.
 *
 *   DATABASE_URL=… node --experimental-strip-types tools/body-blocks/event-descriptions.ts [--dry-run]
 *
 * Give it the ADMIN url (`DATABASE_ADMIN_URL`): as `theta_app` row-level
 * security hides most events from a connection with no viewer.
 *
 * Every event with a rendered description is re-rendered from `description`
 * exactly as `backfill.ts` re-renders a post (`rerender`: the mentions are
 * read back off `description_html`, never re-resolved against today's users).
 * Where that reproduces the stored HTML and the blocks differ, they are
 * written — which also repairs an edit the previous build made during the
 * rolling deploy. Where it does not (a renderer change since the write), the
 * posts' rule: blocks that still describe the HTML (`describes`) are kept,
 * blocks that do not are cleared, none stay none.
 *
 * An event with a `description` but no HTML was saved before 0058 (OSO-841):
 * it is rendered from `description` the way a save renders it today, mentions
 * resolved against today's users, and gets BOTH `description_html` and blocks,
 * so web and app show the same thing. No notifications: nothing is saved by
 * anybody. An event with neither gets NULL blocks (a cleared description).
 * Idempotent: a second run reports 0.
 */
import { databaseSsl } from "../../src/db/tls.ts";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import postgres from "postgres";
import type { Block } from "../../src/lib/body-blocks.ts";
import { renderBody } from "../../src/lib/markdown.ts";
import { resolveMentions } from "../../src/modules/content/mentions.ts";
import { describes, rerender } from "./backfill.ts";

interface Row {
  id: number;
  raw: string | null;
  html: string | null;
  blocks: Block[] | null;
}

export async function backfillEventDescriptions(
  sql: postgres.Sql,
  { dryRun = false }: { dryRun?: boolean } = {},
): Promise<{ written: number; unchanged: number; notReproduced: number }> {
  const count = { written: 0, unchanged: 0, notReproduced: 0 };
  // Kept simple: one read of every candidate row — events are hundreds; page it
  // like backfill.ts when they are not.
  const rows = await sql<Row[]>`
    SELECT id::float8 AS id, description AS raw, description_html AS html, description_blocks AS blocks
      FROM events
     WHERE description_html IS NOT NULL OR description_blocks IS NOT NULL OR description <> ''
     ORDER BY id`;
  for (const row of rows) {
    if (row.html == null && row.raw) {
      const raw = row.raw;
      const mentions = await resolveMentions(raw, {
        byIds: (ids) => sql<{ id: number; name: string | null }[]>`
          SELECT id::float8 AS id, name FROM users WHERE id IN ${sql(ids)} AND deleted_at IS NULL`,
      });
      const rendered = renderBody(raw, { mentions });
      if (!dryRun) {
        // Only against the description it read: a save landing mid-run wrote its own.
        const result = await sql`
          UPDATE events
             SET description_html = ${rendered.bodyHtml},
                 description_blocks = ${sql.json(rendered.bodyBlocks as never)}
           WHERE id = ${row.id} AND description_html IS NULL AND description = ${raw}`;
        if (result.count === 0) continue;
      }
      count.written++;
      continue;
    }
    let blocks: Block[] | null = null;
    if (row.html != null) {
      const again = rerender(row.raw ?? "", row.html);
      if (again.reproduces) blocks = again.blocks;
      else if (!row.blocks || describes(row.blocks, row.html)) {
        count.notReproduced++;
        continue;
      }
    }
    if (isDeepStrictEqual(row.blocks, blocks)) {
      count.unchanged++;
      continue;
    }
    if (!dryRun) {
      // Only against the HTML it read: an edit landing mid-run wrote its own.
      const result = await sql`
        UPDATE events
           SET description_blocks = ${blocks == null ? null : sql.json(blocks as never)}
         WHERE id = ${row.id} AND description_html IS NOT DISTINCT FROM ${row.html}`;
      if (result.count === 0) continue;
    }
    count.written++;
  }
  return count;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  // A misspelled flag must not fall through to a write.
  if (args.some((a) => a !== "--dry-run")) {
    console.error("usage: event-descriptions.ts [--dry-run]");
    process.exit(1);
  }
  const url = process.env["DATABASE_URL"];
  if (!url) throw new Error("DATABASE_URL is not set");
  // TLS when the deploy names a CA: prod refuses plaintext (src/db/tls.ts).
  const sql = postgres(url, { max: 1, onnotice: () => {}, ssl: databaseSsl() });
  try {
    const dryRun = args.includes("--dry-run");
    const count = await backfillEventDescriptions(sql, { dryRun });
    console.log(
      `events: ${dryRun ? "would write" : "wrote"} ${count.written}, unchanged ${count.unchanged}, ` +
        `not reproduced (kept as they are) ${count.notReproduced}`,
    );
  } finally {
    await sql.end();
  }
}
