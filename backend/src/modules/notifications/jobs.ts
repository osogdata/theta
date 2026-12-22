import { runThetaNewsPublishJob } from "./theta-news-publish.ts";
import { config } from "../../config.ts";
import { reportError } from "../../sentry.ts";
import { runCompleteHeldJob } from "./held-sweep.ts";
import { runOperatorDigestJob } from "./operator-digest.ts";
import { runCallSweep } from "./call-sweep.ts";
import { runVerificationAnnouncementJob } from "./verification-announcement.ts";
import { syncLinearStates } from "../feedback/linear-sync.ts";
import { currentLinearClient } from "../feedback/linear.ts";
import { withData, type DataContext } from "../../data/context.ts";
import {
  authRepo,
  bannedIdentitiesRepo,
  botTracesRepo,
  supportActionsRepo,
  contactsRepo,
  contentRepo,
  dailyStatsRepo,
  discoveryRepo,
  contentReportsRepo,
  dmsRepo,
  groupCreationRepo,
  signupRequestsRepo,
  groupsRepo,
  idempotencyRepo,
  messengerImportRepo,
  moderationRepo,
  notificationsRepo,
  sessionsRepo,
  peopleReadsRepo,
  twoStepRepo,
  uploadsRepo,
  verificationsRepo,
} from "../../data/index.ts";
import type {
  DigestEventRow,
  DigestPostRow,
  DigestRootRow,
  NotificationRow,
} from "../../data/notifications.ts";
import { t, withLocale, type Locale } from "../../lib/i18n.ts";
import emailMessages from "../../messages/notification-email.ts";
import sharedMessages from "../../messages/shared.ts";
import { excerpt } from "../content/excerpt.ts";
import { publishPost } from "../content/publish.ts";
import { publishMessage } from "../dms/publish.ts";
import { serializeConversation } from "../dms/serialize.ts";
import {
  applyMentionLabels,
  mentionLabelsFor,
  type MentionLabels,
} from "../content/mention-text.ts";
import { localDisplayName, localStoredName } from "../users/display-name.ts";
import {
  fanOutBroadcastNotifications,
  renderBroadcastBody,
} from "../discovery/broadcast-fanout.ts";
import { appUrl, deliverEmail, emailsEnabled, type ComposedEmail } from "../mail/index.ts";
import { avatarObject, deletedPersonAvatarObject } from "../../http/serialize.ts";
import { mediaUrlV1 } from "../media/sign-url.ts";
import { publicTierSet } from "../media/tier.ts";
import { runNewsIngestJob } from "../../experiments/news/ingest.ts";
import { runMailJob } from "../mail/outbox.ts";
import { runBotReplyJob } from "../llm-bot/job.ts";
import { keyFor } from "../media/serve.ts";
import { ALLOWED_SIZES, SQUARE_SIZES } from "../media/variants.ts";
import { bunnyApi, runBunnySweepJob } from "../uploads/bunny.ts";
import { runBunnyMigrationJob } from "../uploads/bunny-migration.ts";
import { runTusSweepJob } from "../uploads/tus.ts";
import { runAudioWaveJob } from "../uploads/audioWave.ts";
import { sourceKey, uploadStore } from "../uploads/store.ts";
import { VIDEO_EXTENSIONS } from "../../lib/mime.ts";
import {
  runReapStuckUploadsJob,
  runSweepQuarantineJob,
  runTranscodeJob,
} from "../uploads/transcode.ts";
import { notificationsConfig } from "./config.ts";
import { runDataExportJob, runExpireDataExportsJob } from "./data-export.ts";
import { runMessengerImportJob } from "./messenger-import.ts";
import {
  buildDigestEmail,
  buildNotificationEmail,
  type DigestCluster,
  type DigestContext,
  type DigestItem,
  type DigestSection,
  type EmailPayload,
} from "./email.ts";
import {
  ACTIVITY_THREAD,
  activityPushPayload,
  drawsActivity,
  withCover,
  withoutActivity,
  type PushMedia,
} from "./activity-push.ts";
import {
  clip,
  conversationTitle,
  dmPushPayload,
  firstName,
  forIphone,
  membershipLine,
  NAME_LIMIT,
  type DmPushFacts,
} from "./dm-push.ts";
import { notifyMembershipSuspensionEnded, withdrawContactRequestNotifications } from "./producers.ts";
import { pushCover } from "./push-cover.ts";
import { runBadgeSyncJob, unreadBadgeFor } from "./badge-sync.ts";
import { sendExpoPush } from "./expo.ts";
import {
  buildPushPayload,
  eventPushLine,
  type NotificationLike,
  type PushPayload,
} from "./payload.ts";
import {
  DEFAULT_PREFERENCES,
  DIGEST_DEDUP_MINUTES,
  EMAIL_DELAY_MINUTES,
  localHour,
  PUSH_SUMMARY_WINDOW_MINUTES,
} from "./policy.ts";
import { holdKeyOf } from "./push-hold.ts";
import { pushAllowedNow } from "./service.ts";
import { groupPath } from "../groups/path.ts";
import { enqueue, enqueueInTx, enqueueMany, QUEUES, type QueueName } from "./queue.ts";
import { BELL_TYPE_IDS, NOTIFICATION_TYPES, RSVP_FOLLOWING_EVENT_TYPE_IDS } from "./types.ts";
import { sendWebPush } from "./webpush.ts";
import { runAppWebhookJob } from "../interop/apps/events.ts";

/**
 * THE BACKGROUND JOBS
 *
 * Eight jobs, all of them plain exported async functions taking their input
 * and the clock, so every one is driven directly by `test/notification-jobs.test.ts`
 * against the real database with no queue running. `startNotificationJobs()`
 * at the bottom is the only part that knows pg-boss exists, and it does
 * nothing but map a queue name to one of these functions.
 *
 * TWO RULES EVERY JOB FOLLOWS, both learned from the plugin:
 *
 * 1. NO NETWORK CALL INSIDE A TRANSACTION. Read what you need, close the
 *    transaction, talk to the push service or the mail server, then open a
 *    second one to record the outcome. A Postgres connection held open for the
 *    duration of a request to Apple's push gateway is how a pool of ten
 *    becomes a pool of zero.
 *
 * 2. IDEMPOTENT BY A DATABASE PREDICATE, not by a flag the job sets at the
 *    end. `claimEventReminderForJob` updates `WHERE reminded_at IS NULL` and
 *    reports whether it won; the digest checks `last_digest_at`; the broadcast
 *    fan-out relies on a partial unique index. A retried or double-scheduled
 *    job is normal, and none of these can send twice.
 */

/**
 * MENTIONS, FOR EVERYTHING THAT LEAVES THE BUILDING — OSO-445
 *
 * A notification's excerpt is the RAW body, so it still holds `@[181]`: the
 * app never shows it because it reads `body_html`, but an email, a push and a
 * digest row all show the excerpt as it was stored. One reporter put it best:
 * "I am not a number I am a free man!"
 *
 * One lookup per message, and none when nothing is mentioned:
 * `mentionLabelsFor` returns an empty map without opening a transaction, so
 * the common case costs a regex over a hundred characters.
 *
 * A SYSTEM READ, not the recipient's. These jobs have no viewer, and a
 * mention's LABEL is not privileged: it is already visible to anybody the post
 * itself is visible to, and this text only ever goes to somebody who is being
 * mailed that post's excerpt in the first place. `users` carries no RLS
 * policy, so a viewer-scoped read would answer identically and only add a
 * question about whose transaction it is.
 */
async function resolveMentionLabels(
  texts: readonly (string | null | undefined)[],
  /** The recipient's: a nameless account's fallback label is in it. */
  locale: Locale | null,
): Promise<MentionLabels> {
  try {
    return await withLocale(locale, () =>
      mentionLabelsFor(
        texts,
        {
          byIds: (ids) =>
            notificationsRepo.withSystemData((ctx) => contentRepo.lookupUserIds(ctx, ids)),
        },
        localDisplayName,
      ),
    );
  } catch (error) {
    /**
     * A FAILED LOOKUP MUST NOT COST THE MESSAGE. In `runEmailJob` a throw
     * here would use up one of the bundle's few attempts, over a cosmetic
     * name lookup.
     *
     * Degrading leaves the ids literal in that one message, which is the bug
     * this code fixes, not a new one — and it is strictly better than the mail
     * never arriving.
     */
    console.error("[theta-jobs] mention lookup failed; sending ids as written", error);
    return new Map();
  }
}

/**
 * The same payload with every `@[id]` — and `@[alle]` — in its two visible
 * strings named. NO `labels.size === 0` short-circuit: the `@[alle]` rewrite
 * (OSO-681) needs no label, so an @alle-only body has an EMPTY label map and
 * the old early return shipped the raw machine token in every push and mail
 * about it. `applyMentionLabels` is a regex over ~100 characters; the guard
 * saved nothing worth this bug.
 */
function namePayloadMentions(payload: PushPayload, labels: MentionLabels): PushPayload {
  const comm = payload.data.comm;
  return {
    ...payload,
    title: applyMentionLabels(payload.title, labels),
    body: applyMentionLabels(payload.body, labels),
    // A DM push says it twice: the body for the plain banner, `comm` for the face.
    ...(comm
      ? {
          data: {
            ...payload.data,
            comm: {
              ...comm,
              title: applyMentionLabels(comm.title, labels),
              text: applyMentionLabels(comm.text, labels),
            },
          },
        }
      : {}),
  };
}

// Push

/**
 * The payload one device-run sends: `buildPushPayload`'s, and for a direct
 * message the messenger-shaped one (`dm-push.ts`, OSO-950) built from what the
 * row does not carry — the conversation as THIS recipient's inbox titles it.
 * Any other type with a person behind it gets that person's face
 * (`activity-push.ts`, OSO-1027), from the actor the row already carries.
 */
async function buildJobPushPayload(
  notification: NotificationRow & Pick<NotificationLike, "otherActorCount" | "otherActorNames">,
  userId: number,
  locale: Locale | null,
  cover: PushMedia["image"] | null,
): Promise<PushPayload> {
  const plain = withLocale(locale, () => buildPushPayload(notification));
  const eventLine = eventPushLine(notification);
  const base = eventLine ? { ...plain, body: eventLine } : plain;
  if (notification.notificationType !== NOTIFICATION_TYPES.directMessage) {
    // One stack for all activity on an iPhone, the faced and the plain alike.
    const stacked = { ...base, threadId: ACTIVITY_THREAD };
    const actor =
      notification.actorId == null
        ? null
        : {
            id: notification.actorId,
            name: notification.actorName,
            avatarUploadId: notification.actorAvatarUploadId,
          };
    let faced: PushPayload = stacked;
    try {
      faced = withLocale(locale, () => activityPushPayload(stacked, notification, actor));
    } catch (error) {
      // NEVER LOST TO A FACE, as a DM is not: the plain push says the same thing.
      console.error("[theta-jobs] activity push enrichment failed; sending the plain push", error);
    }
    return withCover(faced, cover);
  }
  try {
    const facts = notification.data.gated === true ? null : await dmPushFacts(notification, userId);
    return withLocale(locale, () => dmPushPayload(base, notification.data, facts));
  } catch (error) {
    // A DM IS NEVER LOST TO A FACE. The plain push says the same thing.
    console.error("[theta-jobs] dm push enrichment failed; sending the plain push", error);
    return base;
  }
}

/**
 * The conversation through the recipient's eyes: the same view and serializer
 * `GET /conversations/{id}` answers them with, so the title cannot differ from
 * their inbox's — and OSO-949's per-viewer `avatar` arrives here for free. A
 * system transaction with the recipient as viewer, like `unreadSummary` above.
 * `null` when there is nothing to draw: no conversation id, a deleted sender,
 * or a seat that is gone.
 */
async function dmPushFacts(
  notification: NotificationRow,
  userId: number,
): Promise<DmPushFacts | null> {
  const conversationId = notification.data.conversation_id;
  if (typeof conversationId !== "number" || notification.actorId == null) return null;
  const view = await notificationsRepo.withSystemData((ctx) =>
    dmsRepo.findConversationV1({ ...ctx, viewer: { id: userId, isStaff: false } }, conversationId),
  );
  if (!view) return null;
  const conversation = serializeConversation(view, userId);
  return {
    conversation,
    sender: {
      id: notification.actorId,
      name: notification.actorName,
      avatarUploadId: notification.actorAvatarUploadId,
    },
    sentAt: notification.createdAt,
  };
}

/**
 * Each conversation in an email, titled as the recipient's inbox titles it
 * (OSO-1050): the same view and title the DM push reads, one read for all of
 * them. The queue is already claimed, so a read that fails costs the titles,
 * never the email: the block falls back to the notification's sentence.
 */
async function dmEmailTitles(
  conversationIds: number[],
  userId: number,
  locale: Locale | null,
): Promise<Map<number, string>> {
  const ids = [...new Set(conversationIds)];
  if (ids.length === 0) return new Map();
  try {
    const views = await notificationsRepo.withSystemData((ctx) =>
      dmsRepo.conversationViewsV1({ ...ctx, viewer: { id: userId, isStaff: false } }, ids),
    );
    return withLocale(locale, () => {
      const titles = new Map<number, string>();
      for (const view of views) {
        const conversation = serializeConversation(view, userId);
        titles.set(conversation.id, conversationTitle(conversation));
      }
      return titles;
    });
  } catch (error) {
    console.error("[theta-jobs] dm email titles failed; mailing the sentences", error);
    return new Map();
  }
}

export interface PushJobData {
  notificationId: number;
  userId: number;
}

export interface PushJobResult {
  /**
   * `sent`: a summary's send that an earlier run of the job already took.
   * `not-now`: a summary's send that found quiet hours begun, or the kind or
   * the event switched off, since the summary was settled.
   */
  skipped?: "gone" | "no-devices" | "read" | "held" | "sent" | "not-now";
  webSent: number;
  webFailed: number;
  webPruned: number;
  expoSent: number;
  expoPruned: number;
}

const EMPTY_PUSH_RESULT: PushJobResult = Object.freeze({
  webSent: 0,
  webFailed: 0,
  webPruned: 0,
  expoSent: 0,
  expoPruned: 0,
});

type PushTargets = Awaited<ReturnType<typeof notificationsRepo.pushTargetsForJob>>;

/** Everything a push reads besides its row: the devices, the badge, the cover. */
interface PushDelivery {
  targets: PushTargets;
  unread: number;
  cover: PushMedia["image"] | null;
}

/**
 * Read inside the job's own transaction, so a push and a summary push badge
 * and draw exactly alike.
 */
async function pushDeliveryFor(
  ctx: DataContext,
  userId: number,
  notification: NotificationRow,
): Promise<PushDelivery> {
  const targets = await notificationsRepo.pushTargetsForJob(ctx, userId);
  // The OS badge (`badge-sync.ts#unreadBadgeFor`): the same function as the
  // badge-only push after a read (OSO-1442), so the two cannot disagree.
  const unread = await unreadBadgeFor(ctx, userId);
  /**
   * THE COVER, only for a recipient with a device that draws it (an iPhone,
   * an Android build that said so): a web-only member or an older Android
   * costs no lookup. In a savepoint, so a failed one costs only the picture.
   */
  let cover: PushMedia["image"] | null = null;
  if (targets.expo.some(drawsActivity)) {
    try {
      cover = await ctx.tx.transaction((tx) => pushCover({ ...ctx, tx }, notification));
    } catch (error) {
      console.error("[theta-jobs] push cover lookup failed; sending the push without it", error);
    }
  }
  return { targets, unread, cover };
}

/**
 * Deliver one notification to every device one user has.
 *
 * The notification is re-read first, and a missing row STOPS the job. The
 * push is enqueued after the commit (service.ts `enqueuePush`), so the row is
 * normally there; the re-read is what still catches the fallback path that
 * enqueues inside the transaction, and a notification deleted since.
 *
 * A SIGNUP KIND IS HELD (OSO-1271 §3, `push-hold.ts`): when a push for the
 * row's hold key went out within the hour, this one waits for the summary.
 */
export async function runPushJob(
  data: PushJobData,
  now: Date = new Date(),
): Promise<PushJobResult> {
  const prepared = await notificationsRepo.withSystemData(async (ctx) => {
    const notification = await notificationsRepo.findNotificationForJob(
      ctx,
      data.notificationId,
    );
    if (!notification) return null;
    // Read before the push went (a held DM read on another device, OSO-1102,
    // or a retry): waking a device for it would only be noise.
    if (notification.read) return "read" as const;

    const key = holdKeyOf(notification);
    // Already stamped: this is pg-boss retrying a job whose send failed after
    // its commit. Held now, it would wait for a summary that skips stamped
    // rows, so it is sent again, as any retry was before the hold.
    const retry = key != null && (await notificationsRepo.pushedAtForJob(ctx, notification.id)) != null;
    if (key && !retry) {
      // Held until this transaction ends: see `holdLockId`.
      await notificationsRepo.lockHoldKeyForJob(ctx, key);
      const last = await notificationsRepo.lastPushedAtForJob(ctx, key);
      const waitMs = last
        ? last.getTime() + PUSH_SUMMARY_WINDOW_MINUTES * 60_000 - now.getTime()
        : 0;
      if (waitMs > 0) {
        await notificationsRepo.markHeldForJob(ctx, notification.id, now);
        // Inside the transaction, not after it: a summary that failed to
        // enqueue after the commit would leave this row held for ever, a
        // signup that never reaches the phone. Enqueued here, a failure rolls
        // the hold back and pg-boss retries the whole job.
        await enqueue(
          QUEUES.pushSummary,
          { ...key },
          { startAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)) },
        );
        return "held" as const;
      }
    }
    // Every row that goes out is stamped, held kind or not: `pushed_at` is
    // also what tells an Android which of its pushes a read can take out of
    // the shade (`readAmongLatestPushed`, OSO-1485). A retry keeps its first
    // stamp (`markPushedForJob` sets only an empty one).
    if (!retry) await notificationsRepo.markPushedForJob(ctx, [notification.id], now);

    return { notification, ...(await pushDeliveryFor(ctx, data.userId, notification)) };
  });

  if (!prepared) return { ...EMPTY_PUSH_RESULT, skipped: "gone" };
  if (prepared === "read" || prepared === "held") return { ...EMPTY_PUSH_RESULT, skipped: prepared };
  const { notification, ...delivery } = prepared;
  return sendToDevices(notification, data.userId, delivery, now);
}

export interface PushSummaryJobData {
  userId: number;
  notificationType: number;
  eventId: number | null;
}

export interface PushSummaryJobResult extends Omit<PushJobResult, "skipped"> {
  skipped?: PushJobResult["skipped"] | "nothing" | "not-now";
  /** The held rows this run settled, sent or not. */
  covered: number;
  /** A send job was written for them (`runPushSummarySendJob`): the counts above are its to report. */
  queued: boolean;
}

/** One settled summary: its newest row, and the other held people as the push names them. */
export interface PushSummarySendJobData {
  userId: number;
  notificationId: number;
  otherActorCount: number;
  otherActorNames: string[];
}

/**
 * The one push for every signup `runPushJob` held back this hour (OSO-1271 §3).
 *
 * It names the held rows only, not the whole bell row (which for invites
 * never expires): the newest one's actor and the other held people. Read
 * since, they are not news. Under the key's lock, so a push job cannot hold
 * a row between the read and the stamp, and the rows it stamps are the rows
 * it read. A second summary job for the same key finds them stamped and
 * sends nothing.
 *
 * IT SETTLES THE SUMMARY AND SENDS NOTHING ITSELF (OSO-1616). The stamp and
 * the job that sends (`runPushSummarySendJob`) are written by one
 * transaction, so there is no stamped summary without its send: this job used
 * to ask the push services itself after its commit, and a worker that stopped
 * in between, or a read that failed while the push was being built, left a
 * retry with nothing to send.
 */
export async function runPushSummaryJob(
  data: PushSummaryJobData,
  now: Date = new Date(),
): Promise<PushSummaryJobResult> {
  const key = { userId: data.userId, notificationType: data.notificationType, eventId: data.eventId };
  const prepared = await notificationsRepo.withSystemData(async (ctx) => {
    await notificationsRepo.lockHoldKeyForJob(ctx, key);
    const held = await notificationsRepo.heldRowsForJob(ctx, key);
    const [newest] = held;
    if (!newest) return null;
    const allowed = await pushAllowedNow(ctx, newest, now);
    // Stamped either way: a summary that may not go now (quiet hours, the kind
    // switched off) is not sent later either, as any push in quiet hours is
    // not. The bell and the email still have the rows.
    await notificationsRepo.markPushedForJob(ctx, held.map((r) => r.id), now);
    if (allowed) {
      const others = distinctOtherActors(newest, held.slice(1));
      // The transaction's last statement, and a failure rolls the stamp back:
      // pg-boss then retries this job with the rows still held.
      await enqueueInTx(ctx, QUEUES.pushSummarySend, {
        userId: data.userId,
        notificationId: newest.id,
        otherActorCount: others.count,
        otherActorNames: others.names,
      } satisfies PushSummarySendJobData);
    }
    return { covered: held.length, allowed };
  });

  if (!prepared) return { ...EMPTY_PUSH_RESULT, skipped: "nothing", covered: 0, queued: false };
  if (!prepared.allowed) {
    return { ...EMPTY_PUSH_RESULT, skipped: "not-now", covered: prepared.covered, queued: false };
  }
  return { ...EMPTY_PUSH_RESULT, covered: prepared.covered, queued: true };
}

/**
 * Send one summary push `runPushSummaryJob` settled.
 *
 * NEVER TWICE, AND THAT IS STILL THE CHOICE (OSO-1271): a lost summary costs
 * one buzz while the bell lists every signup; a double one would cost a buzz
 * per retry. A push service cannot be asked "did you get this", so the job
 * TAKES its summary in a commit of its own (`takeSummarySendForJob`) right
 * before the first device is asked, and a run that finds it taken sends
 * nothing. So pg-boss may retry this job freely:
 *
 *   - everything before the take (the row, the devices, the badge, the cover,
 *     building the push) can fail or die and the retry sends;
 *   - from the take on, nothing is sent again. What can go wrong there is a
 *     worker that dies, or a throw from the bookkeeping `sendToDevices` does
 *     after each answer (recording a success or an error, removing a device
 *     that is gone): the devices not yet asked are never asked. A push
 *     service's own failure is not in this: it is an outcome, not a throw,
 *     and was never retried.
 *
 * IT ASKS AGAIN WHAT THE SUMMARY JOB ASKED, because it can run long after it
 * (a retry's backoff, a rolling deploy): a row read since, quiet hours begun,
 * the kind or the event switched off. A no is final, as it is there: the job
 * ends without sending and nothing sends the summary later.
 */
export async function runPushSummarySendJob(
  data: PushSummarySendJobData,
  now: Date = new Date(),
): Promise<PushJobResult> {
  const prepared = await notificationsRepo.withSystemData(async (ctx) => {
    const newest = await notificationsRepo.findNotificationForJob(ctx, data.notificationId);
    if (!newest) return "gone" as const;
    if (newest.read) return "read" as const;
    if (!(await pushAllowedNow(ctx, newest, now))) return "not-now" as const;
    return { newest, delivery: await pushDeliveryFor(ctx, data.userId, newest) };
  });
  if (typeof prepared === "string") return { ...EMPTY_PUSH_RESULT, skipped: prepared };
  return sendToDevices(
    { ...prepared.newest, otherActorCount: data.otherActorCount, otherActorNames: data.otherActorNames },
    data.userId,
    prepared.delivery,
    now,
    () => notificationsRepo.withSystemData((ctx) => notificationsRepo.takeSummarySendForJob(ctx, data.notificationId)),
  );
}

/**
 * The other held people, once each: how many, and the names of those who have
 * one. A member who signs up for an
 * event, changes their mind and signs up again is one person, and not the
 * newest row's actor a second time. A row that names nobody (a report to
 * Theta's staff) is its own piece of news, so it counts by itself.
 */
function distinctOtherActors(
  newest: NotificationRow,
  others: NotificationRow[],
): { count: number; names: string[] } {
  const who = (row: NotificationRow) =>
    row.actorId != null
      ? `id:${row.actorId}`
      : row.data["display_name"] == null
        ? `row:${row.id}`
        : `name:${String(row.data["display_name"])}`;
  const seen = new Set([who(newest)]);
  const names: string[] = [];
  for (const row of others) {
    if (seen.has(who(row))) continue;
    seen.add(who(row));
    const stored = row.data["display_name"];
    const name = typeof stored === "string" && stored !== "" ? stored : row.actorName;
    // A nameless actor is still counted ("og 1 anden"), never named as "".
    if (name) names.push(name);
  }
  return { count: seen.size - 1, names };
}

/**
 * Build the push for this recipient and send it to each of their devices,
 * pruning the ones the push services say are gone. Shared by the push job and
 * the summary's send job, so a summary reaches a device exactly as a push would.
 *
 * `take` is asked once the push is built and before the first device is: false
 * means an earlier run already went this far, and nothing is sent.
 */
async function sendToDevices(
  notification: NotificationRow & Pick<NotificationLike, "otherActorCount" | "otherActorNames">,
  userId: number,
  { targets, unread, cover }: PushDelivery,
  now: Date,
  take?: () => Promise<boolean>,
): Promise<PushJobResult> {
  if (targets.web.length === 0 && targets.expo.length === 0) {
    return { ...EMPTY_PUSH_RESULT, skipped: "no-devices" };
  }

  const built = await buildJobPushPayload(notification, userId, targets.locale, cover);
  const payload = namePayloadMentions(
    built,
    await resolveMentionLabels(
      [built.title, built.body, built.data.comm?.title, built.data.comm?.text],
      targets.locale,
    ),
  );
  const serialized = JSON.stringify(payload);
  if (take && !(await take())) return { ...EMPTY_PUSH_RESULT, skipped: "sent" };
  const result: PushJobResult = { ...EMPTY_PUSH_RESULT };

  // web push, one device at a time, failures contained per device.
  for (const target of targets.web) {
    const outcome = await sendWebPush(
      {
        endpoint: target.endpoint,
        p256dh: target.p256dhKey,
        auth: target.authKey,
      },
      serialized,
    );

    await notificationsRepo.withSystemData(async (ctx) => {
      if (outcome.gone) {
        await notificationsRepo.deleteWebPushSubscriptionForJob(ctx, target.id);
        result.webPruned += 1;
        return;
      }
      if (outcome.error) {
        const pruned = await notificationsRepo.recordPushErrorForJob(
          ctx,
          target.id,
          now,
        );
        result.webFailed += 1;
        if (pruned) result.webPruned += 1;
        return;
      }
      await notificationsRepo.recordPushSuccessForJob(ctx, target.id);
      result.webSent += 1;
    });
  }

  // expo, one batch per shape of the push: a face or a cover only to a device
  // that draws them (`activity-push.ts#drawsActivity`), a group chat's
  // reaction headed by the chat on an iPhone (`dm-push.ts#forIphone`,
  // OSO-1177), and every other token exactly the push it got before.
  if (targets.expo.length > 0) {
    const plain = withoutActivity(payload);
    const iphone = forIphone(payload);
    const shapeFor = (t: (typeof targets.expo)[number]) =>
      t.platform === "ios" ? iphone : drawsActivity(t) ? payload : plain;
    const batches = await Promise.all(
      [...new Set(targets.expo.map(shapeFor))].map((shape) =>
        sendExpoPush(
          targets.expo.filter((t) => shapeFor(t) === shape).map((t) => t.expoToken),
          shape,
          { badge: unread },
        ),
      ),
    );
    const outcomes = batches.flat();

    const unregistered = outcomes.filter((o) => o.unregistered);
    result.expoSent = outcomes.filter((o) => o.ok).length;
    result.expoPruned = unregistered.length;

    if (unregistered.length > 0) {
      await notificationsRepo.withSystemData(async (ctx) => {
        for (const outcome of unregistered) {
          await notificationsRepo.deleteExpoPushSubscriptionForJob(
            ctx,
            outcome.expoToken,
          );
        }
      });
    }
  }

  return result;
}

// Email bundling

/**
 * The types a visit to the platform SHOWS: the bell's, and a direct message
 * (the inbox badge) — less the event types that follow an RSVP. They joined
 * the bell (OSO-991) so a swiped-away push can be found again, not because a
 * visit means the member took in that their event was cancelled or moved:
 * they are still mailed unless read, as before.
 */
const SEEN_ON_PLATFORM_TYPE_IDS: ReadonlySet<number> = new Set([
  ...BELL_TYPE_IDS.filter((id) => !RSVP_FOLLOWING_EVENT_TYPE_IDS.has(id)),
  NOTIFICATION_TYPES.directMessage,
]);

export interface EmailJobResult {
  queued: number;
  mailed: number;
  /** Taken from the queue, then not mailed: read, or looked past on-platform, in the meantime. */
  dropped: number;
}

/**
 * Mail one user what is waiting for them — once the OLDEST of it has waited an
 * hour (EMAIL_DELAY_MINUTES). Every queued notification schedules this job for
 * an hour after itself; the run that finds the oldest row due takes the WHOLE
 * queue, young rows included, and the later runs find nothing due and do
 * nothing. So an email is up to date when it goes, and two emails are never
 * less than an hour apart: the next one needs a row queued after this one.
 *
 * TWO KINDS OF NOTIFICATION ARE DROPPED, and dropping them is the entire point
 * of the hour's delay — mailing somebody about a comment they replied to forty
 * minutes ago is how an app teaches people to filter its mail:
 *
 *   - the ones they have READ;
 *   - the ones they have been ON THE PLATFORM SINCE (`users.last_seen_at`
 *     later than the notification), read or not — but only a type with an
 *     unread marker to be seen (`SEEN_ON_PLATFORM_TYPE_IDS`). They saw the
 *     bell or the inbox had something in it, and that is good enough; the
 *     email would only repeat it. `last_seen_at` is stamped at most once a
 *     minute (src/auth/session.ts), so a visit in the first minute after the
 *     notification can go uncounted — which errs toward sending.
 *
 * TAKEN, THEN SENT, AND THE TAKING IS KEPT (OSO-1616 #14). The queue is moved
 * into a `notification_email_batches` row before anything is read or built
 * (`takeEmailBatchForJob`), and every way this run can end is written on it:
 *
 *   - a read or the build THROWS: the bundle is held until its next attempt is
 *     due (1, 5, then 15 minutes on) and this job queues itself for then. The
 *     bundle's own count drives the retries, not pg-boss's, whose few would
 *     also be spent by a run that failed before it got here. After
 *     `EMAIL_BATCH_MAX_ATTEMPTS` runs it is `failed` and the member's later
 *     mail goes out without it: no poison row in every later bundle;
 *   - the worker STOPS before the send: the bundle stays `pending`, its lease
 *     runs out, and the next run for the member sends it;
 *   - nothing to say, no address, mail switched off: `skipped`, with the
 *     reason, and never retried;
 *   - the transport is called AT MOST ONCE per bundle. It is stamped `sending`
 *     first; a transport that throws closes it as `failed` (`send_error`), and
 *     a worker that dies inside the call leaves it `sending`, which a later
 *     run closes as `send_interrupted` without sending. Either may have
 *     reached the member, and a lost bundle is cheaper than the same mail
 *     twice (the choice the signup summary makes too).
 */
export async function runEmailJob(
  data: { userId: number },
): Promise<EmailJobResult> {
  const nothing: EmailJobResult = { queued: 0, mailed: 0, dropped: 0 };
  // This run is active, so its own job does not hold the member's slot; a job
  // already waiting for the member does, and may be queued for later (a
  // notification since this run's take waits an hour). `pullEarlier` moves
  // that one up instead, so a one-minute retry stays a one-minute retry.
  const comeBackIn = (seconds: number) =>
    enqueue(QUEUES.emailFlush, { userId: data.userId }, { startAfterSeconds: seconds, pullEarlier: true });

  const { taken: batch, gaveUp, nextDueInSeconds } = await notificationsRepo.withSystemData((ctx) =>
    notificationsRepo.takeEmailBatchForJob(ctx, data.userId, EMAIL_DELAY_MINUTES),
  );
  // Reported here, after the take has committed the close.
  if (gaveUp) reportEmailBatchGivenUp(gaveUp.batchId, data.userId, gaveUp.reason);
  if (batch == null) {
    // Rows queued while this run was waiting had their own sends dropped for
    // it, and none is due yet: the run that sends them is this one's to queue.
    if (nextDueInSeconds != null) await comeBackIn(nextDueInSeconds + 5);
    return nothing;
  }
  if ("busyForSeconds" in batch) {
    // Another run holds the member's bundle, or its next attempt is not due.
    // Usually somebody is already coming for it; if that somebody died, the
    // job that has to is this one.
    await comeBackIn(batch.busyForSeconds + 5);
    return nothing;
  }
  // This run may have been the only job of something queued since the bundle
  // was first taken, and it is spending itself on the bundle: one comes back
  // for the rest, an hour after this mail at the earliest.
  // Best effort: failing it must not cost the bundle this attempt. Those rows
  // are then picked up after the member's next notification, whose send finds
  // no job waiting.
  if (batch.leavesQueued) {
    await comeBackIn(EMAIL_DELAY_MINUTES * 60).catch((error) => {
      // eslint-disable-next-line no-console
      console.error(`[theta-jobs] email follow-up for user ${data.userId} not queued:`, error);
    });
  }

  let bundle: Awaited<ReturnType<typeof composeEmailBundle>>;
  try {
    bundle = await composeEmailBundle(data.userId, batch.notificationIds);
  } catch (error) {
    let wait: number | null;
    try {
      const released = await notificationsRepo.withSystemData((ctx) =>
        notificationsRepo.releaseEmailBatchForJob(ctx, batch),
      );
      // Another run took the bundle while this one was slow: theirs now, to
      // retry, to count and to report.
      if (!released.held) return nothing;
      wait = released.wait;
      if (wait != null) await comeBackIn(wait + 5);
    } catch (releaseError) {
      // The database or the queue is what is down. The build's error is
      // thrown, so pg-boss's retry comes back: it finds the bundle held and
      // queues itself for its turn.
      // eslint-disable-next-line no-console
      console.error(
        `[theta-jobs] email bundle ${batch.id} for user ${data.userId}: could not release it or queue its retry:`,
        releaseError,
      );
      throw error;
    }
    if (wait == null) {
      reportEmailBatchGivenUp(batch.id, data.userId, "attempts_exhausted", error);
    } else {
      // eslint-disable-next-line no-console
      console.warn(
        `[theta-jobs] email bundle ${batch.id} for user ${data.userId} failed on attempt ${batch.attempts} of ${notificationsRepo.EMAIL_BATCH_MAX_ATTEMPTS}, again in ${wait} s:`,
        error,
      );
    }
    return nothing;
  }
  const { queued, kept } = bundle;

  if (bundle.message == null) {
    await notificationsRepo.withSystemData((ctx) =>
      notificationsRepo.finishEmailBatchForJob(ctx, batch, "pending", {
        status: "skipped",
        reason: bundle.skipped,
      }),
    );
    return { queued, mailed: 0, dropped: queued };
  }

  const mine = await notificationsRepo.withSystemData((ctx) =>
    notificationsRepo.markEmailBatchSendingForJob(ctx, batch),
  );
  // This run outlived its lease and another has the bundle now: theirs to send.
  if (!mine) return nothing;

  // Delivered here rather than re-queued onto `theta.mail`: this job IS the
  // deferral. Its whole purpose is that it runs after the bundling window,
  // off the request path, so a second hop would buy nothing and cost a
  // second chance to lose the message.
  let sent: boolean;
  try {
    sent = await deliverEmail(bundle.message);
  } catch (error) {
    // Said and reported BEFORE the write below, which can fail too. Not
    // rethrown: a retry would find nothing to do and succeed, and the failure
    // would never surface.
    reportEmailBatchGivenUp(batch.id, data.userId, "send_error", error);
    await notificationsRepo.withSystemData((ctx) =>
      notificationsRepo.finishEmailBatchForJob(ctx, batch, "sending", {
        status: "failed",
        reason: "send_error",
      }),
    );
    return { queued, mailed: 0, dropped: queued - kept };
  }
  await notificationsRepo.withSystemData((ctx) =>
    notificationsRepo.finishEmailBatchForJob(
      ctx,
      batch,
      "sending",
      sent
        ? { status: "sent" }
        : // `deliverEmail` refused: the kill switch, a reserved `.invalid` address, or
          // (stage) a recipient outside THETA_MAIL_ALLOWED_DOMAINS.
          { status: "skipped", reason: emailsEnabled() ? "undeliverable_address" : "emails_disabled" },
    ),
  );
  return { queued, mailed: sent ? 1 : 0, dropped: queued - kept };
}

/** How far back the sweep looks; see `overdueEmailMembersForJob`. */
export const EMAIL_FLUSH_SWEEP_HOURS = 6;

/**
 * Queue a flush, due now, for every member whose queued rows are past their
 * hour and have no flush coming. The window comment in service.ts says how a
 * flush can go missing; this finds it within ten minutes.
 */
export async function runEmailFlushSweepJob(): Promise<{ members: number }> {
  const members = await notificationsRepo.withSystemData((ctx) =>
    notificationsRepo.overdueEmailMembersForJob(ctx, EMAIL_DELAY_MINUTES, EMAIL_FLUSH_SWEEP_HOURS),
  );
  // Sorted for the same reason `scheduleEmailFlush` sorts. A member with a
  // later job waiting (a notification since the lost one) has it moved up:
  // the lost row is due now, not when that one would have run.
  members.sort((a, b) => a - b);
  await enqueueMany(QUEUES.emailFlush, members.map((userId) => ({ userId })), { pullEarlier: true });
  return { members: members.length };
}

/**
 * A bundle given up unsent is said out loud, once: a log line and an error
 * report. Ids only, never an address. `cause` is what threw, when something
 * did; a give-up decided at the take has none and reports the line itself.
 */
function reportEmailBatchGivenUp(batchId: number, userId: number, reason: string, cause?: unknown): void {
  const line = `[theta-jobs] email bundle ${batchId} for user ${userId} given up: ${reason}`;
  // eslint-disable-next-line no-console
  if (cause === undefined) console.error(line);
  // eslint-disable-next-line no-console
  else console.error(line, cause);
  reportError(cause ?? new Error(line), { where: `job:${QUEUES.emailFlush}` });
}

/**
 * Read a bundle's notifications and its recipient and build the one mail, or
 * say why there is none. Sends nothing and writes nothing, so it can be run
 * again after it throws.
 */
async function composeEmailBundle(
  userId: number,
  notificationIds: number[],
): Promise<
  { queued: number; kept: number } &
    ({ message: ComposedEmail; skipped?: never } | { message: null; skipped: string })
> {
  const data = { userId };
  const pending = await notificationsRepo.withSystemData((ctx) =>
    notificationsRepo.emailBatchRowsForJob(ctx, notificationIds),
  );
  const skip = (skipped: string) => ({ queued: pending.length, kept: 0, message: null, skipped });

  const recipient = await notificationsRepo.withSystemData((ctx) =>
    notificationsRepo.deliveryContextForJob(ctx, {
      userId: data.userId,
      groupId: null,
    }),
  );
  const seenAt = recipient.lastSeenAt?.getTime() ?? 0;
  // A row kept out of the bell ("I appen" off, OSO-1298) was never shown by a
  // visit. A direct message is the exception: the inbox lists it either way.
  const shownByVisit = (row: (typeof pending)[number]) =>
    SEEN_ON_PLATFORM_TYPE_IDS.has(row.notificationType) &&
    (row.inBell || row.notificationType === NOTIFICATION_TYPES.directMessage);
  const unseen = pending.filter(
    (row) => !row.read && (row.createdAt.getTime() >= seenAt || !shownByVisit(row)),
  );

  if (unseen.length === 0) return skip("nothing_unseen");
  if (!recipient.email) return skip("no_address");

  // In the RECIPIENT's language (docs/i18n/README.md): a job has no request.
  const built: PushPayload[] = withLocale(recipient.locale, () =>
    unseen.map((row) =>
      buildPushPayload({
        id: row.notificationId,
        notificationType: row.notificationType,
        rootPostId: row.rootPostId,
        postId: row.postId,
        groupId: row.groupId,
        data: row.data,
      }),
    ),
  );

  // ONE lookup for the whole bundle, not one per notification (OSO-445).
  const labels = await resolveMentionLabels(
    built.flatMap((p) => [p.title, p.body]),
    recipient.locale,
  );
  // A conversation's messages are one block, in the order they were written
  // (OSO-1050). Not an "added you" row, which says something else, and not a
  // row that cannot say whose or where (a deleted sender, no conversation).
  // A still-gated request stays one block per sender under its sentence, as
  // before: no title, no text, nothing the gate is withholding.
  const dmOf = (row: (typeof unseen)[number]) =>
    row.notificationType === NOTIFICATION_TYPES.directMessage &&
    !row.data.added &&
    row.actorId != null &&
    typeof row.data.conversation_id === "number"
      ? { conversationId: row.data.conversation_id, actorId: row.actorId, gated: row.data.gated === true }
      : null;
  const titles = await dmEmailTitles(
    unseen.flatMap((row) => {
      const dm = dmOf(row);
      return dm && !dm.gated ? [dm.conversationId] : [];
    }),
    data.userId,
    recipient.locale,
  );
  const payloads: EmailPayload[] = withLocale(recipient.locale, () =>
    built.flatMap((p, i) => {
      const row = unseen[i]!;
      // The mail carries no message text (OSO-1365): not from any 1016 row, a conversation's or not.
      const named =
        row.notificationType === NOTIFICATION_TYPES.directMessage
          ? { ...namePayloadMentions(p, labels), body: "" }
          : namePayloadMentions(p, labels);
      const dm = dmOf(row);
      if (!dm) return [named];
      if (dm.gated) return [{ ...named, mergeKey: `dm-request:${dm.actorId}:${dm.conversationId}` }];
      // Deleted within the hour: `app_scrub_deleted_message` drops the key
      // itself, where a message with no text keeps an empty one.
      if (!("excerpt" in row.data)) return [];
      const display = typeof row.data.display_name === "string" ? row.data.display_name.trim() : "";
      const name = clip(firstName(display ? localStoredName(display) : null), NAME_LIMIT);
      const event = membershipLine(row.data, name);
      // The reader's own message is not news to them: neither named nor counted.
      if (dm.actorId === data.userId && event == null) return [];
      return [{
        ...named,
        mergeKey: `dm:${dm.conversationId}`,
        chat: {
          // No title to be had: the sentence still says who and where.
          conversation: titles.get(dm.conversationId) ?? named.title,
          sender: name,
          senderId: dm.actorId,
          event,
        },
      }];
    }),
  );

  const to = recipient.email;
  const message = withLocale(recipient.locale, () =>
    buildNotificationEmail(payloads, to, data.userId),
  );
  if (!message) return skip("nothing_to_say");
  return { queued: pending.length, kept: unseen.length, message };
}

// Daily digest

/** Post clusters — a post and its new comments — printed per digest. */
const DIGEST_MAX_CLUSTERS = 8;
/** Comments printed inside one cluster before "+N kommentarer mere". */
const DIGEST_MAX_COMMENTS_PER_CLUSTER = 3;
/**
 * Rows read to DISCOVER the clusters and order them.
 *
 * NOT `8 * 2` as it was (`DIGEST_MAX_PER_SECTION * 2`), because a row is no
 * longer a section entry: eight full clusters are eight posts plus their
 * comments, and sixteen rows can be four posts with three comments each. One
 * post plus its printable comments per cluster is the number that lets the cap
 * actually be reached.
 *
 * NOTHING IS COUNTED OFF THIS CAP. The three comments a cluster prints and the
 * "+ N kommentarer mere" under them come from `digestClusterCommentsFor`,
 * which counts per root — so this limit decides which posts the digest talks
 * about and never how much of a conversation it claims to have seen.
 */
const DIGEST_FETCH_LIMIT = DIGEST_MAX_CLUSTERS * (DIGEST_MAX_COMMENTS_PER_CLUSTER + 1);
const DIGEST_MAX_EVENTS = 8;
const DIGEST_UPCOMING_DAYS = 14;
const DIGEST_EXCERPT_LENGTH = 180;
/** The plugin's `context_strip` snippet length (`digest_mailer.rb:178`). */
const DIGEST_CONTEXT_SNIPPET_LENGTH = 70;

export interface DigestJobResult {
  hour: number;
  candidates: number;
  mailed: number;
}

/**
 * Runs every hour and mails the members who asked for THIS hour.
 *
 * Two populations, and the second is the one the plugin's comment begged its
 * reader not to forget: a member who has never opened the settings page has no
 * preferences row at all, inherits the defaults, and must be included at the
 * default hour. Most members are in that second population.
 */
export async function runDigestJob(
  now: Date = new Date(),
): Promise<DigestJobResult> {
  /**
   * THE PLATFORM'S local hour, and it now governs only the IMPLICIT
   * population — the members with no preferences row, who have no zone of
   * their own to be read in. Everybody with a row is matched against THEIR
   * zone, inside the query (§1.13/QN3, see `usersDueForDigestForJob`).
   *
   * It stays in the result because a caller asking "which sweep was this"
   * means the sweep, and the sweep is hourly on the platform clock.
   */
  const hour = localHour(now);

  const candidates = await notificationsRepo.withSystemData((ctx) =>
    notificationsRepo.usersDueForDigestForJob(ctx, {
      now,
      defaultHourNow: hour,
      defaultHour: DEFAULT_PREFERENCES.digestHour,
      defaultDigestOn: DEFAULT_PREFERENCES.dailyDigest,
      /**
       * What a row whose own zone this server no longer recognises falls back
       * to — the same zone the IMPLICIT population is matched in, so the two
       * halves of the sweep cannot answer for different clocks.
       */
      fallbackZone: notificationsConfig().THETA_LOCAL_TIME_ZONE,
    }),
  );

  let mailed = 0;
  for (const userId of candidates) {
    if (await runDigestForUser(userId, now)) mailed += 1;
  }
  return { hour, candidates: candidates.length, mailed };
}

/**
 * One member's digest. Exported so a test — and an admin debugging "why did I
 * not get mine" — can run exactly the same code for one person.
 *
 * The content is read AS THAT MEMBER (`withData({id: userId})`), not as the
 * system: same visibility predicate, same RLS policies, same rows they would
 * see in the app. A digest is the easiest place in a system to leak a private
 * group, because it is assembled by a process with no user in front of it.
 */
export async function runDigestForUser(
  userId: number,
  now: Date = new Date(),
): Promise<boolean> {
  const lastDigestAt = await notificationsRepo.withSystemData((ctx) =>
    notificationsRepo.lastDigestAtForJob(ctx, userId),
  );

  // The sweep runs hourly; a deploy or a retry can fire it twice within
  // minutes. Half an hour is comfortably inside that and comfortably outside
  // a legitimate daily send.
  if (
    lastDigestAt &&
    now.getTime() - lastDigestAt.getTime() < DIGEST_DEDUP_MINUTES * 60_000
  ) {
    return false;
  }

  const recipient = await notificationsRepo.withSystemData((ctx) =>
    notificationsRepo.deliveryContextForJob(ctx, { userId, groupId: null }),
  );
  if (!recipient.email) return false;

  // Everything since they last looked, or since their last digest, whichever
  // is more recent — and never more than a day's worth.
  const since = new Date(
    Math.max(
      recipient.lastSeenAt?.getTime() ?? 0,
      lastDigestAt?.getTime() ?? 0,
      now.getTime() - 24 * 3600_000,
    ),
  );

  const { clusters, events, cards } = await withData({ id: userId, isStaff: false }, async (ctx) => {
    /**
     * Muted groups AND groups ticked out of the digest specifically — one
     * list, because the digest has one question to ask (OSO-395, see
     * `digestExcludedGroupIdsForJob`).
     *
     * PASSED TO THE FIRST READ ONLY, and that is what covers all three: the
     * two below are fetched by id from rows this one returned, over a thread
     * whose posts all carry the same `group_id`. Each says so where it is
     * defined; `test/notification-jobs.test.ts` drives an old thread in an
     * excluded group through all three.
     */
    const excludedGroupIds = await notificationsRepo.digestExcludedGroupIdsForJob(
      ctx,
      userId,
    );
    const rows = await notificationsRepo.digestPostsFor(ctx, {
      since,
      limit: DIGEST_FETCH_LIMIT,
      excludedGroupIds,
    });

    /**
     * THREE READS, EACH ANSWERING ONE QUESTION, and the order matters.
     *
     *   1. what happened, newest first        `digestPostsFor`      (above)
     *   2. what the comment clusters hang on  `digestRootPostsFor`
     *   3. how the conversation opened, and
     *      how much of it there is            `digestClusterCommentsFor`
     *
     * (2) is the plugin's second batched read (`digest_mailer.rb:69-74`): the
     * roots of new comments that are not themselves new posts become the muted
     * context strip, which is the whole point of the issue — a comment with no
     * post above it does not say what it is a comment on.
     */
    const candidates = clusterDigestPosts(rows);
    const roots = await notificationsRepo.digestRootPostsFor(
      ctx,
      candidates.filter((c) => !c.post).map((c) => c.rootId),
    );
    const rootsById = new Map(roots.map((r) => [r.id, r]));

    /**
     * A CLUSTER WITH NO ROOT IS DROPPED, not rendered empty.
     *
     * Deletes and hides do not cascade to comments, so a live comment under a
     * post that has since been hidden or removed still arrives in (1) — and
     * used to produce a cluster with neither a lead card nor a context strip:
     * a bare comment with nothing above it, which is the reported bug verbatim
     * plus a quotation from a withdrawn thread. `requireReadableThread` refuses
     * to serve that thread everywhere else; the digest refuses to mail it.
     *
     * Dropped BEFORE the cap, so eight clusters still means eight.
     */
    const clusters = candidates
      .map((c) => ({ ...c, root: rootsById.get(c.rootId) ?? null }))
      .filter((c) => c.post != null || c.root != null)
      .slice(0, DIGEST_MAX_CLUSTERS);

    const comments = await notificationsRepo.digestClusterCommentsFor(ctx, {
      rootIds: clusters.map((c) => c.rootId),
      since,
      perRoot: DIGEST_MAX_COMMENTS_PER_CLUSTER,
    });
    for (const comment of comments) {
      const cluster = clusters.find((c) => c.rootId === comment.rootId);
      if (!cluster) continue;
      cluster.comments.push(comment);
      cluster.commentTotal = comment.clusterTotal;
    }

    const digestEvents = await notificationsRepo.digestEventsFor(ctx, {
      // THE SAME `since` THE POSTS GET, and not `now` (OSO-391). "New events"
      // means the ones that appeared since the member last looked, exactly as
      // it does for posts; `since` as the lower bound of `upcoming` too would
      // instead file an event that started yesterday under "Kommende".
      since,
      now,
      until: new Date(now.getTime() + DIGEST_UPCOMING_DAYS * 86_400_000),
      limit: DIGEST_MAX_EVENTS,
      excludedGroupIds,
    });
    return { clusters, events: digestEvents, cards: await digestCards(ctx, clusters) };
  });

  /**
   * ONE lookup for the whole digest (OSO-445), and it now has to cover the
   * ROOT bodies too — a context strip quotes a post nobody else in this mail
   * quotes, and an unresolved `@[181]` in it would be the one place the fix
   * did not reach. The event sections carry a title and a location, which
   * never hold a mention.
   */
  const labels = await resolveMentionLabels(
    clusters.flatMap((c) => [
      ...(c.post ? [c.post.bodyRaw] : []),
      ...(c.root ? [c.root.bodyRaw] : []),
      ...c.comments.map((comment) => comment.bodyRaw),
    ]),
    recipient.locale,
  );
  const zone = resolveTimeZone(recipient.preferences?.timezone);
  const item = (post: DigestPostRow): DigestItem => {
    const row = digestItem(post, now, zone);
    return { ...row, ...cards.get(post.id), body: applyMentionLabels(row.body ?? "", labels) };
  };

  /**
   * THE DIGEST IS THE ONLY MAIL A NEW EVENT GETS (OSO-391). `eventCreated` is
   * opt-in on push and e-mail alike, so without this section a member who
   * does not open the app is never told an event was created in their group
   * — which is the premise the silencing was approved on.
   *
   * An event that is both new and inside the 14-day window would otherwise be
   * listed twice in one mail — and counted twice in "Der er sket N ting" — so
   * "Kommende" drops what "Nye" already named.
   */
  const createdIds = new Set(events.created.map((e) => e.id));
  const upcomingEvents = events.upcoming.filter((e) => !createdIds.has(e.id));

  /**
   * WHEN FIRST, THEN WHERE (OSO-391): this section is the only mail a new
   * event now produces, so a line carrying the title and the location alone
   * would tell the member something is happening and give them no way to work
   * out whether they can be there.
   *
   * THE DATE GOES IN `meta`, NOT INTO THE BODY, and it is `digestTime` rather
   * than `danishDateTime` (OSO-451). A cluster already has a slot for "when",
   * which every post and comment card in this mail fills, and an event that
   * spelt its date into the body would be the one row whose date sat somewhere
   * else. `digestTime` also reads the date in the RECIPIENT's zone rather than
   * fixing it to Copenhagen — the same reason the post rows are absolute:
   * a digest is sent at 08:00 and read at 19:00.
   */
  const eventCluster = (event: DigestEventRow): DigestCluster => ({
    lead: {
      title: event.title,
      meta: digestTime(event.startsAt, now, zone),
      body: event.location ?? "",
      url: `/begivenheder/${event.id}`,
    },
  });

  const to = recipient.email;
  const message = withLocale(recipient.locale, () =>
    buildDigestEmail(
      [
        ...groupSections(clusters, labels, item),
        // `kind` is what the count line under each heading counts (OSO-527):
        // begivenheder here rather than opslag, and none at all under
        // "Kommende", which is a list of things that have not happened yet.
        { heading: t(emailMessages).digestNewEvents, kind: "events", clusters: events.created.map(eventCluster) },
        {
          heading: t(emailMessages).digestUpcomingEvents,
          kind: "upcoming",
          clusters: upcomingEvents.map(eventCluster),
        },
      ],
      to,
      userId,
    ),
  );

  if (!message) return false;

  const sent = await deliverEmail(message);

  // Stamped even when the transport is disabled: the guard is about "we ran
  // the digest for this member at this hour", not about SMTP.
  await notificationsRepo.withSystemData((ctx) =>
    notificationsRepo.markDigestSentForJob(ctx, userId, now),
  );

  return sent;
}

/**
 * Who wrote it. Anonymous posts show no author, which is the whole feature.
 *
 * NOTHING TO SCRUB HERE (F-4). The digest reads `posts.is_anonymous` off the
 * post itself, at send time, rather than off a notification written earlier —
 * so a post anonymised after the fact is already anonymous by the time this
 * runs, however long ago the activity happened. It is the same "ask the post"
 * rule the notification repository now applies at read time, arrived at from
 * the other direction.
 */
function digestAuthor(post: {
  isAnonymous: boolean;
  authorId: number | null;
  authorName: string | null;
}): string {
  if (post.isAnonymous) return t(sharedMessages).anonymous;
  if (post.authorId == null) return t(emailMessages).digestSomebody;
  // `displayName`'s rule, so a nameless account reads `Bruger {id}` here as it
  // does in the app (`User {id}` in English). The handle it used to fall back
  // to is gone (O-22).
  return localDisplayName({ id: post.authorId, name: post.authorName });
}

/** A post's page: in its group when the row names one, else the short address. */
function postUrl(row: { groupId: number | null }, rootId: number): string {
  return row.groupId != null ? groupPath(row.groupId, `/opslag/${rootId}`) : `/opslag/${rootId}`;
}

/** The post's page, and for a comment the anchor it is displayed at. */
function digestUrl(post: DigestPostRow): string {
  const base = postUrl(post, post.rootId);
  // `#kommentar-{id}`, the same anchor `notificationHref` builds and
  // `CommentThread.tsx` scrolls to. A digest that has just told the reader
  // which post a comment is on should land them on the comment.
  return post.isComment ? `${base}#kommentar-${post.id}` : base;
}

/**
 * A post has no title worth showing — the old system generated a UUID for
 * every one — so the line is who and what they did, and the body is the
 * excerpt.
 *
 * "Vibeke kommenterede", NOT "Vibeke kommenterede i Læsekredsen" (OSO-451): the group
 * is the heading this row sits under now, and repeating it on every card was
 * only ever standing in for a structure the digest did not have.
 */
function digestItem(post: DigestPostRow, now: Date, zone: string): DigestItem {
  const name = digestAuthor(post);
  return {
    title: post.isComment
      ? t(emailMessages).digestCommented(name)
      : t(emailMessages).digestWrote(name),
    meta: digestTime(post.createdAt, now, zone),
    body: excerpt(post.bodyRaw, DIGEST_EXCERPT_LENGTH),
    url: digestUrl(post),
    author: { name, avatar: appUrl(digestAvatar(post, name)) },
    ...(post.isComment || post.replyCount === 0 ? {} : { commentCount: post.replyCount }),
  };
}

/**
 * The face beside the name (OSO-1130), the 96px rendition the web card draws
 * at 32px. An ANONYMOUS post gets the letter of the name it shows, "Anonym",
 * and never its author's photo; a deleted account gets the deleted face.
 */
function digestAvatar(post: DigestPostRow, name: string): string {
  if (post.authorId == null && !post.isAnonymous) return deletedPersonAvatarObject().medium;
  return avatarObject({
    name,
    avatarUploadId: post.isAnonymous ? null : post.authorAvatarUploadId,
  }).medium;
}

type DigestCardExtras = Pick<DigestItem, "image" | "imageCount" | "videoCount" | "audioCount" | "reactions">;

/**
 * WHAT A POST'S CARD SHOWS BESIDE ITS TEXT (OSO-1130): its pictures, videos and
 * sound files, its reactions, and the first picture itself when that may
 * go in a mail.
 *
 * THREE BATCHED STATEMENTS FOR THE WHOLE DIGEST, whatever its size: the
 * feed's own `attachmentsFor` and `reactionCountsFor` over the posts this mail
 * leads with (at most `DIGEST_MAX_CLUSTERS`), and one tier lookup for their
 * first pictures. All as the recipient, like every read above.
 *
 * ONLY A PUBLIC-TIER PICTURE IS LINKED. Its URL is unsigned and immutable. A
 * private group's is signed for an hour or two (`MEDIA_SIGNED_WINDOW_SECONDS`),
 * so it would be broken by the time a morning digest is read, and a longer
 * signature would put a private photo in every forwarded mail. Those posts say
 * how many pictures they have instead.
 */
async function digestCards(
  ctx: DataContext,
  clusters: DigestPostCluster[],
): Promise<Map<number, DigestCardExtras>> {
  const ids = clusters.flatMap((c) => (c.post ? [c.post.id] : []));
  const [attachments, reactions] = await Promise.all([
    contentRepo.attachmentsFor(ctx, ids),
    contentRepo.reactionCountsFor(ctx, ids),
  ]);
  const ready = (id: number, kind: string) =>
    (attachments.get(id) ?? []).filter((a) => a.kind === kind && a.status === "ready");
  const pictures = new Map(ids.map((id) => [id, ready(id, "image")]));
  const publicIds = await publicTierSet(ctx, [...pictures.values()].map((list) => list[0]?.uploadId));

  return new Map(
    ids.map((id): [number, DigestCardExtras] => {
      const list = pictures.get(id) ?? [];
      const first = list[0];
      const counts = reactions.get(id) ?? [];
      const total = counts.reduce((n, c) => n + c.count, 0);
      const videos = ready(id, "video").length;
      const audio = ready(id, "audio").length;
      return [
        id,
        {
          ...(list.length > 0 ? { imageCount: list.length } : {}),
          ...(videos > 0 ? { videoCount: videos } : {}),
          ...(audio > 0 ? { audioCount: audio } : {}),
          ...(first?.width && first.height && publicIds.has(first.uploadId)
            ? {
                image: {
                  url: appUrl(mediaUrlV1(first.uploadId, "grid", true)),
                  width: first.width,
                  height: first.height,
                },
              }
            : {}),
          // A custom emoji is a picture with a name, not a character: it counts, and is not drawn.
          ...(total > 0
            ? { reactions: { emoji: counts.filter((c) => !c.url).slice(0, 3).map((c) => c.emoji), total } }
            : {}),
        },
      ];
    }),
  );
}

/**
 * CLUSTERS: A POST AND THE COMMENTS ON IT — OSO-451
 *
 * The reported bug: "Vibeke kommenterede i Læsekredsen / Vi ses torsdag" told the reader
 * nothing, because a comment was a row in a flat "Nye kommentarer" list with
 * no post above it. The plugin grouped by group and nested comments under
 * their post (`discourse-plugin/lib/theta/digest_mailer.rb:100-147`); this is
 * that shape, assembled from two reads instead of four.
 */
interface DigestPostCluster {
  rootId: number;
  groupId: number | null;
  groupName: string | null;
  /** The root, when it is itself new. */
  post: DigestPostRow | null;
  /** The root, when it is NOT — what the context strip quotes. */
  root: DigestRootRow | null;
  /** Oldest first: the first few of the cluster's new comments, as written. */
  comments: DigestPostRow[];
  /** ALL of the cluster's new comments, however few of them `comments` holds. */
  commentTotal: number;
  /** Newest activity anywhere in the cluster; what orders everything. */
  newest: number;
}

/**
 * The clusters the digest could talk about, most recently active first — and
 * NOT their contents.
 *
 * `rows` is the newest N things that happened, so it names every cluster worth
 * printing and dates each one correctly (an item newer than anything here
 * would be here). What it does NOT hold is a cluster's opening comments or how
 * many it has, and it never could: those come from `digestClusterCommentsFor`
 * once the caller knows which roots survived.
 */
function clusterDigestPosts(rows: DigestPostRow[]): DigestPostCluster[] {
  const byRoot = new Map<number, DigestPostCluster>();

  for (const row of rows) {
    let cluster = byRoot.get(row.rootId);
    if (!cluster) {
      cluster = {
        rootId: row.rootId,
        groupId: row.groupId,
        groupName: row.groupName,
        post: null,
        root: null,
        comments: [],
        commentTotal: 0,
        newest: 0,
      };
      byRoot.set(row.rootId, cluster);
    }
    // The heading a cluster sits under is the ROOT's group when the root is
    // here; a comment's own row only stands in for it.
    if (!row.isComment) {
      cluster.post = row;
      cluster.groupId = row.groupId;
      cluster.groupName = row.groupName;
    }
    cluster.newest = Math.max(cluster.newest, row.createdAt.getTime());
  }

  /**
   * BY NEWEST ACTIVITY, not by the post's own age — so a week-old post that
   * somebody just replied to outranks a new post nobody has answered. That is
   * the ordering the issue asks for ("the post text muted if the post is old
   * but the comment is new"): the cluster is as fresh as its freshest line.
   */
  return [...byRoot.values()].sort((a, b) => b.newest - a.newest);
}

/**
 * Clusters -> one section per group, most recently active group first, with
 * posts that have no group in a trailing block that carries no heading. There
 * is no "Øvrigt" bucket: inventing a group name for something that is not in a
 * group would be a worse lie than a missing label.
 */
function groupSections(
  clusters: DigestPostCluster[],
  labels: MentionLabels,
  item: (post: DigestPostRow) => DigestItem,
): DigestSection[] {
  // Insertion order IS most-recent-first: `clusters` is already sorted that
  // way, so a group first appears at its newest cluster.
  const buckets = new Map<number | "none", { heading: string; clusters: DigestCluster[] }>();

  for (const cluster of clusters) {
    const key = cluster.groupId ?? "none";
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { heading: (key === "none" ? null : cluster.groupName) ?? "", clusters: [] };
      buckets.set(key, bucket);
    }
    bucket.clusters.push(toDigestCluster(cluster, labels, item));
  }

  const sections = [...buckets.entries()];
  return sections
    .filter(([key]) => key !== "none")
    .concat(sections.filter(([key]) => key === "none"))
    .map(([, bucket]) => bucket);
}

function toDigestCluster(
  cluster: DigestPostCluster,
  labels: MentionLabels,
  item: (post: DigestPostRow) => DigestItem,
): DigestCluster {
  /**
   * THE FIRST THREE, chronologically, and a link for the rest. A digest is a
   * summary of a conversation, so it shows how the conversation opened and
   * says how much more of it there is — silently dropping the tail is what
   * makes a reader think they have seen everything.
   *
   * BOTH NUMBERS COME FROM THE DATABASE, not from the fetch. `comments` is the
   * cluster's OLDEST few (`digestClusterCommentsFor`, `ORDER BY created_at`)
   * and `commentTotal` is its whole count, so the remainder below is the real
   * tail. Taken off the discovery read they were neither: that read returns
   * the NEWEST rows platform-wide, so on a busy post "the first three" were
   * three from the middle and "+ N mere" undercounted by whatever the fetch
   * cap had already dropped.
   */
  const shown = cluster.comments;
  const hidden = Math.max(0, cluster.commentTotal - shown.length);
  const rootUrl = cluster.post
    ? digestUrl(cluster.post)
    : postUrl(cluster.root ?? { groupId: null }, cluster.rootId);

  return {
    ...(cluster.post ? { lead: item(cluster.post) } : {}),
    ...(!cluster.post && cluster.root
      ? { context: contextFor(cluster.root, cluster.rootId, labels) }
      : {}),
    comments: shown.map(item),
    ...(hidden > 0 ? { more: { count: hidden, url: rootUrl } } : {}),
  };
}

/**
 * The muted one-liner above comments on an older post — the plugin's
 * `context_strip` (`digest_mailer.rb:174-182`), ported as it stood: the
 * author's name, ~70 characters of the body, and `"{name}s opslag"` when there
 * is no body to quote (an image-only post, which is common).
 */
function contextFor(
  root: DigestRootRow,
  rootId: number,
  labels: MentionLabels,
): DigestContext {
  const name = digestAuthor(root);
  const body = applyMentionLabels(
    excerpt(root.bodyRaw, DIGEST_CONTEXT_SNIPPET_LENGTH),
    labels,
  );
  return {
    name,
    snippet: body || t(emailMessages).digestPostOf(name),
    url: postUrl(root, rootId),
  };
}

/** A zone `Intl` will accept, falling back to the platform's. */
function resolveTimeZone(zone: string | null | undefined): string {
  const fallback = notificationsConfig().THETA_LOCAL_TIME_ZONE;
  if (!zone) return fallback;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: zone });
    return zone;
  } catch {
    // A zone this build of ICU does not know. `usersDueForDigestForJob` takes
    // a `fallbackZone` for the same case, so it is expected, not exceptional.
    return fallback;
  }
}

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

function zonedParts(at: Date, timeZone: string): ZonedParts {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(at);
  const read = (type: string): number =>
    Number(parts.find((p) => p.type === type)?.value ?? "0");
  return {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    // "24" is how some ICU versions render midnight in hour-cycle h24 — the
    // same guard `localHour` carries.
    hour: read("hour") % 24,
    minute: read("minute"),
  };
}

/**
 * ABSOLUTE TIMES, NOT RELATIVE ONES
 *
 * "i dag kl. 14.32", "i går kl. 09.05", "12. sep. kl. 17.00".
 *
 * The plugin's digest printed "for 3 timer siden" (`digest_mailer.rb:259`),
 * which is right in a feed and wrong in an email: a digest is sent at 08:00
 * and read at 19:00, and by then every relative age in it is a lie the reader
 * has no way to correct. An absolute time is still true tomorrow.
 *
 * READ IN THE RECIPIENT'S OWN ZONE — `notification_preferences.timezone`, the
 * same column the sweep matches their digest hour against (§1.13/QN3) — so the
 * clock in the mail agrees with the clock they read it on. The words are in
 * src/messages/notification-email.ts.
 */
function digestTime(at: Date, now: Date, timeZone: string): string {
  const then = zonedParts(at, timeZone);
  const today = zonedParts(now, timeZone);
  const m = t(emailMessages);
  const clock = m.digestClock(String(then.hour).padStart(2, "0"), String(then.minute).padStart(2, "0"));

  // Civil days apart, counted on the calendar rather than in elapsed hours: at
  // 00:30 the post from 23:00 is "i går", not "for halvanden time siden".
  const day = (p: ZonedParts): number => Date.UTC(p.year, p.month - 1, p.day) / 86_400_000;
  const diff = day(today) - day(then);

  if (diff === 0) return m.digestToday(clock);
  if (diff === 1) return m.digestYesterday(clock);
  // Events are in the future; posts never are.
  if (diff === -1) return m.digestTomorrow(clock);
  return m.digestDate(then.day, then.month, clock);
}

// `excerpt()` used to live here and is now in `modules/content/excerpt.ts`,
// next to `excerptFromHtml`. It moved because it is a pure string function
// three modules need and this one is the background-job module: with it here,
// `producers.ts` had to import `jobs.ts`, which is what stopped `jobs.ts` from
// importing anything that imports the producers. See the broadcast fan-out.

// Event reminders

export interface EventReminderResult {
  events: number;
  notified: number;
}

/**
 * Events starting within the hour, reminded once.
 *
 * The window is "now .. now + 1h" and the job runs every fifteen minutes, so
 * an event is inside the window for four consecutive runs — `reminded_at` is
 * what makes that one reminder rather than four.
 *
 * THE MARKER AND THE ATTENDEES' ROWS COMMIT TOGETHER (OSO-1616). The marker
 * used to be committed first, so that a crash mid-fan-out could not re-notify
 * everyone from the top; what it did instead was remind nobody, ever, because
 * the next run skipped the event. In one transaction a crash or an error
 * leaves neither, and the next run starts the event again with nobody yet
 * told. The marker is still written FIRST and still `WHERE reminded_at IS
 * NULL`: it locks the event's row, so an overlapping run waits for this one
 * and then finds the event taken.
 *
 * WHO IS REMINDED, AND OF WHAT, IS READ AT THE CLAIM. The run lists up to 200
 * events and then works through them, so the list is only ids. The claim
 * checks again that the event is still due (not cancelled, deleted or moved
 * out of the hour since), and the attendees and title are read after it: a
 * "kommer ikke" given meanwhile is honoured and a sign-up is not missed. An
 * event that is no longer due is left unmarked, exactly as if the list had
 * never named it; moved back into the hour later, it is reminded then.
 *
 * `notifyBatch`, NOT ONE `notify()` PER ATTENDEE: the marker holds the
 * event's row lock until the commit, and a sign-up takes the same lock
 * (`SELECT capacity … FOR UPDATE`). Per attendee that was 5 s for 400 people;
 * batched it is a handful of statements whatever the size.
 *
 * The pushes go out after that commit (`enqueuePush`), as they did.
 *
 * ONE EVENT'S FAILURE IS ITS OWN. It rolls back alone, the events after it are
 * still handled, and the run then fails, naming every event that did, so that
 * it is retried and reported once, on its last attempt (`reportJobFailure`).
 */
export async function runEventReminderJob(
  now: Date = new Date(),
): Promise<EventReminderResult> {
  const window = { from: now, to: new Date(now.getTime() + 3600_000) };
  const due = await notificationsRepo.withSystemData((ctx) =>
    notificationsRepo.dueEventReminderIdsForJob(ctx, { ...window, limit: 200 }),
  );

  const { notifyBatch } = await import("./service.ts");
  let notified = 0;
  let events = 0;
  const failures: { eventId: number; error: unknown }[] = [];

  for (const eventId of due) {
    try {
      const created = await notificationsRepo.withSystemData(async (ctx) => {
        const event = await notificationsRepo.claimEventReminderForJob(ctx, eventId, window, now);
        if (!event) return null;
        return notifyBatch(
          ctx,
          [...new Set(event.recipientIds)].map((userId) => ({
            userId,
            notificationType: NOTIFICATION_TYPES.eventReminder,
            groupId: event.groupId,
            data: {
              event_title: event.title,
              event_id: event.id,
              ...(event.groupName ? { group: event.groupName } : {}),
            },
          })),
        );
      });
      if (created == null) continue;
      events += 1;
      notified += created;
    } catch (error) {
      // Logged here with its event; reported once, by the job's own last attempt.
      console.error(`[theta-jobs] event reminder failed for event ${eventId}`, error);
      failures.push({ eventId, error });
    }
  }

  if (failures.length === 1) throw failures[0]!.error;
  if (failures.length > 1) {
    throw new Error(
      `event reminders failed for ${failures.length} events (${failures.map((f) => f.eventId).join(", ")})`,
      { cause: failures[0]!.error },
    );
  }
  return { events, notified };
}

// Temporary bans

/**
 * A temporary ban that has run out is over — which is not the same as the
 * person being a member again. See `expireTempBansForJob`: `restored` went
 * back to the group, `requeued` went back to its approval queue.
 *
 * One UPDATE rather than the plugin's `find_each(&:restore_if_temp_ban_expired!)`
 * — the per-row model callback did nothing the SET clause does not, and a
 * thousand round trips per hour to restore nobody is a thousand round trips.
 */
export async function runExpireTempBansJob(
  now: Date = new Date(),
): Promise<{ restored: number; requeued: number; released: number; ended: number }> {
  return notificationsRepo.withSystemData(async (ctx) => {
    const result = await notificationsRepo.expireTempBansForJob(ctx, now);
    // OSO-1105: up to an hour after the suspension stopped applying, which is
    // the sweep's cadence. The restriction itself ended to the second.
    for (const member of result.ended) {
      await notifyMembershipSuspensionEnded(ctx, member);
    }
    return { ...result, ended: result.ended.length };
  });
}

/**
 * `theta.feedback-linear-sync`, hourly: the admin's sync, over every open
 * linked row, on the BYPASSRLS connection. Nothing to do on a deployment
 * without a Linear key. Pages of 1000 rows, because Linear is asked once per
 * page per 100 distinct issues (`issueStates`): on prod in 2026-12, 4,499
 * rows on 543 issues made about ten requests a run.
 */
export async function runFeedbackLinearSyncJob(): Promise<{ checked: number; moved: number; skipped: number }> {
  const client = currentLinearClient();
  const totals = { checked: 0, moved: 0, skipped: 0 };
  if (!client.configured) return totals;

  let afterId: number | null = null;
  for (;;) {
    const page = await notificationsRepo.withSystemData((ctx) =>
      discoveryRepo.feedbacksAwaitingLinearSyncPage(ctx, { limit: 1000, afterId }),
    );
    const result = await syncLinearStates({
      candidates: page.rows,
      runData: (fn) => notificationsRepo.withSystemData(fn),
      client,
    });
    totals.checked += page.rows.length;
    totals.moved += result.moved.length;
    totals.skipped += result.skipped;
    const last = page.rows[page.rows.length - 1];
    if (!page.hasMore || !last) return totals;
    afterId = last.id;
  }
}

// Monthly member snapshot

/**
 * One row per group per month, so the members-over-time chart keeps growing
 * past the imported historical series.
 *
 * Idempotent through the unique index on (group, date, source): running it
 * twice in a month updates the same rows rather than doubling the series, so a
 * missed month can be backfilled by passing the date.
 */
export async function runMemberSnapshotJob(
  now: Date = new Date(),
): Promise<{ groups: number; capturedOn: string }> {
  const capturedOn = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
  const groups = await notificationsRepo.withSystemData((ctx) =>
    notificationsRepo.snapshotGroupMembersForJob(ctx, capturedOn),
  );
  return { groups, capturedOn };
}

/**
 * Yesterday's row in `daily_stats`, yesterday being a calendar date in
 * `THETA_LOCAL_TIME_ZONE` (the database's own zone is the same, so the
 * snapshot's `created_at::date` agrees). Then, and only then, the Uptime Kuma
 * heartbeat: a night without a row is a night without a ping, which is what
 * alerts. A heartbeat that fails is logged and nothing else; the row is
 * written, and retrying the job would not make Kuma reachable.
 */
export async function runDailyStatsJob(now: Date = new Date()): Promise<{ day: string }> {
  const { THETA_LOCAL_TIME_ZONE: timeZone, THETA_DAILY_STATS_HEARTBEAT_URL: heartbeat } =
    notificationsConfig();
  const day = previousLocalDate(now, timeZone);
  await notificationsRepo.withSystemData((ctx) => dailyStatsRepo.snapshotDailyStats(ctx, day));
  if (heartbeat) {
    try {
      await fetch(heartbeat, { signal: AbortSignal.timeout(10_000) });
    } catch (error) {
      console.error("[theta-jobs] daily-stats heartbeat failed; the row is written", error);
    }
  }
  return { day };
}

/** The calendar date before `now`'s date in `timeZone`, as `YYYY-MM-DD`. Throws on an invalid date. */
function previousLocalDate(now: Date, timeZone: string): string {
  // en-CA formats as YYYY-MM-DD.
  const local = new Intl.DateTimeFormat("en-CA", { timeZone }).format(now);
  const [y, m, d] = local.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

/**
 * "Anbefalet"'s stored half (OSO-1430): every live group's global score,
 * on the system connection — the counts it reads (posts and memberships of
 * private groups included) must not depend on a viewer.
 */
export async function runGroupRankJob(now: Date = new Date()): Promise<{ groups: number }> {
  const groups = await notificationsRepo.withSystemData((ctx) => groupsRepo.recomputeGroupRanks(ctx, now));
  return { groups };
}

// Broadcast fan-out

export interface BroadcastJobData {
  broadcastId: number;
  groupIds: number[];
}

/**
 * The mention half of a fan-out, on the system connection.
 *
 * It lives HERE rather than beside the rest of the fan-out in
 * `modules/discovery/` because `withSystemData` opens the BYPASSRLS
 * connection, and `test/chokepoint.test.ts` confines that to `src/db`,
 * `src/data` and this module — "to run something unfiltered, put it in a job
 * under src/modules/notifications/" is the rule the guard states, and this is
 * that. The work itself is `fanOutBroadcastNotifications`, which takes a context
 * like every other read and decides nothing about who may see what; the reason
 * it needs an unfiltered one is that a broadcast's author cannot read back the
 * posts they just wrote into sub-groups they are not a member of.
 */
export async function runBroadcastMentionFanout(input: {
  broadcastId: number;
  authorId: number;
  title: string | null;
  bodyRaw: string;
  mentionedUserIds: number[];
}): Promise<{ mentionRows: number; notified: number }> {
  return notificationsRepo.withSystemData((ctx) =>
    fanOutBroadcastNotifications(ctx, input),
  );
}

/**
 * One post per target sub-group, authored by the broadcaster, each with its
 * own comment thread.
 *
 * Idempotent per (broadcast, group) through the partial unique index on
 * `posts(broadcast_id, group_id)`, so a retry never double-posts. The plugin
 * needed a whole `theta_broadcast_topics` table plus a topic custom field to
 * answer the same question — the same fact written twice (quirk Q3).
 *
 * It runs on the system connection because the author is an admin of the
 * PARENT group and may not be a member of every sub-group they are
 * broadcasting into; that is the feature, and it is exactly the kind of write
 * RLS is right to refuse from a request.
 *
 * THE BODY AND THE FAN-OUT COME FROM `modules/discovery/broadcast-fanout.ts`,
 * shared with the in-process dispatcher the route uses today. This handler and
 * that one both used to render the markdown with no mention map and call no
 * producer at all — the same defect written twice (F-7) — so the parts that
 * were wrong are now the parts neither of them owns.
 */
export async function runBroadcastFanoutJob(
  data: BroadcastJobData,
): Promise<{ created: number; skipped: number; notified: number }> {
  return notificationsRepo.withSystemData(async (ctx) => {
    const broadcast = await notificationsRepo.findBroadcastForJob(
      ctx,
      data.broadcastId,
    );
    if (!broadcast) return { created: 0, skipped: 0, notified: 0 };

    await notificationsRepo.setBroadcastStatusForJob(ctx, broadcast.id, "processing");

    try {
      const targets = await notificationsRepo.broadcastTargetsForJob(ctx, {
        parentGroupId: broadcast.parentGroupId,
        groupIds: data.groupIds,
      });

      const rendered = await renderBroadcastBody(ctx, broadcast.bodyRaw);
      let created = 0;
      for (const groupId of targets) {
        const postId = await notificationsRepo.createBroadcastPostForJob(ctx, {
          broadcastId: broadcast.id,
          groupId,
          authorId: broadcast.authorId,
          title: broadcast.title,
          bodyRaw: broadcast.bodyRaw,
          bodyHtml: rendered.bodyHtml,
          bodyBlocks: rendered.bodyBlocks,
        });
        if (postId != null) created += 1;
      }

      // A broadcast whose author has since been deleted (`author_id` is ON
      // DELETE SET NULL) still gets its posts — they are the group's content
      // now — but there is nobody to attribute a mention notification to, so
      // the fan-out is skipped rather than sent from "Nogen".
      const fanout =
        broadcast.authorId == null
          ? { mentionRows: 0, notified: 0 }
          : await fanOutBroadcastNotifications(ctx, {
              broadcastId: broadcast.id,
              authorId: broadcast.authorId,
              title: broadcast.title,
              bodyRaw: broadcast.bodyRaw,
              mentionedUserIds: rendered.mentionedUserIds,
            });

      await notificationsRepo.setBroadcastStatusForJob(ctx, broadcast.id, "completed");
      return {
        created,
        skipped: targets.length - created,
        notified: fanout.notified,
      };
    } catch (err) {
      await notificationsRepo.setBroadcastStatusForJob(ctx, broadcast.id, "failed");
      throw err;
    }
  });
}

// The repair arm — OSO-490 §3, added in review of PR #240

/**
 * PUBLISH WHATEVER SHOULD HAVE BEEN PUBLISHED AND WAS NOT
 *
 * The invariant is `published_at IS NULL` ⇔ at least one attachment is not
 * `ready`. Two paths can break the ⇐ half and leave a row unpublished with
 * nothing pending — and, once slice 3 filters reads on `published_at`,
 * invisible to everyone but its author, forever:
 *
 *   1. `finishProcessing(…, 'ready')` commits in its own transaction and
 *      `settleReferrers` runs in another. If the settlement throws (a DB
 *      hiccup, a push enqueue), pg-boss redelivers — and the redelivery stops
 *      at "this upload is no longer `processing`" without settling anything.
 *   2. A route inserts post + attachments, reads "still pending", and skips
 *      publish. Nothing locks the upload row, so the worker can commit
 *      `ready` and settle in between; its `postsReferencingUpload` cannot see
 *      the route's uncommitted post. Small window for a real encode, not for a
 *      `passthrough` or an upload already minutes into processing.
 *
 * Rather than a fix per race, ONE predicate on the sweep's schedule: every
 * row that is unpublished with nothing pending is published. Idempotent for
 * the same reason everything else here is — `publishPost` claims on
 * `published_at IS NULL`, so a settlement that lands concurrently loses
 * harmlessly, and a second run finds nothing.
 *
 * DISCOVERY IS SYSTEM, PUBLISHING IS NOT. The orphans have to be found across
 * every group, which is why this lives here and not in `transcode.ts`: the
 * chokepoint test keeps `withSystemData` inside this module. Each publish
 * then runs on the AUTHOR's viewer, exactly as `settleReferrers` does and for
 * the reason its header gives — the fan-out must see what the route saw, and
 * a system viewer would not. An author who has left the group in the meantime
 * cannot claim the row under RLS and it stays as it was; the same outcome
 * `settleReferrers` documents.
 *
 * The moderation hold is read back off `hidden_at`, as `settleReferrers` and
 * the recovery edit both do: an unpublished post can have been hidden by
 * nothing but the create verdict. Passing it as `held` keeps quirk NP5.
 */
export async function runRepairUnpublishedJob(): Promise<{ published: number }> {
  const [posts, messages] = await notificationsRepo.withSystemData(async (ctx) => [
    await contentRepo.unpublishedWithNothingPendingForJob(ctx),
    await dmsRepo.unpublishedWithNothingPendingForJob(ctx),
  ]);

  // Each row on its own transaction, and a throw on one row is logged and
  // does not stop the others: the whole point of this job is that the row
  // whose after-effects failed once is retried, and it must not take every
  // other orphan down with it on every tick.
  let published = 0;
  const attempt = async (label: string, publish: () => Promise<boolean>) => {
    try {
      if (await publish()) published += 1;
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`[theta-repair] could not publish ${label}:`, err);
    }
  };
  for (const post of posts) {
    await attempt(`post ${post.id}`, () =>
      withData({ id: post.authorId, isStaff: false }, (ctx) =>
        publishPost(ctx, { postId: post.id, actorId: post.authorId, held: post.hidden }),
      ),
    );
  }
  for (const message of messages) {
    await attempt(`message ${message.id}`, () =>
      withData({ id: message.authorId, isStaff: false }, (ctx) =>
        publishMessage(ctx, {
          messageId: message.id,
          conversationId: message.conversationId,
          authorId: message.authorId,
        }),
      ),
    );
  }

  if (published > 0) {
    // eslint-disable-next-line no-console
    console.warn(
      `[theta-repair] published ${published} row(s) that were unpublished ` +
        `with nothing pending; see runRepairUnpublishedJob`,
    );
  }
  return { published };
}

// Expired data — OSO-697

/**
 * THE PRIVACY POLICY'S NUMBER. Theta's privacy policy promises that a login
 * session — the IP address and user agent it was opened from — is deleted 30
 * days after it ends by logout or expiry, and the job below is what makes that
 * true. The emailed links in `email_tokens` hold the address they were sent to
 * and go on the same clock. Change the policy before changing this.
 */
const LOGIN_DATA_RETENTION_DAYS = 30;

/** `security_events` (OSO-2223, spec D10): who changed an account's two-step, and staff acts on it. */
const SECURITY_EVENT_RETENTION_DAYS = 365;

/**
 * How long a report keeps its copy of what it reported (OSO-699) — the
 * flag's copy of a post, and a DM report's frozen messages. Measured from
 * the CLOSE of the case, and, for a case nobody ever closes, from the report
 * itself — the queue's verdict routes are the only closers, so without the
 * second clock a report handled around the queue (or never handled) would
 * keep somebody's words for ever. Long enough to reopen a decision somebody
 * questions. Change the policy before changing this.
 */
const REPORT_COPY_RETENTION_DAYS = 90;

/**
 * How long a file nothing points at any more is kept (OSO-701) — measured
 * from the night the reaper first finds it unreferenced, so a member who
 * deletes a post gets a month to change their mind about the photo in it.
 * An account deletion does not wait: it stamps its files for the next run.
 * Change the policy before changing this.
 */
const ORPHAN_FILE_RETENTION_DAYS = 30;

/**
 * How long feedback is kept after it is closed (solved/ignored) — its text,
 * transcript, voice memo and images. Open feedback is never deleted. The
 * privacy policy says 180 days. Change the policy before changing this.
 */
const FEEDBACK_RETENTION_DAYS = 180;

/**
 * How long an inbound webhook's event id is remembered (contracts §1,
 * `processed_events`), so a redelivery does nothing. A delivery signed more
 * than 5 minutes ago is refused before the dedupe is consulted
 * (`SIGNATURE_TOLERANCE_SECONDS`), so a week is a wide margin, not a policy.
 */
const PROCESSED_EVENT_RETENTION_DAYS = 7;

/**
 * How long an invite-only event keeps its list of invited e-mails after it
 * ends (theta-internal/plans/superpowers/specs/2026-10-30-invite-only-events.md): long enough
 * for the organisers to look back at who came, and no longer.
 */
const EVENT_INVITEE_RETENTION_DAYS = 30;

/**
 * How long a bot reply's transcript (`group_bot_traces`) is kept (OSO-701).
 * It quotes other members' posts and member lists verbatim. The privacy
 * policy says 90 days. Change the policy before changing this.
 */
const BOT_TRACE_RETENTION_DAYS = 90;

const PURGE_BATCH_SIZE = 1000;

/**
 * DELETE WHAT ENDED MORE THAN `LOGIN_DATA_RETENTION_DAYS` AGO: sessions that
 * were revoked or expired, and emailed links that were used or expired — and
 * idempotency claims past their own 24-hour window, which hold a copy of every
 * post and message they created. Nothing live can match — see the `*ForJob`
 * deletes. And the copies reports keep of what they reported, emptied
 * `REPORT_COPY_RETENTION_DAYS` after the case was closed — or after it was
 * FILED, when nothing ever closed it; the reports stay. And inbound webhook
 * event ids older than `PROCESSED_EVENT_RETENTION_DAYS`. And an invite-only
 * event's list of invited e-mails, `EVENT_INVITEE_RETENTION_DAYS` after the
 * event ended, or at once when it was deleted. And bot reply transcripts
 * older than `BOT_TRACE_RETENTION_DAYS`. And email bundles
 * (`notification_email_batches`) older than `EMAIL_BATCH_RETENTION_DAYS`.
 * And contact requests not accepted within `REQUEST_EXPIRY_DAYS`, withdrawn
 * rather than deleted (data/contacts.ts), and their bell rows deleted.
 *
 * In batches, each in its own transaction, so a first run over a year of
 * sessions holds no lock for long and a failure keeps what it had already
 * deleted. Idempotent: a rerun finds nothing.
 */
export async function runPurgeExpiredDataJob(
  now: Date = new Date(),
  batchSize: number = PURGE_BATCH_SIZE,
): Promise<{
  sessions: number;
  emailTokens: number;
  idempotencyKeys: number;
  flagSnapshots: number;
  dmReportSnapshots: number;
  contentReportSnapshots: number;
  uploadsStamped: number;
  uploadsReaped: number;
  filesDeleted: number;
  bunnyVideosDeleted: number;
  feedbacks: number;
  messengerDrafts: number;
  groupCreationRequests: number;
  signupRequests: number;
  processedEvents: number;
  eventInvitees: number;
  botTraces: number;
  emailBatches: number;
  securityEvents: number;
  mitidBindings: number;
  carriedBans: number;
  suspensionBans: number;
  twoStepChallenges: number;
  contactRequests: number;
}> {
  const inviteeCutoff = new Date(now.getTime() - EVENT_INVITEE_RETENTION_DAYS * 86_400_000);
  const cutoff = new Date(now.getTime() - LOGIN_DATA_RETENTION_DAYS * 86_400_000);
  const eventCutoff = new Date(now.getTime() - PROCESSED_EVENT_RETENTION_DAYS * 86_400_000);
  const reportCutoff = new Date(
    now.getTime() - REPORT_COPY_RETENTION_DAYS * 86_400_000,
  );
  const feedbackCutoff = new Date(now.getTime() - FEEDBACK_RETENTION_DAYS * 86_400_000);
  const botTraceCutoff = new Date(now.getTime() - BOT_TRACE_RETENTION_DAYS * 86_400_000);
  const contactRequestCutoff = new Date(now.getTime() - contactsRepo.REQUEST_EXPIRY_DAYS * 86_400_000);
  const drain = async (
    step: (ctx: DataContext) => Promise<number>,
  ): Promise<number> => {
    let total = 0;
    for (;;) {
      const deleted = await notificationsRepo.withSystemData(step);
      total += deleted;
      if (deleted < batchSize) return total;
    }
  };

  const result = {
    sessions: await drain((ctx) =>
      sessionsRepo.deleteEndedSessionsForJob(ctx, cutoff, batchSize),
    ),
    emailTokens: await drain((ctx) =>
      authRepo.deleteSpentEmailTokensForJob(ctx, cutoff, batchSize),
    ),
    idempotencyKeys: await drain((ctx) =>
      idempotencyRepo.deleteExpiredForJob(ctx, batchSize),
    ),
    flagSnapshots: await drain((ctx) =>
      moderationRepo.clearClosedSnapshotsForJob(ctx, reportCutoff, batchSize),
    ),
    dmReportSnapshots: await drain((ctx) =>
      dmsRepo.clearClosedReportSnapshotsForJob(ctx, reportCutoff, batchSize),
    ),
    contentReportSnapshots: await drain((ctx) =>
      contentReportsRepo.clearClosedSnapshotsForJob(ctx, reportCutoff, batchSize),
    ),
    // Before the reaper: a deleted feedback's voice memo and images become
    // unreferenced here, and the reaper stamps them in this same run.
    feedbacks: await drain((ctx) =>
      discoveryRepo.deleteClosedFeedbackForJob(ctx, feedbackCutoff, batchSize),
    ),
    // Before the reaper too: an abandoned Messenger import's files (OSO-1018).
    messengerDrafts: await drain((ctx) =>
      messengerImportRepo.deleteExpiredDraftsForJob(ctx, now, batchSize),
    ),
    // OSO-1499: launch-page requests past their 7 days, confirmed or not.
    groupCreationRequests: await drain((ctx) =>
      groupCreationRepo.deleteExpiredForJob(ctx, now, batchSize),
    ),
    // Open sign-up's requests past their day, with the password hash they hold.
    signupRequests: await drain((ctx) =>
      signupRequestsRepo.deleteExpiredForJob(ctx, now, batchSize),
    ),
    ...(await reapOrphanUploads(now, batchSize, drain)),
    processedEvents: await drain((ctx) =>
      verificationsRepo.deleteProcessedEventsForJob(ctx, eventCutoff, batchSize),
    ),
    eventInvitees: await drain((ctx) =>
      notificationsRepo.deleteExpiredEventInviteesForJob(ctx, inviteeCutoff, batchSize),
    ),
    botTraces: await drain((ctx) =>
      botTracesRepo.deleteOldBotTracesForJob(ctx, botTraceCutoff, batchSize),
    ),
    emailBatches: await drain((ctx) =>
      notificationsRepo.deleteOldEmailBatchesForJob(
        ctx,
        new Date(now.getTime() - notificationsRepo.EMAIL_BATCH_RETENTION_DAYS * 86_400_000),
        batchSize,
      ),
    ),
    // OSO-2223 (D10): the security log is kept a year.
    securityEvents: await drain((ctx) =>
      twoStepRepo.deleteOldSecurityEventsForJob(
        ctx,
        new Date(now.getTime() - SECURITY_EVENT_RETENTION_DAYS * 86_400_000),
        batchSize,
      ),
    ),
    // drizzle/0196, 0201: a MitID identity unbound 30 days ago is forgotten, and may verify a new account.
    mitidBindings: await drain((ctx) =>
      supportActionsRepo.deleteUnboundMitidBindingsForJob(
        ctx,
        new Date(now.getTime() - supportActionsRepo.MITID_BINDING_KEPT_DAYS * 86_400_000),
        batchSize,
      ),
    ),
    // drizzle/0202: a timed group ban kept past its account's own deletion ends.
    carriedBans: await drain((ctx) =>
      bannedIdentitiesRepo.deleteEndedCarriedBansForJob(ctx, now, batchSize),
    ),
    // drizzle/0187, 0211: a staff suspension's barred identities, once it has ended by time.
    suspensionBans: await drain((ctx) =>
      bannedIdentitiesRepo.deleteEndedSuspensionBansForJob(ctx, now, batchSize),
    ),
    // drizzle/0204: how many people an account was shown on an earlier day.
    peopleReads: await drain((ctx) => peopleReadsRepo.deleteOldPeopleReadsForJob(ctx, batchSize)),
    // OSO-2224: WebAuthn challenges nobody answered within their 5 minutes.
    twoStepChallenges: await drain((ctx) =>
      twoStepRepo.deleteExpiredChallengesForJob(ctx, now, batchSize),
    ),
    // Kontakter: a request not accepted in 90 days goes, for both sides, and from the bell.
    contactRequests: await drain(async (ctx) => {
      const gone = await contactsRepo.withdrawExpiredRequestsForJob(ctx, contactRequestCutoff, batchSize);
      await withdrawContactRequestNotifications(ctx, gone);
      return gone.length;
    }),
  };

  // One JSON line a night, the shape and the `silent` rule `logBunny` in
  // modules/uploads/bunny.ts gives its reasons for: the worker has no pino.
  if (config().LOG_LEVEL !== "silent") {
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        at: new Date().toISOString(),
        job: QUEUES.purgeExpiredData,
        cutoff: cutoff.toISOString(),
        // The snapshot counts are computed against THIS cutoff, not the
        // 30-day one above — a log line naming only `cutoff` beside them
        // reads as a 30-day retention that does not exist.
        reportCutoff: reportCutoff.toISOString(),
        feedbackCutoff: feedbackCutoff.toISOString(),
        eventCutoff: eventCutoff.toISOString(),
        inviteeCutoff: inviteeCutoff.toISOString(),
        botTraceCutoff: botTraceCutoff.toISOString(),
        contactRequestCutoff: contactRequestCutoff.toISOString(),
        ...result,
      }),
    );
  }
  return result;
}

/**
 * THE FILE REAPER — OSO-701, and the file half of an account deletion
 * (OSO-692). Three passes over `uploads.reap_after` (drizzle/0060):
 *
 *   1. un-stamp every stamped row something references again;
 *   2. stamp every unreferenced row `now + ORPHAN_FILE_RETENTION_DAYS`;
 *   3. for each row whose stamp has passed and that is STILL unreferenced,
 *      delete its bytes — unless another row shares them — and then the row.
 *
 * "Referenced" is `referencedSql` in src/data/uploads.ts, on the system
 * context, so a DM attachment counts though no viewer is asking.
 *
 * ROW FIRST, BYTES SECOND, each row on its own. The row goes only if it is
 * still unreferenced at that instant (one DELETE ... WHERE NOT referenced),
 * and the bytes only once it has — so a reference that appears mid-run keeps
 * the row AND its bytes. A store or Bunny that then says no leaves an orphan
 * object nothing points at: harmless, and the price of never deleting bytes
 * a row still needs. Without Bunny keys a Bunny row is skipped entirely.
 *
 * ACCEPTED RACE: `POST /uploads` writes the bytes BEFORE it inserts the row,
 * so a member uploading this exact file (same sha1) in the moment between
 * the sharing check and the store delete gets a row with no bytes. At this
 * scale that is a re-upload, not a design problem.
 */
async function reapOrphanUploads(
  now: Date,
  batchSize: number,
  drain: (step: (ctx: DataContext) => Promise<number>) => Promise<number>,
): Promise<{
  uploadsStamped: number;
  uploadsReaped: number;
  filesDeleted: number;
  bunnyVideosDeleted: number;
}> {
  const reapAfter = new Date(now.getTime() + ORPHAN_FILE_RETENTION_DAYS * 86_400_000);
  await drain((ctx) => uploadsRepo.unstampReferencedForJob(ctx, batchSize));
  const uploadsStamped = await drain((ctx) =>
    uploadsRepo.stampUnreferencedForJob(ctx, reapAfter, batchSize),
  );

  let uploadsReaped = 0;
  let filesDeleted = 0;
  let bunnyVideosDeleted = 0;
  let afterId = 0;
  for (;;) {
    const due = await notificationsRepo.withSystemData((ctx) =>
      uploadsRepo.dueForReapForJob(ctx, now, afterId, batchSize),
    );
    for (const row of due) {
      afterId = row.id;
      // Without Bunny keys the video cannot be deleted, so the row is kept
      // for a night when it can — it is the only record of the GUID.
      if (row.host === "bunny" && !config().bunny) continue;
      try {
        const deleted = await notificationsRepo.withSystemData((ctx) =>
          uploadsRepo.deleteIfUnreferencedForJob(ctx, row.id),
        );
        if (!deleted) continue;
        uploadsReaped += 1;
        // The kept original (OSO-1450) belongs to this ROW, never to its
        // bytes, so it goes with the row whatever the sharing check says.
        // Every local video may have one; a delete of an absent key is a no-op.
        if (row.host === "local" && row.extension && VIDEO_EXTENSIONS.has(row.extension)) {
          await uploadStore().delete(sourceKey(row.id));
        }
        // Asked AFTER the row is gone, so "another row" cannot be this one.
        const shared = await notificationsRepo.withSystemData((ctx) =>
          uploadsRepo.bytesSharedForJob(ctx, row),
        );
        if (shared) continue;
        if (row.host === "bunny" && row.externalId) {
          await bunnyApi().deleteVideo(row.externalId);
          bunnyVideosDeleted += 1;
        } else if (row.host === "local") {
          // The original, every rendition and the video poster: `keyFor` is
          // the serving path's own map from a row to its keys, and answers
          // the original again for a size a file of this kind has no
          // rendition at.
          const keys = new Set(
            [null, ...ALLOWED_SIZES, "poster" as const, ...SQUARE_SIZES].flatMap(
              (size) => keyFor(row, size)?.key ?? [],
            ),
          );
          for (const key of keys) await uploadStore().delete(key);
          if (keys.size > 0) filesDeleted += 1;
        }
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error(`[theta-purge] could not reap upload ${row.id}:`, err);
      }
    }
    if (due.length < batchSize) break;
  }

  return { uploadsStamped, uploadsReaped, filesDeleted, bunnyVideosDeleted };
}

// pg-boss wiring

/**
 * The schedules, copied from the plugin's `every` declarations so the
 * operational behaviour is unchanged across the cutover.
 *
 * The digest runs HOURLY and picks the users whose chosen hour matches — one
 * cron entry rather than 24, and it is why `digest_hour` is a column rather
 * than a schedule.
 */
export const SCHEDULES: { queue: QueueName; cron: string }[] = [
  { queue: QUEUES.digest, cron: "0 * * * *" },
  { queue: QUEUES.eventReminder, cron: "*/15 * * * *" },
  { queue: QUEUES.expireTempBans, cron: "5 * * * *" },
  // So a fix done in Linear shows up in "Fikset – mangler svar" without
  // anybody pressing "Synkronisér". Hourly, not every 15 minutes: the
  // 15-minute pass read one issue per request and hit Linear's rate limit.
  { queue: QUEUES.feedbackLinearSync, cron: "7 * * * *" },
  { queue: QUEUES.memberSnapshot, cron: "30 3 1 * *" },
  /**
   * 00:05 for the day just ended, so its content counts are complete. The
   * active-user counts are measured from the END of that day back
   * (`app_snapshot_daily_stats`), but `last_seen_at` is read now, so anybody
   * first seen in these five minutes counts as active yesterday too. Five
   * minutes of a 7-day window; accepted.
   */
  { queue: QUEUES.dailyStats, cron: "5 0 * * *" },
  /**
   * EVERY FIVE MINUTES, against a thirty-minute threshold (OSO-490 §3). The
   * two numbers are deliberately far apart: the sweep is a backstop for a
   * worker that died, so what it costs to run is a bounded index-less scan of
   * a small table, and what it costs to run LATE is a member staring at a post
   * that never went out. Five minutes is the resolution of the answer, not the
   * definition of stuck.
   */
  { queue: QUEUES.reapStuckUploads, cron: "*/5 * * * *" },
  { queue: QUEUES.emailFlushSweep, cron: "*/10 * * * *" },
  /**
   * EVERY MINUTE: a sound clip just posted gets its own wave about as soon as
   * anybody plays it. A run with nothing to measure is one indexed query
   * (`uploads_wave_pending_idx`).
   */
  { queue: QUEUES.audioWave, cron: "* * * * *" },
  /**
   * HOURLY, AT TWENTY PAST — nyhedsfeed.
   *
   * The cadence is a politeness budget, not a freshness target: one
   * conditional request per feed per hour, and an unchanged feed costs a 304.
   * News that is up to an hour old is irrelevant to a surface whose job is to
   * give somebody something to discuss with their neighbours.
   *
   * Off the hour on purpose. `theta.digest` runs at :00 and holds the SMTP
   * transport for the better part of a minute; there is no reason for seven
   * outbound crawls to start in the same second as the mail sweep.
   */
  { queue: QUEUES.newsIngest, cron: "20 * * * *" },
  { queue: QUEUES.purgeExpiredData, cron: "15 4 * * *" },
  { queue: QUEUES.expireDataExports, cron: "45 4 * * *" },
  // Hourly, at forty past: clear of the digest (:00) and the news crawl (:20).
  { queue: QUEUES.groupRank, cron: "40 * * * *" },
  // OSO-1577: a backstop that normally finds nobody, so its cadence is how
  // long an interrupted verification leaves a person outside their group.
  { queue: QUEUES.completeHeld, cron: "*/10 * * * *" },
  // OSO-1655: pg-boss's finest resolution; a ring lasts 60 s (spec §5.1).
  { queue: QUEUES.callSweep, cron: "* * * * *" },
  // Monday to Friday at 08:30, in THETA_LOCAL_TIME_ZONE like every schedule
  // here: what came in since the last one, in one mail.
  { queue: QUEUES.operatorDigest, cron: "30 8 * * 1-5" },
  // OSO-2326: a scheduled post goes out within a minute of its time. A tick
  // with nothing due is one indexed query (`theta_news_posts_unpushed_idx`).
  { queue: QUEUES.thetaNewsPublish, cron: "* * * * *" },
];

/** The handler for each queue, by name. Exported so a test can drive them. */
export const HANDLERS: Record<
  QueueName,
  (data: Record<string, unknown>) => Promise<unknown>
> = {
  [QUEUES.push]: (data) => runPushJob(data as unknown as PushJobData),
  [QUEUES.pushSummary]: (data) => runPushSummaryJob(data as unknown as PushSummaryJobData),
  [QUEUES.pushSummarySend]: (data) =>
    runPushSummarySendJob(data as unknown as PushSummarySendJobData),
  [QUEUES.badgeSync]: (data) => runBadgeSyncJob(data as unknown as { userId: number }),
  [QUEUES.emailFlush]: (data) => runEmailJob(data as unknown as { userId: number }),
  [QUEUES.emailFlushSweep]: () => runEmailFlushSweepJob(),
  [QUEUES.mail]: (data) => runMailJob(data),
  [QUEUES.digest]: () => runDigestJob(),
  [QUEUES.eventReminder]: () => runEventReminderJob(),
  [QUEUES.thetaNewsPublish]: () => runThetaNewsPublishJob(),
  [QUEUES.expireTempBans]: () => runExpireTempBansJob(),
  [QUEUES.feedbackLinearSync]: () => runFeedbackLinearSyncJob(),
  [QUEUES.memberSnapshot]: () => runMemberSnapshotJob(),
  [QUEUES.dailyStats]: () => runDailyStatsJob(),
  [QUEUES.broadcastFanout]: (data) =>
    runBroadcastFanoutJob(data as unknown as BroadcastJobData),
  /**
   * The one handler in this table that is not a notification, and the only one
   * that runs a subprocess. It lives in `modules/uploads/transcode.ts` for the
   * same reason `theta.mail` lives in `modules/mail/outbox.ts`: the queue is
   * declared in one place, the work belongs to the domain that owns it.
   *
   * NOT ON `SCHEDULES`. It is enqueued by `POST /uploads`, once per video,
   * after that request's transaction commits — never cron'd.
   */
  [QUEUES.transcode]: (data) => runTranscodeJob(data),
  /** Sound clips' waves: a subprocess (ffmpeg) per clip, a few clips a run. */
  [QUEUES.audioWave]: () => runAudioWaveJob(),
  /** OSO-1450 stage 4. Worked only by its own worker (`DEDICATED_QUEUES`). */
  [QUEUES.bunnyMigration]: (data) => runBunnyMigrationJob(data),
  /**
   * ON `SCHEDULES`, unlike the handler above, and it lives in the same module
   * because it ends in the same place: an upload that will never be ready,
   * routed through `settleReferrers` so the author is told once, by one code
   * path, however the failure was decided.
   *
   * THEN THE REPAIR ARM, on the same five-minute tick: whatever is unpublished
   * with nothing pending gets published. After the sweep, not before, so an
   * upload the sweep has just failed is not a candidate — its post now has a
   * `failed` attachment, which is "pending" to this predicate.
   */
  [QUEUES.reapStuckUploads]: async () => {
    const swept = await runReapStuckUploadsJob();
    // The Bunny half of the same sweep (OSO-652): ask Bunny for the truth
    // about `host=bunny` rows instead of a clock. No-op when unconfigured.
    const bunny = await runBunnySweepJob();
    // Our own TUS uploads nobody finished, and stale multipart uploads (OSO-1450).
    const tus = await runTusSweepJob();
    const repaired = await runRepairUnpublishedJob();
    // Uploads a crash left in quarantine (OSO-1450), older than an hour.
    const quarantine = await runSweepQuarantineJob();
    return {
      ...swept,
      bunny,
      tus,
      repaired: repaired.published,
      quarantineDeleted: quarantine.deleted,
    };
  },
  [QUEUES.botReply]: (data) => runBotReplyJob(data),
  /**
   * The news poll. Owned by `experiments/news`, declared here like every other
   * queue — the same arrangement `theta.transcode` and `theta.mail` have.
   */
  [QUEUES.newsIngest]: () => runNewsIngestJob(),
  [QUEUES.purgeExpiredData]: () => runPurgeExpiredDataJob(),
  [QUEUES.dataExport]: (data) => runDataExportJob(data as unknown as { exportId: number }),
  [QUEUES.expireDataExports]: () => runExpireDataExportsJob(),
  [QUEUES.messengerImport]: (data) =>
    runMessengerImportJob(data as unknown as { importId: number }),
  /** Contracts §5: one attempt at a connected app's webhook. Owned by `modules/interop/apps`. */
  [QUEUES.appWebhook]: (data) => runAppWebhookJob(data),
  [QUEUES.groupRank]: () => runGroupRankJob(),
  [QUEUES.verificationAnnouncement]: (data) => runVerificationAnnouncementJob(data),
  [QUEUES.completeHeld]: () => runCompleteHeldJob(),
  [QUEUES.callSweep]: () => runCallSweep(),
  [QUEUES.operatorDigest]: () => runOperatorDigestJob(),
};
