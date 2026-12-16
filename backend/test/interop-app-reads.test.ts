import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetConfig } from "../src/config.ts";
import { RecordingQueue, setJobQueue } from "../src/modules/notifications/queue.ts";
import { buildServer } from "../src/server.ts";
import { as, createSignedInUser, signIn, type Session } from "./auth-helpers.ts";
import { admin, createGroup, createMembership, createPost, uniq, type SeededGroup, type SeededUser } from "./factories.ts";
import {
  FRONTEND,
  restoreEnv,
  appCall,
  appToken,
  consent,
  createConnectedApp,
  install,
  installedGroup,
  type SeededApp,
} from "./interop-app-fixtures.ts";

/**
 * READING AS A PERSON (OSO-1192): an app lists an installed group's posts, and
 * a post's comments, as one named, consenting member sees them in Theta — and
 * never more. Held and hidden content is left out even for the people who see
 * it on the web, and every refusal is the same 404.
 */

const saved = { THETA_INTEROP: process.env.THETA_INTEROP, FRONTEND_URL: process.env.FRONTEND_URL };
const READ = ["openid", "profile", "feed"];

let server: FastifyInstance;
let vores: SeededApp;
let token: string;
let group: SeededGroup; // public, installed
let member: SeededUser; // consented to feed and posts
let memberSession: Session;

beforeAll(async () => {
  process.env.THETA_INTEROP = "1";
  process.env.FRONTEND_URL = FRONTEND;
  resetConfig();
  setJobQueue(new RecordingQueue());
  server = await buildServer();

  vores = await createConnectedApp({ name: "Vores DN" });
  token = await appToken(server, vores);
  group = await installedGroup(vores, { name: "Albumklubben" });
  member = await createSignedInUser({ name: "Anna Nielsen" });
  await createMembership(member.id, group.id);
  await consent(member.id, vores.id, false, [...READ, "posts"]);
  memberSession = await signIn(server, member.email);
});

afterAll(async () => {
  await server.close();
  restoreEnv(saved);
  resetConfig();
});

function readPosts(ref: string | number, viewer: string | number, extra = "") {
  return appCall(server, token, "GET", `/groups/${ref}/posts?viewer=${viewer}${extra}`);
}

function readComments(postId: string | number, viewer: string | number, extra = "") {
  return appCall(server, token, "GET", `/posts/${postId}/comments?viewer=${viewer}${extra}`);
}

async function postsAs(ref: string | number, viewer: string | number) {
  const res = await readPosts(ref, viewer);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().posts as Array<Record<string, any>>;
}

async function webFeed(session: Session, ref: string | number) {
  const res = await as(server, session, { method: "GET", url: `/api/v1/groups/${ref}/posts` });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().data as Array<Record<string, any>>;
}

/** A member of `g` with the given consent; `scopes: null` for none. */
async function person(g: SeededGroup | null, scopes: string[] | null = READ, role: "member" | "moderator" = "member") {
  const user = await createSignedInUser({ name: uniq("Medlem") });
  if (g) await createMembership(user.id, g.id, { role });
  if (scopes) await consent(user.id, vores.id, false, scopes);
  return user;
}

async function comment(postId: number, groupId: number, authorId: number, body: string, parentId = postId) {
  return createPost({ groupId, authorId, bodyRaw: body, parentId });
}

describe("GET /app/groups/:ref/posts", () => {
  it("lists the group's posts as the member sees them, newest first, with plain text and author", async () => {
    const g = await installedGroup(vores, { name: "Læseklubben" });
    await createMembership(member.id, g.id);
    const named = await person(g);
    const older = await createPost({ groupId: g.id, authorId: named.id, bodyRaw: "Første opslag" });
    const viaApp = await appCall(server, token, "POST", "/posts", {
      group: String(g.id),
      author: { type: "user", sub: String(member.id) },
      title: "Næste møde",
      body: `Hej @[${named.id}], vi ses **torsdag** & tager [plader](https://example.test) med.`,
    });
    expect(viaApp.statusCode, viaApp.body).toBe(201);
    const asApp = await appCall(server, token, "POST", "/posts", {
      group: String(g.id),
      author: { type: "app" },
      body: "Fra klubhuset",
    });
    expect(asApp.statusCode, asApp.body).toBe(201);
    await comment(older, g.id, member.id, "Svar");

    const res = await readPosts(g.id, member.id);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const body = res.json();
    expect(body.nextCursor).toBeNull();
    const posts = body.posts as Array<Record<string, any>>;
    expect(posts.map((p) => p.id)).toEqual([asApp.json().id, viaApp.json().id, String(older)]);

    // The same posts, in the same order, as the web's group page for this person.
    expect((await webFeed(memberSession, g.id)).map((c) => String(c.id))).toEqual(posts.map((p) => p.id));

    const written = posts[1]!;
    expect(written).toEqual({
      id: viaApp.json().id,
      url: viaApp.json().url,
      author: {
        sub: String(member.id),
        name: "Anna Nielsen",
        picture: expect.stringMatching(/^https:\/\/theta\.example\.test\//),
      },
      title: "Næste møde",
      text: expect.any(String),
      createdAt: expect.any(String),
      editedAt: null,
      commentCount: 0,
      attachmentCount: 0,
      viaApp: { name: "Vores DN", postedAsApp: false },
    });
    // No markup; a mention reads as the name, a link as its text.
    const namedName = (await admin<{ name: string }[]>`SELECT name FROM users WHERE id = ${named.id}`)[0]!.name;
    expect(written.text).toBe(`Hej @${namedName}, vi ses torsdag & tager plader med.`);

    expect(posts[0]!.viaApp).toEqual({ name: "Vores DN", postedAsApp: true });
    expect(posts[0]!.author.sub).toBe(String(vores.botUserId));
    expect(posts[2]).toMatchObject({ text: "Første opslag", title: null, viaApp: null, commentCount: 1 });
  });

  it("keeps the body's paragraphs and line breaks in text, decodes entities, and a mention still reads as the name", async () => {
    const g = await installedGroup(vores, { name: uniq("Afsnit") });
    await createMembership(member.id, g.id);
    const named = await person(g);
    const res = await appCall(server, token, "POST", "/posts", {
      group: String(g.id),
      author: { type: "user", sub: String(member.id) },
      body: `Første afsnit, til @[${named.id}].\n\nAndet afsnit\nmed et linjeskift & 5 < 7.`,
    });
    expect(res.statusCode, res.body).toBe(201);
    const [stored] = await admin<{ body_html: string }[]>`SELECT body_html FROM posts WHERE id = ${Number(res.json().id)}`;
    expect(stored!.body_html).toMatch(/<br\s*\/?>/);
    const namedName = (await admin<{ name: string }[]>`SELECT name FROM users WHERE id = ${named.id}`)[0]!.name;
    const post = (await postsAs(g.id, member.id)).find((p) => p.id === res.json().id)!;
    expect(post.text).toBe(`Første afsnit, til @${namedName}.\n\nAndet afsnit\nmed et linjeskift & 5 < 7.`);
  });

  it("shows an anonymous post with author null and no anonymousAuthorRef", async () => {
    const g = await installedGroup(vores);
    await createMembership(member.id, g.id);
    const id = await createPost({ groupId: g.id, authorId: member.id, bodyRaw: "Hemmelig beundrer" });
    await admin`UPDATE posts SET is_anonymous = true WHERE id = ${id}`;

    // Even the author's own read: an app may show it to others.
    const [post] = await postsAs(g.id, member.id);
    expect(post!.id).toBe(String(id));
    expect(post!.author).toBeNull();
    expect(post).not.toHaveProperty("anonymousAuthorRef");
    expect(JSON.stringify(post)).not.toContain(String(member.id));
  });

  it("leaves out a held post for its author and for a moderator", async () => {
    const g = await installedGroup(vores);
    await admin`UPDATE groups SET moderation_mode = 'approval_mode' WHERE id = ${g.id}`;
    const author = await person(g, [...READ, "posts"]);
    const moderator = await person(g, READ, "moderator");
    const visible = await createPost({ groupId: g.id, authorId: moderator.id, bodyRaw: "Godkendt" });
    const held = await appCall(server, token, "POST", "/posts", {
      group: String(g.id),
      author: { type: "user", sub: String(author.id) },
      body: "Venter på godkendelse",
    });
    expect(held.statusCode, held.body).toBe(201);

    // The web shows it to its author, dimmed — the app does not.
    const authorSession = await signIn(server, author.email);
    expect((await webFeed(authorSession, g.id)).map((c) => String(c.id))).toContain(held.json().id);

    for (const reader of [author, moderator]) {
      expect((await postsAs(g.id, reader.id)).map((p) => p.id)).toEqual([String(visible)]);
    }
    // …and its comments are not a way round it, for its author either.
    const thread = await readComments(held.json().id, author.id);
    expect(thread.statusCode, thread.body).toBe(404);
  });

  it("lets a suspended member read", async () => {
    const g = await installedGroup(vores);
    const suspended = await person(g);
    await admin`
      UPDATE memberships SET suspended_until = now() + interval '7 days', suspension_reason = 'Pause'
       WHERE user_id = ${suspended.id} AND group_id = ${g.id}`;
    const id = await createPost({ groupId: g.id, authorId: member.id, bodyRaw: "Stadig læsbar" });
    expect((await postsAs(g.id, suspended.id)).map((p) => p.id)).toEqual([String(id)]);
  });

  it("refuses a person whose whole account Theta's staff suspended (OSO-1596), until it is lifted", async () => {
    const g = await installedGroup(vores);
    const reader = await person(g);
    const id = await createPost({ groupId: g.id, authorId: member.id, bodyRaw: "Ikke for en suspenderet" });
    await admin`UPDATE users SET suspended_till = '9999-12-31' WHERE id = ${reader.id}`;
    expect((await readPosts(g.id, reader.id)).statusCode).toBe(404);
    expect((await readComments(id, reader.id)).statusCode).toBe(404);
    await admin`UPDATE users SET suspended_till = NULL WHERE id = ${reader.id}`;
    expect((await postsAs(g.id, reader.id)).map((p) => p.id)).toEqual([String(id)]);
  });

  it("answers the same 404 body for: unknown sub, no consent, revoked consent, consent without feed, non-member of a public group, pending member, group not installed, unknown group", async () => {
    const notInstalled = await createGroup({ slug: uniq("ikke-installeret") });
    await createMembership(member.id, notInstalled.id);
    const postInGroup = await createPost({ groupId: group.id, authorId: member.id, bodyRaw: "Et opslag" });
    const postElsewhere = await createPost({ groupId: notInstalled.id, authorId: member.id, bodyRaw: "Andetsteds" });

    const noConsent = await person(group, null);
    const revoked = await person(group, null);
    await consent(revoked.id, vores.id, true, READ);
    const noFeed = await person(group, ["openid", "profile", "posts"]);
    const stranger = await person(null);
    const pending = await person(null);
    await createMembership(pending.id, group.id, { status: "pending" });
    const deleted = await person(group);
    await admin`UPDATE users SET deleted_at = now() WHERE id = ${deleted.id}`;

    const responses = [
      await readPosts(group.id, "999999999999"),
      await readPosts(group.id, "not-a-sub"),
      await readPosts(group.id, noConsent.id),
      await readPosts(group.id, revoked.id),
      await readPosts(group.id, noFeed.id),
      await readPosts(group.id, stranger.id),
      await readPosts(group.id, pending.id),
      await readPosts(group.id, deleted.id),
      await readPosts(group.id, vores.botUserId),
      await readPosts(notInstalled.id, member.id),
      await readPosts("findes-ikke", member.id),
      await readPosts("987654321987", member.id),
      // The comment read, on the same terms.
      await readComments(postInGroup, "999999999999"),
      await readComments(postInGroup, noFeed.id),
      await readComments(postInGroup, stranger.id),
      await readComments(postInGroup, pending.id),
      await readComments(postElsewhere, member.id),
      await readComments("987654321987", member.id),
    ];
    for (const res of responses) expect(res.statusCode, res.body).toBe(404);
    // The body is the error and the request's own id, nothing else.
    const bodyOf = (res: (typeof responses)[number]) => {
      const { meta, ...rest } = res.json();
      expect(Object.keys(meta)).toEqual(["requestId"]);
      return rest;
    };
    const first = bodyOf(responses[0]!);
    expect(first.error.code).toBe("notFound");
    for (const res of responses) expect(bodyOf(res)).toEqual(first);

    // And the stranger reads the public group on the web: the difference is deliberate.
    const strangerSession = await signIn(server, stranger.email);
    expect(await webFeed(strangerSession, group.id)).toBeDefined();
  });

  it("reads a private group as its member does on the web, and refuses a consenting non-member", async () => {
    const g = await installedGroup(vores, { privacyLevel: "private_group" });
    await createMembership(member.id, g.id);
    const outsider = await person(null);
    const id = await createPost({ groupId: g.id, authorId: member.id, bodyRaw: "Kun for medlemmer" });

    const posts = await postsAs(g.id, member.id);
    expect(posts.map((p) => p.id)).toEqual([String(id)]);
    expect((await webFeed(memberSession, g.id)).map((c) => String(c.id))).toEqual(posts.map((p) => p.id));
    expect((await readComments(id, member.id)).statusCode).toBe(200);

    expect((await readPosts(g.id, outsider.id)).statusCode).toBe(404);
    expect((await readComments(id, outsider.id)).statusCode).toBe(404);
  });

  it("refuses an inherited parent-group admin who is not a member", async () => {
    const parent = await createGroup({ name: uniq("Forening") });
    const child = await createGroup({ name: uniq("Udvalg"), parentId: parent.id, privacyLevel: "private_group" });
    await install(vores, child.id);
    const parentAdmin = await person(parent, READ);
    await admin`UPDATE memberships SET role = 'admin' WHERE user_id = ${parentAdmin.id} AND group_id = ${parent.id}`;
    const id = await createPost({ groupId: child.id, authorId: vores.botUserId, bodyRaw: "Kun for udvalget" });

    // The web lets them read it…
    const session = await signIn(server, parentAdmin.email);
    expect((await webFeed(session, child.id)).map((c) => String(c.id))).toContain(String(id));
    // …the app does not.
    expect((await readPosts(child.id, parentAdmin.id)).statusCode).toBe(404);
    expect((await readComments(id, parentAdmin.id)).statusCode).toBe(404);
  });

  it("refuses a cursor from another group with 400", async () => {
    const a = await installedGroup(vores);
    const b = await installedGroup(vores);
    await createMembership(member.id, a.id);
    await createMembership(member.id, b.id);
    const first = await createPost({ groupId: a.id, authorId: member.id, bodyRaw: "En" });
    const second = await createPost({ groupId: a.id, authorId: member.id, bodyRaw: "To" });

    const page1 = await readPosts(a.id, member.id, "&limit=1");
    expect(page1.statusCode, page1.body).toBe(200);
    expect(page1.json().posts.map((p: { id: string }) => p.id)).toEqual([String(second)]);
    const cursor = page1.json().nextCursor as string;
    expect(cursor).toEqual(expect.any(String));

    const page2 = await readPosts(a.id, member.id, `&limit=1&cursor=${encodeURIComponent(cursor)}`);
    expect(page2.json()).toEqual({ posts: [expect.objectContaining({ id: String(first) })], nextCursor: null });

    const elsewhere = await readPosts(b.id, member.id, `&cursor=${encodeURIComponent(cursor)}`);
    expect(elsewhere.statusCode, elsewhere.body).toBe(400);
    expect(elsewhere.json().error.code).toBe("cursorMismatch");
  });

  it("refuses a missing viewer and a limit over 50 with 400", async () => {
    expect((await appCall(server, token, "GET", `/groups/${group.id}/posts`)).statusCode).toBe(400);
    expect((await readPosts(group.id, member.id, "&limit=51")).statusCode).toBe(400);
    expect((await readPosts(group.id, member.id, "&limit=0")).statusCode).toBe(400);
  });
});

describe("GET /app/posts/:id/comments", () => {
  it("lists a thread depth-first with parentId and depth, and pages with nextCursor", async () => {
    const g = await installedGroup(vores);
    await createMembership(member.id, g.id);
    const root = await createPost({ groupId: g.id, authorId: member.id, bodyRaw: "Hvad lytter I til?" });
    const c1 = await comment(root, g.id, member.id, "Første");
    const c2 = await comment(root, g.id, vores.botUserId, "Anden");
    await admin`UPDATE posts SET via_app_id = ${vores.id} WHERE id = ${c2}`;
    const c1a = await comment(root, g.id, member.id, "Svar på første", c1);

    const page1 = await readComments(root, member.id, "&limit=2");
    expect(page1.statusCode, page1.body).toBe(200);
    const body1 = page1.json();
    expect(body1.comments).toEqual([
      {
        id: String(c1),
        url: `${FRONTEND}/grupper/${g.id}/opslag/${root}#kommentar-${c1}`,
        parentId: null,
        depth: 0,
        author: { sub: String(member.id), name: "Anna Nielsen", picture: expect.any(String) },
        title: null,
        text: "Første",
        createdAt: expect.any(String),
        editedAt: null,
        attachmentCount: 0,
        viaApp: null,
      },
      expect.objectContaining({ id: String(c1a), parentId: String(c1), depth: 1, text: "Svar på første" }),
    ]);
    expect(body1.nextCursor).toEqual(expect.any(String));

    const page2 = await readComments(root, member.id, `&limit=2&cursor=${encodeURIComponent(body1.nextCursor)}`);
    expect(page2.statusCode, page2.body).toBe(200);
    expect(page2.json()).toEqual({
      comments: [
        expect.objectContaining({
          id: String(c2),
          parentId: null,
          depth: 0,
          viaApp: { name: "Vores DN", postedAsApp: true },
        }),
      ],
      nextCursor: null,
    });

    // A cursor is one thread's.
    const other = await createPost({ groupId: g.id, authorId: member.id, bodyRaw: "Andet" });
    const crossed = await readComments(other, member.id, `&cursor=${encodeURIComponent(body1.nextCursor)}`);
    expect(crossed.statusCode).toBe(400);
  });

  it("leaves out a hidden comment for a moderator", async () => {
    const g = await installedGroup(vores);
    await createMembership(member.id, g.id);
    const moderator = await person(g, READ, "moderator");
    const root = await createPost({ groupId: g.id, authorId: member.id, bodyRaw: "Opslag" });
    const shown = await comment(root, g.id, member.id, "Synlig");
    const hidden = await comment(root, g.id, member.id, "Skjult");
    await comment(root, g.id, member.id, "Svar under det skjulte", hidden);
    await admin`UPDATE posts SET hidden_at = now() WHERE id = ${hidden}`;

    for (const reader of [moderator, member]) {
      const res = await readComments(root, reader.id);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().comments.map((c: { id: string }) => c.id)).toEqual([String(shown)]);
    }
    // The post's count is the same visible thread.
    const [post] = await postsAs(g.id, moderator.id);
    expect(post!.commentCount).toBe(1);
  });

  it("shows an anonymous comment with author null", async () => {
    const g = await installedGroup(vores);
    await createMembership(member.id, g.id);
    const root = await createPost({ groupId: g.id, authorId: member.id, bodyRaw: "Opslag" });
    const anon = await comment(root, g.id, member.id, "Anonymt svar");
    await admin`UPDATE posts SET is_anonymous = true WHERE id = ${anon}`;
    const res = await readComments(root, member.id);
    expect(res.statusCode, res.body).toBe(200);
    const [c] = res.json().comments;
    expect(c.author).toBeNull();
    expect(c).not.toHaveProperty("anonymousAuthorRef");
  });

  it("is a 404 for an event post's comments", async () => {
    const g = await installedGroup(vores);
    await createMembership(member.id, g.id);
    const [event] = await admin<{ id: number }[]>`
      INSERT INTO events (author_id, title, starts_at)
      VALUES (${member.id}, 'Lyttemøde', now() + interval '2 days') RETURNING id`;
    await admin`INSERT INTO event_groups (event_id, group_id) VALUES (${event!.id}, ${g.id})`;
    const [eventPost] = await admin<{ id: number }[]>`
      INSERT INTO posts (container_type, container_id, group_id, author_id, body_raw, body_html, published_at)
      VALUES ('event', ${event!.id}, ${g.id}, ${member.id}, 'Hvem tager med?', '<p>Hvem tager med?</p>', now())
      RETURNING id`;

    const res = await readComments(Number(eventPost!.id), member.id);
    expect(res.statusCode, res.body).toBe(404);
    expect(res.json().error.code).toBe("notFound");
    // Nor is it on the group's list.
    expect((await postsAs(g.id, member.id)).map((p) => p.id)).not.toContain(String(eventPost!.id));
  });

  it("is a 404 for a comment's id: the read is a post's thread", async () => {
    const g = await installedGroup(vores);
    await createMembership(member.id, g.id);
    const root = await createPost({ groupId: g.id, authorId: member.id, bodyRaw: "Opslag" });
    const c = await comment(root, g.id, member.id, "Kommentar");
    expect((await readComments(c, member.id)).statusCode).toBe(404);
  });
});
