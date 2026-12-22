import type { FastifyInstance } from "fastify";
import { refuseOutsideVouchScope } from "../../modules/organisations/vouch-scope.ts";
import { isHeldBack } from "../../modules/verification/policy.ts";
import { z } from "zod";
import type { DataContext } from "../../data/context.ts";
import {
  botTracesRepo,
  contentRepo,
  dmsRepo,
  eventsRepo,
  groupsRepo,
  notificationsRepo,
  postReadsRepo,
  reactionsRepo,
  usersRepo,
} from "../../data/index.ts";
import {
  MAX_DISTINCT_REACTIONS,
  type VisiblePost,
} from "../../data/reactions.ts";
import type { PostForWrite } from "../../data/content.ts";
import {
  AUTHENTICATED,
  defineRoute,
  VIEWER_SCOPED,
} from "../../http/define-route.ts";
import {
  cursorFingerprint,
  decodeCursor,
  limitOf,
  pageInfo,
  paginationFields,
} from "../../http/cursor.ts";
import { ok, okPage, unchanged } from "../../http/envelope.ts";
import {
  once,
  optionalIdempotencyKey,
  requestFingerprint,
} from "../../http/idempotency.ts";
import { serializeBotTrace } from "../../modules/llm-bot/serialize.ts";
import {
  IfChangedQuery,
  stateHit,
  stateOfParts,
  stateOfPayload,
  stateWithMedia,
} from "../../http/state.ts";
import { userSummary } from "../../modules/users/serialize.ts";
import { resolveCitedRule } from "../../modules/moderation/cited-rule.ts";
import { notifyPostRejected } from "../../modules/notifications/producers.ts";
import { Problem, type ProblemField } from "../../http/problems.ts";
import {
  defaultPermalink,
  serializeReactions,
} from "../../modules/content/serialize.ts";
import { assembleCards, assembleThread, viewerForGroup } from "../../modules/content/assemble.ts";
import { requireReadableThread } from "../../modules/content/thread-access.ts";
import { createComment } from "../../modules/content/comment.ts";
import { legacyMediaIds, relocateEmojiUrl } from "../../modules/media/relocate.ts";
import { publicTierSet } from "../../modules/media/tier.ts";
import { forgetPublicMedia } from "../../modules/media/cache.ts";
import { contentRuleAllows } from "../../modules/groups/access.ts";
import {
  containsColon,
  isCustomShortcode,
  MAX_EMOJI_LENGTH,
  isBlankEmoji,
} from "../../modules/reactions/emoji.ts";
import {
  notifyMentionsAdded,
  notifyModerationVerdict,
  notifyReaction,
  withdrawReaction,
} from "../../modules/notifications/producers.ts";
import { syncBadge } from "../../modules/notifications/badge-sync.ts";
import { publishPost } from "../../modules/content/publish.ts";
import { readPostCards, sharePostInGroupChatByHand } from "../../modules/dms/post-cards.ts";
import { extractMentionUserIds, htmlMentionsEveryone } from "../../lib/markdown.ts";
import {
  composePost,
  moderationVerdict,
  pollDefinitionIssues,
  rejectBodyPolls,
} from "../../modules/content/write.ts";
import {
  CommentSchema,
  CreateCommentBodySchema,
  HidePostBodySchema,
  MarkPostsReadBodySchema,
  MarkPostsReadResultSchema,
  PostParticipantsSchema,
  PostReactionsSchema,
  PostSchema,
  ReactionBodySchema,
  ReactorSchema,
  UpdatePostBodySchema,
  type Post,
} from "../../schemas/posts.ts";
import { GroupBotTraceSchema } from "../../schemas/bots.ts";
import { viewerForPost } from "../../modules/content/postViewer.ts";
import { eventPostViewer } from "../../modules/events/viewer.ts";
import {
  eventPostCommentCan,
  type CommentAffordances,
} from "../../modules/events/post-container.ts";
import { t } from "../../lib/i18n.ts";
import postMessages from "../../messages/posts.ts";
import thetaNewsMessages from "../../messages/theta-news.ts";
import conversationMessages from "../../messages/conversations.ts";
import sharedMessages from "../../messages/shared.ts";
import { requireParticipation, suspendedProblem } from "../../modules/groups/suspension.ts";
import { refuseEventCard } from "../../modules/events/announcement.ts";

/**
 * REACTIONS (spec §2.6 #58/#59, D10b; several per person since OSO-1242)
 *
 * `PUT /posts/{id}/reaction` ADDS an emoji and `DELETE /posts/{id}/reaction?emoji=`
 * takes one back. Until OSO-1242 a person had ONE reaction per post and PUT
 * swapped it; the address is kept so the app builds already installed keep
 * working, and what they send now means: PUT adds (nothing they reacted with
 * is wiped), a DELETE without `emoji` takes back the most recent, which is
 * the summary's `mine` and the one such a build draws. Both verbs stay
 * idempotent by construction, which is why D13 does not require an
 * `Idempotency-Key` on either: reacting twice with the same emoji is one row,
 * and a phone retrying a request it never saw the answer to gets the same
 * state and the same body.
 *
 * `DELETE` WITH NO REACTION IS A 200, NOT A 404 (QR8). `useToggleReaction`
 * fires it on every second tap, and a 404 for a no-op surfaces to the user as
 * a hard error for having done nothing.
 *
 * THE RESPONSE IS AUTHORITATIVE, and that is the point §4.2 makes about this
 * endpoint: it carries the complete `{counts, mine}` summary so the client
 * SPLICES it in rather than invalidating and refetching, and rather than
 * recomputing the swap itself. The old endpoint returned counts only and
 * `usePostReaction.ts` mirrored the aggregate in 22 lines of client code,
 * including "drop a zero-count entry" — two implementations of one aggregate,
 * guarded by a pending-mutation flag that existed to stop them racing.
 *
 * THIS ROUTE IS NOT GROUP-PREFIXED, so it carries `AUTHENTICATED` and resolves
 * the post's group itself. §1.9's "the URL prefix is the scope" applies to the
 * `/groups/{ref}/…` tree; a post is addressable on its own (C13) and the group
 * comes from the row. The visibility check is therefore inside the handler and
 * it is the SAME one: `findVisiblePost` applies `postVisible`, and an
 * invisible post is a 404 identical to a nonexistent one.
 */

const PostIdParams = z.object({ id: z.coerce.number().int().positive() });

/** Which of the viewer's emojis to take back; absent, the most recent (OSO-1242). */
const DeleteReactionQuery = z.strictObject({ emoji: z.string().min(1).optional() });

/**
 * `DELETE /posts/{id}` carries the cited rule (OSO-663) in the QUERY, not a
 * body: a request body on DELETE is the shape intermediaries drop, and the
 * bodiless call every existing client makes must stay valid. Coerced, like
 * every query number; the entity meta brands it in the generated client.
 */
const DeletePostQuery = z.strictObject({
  ruleId: z.coerce
    .number()
    .int()
    .positive()
    .meta({ "x-theta-entity": "groupRule" })
    .optional(),
});

/**
 * The cadence of an open post and its comments (§1.10/D12). `useFeedItem` and
 * `useComments` follow it.
 *
 * Five seconds since the launch load tests (2026-12-03), down from 1 Hz: an
 * open post was the costliest screen to leave idle, and a new comment
 * arriving within five seconds still reads as live. The poster's own comment
 * shows at once regardless, since the client writes it through
 * (`useCreateComment`) rather than waiting for a poll. The
 * adaptive floor (src/http/adaptive-poll-floor.ts) can still slow this further
 * under load.
 */
const POST_POLL_AFTER_MS = 5_000;

export async function postRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "PUT",
    url: "/posts/:id/reaction",
    visibility: AUTHENTICATED,
    summary: "Tilføj en reaktion på et opslag.",
    description:
      "Adds the emoji to the viewer's reactions (several per person since " +
      "OSO-1242), and is idempotent. 409 `conflict` when the post " +
      "already holds 100 different emojis and this is not one of them. The " +
      "response is the complete, authoritative reaction summary — splice it, " +
      "do not recompute it.",
    schema: { params: PostIdParams, body: ReactionBodySchema },
    response: { data: PostReactionsSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const postId = request.params.id;

      const summary = await request.data(async (ctx) => {
        await reactionsRepo.lockPostReactions(ctx, postId);
        const post = await requireReactablePost(ctx, postId);
        // OSO-1209: no reaction on an event's card (`EVENT_CARD_CAN`). Here
        // and not in `requireReactablePost`, which the READS share.
        refuseEventCard(post);
        await requireMembership(ctx, post);
        const { emoji, customEmojiUrl } = await resolveEmoji(
          ctx,
          post,
          request.body.emoji,
        );

        // Read BEFORE the insert: only a person's FIRST reaction on a post
        // notifies its author; a second emoji joins that bell row (OSO-1242,
        // quirk NP4).
        const previous = await reactionsRepo.findViewerReaction(ctx, postId);
        const before = await reactionsRepo.reactionCounts(ctx, postId);
        if (
          before.length >= MAX_DISTINCT_REACTIONS &&
          !before.some((c) => c.emoji === emoji)
        ) {
          throw new Problem("conflict", { message: t(postMessages).reactionLimit });
        }

        await reactionsRepo.setReaction(ctx, {
          postId,
          userId: user.id,
          emoji,
          customEmojiUrl,
        });
        // Frequency is recorded on ADD only. It is the one thing posts and
        // DMs share, which is why it lives in the reactions repository.
        await reactionsRepo.recordEmojiFrequency(ctx, {
          userId: user.id,
          emoji,
          customEmojiUrl,
        });

        await notifyReaction(ctx, {
          postId,
          actorId: user.id,
          emoji,
          isNew: previous === null,
        });

        const counts = await reactionsRepo.reactionCounts(ctx, postId);
        /**
         * The custom-emoji image on a reaction is a STORED URL
         * (`reactions.custom_emoji_url`), written by `mediaUrl()` at reaction
         * time, so it carries the `/theta/media` prefix §2.14 deletes and no
         * signature. `serializeReactions` rebuilds it on the v1 builder; the
         * tier for the uploads it names comes from the one canonical
         * predicate, batched — one statement even though this summary is one
         * post's.
         */
        return serializeReactions(
          counts,
          await reactionsRepo.findViewerReaction(ctx, postId),
          await publicTierSet(ctx, legacyMediaIds(counts.map((c) => c.url))),
        );
      });

      return ok({ postId, reactions: summary });
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/posts/:id/reaction",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Fjern en af dine reaktioner på et opslag.",
    description:
      "Takes back the viewer's `?emoji=`, or without it their most recent " +
      "(an app build from before OSO-1242). 200 even when there was nothing " +
      "to remove (QR8) — the toggle fires this on every second tap and a 404 " +
      "for a no-op is a hard error for having done nothing.",
    schema: { params: PostIdParams, querystring: DeleteReactionQuery },
    response: { data: PostReactionsSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const postId = request.params.id;

      const { summary, badgeOf } = await request.data(async (ctx) => {
        await reactionsRepo.lockPostReactions(ctx, postId);
        const post = await requireReactablePost(ctx, postId);
        await requireMembership(ctx, post, undefined, false);
        const removed = await reactionsRepo.deleteReaction(
          ctx,
          postId,
          user.id,
          request.query.emoji ?? null,
        );
        const mine = await reactionsRepo.findViewerReaction(ctx, postId);
        // OSO-1470: the author's bell row follows what the reactor still holds.
        const unreadGone =
          removed &&
          (await withdrawReaction(ctx, { postId, authorId: post.authorId, remaining: mine }));
        const counts = await reactionsRepo.reactionCounts(ctx, postId);
        return {
          summary: serializeReactions(
            counts,
            mine,
            await publicTierSet(ctx, legacyMediaIds(counts.map((c) => c.url))),
          ),
          badgeOf: unreadGone ? post.authorId : null,
        };
      });

      // An unread row gone leaves the author's badge too.
      if (badgeOf != null) await syncBadge(badgeOf);
      return ok({ postId, reactions: summary });
    },
  });

  /* its notifications off (OSO-1640) */

  for (const [method, muted] of [["PUT", true], ["DELETE", false]] as const) {
    defineRoute(app, {
      method,
      url: "/posts/:id/mute",
      unverified: "allowed",
      visibility: AUTHENTICATED,
      summary: muted
        ? "Slå notifikationer om opslaget fra."
        : "Slå notifikationer om opslaget til igen.",
      description: muted
        ? "OSO-1640, the post's twin of `PUT /events/{id}/mute`. For anyone " +
          "who can see the post; a comment's id is a 404 (the mute is the " +
          "thread's). Silences reactions, replies and comments on it and its " +
          "comments for the caller, on every channel; an @-mention still comes " +
          "through, and so does anything about the caller as its author. " +
          "`notificationsMuted` on the post. 204, idempotent."
        : "OSO-1640. 204 also when they were not off.",
      schema: { params: PostIdParams },
      response: { noContent: true },
      handler: async (request) => {
        if (!request.optionalUser()) throw new Problem("unauthenticated");
        const postId = request.params.id;
        await request.data(async (ctx) => {
          const post = await reactionsRepo.findVisiblePost(ctx, postId);
          if (!post || post.parentId != null) throw new Problem("notFound");
          // A staff peek is read-only (drizzle/0222): no mute row either.
          if (await groupsRepo.seenOnlyByStaffPeek(ctx, post.groupId)) throw new Problem("notFound");
          await notificationsRepo.setPostMuted(ctx, postId, muted);
        });
      },
    });
  }

  /* saved for later ("Gemte opslag") */

  defineRoute(app, {
    method: "PUT",
    url: "/posts/:id/bookmark",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Gem opslaget eller kommentaren.",
    description:
      "Saves a post or a comment to the caller's \"Gemte\" (`GET /me/saved`; " +
      "`GET /me/bookmarks` lists the posts) and sets `isBookmarked` on it. " +
      "Private: nobody is notified and nothing counts it. Exactly where " +
      "`can.bookmark` says so: a root post the caller can see in a group, or " +
      "(OSO-2354) a comment under one, at any depth. 404 otherwise: an " +
      "event's card (not saveable yet), a post or comment inside an event's " +
      "discussion, a held or deleted post or comment (its author and " +
      "moderators included), a comment under a held post, and a post its " +
      "author made public (`isPublic`) in a group the caller is not in. 204, " +
      "idempotent.",
    schema: { params: PostIdParams },
    response: { noContent: true },
    handler: async (request) => {
      if (!request.optionalUser()) throw new Problem("unauthenticated");
      const postId = request.params.id;
      await request.data(async (ctx) => {
        // `bookmarkableSql`, the predicate `can.bookmark` is read from.
        if (!(await contentRepo.isBookmarkable(ctx, postId))) throw new Problem("notFound");
        await contentRepo.setBookmarked(ctx, postId, true);
      });
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/posts/:id/bookmark",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Fjern opslaget eller kommentaren fra dine gemte.",
    description:
      "Takes the caller's own save away. Always 204, whatever the id names " +
      "and whether or not it was saved: it touches only the caller's row, so " +
      "a save on a post since held, or out of sight, can still be undone.",
    schema: { params: PostIdParams },
    response: { noContent: true },
    handler: async (request) => {
      if (!request.optionalUser()) throw new Problem("unauthenticated");
      const postId = request.params.id;
      await request.data((ctx) => contentRepo.setBookmarked(ctx, postId, false));
    },
  });

  /* who to write to about it (OSO-1047) */

  defineRoute(app, {
    method: "GET",
    url: "/posts/:id/participants",
    visibility: AUTHENTICATED,
    summary: "Opslagets deltagere, som du kan skrive til.",
    description:
      "The people \"Skriv til deltagerne\" starts a conversation with: the " +
      "post's author and everyone who commented, in the order they took part " +
      "— never the viewer, never anyone anonymous, only active members of the " +
      "post's group, and not people the viewer has blocked. Capped at " +
      `${dmsRepo.MAX_PARTICIPANTS - 1} (\`total\` says how many qualified). ` +
      "`conversationId` is the conversation the viewer already has with " +
      "exactly those people. The client starts a new one through " +
      "`POST /conversations`, which applies every DM rule. The viewer must be " +
      "an active member, on a visible group post (`can.react`'s predicate); " +
      "an event post is a 404. Nobody to write to is a 422.",
    schema: { params: PostIdParams },
    response: { data: PostParticipantsSchema },
    handler: async (request) => {
      const postId = request.params.id;
      const result = await request.data(async (ctx) => {
        const post = await requireReactablePost(ctx, postId);
        requireAddressableAsPost(post);
        await requireMembership(ctx, post, t(conversationMessages).noSharedGroup, false);

        const ids = await contentRepo.postParticipantIds(ctx, post.id, post.groupId);
        if (ids.length === 0) {
          throw new Problem("validationFailed", {
            message: t(conversationMessages).noPostParticipants,
          });
        }
        const capped = ids.slice(0, dmsRepo.MAX_PARTICIPANTS - 1);
        const summaries = await usersRepo.userSummariesByIds(ctx, capped);
        return {
          users: capped.flatMap((id) => summaries.get(id) ?? []),
          total: ids.length,
          conversationId: await dmsRepo.findConversationWith(ctx, capped),
        };
      });
      return ok(result);
    },
  });

  /* the read marker (OSO-622) */

  defineRoute(app, {
    method: "POST",
    url: "/posts/read",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Markér opslag som set. Svarer med status for hvert opslag.",
    description:
      "The write half of the unread-comment highlights. An EXPLICIT POST — " +
      "§1.6 keeps `GET /posts/{id}` side-effect free, the same split as " +
      "`hasVisited` on the membership PATCH — batched like " +
      "`POST /notifications/read` because viewport dwell marks several cards " +
      "per flush. `seenAt` per mark is the newest content instant the client " +
      "RENDERED (server-issued, echoed back); the server clamps it to now() " +
      "and the marker only ever moves FORWARD (GREATEST), which makes this " +
      "idempotent by construction (D10b) — NO `Idempotency-Key`. An unknown, " +
      "invisible or comment id is a per-id `not_found` RESULT, never a 404: " +
      "dwell batches race deletions, and one dead card must not roll back " +
      "the marks for the rest of the page. No server-side debounce either — " +
      "the upsert is cheaper than the feed poll this rides beside; the " +
      "client is the one expected to batch (~2 s flush).",
    schema: { body: MarkPostsReadBodySchema },
    response: { data: MarkPostsReadResultSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const marks = request.body.marks;

      return ok(
        await request.data(async (ctx) => {
          const { marked } = await postReadsRepo.markPostsSeen(
            ctx,
            marks.map((m) => ({ id: m.id, seenAt: new Date(m.seenAt) })),
          );
          // A post seen is its card in the group chat read (OSO-1610).
          await readPostCards(ctx, [...marked]);
          /**
           * THE RESULTS ARE IN THE ORDER THE CALLER SENT, INCLUDING
           * DUPLICATES — `results[i]` answers `marks[i]`, the only thing a
           * client can index by. Same argument, verbatim in spirit, as
           * `POST /notifications/read`.
           */
          const results = marks.map((m) => ({
            id: m.id,
            status: marked.has(m.id)
              ? ("marked" as const)
              : ("not_found" as const),
          }));
          const okCount = results.filter((r) => r.status === "marked").length;
          return { results, okCount, failedCount: results.length - okCount };
        }),
      );
    },
  });

  /* the reads */

  defineRoute(app, {
    method: "GET",
    url: "/posts/:id",
    /**
     * Anonymous may ask; the answer is shaped by who is asking (§1.6). The
     * CONTENT rule is applied in the handler because this route is not
     * group-prefixed — a post is addressable on its own (C13) and the group
     * comes from the row, exactly as the reaction routes resolve it.
     */
    visibility: VIEWER_SCOPED,
    pollable: true,
    summary: "Hent ét opslag. Kan pollet med ?ifChanged=.",
    description:
      "Carries `bodyMarkdown` when the viewer may edit it, so the editor " +
      "needs no second read. Never embeds comments — the thread is " +
      "`GET /posts/{id}/comments`, which is paged (D9). Pollable (§1.10): " +
      "pass the previous `meta.state` as `?ifChanged=` and receive " +
      "`{data: null, meta: {unchanged: true}}` while nothing the document " +
      "renders has changed.",
    schema: { params: PostIdParams, querystring: IfChangedQuery },
    /**
     * `.nullable()`, and it is not decoration — the trap `broadcasts.ts` names
     * where it does the same thing. `responseSchemaFor` consults `pollable`
     * only on the COLLECTION arm; a `{data: X}` route always becomes
     * `envelope(X)`, which is not nullable, so `unchanged()`'s `{data: null}`
     * would fail serialization at runtime and answer 500 — a conditional read
     * that 500s on its own fast path.
     */
    response: { data: PostSchema.nullable() },
    handler: async (request) => {
      const postId = request.params.id;

      /**
       * THE SAME FUNCTION `PATCH /posts/{id}` AND `POST /posts/{id}/hide`
       * ANSWER WITH, and that is the fix rather than an incidental tidy-up.
       *
       * This handler used to spell the detail document out a second time —
       * subject read, group access, `assembleCards`, `can` recomputed with the
       * real `isHidden`, `bodyMarkdown` for the author. Two spellings of one
       * document, and they had already drifted apart in two ways:
       *
       *   · `readPostDetail` opted into `findPostAsAuthor`'s `allowComment`
       *     and this copy did not, so every COMMENT id was a 404 here while
       *     the PATCH beside it answered 200 with a full `Post` for the same
       *     id — including the `Location` that `POST /posts/{id}/comments`
       *     mints on its own 201, and while `GET /theta/posts/{id}` still
       *     served the same row on the legacy surface.
       *   · `readPostDetail` gives a comment its THREAD's permalink (a comment
       *     has no page of its own — C4 removed `post_number`) and this copy
       *     handed out `/grupper/{slug}/opslag/{commentId}`, which is a page
       *     that does not exist.
       *
       * §2.6 row `45,51` merges legacy #51 ("load a body for editing") into
       * this operation and `CommentCapabilities.edit` advertises the affordance
       * on every comment in every thread, so the address has to answer. And it
       * is the ONLY address that can: `CommentSchema` carries `bodyHtml`, not
       * the source, so a comment's `bodyMarkdown` is reachable nowhere else on
       * /api/v1.
       */
      const detail = await request.data((ctx) =>
        readPostDetail(ctx, postId, request.viewer.id),
      );

      /**
       * The token is a hash of the document, not a fingerprint query.
       * src/http/state.ts names both kinds and when each is correct: hash the
       * payload when producing it is cheap, run a fingerprint query when
       * producing it is the cost the conditional read exists to avoid. One post
       * is the first case — `readPostDetail` is a handful of statements over
       * ONE row — and the thread beside it is the second, which is why these
       * two neighbouring routes are built differently on purpose.
       *
       * What that buys is COMPLETENESS FOR FREE. §1.10's rule is "anything the
       * document renders must move the token", and its failure mode is a
       * screen that silently freezes. A `Post` renders a reaction summary,
       * every poll's vote counts, the viewer's own `can` block, attachments,
       * the pin and bookmark flags and an anonymous author ref — a
       * hand-written mark list would have to enumerate all of them and stay
       * enumerated. Here the rendered field IS the input, so it cannot fall
       * behind.
       *
       * `hashesTheDocument` IS DELIBERATELY NOT SET. It would be a claim that
       * every media address in this document is either tier-aware or an
       * avatar (see the OSO-415 section of state.ts), and a `Post` carries
       * four different kinds — attachment URLs, video posters, custom-emoji
       * images inside `bodyHtml`, and the author's avatar. The claim is
       * probably true; being wrong costs a reader broken images with no way to
       * find out, and NOT making it costs one full re-read per client per
       * signing window. That is the right side to be wrong on.
       */
      const state = stateOfPayload(detail);
      if (stateHit(request.query.ifChanged, state)) {
        return unchanged(request.query.ifChanged as string, POST_POLL_AFTER_MS);
      }

      return ok(detail, {
        state: stateWithMedia(state, detail),
        pollAfterMs: POST_POLL_AFTER_MS,
      });
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/posts/:id/comments",
    visibility: VIEWER_SCOPED,
    pollable: true,
    summary: "Hent en tråd, eller svarene på én kommentar. Kan pollet med ?ifChanged=.",
    description:
      "Depth-first, so a reply always follows what it replies to and the " +
      "client indents by `depth` rather than rebuilding a tree from ids. " +
      "`?depth=1` returns only the direct replies to `{id}` (#50); the " +
      "default walks the whole subtree. Pollable (§1.10): the state token " +
      "describes the WHOLE subtree, not one page, so a client reading a " +
      "thread across several cursor pages can stop after the first hit.",
    schema: {
      params: PostIdParams,
      querystring: z.strictObject({
        depth: z.enum(["all", "1"]).optional(),
        ...paginationFields,
        ...IfChangedQuery.shape,
      }),
    },
    response: { collection: CommentSchema },
    handler: async (request) => {
      const postId = request.params.id;
      const limit = limitOf(request.query);
      const depth = request.query.depth === "1" ? "direct" : "all";

      // The parent is in the fingerprint: a cursor is not portable between
      // threads, nor between the two depths of the same thread (§1.3).
      // "v2": the path the cursor holds became time-first in OSO-883, so a
      // cursor minted before it is refused rather than misread.
      const fingerprint = cursorFingerprint("comments", "v2", postId, depth);
      const after = request.query.cursor
        ? decodeCursor(request.query.cursor, fingerprint)
        : null;

      const result = await request.data(async (ctx) => {
        const subject = await contentRepo.findPostForWrite(ctx, postId);
        if (!subject || subject.deletedAt) throw new Problem("notFound");

        const viewer = await viewerForPost(ctx, subject, request.viewer.id);

        /**
         * The same rule as the detail read, and the same function. `{id}` here
         * may itself be a COMMENT (#50 — the replies to one comment), so the
         * thread half is not decoration: without it the subtree under a
         * visible comment inside a HELD thread had its own address.
         */
        await requireReadableThread(ctx, subject, viewer);

        /**
         * THE CONDITIONAL READ — after the visibility checks, never before
         * `unchanged` is a 200, so answering one for a thread this viewer may
         * no longer read would be a leak dressed as an optimisation. The two
         * refusals above run first and a 404 stays a 404.
         *
         * A FINGERPRINT QUERY, not a hash of the payload, and this is the
         * route state.ts has in mind when it says so: the payload is the whole
         * expense. `threadFingerprint` walks ids only — no hydration, no
         * authors, no attachments, no media tiers — and its header enumerates
         * every mark and says which `Comment` field each one watches.
         *
         * WHAT THE ROUTE ADDS TO THE MARKS, because none of them is a property
         * of a comment row:
         *
         *   the viewer — `can.edit`/`delete`/`hide`/`flag` on every comment
         *     come from who is asking, and they move when a membership does,
         *     with nothing in the thread changing;
         *   `canModerate` — it decides whether hidden comments are IN the
         *     document at all, so two viewers of one unchanged thread hold
         *     legitimately different documents and must hold different tokens;
         *   `depth` and the cursor — one page is one page (§1.3).
         *
         * The MARKS describe the whole subtree while the cursor is hashed
         * beside them, which is the split the client needs: every page of one
         * thread moves together, so a hit on page 1 means pages 2..n are
         * unchanged too and the walk in `getAllComments` can stop.
         */
        const marks = await contentRepo.threadFingerprint(ctx, postId);
        const state = stateOfParts(
          "comments",
          postId,
          depth,
          limit,
          request.query.cursor ?? "",
          request.viewer.id ?? 0,
          // Who is asking, as the viewer sees it — the group's access for a
          // group post, the event's for an event post (`viewerForPost`).
          String(viewer.isActiveMember),
          String(viewer.canAdminister),
          String(viewer.isGroupModerator),
          String(viewer.canModerate),
          marks.commentCount,
          marks.maxId,
          marks.maxEdited,
          marks.hiddenCount,
          marks.maxHidden,
          marks.deletedCount,
          marks.maxDeleted,
          marks.replyTotal,
          marks.reactionCount,
          marks.maxReaction,
          // OSO-490 §4: the moment a transcode lands is the moment the comment
          // joins this viewer's document. The walk behind these two is
          // unfiltered, so they move for the author as well — a token that
          // moves once too often costs one refetch; one that does not move
          // leaves a comment off the page until something else happens.
          marks.publishedCount,
          marks.maxPublished,
          // OSO-565: and the end of that wait that publishes nothing — a
          // failed transcode moves neither of the two above.
          marks.mediaMark,
          // OSO-2354: `isBookmarked` on the caller's own saved comments, and
          // the root's state, which `can.bookmark` on each of them follows.
          marks.bookmarkMark,
          marks.rootMark,
        );

        if (stateHit(request.query.ifChanged, state)) {
          return { state: request.query.ifChanged as string, page: null };
        }

        const page = await contentRepo.threadPage(ctx, postId, {
          depth,
          limit,
          after,
          includeHidden: viewer.canModerate,
        });

        const comments = inContainer(
          subject.containerType,
          await assembleThread(ctx, page.rows, viewer, subject.groupId),
        );
        return { state: stateWithMedia(state, comments), page, comments };
      });

      if (!result.page) {
        return unchanged(result.state, POST_POLL_AFTER_MS);
      }

      return okPage(
        result.comments ?? [],
        pageInfo({
          limit,
          hasMore: result.page.hasMore,
          fingerprint,
          last: result.page.last,
        }),
        { state: result.state, pollAfterMs: POST_POLL_AFTER_MS },
      );
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/posts/:id/reactions",
    /**
     * SIGNED-IN ONLY — OSO-695. The post and its reaction COUNTS
     * (`PostCard.reactions`) stay anonymous-readable; the names behind them
     * are a list of people, and people are login-only, public group or not.
     */
    visibility: AUTHENTICATED,
    summary: "Hvem har reageret på opslaget.",
    /**
     * THIS IS A CURSOR PAGE, AND IT USED TO BE A BARE ARRAY (ruling D-B).
     * The array shipped in the first slice on the reasoning that a reaction
     * sheet is a dozen rows. D4 answers that directly — one cursor scheme on
     * every collection, "no exceptions", and it extends the rule to
     * twelve-row lists precisely because paging is the one thing that cannot
     * be retrofitted: every client that consumed `data` as an array breaks
     * the day a popular post in a large group returns four hundred reactors.
     */
    description:
      "SIGNED-IN ONLY (OSO-695). " +
      "Cursor-paged (D4/D-B), ordered by `createdAt, id` ASCENDING (QR7) — " +
      "the sheet reads as \"who reacted, in the order they did\", and the old " +
      "endpoint had no ORDER BY at all, so it reshuffled between polls. " +
      "`?emoji=` narrows to one reaction and is part of the cursor's " +
      "fingerprint, so a cursor cannot cross between filters (§1.3).",
    schema: {
      params: PostIdParams,
      querystring: z.strictObject({
        emoji: z.string().min(1).optional(),
        ...paginationFields,
      }),
    },
    response: { collection: ReactorSchema },
    handler: async (request) => {
      const postId = request.params.id;
      const limit = limitOf(request.query);
      // The FILTER is in the fingerprint as well as the sort: a cursor minted
      // against `?emoji=👍` names a position in a different row set.
      const fingerprint = cursorFingerprint(
        "postReactions",
        postId,
        request.query.emoji ?? "",
      );
      const after = request.query.cursor
        ? decodeCursor(request.query.cursor, fingerprint)
        : null;

      const page = await request.data(async (ctx) => {
        const post = await requireReactablePost(ctx, postId);
        const result = await reactionsRepo.listReactionsPage(ctx, post.id, {
          limit,
          after,
          emoji: request.query.emoji,
        });
        /**
         * One tier statement for the page's custom-emoji images. `url` below
         * is `reactions.custom_emoji_url` — a stored `/theta/media/<id>`
         * string — so it is parsed back to its upload row and rebuilt on the
         * signed v1 builder rather than echoed with a prefix Step 4 deletes.
         */
        const publicUploads = await publicTierSet(
          ctx,
          legacyMediaIds(result.rows.map((r) => r.customEmojiUrl)),
        );
        return { ...result, publicUploads };
      });

      return okPage(
        page.rows.map((row) => ({
          // The ONE builder (O-21). This site had no tsc error to catch
          // it — the literal sits inside a `.map()` whose result is only
          // structurally checked — so it was the one the sweep missed.
          // A reactor, not an author — a bot never reacts in v1.
          user: userSummary({
            id: row.userId,
            name: row.name,
            avatarUploadId: row.avatarUploadId,
            isBot: false,
            nameVerified: row.nameVerified,
          }),
          emoji: row.emoji,
          url: relocateEmojiUrl(row.customEmojiUrl, page.publicUploads),
          createdAt: row.createdAt.toISOString(),
        })),
        pageInfo({ limit, hasMore: page.hasMore, fingerprint, last: page.last }),
      );
    },
  });

  /* -------------------------------------------------------- the bot trace */

  defineRoute(app, {
    method: "GET",
    url: "/posts/:id/bot/trace",
    /**
     * SIGNED-IN ONLY — OSO-695. A transcript carries tool results, and
     * `group_members` / `group_activity_scoreboard` answer with people. The
     * reply itself stays readable signed out; how the bot got there does not.
     */
    visibility: AUTHENTICATED,
    summary: "Hvordan botten nåede frem til dette svar.",
    /**
     * ═════════════════════════════════════════════════════════════════════
     * WHY THIS IS KEYED BY THE POST AND NOT BY THE TRACE
     * ═════════════════════════════════════════════════════════════════════
     * The client that wants this is a control drawn on a bot's reply, and a
     * post card is the one thing it has in hand. Keying by trace id instead
     * would mean threading a `botTraceId` through `PostCard`, `Comment` and
     * every reader that builds them — a wide change to the content payloads
     * to carry an id that `group_bot_traces.post_id` already resolves in one
     * indexed lookup.
     *
     * SO 404 IS AN ORDINARY ANSWER HERE, not only the "no such post" one:
     * every post a person wrote, and every bot post from before the trace
     * knew its reply (0036). The client draws the control for any bot author
     * and lets this route decide — the alternative is the content payload
     * carrying a "has a transcript" flag, which is the same widening again
     * for a control on a handful of posts.
     */
    description:
      "The transcript behind ONE bot reply — the same `GroupBotTrace` shape " +
      "`GET /groups/{ref}/bot/traces` returns, so a client has one renderer " +
      "for both. Readable by any SIGNED-IN viewer who can read the post " +
      "itself (OSO-695: a transcript can list the group's members), " +
      "deliberately, system prompt included (OSO-677): a member who can " +
      "read what the bot answered can read how it got there, and what it " +
      "was told to be. 404 when the post has no " +
      "transcript, which is the ordinary answer for a post no bot wrote and " +
      "for a bot reply written before traces named their reply.",
    schema: { params: PostIdParams },
    response: { data: GroupBotTraceSchema },
    handler: async (request) => {
      const trace = await request.data(async (ctx) => {
        // The POST'S OWN visibility rule decides this, via the same helper the
        // reaction routes use — not a rule of the trace's own. There is no
        // reading of a transcript that is not a reading of the reply.
        const post = await requireReactablePost(ctx, request.params.id);
        return botTracesRepo.findBotTraceForPost(ctx, post.id);
      });
      if (!trace) throw new Problem("notFound");
      return ok(serializeBotTrace(trace));
    },
  });

  /* the writes */

  defineRoute(app, {
    method: "PATCH",
    url: "/posts/:id",
    visibility: AUTHENTICATED,
    summary: "Ret dit eget opslag.",
    description:
      "Author only — editing another person's words is not a moderator " +
      "right (§2.6 #52). Omitting a field leaves it; `title: null` clears it. " +
      "`attachments`, when present, replaces the whole ordered list. " +
      "A COMMENT IS A POST and is edited here too (#49/#50); it has neither " +
      "`title` nor `polls`, and sending either is a `422` naming the field.",
    schema: { params: PostIdParams, body: UpdatePostBodySchema },
    response: { data: PostSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const postId = request.params.id;
      const body = request.body;

      return ok(
        await request.data(async (ctx) => {
          const subject = await contentRepo.findPostForWrite(ctx, postId);
          if (!subject || subject.deletedAt) throw new Problem("notFound");

          /**
           * The thread rule, and it is the first refusal because it is a 404
           * (§1.5, D7). The round that made this route accept a COMMENT opened
           * a door `GET /posts/{id}` keeps shut: a visible comment inside a
           * HELD thread is readable through nothing on the surface, and this
           * was the one operation that would still write to it. MEASURED before
           * this fix — public group G, root R held by a moderator, member `m`
           * the author of comment C inside it:
           *
           *   GET   /api/v1/posts/{R}/comments -> 404 (the thread is gone)
           *   GET   /api/v1/posts/{C}          -> 404
           *   PATCH /api/v1/posts/{C}          -> 200, body_raw replaced
           *
           * It also had to run BEFORE the write and not after. The refusal
           * did arrive — from `readPostDetail`'s backstop on the last line of
           * the handler — but by then `updatePostBody`, `replaceAttachments`,
           * `replaceMentions` and possibly `replacePolls` had all run and were
           * being rolled back by the throw. §0.2: work done to answer "no" is
           * work that can half-succeed, and a `409` raised by
           * `lockPollsAndCheckVotes` on the way would have surfaced the wrong
           * refusal to a caller who may not read the row at all.
           *
           * WHAT IT DOES NOT CHANGE: the author of a HELD ROW may still edit
           * it. `heldPostReadable` admits the author, `PUT /theta/posts/:id/
           * edit` admits them on the live surface, and taking that away here
           * would be a new refusal invented by a fix rather than a rule the
           * surface already has. It is the ROOT's hold that is new, and only
           * because a comment became addressable at all.
           */
          const viewer = await viewerForPost(ctx, subject, user.id);
          await requireReadableThread(ctx, subject, viewer);
          // OSO-1209: an event's card follows the event, never a post verb.
          refuseEventCard(subject);
          /**
           * OSO-2326 (D4): a Nyt post's body is any site admin's to edit, not
           * only its author's; its headline, time and closed comments are
           * `PATCH /theta-news/{id}`'s.
           */
          const editsThetaNews = subject.inThetaNews && subject.parentId == null;
          if (editsThetaNews && viewer.thetaNews?.siteAdmin !== true) {
            throw new Problem("forbidden", { message: t(postMessages).onlyAuthorEdits });
          }

          /**
           * A WRITE IS REFUSED WITH A 403, NOT A 404 (§1.5). The viewer can
           * already read this post — `findPostForWrite` applied the content
           * rule — so the post's existence is not a secret from them and a
           * 404 here would only be confusing.
           */
          if (subject.authorId !== user.id && !editsThetaNews) {
            throw new Problem("forbidden", {
              message: t(postMessages).onlyAuthorEdits,
            });
          }
          // OSO-1105: rewriting an old post is still writing in the group.
          if (viewer.suspendedUntil != null) throw suspendedProblem(viewer.suspendedUntil);

          /**
           * EVERY REFUSAL THIS ROUTE HAS IS DECIDED HERE, BEFORE THE FIRST
           * write. It used to run `updatePostBody`, `replaceAttachments` and
           * `replaceMentions` and only then discover, in the re-read, that it
           * could not serialize the subject — a 404 whose only saving grace
           * was that the throw rolled the writes back.
           */
          requireEditableSubject(subject, body);

          const composed = await composePost(ctx, {
            // §1.7: an absent field means "leave it", so the existing source
            // is what gets recomposed when `bodyMarkdown` is omitted.
            raw: body.bodyMarkdown ?? subject.bodyRaw,
            title: body.title,
            // An edit keeps the post as signed or anonymous as it was.
            anonymous: subject.isAnonymous,
            attachments: body.attachments?.map((a) => ({
              upload_id: a.uploadId,
              alt_text: a.altText,
            })),
            allowAnonymous: subject.isAnonymous,
            // An `@[alle]` this body was already granted survives the edit —
            // a title-only PATCH recomposes the stored source, and a demotion
            // since must not rewrite a body the edit never touched (OSO-681).
            // ONLY ON A PUBLISHED POST: its fan-out already ran, so the grant
            // is spent. On a transcode-deferred post the deferred publish
            // would fan out whatever text THIS edit writes, so a demoted
            // author's edit re-earns the authorization through the ordinary
            // `canModerate` check instead of inheriting it.
            everyoneAlreadyAuthorized:
              subject.publishedAt != null && htmlMentionsEveryone(subject.bodyHtml),
            // The group whose `:shortcode:` custom emoji resolve (OSO-431).
            groupId: subject.groupId,
            // §1.11: owned, unconsumed AND scope-compatible. See findUploads.
            // OSO-1643: a groupless event's discussion takes files under `event`.
            attachmentScope: subject.inThetaNews
              ? { scope: "theta_news", target: null }
              : viewer.groupless
              ? { scope: "event", target: subject.containerId }
              : { scope: "group", target: subject.groupId },
            // §1.12: rows, never bbcode. See the `polls` block below.
            pollSource: "rows",
            ...(body.polls !== undefined ? { polls: body.polls } : {}),
            // OSO-2326 (D4): another site admin's pictures stay on the post.
            ...(editsThetaNews ? { keepAttachmentsOf: postId } : {}),
          });
          // A Nyt post is edited by people who did not upload all of its
          // files, so a file dropped for not being theirs is said, not lost.
          if (
            editsThetaNews &&
            body.attachments !== undefined &&
            composed.attachments.length < body.attachments.length
          ) {
            throw new Problem("attachmentNotOwned", {
              fields: [{ path: "attachments", code: "notOwned", message: t(sharedMessages).fileNotFoundOrNotOwned }],
            });
          }

          /**
           * ONLY THE BODY THE CALLER SENT IS JUDGED.
           *
           * When `bodyMarkdown` is omitted the recomposed source is
           * `subject.bodyRaw`, and for a MIGRATED post that text may still
           * carry a `[poll]` block — the ETL stripped `upload://` tokens and
           * the anonymity marker, not poll bbcode (three posts in 55,049,
           * `theta-internal/port/M2-RENDER-PARITY.md`). Refusing there would make those
           * posts uneditable for a block their author never sent in this
           * request. Under `pollSource: "rows"` the block is now LEFT IN THE
           * TEXT rather than silently deleted, so doing nothing is safe.
           */
          if (body.bodyMarkdown !== undefined) {
            // The remedy differs by kind: a post takes its poll in `polls`, a
            // comment carries none at all. See `rejectBodyPolls`.
            rejectBodyPolls(
              composed.bodyPollCount,
              subject.parentId == null ? "post" : "comment",
            );
          }
          const pollIssues = pollDefinitionIssues(body.polls ?? []);
          if (pollIssues.length > 0) {
            throw new Problem("validationFailed", { fields: pollIssues });
          }

          if (
            composed.bodyRaw.trim() === "" &&
            composed.attachments.length === 0
          ) {
            throw new Problem("bodyEmpty", { message: t(postMessages).postEmpty });
          }

          // OSO-1535: what the word list saw before this edit, read before it
          // writes. A title- or poll-only edit changes neither, so is not
          // judged. Nor is a post that is already hidden, held from its create
          // or by a moderator: it is out of sight and a moderator's call
          // already, and a second flag would be one whose dismissal un-hides it.
          const judged =
            subject.hiddenAt == null && (body.bodyMarkdown !== undefined || body.attachments !== undefined);
          const descriptionsBefore = judged ? await contentRepo.attachmentDescriptions(ctx, postId) : [];

          await contentRepo.updatePostBody(ctx, postId, {
            bodyRaw: composed.bodyRaw,
            bodyHtml: composed.bodyHtml,
            bodyBlocks: composed.bodyBlocks,
            // Only when the caller named it: `title` absent leaves the
            // existing one, `title: null` clears it (§1.7).
            ...("title" in body ? { title: composed.title } : {}),
            // The same rule for OSO-568's dismissal, and the reason it is the
            // rule: PostEditor/CommentEditor never send this field, so an
            // ordinary text edit leaves the closed card closed.
            ...("dismissedLinkPreviewUrl" in body
              ? { dismissedLinkPreviewUrl: body.dismissedLinkPreviewUrl ?? null }
              : {}),
          });
          // Before the publish below, which fans out to whoever the NEW text
          // names.
          await contentRepo.replaceMentions(ctx, postId, composed.mentionUserIds);
          if (body.attachments !== undefined) {
            await contentRepo.replaceAttachments(ctx, postId, composed.attachments);
          }
          const heldNow = judged
            ? await judgeEdit(ctx, subject, {
                text: composed.bodyRaw,
                descriptions:
                  body.attachments !== undefined
                    ? await contentRepo.attachmentDescriptions(ctx, postId)
                    : descriptionsBefore,
                previous: { text: subject.bodyRaw, descriptions: descriptionsBefore },
              })
            : false;
          const held = subject.hiddenAt != null || heldNow;
          if (body.attachments !== undefined) {
            /**
             * The edit is the recovery path — OSO-490 §2. A post whose video
             * could not be processed stays author-only, and the only way out of
             * that state is the author removing the attachment. When that edit
             * leaves nothing pending, the post is published RIGHT HERE, by the
             * same function the create path calls: its notifications go out,
             * its counters move and its `created_at` becomes now, which is the
             * moment it actually appeared.
             *
             * ONE-WAY. A post that is already published stays published —
             * `publishPost` claims on `published_at IS NULL` and simply
             * reports `false` — so attaching a new video to a live post never
             * hides it. The processing attachment is filtered per viewer
             * instead, which is the read side and lands with the predicate.
             *
             * THE HOLD SURVIVES THE RECOVERY. A post created with a video AND
             * an `approval_mode` verdict has both `hidden_at` set and
             * `published_at` NULL — orthogonal states, see `publishPost`. So
             * `held` reads the hold back off the row exactly as
             * `settleReferrers` does, besides this edit's own verdict
             * (OSO-1535): an unpublished post cannot have been hidden by
             * anything but a verdict, because nobody else could see it to
             * report it. Without `held`, "Fjern
             * video" on a held post would fan out to the whole group about a
             * post a moderator has not yet approved (quirk NP5).
             */
            if (!(await contentRepo.hasPendingAttachments(ctx, postId))) {
              await publishPost(ctx, {
                postId,
                actorId: user.id,
                held,
              });
            }
          }
          /**
           * POLLS: ABSENT LEAVES THEM, PRESENT REPLACES THEM, AND A VOTE
           * already cast is a 409. `replacePolls` opens with `DELETE FROM polls
           * WHERE post_id = $1`, which cascades to `poll_options` and
           * `poll_votes`. Calling it unconditionally — which is what `PUT
           * /theta/posts/:id/edit` does, correctly, because its body carries
           * the poll as bbcode and so is the whole truth about it — would mean
           * every edit of a typo here destroyed the post's poll and every
           * ballot in it.
           *
           * So the trigger is `pollsGiven`, not "are there any": absent means
           * this request did not mention polls and they are untouched, `[]`
           * means remove them.
           *
           * AND THE VOTES ARE A HARD STOP. There is no operation in §2.6 that
           * re-words or re-opens a poll people have answered, and an edit is
           * not a licence to discard their answers, so a PATCH naming `polls`
           * on a post whose poll has votes is `409 conflict`. It is checked
           * against `poll_votes` rather than against `voterCount` on a
           * serialized poll, because the row count is the fact and the
           * serialization is a view of it.
           */
          if (composed.pollsGiven) {
            /**
             * `lockPollsAndCheckVotes`, not a bare count: the gate and the
             * `FOR UPDATE` that makes it hold are one repository call, because
             * a check a concurrent vote can slip past is not a gate. See the
             * header on that function.
             */
            if (await contentRepo.lockPollsAndCheckVotes(ctx, postId)) {
              throw new Problem("conflict", {
                message: t(postMessages).pollHasVotes,
              });
            }
            await contentRepo.replacePolls(ctx, postId, composed.polls);
          }

          // A post that was already
          // live tells only whom this edit newly names (OSO-788); a held one
          // tells nobody (quirk NP5).
          if (
            body.bodyMarkdown !== undefined &&
            subject.publishedAt != null &&
            !held
          ) {
            await notifyMentionsAdded(ctx, {
              postId,
              actorId: user.id,
              previousUserIds: extractMentionUserIds(subject.bodyRaw),
              previouslyEveryone: htmlMentionsEveryone(subject.bodyHtml),
            });
          }

          return readPostDetail(ctx, postId, request.viewer.id);
        }),
      );
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/posts/:id",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Slet et opslag.",
    description:
      "The author, or somebody who moderates the group. Soft — the row stays " +
      "so the thread above it does not lose its shape — but when the AUTHOR " +
      "deletes, its text, title, attachments, poll and the excerpts in " +
      "notifications about it are erased in the same transaction (OSO-696); " +
      "there is no restoring it. A moderator's removal keeps them. When a moderator " +
      "deletes somebody else's content the author is notified, and an " +
      "optional `?ruleId=` cites the group rule it broke (OSO-663) — the " +
      "notification then names it, exactly as the queue's `delete-post` does.",
    schema: { params: PostIdParams, querystring: DeletePostQuery },
    response: { noContent: true },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const postId = request.params.id;

      await request.data(async (ctx) => {
        // FIRST, before the read this write depends on (OSO-663): two
        // moderators deleting at once would otherwise both pass the guard
        // below and the author would be notified twice.
        await contentRepo.lockPostRemoval(ctx, postId);
        const subject = await contentRepo.findPostForWrite(ctx, postId);
        if (!subject || subject.deletedAt) throw new Problem("notFound");

        const viewer = await viewerForPost(ctx, subject, user.id);

        /**
         * THE READ RULE FIRST, BECAUSE IT IS THE ONE THAT ANSWERS 404.
         *
         * §1.5 gives a WRITE a 403 when its subject is one the viewer may
         * READ — and the contrapositive is the half that leaks. MEASURED
         * before this fix, public group G, root R held by a moderator, plain
         * member `m`:
         *
         *   GET    /api/v1/posts/{R}        -> 404
         *   DELETE /api/v1/posts/{R}        -> 403 "Du kan ikke slette …"
         *   DELETE /api/v1/posts/{missing}  -> 404
         *
         * so the 403-vs-404 split says "there is a withdrawn post at this
         * id" to precisely the principal it was withdrawn from, over a global
         * id sequence (D7). The `forbidden` below is still right for everyone
         * who CAN see the row and simply may not remove it.
         */
        await requireReadableThread(ctx, subject, viewer);
        // OSO-1209: an event's card follows the event, never a post verb.
        refuseEventCard(subject);
        // OSO-2326: a Nyt post is deleted at `DELETE /theta-news/{id}`.
        refuseThetaNewsRoot(subject);

        if (subject.authorId !== user.id && !viewer.canModerate) {
          throw new Problem("forbidden", {
            message: t(postMessages).cannotDeletePost,
          });
        }
        /**
         * OSO-1577: the route is open to an unverified account so that it can
         * take its OWN post or comment back. Removing somebody else's is
         * moderation, and that stays closed to it like every other write.
         */
        if (subject.authorId !== user.id && (await isHeldBack(ctx, user.id))) {
          throw new Problem("identityVerificationRequired");
        }
        // Moderating on an organisation's vouch: in its groups only (drizzle/0217).
        if (subject.authorId !== user.id) await refuseOutsideVouchScope(request, ctx, "post", [subject.id]);

        /**
         * A MODERATOR DELETING SOMEBODY ELSE'S CONTENT TELLS THE AUTHOR —
         * OSO-663. This path never notified (which is exactly why OSO-648
         * left the rule citation off the ⋮-menu), so a removal from the menu
         * and a removal from the queue read the same to the moderator but
         * not to the author. Same producer, same ordering as the queue's
         * `delete-post`: BEFORE the delete, so the excerpt is the text that
         * was acted on. An author deleting their own post stays silent —
         * validating a `ruleId` they had no business sending is still right,
         * a bad one is a 422 either way.
         */
        const rule = await resolveCitedRule(ctx, subject.groupId, request.query.ruleId);
        if (viewer.canModerate && subject.authorId !== user.id) {
          await notifyPostRejected(ctx, {
            postId,
            groupId: subject.groupId,
            reviewNote: null,
            rule: rule ? { position: rule.position, title: rule.title } : null,
            removal: "deleted",
            actorId: user.id,
          });
        }

        await contentRepo.softDeletePost(ctx, postId, user.id);
        // A deleted COMMENT changes its root's count; a deleted root has no
        // parent to recount. `bump: false` — a deletion is not activity.
        if (subject.parentId != null) {
          await contentRepo.refreshThreadCounters(ctx, subject.rootId, {
            bump: false,
          });
        }
      });
    },
  });

  for (const action of ["hide", "unhide"] as const) {
    defineRoute(app, {
      method: "POST",
      url: `/posts/:id/${action}`,
      visibility: AUTHENTICATED,
      // D18: `unhide` shipped beta while nothing called it. The ⋮ menu's
      // "Vis igen" does now (OSO-378), on `can.unhide`.
      tier: "stable",
      summary:
        action === "hide"
          ? "Skjul et opslag."
          : "Vis et skjult opslag igen.",
      description:
        action === "hide"
          ? "Moderators of the post's group. The author is notified — an " +
            "optional `ruleId` cites the group rule the content broke " +
            "(OSO-663) and the notification names it, exactly as the " +
            "queue's `hide-post` does. The free-text reason is recorded " +
            "for the audit trail, not shown to the author."
          : "Moderators of the post's group. Reads neither body field.",
      schema: { params: PostIdParams, body: HidePostBodySchema },
      response: { data: PostSchema },
      handler: async (request) => {
        const user = request.optionalUser();
        if (!user) throw new Problem("unauthenticated");
        const postId = request.params.id;
        const hide = action === "hide";

        return ok(
          await request.data(async (ctx) => {
            // The same serialisation as the DELETE, for the same reason: the
            // 409 below is a check this write and its notification depend on.
            await contentRepo.lockPostRemoval(ctx, postId);
            const subject = await contentRepo.findPostForWrite(ctx, postId);
            if (!subject || subject.deletedAt) throw new Problem("notFound");

            const viewer = await viewerForPost(ctx, subject, user.id);

            // The same 403-vs-404 leak the DELETE above closes, on the same
            // rule and the same function: a plain member was told 403 on a
            // post that is a 404 for them at every read, and 404 on an id
            // that was never a post. A moderator — the only principal this
            // route admits — reads every held row anyway, so nothing they
            // could do changes.
            await requireReadableThread(ctx, subject, viewer);
            // OSO-1209: an event's card follows the event, never a post verb.
            refuseEventCard(subject);

            if (!viewer.canModerate) {
              throw new Problem("forbidden", {
                message: t(postMessages).onlyModeratorsHide,
              });
            }

            /**
             * Already in the state you asked for is a `409` — because that is
             * what `can.hide` has been saying all along (D11).
             * `postCapabilities.hide` is `canModerate && !post.isHidden` and
             * its comment says "Already hidden posts have nothing to hide";
             * `commentCapabilities.hide` says the same. The route enforced only
             * the `canModerate` half. MEASURED before this fix, public group G,
             * post held by `approval_mode`, read by a moderator:
             *
             *   GET  /api/v1/posts/{id}       -> 200, can.hide = FALSE
             *   POST /api/v1/posts/{id}/hide  -> 200
             *
             * D11 binds `can` to the enforced predicate in BOTH directions,
             * and this is the other one: a `false` the route honours anyway.
             * It is the direction `postCapabilities.comment`'s own note names
             * as the reason it does NOT take the hold — so the file already
             * treats it as a defect, and this was the one place it had one.
             *
             * `409 conflict` and not `403`, on the precedent set one
             * capability over: a SECOND report of the same post is a 409 and
             * `can.flag` goes false once it has been used. Nothing is
             * disclosed by it — every principal this route admits can already
             * read the row and its `isHidden` — and it is not a permission
             * answer, so §1.5's 403 is not the one being asked for.
             *
             * SYMMETRIC ON `unhide`, bound to `can.unhide` (OSO-378) — the
             * same verb pointing the other way: un-hiding a post that is not
             * hidden is the same no-op with the same audit line.
             */
            if (hide === (subject.hiddenAt != null)) {
              throw new Problem("conflict", {
                message: hide
                  ? t(postMessages).alreadyHidden
                  : t(postMessages).notHidden,
              });
            }

            /**
             * THE AUTHOR IS TOLD, AND TOLD FIRST — OSO-663. The direct hide
             * was the one removal that reached the author as pure absence;
             * now it sends the same `postRejected` notification as the
             * queue's `hide-post`, in the same order (before the hide, so
             * the excerpt is the text that was acted on). A moderator hiding
             * their OWN post stays silent — the producer's self-notification
             * guard, relied on rather than restated.
             */
            const rule = await resolveCitedRule(
              ctx,
              subject.groupId,
              hide ? request.body.ruleId : null,
            );
            if (hide) {
              await notifyPostRejected(ctx, {
                postId,
                groupId: subject.groupId,
                reviewNote: null,
                rule: rule ? { position: rule.position, title: rule.title } : null,
                removal: "hidden",
                actorId: user.id,
              });
            }

            await contentRepo.setHidden(
              ctx,
              postId,
              hide,
              hide
                ? (request.body.reason ??
                    (rule
                      ? `Regel ${rule.position}: ${rule.title}`
                      : "Skjult af en moderator"))
                : null,
              hide ? user.id : null,
            );
            if (subject.parentId != null) {
              await contentRepo.refreshThreadCounters(ctx, subject.rootId, {
                bump: false,
              });
            }

            return readPostDetail(ctx, postId, user.id);
          }),
        );
      },
    });
  }

  /**
   * PIN / UNPIN — OSO-876. A group ADMIN puts a post at the top of the group's
   * own listing (`feedOrderSql` sorts `pinned_at IS NULL` first, under every
   * group sort; the home feed ignores pins, OSO-802) and takes it down again.
   *
   * Shaped exactly like `hide`/`unhide` above, on purpose: the same subject
   * reader, the same 404-before-403 order, the same D11 correspondence — `can.pin`
   * is `canAdminister && !isHidden && !isPinned`, and every arm the capability
   * withdraws is a refusal here. Already pinned / not pinned is a `409` on the
   * same precedent as `alreadyHidden`, so the affordance goes away once used.
   *
   * ADMINS, NOT MODERATORS — the one post action gated on `canAdminister`. A
   * parent group's admin inherits it (`effectiveRole`), as they do every admin
   * right. Nothing else on the row moves: not `bumped_at`, not `edited_at`, and
   * nobody is notified — a pin is layout, not news.
   */
  for (const action of ["pin", "unpin"] as const) {
    defineRoute(app, {
      method: "POST",
      url: `/posts/:id/${action}`,
      visibility: AUTHENTICATED,
      tier: "stable",
      summary:
        action === "pin"
          ? "Fastgør et opslag øverst i gruppen."
          : "Frigør et fastgjort opslag.",
      description:
        action === "pin"
          ? "Admins of the post's group (a parent group's admin inherits it). " +
            "The post sorts first in the group's own listing until it is " +
            "unpinned; the home feed is unaffected. `409` on a post that is " +
            "already pinned, and on a hidden post — hiding a pinned post " +
            "clears the pin."
          : "Admins of the post's group. `409` on a post that is not pinned.",
      schema: { params: PostIdParams },
      response: { data: PostSchema },
      handler: async (request) => {
        const user = request.optionalUser();
        if (!user) throw new Problem("unauthenticated");
        const postId = request.params.id;
        const pin = action === "pin";

        return ok(
          await request.data(async (ctx) => {
            // The same lock as the hide and the DELETE, and for the same
            // reason: the 409 below is a check this write depends on, and a
            // hide racing a pin would otherwise leave the row hidden AND
            // pinned — the state `can.pin`'s `!isHidden` arm says cannot be.
            await contentRepo.lockPostRemoval(ctx, postId);
            const subject = await contentRepo.findPostForWrite(ctx, postId);
            if (!subject || subject.deletedAt) throw new Problem("notFound");

            const viewer = await viewerForPost(ctx, subject, user.id);

            // 404 before 403, as on `hide`: a plain member is answered the
            // same way the reads answer them, and never learns a held post
            // exists from this door.
            await requireReadableThread(ctx, subject, viewer);
            // OSO-1209: an event's card follows the event, never a post verb.
            refuseEventCard(subject);

            if (!viewer.canAdminister) {
              throw new Problem("forbidden", {
                message: t(postMessages).onlyAdminsPin,
              });
            }

            // A ROOT post in a GROUP. An event discussion has no pinned block
            // (`REACHABLE_ON_AN_EVENT_POST.pin`), and a comment has no pin at
            // all (`CommentCapabilities` carries none) — the same 404 the
            // event arm gets, because a pin address for a comment does not
            // exist any more than a pin address for an event post does.
            requireAddressableAsPost(subject);
            if (subject.parentId != null) throw new Problem("notFound");

            // The two 409 arms of `can.pin` / `can.unpin` (D11).
            if (pin && subject.hiddenAt != null) {
              throw new Problem("conflict", {
                message: t(postMessages).cannotPinHidden,
              });
            }
            if (pin === (subject.pinnedAt != null)) {
              throw new Problem("conflict", {
                message: pin
                  ? t(postMessages).alreadyPinned
                  : t(postMessages).notPinned,
              });
            }

            await contentRepo.setPinned(ctx, postId, pin);
            return readPostDetail(ctx, postId, user.id);
          }),
        );
      },
    });
  }

  /**
   * MAKE PUBLIC / MAKE PRIVATE — OSO-931. The AUTHOR of a top-level post in a
   * private or Skjult group lets anybody with the link read it (`publicPost`
   * in src/db/visibility.ts), or takes that back. Shaped like pin/unpin above,
   * with the D11 correspondence to `can.makePublic` / `can.makePrivate`:
   *
   *   · the AUTHOR only — not an admin, not a moderator (decided with the
   *     product owner). 403 for anybody else who can read the post.
   *   · a ROOT post in a GROUP: a comment and an event post are 404, as on pin.
   *   · `makePublic` needs a non-public group whose admins allow it — 409 in a
   *     public group (there is nothing to widen), 403 where it is turned off.
   *   · already public / not public is a 409, so the affordance goes once used.
   *
   * The subject is read with `allowPublic`, so an author who has left the
   * group since can still make their post private again — and the write goes
   * through `app_make_post_private()` (drizzle/0082), because `posts_all`
   * refuses that author's UPDATE (review H1). Both writes report whether a row
   * changed, and a no-op is a 500, never a 200 over a post still public.
   *
   * `make-private` reads the STORED flag, not the effective one: while the
   * group has the feature off, or is public, the flag would revive the post
   * the moment that changed back, so clearing it is always the author's
   * (review M1).
   *
   * Nothing else on the row moves and nobody is notified. Going private
   * forgets the public-tier memo for the post's files IN THIS PROCESS only —
   * another replica keeps its memo for up to `MEDIA_PUBLIC_CACHE_TTL_SECONDS`
   * (60 s), the known window; and a copy a shared cache or browser already
   * holds (`immutable`) is out of reach. See modules/media/cache.ts.
   */
  for (const action of ["make-public", "make-private"] as const) {
    defineRoute(app, {
      method: "POST",
      url: `/posts/:id/${action}`,
      visibility: AUTHENTICATED,
      tier: "stable",
      summary:
        action === "make-public"
          ? "Gør et opslag i en privat eller skjult gruppe offentligt."
          : "Gør et offentligt opslag privat igen.",
      description:
        action === "make-public"
          ? "The post's author only. Anybody with the link may then read the " +
            "post, its attachments and its reaction counts; its comments stay " +
            "members-only, and it is listed nowhere a non-member looks. `409` " +
            "on a post that is already public and in a public group; `403` " +
            "when the group has turned public posts off."
          : "The post's author only. `409` on a post that is not public.",
      schema: { params: PostIdParams },
      response: { data: PostSchema },
      handler: async (request) => {
        const user = request.optionalUser();
        if (!user) throw new Problem("unauthenticated");
        const postId = request.params.id;
        const makePublic = action === "make-public";

        return ok(
          await request.data(async (ctx) => {
            const subject = await contentRepo.findPostForWrite(ctx, postId, {
              allowPublic: true,
            });
            if (!subject || subject.deletedAt) throw new Problem("notFound");

            const access = await groupsRepo.loadGroupAccess(ctx, subject.groupId);
            if (!access) throw new Problem("notFound");
            const viewer = viewerForGroup(access, user.id);
            await requireReadableThread(ctx, subject, viewer);
            // OSO-1209: an event's card follows the event, never a post verb.
            refuseEventCard(subject);

            requireAddressableAsPost(subject);
            if (subject.parentId != null) throw new Problem("notFound");

            if (subject.authorId !== user.id) {
              throw new Problem("forbidden", {
                message: t(postMessages).onlyAuthorPublic,
              });
            }

            // The arms of `can.makePublic` / `can.makePrivate` (D11): the
            // effective value going public, the stored flag going private.
            const isPublic = makePublic
              ? subject.isPublic && subject.mayBePublic
              : subject.isPublic;
            if (makePublic && access.privacyLevel === "public_group") {
              throw new Problem("conflict", {
                message: t(postMessages).publicGroupPost,
              });
            }
            if (makePublic && !subject.mayBePublic) {
              throw new Problem("forbidden", {
                message: t(postMessages).publicPostsOff,
              });
            }
            if (makePublic === isPublic) {
              throw new Problem("conflict", {
                message: makePublic
                  ? t(postMessages).alreadyPublic
                  : t(postMessages).notPublic,
              });
            }

            if (makePublic) {
              if (!(await contentRepo.makePostPublic(ctx, postId))) {
                throw new Problem("internalError");
              }
              return readPostDetail(ctx, postId, user.id);
            }

            /**
             * An author without the group's content rule (they left) reads
             * the post only while it is public, so their answer is the
             * document as it stood, flipped — read BEFORE the write, like the
             * files whose memo is forgotten.
             */
            const outside = !contentRuleAllows(access);
            const before = outside ? await readPostDetail(ctx, postId, user.id) : null;
            const files = await contentRepo.attachmentsFor(ctx, [postId]);
            if (!(await contentRepo.makePostPrivate(ctx, postId))) {
              throw new Problem("internalError");
            }
            for (const a of files.get(postId) ?? []) forgetPublicMedia(a.uploadId);
            return before
              ? {
                  ...before,
                  isPublic: false,
                  can: { ...before.can, makePublic: false, makePrivate: false },
                }
              : readPostDetail(ctx, postId, user.id);
          }),
        );
      },
    });
  }

  /**
   * "DEL I GRUPPECHATTEN" (OSO-1634): one post, shared by hand into its
   * group's chat as the card the group's switch would have written, whatever
   * that switch says. `can.shareInChat` is the rule: a SEAT in the chat (not
   * a role), a published and visible post, and no card for it there yet.
   * The card pushes whom an automatic one would, except the sharer.
   */
  defineRoute(app, {
    method: "POST",
    url: "/posts/:id/share-in-chat",
    visibility: AUTHENTICATED,
    tier: "stable",
    summary: "Del et opslag i gruppechatten.",
    description:
      "Puts the post in its group's chat as a card (OSO-1634), whatever the " +
      "group's `sharePostsInChat` says. Anybody with an accepted seat in the " +
      "group chat, on a published, visible post of the group (not an event's " +
      "card). `403` without a seat or a chat; `409` when the chat already has " +
      "the post, or the post is held or not yet published. Answers the post, its `can.shareInChat` now false.",
    schema: { params: PostIdParams },
    response: { data: PostSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const postId = request.params.id;

      return ok(
        await request.data(async (ctx) => {
          const subject = await contentRepo.findPostForWrite(ctx, postId, { allowPublic: true });
          if (!subject || subject.deletedAt) throw new Problem("notFound");

          const access = await groupsRepo.loadGroupAccess(ctx, subject.groupId);
          if (!access) throw new Problem("notFound");
          const viewer = viewerForGroup(access, user.id);
          await requireReadableThread(ctx, subject, viewer);
          refuseEventCard(subject);
          requireAddressableAsPost(subject);
          if (subject.parentId != null) throw new Problem("notFound");

          const detail = await readPostDetail(ctx, postId, user.id);
          if (!detail.can.shareInChat) {
            // Which refusal, not a second rule: the seat is `sharableInChatFor`'s.
            if (viewer.suspendedUntil != null) throw suspendedProblem(viewer.suspendedUntil);
            // A held or unpublished post is nobody's to share: a 409, like any
            // verb on a row in the wrong state, and before the seat is asked.
            if (subject.hiddenAt != null || subject.publishedAt == null) {
              throw new Problem("conflict", { message: t(postMessages).notSharable });
            }
            if (await dmsRepo.groupChatHasPost(ctx, subject.groupId, postId)) {
              throw new Problem("conflict", { message: t(postMessages).alreadyInChat });
            }
            throw new Problem("forbidden", { message: t(postMessages).notInGroupChat });
          }
          if ((await sharePostInGroupChatByHand(ctx, postId)) == null) {
            // Something moved since the read: a card raced in, or the post went.
            const raced = await dmsRepo.groupChatHasPost(ctx, subject.groupId, postId);
            throw new Problem("conflict", { message: t(postMessages)[raced ? "alreadyInChat" : "notSharable"] });
          }
          return readPostDetail(ctx, postId, user.id);
        }),
      );
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/posts/:id/comments",
    visibility: AUTHENTICATED,
    status: 201,
    summary: "Kommentér et opslag, eller svar på en kommentar.",
    description:
      "THE PARENT IS THE URL. Posting to a root post's id is a top-level " +
      "comment; posting to a comment's id is a reply to it. " +
      "`replyToPostNumber` is gone, and so is the post numbering behind it " +
      "(C4). `Idempotency-Key` is accepted and honoured but not required: a " +
      "replay of the same key with the same body returns the original comment " +
      "and `meta.idempotentReplay`, and the same key with a different body is " +
      "a 409.",
    schema: { params: PostIdParams, body: CreateCommentBodySchema },
    response: { data: CommentSchema },
    handler: async (request, reply) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const parentId = request.params.id;
      const body = request.body;
      // OSO-916: the app retries a lost answer under the same key.
      const key = optionalIdempotencyKey(request);
      const requestHash = requestFingerprint(request);

      const make = async (ctx: DataContext) => {
        /**
         * The write itself — readable-thread check, membership, compose,
         * moderation, insert, notify, publish, read mark — is `createComment`,
         * the one implementation the App API shares (OSO-1192).
         */
        const comment = await createComment(ctx, {
          parentId,
          authorId: user.id,
          bodyMarkdown: body.bodyMarkdown,
          attachments: body.attachments ?? [],
          isAnonymous: body.isAnonymous,
          dismissedLinkPreviewUrl: body.dismissedLinkPreviewUrl ?? null,
        });

        // `viewer` was loaded by `createComment` before its first refusal; the
        // group cannot change inside the transaction, so there is no second
        // read here.
        // Read it back through the SAME assembly the thread uses, so the
        // comment a client splices in is the comment it would have polled.
        const row = await contentRepo.findThreadComment(
          ctx,
          comment.id,
          parentId,
          0,
        );
        if (!row) throw new Problem("internalError");
        const [serialized] = inContainer(
          comment.containerType,
          await assembleThread(ctx, [row], comment.viewer, comment.groupId),
        );
        if (!serialized) throw new Problem("internalError");
        return serialized;
      };

      const created = await request.data((ctx) =>
        key
          ? once(ctx, { userId: user.id, key, requestHash, status: 201 }, () => make(ctx))
          : make(ctx).then((result) => ({ replay: false, result })),
      );

      void reply.header("Location", `/api/v1/posts/${created.result.id}`);
      return ok(created.result, created.replay ? { idempotentReplay: true } : {});
    },
  });
}

/**
 * The post detail, read back after a write.
 *
 * Every mutation that answers with a `Post` goes through this rather than
 * building one from what it just wrote: a response assembled from the
 * in-memory result of a write is a SECOND serializer, and the two drift. This
 * is the identical path `GET /posts/{id}` takes.
 */
/**
 * WHICH SUBJECTS A GROUP-ONLY WRITE ACCEPTS: pin and make-public sort and
 * publish a GROUP's listing, and an event's discussion has neither. Decided
 * before the write, so nothing is written and rolled back. Edit and hide take
 * an event's posts and comments too: `readPostDetail` serves both.
 */
/**
 * OSO-2326 (D4): a "Nyheder fra Theta" post is deleted at
 * `DELETE /theta-news/{id}`, by any site admin; `can.delete` is false on it.
 * Its comments are ordinary comments.
 */
function refuseThetaNewsRoot(subject: { inThetaNews: boolean; parentId: number | null }): void {
  if (subject.inThetaNews && subject.parentId == null) {
    throw new Problem("forbidden", { message: t(thetaNewsMessages).managedOnNews });
  }
}

function requireAddressableAsPost(subject: {
  containerType: "group" | "event";
}): void {
  if (subject.containerType !== "group") throw new Problem("notFound");
}

/**
 * The PATCH's subject rule: the two fields a COMMENT does not have.
 *
 * A comment IS a post (§2.6 #49/#50) and is editable here — that is what
 * `CommentCapabilities.edit` advertises. It has no `title` (`PostComment`
 * carries none) and no poll (§2.6 gives a poll to a post, and the comment
 * write refuses one in so many words). Sending either at a comment's id was
 * previously answered by a 404 from the re-read, which named nothing; a
 * `422` naming the field is the answer §1.4 asks for, and it arrives before
 * `replacePolls` has had a chance to cascade anything.
 */
function requireEditableSubject(
  subject: { containerType: "group" | "event"; parentId: number | null; inThetaNews?: boolean },
  body: { title?: string | null | undefined; polls?: unknown },
): void {
  // OSO-2326: a Nyt post has a headline (`PATCH /theta-news/{id}`) and no
  // title, and no poll (`POST /theta-news` takes none).
  const news = subject.parentId == null && subject.inThetaNews === true;
  if (subject.parentId == null && !news) return;

  const fields: ProblemField[] = [];
  if ("title" in body && body.title !== undefined) {
    fields.push({
      path: "title",
      code: "validationFailed",
      message: news ? t(thetaNewsMessages).noTitle : t(postMessages).commentHasNoTitle,
    });
  }
  if (body.polls !== undefined) {
    fields.push({
      path: "polls",
      code: "validationFailed",
      message: news ? t(thetaNewsMessages).noPoll : t(postMessages).pollOnComment,
    });
  }
  if (fields.length > 0) {
    throw new Problem("validationFailed", {
      message: news ? t(thetaNewsMessages).fieldNotOnNews : t(postMessages).fieldNotOnComment,
      fields,
    });
  }
}

/**
 * THE WORD LIST, ON AN EDIT (OSO-1535). The create paths hold a new post or
 * comment to the group's flagged words, body and picture descriptions both
 * (OSO-1339); an edit was not, so a word added afterwards went unseen. Same
 * policy, same inputs as the create path for this kind of post
 * (`createComment`'s, which covers an event's discussion too), judged on the
 * words the edit brings in (`moderationVerdict`'s `previous`). A hold hides
 * the post again; either way the queue gets an automatic flag and its
 * moderators the notification a create would have sent. True when the post is
 * now out of sight.
 */
async function judgeEdit(
  ctx: DataContext,
  subject: PostForWrite,
  input: { text: string; descriptions: string[]; previous: { text: string; descriptions: string[] } },
): Promise<boolean> {
  const eventRules =
    subject.containerType === "event" ? await eventsRepo.eventWriteRules(ctx, subject.containerId) : null;
  const verdict = await moderationVerdict(ctx, {
    groupId: subject.groupId,
    moderationMode: eventRules
      ? eventRules.approval ? "approval_mode" : "flag_mode"
      : subject.moderationMode,
    role: eventRules ? eventRules.role : subject.viewerRole,
    ...input,
    ...(eventRules ? { words: eventRules.words } : {}),
  });
  if (!verdict) return false;
  // Hidden since `subject` was read: a moderator's hide, and theirs to undo.
  if (verdict.hold && !(await contentRepo.holdIfVisible(ctx, subject.id))) return true;
  await contentRepo.flagPostForReview(ctx, { postId: subject.id, groupId: subject.groupId, reason: verdict.reason });
  await notifyModerationVerdict(ctx, { postId: subject.id, groupId: subject.groupId, verdict });
  return verdict.hold;
}

async function readPostDetail(
  ctx: DataContext,
  postId: number,
  viewerId: number | null,
): Promise<Post> {
  /**
   * `allowPublic` (OSO-931): this is the read of ONE post at its own address,
   * so a public post resolves for anybody. The writes that also answer
   * through here have checked their own subject first.
   */
  const subject = await contentRepo.findPostForWrite(ctx, postId, {
    allowPublic: true,
  });
  /**
   * `deletedAt` HERE, not only in the callers. `GET /posts/{id}` used to carry
   * this check in the handler and the two writes carry it before they write;
   * folding it in means the function cannot serve a soft-deleted row to a
   * caller that forgot to ask — a row that is exactly what the moderation
   * queue's `removed` stanza exists to render instead.
   */
  if (!subject || subject.deletedAt) throw new Problem("notFound");

  /**
   * AN EVENT'S ROOT POST IS SERVED HERE TOO, as the event's own single-post
   * route serves it (`GET /events/{id}/posts/{postId}`, same rows, same
   * viewer): the app opens every post by its id, and comments on an event
   * post are written through `/posts/{id}/comments` — which then re-reads the
   * post here. A 404 for it made "Opslaget findes ikke længere" of every
   * comment written in an event's discussion. An event's COMMENT stays a 404:
   * it lives on its post's page.
   */
  if (subject.containerType === "event") return readEventPostDetail(ctx, subject, viewerId);

  /**
   * OSO-2326: a "Nyheder fra Theta" post has no group to ask — its system
   * group is hidden from every reader — and is the whole world's to read once
   * published, so the members-only `bumpedAt` below does not apply to it.
   */
  const access = subject.inThetaNews ? null : await groupsRepo.loadGroupAccess(ctx, subject.groupId);
  if (!access && !subject.inThetaNews) throw new Problem("notFound");
  const viewer = access ? viewerForGroup(access, viewerId) : await viewerForPost(ctx, subject, viewerId);

  /**
   * A HELD ROW — OR A ROW IN A HELD THREAD — IS A 404 FOR EVERYONE BUT THE
   * THREAD'S AUTHOR AND A MODERATOR (D7), and the 404 is the one a missing
   * post gets: answering 403 would confirm the post exists to exactly the
   * people it was withdrawn from.
   *
   * It lives HERE rather than in `GET /posts/{id}` alone because this function
   * is now the only thing that produces a `Post` document, so a fourth caller
   * added later cannot answer with a subject its caller may not read. On the
   * two WRITES it is a backstop and never the refusal — both check the same
   * rule before their first `UPDATE`.
   */
  await requireReadableThread(ctx, subject, viewer);

  /**
   * `allowComment`, because A COMMENT IS A POST (§2.6 #49/#50) and all three
   * operations that answer with a `Post` — the read and the two writes — are
   * addressed at a comment's id. Without it `hydrateFeed`'s `parent_id IS
   * NULL` fires and the row that was just read for the permission facts comes
   * back empty.
   */
  const row = await contentRepo.findPostAsAuthor(ctx, postId, {
    allowComment: true,
    allowPublic: true,
  });
  if (!row) throw new Problem("notFound");

  const [card] = await assembleCards(ctx, [row], viewer, {
    /**
     * A COMMENT LIVES AT ITS THREAD'S ADDRESS. `defaultPermalink` builds
     * `/grupper/{slug}/opslag/{id}`, which is the post's own page and does not
     * exist for a comment; v1 removed `post_number` (C4) and with it the
     * `#kommentar-N` anchor the legacy notification links used, so the honest
     * answer is where the comment is displayed — the root's page. Nothing is
     * invented here: `rootId` is the walk `findPostForWrite` already did.
     */
    ...(subject.parentId == null
      ? {}
      : { permalink: (r) => defaultPermalink({ ...r, id: subject.rootId }) }),
  });
  if (!card) throw new Problem("internalError");

  /**
   * `card` IS ALREADY THE WHOLE ANSWER BUT ONE FIELD — OSO-582.
   *
   * This used to re-read `flaggedByViewerFor` and re-run `postCapabilities`
   * here, because the card serializer hardcoded `isHidden: false` ("a hidden
   * post is never in a feed") while a detail page is precisely where one can
   * be. Neither is true any more: `assembleCards` passes the row's own hold
   * and its own batched `hasFlagged` into the same function, so the recompute
   * produced a byte-identical `can` and cost a second query for a fact the
   * page had already loaded. A detail document is the card minus its comment
   * preview, plus the source of the body.
   */
  const { comments: _thread, ...rest } = card;
  const isAuthor = viewerId != null && subject.authorId === viewerId;
  /**
   * OSO-931 (review L1): `bumpedAt` moves with every comment, and the
   * `?ifChanged=` token hashes this document — so a viewer outside the
   * content rule, reading a PUBLIC post, would learn to the poll interval
   * when members comment on it. They get the moment it was published.
   */
  const bumpedAt = !access || contentRuleAllows(access)
    ? rest.bumpedAt
    : (rest.publishedAt ?? rest.createdAt);
  // OSO-2326 (D4): any site admin edits a Nyt post, so any of them gets its source.
  const editsBody = isAuthor || (subject.parentId == null && viewer.thetaNews?.siteAdmin === true);
  return { ...rest, bumpedAt, bodyMarkdown: editsBody ? subject.bodyRaw : null };
}

/**
 * `readPostDetail` for a post or comment in an event's discussion: the event's
 * visibility and viewer, its own address. The hold is the event's rule, not
 * the filing group's: its author and a moderator of ANY of the event's groups
 * read a held row — the same people `eventPostViewer` lets hide and unhide it,
 * so the read-back after Skjul cannot 404 for the moderator who just hid it.
 */
async function readEventPostDetail(
  ctx: DataContext,
  subject: PostForWrite,
  viewerId: number | null,
): Promise<Post> {
  const eventId = subject.containerId;
  if (!(await eventsRepo.findEventForDiscussionPage(ctx, eventId))) throw new Problem("notFound");
  const viewer = await eventPostViewer(ctx, eventId);
  await requireReadableThread(ctx, subject, viewer);
  const row = await eventsRepo.findEventPostAsAuthor(ctx, eventId, subject.id);
  if (!row) throw new Problem("notFound");
  if (row.publishedAt == null && row.authorId !== viewerId) throw new Problem("notFound");
  // A comment lives on its post's page, as a group comment does.
  const [card] = await assembleCards(ctx, [row], () => viewer, {
    permalink: () => `/begivenheder/${eventId}/opslag/${subject.rootId}`,
  });
  if (!card) throw new Problem("notFound");
  const { comments: _thread, ...rest } = card;
  const isAuthor = viewerId != null && subject.authorId === viewerId;
  return { ...rest, bodyMarkdown: isAuthor ? subject.bodyRaw : null };
}

/**
 * The post, or a 404 that is byte-identical to a nonexistent one (D7).
 *
 * `findVisiblePost` applies `postVisible`, so a post in a private group the
 * viewer is not in simply is not there — and neither is a DM message id, which
 * is not a post id at all since the `conversation` container was dropped
 * (drizzle/0011). "Wrong kind of thing at this address" and "no such thing at
 * this address" must not be distinguishable (quirk QR2).
 */
export async function requireReactablePost(
  ctx: DataContext,
  postId: number,
): Promise<VisiblePost> {
  const post = await reactionsRepo.findVisiblePost(ctx, postId);
  if (!post) throw new Problem("notFound");
  /**
   * AND THE THREAD IT HANGS FROM — the same rule, the same function, on the
   * five routes that come through here. `findVisiblePost` filters `hidden_at`
   * on the ROW for everybody, and that was true of the row and false of the
   * THREAD: a visible COMMENT under a HELD ROOT passed it, so both reaction
   * verbs, the reactor list and both poll-vote verbs accepted an interaction
   * with content the caller is answered 404 for at every read. See
   * `contentRepo.threadRootWithheld` for what was measured.
   *
   * `requireReadableThread` AND NOT A STRICTER RULE OF ITS OWN, and the
   * choice is D11's: the two principals a withdrawn thread still admits —
   * its root's author and a moderator — read the comment at
   * `GET /posts/{id}`, are served a card with `can.react: true`, and already
   * answer in that thread through `POST /posts/{id}/comments`
   * (`postCapabilities.comment` takes no hold, deliberately). Refusing them
   * the reaction would be a `true` on the card over a 404 on the route,
   * which is the defect this whole round is about, pointing the other way.
   * The ROW-level filter above is untouched: a HELD row is unreactable by
   * everybody, its author included.
   *
   * THE PROBE FIRST, THE RULE SECOND. `threadRootWithheld` is one indexed
   * EXISTS and answers `false` for every root post and every comment in an
   * ordinary thread, which is the entire hot path; the three reads
   * `requireReadableThread` needs are paid only inside a thread that has
   * actually been withdrawn.
   */
  if (await contentRepo.threadRootWithheld(ctx, postId)) {
    const subject = await contentRepo.findPostForWrite(ctx, postId);
    if (!subject || subject.deletedAt) throw new Problem("notFound");
    await requireReadableThread(ctx, subject, await viewerForPost(ctx, subject, ctx.viewer.id));
  }
  return post;
}

/**
 * REACTING REQUIRES MEMBERSHIP, and that is a deliberate change.
 *
 * `PUT /theta/reactions/:post_id` asks only for a session and a visible post,
 * so any signed-in stranger can react in a PUBLIC group. §2.6 gives reactions
 * the `member` rule and ruling 4 makes the same call for comments: reading a
 * public group's feed is not the same permission as participating in it, and
 * the UI has never offered the affordance to a non-member. Refused with a 403
 * because this is a WRITE and the group's existence is not a secret to
 * somebody who is reading its posts.
 *
 * `can.react` on the card is computed from the same fact, so a button that is
 * drawn is a button that works — `test/api-v1-group-slice.test.ts` asserts the
 * correspondence in both directions.
 */
export async function requireMembership(
  ctx: DataContext,
  post: VisiblePost,
  /**
   * The refusal message. Danish, and it reaches the user — "reagere" is wrong
   * on a ballot. EXPORTED with the predicate rather than copied into
   * routes/v1/polls.ts: two spellings of "must be a member" is two rules, and
   * `can.vote` / `can.react` are asserted against THIS one.
   */
  message = t(postMessages).memberToReact,
  /**
   * OSO-1105: false for what a suspended member may still do — take back
   * their own reaction or vote, read who took part. True for adding one.
   */
  participate = true,
): Promise<void> {
  // OSO-2326 (v2): an article from Theta takes no reactions (nor votes: it has
  // no poll). Taking one's own reaction back, and the read-only callers, pass.
  if (post.inThetaNews) {
    if (participate) throw new Problem("forbidden", { message: t(thetaNewsMessages).noReactions });
    return;
  }
  // An event post is the event's: a member of any group it is shared in.
  if (post.containerType === "event") {
    const viewer = await eventPostViewer(ctx, post.containerId);
    if (!viewer.isActiveMember) throw new Problem("membershipRequired", { message });
    // OSO-1105: suspended in the group the discussion is filed under.
    if (participate && viewer.suspendedUntil != null) throw suspendedProblem(viewer.suspendedUntil);
    return;
  }
  const access = await groupsRepo.loadGroupAccess(ctx, post.groupId);
  if (!access) throw new Problem("notFound");
  /**
   * An ACTIVE MEMBERSHIP ROW, and nothing weaker — not an inherited parent
   * admin, not platform staff. This is the exact predicate
   * `postCapabilities().react` computes, and it has to be, because the test
   * asserts `can.react === false` implies this route refuses. Moderating a
   * group is not the same act as participating in it.
   */
  if (participate) requireParticipation(access, message);
  else if (access.status !== "active") throw new Problem("membershipRequired", { message });
}

/**
 * Validate the emoji and resolve a custom shortcode against the post's OWN
 * group. Danish messages kept verbatim from `Theta::ReactionManager` — they
 * reach the user.
 */
async function resolveEmoji(
  ctx: DataContext,
  post: VisiblePost,
  raw: string,
): Promise<{ emoji: string; customEmojiUrl: string | null }> {
  const emoji = raw.trim();
  if (isBlankEmoji(emoji)) {
    throw new Problem("validationFailed", { message: t(sharedMessages).chooseEmoji });
  }
  if (containsColon(emoji)) {
    throw new Problem("validationFailed", { message: t(sharedMessages).emojiNoColons });
  }
  if (emoji.length > MAX_EMOJI_LENGTH) {
    throw new Problem("validationFailed", { message: t(postMessages).emojiTooLong });
  }
  if (!isCustomShortcode(emoji)) return { emoji, customEmojiUrl: null };

  const maps = await reactionsRepo.customEmojiMap(ctx, [post.groupId]);
  const url = maps?.get(post.groupId)?.get(emoji);
  if (!url) {
    throw new Problem("validationFailed", {
      message: t(postMessages).emojiNotInGroup,
    });
  }

  // Snapshot the URL, so display never re-resolves shortcode -> group ->
  // upload and the reaction survives the emoji being deleted from the group.
  return { emoji, customEmojiUrl: url };
}

/**
 * A THREAD UNDER AN EVENT POST OFFERS WHAT ITS ROUTES ANSWER — the event
 * table in `modules/events/post-container.ts`. The event card's previews already say so through `eventPostCommentCan`;
 * this is the same table for the full thread and a new comment, so the two
 * cannot disagree.
 */
function inContainer<T extends { can: CommentAffordances; isHidden: boolean }>(
  containerType: "group" | "event",
  comments: T[],
): T[] {
  if (containerType === "group") return comments;
  return comments.map((c) => ({ ...c, can: eventPostCommentCan(c.can, c) }));
}
