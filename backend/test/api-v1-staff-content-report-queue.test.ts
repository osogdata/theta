import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contentReportsRepo } from "../src/data/index.ts";
import { withData } from "../src/data/context.ts";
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
import { attachUpload, createUpload, signIn } from "./groups-factories.ts";

/**
 * THETA'S QUEUE OF REPORTED POSTS AND COMMENTS, GROUPED BY WHAT WAS REPORTED.
 *
 * One item per post or comment with its reports inside, filtered by state and
 * starting on the open ones, with the content's pictures as they are now: read
 * past RLS for a site admin with no seat in the group, never copied.
 */

let app: FastifyInstance;
let staff: SeededUser;
let groupAdmin: SeededUser;
let author: SeededUser;
let reporterA: SeededUser;
let reporterB: SeededUser;
let reporterC: SeededUser;
let group: SeededGroup;
const cookies: Record<number, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  staff = await createUser({ name: "Staff Sigrid", admin: true });
  groupAdmin = await createUser({ name: "Gruppe Admin" });
  author = await createUser({ name: "Forfatter Finn" });
  reporterA = await createUser({ name: "Anmelder Anna" });
  reporterB = await createUser({ name: "Anmelder Bo" });
  reporterC = await createUser({ name: "Anmelder Cille" });
  group = await createGroup({ privacyLevel: "private_group", slug: uniq("billeder"), name: "Billeder" });
  await createMembership(groupAdmin.id, group.id, { role: "admin" });
  for (const u of [author, reporterA, reporterB, reporterC]) await createMembership(u.id, group.id);
  for (const u of [staff, groupAdmin, author, reporterA, reporterB, reporterC]) cookies[u.id] = await signIn(u.id);
});

afterAll(async () => {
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

async function post(): Promise<number> {
  return createPost({ groupId: group.id, authorId: author.id, bodyRaw: uniq("Et opslag") });
}

async function report(postId: number, who: SeededUser = reporterA): Promise<number> {
  const res = await req("POST", `/posts/${postId}/reports`, who, { category: "threats" });
  expect(res.statusCode).toBe(201);
  return Number(dataOf(res).id);
}

describe("the pictures of a reported post", () => {
  it("are read for staff with no seat in the group, hidden by Theta or not", async () => {
    const postId = await post();
    const first = await createUpload();
    const second = await createUpload();
    await attachUpload(postId, second, 1);
    await attachUpload(postId, first, 0);
    const reportId = await report(postId);
    expect((await req("POST", `/admin/content-reports/${reportId}/hide`, staff, {})).statusCode).toBe(200);

    const byPost = await withData({ id: staff.id, isStaff: true }, (ctx) =>
      contentReportsRepo.staffAttachmentsFor(ctx, [postId]),
    );
    expect(byPost.get(postId)?.map((a) => a.uploadId)).toEqual([first, second]);
  });

  it("are read for nobody else, a group admin included", async () => {
    const postId = await post();
    await attachUpload(postId, await createUpload(), 0);
    const byPost = await withData({ id: groupAdmin.id, isStaff: false }, (ctx) =>
      contentReportsRepo.staffAttachmentsFor(ctx, [postId]),
    );
    expect(byPost.size).toBe(0);
  });
});

type Item = {
  postId: number;
  state: string;
  contentState: string;
  snapshot: { bodyHtml: string } | null;
  attachments: Record<string, unknown>[];
  reports: { id: number; status: string; reportedBy: { id: number } | null }[];
};

async function queue(who: SeededUser, query = ""): Promise<Item[]> {
  const res = await req("GET", `/admin/content-reports?limit=100${query}`, who);
  expect(res.statusCode).toBe(200);
  return dataOf(res) as Item[];
}

const itemOf = (items: Item[], postId: number) => items.find((i) => Number(i.postId) === postId);

describe("the queue", () => {
  it("groups the reports of one post into one item, newest report first", async () => {
    const postId = await post();
    const other = await post();
    const a = await report(postId, reporterA);
    const b = await report(postId, reporterB);
    const c = await report(postId, reporterC);
    await report(other, reporterA);

    const items = await queue(staff, "&state=open");
    const item = itemOf(items, postId)!;
    expect(item.reports.map((r) => Number(r.id))).toEqual([c, b, a]);
    expect(item.state).toBe("open");
    expect(itemOf(items, other)!.reports).toHaveLength(1);
    expect(items.filter((i) => Number(i.postId) === postId)).toHaveLength(1);
  });

  it("starts on the open ones and filters by what closed them", async () => {
    const [open, hidden, deleted, dismissed] = [await post(), await post(), await post(), await post()];
    await report(open);
    const verdicts: [number, string][] = [
      [hidden, "hide"],
      [deleted, "delete"],
      [dismissed, "dismiss"],
    ];
    for (const [postId, verdict] of verdicts) {
      const id = await report(postId);
      expect((await req("POST", `/admin/content-reports/${id}/${verdict}`, staff, {})).statusCode).toBe(200);
    }
    const ids = (items: Item[]) =>
      items.map((i) => Number(i.postId)).filter((id) => [open, hidden, deleted, dismissed].includes(id));

    expect(ids(await queue(staff))).toEqual([open]);
    expect(ids(await queue(staff, "&state=hidden"))).toEqual([hidden]);
    expect(ids(await queue(staff, "&state=deleted"))).toEqual([deleted]);
    expect(ids(await queue(staff, "&state=dismissed"))).toEqual([dismissed]);
    expect(ids(await queue(staff, "&state=all")).sort()).toEqual([open, hidden, deleted, dismissed].sort());
  });

  it("is open again when reported after a dismissal, and keeps the dismissed report", async () => {
    const postId = await post();
    const first = await report(postId, reporterA);
    expect((await req("POST", `/admin/content-reports/${first}/dismiss`, staff, {})).statusCode).toBe(200);
    const second = await report(postId, reporterB);

    const item = itemOf(await queue(staff), postId)!;
    expect(item.state).toBe("open");
    expect(item.reports.map((r) => [Number(r.id), r.status])).toEqual([
      [second, "pending"],
      [first, "dismissed"],
    ]);
  });

  it("serves the pictures signed, ready ones only, and none once the post is deleted", async () => {
    const postId = await post();
    await attachUpload(postId, await createUpload(), 0);
    const waiting = await createUpload();
    await admin`UPDATE uploads SET status = 'processing' WHERE id = ${waiting}`;
    await attachUpload(postId, waiting, 1);
    await report(postId);

    const before = itemOf(await queue(staff), postId)!;
    expect(before.attachments).toHaveLength(1);
    expect(JSON.stringify(before.attachments[0])).toContain("sig=");

    const del = await app.inject({
      method: "DELETE",
      url: `/api/v1/posts/${postId}`,
      headers: { ...CLIENT, cookie: cookies[author.id]! },
    });
    expect(del.statusCode).toBeLessThan(300);
    const after = itemOf(await queue(staff), postId)!;
    expect(after.attachments).toEqual([]);
    expect(after.contentState).toBe("deleted");
    expect(after.snapshot?.bodyHtml).toContain("Et opslag");
  });

  it("serves no pictures once Theta has deleted the post, nor for a comment in a deleted thread", async () => {
    const postId = await post();
    await attachUpload(postId, await createUpload(), 0);
    const commentId = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: uniq("Svar"), parentId: postId });
    await attachUpload(commentId, await createUpload(), 0);
    await report(commentId, reporterB);
    const reportId = await report(postId);
    expect(itemOf(await queue(staff), commentId)!.attachments).toHaveLength(1);

    expect((await req("POST", `/admin/content-reports/${reportId}/delete`, staff, {})).statusCode).toBe(200);
    const all = await queue(staff, "&state=all");
    expect(itemOf(all, postId)!.attachments).toEqual([]);
    expect(itemOf(all, commentId)!.attachments).toEqual([]);
  });

  it("lists a report whose group was deleted", async () => {
    const doomed = await createGroup({ privacyLevel: "private_group", slug: uniq("doomed"), name: "Væk" });
    await createMembership(author.id, doomed.id);
    await createMembership(reporterA.id, doomed.id);
    const postId = await createPost({ groupId: doomed.id, authorId: author.id, bodyRaw: "Snart væk" });
    await report(postId);
    await admin`DELETE FROM groups WHERE id = ${doomed.id}`;

    const item = itemOf(await queue(staff), postId)!;
    expect(item.contentState).toBe("gone");
    expect(item.attachments).toEqual([]);
  });

  it("refuses a cursor from another filter", async () => {
    const res = await req("GET", "/admin/content-reports?limit=1&state=all", staff);
    const cursor = JSON.parse(res.body).meta?.nextCursor ?? JSON.parse(res.body).page?.nextCursor;
    expect(cursor).toBeTruthy();
    const other = await req("GET", `/admin/content-reports?limit=1&state=open&cursor=${encodeURIComponent(cursor)}`, staff);
    expect(other.statusCode).toBe(400);
  });

  it("never lists the reader's own content", async () => {
    const own = await createPost({ groupId: group.id, authorId: staff.id, bodyRaw: "Staffs eget" });
    await createMembership(staff.id, group.id);
    await report(own);
    expect(itemOf(await queue(staff, "&state=all"), own)).toBeUndefined();
  });

  it("is the staff's alone", async () => {
    expect((await req("GET", "/admin/content-reports", groupAdmin)).statusCode).toBe(403);
  });
});
