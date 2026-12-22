import { sql, type SQL } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  groupFeedPageQuery,
  groupFeedQuery,
  homeFeedFingerprintQuery,
  homeFeedRankedPageQuery,
  threadCommentsQuery,
} from "../src/data/content.ts";
import { withData, type DataContext, type Viewer } from "../src/data/context.ts";
import { pageParams } from "../src/http/pagination.ts";
import { admin, closeFactories, createGroup, createMembership, createUser } from "./factories.ts";

/**
 * The feed's query plan is part of the contract.
 *
 * `GET /theta/feed?limit=20` once took 27 seconds against a 300k-post corpus
 * because its ranking expression could not be indexed and its participation
 * set was found with an OR that turned two index scans into a sequential scan.
 * Nothing in a functional test noticed: the endpoint returned the right twenty
 * rows the whole time. It was correct and unusable.
 *
 * So the property this file asserts is not "the feed is fast" — a wall-clock
 * assertion on a shared CI box is a flake generator, and a fast answer on a
 * small fixture proves nothing about production. It is the property that
 * actually makes it fast, and it is measurable at any size:
 *
 *     THE NUMBER OF `posts` ROWS A FEED PAGE READS MUST NOT GROW WITH THE
 *     CORPUS.
 *
 * The tests seed a corpus and record the rows the planner actually touches
 * (`EXPLAIN ANALYZE`, so this is measurement and not estimation) against an
 * absolute bound; the belt-and-braces check on the node type catches a
 * regression that happens to be cheap on the fixture and ruinous on
 * production. (The participation feed's corpus-quadrupling test went with
 * that feed, OSO-1479.)
 *
 * If this fails after a change to `src/data/content.ts`, the change did not
 * "slow the feed down a bit". It made it linear in the size of the database.
 */

const LIMIT = 20;

/** How many groups the viewer belongs to; the LATERAL runs once per group. */
const VIEWER_GROUPS = 4;

let viewer: Viewer;
let viewerGroupIds: number[] = [];
let otherAuthorId = 0;

/** A plan node, as `EXPLAIN (FORMAT JSON)` returns it. */
interface PlanNode {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Actual Rows"?: number;
  "Actual Loops"?: number;
  Plans?: PlanNode[];
  [key: string]: unknown;
}

function walk(node: PlanNode, visit: (n: PlanNode) => void): void {
  visit(node);
  for (const child of node.Plans ?? []) walk(child, visit);
}

interface PlanFacts {
  /** Rows the executor actually pulled out of `posts`, across every scan. */
  postRowsRead: number;
  /** Scan node types that touched `posts` — for the failure message. */
  postScans: string[];
  /**
   * Every index the plan names, anywhere in the tree — including the ones
   * under a Bitmap Heap Scan, whose `Bitmap Index Scan` child carries the
   * index name and no relation name at all. That is why this is collected
   * from the whole plan rather than from the `posts` nodes above.
   */
  indexes: string[];
  /** Times a `WITH RECURSIVE` walk (`rootPostIdSql`) ran, across the plan. */
  recursiveLoops: number;
}

/**
 * `build` is handed the SAME context the query then runs in — the repository's
 * builders take a `DataContext` precisely so a query cannot be built for one
 * viewer and executed as another, and a test that took the shortcut would be
 * measuring a statement the service never issues.
 *
 * `forbidSeqScan` charges a sequential scan 1e10 for the length of the
 * transaction (`SET LOCAL enable_seqscan = off`), so the planner picks an index
 * whenever one can answer at all. IT IS A PRICE, NOT A PROHIBITION, and that is
 * the whole reason it is usable in a test: Postgres still emits a `Seq Scan`
 * when no index can serve the predicate, because then there is nothing else to
 * emit. So asking for it is asking "does an index EXIST that covers every read
 * of `posts` in this statement", and the answer is still no when the index is
 * dropped. Verified both ways against this fixture — see the fingerprint block
 * at the bottom of the file.
 *
 * Kept simple: an inline option type rather than a declared `ExplainOptions`. One
 * optional flag, one call site.
 */
async function explain(
  build: (ctx: DataContext) => SQL,
  options: { forbidSeqScan?: boolean } = {},
): Promise<PlanFacts> {
  const rows = await withData(viewer, async (ctx) => {
    // LOCAL, so it dies with this transaction and cannot leak into the next
    // test's measurement.
    if (options.forbidSeqScan) await ctx.tx.execute(sql`SET LOCAL enable_seqscan = off`);
    return await ctx.tx.execute<{ "QUERY PLAN": [{ Plan: PlanNode }] }>(
      sql`EXPLAIN (ANALYZE, FORMAT JSON) ${build(ctx)}`,
    );
  });
  const root = [...rows][0]!["QUERY PLAN"][0]!.Plan;

  let postRowsRead = 0;
  const postScans: string[] = [];
  const indexes: string[] = [];
  let recursiveLoops = 0;
  walk(root, (n) => {
    if (typeof n["Index Name"] === "string") indexes.push(n["Index Name"]);
    if (n["Node Type"] === "Recursive Union") recursiveLoops += n["Actual Loops"] ?? 0;
    if (n["Relation Name"] !== "posts") return;
    postScans.push(n["Node Type"]);
    // A node inside a LATERAL or a nested loop reports PER-LOOP rows, so the
    // work it did is rows × loops. Reading only "Actual Rows" is how a plan
    // that runs a scan a thousand times looks cheap.
    postRowsRead += (n["Actual Rows"] ?? 0) * (n["Actual Loops"] ?? 1);
  });
  return { postRowsRead, postScans, indexes, recursiveLoops };
}

/**
 * Bulk-seed `count` root posts and `count / 2` comments spread over the
 * viewer's groups, authored by somebody else.
 *
 * Raw SQL through the admin connection: the point of this file is the plan at
 * a size the row factories cannot reach in a reasonable time, and the rows do
 * not need to be interesting — only numerous and correctly shaped.
 */
async function seedPosts(count: number): Promise<void> {
  const groups = viewerGroupIds;
  await admin`
    INSERT INTO posts (container_type, container_id, group_id, parent_id,
                       author_id, body_raw, body_html, bumped_at, created_at)
    SELECT 'group', g.gid, g.gid, NULL, ${otherAuthorId},
           'body ' || s, '<p>body</p>',
           now() - (s * interval '1 minute'),
           now() - (s * interval '1 minute')
      FROM generate_series(1, ${count}) s
      CROSS JOIN LATERAL (
        SELECT (${groups}::bigint[])[1 + (s % ${groups.length})] AS gid
      ) g`;

  await admin`
    INSERT INTO posts (container_type, container_id, group_id, parent_id,
                       author_id, body_raw, body_html, bumped_at, created_at)
    SELECT 'group', r.group_id, r.group_id, r.id, ${otherAuthorId},
           'comment', '<p>comment</p>', r.created_at, r.created_at
      FROM (
        SELECT id, group_id, created_at FROM posts
         WHERE parent_id IS NULL AND author_id = ${otherAuthorId}
         ORDER BY id DESC LIMIT ${Math.floor(count / 2)}
      ) r`;

  // The planner chooses from statistics, so a seed the planner has not been
  // told about is a seed it plans around.
  await admin`ANALYZE posts`;
  await admin`ANALYZE reactions`;
  await admin`ANALYZE memberships`;
}

beforeAll(async () => {
  const me = await createUser();
  const other = await createUser();
  viewer = { id: me.id, isStaff: false };
  otherAuthorId = other.id;

  for (let i = 0; i < VIEWER_GROUPS; i++) {
    const g = await createGroup({
      privacyLevel: i % 2 === 0 ? "public_group" : "private_group",
    });
    viewerGroupIds.push(g.id);
    await createMembership(me.id, g.id, { status: "active" });
    await createMembership(other.id, g.id, { status: "active" });
  }
  // Groups the viewer is NOT in: their posts must never be read by the feed.
  for (let i = 0; i < 4; i++) {
    const g = await createGroup({ privacyLevel: "public_group" });
    await createMembership(other.id, g.id, { status: "active" });
  }

  await seedPosts(4_000);

  // The viewer's own footprint: 50 posts of their own and 50 reactions, so the
  // corpus is not only somebody else's.
  await admin`
    INSERT INTO posts (container_type, container_id, group_id, parent_id,
                       author_id, body_raw, body_html, bumped_at, created_at)
    SELECT 'group', p.group_id, p.group_id, p.id, ${viewer.id!},
           'mine', '<p>mine</p>', now(), now()
      FROM (SELECT id, group_id FROM posts WHERE parent_id IS NULL
             ORDER BY id LIMIT 50) p`;
  await admin`
    INSERT INTO reactions (post_id, user_id, emoji)
    SELECT id, ${viewer.id!}, 'ok'
      FROM (SELECT id FROM posts WHERE parent_id IS NULL
             ORDER BY id DESC LIMIT 50) p
    ON CONFLICT DO NOTHING`;
  await admin`ANALYZE posts`;
  await admin`ANALYZE reactions`;
}, 120_000);

afterAll(async () => {
  await closeFactories();
});

describe("the other feed paths use the same shape", () => {
  // Skipped under OSO-808 — vacuous for the same reason as the home feed's.
  it.skip("serves a group feed from an index at every sort it can (OSO-808)", async () => {
    for (const sort of ["newest", "recent_comments"] as const) {
      const plan = await explain(
        (ctx) => groupFeedQuery(ctx, viewerGroupIds[0]!, pageParams({}, { perPage: LIMIT }), sort),
      );
      expect(
        plan.postScans.filter((t) => t.includes("Seq Scan")),
        `group feed, sort=${sort}`,
      ).toEqual([]);
      expect(plan.postRowsRead, `group feed, sort=${sort}`).toBeLessThan(200);
    }
  });

  /**
   * What `GET /feed?sort=recent_comments` serves (`homeFeedRankedPageQuery`)
   * — not pinned first since OSO-802, ordered to match `posts_group_feed_idx`.
   *
   * SKIPPED, NOT PASSED: it would pass vacuously. `seedPosts` writes no
   * `published_at`, so the viewer sees none of the corpus and the plan reads
   * 0 rows; stamped, every feed plan reads the whole corpus. OSO-808 fixes
   * both and un-skips this and the `popular` bound below.
   */
  it.skip("serves the ranked home feed's recent_comments from an index (OSO-808)", async () => {
    const plan = await explain((ctx) =>
      homeFeedRankedPageQuery(ctx, "recent_comments", { after: null, limit: LIMIT }),
    );
    expect(plan.postScans.filter((t) => t.includes("Seq Scan"))).toEqual([]);
    expect(plan.postRowsRead).toBeLessThan(LIMIT * VIEWER_GROUPS + 100);
  });

  /**
   * `popular` is the one feed that is NOT bounded, and this test says so out
   * loud rather than leaving the next reader to find out. Its sort key is a
   * time-decayed score over `count(*)` of a post's reactions; nothing stores
   * that number, so nothing can index it and every candidate in the viewer's
   * groups has to be scored. What the rewrite did buy is that the candidates
   * are the viewer's GROUPS and not the corpus — so the test asserts exactly
   * that much, and no more.
   */
  // Skipped for the reason above: vacuous until OSO-808 publishes the seed.
  it.skip("bounds `popular` to the viewer's own groups, and no further (OSO-808)", async () => {
    const plan = await explain((ctx) =>
      homeFeedRankedPageQuery(ctx, "popular", { after: null, limit: LIMIT }),
    );
    const inViewerGroups = await admin<{ n: number }[]>`
      SELECT count(*)::int n FROM posts
       WHERE parent_id IS NULL AND deleted_at IS NULL AND hidden_at IS NULL
         AND container_type = 'group'
         AND group_id = ANY(${viewerGroupIds}::bigint[])`;
    expect(plan.postRowsRead).toBeLessThanOrEqual(inViewerGroups[0]!.n + 100);
  });
});

/**
 * THE POLL'S OWN PLAN — the read this file did not cover, and the one that was
 * slow.
 *
 * `?ifChanged=` (§1.10) exists so a polling client can be told "nothing moved"
 * without the server building the page. That bargain only pays if the token is
 * cheaper than the document, and for a long time it was the other way round:
 * three of the fingerprint's marks are built from `commentRowSql`, which
 * cannot carry `deleted_at IS NULL` — it exists to watch comments LEAVING the
 * page — and every `group_id` index on `posts` was partial on exactly that
 * predicate. Postgres was left with a sequential scan of the table, once per
 * group the viewer belongs to, on every tick: 10 s on the home feed, 1 s on a
 * group page. Measured on production before drizzle/0052, ~200 ms of a ~550 ms
 * feed response — and ~200 ms again on each poll that answered `unchanged` in
 * 138 bytes.
 *
 * THE ASSERTION IS THE NODE TYPE, not a row count. The fingerprint's counting
 * marks (`post_count`, `reply_total`, the comment counts) are aggregates over
 * everything the viewer can see, so the rows they read grow with the corpus by
 * definition and a row bound would say nothing. What must never come back is a
 * mark that reads the table instead of an index.
 *
 * AND THE PLANNER IS PINNED FOR IT — OSO-667, OSO-683, OSO-694, OSO-704.
 *
 * That made this the one block in the file whose only assertion was the
 * outcome of a cost comparison, and it lost ~8% of Backend runs on `main`
 * with `expected [ 'Seq Scan' ] to deeply equal []`. Measured on this exact
 * fixture: a sequential scan of `posts` (24,050 rows) costs 642.50, and the
 * bitmap heap scans the comment marks settle on cost 962.99 — the two
 * candidates are a few hundred cost units apart, and which one wins moves with
 * `relpages`, `reltuples`, how much of the visibility map a stray autovacuum
 * happened to set, and the runner's own `random_page_cost` and
 * `effective_cache_size`. The fixture fixes none of those, which is why the
 * test was green on every local run and red on one CI run in twelve.
 *
 * `forbidSeqScan` removes the comparison without removing the QUESTION. It is
 * a price, not a ban (see `explain`), so the question this block asks is
 * still "is there an index that can serve every mark", and the answer is still
 * no when there is not. Verified in both directions against this fixture: with
 * `posts_comment_marks_idx` (drizzle/0052) the marks come back as
 * `Index Only Scan` and `Bitmap Heap Scan`; `DROP INDEX posts_comment_marks_idx`
 * and the plan falls back to `Seq Scan on posts` even at 1e10 a scan, because
 * no other index covers `parent_id IS NOT NULL` without `deleted_at IS NULL`.
 * The regression this file was written for still turns it red.
 *
 * The blocks ABOVE are deliberately left unpinned: each of them asserts a ROW
 * BOUND as well, and a sequential scan of the corpus exceeds it by an order of
 * magnitude, so their `Seq Scan` line is belt-and-braces over an assertion
 * that does not depend on statistics at all. This one has no row bound to fall
 * back on — see the next paragraph for why it cannot simply grow one.
 *
 * AND IT NAMES THE INDEX, because "no Seq Scan" is not the whole property.
 * A regression that kept an index on `posts` but the WRONG SHAPE — a
 * non-partial `posts (group_id)`, say, which cannot answer
 * `parent_id IS NOT NULL` without `deleted_at IS NULL` — reads the same rows
 * through a Bitmap Heap Scan, and the node-type assertion is perfectly happy
 * with it. That is the original ~200 ms-per-tick failure wearing a different
 * plan node.
 *
 * A row bound does not separate them either, and that is measured rather than
 * argued: on this fixture the fingerprint reads 4,390 `posts` rows with
 * drizzle/0052's index and 4,390 with the wrong-shaped one. The marks are
 * aggregates over everything the viewer can see, so the ROWS are the same
 * work however it is reached; what changes is whether the heap is touched to
 * do it.
 *
 * So the last two assertions name `posts_comment_marks_idx` AND read its
 * definition. The name alone is not the property, and saying it was would be
 * the same overclaim twice: a change that kept the name and edited the
 * migration — dropping the partial predicate, or restoring the
 * `deleted_at IS NULL` that every `group_id` index in drizzle/0007 carried —
 * reads the same 4,390 rows through an index of the same name and is the
 * original regression verbatim. The definition is where the shape lives, so
 * the definition is what is checked: partial on `parent_id IS NOT NULL`, and
 * NOT restricted to rows that are not deleted, which is the one thing these
 * marks cannot afford since they exist to watch a comment leave the page.
 *
 * Measured on this fixture, and worth keeping straight because the four
 * regressions are not all caught by the same line:
 *
 *   dropped outright                         -> `Seq Scan`, caught above
 *   replaced by a wrong-shaped OTHER name    -> the name is missing
 *   same name, `deleted_at IS NULL` restored -> `Seq Scan` again, because the
 *                                               marks cannot use it at all
 *   same name, partial predicate REMOVED     -> only the definition check;
 *                                               every plan assertion is happy
 */
describe("the ?ifChanged= fingerprint is not a table scan", () => {
  it("serves every mark from an index", async () => {
    const plan = await explain((ctx) => homeFeedFingerprintQuery(ctx), {
      forbidSeqScan: true,
    });

    expect(
      plan.postScans.filter((t) => t.includes("Seq Scan")),
      `fingerprint plan touched ${plan.postScans.join(", ")}`,
    ).toEqual([]);
    // And it does read `posts` — a plan that read none of it would pass the
    // line above by answering a different question.
    expect(plan.postScans.length).toBeGreaterThan(0);

    // The index drizzle/0052 added for exactly these marks, by name. See the
    // header: without this, an index of the wrong shape passes every line
    // above while costing what the migration was written to stop costing.
    expect(
      plan.indexes,
      `fingerprint plan used ${[...new Set(plan.indexes)].sort().join(", ")}`,
    ).toContain("posts_comment_marks_idx");

    // And it is still the index drizzle/0052 argued for, not just something
    // wearing its name — see the header. Read from the catalogue rather than
    // from the plan, because a plan cannot show a predicate that is missing.
    const [index] = await admin<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes
       WHERE schemaname = 'public' AND indexname = 'posts_comment_marks_idx'`;
    const predicate = (index?.indexdef ?? "").split(" WHERE ")[1] ?? "";
    expect(predicate, index?.indexdef).toContain("parent_id IS NOT NULL");
    expect(predicate, index?.indexdef).not.toContain("deleted_at IS NULL");
  });
});

/**
 * `GET /groups/{ref}/posts` (`groupFeedPage`), the statement the launch load
 * test of 2026-12-02 found on top of the read replicas: 7.8 ms a call, reading
 * every post of the group, comments included. Held posts are shown to their
 * author and moderators (OSO-582), and that OR kept the planner off the
 * partial feed indexes, whose predicate said `hidden_at IS NULL`; drizzle/0171
 * dropped that from the predicate (OSO-808).
 *
 * Its OWN group and corpus, PUBLISHED, so the page is real rows and not the
 * vacuous empty page the skipped test above would measure: 3,000 roots, two
 * comments each, and a few held posts by somebody else.
 */
describe("the group feed page reads a page, not the group (OSO-808)", () => {
  let groupId = 0;

  beforeAll(async () => {
    const g = await createGroup({ privacyLevel: "private_group" });
    groupId = g.id;
    await createMembership(viewer.id!, groupId, { status: "active" });
    await createMembership(otherAuthorId, groupId, { status: "active" });
    await admin`
      INSERT INTO posts (container_type, container_id, group_id, parent_id, author_id,
                         body_raw, body_html, bumped_at, created_at, published_at)
      SELECT 'group', ${groupId}, ${groupId}, NULL, ${otherAuthorId}, 'root ' || s, '<p>root</p>',
             now() - s * interval '1 minute', now() - s * interval '1 minute', now() - s * interval '1 minute'
        FROM generate_series(1, 3000) s`;
    await admin`
      INSERT INTO posts (container_type, container_id, group_id, parent_id, author_id,
                         body_raw, body_html, bumped_at, created_at, published_at)
      SELECT 'group', ${groupId}, ${groupId}, r.id, ${otherAuthorId}, 'comment', '<p>c</p>',
             r.created_at, r.created_at, r.created_at
        FROM posts r CROSS JOIN generate_series(1, 2)
       WHERE r.group_id = ${groupId} AND r.parent_id IS NULL`;
    await admin`
      UPDATE posts SET hidden_at = now()
       WHERE id IN (SELECT id FROM posts WHERE group_id = ${groupId} AND parent_id IS NULL
                     ORDER BY id LIMIT 5)`;
    await admin`ANALYZE posts`;
  }, 120_000);

  it.each([
    ["newest", "posts_feed_group_pinned_created_idx"],
    ["recent_comments", "posts_feed_group_pinned_bumped_idx"],
  ] as const)("sort=%s is an index scan of about one page", async (sort, index) => {
    const plan = await explain((ctx) =>
      groupFeedPageQuery(ctx, groupId, { sort, limit: LIMIT, after: null }),
    );
    expect(plan.postScans.filter((t) => t.includes("Seq Scan")), `sort=${sort}`).toEqual([]);
    expect(plan.indexes, `sort=${sort}`).toContain(index);
    expect(plan.postRowsRead, `sort=${sort}`).toBeLessThan(LIMIT * 3);
  });
});

/**
 * OSO-2354: `can.bookmark` on a thread's comments checks the thread's ROOT.
 * Every row of a thread page shares it, so `threadPage` hands it over and the
 * check is one InitPlan for the page: one walk to the root and one probe of
 * it, not one per comment. Asked per row (as `findThreadComment` still does,
 * for one row), the same page walked once per comment.
 */
describe("a thread page checks its root once", () => {
  const COMMENTS = 30;
  let rootId = 0;
  let ids: number[] = [];

  beforeAll(async () => {
    const groupId = viewerGroupIds[0]!;
    const [root] = await admin<{ id: number }[]>`
      INSERT INTO posts (container_type, container_id, group_id, author_id, body_raw, body_html, published_at)
      VALUES ('group', ${groupId}, ${groupId}, ${otherAuthorId}, 'rod', '<p>rod</p>', now())
      RETURNING id`;
    rootId = Number(root!.id);
    ids = (
      await admin<{ id: number }[]>`
        INSERT INTO posts (container_type, container_id, group_id, parent_id, author_id, body_raw, body_html, published_at)
        SELECT 'group', ${groupId}, ${groupId}, ${rootId}, ${otherAuthorId}, 'svar', '<p>svar</p>', now()
          FROM generate_series(1, ${COMMENTS})
        RETURNING id`
    ).map((r) => Number(r.id));
    await admin`ANALYZE posts`;
  });

  it("walks to the root once per page, not once per comment", async () => {
    const perPage = await explain((ctx) => threadCommentsQuery(ctx, ids, { rootId }).getSQL());
    expect(perPage.recursiveLoops).toBe(1);
    expect(perPage.postRowsRead).toBeLessThanOrEqual(COMMENTS + 2);

    const perRow = await explain((ctx) => threadCommentsQuery(ctx, ids).getSQL());
    expect(perRow.recursiveLoops).toBe(COMMENTS);
  });
});
