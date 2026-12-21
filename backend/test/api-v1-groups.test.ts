import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { HIDDEN_GROUPS_PER_DAY, LISTED_GROUPS_PER_DAY } from "../src/routes/v1/groups.ts";
import { ANONYMOUS, mediaRepo, withData } from "../src/data/index.ts";
import { cachedGroupLocationFacets, forgetGroupLocationFacets } from "../src/modules/groups/location-facet-cache.ts";
import { cursorFingerprint, encodeCursor } from "../src/http/cursor.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createPost,
  createUser,
  uniq,
  type SeededGroup,
  type SeededUser,
} from "./factories.ts";
import {
  attachUpload,
  createCustomEmoji,
  createDmReport,
  createDocument,
  createModerationFlag,
  createUpload,
  signIn,
  updateGroupRow,
} from "./groups-factories.ts";
import { seedEvent, seedEventComment, seedRsvp } from "./events-fixtures.ts";

/**
 * §2.3, THE REMAINDER — discovery, the two writes, the gallery, the stats
 *
 * The group SLICE (`GET /groups/{ref}` and its posts) is pinned in
 * test/api-v1-group-slice.test.ts. This is everything else §2.3 asks for, and
 * the three things it exists to prove are:
 *
 *  1. THE FOUR LEGACY LISTINGS REALLY DID COLLAPSE INTO ONE. `?member=me`,
 *     `?parent=`, `?hasLocation=` and the four sorts, each with a cursor that
 *     is refused against a different filter set (§1.3).
 *  2. A DENIED READ IS A 404 BYTE-IDENTICAL TO A MISSING GROUP, per principal
 *     — `GET /groups/{ref}/stats` is the admin-gated read here, and it gives
 *     the same answer to a member, a moderator, a stranger and anonymous.
 *  3. `can` CORRESPONDS IN BOTH DIRECTIONS: `can.administer` false means the
 *     PATCH and the DELETE refuse, true means they succeed.
 */

let app: FastifyInstance;

let owner: SeededUser;
let member: SeededUser;
let moderator: SeededUser;
let stranger: SeededUser;
let parentAdmin: SeededUser;

let publicG: SeededGroup;
let privateG: SeededGroup;
let secretG: SeededGroup;
let parentG: SeededGroup;
let childG: SeededGroup;
let locatedG: SeededGroup;
let locatedTwin: SeededGroup;
let locatedPrivate: SeededGroup;
let locatedSecret: SeededGroup;
let locatedChild: SeededGroup;

const cookies: Record<string, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };
const MISSING = 987_654_321;

let attachedPostId: number;
let anonPostId: number;

beforeAll(async () => {
  app = await buildServer();
  await app.ready();

  owner = await createUser({ name: "Ejer" });
  member = await createUser({ name: "Medlem" });
  moderator = await createUser({ name: "Moderator" });
  stranger = await createUser({ name: "Fremmed" });
  parentAdmin = await createUser({ name: "Foraeldreadmin" });

  for (const [name, user] of Object.entries({
    owner,
    member,
    moderator,
    stranger,
    parentAdmin,
  })) {
    cookies[name] = await signIn(user.id);
  }

  publicG = await createGroup({ privacyLevel: "public_group", slug: uniq("aaben") });
  privateG = await createGroup({ privacyLevel: "private_group", slug: uniq("privat") });
  secretG = await createGroup({ privacyLevel: "secret_group", slug: uniq("hemmelig") });
  parentG = await createGroup({ privacyLevel: "public_group", slug: uniq("foraeldre") });
  childG = await createGroup({
    privacyLevel: "public_group",
    slug: uniq("barn"),
    parentId: parentG.id,
  });
  locatedG = await createGroup({ privacyLevel: "public_group", slug: uniq("placeret") });
  await updateGroupRow(locatedG.id, { base_location: "kommune:0101" });

  /**
   * THE FACET FIXTURES. Two groups at ONE place (so a facet is an aggregate
   * and not a renamed row), one PRIVATE and one SECRET at a second place (so
   * the predicate is observable), and one sub-group at a third (so `?parent=`
   * has something to scope to).
   */
  locatedTwin = await createGroup({ privacyLevel: "public_group", slug: uniq("tvilling") });
  await updateGroupRow(locatedTwin.id, { base_location: "kommune:0101" });

  locatedPrivate = await createGroup({
    privacyLevel: "private_group",
    slug: uniq("placeret-privat"),
  });
  await updateGroupRow(locatedPrivate.id, { base_location: "region:1081" });

  locatedSecret = await createGroup({
    privacyLevel: "secret_group",
    slug: uniq("placeret-hemmelig"),
  });
  await updateGroupRow(locatedSecret.id, { base_location: "region:1081" });
  await createMembership(member.id, locatedSecret.id);

  locatedChild = await createGroup({
    privacyLevel: "public_group",
    slug: uniq("placeret-barn"),
    parentId: parentG.id,
  });
  await updateGroupRow(locatedChild.id, { base_location: "postnummer:9000" });

  for (const group of [publicG, privateG, secretG]) {
    await createMembership(owner.id, group.id, { role: "admin" });
    await createMembership(member.id, group.id);
    await createMembership(moderator.id, group.id, { role: "moderator" });
  }
  await createMembership(owner.id, parentG.id, { role: "admin" });
  await createMembership(parentAdmin.id, parentG.id, { role: "admin" });

  // One post with two attachments, and one ANONYMOUS post with one.
  attachedPostId = await createPost({
    groupId: publicG.id,
    authorId: owner.id,
    bodyRaw: "Med billeder",
  });
  await attachUpload(attachedPostId, await createUpload(), 0, "image");
  await attachUpload(attachedPostId, await createUpload(), 1, "video");

  anonPostId = await createPost({
    groupId: publicG.id,
    authorId: member.id,
    bodyRaw: "Anonymt med billede",
  });
  await admin`UPDATE posts SET is_anonymous = true WHERE id = ${anonPostId}`;
  await attachUpload(anonPostId, await createUpload(), 0, "image");
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

function get(url: string, who?: string) {
  return app.inject({
    method: "GET",
    url,
    ...(who ? { headers: { cookie: cookies[who]! } } : {}),
  });
}

function write(
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  who: string | null,
  body?: unknown,
  extra: Record<string, string> = {},
) {
  return app.inject({
    method,
    url,
    headers: { ...CLIENT, ...(who ? { cookie: cookies[who]! } : {}), ...extra },
    ...(body === undefined ? {} : { payload: body as object }),
  });
}

const strip = (b: string) => b.replace(/"requestId":"[^"]*"/, '"requestId":"*"');
const ids = (res: { json: <T>() => T }) =>
  res.json<{ data: { id: number }[] }>().data.map((g) => g.id);

// GET /groups — the four listings, merged

describe("GET /api/v1/groups", () => {
  it("serves ANONYMOUS callers, which every legacy listing refused", async () => {
    const res = await get("/api/v1/groups?limit=100");
    expect(res.statusCode).toBe(200);
    const found = ids(res);
    expect(found).toContain(publicG.id);
    // The EXISTENCE rule: a private group keeps its shell so it can be found.
    expect(found).toContain(privateG.id);
    // …and a secret group is in no listing at all.
    expect(found).not.toContain(secretG.id);
  });

  it("keeps a secret group out even for a signed-in stranger, and in for its member", async () => {
    expect(ids(await get("/api/v1/groups?limit=100", "stranger"))).not.toContain(
      secretG.id,
    );
    expect(ids(await get("/api/v1/groups?limit=100", "member"))).toContain(secretG.id);
  });

  it("carries the full Group, `can` and all", async () => {
    const res = await get(`/api/v1/groups?q=${publicG.slug}`, "member");
    const row = res.json<{ data: Record<string, unknown>[] }>().data[0]!;
    expect(row.slug).toBe(String(publicG.id));
    expect(row).toHaveProperty("can");
    expect((row.can as { createPost: boolean }).createPost).toBe(true);
    expect(row).toHaveProperty("memberCountBasis");
    // §1.3: no total, anywhere.
    expect(res.json<{ page: Record<string, unknown> }>().page).not.toHaveProperty(
      "total",
    );
  });

  it("?member=me is `GET /theta/my-groups`", async () => {
    const mine = ids(await get("/api/v1/groups?member=me&limit=100", "member"));
    expect(mine).toContain(publicG.id);
    expect(mine).not.toContain(parentG.id);
    // Anonymous has no groups, and that is an empty list rather than an error.
    const anon = await get("/api/v1/groups?member=me");
    expect(anon.statusCode).toBe(200);
    expect(anon.json<{ data: unknown[] }>().data).toEqual([]);
  });

  it("?parent= is `GET /theta/groups/:id/sub-groups`, and ?parent=none is top level", async () => {
    const subs = ids(await get(`/api/v1/groups?parent=${parentG.slug}&limit=100`));
    expect(new Set(subs)).toEqual(new Set([childG.id, locatedChild.id]));

    const top = ids(await get("/api/v1/groups?parent=none&limit=100"));
    expect(top).toContain(publicG.id);
    expect(top).not.toContain(childG.id);
  });

  it("?hasLocation=true is the map's dataset", async () => {
    const located = ids(await get("/api/v1/groups?hasLocation=true&limit=100"));
    expect(located).toContain(locatedG.id);
    expect(located).toContain(locatedPrivate.id);
    expect(located).not.toContain(publicG.id);
    // The EXISTENCE rule holds here too: a secret group is in no listing.
    expect(located).not.toContain(locatedSecret.id);
  });

  /**
   * REGRESSION. `?hasLocation=false` passed the enum, reached the repository
   * and was read as `if (filters.hasLocation)` — so it was SILENTLY IGNORED
   * and the caller got the unfiltered list. That is §1.4's failure with a
   * valid value instead of an unknown key, and it is the complement the
   * location facet's `null` row is the aggregate of.
   */
  it("?hasLocation=false is the complement, not a silently ignored parameter", async () => {
    const without = ids(await get("/api/v1/groups?hasLocation=false&limit=100"));
    expect(without).toContain(publicG.id);
    expect(without).not.toContain(locatedG.id);
    expect(without).not.toContain(locatedPrivate.id);
  });

  it("?location= is the facet's drill-down, and refuses a token the column would", async () => {
    const here = ids(await get("/api/v1/groups?location=kommune:0101&limit=100"));
    expect(new Set(here)).toEqual(new Set([locatedG.id, locatedTwin.id]));

    // A querystring value the column would refuse is a 400 (`badRequest`) —
    // the caller sent the wrong address, not the wrong field (§1.4/§1.5).
    const bad = await get("/api/v1/groups?location=kommune");
    expect(bad.statusCode).toBe(400);
  });

  it("?q= reads a leading symbol as the word after it, and a search of symbols alone finds nothing", async () => {
    const tagged = await createGroup({ privacyLevel: "public_group", slug: uniq("hashtag") });
    await updateGroupRow(tagged.id, { description: "Vi elsker hashtagstrik om tirsdagen" });
    expect(ids(await get("/api/v1/groups?q=%23hashtagstrik&limit=100"))).toContain(tagged.id);
    const res = await get("/api/v1/groups?q=.&limit=100");
    expect(res.statusCode).toBe(200);
    expect(ids(res)).toEqual([]);
  });

  it("?q= finds a group by its description and by the place it is at", async () => {
    const described = await createGroup({ privacyLevel: "public_group", slug: uniq("beskrevet") });
    await updateGroupRow(described.id, { description: "Vi dyrker squash og græskar" });
    expect(ids(await get("/api/v1/groups?q=squash&limit=100"))).toContain(described.id);

    // "København" is kommune:0101, though neither group has it in its name.
    const copenhagen = ids(await get(`/api/v1/groups?q=${encodeURIComponent("københavn")}&limit=100`));
    expect(copenhagen).toEqual(expect.arrayContaining([locatedG.id, locatedTwin.id]));
    expect(copenhagen).not.toContain(locatedChild.id);

    // Digits are a postnummer prefix: 9000 Aalborg.
    expect(ids(await get("/api/v1/groups?q=900&limit=100"))).toContain(locatedChild.id);

    // A place does not widen what a caller may see: the secret group at
    // Region Nordjylland stays hidden, its private twin keeps its shell.
    const north = ids(await get("/api/v1/groups?q=nordjylland&limit=100", "stranger"));
    expect(north).toContain(locatedPrivate.id);
    expect(north).not.toContain(locatedSecret.id);
  });

  it("?q= of several words finds a group where each word matches name, description or place", async () => {
    const tag = uniq("ord").replace(/[^a-z0-9]/g, "");
    const dogs = await createGroup({ privacyLevel: "public_group", slug: uniq("hunde"), name: `Hundeluftere ${tag}` });
    // Fanø: a place no other test here counts (the map tests count København).
    await updateGroupRow(dogs.id, { base_location: "kommune:0563" });
    const knit = await createGroup({ privacyLevel: "public_group", slug: uniq("strik"), name: `Garnklubben ${tag}` });
    await updateGroupRow(knit.id, { description: "Vi strikker hver torsdag" });
    const find = async (q: string) => ids(await get(`/api/v1/groups?q=${encodeURIComponent(q)}&limit=100`));

    // Name and place, in either order; one-letter words are left out.
    expect(await find(`hund ${tag} fanø`)).toContain(dogs.id);
    expect(await find(`fanø i ${tag} hund`)).toContain(dogs.id);
    // Punctuation at a word's edges is not part of it...
    expect(await find(`hund, ${tag}; fanø`)).toContain(dogs.id);
    // ...but punctuation inside a word is: "hund_<tag>" is not "hund" and "<tag>".
    expect(await find(`hund_${tag} fanø`)).not.toContain(dogs.id);
    // Name and description.
    expect(await find(`${tag} strik`)).toContain(knit.id);
    // Every word must match: one that matches nothing finds nothing.
    expect(await find(`${tag} strik zyxwvu`)).not.toContain(knit.id);
    expect(await find(`hund ${tag} strik`)).toEqual([]);
    // The count agrees with the list.
    const count = await get(`/api/v1/group-count?q=${encodeURIComponent(`${tag} hund`)}`);
    expect(count.json<{ data: { total: number } }>().data.total).toBe(1);
  });

  it("?q= follows the header search: a short term starts a word, and % and _ are literal", async () => {
    const named = await createGroup({ privacyLevel: "public_group", slug: uniq("sq"), name: "Squashklubben" });
    // Under three letters a name matches from the start of a word only.
    expect(ids(await get("/api/v1/groups?q=sq&limit=100"))).toContain(named.id);
    expect(ids(await get("/api/v1/groups?q=qu&limit=100"))).not.toContain(named.id);
    // From three, anywhere in the name.
    expect(ids(await get("/api/v1/groups?q=uash&limit=100"))).toContain(named.id);
    // A wildcard is what was typed, not "anything".
    expect(ids(await get(`/api/v1/groups?q=${encodeURIComponent("%")}&limit=100`))).not.toContain(named.id);
    expect(ids(await get("/api/v1/groups?q=_&limit=100"))).not.toContain(named.id);
  });

  /**
   * OSO-401. This used to assert the opposite: that an imported group reported
   * `fb_member_count` and said `memberCountBasis: "imported"`. It shipped
   * "208 medlemmer" over a roster of 13 real people, and the stats page —
   * which reconciled the two numbers by a THIRD rule — could disagree with the
   * label above it. The product owner's ruling is the honest number, so the
   * imported figure is pinned OUT of the wire here: setting it to anything at
   * all must not move `memberCount`.
   *
   * The half of G1 the sort test below cannot reach is that the LABEL and the
   * ORDERING agree, and that can only be checked if the label is pinned too.
   */
  it("counts live membership rows only — the group import never moves it (OSO-401)", async () => {
    const read = async (): Promise<{ memberCount: number; memberCountBasis: string }> => {
      const res = await get(`/api/v1/groups?q=${parentG.slug}&limit=100`);
      const rows = res.json<{ data: { id: number; memberCount: number; memberCountBasis: string }[] }>().data;
      return rows.find((row) => row.id === parentG.id)!;
    };

    const live = await read();
    expect(live.memberCountBasis).toBe("live");
    const liveCount = live.memberCount;

    // A large imported figure. It is not a member count and does not become one.
    await updateGroupRow(parentG.id, { fb_member_count: liveCount + 4211 });
    const imported = await read();
    expect(imported.memberCount).toBe(liveCount);
    expect(imported.memberCountBasis).toBe("live");

    await updateGroupRow(parentG.id, { fb_member_count: null });
  });

  it("sorts by largest on the same live count the label shows (G1/OSO-401)", async () => {
    // `publicG` has 3 live members, `parentG` has 2 — and an imported figure of
    // 5000, which used to float it to the top of a list whose labels then read
    // 3 and 2. The ordering and the label are one number now.
    await updateGroupRow(parentG.id, { fb_member_count: 5000 });
    const order = ids(await get("/api/v1/groups?sort=largest&limit=100"));
    expect(order.indexOf(publicG.id)).toBeLessThan(order.indexOf(parentG.id));
    await updateGroupRow(parentG.id, { fb_member_count: null });
  });

  it("sorts by newest, and pages without repeating or skipping", async () => {
    const first = await get("/api/v1/groups?sort=newest&limit=2");
    expect(first.statusCode).toBe(200);
    const firstIds = ids(first);
    expect(firstIds).toHaveLength(2);
    expect(first.json<{ page: { hasMore: boolean } }>().page.hasMore).toBe(true);

    const cursor = first.json<{ page: { nextCursor: string } }>().page.nextCursor;
    const second = await get(
      `/api/v1/groups?sort=newest&limit=2&cursor=${encodeURIComponent(cursor)}`,
    );
    const secondIds = ids(second);
    expect(secondIds).toHaveLength(2);
    for (const id of secondIds) expect(firstIds).not.toContain(id);
  });

  /**
   * OSO-465. The activity key is `max(bumped_at)` over a group's root posts,
   * and it now excludes HIDDEN ones — which is both the consistent answer (the
   * feed the reader lands on excludes them, and so does `unread_count` in the
   * same SELECT) and the reason the subquery can use `posts_group_feed_idx`,
   * whose partial predicate carries `hidden_at IS NULL`.
   *
   * The assertion is made TWICE against the SAME row, hidden and then visible,
   * rather than once against a fixture that happens to sit low in the order.
   * One state proves nothing here: `parentG` may sort below `locatedTwin`
   * already, and a test that only checks "it did not move" would pass with the
   * predicate deleted.
   */
  it("does not rank a group on a post a moderator hid (OSO-465)", async () => {
    const before = ids(await get("/api/v1/groups?sort=recent_activity&limit=100"));
    expect(before).toContain(parentG.id);
    expect(before).toContain(locatedTwin.id);

    // Newer than anything else in the fixture, in a group with no other post.
    const hidden = await createPost({
      groupId: parentG.id,
      authorId: owner.id,
      bodyRaw: "Skjult, men helt frisk",
    });
    await admin`UPDATE posts
                   SET hidden_at = now(), bumped_at = now() + interval '1 day'
                 WHERE id = ${hidden}`;

    const whileHidden = ids(await get("/api/v1/groups?sort=recent_activity&limit=100"));
    expect(whileHidden.indexOf(parentG.id)).toBe(before.indexOf(parentG.id));

    // The same row, visible: now it IS the group's activity, and it moves.
    await admin`UPDATE posts SET hidden_at = NULL WHERE id = ${hidden}`;
    const whileVisible = ids(await get("/api/v1/groups?sort=recent_activity&limit=100"));
    expect(whileVisible[0]).toBe(parentG.id);
    expect(whileVisible.indexOf(parentG.id)).toBeLessThan(
      whileHidden.indexOf(parentG.id),
    );

    await admin`DELETE FROM posts WHERE id = ${hidden}`;
  });

  it("pages recent_activity — the sort with a leading flag — without losing a row", async () => {
    const seen: number[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page += 1) {
      const url: string = `/api/v1/groups?sort=recent_activity&limit=2${
        cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""
      }`;
      const res = await get(url, "member");
      expect(res.statusCode).toBe(200);
      seen.push(...ids(res));
      const info = res.json<{ page: { nextCursor: string | null; hasMore: boolean } }>()
        .page;
      if (!info.hasMore) break;
      cursor = info.nextCursor;
    }
    // Every group the member may know about, exactly once.
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toContain(publicG.id);
    expect(seen).toContain(secretG.id);
  });

  /**
   * OSO-1431: the keyset's `… OR flag > bound` used to bind looser than the
   * rest of the WHERE clause (drizzle's `and()` does not parenthesise), so a
   * page two that started inside the leading flag's block got every group
   * past it, unfiltered: a Skjult group to a stranger and to anonymous, a
   * deleted group, a group the search did not match. `recent_activity` (the
   * API's default; its flag is "not public") leaked to anyone; `favourite`
   * (the apps' default; its flag is "not a favourite") to a member whose
   * first page ended among their favourites. Page one at `limit=1` ends
   * inside the block; page two at `limit=100` shows everything it lets
   * through, not just its first row.
   */
  it("keeps every filter on page two of the sorts with a leading flag (OSO-1431)", async () => {
    const tag = uniq("sidento").replace(/[^a-z0-9]/g, "");
    const favourite = await createGroup({ name: `Aaben ${tag}` });
    const shown = [
      favourite.id,
      (await createGroup({ name: `Aaben to ${tag}` })).id,
      (await createGroup({ name: `Privat ${tag}`, privacyLevel: "private_group" })).id,
    ];
    const hidden = {
      skjult: await createGroup({ name: `Skjult ${tag}`, privacyLevel: "secret_group" }),
      deleted: await createGroup({ name: `Slettet ${tag}`, privacyLevel: "private_group" }),
      unmatched: await createGroup({ name: uniq("andet"), privacyLevel: "private_group" }),
      secretG,
    };
    await admin`UPDATE groups SET deleted_at = now() WHERE id = ${hidden.deleted.id}`;
    // The stranger's one favourite, so `favourite` has a block to page out of.
    await createMembership(stranger.id, favourite.id);
    await admin`UPDATE memberships SET is_favourite = true
                 WHERE user_id = ${stranger.id} AND group_id = ${favourite.id}`;

    try {
      for (const sort of ["recent_activity", "favourite"]) {
        for (const who of [undefined, "stranger"]) {
          // Anonymous has no favourites, so `favourite` has no block to page
          // out of for them: that case could never catch the bug.
          if (sort === "favourite" && who === undefined) continue;
          const list = `/api/v1/groups?sort=${sort}&q=${tag}`;
          const one = await get(`${list}&limit=1`, who);
          expect(one.statusCode, one.body).toBe(200);
          const cursor = one.json<{ page: { nextCursor: string } }>().page.nextCursor;
          const two = await get(`${list}&limit=100&cursor=${encodeURIComponent(cursor)}`, who);
          expect(two.statusCode, two.body).toBe(200);

          const seen = [...ids(one), ...ids(two)];
          for (const [what, group] of Object.entries(hidden)) {
            expect({ sort, who, what, leaked: seen.includes(group.id) }).toEqual({
              sort,
              who,
              what,
              leaked: false,
            });
          }
          expect({ sort, who, seen: [...seen].sort() }).toEqual({ sort, who, seen: [...shown].sort() });
        }
      }
    } finally {
      await admin`DELETE FROM memberships WHERE user_id = ${stranger.id} AND group_id = ${favourite.id}`;
    }
  });

  /**
   * `?sort=personal` — the side menu's order. Nothing the viewer did not do
   * moves a group: saved positions first, then favourites, then join order.
   * `member` joined locatedSecret, publicG, privateG, secretG — the join
   * stamps are pinned here so the fallback is not a race between inserts.
   */
  describe("?sort=personal and PUT /me/group-order", () => {
    const mine = async () =>
      ids(await get("/api/v1/groups?member=me&sort=personal&limit=100", "member"));

    beforeEach(async () => {
      let hour = 4;
      for (const g of [locatedSecret, publicG, privateG, secretG]) {
        await admin`
          UPDATE memberships SET joined_at = now() - make_interval(hours => ${hour}),
                                 menu_position = NULL, is_favourite = false
           WHERE user_id = ${member.id} AND group_id = ${g.id}`;
        hour -= 1;
      }
    });
    afterAll(async () => {
      await admin`UPDATE memberships SET menu_position = NULL, is_favourite = false
                   WHERE user_id = ${member.id}`;
    });

    it("falls back to favourites first, then the order the groups were joined in", async () => {
      expect(await mine()).toEqual([locatedSecret.id, publicG.id, privateG.id, secretG.id]);

      await admin`UPDATE memberships SET is_favourite = true
                   WHERE user_id = ${member.id} AND group_id = ${privateG.id}`;
      expect(await mine()).toEqual([privateG.id, locatedSecret.id, publicG.id, secretG.id]);
    });

    it("keeps the saved order, and puts a group left out after it", async () => {
      const res = await write("PUT", "/api/v1/me/group-order", "member", {
        groupIds: [secretG.id, publicG.id, privateG.id],
      });
      expect(res.statusCode).toBe(204);
      expect(await mine()).toEqual([secretG.id, publicG.id, privateG.id, locatedSecret.id]);

      // A later save is the whole order again: a group no longer listed loses
      // its place rather than keeping a stale number.
      await write("PUT", "/api/v1/me/group-order", "member", {
        groupIds: [privateG.id],
      });
      expect(await mine()).toEqual([privateG.id, locatedSecret.id, publicG.id, secretG.id]);
    });

    it("pages the personal order without losing or repeating a row", async () => {
      await write("PUT", "/api/v1/me/group-order", "member", {
        groupIds: [publicG.id, secretG.id],
      });
      await admin`UPDATE memberships SET is_favourite = true
                   WHERE user_id = ${member.id} AND group_id = ${privateG.id}`;
      const seen: number[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 5; page += 1) {
        const url: string = `/api/v1/groups?member=me&sort=personal&limit=1${
          cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""
        }`;
        const res = await get(url, "member");
        expect(res.statusCode).toBe(200);
        seen.push(...ids(res));
        cursor = res.json<{ page: { nextCursor: string | null } }>().page.nextCursor;
        if (!cursor) break;
      }
      expect(seen).toEqual([publicG.id, secretG.id, privateG.id, locatedSecret.id]);
    });

    it("writes only the viewer's own active memberships, and refuses a repeated id", async () => {
      const res = await write("PUT", "/api/v1/me/group-order", "member", {
        groupIds: [parentG.id, publicG.id],
      });
      expect(res.statusCode).toBe(204);
      const rows = await admin<{ group_id: string; menu_position: number | null }[]>`
        SELECT group_id, menu_position FROM memberships
         WHERE group_id IN (${parentG.id}, ${publicG.id}) AND menu_position IS NOT NULL`;
      expect(rows.map((r) => Number(r.group_id))).toEqual([publicG.id]);

      const twice = await write("PUT", "/api/v1/me/group-order", "member", {
        groupIds: [publicG.id, publicG.id],
      });
      expect(twice.statusCode).toBe(422);
      expect((await write("PUT", "/api/v1/me/group-order", null, { groupIds: [] })).statusCode).toBe(401);
    });
  });

  /**
   * OSO-676 re-keyed `?sort=favourite` from `lower(name)` to the activity
   * timestamp, so a cursor minted before that deploy carries a bound the
   * `::timestamptz` cast cannot read. The OSO-401 rule applies: that cursor is
   * a `400 cursorMismatch`, not a cast error surfacing as a 500. Since
   * OSO-1430 `favourite` is served as `recommended` and every older favourite
   * cursor is refused (test/api-v1-groups-recommended.test.ts); this one too.
   */
  it("refuses a pre-OSO-676 favourite cursor, whose bound is a NAME (§1.3)", async () => {
    // The seven parts the route hashed before the re-key, and the kind of
    // bound a real pre-deploy cursor carried.
    const preDeploy = cursorFingerprint("groups", "favourite", "", "", "", "", "");
    const stale = encodeCursor(preDeploy, {
      unpinned: false,
      key: "en gruppes navn",
      id: publicG.id,
    });

    const res = await get(
      `/api/v1/groups?sort=favourite&limit=2&cursor=${encodeURIComponent(stale)}`,
      "member",
    );
    expect(res.statusCode).toBe(400);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("cursorMismatch");
  });

  it("refuses a cursor minted against another sort or filter (§1.3)", async () => {
    const first = await get("/api/v1/groups?sort=newest&limit=2");
    const cursor = first.json<{ page: { nextCursor: string } }>().page.nextCursor;

    const otherSort = await get(
      `/api/v1/groups?sort=largest&limit=2&cursor=${encodeURIComponent(cursor)}`,
    );
    expect(otherSort.statusCode).toBe(400);
    expect(otherSort.json<{ error: { code: string } }>().error.code).toBe(
      "cursorMismatch",
    );

    const otherFilter = await get(
      `/api/v1/groups?sort=newest&member=me&limit=2&cursor=${encodeURIComponent(cursor)}`,
      "member",
    );
    expect(otherFilter.statusCode).toBe(400);
  });

  /**
   * OSO-401, THE OTHER HALF. Re-keying `?sort=largest` invalidates ITS cursors
   * on purpose, and must invalidate nobody else's — the fingerprint is a hash
   * of its parts joined, so a version component passed positionally as `""`
   * would silently change every sort's hash too. the `cursor` purpose key is stable
   * across deploys, so a cursor from before the deploy is otherwise still
   * good: the visitor mid-scroll on the default list taps "load more" and gets
   * page 2, not a `400`.
   *
   * The pre-deploy fingerprint is the seven parts the route hashed then.
   */
  it("keeps the other three sorts' pre-OSO-401 cursors valid (§1.3)", async () => {
    const preDeploy = (sort: string) =>
      cursorFingerprint("groups", sort, "", "", "", "", "");
    // The position, re-signed under that fingerprint — the same bytes a cursor
    // minted by the old deploy would carry.
    const restamp = (cursor: string, fingerprint: string) => {
      const blob = JSON.parse(
        Buffer.from(cursor.split(".")[0]!, "base64url").toString("utf8"),
      ) as { u: boolean; k: string; i: number };
      return encodeCursor(fingerprint, { unpinned: blob.u, key: blob.k, id: blob.i });
    };

    const first = await get("/api/v1/groups?sort=recent_activity&limit=2");
    const firstIds = ids(first);
    const stale = restamp(
      first.json<{ page: { nextCursor: string } }>().page.nextCursor,
      preDeploy("recent_activity"),
    );

    const second = await get(
      `/api/v1/groups?sort=recent_activity&limit=2&cursor=${encodeURIComponent(stale)}`,
    );
    expect(second.statusCode).toBe(200);
    for (const id of ids(second)) expect(firstIds).not.toContain(id);

    // …and the one sort whose key DID move still refuses its own.
    const largest = await get("/api/v1/groups?sort=largest&limit=2");
    const reKeyed = restamp(
      largest.json<{ page: { nextCursor: string } }>().page.nextCursor,
      preDeploy("largest"),
    );
    const refused = await get(
      `/api/v1/groups?sort=largest&limit=2&cursor=${encodeURIComponent(reKeyed)}`,
    );
    expect(refused.statusCode).toBe(400);
    expect(refused.json<{ error: { code: string } }>().error.code).toBe("cursorMismatch");
  });

  it("refuses an unknown parameter and an unknown sort (§1.4)", async () => {
    const typo = await get("/api/v1/groups?sortt=newest");
    expect(typo.statusCode).toBe(400);
    const bad = await get("/api/v1/groups?sort=oldest");
    expect(bad.statusCode).toBe(400);
  });

  it("filters to nothing — not 404 — for a parent the viewer may not see", async () => {
    const res = await get(`/api/v1/groups?parent=${secretG.slug}`, "stranger");
    expect(res.statusCode).toBe(200);
    expect(res.json<{ data: unknown[] }>().data).toEqual([]);
  });
});

// POST /groups/{ref}/posts — `polls` in the create contract (§1.12)

let pollKey = 0;
const nextKey = () => `poll-key-${(pollKey += 1)}-${Date.now()}`;

function createWithPolls(body: Record<string, unknown>, who = "member") {
  return write("POST", `/api/v1/groups/${publicG.slug}/posts`, who, body, {
    "idempotency-key": nextKey(),
  });
}

describe("POST /api/v1/groups/{ref}/posts — polls are rows in the CONTRACT", () => {
  /**
   * WHAT THIS EXISTS TO PIN. `PostCard.polls` has been on the wire since Step
   * 3 and `CreatePostInput` was `{bodyMarkdown, title, attachments,
   * isAnonymous}` — so a poll could only be created by writing a `[poll]`
   * block into the markdown and letting `composePost` parse it back out. That
   * is a side channel no consumer generated from `openapi.json` can discover,
   * and `theta-internal/port/ROUTE-INVENTORY.md:79` claimed the opposite of what
   * shipped: "polls are rows now, not a `[poll]` block smuggled into a post
   * body".
   */
  it("creates a poll from the `polls` field alone", async () => {
    const res = await createWithPolls({
      bodyMarkdown: "Vi skal vælge en dag",
      polls: [
        {
          name: "Hvilken dag?",
          type: "multiple",
          votersVisible: true,
          options: ["Fredag", "Lørdag", "Søndag"],
        },
      ],
    });
    expect(res.statusCode).toBe(201);
    const card = res.json<{
      data: {
        id: number;
        bodyHtml: string;
        polls: {
          name: string;
          type: string;
          votersVisible: boolean;
          options: { html: string; digest: string }[];
          can: { vote: boolean };
        }[];
      };
    }>().data;

    expect(card.polls).toHaveLength(1);
    expect(card.polls[0]!.name).toBe("Hvilken dag?");
    expect(card.polls[0]!.type).toBe("multiple");
    expect(card.polls[0]!.votersVisible).toBe(true);
    expect(card.polls[0]!.options.map((o) => o.html)).toEqual([
      "Fredag",
      "Lørdag",
      "Søndag",
    ]);
    // D11 both ways: an active member may vote in an open poll.
    expect(card.polls[0]!.can.vote).toBe(true);
    // The body keeps only the author's own words.
    expect(card.bodyHtml).toContain("Vi skal vælge en dag");
    expect(card.bodyHtml).not.toContain("[poll");
  });

  /**
   * REGRESSION. The side channel worked, and that is the bug: the poll
   * appeared, from a field the contract does not have.
   */
  it("refuses a `[poll]` block in bodyMarkdown, naming the field that replaces it", async () => {
    const res = await createWithPolls({
      bodyMarkdown: 'Stem her\n[poll name="Smuglet"]\n* Ja\n* Nej\n[/poll]',
    });
    expect(res.statusCode).toBe(422);
    expect(res.json<{ error: { code: string; fields: { path: string }[] } }>().error)
      .toMatchObject({ code: "validationFailed" });
    expect(
      res.json<{ error: { fields: { path: string }[] } }>().error.fields[0]!.path,
    ).toBe("bodyMarkdown");

    // Nothing was written under a name a `[poll]` block would have produced.
    const rows = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM polls WHERE name = 'Smuglet'`;
    expect(rows[0]!.n).toBe(0);
  });

  it("still refuses when `polls` is also present — one spelling, not two", async () => {
    const res = await createWithPolls({
      bodyMarkdown: '[poll name="Begge"]\n* Ja\n* Nej\n[/poll]',
      polls: [{ name: "Rigtig", options: ["Ja", "Nej"] }],
    });
    expect(res.statusCode).toBe(422);
  });

  /**
   * THE CONSTRAINTS BEHIND THE FIELD. `polls_post_id_name_key` and
   * `poll_options_poll_id_digest_key` are unique indexes, and a duplicate used
   * to reach them and come back a 500 — reachable from the legacy composer
   * too, since two unnamed `[poll]` blocks both parse as the name `poll`.
   */
  it("answers 422 naming the field for a duplicate poll name or option", async () => {
    const dupName = await createWithPolls({
      bodyMarkdown: "To ens spørgsmål",
      polls: [
        { name: "Samme", options: ["A", "B"] },
        { name: "Samme", options: ["C", "D"] },
      ],
    });
    expect(dupName.statusCode).toBe(422);
    expect(
      dupName.json<{ error: { fields: { path: string }[] } }>().error.fields[0]!.path,
    ).toBe("polls.1.name");

    const dupOption = await createWithPolls({
      bodyMarkdown: "To ens svar",
      polls: [{ name: "Enestående", options: ["Ja", "Ja"] }],
    });
    expect(dupOption.statusCode).toBe(422);
    expect(
      dupOption.json<{ error: { fields: { path: string }[] } }>().error.fields[0]!
        .path,
    ).toBe("polls.0.options.1");
  });

  it("lets a poll BE the post — an empty body with a poll is not empty", async () => {
    const res = await createWithPolls({
      bodyMarkdown: "",
      polls: [{ name: "Kun en afstemning", options: ["Ja", "Nej"] }],
    });
    expect(res.statusCode).toBe(201);
    expect(res.json<{ data: { polls: unknown[] } }>().data.polls).toHaveLength(1);
  });

  it("refuses a poll with one option, an unknown type and an unknown key (§1.4)", async () => {
    for (const polls of [
      [{ name: "Kun én", options: ["Ja"] }],
      [{ name: "Ukendt", type: "ranked_choice", options: ["A", "B"] }],
      [{ name: "Ekstra", options: ["A", "B"], closeAt: "2030-01-01" }],
    ]) {
      const res = await createWithPolls({ bodyMarkdown: "x", polls });
      expect(res.statusCode).toBe(422);
    }
  });

  /**
   * THE STORED-XSS REGRESSION (batch-5 critical). `poll_options.html` is
   * injected by `next-app/components/PollDisplay.tsx` through
   * `dangerouslySetInnerHTML`; `toNewPoll` stored the caller's raw string
   * there instead of routing it through `renderOption`. The digest is
   * asserted alongside because it is the option's PUBLIC ID — sanitising the
   * rendering must not re-key the ballot.
   */
  it("renders an option through the sanitizer instead of storing it raw", async () => {
    const xss = `<img src=x onerror="alert(1)">`;
    const res = await createWithPolls({
      bodyMarkdown: "Farligt",
      polls: [{ name: "Farligt?", options: [xss, "Nej"] }],
    });
    expect(res.statusCode).toBe(201);
    const postId = res.json<{ data: { id: number } }>().data.id;

    const rows = await admin<{ html: string; digest: string }[]>`
      SELECT o.html, o.digest FROM polls p
        JOIN poll_options o ON o.poll_id = p.id
       WHERE p.post_id = ${postId}
       ORDER BY o.position`;
    expect(rows).toHaveLength(2);
    // No live tag survives. `&lt;img …&gt;` is TEXT — the escaped characters
    // are the correct outcome, so the assertion is over real tags only.
    expect(rows[0]!.html).not.toContain("<img");
    for (const tag of rows[0]!.html.match(/<[^>]*>/g) ?? []) {
      expect(tag).not.toMatch(/^<\/?(script|img|iframe|svg|style)\b/i);
      expect(tag).not.toMatch(/\son[a-z]+\s*=/i);
    }
    // The wire carries the same inert string the column does.
    const wire = res.json<{ data: { polls: { options: { html: string }[] }[] } }>()
      .data.polls[0]!.options[0]!.html;
    expect(wire).toBe(rows[0]!.html);
    // sha1 of what the AUTHOR sent — unchanged by the rendering.
    expect(rows[0]!.digest).toBe(createHash("sha1").update(xss).digest("hex"));
  });
});

// GET /group-locations — the facet §2.14 said was "filters on /groups"

interface Facet {
  location: string | null;
  groupCount: number;
}

/** Every facet page, followed to exhaustion, for one principal. */
async function allFacets(query = "", who?: string): Promise<Facet[]> {
  const out: Facet[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 20; page += 1) {
    const url: string = `/api/v1/group-locations?limit=3${query}${
      cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""
    }`;
    const res = await get(url, who);
    expect(res.statusCode).toBe(200);
    const body = res.json<{ data: Facet[]; page: { nextCursor: string | null; hasMore: boolean } }>();
    out.push(...body.data);
    if (!body.page.hasMore) return out;
    cursor = body.page.nextCursor;
  }
  throw new Error("facet paging did not terminate");
}

const facetAt = (rows: Facet[], token: string | null) =>
  rows.find((r) => r.location === token);

describe("GET /api/v1/group-locations", () => {
  it("aggregates the map: one row per place, plus the `null` row FIRST", async () => {
    const res = await get("/api/v1/group-locations?limit=100");
    expect(res.statusCode).toBe(200);
    const rows = res.json<{ data: Facet[] }>().data;

    // The partition's first part is "no location declared" — the legacy
    // `meta.without_location`, which is the only one of the four legacy counts
    // GroupExploreMap ever read.
    expect(rows[0]!.location).toBeNull();
    expect(rows[0]!.groupCount).toBeGreaterThan(0);

    // Two groups at one place is ONE row with a count of two. A facet that is
    // a renamed group row would have produced two.
    expect(facetAt(rows, "kommune:0101")).toMatchObject({ groupCount: 2 });

    // Ascending by token after the null row.
    const tokens = rows.slice(1).map((r) => r.location!);
    expect(tokens).toEqual([...tokens].sort());

    // §1.3: cursor-paged, and no total.
    expect(res.json<{ page: Record<string, unknown> }>().page).not.toHaveProperty("total");
  });

  /**
   * The correspondence, in both directions and per principal.
   *
   * This is the bug class the port has already shipped: a route counting
   * content a second route does not return for the same caller. `groupCount`
   * at a token must equal `GET /groups?location=<token>` for THAT caller, and
   * the `null` row must equal `?hasLocation=false`.
   */
  it("counts exactly what GET /groups returns to the SAME principal", async () => {
    for (const who of [undefined, "stranger", "member", "owner"]) {
      const facets = await allFacets("", who);
      for (const facet of facets) {
        const listed =
          facet.location === null
            ? await get("/api/v1/groups?hasLocation=false&limit=100", who)
            : await get(
                `/api/v1/groups?location=${encodeURIComponent(facet.location)}&limit=100`,
                who,
              );
        expect(listed.statusCode).toBe(200);
        expect({ who, token: facet.location, n: ids(listed).length }).toEqual({
          who,
          token: facet.location,
          n: facet.groupCount,
        });
      }
    }
  });

  /**
   * THE ENUMERATION ORACLE, CLOSED. A secret group must not move a stranger's
   * counts — otherwise a caller watches `region:1081` tick from 1 to 2 and has
   * learned that a group they may not know about exists there.
   */
  it("hides a secret group from a stranger's counts and shows it to its member", async () => {
    const anon = facetAt(await allFacets(), "region:1081");
    const stranger = facetAt(await allFacets("", "stranger"), "region:1081");
    const insider = facetAt(await allFacets("", "member"), "region:1081");

    // The PRIVATE group only: a private group keeps a shell, so it is counted.
    expect(anon).toMatchObject({ groupCount: 1 });
    expect(stranger).toMatchObject({ groupCount: 1 });
    // Its member sees both.
    expect(insider).toMatchObject({ groupCount: 2 });
  });

  it("scopes to a parent, and refuses that page's cursor against the unscoped list", async () => {
    const scoped = await get(
      `/api/v1/group-locations?parent=${parentG.slug}&limit=100`,
    );
    expect(scoped.statusCode).toBe(200);
    const rows = scoped.json<{ data: Facet[] }>().data;
    expect(facetAt(rows, "postnummer:9000")).toMatchObject({ groupCount: 1 });
    expect(facetAt(rows, "kommune:0101")).toBeUndefined();

    const paged = await get(`/api/v1/group-locations?parent=${parentG.slug}&limit=1`);
    const cursor = paged.json<{ page: { nextCursor: string | null } }>().page.nextCursor;
    if (cursor) {
      const crossed = await get(
        `/api/v1/group-locations?limit=1&cursor=${encodeURIComponent(cursor)}`,
      );
      expect(crossed.statusCode).toBe(400);
      expect(crossed.json<{ error: { code: string } }>().error.code).toBe(
        "cursorMismatch",
      );
    }
  });

  it("filters to nothing for a parent the viewer may not see, and 200s", async () => {
    const res = await get(
      `/api/v1/group-locations?parent=${secretG.slug}&limit=100`,
      "stranger",
    );
    expect(res.statusCode).toBe(200);
    expect(res.json<{ data: Facet[] }>().data).toEqual([]);
  });

  it("pages the whole facet list without repeating or losing a row", async () => {
    const paged = await allFacets("", "member");
    const oneShot = (
      await get("/api/v1/group-locations?limit=100", "member")
    ).json<{ data: Facet[] }>().data;
    expect(paged).toEqual(oneShot);
    expect(new Set(paged.map((r) => r.location)).size).toBe(paged.length);
  });

  /**
   * `memberCount` IS GONE FROM THIS FACET, and the test that pinned it went
   * with it rather than being narrowed.
   *
   * It was `SUM(GREATEST(app_group_member_count(id), fb_member_count))`, which
   * cost 500 ms of an 800 ms PUBLIC, unauthenticated request against the real
   * corpus (47,514 groups; EXPLAIN ANALYZE, warm) — and NOTHING read it:
   * `GroupExploreMapInner` draws the map from the legacy
   * `/theta/groups/locations` shape and a marker's hover card takes
   * `memberCount` from the drill-down. §2.14's "no reader outside tests" rule
   * is why it is deleted rather than optimised. What is asserted now is that
   * it really is absent, so it cannot come back without this line failing.
   */
  it("carries no memberCount — §2.14, no reader outside tests", async () => {
    const res = await get("/api/v1/group-locations?limit=100");
    expect(res.statusCode).toBe(200);
    for (const row of res.json<{ data: Record<string, unknown>[] }>().data) {
      expect(Object.keys(row).sort()).toEqual(["group", "groupCount", "location"]);
    }
  });

  it("names the group of a one-group place, and no group anywhere else", async () => {
    const rows = (await get("/api/v1/group-locations?limit=100")).json<{
      data: (Facet & { group: { id: number; slug: string; name: string; imageUrl: string | null } | null })[];
    }>().data;
    for (const row of rows) {
      if (row.location !== null && row.groupCount === 1) {
        const listed = ids(await get(`/api/v1/groups?location=${encodeURIComponent(row.location)}&limit=100`));
        expect(row.group).toMatchObject({ id: listed[0], slug: String(listed[0]) });
        expect(typeof row.group!.name).toBe("string");
      } else {
        expect(row.group).toBeNull();
      }
    }
    expect(facetAt(rows, "kommune:0101")).toMatchObject({ groupCount: 2, group: null });
  });

  it("?q= counts only the groups the search finds, each place against its own list", async () => {
    const found = await createGroup({ privacyLevel: "public_group", slug: uniq("kortsoeg"), name: "Kortsøgeklubben" });
    await updateGroupRow(found.id, { base_location: "kommune:0101" });
    const rows = await allFacets("&q=kortsøge");
    // kommune:0101 holds three groups now; one of them is found.
    expect(facetAt(rows, "kommune:0101")).toMatchObject({ groupCount: 1 });
    expect(rows.filter((r) => r.location !== null).map((r) => r.location)).toEqual(["kommune:0101"]);
    expect(ids(await get("/api/v1/groups?location=kommune:0101&q=kortsøge&limit=100"))).toEqual([found.id]);
    // Cached under its own search, so paging runs the search once — and never
    // as the unsearched map's answer.
    expect(cachedGroupLocationFacets(null, undefined, "kortsøge")).not.toBeNull();
    expect(cachedGroupLocationFacets(null, undefined)?.some((r) => r.location === "kommune:0101" && r.groupCount === 1)).not.toBe(true);
  });

  /**
   * THE FACET IS CACHED (60 s TTL, per viewer and scope —
   * src/modules/groups/location-facet-cache.ts), so the write that moves it
   * must invalidate it. `PATCH /groups/{ref}` writing `baseLocation` is that
   * write, and this asserts the NEXT read is not the previous answer.
   */
  it("reflects a location change immediately — the cache is invalidated by the write", async () => {
    const moved = await createGroup({
      privacyLevel: "public_group",
      slug: uniq("flytter"),
    });
    await createMembership(owner.id, moved.id, { role: "admin" });

    const before = facetAt(await allFacets(), "kommune:0851")?.groupCount ?? 0;
    // THE MECHANISM, not just the answer: the read really did populate the
    // cache, so the assertion below is about invalidation and not about a
    // cache that never engaged.
    expect(cachedGroupLocationFacets(null, undefined)).not.toBeNull();

    const patched = await write("PATCH", `/api/v1/groups/${moved.slug}`, "owner", {
      baseLocation: "kommune:0851",
    });
    expect(patched.statusCode).toBe(200);
    expect(cachedGroupLocationFacets(null, undefined)).toBeNull();

    const after = facetAt(await allFacets(), "kommune:0851")?.groupCount ?? 0;
    expect(after).toBe(before + 1);
  });

  it("refuses an unknown parameter (§1.4)", async () => {
    expect((await get("/api/v1/group-locations?parentt=1")).statusCode).toBe(400);
    expect((await get("/api/v1/group-locations?hasLocation=true")).statusCode).toBe(400);
  });
});

// POST /groups/{ref}/posts — the dismissed link preview (OSO-568)

/**
 * The composer's dismiss button used to be decorative: the answer lived in
 * component state, nothing sent it, and the published post — whose card is
 * derived from the body at read time — drew it again. This is the wire half of
 * the fix, on the route the reporter's post went through.
 */
describe("POST /api/v1/groups/{ref}/posts — a dismissed link preview travels", () => {
  const LINK = "https://example.org/nyhed";

  it("stores the url the author dismissed and serves it on the card", async () => {
    const res = await write(
      "POST",
      `/api/v1/groups/${publicG.slug}/posts`,
      "member",
      { bodyMarkdown: `Læs den her ${LINK}`, dismissedLinkPreviewUrl: LINK },
      { "idempotency-key": nextKey() },
    );
    expect(res.statusCode).toBe(201);
    const created = res.json<{ data: { id: number; dismissedLinkPreviewUrl: string } }>().data;
    expect(created.dismissedLinkPreviewUrl).toBe(LINK);

    const read = await get(`/api/v1/posts/${created.id}`, "member");
    expect(
      read.json<{ data: { dismissedLinkPreviewUrl: string } }>().data
        .dismissedLinkPreviewUrl,
    ).toBe(LINK);
  });

  it("is null on a post whose author left the card alone", async () => {
    const res = await write(
      "POST",
      `/api/v1/groups/${publicG.slug}/posts`,
      "member",
      { bodyMarkdown: `Læs den her ${LINK}` },
      { "idempotency-key": nextKey() },
    );
    expect(res.statusCode).toBe(201);
    expect(
      res.json<{ data: { dismissedLinkPreviewUrl: string | null } }>().data
        .dismissedLinkPreviewUrl,
    ).toBeNull();
  });

  it("refuses an absurdly long value rather than storing it", async () => {
    const res = await write(
      "POST",
      `/api/v1/groups/${publicG.slug}/posts`,
      "member",
      {
        bodyMarkdown: `Læs den her ${LINK}`,
        dismissedLinkPreviewUrl: `${LINK}?q=${"x".repeat(2100)}`,
      },
      { "idempotency-key": nextKey() },
    );
    expect(res.statusCode).toBe(422);
  });
});

describe("POST /api/v1/groups — per-day caps: listed groups, and Skjulte ones", () => {
  /**
   * 2026-12-07: one account made 118 public groups in an hour, named after
   * parties, the royal house and companies. Fresh users of their own, so the
   * caps never meet the other tests' groups.
   */
  beforeAll(async () => {
    for (const [name, admin] of [["listedCap", false], ["subCap", false], ["hiddenCap", false], ["staff", true], ["raceCap", false], ["inlineCap", false], ["flipCap", false], ["membersCap", false], ["audienceCap", false]] as const) {
      const user = await createUser({ name: uniq(name), admin });
      cookies[name] = await signIn(user.id);
    }
  });
  const make = (who: string, body: Record<string, unknown>) =>
    write("POST", "/api/v1/groups", who, { name: uniq("Gruppe"), ...body });
  const refusal = (res: { json: <T>() => T }) => res.json<{ error: { code: string; message: string } }>().error;

  it(`refuses the ${LISTED_GROUPS_PER_DAY + 1}th listed group with 429, while Skjulte ones still go through`, async () => {
    for (let i = 0; i < LISTED_GROUPS_PER_DAY; i++) {
      const privacyLevel = i % 2 ? "private_group" : "public_group"; // private groups are listed too
      expect((await make("listedCap", { privacyLevel })).statusCode).toBe(201);
    }
    const refused = await make("listedCap", {});
    expect(refused.statusCode).toBe(429);
    expect(refusal(refused).code).toBe("rateLimited");
    expect(refusal(refused).message).toContain(String(LISTED_GROUPS_PER_DAY));
    // A Skjult group is not in the lists: its own, larger cap.
    expect((await make("listedCap", { privacyLevel: "secret_group" })).statusCode).toBe(201);
  });

  it("counts an open sub-group, the ones made in the same request included", async () => {
    const parent = await make("subCap", {});
    expect(parent.statusCode).toBe(201);
    const parentGroupId = parent.json<{ data: { id: number } }>().data.id;
    for (let i = 1; i < LISTED_GROUPS_PER_DAY - 1; i++) {
      expect((await make("subCap", { parentGroupId, audience: "open" })).statusCode).toBe(201);
    }
    // One left: a group with one listed sub-group asks for two.
    const two = await make("subCap", { subGroups: [{ name: uniq("Under"), privacyLevel: "public_group", audience: "open" }] });
    expect(two.statusCode).toBe(429);
    // ...but with a Skjult sub-group it asks for one listed and one hidden.
    const mixed = await make("subCap", { subGroups: [{ name: uniq("Under"), privacyLevel: "secret_group" }] });
    expect(mixed.statusCode).toBe(201);
    expect((await make("subCap", { parentGroupId, audience: "open" })).statusCode).toBe(429);
  });

  it("counts a members-only sub-group as hidden: only the parent's members see it", async () => {
    // 2026-12-10: an organisation setting up its local branches was stopped after nine.
    const parent = await make("membersCap", {});
    expect(parent.statusCode).toBe(201);
    const parentGroupId = parent.json<{ data: { id: number } }>().data.id;
    for (let i = 0; i < LISTED_GROUPS_PER_DAY + 2; i++) {
      const privacyLevel = i % 2 ? "private_group" : "public_group";
      expect((await make("membersCap", { parentGroupId, audience: "members_only", privacyLevel })).statusCode).toBe(201);
    }
    // No audience on a sub-group means members-only (D5): hidden too.
    expect((await make("membersCap", { parentGroupId })).statusCode).toBe(201);
    // The listed cap holds only the parent so far.
    for (let i = 1; i < LISTED_GROUPS_PER_DAY; i++) {
      expect((await make("membersCap", {})).statusCode).toBe(201);
    }
    expect((await make("membersCap", { parentGroupId, audience: "open" })).statusCode).toBe(429);
  });

  it("applies the listed cap when a members-only sub-group is opened to everyone", async () => {
    const parent = await make("audienceCap", {});
    const parentGroupId = parent.json<{ data: { id: number } }>().data.id;
    const sub = await make("audienceCap", { parentGroupId, audience: "members_only" });
    expect(sub.statusCode).toBe(201);
    const subId = sub.json<{ data: { id: number } }>().data.id;
    for (let i = 1; i < LISTED_GROUPS_PER_DAY; i++) {
      expect((await make("audienceCap", {})).statusCode).toBe(201);
    }
    const refused = await write("PATCH", `/api/v1/groups/${subId}`, "audienceCap", { audience: "open" });
    expect(refused.statusCode).toBe(429);
    expect(refusal(refused).code).toBe("rateLimited");
  });

  it(`refuses the ${HIDDEN_GROUPS_PER_DAY + 1}th Skjult group with 429`, async () => {
    for (let i = 0; i < HIDDEN_GROUPS_PER_DAY; i++) {
      expect((await make("hiddenCap", { privacyLevel: "secret_group" })).statusCode).toBe(201);
    }
    const refused = await make("hiddenCap", { privacyLevel: "secret_group" });
    expect(refused.statusCode).toBe(429);
    expect(refusal(refused).message).toContain(String(HIDDEN_GROUPS_PER_DAY));
    // The listed cap is untouched by them.
    expect((await make("hiddenCap", {})).statusCode).toBe(201);
  });

  it("does not cap Theta's own staff", async () => {
    for (let i = 0; i <= LISTED_GROUPS_PER_DAY; i++) {
      expect((await make("staff", {})).statusCode).toBe(201);
    }
  });

  it("counts parallel requests one after another — a script cannot race past the cap", async () => {
    const results = await Promise.all(
      Array.from({ length: LISTED_GROUPS_PER_DAY + 5 }, () => make("raceCap", {})),
    );
    const codes = results.map((r) => r.statusCode);
    expect(codes.filter((c) => c === 201)).toHaveLength(LISTED_GROUPS_PER_DAY);
    expect(codes.filter((c) => c === 429)).toHaveLength(5);
  });

  it("counts sub-groups made with their parent in later requests too", async () => {
    // Two requests of a parent and four listed sub-groups: ten listed groups.
    for (let i = 0; i < 2; i++) {
      const subGroups = Array.from({ length: 4 }, () => ({ name: uniq("Under"), privacyLevel: "public_group", audience: "open" }));
      expect((await make("inlineCap", { subGroups })).statusCode).toBe(201);
    }
    expect((await make("inlineCap", {})).statusCode).toBe(429);
  });

  it("applies the listed cap when a Skjult group is made public or private", async () => {
    const ids: number[] = [];
    for (let i = 0; i < LISTED_GROUPS_PER_DAY + 1; i++) {
      const res = await make("flipCap", { privacyLevel: "secret_group" });
      expect(res.statusCode).toBe(201);
      ids.push(res.json<{ data: { id: number } }>().data.id);
    }
    for (let i = 0; i < LISTED_GROUPS_PER_DAY; i++) {
      const flipped = await write("PATCH", `/api/v1/groups/${ids[i]}`, "flipCap", { privacyLevel: i % 2 ? "private_group" : "public_group" });
      expect(flipped.statusCode).toBe(200);
    }
    const refused = await write("PATCH", `/api/v1/groups/${ids[LISTED_GROUPS_PER_DAY]}`, "flipCap", { privacyLevel: "public_group" });
    expect(refused.statusCode).toBe(429);
    expect(refusal(refused).code).toBe("rateLimited");
    // Any other change to a Skjult group is not capped.
    const renamed = await write("PATCH", `/api/v1/groups/${ids[LISTED_GROUPS_PER_DAY]}`, "flipCap", { name: uniq("Nyt navn") });
    expect(renamed.statusCode).toBe(200);
  });
});

describe("POST /api/v1/groups", () => {
  it("creates the group and makes the caller its admin in the same act", async () => {
    const res = await write("POST", "/api/v1/groups", "stranger", {
      name: "Nørrebro Fælleshave",
      description: "Vi dyrker gulerødder",
    });
    expect(res.statusCode).toBe(201);
    const group = res.json<{ data: Record<string, unknown> }>().data;
    // OSO-883: the address is the id, whatever the name.
    expect(group.slug).toBe(String(group.id));
    expect((group.can as { administer: boolean }).administer).toBe(true);
    expect((group.viewerMembership as { role: string }).role).toBe("admin");
    expect(res.headers.location).toBe(`/api/v1/groups/${group.id as number}`);
  });

  it("forces requiresApproval on a non-public group", async () => {
    const res = await write("POST", "/api/v1/groups", "stranger", {
      name: uniq("Lukket"),
      privacyLevel: "private_group",
      requiresApproval: false,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json<{ data: { requiresApproval: boolean } }>().data.requiresApproval).toBe(
      true,
    );
  });

  it("accepts an all-digit name — the id is the address, not the name (D8, OSO-883)", async () => {
    const res = await write("POST", "/api/v1/groups", "stranger", { name: "2026" });
    expect(res.statusCode).toBe(201);
    const group = res.json<{ data: { id: number; slug: string; name: string } }>().data;
    expect(group.name).toBe("2026");
    expect(group.slug).toBe(String(group.id));
  });

  it("honours an Idempotency-Key when one is sent, without requiring it", async () => {
    /**
     * D13 does not require a key here — a group made twice is visible, named
     * and deletable by whoever made it — but `@theta/api-client` sends one on
     * every POST, and a retried form submission must not leave two groups
     * behind.
     */
    const key = `group-key-${Math.random().toString(36).slice(2)}`;
    const body = { name: uniq("Gentaget") };

    const first = await write("POST", "/api/v1/groups", "stranger", body, {
      "idempotency-key": key,
    });
    expect(first.statusCode).toBe(201);

    const again = await write("POST", "/api/v1/groups", "stranger", body, {
      "idempotency-key": key,
    });
    expect(again.statusCode).toBe(201);
    expect(again.json<{ meta: { idempotentReplay?: boolean } }>().meta.idempotentReplay).toBe(
      true,
    );
    expect(again.json<{ data: { id: number } }>().data.id).toBe(
      first.json<{ data: { id: number } }>().data.id,
    );

    // The same key for a DIFFERENT body is a 409, not the first group again.
    const other = await write("POST", "/api/v1/groups", "stranger", { name: uniq("Anden") }, {
      "idempotency-key": key,
    });
    expect(other.statusCode).toBe(409);
  });

  it("requires a session", async () => {
    const res = await write("POST", "/api/v1/groups", null, { name: "Ingen" });
    expect(res.statusCode).toBe(401);
  });

  it("lets only the PARENT's admin hang a sub-group off it", async () => {
    const denied = await write("POST", "/api/v1/groups", "member", {
      name: uniq("Undergruppe"),
      parentGroupId: parentG.id,
    });
    expect(denied.statusCode).toBe(403);

    const allowed = await write("POST", "/api/v1/groups", "parentAdmin", {
      name: uniq("Undergruppe"),
      parentGroupId: parentG.id,
    });
    expect(allowed.statusCode).toBe(201);
    expect(
      allowed.json<{ data: { parentGroup: { id: number } } }>().data.parentGroup.id,
    ).toBe(parentG.id);
  });

  it("D7: a sub-group takes the privacy it asks for, more open than its parent too", async () => {
    const parent = await createGroup({ privacyLevel: "private_group", slug: uniq("privat-forael") });
    await createMembership(parentAdmin.id, parent.id, { role: "admin" });
    const res = await write("POST", "/api/v1/groups", "parentAdmin", {
      name: uniq("Undergruppe"),
      parentGroupId: parent.id,
      privacyLevel: "public_group",
    });
    expect(res.statusCode).toBe(201);
    const data = res.json<{ data: Record<string, unknown> }>().data;
    // D5: a new sub-group is for the parent's members unless it says otherwise.
    expect(data).toMatchObject({ privacyLevel: "public_group", requiresApproval: false, audience: "members_only", depth: 2 });
  });

  it("OSO-1375: a third level is creatable, a fourth is 422 groupTooDeep on parentGroupId", async () => {
    const third = await write("POST", "/api/v1/groups", "owner", {
      name: uniq("Underunder"),
      parentGroupId: childG.id,
      audience: "open",
    });
    expect(third.statusCode).toBe(201);
    const made = third.json<{ data: { id: number; depth: number; audience: string; can: { createSubGroup: boolean } } }>().data;
    expect(made).toMatchObject({ depth: 3, audience: "open", can: { createSubGroup: false } });

    const fourth = await write("POST", "/api/v1/groups", "owner", {
      name: uniq("For dybt"),
      parentGroupId: made.id,
    });
    expect(fourth.statusCode).toBe(422);
    const error = fourth.json<{ error: { code: string; fields: { path: string; code: string }[] } }>().error;
    expect(error.code).toBe("groupTooDeep");
    expect(error.fields).toEqual([expect.objectContaining({ path: "parentGroupId", code: "groupTooDeep" })]);
  });

  it("refuses audience on a top-level group", async () => {
    const res = await write("POST", "/api/v1/groups", "stranger", { name: uniq("Top"), audience: "open" });
    expect(res.statusCode).toBe(422);
    expect(res.json<{ error: { fields: { path: string }[] } }>().error.fields.map((f) => f.path)).toEqual(["audience"]);
  });

  /**
   * OSO-1034: what the create page proposes is made with the group, in its
   * transaction. A SKJULT group on purpose: its creator reads it only through
   * the membership `createGroup` just wrote, so every later part has to run
   * after that row exists.
   */
  // OSO-1174: the create page's step 6 and Faner.
  it("takes anonymous and public posts and who adds emojis at creation", async () => {
    const res = await write("POST", "/api/v1/groups", "stranger", {
      name: uniq("Familien"),
      privacyLevel: "secret_group",
      allowAnonymousPosts: true,
      allowPublicPosts: false,
      customEmojisWhoCanAdd: "members",
    });
    expect(res.statusCode).toBe(201);
    expect(res.json<{ data: Record<string, unknown> }>().data).toMatchObject({
      allowAnonymousPosts: true,
      allowPublicPosts: false,
      customEmojisWhoCanAdd: "members",
    });
  });

  it("makes the rules, the chat and the sub-groups with the group", async () => {
    const res = await write("POST", "/api/v1/groups", "stranger", {
      name: uniq("Forening"),
      privacyLevel: "secret_group",
      hiddenTabs: ["medier", "undergrupper"],
      documentsWhoCanUpload: "moderators_only",
      customEmojisEnabled: false,
      rules: [{ title: "Vær venlig", body: "  " }, { title: "Ingen reklame", body: "Heller ikke for andre foreninger." }],
      chat: true,
      subGroups: [{ name: "Bestyrelsen", privacyLevel: "public_group" }],
    });
    expect(res.statusCode).toBe(201);
    const group = res.json<{
      data: { id: number; hiddenTabs: string[]; documentsWhoCanUpload: string; customEmojisEnabled: boolean };
    }>().data;
    // A sub-group made here is never behind a hidden tab.
    expect(group.hiddenTabs).toEqual(["medier"]);
    expect(group.documentsWhoCanUpload).toBe("moderators_only");
    // The Emojier tab, unticked on the create page.
    expect(group.customEmojisEnabled).toBe(false);

    const rules = await admin<{ title: string; body: string | null; position: number }[]>`
      SELECT title, body, position FROM group_rules WHERE group_id = ${group.id} ORDER BY position`;
    expect(rules).toEqual([
      { title: "Vær venlig", body: null, position: 1 },
      { title: "Ingen reklame", body: "Heller ikke for andre foreninger.", position: 2 },
    ]);

    const seats = await admin<{ user_id: string }[]>`
      SELECT p.user_id FROM conversations c
        JOIN conversation_participants p ON p.conversation_id = c.id
       WHERE c.group_id = ${group.id}`;
    expect(seats.map((r) => Number(r.user_id))).toEqual([stranger.id]);

    // D7: the privacy asked for (no longer raised to the parent's); D5:
    // members-only by default; the creator is its admin.
    const subs = await admin<{ name: string; privacy_level: string; requires_approval: boolean; audience: string; role: string }[]>`
      SELECT g.name, g.privacy_level, g.requires_approval, g.audience, m.role FROM groups g
        JOIN memberships m ON m.group_id = g.id AND m.user_id = ${stranger.id}
       WHERE g.parent_id = ${group.id}`;
    expect(subs).toEqual([
      { name: "Bestyrelsen", privacy_level: "public_group", requires_approval: false, audience: "members_only", role: "admin" },
    ]);
  });

  it("makes nothing extra when nothing extra is asked for", async () => {
    const res = await write("POST", "/api/v1/groups", "stranger", { name: uniq("Bare gruppen") });
    const id = res.json<{ data: { id: number } }>().data.id;
    const [counts] = await admin<{ rules: number; chats: number; subs: number }[]>`
      SELECT (SELECT count(*)::int FROM group_rules WHERE group_id = ${id}) AS rules,
             (SELECT count(*)::int FROM conversations WHERE group_id = ${id}) AS chats,
             (SELECT count(*)::int FROM groups WHERE parent_id = ${id}) AS subs`;
    expect(counts).toEqual({ rules: 0, chats: 0, subs: 0 });
  });

  it("makes sub-groups with a second-level group, and refuses them on a third, naming the field", async () => {
    const ok = await write("POST", "/api/v1/groups", "parentAdmin", {
      name: uniq("Undergruppe"),
      parentGroupId: parentG.id,
      subGroups: [{ name: "Underunder", privacyLevel: "private_group", audience: "open" }],
    });
    expect(ok.statusCode).toBe(201);
    const made = ok.json<{ data: { id: number } }>().data;
    const [sub] = await admin<{ audience: string; privacy_level: string }[]>`
      SELECT audience, privacy_level FROM groups WHERE parent_id = ${made.id}`;
    expect(sub).toEqual({ audience: "open", privacy_level: "private_group" });

    const res = await write("POST", "/api/v1/groups", "owner", {
      name: uniq("Undergruppe"),
      parentGroupId: childG.id,
      subGroups: [{ name: "For dybt", privacyLevel: "private_group" }],
    });
    expect(res.statusCode).toBe(422);
    const error = res.json<{ error: { code: string; fields: { path: string }[] } }>().error;
    expect(error.code).toBe("groupTooDeep");
    expect(error.fields.map((f) => f.path)).toEqual(["subGroups"]);
  });

  /**
   * FLIPPED ON PURPOSE BY OSO-932: a Skjult parent was a 422 "does not
   * exist". Its shell now opens by id like a private group's, so it is a
   * parent the caller can see and does not administer — the 403 — while an id
   * nothing has is still the 422.
   */
  it("refuses a Skjult parent the caller does not administer, and 422s one that does not exist", async () => {
    const res = await write("POST", "/api/v1/groups", "stranger", {
      name: uniq("Skjult foraelder"),
      parentGroupId: secretG.id,
    });
    expect(res.statusCode).toBe(403);
    const missing = await write("POST", "/api/v1/groups", "stranger", {
      name: uniq("Ingen foraelder"),
      parentGroupId: 999_999_999,
    });
    expect(missing.statusCode).toBe(422);
  });

  it("refuses the Discourse-era body key by name, and a bad location token", async () => {
    /**
     * D2: `parent_category_id` is gone and `parentGroupId` replaced it. A
     * strict body makes the old name a REFUSAL rather than a silently ignored
     * field, which is what would otherwise happen to a caller that had not
     * been updated — the group would be created at the top level and nobody
     * would be told.
     *
     * An unknown BODY key is `422 validationFailed` with the key named in
     * `fields`, where an unknown QUERY parameter is `400 unknownParameter`
     * (§1.4). That split is `fromIssues` in src/http/problems.ts and it is
     * deliberate: a query string is part of the address, a body is content.
     */
    const unknown = await write("POST", "/api/v1/groups", "stranger", {
      name: uniq("X"),
      parent_category_id: 1,
    });
    expect(unknown.statusCode).toBe(422);
    const fields = unknown.json<{ error: { fields: { code: string }[] } }>().error.fields;
    expect(fields.some((f) => f.code === "unknownParameter")).toBe(true);

    const location = await write("POST", "/api/v1/groups", "stranger", {
      name: uniq("X"),
      baseLocation: "Nørrebro",
    });
    expect(location.statusCode).toBe(422);
  });
});

describe("PATCH /api/v1/groups/{ref}", () => {
  it("updates settings for an admin and answers the whole group", async () => {
    const res = await write("PATCH", `/api/v1/groups/${publicG.slug}`, "owner", {
      description: "Ny beskrivelse",
      hiddenTabs: ["medier"],
    });
    expect(res.statusCode).toBe(200);
    const group = res.json<{ data: Record<string, unknown> }>().data;
    expect(group.description).toBe("Ny beskrivelse");
    expect(group.hiddenTabs).toEqual(["medier"]);

    // A hidden tab is hidden for EVERYONE, so every viewer who sees the tab
    // row must be told which (OSO-837) — it was `null` for non-moderators, and
    // every tab showed. A member, a signed-in non-member and a signed-out
    // viewer of a public group: none of them is a moderator, none may be gated.
    for (const who of ["member", "stranger", undefined]) {
      const res = await get(`/api/v1/groups/${publicG.slug}`, who);
      expect(res.json<{ data: { hiddenTabs: unknown } }>().data.hiddenTabs, who ?? "anonymous").toEqual([
        "medier",
      ]);
    }
  });

  /**
   * A DESCRIPTION IS MARKDOWN (OSO-1226), rendered on read by the post
   * pipeline: the heading, list and link the settings editor writes come
   * back as HTML and as blocks, and a plain description written before that
   * keeps its line break.
   */
  it("renders the description as markdown, html and blocks, for every reader", async () => {
    const description = "Vi mødes om tirsdagen.\nAlle er velkomne.\n\n## Husk\n\n- Handsker\n- [Kort](https://ogtal.dk)";
    await write("PATCH", `/api/v1/groups/${publicG.slug}`, "owner", { description });
    const group = (await get(`/api/v1/groups/${publicG.slug}`)).json<{
      data: { description: string; descriptionHtml: string; descriptionBlocks: { type: string }[] };
    }>().data;
    expect(group.description).toBe(description);
    expect(group.descriptionHtml).toContain("<p>Vi mødes om tirsdagen.<br />\nAlle er velkomne.</p>");
    expect(group.descriptionHtml).toContain("<h2>Husk</h2>");
    expect(group.descriptionHtml).toContain('<a href="https://ogtal.dk"');
    expect(group.descriptionBlocks.map((b) => b.type)).toEqual(["paragraph", "heading", "list"]);

    await write("PATCH", `/api/v1/groups/${publicG.slug}`, "owner", { description: "  " });
    const cleared = (await get(`/api/v1/groups/${publicG.slug}`)).json<{ data: Record<string, unknown> }>().data;
    expect([cleared.descriptionHtml, cleared.descriptionBlocks]).toEqual([null, null]);
  });

  /**
   * Rendered on every read of every group, the directory list included, so
   * its length is capped where it is written (review round 1): four
   * megabytes took 2.7 seconds of the event loop on each read.
   */
  it("caps the description at 10,000 characters, on create and on edit", async () => {
    const long = "a".repeat(10_001);
    for (const res of [
      await write("PATCH", `/api/v1/groups/${publicG.slug}`, "owner", { description: long }),
      await write("POST", "/api/v1/groups", "stranger", { name: uniq("lang"), description: long }),
    ]) {
      expect(res.statusCode).toBe(422);
      const error = res.json<{ error: { fields: { path: string; message: string }[] } }>().error;
      expect(error.fields[0]).toMatchObject({
        path: "description",
        message: "Beskrivelsen kan højst være 10.000 tegn.",
      });
    }
    expect(
      (await write("PATCH", `/api/v1/groups/${publicG.slug}`, "owner", { description: "a".repeat(10_000) })).statusCode,
    ).toBe(200);
  });

  /**
   * OSO-594: an admin's own cards under "Om", written whole and rendered by
   * the server (raw HTML escaped, never trusted), seen by whoever sees the
   * description; a card without a title is refused by name.
   */
  it("saves sidebar cards whole, rendered as markdown, for every reader of the group", async () => {
    const cards = [
      { title: "Nyttige links", body: "- [Kort](https://ogtal.dk)\n- <script>x</script>" },
      // Both kinds of list survive save + read (Niels' feedback: the web editor wrote them as nothing).
      { title: "FAQ", body: "**Hvornår?** Tirsdag.\n\n1. Mød op\n2. Hils på" },
    ];
    const saved = await write("PATCH", `/api/v1/groups/${publicG.slug}`, "owner", { sidebarCards: cards });
    expect(saved.statusCode).toBe(200);
    type Card = { title: string; body: string; bodyHtml: string; bodyBlocks: { type: string }[] };
    expect(saved.json<{ data: { sidebarCards: Card[] } }>().data.sidebarCards).toHaveLength(2);
    // A list row carries them too, rendered: clients seed one group's document from it.
    const listed = (await get(`/api/v1/groups?q=${publicG.slug}`)).json<{ data: { slug: string; sidebarCards: Card[] }[] }>().data;
    const row = listed.find((r) => r.slug === String(publicG.id));
    expect(row?.sidebarCards.map((c) => c.title)).toEqual(["Nyttige links", "FAQ"]);
    expect(row?.sidebarCards[1]!.bodyHtml).toContain("<strong>Hvornår?</strong>");
    // A save of another field leaves them be.
    await write("PATCH", `/api/v1/groups/${publicG.slug}`, "owner", { requiresApproval: false });
    const read = (await get(`/api/v1/groups/${publicG.slug}`)).json<{ data: { sidebarCards: Card[] } }>().data;
    expect(read.sidebarCards.map((c) => [c.title, c.body])).toEqual(cards.map((c) => [c.title, c.body]));
    expect(read.sidebarCards[0]!.bodyHtml).toContain('<a href="https://ogtal.dk"');
    expect(read.sidebarCards[0]!.bodyHtml).not.toContain("<script>");
    expect(read.sidebarCards[1]!.bodyHtml).toContain("<strong>Hvornår?</strong>");
    expect(read.sidebarCards[0]!.bodyHtml).toMatch(/^<ul>\n<li><a href="https:\/\/ogtal\.dk"/);
    expect(read.sidebarCards[1]!.bodyHtml).toContain("<ol>\n<li>Mød op</li>\n<li>Hils på</li>\n</ol>");
    expect(read.sidebarCards[0]!.bodyBlocks.map((b) => b.type)).toEqual(["list"]);
    expect(read.sidebarCards[1]!.bodyBlocks.map((b) => b.type)).toEqual(["paragraph", "list"]);

    const blank = await write("PATCH", `/api/v1/groups/${publicG.slug}`, "owner", {
      sidebarCards: [{ title: " ", body: "x" }],
    });
    expect(blank.statusCode).toBe(422);
    expect(blank.json<{ error: { fields: { message: string }[] } }>().error.fields[0]!.message).toBe(
      "Hvert kort skal have en titel.",
    );

    await write("PATCH", `/api/v1/groups/${publicG.slug}`, "owner", { sidebarCards: [] });
    expect((await get(`/api/v1/groups/${publicG.slug}`)).json<{ data: { sidebarCards: Card[] } }>().data.sidebarCards).toEqual([]);
  });

  /**
   * OSO-1487: the description and the cards are written with the post editor,
   * which offers `@`-mentions, and are rendered on read, so a mention is
   * resolved on read too: a name and a profile link, in the HTML and the
   * blocks (the app draws those), on the group and on a list row. An id that
   * names no live account stays literal, as in a post.
   */
  it("resolves mentions in the description and the cards to names", async () => {
    const mention = `Spørg @[${member.id}] eller @[999999999999]`;
    const saved = await write("PATCH", `/api/v1/groups/${publicG.slug}`, "owner", {
      description: mention,
      sidebarCards: [{ title: "Kontakt", body: mention }],
    });
    expect(saved.statusCode).toBe(200);
    type Rendered = { html: string; blocks: { type: string; content?: { type: string; userId?: number; name?: string }[] }[] };
    const check = ({ html, blocks }: Rendered) => {
      expect(html).toContain(`data-user-id="${member.id}">@Medlem</a>`);
      expect(html).toContain("@[999999999999]");
      expect(blocks[0]!.content).toContainEqual({ type: "mention", userId: member.id, name: "Medlem" });
    };
    type G = {
      slug: string;
      descriptionHtml: string;
      descriptionBlocks: Rendered["blocks"];
      sidebarCards: { bodyHtml: string; bodyBlocks: Rendered["blocks"] }[];
    };
    const one = (await get(`/api/v1/groups/${publicG.slug}`)).json<{ data: G }>().data;
    const listed = (await get(`/api/v1/groups?q=${publicG.slug}`)).json<{ data: G[] }>().data;
    const row = listed.find((r) => r.slug === String(publicG.id))!;
    for (const g of [one, row]) {
      check({ html: g.descriptionHtml, blocks: g.descriptionBlocks });
      check({ html: g.sidebarCards[0]!.bodyHtml, blocks: g.sidebarCards[0]!.bodyBlocks });
    }
    await write("PATCH", `/api/v1/groups/${publicG.slug}`, "owner", { description: "", sidebarCards: [] });
  });

  /**
   * OSO-1510: two list cards beside the text card. The server renders them on
   * read as links, for the viewer: a sub-group or a picked group they may not
   * see is left out (Skjult, members-only, deleted, missing), a list card with
   * nothing left is not sent to them, and only an administrator gets the
   * stored `groupIds` (and the empty card) back to edit.
   */
  it("renders Undergrupper and Anbefalede grupper cards for the viewer", async () => {
    const top = await createGroup({ privacyLevel: "public_group", name: uniq("Top") });
    await createMembership(owner.id, top.id, { role: "admin" });
    const open = await createGroup({ name: uniq("Aaben [x]"), parentId: top.id });
    const only = await createGroup({ name: uniq("Kun medlemmer"), parentId: top.id, audience: "members_only" });
    const gone = await createGroup({ name: uniq("Slettet") });
    await updateGroupRow(gone.id, { deleted_at: new Date().toISOString() });

    const cards = [
      { title: "Om os", body: "Hej" },
      { kind: "subgroups", title: "Undergrupper", body: "ignored" },
      { kind: "groups", title: "Anbefalede grupper", groupIds: [secretG.id, publicG.id, gone.id, MISSING, publicG.id] },
      { kind: "groups", title: "Kun skjulte", groupIds: [secretG.id] },
    ];
    const saved = await write("PATCH", `/api/v1/groups/${top.id}`, "owner", { sidebarCards: cards });
    expect(saved.statusCode).toBe(200);

    type Card = { kind: string; title: string; body: string; bodyHtml: string; bodyBlocks: unknown[]; groups?: { id: number }[]; groupIds?: number[] };
    const read = async (who?: string) => (await get(`/api/v1/groups/${top.id}`, who)).json<{ data: { sidebarCards: Card[] } }>().data.sidebarCards;

    const anon = await read();
    expect(anon.map((c) => [c.kind, c.title])).toEqual([
      ["text", "Om os"],
      ["subgroups", "Undergrupper"],
      ["groups", "Anbefalede grupper"],
    ]);
    expect(anon[1]!.groups!.map((g) => g.id)).toEqual([open.id]);
    expect(anon[1]!.body).toBe("");
    // A link per group, the name escaped rather than read as markdown.
    expect(anon[1]!.bodyHtml).toContain(`<a href="/grupper/${open.id}">${open.name}</a>`);
    expect(anon[1]!.bodyBlocks).toHaveLength(1);
    expect(anon[2]!.groups!.map((g) => g.id)).toEqual([publicG.id]);
    expect(anon[2]!.groupIds).toBeUndefined();
    expect(anon[2]!.bodyHtml).not.toContain(String(secretG.id));

    const own = await read("owner");
    expect(own.map((c) => c.title)).toEqual(["Om os", "Undergrupper", "Anbefalede grupper", "Kun skjulte"]);
    expect(own[1]!.groups!.map((g) => g.id).sort()).toEqual([open.id, only.id].sort());
    expect(own[2]!.groups!.map((g) => g.id)).toEqual([secretG.id, publicG.id]);
    // Stored as picked, the duplicate dropped: what an editor sends back.
    expect(own[2]!.groupIds).toEqual([secretG.id, publicG.id, gone.id, MISSING]);

    // A list row carries the same rendering.
    const listed = (await get(`/api/v1/groups?parent=none&q=${encodeURIComponent(top.name)}`)).json<{ data: { id: number; sidebarCards: Card[] }[] }>().data;
    expect(listed.find((g) => g.id === top.id)?.sidebarCards.map((c) => c.title)).toEqual(["Om os", "Undergrupper", "Anbefalede grupper"]);

    // Each kind is checked for what it needs.
    for (const [card, message] of [
      [{ kind: "groups", title: "Tom" }, "Vælg mindst én gruppe til kortet."],
      [{ title: "Tekst" }, "Hvert kort skal have en tekst."],
      [{ kind: "andet", title: "X", body: "y" }, null],
    ] as const) {
      const res = await write("PATCH", `/api/v1/groups/${top.id}`, "owner", { sidebarCards: [card] });
      expect(res.statusCode).toBe(422);
      if (message) expect(res.json<{ error: { fields: { message: string }[] } }>().error.fields[0]!.message).toBe(message);
    }
  });

  it("refuses a member with 403 — a denied WRITE on a visible thing (§1.5)", async () => {
    const res = await write("PATCH", `/api/v1/groups/${publicG.slug}`, "member", {
      description: "nej",
    });
    expect(res.statusCode).toBe(403);
  });

  it("still 404s a secret group for a stranger, at the guard", async () => {
    const denied = await write("PATCH", `/api/v1/groups/${secretG.slug}`, "stranger", {
      description: "nej",
    });
    const missing = await write("PATCH", `/api/v1/groups/${MISSING}`, "stranger", {
      description: "nej",
    });
    expect(denied.statusCode).toBe(404);
    expect(strip(denied.body)).toBe(strip(missing.body));
  });

  it("names a server-owned field rather than ignoring it (§1.7)", async () => {
    const res = await write("PATCH", `/api/v1/groups/${publicG.slug}`, "owner", {
      memberCount: 9999,
    });
    expect(res.statusCode).toBe(400);
    const error = res.json<{ error: { code: string; fields: { path: string }[] } }>()
      .error;
    expect(error.code).toBe("readOnlyField");
    expect(error.fields.map((f) => f.path)).toEqual(["memberCount"]);
  });

  it("forces requiresApproval when a group stops being public", async () => {
    const group = await createGroup({ privacyLevel: "public_group", slug: uniq("skift") });
    await createMembership(owner.id, group.id, { role: "admin" });
    const res = await write("PATCH", `/api/v1/groups/${group.slug}`, "owner", {
      privacyLevel: "private_group",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ data: { requiresApproval: boolean } }>().data.requiresApproval).toBe(
      true,
    );
  });

  it("refuses the removed rulesText BY NAME, not as an anonymous unknown key (OSO-648)", async () => {
    const res = await write("PATCH", `/api/v1/groups/${publicG.slug}`, "owner", {
      rulesText: "Vær sød",
    });
    expect(res.statusCode).toBe(400);
    const error = res.json<{ error: { code: string; fields: { path: string }[] } }>()
      .error;
    expect(error.code).toBe("readOnlyField");
    expect(error.fields.map((f) => f.path)).toEqual(["rulesText"]);
  });

  it("has no way to turn federation on — O-23 removed the feature", async () => {
    const res = await write("PATCH", `/api/v1/groups/${publicG.slug}`, "owner", {
      activityPubEnabled: true,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("readOnlyField");
  });

  it("corresponds to can.administer in both directions", async () => {
    const asMember = await get(`/api/v1/groups/${publicG.slug}`, "member");
    expect(
      asMember.json<{ data: { can: { administer: boolean } } }>().data.can.administer,
    ).toBe(false);
    expect(
      (await write("PATCH", `/api/v1/groups/${publicG.slug}`, "member", { name: "x" }))
        .statusCode,
    ).toBe(403);

    const asOwner = await get(`/api/v1/groups/${publicG.slug}`, "owner");
    expect(
      asOwner.json<{ data: { can: { administer: boolean } } }>().data.can.administer,
    ).toBe(true);
    expect(
      (
        await write("PATCH", `/api/v1/groups/${publicG.slug}`, "owner", {
          name: publicG.name,
        })
      ).statusCode,
    ).toBe(200);
  });
});

describe("DELETE /api/v1/groups/{ref}", () => {
  it("deletes for an admin, 204 and no body", async () => {
    const doomed = await createGroup({ slug: uniq("doemt") });
    await createMembership(owner.id, doomed.id, { role: "admin" });

    const res = await write("DELETE", `/api/v1/groups/${doomed.slug}`, "owner");
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe("");
    expect((await get(`/api/v1/groups/${doomed.slug}`, "owner")).statusCode).toBe(404);
  });

  /**
   * THE HAPPY PATH ABOVE DELETES AN EMPTY GROUP, AND NOBODY DELETES AN EMPTY
   * GROUP (OSO-562). The route tears nothing down itself — it deletes one row
   * and trusts the foreign keys — so the only thing that proves the teardown
   * is a group owning a row in every table that points at it: posts and their
   * comments, an attachment, a reaction, a bookmark, a mention, a poll with a
   * vote, an event with an RSVP and a comment, a document, a custom emoji, a
   * cover image, a notification, a notification override, an invite, an
   * invite link somebody joined through, a broadcast, a DM report, a
   * moderation flag, a blocked word and a stat snapshot.
   *
   * The two `restrict` foreign keys are what the last assertion is for: the
   * document, the emoji and the attachment hold uploads that must NOT be
   * dragged down with them, and the rows holding them have to cascade away
   * first for the delete to be permitted at all.
   */
  it("deletes a group that owns a row in every table that points at it", async () => {
    const doomed = await createGroup({ slug: uniq("fyldt") });
    await createMembership(owner.id, doomed.id, { role: "admin" });
    await createMembership(member.id, doomed.id);

    const coverUpload = await createUpload();
    await updateGroupRow(doomed.id, { cover_image_id: coverUpload });

    const post = await createPost({
      groupId: doomed.id,
      authorId: owner.id,
      bodyRaw: "Et opslag",
    });
    const comment = await createPost({
      groupId: doomed.id,
      authorId: member.id,
      bodyRaw: "Svar",
      parentId: post,
    });
    const attachment = await createUpload();
    await attachUpload(post, attachment);
    await admin`INSERT INTO reactions (post_id, user_id, emoji) VALUES (${post}, ${member.id}, '👍')`;
    await admin`INSERT INTO bookmarks (user_id, post_id) VALUES (${member.id}, ${post})`;
    await admin`INSERT INTO post_mentions (post_id, user_id) VALUES (${post}, ${member.id})`;

    const poll = Number(
      (
        await admin<{ id: number }[]>`
          INSERT INTO polls (post_id) VALUES (${post}) RETURNING id`
      )[0]!.id,
    );
    const option = Number(
      (
        await admin<{ id: number }[]>`
          INSERT INTO poll_options (poll_id, digest, html)
          VALUES (${poll}, ${uniq("digest")}, 'Ja') RETURNING id`
      )[0]!.id,
    );
    await admin`
      INSERT INTO poll_votes (poll_id, poll_option_id, user_id)
      VALUES (${poll}, ${option}, ${member.id})`;

    const event = await seedEvent({ authorId: owner.id, groupIds: [doomed.id] });
    await seedRsvp(event.id, member.id);
    await seedEventComment({
      eventId: event.id,
      groupId: doomed.id,
      authorId: member.id,
      body: "Jeg kommer",
    });

    const documentUpload = await createUpload();
    await createDocument({ groupId: doomed.id, uploadId: documentUpload });
    const emojiUpload = await createUpload();
    await createCustomEmoji({ groupId: doomed.id, uploadId: emojiUpload });

    await admin`
      INSERT INTO notifications (user_id, notification_type, actor_id, group_id,
                                 root_post_id, post_id)
      VALUES (${member.id}, 1, ${owner.id}, ${doomed.id}, ${post}, ${comment})`;
    await admin`
      INSERT INTO group_notification_overrides (user_id, group_id, muted)
      VALUES (${member.id}, ${doomed.id}, true)`;
    await admin`
      INSERT INTO invites (group_id, invited_by_id, email, token_hash)
      VALUES (${doomed.id}, ${owner.id}, ${`${uniq("invitee")}@example.test`},
              ${uniq("invite-token")})`;
    const link = Number(
      (
        await admin<{ id: number }[]>`
          INSERT INTO group_invite_links (group_id, created_by_id, token_hash)
          VALUES (${doomed.id}, ${owner.id}, ${uniq("link-token")})
          RETURNING id`
      )[0]!.id,
    );
    await admin`
      INSERT INTO group_invite_link_joins (link_id, user_id)
      VALUES (${link}, ${member.id})`;

    const broadcast = Number(
      (
        await admin<{ id: number }[]>`
          INSERT INTO broadcasts (parent_group_id, author_id, body_raw)
          VALUES (${doomed.id}, ${owner.id}, 'Til alle') RETURNING id`
      )[0]!.id,
    );
    await admin`UPDATE posts SET broadcast_id = ${broadcast} WHERE id = ${post}`;

    await createDmReport({
      groupId: doomed.id,
      reportedUserId: stranger.id,
      reportedById: member.id,
    });
    await createModerationFlag({
      postId: post,
      groupId: doomed.id,
      flaggedById: member.id,
    });
    await admin`INSERT INTO moderation_words (group_id, word) VALUES (${doomed.id}, 'spam')`;
    await admin`
      INSERT INTO group_stat_snapshots (group_id, captured_on, members)
      VALUES (${doomed.id}, '2026-08-01', 2)`;

    const res = await write("DELETE", `/api/v1/groups/${doomed.slug}`, "owner");
    expect(res.statusCode).toBe(204);

    const left = await admin<
      { posts: number; memberships: number; effective: number }[]
    >`
      SELECT (SELECT count(*)::int FROM posts       WHERE group_id = ${doomed.id}) AS posts,
             (SELECT count(*)::int FROM memberships WHERE group_id = ${doomed.id}) AS memberships,
             (SELECT count(*)::int FROM effective_memberships
                WHERE group_id = ${doomed.id})                                     AS effective`;
    expect(left[0]).toEqual({ posts: 0, memberships: 0, effective: 0 });

    // The files outlive the rows that pointed at them: those foreign keys are
    // `restrict`, and deleting a group is not deleting an upload.
    const uploads = await admin<{ count: number }[]>`
      SELECT count(*)::int AS count FROM uploads
       WHERE id IN (${coverUpload}, ${attachment}, ${documentUpload}, ${emojiUpload})`;
    expect(uploads[0]!.count).toBe(4);
  });

  it("refuses a group that still has sub-groups", async () => {
    const res = await write("DELETE", `/api/v1/groups/${parentG.slug}`, "owner");
    expect(res.statusCode).toBe(422);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("validationFailed");
  });

  it("refuses a moderator with 403", async () => {
    const res = await write("DELETE", `/api/v1/groups/${publicG.slug}`, "moderator");
    expect(res.statusCode).toBe(403);
  });
});

// GET /groups/{ref}/stats — the admin-gated READ, and the 404 rule

describe("GET /api/v1/groups/{ref}/stats", () => {
  it("answers an admin, declares the aggregate scope, and is named in camelCase", async () => {
    const res = await get(`/api/v1/groups/${publicG.slug}/stats`, "owner");
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      data: Record<string, unknown>;
      meta: { scope?: string };
    }>();
    expect(body.meta.scope).toBe("administrative");
    expect(body.data.groupId).toBe(publicG.id);
    // Nothing named after Discourse survives the port (D2).
    expect(body.data).not.toHaveProperty("category_id");
    expect(Array.isArray(body.data.members)).toBe(true);
    expect(Array.isArray(body.data.activity)).toBe(true);
  });

  it("is the SAME 404 for every principal below the gate", async () => {
    const missing = await get(`/api/v1/groups/${MISSING}/stats`, "member");
    expect(missing.statusCode).toBe(404);

    for (const who of ["member", "moderator", "stranger", undefined]) {
      const res = await get(`/api/v1/groups/${publicG.slug}/stats`, who);
      expect(res.statusCode, `stats as ${who ?? "anonymous"}`).toBe(404);
      expect(strip(res.body), `stats body as ${who ?? "anonymous"}`).toBe(
        strip(missing.body),
      );
    }
  });
});

describe("GET /api/v1/groups/{ref}/attachments", () => {
  it("returns attachments, with renditions and the post they hang off", async () => {
    const res = await get(`/api/v1/groups/${publicG.slug}/attachments`, "member");
    expect(res.statusCode).toBe(200);
    const rows = res.json<{
      data: {
        id: number;
        kind: string;
        postId: number;
        renditions: { thumb: string; grid: string } | null;
        author: { id: number } | null;
      }[];
    }>().data;
    expect(rows.length).toBe(3);

    const image = rows.find((r) => r.kind === "image" && r.postId === attachedPostId)!;
    // A REAL thumbnail, not the original with a comment saying so.
    expect(image.renditions).not.toBeNull();
    expect(image.renditions!.thumb).not.toBe(image.renditions!.grid);
    expect(image.author!.id).toBe(owner.id);

    // A video has no renditions — a URL that 404s is worse than a null.
    expect(rows.find((r) => r.kind === "video")!.renditions).toBeNull();
  });

  it("hides an anonymous post's author (author: null, never a sentinel)", async () => {
    const res = await get(`/api/v1/groups/${publicG.slug}/attachments`, "member");
    const row = res
      .json<{ data: { postId: number; author: unknown }[] }>()
      .data.find((r) => r.postId === anonPostId)!;
    expect(row.author).toBeNull();
  });

  it("?kind= narrows, and an unknown kind is a 400", async () => {
    const images = await get(
      `/api/v1/groups/${publicG.slug}/attachments?kind=image`,
      "member",
    );
    expect(
      images.json<{ data: { kind: string }[] }>().data.every((r) => r.kind === "image"),
    ).toBe(true);

    expect(
      (await get(`/api/v1/groups/${publicG.slug}/attachments?kind=pdf`, "member"))
        .statusCode,
    ).toBe(400);
  });

  it("pages, and refuses a cursor from the other kind filter", async () => {
    const first = await get(
      `/api/v1/groups/${publicG.slug}/attachments?limit=1`,
      "member",
    );
    const page = first.json<{ page: { nextCursor: string; hasMore: boolean } }>().page;
    expect(page.hasMore).toBe(true);

    const next = await get(
      `/api/v1/groups/${publicG.slug}/attachments?limit=1&cursor=${encodeURIComponent(page.nextCursor)}`,
      "member",
    );
    expect(next.statusCode).toBe(200);
    expect(next.json<{ data: { id: number }[] }>().data[0]!.id).not.toBe(
      first.json<{ data: { id: number }[] }>().data[0]!.id,
    );

    const mismatched = await get(
      `/api/v1/groups/${publicG.slug}/attachments?kind=image&limit=1&cursor=${encodeURIComponent(page.nextCursor)}`,
      "member",
    );
    expect(mismatched.statusCode).toBe(400);
  });

  it("is the CONTENT rule: a private group's gallery is a 404 for a stranger", async () => {
    const denied = await get(`/api/v1/groups/${privateG.slug}/attachments`, "stranger");
    const missing = await get(`/api/v1/groups/${MISSING}/attachments`, "stranger");
    expect(denied.statusCode).toBe(404);
    expect(strip(denied.body)).toBe(strip(missing.body));
  });
});

// PATCH /groups/{ref} — the fields it says it takes, it takes

/**
 * §1.7's whole point is that a field is written, or refused BY NAME. A body
 * key the schema accepts, the read-only check waves through and the patch
 * assembly forgets is the third thing — a 200 that changed nothing — and it
 * is indistinguishable from success to the settings form that sent it.
 */
describe("PATCH /api/v1/groups/{ref} — every accepted field is applied", () => {
  it("applies the cover image too — the one writable key with a lookup behind it", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("forside") });
    await createMembership(owner.id, g.id, { role: "admin" });
    // OWNED by the caller: `requireGroupCover` matches on `user_id`, which is the
    // check behind `attachmentNotOwned`.
    const upload = await createUpload();
    await admin`UPDATE uploads SET user_id = ${owner.id} WHERE id = ${upload}`;

    const res = await write("PATCH", `/api/v1/groups/${g.slug}`, "owner", {
      coverImageUploadId: upload,
    });
    expect(res.statusCode).toBe(200);
    const set = res.json<{ data: { coverImageUrl: string | null; coverThumbUrl: string | null; coverThumbUrl2x: string | null } }>().data;
    expect(set.coverImageUrl).not.toBeNull();
    // The same cover, small, for list rows.
    expect(set.coverThumbUrl).toContain(`/${upload}/s96`);
    expect(set.coverThumbUrl2x).toContain(`/${upload}/s240`);
    // And its square, for the sidebar and every list row (OSO-1429).
    const square = res.json<{ data: { coverSquareUrl: string | null; coverSquareUrl2x: string | null } }>().data;
    expect(square.coverSquareUrl).toContain(`/${upload}/sq96`);
    expect(square.coverSquareUrl2x).toContain(`/${upload}/sq192`);
    const stored = await admin<{ cover_image_id: number | null }[]>`
      SELECT cover_image_id FROM groups WHERE id = ${g.id}`;
    expect(Number(stored[0]!.cover_image_id)).toBe(upload);

    const cleared = await write("PATCH", `/api/v1/groups/${g.slug}`, "owner", {
      coverImageUploadId: null,
    });
    expect(cleared.json<{ data: { coverImageUrl: string | null } }>().data.coverImageUrl).toBeNull();
  });

  it("applies every OTHER writable key it accepts, in one body", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("alle") });
    await createMembership(owner.id, g.id, { role: "admin" });

    const body = {
      name: "Nyt navn",
      description: "Ny beskrivelse",
      requiresApproval: true,
      applicationQuestions: ["Hvorfor?"],
      moderationMode: "approval_mode",
      allowAnonymousPosts: true,
      customEmojisEnabled: true,
      customEmojisWhoCanAdd: "admins_only",
      hiddenTabs: ["medier"],
      baseLocation: "kommune:0101",
    };
    const res = await write("PATCH", `/api/v1/groups/${g.slug}`, "owner", body);
    expect(res.statusCode).toBe(200);
    const data = res.json<{ data: Record<string, unknown> }>().data;
    for (const [key, value] of Object.entries(body)) {
      expect(data[key], key).toEqual(value);
    }
  });
});

/**
 * OSO-2229: a group's cover is shown with the group, a public group's to
 * anyone, so the upload must have been made FOR a cover: on an update,
 * `cover` in this group; on a create, `avatar` (what the create forms declare,
 * the group having no id yet). `legacy` rows pass (the test above). Anything
 * else is refused with the same answer as an upload that is not the caller's.
 */
describe("a group cover must have been uploaded as one (OSO-2229)", () => {
  let coverMaker: SeededUser;
  beforeAll(async () => {
    coverMaker = await createUser({ name: uniq("Forsidemager") });
    cookies.coverMaker = await signIn(coverMaker.id);
  });

  const ownUpload = async (scopeType: string, scopeId: number | null): Promise<number> => {
    const id = await createUpload();
    await admin`
      UPDATE uploads SET user_id = ${coverMaker.id}, scope_type = ${scopeType}, scope_id = ${scopeId}
       WHERE id = ${id}`;
    return id;
  };
  const refused = (res: { statusCode: number; json: <T>() => T }) => {
    expect(res.statusCode).toBe(422);
    const error = res.json<{ error: { code: string; fields: { path: string }[] } }>().error;
    expect(error.code).toBe("attachmentNotOwned");
    expect(error.fields.map((f) => f.path)).toEqual(["coverImageUploadId"]);
  };

  it("POST refuses a conversation's file and a `cover` upload, and takes one uploaded as `avatar`", async () => {
    for (const wrong of [await ownUpload("conversation", 1), await ownUpload("cover", publicG.id)]) {
      refused(
        await write("POST", "/api/v1/groups", "coverMaker", {
          name: uniq("Forside"),
          coverImageUploadId: wrong,
        }),
      );
    }

    const cover = await ownUpload("avatar", null);
    const res = await write("POST", "/api/v1/groups", "coverMaker", {
      name: uniq("Forside"),
      coverImageUploadId: cover,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json<{ data: { coverImageUrl: string | null } }>().data.coverImageUrl).not.toBeNull();
  });

  it("PATCH refuses a conversation's file, an `avatar` upload and another group's cover, and takes this group's", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("forside") });
    await createMembership(coverMaker.id, g.id, { role: "admin" });
    const patch = (coverImageUploadId: number) =>
      write("PATCH", `/api/v1/groups/${g.slug}`, "coverMaker", { coverImageUploadId });
    const storedCover = async () =>
      (await admin<{ cover_image_id: number | null }[]>`
        SELECT cover_image_id FROM groups WHERE id = ${g.id}`)[0]!.cover_image_id;

    refused(await patch(await ownUpload("conversation", 1)));
    refused(await patch(await ownUpload("avatar", null)));
    refused(await patch(await ownUpload("cover", publicG.id)));
    expect(await storedCover()).toBeNull();

    const cover = await ownUpload("cover", g.id);
    expect((await patch(cover)).statusCode).toBe(200);
    expect(Number(await storedCover())).toBe(cover);
  });
});

// The approval badge belongs to whoever can open the queue

describe("GET /api/v1/groups/{ref} — pendingCounts.requests", () => {
  it("gives the count to a MODERATOR, who may now open the queue and approve", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("koe") });
    await createMembership(owner.id, g.id, { role: "admin" });
    await createMembership(moderator.id, g.id, { role: "moderator" });
    await createMembership(member.id, g.id);
    await createMembership(stranger.id, g.id, { status: "pending" });

    type Counts = { pendingCounts: { requests: number | null } | null };
    const asMod = await get(`/api/v1/groups/${g.slug}`, "moderator");
    expect(asMod.json<{ data: Counts }>().data.pendingCounts?.requests).toBe(1);

    // And the read it is a badge for really is open to them.
    expect(
      (await get(`/api/v1/groups/${g.slug}/members?status=pending`, "moderator")).statusCode,
    ).toBe(200);

    // Admin unchanged; a plain member still gets no counters at all.
    expect(
      (await get(`/api/v1/groups/${g.slug}`, "owner")).json<{ data: Counts }>().data
        .pendingCounts?.requests,
    ).toBe(1);
    expect(
      (await get(`/api/v1/groups/${g.slug}`, "member")).json<{ data: Counts }>().data
        .pendingCounts,
    ).toBeNull();
  });
});

// THE ATTACHMENT REPUBLICATION (batch-5 critical)

/**
 * Widening a group must not republish a private event's files.
 *
 * The invariant "a file written into a private event's discussion is not
 * visible to people the event refuses" was enforced on two WRITE paths —
 * `POST /events/{id}/posts` refuses the attachment, `PATCH /events/{id}` has a
 * post-condition — and reachable through a third that neither can see:
 * `PATCH /api/v1/groups/{ref}` writing `privacyLevel: "public_group"`.
 *
 * A GUARD YOU CAN FORGET TO ADD IS NOT AN INVARIANT, so the fix is on the READ
 * side. `listGroupAttachmentsPage` and `listGroupMediaPosts` keyed on
 * `p.group_id` with no container predicate, and `referencedAndVisible`'s
 * `post_attachments` branch in src/data/media.ts — the ACL on the BYTES — was
 * likewise `postVisible(pst.group_id)`. All three now carry
 * `postContainerVisible`, so the widening simply cannot republish anything:
 * the event key is still `eventVisible` and the file follows its own subject.
 *
 * The widening below is performed through the REAL route, because that is the
 * path the invariant was reachable through.
 */
describe("widening a group does not republish a private event's attachments", () => {
  let eventGroup: SeededGroup;
  let eventUploadId: number;
  let groupUploadId: number;

  beforeAll(async () => {
    eventGroup = await createGroup({
      privacyLevel: "private_group",
      slug: uniq("begivenhedsgruppe"),
    });
    await createMembership(owner.id, eventGroup.id, { role: "admin" });
    await createMembership(member.id, eventGroup.id);

    const [evt] = await admin<{ id: number }[]>`
      INSERT INTO events (author_id, title, starts_at, is_private)
      VALUES (${owner.id}, 'Lukket begivenhed', now() + interval '3 days', true)
      RETURNING id`;
    const eventId = Number(evt!.id);
    await admin`
      INSERT INTO event_groups (event_id, group_id) VALUES (${eventId}, ${eventGroup.id})`;

    const [post] = await admin<{ id: number }[]>`
      INSERT INTO posts (container_type, container_id, group_id, author_id,
                         body_raw, body_html)
      VALUES ('event', ${eventId}, ${eventGroup.id}, ${member.id},
              'Med billede', '<p>Med billede</p>')
      RETURNING id`;
    eventUploadId = await createUpload({ filename: "hemmelig-fil.jpg" });
    await attachUpload(Number(post!.id), eventUploadId, 0, "image");

    // The control: an ORDINARY group post in the same group, which the
    // widening genuinely does republish and which must keep working.
    const ordinary = await createPost({
      groupId: eventGroup.id,
      authorId: member.id,
      bodyRaw: "Almindeligt opslag",
    });
    groupUploadId = await createUpload({ filename: "almindelig-fil.jpg" });
    await attachUpload(ordinary, groupUploadId, 0, "image");
  });

  const uploadIds = (res: { json: <T>() => T }) =>
    res.json<{ data: { uploadId: number }[] }>().data.map((a) => a.uploadId);

  it("keeps the event's file out of the gallery once the group turns public", async () => {
    const widened = await write("PATCH", `/api/v1/groups/${eventGroup.slug}`, "owner", {
      privacyLevel: "public_group",
    });
    expect(widened.statusCode).toBe(200);

    const anon = await get(`/api/v1/groups/${eventGroup.slug}/attachments`);
    expect(anon.statusCode).toBe(200);
    // The ordinary post's file IS now public — that is what widening means.
    expect(uploadIds(anon)).toContain(groupUploadId);
    // The private event's file is NOT.
    expect(uploadIds(anon)).not.toContain(eventUploadId);

    // …and a signed-in stranger is told the same thing.
    const outsider = await get(`/api/v1/groups/${eventGroup.slug}/attachments`, "stranger");
    expect(uploadIds(outsider)).not.toContain(eventUploadId);
  });

  it("keeps it out of the group's gallery for a member too — event pictures stay on the event (2026-10-07)", async () => {
    const mine = await get(`/api/v1/groups/${eventGroup.slug}/attachments`, "member");
    expect(mine.statusCode).toBe(200);
    expect(uploadIds(mine)).not.toContain(eventUploadId);
  });

  /**
   * THE ACL ON THE BYTES. `referencedAndVisible` decides whether
   * `/theta/media/{id}` serves the file at all; it followed the post's
   * denormalised `group_id` too, so the widening re-tiered the upload itself.
   */
  it("withholds the BYTES from an anonymous caller", async () => {
    /**
     * Asserted against `mediaRepo.resolveMedia` rather than against
     * `/theta/media/{id}`, because the route also has to find the file in
     * storage and these fixtures have no bytes on disk — a 404 there would
     * prove nothing. `verdict.visible` IS the ACL, and it is the single value
     * the route turns into "serve" or "404".
     */
    const denied = await withData(ANONYMOUS, (ctx) =>
      mediaRepo.resolveMedia(ctx, eventUploadId),
    );
    expect(denied?.verdict.visible ?? false).toBe(false);

    // The ordinary post's file IS public now, so the refusal is about the
    // event and not about the predicate refusing everything.
    const served = await withData(ANONYMOUS, (ctx) =>
      mediaRepo.resolveMedia(ctx, groupUploadId),
    );
    expect(served?.verdict.visible).toBe(true);
    expect(served?.verdict.tier).toBe("public");

    // …and a member, whom the event admits, still gets it.
    const mine = await withData({ id: member.id, isStaff: false }, (ctx) =>
      mediaRepo.resolveMedia(ctx, eventUploadId),
    );
    expect(mine?.verdict.visible).toBe(true);
  });

  /**
   * RETIRED BY STEP 4. This asserted the same two rows through the LEGACY
   * gallery, `GET /theta/groups/:id/media`, on the grounds that it "reads the
   * same rows through a different query" — a second query being the reason the
   * assertion was worth making twice. That query and its route are deleted;
   * `GET /api/v1/groups/{ref}/attachments` is the only reader of those rows
   * now and the two tests above are its assertion, per principal. Nothing
   * moved, because nothing was lost: the ACL half is pinned against
   * `mediaRepo.resolveMedia` directly, which is the predicate BOTH queries
   * were being checked against.
   */
});

describe("GET /api/v1/group-count", () => {
  const count = async (query = "", who?: string) => {
    const res = await get(`/api/v1/group-count${query}`, who);
    expect(res.statusCode).toBe(200);
    return res.json<{ data: { total: number; withoutLocation: number } }>().data;
  };

  it("counts the groups the facet counts: its rows' sum, and its null row as those with no place", async () => {
    await createGroup({ privacyLevel: "public_group", slug: uniq("taelles") });
    const placed = await createGroup({ privacyLevel: "public_group", slug: uniq("taelles-sted") });
    await updateGroupRow(placed.id, { base_location: "kommune:0101" });
    forgetGroupLocationFacets();
    const rows = await allFacets();
    forgetGroupLocationFacets();
    expect(await count()).toEqual({
      total: rows.reduce((sum, r) => sum + r.groupCount, 0),
      withoutLocation: rows.find((r) => r.location === null)?.groupCount ?? 0,
    });
  });

  it("takes the search, as /groups does", async () => {
    const found = await createGroup({ privacyLevel: "public_group", slug: uniq("taellesoeg"), name: "Tællesøgeklubben" });
    await updateGroupRow(found.id, { base_location: "kommune:0101" });
    forgetGroupLocationFacets();
    expect(await count("?q=tællesøge")).toEqual({ total: 1, withoutLocation: 0 });
  });

  it("counts no Skjult group for someone outside it", async () => {
    const before = await count();
    await createGroup({ privacyLevel: "secret_group", slug: uniq("skjult-taelles") });
    forgetGroupLocationFacets();
    expect((await count()).total).toBe(before.total);
  });
});
