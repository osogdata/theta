import type { FastifyInstance } from "fastify";
import { PEOPLE_PER_DAY } from "../src/modules/users/people-allowance.ts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql, type SQL } from "drizzle-orm";
import { ANONYMOUS, cancellable, withData } from "../src/data/context.ts";
import { discoveryRepo } from "../src/data/index.ts";
import { toPrefixTsQuery } from "../src/modules/discovery/tsquery.ts";
import { serializeSearchHit } from "../src/modules/discovery/serialize.ts";
import { buildServer } from "../src/server.ts";
import { config } from "../src/config.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createPost,
  createUser,
  uniq,
  wireGroup,
  type SeededGroup,
  type SeededUser,
} from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * SEARCH — spec §2.13 #120/#121
 *
 * What this file pins beyond "the routes work":
 *
 *  1. THE ANSWER DEPENDS ON THE VIEWER, which is why the route is
 *     `viewerScoped` and not `public`. The SAME query string returns a private
 *     group's post to its member and does not return it to a stranger or to
 *     anonymous — and returns it to NEITHER for a secret group, whose shell is
 *     not findable either (Q5). This is the PR #107 regression test on the
 *     search path, which is the path PR #107 actually leaked through.
 *
 *  2. SEARCH AGREES WITH THE READ. Anything `/search` hands back must be
 *     openable at the address it publishes, by the same principal. A hit a
 *     different route 404s is the exact defect the last three batches shipped,
 *     so every visibility case here is asserted against `GET /posts/{id}` and
 *     `GET /groups/{ref}` as well.
 *
 *  3. THE RANK FORMULA, which had to be invented (§1.4 makes it server-owned)
 *     and is published in `GET /meta`. A formula nobody pins is a formula that
 *     changes silently.
 *
 *  4. THE HETEROGENEOUS CURSOR. A group with id 5 and a post with id 5 are
 *     both "id 5", so the keyset is `(rank, resultType, id)` — pinned by a
 *     fixture where a group and a post SHARE a rank, which is the only shape
 *     that catches an id-only tiebreak.
 *
 *  5. PEOPLE COME ONLY WHEN ASKED FOR (OSO-1427): `types=…,users`, ranked
 *     into the same list; who can be found and in what order is the describe
 *     at the end of this file.
 *
 * ONE THING THIS FILE CANNOT SEE, stated so nobody assumes it can. The group
 * arm's `groupExists` predicate and the `groups_select` RLS policy agree on
 * every case reachable from here, so a bug in the predicate alone is INVISIBLE
 * to a black-box test — which is exactly what happened: the predicate was
 * silently `WHERE g.id = g.id` (the visibility helpers alias `groups AS g`
 * internally and shadowed the outer alias) and every assertion below still
 * passed, because RLS was doing the work. It was caught by a 500 from an
 * unrelated `?types=groups` request. The fix is in `searchRanked`; a test that
 * distinguishes the two layers would have to run with RLS disabled, which
 * `test/acl-rls-backstop.test.ts` owns.
 */

let app: FastifyInstance;

let member: SeededUser;
let stranger: SeededUser;
let siteAdmin: SeededUser;

let publicG: SeededGroup;
let privateG: SeededGroup;
let secretG: SeededGroup;

let publicPostId: number;
let privatePostId: number;
let hiddenPostId: number;
let deletedPostId: number;
let commentId: number;

let publicEventId: number;
let privateEventId: number;

const cookies: Record<string, string> = {};
const TERM = "klimazebra";

const get = (url: string, user?: SeededUser) =>
  app.inject({
    method: "GET",
    url,
    ...(user ? { headers: { cookie: cookies[user.id]! } } : {}),
  });

const ids = (body: { data: { resultType: string; id: number }[] }) =>
  body.data.map((hit) => `${hit.resultType}:${hit.id}`);

async function seedEvent(input: {
  title: string;
  groupId: number;
  isPrivate: boolean;
  authorId: number;
}): Promise<number> {
  const rows = await admin<{ id: number }[]>`
    INSERT INTO events (author_id, title, starts_at, is_private)
    VALUES (${input.authorId}, ${input.title}, now() + interval '7 days',
            ${input.isPrivate})
    RETURNING id`;
  const id = Number(rows[0]!.id);
  await admin`
    INSERT INTO event_groups (event_id, group_id) VALUES (${id}, ${input.groupId})`;
  return id;
}

beforeAll(async () => {
  app = await buildServer();
  await app.ready();

  member = await createUser({ name: `${TERM} Medlem` });
  stranger = await createUser({ name: `${TERM} Fremmed` });
  siteAdmin = await createUser({ name: "Siteadmin", admin: true });

  publicG = await createGroup({
    name: `${TERM} Åben gruppe`,
    privacyLevel: "public_group",
    slug: uniq("aaben"),
  });
  privateG = await createGroup({
    name: `${TERM} Privat gruppe`,
    privacyLevel: "private_group",
    slug: uniq("privat"),
  });
  secretG = await createGroup({
    name: `${TERM} Hemmelig gruppe`,
    privacyLevel: "secret_group",
    slug: uniq("hemmelig"),
  });

  await createMembership(member.id, publicG.id, { role: "member" });
  await createMembership(member.id, privateG.id, { role: "member" });
  await createMembership(member.id, secretG.id, { role: "member" });

  publicPostId = await createPost({
    groupId: publicG.id,
    authorId: member.id,
    bodyRaw: `Et opslag om ${TERM} i en åben gruppe`,
  });
  privatePostId = await createPost({
    groupId: privateG.id,
    authorId: member.id,
    bodyRaw: `Et opslag om ${TERM} i en privat gruppe`,
  });

  // The four conditions `posts_search_danish_idx` carries, each with a row
  // that must NOT come back.
  const hidden = await admin<{ id: number }[]>`
    INSERT INTO posts (container_type, container_id, group_id, author_id,
                       body_raw, body_html, hidden_at)
    VALUES ('group', ${publicG.id}, ${publicG.id}, ${member.id},
            ${`Skjult ${TERM}`}, ${`<p>Skjult ${TERM}</p>`}, now())
    RETURNING id`;
  hiddenPostId = Number(hidden[0]!.id);

  const removed = await admin<{ id: number }[]>`
    INSERT INTO posts (container_type, container_id, group_id, author_id,
                       body_raw, body_html, deleted_at)
    VALUES ('group', ${publicG.id}, ${publicG.id}, ${member.id},
            ${`Slettet ${TERM}`}, ${`<p>Slettet ${TERM}</p>`}, now())
    RETURNING id`;
  deletedPostId = Number(removed[0]!.id);

  commentId = await createPost({
    groupId: publicG.id,
    authorId: member.id,
    bodyRaw: `En kommentar om ${TERM}`,
    parentId: publicPostId,
  });

  publicEventId = await seedEvent({
    title: `${TERM} fest`,
    groupId: publicG.id,
    isPrivate: false,
    authorId: member.id,
  });
  privateEventId = await seedEvent({
    title: `${TERM} internt møde`,
    groupId: privateG.id,
    isPrivate: true,
    authorId: member.id,
  });

  for (const user of [member, stranger, siteAdmin]) {
    cookies[user.id] = await signIn(user.id);
  }
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

describe("search providers", () => {
  it("keeps legacy cursors in shadow, rejects cross-provider cursors in both directions", async () => {
    const cfg = config(), original = cfg.THETA_SEARCH_PROVIDER;
    const url = `/api/v1/search?q=${TERM}&limit=1`;
    try {
      cfg.THETA_SEARCH_PROVIDER = "legacy";
      const legacy = (await get(url, member)).json().page.nextCursor;
      cfg.THETA_SEARCH_PROVIDER = "shadow";
      expect((await get(`${url}&cursor=${legacy}`, member)).statusCode).toBe(200);
      cfg.THETA_SEARCH_PROVIDER = "corpus";
      expect((await get(`${url}&cursor=${legacy}`, member)).json().error.code).toBe("cursorMismatch");
      const next = (await get(url, member)).json().page.nextCursor;
      cfg.THETA_SEARCH_PROVIDER = "legacy";
      expect((await get(`${url}&cursor=${next}`, member)).json().error.code).toBe("cursorMismatch");
    } finally { cfg.THETA_SEARCH_PROVIDER = original; }
  });

  it("pages five kinds and highlights original accents without exposing HTML metadata", async () => {
    const cfg = config(), original = cfg.THETA_SEARCH_PROVIDER;
    const name = "Zébracafé";
    const g = await createGroup({ name });
    await createMembership(member.id, g.id);
    const user = await createUser({ name });
    const post = await createPost({ groupId: g.id, authorId: member.id, bodyRaw: name, bodyHtml: `<p title='zqhiddenfield'>${name}</p>` });
    const comment = await createPost({ groupId: g.id, authorId: member.id, parentId: post, bodyRaw: name.normalize("NFD") });
    const event = await seedEvent({ title: name, groupId: g.id, authorId: member.id, isPrivate: false });
    try {
      cfg.THETA_SEARCH_PROVIDER = "corpus";
      const url = "/api/v1/search?q=ZEBRACAFE&types=posts,comments,events,users,groups";
      const found: string[] = [];
      let cursor = "";
      for (let i=0; i<6; i++) {
        const page = (await get(`${url}&limit=1${cursor}`, member)).json();
        found.push(...ids(page));
        if (!page.page.hasMore) break;
        cursor = `&cursor=${encodeURIComponent(page.page.nextCursor)}`;
      }
      expect(found.sort()).toEqual([`group:${g.id}`,`user:${user.id}`,`event:${event}`,`post:${post}`,`comment:${comment}`].sort());
      const hits = (await get(`${url}&inGroup=${g.id}`, member)).json();
      expect(ids(hits).sort()).toEqual([`event:${event}`,`post:${post}`,`comment:${comment}`].sort());
      const snippet = hits.data.find((r: { id: number }) => r.id === post).snippet;
      expect(snippet.text.slice(snippet.highlights[0].start, snippet.highlights[0].end)).toBe(name);
      expect(ids((await get('/api/v1/search?q=zqhiddenfield', member)).json())).toEqual([]);
      expect(ids((await get(`/api/v1/search?q=${encodeURIComponent(name.normalize('NFD'))}&types=posts,comments`, member)).json()).sort())
        .toEqual([`post:${post}`,`comment:${comment}`].sort());
    } finally { cfg.THETA_SEARCH_PROVIDER = original; }
  });
});

describe("GET /api/v1/search", () => {
  it("returns one ranked list discriminated by resultType", async () => {
    const res = await get(`/api/v1/search?q=${TERM}`, member);
    expect(res.statusCode).toBe(200);

    const body = res.json();
    const kinds = new Set(body.data.map((hit: { resultType: string }) => hit.resultType));
    expect(kinds).toContain("post");
    expect(kinds).toContain("group");
    expect(kinds).toContain("event");
    // §1.3: no `total`, ever.
    expect(body.page).not.toHaveProperty("total");
    expect(body.page.limit).toBe(20);
    // The vocabulary drops `topics` (DS14): there are posts, not topics.
    expect(body).not.toHaveProperty("topics");
  });

  it("carries a permalink each hit can actually be opened at", async () => {
    const res = await get(`/api/v1/search?q=${TERM}`, member);
    const hits = res.json().data as {
      resultType: string;
      id: number;
      permalink: string;
      slug?: string;
      group?: { slug: string };
    }[];

    const post = hits.find((h) => h.resultType === "post" && h.id === publicPostId)!;
    expect(post.permalink).toBe(`/grupper/${publicG.id}/opslag/${publicPostId}`);

    const group = hits.find((h) => h.resultType === "group" && h.id === publicG.id)!;
    expect(group.permalink).toBe(`/grupper/${publicG.id}`);

    const event = hits.find((h) => h.resultType === "event" && h.id === publicEventId)!;
    expect(event.permalink).toBe(`/begivenheder/${publicEventId}`);
  });

  /**
   * THE HEADLINE. Same query string, three principals, three different bodies
   * — and each one agrees with what the resource's own route will serve.
   */
  it("scopes every arm to the viewer, and agrees with the resource routes", async () => {
    const asMember = ids((await get(`/api/v1/search?q=${TERM}`, member)).json());
    const asStranger = ids((await get(`/api/v1/search?q=${TERM}`, stranger)).json());
    const asAnon = ids((await get(`/api/v1/search?q=${TERM}`)).json());

    // A member of the private group sees its post, its shell and its event.
    expect(asMember).toContain(`post:${privatePostId}`);
    expect(asMember).toContain(`group:${privateG.id}`);
    expect(asMember).toContain(`event:${privateEventId}`);

    // A stranger sees the private group's SHELL (that is how it is applied to
    // — Q5) and neither its posts nor its private event.
    expect(asStranger).toContain(`group:${privateG.id}`);
    expect(asStranger).not.toContain(`post:${privatePostId}`);
    expect(asStranger).not.toContain(`event:${privateEventId}`);

    // A SECRET group does not exist for anyone outside it — not even its shell.
    expect(asMember).toContain(`group:${secretG.id}`);
    expect(asStranger).not.toContain(`group:${secretG.id}`);
    expect(asAnon).not.toContain(`group:${secretG.id}`);

    // …and the same is true anonymously for the private group's content.
    expect(asAnon).toContain(`group:${privateG.id}`);
    expect(asAnon).not.toContain(`post:${privatePostId}`);

    // POSTS ONLY FROM THE VIEWER'S OWN GROUPS (2026-10-20): a public group's
    // post is found by its member, not by a stranger, and signed out by nobody.
    expect(asMember).toContain(`post:${publicPostId}`);
    expect(asStranger).not.toContain(`post:${publicPostId}`);
    expect(asAnon.filter((id) => id.startsWith("post:"))).toEqual([]);

    /**
     * THE CORRESPONDENCE, both directions. What search returned must open;
     * what it withheld must 404 at the resource's own address. A search that
     * hands back a post `GET /posts/{id}` refuses is the leak this whole
     * design exists to prevent.
     */
    expect((await get(`/api/v1/posts/${privatePostId}`, member)).statusCode).toBe(200);
    expect((await get(`/api/v1/posts/${privatePostId}`, stranger)).statusCode).toBe(404);
    expect((await get(`/api/v1/groups/${privateG.slug}`, stranger)).statusCode).toBe(200);
    expect((await get(`/api/v1/groups/${secretG.slug}`, stranger)).statusCode).toBe(404);
  });

  it("gives platform staff no ambient read bypass (ruling 3)", async () => {
    // A site admin who was never added to the secret group must not find it,
    // because `GET /groups/{ref}` will not open it for them either.
    const asAdmin = ids((await get(`/api/v1/search?q=${TERM}`, siteAdmin)).json());
    expect(asAdmin).not.toContain(`group:${secretG.id}`);
    expect(asAdmin).not.toContain(`post:${privatePostId}`);
    expect((await get(`/api/v1/groups/${secretG.slug}`, siteAdmin)).statusCode).toBe(404);
  });

  it("excludes hidden, deleted and comment rows from the post arm", async () => {
    const hits = ids((await get(`/api/v1/search?q=${TERM}`, member)).json());
    // The four conditions in `posts_search_danish_idx`'s partial predicate.
    // Dropping one of them is both a leak AND a sequential scan of every post.
    expect(hits).not.toContain(`post:${hiddenPostId}`);
    expect(hits).not.toContain(`post:${deletedPostId}`);
    expect(hits).not.toContain(`post:${commentId}`);
    expect(hits).toContain(`post:${publicPostId}`);
  });

  /**
   * THE RANK, which is invented rather than ported and is therefore only as
   * stable as this test. `/meta` publishes the sentence; this pins the
   * behaviour it describes.
   */
  it("ranks a name prefix above a name substring above a body match", async () => {
    const term = uniq("rangterm").replace(/[^a-z]/g, "");
    const prefixGroup = await createGroup({
      name: `${term}gruppen`,
      privacyLevel: "public_group",
      slug: uniq("praefiks"),
    });
    // Posts are found only in the searcher's own groups.
    await createMembership(member.id, prefixGroup.id, { role: "member" });
    const substringGroup = await createGroup({
      name: `Foreningen ${term} og venner`,
      privacyLevel: "public_group",
      slug: uniq("delstreng"),
    });
    const bodyPost = await createPost({
      groupId: prefixGroup.id,
      authorId: member.id,
      bodyRaw: `Her nævner vi ${term} i en brødtekst`,
    });

    const res = await get(`/api/v1/search?q=${term}`, member);
    const order = ids(res.json());

    expect(order.indexOf(`group:${prefixGroup.id}`)).toBeLessThan(
      order.indexOf(`group:${substringGroup.id}`),
    );
    expect(order.indexOf(`group:${substringGroup.id}`)).toBeLessThan(
      order.indexOf(`post:${bodyPost}`),
    );

    const meta = await get("/api/v1/meta");
    expect(meta.json().data.policy.searchRankFormula).toContain("prefix match");
  });

  it("labels a titleless post with its body, never a blank (DS1)", async () => {
    const term = uniq("titelloes").replace(/[^a-z]/g, "");
    const id = await createPost({
      groupId: publicG.id,
      authorId: member.id,
      bodyRaw: `Denne tekst om ${term} er ikke en overskrift, men den skal stå der`,
    });

    const res = await get(`/api/v1/search?q=${term}`, member);
    const hit = res.json().data.find(
      (h: { resultType: string; id: number }) =>
        h.resultType === "post" && h.id === id,
    );
    expect(hit.title).not.toBe("");
    expect(hit.title).toContain(term);
    // Capped at 80 characters plus the ellipsis the truncation adds.
    expect(hit.title.length).toBeLessThanOrEqual(81);
  });

  it("prefers the author's own title when there is one", async () => {
    const term = uniq("medtitel").replace(/[^a-z]/g, "");
    const rows = await admin<{ id: number }[]>`
      INSERT INTO posts (container_type, container_id, group_id, author_id,
                         title, body_raw, body_html)
      VALUES ('group', ${publicG.id}, ${publicG.id}, ${member.id},
              ${`Overskrift om ${term}`}, ${`Brødtekst om ${term}`},
              ${`<p>Brødtekst om ${term}</p>`})
      RETURNING id`;
    const id = Number(rows[0]!.id);

    const res = await get(`/api/v1/search?q=${term}`, member);
    const hit = res.json().data.find(
      (h: { resultType: string; id: number }) =>
        h.resultType === "post" && h.id === id,
    );
    expect(hit.title).toBe(`Overskrift om ${term}`);
    // OSO-499: the same title, said to be one — a row draws it as its heading.
    expect(hit.postTitle).toBe(`Overskrift om ${term}`);
  });

  /**
   * THE HETEROGENEOUS TIEBREAK. Every row here shares one rank (all are name
   * prefix matches or all body matches), so `(rank, id)` alone would let a
   * group and a post with the same id collide and the page would repeat or
   * drop one. Paged one row at a time, the union must yield each row exactly
   * once.
   */
  it("pages a mixed result set exactly once per row", async () => {
    const term = uniq("markoer").replace(/[^a-z]/g, "");
    const g1 = await createGroup({
      name: `${term} en`,
      privacyLevel: "public_group",
      slug: uniq("m1"),
    });
    // Posts are found only in the searcher's own groups.
    await createMembership(member.id, g1.id, { role: "member" });
    await createGroup({
      name: `${term} to`,
      privacyLevel: "public_group",
      slug: uniq("m2"),
    });
    await seedEvent({
      title: `${term} begivenhed`,
      groupId: publicG.id,
      isPrivate: false,
      authorId: member.id,
    });
    await createPost({
      groupId: publicG.id,
      authorId: member.id,
      bodyRaw: `Noget om ${term} her`,
    });
    await createPost({
      groupId: g1.id,
      authorId: member.id,
      bodyRaw: `Endnu noget om ${term}`,
    });

    const all = ids((await get(`/api/v1/search?q=${term}&limit=100`, member)).json());
    expect(all.length).toBeGreaterThanOrEqual(5);

    const walked: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 20; i += 1) {
      const url = `/api/v1/search?q=${term}&limit=1${
        cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""
      }`;
      const page = await get(url, member);
      expect(page.statusCode).toBe(200);
      walked.push(...ids(page.json()));
      cursor = page.json().page.nextCursor;
      if (!cursor) break;
    }

    expect(walked).toEqual(all);
    expect(new Set(walked).size).toBe(walked.length);
  });

  it("refuses a cursor from a different term or a different type set", async () => {
    const first = await get(`/api/v1/search?q=${TERM}&limit=1`, member);
    const cursor = first.json().page.nextCursor as string;

    const otherTerm = await get(
      `/api/v1/search?q=andet&limit=1&cursor=${encodeURIComponent(cursor)}`,
      member,
    );
    expect(otherTerm.statusCode).toBe(400);
    expect(otherTerm.json().error.code).toBe("cursorMismatch");

    const otherTypes = await get(
      `/api/v1/search?q=${TERM}&types=groups&limit=1&cursor=${encodeURIComponent(cursor)}`,
      member,
    );
    expect(otherTypes.statusCode).toBe(400);
  });

  it("treats ?types= as a set, and does not query an arm it was not asked for", async () => {
    const groupsOnly = await get(`/api/v1/search?q=${TERM}&types=groups`, member);
    expect(
      groupsOnly.json().data.every((h: { resultType: string }) => h.resultType === "group"),
    ).toBe(true);

    const two = await get(`/api/v1/search?q=${TERM}&types=posts,events`, member);
    expect(
      two.json().data.every((h: { resultType: string }) =>
        ["post", "event"].includes(h.resultType),
      ),
    ).toBe(true);

    // The same set in a different order is the SAME query, so a cursor from
    // one must work on the other.
    const a = await get(`/api/v1/search?q=${TERM}&types=posts,events&limit=1`, member);
    const b = await get(
      `/api/v1/search?q=${TERM}&types=events,posts&limit=1&cursor=${encodeURIComponent(
        a.json().page.nextCursor,
      )}`,
      member,
    );
    expect(b.statusCode).toBe(200);
  });

  /**
   * People are a type now (OSO-1427) but not a default one: a client that
   * predates the arm never asks, so it never meets one. `GET /users` keeps
   * its scope.
   */
  it("leaves people out unless ?types= asks for them, and GET /users keeps its scope", async () => {
    const res = await get(`/api/v1/search?q=${TERM}`, member);
    expect(res.statusCode).toBe(200);
    expect(ids(res.json()).some((id) => id.startsWith("user:"))).toBe(false);

    const people = await get(`/api/v1/search?q=${TERM}&types=users`, member);
    expect(people.statusCode).toBe(200);
    expect(ids(people.json())).toEqual([`user:${stranger.id}`]);

    const unscoped = await get(`/api/v1/users?q=${TERM}`, member);
    expect(unscoped.statusCode).toBe(400);
    expect(unscoped.json().error.code).toBe("scopeRequired");
  });

  it("refuses an unknown type by name", async () => {
    const res = await get(`/api/v1/search?q=${TERM}&types=grupper`, member);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.fields[0].message).toContain("grupper");
    // THE CLIENTS RELY ON THIS SHAPE (OSO-1583): a build that asks for a type
    // this server does not know asks again without it when the refusal is a
    // 4xx naming `types` (next-app/lib/searchTypes.ts).
    expect(res.json().error).toMatchObject({ code: "validationFailed", fields: [{ path: "types" }] });
  });

  it("runs a one-letter term", async () => {
    const res = await get(`/api/v1/search?q=${TERM[0]}&types=groups`, member);
    expect(res.statusCode).toBe(200);
    const titles: string[] = res.json().data.map((hit: { title: string }) => hit.title);
    expect(titles.length).toBeGreaterThan(0);
    for (const title of titles) expect(title.toLowerCase()).toContain(TERM[0]);
  });

  it("answers a blank term with an empty page, not a 400", async () => {
    const res = await get("/api/v1/search?q=%20%20", member);
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual([]);
    expect(res.json().page.hasMore).toBe(false);
    expect(res.json().page.nextCursor).toBeNull();
  });

  it("requires q, and refuses an unknown parameter (§1.4)", async () => {
    expect((await get("/api/v1/search", member)).statusCode).toBe(400);
    expect((await get(`/api/v1/search?q=${TERM}&sort=newest`, member)).statusCode).toBe(400);
  });

  it("does not let a wildcard in the term match everything", async () => {
    // `escapeLike`: without it "%" is "match anything" and the ILIKE arms
    // return the whole table.
    const res = await get("/api/v1/search?q=%25%25", member);
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual([]);
  });
});

/**
 * "SØG I {GRUPPE}" (OSO-1282). `?inGroup=` narrows the post and event arms to
 * one group and drops the groups arm. It only ever takes rows away: a scoped
 * search is a subset of the global one for the same viewer, and a group the
 * viewer may not read is an empty page — not a 403 or a 404 that would tell a
 * stranger whether a Skjult group exists.
 */
describe("GET /api/v1/search — inside one group (OSO-1282)", () => {
  const scoped = (group: { id: number }, user?: SeededUser, extra = "") =>
    get(`/api/v1/search?q=${TERM}&inGroup=${group.id}${extra}`, user);

  it("finds only that group's posts and events, and no groups", async () => {
    const res = await scoped(publicG, member);
    expect(res.statusCode).toBe(200);
    const hits = ids(res.json());
    expect(hits).toContain(`post:${publicPostId}`);
    expect(hits).toContain(`event:${publicEventId}`);
    expect(hits).not.toContain(`post:${privatePostId}`);
    expect(hits).not.toContain(`event:${privateEventId}`);
    expect(hits.filter((id) => id.startsWith("group:"))).toEqual([]);

    // The header's preview asks with `perType`; it is scoped the same way.
    const preview = ids((await scoped(publicG, member, "&perType=4")).json());
    expect(preview).toContain(`post:${publicPostId}`);
    expect(preview.every((id) => !id.startsWith("group:") && id !== `post:${privatePostId}`)).toBe(true);
  });

  it("never finds more than the global search finds for the same viewer", async () => {
    for (const user of [member, stranger, undefined]) {
      const global = new Set(ids((await get(`/api/v1/search?q=${TERM}&limit=100`, user)).json()));
      for (const group of [publicG, privateG, secretG]) {
        const hits = ids((await scoped(group, user, "&limit=100")).json());
        for (const hit of hits) expect(global).toContain(hit);
      }
    }
    // Signed out there are no posts, scoped or not.
    expect(ids((await scoped(publicG)).json()).filter((id) => id.startsWith("post:"))).toEqual([]);
  });

  it("answers a group the viewer may not read with an empty page, as for one that does not exist", async () => {
    // A public event that also hangs off the Skjult group: the stranger finds
    // it globally, through the public group, but scoping to the Skjult group
    // must not confirm that the group exists and holds it.
    // Its own word, so the other tests' counts of TERM's events stand.
    const term = uniq("faellesfest").replace(/[^a-z]/g, "");
    const shared = await seedEvent({ title: term, groupId: publicG.id, isPrivate: false, authorId: member.id });
    await admin`INSERT INTO event_groups (event_id, group_id) VALUES (${shared}, ${secretG.id})`;
    expect(ids((await get(`/api/v1/search?q=${term}`, stranger)).json())).toEqual([`event:${shared}`]);
    expect(ids((await get(`/api/v1/search?q=${term}&inGroup=${secretG.id}`, member)).json())).toEqual([`event:${shared}`]);
    for (const user of [stranger, undefined, siteAdmin]) {
      expect((await get(`/api/v1/search?q=${term}&inGroup=${secretG.id}`, user)).json().data).toEqual([]);
    }

    const missing = { id: 999_999_999_999 };
    for (const [group, user] of [
      [secretG, stranger],
      [secretG, undefined],
      [secretG, siteAdmin],
      [privateG, stranger],
      [privateG, undefined],
      [missing, stranger],
    ] as const) {
      const res = await scoped(group, user);
      expect(res.statusCode).toBe(200);
      expect(res.json().data).toEqual([]);
      expect(res.json().page.hasMore).toBe(false);
    }
  });

  it("refuses a cursor from another scope", async () => {
    const term = uniq("strikkeopskrift").replace(/[^a-z]/g, "");
    for (let i = 0; i < 2; i += 1) {
      await createPost({ groupId: publicG.id, authorId: member.id, bodyRaw: `${term} nummer ${i}` });
      await createPost({ groupId: privateG.id, authorId: member.id, bodyRaw: `${term} nummer ${i}` });
    }
    const page = (url: string) => get(url, member);
    const inPublic = await page(`/api/v1/search?q=${term}&inGroup=${publicG.id}&limit=1`);
    const cursor = encodeURIComponent(inPublic.json().page.nextCursor as string);
    const unscoped = await page(`/api/v1/search?q=${term}&limit=1`);
    const globalCursor = encodeURIComponent(unscoped.json().page.nextCursor as string);

    // The scoped walk pages within its group…
    const next = await page(`/api/v1/search?q=${term}&inGroup=${publicG.id}&limit=1&cursor=${cursor}`);
    expect(next.statusCode).toBe(200);
    expect(next.json().data.every((h: { group?: { id: number } }) => h.group?.id === publicG.id)).toBe(true);

    // …and its cursor is no good in another group, nor unscoped, nor the other way round.
    for (const url of [
      `/api/v1/search?q=${term}&inGroup=${privateG.id}&limit=1&cursor=${cursor}`,
      `/api/v1/search?q=${term}&limit=1&cursor=${cursor}`,
      `/api/v1/search?q=${term}&inGroup=${publicG.id}&limit=1&cursor=${globalCursor}`,
    ]) {
      const res = await page(url);
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe("cursorMismatch");
    }
  });

  it("refuses an inGroup that is not a group id", async () => {
    expect((await get(`/api/v1/search?q=${TERM}&inGroup=${publicG.slug}`, member)).statusCode).toBe(400);
  });
});

/**
 * SHORT TERMS AND THE HEADER'S PREVIEW (2026-10-19)
 *
 * A term of one or two characters is the start of a word being typed. Names
 * that START with it come first, and those that merely contain it are looked
 * for only when fewer than a page start with it; posts with a word starting
 * with it are listed newest first, unranked. Three characters and up is the
 * full, ranked search. `?perType=` is the header dropdown's request — the top
 * N of each type, cut per arm inside the one query.
 */
describe("GET /api/v1/search — short terms and perType", () => {
  // Neither letter is hex, so no `uniq()` suffix can contain the pair.
  const SHORT = "xq";
  let startsWith: SeededGroup;
  let inside: SeededGroup;
  let shortPost: number;
  let shortEvent: number;
  let insideEvent: number;

  beforeAll(async () => {
    startsWith = await createGroup({
      name: `${SHORT}vgruppen`,
      privacyLevel: "public_group",
      slug: uniq("kortpraefiks"),
    });
    // Posts are found only in the searcher's own groups.
    await createMembership(member.id, startsWith.id, { role: "member" });
    inside = await createGroup({
      name: `Foreningen ${SHORT}vgruppen`,
      privacyLevel: "public_group",
      slug: uniq("kortindeni"),
    });
    shortPost = await createPost({
      groupId: startsWith.id,
      authorId: member.id,
      bodyRaw: `Vi taler om ${SHORT}vord i dag`,
    });
    shortEvent = await seedEvent({
      title: `${SHORT}vfest`,
      groupId: startsWith.id,
      isPrivate: false,
      authorId: member.id,
    });
    insideEvent = await seedEvent({
      title: `Stor ${SHORT}vfest`,
      groupId: startsWith.id,
      isPrivate: false,
      authorId: member.id,
    });
  });

  it("lists names starting with a short term before names containing it", async () => {
    const res = await get(`/api/v1/search?q=${SHORT}&types=groups,events&limit=100`, member);
    const found = ids(res.json());
    for (const [first, second] of [
      [`group:${startsWith.id}`, `group:${inside.id}`],
      [`event:${shortEvent}`, `event:${insideEvent}`],
    ] as const) {
      expect(found).toContain(first);
      expect(found).toContain(second);
      expect(found.indexOf(first)).toBeLessThan(found.indexOf(second));
    }
    for (const h of res.json().data as { title: string }[]) {
      expect(h.title.toLowerCase()).toContain(SHORT);
    }
  });

  /**
   * EACH OF THE VIEWER'S GROUPS IS COUNTED ONCE. "People you know" weighs a
   * shared group by 1 / its member count; inlined into the join, the count of
   * a 30,000-member group ran once per membership row joined, and Søg took
   * 28 s at production's shape. The plan must keep `people_mine` as its own
   * materialized step.
   */
  it("counts the viewer's groups once for the people-you-know weight, not per person", async () => {
    const steps = await withData({ id: member.id, isStaff: false }, async (ctx) => {
      const names: string[] = [];
      const tx = new Proxy(ctx.tx, {
        get(target, prop) {
          if (prop !== "execute") return Reflect.get(target, prop);
          return async (query: SQL) => {
            if (!JSON.stringify(query).includes("people_mine")) return target.execute(query);
            const out = await target.execute<{ "QUERY PLAN": unknown }>(sql`EXPLAIN (FORMAT JSON) ${query}`);
            const walk = (node: Record<string, unknown>): void => {
              if (typeof node["Subplan Name"] === "string") names.push(node["Subplan Name"]);
              for (const child of (node["Plans"] as Record<string, unknown>[] | undefined) ?? []) walk(child);
            };
            walk((out[0]!["QUERY PLAN"] as { Plan: Record<string, unknown> }[])[0]!.Plan);
            return [];
          };
        },
      });
      await discoveryRepo.searchRanked(
        { viewer: ctx.viewer, tx },
        { mode: "legacy", term: TERM, tsQuery: toPrefixTsQuery(TERM), types: ["users"], limit: 20, after: null },
      );
      return names;
    });
    expect(steps).toContain("CTE people_mine");
  });

  /**
   * THE CONTAINS SCAN IS SKIPPED, NOT FILTERED. A black box cannot tell —
   * the contains rows rank below every prefix row either way, and paging on
   * reaches them — so this reads the plan: with a page's worth of prefix
   * matches the contains arm (the one with `NOT ILIKE`) is never executed.
   */
  it("looks for names containing a short term only when fewer than a page start with it", async () => {
    await createGroup({ name: `${SHORT}wklubben`, privacyLevel: "public_group", slug: uniq("kortto") });
    const containsLoops = (limit: number) =>
      withData(ANONYMOUS, async (ctx) => {
        let loops: number | undefined;
        const tx = new Proxy(ctx.tx, {
          get(target, prop) {
            if (prop !== "execute") return Reflect.get(target, prop);
            return async (query: SQL) => {
              if (!JSON.stringify(query).includes("hits AS")) return target.execute(query);
              const out = await target.execute<{ "QUERY PLAN": unknown }>(
                sql`EXPLAIN (ANALYZE, FORMAT JSON) ${query}`,
              );
              const walk = (node: Record<string, unknown>): void => {
                if (String(node["Filter"] ?? "").includes("!~~*")) loops = node["Actual Loops"] as number;
                for (const child of (node["Plans"] as Record<string, unknown>[] | undefined) ?? []) walk(child);
              };
              walk((out[0]!["QUERY PLAN"] as { Plan: Record<string, unknown> }[])[0]!.Plan);
              return [];
            };
          },
        });
        await discoveryRepo.searchRanked(
          { viewer: ctx.viewer, tx },
          { mode: "legacy", term: SHORT, tsQuery: toPrefixTsQuery(SHORT), types: ["groups"], limit, after: null },
        );
        return loops;
      });
    // Two names start with "xq": a page of one (cap 2) is full without the contains arm…
    expect(await containsLoops(1)).toBe(0);
    // …a page of twenty is not, and the contains arm fills it.
    expect(await containsLoops(20)).toBe(1);
    const page = ids((await get(`/api/v1/search?q=${SHORT}&types=groups&limit=20`, member)).json());
    expect(page).toContain(`group:${inside.id}`);
  });

  it("matches inside a name from three letters", async () => {
    const found = ids((await get(`/api/v1/search?q=${SHORT}v&limit=100`, member)).json());
    expect(found).toContain(`group:${inside.id}`);
    expect(found).toContain(`event:${insideEvent}`);
  });

  /**
   * ONE LETTER FINDS POSTS, NEWEST FIRST; THREE LETTERS RANK THEM. The older
   * post says the word five times, so `ts_rank` puts it first for the full
   * term — and the short term, which does not rank, puts the newer one first.
   */
  it("searches post bodies from one letter, newest first, and ranks them from three", async () => {
    const word = "xzrang";
    const older = await createPost({
      groupId: startsWith.id,
      authorId: member.id,
      bodyRaw: `${word} ${word} ${word} ${word} ${word}`,
    });
    const newer = await createPost({
      groupId: startsWith.id,
      authorId: member.id,
      bodyRaw: `En lang tekst med mange ord, hvor ${word} kun står én gang til sidst i den`,
    });
    await admin`UPDATE posts SET created_at = now() - interval '3 days' WHERE id = ${older}`;
    await admin`UPDATE posts SET created_at = now() - interval '1 day' WHERE id = ${newer}`;
    await admin`UPDATE posts SET created_at = now() - interval '2 days' WHERE id = ${shortPost}`;

    const ours = (found: string[]) =>
      found.filter((id) => [`post:${older}`, `post:${newer}`, `post:${shortPost}`].includes(id));

    const oneLetter = ids((await get(`/api/v1/search?q=x&types=posts&limit=100`, member)).json());
    expect(ours(oneLetter)).toEqual([`post:${newer}`, `post:${shortPost}`, `post:${older}`]);
    // Every short-term post shares the rank, so the page is newest first throughout.
    const page = await get(`/api/v1/search?q=x&types=posts&limit=100`, member);
    const times = (page.json().data as { createdAt: string }[]).map((h) => Date.parse(h.createdAt));
    expect(times).toEqual([...times].sort((a, b) => b - a));

    expect(ours(ids((await get(`/api/v1/search?q=${word}&types=posts`, member)).json()))).toEqual([
      `post:${older}`,
      `post:${newer}`,
    ]);
  });

  it("finds a post by a start that is a Danish stop word — the \"da\" of Danmark", async () => {
    const post = await createPost({
      groupId: startsWith.id,
      authorId: member.id,
      bodyRaw: "Demokrati i Danmark kræver omsorg for foreningerne",
    });
    for (const q of ["da", "de", "om", "for", "huse"]) {
      const found = ids((await get(`/api/v1/search?q=${q}&types=posts&limit=100`, member)).json());
      if (q === "huse") expect(found).not.toContain(`post:${post}`);
      else expect(found, q).toContain(`post:${post}`);
    }
  });

  it("pages a short term's posts newest first, exactly once per row", async () => {
    const all = ids((await get(`/api/v1/search?q=x&limit=100`, member)).json());
    expect(all.filter((id) => id.startsWith("post:")).length).toBeGreaterThanOrEqual(3);
    const walked: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 50; i += 1) {
      const page = await get(
        `/api/v1/search?q=x&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
        member,
      );
      expect(page.statusCode).toBe(200);
      walked.push(...ids(page.json()));
      cursor = page.json().page.nextCursor;
      if (!cursor) break;
    }
    expect(walked).toEqual(all);
  });

  it("gives each type its own top N with perType, in one page", async () => {
    // TERM matches three groups, events and posts for the member.
    const res = await get(`/api/v1/search?q=${TERM}&perType=1`, member);
    expect(res.statusCode).toBe(200);
    const types = (res.json().data as { resultType: string }[]).map((h) => h.resultType);
    expect([...types].sort()).toEqual(["event", "group", "post"]);
    expect(res.json().page.hasMore).toBe(true);
    expect(res.json().page.nextCursor).toBeNull();

    const roomy = await get(`/api/v1/search?q=${TERM}&perType=10&types=events`, member);
    expect(ids(roomy.json()).sort()).toEqual([`event:${privateEventId}`, `event:${publicEventId}`].sort());
    expect(roomy.json().page.hasMore).toBe(false);
  });

  it("keeps the rank order inside a perType page", async () => {
    const res = await get(`/api/v1/search?q=${SHORT}v&perType=4&types=groups`, member);
    expect(ids(res.json()).slice(0, 2)).toEqual([`group:${startsWith.id}`, `group:${inside.id}`]);
  });

  it("refuses perType together with a cursor, and a perType out of range", async () => {
    const first = await get(`/api/v1/search?q=${TERM}&limit=1`, member);
    const cursor = first.json().page.nextCursor as string;
    const both = await get(`/api/v1/search?q=${TERM}&perType=2&cursor=${encodeURIComponent(cursor)}`, member);
    expect(both.statusCode).toBe(422);
    expect(both.json().error.fields[0].path).toBe("cursor");
    expect((await get(`/api/v1/search?q=${TERM}&perType=0`, member)).statusCode).toBe(400);
    expect((await get(`/api/v1/search?q=${TERM}&perType=11`, member)).statusCode).toBe(400);
  });

  it("gives a group hit its member count", async () => {
    const res = await get(`/api/v1/search?q=${TERM}&types=groups`, member);
    const hit = (res.json().data as { id: number; memberCount: number }[]).find(
      (h) => h.id === publicG.id,
    )!;
    expect(hit.memberCount).toBe(1);
  });

  it.each(["legacy", "corpus", "shadow"] as const)("sets a transaction-local timeout for %s search", async (mode) => {
    const timeout = mode === "shadow" ? "2s" : "30s";
    const inside = await withData(ANONYMOUS, async (ctx) => {
      await discoveryRepo.searchRanked(ctx, {
        mode,
        term: TERM,
        tsQuery: toPrefixTsQuery(TERM),
        types: discoveryRepo.SEARCH_TYPES,
        limit: 5,
        after: null,
      });
      const rows = await ctx.tx.execute<{ statement_timeout: string }>(sql`SHOW statement_timeout`);
      return rows[0]!.statement_timeout;
    });
    expect(inside).toBe(timeout);
    const after = await withData(ANONYMOUS, async (ctx) => {
      const rows = await ctx.tx.execute<{ statement_timeout: string }>(sql`SHOW statement_timeout`);
      return rows[0]!.statement_timeout;
    });
    expect(after).not.toBe(timeout);
  });
});

/**
 * RICHER HITS — OSO-499 (spec 2026-10-09 §1.3). A hit is a small
 * representation now: a post brings its author, its matched passage and its
 * group's cover; a group its cover; an event its group. Still no `can`.
 */
describe("GET /api/v1/search — what a hit shows (OSO-499)", () => {
  type Hit = Record<string, unknown> & { resultType: string; id: number };
  const hit = async (term: string, type: string, id: number, user = member) =>
    ((await get(`/api/v1/search?q=${term}`, user)).json().data as Hit[]).find(
      (h) => h.resultType === type && h.id === id,
    )!;

  it("gives a post its author, its group's cover and the passage that matched — as text and ranges", async () => {
    const term = uniq("uddrag").replace(/[^a-z]/g, "");
    const cover = await admin<{ id: number }[]>`
      INSERT INTO uploads (user_id, sha1, original_filename, url, extension,
                           content_type, filesize, scope_type, scope_id)
      VALUES (${member.id}, ${uniq("sha")}, 'forside.png', '/uploads/x.png',
              'png', 'image/png', 1, 'feedback', NULL)
      RETURNING id`;
    const group = await createGroup({
      name: uniq("Forsidegruppe"),
      privacyLevel: "public_group",
      slug: uniq("forside"),
    });
    // Posts are found only in the searcher's own groups.
    await createMembership(member.id, group.id, { role: "member" });
    await admin`UPDATE groups SET cover_image_id = ${Number(cover[0]!.id)} WHERE id = ${group.id}`;
    const filler = "Lang indledning om vejret og om haven og om alt muligt andet. ".repeat(4);
    const id = await createPost({
      groupId: group.id,
      authorId: member.id,
      bodyRaw: `${filler}Her står ${term} midt i teksten. ${filler}`,
      // Member-written markup, entity-escaped as the renderer leaves it:
      // nothing of it may reach the snippet as markup.
      bodyHtml: `<p>${filler}Her står <strong>${term}</strong> midt i &lt;b&gt;teksten&lt;/b&gt;.</p><p>${filler}</p>`,
    });

    const h = await hit(term, "post", id);
    expect(h.author).toMatchObject({ id: member.id, name: `${TERM} Medlem`, isBot: false });
    expect(h.groupCoverImageUrl).toContain("/sq192");
    expect(h).not.toHaveProperty("can");

    const snippet = h.snippet as { text: string; highlights: { start: number; end: number }[] };
    expect(snippet.text).not.toContain("<strong>");
    expect(snippet.text).toMatch(/^… /);
    expect(snippet.text).toMatch(/ …$/);
    expect(snippet.highlights.map((r) => snippet.text.slice(r.start, r.end))).toEqual([term]);
    // Kept apart from the label (DS1): `title` is still the body's start.
    expect(h.title).toMatch(/^Lang indledning/);
    // …and it is no author's title, so a row has none to show.
    expect(h.postTitle).toBeNull();
  });

  it("names no author on an anonymous post — the feed's rule", async () => {
    const term = uniq("anonym").replace(/[^a-z]/g, "");
    const rows = await admin<{ id: number }[]>`
      INSERT INTO posts (container_type, container_id, group_id, author_id,
                         body_raw, body_html, is_anonymous, published_at)
      VALUES ('group', ${publicG.id}, ${publicG.id}, ${member.id},
              ${`Hemmeligt om ${term}`}, ${`<p>Hemmeligt om ${term}</p>`}, true, now())
      RETURNING id`;
    // A reader who is a member, and not the author.
    const reader = await createUser({ name: uniq("Læser") });
    await createMembership(reader.id, publicG.id, { role: "member" });
    cookies[reader.id] = await signIn(reader.id);
    const h = await hit(term, "post", Number(rows[0]!.id), reader);
    expect(h.author).toBeNull();
    // A body short enough to show whole carries no "…".
    expect(h.snippet).toEqual({
      text: `Hemmeligt om ${term}`,
      highlights: [{ start: 13, end: 13 + term.length }],
    });
  });

  /**
   * Only what Postgres' parser reads as a TAG is dropped from the snippet's
   * text; a heart, an arrow or a pair of comparisons is what the member wrote,
   * and stays word for word — with the match still marked.
   */
  it("keeps text that only looks like markup, and drops only real tags", async () => {
    const term = uniq("pile").replace(/[^a-z]/g, "");
    const cases = [
      [`Tak <3 for ${term} -> vi ses`, `<p>Tak &lt;3 for ${term} -&gt; vi ses</p>`, `Tak <3 for ${term} -> vi ses`],
      [`pris a < b > c ${term}`, `<p>pris a &lt; b &gt; c ${term}</p>`, `pris a < b > c ${term}`],
      [`Med <b>${term}</b> typet`, `<p>Med &lt;b&gt;${term}&lt;/b&gt; typet</p>`, `Med ${term} typet`],
    ] as const;
    for (const [bodyRaw, bodyHtml, shown] of cases) {
      const id = await createPost({ groupId: publicG.id, authorId: member.id, bodyRaw, bodyHtml });
      const snippet = (await hit(term, "post", id)).snippet as {
        text: string;
        highlights: { start: number; end: number }[];
      };
      expect(snippet.text).toBe(shown);
      expect(snippet.highlights.map((r) => snippet.text.slice(r.start, r.end))).toEqual([term]);
    }
  });

  it("marks no cut before the passage when all that was left out is an emoji", async () => {
    const term = uniq("emoji").replace(/[^a-z]/g, "");
    const id = await createPost({
      groupId: publicG.id,
      authorId: member.id,
      bodyRaw: `🍅 ${term} er modne nu`,
    });
    const snippet = (await hit(term, "post", id)).snippet as { text: string };
    expect(snippet.text).toBe(`${term} er modne nu`);
  });

  it("gives a group its cover and an event its group", async () => {
    const g = await hit(TERM, "group", publicG.id);
    expect(g).toHaveProperty("coverImageUrl", null);
    const e = await hit(TERM, "event", publicEventId);
    expect(e.group).toEqual(wireGroup(publicG));
  });
});

/**
 * MOVED HERE BY STEP 4, from test/discovery.test.ts
 *
 * `toPrefixTsQuery` is a PURE function and the only thing standing between a
 * search box and `to_tsquery()`'s operator grammar. The file it lived in drove
 * `GET /theta/search` and died with that route; this one drives
 * `GET /api/v1/search`, which calls the same function
 * (`src/routes/v1/search.ts`), so this is where it belongs.
 *
 * The adversarial half — every metacharacter, through the live route, as every
 * principal — is test/acl-attacks.test.ts's injection sweep.
 */
describe("tsquery construction", () => {
  it("turns typed text into prefix-matched lexemes and nothing else", () => {
    expect(toPrefixTsQuery("nabo have")).toBe("nabo:* & have:*");
    // Metacharacters cannot survive: this is what makes it safe to pass to
    // to_tsquery() as a parameter.
    expect(toPrefixTsQuery("a & b | !c:*")).toBe("a:* & b:* & c:*");
    expect(toPrefixTsQuery("   ")).toBeNull();
    expect(toPrefixTsQuery("!!!")).toBeNull();
  });
});

/**
 * A SHORT TERM WALKS THE NEWEST POSTS, AND SWITCHES TO THE WORD-INDEX LOOKUP
 * WHEN THEY DO NOT FILL THE PAGE (2026-10-21). A reader in a group with more
 * posts than one walk reads: a common start is answered from the newest, a
 * rare one from the lookup — found though it is older than everything walked,
 * and found once.
 */
describe("GET /api/v1/search — a short term past the walk", () => {
  let reader: SeededUser;
  let rareOld: number;
  let rareNew: number;
  const ids = (body: { data: { resultType: string; id: number }[] }) =>
    body.data.filter((r) => r.resultType === "post").map((r) => r.id);

  beforeAll(async () => {
    reader = await createUser({ name: uniq("Vandrer") });
    const group = await createGroup({ name: uniq("Mange opslag"), privacyLevel: "public_group", slug: uniq("mange") });
    await createMembership(reader.id, group.id, { role: "member" });
    cookies[reader.id] = await signIn(reader.id);
    // The rare one first, a day before the rest: outside any window of the newest.
    rareOld = await createPost({ groupId: group.id, authorId: reader.id, bodyRaw: "Zebrafinken er fløjet" });
    await admin`UPDATE posts SET created_at = now() - interval '1 day' WHERE id = ${rareOld}`;
    await admin`
      INSERT INTO posts (container_type, container_id, group_id, author_id, body_raw, body_html, published_at, created_at)
      SELECT 'group', ${group.id}, ${group.id}, ${reader.id}, 'Hej med jer ' || n, '<p>Hej med jer ' || n || '</p>', now(),
             now() - make_interval(secs => n)
        FROM generate_series(1, 520) AS n`;
    rareNew = await createPost({ groupId: group.id, authorId: reader.id, bodyRaw: "Zoologisk have på lørdag" });
  });

  it("answers a common start from the newest posts", async () => {
    const res = await get(`/api/v1/search?q=h&types=posts&limit=5`, reader);
    expect(res.statusCode).toBe(200);
    const found = ids(res.json());
    expect(found).toHaveLength(5);
    expect(res.json().page.hasMore).toBe(true);
    const newest = await admin<{ id: string }[]>`
      SELECT id FROM posts WHERE author_id = ${reader.id} AND body_raw LIKE 'Hej%'
       ORDER BY created_at DESC, id DESC LIMIT 5`;
    expect(found).toEqual(newest.map((r) => Number(r.id)));
  });

  it("switches to the lookup for a rare start, and finds the old post once", async () => {
    const found = ids((await get(`/api/v1/search?q=z&types=posts&limit=20`, reader)).json());
    expect(found).toEqual([rareNew, rareOld]);
  });
});

/**
 * PEOPLE IN THE SEARCH (OSO-1427): who can be found, in what order, and where.
 *
 * Every person who must NOT come back shares a group of two with the viewer,
 * the heaviest weight there is here, so each would lead the list if the rule
 * that hides them were missing.
 *
 * Since 2026-11-11 they are one more arm of the ranked list (Niels: a block
 * of their own on top read as odd), so the order is pinned against the
 * groups as well, and paged across every boundary.
 */
describe("GET /api/v1/search — people (OSO-1427)", () => {
  const P = uniq("pebernod").replace(/-/g, "");
  let viewer: SeededUser;
  let anna: SeededUser;
  let bent: SeededUser;
  let sofie: SeededUser;
  let tove: SeededUser;
  let ida: SeededUser;
  let aage: SeededUser;
  let aagesFriend: SeededUser;
  let smallG: SeededGroup;
  const termGroups: SeededGroup[] = [];
  const hidden: Record<string, SeededUser> = {};

  const people = async (q: string, user?: SeededUser, extra = "") =>
    (await get(`/api/v1/search?q=${encodeURIComponent(q)}&types=users${extra}`, user)).json().data as {
      resultType: string;
      id: number;
      title: string;
      permalink: string;
      sharedGroups: { groups: { name: string }[]; total: number } | null;
    }[];

  /** A group of `members`, the viewer always among them. */
  const groupOf = async (name: string, members: SeededUser[]) => {
    const group = await createGroup({ name, privacyLevel: "private_group", slug: uniq("folk") });
    for (const m of members) await createMembership(m.id, group.id, { role: "member" });
    return group;
  };

  beforeAll(async () => {
    viewer = await createUser({ name: `${P} Viewer` });
    anna = await createUser({ name: `${P} Anna` });
    bent = await createUser({ name: `${P} Bent` });
    sofie = await createUser({ name: `${P} Sofie` });
    // A second stranger: the same rank as Sofie, so the id breaks the tie.
    tove = await createUser({ name: `${P} Tove` });
    ida = await createUser({ name: `Ida ${P}` });
    aage = await createUser({ name: `${P} Aage` });
    aagesFriend = await createUser({ name: "Aages ven" });
    const filler = [];
    for (let i = 0; i < 3; i += 1) filler.push(await createUser({ name: `Fyld ${i}` }));

    // Anna: a group of four (with Ida). Bent: a group of five. Sofie, Tove: nothing shared.
    smallG = await groupOf("Lille gruppe", [viewer, anna, filler[0]!]);
    await groupOf("Stor gruppe", [viewer, bent, ...filler]);
    // Ida shares the small one too, but her name only has the term as a later word.
    await createMembership(ida.id, smallG.id, { role: "member" });

    // Aage takes messages from shared groups only, and shares one with his friend.
    await admin`
      INSERT INTO user_profiles (user_id, dm_shared_groups_only) VALUES (${aage.id}, true)
      ON CONFLICT (user_id) DO UPDATE SET dm_shared_groups_only = true`;
    await groupOf("Aages gruppe", [aage, aagesFriend]);

    hidden.bot = await createUser({ name: `${P} Bot`, isBot: true });
    hidden.deleted = await createUser({ name: `${P} Slettet`, deletedAt: new Date() });
    hidden.inactive = await createUser({ name: `${P} Inaktiv`, active: false });
    hidden.suspended = await createUser({ name: `${P} Udelukket` });
    await admin`UPDATE users SET suspended_till = now() + interval '1 day' WHERE id = ${hidden.suspended.id}`;
    hidden.blockedByMe = await createUser({ name: `${P} Blokeret` });
    await admin`INSERT INTO dm_blocks (user_id, blocked_user_id) VALUES (${viewer.id}, ${hidden.blockedByMe.id})`;
    hidden.blocksMe = await createUser({ name: `${P} Blokerer` });
    await admin`INSERT INTO dm_blocks (user_id, blocked_user_id) VALUES (${hidden.blocksMe.id}, ${viewer.id})`;
    for (const [key, user] of Object.entries(hidden)) await groupOf(`To: ${key}`, [viewer, user]);

    // Two groups whose names start with the term, as Anna's does: the people rank next to them.
    for (const n of [1, 2]) {
      termGroups.push(await createGroup({ name: `${P} gruppe ${n}`, privacyLevel: "public_group", slug: uniq("pg") }));
    }

    for (const user of [viewer, aagesFriend]) cookies[user.id] = await signIn(user.id);
  });

  /** Every page of `query`, `limit` at a time, as `type:id`. */
  const allPages = async (query: string, limit: number, user: SeededUser) => {
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 20; page += 1) {
      const res = await get(
        `/api/v1/search?q=${encodeURIComponent(P)}${query}&limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
        user,
      );
      expect(res.statusCode).toBe(200);
      const body = res.json();
      seen.push(...ids(body));
      if (!body.page.hasMore) return seen;
      cursor = body.page.nextCursor;
    }
    throw new Error("did not finish paging");
  };

  /** Sofie and Tove share a rank: the larger id first. */
  const strangers = () => [sofie, tove].sort((x, y) => y.id - x.id);

  it("puts the name first, then the smallest shared groups, as a paged list of people alone", async () => {
    const hits = await people(P, viewer);
    // Ida shares Anna's small group, so she outweighs Bent and the strangers,
    // but the term is only her later word: the name comes first. Aage chose
    // shared groups only; everyone in `hidden` would outrank Anna.
    expect(hits.map((h) => h.id)).toEqual([anna.id, bent.id, ...strangers().map((u) => u.id), ida.id]);
    expect(hits.every((h) => h.resultType === "user")).toBe(true);
    expect((await people(`Ida ${P}`, viewer)).map((h) => h.id)).toEqual([ida.id]);
    expect(hits[0]).toMatchObject({
      resultType: "user",
      title: `${P} Anna`,
      permalink: `/profil/${anna.id}`,
      sharedGroups: { groups: [{ name: "Lille gruppe" }], total: 1 },
    });
    expect(hits[2]!.sharedGroups).toBeNull();

    // One at a time, the same people in the same order: none repeated, none skipped.
    expect(await allPages("&types=users", 1, viewer)).toEqual(hits.map((h) => `user:${h.id}`));
  });

  it("ranks a person next to the groups whose names match as well", async () => {
    const groups = [...termGroups].sort((x, y) => y.id - x.id).map((g) => `group:${g.id}`);
    const expected = [
      // Names that start with the term: the people you share groups with,
      // then, at the groups' own rank, the strangers before the groups.
      `user:${anna.id}`,
      `user:${bent.id}`,
      ...strangers().map((u) => `user:${u.id}`),
      ...groups,
      // A later word of the name ranks under every name that starts with it.
      `user:${ida.id}`,
    ];
    const first = await get(`/api/v1/search?q=${encodeURIComponent(P)}&types=users,groups`, viewer);
    expect(ids(first.json())).toEqual(expected);
    // Across every page boundary, two rows at a time and one: each once, in order.
    expect(await allPages("&types=users,groups", 2, viewer)).toEqual(expected);
    expect(await allPages("&types=users,groups", 1, viewer)).toEqual(expected);

    // The header's preview: the top N of each kind, still in one rank order.
    const preview = await get(`/api/v1/search?q=${encodeURIComponent(P)}&types=users,groups&perType=2`, viewer);
    expect(ids(preview.json())).toEqual([`user:${anna.id}`, `user:${bent.id}`, ...groups]);
    expect(preview.json().page.hasMore).toBe(true);
  });

  // OSO-1480 moved the shared-group weight after the name match; this pins that the order did
  // not move with it. The weight is a SUM over the groups shared: Zara's two groups (1/6 + 1/20)
  // outweigh Xenia's two (1/10 + 1/10) though Xenia's largest share is the smaller group, and
  // Yrsa's one group of four outweighs both.
  it("orders people by the sum of their shared groups' weights, as before the name came first (OSO-1480)", async () => {
    const Q = uniq("vaegt").replace(/-/g, "");
    const me = await createUser({ name: `${Q} Mig` });
    const xenia = await createUser({ name: `${Q} Xenia` });
    const yrsa = await createUser({ name: `${Q} Yrsa` });
    const zara = await createUser({ name: `${Q} Zara` });
    const stranger = await createUser({ name: `${Q} Fremmed` });
    const fill: SeededUser[] = [];
    for (let i = 0; i < 18; i += 1) fill.push(await createUser({ name: `Fyld vaegt ${i}` }));
    await groupOf("Ti a", [me, xenia, ...fill.slice(0, 8)]);
    await groupOf("Ti b", [me, xenia, ...fill.slice(8, 16)]);
    await groupOf("Fire", [me, yrsa, ...fill.slice(0, 2)]);
    await groupOf("Seks", [me, zara, ...fill.slice(2, 6)]);
    await groupOf("Tyve", [me, zara, ...fill.slice(0, 18)]);
    cookies[me.id] = await signIn(me.id);

    expect((await people(Q, me)).map((h) => h.id)).toEqual([yrsa.id, zara.id, xenia.id, stranger.id]);
  });

  it("finds somebody who takes messages from shared groups only, but only for those who share one", async () => {
    expect((await people(`${P} Aage`, viewer)).map((h) => h.id)).toEqual([]);
    expect((await people(`${P} Aage`, aagesFriend)).map((h) => h.id)).toEqual([aage.id]);
  });

  it("never names a bot, a deleted, deactivated or suspended account, a block either way, or the viewer", async () => {
    const found = new Set((await people(P, viewer)).map((h) => h.id));
    for (const user of [...Object.values(hidden), viewer]) expect(found.has(user.id)).toBe(false);
    // …and each of them by their full name, where nobody else competes.
    for (const user of Object.values(hidden)) {
      const [row] = await admin<{ name: string }[]>`SELECT name FROM users WHERE id = ${user.id}`;
      expect(await people(row!.name, viewer)).toEqual([]);
    }
  });

  // Niels, 2026-11-11: one letter and a cursor would page through everybody.
  it("finds people from two characters, never from one, alone or mixed in", async () => {
    const all = "&types=posts,groups,events,users";
    const userRows = async (q: string, extra: string) =>
      ids((await get(`/api/v1/search?q=${encodeURIComponent(q)}${extra}`, viewer)).json()).filter((id) =>
        id.startsWith("user:"),
      );
    for (const extra of ["&types=users", all, `${all}&perType=5`]) {
      expect(await userRows(P.slice(0, 1), extra)).toEqual([]);
    }
    // Two letters: Anna and Bent share groups with the viewer, so they lead
    // every name that starts with "pe", people-only and on Alle alike.
    expect((await userRows(P.slice(0, 2), "&types=users")).slice(0, 2)).toEqual([`user:${anna.id}`, `user:${bent.id}`]);
    expect((await userRows(P.slice(0, 2), all)).slice(0, 2)).toEqual([`user:${anna.id}`, `user:${bent.id}`]);
  });

  /** NOT A DIRECTORY (2026-12-22): two letters and the cursor read out everybody. */
  describe("the limits on finding people", () => {
    const S = uniq("tyttebaer").replace(/-/g, "");
    let seeker: SeededUser;
    let wordG: SeededGroup;
    const searchRows = async () => {
      const [row] = await admin<{ n: number }[]>`SELECT rows AS n FROM people_list_reads WHERE user_id = ${seeker.id}`;
      return row?.n ?? 0;
    };

    beforeAll(async () => {
      seeker = await createUser({ name: "Soeger" });
      cookies[seeker.id] = await signIn(seeker.id);
      for (let i = 0; i < 25; i += 1) await createUser({ name: `${S} ${i}` });
      await createUser({ name: "Qxanna Wyborg" });
      wordG = await createGroup({ name: `${S} gruppe`, privacyLevel: "public_group", slug: uniq("ty") });
    });
    beforeEach(async () => {
      await admin`DELETE FROM people_list_reads WHERE user_id = ${seeker.id}`;
    });

    it("finds at most 20 people for one term, however it is paged, and counts them", async () => {
      expect(await people(S, seeker, "&limit=100")).toHaveLength(20);
      expect(await searchRows()).toBe(20);
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const body: { data: { resultType: string; id: number }[]; page: { nextCursor: string | null } } = (
          await get(`/api/v1/search?q=${S}&types=users,groups&limit=8${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, seeker)
        ).json();
        seen.push(...ids(body));
        cursor = body.page.nextCursor;
      } while (cursor);
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen.filter((id) => id.startsWith("user:"))).toHaveLength(20);
      expect(seen).toContain(`group:${wordG.id}`);
    });

    it("matches the start of a word only, however many letters (OSO-2363)", async () => {
      const names = async (q: string) => (await people(q, seeker)).map((h) => h.title);
      expect(await names("qx")).toEqual(["Qxanna Wyborg"]);
      expect(await names("wy")).toContain("Qxanna Wyborg");
      expect(await names("xa")).not.toContain("Qxanna Wyborg");
      expect(await names("xann")).not.toContain("Qxanna Wyborg");
      expect(await names("wyborg qxa")).toEqual(["Qxanna Wyborg"]);
    });

    it("past the day's allowance leaves people out of a mixed search, and refuses one for people alone", async () => {
      await admin`
        INSERT INTO people_list_reads (user_id, day, rows)
        VALUES (${seeker.id}, (now() AT TIME ZONE 'Europe/Copenhagen')::date, ${PEOPLE_PER_DAY})`;
      const alone = await get(`/api/v1/search?q=${S}&types=users`, seeker);
      expect(alone.statusCode).toBe(429);
      expect(alone.json().error.code).toBe("rateLimited");
      // A page the people alone would fill: the group is on it, not behind it.
      const mixed = await get(`/api/v1/search?q=${S}&types=users,groups&limit=5`, seeker);
      expect(mixed.statusCode).toBe(200);
      expect(ids(mixed.json())).toEqual([`group:${wordG.id}`]);
    });
  });

  /**
   * OSO-2363 (Kontakter R15): word by word with Danish letters folded, as
   * `GET /users` matches, and your contacts above every other hit, as the web
   * and the app draw them before this answers.
   */
  it("matches word by word, folded, and puts your contacts above everything else", async () => {
    const Q = uniq("kvist").replace(/[^a-z0-9]/gi, "");
    const me = await createUser({ name: `${Q} Mig` });
    const first = await createUser({ name: `${Q} Først` });
    const later = await createUser({ name: `Søren ${Q}` });
    const group = await createGroup({ name: `${Q} gruppe`, privacyLevel: "public_group", slug: uniq("kv") });
    cookies[me.id] = await signIn(me.id);
    const hits = async (q: string, extra = "&types=users") =>
      ids((await get(`/api/v1/search?q=${encodeURIComponent(q)}${extra}`, me)).json());

    expect(await hits(`soeren ${Q}`)).toEqual([`user:${later.id}`]);
    // One letter as folded is no people search, however it is spelled.
    for (const q of ["s.", "s'", "\u0301\u0301"]) expect(await hits(q)).toEqual([]);
    expect(await hits(`${Q} sor`)).toEqual([`user:${later.id}`]);
    expect(await hits(`forst ${Q}`)).toEqual([`user:${first.id}`]);
    expect(await hits(`${Q}`, "&types=users,groups")).toEqual([`user:${first.id}`, `group:${group.id}`, `user:${later.id}`]);

    const [a, b] = me.id < later.id ? [me.id, later.id] : [later.id, me.id];
    await admin`INSERT INTO contacts (user_a_id, user_b_id) VALUES (${a}, ${b})`;
    expect(await hits(`${Q}`, "&types=users,groups")).toEqual([`user:${later.id}`, `user:${first.id}`, `group:${group.id}`]);
  });

  it("finds nobody for an anonymous viewer or inside a group, alone or mixed", async () => {
    expect(await people(P)).toEqual([]);
    expect(await people(P, viewer, `&inGroup=${smallG.id}`)).toEqual([]);
    const anonymous = await get(`/api/v1/search?q=${encodeURIComponent(P)}&types=users,groups`);
    expect(ids(anonymous.json()).some((id) => id.startsWith("user:"))).toBe(false);
    expect(ids(anonymous.json())).toHaveLength(termGroups.length);
  });
});

/**
 * A SEARCH THE READER TYPED PAST IS STOPPED IN POSTGRES (OSO-1117): the
 * browser's hang-up aborts the signal, and `cancellable` cancels what the
 * transaction's backend is running — a five-second sleep ends at once, with
 * the same SQLSTATE a statement timeout raises.
 */
describe("cancellable", () => {
  it("cancels the running statement in Postgres when the signal aborts", async () => {
    const abandoned = new AbortController();
    const started = Date.now();
    const outcome = withData(ANONYMOUS, (ctx) =>
      cancellable(ctx, abandoned.signal, () => ctx.tx.execute(sql`SELECT pg_sleep(5)`)),
    );
    setTimeout(() => abandoned.abort(), 150);
    const error = await outcome.then(() => null, (e: unknown) => e);
    expect(Date.now() - started).toBeLessThan(3000);
    let code: unknown;
    for (let e: unknown = error; e && typeof e === "object" && code == null; e = (e as { cause?: unknown }).cause) {
      code = (e as { code?: unknown }).code;
    }
    expect(code).toBe("57014");
  });

  it("leaves a statement alone that finished before the abort", async () => {
    const abandoned = new AbortController();
    const rows = await withData(ANONYMOUS, async (ctx) => {
      const r = await cancellable(ctx, abandoned.signal, () => ctx.tx.execute(sql`SELECT 1 AS one`));
      abandoned.abort();
      // The same backend, after the abort: nothing cancels it.
      await ctx.tx.execute(sql`SELECT pg_sleep(0.3)`);
      return r;
    });
    expect([...rows][0]).toEqual({ one: 1 });
  });
});

/**
 * COMMENTS IN THE SEARCH (OSO-1583): `types=…,comments`.
 *
 * A comment is found where its post is found and where the thread shows it,
 * and nowhere else. Every row that must NOT come back holds the term, in a
 * group the reader is a member of unless the group is the point, so each
 * would be a hit if the rule that hides it were missing.
 */
describe("GET /api/v1/search — comments (OSO-1583)", () => {
  const term = uniq("kommentarugle").replace(/[^a-z]/g, "");
  type Hit = Record<string, unknown> & { resultType: string; id: number };
  const authorName = uniq("Kommentator");
  let author: SeededUser;
  let reader: SeededUser;
  let applicant: SeededUser;
  let openG: SeededGroup;
  let closedG: SeededGroup;
  let skjultG: SeededGroup;
  let postId: number;

  const seed = async (o: {
    groupId: number;
    body: string;
    parentId?: number;
    authorId?: number;
    hidden?: boolean;
    deleted?: boolean;
    unpublished?: boolean;
    anonymous?: boolean;
  }): Promise<number> => {
    const rows = await admin<{ id: number }[]>`
      INSERT INTO posts (container_type, container_id, group_id, parent_id, author_id,
                         body_raw, body_html, is_anonymous, hidden_at, deleted_at, published_at)
      VALUES ('group', ${o.groupId}, ${o.groupId}, ${o.parentId ?? null}, ${o.authorId ?? author.id},
              ${o.body}, ${`<p>${o.body}</p>`}, ${o.anonymous ?? false},
              ${o.hidden ? new Date() : null}, ${o.deleted ? new Date() : null},
              ${o.unpublished ? null : new Date()})
      RETURNING id`;
    return Number(rows[0]!.id);
  };
  const search = async (user: SeededUser | undefined, extra = "") =>
    (await get(`/api/v1/search?q=${term}&types=posts,comments&limit=100${extra}`, user)).json().data as Hit[];
  const found = async (user: SeededUser | undefined, extra = "") =>
    (await search(user, extra)).filter((h) => h.resultType === "comment").map((h) => h.id);

  beforeAll(async () => {
    author = await createUser({ name: authorName });
    reader = await createUser({ name: uniq("Kommentarlæser") });
    applicant = await createUser({ name: uniq("Ansøger") });
    openG = await createGroup({ name: uniq("Åben"), privacyLevel: "public_group", slug: uniq("ko") });
    closedG = await createGroup({ name: uniq("Lukket"), privacyLevel: "private_group", slug: uniq("kl") });
    skjultG = await createGroup({ name: uniq("Skjult"), privacyLevel: "secret_group", slug: uniq("ks") });
    for (const g of [openG, closedG, skjultG]) {
      await createMembership(author.id, g.id, { role: "member" });
      await createMembership(reader.id, g.id, { role: "member" });
    }
    await createMembership(applicant.id, closedG.id, { status: "pending" });
    for (const user of [author, reader, applicant]) cookies[user.id] = await signIn(user.id);
    postId = await seed({ groupId: openG.id, body: "Hvem har set min cykel? Den stod ved skuret i går" });
  });

  it("finds a comment by its text only when asked for, with its post, its passage and its address", async () => {
    const id = await seed({ groupId: openG.id, parentId: postId, body: `Jeg så en ${term} ved skuret` });

    const unasked = (await get(`/api/v1/search?q=${term}&limit=100`, reader)).json().data as Hit[];
    expect(unasked.map((h) => h.id)).not.toContain(id);

    const h = (await search(reader)).find((x) => x.id === id)!;
    expect(h).toMatchObject({
      resultType: "comment",
      title: `Jeg så en ${term} ved skuret`,
      post: { id: postId, excerpt: "Hvem har set min cykel? Den stod ved skuret i går" },
      group: { id: openG.id },
      author: { id: author.id },
      permalink: `/grupper/${openG.id}/opslag/${postId}#kommentar-${id}`,
    });
    const snippet = h.snippet as { text: string; highlights: { start: number; end: number }[] };
    expect(snippet.highlights.map((r) => snippet.text.slice(r.start, r.end))).toEqual([term]);
    // The post itself does not hold the term, so it is no hit of its own.
    expect((await search(reader)).map((x) => x.id)).not.toContain(postId);
    // Comments alone are a list too.
    const alone = (await get(`/api/v1/search?q=${term}&types=comments`, reader)).json().data as Hit[];
    expect(alone.map((x) => `${x.resultType}:${x.id}`)).toContain(`comment:${id}`);
  });

  it("names the post a reply sits under, however deep, and no author on an anonymous comment", async () => {
    const top = await seed({ groupId: openG.id, parentId: postId, body: "Prøv at spørge viceværten" });
    const reply = await seed({ groupId: openG.id, parentId: top, body: `Viceværten har en ${term}`, anonymous: true });
    const h = (await search(reader)).find((x) => x.id === reply)!;
    expect(h.post).toMatchObject({ id: postId });
    expect(h.permalink).toBe(`/grupper/${openG.id}/opslag/${postId}#kommentar-${reply}`);
    expect(h.author).toBeNull();
    // Not by id, and not by name anywhere on the row.
    expect(JSON.stringify(h)).not.toContain(String(author.id));
    expect(JSON.stringify(h)).not.toContain(authorName);
    // The same comment with its name on it does carry both, so the two lines above can fail.
    const named = await seed({ groupId: openG.id, parentId: top, body: `Viceværtens ${term} er væk` });
    expect(JSON.stringify((await search(reader)).find((x) => x.id === named))).toContain(authorName);
  });

  it("gives a post without text a null excerpt, never its title", async () => {
    const rows = await admin<{ id: number }[]>`
      INSERT INTO posts (container_type, container_id, group_id, author_id, title, body_raw, body_html, published_at)
      VALUES ('group', ${openG.id}, ${openG.id}, ${author.id}, '0d9f6c1e-uuid-title', '', '', now())
      RETURNING id`;
    const id = await seed({ groupId: openG.id, parentId: Number(rows[0]!.id), body: `Flot billede af en ${term}` });
    const h = (await search(reader)).find((x) => x.id === id)!;
    expect(h.post).toEqual({ id: Number(rows[0]!.id), excerpt: null });
    expect(JSON.stringify(h)).not.toContain("uuid-title");
  });

  it("finds a comment only for those who can find its post: members, not applicants, strangers, staff or anonymous", async () => {
    const ids: Record<string, number> = {};
    for (const [key, g] of [["open", openG], ["closed", closedG], ["skjult", skjultG]] as const) {
      const p = await seed({ groupId: g.id, body: `Opslag i ${key}` });
      ids[key] = await seed({ groupId: g.id, parentId: p, body: `En ${term} i ${key}` });
    }
    const all = [ids.open!, ids.closed!, ids.skjult!];
    expect(await found(reader)).toEqual(expect.arrayContaining(all));
    for (const viewer of [applicant, stranger, siteAdmin, undefined]) {
      const got = await found(viewer);
      for (const id of all) expect(got).not.toContain(id);
    }
    // …and the same inside the group, where the scope is one more term.
    expect(await found(applicant, `&inGroup=${closedG.id}`)).toEqual([]);
    expect(await found(stranger, `&inGroup=${skjultG.id}`)).toEqual([]);
    // Search agrees with the read: the applicant cannot open the post either.
    const closedPost = Number(
      (await admin<{ parent_id: string }[]>`SELECT parent_id FROM posts WHERE id = ${ids.closed!}`)[0]!.parent_id,
    );
    expect((await get(`/api/v1/posts/${closedPost}`, applicant)).statusCode).toBe(404);
  });

  it("does not find a comment under a hidden, deleted or still unpublished post", async () => {
    const under: number[] = [];
    for (const state of [{ hidden: true }, { deleted: true }, { unpublished: true }]) {
      const p = await seed({ groupId: openG.id, body: "Et opslag der ikke kan findes", ...state });
      under.push(await seed({ groupId: openG.id, parentId: p, body: `En ${term} under det` }));
    }
    const got = await found(reader);
    for (const id of under) expect(got).not.toContain(id);
  });

  it("does not find a hidden, deleted or still unpublished comment, nor the replies to a hidden one", async () => {
    const hidden = await seed({ groupId: openG.id, parentId: postId, body: `Skjult ${term}`, hidden: true });
    const deleted = await seed({ groupId: openG.id, parentId: postId, body: `Slettet ${term}`, deleted: true });
    const pending = await seed({ groupId: openG.id, parentId: postId, body: `Ventende ${term}`, unpublished: true });
    const underHidden = await seed({ groupId: openG.id, parentId: hidden, body: `Svar til den skjulte ${term}` });
    const underPending = await seed({ groupId: openG.id, parentId: pending, body: `Svar til den ventende ${term}` });
    // A deleted comment is a tombstone that keeps its replies (OSO-583).
    const underDeleted = await seed({ groupId: openG.id, parentId: deleted, body: `Svar til den slettede ${term}` });

    const got = await found(reader);
    for (const id of [hidden, deleted, pending, underHidden, underPending]) expect(got).not.toContain(id);
    expect(got).toContain(underDeleted);
    // Not for a moderator-less author either: search shows what every reader sees…
    expect(await found(author)).not.toContain(hidden);
    // …except their own comment that is still waiting, as with their own post.
    expect(await found(author)).toContain(pending);
  });

  it("does not find a comment under an event's feed card, as the card itself is not found", async () => {
    const eventId = await seedEvent({ title: "Sommerfest", groupId: openG.id, isPrivate: false, authorId: author.id });
    const card = await seed({ groupId: openG.id, body: "Sommerfest på lørdag" });
    const id = await seed({ groupId: openG.id, parentId: card, body: `Jeg tager en ${term} med` });
    expect(await found(reader)).toContain(id);
    await admin`UPDATE posts SET event_id = ${eventId} WHERE id = ${card}`;
    expect(await found(reader)).not.toContain(id);
  });

  it("stops finding a comment for a member who has left the group", async () => {
    const leaver = await createUser({ name: uniq("Udmeldt") });
    await createMembership(leaver.id, closedG.id, { role: "member" });
    cookies[leaver.id] = await signIn(leaver.id);
    const p = await seed({ groupId: closedG.id, body: "Et opslag for medlemmer" });
    const id = await seed({ groupId: closedG.id, parentId: p, body: `Medlemmernes ${term}` });
    expect(await found(leaver)).toContain(id);
    await admin`DELETE FROM memberships WHERE user_id = ${leaver.id} AND group_id = ${closedG.id}`;
    expect(await found(leaver)).not.toContain(id);
    expect(await found(leaver, `&inGroup=${closedG.id}`)).toEqual([]);
  });

  it("never labels a comment \"Opslag {id}\": without a headline its own start is the passage, without text there is none", async () => {
    const row = {
      resultType: "post", id: 7, rank: "0.3", sortAt: "", title: "uuid-title", bodyHtml: "<p>Tak for kaffe</p>",
      groupId: 2, groupName: "Naboer", privacyLevel: null, startsAt: null, isPrivate: null,
      createdAt: "2026-11-24T10:00:00Z", authorId: null, authorName: null, authorAvatarUploadId: null,
      authorIsBot: null, authorNameVerified: null, isAnonymous: false, coverImageId: null, memberCount: null,
      rootPostId: 3, rootBodyHtml: "<p>Et opslag</p>",
    } satisfies discoveryRepo.SearchHitRow;
    const extras = { snippets: new Map(), eventGroups: new Map(), publicUploads: new Set<number>(), sharedGroups: new Map() };
    expect(serializeSearchHit(row, extras)).toMatchObject({
      resultType: "comment",
      title: "Tak for kaffe",
      snippet: { text: "Tak for kaffe", highlights: [] },
    });
    const bare = serializeSearchHit({ ...row, bodyHtml: "" }, extras);
    expect(bare).toMatchObject({ resultType: "comment", title: "", snippet: null, post: { excerpt: "Et opslag" } });
    expect(JSON.stringify(bare)).not.toMatch(/Opslag 7|uuid-title/);
  });

  it("searches one group's comments with inGroup", async () => {
    const p = await seed({ groupId: closedG.id, body: "Et opslag i den lukkede" });
    const inClosed = await seed({ groupId: closedG.id, parentId: p, body: `Den lukkedes ${term}` });
    const inOpen = await seed({ groupId: openG.id, parentId: postId, body: `Den åbnes ${term}` });
    const got = await found(reader, `&inGroup=${closedG.id}`);
    expect(got).toContain(inClosed);
    expect(got).not.toContain(inOpen);
  });

  it("pages posts and comments as one ranked list, exactly once per row", async () => {
    const t = uniq("blandet").replace(/[^a-z]/g, "");
    const p = await seed({ groupId: openG.id, body: `Et opslag om ${t}` });
    await seed({ groupId: openG.id, parentId: p, body: `${t} ${t} ${t} i en kommentar` });
    await seed({ groupId: openG.id, body: `Endnu et opslag med ${t} og meget andet fyld omkring ordet` });
    await seed({ groupId: openG.id, parentId: p, body: `En kommentar der nævner ${t} en enkelt gang i en lang sætning` });
    for (const q of [t, t.slice(0, 2)]) {
      const url = `/api/v1/search?q=${q}&types=posts,comments,groups`;
      const everything = (await get(`${url}&limit=100`, reader)).json().data as Hit[];
      const all = everything.map((h) => `${h.resultType}:${h.id}`);
      expect(everything.filter((h) => h.resultType === "comment").length).toBeGreaterThanOrEqual(2);
      const walked: string[] = [];
      let cursor: string | null = null;
      for (let i = 0; i < 200; i += 1) {
        const page = await get(`${url}&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, reader);
        expect(page.statusCode).toBe(200);
        walked.push(...(page.json().data as Hit[]).map((h) => `${h.resultType}:${h.id}`));
        cursor = page.json().page.nextCursor;
        if (!cursor) break;
      }
      expect(walked).toEqual(all);
      expect(new Set(walked).size).toBe(walked.length);
    }
    // Ranked together: the comment that says it three times is above the post that says it once.
    const ranked = ((await get(`/api/v1/search?q=${t}&types=posts,comments`, reader)).json().data as Hit[]).map(
      (h) => h.resultType,
    );
    expect(ranked[0]).toBe("comment");
    expect(ranked).toContain("post");
    // A short term lists them together, newest first, not every post before any comment.
    const short = (await get(`/api/v1/search?q=${t.slice(0, 2)}&types=posts,comments&limit=100`, reader)).json()
      .data as (Hit & { createdAt: string })[];
    const times = short.map((h) => h.createdAt);
    expect(times).toEqual([...times].sort().reverse());
  });
});
