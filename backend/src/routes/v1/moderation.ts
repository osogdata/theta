import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  contentRepo,
  groupsRepo,
  eventsRepo,
  LockScope,
  lockActor,
  moderationRepo,
} from "../../data/index.ts";
import type { DataContext } from "../../data/context.ts";
import type { FlagStatus } from "../../data/moderation.ts";
import { QUEUE_HIDE_REASON } from "../../data/content.ts";
import {
  cursorFingerprint,
  decodeCursor,
  limitOf,
  pageInfo,
  paginationFields,
} from "../../http/cursor.ts";
import {
  AUTHENTICATED,
  defineRoute,
  groupVisible,
} from "../../http/define-route.ts";
import { ok, okPage } from "../../http/envelope.ts";
import { requireGroupScope } from "../../http/group-scope.ts";
import {
  once,
  requestFingerprint,
  requireIdempotencyKey,
} from "../../http/idempotency.ts";
import { Problem } from "../../http/problems.ts";
import { eventPostViewer } from "../../modules/events/viewer.ts";
import { viewerForPost } from "../../modules/content/postViewer.ts";
import { viewerForGroup } from "../../modules/content/assemble.ts";
import { canModerate, contentRuleAllows } from "../../modules/groups/access.ts";
import {
  notifyContentFlagged,
  notifyPostRejected,
} from "../../modules/notifications/producers.ts";
import { resolveCitedRule } from "../../modules/moderation/cited-rule.ts";
import {
  assembleFlags,
  assembleHiddenPosts,
  serializeBannedWord,
} from "../../modules/moderation/serialize.ts";
import {
  BannedWordSchema,
  CreateBannedWordBodySchema,
  CreateFlagBodySchema,
  FLAG_STATUSES,
  FlagRemovalVerdictBodySchema,
  FlagSchema,
  FlagVerdictBodySchema,
  HiddenPostSchema,
  type Flag,
} from "../../schemas/moderation.ts";
import { postCapabilities } from "../../modules/content/capabilities.ts";
import { requireReadableThread } from "../../modules/content/thread-access.ts";
import { t } from "../../lib/i18n.ts";
import conversationMessages from "../../messages/conversations.ts";
import postMessages from "../../messages/posts.ts";
import { refuseEventCard } from "../../modules/events/announcement.ts";

/**
 * MODERATION — spec §2.11
 *
 * Eight operations, and the shape of every one of them is decided by two
 * rules that pull in opposite directions and have to be reconciled per route.
 *
 * The three verdicts are named actions, not a state machine (D10c). `approve` /
 * `reject` / `delete` became `dismiss` / `hide-post` / `delete-post` — named
 * after the EFFECT, because "approve" never said whether the post or the report
 * was approved, and the two are opposites. Each keeps its own URL, its own
 * authorizer, its own Zod body and its own audit line.
 *
 * They are deliberately NOT `PATCH /flags/{id} {status}`. A state-machine
 * PATCH reconstructs intent from a diff: the server would have to infer "the
 * moderator meant to remove the post" from `status` changing to a value, and
 * every consequence — which notification fires, whether the post is
 * un-hidden, whether the thread counters need recomputing — would hang off
 * that inference instead of off the request line. The flag row remains the
 * audit record either way, and "what did the moderators do last month" stays a
 * `GROUP BY`.
 *
 * 404 OR 403 — DECIDED ONCE, HERE, AND THE SAME EVERYWHERE BELOW
 * D7 is unconditional about READS: a denied read is a 404 byte-identical to a
 * missing one. §1.5 gives WRITES a 403 "when the caller can already see the
 * thing". Applied to this surface that splits in two, and the split is on
 * WHETHER THE SUBJECT IS ITSELF A SECRET:
 *
 *   A FLAG IS A PER-ROW SECRET. Which posts have been reported, and by whom,
 *   is exactly what the queue exists to protect — a plain member learning that
 *   flag #481 exists in their group learns something the queue would never
 *   have told them. So `GET /groups/{ref}/flags` AND all three verdict routes
 *   answer 404 to a non-moderator: they cannot see the thing, so §1.5's own
 *   precondition for a 403 is not met. This also removes the oracle: 404 for a
 *   flag that exists and 404 for one that does not are the same answer.
 *
 *   A WORDLIST IS NOT. Every group has one; only its CONTENTS are gated, and
 *   `can.moderate: false` on the group has already told the client not to
 *   offer the screen. So the READ is still a 404 (D7 admits no exception) and
 *   the two WRITES are a 403 — checked BEFORE the word is looked up, so the
 *   403 cannot be used to enumerate word ids either.
 *
 * Why the content rule is applied by hand. `canModerate(access)` used to return
 * true for platform staff (the arm went with OSO-517). `contentRuleAllows`
 * never granted them (§6.1 ruling 3 — no ambient superuser), and neither does
 * `app_can_see_group_content`. The `moderation_flags` RLS policy, however,
 * still carries `OR app_is_staff()`, so the hand-applied rule below stays: it
 * is what keeps the three layers answering the same thing should a staff arm
 * ever return one level up.
 *
 * On a group-prefixed route those three are reconciled for free: the guard
 * applies `contentRuleAllows` and a staff non-member is 404'd before any
 * handler runs. The three `/flags/{id}` routes are NOT group-prefixed — the
 * group comes from the flag row — so nothing applies it for them, and a site
 * admin who was never added to a private group would pass every application
 * check, fire a notification, and then have their `UPDATE posts` match zero
 * rows because the posts policy has no staff arm. A verdict that reports
 * success and changes nothing is the worst outcome available.
 *
 * So those three routes apply `contentRuleAllows` THEMSELVES, in the same
 * order the guard would have, and a staff non-member gets the same 404 they
 * would have got from `/groups/{ref}/flags`. Asserted per principal in
 * test/api-v1-moderation.test.ts.
 */

/**
 * A day's reports to a group's moderators from one person (OSO-2216), on a
 * rolling 24 hours. Twenty, as an illegal-content report: both are about one
 * post or comment each, and going through a thread can honestly take several.
 */
const FLAGS_PER_DAY = 20;

const RefParams = z.object({
  ref: z.string().min(1).meta({ description: "Group id or slug" }),
});

const PostIdParams = z.object({ id: z.coerce.number().int().positive() });
const FlagIdParams = z.object({ id: z.coerce.number().int().positive() });
const WordParams = RefParams.extend({
  id: z.coerce.number().int().positive(),
});

/**
 * `?status=` accepts the wire vocabulary, plus `all` for the queue's "Alle"
 * tab. `pending` is the default, matching the legacy route and matching the
 * screen: a moderator opening the queue is looking for work, not for history.
 *
 * NO `ifChanged`. §1.10 fixes the pollable reads at nine and names all of
 * them; the moderation queue is not one, and adding a `state` token here would
 * be inventing contract rather than porting it. The queue is opened, worked
 * and closed — it is not a screen anybody leaves running.
 */
const QueueQuery = z.strictObject({
  status: z.enum([...FLAG_STATUSES, "all"]).optional(),
  ...paginationFields,
});

export async function moderationRoutes(app: FastifyInstance): Promise<void> {
  /* reporting */

  defineRoute(app, {
    method: "POST",
    url: "/posts/:id/flags",
    unverified: "allowed",
    /**
     * NOT GROUP-PREFIXED, so it cannot declare `group:*` — `installRouteGuard`
     * refuses a group rule on a URL with no `:ref`, at boot. It follows
     * ./posts.ts instead: AUTHENTICATED, then the content rule applied inside
     * the handler by the repository read that resolves the post.
     *
     * THE GROUP IS DERIVED FROM THE POST and is not in the body. The legacy
     * route was `POST /theta/groups/:id/moderation/flag {post_id}` — a client
     * naming both — and the mismatch case ("this post is not in that group")
     * had to be handled. Here it is not expressible.
     */
    visibility: AUTHENTICATED,
    status: 201,
    summary: "Anmeld et opslag eller en kommentar.",
    description:
      "The group is derived from the post, so a client cannot name the wrong " +
      "one. Requires an `Idempotency-Key` (D13 names 'flag' explicitly). " +
      "Refused for the author, for a moderator (who acts directly instead of " +
      "queueing work for themselves) and for anyone who is not an active " +
      "member — all 403 — and a SECOND report of the same post is `409 " +
      "conflict`, which is what `can.flag` on the post already said. An " +
      "optional `ruleId` names the group rule the reporter says was broken " +
      "(OSO-648); it must be a rule of the post's own group. Capped at 20 " +
      "a day (`429 rateLimited`).",
    schema: { params: PostIdParams, body: CreateFlagBodySchema },
    response: { data: FlagSchema },
    handler: async (request, reply) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const postId = request.params.id;
      const reason = request.body.reason?.trim() || null;

      const key = requireIdempotencyKey(request);
      const requestHash = requestFingerprint(request);

      const created = await request.data(async (ctx) =>
        once(
          ctx,
          { userId: user.id, key, requestHash, status: 201 },
          async () => {
            /**
             * `findPostForWrite` applies `postReadable` — the GROUP half and
             * the CONTAINER half — so an invisible post (a private group's, a
             * private event's discussion, a deleted one, a DM message id) is a
             * 404 identical to a post that never existed (D7). It also carries
             * the author, which is what "you cannot report your own" needs.
             *
             * It said `postVisible`, which is `groupVisible` alone, and that
             * stopped being true when `findPostForWrite` was swapped over: a
             * reader reasoning from it would conclude the container is
             * unguarded here and either re-add a redundant filter or, the
             * direction that costs something, re-narrow the reader upstream.
             */
            const post = await contentRepo.findPostForWrite(ctx, postId);
            if (!post || post.deletedAt) throw new Problem("notFound");

            // An event post's reader is the event's (`viewerForPost`).
            const viewer = await viewerForPost(ctx, post, user.id);

            /**
             * A HIDDEN POST IS NOT REPORTABLE, BECAUSE IT IS NOT READABLE —
             * AND NEITHER IS A COMMENT INSIDE A HIDDEN THREAD.
             *
             * `findPostForWrite` filters neither `hidden_at` nor the root's.
             * The 201 below EMBEDS the reported content, so admitting a row
             * this route may not read serves a moderator-hidden body straight
             * back to the member who reported it — the same disclosure
             * `GET /posts/{id}` refuses, through another door, to precisely
             * the principal the hide was aimed at. Post ids are one global
             * sequence, so "report it to read it" is enumerable.
             *
             * THE RULE IS THE READ'S RULE, AND NOW IT IS THE READ'S FUNCTION.
             * Both halves were spelled out here by hand — `post.hiddenAt &&
             * !isAuthor && !canModerate`, then the same three terms again
             * against the root — while `GET /posts/{id}`, `GET /posts/{id}/
             * comments`, `PATCH /posts/{id}` and `POST /posts/{id}/comments`
             * all go through `requireReadableThread`. Four spellings of one
             * rule is how the last drift started; this is the fourth site
             * converted, and the hand-written pair is gone.
             *
             * WHOSE AUTHORSHIP COUNTS ONE LEVEL UP is unchanged and is the
             * reason the shared function was written from this block: the
             * ROOT's author, not the comment's. Both of the principals it
             * admits are then refused the REPORT itself a few lines below —
             * the author with "not your own", a moderator with "act directly"
             * — which is a 403, because they can see the thing (§1.5). Two
             * different questions, asked in the order the read asks them.
             */
            await requireReadableThread(ctx, post, viewer);
            // OSO-1209: an event's card is not reportable; the event is moderated as one.
            refuseEventCard(post);

            const hasFlagged = (
              await contentRepo.flaggedByViewerFor(ctx, [postId])
            ).has(postId);

            /**
             * THE GUARD AND THE `can` BLOCK ARE ONE FUNCTION (D11).
             *
             * `postCapabilities().flag` is the predicate the post's own card
             * publishes, so a client that drew the button from `can.flag` and
             * a server that accepts the report cannot disagree. The branches
             * below only decide WHICH refusal to name — they are not a second
             * statement of the rule, and the assertion after them is what
             * keeps them from becoming one.
             */
            const can = postCapabilities(
              {
                authorId: post.authorId,
                isAnonymous: post.isAnonymous,
                isHidden: post.hiddenAt != null,
                isPublished: post.publishedAt != null,
                hasFlagged,
                isPinned: post.pinnedAt != null,
                isPublic: post.isPublic && post.mayBePublic,
                mayBePublic: post.mayBePublic,
                isPublicStored: post.isPublic,
                // Only `can.flag` is read here.
                inChatToShare: false,
                mayBookmark: false,
              },
              viewer,
            );

            if (!can.flag) {
              // A WRITE, so 403 — the caller is looking at the post right now
              // and a 404 would invent a secret out of it (§1.5).
              if (!viewer.isActiveMember) {
                throw new Problem("membershipRequired", {
                  message: t(postMessages).memberToReport,
                });
              }
              if (post.authorId === user.id) {
                throw new Problem("forbidden", {
                  message: t(postMessages).cannotReportOwn,
                });
              }
              // OSO-1643 (D7): a groupless discussion has no group queue;
              // a report goes to Theta (`POST /posts/{id}/reports`).
              if (viewer.groupless) throw new Problem("forbidden");
              if (viewer.canModerate) {
                /**
                 * A BEHAVIOUR CHANGE, and it is deliberate. The legacy handler
                 * let a moderator file a flag; the UI has never offered them
                 * the button. §2.11 #106's auth column says "not a mod", and a
                 * moderator queueing work for themselves is a queue entry
                 * nobody else will action.
                 */
                throw new Problem("forbidden", {
                  message: t(postMessages).moderatorsActDirectly,
                });
              }
              /**
               * ALREADY REPORTED. `409`, not the legacy `422`: the body is
               * well-formed and the refusal is about the current STATE, which
               * is §1.5's own definition of that code. The closed problem
               * vocabulary has no `alreadyFlagged`, and inventing one for a
               * state conflict `conflict` already names would widen a
               * deliberately closed set.
               */
              throw new Problem("conflict", {
                message: t(postMessages).alreadyReported,
              });
            }

            // Locked before the count, so two at once cannot both count under the cap.
            await lockActor(ctx, LockScope.reports, user.id);
            const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
            if ((await moderationRepo.countFlagsCreatedSince(ctx, user.id, since)) >= FLAGS_PER_DAY) {
              throw new Problem("rateLimited", {
                message: t(conversationMessages).reportsPerDay(FLAGS_PER_DAY),
              });
            }

            /**
             * THE INVARIANT IS THE INDEX, AND THIS IS WHERE IT SPEAKS.
             *
             * `can.flag` above chose the refusal to name; it cannot ENFORCE
             * one-report-per-(post, viewer), because it read in a different
             * statement from this insert — three simultaneous taps all read
             * "not flagged yet" and all inserted, giving three queue rows and
             * three moderator notification fan-outs from one member. `null`
             * here is `moderation_flags_post_flagged_by_uniq` (drizzle/0018)
             * refusing the duplicate, and it produces THE SAME 409 the check
             * above produces, so the race cannot be told from the sequence.
             */
            // The reporter's cited rule, checked against the post's own
            // group exactly as a verdict's citation is.
            const reportedRule = await resolveCitedRule(
              ctx,
              post.groupId,
              request.body.ruleId,
            );
            const inserted = await moderationRepo.insertFlag(ctx, {
              postId,
              groupId: post.groupId,
              flaggedById: user.id,
              reason,
              reportedRuleId: reportedRule?.id ?? null,
            });
            if (!inserted) {
              throw new Problem("conflict", {
                message: t(postMessages).alreadyReported,
              });
            }

            /**
             * The producer withholds an ANONYMOUS post's author from the
             * moderators' notification (quirk NP3) — reporting an anonymous
             * post used to be a reliable way to have the platform tell the
             * group's moderators who wrote it. Unchanged here; the queue's
             * `anonymousAuthorRef` is the sanctioned channel and it names
             * nobody.
             */
            await notifyContentFlagged(ctx, {
              postId,
              groupId: post.groupId,
              reason,
              actorId: user.id,
            });

            return readFlag(ctx, inserted.id, viewer);
          },
        ),
      );

      void reply.header("Location", `/api/v1/flags/${created.result.id}`);
      return ok(
        created.result,
        created.replay ? { idempotentReplay: true } : {},
      );
    },
  });

  /* the queue */

  defineRoute(app, {
    method: "GET",
    url: "/groups/:ref/flags",
    visibility: groupVisible,
    summary: "Gruppens modereringskø, med det anmeldte indhold indlejret.",
    description:
      "Cursor-paged on `(createdAt DESC, id DESC)`; `?status=` defaults to " +
      "`pending` and accepts `all`. NO `total` (D4) — the count already has a " +
      "home on `Group.pendingCounts.flags`. Each row embeds what was " +
      "reported as a discriminated union: a live post, a live comment, or a " +
      "removed row whose attachments and reactions are no longer readable. " +
      "Several flags can name the same post or comment; a verdict on any of " +
      "them closes every pending one with the same ruling. " +
      "A non-moderator gets a 404 byte-identical to a group with no queue.",
    schema: { params: RefParams, querystring: QueueQuery },
    response: { collection: FlagSchema },
    handler: async (request) => {
      const { access } = requireGroupScope(request);
      const wire = request.query.status ?? "pending";
      // No translation: the wire vocabulary IS the Postgres one since
      // drizzle/0032, and this assignment is what proves it still is.
      const status: FlagStatus | null = wire === "all" ? null : wire;
      const limit = limitOf(request.query);

      /**
       * The STATUS is in the fingerprint, so a cursor minted against
       * `?status=pending` cannot page `?status=all` and silently return rows
       * the caller filtered out (§1.3). So is the group: a cursor is not
       * portable between queues.
       */
      const fingerprint = cursorFingerprint("groupFlags", access.groupId, wire);
      const after = request.query.cursor
        ? decodeCursor(request.query.cursor, fingerprint)
        : null;

      const viewer = viewerForGroup(access, request.viewer.id);

      const result = await request.data(async (ctx) => {
        // A DENIED READ IS A 404 (D7), and it is checked before anything is
        // looked up so it cannot differ by a millisecond either.
        if (!viewer.canModerate) throw new Problem("notFound");

        const page = await moderationRepo.listFlagsPage(ctx, access.groupId, {
          status,
          limit,
          after,
        });
        return { page, items: await assembleFlags(ctx, page.rows, viewer) };
      });

      return okPage(
        result.items,
        pageInfo({
          limit,
          hasMore: result.page.hasMore,
          fingerprint,
          last: result.page.last,
        }),
      );
    },
  });

  /* the hidden posts */

  defineRoute(app, {
    method: "GET",
    url: "/groups/:ref/hidden-posts",
    visibility: groupVisible,
    summary: "Gruppens skjulte opslag og kommentarer.",
    description:
      "Everything the group's moderators have hidden, posts and comments, " +
      "however it was hidden: a verdict in the queue or the post's own menu. " +
      "Newest hide first, cursor-paged on `(hiddenAt DESC, id DESC)`, no " +
      "`total` (D4). Each row says who hid it, when and why, embeds the " +
      "content as the queue does, and carries `can.unhide` for " +
      "`POST /posts/{id}/unhide`. A post held by approval mode, one hidden by " +
      "Theta's staff and a deleted one are not listed. A non-moderator gets " +
      "a 404 byte-identical to the queue's.",
    schema: { params: RefParams, querystring: z.strictObject({ ...paginationFields }) },
    response: { collection: HiddenPostSchema },
    handler: async (request) => {
      const { access } = requireGroupScope(request);
      const limit = limitOf(request.query);
      const fingerprint = cursorFingerprint("groupHiddenPosts", access.groupId);
      const after = request.query.cursor
        ? decodeCursor(request.query.cursor, fingerprint)
        : null;

      const viewer = viewerForGroup(access, request.viewer.id);

      const result = await request.data(async (ctx) => {
        if (!viewer.canModerate) throw new Problem("notFound");
        const page = await moderationRepo.listHiddenPostsPage(ctx, access.groupId, {
          limit,
          after,
        });
        return { page, items: await assembleHiddenPosts(ctx, page.rows, viewer) };
      });

      return okPage(
        result.items,
        pageInfo({
          limit,
          hasMore: result.page.hasMore,
          fingerprint,
          last: result.page.last,
        }),
      );
    },
  });

  /* the verdicts */

  defineRoute(app, {
    method: "POST",
    url: "/flags/:id/dismiss",
    visibility: AUTHENTICATED,
    summary: "Afvis anmeldelsen — opslaget bliver stående.",
    description:
      "The report is closed and the content stands. In `approval_mode` this " +
      "also PUBLISHES a post that was held for review — which is what 'the " +
      "post stands' means there, and the response says so through " +
      "`content.post.isHidden`. In `flag_mode` a post hidden by an earlier " +
      "`hide-post` verdict stays hidden: that was a separate decision and " +
      "dismissing a different report does not reverse it. A flag that is no " +
      "longer pending is `409 conflict`.",
    schema: { params: FlagIdParams, body: FlagVerdictBodySchema },
    response: { data: FlagSchema },
    handler: async (request) =>
      ok(
        await request.data(async (ctx) => {
          const { flag, moderationMode, viewer, user } = await requireVerdict(
            request,
            ctx,
          );
          await applyVerdict(ctx, flag, "dismissed", user.id, request.body.note);

          /**
           * BEHAVIOUR PRESERVED, and it is narrower than it looks: the post is
           * un-hidden ONLY in `approval_mode`, and only if it was hidden.
           *
           * In `flag_mode` a hidden post was hidden by a moderator's explicit
           * `hide-post`, and dismissing some other report on the same post
           * must not silently reverse that decision. In `approval_mode` the
           * hide was the SYSTEM holding the post for review, and clearing the
           * report is the review. Same field, two different reasons for being
           * set, and only one of them is this route's to clear.
           */
          if (
            moderationMode === "approval_mode" &&
            flag.postHiddenAt != null &&
            flag.postDeletedAt == null
          ) {
            await contentRepo.setHidden(ctx, flag.postId, false, null, null);
          }

          return readFlag(ctx, flag.id, viewer);
        }),
      ),
  });

  defineRoute(app, {
    method: "POST",
    url: "/flags/:id/hide-post",
    visibility: AUTHENTICATED,
    summary: "Fasthold anmeldelsen og skjul opslaget.",
    description:
      "The report is upheld and the content is hidden — reversibly, through " +
      "the same `contentRepo.setHidden` that `POST /posts/{id}/hide` uses, so " +
      "there is one definition of hidden. The author is notified BEFORE the " +
      "hide, so the excerpt in the notification is the text that was actually " +
      "acted on. An optional `ruleId` cites the group rule the content broke " +
      "(OSO-648) — it must be a rule of the flag's own group — and the " +
      "author's notification then names it. A flag that is no longer pending " +
      "is `409 conflict`.",
    schema: { params: FlagIdParams, body: FlagRemovalVerdictBodySchema },
    response: { data: FlagSchema },
    handler: async (request) =>
      ok(
        await request.data(async (ctx) => {
          const { flag, viewer, user } = await requireVerdict(request, ctx);
          const note = request.body.note?.trim() || null;
          const rule = await resolveCitedRule(ctx, flag.groupId, request.body.ruleId);
          await applyVerdict(ctx, flag, "post_hidden", user.id, note, rule?.id ?? null);

          /**
           * A post an earlier verdict already REMOVED gets the flag closed and
           * nothing else. Notifying its author a second time that their post
           * was taken down — for a post that is already gone — is the double
           * notification the pending guard exists to prevent, arriving by
           * another door.
           */
          if (flag.postDeletedAt == null) {
            /**
             * ORDER IS LOAD-BEARING. The notification carries an EXCERPT of
             * the body, read through `postNotificationContext`, and it fires
             * before the hide so the author is shown the text that was acted
             * on. The plugin's `ModerationController#reject_flag` did the same
             * for the same reason.
             *
             * NOT TWICE (OSO-672). A post a moderator already hid (the ⋮-menu's
             * hide, or an earlier verdict on another report) told its author
             * then; this verdict only closes the flag. A post HELD for approval
             * is hidden too, but nobody told its author anything, so rejecting
             * it here still does.
             */
            if (flag.postHiddenAt == null || flag.postHeld) {
              await notifyPostRejected(ctx, {
                postId: flag.postId,
                groupId: flag.groupId,
                reviewNote: note,
                rule: rule ? { position: rule.position, title: rule.title } : null,
                removal: "hidden",
                actorId: user.id,
              });
            }
            // Already hidden by a moderator: the verdict is still recorded,
            // the write is not repeated. `hidden_at` is when it was hidden,
            // not when it was last confirmed. A post approval mode is HOLDING
            // is rewritten: the hold becomes this moderator's hide, so it
            // leaves "Afventer godkendelse" and lands in the "Skjult" tab.
            if (flag.postHiddenAt == null || flag.postHeld) {
              await contentRepo.setHidden(
                ctx,
                flag.postId,
                true,
                // The same words the ⋮-menu's hide records (drizzle/0185).
                rule ? `Regel ${rule.position}: ${rule.title}` : QUEUE_HIDE_REASON,
                user.id,
              );
            }
            await refreshIfComment(ctx, flag);
          }

          return readFlag(ctx, flag.id, viewer);
        }),
      ),
  });

  defineRoute(app, {
    method: "POST",
    url: "/flags/:id/delete-post",
    visibility: AUTHENTICATED,
    summary: "Fasthold anmeldelsen og slet opslaget.",
    description:
      "Soft and reversible in the database, final in the product. The flag " +
      "row remains the audit record and the response still renders what was " +
      "removed — as `content.state: \"removed\"`, NOT as a post card: after " +
      "the delete `app_can_see_post` filters the row, so its attachments and " +
      "reactions are no longer readable and a card built for it would be " +
      "quietly missing them. An optional `ruleId` cites the group rule the " +
      "content broke (OSO-648), exactly as on `hide-post`. A flag that is no " +
      "longer pending is `409`.",
    schema: { params: FlagIdParams, body: FlagRemovalVerdictBodySchema },
    response: { data: FlagSchema },
    handler: async (request) =>
      ok(
        await request.data(async (ctx) => {
          const { flag, viewer, user } = await requireVerdict(request, ctx);
          const note = request.body.note?.trim() || null;
          const rule = await resolveCitedRule(ctx, flag.groupId, request.body.ruleId);
          await applyVerdict(ctx, flag, "post_deleted", user.id, note, rule?.id ?? null);

          if (flag.postDeletedAt == null) {
            // Before the delete, for the same excerpt reason as hide-post.
            await notifyPostRejected(ctx, {
              postId: flag.postId,
              groupId: flag.groupId,
              reviewNote: note,
              rule: rule ? { position: rule.position, title: rule.title } : null,
              removal: "deleted",
              actorId: user.id,
            });
            await contentRepo.softDeletePost(ctx, flag.postId, user.id);
            await refreshIfComment(ctx, flag);
          }

          return readFlag(ctx, flag.id, viewer);
        }),
      ),
  });

  /* banned words */

  defineRoute(app, {
    method: "GET",
    url: "/groups/:ref/banned-words",
    visibility: groupVisible,
    summary: "Gruppens ordliste.",
    description:
      "Cursor-paged on `(word ASC, id ASC)`. A twelve-row list still gets a " +
      "cursor: D4 admits no exception for size, and retrofitting pagination " +
      "onto a shipped collection is the one thing that cannot be done " +
      "additively. A non-moderator gets a 404 (D7).",
    schema: {
      params: RefParams,
      querystring: z.strictObject({ ...paginationFields }),
    },
    response: { collection: BannedWordSchema },
    handler: async (request) => {
      const { access } = requireGroupScope(request);
      const limit = limitOf(request.query);
      const fingerprint = cursorFingerprint("bannedWords", access.groupId);
      const after = request.query.cursor
        ? decodeCursor(request.query.cursor, fingerprint)
        : null;
      const viewer = viewerForGroup(access, request.viewer.id);

      const result = await request.data(async (ctx) => {
        if (!viewer.canModerate) throw new Problem("notFound");
        return moderationRepo.listBannedWordsPage(ctx, access.groupId, {
          limit,
          after,
        });
      });

      return okPage(
        result.rows.map((row) => serializeBannedWord(row, viewer)),
        pageInfo({
          limit,
          hasMore: result.hasMore,
          fingerprint,
          last: result.last,
        }),
      );
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/groups/:ref/banned-words",
    visibility: groupVisible,
    status: 201,
    summary: "Tilføj et ord til listen.",
    description:
      "Stored lower-cased, because the matcher ignores case and the " +
      "`(group_id, word)` unique index has to mean what an admin expects. " +
      "The matcher also folds compatibility letters (NFKC) and ignores " +
      "invisible characters, in the text and in the word (OSO-2215). " +
      "A duplicate is `409 conflict`. " +
      "MODERATOR, per §2.11 #111 — the legacy route required an ADMIN here " +
      "while requiring only a moderator to READ the same list, and no reason " +
      "for the asymmetry was ever written down. An `Idempotency-Key` is " +
      "accepted but not required: D13's list does not include a banned word, " +
      "and the unique index already makes a retry harmless.",
    schema: { params: RefParams, body: CreateBannedWordBodySchema },
    response: { data: BannedWordSchema },
    handler: async (request, reply) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const { access } = requireGroupScope(request);
      const viewer = viewerForGroup(access, user.id);
      const word = request.body.word.trim().toLowerCase();

      const created = await request.data(async (ctx) => {
        // A denied WRITE on a subject that is not itself a secret: 403, and
        // checked before the insert so it cannot be an existence probe.
        if (!viewer.canModerate) {
          throw new Problem("forbidden", {
            message: t(postMessages).onlyModeratorsEditWords,
          });
        }
        const row = await moderationRepo.insertBannedWord(
          ctx,
          access.groupId,
          word,
        );
        if (!row) {
          throw new Problem("conflict", {
            message: t(postMessages).wordAlreadyListed,
          });
        }
        return serializeBannedWord(row, viewer);
      });

      void reply.header(
        "Location",
        `/api/v1/groups/${access.groupId}/banned-words/${created.id}`,
      );
      return ok(created);
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/groups/:ref/banned-words/:id",
    visibility: groupVisible,
    summary: "Fjern et ord fra listen.",
    description:
      "204, no body. The delete is scoped to `(group_id, id)`, so a word id " +
      "from another group is a 404 rather than a cross-group delete.",
    schema: { params: WordParams },
    response: { noContent: true },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const { access } = requireGroupScope(request);
      const viewer = viewerForGroup(access, user.id);

      await request.data(async (ctx) => {
        if (!viewer.canModerate) {
          throw new Problem("forbidden", {
            message: t(postMessages).onlyModeratorsEditWords,
          });
        }
        const removed = await moderationRepo.deleteBannedWord(
          ctx,
          access.groupId,
          request.params.id,
        );
        if (!removed) throw new Problem("notFound");
      });
    },
  });
}

/* helpers */

/**
 * Resolve a flag, apply the whole access ladder, and hand back the four things
 * every verdict needs.
 *
 * The ORDER is the contract, and each rung answers the code the rung above it
 * could not:
 *
 *   1. `findFlagForReview` — RLS refuses a flag in a group the viewer cannot
 *      read, so `null` covers "no such flag" and "not yours to know" with one
 *      404 (D7).
 *   2. `loadGroupAccess` — the EXISTENCE rule. A secret group the viewer is
 *      not in was already handled at 1; this catches a group deleted between
 *      two reads.
 *   3. `contentRuleAllows` — the CONTENT rule, applied by hand because this
 *      route is not group-prefixed and nothing else applies it. It is what
 *      404s a staff non-member: see the file header.
 *   4. `canModerate` — 404, not 403, because a flag is a per-row secret and a
 *      non-moderator has not been told this one exists.
 */
async function requireVerdict(
  request: {
    optionalUser: () => { id: number } | null;
    params: { id: number };
    viewer: { id: number | null };
  },
  ctx: DataContext,
) {
  const user = request.optionalUser();
  if (!user) throw new Problem("unauthenticated");

  const flag = await moderationRepo.findFlagForReview(ctx, request.params.id);
  if (!flag) throw new Problem("notFound");

  /**
   * A REPORT ON AN EVENT POST IS THE EVENT'S MODERATORS' (2026-10-07): the
   * moderators of every group the event is shared in are one team, so any of
   * them may settle it, and it is settled for all. Approval mode is the
   * strictest rule among those groups — any of them in approval mode.
   */
  const eventId = await moderationRepo.eventIdOfPost(ctx, flag.postId);
  if (eventId != null) {
    const viewer = await eventPostViewer(ctx, eventId);
    if (!viewer.canModerate) throw new Problem("notFound");
    const rules = await eventsRepo.eventWriteRules(ctx, eventId);
    const moderationMode: "approval_mode" | "flag_mode" = rules.approval ? "approval_mode" : "flag_mode";
    return { flag, moderationMode, viewer, user };
  }

  const access = await groupsRepo.loadGroupAccess(ctx, flag.groupId);
  if (!access) throw new Problem("notFound");
  if (!contentRuleAllows(access)) throw new Problem("notFound");
  if (!canModerate(access)) throw new Problem("notFound");

  return { flag, moderationMode: access.moderationMode, viewer: viewerForGroup(access, user.id), user };
}

/**
 * The state transition: the open reports locked, then closed in one UPDATE.
 *
 * `409 conflict` when it did not apply, which means the flag is no longer
 * pending. Closes the other open reports on the same post or comment too. The
 * pending rows are locked before the write for the reason
 * `test/concurrency.test.ts` exists: two moderators clicking at
 * once would both read `pending`, both act, and the author would be told twice
 * that their post was removed while the record of who closed the case was
 * overwritten by whoever finished second.
 */
async function applyVerdict(
  ctx: DataContext,
  flag: { id: number; postId: number },
  status: Exclude<FlagStatus, "pending">,
  reviewedById: number,
  note: string | null | undefined,
  ruleId: number | null = null,
): Promise<void> {
  const applied = await moderationRepo.reviewFlagIfPending(ctx, flag, {
    status,
    reviewedById,
    reviewNote: note?.trim() || null,
    ruleId,
  });
  if (!applied) {
    throw new Problem("conflict", {
      message: t(postMessages).reportAlreadyResolved,
    });
  }
}

/**
 * A hidden or deleted COMMENT changes its root's stored `reply_count`; a root
 * post has no parent to recount. Exactly what `POST /posts/{id}/hide` and
 * `DELETE /posts/{id}` already do, called from here so a verdict and a direct
 * moderator action leave the thread in the same state — the legacy verdict
 * path did neither, so `replyCount` drifted after a moderator acted through
 * the queue instead of through the post.
 */
async function refreshIfComment(
  ctx: DataContext,
  flag: { postParentId: number | null; postRootId: number },
): Promise<void> {
  if (flag.postParentId == null) return;
  await contentRepo.refreshThreadCounters(ctx, flag.postRootId, {
    bump: false,
  });
}

/**
 * Read the flag back through the SAME assembly the queue uses, so "what a flag
 * looks like" has one definition and a row spliced in by a client after a
 * verdict is the row it would have polled.
 */
async function readFlag(
  ctx: DataContext,
  flagId: number,
  viewer: Parameters<typeof assembleFlags>[2],
): Promise<Flag> {
  const row = await moderationRepo.findFlag(ctx, flagId);
  if (!row) throw new Problem("internalError");
  const [flag] = await assembleFlags(ctx, [row], viewer);
  if (!flag) throw new Problem("internalError");
  return flag;
}
