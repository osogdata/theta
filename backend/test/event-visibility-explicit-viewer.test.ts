import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { withData, type DataContext } from "../src/data/context.ts";
import { closeSystemData, withSystemData } from "../src/data/notifications.ts";
import { eventListed } from "../src/db/visibility.ts";
import { admin, closeFactories, createGroup, createMembership, createUser } from "./factories.ts";
import { seedEvent } from "./events-fixtures.ts";

/**
 * THE VIEWER IS THE ONE PASSED IN, NOT THE SESSION'S (drizzle/0184).
 *
 * `eventListed` asks `app_user_sees_event_groups` and `app_user_is_invited`
 * instead of reading `event_groups` / `event_invitees` under RLS (the launch
 * evening's 2.2 s event list). Jobs under `withSystemData` (theta_owner, no
 * `app.user_id`) pass a recipient's id by hand, and must get that recipient's
 * answer: a session-based twin answered "no" for every private and
 * invite-only event there. And theta_app may not ask about anybody else.
 */
describe("event visibility for an explicit viewer", () => {
  let member: number;
  let stranger: number;
  let privateEvent: number;
  let invitedEvent: number;

  beforeAll(async () => {
    const author = await createUser();
    const m = await createUser();
    member = m.id;
    stranger = (await createUser()).id;
    const closed = await createGroup({ privacyLevel: "private_group" });
    const secret = await createGroup({ privacyLevel: "secret_group" });
    await createMembership(author.id, closed.id);
    await createMembership(author.id, secret.id);
    await createMembership(member, closed.id);
    privateEvent = (await seedEvent({ authorId: author.id, groupIds: [closed.id], isPrivate: true })).id;
    invitedEvent = (await seedEvent({ authorId: author.id, groupIds: [secret.id] })).id;
    await admin`UPDATE events SET invite_only = true WHERE id = ${invitedEvent}`;
    await admin`INSERT INTO event_invitees (event_id, email) VALUES (${invitedEvent}, ${m.email.toLowerCase()})`;
  });

  afterAll(async () => {
    await closeSystemData();
    await closeFactories();
  });

  const listed = async (ctx: DataContext, viewerId: number) => {
    const rows = await ctx.tx.execute<{ id: string }>(sql`
      SELECT e.id FROM events e
       WHERE e.id IN (${privateEvent}, ${invitedEvent})
         AND ${eventListed(sql`e.id`, sql`e.is_private`, viewerId)}
       ORDER BY e.id`);
    return [...rows].map((r) => Number(r.id));
  };

  it("lists the member's private and invite-only events in their own session", async () => {
    const ids = await withData({ id: member, isStaff: false }, (ctx) => listed(ctx, member));
    expect(ids).toEqual([privateEvent, invitedEvent].sort((a, b) => a - b));
  });

  it("lists the same for a job that passes the member's id (no session viewer)", async () => {
    const ids = await withSystemData((ctx) => listed(ctx, member));
    expect(ids).toEqual([privateEvent, invitedEvent].sort((a, b) => a - b));
    expect(await withSystemData((ctx) => listed(ctx, stranger))).toEqual([]);
  });

  it("does not answer theta_app about another user", async () => {
    const ask = (ctx: DataContext) =>
      ctx.tx.execute<{ g: boolean | null; i: boolean | null }>(sql`
        SELECT app_user_sees_event_groups(${privateEvent}, ${member}::bigint, true) AS g,
               app_user_is_invited(${invitedEvent}, ${member}::bigint) AS i`);
    const asMember = [...(await withData({ id: member, isStaff: false }, ask))][0]!;
    expect(asMember).toEqual({ g: true, i: true });
    const asStranger = [...(await withData({ id: stranger, isStaff: false }, ask))][0]!;
    expect(asStranger.g).toBe(false);
    expect(asStranger.i).toBe(false);
  });
});
