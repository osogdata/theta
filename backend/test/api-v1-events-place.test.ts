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
import { seedEvent, seedRsvp } from "./events-fixtures.ts";

/**
 * OSO-2357: `GET /events` by Mine, by place and by distance.
 *
 * Every case lists in a time window of its own, decades ahead, so the events
 * other files leave in the shared database never reach its assertions. The
 * place is Anholt, where nothing else in the suite stands.
 */

type Ev = {
  id: number;
  mapPoint: { lat: number; lng: number; source: string; groupId: number | null; groupName: string | null } | null;
  distanceKm: number | null;
  series: { laterCount: number; laterOnList: number | null } | null;
};
type Page = {
  data: Ev[];
  page: { nextCursor: string | null };
  meta: {
    origin?: { point: { lat: number; lng: number }; label: string | null; approximate: boolean } | null;
    unplacedCount?: number;
    unplacedMore?: boolean;
  };
};

const ANHOLT = { lat: 56.7, lng: 11.55 };
/** About `km` north of Anholt. */
const north = (km: number) => ({ lat: ANHOLT.lat + km / 111.2, lng: ANHOLT.lng });
const AT = `lat=${ANHOLT.lat}&lng=${ANHOLT.lng}`;

let app: FastifyInstance;
let staff: SeededUser;
const cookies = new Map<number, string>();

let windowYear = 2060;
/** A fresh window: one year of its own. */
function window() {
  windowYear += 1;
  const from = new Date(`${windowYear}-01-01T00:00:00Z`);
  const to = new Date(`${windowYear + 1}-01-01T00:00:00Z`);
  return {
    q: `from=${from.toISOString()}&to=${to.toISOString()}`,
    at: (day: number, hour = 12) => new Date(Date.UTC(windowYear, 0, day, hour)),
  };
}

async function user(name: string): Promise<SeededUser> {
  const u = await createUser({ name });
  cookies.set(u.id, await signIn(u.id));
  return u;
}

async function list(url: string, who?: SeededUser): Promise<Page> {
  const res = await app.inject({
    method: "GET",
    url: `/api/v1/events?${url}`,
    ...(who ? { headers: { cookie: cookies.get(who.id)! } } : {}),
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as Page;
}

const ids = (page: Page) => page.data.map((e) => e.id);

async function pinEvent(id: number, p: { lat: number; lng: number }) {
  await admin`UPDATE events SET location_lat = ${p.lat}, location_lng = ${p.lng} WHERE id = ${id}`;
}

async function pinnedGroup(
  privacyLevel: "public_group" | "private_group" | "secret_group",
  p: { lat: number; lng: number } | null,
) {
  const g = await createGroup({ privacyLevel, slug: uniq("sted") });
  if (p) await admin`UPDATE groups SET location_lat = ${p.lat}, location_lng = ${p.lng} WHERE id = ${g.id}`;
  return g;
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

describe("?whose=mine", () => {
  it("keeps my groups' events and the ones I answered, created, organize or am invited to", async () => {
    const w = window();
    const me = await user("Mig");
    const other = await user("Anden");
    const mine = await pinnedGroup("public_group", null);
    const theirs = await pinnedGroup("public_group", null);
    await createMembership(me.id, mine.id);
    await createMembership(other.id, theirs.id);

    const inMyGroup = await seedEvent({ authorId: other.id, groupIds: [mine.id], startsAt: w.at(1) });
    const answered = await seedEvent({ authorId: other.id, groupIds: [theirs.id], startsAt: w.at(2) });
    await seedRsvp(answered.id, me.id, "interested");
    const declined = await seedEvent({ authorId: other.id, groupIds: [theirs.id], startsAt: w.at(3) });
    await seedRsvp(declined.id, me.id, "not_going");
    const created = await seedEvent({ authorId: me.id, groupIds: [theirs.id], startsAt: w.at(4) });
    const invited = await seedEvent({ authorId: other.id, groupIds: [theirs.id], startsAt: w.at(5) });
    await admin`UPDATE events SET invite_only = true WHERE id = ${invited.id}`;
    await admin`INSERT INTO event_invitees (event_id, email) VALUES (${invited.id}, ${me.email.toLowerCase()})`;
    const unrelated = await seedEvent({ authorId: other.id, groupIds: [theirs.id], startsAt: w.at(6) });
    // A groupless event I co-organize, not on Theta: findable to its organizers only.
    const [groupless] = await admin<{ id: number }[]>`
      INSERT INTO events (author_id, title, starts_at, groupless, is_public, open_signup)
      VALUES (${other.id}, ${uniq("uden")}, ${w.at(7)}, true, true, true) RETURNING id`;
    await admin`INSERT INTO event_editors (event_id, user_id) VALUES (${groupless!.id}, ${me.id})`;

    const got = ids(await list(`${w.q}&whose=mine`, me));
    expect(got).toEqual([inMyGroup.id, answered.id, created.id, invited.id, Number(groupless!.id)]);
    expect(got).not.toContain(declined.id);
    expect(got).not.toContain(unrelated.id);

    // Alle still has the unrelated public event; signed out, Mine is empty.
    expect(ids(await list(w.q, me))).toContain(unrelated.id);
    expect((await list(`${w.q}&whose=mine`)).data).toEqual([]);
  });

  it("drops a private event of a group I left, answer or not", async () => {
    const w = window();
    const me = await user("Forladt");
    const g = await pinnedGroup("public_group", null);
    await createMembership(me.id, g.id);
    const priv = await seedEvent({ authorId: me.id, groupIds: [g.id], isPrivate: true, startsAt: w.at(1) });
    const open = await seedEvent({ authorId: me.id, groupIds: [g.id], startsAt: w.at(2) });
    await seedRsvp(priv.id, me.id, "going");
    expect(ids(await list(`${w.q}&whose=mine`, me))).toEqual([priv.id, open.id]);

    await admin`DELETE FROM memberships WHERE user_id = ${me.id} AND group_id = ${g.id}`;
    // Still mine by authorship, but a private event needs the membership.
    expect(ids(await list(`${w.q}&whose=mine`, me))).toEqual([open.id]);
  });

  it("shows a series by its next date only, and counts the rest on Mine", async () => {
    const me = await user("Serie");
    const g = await pinnedGroup("public_group", null);
    await createMembership(me.id, g.id);
    const dates = await seedSeries(me, g.id, [null, null, null]);

    const page = await list("whose=mine&limit=100", me);
    const shown = page.data.filter((e) => dates.includes(e.id));
    expect(shown.map((e) => e.id)).toEqual([dates[0]]);
    expect(shown[0]!.series).toMatchObject({ laterCount: 2, laterOnList: 2 });

    // A window shows every date, and says nothing about the ones after.
    const from = new Date(Date.now() - 86_400_000).toISOString();
    const to = new Date(Date.now() + 60 * 86_400_000).toISOString();
    const windowed = (await list(`whose=mine&from=${from}&to=${to}&limit=100`, me)).data.filter((e) =>
      dates.includes(e.id),
    );
    expect(windowed.map((e) => e.id)).toEqual(dates);
    expect(windowed.every((e) => e.series?.laterOnList === null)).toBe(true);
    // Neither does the event page.
    const detail = await app.inject({ method: "GET", url: `/api/v1/events/${dates[0]}`, headers: { cookie: cookies.get(me.id)! } });
    expect((detail.json() as { data: Ev }).data.series?.laterOnList).toBeNull();
  });

  it("collapses by place: a date outside the radius neither hides the next nor counts", async () => {
    const me = await user("SerieSted");
    const g = await pinnedGroup("public_group", null);
    await createMembership(me.id, g.id);
    // Date 1 moved 30 km away on its own (scope=one); dates 2 and 3 near.
    const dates = await seedSeries(me, g.id, [north(30), north(2), north(2)]);

    const mine = (await list(`whose=mine&${AT}&within=10&limit=100`, me)).data.filter((e) => dates.includes(e.id));
    expect(mine.map((e) => e.id)).toEqual([dates[1]]);
    expect(mine[0]!.series).toMatchObject({ laterOnList: 1 });

    // Alle by distance collapses the same way, so a nearby series does not fill the page.
    const alle = (await list(`${AT}&within=10&sort=nearest&limit=100`, me)).data.filter((e) => dates.includes(e.id));
    expect(alle.map((e) => e.id)).toEqual([dates[1]]);
    expect(alle[0]!.series).toMatchObject({ laterOnList: 1 });
    // Alle by time does not collapse.
    const byTime = (await list(`${AT}&within=10&limit=100`, me)).data.filter((e) => dates.includes(e.id));
    expect(byTime.map((e) => e.id)).toEqual([dates[1], dates[2]]);
    expect(byTime.every((e) => e.series?.laterOnList === null)).toBe(true);
    // At 50 km date 1 is on the list again, and leads.
    const wide = (await list(`whose=mine&${AT}&within=50&limit=100`, me)).data.filter((e) => dates.includes(e.id));
    expect(wide.map((e) => e.id)).toEqual([dates[0]]);
    expect(wide[0]!.series).toMatchObject({ laterOnList: 2 });
  });

  it("counts on a window by distance only the dates inside the window", async () => {
    const me = await user("SerieVindue");
    const g = await pinnedGroup("public_group", null);
    await createMembership(me.id, g.id);
    // Dates 3, 10 and 17 days ahead, all near; the window ends after the second.
    const dates = await seedSeries(me, g.id, [north(2), north(2), north(2)]);
    const from = new Date(Date.now() - 86_400_000).toISOString();
    const to = new Date(Date.now() + 12 * 86_400_000).toISOString();

    for (const q of [`${AT}&sort=nearest`, `whose=mine&${AT}&sort=nearest`]) {
      const shown = (await list(`from=${from}&to=${to}&${q}&limit=100`, me)).data.filter((e) => dates.includes(e.id));
      expect(shown.map((e) => e.id), q).toEqual([dates[0]]);
      expect(shown[0]!.series, q).toMatchObject({ laterCount: 1, laterOnList: 1 });
    }
  });
});

describe("a series on a list that does not collapse", () => {
  it("counts every remaining date after this one, window or not", async () => {
    const me = await user("SerieHel");
    const g = await pinnedGroup("public_group", null);
    await createMembership(me.id, g.id);
    const day = 86_400_000;
    const dates: number[] = [];
    for (const d of [-15, -8, -1, 6, 13]) {
      dates.push((await seedEvent({ authorId: me.id, groupIds: [g.id], startsAt: new Date(Date.now() + d * day) })).id);
    }
    await admin`UPDATE events SET series_id = ${dates[0]!}, series_repeat = 'weekly' WHERE id IN ${admin(dates)}`;
    const later = async (q: string) =>
      new Map(
        (await list(`group=${g.id}&${q}&limit=100`, me)).data
          .filter((e) => dates.includes(e.id))
          .map((e) => [e.id, e.series]),
      );

    const past = await later("past=true");
    expect(past.get(dates[2]!)).toMatchObject({ laterCount: 2, laterOnList: null });
    expect(past.get(dates[1]!)).toMatchObject({ laterCount: 3, laterOnList: null });

    const from = new Date(Date.now() - 10 * day).toISOString();
    const to = new Date(Date.now() + 3 * day).toISOString();
    const windowed = await later(`from=${from}&to=${to}`);
    expect([...windowed.keys()]).toEqual([dates[1], dates[2]]);
    expect(windowed.get(dates[1]!)).toMatchObject({ laterCount: 3, laterOnList: null });
    expect(windowed.get(dates[2]!)).toMatchObject({ laterCount: 2, laterOnList: null });
  });
});

describe("a window with only an end", () => {
  it("reaches back as far as the list does: an event of mine two days ago", async () => {
    const me = await user("Tilbage");
    const g = await pinnedGroup("public_group", null);
    await createMembership(me.id, g.id);
    const gone = await seedEvent({ authorId: me.id, groupIds: [g.id], startsAt: new Date(Date.now() - 2 * 86_400_000) });
    await pinEvent(gone.id, north(1));
    const to = `to=${new Date(Date.now() + 86_400_000).toISOString()}&limit=100`;

    for (const q of [`${to}`, `${to}&whose=mine`, `${to}&${AT}`, `${to}&whose=mine&${AT}`, `${to}&${AT}&sort=nearest`]) {
      expect(ids(await list(q, me)), q).toContain(gone.id);
    }
  });
});

/** Three weekly dates of one series from three days ahead, each with a pin or none. */
async function seedSeries(
  author: SeededUser,
  groupId: number,
  pins: ({ lat: number; lng: number } | null)[],
): Promise<number[]> {
  const soon = Date.now() + 3 * 86_400_000;
  const dates: number[] = [];
  for (const [i, pin] of pins.entries()) {
    const e = await seedEvent({ authorId: author.id, groupIds: [groupId], startsAt: new Date(soon + i * 7 * 86_400_000) });
    if (pin) await pinEvent(e.id, pin);
    dates.push(e.id);
  }
  // A series is named by its first date's id, as `POST /events` names it.
  await admin`UPDATE events SET series_id = ${dates[0]!}, series_repeat = 'weekly' WHERE id IN ${admin(dates)}`;
  return dates;
}

describe("the map point", () => {
  it("is the event's pin, else its first visible host group's, never a Skjult group's to an outsider", async () => {
    const w = window();
    const owner = await user("Ejer");
    const outsider = await user("Udenfor");
    const secret = await pinnedGroup("secret_group", north(1));
    const bare = await pinnedGroup("public_group", null);
    const pinned = await pinnedGroup("public_group", north(3));
    await createMembership(owner.id, secret.id, { role: "admin" });
    await createMembership(owner.id, bare.id);
    await createMembership(owner.id, pinned.id);

    const own = await seedEvent({ authorId: owner.id, groupIds: [pinned.id], startsAt: w.at(1) });
    await pinEvent(own.id, north(2));
    const viaGroup = await seedEvent({ authorId: owner.id, groupIds: [bare.id, pinned.id], startsAt: w.at(2) });
    const viaSecret = await seedEvent({ authorId: owner.id, groupIds: [bare.id, secret.id], startsAt: w.at(3) });

    const asOutsider = await list(`${w.q}&${AT}&within=5`, outsider);
    expect(ids(asOutsider)).toEqual([own.id, viaGroup.id]);
    const byId = new Map(asOutsider.data.map((e) => [e.id, e]));
    expect(byId.get(own.id)?.mapPoint).toEqual({ ...north(2), source: "event", groupId: null, groupName: null });
    // Two co-hosts, only the second pinned: the event stands at, and names, the second.
    expect(byId.get(viaGroup.id)?.mapPoint).toEqual({
      ...north(3),
      source: "group",
      groupId: pinned.id,
      groupName: pinned.name,
    });
    expect(byId.get(own.id)?.distanceKm).toBeCloseTo(2, 1);

    // The Skjult co-host's pin places the event for its member alone.
    const asOwner = await list(`${w.q}&${AT}&within=5`, owner);
    expect(ids(asOwner)).toContain(viaSecret.id);
    const plain = await list(w.q, outsider);
    // Read without a place too, and from the event page.
    expect(plain.data.find((e) => e.id === viaGroup.id)?.mapPoint).toMatchObject({ groupId: pinned.id });
    const detail = await app.inject({
      method: "GET",
      url: `/api/v1/events/${viaGroup.id}`,
      headers: { cookie: cookies.get(outsider.id)! },
    });
    expect((detail.json() as { data: Ev }).data.mapPoint).toMatchObject({ groupId: pinned.id, groupName: pinned.name });
    expect(plain.data.find((e) => e.id === viaSecret.id)?.mapPoint).toBeNull();
    expect(plain.data.find((e) => e.id === viaSecret.id)?.distanceKm).toBeNull();
    // …and not for platform staff.
    expect(ids(await list(`${w.q}&${AT}&within=5`, staff))).not.toContain(viaSecret.id);
  });

  it("stands at the organizing group's pin, not at a nearer co-host's", async () => {
    const w = window();
    const owner = await user("Arrangoer");
    const farHost = await pinnedGroup("public_group", north(40));
    const nearCoHost = await pinnedGroup("public_group", north(1));
    await createMembership(owner.id, farHost.id, { role: "admin" });
    await createMembership(owner.id, nearCoHost.id);
    const e = await seedEvent({ authorId: owner.id, groupIds: [farHost.id, nearCoHost.id], startsAt: w.at(1) });
    await admin`UPDATE events SET host_group_id = ${farHost.id} WHERE id = ${e.id}`;

    expect(ids(await list(`${w.q}&${AT}&within=5`, owner))).toEqual([]);
    const wide = await list(`${w.q}&${AT}&within=50`, owner);
    expect(wide.data.map((x) => x.mapPoint)).toEqual([
      { ...north(40), source: "group", groupId: farHost.id, groupName: farHost.name },
    ]);
  });

  it("never hands platform staff a Skjult group's event through a place search", async () => {
    const w = window();
    const owner = await user("Skjult");
    const secret = await pinnedGroup("secret_group", north(1));
    await createMembership(owner.id, secret.id, { role: "admin" });
    const hidden = await seedEvent({ authorId: owner.id, groupIds: [secret.id], startsAt: w.at(1) });
    await pinEvent(hidden.id, north(1));

    for (const q of [`${w.q}&${AT}`, `${w.q}&${AT}&sort=nearest`, `${w.q}&placed=false`]) {
      expect(ids(await list(q, staff))).not.toContain(hidden.id);
    }
    expect(ids(await list(`${w.q}&${AT}`, owner))).toEqual([hidden.id]);
  });
});

describe("?lat=&lng=&within=", () => {
  it("keeps what is within the distance, says where from, and counts what has no place", async () => {
    const w = window();
    const me = await user("Sted");
    const g = await pinnedGroup("public_group", null);
    await createMembership(me.id, g.id);
    const near = await seedEvent({ authorId: me.id, groupIds: [g.id], startsAt: w.at(1) });
    await pinEvent(near.id, north(4));
    const far = await seedEvent({ authorId: me.id, groupIds: [g.id], startsAt: w.at(2) });
    await pinEvent(far.id, north(20));
    const nowhere = await seedEvent({ authorId: me.id, groupIds: [g.id], startsAt: w.at(3) });

    const five = await list(`${w.q}&${AT}&within=5&whose=mine`, me);
    expect(ids(five)).toEqual([near.id]);
    expect(five.meta.origin).toEqual({ point: ANHOLT, label: expect.any(String), approximate: false });
    expect(five.meta).toMatchObject({ unplacedCount: 1, unplacedMore: false });

    expect(ids(await list(`${w.q}&${AT}&within=25&whose=mine`, me))).toEqual([near.id, far.id]);
    // The default is 10 km.
    expect(ids(await list(`${w.q}&${AT}&whose=mine`, me))).toEqual([near.id]);
    // "Vis dem": the ones with no place, and no place meta.
    const unplaced = await list(`${w.q}&placed=false&whose=mine`, me);
    expect(ids(unplaced)).toEqual([nowhere.id]);
    expect(unplaced.meta).not.toHaveProperty("origin");
    expect(unplaced.meta).not.toHaveProperty("unplacedCount");
  });

  it("counts the unplaced to 100 and no further, on the first page only", async () => {
    const w = window();
    const me = await user("Mange");
    const g = await pinnedGroup("public_group", null);
    await createMembership(me.id, g.id);
    await admin`
      WITH made AS (
        INSERT INTO events (author_id, title, starts_at)
        SELECT ${me.id}, 'uden sted ' || n, ${w.at(1)}::timestamptz + n * interval '1 hour'
          FROM generate_series(1, 101) n
        RETURNING id)
      INSERT INTO event_groups (event_id, group_id) SELECT id, ${g.id} FROM made`;
    const placed = await seedEvent({ authorId: me.id, groupIds: [g.id], startsAt: w.at(2) });
    await pinEvent(placed.id, north(1));

    const first = await list(`${w.q}&${AT}&whose=mine&limit=1`, me);
    expect(ids(first)).toEqual([placed.id]);
    expect(first.meta).toMatchObject({ unplacedCount: 100, unplacedMore: true });

    const all = await list(`${w.q}&placed=false&whose=mine&limit=100`, me);
    expect(all.data).toHaveLength(100);
    expect(all.page.nextCursor).not.toBeNull();
  });
});

describe("the place's edges", () => {
  /** The point `km` due east of `origin` by great circle. */
  function east(origin: { lat: number; lng: number }, km: number) {
    const rad = Math.PI / 180;
    const dLng = (2 * Math.asin(Math.sin(km / (2 * 6371)) / Math.cos(origin.lat * rad))) / rad;
    return { lat: origin.lat, lng: Math.round((origin.lng + dLng) * 1e6) / 1e6 };
  }

  it.each([
    [ANHOLT, 10],
    [{ lat: 57.7, lng: 10.58 }, 50],
  ])("keeps a point due east at 0.97 of the distance, not at 1.03 (%o, %i km)", async (origin, within) => {
    const w = window();
    const me = await user("Kant");
    const g = await pinnedGroup("public_group", null);
    await createMembership(me.id, g.id);
    const inside = await seedEvent({ authorId: me.id, groupIds: [g.id], startsAt: w.at(1) });
    await pinEvent(inside.id, east(origin, 0.97 * within));
    const outside = await seedEvent({ authorId: me.id, groupIds: [g.id], startsAt: w.at(2) });
    await pinEvent(outside.id, east(origin, 1.03 * within));
    const page = await list(`${w.q}&lat=${origin.lat}&lng=${origin.lng}&within=${within}&whose=mine`, me);
    expect(ids(page)).toEqual([inside.id]);
  });

  it("does not count a Skjult group's unplaced event for platform staff", async () => {
    const w = window();
    const owner = await user("SkjultUden");
    const secret = await pinnedGroup("secret_group", null);
    await createMembership(owner.id, secret.id, { role: "admin" });
    await seedEvent({ authorId: owner.id, groupIds: [secret.id], startsAt: w.at(1) });
    expect((await list(`${w.q}&${AT}`, staff)).meta).toMatchObject({ unplacedCount: 0, unplacedMore: false });
    expect((await list(`${w.q}&${AT}`, owner)).meta).toMatchObject({ unplacedCount: 1, unplacedMore: false });
  });
});

describe("?sort=nearest", () => {
  it("pages by distance, then time, then id, across pages, ties included", async () => {
    const w = window();
    const me = await user("Naermest");
    const g = await pinnedGroup("public_group", null);
    await createMembership(me.id, g.id);
    // Ids chosen so time and id disagree: the later tie has the smallest id,
    // which a bound on (distance, id) alone would skip.
    const base = 700_000_000_000_000 + Math.floor(Math.random() * 1e9) * 100;
    const seed = async (offset: number, km: number, day: number) => {
      const id = base + offset;
      await admin`INSERT INTO events (id, author_id, title, starts_at) VALUES (${id}, ${me.id}, ${uniq("n")}, ${w.at(day)})`;
      await admin`INSERT INTO event_groups (event_id, group_id) VALUES (${id}, ${g.id})`;
      await pinEvent(id, north(km));
      return id;
    };
    const tieLater = await seed(1, 3, 6);
    const farthest = await seed(2, 8, 1);
    const tieA = await seed(5, 3, 5);
    const tieB = await seed(6, 3, 5);
    const nearest = await seed(9, 1, 9);
    const expected = [nearest, tieA, tieB, tieLater, farthest];

    const walked: number[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const q: string = `${w.q}&${AT}&sort=nearest&whose=mine&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const page = await list(q, me);
      walked.push(...ids(page));
      cursor = page.page.nextCursor;
      pages += 1;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(walked).toEqual(expected);

    // Soonest is time order, and a nearest cursor is no good there.
    expect(ids(await list(`${w.q}&${AT}&whose=mine`, me))).toEqual([farthest, tieA, tieB, tieLater, nearest]);
    const firstPage = await list(`${w.q}&${AT}&sort=nearest&whose=mine&limit=2`, me);
    const mismatch = await app.inject({
      method: "GET",
      url: `/api/v1/events?${w.q}&lat=56.71&lng=11.55&sort=nearest&whose=mine&limit=2&cursor=${encodeURIComponent(firstPage.page.nextCursor!)}`,
      headers: { cookie: cookies.get(me.id)! },
    });
    expect(mismatch.statusCode).toBe(400);
  });
});

describe("?past=true&sort=nearest", () => {
  it("pages by distance, then newest first, across pages, and reaches back a year", async () => {
    const me = await user("Fortid");
    const g = await pinnedGroup("public_group", null);
    await createMembership(me.id, g.id);
    const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);
    const seed = async (km: number, ago: number) => {
      const e = await seedEvent({ authorId: me.id, groupIds: [g.id], startsAt: daysAgo(ago) });
      await pinEvent(e.id, north(km));
      return e.id;
    };
    const nearOld = await seed(1, 200);
    const nearNew = await seed(1, 10);
    const midA = await seed(3, 30);
    const midB = await seed(3, 20);
    const far = await seed(6, 5);
    await seed(1, 400); // more than a year ago: out of reach
    await seed(1, -5); // upcoming: not Tidligere
    const expected = [nearNew, nearOld, midB, midA, far];

    const walked: number[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const q: string = `past=true&${AT}&sort=nearest&whose=mine&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const page = await list(q, me);
      walked.push(...ids(page));
      cursor = page.page.nextCursor;
      pages += 1;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(walked).toEqual(expected);
  });
});

describe("?near=profile", () => {
  async function withArea(area: string) {
    const u = await user("Profil");
    await admin`INSERT INTO user_profiles (user_id, base_location) VALUES (${u.id}, ${area})
      ON CONFLICT (user_id) DO UPDATE SET base_location = excluded.base_location`;
    return u;
  }

  it("searches around a kommune or a postnummer, approximately, and ignores a region", async () => {
    const w = window();
    const host = await user("Vaert");
    const g = await pinnedGroup("public_group", null);
    await createMembership(host.id, g.id);
    // Aarhus C's centre and the far side of the country.
    const aarhus = await seedEvent({ authorId: host.id, groupIds: [g.id], startsAt: w.at(1) });
    await pinEvent(aarhus.id, { lat: 56.155, lng: 10.205 });
    const cph = await seedEvent({ authorId: host.id, groupIds: [g.id], startsAt: w.at(2) });
    await pinEvent(cph.id, { lat: 55.676, lng: 12.568 });

    const kommune = await list(`${w.q}&near=profile&within=25`, await withArea("kommune:0751"));
    expect(kommune.meta.origin).toMatchObject({ label: "Aarhus Kommune", approximate: true });
    expect(ids(kommune)).toContain(aarhus.id);
    expect(ids(kommune)).not.toContain(cph.id);

    const postnummer = await list(`${w.q}&near=profile&within=10`, await withArea("postnummer:8000"));
    expect(postnummer.meta.origin).toMatchObject({ label: "8000 Aarhus C", approximate: true });
    expect(ids(postnummer)).toEqual([aarhus.id]);

    // A region is too wide: no place, and nearest falls back to soonest.
    const region = await list(`${w.q}&near=profile&sort=nearest`, await withArea("region:1082"));
    expect(region.meta.origin).toBeNull();
    expect(region.meta).not.toHaveProperty("unplacedCount");
    expect(ids(region)).toEqual(expect.arrayContaining([aarhus.id, cph.id]));
    expect(region.data.every((e) => e.distanceKm === null)).toBe(true);

    // Signed out there is no profile either.
    expect((await list(`${w.q}&near=profile`)).meta.origin).toBeNull();
  });
});

describe("validation", () => {
  // A value the query schema refuses is the framework's 400; a combination
  // the handler refuses is a 422. Both name the field.
  it.each([
    ["lat=56.1", 422, "lng"],
    ["lng=10.1", 422, "lat"],
    ["lat=56.1&lng=10.1&near=profile", 422, "near"],
    ["sort=nearest", 422, "sort"],
    ["placed=false&near=profile", 422, "placed"],
    ["placed=false&lat=56.1&lng=10.1", 422, "placed"],
    ["lat=60&lng=10", 400, "lat"],
    ["lat=56&lng=20", 400, "lng"],
    ["within=7&lat=56.1&lng=10.1", 400, "within"],
    ["whose=all", 400, "whose"],
  ])("refuses %s with %i on `%s`", async (q, status, field) => {
    const res = await app.inject({ method: "GET", url: `/api/v1/events?${q}` });
    expect(res.statusCode, res.body).toBe(status);
    const fields = (res.json() as { error: { fields: { path: string }[] } }).error.fields;
    expect(fields.map((f) => f.path)).toContain(field);
  });
});

describe("the definer functions (drizzle/0220)", () => {
  it("are SECURITY DEFINER with a pinned search_path", async () => {
    const names = ["app_event_group_pin", "app_event_ids_near", "app_event_ids_unplaced", "app_user_mine_event_ids"];
    const fns = await admin<{ proname: string; prosecdef: boolean; proconfig: string[] | null }[]>`
      SELECT proname, prosecdef, proconfig FROM pg_proc WHERE proname IN ${admin(names)} ORDER BY proname`;
    expect(fns.map((f) => f.proname)).toEqual([...names].sort());
    for (const f of fns) {
      expect(f.prosecdef, f.proname).toBe(true);
      expect(f.proconfig ?? [], f.proname).toContain("search_path=public, pg_temp");
    }
  });

  it("start a place search from a Skjult group's pin for its members alone", async () => {
    const w = window();
    const member = await user("Medlem");
    const outsider = await user("Ude");
    const secret = await pinnedGroup("secret_group", north(1));
    await createMembership(member.id, secret.id);
    const e = await seedEvent({ authorId: member.id, groupIds: [secret.id], startsAt: w.at(1) });
    const near = (who: SeededUser) =>
      withData({ id: who.id, isStaff: false }, (ctx) =>
        ctx.tx.execute<{ n: number }>(sql`
          SELECT count(*)::int AS n
            FROM app_event_ids_near(${ANHOLT.lat - 1}, ${ANHOLT.lat + 1}, ${ANHOLT.lng - 1}, ${ANHOLT.lng + 1},
                                    ${w.at(0).toISOString()}::timestamptz, ${w.at(2).toISOString()}::timestamptz) id
           WHERE id = ${e.id}`),
      );
    expect([...(await near(member))][0]).toEqual({ n: 1 });
    expect([...(await near(outsider))][0]).toEqual({ n: 0 });
  });

  it("answer nothing about somebody else's Mine or pins", async () => {
    const w = window();
    const me = await user("Spoerger");
    const other = await user("Anden");
    const secret = await pinnedGroup("secret_group", north(1));
    await createMembership(other.id, secret.id);
    const e = await seedEvent({ authorId: other.id, groupIds: [secret.id], startsAt: w.at(1) });
    const asMe = await withData({ id: me.id, isStaff: false }, (ctx) =>
      ctx.tx.execute<{ n: number; p: number }>(sql`
        SELECT (SELECT count(*)::int FROM app_user_mine_event_ids(${other.id}::bigint, NULL, NULL)) AS n,
               (SELECT count(*)::int FROM app_event_group_pin(${e.id}::bigint, NULL, ${other.id}::bigint)) AS p`),
    );
    expect([...asMe][0]).toEqual({ n: 0, p: 0 });
    const asOther = await withData({ id: other.id, isStaff: false }, (ctx) =>
      ctx.tx.execute<{ p: number }>(sql`
        SELECT count(*)::int AS p FROM app_event_group_pin(${e.id}::bigint, NULL, ${other.id}::bigint)`),
    );
    expect([...asOther][0]).toEqual({ p: 1 });
  });
});

describe("?attending=me starts from the viewer's own events (drizzle/0226)", () => {
  it("is SECURITY DEFINER with a pinned search_path", async () => {
    const [f] = await admin<{ prosecdef: boolean; proconfig: string[] | null }[]>`
      SELECT prosecdef, proconfig FROM pg_proc WHERE proname = 'app_user_attending_event_ids'`;
    expect(f?.prosecdef).toBe(true);
    expect(f?.proconfig ?? []).toContain("search_path=public, pg_temp");
  });

  it("lists what the viewer answered or created, and nothing about somebody else's", async () => {
    const w = window();
    const me = await user("Deltager");
    const other = await user("Anden");
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("del") });
    await createMembership(me.id, g.id);
    await createMembership(other.id, g.id);
    const going = await seedEvent({ authorId: other.id, groupIds: [g.id], startsAt: w.at(1) });
    const interested = await seedEvent({ authorId: other.id, groupIds: [g.id], startsAt: w.at(2) });
    const declined = await seedEvent({ authorId: other.id, groupIds: [g.id], startsAt: w.at(3) });
    const created = await seedEvent({ authorId: me.id, groupIds: [g.id], startsAt: w.at(4) });
    const createdThenDeclined = await seedEvent({ authorId: me.id, groupIds: [g.id], startsAt: w.at(5) });
    await seedEvent({ authorId: other.id, groupIds: [g.id], startsAt: w.at(6) });
    await seedRsvp(going.id, me.id, "going");
    await seedRsvp(interested.id, me.id, "interested");
    await seedRsvp(declined.id, me.id, "not_going");
    await seedRsvp(createdThenDeclined.id, me.id, "not_going");

    expect(ids(await list(`attending=me&${w.q}&limit=100`, me))).toEqual([going.id, interested.id, created.id]);

    // The set is ids for the session's own user alone (0184's guard).
    const asOther = await withData({ id: other.id, isStaff: false }, (ctx) =>
      ctx.tx.execute<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM app_user_attending_event_ids(${me.id}::bigint, NULL, NULL)`),
    );
    expect([...asOther][0]).toEqual({ n: 0 });
  });
});
