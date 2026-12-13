import type { DataContext } from "../../data/context.ts";
import { dmsRepo, eventOrganizersRepo, eventsRepo, notificationsRepo } from "../../data/index.ts";
import type { DeliveryOverride } from "../../data/notifications.ts";
import type { NotificationRow } from "../../data/notifications.ts";
import { afterCommit } from "../../db/after-commit.ts";
import { enqueueMany, QUEUES } from "./queue.ts";
import type { NotificationData } from "./payload.ts";
import {
  EMAIL_DELAY_MINUTES,
  pacePushes,
  pushHoldSeconds,
  shouldPushNow,
  shouldSendPush,
  shouldShowInApp,
  shouldSendEmail,
} from "./policy.ts";
import { GROUP_OVERRIDE_EXEMPT_TYPE_IDS, MODERATION_TYPE_IDS, NOTIFICATION_TYPES } from "./types.ts";

/**
 * "SOMETHING HAPPENED" -> "THESE PEOPLE HEAR ABOUT IT"
 *
 * This is the ONE entry point every other domain calls. A route that has just
 * created a post, approved a membership or accepted an invite calls `notify()`
 * inside its own `request.data()` transaction and is done: the notification is
 * committed with the thing that caused it, and both delivery channels are
 * decided here rather than at eighteen call sites (which is what the plugin
 * had before `Theta::Notifications::Delivery` was extracted, and it is why the
 * preference checks drifted apart).
 *
 * THE TRANSACTION BOUNDARY IS THE INTERESTING PART.
 *
 *  - The notification row and the pending-email row are written in the
 *    CALLER'S transaction. Roll the request back and neither exists — no
 *    notification about a post that was never saved.
 *  - The push job is enqueued through pg-boss, which is a DIFFERENT connection
 *    and therefore a different transaction: enqueued inside the caller's, it
 *    could be picked up before the caller commits. So it is enqueued AFTER
 *    the commit (`enqueuePush`, db/after-commit.ts) and runs at once; a
 *    rolled-back request enqueues nothing. The job still re-reads the
 *    notification by id and stops on no row (`findNotificationForJob`).
 *  - The email job needs no such guard: it reads `pending_notification_emails`,
 *    which is written in the same transaction as everything else.
 */

export interface NotifyInput {
  /** Who is being told. */
  userId: number;
  notificationType: number;
  /** Who caused it. NULL for a system notification. */
  actorId?: number | null;
  /** The group it happened in, if any. Drives the per-group override. */
  groupId?: number | null;
  /** The top-level post — the bell's grouping key. */
  rootPostId?: number | null;
  /** The specific post: the reply, the reacted-to comment. */
  postId?: number | null;
  data?: NotificationData;
  /** Never mailed, whatever the preference — a DM reaction (OSO-847). */
  pushOnly?: boolean;
  /**
   * Never pushed and never mailed, whatever the preference: a bell row only
   * (OSO-1495, `joinedViaSubGroup`). The "I appen" preference (OSO-1298)
   * still decides whether there is a row at all, as for every other type.
   */
  bellOnly?: boolean;
  /**
   * A PUSH AND NOTHING ELSE, DECIDED AS ANOTHER TYPE (OSO-1610): the row keeps
   * its own type, so the push reads and links exactly as that type's does,
   * but whether it goes is this type's account-wide push switch (no group
   * override), and it is never in the bell and never mailed. A post's card
   * in the group chat: the post's own push, on the terms of a chat message
   * (`directMessage`). `notifyBatch` only.
   */
  pushAs?: number;
  /** The conversation key a DM excerpt seals under, when the caller holds it (`NewNotification.dmKey`). */
  dmKey?: Buffer;
}

/**
 * Returns the created notification, or null when nothing was created.
 *
 * NOBODY IS NOTIFIED ABOUT THEIR OWN ACTION. Every handler in the plugin
 * carried its own `return if post.user_id == notify_user_id` and one of them
 * would eventually be written without it; here it is impossible to forget.
 */
export async function notify(
  ctx: DataContext,
  input: NotifyInput,
): Promise<NotificationRow | null> {
  const [unblocked] = await withoutBlocked(ctx, [input]);
  return unblocked ? deliver(ctx, unblocked) : null;
}

/** `notify()` once the block has been asked; `notifyMany` asks it once for its whole audience. */
async function deliver(
  ctx: DataContext,
  input: NotifyInput,
): Promise<NotificationRow | null> {
  if (input.actorId != null && input.actorId === input.userId) return null;
  const [unmuted] = await withoutMuted(ctx, await withEventIds(ctx, [input]));
  if (!unmuted) return null;
  input = unmuted;

  /**
   * READ BEFORE THE WRITE, so the bot guard below can refuse the row itself.
   * No extra statement: this read happened either way, two lines further down.
   */
  const delivery = await notificationsRepo.deliveryContextForJob(ctx, {
    userId: input.userId,
    // Exempt types are decided without the group's override; the row keeps its group.
    groupId: GROUP_OVERRIDE_EXEMPT_TYPE_IDS.has(input.notificationType) ? null : (input.groupId ?? null),
  });

  /**
   * A BOT HAS NO BELL, NO DEVICE AND NO INBOX — SO IT IS NOT NOTIFIED AT ALL.
   *
   * A group's bot is a real `users` row: an active member, @-mentionable, in
   * every group-wide audience. Its address is
   * `bot-{groupId}@bots.theta.invalid`, a deliberately undeliverable domain
   * (RFC 2606), so the group fan-out (`activeMemberIdsByGroup`, which does not
   * filter bots) and the digest sweep between them mailed every bot on the
   * platform and the relay refused each one with
   * `421 4.4.0 Unable to lookup DNS for bots.theta.invalid` — a stream of
   * bounces against our sending reputation for messages nobody would read.
   *
   * THE SAME ANSWER OSO-597 ALREADY GAVE, generalised. `dmRecipients`
   * (data/producers.ts) has dropped bots from a conversation's audience since
   * then, with the same reasoning in its own comment: a bell row for an
   * account with no bell is "harmless and pure waste". That was one producer's
   * fix for one path; this is the rule, in the chokepoint, so the next
   * producer cannot reintroduce it — and one broadcast across 300 sub-groups
   * no longer writes 300 rows nothing will ever read, mark read, or reap.
   *
   * Push is refused too, not only email. A bot has no push subscription today
   * so the job is a no-op, but "no-op by accident" is exactly how the email
   * path looked before somebody wired up a real relay.
   */
  if (delivery.isBot) return null;

  // An event post: the recipient's setting in ANY of the event's groups they
  // are in may let it through (`eventDeliveryOverrides`).
  const candidates =
    (await eventDeliveryOverrides(ctx, [input])).get(input.userId) ?? [delivery.override];

  /**
   * THREE CHANNELS, ONE ROW (OSO-1298): the 🔔 list and its badge
   * (`shouldShowInApp`, the "I appen" switch), push and e-mail. Wanted by none
   * of them, there is no row at all. Wanted by push or e-mail but not in the
   * app: a row for them to hang off, kept out of the list and the badge
   * (`inBell` false, drizzle/0095). Stille timer or "looking at Theta right
   * now" only hold a push back (`shouldPushNow`); they never decide the row.
   */
  const decide = (override: DeliveryOverride | null) => ({
    notificationType: input.notificationType,
    preferences: delivery.preferences,
    override,
  });
  const inBell = candidates.some((o) => shouldShowInApp(decide(o)));
  const wantsPush = !input.bellOnly && candidates.some((o) => shouldSendPush(decide(o)));
  const wantsEmail = !input.pushOnly && !input.bellOnly && candidates.some((o) => shouldSendEmail(decide(o)));
  if (!inBell && !wantsPush && !wantsEmail) return null;

  const notification = await notificationsRepo.insertNotification(ctx, {
    userId: input.userId,
    notificationType: input.notificationType,
    actorId: input.actorId ?? null,
    groupId: input.groupId ?? null,
    rootPostId: input.rootPostId ?? null,
    postId: input.postId ?? null,
    data: input.data ?? {},
    inBell,
    ...(input.dmKey ? { dmKey: input.dmKey } : {}),
  });

  const now = new Date();

  if (
    !input.bellOnly &&
    candidates.some((override) =>
      shouldPushNow({
        notificationType: input.notificationType,
        preferences: delivery.preferences,
        override,
        now,
      }),
    )
  ) {
    await enqueuePush(
      ctx,
      [{ notificationId: notification.id, userId: input.userId }],
      pushHoldSeconds(input.notificationType),
    );
  }

  if (wantsEmail) {
    await notificationsRepo.queuePendingEmail(ctx, {
      userId: input.userId,
      notificationId: notification.id,
    });

    await scheduleEmailFlush(ctx, [input.userId]);
  }

  return notification;
}

/**
 * THE BUNDLING WINDOW. Four replies in ten minutes must be one email, not
 * four. A member's first queued notification schedules the send job for an
 * hour after itself, and that run takes everything queued by then and mails
 * it (`runEmailJob`, `takeEmailBatchForJob`).
 *
 * ONE WAITING JOB PER MEMBER (`QUEUES.emailFlush`, policy `short`). A send
 * while the member already has a job waiting is dropped by pg-boss: the job
 * waiting runs no later than this row comes due, and takes it. Until
 * 2026-12-09 every row scheduled a job of its own, and a busy evening left a
 * member dozens of runs of which one sent anything; the empty ones ran a
 * serial queue half a day behind.
 *
 * AFTER THE COMMIT. Sent inside the transaction, the send could be dropped
 * for a job that starts before this row is committed, and its take would not
 * see the row. After the commit, a job still waiting will see it, and a job
 * already running no longer holds the slot, so this send queues the next.
 * Lost with a process that dies between the two, the row goes out after the
 * member's next notification, which finds no job waiting.
 *
 * It USED to be a pg-boss singleton key with `singletonSeconds`, which is not
 * a window: pg-boss buckets those on the epoch clock, not from the first
 * send, so a notification just after a bucket's job had run waited for the
 * member's next one. `short` has no buckets: it only says "one waiting".
 */
async function scheduleEmailFlush(ctx: DataContext, userIds: number[]): Promise<void> {
  if (userIds.length === 0) return;
  // In id order: two fan-outs to overlapping members insert their keys in
  // the same order, and cannot deadlock on each other's uncommitted ones.
  const sorted = [...userIds].sort((a, b) => a - b);
  const send = () =>
    enqueueMany(
      QUEUES.emailFlush,
      sorted.map((userId) => ({ userId })),
      { startAfterSeconds: EMAIL_DELAY_MINUTES * 60 },
    );
  if (!afterCommit(ctx.tx, send)) await send();
}

/**
 * Would `notify()` push this row if it were written now? A held signup summary
 * (`runPushSummaryJob`, OSO-1271) goes out up to an hour after its rows were
 * written, so it asks again with `notify()`'s own loaders and `shouldPushNow`:
 * quiet hours may have begun, or the member switched the kind off since.
 */
export async function pushAllowedNow(
  ctx: DataContext,
  row: Pick<NotificationRow, "userId" | "notificationType" | "groupId" | "data">,
  now: Date,
): Promise<boolean> {
  const data = row.data as NotificationData;
  // An event muted during the hour is silent now, as `notify()` would make it.
  const [unmuted] = await withoutMuted(ctx, [
    { userId: row.userId, notificationType: row.notificationType, data },
  ]);
  if (!unmuted) return false;
  const delivery = await notificationsRepo.deliveryContextForJob(ctx, {
    userId: row.userId,
    groupId: row.groupId,
  });
  const candidates =
    (await eventDeliveryOverrides(ctx, [{ userId: row.userId, data }])).get(row.userId) ??
    [delivery.override];
  return candidates.some((override) =>
    shouldPushNow({
      notificationType: row.notificationType,
      preferences: delivery.preferences,
      override,
      now,
    }),
  );
}

/**
 * THE SAME DECISION, TAKEN ONCE FOR A WHOLE AUDIENCE
 *
 * `notify()` costs four statements per recipient. For the handful of people a
 * comment concerns that is the right shape — the code reads as one decision
 * about one person. For a FAN-OUT it is the wrong shape: the broadcast job
 * writes one post into each of up to 300 sub-groups, and doing that one
 * `notify()` at a time is thousands of round trips for a single job.
 *
 * `notifyBatch` takes the same decisions, in the same order, using the same
 * pure functions from `policy.ts` — so a recipient gets exactly what `notify()`
 * would have given them — but reads every preference, override and
 * `last_seen_at` in one statement each and writes the notifications and the
 * pending-email rows in one insert each, per five thousand recipients
 * (`ROWS_PER_STATEMENT`, OSO-943). Seven statements for any group up to
 * that size, and the push and email jobs go to pg-boss in one insert each.
 *
 * Built as a JOB's tool, and also used inside requests for fan-outs bounded
 * by one group — the post and comment producers' group-wide rows (including
 * `coComment`), the @alle mention (OSO-681), a new event (OSO-944) and a
 * message in a group's chat (OSO-1035). It takes the caller's `ctx`,
 * so inside a request its rows roll back with the write that caused them,
 * like `notify()`'s do. For the handful of people a single event is ABOUT,
 * keep using `notify()`/`notifyMany()`. The event reminder is a batch caller
 * on purpose, whatever its size: its transaction holds the event's row lock,
 * which a sign-up waits on (`runEventReminderJob`).
 */
export async function notifyBatch(
  ctx: DataContext,
  items: NotifyInput[],
  now: Date = new Date(),
  /** A fan-out to everybody paces its pushes (`THETA_NEWS_PUSHES_PER_MINUTE`). */
  options: { pushesPerMinute?: number } = {},
): Promise<number> {
  const wanted = await withoutMuted(
    ctx,
    await withEventIds(
      ctx,
      await withoutBlocked(
        ctx,
        items.filter((item) => item.actorId == null || item.actorId !== item.userId),
      ),
    ),
  );
  if (wanted.length === 0) return 0;

  // An event post's recipients are weighed by each of their groups among the
  // event's (`eventGroupsByUser`), so those groups' overrides are read in
  // the same pass as everything else (OSO-944).
  const eventGroups = await eventGroupsByUser(ctx, wanted);
  const { preferences, overrides, bots } =
    await notificationsRepo.deliveryContextsForJob(ctx, {
      userIds: wanted.map((i) => i.userId),
      groupIds: [
        ...wanted.map((i) => i.groupId).filter((id): id is number => id != null),
        ...[...eventGroups.values()].flat(),
      ],
    });

  /**
   * `notify()`'s bot guard, taken here for the whole audience and taken
   * BEFORE the ids are allocated — a fan-out is where the waste was: 300
   * sub-groups, 300 seated bots, 300 rows per post that nothing reads. See
   * the comment in `notify()` for the rule and for OSO-597, which took the
   * same decision for a conversation's audience first.
   */
  const audience = bots.size === 0 ? wanted : wanted.filter((i) => !bots.has(i.userId));
  if (audience.length === 0) return 0;

  /**
   * Decided BEFORE the ids are allocated, with `notify()`'s rule: listed iff
   * "I appen" wants it, no row at all when no channel does.
   */
  const decided = audience.flatMap((item) => {
    const prefs = preferences.get(item.userId) ?? null;
    const overrideIn = (groupId: number) => overrides.get(`${item.userId}:${groupId}`) ?? null;
    const override = item.groupId == null ? null : overrideIn(item.groupId);
    const candidates =
      (item.data?.["event_id"] !== undefined ? eventGroups.get(item.userId) : undefined)?.map(overrideIn) ??
      [override];
    if (item.pushAs != null) {
      const as = { notificationType: item.pushAs, preferences: prefs, override: null };
      if (!shouldSendPush(as)) return [];
      return [{ item, inBell: false, email: false, pushNow: shouldPushNow({ ...as, now }) }];
    }
    const decide = (o: DeliveryOverride | null) => ({
      notificationType: item.notificationType,
      preferences: prefs,
      override: o,
    });
    const inBell = candidates.some((o) => shouldShowInApp(decide(o)));
    const email = !item.pushOnly && candidates.some((o) => shouldSendEmail(decide(o)));
    const pushNow = candidates.some((o) => shouldPushNow({ ...decide(o), now }));
    if (!inBell && !email && !candidates.some((o) => shouldSendPush(decide(o)))) return [];
    return [{ item, inBell, email, pushNow }];
  });
  if (decided.length === 0) return 0;

  const ids = await notificationsRepo.allocateNotificationIdsForJob(
    ctx,
    decided.length,
  );
  const createdAt = now;

  await notificationsRepo.insertNotificationsForJob(
    ctx,
    decided.map(({ item, inBell }, index) => ({
      id: ids[index] as number,
      userId: item.userId,
      notificationType: item.notificationType,
      actorId: item.actorId ?? null,
      groupId: item.groupId ?? null,
      rootPostId: item.rootPostId ?? null,
      postId: item.postId ?? null,
      data: item.data ?? {},
      inBell,
      createdAt,
      ...(item.dmKey ? { dmKey: item.dmKey } : {}),
    })),
  );

  const emails: { userId: number; notificationId: number }[] = [];
  // By hold, as `notify()` holds them (`pushHoldSeconds`, OSO-1102).
  const pushes = new Map<number, { notificationId: number; userId: number }[]>();
  decided.forEach(({ item, email, pushNow }, index) => {
    const notificationId = ids[index] as number;
    if (pushNow) {
      const hold = pushHoldSeconds(item.notificationType);
      const list = pushes.get(hold);
      if (list) list.push({ notificationId, userId: item.userId });
      else pushes.set(hold, [{ notificationId, userId: item.userId }]);
    }
    if (email) emails.push({ userId: item.userId, notificationId });
  });

  await notificationsRepo.queuePendingEmailsForJob(ctx, emails);

  for (const [hold, list] of pushes) {
    for (const { startAfterSeconds, slice } of pacePushes(list, hold, options.pushesPerMinute)) {
      await enqueuePush(ctx, slice, startAfterSeconds);
    }
  }

  // All of them in one statement (OSO-943): one send each was a round trip
  // per recipient that the request waited on, ten thousand of them for an
  // @alle. See `scheduleEmailFlush` for the window.
  await scheduleEmailFlush(ctx, [...new Set(emails.map((e) => e.userId))]);

  return decided.length;
}

/**
 * Fan one notification out to several people — a membership request to every
 * group admin. Sequential on purpose:
 * each recipient's preferences are read individually, and a group with two
 * thousand members is a job's problem, not a request's. A job with a genuinely
 * large audience should use `notifyBatch` above.
 */
export async function notifyMany(
  ctx: DataContext,
  userIds: number[],
  input: Omit<NotifyInput, "userId">,
): Promise<NotificationRow[]> {
  const created: NotificationRow[] = [];
  // Once for the whole audience: `notify` skips the lookup for a row that
  // already carries `event_id`.
  const [shared] = await withEventIds(ctx, [{ ...input, userId: 0 }]);
  // The block too: one actor, so one lookup rather than one per recipient.
  const audience = await withoutBlocked(
    ctx,
    [...new Set(userIds)].map((userId) => ({ ...shared!, userId })),
  );
  for (const item of audience) {
    const row = await deliver(ctx, item);
    if (row) created.push(row);
  }
  return created;
}

/**
 * THE PUSH JOBS GO OUT WHEN THE CALLER COMMITS, not two seconds later.
 *
 * It used to be `startAfterSeconds: 2` — "long enough for the caller's
 * transaction to commit" — which was two seconds on every push, and with the
 * worker's poll on top a DM reached the phone up to five seconds after it was
 * sent. After the commit there is nothing to wait for.
 *
 * EXCEPT A DM, WHICH IS HELD ON PURPOSE (OSO-1102, `startAfterSeconds`): if
 * the recipient has the conversation open on another device it is read
 * before the hold ends, and `runPushJob` drops the push. Everything else
 * still goes at the commit.
 *
 * ONE STATEMENT FOR THE WHOLE BATCH (`enqueueMany`): an @alle to 7,000 is one
 * round-trip that lands whole or not at all, not 7,000 sends the response
 * waits on, where one failure would drop every push after it.
 *
 * TRIED TWICE, THEN REPORTED. The rows are committed, so a failure here cannot
 * roll them back — and a job that rethrew would be retried by pg-boss and write
 * every notification a second time. Losing the push is the lesser harm: the
 * bell and the email still have it. Sentry has the error (`after-commit.ts`).
 *
 * A transaction this module did not open (a savepoint, a test's own handle)
 * has no after-commit list; it keeps the old delay inside the transaction,
 * which was safe, only slow.
 */
async function enqueuePush(
  ctx: DataContext,
  pushes: { notificationId: number; userId: number }[],
  startAfterSeconds = 0,
): Promise<void> {
  if (pushes.length === 0) return;
  const send = () =>
    enqueueMany(QUEUES.push, pushes, startAfterSeconds ? { startAfterSeconds } : undefined);
  const queued = afterCommit(ctx.tx, async () => {
    try {
      await send();
    } catch {
      await send();
    }
  });
  if (queued) return;
  // One statement here too (OSO-1202): a job that publishes into a large
  // group without an after-commit list would otherwise send one per push.
  await enqueueMany(QUEUES.push, pushes, {
    startAfterSeconds: Math.max(2, startAfterSeconds),
  });
}

/**
 * A POST IN AN EVENT'S DISCUSSION LINKS TO THE EVENT, so the row says which
 * event. `notificationHref` builds `/begivenheder/{event}/opslag/{root}` from
 * `data.event_id`; without it the link was the group-post page, which answers
 * "findes ikke" for an event post. Here, in the chokepoint, so no producer can
 * forget it — one query per call, and none for a row about no post or a row
 * that already says.
 */
async function withEventIds<T extends Omit<NotifyInput, "userId"> & { userId: number }>(
  ctx: DataContext,
  items: T[],
): Promise<T[]> {
  const rootIds = items
    .filter((i) => i.rootPostId != null && i.data?.["event_id"] === undefined)
    .map((i) => i.rootPostId!);
  if (rootIds.length === 0) return items;
  const eventIds = await notificationsRepo.eventIdsByRootPostIds(ctx, rootIds);
  if (eventIds.size === 0) return items;
  return items.map((i) => {
    const eventId = i.rootPostId == null ? undefined : eventIds.get(i.rootPostId);
    return eventId === undefined ? i : { ...i, data: { ...i.data, event_id: eventId } };
  });
}

/**
 * A BLOCK SILENCES THE BLOCKED, EVERYWHERE — OSO-2231.
 *
 * Blocking somebody started as a DM rule (a conversation from them lands
 * nowhere), but whoever blocks a person expects to stop hearing from them, and
 * a group they share still let that person reach them: a mention, a reply, a
 * reaction, an invitation. So a row whose actor the recipient has blocked is
 * not written. Here, like the mute below, so every producer and the next one
 * obeys it; rows, not channels: no bell, no push, no mail. What the blocked
 * person posts stays visible in the group; only the telling stops. The
 * blocked person is told nothing either way. Two mails that are not built
 * from rows keep the same rule on their own: the digest (`digestNotBlocked`,
 * data/notifications.ts) and the invitation mail (routes/v1/invites.ts).
 *
 * ANONYMOUS CONTENT carries no actor (`actorFacts`), so it is never asked:
 * leaving out whoever blocked an anonymous author would say who wrote it.
 *
 * EXEMPT: the moderation notices (a moderator's duty to the group, and
 * decisions about you), and the answer to something the recipient asked for
 * or is going to: a membership approved, attendance approved or declined, an
 * event called off, and an event of theirs MOVED (a new time or place; a new
 * title is not news they need). None is a thing the blocked person can send
 * at will. Accepted edge: an organiser who nudges the time on every save
 * reaches attendees who blocked them each time. Only people who answered
 * going or interested get it, and they can mute the event.
 *
 * Asked from the actor's side (`blockersOf`): one bind parameter for any
 * audience, and a fan-out has one actor.
 */
const BLOCK_EXEMPT_TYPE_IDS: ReadonlySet<number> = new Set([
  NOTIFICATION_TYPES.membershipApproved,
  NOTIFICATION_TYPES.eventAttendanceApproved,
  NOTIFICATION_TYPES.eventAttendanceDeclined,
  NOTIFICATION_TYPES.eventCancelled,
  ...MODERATION_TYPE_IDS,
]);

/** `changed_fields` of an `eventUpdated` that says the event moved (`notableChanges`, routes/v1/events.ts). */
const EVENT_MOVED_FIELDS: ReadonlySet<string> = new Set(["starts_at", "ends_at", "location"]);

function blockExempt(item: Pick<NotifyInput, "notificationType" | "data">): boolean {
  if (BLOCK_EXEMPT_TYPE_IDS.has(item.notificationType)) return true;
  if (item.notificationType !== NOTIFICATION_TYPES.eventUpdated) return false;
  const changed = item.data?.["changed_fields"];
  return Array.isArray(changed) && changed.some((f) => EVENT_MOVED_FIELDS.has(String(f)));
}

async function withoutBlocked<T extends Pick<NotifyInput, "userId" | "actorId" | "notificationType" | "data">>(
  ctx: DataContext,
  items: T[],
): Promise<T[]> {
  const actors = new Set(items.filter((i) => i.actorId != null && !blockExempt(i)).map((i) => i.actorId!));
  if (actors.size === 0) return items;
  const blocked = new Set<string>();
  for (const actorId of actors) {
    for (const userId of await dmsRepo.blockersOf(ctx, actorId)) blocked.add(`${userId}:${actorId}`);
  }
  if (blocked.size === 0) return items;
  return items.filter((i) => blockExempt(i) || !blocked.has(`${i.userId}:${i.actorId}`));
}

/**
 * A MUTED EVENT IS SILENT FOR WHOEVER MUTED IT — OSO-1228.
 *
 * Every notification ABOUT an event reaches the chokepoint carrying
 * `data.event_id`: the event producers through `eventPayload`, the reminder
 * job, and every comment, reaction and mention in its discussion through
 * `withEventIds` above. So the mute is one filter here rather than one per
 * producer, and a producer added later is muted without knowing it. Rows,
 * not channels: a muted event writes nothing, not even to the bell.
 *
 * Four kinds still come through, on purpose: the CANCELLATION (somebody who
 * muted an event they are going to must still hear it is off), being made a
 * CO-EDITOR or INVITED by name (OSO-2342), the organisers' ANSWER to your
 * request to attend, and a video of yours that FAILED to process (about you,
 * not the event's activity), and the
 * MODERATION queue and verdicts (a moderator's duty to the group, and
 * decisions about you). A REQUEST to attend is activity and stays muted.
 */
const MUTE_EXEMPT_TYPE_IDS: ReadonlySet<number> = new Set([
  NOTIFICATION_TYPES.eventCancelled,
  NOTIFICATION_TYPES.eventEditorAdded,
  NOTIFICATION_TYPES.eventInvitation,
  NOTIFICATION_TYPES.eventAttendanceApproved,
  NOTIFICATION_TYPES.eventAttendanceDeclined,
  NOTIFICATION_TYPES.mediaFailed,
  ...MODERATION_TYPE_IDS,
]);

/**
 * A MUTED POST IS SILENT FOR WHOEVER MUTED IT — OSO-1640: the reactions, the
 * replies and the comments on it, all keyed on the thread's root, so a
 * comment's reaction is the post's too. NAMED rather than exempted, unlike the
 * event's list above: being @-mentioned in the thread still comes through
 * (addressed to you), and so does everything about you as its author (a
 * failed video, a moderator's decision).
 */
const POST_MUTED_TYPE_IDS: ReadonlySet<number> = new Set([
  NOTIFICATION_TYPES.reaction,
  NOTIFICATION_TYPES.reply,
  NOTIFICATION_TYPES.coComment,
  NOTIFICATION_TYPES.groupComment,
]);

async function withoutMuted<
  T extends Pick<NotifyInput, "userId" | "notificationType" | "data" | "rootPostId">,
>(ctx: DataContext, items: T[]): Promise<T[]> {
  const eventOf = (item: T): number | null => {
    const id = item.data?.["event_id"];
    return typeof id === "number" && !MUTE_EXEMPT_TYPE_IDS.has(item.notificationType) ? id : null;
  };
  const postOf = (item: T): number | null =>
    item.rootPostId != null && POST_MUTED_TYPE_IDS.has(item.notificationType) ? item.rootPostId : null;
  const eventIds = items.map(eventOf).filter((id): id is number => id != null);
  const postIds = items.map(postOf).filter((id): id is number => id != null);
  if (eventIds.length === 0 && postIds.length === 0) return items;
  const [mutedEvents, mutedPosts] = await Promise.all([
    eventOrganizersRepo.eventMuteKeys(ctx, eventIds),
    notificationsRepo.postMuteKeys(ctx, postIds),
  ]);
  if (mutedEvents.size === 0 && mutedPosts.size === 0) return items;
  return items.filter(
    (item) =>
      !mutedEvents.has(`${eventOf(item)}:${item.userId}`) && !mutedPosts.has(`${postOf(item)}:${item.userId}`),
  );
}

/**
 * AN EVENT POST'S RECIPIENT, BY EVERY GROUP OF THEIRS THE EVENT IS SHARED IN
 * (2026-10-07). A person's notification settings are per group; for a post in
 * an event's discussion each of their groups among the event's counts, and the
 * notification goes out when any one of them lets it. Answers, per user, their
 * override in each such group (`null` where they have none — the defaults);
 * users with no event row, or no group among the event's, are left out and
 * the caller keeps the single group's answer.
 */
async function eventDeliveryOverrides(
  ctx: DataContext,
  items: readonly Pick<NotifyInput, "userId" | "data">[],
): Promise<Map<number, (DeliveryOverride | null)[]>> {
  const out = new Map<number, (DeliveryOverride | null)[]>();
  const theirGroups = await eventGroupsByUser(ctx, items);
  if (theirGroups.size === 0) return out;
  const { overrides } = await notificationsRepo.deliveryContextsForJob(ctx, {
    userIds: [...theirGroups.keys()],
    groupIds: [...new Set([...theirGroups.values()].flat())],
  });
  for (const [userId, groupIds] of theirGroups) {
    out.set(userId, groupIds.map((g) => overrides.get(`${userId}:${g}`) ?? null));
  }
  return out;
}

/**
 * Which of the event's groups each recipient of an event row is in — what
 * `eventDeliveryOverrides` weighs. `notifyBatch` reads the overrides for
 * these together with everything else instead.
 */
async function eventGroupsByUser(
  ctx: DataContext,
  items: readonly Pick<NotifyInput, "userId" | "data">[],
): Promise<Map<number, number[]>> {
  const byEvent = new Map<number, number[]>();
  for (const item of items) {
    const eventId = item.data?.["event_id"];
    if (typeof eventId !== "number") continue;
    const users = byEvent.get(eventId);
    if (users) users.push(item.userId);
    else byEvent.set(eventId, [item.userId]);
  }
  const theirGroups = new Map<number, number[]>();
  for (const [eventId, userIds] of byEvent) {
    const wanted = new Set(userIds);
    for (const m of await eventsRepo.eventMemberIds(ctx, eventId)) {
      if (!wanted.has(m.userId)) continue;
      const groups = theirGroups.get(m.userId);
      if (groups) groups.push(m.groupId);
      else theirGroups.set(m.userId, [m.groupId]);
    }
  }
  return theirGroups;
}
