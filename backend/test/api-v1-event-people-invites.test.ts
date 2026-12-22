import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetAuthRateLimits } from "../src/auth/rate-limit.ts";
import { resetConfig } from "../src/config.ts";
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
 * EVENT INVITES BY NAME — "Inviter personer" (OSO-2342, Kontakter D10).
 *
 *  1. ONLY THE ORGANIZERS invite and read the list; 50 per send.
 *  2. ON AN INVITE-ONLY EVENT the named row opens the event as an e-mail row
 *     does, and approves a pending request; the e-mail list never touches it.
 *  3. NEVER PAST A CLOSED GROUP, nor to anybody the picker would not offer.
 *  4. ONE NOTIFICATION PER PERSON PER EVENT, none across a block, and the
 *     answer is the same whoever blocked whom.
 *  5. TAKING ONE BACK takes the person off the list and nothing else: no RSVP,
 *     no notification, no cap is undone, and a re-invite tells nobody again.
 *  6. THE PICKER (`GET /users?invitableToEvent=`) offers exactly whom a send
 *     would add, and only to the organizers.
 */

const CLIENT = { "x-theta-client": "theta-test/1.0" };

let app: FastifyInstance;
let host: SeededUser;
let member: SeededUser;
let member2: SeededUser;
let outsider: SeededUser;
let outsider2: SeededUser;
let choosy: SeededUser;
let blocker: SeededUser;
let blocked: SeededUser;
let requester: SeededUser;
let gone: SeededUser;
let openGroup: SeededGroup;
let closedGroup: SeededGroup;

const cookies: Record<string, string> = {};

const send = (method: "POST" | "PUT" | "DELETE", url: string, user: SeededUser, payload?: Record<string, unknown>) =>
  app.inject({
    method,
    url,
    headers: { ...CLIENT, cookie: cookies[user.id]!, "idempotency-key": randomUUID() },
    ...(payload === undefined ? {} : { payload }),
  });

const get = (url: string, user: SeededUser) =>
  app.inject({ method: "GET", url, headers: { cookie: cookies[user.id]! } });

const invite = (eventId: number, userIds: number[], by: SeededUser = host) =>
  send("POST", `/api/v1/events/${eventId}/people-invites`, by, { userIds });

const takeBack = (eventId: number, userId: number, by: SeededUser = host) =>
  send("DELETE", `/api/v1/events/${eventId}/people-invites/${userId}`, by);

const rsvpOf = async (eventId: number, userId: number) =>
  (await admin<{ status: string }[]>`
    SELECT status FROM event_rsvps WHERE event_id = ${eventId} AND user_id = ${userId}`)[0]?.status;

const listed = async (eventId: number) =>
  ((await get(`/api/v1/events/${eventId}/people-invites`, host)).json().data.people as {
    user: { id: number };
    status: string;
  }[]).map((p) => p.user.id);

const invitations = async (userId: number, eventId: number) =>
  Number(
    (
      await admin<{ n: number }[]>`
        SELECT count(*)::int AS n FROM notifications
         WHERE user_id = ${userId} AND notification_type = ${NOTIFICATION_TYPES.eventInvitation}
           AND (data->>'event_id')::bigint = ${eventId}`
    )[0]!.n,
  );

async function createEvent(group: SeededGroup | null, extra: Record<string, unknown> = {}): Promise<number> {
  const res = await send("POST", "/api/v1/events", host, {
    title: uniq("inviter"),
    startsAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    ...(group ? { groupIds: [group.id] } : { groupless: true }),
    ...extra,
  });
  expect(res.statusCode).toBe(201);
  return res.json().data.id as number;
}

beforeAll(async () => {
  delete process.env.THETA_VERIFICATION_REQUIRED_FROM;
  resetConfig();
  app = await buildServer();
  await app.ready();
  await ensureEventHostGroup();
  host = await createUser({ name: "Vaert" });
  member = await createUser({ name: "Medlem En" });
  member2 = await createUser({ name: "Medlem To" });
  outsider = await createUser({ name: "Udenfor En" });
  outsider2 = await createUser({ name: "Udenfor To" });
  choosy = await createUser({ name: "Kraesen" });
  blocker = await createUser({ name: "Blokerer" });
  blocked = await createUser({ name: "Blokeret" });
  requester = await createUser({ name: "Spoerger" });
  gone = await createUser({ name: "Vaek", active: false });
  openGroup = await createGroup({ privacyLevel: "public_group", slug: uniq("aaben") });
  closedGroup = await createGroup({ privacyLevel: "private_group", slug: uniq("lukket") });
  await createMembership(host.id, openGroup.id, { role: "admin" });
  await createMembership(host.id, closedGroup.id, { role: "admin" });
  await createMembership(member.id, openGroup.id);
  await createMembership(member.id, closedGroup.id);
  await createMembership(member2.id, openGroup.id);
  await admin`
    INSERT INTO user_profiles (user_id, verified_at) VALUES (${host.id}, now())
    ON CONFLICT (user_id) DO UPDATE SET verified_at = now()`;
  await admin`
    INSERT INTO user_profiles (user_id, dm_shared_groups_only) VALUES (${choosy.id}, true)
    ON CONFLICT (user_id) DO UPDATE SET dm_shared_groups_only = true`;
  await admin`INSERT INTO dm_blocks (user_id, blocked_user_id) VALUES (${blocker.id}, ${host.id})`;
  await admin`INSERT INTO dm_blocks (user_id, blocked_user_id) VALUES (${host.id}, ${blocked.id})`;
  for (const u of [host, member, member2, outsider, outsider2, choosy, blocker, blocked, requester]) {
    cookies[u.id] = await signIn(u.id);
  }
});

afterAll(async () => {
  await app?.close();
  await closeFactories();
});

beforeEach(() => resetAuthRateLimits());

describe("who may invite", () => {
  it("is the organizers: anybody else is a 403, an event they cannot see a 404", async () => {
    const id = await createEvent(openGroup);
    expect((await invite(id, [outsider.id], member)).statusCode).toBe(403);
    expect((await get(`/api/v1/events/${id}/people-invites`, member)).statusCode).toBe(403);
    const closed = await createEvent(closedGroup, { isPrivate: true });
    expect((await invite(closed, [member.id], outsider)).statusCode).toBe(404);
    expect(await listed(id)).toEqual([]);
  });

  it("takes at most 50 people a send", async () => {
    const id = await createEvent(openGroup);
    const ids = Array.from({ length: 51 }, () => outsider.id);
    expect((await invite(id, ids)).statusCode).toBe(422);
    expect((await invite(id, [])).statusCode).toBe(422);
  });
});

describe("an open event", () => {
  it("tells each new person once, never again, and lists them A-Å", async () => {
    const id = await createEvent(openGroup);
    const first = await invite(id, [outsider.id, member2.id]);
    expect(first.statusCode).toBe(200);
    expect(first.json().data).toMatchObject({ added: 2, autoApproved: 0 });
    expect(first.json().data.people.map((p: { user: { name: string } }) => p.user.name)).toEqual([
      "Medlem To",
      "Udenfor En",
    ]);
    expect(first.json().data.people[0].status).toBe("not_responded");

    const again = await invite(id, [outsider.id, member2.id]);
    expect(again.json().data.added).toBe(0);
    expect(await invitations(outsider.id, id)).toBe(1);
    expect(await invitations(member2.id, id)).toBe(1);

    const bell = (await get("/api/v1/notifications", outsider)).json().data as {
      notificationType: string;
      text: string;
      href: string;
    }[];
    const row = bell.find((n) => n.notificationType === "event_invitation" && n.href === `/begivenheder/${id}`);
    expect(row?.text).toMatch(/^Vaert har inviteret dig til «inviter/);
  });

  it("leaves out, without a word, the organizer, a gone account and one the picker would not offer", async () => {
    const id = await createEvent(openGroup);
    const res = await invite(id, [host.id, gone.id, choosy.id, 999_999_999_999_999]);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.added).toBe(0);
    expect(await listed(id)).toEqual([]);
  });

  it("does not tell somebody who already said yes", async () => {
    const id = await createEvent(openGroup);
    expect((await send("PUT", `/api/v1/events/${id}/rsvp`, member2, { status: "going" })).statusCode).toBe(200);
    expect((await invite(id, [member2.id])).json().data).toMatchObject({ added: 1, people: [{ status: "attending" }] });
    expect(await invitations(member2.id, id)).toBe(0);
  });
});

describe("a block", () => {
  it("drops the notification either way, and the answer reads the same as for anybody", async () => {
    const id = await createEvent(openGroup);
    const res = await invite(id, [blocker.id, blocked.id, outsider2.id]);
    expect(res.json().data.added).toBe(3);
    expect(await listed(id)).toEqual(expect.arrayContaining([blocker.id, blocked.id, outsider2.id]));
    expect(await invitations(blocker.id, id)).toBe(0);
    expect(await invitations(blocked.id, id)).toBe(0);
    expect(await invitations(outsider2.id, id)).toBe(1);
  });
});

describe("a closed group", () => {
  it("takes its members and silently nobody else", async () => {
    const id = await createEvent(closedGroup);
    const res = await invite(id, [member.id, outsider.id, member2.id]);
    expect(res.json().data.added).toBe(1);
    expect(await listed(id)).toEqual([member.id]);
    expect(await invitations(outsider.id, id)).toBe(0);
  });
});

describe("a members-only event", () => {
  it("in a public group takes its members, never a stranger (P1)", async () => {
    const id = await createEvent(openGroup, { isPrivate: true });
    const res = await invite(id, [outsider.id, member2.id]);
    expect(res.json().data.added).toBe(1);
    expect(await listed(id)).toEqual([member2.id]);
    expect(await invitations(outsider.id, id)).toBe(0);
  });

  it("in a sub-group for its parent's members only, never a stranger (P2)", async () => {
    const sub = await createGroup({
      privacyLevel: "public_group",
      parentId: closedGroup.id,
      audience: "members_only",
      slug: uniq("sub"),
    });
    await createMembership(host.id, sub.id, { role: "admin" });
    const id = await createEvent(sub);
    expect((await invite(id, [outsider2.id])).json().data.added).toBe(0);
    expect(await invitations(outsider2.id, id)).toBe(0);
  });
});

describe("a co-host group the organizer is not in", () => {
  it("says nothing about who is in it (P3)", async () => {
    const secret = await createGroup({ privacyLevel: "secret_group", slug: uniq("hemmelig") });
    const x = await createUser({ name: "Hemmelig X" });
    await createMembership(x.id, secret.id);
    const id = await createEvent(closedGroup);
    await admin`INSERT INTO event_groups (event_id, group_id) VALUES (${id}, ${secret.id})`;
    expect((await invite(id, [x.id])).json().data.added).toBe(0);
    expect((await invite(id, [member.id])).json().data.added).toBe(1);
  });
});

describe("the other organizers", () => {
  it("a co-editor invites", async () => {
    const id = await createEvent(openGroup);
    await admin`INSERT INTO event_editors (event_id, user_id) VALUES (${id}, ${member2.id})`;
    const res = await invite(id, [outsider.id], member2);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.added).toBe(1);
  });

  it("an admin of a co-host group invites", async () => {
    const coHost = await createGroup({ privacyLevel: "public_group", slug: uniq("medvaert") });
    const coAdmin = await createUser({ name: "Medvaert" });
    await createMembership(coAdmin.id, coHost.id, { role: "admin" });
    cookies[coAdmin.id] = await signIn(coAdmin.id);
    const id = await createEvent(openGroup);
    await admin`INSERT INTO event_groups (event_id, group_id) VALUES (${id}, ${coHost.id})`;
    const res = await invite(id, [outsider.id], coAdmin);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.added).toBe(1);
  });
});

describe("sends at once", () => {
  it("add the person once and tell them once (P4)", async () => {
    const id = await createEvent(openGroup);
    const sends = await Promise.all([invite(id, [member2.id]), invite(id, [member2.id]), invite(id, [member2.id])]);
    expect(sends.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    expect(sends.map((r) => r.json().data.added as number).sort()).toEqual([0, 0, 1]);
    expect(await invitations(member2.id, id)).toBe(1);
  });
});

describe("strangers", () => {
  it("are 30 a rolling day per organizer; contacts and fellow members are not counted", async () => {
    const busy = await createUser({ name: "Travl" });
    const group = await createGroup({ privacyLevel: "public_group", slug: uniq("travl") });
    const fellow = await createUser({ name: "Medlem Travl" });
    await createMembership(busy.id, group.id, { role: "admin" });
    await createMembership(fellow.id, group.id);
    const contact = await createUser({ name: "Kontakt Travl" });
    const [a, b] = busy.id < contact.id ? [busy.id, contact.id] : [contact.id, busy.id];
    await admin`INSERT INTO contacts (user_a_id, user_b_id) VALUES (${a}, ${b})`;
    await admin`
      INSERT INTO user_profiles (user_id, verified_at) VALUES (${busy.id}, now())
      ON CONFLICT (user_id) DO UPDATE SET verified_at = now()`;
    cookies[busy.id] = await signIn(busy.id);
    const strangers: SeededUser[] = [];
    for (let i = 0; i < 31; i++) strangers.push(await createUser({ name: `Fremmed ${i}` }));
    const res = await send("POST", "/api/v1/events", busy, {
      title: uniq("travl"),
      startsAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      groupIds: [group.id],
    });
    const id = res.json().data.id as number;

    // A send that could never fit is a 422, and keeps nothing.
    const tooMany = await invite(id, strangers.map((u) => u.id), busy);
    expect(tooMany.statusCode).toBe(422);
    expect(tooMany.headers["retry-after"]).toBeUndefined();
    expect(await admin`SELECT 1 FROM event_invitees WHERE event_id = ${id}`).toHaveLength(0);

    expect((await invite(id, strangers.slice(0, 30).map((u) => u.id), busy)).json().data.added).toBe(30);
    const over = await invite(id, [strangers[30]!.id, fellow.id], busy);
    expect(over.statusCode).toBe(429);
    expect(over.json().error.message).toMatch(/^Du kan højst invitere 30 personer om dagen/);
    expect(Number(over.headers["retry-after"])).toBeGreaterThan(0);
    // Nothing of the refused send was kept.
    const kept = await admin<{ user_id: string }[]>`SELECT user_id FROM event_invitees WHERE event_id = ${id}`;
    expect(kept.map((r) => Number(r.user_id))).not.toContain(fellow.id);
    expect(kept).toHaveLength(30);
    expect(await invitations(strangers[30]!.id, id)).toBe(0);

    const known = await invite(id, [fellow.id, contact.id], busy);
    expect(known.statusCode).toBe(200);
    expect(known.json().data.added).toBe(2);
  });
});

describe("fellow members", () => {
  it("are 200 named invites a rolling day in all, however big the group joined (B4)", async () => {
    const joiner = await createUser({ name: "Tilflytter" });
    const big = await createGroup({ privacyLevel: "public_group", slug: uniq("stor") });
    await createMembership(joiner.id, big.id, { role: "admin" });
    const crowd: number[] = [];
    for (let i = 0; i < 40; i++) {
      const u = await createUser({ name: `Medlem Stor ${i}` });
      await createMembership(u.id, big.id);
      crowd.push(u.id);
    }
    await admin`
      INSERT INTO user_profiles (user_id, verified_at) VALUES (${joiner.id}, now())
      ON CONFLICT (user_id) DO UPDATE SET verified_at = now()`;
    cookies[joiner.id] = await signIn(joiner.id);
    const event = async () =>
      (
        await send("POST", "/api/v1/events", joiner, {
          title: uniq("stor"),
          startsAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
          groupIds: [big.id],
        })
      ).json().data.id as number;

    // Fellow members are no strangers: five sends of 40 pass the 30-a-day cap.
    for (let i = 0; i < 5; i++) {
      const res = await invite(await event(), crowd, joiner);
      expect(res.statusCode).toBe(200);
      expect(res.json().data.added).toBe(40);
    }
    const sixth = await event();
    const over = await invite(sixth, crowd.slice(0, 1), joiner);
    expect(over.statusCode).toBe(429);
    expect(over.json().error.message).toMatch(/^Du kan højst invitere 200 personer om dagen/);
    expect(Number(over.headers["retry-after"])).toBeGreaterThan(0);
    expect(await admin`SELECT 1 FROM event_invitees WHERE event_id = ${sixth}`).toHaveLength(0);
  });
});

describe("an invite-only event", () => {
  it("opens to a named invitee exactly as to an invited address", async () => {
    const id = await createEvent(openGroup, { inviteOnly: true, isPrivate: true });
    expect((await get(`/api/v1/events/${id}`, outsider)).statusCode).toBe(404);
    expect((await invite(id, [outsider.id])).json().data.added).toBe(1);
    const page = await get(`/api/v1/events/${id}`, outsider);
    expect(page.statusCode).toBe(200);
    expect(page.json().data.can).toMatchObject({ rsvp: true, requestAttendance: false });
    // One of their own events: Mine's set (drizzle/0220, widened in 0228) has it.
    const mine = await get("/api/v1/events?whose=mine&limit=100", outsider);
    expect(mine.statusCode, mine.body).toBe(200);
    expect((mine.json().data as { id: number }[]).map((e) => e.id)).toContain(id);
    expect((await send("PUT", `/api/v1/events/${id}/rsvp`, outsider, { status: "going" })).statusCode).toBe(200);
    expect((await get(`/api/v1/events/${id}/people-invites`, host)).json().data.people[0].status).toBe("attending");

    // Switching invite-only off withdraws the arm, as it does an address's.
    expect((await send("PUT", `/api/v1/events/${id}/rsvp`, outsider, { status: "not_going" })).statusCode).toBe(200);
    expect(
      (await app.inject({
        method: "PATCH",
        url: `/api/v1/events/${id}`,
        headers: { ...CLIENT, cookie: cookies[host.id]!, "idempotency-key": randomUUID() },
        payload: { inviteOnly: false },
      })).statusCode,
    ).toBe(200);
    expect((await get(`/api/v1/events/${id}`, outsider)).statusCode).toBe(404);
  });

  it("approves a pending request and says so instead of inviting", async () => {
    const id = await createEvent(openGroup, { inviteOnly: true });
    expect((await send("PUT", `/api/v1/events/${id}/attendance-request`, requester, {})).statusCode).toBe(200);
    const res = await invite(id, [requester.id]);
    expect(res.json().data).toMatchObject({ added: 1, autoApproved: 1, people: [{ status: "attending" }] });
    expect(await invitations(requester.id, id)).toBe(0);
  });

  it("is not the e-mail list: replacing that keeps the names, and lists none of them", async () => {
    const id = await createEvent(openGroup, { inviteOnly: true });
    await invite(id, [outsider.id]);
    expect((await send("PUT", `/api/v1/events/${id}/invitees`, host, { emails: [] })).statusCode).toBe(200);
    expect(await listed(id)).toEqual([outsider.id]);
    expect((await get(`/api/v1/events/${id}/invitees`, host)).json().data.invitees).toEqual([]);
  });
});

describe("a groupless event", () => {
  it("is the organizer's to invite to, and not anybody they removed", async () => {
    const id = await createEvent(null);
    expect((await send("PUT", `/api/v1/events/${id}/removals/${outsider2.id}`, host)).statusCode).toBe(204);
    const res = await invite(id, [outsider.id, outsider2.id]);
    expect(res.json().data.added).toBe(1);
    expect(await listed(id)).toEqual([outsider.id]);
  });
});

describe("the account", () => {
  it("takes its invitations with it", async () => {
    const leaving = await createUser({ name: "Forlader" });
    const id = await createEvent(openGroup);
    expect((await invite(id, [leaving.id])).json().data.added).toBe(1);
    const fk = await admin<{ confdeltype: string }[]>`
      SELECT confdeltype FROM pg_constraint WHERE conname = 'event_invitees_user_id_users_id_fk'`;
    expect(fk[0]?.confdeltype).toBe("c");
  });
});

describe("taking an invite back", () => {
  it("takes the person off the list and out of an invite-only event; a re-invite lets them in, untold", async () => {
    const id = await createEvent(openGroup, { inviteOnly: true, isPrivate: true });
    expect((await invite(id, [outsider.id, member2.id])).json().data.added).toBe(2);
    expect((await get(`/api/v1/events/${id}`, outsider)).statusCode).toBe(200);

    const res = await takeBack(id, outsider.id);
    expect(res.statusCode).toBe(200);
    expect((res.json().data.people as { user: { id: number } }[]).map((p) => p.user.id)).toEqual([member2.id]);
    expect(await listed(id)).toEqual([member2.id]);
    expect((await get(`/api/v1/events/${id}`, outsider)).statusCode).toBe(404);
    const mine = await get("/api/v1/events?whose=mine&limit=100", outsider);
    expect((mine.json().data as { id: number }[]).map((e) => e.id)).not.toContain(id);
    // Not told, and what they were told stays.
    expect(await invitations(outsider.id, id)).toBe(1);

    const again = await invite(id, [outsider.id]);
    expect(again.statusCode).toBe(200);
    expect(again.json().data.added).toBe(1);
    expect(await listed(id)).toEqual(expect.arrayContaining([outsider.id, member2.id]));
    expect((await get(`/api/v1/events/${id}`, outsider)).statusCode).toBe(200);
    expect(await invitations(outsider.id, id)).toBe(1);
    expect(await admin`SELECT 1 FROM event_invitees WHERE event_id = ${id} AND user_id = ${outsider.id}`).toHaveLength(1);
    // Back on the list is on it: a second send is the usual no-op.
    expect((await invite(id, [outsider.id])).json().data.added).toBe(0);
  });

  it("removes nobody from the event: a yes, and a request the invite approved, stay going", async () => {
    const id = await createEvent(openGroup, { inviteOnly: true });
    const asker = await createUser({ name: "Spoerger To" });
    cookies[asker.id] = await signIn(asker.id);
    expect((await send("PUT", `/api/v1/events/${id}/attendance-request`, asker, {})).statusCode).toBe(200);
    expect((await invite(id, [outsider2.id, asker.id])).json().data).toMatchObject({ added: 2, autoApproved: 1 });
    expect((await send("PUT", `/api/v1/events/${id}/rsvp`, outsider2, { status: "going" })).statusCode).toBe(200);

    expect((await takeBack(id, outsider2.id)).statusCode).toBe(200);
    expect((await takeBack(id, asker.id)).json().data.people).toEqual([]);
    expect(await rsvpOf(id, outsider2.id)).toBe("going");
    expect(await rsvpOf(id, asker.id)).toBe("going");
  });

  it("is a no-op for somebody not on the list or already taken back", async () => {
    const id = await createEvent(openGroup);
    expect((await invite(id, [member2.id])).json().data.added).toBe(1);
    const never = await takeBack(id, outsider.id);
    expect(never.statusCode).toBe(200);
    expect(never.json().data.people).toHaveLength(1);
    expect((await takeBack(id, member2.id)).statusCode).toBe(200);
    const twice = await takeBack(id, member2.id);
    expect(twice.statusCode).toBe(200);
    expect(twice.json().data.people).toEqual([]);
  });

  it("is the organizers': anybody else is a 403, an event they cannot see a 404", async () => {
    const id = await createEvent(openGroup);
    await invite(id, [outsider.id]);
    expect((await takeBack(id, outsider.id, member)).statusCode).toBe(403);
    expect((await takeBack(id, outsider.id, outsider)).statusCode).toBe(403);
    expect(await listed(id)).toEqual([outsider.id]);
    const closed = await createEvent(closedGroup, { isPrivate: true });
    await invite(closed, [member.id]);
    expect((await takeBack(closed, member.id, outsider)).statusCode).toBe(404);
    expect(await listed(closed)).toEqual([member.id]);
  });

  it("refunds no cap, and the person taken back costs nothing to invite again", async () => {
    const taker = await createUser({ name: "Fortryder" });
    await admin`
      INSERT INTO user_profiles (user_id, verified_at) VALUES (${taker.id}, now())
      ON CONFLICT (user_id) DO UPDATE SET verified_at = now()`;
    cookies[taker.id] = await signIn(taker.id);
    const strangers: SeededUser[] = [];
    for (let i = 0; i < 31; i++) strangers.push(await createUser({ name: `Fortrudt ${i}` }));
    const created = await send("POST", "/api/v1/events", taker, {
      title: uniq("fortryd"),
      startsAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      groupless: true,
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().data.id as number;
    expect((await invite(id, strangers.slice(0, 30).map((u) => u.id), taker)).json().data.added).toBe(30);

    const taken = await takeBack(id, strangers[0]!.id, taker);
    expect(taken.statusCode).toBe(200);
    expect(taken.json().data.people).toHaveLength(29);
    const over = await invite(id, [strangers[30]!.id], taker);
    expect(over.statusCode).toBe(429);
    expect(await invitations(strangers[30]!.id, id)).toBe(0);

    const back = await invite(id, [strangers[0]!.id], taker);
    expect(back.statusCode).toBe(200);
    expect(back.json().data.added).toBe(1);
    expect(await invitations(strangers[0]!.id, id)).toBe(1);
    expect(await admin`SELECT 1 FROM event_invitees WHERE event_id = ${id}`).toHaveLength(30);
  });
});

describe("the picker (GET /users?invitableToEvent=)", () => {
  const tag = uniq("Pluk").replace(/[^A-Za-z]/g, "");
  let org: SeededUser;
  let pal: SeededUser; // a contact, in the closed group
  let fellow: SeededUser; // in the closed group only
  let friend: SeededUser; // a contact, not in the closed group
  let peer: SeededUser; // in the open group only
  let choosy: SeededUser; // in both groups, takes messages from contacts only ("Kun kontakter")
  let stranger: SeededUser; // no group, no contact, takes messages from anybody
  let closed: SeededGroup;
  let open: SeededGroup;

  const offered = async (query: string, who: SeededUser = org) => {
    const res = await get(`/api/v1/users?messageableBy=me&limit=100${query}`, who);
    expect(res.statusCode).toBe(200);
    return (res.json().data as { id: number }[]).map((u) => u.id);
  };

  const listedBy = async (eventId: number) =>
    ((await get(`/api/v1/events/${eventId}/people-invites`, org)).json().data.people as { user: { id: number } }[])
      .map((p) => p.user.id);

  /**
   * THE PICKER AGAINST THE SEND: whom a typed search offers, and whom a POST
   * of everybody then adds (it ends with them on the list). A browse offers
   * no stranger, so it must be inside what was added.
   */
  async function offeredThenAdded(id: number, scope = "messageableBy=me") {
    const everybody = [org, pal, fellow, friend, peer, choosy, stranger].map((u) => u.id);
    const res = await get(`/api/v1/users?${scope}&limit=100&invitableToEvent=${id}&q=${tag}`, org);
    expect(res.statusCode).toBe(200);
    const typed = (res.json().data as { id: number }[]).map((u) => u.id);
    const browsed = await offered(`&invitableToEvent=${id}`);
    const before = await listedBy(id);
    expect((await invite(id, everybody, org)).statusCode).toBe(200);
    const added = (await listedBy(id)).filter((u) => !before.includes(u)).sort();
    for (const u of browsed) expect(added).toContain(u);
    return { typed, added };
  }

  /** In `messageableBy=me`'s full scope the two are the same people. */
  async function offeredIsAdded(id: number, scope?: string) {
    const { typed, added } = await offeredThenAdded(id, scope);
    expect([...typed].sort()).toEqual(added);
    return typed;
  }

  async function eventBy(group: SeededGroup | null, extra: Record<string, unknown> = {}): Promise<number> {
    const res = await send("POST", "/api/v1/events", org, {
      title: uniq("pluk"),
      startsAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      ...(group ? { groupIds: [group.id] } : { groupless: true }),
      ...extra,
    });
    expect(res.statusCode).toBe(201);
    return res.json().data.id as number;
  }

  beforeAll(async () => {
    org = await createUser({ name: `Arrangoer ${tag}` });
    [pal, fellow, friend, peer, choosy, stranger] = [
      await createUser({ name: `Aase ${tag}` }),
      await createUser({ name: `Bent ${tag}` }),
      await createUser({ name: `Carl ${tag}` }),
      await createUser({ name: `Dorte ${tag}` }),
      await createUser({ name: `Erik ${tag}` }),
      await createUser({ name: `Frida ${tag}` }),
    ];
    // "Kun kontakter": the contact still takes an invite, the group peer not.
    for (const u of [friend, choosy]) {
      await admin`
        INSERT INTO user_profiles (user_id, who_can_message) VALUES (${u.id}, 'contacts')
        ON CONFLICT (user_id) DO UPDATE SET who_can_message = 'contacts'`;
    }
    await admin`
      INSERT INTO user_profiles (user_id, verified_at) VALUES (${org.id}, now())
      ON CONFLICT (user_id) DO UPDATE SET verified_at = now()`;
    closed = await createGroup({ privacyLevel: "private_group", slug: uniq("pluk-lukket") });
    open = await createGroup({ privacyLevel: "public_group", slug: uniq("pluk-aaben") });
    await createMembership(org.id, closed.id, { role: "admin" });
    await createMembership(org.id, open.id, { role: "admin" });
    await createMembership(pal.id, closed.id);
    await createMembership(fellow.id, closed.id);
    await createMembership(peer.id, open.id);
    await createMembership(choosy.id, closed.id);
    await createMembership(choosy.id, open.id);
    for (const c of [pal, friend]) {
      await admin`
        INSERT INTO contacts (user_a_id, user_b_id)
        VALUES (${Math.min(org.id, c.id)}, ${Math.max(org.id, c.id)})`;
    }
    for (const u of [org, fellow, peer]) cookies[u.id] = await signIn(u.id);
  });

  it("in a closed group offers its members only, contacts first, typed or not", async () => {
    const id = await eventBy(closed, { isPrivate: true });
    expect(await offered("")).toEqual(expect.arrayContaining([pal.id, fellow.id, friend.id, peer.id]));
    expect(await offered(`&invitableToEvent=${id}`)).toEqual([pal.id, fellow.id]);
    expect(await offered(`&invitableToEvent=${id}&q=${tag}`)).toEqual([pal.id, fellow.id]);
    // The send takes exactly whom the picker offered.
    expect((await invite(id, [pal.id, fellow.id, friend.id, peer.id], org)).json().data.added).toBe(2);
  });

  it("on an open or groupless event offers the picker's usual people", async () => {
    for (const id of [await eventBy(open), await eventBy(null)]) {
      expect(await offered(`&invitableToEvent=${id}`)).toEqual(await offered(""));
      expect(await offered(`&invitableToEvent=${id}&q=${tag}`)).toEqual(await offered(`&q=${tag}`));
    }
  });

  it("leaves out who is on the list or removed, and offers one taken back again", async () => {
    const id = await eventBy(null);
    expect((await invite(id, [friend.id, peer.id], org)).json().data.added).toBe(2);
    expect((await send("PUT", `/api/v1/events/${id}/removals/${fellow.id}`, org)).statusCode).toBe(204);
    const after = await offered(`&invitableToEvent=${id}&q=${tag}`);
    expect(after).toContain(pal.id);
    for (const u of [friend, peer, fellow, org]) expect(after).not.toContain(u.id);
    expect((await takeBack(id, friend.id, org)).statusCode).toBe(200);
    expect(await offered(`&invitableToEvent=${id}&q=${tag}`)).toEqual([pal.id, friend.id, stranger.id]);
  });

  it("offers exactly whom a send of everybody adds, in every scope", async () => {
    const everyone = [pal.id, friend.id, fellow.id, peer.id, stranger.id];
    // A closed group's members-only event: its members, less Kun kontakter's non-contact.
    expect(await offeredIsAdded(await eventBy(closed, { isPrivate: true }))).toEqual([pal.id, fellow.id]);
    // Invite-only there too: no stranger could open the closed group.
    expect(await offeredIsAdded(await eventBy(closed, { isPrivate: true, inviteOnly: true }))).toEqual([
      pal.id,
      fellow.id,
    ]);
    // Open, groupless, and members-only but invite-only in the open group (the
    // invite opens it): anybody the picker finds, a stranger once typed.
    expect(await offeredIsAdded(await eventBy(open))).toEqual(everyone);
    expect(await offeredIsAdded(await eventBy(null))).toEqual(everyone);
    expect(await offeredIsAdded(await eventBy(open, { isPrivate: true, inviteOnly: true }))).toEqual(everyone);
    // Removed, on the list, and one taken back.
    const id = await eventBy(null);
    expect((await invite(id, [peer.id, friend.id], org)).statusCode).toBe(200);
    expect((await send("PUT", `/api/v1/events/${id}/removals/${fellow.id}`, org)).statusCode).toBe(204);
    expect((await takeBack(id, friend.id, org)).statusCode).toBe(200);
    expect(await offeredIsAdded(id)).toEqual([pal.id, friend.id, stranger.id]);
    // A group's roster (`inGroup`, no messaging scope) asks the whole rule.
    expect(await offeredIsAdded(await eventBy(closed, { isPrivate: true }), `inGroup=${closed.id}`)).toEqual([
      pal.id,
      fellow.id,
    ]);
    // `sharedGroupsOnly` finds no stranger, and still refuses Kun kontakter's non-contact.
    const { typed, added } = await offeredThenAdded(await eventBy(open), "messageableBy=me&sharedGroupsOnly=true");
    expect(typed).toEqual([pal.id, friend.id, fellow.id, peer.id]);
    expect(added).toEqual([...typed, stranger.id].sort());
  });

  it("is the organizers': anybody else is a 403, an event they cannot see a 404", async () => {
    const id = await eventBy(closed, { isPrivate: true });
    expect((await get(`/api/v1/users?messageableBy=me&invitableToEvent=${id}`, fellow)).statusCode).toBe(403);
    expect((await get(`/api/v1/users?messageableBy=me&invitableToEvent=${id}`, peer)).statusCode).toBe(404);
    expect((await get(`/api/v1/users?messageableBy=me&invitableToEvent=999999999999999`, org)).statusCode).toBe(404);
  });
});
