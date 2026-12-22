import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { resetConfig } from "../src/config.ts";
import { withViewer } from "../src/db/rls.ts";
import { runOperatorDigestJob } from "../src/modules/notifications/operator-digest.ts";
import { buildServer } from "../src/server.ts";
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
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";

/**
 * ULOVLIGT INDHOLD — OSO-1594. The Anmeld form's second route: a post, a
 * comment or a person's messages reported to Theta's staff with one of six
 * categories. The group's admins and moderators must not learn of it through
 * any route, count or notification; the operator hears of it in the next
 * morning mail, without the content; and a request with no category behaves
 * as it always did.
 */

const OPERATOR = "operator@theta.test";
const SECRET_BODY = "Hemmeligt opslag om kanelsnegle";

let app: FastifyInstance;
let outbox: MailOutbox;
let staff: SeededUser;
let siteModerator: SeededUser;
let groupAdmin: SeededUser;
let groupModerator: SeededUser;
let author: SeededUser;
let member: SeededUser;
let stranger: SeededUser;
let group: SeededGroup;
const cookies: Record<number, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };
const configured = process.env.THETA_FEEDBACK_NOTIFY_TO;

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  outbox = installMailOutbox();
  staff = await createUser({ name: "Staff Sigrid", admin: true });
  siteModerator = await createUser({ name: "Site Moderator" });
  await admin`UPDATE users SET moderator = true WHERE id = ${siteModerator.id}`;
  groupAdmin = await createUser({ name: "Gruppe Admin" });
  groupModerator = await createUser({ name: "Gruppe Moderator" });
  author = await createUser({ name: "Forfatter Finn" });
  member = await createUser({ name: "Medlem Mette" });
  stranger = await createUser({ name: "Fremmed Frede" });
  group = await createGroup({ privacyLevel: "private_group", slug: uniq("ulovligt") });
  await createMembership(groupAdmin.id, group.id, { role: "admin" });
  await createMembership(groupModerator.id, group.id, { role: "moderator" });
  await createMembership(author.id, group.id);
  await createMembership(member.id, group.id);
  for (const u of [staff, siteModerator, groupAdmin, groupModerator, author, member, stranger]) {
    cookies[u.id] = await signIn(u.id);
  }
});

beforeEach(async () => {
  process.env.THETA_FEEDBACK_NOTIFY_TO = OPERATOR;
  resetConfig();
  // The daily caps are real and this file is not a person.
  await admin`UPDATE content_reports SET created_at = now() - interval '2 days'`;
  await admin`UPDATE dm_reports SET created_at = now() - interval '2 days'`;
  await admin`UPDATE conversations SET created_at = now() - interval '2 days'`;
  // One database for every file, and every earlier test: a morning mail here is this test's reports only.
  await admin`UPDATE content_reports SET operator_alerted_at = now() WHERE operator_alerted_at IS NULL`;
  await admin`UPDATE dm_reports SET operator_alerted_at = now() WHERE operator_alerted_at IS NULL AND category IS NOT NULL`;
  await admin`UPDATE feedbacks SET operator_alerted_at = now() WHERE operator_alerted_at IS NULL`;
  await admin`UPDATE verification_requests SET operator_alerted_at = now() WHERE operator_alerted_at IS NULL`;
  outbox.clear();
});

afterAll(async () => {
  restoreMailOutbox();
  if (configured === undefined) delete process.env.THETA_FEEDBACK_NOTIFY_TO;
  else process.env.THETA_FEEDBACK_NOTIFY_TO = configured;
  resetConfig();
  await app.close();
  await closeFactories();
});

function req(method: "GET" | "POST" | "PATCH", url: string, who: SeededUser | null, body?: unknown) {
  return app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { ...CLIENT, ...(who ? { cookie: cookies[who.id]! } : {}), "idempotency-key": randomUUID() },
    ...(body === undefined ? {} : { payload: body as object }),
  });
}

const dataOf = (res: { body: string }) => JSON.parse(res.body).data;
const newPost = (body = SECRET_BODY) => createPost({ groupId: group.id, authorId: author.id, bodyRaw: body });
const reportIllegal = (who: SeededUser | null, postId: number, body: unknown = { category: "threats", text: "Han truer mig" }) =>
  req("POST", `/posts/${postId}/reports`, who, body);
const notificationsFor = async (...users: SeededUser[]) =>
  (
    await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM notifications WHERE user_id = ANY(${users.map((u) => u.id)})`
  )[0]!.n;

/** Everything a mail says, for "the content is not in it". */
const everyPart = (mail: { subject: string; text: string; html: string }) => [mail.subject, mail.text, mail.html];

/** Run the weekday morning mail and return what it sent (at most one mail). */
async function morningMail() {
  const before = outbox.ofKind("operator_digest").length;
  const run = await runOperatorDigestJob();
  const mails = outbox.ofKind("operator_digest").slice(before);
  expect(mails.length).toBe(run.sent ? 1 : 0);
  return { run, mail: mails[0] };
}

describe("a post or a comment reported as illegal", () => {
  it("is stored with its category, and the reporter gets a receipt and nothing else", async () => {
    const postId = await newPost();
    const res = await reportIllegal(member, postId, { category: "hate_speech", text: "  Groft  " });
    expect(res.statusCode).toBe(201);
    expect(Object.keys(dataOf(res)).sort()).toEqual(["createdAt", "id", "status"]);
    expect(dataOf(res).status).toBe("pending");

    const rows = await admin<Record<string, unknown>[]>`
      SELECT post_id, root_post_id, kind, group_id, group_name, event_id, reported_by_id, reported_user_id,
             category, body, status
        FROM content_reports WHERE post_id = ${postId}`;
    expect(rows).toEqual([
      {
        post_id: String(postId),
        root_post_id: String(postId),
        kind: "post",
        group_id: String(group.id),
        group_name: group.name,
        event_id: null,
        reported_by_id: String(member.id),
        reported_user_id: String(author.id),
        category: "hate_speech",
        body: "Groft",
        status: "pending",
      },
    ]);
  });

  it("tells the staff what kind was reported, never the content or a name", async () => {
    await admin`DELETE FROM notifications WHERE notification_type = 1044`;
    expect((await reportIllegal(member, await newPost())).statusCode).toBe(201);
    for (const who of [staff, siteModerator]) {
      const rows = await admin<{ data: unknown; actor_id: unknown; post_id: unknown; group_id: unknown }[]>`
        SELECT data, actor_id, post_id, group_id FROM notifications WHERE user_id = ${who.id} AND notification_type = 1044`;
      expect([...rows]).toEqual([{ data: { subject: "post" }, actor_id: null, post_id: null, group_id: null }]);
    }
  });

  it("never reaches the group's admins or moderators: no flag, no queue row, no count, no notification, no mail", async () => {
    const postId = await newPost();
    const before = await notificationsFor(groupAdmin, groupModerator, author);
    expect((await reportIllegal(member, postId)).statusCode).toBe(201);

    const flags = await admin`SELECT 1 FROM moderation_flags WHERE post_id = ${postId}`;
    expect(flags).toHaveLength(0);
    for (const who of [groupAdmin, groupModerator]) {
      const queue = await req("GET", `/groups/${group.id}/flags?status=all`, who);
      expect(queue.statusCode).toBe(200);
      expect(dataOf(queue).filter((f: { content: unknown }) => JSON.stringify(f.content).includes(String(postId)))).toEqual([]);
      expect(dataOf(await req("GET", `/groups/${group.id}`, who)).pendingCounts.flags).toBe(0);
      // The staff routes are not theirs either.
      expect((await req("GET", "/admin/content-reports", who)).statusCode).toBe(403);
      expect(outbox.to(who.email)).toEqual([]);
    }
    expect(await notificationsFor(groupAdmin, groupModerator, author)).toBe(before);
    // The post still says it may be reported to the group: the two are separate.
    expect(dataOf(await req("GET", `/posts/${postId}`, member)).can.flag).toBe(true);
  });

  it("is invisible to a group admin and a moderator under RLS, and readable by its reporter", async () => {
    const postId = await newPost();
    expect((await reportIllegal(member, postId)).statusCode).toBe(201);
    const seenBy = async (who: SeededUser) =>
      [
        ...((await withViewer(who.id, (tx) =>
          tx.execute(sql`SELECT id FROM content_reports WHERE post_id = ${postId}`),
        )) as unknown as unknown[]),
      ].length;
    expect(await seenBy(groupAdmin)).toBe(0);
    expect(await seenBy(groupModerator)).toBe(0);
    expect(await seenBy(author)).toBe(0);
    expect(await seenBy(member)).toBe(1);
    // And the reporter cannot close or remove their own.
    const changed = await withViewer(member.id, (tx) =>
      tx.execute(sql`UPDATE content_reports SET status = 'dismissed' WHERE post_id = ${postId} RETURNING id`),
    );
    expect([...(changed as unknown as unknown[])]).toHaveLength(0);
  });

  it("is listed to staff only, with who, what kind, their words and where", async () => {
    const postId = await newPost();
    const commentId = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "Hemmelig kommentar", parentId: postId });
    expect((await reportIllegal(member, postId, { category: "fraud" })).statusCode).toBe(201);
    expect((await reportIllegal(member, commentId, { category: "other", text: "Ulovligt salg" })).statusCode).toBe(201);

    for (const who of [groupAdmin, groupModerator, member, stranger]) {
      expect((await req("GET", "/admin/content-reports", who)).statusCode).toBe(403);
    }
    // A site moderator is staff here (drizzle/0218).
    expect((await req("GET", "/admin/content-reports", siteModerator)).statusCode).toBe(200);
    expect((await req("GET", "/admin/content-reports", null)).statusCode).toBe(401);

    const list = await req("GET", "/admin/content-reports", staff);
    expect(list.statusCode).toBe(200);
    const mine = dataOf(list).filter((r: { postId: number }) => [postId, commentId].includes(r.postId));
    expect(mine).toHaveLength(2);
    const byPost = Object.fromEntries(mine.map((r: { postId: number }) => [r.postId, r]));
    expect(byPost[postId]).toMatchObject({
      kind: "post",
      permalink: `/grupper/${group.id}/opslag/${postId}`,
      group: { id: group.id, name: group.name },
      reports: [{ category: "fraud", text: null, reportedBy: { id: member.id } }],
    });
    // Exactly these: one item per post or comment, its reports inside. OSO-1595
    // added the author, the copy, the content's state and the verdict.
    expect(Object.keys(byPost[postId]).sort()).toEqual(
      [
        "attachments", "author", "contentState", "group", "kind", "lastReportedAt", "permalink", "postId",
        "reports", "snapshot", "state",
      ].sort(),
    );
    expect(Object.keys(byPost[postId].reports[0]).sort()).toEqual(
      ["category", "createdAt", "handledAt", "id", "note", "outcome", "reply", "reportedBy", "status", "text"].sort(),
    );
    expect(byPost[postId]).toMatchObject({ author: { id: author.id }, state: "open", contentState: "visible" });
    expect(byPost[commentId]).toMatchObject({
      kind: "comment",
      permalink: `/grupper/${group.id}/opslag/${postId}#kommentar-${commentId}`,
      reports: [{ category: "other", text: "Ulovligt salg" }],
    });
    // The copy of the content, taken when it was reported (OSO-1595).
    expect(byPost[postId].snapshot).toEqual({ title: null, bodyHtml: `<p>${SECRET_BODY}</p>` });
  });

  it("stays readable to staff when the post, its group or the reporter's account is deleted", async () => {
    const doomed = await createGroup({ privacyLevel: "private_group", name: uniq("Nedlagt gruppe") });
    const reporter = await createUser({ name: uniq("Slettet anmelder") });
    for (const u of [author, reporter]) await createMembership(u.id, doomed.id);
    cookies[reporter.id] = await signIn(reporter.id);
    const inDoomed = await createPost({ groupId: doomed.id, authorId: author.id, bodyRaw: "Skal væk" });
    const hardDeleted = await newPost("Slettes helt");
    expect((await reportIllegal(reporter, inDoomed, { category: "threats", text: "Gem dette" })).statusCode).toBe(201);
    expect((await reportIllegal(member, hardDeleted, { category: "fraud" })).statusCode).toBe(201);

    // The group is deleted the way the app deletes one: a hard delete that takes its posts.
    await admin`DELETE FROM groups WHERE id = ${doomed.id}`;
    expect(await admin`SELECT 1 FROM posts WHERE id = ${inDoomed}`).toHaveLength(0);
    await admin`DELETE FROM posts WHERE id = ${hardDeleted}`;
    await admin`DELETE FROM users WHERE id = ${reporter.id}`;

    const list = dataOf(await req("GET", "/admin/content-reports", staff)) as Record<string, unknown>[];
    expect(list.find((r) => r.postId === inDoomed)).toMatchObject({
      kind: "post",
      group: { id: doomed.id, name: doomed.name },
      reports: [{ category: "threats", text: "Gem dette", reportedBy: null }],
    });
    expect(list.find((r) => r.postId === hardDeleted)).toMatchObject({
      group: { id: group.id, name: group.name },
      reports: [{ category: "fraud", reportedBy: { id: member.id } }],
    });
  });

  it("never lists a report about a site admin's own content to that admin", async () => {
    const otherStaff = await createUser({ name: uniq("Staff Anden"), admin: true });
    cookies[otherStaff.id] = await signIn(otherStaff.id);
    await createMembership(staff.id, group.id);
    const staffsOwn = await createPost({ groupId: group.id, authorId: staff.id, bodyRaw: "Skrevet af en site admin" });
    expect((await reportIllegal(member, staffsOwn)).statusCode).toBe(201);
    const idsFor = async (who: SeededUser) =>
      (dataOf(await req("GET", "/admin/content-reports?limit=100", who)) as { postId: number }[]).map((r) => r.postId);
    expect(await idsFor(staff)).not.toContain(staffsOwn);
    expect(await idsFor(otherStaff)).toContain(staffsOwn);
    await admin`DELETE FROM memberships WHERE group_id = ${group.id} AND user_id = ${staff.id}`;
  });

  it("stores an anonymous post's author for that rule, and never serves it", async () => {
    const postId = await newPost("Anonymt opslag");
    await admin`UPDATE posts SET is_anonymous = true WHERE id = ${postId}`;
    expect((await reportIllegal(member, postId)).statusCode).toBe(201);
    const [row] = await admin<{ reported_user_id: string }[]>`
      SELECT reported_user_id FROM content_reports WHERE post_id = ${postId}`;
    expect(row!.reported_user_id).toBe(String(author.id));
    const list = await req("GET", "/admin/content-reports?limit=100", staff);
    const mine = dataOf(list).find((r: { postId: number }) => r.postId === postId);
    expect(JSON.stringify(mine)).not.toContain(String(author.id));
  });

  it("answers a retried request with the stored receipt, and is in the morning mail once", async () => {
    const postId = await newPost();
    const key = randomUUID();
    const send = () =>
      app.inject({
        method: "POST",
        url: `/api/v1/posts/${postId}/reports`,
        headers: { ...CLIENT, cookie: cookies[member.id]!, "idempotency-key": key },
        payload: { category: "threats" },
      });
    const first = await send();
    const again = await send();
    expect(first.statusCode).toBe(201);
    expect(again.statusCode).toBe(201);
    expect(dataOf(again).id).toBe(dataOf(first).id);
    expect((await morningMail()).run.illegalReports).toBe(1);
    // Without a key it is refused, as a rule report is.
    const bare = await app.inject({
      method: "POST",
      url: `/api/v1/posts/${postId}/reports`,
      headers: { ...CLIENT, cookie: cookies[groupModerator.id]! },
      payload: { category: "threats" },
    });
    expect(bare.statusCode).toBeGreaterThanOrEqual(400);
    expect(await admin`SELECT 1 FROM content_reports WHERE post_id = ${postId}`).toHaveLength(1);
  });

  it("mails nothing at once, and the morning mail has the category and the queue's address and none of the content", async () => {
    const postId = await newPost();
    expect((await reportIllegal(member, postId, { category: "child_sexual_material", text: "Billedet i opslaget" })).statusCode).toBe(201);
    // A second try is refused and announces nothing.
    expect((await reportIllegal(member, postId)).statusCode).toBe(409);
    expect(outbox.all).toEqual([]);

    const { run, mail } = await morningMail();
    expect(run).toEqual({ feedback: 0, verificationRequests: 0, illegalReports: 1, sent: true });
    expect(mail!.to).toBe(OPERATOR);
    expect(mail!.subject).toBe("Theta: 1 anmeldelse af ulovligt indhold");
    expect(mail!.text).toContain("Et opslag, anmeldt som: Seksuelt materiale med børn");
    expect(mail!.text).toContain("/admin/reports");
    for (const part of everyPart(mail!)) {
      expect(part).not.toContain("kanelsnegle");
      expect(part).not.toContain("Billedet i opslaget");
      expect(part).not.toContain("Mette");
      expect(part).not.toContain("Finn");
      expect(part).not.toContain("—");
    }
    expect(outbox.all).toHaveLength(1);
    // The next morning has nothing new.
    expect((await morningMail()).run).toMatchObject({ illegalReports: 0, sent: false });
  });

  it("leaves out of the morning mail a report the staff already closed", async () => {
    const postId = await newPost();
    expect((await reportIllegal(member, postId)).statusCode).toBe(201);
    await admin`UPDATE content_reports SET status = 'dismissed', handled_at = now() WHERE post_id = ${postId}`;
    expect((await morningMail()).run).toMatchObject({ illegalReports: 0, sent: false });
    expect(await admin`SELECT 1 FROM content_reports WHERE post_id = ${postId} AND operator_alerted_at IS NULL`).toHaveLength(0);
  });

  it("says a comment is a comment in the morning mail", async () => {
    const postId = await newPost();
    const commentId = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "Grim kommentar", parentId: postId });
    expect((await reportIllegal(member, commentId)).statusCode).toBe(201);
    const { mail } = await morningMail();
    expect(mail!.text).toContain("En kommentar, anmeldt som: Trusler eller vold");
    expect(mail!.text).not.toContain("Grim kommentar");
  });

  it("mails nobody when no operator address is set, and does not save it up", async () => {
    process.env.THETA_FEEDBACK_NOTIFY_TO = "";
    resetConfig();
    const postId = await newPost();
    expect((await reportIllegal(member, postId)).statusCode).toBe(201);
    expect((await morningMail()).run).toEqual({ feedback: 0, verificationRequests: 0, illegalReports: 1, sent: false });
    expect(outbox.all).toEqual([]);
    process.env.THETA_FEEDBACK_NOTIFY_TO = OPERATOR;
    resetConfig();
    expect((await morningMail()).run).toMatchObject({ illegalReports: 0, sent: false });
  });

  it("takes a report only of what the reporter can read", async () => {
    const postId = await newPost();
    // Not a member of the private group: the 404 of a post that is not there.
    expect((await reportIllegal(stranger, postId)).statusCode).toBe(404);
    expect((await reportIllegal(stranger, 999_999_999_999)).statusCode).toBe(404);
    expect((await reportIllegal(null, postId)).statusCode).toBe(401);
    // Hidden by a moderator: unreadable to a member, and so unreportable.
    const hidden = await newPost("Skjult opslag");
    await admin`UPDATE posts SET hidden_at = now() WHERE id = ${hidden}`;
    expect((await reportIllegal(member, hidden)).statusCode).toBe(404);
    // Deleted.
    const deleted = await newPost("Slettet opslag");
    await admin`UPDATE posts SET deleted_at = now() WHERE id = ${deleted}`;
    expect((await reportIllegal(member, deleted)).statusCode).toBe(404);
    // A comment under a hidden root is no more readable than the root.
    const underHidden = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "Under et skjult opslag", parentId: hidden });
    expect((await reportIllegal(member, underHidden)).statusCode).toBe(404);
    // Your own.
    expect((await reportIllegal(author, postId)).statusCode).toBe(403);

    const rows = await admin`SELECT 1 FROM content_reports WHERE post_id IN ${admin([postId, hidden, deleted, underHidden])}`;
    expect(rows).toHaveLength(0);
    expect(outbox.all).toEqual([]);
  });

  it("lets a non-member report a post in a public group, and a moderator report to Theta", async () => {
    const open = await createGroup({ privacyLevel: "public_group", slug: uniq("aaben") });
    await createMembership(author.id, open.id);
    const postId = await createPost({ groupId: open.id, authorId: author.id, bodyRaw: "Åbent opslag" });
    expect((await reportIllegal(stranger, postId)).statusCode).toBe(201);
    // A moderator cannot file a rule report (they act directly); Theta's route is open to them.
    const inGroup = await newPost();
    expect((await reportIllegal(groupModerator, inGroup)).statusCode).toBe(201);
    expect((await reportIllegal(groupAdmin, inGroup)).statusCode).toBe(201);
  });

  it("says so on the post and the comment: `can.reportIllegal` for every reader but the author", async () => {
    const open = await createGroup({ privacyLevel: "public_group", slug: uniq("aaben2") });
    await createMembership(author.id, open.id);
    await createMembership(member.id, open.id);
    const postId = await createPost({ groupId: open.id, authorId: author.id, bodyRaw: "Åbent opslag" });
    const commentId = await createPost({ groupId: open.id, authorId: author.id, bodyRaw: "Kommentar", parentId: postId });
    const canOn = async (who: SeededUser) => dataOf(await req("GET", `/posts/${postId}`, who)).can;
    // A member: both routes. A non-member: Theta's only. The author: neither.
    expect(await canOn(member)).toMatchObject({ flag: true, reportIllegal: true });
    expect(await canOn(stranger)).toMatchObject({ flag: false, reportIllegal: true });
    expect(await canOn(author)).toMatchObject({ flag: false, reportIllegal: false });
    // A moderator of the group: no rule report, Theta's route open.
    const inGroup = await newPost();
    expect(dataOf(await req("GET", `/posts/${inGroup}`, groupModerator)).can).toMatchObject({ flag: false, reportIllegal: true });

    const comments = dataOf(await req("GET", `/posts/${postId}/comments`, member)) as { id: number; can: Record<string, boolean> }[];
    expect(comments.find((c) => c.id === commentId)!.can).toMatchObject({ flag: true, reportIllegal: true });
    const own = dataOf(await req("GET", `/posts/${postId}/comments`, author)) as { id: number; can: Record<string, boolean> }[];
    expect(own.find((c) => c.id === commentId)!.can.reportIllegal).toBe(false);

    // It stays true after use (the route's 409 says the rest), and `flag` is untouched by it.
    expect((await reportIllegal(member, postId)).statusCode).toBe(201);
    expect(await canOn(member)).toMatchObject({ flag: true, reportIllegal: true });
    expect((await reportIllegal(author, postId)).statusCode).toBe(403);
    expect((await reportIllegal(author, commentId)).statusCode).toBe(403);
  });

  it("takes a post in an event's discussion, and addresses it at the event", async () => {
    const [evt] = await admin<{ id: number }[]>`
      INSERT INTO events (author_id, title, starts_at, is_private)
      VALUES (${author.id}, 'Generalforsamling', now() + interval '9 days', false) RETURNING id`;
    const eventId = Number(evt!.id);
    await admin`INSERT INTO event_groups (event_id, group_id) VALUES (${eventId}, ${group.id})`;
    const [row] = await admin<{ id: number }[]>`
      INSERT INTO posts (container_type, container_id, group_id, author_id, body_raw, body_html, published_at)
      VALUES ('event', ${eventId}, ${group.id}, ${author.id}, 'I begivenheden', '<p>I begivenheden</p>', now())
      RETURNING id`;
    const postId = Number(row!.id);
    expect((await reportIllegal(stranger, postId)).statusCode).toBe(404);
    expect((await reportIllegal(member, postId, { category: "hate_speech" })).statusCode).toBe(201);
    const listed = (dataOf(await req("GET", "/admin/content-reports?limit=100", staff)) as { postId: number }[]).find(
      (r) => r.postId === postId,
    );
    expect(listed).toMatchObject({ kind: "post", permalink: `/begivenheder/${eventId}/opslag/${postId}` });
  });

  it("refuses an unknown or missing category, and Andet ulovligt without words", async () => {
    const postId = await newPost();
    expect((await reportIllegal(member, postId, { category: "boring" })).statusCode).toBe(422);
    expect((await reportIllegal(member, postId, { text: "Ingen kategori" })).statusCode).toBe(422);
    expect((await reportIllegal(member, postId, { category: "other" })).statusCode).toBe(422);
    const blank = await reportIllegal(member, postId, { category: "other", text: "   " });
    expect(blank.statusCode).toBe(422);
    expect(JSON.parse(blank.body).error.message).toBe("Skriv kort, hvad der er ulovligt, når du vælger Andet ulovligt.");
    expect(await admin`SELECT 1 FROM content_reports WHERE post_id = ${postId}`).toHaveLength(0);
    expect(outbox.all).toEqual([]);
    expect((await reportIllegal(member, postId, { category: "other", text: "Salg af våben" })).statusCode).toBe(201);
  });

  it("refuses a second illegal report, and keeps the rule report separate in both orders", async () => {
    const first = await newPost();
    expect((await reportIllegal(member, first)).statusCode).toBe(201);
    expect((await reportIllegal(member, first, { category: "fraud" })).statusCode).toBe(409);
    // The rule report is still theirs to file, once.
    expect((await req("POST", `/posts/${first}/flags`, member, { reason: "Bryder regel 2" })).statusCode).toBe(201);
    expect((await req("POST", `/posts/${first}/flags`, member, {})).statusCode).toBe(409);

    const second = await newPost();
    expect((await req("POST", `/posts/${second}/flags`, member, {})).statusCode).toBe(201);
    expect((await reportIllegal(member, second)).statusCode).toBe(201);
    // Somebody else's report of the same post is their own.
    await createMembership(stranger.id, group.id);
    expect((await reportIllegal(stranger, second)).statusCode).toBe(201);
    await admin`DELETE FROM memberships WHERE group_id = ${group.id} AND user_id = ${stranger.id}`;
  });

  it("leaves a rule report exactly as it was: the group's queue, its count, and no mail to the operator", async () => {
    const postId = await newPost();
    const res = await req("POST", `/posts/${postId}/flags`, member, { reason: "Off topic" });
    expect(res.statusCode).toBe(201);
    expect(dataOf(res)).toMatchObject({ status: "pending", reason: "Off topic" });
    expect(await admin`SELECT 1 FROM content_reports WHERE post_id = ${postId}`).toHaveLength(0);
    expect((await morningMail()).run.illegalReports).toBe(0);
    const queue = dataOf(await req("GET", `/groups/${group.id}/flags`, groupAdmin));
    expect(queue.some((f: { id: number }) => f.id === dataOf(res).id)).toBe(true);
    // A category is not something the rule report's body knows.
    expect((await req("POST", `/posts/${postId}/flags`, stranger, { category: "threats" })).statusCode).toBe(422);
  });

  it("caps a person at twenty a day", async () => {
    const reporter = await createUser({ name: uniq("Ivrig") });
    await createMembership(reporter.id, group.id);
    cookies[reporter.id] = await signIn(reporter.id);
    const posts = await Promise.all(Array.from({ length: 21 }, (_, i) => newPost(`Opslag ${i}`)));
    for (const postId of posts.slice(0, 20)) expect((await reportIllegal(reporter, postId)).statusCode).toBe(201);
    expect((await reportIllegal(reporter, posts[20]!)).statusCode).toBe(429);
    const { run, mail } = await morningMail();
    expect(run.illegalReports).toBe(20);
    // Ten are listed; the rest are counted.
    expect(mail!.text).toContain("10 mere, som ikke er vist her.");
  });

  it("holds the cap against reports sent at the same time (OSO-2216)", async () => {
    const reporter = await createUser({ name: uniq("Samtidig") });
    await createMembership(reporter.id, group.id);
    cookies[reporter.id] = await signIn(reporter.id);
    const posts = await Promise.all(Array.from({ length: 29 }, (_, i) => newPost(`Samtidig ${i}`)));
    // Nineteen already filed, and already in a morning mail.
    for (const postId of posts.slice(0, 19)) {
      await admin`
        INSERT INTO content_reports (post_id, root_post_id, kind, group_id, group_name, reported_by_id,
                                     reported_user_id, category, operator_alerted_at)
        VALUES (${postId}, ${postId}, 'post', ${group.id}, 'Gruppen', ${reporter.id}, ${author.id}, 'fraud', now())`;
    }
    const results = await Promise.all(posts.slice(19).map((postId) => reportIllegal(reporter, postId)));
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, ...Array(9).fill(429)]);
    // The one taken is this test's: the next morning mail a later test reads starts after it.
    expect((await morningMail()).run.illegalReports).toBe(1);
  });
});

interface Thread {
  conversationId: number;
  sender: SeededUser;
  victim: SeededUser;
  shared: SeededGroup;
  sharedAdmin: SeededUser;
  names: string[];
}

/** A conversation between two people who share a group, each having written. */
async function sharedThread(): Promise<Thread> {
  const shared = await createGroup({ privacyLevel: "public_group", slug: uniq("faelles") });
  const names = [uniq("Afsender"), uniq("Offer")];
  const sender = await createUser({ name: names[0]! });
  const victim = await createUser({ name: names[1]! });
  const sharedAdmin = await createUser({ name: uniq("FaellesAdmin") });
  await createMembership(sharedAdmin.id, shared.id, { role: "admin" });
  for (const u of [sender, victim, sharedAdmin]) {
    if (u !== sharedAdmin) await createMembership(u.id, shared.id);
    cookies[u.id] = await signIn(u.id);
  }
  const res = await req("POST", "/conversations", sender, {
    recipientUserIds: [victim.id],
    bodyMarkdown: "Jeg ved hvor du bor",
  });
  expect(res.statusCode).toBe(201);
  const conversationId = dataOf(res).id as number;
  const reply = await req("POST", `/conversations/${conversationId}/messages`, victim, { bodyMarkdown: "Lad mig være i fred" });
  expect(reply.statusCode).toBe(201);
  return { conversationId, sender, victim, shared, sharedAdmin, names };
}

const reportPerson = (f: Thread, body: Record<string, unknown>) =>
  req("POST", `/conversations/${f.conversationId}/reports`, f.victim, { userId: f.sender.id, ...body });

describe("a person's messages reported as illegal", () => {
  it("goes to Theta's staff with its category, even where the two share a group", async () => {
    const f = await sharedThread();
    const before = await notificationsFor(f.sharedAdmin);
    const res = await reportPerson(f, { category: "threats", reason: "Han truer" });
    expect(res.statusCode).toBe(201);
    expect(dataOf(res)).toEqual({ blocked: false, declined: false });

    const [row] = await admin<{ group_id: string | null; category: string; reason: string }[]>`
      SELECT group_id, category, reason FROM dm_reports WHERE conversation_id = ${f.conversationId}`;
    expect(row).toMatchObject({ group_id: null, category: "threats", reason: "Han truer" });

    // The shared group's admins: no row in their queue under any tab, no count, no bell, no mail.
    const queue = await req("GET", `/groups/${f.shared.id}/dm-reports?status=all`, f.sharedAdmin);
    expect(queue.statusCode).toBe(200);
    expect(dataOf(queue)).toEqual([]);
    expect(dataOf(await req("GET", `/groups/${f.shared.id}`, f.sharedAdmin)).pendingCounts.spamReports).toBe(0);
    expect(await notificationsFor(f.sharedAdmin)).toBe(before);
    expect(outbox.to(f.sharedAdmin.email)).toEqual([]);
    expect((await req("GET", "/admin/dm-reports", f.sharedAdmin)).statusCode).toBe(403);
  });

  it("shows staff the category and the reported person's messages only, never the reporter's", async () => {
    const f = await sharedThread();
    expect((await reportPerson(f, { category: "intimate_images" })).statusCode).toBe(201);
    const list = await req("GET", "/admin/dm-reports", staff);
    expect(list.statusCode).toBe(200);
    const mine = dataOf(list).find((r: { reportedUser: { id: number } | null }) => r.reportedUser?.id === f.sender.id);
    expect(mine).toMatchObject({ category: "intimate_images", reportedBy: { id: f.victim.id }, can: { resolve: true } });
    expect(mine.messages.map((m: { text: string }) => m.text)).toEqual(["Jeg ved hvor du bor"]);
    expect(list.body).not.toContain("Lad mig være i fred");
    // A site moderator is staff here too; a group's moderator is not (drizzle/0218).
    expect((await req("GET", "/admin/dm-reports", siteModerator)).statusCode).toBe(200);
    expect((await req("GET", "/admin/dm-reports", groupModerator)).statusCode).toBe(403);
  });

  it("is in the operator's morning mail once, without names or message text, and nothing is mailed at once", async () => {
    const f = await sharedThread();
    expect((await reportPerson(f, { category: "fraud", reason: "Vil have mit kortnummer" })).statusCode).toBe(201);
    expect((await reportPerson(f, { category: "fraud" })).statusCode).toBe(409);
    expect(outbox.all).toEqual([]);

    const { run, mail } = await morningMail();
    expect(run).toEqual({ feedback: 0, verificationRequests: 0, illegalReports: 1, sent: true });
    expect(mail!.to).toBe(OPERATOR);
    expect(mail!.text).toContain("Beskeder i en samtale, anmeldt som: Svindel");
    expect(mail!.text).toContain("/admin/reports");
    for (const part of everyPart(mail!)) {
      expect(part).not.toContain("Jeg ved hvor du bor");
      expect(part).not.toContain("kortnummer");
      for (const name of f.names) expect(part).not.toContain(name);
    }
  });

  it("refuses a group with a category, an unknown category, and Andet ulovligt without words", async () => {
    const f = await sharedThread();
    const withGroup = await reportPerson(f, { category: "threats", groupId: f.shared.id });
    expect(withGroup.statusCode).toBe(422);
    expect(JSON.parse(withGroup.body).error.message).toBe("En anmeldelse af ulovligt indhold går til Theta, ikke til en gruppe");
    expect((await reportPerson(f, { category: "boring" })).statusCode).toBe(422);
    expect((await reportPerson(f, { category: "other" })).statusCode).toBe(422);
    expect((await reportPerson(f, { category: "other", reason: "  " })).statusCode).toBe(422);
    expect(await admin`SELECT 1 FROM dm_reports WHERE conversation_id = ${f.conversationId}`).toHaveLength(0);
    expect(outbox.all).toEqual([]);
    expect((await reportPerson(f, { category: "other", reason: "Afpresning" })).statusCode).toBe(201);
  });

  it("keeps the block tick on Theta's route", async () => {
    const f = await sharedThread();
    const res = await reportPerson(f, { category: "threats", block: true });
    expect(res.statusCode).toBe(201);
    expect(dataOf(res)).toMatchObject({ blocked: true });
    expect(
      await admin`SELECT 1 FROM dm_blocks WHERE user_id = ${f.victim.id} AND blocked_user_id = ${f.sender.id}`,
    ).toHaveLength(1);
  });

  it("with no category behaves as before: a shared group's admins, no category, no operator mail", async () => {
    const f = await sharedThread();
    // No group named where one is shared is still refused.
    expect((await reportPerson(f, { reason: "Spam" })).statusCode).toBe(422);
    expect((await reportPerson(f, { reason: "Spam", groupId: f.shared.id })).statusCode).toBe(201);
    const [row] = await admin<{ group_id: string | null; category: string | null }[]>`
      SELECT group_id, category FROM dm_reports WHERE conversation_id = ${f.conversationId}`;
    expect(row).toMatchObject({ group_id: String(f.shared.id), category: null });
    expect(dataOf(await req("GET", `/groups/${f.shared.id}/dm-reports`, f.sharedAdmin))).toHaveLength(1);
    expect((await morningMail()).run.illegalReports).toBe(0);
    // Not the morning mail's, so never stamped.
    expect(
      await admin`SELECT 1 FROM dm_reports WHERE conversation_id = ${f.conversationId} AND operator_alerted_at IS NOT NULL`,
    ).toHaveLength(0);
    // What a shipped app reads is as it was: the report is filed, and a second is refused.
    const targets = dataOf(await req("GET", `/conversations/${f.conversationId}/report-targets?userId=${f.sender.id}`, f.victim));
    expect(targets).toMatchObject({ toStaff: false, alreadyReported: true, can: { report: false } });
    expect((await reportPerson(f, { reason: "Spam igen", groupId: f.shared.id })).statusCode).toBe(409);
  });

  it("is a report of its own: after a report to the group's admins, Theta's route is still open, once", async () => {
    const f = await sharedThread();
    const targetsOf = async () =>
      dataOf(await req("GET", `/conversations/${f.conversationId}/report-targets?userId=${f.sender.id}`, f.victim));
    expect(await targetsOf()).toMatchObject({
      alreadyReported: false,
      alreadyReportedIllegal: false,
      can: { report: true, reportIllegal: true },
    });
    expect((await reportPerson(f, { reason: "Spam", groupId: f.shared.id })).statusCode).toBe(201);
    expect(await targetsOf()).toMatchObject({
      alreadyReported: true,
      alreadyReportedIllegal: false,
      can: { report: false, reportIllegal: true },
    });

    // A later message is in the illegal report's snapshot: it is taken when that report is filed.
    expect((await req("POST", `/conversations/${f.conversationId}/messages`, f.sender, { bodyMarkdown: "Nu ved jeg det" })).statusCode).toBe(201);
    expect((await reportPerson(f, { category: "threats" })).statusCode).toBe(201);
    expect((await reportPerson(f, { category: "fraud" })).statusCode).toBe(409);
    expect(await targetsOf()).toMatchObject({
      alreadyReported: true,
      alreadyReportedIllegal: true,
      can: { report: false, reportIllegal: false },
    });

    const rows = await admin<{ group_id: string | null; category: string | null }[]>`
      SELECT group_id, category FROM dm_reports WHERE conversation_id = ${f.conversationId} ORDER BY created_at`;
    expect(rows).toEqual([
      { group_id: String(f.shared.id), category: null },
      { group_id: null, category: "threats" },
    ]);
    const forStaff = dataOf(await req("GET", "/admin/dm-reports", staff)).find(
      (r: { reportedUser: { id: number } | null }) => r.reportedUser?.id === f.sender.id,
    );
    expect(forStaff.messages.map((m: { text: string }) => m.text)).toEqual(["Jeg ved hvor du bor", "Nu ved jeg det"]);
    // The group's admins still have their one report, and only that.
    const forGroup = dataOf(await req("GET", `/groups/${f.shared.id}/dm-reports?status=all`, f.sharedAdmin));
    expect(forGroup).toHaveLength(1);
    expect(forGroup[0].messages.map((m: { text: string }) => m.text)).toEqual(["Jeg ved hvor du bor"]);
  });

  it("and the other way round: after Theta's route, the group's admins can still be told, once", async () => {
    const f = await sharedThread();
    expect((await reportPerson(f, { category: "hate_speech" })).statusCode).toBe(201);
    const targets = dataOf(await req("GET", `/conversations/${f.conversationId}/report-targets?userId=${f.sender.id}`, f.victim));
    expect(targets).toMatchObject({
      alreadyReported: false,
      alreadyReportedIllegal: true,
      can: { report: true, reportIllegal: false },
    });
    expect((await reportPerson(f, { reason: "Også til gruppen", groupId: f.shared.id })).statusCode).toBe(201);
    expect((await reportPerson(f, { groupId: f.shared.id })).statusCode).toBe(409);
    expect((await reportPerson(f, { category: "hate_speech" })).statusCode).toBe(409);
  });

  it("cannot be stored in a group's queue: the table refuses a category with a group", async () => {
    const f = await sharedThread();
    await expect(
      admin`INSERT INTO dm_reports (conversation_id, reported_user_id, reported_by_id, group_id, category)
            VALUES (${f.conversationId}, ${f.sender.id}, ${f.victim.id}, ${f.shared.id}, 'threats')`,
    ).rejects.toThrow(/dm_reports_category_check/);
    await expect(
      admin`INSERT INTO dm_reports (conversation_id, reported_user_id, reported_by_id, category)
            VALUES (${f.conversationId}, ${f.sender.id}, ${f.victim.id}, 'boring')`,
    ).rejects.toThrow(/dm_reports_category_check/);
  });

  it("holds one report per route in the table itself", async () => {
    const f = await sharedThread();
    const insert = (category: string | null, groupId: number | null) =>
      admin`INSERT INTO dm_reports (conversation_id, reported_user_id, reported_by_id, group_id, category)
            VALUES (${f.conversationId}, ${f.sender.id}, ${f.victim.id}, ${groupId}, ${category})`;
    await insert(null, f.shared.id);
    await insert("threats", null);
    await expect(insert(null, null)).rejects.toThrow(/dm_reports_unique/);
    await expect(insert("fraud", null)).rejects.toThrow(/dm_reports_illegal_unique/);
  });
});
