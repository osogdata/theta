import type { FastifyInstance } from "fastify";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { cursorFingerprint, encodeCursor } from "../src/http/cursor.ts";
import { GROUP_RANK, GROUP_RANK_FORMULA } from "../src/modules/groups/rank.ts";
import { forgetGroupLocationFacets } from "../src/modules/groups/location-facet-cache.ts";
import { runGroupRankJob } from "../src/modules/notifications/jobs.ts";
import { admin, closeFactories, createGroup, createUser, uniq, type Privacy } from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * OSO-1430: `GET /groups?sort=recommended` ("Anbefalet") — the stored global
 * score (`group_ranks`, the hourly job), the personal terms added per request,
 * `?public=true` on the list and on everything the map and the count read,
 * and `favourite` served as the alias. Spec:
 * theta-internal/plans/superpowers/specs/2026-11-05-group-ranking.md.
 *
 * The suite truncates every table before this file, so the job's "every
 * group" is this file's groups; orderings are still compared on the groups a
 * test made, since the tests share the file's world.
 */

let app: FastifyInstance;
const CLIENT = { "x-theta-client": "theta-test/1.0" };
/** Aarhus Rådhus: postnummer:8000, kommune:0751, region:1082. */
const AARHUS = { lat: 56.1527, lng: 10.2039 };

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await closeFactories();
});

/** `n` fresh people, in one insert. */
async function people(n: number): Promise<number[]> {
  if (n === 0) return [];
  const tag = uniq("rank");
  const rows = await admin<{ id: string }[]>`
    INSERT INTO users (first_name, last_name, email, active)
    SELECT 'Rang', 'Person ' || i, ${tag} || '-' || i || '@example.test', true
      FROM generate_series(1, ${n}::int) AS i
    RETURNING id`;
  return rows.map((r) => Number(r.id));
}

async function join(
  groupId: number,
  userIds: number[],
  daysAgo = 200,
  status: "active" | "pending" | "banned" = "active",
): Promise<void> {
  if (userIds.length === 0) return;
  await admin`
    INSERT INTO memberships (user_id, group_id, status, role, joined_at)
    SELECT u, ${groupId}, ${status}::membership_status, 'member', now() - make_interval(days => ${daysAgo}::int)
      FROM unnest(${userIds}::bigint[]) AS u`;
}

async function post(groupId: number, authorIds: number[], daysAgo = 1): Promise<void> {
  if (authorIds.length === 0) return;
  await admin`
    INSERT INTO posts (container_type, container_id, group_id, author_id, body_raw, body_html, published_at, created_at)
    SELECT 'group', ${groupId}, ${groupId}, u, 'hej', '<p>hej</p>', now(), now() - make_interval(days => ${daysAgo}::int)
      FROM unnest(${authorIds}::bigint[]) AS u`;
}

/**
 * A group with `members` people, `joins` of whom joined yesterday, and
 * `active` of whom posted yesterday. No posts at all: dormant.
 */
async function seed(opts: {
  members: number;
  active?: number;
  joins?: number;
  name?: string;
  description?: string;
  privacy?: Privacy;
  parentId?: number;
  area?: string;
  point?: { lat: number; lng: number };
  extra?: number[];
}): Promise<{ id: number; memberIds: number[] }> {
  const g = await createGroup({
    name: opts.name ?? uniq("anbefalet"),
    privacyLevel: opts.privacy ?? "public_group",
    parentId: opts.parentId ?? null,
  });
  await admin`UPDATE groups SET base_location = ${opts.area ?? null}, description = ${opts.description ?? null},
    location_lat = ${opts.point?.lat ?? null}, location_lng = ${opts.point?.lng ?? null} WHERE id = ${g.id}`;
  const joins = opts.joins ?? 0;
  const ids = await people(opts.members);
  await join(g.id, ids.slice(joins));
  await join(g.id, ids.slice(0, joins), 1);
  await join(g.id, opts.extra ?? []);
  await post(g.id, ids.slice(0, opts.active ?? 0));
  return { id: g.id, memberIds: [...ids, ...(opts.extra ?? [])] };
}

async function viewer(area?: string): Promise<{ id: number; cookie: string }> {
  const u = await createUser({ name: "Rang Laeser" });
  if (area) await admin`INSERT INTO user_profiles (user_id, base_location) VALUES (${u.id}, ${area})`;
  return { id: u.id, cookie: await signIn(u.id) };
}

async function get(url: string, cookie?: string) {
  return app.inject({ method: "GET", url, headers: { ...CLIENT, ...(cookie ? { cookie } : {}) } });
}

async function list(query: string, cookie?: string): Promise<number[]> {
  const res = await get(`/api/v1/groups?limit=100&${query}`, cookie);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<{ data: { id: number }[] }>().data.map((g) => g.id);
}

/** `ids` in the order `order` lists them. */
const ordered = (order: number[], ids: number[]) => order.filter((id) => ids.includes(id));

const log2 = Math.log2;

describe("the formula", () => {
  it("ships the spec's weights", () => {
    expect(GROUP_RANK).toEqual({
      sizeWeight: 1,
      activePeopleWeight: 1.5,
      joinsWeight: 1,
      windowDays: 30,
      dormantDays: 90,
      dormantMultiplier: 0.5,
      subgroupMultiplier: 0.5,
      nearPostnummer: 2,
      nearKommune: 1.5,
      nearRegion: 0.5,
      peopleYouKnowWeight: 1.5,
      knownGroupMaxMembers: 50,
    });
  });

  it("publishes the formula and every weight in /meta", async () => {
    const res = await get("/api/v1/meta");
    const groupRank = res.json<{ data: { policy: { groupRank: unknown } } }>().data.policy.groupRank;
    expect(groupRank).toEqual({ formula: GROUP_RANK_FORMULA, weights: GROUP_RANK });
    for (const name of Object.keys(GROUP_RANK)) expect(GROUP_RANK_FORMULA).toContain(name);
    // The order and the exclusions, as the code applies them.
    expect(GROUP_RANK_FORMULA).toContain(
      "Order: your own groups come after all others; within each part, with a search, " +
        "a name that starts with the term comes first, then a name with a word that starts with it " +
        "or that contains it, then a match in the description or place only",
    );
    expect(GROUP_RANK_FORMULA).toContain(
      "Hidden and deleted posts, comments in a thread whose first post is hidden or deleted, " +
        "and a parent group's broadcast into its subgroups do not count as activity.",
    );
  });

  it("stores the spec's example global scores, rounded to six places", async () => {
    const lively = await seed({ members: 40, active: 10, joins: 3 });
    const quiet = await seed({ members: 2 });
    await post(quiet.id, quiet.memberIds.slice(0, 1), 45); // posted, but not this month
    const dormant = await seed({ members: 100 });
    await runGroupRankJob();
    const rows = await admin<{ group_id: string; global_score: string; members: number; active_people: number; joins: number; areas: string[] }[]>`
      SELECT group_id, global_score, members, active_people, joins, areas FROM group_ranks
       WHERE group_id IN (${lively.id}, ${quiet.id}, ${dormant.id})`;
    const by = new Map(rows.map((r) => [Number(r.group_id), r]));
    expect(by.get(lively.id)).toMatchObject({ members: 40, active_people: 10, joins: 3 });
    const score = (id: number) => Number(by.get(id)!.global_score);
    expect(score(lively.id)).toBeCloseTo(log2(41) + 1.5 * log2(11) + log2(4), 5); // ≈ 12.6
    expect(score(quiet.id)).toBeCloseTo(log2(3), 5); // ≈ 1.6
    expect(score(dormant.id)).toBeCloseTo(0.5 * log2(101), 5);
    expect(by.get(lively.id)!.global_score).toMatch(/^\d+\.\d{6}$/);
  });

  it("counts people, not posts, and leaves out hidden posts and bots", async () => {
    const g = await seed({ members: 3 });
    const [a, b] = g.memberIds;
    await post(g.id, [a!, a!, a!]);
    await post(g.id, [b!]);
    await admin`UPDATE posts SET hidden_at = now() WHERE group_id = ${g.id} AND author_id = ${b!}`;
    const bot = await createUser({ name: "Rang Bot", isBot: true });
    await join(g.id, [bot.id]);
    await post(g.id, [bot.id]);
    await runGroupRankJob();
    const [row] = await admin<{ members: number; active_people: number }[]>`
      SELECT members, active_people FROM group_ranks WHERE group_id = ${g.id}`;
    expect(row).toEqual({ members: 3, active_people: 1 });
  });

  it("leaves out comments under a hidden or deleted post, and a parent's broadcast into a subgroup", async () => {
    const parent = await seed({ members: 1 });
    const sub = await seed({ members: 4, parentId: parent.id });
    const [a, b, c, d] = sub.memberIds as [number, number, number, number];
    const root = async (author: number) =>
      Number(
        (
          await admin<{ id: string }[]>`
            INSERT INTO posts (container_type, container_id, group_id, author_id, body_raw, body_html, published_at)
            VALUES ('group', ${sub.id}, ${sub.id}, ${author}, 'rod', '<p>rod</p>', now()) RETURNING id`
        )[0]!.id,
      );
    const comment = (parentId: number, author: number) => admin`
      INSERT INTO posts (container_type, container_id, group_id, parent_id, author_id, body_raw, body_html, published_at)
      VALUES ('group', ${sub.id}, ${sub.id}, ${parentId}, ${author}, 'svar', '<p>svar</p>', now())`;
    const hidden = await root(a);
    await comment(hidden, b);
    await admin`UPDATE posts SET hidden_at = now() WHERE id = ${hidden}`;
    const deleted = await root(a);
    await comment(deleted, c);
    await admin`UPDATE posts SET deleted_at = now() WHERE id = ${deleted}`;
    const [broadcast] = await admin<{ id: string }[]>`
      INSERT INTO broadcasts (parent_group_id, author_id, body_raw) VALUES (${parent.id}, ${d}, 'til alle') RETURNING id`;
    await admin`
      INSERT INTO posts (container_type, container_id, group_id, author_id, body_raw, body_html, published_at, broadcast_id)
      VALUES ('group', ${sub.id}, ${sub.id}, ${d}, 'til alle', '<p>til alle</p>', now(), ${broadcast!.id})`;
    await runGroupRankJob();
    const [row] = await admin<{ active_people: number; last_post_at: Date | null }[]>`
      SELECT active_people, last_post_at FROM group_ranks WHERE group_id = ${sub.id}`;
    // Only nothing counted: no active people, and still dormant.
    expect(row).toEqual({ active_people: 0, last_post_at: null });
  });

  it("judges a reply by its thread's root, not by the comment it answers", async () => {
    const insert = async (groupId: number, author: number, parentId: number | null) =>
      Number(
        (
          await admin<{ id: string }[]>`
            INSERT INTO posts (container_type, container_id, group_id, parent_id, author_id, body_raw, body_html, published_at)
            VALUES ('group', ${groupId}, ${groupId}, ${parentId}, ${author}, 'x', '<p>x</p>', now()) RETURNING id`
        )[0]!.id,
      );
    // A hidden root: neither the comment nor the reply under it counts.
    const hiddenThread = await seed({ members: 3 });
    const [a, b, c] = hiddenThread.memberIds as [number, number, number];
    const hiddenRoot = await insert(hiddenThread.id, a, null);
    await insert(hiddenThread.id, c, await insert(hiddenThread.id, b, hiddenRoot));
    await admin`UPDATE posts SET hidden_at = now() WHERE id = ${hiddenRoot}`;
    // A shown root with a deleted comment: the reply under its tombstone counts.
    const tombstone = await seed({ members: 3 });
    const [d, e, f] = tombstone.memberIds as [number, number, number];
    const root = await insert(tombstone.id, d, null);
    const comment = await insert(tombstone.id, e, root);
    await insert(tombstone.id, f, comment);
    await admin`UPDATE posts SET deleted_at = now() WHERE id = ${comment}`;
    await runGroupRankJob();
    const rows = await admin<{ group_id: string; active_people: number }[]>`
      SELECT group_id, active_people FROM group_ranks WHERE group_id IN (${hiddenThread.id}, ${tombstone.id})`;
    const by = new Map(rows.map((r) => [Number(r.group_id), r.active_people]));
    expect(by.get(hiddenThread.id)).toBe(0);
    expect(by.get(tombstone.id)).toBe(2); // the root's author and the reply's; not the deleted comment's
  });

  it("is dormant when the last post is older than dormantDays, and not when it is newer", async () => {
    const old = await seed({ members: 10 });
    await post(old.id, old.memberIds.slice(0, 1), 100);
    const recent = await seed({ members: 10 });
    await post(recent.id, recent.memberIds.slice(0, 1), 80);
    await runGroupRankJob();
    const rows = await admin<{ group_id: string; global_score: string; last_post_at: Date | null }[]>`
      SELECT group_id, global_score, last_post_at FROM group_ranks WHERE group_id IN (${old.id}, ${recent.id})`;
    const by = new Map(rows.map((r) => [Number(r.group_id), r]));
    expect(Number(by.get(old.id)!.global_score)).toBeCloseTo(0.5 * log2(11), 5);
    expect(by.get(old.id)!.last_post_at).toBeNull();
    expect(Number(by.get(recent.id)!.global_score)).toBeCloseTo(log2(11), 5);
  });

  it("shows a Skjult group's rank row to its members only (the RLS backstop)", async () => {
    const secret = await seed({ members: 2, privacy: "secret_group" });
    await runGroupRankJob();
    const appSql = postgres(process.env.DATABASE_URL!, { max: 1, prepare: false });
    try {
      const rowsAs = (viewerId: number | null) =>
        appSql.begin(async (tx) => {
          await tx`select set_config('app.user_id', ${viewerId == null ? "" : String(viewerId)}, true)`;
          return tx`SELECT group_id FROM group_ranks WHERE group_id = ${secret.id}`;
        });
      const stranger = await createUser({ name: "Rang Fremmed" });
      expect(await rowsAs(null)).toHaveLength(0);
      expect(await rowsAs(stranger.id)).toHaveLength(0);
      expect(await rowsAs(secret.memberIds[0]!)).toHaveLength(1);
      // And the request role cannot write one.
      await expect(
        appSql.begin((tx) => tx`UPDATE group_ranks SET global_score = 99 WHERE group_id = ${secret.id}`),
      ).rejects.toThrow(/permission denied/);
    } finally {
      await appSql.end();
    }
  });

  it("keeps a pinned group's areas: its own area, the larger ones around it, and its pin's", async () => {
    const pinned = await seed({ members: 1, area: "kommune:0751", point: AARHUS });
    const area = await seed({ members: 1, area: "postnummer:8000" });
    await runGroupRankJob();
    const rows = await admin<{ group_id: string; areas: string[] }[]>`
      SELECT group_id, areas FROM group_ranks WHERE group_id IN (${pinned.id}, ${area.id})`;
    const by = new Map(rows.map((r) => [Number(r.group_id), [...r.areas].sort()]));
    const all = ["kommune:0751", "land:dk", "postnummer:8000", "region:1082"];
    expect(by.get(pinned.id)).toEqual(all);
    expect(by.get(area.id)).toEqual(all);
  });
});

describe("GET /groups?sort=recommended", () => {
  it("lists a 1-2 member group below a larger active one, and the viewer's own groups last", async () => {
    const big = await seed({ members: 40, active: 10, joins: 3 });
    const tiny = await seed({ members: 2, active: 1 });
    const unranked = await createGroup({ name: uniq("uden-rang") });
    const insider = await viewer();
    await join(big.id, [insider.id]);
    await runGroupRankJob();
    // A group created after the last recompute is listed, with a global score of 0.
    const late = await createGroup({ name: uniq("ny-efter-jobbet") });
    const ours = [big.id, tiny.id, unranked.id, late.id];

    const outsider = await viewer();
    expect(ordered(await list("sort=recommended", outsider.cookie), ours).slice(0, 2)).toEqual([big.id, tiny.id]);
    expect(ordered(await list("sort=recommended", outsider.cookie), ours)).toContain(late.id);
    expect(ordered(await list("sort=recommended"), ours).slice(0, 2)).toEqual([big.id, tiny.id]);

    const asInsider = ordered(await list("sort=recommended", insider.cookie), ours);
    expect(asInsider.at(-1)).toBe(big.id);
    expect(asInsider.indexOf(tiny.id)).toBeLessThan(asInsider.indexOf(big.id));
  });

  it("puts a subgroup below its parent's peers, lifts the penalty for a member of the parent, and still lets it beat a dormant big group", async () => {
    const parent = await seed({ members: 40, active: 10, joins: 3 }); // ≈ 12.6
    const peer = await seed({ members: 40, active: 10, joins: 3 }); // ≈ 12.6
    const sub = await seed({ members: 15, active: 8, joins: 5, parentId: parent.id }); // 11.3, × 0.5 ≈ 5.7
    const middling = await seed({ members: 10, active: 4, joins: 1 }); // ≈ 7.9
    const dormant = await seed({ members: 100 }); // ≈ 3.3
    await runGroupRankJob();
    const ours = [parent.id, peer.id, sub.id, middling.id, dormant.id];

    for (const cookie of [(await viewer()).cookie, undefined]) {
      const order = ordered(await list("sort=recommended", cookie), ours);
      expect(order.slice(2)).toEqual([middling.id, sub.id, dormant.id]);
    }

    const parentMember = await viewer();
    await join(parent.id, [parentMember.id]);
    const order = ordered(await list("sort=recommended", parentMember.cookie), ours);
    expect(order).toEqual([peer.id, sub.id, middling.id, dormant.id, parent.id]);
  });

  it("adds the bonus of the smallest area the group shares with the profile area", async () => {
    // No posts: every one is dormant, so only size and nearness differ.
    const copenhagen = await seed({ members: 12, area: "kommune:0101" }); // 1.85
    const region = await seed({ members: 11, area: "region:1082" }); // 1.79 + 0.5
    const kommune = await seed({ members: 10, area: "kommune:0751" }); // 1.73 + 1.5
    const pinned = await seed({ members: 7, area: "kommune:0751", point: AARHUS }); // 1.5 + 2 (the pin's postnummer)
    const postnummer = await seed({ members: 8, area: "postnummer:8000" }); // 1.58 + 2
    await runGroupRankJob();
    const ours = [copenhagen.id, region.id, kommune.id, pinned.id, postnummer.id];

    const inAarhus = await viewer("postnummer:8000");
    expect(ordered(await list("sort=recommended", inAarhus.cookie), ours)).toEqual([
      postnummer.id,
      pinned.id,
      kommune.id,
      region.id,
      copenhagen.id,
    ]);

    // A kommune profile shares the kommune with a group placed on one of its postnumre.
    const inKommune = await viewer("kommune:0751");
    const order = ordered(await list("sort=recommended", inKommune.cookie), ours);
    expect(order.indexOf(postnummer.id)).toBeLessThan(order.indexOf(copenhagen.id));

    for (const cookie of [(await viewer()).cookie, undefined]) {
      expect(ordered(await list("sort=recommended", cookie), ours)[0]).toBe(copenhagen.id);
    }
  });

  it("counts people you know in a public group, never in a private one, and only through groups under 50 active members", async () => {
    const me = await viewer();
    const friends = await people(4);
    const small = await seed({ members: 0, extra: [me.id, ...friends] }); // a group of 5: I know these four
    // Not yet or no longer in it: not people I know.
    const [pending, banned] = await people(2);
    await join(small.id, [pending!], 200, "pending");
    await join(small.id, [banned!], 200, "banned");
    const crowd49 = await people(3);
    await seed({ members: 45, extra: [me.id, ...crowd49] }); // 49 active members: still knowing them
    const crowd50 = await people(3);
    await seed({ members: 46, extra: [me.id, ...crowd50] }); // exactly 50: knowing nobody
    const counts = await admin<{ n: number }[]>`
      SELECT app_group_member_count(m.group_id) AS n FROM memberships m
       WHERE m.user_id = ${me.id} ORDER BY n`;
    expect(counts.map((c) => c.n)).toEqual([5, 49, 50]);

    // Each twin has one member more, so it wins whenever nobody is known.
    const known = await seed({ members: 10, extra: friends.slice(0, 3) });
    const knownTwin = await seed({ members: 14 });
    const knownPrivate = await seed({ members: 10, extra: friends.slice(0, 3), privacy: "private_group" });
    const privateTwin = await seed({ members: 14, privacy: "private_group" });
    const via49 = await seed({ members: 10, extra: crowd49 });
    const via49Twin = await seed({ members: 14 });
    const via50 = await seed({ members: 10, extra: crowd50 });
    const via50Twin = await seed({ members: 14 });
    const viaInactive = await seed({ members: 10, extra: [pending!, banned!] });
    const viaInactiveTwin = await seed({ members: 13 });
    await runGroupRankJob();

    const order = await list("sort=recommended", me.cookie);
    const before = (a: number, b: number) => expect(order.indexOf(a)).toBeLessThan(order.indexOf(b));
    before(known.id, knownTwin.id);
    before(privateTwin.id, knownPrivate.id);
    before(via49.id, via49Twin.id);
    before(via50Twin.id, via50.id);
    before(viaInactiveTwin.id, viaInactive.id);

    // Anonymous: the global score only.
    const anon = await list("sort=recommended");
    expect(anon.indexOf(knownTwin.id)).toBeLessThan(anon.indexOf(known.id));
  });

  it("orders a search by match tier first: name starts with it, a word in it or the name contains it, description only", async () => {
    const tag = uniq("x").replace(/[^a-z0-9]/g, "");
    const description = await seed({ members: 60, active: 12, joins: 4, name: `Kaffeklub ${tag}`, description: "Vi strikker også" });
    const word = await seed({ members: 40, active: 10, joins: 3, name: `Kaffe Strik ${tag}` });
    const contains = await seed({ members: 10, active: 4, joins: 1, name: `Hyggestrik ${tag}` });
    const prefix = await seed({ members: 2, name: `Strikkeklubben ${tag}`, parentId: contains.id });
    await runGroupRankJob();
    expect(ordered(await list("sort=recommended&q=strik"), [description.id, word.id, contains.id, prefix.id])).toEqual([
      prefix.id, // the whole name starts with it — a two-member subgroup, still first
      word.id, // a word starts with it: the name tier, ordered by score with...
      contains.id, // ...a name that only contains it
      description.id,
    ]);
  });

  it("pages without losing or repeating a row, across the own-groups and tier boundaries", async () => {
    const me = await viewer("postnummer:8000");
    const mine = [await seed({ members: 3 }), await seed({ members: 5, active: 2 })].map((g) => g.id);
    for (const id of mine) await join(id, [me.id]);
    await runGroupRankJob();
    for (const q of ["", "&q=strik"]) {
      const all = await list(`sort=recommended${q}`, me.cookie);
      const seen: number[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 100; page += 1) {
        const res = await get(
          `/api/v1/groups?sort=recommended${q}&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
          me.cookie,
        );
        expect(res.statusCode, res.body).toBe(200);
        const body = res.json<{ data: { id: number }[]; page: { nextCursor: string | null } }>();
        seen.push(...body.data.map((g) => g.id));
        cursor = body.page.nextCursor;
        if (!cursor) break;
        // The cursor is signed, not secret: it carries what page two needs —
        // the own flag, the tier and the last id in clear — and the score
        // sealed, so nothing in it reads as a number with six decimals.
        const raw = Buffer.from(cursor.split(".")[0]!, "base64url").toString("utf8");
        const blob = JSON.parse(raw) as { u: boolean; k: string; i: number };
        const last = body.data.at(-1)!.id;
        expect(blob.i).toBe(last);
        expect(blob.u).toBe(mine.includes(last));
        const [tier, sealed, ...rest] = blob.k.split("\u001f");
        expect(rest).toEqual([]);
        expect(["0", "1", "2"]).toContain(tier);
        expect(sealed!.length).toBeGreaterThan(30);
        expect(raw).not.toMatch(/\d\.\d{6}/);
      }
      expect(seen).toEqual(all);
    }
  });

  it("pages on from page one's last group after it was deleted or joined, and refuses a forged score", async () => {
    const tag = uniq("bund").replace(/[^a-z0-9]/g, "");
    const ids = [];
    for (let i = 0; i < 5; i += 1) ids.push((await seed({ members: 10 - i, name: `Bund ${tag} ${i}` })).id);
    await runGroupRankJob();
    const me = await viewer();
    const url = `/api/v1/groups?sort=recommended&q=${tag}`;
    const pageOne = async () => {
      const res = await get(`${url}&limit=2`, me.cookie);
      const body = res.json<{ data: { id: number }[]; page: { nextCursor: string } }>();
      return { ids: body.data.map((g) => g.id), cursor: body.page.nextCursor };
    };
    const pageTwo = async (cursor: string) =>
      (await get(`${url}&limit=100&cursor=${encodeURIComponent(cursor)}`, me.cookie))
        .json<{ data: { id: number }[] }>()
        .data.map((g) => g.id);

    const one = await pageOne();
    expect(one.ids).toEqual(ids.slice(0, 2));
    await join(one.ids[1]!, [me.id]); // joined between the pages: now one of mine, listed last
    expect(await pageTwo(one.cursor)).toEqual([...ids.slice(2), one.ids[1]]);

    await admin`DELETE FROM memberships WHERE user_id = ${me.id}`;
    const again = await pageOne();
    await admin`UPDATE groups SET deleted_at = now() WHERE id = ${again.ids[1]!}`;
    expect(await pageTwo(again.cursor)).toEqual(ids.slice(2));

    const forged = encodeCursor(
      cursorFingerprint("groups", "recommended", "key:rank-3", tag, "", "", "", ""),
      { unpinned: false, key: "0\u001f7.169925", id: ids[0]! },
    );
    const res = await get(`${url}&limit=2&cursor=${encodeURIComponent(forged)}`, me.cookie);
    expect(res.statusCode).toBe(400);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("cursorMismatch");
  });

  it("matches % and _ in a search as the characters they are", async () => {
    const tag = uniq("tegn").replace(/[^a-z0-9]/g, "");
    const percent = await seed({ members: 1, name: `${tag}% rabat` });
    const nine = await seed({ members: 1, name: `${tag}9 rabat` });
    const under = await seed({ members: 1, name: `Sjov_${tag}` });
    const x = await seed({ members: 1, name: `Sjovx${tag}` });
    await runGroupRankJob();
    const search = (q: string) => list(`sort=recommended&q=${encodeURIComponent(q)}`);
    expect(ordered(await search(`${tag}%`), [percent.id, nine.id])).toEqual([percent.id]);
    expect(ordered(await search(`Sjov_${tag}`), [under.id, x.id])).toEqual([under.id]);
  });

  it("serves sort=favourite as recommended, and refuses a cursor from the old favourite order", async () => {
    const me = await viewer("kommune:0751");
    expect(await list("sort=favourite", me.cookie)).toEqual(await list("sort=recommended", me.cookie));

    const page1 = await get("/api/v1/groups?sort=favourite&limit=2", me.cookie);
    const next = page1.json<{ page: { nextCursor: string } }>().page.nextCursor;
    expect((await get(`/api/v1/groups?sort=recommended&limit=2&cursor=${encodeURIComponent(next)}`, me.cookie)).statusCode).toBe(200);

    // What an installed app holds from before the deploy: OSO-676's key.
    const old = encodeCursor(cursorFingerprint("groups", "favourite", "key:activity", "", "", "", "", ""), {
      unpinned: false,
      key: "2026-11-01 10:00:00+00",
      id: 1,
    });
    const res = await get(`/api/v1/groups?sort=favourite&limit=2&cursor=${encodeURIComponent(old)}`, me.cookie);
    expect(res.statusCode).toBe(400);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("cursorMismatch");
  });
});

/** Every id `query` pages through at `limit=1`. */
async function pageAll(query: string, cookie?: string): Promise<number[]> {
  const seen: number[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 200; page += 1) {
    const res = await get(`/api/v1/groups?${query}&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, cookie);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json<{ data: { id: number }[]; page: { nextCursor: string | null } }>();
    seen.push(...body.data.map((g) => g.id));
    cursor = body.page.nextCursor;
    if (!cursor) break;
  }
  return seen;
}

describe("a page after the first keeps every filter", () => {
  /**
   * The keyset's `… OR flag > bound` used to bind looser than the rest of the
   * WHERE clause (`and()` does not parenthesise), so past the public block of
   * `recent_activity` every non-public group came back: a Skjult group to a
   * stranger, a deleted one, one the search did not match.
   */
  it("never pages a stranger into a Skjult, a deleted or an unmatched group", async () => {
    const tag = uniq("filter").replace(/[^a-z0-9]/g, "");
    const shown = [
      (await seed({ members: 1, name: `Aaben ${tag}` })).id,
      (await seed({ members: 1, name: `Aaben to ${tag}` })).id,
      (await seed({ members: 1, name: `Privat ${tag}`, privacy: "private_group" })).id,
    ];
    const secret = await seed({ members: 1, name: `Skjult ${tag}`, privacy: "secret_group" });
    const deleted = await seed({ members: 1, name: `Slettet ${tag}`, privacy: "private_group" });
    await admin`UPDATE groups SET deleted_at = now() WHERE id = ${deleted.id}`;
    const unmatched = await seed({ members: 1, name: uniq("andet"), privacy: "private_group" });
    await runGroupRankJob();
    for (const sort of ["recent_activity", "recommended"]) {
      for (const cookie of [undefined, (await viewer()).cookie]) {
        const seen = await pageAll(`sort=${sort}&q=${tag}`, cookie);
        expect(seen.sort()).toEqual([...shown].sort());
        expect(seen).not.toContain(secret.id);
        expect(seen).not.toContain(deleted.id);
        expect(seen).not.toContain(unmatched.id);
      }
    }
  });
});

describe("?public=true (Kun offentlige)", () => {
  it("keeps only public groups on the list, its count, the map and Nærmest", async () => {
    const tag = uniq("offentlig").replace(/[^a-z0-9]/g, "");
    const name = (n: string) => `${n} ${tag}`;
    const open = await seed({ members: 1, name: name("Aaben"), area: "kommune:0101" });
    const approval = await seed({ members: 1, name: name("Ansoeg"), area: "kommune:0101" });
    await admin`UPDATE groups SET requires_approval = true WHERE id = ${approval.id}`;
    const closed = await seed({ members: 1, name: name("Lukket"), area: "kommune:0101", privacy: "private_group" });
    const openPin = await seed({ members: 1, name: name("Aaben pin"), area: "kommune:0751", point: AARHUS });
    const closedPin = await seed({
      members: 1,
      name: name("Lukket pin"),
      area: "kommune:0751",
      point: AARHUS,
      privacy: "private_group",
    });
    await runGroupRankJob();
    forgetGroupLocationFacets();
    const publicIds = [open.id, approval.id, openPin.id].sort();

    for (const sort of ["recommended", "newest", "largest", "recent_activity"]) {
      expect((await list(`sort=${sort}&q=${tag}&public=true`)).sort()).toEqual(publicIds);
    }
    expect((await list(`sort=newest&q=${tag}`)).sort()).toEqual([...publicIds, closed.id, closedPin.id].sort());

    const count = async (extra: string) =>
      (await get(`/api/v1/group-count?q=${tag}${extra}`)).json<{ data: { total: number } }>().data.total;
    expect(await count("")).toBe(5);
    expect(await count("&public=true")).toBe(3);

    const facet = async (extra: string) =>
      (await get(`/api/v1/group-locations?q=${tag}${extra}`)).json<{ data: { location: string | null; groupCount: number }[] }>()
        .data.find((r) => r.location === "kommune:0101")?.groupCount;
    expect(await facet("")).toBe(3);
    expect(await facet("&public=true")).toBe(2);

    const pins = async (extra: string) =>
      (await get(`/api/v1/group-points?q=${tag}${extra}`)).json<{ data: { id: number }[] }>().data.map((g) => g.id);
    expect((await pins("")).sort()).toEqual([openPin.id, closedPin.id].sort());
    expect(await pins("&public=true")).toEqual([openPin.id]);

    const near = async (extra: string) =>
      (await get(`/api/v1/groups/near?lat=${AARHUS.lat}&lng=${AARHUS.lng}${extra}`)).json<{
        data: { near: { group: { id: number } }[] };
      }>().data.near.map((n) => n.group.id);
    expect(await near("")).toContain(closedPin.id);
    expect(await near("&public=true")).not.toContain(closedPin.id);
    expect(await near("&public=true")).toContain(openPin.id);

    expect((await get("/api/v1/groups?public=false")).statusCode).toBe(400);
  });
});
