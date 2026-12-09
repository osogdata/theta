import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetConfig } from "../src/config.ts";
import { withData, type Viewer } from "../src/data/context.ts";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/types.ts";
import { buildServer } from "../src/server.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createUser,
  ensureEventHostGroup,
  uniq,
  type SeededGroup,
  type SeededUser,
} from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * GROUPLESS EVENTS — OSO-1643
 *
 * An event in no group: open by its link to anybody, listed only when its
 * organizer asks ("Vis på Theta"), its discussion filed under the one hidden
 * host group and read by its organizers and attendees alone. The privacy
 * cases the spec names are (a) to (e) below.
 */

let app: FastifyInstance;
let hostGroupId: number;
let author: SeededUser;
let coOrganizer: SeededUser;
let attendee: SeededUser;
let stranger: SeededUser;
let staff: SeededUser;
let member: SeededUser;
let group: SeededGroup;
const cookies: Record<string, string> = {};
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

const ids = async (url: string, user?: SeededUser | null) =>
  ((await get(url, user)).json().data as { id: number }[]).map((e) => e.id);

const viewerOf = (u: SeededUser | null, isStaff = false): Viewer => ({ id: u?.id ?? null, isStaff });

/** A MitID-verified account, written the way the binding writes it. */
async function verify(userId: number): Promise<void> {
  await admin`
    INSERT INTO user_profiles (user_id, verified_at) VALUES (${userId}, now())
    ON CONFLICT (user_id) DO UPDATE SET verified_at = now()`;
}

const errorCode = (res: { body: string; json: <T>() => T }) =>
  res.body === "" ? undefined : res.json<{ error?: { code?: string } }>().error?.code;

beforeAll(async () => {
  // D1 holds on its own: verification is NOT mandatory for writes here.
  delete process.env.THETA_VERIFICATION_REQUIRED_FROM;
  resetConfig();
  app = await buildServer();
  await app.ready();
  hostGroupId = await ensureEventHostGroup();
  author = await createUser({ name: "Arrangør" });
  coOrganizer = await createUser({ name: "Medarrangør" });
  attendee = await createUser({ name: "Deltager" });
  stranger = await createUser({ name: "Fremmed" });
  staff = await createUser({ name: "Personale", admin: true });
  member = await createUser({ name: "Medlem" });
  group = await createGroup({ privacyLevel: "public_group", slug: uniq("gruppe") });
  await createMembership(member.id, group.id, { role: "admin" });
  // Before signing in: a session carries the verification it was opened with.
  for (const u of [author, coOrganizer]) await verify(u.id);
  for (const u of [author, coOrganizer, attendee, stranger, staff, member]) cookies[u.id] = await signIn(u.id);
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

const inAWeek = () => new Date(Date.now() + 7 * 86_400_000).toISOString();

async function grouplessEvent(extra: Record<string, unknown> = {}): Promise<number> {
  const res = await send("POST", "/api/v1/events", author, {
    title: uniq("uden gruppe"),
    startsAt: inAWeek(),
    groupless: true,
    ...extra,
  });
  expect(res.statusCode).toBe(201);
  return res.json().data.id as number;
}

async function post(eventId: number, user: SeededUser, body = "Hej alle"): Promise<number> {
  const res = await send("POST", `/api/v1/events/${eventId}/posts`, user, { bodyMarkdown: body });
  expect(res.statusCode).toBe(201);
  return res.json().data.id as number;
}

/** An event with the attendee going and one post by each of the two. */
async function busyEvent(): Promise<{ id: number; authorPost: number; attendeePost: number }> {
  const id = await grouplessEvent();
  expect((await send("PUT", `/api/v1/events/${id}/rsvp`, attendee, { status: "going" })).statusCode).toBe(200);
  return { id, authorPost: await post(id, author), attendeePost: await post(id, attendee, "Jeg kommer") };
}

describe("creating one", () => {
  it("is public with open sign-up, in no group, and names no discussion group", async () => {
    const id = await grouplessEvent();
    const event = (await get(`/api/v1/events/${id}`, author)).json().data;
    expect(event).toMatchObject({
      groupless: true,
      listed: false,
      isPublic: true,
      isPrivate: false,
      openSignup: true,
      groups: [],
      discussionGroupId: null,
      hostGroup: null,
    });
    expect(event.can).toMatchObject({ edit: true, delete: true, removeAttendees: true, readDiscussion: true, comment: true });
  });

  it("refuses what a groupless event cannot have, and a group event without groups", async () => {
    const base = { title: uniq("nej"), startsAt: inAWeek() };
    for (const extra of [
      { groupless: true, groupIds: [group.id] },
      { groupless: true, isPrivate: true },
      { groupless: true, openSignup: false },
      { groupless: true, repeat: { every: "weekly", until: new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10) } },
      { listed: true, groupIds: [group.id] },
      {},
    ]) {
      const res = await send("POST", "/api/v1/events", author, { ...base, ...extra });
      expect(res.statusCode, JSON.stringify(extra)).toBe(422);
    }
  });

  it("toggles listed by PATCH, and refuses members-only", async () => {
    const id = await grouplessEvent();
    const on = await send("PATCH", `/api/v1/events/${id}`, author, { listed: true });
    expect(on.statusCode).toBe(200);
    expect(on.json().data.listed).toBe(true);
    expect((await send("PATCH", `/api/v1/events/${id}`, author, { isPrivate: true })).statusCode).toBe(422);
    // Fixed at creation: a server-owned field, refused by name.
    expect((await send("PATCH", `/api/v1/events/${id}`, author, { groupless: false })).statusCode).toBe(400);

    const groupEvent = await send("POST", "/api/v1/events", member, {
      title: uniq("gruppe"),
      startsAt: inAWeek(),
      groupIds: [group.id],
    });
    expect(groupEvent.statusCode).toBe(201);
    expect(groupEvent.json().data).toMatchObject({ groupless: false, listed: false });
    expect(
      (await send("PATCH", `/api/v1/events/${groupEvent.json().data.id}`, member, { listed: true })).statusCode,
    ).toBe(422);
    // The value it has, echoed back, is a no-op.
    const echo = await send("PATCH", `/api/v1/events/${groupEvent.json().data.id}`, member, { listed: false });
    expect(echo.statusCode).toBe(200);
    expect(echo.json().data.listed).toBe(false);
    // So are a groupless event's own shape values.
    expect(
      (await send("PATCH", `/api/v1/events/${id}`, author, { isPublic: true, openSignup: true, isPrivate: false }))
        .statusCode,
    ).toBe(200);
  });

  it("(D1) takes a verified account to create one or list it, with mandatory verification off", async () => {
    const refused = await send("POST", "/api/v1/events", stranger, {
      title: uniq("ubekræftet"),
      startsAt: inAWeek(),
      groupless: true,
    });
    expect(refused.statusCode).toBe(403);
    expect(errorCode(refused)).toBe("identityVerificationRequired");

    // An unverified co-organizer may edit it, but not put it on Theta.
    const id = await grouplessEvent();
    expect((await send("PUT", `/api/v1/events/${id}/rsvp`, attendee, { status: "going" })).statusCode).toBe(200);
    expect((await send("PUT", `/api/v1/events/${id}/editors/${attendee.id}`, author)).statusCode).toBe(204);
    const listing = await send("PATCH", `/api/v1/events/${id}`, attendee, { listed: true });
    expect(listing.statusCode).toBe(403);
    expect(errorCode(listing)).toBe("identityVerificationRequired");
    expect((await send("PATCH", `/api/v1/events/${id}`, attendee, { title: uniq("nyt navn") })).statusCode).toBe(200);
    expect((await send("PATCH", `/api/v1/events/${id}`, author, { listed: true })).statusCode).toBe(200);
    // Echoing the value it has is not switching it on.
    expect((await send("PATCH", `/api/v1/events/${id}`, attendee, { listed: true })).statusCode).toBe(200);
  });
});

describe("opening and listing it", () => {
  it("opens by its link to anybody, the inside only to its people", async () => {
    const id = await grouplessEvent();
    for (const viewer of [null, stranger, staff]) {
      const res = await get(`/api/v1/events/${id}`, viewer);
      expect(res.statusCode).toBe(200);
      expect(res.json().data.can.readDiscussion).toBe(false);
    }
    expect((await get(`/api/v1/events/${id}`, stranger)).json().data.can.rsvp).toBe(true);
  });

  it("(c) link only is listed to its organizer and attendees, never to strangers; listed is listed to all", async () => {
    const term = uniq("findes");
    const linkOnly = await grouplessEvent({ title: `${term} a` });
    const shown = await grouplessEvent({ title: `${term} b`, listed: true });
    await send("PUT", `/api/v1/events/${linkOnly}/rsvp`, attendee, { status: "interested" });

    const hits = async (viewer: SeededUser | null) =>
      ((await get(`/api/v1/search?q=${encodeURIComponent(term)}`, viewer)).json().data as {
        resultType: string;
        id: number;
      }[])
        .filter((h) => h.resultType === "event")
        .map((h) => h.id);

    for (const viewer of [null, stranger, staff]) {
      const listed = await ids("/api/v1/events?limit=100", viewer);
      expect(listed).not.toContain(linkOnly);
      expect(listed).toContain(shown);
      const found = await hits(viewer);
      expect(found).not.toContain(linkOnly);
      expect(found).toContain(shown);
    }
    expect(await ids("/api/v1/events?limit=100", author)).toContain(linkOnly);
    expect(await ids("/api/v1/events?limit=100&attending=me", attendee)).toContain(linkOnly);
  });

  it("(d) an event whose groups were all deleted does not turn link-public", async () => {
    const doomed = await createGroup({ privacyLevel: "public_group", slug: uniq("slettes") });
    await createMembership(member.id, doomed.id, { role: "admin" });
    const res = await send("POST", "/api/v1/events", member, {
      title: uniq("forældreløs"),
      startsAt: inAWeek(),
      groupIds: [doomed.id],
      isPublic: true,
    });
    expect(res.statusCode).toBe(201);
    const id = res.json().data.id as number;
    expect((await get(`/api/v1/events/${id}`, stranger)).statusCode).toBe(200);
    await admin`UPDATE groups SET deleted_at = now() WHERE id = ${doomed.id}`;
    for (const viewer of [null, stranger]) {
      expect((await get(`/api/v1/events/${id}`, viewer)).statusCode).toBe(404);
    }
    const [row] = await withData(viewerOf(stranger), (ctx) =>
      ctx.tx.execute<{ open: boolean }>(sql`SELECT app_event_is_public(${id}) AS open`),
    );
    expect(row!.open).toBe(false);
  });
});

describe("its discussion", () => {
  it("(b) is read and written by organizers and attendees", async () => {
    const { id, authorPost, attendeePost } = await busyEvent();
    for (const viewer of [author, attendee]) {
      const res = await get(`/api/v1/events/${id}/posts?limit=50`, viewer);
      expect(res.statusCode).toBe(200);
      const posts = res.json().data as { id: number; group: { name: string } }[];
      expect(posts.map((p) => p.id).sort()).toEqual([authorPost, attendeePost].sort());
      // Never the host group's name.
      expect(JSON.stringify(res.json())).not.toContain("Begivenheder uden gruppe");
    }
    const comment = await send("POST", `/api/v1/posts/${authorPost}/comments`, attendee, { bodyMarkdown: "Svar" });
    expect(comment.statusCode).toBe(201);
    expect((await get(`/api/v1/posts/${authorPost}/comments`, author)).statusCode).toBe(200);
  });

  it("marks its posts with the event, so clients key nothing on the host group", async () => {
    const { id, authorPost } = await busyEvent();
    const marker = { id, groupless: true };
    const list = (await get(`/api/v1/events/${id}/posts?limit=50`, attendee)).json().data as {
      discussionEvent?: unknown;
    }[];
    expect(list.length).toBeGreaterThan(0);
    for (const card of list) expect(card.discussionEvent).toEqual(marker);
    expect((await get(`/api/v1/events/${id}/posts/${authorPost}`, attendee)).json().data.discussionEvent).toEqual(marker);
    expect((await get(`/api/v1/posts/${authorPost}`, attendee)).json().data.discussionEvent).toEqual(marker);

    // A group event's discussion says it is not groupless; a group post says nothing.
    const groupEvent = await send("POST", "/api/v1/events", member, {
      title: uniq("gruppe"),
      startsAt: inAWeek(),
      groupIds: [group.id],
    });
    const groupEventId = groupEvent.json().data.id as number;
    const inGroupEvent = await post(groupEventId, member, "I gruppens begivenhed");
    expect((await get(`/api/v1/events/${groupEventId}/posts/${inGroupEvent}`, member)).json().data.discussionEvent).toEqual({
      id: groupEventId,
      groupless: false,
    });
    const groupPost = await send("POST", `/api/v1/groups/${group.id}/posts`, member, { bodyMarkdown: "I gruppen" });
    expect(groupPost.statusCode).toBe(201);
    expect(groupPost.json().data).not.toHaveProperty("discussionEvent");
    expect((await get(`/api/v1/posts/${groupPost.json().data.id}`, member)).json().data).not.toHaveProperty(
      "discussionEvent",
    );
  });

  it("(a) is closed to a non-attendee, an anonymous viewer and Theta staff: posts, comments, attachments, reactions", async () => {
    const { id, attendeePost } = await busyEvent();
    await send("POST", `/api/v1/posts/${attendeePost}/comments`, author, { bodyMarkdown: "Kommentar" });
    const name = uniq("billede");
    const [upload] = await admin<{ id: number }[]>`
      INSERT INTO uploads (user_id, sha1, original_filename, url, extension, content_type, filesize)
      VALUES (${attendee.id}, ${uniq("sha")}, ${`${name}.jpg`}, ${`/uploads/${name}.jpg`}, 'jpg', 'image/jpeg', 1234)
      RETURNING id`;
    await admin`INSERT INTO post_attachments (post_id, upload_id, kind, position) VALUES (${attendeePost}, ${upload!.id}, 'image', 0)`;
    await admin`INSERT INTO reactions (post_id, user_id, emoji) VALUES (${attendeePost}, ${author.id}, '👍')`;

    for (const viewer of [null, stranger, staff]) {
      expect((await get(`/api/v1/events/${id}/posts?limit=50`, viewer)).statusCode).toBe(404);
      expect((await get(`/api/v1/events/${id}/posts/${attendeePost}`, viewer)).statusCode).toBe(404);
      expect((await get(`/api/v1/posts/${attendeePost}/comments`, viewer)).statusCode).toBe(404);
      // Signed out, the reaction list is a 401 before it is anything else.
      expect((await get(`/api/v1/posts/${attendeePost}/reactions`, viewer)).statusCode).toBe(viewer ? 404 : 401);
      expect((await get(`/api/v1/events/${id}/rsvps`, viewer)).statusCode).toBe(viewer ? 404 : 401);
    }
    // And under RLS, with no route in between.
    const counts = (v: Viewer) =>
      withData(v, async (ctx) => {
        const [row] = await ctx.tx.execute<{ posts: number; files: number; reactions: number }>(sql`
          SELECT (SELECT count(*)::int FROM posts WHERE container_type = 'event' AND container_id = ${id}) AS posts,
                 (SELECT count(*)::int FROM post_attachments WHERE post_id = ${attendeePost}) AS files,
                 (SELECT count(*)::int FROM reactions WHERE post_id = ${attendeePost}) AS reactions`);
        return row!;
      });
    for (const v of [viewerOf(null), viewerOf(stranger), viewerOf(staff, true)]) {
      expect(await counts(v)).toEqual({ posts: 0, files: 0, reactions: 0 });
    }
    expect(await counts(viewerOf(attendee))).toMatchObject({ files: 1, reactions: 1 });
    expect((await counts(viewerOf(author))).posts).toBeGreaterThanOrEqual(3);
  });

  it("refuses a stranger's post, and a group flag; a report goes to Theta", async () => {
    const { id, attendeePost } = await busyEvent();
    expect((await send("POST", `/api/v1/events/${id}/posts`, stranger, { bodyMarkdown: "Ind" })).statusCode).toBe(403);
    const card = (await get(`/api/v1/events/${id}/posts/${attendeePost}`, author)).json().data;
    expect(card.can.flag).toBe(false);
    expect(card.can.reportIllegal).toBe(true);
    expect((await send("POST", `/api/v1/posts/${attendeePost}/flags`, author, { reason: "spam" })).statusCode).toBe(403);
    const report = await send("POST", `/api/v1/posts/${attendeePost}/reports`, author, { category: "other", text: "Ulovligt" });
    expect(report.statusCode).toBe(201);
    const [stored] = await admin<{ group_name: string }[]>`
      SELECT group_name FROM content_reports WHERE post_id = ${attendeePost}`;
    expect(stored!.group_name).not.toBe("Begivenheder uden gruppe");
  });

  it("is moderated by its organizers (D7)", async () => {
    const { id, attendeePost } = await busyEvent();
    expect((await get(`/api/v1/events/${id}/posts/${attendeePost}`, author)).json().data.can.delete).toBe(true);
    expect((await send("DELETE", `/api/v1/posts/${attendeePost}`, author)).statusCode).toBe(204);
  });

  it("notifies its organizers and attendees of a new post, not the author (D9)", async () => {
    const id = await grouplessEvent();
    await send("PUT", `/api/v1/events/${id}/rsvp`, coOrganizer, { status: "interested" });
    await send("PUT", `/api/v1/events/${id}/editors/${coOrganizer.id}`, author);
    await send("PUT", `/api/v1/events/${id}/rsvp`, attendee, { status: "going" });
    const postId = await post(id, attendee, "Nyt opslag");
    const rows = await admin<{ user_id: number; group_id: number | null }[]>`
      SELECT user_id, group_id FROM notifications
       WHERE post_id = ${postId} AND notification_type = ${NOTIFICATION_TYPES.eventPost}`;
    expect(rows.map((r) => Number(r.user_id)).sort()).toEqual([author.id, coOrganizer.id].sort());
    expect(rows.every((r) => r.group_id == null)).toBe(true);
    const bell = (await get("/api/v1/notifications?limit=20", author)).json().data as {
      notificationType: string;
      href: string;
      text: string;
    }[];
    const mine = bell.find((n) => n.notificationType === "event_post");
    expect(mine?.href).toBe(`/begivenheder/${id}/opslag/${postId}`);
    expect(mine?.text).toContain("skrev et nyt opslag i");
  });

  it("offers its organizers and attendees as people to mention (D10)", async () => {
    const id = await grouplessEvent();
    await send("PUT", `/api/v1/events/${id}/rsvp`, attendee, { status: "going" });
    const res = await get(`/api/v1/events/${id}/mention-candidates`, attendee);
    expect(res.statusCode).toBe(200);
    expect((res.json().data as { id: number }[]).map((u) => u.id)).toEqual([author.id]);
    expect((await get(`/api/v1/events/${id}/mention-candidates`, stranger)).statusCode).toBe(404);
  });
});

describe("co-organizers", () => {
  it("hold the author's rights: edit, read, remove people", async () => {
    const id = await grouplessEvent();
    expect((await send("PUT", `/api/v1/events/${id}/rsvp`, coOrganizer, { status: "going" })).statusCode).toBe(200);
    expect((await send("PUT", `/api/v1/events/${id}/editors/${coOrganizer.id}`, author)).statusCode).toBe(204);
    const can = (await get(`/api/v1/events/${id}`, coOrganizer)).json().data.can;
    expect(can).toMatchObject({ edit: true, removeAttendees: true, readDiscussion: true, comment: true });
    expect((await send("PATCH", `/api/v1/events/${id}`, coOrganizer, { listed: true })).statusCode).toBe(200);
  });

  it("are people who said yes: going or interested, and not removed", async () => {
    const id = await grouplessEvent();
    const name = (userId: number) => send("PUT", `/api/v1/events/${id}/editors/${userId}`, author);
    const editorIds = async () =>
      ((await get(`/api/v1/events/${id}`)).json().data.editors as { id: number }[]).map((e) => e.id);

    // Never answered.
    const never = await name(stranger.id);
    expect(never.statusCode).toBe(422);
    expect(never.json().error.fields[0]).toMatchObject({ path: "userId", message: expect.stringContaining("medarrangør") });
    // Said no.
    expect((await send("PUT", `/api/v1/events/${id}/rsvp`, stranger, { status: "not_going" })).statusCode).toBe(200);
    expect((await name(stranger.id)).statusCode).toBe(422);
    // Removed after saying yes.
    expect((await send("PUT", `/api/v1/events/${id}/rsvp`, attendee, { status: "going" })).statusCode).toBe(200);
    expect((await send("PUT", `/api/v1/events/${id}/removals/${attendee.id}`, author)).statusCode).toBe(204);
    expect((await name(attendee.id)).statusCode).toBe(422);
    expect(await editorIds()).toEqual([]);

    expect((await send("PUT", `/api/v1/events/${id}/rsvp`, stranger, { status: "interested" })).statusCode).toBe(200);
    expect((await name(stranger.id)).statusCode).toBe(204);
    expect(await editorIds()).toEqual([stranger.id]);

    // Naming a co-organizer in force again is a no-op, whatever they answered since.
    expect((await send("PUT", `/api/v1/events/${id}/rsvp`, stranger, { status: "not_going" })).statusCode).toBe(200);
    expect((await name(stranger.id)).statusCode).toBe(204);
    expect(await editorIds()).toEqual([stranger.id]);

    // But a removal ends the grant, so naming them again is checked anew.
    expect((await send("PUT", `/api/v1/events/${id}/removals/${stranger.id}`, author)).statusCode).toBe(204);
    expect((await name(stranger.id)).statusCode).toBe(422);
    expect(await editorIds()).toEqual([]);
  });

  it("of a group event are still its groups' members, answered or not", async () => {
    const res = await send("POST", "/api/v1/events", member, { title: uniq("g"), startsAt: inAWeek(), groupIds: [group.id] });
    const groupEventId = res.json().data.id as number;
    expect((await send("PUT", `/api/v1/events/${groupEventId}/editors/${stranger.id}`, member)).statusCode).toBe(422);
  });
});

describe("removing a person (D8)", () => {
  it("takes their answer and the discussion, keeps the page, and can be undone", async () => {
    const { id } = await busyEvent();
    expect((await send("PUT", `/api/v1/events/${id}/removals/${attendee.id}`, stranger)).statusCode).toBe(403);
    expect((await send("PUT", `/api/v1/events/${id}/removals/${author.id}`, author)).statusCode).toBe(422);
    expect((await send("PUT", `/api/v1/events/${id}/removals/${attendee.id}`, author)).statusCode).toBe(204);

    const page = await get(`/api/v1/events/${id}`, attendee);
    expect(page.statusCode).toBe(200);
    expect(page.json().data.myRsvp).toBeNull();
    expect(page.json().data.viewerRemoved).toBe(true);
    expect((await get(`/api/v1/events/${id}`, author)).json().data.viewerRemoved).toBe(false);
    expect((await get(`/api/v1/events/${id}`)).json().data.viewerRemoved).toBe(false);
    expect(page.json().data.can).toMatchObject({ rsvp: false, readDiscussion: false, comment: false });
    expect((await get(`/api/v1/events/${id}/posts?limit=50`, attendee)).statusCode).toBe(404);
    expect((await send("PUT", `/api/v1/events/${id}/rsvp`, attendee, { status: "going" })).statusCode).toBe(403);

    const removals = (await get(`/api/v1/events/${id}/removals`, author)).json().data as { user: { id: number } }[];
    expect(removals.map((r) => r.user.id)).toEqual([attendee.id]);
    expect((await get(`/api/v1/events/${id}/removals`, attendee)).statusCode).toBe(403);

    expect((await send("DELETE", `/api/v1/events/${id}/removals/${attendee.id}`, author)).statusCode).toBe(204);
    expect((await send("PUT", `/api/v1/events/${id}/rsvp`, attendee, { status: "going" })).statusCode).toBe(200);
    expect((await get(`/api/v1/events/${id}/posts?limit=50`, attendee)).statusCode).toBe(200);
  });

  it("is a groupless event's alone", async () => {
    const res = await send("POST", "/api/v1/events", member, { title: uniq("g"), startsAt: inAWeek(), groupIds: [group.id] });
    expect((await send("PUT", `/api/v1/events/${res.json().data.id}/removals/${stranger.id}`, member)).statusCode).toBe(403);
  });
});

describe("moving it into a group", () => {
  let home: SeededGroup;
  beforeAll(async () => {
    home = await createGroup({ privacyLevel: "public_group", slug: uniq("hjem") });
    await createMembership(author.id, home.id);
  });

  it("puts it in the group for good, with its people, discussion and open sign-up", async () => {
    const { id, authorPost, attendeePost } = await busyEvent();
    expect((await send("PATCH", `/api/v1/events/${id}`, author, { listed: true })).statusCode).toBe(200);

    const moved = await send("PATCH", `/api/v1/events/${id}`, author, { groupIds: [home.id] });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(moved.json().data).toMatchObject({
      groupless: false,
      listed: false,
      isPublic: true,
      openSignup: true,
      groups: [expect.objectContaining({ id: home.id })],
      discussionGroupId: home.id,
    });

    const filed = await admin<{ id: string; group_id: string }[]>`
      SELECT id, group_id FROM posts WHERE container_type = 'event' AND container_id = ${id}`;
    expect(filed.map((p) => Number(p.group_id))).toEqual([home.id, home.id]);
    expect(filed.map((p) => Number(p.id)).sort()).toEqual([authorPost, attendeePost].sort());

    // The attendee is no member, and keeps their answer and the discussion.
    const theirs = (await get(`/api/v1/events/${id}`, attendee)).json().data;
    expect(theirs.myRsvp).toBe("going");
    expect(theirs.can).toMatchObject({ readDiscussion: true });
    expect((await get(`/api/v1/events/${id}/posts?limit=50`, attendee)).statusCode).toBe(200);
    expect(await ids(`/api/v1/events?group=${home.id}&limit=100`, stranger)).toContain(id);

    // One way: a group event stays one.
    expect((await send("PATCH", `/api/v1/events/${id}`, author, { listed: true })).statusCode).toBe(422);
  });

  it("drops its removals: the group decides who is in now", async () => {
    const { id } = await busyEvent();
    expect((await send("PUT", `/api/v1/events/${id}/removals/${attendee.id}`, author)).statusCode).toBe(204);
    expect((await send("PATCH", `/api/v1/events/${id}`, author, { groupIds: [home.id] })).statusCode).toBe(200);
    const left = await admin`SELECT 1 FROM event_removals WHERE event_id = ${id}`;
    expect(left).toHaveLength(0);
  });

  it("is its organizer's, into a group they may post in, and not with listed on", async () => {
    const { id } = await busyEvent();
    expect((await send("PATCH", `/api/v1/events/${id}`, attendee, { groupIds: [home.id] })).statusCode).toBe(403);
    expect((await send("PATCH", `/api/v1/events/${id}`, author, { groupIds: [group.id] })).statusCode).toBeGreaterThanOrEqual(403);
    expect(
      (await send("PATCH", `/api/v1/events/${id}`, author, { groupIds: [home.id], listed: true })).statusCode,
    ).toBe(422);
    expect((await get(`/api/v1/events/${id}`, author)).json().data.groupless).toBe(true);
  });
});

describe("(e) the host group", () => {
  it("is in no group listing or search, opens for nobody, and takes no members", async () => {
    await busyEvent();
    for (const viewer of [null, stranger, staff, author]) {
      expect(await ids("/api/v1/groups?limit=100", viewer)).not.toContain(hostGroupId);
      const found = (await get(`/api/v1/search?q=${encodeURIComponent("Begivenheder uden gruppe")}`, viewer)).json()
        .data as { resultType: string; id: number }[];
      expect(found.filter((h) => h.resultType === "group").map((h) => h.id)).not.toContain(hostGroupId);
      expect((await get(`/api/v1/groups/${hostGroupId}`, viewer)).statusCode).toBe(404);
    }
    expect((await send("PUT", `/api/v1/groups/${hostGroupId}/membership`, stranger, {})).statusCode).toBe(404);
    await expect(
      admin`INSERT INTO memberships (user_id, group_id, status, role) VALUES (${stranger.id}, ${hostGroupId}, 'active', 'member')`,
    ).rejects.toThrow(/host group/);
  });
});
