import { generateKeyPairSync, randomUUID } from "node:crypto";
import type { FastifyInstance, InjectOptions } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth/password.ts";
import { withData } from "../src/data/context.ts";
import { notificationsRepo } from "../src/data/index.ts";
import { resetNotificationsConfig } from "../src/modules/notifications/config.ts";
import { buildPushPayload } from "../src/modules/notifications/payload.ts";
import {
  notifyBroadcastPosts,
  notifyJoinedViaSubGroup,
  notifyMembershipApproved,
} from "../src/modules/notifications/producers.ts";
import { QUEUES, RecordingQueue, setJobQueue } from "../src/modules/notifications/queue.ts";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/types.ts";
import { buildServer } from "../src/server.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createPost as seedPostRow,
  createUser,
  uniq,
  type SeededGroup,
  type SeededUser,
} from "./factories.ts";
import { createInvite } from "./auth-helpers.ts";
import { openStoredExcerpt } from "./dm-crypto-helpers.ts";
import { seedEvent, seedRsvp } from "./events-fixtures.ts";
import { groupPath } from "../src/modules/groups/path.ts";

/**
 * THE PRODUCERS — does anything actually get notified?
 *
 * Every test here drives a REAL WRITE THROUGH HTTP and then reads the
 * `notifications` table. That is the only way this suite can fail for the
 * reason it exists: the domain was complete — bell, preferences, push, mail,
 * digest, jobs — and NOTHING CALLED `notify()`, so the whole thing was silent
 * and every one of its 70 existing tests passed.
 *
 * Four assertions per producer, and the last two are the ones with teeth:
 *
 *   - the notification exists, of the right type, addressed to the right people
 *   - the ACTOR is not one of them
 *   - preferences, per-group overrides, mutes and blocks silence it
 *   - it is rolled back with the write that caused it
 *
 * Plus the privacy case that has no equivalent in the plugin, because the
 * plugin got it wrong: AN ANONYMOUS POST MUST NOT NAME ITS AUTHOR, in
 * `actor_id` or in `data.display_name`. (It named them in `data.username`
 * too, until O-22 deleted the column that fed it.)
 */

let app: FastifyInstance;
let queue: RecordingQueue;

const PASSWORD = "notifikations-test-1234";

interface Actor extends SeededUser {
  cookie: string;
  /** What the bell renders. Kept so a leak test can search for it. */
  displayName: string | null;
}

let alice: Actor;
let bob: Actor;
let carol: Actor;
let dave: Actor;
let outsider: Actor;

let group: SeededGroup;
let approvalGroup: SeededGroup;
let anonGroup: SeededGroup;

beforeAll(async () => {
  // Push is only attempted when a VAPID public key is configured, and half of
  // these tests assert that a push WAS or was NOT enqueued.
  const keys = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "der" },
  });
  process.env.THETA_VAPID_PUBLIC_KEY = keys.publicKey.toString("base64url");
  process.env.THETA_VAPID_PRIVATE_KEY = keys.privateKey.toString("base64url");
  resetNotificationsConfig();

  app = await buildServer();
  await app.ready();

  alice = await makeActor({ name: "Ada Lovelace" });
  bob = await makeActor({ name: "Bo Bendtsen" });
  carol = await makeActor({ name: "Carla Carlsen" });
  dave = await makeActor({ name: "David Dalgaard" });
  outsider = await makeActor({ name: "Ove Udenfor" });

  group = await createGroup({ privacyLevel: "private_group", name: "Nabohaven" });
  approvalGroup = await createGroup({
    privacyLevel: "public_group",
    name: "Forhåndsgodkendt",
  });
  anonGroup = await createGroup({ privacyLevel: "private_group", name: "Anonymt" });

  await admin`UPDATE groups SET requires_approval = true WHERE id = ${group.id}`;
  await admin`UPDATE groups SET moderation_mode = 'approval_mode' WHERE id = ${approvalGroup.id}`;
  await admin`UPDATE groups SET allow_anonymous_posts = true WHERE id = ${anonGroup.id}`;

  for (const g of [group, approvalGroup, anonGroup]) {
    await createMembership(alice.id, g.id, { status: "active", role: "admin" });
    await createMembership(bob.id, g.id, { status: "active" });
    await createMembership(carol.id, g.id, { status: "active" });
    await createMembership(dave.id, g.id, { status: "active" });
  }
});

afterAll(async () => {
  await app.close();
  await closeFactories();
  resetNotificationsConfig();
});

beforeEach(async () => {
  await admin`DELETE FROM pending_notification_emails`;
  await admin`DELETE FROM notifications`;
  await admin`DELETE FROM notification_preferences`;
  await admin`DELETE FROM group_notification_overrides`;
  // Signing in stamps `users.last_seen_at`, and somebody seen in the last two
  // minutes is "looking at the app" and gets NO push. Every fixture signed in
  // during `beforeAll`, so without this the push assertions below would all be
  // measuring the wrong rule. The one test that WANTS that rule sets the
  // column itself.
  await admin`UPDATE users SET last_seen_at = NULL`;
  queue = new RecordingQueue();
  setJobQueue(queue);
});

// Harness

/** D6's required header. Any non-empty `name/version` will do. */
const CLIENT = "theta-test/1.0";

async function makeActor(
  overrides: { name?: string | null } = {},
): Promise<Actor> {
  const user = await createUser({
    ...overrides,
    passwordAlgorithm: "argon2id",
    passwordHash: await hashPassword(PASSWORD),
  });

  const signedIn = await app.inject({
    method: "POST",
    url: "/api/v1/sessions",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-theta-client": CLIENT,
    },
    payload: new URLSearchParams({
      login: user.email,
      password: PASSWORD,
    }).toString(),
  });
  const session = signedIn.cookies.find((c) => c.name === "_t")!;

  return {
    ...user,
    displayName: overrides.name ?? null,
    cookie: `_t=${session.value}`,
  };
}

/**
 * D6 REPLACED THE CSRF TOKEN with a required `X-Theta-Client` header, and D13
 * requires an `Idempotency-Key` on the writes that declare one. Both go on
 * every mutation here, and the key is FRESH per call — this file makes the
 * same write twice on purpose in several places (the second RSVP, the repeated
 * reaction), and a shared key would have `once()` replay the first answer
 * instead of running the producer a second time. That is exactly the kind of
 * "the test passed because it did not happen" this file exists to avoid.
 */
function as(actor: Actor | null, options: InjectOptions & { url: string }) {
  const method = String(options.method ?? "GET").toUpperCase();
  const headers: Record<string, string> = {
    ...(options.payload === undefined
      ? {}
      : { "content-type": "application/json" }),
    ...(method === "GET" || method === "HEAD"
      ? {}
      : { "x-theta-client": CLIENT, "idempotency-key": randomUUID() }),
  };
  if (actor) headers.cookie = actor.cookie;
  return app.inject({ ...options, headers });
}

interface StoredNotification {
  id: number;
  user_id: number;
  notification_type: number;
  actor_id: number | null;
  group_id: number | null;
  root_post_id: number | null;
  post_id: number | null;
  data: Record<string, unknown>;
}

/** Everything in the table, oldest first. Read on the ADMIN connection: these
 *  rows belong to their recipients and RLS would otherwise hide them. */
async function stored(type?: number): Promise<StoredNotification[]> {
  const rows = type
    ? await admin<StoredNotification[]>`
        SELECT id, user_id, notification_type, actor_id, group_id,
               root_post_id, post_id, data
        FROM notifications WHERE notification_type = ${type} ORDER BY id`
    : await admin<StoredNotification[]>`
        SELECT id, user_id, notification_type, actor_id, group_id,
               root_post_id, post_id, data
        FROM notifications ORDER BY id`;
  // postgres-js hands `bigint` back as a string; every id column here is one.
  return rows.map((r) => ({
    ...r,
    id: Number(r.id),
    user_id: Number(r.user_id),
    notification_type: Number(r.notification_type),
    actor_id: r.actor_id == null ? null : Number(r.actor_id),
    group_id: r.group_id == null ? null : Number(r.group_id),
    root_post_id: r.root_post_id == null ? null : Number(r.root_post_id),
    post_id: r.post_id == null ? null : Number(r.post_id),
  }));
}

/** Who was told, as a set of user ids. */
async function recipients(type: number): Promise<number[]> {
  return (await stored(type)).map((n) => n.user_id).sort((a, b) => a - b);
}

/**
 * `POST /posts.json` -> `POST /api/v1/groups/{ref}/posts`, and `raw` ->
 * `bodyMarkdown` (§1.2 / D2). The anonymity marker is a REQUEST FIELD now
 * rather than a token smuggled into the body (C2), which is why `extra` is
 * spelled `{ isAnonymous: true }` at the call sites below.
 */
async function createPost(
  actor: Actor,
  groupId: number,
  raw: string,
  extra: Record<string, unknown> = {},
): Promise<number> {
  const res = await as(actor, {
    method: "POST",
    url: `/api/v1/groups/${groupId}/posts`,
    payload: JSON.stringify({ bodyMarkdown: raw, ...extra }),
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ data: { id: number } }>().data.id;
}

/** `POST /theta/topics/:id/comments` -> `POST /api/v1/posts/{id}/comments`. */
async function comment(
  actor: Actor,
  rootId: number,
  raw: string,
  extra: Record<string, unknown> = {},
): Promise<number> {
  const res = await as(actor, {
    method: "POST",
    url: `/api/v1/posts/${rootId}/comments`,
    payload: JSON.stringify({ bodyMarkdown: raw, ...extra }),
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ data: { id: number } }>().data.id;
}

/**
 * "She is not looking at the app right now."
 *
 * Every helper above acts through the API, and an authenticated request now
 * stamps `users.last_seen_at` (src/auth/session.ts) — so a recipient who was
 * used to SET UP a case counts as active for the next two minutes and the push
 * path suppresses her push on purpose. A test about preferences has to say
 * which of the two gates it is holding still; this is that sentence.
 */
async function awayFromTheApp(userId: number): Promise<void> {
  await admin`UPDATE users SET last_seen_at = NULL WHERE id = ${userId}`;
}

async function setPreferences(
  userId: number,
  patch: Record<string, boolean>,
): Promise<void> {
  // "I appen" follows push unless a test says otherwise, as drizzle/0144's
  // backfill did (OSO-1298): these cases are about push and e-mail, written
  // when the bell was the push list. Messages have no in-app switch.
  for (const [key, value] of Object.entries(patch)) {
    const inApp = key.replace(/^push_/, "in_app_");
    if (inApp !== key && key !== "push_messages" && !(inApp in patch)) patch = { ...patch, [inApp]: value };
  }
  const columns = Object.keys(patch);
  const values = columns.map((c) => patch[c] === true);
  await admin.unsafe(
    `INSERT INTO notification_preferences (user_id, ${columns.join(", ")})
     VALUES ($1, ${columns.map((_, i) => `$${i + 2}`).join(", ")})`,
    [userId, ...values],
  );
}

/**
 * A per-group override row, written whole — the same seven columns the PUT
 * writes, so a test cannot accidentally exercise a merge the API does not do.
 */
async function setGroupOverride(
  userId: number,
  groupId: number,
  values: {
    muted?: boolean;
    postsOverride?: boolean | null;
    commentsOverride?: boolean | null;
    eventsOverride?: boolean | null;
    digestOverride?: boolean | null;
    pushOverride?: boolean | null;
    emailOverride?: boolean | null;
  },
): Promise<void> {
  await admin`
    INSERT INTO group_notification_overrides
      (user_id, group_id, muted, push_override, email_override,
       posts_override, comments_override, events_override, digest_override)
    VALUES (${userId}, ${groupId}, ${values.muted ?? false},
            ${values.pushOverride ?? null}, ${values.emailOverride ?? null},
            ${values.postsOverride ?? null}, ${values.commentsOverride ?? null},
            ${values.eventsOverride ?? null}, ${values.digestOverride ?? null})`;
}

// Replies, co-comments and mentions

describe("a comment on a post", () => {
  it("notifies the post's author, and nobody else", async () => {
    const root = await createPost(alice, group.id, "Skal vi mødes på lørdag?");
    const reply = await comment(bob, root, "Ja tak, jeg kommer!");

    const replies = await stored(NOTIFICATION_TYPES.reply);
    expect(replies).toHaveLength(1);
    expect(replies[0]!.user_id).toBe(alice.id);
    expect(replies[0]!.actor_id).toBe(bob.id);
    expect(replies[0]!.group_id).toBe(group.id);
    expect(replies[0]!.root_post_id).toBe(root);
    expect(replies[0]!.post_id).toBe(reply);
    expect(replies[0]!.data).toMatchObject({
      display_name: "Bo Bendtsen",
      excerpt: "Ja tak, jeg kommer!",
      // A comment straight onto the post, not onto another comment.
      is_reply_to_comment: false,
    });

    expect(await stored()).toHaveLength(1);
  });

  // OSO-1203: no text, only pictures, so the push says "Delte 2 billeder", not the group again.
  it("stores what a comment with no text shared, and nothing extra when it has text", async () => {
    const root = await createPost(alice, group.id, "Billeder fra lørdag?");
    const picture = async () =>
      Number(
        (
          await admin<{ id: number }[]>`
            INSERT INTO uploads (sha1, original_filename, url, extension, content_type, filesize, user_id)
            VALUES (${`sha-${Math.random()}`}, 'a.jpg', ${`/uploads/${Math.random()}`}, 'jpg', 'image/jpeg', 10, ${bob.id})
            RETURNING id`
        )[0]!.id,
      );
    const attachments = [{ uploadId: await picture() }, { uploadId: await picture() }];
    await comment(bob, root, "", { attachments });
    await comment(bob, root, "Og en til", { attachments: [{ uploadId: await picture() }] });

    const rows = await stored(NOTIFICATION_TYPES.reply);
    const bare = rows.find((r) => r.data.excerpt === "");
    const worded = rows.find((r) => r.data.excerpt !== "");
    expect(bare!.data).toMatchObject({ excerpt: "", attachments: { image: 2 } });
    expect(worded!.data).toMatchObject({ excerpt: "Og en til" });
    expect(worded!.data).not.toHaveProperty("attachments");
  });

  it("says `is_reply_to_comment` when it really is a reply to a comment", async () => {
    const root = await createPost(alice, group.id, "Oprindeligt opslag");
    const first = await comment(bob, root, "Første kommentar");
    await admin`DELETE FROM notifications`;
    await comment(carol, first, "Svar til Bo");

    const replies = await stored(NOTIFICATION_TYPES.reply);
    expect(replies).toHaveLength(1);
    expect(replies[0]!.user_id).toBe(bob.id);
    expect(replies[0]!.data.is_reply_to_comment).toBe(true);
    // Grouped under the THREAD, pointed at the new comment.
    expect(replies[0]!.root_post_id).toBe(root);
  });

  it("never notifies the actor about their own comment", async () => {
    const root = await createPost(alice, group.id, "Mit eget opslag");
    await comment(alice, root, "Og min egen kommentar");

    expect(await stored()).toHaveLength(0);
  });

  /**
   * A TOP-LEVEL COMMENT IS PART OF THE POST'S CONVERSATION: the author gets
   * `reply`, and everybody else who commented straight onto the post gets
   * `coComment`. (OSO-596 had stopped this; it was only ever meant for
   * replies to comments.)
   */
  it("tells the post's other top-level commenters about a new top-level comment", async () => {
    const root = await createPost(alice, group.id, "Hvem vil med?");
    await comment(bob, root, "Jeg vil gerne");
    await comment(carol, root, "Også mig");
    await admin`DELETE FROM notifications`;

    await comment(dave, root, "Og mig!");

    expect(await recipients(NOTIFICATION_TYPES.reply)).toEqual([alice.id]);
    expect(await recipients(NOTIFICATION_TYPES.coComment)).toEqual(
      [bob.id, carol.id].sort((a, b) => a - b),
    );
    expect(await stored()).toHaveLength(3);
  });

  /**
   * A REPLY TO A COMMENT IS A CONVERSATION WITH THAT COMMENT'S AUTHOR, and
   * with nobody else — that is what the Svar @-tag is for. The post's author
   * and its other commenters hear nothing.
   */
  it("tells only the person answered about a reply to their comment", async () => {
    const root = await createPost(alice, group.id, "Hvem vil med?");
    const bobs = await comment(bob, root, "Jeg vil gerne");
    await comment(carol, root, "Også mig");
    await admin`DELETE FROM notifications`;

    await comment(dave, bobs, "Skal vi følges, Bo?");

    expect(await recipients(NOTIFICATION_TYPES.reply)).toEqual([bob.id]);
    expect(await stored(NOTIFICATION_TYPES.coComment)).toHaveLength(0);
    expect(await stored()).toHaveLength(1);
  });

  /**
   * OSO-1058, as reported: a Svar under a top-level comment that opens with
   * the app's @-tag of the person answered. That person is ALSO one of the
   * post's top-level commenters, so both `coComment` and the mention are in
   * reach — and they still get exactly one row, the `reply`. (The report's
   * second push quoted the text WITHOUT the tag, so it came from a different
   * comment: one written straight onto the post.)
   */
  it("gives the person answered with a Svar @-tag exactly one row", async () => {
    const root = await createPost(alice, group.id, "Dagens Fugl");
    const bobs = await comment(bob, root, "Wow, den ser lille ud. Er den meget lille?");
    await admin`DELETE FROM notifications`;

    await comment(carol, bobs, `@[${bob.id}] Ikke specielt. Måske lidt mindre end en Klippe Due.`);

    const forBob = (await stored()).filter((n) => n.user_id === bob.id);
    expect(forBob).toHaveLength(1);
    expect(forBob[0]!.notification_type).toBe(NOTIFICATION_TYPES.reply);
    expect(await stored()).toHaveLength(1);
  });

  /**
   * ANSWERING A COMMENT DOES NOT SIGN YOU UP TO THE POST. Only top-level
   * commenters are the post's conversation; somebody who only ever replied
   * deep in it is not told about the next top-level comment.
   */
  it("does not count somebody who only replied to a comment as a co-commenter", async () => {
    const root = await createPost(alice, group.id, "Tråden");
    const bobs = await comment(bob, root, "Bos kommentar");
    await comment(carol, bobs, "Carlas svar til Bo");
    await admin`DELETE FROM notifications`;

    await comment(dave, root, "Davids kommentar");

    expect(await recipients(NOTIFICATION_TYPES.reply)).toEqual([alice.id]);
    expect(await recipients(NOTIFICATION_TYPES.coComment)).toEqual([bob.id]);
  });

  it("does not tell a top-level commenter who has since left the group", async () => {
    const leaver = await makeActor({ name: "Lise Leaver" });
    await createMembership(leaver.id, group.id, { status: "active" });
    const root = await createPost(alice, group.id, "Tråden");
    await comment(leaver, root, "Jeg var her");
    await admin`DELETE FROM memberships WHERE user_id = ${leaver.id} AND group_id = ${group.id}`;
    await admin`DELETE FROM notifications`;

    await comment(bob, root, "Bos kommentar");

    expect(await stored(NOTIFICATION_TYPES.coComment)).toHaveLength(0);
  });

  /**
   * OSO-934: a `reply` carries an excerpt of the comment, so it is group
   * content like the rest, and an author who has left a private group must
   * not keep receiving it for their old posts and comments there.
   */
  it("does not tell an author who has since left the group about replies", async () => {
    const leaver = await makeActor({ name: "Lise Leaver" });
    await createMembership(leaver.id, group.id, { status: "active" });
    const root = await createPost(leaver, group.id, "Mit gamle opslag");
    const bobs = await comment(bob, root, "Bos kommentar");
    const lises = await comment(leaver, bobs, "Lises svar");
    await admin`DELETE FROM memberships WHERE user_id = ${leaver.id} AND group_id = ${group.id}`;
    await admin`DELETE FROM notifications`;

    await comment(carol, root, "Carlas kommentar");
    await comment(dave, lises, "Svar til Lise");

    expect((await stored()).filter((n) => n.user_id === leaver.id)).toHaveLength(0);
  });

  it("does not count a comment nobody else can see yet", async () => {
    const root = await createPost(alice, group.id, "Tråden");
    const bobs = await comment(bob, root, "Bos kommentar med video");
    // What a comment whose video is still transcoding (or failed) looks like.
    await admin`UPDATE posts SET published_at = NULL WHERE id = ${bobs}`;
    await admin`DELETE FROM notifications`;

    await comment(dave, root, "Davids kommentar");

    expect(await recipients(NOTIFICATION_TYPES.reply)).toEqual([alice.id]);
    expect(await stored(NOTIFICATION_TYPES.coComment)).toHaveLength(0);
  });

  it("does not count a hidden comment", async () => {
    const root = await createPost(alice, group.id, "Tråden");
    const bobs = await comment(bob, root, "Bos kommentar");
    // Held for approval or hidden by a moderator: nobody else can read it.
    await admin`UPDATE posts SET hidden_at = now() WHERE id = ${bobs}`;
    await admin`DELETE FROM notifications`;

    await comment(dave, root, "Davids kommentar");

    expect(await stored(NOTIFICATION_TYPES.coComment)).toHaveLength(0);
  });

  /**
   * A BOT'S ANSWER IS FOR THE PERSON WHO ASKED. A group bot tagged in a post
   * answers with a top-level comment; the post's other commenters are not
   * told — least of all by a push that skips the "active right now" rule.
   */
  it("does not tell the post's commenters about a bot's top-level answer", async () => {
    const bot = await makeActor({ name: "Tali-bot" });
    await admin`UPDATE users SET is_bot = true WHERE id = ${bot.id}`;
    await createMembership(bot.id, group.id, { status: "active" });
    try {
      const root = await createPost(alice, group.id, "Hvad siger reglerne, bot?");
      await comment(bob, root, "Godt spørgsmål");
      await admin`DELETE FROM notifications`;

      await comment(bot, root, "Reglerne siger …");

      expect(await recipients(NOTIFICATION_TYPES.reply)).toEqual([alice.id]);
      expect(await stored(NOTIFICATION_TYPES.coComment)).toHaveLength(0);
    } finally {
      await admin`DELETE FROM memberships WHERE user_id = ${bot.id}`;
    }
  });

  /**
   * NAMED AND A CO-COMMENTER IS ONE EVENT: one row, on the switch the person
   * has on. The mention says more ("nævnte dig"), so it is the default; with
   * mentions off and activity on it is the co-comment, so nobody is silenced.
   */
  it("gives a co-commenter who is also named one row, not two", async () => {
    const root = await createPost(alice, group.id, "Tråden");
    await comment(bob, root, "Bos kommentar");
    await admin`DELETE FROM notifications`;

    await comment(dave, root, `@[${bob.id}] enig med dig`);

    const forBob = (await stored()).filter((n) => n.user_id === bob.id);
    expect(forBob).toHaveLength(1);
    expect(forBob[0]!.notification_type).toBe(NOTIFICATION_TYPES.groupMention);
  });

  it("makes that one row the co-comment when mentions are off and activity on", async () => {
    const root = await createPost(alice, group.id, "Tråden");
    await comment(bob, root, "Bos kommentar");
    await setPreferences(bob.id, { push_mentions: false, email_mentions: false });
    await admin`DELETE FROM notifications`;

    await comment(dave, root, `@[${bob.id}] enig med dig`);

    const forBob = (await stored()).filter((n) => n.user_id === bob.id);
    expect(forBob).toHaveLength(1);
    expect(forBob[0]!.notification_type).toBe(NOTIFICATION_TYPES.coComment);
  });

  /**
   * ONE ROW PER EVENT. A top-level commenter who asked this group for every
   * comment gets the row they asked for — `groupComment`, on the channels they
   * chose for it — and not a `coComment` on top. Their opt-in is never
   * silenced by a co-comment row riding a switch they may have turned off.
   */
  it("gives a top-level commenter who opted in their group-wide row, not two", async () => {
    const root = await createPost(alice, group.id, "Tråden");
    await comment(carol, root, "Carlas kommentar");
    await setPreferences(carol.id, { push_posts: true });
    await admin`DELETE FROM notifications`;

    const bobs = await comment(bob, root, "Bos kommentar");

    expect(await recipients(NOTIFICATION_TYPES.groupComment)).toEqual([carol.id]);
    expect(await stored(NOTIFICATION_TYPES.coComment)).toHaveLength(0);

    await admin`DELETE FROM notifications`;
    await comment(dave, bobs, "Svar til Bo");

    expect(await recipients(NOTIFICATION_TYPES.reply)).toEqual([bob.id]);
    expect(await recipients(NOTIFICATION_TYPES.groupComment)).toEqual([carol.id]);
  });

  /**
   * A REPLY IS STILL SCOPED TO ITS OWN PARENT, at any depth. This used to be
   * the thread-audience test (F-5, depth 3/4/5): `threadCommenterIds` unrolled
   * the parent chain only twice, so the co-comment producer and the reply
   * producer disagreed about the same thread and a depth-3 commenter was
   * dropped. That audience no longer exists — but the corpus really does
   * contain depth 3, 4 and 5, and what still has to hold is that a reply deep
   * in a thread reaches ITS OWN parent's author and nobody else's.
   */
  it("notifies the parent's author and nobody else, at depth 3, 4 and 5", async () => {
    // Its OWN group: these six are not fixtures, and adding them to the shared
    // one would change every other audience assertion in this file.
    const deepGroup = await createGroup({
      privacyLevel: "private_group",
      name: `Dyb tråd ${uniq("d")}`,
    });
    const deep = await makeActor({ name: "Dyb Dybdahl" });
    const deeper = await makeActor({ name: "Dybere Dybdahl" });
    const deepest = await makeActor({ name: "Dybest Dybdahl" });
    for (const actor of [alice, bob, carol, deep, deeper, deepest]) {
      await createMembership(actor.id, deepGroup.id, { status: "active" });
    }
    await admin`UPDATE users SET last_seen_at = NULL`;

    const root = await createPost(alice, deepGroup.id, "En lang tråd");
    const d1 = await comment(bob, root, "Niveau 1");
    const d2 = await comment(carol, d1, "Niveau 2");
    const d3 = await comment(deep, d2, "Niveau 3");
    const d4 = await comment(deeper, d3, "Niveau 4");
    await comment(deepest, d4, "Niveau 5");

    await admin`DELETE FROM notifications`;

    // Ada answers the DEPTH-4 comment: Dybere wrote it, so Dybere hears about
    // it — not the five other people in the thread above and below him.
    await comment(alice, d4, "Svar til Dybere");

    expect(await recipients(NOTIFICATION_TYPES.reply)).toEqual([deeper.id]);
    expect(await stored()).toHaveLength(1);
  });

  /**
   * OSO-843: once the POST itself is withdrawn (hidden by a moderator, held
   * for approval, or not yet published), its commenters and the group's
   * "alle nye kommentarer" members can no longer open it, so a comment on it
   * tells none of them. Only the post's author, who can still see it, keeps
   * the `reply`.
   */
  it.each([
    ["hidden", "hidden_at = now()"],
    ["unpublished", "published_at = NULL"],
  ])("tells only the post's author about a comment on a post that is %s", async (_label, change) => {
    const root = await createPost(bob, group.id, "Bos opslag");
    const carols = await comment(carol, root, "Carlas kommentar");
    await comment(dave, root, "Davids kommentar");
    await setPreferences(dave.id, { push_posts: true });
    await admin.unsafe(`UPDATE posts SET ${change} WHERE id = $1`, [root]);
    await admin`DELETE FROM notifications`;

    // Ada moderates the group, so she can still see and answer it.
    await comment(alice, root, "Moderatorens kommentar");
    await comment(alice, carols, "Svar til Carla");

    expect(await recipients(NOTIFICATION_TYPES.reply)).toEqual([bob.id]);
    expect(await stored()).toHaveLength(1);
  });

  it("leaves a HELD comment silent until it is approved", async () => {
    const root = await createPost(alice, approvalGroup.id, "Opslag i godkendelsesgruppe");
    await admin`DELETE FROM notifications`;

    // Bo is an ordinary member, so approval mode holds his comment.
    await comment(bob, root, `@[${carol.id}] se her`);

    expect(await stored(NOTIFICATION_TYPES.reply)).toHaveLength(0);
    expect(await stored(NOTIFICATION_TYPES.groupComment)).toHaveLength(0);
    expect(await stored(NOTIFICATION_TYPES.groupMention)).toHaveLength(0);
    // …but the comment really was written and really is in the queue, so the
    // three assertions above are about SUPPRESSION and not about a write that
    // silently failed.
    const held = await admin`
      SELECT p.id FROM moderation_flags f JOIN posts p ON p.id = f.post_id
       WHERE f.group_id = ${approvalGroup.id} AND p.hidden_at IS NOT NULL`;
    expect(held.length).toBeGreaterThan(0);
  });
});

describe("mentions", () => {
  it("notifies the person named, from the resolved mention rows", async () => {
    const root = await createPost(alice, group.id, `Hej @[${bob.id}], kan du?`);

    const mentions = await stored(NOTIFICATION_TYPES.groupMention);
    expect(mentions).toHaveLength(1);
    expect(mentions[0]!.user_id).toBe(bob.id);
    expect(mentions[0]!.actor_id).toBe(alice.id);
    expect(mentions[0]!.root_post_id).toBe(root);
  });

  it("never notifies you for mentioning yourself", async () => {
    await createPost(alice, group.id, `Jeg, @[${alice.id}], skriver`);
    expect(await stored(NOTIFICATION_TYPES.groupMention)).toHaveLength(0);
  });

  it("DROPS a mention of somebody who is not in the group (quirk NP6)", async () => {
    // The plugin filtered this for SECRET groups only, so `@outsider` in a
    // PRIVATE group mailed them a hundred characters of that group's content.
    await createPost(alice, group.id, `Hej @[${outsider.id}], kom og se`);

    expect(await stored(NOTIFICATION_TYPES.groupMention)).toHaveLength(0);
  });

  /**
   * OSO-596 — one event, one row. The composer prefills the @-tag when you
   * press Svar, so "Bo svarede på din kommentar" and "Bo nævnte dig" about the
   * same reply would otherwise arrive together, every time.
   */
  it("sends ONE notification when the person replied to is the person named", async () => {
    const root = await createPost(alice, group.id, "Tråden");
    await admin`DELETE FROM notifications`;

    await comment(bob, root, `Ja @[${alice.id}]`);

    expect(await recipients(NOTIFICATION_TYPES.reply)).toEqual([alice.id]);
    expect(await stored(NOTIFICATION_TYPES.groupMention)).toHaveLength(0);
    expect(await stored()).toHaveLength(1);
  });

  /**
   * AND IT IS THE CHANNEL SHE IS SIGNED UP FOR. Ada has switched "aktivitet"
   * off on both channels and kept "omtaler", so the `reply` the collapse would
   * otherwise pick could not reach her at all — the very objection the old
   * code raised against collapsing these two. She gets the mention instead.
   */
  it("keeps the collapsed row on the switch that recipient still has on", async () => {
    await setPreferences(alice.id, { push_activity: false, email_activity: false });
    const root = await createPost(alice, group.id, "Tråden");
    await admin`DELETE FROM notifications`;

    await comment(bob, root, `Ja @[${alice.id}]`);

    expect(await recipients(NOTIFICATION_TYPES.groupMention)).toEqual([alice.id]);
    expect(await stored(NOTIFICATION_TYPES.reply)).toHaveLength(0);
    expect(await stored()).toHaveLength(1);
  });

  /**
   * KEYED ON WHO IS NAMED, NOT ON WHAT IS SAID. Naming a THIRD person in a
   * reply is still two separate events for two separate people, and both
   * happen.
   */
  it("still sends both when the mention names somebody else", async () => {
    const root = await createPost(alice, group.id, "Tråden");
    await admin`DELETE FROM notifications`;

    await comment(bob, root, `Ja, spørg @[${carol.id}]`);

    expect(await recipients(NOTIFICATION_TYPES.reply)).toEqual([alice.id]);
    expect(await recipients(NOTIFICATION_TYPES.groupMention)).toEqual([carol.id]);
  });

  /**
   * The mention filter (quirk NP6) and, since OSO-934, the reply share one
   * rule: somebody who can no longer see the group gets neither, so there is
   * no collapse left to decide.
   */
  it("tells a parent author who lost their membership neither reply nor mention", async () => {
    const outside = await createGroup({
      privacyLevel: "private_group",
      name: `Udenfor ${uniq("u")}`,
    });
    for (const actor of [alice, bob]) {
      await createMembership(actor.id, outside.id, { status: "active" });
    }
    const root = await createPost(alice, outside.id, "Tråden");
    await admin`UPDATE users SET last_seen_at = NULL`;
    await admin`DELETE FROM notifications`;

    // Ada is the parent's author AND is named — but she is about to lose the
    // membership both filters require.
    await admin`
      UPDATE memberships SET status = 'pending'
       WHERE user_id = ${alice.id} AND group_id = ${outside.id}`;
    await comment(bob, root, `Ja @[${alice.id}]`);

    expect(await stored(NOTIFICATION_TYPES.reply)).toHaveLength(0);
    expect(await stored(NOTIFICATION_TYPES.groupMention)).toHaveLength(0);
  });

  /** OSO-788: an edit tells only the people it ADDED — post or comment. */
  it("tells somebody an edit newly names, and not the ones named before", async () => {
    const root = await createPost(alice, group.id, `Hej @[${bob.id}]`);
    const reply = await comment(alice, root, "Svar");
    await admin`DELETE FROM notifications`;

    await edit(alice, root, `Hej @[${bob.id}] og @[${carol.id}] og @[${alice.id}]`);
    await edit(alice, reply, `Svar til @[${dave.id}]`);

    // Compared as a set: `stored` reads in id order, and ids are random since OSO-883.
    const mentions = await stored(NOTIFICATION_TYPES.groupMention);
    const byUser = (a: number[], b: number[]) => a[0]! - b[0]!;
    expect(mentions.map((n) => [Number(n.user_id), Number(n.post_id)]).sort(byUser)).toEqual(
      [
        [carol.id, root],
        [dave.id, reply],
      ].sort(byUser),
    );
  });

  it("tells nobody twice: not a mention put back, not the person replied to", async () => {
    const root = await createPost(alice, group.id, `Hej @[${bob.id}]`);
    await edit(alice, root, "Hej");
    await edit(alice, root, `Hej @[${bob.id}]`);
    expect(await recipients(NOTIFICATION_TYPES.groupMention)).toEqual([bob.id]);

    await admin`DELETE FROM notifications`;
    const reply = await comment(bob, root, "Svar");
    await edit(bob, reply, `Svar til @[${alice.id}]`);
    expect(await recipients(NOTIFICATION_TYPES.reply)).toEqual([alice.id]);
    expect(await stored(NOTIFICATION_TYPES.groupMention)).toHaveLength(0);
  });

  it("still mentions a follower who was only told the post was new", async () => {
    await setPreferences(carol.id, { push_posts: true });
    const root = await createPost(alice, group.id, "Hej");
    expect(await recipients(NOTIFICATION_TYPES.postCreated)).toEqual([carol.id]);

    await edit(alice, root, `Hej @[${carol.id}]`);
    expect(await recipients(NOTIFICATION_TYPES.groupMention)).toEqual([carol.id]);
  });

  it("does not name the author of an anonymous post when an edit adds a mention", async () => {
    const root = await createPost(bob, anonGroup.id, "Hej", { isAnonymous: true });
    await admin`DELETE FROM notifications`;

    await edit(bob, root, `Hej @[${carol.id}]`);

    const [mention, ...rest] = await stored(NOTIFICATION_TYPES.groupMention);
    expect(rest).toHaveLength(0);
    expect(mention!.user_id).toBe(carol.id);
    expect(mention!.actor_id).toBeNull();
    expect(mention!.data.display_name).toBe("Anonym");
  });

  it("stays silent when the edited post is held", async () => {
    const root = await createPost(alice, group.id, "Hej");
    await admin`UPDATE posts SET hidden_at = now() WHERE id = ${root}`;
    await admin`DELETE FROM notifications`;

    await edit(alice, root, `Hej @[${carol.id}]`);

    expect(await stored(NOTIFICATION_TYPES.groupMention)).toHaveLength(0);
  });

  /**
   * An `@[alle]` ADDED by an edit fans out as it would have on create — minus
   * whoever the old text named, who was told then. One the post already
   * carried told everybody then, so a later edit adds nobody.
   */
  it("fans out an @alle the edit adds, once", async () => {
    const root = await createPost(alice, group.id, `Hej @[${bob.id}]`);
    await admin`DELETE FROM notifications`;

    await edit(alice, root, `Hej @[${bob.id}] og @[alle]`);
    expect(await recipients(NOTIFICATION_TYPES.groupMention)).toEqual(
      [carol.id, dave.id].sort((a, b) => a - b),
    );

    await admin`DELETE FROM notifications`;
    await edit(alice, root, `Hej @[alle], rettet`);
    expect(await stored(NOTIFICATION_TYPES.groupMention)).toHaveLength(0);
  });
});

async function edit(actor: Actor, postId: number, raw: string): Promise<void> {
  const res = await as(actor, {
    method: "PATCH",
    url: `/api/v1/posts/${postId}`,
    payload: JSON.stringify({ bodyMarkdown: raw }),
  });
  expect(res.statusCode, res.body).toBe(200);
}

/**
 * `@[alle]` — the group-wide mention (OSO-681).
 *
 * ADMIN/MODERATOR ONLY, decided at WRITE time: `composePost` resolves the
 * token through `canModerate` and records the decision in the rendered chip
 * (`data-mention-all`); the producer reads that record back rather than
 * deciding twice. Ada is `group`'s admin, Bo/Carla/David are ordinary active
 * members — the fixture roles this whole file runs on.
 */
describe("@alle — the group-wide mention", () => {
  it("notifies every active member except the author, when an admin writes it", async () => {
    await createPost(alice, group.id, "Kære @[alle], husk fællesmødet");

    expect(await recipients(NOTIFICATION_TYPES.groupMention)).toEqual(
      [bob.id, carol.id, dave.id].sort((a, b) => a - b),
    );
  });

  it("works in a comment too", async () => {
    const root = await createPost(bob, group.id, "Tråden");
    await admin`DELETE FROM notifications`;

    await comment(alice, root, "Tak @[alle]!");

    // Bo is the parent's author AND part of @alle: the collapse rule gives
    // him the single, more specific reply row — same as being named directly.
    expect(await recipients(NOTIFICATION_TYPES.reply)).toEqual([bob.id]);
    expect(await recipients(NOTIFICATION_TYPES.groupMention)).toEqual(
      [carol.id, dave.id].sort((a, b) => a - b),
    );
  });

  /**
   * @alle already tells every active member, so a top-level @alle comment
   * produces no `coComment` rows (OSO-831) — not even for a co-commenter the
   * @alle fan-out deliberately left out because they muted the group.
   */
  it("writes no co-comment rows for a top-level @alle comment", async () => {
    const root = await createPost(bob, group.id, "Tråden");
    await comment(carol, root, "Carlas kommentar");
    await comment(dave, root, "Davids kommentar");
    await setGroupOverride(dave.id, group.id, { muted: true });
    await admin`DELETE FROM notifications`;

    await comment(alice, root, "Husk mødet, @[alle]!");

    expect(await stored(NOTIFICATION_TYPES.coComment)).toHaveLength(0);
    expect(await recipients(NOTIFICATION_TYPES.reply)).toEqual([bob.id]);
    expect(await recipients(NOTIFICATION_TYPES.groupMention)).toEqual([carol.id]);
  });

  it("stays inert for an ordinary member — server-side, not just the dropdown", async () => {
    await createPost(bob, group.id, "Hej @[alle], er der nogen?");

    expect(await stored(NOTIFICATION_TYPES.groupMention)).toHaveLength(0);
    // And the page agrees: no chip was rendered for him.
    const rows = await admin<{ body_html: string }[]>`
      SELECT body_html FROM posts WHERE author_id = ${bob.id}
       ORDER BY created_at DESC, id DESC LIMIT 1`;
    expect(rows[0]!.body_html).toContain("@[alle]");
    expect(rows[0]!.body_html).not.toContain("data-mention-all");
  });

  /**
   * NEVER ON AN ANONYMOUS POST. The chip is proof the author may moderate —
   * in a one-admin group that is the author's name in all but letters. The
   * token degrades to the literal, like every other unauthorized case.
   */
  it("is refused on an anonymous post, even from an admin", async () => {
    await createPost(alice, anonGroup.id, "Hemmelig besked til @[alle]", {
      isAnonymous: true,
    });

    expect(await stored(NOTIFICATION_TYPES.groupMention)).toHaveLength(0);
    const rows = await admin<{ body_html: string; is_anonymous: boolean }[]>`
      SELECT body_html, is_anonymous FROM posts WHERE group_id = ${anonGroup.id}
       ORDER BY created_at DESC, id DESC LIMIT 1`;
    expect(rows[0]!.is_anonymous).toBe(true);
    expect(rows[0]!.body_html).toContain("@[alle]");
    expect(rows[0]!.body_html).not.toContain("data-mention-all");
  });

  /**
   * ONE EVENT, ONE ROW. The everyone-mention already reaches every active
   * member, so the opt-in `postCreated`/`groupComment` fan-outs — whose
   * audiences are subsets of exactly those people — are collapsed into it.
   */
  it("does not double up with the opt-in post fan-out", async () => {
    await setPreferences(bob.id, { push_posts: true });

    await createPost(alice, group.id, "Vigtigt til @[alle]!");

    expect(await recipients(NOTIFICATION_TYPES.groupMention)).toEqual(
      [bob.id, carol.id, dave.id].sort((a, b) => a - b),
    );
    expect(await stored(NOTIFICATION_TYPES.postCreated)).toHaveLength(0);
  });

  it("does not double up with the opt-in comment fan-out", async () => {
    await setGroupOverride(carol.id, group.id, { commentsOverride: true });
    const root = await createPost(bob, group.id, "Tråden");
    await admin`DELETE FROM notifications`;

    await comment(alice, root, "Tak @[alle]!");

    expect(await recipients(NOTIFICATION_TYPES.groupMention)).toEqual(
      [carol.id, dave.id].sort((a, b) => a - b),
    );
    expect(await stored(NOTIFICATION_TYPES.groupComment)).toHaveLength(0);
  });

  /**
   * A MUTED GROUP STAYS SILENT — the @alle audience goes through
   * `notifyBatch`, whose per-recipient `wantsNotification` gate is exactly
   * the one the collapsed group-wide fan-outs applied. A personal mention
   * still cuts through a mute (that is `notify()`'s documented behaviour);
   * being one of everyone does not.
   */
  it("does not ring a bell in a group the member has muted", async () => {
    await setGroupOverride(dave.id, group.id, { muted: true });

    await createPost(alice, group.id, "Kære @[alle], nyt fra bestyrelsen");

    expect(await recipients(NOTIFICATION_TYPES.groupMention)).toEqual(
      [bob.id, carol.id].sort((a, b) => a - b),
    );
  });

  /**
   * A GRANT SURVIVES THE EDIT. A title-only PATCH recomposes the stored body
   * (§1.7), and the author may have been demoted since — the chip they were
   * allowed to write must not silently degrade in a body the edit never
   * touched. The authorization was taken at write time; the edit keeps it.
   */
  it("keeps an authorized @alle chip through an edit after a demotion", async () => {
    const g = await createGroup({
      privacyLevel: "private_group",
      name: `Degradering ${uniq("g")}`,
    });
    await createMembership(alice.id, g.id, { status: "active", role: "admin" });
    const postId = await createPost(alice, g.id, "Til @[alle]: velkommen");

    const before = await admin<{ body_html: string }[]>`
      SELECT body_html FROM posts WHERE id = ${postId}`;
    expect(before[0]!.body_html).toContain("data-mention-all");

    await admin`
      UPDATE memberships SET role = 'member'
       WHERE user_id = ${alice.id} AND group_id = ${g.id}`;

    const res = await as(alice, {
      method: "PATCH",
      url: `/api/v1/posts/${postId}`,
      payload: JSON.stringify({ title: "Ny overskrift" }),
    });
    expect(res.statusCode, res.body).toBe(200);

    const after = await admin<{ body_html: string; title: string }[]>`
      SELECT body_html, title FROM posts WHERE id = ${postId}`;
    expect(after[0]!.title).toBe("Ny overskrift");
    expect(after[0]!.body_html).toContain("data-mention-all");
  });

  /**
   * …BUT ONLY ON A PUBLISHED POST. A transcode-deferred post has not fanned
   * out yet — the deferred `publishPost` will fan out whatever the body says
   * THEN — so a demoted author's edit of an unpublished post must re-earn the
   * authorization through the ordinary role check, not inherit the marker.
   */
  it("does not carry the grant into an edit of an UNPUBLISHED post", async () => {
    const g = await createGroup({
      privacyLevel: "private_group",
      name: `Udgivelse ${uniq("g")}`,
    });
    await createMembership(alice.id, g.id, { status: "active", role: "admin" });
    const postId = await createPost(alice, g.id, "Til @[alle]: velkommen");

    // Wind the post back to the deferred-publish state, then demote.
    await admin`UPDATE posts SET published_at = NULL WHERE id = ${postId}`;
    await admin`
      UPDATE memberships SET role = 'member'
       WHERE user_id = ${alice.id} AND group_id = ${g.id}`;

    const res = await as(alice, {
      method: "PATCH",
      url: `/api/v1/posts/${postId}`,
      payload: JSON.stringify({ bodyMarkdown: "Helt ny tekst til @[alle]" }),
    });
    expect(res.statusCode, res.body).toBe(200);

    const after = await admin<{ body_html: string }[]>`
      SELECT body_html FROM posts WHERE id = ${postId}`;
    expect(after[0]!.body_html).toContain("@[alle]");
    expect(after[0]!.body_html).not.toContain("data-mention-all");
  });
});

// Anonymity — the privacy case

describe("an anonymous post never names its author", () => {
  it("hides the commenter in the reply, the co-comment and the mention", async () => {
    const root = await createPost(alice, anonGroup.id, "Hvem har erfaring med det?");
    await comment(carol, root, "Jeg har lidt");
    await admin`DELETE FROM notifications`;

    await comment(bob, root, `Anonymt svar til @[${dave.id}]`, {
      isAnonymous: true,
    });

    const all = await stored();
    expect(all.length).toBeGreaterThan(0);
    for (const row of all) {
      // The bell joins `users` on actor_id and emits the display name AND
      // the avatar from it. A non-null actor here IS the leak.
      expect(row.actor_id, `type ${row.notification_type} leaked actor_id`).toBeNull();
      expect(row.data.display_name).toBe("Anonym");
      expect(JSON.stringify(row.data)).not.toContain(bob.displayName);
    }

    // …and the notifications really were produced (a silent producer would
    // pass the loop above vacuously).
    expect(await recipients(NOTIFICATION_TYPES.reply)).toEqual([alice.id]);
    expect(await recipients(NOTIFICATION_TYPES.coComment)).toEqual([carol.id]);
    expect(await recipients(NOTIFICATION_TYPES.groupMention)).toEqual([dave.id]);
  });

  it("still keeps the anonymous author off their OWN notification", async () => {
    // The de-duplication cannot lean on actor_id here — it is null — so the
    // producer has to remember who really acted.
    const root = await createPost(bob, anonGroup.id, "Bos opslag");
    await admin`DELETE FROM notifications`;

    await comment(bob, root, "Anonym kommentar til mit eget opslag", {
      isAnonymous: true,
    });

    expect(await stored()).toHaveLength(0);
  });

  it("does not name the author of an anonymous post to the moderators", async () => {
    const post = await createPost(bob, anonGroup.id, "Anonymt indhold", {
      isAnonymous: true,
    });
    await admin`DELETE FROM notifications`;

    const res = await as(carol, {
      method: "POST",
      url: `/api/v1/posts/${post}/flags`,
      payload: JSON.stringify({ reason: "spam" }),
    });
    expect(res.statusCode, res.body).toBe(201);

    const flags = await stored(NOTIFICATION_TYPES.contentFlagged);
    expect(flags).toHaveLength(1);
    expect(flags[0]!.user_id).toBe(alice.id);
    expect(flags[0]!.data.display_name).toBe("Anonym");
    expect(JSON.stringify(flags[0]!.data)).not.toContain(bob.displayName);
  });
});

// Preferences, overrides and the transaction

describe("delivery is governed by the recipient's settings", () => {
  it("records nothing at all when both switches are off", async () => {
    await setPreferences(alice.id, {
      push_activity: false,
      email_activity: false,
    });

    const root = await createPost(alice, group.id, "Opslag");
    await comment(bob, root, "Kommentar");

    // The 🔔 list shows what the phone is pushed: no push, no row.
    expect(await stored(NOTIFICATION_TYPES.reply)).toHaveLength(0);
    expect(queue.for(QUEUES.push)).toHaveLength(0);
    expect(queue.for(QUEUES.emailFlush)).toHaveLength(0);
    const pending = await admin`SELECT id FROM pending_notification_emails`;
    expect(pending).toHaveLength(0);
  });

  it("enqueues both when the switches are on", async () => {
    await setPreferences(alice.id, { email_activity: true });
    const root = await createPost(alice, group.id, "Opslag");
    await awayFromTheApp(alice.id);
    queue.clear();
    await comment(bob, root, "Kommentar");

    expect(queue.for(QUEUES.push)).toHaveLength(1);
    expect(queue.for(QUEUES.emailFlush)).toHaveLength(1);
  });

  it("a MUTED group override silences the bell and both channels, whatever the account says", async () => {
    await admin`
      INSERT INTO group_notification_overrides (user_id, group_id, muted)
      VALUES (${alice.id}, ${group.id}, true)`;

    const root = await createPost(alice, group.id, "Opslag");
    queue.clear();
    await comment(bob, root, "Kommentar");

    // Not even a bell row: the group is switched off.
    expect(await stored(NOTIFICATION_TYPES.reply)).toHaveLength(0);
    expect(queue.for(QUEUES.push)).toHaveLength(0);
    expect(queue.for(QUEUES.emailFlush)).toHaveLength(0);
  });

  it("a per-group override BEATS the account-wide switch", async () => {
    await setPreferences(alice.id, { push_activity: false });
    await admin`
      INSERT INTO group_notification_overrides (user_id, group_id, push_override)
      VALUES (${alice.id}, ${group.id}, true)`;

    const root = await createPost(alice, group.id, "Opslag");
    await awayFromTheApp(alice.id);
    queue.clear();
    await comment(bob, root, "Kommentar");

    expect(queue.for(QUEUES.push)).toHaveLength(1);
  });

  it("pushes to somebody who is using Theta right now (OSO-842: the device hides it)", async () => {
    await setPreferences(alice.id, { email_activity: true });
    const root = await createPost(alice, group.id, "Opslag");
    await admin`UPDATE users SET last_seen_at = now() WHERE id = ${alice.id}`;
    queue.clear();

    await comment(bob, root, "Kommentar");

    expect(await stored(NOTIFICATION_TYPES.reply)).toHaveLength(1);
    expect(queue.for(QUEUES.push)).toHaveLength(1);
    expect(queue.for(QUEUES.emailFlush)).toHaveLength(1);
  });

  it("is rolled back with the write that caused it", async () => {
    // The guarantee the whole design rests on: `notify()` runs in the CALLER's
    // transaction, so a request that fails afterwards leaves no notification
    // about a thing that never happened.
    await expect(
      withData({ id: bob.id, isStaff: false }, async (ctx) => {
        await notifyMembershipApproved(ctx, {
          groupId: group.id,
          userId: alice.id,
          actorId: bob.id,
        });
        // Proof the row exists inside the transaction, then blow it up.
        throw new Error("the write failed after the notification");
      }),
    ).rejects.toThrow("the write failed");

    expect(await stored()).toHaveLength(0);
    const pending = await admin`SELECT id FROM pending_notification_emails`;
    expect(pending).toHaveLength(0);
  });
});

describe("reactions", () => {
  it("notifies the author of the post reacted to", async () => {
    const root = await createPost(alice, group.id, "Et opslag med noget indhold");
    const res = await as(bob, {
      method: "PUT",
      url: `/api/v1/posts/${root}/reaction`,
      payload: JSON.stringify({ emoji: "👍" }),
    });
    expect(res.statusCode, res.body).toBe(200);

    const rows = await stored(NOTIFICATION_TYPES.reaction);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.user_id).toBe(alice.id);
    expect(rows[0]!.actor_id).toBe(bob.id);
    // The PRE-EXISTING post — reactions group by it (OSO-382).
    expect(rows[0]!.post_id).toBe(root);
    expect(rows[0]!.data.reaction).toBe("👍");
  });

  it("says nothing about a reaction to your own post", async () => {
    const root = await createPost(alice, group.id, "Mit opslag");
    await as(alice, {
      method: "PUT",
      url: `/api/v1/posts/${root}/reaction`,
      payload: JSON.stringify({ emoji: "❤️" }),
    });
    expect(await stored(NOTIFICATION_TYPES.reaction)).toHaveLength(0);
  });

  it("notifies once when the same person adds more emojis (quirk NP4, OSO-1242)", async () => {
    const root = await createPost(alice, group.id, "Opslag");
    for (const emoji of ["👍", "❤️", "🎉"]) {
      const res = await as(bob, {
        method: "PUT",
        url: `/api/v1/posts/${root}/reaction`,
        payload: JSON.stringify({ emoji }),
      });
      expect(res.statusCode, res.body).toBe(200);
    }

    const rows = await stored(NOTIFICATION_TYPES.reaction);
    expect(rows).toHaveLength(1);
    // OSO-907: the row names the latest emoji, through drizzle/0078.
    expect(rows[0]!.data.reaction).toBe("🎉");
  });

  /**
   * OSO-603, and the reason drizzle/0048 exists. `isNew` comes from
   * `reactions`, which DELETE empties — so undo-and-redo looks new, and the
   * first notification is still lying there unread. That is two identical bell
   * rows and two identical lines in one email, which is exactly what was
   * reported.
   *
   * Since OSO-1470 an undo through the API takes the row with it, so the
   * guard only meets a row left from before that: the undo here is made the
   * way it was then, the reaction gone and its notification still there.
   */
  it("does not notify twice when the reaction is removed and re-made unread", async () => {
    const root = await createPost(alice, group.id, "Opslag");
    await as(bob, {
      method: "PUT",
      url: `/api/v1/posts/${root}/reaction`,
      payload: JSON.stringify({ emoji: "👍" }),
    });
    await admin`DELETE FROM reactions WHERE post_id = ${root} AND user_id = ${bob.id}`;
    await as(bob, {
      method: "PUT",
      url: `/api/v1/posts/${root}/reaction`,
      payload: JSON.stringify({ emoji: "🎉" }),
    });

    const rows = await stored(NOTIFICATION_TYPES.reaction);
    expect(rows).toHaveLength(1);
    // The first row, re-worded to the reaction Bob has now (OSO-907).
    expect(rows[0]!.data.reaction).toBe("🎉");
  });

  it("notifies again once the recipient has read the first one", async () => {
    const root = await createPost(alice, group.id, "Opslag");
    await as(bob, {
      method: "PUT",
      url: `/api/v1/posts/${root}/reaction`,
      payload: JSON.stringify({ emoji: "👍" }),
    });
    await admin`UPDATE notifications SET read = true WHERE user_id = ${alice.id}`;

    await as(bob, { method: "DELETE", url: `/api/v1/posts/${root}/reaction` });
    await as(bob, {
      method: "PUT",
      url: `/api/v1/posts/${root}/reaction`,
      payload: JSON.stringify({ emoji: "🎉" }),
    });

    // The read row went with the reaction (OSO-1470); the new one is news.
    const rows = await admin<{ read: boolean; reaction: string }[]>`
      SELECT read, data->>'reaction' AS reaction FROM notifications
       WHERE notification_type = ${NOTIFICATION_TYPES.reaction}`;
    expect(rows).toEqual([{ read: false, reaction: "🎉" }]);
  });

  /**
   * OSO-1470, the half of NP4 the port skipped: Discourse's
   * `on_reaction_removed` destroyed the row. A reaction taken back left a bell
   * row (and its push) pointing at a comment with no pill on it.
   */
  it("withdraws the row, read or not, when the reactor takes back their last reaction", async () => {
    const root = await createPost(alice, group.id, "Opslag");
    const reply = await comment(alice, root, "En kommentar");
    for (const id of [root, reply]) {
      const res = await as(bob, {
        method: "PUT",
        url: `/api/v1/posts/${id}/reaction`,
        payload: JSON.stringify({ emoji: "❤️" }),
      });
      expect(res.statusCode, res.body).toBe(200);
    }
    await admin`UPDATE notifications SET read = true WHERE post_id = ${root}`;
    expect(await stored(NOTIFICATION_TYPES.reaction)).toHaveLength(2);
    queue.clear();

    for (const id of [root, reply]) {
      const res = await as(bob, {
        method: "DELETE",
        url: `/api/v1/posts/${id}/reaction?emoji=${encodeURIComponent("❤️")}`,
      });
      expect(res.statusCode, res.body).toBe(200);
    }

    expect(await stored(NOTIFICATION_TYPES.reaction)).toHaveLength(0);
    // Only the comment's row was unread, so only its withdrawal moved Alice's badge.
    expect(queue.for(QUEUES.badgeSync)).toEqual([{ userId: alice.id }]);
  });

  it("follows the reactor's latest remaining emoji when one of several is taken back", async () => {
    const root = await createPost(alice, group.id, "Opslag");
    for (const emoji of ["👍", "❤️"]) {
      await as(bob, {
        method: "PUT",
        url: `/api/v1/posts/${root}/reaction`,
        payload: JSON.stringify({ emoji }),
      });
    }
    await as(bob, {
      method: "DELETE",
      url: `/api/v1/posts/${root}/reaction?emoji=${encodeURIComponent("❤️")}`,
    });

    const rows = await stored(NOTIFICATION_TYPES.reaction);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.data.reaction).toBe("👍");
  });

  it("leaves another person's reaction row alone when one reactor takes theirs back", async () => {
    const root = await createPost(alice, group.id, "Opslag");
    for (const actor of [bob, carol]) {
      await as(actor, {
        method: "PUT",
        url: `/api/v1/posts/${root}/reaction`,
        payload: JSON.stringify({ emoji: "👍" }),
      });
    }
    await as(bob, { method: "DELETE", url: `/api/v1/posts/${root}/reaction?emoji=${encodeURIComponent("👍")}` });

    const rows = await stored(NOTIFICATION_TYPES.reaction);
    expect(rows.map((r) => [r.actor_id, r.data.reaction])).toEqual([[carol.id, "👍"]]);
  });

  it("rewrites only the swapper's own row (OSO-907)", async () => {
    const root = await createPost(alice, group.id, "Opslag");
    for (const [actor, emoji] of [[bob, "👍"], [carol, "👍"], [bob, "❤️"]] as const) {
      await as(actor, {
        method: "PUT",
        url: `/api/v1/posts/${root}/reaction`,
        payload: JSON.stringify({ emoji }),
      });
    }

    const rows = await stored(NOTIFICATION_TYPES.reaction);
    const byActor = new Map(rows.map((r) => [r.actor_id, r.data.reaction]));
    expect(byActor.get(bob.id)).toBe("❤️");
    expect(byActor.get(carol.id)).toBe("👍");
  });

  it("does not silence a DIFFERENT person's reaction to the same post", async () => {
    const root = await createPost(alice, group.id, "Opslag");
    for (const actor of [bob, carol]) {
      const res = await as(actor, {
        method: "PUT",
        url: `/api/v1/posts/${root}/reaction`,
        payload: JSON.stringify({ emoji: "👍" }),
      });
      expect(res.statusCode, res.body).toBe(200);
    }

    const rows = await stored(NOTIFICATION_TYPES.reaction);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.actor_id).sort()).toEqual(
      [bob.id, carol.id].sort(),
    );
  });

  it("honours the recipient's reactions switch", async () => {
    await setPreferences(alice.id, {
      push_reactions: false,
    });
    const root = await createPost(alice, group.id, "Opslag");
    queue.clear();
    await as(bob, {
      method: "PUT",
      url: `/api/v1/posts/${root}/reaction`,
      payload: JSON.stringify({ emoji: "👍" }),
    });

    // Push off and (by default) e-mail off: not in the list either.
    expect(await stored(NOTIFICATION_TYPES.reaction)).toHaveLength(0);
    expect(queue.for(QUEUES.push)).toHaveLength(0);
    expect(queue.for(QUEUES.emailFlush)).toHaveLength(0);
  });

  /**
   * drizzle/0065: a reaction's email is OFF by default while its push is on,
   * and `email_activity` — which still mails a reply — no longer speaks for it.
   */
  it("pushes a reaction but does not mail it, by default", async () => {
    await setPreferences(alice.id, { email_activity: true });
    const root = await createPost(alice, group.id, "Opslag");
    queue.clear();
    await as(bob, {
      method: "PUT",
      url: `/api/v1/posts/${root}/reaction`,
      payload: JSON.stringify({ emoji: "👍" }),
    });

    expect(queue.for(QUEUES.push)).toHaveLength(1);
    expect(queue.for(QUEUES.emailFlush)).toHaveLength(0);
  });
});

describe("membership", () => {
  let joinGroup: SeededGroup;

  beforeEach(async () => {
    joinGroup = await createGroup({ privacyLevel: "public_group", name: uniq("Ansøg") });
    await admin`UPDATE groups SET requires_approval = true WHERE id = ${joinGroup.id}`;
    await createMembership(alice.id, joinGroup.id, { status: "active", role: "admin" });
    await createMembership(carol.id, joinGroup.id, {
      status: "active",
      role: "moderator",
    });
  });

  it("tells the group's ADMINS about an application, and only the admins", async () => {
    const res = await as(bob, {
      method: "PUT",
      url: `/api/v1/groups/${joinGroup.id}/membership`,
      payload: JSON.stringify({}),
    });
    expect(res.statusCode, res.body).toBe(201);

    const rows = await stored(NOTIFICATION_TYPES.membershipRequest);
    // Carla is a MODERATOR, not an admin: applications are an admin decision.
    expect(rows.map((r) => r.user_id)).toEqual([alice.id]);
    expect(rows[0]!.actor_id).toBe(bob.id);
    expect(rows[0]!.group_id).toBe(joinGroup.id);
    expect(rows[0]!.data).toMatchObject({
      group: joinGroup.name,
      user_id: bob.id,
      display_name: bob.displayName,
    });
    // OSO-883: the link is built from `group_id` and the live name at read
    // time; no slug is snapshotted into the row any more.
    expect(rows[0]!.data).not.toHaveProperty("group_slug");
  });

  it("says nothing when the group is open, because there is no decision to make", async () => {
    const open = await createGroup({ privacyLevel: "public_group", name: uniq("Åben") });
    await createMembership(alice.id, open.id, { status: "active", role: "admin" });

    await as(bob, {
      method: "PUT",
      url: `/api/v1/groups/${open.id}/membership`,
      payload: JSON.stringify({}),
    });

    expect(await stored(NOTIFICATION_TYPES.membershipRequest)).toHaveLength(0);
  });

  it("tells the applicant when they are approved", async () => {
    await as(bob, {
      method: "PUT",
      url: `/api/v1/groups/${joinGroup.id}/membership`,
      payload: JSON.stringify({}),
    });
    await admin`DELETE FROM notifications`;

    const res = await as(alice, {
      method: "POST",
      url: `/api/v1/groups/${joinGroup.id}/members/${bob.id}/approve`,
    });
    expect(res.statusCode, res.body).toBe(200);

    const rows = await stored(NOTIFICATION_TYPES.membershipApproved);
    expect(rows.map((r) => r.user_id)).toEqual([bob.id]);
    expect(rows[0]!.actor_id).toBe(alice.id);
    expect(rows[0]!.group_id).toBe(joinGroup.id);
    expect(rows[0]!.data).not.toHaveProperty("group_slug");
  });

  it("respects the `groups` preference switch", async () => {
    await setPreferences(alice.id, { push_groups: false, email_groups: false });
    queue.clear();

    await as(bob, {
      method: "PUT",
      url: `/api/v1/groups/${joinGroup.id}/membership`,
      payload: JSON.stringify({}),
    });

    expect(await stored(NOTIFICATION_TYPES.membershipRequest)).toHaveLength(0);
    expect(queue.for(QUEUES.push)).toHaveLength(0);
    expect(queue.for(QUEUES.emailFlush)).toHaveLength(0);
  });

  it("tells the inviter when their invitation is accepted", async () => {
    const invited = await makeActor({ name: "Ida Inviteret" });
    const invite = await createInvite({
      groupId: joinGroup.id,
      invitedById: alice.id,
      email: invited.email,
    });

    const res = await as(invited, {
      method: "POST",
      url: `/api/v1/invites/token/${invite.token}/accept`,
    });
    expect(res.statusCode, res.body).toBe(200);

    const rows = await stored(NOTIFICATION_TYPES.inviteAccepted);
    expect(rows.map((r) => r.user_id)).toEqual([alice.id]);
    expect(rows[0]!.actor_id).toBe(invited.id);
  });

  /**
   * OSO-467 / §2.5. The pair to the test above, pointing the other way. The
   * assertion that matters is the SECOND one: an address with an account is
   * reached by notification INSTEAD OF the "create an account" mail, not as
   * well as it — being told to sign up for an app you are signed in to is the
   * thing this change removes.
   */
  it("tells somebody with an account that they have been invited", async () => {
    const target = await makeActor({ name: "Mona Modtager" });
    queue.clear();

    const res = await as(alice, {
      method: "POST",
      url: `/api/v1/groups/${joinGroup.id}/invites`,
      payload: JSON.stringify({ email: target.email }),
      headers: { "idempotency-key": `inv-${target.id}` },
    });
    expect(res.statusCode, res.body).toBe(201);

    const rows = await stored(NOTIFICATION_TYPES.inviteReceived);
    expect(rows.map((r) => r.user_id)).toEqual([target.id]);
    // The INVITER is the actor: the sentence names who invited you.
    expect(rows[0]!.actor_id).toBe(alice.id);
    expect(rows[0]!.data.invite_token).toEqual(expect.any(String));

    // No signup mail composed alongside it.
    const mails = queue.for(QUEUES.emailFlush);
    expect(
      mails.filter((m) => JSON.stringify(m).includes("opret-konto")),
    ).toHaveLength(0);
  });

  it("governs it with the same `groups` switch as the other membership news", async () => {
    const target = await makeActor({ name: "Stille Steen" });
    await setPreferences(target.id, { push_groups: false, email_groups: false });
    queue.clear();

    await as(alice, {
      method: "POST",
      url: `/api/v1/groups/${joinGroup.id}/invites`,
      payload: JSON.stringify({ email: target.email }),
      headers: { "idempotency-key": `quiet-${target.id}` },
    });

    // Both channels off: no row, so not in the list either.
    expect(await stored(NOTIFICATION_TYPES.inviteReceived)).toHaveLength(0);
    expect(queue.for(QUEUES.push)).toHaveLength(0);
    expect(queue.for(QUEUES.emailFlush)).toHaveLength(0);
  });
});

describe("events", () => {
  it("tells every member of the event's groups who asked for new events, except the creator", async () => {
    for (const member of [alice, bob, carol, dave]) {
      await admin`
        INSERT INTO group_notification_overrides (user_id, group_id, events_override)
        VALUES (${member.id}, ${group.id}, true)`;
    }
    const res = await as(alice, {
      method: "POST",
      url: "/api/v1/events",
      payload: JSON.stringify({
        title: "Fællesspisning",
        startsAt: new Date(Date.now() + 86_400_000).toISOString(),
        groupIds: [group.id],
      }),
    });
    expect(res.statusCode, res.body).toBe(201);

    expect(await recipients(NOTIFICATION_TYPES.eventCreated)).toEqual(
      [bob.id, carol.id, dave.id].sort((a, b) => a - b),
    );
    const rows = await stored(NOTIFICATION_TYPES.eventCreated);
    expect(rows[0]!.data).toMatchObject({ event_title: "Fællesspisning" });
    expect(rows[0]!.group_id).toBe(group.id);
    expect(rows[0]!.data).not.toHaveProperty("group_slug");
  });

  it("tells the attendees when the time or the place moves", async () => {
    const event = await seedEvent({ authorId: alice.id, groupIds: [group.id] });
    await seedRsvp(event.id, bob.id, "going");
    await seedRsvp(event.id, carol.id, "interested");
    await seedRsvp(event.id, dave.id, "not_going");

    const res = await as(alice, {
      method: "PATCH",
      url: `/api/v1/events/${event.id}`,
      payload: JSON.stringify({ location: "Fælleshuset" }),
    });
    expect(res.statusCode, res.body).toBe(200);

    // `not_going` already answered the question.
    expect(await recipients(NOTIFICATION_TYPES.eventUpdated)).toEqual(
      [bob.id, carol.id].sort((a, b) => a - b),
    );
    expect(
      (await stored(NOTIFICATION_TYPES.eventUpdated))[0]!.data.changed_fields,
    ).toEqual(["location"]);
  });

  it("says nothing when only an unremarkable field changed", async () => {
    const event = await seedEvent({ authorId: alice.id, groupIds: [group.id] });
    await seedRsvp(event.id, bob.id, "going");

    await as(alice, {
      method: "PATCH",
      url: `/api/v1/events/${event.id}`,
      payload: JSON.stringify({ description: "En ny beskrivelse" }),
    });

    expect(await stored(NOTIFICATION_TYPES.eventUpdated)).toHaveLength(0);
  });

  it("says nothing when the composer re-submits the SAME values", async () => {
    // The composer sends the whole form on every save, so an unchanged title
    // must not wake everybody up.
    const event = await seedEvent({ authorId: alice.id, groupIds: [group.id] });
    await seedRsvp(event.id, bob.id, "going");

    await as(alice, {
      method: "PATCH",
      url: `/api/v1/events/${event.id}`,
      payload: JSON.stringify({ title: event.title }),
    });

    expect(await stored(NOTIFICATION_TYPES.eventUpdated)).toHaveLength(0);
  });

  it("tells the attendees when the event is called off", async () => {
    const event = await seedEvent({ authorId: alice.id, groupIds: [group.id] });
    await seedRsvp(event.id, bob.id, "going");
    await seedRsvp(event.id, carol.id, "interested");

    const res = await as(alice, {
      method: "DELETE",
      url: `/api/v1/events/${event.id}`,
    });
    expect(res.statusCode, res.body).toBe(204);

    expect(await recipients(NOTIFICATION_TYPES.eventCancelled)).toEqual(
      [bob.id, carol.id].sort((a, b) => a - b),
    );
  });

  it("tells the organiser when somebody NEWLY says they are going", async () => {
    const event = await seedEvent({ authorId: alice.id, groupIds: [group.id] });

    await as(bob, {
      method: "PUT",
      url: `/api/v1/events/${event.id}/rsvp`,
      payload: JSON.stringify({ status: "interested" }),
    });
    expect(await stored(NOTIFICATION_TYPES.eventRsvp)).toHaveLength(0);

    await as(bob, {
      method: "PUT",
      url: `/api/v1/events/${event.id}/rsvp`,
      payload: JSON.stringify({ status: "going" }),
    });
    expect(await recipients(NOTIFICATION_TYPES.eventRsvp)).toEqual([alice.id]);

    // Saying it a second time is not a new answer.
    await as(bob, {
      method: "PUT",
      url: `/api/v1/events/${event.id}/rsvp`,
      payload: JSON.stringify({ status: "going" }),
    });
    expect(await stored(NOTIFICATION_TYPES.eventRsvp)).toHaveLength(1);
  });

  /**
   * "Ada, Bo og 3 andre deltager" collapses every sign-up row the organiser
   * has for the event, so a row left behind by somebody who stopped going
   * named and counted them for good. Every way of no longer going takes it.
   */
  it("takes the organiser's row back when the person stops going", async () => {
    const event = await seedEvent({ authorId: alice.id, groupIds: [group.id] });
    const rsvp = (who: typeof bob, status: string) =>
      as(who, {
        method: "PUT",
        url: `/api/v1/events/${event.id}/rsvp`,
        payload: JSON.stringify({ status }),
      });

    // Going, then "deltager ikke": the row goes.
    await rsvp(bob, "going");
    await rsvp(carol, "going");
    expect(await stored(NOTIFICATION_TYPES.eventRsvp)).toHaveLength(2);
    await rsvp(bob, "not_going");
    expect(await stored(NOTIFICATION_TYPES.eventRsvp)).toHaveLength(1);

    // "Interesseret" is not going either.
    await rsvp(carol, "interested");
    expect(await stored(NOTIFICATION_TYPES.eventRsvp)).toHaveLength(0);

    // Going again rings again; retracting the answer takes it back.
    await rsvp(bob, "going");
    expect(await stored(NOTIFICATION_TYPES.eventRsvp)).toHaveLength(1);
    const retracted = await as(bob, { method: "DELETE", url: `/api/v1/events/${event.id}/rsvp` });
    expect(retracted.statusCode, retracted.body).toBeLessThan(300);
    expect(await stored(NOTIFICATION_TYPES.eventRsvp)).toHaveLength(0);
  });

  it("leaves the row of somebody still going, whatever a caller passes", async () => {
    const event = await seedEvent({ authorId: alice.id, groupIds: [group.id] });
    await as(bob, {
      method: "PUT",
      url: `/api/v1/events/${event.id}/rsvp`,
      payload: JSON.stringify({ status: "going" }),
    });
    await admin`SELECT app_withdraw_event_rsvp_notifications(${event.id}, ${`{${bob.id}}`}::bigint[])`;
    expect(await stored(NOTIFICATION_TYPES.eventRsvp)).toHaveLength(1);
  });

  it("does not congratulate the organiser on their own attendance", async () => {
    const event = await seedEvent({ authorId: alice.id, groupIds: [group.id] });
    await as(alice, {
      method: "PUT",
      url: `/api/v1/events/${event.id}/rsvp`,
      payload: JSON.stringify({ status: "going" }),
    });
    expect(await stored(NOTIFICATION_TYPES.eventRsvp)).toHaveLength(0);
  });

  it("tells the merely INTERESTED the moment the event fills up", async () => {
    const event = await seedEvent({
      authorId: alice.id,
      groupIds: [group.id],
      capacity: 2,
    });
    await seedRsvp(event.id, carol.id, "interested");
    await seedRsvp(event.id, dave.id, "going");

    await as(bob, {
      method: "PUT",
      url: `/api/v1/events/${event.id}/rsvp`,
      payload: JSON.stringify({ status: "going" }),
    });

    expect(await recipients(NOTIFICATION_TYPES.eventFull)).toEqual([carol.id]);
  });

  /**
   * OSO-391, end to end: the bell row is still written for everybody, and
   * NOTHING is queued. `push_events` and `email_events` are both on here —
   * push by default, email seeded (off for a new member since OSO-925) — and
   * it stays quiet.
   */
  it("queues neither push nor email nor a bell row for a NEW event by default (OSO-391)", async () => {
    for (const member of [bob, carol, dave]) await setPreferences(member.id, { email_events: true });
    await as(alice, {
      method: "POST",
      url: "/api/v1/events",
      payload: JSON.stringify({
        title: "Stille begivenhed",
        startsAt: new Date(Date.now() + 86_400_000).toISOString(),
        groupIds: [group.id],
      }),
    });

    // Opt-in on push, so not in the list either: "Ved alle nye begivenheder"
    // is what puts a new event there. It still reaches the daily e-mail.
    expect(await recipients(NOTIFICATION_TYPES.eventCreated)).toEqual([]);
    expect(queue.for(QUEUES.push)).toHaveLength(0);
    expect(queue.for(QUEUES.emailFlush)).toHaveLength(0);
  });

  it("respects the `events` preference switch", async () => {
    // On an event UPDATE, which stays opt-OUT: the switch has to keep working
    // for the five types that reach people who already answered.
    const event = await seedEvent({ authorId: alice.id, groupIds: [group.id] });
    await seedRsvp(event.id, bob.id, "going");
    await seedRsvp(event.id, carol.id, "going");
    await setPreferences(bob.id, { push_events: false, email_events: false });
    queue.clear();

    await as(alice, {
      method: "PATCH",
      url: `/api/v1/events/${event.id}`,
      payload: JSON.stringify({ location: "Fælleshuset" }),
    });

    // Carla still hears about it; Bo does not.
    const pushed = queue
      .for(QUEUES.push)
      .map((job) => Number(job.userId));
    expect(pushed).not.toContain(bob.id);
    expect(pushed).toContain(carol.id);
  });
});

describe("moderation", () => {
  let modGroup: SeededGroup;

  beforeEach(async () => {
    modGroup = await createGroup({ privacyLevel: "public_group", name: uniq("Modereret") });
    await createMembership(alice.id, modGroup.id, { status: "active", role: "admin" });
    await createMembership(carol.id, modGroup.id, {
      status: "active",
      role: "moderator",
    });
    await createMembership(bob.id, modGroup.id, { status: "active" });
    await createMembership(dave.id, modGroup.id, { status: "active" });
  });

  it("tells every admin and moderator, and honours an explicit opt-OUT", async () => {
    // `notify_on_flags` DEFAULTS TRUE (drizzle/0036). It used to default false,
    // and this test used to assert the consequence — that a moderator who had
    // not found the switch heard nothing — as if it were the feature. It was
    // the bug: out of the box, a group's queue paged nobody. So the opt-in is
    // gone and what is pinned here is the switch still working in the one
    // direction that remains, for Carla, who turned it off.
    await admin`UPDATE memberships SET notify_on_flags = false
                 WHERE group_id = ${modGroup.id} AND user_id = ${carol.id}`;
    const post = await createPost(bob, modGroup.id, "Noget indhold");
    await admin`DELETE FROM notifications`;

    const res = await as(dave, {
      method: "POST",
      url: `/api/v1/posts/${post}/flags`,
      payload: JSON.stringify({ reason: "upassende" }),
    });
    expect(res.statusCode, res.body).toBe(201);

    // Ada is an admin and never touched the switch; Carla is a moderator who
    // turned it off. Bo authored the post and David reported it.
    expect(await recipients(NOTIFICATION_TYPES.contentFlagged)).toEqual([alice.id]);
    const row = (await stored(NOTIFICATION_TYPES.contentFlagged))[0]!;
    expect(row.data).toMatchObject({ reason: "upassende", group: modGroup.name });
    // The REPORTER is not the subject and must not get an avatar on it.
    expect(row.actor_id).toBeNull();
    // A PERSON did this, so the sentence stays "Anmeldt indhold" — the
    // wordlist's row is the one that carries `automatic`.
    expect(row.data.automatic).toBeUndefined();
  });

  /**
   * OSO-883. The push and the email have no viewer and no live lookup:
   * `storedGroup()` builds their link from `data` alone, and since the slug
   * left `data` it needs `data.group_id`. A moderator's push about a report
   * must open the group's queue — the only place the report can be acted on
   * — not fall through to `/notifikationer`.
   */
  it("links the push for a report to the group's moderation queue", async () => {
    const post = await createPost(bob, modGroup.id, "Noget indhold");
    await admin`DELETE FROM notifications`;

    const res = await as(dave, {
      method: "POST",
      url: `/api/v1/posts/${post}/flags`,
      payload: JSON.stringify({ reason: "upassende" }),
    });
    expect(res.statusCode, res.body).toBe(201);

    const row = (await stored(NOTIFICATION_TYPES.contentFlagged))[0]!;
    const notification = await notificationsRepo.withSystemData((ctx) =>
      notificationsRepo.findNotificationForJob(ctx, row.id),
    );
    expect(buildPushPayload(notification!).data.url).toBe(
      groupPath(modGroup.id, "/admin/moderering"),
    );
  });

  it("never tells the flagged post's own author", async () => {
    // Ada is the group's admin AND the author. Carla is the other moderator,
    // and she is asserted on for a reason: under the old opt-in default this
    // test read `toHaveLength(0)`, which an fan-out that reached NOBODY would
    // have satisfied just as well as one that correctly skipped the author.
    // Carla's row is what tells the two apart.
    const post = await createPost(alice, modGroup.id, "Adas eget opslag");
    await admin`DELETE FROM notifications`;

    await as(dave, {
      method: "POST",
      url: `/api/v1/posts/${post}/flags`,
      payload: JSON.stringify({}),
    });

    const got = await recipients(NOTIFICATION_TYPES.contentFlagged);
    expect(got).not.toContain(alice.id);
    expect(got).toEqual([carol.id]);
  });

  it("fans an AUTOMATIC flag out the same way, with no actor at all", async () => {
    await admin`INSERT INTO moderation_words (group_id, word)
                 VALUES (${modGroup.id}, 'spamord')`;

    await createPost(bob, modGroup.id, "Her er et spamord i teksten");

    const rows = await stored(NOTIFICATION_TYPES.contentFlagged);
    expect(rows.map((r) => r.user_id).sort((a, b) => a - b)).toEqual(
      [alice.id, carol.id].sort((a, b) => a - b),
    );
    expect(rows[0]!.actor_id).toBeNull();
    expect(String(rows[0]!.data.reason)).toContain("spamord");
  });

  /**
   * A wordlist match is not a hold, and the two now say so.
   *
   * `moderationVerdict` returns `hold: false` for a matched word — the post is
   * published and the group can read it — and `hold: true` only for
   * `approval_mode`. Both used to produce `contentFlagged`, so a moderator saw
   * "markeret til gennemgang" either way and could not tell whether anybody
   * was waiting on them.
   */
  it("calls a wordlist match a FLAG, never a pending approval", async () => {
    await admin`INSERT INTO moderation_words (group_id, word)
                 VALUES (${modGroup.id}, 'andetspamord')`;

    await createPost(bob, modGroup.id, "Her er et andetspamord i teksten");

    const rows = await stored(NOTIFICATION_TYPES.contentFlagged);
    expect(rows).not.toHaveLength(0);
    expect(await stored(NOTIFICATION_TYPES.pendingApproval)).toHaveLength(0);
    // …and it is marked as the machine's doing, because the sentence for a
    // wordlist match is not "Anmeldt indhold" and `actor_id` is null on BOTH
    // arms — so nothing else in the row could tell the two apart.
    expect(rows[0]!.data).toMatchObject({ automatic: true });
  });

  /**
   * The other half of the queue: a post nobody can see yet.
   *
   * `approval_mode` holds a post and the author is left looking at a group
   * that appears to have swallowed it. Until `pendingApproval` (1022) existed
   * this fired `contentFlagged`, so the moderators' bell said "markeret til
   * gennemgang" for both a report about content the group had already read and
   * a hold on content it had not — and, because `notify_on_flags` defaulted
   * false, usually said it to nobody at all.
   */
  it("pages the moderators when approval mode HOLDS a post", async () => {
    await admin`DELETE FROM notifications`;
    await createPost(bob, approvalGroup.id, "Venter på en beslutning");

    const rows = await stored(NOTIFICATION_TYPES.pendingApproval);
    // Ada is the group's only admin; Bo wrote it and is never told about his
    // own post. Nobody ticked a box to be here — that is the point.
    expect(rows.map((r) => r.user_id)).toEqual([alice.id]);
    // The group's SETTING held this post, not a person, so there is no actor.
    expect(rows[0]!.actor_id).toBeNull();
    expect(rows[0]!.data).toMatchObject({ group: approvalGroup.name });
    // And it is NOT also announced as a report.
    expect(await stored(NOTIFICATION_TYPES.contentFlagged)).toHaveLength(0);
  });

  it("holds a COMMENT the same way, and says the same thing about it", async () => {
    const root = await createPost(alice, approvalGroup.id, "Tråd i godkendelse");
    await admin`DELETE FROM notifications`;
    await comment(bob, root, "En kommentar der skal godkendes");

    expect(await recipients(NOTIFICATION_TYPES.pendingApproval)).toEqual([alice.id]);
  });

  it("never names the author of a held ANONYMOUS post", async () => {
    await admin`UPDATE groups SET moderation_mode = 'approval_mode',
                                  allow_anonymous_posts = true
                 WHERE id = ${anonGroup.id}`;
    await admin`DELETE FROM notifications`;
    try {
      await createPost(bob, anonGroup.id, "Anonymt og tilbageholdt", {
        isAnonymous: true,
      });

      const rows = await stored(NOTIFICATION_TYPES.pendingApproval);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.user_id).toBe(alice.id);
      // Quirk NP3. The queue refuses to name an anonymous author; a
      // notification ABOUT the held post must not be the channel that does.
      expect(rows[0]!.data.display_name).toBe("Anonym");
      expect(JSON.stringify(rows[0]!.data)).not.toContain(bob.displayName);
    } finally {
      await admin`UPDATE groups SET moderation_mode = 'flag_mode'
                   WHERE id = ${anonGroup.id}`;
    }
  });

  /**
   * A sub-group run from its parent still has somebody to page.
   *
   * `flagNotifyRecipientIds` used to select the group's OWN membership rows
   * only, and the last-admin guard is waived for a sub-group whose admins are
   * inherited — so a sub-group can legitimately have zero own-row admins and
   * the recipient list came back empty. The producer returned at
   * `recipients.length === 0` and the author waited with no upper bound: the
   * exact bug the default flip exists to close, still live one level down.
   * `groupModeratorIds` (the spam-report audience) always knew about parent
   * admins; the two share the predicate now.
   */
  it("pages the PARENT group's admins for a sub-group with none of its own", async () => {
    // PRIVATE on both levels, which is the shape this actually ships in: the
    // recipient query reads `memberships` through the policy, and the post's
    // author is a member of the CHILD only. If the parent's admin rows were
    // invisible to them, the fan-out would silently be empty again.
    const parent = await createGroup({
      name: uniq("Paraply"),
      privacyLevel: "private_group",
    });
    await createMembership(alice.id, parent.id, { status: "active", role: "admin" });
    const child = await createGroup({
      name: uniq("Underafdeling"),
      parentId: parent.id,
      privacyLevel: "private_group",
    });
    await admin`UPDATE groups SET moderation_mode = 'approval_mode' WHERE id = ${child.id}`;
    // Bo belongs to the sub-group and nothing else; it has no admin of its own.
    await createMembership(bob.id, child.id, { status: "active" });
    await admin`DELETE FROM notifications`;

    await createPost(bob, child.id, "Holdt tilbage i en underafdeling");

    expect(await recipients(NOTIFICATION_TYPES.pendingApproval)).toEqual([alice.id]);
  });

  it("does not page a moderator who turned the switch off", async () => {
    await admin`UPDATE memberships SET notify_on_flags = false
                 WHERE group_id = ${approvalGroup.id} AND user_id = ${alice.id}`;
    await admin`DELETE FROM notifications`;
    try {
      await createPost(bob, approvalGroup.id, "Ingen skal have besked");
      expect(await stored(NOTIFICATION_TYPES.pendingApproval)).toHaveLength(0);
    } finally {
      await admin`UPDATE memberships SET notify_on_flags = true
                   WHERE group_id = ${approvalGroup.id} AND user_id = ${alice.id}`;
    }
  });

  it("tells the author when their post is rejected, while it still exists", async () => {
    const post = await createPost(bob, modGroup.id, "Et opslag der bliver afvist");
    await as(dave, {
      method: "POST",
      url: `/api/v1/posts/${post}/flags`,
      payload: JSON.stringify({}),
    });
    const flag = await admin<{ id: number }[]>`
      SELECT id FROM moderation_flags WHERE post_id = ${post}`;
    await admin`DELETE FROM notifications`;

    const res = await as(alice, {
      method: "POST",
      url: `/api/v1/flags/${Number(flag[0]!.id)}/hide-post`,
      payload: JSON.stringify({ note: "Overtræder reglerne" }),
    });
    expect(res.statusCode, res.body).toBe(200);

    const rows = await stored(NOTIFICATION_TYPES.postRejected);
    expect(rows.map((r) => r.user_id)).toEqual([bob.id]);
    expect(rows[0]!.data).toMatchObject({
      review_note: "Overtræder reglerne",
      excerpt: "Et opslag der bliver afvist",
    });
    // Which moderator decided is not the author's business.
    expect(rows[0]!.actor_id).toBeNull();
  });

  it("still carries the real excerpt when the verdict DELETES the post", async () => {
    const post = await createPost(bob, modGroup.id, "Indhold der bliver slettet");
    await as(dave, {
      method: "POST",
      url: `/api/v1/posts/${post}/flags`,
      payload: JSON.stringify({}),
    });
    const flag = await admin<{ id: number }[]>`
      SELECT id FROM moderation_flags WHERE post_id = ${post}`;
    await admin`DELETE FROM notifications`;

    const verdict = await as(alice, {
      method: "POST",
      url: `/api/v1/flags/${Number(flag[0]!.id)}/delete-post`,
      payload: JSON.stringify({}),
    });
    expect(verdict.statusCode, verdict.body).toBe(200);

    const rows = await stored(NOTIFICATION_TYPES.postRejected);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.data.excerpt).toBe("Indhold der bliver slettet");
  });

  it("says nothing when the moderator APPROVES the content", async () => {
    const post = await createPost(bob, modGroup.id, "Helt uskyldigt");
    await as(dave, {
      method: "POST",
      url: `/api/v1/posts/${post}/flags`,
      payload: JSON.stringify({}),
    });
    const flag = await admin<{ id: number }[]>`
      SELECT id FROM moderation_flags WHERE post_id = ${post}`;
    await admin`DELETE FROM notifications`;

    await as(alice, {
      method: "POST",
      url: `/api/v1/flags/${Number(flag[0]!.id)}/dismiss`,
    });

    expect(await stored()).toHaveLength(0);
  });
});

describe("direct messages", () => {
  async function startConversation(
    from: Actor,
    to: Actor[],
    raw: string,
    startAsGroup = false,
  ): Promise<number> {
    /**
     * IDS, NOT USERNAMES (D8, ruling O-21): the picker already holds the id,
     * and resolving a handle server-side is the step that let an admin message
     * an unrelated same-named account.
     */
    const res = await as(from, {
      method: "POST",
      url: "/api/v1/conversations",
      payload: JSON.stringify({
        recipientUserIds: to.map((u) => u.id),
        ...(startAsGroup ? { startAsGroup } : {}),
        bodyMarkdown: raw,
      }),
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<{ data: { id: number } }>().data.id;
  }

  it("notifies the recipient, with NO excerpt while the gate is closed", async () => {
    await startConversation(bob, [carol], "Hej Carla, har du tid på fredag?");

    const rows = await stored(NOTIFICATION_TYPES.directMessage);
    expect(rows.map((r) => r.user_id)).toEqual([carol.id]);
    expect(rows[0]!.actor_id).toBe(bob.id);
    expect(rows[0]!.data).toMatchObject({
      gated: true,
      // The push body falls back to the excerpt; handing it over would give
      // away exactly the text the accept gate is withholding.
      excerpt: "",
      is_group: false,
      participant_count: 2,
    });
    // No group, so the per-group override is correctly out of the picture.
    expect(rows[0]!.group_id).toBeNull();
    // A DM has no title, and `notificationTitle` falls back to `topic_title`
    // for the push body and the mail subject.
    expect(rows[0]!.data.topic_title).toBeUndefined();
  });

  it("carries the excerpt once the conversation has been accepted", async () => {
    const id = await startConversation(bob, [carol], "Første besked");
    await as(carol, { method: "POST", url: `/api/v1/conversations/${id}/accept` });
    await admin`DELETE FROM notifications`;

    await as(bob, {
      method: "POST",
      url: `/api/v1/conversations/${id}/messages`,
      payload: JSON.stringify({ bodyMarkdown: "Anden besked" }),
    });

    const rows = await stored(NOTIFICATION_TYPES.directMessage);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.data).toMatchObject({ gated: false, excerpt: expect.stringMatching(/^dm1\./) });
    expect(await openStoredExcerpt(Number(rows[0]!.id))).toBe("Anden besked");
  });

  it("says nothing to the author of the message", async () => {
    const id = await startConversation(bob, [carol], "Hej");
    await admin`DELETE FROM notifications`;
    await as(bob, {
      method: "POST",
      url: `/api/v1/conversations/${id}/messages`,
      payload: JSON.stringify({ bodyMarkdown: "Igen" }),
    });

    expect(await recipients(NOTIFICATION_TYPES.directMessage)).toEqual([carol.id]);
  });

  it("is silent for somebody who MUTED the conversation", async () => {
    const id = await startConversation(bob, [carol], "Hej");
    await as(carol, {
      // `PUT …/mute` is `PATCH …/participation {muted}` — an ABSOLUTE value on
      // the viewer's own seat, not a toggle two tabs can race (§2.10).
      method: "PATCH",
      url: `/api/v1/conversations/${id}/participation`,
      payload: JSON.stringify({ muted: true }),
    });
    await admin`DELETE FROM notifications`;

    await as(bob, {
      method: "POST",
      url: `/api/v1/conversations/${id}/messages`,
      payload: JSON.stringify({ bodyMarkdown: "Er du der?" }),
    });

    expect(await stored(NOTIFICATION_TYPES.directMessage)).toHaveLength(0);
  });

  it("is silent for somebody who DECLINED it", async () => {
    const id = await startConversation(bob, [carol], "Hej");
    await as(carol, { method: "POST", url: `/api/v1/conversations/${id}/decline` });
    await admin`DELETE FROM notifications`;

    await as(bob, {
      method: "POST",
      url: `/api/v1/conversations/${id}/messages`,
      payload: JSON.stringify({ bodyMarkdown: "Hallo?" }),
    });

    expect(await stored(NOTIFICATION_TYPES.directMessage)).toHaveLength(0);
  });

  it("is silent for somebody who BLOCKED the sender", async () => {
    // The block is recorded before the conversation exists, so the recipient's
    // seat is written `declined` and no notification is ever produced.
    await admin`
      INSERT INTO dm_blocks (user_id, blocked_user_id)
      VALUES (${dave.id}, ${bob.id})`;

    await startConversation(bob, [dave], "Lad mig fortælle dig om et tilbud");

    expect(await stored(NOTIFICATION_TYPES.directMessage)).toHaveLength(0);
    await admin`DELETE FROM dm_blocks WHERE user_id = ${dave.id}`;
  });

  it("honours the `messages` preference switch", async () => {
    await setPreferences(carol.id, {
      push_messages: false,
      email_messages: false,
    });
    queue.clear();

    await startConversation(bob, [carol], "Hej igen");

    expect(await stored(NOTIFICATION_TYPES.directMessage)).toHaveLength(0);
    expect(queue.for(QUEUES.push)).toHaveLength(0);
    expect(queue.for(QUEUES.emailFlush)).toHaveLength(0);
  });

  it("tells somebody they were ADDED to an existing conversation", async () => {
    // A group conversation: a 1:1 never grows.
    const id = await startConversation(bob, [carol], "Vi to", true);
    await admin`DELETE FROM notifications`;

    const res = await as(bob, {
      method: "POST",
      url: `/api/v1/conversations/${id}/participants`,
      payload: JSON.stringify({ userIds: [dave.id] }),
    });
    expect(res.statusCode, res.body).toBe(200);

    const rows = await stored(NOTIFICATION_TYPES.directMessage);
    expect(rows.map((r) => r.user_id)).toEqual([dave.id]);
    expect(rows[0]!.data).toMatchObject({
      added: true,
      excerpt: "",
      is_group: true,
      participant_count: 3,
    });
    // The accept gate travels with an add as with a message, so the push
    // can withhold a stranger's face (dm-push.ts).
    expect(typeof (rows[0]!.data as { gated?: unknown }).gated).toBe("boolean");
  });

  it("routes a spam report to the group's moderators, with no message text", async () => {
    const reportGroup = await createGroup({
      privacyLevel: "public_group",
      name: uniq("Anmeldelser"),
    });
    for (const actor of [alice, bob, carol, dave]) {
      await createMembership(actor.id, reportGroup.id, { status: "active" });
    }
    await admin`UPDATE memberships SET role = 'admin'
                 WHERE group_id = ${reportGroup.id} AND user_id = ${alice.id}`;
    await admin`UPDATE memberships SET role = 'moderator'
                 WHERE group_id = ${reportGroup.id} AND user_id = ${dave.id}`;
    // Every row OFF, so the fan-out below cannot be explained by the switch.
    await admin`UPDATE memberships SET notify_on_flags = false
                 WHERE group_id = ${reportGroup.id}`;

    const id = await startConversation(bob, [carol], "Køb billige ure her");
    await admin`DELETE FROM notifications`;

    const res = await as(carol, {
      method: "POST",
      url: `/api/v1/conversations/${id}/reports`,
      payload: JSON.stringify({
        userId: bob.id,
        groupId: reportGroup.id,
        reason: "spam",
      }),
    });
    expect(res.statusCode, res.body).toBe(201);

    const rows = await stored(NOTIFICATION_TYPES.dmReport);
    // Ada (admin) and David (moderator). NOT the reporter, NOT the reported.
    expect(rows.map((r) => r.user_id).sort((a, b) => a - b)).toEqual(
      [alice.id, dave.id].sort((a, b) => a - b),
    );
    expect(rows[0]!.data).toMatchObject({ reported_display_name: bob.displayName });
    expect(rows[0]!.group_id).toBe(reportGroup.id);
    expect(rows[0]!.data).not.toHaveProperty("group_slug");
    // The reported content lives ONLY behind the authenticated admin endpoint.
    expect(rows[0]!.root_post_id).toBeNull();
    expect(rows[0]!.post_id).toBeNull();
    expect(JSON.stringify(rows[0]!.data)).not.toContain("billige ure");
    expect(rows[0]!.data.excerpt).toBe(
      "Carla Carlsen har anmeldt Bo Bendtsen",
    );
    // NOT GOVERNED BY `notify_on_flags`, and the setup above turned it off for
    // every row in this group so that the fan-out just asserted is the proof.
    // This used to read the other way round — assert nobody had ticked the box
    // — which stopped meaning anything once the column defaulted to true
    // (drizzle/0036). A report must not be silenceable by a moderation
    // preference, so the switch is set against it here on purpose.
    const optedIn = await admin`
      SELECT 1 FROM memberships
       WHERE group_id = ${reportGroup.id} AND notify_on_flags`;
    expect(optedIn).toHaveLength(0);
  });

  it("includes the PARENT group's admins, who moderate by inheritance", async () => {
    const parent = await createGroup({
      privacyLevel: "public_group",
      name: uniq("Paraply"),
    });
    const child = await createGroup({
      privacyLevel: "public_group",
      name: uniq("Lokal"),
      parentId: parent.id,
    });
    // Ada administers the PARENT and holds no row on the child at all.
    await createMembership(alice.id, parent.id, { status: "active", role: "admin" });
    await createMembership(bob.id, child.id, { status: "active" });
    await createMembership(carol.id, child.id, { status: "active" });

    const id = await startConversation(bob, [carol], "Spam i lokalgruppen");
    await admin`DELETE FROM notifications`;

    const res = await as(carol, {
      method: "POST",
      url: `/api/v1/conversations/${id}/reports`,
      payload: JSON.stringify({ userId: bob.id, groupId: child.id }),
    });
    expect(res.statusCode, res.body).toBe(201);

    expect(await recipients(NOTIFICATION_TYPES.dmReport)).toEqual([alice.id]);
  });

  it("does not fan a SECOND open report about the same person out again", async () => {
    const reportGroup = await createGroup({
      privacyLevel: "public_group",
      name: uniq("Gentagne"),
    });
    for (const actor of [alice, bob, carol]) {
      await createMembership(actor.id, reportGroup.id, { status: "active" });
    }
    await admin`UPDATE memberships SET role = 'admin'
                 WHERE group_id = ${reportGroup.id} AND user_id = ${alice.id}`;

    const first = await startConversation(bob, [carol], "Første spam");
    await as(carol, {
      method: "POST",
      url: `/api/v1/conversations/${first}/reports`,
      payload: JSON.stringify({ userId: bob.id, groupId: reportGroup.id }),
    });
    expect(await stored(NOTIFICATION_TYPES.dmReport)).toHaveLength(1);

    const second = await startConversation(bob, [carol], "Anden spam");
    await as(carol, {
      method: "POST",
      url: `/api/v1/conversations/${second}/reports`,
      payload: JSON.stringify({ userId: bob.id, groupId: reportGroup.id }),
    });

    // The report is recorded; the moderators are not paged twice about a case
    // they already have open.
    const reports = await admin`
      SELECT id FROM dm_reports
       WHERE reported_user_id = ${bob.id} AND group_id = ${reportGroup.id}`;
    expect(reports).toHaveLength(2);
    expect(await stored(NOTIFICATION_TYPES.dmReport)).toHaveLength(1);
  });

  /**
   * OSO-597. A group bot is a seated participant, so both halves of this are
   * about a conversation with one in it.
   *
   * The actor is made a bot by flipping the column rather than by going
   * through `POST /groups/{ref}/bot`: `is_bot` is the only fact either rule
   * reads, and the route would drag the whole `group_bots` experiment flag and
   * an LLM configuration into a file about notifications.
   */
  describe("a bot in the room", () => {
    it("pushes its reply even to somebody who is looking at the app", async () => {
      const bot = await makeActor({ name: "Tali-bot" });
      await admin`UPDATE users SET is_bot = true WHERE id = ${bot.id}`;
      // A bot is written to only through a shared group (`messagingVerdict`),
      // and a real group bot is a member of the group it belongs to.
      await createMembership(bot.id, group.id, { status: "active" });
      try {
        const id = await startConversation(bob, [bot], "Kære Tali-bot: hvad nu?");
        // Bo asked ten seconds ago — the state a bot's answer always arrives
        // in, and the one that silenced it before OSO-597/OSO-842.
        await admin`UPDATE users SET last_seen_at = now() WHERE id = ${bob.id}`;
        queue.clear();

        const res = await as(bot, {
          method: "POST",
          url: `/api/v1/conversations/${id}/messages`,
          payload: JSON.stringify({ bodyMarkdown: "Her er svaret." }),
        });
        expect(res.statusCode, res.body).toBe(201);

        expect(await recipients(NOTIFICATION_TYPES.directMessage)).toEqual([bob.id]);
        expect(queue.for(QUEUES.push)).toHaveLength(1);
      } finally {
        await admin`UPDATE users SET last_seen_at = NULL WHERE id = ${bob.id}`;
      }
    });

    it("pushes a PERSON's message to somebody using Theta too (OSO-842)", async () => {
      const id = await startConversation(bob, [carol], "Hej");
      await admin`UPDATE users SET last_seen_at = now() WHERE id = ${carol.id}`;
      try {
        queue.clear();
        await as(bob, {
          method: "POST",
          url: `/api/v1/conversations/${id}/messages`,
          payload: JSON.stringify({ bodyMarkdown: "Og en til" }),
        });

        expect(await stored(NOTIFICATION_TYPES.directMessage)).not.toHaveLength(0);
        expect(queue.for(QUEUES.push)).toHaveLength(1);
      } finally {
        await admin`UPDATE users SET last_seen_at = NULL WHERE id = ${carol.id}`;
      }
    });

    it("is not itself a recipient — no bell row, no push job", async () => {
      const bot = await makeActor({ name: "Robo-Rasmus" });
      await admin`UPDATE users SET is_bot = true WHERE id = ${bot.id}`;
      await createMembership(bot.id, group.id, { status: "active" });
      const id = await startConversation(bob, [carol, bot], "Hej alle");
      await admin`DELETE FROM notifications`;
      queue.clear();

      await as(bob, {
        method: "POST",
        url: `/api/v1/conversations/${id}/messages`,
        payload: JSON.stringify({ bodyMarkdown: "Kære Robo-Rasmus: hej" }),
      });

      // Carla hears about it; the bot has no bell to ring and no device to
      // wake, and its own work arrives on `theta.botReply` instead.
      expect(await recipients(NOTIFICATION_TYPES.directMessage)).toEqual([carol.id]);
      expect(queue.for(QUEUES.push)).toHaveLength(1);
    });
  });
});


// New posts and comments in a group — the opt-in fan-out (OSO-395)

describe("a new post in a group", () => {
  it("tells nobody by default — the category is OFF", async () => {
    await createPost(alice, group.id, "Et helt almindeligt opslag");
    expect(await stored(NOTIFICATION_TYPES.postCreated)).toHaveLength(0);
  });

  it("tells the members who switched it on, and only them", async () => {
    // Bo asked account-wide; Carla asked for THIS group only; David asked for
    // nothing and must stay silent.
    await setPreferences(bob.id, { push_posts: true });
    await setGroupOverride(carol.id, group.id, { postsOverride: true });

    await createPost(alice, group.id, "Nyt opslag i haven");

    expect(await recipients(NOTIFICATION_TYPES.postCreated)).toEqual(
      [bob.id, carol.id].sort((a, b) => a - b),
    );
  });

  it("never tells the author, even when they asked for the group", async () => {
    await setPreferences(alice.id, { push_posts: true });
    await createPost(alice, group.id, "Mit eget opslag");
    expect(await recipients(NOTIFICATION_TYPES.postCreated)).toEqual([]);
  });

  it("never tells a non-member, whatever they have switched on", async () => {
    await setPreferences(outsider.id, { push_posts: true, email_posts: true });
    await createPost(alice, group.id, "Kun for medlemmer");
    expect(await recipients(NOTIFICATION_TYPES.postCreated)).toEqual([]);
  });

  it("lets a MUTED group beat an explicit yes", async () => {
    await setPreferences(bob.id, { push_posts: true });
    // "Lydløs" plus a leftover yes underneath it: the mute wins, and it wins
    // before the row is written rather than after.
    await setGroupOverride(bob.id, group.id, { muted: true, postsOverride: true });

    await createPost(alice, group.id, "Larm");
    expect(await recipients(NOTIFICATION_TYPES.postCreated)).toEqual([]);
  });

  it("lets a per-group NO beat an account-wide yes", async () => {
    await setPreferences(bob.id, { push_posts: true, email_posts: true });
    await setGroupOverride(bob.id, group.id, { postsOverride: false });

    await createPost(alice, group.id, "For travl gruppe");
    expect(await recipients(NOTIFICATION_TYPES.postCreated)).toEqual([]);
  });

  it("stays silent for a post HELD for review", async () => {
    await setPreferences(bob.id, { push_posts: true });
    // Bo is an ordinary member of a group in approval mode, so his own post is
    // held — and Carla, who also asked, hears nothing until it is approved.
    await setPreferences(carol.id, { push_posts: true });
    await createPost(bob, approvalGroup.id, "Skal godkendes først");

    expect(await stored(NOTIFICATION_TYPES.postCreated)).toHaveLength(0);
    const held = await admin`
      SELECT p.id FROM moderation_flags f JOIN posts p ON p.id = f.post_id
       WHERE f.group_id = ${approvalGroup.id} AND p.hidden_at IS NOT NULL`;
    expect(held.length).toBeGreaterThan(0);
  });

  it("notifies for an ANONYMOUS post without naming its author", async () => {
    await setPreferences(carol.id, { push_posts: true });
    await createPost(bob, anonGroup.id, "Anonymt opslag", { isAnonymous: true });

    const rows = await stored(NOTIFICATION_TYPES.postCreated);
    expect(rows.map((r) => r.user_id)).toContain(carol.id);
    // The author is nowhere: not in the join column, not in the payload, and
    // not among the recipients either.
    for (const row of rows) {
      expect(row.actor_id).toBeNull();
      expect(row.data.display_name).toBe("Anonym");
      expect(JSON.stringify(row.data)).not.toContain("Bo Bendtsen");
      expect(row.user_id).not.toBe(bob.id);
    }
  });
});

/**
 * One broadcast is one announcement, however many sub-groups it lands in.
 *
 * OSO-463. A parent group's mass-post creates one post PER TARGET SUB-GROUP,
 * and both of the fan-out's audiences are resolved per group — so a member of
 * three of the targeted sub-groups was told three times about what is, to
 * them, a single announcement from a single person.
 *
 * Nobody has hit it: `postCreated` is off by default and has to be switched on
 * per account or per group (OSO-395), which is why it was deferred rather than
 * rushed. That is also why these tests have to switch it on explicitly.
 */
describe("a broadcast into several sub-groups", () => {
  let parent: SeededGroup;
  let subA: SeededGroup;
  let subB: SeededGroup;
  let subC: SeededGroup;
  /** The posts the fan-out would have created — one per sub-group, by id. */
  let fanout: { id: number; groupId: number; groupSlug: string | null }[];

  beforeEach(async () => {
    parent = await createGroup({ privacyLevel: "private_group", name: uniq("Foraeldre") });
    subA = await createGroup({ privacyLevel: "private_group", name: uniq("UnderA"), parentId: parent.id });
    subB = await createGroup({ privacyLevel: "private_group", name: uniq("UnderB"), parentId: parent.id });
    subC = await createGroup({ privacyLevel: "private_group", name: uniq("UnderC"), parentId: parent.id });

    // Alice sends it. Bo is in ALL THREE — the case the issue is about. Carla
    // is in exactly one, and must still hear about it.
    for (const g of [subA, subB, subC]) {
      await createMembership(alice.id, g.id, { role: "admin" });
      await createMembership(bob.id, g.id);
    }
    await createMembership(carol.id, subB.id);

    fanout = [];
    for (const g of [subA, subB, subC]) {
      const id = await seedPostRow({
        groupId: g.id,
        authorId: alice.id,
        bodyRaw: "Fælles besked til alle undergrupper",
      });
      fanout.push({ id, groupId: g.id, groupSlug: g.slug });
    }
  });

  const broadcast = (mentionedUserIds: number[] = []) =>
    withData({ id: alice.id, isStaff: false }, (ctx) =>
      notifyBroadcastPosts(ctx, {
        posts: fanout,
        authorId: alice.id,
        mentionedUserIds,
        title: "Vigtigt",
        bodyRaw: "Fælles besked til alle undergrupper",
      }),
    );

  it("tells a member of three sub-groups ONCE, not three times", async () => {
    await setPreferences(bob.id, { push_posts: true });
    await setPreferences(carol.id, { push_posts: true });

    await broadcast();

    const rows = await stored(NOTIFICATION_TYPES.postCreated);
    // Bo: one row, not three. Carla: still told, from her own sub-group.
    expect(rows.filter((r) => r.user_id === bob.id)).toHaveLength(1);
    expect(rows.filter((r) => r.user_id === carol.id)).toHaveLength(1);
  });

  /**
   * WHICH group it appears to come from is the reason this is a dedupe and not
   * the other repair the issue offered ("skip sub-groups, notify in the parent
   * only"). Bo hears it from the FIRST sub-group the fan-out reached — a post
   * he can genuinely open, in a group he is genuinely in — and Carla, who is
   * not in that one, hears it from hers.
   */
  it("points each recipient at a post in a group they are actually in", async () => {
    await setPreferences(bob.id, { push_posts: true });
    await setPreferences(carol.id, { push_posts: true });

    await broadcast();
    const rows = await stored(NOTIFICATION_TYPES.postCreated);

    const bobRow = rows.find((r) => r.user_id === bob.id)!;
    expect(bobRow.group_id).toBe(subA.id);
    expect(bobRow.post_id).toBe(fanout[0]!.id);

    const carolRow = rows.find((r) => r.user_id === carol.id)!;
    expect(carolRow.group_id).toBe(subB.id);
    expect(carolRow.post_id).toBe(fanout[1]!.id);
  });

  it("collapses a MENTION across sub-groups the same way", async () => {
    await broadcast([bob.id]);

    const rows = await stored(NOTIFICATION_TYPES.groupMention);
    expect(rows.filter((r) => r.user_id === bob.id)).toHaveLength(1);
  });

  /**
   * The two types are deduped SEPARATELY, which is deliberate: someone both
   * named in the body and following the group gets both, exactly as they would
   * for an ordinary post. Only the per-sub-group multiplication is removed.
   */
  it("still sends a named follower both kinds — one of each, not three", async () => {
    await setPreferences(bob.id, { push_posts: true });

    await broadcast([bob.id]);

    expect(
      (await stored(NOTIFICATION_TYPES.groupMention)).filter((r) => r.user_id === bob.id),
    ).toHaveLength(1);
    expect(
      (await stored(NOTIFICATION_TYPES.postCreated)).filter((r) => r.user_id === bob.id),
    ).toHaveLength(1);
  });

  it("never tells the sender, however many sub-groups they are in", async () => {
    await setPreferences(alice.id, { push_posts: true });
    await broadcast([alice.id]);

    expect(await recipients(NOTIFICATION_TYPES.postCreated)).toEqual([]);
    expect(await recipients(NOTIFICATION_TYPES.groupMention)).toEqual([]);
  });
});

describe("a new comment in a group", () => {
  it("tells the members who asked for al aktivitet and nobody else", async () => {
    const root = await createPost(alice, group.id, "Tråden");
    await admin`DELETE FROM notifications`;

    await setPreferences(dave.id, { push_posts: true });
    await comment(bob, root, "Første kommentar");

    expect(await recipients(NOTIFICATION_TYPES.groupComment)).toEqual([dave.id]);
    // Ada is the post's author, so she gets the more specific `reply` and must
    // not also get the group-wide row.
    expect(await recipients(NOTIFICATION_TYPES.reply)).toEqual([alice.id]);
  });

  it("does not double up on the person it already replied to", async () => {
    const root = await createPost(alice, group.id, "Tråden");
    await comment(carol, root, "Carlas kommentar");
    await admin`DELETE FROM notifications`;

    // Everybody has asked for everything. Ada wrote the post, so she gets the
    // more specific `reply` and not the group-wide row; Carla and David get
    // the group-wide row they asked for — Carla not also a `coComment`.
    // Exactly one row each.
    for (const actor of [alice, carol, dave]) {
      await setPreferences(actor.id, { push_posts: true });
    }
    await comment(bob, root, "Bos kommentar");

    expect(await recipients(NOTIFICATION_TYPES.reply)).toEqual([alice.id]);
    expect(await recipients(NOTIFICATION_TYPES.groupComment)).toEqual(
      [carol.id, dave.id].sort((a, b) => a - b),
    );
    expect(await stored(NOTIFICATION_TYPES.coComment)).toHaveLength(0);
  });

  it("separates nye opslag from al aktivitet per group", async () => {
    // The whole reason the two tri-states are separate columns: follow the
    // headlines of a busy group without following every comment in it.
    await setGroupOverride(bob.id, group.id, {
      postsOverride: true,
      commentsOverride: false,
    });

    const root = await createPost(alice, group.id, "Overskriften");
    expect(await recipients(NOTIFICATION_TYPES.postCreated)).toEqual([bob.id]);

    await admin`DELETE FROM notifications`;
    await comment(carol, root, "En kommentar");
    expect(await recipients(NOTIFICATION_TYPES.groupComment)).toEqual([]);
  });

  it("stays silent for a comment HELD for review", async () => {
    const root = await createPost(alice, approvalGroup.id, "Opslag");
    await admin`DELETE FROM notifications`;

    await setPreferences(dave.id, { push_posts: true });
    await comment(bob, root, "Kommentar der skal godkendes");

    expect(await stored(NOTIFICATION_TYPES.groupComment)).toHaveLength(0);
  });
});

/**
 * OSO-1495 (D9): somebody came into a parent group through an invitation to
 * one of its members-only sub-groups. The parent's DIRECT admins are told, in
 * the bell only: no push, no mail.
 */
describe("a join through a sub-group invitation", () => {
  it("tells the parent's direct admins, not the admins above it, and never pushes or mails", async () => {
    const root = await createGroup({ privacyLevel: "public_group" });
    const parent = await createGroup({ privacyLevel: "private_group", parentId: root.id, audience: "open" });
    const sub = await createGroup({ privacyLevel: "public_group", parentId: parent.id, audience: "members_only" });
    const parentAdmin = await makeActor({ name: "Pia Parent" });
    const rootAdmin = await makeActor({ name: "Rune Rod" });
    const joiner = await makeActor({ name: "Jonna Ny" });
    await createMembership(parentAdmin.id, parent.id, { role: "admin" });
    await createMembership(rootAdmin.id, root.id, { role: "admin" });
    await createMembership(joiner.id, parent.id);

    await withData({ id: joiner.id, isStaff: false }, (ctx) =>
      notifyJoinedViaSubGroup(ctx, { parentGroupId: parent.id, subGroupId: sub.id, userId: joiner.id }),
    );

    expect(await recipients(NOTIFICATION_TYPES.joinedViaSubGroup)).toEqual([parentAdmin.id]);
    const [row] = await stored(NOTIFICATION_TYPES.joinedViaSubGroup);
    expect(row!.actor_id).toBe(joiner.id);
    expect(row!.group_id).toBe(parent.id);
    expect(row!.data).toMatchObject({ sub_group_id: sub.id, sub_group_name: sub.name });
    expect(queue.for(QUEUES.push)).toHaveLength(0);
    expect(queue.for(QUEUES.emailFlush)).toHaveLength(0);
    expect(await admin`SELECT id FROM pending_notification_emails`).toHaveLength(0);
  });
});
