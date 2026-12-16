import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetConfig } from "../src/config.ts";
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
 * THETA'S STAFF DECIDE A REPORT OF ILLEGAL CONTENT (OSO-1595).
 *
 * Hide, delete or dismiss from `/admin/reports`. The removal is Theta's: the
 * author still reads a hidden post, the group's moderators neither read nor
 * restore it. Every pending report it covers closes; the author (bell and
 * email), the group's admins and moderators and every reporter are told, and
 * nobody is told who reported. What was reported is kept on the report.
 */

const BODY = "Hvad er forskellen på to ting? En grim vits";

let app: FastifyInstance;
let outbox: MailOutbox;
let staff: SeededUser;
let groupAdmin: SeededUser;
let groupModerator: SeededUser;
let author: SeededUser;
let reporterA: SeededUser;
let reporterB: SeededUser;
let group: SeededGroup;
const cookies: Record<number, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };
const configured = process.env.THETA_FEEDBACK_NOTIFY_TO;

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  outbox = installMailOutbox();
  // Staff hold no seat in the group: the verdicts must not need one.
  staff = await createUser({ name: "Staff Sigrid", admin: true });
  groupAdmin = await createUser({ name: "Gruppe Admin" });
  groupModerator = await createUser({ name: "Gruppe Moderator" });
  author = await createUser({ name: "Forfatter Finn" });
  reporterA = await createUser({ name: "Anmelder Anna" });
  reporterB = await createUser({ name: "Anmelder Bo" });
  group = await createGroup({ privacyLevel: "private_group", slug: uniq("vitser"), name: "Vitser" });
  await createMembership(groupAdmin.id, group.id, { role: "admin" });
  await createMembership(groupModerator.id, group.id, { role: "moderator" });
  for (const u of [author, reporterA, reporterB]) await createMembership(u.id, group.id);
  for (const u of [staff, groupAdmin, groupModerator, author, reporterA, reporterB]) {
    cookies[u.id] = await signIn(u.id);
  }
});

beforeEach(async () => {
  process.env.THETA_FEEDBACK_NOTIFY_TO = "operator@theta.test";
  resetConfig();
  await admin`UPDATE content_reports SET created_at = now() - interval '2 days'`;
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

function req(method: "GET" | "POST", url: string, who: SeededUser, body?: unknown) {
  return app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { ...CLIENT, cookie: cookies[who.id]!, "idempotency-key": randomUUID() },
    ...(body === undefined ? {} : { payload: body as object }),
  });
}

const dataOf = (res: { body: string }) => JSON.parse(res.body).data;

async function reported(opts: { parentId?: number } = {}): Promise<{ postId: number; reportId: number }> {
  const postId = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: BODY, parentId: opts.parentId ?? null });
  const res = await req("POST", `/posts/${postId}/reports`, reporterA, { category: "hate_speech", text: "Racisme" });
  expect(res.statusCode).toBe(201);
  return { postId, reportId: Number(dataOf(res).id) };
}

const notificationsOf = (user: SeededUser, type: string) =>
  admin<{ data: Record<string, unknown> }[]>`
    SELECT n.data FROM notifications n WHERE n.user_id = ${user.id} AND n.notification_type = ${
      { content_removed_by_theta: 1035, group_content_removed_by_theta: 1036, content_report_resolved: 1037 }[type]!
    } ORDER BY n.created_at DESC`;

describe("the copy of what was reported", () => {
  it("is taken when the report is filed, and survives the author deleting it", async () => {
    const { postId, reportId } = await reported();
    const del = await app.inject({
      method: "DELETE",
      url: `/api/v1/posts/${postId}`,
      headers: { ...CLIENT, cookie: cookies[author.id]! },
    });
    expect(del.statusCode).toBeLessThan(300);
    const list = dataOf(await req("GET", "/admin/content-reports?limit=100", staff)) as Record<string, unknown>[];
    const row = list.find((r) => (r.reports as { id: number }[]).some((x) => Number(x.id) === reportId))!;
    expect(row.snapshot).toMatchObject({ bodyHtml: `<p>${BODY}</p>` });
    expect(row.contentState).toBe("deleted");
    expect((row.author as { id: number }).id).toBe(author.id);
  });
});

describe("Skjul", () => {
  it("hides the post as Theta's: the author still reads it, the group's moderators neither read nor restore it", async () => {
    const { postId, reportId } = await reported();
    const res = await req("POST", `/admin/content-reports/${reportId}/hide`, staff, { note: "Antisemitisme" });
    expect(res.statusCode).toBe(200);
    expect(dataOf(res)).toMatchObject({ status: "handled", outcome: "hidden", note: "Antisemitisme", contentState: "staffHidden" });

    expect((await req("GET", `/posts/${postId}`, author)).statusCode).toBe(200);
    expect((await req("GET", `/posts/${postId}`, groupModerator)).statusCode).toBe(404);
    expect((await req("GET", `/posts/${postId}`, groupAdmin)).statusCode).toBe(404);
    expect((await req("GET", `/posts/${postId}`, reporterB)).statusCode).toBe(404);
    expect((await req("POST", `/posts/${postId}/unhide`, groupAdmin, {})).statusCode).toBe(404);
  });

  it("tells the author (bell and email), the group's admins and moderators and the reporter, and never who reported", async () => {
    const { reportId } = await reported();
    await req("POST", `/admin/content-reports/${reportId}/hide`, staff, { note: "Antisemitisme" });

    const [own] = await notificationsOf(author, "content_removed_by_theta");
    expect(own?.data).toMatchObject({ removal: "hidden", category: "hate_speech", review_note: "Antisemitisme" });
    const mail = outbox.ofKind("content_removed").filter((m) => m.to === author.email);
    expect(mail).toHaveLength(1);
    expect(mail[0]!.text).toContain("Antisemitisme");
    expect(mail[0]!.text).toContain("Hadtale");

    for (const moderator of [groupAdmin, groupModerator]) {
      const [row] = await notificationsOf(moderator, "group_content_removed_by_theta");
      expect(row?.data).toMatchObject({ author_name: "Forfatter Finn", review_note: "Antisemitisme" });
      expect(JSON.stringify(row?.data)).not.toContain("vits");
    }
    const [answer] = await notificationsOf(reporterA, "content_report_resolved");
    expect(answer?.data).toMatchObject({ outcome: "removed" });
    expect(JSON.stringify(answer?.data)).not.toContain("Antisemitisme");

    // Nobody is told who reported.
    for (const user of [author, groupAdmin, groupModerator]) {
      const rows = await admin<{ data: unknown }[]>`SELECT data FROM notifications WHERE user_id = ${user.id}`;
      expect(JSON.stringify(rows)).not.toContain("Anmelder Anna");
    }
    expect(JSON.stringify(mail)).not.toContain("Anmelder Anna");
  });

  it("is a 409 the second time, and Vis igen undoes it", async () => {
    const { postId, reportId } = await reported();
    expect((await req("POST", `/admin/content-reports/${reportId}/hide`, staff, {})).statusCode).toBe(200);
    expect((await req("POST", `/admin/content-reports/${reportId}/hide`, staff, {})).statusCode).toBe(409);
    const undo = await req("POST", `/admin/content-reports/${reportId}/unhide`, staff, {});
    expect(undo.statusCode).toBe(200);
    expect(dataOf(undo).contentState).toBe("visible");
    expect((await req("GET", `/posts/${postId}`, reporterB)).statusCode).toBe(200);
    expect((await req("POST", `/admin/content-reports/${reportId}/unhide`, staff, {})).statusCode).toBe(409);
  });

  it("closes every pending report in the thread, and the group's own flags", async () => {
    const { postId, reportId } = await reported();
    const commentId = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "En kommentar", parentId: postId });
    const onComment = await req("POST", `/posts/${commentId}/reports`, reporterB, { category: "threats", text: "Trussel" });
    expect(onComment.statusCode).toBe(201);
    const flag = await req("POST", `/posts/${postId}/flags`, reporterB, { reason: "For grov" });
    expect(flag.statusCode).toBeLessThan(300);

    await req("POST", `/admin/content-reports/${reportId}/hide`, staff, {});
    const open = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM content_reports WHERE root_post_id = ${postId} AND status = 'pending'`;
    expect(open[0]!.n).toBe(0);
    const flags = await admin<{ status: string; reviewed_by_id: number }[]>`
      SELECT status::text, reviewed_by_id FROM moderation_flags WHERE post_id = ${postId}`;
    expect(flags.map((f) => ({ ...f, reviewed_by_id: Number(f.reviewed_by_id) }))).toEqual([{ status: "post_hidden", reviewed_by_id: staff.id }]);
    const [answer] = await notificationsOf(reporterB, "content_report_resolved");
    expect(answer?.data).toMatchObject({ outcome: "removed", is_comment: true });
  });
});

describe("Slet", () => {
  it("deletes it, keeps the copy, and tells the author it was deleted", async () => {
    const { postId, reportId } = await reported();
    const res = await req("POST", `/admin/content-reports/${reportId}/delete`, staff, { note: "Ulovligt" });
    expect(res.statusCode).toBe(200);
    expect(dataOf(res)).toMatchObject({ outcome: "deleted", contentState: "deleted" });
    expect(dataOf(res).snapshot.bodyHtml).toContain("grim vits");
    expect((await req("GET", `/posts/${postId}`, author)).statusCode).toBe(404);
    const [own] = await notificationsOf(author, "content_removed_by_theta");
    expect(own?.data).toMatchObject({ removal: "deleted" });
    expect((await req("POST", `/admin/content-reports/${reportId}/delete`, staff, {})).statusCode).toBe(409);
  });
});

describe("Afvis", () => {
  it("leaves the content, closes the report and tells the reporter, and nobody else", async () => {
    const { postId, reportId } = await reported();
    const before = (await notificationsOf(author, "content_removed_by_theta")).length;
    const res = await req("POST", `/admin/content-reports/${reportId}/dismiss`, staff, { note: "Ikke ulovligt" });
    expect(res.statusCode).toBe(200);
    expect(dataOf(res)).toMatchObject({ status: "dismissed", outcome: null, contentState: "visible" });
    expect((await req("GET", `/posts/${postId}`, reporterB)).statusCode).toBe(200);
    const [answer] = await notificationsOf(reporterA, "content_report_resolved");
    expect(answer?.data).toMatchObject({ outcome: "dismissed" });
    expect(await notificationsOf(author, "content_removed_by_theta")).toHaveLength(before);
    expect((await req("POST", `/admin/content-reports/${reportId}/dismiss`, staff, {})).statusCode).toBe(409);
  });
});

describe("a reply to the reporters", () => {
  it("goes to each of them with a dismissal, in place of the advice, and the note does not", async () => {
    const { postId, reportId } = await reported();
    expect((await req("POST", `/posts/${postId}/reports`, reporterB, { category: "threats" })).statusCode).toBe(201);
    const res = await req("POST", `/admin/content-reports/${reportId}/dismiss`, staff, {
      note: "Kun internt",
      reply: "Det er en vits, ikke en trussel.",
    });
    expect(res.statusCode).toBe(200);
    expect(dataOf(res)).toMatchObject({ note: "Kun internt", reply: "Det er en vits, ikke en trussel." });
    for (const who of [reporterA, reporterB]) {
      const bell = await req("GET", "/notifications", who);
      const texts = dataOf(bell).map((n: { text: string }) => n.text);
      expect(texts).toContain(
        `Theta har set på din anmeldelse af et opslag i ${group.name} og fjerner det ikke. Svar fra Theta: Det er en vits, ikke en trussel.`,
      );
      expect(bell.body).not.toContain("Kun internt");
    }
  });

  it("is refused with a removal, and over 300 characters", async () => {
    const { reportId } = await reported();
    const hide = await req("POST", `/admin/content-reports/${reportId}/hide`, staff, { reply: "Tak" });
    expect([400, 422]).toContain(hide.statusCode);
    const long = await req("POST", `/admin/content-reports/${reportId}/dismiss`, staff, { reply: "a".repeat(301) });
    expect(long.statusCode).toBe(422);
  });
});

describe("who may", () => {
  it("is the staff's alone", async () => {
    const { reportId } = await reported();
    for (const who of [groupAdmin, author, reporterA]) {
      expect((await req("POST", `/admin/content-reports/${reportId}/hide`, who, {})).statusCode).toBe(403);
    }
  });

  it("includes a site moderator with no seat in the group, for every verdict (drizzle/0218)", async () => {
    const siteModerator = await createUser({ name: "Site Moderator" });
    await admin`UPDATE users SET moderator = true WHERE id = ${siteModerator.id}`;
    cookies[siteModerator.id] = await signIn(siteModerator.id);
    const act = async (id: number, action: string) =>
      (await req("POST", `/admin/content-reports/${id}/${action}`, siteModerator, {})).statusCode;

    const first = await reported();
    const list = await req("GET", "/admin/content-reports", siteModerator);
    expect(dataOf(list).some((i: { postId: number; contentState: string }) => i.postId === first.postId && i.contentState === "visible")).toBe(true);
    expect(await act(first.reportId, "hide")).toBe(200);
    expect((await notificationsOf(groupAdmin, "group_content_removed_by_theta")).length).toBeGreaterThan(0);
    expect(await act(first.reportId, "unhide")).toBe(200);
    expect(await act((await reported()).reportId, "delete")).toBe(200);
    expect(await act((await reported()).reportId, "dismiss")).toBe(200);
  });
});
