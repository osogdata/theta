import { generateKeyPairSync } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { resetConfig } from "../src/config.ts";
import * as sentry from "../src/sentry.ts";
import { withData } from "../src/data/context.ts";
import { notificationsRepo } from "../src/data/index.ts";
import {
  resetNotificationsConfig,
} from "../src/modules/notifications/config.ts";
import {
  resetEmailTransport,
  setEmailTransport,
  type OutgoingEmail,
} from "../src/modules/mail/index.ts";
import {
  runBroadcastFanoutJob,
  runDigestForUser,
  runDigestJob,
  runEmailFlushSweepJob,
  runEmailJob,
  runEventReminderJob,
  runExpireTempBansJob,
  runMemberSnapshotJob,
  runPushJob,
  runPushSummaryJob,
  runPushSummarySendJob,
  type PushSummarySendJobData,
} from "../src/modules/notifications/jobs.ts";
import { buildPushPayload } from "../src/modules/notifications/payload.ts";
import { QUEUES, RecordingQueue, setJobQueue, type JobQueue } from "../src/modules/notifications/queue.ts";
import { notify, notifyBatch } from "../src/modules/notifications/service.ts";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/types.ts";
import { encodeBase64Url } from "../src/modules/notifications/webpush.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createPost,
  createUser,
  type SeededGroup,
  type SeededUser,
} from "./factories.ts";
import { insertSealedMessages, setSealedExcerpt, setSealedName } from "./dm-crypto-helpers.ts";
import { attachUpload, createUpload } from "./groups-factories.ts";
import { forgetPushCovers } from "../src/modules/notifications/push-cover.ts";
import { runBadgeSyncJob } from "../src/modules/notifications/badge-sync.ts";

/**
 * The background jobs, driven directly against the real database with no queue
 * and no network.
 *
 * Everything that talks to the outside world is behind an interface — the job
 * queue, the mail transport, `fetch` — so these tests assert the DECISIONS
 * (who gets mailed, whose device is pruned, what stops a double-send) rather
 * than mocking a push service and hoping. The decisions are the part that was
 * impossible to test in the plugin, and the part that was wrong.
 */

let queue: RecordingQueue;
const mailbox: OutgoingEmail[] = [];

let alice: SeededUser;
let bob: SeededUser;
let group: SeededGroup;
let otherGroup: SeededGroup;

const previousEnv = { ...process.env };
const realFetch = globalThis.fetch;

/** Every HTTP call the jobs attempt, and the canned answer they get. */
interface StubbedCall {
  url: string;
  body: unknown;
}
let calls: StubbedCall[] = [];
let webPushStatus = 201;
let expoTickets: unknown[] = [];

function stubFetch(): void {
  globalThis.fetch = (async (input: unknown, init?: { body?: unknown }) => {
    const url = String(input);
    calls.push({ url, body: init?.body });

    if (url.includes("exp.host")) {
      return new Response(JSON.stringify({ data: expoTickets }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(null, { status: webPushStatus });
  }) as typeof fetch;
}

function vapidKeys(): { publicKey: string; privateKey: string } {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const pub = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  const priv = privateKey.export({ format: "jwk" }) as { d: string };
  return {
    publicKey: encodeBase64Url(
      Buffer.concat([
        Buffer.from([4]),
        Buffer.from(pub.x, "base64url"),
        Buffer.from(pub.y, "base64url"),
      ]),
    ),
    privateKey: encodeBase64Url(Buffer.from(priv.d, "base64url")),
  };
}

/** A real P-256 subscription, so encryption is exercised rather than skipped. */
function browserSubscription() {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  return {
    p256dh: Buffer.concat([
      Buffer.from([4]),
      Buffer.from(jwk.x, "base64url"),
      Buffer.from(jwk.y, "base64url"),
    ]).toString("base64"),
    auth: Buffer.alloc(16, 7).toString("base64"),
  };
}

beforeAll(async () => {
  const keys = vapidKeys();
  process.env.THETA_VAPID_PUBLIC_KEY = keys.publicKey;
  process.env.THETA_VAPID_PRIVATE_KEY = keys.privateKey;
  process.env.THETA_EMAILS_ENABLED = "1";
  process.env.THETA_LOCAL_TIME_ZONE = "UTC";
  resetNotificationsConfig();
  stubFetch();

  setEmailTransport({
    async send(email: OutgoingEmail) {
      mailbox.push(email);
    },
  });

  alice = await createUser({ name: "Ada" });
  bob = await createUser({ name: "Bo" });
  group = await createGroup({ privacyLevel: "private_group", name: "Nabohaven" });
  otherGroup = await createGroup({ privacyLevel: "private_group", name: "Anden" });

  await createMembership(alice.id, group.id, { status: "active" });
  await createMembership(bob.id, group.id, { status: "active" });
  await createMembership(alice.id, otherGroup.id, { status: "active" });
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  process.env = previousEnv;
  resetEmailTransport();
  resetNotificationsConfig();
  await notificationsRepo.closeSystemData();
  await closeFactories();
});

beforeEach(async () => {
  queue = new RecordingQueue();
  setJobQueue(queue);
  mailbox.length = 0;
  calls = [];
  webPushStatus = 201;
  expoTickets = [];
  await admin`DELETE FROM pending_notification_emails`;
  await admin`DELETE FROM notification_email_batches`;
  await admin`DELETE FROM notifications`;
  await admin`DELETE FROM push_subscriptions`;
  await admin`DELETE FROM expo_push_subscriptions`;
  await admin`DELETE FROM notification_preferences`;
  await admin`DELETE FROM group_notification_overrides`;
});

afterEach(() => {
  setJobQueue(new RecordingQueue());
});

// notify(): the producer side

describe("notify()", () => {
  // Alice has the instant emails on, as every member from before OSO-925 does.
  beforeEach(async () => {
    await admin`
      INSERT INTO notification_preferences (user_id, email_activity, email_mentions)
      VALUES (${alice.id}, true, true)`;
  });

  it("stores the notification and enqueues both channels", async () => {
    const created = await withData({ id: bob.id, isStaff: false }, (ctx) =>
      notify(ctx, {
        userId: alice.id,
        actorId: bob.id,
        notificationType: NOTIFICATION_TYPES.reply,
        groupId: group.id,
        data: { display_name: "Bo" },
      }),
    );

    expect(created).not.toBeNull();
    expect(queue.for(QUEUES.push)).toEqual([
      { notificationId: created!.id, userId: alice.id },
    ]);

    const emailJobs = queue.jobs.filter((j) => j.queue === QUEUES.emailFlush);
    expect(emailJobs[0]!.data).toEqual({ userId: alice.id });
    // An hour after THIS notification. Every row asks; pg-boss keeps one
    // waiting per member (`emailFlush`, covered in job-pool.test.ts).
    expect(emailJobs[0]!.options).toEqual({ startAfterSeconds: 3600 });

    const pending = await admin`
      SELECT * FROM pending_notification_emails WHERE user_id = ${alice.id}`;
    expect(pending).toHaveLength(1);
  });

  /**
   * THE PUSH GOES OUT AT THE COMMIT, NOT TWO SECONDS AFTER IT. pg-boss is a
   * different connection, so a job enqueued inside the transaction could be
   * claimed before the notification row is there; it used to wait out a fixed
   * `startAfterSeconds: 2` for that. Enqueued after the commit, it needs none.
   */
  it("enqueues the push after the commit, with no delay", async () => {
    let insideTx: number | undefined;
    const created = await withData({ id: bob.id, isStaff: false }, async (ctx) => {
      const row = await notify(ctx, {
        userId: alice.id,
        actorId: bob.id,
        notificationType: NOTIFICATION_TYPES.reply,
        groupId: group.id,
        data: { display_name: "Bo" },
      });
      insideTx = queue.for(QUEUES.push).length;
      return row;
    });

    expect(insideTx).toBe(0);
    const pushes = queue.jobs.filter((j) => j.queue === QUEUES.push);
    expect(pushes.map((j) => j.data)).toEqual([
      { notificationId: created!.id, userId: alice.id },
    ]);
    expect(pushes[0]!.options).toBeUndefined();
  });

  it("enqueues a fan-out's pushes after the commit, in one go", async () => {
    const carol = await createUser({ name: "Carol" });
    let insideTx: number | undefined;
    await withData({ id: bob.id, isStaff: false }, async (ctx) => {
      await notifyBatch(ctx, [
        { userId: alice.id, actorId: bob.id, notificationType: NOTIFICATION_TYPES.groupMention, groupId: group.id },
        { userId: carol.id, actorId: bob.id, notificationType: NOTIFICATION_TYPES.groupMention },
      ]);
      insideTx = queue.for(QUEUES.push).length;
    });

    expect(insideTx).toBe(0);
    const pushes = queue.jobs.filter((j) => j.queue === QUEUES.push);
    expect(pushes.map((j) => j.data.userId).sort()).toEqual([alice.id, carol.id].sort());
    expect(pushes.every((j) => j.options === undefined)).toBe(true);
  });

  it("does the same in a job's system transaction", async () => {
    await notificationsRepo.withSystemData(async (ctx) => {
      await notify(ctx, { userId: alice.id, notificationType: NOTIFICATION_TYPES.reply, groupId: group.id });
      expect(queue.for(QUEUES.push)).toEqual([]);
    });

    const pushes = queue.jobs.filter((j) => j.queue === QUEUES.push);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]!.options).toBeUndefined();
  });

  /**
   * A transaction with no after-commit list — here a savepoint — keeps the
   * old path: enqueued inside it, two seconds late, so the job still cannot
   * beat the commit.
   */
  it("falls back to the delayed enqueue in a transaction it did not open", async () => {
    await withData({ id: bob.id, isStaff: false }, (ctx) =>
      ctx.tx.transaction((savepoint) =>
        notify(
          { ...ctx, tx: savepoint },
          { userId: alice.id, actorId: bob.id, notificationType: NOTIFICATION_TYPES.reply, groupId: group.id },
        ),
      ),
    );

    const pushes = queue.jobs.filter((j) => j.queue === QUEUES.push);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]!.options).toEqual({ startAfterSeconds: 2 });
  });

  /**
   * A DM PUSH IS HELD (OSO-1102), so a conversation open on another device
   * is read before it goes and the push job drops it.
   */
  it("holds a DM's push for a few seconds, still after the commit", async () => {
    let insideTx: number | undefined;
    await withData({ id: bob.id, isStaff: false }, async (ctx) => {
      await notify(ctx, {
        userId: alice.id,
        actorId: bob.id,
        notificationType: NOTIFICATION_TYPES.directMessage,
        data: { display_name: "Bo" },
      });
      insideTx = queue.for(QUEUES.push).length;
    });

    expect(insideTx).toBe(0);
    const pushes = queue.jobs.filter((j) => j.queue === QUEUES.push);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]!.options).toEqual({ startAfterSeconds: 5 });
  });

  it("enqueues no push when the transaction rolls back", async () => {
    await expect(
      withData({ id: bob.id, isStaff: false }, async (ctx) => {
        await notify(ctx, {
          userId: alice.id,
          actorId: bob.id,
          notificationType: NOTIFICATION_TYPES.reply,
          groupId: group.id,
          data: { display_name: "Bo" },
        });
        throw new Error("rolled back");
      }),
    ).rejects.toThrow("rolled back");

    expect(queue.for(QUEUES.push)).toEqual([]);
  });

  /**
   * A GROUP'S BOT HAS NO BELL, NO DEVICE AND NO INBOX — the defect a mail
   * relay reported as `421 4.4.0 Unable to lookup DNS for bots.theta.invalid`.
   *
   * A bot is an active member, so it was in every group-wide audience, and its
   * address is deliberately undeliverable (RFC 2606). The rule generalises
   * OSO-597, which dropped bots from a conversation's audience for the same
   * reason: a row for an account with no bell is pure waste.
   */
  it("does not notify a group's bot at all", async () => {
    const bot = await createUser({ name: "Nabo-bot", isBot: true });
    await createMembership(bot.id, group.id);

    const created = await withData({ id: bob.id, isStaff: false }, (ctx) =>
      notify(ctx, {
        userId: bot.id,
        actorId: bob.id,
        notificationType: NOTIFICATION_TYPES.groupMention,
        groupId: group.id,
      }),
    );

    expect(created).toBeNull();
    const rows = await admin`SELECT 1 FROM notifications WHERE user_id = ${bot.id}`;
    expect(rows).toHaveLength(0);

    expect(queue.jobs).toEqual([]);
    const pending = await admin`
      SELECT 1 FROM pending_notification_emails WHERE user_id = ${bot.id}`;
    expect(pending).toHaveLength(0);
  });

  /**
   * The same decision, for a whole audience — and the fan-out is where the
   * waste was: a broadcast into 300 sub-groups seats 300 bots.
   */
  it("leaves a bot out of a fan-out too", async () => {
    const bot = await createUser({ name: "Fanout-bot", isBot: true });
    await createMembership(bot.id, group.id);

    const notified = await withData({ id: bob.id, isStaff: false }, (ctx) =>
      notifyBatch(ctx, [
        {
          userId: alice.id,
          actorId: bob.id,
          notificationType: NOTIFICATION_TYPES.groupMention,
          groupId: group.id,
        },
        {
          userId: bot.id,
          actorId: bob.id,
          notificationType: NOTIFICATION_TYPES.groupMention,
          groupId: group.id,
        },
      ]),
    );

    // The count is the audience it actually notified, not the list it was
    // handed — a caller logging "notified N members" must not count the bot.
    expect(notified).toBe(1);

    // Alice is reached on both channels; the bot gets no row and no job.
    expect(queue.for(QUEUES.push)).toEqual([
      expect.objectContaining({ userId: alice.id }),
    ]);
    expect(queue.for(QUEUES.emailFlush)).toEqual([{ userId: alice.id }]);

    const rows = await admin<{ user_id: number }[]>`
      SELECT user_id FROM notifications WHERE user_id IN (${alice.id}, ${bot.id})`;
    expect(rows.map((r) => Number(r.user_id))).toEqual([alice.id]);

    const pending = await admin<{ user_id: number }[]>`
      SELECT user_id FROM pending_notification_emails
       WHERE user_id IN (${alice.id}, ${bot.id})`;
    expect(pending.map((r) => Number(r.user_id))).toEqual([alice.id]);
  });

  it("never notifies somebody about their own action", async () => {
    const created = await withData({ id: alice.id, isStaff: false }, (ctx) =>
      notify(ctx, {
        userId: alice.id,
        actorId: alice.id,
        notificationType: NOTIFICATION_TYPES.reply,
        groupId: group.id,
      }),
    );
    expect(created).toBeNull();
    expect(queue.jobs).toEqual([]);
  });

  /**
   * OSO-842: the server no longer guesses whether somebody is looking. An
   * open laptop used to silence the phone; now the push always goes, and the
   * DEVICE hides it while Theta is on screen (the app's notification handler,
   * the service worker's focused-window check).
   */
  it("pushes to somebody who is using Theta right now — the device decides", async () => {
    await admin`UPDATE users SET last_seen_at = now() WHERE id = ${alice.id}`;
    try {
      await withData({ id: bob.id, isStaff: false }, (ctx) =>
        notify(ctx, {
          userId: alice.id,
          actorId: bob.id,
          notificationType: NOTIFICATION_TYPES.reply,
          groupId: group.id,
        }),
      );
      expect(queue.for(QUEUES.push)).toHaveLength(1);
      expect(queue.for(QUEUES.emailFlush)).toHaveLength(1);
    } finally {
      await admin`UPDATE users SET last_seen_at = NULL WHERE id = ${alice.id}`;
    }
  });

  it("respects quiet hours for push but still bundles the email", async () => {
    // 00:00-23:00 UTC covers whenever this test runs except one hour; the
    // wrap-around arithmetic itself is covered in notification-policy.test.ts.
    //
    // `timezone` IS SET ON THE ROW, and it has to be since §1.13/QN3: the
    // quiet hours are read in the MEMBER'S zone, which defaults to
    // Europe/Copenhagen, not in the platform's (`THETA_LOCAL_TIME_ZONE`,
    // forced to UTC by this file's setup). Without it this window would be
    // evaluated one or two hours away from where the test drew it.
    const hour = new Date().getUTCHours();
    await admin`
      UPDATE notification_preferences
         SET quiet_hours_start = ${hour}, quiet_hours_end = ${(hour + 1) % 24}, timezone = 'UTC'
       WHERE user_id = ${alice.id}`;

    await withData({ id: bob.id, isStaff: false }, (ctx) =>
      notify(ctx, {
        userId: alice.id,
        actorId: bob.id,
        notificationType: NOTIFICATION_TYPES.reply,
        groupId: group.id,
      }),
    );

    expect(queue.for(QUEUES.push)).toEqual([]);
    expect(queue.for(QUEUES.emailFlush)).toHaveLength(1);
  });

  it("sends nothing at all for a muted group", async () => {
    await admin`
      INSERT INTO group_notification_overrides (user_id, group_id, muted)
      VALUES (${alice.id}, ${group.id}, true)`;

    const created = await withData({ id: bob.id, isStaff: false }, (ctx) =>
      notify(ctx, {
        userId: alice.id,
        actorId: bob.id,
        notificationType: NOTIFICATION_TYPES.reply,
        groupId: group.id,
      }),
    );

    // Not in the bell either: a group the member switched off sends nothing,
    // and the bell list is a notification too.
    expect(created).toBeNull();
    expect(queue.jobs).toEqual([]);
    const pending = await admin`SELECT * FROM pending_notification_emails`;
    expect(pending).toHaveLength(0);
  });

  it("writes no row when 'Når det angår mig' is off for the group", async () => {
    await admin`
      INSERT INTO group_notification_overrides (user_id, group_id, about_me_override)
      VALUES (${alice.id}, ${group.id}, false)`;

    const created = await withData({ id: bob.id, isStaff: false }, (ctx) =>
      notify(ctx, {
        userId: alice.id,
        actorId: bob.id,
        notificationType: NOTIFICATION_TYPES.reply,
        groupId: group.id,
      }),
    );

    expect(created).toBeNull();
    expect(queue.jobs).toEqual([]);
  });

  it("writes no row for a type switched off on all three channels account-wide", async () => {
    await admin`
      INSERT INTO notification_preferences (user_id, push_activity, email_activity, in_app_activity)
      VALUES (${alice.id}, false, false, false)
      ON CONFLICT (user_id) DO UPDATE SET push_activity = false, email_activity = false, in_app_activity = false`;

    const created = await withData({ id: bob.id, isStaff: false }, (ctx) =>
      notify(ctx, {
        userId: alice.id,
        actorId: bob.id,
        notificationType: NOTIFICATION_TYPES.reply,
        groupId: group.id,
      }),
    );

    expect(created).toBeNull();
    expect(queue.jobs).toEqual([]);
  });

  it("keeps an e-mail-only notification out of the bell list, and still mails it", async () => {
    await admin`
      INSERT INTO notification_preferences (user_id, push_activity, email_activity, in_app_activity)
      VALUES (${alice.id}, false, true, false)
      ON CONFLICT (user_id) DO UPDATE SET push_activity = false, email_activity = true, in_app_activity = false`;

    const created = await withData({ id: bob.id, isStaff: false }, (ctx) =>
      notify(ctx, {
        userId: alice.id,
        actorId: bob.id,
        notificationType: NOTIFICATION_TYPES.reply,
        groupId: group.id,
      }),
    );

    expect(created).not.toBeNull();
    const [row] = await admin`SELECT in_bell FROM notifications WHERE id = ${created!.id}`;
    expect(row!.in_bell).toBe(false);
    expect(await admin`SELECT * FROM pending_notification_emails`).toHaveLength(1);
  });

  // OSO-1298: "I appen" is its own switch, beside push and e-mail.
  it("pushes a notification kept out of the bell, and lists one nothing else delivers", async () => {
    await admin`
      INSERT INTO notification_preferences (user_id, push_activity, email_activity, in_app_activity)
      VALUES (${alice.id}, true, false, false)
      ON CONFLICT (user_id) DO UPDATE SET push_activity = true, email_activity = false, in_app_activity = false`;
    await admin`UPDATE users SET last_seen_at = NULL WHERE id = ${alice.id}`;
    const reply = () =>
      withData({ id: bob.id, isStaff: false }, (ctx) =>
        notify(ctx, { userId: alice.id, actorId: bob.id, notificationType: NOTIFICATION_TYPES.reply, groupId: group.id }),
      );

    const pushed = await reply();
    const [pushedRow] = await admin`SELECT in_bell FROM notifications WHERE id = ${pushed!.id}`;
    expect(pushedRow!.in_bell).toBe(false);
    expect(queue.for(QUEUES.push)).toHaveLength(1);
    // Not in the badge either.
    expect(await withData({ id: alice.id, isStaff: false }, (ctx) => notificationsRepo.unreadNotificationCount(ctx, alice.id))).toBe(0);

    await admin`UPDATE notification_preferences SET push_activity = false, in_app_activity = true WHERE user_id = ${alice.id}`;
    const listed = await reply();
    const [listedRow] = await admin`SELECT in_bell FROM notifications WHERE id = ${listed!.id}`;
    expect(listedRow!.in_bell).toBe(true);
    expect(queue.for(QUEUES.push)).toHaveLength(1);
  });

  it("refuses to queue the same notification for email twice", async () => {
    // The unique index on notification_id is the guard, and it RAISES rather
    // than swallowing: the id is always freshly allocated, so a second queue
    // attempt is a bug, not a retry.
    const created = await withData({ id: bob.id, isStaff: false }, (ctx) =>
      notify(ctx, {
        userId: alice.id,
        actorId: bob.id,
        notificationType: NOTIFICATION_TYPES.reply,
        groupId: group.id,
      }),
    );

    await expect(
      withData({ id: bob.id, isStaff: false }, (ctx) =>
        notificationsRepo.queuePendingEmail(ctx, {
          userId: alice.id,
          notificationId: created!.id,
        }),
      ),
    ).rejects.toThrow();

    const pending = await admin`
      SELECT * FROM pending_notification_emails WHERE notification_id = ${created!.id}`;
    expect(pending).toHaveLength(1);
  });
});

// The push job

describe("push job", () => {
  async function seedNotification(): Promise<number> {
    const rows = await admin<{ id: number }[]>`
      INSERT INTO notifications (user_id, notification_type, actor_id, group_id, data)
      VALUES (${alice.id}, ${NOTIFICATION_TYPES.reply}, ${bob.id}, ${group.id},
              ${JSON.stringify({ display_name: "Bo", excerpt: "Ja tak!" })}::jsonb)
      RETURNING id`;
    return Number(rows[0]!.id);
  }

  it("encrypts and posts to every one of the user's browsers", async () => {
    const first = browserSubscription();
    const second = browserSubscription();
    await admin`
      INSERT INTO push_subscriptions (user_id, endpoint, p256dh_key, auth_key)
      VALUES (${alice.id}, 'https://fcm.googleapis.com/fcm/send/a', ${first.p256dh}, ${first.auth}),
             (${alice.id}, 'https://fcm.googleapis.com/fcm/send/b', ${second.p256dh}, ${second.auth})`;

    const result = await runPushJob({
      notificationId: await seedNotification(),
      userId: alice.id,
    });

    expect(result.webSent).toBe(2);
    expect(calls.map((c) => c.url).sort()).toEqual([
      "https://fcm.googleapis.com/fcm/send/a",
      "https://fcm.googleapis.com/fcm/send/b",
    ]);
    // The body is the encrypted RFC 8188 record, not the JSON payload.
    expect(calls[0]!.body).toBeInstanceOf(Uint8Array);
  });

  it("stamps every row it pushes, so the Android shade knows what was pushed, and a retry keeps the stamp (OSO-1485)", async () => {
    const id = await seedNotification();
    await runPushJob({ notificationId: id, userId: alice.id });
    const stamp = async () =>
      (await admin<{ pushed_at: Date | null }[]>`SELECT pushed_at FROM notifications WHERE id = ${id}`)[0]!.pushed_at;
    const first = await stamp();
    expect(first).not.toBeNull();
    await runPushJob({ notificationId: id, userId: alice.id }, new Date(Date.now() + 60_000));
    expect(await stamp()).toEqual(first);
  });

  it("stops when the notification is gone — the transaction rolled back", async () => {
    const sub = browserSubscription();
    await admin`
      INSERT INTO push_subscriptions (user_id, endpoint, p256dh_key, auth_key)
      VALUES (${alice.id}, 'https://fcm.googleapis.com/fcm/send/c', ${sub.p256dh}, ${sub.auth})`;

    const result = await runPushJob({ notificationId: 999_999, userId: alice.id });

    expect(result.skipped).toBe("gone");
    expect(calls).toEqual([]);
  });

  it("sends nothing for a notification that was read before the push went", async () => {
    const sub = browserSubscription();
    await admin`
      INSERT INTO push_subscriptions (user_id, endpoint, p256dh_key, auth_key)
      VALUES (${alice.id}, 'https://fcm.googleapis.com/fcm/send/read', ${sub.p256dh}, ${sub.auth})`;
    const notificationId = await seedNotification();
    await admin`UPDATE notifications SET read = true WHERE id = ${notificationId}`;

    const result = await runPushJob({ notificationId, userId: alice.id });

    expect(result.skipped).toBe("read");
    expect(calls).toEqual([]);
  });

  it("deletes a subscription the push service says is gone", async () => {
    const sub = browserSubscription();
    await admin`
      INSERT INTO push_subscriptions (user_id, endpoint, p256dh_key, auth_key)
      VALUES (${alice.id}, 'https://fcm.googleapis.com/fcm/send/d', ${sub.p256dh}, ${sub.auth})`;
    webPushStatus = 410;

    const result = await runPushJob({
      notificationId: await seedNotification(),
      userId: alice.id,
    });

    expect(result.webPruned).toBe(1);
    const rows = await admin`SELECT * FROM push_subscriptions WHERE user_id = ${alice.id}`;
    expect(rows).toHaveLength(0);
  });

  it("counts transient failures and prunes only a long-dead endpoint", async () => {
    const sub = browserSubscription();
    await admin`
      INSERT INTO push_subscriptions (user_id, endpoint, p256dh_key, auth_key, error_count, first_error_at)
      VALUES (${alice.id}, 'https://fcm.googleapis.com/fcm/send/e', ${sub.p256dh}, ${sub.auth}, 1, now())`;
    webPushStatus = 500;

    const transient = await runPushJob({
      notificationId: await seedNotification(),
      userId: alice.id,
    });
    expect(transient.webFailed).toBe(1);
    expect(transient.webPruned).toBe(0);
    const [row] = await admin<{ error_count: number }[]>`
      SELECT error_count FROM push_subscriptions WHERE endpoint = 'https://fcm.googleapis.com/fcm/send/e'`;
    expect(Number(row!.error_count)).toBe(2);

    // Ten consecutive failures spanning more than a day: it is not coming back.
    await admin`
      UPDATE push_subscriptions
      SET error_count = 9, first_error_at = now() - interval '3 days'
      WHERE endpoint = 'https://fcm.googleapis.com/fcm/send/e'`;
    const dead = await runPushJob({
      notificationId: await seedNotification(),
      userId: alice.id,
    });
    expect(dead.webPruned).toBe(1);
  });

  it("never sends to a stored endpoint off the push service list, and counts it as a failure", async () => {
    const sub = browserSubscription();
    await admin`
      INSERT INTO push_subscriptions (user_id, endpoint, p256dh_key, auth_key)
      VALUES (${alice.id}, 'http://10.0.0.1:9093/api/v2/alerts', ${sub.p256dh}, ${sub.auth})`;

    const result = await runPushJob({
      notificationId: await seedNotification(),
      userId: alice.id,
    });

    expect(calls.filter((c) => c.url.includes("10.0.0.1"))).toHaveLength(0);
    expect(result.webFailed).toBe(1);
    expect(result.webSent).toBe(0);
    // The same path as any dead subscription, so it is pruned in time.
    const [row] = await admin<{ error_count: number }[]>`
      SELECT error_count FROM push_subscriptions WHERE user_id = ${alice.id}`;
    expect(Number(row!.error_count)).toBe(1);
  });

  it("badges the Expo message with the real unread count and prunes dead installs", async () => {
    await admin`
      INSERT INTO expo_push_subscriptions (user_id, expo_token)
      VALUES (${alice.id}, 'ExponentPushToken[dead]')`;
    expoTickets = [{ status: "error", message: "…", details: { error: "DeviceNotRegistered" } }];

    const result = await runPushJob({
      notificationId: await seedNotification(),
      userId: alice.id,
    });

    expect(result.expoPruned).toBe(1);
    const rows = await admin`SELECT * FROM expo_push_subscriptions WHERE user_id = ${alice.id}`;
    expect(rows).toHaveLength(0);

    const expoCall = calls.find((c) => c.url.includes("exp.host"));
    const [message] = JSON.parse(String(expoCall!.body)) as { badge: number }[];
    // The plugin always sent `badge: 1`, which iOS renders as a permanent "1".
    expect(message!.badge).toBe(1);
  });

  /**
   * OSO-895: the app and the web put notifications + unread conversations on
   * the icon (`GET /me`'s two badges); a push that sent the bell alone flipped
   * the number on every open. A muted conversation counts in neither.
   */
  it("badges the Expo message with the same total the app shows: bell + unread conversations", async () => {
    await admin`
      INSERT INTO expo_push_subscriptions (user_id, expo_token)
      VALUES (${alice.id}, 'ExponentPushToken[badge]')`;
    expoTickets = [{ status: "ok" }];
    const convs = await admin<{ id: number }[]>`
      INSERT INTO conversations (created_by_id) VALUES (${bob.id}), (${bob.id}) RETURNING id`;
    const [unread, muted] = convs.map((c) => Number(c.id));
    await admin`
      INSERT INTO conversation_participants (conversation_id, user_id, state, muted)
      VALUES (${unread!}, ${alice.id}, 'accepted', false), (${unread!}, ${bob.id}, 'accepted', false),
             (${muted!}, ${alice.id}, 'accepted', true), (${muted!}, ${bob.id}, 'accepted', false)`;
    for (const c of [unread!, muted!]) {
      await insertSealedMessages(c, [{ seq: 1, authorId: bob.id, bodyRaw: "hej", bodyHtml: "<p>hej</p>" }]);
    }

    try {
      await runPushJob({ notificationId: await seedNotification(), userId: alice.id });

      const expoCall = calls.find((c) => c.url.includes("exp.host"));
      const [message] = JSON.parse(String(expoCall!.body)) as { badge: number }[];
      expect(message!.badge).toBe(2);
    } finally {
      await admin`DELETE FROM conversations WHERE id IN ${admin([unread!, muted!])}`;
    }
  });

  // OSO-1298: a push the bell will not list says so, so a device shows it even in the foreground.
  it("marks a push kept out of the bell, and only that one", async () => {
    await admin`
      INSERT INTO expo_push_subscriptions (user_id, expo_token)
      VALUES (${alice.id}, 'ExponentPushToken[in-bell]')`;
    expoTickets = [{ status: "ok" }];
    const sent = async (inBell: boolean) => {
      calls.length = 0;
      const id = await seedNotification();
      await admin`UPDATE notifications SET in_bell = ${inBell} WHERE id = ${id}`;
      await runPushJob({ notificationId: id, userId: alice.id });
      const expoCall = calls.find((c) => c.url.includes("exp.host"));
      return (JSON.parse(String(expoCall!.body)) as { data: Record<string, unknown> }[])[0]!.data;
    };
    expect((await sent(false)).in_bell).toBe(false);
    expect(await sent(true)).not.toHaveProperty("in_bell");
  });

  it("does nothing when the user has no devices", async () => {
    const result = await runPushJob({
      notificationId: await seedNotification(),
      userId: alice.id,
    });
    expect(result.skipped).toBe("no-devices");
    expect(calls).toEqual([]);
  });
});

/**
 * OSO-1442: a read on the web (or another device) puts the iPhone's app icon
 * right, with a push that carries the badge and nothing else.
 */
describe("badge sync", () => {
  async function seedUnread(): Promise<void> {
    await admin`
      INSERT INTO notifications (user_id, notification_type, actor_id, group_id, data)
      VALUES (${alice.id}, ${NOTIFICATION_TYPES.reply}, ${bob.id}, ${group.id},
              ${JSON.stringify({ display_name: "Bo", excerpt: "Ja tak!" })}::jsonb)`;
  }

  it("sends the current total, badge only, to the iPhones and never to an Android", async () => {
    await admin`
      INSERT INTO expo_push_subscriptions (user_id, expo_token, platform)
      VALUES (${alice.id}, 'ExponentPushToken[iphone]', 'ios'), (${alice.id}, 'ExponentPushToken[android]', 'android')`;
    await seedUnread();
    expoTickets = [{ status: "ok" }];

    const result = await runBadgeSyncJob({ userId: alice.id });

    expect(result).toEqual({ sent: 1, pruned: 0 });
    const expoCalls = calls.filter((c) => c.url.includes("exp.host"));
    expect(expoCalls).toHaveLength(1);
    // No title, body or sound: iOS sets the number and shows nothing.
    expect(JSON.parse(String(expoCalls[0]!.body))).toEqual([{ to: "ExponentPushToken[iphone]", badge: 1 }]);
  });

  it("sends nothing to an Android build that cannot clear its shade", async () => {
    await admin`
      INSERT INTO expo_push_subscriptions (user_id, expo_token, platform, capabilities)
      VALUES (${alice.id}, 'ExponentPushToken[android]', 'android', '{activity-push}')`;

    expect(await runBadgeSyncJob({ userId: alice.id })).toEqual({ sent: 0, pruned: 0, skipped: "no-devices" });
    expect(calls).toHaveLength(0);
  });

  /**
   * OSO-1443: an Android build that said `tray-sync` is told what to take out
   * of its shade: the read rows among the latest pushed ones, and the
   * conversations still unread. Nothing for Expo to draw, and normal priority.
   */
  it("tells a tray-sync Android which pushes are read, data only", async () => {
    await admin`
      INSERT INTO expo_push_subscriptions (user_id, expo_token, platform, capabilities)
      VALUES (${alice.id}, 'ExponentPushToken[android]', 'android', '{activity-push,tray-sync}')`;
    expoTickets = [{ status: "ok" }];
    const rows = await admin<{ id: number }[]>`
      INSERT INTO notifications (user_id, notification_type, actor_id, group_id, read, in_bell, pushed_at, data)
      VALUES (${alice.id}, ${NOTIFICATION_TYPES.reply}, ${bob.id}, ${group.id}, true, true, now(), '{}'::jsonb),
             (${alice.id}, ${NOTIFICATION_TYPES.reply}, ${bob.id}, ${group.id}, false, true, now(), '{}'::jsonb),
             (${alice.id}, ${NOTIFICATION_TYPES.reply}, ${bob.id}, ${group.id}, true, false, now(), '{}'::jsonb),
             (${alice.id}, ${NOTIFICATION_TYPES.reply}, ${bob.id}, ${group.id}, true, true, NULL, '{}'::jsonb),
             (${alice.id}, ${NOTIFICATION_TYPES.reply}, ${bob.id}, ${group.id}, true, true, now(), '{}'::jsonb),
             (${alice.id}, ${NOTIFICATION_TYPES.directMessage}, ${bob.id}, NULL, true, true, now(), '{}'::jsonb)
      RETURNING id`;
    // Pushed and read, but past the look-back: the member's own swipe.
    await admin`UPDATE notifications SET created_at = now() - interval '31 days' WHERE id = ${rows[4]!.id}`;
    const convs = await admin<{ id: number }[]>`
      INSERT INTO conversations (created_by_id) VALUES (${bob.id}), (${bob.id}) RETURNING id`;
    const [unread, read] = convs.map((c) => Number(c.id));
    await admin`
      INSERT INTO conversation_participants (conversation_id, user_id, state)
      VALUES (${unread!}, ${alice.id}, 'accepted'), (${unread!}, ${bob.id}, 'accepted'),
             (${read!}, ${alice.id}, 'accepted'), (${read!}, ${bob.id}, 'accepted')`;
    await insertSealedMessages(unread!, [{ seq: 1, authorId: bob.id, bodyRaw: "hej", bodyHtml: "<p>hej</p>" }]);

    try {
      const before = Date.now();
      expect(await runBadgeSyncJob({ userId: alice.id })).toEqual({ sent: 1, pruned: 0 });
      const expoCalls = calls.filter((c) => c.url.includes("exp.host"));
      expect(expoCalls).toHaveLength(1);
      // The pushed, read, non-DM rows, in the bell or kept out of it (OSO-1485): unread, never-pushed
      // and DM rows are not the shade's to drop by id.
      // `asOf`: when the state was read, so the phone spares a DM drawn after it.
      expect(JSON.parse(String(expoCalls[0]!.body))).toEqual([
        {
          to: "ExponentPushToken[android]",
          data: {
            traySync: {
              v: 1,
              asOf: expect.any(Number),
              readNotificationIds: expect.any(Array),
              unreadConversationIds: [unread],
            },
          },
          priority: "normal",
        },
      ]);
      const [{ data }] = JSON.parse(String(expoCalls[0]!.body)) as [
        { data: { traySync: { asOf: number; readNotificationIds: number[] } } },
      ];
      expect([...data.traySync.readNotificationIds].sort()).toEqual(
        [Number(rows[0]!.id), Number(rows[2]!.id)].sort(),
      );
      expect(data.traySync.asOf).toBeGreaterThanOrEqual(before);
      expect(data.traySync.asOf).toBeLessThanOrEqual(Date.now());
    } finally {
      await admin`DELETE FROM conversations WHERE id IN ${admin([unread!, read!])}`;
    }
  });

  /** Over 50 unread conversations the list would be a cap, not the truth: null, and the phone keeps them all. */
  it("sends no conversation list once there are more than 50 unread", async () => {
    await admin`
      INSERT INTO expo_push_subscriptions (user_id, expo_token, platform, capabilities)
      VALUES (${alice.id}, 'ExponentPushToken[android]', 'android', '{tray-sync}')`;
    expoTickets = [{ status: "ok" }];
    const convs = await admin<{ id: number }[]>`
      INSERT INTO conversations (created_by_id) SELECT ${bob.id} FROM generate_series(1, 51) RETURNING id`;
    const ids = convs.map((c) => Number(c.id));
    // A flagged seat counts as unread (OSO-847): no messages needed.
    await admin`
      INSERT INTO conversation_participants (conversation_id, user_id, state, has_unseen_activity)
      SELECT unnest(${ids}::bigint[]), ${alice.id}, 'accepted', true`;

    try {
      await runBadgeSyncJob({ userId: alice.id });
      const [message] = JSON.parse(String(calls.find((c) => c.url.includes("exp.host"))!.body)) as {
        data: { traySync: { unreadConversationIds: number[] | null } };
      }[];
      expect(message!.data.traySync.unreadConversationIds).toBeNull();
    } finally {
      await admin`DELETE FROM conversations WHERE id IN ${admin(ids)}`;
    }
  });

  it("sends zero once everything is read, and prunes an iPhone that is gone", async () => {
    await admin`
      INSERT INTO expo_push_subscriptions (user_id, expo_token, platform)
      VALUES (${alice.id}, 'ExponentPushToken[gone]', 'ios')`;
    expoTickets = [{ status: "error", message: "…", details: { error: "DeviceNotRegistered" } }];

    expect(await runBadgeSyncJob({ userId: alice.id })).toEqual({ sent: 0, pruned: 1 });
    const [message] = JSON.parse(String(calls.find((c) => c.url.includes("exp.host"))!.body)) as { badge: number }[];
    expect(message!.badge).toBe(0);
    expect(await admin`SELECT 1 FROM expo_push_subscriptions WHERE user_id = ${alice.id}`).toHaveLength(0);
  });
});

/**
 * OSO-950: a direct message's push reads like a message — the conversation as
 * the RECIPIENT's inbox titles it, the line, and a `comm` block for the app's
 * notification extensions. The mail titles the conversation the same way (OSO-1050).
 */
describe("direct-message push", () => {
  let jonas: SeededUser;
  let aisha: SeededUser;
  let direct: number;
  let haveholdet: number;

  beforeAll(async () => {
    jonas = await createUser({ name: "Jonas Lund" });
    aisha = await createUser({ name: "Aisha Karimi" });
    const convs = await admin<{ id: number }[]>`
      INSERT INTO conversations (created_by_id, name)
      VALUES (${jonas.id}, NULL), (${jonas.id}, NULL) RETURNING id`;
    [direct, haveholdet] = convs.map((c) => Number(c.id)) as [number, number];
    await setSealedName(haveholdet, "Haveholdet");
    await admin`
      INSERT INTO conversation_participants (conversation_id, user_id, state)
      VALUES (${direct}, ${alice.id}, 'accepted'), (${direct}, ${jonas.id}, 'accepted'),
             (${haveholdet}, ${alice.id}, 'accepted'), (${haveholdet}, ${jonas.id}, 'accepted'),
             (${haveholdet}, ${aisha.id}, 'accepted')`;
  });

  afterAll(async () => {
    await admin`DELETE FROM conversations WHERE id IN ${admin([direct, haveholdet])}`;
  });

  async function dmTo(
    conversationId: number,
    data: Record<string, unknown>,
    from?: { actor: SeededUser; name: string; at: string },
  ): Promise<number> {
    const { actor, name, at } = from ?? { actor: jonas, name: "Jonas Lund", at: "2026-10-08T17:04:00Z" };
    // The excerpt is sealed under the row's own id: written after the row.
    const { excerpt, ...rest } = data;
    const rows = await admin<{ id: number }[]>`
      INSERT INTO notifications (user_id, notification_type, actor_id, data, created_at)
      VALUES (${alice.id}, ${NOTIFICATION_TYPES.directMessage}, ${actor.id},
              ${admin.json({ display_name: name, conversation_id: conversationId, excerpt: "", ...rest } as never)},
              ${at})
      RETURNING id`;
    const id = Number(rows[0]!.id);
    if (typeof excerpt === "string" && excerpt !== "") await setSealedExcerpt(id, conversationId, excerpt);
    return id;
  }

  async function expoMessage(notificationId: number): Promise<Record<string, unknown>> {
    await admin`
      INSERT INTO expo_push_subscriptions (user_id, expo_token)
      VALUES (${alice.id}, 'ExponentPushToken[dm]') ON CONFLICT DO NOTHING`;
    expoTickets = [{ status: "ok" }];
    await runPushJob({ notificationId, userId: alice.id });
    const expoCall = calls.find((c) => c.url.includes("exp.host"));
    return (JSON.parse(String(expoCall!.body)) as Record<string, unknown>[])[0]!;
  }

  const avatar = expect.stringMatching(/^https?:\/\/[^/]+\/api\/v1\/media\/letter-avatars\/.+\/256\.png$/);

  it("a 1:1: the other person as the title, the message as the body, a face for the app", async () => {
    const id = await dmTo(direct, { message_id: 1, excerpt: "Vi mangler en skovl", is_group: false });
    expect(await expoMessage(id)).toEqual({
      to: "ExponentPushToken[dm]",
      title: "Jonas Lund",
      body: "Vi mangler en skovl",
      sound: "default",
      badge: expect.any(Number),
      threadId: `dm-${direct}`,
      mutableContent: true,
      channelId: "default",
      priority: "high",
      data: {
        url: `/beskeder/${direct}`,
        notification_id: id,
        comm: {
          v: 1,
          kind: "message",
          conversationId: direct,
          isGroup: false,
          title: "Jonas Lund",
          text: "Vi mangler en skovl",
          sentAt: "2026-10-08T17:04:00.000Z",
          sender: { id: jonas.id, name: "Jonas Lund", avatar },
          conversationAvatar: avatar,
        },
      },
    });
  });

  it("a group: its name as the title, the sender's first name before the line", async () => {
    const id = await dmTo(haveholdet, { message_id: 2, excerpt: "Hvem tager frø med?", is_group: true });
    const message = await expoMessage(id);
    expect(message).toMatchObject({
      title: "Haveholdet",
      body: "Jonas: Hvem tager frø med?",
      threadId: `dm-${haveholdet}`,
      mutableContent: true,
      data: { comm: { kind: "message", isGroup: true, title: "Haveholdet", text: "Hvem tager frø med?" } },
    });
  });

  /**
   * OSO-1177: an iPhone gets a group chat's reaction under the chat's name
   * alone, "from" the chat, never under the reactor's handle; Android keeps
   * the group conversation its messaging service draws on Beskeder.
   */
  it("a group chat's reaction: headed by the chat on an iPhone, the group conversation on Android", async () => {
    const id = await dmTo(haveholdet, { message_id: 5, reaction: "😂", excerpt: "Hvem tager frø med?", is_group: true });
    await admin`
      INSERT INTO expo_push_subscriptions (user_id, expo_token, platform, capabilities)
      VALUES (${alice.id}, 'ExponentPushToken[ios]', 'ios', '{}'),
             (${alice.id}, 'ExponentPushToken[android-new]', 'android', '{activity-push}'),
             (${alice.id}, 'ExponentPushToken[android-old]', 'android', '{}')`;
    expoTickets = [{ status: "ok" }, { status: "ok" }];
    await runPushJob({ notificationId: id, userId: alice.id });
    const byToken = new Map(
      calls
        .filter((c) => c.url.includes("exp.host"))
        .flatMap((c) => JSON.parse(String(c.body)) as Record<string, unknown>[])
        .map((m) => [m.to, m]),
    );
    const body = "Jonas: 😂 → Hvem tager frø med?";
    expect(byToken.get("ExponentPushToken[ios]")).toMatchObject({
      title: "Haveholdet",
      body,
      threadId: `dm-${haveholdet}`,
      data: {
        comm: {
          kind: "reaction",
          conversationId: haveholdet,
          isGroup: false,
          title: "Haveholdet",
          text: body,
          sender: { id: -(10 ** 15 + haveholdet), name: "Haveholdet", avatar },
        },
      },
    });
    for (const token of ["ExponentPushToken[android-new]", "ExponentPushToken[android-old]"]) {
      expect(byToken.get(token)).toMatchObject({
        title: "Haveholdet",
        body,
        data: {
          comm: {
            kind: "reaction",
            isGroup: true,
            text: "😂 → Hvem tager frø med?",
            sender: { id: jonas.id, name: "Jonas Lund" },
          },
        },
      });
    }
  });

  it("a gated request carries no face and no text", async () => {
    const id = await dmTo(direct, { message_id: 3, excerpt: "", gated: true });
    const message = await expoMessage(id);
    expect(message).toMatchObject({ title: "Jonas Lund", body: "Vil gerne skrive med dig", threadId: `dm-${direct}` });
    expect(message).not.toHaveProperty("mutableContent");
    expect(message.data).not.toHaveProperty("comm");
  });

  async function queue(ids: number[]): Promise<void> {
    for (const id of ids) {
      await admin`
        INSERT INTO pending_notification_emails (user_id, notification_id, created_at)
        VALUES (${alice.id}, ${id}, now() - interval '60 minutes')`;
    }
  }

  const from = (actor: SeededUser, name: string, minute: number) => ({
    actor,
    name,
    at: `2026-10-08T17:0${minute}:00Z`,
  });

  /**
   * OSO-1050: the mail heads a conversation as the inbox titles it. The
   * subject stays the sentence. OSO-1365: who wrote and how many, never what.
   */
  it("mails a 1:1 under the other person's name, without the message", async () => {
    await queue([await dmTo(direct, { message_id: 4, excerpt: "Vi mangler en skovl", is_group: false })]);
    await runEmailJob({ userId: alice.id });
    expect(mailbox[0]!.subject).toBe("Jonas Lund sendte dig en besked");
    expect(mailbox[0]!.text).toContain("Jonas Lund\n\nJonas har skrevet 1 ny besked.\n\n");
    expect(mailbox[0]!.text).toContain(`/beskeder/${direct}`);
    expect(mailbox[0]!.text).not.toContain("skovl");
    expect(mailbox[0]!.html).not.toContain("skovl");
  });

  it("mails a group conversation as one block: who wrote, in order, and how many", async () => {
    await queue([
      await dmTo(haveholdet, { message_id: 10, excerpt: "Hvem tager frø med?", is_group: true }, from(jonas, "Jonas Lund", 0)),
      await dmTo(haveholdet, { message_id: 11, excerpt: "Det gør jeg", is_group: true }, from(aisha, "Aisha Karimi", 1)),
      await dmTo(haveholdet, { message_id: 12, excerpt: "Tak!", is_group: true }, from(jonas, "Jonas Lund", 2)),
      await dmTo(haveholdet, { message_id: 13, excerpt: "", is_group: true }, from(aisha, "Aisha Karimi", 3)),
      // Never normally queued for its own author; if it is, not news to her: neither named nor counted.
      await dmTo(haveholdet, { message_id: 14, excerpt: "Ses", is_group: true }, from(alice, "Ada", 4)),
    ]);
    await runEmailJob({ userId: alice.id });
    expect(mailbox).toHaveLength(1);
    // The oldest message's sentence; the conversation is the heading.
    expect(mailbox[0]!.subject).toBe("Jonas Lund skrev i en gruppesamtale");
    expect(mailbox[0]!.text).toContain("Haveholdet\n\nJonas og Aisha har skrevet 4 nye beskeder.\n\n");
    expect(mailbox[0]!.text).not.toContain(" Du ");
    for (const words of ["Hvem tager frø med?", "Det gør jeg", "Tak!", "Ses"]) {
      expect(mailbox[0]!.text).not.toContain(words);
      expect(mailbox[0]!.html).not.toContain(words);
    }
  });

  it("mails no text from a message row whose sender is gone", async () => {
    const orphan = await dmTo(direct, { message_id: 18, excerpt: "Hemmelig plan", is_group: false });
    await admin`UPDATE notifications SET actor_id = NULL WHERE id = ${orphan}`;
    await queue([orphan]);
    await runEmailJob({ userId: alice.id });
    expect(mailbox).toHaveLength(1);
    expect(mailbox[0]!.text).not.toContain("Hemmelig plan");
    expect(mailbox[0]!.html).not.toContain("Hemmelig plan");
  });

  it("leaves out a message deleted within the hour", async () => {
    const kept = await dmTo(haveholdet, { message_id: 16, excerpt: "Bliver stående", is_group: true }, from(jonas, "Jonas Lund", 0));
    const deleted = await dmTo(haveholdet, { message_id: 17, excerpt: "Fortrudt", is_group: true }, from(aisha, "Aisha Karimi", 1));
    // What `app_scrub_deleted_message` does to the row: the key goes, the row stays.
    await admin`UPDATE notifications SET data = data - 'excerpt' WHERE id = ${deleted}`;
    await queue([kept, deleted]);
    await runEmailJob({ userId: alice.id });
    expect(mailbox[0]!.text).toContain("Haveholdet\n\nJonas har skrevet 1 ny besked.\n\n");
    expect(mailbox[0]!.text).not.toContain("Aisha");
  });

  it("keeps a still-gated request to its sentence: no title, no text", async () => {
    await queue([await dmTo(haveholdet, { message_id: 15, excerpt: "", gated: true, is_group: true })]);
    await runEmailJob({ userId: alice.id });
    expect(mailbox[0]!.subject).toBe("Jonas Lund skrev i en gruppesamtale");
    expect(mailbox[0]!.text).not.toContain("Haveholdet");
  });
});

/** OSO-1003: the lock screen cuts the sentence short, so an event push's second line is the event, then its group. */
describe("event push", () => {
  it("names the event and its group on the second line", async () => {
    const rows = await admin<{ id: number }[]>`
      INSERT INTO notifications (user_id, notification_type, data)
      VALUES (${alice.id}, ${NOTIFICATION_TYPES.eventRsvp},
              ${JSON.stringify({ display_name: "Tali Mørch", event_title: "Lancering af Theta", event_id: 42, group: "Os & Data" })}::jsonb)
      RETURNING id`;
    await admin`
      INSERT INTO expo_push_subscriptions (user_id, expo_token)
      VALUES (${alice.id}, 'ExponentPushToken[event]') ON CONFLICT DO NOTHING`;
    expoTickets = [{ status: "ok" }];
    await runPushJob({ notificationId: Number(rows[0]!.id), userId: alice.id });
    const expoCall = calls.find((c) => c.url.includes("exp.host"));
    const [message] = JSON.parse(String(expoCall!.body)) as Record<string, unknown>[];
    expect(message).toMatchObject({
      title: "Tali Mørch deltager i «Lancering af Theta»",
      body: "Lancering af Theta · Os & Data",
    });
  });
});

/**
 * OSO-1271 §3: a signup push goes at once, and any more for the same key
 * within the hour wait for one summary push when the hour is up.
 */
describe("push hold", () => {
  const T0 = new Date("2026-11-02T12:00:00Z");
  const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
  const inviteKey = () => ({
    userId: alice.id,
    notificationType: NOTIFICATION_TYPES.inviteeJoined,
    eventId: null,
  });

  async function row(
    type: number,
    data: Record<string, unknown>,
    stamps: { pushedAt?: Date; heldAt?: Date; read?: boolean } = {},
  ): Promise<number> {
    const rows = await admin<{ id: number }[]>`
      INSERT INTO notifications (user_id, notification_type, data, read, pushed_at, push_held_at)
      VALUES (${alice.id}, ${type}, ${admin.json(data as never)}, ${stamps.read ?? false},
              ${stamps.pushedAt ?? null}, ${stamps.heldAt ?? null})
      RETURNING id`;
    return Number(rows[0]!.id);
  }
  const signup = (name: string, stamps?: Parameters<typeof row>[2]) =>
    row(NOTIFICATION_TYPES.inviteeJoined, { display_name: name }, stamps);
  const rsvp = (data: Record<string, unknown>) =>
    row(NOTIFICATION_TYPES.eventRsvp, { display_name: "Tali", event_title: "Fest", ...data });

  async function stampsOf(id: number): Promise<{ pushed_at: Date | null; push_held_at: Date | null }> {
    const [stamps] = await admin<{ pushed_at: Date | null; push_held_at: Date | null }[]>`
      SELECT pushed_at, push_held_at FROM notifications WHERE id = ${id}`;
    return stamps!;
  }
  /** Every message sent to Expo, in order. */
  function expoMessages(): { title: string; data: { url: string } }[] {
    return calls
      .filter((c) => c.url.includes("exp.host"))
      .flatMap((c) => JSON.parse(String(c.body)) as { title: string; data: { url: string } }[]);
  }
  const push = (id: number, now: Date) => runPushJob({ notificationId: id, userId: alice.id }, now);
  /** The send jobs the summary job queued, as the worker would be handed them. */
  const queuedSends = () => queue.for(QUEUES.pushSummarySend) as unknown as PushSummarySendJobData[];
  /** The summary job, then the send it queued (OSO-1616): what a worker does with one summary. */
  async function summarize(key: Parameters<typeof runPushSummaryJob>[0], now: Date) {
    const summary = await runPushSummaryJob(key, now);
    const [send] = queuedSends();
    return send ? { ...(await runPushSummarySendJob(send, now)), covered: summary.covered } : summary;
  }

  beforeEach(async () => {
    await admin`
      INSERT INTO expo_push_subscriptions (user_id, expo_token)
      VALUES (${alice.id}, 'ExponentPushToken[hold]') ON CONFLICT DO NOTHING`;
    expoTickets = [{ status: "ok" }];
  });

  it("the first invitee_joined push goes out and is stamped", async () => {
    const id = await signup("Anne");
    const result = await push(id, T0);
    expect(result.skipped).toBeUndefined();
    expect(result.expoSent).toBe(1);
    expect(await stampsOf(id)).toEqual({ pushed_at: T0, push_held_at: null });
  });

  it("counts reports to the staff in the summary, though they name nobody", async () => {
    const staffReport = () => row(NOTIFICATION_TYPES.staffReport, { subject: "group" });
    await push(await staffReport(), T0);
    expect(expoMessages().map((m) => m.title)).toEqual(["Ny anmeldelse til Theta: en gruppe"]);
    calls = [];
    for (const minute of [5, 10]) {
      expect((await push(await staffReport(), at(minute))).skipped).toBe("held");
    }
    await summarize({ userId: alice.id, notificationType: NOTIFICATION_TYPES.staffReport, eventId: null }, at(60));
    expect(expoMessages().map((m) => m.title)).toEqual(["2 nye anmeldelser til Theta"]);
    expect(expoMessages()[0]!.data.url).toBe("/admin/reports");
  });

  it("a second within the hour is held and queues one summary", async () => {
    await push(await signup("Anne"), T0);
    calls = [];
    const second = await signup("Bent");
    const result = await push(second, at(10));
    expect(result.skipped).toBe("held");
    expect(calls).toEqual([]);
    expect(await stampsOf(second)).toEqual({ pushed_at: null, push_held_at: at(10) });
    expect(queue.jobs.filter((j) => j.queue === QUEUES.pushSummary)).toEqual([
      { queue: QUEUES.pushSummary, data: inviteKey(), options: { startAfterSeconds: 50 * 60 } },
    ]);
  });

  it("a push after the hour goes out immediately", async () => {
    await push(await signup("Anne"), T0);
    const result = await push(await signup("Bent"), at(61));
    expect(result.skipped).toBeUndefined();
    expect(result.expoSent).toBe(1);
  });

  it("the summary sends one push naming the held signups only", async () => {
    await signup("Anne", { pushedAt: T0 });
    const bent = await signup("Bent", { heldAt: at(5) });
    const cille = await signup("Cille", { heldAt: at(10) });
    const result = await summarize(inviteKey(), at(60));
    expect(result).toMatchObject({ covered: 2, expoSent: 1 });
    const [message, ...rest] = expoMessages();
    expect(rest).toEqual([]);
    expect(message!.title).toBe("Cille og Bent kom på Theta via dine invitationer");
    expect(message!.data.url).toBe("/inviter");
    expect((await stampsOf(bent)).pushed_at).toEqual(at(60));
    expect((await stampsOf(cille)).pushed_at).toEqual(at(60));
  });

  // OSO-2339 (R17): a wave of contact requests buzzes once, then once more, as the bell rolls them up.
  it("contact requests: the first opens the asker, the summary opens Kontakter", async () => {
    const request = (name: string, userId: number, stamps?: Parameters<typeof row>[2]) =>
      row(NOTIFICATION_TYPES.contactRequest, { display_name: name, user_id: userId, contact_request_id: userId }, stamps);
    const anne = await request("Anne", 101);
    expect((await push(anne, T0)).expoSent).toBe(1);
    const bent = await request("Bent", 102);
    expect((await push(bent, at(5))).skipped).toBe("held");
    await request("Cille", 103, { heldAt: at(10) });
    const key = { userId: alice.id, notificationType: NOTIFICATION_TYPES.contactRequest, eventId: null };
    expect(queue.for(QUEUES.pushSummary)).toEqual([key]);
    expect(await summarize(key, at(60))).toMatchObject({ covered: 2, expoSent: 1 });
    expect(expoMessages().map((m) => [m.title, m.data.url])).toEqual([
      ["Anne vil gerne være din kontakt", "/profil/101"],
      ["Cille og Bent vil gerne være din kontakt", "/kontakter"],
    ]);
  });

  it("the summary sends nothing when the held rows were read", async () => {
    await signup("Bent", { heldAt: at(5), read: true });
    const result = await runPushSummaryJob(inviteKey(), at(60));
    expect(result.skipped).toBe("nothing");
    expect(calls).toEqual([]);
  });

  it("the summary sends nothing in quiet hours and stamps the rows", async () => {
    await admin`
      INSERT INTO notification_preferences (user_id, quiet_hours_start, quiet_hours_end, timezone)
      VALUES (${alice.id}, 10, 14, 'UTC')`;
    const bent = await signup("Bent", { heldAt: at(-30) });
    const result = await runPushSummaryJob(inviteKey(), T0);
    expect(result).toMatchObject({ skipped: "not-now", covered: 1, queued: false });
    expect(queuedSends()).toEqual([]);
    expect(calls).toEqual([]);
    expect((await stampsOf(bent)).pushed_at).toEqual(T0);
  });

  it("a quiet-hours row with no push job is never swept into a summary", async () => {
    const quiet = await signup("Anne");
    await signup("Bent", { heldAt: at(5) });
    const result = await summarize(inviteKey(), at(60));
    expect(result.covered).toBe(1);
    expect(expoMessages().map((m) => m.title)).toEqual(["Bent kom på Theta via dit link"]);
    expect(await stampsOf(quiet)).toEqual({ pushed_at: null, push_held_at: null });
  });

  it("event signups hold per event", async () => {
    expect((await push(await rsvp({ event_id: 1 }), T0)).skipped).toBeUndefined();
    expect((await push(await rsvp({ event_id: 2 }), at(1))).skipped).toBeUndefined();
    expect((await push(await rsvp({ event_id: 1, display_name: "Uffe" }), at(2))).skipped).toBe("held");
    expect(queue.for(QUEUES.pushSummary)).toEqual([
      { userId: alice.id, notificationType: NOTIFICATION_TYPES.eventRsvp, eventId: 1 },
    ]);

    calls = [];
    const summary = await summarize(
      { userId: alice.id, notificationType: NOTIFICATION_TYPES.eventRsvp, eventId: 1 },
      at(60),
    );
    expect(summary).toMatchObject({ covered: 1, expoSent: 1 });
    expect(expoMessages().map((m) => m.title)).toEqual(["Uffe deltager i «Fest»"]);
  });

  it("an eventRsvp row without event_id is never held", async () => {
    await push(await rsvp({}), T0);
    const result = await push(await rsvp({}), at(1));
    expect(result.skipped).toBeUndefined();
    expect(result.expoSent).toBe(1);
  });

  it("concurrent push jobs for one key send once", async () => {
    const [first, second] = [await signup("Anne"), await signup("Bent")];
    const results = await Promise.all([push(first, T0), push(second, T0)]);
    expect(results.map((r) => r.skipped ?? "sent").sort()).toEqual(["held", "sent"]);
    expect(expoMessages()).toHaveLength(1);
  });

  it("a retry of a push that was already stamped sends again", async () => {
    const id = await signup("Anne", { pushedAt: T0 });
    const result = await push(id, at(5));
    expect(result.skipped).toBeUndefined();
    expect(result.expoSent).toBe(1);
    expect(queue.for(QUEUES.pushSummary)).toEqual([]);
  });

  it("the summary sends nothing for an event muted during the hour", async () => {
    const [event] = await admin<{ id: number }[]>`
      INSERT INTO events (author_id, title, starts_at)
      VALUES (${bob.id}, 'Fest', now() + interval '1 day') RETURNING id`;
    const eventId = Number(event!.id);
    try {
      const held = await row(
        NOTIFICATION_TYPES.eventRsvp,
        { display_name: "Uffe", event_title: "Fest", event_id: eventId },
        { heldAt: at(5) },
      );
      await admin`INSERT INTO event_mutes (event_id, user_id) VALUES (${eventId}, ${alice.id})`;
      const result = await runPushSummaryJob(
        { userId: alice.id, notificationType: NOTIFICATION_TYPES.eventRsvp, eventId },
        at(60),
      );
      expect(result).toMatchObject({ skipped: "not-now", covered: 1 });
      expect(calls).toEqual([]);
      expect((await stampsOf(held)).pushed_at).toEqual(at(60));
    } finally {
      await admin`DELETE FROM notifications WHERE user_id = ${alice.id}`;
      await admin`DELETE FROM events WHERE id = ${eventId}`;
    }
  });

  it("the summary counts a nameless signup without naming it", async () => {
    await signup("Bent", { heldAt: at(5) });
    await row(NOTIFICATION_TYPES.inviteeJoined, {}, { heldAt: at(6) });
    await signup("Cille", { heldAt: at(10) });
    await summarize(inviteKey(), at(60));
    expect(expoMessages().map((m) => m.title)).toEqual([
      "Cille, Bent og 1 anden kom på Theta via dine invitationer",
    ]);
  });

  /**
   * OSO-1616 #12. The summary job stamped the held rows and then asked the
   * push services itself, so a worker that stopped in between left a retry
   * with nothing to send. The stamp and a send job are now one commit, and the
   * send job takes its summary once, before it asks anybody.
   */
  describe("the summary's send is a job of its own", () => {
    it("the summary job stamps the rows and queues the send, and asks no push service itself", async () => {
      const bent = await signup("Bent", { heldAt: at(5) });
      const cille = await signup("Cille", { heldAt: at(10) });

      const result = await runPushSummaryJob(inviteKey(), at(60));

      expect(result).toMatchObject({ covered: 2, queued: true, expoSent: 0 });
      expect(calls).toEqual([]);
      expect((await stampsOf(bent)).pushed_at).toEqual(at(60));
      expect((await stampsOf(cille)).pushed_at).toEqual(at(60));
      expect(queue.jobs.filter((j) => j.queue === QUEUES.pushSummarySend)).toEqual([
        {
          queue: QUEUES.pushSummarySend,
          data: { userId: alice.id, notificationId: cille, otherActorCount: 1, otherActorNames: ["Bent"] },
          options: undefined,
        },
      ]);
    });

    it("a worker that stops after the stamp loses nothing: the queued send goes out, once", async () => {
      await signup("Bent", { heldAt: at(5) });
      await signup("Cille", { heldAt: at(10) });
      await runPushSummaryJob(inviteKey(), at(60));
      // The worker is gone. What is left is the rows and the job, and a second
      // summary job for the key (one is queued per held row) adds nothing.
      expect(await runPushSummaryJob(inviteKey(), at(60))).toMatchObject({ skipped: "nothing" });
      const [send, ...more] = queuedSends();
      expect(more).toEqual([]);

      const result = await runPushSummarySendJob(send!, at(61));

      expect(result.expoSent).toBe(1);
      expect(expoMessages().map((m) => m.title)).toEqual(["Cille og Bent kom på Theta via dine invitationer"]);
    });

    it("the send job run a second time asks no push service", async () => {
      await signup("Bent", { heldAt: at(5) });
      await runPushSummaryJob(inviteKey(), at(60));
      const [send] = queuedSends();
      expect((await runPushSummarySendJob(send!, at(60))).expoSent).toBe(1);
      calls = [];

      const again = await runPushSummarySendJob(send!, at(61));

      expect(again).toMatchObject({ skipped: "sent", expoSent: 0 });
      expect(calls).toEqual([]);
    });

    // What throws once the devices are being asked is the bookkeeping after
    // each answer (a push service's own failure is an outcome, not a throw):
    // here, removing a device Expo says is gone.
    it("a send that threw after the take is not sent again", async () => {
      await signup("Bent", { heldAt: at(5) });
      await runPushSummaryJob(inviteKey(), at(60));
      const [send] = queuedSends();
      expoTickets = [{ status: "error", message: "…", details: { error: "DeviceNotRegistered" } }];
      await admin.unsafe(`
        CREATE FUNCTION test_refuse_prune() RETURNS trigger LANGUAGE plpgsql AS
          $$ BEGIN RAISE EXCEPTION 'the database blinked'; END $$;
        CREATE TRIGGER refuse_prune BEFORE DELETE ON expo_push_subscriptions
          FOR EACH ROW EXECUTE FUNCTION test_refuse_prune()`);
      try {
        await expect(runPushSummarySendJob(send!, at(60))).rejects.toThrow();
      } finally {
        await admin.unsafe(`
          DROP TRIGGER refuse_prune ON expo_push_subscriptions;
          DROP FUNCTION test_refuse_prune()`);
      }
      expect(expoMessages()).toHaveLength(1);
      calls = [];
      expoTickets = [{ status: "ok" }];

      const retry = await runPushSummarySendJob(send!, at(61));

      expect(retry.skipped).toBe("sent");
      expect(calls).toEqual([]);
    });

    /**
     * The send can run long after the summary was settled (a retry's backoff,
     * a rolling deploy), so it asks again what the summary job asked: is the
     * row still unread, and may a push go now. A no is final, as it is for
     * the summary job: the summary is dropped, not kept for later.
     */
    it("a summary read before its send asks nobody", async () => {
      const bent = await signup("Bent", { heldAt: at(5) });
      await runPushSummaryJob(inviteKey(), at(60));
      await admin`UPDATE notifications SET read = true WHERE id = ${bent}`;
      const [send] = queuedSends();
      expect((await runPushSummarySendJob(send!, at(61))).skipped).toBe("read");
      expect(calls).toEqual([]);
    });

    it("a send that runs once quiet hours have begun asks nobody", async () => {
      await signup("Bent", { heldAt: at(5) });
      // Settled at 11:59; quiet from 12 to 14; the send runs at 12:05.
      await runPushSummaryJob(inviteKey(), at(-1));
      await admin`
        INSERT INTO notification_preferences (user_id, quiet_hours_start, quiet_hours_end, timezone)
        VALUES (${alice.id}, 12, 14, 'UTC')`;
      const [send] = queuedSends();
      expect((await runPushSummarySendJob(send!, at(5))).skipped).toBe("not-now");
      expect(calls).toEqual([]);
    });

    it("a send for an event muted since the summary asks nobody", async () => {
      const [event] = await admin<{ id: number }[]>`
        INSERT INTO events (author_id, title, starts_at)
        VALUES (${bob.id}, 'Fest', now() + interval '1 day') RETURNING id`;
      const eventId = Number(event!.id);
      try {
        await row(
          NOTIFICATION_TYPES.eventRsvp,
          { display_name: "Uffe", event_title: "Fest", event_id: eventId },
          { heldAt: at(5) },
        );
        await runPushSummaryJob(
          { userId: alice.id, notificationType: NOTIFICATION_TYPES.eventRsvp, eventId },
          at(60),
        );
        await admin`INSERT INTO event_mutes (event_id, user_id) VALUES (${eventId}, ${alice.id})`;
        const [send] = queuedSends();
        expect((await runPushSummarySendJob(send!, at(61))).skipped).toBe("not-now");
        expect(calls).toEqual([]);
      } finally {
        await admin`DELETE FROM notifications WHERE user_id = ${alice.id}`;
        await admin`DELETE FROM events WHERE id = ${eventId}`;
      }
    });

    it("a send with no device to reach takes nothing, so a retry may still send", async () => {
      await signup("Bent", { heldAt: at(5) });
      await runPushSummaryJob(inviteKey(), at(60));
      const [send] = queuedSends();
      await admin`DELETE FROM expo_push_subscriptions WHERE user_id = ${alice.id}`;
      expect((await runPushSummarySendJob(send!, at(60))).skipped).toBe("no-devices");
      await admin`
        INSERT INTO expo_push_subscriptions (user_id, expo_token)
        VALUES (${alice.id}, 'ExponentPushToken[hold]')`;

      expect((await runPushSummarySendJob(send!, at(61))).expoSent).toBe(1);
    });

    it("when the send cannot be queued, the stamp is rolled back and the rows are still held", async () => {
      const bent = await signup("Bent", { heldAt: at(5) });
      const failing: RecordingQueue & Pick<JobQueue, "sendInTx"> = new RecordingQueue();
      failing.sendInTx = async () => {
        throw new Error("the job table is gone");
      };
      setJobQueue(failing);
      try {
        await expect(runPushSummaryJob(inviteKey(), at(60))).rejects.toThrow("the job table is gone");
      } finally {
        setJobQueue(queue);
      }
      expect(await stampsOf(bent)).toEqual({ pushed_at: null, push_held_at: at(5) });
      expect(failing.jobs).toEqual([]);
      expect(calls).toEqual([]);

      // pg-boss retries the summary job, and this time it goes through.
      expect((await summarize(inviteKey(), at(61))).expoSent).toBe(1);
    });

    it("a summary whose newest row was deleted before the send asks nobody", async () => {
      const bent = await signup("Bent", { heldAt: at(5) });
      await runPushSummaryJob(inviteKey(), at(60));
      await admin`DELETE FROM notifications WHERE id = ${bent}`;
      const [send] = queuedSends();
      expect((await runPushSummarySendJob(send!, at(60))).skipped).toBe("gone");
      expect(calls).toEqual([]);
    });
  });

  it("only a row with a hold key gets the hold tag", () => {
    const like = (notificationType: number, data: Record<string, unknown>) =>
      buildPushPayload({ id: 5, notificationType, rootPostId: null, postId: null, groupId: null, data }).tag;
    expect(like(NOTIFICATION_TYPES.inviteeJoined, {})).toBe(
      `theta-hold-${NOTIFICATION_TYPES.inviteeJoined}-all`,
    );
    expect(like(NOTIFICATION_TYPES.eventRsvp, { event_id: 7 })).toBe(
      `theta-hold-${NOTIFICATION_TYPES.eventRsvp}-7`,
    );
    expect(like(NOTIFICATION_TYPES.eventRsvp, {})).toBe("theta-notif-5");
    expect(like(NOTIFICATION_TYPES.contactRequest, {})).toBe(
      `theta-hold-${NOTIFICATION_TYPES.contactRequest}-all`,
    );
  });

  it("a non-grouped type is unaffected", async () => {
    const reply = () => row(NOTIFICATION_TYPES.reply, { display_name: "Bo", excerpt: "Ja tak!" });
    await push(await reply(), T0);
    const result = await push(await reply(), at(1));
    expect(result.skipped).toBeUndefined();
    expect(result.expoSent).toBe(1);
    expect(queue.for(QUEUES.pushSummary)).toEqual([]);
  });
});

/**
 * OSO-1027: a push about something a person did carries their face for the
 * iOS extension — and ONLY to an iPhone: the Android build reads every `comm`
 * as a direct message, so it, and a token with no recorded platform, gets
 * the plain push.
 */
describe("activity push", () => {
  async function replyFromBo(): Promise<number> {
    const rows = await admin<{ id: number }[]>`
      INSERT INTO notifications (user_id, notification_type, actor_id, group_id, data, created_at)
      VALUES (${alice.id}, ${NOTIFICATION_TYPES.reply}, ${bob.id}, ${group.id},
              ${JSON.stringify({ display_name: "Bo", excerpt: "Ja tak!" })}::jsonb, '2026-10-13T09:12:00Z')
      RETURNING id`;
    return Number(rows[0]!.id);
  }

  const expoMessages = () =>
    calls
      .filter((c) => c.url.includes("exp.host"))
      .flatMap((c) => JSON.parse(String(c.body)) as Record<string, unknown>[]);

  it("the face to the iPhone, the plain push to Android and to a token of unknown platform", async () => {
    await admin`
      INSERT INTO expo_push_subscriptions (user_id, expo_token, platform)
      VALUES (${alice.id}, 'ExponentPushToken[ios]', 'ios'),
             (${alice.id}, 'ExponentPushToken[android]', 'android'),
             (${alice.id}, 'ExponentPushToken[old]', NULL)`;
    expoTickets = [{ status: "ok" }, { status: "ok" }];
    const result = await runPushJob({ notificationId: await replyFromBo(), userId: alice.id });
    expect(result.expoSent).toBe(3);

    const byToken = new Map(expoMessages().map((m) => [m.to, m]));
    expect(byToken.get("ExponentPushToken[ios]")).toMatchObject({
      title: "Bo kommenterede dit opslag",
      body: "Ja tak!",
      threadId: "dm-0",
      mutableContent: true,
      data: {
        comm: {
          v: 1,
          kind: "activity",
          conversationId: 0,
          isGroup: false,
          title: "Bo",
          text: "Kommenterede dit opslag\nJa tak!",
          sender: { id: bob.id, name: "Bo" },
        },
      },
    });
    for (const token of ["ExponentPushToken[android]", "ExponentPushToken[old]"]) {
      const message = byToken.get(token)!;
      expect(message).toMatchObject({ title: "Bo kommenterede dit opslag", body: "Ja tak!", threadId: "dm-0" });
      expect(message).not.toHaveProperty("mutableContent");
      expect(message.data).not.toHaveProperty("comm");
    }
  });

  it("a push with no face shares the activity stack too", async () => {
    const rows = await admin<{ id: number }[]>`
      INSERT INTO notifications (user_id, notification_type, group_id, data)
      VALUES (${alice.id}, ${NOTIFICATION_TYPES.membershipApproved}, ${group.id}, '{}'::jsonb)
      RETURNING id`;
    await admin`
      INSERT INTO expo_push_subscriptions (user_id, expo_token, platform)
      VALUES (${alice.id}, 'ExponentPushToken[ios]', 'ios')`;
    expoTickets = [{ status: "ok" }];
    await runPushJob({ notificationId: Number(rows[0]!.id), userId: alice.id });
    const [message] = expoMessages();
    expect(message).toMatchObject({ threadId: "dm-0" });
    expect(message).not.toHaveProperty("mutableContent");
    expect(message!.data).not.toHaveProperty("comm");
  });

  it("one call when nobody has an iPhone", async () => {
    await admin`
      INSERT INTO expo_push_subscriptions (user_id, expo_token, platform)
      VALUES (${alice.id}, 'ExponentPushToken[android]', 'android')`;
    expoTickets = [{ status: "ok" }];
    await runPushJob({ notificationId: await replyFromBo(), userId: alice.id });
    expect(calls.filter((c) => c.url.includes("exp.host"))).toHaveLength(1);
    expect(expoMessages()[0]!.data).not.toHaveProperty("comm");
  });

  /**
   * OSO-1028: the group's or the event's cover rides along, and an Android
   * build sees the face and the cover only once it registered that it draws
   * them — every other Android token keeps exactly the push it got before.
   */
  describe("covers", () => {
    let kaelderen: SeededGroup;
    let groupCover: number;
    let eventCover: number;
    let coveredEvent: number;
    let bareEvent: number;

    beforeAll(async () => {
      kaelderen = await createGroup({ privacyLevel: "secret_group", name: "Kælderen" });
      [groupCover, eventCover] = await Promise.all([createUpload(), createUpload()]);
      await admin`UPDATE groups SET cover_image_id = ${groupCover} WHERE id = ${kaelderen.id}`;
      // Private events: their cover is protected tier, so it travels signed.
      const events = await admin<{ id: number }[]>`
        INSERT INTO events (author_id, title, starts_at, cover_image_id, is_private)
        VALUES (${bob.id}, 'Fællesspisning', now() + interval '5 days', ${eventCover}, true),
               (${bob.id}, 'Oprydning', now() + interval '6 days', NULL, true)
        RETURNING id`;
      [coveredEvent, bareEvent] = events.map((e) => Number(e.id)) as [number, number];
      await admin`
        INSERT INTO event_groups (event_id, group_id)
        VALUES (${coveredEvent}, ${kaelderen.id}), (${bareEvent}, ${kaelderen.id})`;
    });

    beforeEach(() => forgetPushCovers());

    async function pushOf(type: number, groupId: number, data: Record<string, unknown>, actorId: number | null = bob.id) {
      const rows = await admin<{ id: number }[]>`
        INSERT INTO notifications (user_id, notification_type, actor_id, group_id, data)
        VALUES (${alice.id}, ${type}, ${actorId}, ${groupId}, ${JSON.stringify(data)}::jsonb)
        RETURNING id`;
      return Number(rows[0]!.id);
    }

    async function send(notificationId: number) {
      await admin`
        INSERT INTO expo_push_subscriptions (user_id, expo_token, platform, capabilities)
        VALUES (${alice.id}, 'ExponentPushToken[ios]', 'ios', '{}'),
               (${alice.id}, 'ExponentPushToken[android-new]', 'android', '{activity-push}'),
               (${alice.id}, 'ExponentPushToken[android-old]', 'android', '{}')`;
      expoTickets = [{ status: "ok" }, { status: "ok" }];
      await runPushJob({ notificationId, userId: alice.id });
      return new Map(expoMessages().map((m) => [m.to as string, m]));
    }

    const signed = (id: number) =>
      expect.stringMatching(new RegExp(`^https?://[^/]+/api/v1/media/${id}/cover\\?exp=\\d+&sig=[A-Za-z0-9_.-]+$`));
    // A group's cover is the shell's, public tier even for a secret group (data/media.ts).
    const unsigned = (id: number) => expect.stringMatching(new RegExp(`^https?://[^/]+/api/v1/media/${id}/cover$`));

    it("a new post: the face and the group's cover, to the iPhone and the new Android build only", async () => {
      const byToken = await send(
        await pushOf(NOTIFICATION_TYPES.postCreated, kaelderen.id, {
          display_name: "Bo", group: "Kælderen", excerpt: "Vi mødes kl. 18",
        }),
      );
      for (const token of ["ExponentPushToken[ios]", "ExponentPushToken[android-new]"]) {
        expect(byToken.get(token)).toMatchObject({
          // The group on top, the person in the line (OSO-1177).
          title: "Kælderen",
          body: "Bo skrev et nyt opslag\nVi mødes kl. 18",
          mutableContent: true,
          data: {
            comm: { kind: "activity", conversationId: 0, sender: { id: -kaelderen.id, name: "Kælderen" } },
            media: { v: 1, image: { kind: "group", url: unsigned(groupCover) } },
          },
        });
      }
      // Exactly today's push for an older Android build.
      const old = byToken.get("ExponentPushToken[android-old]")!;
      expect(old).not.toHaveProperty("mutableContent");
      expect(Object.keys(old.data as object).sort()).toEqual(["notification_id", "url"]);
      expect(old).toMatchObject({ title: byToken.get("ExponentPushToken[ios]")!.title, threadId: "dm-0" });
    });

    it("a cover-only type carries the cover and no face", async () => {
      const byToken = await send(
        await pushOf(NOTIFICATION_TYPES.membershipApproved, kaelderen.id, { group: "Kælderen" }, null),
      );
      const message = byToken.get("ExponentPushToken[ios]")!;
      expect(message).toMatchObject({
        mutableContent: true,
        data: { media: { v: 1, image: { kind: "group", url: unsigned(groupCover) } } },
      });
      expect(message.data).not.toHaveProperty("comm");
      expect(byToken.get("ExponentPushToken[android-old]")!.data).not.toHaveProperty("media");
    });

    it("an event shows its own cover, signed when protected, and the group's when it has none", async () => {
      const covered = await send(
        await pushOf(NOTIFICATION_TYPES.eventRsvp, kaelderen.id, {
          display_name: "Bo", event_title: "Fællesspisning", event_id: coveredEvent,
        }),
      );
      expect(covered.get("ExponentPushToken[ios]")).toMatchObject({
        data: { comm: { kind: "activity" }, media: { image: { kind: "event", url: signed(eventCover) } } },
      });

      calls = [];
      await admin`DELETE FROM expo_push_subscriptions`;
      const bare = await send(
        await pushOf(NOTIFICATION_TYPES.eventReminder, kaelderen.id, {
          event_title: "Oprydning", event_id: bareEvent,
        }, null),
      );
      expect(bare.get("ExponentPushToken[android-new]")).toMatchObject({
        data: { media: { image: { kind: "group", url: unsigned(groupCover) } } },
      });
    });

    /**
     * The cover is looked up once per group, not once per recipient — and not
     * at all for a recipient no device of whom would draw it. Seen through the
     * cache: a lookup would have kept the cover as it was then.
     */
    it("looks up no cover for a recipient who cannot draw it, and one per group for those who can", async () => {
      const [later, latest] = await Promise.all([createUpload(), createUpload()]);
      const post = () =>
        pushOf(NOTIFICATION_TYPES.postCreated, kaelderen.id, { display_name: "Bo", group: "Kælderen", excerpt: "Hej" });
      const coverOf = async (token: string) => {
        calls = [];
        expoTickets = [{ status: "ok" }];
        await runPushJob({ notificationId: await post(), userId: alice.id });
        return (expoMessages().find((m) => m.to === token)!.data as { media?: { image: { url: string } } }).media;
      };
      try {
        await admin`
          INSERT INTO expo_push_subscriptions (user_id, expo_token, platform)
          VALUES (${alice.id}, 'ExponentPushToken[android-old]', 'android')`;
        expect(await coverOf("ExponentPushToken[android-old]")).toBeUndefined();

        // Had that job looked the cover up, this one would get the cached old one.
        await admin`UPDATE groups SET cover_image_id = ${later} WHERE id = ${kaelderen.id}`;
        await admin`DELETE FROM expo_push_subscriptions`;
        await admin`
          INSERT INTO expo_push_subscriptions (user_id, expo_token, platform)
          VALUES (${alice.id}, 'ExponentPushToken[ios]', 'ios')`;
        expect((await coverOf("ExponentPushToken[ios]"))!.image.url).toMatch(`/api/v1/media/${later}/cover`);

        // The next recipient's job is answered from the cache.
        await admin`UPDATE groups SET cover_image_id = ${latest} WHERE id = ${kaelderen.id}`;
        expect((await coverOf("ExponentPushToken[ios]"))!.image.url).toMatch(`/api/v1/media/${later}/cover`);
      } finally {
        await admin`UPDATE groups SET cover_image_id = ${groupCover} WHERE id = ${kaelderen.id}`;
      }
    });

    it("no picture on moderation, nor on a type the table gives none", async () => {
      for (const type of [NOTIFICATION_TYPES.contentFlagged, NOTIFICATION_TYPES.reply]) {
        calls = [];
        await admin`DELETE FROM expo_push_subscriptions`;
        const byToken = await send(await pushOf(type, kaelderen.id, { display_name: "Bo", excerpt: "Hej" }));
        expect(byToken.get("ExponentPushToken[ios]")!.data).not.toHaveProperty("media");
      }
    });
  });
});

// The email bundling job

describe("email job", () => {
  /**
   * Queued `minutesAgo` minutes ago — by default an hour, which is what makes
   * the queue DUE: the job mails nothing until its oldest row has waited that
   * long.
   */
  async function queueNotification(read = false, minutesAgo = 60): Promise<number> {
    const rows = await admin<{ id: number }[]>`
      INSERT INTO notifications (user_id, notification_type, actor_id, group_id, read, data)
      VALUES (${alice.id}, ${NOTIFICATION_TYPES.reply}, ${bob.id}, ${group.id}, ${read},
              ${JSON.stringify({ display_name: "Bo", excerpt: "Ja tak!" })}::jsonb)
      RETURNING id`;
    const id = Number(rows[0]!.id);
    await queueEmail(id, minutesAgo);
    return id;
  }

  async function queueEmail(notificationId: number, minutesAgo = 60): Promise<void> {
    await admin`
      INSERT INTO pending_notification_emails (user_id, notification_id, created_at)
      VALUES (${alice.id}, ${notificationId}, now() - make_interval(mins => ${minutesAgo}))`;
  }

  const queued = async (): Promise<number> =>
    (await admin`SELECT 1 FROM pending_notification_emails WHERE user_id = ${alice.id}`)
      .length;

  it("mails nothing, and keeps the queue, until its oldest row has waited an hour", async () => {
    await queueNotification(false, 59);

    expect(await runEmailJob({ userId: alice.id })).toEqual({
      queued: 0,
      mailed: 0,
      dropped: 0,
    });
    expect(mailbox).toEqual([]);
    expect(await queued()).toBe(1);
  });

  /**
   * ONE WAITING JOB PER MEMBER (`emailFlush`): the row's own send may have
   * been dropped for the run that found it too young, so that run queues
   * the one that will send it, for when it comes due. With nothing queued,
   * it queues nothing.
   */
  it("comes back for rows that are not due yet, and only then", async () => {
    const followUps = () =>
      queue.jobs
        .filter((j) => j.queue === QUEUES.emailFlush && j.data.userId === alice.id)
        .map((j) => j.options?.startAfterSeconds);

    expect(await runEmailJob({ userId: alice.id })).toMatchObject({ mailed: 0 });
    expect(followUps()).toEqual([]);

    await queueNotification(false, 59);
    expect(await runEmailJob({ userId: alice.id })).toMatchObject({ mailed: 0 });
    const [delay] = followUps();
    // A minute left, plus the five seconds every come-back adds.
    expect(delay).toBeGreaterThanOrEqual(60);
    expect(delay).toBeLessThanOrEqual(66);
  });

  /**
   * THE BACKSTOP for a flush that was never queued (a send after the commit
   * that failed): members with a row past its hour get one, due now. Rows not
   * yet due, and rows older than the sweep's window, are left alone.
   */
  it("sweeps up members whose due rows have no flush coming, within its window", async () => {
    const swept = () =>
      queue.jobs
        .filter((j) => j.queue === QUEUES.emailFlush && j.data.userId === alice.id)
        .map((j) => j.options?.startAfterSeconds);

    await queueNotification(false, 30);
    await queueNotification(false, 7 * 60);
    await runEmailFlushSweepJob();
    expect(swept()).toEqual([]);

    await queueNotification(false, 61);
    await runEmailFlushSweepJob();
    expect(swept()).toEqual([undefined]);
  });

  /**
   * The email is about what is waiting NOW: once the oldest row is due, the
   * one that arrived a minute ago goes with it — and the job it scheduled
   * finds nothing left, so there is no second email an hour later.
   */
  it("takes the young rows along with the due one, and leaves nothing behind", async () => {
    await queueNotification(false, 60);
    await queueNotification(false, 1);

    expect(await runEmailJob({ userId: alice.id })).toEqual({
      queued: 2,
      mailed: 1,
      dropped: 0,
    });
    expect(mailbox[0]!.subject).toBe("Du har 2 nye notifikationer");
    expect(await queued()).toBe(0);
    expect(await runEmailJob({ userId: alice.id })).toMatchObject({ mailed: 0 });
  });

  it("sends everything in the window as ONE email", async () => {
    await queueNotification();
    await queueNotification();
    await queueNotification();

    const result = await runEmailJob({ userId: alice.id });

    expect(result).toEqual({ queued: 3, mailed: 1, dropped: 0 });
    expect(mailbox).toHaveLength(1);
    expect(mailbox[0]!.subject).toBe("Du har 3 nye notifikationer");
    // The configured sender identity.
    expect(mailbox[0]!.from).toBe("Theta <hej@theta.dk>");
    expect(mailbox[0]!.replyTo).toBe("hej@theta.dk");
    expect(mailbox[0]!.to).toBe(alice.email);
  });

  it("drops the ones the user already read on-platform", async () => {
    // This is what the hour's delay is FOR.
    await queueNotification(true);
    await queueNotification(true);

    const result = await runEmailJob({ userId: alice.id });

    expect(result).toEqual({ queued: 2, mailed: 0, dropped: 2 });
    expect(mailbox).toEqual([]);
  });

  /**
   * Unread is not the bar any more: a member who has been on the platform
   * since the notification saw the bell had something in it, and the mail
   * would only say it again. What arrived AFTER their last visit still goes.
   */
  it("drops what the user has been active since, and mails only what is newer", async () => {
    try {
      await queueNotification();
      await admin`UPDATE notifications SET created_at = now() - interval '30 minutes' WHERE user_id = ${alice.id}`;
      await admin`UPDATE users SET last_seen_at = now() - interval '10 minutes' WHERE id = ${alice.id}`;
      await queueNotification(false, 1);

      const result = await runEmailJob({ userId: alice.id });

      expect(result).toEqual({ queued: 2, mailed: 1, dropped: 1 });
      expect(mailbox).toHaveLength(1);
      expect(mailbox[0]!.subject).not.toContain("2 nye");
    } finally {
      await admin`UPDATE users SET last_seen_at = NULL WHERE id = ${alice.id}`;
    }
  });

  /**
   * ...but only for what a visit SHOWS. A cancelled event is in the bell
   * (OSO-991), but having been on Theta since still says nothing about having
   * taken in that it was cancelled.
   */
  it("still mails an unread event cancellation the user has been active since", async () => {
    try {
      const rows = await admin<{ id: number }[]>`
        INSERT INTO notifications (user_id, notification_type, actor_id, group_id, read, data, created_at)
        VALUES (${alice.id}, ${NOTIFICATION_TYPES.eventCancelled}, ${bob.id}, ${group.id}, false,
                ${JSON.stringify({ display_name: "Bo", event_title: "Loppemarked" })}::jsonb,
                now() - interval '30 minutes')
        RETURNING id`;
      await queueEmail(Number(rows[0]!.id));
      await admin`UPDATE users SET last_seen_at = now() - interval '10 minutes' WHERE id = ${alice.id}`;

      expect(await runEmailJob({ userId: alice.id })).toEqual({
        queued: 1,
        mailed: 1,
        dropped: 0,
      });
    } finally {
      await admin`UPDATE users SET last_seen_at = NULL WHERE id = ${alice.id}`;
    }
  });

  // OSO-1298: a row kept out of the bell was never shown by a visit, so e-mail is its only channel.
  it("still mails a row kept out of the bell the user has been active since", async () => {
    try {
      const id = await queueNotification();
      await admin`UPDATE notifications SET in_bell = false, created_at = now() - interval '30 minutes' WHERE id = ${id}`;
      await admin`UPDATE users SET last_seen_at = now() - interval '10 minutes' WHERE id = ${alice.id}`;

      expect(await runEmailJob({ userId: alice.id })).toEqual({ queued: 1, mailed: 1, dropped: 0 });
    } finally {
      await admin`UPDATE users SET last_seen_at = NULL WHERE id = ${alice.id}`;
    }
  });

  /** OSO-740, OSO-1050: one block per conversation, and only for messages. */
  const insert = async (type: number, data: Record<string, unknown>, actorId = bob.id) => {
    const rows = await admin<{ id: number }[]>`
      INSERT INTO notifications (user_id, notification_type, actor_id, group_id, data)
      VALUES (${alice.id}, ${type}, ${actorId}, ${group.id}, ${JSON.stringify(data)}::jsonb)
      RETURNING id`;
    await queueEmail(Number(rows[0]!.id));
  };

  it("gathers a conversation's messages into one block, and nothing else", async () => {
    const dm = { display_name: "Bo", conversation_id: 7 };
    await insert(NOTIFICATION_TYPES.directMessage, { ...dm, excerpt: "Hej" });
    await insert(NOTIFICATION_TYPES.directMessage, { ...dm, excerpt: "Er du der?" });
    const queued = { display_name: "Bo", group: "Nabohaven", group_slug: "nabohaven" };
    await insert(NOTIFICATION_TYPES.pendingApproval, { ...queued, excerpt: "Et" });
    await insert(NOTIFICATION_TYPES.pendingApproval, { ...queued, excerpt: "To" });
    const moved = { event_title: "Loppemarked", event_id: 3, changed_fields: ["location"] };
    await insert(NOTIFICATION_TYPES.eventUpdated, moved);
    await insert(NOTIFICATION_TYPES.eventUpdated, moved);

    await runEmailJob({ userId: alice.id });

    const mail = mailbox[0]!;
    expect(mail.subject).toBe("Du har 6 nye notifikationer");
    // No such conversation to title it by: the sentence stands in.
    expect(mail.text).toContain("- Bo sendte dig en besked\n  Bo har skrevet 2 nye beskeder.\n");
    expect(mail.text).not.toContain("Er du der?");
    expect(mail.text.match(/^- /gm)).toHaveLength(5);
  });

  it("names each of two senders with the same name in a group conversation", async () => {
    const otherBo = await createUser({ name: "Bo" });
    const dm = { display_name: "Bo", conversation_id: 8, is_group: true };
    await insert(NOTIFICATION_TYPES.directMessage, { ...dm, excerpt: "Fra den ene" });
    await insert(NOTIFICATION_TYPES.directMessage, { ...dm, excerpt: "Fra den anden" }, otherBo.id);

    await runEmailJob({ userId: alice.id });

    // Two people, so two names, though both are Bo.
    expect(mailbox[0]!.text).toContain("Bo og Bo har skrevet 2 nye beskeder.");
  });

  it("clears the queue even when nothing was sent", async () => {
    // A row that survives gets retried into every later bundle for ever.
    await queueNotification(true);
    await runEmailJob({ userId: alice.id });
    const rows = await admin`SELECT * FROM pending_notification_emails WHERE user_id = ${alice.id}`;
    expect(rows).toHaveLength(0);
  });

  // OSO-1616 #14: the taken queue is kept as a bundle until the mail has gone or been given up.
  describe("the bundle survives the run that took it", () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    const batches = () =>
      admin<{ status: string; reason: string | null; attempts: number; notification_ids: string[] }[]>`
        SELECT status, reason, attempts, notification_ids
          FROM notification_email_batches WHERE user_id = ${alice.id} ORDER BY id`;
    const take = async () =>
      (
        await notificationsRepo.withSystemData((ctx) =>
          notificationsRepo.takeEmailBatchForJob(ctx, alice.id, 60),
        )
      ).taken;
    const expireLease = () =>
      admin`UPDATE notification_email_batches SET locked_until = now() - interval '1 second'`;
    /** The follow-up jobs a run queued for the member, as their delays in seconds. */
    const followUps = () =>
      queue.jobs
        .filter((j) => j.queue === QUEUES.emailFlush && j.data.userId === alice.id)
        .map((j) => j.options?.startAfterSeconds);
    const NOTHING = { queued: 0, mailed: 0, dropped: 0 };

    it("is sent exactly once by the next run when the worker stopped after taking it", async () => {
      await queueNotification();
      await queueNotification();
      // The run that died: it took the queue and got no further.
      expect(await take()).toMatchObject({ attempts: 1 });
      expect(await queued()).toBe(0);
      await expireLease();
      // Queued since: it is not sent along.
      await queueNotification(false, 1);

      expect(await runEmailJob({ userId: alice.id })).toEqual({ queued: 2, mailed: 1, dropped: 0 });
      expect(mailbox).toHaveLength(1);
      expect(mailbox[0]!.subject).toBe("Du har 2 nye notifikationer");
      expect(await batches()).toMatchObject([{ status: "sent", reason: null, attempts: 2 }]);
      // The run that picked it up may have been that row's only job: one comes back in an hour.
      expect(followUps()).toEqual([3600]);
      expect(await queued()).toBe(1);

      expect(await runEmailJob({ userId: alice.id })).toEqual({ queued: 0, mailed: 0, dropped: 0 });
      expect(mailbox).toHaveLength(1);
    });

    it("comes back by itself and sends once when the recipient lookup throws", async () => {
      const first = await queueNotification();
      vi.spyOn(notificationsRepo, "deliveryContextForJob").mockRejectedValueOnce(
        new Error("connection terminated"),
      );

      // Not rethrown: the bundle's own count drives the retries, not pg-boss's.
      expect(await runEmailJob({ userId: alice.id })).toEqual(NOTHING);
      expect(mailbox).toEqual([]);
      expect(await batches()).toMatchObject([{ status: "pending", attempts: 1 }]);
      expect(followUps()).toEqual([65]);

      // Held until the retry is due: a run before then leaves it and comes back.
      queue.clear();
      expect(await runEmailJob({ userId: alice.id })).toEqual(NOTHING);
      expect(mailbox).toEqual([]);
      expect(followUps()).toHaveLength(1);
      expect(followUps()[0]).toBeGreaterThan(55);
      expect(followUps()[0]).toBeLessThanOrEqual(65);

      // What arrives meanwhile is NOT folded in: it keeps its own job and hour.
      await queueNotification(false, 1);
      await expireLease();
      expect(await runEmailJob({ userId: alice.id })).toEqual({ queued: 1, mailed: 1, dropped: 0 });
      expect(mailbox).toHaveLength(1);
      expect(mailbox[0]!.subject).not.toContain("2 nye");
      expect(await batches()).toMatchObject([
        { status: "sent", attempts: 2, notification_ids: [String(first)] },
      ]);
      expect(await queued()).toBe(1);

      // One an hour still: the young row is not due.
      expect(await runEmailJob({ userId: alice.id })).toEqual(NOTHING);
      expect(mailbox).toHaveLength(1);
      expect(await queued()).toBe(1);
    });

    it("ends as failed after four runs that throw, and later mail still goes out", async () => {
      const lost = await queueNotification();
      const lookup = vi
        .spyOn(notificationsRepo, "deliveryContextForJob")
        .mockRejectedValue(new Error("still broken"));
      const gaveUp = vi.spyOn(console, "error").mockImplementation(() => {});
      const reported = vi.spyOn(sentry, "reportError");
      vi.spyOn(console, "warn").mockImplementation(() => {});
      for (let run = 1; run <= 4; run += 1) {
        expect(await runEmailJob({ userId: alice.id })).toEqual(NOTHING);
        await expireLease();
      }
      // One follow-up after each failure but the last, further apart each time.
      expect(followUps()).toEqual([65, 305, 905]);
      expect(await batches()).toMatchObject([
        { status: "failed", reason: "attempts_exhausted", attempts: 4, notification_ids: [String(lost)] },
      ]);
      expect(gaveUp.mock.calls.flat().join(" ")).toContain("attempts_exhausted");
      expect(reported).toHaveBeenCalledTimes(1);
      expect(String(reported.mock.calls[0]![0])).toContain("still broken");
      // Given up: a fifth run finds nothing of it to retry.
      expect(await runEmailJob({ userId: alice.id })).toEqual(NOTHING);

      lookup.mockRestore();
      await queueNotification();
      expect(await runEmailJob({ userId: alice.id })).toEqual({ queued: 1, mailed: 1, dropped: 0 });
      expect(mailbox).toHaveLength(1);
      expect(mailbox[0]!.subject).not.toContain("2 nye");
      expect((await batches()).map((b) => b.status)).toEqual(["failed", "sent"]);
    });

    // Review round 1, probe C: before, every retake swallowed the member's whole queue.
    it("keeps what is queued while a bundle fails out of it, and mails that an hour on", async () => {
      await queueNotification();
      vi.spyOn(notificationsRepo, "deliveryContextForJob").mockRejectedValue(new Error("poison"));
      vi.spyOn(console, "error").mockImplementation(() => {});
      vi.spyOn(console, "warn").mockImplementation(() => {});
      await runEmailJob({ userId: alice.id });
      await queueNotification(false, 1);
      await queueNotification(false, 1);
      for (let run = 2; run <= 4; run += 1) {
        await expireLease();
        await runEmailJob({ userId: alice.id });
      }
      vi.restoreAllMocks();

      const [failed] = await batches();
      expect(failed).toMatchObject({ status: "failed" });
      expect(failed!.notification_ids).toHaveLength(1);
      expect(await queued()).toBe(2);

      await admin`UPDATE pending_notification_emails SET created_at = now() - interval '60 minutes'`;
      expect(await runEmailJob({ userId: alice.id })).toEqual({ queued: 2, mailed: 1, dropped: 0 });
      expect(mailbox[0]!.subject).toBe("Du har 2 nye notifikationer");
    });

    // Review round 1, probe D: a run lost before the take used to cost the bundle its last retry.
    it("still gets its four attempts when a run fails before the take", async () => {
      await queueNotification();
      vi.spyOn(notificationsRepo, "takeEmailBatchForJob").mockRejectedValueOnce(new Error("blip"));
      const lookup = vi
        .spyOn(notificationsRepo, "deliveryContextForJob")
        .mockRejectedValue(new Error("down"));
      vi.spyOn(console, "warn").mockImplementation(() => {});

      // Nothing was taken, so this one is pg-boss's to retry.
      await expect(runEmailJob({ userId: alice.id })).rejects.toThrow("blip");
      for (let run = 1; run <= 3; run += 1) {
        expect(await runEmailJob({ userId: alice.id })).toEqual(NOTHING);
        await expireLease();
      }
      // Three failed attempts, and a job is on its way for the fourth.
      expect(await batches()).toMatchObject([{ status: "pending", attempts: 3 }]);
      expect(followUps()).toEqual([65, 305, 905]);

      lookup.mockRestore();
      expect(await runEmailJob({ userId: alice.id })).toEqual({ queued: 1, mailed: 1, dropped: 0 });
      expect(await batches()).toMatchObject([{ status: "sent", attempts: 4 }]);
    });

    it("comes back for the bundle through pg-boss when it cannot queue its own follow-up", async () => {
      await queueNotification();
      vi.spyOn(notificationsRepo, "deliveryContextForJob").mockRejectedValueOnce(new Error("lookup failed"));
      vi.spyOn(queue, "send").mockRejectedValueOnce(new Error("queue unreachable"));
      const said = vi.spyOn(console, "error").mockImplementation(() => {});

      // The lookup's error, not the queue's; that one is logged.
      await expect(runEmailJob({ userId: alice.id })).rejects.toThrow(/^lookup failed$/);
      expect(said.mock.calls.flat().map(String).join(" ")).toContain("queue unreachable");
      expect(await batches()).toMatchObject([{ status: "pending", attempts: 1 }]);
      // Still held for its retry spacing: pg-boss's run will find it busy.
      expect(
        await admin`SELECT 1 FROM notification_email_batches WHERE locked_until > now() + interval '30 seconds'`,
      ).toHaveLength(1);
    });

    // Review round 2: a run that lost the bundle to another must leave it alone, and say nothing.
    it("does nothing about a bundle it no longer holds when its build throws", async () => {
      await queueNotification();
      const lookup = vi.spyOn(notificationsRepo, "deliveryContextForJob").mockImplementationOnce(async () => {
        // Slow enough that its lease ran out and another run took the bundle.
        await expireLease();
        await take();
        throw new Error("too late");
      });
      const reported = vi.spyOn(sentry, "reportError");
      const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
      const said = vi.spyOn(console, "error").mockImplementation(() => {});

      expect(await runEmailJob({ userId: alice.id })).toEqual(NOTHING);

      expect(lookup).toHaveBeenCalledTimes(1);
      expect(followUps()).toEqual([]);
      expect(warned).not.toHaveBeenCalled();
      expect(said).not.toHaveBeenCalled();
      expect(reported).not.toHaveBeenCalled();
      // The other run's hold is untouched.
      expect(await batches()).toMatchObject([{ status: "pending", attempts: 2 }]);
      expect(
        await admin`SELECT 1 FROM notification_email_batches WHERE locked_until > now() AND locked_until < now() + interval '61 seconds'`,
      ).toHaveLength(1);
    });

    it("still builds and sends when the hour-on follow-up cannot be queued", async () => {
      await queueNotification();
      await take();
      await expireLease();
      await queueNotification(false, 1);
      vi.spyOn(queue, "send").mockRejectedValueOnce(new Error("queue unreachable"));
      const said = vi.spyOn(console, "error").mockImplementation(() => {});

      expect(await runEmailJob({ userId: alice.id })).toEqual({ queued: 1, mailed: 1, dropped: 0 });
      expect(await batches()).toMatchObject([{ status: "sent", attempts: 2 }]);
      expect(said.mock.calls.flat().map(String).join(" ")).toContain("queue unreachable");
    });

    // Review round 1, probe A.
    it("sends one mail when five runs race for the same queue", async () => {
      await queueNotification();
      await queueNotification();
      await queueNotification(false, 5);

      const results = await Promise.all(
        [1, 2, 3, 4, 5].map(() => runEmailJob({ userId: alice.id })),
      );

      expect(mailbox).toHaveLength(1);
      expect(results.filter((r) => r.mailed === 1)).toHaveLength(1);
      expect(await batches()).toMatchObject([{ status: "sent", attempts: 1 }]);
      expect((await batches())[0]!.notification_ids).toHaveLength(3);
    });

    // Review round 1, probe B: the previous build's worker, still running during a rolling deploy.
    it("shares the queue with the previous build's DELETE-claim: each row is taken by one of them", async () => {
      const ids = [await queueNotification(), await queueNotification(), await queueNotification(false, 5)];
      const oldClaim = () =>
        notificationsRepo.withSystemData(async (ctx) => {
          await ctx.tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtextextended('email_claim:' || ${alice.id}::text, 0))`,
          );
          return ctx.tx.execute(sql`
            DELETE FROM pending_notification_emails WHERE user_id = ${alice.id}
               AND EXISTS (SELECT 1 FROM pending_notification_emails due
                            WHERE due.user_id = ${alice.id}
                              AND due.created_at <= now() - make_interval(mins => 60))
            RETURNING notification_id`);
        });

      const [oldRows] = await Promise.all([oldClaim(), runEmailJob({ userId: alice.id })]);

      const byOld = (oldRows as unknown as { notification_id: string }[]).map((r) => Number(r.notification_id));
      const byNew = (await batches()).flatMap((b) => b.notification_ids.map(Number));
      expect([...byOld, ...byNew].sort()).toEqual([...ids].sort());
      expect(mailbox.length).toBe(byNew.length > 0 ? 1 : 0);
      expect(await queued()).toBe(0);
    });

    it("gives up a bundle another run left out of attempts, and sends what is due beside it", async () => {
      await queueNotification();
      await take();
      await admin`UPDATE notification_email_batches SET attempts = 4, locked_until = NULL`;
      await queueNotification();
      const gaveUp = vi.spyOn(console, "error").mockImplementation(() => {});
      const reported = vi.spyOn(sentry, "reportError");

      expect(await runEmailJob({ userId: alice.id })).toEqual({ queued: 1, mailed: 1, dropped: 0 });
      expect(gaveUp.mock.calls.flat().join(" ")).toContain(`for user ${alice.id} given up: attempts_exhausted`);
      expect(reported).toHaveBeenCalledTimes(1);
      expect(String(reported.mock.calls[0]![0])).toContain("attempts_exhausted");
      expect((await batches()).map((b) => [b.status, b.reason])).toEqual([
        ["failed", "attempts_exhausted"],
        ["sent", null],
      ]);
    });

    it("records a skip, and does not retry it: all read, no address, mail switched off", async () => {
      await queueNotification(true);
      expect(await runEmailJob({ userId: alice.id })).toEqual({ queued: 1, mailed: 0, dropped: 1 });

      await queueNotification();
      const context = await notificationsRepo.withSystemData((ctx) =>
        notificationsRepo.deliveryContextForJob(ctx, { userId: alice.id, groupId: null }),
      );
      vi.spyOn(notificationsRepo, "deliveryContextForJob").mockResolvedValueOnce({ ...context, email: null });
      expect(await runEmailJob({ userId: alice.id })).toEqual({ queued: 1, mailed: 0, dropped: 1 });

      await queueNotification();
      try {
        process.env.THETA_EMAILS_ENABLED = "0";
        resetConfig();
        expect(await runEmailJob({ userId: alice.id })).toEqual({ queued: 1, mailed: 0, dropped: 0 });
      } finally {
        process.env.THETA_EMAILS_ENABLED = "1";
        resetConfig();
      }

      expect((await batches()).map((b) => [b.status, b.reason, b.attempts])).toEqual([
        ["skipped", "nothing_unseen", 1],
        ["skipped", "no_address", 1],
        ["skipped", "emails_disabled", 1],
      ]);
      expect(mailbox).toEqual([]);
      expect(await runEmailJob({ userId: alice.id })).toEqual({ queued: 0, mailed: 0, dropped: 0 });
      expect(mailbox).toEqual([]);
    });

    it("calls the transport once: a send that throws is failed, not sent again", async () => {
      await queueNotification();
      let calls = 0;
      setEmailTransport({
        async send() {
          calls += 1;
          throw new Error("421 try again later");
        },
      });
      const gaveUp = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        // Not rethrown: a retry would have nothing to do.
        expect(await runEmailJob({ userId: alice.id })).toEqual({ queued: 1, mailed: 0, dropped: 0 });
        expect(await runEmailJob({ userId: alice.id })).toEqual({ queued: 0, mailed: 0, dropped: 0 });
      } finally {
        setEmailTransport({
          async send(email: OutgoingEmail) {
            mailbox.push(email);
          },
        });
      }
      expect(calls).toBe(1);
      expect(await batches()).toMatchObject([{ status: "failed", reason: "send_error" }]);
      expect(gaveUp.mock.calls.flat().join(" ")).toContain("send_error");
    });

    it("says what the transport threw even when the bundle cannot be marked afterwards", async () => {
      await queueNotification();
      setEmailTransport({
        async send() {
          throw new Error("421 try again later");
        },
      });
      const gaveUp = vi.spyOn(console, "error").mockImplementation(() => {});
      vi.spyOn(notificationsRepo, "finishEmailBatchForJob").mockRejectedValueOnce(new Error("db gone"));
      try {
        await expect(runEmailJob({ userId: alice.id })).rejects.toThrow("db gone");
      } finally {
        setEmailTransport({
          async send(email: OutgoingEmail) {
            mailbox.push(email);
          },
        });
      }
      expect(gaveUp.mock.calls.flat().map(String).join(" ")).toContain("421 try again later");
    });

    it("does not send again a bundle whose worker died inside the send", async () => {
      await queueNotification();
      const batch = await take();
      if (batch == null || "busyForSeconds" in batch) throw new Error("expected a bundle");
      await notificationsRepo.withSystemData((ctx) =>
        notificationsRepo.markEmailBatchSendingForJob(ctx, batch),
      );
      await expireLease();
      const gaveUp = vi.spyOn(console, "error").mockImplementation(() => {});
      const reported = vi.spyOn(sentry, "reportError");

      expect(await runEmailJob({ userId: alice.id })).toEqual({ queued: 0, mailed: 0, dropped: 0 });
      expect(mailbox).toEqual([]);
      expect(await batches()).toMatchObject([{ status: "failed", reason: "send_interrupted" }]);
      expect(gaveUp.mock.calls.flat().join(" ")).toContain("send_interrupted");
      expect(reported).toHaveBeenCalledTimes(1);
      expect(String(reported.mock.calls[0]![0])).toContain("send_interrupted");
    });

    it("keeps the bundles from every request: the app role sees none and can write none", async () => {
      await queueNotification();
      await take();
      expect(await batches()).toHaveLength(1);
      const asAlice = <T>(run: Parameters<typeof withData<T>>[1]) =>
        withData({ id: alice.id, isStaff: true }, run);
      expect(await asAlice((ctx) => ctx.tx.execute(sql`SELECT 1 FROM notification_email_batches`))).toEqual([]);
      await expect(
        asAlice((ctx) =>
          ctx.tx.execute(sql`
            INSERT INTO notification_email_batches (user_id, notification_ids) VALUES (${alice.id}, '{}')`),
        ),
      ).rejects.toThrow();
    });

    it("leaves a bundle another run holds alone, and comes back for it", async () => {
      await queueNotification();
      const held = await take();
      if (held == null || "busyForSeconds" in held) throw new Error("expected a bundle");
      queue.clear();

      expect(await runEmailJob({ userId: alice.id })).toEqual({ queued: 0, mailed: 0, dropped: 0 });
      expect(mailbox).toEqual([]);
      // Back when the other run's hold is over, not before.
      expect(followUps()).toHaveLength(1);
      expect(followUps()[0]).toBeGreaterThan(55);
      expect(followUps()[0]).toBeLessThanOrEqual(65);

      // And the run that lost its hold cannot send: the other one took the bundle.
      await expireLease();
      await take();
      expect(
        await notificationsRepo.withSystemData((ctx) =>
          notificationsRepo.markEmailBatchSendingForJob(ctx, held),
        ),
      ).toBe(false);
    });
  });

  it("is a no-op for a user with an empty queue", async () => {
    expect(await runEmailJob({ userId: bob.id })).toEqual({
      queued: 0,
      mailed: 0,
      dropped: 0,
    });
  });

  /**
   * OSO-445 — "I am not a number I am a free man!"
   *
   * The excerpt is the RAW body, and `@[42]` is the only form a mention is
   * stored in, so every mail about a post naming somebody read `@[181]`. The
   * app never showed it because the app reads `body_html`.
   *
   * Asserted on BOTH parts: the plain-text alternative is what a phone's
   * preview line shows, and it was built from the same string.
   */
  it("names the people a mention points at, in both the text and the HTML part", async () => {
    const rows = await admin<{ id: number }[]>`
      INSERT INTO notifications (user_id, notification_type, actor_id, group_id, read, data)
      VALUES (${alice.id}, ${NOTIFICATION_TYPES.reply}, ${bob.id}, ${group.id}, false,
              ${JSON.stringify({
                display_name: "Bo",
                excerpt: `Enig, @[${alice.id}] — og hvad siger @[${bob.id}]?`,
              })}::jsonb)
      RETURNING id`;
    await queueEmail(Number(rows[0]!.id));

    await runEmailJob({ userId: alice.id });

    const mail = mailbox[0]!;
    for (const part of [mail.text, mail.html]) {
      expect(part).toContain("@Ada");
      expect(part).toContain("@Bo");
      expect(part).not.toContain("@[");
    }
  });

  /**
   * A mention of an account that no longer exists stays literal, because that
   * is what the POST says: `renderMarkdown` linkifies only a mention it was
   * handed a user for, so the page shows `@[…]` too. An email that invented a
   * name would be saying something the post does not.
   */
  it("leaves a mention of a deleted account exactly as the post body renders it", async () => {
    const rows = await admin<{ id: number }[]>`
      INSERT INTO notifications (user_id, notification_type, actor_id, group_id, read, data)
      VALUES (${alice.id}, ${NOTIFICATION_TYPES.reply}, ${bob.id}, ${group.id}, false,
              ${JSON.stringify({ display_name: "Bo", excerpt: "Hej @[2147483000]" })}::jsonb)
      RETURNING id`;
    await queueEmail(Number(rows[0]!.id));

    await runEmailJob({ userId: alice.id });

    expect(mailbox[0]!.text).toContain("@[2147483000]");
  });
});

// The daily digest

describe("daily digest", () => {
  beforeEach(async () => {
    await admin`DELETE FROM posts`;
    await admin`DELETE FROM events`;
  });

  /** An event in `group`, with `created_at` and `starts_at` said in minutes. */
  async function seedDigestEvent(opts: {
    title: string;
    startsInMinutes: number;
    createdMinutesAgo?: number;
    location?: string;
  }): Promise<number> {
    const rows = await admin<{ id: number }[]>`
      WITH e AS (
        INSERT INTO events (author_id, title, starts_at, created_at, location)
        VALUES (${bob.id}, ${opts.title},
                now() + (${opts.startsInMinutes} || ' minutes')::interval,
                now() - (${opts.createdMinutesAgo ?? 0} || ' minutes')::interval,
                ${opts.location ?? null})
        RETURNING id
      )
      INSERT INTO event_groups (event_id, group_id)
      SELECT e.id, ${group.id} FROM e
      RETURNING event_id AS id`;
    return Number(rows[0]!.id);
  }

  /**
   * OSO-391 made `eventCreated` opt-in on push AND e-mail, on the premise
   * that the digest would still carry it. It did not: the `created` bucket
   * was asked for with `since = now`, so it was always empty, and the mail
   * had no section to render it in anyway.
   */
  it("names an event created since the member last looked, however far off it is", async () => {
    await seedDigestEvent({ title: "Sommerfest i haven", startsInMinutes: 30 * 24 * 60 });

    expect(await runDigestForUser(alice.id, new Date())).toBe(true);

    const mail = mailbox.find((m) => m.to === alice.email)!;
    expect(mail.text).toContain("Nye begivenheder");
    expect(mail.text).toContain("Sommerfest i haven");
    // Thirty days out is well past the 14-day "Kommende" window, which is
    // exactly the case that reached nobody.
    expect(mail.text).not.toContain("Kommende begivenheder");
  });

  /**
   * The section is the only mail a new event produces, so "there is a
   * Sommerfest" without a date is the whole of what the member is told.
   */
  it("says when a listed event starts, and where", async () => {
    await seedDigestEvent({
      title: "Sommerfest i haven",
      startsInMinutes: 30 * 24 * 60,
      location: "Gården",
    });

    await runDigestForUser(alice.id, new Date());

    const mail = mailbox.find((m) => m.to === alice.email)!;
    // THE RULE IS UNCHANGED, THE WORDING IS NOT (OSO-451). It was
    // `danishDateTime` in the body; every row of this mail now carries its
    // date beside the title, in the recipient's own zone, through the same
    // `digestTime` the post and comment cards use. Thirty days out, so it is
    // an absolute date rather than "i dag".
    expect(mail.text).toMatch(/Sommerfest i haven · \d+\. \S+ kl\. \d\d\.\d\d/);
    expect(mail.text).toContain("Gården");
  });

  it("lists a new event that is also imminent once, not twice", async () => {
    await seedDigestEvent({ title: "Fællesspisning", startsInMinutes: 3 * 24 * 60 });

    await runDigestForUser(alice.id, new Date());

    const mail = mailbox.find((m) => m.to === alice.email)!;
    expect(mail.text).toContain("Nye begivenheder");
    expect(mail.text).not.toContain("Kommende begivenheder");
    expect(mail.text.match(/Fællesspisning/g)).toHaveLength(1);
    // …and the heading agrees: one thing happened, not two.
    expect(mail.subject).toBe("Der er sket én ting i dine grupper");
  });

  it("leaves out an event the member muted (OSO-1228)", async () => {
    const muted = await seedDigestEvent({ title: "Stille fest", startsInMinutes: 3 * 24 * 60 });
    const coming = await seedDigestEvent({
      title: "Stille møde",
      startsInMinutes: 5 * 24 * 60,
      createdMinutesAgo: 5 * 24 * 60,
    });
    for (const id of [muted, coming]) {
      await admin`INSERT INTO event_mutes (event_id, user_id) VALUES (${id}, ${alice.id})`;
    }
    await createPost({ groupId: group.id, authorId: bob.id, bodyRaw: "Husk kaffen" });

    expect(await runDigestForUser(alice.id, new Date())).toBe(true);

    const mail = mailbox.find((m) => m.to === alice.email)!;
    expect(mail.text).not.toContain("Stille fest");
    expect(mail.text).not.toContain("Stille møde");
  });

  it("does not announce an event that has already happened as new", async () => {
    // Entered into the calendar this morning, but it was last night. `created`
    // is about when the ROW appeared, so without a `starts_at` bound this is
    // announced under "Nye begivenheder" — a section of things to go to.
    await seedDigestEvent({ title: "Mødet i går aftes", startsInMinutes: -12 * 60 });

    expect(await runDigestForUser(alice.id, new Date())).toBe(false);
    expect(mailbox).toEqual([]);
  });

  it("keeps an event that has already started out of the upcoming section", async () => {
    // The lower bound of `upcoming` is `now`, not the digest's `since` — pass
    // `since` for both and yesterday evening's event is filed under
    // "Kommende". Created before `since`, so it is not new either.
    await seedDigestEvent({
      title: "Overstået møde",
      startsInMinutes: -120,
      createdMinutesAgo: 5 * 24 * 60,
    });

    expect(await runDigestForUser(alice.id, new Date())).toBe(false);
    expect(mailbox).toEqual([]);
  });

  it("still names an event the member is not new to but that is coming up", async () => {
    await seedDigestEvent({
      title: "Generalforsamling",
      startsInMinutes: 5 * 24 * 60,
      createdMinutesAgo: 5 * 24 * 60,
    });
    await createPost({ groupId: group.id, authorId: bob.id, bodyRaw: "Husk kaffen" });

    expect(await runDigestForUser(alice.id, new Date())).toBe(true);

    const mail = mailbox.find((m) => m.to === alice.email)!;
    expect(mail.text).toContain("Kommende begivenheder");
    expect(mail.text).toContain("Generalforsamling");
    expect(mail.text).not.toContain("Nye begivenheder");
    // The post happened; the general assembly is only coming up.
    expect(mail.subject).toBe("Der er sket én ting i dine grupper");
  });

  it("sends no digest when the only thing to list is an upcoming event", async () => {
    // Listed every morning for two weeks — mailing it on its own sent a
    // member of any group with something in the calendar a daily digest of
    // nothing new.
    await seedDigestEvent({
      title: "Generalforsamling",
      startsInMinutes: 5 * 24 * 60,
      createdMinutesAgo: 5 * 24 * 60,
    });

    expect(await runDigestForUser(alice.id, new Date())).toBe(false);
    expect(mailbox).toEqual([]);
  });

  it("mails the members who chose this hour, and nobody who never chose (opt-in, drizzle/0191)", async () => {
    const now = new Date();
    const atEight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 8, 0, 0));
    // Never saved a preference: no row, so the default, which is off.
    const rowless = await createUser({ name: "Uden indstillinger" });
    await createMembership(rowless.id, group.id);
    await createPost({
      groupId: group.id,
      authorId: bob.id,
      bodyRaw: "Har nogen en havetrillebør jeg må låne?",
    });

    expect((await runDigestJob(atEight)).mailed).toBe(0);
    expect(mailbox.some((m) => m.to === rowless.email || m.to === alice.email)).toBe(false);

    // Alice switches it on, at 08 in UTC (pinned: atEight is 08:00 UTC).
    await admin`
      INSERT INTO notification_preferences (user_id, daily_digest, digest_hour, timezone)
      VALUES (${alice.id}, true, 8, 'UTC')
      ON CONFLICT (user_id) DO UPDATE SET daily_digest = true, digest_hour = 8, timezone = 'UTC'`;
    const result = await runDigestJob(atEight);
    expect(result.hour).toBe(8);
    expect(result.mailed).toBeGreaterThan(0);
    expect(mailbox.some((m) => m.to === alice.email)).toBe(true);
    expect(mailbox.some((m) => m.to === rowless.email)).toBe(false);
  });

  /**
   * THE BOT'S DAILY BOUNCE. A group's bot is `active = true` (deliberately —
   * see `modules/bots/lifecycle.ts`) and never opens a settings page, so it
   * had no preferences row and landed squarely in the implicit population:
   * one digest a day to `bot-{groupId}@bots.theta.invalid`, one
   * `421 4.4.0 Unable to lookup DNS` back, for as long as the bot existed.
   */
  it("never selects a group's bot for the hourly sweep", async () => {
    const bot = await createUser({ name: "Digest-bot", isBot: true });
    await createMembership(bot.id, group.id);
    await createPost({
      groupId: group.id,
      authorId: bob.id,
      bodyRaw: "Nogen der har en stige?",
    });

    const now = new Date();
    const atEight = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 8, 0, 0),
    );

    /** The sweep's own question: who is due this hour? */
    const due = (defaults: boolean) =>
      notificationsRepo.withSystemData((ctx) =>
        notificationsRepo.usersDueForDigestForJob(ctx, {
          now: atEight,
          defaultHourNow: defaults ? 8 : -1,
          defaultHour: 8,
          defaultDigestOn: defaults,
          fallbackZone: "Europe/Copenhagen",
        }),
      );

    // THE IMPLICIT POPULATION — no preferences row, inherits the defaults.
    // Alice is in it and the bot, which is equally rowless, is not.
    const implicit = await due(true);
    expect(implicit).toContain(alice.id);
    expect(implicit).not.toContain(bot.id);

    /**
     * AND THE EXPLICIT ONE. A bot should never acquire a preferences row —
     * but the hourly sweep is not the query to find out that it did. (The row
     * may already exist: `markDigestSentForJob` upserts `last_digest_at` onto
     * this table, so a digest that DID go out writes one.)
     *
     * `timezone` IS PINNED TO UTC, and the whole arm is worthless without it.
     * The column defaults to `Europe/Copenhagen`, the sweep reads the hour in
     * the ROW'S zone, and `atEight` is 08:00 UTC — which is hour 10 in
     * Copenhagen in September. A row written with `digest_hour = 8` is then
     * excluded because 10 ≠ 8, and the test passes with the `is_bot` join
     * deleted. BOB IS THE CONTROL: same row, same hour, not a bot, and he has
     * to come back or this arm is asserting nothing again.
     */
    for (const id of [bot.id, bob.id, alice.id]) {
      await admin`
        INSERT INTO notification_preferences (user_id, daily_digest, digest_hour, timezone)
        VALUES (${id}, true, 8, 'UTC')
        ON CONFLICT (user_id)
        DO UPDATE SET daily_digest = true, digest_hour = 8, timezone = 'UTC'`;
    }
    const explicit = await due(false);
    expect(explicit).toContain(bob.id);
    expect(explicit).not.toContain(bot.id);

    // And the sweep still runs for the humans who opted in.
    const result = await runDigestJob(atEight);
    expect(result.mailed).toBeGreaterThan(0);
    expect(mailbox.some((m) => m.to === alice.email)).toBe(true);
    expect(mailbox.some((m) => m.to.endsWith(".invalid"))).toBe(false);
  });

  it("does not mail twice inside the dedup window", async () => {
    await createPost({ groupId: group.id, authorId: bob.id, bodyRaw: "Hej alle" });
    const now = new Date();

    expect(await runDigestForUser(alice.id, now)).toBe(true);
    mailbox.length = 0;
    // A deploy or a retry fires the hourly sweep again minutes later.
    expect(await runDigestForUser(alice.id, new Date(now.getTime() + 60_000))).toBe(false);
    expect(mailbox).toEqual([]);
  });

  it("sends nothing when nothing happened", async () => {
    expect(await runDigestForUser(alice.id, new Date())).toBe(false);
    expect(mailbox).toEqual([]);
  });

  /** OSO-445, on the other mail path: the digest excerpts the raw body too. */
  it("names the people a mention points at", async () => {
    await createPost({
      groupId: group.id,
      authorId: bob.id,
      bodyRaw: `Godt forslag @[${alice.id}]`,
    });

    expect(await runDigestForUser(alice.id, new Date())).toBe(true);
    const mail = mailbox.find((m) => m.to === alice.email)!;
    for (const part of [mail.text, mail.html]) {
      expect(part).toContain("@Ada");
      expect(part).not.toContain("@[");
    }
  });

  it("leaves out a muted group", async () => {
    await admin`
      INSERT INTO group_notification_overrides (user_id, group_id, muted)
      VALUES (${alice.id}, ${group.id}, true)`;
    await createPost({ groupId: group.id, authorId: bob.id, bodyRaw: "Muted indhold" });

    expect(await runDigestForUser(alice.id, new Date())).toBe(false);
  });

  it("leaves out a group ticked out of the digest specifically", async () => {
    // OSO-395: independent of push and email. The case it exists for is the
    // reverse of muting — but from the digest's side it looks the same.
    await admin`
      INSERT INTO group_notification_overrides (user_id, group_id, digest_override)
      VALUES (${alice.id}, ${group.id}, false)`;
    await createPost({ groupId: group.id, authorId: bob.id, bodyRaw: "Ikke i opsummeringen" });

    expect(await runDigestForUser(alice.id, new Date())).toBe(false);
  });

  it("keeps a muted group out even when the digest is ticked ON", async () => {
    await admin`
      INSERT INTO group_notification_overrides
        (user_id, group_id, muted, digest_override)
      VALUES (${alice.id}, ${group.id}, true, true)`;
    await createPost({ groupId: group.id, authorId: bob.id, bodyRaw: "Lydløs vinder" });

    expect(await runDigestForUser(alice.id, new Date())).toBe(false);
  });

  it("keeps a group with no digest opinion in", async () => {
    // `null` is inherit, and the account-wide default is on — so an override
    // row that says nothing about the digest must not remove the group.
    await admin`
      INSERT INTO group_notification_overrides (user_id, group_id, posts_override)
      VALUES (${alice.id}, ${group.id}, true)`;
    await createPost({ groupId: group.id, authorId: bob.id, bodyRaw: "Stadig med" });

    expect(await runDigestForUser(alice.id, new Date())).toBe(true);
  });

  it("never includes a group the member cannot see", async () => {
    // The digest is assembled by a process with no user in front of it, which
    // makes it the easiest place in the system to leak a private group. It runs
    // as the member, so the same predicate applies as in the app.
    const secret = await createGroup({ privacyLevel: "secret_group", name: "Hemmelig" });
    await createMembership(bob.id, secret.id, { status: "active" });
    await createPost({ groupId: secret.id, authorId: bob.id, bodyRaw: "Hemmelig plan" });

    await runDigestForUser(alice.id, new Date());

    expect(mailbox.some((m) => m.html.includes("Hemmelig plan"))).toBe(false);
    expect(mailbox.some((m) => m.text.includes("Hemmelig plan"))).toBe(false);
  });

  it("never includes the member's own posts", async () => {
    await createPost({ groupId: group.id, authorId: alice.id, bodyRaw: "Mit eget opslag" });
    expect(await runDigestForUser(alice.id, new Date())).toBe(false);
  });

  it("shows the body, never a title", async () => {
    await createPost({
      groupId: group.id,
      authorId: bob.id,
      bodyRaw: "**Kom** til fællesspisning på torsdag",
    });

    await runDigestForUser(alice.id, new Date());

    const mail = mailbox.find((m) => m.to === alice.email);
    expect(mail!.text).toContain("Kom til fællesspisning på torsdag");
    // The group is the heading now, so the card is just who and what (OSO-451).
    expect(mail!.text).toContain("Nabohaven");
    expect(mail!.text).toContain("- Bo skrev · ");
    expect(mail!.text).not.toContain("Bo skrev i Nabohaven");
  });
});

/**
 * The digest groups by post — OSO-451.
 *
 * "New comments and new posts should be grouped by post in the email digest,
 * with the post text muted if the post is old but the comment is new." The
 * two flat sections it replaced meant a comment arrived as "Vibeke kommenterede
 * i Læsekredsen / Vi ses torsdag", with nothing anywhere in the mail saying what it was a
 * comment ON.
 *
 * These drive the ASSEMBLY — two database reads into clusters, buckets and
 * ordering. The rendering of an already-assembled cluster is `test/mail.test.ts`.
 */
describe("digest clustering", () => {
  beforeEach(async () => {
    await admin`DELETE FROM posts`;
    await admin`DELETE FROM events`;
  });

  /** A post written before the digest window — the "old post" of the issue. */
  async function olderPost(bodyRaw: string): Promise<number> {
    const id = await createPost({ groupId: group.id, authorId: bob.id, bodyRaw });
    await admin`UPDATE posts SET created_at = now() - interval '3 days' WHERE id = ${id}`;
    return id;
  }

  function digestFor(): OutgoingEmail {
    const mail = mailbox.find((m) => m.to === alice.email);
    if (!mail) throw new Error("no digest was sent");
    return mail;
  }

  /** Every post the mail links to, so a wrong id cannot hide behind a prefix. */
  function linkedPostIds(text: string): string[] {
    return [...new Set([...text.matchAll(/\/opslag\/(\d+)/g)].map((m) => m[1]!))];
  }

  /**
   * A private event with a discussion post filed under `group`, which the
   * event is then moved OUT of. The post keeps the denormalised `group_id`
   * the trigger demanded at write time; the event does not, so `eventVisible`
   * is now narrower than `groupVisible` of the post's own group — the exact
   * shape `postContainerVisible` exists for.
   */
  async function privateEventDiscussion(
    bodyRaw: string,
    movedTo: number | null,
  ): Promise<{ eventId: number; postId: number }> {
    const rows = await admin<{ id: number }[]>`
      INSERT INTO events (author_id, title, starts_at, is_private)
      VALUES (${bob.id}, 'Bestyrelsesmøde', now() + interval '5 days', true)
      RETURNING id`;
    const eventId = Number(rows[0]!.id);
    await admin`INSERT INTO event_groups (event_id, group_id) VALUES (${eventId}, ${group.id})`;

    const posted = await admin<{ id: number }[]>`
      INSERT INTO posts (container_type, container_id, group_id, author_id,
                         body_raw, body_html)
      VALUES ('event', ${eventId}, ${group.id}, ${bob.id}, ${bodyRaw},
              ${`<p>${bodyRaw}</p>`})
      RETURNING id`;

    if (movedTo != null) {
      await admin`INSERT INTO event_groups (event_id, group_id) VALUES (${eventId}, ${movedTo})`;
      await admin`DELETE FROM event_groups WHERE event_id = ${eventId} AND group_id = ${group.id}`;
    }
    return { eventId, postId: Number(posted[0]!.id) };
  }

  it("leaves out a post the member muted, and what is new under it (OSO-1640)", async () => {
    const muted = await olderPost("Stille tråd");
    const open = await olderPost("Åben tråd");
    await admin`INSERT INTO post_mutes (post_id, user_id) VALUES (${muted}, ${alice.id})`;
    const comment = await createPost({ groupId: group.id, authorId: bob.id, parentId: muted, bodyRaw: "Ny i stille" });
    await createPost({ groupId: group.id, authorId: bob.id, parentId: comment, bodyRaw: "Dybere i stille" });
    await createPost({ groupId: group.id, authorId: bob.id, parentId: open, bodyRaw: "Ny i åben" });

    expect(await runDigestForUser(alice.id, new Date())).toBe(true);
    const mail = digestFor();
    expect(mail.text).toContain("Ny i åben");
    expect(mail.text).not.toContain("stille");
    expect(mail.text).not.toContain("Stille tråd");
    expect(linkedPostIds(mail.text)).not.toContain(String(muted));
  });

  it("nests a new comment under the new post it is on", async () => {
    const root = await createPost({
      groupId: group.id,
      authorId: bob.id,
      bodyRaw: "Har nogen en trailer?",
    });
    await createPost({
      groupId: group.id,
      authorId: bob.id,
      parentId: root,
      bodyRaw: "Jeg har en du må låne",
    });

    expect(await runDigestForUser(alice.id, new Date())).toBe(true);
    const mail = digestFor();

    // The old flat headings are gone; the group name is the card's eyebrow.
    expect(mail.html).not.toContain("Nye kommentarer");
    expect(mail.html).not.toContain("Nye opslag");
    expect(mail.html).toContain(">Nabohaven</div>");

    // The comment is under the card's rule and the post is above it.
    const rule = mail.html.indexOf("border-top:1px solid");
    expect(rule).toBeGreaterThan(-1);
    expect(mail.html.indexOf("Har nogen en trailer?")).toBeLessThan(rule);
    expect(mail.html.indexOf("Jeg har en du må låne")).toBeGreaterThan(rule);

    // …and in plain text too, two spaces in.
    expect(mail.text).toContain("- Bo skrev · ");
    expect(mail.text).toContain("  - Bo kommenterede · ");
    // A comment links to the comment, not just to the post.
    expect(mail.text).toContain("#kommentar-");
  });

  /**
   * OSO-527. "Both the post and comment were new, but the layout makes it look
   * like it was only the comment." The counts are derived from the clusters
   * this mail already assembled — this asserts they survive the assembly, not
   * just the rendering (`test/mail.test.ts`).
   */
  it("says how many posts and comments the group got", async () => {
    const root = await createPost({
      groupId: group.id,
      authorId: bob.id,
      bodyRaw: "Har nogen en trailer?",
    });
    await createPost({
      groupId: group.id,
      authorId: bob.id,
      parentId: root,
      bodyRaw: "Jeg har en du må låne",
    });
    await createPost({ groupId: group.id, authorId: bob.id, bodyRaw: "Nogen der har en stige?" });

    expect(await runDigestForUser(alice.id, new Date())).toBe(true);
    const mail = digestFor();

    for (const part of [mail.html, mail.text]) {
      expect(part).toContain("2 nye opslag, 1 ny kommentar");
    }
  });

  it("quotes an OLD post as a muted strip above its new comments", async () => {
    const root = await olderPost("Vi har søgt puljen til fælles solceller, og jeg tænkte at vi skulle mødes");
    await createPost({
      groupId: group.id,
      authorId: bob.id,
      parentId: root,
      bodyRaw: "Vi ses torsdag!",
    });

    expect(await runDigestForUser(alice.id, new Date())).toBe(true);
    const mail = digestFor();

    // The strip names the author and quotes ~70 characters of the body it is
    // standing in for — never the post's title, which does not exist.
    expect(mail.text).toContain("Svar på: Bo · Vi har søgt puljen til fælles solceller");
    expect(mail.html).toContain("Nye kommentarer til Bos opslag");
    // The old post is context, not news: it is not a card, and it is not
    // counted among the things that happened.
    expect(mail.subject).toBe("Der er sket én ting i dine grupper");
  });

  it("falls back to \"{name}s opslag\" when the old post has no text to quote", async () => {
    // An image-only post — common, and the case the plugin's fallback existed
    // for (`digest_mailer.rb:178`).
    const root = await olderPost("");
    await createPost({ groupId: group.id, authorId: bob.id, parentId: root, bodyRaw: "Flot!" });

    await runDigestForUser(alice.id, new Date());
    expect(digestFor().text).toContain("Svar på: Bo · Bos opslag");
  });

  it("prints three comments and says how many it left out", async () => {
    const root = await createPost({
      groupId: group.id,
      authorId: bob.id,
      bodyRaw: "Hvem vil med til fællesspisning?",
    });
    for (let i = 1; i <= 5; i += 1) {
      await createPost({
        groupId: group.id,
        authorId: bob.id,
        parentId: root,
        bodyRaw: `Kommentar nummer ${i}`,
      });
    }

    await runDigestForUser(alice.id, new Date());
    const mail = digestFor();

    expect(mail.text).toContain("Kommentar nummer 1");
    expect(mail.text).toContain("Kommentar nummer 3");
    expect(mail.text).not.toContain("Kommentar nummer 4");
    // Not silent truncation: the tail is a link, in both parts.
    expect(mail.text).toContain("+ 2 kommentarer mere");
    expect(mail.html).toContain("+ 2 kommentarer mere");
  });

  /**
   * The split is not taken off the fetch window.
   *
   * `digestPostsFor` reads the newest 32 rows platform-wide, and `shown` /
   * `hidden` used to be derived from them: on a post with more new comments
   * than that, "the first three" were three from the MIDDLE of the
   * conversation and "+ N kommentarer mere" was short by everything the cap
   * had already dropped — the silent truncation OSO-451 claimed not to do.
   * `digestClusterCommentsFor` counts per root instead.
   */
  it("prints the chronologically first three however busy the post is", async () => {
    const root = await olderPost("Hvem vil med til fællesspisning?");
    for (let i = 1; i <= 40; i += 1) {
      const id = await createPost({
        groupId: group.id,
        authorId: bob.id,
        parentId: root,
        bodyRaw: `Kommentar ${i} af 40`,
      });
      // Explicit, so which 32 the discovery read picks is not a race between
      // two inserts inside the same microsecond.
      await admin`
        UPDATE posts
           SET created_at = now() - interval '1 hour' + (${i} * interval '1 minute')
         WHERE id = ${id}`;
    }

    await runDigestForUser(alice.id, new Date());
    const mail = digestFor();

    for (const i of [1, 2, 3]) expect(mail.text).toContain(`Kommentar ${i} af 40`);
    expect(mail.text).not.toContain("Kommentar 4 af 40");
    // 40 - 3, not 32 - 3.
    expect(mail.text).toContain("+ 37 kommentarer mere");
    expect(mail.html).toContain("+ 37 kommentarer mere");
  });

  /**
   * Depth 3, and the cluster key has to survive it.
   *
   * `coalesce(parent_id, id)` unrolls exactly two levels — bug F-5, see the
   * header on `src/data/thread.ts` — and the corpus really contains depth 3,
   * 4 and 5. It was harmless while `rootId` was interpolated into a URL and
   * nothing else. As the CLUSTER KEY it meant a reply to a comment either
   * formed a cluster of its own with no lead and no context, or drew a context
   * strip quoting THE COMMENT as though it were the post, addressed at
   * `/grupper/{slug}/opslag/{commentId}` for an id that is not a post.
   */
  it("clusters a reply-to-a-comment onto the post, not onto the comment", async () => {
    const root = await olderPost("Har nogen en trailer til weekenden?");
    const comment = await createPost({
      groupId: group.id,
      authorId: bob.id,
      parentId: root,
      bodyRaw: "Jeg har en du må låne",
    });
    await admin`UPDATE posts SET created_at = now() - interval '2 days' WHERE id = ${comment}`;
    const reply = await createPost({
      groupId: group.id,
      authorId: bob.id,
      parentId: comment,
      bodyRaw: "Perfekt, jeg henter den fredag",
    });

    expect(await runDigestForUser(alice.id, new Date())).toBe(true);
    const mail = digestFor();

    // The context strip quotes the POST, and never the comment in between.
    expect(mail.text).toContain("Svar på: Bo · Har nogen en trailer til weekenden?");
    expect(mail.text).not.toContain("Jeg har en du må låne");
    // One cluster, and every address in it is the root post's.
    expect(linkedPostIds(mail.text)).toEqual([String(root)]);
    expect(mail.text).toContain(`/opslag/${root}#kommentar-${reply}`);
    // The reply is the only new thing in the mail.
    expect(mail.subject).toBe("Der er sket én ting i dine grupper");
  });

  /**
   * A CLUSTER WITH NO ROOT IS NOT RENDERED. Deletes and hides do not cascade
   * to comments, so a live comment under a withdrawn post used to produce a
   * cluster with neither a lead card nor a context strip: the reported bug
   * verbatim, plus a quotation out of a thread `requireReadableThread` refuses
   * to serve anywhere else.
   */
  for (const [what, column] of [
    ["hidden", "hidden_at"],
    ["deleted", "deleted_at"],
  ] as const) {
    it(`drops the cluster when the post has been ${what}`, async () => {
      const root = await olderPost("Det oprindelige opslag");
      await createPost({
        groupId: group.id,
        authorId: bob.id,
        parentId: root,
        bodyRaw: "En helt ny kommentar",
      });
      await admin.unsafe(`UPDATE posts SET ${column} = now() WHERE id = ${root}`);

      expect(await runDigestForUser(alice.id, new Date())).toBe(false);
      expect(mailbox).toEqual([]);
    });
  }

  /**
   * THE CONTAINER PREDICATE IS NOT OPTIONAL — `postReadable`, not `groupVisible`
   *
   * `posts` holds `container_type = 'event'` rows carrying a denormalised
   * `group_id`, and `posts_all` is group-only underneath
   * (`USING app_can_see_group_content(group_id)`), so a digest read keyed on
   * the group alone mails an event discussion on the GROUP's terms rather than
   * the EVENT's — the leak `src/data/content.ts` describes in the same words.
   */
  it("keeps out an event discussion the event no longer admits", async () => {
    const elsewhere = await createGroup({ privacyLevel: "private_group", name: "Bestyrelsen" });
    await createMembership(bob.id, elsewhere.id, { status: "active" });
    await privateEventDiscussion("Vi drøfter opsigelsen af viceværten", elsewhere.id);

    // Alice is still an active member of the group the post is FILED under.
    expect(await runDigestForUser(alice.id, new Date())).toBe(false);
    expect(mailbox).toEqual([]);
  });

  it("keeps out the discussion of a deleted event", async () => {
    const { eventId } = await privateEventDiscussion("Referat fra sidste møde", null);
    await admin`UPDATE events SET deleted_at = now() WHERE id = ${eventId}`;

    expect(await runDigestForUser(alice.id, new Date())).toBe(false);
    expect(mailbox).toEqual([]);
  });

  it("buckets by group, newest group first, newest cluster first", async () => {
    await createMembership(bob.id, otherGroup.id, { status: "active" });

    // Nabohaven first: an OLD post that somebody has just replied to, which
    // has to outrank a newer post with no answer. Then a new post in Anden.
    const stale = await olderPost("Gammelt opslag om affaldssortering");
    await createPost({ groupId: group.id, authorId: bob.id, bodyRaw: "Nyt opslag i Nabohaven" });
    await createPost({ groupId: otherGroup.id, authorId: bob.id, bodyRaw: "Nyt opslag i Anden" });
    await createPost({
      groupId: group.id,
      authorId: bob.id,
      parentId: stale,
      bodyRaw: "Svar på det gamle opslag",
    });

    await runDigestForUser(alice.id, new Date());
    const { html } = digestFor();

    // Nabohaven's newest activity is the reply, which is newer than Anden's
    // post, so Nabohaven leads.
    expect(html.indexOf(">Nabohaven</div>")).toBeLessThan(html.indexOf(">Anden</div>"));
    // Inside Nabohaven, the freshly-answered old post outranks the new one.
    expect(html.indexOf("Gammelt opslag om affaldssortering")).toBeLessThan(
      html.indexOf("Nyt opslag i Nabohaven"),
    );
    // Every post is under its own group's heading, not pooled.
    expect(html.indexOf("Nyt opslag i Anden")).toBeGreaterThan(html.indexOf(">Anden</div>"));
  });

  it("names a mention inside a context strip", async () => {
    // OSO-445 reaches the one body no other row in the mail quotes.
    const root = await olderPost(`Skal vi ikke spørge @[${alice.id}] om det?`);
    await createPost({ groupId: group.id, authorId: bob.id, parentId: root, bodyRaw: "God idé" });

    await runDigestForUser(alice.id, new Date());
    const mail = digestFor();
    for (const part of [mail.text, mail.html]) {
      expect(part).toContain("@Ada");
      expect(part).not.toContain("@[");
    }
  });

  it("dates every row absolutely, never relatively", async () => {
    await createPost({ groupId: group.id, authorId: bob.id, bodyRaw: "Hej" });

    await runDigestForUser(alice.id, new Date());
    const mail = digestFor();

    // "for 3 timer siden" is true when the mail is SENT and false when it is
    // read, which is the whole argument for an absolute time.
    expect(mail.text).toMatch(/i dag kl\. \d\d\.\d\d/);
    expect(mail.text).not.toContain("siden");
  });

  /**
   * OSO-395 MEETS OSO-451: one exclusion list, three reads.
   *
   * `excludedGroupIds` is applied ONCE, to the read that discovers the
   * clusters — so the case that actually exercises it is a comment on an OLD
   * post, where the lead card comes back from `digestRootPostsFor` and the
   * comments from `digestClusterCommentsFor`, neither of which carries a
   * clause of its own. Both reasons to be left out are here, and a normal
   * group beside them so an empty mail cannot pass for a correct one.
   */
  it("keeps an excluded group's old thread out of the context strips too", async () => {
    const quiet = await createGroup({ privacyLevel: "private_group", name: "Lydløs" });
    await createMembership(alice.id, quiet.id, { status: "active" });
    await createMembership(bob.id, quiet.id, { status: "active" });
    // `buckets by group` above already joined him; memberships outlive a test.
    await admin`
      INSERT INTO memberships (user_id, group_id, status, role)
      VALUES (${bob.id}, ${otherGroup.id}, 'active', 'member')
      ON CONFLICT (user_id, group_id) DO NOTHING`;

    await admin`
      INSERT INTO group_notification_overrides (user_id, group_id, muted)
      VALUES (${alice.id}, ${quiet.id}, true)`;
    await admin`
      INSERT INTO group_notification_overrides (user_id, group_id, digest_override)
      VALUES (${alice.id}, ${otherGroup.id}, false)`;

    for (const [groupId, tag] of [
      [group.id, "Nabohaven"],
      [otherGroup.id, "Fravalgt"],
      [quiet.id, "Lydloes"],
    ] as const) {
      const root = await createPost({
        groupId,
        authorId: bob.id,
        bodyRaw: `Gammelt opslag ${tag}`,
      });
      await admin`UPDATE posts SET created_at = now() - interval '3 days' WHERE id = ${root}`;
      await createPost({
        groupId,
        authorId: bob.id,
        parentId: root,
        bodyRaw: `Nyt svar ${tag}`,
      });
    }

    expect(await runDigestForUser(alice.id, new Date())).toBe(true);
    const { html } = digestFor();

    // The group that said nothing still clusters: context strip and comment.
    expect(html).toContain(">Nabohaven</div>");
    expect(html).toContain("Gammelt opslag Nabohaven");
    expect(html).toContain("Nyt svar Nabohaven");

    // Neither excluded group contributes a heading, a root or a comment.
    expect(html).not.toContain(">Anden</div>");
    expect(html).not.toContain(">Lydløs</div>");
    for (const tag of ["Fravalgt", "Lydloes"]) {
      expect(html).not.toContain(`Gammelt opslag ${tag}`);
      expect(html).not.toContain(`Nyt svar ${tag}`);
    }
  });

  /**
   * OSO-1130: the cards. A picture goes in the mail only when it is public
   * tier, because a private group's upload URL is signed for an hour or two.
   * Faces always go in (avatars are public), but never an anonymous author's.
   */
  describe("cards", () => {
    let open: SeededGroup;
    beforeAll(async () => {
      open = await createGroup({ privacyLevel: "public_group", name: "Dagens fugl" });
      await createMembership(alice.id, open.id, { status: "active" });
      await createMembership(bob.id, open.id, { status: "active" });
    });

    it("shows a public post's first picture unsigned, and counts the rest", async () => {
      const post = await createPost({ groupId: open.id, authorId: bob.id, bodyRaw: "Gåsegrib over Skagen" });
      const first = await createUpload();
      await attachUpload(post, first, 0);
      await attachUpload(post, await createUpload(), 1);
      await attachUpload(post, await createUpload(), 2, "video");
      await admin`INSERT INTO reactions (post_id, user_id, emoji) VALUES (${post}, ${alice.id}, '❤️')`;
      await createPost({ groupId: open.id, authorId: bob.id, parentId: post, bodyRaw: "Flot!" });
      // What `refreshThreadCounters` stores on a real write; the factory does not.
      await admin`UPDATE posts SET reply_count = 1 WHERE id = ${post}`;

      expect(await runDigestForUser(alice.id, new Date())).toBe(true);
      const { html } = digestFor();
      // `grid` is the `card` variant; public tier means no `?exp=&sig=`.
      expect(html).toContain(`/api/v1/media/${first}/card" width="558" height="419"`);
      expect(html).not.toContain(`/api/v1/media/${first}/card?`);
      expect(html).toContain("+1 billede mere");
      // A video is counted, and not mistaken for a third picture.
      expect(html).toContain("1 video");
      expect(html).toContain("❤️ 1");
      expect(html).toContain("1 kommentar");
      // Bo has no photo: his face is the letter avatar the app draws.
      expect(html).toContain("/api/v1/media/letter-avatars/B/");
    });

    it("never links a private group's picture, and says how many there are", async () => {
      const post = await createPost({ groupId: group.id, authorId: bob.id, bodyRaw: "Hemmelig fugl" });
      const upload = await createUpload();
      await attachUpload(post, upload, 0);
      await attachUpload(post, await createUpload(), 1);

      expect(await runDigestForUser(alice.id, new Date())).toBe(true);
      const { html } = digestFor();
      expect(html).not.toContain(`/api/v1/media/${upload}/`);
      expect(html).toContain("2 billeder");
    });

    it("gives an anonymous post the letter of \"Anonym\", never its author's photo", async () => {
      const photo = await createUpload();
      await admin`UPDATE users SET avatar_upload_id = ${photo} WHERE id = ${bob.id}`;
      try {
        const post = await createPost({ groupId: open.id, authorId: bob.id, bodyRaw: "Hvem er jeg?" });
        await admin`UPDATE posts SET is_anonymous = true WHERE id = ${post}`;
        await createPost({ groupId: open.id, authorId: bob.id, bodyRaw: "Og her er jeg" });

        expect(await runDigestForUser(alice.id, new Date())).toBe(true);
        const { html } = digestFor();
        // The signed card is Bo's own post, with his photo; the anonymous one
        // has the letter A and nothing that leads back to him.
        expect(html.match(new RegExp(`/api/v1/media/${photo}/`, "g"))).toHaveLength(1);
        expect(html).toContain("/api/v1/media/letter-avatars/A/");
      } finally {
        await admin`UPDATE users SET avatar_upload_id = NULL WHERE id = ${bob.id}`;
      }
    });
  });
});

describe("event reminders", () => {
  // No test here inherits another's events: one left unreminded would be due again.
  beforeEach(async () => {
    await admin`UPDATE events SET deleted_at = now() WHERE deleted_at IS NULL`;
  });

  /**
   * The event, its group and its RSVP in ONE statement. Three separate inserts
   * left a window in which the job could see the event but not yet its group,
   * and the reminder would then carry no group name — a flake in the test and a
   * real (if narrow) race in production.
   */
  async function seedEvent(startsInMinutes: number): Promise<number> {
    const rows = await admin<{ id: number }[]>`
      WITH e AS (
        INSERT INTO events (author_id, title, starts_at)
        VALUES (${bob.id}, 'Fællesspisning',
                now() + (${startsInMinutes} || ' minutes')::interval)
        RETURNING id
      ), linked AS (
        INSERT INTO event_groups (event_id, group_id)
        SELECT e.id, ${group.id} FROM e
      )
      INSERT INTO event_rsvps (event_id, user_id, status)
      SELECT e.id, ${alice.id}, 'going' FROM e
      RETURNING event_id AS id`;
    return Number(rows[0]!.id);
  }

  /**
   * THE IDS MUST NOT LINE UP, and for most of this suite's life they did.
   * `dueEventRemindersForJob` correlated its subqueries on a bare `"id"` —
   * see the note on `EVENTS_ID` in `src/data/notifications.ts` — so
   * `event_rsvps.id = event_rsvps.event_id` was doing the work, and the job
   * reminded everybody as long as the event was the first row in the table.
   * Burning the sequences first is what makes this test about the job.
   */
  async function desynchroniseEventIds(): Promise<void> {
    const rows = await admin<{ id: number }[]>`
      INSERT INTO events (author_id, title, starts_at)
      VALUES (${bob.id}, 'Sekvensbrænder', now() + interval '400 days')
      RETURNING id`;
    await admin`DELETE FROM events WHERE id = ${rows[0]!.id}`;
  }

  it("reminds everyone who is going, once", async () => {
    await desynchroniseEventIds();
    const eventId = await seedEvent(30);


    const first = await runEventReminderJob();
    expect(first.events).toBe(1);
    expect(first.notified).toBe(1);

    const rows = await admin<{ notification_type: number; data: Record<string, unknown> }[]>`
      SELECT notification_type, data FROM notifications WHERE user_id = ${alice.id}`;
    expect(rows).toHaveLength(1);
    expect(Number(rows[0]!.notification_type)).toBe(NOTIFICATION_TYPES.eventReminder);
    expect(rows[0]!.data).toMatchObject({ event_id: eventId, group: "Nabohaven" });

    // The sweep runs every 15 minutes, so the event is inside the window four
    // times over. `reminded_at` is what makes that one reminder.
    const second = await runEventReminderJob();
    expect(second.events).toBe(0);
    expect(second.notified).toBe(0);
  });

  /**
   * OSO-1616 #13. The failure is real and in the database: a trigger refuses
   * the SECOND reminder row of a transaction, so the first attendee's row is
   * already written when it fails.
   */
  it("a failure between the marker and the notifications leaves neither, and the next run reminds once", async () => {
    const failing = await seedEvent(30);
    await admin`INSERT INTO event_rsvps (event_id, user_id, status) VALUES (${failing}, ${bob.id}, 'going')`;
    // Starts later, so it is handled after the one that fails.
    const healthy = await seedEvent(40);
    const remindedAt = async (id: number) =>
      (await admin<{ reminded_at: Date | null }[]>`SELECT reminded_at FROM events WHERE id = ${id}`)[0]!
        .reminded_at;
    const reminders = () =>
      admin<{ user_id: number; event_id: number }[]>`
        SELECT user_id, (data->>'event_id')::bigint AS event_id FROM notifications
         WHERE notification_type = ${NOTIFICATION_TYPES.eventReminder}
         ORDER BY user_id, event_id`.then((rows) =>
        rows.map((r) => ({ userId: Number(r.user_id), eventId: Number(r.event_id) })),
      );

    await admin.unsafe(`
      CREATE OR REPLACE FUNCTION refuse_second_reminder() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF (SELECT count(*) FROM notifications
             WHERE notification_type = ${NOTIFICATION_TYPES.eventReminder}
               AND data->>'event_id' = NEW.data->>'event_id') >= 1 THEN
          RAISE EXCEPTION 'injected: second reminder refused';
        END IF;
        RETURN NEW;
      END $$;
      DROP TRIGGER IF EXISTS refuse_second_reminder ON notifications;
      CREATE TRIGGER refuse_second_reminder BEFORE INSERT ON notifications
        FOR EACH ROW EXECUTE FUNCTION refuse_second_reminder();`);
    try {
      await expect(runEventReminderJob()).rejects.toThrow();
    } finally {
      await admin.unsafe(`
        DROP TRIGGER IF EXISTS refuse_second_reminder ON notifications;
        DROP FUNCTION IF EXISTS refuse_second_reminder();`);
    }

    // Neither the marker nor the first attendee's row survived...
    expect(await remindedAt(failing)).toBeNull();
    // ...and the event after it was not held up.
    expect(await remindedAt(healthy)).not.toBeNull();
    expect(await reminders()).toEqual([{ userId: alice.id, eventId: healthy }]);
    expect(queue.for(QUEUES.push)).toHaveLength(1);

    const next = await runEventReminderJob();
    expect(next).toEqual({ events: 1, notified: 2 });
    const want = [
      { userId: alice.id, eventId: failing },
      { userId: alice.id, eventId: healthy },
      { userId: bob.id, eventId: failing },
    ].sort((a, b) => a.userId - b.userId || a.eventId - b.eventId);
    expect(await reminders()).toEqual(want);
    expect((await runEventReminderJob()).events).toBe(0);
    expect(await reminders()).toEqual(want);
  });

  /**
   * BETWEEN THE RUN'S READ OF WHAT IS DUE AND ITS CLAIM OF `later`. A run
   * handles its events in order of start, so a trigger on the claim of the
   * event before it runs `statement` at exactly that point, and commits it
   * with that claim.
   */
  async function beforeClaimOf<T>(
    earlier: number,
    statement: string,
    run: () => Promise<T>,
  ): Promise<T> {
    await admin.unsafe(`
      CREATE OR REPLACE FUNCTION between_read_and_claim() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.id = ${earlier} AND OLD.reminded_at IS NULL AND NEW.reminded_at IS NOT NULL THEN
          ${statement};
        END IF;
        RETURN NEW;
      END $$;
      DROP TRIGGER IF EXISTS between_read_and_claim ON events;
      CREATE TRIGGER between_read_and_claim BEFORE UPDATE ON events
        FOR EACH ROW EXECUTE FUNCTION between_read_and_claim();`);
    try {
      return await run();
    } finally {
      await admin.unsafe(`
        DROP TRIGGER IF EXISTS between_read_and_claim ON events;
        DROP FUNCTION IF EXISTS between_read_and_claim();`);
    }
  }

  const remindedUsers = async (eventId: number) =>
    (
      await admin<{ user_id: number }[]>`
        SELECT user_id FROM notifications
         WHERE notification_type = ${NOTIFICATION_TYPES.eventReminder}
           AND data->>'event_id' = ${String(eventId)}
         ORDER BY user_id`
    ).map((r) => Number(r.user_id));

  for (const [what, change] of [
    ["cancelled", (id: number) => `UPDATE events SET cancelled_at = now() WHERE id = ${id}`],
    ["deleted", (id: number) => `UPDATE events SET deleted_at = now() WHERE id = ${id}`],
    ["moved to next week", (id: number) => `UPDATE events SET starts_at = now() + interval '7 days' WHERE id = ${id}`],
  ] as const) {
    it(`an event ${what} while the run is working is not reminded, and is left unmarked`, async () => {
      const earlier = await seedEvent(20);
      const later = await seedEvent(40);

      const result = await beforeClaimOf(earlier, change(later), () => runEventReminderJob());

      expect(result).toEqual({ events: 1, notified: 1 });
      expect(await remindedUsers(later)).toEqual([]);
      const [row] = await admin<{ reminded_at: Date | null }[]>`
        SELECT reminded_at FROM events WHERE id = ${later}`;
      expect(row!.reminded_at).toBeNull();
    });
  }

  it("reminds whoever is going when the event is claimed, not when the run began", async () => {
    const earlier = await seedEvent(20);
    const later = await seedEvent(40);

    await beforeClaimOf(
      earlier,
      `UPDATE event_rsvps SET status = 'not_going' WHERE event_id = ${later} AND user_id = ${alice.id};
       INSERT INTO event_rsvps (event_id, user_id, status) VALUES (${later}, ${bob.id}, 'going');
       UPDATE events SET title = 'Fællesspisning i gården' WHERE id = ${later}`,
      () => runEventReminderJob(),
    );

    expect(await remindedUsers(later)).toEqual([bob.id]);
    const [row] = await admin<{ data: Record<string, unknown> }[]>`
      SELECT data FROM notifications WHERE user_id = ${bob.id}`;
    expect(row!.data).toMatchObject({ event_title: "Fællesspisning i gården" });
  });

  it("two runs at once remind once between them", async () => {
    await seedEvent(30);
    const runs = await Promise.all([runEventReminderJob(), runEventReminderJob()]);
    expect(runs.map((r) => r.notified).sort()).toEqual([0, 1]);
    const [row] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM notifications
       WHERE notification_type = ${NOTIFICATION_TYPES.eventReminder}`;
    expect(row!.n).toBe(1);
  });

  it("leaves an event further out alone", async () => {
    await seedEvent(180);
    expect((await runEventReminderJob()).events).toBe(0);
  });
});

// Temporary bans

describe("temp-ban expiry", () => {
  it("restores a membership whose ban has run out, and only that one", async () => {
    const expired = await createUser();
    const stillBanned = await createUser();
    await admin`
      INSERT INTO memberships (user_id, group_id, status, joined_at, banned_until, ban_reason)
      VALUES (${expired.id}, ${group.id}, 'banned', now() - interval '30 days',
              now() - interval '1 hour', 'spam'),
             (${stillBanned.id}, ${group.id}, 'banned', now() - interval '30 days',
              now() + interval '1 day', 'spam')`;
    const permanent = await createUser();
    await admin`
      INSERT INTO memberships (user_id, group_id, status)
      VALUES (${permanent.id}, ${group.id}, 'banned')`;

    const result = await runExpireTempBansJob();

    expect(result.restored).toBe(1);
    expect(result.requeued).toBe(0);
    const rows = await admin<{ user_id: number; status: string; ban_reason: string | null }[]>`
      SELECT user_id, status, ban_reason FROM memberships
      WHERE user_id IN (${expired.id}, ${stillBanned.id}, ${permanent.id})
      ORDER BY user_id`;
    const byUser = new Map(rows.map((r) => [Number(r.user_id), r]));
    expect(byUser.get(expired.id)!.status).toBe("active");
    expect(byUser.get(expired.id)!.ban_reason).toBeNull();
    expect(byUser.get(stillBanned.id)!.status).toBe("banned");
    // A permanent ban has no end date and must never be swept up by this.
    expect(byUser.get(permanent.id)!.status).toBe("banned");
  });

  /**
   * OSO-558. `canBan` has no status precondition on purpose, so a moderator
   * can temp-ban an applicant — and the sweep used to hand them the membership
   * the queue had not given them.
   */
  it("sends somebody the group never admitted back to the queue, not into it", async () => {
    const applicant = await createUser();
    const invited = await createUser();
    const member = await createUser();
    const closed = await createGroup({ privacyLevel: "private_group" });
    await admin`UPDATE groups SET requires_approval = true WHERE id = ${closed.id}`;
    // `joined_at` is the admission: null for both of the first two, set for the
    // one who was actually let in.
    await admin`
      INSERT INTO memberships (user_id, group_id, status, joined_at, banned_until, ban_reason)
      VALUES (${applicant.id}, ${closed.id}, 'banned', NULL,
              now() - interval '1 hour', 'spam'),
             (${invited.id}, ${closed.id}, 'banned', NULL,
              now() - interval '1 hour', 'spam'),
             (${member.id}, ${closed.id}, 'banned', now() - interval '30 days',
              now() - interval '1 hour', 'spam')`;

    const result = await runExpireTempBansJob();

    expect(result.restored).toBe(1);
    expect(result.requeued).toBe(2);
    const rows = await admin<
      { user_id: number; status: string; joined_at: string | null; ban_reason: string | null }[]
    >`
      SELECT user_id, status, joined_at, ban_reason FROM memberships
      WHERE group_id = ${closed.id} ORDER BY user_id`;
    const byUser = new Map(rows.map((r) => [Number(r.user_id), r]));
    expect(byUser.get(applicant.id)!.status).toBe("pending");
    expect(byUser.get(invited.id)!.status).toBe("pending");
    // The member is back, with the date they actually joined untouched.
    expect(byUser.get(member.id)!.status).toBe("active");
    expect(byUser.get(member.id)!.joined_at).not.toBeNull();
    // The ban is over for all three either way.
    expect(rows.every((r) => r.ban_reason === null)).toBe(true);
  });

  /**
   * An open group has no queue to be admitted through — but the sweep is not
   * holding anybody's request, so it still does not write them in. They join
   * with one click whenever they want to.
   */
  it("does not admit a never-joined row into an open group either", async () => {
    const stranger = await createUser();
    const open = await createGroup({ privacyLevel: "public_group" });
    await admin`
      INSERT INTO memberships (user_id, group_id, status, joined_at, banned_until)
      VALUES (${stranger.id}, ${open.id}, 'banned', NULL, now() - interval '1 hour')`;

    const result = await runExpireTempBansJob();

    expect(result.requeued).toBe(1);
    const rows = await admin<{ status: string }[]>`
      SELECT status FROM memberships
      WHERE user_id = ${stranger.id} AND group_id = ${open.id}`;
    expect(rows[0]!.status).toBe("pending");
  });
});

// Monthly member snapshot

describe("member snapshot", () => {
  beforeEach(async () => {
    await admin`DELETE FROM group_stat_snapshots`;
  });

  it("records live membership, never the imported count (OSO-401)", async () => {
    // The `live` series is the number of people who are in the group in Theta.
    // It used to be `max(live, fb_member_count)`, which drew a flat line at the
    // imported figure under a label that said something else.
    const live = await createGroup({ privacyLevel: "public_group" });
    const imported = await createGroup({ privacyLevel: "public_group" });
    await createMembership(alice.id, live.id, { status: "active" });
    await createMembership(bob.id, live.id, { status: "active" });
    await createMembership(alice.id, imported.id, { status: "active" });
    await admin`UPDATE groups SET fb_member_count = 400 WHERE id = ${imported.id}`;
    const now = new Date("2026-07-14T03:30:00Z");

    const result = await runMemberSnapshotJob(now);

    expect(result.capturedOn).toBe("2026-07-01");
    const rows = await admin<{ group_id: number; members: number; source: string }[]>`
      SELECT group_id, members, source FROM group_stat_snapshots
      WHERE group_id IN (${live.id}, ${imported.id})`;
    const byGroup = new Map(rows.map((r) => [Number(r.group_id), r]));
    expect(byGroup.get(live.id)!.members).toBe(2);
    // The one live admin. The 400 belongs to the `import` series, not this one.
    expect(byGroup.get(imported.id)!.members).toBe(1);
    expect(byGroup.get(live.id)!.source).toBe("live");
  });

  it("skips a group nobody has joined, imported figure or not", async () => {
    const empty = await createGroup({ privacyLevel: "public_group" });
    await admin`UPDATE groups SET fb_member_count = 400 WHERE id = ${empty.id}`;

    await runMemberSnapshotJob(new Date("2026-07-14T03:30:00Z"));

    const rows = await admin<{ count: string }[]>`
      SELECT count(*) FROM group_stat_snapshots WHERE group_id = ${empty.id}`;
    expect(Number(rows[0]!.count)).toBe(0);
  });

  it("counts no group bot, and skips a group only its bot is in (OSO-886)", async () => {
    const withBot = await createGroup({ privacyLevel: "public_group" });
    const botOnly = await createGroup({ privacyLevel: "public_group" });
    const bot = await createUser({ isBot: true });
    await createMembership(alice.id, withBot.id, { status: "active" });
    await createMembership(bot.id, withBot.id, { status: "active" });
    await createMembership(bot.id, botOnly.id, { status: "active" });

    await runMemberSnapshotJob(new Date("2026-07-14T03:30:00Z"));

    const rows = await admin<{ group_id: number; members: number }[]>`
      SELECT group_id, members FROM group_stat_snapshots
      WHERE group_id IN (${withBot.id}, ${botOnly.id})`;
    expect(rows.map((r) => [Number(r.group_id), r.members])).toEqual([[withBot.id, 1]]);
  });

  it("is idempotent: running it twice updates rather than duplicates", async () => {
    const only = await createGroup({ privacyLevel: "public_group" });
    await createMembership(alice.id, only.id, { status: "active" });
    const now = new Date("2026-07-14T03:30:00Z");
    await runMemberSnapshotJob(now);
    await runMemberSnapshotJob(now);

    const rows = await admin<{ count: string }[]>`
      SELECT count(*) FROM group_stat_snapshots WHERE group_id = ${only.id}`;
    expect(Number(rows[0]!.count)).toBe(1);
  });
});

describe("broadcast fan-out", () => {
  it("posts once into every target sub-group, and a retry adds nothing", async () => {
    const parent = await createGroup({ privacyLevel: "public_group", name: "Paraply" });
    const childA = await createGroup({ privacyLevel: "public_group", parentId: parent.id });
    const childB = await createGroup({ privacyLevel: "public_group", parentId: parent.id });
    const outsider = await createGroup({ privacyLevel: "public_group" });

    const rows = await admin<{ id: number }[]>`
      INSERT INTO broadcasts (parent_group_id, author_id, body_raw, target_count)
      VALUES (${parent.id}, ${bob.id}, 'Husk **generalforsamling** på tirsdag', 2)
      RETURNING id`;
    const broadcastId = Number(rows[0]!.id);

    const first = await runBroadcastFanoutJob({
      broadcastId,
      // The outsider is not a sub-group of this parent and must be ignored.
      groupIds: [childA.id, childB.id, outsider.id],
    });
    expect(first.created).toBe(2);

    const posts = await admin<{ group_id: number; body_html: string }[]>`
      SELECT group_id, body_html FROM posts WHERE broadcast_id = ${broadcastId} ORDER BY group_id`;
    expect(posts.map((p) => Number(p.group_id))).toEqual(
      [childA.id, childB.id].sort((x, y) => x - y),
    );
    expect(posts[0]!.body_html).toContain("<strong>generalforsamling</strong>");

    // The partial unique index on (broadcast_id, group_id) is the whole
    // idempotency guarantee — the plugin needed a join table for this.
    const retry = await runBroadcastFanoutJob({
      broadcastId,
      groupIds: [childA.id, childB.id],
    });
    expect(retry.created).toBe(0);

    const [broadcast] = await admin<{ status: string }[]>`
      SELECT status FROM broadcasts WHERE id = ${broadcastId}`;
    expect(broadcast!.status).toBe("completed");
  });

  it("does nothing for a broadcast that is not there", async () => {
    expect(await runBroadcastFanoutJob({ broadcastId: 999_999, groupIds: [] })).toEqual({
      created: 0,
      skipped: 0,
      notified: 0,
    });
  });

  /**
   * F-7. This handler is the one the `theta.broadcast-fanout` queue is wired
   * to, and it had the same defect as the in-process dispatcher: no mention
   * map for the renderer, no `post_mentions` rows, no producer. Both go
   * through `modules/discovery/broadcast-fanout.ts` now, so this asserts the
   * shared half from the queue side; `test/discovery-groups.test.ts` asserts
   * it end to end over HTTP from the route side.
   */
  it("resolves mentions and notifies the members it names", async () => {
    const parent = await createGroup({ privacyLevel: "public_group", name: "Paraply2" });
    const childA = await createGroup({ privacyLevel: "public_group", parentId: parent.id });
    const childB = await createGroup({ privacyLevel: "public_group", parentId: parent.id });
    // alice is in ONE of the two sub-groups: a mention must not reach her in
    // the group she is not a member of (quirk NP6).
    await createMembership(alice.id, childA.id, { status: "active" });

    const rows = await admin<{ id: number }[]>`
      INSERT INTO broadcasts (parent_group_id, author_id, body_raw, target_count)
      VALUES (${parent.id}, ${bob.id}, ${`Hej @[${alice.id}] — kom til mødet`}, 2)
      RETURNING id`;
    const broadcastId = Number(rows[0]!.id);

    const result = await runBroadcastFanoutJob({
      broadcastId,
      groupIds: [childA.id, childB.id],
    });
    expect(result.created).toBe(2);
    expect(result.notified).toBe(1);

    // The renderer got the map: the handle is a link, not plain text.
    const posts = await admin<{ id: number; group_id: number; body_html: string }[]>`
      SELECT id, group_id, body_html FROM posts
       WHERE broadcast_id = ${broadcastId} ORDER BY group_id`;
    expect(posts[0]!.body_html).toContain("mention");

    // …and a row per (post, mentioned user), for BOTH posts — the mention
    // table is what every later reader asks, and it must not depend on
    // membership.
    const mentions = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM post_mentions
       WHERE post_id IN ${admin(posts.map((p) => Number(p.id)))}`;
    expect(mentions[0]!.n).toBe(2);

    const notified = await admin<{ user_id: number; group_id: number }[]>`
      SELECT user_id, group_id FROM notifications
       WHERE notification_type = ${NOTIFICATION_TYPES.groupMention}
         AND group_id IN (${childA.id}, ${childB.id})`;
    expect(notified).toHaveLength(1);
    expect(Number(notified[0]!.user_id)).toBe(alice.id);
    expect(Number(notified[0]!.group_id)).toBe(childA.id);
  });
});
