import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  resetBroadcastDispatcher,
  runBroadcastFanout,
  setBroadcastDispatcher,
} from "../src/modules/discovery/broadcast-job.ts";
import { buildServer } from "../src/server.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createPost,
  createUser,
  uniq,
} from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * THE GROUP NETWORK: STATISTICS THAT CROSS A BOUNDARY, AND A FAN-OUT THAT
 * NOTIFIES
 *
 * REWRITTEN AT STEP 4, NOT DELETED. This file used to build its own Fastify
 * instance and mount `registerGroupScopedRoutes` from `src/routes/discovery.ts`
 * directly, because the `/theta/groups/:id/...` paths were declared as 501
 * stubs in `src/routes/groups.ts` — a file that domain did not own. Step 4
 * deleted both of those files, and with them the reason: `buildServer()` is
 * the real instance and `/api/v1` is the only surface, so the tests below
 * drive it.
 *
 * WHAT MOVED WITH THE ROUTES, and what did not. The broadcast WRITE contract
 * (202 + `Location`, `Idempotency-Key`, the 403/404 split per principal, the
 * target intersection, the poll token, the RLS policy on `broadcasts`) is
 * pinned end to end in test/api-v1-broadcasts.test.ts and is not restated
 * here. Two things were pinned ONLY here, and both are behaviours the product
 * still has:
 *
 *   1. THE STATISTICS CROSS A VISIBILITY BOUNDARY ON PURPOSE. A parent's admin
 *      who is a member of NO sub-group still gets the whole network's numbers,
 *      including a PRIVATE sub-group's posts. That is §1.9's second declared
 *      carve-out, and it is the real-world shape (Grønne Gårdlaug)
 *      that breaks the moment somebody "fixes" the aggregates to respect the
 *      reader's memberships. The fixture below is built for exactly that
 *      shape, which is why the assertions stayed with it rather than moving
 *      into test/api-v1-groups.test.ts's fixture.
 *
 *   2. THE FAN-OUT RESOLVES MENTIONS AND NOTIFIES (F-7). The job used to
 *      insert its posts and stop: no producer ran and `renderMarkdown` got no
 *      mention map, so a mass post naming somebody rendered the handle as
 *      plain text, wrote no `post_mentions` row and notified nobody — while
 *      the file's own header claimed "300 inserts and 300 notification
 *      fan-outs". Nothing about that job changed at Step 4; only the route in
 *      front of it did.
 *
 * DELIBERATELY RETIRED HERE, because the thing they asserted is gone rather
 * than moved:
 *
 *   - "refuses the history with 403 instead of answering 200 with an empty
 *     list" and its two siblings pinned the LEGACY gate's answer to a platform
 *     admin who administers no group: 403 on the reads. D7 makes every denied
 *     read on `/api/v1` a 404 byte-identical to a missing resource, so a 403
 *     is now the wrong answer, and test/api-v1-broadcasts.test.ts asserts the
 *     404 for every non-admin principal instead. The WRITE half — a site admin
 *     is refused BEFORE the target's state is considered, so the RLS policy is
 *     never reached — survives there as "refuses a SITE ADMIN who is not a
 *     group admin, for the same reason", which counts the rows as well as the
 *     status.
 *   - "SQLSTATE 42501 reaching the /theta error funnel". The funnel it named
 *     no longer exists; the `/api/v1` one is pinned in
 *     test/api-v1-broadcasts.test.ts, and the half that matters — that
 *     `isPolicyRefusal` walks the `cause` chain, which no synthetic fixture
 *     can prove — is pinned against a REAL policy refusal in
 *     test/http-policy-refusal.test.ts.
 */

const CLIENT = { "x-theta-client": "theta-test/1.0" };

let app: FastifyInstance;

let parentAdmin: { id: number };
let outsider: { id: number };
let platformAdmin: { id: number };

let parentGroup: { id: number; slug: string };
let publicSub: { id: number; slug: string };
let privateSub: { id: number; slug: string };
let leafGroup: { id: number; slug: string };
let secretGroup: { id: number; slug: string };

const cookies: Record<string, string> = {};

const get = (url: string, who?: keyof typeof cookies) =>
  app.inject({
    method: "GET",
    url,
    ...(who ? { headers: { cookie: cookies[who]! } } : {}),
  });

const post = (url: string, who: string, payload: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url,
    headers: {
      ...CLIENT,
      cookie: cookies[who]!,
      "idempotency-key": randomUUID(),
    },
    payload,
  });

beforeAll(async () => {
  app = await buildServer();
  await app.ready();

  parentAdmin = await createUser({ name: "Petra Parent" });
  outsider = await createUser();
  platformAdmin = await createUser({ admin: true });

  cookies.parentAdmin = await signIn(parentAdmin.id);
  cookies.outsider = await signIn(outsider.id);
  cookies.platformAdmin = await signIn(platformAdmin.id);

  parentGroup = await createGroup({ privacyLevel: "public_group" });
  publicSub = await createGroup({
    privacyLevel: "public_group",
    parentId: parentGroup.id,
  });
  privateSub = await createGroup({
    privacyLevel: "private_group",
    parentId: parentGroup.id,
  });
  leafGroup = await createGroup({ privacyLevel: "public_group" });
  secretGroup = await createGroup({ privacyLevel: "secret_group" });

  // Admin of the PARENT only — a member of neither sub-group. That is the
  // real-world shape (Grønne Gårdlaug) and the one that breaks if
  // statistics or the fan-out are filtered by the viewer's memberships.
  await createMembership(parentAdmin.id, parentGroup.id, {
    status: "active",
    role: "admin",
  });
  await createMembership(outsider.id, parentGroup.id, { status: "active" });
  await createMembership(parentAdmin.id, leafGroup.id, {
    status: "active",
    role: "admin",
  });

  // Some existing activity in a sub-group the parent admin cannot read.
  const member = await createUser();
  await createMembership(member.id, privateSub.id, { status: "active" });
  const root = await createPost({
    groupId: privateSub.id,
    authorId: member.id,
    bodyRaw: "Et opslag i den lukkede undergruppe",
  });
  await createPost({
    groupId: privateSub.id,
    authorId: member.id,
    bodyRaw: "En kommentar",
    parentId: root,
  });

  await admin`
    INSERT INTO group_stat_snapshots (group_id, captured_on, members, source)
    VALUES (${publicSub.id}, '2026-01-01', 40, 'import'),
           (${privateSub.id}, '2026-01-01', 60, 'import')`;
  await admin`
    UPDATE groups SET fb_member_count = 120 WHERE id = ${publicSub.id}`;
});

afterAll(async () => {
  resetBroadcastDispatcher();
  await app.close();
  await closeFactories();
});

interface StatsBody {
  data: {
    groupId: number;
    isParent: boolean;
    groupCount: number;
    currentMembers: number;
    activeMembers: number;
    postCount: number;
    commentCount: number;
    members: { date: string; members: number }[];
    activity: { date: string; posts: number; comments: number }[];
    subGroups: { group: { id: number }; members: number; postCount: number }[];
  };
  meta: { scope?: string };
}

describe("GET /api/v1/groups/{ref}/stats", () => {
  /**
   * D7: below the gate the answer is a 404, never a 403, and never a 401 that
   * says "there is something here, sign in". The 404's BYTE-IDENTITY across
   * principals is pinned in test/api-v1-groups.test.ts; what is pinned here is
   * that the gate is on ADMINISTERING, not on membership or on being signed
   * in at all.
   */
  it("refuses an anonymous caller and a plain member with the missing-group 404", async () => {
    expect((await get(`/api/v1/groups/${parentGroup.id}/stats`)).statusCode).toBe(404);
    expect(
      (await get(`/api/v1/groups/${parentGroup.id}/stats`, "outsider")).statusCode,
    ).toBe(404);
  });

  it("answers 404 for a secret group, so a stranger cannot learn it exists", async () => {
    const res = await get(`/api/v1/groups/${secretGroup.id}/stats`, "outsider");
    expect(res.statusCode).toBe(404);
  });

  /**
   * §1.9's SECOND CARVE-OUT, asserted rather than described. Every number
   * below counts across a sub-group this reader is not in — `privateSub`'s one
   * post and one comment are the whole of the activity — and the response
   * SAYS SO in `meta.scope`, so a client knows the figure in front of it is
   * not a figure about them.
   */
  it("aggregates a parent group's network, including sub-groups it is not a member of", async () => {
    const res = await get(`/api/v1/groups/${parentGroup.id}/stats`, "parentAdmin");
    expect(res.statusCode).toBe(200);
    const body = res.json<StatsBody>();

    expect(body.meta.scope).toBe("administrative");
    expect(body.data.groupId).toBe(parentGroup.id);
    expect(body.data.isParent).toBe(true);
    expect(body.data.groupCount).toBe(2);
    // One post and one comment, both in the PRIVATE sub-group.
    expect(body.data.postCount).toBe(1);
    expect(body.data.commentCount).toBe(1);
    /**
     * LIVE ACTIVE MEMBERSHIP, and nothing else (OSO-401). `publicSub` carries
     * `fb_member_count = 120` and contributes 0, because nobody joined it in
     * Theta; the whole figure is `privateSub`'s one member. This used to read
     * 121 — `coalesce(fb, live)`, a THIRD reconciliation rule on top of the
     * two the group label used — so the stats header could disagree with the
     * label on the very card that linked to it.
     *
     * KNOWN-OPEN, AND THIS NUMBER PINS IT: for a PARENT group the header and
     * the group's own label still count different SETS. `parentGroup` has two
     * members of its own and they are not in this figure, because
     * `app_group_stat_scope` replaces a parent with its CHILDREN — and a
     * person in two sub-groups would be counted twice. That is the stats
     * surface's declared §1.9 "administrative" scope (`meta.scope`, asserted
     * three lines up) rather than the `fb_member_count` reconciliation OSO-401
     * removed, and what a parent group's statistics should MEAN is a product
     * question, not something to settle inside a bug fix. Filed separately;
     * asserted here as it behaves so the next change to it is deliberate.
     */
    expect(body.data.currentMembers).toBe(1);
    expect(body.data.activeMembers).toBe(1);

    expect(body.data.members).toEqual([{ date: "2026-01-01", members: 100 }]);
    // Twelve zero-filled month buckets, so the chart cannot interpolate a gap.
    expect(body.data.activity).toHaveLength(12);
    expect(body.data.activity.reduce((sum, point) => sum + point.posts, 0)).toBe(1);

    const subs = body.data.subGroups;
    expect(subs).toHaveLength(2);
    expect(subs.find((s) => s.group.id === publicSub.id)?.members).toBe(0);
    expect(subs.find((s) => s.group.id === privateSub.id)?.postCount).toBe(1);
  });

  /**
   * A PLATFORM ADMIN WHO ADMINISTERS NO GROUP GETS THE SAME 404 AS ANY OTHER
   * NON-ADMIN (OSO-517). `app_assert_group_admin()` still carries a
   * platform-admin arm (drizzle/0005), so the FUNCTION would answer; the
   * route's `canAdminister` no longer does, and the route is what a client
   * reaches. The database arm is defence in depth, not a grant.
   */
  it("refuses a platform admin who administers no group, like anyone else", async () => {
    const res = await get(`/api/v1/groups/${parentGroup.id}/stats`, "platformAdmin");
    expect(res.statusCode).toBe(404);
  });

  /**
   * A LEAF GROUP IS ITS OWN SCOPE. `isParent` is false and `groupCount` is 1,
   * which is the pair a client reads to decide whether there is a network to
   * break down at all.
   *
   * `subGroups` IS NOT EMPTY, AND THAT IS A DIVERGENCE FROM THE LEGACY SHAPE
   * rather than something Step 4 introduced. `app_group_stat_sub_groups`
   * returns one row per group in `app_group_stat_scope`, and for a leaf that
   * scope is the group ITSELF; the deleted `/theta` serializer replaced the
   * whole array with `null` when `is_parent` was false, and
   * `modules/groups/serialize.ts#serializeGroupStats` does not. So a leaf
   * answers with a one-row breakdown OF ITSELF.
   *
   * Pinned as it behaves, not as it ought to: this test's job at Step 4 is to
   * stop the deletion changing anything, and a client that switches on
   * `isParent` — which is what the field is for — never reads the array. The
   * question of whether the v1 shape should suppress it is recorded as a
   * follow-up rather than answered inside a deletion commit.
   */
  it("reports a leaf group as itself, with groupCount 1 and isParent false", async () => {
    const res = await get(`/api/v1/groups/${leafGroup.id}/stats`, "parentAdmin");
    expect(res.statusCode).toBe(200);
    const { data } = res.json<StatsBody>();
    expect(data.isParent).toBe(false);
    expect(data.groupCount).toBe(1);
    expect(data.subGroups.map((s) => s.group.id)).toEqual([leafGroup.id]);
  });

  // OSO-886: the same rule as the admin dashboard (OSO-711). A post whose
  // author was erased (author_id NULL) still counts; only bots drop out.
  it("counts no group bot: not its membership, posts or comments (OSO-886)", async () => {
    const stats = async () =>
      (await get(`/api/v1/groups/${leafGroup.id}/stats`, "parentAdmin")).json<StatsBody>().data;
    const before = await stats();

    const bot = await createUser({ name: "Stat-bot", isBot: true });
    await createMembership(bot.id, leafGroup.id, { status: "active" });
    const root = await createPost({ groupId: leafGroup.id, authorId: bot.id, bodyRaw: "Bot-opslag" });
    await createPost({ groupId: leafGroup.id, authorId: bot.id, bodyRaw: "Bot-svar", parentId: root });

    expect(await stats()).toEqual(before);

    const erased = await createPost({ groupId: leafGroup.id, authorId: parentAdmin.id, bodyRaw: "Slettet" });
    await admin`UPDATE posts SET author_id = NULL WHERE id = ${erased}`;
    expect((await stats()).postCount).toBe(before.postCount + 1);
  });
});

// The fan-out job, driven from the v1 write

describe("the broadcast fan-out", () => {
  /**
   * F-7, and quirk NP6 with it. The mentioned member is in ONE of the two
   * sub-groups, which is the case that separates "the mention reached them"
   * from "the mention reached everyone named in the body, everywhere".
   */
  it("resolves the mentions in a mass post and tells the people it names", async () => {
    setBroadcastDispatcher(async (payload) => {
      await runBroadcastFanout(payload);
    });

    const named = await createUser({ name: "Nanna Nævnt" });
    await createMembership(named.id, publicSub.id, { status: "active" });
    const unnamed = await createUser();
    await createMembership(unnamed.id, publicSub.id, { status: "active" });

    const res = await post(
      `/api/v1/groups/${parentGroup.id}/broadcasts`,
      "parentAdmin",
      {
        title: null,
        // `@[id]` — the only mention form there is (O-22). The handle form
        // parses, but nothing can resolve it: the column is gone.
        bodyMarkdown: `Vigtigt: @[${named.id}] har detaljerne`,
        targetGroupIds: [publicSub.id, privateSub.id],
      },
    );
    expect(res.statusCode).toBe(202);
    const broadcastId = res.json<{ data: { id: number } }>().data.id;

    const posts = await admin<{ id: number; group_id: number; body_html: string }[]>`
      SELECT id, group_id, body_html FROM posts
       WHERE broadcast_id = ${broadcastId} ORDER BY group_id`;
    expect(posts).toHaveLength(2);
    // The renderer was given the map: a resolved id is a mention link.
    for (const row of posts) expect(row.body_html).toContain("mention");

    // A row per (post, mentioned user) — for BOTH posts. The mention table is
    // a fact about the body, not about who happens to be a member.
    const mentions = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM post_mentions
       WHERE post_id IN ${admin(posts.map((p) => Number(p.id)))}`;
    expect(mentions[0]!.n).toBe(2);

    // The notification, on the other hand, only reaches an active member of
    // that particular sub-group: one, not two.
    const notified = await admin<{ user_id: number; group_id: number }[]>`
      SELECT user_id, group_id FROM notifications
       WHERE post_id IN ${admin(posts.map((p) => Number(p.id)))}`;
    expect(notified).toHaveLength(1);
    expect(Number(notified[0]!.user_id)).toBe(named.id);
    expect(Number(notified[0]!.group_id)).toBe(publicSub.id);

    resetBroadcastDispatcher();
  });

  it("writes no mention rows and notifies nobody for a body that names nobody", async () => {
    setBroadcastDispatcher(async (payload) => {
      await runBroadcastFanout(payload);
    });

    const res = await post(
      `/api/v1/groups/${parentGroup.id}/broadcasts`,
      "parentAdmin",
      {
        title: null,
        bodyMarkdown: "Ingen nævnt her",
        targetGroupIds: [publicSub.id, privateSub.id],
      },
    );
    expect(res.statusCode).toBe(202);
    const broadcastId = res.json<{ data: { id: number } }>().data.id;

    const posts = await admin<{ id: number }[]>`
      SELECT id FROM posts WHERE broadcast_id = ${broadcastId}`;
    expect(posts).toHaveLength(2);

    const [mentions] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM post_mentions
       WHERE post_id IN ${admin(posts.map((p) => Number(p.id)))}`;
    expect(mentions!.n).toBe(0);

    const [notified] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM notifications
       WHERE post_id IN ${admin(posts.map((p) => Number(p.id)))}`;
    expect(notified!.n).toBe(0);

    resetBroadcastDispatcher();
  });

  /**
   * AT-LEAST-ONCE DELIVERY MUST NOT BECOME AT-LEAST-TWICE PUBLICATION. This is
   * the JOB's own idempotency and a different claim from the route's
   * `Idempotency-Key` replay (test/api-v1-broadcasts.test.ts): the key stops a
   * second DISPATCH, this stops a second dispatch that happens anyway — a
   * retried queue message — from producing a second copy of every post.
   */
  it("is idempotent: re-running the job does not double-post", async () => {
    setBroadcastDispatcher(() => {});
    const body = `Gentaget levering ${uniq("g")}`;
    const res = await post(
      `/api/v1/groups/${parentGroup.id}/broadcasts`,
      "parentAdmin",
      {
        title: null,
        bodyMarkdown: body,
        targetGroupIds: [publicSub.id, privateSub.id],
      },
    );
    expect(res.statusCode).toBe(202);
    const id = res.json<{ data: { id: number } }>().data.id;

    const payload = {
      broadcastId: id,
      authorId: parentAdmin.id,
      groupIds: [publicSub.id, privateSub.id],
      title: null,
      bodyRaw: body,
    };
    await runBroadcastFanout(payload);
    await runBroadcastFanout(payload);

    const [row] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM posts WHERE broadcast_id = ${id}`;
    expect(row?.n).toBe(2);

    resetBroadcastDispatcher();
  });
});
