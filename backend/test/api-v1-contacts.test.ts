import type { FastifyInstance } from "fastify";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contactsRepo, notificationsRepo } from "../src/data/index.ts";
import { MAX_OUTSTANDING_REQUESTS } from "../src/routes/v1/contacts.ts";
import { buildServer } from "../src/server.ts";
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
import { createSignedInUser, PASSWORD } from "./auth-helpers.ts";
import { jobQueue, QUEUES, RecordingQueue, setJobQueue } from "../src/modules/notifications/queue.ts";
import { withdrawContactRequestNotifications } from "../src/modules/notifications/producers.ts";

/**
 * KONTAKTER — OSO-2339. One `describe` per promise the backend makes:
 *
 *  1. A request reaches its recipient once, and only a verified sender sends.
 *  2. Accepting makes both contacts, and the sender hears it.
 *  3. A decline is silent, for 30 days, through withdraw-and-send too.
 *  4. The 200 cap, a mutual add, removal.
 *  5. A block ends it and reveals nothing.
 *  6. Contacts count for the DM gate and rank first in the pickers.
 *  7. A personal link makes no contact: only an accepted request does.
 *  8. Nobody else can read anybody's contacts.
 *  9. A request not accepted in 90 days goes, for both sides, as if withdrawn.
 *     A withdrawn one takes the recipient's bell row with it.
 * 10. Waiting requests roll up into one bell row.
 * 11. A block leaves both bells as a withdraw and a decline would.
 */

let app: FastifyInstance;
const CLIENT = { "x-theta-client": "theta-test/1.0" };
const cookies = new Map<number, string>();

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await notificationsRepo.closeSystemData();
  await closeFactories();
});

async function person(name: string, verified = true): Promise<SeededUser> {
  const user = await createUser({ name, email: `${uniq("kontakt")}@example.org` });
  if (verified) {
    await admin`
      INSERT INTO user_profiles (user_id, verified_at) VALUES (${user.id}, now())
      ON CONFLICT (user_id) DO UPDATE SET verified_at = now()`;
  }
  cookies.set(user.id, await signIn(user.id));
  return user;
}

function req(method: "GET" | "POST" | "PUT" | "DELETE", url: string, who: SeededUser | null, body?: unknown) {
  return app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { ...CLIENT, ...(who ? { cookie: cookies.get(who.id)! } : {}) },
    ...(body === undefined ? {} : { payload: body as object }),
  });
}

const dataOf = (res: { body: string }) => JSON.parse(res.body).data;

const add = (from: SeededUser, to: SeededUser) => req("POST", "/me/contact-requests", from, { userId: to.id });

async function stateOf(viewer: SeededUser, subject: SeededUser) {
  const profile = dataOf(await req("GET", `/users/${subject.id}`, viewer));
  return { state: profile.contactState as string, requestId: profile.contactRequestId as number | null };
}

async function told(userId: number, type: number) {
  const rows = await admin<{ n: string }[]>`
    SELECT count(*) AS n FROM notifications WHERE user_id = ${userId} AND notification_type = ${type}`;
  return Number(rows[0]!.n);
}

const REQUEST = 1041;
const ACCEPTED = 1042;

type Row = {
  notificationType: string;
  text: string;
  href: string;
  isRead: boolean;
  uniqueActorCount: number;
  template: { key: string; params: { contactRequestId?: number } };
};
const requestRows = async (who: SeededUser) =>
  (dataOf(await req("GET", "/notifications", who)) as Row[]).filter((n) => n.notificationType === "contact_request");
const badge = async (who: SeededUser) =>
  dataOf(await req("GET", "/me", who)).badges.unreadNotificationCount as number;
/** True when `to`'s one row from `from` is dated exactly at the request's `created_at` (the first notice). */
async function firstNotice(to: SeededUser, from: SeededUser) {
  const rows = await admin<{ same: boolean }[]>`
    SELECT n.created_at = r.created_at AS same
      FROM notifications n JOIN contact_requests r ON r.from_user_id = n.actor_id AND r.to_user_id = n.user_id
     WHERE n.user_id = ${to.id} AND n.actor_id = ${from.id} AND n.notification_type = ${REQUEST}`;
  return rows.length === 1 && rows[0]!.same;
}

describe("1. sending a request", () => {
  it("refuses an unverified sender, and an id that names nobody", async () => {
    const [ada, bo] = [await person("Ada Uverificeret", false), await person("Bo Modtager")];
    const refused = await add(ada, bo);
    expect(refused.statusCode).toBe(403);
    expect(JSON.parse(refused.body).error.code).toBe("identityVerificationRequired");
    expect((await req("POST", "/me/contact-requests", bo, { userId: 1 })).statusCode).toBe(404);
    expect((await add(bo, bo)).statusCode).toBe(422);
  });

  it("tells the recipient once, lists it on both sides, and a resend changes nothing", async () => {
    const [ada, bo] = [await person("Ada Afsender"), await person("Bo Modtager")];
    const sent = await add(ada, bo);
    expect(sent.statusCode).toBe(200);
    const { state, requestId } = dataOf(sent);
    expect(state).toBe("outgoing");
    expect(await told(bo.id, REQUEST)).toBe(1);

    expect(dataOf(await add(ada, bo))).toEqual({ state: "outgoing", requestId });
    expect(await told(bo.id, REQUEST)).toBe(1);

    expect(await stateOf(ada, bo)).toEqual({ state: "outgoing", requestId });
    expect(await stateOf(bo, ada)).toEqual({ state: "incoming", requestId });
    expect(await stateOf(ada, ada)).toEqual({ state: "none", requestId: null });

    const bos = dataOf(await req("GET", "/me/contacts", bo));
    expect(bos.incoming.map((r: { id: number; user: { id: number } }) => [r.id, r.user.id])).toEqual([[requestId, ada.id]]);
    const adas = dataOf(await req("GET", "/me/contacts", ada));
    expect(adas.outgoing.map((r: { user: { id: number } }) => r.user.id)).toEqual([bo.id]);

    const bell = dataOf(await req("GET", "/notifications", bo));
    const row = bell.find((n: { notificationType: string }) => n.notificationType === "contact_request");
    expect(row.text).toBe("Ada Afsender vil gerne være din kontakt");
    // The asker's profile, which answers the request too; not Kontakter on your own.
    expect(row.href).toBe(`/profil/${ada.id}`);
    expect(row.template.params.contactRequestId).toBe(requestId);
  });
});

describe("2. accepting", () => {
  it("makes both contacts, clears the request and tells the sender", async () => {
    const [ada, bo] = [await person("Ada Afsender"), await person("Bo Accepterer")];
    const { requestId } = dataOf(await add(ada, bo));
    expect((await req("POST", `/me/contact-requests/${requestId}/accept`, ada)).statusCode).toBe(404);

    const accepted = await req("POST", `/me/contact-requests/${requestId}/accept`, bo);
    expect(dataOf(accepted)).toEqual({ state: "contact", requestId: null });
    expect(await stateOf(ada, bo)).toEqual({ state: "contact", requestId: null });
    expect(await stateOf(bo, ada)).toEqual({ state: "contact", requestId: null });
    expect(await told(ada.id, ACCEPTED)).toBe(1);
    const bell = dataOf(await req("GET", "/notifications", ada));
    const row = bell.find((n: { notificationType: string }) => n.notificationType === "contact_accepted");
    expect(row.text).toBe("Bo Accepterer har accepteret din kontaktanmodning");
    expect(row.href).toBe(`/profil/${bo.id}`);

    const adas = dataOf(await req("GET", "/me/contacts", ada));
    expect(adas.contacts.map((c: { user: { id: number } }) => c.user.id)).toEqual([bo.id]);
    expect(adas.outgoing).toEqual([]);
    expect((await req("POST", `/me/contact-requests/${requestId}/accept`, bo)).statusCode).toBe(404);
  });

  it("accepts theirs when the other has already asked", async () => {
    const [ada, bo] = [await person("Ada Først"), await person("Bo Bagefter")];
    await add(ada, bo);
    expect(dataOf(await add(bo, ada)).state).toBe("contact");
    expect(await told(ada.id, ACCEPTED)).toBe(1);
  });

  it("reads the request's bell row once it is answered, any way (OSO-2340)", async () => {
    const unread = async (userId: number, actorId: number) => {
      const rows = await admin<{ n: string }[]>`
        SELECT count(*) AS n FROM notifications
         WHERE user_id = ${userId} AND actor_id = ${actorId}
           AND notification_type = ${REQUEST} AND NOT read`;
      return Number(rows[0]!.n);
    };
    const tag = uniq("Laest").replace(/[^A-Za-z]/g, "");
    const [ada, bo, cy, dan] = [
      await person(`Ada ${tag}`), await person(`Bo ${tag}`), await person(`Cy ${tag}`), await person(`Dan ${tag}`),
    ];

    // Accepted by id.
    await add(bo, ada);
    expect(await unread(ada.id, bo.id)).toBe(1);
    const { requestId } = await stateOf(ada, bo);
    expect((await req("POST", `/me/contact-requests/${requestId}/accept`, ada)).statusCode).toBe(200);
    expect(await unread(ada.id, bo.id)).toBe(0);

    // Declined by id.
    await add(cy, ada);
    const declined = await stateOf(ada, cy);
    expect((await req("POST", `/me/contact-requests/${declined.requestId}/decline`, ada)).statusCode).toBe(204);
    expect(await unread(ada.id, cy.id)).toBe(0);

    // Answered by adding them back.
    await add(dan, ada);
    expect(await unread(ada.id, dan.id)).toBe(1);
    await add(ada, dan);
    expect(await unread(ada.id, dan.id)).toBe(0);
    // Nobody else's rows move: Dan's own bell is untouched by Ada's reading.
    expect(await told(dan.id, ACCEPTED)).toBe(1);
  });

  /** OSO-1442: a request read on the web puts the phones' badge right, whichever way it was answered. */
  it("asks for the phones' badge sync when answering reads a request", async () => {
    const tag = uniq("Badge").replace(/[^A-Za-z]/g, "");
    const [ada, bo, cy, dan] = [
      await person(`Ada ${tag}`), await person(`Bo ${tag}`), await person(`Cy ${tag}`), await person(`Dan ${tag}`),
    ];
    await add(bo, ada);
    await add(cy, ada);
    await add(dan, ada);
    const before = jobQueue();
    const queue = new RecordingQueue();
    setJobQueue(queue);
    try {
      const accepted = await stateOf(ada, bo);
      expect((await req("POST", `/me/contact-requests/${accepted.requestId}/accept`, ada)).statusCode).toBe(200);
      const declined = await stateOf(ada, cy);
      expect((await req("POST", `/me/contact-requests/${declined.requestId}/decline`, ada)).statusCode).toBe(204);
      expect(dataOf(await add(ada, dan)).state).toBe("contact");
      expect(queue.for(QUEUES.badgeSync)).toEqual([{ userId: ada.id }, { userId: ada.id }, { userId: ada.id }]);
      // Nothing left to read: declining again is a 404 and moves no badge.
      expect((await req("POST", `/me/contact-requests/${declined.requestId}/decline`, ada)).statusCode).toBe(404);
      expect(queue.for(QUEUES.badgeSync)).toHaveLength(3);
    } finally {
      setJobQueue(before);
    }
  });

  it("declines a request from somebody since deactivated: gone from the list and the bell", async () => {
    const tag = uniq("Deaktiv").replace(/[^A-Za-z]/g, "");
    const [ada, bo] = [await person(`Ada ${tag}`), await person(`Bo ${tag}`)];
    await add(bo, ada);
    const { requestId } = await stateOf(ada, bo);
    await admin`UPDATE users SET active = false WHERE id = ${bo.id}`;
    const before = jobQueue();
    const queue = new RecordingQueue();
    setJobQueue(queue);
    try {
      const res = await req("POST", `/me/contact-requests/${requestId}/accept`, ada);
      expect(res.statusCode, res.body).toBe(200);
      expect(dataOf(res)).toMatchObject({ state: "none" });
      expect(queue.for(QUEUES.badgeSync)).toEqual([{ userId: ada.id }]);
      // Answered once: again is the same 404 as any request not waiting.
      expect((await req("POST", `/me/contact-requests/${requestId}/accept`, ada)).statusCode).toBe(404);
      expect(queue.for(QUEUES.badgeSync)).toHaveLength(1);
    } finally {
      setJobQueue(before);
    }
    expect(dataOf(await req("GET", "/me/contacts", ada)).incoming).toEqual([]);
    expect(await admin`
      SELECT 1 FROM notifications
       WHERE user_id = ${ada.id} AND actor_id = ${bo.id} AND notification_type = ${REQUEST} AND NOT read`).toHaveLength(0);
    expect(await admin`SELECT 1 FROM contacts WHERE user_a_id IN (${ada.id}, ${bo.id})`).toHaveLength(0);
  });
});

describe("3. a decline is silent", () => {
  it("still reads as sent, and holds off a resend for 30 days, withdrawn or not", async () => {
    const [ada, bo] = [await person("Ada Afvist"), await person("Bo Afviser")];
    const { requestId } = dataOf(await add(ada, bo));
    expect((await req("POST", `/me/contact-requests/${requestId}/decline`, bo)).statusCode).toBe(204);

    expect(await stateOf(ada, bo)).toEqual({ state: "outgoing", requestId });
    expect(await stateOf(bo, ada)).toEqual({ state: "none", requestId: null });
    expect(dataOf(await req("GET", "/me/contacts", bo)).incoming).toEqual([]);

    expect((await req("DELETE", `/me/contact-requests/${requestId}`, ada)).statusCode).toBe(204);
    expect((await stateOf(ada, bo)).state).toBe("none");
    // Withdrawn, its bell row went with it.
    expect(await told(bo.id, REQUEST)).toBe(0);
    expect(dataOf(await add(ada, bo)).state).toBe("outgoing");
    expect(await told(bo.id, REQUEST)).toBe(0);
    expect(dataOf(await req("GET", "/me/contacts", bo)).incoming).toEqual([]);

    // After the 30 days it is a request again, and they hear of it.
    await admin`UPDATE contact_requests SET declined_at = now() - interval '31 days',
                created_at = now() - interval '32 days', withdrawn_at = now() WHERE id = ${requestId}`;
    expect(dataOf(await add(ada, bo)).state).toBe("outgoing");
    expect(await told(bo.id, REQUEST)).toBe(1);
    expect((await stateOf(bo, ada)).state).toBe("incoming");
  });

  it("does not tell them again after a withdraw-and-send", async () => {
    const [ada, bo] = [await person("Ada Fortryder"), await person("Bo Modtager")];
    const { requestId } = dataOf(await add(ada, bo));
    await req("DELETE", `/me/contact-requests/${requestId}`, ada);
    expect((await stateOf(bo, ada)).state).toBe("none");
    expect(await told(bo.id, REQUEST)).toBe(0);
    // Told 10 days ago: inside the 30 days, so the resend pings nobody.
    await admin`UPDATE contact_requests SET created_at = now() - interval '10 days' WHERE id = ${requestId}`;
    const before = jobQueue();
    const queue = new RecordingQueue();
    setJobQueue(queue);
    try {
      expect(dataOf(await add(ada, bo))).toEqual({ state: "outgoing", requestId });
      // Without a second ping: no push, no e-mail, and the badge does not move.
      for (const delivery of [QUEUES.push, QUEUES.pushSummary, QUEUES.emailFlush, QUEUES.mail, QUEUES.badgeSync]) {
        expect(queue.for(delivery), delivery).toEqual([]);
      }
    } finally {
      setJobQueue(before);
    }
    // Waiting on Kontakter and the profile, and in the bell again, which the withdraw had emptied.
    expect((await stateOf(bo, ada)).state).toBe("incoming");
    expect(await admin`
      SELECT 1 FROM pending_notification_emails e JOIN notifications n ON n.id = e.notification_id
       WHERE n.user_id = ${bo.id}`).toHaveLength(0);
    const [row, ...rest] = await requestRows(bo);
    expect(rest).toEqual([]);
    // Told already: back READ and dated at that first notice, so the loop neither counts nor climbs.
    expect(row).toMatchObject({ isRead: true, href: `/profil/${ada.id}`, template: { params: { contactRequestId: requestId } } });
    expect(await badge(bo)).toBe(0);
    expect(await firstNotice(bo, ada)).toBe(true);
    // Sendt keeps the first date: not renotified, so R12's 90-day clock still runs from it.
    const sentAt = dataOf(await req("GET", "/me/contacts", ada)).outgoing[0].createdAt as string;
    expect(Date.now() - new Date(sentAt).getTime()).toBeGreaterThan(9 * 86_400_000);

    // Round again: the withdraw takes the row, the resend puts back one, never two.
    expect((await req("DELETE", `/me/contact-requests/${requestId}`, ada)).statusCode).toBe(204);
    expect(await told(bo.id, REQUEST)).toBe(0);
    expect(dataOf(await add(ada, bo)).state).toBe("outgoing");
    expect(dataOf(await add(ada, bo)).state).toBe("outgoing");
    expect(await told(bo.id, REQUEST)).toBe(1);
    expect(await badge(bo)).toBe(0);
  });

  it("puts a read row back read, at its first date, with the badge left alone", async () => {
    const [ada, bo] = [await person("Ada Igen"), await person("Bo Har Set Den")];
    const { requestId } = dataOf(await add(ada, bo));
    await admin`UPDATE contact_requests SET created_at = now() - interval '5 days' WHERE id = ${requestId}`;
    await admin`UPDATE notifications SET read = true, created_at = now() - interval '5 days'
                 WHERE user_id = ${bo.id} AND notification_type = ${REQUEST}`;
    expect(await badge(bo)).toBe(0);
    await req("DELETE", `/me/contact-requests/${requestId}`, ada);
    const before = jobQueue();
    const queue = new RecordingQueue();
    setJobQueue(queue);
    try {
      expect(dataOf(await add(ada, bo))).toEqual({ state: "outgoing", requestId });
      expect(queue.for(QUEUES.badgeSync)).toEqual([]);
      expect(queue.for(QUEUES.push)).toEqual([]);
    } finally {
      setJobQueue(before);
    }
    expect(await badge(bo)).toBe(0);
    expect(await requestRows(bo)).toEqual([expect.objectContaining({ isRead: true, href: `/profil/${ada.id}` })]);
    expect(await firstNotice(bo, ada)).toBe(true);
    // Kontakter still lists it.
    expect(dataOf(await req("GET", "/me/contacts", bo)).incoming).toHaveLength(1);
  });

  it("puts a request they were never told of back UNREAD, and the badge follows", async () => {
    const [ada, bo] = [await person("Ada Aldrig Fortalt"), await person("Bo Ved Intet")];
    const { requestId } = dataOf(await add(ada, bo));
    // The current createdAt came from a silent send (declined 40 days ago, resent 10 days ago while still
    // declined), then withdrawn: past the cooldown now, inside the no-ping window, and Bo was never told.
    await admin`UPDATE contact_requests SET declined_at = now() - interval '40 days',
                created_at = now() - interval '10 days', withdrawn_at = now() WHERE id = ${requestId}`;
    await admin`DELETE FROM notifications WHERE user_id = ${bo.id} AND notification_type = ${REQUEST}`;
    expect(await badge(bo)).toBe(0);
    const before = jobQueue();
    const queue = new RecordingQueue();
    setJobQueue(queue);
    try {
      expect(dataOf(await add(ada, bo))).toEqual({ state: "outgoing", requestId });
      // Still no push or e-mail, but the badge is told about the new unread row.
      for (const delivery of [QUEUES.push, QUEUES.pushSummary, QUEUES.emailFlush, QUEUES.mail]) {
        expect(queue.for(delivery), delivery).toEqual([]);
      }
      expect(queue.for(QUEUES.badgeSync)).toEqual([{ userId: bo.id }]);
    } finally {
      setJobQueue(before);
    }
    const [row, ...rest] = await requestRows(bo);
    expect(rest).toEqual([]);
    expect(row).toMatchObject({ isRead: false, href: `/profil/${ada.id}`, template: { params: { contactRequestId: requestId } } });
    expect(await badge(bo)).toBe(1);
    expect(await firstNotice(bo, ada)).toBe(false);
  });

  it("takes the recipient's bell row with a withdraw, and their badge follows", async () => {
    const tag = uniq("Tilbage").replace(/[^A-Za-z]/g, "");
    const [ada, bo, cy] = [await person(`Ada ${tag}`), await person(`Bo ${tag}`), await person(`Cy ${tag}`)];
    const { requestId } = dataOf(await add(ada, bo));
    const other = dataOf(await add(cy, bo)).requestId as number;
    const before = jobQueue();
    const queue = new RecordingQueue();
    setJobQueue(queue);
    try {
      expect((await req("DELETE", `/me/contact-requests/${requestId}`, ada)).statusCode).toBe(204);
      expect(queue.for(QUEUES.badgeSync)).toEqual([{ userId: bo.id }]);
      // A declined one's row was already read: it goes too, and no badge moves.
      expect((await req("POST", `/me/contact-requests/${other}/decline`, bo)).statusCode).toBe(204);
      queue.clear();
      expect((await req("DELETE", `/me/contact-requests/${other}`, cy)).statusCode).toBe(204);
      expect(queue.for(QUEUES.badgeSync)).toEqual([]);
    } finally {
      setJobQueue(before);
    }
    expect(await told(bo.id, REQUEST)).toBe(0);
    const bell = dataOf(await req("GET", "/notifications", bo));
    expect(bell.filter((n: { notificationType: string }) => n.notificationType === "contact_request")).toEqual([]);
  });
});

describe("3b. the sender's row reads the same, blocked or not", () => {
  it("moves createdAt on a resend after 30 days whether or not it goes anywhere", async () => {
    const sent: string[] = [];
    for (const blockIt of [false, true]) {
      const [ada, bo] = [await person(`Ada Orakel ${blockIt}`), await person(`Bo Orakel ${blockIt}`)];
      const { requestId } = dataOf(await add(ada, bo));
      await req("DELETE", `/me/contact-requests/${requestId}`, ada);
      await admin`UPDATE contact_requests SET created_at = now() - interval '40 days' WHERE id = ${requestId}`;
      if (blockIt) await req("PUT", `/me/blocks/${ada.id}`, bo);
      expect(dataOf(await add(ada, bo)).state).toBe("outgoing");
      sent.push(dataOf(await req("GET", "/me/contacts", ada)).outgoing[0].createdAt);
      expect(await told(bo.id, REQUEST)).toBe(blockIt ? 0 : 1);
    }
    // Both resends are stamped now, not 40 days ago: nothing tells the block.
    for (const at of sent) expect(Date.now() - new Date(at).getTime()).toBeLessThan(60_000);
  });
});

describe("3c. racing", () => {
  it("crossing adds make one contact and no 500", async () => {
    for (let i = 0; i < 5; i++) {
      const [ada, bo] = [await person(`Ada Kryds ${i}`), await person(`Bo Kryds ${i}`)];
      const [r1, r2] = await Promise.all([add(ada, bo), add(bo, ada)]);
      expect([r1.statusCode, r2.statusCode]).toEqual([200, 200]);
      expect([dataOf(r1).state, dataOf(r2).state].sort()).toEqual(["contact", "outgoing"]);
      expect((await stateOf(ada, bo)).state).toBe("contact");
      const left = await admin<{ n: number }[]>`
        SELECT count(*)::int AS n FROM contact_requests WHERE from_user_id IN (${ada.id}, ${bo.id})`;
      expect(left[0]!.n).toBe(0);
    }
  });

  it("three parallel sends tell once; three parallel accepts make one", async () => {
    const [ada, bo] = [await person("Ada Dobbelt"), await person("Bo Dobbelt")];
    const sends = await Promise.all([add(ada, bo), add(ada, bo), add(ada, bo)]);
    expect(sends.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    expect(await told(bo.id, REQUEST)).toBe(1);
    const { requestId } = dataOf(sends[0]!);
    const accepts = await Promise.all(
      [1, 2, 3].map(() => req("POST", `/me/contact-requests/${requestId}/accept`, bo)),
    );
    expect(accepts.map((r) => r.statusCode).sort()).toEqual([200, 404, 404]);
    expect(await told(ada.id, ACCEPTED)).toBe(1);
  });

  it("a block racing an accept never leaves a contact behind", async () => {
    for (let i = 0; i < 5; i++) {
      const [ada, bo] = [await person(`Ada Kapløb ${i}`), await person(`Bo Kapløb ${i}`)];
      const { requestId } = dataOf(await add(ada, bo));
      const [accepted, blocked] = await Promise.all([
        req("POST", `/me/contact-requests/${requestId}/accept`, bo),
        req("PUT", `/me/blocks/${bo.id}`, ada),
      ]);
      expect(accepted.statusCode).toBeLessThan(500);
      expect(blocked.statusCode).toBeLessThan(300);
      const [low, high] = [ada.id, bo.id].sort((a, b) => a - b) as [number, number];
      expect(await admin`SELECT 1 FROM contacts WHERE user_a_id = ${low} AND user_b_id = ${high}`).toHaveLength(0);
    }
  });

  it("refuses a third party, and the sender accepting their own", async () => {
    const [ada, bo, cy] = [await person("Ada Tredje"), await person("Bo Tredje"), await person("Cy Tredje")];
    const { requestId } = dataOf(await add(ada, bo));
    expect((await req("POST", `/me/contact-requests/${requestId}/decline`, cy)).statusCode).toBe(404);
    expect((await req("POST", `/me/contact-requests/${requestId}/decline`, ada)).statusCode).toBe(404);
    expect((await req("DELETE", `/me/contact-requests/${requestId}`, bo)).statusCode).toBe(404);
    expect((await req("POST", `/me/contact-requests/${requestId}/accept`, cy)).statusCode).toBe(404);
    await req("DELETE", `/me/contact-requests/${requestId}`, ada);
    expect((await req("POST", `/me/contact-requests/${requestId}/accept`, bo)).statusCode).toBe(404);
  });
});

describe("4. the cap, and removing", () => {
  it(`refuses one past ${MAX_OUTSTANDING_REQUESTS} outstanding requests, declined ones counted, until one is withdrawn`, async () => {
    const ada = await person("Ada Travl");
    // The cap's worth of strangers and Ada's requests to them in one statement, every other one declined.
    const seeded = await admin<{ id: string }[]>`
      WITH fill AS (
        INSERT INTO users (first_name, last_name, email)
        SELECT 'Fyld', n::text, ${uniq("fyld")} || '-' || n || '@example.org'
          FROM generate_series(1, ${MAX_OUTSTANDING_REQUESTS}) AS n
        RETURNING id)
      INSERT INTO contact_requests (from_user_id, to_user_id, declined_at)
      SELECT ${ada.id}, id, CASE WHEN id % 2 = 0 THEN now() END FROM fill
      RETURNING id`;
    expect(seeded).toHaveLength(MAX_OUTSTANDING_REQUESTS);

    const bo = await person("Bo Over Graensen");
    const refused = await add(ada, bo);
    expect(refused.statusCode).toBe(422);
    expect(JSON.parse(refused.body).error.message).toContain("mange ubesvarede anmodninger");

    expect((await req("DELETE", `/me/contact-requests/${seeded[0]!.id}`, ada)).statusCode).toBe(204);
    const sent = await add(ada, bo);
    expect(sent.statusCode).toBe(200);
    expect(dataOf(sent).state).toBe("outgoing");
  });

  it("removes for both, silently, and answers 204 for any id", async () => {
    const [ada, bo] = [await person("Ada Fjerner"), await person("Bo Fjernet")];
    await add(ada, bo);
    await add(bo, ada);
    expect((await req("DELETE", `/me/contacts/${bo.id}`, ada)).statusCode).toBe(204);
    expect((await stateOf(bo, ada)).state).toBe("none");
    expect(await told(bo.id, ACCEPTED)).toBe(0);
    expect((await req("DELETE", `/me/contacts/${bo.id}`, ada)).statusCode).toBe(204);
    expect((await req("DELETE", "/me/contacts/1", ada)).statusCode).toBe(204);
  });
});

describe("5. a block ends it and tells nothing", () => {
  it("removes the contact and leaves the blocked person's request reading as sent", async () => {
    const [ada, bo, cy] = [await person("Ada Blokerer"), await person("Bo Kontakt"), await person("Cy Anmoder")];
    await add(ada, bo);
    await add(bo, ada);
    const { requestId } = dataOf(await add(cy, ada));

    await req("PUT", `/me/blocks/${bo.id}`, ada);
    await req("PUT", `/me/blocks/${cy.id}`, ada);
    expect((await stateOf(bo, ada)).state).toBe("none");
    expect(await stateOf(cy, ada)).toEqual({ state: "outgoing", requestId });
    expect(dataOf(await req("GET", "/me/contacts", ada)).incoming).toEqual([]);

    // Asking again, either way, looks sent and reaches nobody.
    expect(dataOf(await add(bo, ada)).state).toBe("outgoing");
    expect(dataOf(await add(ada, bo)).state).toBe("outgoing");
    expect(dataOf(await add(ada, cy)).state).toBe("outgoing");
    expect((await stateOf(ada, bo)).state).toBe("outgoing");
    expect(await told(ada.id, REQUEST)).toBe(1);
    expect(await told(bo.id, REQUEST)).toBe(1);
    expect(await told(cy.id, REQUEST)).toBe(0);
  });
});

describe("6. the DM gate and the pickers", () => {
  it("lands a contact's first message in the inbox", async () => {
    const [ada, bo] = [await person("Ada Skriver"), await person("Bo Læser")];
    expect(dataOf(await req("GET", `/users/${bo.id}/messaging`, ada)).firstMessageIsRequest).toBe(true);
    await add(ada, bo);
    await add(bo, ada);
    expect(dataOf(await req("GET", `/users/${bo.id}/messaging`, ada)).firstMessageIsRequest).toBe(false);
  });

  it("lists contacts first, with nothing typed, and lets the group picker invite them", async () => {
    const tag = uniq("Picker").replace(/[^A-Za-z]/g, "");
    const ada = await person(`Ada ${tag}`);
    const [zed, bea] = [await person(`Zed ${tag}`), await person(`Bea ${tag}`)];
    const group = await createGroup({ privacyLevel: "public_group", name: uniq("Fælles") });
    await createMembership(ada.id, group.id, { role: "admin" });
    await createMembership(bea.id, group.id);
    await add(ada, zed);
    await add(zed, ada);

    const empty = dataOf(await req("GET", "/users?messageableBy=me", ada));
    const ids = empty.map((u: { id: number }) => u.id);
    expect(ids.indexOf(zed.id)).toBe(0);
    expect(ids).toContain(bea.id);
    expect(empty[0].isContact).toBe(true);
    expect(empty.find((u: { id: number }) => u.id === bea.id).isContact).toBe(false);

    const typed = dataOf(await req("GET", `/users?messageableBy=me&q=${tag}`, ada));
    expect(typed.map((u: { id: number }) => u.id).slice(0, 2)).toEqual([zed.id, bea.id]);

    const invitable = dataOf(await req("GET", "/users?messageableBy=me&sharedGroupsOnly=true", ada));
    expect(invitable.map((u: { id: number }) => u.id)).toContain(zed.id);
    const invited = await app.inject({
      method: "POST",
      url: `/api/v1/groups/${group.id}/invites`,
      headers: { ...CLIENT, cookie: cookies.get(ada.id)!, "idempotency-key": uniq("k") },
      payload: { userId: zed.id },
    });
    expect(invited.statusCode).toBe(201);
  });

  it("leaves a group's members out of its invite picker, by inGroup's rule (OSO-2343)", async () => {
    const tag = uniq("Ikke").replace(/[^A-Za-z]/g, "");
    const ada = await person(`Ada ${tag}`);
    const [member, outsider, peer] = [await person(`Mo ${tag}`), await person(`Ole ${tag}`), await person(`Pia ${tag}`)];
    const group = await createGroup({ privacyLevel: "private_group", name: uniq("Haven") });
    const other = await createGroup({ privacyLevel: "public_group", name: uniq("Klub") });
    await createMembership(ada.id, group.id, { role: "admin" });
    await createMembership(member.id, group.id);
    await createMembership(ada.id, other.id);
    await createMembership(peer.id, other.id);
    for (const c of [member, outsider]) {
      await add(ada, c);
      await add(c, ada);
    }

    const ids = async (url: string) => dataOf(await req("GET", url, ada)).map((u: { id: number }) => u.id);
    const base = "/users?messageableBy=me&sharedGroupsOnly=true";
    expect(await ids(base)).toEqual(expect.arrayContaining([member.id, outsider.id, peer.id]));
    const offered = await ids(`${base}&notInGroup=${group.id}`);
    expect(offered).toEqual(expect.arrayContaining([outsider.id, peer.id]));
    expect(offered).not.toContain(member.id);
    expect(offered).not.toContain(ada.id);
    expect(await ids(`${base}&notInGroup=${group.id}&q=${tag}`)).not.toContain(member.id);

    // Who the invitation would refuse is left out too, for somebody who may
    // invite there: its 422 would tell them anyway. Not for anybody else.
    const [invitee, asker, banned] = [await person(`Iv ${tag}`), await person(`As ${tag}`), await person(`Ba ${tag}`)];
    for (const c of [invitee, asker, banned]) {
      await add(ada, c);
      await add(c, ada);
    }
    await createMembership(invitee.id, group.id, { status: "invited" });
    await createMembership(asker.id, group.id, { status: "pending" });
    await createMembership(banned.id, group.id, { status: "banned" });
    const forAdmin = await ids(`${base}&notInGroup=${group.id}`);
    for (const c of [invitee, asker, banned]) expect(forAdmin).not.toContain(c.id);
    expect(forAdmin).toContain(outsider.id);
    // Mo is a plain member, and a private group lets only its admins invite.
    for (const c of [invitee, asker, banned]) {
      await add(member, c);
      await add(c, member);
    }
    const forMember = dataOf(await req("GET", `${base}&notInGroup=${group.id}`, member)).map((u: { id: number }) => u.id);
    for (const c of [invitee, asker, banned]) expect(forMember).toContain(c.id);

    // A group the viewer may not read is a 404, as for `inGroup`: no probing
    // a secret group's members by who drops out.
    const secret = await createGroup({ privacyLevel: "secret_group", name: uniq("Hemmelig") });
    await createMembership(outsider.id, secret.id);
    expect((await req("GET", `${base}&notInGroup=${secret.id}`, ada)).statusCode).toBe(404);
    expect((await req("GET", `${base}&inGroup=${secret.id}`, ada)).statusCode).toBe(404);
  });
});

describe("7. a personal link makes no contact (spec R1)", () => {
  it("opening someone's link signed in offers and makes nothing", async () => {
    const [ada, bo] = [await person("Ada Deler"), await person("Bo Åbner")];
    const created = await req("POST", "/me/invite-links", ada, { groupIds: [] });
    expect(created.statusCode).toBe(201);
    const minted = await req("POST", `/me/invite-links/${dataOf(created).id}/link`, ada);
    const token = (dataOf(minted).url as string).split("/").pop()!;

    const landing = await req("GET", `/personal-invite-links/token/${token}`, bo);
    expect(landing.statusCode).toBe(200);
    expect(Object.keys(dataOf(landing)).sort()).toEqual(["groups", "inviter", "message"]);
    expect((await req("POST", `/personal-invite-links/token/${token}/contact`, bo)).statusCode).toBe(404);
    expect((await req("POST", "/me/contact-link", ada)).statusCode).toBe(404);
    expect((await stateOf(ada, bo)).state).toBe("none");
  });
});

describe("8. nobody else's", () => {
  it("shows a contact row to its two people only, under RLS", async () => {
    const [ada, bo, eve] = [await person("Ada Privat"), await person("Bo Privat"), await person("Eve Nysgerrig")];
    await add(ada, bo);
    await add(bo, ada);
    const appDb = postgres(process.env.DATABASE_URL!, { max: 1, prepare: false });
    try {
      const seen = (viewer: number) =>
        appDb.begin(async (tx) => {
          await tx`SELECT set_config('app.user_id', ${String(viewer)}, true)`;
          return tx`SELECT 1 FROM contacts WHERE ${ada.id} IN (user_a_id, user_b_id)`;
        });
      expect(await seen(bo.id)).toHaveLength(1);
      expect(await seen(eve.id)).toHaveLength(0);
    } finally {
      await appDb.end();
    }
    expect((await stateOf(eve, ada)).state).toBe("none");
  });
});

describe("9. a request not accepted in 90 days goes (Niels, 2026-12-21)", () => {
  /** The nightly purge's step (runPurgeExpiredDataJob), on its own clock. */
  const sweep = () =>
    notificationsRepo.withSystemData(async (ctx) => {
      const gone = await contactsRepo.withdrawExpiredRequestsForJob(
        ctx,
        new Date(Date.now() - contactsRepo.REQUEST_EXPIRY_DAYS * 86_400_000),
        1000,
      );
      await withdrawContactRequestNotifications(ctx, gone);
      return gone.length;
    });
  const age = (id: number, days: number) =>
    admin`UPDATE contact_requests SET created_at = now() - make_interval(days => ${days}) WHERE id = ${id}`;
  const ids = (list: { id: number }[]) => list.map((r) => r.id);

  it("takes a pending and a declined one from both sides, as a withdraw would, and leaves an 89-day one", async () => {
    const tag = uniq("Udloeb").replace(/[^A-Za-z]/g, "");
    const [ada, bo, cy, dan] = [
      await person(`Ada ${tag}`), await person(`Bo ${tag}`), await person(`Cy ${tag}`), await person(`Dan ${tag}`),
    ];
    const pending = dataOf(await add(ada, bo)).requestId as number;
    const declined = dataOf(await add(cy, bo)).requestId as number;
    expect((await req("POST", `/me/contact-requests/${declined}/decline`, bo)).statusCode).toBe(204);
    const young = dataOf(await add(dan, bo)).requestId as number;
    await age(pending, 91);
    await age(declined, 91);
    await age(young, 89);

    const before = jobQueue();
    const queue = new RecordingQueue();
    setJobQueue(queue);
    try {
      expect(await sweep()).toBeGreaterThanOrEqual(2);
      // It tells nobody. Bo's unread row from Ada goes, so his badge follows; the
      // declined one's row was read. Other tests' leftovers may sync too.
      expect(queue.jobs.every((j) => j.queue === QUEUES.badgeSync)).toBe(true);
      expect(queue.for(QUEUES.badgeSync)).toContainEqual({ userId: bo.id });
    } finally {
      setJobQueue(before);
    }
    expect(await sweep()).toBe(0);

    // The senders: back to "Tilføj som kontakt", nothing in Sendt.
    expect(await stateOf(ada, bo)).toEqual({ state: "none", requestId: null });
    expect(await stateOf(cy, bo)).toEqual({ state: "none", requestId: null });
    expect(dataOf(await req("GET", "/me/contacts", ada)).outgoing).toEqual([]);
    expect(dataOf(await req("GET", "/me/contacts", cy)).outgoing).toEqual([]);
    // The recipient: only the young one waits, on Kontakter and the profile.
    expect(ids(dataOf(await req("GET", "/me/contacts", bo)).incoming)).toEqual([young]);
    expect(await stateOf(bo, ada)).toEqual({ state: "none", requestId: null });
    expect(await stateOf(bo, dan)).toEqual({ state: "incoming", requestId: young });
    expect(await stateOf(dan, bo)).toEqual({ state: "outgoing", requestId: young });
    // The bell rows went, as after a withdraw; the young one's stays.
    const bell = dataOf(await req("GET", "/notifications", bo));
    const asked = bell
      .filter((n: { notificationType: string }) => n.notificationType === "contact_request")
      .map((n: { template: { params: { contactRequestId?: number } } }) => n.template.params.contactRequestId);
    expect(asked).toEqual([young]);
    expect((await req("POST", `/me/contact-requests/${pending}/accept`, bo)).statusCode).toBe(404);
    expect((await req("POST", `/me/contact-requests/${pending}/decline`, bo)).statusCode).toBe(404);
    expect((await req("DELETE", `/me/contact-requests/${pending}`, ada)).statusCode).toBe(404);
  });

  it(`stops counting toward the ${MAX_OUTSTANDING_REQUESTS} cap`, async () => {
    const ada = await person("Ada Fuld Kvote");
    const seeded = await admin<{ id: string }[]>`
      WITH fill AS (
        INSERT INTO users (first_name, last_name, email)
        SELECT 'Fyld', n::text, ${uniq("fyld")} || '-' || n || '@example.org'
          FROM generate_series(1, ${MAX_OUTSTANDING_REQUESTS}) AS n
        RETURNING id)
      INSERT INTO contact_requests (from_user_id, to_user_id) SELECT ${ada.id}, id FROM fill
      RETURNING id`;
    const bo = await person("Bo Efter Udloeb");
    expect((await add(ada, bo)).statusCode).toBe(422);

    await age(Number(seeded[0]!.id), 91);
    expect(await sweep()).toBeGreaterThanOrEqual(1);
    const sent = await add(ada, bo);
    expect(sent.statusCode).toBe(200);
    expect(dataOf(sent).state).toBe("outgoing");
  });

  it("asking again afterwards is a fresh request, and they hear of it; a recent decline still holds", async () => {
    const tag = uniq("Igen").replace(/[^A-Za-z]/g, "");
    const [ada, bo, cy] = [await person(`Ada ${tag}`), await person(`Bo ${tag}`), await person(`Cy ${tag}`)];
    const pending = dataOf(await add(ada, bo)).requestId as number;
    const declined = dataOf(await add(cy, bo)).requestId as number;
    expect((await req("POST", `/me/contact-requests/${declined}/decline`, bo)).statusCode).toBe(204);
    await age(pending, 91);
    // Declined on day 85 of its 91: within 30 days, so asking again still goes nowhere.
    await admin`UPDATE contact_requests SET created_at = now() - interval '91 days',
                declined_at = now() - interval '6 days' WHERE id = ${declined}`;
    await sweep();
    expect(await told(bo.id, REQUEST)).toBe(0);

    expect(dataOf(await add(ada, bo))).toEqual({ state: "outgoing", requestId: pending });
    expect(await told(bo.id, REQUEST)).toBe(1);
    expect(await stateOf(bo, ada)).toEqual({ state: "incoming", requestId: pending });

    expect(dataOf(await add(cy, bo)).state).toBe("outgoing");
    expect(await told(bo.id, REQUEST)).toBe(1);
    expect(await stateOf(bo, cy)).toEqual({ state: "none", requestId: null });
    // Its decline long past, asking again reaches them.
    await admin`UPDATE contact_requests SET created_at = now() - interval '91 days',
                declined_at = now() - interval '61 days' WHERE id = ${declined}`;
    await sweep();
    expect(dataOf(await add(cy, bo)).state).toBe("outgoing");
    expect(await told(bo.id, REQUEST)).toBe(2);
    expect(await stateOf(bo, cy)).toEqual({ state: "incoming", requestId: declined });
  });
});

describe("10. waiting requests roll up into one bell row (spec R17)", () => {
  it("shrinks as requests are accepted, declined, withdrawn and expire, and is one request again at the last", async () => {
    const tag = uniq("Boelge").replace(/[^A-Za-z]/g, "");
    const bo = await person(`Bo ${tag}`);
    const [ada, cy, dan, eva, fie] = [
      await person(`Ada ${tag}`), await person(`Cy ${tag}`), await person(`Dan ${tag}`),
      await person(`Eva ${tag}`), await person(`Fie ${tag}`),
    ];
    const ids = new Map<number, number>();
    for (const asker of [ada, cy, dan, eva, fie]) ids.set(asker.id, dataOf(await add(asker, bo)).requestId as number);

    // Five waiting: one unread row naming three and counting the rest, opening Kontakter, nothing to answer on it.
    let [waiting, ...rest] = await requestRows(bo);
    expect(rest).toEqual([]);
    expect(waiting).toMatchObject({
      text: "Fie, Eva, Dan og 2 andre vil gerne være din kontakt",
      href: "/kontakter",
      isRead: false,
      uniqueActorCount: 5,
      template: { key: "contact_request_grouped" },
    });
    expect(waiting!.template.params.contactRequestId).toBeUndefined();
    expect(await badge(bo)).toBe(1);

    // Accepted and declined: read, so they leave the waiting row for a read one.
    expect((await req("POST", `/me/contact-requests/${ids.get(ada.id)}/accept`, bo)).statusCode).toBe(200);
    expect((await req("POST", `/me/contact-requests/${ids.get(cy.id)}/decline`, bo)).statusCode).toBe(204);
    const answered = await requestRows(bo);
    expect(answered.map((n) => [n.text, n.isRead, n.href])).toEqual([
      ["Fie, Eva og Dan vil gerne være din kontakt", false, "/kontakter"],
      ["Cy og Ada vil gerne være din kontakt", true, "/kontakter"],
    ]);
    expect(await badge(bo)).toBe(1);

    // Withdrawn: its row goes.
    expect((await req("DELETE", `/me/contact-requests/${ids.get(dan.id)}`, dan)).statusCode).toBe(204);
    [waiting] = await requestRows(bo);
    expect(waiting).toMatchObject({ text: "Fie og Eva vil gerne være din kontakt", uniqueActorCount: 2 });

    // Expired at 90 days (the nightly purge's step): the last one left is a request of its own again.
    await admin`UPDATE contact_requests SET created_at = now() - interval '91 days' WHERE id = ${ids.get(eva.id)!}`;
    await notificationsRepo.withSystemData(async (ctx) => {
      const gone = await contactsRepo.withdrawExpiredRequestsForJob(
        ctx,
        new Date(Date.now() - contactsRepo.REQUEST_EXPIRY_DAYS * 86_400_000),
        1000,
      );
      await withdrawContactRequestNotifications(ctx, gone);
    });
    [waiting] = await requestRows(bo);
    expect(waiting).toMatchObject({
      text: `Fie ${tag} vil gerne være din kontakt`,
      href: `/profil/${fie.id}`,
      isRead: false,
      uniqueActorCount: 1,
      template: { key: "contact_request", params: { contactRequestId: ids.get(fie.id) } },
    });
    expect(await badge(bo)).toBe(1);
  });
});

describe("11. in the bell, a block is a withdraw and a decline (D7)", () => {
  /**
   * Ada asked Bo; Cy and Dan asked Ada. Then Ada either blocks Bo and Cy, or
   * withdraws her request to Bo and declines Cy's by hand. Each run has its
   * own people under the same first names, so the bells compare as text.
   */
  async function run(answer: "block" | "byHand") {
    const tag = uniq("Blokklokke").replace(/[^A-Za-z]/g, "");
    const [ada, bo, cy, dan] = [
      await person(`Ada ${tag}`), await person(`Bo ${tag}`), await person(`Cy ${tag}`), await person(`Dan ${tag}`),
    ];
    const adas = dataOf(await add(ada, bo)).requestId as number;
    const cys = dataOf(await add(cy, ada)).requestId as number;
    await add(dan, ada);
    const before = jobQueue();
    const queue = new RecordingQueue();
    setJobQueue(queue);
    try {
      if (answer === "block") {
        expect((await req("PUT", `/me/blocks/${bo.id}`, ada)).statusCode).toBe(200);
        expect((await req("PUT", `/me/blocks/${cy.id}`, ada)).statusCode).toBe(200);
      } else {
        expect((await req("DELETE", `/me/contact-requests/${adas}`, ada)).statusCode).toBe(204);
        expect((await req("POST", `/me/contact-requests/${cys}/decline`, ada)).statusCode).toBe(204);
      }
    } finally {
      setJobQueue(before);
    }
    const names = new Map([[ada.id, "ada"], [bo.id, "bo"]]);
    const bell = async (who: SeededUser) =>
      (await requestRows(who)).map((n) => [n.text.replaceAll(tag, "T"), n.isRead, n.uniqueActorCount]);
    return {
      bo: await bell(bo),
      ada: await bell(ada),
      badges: [await badge(bo), await badge(ada)],
      synced: [...new Set(queue.for(QUEUES.badgeSync).map((j) => names.get((j as { userId: number }).userId)))].sort(),
    };
  }

  it("leaves both bells and badges as the withdraw and the decline would", async () => {
    const blocked = await run("block");
    const byHand = await run("byHand");
    expect(blocked).toEqual(byHand);
    // What that is: Bo has nothing to answer, and Ada's waiting row is Dan alone.
    expect(blocked).toEqual({
      bo: [],
      ada: [
        ["Dan T vil gerne være din kontakt", false, 1],
        ["Cy T vil gerne være din kontakt", true, 1],
      ],
      badges: [0, 1],
      synced: ["ada", "bo"],
    });
  });
});

describe("12. a deleted account leaves no request in anybody's bell", () => {
  it("takes the rows its requests left, read or not, and the badges follow", async () => {
    const tag = uniq("Slet").replace(/[^A-Za-z]/g, "");
    const ada = await createSignedInUser({ name: `Ada ${tag}`, email: `${uniq("kontakt")}@example.org` });
    await admin`INSERT INTO user_profiles (user_id, verified_at) VALUES (${ada.id}, now())`;
    cookies.set(ada.id, await signIn(ada.id));
    const [bo, cy, dan] = [await person(`Bo ${tag}`), await person(`Cy ${tag}`), await person(`Dan ${tag}`)];
    dataOf(await add(ada, bo));
    const accepted = dataOf(await add(ada, cy)).requestId as number;
    expect((await req("POST", `/me/contact-requests/${accepted}/accept`, cy)).statusCode).toBe(200);
    dataOf(await add(dan, bo));
    expect(await badge(bo)).toBe(1);

    const before = jobQueue();
    const queue = new RecordingQueue();
    setJobQueue(queue);
    try {
      const gone = await req("DELETE", "/me", ada, { currentPassword: PASSWORD });
      expect(gone.statusCode, gone.body).toBe(204);
      // Only Bo lost an unread row: Cy's was read when they accepted.
      expect(queue.for(QUEUES.badgeSync)).toEqual([{ userId: bo.id }]);
    } finally {
      setJobQueue(before);
    }
    expect(await admin`
      SELECT 1 FROM notifications
       WHERE user_id IN (${bo.id}, ${cy.id}) AND notification_type = ${REQUEST} AND actor_id IS NULL`).toHaveLength(0);
    // Dan's request is nobody's business but Bo's: it stays, still unread.
    expect(await requestRows(bo)).toEqual([expect.objectContaining({ isRead: false, href: `/profil/${dan.id}` })]);
    expect(await badge(bo)).toBe(1);
    expect(await requestRows(cy)).toEqual([]);
  });
});
