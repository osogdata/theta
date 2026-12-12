import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import postgres from "postgres";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetConfig } from "../src/config.ts";
import { closeSystemData } from "../src/data/notifications.ts";
import { RecordingQueue, setJobQueue } from "../src/modules/notifications/queue.ts";
import { runThetaNewsPublishJob } from "../src/modules/notifications/theta-news-publish.ts";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/types.ts";
import { buildServer } from "../src/server.ts";
import { createUpload } from "./auth-helpers.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createPost,
  createUser,
  ensureThetaNewsGroup,
  type SeededUser,
} from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * "NYHEDER FRA THETA" — OSO-2326
 * (theta-internal/plans/superpowers/specs/2026-12-12-theta-news-design.md)
 *
 * The team's miniblog: posts in one hidden system group that nobody is a
 * member of, readable by everyone once published and by site admins before
 * then (D7), taken part in by any signed-in, verified member (D6), pushed
 * once at their time to the members who said yes (D10/D11/D13).
 */

let app: FastifyInstance;
let siteAdmin: SeededUser;
let otherAdmin: SeededUser;
let reader: SeededUser;
let unverified: SeededUser;
let suspended: SeededUser;
const cookies: Record<number, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };

const get = (url: string, user?: SeededUser | null) =>
  app.inject({ method: "GET", url, headers: { ...CLIENT, ...(user ? { cookie: cookies[user.id]! } : {}) } });

const send = (
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  user: SeededUser,
  payload?: Record<string, unknown>,
) =>
  app.inject({
    method,
    url,
    headers: { ...CLIENT, cookie: cookies[user.id]!, "idempotency-key": randomUUID() },
    ...(payload === undefined ? {} : { payload }),
  });

const errorCode = (res: { body: string; json: <T>() => T }) =>
  res.body === "" ? undefined : res.json<{ error?: { code?: string } }>().error?.code;

async function verify(userId: number): Promise<void> {
  await admin`
    INSERT INTO user_profiles (user_id, verified_at) VALUES (${userId}, now())
    ON CONFLICT (user_id) DO UPDATE SET verified_at = now()`;
}

/** A post by the site admin, published now unless `publishAt` says otherwise. */
async function news(extra: Record<string, unknown> = {}, by: SeededUser = siteAdmin): Promise<number> {
  const res = await send("POST", "/api/v1/theta-news", by, {
    headline: "Nyt fra Theta",
    bodyMarkdown: "Vi har lavet noget nyt.",
    ...extra,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().data.id as number;
}

const inADay = () => new Date(Date.now() + 86_400_000).toISOString();

/** Move a post's time, as the clock would. */
async function publishedAgo(postId: number, ms: number): Promise<void> {
  await admin`UPDATE theta_news_posts SET publish_at = now() - ${`${ms} milliseconds`}::interval WHERE post_id = ${postId}`;
}

beforeAll(async () => {
  setJobQueue(new RecordingQueue());
  // OSO-1577 in force: taking part needs a verified account, as everywhere.
  process.env.THETA_VERIFICATION_REQUIRED_FROM = "2020-01-01";
  resetConfig();
  app = await buildServer();
  await app.ready();
  await ensureThetaNewsGroup();
  siteAdmin = await createUser({ name: "Redaktør Et", admin: true, email: `${randomUUID()}@example.org` });
  otherAdmin = await createUser({ name: "Redaktør To", admin: true, email: `${randomUUID()}@example.org` });
  reader = await createUser({ name: "Læser", email: `${randomUUID()}@example.org` });
  unverified = await createUser({ name: "Uverificeret", email: `${randomUUID()}@example.org` });
  suspended = await createUser({ name: "Udelukket", email: `${randomUUID()}@example.org` });
  for (const u of [siteAdmin, otherAdmin, reader, suspended]) await verify(u.id);
  for (const u of [siteAdmin, otherAdmin, reader, unverified, suspended]) cookies[u.id] = await signIn(u.id);
  await admin`UPDATE users SET suspended_at = now(), suspended_till = now() + interval '30 days' WHERE id = ${suspended.id}`;
});

afterAll(async () => {
  delete process.env.THETA_VERIFICATION_REQUIRED_FROM;
  resetConfig();
  await app.close();
  await closeSystemData();
  await closeFactories();
});

describe("the read rule (D7)", () => {
  it("serves a published post to everybody, signed in or not", async () => {
    const id = await news();
    for (const who of [null, reader, unverified]) {
      const res = await get(`/api/v1/posts/${id}`, who);
      expect(res.statusCode, res.body).toBe(200);
      const post = res.json().data;
      expect(post.thetaNews).toMatchObject({ headline: "Nyt fra Theta", published: true, commentsClosed: false });
      expect(post.thetaNews.canManage).toBe(false);
      expect(post.permalink).toBe(`/om/nyheder/${id}`);
      expect((await get(`/api/v1/posts/${id}/comments`, who)).statusCode).toBe(200);
    }
    const said = await send("POST", `/api/v1/posts/${id}/comments`, reader, { bodyMarkdown: "Læst og forstået" });
    expect(said.statusCode, said.body).toBe(201);
    const commentId = said.json().data.id as number;
    // Signed in, the comments are there, whoever the reader is.
    const readerThread = (await get(`/api/v1/posts/${id}/comments`, unverified)).json().data as {
      id: number;
      bodyHtml: string;
    }[];
    expect(readerThread.map((c) => c.id)).toEqual([commentId]);
    expect(readerThread[0]!.bodyHtml).toContain("Læst og forstået");
    const list = (await get("/api/v1/theta-news")).json().data as { id: number }[];
    expect(list.map((p) => p.id)).toContain(id);
  });

  it("shows nobody signed out a comment, only the post (review round 2)", async () => {
    const id = await news();
    const said = await send("POST", `/api/v1/posts/${id}/comments`, reader, { bodyMarkdown: "Kun for indloggede" });
    const commentId = said.json().data.id as number;

    const anonThread = await get(`/api/v1/posts/${id}/comments`);
    expect(anonThread.statusCode, anonThread.body).toBe(200);
    expect(anonThread.json().data).toEqual([]);
    expect(anonThread.body).not.toContain("Kun for indloggede");
    expect((await get(`/api/v1/posts/${commentId}`)).statusCode).toBe(404);

    const anonCards = (await get("/api/v1/theta-news")).json().data as { id: number; comments: unknown[] }[];
    const card = anonCards.find((c) => c.id === id)!;
    expect(card.comments).toEqual([]);
    expect(JSON.stringify(card)).not.toContain("Kun for indloggede");
    const anonPost = (await get(`/api/v1/posts/${id}`)).json().data;
    expect(anonPost.comments ?? []).toEqual([]);

    const signedIn = (await get("/api/v1/theta-news", unverified)).json().data as { id: number; comments: { id: number }[] }[];
    expect(signedIn.find((c) => c.id === id)!.comments.map((c) => c.id)).toContain(commentId);
  });

  it("hides a scheduled post from everybody but site admins, at every address", async () => {
    const id = await news({ publishAt: inADay() });
    for (const who of [null, reader]) {
      expect((await get(`/api/v1/posts/${id}`, who)).statusCode).toBe(404);
      expect((await get(`/api/v1/posts/${id}/comments`, who)).statusCode).toBe(404);
      const list = (await get("/api/v1/theta-news", who)).json().data as { id: number }[];
      expect(list.map((p) => p.id)).not.toContain(id);
    }
    const comment = await send("POST", `/api/v1/posts/${id}/comments`, reader, { bodyMarkdown: "Først!" });
    expect(comment.statusCode).toBe(404);
    const react = await send("PUT", `/api/v1/posts/${id}/reaction`, reader, { emoji: "👍" });
    expect(react.statusCode).toBe(404);

    const mine = await get(`/api/v1/posts/${id}`, otherAdmin);
    expect(mine.statusCode, mine.body).toBe(200);
    expect(mine.json().data.thetaNews).toMatchObject({ published: false, canManage: true });
    const adminList = (await get("/api/v1/theta-news", otherAdmin)).json().data as { id: number }[];
    expect(adminList.map((p) => p.id)).toContain(id);
  });

  it("keeps the posts out of the home feed and the group itself out of reach (D17)", async () => {
    // A reader whose feed has something in it, so an absent Nyt post means something.
    const mine = await createGroup({ privacyLevel: "public_group" });
    await createMembership(reader.id, mine.id);
    const groupPost = await createPost({ groupId: mine.id, authorId: otherAdmin.id, bodyRaw: "I gruppen" });
    const id = await news();
    const res = await get("/api/v1/feed", reader);
    expect(res.statusCode).toBe(200);
    const feed = (res.json().data as { post?: { id: number } }[]).map((e) => e.post?.id);
    expect(feed).toContain(groupPost);
    expect(feed).not.toContain(id);
    const [group] = await admin<{ id: number }[]>`SELECT id FROM groups WHERE system_role = 'theta_news'`;
    expect((await get(`/api/v1/groups/${group!.id}`, reader)).statusCode).toBe(404);
  });
});

describe("taking part (D5, D6)", () => {
  it("lets a verified non-member react and comment", async () => {
    const id = await news();
    const post = (await get(`/api/v1/posts/${id}`, reader)).json().data;
    expect(post.can).toMatchObject({ react: true, comment: true, edit: false, delete: false, pin: false });
    const react = await send("PUT", `/api/v1/posts/${id}/reaction`, reader, { emoji: "👍" });
    expect(react.statusCode, react.body).toBe(200);
    const comment = await send("POST", `/api/v1/posts/${id}/comments`, reader, { bodyMarkdown: "Fint!" });
    expect(comment.statusCode, comment.body).toBe(201);
    expect(comment.json().data.can).toMatchObject({ reply: true, react: true });
  });

  it("takes pictures under the theta_news scope, on the post and on a reader's comment", async () => {
    const picture = async (owner: SeededUser) => {
      const upload = await createUpload(undefined, owner.id);
      await admin`UPDATE uploads SET scope_type = 'theta_news', scope_id = NULL WHERE id = ${upload.id}`;
      return upload.id;
    };
    const id = await news({ attachments: [{ uploadId: await picture(siteAdmin) }] });
    const post = (await get(`/api/v1/posts/${id}`)).json().data;
    expect(post.attachments).toHaveLength(1);

    const comment = await send("POST", `/api/v1/posts/${id}/comments`, reader, {
      bodyMarkdown: "Se her",
      attachments: [{ uploadId: await picture(reader) }],
    });
    expect(comment.statusCode, comment.body).toBe(201);
    expect(comment.json().data.attachments).toHaveLength(1);

  });

  it("refuses an unverified member's comment and reaction, and a suspended account has no session", async () => {
    const id = await news();
    const comment = await send("POST", `/api/v1/posts/${id}/comments`, unverified, { bodyMarkdown: "Hej" });
    expect(comment.statusCode).toBe(403);
    expect(errorCode(comment)).toBe("identityVerificationRequired");
    const react = await send("PUT", `/api/v1/posts/${id}/reaction`, unverified, { emoji: "👍" });
    expect(errorCode(react)).toBe("identityVerificationRequired");

    const asSuspended = await send("POST", `/api/v1/posts/${id}/comments`, suspended, { bodyMarkdown: "Hej" });
    expect(asSuspended.statusCode).toBe(401);
    const card = (await get(`/api/v1/posts/${id}`, suspended)).json().data;
    expect(card.can).toMatchObject({ react: false, comment: false });
  });

  it("closes the comments, to new comments and replies alike", async () => {
    const id = await news();
    const first = await send("POST", `/api/v1/posts/${id}/comments`, reader, { bodyMarkdown: "Før" });
    expect(first.statusCode).toBe(201);
    const close = await send("PATCH", `/api/v1/theta-news/${id}`, otherAdmin, { commentsClosed: true });
    expect(close.statusCode, close.body).toBe(200);
    expect(close.json().data.thetaNews.commentsClosed).toBe(true);
    expect(close.json().data.can.comment).toBe(false);

    expect((await get(`/api/v1/posts/${id}`, reader)).json().data.can.comment).toBe(false);
    const thread = (await get(`/api/v1/posts/${id}/comments`, reader)).json().data as { can: { reply: boolean } }[];
    expect(thread[0]!.can.reply).toBe(false);
    const again = await send("POST", `/api/v1/posts/${id}/comments`, reader, { bodyMarkdown: "Efter" });
    expect(again.statusCode).toBe(403);
    const reply = await send("POST", `/api/v1/posts/${first.json().data.id}/comments`, reader, { bodyMarkdown: "Svar" });
    expect(reply.statusCode).toBe(403);
  });

  it("does not tell the author of each reaction or comment, but tells a commenter who is answered (D14)", async () => {
    const id = await news();
    await send("PUT", `/api/v1/posts/${id}/reaction`, reader, { emoji: "👍" });
    const comment = await send("POST", `/api/v1/posts/${id}/comments`, reader, { bodyMarkdown: "Spørgsmål" });
    const commentId = comment.json().data.id as number;
    const [toAuthor] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM notifications WHERE user_id = ${siteAdmin.id} AND root_post_id = ${id}`;
    expect(toAuthor!.n).toBe(0);

    const answer = await send("POST", `/api/v1/posts/${commentId}/comments`, otherAdmin, { bodyMarkdown: "Svar" });
    expect(answer.statusCode, answer.body).toBe(201);
    const bell = (await get("/api/v1/notifications", reader)).json().data as Record<string, any>[];
    const row = bell.find((n) => n.notificationType === "reply");
    expect(row, JSON.stringify(bell)).toBeDefined();
    expect(row!.href).toBe(`/om/nyheder/${id}#kommentar-${answer.json().data.id}`);
    const [mailed] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pending_notification_emails WHERE user_id = ${reader.id}`;
    expect(mailed!.n).toBe(0);
  });
});

describe("writes are site admins' (D4)", () => {
  it("refuses the composer, the edits, the delete and the audience to anybody else", async () => {
    const id = await news();
    expect((await send("POST", "/api/v1/theta-news", reader, { headline: "x", bodyMarkdown: "y" })).statusCode).toBe(403);
    expect((await send("PATCH", `/api/v1/theta-news/${id}`, reader, { headline: "x" })).statusCode).toBe(403);
    expect((await send("DELETE", `/api/v1/theta-news/${id}`, reader)).statusCode).toBe(403);
    expect((await get("/api/v1/theta-news/audience", reader)).statusCode).toBe(403);
    expect((await send("PATCH", `/api/v1/posts/${id}`, reader, { bodyMarkdown: "Ændret" })).statusCode).toBe(403);
    // Not even its own author deletes it through the generic address.
    expect((await send("DELETE", `/api/v1/posts/${id}`, siteAdmin)).statusCode).toBe(403);
  });

  it("lets any site admin edit the body, the headline and the time, and delete it", async () => {
    const id = await news({ publishAt: inADay() });
    const body = await send("PATCH", `/api/v1/posts/${id}`, otherAdmin, { bodyMarkdown: "Rettet af en anden" });
    expect(body.statusCode, body.body).toBe(200);
    expect(body.json().data.bodyMarkdown).toBe("Rettet af en anden");
    const meta = await send("PATCH", `/api/v1/theta-news/${id}`, otherAdmin, {
      headline: "Ny overskrift",
      publishAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
    });
    expect(meta.statusCode, meta.body).toBe(200);
    expect(meta.json().data.thetaNews.headline).toBe("Ny overskrift");

    const out = await news();
    const late = await send("PATCH", `/api/v1/theta-news/${out}`, otherAdmin, { publishAt: inADay() });
    expect(late.statusCode).toBe(409);

    expect((await send("DELETE", `/api/v1/theta-news/${id}`, otherAdmin)).statusCode).toBe(204);
    expect((await get(`/api/v1/posts/${id}`, otherAdmin)).statusCode).toBe(404);
  });

  it("refuses a headline that is empty or longer than 80 characters (D3)", async () => {
    const empty = await send("POST", "/api/v1/theta-news", siteAdmin, { headline: "  ", bodyMarkdown: "y" });
    expect(empty.statusCode).toBe(422);
    const long = await send("POST", "/api/v1/theta-news", siteAdmin, { headline: "x".repeat(81), bodyMarkdown: "y" });
    expect(long.statusCode).toBe(422);
  });
});

describe("the feed card, GET /theta-news/top (D8, D9)", () => {
  beforeEach(async () => {
    await admin`DELETE FROM theta_news_readers`;
  });

  it("shows the newest post until it is seen, and a newer one brings it back", async () => {
    const older = await news({ headline: "Første" });
    await publishedAgo(older, 60_000);
    const newest = await news({ headline: "Anden" });
    let top = (await get("/api/v1/theta-news/top", reader)).json().data;
    expect(top.post?.id).toBe(newest);
    expect(top.post.thetaNews.headline).toBe("Anden");

    expect((await send("POST", "/api/v1/theta-news/seen", reader, { postId: newest })).statusCode).toBe(204);
    expect((await get("/api/v1/theta-news/top", reader)).json().data.post).toBeNull();
    // A late mark for the older one does not bring the newer card back.
    expect((await send("POST", "/api/v1/theta-news/seen", reader, { postId: older })).statusCode).toBe(204);
    expect((await get("/api/v1/theta-news/top", reader)).json().data.post).toBeNull();

    const newer = await news({ headline: "Tredje" });
    top = (await get("/api/v1/theta-news/top", reader)).json().data;
    expect(top.post?.id).toBe(newer);
  });

  it("shows nothing with \"Vis i mit feed\" off", async () => {
    await news();
    const off = await send("PUT", "/api/v1/me/theta-news", reader, { inFeed: false });
    expect(off.json().data).toMatchObject({ inFeed: false });
    expect((await get("/api/v1/theta-news/top", reader)).json().data).toEqual({ post: null, askPush: false });
  });

  it("shows nothing once the newest post is more than 7 days old", async () => {
    const id = await news();
    await publishedAgo(id, 8 * 86_400_000);
    await admin`UPDATE theta_news_posts SET publish_at = LEAST(publish_at, now() - interval '8 days')`;
    expect((await get("/api/v1/theta-news/top", reader)).json().data.post).toBeNull();
  });

  it("shows a newcomer no post from before they signed up, and the next one with the push question", async () => {
    const before = await news({ headline: "Før" });
    const newcomer = await createUser({ name: "Ny", email: `${randomUUID()}@example.org` });
    await verify(newcomer.id);
    cookies[newcomer.id] = await signIn(newcomer.id);
    expect((await get("/api/v1/theta-news/top", newcomer)).json().data).toEqual({ post: null, askPush: false });
    // Somebody who was here already still gets it.
    expect((await get("/api/v1/theta-news/top", reader)).json().data.post?.id).toBe(before);

    const next = await news({ headline: "Efter" });
    const top = (await get("/api/v1/theta-news/top", newcomer)).json().data;
    expect(top.post?.id).toBe(next);
    expect(top.askPush).toBe(true);
  });

  it("never shows a scheduled post, even to a site admin", async () => {
    const id = await news({ publishAt: inADay() });
    const top = (await get("/api/v1/theta-news/top", siteAdmin)).json().data;
    expect(top.post?.id).not.toBe(id);
  });
});

describe("the push answer (D10)", () => {
  it("is not asked, then yes, then no", async () => {
    await admin`DELETE FROM theta_news_readers`;
    await admin`UPDATE notification_preferences SET push_theta_news = NULL WHERE user_id = ${otherAdmin.id}`;
    await news();
    expect((await get("/api/v1/me/theta-news", otherAdmin)).json().data).toEqual({ push: null, inFeed: true });
    expect((await get("/api/v1/theta-news/top", otherAdmin)).json().data.askPush).toBe(true);

    const yes = await send("PUT", "/api/v1/me/theta-news", otherAdmin, { push: true });
    expect(yes.json().data).toEqual({ push: true, inFeed: true });
    expect((await get("/api/v1/theta-news/top", otherAdmin)).json().data.askPush).toBe(false);

    const no = await send("PUT", "/api/v1/me/theta-news", otherAdmin, { push: false });
    expect(no.json().data).toEqual({ push: false, inFeed: true });
    expect((await get("/api/v1/me/theta-news", otherAdmin)).json().data.push).toBe(false);
    expect((await get("/api/v1/theta-news/top", otherAdmin)).json().data.askPush).toBe(false);

    const bad = await send("PUT", "/api/v1/me/theta-news", otherAdmin, { push: null });
    expect(bad.statusCode).toBe(422);
  });
});

describe("the publisher (D10, D11, D13)", () => {
  it("pushes each due post once, to the members who said yes only, whatever their activity switch", async () => {
    // Everything earlier in the file is out already: start from nothing due.
    await runThetaNewsPublishJob();
    const yes = await createUser({ name: "Ja", email: `${randomUUID()}@example.org` });
    const no = await createUser({ name: "Nej", email: `${randomUUID()}@example.org` });
    const unasked = await createUser({ name: "Ved ikke", email: `${randomUUID()}@example.org` });
    cookies[yes.id] = await signIn(yes.id);
    await admin`
      INSERT INTO notification_preferences (user_id, push_theta_news, push_activity, in_app_activity)
      VALUES (${yes.id}, true, false, false), (${no.id}, false, true, true)`;

    const due = await news({ headline: "Nu er den her" });
    const later = await news({ headline: "Senere", publishAt: inADay() });
    const gone = await news({ headline: "Fortrudt", publishAt: inADay() });
    expect((await send("DELETE", `/api/v1/theta-news/${gone}`, siteAdmin)).statusCode).toBe(204);
    await admin`UPDATE theta_news_posts SET publish_at = now() - interval '1 minute' WHERE post_id = ${gone}`;

    // Two replicas on the same tick.
    const [a, b] = await Promise.all([runThetaNewsPublishJob(), runThetaNewsPublishJob()]);
    expect(a.posts + b.posts).toBe(2);

    const rows = await admin<{ user_id: number; data: Record<string, unknown>; in_bell: boolean }[]>`
      SELECT user_id, data, in_bell FROM notifications WHERE notification_type = ${NOTIFICATION_TYPES.thetaNews}`;
    const recipients = rows.map((r) => Number(r.user_id));
    expect(recipients).toContain(yes.id);
    expect(recipients).not.toContain(no.id);
    expect(recipients).not.toContain(unasked.id);
    const mine = rows.filter((r) => Number(r.user_id) === yes.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.data).toMatchObject({ text: "Nu er den her", href: `/om/nyheder/${due}` });
    expect(mine[0]!.in_bell).toBe(true);

    const [pushed] = await admin<{ pushed: boolean }[]>`
      SELECT pushed_at IS NOT NULL AS pushed FROM theta_news_posts WHERE post_id = ${later}`;
    expect(pushed!.pushed).toBe(false);

    // Once: a second tick, and an edit, push nothing more.
    await send("PATCH", `/api/v1/theta-news/${due}`, siteAdmin, { headline: "Rettet" });
    expect((await runThetaNewsPublishJob()).posts).toBe(0);
    const [count] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM notifications WHERE notification_type = ${NOTIFICATION_TYPES.thetaNews} AND user_id = ${yes.id}`;
    expect(count!.n).toBe(1);

    const bell = (await get("/api/v1/notifications", yes)).json().data as Record<string, any>[];
    const row = bell.find((n) => n.notificationType === "theta_news");
    expect(row).toMatchObject({ text: "Theta: Nu er den her", href: `/om/nyheder/${due}`, actor: null });
    expect(row!.app.name).toBe("Theta");
    // The post it is about, as on every post notification: opening it reads the row.
    expect(row!.postId).toBe(due);
    expect(row!.isRead).toBe(false);
    const opened = await send("POST", "/api/v1/notifications/read", yes, { postId: due });
    expect(opened.statusCode, opened.body).toBe(200);
    const after = (await get("/api/v1/notifications", yes)).json().data as Record<string, any>[];
    expect(after.find((n) => n.notificationType === "theta_news")!.isRead).toBe(true);
    const [mail] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pending_notification_emails WHERE user_id = ${yes.id}`;
    expect(mail!.n).toBe(0);

    const audience = await get("/api/v1/theta-news/audience", siteAdmin);
    expect(audience.json().data.pushCount).toBeGreaterThanOrEqual(1);
  });
});

describe("review round 1", () => {
  it("gives a comment's author, a site admin and anybody else a comment's own `can` (D4 is the root's)", async () => {
    const id = await news();
    const made = await send("POST", `/api/v1/posts/${id}/comments`, reader, { bodyMarkdown: "Min kommentar" });
    const commentId = made.json().data.id as number;
    const canOf = async (who: SeededUser) => (await get(`/api/v1/posts/${commentId}`, who)).json().data.can;

    expect(await canOf(reader)).toMatchObject({ edit: true, delete: true });
    // A site admin is staff: may remove it, may not rewrite it.
    expect(await canOf(otherAdmin)).toMatchObject({ edit: false, delete: true });
    const third = await createUser({ name: "Tredje", email: `${randomUUID()}@example.org` });
    await verify(third.id);
    cookies[third.id] = await signIn(third.id);
    expect(await canOf(third)).toMatchObject({ edit: false, delete: false });

    // And what `can` says, the routes do.
    expect((await send("PATCH", `/api/v1/posts/${commentId}`, reader, { bodyMarkdown: "Rettet" })).statusCode).toBe(200);
    expect((await send("PATCH", `/api/v1/posts/${commentId}`, otherAdmin, { bodyMarkdown: "Nej" })).statusCode).toBe(403);
  });

  it("shows closed comments as closed in the previews of the list and the card", async () => {
    await admin`DELETE FROM theta_news_readers`;
    const id = await news({ headline: "Lukket tråd" });
    await send("POST", `/api/v1/posts/${id}/comments`, reader, { bodyMarkdown: "Før lukning" });
    const open = await news({ headline: "Åben tråd" });
    await send("POST", `/api/v1/posts/${open}/comments`, reader, { bodyMarkdown: "Stadig åben" });
    await publishedAgo(open, 60_000);
    await send("PATCH", `/api/v1/theta-news/${id}`, siteAdmin, { commentsClosed: true });

    type Card = { id: number; can: { comment: boolean }; comments: { can: { reply: boolean } }[] };
    const list = (await get("/api/v1/theta-news", reader)).json().data as Card[];
    const closedCard = list.find((c) => c.id === id)!;
    expect(closedCard.can.comment).toBe(false);
    expect(closedCard.comments[0]!.can.reply).toBe(false);
    const openCard = list.find((c) => c.id === open)!;
    expect(openCard.comments[0]!.can.reply).toBe(true);
    // The list keeps its order: newest first.
    expect(list.findIndex((c) => c.id === id)).toBeLessThan(list.findIndex((c) => c.id === open));

    const top = (await get("/api/v1/theta-news/top", reader)).json().data as { post: Card | null };
    expect(top.post?.id).toBe(id);
    expect(top.post!.comments[0]!.can.reply).toBe(false);
  });

  it("refuses a title or a poll on a Nyt post's edit", async () => {
    const id = await news();
    const titled = await send("PATCH", `/api/v1/posts/${id}`, siteAdmin, { title: "Titel" });
    expect(titled.statusCode).toBe(422);
    const polled = await send("PATCH", `/api/v1/posts/${id}`, siteAdmin, {
      polls: [{ name: "afstemning", options: ["Ja", "Nej"] }],
    });
    expect(polled.statusCode).toBe(422);
  });

  it("tells a comment's author when staff remove it, linking the post on the blog, and mails nothing", async () => {
    const author = await createUser({ name: "Kommentator", email: `${randomUUID()}@example.org` });
    await verify(author.id);
    cookies[author.id] = await signIn(author.id);
    const id = await news();
    const made = await send("POST", `/api/v1/posts/${id}/comments`, author, { bodyMarkdown: "Upassende" });
    const commentId = made.json().data.id as number;
    expect((await send("DELETE", `/api/v1/posts/${commentId}`, otherAdmin)).statusCode).toBe(204);

    const bell = (await get("/api/v1/notifications", author)).json().data as Record<string, any>[];
    const row = bell.find((n) => n.notificationType === "post_rejected");
    expect(row, JSON.stringify(bell)).toBeDefined();
    expect(row!.href).toBe(`/om/nyheder/${id}`);
    const [mailed] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pending_notification_emails WHERE user_id = ${author.id}`;
    expect(mailed!.n).toBe(0);
  });

  it("serves a published post's picture publicly and a scheduled post's to nobody signed out", async () => {
    const picture = async () => {
      const upload = await createUpload(undefined, siteAdmin.id);
      await admin`UPDATE uploads SET scope_type = 'theta_news', scope_id = NULL WHERE id = ${upload.id}`;
      return upload.id;
    };
    const outNow = await picture();
    await news({ attachments: [{ uploadId: outNow }] });
    const later = await picture();
    await news({ attachments: [{ uploadId: later }], publishAt: inADay() });

    // What a signed-out reader of /om/nyheder is handed: the URL itself is
    // plain (the tier is per upload, not the card's `isPublic`).
    const anonList = (await get("/api/v1/theta-news")).json().data as { attachments: { uploadId: number; url: string | null }[] }[];
    const shown = anonList.flatMap((c) => c.attachments).find((a) => a.uploadId === outNow);
    expect(shown, JSON.stringify(anonList.map((c) => c.attachments))).toBeDefined();
    expect(shown!.url).not.toContain("sig=");
    const open = await get(`/api/v1/uploads/${outNow}/content`);
    expect(open.statusCode).toBe(302);
    expect(String(open.headers.location)).not.toContain("sig=");
    expect((await get(`/api/v1/uploads/${later}/content`)).statusCode).toBe(404);
    expect((await get(`/api/v1/uploads/${later}/content`, reader)).statusCode).toBe(404);
  });

  it("refuses a member or a follower in the Nyt group, at the database", async () => {
    const groupId = await ensureThetaNewsGroup();
    await expect(createMembership(reader.id, groupId)).rejects.toThrow(/Nyheder fra Theta group/);
    await expect(
      admin`INSERT INTO group_follows (user_id, group_id) VALUES (${reader.id}, ${groupId})`,
    ).rejects.toThrow(/Nyheder fra Theta group/);
  });

  it("reads a Nyt post's reactions about as cheaply as a group post's (reactions_all asks posts' policies per row)", async () => {
    const [policy] = await admin<{ qual: string }[]>`
      SELECT qual FROM pg_policies WHERE tablename = 'posts' AND policyname = 'posts_theta_news_select'`;
    // A root is a probe of its side row; only a comment walks its thread.
    expect(policy!.qual).toMatch(/CASE\s+WHEN \(parent_id IS NULL\)/);

    const many = 3000;
    const tag = randomUUID().slice(0, 8);
    await admin`
      INSERT INTO users (email, active)
      SELECT ${"bulk-" + tag + "-"} || g || '@example.org', true FROM generate_series(1, ${many}) g`;
    const group = await createGroup({ privacyLevel: "public_group" });
    const timer = await createUser({ name: "Måler", email: `${randomUUID()}@example.org` });
    await createMembership(timer.id, group.id);
    const groupPost = await createPost({ groupId: group.id, authorId: otherAdmin.id, bodyRaw: "Sammenligning" });
    const newsPost = await news();
    for (const postId of [groupPost, newsPost]) {
      await admin`
        INSERT INTO reactions (post_id, user_id, emoji)
        SELECT ${postId}, id, '👍' FROM users WHERE email LIKE ${"bulk-" + tag + "-%"}`;
    }

    const appDb = postgres(process.env.DATABASE_URL!, { max: 1, prepare: false });
    try {
      const fastest = async (postId: number) => {
        let best = Number.POSITIVE_INFINITY;
        for (let i = 0; i < 5; i += 1) {
          const ms = await appDb.begin(async (tx) => {
            await tx`select set_config('app.user_id', ${String(timer.id)}, true)`;
            const start = performance.now();
            const [row] = await tx<{ n: number }[]>`
              SELECT count(*)::int AS n FROM reactions WHERE post_id = ${postId}`;
            expect(row!.n).toBe(many);
            return performance.now() - start;
          });
          best = Math.min(best, ms as number);
        }
        return best;
      };
      const onGroup = await fastest(groupPost);
      const onNews = await fastest(newsPost);
      // Measured before the fix: ~16x the group post's. After: ~2x. Generous
      // on purpose, so a slow runner does not fail it and the old shape does.
      expect(onNews, `group ${onGroup.toFixed(1)} ms, Nyt ${onNews.toFixed(1)} ms`).toBeLessThan(
        Math.max(6 * onGroup, 40),
      );
    } finally {
      await appDb.end();
    }
  });
});

describe("the publisher, review round 1", () => {
  it("skips the suspended, waits for a video, tells nobody of a held post, and pushes a rescheduled-to-now post", async () => {
    await runThetaNewsPublishJob();
    const yes = await createUser({ name: "Ja igen", email: `${randomUUID()}@example.org` });
    const banned = await createUser({ name: "Suspenderet", email: `${randomUUID()}@example.org` });
    await admin`
      INSERT INTO notification_preferences (user_id, push_theta_news)
      VALUES (${yes.id}, true), (${banned.id}, true)`;
    await admin`UPDATE users SET suspended_till = now() + interval '7 days' WHERE id = ${banned.id}`;
    const toldAbout = async (userId: number, postId: number) => {
      const [row] = await admin<{ n: number }[]>`
        SELECT count(*)::int AS n FROM notifications
         WHERE user_id = ${userId} AND notification_type = ${NOTIFICATION_TYPES.thetaNews}
           AND data->>'href' = ${`/om/nyheder/${postId}`}`;
      return row!.n;
    };
    const pushed = async (postId: number) => {
      const [row] = await admin<{ p: boolean }[]>`
        SELECT pushed_at IS NOT NULL AS p FROM theta_news_posts WHERE post_id = ${postId}`;
      return row!.p;
    };

    const held = await news({ headline: "Holdt tilbage" });
    await admin`UPDATE posts SET hidden_at = now() WHERE id = ${held}`;
    const encoding = await news({ headline: "Video på vej" });
    await admin`UPDATE posts SET published_at = NULL WHERE id = ${encoding}`;
    const rescheduled = await news({ headline: "Flyttet frem", publishAt: inADay() });
    const moved = await send("PATCH", `/api/v1/theta-news/${rescheduled}`, siteAdmin, {
      publishAt: new Date(Date.now() - 3_600_000).toISOString(),
    });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(moved.json().data.thetaNews.published).toBe(true);
    expect((await get(`/api/v1/posts/${rescheduled}`, reader)).statusCode).toBe(200);

    await runThetaNewsPublishJob();
    expect(await toldAbout(yes.id, rescheduled)).toBe(1);
    expect(await toldAbout(banned.id, rescheduled)).toBe(0);
    expect(await pushed(held)).toBe(true);
    expect(await toldAbout(yes.id, held)).toBe(0);
    expect(await pushed(encoding)).toBe(false);

    await admin`UPDATE posts SET published_at = now() WHERE id = ${encoding}`;
    await runThetaNewsPublishJob();
    expect(await toldAbout(yes.id, encoding)).toBe(1);
  });
});

describe("review round 2", () => {
  const picture = async (owner: SeededUser) => {
    const upload = await createUpload(undefined, owner.id);
    await admin`UPDATE uploads SET scope_type = 'theta_news', scope_id = NULL WHERE id = ${upload.id}`;
    return upload.id;
  };

  it("keeps the first admin's pictures when another site admin edits the post, and refuses somebody else's file", async () => {
    const a = await picture(siteAdmin);
    const b = await picture(siteAdmin);
    const id = await news({ attachments: [{ uploadId: a }, { uploadId: b }] });
    const uploadsOf = async () =>
      ((await get(`/api/v1/posts/${id}`, reader)).json().data.attachments as { uploadId: number }[]).map((x) => x.uploadId);

    // What PostEditor sends: the new text and the whole list, unchanged.
    const edit = await send("PATCH", `/api/v1/posts/${id}`, otherAdmin, {
      bodyMarkdown: "Rettet af en anden",
      attachments: [{ uploadId: a }, { uploadId: b }],
    });
    expect(edit.statusCode, edit.body).toBe(200);
    expect(await uploadsOf()).toEqual([a, b]);

    // Their own new picture joins; one of the first admin's can be taken off.
    const own = await picture(otherAdmin);
    const added = await send("PATCH", `/api/v1/posts/${id}`, otherAdmin, {
      attachments: [{ uploadId: b }, { uploadId: own }],
    });
    expect(added.statusCode, added.body).toBe(200);
    expect(await uploadsOf()).toEqual([b, own]);

    // A file that is neither theirs nor on the post: 422, and nothing changes.
    const foreign = await picture(reader);
    const refused = await send("PATCH", `/api/v1/posts/${id}`, otherAdmin, {
      attachments: [{ uploadId: b }, { uploadId: own }, { uploadId: foreign }],
    });
    expect(refused.statusCode).toBe(422);
    expect(errorCode(refused)).toBe("attachmentNotOwned");
    expect(await uploadsOf()).toEqual([b, own]);
    // Nor did `a` become passable by having once been on the post.
    const back = await send("PATCH", `/api/v1/posts/${id}`, reader, { attachments: [{ uploadId: a }] });
    expect(back.statusCode).toBe(403);
  });

  it("serves no comment's picture to nobody signed out, and no held post's", async () => {
    const id = await news();
    const onComment = await picture(reader);
    const said = await send("POST", `/api/v1/posts/${id}/comments`, reader, {
      bodyMarkdown: "Med billede",
      attachments: [{ uploadId: onComment }],
    });
    expect(said.statusCode, said.body).toBe(201);
    const commentId = said.json().data.id as number;
    // Staff hide it too: still nobody's signed out, and its author's signed in.
    await admin`UPDATE posts SET hidden_at = now() WHERE id = ${commentId}`;

    const signedOut = await get(`/api/v1/uploads/${onComment}/content`);
    expect(signedOut.statusCode).toBe(404);
    const author = await get(`/api/v1/uploads/${onComment}/content`, reader);
    expect(author.statusCode).toBe(302);
    // Not the public tier: a signed, private URL, never the immutable public one.
    expect(String(author.headers.location)).toContain("sig=");

    // A held root's pictures are not public either (OSO-931's rule).
    const onHeld = await picture(siteAdmin);
    const held = await news({ attachments: [{ uploadId: onHeld }] });
    await admin`UPDATE posts SET hidden_at = now() WHERE id = ${held}`;
    expect((await get(`/api/v1/uploads/${onHeld}/content`)).statusCode).toBe(404);
  });
});
