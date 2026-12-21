import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { buildServer } from "../src/server.ts";
import { withData } from "../src/data/context.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createUser,
  uniq,
  type SeededUser,
} from "./factories.ts";
import { signIn } from "./groups-factories.ts";
import { seedEvent } from "./events-fixtures.ts";

/**
 * OSO-2360: `GET /events/map`, every event in the window the viewer may find
 * that has a map point, as a light dot.
 *
 * Every case reads a window of its own, centuries ahead (or behind, for
 * `past`), so the events other files leave in the shared database never reach
 * its assertions.
 */

type Pin = {
  id: number;
  title: string;
  startsAt: string;
  endsAt: string | null;
  point: { lat: number; lng: number };
  groupName: string | null;
  laterCount: number;
};
type MapBody = { data: Pin[]; meta: { capped?: boolean } };

const HERE = { lat: 56.7, lng: 11.55 };
const THERE = { lat: 55.68, lng: 12.57 };

let app: FastifyInstance;
let staff: SeededUser;
const cookies = new Map<number, string>();

let windowYear = 2200;
/** A fresh window: one year of its own, after 2200, or for `past` four centuries back. */
function window(past = false) {
  windowYear += 1;
  const year = past ? windowYear - 400 : windowYear;
  const from = new Date(`${year}-01-01T00:00:00Z`);
  const to = new Date(`${year + 1}-01-01T00:00:00Z`);
  return {
    q: `from=${from.toISOString()}&to=${to.toISOString()}`,
    at: (day: number, hour = 12) => new Date(Date.UTC(year, 0, day, hour)),
  };
}

async function user(name: string): Promise<SeededUser> {
  const u = await createUser({ name });
  cookies.set(u.id, await signIn(u.id));
  return u;
}

async function map(query: string, who?: SeededUser): Promise<MapBody> {
  const res = await app.inject({
    method: "GET",
    url: `/api/v1/events/map?${query}`,
    ...(who ? { headers: { cookie: cookies.get(who.id)! } } : {}),
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as MapBody;
}

const ids = (body: MapBody) => body.data.map((p) => p.id);

async function pinEvent(id: number, p: { lat: number; lng: number }) {
  await admin`UPDATE events SET location_lat = ${p.lat}, location_lng = ${p.lng} WHERE id = ${id}`;
}

async function group(
  privacyLevel: "public_group" | "private_group" | "secret_group",
  p: { lat: number; lng: number } | null,
) {
  const g = await createGroup({ privacyLevel, slug: uniq("kort") });
  if (p) await admin`UPDATE groups SET location_lat = ${p.lat}, location_lng = ${p.lng} WHERE id = ${g.id}`;
  return g;
}

/** Dates of one weekly series, each pinned at `HERE` unless `null`. */
async function seedSeries(author: SeededUser, groupId: number, starts: Date[], pinned = starts.map(() => true)) {
  const dates: number[] = [];
  for (const [i, startsAt] of starts.entries()) {
    const e = await seedEvent({ authorId: author.id, groupIds: [groupId], startsAt });
    if (pinned[i]) await pinEvent(e.id, HERE);
    dates.push(e.id);
  }
  await admin`UPDATE events SET series_id = ${dates[0]!}, series_repeat = 'weekly' WHERE id IN ${admin(dates)}`;
  return dates;
}

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  staff = await createUser({ name: "Platform", admin: true });
  cookies.set(staff.id, await signIn(staff.id));
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

describe("GET /events/map", () => {
  it("draws what the viewer may find that has a point: own pin, else a visible host group's", async () => {
    const w = window();
    const member = await user("Medlem");
    const outsider = await user("Udenfor");
    const open = await group("public_group", THERE);
    const bare = await group("public_group", null);
    const secret = await group("secret_group", HERE);
    for (const g of [open, bare, secret]) await createMembership(member.id, g.id);

    const own = await seedEvent({ authorId: member.id, groupIds: [open.id], startsAt: w.at(1) });
    await pinEvent(own.id, HERE);
    await admin`UPDATE events SET ends_at = ${w.at(1, 14)} WHERE id = ${own.id}`;
    const viaGroup = await seedEvent({ authorId: member.id, groupIds: [bare.id, open.id], startsAt: w.at(2) });
    const viaSecret = await seedEvent({ authorId: member.id, groupIds: [bare.id, secret.id], startsAt: w.at(3) });
    const nowhere = await seedEvent({ authorId: member.id, groupIds: [bare.id], startsAt: w.at(4) });
    const privateOne = await seedEvent({ authorId: member.id, groupIds: [open.id], startsAt: w.at(5), isPrivate: true });
    await pinEvent(privateOne.id, HERE);

    const asMember = await map(w.q, member);
    expect(ids(asMember)).toEqual([own.id, viaGroup.id, viaSecret.id, privateOne.id]);
    expect(asMember.data[0]).toEqual({
      id: own.id,
      title: own.title,
      startsAt: w.at(1).toISOString(),
      endsAt: w.at(1, 14).toISOString(),
      point: HERE,
      groupName: null,
      laterCount: 0,
    });
    expect(asMember.data[1]).toMatchObject({ point: THERE, groupName: open.name, endsAt: null });
    expect(asMember.data[2]).toMatchObject({ point: HERE, groupName: secret.name });
    expect(asMember.meta.capped).toBe(false);
    expect(ids(asMember)).not.toContain(nowhere.id);

    // Not a private event to a stranger, and never a Skjult group's pin: not
    // signed out, not to another member, not to platform staff.
    for (const who of [outsider, undefined, staff]) {
      expect(ids(await map(w.q, who))).toEqual([own.id, viaGroup.id]);
    }
  });

  it("draws a series once, at its first date on the map in the window, and counts the rest there", async () => {
    const w = window();
    const me = await user("Serie");
    const g = await group("public_group", null);
    await createMembership(me.id, g.id);
    // Date 1 has no point; dates 2-4 do; date 5 is after the window.
    const dates = await seedSeries(
      me,
      g.id,
      [w.at(1), w.at(8), w.at(15), w.at(22), w.at(400)],
      [false, true, true, true, true],
    );

    const body = await map(w.q, me);
    expect(ids(body)).toEqual([dates[1]]);
    expect(body.data[0]!.laterCount).toBe(2);

    // A window from the third date on: that date leads, one more after it.
    const later = new Date(w.at(15).getTime() - 3_600_000).toISOString();
    const rest = await map(`from=${later}&to=${w.at(23).toISOString()}`, me);
    expect(ids(rest)).toEqual([dates[2]]);
    expect(rest.data[0]!.laterCount).toBe(1);
  });

  it("walks back under past=true: newest first, a series at its newest date", async () => {
    const w = window(true);
    const me = await user("Tidligere");
    const g = await group("public_group", HERE);
    await createMembership(me.id, g.id);
    const single = await seedEvent({ authorId: me.id, groupIds: [g.id], startsAt: w.at(10) });
    const dates = await seedSeries(me, g.id, [w.at(1), w.at(8), w.at(15)]);

    const body = await map(`${w.q}&past=true`, me);
    expect(ids(body)).toEqual([dates[2], single.id]);
    expect(body.data[0]).toMatchObject({ laterCount: 2, groupName: null });
    expect(body.data[1]).toMatchObject({ laterCount: 0, groupName: g.name });
  });

  it("draws at most 2,000 and says so", async () => {
    const w = window();
    const me = await user("Mange");
    const g = await group("public_group", null);
    await admin`
      WITH made AS (
        INSERT INTO events (author_id, title, starts_at, location_lat, location_lng)
        SELECT ${me.id}, 'prik ' || n, ${w.at(1)}::timestamptz + n * interval '1 minute', ${HERE.lat}, ${HERE.lng}
          FROM generate_series(1, 2001) n
        RETURNING id)
      INSERT INTO event_groups (event_id, group_id) SELECT id, ${g.id} FROM made`;

    const body = await map(w.q);
    expect(body.data).toHaveLength(2000);
    expect(body.meta.capped).toBe(true);
    // The first 2,000 in the map's order.
    expect(body.data[1999]!.title).toBe("prik 2000");
  });

  it("reads the first 4,000 events with a point in its order, and says when it stopped there", async () => {
    const w = window();
    const insider = await user("Inde");
    const closed = await group("private_group", null);
    const open = await group("public_group", null);
    await createMembership(insider.id, closed.id);
    await admin`
      WITH made AS (
        INSERT INTO events (author_id, title, starts_at, location_lat, location_lng)
        SELECT ${insider.id}, 'lukket ' || n, ${w.at(1)}::timestamptz + n * interval '1 minute', ${HERE.lat}, ${HERE.lng}
          FROM generate_series(1, 4000) n
        RETURNING id)
      INSERT INTO event_groups (event_id, group_id) SELECT id, ${closed.id} FROM made`;
    const later = await seedEvent({ authorId: insider.id, groupIds: [open.id], startsAt: w.at(20) });
    await pinEvent(later.id, HERE);

    // A stranger's first 4,000 candidates are all the closed group's.
    const stranger = await map(w.q);
    expect(stranger.data).toEqual([]);
    expect(stranger.meta.capped).toBe(true);
    // From the later event on, it is there.
    expect(ids(await map(`from=${w.at(19).toISOString()}&to=${w.at(30).toISOString()}`))).toEqual([later.id]);
    const member = await map(w.q, insider);
    expect(member.data).toHaveLength(2000);
    expect(member.meta.capped).toBe(true);
  });

  it("takes the time window and nothing else", async () => {
    const bad = await app.inject({ method: "GET", url: "/api/v1/events/map?lat=56.1&lng=10.1" });
    expect(bad.statusCode).toBe(400);
    const backwards = await app.inject({
      method: "GET",
      url: "/api/v1/events/map?from=2201-02-01T00:00:00Z&to=2201-01-01T00:00:00Z",
    });
    expect(backwards.statusCode).toBe(422);
    const fields = (backwards.json() as { error: { fields: { path: string }[] } }).error.fields;
    expect(fields.map((f) => f.path)).toContain("to");
  });
});

describe("app_event_ids_placed (drizzle/0223)", () => {
  it("is SECURITY DEFINER with a pinned search_path", async () => {
    const [f] = await admin<{ prosecdef: boolean; proconfig: string[] | null }[]>`
      SELECT prosecdef, proconfig FROM pg_proc WHERE proname = 'app_event_ids_placed'`;
    expect(f?.prosecdef).toBe(true);
    expect(f?.proconfig ?? []).toContain("search_path=public, pg_temp");
  });

  it("starts from a Skjult group's pin for its members alone", async () => {
    const w = window();
    const member = await user("SkjultMedlem");
    const outsider = await user("SkjultUde");
    const secret = await group("secret_group", HERE);
    await createMembership(member.id, secret.id);
    const e = await seedEvent({ authorId: member.id, groupIds: [secret.id], startsAt: w.at(1) });
    const placed = (who: SeededUser) =>
      withData({ id: who.id, isStaff: false }, (ctx) =>
        ctx.tx.execute<{ n: number }>(sql`
          SELECT count(*)::int AS n
            FROM app_event_ids_placed(${w.at(0).toISOString()}::timestamptz, ${w.at(2).toISOString()}::timestamptz,
                                      false, 10) id
           WHERE id = ${e.id}`),
      );
    expect([...(await placed(member))][0]).toEqual({ n: 1 });
    expect([...(await placed(outsider))][0]).toEqual({ n: 0 });
  });
});
