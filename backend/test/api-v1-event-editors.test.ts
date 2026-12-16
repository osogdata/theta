import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { withData } from "../src/data/context.ts";
import { eventsRepo } from "../src/data/index.ts";
import { notify } from "../src/modules/notifications/service.ts";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/types.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createUser,
  uniq,
  type SeededGroup,
  type SeededUser,
} from "./factories.ts";
import { signIn } from "./groups-factories.ts";
import { createUpload, seedEvent, seedEventComment, seedRsvp } from "./events-fixtures.ts";

/**
 * CO-EDITORS, A GROUP AS ORGANIZER, AND THE MUTE — OSO-1228
 *
 *  1. THE PERMISSION MATRIX per principal — creator, co-editor, a co-editor
 *     who has left the group, group admin, moderator, non-member, platform
 *     staff — on an event its creator organizes and on one a group does, for
 *     `can.edit`, `can.delete` and `can.manageEditors`, and the routes held to
 *     the same answers (D11) in both directions.
 *  2. WHO MAY SAY WHICH GROUP ORGANIZES IT, and what a `groupIds` that drops
 *     it is answered.
 *  3. THE MUTE, applied at the notification chokepoint: RSVPs, edits and
 *     reminders stop, the cancellation does not.
 */

let app: FastifyInstance;

let creator: SeededUser;
let editor: SeededUser;
let leftEditor: SeededUser;
let groupAdmin: SeededUser;
let moderator: SeededUser;
let member: SeededUser;
let stranger: SeededUser;
let staff: SeededUser;
let group: SeededGroup;
let otherGroup: SeededGroup;

const cookies: Record<string, string> = {};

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
      "x-theta-client": "theta-test/1.0",
      cookie: cookies[user.id]!,
      "idempotency-key": randomUUID(),
    },
    ...(payload === undefined ? {} : { payload }),
  });

const read = async (eventId: number, user: SeededUser) =>
  (await app.inject({ method: "GET", url: `/api/v1/events/${eventId}`, headers: { cookie: cookies[user.id]! } })).json()
    .data;

const can = async (eventId: number, user: SeededUser) => {
  const { edit, delete: del, manageEditors } = (await read(eventId, user)).can;
  return { edit, delete: del, manageEditors };
};

/** An event in `group` with `editor` and `leftEditor` added as co-editors. */
async function editedEvent(hostGroupId: number | null = null): Promise<number> {
  const ev = await seedEvent({ authorId: creator.id, groupIds: [group.id] });
  await admin`UPDATE events SET host_group_id = ${hostGroupId} WHERE id = ${ev.id}`;
  for (const user of [editor, leftEditor]) {
    await admin`INSERT INTO event_editors (event_id, user_id) VALUES (${ev.id}, ${user.id})`;
  }
  return ev.id;
}

const count = async (userId: number, type: number) =>
  Number(
    (
      await admin<{ n: number }[]>`
        SELECT count(*)::int AS n FROM notifications WHERE user_id = ${userId} AND notification_type = ${type}`
    )[0]!.n,
  );

beforeAll(async () => {
  app = await buildServer();
  await app.ready();

  creator = await createUser({ name: "Opretter" });
  editor = await createUser({ name: "Redaktoer" });
  leftEditor = await createUser({ name: "Tidligere" });
  groupAdmin = await createUser({ name: "Admin" });
  moderator = await createUser({ name: "Moderator" });
  member = await createUser({ name: "Medlem" });
  stranger = await createUser({ name: "Fremmed" });
  staff = await createUser({ name: "Personale", admin: true });

  group = await createGroup({ privacyLevel: "public_group", slug: uniq("arr") });
  otherGroup = await createGroup({ privacyLevel: "public_group", slug: uniq("anden") });
  for (const [user, role] of [
    [creator, "member"],
    [editor, "member"],
    [groupAdmin, "admin"],
    [moderator, "moderator"],
    [member, "member"],
  ] as const) {
    await createMembership(user.id, group.id, { role });
  }
  // Was a member, and left: the grant stays and is not in force.
  await createMembership(leftEditor.id, group.id, { status: "expelled" });
  await createMembership(creator.id, otherGroup.id, { role: "admin" });
  await createMembership(groupAdmin.id, otherGroup.id, { role: "member" });

  for (const user of [creator, editor, leftEditor, groupAdmin, moderator, member, stranger, staff]) {
    cookies[user.id] = await signIn(user.id);
  }
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

describe("the permission matrix", () => {
  const NONE = { edit: false, delete: false, manageEditors: false };

  it("an event its creator organizes", async () => {
    const id = await editedEvent();
    expect(await can(id, creator)).toEqual({ edit: true, delete: true, manageEditors: true });
    expect(await can(id, editor)).toEqual({ edit: true, delete: false, manageEditors: false });
    expect(await can(id, leftEditor)).toEqual(NONE);
    expect(await can(id, groupAdmin)).toEqual({ edit: true, delete: true, manageEditors: true });
    expect(await can(id, moderator)).toEqual(NONE);
    expect(await can(id, member)).toEqual(NONE);
    expect(await can(id, stranger)).toEqual(NONE);
    // OSO-517: a site admin is an ordinary user in a group they hold no role in.
    expect(await can(id, staff)).toEqual(NONE);
  });

  it("an event a group organizes: its creator is an ordinary editor", async () => {
    const id = await editedEvent(group.id);
    expect(await can(id, creator)).toEqual({ edit: true, delete: false, manageEditors: false });
    expect(await can(id, editor)).toEqual({ edit: true, delete: false, manageEditors: false });
    expect(await can(id, leftEditor)).toEqual(NONE);
    expect(await can(id, groupAdmin)).toEqual({ edit: true, delete: true, manageEditors: true });
    expect(await can(id, moderator)).toEqual(NONE);
    expect(await can(id, staff)).toEqual(NONE);
  });

  it("holds the routes to the same answers", async () => {
    const id = await editedEvent();
    expect((await send("PATCH", `/api/v1/events/${id}`, editor, { location: "Salen" })).statusCode).toBe(200);
    expect((await send("PATCH", `/api/v1/events/${id}`, leftEditor, { location: "Kælderen" })).statusCode).toBe(403);
    expect((await send("PATCH", `/api/v1/events/${id}`, staff, { location: "Kælderen" })).statusCode).toBe(403);
    expect((await send("DELETE", `/api/v1/events/${id}`, editor)).statusCode).toBe(403);
    expect((await send("PUT", `/api/v1/events/${id}/editors/${member.id}`, editor)).statusCode).toBe(403);
    expect((await send("DELETE", `/api/v1/events/${id}/editors/${leftEditor.id}`, editor)).statusCode).toBe(403);
    expect((await send("PUT", `/api/v1/events/${id}/editors/${member.id}`, staff)).statusCode).toBe(403);
    expect((await send("PUT", `/api/v1/events/${id}/editors/${member.id}`, moderator)).statusCode).toBe(403);

    const hosted = await editedEvent(group.id);
    expect((await send("DELETE", `/api/v1/events/${hosted}`, creator)).statusCode).toBe(403);
    expect((await send("PUT", `/api/v1/events/${hosted}/editors/${member.id}`, creator)).statusCode).toBe(403);
    expect((await send("PUT", `/api/v1/events/${hosted}/editors/${member.id}`, groupAdmin)).statusCode).toBe(204);
    expect((await send("DELETE", `/api/v1/events/${hosted}`, groupAdmin)).statusCode).toBe(204);
  });

  it("a co-editor who rejoins has the rights back", async () => {
    const lapsed = await createUser({ name: uniq("igen") });
    cookies[lapsed.id] = await signIn(lapsed.id);
    await createMembership(lapsed.id, group.id, { status: "expelled" });
    const ev = await seedEvent({ authorId: creator.id, groupIds: [group.id] });
    await admin`INSERT INTO event_editors (event_id, user_id) VALUES (${ev.id}, ${lapsed.id})`;
    expect((await can(ev.id, lapsed)).edit).toBe(false);
    await admin`UPDATE memberships SET status = 'active' WHERE user_id = ${lapsed.id} AND group_id = ${group.id}`;
    expect((await can(ev.id, lapsed)).edit).toBe(true);
  });
});

describe("the editors", () => {
  it("lists the co-editors in force, and tells a new one", async () => {
    const id = await editedEvent();
    const added = await createUser({ name: uniq("ny") });
    await createMembership(added.id, group.id);

    expect((await send("PUT", `/api/v1/events/${id}/editors/${added.id}`, creator)).statusCode).toBe(204);
    // Twice is one row, and one notification.
    expect((await send("PUT", `/api/v1/events/${id}/editors/${added.id}`, creator)).statusCode).toBe(204);
    const ids = (await read(id, member)).editors.map((u: { id: number }) => u.id);
    expect(ids).toEqual([editor.id, added.id]);
    expect(await count(added.id, NOTIFICATION_TYPES.eventEditorAdded)).toBe(1);

    expect((await send("DELETE", `/api/v1/events/${id}/editors/${added.id}`, groupAdmin)).statusCode).toBe(204);
    expect((await read(id, member)).editors.map((u: { id: number }) => u.id)).toEqual([editor.id]);
  });

  it("refuses somebody who is not a member of the event's groups", async () => {
    const id = await editedEvent();
    const res = await send("PUT", `/api/v1/events/${id}/editors/${stranger.id}`, creator);
    expect(res.statusCode).toBe(422);
    expect((await admin`SELECT 1 FROM event_editors WHERE event_id = ${id} AND user_id = ${stranger.id}`).length).toBe(0);
  });

  it("refuses somebody who does not exist the same way (review round 1)", async () => {
    const id = await editedEvent();
    const res = await send("PUT", `/api/v1/events/${id}/editors/999999999999999`, creator);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.fields[0].path).toBe("userId");
  });

  it("does not list the creator as their own co-editor", async () => {
    const id = await editedEvent();
    expect((await send("PUT", `/api/v1/events/${id}/editors/${creator.id}`, groupAdmin)).statusCode).toBe(204);
    expect((await read(id, member)).editors.map((u: { id: number }) => u.id)).toEqual([editor.id]);
  });

  it("tells the creator and the co-editors about a sign-up, and not a group admin", async () => {
    const id = await editedEvent();
    const before = {
      creator: await count(creator.id, NOTIFICATION_TYPES.eventRsvp),
      editor: await count(editor.id, NOTIFICATION_TYPES.eventRsvp),
      leftEditor: await count(leftEditor.id, NOTIFICATION_TYPES.eventRsvp),
      groupAdmin: await count(groupAdmin.id, NOTIFICATION_TYPES.eventRsvp),
    };
    expect((await send("PUT", `/api/v1/events/${id}/rsvp`, member, { status: "going" })).statusCode).toBe(200);
    expect(await count(creator.id, NOTIFICATION_TYPES.eventRsvp)).toBe(before.creator + 1);
    expect(await count(editor.id, NOTIFICATION_TYPES.eventRsvp)).toBe(before.editor + 1);
    expect(await count(leftEditor.id, NOTIFICATION_TYPES.eventRsvp)).toBe(before.leftEditor);
    expect(await count(groupAdmin.id, NOTIFICATION_TYPES.eventRsvp)).toBe(before.groupAdmin);
  });
});

describe("the organizing group", () => {
  it("is set by an admin of it, and then shown in place of the people", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [group.id] });
    // The creator is no admin of `group`.
    expect((await send("PATCH", `/api/v1/events/${ev.id}`, creator, { hostGroupId: group.id })).statusCode).toBe(403);
    const res = await send("PATCH", `/api/v1/events/${ev.id}`, groupAdmin, { hostGroupId: group.id });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.hostGroup).toMatchObject({ id: group.id, name: group.name, imageUrl: null });
    // And only an admin of it changes it back.
    expect((await send("PATCH", `/api/v1/events/${ev.id}`, creator, { hostGroupId: null })).statusCode).toBe(403);
    expect((await send("PATCH", `/api/v1/events/${ev.id}`, groupAdmin, { hostGroupId: null })).statusCode).toBe(200);
    expect((await read(ev.id, member)).hostGroup).toBeNull();
  });

  it("keeps its co-editors to the people who edit it (OSO-2347)", async () => {
    const id = await editedEvent(group.id);
    await admin`UPDATE events SET is_public = true WHERE id = ${id}`;
    const anonymous = (await app.inject({ method: "GET", url: `/api/v1/events/${id}` })).json().data;
    expect(anonymous.hostGroup.id).toBe(group.id);
    expect(anonymous.editors).toEqual([]);
    const listed = (await app.inject({ method: "GET", url: `/api/v1/events?group=${group.id}&limit=100` })).json().data;
    expect(listed.find((e: { id: number }) => e.id === id)).toMatchObject({ editors: [] });
    expect((await read(id, member)).editors).toEqual([]);
    for (const user of [editor, groupAdmin]) {
      expect((await read(id, user)).editors.map((u: { id: number }) => u.id)).toEqual([editor.id]);
    }
  });

  it("shows its cover sharp in the app's 36 pt circle (OSO-1251)", async () => {
    // Covers are 3:1 and a variant is sized on its long side: `s96` was a
    // 32 px tall picture blown up to 108 px on a 3x phone. `s512` is 171.
    const cover = await createUpload(groupAdmin.id);
    await admin`UPDATE groups SET cover_image_id = ${cover} WHERE id = ${group.id}`;
    try {
      const ev = await seedEvent({ authorId: creator.id, groupIds: [group.id] });
      await admin`UPDATE events SET host_group_id = ${group.id} WHERE id = ${ev.id}`;
      expect((await read(ev.id, member)).hostGroup.imageUrl).toContain(`/${cover}/sq192`);
    } finally {
      await admin`UPDATE groups SET cover_image_id = NULL WHERE id = ${group.id}`;
    }
  });

  it("is one of the event's groups, on create and on edit", async () => {
    const created = await send("POST", "/api/v1/events", creator, {
      title: uniq("arr"),
      startsAt: new Date(Date.now() + 86_400_000).toISOString(),
      groupIds: [group.id, otherGroup.id],
      hostGroupId: otherGroup.id,
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().data.id;
    expect(created.json().data.hostGroup.id).toBe(otherGroup.id);
    // A creator who is not an admin of the group cannot hand it the event.
    const refused = await send("POST", "/api/v1/events", creator, {
      title: uniq("arr"),
      startsAt: new Date(Date.now() + 86_400_000).toISOString(),
      groupIds: [group.id],
      hostGroupId: group.id,
    });
    expect(refused.statusCode).toBe(403);

    // Dropping the organizing group is refused, not cleared …
    expect((await send("PATCH", `/api/v1/events/${id}`, creator, { groupIds: [group.id] })).statusCode).toBe(422);
    expect((await read(id, creator)).hostGroup.id).toBe(otherGroup.id);
    // … and naming a group the event is not in, too.
    expect((await send("PATCH", `/api/v1/events/${id}`, groupAdmin, { hostGroupId: stranger.id })).statusCode).toBe(422);
    // An admin of it changes both in one request.
    const both = await send("PATCH", `/api/v1/events/${id}`, creator, { groupIds: [group.id], hostGroupId: null });
    expect(both.statusCode).toBe(200);
    expect(both.json().data.hostGroup).toBeNull();
  });
});

describe("a group's event is its admins' (review round 1)", () => {
  it("an admin of another of its groups is an editor of it, not its organizer", async () => {
    // The creator is an admin of `otherGroup` and a member of the organizing `group`.
    const ev = await seedEvent({ authorId: creator.id, groupIds: [group.id, otherGroup.id] });
    await admin`UPDATE events SET host_group_id = ${group.id} WHERE id = ${ev.id}`;
    expect(await can(ev.id, creator)).toEqual({ edit: true, delete: false, manageEditors: false });
    expect(await can(ev.id, groupAdmin)).toEqual({ edit: true, delete: true, manageEditors: true });
    expect((await send("DELETE", `/api/v1/events/${ev.id}`, creator)).statusCode).toBe(403);
    expect((await send("PUT", `/api/v1/events/${ev.id}/editors/${member.id}`, creator)).statusCode).toBe(403);
  });

  it("its creator cannot take it back by adding a group they run", async () => {
    const id = await editedEvent(group.id);
    const res = await send("PATCH", `/api/v1/events/${id}`, creator, { groupIds: [group.id, otherGroup.id] });
    expect(res.statusCode).toBe(403);
    expect((await read(id, creator)).groups.map((g: { id: number }) => g.id)).toEqual([group.id]);
    expect((await can(id, creator)).delete).toBe(false);
  });

  it("an editor edits everything but the groups", async () => {
    const ev = await seedEvent({ authorId: creator.id, groupIds: [group.id, otherGroup.id] });
    await admin`INSERT INTO event_editors (event_id, user_id) VALUES (${ev.id}, ${editor.id})`;
    // The composer sends the groups back with every edit: the same set is no change.
    const same = await send("PATCH", `/api/v1/events/${ev.id}`, editor, {
      groupIds: [otherGroup.id, group.id],
      location: uniq("sted"),
    });
    expect(same.statusCode).toBe(200);
    const dropped = await send("PATCH", `/api/v1/events/${ev.id}`, editor, { groupIds: [group.id] });
    expect(dropped.statusCode).toBe(403);
    expect(dropped.json().error.message).toMatch(/arrangøren/);
  });

  it("an organizer who is not its creator changes its groups", async () => {
    // `groupAdmin` runs `group` and is a member of `otherGroup`. The rows are
    // changed one by one, so the event stays visible to them through the
    // write (`event_groups_all`'s WITH CHECK is `app_can_see_event`).
    const id = await editedEvent();
    const added = await send("PATCH", `/api/v1/events/${id}`, groupAdmin, { groupIds: [group.id, otherGroup.id] });
    expect(added.statusCode).toBe(200);
    expect(added.json().data.groups.map((g: { id: number }) => g.id)).toEqual([group.id, otherGroup.id]);
    const moved = await send("PATCH", `/api/v1/events/${id}`, groupAdmin, { groupIds: [otherGroup.id] });
    expect(moved.statusCode).toBe(200);
    expect(moved.json().data.groups.map((g: { id: number }) => g.id)).toEqual([otherGroup.id]);
  });

  it("moves an announced event's card with it, out of the organizer's own group", async () => {
    const created = await send("POST", "/api/v1/events", creator, {
      title: uniq("kort"),
      startsAt: new Date(Date.now() + 86_400_000).toISOString(),
      groupIds: [group.id],
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().data.id;
    // `app_sync_event_cards` re-checks its caller after the groups changed:
    // `groupAdmin` runs only the group the event is leaving.
    expect((await send("PATCH", `/api/v1/events/${id}`, groupAdmin, { groupIds: [otherGroup.id] })).statusCode).toBe(200);
    const cards = await admin<{ group_id: string }[]>`
      SELECT group_id FROM posts WHERE event_id = ${id} AND deleted_at IS NULL`;
    expect(cards.map((c) => Number(c.group_id))).toEqual([otherGroup.id]);
  });

  it("takes a private event out of the organizer's public group, where it has no card (review round 2)", async () => {
    // A private event gets no card in a public group, so the organizer's
    // standing rests on a group that holds none: `app_sync_event_cards`
    // re-checks after the write and must still see them as who they were.
    const pub = await createGroup({ privacyLevel: "public_group", slug: uniq("pub") });
    const priv = await createGroup({ privacyLevel: "private_group", slug: uniq("priv") });
    const runner = await createUser({ name: uniq("x") });
    cookies[runner.id] = await signIn(runner.id);
    await createMembership(runner.id, pub.id, { role: "admin" });
    await createMembership(runner.id, priv.id);
    await createMembership(creator.id, pub.id);
    await createMembership(creator.id, priv.id);
    const created = await send("POST", "/api/v1/events", creator, {
      title: uniq("lukket"),
      startsAt: new Date(Date.now() + 86_400_000).toISOString(),
      groupIds: [pub.id, priv.id],
      isPrivate: true,
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().data.id;
    const live = async () =>
      (await admin<{ group_id: string }[]>`
        SELECT group_id FROM posts WHERE event_id = ${id} AND deleted_at IS NULL`).map((c) => Number(c.group_id));
    expect(await live()).toEqual([priv.id]);

    const res = await send("PATCH", `/api/v1/events/${id}`, runner, { groupIds: [priv.id] });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.groups.map((g: { id: number }) => g.id)).toEqual([priv.id]);
    expect(await live()).toEqual([priv.id]);
  });
});

describe("the creator of a group's event who leaves (review round 1)", () => {
  it("edits it only while a member of one of its groups, as a co-editor does", async () => {
    const leaver = await createUser({ name: uniq("gaaet") });
    cookies[leaver.id] = await signIn(leaver.id);
    await createMembership(leaver.id, group.id);
    const hosted = await seedEvent({ authorId: leaver.id, groupIds: [group.id] });
    await admin`UPDATE events SET host_group_id = ${group.id} WHERE id = ${hosted.id}`;
    const own = await seedEvent({ authorId: leaver.id, groupIds: [group.id] });
    expect((await can(hosted.id, leaver)).edit).toBe(true);

    await admin`UPDATE memberships SET status = 'expelled' WHERE user_id = ${leaver.id} AND group_id = ${group.id}`;
    expect(await can(hosted.id, leaver)).toEqual({ edit: false, delete: false, manageEditors: false });
    expect((await send("PATCH", `/api/v1/events/${hosted.id}`, leaver, { location: uniq("sted") })).statusCode).toBe(403);
    // An event nobody but its creator organizes stays theirs.
    expect(await can(own.id, leaver)).toEqual({ edit: true, delete: true, manageEditors: true });

    await admin`UPDATE memberships SET status = 'active' WHERE user_id = ${leaver.id} AND group_id = ${group.id}`;
    expect((await can(hosted.id, leaver)).edit).toBe(true);
  });
});

describe("a deleted organizing group (review round 1)", () => {
  it("is no organizer: the event is its creator's and its groups' admins' again", async () => {
    const doomed = await createGroup({ privacyLevel: "public_group", slug: uniq("borte") });
    const doomedAdmin = await createUser({ name: uniq("borte") });
    await createMembership(doomedAdmin.id, doomed.id, { role: "admin" });
    const ev = await seedEvent({ authorId: creator.id, groupIds: [group.id, doomed.id] });
    await admin`UPDATE events SET host_group_id = ${doomed.id} WHERE id = ${ev.id}`;
    expect((await can(ev.id, creator)).delete).toBe(false);
    await admin`UPDATE groups SET deleted_at = now() WHERE id = ${doomed.id}`;

    expect(await can(ev.id, creator)).toEqual({ edit: true, delete: true, manageEditors: true });
    expect(await can(ev.id, groupAdmin)).toEqual({ edit: true, delete: true, manageEditors: true });
    expect((await read(ev.id, member)).hostGroup).toBeNull();
    // Its admins are nobody's organizers now, nor editors (review round 2).
    cookies[doomedAdmin.id] = await signIn(doomedAdmin.id);
    expect(await can(ev.id, doomedAdmin)).toEqual({ edit: false, delete: false, manageEditors: false });
    expect((await send("PATCH", `/api/v1/events/${ev.id}`, doomedAdmin, { location: uniq("sted") })).statusCode).toBe(403);
    expect((await send("DELETE", `/api/v1/events/${ev.id}`, doomedAdmin)).statusCode).toBe(403);
    // Nor does the database's own re-check behind the cards admit them.
    await expect(
      withData({ id: doomedAdmin.id, isStaff: false }, (ctx) =>
        eventsRepo.syncEventAnnouncements(ctx, ev.id, { bodyRaw: "x", bodyHtml: "<p>x</p>", bodyBlocks: [] }, { created: true }),
      ),
    ).rejects.toThrow();
    // Nobody can be an admin of a deleted group, so nothing may wait on one.
    expect((await send("PATCH", `/api/v1/events/${ev.id}`, groupAdmin, { hostGroupId: group.id })).statusCode).toBe(200);
    expect((await read(ev.id, member)).hostGroup.id).toBe(group.id);
  });

  it("does not hold up a change to the event's groups", async () => {
    const doomed = await createGroup({ privacyLevel: "public_group", slug: uniq("borte") });
    const ev = await seedEvent({ authorId: creator.id, groupIds: [group.id, doomed.id] });
    await admin`UPDATE events SET host_group_id = ${doomed.id} WHERE id = ${ev.id}`;
    await admin`UPDATE groups SET deleted_at = now() WHERE id = ${doomed.id}`;
    // The creator sees `group` alone, and adds a group they run: the dead
    // organizer is not among the groups sent, and does not refuse it.
    const res = await send("PATCH", `/api/v1/events/${ev.id}`, creator, { groupIds: [group.id, otherGroup.id] });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.groups.map((g: { id: number }) => g.id)).toEqual([group.id, otherGroup.id]);
  });
});

describe("the mute", () => {
  it("is the viewer's own, on the event", async () => {
    const id = await editedEvent();
    expect((await read(id, member)).muted).toBe(false);
    expect((await send("PUT", `/api/v1/events/${id}/mute`, member)).statusCode).toBe(204);
    expect((await read(id, member)).muted).toBe(true);
    expect((await read(id, editor)).muted).toBe(false);
    expect((await send("DELETE", `/api/v1/events/${id}/mute`, member)).statusCode).toBe(204);
    expect((await read(id, member)).muted).toBe(false);
  });

  it("silences sign-ups, changes and the reminder — not the cancellation", async () => {
    const id = await editedEvent();
    await seedRsvp(id, member.id, "going");
    expect((await send("PUT", `/api/v1/events/${id}/mute`, editor)).statusCode).toBe(204);
    expect((await send("PUT", `/api/v1/events/${id}/mute`, member)).statusCode).toBe(204);

    const rsvps = await count(editor.id, NOTIFICATION_TYPES.eventRsvp);
    const going = await createUser({ name: uniq("kommer") });
    await createMembership(going.id, group.id);
    cookies[going.id] = await signIn(going.id);
    expect((await send("PUT", `/api/v1/events/${id}/rsvp`, going, { status: "going" })).statusCode).toBe(200);
    expect(await count(editor.id, NOTIFICATION_TYPES.eventRsvp)).toBe(rsvps);

    const updates = await count(member.id, NOTIFICATION_TYPES.eventUpdated);
    expect((await send("PATCH", `/api/v1/events/${id}`, creator, { location: uniq("sted") })).statusCode).toBe(200);
    expect(await count(member.id, NOTIFICATION_TYPES.eventUpdated)).toBe(updates);
    // The unmuted attendee still hears about the change.
    expect(await count(going.id, NOTIFICATION_TYPES.eventUpdated)).toBe(1);

    const reminder = await withData({ id: null, isStaff: false }, (ctx) =>
      notify(ctx, {
        userId: member.id,
        notificationType: NOTIFICATION_TYPES.eventReminder,
        data: { event_title: "x", event_id: id },
      }),
    );
    expect(reminder).toBeNull();

    // The discussion: a reply to the member's comment carries no `event_id`
    // of its own — the chokepoint finds it from the post, and the mute holds.
    const comment = await seedEventComment({ eventId: id, groupId: group.id, authorId: member.id, body: "hej" });
    const reply = await withData({ id: editor.id, isStaff: false }, (ctx) =>
      notify(ctx, {
        userId: member.id,
        actorId: editor.id,
        notificationType: NOTIFICATION_TYPES.reply,
        groupId: group.id,
        rootPostId: comment,
        postId: comment,
      }),
    );
    expect(reply).toBeNull();
    // A video of their own that failed is about their upload, not the event.
    const failed = await withData({ id: member.id, isStaff: false }, (ctx) =>
      notify(ctx, {
        userId: member.id,
        actorId: null,
        notificationType: NOTIFICATION_TYPES.mediaFailed,
        groupId: group.id,
        rootPostId: comment,
        postId: comment,
      }),
    );
    expect(failed).not.toBeNull();

    const cancelled = await count(member.id, NOTIFICATION_TYPES.eventCancelled);
    expect((await send("DELETE", `/api/v1/events/${id}`, creator)).statusCode).toBe(204);
    expect(await count(member.id, NOTIFICATION_TYPES.eventCancelled)).toBe(cancelled + 1);
  });
});
