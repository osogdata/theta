import { setTimeout as sleep } from "node:timers/promises";
import { summarizeUserAgent } from "../../auth/user-agent.ts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { config } from "../../config.ts";
import type { DataContext } from "../../data/context.ts";
import { callsRepo, groupsRepo, notificationsRepo } from "../../data/index.ts";
import {
  AUTHENTICATED,
  defineRoute,
  groupExists,
} from "../../http/define-route.ts";
import {
  cursorFingerprint,
  decodeCursor,
  limitOf,
  pageInfo,
  paginationFields,
  unpackKey,
} from "../../http/cursor.ts";
import { ok, okPage, unchanged } from "../../http/envelope.ts";
import { requireGroupScope } from "../../http/group-scope.ts";
import {
  once,
  optionalIdempotencyKey,
  requestFingerprint,
} from "../../http/idempotency.ts";
import { Problem, type ProblemField } from "../../http/problems.ts";
import { stateHit, stateOfPayload, stateWithMedia } from "../../http/state.ts";
import { hangUpSignal, waitForNotification } from "../../http/notification-wakeups.ts";
import { noteParkedMs } from "../../http/request-metrics.ts";
import { parseGroupRef } from "../../modules/groups/ref.ts";
import { syncBadge } from "../../modules/notifications/badge-sync.ts";
import { readMuteOptions, updateMuteOptions } from "../../modules/notifications/mute-options.ts";
import { DEFAULT_PREFERENCES } from "../../modules/notifications/policy.ts";
import {
  pushSubscriptionId,
  serializeGroupOverride,
  serializeNotificationPage,
  serializePreferences,
  serializePushSubscription,
} from "../../modules/notifications/serialize.ts";
import {
  BELL_TYPE_IDS,
} from "../../modules/notifications/types.ts";
import {
  CreatePushSubscriptionBodySchema,
  GroupNotificationOverrideSchema,
  MarkNotificationsReadBodySchema,
  MarkNotificationsReadResultSchema,
  MarkNotificationsUnreadBodySchema,
  MarkNotificationsUnreadResultSchema,
  DeleteNotificationsBodySchema,
  DeleteNotificationsResultSchema,
  NotificationMuteOptionsSchema,
  NotificationPreferencesSchema,
  NotificationSchema,
  PUSH_KINDS,
  PUSH_SUBSCRIPTION_ID,
  PushSubscriptionSchema,
  READ_ONLY_PREFERENCE_FIELDS,
  SetGroupOverrideBodySchema,
  UpdateNotificationMuteOptionsBodySchema,
  UpdateNotificationPreferencesBodySchema,
} from "../../schemas/notifications.ts";
import { t } from "../../lib/i18n.ts";
import userMessages from "../../messages/users.ts";
import sharedMessages from "../../messages/shared.ts";

/**
 * NOTIFICATIONS AND PUSH — spec §2.12 (#114–#119)
 *
 * Ten operations. Four things about them are worth reading before the code.
 *
 * 1. THE BELL IS SERVER-RENDERED AND PAGED, AND THOSE TWO FACTS ARE LINKED.
 *    §1.12 puts `text`, `href` and `template` on every row; D4 puts a cursor
 *    on every collection. The old endpoint could do neither: it returned a
 *    fixed 60 rows, collapsed them in memory afterwards, and left the sentence
 *    and the link to be reconstructed by the client. Collapsing in memory and
 *    paging honestly are incompatible — a page boundary would fall inside a
 *    collapsed group — so the collapse moved into SQL. See
 *    `notificationCollapsedPage` in src/data/notifications.ts.
 *
 * 2. `POST /notifications/read` IS THE BULK OPERATION IN THE SURFACE (§1.8).
 *    Survey #115 and #116 in one request, per-item results, and an unknown or
 *    foreign or already-read id is a RESULT and never a 404. Its inverse
 *    `POST /notifications/unread` (OSO-519) is the same shape minus the
 *    `{all: true}` branch — see the schema for why that asymmetry is the
 *    right one.
 *
 * 3. TWO VERBS ON `/me/notification-preferences/groups/{ref}` DECLARE TWO
 *    DIFFERENT VISIBILITIES, AND THAT IS CORRECT. It looks like an oversight
 *    and it is the opposite; the note above the DELETE explains it, and it is
 *    there so nobody "fixes" it into stranding overrides forever.
 *
 * 4. `/me/push-subscriptions` IS ONE COLLECTION OVER TWO RLS-LESS TABLES
 *    (QN7). Ownership is the repository's explicit `user_id = viewer`
 *    predicate and nothing else — no policy backstops it, by design, because
 *    claiming a device means writing a row the writer may not read.
 *
 * WHAT THE SPEC TABLE SAYS AND WHAT THIS DECLARES. §2.12's auth column reads
 * `self` for five of these; `defineRoute`'s visibility vocabulary is closed and
 * has no `self` member, and `authenticated` is the correct mapping — every one
 * of them is under `/me/` or is the caller's own bell, so there is no other
 * person's resource to address. `openapi.json` will therefore say
 * `x-theta-visibility: authenticated` where the spec table says `self`. Stated
 * here so it reads as a mapping and not as a downgrade.
 */

/** §1.10 / D12. The survey found the bell being polled every five seconds. */
const NOTIFICATIONS_POLL_AFTER_MS = 5_000;

/**
 * THE LONG-POLL (THETA_NOTIFICATIONS_LONG_POLL; src/http/notification-wakeups.ts).
 *
 * The longest `?wait=` accepted, in seconds. Under the 30 s the Next.js
 * rewrite proxy gives a request where `/api/v1` goes through it (dev, stage),
 * with room for the re-read; Traefik's own timeouts are minutes.
 */
const LONG_POLL_MAX_WAIT_S = 25;
/**
 * The cadence after a held answer: "ask again now", so the next long-poll
 * starts at once. 1, not 0, because `pollAfterMs` is a positive integer on
 * the wire; the floor (THETA_POLL_AFTER_FLOOR_MS, the adaptive one) still
 * raises it, so a busy pod still spaces its clients out.
 */
const LONG_POLL_AGAIN_MS = 1;
/**
 * A wake waits this long before re-reading: the read goes to the replica,
 * which may be a few milliseconds behind the commit that woke it, and a
 * fan-out writing several rows for one member is answered once.
 */
const LONG_POLL_SETTLE_MS = 100;
/** Advertised on every bell answer while the long-poll is on; the web client sends `wait` only after seeing it. */
const LONG_POLL_HEADER = "x-theta-long-poll";

/** A group id or slug (D8). Resolved by the guard on the PUT; by hand on the DELETE. */
const GroupRefParams = z.object({
  ref: z.string().min(1).meta({ description: "Group id or slug" }),
});

const PushSubscriptionParams = z.object({
  id: z.string().regex(PUSH_SUBSCRIPTION_ID),
});

/**
 * `?unreadOnly=true`, spelled as a two-valued enum rather than as a coerced
 * boolean.
 *
 * `z.coerce.boolean()` turns the STRING `"false"` into `true` — every non-empty
 * string is truthy — so `?unreadOnly=false` would filter the list. §1.4 makes
 * a mistyped filter a `400`, and this is the same rule applied to a mistyped
 * VALUE: `?unreadOnly=1` is refused rather than silently meaning one of the
 * two answers.
 */
const boolParam = z.enum(["true", "false"]).optional();

export async function notificationRoutes(app: FastifyInstance): Promise<void> {
  /* the bell */

  defineRoute(app, {
    method: "GET",
    url: "/notifications",
    visibility: AUTHENTICATED,
    pollable: true,
    summary:
      "Notifikationer, nyeste først — server-renderet tekst, link og skabelon. Kan polles med ?ifChanged=.",
    description:
      "Cursor-paged (§1.3) — the legacy 60-row cap is gone. Each row carries " +
      "`text` (Danish), `href` and `template:{key,params}` (§1.12), and " +
      "`notificationType` is a STRING open enum (D15), so a client renders a " +
      "type it has never heard of. Rows are COLLAPSED by (root post, type) " +
      "plus the specific post for reactions, and an event's sign-ups by " +
      "(event, type), in SQL, so a page boundary cannot " +
      "fall inside a group. The type filter is the bell set: everything but " +
      "direct messages, which have their own inbox. " +
      "Pollable with `?ifChanged=`. " +
      "`?wait=1..25` (seconds) asks for a LONG-POLL: when the server has it " +
      "switched on (it then sends `X-Theta-Long-Poll` on every answer) and " +
      "`ifChanged` still matches, the answer is held until one of the " +
      "caller's notifications is written or the wait runs out, and then " +
      "carries the smallest `pollAfterMs` the server allows (its poll " +
      "floor), meaning ask again now. Switched off, `wait` is accepted and " +
      "ignored.",
    schema: {
      querystring: z.strictObject({
        unreadOnly: boolParam,
        ...paginationFields,
        ifChanged: z.string().optional(),
        wait: z.coerce
          .number()
          .int()
          .min(1)
          .max(LONG_POLL_MAX_WAIT_S)
          .optional()
          .meta({
            description:
              "Long-poll: hold an unchanged answer up to this many seconds. Ignored unless the server has the long-poll on.",
          }),
      }),
    },
    response: { collection: NotificationSchema },
    handler: async (request, reply) => {
      const query = request.query;
      const unreadOnly = query.unreadOnly === "true";
      const limit = limitOf(query);
      const longPoll = config().THETA_NOTIFICATIONS_LONG_POLL;
      if (longPoll) void reply.header(LONG_POLL_HEADER, String(LONG_POLL_MAX_WAIT_S));

      // §1.3: everything that decides which rows come back is in the
      // fingerprint, so a cursor from `?unreadOnly=true` cannot page the
      // unfiltered list.
      const fingerprint = cursorFingerprint("notifications", unreadOnly);
      const after = query.cursor ? decodeCursor(query.cursor, fingerprint) : null;

      // ONE TRANSACTION PER READ: `request.data()` commits and returns its
      // connection before it resolves, so nothing is held while a long-poll
      // waits between two of these.
      const readBell = () =>
        request.data(async (ctx) => {
          const page = await notificationsRepo.notificationCollapsedPage(ctx, {
            types: BELL_TYPE_IDS,
            unreadOnly,
            limit,
            after,
          });
          return { page, items: await serializeNotificationPage(ctx, page.rows) };
        });

      let result = await readBell();

      /**
       * THE STATE TOKEN IS THE HASH OF THE DOCUMENT, AND THAT DIVERGES FROM
       * §1.10's TABLE ON PURPOSE
       *
       * The table says this read's state is "max(notification.id) + unread
       * count". That triple is INCOMPLETE, and §1.10's own rule — "anything
       * the document renders must move the token" — is what it fails:
       *
       *   * an actor RENAMED or changing avatar rewrites `actor.name` and
       *     `text`, and moves neither the max id nor the unread count;
       *   * a post ANONYMISED inside its five-minute window rewrites the
       *     actor AND the sentence (`resolveIdentity`), and moves neither;
       *   * a group renamed or re-slugged rewrites `group` and `href`, and
       *     moves neither.
       *
       * A token that misses those is a bell that silently stops updating,
       * which §1.10 calls the worst failure in the catalogue because it looks
       * like nothing. So this read uses the OTHER of the two sanctioned
       * mechanisms: hash the serialized document, and completeness is true by
       * construction rather than by a list somebody maintains.
       *
       * The cost is that the page is BUILT before the conditional read can
       * answer — so `?ifChanged=` saves the response, not the query. That is
       * the same trade `GET /me` makes, and it is affordable for the same
       * reason: the document is at most `limit` collapsed rows and four
       * bounded reads, unlike the feed the fingerprint mechanism exists for.
       *
       * `hasMore` is in the hash as well as the rows: the last page gaining a
       * successor is a change to the document even when its rows have not
       * moved.
       */
      let state = stateOfPayload({
        items: result.items,
        hasMore: result.page.hasMore,
      });
      /**
       * `stateOfPayload` REDACTS the `?exp=&sig=` credential before hashing,
       * so a re-minted signature no longer moves this token (it used to, for
       * every client at the same instant); the deadline is carried once, by
       * `stateWithMedia`, and checked by `stateHit`. See src/http/state.ts.
       *
       * `stateWithMedia` below therefore passes `hashesTheDocument`: this
       * state is the hash of a SUPERSET of the rows it deadlines — `items`
       * plus `hasMore` — and they are rebuilt on every poll, so no public URL
       * in them can die while this token still hits. The only media a
       * notification carries is an avatar (`userSummary` on the actor and on
       * `otherActors`; the group stanza is `{id, slug, name}` and the excerpt
       * is plain text, `excerpt()` having stripped every markdown image and
       * link target), and an upload `users.avatar_upload_id` points at is
       * public tier unconditionally (`data/media.ts`) — the only way it stops
       * being one is the reference going away, which changes the address
       * these rows carry and moves this hash. Deadlining the public tier here
       * would cost one of the fastest polls on the surface (5 s) a full
       * re-read per client per window for nothing. A signed URL in a
       * notification would still deadline it. See src/http/state.ts.
       */
      let pollAfterMs = NOTIFICATIONS_POLL_AFTER_MS;
      if (stateHit(query.ifChanged, state)) {
        /**
         * THE LONG-POLL: only on an unchanged answer, only when asked, only
         * with the flag on. The read above has already committed and given
         * its connection back (`readBell`), so the wait holds an HTTP request
         * and a timer, never a database connection or transaction.
         */
        if (!longPoll || query.wait === undefined) {
          return unchanged(query.ifChanged as string, NOTIFICATIONS_POLL_AFTER_MS);
        }
        const waitMs = Math.round(query.wait * 1000 * (0.9 + 0.1 * Math.random()));
        const started = performance.now();
        const reason = await waitForNotification(
          request.viewer.id as number,
          waitMs,
          hangUpSignal(reply),
        );
        if (reason === "notify") await sleep(LONG_POLL_SETTLE_MS);
        noteParkedMs(request, performance.now() - started);
        if (reason === "shutdown") {
          // The connection was busy when the server began closing, so Node
          // will not reap it as idle; without this it outlives the pod's
          // grace period on keep-alive (Fastify's 72 s).
          void reply.header("connection", "close");
        }
        // Not held (no LISTEN yet, too many waiting), or nobody left to answer,
        // or the pod is going: today's answer, without another read.
        if (
          reason === "unavailable" ||
          reason === "full" ||
          reason === "abort" ||
          reason === "shutdown"
        ) {
          return unchanged(query.ifChanged as string, NOTIFICATIONS_POLL_AFTER_MS);
        }
        // Woken or timed out: read once more, and say "ask again now".
        result = await readBell();
        state = stateOfPayload({ items: result.items, hasMore: result.page.hasMore });
        if (stateHit(query.ifChanged, state)) {
          return unchanged(query.ifChanged as string, LONG_POLL_AGAIN_MS);
        }
        pollAfterMs = LONG_POLL_AGAIN_MS;
      }

      return okPage(
        result.items,
        pageInfo({
          limit,
          hasMore: result.page.hasMore,
          fingerprint,
          last: result.page.last,
        }),
        {
          state: stateWithMedia(state, result.items, { hashesTheDocument: true }),
          pollAfterMs,
        },
      );
    },
  });

  /**
   * ONE NOTIFICATION, BY ITS OWN ID — OSO-666.
   *
   * `postRejected` links to `/afgoerelser/{id}`, and that page is built from
   * the snapshot the row stores: what was removed, which rule was cited, the
   * moderator's note. A deep link, a new tab or a push tap arrives with no
   * list in hand, so the page cannot dig the row out of a cached page of the
   * bell — and the row it wants may be several pages down.
   *
   * NOT COLLAPSED, unlike the list. A decision page is about ONE decision;
   * folding a second removal in the same thread into it would put the wrong
   * rule on the screen. The row is therefore serialized as a group of one,
   * which is also why `notificationCount` is 1 here and may be larger for the
   * same row in the list.
   *
   * `notificationsByIds` filters on `user_id = viewer`, so somebody else's
   * notification is `404 notFound` — the same answer as an id that never
   * existed, which is the only one that does not confirm it exists.
   */
  defineRoute(app, {
    method: "GET",
    url: "/notifications/:id",
    visibility: AUTHENTICATED,
    summary: "Én notifikation.",
    description:
      "The viewer's own, by id — 404 for anybody else's. Serialized exactly " +
      "as a row of the list, but never collapsed: this addresses one " +
      "notification, not a group of them.",
    schema: { params: z.object({ id: z.coerce.number().int().positive() }) },
    response: { data: NotificationSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const id = request.params.id;

      return ok(
        await request.data(async (ctx) => {
          const [row] = await notificationsRepo.notificationsByIds(ctx, [id]);
          if (!row) throw new Problem("notFound");

          const [document] = await serializeNotificationPage(ctx, [
            {
              primaryId: row.id,
              memberIds: [row.id],
              notificationCount: 1,
              unreadCount: row.read ? 0 : 1,
              allRead: row.read,
              // Only the LIST's cursor reads this (`timestampKey`), and a
              // single read has no page to continue. The row's own instant is
              // the honest value for a group of one either way.
              maxCreatedAt: row.createdAt.toISOString(),
            },
          ]);
          if (!document) throw new Problem("notFound");
          return document;
        }),
      );
    },
  });

  /* "Vis mig mindre som dette" (OSO-1640) */

  defineRoute(app, {
    method: "GET",
    url: "/notifications/:id/mute-options",
    visibility: AUTHENTICATED,
    summary: "Hvad en notifikation kan dæmpes med, og hvordan det står nu.",
    description:
      "OSO-1640, \"Vis mig mindre som dette\". The viewer's own notification " +
      "(404 for anybody else's), by the row's id. Four options, each `null` " +
      "where it does not apply: the kind account-wide (never a moderation " +
      "notice or a request to join or attend), the post (the thread's root, while the viewer can see it), " +
      "the event (while visible) and the group (while an active member), each " +
      "with its CURRENT state. Show the dialog only when one is not null.",
    schema: { params: z.object({ id: z.coerce.number().int().positive() }) },
    response: { data: NotificationMuteOptionsSchema },
    handler: async (request) =>
      ok(await request.data((ctx) => readMuteOptions(ctx, request.params.id))),
  });

  defineRoute(app, {
    method: "PATCH",
    url: "/notifications/:id/mute-options",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Dæmp eller genåbn det, en notifikation kan dæmpes med.",
    description:
      "OSO-1640. Any subset of the GET's options, an absent key left as it " +
      "is (§1.7). `category` sets the named channels of the kind's " +
      "account-wide switches (the same columns `PATCH " +
      "/me/notification-preferences` writes); `post`, `event` and `group` " +
      "mute (`true`) or unmute (`false`). The group's write is its " +
      "\"Lydløs\" ALONE: the override's other choices are kept, and the row is " +
      "made if there is none. A key whose option is `null` on the GET is " +
      "`422 validationFailed`, naming it. One transaction. Answers the " +
      "options as they now stand.",
    schema: {
      params: z.object({ id: z.coerce.number().int().positive() }),
      body: UpdateNotificationMuteOptionsBodySchema,
    },
    response: { data: NotificationMuteOptionsSchema },
    handler: async (request) =>
      ok(await request.data((ctx) => updateMuteOptions(ctx, request.params.id, request.body))),
  });

  defineRoute(app, {
    method: "POST",
    url: "/notifications/read",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Markér notifikationer som læst — enkelte ids, et opslag, en begivenhed eller alle.",
    description:
      "§1.8's ONE bulk operation. Body is `{ids: [...]}`, `{postId}`, " +
      "`{eventId}` or `{all: true}` — exactly one. `{postId}` is sent when a " +
      "post page opens (OSO-1051): every unread notification whose root post " +
      "it is, except moderation notices (contentFlagged, pendingApproval, " +
      "postRejected, dmReport), which are read by opening the notice. " +
      "`{eventId}` is the same for an event page, over the rows about the " +
      "event itself. Both answer the ids they marked, like `{all: true}`, and " +
      "an unknown post or event marks nothing rather than 404ing — an " +
      "explicit act, so §1.6 keeps `GET /posts/{id}` side-effect free. " +
      "200 with per-item results: an unknown, foreign or " +
      "already-read id is a RESULT (`not_found` / `already_read`), never a " +
      "404 — a collapsed row is marked as a batch and the batches overlap " +
      "between polls, so an error status would turn the normal case into a " +
      "failed mutation that rolls the bell back. `{all: true}` is BELL-SCOPED, " +
      "the same set `GET /notifications` lists and `GET /me`'s badge counts. " +
      "`Idempotency-Key` is accepted and not required: this is not one of " +
      "D13's creating POSTs and it is idempotent by construction.",
    schema: { body: MarkNotificationsReadBodySchema },
    response: { data: MarkNotificationsReadResultSchema },
    handler: async (request) => {
      const body = request.body;

      const result = await request.data(async (ctx) => {
        if (!("ids" in body)) {
          const marked =
            "all" in body
              ? await notificationsRepo.markAllNotificationsRead(ctx, { types: BELL_TYPE_IDS })
              : await notificationsRepo.markThreadNotificationsRead(ctx, body);
          return {
            results: marked.map((id) => ({ id, status: "marked" as const })),
            okCount: marked.length,
            failedCount: 0,
          };
        }

        const { marked, known } = await notificationsRepo.markNotificationsRead(
          ctx,
          body.ids,
        );
        const markedSet = new Set(marked);
        const knownSet = new Set(known);

        /**
         * THE RESULTS ARE IN THE ORDER THE CALLER SENT, INCLUDING DUPLICATES.
         *
         * A caller that sent an id twice gets it back twice — with the same
         * status both times, because the classification is a set membership
         * and not a side effect. Re-ordering or de-duplicating would make
         * `results[i]` stop corresponding to `ids[i]`, which is the only
         * thing a client can index by.
         */
        const results = body.ids.map((id) => ({
          id,
          status: markedSet.has(id)
            ? ("marked" as const)
            : knownSet.has(id)
              ? ("already_read" as const)
              : ("not_found" as const),
        }));

        const okCount = results.filter((r) => r.status !== "not_found").length;
        return {
          results,
          okCount,
          /**
           * `already_read` COUNTS AS OK. The operation asked for a state
           * ("this is read") and that state holds; reporting it as a failure
           * would make the common case look broken. Only an id that names
           * nothing the viewer owns failed.
           */
          failedCount: results.length - okCount,
        };
      });
      // The app icon on their iPhones, after the commit, only when a row moved (OSO-1442).
      const me = request.optionalUser();
      if (me && result.results.some((r) => r.status === "marked")) await syncBadge(me.id);
      return ok(result);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/notifications/unread",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Markér notifikationer som ulæste igen.",
    description:
      "OSO-519, and the exact inverse of `/notifications/read` — `{ids}`, the " +
      "same cap, the same per-item results, no status code for an id that " +
      "changed nothing. There is deliberately NO `{all: true}`: filling a bell " +
      "back up is an operation whose blast radius is a query rather than a " +
      "list (§1.8), and nobody has asked for it. A collapsed row is un-read " +
      "by sending its `groupedIds`, the same list that marked it read. " +
      "BELL TYPES ONLY — an id whose type this surface does not list answers " +
      "`not_found`, because a `directMessage` made unread re-arms the delayed " +
      "e-mail for a conversation already read in the app (OSO-444). " +
      "`Idempotency-Key` is accepted and not required, for the same reason as " +
      "on the read: it is idempotent by construction.",
    schema: { body: MarkNotificationsUnreadBodySchema },
    response: { data: MarkNotificationsUnreadResultSchema },
    handler: async (request) => {
      const result = await request.data(async (ctx) => {
        const { marked, known } = await notificationsRepo.markNotificationsUnread(
          ctx,
          request.body.ids,
        );
        const markedSet = new Set(marked);
        const knownSet = new Set(known);

        // Order and duplicates preserved, so `results[i]` still answers
        // `ids[i]` — the note on the read handler is the long version.
        const results = request.body.ids.map((id) => ({
          id,
          status: markedSet.has(id)
            ? ("marked" as const)
            : knownSet.has(id)
              ? ("already_unread" as const)
              : ("not_found" as const),
        }));

        const okCount = results.filter((r) => r.status !== "not_found").length;
        return { results, okCount, failedCount: results.length - okCount };
      });
      const me = request.optionalUser();
      if (me && result.results.some((r) => r.status === "marked")) await syncBadge(me.id);
      return ok(result);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/notifications/delete",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Slet notifikationer.",
    description:
      "OSO-822, the app's long-press \"Slet notifikation\". The unread " +
      "endpoint's shape — `{ids}`, the same cap, a result per item, no status " +
      "code for an id that changed nothing — and its reach: BELL TYPES ONLY, " +
      "`not_found` for anything else, including another user's id (D7). A " +
      "collapsed row is deleted by sending its `groupedIds`; a queued e-mail " +
      "for a deleted row is dropped with it. `Idempotency-Key` is accepted and " +
      "not required: a second delete of the same ids answers `not_found`.",
    schema: { body: DeleteNotificationsBodySchema },
    response: { data: DeleteNotificationsResultSchema },
    handler: async (request) => {
      const result = await request.data(async (ctx) => {
        const deleted = new Set(await notificationsRepo.deleteNotifications(ctx, request.body.ids));
        // Order and duplicates preserved, as on read and unread.
        const results = request.body.ids.map((id) => ({
          id,
          status: deleted.has(id) ? ("deleted" as const) : ("not_found" as const),
        }));
        const okCount = results.filter((r) => r.status === "deleted").length;
        return { results, okCount, failedCount: results.length - okCount };
      });
      // A deleted unread row leaves the badge too.
      const me = request.optionalUser();
      if (me && result.okCount > 0) await syncBadge(me.id);
      return ok(result);
    },
  });

  /* the preferences */

  defineRoute(app, {
    method: "GET",
    url: "/me/notification-preferences",
    visibility: AUTHENTICATED,
    summary: "Mine notifikationsindstillinger, inkl. gruppespecifikke undtagelser.",
    description:
      "The whole settings screen in one document: twelve switches, the " +
      "digest, quiet hours, the new IANA `timezone` (§1.13/QN3) and the " +
      "per-group overrides EMBEDDED as a frozen array (D9 — bounded by the " +
      "viewer's own group count, so D4's every-collection rule does not " +
      "bite). A viewer who has never saved settings gets the DEFAULTS, not " +
      "nulls: there is no 'unset' state for any toggle, and the read does not " +
      "create the row (§1.6).",
    response: { data: NotificationPreferencesSchema },
    handler: async (request) =>
      ok(await request.data((ctx) => loadPreferences(ctx))),
  });

  defineRoute(app, {
    method: "PATCH",
    url: "/me/notification-preferences",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Ret mine notifikationsindstillinger.",
    description:
      "§1.7: absent = untouched (the settings page sends one field per " +
      "toggle), present = set, explicit `null` clears the two quiet-hour " +
      "fields ('quiet hours off' sends both as null). Server-owned fields " +
      "(`id`, `userId`, `lastDigestAt`) are `400 readOnlyField`, not silently " +
      "ignored. The row is created on first save. The answer is the FULL " +
      "document including `groupOverrides`, so the client splices instead of " +
      "refetching.",
    schema: { body: UpdateNotificationPreferencesBodySchema },
    response: { data: NotificationPreferencesSchema },
    handler: async (request) => {
      const body = request.body;

      /**
       * §1.7's server-owned rule, and the reason it is a check rather than a
       * schema omission: `strictObject` would answer "unknown key", which
       * tells a settings form that echoes back the document it was given that
       * something was wrong without saying which field it may not set.
       */
      const readOnly: ProblemField[] = READ_ONLY_PREFERENCE_FIELDS.filter(
        (field) => (body as Record<string, unknown>)[field] !== undefined,
      ).map((field) => ({
        path: field,
        code: "readOnlyField" as const,
        message: t(sharedMessages).fieldReadOnly,
      }));
      if (readOnly.length > 0) {
        throw new Problem("readOnlyField", { fields: readOnly });
      }

      return ok(
        await request.data(async (ctx) => {
          const patch = preferencePatch(body);

          /**
           * THE ZONE IS VALIDATED AGAINST `pg_timezone_names`, AND THAT IS WHY
           * THIS CHECK IS INSIDE THE TRANSACTION RATHER THAN ABOVE IT.
           *
           * It used to ask `Intl.DateTimeFormat`, which accepts a strictly
           * LARGER set than this Postgres does — every IANA backward link and
           * every offset form. `AT TIME ZONE 'Asia/Calcutta'` RAISES here, in
           * the one statement the hourly digest sweep runs over every row, so
           * one member's saved settings took the digest down for the whole
           * platform. And for offset forms the two engines read the same
           * string with OPPOSITE SIGNS. See `canonicalTimeZone` in
           * src/data/notifications.ts for the measurements and the rule.
           *
           * The value stored is the DATABASE's own spelling of the name, so
           * `europe/lisbon` and `Japan` are accepted and come back normalised
           * — the response is the full document, so the client sees exactly
           * what was kept.
           */
          if (body.timezone !== undefined) {
            const canonical = await notificationsRepo.canonicalTimeZone(
              ctx,
              body.timezone,
            );
            if (canonical == null) {
              throw new Problem("validationFailed", {
                message: t(userMessages).unknownTimezone,
                fields: [
                  {
                    path: "timezone",
                    code: "validationFailed",
                    message: t(userMessages).timezoneHint,
                  },
                ],
              });
            }
            patch.timezone = canonical;
          }

          // A PATCH that names nothing must not create a row: §1.6 has no GET
          // with side effects and this is the same argument one verb over —
          // an empty PATCH is not a save.
          if (Object.keys(patch).length > 0) {
            await notificationsRepo.upsertPreferences(ctx, patch);
          }
          return loadPreferences(ctx);
        }),
      );
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/me/notification-preferences/unsubscribe",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Slå alle notifikationsmails fra.",
    description:
      "OSO-924. The signed-in twin of `POST /email-preferences/{token}/unsubscribe`: " +
      "every email switch and the digest off, and email off on every group " +
      "override. Push is untouched; account mail keeps coming. Answers the full document.",
    response: { data: NotificationPreferencesSchema },
    handler: async (request) =>
      ok(
        await request.data(async (ctx) => {
          await notificationsRepo.turnOffAllEmails(ctx);
          return loadPreferences(ctx);
        }),
      ),
  });

  defineRoute(app, {
    method: "PUT",
    url: "/me/notification-preferences/groups/:ref",
    unverified: "allowed",
    /**
     * THE EXISTENCE RULE, and it is the more permissive of the two on
     * purpose: a private group's shell is visible to a stranger (that is how
     * they find it), so a stranger asking to mute it gets a `403` from the
     * handler — a denied WRITE is a 403 when the caller can already see the
     * thing (§1.5). A Skjult group's shell is as visible by link as a private
     * one's (OSO-932), so it gets the same 403.
     */
    visibility: groupExists,
    summary: "Sæt en gruppespecifik notifikationsindstilling.",
    description:
      "A WHOLE-ROW UPSERT: an absent field is CLEARED TO NULL — including " +
      "the tri-states (`postsOverride`, `commentsOverride`, " +
      "`eventsOverride`, `digestOverride`), where `null` means 'inherit my " +
      "account-wide setting'. Send the COMPLETE row every time; `GET " +
      "/me/notification-preferences` embeds it, so the client always has it. " +
      "That is the legacy POST's behaviour and both surfaces depend on it — " +
      "'Lydløs' sends `{muted:true}` alone and must wipe every custom choice " +
      "it replaces. The legacy PUT's " +
      "merge-only-what-was-sent semantics are deliberately dropped — except " +
      "for `aboutMeOverride`, which an absent key KEEPS, so a client older than " +
      "the field cannot clear it; it had no " +
      "caller, and two verbs on one path with two merge rules is how a modal " +
      "silently keeps a setting the user thought they had replaced. Only an " +
      "ACTIVE member may set one: `pending` / `invited` / `banned` are not " +
      "membership, and accepting it for a group the caller is not in would " +
      "let them enumerate group ids by which ones answer 200.",
    schema: { params: GroupRefParams, body: SetGroupOverrideBodySchema },
    response: { data: GroupNotificationOverrideSchema },
    handler: async (request) => {
      /**
       * ANONYMOUS IS 401 HERE AND THE GUARD CANNOT SAY SO.
       *
       * A `group` visibility rule answers "may this caller see this group",
       * and for a PUBLIC group the answer for anonymous is yes — so the guard
       * passes and the membership check below would answer `403
       * membershipRequired` to somebody who is not signed in at all. D7 and
       * §1.6 want 401 for "no session": a signed-out caller is told to sign
       * in, not told they lack a membership they cannot hold.
       */
      if (!request.optionalUser()) throw new Problem("unauthenticated");

      const { access } = requireGroupScope(request);
      const body = request.body;

      return ok(
        await request.data(async (ctx) => {
          /**
           * D11's correspondence, from the SAME predicate the capability is
           * computed from (`groupOverrideCapabilities`): `can.update === false`
           * on an embedded override means exactly this refusal.
           */
          if (!(await notificationsRepo.isActiveMember(ctx, access.groupId))) {
            throw new Problem("membershipRequired", {
              message: t(userMessages).notGroupMember,
            });
          }

          const row = await notificationsRepo.upsertGroupOverride(
            ctx,
            access.groupId,
            /**
             * EVERY FIELD, EVERY TIME — the whole-row upsert. An absent key is
             * a CLEAR, not a keep, which is what "Lydløs" depends on: it
             * sends `{muted:true}` alone and must wipe the tri-states
             * underneath it. See `SetGroupOverrideBodySchema`.
             */
            {
              muted: body.muted ?? false,
              pushOverride: body.pushOverride ?? null,
              emailOverride: body.emailOverride ?? null,
              postsOverride: body.postsOverride ?? null,
              commentsOverride: body.commentsOverride ?? null,
              eventsOverride: body.eventsOverride ?? null,
              digestOverride: body.digestOverride ?? null,
              /**
               * THE ONE KEY AN ABSENCE KEEPS. Apps installed before
               * drizzle/0094 send the whole row they know, which has no
               * `aboutMeOverride`; clearing it would switch "Når det angår
               * mig" back on behind the member's back. Sent, even as `null`,
               * it is written like every other key.
               */
              ...(body.aboutMeOverride !== undefined
                ? { aboutMeOverride: body.aboutMeOverride }
                : {}),
            },
          );
          if (!row) throw new Problem("internalError");
          // Active by the check three lines up. Read from the same fact rather
          // than re-derived, so the answer cannot contradict the write.
          return serializeGroupOverride(row, true);
        }),
      );
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/me/notification-preferences/groups/:ref",
    unverified: "allowed",
    /**
     * DELIBERATELY `authenticated` WHERE THE PUT ON THIS SAME PATH DECLARES
     * `group:exists`. DO NOT UNIFY THEM.
     *
     * `listGroupOverrides` keeps listing an override whose group has since
     * become SECRET — with a null name, so nothing leaks — precisely so the
     * user can still clear it. A `group:exists` guard here would answer 404
     * for exactly that row and strand it in the database forever, muting a
     * group the user can no longer see and can no longer unmute.
     *
     * It leaks nothing either way: the delete is keyed on
     * `(userId, groupId)` and answers 204 whether or not a row was there, so
     * a caller learns the same thing from every id.
     *
     * This looks like an oversight. It is the opposite, and this comment is
     * why it stays.
     */
    visibility: AUTHENTICATED,
    summary: "Fjern en gruppespecifik notifikationsindstilling.",
    description:
      "204, idempotent: deleting an override that is not there is still a " +
      "success (legacy behaviour, pinned by test/notifications.test.ts). " +
      "NOT group-scoped, unlike the PUT on the same path — see the source " +
      "comment. An unresolvable `{ref}` is also 204, for the same reason: a " +
      "status that differed would make this a probe for group slugs.",
    schema: { params: GroupRefParams },
    response: { noContent: true },
    handler: async (request) => {
      await request.data(async (ctx) => {
        const groupId = await resolveGroupIdForDelete(ctx, request.params.ref);
        if (groupId == null) return;
        await notificationsRepo.deleteGroupOverride(ctx, groupId);
      });
    },
  });

  /* the push subscriptions */

  defineRoute(app, {
    method: "GET",
    url: "/me/push-subscriptions",
    visibility: AUTHENTICATED,
    summary: "Mine push-enheder — web, Expo og VoIP i én liste.",
    description:
      "ONE collection over both transports, discriminated by `kind`. The " +
      "legacy `…/push-subscriptions/check` is a FILTER here: `?endpoint=` " +
      "(web) or `?deviceToken=` (expo, voip) returns the 0-or-1 matching row " +
      "instead of `{subscribed: boolean}`, so the client gets the row it " +
      "needs to unsubscribe with. Cursor-paged (D4). These are the only two " +
      "tables in the domain with NO row-level security (QN7): ownership is an " +
      "explicit `user_id = viewer` predicate in the repository and nothing " +
      "else, so one user can never see another's device.",
    schema: {
      querystring: z.strictObject({
        kind: z.enum(PUSH_KINDS).optional(),
        endpoint: z.string().min(1).max(2048).optional(),
        deviceToken: z.string().min(1).max(255).optional(),
        ...paginationFields,
      }),
    },
    response: { collection: PushSubscriptionSchema },
    handler: async (request) => {
      const query = request.query;
      const limit = limitOf(query);

      const fingerprint = cursorFingerprint(
        "pushSubscriptions",
        query.kind ?? "",
        query.endpoint ?? "",
        query.deviceToken ?? "",
      );
      const position = query.cursor
        ? decodeCursor(query.cursor, fingerprint)
        : null;
      /**
       * The key holds `(createdAt, kind)` packed by the ONE convention
       * (`packKey`/`unpackKey`, src/http/cursor.ts). `kind` has to be in it
       * because the two tables have separate sequences: `web` 12 and `expo` 12
       * are two rows sharing the cursor's single `i` slot, so the id alone
       * cannot break the tie across the union.
       */
      const after = position
        ? (() => {
            const [createdAt, kind] = unpackKey(position.key, 2);
            return { createdAt: createdAt ?? "", kind: kind ?? "", id: position.id };
          })()
        : null;

      const page = await request.data((ctx) =>
        notificationsRepo.listPushSubscriptionsPage(ctx, {
          ...(query.kind === undefined ? {} : { kind: query.kind }),
          ...(query.endpoint === undefined ? {} : { endpoint: query.endpoint }),
          ...(query.deviceToken === undefined
            ? {}
            : { deviceToken: query.deviceToken }),
          limit,
          after,
        }),
      );

      return okPage(
        page.rows.map(serializePushSubscription),
        pageInfo({ limit, hasMore: page.hasMore, fingerprint, last: page.last }),
      );
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/me/push-subscriptions",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    status: 201,
    summary: "Registrér denne enhed til push.",
    description:
      "201 + `Location`. The body is a STRICT discriminated union on `kind`, " +
      "replacing the legacy 'tell the two transports apart by which field " +
      "happens to be present' contract; the old `400 'endpoint og keys er " +
      "påkrævet'` is now a schema failure with a field path. The write is an " +
      "UPSERT keyed on the endpoint / device token, so a device MOVES to " +
      "whoever signs in on it and the error counters reset — which is why " +
      "these tables have no RLS (QN7: the write claims a row the writer may " +
      "not read). An unknown `platform` is stored NULL, never rejected (QN2: " +
      "`Platform.OS` can be 'web' and the shell swallows the error, so a " +
      "rejection means the install silently never registers). The VAPID key " +
      "is `GET /meta.pushPublicKey`, not a route here. `Idempotency-Key` is " +
      "accepted and honoured, and not required (§1.8 singleton, not in D13).",
    schema: { body: CreatePushSubscriptionBodySchema },
    response: { data: PushSubscriptionSchema },
    handler: async (request, reply) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const body = request.body;

      const userAgent = summarizeUserAgent(request.headers["user-agent"]);

      const write = async (ctx: DataContext): Promise<string> => {
        if (body.kind === "web") {
          const row = await notificationsRepo.upsertWebPushSubscription(ctx, {
            endpoint: body.endpoint,
            p256dhKey: body.keys.p256dh,
            authKey: body.keys.auth,
            userAgent,
          });
          if (!row) throw new Problem("internalError");
          return pushSubscriptionId("web", row.id);
        }
        if (body.kind === "voip") {
          // OSO-1655 (experiment `calls`): an iPhone's PushKit token. Its
          // bundle id becomes the APNs topic prefix, so only a listed app's
          // is kept; with no list, none is, and the configured topic rings.
          const allowed = config().apnsVoip?.bundleIds ?? null;
          if (allowed && body.bundleId != null && !allowed.includes(body.bundleId)) {
            throw new Problem("validationFailed", {
              fields: [{ path: "bundleId", code: "validationFailed", message: "Not an app this server rings." }],
            });
          }
          const row = await callsRepo.upsertVoipToken(ctx, {
            token: body.deviceToken,
            env: body.env,
            bundleId: allowed ? (body.bundleId ?? null) : null,
          });
          return pushSubscriptionId("voip", row.id);
        }
        const row = await notificationsRepo.upsertExpoPushSubscription(ctx, {
          expoToken: body.deviceToken,
          platform: expoPlatform(body.platform),
          capabilities: expoCapabilities(body.capabilities),
        });
        if (!row) throw new Problem("internalError");
        return pushSubscriptionId("expo", row.id);
      };

      /**
       * READ THE ROW BACK RATHER THAN BUILDING THE ANSWER FROM THE REQUEST.
       *
       * The upsert may have CLAIMED an existing row — that is the whole point
       * of keying on the endpoint — so `createdAt`, `errorCount` and the
       * stored `platform` are facts about a row this request did not
       * necessarily create. Echoing the request back would report `errorCount:
       * 0` and today's date for a device that has been failing for a week.
       */
      const key = optionalIdempotencyKey(request);
      const result = await request.data(async (ctx) => {
        const run = async (): Promise<
          ReturnType<typeof serializePushSubscription>
        > => {
          const id = await write(ctx);
          const row = await findPushSubscription(ctx, id);
          if (!row) throw new Problem("internalError");
          return row;
        };

        if (key == null) return { replay: false, result: await run() };
        return once(
          ctx,
          {
            userId: user.id,
            key,
            requestHash: requestFingerprint(request),
            status: 201,
          },
          run,
        );
      });

      void reply.header(
        "Location",
        `/api/v1/me/push-subscriptions/${result.result.id}`,
      );
      return ok(result.result, result.replay ? { idempotentReplay: true } : {});
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/me/push-subscriptions/:id",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    /**
     * A PENDING session (OSO-2223) may unregister its device as it signs
     * out, or a phone that went pending keeps the account's pushes and call
     * rings (the app's VoIP row goes through here too, `voip_<id>`). Only the
     * caller's own rows: every kind's delete is filtered by the viewer.
     */
    twoStepPending: "allowed",
    summary: "Afmeld denne enhed.",
    description:
      "204 for EVERY well-formed id: one that is yours, one that is " +
      "somebody else's and one that does not exist all answer identically. " +
      "The delete is idempotent and a status difference would be a device " +
      "oracle over two id spaces a signed-in caller can walk. Addressed BY ID " +
      "rather than by a body on a DELETE, which is what the legacy route took.",
    schema: { params: PushSubscriptionParams },
    response: { noContent: true },
    handler: async (request) => {
      const parsed = parsePushSubscriptionId(request.params.id);
      // Unreachable: the param schema's pattern already refused anything else,
      // and a malformed path parameter is a 400 there (§1.5) rather than a
      // silent 204 — being malformed is not the same as naming nothing.
      if (!parsed) throw new Problem("badRequest");

      await request.data((ctx) =>
        notificationsRepo.deletePushSubscriptionById(ctx, parsed.kind, parsed.id),
      );
    },
  });
}

/* internals */

/**
 * The whole preferences document, from the three reads it takes.
 *
 * Shared by the GET and the PATCH so the two cannot disagree about what a
 * saved setting looks like — the same reason `PATCH /me` answers through
 * `buildMe()`.
 */
async function loadPreferences(
  ctx: DataContext,
): Promise<z.infer<typeof NotificationPreferencesSchema>> {
  const [row, overrides] = await Promise.all([
    notificationsRepo.findPreferences(ctx),
    notificationsRepo.listGroupOverrides(ctx),
  ]);
  const activeGroupIds = await notificationsRepo.activeMembershipsAmong(
    ctx,
    overrides.map((o) => o.groupId),
  );
  return serializePreferences({
    row,
    // The ONE restatement of the column defaults (policy.ts), which the
    // delivery rules and the digest scheduler also read. A member with no row
    // is shown exactly what will be applied to them.
    defaults: DEFAULT_PREFERENCES,
    overrides,
    activeGroupIds,
  });
}

/** §1.7's three states, preserved: absent stays absent all the way to the SET. */
function preferencePatch(
  body: z.infer<typeof UpdateNotificationPreferencesBodySchema>,
): notificationsRepo.PreferencesPatch {
  const patch: notificationsRepo.PreferencesPatch = {};
  const booleans = [
    "pushActivity",
    "pushReactions",
    "pushMentions",
    "pushGroups",
    "pushEvents",
    "pushModeration",
    "pushMessages",
    "pushPosts",
    "pushInvites",
    "inAppActivity",
    "inAppReactions",
    "inAppMentions",
    "inAppGroups",
    "inAppEvents",
    "inAppModeration",
    "inAppPosts",
    "inAppInvites",
    "emailActivity",
    "emailReactions",
    "emailMentions",
    "emailGroups",
    "emailEvents",
    "emailModeration",
    "emailMessages",
    "emailPosts",
    "emailInvites",
    "emailNews",
    "dailyDigest",
  ] as const;
  for (const key of booleans) {
    if (body[key] !== undefined) patch[key] = body[key];
  }
  if (body.digestHour !== undefined) patch.digestHour = body.digestHour;
  // `timezone` is DELIBERATELY NOT COPIED HERE. It is the one field that has
  // to be resolved against the database before it can be stored, so the
  // handler sets it from `canonicalTimeZone`; copying the raw string through
  // as well is how the unresolved value would get back in.
  // `null` is a VALUE here and not an absence: "quiet hours off" sends both as
  // null, and `!== undefined` is what tells the two apart.
  if (body.quietHoursStart !== undefined) {
    patch.quietHoursStart = body.quietHoursStart;
  }
  if (body.quietHoursEnd !== undefined) patch.quietHoursEnd = body.quietHoursEnd;
  return patch;
}

/**
 * `{ref}` -> a group id, for the DELETE that is deliberately NOT group-scoped.
 *
 * A numeric ref is used DIRECTLY, with no lookup at all: the delete is keyed
 * on `(userId, groupId)` and a row that is not the viewer's is not there, so
 * resolving the group would only be a chance to 404 on one the viewer may no
 * longer see — which is the exact row this route exists to let them clear.
 *
 * A SLUG has to be resolved, and that lookup is guarded (it is the ordinary
 * repository read). A slug the viewer cannot resolve answers `null` and the
 * route answers 204, the same as every other outcome.
 */
async function resolveGroupIdForDelete(
  ctx: DataContext,
  raw: string,
): Promise<number | null> {
  const ref = parseGroupRef(raw);
  if (!ref) return null;
  if (ref.kind === "id") return ref.id;
  const access = await groupsRepo.loadGroupAccessByRef(ctx, ref);
  return access?.groupId ?? null;
}

/** `web_12` -> `{kind: "web", id: 12}`. The other half of `pushSubscriptionId`. */
function parsePushSubscriptionId(
  raw: string,
): { kind: (typeof PUSH_KINDS)[number]; id: number } | null {
  const match = PUSH_SUBSCRIPTION_ID.exec(raw);
  if (!match) return null;
  const id = Number(raw.slice(raw.indexOf("_") + 1));
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return { kind: match[1] === "expo" ? "expo" : match[1] === "voip" ? "voip" : "web", id };
}

/** One row back, by its prefixed id, for the 201's body. */
async function findPushSubscription(
  ctx: DataContext,
  prefixedId: string,
): Promise<z.infer<typeof PushSubscriptionSchema> | null> {
  const parsed = parsePushSubscriptionId(prefixedId);
  if (!parsed) return null;
  const row = await notificationsRepo.findPushSubscriptionById(
    ctx,
    parsed.kind,
    parsed.id,
  );
  return row ? serializePushSubscription(row) : null;
}

/**
 * QN2. `platform` comes straight from `Platform.OS`, which is
 * `"ios" | "android" | "web"` — and `"web"` is not a `push_platform` enum
 * label, so storing it verbatim makes the INSERT fail and the app silently
 * never registers for push. Unknown platforms are NULL: the column is
 * descriptive and Expo routes by token, not by what we recorded.
 */
function expoPlatform(value: string | undefined): "ios" | "android" | null {
  return value === "ios" || value === "android" ? value : null;
}

/** What a build says it draws (OSO-1028), bounded here rather than refused: 1-32 characters, at most 16 words. */
function expoCapabilities(value: string[] | undefined): string[] {
  return (value ?? []).filter((word) => word.length >= 1 && word.length <= 32).slice(0, 16);
}

