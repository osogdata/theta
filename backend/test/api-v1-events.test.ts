import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { withData, type DataContext } from "../src/data/context.ts";
import { eventsRepo } from "../src/data/index.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createUser,
  uniq,
  type SeededGroup,
  type SeededUser,
  wireGroup,
} from "./factories.ts";
import { signIn } from "./groups-factories.ts";
import { seedEvent, seedEventComment, seedRsvp } from "./events-fixtures.ts";
import { backfillEventDescriptions } from "../tools/body-blocks/event-descriptions.ts";

/**
 * EVENTS AND RSVPs — spec §2.8 #66-#76
 *
 * What this file pins beyond "the routes work":
 *
 *  1. THE ACCESS MATRIX, per principal, on a domain whose RLS policy is WIDER
 *     than its predicate. `events_all` carries `OR app_is_staff()` where
 *     `app_can_see_group_content` deliberately does not, so the explicit
 *     `eventVisible(...)` in the repository is the only thing between a
 *     platform admin and a secret group's event. There is a staff principal
 *     here for exactly that, on every read.
 *
 *  2. THE THREE DIVERGENCES THIS DOMAIN SETTLED, in both directions:
 *       · capacity is ENFORCED (409), including the CONCURRENT last seat;
 *       · RSVPing requires MEMBERSHIP (403), and `can.rsvp` says so first;
 *       · a cover image must be OWNED and scope-compatible (422).
 *
 *  3. `can` CORRESPONDENCE IN BOTH DIRECTIONS (D11), per capability: true must
 *     mean the operation succeeds and false must mean it is refused. That
 *     includes `can.comment: false` on an event POST CARD, which is the
 *     honest reading of a reply endpoint that does not exist yet (E8).
 *
 *  4. THE MICROSECOND CURSOR. Two events are written three microseconds apart
 *     INSIDE ONE MILLISECOND, because that is the only shape that catches a
 *     keyset bound minted from a JavaScript `Date`.
 *
 *  5. THE REGRESSIONS THE PLUGIN SHIPPED: a private event inside a public
 *     group (E3), moving an event into a group you are not in (E4), and the
 *     discussion following its group when the set is replaced (E5).
 */

let app: FastifyInstance;

let creator: SeededUser;
let member: SeededUser;
let member2: SeededUser;
let groupAdmin: SeededUser;
let moderator: SeededUser;
let stranger: SeededUser;
let siteAdmin: SeededUser;

let publicG: SeededGroup;
let privateG: SeededGroup;
let secretG: SeededGroup;

const cookies: Record<string, string> = {};

const CLIENT = { "x-theta-client": "theta-test/1.0" };
const MISSING_ID = 987_654_321;

const strip = (body: string) => body.replace(/"requestId":"[^"]*"/, '"requestId":"*"');

const get = (url: string, user?: SeededUser) =>
  app.inject({
    method: "GET",
    url,
    ...(user ? { headers: { cookie: cookies[user.id]! } } : {}),
  });

const send = (
  method: "POST" | "PATCH" | "PUT" | "DELETE",
  url: string,
  user: SeededUser | null,
  payload?: Record<string, unknown>,
  options: { idempotencyKey?: string | null } = {},
) =>
  app.inject({
    method,
    url,
    headers: {
      ...CLIENT,
      ...(user ? { cookie: cookies[user.id]! } : {}),
      ...(options.idempotencyKey === null
        ? {}
        : { "idempotency-key": options.idempotencyKey ?? randomUUID() }),
    },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });

/** An upload row with a declared scope, so the cover check has something real. */
async function seedUpload(input: {
  userId: number | null;
  scopeType?: string;
  scopeId?: number | null;
}): Promise<number> {
  const name = uniq("cover");
  const rows = await admin<{ id: number }[]>`
    INSERT INTO uploads (user_id, sha1, original_filename, url, extension,
                         content_type, filesize, scope_type, scope_id)
    VALUES (${input.userId}, ${uniq("sha")}, ${`${name}.jpg`},
            ${`/uploads/${name}.jpg`}, 'jpg', 'image/jpeg', 1234,
            ${input.scopeType ?? "cover"}, ${input.scopeId ?? null})
    RETURNING id`;
  return Number(rows[0]!.id);
}

/**
 * An event with an EXACT `starts_at`, written as a literal.
 *
 * postgres.js serialises an interpolated string destined for `timestamptz`
 * through a `Date`, which is millisecond precision — so the microseconds this
 * file's cursor test is about would never reach the column. Same reasoning as
 * `seedFlag` in test/api-v1-moderation.test.ts.
 */
async function seedEventAt(input: {
  authorId: number;
  groupIds: number[];
  startsAt: string;
  title?: string;
}): Promise<number> {
  const rows = await admin<{ id: number }[]>`
    INSERT INTO events (author_id, title, starts_at)
    VALUES (${input.authorId}, ${input.title ?? uniq("praecis")},
            ${admin.unsafe(`timestamptz '${input.startsAt}'`)})
    RETURNING id`;
  const id = Number(rows[0]!.id);
  for (const groupId of input.groupIds) {
    await admin`INSERT INTO event_groups (event_id, group_id) VALUES (${id}, ${groupId})`;
  }
  return id;
}

beforeAll(async () => {
  app = await buildServer();
  await app.ready();

  creator = await createUser({ name: "Arrangoer" });
  member = await createUser({ name: "Medlem" });
  member2 = await createUser({ name: "Medlem To" });
  groupAdmin = await createUser({ name: "Gruppeadmin" });
  moderator = await createUser({ name: "Moderator" });
  stranger = await createUser({ name: "Fremmed" });
  siteAdmin = await createUser({ name: "Siteadmin", admin: true });

  publicG = await createGroup({ privacyLevel: "public_group", slug: uniq("aaben") });
  privateG = await createGroup({ privacyLevel: "private_group", slug: uniq("privat") });
  secretG = await createGroup({ privacyLevel: "secret_group", slug: uniq("hemmelig") });

  for (const [user, role] of [
    [creator, "member"],
    [member, "member"],
    [member2, "member"],
    [groupAdmin, "admin"],
    [moderator, "moderator"],
  ] as const) {
    await createMembership(user.id, publicG.id, { role });
  }
  await createMembership(creator.id, privateG.id, { role: "member" });
  await createMembership(member.id, privateG.id, { role: "member" });
  await createMembership(creator.id, secretG.id, { role: "admin" });

  for (const user of [
    creator,
    member,
    member2,
    groupAdmin,
    moderator,
    stranger,
    siteAdmin,
  ]) {
    cookies[user.id] = await signIn(user.id);
  }
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

// #66-68 — GET /events

describe("GET /api/v1/events", () => {
  it("lists upcoming events, cursor-paged, with no total anywhere", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });

    const res = await get("/api/v1/events", member);
    expect(res.statusCode).toBe(200);
    const body = res.json();

    expect(body.data.some((e: { id: number }) => e.id === ev.id)).toBe(true);
    expect(body.page).toMatchObject({ hasMore: expect.any(Boolean), limit: 20 });
    expect(body.page).toHaveProperty("nextCursor");
    // D4: never a total, on the collection or in meta.
    expect(body.page).not.toHaveProperty("total");
    expect(body.meta).not.toHaveProperty("total");
    // §1.10: events are not one of the nine pollable reads.
    expect(body.meta).not.toHaveProperty("state");
  });

  it("serves an anonymous caller exactly the public events (E6 + /events/public)", async () => {
    const open = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const priv = await seedEvent({
      authorId: creator.id,
      groupIds: [publicG.id],
      isPrivate: true,
    });
    const secret = await seedEvent({ authorId: creator.id, groupIds: [secretG.id] });

    const res = await get("/api/v1/events");
    expect(res.statusCode).toBe(200);
    const ids = res.json().data.map((e: { id: number }) => e.id);
    expect(ids).toContain(open.id);
    expect(ids).not.toContain(priv.id);
    expect(ids).not.toContain(secret.id);
  });

  it("hides a PRIVATE event inside a PUBLIC group from a non-member (E3)", async () => {
    const priv = await seedEvent({
      authorId: creator.id,
      groupIds: [publicG.id],
      isPrivate: true,
    });

    const asMember = await get(`/api/v1/events?group=${publicG.slug}`, member);
    expect(asMember.json().data.map((e: { id: number }) => e.id)).toContain(priv.id);

    const asStranger = await get(`/api/v1/events?group=${publicG.slug}`, stranger);
    expect(asStranger.statusCode).toBe(200);
    expect(asStranger.json().data.map((e: { id: number }) => e.id)).not.toContain(
      priv.id,
    );
  });

  it("does NOT hand a secret group's event to platform staff", async () => {
    /**
     * The `events_all` RLS policy carries `OR app_is_staff()`. If a read ever
     * loses its explicit `eventVisible(...)`, THIS is the assertion that goes
     * red — and nothing else would, because every other principal is refused
     * by the policy as well as by the predicate.
     */
    const secret = await seedEvent({ authorId: creator.id, groupIds: [secretG.id] });

    const list = await get("/api/v1/events", siteAdmin);
    expect(list.json().data.map((e: { id: number }) => e.id)).not.toContain(secret.id);

    const detail = await get(`/api/v1/events/${secret.id}`, siteAdmin);
    expect(detail.statusCode).toBe(404);
    const missing = await get(`/api/v1/events/${MISSING_ID}`, siteAdmin);
    expect(strip(detail.body)).toBe(strip(missing.body));
  });

  it("`?group=` 404s a group the caller may not read, and an unparseable ref", async () => {
    const denied = await get(`/api/v1/events?group=${privateG.slug}`, stranger);
    expect(denied.statusCode).toBe(404);

    const absent = await get("/api/v1/events?group=ikke-en-gruppe-der-findes", stranger);
    expect(absent.statusCode).toBe(404);
    // Byte-identical: a group you may not see and a group that is not there.
    expect(strip(denied.body)).toBe(strip(absent.body));

    // …and it works for a member, by slug AND by id (D8).
    const bySlug = await get(`/api/v1/events?group=${privateG.slug}`, member);
    const byId = await get(`/api/v1/events?group=${privateG.id}`, member);
    expect(bySlug.statusCode).toBe(200);
    expect(byId.statusCode).toBe(200);
  });

  it("`?from=&to=` replaces ?year=&month=, and a week window works", async () => {
    const group = await createGroup({ privacyLevel: "public_group", slug: uniq("kal") });
    await createMembership(member.id, group.id, {});

    const inside = await seedEvent({
      authorId: member.id,
      groupIds: [group.id],
      startsAt: new Date("2031-03-12T10:00:00Z"),
    });
    const outside = await seedEvent({
      authorId: member.id,
      groupIds: [group.id],
      startsAt: new Date("2031-04-12T10:00:00Z"),
    });

    const week = await get(
      `/api/v1/events?group=${group.slug}` +
        "&from=2031-03-09T00:00:00Z&to=2031-03-16T00:00:00Z",
      member,
    );
    expect(week.statusCode).toBe(200);
    const ids = week.json().data.map((e: { id: number }) => e.id);
    expect(ids).toEqual([inside.id]);
    expect(ids).not.toContain(outside.id);
  });

  it("`?past=true` walks backwards, and composes with a window", async () => {
    const group = await createGroup({ privacyLevel: "public_group", slug: uniq("fortid") });
    await createMembership(member.id, group.id, {});

    const older = await seedEvent({
      authorId: member.id,
      groupIds: [group.id],
      startsAt: new Date("2020-01-01T10:00:00Z"),
    });
    const newer = await seedEvent({
      authorId: member.id,
      groupIds: [group.id],
      startsAt: new Date("2021-01-01T10:00:00Z"),
    });

    const past = await get(`/api/v1/events?group=${group.slug}&past=true`, member);
    expect(past.json().data.map((e: { id: number }) => e.id)).toEqual([
      newer.id,
      older.id,
    ]);

    // The default direction is forwards, and past events are not in it.
    const upcoming = await get(`/api/v1/events?group=${group.slug}`, member);
    expect(upcoming.json().data).toEqual([]);

    // past + a window: that window, newest first.
    const windowed = await get(
      `/api/v1/events?group=${group.slug}&past=true` +
        "&from=2019-01-01T00:00:00Z&to=2022-01-01T00:00:00Z",
      member,
    );
    expect(windowed.json().data.map((e: { id: number }) => e.id)).toEqual([
      newer.id,
      older.id,
    ]);
  });

  it("refuses an unknown parameter and an inverted window", async () => {
    const unknown = await get("/api/v1/events?pastt=true", member);
    expect(unknown.statusCode).toBe(400);

    const inverted = await get(
      "/api/v1/events?from=2031-03-16T00:00:00Z&to=2031-03-09T00:00:00Z",
      member,
    );
    expect(inverted.statusCode).toBe(422);
    expect(inverted.json().error.fields[0].path).toBe("to");
  });

  it("pages on MICROSECONDS, and a cursor from another filter is a 400", async () => {
    const group = await createGroup({ privacyLevel: "public_group", slug: uniq("mikro") });
    await createMembership(member.id, group.id, {});

    // Three microseconds apart, inside one millisecond: a keyset bound minted
    // from a JavaScript Date truncates to `…123Z` and drops the later rows.
    const a = await seedEventAt({
      authorId: member.id,
      groupIds: [group.id],
      startsAt: "2031-06-01 10:00:00.123400+00",
    });
    const b = await seedEventAt({
      authorId: member.id,
      groupIds: [group.id],
      startsAt: "2031-06-01 10:00:00.123700+00",
    });

    const first = await get(`/api/v1/events?group=${group.slug}&limit=1`, member);
    expect(first.json().data.map((e: { id: number }) => e.id)).toEqual([a]);
    expect(first.json().page.hasMore).toBe(true);

    const cursor = first.json().page.nextCursor as string;
    const second = await get(
      `/api/v1/events?group=${group.slug}&limit=1&cursor=${encodeURIComponent(cursor)}`,
      member,
    );
    expect(second.json().data.map((e: { id: number }) => e.id)).toEqual([b]);

    // §1.3: the same cursor against a different filter set is a 400, not a
    // subtly wrong page. `past` is in the fingerprint, so flipping it is one.
    const mismatch = await get(
      `/api/v1/events?group=${group.slug}&limit=1&past=true&cursor=${encodeURIComponent(cursor)}`,
      member,
    );
    expect(mismatch.statusCode).toBe(400);
    expect(mismatch.json().error.code).toBe("cursorMismatch");
  });

  it("`?attending=me` keeps the events the caller answered going or interested to, and the ones they created", async () => {
    const group = await createGroup({ privacyLevel: "public_group", slug: uniq("svar") });
    await createMembership(member.id, group.id, {});
    await createMembership(member2.id, group.id, {});

    // Created by somebody else: only an answer puts them in the list.
    const seed = () => seedEvent({ authorId: member2.id, groupIds: [group.id] });
    const going = await seed();
    const interested = await seed();
    const notGoing = await seed();
    const unanswered = await seed();
    const someoneElses = await seed();
    await seedRsvp(going.id, member.id, "going");
    await seedRsvp(interested.id, member.id, "interested");
    await seedRsvp(notGoing.id, member.id, "not_going");
    await seedRsvp(someoneElses.id, member2.id, "going");
    // Created by the caller: in the list unanswered, out once declined.
    const hosted = await seedEvent({ authorId: member.id, groupIds: [group.id] });
    const hostedDeclined = await seedEvent({ authorId: member.id, groupIds: [group.id] });
    await seedRsvp(hostedDeclined.id, member.id, "not_going");

    const ids = async (path: string, as?: SeededUser) =>
      (await get(path, as)).json().data.map((e: { id: number }) => e.id) as number[];

    const mine = await ids(`/api/v1/events?group=${group.slug}&attending=me`, member);
    expect([...mine].sort()).toEqual([going.id, interested.id, hosted.id].sort());
    expect(mine).not.toContain(notGoing.id);
    expect(mine).not.toContain(unanswered.id);
    expect(mine).not.toContain(someoneElses.id);
    expect(mine).not.toContain(hostedDeclined.id);

    // Anonymous: an empty page, as `GET /groups?member=me` gives.
    const anonymous = await get(`/api/v1/events?group=${group.slug}&attending=me`);
    expect(anonymous.statusCode).toBe(200);
    expect(anonymous.json().data).toEqual([]);

    // The filter is in the cursor fingerprint (§1.3).
    const first = await get(`/api/v1/events?group=${group.slug}&attending=me&limit=1`, member);
    const cursor = first.json().page.nextCursor as string;
    const mismatch = await get(
      `/api/v1/events?group=${group.slug}&limit=1&cursor=${encodeURIComponent(cursor)}`,
      member,
    );
    expect(mismatch.json().error.code).toBe("cursorMismatch");
  });

  it("`?attending=me` does not outlive the right to see the event", async () => {
    const group = await createGroup({ privacyLevel: "private_group", slug: uniq("forladt") });
    await createMembership(creator.id, group.id, {});
    const ev = await seedEvent({ authorId: creator.id, groupIds: [group.id], isPrivate: true });
    // An answer from somebody who is not (or no longer) a member.
    await seedRsvp(ev.id, stranger.id, "going");

    const res = await get("/api/v1/events?attending=me&limit=100", stranger);
    expect(res.json().data.map((e: { id: number }) => e.id)).not.toContain(ev.id);
  });
});

// #69 — GET /events/{id}

describe("GET /api/v1/events/{id}", () => {
  it("carries rsvpSummary, myRsvp, goingAvatars, groups, commentCount and can", async () => {
    const ev = await seedEvent({
      authorId: creator.id,
      groupIds: [publicG.id],
      capacity: 10,
    });
    await seedRsvp(ev.id, member.id, "going");
    await seedRsvp(ev.id, member2.id, "interested");
    await seedRsvp(ev.id, moderator.id, "not_going");
    await seedEventComment({
      eventId: ev.id,
      groupId: publicG.id,
      authorId: creator.id,
      body: "Vi ses",
    });

    const res = await get(`/api/v1/events/${ev.id}`, member);
    expect(res.statusCode).toBe(200);
    const { data } = res.json();

    expect(data.id).toBe(ev.id);
    expect(data.rsvpSummary).toEqual({
      goingCount: 1,
      // Quirk E2: the third answer is real and is counted.
      interestedCount: 1,
      notGoingCount: 1,
    });
    expect(data.myRsvp).toBe("going");
    expect(data.commentCount).toBe(1);
    expect(data.groups).toEqual([
      wireGroup(publicG),
    ]);
    expect(data.goingAvatars).toHaveLength(1);
    expect(data.goingAvatars[0].id).toBe(member.id);
    // O-21: every person is {id, name, avatar} and carries no username.
    expect(data.goingAvatars[0]).not.toHaveProperty("username");
    expect(data.createdBy).not.toHaveProperty("username");
    expect(data.createdBy.id).toBe(creator.id);
    // `is_creator` is gone; `can` answers the question it was a proxy for.
    expect(data).not.toHaveProperty("isCreator");
    expect(data).not.toHaveProperty("topicId");
    expect(data.can).toEqual({
      edit: false,
      delete: false,
      manageEditors: false,
      rsvp: true,
      rsvpGoing: true,
      comment: true,
      commentWithAttachment: true,
      readDiscussion: true,
      requestAttendance: false,
      manageAttendance: false,
      removeAttendees: false,
    });
  });

  it("a soft-deleted event is a 404 byte-identical to one that never existed (E7)", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    await seedRsvp(ev.id, member.id, "going");

    expect((await send("DELETE", `/api/v1/events/${ev.id}`, creator)).statusCode).toBe(204);

    const deleted = await get(`/api/v1/events/${ev.id}`, member);
    const missing = await get(`/api/v1/events/${MISSING_ID}`, member);
    expect(deleted.statusCode).toBe(404);
    expect(strip(deleted.body)).toBe(strip(missing.body));

    // The RSVPs are RETAINED — the plugin's destroy! cascaded them.
    const rows = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM event_rsvps WHERE event_id = ${ev.id}`;
    expect(rows[0]!.n).toBe(1);
  });

  it("a private event is a 404 for a non-member, identical to a missing one", async () => {
    const priv = await seedEvent({
      authorId: creator.id,
      groupIds: [publicG.id],
      isPrivate: true,
    });

    const denied = await get(`/api/v1/events/${priv.id}`, stranger);
    const missing = await get(`/api/v1/events/${MISSING_ID}`, stranger);
    expect(denied.statusCode).toBe(404);
    expect(strip(denied.body)).toBe(strip(missing.body));

    const anon = await get(`/api/v1/events/${priv.id}`);
    expect(anon.statusCode).toBe(404);
  });

  /**
   * FLIPPED ON PURPOSE BY OSO-932. It asserted the stranger saw only the
   * public host. A Skjult group is hidden from listings, search and
   * suggestions ONLY; a host chip on an event is a link its hosts published by
   * co-hosting, so it is named exactly as a PRIVATE co-host is — and the page
   * it links to is the shell, never the posts.
   */
  it("names a SKJULT co-hosting group to a stranger, like a private one", async () => {
    const ev = await seedEvent({
      authorId: creator.id,
      groupIds: [publicG.id, secretG.id],
    });

    for (const viewer of [stranger, creator]) {
      const res = await get(`/api/v1/events/${ev.id}`, viewer);
      expect(res.statusCode).toBe(200);
      expect(res.json().data.groups.map((g: { id: number }) => g.id).sort()).toEqual(
        [publicG.id, secretG.id].sort(),
      );
    }
  });

  it("`can` matches the routes for every principal, in both directions", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });

    const can = async (user: SeededUser) =>
      (await get(`/api/v1/events/${ev.id}`, user)).json().data.can;

    // The creator edits and deletes.
    expect(await can(creator)).toMatchObject({ edit: true, delete: true });
    // A group ADMIN does too — the old `is_creator` boolean never said so.
    expect(await can(groupAdmin)).toMatchObject({ edit: true, delete: true });
    // A MODERATOR does not: an event spans groups (the plugin's rule, kept).
    expect(await can(moderator)).toMatchObject({ edit: false, delete: false });
    /**
     * Platform staff hold NO role here, so they get nothing (OSO-517): not
     * `edit`/`delete` — a site admin is an ordinary user in a group they were
     * never given a role in — and not `rsvp`/`comment`, which are
     * participation and were never theirs (ruling 3, no ambient superuser).
     */
    expect(await can(siteAdmin)).toEqual({
      edit: false,
      delete: false,
      manageEditors: false,
      rsvp: false,
      rsvpGoing: false,
      comment: false,
      commentWithAttachment: false,
      // A public group's event: its discussion is the world's to read.
      readDiscussion: true,
      requestAttendance: false,
      manageAttendance: false,
      removeAttendees: false,
    });
    expect(
      (await send("PUT", `/api/v1/events/${ev.id}/rsvp`, siteAdmin, {
        status: "going",
      })).statusCode,
    ).toBe(403);
    // A signed-in non-member may neither RSVP nor comment.
    expect(await can(stranger)).toEqual({
      edit: false,
      delete: false,
      manageEditors: false,
      rsvp: false,
      rsvpGoing: false,
      comment: false,
      commentWithAttachment: false,
      // A public group's event: its discussion is the world's to read.
      readDiscussion: true,
      requestAttendance: false,
      manageAttendance: false,
      removeAttendees: false,
    });

    // …and the ROUTES agree, which is the half a `can` block cannot prove.
    expect(
      (await send("PATCH", `/api/v1/events/${ev.id}`, moderator, { title: "Nej" }))
        .statusCode,
    ).toBe(403);
    expect(
      (await send("PATCH", `/api/v1/events/${ev.id}`, groupAdmin, { title: "Ja" }))
        .statusCode,
    ).toBe(200);
    expect(
      (await send("PUT", `/api/v1/events/${ev.id}/rsvp`, stranger, { status: "going" }))
        .statusCode,
    ).toBe(403);
    expect(
      (await send("PUT", `/api/v1/events/${ev.id}/rsvp`, member, { status: "going" }))
        .statusCode,
    ).toBe(200);
  });

  /**
   * THE AVATAR ROW IS A LIST OF PEOPLE, SO IT IS LOGIN-ONLY — OSO-695.
   *
   * The event itself stays public (a pasted link must work), and so do the
   * COUNTS; the faces are the attendee sheet's first page and follow its rule.
   * Empty rather than absent, so the shape a card renders from is the same
   * signed in or out.
   */
  it("gives an anonymous caller the counts and NO goingAvatars, on the detail and the list", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    await seedRsvp(ev.id, member.id, "going");

    const detail = await get(`/api/v1/events/${ev.id}`);
    expect(detail.statusCode).toBe(200);
    expect(detail.json().data.rsvpSummary.goingCount).toBe(1);
    expect(detail.json().data.goingAvatars).toEqual([]);

    const list = await get(`/api/v1/events?group=${publicG.slug}`);
    const row = list.json().data.find((e: { id: number }) => e.id === ev.id);
    expect(row.rsvpSummary.goingCount).toBe(1);
    expect(row.goingAvatars).toEqual([]);

    // A signed-in stranger — not a member of the hosting group — still sees
    // them: signing in is the line, the same one the attendee sheet draws.
    const asStranger = await get(`/api/v1/events/${ev.id}`, stranger);
    expect(asStranger.json().data.goingAvatars.map((a: { id: number }) => a.id)).toEqual([
      member.id,
    ]);
  });

  it("anonymous gets can:false everywhere and myRsvp null", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const res = await get(`/api/v1/events/${ev.id}`);
    expect(res.json().data.myRsvp).toBeNull();
    expect(res.json().data.can).toEqual({
      edit: false,
      delete: false,
      manageEditors: false,
      rsvp: false,
      rsvpGoing: false,
      comment: false,
      commentWithAttachment: false,
      // A public group's event: its discussion is the world's to read.
      readDiscussion: true,
      requestAttendance: false,
      manageAttendance: false,
      removeAttendees: false,
    });
  });
});

// #70 — POST /events

describe("POST /api/v1/events", () => {
  /** OSO-2331: rendered when written, so capped where written, as a post's body is. */
  it("caps the description and the discussion's posts at 100,000 characters", async () => {
    const long = "a".repeat(100_001);
    const base = { title: "Lang", startsAt: "2031-09-01T17:00:00Z", groupIds: [publicG.id] };
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const field = (res: Awaited<ReturnType<typeof send>>) => res.json().error.fields[0];
    for (const res of [
      await send("POST", "/api/v1/events", creator, { ...base, description: long }),
      await send("PATCH", `/api/v1/events/${ev.id}`, creator, { description: long }),
    ]) {
      expect(res.statusCode).toBe(422);
      expect(field(res)).toMatchObject({
        path: "description",
        message: "Beskrivelsen kan højst være 100.000 tegn.",
      });
    }
    const post = await send("POST", `/api/v1/events/${ev.id}/posts`, member, { bodyMarkdown: long });
    expect(post.statusCode).toBe(422);
    expect(field(post)).toMatchObject({ path: "bodyMarkdown", message: "Teksten kan højst være 100.000 tegn." });
    expect(
      (await send("PATCH", `/api/v1/events/${ev.id}`, creator, { description: "a".repeat(100_000) })).statusCode,
    ).toBe(200);
  });

  it("makes a bare host in Link til sted a web address, and refuses any other scheme", async () => {
    const base = { title: "Albumklub", startsAt: "2031-09-01T17:00:00Z", groupIds: [publicG.id] };
    // A bare host in an `href` was a path on Theta: /begivenheder/albumklubben.dk.
    const res = await send("POST", "/api/v1/events", creator, { ...base, locationUrl: " albumklubben.dk " });
    expect(res.statusCode).toBe(201);
    const { data } = res.json();
    expect(data.locationUrl).toBe("https://albumklubben.dk/");

    const patch = (locationUrl: string) => send("PATCH", `/api/v1/events/${data.id}`, creator, { locationUrl });
    expect((await patch("localhost:8080/kort")).json().data.locationUrl).toBe("https://localhost:8080/kort");
    expect((await patch("HTTP://maps.example/x")).json().data.locationUrl).toBe("http://maps.example/x");
    // A maps search as copied: the spaces the browser used to encode are stored encoded.
    expect((await patch("https://www.google.com/maps/search/Thoravej 29")).json().data.locationUrl).toBe(
      "https://www.google.com/maps/search/Thoravej%2029",
    );
    for (const bad of ["javascript:alert(1)", "mailto:a@b.dk", "https://", "kontakt@albumklubben.dk", "geo:55.6,12.5"]) {
      const refused = await patch(bad);
      expect(refused.statusCode, bad).toBe(422);
      expect(refused.json().error.fields[0].path).toBe("locationUrl");
    }
    expect((await patch("  ")).json().data.locationUrl).toBeNull();
  });

  it("creates an event, answers 201 with a Location, and replays a key", async () => {
    const key = randomUUID();
    const payload = {
      title: "Fællesspisning",
      description: "Tag en ret med",
      location: "Huset",
      locationUrl: null,
      startsAt: "2031-09-01T17:00:00Z",
      endsAt: "2031-09-01T20:00:00Z",
      capacity: 25,
      isPrivate: false,
      groupIds: [publicG.id],
    };

    const res = await send("POST", "/api/v1/events", creator, payload, {
      idempotencyKey: key,
    });
    expect(res.statusCode).toBe(201);
    const { data } = res.json();
    expect(res.headers.location).toBe(`/api/v1/events/${data.id}`);
    expect(data.title).toBe("Fællesspisning");
    expect(data.capacity).toBe(25);
    expect(data.startsAt).toBe("2031-09-01T17:00:00.000Z");
    expect(data.can).toMatchObject({ edit: true, delete: true, rsvp: true });
    expect(data.rsvpSummary).toEqual({
      goingCount: 0,
      interestedCount: 0,
      notGoingCount: 0,
    });

    const replay = await send("POST", "/api/v1/events", creator, payload, {
      idempotencyKey: key,
    });
    expect(replay.statusCode).toBe(201);
    expect(replay.json().meta.idempotentReplay).toBe(true);
    expect(replay.json().data.id).toBe(data.id);

    const rows = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM events WHERE title = 'Fællesspisning'`;
    expect(rows[0]!.n).toBe(1);
  });

  it("renders the description once, at write time: bold, italic and underline", async () => {
    const description = "**fed** *kursiv* <ins>understreget</ins>";
    const created = await send(
      "POST",
      "/api/v1/events",
      creator,
      { title: "Med formatering", description, startsAt: "2031-09-01T17:00:00Z", groupIds: [publicG.id] },
      { idempotencyKey: randomUUID() },
    );
    expect(created.statusCode).toBe(201);
    const { data } = created.json();
    // The source is stored as typed; the HTML is what the page draws.
    expect(data.description).toBe(description);
    expect(data.descriptionHtml).toContain("<strong>fed</strong>");
    expect(data.descriptionHtml).toContain("<em>kursiv</em>");
    expect(data.descriptionHtml).toContain("<ins>understreget</ins>");
    // …and the same parse as blocks, for the native app (OSO-838).
    const text = (t: string) => ({ type: "text", text: t });
    expect(data.descriptionBlocks).toEqual([
      {
        type: "paragraph",
        content: [
          { type: "strong", content: [text("fed")] },
          text(" "),
          { type: "em", content: [text("kursiv")] },
          text(" "),
          { type: "underline", content: [text("understreget")] },
        ],
      },
    ]);

    // An edit re-renders both; clearing the description clears them with it.
    const edited = await send("PATCH", `/api/v1/events/${data.id}`, creator, {
      description: "kun **fed**",
    });
    expect(edited.json().data.descriptionHtml).toContain("<strong>fed</strong>");
    expect(edited.json().data.descriptionHtml).not.toContain("<em>");
    expect(edited.json().data.descriptionBlocks).toEqual([
      { type: "paragraph", content: [text("kun "), { type: "strong", content: [text("fed")] }] },
    ]);

    const cleared = await send("PATCH", `/api/v1/events/${data.id}`, creator, {
      description: null,
    });
    expect(cleared.json().data.descriptionHtml).toBeNull();
    expect(cleared.json().data.descriptionBlocks).toBeNull();
  });

  it("turns a mention in the description into a link", async () => {
    const description = `hej @[${member.id}]`;
    const created = await send(
      "POST",
      "/api/v1/events",
      creator,
      { title: "Med omtale", description, startsAt: "2031-09-01T17:00:00Z", groupIds: [publicG.id] },
      { idempotencyKey: randomUUID() },
    );
    expect(created.statusCode).toBe(201);
    const { data } = created.json();
    expect(data.description).toBe(description);
    expect(data.descriptionHtml).toMatch(/<a [^>]*class="mention"[^>]*>@Medlem<\/a>/);
    expect(data.descriptionBlocks).toEqual([
      {
        type: "paragraph",
        content: [
          { type: "text", text: "hej " },
          { type: "mention", userId: member.id, name: "Medlem" },
        ],
      },
    ]);

    // The backfill (OSO-838) rebuilds the same blocks for an event written
    // before the column, mention included, and a second pass writes nothing.
    await admin`UPDATE events SET description_blocks = NULL WHERE id = ${data.id}`;
    expect((await backfillEventDescriptions(admin)).written).toBeGreaterThan(0);
    const [row] = await admin<{ blocks: unknown }[]>`
      SELECT description_blocks AS blocks FROM events WHERE id = ${data.id}`;
    expect(row!.blocks).toEqual(data.descriptionBlocks);
    expect((await backfillEventDescriptions(admin)).written).toBe(0);
  });

  it("backfill renders a description saved before description_html existed (OSO-841)", async () => {
    const created = await send(
      "POST",
      "/api/v1/events",
      creator,
      { title: "Gammel", description: `**hej** @[${member.id}]`, startsAt: "2031-09-01T17:00:00Z", groupIds: [publicG.id] },
      { idempotencyKey: randomUUID() },
    );
    const { data } = created.json();
    // The pre-0058 shape: a description, and nothing rendered from it.
    await admin`UPDATE events SET description_html = NULL, description_blocks = NULL WHERE id = ${data.id}`;

    expect((await backfillEventDescriptions(admin)).written).toBeGreaterThan(0);
    const [row] = await admin<{ html: string; blocks: unknown }[]>`
      SELECT description_html AS html, description_blocks AS blocks FROM events WHERE id = ${data.id}`;
    expect(row!.html).toBe(data.descriptionHtml);
    expect(row!.blocks).toEqual(data.descriptionBlocks);
    expect((await backfillEventDescriptions(admin)).written).toBe(0);
  });

  it("backfill clears blocks that no longer say what the stored HTML says (OSO-838)", async () => {
    const make = async () =>
      (
        await send(
          "POST",
          "/api/v1/events",
          creator,
          { title: "Blokke", description: "**gammel** tekst", startsAt: "2031-09-01T17:00:00Z", groupIds: [publicG.id] },
          { idempotencyKey: randomUUID() },
        )
      ).json().data.id as number;
    // What the previous build leaves during a rolling deploy: a cleared
    // description, and HTML the blocks do not describe.
    const cleared = await make();
    const rewritten = await make();
    await admin`UPDATE events SET description = NULL, description_html = NULL WHERE id = ${cleared}`;
    await admin`UPDATE events SET description_html = '<p>helt andet</p>' WHERE id = ${rewritten}`;

    await backfillEventDescriptions(admin);
    const rows = await admin<{ blocks: unknown }[]>`
      SELECT description_blocks AS blocks FROM events WHERE id IN (${cleared}, ${rewritten})`;
    expect(rows.map((r) => r.blocks)).toEqual([null, null]);
  });

  it("requires an Idempotency-Key (D13 names `event`)", async () => {
    const res = await send(
      "POST",
      "/api/v1/events",
      creator,
      { title: "Uden noegle", startsAt: "2031-09-01T17:00:00Z", groupIds: [publicG.id] },
      { idempotencyKey: null },
    );
    expect(res.statusCode).toBe(400);
  });

  it("requires an active membership in EVERY named group", async () => {
    const notMine = await send("POST", "/api/v1/events", member, {
      title: "I en gruppe jeg ikke er i",
      startsAt: "2031-09-01T17:00:00Z",
      groupIds: [publicG.id, secretG.id],
    });
    /**
     * FLIPPED ON PURPOSE BY OSO-932: this was a 422 "does not exist". A
     * Skjult group's shell opens by its id like a private group's, so naming
     * it is a group they can see and are not in — the 403 below — and the
     * answer still does not say WHICH id failed.
     */
    expect(notMine.statusCode).toBe(403);
    expect(notMine.json().error.code).toBe("membershipRequired");
    /**
     * The id is not named — and the `requestId` is stripped first, because it
     * is a random base62 string that WILL contain the group's digits sooner or
     * later. This assertion flaked exactly that way before the strip.
     */
    expect(strip(notMine.body)).not.toContain(String(secretG.id));

    // A group that does not exist is still the 422.
    const missing = await send("POST", "/api/v1/events", member, {
      title: "I en gruppe der ikke findes",
      startsAt: "2031-09-01T17:00:00Z",
      groupIds: [publicG.id, 999_999_999],
    });
    expect(missing.statusCode).toBe(422);
    expect(missing.json().error.fields[0].path).toBe("groupIds");

    // A group they CAN see and are not in: 403, not 422.
    const seen = await send("POST", "/api/v1/events", stranger, {
      title: "Ikke medlem",
      startsAt: "2031-09-01T17:00:00Z",
      groupIds: [publicG.id],
    });
    expect(seen.statusCode).toBe(403);
    expect(seen.json().error.code).toBe("membershipRequired");
  });

  it("401s an anonymous caller and 400s an unknown body field", async () => {
    const anon = await send("POST", "/api/v1/events", null, {
      title: "Anonym",
      startsAt: "2031-09-01T17:00:00Z",
      groupIds: [publicG.id],
    });
    expect(anon.statusCode).toBe(401);

    const unknown = await send("POST", "/api/v1/events", creator, {
      title: "Gammel klient",
      starts_at: "2031-09-01T17:00:00Z",
      startsAt: "2031-09-01T17:00:00Z",
      groupIds: [publicG.id],
    });
    expect(unknown.statusCode).toBeGreaterThanOrEqual(400);
    expect(unknown.statusCode).toBeLessThan(500);
  });

  it("takes a cover the caller owns and scoped to one of the groups (E12 settled)", async () => {
    const mine = await seedUpload({ userId: creator.id, scopeId: publicG.id });
    const ok = await send("POST", "/api/v1/events", creator, {
      title: "Med forside",
      startsAt: "2031-09-02T17:00:00Z",
      coverUploadId: mine,
      groupIds: [publicG.id],
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().data.coverUploadId).toBe(mine);
    expect(ok.json().data.coverUrl).toContain("/media/");

    // SOMEBODY ELSE'S upload. The old comment said ownership was not
    // required; the SQL always required it. v1 says it out loud.
    const theirs = await seedUpload({ userId: member.id, scopeId: publicG.id });
    const notOwned = await send("POST", "/api/v1/events", creator, {
      title: "Andens fil",
      startsAt: "2031-09-02T17:00:00Z",
      coverUploadId: theirs,
      groupIds: [publicG.id],
    });
    expect(notOwned.statusCode).toBe(422);
    expect(notOwned.json().error.code).toBe("attachmentNotOwned");
    expect(notOwned.json().error.fields[0].path).toBe("coverUploadId");

    // Owned, but minted for ANOTHER group's cover: §1.11's scope arm.
    const elsewhere = await seedUpload({ userId: creator.id, scopeId: secretG.id });
    const wrongScope = await send("POST", "/api/v1/events", creator, {
      title: "Forkert scope",
      startsAt: "2031-09-02T17:00:00Z",
      coverUploadId: elsewhere,
      groupIds: [publicG.id],
    });
    expect(wrongScope.statusCode).toBe(422);
    // …and the two refusals are the SAME answer, so this is not an oracle.
    expect(wrongScope.json().error.fields[0].message).toBe(
      notOwned.json().error.fields[0].message,
    );

    // A `legacy` row — every migrated upload — still works.
    const legacy = await seedUpload({
      userId: creator.id,
      scopeType: "legacy",
      scopeId: null,
    });
    const migrated = await send("POST", "/api/v1/events", creator, {
      title: "Gammel fil",
      startsAt: "2031-09-02T17:00:00Z",
      coverUploadId: legacy,
      groupIds: [publicG.id],
    });
    expect(migrated.statusCode).toBe(201);
  });
});

// `isPubliclyVisible` — OSO-394

describe("Event.isPubliclyVisible", () => {
  /**
   * Would a link to this event work in a stranger's hands.
   *
   * The share button on the event page reads this to decide whether to warn
   * that only members can open the link, and the "Offentlig" badge reads it
   * instead of `isPrivate`. It is `eventVisible(..., anonymous)` — the same
   * predicate `GET /events` applies to a signed-out caller — so the assertions
   * below pin it against that route rather than against a restatement of it.
   *
   * IT IS A PROPERTY OF THE EVENT, NOT OF THE VIEWER: the value is identical
   * for the member, the creator and the stranger, which is why it does not sit
   * under `can`.
   */
  const visibilityOf = async (id: number, user?: SeededUser) =>
    (await get(`/api/v1/events/${id}`, user)).json().data.isPubliclyVisible;

  it("is true for a non-private event in a public group, for every viewer", async () => {
    const open = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });

    expect(await visibilityOf(open.id, member)).toBe(true);
    expect(await visibilityOf(open.id, creator)).toBe(true);
    // And the claim is honest: the anonymous read it promises really works.
    expect(await visibilityOf(open.id)).toBe(true);
  });

  it("is false for a private event, even to the members who can see it", async () => {
    const priv = await seedEvent({
      authorId: creator.id,
      groupIds: [publicG.id],
      isPrivate: true,
    });

    expect(await visibilityOf(priv.id, member)).toBe(false);
    expect((await get(`/api/v1/events/${priv.id}`)).statusCode).toBe(404);
  });

  /**
   * THE CASE `isPrivate` GETS WRONG, and the whole reason this is a field
   * rather than a derivation on the client. The event is not private; it is
   * hosted only in a PRIVATE group, so `eventVisible` refuses an anonymous
   * caller through the group arm. A page that read `!isPrivate` would print
   * "Offentlig" over a link that 404s for everyone it is sent to.
   */
  it("is false for a non-private event hosted only in a private group", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [privateG.id] });

    const detail = await get(`/api/v1/events/${ev.id}`, member);
    expect(detail.statusCode).toBe(200);
    expect(detail.json().data.isPrivate).toBe(false);
    expect(detail.json().data.isPubliclyVisible).toBe(false);
    // The predicate it claims to be: signed out, this event does not exist.
    expect((await get(`/api/v1/events/${ev.id}`)).statusCode).toBe(404);
  });

  it("says the same thing on the LIST as on the detail page", async () => {
    // `Event` is one document (serialize.ts), so the fifth batched read runs
    // for a collection too — a card that omitted it would be a second shape.
    //
    // A WINDOW OF ITS OWN, not the default page. `seedEvent` puts every event
    // it is not told otherwise at `now + 7 days`, so an undated
    // `GET /api/v1/events` orders two dozen of this file's fixtures by id
    // under `DEFAULT_LIMIT = 20` and these two sit on the page boundary —
    // adding a `seedEvent` anywhere ABOVE would push them off it and fail this
    // test for a reason that has nothing to do with `isPubliclyVisible`.
    const startsAt = new Date("2034-06-15T10:00:00Z");
    const open = await seedEvent({
      authorId: creator.id,
      groupIds: [publicG.id],
      startsAt,
    });
    const closed = await seedEvent({
      authorId: creator.id,
      groupIds: [privateG.id],
      startsAt,
    });

    const list = await get(
      "/api/v1/events?from=2034-06-14T00:00:00Z&to=2034-06-16T00:00:00Z",
      member,
    );
    const rows: { id: number; isPubliclyVisible: boolean }[] = list.json().data;
    expect(rows.map((e) => e.id).sort()).toEqual([open.id, closed.id].sort());
    expect(rows.find((e) => e.id === open.id)?.isPubliclyVisible).toBe(true);
    expect(rows.find((e) => e.id === closed.id)?.isPubliclyVisible).toBe(false);
  });
});

// OSO-728 — a mention in the description tells the person named

describe("a mention in an event description", () => {
  const EVENT_MENTION = 1023;
  const EVENT_CREATED = 1007;

  /** Who has a `type` row about this event, in id order. */
  const told = async (type: number, eventId: number) =>
    (
      await admin<{ user_id: number }[]>`
        SELECT user_id FROM notifications
         WHERE notification_type = ${type}
           AND (data->>'event_id')::bigint = ${eventId}
         ORDER BY user_id`
    ).map((r) => Number(r.user_id));

  const create = (description: string) =>
    send(
      "POST",
      "/api/v1/events",
      creator,
      { title: "Sommerfest", description, startsAt: "2031-09-01T17:00:00Z", groupIds: [publicG.id] },
      { idempotencyKey: randomUUID() },
    );

  it("tells a member who is named — not the author, and not a non-member", async () => {
    const res = await create(`hej @[${member.id}] @[${creator.id}] @[${stranger.id}]`);
    expect(res.statusCode).toBe(201);
    const id = res.json().data.id as number;

    // Only the member. The author does not need telling, and the stranger is
    // not in a group the event is in, so an excerpt of it must not reach them.
    expect(await told(EVENT_MENTION, id)).toEqual([member.id]);
    // No ordinary "new event" row: the member never asked for new events,
    // and the 🔔 list shows only what is pushed (drizzle/0095).
    expect(await told(EVENT_CREATED, id)).not.toContain(member.id);
  });

  it("on an edit tells only the person ADDED, and never twice", async () => {
    const created = await create(`hej @[${member.id}]`);
    const id = created.json().data.id as number;
    expect(await told(EVENT_MENTION, id)).toEqual([member.id]);

    const added = await send("PATCH", `/api/v1/events/${id}`, creator, {
      description: `hej @[${member.id}] og @[${member2.id}]`,
    });
    expect(added.statusCode).toBe(200);
    // member2 is new; member is not told again.
    expect(await told(EVENT_MENTION, id)).toEqual([member.id, member2.id].sort((a, b) => a - b));

    // A fixed comma names the same people: nobody is told.
    const before = (await told(EVENT_MENTION, id)).length;
    await send("PATCH", `/api/v1/events/${id}`, creator, {
      description: `Hej, @[${member.id}] og @[${member2.id}]`,
    });
    expect((await told(EVENT_MENTION, id)).length).toBe(before);
  });

  it("reads as a sentence in the bell and links to the event", async () => {
    const created = await create(`kom @[${member.id}]`);
    const id = created.json().data.id as number;

    const bell = await app.inject({
      method: "GET",
      url: "/api/v1/notifications",
      headers: { ...CLIENT, cookie: cookies[member.id]! },
    });
    const row = bell
      .json()
      .data.find((n: { notificationType: string; href: string }) => n.notificationType === "event_mention");
    expect(row.text).toBe("Arrangoer nævnte dig i «Sommerfest»");
    expect(row.href).toBe(`/begivenheder/${id}`);
  });
});

// #71 — PATCH /events/{id}

describe("an event's FAQ (OSO-1227)", () => {
  const text = (t: string) => ({ type: "text", text: t });

  it("renders each answer like the description, keeps the order, and shows it to a stranger", async () => {
    const created = await send("POST", "/api/v1/events", creator, {
      title: "Med FAQ",
      startsAt: "2031-09-01T17:00:00Z",
      groupIds: [publicG.id],
      faq: [
        { question: "  Skal jeg have noget med?  ", answer: "En **ret** til fællesbordet." },
        { question: "Er der parkering?", answer: "Nej." },
      ],
    });
    expect(created.statusCode).toBe(201);
    const { data } = created.json();
    expect(data.faq).toEqual([
      {
        question: "Skal jeg have noget med?",
        answer: "En **ret** til fællesbordet.",
        answerHtml: expect.stringContaining("<strong>ret</strong>"),
        answerBlocks: [
          {
            type: "paragraph",
            content: [text("En "), { type: "strong", content: [text("ret")] }, text(" til fællesbordet.")],
          },
        ],
      },
      expect.objectContaining({ question: "Er der parkering?", answer: "Nej." }),
    ]);

    // Anyone who may see the event sees its FAQ, on the page and in the list.
    const anon = await get(`/api/v1/events/${data.id}`);
    expect(anon.statusCode).toBe(200);
    expect(anon.json().data.faq).toEqual(data.faq);

    // An event without one says so with an empty list, not a missing field.
    const plain = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    expect((await get(`/api/v1/events/${plain.id}`)).json().data.faq).toEqual([]);
  });

  it("PATCH replaces the whole list, leaves it alone when absent, and [] clears it", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const set = await send("PATCH", `/api/v1/events/${ev.id}`, creator, {
      faq: [
        { question: "A", answer: "a" },
        { question: "B", answer: "b" },
      ],
    });
    expect(set.statusCode).toBe(200);

    const reordered = await send("PATCH", `/api/v1/events/${ev.id}`, creator, {
      faq: [
        { question: "B", answer: "b" },
        { question: "A", answer: "a" },
      ],
    });
    expect(reordered.json().data.faq.map((f: { question: string }) => f.question)).toEqual(["B", "A"]);

    const untouched = await send("PATCH", `/api/v1/events/${ev.id}`, creator, { title: "Ny titel" });
    expect(untouched.json().data.faq).toHaveLength(2);

    const cleared = await send("PATCH", `/api/v1/events/${ev.id}`, creator, { faq: [] });
    expect(cleared.json().data.faq).toEqual([]);
  });

  it("is edited by whoever may edit the event, and nobody else", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const faq = [{ question: "Hvem?", answer: "Alle." }];

    const byMember = await send("PATCH", `/api/v1/events/${ev.id}`, member, { faq });
    expect(byMember.statusCode).toBe(403);

    // A group admin may edit an event they did not create (`can.edit`).
    const byAdmin = await send("PATCH", `/api/v1/events/${ev.id}`, groupAdmin, { faq });
    expect(byAdmin.statusCode).toBe(200);
    expect(byAdmin.json().data.faq).toHaveLength(1);
  });

  it("refuses an empty question, an empty answer and a list over the cap, in Danish", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const message = (res: Awaited<ReturnType<typeof send>>) =>
      res.json().error.fields[0].message as string;

    const noQuestion = await send("PATCH", `/api/v1/events/${ev.id}`, creator, {
      faq: [{ question: "   ", answer: "svar" }],
    });
    expect(noQuestion.statusCode).toBe(422);
    expect(message(noQuestion)).toBe("Hvert spørgsmål skal have en tekst.");

    const noAnswer = await send("PATCH", `/api/v1/events/${ev.id}`, creator, {
      faq: [{ question: "Hvad?", answer: "" }],
    });
    expect(noAnswer.statusCode).toBe(422);
    expect(message(noAnswer)).toBe("Hvert spørgsmål skal have et svar.");

    const tooMany = await send("PATCH", `/api/v1/events/${ev.id}`, creator, {
      faq: Array.from({ length: 21 }, (_, i) => ({ question: `Q${i}`, answer: "a" })),
    });
    expect(tooMany.statusCode).toBe(422);
    expect(message(tooMany)).toBe("En begivenhed kan højst have 20 spørgsmål.");

    // The rendering is the server's: an item carrying one is refused, not trusted.
    const forged = await send("PATCH", `/api/v1/events/${ev.id}`, creator, {
      faq: [{ question: "Hvad?", answer: "a", answerHtml: "<script>x</script>" }],
    });
    expect(forged.statusCode).toBe(422);
  });
});

describe("PATCH /api/v1/events/{id}", () => {
  it("patches: absent is untouched, null clears", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    await admin`UPDATE events SET location = 'Huset', description = 'Noget'
                WHERE id = ${ev.id}`;

    const res = await send("PATCH", `/api/v1/events/${ev.id}`, creator, {
      location: null,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.location).toBeNull();
    // Untouched, not cleared.
    expect(res.json().data.description).toBe("Noget");
  });

  it("refuses a server-owned field BY NAME rather than ignoring it (§1.7)", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });

    const res = await send("PATCH", `/api/v1/events/${ev.id}`, creator, {
      title: "Ny titel",
      deletedAt: "2020-01-01T00:00:00Z",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("readOnlyField");
    expect(res.json().error.fields.map((f: { path: string }) => f.path)).toContain(
      "deletedAt",
    );

    // …and nothing was written.
    const rows = await admin<{ title: string }[]>`
      SELECT title FROM events WHERE id = ${ev.id}`;
    expect(rows[0]!.title).not.toBe("Ny titel");
  });

  /**
   * The read-only list is what turns "you may not set this" into a 400 that
   * NAMES the field. A server-owned field missing from it falls through to
   * `strictObject`, which answers 422 with the key buried in prose — so a
   * composer that PATCHes back the document it read cannot tell the caller
   * which key to drop. `discussionGroupId` is server-owned in exactly the
   * way `groups` and `coverUrl` are.
   */
  it("names discussionGroupId as read-only, like every other server-owned field", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });

    const res = await send("PATCH", `/api/v1/events/${ev.id}`, creator, {
      title: "Ny titel",
      discussionGroupId: publicG.id,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("readOnlyField");
    expect(res.json().error.fields.map((f: { path: string }) => f.path)).toContain(
      "discussionGroupId",
    );
  });

  it("names descriptionHtml and descriptionBlocks as read-only, like every other server-owned field", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });

    const res = await send("PATCH", `/api/v1/events/${ev.id}`, creator, {
      title: "Ny titel",
      descriptionHtml: "<b>hej</b>",
      descriptionBlocks: [],
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("readOnlyField");
    expect(res.json().error.fields.map((f: { path: string }) => f.path)).toEqual(
      expect.arrayContaining(["descriptionHtml", "descriptionBlocks"]),
    );
  });

  it("re-checks membership on every named group when moving it (E4)", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });

    // creator is not a member of this one.
    const other = await createGroup({ privacyLevel: "public_group", slug: uniq("andres") });
    const moved = await send("PATCH", `/api/v1/events/${ev.id}`, creator, {
      groupIds: [other.id],
    });
    expect(moved.statusCode).toBe(403);
    expect(moved.json().error.code).toBe("membershipRequired");

    // Into a group they ARE in: allowed, and the set is replaced wholesale.
    const legit = await send("PATCH", `/api/v1/events/${ev.id}`, creator, {
      groupIds: [privateG.id],
    });
    expect(legit.statusCode).toBe(200);
    expect(legit.json().data.groups.map((g: { id: number }) => g.id)).toEqual([
      privateG.id,
    ]);
  });

  it("re-points the discussion at the new primary group (E5)", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const postId = await seedEventComment({
      eventId: ev.id,
      groupId: publicG.id,
      authorId: creator.id,
      body: "Foer flytningen",
    });

    const res = await send("PATCH", `/api/v1/events/${ev.id}`, creator, {
      groupIds: [privateG.id],
    });
    expect(res.statusCode).toBe(200);

    const rows = await admin<{ group_id: number }[]>`
      SELECT group_id FROM posts WHERE id = ${postId}`;
    expect(Number(rows[0]!.group_id)).toBe(privateG.id);
  });

  it("wakes attendees only for a NOTABLE change", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    await seedRsvp(ev.id, member.id, "going");

    const countNotifications = async () => {
      const rows = await admin<{ n: number }[]>`
        SELECT count(*)::int AS n FROM notifications
         WHERE user_id = ${member.id} AND notification_type = 1009
           AND (data->>'event_id')::bigint = ${ev.id}`;
      return rows[0]!.n;
    };
    const before = await countNotifications();

    // The composer resends the whole form: same title, same time.
    await send("PATCH", `/api/v1/events/${ev.id}`, creator, {
      title: ev.title,
      description: "En ny beskrivelse",
    });
    expect(await countNotifications()).toBe(before);

    // A real move does wake them.
    await send("PATCH", `/api/v1/events/${ev.id}`, creator, { location: "Et nyt sted" });
    expect(await countNotifications()).toBe(before + 1);
  });

  it("will not let an EDIT republish files the write rule refused (the invariant has a check behind it)", async () => {
    /**
     * THE OTHER PATH INTO THE SAME STATE. `POST /events/{id}/posts` refuses a
     * file whose discussion group is wider than the event — but a PATCH can
     * produce that state with no write at all, and there are two ways in:
     *
     *   · move the event into a PUBLIC group. `replaceEventGroups` re-points
     *     the discussion's denormalised `group_id` at the new primary group
     *     (E5), so files written under a private group's audience land in a
     *     public group's gallery.
     *   · flip `isPrivate` to true, which narrows the EVENT without narrowing
     *     the group the files are found by.
     *
     * A capability that advertises an invariant needs something behind it, so
     * the patch is applied and the invariant is then asked of the RESULT, in
     * the same transaction — the throw rolls it back. Both arms are here, and
     * the roll-back is asserted, not assumed.
     *
     * VERIFIED TO FAIL BEFORE THE FIX: deleting the post-condition block in
     * routes/v1/events.ts makes the first PATCH answer 200 and the anonymous
     * gallery read then contains the upload — the same leak the write rule
     * refuses, arrived at through an edit.
     */
    const privateHost = await createGroup({
      privacyLevel: "private_group",
      slug: uniq("vaert"),
    });
    await createMembership(creator.id, privateHost.id, { role: "admin" });
    await createMembership(member.id, privateHost.id, {});

    const ev = await seedEvent({
      authorId: creator.id,
      groupIds: [privateHost.id],
      isPrivate: true,
    });
    const mine = await seedUpload({
      userId: member.id,
      scopeType: "group",
      scopeId: privateHost.id,
    });
    // Allowed: private event, private group — the audiences match.
    const written = await send("POST", `/api/v1/events/${ev.id}/posts`, member, {
      bodyMarkdown: "Kun for os",
      attachments: [{ uploadId: mine, kind: "image" }],
    });
    expect(written.statusCode).toBe(201);

    // ARM ONE: adding a PUBLIC co-host would move the file into its gallery.
    const moved = await send("PATCH", `/api/v1/events/${ev.id}`, creator, {
      groupIds: [privateHost.id, publicG.id],
    });
    expect(moved.statusCode).toBe(409);
    expect(moved.json().error.code).toBe("conflict");

    // ROLLED BACK: the group set is untouched and the post still points home.
    const groupsNow = await admin<{ group_id: number }[]>`
      SELECT group_id FROM event_groups WHERE event_id = ${ev.id}`;
    expect(groupsNow.map((r) => Number(r.group_id))).toEqual([privateHost.id]);
    const postNow = await admin<{ group_id: number }[]>`
      SELECT group_id FROM posts WHERE id = ${written.json().data.id}`;
    expect(Number(postNow[0]!.group_id)).toBe(privateHost.id);
    expect(
      (await get(`/api/v1/groups/${publicG.slug}/attachments`)).json().data.map(
        (a: { uploadId: number }) => a.uploadId,
      ),
    ).not.toContain(mine);

    // ARM TWO: the same state reached by flipping `isPrivate` instead. The
    // event starts PUBLIC in a PUBLIC group, so its file is legitimately
    // public; making it private would leave the file behind, published.
    const open = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const shared = await seedUpload({
      userId: member.id,
      scopeType: "group",
      scopeId: publicG.id,
    });
    expect(
      (await send("POST", `/api/v1/events/${open.id}/posts`, member, {
        bodyMarkdown: "Alle må se",
        attachments: [{ uploadId: shared, kind: "image" }],
      })).statusCode,
    ).toBe(201);

    const hidden = await send("PATCH", `/api/v1/events/${open.id}`, creator, {
      isPrivate: true,
    });
    expect(hidden.statusCode).toBe(409);
    expect((await get(`/api/v1/events/${open.id}`)).statusCode).toBe(200);

    // AN UNRELATED EDIT IS STILL ALLOWED — refusing to fix a title because of
    // somebody else's file would be a worse answer than the one it protects.
    const renamed = await send("PATCH", `/api/v1/events/${open.id}`, creator, {
      title: "Nyt navn",
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json().data.title).toBe("Nyt navn");

    // Nor is an edit that sends the groups back unchanged, as the composer
    // does with every save: an echo of the set is no change to it (review
    // round 2). The event is put in the bad state behind the route's back.
    await admin`UPDATE events SET is_private = true WHERE id = ${open.id}`;
    const echoed = await send("PATCH", `/api/v1/events/${open.id}`, creator, {
      groupIds: [publicG.id],
      title: "Igen",
    });
    expect(echoed.statusCode).toBe(200);
  });

  it("is a 403 for somebody who can see it, a 404 for somebody who cannot", async () => {
    const priv = await seedEvent({
      authorId: creator.id,
      groupIds: [publicG.id],
      isPrivate: true,
    });

    const seen = await send("PATCH", `/api/v1/events/${priv.id}`, member, {
      title: "Nej",
    });
    expect(seen.statusCode).toBe(403);

    const unseen = await send("PATCH", `/api/v1/events/${priv.id}`, stranger, {
      title: "Nej",
    });
    const missing = await send("PATCH", `/api/v1/events/${MISSING_ID}`, stranger, {
      title: "Nej",
    });
    expect(unseen.statusCode).toBe(404);
    expect(strip(unseen.body)).toBe(strip(missing.body));
  });
});

// #72 — DELETE /events/{id}

describe("DELETE /api/v1/events/{id}", () => {
  it("204s with no body, and tells the attendees BEFORE the row goes", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    await seedRsvp(ev.id, member.id, "going");

    const res = await send("DELETE", `/api/v1/events/${ev.id}`, creator);
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe("");

    /**
     * The ordering is load-bearing: `notifyEventCancelled` reads the event and
     * its RSVP list, and every one of those reads filters `deleted_at IS
     * NULL`. Called after the soft delete it would notify nobody, silently.
     */
    const rows = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM notifications
       WHERE user_id = ${member.id} AND notification_type = 1010
         AND (data->>'event_id')::bigint = ${ev.id}`;
    expect(rows[0]!.n).toBe(1);
  });

  it("refuses a moderator with 403 and a stranger to a private event with 404", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    expect((await send("DELETE", `/api/v1/events/${ev.id}`, moderator)).statusCode).toBe(403);

    const priv = await seedEvent({
      authorId: creator.id,
      groupIds: [publicG.id],
      isPrivate: true,
    });
    expect((await send("DELETE", `/api/v1/events/${priv.id}`, stranger)).statusCode).toBe(404);
  });
});

// #73 — PUT / DELETE /events/{id}/rsvp

describe("PUT /api/v1/events/{id}/rsvp", () => {
  it("sets, changes and retracts an answer, and accepts not_going (E2)", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });

    const going = await send("PUT", `/api/v1/events/${ev.id}/rsvp`, member, {
      status: "going",
    });
    expect(going.statusCode).toBe(200);
    expect(going.json().data).toEqual({
      rsvpSummary: { goingCount: 1, interestedCount: 0, notGoingCount: 0 },
      myRsvp: "going",
    });

    // `not_going` is the answer the plugin refused with a 422 while the button
    // offered it ("Kan ikke").
    const cannot = await send("PUT", `/api/v1/events/${ev.id}/rsvp`, member, {
      status: "not_going",
    });
    expect(cannot.statusCode).toBe(200);
    expect(cannot.json().data).toEqual({
      rsvpSummary: { goingCount: 0, interestedCount: 0, notGoingCount: 1 },
      myRsvp: "not_going",
    });

    const removed = await send("DELETE", `/api/v1/events/${ev.id}/rsvp`, member);
    expect(removed.statusCode).toBe(200);
    expect(removed.json().data.myRsvp).toBeNull();

    // 200 even when there was nothing to remove (QR8): the button fires this
    // on every second tap.
    const again = await send("DELETE", `/api/v1/events/${ev.id}/rsvp`, member);
    expect(again.statusCode).toBe(200);
    expect(again.json().data.myRsvp).toBeNull();
  });

  it("refuses the `remove` pseudo-status and an empty body", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const pseudo = await send("PUT", `/api/v1/events/${ev.id}/rsvp`, member, {
      status: "remove",
    });
    expect(pseudo.statusCode).toBe(422);

    const empty = await send("PUT", `/api/v1/events/${ev.id}/rsvp`, member, {});
    expect(empty.statusCode).toBe(422);
  });

  it("REQUIRES MEMBERSHIP, and can.rsvp said so first (§2.8 #73)", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });

    // A signed-in stranger can SEE the public event…
    const seen = await get(`/api/v1/events/${ev.id}`, stranger);
    expect(seen.statusCode).toBe(200);
    expect(seen.json().data.can.rsvp).toBe(false);

    // …and may no longer answer it. This is the deliberate divergence: the
    // legacy rule was "being able to SEE the event is being able to RSVP".
    const refused = await send("PUT", `/api/v1/events/${ev.id}/rsvp`, stranger, {
      status: "going",
    });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error.code).toBe("membershipRequired");

    // A 404 stays a 404: an event they may not see is not "you are not a
    // member", which would be an enumeration oracle over the id space.
    const priv = await seedEvent({
      authorId: creator.id,
      groupIds: [publicG.id],
      isPrivate: true,
    });
    const hidden = await send("PUT", `/api/v1/events/${priv.id}/rsvp`, stranger, {
      status: "going",
    });
    const missing = await send("PUT", `/api/v1/events/${MISSING_ID}/rsvp`, stranger, {
      status: "going",
    });
    expect(hidden.statusCode).toBe(404);
    expect(strip(hidden.body)).toBe(strip(missing.body));
  });

  it("ENFORCES capacity with 409, and can.rsvpGoing said so first", async () => {
    const ev = await seedEvent({
      authorId: creator.id,
      groupIds: [publicG.id],
      capacity: 1,
    });

    const first = await send("PUT", `/api/v1/events/${ev.id}/rsvp`, member, {
      status: "going",
    });
    expect(first.statusCode).toBe(200);

    // D11 in both directions: the affordance closes, then the route refuses.
    const card = await get(`/api/v1/events/${ev.id}`, member2);
    expect(card.json().data.can.rsvp).toBe(true);
    expect(card.json().data.can.rsvpGoing).toBe(false);

    const full = await send("PUT", `/api/v1/events/${ev.id}/rsvp`, member2, {
      status: "going",
    });
    expect(full.statusCode).toBe(409);
    expect(full.json().error.code).toBe("eventAtCapacity");

    // A full event still takes the two answers that are not a seat — which is
    // why `rsvp` and `rsvpGoing` are two flags.
    expect(
      (await send("PUT", `/api/v1/events/${ev.id}/rsvp`, member2, {
        status: "interested",
      })).statusCode,
    ).toBe(200);

    // The person HOLDING the seat may repeat themselves: their PUT is a no-op.
    const holder = await get(`/api/v1/events/${ev.id}`, member);
    expect(holder.json().data.can.rsvpGoing).toBe(true);
    expect(
      (await send("PUT", `/api/v1/events/${ev.id}/rsvp`, member, { status: "going" }))
        .statusCode,
    ).toBe(200);

    // …and once they retract, the seat reopens for everybody.
    await send("DELETE", `/api/v1/events/${ev.id}/rsvp`, member);
    expect(
      (await get(`/api/v1/events/${ev.id}`, member2)).json().data.can.rsvpGoing,
    ).toBe(true);
  });

  it("TWO PEOPLE REACHING FOR THE LAST SEAT: one 200, one 409", async () => {
    /**
     * The invariant a capability advertises needs a CONSTRAINT. Under READ
     * COMMITTED, a count-then-insert lets both requests see `capacity - 1` and
     * both write. `lockEventForRsvp` takes `SELECT … FOR UPDATE` on the event
     * row first, so the second transaction waits for the first to commit and
     * then counts the seat it took.
     *
     * VERIFIED TO FAIL WITHOUT THE LOCK: removing `FOR UPDATE` from
     * `lockEventForRsvp` makes this assertion report two 200s and two rows.
     */
    const ev = await seedEvent({
      authorId: creator.id,
      groupIds: [publicG.id],
      capacity: 1,
    });

    const [a, b] = await Promise.all([
      send("PUT", `/api/v1/events/${ev.id}/rsvp`, member, { status: "going" }),
      send("PUT", `/api/v1/events/${ev.id}/rsvp`, member2, { status: "going" }),
    ]);

    const codes = [a.statusCode, b.statusCode].sort();
    expect(codes).toEqual([200, 409]);

    const rows = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM event_rsvps
       WHERE event_id = ${ev.id} AND status = 'going'`;
    expect(rows[0]!.n).toBe(1);
  });

  it("notifies the organiser on a NEW going, and nobody on a repeat", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const count = async () => {
      const rows = await admin<{ n: number }[]>`
        SELECT count(*)::int AS n FROM notifications
         WHERE user_id = ${creator.id} AND notification_type = 1011
           AND (data->>'event_id')::bigint = ${ev.id}`;
      return rows[0]!.n;
    };
    const before = await count();

    await send("PUT", `/api/v1/events/${ev.id}/rsvp`, member, { status: "going" });
    expect(await count()).toBe(before + 1);

    await send("PUT", `/api/v1/events/${ev.id}/rsvp`, member, { status: "going" });
    expect(await count()).toBe(before + 1);
  });

  it("tells the INTERESTED when the last seat goes (notifyEventFull)", async () => {
    const ev = await seedEvent({
      authorId: creator.id,
      groupIds: [publicG.id],
      capacity: 1,
    });
    await send("PUT", `/api/v1/events/${ev.id}/rsvp`, member2, { status: "interested" });
    await send("PUT", `/api/v1/events/${ev.id}/rsvp`, member, { status: "going" });

    const rows = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM notifications
       WHERE user_id = ${member2.id} AND notification_type = 1012
         AND (data->>'event_id')::bigint = ${ev.id}`;
    expect(rows[0]!.n).toBe(1);
  });

  /**
   * RETIRED BY STEP 4, AND THE PREMISE IS WHY — read this before "restoring" it
   *
   * "does NOT re-blast `eventFull` on the LEGACY route, which does not enforce
   * capacity" drove five `going` RSVPs through `POST /theta/events/:id/rsvp`,
   * whose own comment said "Capacity is NOT enforced, exactly as before", and
   * asserted that `notifyEventFull` fired THREE rows and not twelve.
   *
   * IT WAS A TEST ABOUT A SECOND CALLER. `notifyEventFull`'s guard is
   * `going === capacity` and not `going >= capacity`; the equality only
   * matters if something can push `going` PAST the cap, and the legacy RSVP
   * route was that something. Step 4 deleted it. `PUT /api/v1/events/{id}/rsvp`
   * enforces capacity, so no sequence of HTTP calls reaches `going > capacity`
   * and the fixture cannot be rebuilt on this surface.
   *
   * WHAT STILL COVERS THE PRODUCER: the test directly above
   * ("tells the INTERESTED when the last seat goes") asserts exactly ONE row
   * per interested user for the RSVP that fills the event.
   *
   * WHAT IS NOW UNPINNED, stated so it is not discovered as a surprise: a
   * RETRACT-AND-REJOIN on a full event re-satisfies `going === capacity` and
   * fans a second "fully booked" notification out to everyone interested,
   * because `notify()` de-dupes nothing across calls. That was true before
   * Step 4 as well — this test never covered it — and it needs a de-dupe in
   * `src/modules/notifications/producers.ts`, not a route.
   */

  it("lets a departed member retract, which the PUT rule would have stranded", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const leaver = await createUser({ name: "Forlader" });
    cookies[leaver.id] = await signIn(leaver.id);
    await createMembership(leaver.id, publicG.id, {});

    expect(
      (await send("PUT", `/api/v1/events/${ev.id}/rsvp`, leaver, { status: "going" }))
        .statusCode,
    ).toBe(200);

    await admin`UPDATE memberships SET status = 'expelled'
                WHERE user_id = ${leaver.id} AND group_id = ${publicG.id}`;

    // They may no longer SET an answer…
    expect(
      (await send("PUT", `/api/v1/events/${ev.id}/rsvp`, leaver, { status: "going" }))
        .statusCode,
    ).toBe(403);
    // …but they can still take their name off the list.
    const removed = await send("DELETE", `/api/v1/events/${ev.id}/rsvp`, leaver);
    expect(removed.statusCode).toBe(200);
    expect(removed.json().data.rsvpSummary.goingCount).toBe(0);
  });
});

// #74 — GET /events/{id}/rsvps

describe("GET /api/v1/events/{id}/rsvps", () => {
  it("is the attendee sheet, filterable, cursor-paged, with no total", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    await seedRsvp(ev.id, member.id, "going");
    await seedRsvp(ev.id, member2.id, "going");
    await seedRsvp(ev.id, moderator.id, "interested");

    const all = await get(`/api/v1/events/${ev.id}/rsvps`, member);
    expect(all.statusCode).toBe(200);
    expect(all.json().data).toHaveLength(3);
    expect(all.json().page).not.toHaveProperty("total");

    const row = all.json().data[0];
    expect(row.user.id).toBe(member.id);
    expect(row.user).not.toHaveProperty("username");
    expect(row.user).not.toHaveProperty("display_name");
    expect(row.status).toBe("going");
    expect(typeof row.createdAt).toBe("string");

    const going = await get(`/api/v1/events/${ev.id}/rsvps?status=going`, member);
    expect(going.json().data.map((r: { user: { id: number } }) => r.user.id)).toEqual([
      member.id,
      member2.id,
    ]);

    const notGoing = await get(`/api/v1/events/${ev.id}/rsvps?status=not_going`, member);
    expect(notGoing.json().data).toEqual([]);

    const paged = await get(`/api/v1/events/${ev.id}/rsvps?limit=1`, member);
    expect(paged.json().data).toHaveLength(1);
    expect(paged.json().page.hasMore).toBe(true);
    const next = await get(
      `/api/v1/events/${ev.id}/rsvps?limit=1&cursor=${encodeURIComponent(paged.json().page.nextCursor)}`,
      member,
    );
    expect(next.json().data[0].user.id).toBe(member2.id);
  });

  it("401s an anonymous caller even for a public event, and 404s a private one", async () => {
    const open = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    await seedRsvp(open.id, member.id, "going");
    // OSO-695: who is going is a list of people, and people are login-only.
    // The event page itself stays public; this sheet does not.
    const anon = await get(`/api/v1/events/${open.id}/rsvps`);
    expect(anon.statusCode).toBe(401);
    expect(anon.json().error.code).toBe("unauthenticated");
    const asStranger = await get(`/api/v1/events/${open.id}/rsvps`, stranger);
    expect(asStranger.statusCode).toBe(200);
    expect(asStranger.json().data).toHaveLength(1);

    const priv = await seedEvent({
      authorId: creator.id,
      groupIds: [publicG.id],
      isPrivate: true,
    });
    const denied = await get(`/api/v1/events/${priv.id}/rsvps`, stranger);
    const missing = await get(`/api/v1/events/${MISSING_ID}/rsvps`, stranger);
    expect(denied.statusCode).toBe(404);
    expect(strip(denied.body)).toBe(strip(missing.body));
  });

  it("refuses an unknown status rather than ignoring the filter (§1.4)", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    expect((await get(`/api/v1/events/${ev.id}/rsvps?status=maybe`, member)).statusCode)
      .toBe(400);
    expect((await get(`/api/v1/events/${ev.id}/rsvps?statuss=going`, member)).statusCode)
      .toBe(400);
  });
});

// #75 / #76 — the discussion

describe("GET /api/v1/events/{id}/posts", () => {
  it("serves the SAME PostCard the feed does, with an event permalink", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const postId = await seedEventComment({
      eventId: ev.id,
      groupId: publicG.id,
      authorId: creator.id,
      body: "Første kommentar",
    });

    const res = await get(`/api/v1/events/${ev.id}/posts`, member);
    expect(res.statusCode).toBe(200);
    const [card] = res.json().data;

    expect(card.id).toBe(postId);
    expect(card.bodyHtml).toContain("Første kommentar");
    expect(card.group).toEqual(wireGroup(publicG));
    expect(card.author.id).toBe(creator.id);
    // The permalink override: an event post is not under /opslag/.
    expect(card.permalink).toBe(`/begivenheder/${ev.id}/opslag/${postId}`);
    // E8: `topicId` is not in the payload at all, not even as null.
    expect(res.json()).not.toHaveProperty("topicId");
    expect(card).not.toHaveProperty("topicId");
    expect(res.json().page).not.toHaveProperty("total");
  });

  it("renders a legacy REPLY under its parent rather than dropping it", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const parent = await seedEventComment({
      eventId: ev.id,
      groupId: publicG.id,
      authorId: creator.id,
      body: "Spørgsmålet",
    });
    // `published_at` is stamped for the same reason `factories.createPost`
    // stamps it (OSO-490): a seeded reply is a POSTED reply, and a NULL means
    // "still waiting on a transcode", which hides it from every reader but its
    // own author.
    const replyRows = await admin<{ id: number }[]>`
      INSERT INTO posts (container_type, container_id, group_id, parent_id,
                         author_id, body_raw, body_html, published_at)
      VALUES ('event', ${ev.id}, ${publicG.id}, ${parent}, ${member.id},
              'Svaret', '<p>Svaret</p>', now())
      RETURNING id`;
    const replyId = Number(replyRows[0]!.id);

    const res = await get(`/api/v1/events/${ev.id}/posts`, member);
    // One CARD, with the reply inside it — not two cards and not a lost row.
    expect(res.json().data).toHaveLength(1);
    expect(res.json().data[0].comments.map((c: { id: number }) => c.id)).toEqual([
      replyId,
    ]);
  });

  it("`can.comment` is TRUE on an event post, and the comment lives in the event", async () => {
    /**
     * Comments on event posts used to be refused outright (quirk E8): the
     * card said `comment: false` and the route 404'd. Both now say yes, and
     * the comment is stored in the EVENT like its root, so a private event's
     * thread follows the event's rule and not the group's.
     */
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const postId = await seedEventComment({
      eventId: ev.id,
      groupId: publicG.id,
      authorId: creator.id,
      body: "Hvem tager kage med?",
    });

    const res = await get(`/api/v1/events/${ev.id}/posts`, member);
    const [card] = res.json().data;
    expect(card.can.comment).toBe(true);
    expect(card.can.react).toBe(true);
    expect(card.can.flag).toBe(true);

    const created = await send("POST", `/api/v1/posts/${postId}/comments`, member, {
      bodyMarkdown: "Det gør jeg",
    });
    expect(created.statusCode).toBe(201);
    const commentId = created.json().data.id;
    // Its author edits, replies and deletes; hiding is a moderator's.
    expect(created.json().data.can).toMatchObject({ edit: true, hide: false, reply: true, delete: true });

    const [stored] = await admin<{ container_type: string; container_id: string }[]>`
      SELECT container_type, container_id FROM posts WHERE id = ${commentId}`;
    expect(stored).toEqual({ container_type: "event", container_id: String(ev.id) });

    const thread = await get(`/api/v1/posts/${postId}/comments`, member);
    expect(thread.statusCode).toBe(200);
    const [row] = thread.json().data;
    expect(row.id).toBe(commentId);
    expect(row.can).toMatchObject({ edit: true, hide: false, reply: true });

    // …and a reply to that comment lands in the same thread.
    const reply = await send("POST", `/api/v1/posts/${commentId}/comments`, creator, {
      bodyMarkdown: "Super",
    });
    expect(reply.statusCode).toBe(201);
  });

  it("names the hosting group of a private event to someone who may not see it — and nothing else", async () => {
    const priv = await seedEvent({ authorId: creator.id, groupIds: [publicG.id], isPrivate: true });
    // The event itself stays a 404 for them (E7)…
    expect((await get(`/api/v1/events/${priv.id}`, stranger)).statusCode).toBe(404);
    // …but the page they land on can say whose members it is for.
    for (const who of [stranger, undefined]) {
      const res = await get(`/api/v1/events/${priv.id}/host-groups`, who);
      expect(res.statusCode).toBe(200);
      expect(res.json().data).toEqual([{ id: publicG.id, slug: String(publicG.id), name: publicG.name }]);
    }
  });

  it("never names a SECRET hosting group to an outsider, and 404s a missing or deleted event", async () => {
    const hidden = await seedEvent({ authorId: creator.id, groupIds: [secretG.id], isPrivate: true });
    expect((await get(`/api/v1/events/${hidden.id}/host-groups`, stranger)).statusCode).toBe(404);
    expect((await get(`/api/v1/events/${hidden.id}/host-groups`)).statusCode).toBe(404);
    // Its own member is told.
    expect((await get(`/api/v1/events/${hidden.id}/host-groups`, creator)).json().data).toEqual([
      { id: secretG.id, slug: String(secretG.id), name: secretG.name },
    ]);

    expect((await get(`/api/v1/events/${MISSING_ID}/host-groups`, stranger)).statusCode).toBe(404);
    const gone = await seedEvent({ authorId: creator.id, groupIds: [publicG.id], isPrivate: true });
    await admin`UPDATE events SET deleted_at = now() WHERE id = ${gone.id}`;
    expect((await get(`/api/v1/events/${gone.id}/host-groups`, stranger)).statusCode).toBe(404);
  });

  it("a comment on an event post follows the event's rules: members only, private stays private", async () => {
    const open = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const openPost = await seedEventComment({
      eventId: open.id,
      groupId: publicG.id,
      authorId: creator.id,
      body: "Åbent",
    });
    // A public event: a non-member reads it and is told to join (403).
    const fromStranger = await send("POST", `/api/v1/posts/${openPost}/comments`, stranger, {
      bodyMarkdown: "Hej",
    });
    expect(fromStranger.statusCode).toBe(403);

    // A PRIVATE event in a public group: a non-member may not even see it.
    const priv = await seedEvent({ authorId: creator.id, groupIds: [publicG.id], isPrivate: true });
    const privPost = await seedEventComment({
      eventId: priv.id,
      groupId: publicG.id,
      authorId: creator.id,
      body: "Privat",
    });
    expect(
      (await send("POST", `/api/v1/posts/${privPost}/comments`, stranger, { bodyMarkdown: "Hej" }))
        .statusCode,
    ).toBe(404);
    const memberComment = await send("POST", `/api/v1/posts/${privPost}/comments`, member, {
      bodyMarkdown: "Privat svar",
    });
    expect(memberComment.statusCode).toBe(201);
    expect((await get(`/api/v1/posts/${privPost}/comments`, stranger)).statusCode).toBe(404);
    expect((await get(`/api/v1/posts/${privPost}/comments`)).statusCode).toBe(404);
  });

  it("notifications about an event post link to the event post's own page", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const postId = await seedEventComment({
      eventId: ev.id,
      groupId: publicG.id,
      authorId: creator.id,
      body: "Kan nogen hjælpe med at stille op?",
    });
    const page = `/begivenheder/${ev.id}/opslag/${postId}`;

    const comment = await send("POST", `/api/v1/posts/${postId}/comments`, member, {
      bodyMarkdown: "Ja, jeg kommer kl. 17",
    });
    const commentId = comment.json().data.id;
    await send("PUT", `/api/v1/posts/${postId}/reaction`, member2, { emoji: "\u2764\ufe0f" });

    const hrefs = (await get("/api/v1/notifications", creator)).json().data
      .filter((n: { href: string }) => n.href.includes(`/opslag/${postId}`))
      .map((n: { href: string }) => n.href);
    expect(hrefs).toContain(`${page}#kommentar-${commentId}`);
    expect(hrefs).toContain(page);
    expect(hrefs.some((h: string) => h.startsWith("/grupper/"))).toBe(false);

    // A row written before `event_id` was stored still links to the event.
    await admin`UPDATE notifications SET data = data - 'event_id' WHERE root_post_id = ${postId}`;
    const old = (await get("/api/v1/notifications", creator)).json().data
      .filter((n: { href: string }) => n.href.includes(`/opslag/${postId}`))
      .map((n: { href: string }) => n.href);
    expect(old).toContain(page);
  });

  it("404s the discussion of an event the caller may not see", async () => {
    const priv = await seedEvent({
      authorId: creator.id,
      groupIds: [publicG.id],
      isPrivate: true,
    });
    await seedEventComment({
      eventId: priv.id,
      groupId: publicG.id,
      authorId: creator.id,
      body: "Hemmeligt",
    });

    const denied = await get(`/api/v1/events/${priv.id}/posts`, stranger);
    const missing = await get(`/api/v1/events/${MISSING_ID}/posts`, stranger);
    expect(denied.statusCode).toBe(404);
    expect(strip(denied.body)).toBe(strip(missing.body));
    expect(denied.body).not.toContain("Hemmeligt");
  });

  it("pages the discussion oldest first", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const first = await seedEventComment({
      eventId: ev.id,
      groupId: publicG.id,
      authorId: creator.id,
      body: "Et",
    });
    const second = await seedEventComment({
      eventId: ev.id,
      groupId: publicG.id,
      authorId: member.id,
      body: "To",
    });

    const page1 = await get(`/api/v1/events/${ev.id}/posts?limit=1`, member);
    expect(page1.json().data.map((c: { id: number }) => c.id)).toEqual([first]);
    expect(page1.json().page.hasMore).toBe(true);

    const page2 = await get(
      `/api/v1/events/${ev.id}/posts?limit=1&cursor=${encodeURIComponent(page1.json().page.nextCursor)}`,
      member,
    );
    expect(page2.json().data.map((c: { id: number }) => c.id)).toEqual([second]);
    expect(page2.json().page.hasMore).toBe(false);
  });

  it("the card's comment previews offer what their routes answer", async () => {
    /**
     * `eventPostCard` reduces the previews through the SAME reachability
     * table as the card (OSO-538), so a preview cannot advertise an operation
     * its route refuses, nor withhold one it honours.
     */
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const parent = await seedEventComment({
      eventId: ev.id,
      groupId: publicG.id,
      authorId: creator.id,
      body: "Spørgsmål",
    });
    await admin`
      INSERT INTO posts (container_type, container_id, group_id, parent_id,
                         author_id, body_raw, body_html, published_at)
      VALUES ('event', ${ev.id}, ${publicG.id}, ${parent}, ${member.id},
              'Svar', '<p>Svar</p>', now())`;

    const [card] = (await get(`/api/v1/events/${ev.id}/posts`, member)).json().data;
    expect(card.can.comment).toBe(true);
    expect(card.comments).toHaveLength(1);
    // The reply is `member`'s own; hiding is a moderator's.
    expect(card.comments[0].can).toEqual({
      edit: true,
      hide: false,
      unhide: false,
      reply: true,
      delete: true,
      react: true,
      flag: false,
      reportIllegal: false,
      // Never on an event post (OSO-1143).
      addToDocuments: false,
      // Their own: deleting it tells nobody (OSO-672).
      removalNotifiesAuthor: false,
      // Never in an event's discussion (OSO-2354).
      bookmark: false,
    });

    // And the route agrees.
    const commentId = card.comments[0].id;
    const res = await send("PATCH", `/api/v1/posts/${commentId}`, member, { bodyMarkdown: "Ja" });
    expect(res.statusCode).toBe(200);
  });

  it("counts the comments the viewer can READ — replies in, HELD ones per principal", async () => {
    /**
     * `commentCount` counted every non-deleted post in the container, and the
     * badge has now been wrong in BOTH directions:
     *
     *   · IT COUNTED A HELD COMMENT FOR EVERYBODY. `approval_mode` sets
     *     `hidden_at`; the row is in nobody's discussion but its author's and
     *     its moderators', so a bystander's badge said "2 kommentarer" over a
     *     discussion containing one — and the extra silently announced that a
     *     held comment exists.
     *   · THEN IT COUNTED IT FOR NOBODY. The first fix was
     *     `AND p.hidden_at IS NULL`, which made the author's own badge
     *     disagree with the author's own screen the day the discussion learned
     *     to show them their held comment.
     *
     * So the count and the collection are ONE predicate now (`heldPostVisible`,
     * src/db/visibility.ts), asked per principal, and this test asserts them
     * against each other rather than against a constant.
     *
     * REPLIES ARE STILL COUNTED, on purpose: the collection returns roots as
     * rows and hangs each root's replies under it as `comments`, so a reader
     * of the discussion counts replies as comments and the badge should agree
     * with the screen rather than with the row count of page one.
     *
     * VERIFIED TO FAIL BEFORE THE FIX (`heldPostVisible` -> `hidden_at IS
     * NULL` in both places): the author is told 2 and shown 1.
     */
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const root = await seedEventComment({
      eventId: ev.id,
      groupId: publicG.id,
      authorId: creator.id,
      body: "Roden",
    });
    await admin`
      INSERT INTO posts (container_type, container_id, group_id, parent_id,
                         author_id, body_raw, body_html, published_at)
      VALUES ('event', ${ev.id}, ${publicG.id}, ${root}, ${member.id},
              'Svaret', '<p>Svaret</p>', now())`;
    // Held for approval, written by `member`.
    const held = await admin<{ id: number }[]>`
      INSERT INTO posts (container_type, container_id, group_id, author_id,
                         body_raw, body_html, hidden_at, hidden_reason,
                         published_at)
      VALUES ('event', ${ev.id}, ${publicG.id}, ${member.id},
              'Afventer', '<p>Afventer</p>', now(), 'Afventer godkendelse',
              now())
      RETURNING id`;
    const heldId = Number(held[0]!.id);

    const badge = async (who?: SeededUser) =>
      (await get(`/api/v1/events/${ev.id}`, who)).json().data.commentCount;
    const ids = async (who?: SeededUser) =>
      (await get(`/api/v1/events/${ev.id}/posts`, who))
        .json()
        .data.map((c: { id: number }) => c.id);

    // The AUTHOR of the held comment, and a MODERATOR: root + reply + held.
    for (const who of [member, moderator]) {
      expect(await badge(who), String(who.id)).toBe(3);
      expect(await ids(who), String(who.id)).toEqual([root, heldId]);
    }
    // Everybody else: root + reply, and no sign that a third row exists.
    for (const who of [creator, member2, stranger, undefined]) {
      expect(await badge(who)).toBe(2);
      expect(await ids(who)).toEqual([root]);
    }

    // The reply is rendered under its root, for everyone, and counted once.
    const cards = (await get(`/api/v1/events/${ev.id}/posts`, member2))
      .json()
      .data;
    expect(cards[0].comments).toHaveLength(1);
  });
});

describe("GET /api/v1/events/{id}/posts/{postId}", () => {
  it("serves the post as the discussion does — same card, its own page as permalink", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const postId = await seedEventComment({
      eventId: ev.id,
      groupId: publicG.id,
      authorId: creator.id,
      body: "Et opslag med sin egen side",
    });

    const list = await get(`/api/v1/events/${ev.id}/posts`, member);
    const one = await get(`/api/v1/events/${ev.id}/posts/${postId}`, member);
    expect(one.statusCode).toBe(200);
    const card = one.json().data;
    expect(card).toEqual(list.json().data.find((c: { id: number }) => c.id === postId));
    expect(card.permalink).toBe(`/begivenheder/${ev.id}/opslag/${postId}`);
  });

  it("is a 404 for a post on ANOTHER event, and for an id that does not exist", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const other = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const postId = await seedEventComment({
      eventId: ev.id,
      groupId: publicG.id,
      authorId: creator.id,
      body: "Hører til den første",
    });

    expect((await get(`/api/v1/events/${other.id}/posts/${postId}`, member)).statusCode).toBe(404);
    expect((await get(`/api/v1/events/${ev.id}/posts/99999999`, member)).statusCode).toBe(404);
  });
});

describe("POST /api/v1/events/{id}/posts", () => {
  it("writes a comment and answers 201 with the assembled card", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });

    const res = await send("POST", `/api/v1/events/${ev.id}/posts`, member, {
      bodyMarkdown: "Jeg glæder mig",
    });
    expect(res.statusCode).toBe(201);
    expect(res.headers.location).toBe(`/api/v1/events/${ev.id}/posts`);
    const { data } = res.json();
    expect(data.bodyHtml).toContain("Jeg glæder mig");
    expect(data.author.id).toBe(member.id);
    expect(data.permalink).toBe(`/begivenheder/${ev.id}/opslag/${data.id}`);
    expect(data).not.toHaveProperty("cooked");
    expect(data).not.toHaveProperty("postNumber");

    // It is filed under the event's group, in the event's container.
    const rows = await admin<{ container_type: string; group_id: number }[]>`
      SELECT container_type, group_id FROM posts WHERE id = ${data.id}`;
    expect(rows[0]!.container_type).toBe("event");
    expect(Number(rows[0]!.group_id)).toBe(publicG.id);

    // …and it is in the discussion the GET serves.
    const list = await get(`/api/v1/events/${ev.id}/posts`, member);
    expect(list.json().data.map((c: { id: number }) => c.id)).toContain(data.id);

    // The event's commentCount moved with it.
    expect((await get(`/api/v1/events/${ev.id}`, member)).json().data.commentCount).toBe(1);
  });

  it("requires an Idempotency-Key and replays one", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const missing = await send(
      "POST",
      `/api/v1/events/${ev.id}/posts`,
      member,
      { bodyMarkdown: "Uden noegle" },
      { idempotencyKey: null },
    );
    expect(missing.statusCode).toBe(400);

    const key = randomUUID();
    const first = await send(
      "POST",
      `/api/v1/events/${ev.id}/posts`,
      member,
      { bodyMarkdown: "En gang" },
      { idempotencyKey: key },
    );
    expect(first.statusCode).toBe(201);
    const replay = await send(
      "POST",
      `/api/v1/events/${ev.id}/posts`,
      member,
      { bodyMarkdown: "En gang" },
      { idempotencyKey: key },
    );
    expect(replay.json().meta.idempotentReplay).toBe(true);
    expect(replay.json().data.id).toBe(first.json().data.id);
  });

  it("requires MEMBERSHIP of the discussion group, and can.comment said so", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });

    // Ruling 4: reading a public group is not participating in it. The legacy
    // rule was the weaker `canSeeGroupContent`.
    expect((await get(`/api/v1/events/${ev.id}`, stranger)).json().data.can.comment)
      .toBe(false);
    const refused = await send("POST", `/api/v1/events/${ev.id}/posts`, stranger, {
      bodyMarkdown: "Jeg er ikke medlem",
    });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error.code).toBe("membershipRequired");

    expect((await get(`/api/v1/events/${ev.id}`, member)).json().data.can.comment)
      .toBe(true);
    expect(
      (await send("POST", `/api/v1/events/${ev.id}/posts`, member, {
        bodyMarkdown: "Jeg er medlem",
      })).statusCode,
    ).toBe(201);
  });

  it("refuses an empty body, an unknown field and an unowned attachment", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });

    const empty = await send("POST", `/api/v1/events/${ev.id}/posts`, member, {
      bodyMarkdown: "   ",
    });
    expect(empty.statusCode).toBe(422);
    expect(empty.json().error.code).toBe("bodyEmpty");

    const legacyShape = await send("POST", `/api/v1/events/${ev.id}/posts`, member, {
      raw: "Gammel klient",
    });
    expect(legacyShape.statusCode).toBeGreaterThanOrEqual(400);

    const theirs = await seedUpload({
      userId: creator.id,
      scopeType: "group",
      scopeId: publicG.id,
    });
    const stolen = await send("POST", `/api/v1/events/${ev.id}/posts`, member, {
      bodyMarkdown: "Med billede",
      attachments: [{ uploadId: theirs, kind: "image" }],
    });
    expect(stolen.statusCode).toBe(422);
    expect(stolen.json().error.code).toBe("attachmentNotOwned");
    expect(stolen.json().error.fields[0].path).toBe("attachments.0.uploadId");
  });

  it("404s an event the writer cannot see, identically to a missing one", async () => {
    const priv = await seedEvent({
      authorId: creator.id,
      groupIds: [publicG.id],
      isPrivate: true,
    });
    const denied = await send("POST", `/api/v1/events/${priv.id}/posts`, stranger, {
      bodyMarkdown: "Hej",
    });
    const missing = await send("POST", `/api/v1/events/${MISSING_ID}/posts`, stranger, {
      bodyMarkdown: "Hej",
    });
    expect(denied.statusCode).toBe(404);
    expect(strip(denied.body)).toBe(strip(missing.body));
  });

  it("403s when there is no group left to file the comment under, and can.comment said so", async () => {
    /**
     * MEASURED, and it is not the answer the obvious reasoning gives. Deleting
     * an event's last group makes the discussion group null — the selection
     * filters `groups.deleted_at IS NULL` — while `eventVisible` does NOT go
     * dark: its membership arm reads `effective_memberships`, which still
     * carries a row for a member of a soft-deleted group. So the event stays
     * READABLE for its members and has nowhere to put a comment.
     *
     * IT USED TO BE A `409 conflict` AND IS NOW A `403`, because the rule
     * moved: writing in an event discussion is an ACTIVE MEMBERSHIP OF THE
     * DISCUSSION GROUP, and there is no such group here, so there is no such
     * membership. One predicate, one refusal, and `can.comment` names it
     * first — a 409 for a state a capability already reported false is a
     * second vocabulary for one answer.
     *
     * (The asymmetry between `effective_memberships` and the deleted-group
     * filter is a finding in its own right and is recorded in the build log.)
     */
    const doomed = await createGroup({
      privacyLevel: "public_group",
      slug: uniq("forsvinder"),
    });
    await createMembership(member.id, doomed.id, {});
    const ev = await seedEvent({ authorId: member.id, groupIds: [doomed.id] });

    expect((await get(`/api/v1/events/${ev.id}`, member)).statusCode).toBe(200);
    await admin`UPDATE groups SET deleted_at = now() WHERE id = ${doomed.id}`;

    const card = await get(`/api/v1/events/${ev.id}`, member);
    expect(card.statusCode).toBe(200);
    expect(card.json().data.can.comment).toBe(false);
    expect(card.json().data.can.commentWithAttachment).toBe(false);
    // The group is no longer named, either: `groupsForEvents` filters it.
    expect(card.json().data.groups).toEqual([]);

    const res = await send("POST", `/api/v1/events/${ev.id}/posts`, member, {
      bodyMarkdown: "Hvorhen?",
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("membershipRequired");
  });

  it("applies the group's WORDLIST, which the legacy comment route never did", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    await admin`
      INSERT INTO moderation_words (group_id, word)
      VALUES (${publicG.id}, 'forbudtord')`;

    const res = await send("POST", `/api/v1/events/${ev.id}/posts`, member, {
      bodyMarkdown: "Dette indeholder forbudtord",
    });
    expect(res.statusCode).toBe(201);

    const flags = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM moderation_flags
       WHERE post_id = ${res.json().data.id}`;
    expect(flags[0]!.n).toBe(1);

    await admin`DELETE FROM moderation_words WHERE group_id = ${publicG.id}`;
  });

  it("applies the WORDLIST to an edit of a discussion post too (OSO-1535)", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    await admin`
      INSERT INTO moderation_words (group_id, word)
      VALUES (${publicG.id}, 'forbudtord')`;

    const res = await send("POST", `/api/v1/events/${ev.id}/posts`, member, { bodyMarkdown: "Rent" });
    expect(res.statusCode).toBe(201);
    const postId = res.json().data.id as number;
    const edited = await send("PATCH", `/api/v1/posts/${postId}`, member, { bodyMarkdown: "Nu med forbudtord" });
    expect(edited.statusCode).toBe(200);

    const flags = await admin<{ reason: string }[]>`
      SELECT reason FROM moderation_flags WHERE post_id = ${postId}`;
    expect(flags.map((f) => f.reason)).toEqual(["Matchede ord: forbudtord"]);

    await admin`DELETE FROM moderation_words WHERE group_id = ${publicG.id}`;
  });

  // THE ATTACHMENT ACL — a private event's image must not escape into the
  // hosting group's gallery (batch-4 critical)

  it("does NOT publish a PRIVATE event's discussion image to the group's gallery", async () => {
    /**
     * THE LEAK THIS PINS. `POST /events/{id}/posts` is the first writer in the
     * system that puts `post_attachments` rows on a `container_type = 'event'`
     * post. Everything that READS that table keys on the post's denormalised
     * `group_id` and carries no container predicate — the group media gallery
     * here, `listGroupMediaPosts` on the legacy media tab, and the
     * `post_attachments` branch of `referencedAndVisible`, which is what
     * decides whether the BYTES are served to a caller with no session.
     *
     * `postVisible` IS `groupVisible` (src/db/visibility.ts), so that key
     * answers "may you read the group". For a PRIVATE event filed under a
     * PUBLIC group it admits everyone, including anonymous, while the event
     * itself 404s for exactly those people — asserted below, one line apart.
     *
     * VERIFIED TO FAIL BEFORE THE FIX: with the `can.commentWithAttachment`
     * gate removed from routes/v1/events.ts the POST answers 201 and this
     * test reports `expected [ <uploadId> ] not to contain <uploadId>` on the
     * anonymous gallery read — the image published, the event still a 404.
     */
    const priv = await seedEvent({
      authorId: creator.id,
      groupIds: [publicG.id],
      isPrivate: true,
    });
    const mine = await seedUpload({
      userId: member.id,
      scopeType: "group",
      scopeId: publicG.id,
    });

    // The capability says no BEFORE anything is tried — and says yes to text.
    const card = (await get(`/api/v1/events/${priv.id}`, member)).json().data;
    expect(card.can.comment).toBe(true);
    expect(card.can.commentWithAttachment).toBe(false);

    const refused = await send("POST", `/api/v1/events/${priv.id}/posts`, member, {
      bodyMarkdown: "Med billede",
      attachments: [{ uploadId: mine, kind: "image" }],
    });
    expect(refused.statusCode).toBe(422);
    expect(refused.json().error.code).toBe("validationFailed");
    expect(refused.json().error.fields[0].path).toBe("attachments");

    // Nothing was written: not the post, not the attachment row.
    const rows = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM post_attachments a
        JOIN posts p ON p.id = a.post_id
       WHERE p.container_type = 'event' AND p.container_id = ${priv.id}`;
    expect(rows[0]!.n).toBe(0);

    // TEXT still works — the refusal is the attachment, not the discussion.
    const text = await send("POST", `/api/v1/events/${priv.id}/posts`, member, {
      bodyMarkdown: "Uden billede",
    });
    expect(text.statusCode).toBe(201);

    // The event is a 404 for the very audience the group gallery would have
    // served, which is what makes the group key the wrong key.
    expect((await get(`/api/v1/events/${priv.id}`)).statusCode).toBe(404);
    const gallery = await get(`/api/v1/groups/${publicG.slug}/attachments`);
    expect(gallery.statusCode).toBe(200);
    expect(
      gallery.json().data.map((a: { uploadId: number }) => a.uploadId),
    ).not.toContain(mine);
  });

  it("DOES take an attachment where the group key is not wider than the event", async () => {
    /**
     * The other direction, and it is the majority of events: a NON-private
     * event is visible to anyone who can see any hosting group, and the
     * discussion group is one of them, so `groupVisible(dg) ⟹ eventVisible`
     * and the group key is a SUBSET. Nothing to refuse.
     *
     * D11 in both directions: `can.commentWithAttachment` is true and the
     * upload really lands — including in the group's gallery, which is the
     * correct place for it, because everyone who can see that gallery can
     * already read the event.
     */
    const open = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const mine = await seedUpload({
      userId: member.id,
      scopeType: "group",
      scopeId: publicG.id,
    });

    expect(
      (await get(`/api/v1/events/${open.id}`, member)).json().data.can
        .commentWithAttachment,
    ).toBe(true);

    const res = await send("POST", `/api/v1/events/${open.id}/posts`, member, {
      bodyMarkdown: "Se her",
      attachments: [{ uploadId: mine, kind: "image" }],
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().data.attachments.map((a: { uploadId: number }) => a.uploadId))
      .toEqual([mine]);
  });

  it("takes an attachment on a PRIVATE event in a PRIVATE group — the audience matches", async () => {
    /**
     * The arm that proves the rule is derived and not "private events cannot
     * have pictures". A private event filed under a PRIVATE group keys on
     * `groupVisible(private group)` = its effective members, and every one of
     * them is admitted by `eventVisible` too. Subset again, so it is allowed.
     */
    const priv = await seedEvent({
      authorId: creator.id,
      groupIds: [privateG.id],
      isPrivate: true,
    });
    const mine = await seedUpload({
      userId: member.id,
      scopeType: "group",
      scopeId: privateG.id,
    });

    expect(
      (await get(`/api/v1/events/${priv.id}`, member)).json().data.can
        .commentWithAttachment,
    ).toBe(true);
    const res = await send("POST", `/api/v1/events/${priv.id}/posts`, member, {
      bodyMarkdown: "Kun for os",
      attachments: [{ uploadId: mine, kind: "image" }],
    });
    expect(res.statusCode).toBe(201);

    // …and a stranger cannot reach the gallery it landed in either.
    expect(
      (await get(`/api/v1/groups/${privateG.slug}/attachments`, stranger)).statusCode,
    ).toBe(404);
  });

  // ONE PREDICATE: the capability, the gate and the write agree

  /**
   * OSO-417 — THE SERVER SAYS WHICH GROUP IT IS, because the client cannot
   * work it out.
   *
   * `EventDiscussion.tsx` read `event.groups[0]` and called it "the most
   * permissive hosting group (E5)". `groups` is ordered by creation; the discussion
   * group is ordered by PRIVACY first. On a co-hosted event those differ, and
   * the client then scoped the attachment upload and the @-mention search to
   * the wrong group — so the comment write was refused outright.
   *
   * The client cannot compute the rule either: `GroupSummary` carries no
   * `privacyLevel`. That is the shape D11 exists to remove, so it is a field.
   */
  it("names the discussion group on the event, and it is not groups[0] (OSO-417)", async () => {
    // A PRIVATE group created FIRST so it heads the `groups` array (ordered by
    // creation since OSO-883 made ids random), and a PUBLIC one after it.
    // That is exactly the shape `groups[0]` got wrong.
    const lowPrivate = await createGroup({
      privacyLevel: "private_group",
      slug: uniq("lav-privat"),
    });
    const highPublic = await createGroup({
      privacyLevel: "public_group",
      slug: uniq("hoej-aaben"),
    });
    const hosted = await seedEvent({
      authorId: creator.id,
      groupIds: [lowPrivate.id, highPublic.id],
    });

    const res = await get(`/api/v1/events/${hosted.id}`);
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.groups.map((g: { id: number }) => g.id)).toEqual([
      lowPrivate.id,
      highPublic.id,
    ]);
    expect(data.discussionGroupId).toBe(highPublic.id);
    expect(data.discussionGroupId).not.toBe(data.groups[0].id);

    // And it is the group the WRITE files under — the same fact from the other
    // side, which is what makes the field worth trusting.
    const writer = await createUser({ name: "Skriver i den aabne" });
    cookies[writer.id] = await signIn(writer.id);
    await createMembership(writer.id, highPublic.id, {});
    const written = await send("POST", `/api/v1/events/${hosted.id}/posts`, writer, {
      bodyMarkdown: "Hej",
    });
    expect(written.statusCode).toBe(201);
    const rows = await admin<{ group_id: number }[]>`
      SELECT group_id FROM posts WHERE id = ${written.json().data.id}`;
    expect(Number(rows[0]!.group_id)).toBe(data.discussionGroupId);
  });

  /**
   * FLIPPED ON PURPOSE BY OSO-932. This was "a PER-VIEWER answer": the
   * `groups` RLS policy hid each secret co-host from the other's members, so
   * each was told their own group. Since OSO-932 a Skjult co-host is treated
   * like a PRIVATE one — every live host is a candidate for every viewer — so
   * the discussion group is the lowest-id host for everybody, and a member of
   * only the other host is told the truth: `can.comment` false, the write a
   * 403. Exactly what a member of only the second of two private co-hosts is
   * told, which the test below pins for that shape.
   */
  it("names the same discussion group for every viewer when two Skjult groups co-host", async () => {
    const secretLow = await createGroup({
      privacyLevel: "secret_group",
      slug: uniq("hemmelig-lav"),
    });
    const secretHigh = await createGroup({
      privacyLevel: "secret_group",
      slug: uniq("hemmelig-hoej"),
    });
    const insider = await createUser({ name: "Kun i den hoeje" });
    const lowInsider = await createUser({ name: "Kun i den lave" });
    cookies[insider.id] = await signIn(insider.id);
    cookies[lowInsider.id] = await signIn(lowInsider.id);
    await createMembership(insider.id, secretHigh.id, {});
    await createMembership(lowInsider.id, secretLow.id, {});

    const hosted = await seedEvent({
      authorId: creator.id,
      groupIds: [secretLow.id, secretHigh.id],
    });

    const seen = [];
    for (const viewer of [insider, lowInsider]) {
      const res = await get(`/api/v1/events/${hosted.id}`, viewer);
      expect(res.statusCode).toBe(200);
      const data = res.json().data;
      expect(data.groups.map((g: { id: number }) => g.id).sort()).toEqual(
        [secretLow.id, secretHigh.id].sort(),
      );
      seen.push(data);
    }
    const [high, low] = seen;
    expect(high.discussionGroupId).toBe(low.discussionGroupId);
    // Everyone who can attend can write (2026-10-07): both, whichever group
    // the discussion is filed under.
    expect(high.can.comment).toBe(true);
    expect(low.can.comment).toBe(true);
  });

  it("lets everyone who can attend write — a member of ANY group the event is shared in", async () => {
    /**
     * 2026-10-07: an event post belongs to its event. Writing used to be for
     * members of the one group the discussion is filed under; now it is for
     * everyone who can attend. `hosted` is shared in a PUBLIC group (where its
     * posts are filed) and a PRIVATE one; `outsider` is a member of the
     * private group only.
     */
    const outsider = await createUser({ name: "Kun i den private" });
    cookies[outsider.id] = await signIn(outsider.id);
    await createMembership(outsider.id, privateG.id, {});

    const hosted = await seedEvent({
      authorId: creator.id,
      groupIds: [publicG.id, privateG.id],
    });

    const seen = await get(`/api/v1/events/${hosted.id}`, outsider);
    expect(seen.statusCode).toBe(200);
    expect(seen.json().data.can.rsvp).toBe(true);
    expect(seen.json().data.can.comment).toBe(true);

    const written = await send("POST", `/api/v1/events/${hosted.id}/posts`, outsider, {
      bodyMarkdown: "Må jeg?",
    });
    expect(written.statusCode).toBe(201);
    const postId = written.json().data.id;

    // A member of the OTHER group reads it and answers it.
    const listed = await get(`/api/v1/events/${hosted.id}/posts`, member2);
    expect(listed.json().data.map((p: { id: number }) => p.id)).toContain(postId);
    const answered = await send("POST", `/api/v1/posts/${postId}/comments`, member2, {
      bodyMarkdown: "Selvfølgelig",
    });
    expect(answered.statusCode).toBe(201);

    // …and the writer answers back, though the post is filed under a group
    // they are not in.
    expect(
      (await send("POST", `/api/v1/posts/${answered.json().data.id}/comments`, outsider, {
        bodyMarkdown: "Tak",
      })).statusCode,
    ).toBe(201);

    // Someone in neither group may still not write.
    expect(
      (await send("POST", `/api/v1/events/${hosted.id}/posts`, stranger, { bodyMarkdown: "Hej" }))
        .statusCode,
    ).toBe(403);
  });
});

// The poll side channel, and the D11 correspondence on an event post card.

describe("event discussion: polls and `can` correspondence", () => {
  const POLL_BODY =
    'Hvornår?\n[poll name="Dag"]\n* Fredag\n* Lørdag\n[/poll]';

  it("422s a `[poll]` block instead of deleting it and writing no ballot (§1.12)", async () => {
    /**
     * Silent data loss, and the same input had three outcomes.
     *
     * `POST /events/{id}/posts` called `composePost` with no `pollSource`, so
     * it ran in the DEFAULT `"markdown"` mode: `extractPolls` consumed the
     * block, `composed.bodyRaw` was written WITHOUT it, `composed.polls` was
     * dropped on the floor (nothing in this route calls `replacePolls`), and
     * the route answered 201. The author's markup was deleted and no ballot
     * existed — and the identical body is a 422 on `POST /groups/{ref}/posts`,
     * `PATCH /posts/{id}` and `POST /posts/{id}/comments`.
     *
     * VERIFIED TO FAIL BEFORE THE FIX: without `pollSource: "rows"` +
     * `rejectBodyPolls` this reports 201, `body_raw` comes back as
     * "Hvornår?" with the block gone, and the polls count is 0.
     */
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });

    const res = await send("POST", `/api/v1/events/${ev.id}/posts`, member, {
      bodyMarkdown: POLL_BODY,
    });

    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("validationFailed");
    expect(res.json().error.fields[0].path).toBe("bodyMarkdown");

    // NOTHING was written: not the stripped post, not a poll.
    const posts = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM posts
       WHERE container_type = 'event' AND container_id = ${ev.id}`;
    expect(posts[0]!.n).toBe(0);
    const polls = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM polls pl
        JOIN posts p ON p.id = pl.post_id
       WHERE p.container_type = 'event' AND p.container_id = ${ev.id}`;
    expect(polls[0]!.n).toBe(0);
  });

  it("answers the SAME 422 the sibling COMMENT write does — and one nobody can act on", async () => {
    /**
     * One input, one outcome — but against the right sibling.
     *
     * This assertion used to be `strip(onEvent.body) === strip(onGroup.body)`,
     * and it was pinning the defect: the group write's message says "Send
     * afstemningen i feltet `polls`", `CreateEventPostBody` has no `polls`
     * field, and §1.4 strictness turns obedience into `400 unknownParameter`.
     * An assertion written to prevent divergence had frozen an instruction
     * that cannot be followed.
     *
     * `POST /posts/{id}/comments` is the sibling with the SAME body shape and
     * the same absence, and `rejectBodyPolls(…, "comment")` is the arm that
     * exists for it. So: byte-identical to THAT one, `requestId` aside.
     *
     * The group write still gets the `polls` message, because a group post
     * really does have somewhere to put it. Same status, same code, same
     * field path — one input, two REMEDIES, each true where it is given.
     */
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });

    const parent = await send("POST", `/api/v1/groups/${publicG.slug}/posts`, member, {
      bodyMarkdown: "En tråd at svare i",
    });
    expect(parent.statusCode).toBe(201);

    const onEvent = await send("POST", `/api/v1/events/${ev.id}/posts`, member, {
      bodyMarkdown: POLL_BODY,
    });
    const onComment = await send(
      "POST",
      `/api/v1/posts/${parent.json().data.id}/comments`,
      member,
      { bodyMarkdown: POLL_BODY },
    );
    const onGroup = await send("POST", `/api/v1/groups/${publicG.slug}/posts`, member, {
      bodyMarkdown: POLL_BODY,
    });

    expect(onEvent.statusCode).toBe(422);
    expect(strip(onEvent.body)).toBe(strip(onComment.body));

    // The remedy it names is one the caller can actually carry out: it does
    // NOT tell them to use a field this body does not have.
    expect(onEvent.json().error.fields[0].message).not.toContain("`polls`");

    // Still the same refusal as the group write in every part except that
    // remedy — so the two are one rule with two messages, not two rules.
    expect(onGroup.statusCode).toBe(onEvent.statusCode);
    expect(onGroup.json().error.code).toBe(onEvent.json().error.code);
    expect(onGroup.json().error.message).toBe(onEvent.json().error.message);
    expect(onGroup.json().error.fields[0].path).toBe(
      onEvent.json().error.fields[0].path,
    );
  });

  it("has no `polls` field to send it in either — an event discussion is a comment", async () => {
    /**
     * THE SCOPE CALL, PINNED. Structured polls are NOT added to the event
     * discussion: `CreateEventPostBody` is comment-shaped, exactly like
     * `CreateCommentBody`, and §1.4 strictness makes an unknown key a 400.
     * If a future batch decides an event discussion should carry a ballot,
     * this assertion is where that decision has to be taken deliberately —
     * with the contract, the serializer and `openapi.json` moved together.
     */
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const res = await send("POST", `/api/v1/events/${ev.id}/posts`, member, {
      bodyMarkdown: "Uden afstemning",
      polls: [{ name: "Dag", options: ["Fredag", "Lørdag"] }],
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("validationFailed");
    expect(res.json().error.fields[0].code).toBe("unknownParameter");
    // The key is named in the issue's message; §1.4 does not put an unknown
    // BODY key on a path, because the object it is unknown ON is the root.
    expect(res.json().error.fields[0].message).toContain("polls");
  });

  /**
   * D11 IN BOTH DIRECTIONS, PER CAPABILITY, ON THE CARD — the correspondence
   * the file CLAIMED to have measured and had not.
   *
   * `withoutReplyAffordances` withdrew `comment` and nothing else, while
   * `PATCH /posts/{id}` and `POST /posts/{id}/hide` answered 404 for a post
   * whose container is an event. Both answer 200 now, and the card says so.
   *
   * This probe is written as a LOOP over the whole `can` block rather than two
   * assertions about `edit` and `hide`, because the other three are honest
   * only for as long as their readers carry no container predicate, and the
   * content domain is adding one. The day `findPostForWrite` learns about
   * containers, `delete` flips to 404 and THIS TEST goes red — which is the
   * whole point. A capability that agrees with its route today and is never
   * re-measured is how this bug shipped.
   */
  const CAPABILITY_PROBES = [
    {
      name: "edit" as const,
      principal: () => creator,
      call: (postId: number, user: SeededUser) =>
        send("PATCH", `/api/v1/posts/${postId}`, user, {
          bodyMarkdown: "REDIGERET",
        }),
    },
    {
      name: "hide" as const,
      principal: () => moderator,
      call: (postId: number, user: SeededUser) =>
        send("POST", `/api/v1/posts/${postId}/hide`, user, { reason: "x" }),
    },
    {
      name: "comment" as const,
      principal: () => member,
      call: (postId: number, user: SeededUser) =>
        send("POST", `/api/v1/posts/${postId}/comments`, user, {
          bodyMarkdown: "Et svar",
        }),
    },
    {
      name: "react" as const,
      principal: () => member,
      call: (postId: number, user: SeededUser) =>
        send("PUT", `/api/v1/posts/${postId}/reaction`, user, { emoji: "❤️" }),
    },
    {
      name: "flag" as const,
      principal: () => member,
      call: (postId: number, user: SeededUser) =>
        send("POST", `/api/v1/posts/${postId}/flags`, user, { reason: "x" }),
    },
    {
      name: "delete" as const,
      principal: () => creator,
      call: (postId: number, user: SeededUser) =>
        send("DELETE", `/api/v1/posts/${postId}`, user),
    },
  ];

  for (const probe of CAPABILITY_PROBES) {
    it(`\`can.${probe.name}\` on an event post card matches what the route answers`, async () => {
      const user = probe.principal();
      const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
      // The AUTHOR is `creator`, so `edit`/`delete` have a true arm to test.
      const postId = await seedEventComment({
        eventId: ev.id,
        groupId: publicG.id,
        authorId: creator.id,
        body: "originalteksten",
      });

      const page = await get(`/api/v1/events/${ev.id}/posts`, user);
      expect(page.statusCode).toBe(200);
      const card = page
        .json()
        .data.find((c: { id: number }) => c.id === postId);
      expect(card, "the post must be on the page").toBeDefined();
      const advertised: boolean = card.can[probe.name];

      const res = await probe.call(postId, user);
      const reachable = res.statusCode < 400;

      expect(
        advertised,
        `can.${probe.name} said ${advertised} and the route answered ${res.statusCode}`,
      ).toBe(reachable);
    });
  }
});

// THE ATTACHMENT SIDE CHANNEL: a file is data, not text

describe("POST /api/v1/events/{id}/posts — attachments are declared, not embedded", () => {
  /** The `/uploads/…` markdown token that `splitAttachments` resolves. */
  async function uploadUrl(id: number): Promise<string> {
    const rows = await admin<{ url: string }[]>`
      SELECT url FROM uploads WHERE id = ${id}`;
    return rows[0]!.url;
  }

  it("refuses a markdown-token upload with an ACTIONABLE 422, naming `bodyMarkdown`", async () => {
    /**
     * MEASURED BEFORE THE FIX: 422 `attachmentNotOwned`, message "Filen
     * tilhører en anden bruger", `fields: []` — for a file the caller OWNS
     * and whose scope IS compatible. The refusal came out of
     * `requested.length !== composed.attachments.length` (0 !== 1): the
     * per-field mapping runs over `requested`, which is empty, so it names
     * nothing and the message is false. Unactionable and untrue.
     *
     * THE REFUSAL ITSELF IS RIGHT, and for a bigger reason than tidiness —
     * see the next test. It is the same shape as §1.12's poll ruling one
     * screen up: a file is DATA (`attachments`), not text.
     */
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const mine = await seedUpload({ userId: member.id, scopeType: "legacy", scopeId: null });

    const res = await send("POST", `/api/v1/events/${ev.id}/posts`, member, {
      bodyMarkdown: `se her ![x](${await uploadUrl(mine)})`,
    });

    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("validationFailed");
    expect(res.json().error.fields).toHaveLength(1);
    expect(res.json().error.fields[0].path).toBe("bodyMarkdown");
    // The old message accused the owner of not owning their own file.
    expect(res.body).not.toContain("tilhører en anden bruger");
    expect(res.json().error.fields[0].message).toContain("attachments");
  });

  it("keeps the token out of a PRIVATE event's discussion in a PUBLIC group", async () => {
    /**
     * WHY THE REFUSAL MATTERS AND NOT JUST ITS WORDING. The attachment ACL
     * gate keys on `body.attachments` — `(body.attachments?.length ?? 0) > 0
     * && !can.commentWithAttachment` — so a file smuggled in as a MARKDOWN
     * TOKEN never meets it. What actually stopped the row being written was
     * the count-mismatch 422, by accident. Rewriting that check without
     * putting the token refusal in its place would have opened the exact
     * batch-4 critical it sits next to: an image published to everyone who
     * can read the hosting group while the event 404s for them.
     *
     * So it is asserted here as a rule and not as a side effect.
     */
    const priv = await seedEvent({
      authorId: creator.id,
      groupIds: [publicG.id],
      isPrivate: true,
    });
    const mine = await seedUpload({ userId: member.id, scopeType: "legacy", scopeId: null });

    expect(
      (await get(`/api/v1/events/${priv.id}`, member)).json().data.can
        .commentWithAttachment,
    ).toBe(false);

    const res = await send("POST", `/api/v1/events/${priv.id}/posts`, member, {
      bodyMarkdown: `smug ![x](${await uploadUrl(mine)})`,
    });
    expect(res.statusCode).toBe(422);

    const rows = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM post_attachments a
        JOIN posts p ON p.id = a.post_id
       WHERE p.container_type = 'event' AND p.container_id = ${priv.id}`;
    expect(rows[0]!.n).toBe(0);
  });

  it("names every DECLARED upload it dropped, and never answers with an empty field list", async () => {
    /**
     * The other arm: `attachments` really was sent and one of the ids is not
     * the caller's. That must still be `attachmentNotOwned`, per field — and
     * the field list is now derived from what was DROPPED rather than from a
     * count, so it cannot come out empty.
     */
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const mine = await seedUpload({ userId: member.id, scopeType: "group", scopeId: publicG.id });
    const theirs = await seedUpload({ userId: stranger.id, scopeType: "group", scopeId: publicG.id });

    const res = await send("POST", `/api/v1/events/${ev.id}/posts`, member, {
      bodyMarkdown: "To filer",
      attachments: [{ uploadId: mine }, { uploadId: theirs }],
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("attachmentNotOwned");
    expect(res.json().error.fields).toHaveLength(1);
    expect(res.json().error.fields[0].path).toBe("attachments.1.uploadId");
  });

  it("refuses a token in the body even when `attachments` IS sent — the other half", async () => {
    /**
     * The guard closed half the side channel and left the other half open.
     *
     * It read `requested.length === 0 && composed.attachments.length > 0`, so
     * it only fired for a body with NO `attachments` key. MEASURED with the
     * key present: `{"bodyMarkdown":"se her ![x](/uploads/fil-2.jpg) og mere
     * tekst","attachments":[{"uploadId":1}]}` answered 201, `posts.body_raw`
     * came back as "se her  og mere tekst" — `splitAttachments` deletes every
     * token from the text whether or not anything resolves it
     * (`modules/content/legacy.ts`) — and `post_attachments` held upload 1
     * alone. The author's markup deleted, the second file silently absent,
     * nothing said. The identical failure this batch fixed for `[poll]`.
     *
     * The rule is therefore about the BODY THE CALLER SENT, not about what the
     * composer managed to resolve out of it: a file is declared in
     * `attachments`, and an attachment token in the text is refused. Which
     * also catches the third shape nobody had named — a token that resolves to
     * NOTHING (`![x](/uploads/findes-ikke.jpg)`) was stripped out of the text
     * and answered 201, losing the author's words with no file to show for it.
     */
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const one = await seedUpload({ userId: member.id, scopeType: "group", scopeId: publicG.id });
    const two = await seedUpload({ userId: member.id, scopeType: "group", scopeId: publicG.id });

    const res = await send("POST", `/api/v1/events/${ev.id}/posts`, member, {
      bodyMarkdown: `se her ![x](${await uploadUrl(two)}) og mere tekst`,
      attachments: [{ uploadId: one }],
    });

    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("validationFailed");
    expect(res.json().error.fields[0].path).toBe("bodyMarkdown");
    expect(res.json().error.fields[0].message).toContain("attachments");

    // NOTHING was written — not the rewritten text, not the one file that
    // WOULD have survived.
    const rows = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM posts
       WHERE container_type = 'event' AND container_id = ${ev.id}`;
    expect(rows[0]!.n).toBe(0);
  });

  it("refuses a token that resolves to nothing rather than deleting it silently", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });

    const res = await send("POST", `/api/v1/events/${ev.id}/posts`, member, {
      bodyMarkdown: "se her ![x](/uploads/findes-ikke-12345.jpg)",
    });

    expect(res.statusCode).toBe(422);
    expect(res.json().error.fields[0].path).toBe("bodyMarkdown");
    const rows = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM posts
       WHERE container_type = 'event' AND container_id = ${ev.id}`;
    expect(rows[0]!.n).toBe(0);
  });

  it("refuses an unknown key INSIDE an attachment (§0.2: bodies are strict)", async () => {
    /**
     * MEASURED BEFORE THE FIX: 201, key silently dropped. The outer body was
     * `z.strictObject` and the attachment ITEM was a plain `z.object`, so the
     * one place a client can mis-name a field — `uploadld`, `kinds` — was the
     * one place the contract said nothing. `schemas/dms.ts` already spells it
     * `z.strictObject` for exactly this reason.
     */
    const ev = await seedEvent({ authorId: creator.id, groupIds: [publicG.id] });
    const mine = await seedUpload({ userId: member.id, scopeType: "group", scopeId: publicG.id });

    const res = await send("POST", `/api/v1/events/${ev.id}/posts`, member, {
      bodyMarkdown: "hej",
      attachments: [{ uploadId: mine, kind: "image", bogus: 1 }],
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.fields[0].code).toBe("unknownParameter");
    expect(res.json().error.fields[0].message).toContain("bogus");
  });
});

// A COMMENT HELD FOR APPROVAL — who may read it, and who may act on it

/**
 * THE HELD COMMENT WAS INVISIBLE AT EVERY ADDRESS AND THE MODERATOR APPROVED
 * IT BLIND
 *
 * MEASURED before the fix, end to end, exactly as written here: a member sends
 * a clean comment into the discussion of an event hosted by a group in
 * `approval_mode`; `moderationVerdict` holds it (`hidden_at`, reason
 * "Afventer godkendelse") and raises a flag. Then
 *
 *   GET /api/v1/events/{E}/posts as the ADMIN   -> 200 {"data":[]}
 *   GET /api/v1/events/{E}/posts as the AUTHOR  -> 200 {"data":[]}
 *   GET /api/v1/posts/{postId}   as the AUTHOR  -> 404  (an event post has no
 *                                                  address on /posts/*)
 *   GET /api/v1/events/{E}       as the ADMIN   -> commentCount: 0
 *   GET /api/v1/groups/{G}/flags as the ADMIN   -> 200, "content": null
 *
 * so `POST /api/v1/flags/{id}/dismiss` published text nobody had read.
 *
 * WHAT THE GROUP SIDE DOES, MEASURED RATHER THAN ASSUMED (probe, same tree):
 * a held GROUP post is out of `GET /groups/{ref}/posts` for EVERYONE, author
 * and admin included — `feedItemPredicateSql` hard-filters `hidden_at IS NULL`
 * and three partial indexes in drizzle/0006 carry that predicate — and it is
 * readable at `GET /posts/{id}`, which admits exactly the AUTHOR and a
 * MODERATOR and carries `isHidden: true`. The queue then embeds the whole
 * `Post`, `isHidden` included, for the moderator.
 *
 * AN EVENT POST HAS NO `/posts/{id}`. `hydrateFeed` filters
 * `container_type = 'group'`, so the address the group rule leans on answers
 * 404 here — which is why the same two principals are admitted in the
 * DISCUSSION instead. That is the group rule at the only address this domain
 * owns, not a second rule: the same two people, the same `isHidden` flag, and
 * everyone else still gets the collection with the held row absent.
 */
describe("event discussion: a comment held by approval_mode", () => {
  async function heldScenario() {
    const g = await createGroup({
      privacyLevel: "public_group",
      slug: uniq("godkend"),
    });
    await admin`UPDATE groups SET moderation_mode = 'approval_mode' WHERE id = ${g.id}`;
    await createMembership(member.id, g.id, { role: "member" });
    await createMembership(member2.id, g.id, { role: "member" });
    await createMembership(moderator.id, g.id, { role: "moderator" });
    await createMembership(groupAdmin.id, g.id, { role: "admin" });
    await createMembership(creator.id, g.id, { role: "member" });

    const ev = await seedEvent({ authorId: creator.id, groupIds: [g.id] });
    const written = await send("POST", `/api/v1/events/${ev.id}/posts`, member, {
      bodyMarkdown: "HOLDT-BEGIVENHED-KROP",
    });
    expect(written.statusCode).toBe(201);
    const postId: number = written.json().data.id;

    // The premise: it really is held, and it really did raise a flag.
    const rows = await admin<{ hidden_at: Date | null; reason: string | null }[]>`
      SELECT p.hidden_at, f.reason
        FROM posts p
        LEFT JOIN moderation_flags f ON f.post_id = p.id
       WHERE p.id = ${postId}`;
    expect(rows[0]!.hidden_at).not.toBeNull();
    expect(rows[0]!.reason).toBe("Afventer godkendelse");

    return { g, ev, postId, created: written };
  }

  const idsOf = (res: { json: () => { data: { id: number }[] } }) =>
    res.json().data.map((c) => c.id);

  it("is READ BACK BY ITS AUTHOR, marked `isHidden`, in the discussion", async () => {
    const { ev, postId } = await heldScenario();

    const page = await get(`/api/v1/events/${ev.id}/posts`, member);
    expect(page.statusCode).toBe(200);
    expect(idsOf(page)).toContain(postId);
    const card = page.json().data.find((c: { id: number }) => c.id === postId);
    expect(card.isHidden).toBe(true);
    expect(card.bodyHtml).toContain("HOLDT-BEGIVENHED-KROP");
  });

  it("is readable by a MODERATOR and by an ADMIN of the group it is filed under", async () => {
    const { ev, postId } = await heldScenario();

    for (const principal of [moderator, groupAdmin]) {
      const page = await get(`/api/v1/events/${ev.id}/posts`, principal);
      expect(page.statusCode, String(principal.id)).toBe(200);
      expect(idsOf(page), String(principal.id)).toContain(postId);
      const card = page.json().data.find((c: { id: number }) => c.id === postId);
      expect(card.isHidden, String(principal.id)).toBe(true);
    }
  });

  it("is INVISIBLE to every other member, to a stranger, to platform staff and to anonymous", async () => {
    const { ev, postId } = await heldScenario();

    // `siteAdmin` moderates nothing here (OSO-517): a held comment is a
    // secret between its author and the group's own moderators.
    for (const principal of [member2, stranger, siteAdmin, undefined]) {
      const page = await get(`/api/v1/events/${ev.id}/posts`, principal);
      expect(page.statusCode).toBe(200);
      expect(idsOf(page)).not.toContain(postId);
      expect(page.body).not.toContain("HOLDT-BEGIVENHED-KROP");
    }
  });

  it("on its own page: the author reads it back, marked `isHidden`; anyone else gets the 404", async () => {
    const { ev, postId } = await heldScenario();

    const mine = await get(`/api/v1/events/${ev.id}/posts/${postId}`, member);
    expect(mine.statusCode).toBe(200);
    expect(mine.json().data.isHidden).toBe(true);

    for (const principal of [member2, stranger, undefined]) {
      const res = await get(`/api/v1/events/${ev.id}/posts/${postId}`, principal);
      expect(res.statusCode).toBe(404);
    }
  });

  it("the 201 the author gets back says it is held", async () => {
    const { created } = await heldScenario();
    expect(created.json().data.isHidden).toBe(true);
  });

  it("`commentCount` counts exactly what the viewer can read", async () => {
    const { ev } = await heldScenario();

    const countFor = async (principal?: SeededUser) =>
      (await get(`/api/v1/events/${ev.id}`, principal)).json().data.commentCount;

    expect(await countFor(member)).toBe(1); // the author
    expect(await countFor(moderator)).toBe(1);
    expect(await countFor(groupAdmin)).toBe(1);
    expect(await countFor(member2)).toBe(0);
    expect(await countFor(stranger)).toBe(0);
    expect(await countFor(undefined)).toBe(0);
  });

  it("withdraws the affordances a held post's routes refuse (D11, both directions)", async () => {
    /**
     * `reactionsRepo.findVisiblePost` filters `hidden_at IS NULL` for
     * EVERYONE — "the author and a moderator may SEE a hidden post, and
     * neither may keep INTERACTING with it" (src/data/reactions.ts). So the
     * moment the card becomes visible, `can.react` has to go false with it or
     * it is a D11 lie in the direction the correspondence loop cannot catch
     * (the loop's principals see no held card).
     */
    const { ev, postId } = await heldScenario();

    const page = await get(`/api/v1/events/${ev.id}/posts`, member);
    const card = page.json().data.find((c: { id: number }) => c.id === postId);
    expect(card.can.react).toBe(false);

    const reacted = await send("PUT", `/api/v1/posts/${postId}/reaction`, member, {
      emoji: "❤️",
    });
    expect(reacted.statusCode).toBe(404);
  });

  it("the QUEUE row carries the text too — a cross-domain tripwire", async () => {
    /**
     * The other half of the same bug, and it lives in another file.
     *
     * `hydrateFlaggedContent` (src/data/content.ts) used to hard-filter
     * `container_type = 'group'`, so the automatic flag this write raises came
     * back with no row and `assembleFlags` serialized it as `content: null`:
     * a reason, three verdict buttons, and no body. MEASURED that way before
     * this pass; the swap to `postContainerVisible` is the content domain's
     * change, made in the same round from the same finding, and the two halves
     * were agreed on one pair of predicates in src/db/visibility.ts.
     *
     * IT IS ASSERTED FROM HERE ON PURPOSE. This domain is the one that
     * deliberately widened group moderation into event discussions, and the
     * claim that made it safe — "the queue can already render it" — was false
     * for a year. If that container predicate is ever narrowed again, the
     * events suite goes red rather than the events route quietly going back to
     * queueing invisible work.
     */
    const { g, postId } = await heldScenario();

    const flags = await get(`/api/v1/groups/${g.slug}/flags`, moderator);
    expect(flags.statusCode).toBe(200);
    const row = flags
      .json()
      .data.find((f: { content: { post?: { id: number } } | null }) =>
        f.content?.post?.id === postId,
      );
    expect(row, "the flag on the event comment must be in the queue").toBeDefined();
    expect(row.content.post.bodyHtml).toContain("HOLDT-BEGIVENHED-KROP");
    expect(row.content.post.isHidden).toBe(true);
    expect(row.can.dismiss).toBe(true);

    /**
     * AND THE EMBEDDED CARD'S `can` IS THE THIRD HALF, asserted from here for
     * the same reason. The queue card was NOT built through `eventPostCard()`
     * and `postCapabilities` did not consult `isHidden`, so this row
     * advertised `react: true` and `comment: true` on a post whose reaction
     * and comment routes both answer 404 — two D11 lies on one card, on a row
     * that only exists because this domain widened group moderation into event
     * discussions. Both fixes landed in files this domain does not own
     * (`modules/content/capabilities.ts`, `modules/moderation/serialize.ts`);
     * the tripwire is here so that undoing either one is red in the suite that
     * asked for the widening.
     */
    expect(row.content.post.can.react).toBe(false);
    // A held post may still be answered by the two who can read it, as on a
    // group post (`commentCapabilities`); an event post now takes comments.
    expect(row.content.post.can.comment).toBe(true);
    expect(
      (await send("PUT", `/api/v1/posts/${postId}/reaction`, moderator, {
        emoji: "❤️",
      })).statusCode,
    ).toBe(404);
    expect(
      (await send("POST", `/api/v1/posts/${postId}/comments`, moderator, {
        bodyMarkdown: "svar",
      })).statusCode,
    ).toBe(201);
  });

  it("dismissing the flag publishes it — and the moderator could read it first", async () => {
    const { g, ev, postId } = await heldScenario();

    // The whole point: there IS a read that shows the text before the verdict.
    const before = await get(`/api/v1/events/${ev.id}/posts`, moderator);
    expect(before.body).toContain("HOLDT-BEGIVENHED-KROP");

    const flags = await get(`/api/v1/groups/${g.slug}/flags`, moderator);
    expect(flags.statusCode).toBe(200);
    const flagId = flags.json().data[0].id;

    const verdict = await send("POST", `/api/v1/flags/${flagId}/dismiss`, moderator, {
      note: "Set og godkendt",
    });
    expect(verdict.statusCode).toBe(200);

    const rows = await admin<{ hidden_at: Date | null }[]>`
      SELECT hidden_at FROM posts WHERE id = ${postId}`;
    expect(rows[0]!.hidden_at).toBeNull();

    // Now everybody sees it, and nobody sees it as held.
    const page = await get(`/api/v1/events/${ev.id}/posts`, member2);
    expect(idsOf(page)).toContain(postId);
    const card = page.json().data.find((c: { id: number }) => c.id === postId);
    expect(card.isHidden).toBe(false);
    expect((await get(`/api/v1/events/${ev.id}`, member2)).json().data.commentCount).toBe(1);
  });
});

/**
 * The badge and the list are one decision, and there are two of each.
 *
 * WHAT WENT WRONG, ON THE DEPLOYED SURFACE. A round of this work widened
 * `selection().commentCount` with `heldPostVisible` so that /api/v1's badge
 * would agree with /api/v1's discussion — and `selection()` ALSO fed the
 * legacy `/theta` event payload, whose list (`eventsRepo.listComments`) still
 * hard-filtered `hidden_at IS NULL` for every principal. The author of a held
 * comment was shown "2 kommentarer" over a list of one, with no `isHidden`
 * field in that payload to explain the missing row. A counter was widened and
 * its list was not.
 *
 * STEP 4 REMOVED THE SECOND PAIR, NOT THE RULE. `/theta/events/:id` and
 * `/theta/events/:id/comments` are deleted, and with them the deliberate
 * DISAGREEMENT this file used to pin (legacy: `hidden_at IS NULL` for
 * everybody, because a payload with no `isHidden` field cannot show a held
 * comment honestly and a route on its way out does not gain behaviour).
 * There is one pair left:
 *
 *   /api/v1  `heldPostVisible`: a held ROOT to its author and to the group's
 *            moderators, marked `isHidden: true`, in the list AND in the badge.
 *
 * THE ASSERTION THAT SURVIVES IS THE ONE THAT MATTERED: the badge is checked
 * against THE ROWS THE MATCHING READER REALLY RETURNS, per principal, never
 * against a constant. Move either half on its own and it goes red — which is
 * the whole defence against a counter drifting away from its list, and it does
 * not need a second surface to work.
 */
describe("the comment badge agrees with the list it sits over", () => {
  /**
   * One event, one published root, one comment held for approval, one reply
   * to the published root. Everything below is measured against it.
   */
  async function pairScenario() {
    const g = await createGroup({
      privacyLevel: "public_group",
      slug: uniq("parret"),
    });
    await createMembership(member.id, g.id, { role: "member" });
    await createMembership(member2.id, g.id, { role: "member" });
    await createMembership(moderator.id, g.id, { role: "moderator" });
    await createMembership(creator.id, g.id, { role: "member" });

    const ev = await seedEvent({ authorId: creator.id, groupIds: [g.id] });
    const root = await seedEventComment({
      eventId: ev.id,
      groupId: g.id,
      authorId: creator.id,
      body: "OFFENTLIG-ROD",
    });
    // HELD IS NOT UNPUBLISHED (OSO-490, drizzle/0033). This row waits on a
    // MODERATOR, not on a transcode, so it is published and merely withdrawn
    // — which is the pair this describe block pins.
    const held = await admin<{ id: number }[]>`
      INSERT INTO posts (container_type, container_id, group_id, author_id,
                         body_raw, body_html, hidden_at, hidden_reason,
                         published_at)
      VALUES ('event', ${ev.id}, ${g.id}, ${member.id},
              'HOLDT-KROP', '<p>HOLDT-KROP</p>', now(), 'Afventer godkendelse',
              now())
      RETURNING id`;
    return { g, ev, root, heldId: Number(held[0]!.id) };
  }

  const v1Badge = async (eventId: number, who?: SeededUser) =>
    (await get(`/api/v1/events/${eventId}`, who)).json().data.commentCount;

  /**
   * Every comment ON THE /api/v1 SCREEN: the roots the collection returns,
   * plus the replies it hangs under each of them. `limit=100` because the
   * badge is a statement about the discussion, not about page one.
   */
  const v1Screen = async (eventId: number, who?: SeededUser) => {
    const res = await get(`/api/v1/events/${eventId}/posts?limit=100`, who);
    expect(res.statusCode).toBe(200);
    const roots = res.json().data as {
      id: number;
      comments: { id: number }[];
    }[];
    return roots.flatMap((r) => [r.id, ...r.comments.map((c) => c.id)]);
  };

  it("/api/v1: the badge counts exactly what is on the /api/v1 screen, per principal", async () => {
    const { ev, root, heldId } = await pairScenario();

    // The author of the held comment and the group's moderator see it.
    for (const who of [member, moderator]) {
      const screen = await v1Screen(ev.id, who);
      expect(screen.sort(), String(who.id)).toEqual([root, heldId].sort());
      expect(await v1Badge(ev.id, who), String(who.id)).toBe(screen.length);
    }
    // Nobody else does, and nobody else is told a third row exists.
    for (const who of [member2, stranger, undefined]) {
      const label = who ? String(who.id) : "anonymous";
      const screen = await v1Screen(ev.id, who);
      expect(screen, label).toEqual([root]);
      expect(await v1Badge(ev.id, who), label).toBe(screen.length);
    }
  });

  /**
   * RETIRED BY STEP 4: "the two surfaces DISAGREE on purpose, and each is
   * self-consistent". It was the tripwire for a CHOICE between two surfaces —
   * widen the legacy list to match /api/v1, or narrow /api/v1 back — and asked
   * that the choice be re-made rather than drifted into. There is one surface
   * now, so there is no choice left to protect. The self-consistency half,
   * which is the part that can still regress, is the test above and the one
   * below: badge == screen, per principal, both times.
   */

  it("a published REPLY under a HELD root is counted only for the people the root is visible to", async () => {
    /**
     * The badge's held arm used to be about the ROW ("is this row held") and
     * not about the SCREEN ("can this viewer see it"). A NON-held reply under
     * a HELD root is on nobody's screen but the root's author's and the
     * moderators' — `eventPostsPage` returns roots and `commentPreviewsFor`
     * hangs replies under the roots it returned — yet it was counted for
     * EVERYBODY, which put "1 kommentar" over an empty discussion for a
     * stranger. It is reachable without any exotic write: a published comment
     * is answered, and the moderator then hides the comment.
     */
    const { g, ev, root, heldId } = await pairScenario();

    // The reply is written while the parent is still visible…
    await admin`
      INSERT INTO posts (container_type, container_id, group_id, parent_id,
                         author_id, body_raw, body_html, published_at)
      VALUES ('event', ${ev.id}, ${g.id}, ${root}, ${member2.id},
              'SVAR-PAA-ROD', '<p>SVAR-PAA-ROD</p>', now())`;

    // …and then a moderator withdraws the parent.
    await admin`UPDATE posts SET hidden_at = now(), hidden_reason = 'Skjult'
                 WHERE id = ${root}`;

    for (const who of [creator, moderator, member2, stranger, undefined]) {
      const label = who ? String(who.id) : "anonymous";
      const screen = await v1Screen(ev.id, who);
      expect(await v1Badge(ev.id, who), label).toBe(screen.length);
    }

    // Spelled out, so a future change has to argue with the numbers:
    //   creator   author of the now-held root -> the root and its reply
    //   moderator -> the same two, plus the OTHER held row (`heldId`)
    //   everyone else -> nothing at all
    expect(await v1Badge(ev.id, creator)).toBe(2);
    expect(await v1Badge(ev.id, moderator)).toBe(3);
    expect(await v1Badge(ev.id, member2)).toBe(0);
    expect(await v1Badge(ev.id, stranger)).toBe(0);
    expect(await v1Badge(ev.id, undefined)).toBe(0);
    expect(heldId).toBeGreaterThan(0);
  });
});

/**
 * Retired by step 4: the legacy reply write's existence oracle.
 *
 * Four tests stood here, driving `POST /theta/events/:id/comments` with a
 * `reply_to_post_number`. That route resolved the parent through
 * `eventsRepo.findCommentInEvent`, which filtered `deleted_at` and NOT
 * `hidden_at`, and turned "found" into `201` and "not found" into `422` — so
 * post ids being ONE GLOBAL SEQUENCE, the pair enumerated exactly which ids
 * were comments held for approval in this event, to the principals the hold
 * was applied against. The fix made a held comment an illegal parent for
 * everyone on that surface, refused with the same `422` an absent id gets.
 *
 * THE ORACLE CANNOT BE REBUILT ON /api/v1, AND NOT BECAUSE THE ROUTE MOVED.
 * There is no reply-to parameter to poison: `POST /events/{id}/posts` takes
 * `{bodyMarkdown, attachments, isAnonymous}` and nothing else (C4 deleted
 * `replyToPostNumber` and the post numbering behind it), and
 * `POST /posts/{id}/comments` — where the parent IS the URL — refuses a
 * non-`group` container outright, so it cannot be aimed at an event comment
 * either. `next-app/components/EventDiscussion.tsx` renders the discussion as
 * a flat list of `PostCard`s with no reply affordance and lists the
 * `reply_to_post_number` forgery among the things that went away with the
 * migration. A parameter that does not exist cannot be an oracle.
 *
 * THE RULE THE FIX WAS AN INSTANCE OF is still pinned, on the surface that
 * still has a parent to poison: test/api-v1-posts.test.ts,
 * "a member who is answered 404 on the READ could still post a reply to the
 * held root", drives `POST /api/v1/posts/{id}/comments` at a held root and
 * asserts the 404 per principal in both directions.
 */

/**
 * The readers are asked directly, with ids no gated caller handed them.
 *
 * Every test above drives a ROUTE, so every reader in `src/data/events.ts` is
 * exercised only through the gate its one caller happens to stand behind. That
 * is exactly the property the reviewers refused to accept as an answer: "safe
 * as reached today" is a fact about the call graph, not about the function,
 * and the batch's original critical was a reader whose caller changed.
 *
 * So these drive the repository through `withData()` the way a route does,
 * hand each reader an id it was NOT given by a gated caller, and assert the
 * predicate is the FUNCTION's. Both directions every time: the stranger gets
 * nothing, and the principal who is entitled still gets the row — a reader
 * that returns null to everybody would pass the first half alone.
 *
 * THE FIXTURE IS THE LEAK SHAPE THIS BATCH KEEPS FINDING: a PRIVATE event
 * inside a PUBLIC group. `groupVisible` admits the stranger, `eventVisible`
 * does not, and every one of these readers used to carry only the first.
 */
describe("the events readers carry their own predicate — driven without a route", () => {
  interface Fixture {
    eventId: number;
    otherEventId: number;
    postId: number;
    heldId: number;
    uploadId: number;
    groupId: number;
  }

  async function leakShape(): Promise<Fixture> {
    const g = await createGroup({
      privacyLevel: "public_group",
      slug: uniq("kaede"),
    });
    await createMembership(member.id, g.id, { role: "member" });
    await createMembership(moderator.id, g.id, { role: "moderator" });

    // PRIVATE event in that PUBLIC group: `groupVisible` yes, `eventVisible` no.
    const ev = await seedEvent({
      authorId: creator.id,
      groupIds: [g.id],
      isPrivate: true,
    });
    // A second, unrelated event in the SAME group — the container-scope probe.
    const other = await seedEvent({
      authorId: creator.id,
      groupIds: [g.id],
      isPrivate: true,
    });

    const postId = await seedEventComment({
      eventId: ev.id,
      groupId: g.id,
      authorId: member.id,
      body: "HEMMELIG-KROP",
    });
    const held = await admin<{ id: number }[]>`
      INSERT INTO posts (container_type, container_id, group_id, author_id,
                         body_raw, body_html, hidden_at, hidden_reason,
                         published_at)
      VALUES ('event', ${ev.id}, ${g.id}, ${member.id},
              'TILBAGEHOLDT', '<p>TILBAGEHOLDT</p>', now(),
              'Afventer godkendelse', now())
      RETURNING id`;

    const uploadId = await seedUpload({
      userId: member.id,
      scopeType: "group",
      scopeId: g.id,
    });
    await admin`
      INSERT INTO post_attachments (post_id, upload_id, kind, position)
      VALUES (${postId}, ${uploadId}, 'image', 0)`;
    await admin`
      INSERT INTO reactions (post_id, user_id, emoji)
      VALUES (${postId}, ${member.id}, '❤️')`;

    return {
      eventId: ev.id,
      otherEventId: other.id,
      postId,
      heldId: Number(held[0]!.id),
      uploadId,
      groupId: g.id,
    };
  }

  const asViewer = <T>(who: SeededUser | null, fn: (ctx: DataContext) => Promise<T>) =>
    withData(who === null ? { id: null, isStaff: false } : { id: who.id, isStaff: false }, fn);

  it("findEventPostAsAuthor refuses a private event's post to a stranger — and to anonymous", async () => {
    const f = await leakShape();

    for (const who of [stranger, null]) {
      const row = await asViewer(who, (ctx) =>
        eventsRepo.findEventPostAsAuthor(ctx, f.eventId, f.postId),
      );
      expect(row, who ? String(who.id) : "anonymous").toBeNull();
    }

    // The other direction: the author, who IS in the group, still reads it —
    // body, identity and all. A reader that answers null to everybody would
    // pass the half above and break the 201 read-back.
    const mine = await asViewer(member, (ctx) =>
      eventsRepo.findEventPostAsAuthor(ctx, f.eventId, f.postId),
    );
    expect(mine?.bodyHtml).toContain("HEMMELIG-KROP");
    expect(mine?.authorId).toBe(member.id);
  });

  it("findEventPostAsAuthor is scoped to the event it was asked about", async () => {
    const f = await leakShape();
    // Same principal, same post id, the WRONG event: the container scope is a
    // fact of the query, so a caller that gets the argument wrong reads
    // nothing rather than another discussion's row.
    const wrong = await asViewer(member, (ctx) =>
      eventsRepo.findEventPostAsAuthor(ctx, f.otherEventId, f.postId),
    );
    expect(wrong).toBeNull();
  });

  it("the post-keyed fan-outs answer nothing about a post the viewer may not read", async () => {
    const f = await leakShape();

    const [reactions, images] = await asViewer(stranger, async (ctx) => [
      await eventsRepo.reactionsForPosts(ctx, [f.postId]),
      await eventsRepo.imagesForPosts(ctx, [f.postId]),
    ]);
    // Naming the id of a post inside a private event tells a stranger neither
    // how it was received nor what file hangs off it — an upload id is a URL.
    expect(reactions).toEqual([]);
    expect(images).toEqual([]);

    const [mineReactions, mineImages] = await asViewer(member, async (ctx) => [
      await eventsRepo.reactionsForPosts(ctx, [f.postId]),
      await eventsRepo.imagesForPosts(ctx, [f.postId]),
    ]);
    expect(mineReactions.map((r) => r.emoji)).toEqual(["❤️"]);
    expect(mineImages.map((i) => i.uploadId)).toEqual([f.uploadId]);
  });

  it("findCommentInEvent hides a HELD comment from everyone, its author included", async () => {
    const f = await leakShape();

    // The legacy surface shows a held comment to nobody, so nobody may name it
    // as a reply parent — the author and the moderator included, because
    // neither can see the row they would be answering.
    for (const who of [member, moderator, creator]) {
      expect(
        await asViewer(who, (ctx) =>
          eventsRepo.findCommentInEvent(ctx, f.eventId, f.heldId),
        ),
        String(who.id),
      ).toBeNull();
    }
    // The published sibling is a legal parent for a principal in the event…
    expect(
      (await asViewer(member, (ctx) =>
        eventsRepo.findCommentInEvent(ctx, f.eventId, f.postId),
      ))?.id,
    ).toBe(f.postId);
    // …and naming the RIGHT id under the WRONG event still resolves to nothing.
    expect(
      await asViewer(member, (ctx) =>
        eventsRepo.findCommentInEvent(ctx, f.otherEventId, f.postId),
      ),
    ).toBeNull();
  });

  it("every event row says which reader minted its badge", async () => {
    /**
     * The runtime half of the compile-time pin. `EventRow` is parameterised by
     * `CommentAudience` so `serializeEvent` on either surface refuses the
     * other's row, and `comment_audience` is selected as a literal so the
     * wiring can be asserted rather than inferred from a number.
     */
    const f = await leakShape();
    expect(
      (await asViewer(member, (ctx) => eventsRepo.findEvent(ctx, f.eventId)))
        ?.commentAudience,
    ).toBe("legacyList");
    expect(
      (await asViewer(member, (ctx) =>
        eventsRepo.findEventForDiscussionPage(ctx, f.eventId),
      ))?.commentAudience,
    ).toBe("discussionPage");
  });

  it("the attachment invariant fires for a principal who is a member of nothing", async () => {
    /**
     * `overPublishedAttachmentCount` carries NO viewer predicate, deliberately:
     * it is the right-hand side of a post-condition, and an UNDERCOUNT admits
     * the edit and republishes the files.
     *
     * It is asked here of the AUTHOR, who holds no membership anywhere near
     * this discussion (platform staff was the principal when this was
     * measured; OSO-517 took their edit authority, and the author is the
     * member-of-nothing editor that remains). That is the principal the OLD
     * two-half check silently
     * skipped the refusal for: it AND'ed the count with
     * `eventViewerFactsFor(...).discussionGroupWiderThanEvent`, which is read
     * through `event_groups`, whose RLS policy — unlike `events_all` — has no
     * staff arm. On a private event the LATERAL matched nothing, the fact came
     * back false, and `false && …` skipped the 409 entirely.
     */
    const g = await createGroup({
      privacyLevel: "public_group",
      slug: uniq("regnskab"),
    });
    await createMembership(member.id, g.id, { role: "member" });
    const ev = await seedEvent({ authorId: creator.id, groupIds: [g.id] });
    const file = await seedUpload({
      userId: member.id,
      scopeType: "group",
      scopeId: g.id,
    });
    expect(
      (await send("POST", `/api/v1/events/${ev.id}/posts`, member, {
        bodyMarkdown: "Alle må se",
        attachments: [{ uploadId: file, kind: "image" }],
      })).statusCode,
    ).toBe(201);

    const asAuthor = () =>
      withData({ id: creator.id, isStaff: false }, (ctx) =>
        eventsRepo.overPublishedAttachmentCount(ctx, ev.id),
      );

    // Nothing is over-published yet: a public event's file in its public group
    // is exactly as readable as the event. The refusal is not a blanket one.
    expect(await asAuthor()).toBe(0);

    // The edit that would republish it is refused — for a NON-MEMBER editor,
    // which is the half that was off — and rolled back.
    const narrowed = await send("PATCH", `/api/v1/events/${ev.id}`, creator, {
      isPrivate: true,
    });
    expect(narrowed.statusCode).toBe(409);
    expect(narrowed.json().error.code).toBe("conflict");
    expect(
      Number(
        (
          await admin<{ is_private: boolean }[]>`
            SELECT is_private FROM events WHERE id = ${ev.id}`
        )[0]!.is_private,
      ),
    ).toBe(0);
    expect((await get(`/api/v1/events/${ev.id}`)).statusCode).toBe(200);

    // And the counter itself SEES the file in the state the post-condition
    // asks about, for a viewer with no membership at all — which is what the
    // `event_groups` read could not do.
    await admin`UPDATE events SET is_private = true WHERE id = ${ev.id}`;
    expect(await asAuthor()).toBe(1);
  });
});

/**
 * An edit that narrows the event must still answer the editor.
 *
 * Both edit routes end by reading the event back and serializing it, and both
 * were re-asking `eventVisible` — the predicate the edit itself can move.
 * `eventVisible` on a PRIVATE event is `effectiveMembership`, so an editor
 * whose authority is not an active membership lost the row by using it. When
 * this was measured the editor was platform staff (`can.edit` was
 * `isStaff || author || group admin`):
 *
 *   PATCH /api/v1/events/{id} {"isPrivate":true}  -> 500, `is_private` false
 *   PUT   /theta/events/{id}  {"is_private":true} -> 404, `is_private` false
 *
 * The fix is `eventVisible OR canEdit` on the read-back only, so it is
 * strictly WIDER than what was there and no read that worked stops working.
 *
 * OSO-517 then removed the staff arm from `can.edit`: a site admin is an
 * ordinary user in a group they hold no role in. So the principal that
 * measured the bug can no longer reach it, and what is pinned below is (1)
 * that refusal, in the direction a `can` block cannot prove on its own, and
 * (2) that a group ADMIN — whose authority IS a membership — keeps the
 * answer they always had.
 */
describe("the editor reads back the event they just narrowed — both surfaces", () => {
  async function staffEditable() {
    const g = await createGroup({
      privacyLevel: "public_group",
      slug: uniq("indsnaevret"),
    });
    await createMembership(creator.id, g.id, { role: "admin" });
    // siteAdmin holds NO membership here: staff, and nothing else — which
    // since OSO-517 means no edit authority at all.
    const ev = await seedEvent({ authorId: creator.id, groupIds: [g.id] });
    return { g, ev };
  }

  const isPrivateOf = async (id: number) =>
    Number(
      (
        await admin<{ is_private: boolean }[]>`
          SELECT is_private FROM events WHERE id = ${id}`
      )[0]!.is_private,
    );

  it("api-v1: staff holding no role cannot edit — `can.edit` false, PATCH 403, row unchanged (OSO-517)", async () => {
    const { ev } = await staffEditable();
    // The capability says so first, which is the half a route cannot prove.
    expect((await get(`/api/v1/events/${ev.id}`, siteAdmin)).json().data.can.edit).toBe(
      false,
    );

    const res = await send("PATCH", `/api/v1/events/${ev.id}`, siteAdmin, {
      isPrivate: true,
    });
    expect(res.statusCode).toBe(403);
    expect(await isPrivateOf(ev.id)).toBe(0);

    // And the READ is what it was: a public event in a public group, readable
    // by a stranger — staff included, as a stranger.
    expect((await get(`/api/v1/events/${ev.id}`, siteAdmin)).statusCode).toBe(200);
  });

  /**
   * RETIRED BY STEP 4. This ran the SAME edit through `PUT /theta/events/:id`,
   * whose title records what it was for: the legacy route used to answer 404
   * and roll the change back, because it read the row back through the same
   * predicate it had just narrowed. Both routes were fixed together and the
   * pair pinned that they agreed. There is one route left, and the assertion
   * above is the whole claim: the write succeeds, the read-back is a 404, and
   * the change STICKS in the table (`isPrivateOf`), which is precisely the
   * "rolled itself back" half.
   */

  it("a group ADMIN keeps the answer they always had", async () => {
    /**
     * The control that says the fix is not what made the 200: an editor whose
     * authority IS a membership never lost the row, and still does not.
     */
    const { ev } = await staffEditable();
    const res = await send("PATCH", `/api/v1/events/${ev.id}`, creator, {
      isPrivate: true,
    });
    expect(res.statusCode).toBe(200);
    expect((await get(`/api/v1/events/${ev.id}`, creator)).statusCode).toBe(200);
  });
});
