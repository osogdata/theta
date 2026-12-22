import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withData, type Viewer } from "../src/data/context.ts";
import { sharesActiveGroupWith } from "../src/data/users.ts";
import { admin, closeFactories, createGroup, createMembership, createUser } from "./factories.ts";

/**
 * "SHARES A GROUP WITH THE VIEWER" READS THE PERSON'S MEMBERSHIPS, NOT THE
 * VIEWER'S GROUPS' ROSTERS.
 *
 * The people search asks `sharesActiveGroupWith` of every person whose name
 * matches, under an `OR` and a `CASE` (the rank). Postgres may answer such an
 * `EXISTS` as a hashed set instead: everybody in every group the viewer is
 * in, built once. With the viewer in a group of thousands that set is tens of
 * thousands of memberships, each through the memberships RLS function, and
 * the search built it three times: a common first name took a second
 * against a copy at production's shape (100k accounts, groups of thousands)
 * and 15 ms on stage, whose groups are tiny. The planner picked the set because it guessed 14 rows for it.
 *
 * So the property asserted is the one that keeps it fast at any size: the
 * `memberships` rows the check reads grow with the people matched, never
 * with the size of the viewer's groups.
 */

const GROUP_SIZE = 400;
const SMALL_GROUPS = 400;
const TERM = "Xqvirk";

let viewer: Viewer;

interface PlanNode {
  "Relation Name"?: string;
  "Actual Rows"?: number;
  "Actual Loops"?: number;
  Plans?: PlanNode[];
  [key: string]: unknown;
}

function membershipRowsRead(node: PlanNode): number {
  const own = node["Relation Name"] === "memberships" ? (node["Actual Rows"] ?? 0) * (node["Actual Loops"] ?? 1) : 0;
  return own + (node.Plans ?? []).reduce((sum, child) => sum + membershipRowsRead(child), 0);
}

beforeAll(async () => {
  const me = await createUser({ name: "Vera Viewer" });
  viewer = { id: me.id, isStaff: false };
  const big = await createGroup({ privacyLevel: "private_group" });
  await createMembership(me.id, big.id);
  // The roster the hashed set would read: GROUP_SIZE people nobody searches for.
  await admin`
    WITH u AS (
      INSERT INTO users (first_name, last_name, email, active, staged)
      SELECT 'Roster', 'Person ' || g, 'roster-' || g || '-' || ${big.id} || '@example.test', true, false
        FROM generate_series(1, ${GROUP_SIZE}) g
      RETURNING id)
    INSERT INTO memberships (user_id, group_id, status, role)
    SELECT id, ${big.id}, 'active', 'member' FROM u`;
  // Many small groups, as on production: the planner sizes "the members of a
  // group the viewer is in" by the AVERAGE group, which they make small, so it
  // guesses the big group's roster at a handful and hashes it.
  await admin`
    WITH g AS (
      INSERT INTO groups (name) SELECT 'Lille gruppe ' || n FROM generate_series(1, ${SMALL_GROUPS}) n RETURNING id),
    numbered AS (SELECT id, row_number() OVER (ORDER BY id) n FROM g),
    people AS (SELECT u.id, row_number() OVER (ORDER BY u.id) n FROM users u WHERE u.first_name = 'Roster')
    INSERT INTO memberships (user_id, group_id, status, role)
    SELECT people.id, numbered.id, 'active', 'member' FROM numbered JOIN people ON people.n = numbered.n`;
  // Who the search finds: two in the viewer's group, one outside it.
  for (const [name, inGroup] of [[`${TERM} Ene`, true], [`${TERM} Anden`, true], [`${TERM} Fremmed`, false]] as const) {
    const u = await createUser({ name });
    if (inGroup) await createMembership(u.id, big.id);
  }
  await admin`ANALYZE users`;
  await admin`ANALYZE memberships`;
});

afterAll(closeFactories);

describe("sharesActiveGroupWith in a search", () => {
  it("reads the matched people's memberships, not the viewer's whole group", async () => {
    const { plan, ranked } = await withData(viewer, async (ctx) => {
      // The search's shapes: the rank's CASE and the WHERE's OR (`messageableSql`).
      const shares = sharesActiveGroupWith(ctx, sql`u.id`);
      const query = sql`
        SELECT u.id, u.name FROM users u
         WHERE u.name ILIKE ${`${TERM}%`} AND (u.name ILIKE '%Fremmed' OR ${shares})
         ORDER BY CASE WHEN ${shares} THEN 0 ELSE 1 END, u.name`;
      const out = await ctx.tx.execute<{ "QUERY PLAN": { Plan: PlanNode }[] }>(
        sql`EXPLAIN (ANALYZE, FORMAT JSON) ${query}`,
      );
      const rows = await ctx.tx.execute<{ name: string }>(query);
      return { plan: out[0]!["QUERY PLAN"][0]!.Plan, ranked: rows.map((r) => r.name) };
    });
    // Still the right answer: the two who share the group, then the stranger.
    expect(ranked).toEqual([`${TERM} Anden`, `${TERM} Ene`, `${TERM} Fremmed`]);
    // A handful per matched person (theirs, and the viewer's seat beside it); the roster is GROUP_SIZE.
    expect(membershipRowsRead(plan)).toBeLessThan(40);
  });
});
