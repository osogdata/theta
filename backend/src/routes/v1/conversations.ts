import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { DataContext } from "../../data/context.ts";
import { conversationInvitesRepo, dmsRepo, groupChatRepo, organisationVouchesRepo, producersRepo, usersRepo } from "../../data/index.ts";
import type { ConversationV1View, UserRef, ViewerParticipation } from "../../data/dms.ts";
import {
  cursorFingerprint,
  decodeCursor,
  limitOf,
  packKey,
  pageInfo,
  paginationFields,
  unpackKey,
} from "../../http/cursor.ts";
import { AUTHENTICATED, defineRoute } from "../../http/define-route.ts";
import { ok, okPage, unchanged } from "../../http/envelope.ts";
import {
  once,
  requestFingerprint,
  requireIdempotencyKey,
} from "../../http/idempotency.ts";
import { Problem } from "../../http/problems.ts";
import { stateHit, stateOfParts, stateWithMedia } from "../../http/state.ts";
import { renderMessageBody } from "../../modules/dms/write.ts";
import { attachmentKindFor, type AttachmentKind } from "../../lib/mime.ts";
import { describable, normalizeAltText } from "../../lib/alt-text.ts";
import {
  assembleConversations,
  assembleMessages,
} from "../../modules/dms/assemble.ts";
import {
  canAddParticipants,
  canRemoveParticipants,
  canRenameConversation,
} from "../../modules/dms/capabilities.ts";
import {
  enforceConversationLimit,
  enforceReportLimit,
} from "../../modules/dms/limits.ts";
import {
  htmlExcerpt,
  isSelfConversation,
  serializeConversation,
  serializeParticipation,
  SNAPSHOT_TEXT_LENGTH,
  viewerOf,
} from "../../modules/dms/serialize.ts";
import { groupSummary } from "../../modules/groups/serialize.ts";
import { suspendedProblem } from "../../modules/groups/suspension.ts";
import {
  notifyConversationMembership,
  notifyDmReport,
  notifyParticipantsAdded,
  severContactRequestNotificationsOnBlock,
} from "../../modules/notifications/producers.ts";
import { publishMessage } from "../../modules/dms/publish.ts";
import { SEARCH_HITS, oneSearchAtATime, searchMessages } from "../../modules/dms/search.ts";
import { syncBadge } from "../../modules/notifications/badge-sync.ts";
import { notifyStaffDmReport } from "../../modules/dms/staff-report.ts";
import { scopeAdmits } from "../../modules/uploads/scope.ts";
import { loadRelationship, userSummary } from "../../modules/users/serialize.ts";
import { displayName } from "../../modules/users/display-name.ts";
import { messagingVerdict } from "../../modules/users/capabilities.ts";
import {
  AddParticipantsBodySchema,
  ConversationSchema,
  CreateConversationBodySchema,
  CreateMessageBodySchema,
  CreateReportBodySchema,
  ConversationsWithSchema,
  MarkReadBodySchema,
  MarkUnreadBodySchema,
  MessageSchema,
  MessageSearchHitSchema,
  ParticipationSchema,
  ReadStateSchema,
  ReportResultSchema,
  ReportTargetsSchema,
  UpdateConversationBodySchema,
  MAX_MUTE_HOURS,
  UpdateParticipationBodySchema,
} from "../../schemas/dms.ts";
import { t } from "../../lib/i18n.ts";
import { sqlStateOf } from "../../lib/pg-errors.ts";
import conversationMessages from "../../messages/conversations.ts";
import organisationMessages from "../../messages/organisations.ts";

/**
 * CONVERSATIONS — spec §2.10
 *
 * Thirteen operations, and four properties of this file that are not
 * negotiable and are asserted in test/api-v1-dms.test.ts.
 *
 * 1. A NON-PARTICIPANT GETS 404, NEVER 403, AND PLATFORM STAFF ARE NOT EXEMPT.
 *    routes/dms.ts:43-47 states it: "an admin may not read a conversation they
 *    are not part of. A 403 would confirm which ids are conversations." The v1
 *    routes declare `authenticated`, whose guard checks only for a session, so
 *    the 404 is entirely this file's and the repository's job. It is the ONE
 *    place in the surface where staff are already excluded and it must not
 *    regress: every read here goes through `requireSeat` — or, for the two
 *    reads a group chat's PREVIEW may make (the conversation and its
 *    messages), `requireSeatOrPreview`, which admits an active member of the
 *    chat's group and nobody else (drizzle/0193). Every write keeps
 *    `requireSeat`.
 *
 * 2. A BLOCKED SENDER MUST NEVER LEARN THEY ARE BLOCKED. `POST /conversations`
 *    with a recipient who has blocked the sender is a 201, and the recipient
 *    is seated `declined` so the message lands nowhere. `POST
 *    /conversations/{id}/participants` by a blocked adder is a silent 200 with
 *    the conversation unchanged. Neither answers "blocked" as a reason, here or
 *    anywhere else — `GET /users/{id}/messaging` documents the same rule from
 *    the other side.
 *
 * 3. THE ZERO-BASED PAGE IS GONE. `GET /theta/conversations` is the only
 *    zero-based endpoint in the API (quirk D4/I8) because it echoes the raw
 *    page number back and clamping it to 1 would make page two repeat page
 *    one. There is no page number here for the anomaly to attach to.
 *
 * 4. BLOCKS ARE THE USERS DOMAIN'S (ruling R3). `usersRepo.putBlock` is the
 *    single writer of `dm_blocks`; the report dialog's `block: true` calls it,
 *    and this file never touches that table.
 */

const MAX_REASON_LENGTH = 500;

/** Today's 5-second inbox poll, as a number the SERVER sends (D12). */
const INBOX_POLL_AFTER_MS = 5_000;
/** Today's 1 Hz thread poll. */
const THREAD_POLL_AFTER_MS = 1_000;

const IdParams = z.object({ id: z.coerce.number().int().positive() });

/**
 * THE OPT-IN ARM FOR POST CARDS (OSO-1610), the pattern `GET /search?types=`
 * set: an installed app that predates the card never asks, so it never meets
 * a `kind` its generated client does not know. On the thread, `post_card`
 * serves a post's card as `kind: "post_card"` with the post inside; without
 * it the same row is a `regular` message with a line of text and the post's
 * link. The inbox and the conversation read take it too, so one client sends
 * one thing everywhere; their answer does not depend on it (the inbox line
 * for a card is the server's own sentence either way).
 */
const kindsField = {
  kinds: z
    .enum(["post_card"])
    .optional()
    .meta({
      description:
        "Message kinds this client can draw beyond `regular` and `system`. " +
        "`post_card`: a post or event in its group's chat is served as a card " +
        "(`Message.post`). Absent, it is served as a regular message with a " +
        "line of text and the post's link (OSO-1610).",
    }),
};

const InboxQuery = z.strictObject({
  /**
   * Absent = the inbox as it stands today: pending AND accepted in one list.
   * `declined` and `left` are never listed under any value — the accept gate
   * hides the TEXT of a request, not the row.
   */
  state: z.enum(["accepted", "pending"]).optional(),
  /**
   * OSO-1280: only the rows drawn as unread. A two-valued enum, as
   * `GET /notifications?unreadOnly=`, so `?unreadOnly=false` cannot filter.
   */
  unreadOnly: z.enum(["true", "false"]).optional(),
  /**
   * OSO-1280: the conversation's name and the other participants' names
   * contain this, case-insensitively. Never message text, which is sealed at
   * rest (OSO-935). Blank is no search.
   */
  q: z.string().max(100).optional(),
  ...kindsField,
  ...paginationFields,
  ifChanged: z.string().optional(),
});

const ConversationQuery = z.strictObject({ ...kindsField });

const MessagesQuery = z.strictObject({
  ...kindsField,
  /** Strictly OLDER than this message id — scrolling up. */
  before: z.coerce.number().int().positive().optional(),
  /** Strictly NEWER than this message id — the poll's fetch. */
  after: z.coerce.number().int().positive().optional(),
  ...paginationFields,
  ifChanged: z.string().optional(),
});

/** OSO-815. At least two characters once trimmed: checked in the handler, so it is one sentence. */
const MessageSearchQuery = z.strictObject({
  q: z.string().max(100),
  cursor: z.string().optional(),
});

const ReportTargetsQuery = z.strictObject({
  userId: z.coerce.number().int().positive().optional(),
});

export async function conversationRoutes(app: FastifyInstance): Promise<void> {
  /* the inbox */

  defineRoute(app, {
    method: "GET",
    url: "/conversations",
    visibility: AUTHENTICATED,
    pollable: true,
    summary: "Indbakken og anmodninger, i én samling.",
    description:
      "`?state=accepted|pending` filters; absent is both, which is today's " +
      "inbox. Declined and left conversations are never listed. Cursor-paged " +
      "on `(lastMessageAt DESC, id DESC)` — the zero-based page number the " +
      "legacy endpoint echoed back (quirk D4/I8) has nothing to attach to. " +
      "Pollable with `?ifChanged=` (§1.10). The unread badge is NOT here: it " +
      "is a field on `GET /me`, and the standalone unread-count route that " +
      "used to carry it is deleted rather than folded in. " +
      "`?unreadOnly=true` lists only unread rows (an unread message or " +
      "`hasUnseenActivity`); `?q=` matches the conversation's name and the " +
      "other participants' names, never message text (OSO-1280).",
    schema: { querystring: InboxQuery },
    response: { collection: ConversationSchema },
    handler: async (request) => {
      const user = requireUser(request);
      const state = request.query.state ?? "all";
      const unreadOnly = request.query.unreadOnly === "true";
      const search = request.query.q?.trim() || null;
      const limit = limitOf(request.query);

      // §1.3: the filters decide which rows come back, so they are in the
      // cursor's fingerprint and in the poll's token alike.
      const fingerprint = cursorFingerprint("conversations", user.id, state, unreadOnly, search);
      const after = request.query.cursor
        ? decodeCursor(request.query.cursor, fingerprint)
        : null;

      const result = await request.data(async (ctx) => {
        /**
         * A FINGERPRINT QUERY, not a hash of the payload: building the inbox
         * page is the cost the conditional read exists to avoid. Which means
         * every rendered element is enumerated by hand — including a
         * participant's NAME, which has no other mark. See `inboxFingerprint`.
         */
        const marks = await dmsRepo.inboxFingerprint(ctx);
        const token = stateOfParts(
          "conversations",
          user.id,
          state,
          unreadOnly ? "unread" : "",
          search ?? "",
          limit,
          request.query.cursor ?? "",
          marks.seats,
          marks.maxLastMessageAt,
          marks.maxMessageId,
          marks.maxSeatUpdatedAt,
          marks.maxStateChangedAt,
          // THE CONVERSATION'S OWN NAME (OSO-442). A rename writes one column
          // on `conversations` and moves nothing else in this list.
          marks.maxConversationAt,
          marks.maxParticipantNameAt,
          marks.unreadConversations,
          marks.unreadMessages,
          // The ROSTER: `participants`, `participantCount` and `isGroup` come
          // from other people's seat rows, which the viewer's own seat knows
          // nothing about.
          marks.rosterSeats,
          marks.maxRosterAt,
          // THE LAST MESSAGE'S TEXT. A soft delete promotes the previous
          // message into the row while `maxMessageId` and `lastMessageAt` both
          // stay exactly where they were; an edit changes the excerpt with no
          // new row at all.
          marks.liveMessages,
          marks.maxMessageAt,
          marks.maxMessageDeletedAt,
          // THE SENDER'S OWN HELD-BACK MESSAGE GOING LIVE (OSO-490 §4). It was
          // already inside every mark above — an unpublished message is in its
          // author's inbox — so publishing moves nothing else here, and their
          // excerpt would stay a placeholder until an unrelated write.
          marks.maxMessagePublishedAt,
          // THE SHARED GROUPS — the tenure §2.14 folds into the row, and the
          // reason a message request can say why a stranger may write.
          marks.tenureRows,
          marks.maxTenureAt,
          // THE LIVE CALL (OSO-1655): `activeCall` on the row. A call starting,
          // someone joining or leaving, and the call ending each move it.
          marks.liveCalls,
        );
        // `stateHit`, not `===`: the token also carries the deadline of any
        // signed media URL in the payload it was minted for, and the echoed
        // token is the client's, which is the one that knows it.
        if (stateHit(request.query.ifChanged, token)) {
          return { token: request.query.ifChanged as string, page: null };
        }

        const page = await dmsRepo.inboxPage(ctx, { limit, state, after, unreadOnly, search });
        const items = await assembleConversations(ctx, page.ids, user.id);
        return { token: stateWithMedia(token, items), page, items };
      });

      if (!result.page) return unchanged(result.token, INBOX_POLL_AFTER_MS);

      return okPage(
        result.items ?? [],
        pageInfo({
          limit,
          hasMore: result.page.hasMore,
          fingerprint,
          last: result.page.last,
        }),
        { state: result.token, pollAfterMs: INBOX_POLL_AFTER_MS },
      );
    },
  });

  /* search in message text */

  defineRoute(app, {
    method: "GET",
    url: "/conversations/search",
    visibility: AUTHENTICATED,
    summary: "Søg i teksten i dine beskeder.",
    description:
      "The viewer's messages whose text contains `q`, newest first (OSO-815). " +
      "Only conversations the viewer has accepted; never a request's text, " +
      "never a conversation they left or declined, never a deleted message. " +
      "Message text is sealed at rest, so the server opens it in memory and " +
      "compares there: a search looks through a bounded number of messages, " +
      "and `nextCursor` goes on from the oldest one it looked at — a page can " +
      "therefore be EMPTY and still have `hasMore`. Case-insensitive by Danish " +
      "rules; æ, ø and å are not folded.",
    schema: { querystring: MessageSearchQuery },
    response: { collection: MessageSearchHitSchema },
    handler: async (request) => {
      const user = requireUser(request);
      const q = request.query.q.trim().replace(/\s+/g, " ");
      if (q.length < 2) {
        throw new Problem("validationFailed", { message: t(conversationMessages).searchTooShort });
      }
      const fingerprint = cursorFingerprint("conversationSearch", user.id, q.toLocaleLowerCase("da"));
      const before = request.query.cursor ? decodeCursor(request.query.cursor, fingerprint).id : null;

      const { run, conversations } = await oneSearchAtATime(user.id, () =>
        request.data(async (ctx) => {
          const run = await searchMessages(ctx, q, before);
          const ids = [...new Set(run.hits.map((h) => h.message.conversationId))];
          const conversations = new Map((await assembleConversations(ctx, ids, user.id)).map((c) => [c.id, c]));
          return { run, conversations };
        }),
      );

      const items = run.hits.flatMap((hit) => {
        const conversation = conversations.get(hit.message.conversationId);
        if (!conversation) return [];
        const author = hit.message.author;
        return [
          {
            messageId: hit.message.id,
            conversation,
            createdAt: hit.message.createdAt.toISOString(),
            author: author ? userSummary(author) : null,
            importedAuthorName: author ? null : hit.message.importedAuthorName,
            isMine: author?.id === user.id,
            excerpt: hit.excerpt,
            matchStart: hit.matchStart,
            matchLength: hit.matchLength,
          },
        ];
      });

      return okPage(
        items,
        pageInfo({
          limit: SEARCH_HITS,
          hasMore: run.continueBefore != null,
          fingerprint,
          last:
            run.continueBefore == null
              ? null
              : { unpinned: false, key: String(run.continueBefore), id: run.continueBefore },
        }),
      );
    },
  });

  /* one conversation */

  defineRoute(app, {
    method: "GET",
    url: "/conversations/:id",
    visibility: AUTHENTICATED,
    summary: "Én samtale: deltagere, fælles grupper, læsestatus og rettigheder.",
    description:
      "`/details` IS FOLDED IN (§2.14): `sharedGroups` carries tenure. The " +
      "legacy split existed because the thread polls at 1 Hz and tenure " +
      "changes about once a year; in v1 the 1 Hz poll targets `/messages`, so " +
      "the split was a cadence choice rather than two resources. NOT " +
      "pollable, for the same reason. A non-participant gets 404, never 403, " +
      "and platform staff are not exempt. A DECLINED participant still reads " +
      "it, so a bookmarked URL does not 404; one who has LEFT gets 404. A " +
      "group's chat is also read by an active member of the group who has no " +
      "seat in it: a PREVIEW (`preview: true`, `can.join` the only capability).",
    schema: { params: IdParams, querystring: ConversationQuery },
    response: { data: ConversationSchema },
    handler: async (request) => {
      const user = requireUser(request);
      return ok(
        await request.data(async (ctx) => {
          const access = await requireSeatOrPreview(ctx, request.params.id);
          if ("preview" in access) return previewOf(ctx, request.params.id, user.id);
          const [item] = await assembleConversations(
            ctx,
            [request.params.id],
            user.id,
          );
          if (!item) throw new Problem("notFound");
          return item;
        }),
      );
    },
  });

  /* naming it */

  defineRoute(app, {
    method: "PATCH",
    url: "/conversations/:id",
    visibility: AUTHENTICATED,
    summary: "Giv gruppesamtalen et navn — eller fjern det igen.",
    description:
      "`{name}` is the ONLY writable field on a conversation, and the only " +
      "title on this surface a screen may render: the private-message topic " +
      "this resource replaced carried a generated UUID, which is why every " +
      "client labels a thread with its participants instead. That fallback " +
      "stays — `null` clears the name and puts it back (§1.7), a value " +
      "that trims to empty is STORED as `null` rather than as an empty " +
      "string, and nothing is ever auto-named. A GROUP THREAD — OR ANY " +
      "THREAD THAT ALREADY HAS A NAME — and then any live seat rather than " +
      "the creator alone: a name reaches nobody who is not already in the " +
      "room, so it carries no request with it, unlike " +
      "`POST /conversations/{id}/participants`. A GROUP IS A STORED FACT " +
      "(`isGroup`, OSO-1713): one that shrinks to two seats, or has its name " +
      "cleared, is a group still and stays renameable; only a 1:1 is " +
      "refused. `can.rename` is the " +
      "same predicate, published. A non-participant gets 404, never 403, and " +
      "platform staff are not exempt.",
    schema: { params: IdParams, body: UpdateConversationBodySchema },
    response: { data: ConversationSchema },
    handler: async (request) => {
      const user = requireUser(request);
      const conversationId = request.params.id;

      return ok(
        await request.data(async (ctx) => {
          await requireSeat(ctx, conversationId);
          const view = await dmsRepo.findConversationV1(ctx, conversationId);
          if (!view) throw new Problem("notFound");

          /**
           * THE REFUSAL IS A 422, NOT A 403, because what is refused is a
           * property of the ROOM and not of the caller: every live seat in a
           * group thread may rename it, and no seat in a never-named 1:1 may.
           *
           * `canRenameConversation` is the same function `can.rename` is
           * built from — D11's correspondence, in one predicate.
           */
          if (!canRenameConversation(viewerOf(view, user.id))) {
            throw new Problem("validationFailed", {
              message: t(conversationMessages).onlyGroupsNamed,
            });
          }

          // Trim, then fold a blank result to `null`: "unnamed" has exactly
          // one representation, here and in the column's CHECK constraint, so
          // the client's `name ?? participants` fallback cannot be defeated
          // by a row holding whitespace.
          const trimmed = request.body.name?.trim() ?? "";
          const name = trimmed === "" ? null : trimmed;

          /**
           * The thread records it, and the other seats are told — OSO-549.
           * "Niels ændrede samtalens navn til 'Thetas første gruppesamtale'." A
           * name is the label everybody in the room is looking at, so changing
           * it is an event in the room, not a silent settings edit — which is
           * all it was: one column, no trace, and the other members finding a
           * differently-named thread in their inbox.
           *
           * NOTHING IS WRITTEN FOR A NO-OP, and the test lives in the data
           * layer rather than here: a comparison against `view.name` is a read
           * taken before the write, so two overlapping PATCHes carrying the
           * same new name both passed it and both appended a line.
           * `renameConversation` decides it under the row lock and says
           * whether anything changed.
           *
           * THE LINE, THE SIGNAL AND THE COLUMN GO TOGETHER, which is why the
           * whole rename is one data-layer call — see its header for the
           * frozen `actionText`, for why the thread does not jump in the
           * inbox, and for why this is the DM inbox's signal and never the
           * bell's.
           */
          await dmsRepo.renameConversation(ctx, conversationId, user.id, name);

          const [item] = await assembleConversations(ctx, [conversationId], user.id);
          if (!item) throw new Problem("internalError");
          return item;
        }),
      );
    },
  });

  /* the stable range */

  defineRoute(app, {
    method: "GET",
    url: "/conversations/:id/messages",
    visibility: AUTHENTICATED,
    pollable: true,
    summary: "Beskeder i samtalen — et stabilt udsnit, ikke 'de nyeste N'.",
    description:
      "§4.1's single biggest correctness win. Every arm is anchored on a " +
      "message id the caller named: `?before=` pages toward OLDER, `?after=` " +
      "toward NEWER, and `?cursor=` is the opaque form of both (`prevCursor` " +
      "goes back, `nextCursor` goes forward). Only the first request of a " +
      "session is unanchored, and it gets the newest `limit`. Rows come back " +
      "ASCENDING by id in every arm. Consecutive polls overlap BY " +
      "CONSTRUCTION — `?after=<last id I hold>` cannot skip a message however " +
      "long the gap — which is what the legacy sliding window could not " +
      "promise. `post_number` is gone entirely (§2.14, SQ 3). An UNACCEPTED " +
      "conversation still serves its messages: withholding them is a " +
      "presentation rule in the thread view, not an access rule. A group's " +
      "chat serves them to its PREVIEW too (an active member without a seat), " +
      "with every message's `can` false.",
    schema: { params: IdParams, querystring: MessagesQuery },
    response: { collection: MessageSchema },
    handler: async (request) => {
      const user = requireUser(request);
      const conversationId = request.params.id;
      const limit = limitOf(request.query);
      const query = request.query;

      /**
       * AT MOST ONE ANCHOR. `?cursor=` already encodes a direction and a
       * bound, so combining it with `?before=`/`?after=` names two different
       * ranges in one request; `?before=` and `?after=` together name a
       * bounded window whose page order is genuinely ambiguous (which end does
       * the page start from?). §1.4's principle — a parameter must never
       * silently not apply — makes that a refusal rather than a precedence
       * rule nobody can remember.
       */
      const anchors = [query.cursor, query.before, query.after].filter(
        (v) => v !== undefined,
      );
      if (anchors.length > 1) {
        throw new Problem("validationFailed", {
          message: t(conversationMessages).oneCursor,
        });
      }

      const fingerprint = cursorFingerprint(
        "conversationMessages",
        conversationId,
        user.id,
      );

      /**
       * THE CURSOR CARRIES ITS DIRECTION, packed with `packKey` — the ONE
       * composite-key convention (src/http/cursor.ts). `CursorPosition` has a
       * single text `key` slot and DM history is the domain §1.3 names as
       * paging backwards, so "which way does this cursor go" has to live
       * inside the blob rather than in a second query parameter the client
       * could get wrong.
       */
      let before = query.before;
      let after = query.after;
      if (query.cursor) {
        const position = decodeCursor(query.cursor, fingerprint);
        const [direction] = unpackKey(position.key, 1);
        if (direction === "older") before = position.id;
        else after = position.id;
      }

      const result = await request.data(async (ctx) => {
        const preview = "preview" in (await requireSeatOrPreview(ctx, conversationId));

        const marks = await dmsRepo.conversationMessagesFingerprint(
          ctx,
          conversationId,
          { preview },
        );
        // The posts inside the page's cards (OSO-1610): nothing above moves
        // when one is reacted to, commented on or edited. One statement of
        // marks; the page is not read, let alone assembled, to compare.
        const range = {
          limit,
          ...(before === undefined ? {} : { before }),
          ...(after === undefined ? {} : { after }),
          preview,
        };
        const cardsMark = await dmsRepo.postCardsMark(ctx, conversationId, range);
        const token = stateOfParts(
          "conversationMessages",
          conversationId,
          user.id,
          limit,
          before ?? "",
          after ?? "",
          // A preview's page differs from the seat's (every `can` is off), so
          // joining or leaving must not be told `unchanged`.
          preview ? "preview" : "",
          // A card is a different payload for a client that asked for cards.
          query.kinds ?? "",
          cardsMark,
          marks.maxId,
          marks.count,
          marks.maxUpdated,
          // A DELETION removes a rendered row while leaving `maxId` and every
          // surviving `updatedAt` where they were. `count` catches it; this is
          // the second mark, for a deletion and an insertion inside one poll
          // window. See `conversationMessagesFingerprint`.
          marks.maxDeleted,
          marks.reactionCount,
          marks.maxReaction,
          marks.attachmentCount,
          // The upload row behind an attachment: its url, filename and the
          // dimensions the renditions are computed from are all rendered, and
          // the attachment COUNT does not move when the row itself changes.
          marks.maxUploadAt,
          // THE ONE WITH NO MARK ON `messages` AT ALL. Every line renders a
          // person's name and avatar — the author, a system line's subject, a
          // reply preview's author — and `users.updated_at` is the only thing
          // that moves when one of them changes.
          marks.maxPersonAt,
          // OSO-490 §4. `count` catches the message ARRIVING on a recipient's
          // page; this catches the SENDER'S own line turning from "encoding"
          // into a real one, which moves no other mark in this list.
          marks.maxPublishedAt,
          // OSO-1655: the calls the page's call items show live.
          marks.callsMark,
        );
        /**
         * `stateHit`, not `===`. EVERY DM attachment is protected tier, so
         * every URL on this page carries `?exp=&sig=` — and a thread nobody
         * writes in is the exact case where none of the marks above will ever
         * move again. Without the payload's deadline in the token, an idle
         * conversation's images go dead and the 1 Hz poll loop is told
         * `unchanged` forever (src/http/state.ts).
         */
        if (stateHit(query.ifChanged, token)) {
          return { token: query.ifChanged as string, page: null };
        }

        const page = await dmsRepo.messagesRange(ctx, conversationId, range);
        const items = await assembleMessages(ctx, page, user.id, {
          postCards: query.kinds === "post_card",
        });
        return { token: stateWithMedia(token, items), page, items };
      });

      if (!result.page) return unchanged(result.token, THREAD_POLL_AFTER_MS);

      const rows = result.page.items;
      const firstId = rows[0]?.id ?? null;
      const lastId = rows[rows.length - 1]?.id ?? null;

      return okPage(
        result.items ?? [],
        pageInfo({
          limit,
          fingerprint,
          // `nextCursor` walks toward NEWER messages; `prevCursor` toward
          // OLDER. DM history is the domain §1.3 reserved `prevCursor` for,
          // and this is the first and only place it is real.
          hasMore: result.page.hasNewer,
          last:
            lastId == null
              ? null
              : { unpinned: false, key: packKey(["newer", String(lastId)]), id: lastId },
          hasPrev: result.page.hasOlder,
          first:
            firstId == null
              ? null
              : { unpinned: false, key: packKey(["older", String(firstId)]), id: firstId },
        }),
        { state: result.token, pollAfterMs: THREAD_POLL_AFTER_MS },
      );
    },
  });

  /* start one */

  defineRoute(app, {
    method: "POST",
    url: "/conversations",
    visibility: AUTHENTICATED,
    // The recipients decide: `messagingVerdict` and drizzle/0217's participant check.
    vouched: "handler",
    status: 201,
    summary: "Start en samtale med en eller flere personer.",
    description:
      "`recipientUserIds`, not usernames (D8). Requires an `Idempotency-Key` " +
      "(D13). `recipientUserIds` naming ONLY YOURSELF starts a note-to-self " +
      "conversation (`isSelfConversation`); it is not de-duplicated here, as " +
      "a 1:1 is not — `GET /users/{id}/messaging` finds the existing one. " +
      "WITH `name` (OSO-1713) it is a GROUP conversation from the start " +
      "(`isGroup`), and then, and only then, `recipientUserIds` may be empty " +
      "and `bodyMarkdown` left out: a chat with nobody in it yet and nothing " +
      "said, made for its invite link to fill. It is never a note to " +
      "yourself. WITH `startAsGroup` it is a group conversation whatever " +
      "else is sent: no name needed, any number of recipients from none, " +
      "and no first message needed (then nothing is written and nobody is " +
      "pushed). WITHOUT a first message every recipient must be somebody " +
      "the caller already has contact with (an accepted 1:1; a shared group " +
      "conversation is not contact): `403` otherwise, naming them, " +
      "because a request carries a message. With one, a recipient without " +
      "prior contact gets a request as always. " +
      "With one recipient it is a NEW group beside the pair's 1:1, which is " +
      "how a link is shared from a 1:1 without opening its history. " +
      "ASKED AGAIN the same way (one recipient, no name, no message) it " +
      "answers the group the first call made, still `201`, while that one " +
      "is untouched: only ever those two seats, neither left nor removed, " +
      "no name and nothing in the thread. Otherwise a new one is made. A " +
      "block or a decline by the other changes nothing here. " +
      "RATE LIMITED at 30 a day (quirk D6) — the cap the old system " +
      "had and this backend replaced with nothing. NO SHARED GROUP is " +
      "needed — for a 1:1 since OSO-1341, for two or more recipients since " +
      "OSO-1576 (the OSO-361 rule that everyone share ONE group is gone). " +
      "Every recipient is decided as `GET /users/{id}/messaging` decides " +
      "them: one without prior contact is seated `pending` (a request), and " +
      "the create is refused (403, naming them when there are several) when " +
      "any of them refuses the sender in \"Hvem kan skrive til dig\" " +
      "(`recipient_setting`) or the sender may not write to strangers " +
      "(`no_shared_group`). The roster is capped at " +
      `${dmsRepo.MAX_PARTICIPANTS} (422). A RECIPIENT WHO HAS BLOCKED YOU ` +
      "STILL GETS A 201 and is seated `declined`: a 403 would confirm to a " +
      "spammer that the target is a live account.",
    schema: { body: CreateConversationBodySchema },
    response: { data: ConversationSchema },
    handler: async (request, reply) => {
      const user = requireUser(request);
      // An organisation's account (drizzle/0216) is in no direct conversation, not even one to itself or an empty named one.
      if (request.optionalUser()?.isOrganisation) throw new Problem("forbidden", { message: t(organisationMessages).noDms });
      const body = request.body;

      const asked = [...new Set(body.recipientUserIds)];
      const recipientIds = asked.filter((id) => id !== user.id);
      const raw = (body.bodyMarkdown ?? "").trim();
      // A name makes it a group from the start (OSO-1713); blank is no name.
      const name = body.name?.trim() || null;
      // Asked for as a group outright: no name, nobody and nothing said are all fine.
      const asGroup = body.startAsGroup === true;

      /**
       * ONLY YOURSELF is a note-to-self conversation: one seat, no
       * recipients, so the shared-group checks below have nobody to check
       * and nobody is told. Yourself NEXT TO others is dropped as before —
       * you are seated in every conversation you start anyway.
       */
      const toSelf = recipientIds.length === 0 && asked.includes(user.id);
      if (recipientIds.length === 0 && !toSelf && name === null && !asGroup) {
        throw new Problem("validationFailed", { message: t(conversationMessages).noRecipient });
      }
      /**
       * NOTHING SAID YET is for the one shape that has nobody to say it to: a
       * named group with no recipients, which goes straight to its invite
       * link. With recipients a first message is still what they are sent,
       * unless the chat was asked for as a group (`startAsGroup`): that one
       * may start silent with people in it.
       */
      const emptyGroup =
        raw === "" && (asGroup || (name !== null && recipientIds.length === 0));
      if (raw === "" && !emptyGroup) {
        throw new Problem("bodyEmpty", { message: t(conversationMessages).noBody });
      }
      if (recipientIds.length + 1 > dmsRepo.MAX_PARTICIPANTS) {
        throw new Problem("validationFailed", {
          message: t(conversationMessages).tooManyParticipants(dmsRepo.MAX_PARTICIPANTS),
        });
      }

      const key = requireIdempotencyKey(request);
      const requestHash = requestFingerprint(request);

      const created = await request.data(async (ctx) =>
        once(
          ctx,
          // The answer carries the first message (and a name): sealed at rest.
          { userId: user.id, key, requestHash, status: 201, sealUnder: (item) => item.id },
          async () => {
            await enforceConversationLimit(ctx, user.id);

            const recipients = await dmsRepo.findUsersByIds(ctx, recipientIds);
            // An id that names nobody real is a 404, the same one an absent
            // conversation gets — the client picked it from a scoped search.
            if (recipients.length !== recipientIds.length) {
              throw new Problem("notFound");
            }

            /**
             * EVERY RECIPIENT BY THE 1:1's RULE — `messagingVerdict`, the
             * predicate behind the profile's `can.message` and `GET
             * /users/{id}/messaging`, so the button and the route cannot
             * disagree. Since OSO-1341 a 1:1 needs no shared group: a
             * stranger's first message lands as a request, and only the
             * recipient's own setting refuses it. Since OSO-1576 a group
             * conversation is the same: the OSO-361 rule that everyone share
             * ONE group is gone, and each stranger in it is seated `pending`
             * (`usersWithPriorContact` in `createConversation`) — a request
             * they say yes or no to, as a 1:1's. A block is NOT read here — it
             * is the silent `declined` seat below, never a 403.
             */
            await refuseUnwritable(ctx, recipients);

            const blocked = await dmsRepo.blockedByIds(ctx, user.id, recipientIds);

            /**
             * A REQUEST CARRIES A MESSAGE. A silent `startAsGroup` chat may
             * hold people the creator already writes with; anybody else would
             * get a request with nothing in it but an optional name, from
             * anyone, to up to a full room of strangers at once. Refused, by
             * name, and with a first message it is today's request.
             *
             * ASKED OF PRIOR CONTACT ALONE, NEVER OF A BLOCK. A stranger is
             * refused whether or not they have blocked the creator, and
             * somebody the creator writes with is let through whether or not
             * they have (their seat is the silent `declined` below), and that
             * includes somebody whose block declined the conversation they
             * wrote in (`usersWithPriorContact` counts that seat): a create
             * that worked before the block is not refused after it. Had a
             * blocker counted as "not a request", a silent create to one
             * stranger would succeed exactly when they had blocked.
             */
            if (asGroup && raw === "" && recipientIds.length > 0) {
              const known = await dmsRepo.usersWithPriorContact(ctx, user.id, recipientIds);
              const strangers = recipients.filter((r) => !known.has(r.id));
              if (strangers.length > 0) {
                throw new Problem("forbidden", {
                  message: t(conversationMessages).silentGroupNeedsMessage(
                    strangers.map((r) => displayName(r)).join(", "),
                  ),
                });
              }
            }

            /**
             * "DEL ET LINK" PRESSED AGAIN IN THE SAME 1:1 (OSO-1713) gets the
             * group the first press made, while that one is still just the
             * two of them and untouched (`findUntouchedPairGroup`), not one
             * more empty group. AFTER every refusal above, so it answers
             * nothing a fresh create would not. WHATEVER THE BLOCKS AND
             * DECLINES: a blocked or declined caller gets the same group back
             * as anybody, or the second press would be how they find out. The
             * group is answered as it is; nobody's seat is touched.
             * The lookup holds the pair's lock, so two quick presses make one.
             */
            if (asGroup && raw === "" && name === null && recipientIds.length === 1) {
              const existingId = await dmsRepo.findUntouchedPairGroup(ctx, recipientIds[0]!);
              if (existingId != null) {
                const [existing] = await assembleConversations(ctx, [existingId], user.id);
                if (existing) return existing;
              }
            }

            const { conversationId, messageId } = await dmsRepo.createConversation(
              ctx,
              {
                creatorId: user.id,
                recipientIds,
                message: emptyGroup ? null : await renderMessageBody(ctx, raw, recipientIds),
                // Seated `declined`, silently. `dmRecipients` drops them, so
                // the notification says nothing either.
                blockedByIds: blocked,
                name,
                isGroup: asGroup,
              },
            );

            if (messageId != null) {
              await publishMessage(ctx, {
                messageId,
                conversationId,
                authorId: user.id,
              });
            }

            const [item] = await assembleConversations(
              ctx,
              [conversationId],
              user.id,
            );
            if (!item) throw new Problem("internalError");
            return item;
          },
        ),
      );

      void reply.header("Location", `/api/v1/conversations/${created.result.id}`);
      return ok(created.result, created.replay ? { idempotentReplay: true } : {});
    },
  });

  /* send one */

  defineRoute(app, {
    method: "POST",
    url: "/conversations/:id/messages",
    visibility: AUTHENTICATED,
    status: 201,
    summary: "Send en besked. Accepterer implicit en anmodning.",
    description:
      "Requires an `Idempotency-Key` (D13). THE FIRST MESSAGE TO A PENDING " +
      "CONVERSATION ACCEPTS IT, and that is reported in " +
      "`meta.sideEffects.conversationAccepted` (§2.10 #87) because the caller " +
      "could not have predicted it and the inbox has to move the row out of " +
      "the requests tab without a second read. It also un-declines a DECLINED " +
      "seat, which is the same write. `replyToMessageId` replaces " +
      "`reply_to_post_number`; an unresolvable target is DROPPED, not " +
      "rejected. `attachments` are upload ids scoped " +
      '`{"type":"conversation","id":N}` (§1.11) — new in v1, the legacy body ' +
      "had no way to send a file at all.",
    schema: { params: IdParams, body: CreateMessageBodySchema },
    response: { data: MessageSchema },
    handler: async (request) => {
      const user = requireUser(request);
      const conversationId = request.params.id;
      const body = request.body;
      const raw = body.bodyMarkdown.trim();
      const requested = body.attachments ?? [];

      if (raw === "" && requested.length === 0) {
        throw new Problem("bodyEmpty", { message: t(conversationMessages).noBody });
      }

      const key = requireIdempotencyKey(request);
      const requestHash = requestFingerprint(request);

      const created = await request.data(async (ctx) =>
        once(
          ctx,
          // The answer is the message itself: sealed at rest.
          { userId: user.id, key, requestHash, status: 201, sealUnder: () => conversationId },
          async () => {
            const seat = await requireSeat(ctx, conversationId);
            await refuseSuspendedInGroupChat(ctx, conversationId);
            /**
             * A DIRECT CONVERSATION FROM BEFORE A VOUCH (drizzle/0217): somebody
             * whose only verification is an organisation's vouch writes, and is
             * written to one-to-one, only with people in a group it runs. Their
             * own send is refused by the write gate first; this is mainly the
             * other direction. Never two other people's chat (see `dmApart`).
             */
            if (await organisationVouchesRepo.dmApart(ctx, conversationId, user.id)) {
              throw new Problem("forbidden", { message: t(conversationMessages).noSharedGroup });
            }
            /**
             * READ BEFORE THE WRITE. `acceptIfNotLeft` is a single UPDATE with
             * no useful return, so whether this send ACCEPTED anything is a
             * fact about the seat as it was — and it is the fact the response
             * has to declare. Reading it afterwards would always say
             * "accepted" and the side effect would be unreportable.
             */
            const accepted = seat.state !== "accepted";
            await dmsRepo.acceptIfNotLeft(ctx, conversationId, user.id);

            const attachments = await resolveAttachments(
              ctx,
              conversationId,
              requested,
            );

            /**
             * AN UNRESOLVABLE REPLY TARGET IS DROPPED, NOT REJECTED
             * (routes/dms.ts:621-624, preserved). The message is still a
             * message, and the client renders a missing parent from
             * `replyToMessageId` alone.
             */
            const target =
              body.replyToMessageId == null
                ? null
                : await dmsRepo.findMessageForViewer(ctx, body.replyToMessageId);
            const replyToMessageId =
              target &&
              target.conversationId === conversationId &&
              target.kind === "regular" &&
              target.deletedAt == null
                ? target.id
                : null;

            const rendered = await renderMessageBody(
              ctx,
              raw,
              await dmsRepo.otherParticipantIds(ctx, conversationId),
            );
            const messageId = await dmsRepo.appendMessage(
              ctx,
              conversationId,
              user.id,
              { ...rendered, replyToMessageId },
              attachments,
            );

            /**
             * SENT NOW, DELIVERED WHEN THE VIDEO IS (OSO-490). With nothing
             * encoding this is the inline publish it has always been. With a
             * `processing` attachment the message exists, the sender sees it
             * muted in their own thread, and `settleReferrers` publishes it —
             * which is also what moves the conversation's unread counts and
             * the recipients' notification. Neither may fire for a message the
             * recipients cannot yet read.
             */
            if (!(await dmsRepo.hasPendingAttachments(ctx, messageId))) {
              await publishMessage(ctx, {
                messageId,
                conversationId,
                authorId: user.id,
              });
            }

            const page = await dmsRepo.messagesRange(ctx, conversationId, {
              limit: 1,
              after: messageId - 1,
            });
            const [item] = await assembleMessages(ctx, page, user.id);
            if (!item || item.id !== messageId) throw new Problem("internalError");
            return { message: item, accepted };
          },
        ),
      );

      return ok(created.result.message, {
        ...(created.replay ? { idempotentReplay: true } : {}),
        // DECLARED, or the Zod serializer strips it silently and no test
        // notices (src/http/envelope.ts).
        ...(created.result.accepted
          ? { sideEffects: { conversationAccepted: true as const } }
          : {}),
      });
    },
  });

  /* the read marker */

  defineRoute(app, {
    method: "POST",
    url: "/conversations/:id/read",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Flyt læsemarkøren frem. Svarer med det nye antal ulæste.",
    description:
      "`{throughMessageId?}` — was `{post_number}`. NO `Idempotency-Key`: " +
      "this is idempotent by construction (D10b), because the marker ONLY " +
      "EVER MOVES FORWARD and never past a message that exists. A late call " +
      "from a screen the user scrolled up in cannot un-read what they have " +
      "since read, and an id naming a deleted or unknown message resolves to " +
      "the newest real one at or before it. `last_read_post_number` dies with " +
      "`seq`; the answer is the count (§2.10 #90).",
    schema: { params: IdParams, body: MarkReadBodySchema },
    response: { data: ReadStateSchema },
    handler: async (request) => {
      const user = requireUser(request);
      const conversationId = request.params.id;

      const { moved, ...state } = await request.data(async (ctx) => {
        await requireSeat(ctx, conversationId);
        const moved = await dmsRepo.markReadThrough(
          ctx,
          conversationId,
          user.id,
          request.body.throughMessageId ?? null,
        );
        return { moved, unreadCount: await dmsRepo.unreadCountFor(ctx, conversationId) };
      });
      // The app icon on their iPhones, after the commit (OSO-1442).
      if (moved) await syncBadge(user.id);
      return ok(state);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/conversations/:id/unread",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Markér samtalen som ulæst igen. Svarer med det nye antal ulæste.",
    description:
      "OSO-520. With no body the unit is the CONVERSATION: the marker moves " +
      "BACK to just before the newest message somebody else wrote, " +
      "so the answer is normally 1. `{fromMessageId}` (OSO-1135, \"unread " +
      "from here\") moves it to just before THAT message instead; it must be " +
      "one that counts as unread (delivered, live, a message or a leave/rejoin " +
      "line, not the caller's own) in this " +
      "conversation, or the answer is 422 and nothing moves. There is still " +
      "no sticky flag: a thread view marks read whatever it shows, so the " +
      "app leaves the thread as it marks it. This is the one write on the surface that moves the " +
      "marker backwards, which is why it is a route of its own and not a " +
      "flag on `/read` — every invariant there exists to stop a late poll " +
      "from un-reading something, and this is not a poll. Idempotent (D10b), " +
      "so no `Idempotency-Key`: calling it twice is the same state. A thread " +
      "nobody else has written in has no message to un-read: it answers 0 " +
      "and raises the seat's `hasUnseenActivity` instead, so the row still " +
      "reads unread until the thread is read. The " +
      "DM notifications stay READ — un-arming OSO-444's delayed e-mail again " +
      "for a conversation the member has in fact read is not what they asked " +
      "for.",
    // `.nullish()`: the body stays optional, so the app already installed keeps working.
    schema: { params: IdParams, body: MarkUnreadBodySchema.nullish() },
    response: { data: ReadStateSchema },
    handler: async (request) => {
      const user = requireUser(request);
      const conversationId = request.params.id;
      const fromMessageId = request.body?.fromMessageId ?? null;

      const state = await request.data(async (ctx) => {
        await requireSeat(ctx, conversationId);
        const moved = await dmsRepo.markConversationUnread(
          ctx,
          conversationId,
          user.id,
          fromMessageId,
        );
        if (!moved) {
          throw new Problem("validationFailed", {
            message: t(conversationMessages).cannotMarkUnread,
          });
        }
        return { unreadCount: await dmsRepo.unreadCountFor(ctx, conversationId) };
      });
      await syncBadge(user.id);
      return ok(state);
    },
  });

  /* my own seat */

  defineRoute(app, {
    method: "PATCH",
    url: "/conversations/:id/participation",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Din egen plads i samtalen: slå notifikationer fra, og notifikationer om nye opslag.",
    description:
      "A SINGLETON at a fixed address (D10b) — the same shape `/membership` " +
      "and `/rsvp` have — so no `Idempotency-Key`. A MUTED CONVERSATION STILL " +
      "SHOWS ITS TRUE `unreadCount` here and in the inbox; muting subtracts " +
      "it from the header badge on `GET /me` and from nothing else. The two " +
      "numbers answer different questions and must not be unified. `muted` is " +
      "a real boolean: the legacy route accepted `\"true\"`/`\"1\"`/`\"on\"` " +
      "because a form post could reach it, and a strict JSON body cannot. " +
      "`postCardPush` (OSO-1610) is the member's own switch for the push of a " +
      "post's card in a GROUP's chat: off, the card is still unread and still " +
      "lifts the chat. Either key or both; an absent one is left as it is. On " +
      "a conversation that is not a group's chat it is refused with 422. " +
      "`mutedUntil` (OSO-1640) goes with `muted: true` and ends the mute by " +
      "itself: in the future and at most seven days ahead, else 422. " +
      "`muted: true` without it mutes until turned back on, and every `muted` " +
      "write replaces the previous end.",
    schema: { params: IdParams, body: UpdateParticipationBodySchema },
    response: { data: ParticipationSchema },
    handler: async (request) => {
      const user = requireUser(request);
      const conversationId = request.params.id;

      const participation = await request.data(async (ctx) => {
        await requireSeat(ctx, conversationId);
        const { muted, mutedUntil, postCardPush } = request.body;
        const until = mutedUntil === undefined ? null : new Date(mutedUntil);
        if (until && (until.getTime() <= Date.now() || until.getTime() > Date.now() + MAX_MUTE_HOURS * 3_600_000)) {
          throw new Problem("validationFailed", {
            message: t(conversationMessages).mutedUntilOutOfRange(MAX_MUTE_HOURS / 24),
          });
        }
        // The post-card switch is a group chat's (OSO-1610); a plain
        // conversation has no cards to be told about.
        if (postCardPush !== undefined && (await dmsRepo.findConversationV1(ctx, conversationId))?.groupId == null) {
          throw new Problem("validationFailed", {
            message: t(conversationMessages).postCardPushOnlyGroupChat,
          });
        }
        await dmsRepo.setMuted(ctx, conversationId, user.id, { muted, mutedUntil: until, postCardPush });
        return readParticipation(ctx, conversationId, user.id);
      });
      // A muted conversation leaves the badge; unmuted, it comes back.
      await syncBadge(user.id);
      return ok(participation);
    },
  });

  /* add participants */

  defineRoute(app, {
    method: "POST",
    url: "/conversations/:id/participants",
    visibility: AUTHENTICATED,
    summary: "Tilføj deltagere. Alle, der har accepteret samtalen.",
    description:
      "ANY PARTICIPANT WHOSE SEAT IS ACCEPTED (OSO-1630), not only the " +
      "creator, IN A GROUP CONVERSATION. A 1:1 never grows: adding to one is " +
      "a 403, and `can.startGroup` is there instead. Request-ness FOLLOWS THE ADDER, and that is what makes this " +
      "safe: each newcomer is decided as `POST /conversations` decides a " +
      "recipient of the adder (OSO-1576, which dropped OSO-361's " +
      "one-shared-group rule). One the adder may not write to is a 403 naming " +
      "them, and one without prior contact with the ADDER is seated `pending`, " +
      "a request from the adder (`addedBy` on their `Conversation`). Being in " +
      "a conversation vouches for nobody: the vouch is the adder's own, never " +
      "the creator's, so it is not transitive. `userIds`, not usernames. An " +
      "adder who " +
      "has been BLOCKED by a participant gets a 200 that is BYTE-IDENTICAL to " +
      "the permitted one — same body, same ordering, same status — while " +
      "nothing is written: the work runs inside a savepoint that is rolled " +
      "back once the answer exists. A refusal that looked different from a " +
      "success would be an oracle telling a blocked sender who blocked them.",
    schema: { params: IdParams, body: AddParticipantsBodySchema },
    response: { data: ConversationSchema },
    handler: async (request) => {
      const user = requireUser(request);
      const conversationId = request.params.id;
      const wanted = [...new Set(request.body.userIds)];

      return ok(
        await request.data(async (ctx) => {
          await requireSeat(ctx, conversationId);
          // Adds run one at a time per conversation, so the roster read below
          // is current (`lockConversation`).
          await dmsRepo.lockConversation(ctx, conversationId);
          const view = await dmsRepo.findConversationV1(ctx, conversationId);
          if (!view) throw new Problem("notFound");

          /**
           * A DENIED WRITE IS A 403 (§1.5): the caller is reading this
           * conversation right now, so its existence is not a secret from
           * them. `canAddParticipants` is the same predicate `can` is built
           * from — D11's correspondence, in one function.
           */
          const viewer = viewerOf(view, user.id);
          if (!canAddParticipants(viewer)) {
            if (viewer.seatState !== "accepted") {
              throw new Problem("forbidden", { message: t(conversationMessages).acceptBeforeAdding });
            }
            // A group's own chat follows membership, and a note to yourself
            // stays yours: nobody adds to either.
            if (viewer.isGroupChat || viewer.isSelfConversation) throw new Problem("forbidden");
            // A 1:1 never grows: "Start en gruppe" makes a new conversation.
            if (!viewer.isGroup) {
              throw new Problem("forbidden", { message: t(conversationMessages).oneToOneStartsGroup });
            }
            throw new Problem("validationFailed", {
              message: t(conversationMessages).tooManyParticipants(dmsRepo.MAX_PARTICIPANTS),
            });
          }

          const seated = view.seats.map((s) => s.user.id);

          /**
           * SOMEONE WHO HAS BEEN BLOCKED BY A PARTICIPANT DOES NOT GET TO
           * RESHAPE THAT CONVERSATION AT ALL. The blocker's seat is
           * `declined`: they are not reading the thread and cannot see who
           * joins it, so an adder who could seat people anyway would be handing
           * accounts of their choosing a readable copy of everything the
           * blocker ever wrote here.
           *
           * AND THE REFUSAL MUST NOT BE VISIBLE. The response below is
           * produced by the SAME statements against the SAME rows as the
           * permitted case and then rolled back to a savepoint, so the two
           * 200s are byte-identical but for the ids a real write would have
           * allocated anyway. Returning "the conversation unchanged" instead
           * was the leak: every other refusal on this route is a distinct
           * status, so a 200 whose roster did not grow had exactly one cause,
           * and in a 1:1 it named the one other person in the room. See
           * `dmsRepo.inRolledBackSavepoint` for what a savepoint does and does
           * not take back.
           */
          const blockedByExisting = await dmsRepo.blockedByIds(
            ctx,
            user.id,
            seated.filter((id) => id !== user.id),
          );
          const silent = blockedByExisting.length > 0;

          const add = async () => {
            const candidates = await dmsRepo.findUsersByIds(ctx, wanted);
            if (candidates.length !== wanted.length) throw new Problem("notFound");

            const newcomers = candidates.filter((c) => !seated.includes(c.id));
            if (newcomers.length > 0) {
              if (seated.length + newcomers.length > dmsRepo.MAX_PARTICIPANTS) {
                throw new Problem("validationFailed", {
                  message: t(conversationMessages).tooManyParticipants(dmsRepo.MAX_PARTICIPANTS),
                });
              }

              const newcomerIds = newcomers.map((n) => n.id);
              /**
               * EACH NEWCOMER AS A RECIPIENT OF THE ADDER — any accepted seat,
               * since OSO-1630 — by the 1:1's rule (OSO-1576; OSO-361's
               * one-shared-group rule is gone). A stranger is seated `pending`
               * by `addParticipants` (`usersWithPriorContact`, keyed on the
               * ADDER, never the creator, so the vouch is not transitive): a
               * request from the adder, as a 1:1's. Inside `add`, so
               * the silent path refuses in the same shape as the permitted
               * one. Its 403 is no block oracle: it is about the NEWCOMER's
               * own setting, which `GET /users/{id}/messaging` answers anyway,
               * and a newcomer who blocked the adder is seated `declined`
               * without a word, below.
               */
              await refuseUnwritable(ctx, newcomers, true);

              const blockedNewcomers = await dmsRepo.blockedByIds(
                ctx,
                user.id,
                newcomerIds,
              );
              // One system line per newcomer, whose AUTHOR is the NEWCOMER and
              // not the adder — the thread renders "<name> blev tilføjet til
              // samtalen" (quirk D2/Q20).
              const seatedNow = await dmsRepo.addParticipants(
                ctx,
                conversationId,
                user.id,
                newcomerIds,
                blockedNewcomers,
              );
              /**
               * NOT ON THE SILENT PATH. `enqueue` writes on the job queue's
               * own connection, outside this transaction, so a rollback would
               * not unsend the push — it is the one effect a savepoint cannot
               * take back. It contributes nothing to the response, so skipping
               * it costs the indistinguishability nothing.
               */
              if (!silent) {
                await notifyParticipantsAdded(ctx, {
                  conversationId,
                  actorId: user.id,
                  addedUserIds: seatedNow,
                });
              }
            }

            const [item] = await assembleConversations(ctx, [conversationId], user.id);
            if (!item) throw new Problem("internalError");
            return item;
          };

          return silent ? dmsRepo.inRolledBackSavepoint(ctx, add) : add();
        }),
      );
    },
  });

  /* removing somebody */

  defineRoute(app, {
    method: "DELETE",
    url: "/conversations/:id/participants/:userId",
    visibility: AUTHENTICATED,
    summary: "Fjern en deltager fra samtalen.",
    description:
      "OSO-1713. ANY participant whose seat is accepted may remove anybody " +
      "else from a GROUP conversation (`can.removeParticipants`, the same " +
      "predicate; 403 otherwise): a group DM has no admin. Not from a 1:1 or " +
      "a group's own chat, and not yourself (422: that is `leave`). 404 for " +
      "somebody who holds no live seat here. The seat ends as a leave does " +
      "(kept, `left`), and it is NEVER SILENT: the thread gets a system line, " +
      "`actionCode: \"participant_removed\"` (NOT the older `removed_user`, " +
      "whose author is the person removed), authored by whoever removed and with " +
      "the removed person's name as `actionText` (\"Anna fjernede Bo fra " +
      "samtalen\"), which everybody in the conversation sees, later joiners " +
      "too, and nobody can delete. It raises the others' `hasUnseenActivity` " +
      "and lifts the thread, as a rename does. Nobody is pushed. A removed " +
      "person cannot come back through the invite link or `rejoin`; anybody " +
      "may add them again by hand. An invite link they made stops working. " +
      "Answers the conversation.",
    schema: {
      params: z.object({
        id: z.coerce.number().int().positive(),
        userId: z.coerce.number().int().positive(),
      }),
    },
    response: { data: ConversationSchema },
    handler: async (request) => {
      const user = requireUser(request);
      const { id: conversationId, userId: targetId } = request.params;

      const removed = ok(
        await request.data(async (ctx) => {
          await requireSeat(ctx, conversationId);
          // One roster change at a time, as an add (`lockConversation`).
          await dmsRepo.lockConversation(ctx, conversationId);
          const view = await dmsRepo.findConversationV1(ctx, conversationId);
          if (!view) throw new Problem("notFound");
          if (!canRemoveParticipants(viewerOf(view, user.id))) {
            throw new Problem("forbidden", { message: t(conversationMessages).cannotRemoveHere });
          }
          if (targetId === user.id) {
            throw new Problem("validationFailed", { message: t(conversationMessages).cannotRemoveSelf });
          }
          const target = view.seats.find((s) => s.user.id === targetId);
          if (!target) throw new Problem("notFound");

          // Their link stops with them, as when they leave.
          await conversationInvitesRepo.revokeLinks(ctx, {
            conversationId,
            revokedById: user.id,
            createdById: targetId,
          });
          await dmsRepo.removeParticipant(ctx, conversationId, targetId);
          /**
           * A NEW CODE, `participant_removed`, and not `removed_user`: that
           * one's author is the person REMOVED (quirk Q20) and shipped
           * clients draw it "X blev fjernet", which here would name the
           * remover as the one removed. A client that does not know the new
           * code falls back to its neutral line.
           *
           * THE LINE NAMES BOTH: its author is who removed, and the removed
           * person's name is frozen on it (`actionText`), as a rename's new
           * name is, so it reads the same after either account changes or
           * goes. Like a rename it does not move the thread itself; the
           * signal does, for the seats it newly raises.
           */
          await dmsRepo.appendSystemMessage(
            ctx,
            conversationId,
            user.id,
            "participant_removed",
            displayName(target.user),
            { bumpsThread: false },
          );
          await dmsRepo.signalConversationActivity(ctx, conversationId, user.id, { bumpsThread: true });

          const [item] = await assembleConversations(ctx, [conversationId], user.id);
          if (!item) throw new Problem("internalError");
          return item;
        }),
      );
      // The conversation leaves the removed person's badge (OSO-1442).
      await syncBadge(targetId);
      return removed;
    },
  });

  /* leaving */

  defineRoute(app, {
    method: "POST",
    url: "/conversations/:id/leave",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Forlad samtalen. Pladsen bliver stående.",
    description:
      "POST, NOT DELETE, and it answers with the conversation (§2.10 #93): " +
      "leaving KEEPS THE SEAT — `leftAt` plus a system line — so the thread " +
      "history stays attributable (quirk D11). Allowed even for the last " +
      "participant; the conversation is simply orphaned. Afterwards every " +
      "read of it 404s for you. A GROUP'S CHAT IS LEFT DIFFERENTLY: the seat " +
      "is deleted, silently (no system line, no notification), and the answer " +
      "is the chat as you now see it — a preview, since you are still a " +
      "member of the group — from which `POST /conversations/{id}/join` " +
      "takes you back in.",
    schema: { params: IdParams },
    response: { data: ConversationSchema },
    handler: async (request) => {
      const user = requireUser(request);
      const conversationId = request.params.id;

      const left = ok(
        await request.data(async (ctx) => {
          const seat = await requireSeat(ctx, conversationId);
          const view = await dmsRepo.findConversationV1(ctx, conversationId);
          /**
           * A GROUP'S CHAT (opt-in since drizzle/0193): the seat is DELETED,
           * not set `left`. A left seat there would be a dead row the
           * preview cannot see past (it reads members WITHOUT a seat), and
           * the join would have to make it over; and the thread's history is
           * attributable without it (a member's messages name their author,
           * not their seat). Silent: no system line, no notification —
           * joining and leaving a chat room is nobody else's news. What the
           * member is left with is the preview, which is the answer.
           */
          if (view?.groupId != null) {
            await groupChatRepo.leaveGroupChat(ctx, conversationId);
            const preview = await dmsRepo.findGroupChatPreviewV1(ctx, conversationId, user.id);
            // Still a member, so there is a preview — unless the membership
            // went in the same instant; then the chat is simply gone for them.
            if (!preview) throw new Problem("notFound");
            return serializeConversation(preview, user.id);
          }
          // Nor a note to yourself: `can.leave` says false there too. Left,
          // it would be lost — the next "Ny besked" to yourself starts another.
          if (view && isSelfConversation(view, user.id)) {
            throw new Problem("forbidden", { message: t(conversationMessages).selfCannotBeLeft });
          }
          /**
           * ORDER MATTERS. The system line is written while the seat is STILL
           * LIVE: the RLS policy on `messages` requires a participant row, and
           * after the state flips the writer is no longer one
           * (routes/dms.ts:855-860).
           */
          // NEWS, LIKE A MESSAGE (2026-10-21): the line counts as unread for
          // the others (`NEWS_SYSTEM_CODES`), floats the thread, and notifies
          // them — "Thea forlod jeres samtale".
          const lineId = await dmsRepo.appendSystemMessage(ctx, conversationId, user.id, "user_left");
          // Their invite link stops here too (`setParticipantState`, OSO-1713).
          await dmsRepo.setParticipantState(ctx, conversationId, user.id, "left");
          // Not from a 1:1 request never answered: a push the moment it is
          // left would tell a stranger their message reached a real person.
          // (In a group conversation a seat is pending until its first
          // message, so a leave there is told as any other.)
          const unansweredRequest = seat.state === "pending" && (view?.participantCount ?? 0) <= 2;
          if (!unansweredRequest) {
            await notifyConversationMembership(ctx, {
              conversationId,
              messageId: lineId,
              actorId: user.id,
              membership: "left",
            });
          }

          /**
           * `includeLeft`, because every other read filters `state <> 'left'`
           * and would return null one statement after the write — the route
           * could not serve its own 200 body.
           */
          const [item] = await assembleConversations(
            ctx,
            [conversationId],
            user.id,
            { includeLeft: true },
          );
          if (!item) throw new Problem("internalError");
          return item;
        }),
      );
      // A conversation left leaves the badge (OSO-1442).
      await syncBadge(user.id);
      return left;
    },
  });

  /* joining a group's chat */

  defineRoute(app, {
    method: "POST",
    url: "/conversations/:id/join",
    visibility: AUTHENTICATED,
    summary: "Deltag i en gruppes chat.",
    description:
      "An active member of the chat's group takes a seat in it (drizzle/0193): " +
      "accepted, not muted, and caught up — the read marker at the latest " +
      "message, so joining a busy chat opens on nothing unread. Silent: no " +
      "system line, no notification. Answers the conversation as the seat " +
      "now sees it. Idempotent: a seat already there is answered as it is. " +
      "404 for anybody who can neither preview the chat nor already sits in " +
      "it (a public group's outsiders included); 422 for a conversation that " +
      "is not a group's chat. A suspended member may join, and still not write.",
    schema: { params: IdParams },
    response: { data: ConversationSchema },
    handler: async (request) => {
      const user = requireUser(request);
      const conversationId = request.params.id;

      return ok(
        await request.data(async (ctx) => {
          // The 404 first, so nobody learns from the 422 that an id they may
          // not read is a conversation. Only a seat or a preview gets past it.
          await requireSeatOrPreview(ctx, conversationId);
          try {
            await groupChatRepo.joinGroupChat(ctx, conversationId);
          } catch (error) {
            const code = sqlStateOf(error);
            // P0002: a plain conversation the viewer sits in. 42501: the
            // membership ended, or an admin deleted the chat, between the
            // check above and the join.
            if (code === "P0002") {
              throw new Problem("validationFailed", { message: t(conversationMessages).notAGroupChat });
            }
            if (code === "42501") throw new Problem("notFound");
            throw error;
          }
          const [item] = await assembleConversations(ctx, [conversationId], user.id);
          if (!item) throw new Problem("internalError");
          return item;
        }),
      );
      // Not a `syncBadge`: a joined seat is caught up, so the badge is as it was.
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/conversations/with",
    visibility: AUTHENTICATED,
    summary: "Din samtale med netop disse personer.",
    description:
      "`userIds` is the OTHER people, comma-separated. The same people have " +
      "one conversation, as two people have one 1:1, so \"Ny besked\" asks " +
      "this first. `conversationId`: the newest one you are in whose live " +
      "seats are exactly you and them — the message goes there. " +
      "`leftConversationId`: the newest one whose seats, left ones too, are " +
      "exactly you and them, and that you left — offered back (`rejoin`). " +
      "`null` for none. A 1:1 is answered by `GET /users/{id}/messaging`, " +
      "with the same two fields.",
    schema: {
      querystring: z.strictObject({
        userIds: z.string().regex(/^\d+(,\d+){0,98}$/),
      }),
    },
    response: { data: ConversationsWithSchema },
    handler: async (request) => {
      requireUser(request);
      const ids = request.query.userIds.split(",").map(Number);
      return ok(
        await request.data(async (ctx) => ({
          conversationId: await dmsRepo.findConversationWith(ctx, ids),
          leftConversationId: await dmsRepo.findLeftConversationWith(ctx, ids),
        })),
      );
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/conversations/:id/rejoin",
    visibility: AUTHENTICATED,
    summary: "Gå tilbage til en samtale, du har forladt.",
    description:
      "The way back from `leave`, offered where the clients find the left " +
      "1:1 (`GET /users/{id}/messaging` answers `leftConversationId`): the seat is " +
      "accepted again, so the conversation is in your inbox and notifies " +
      "you again. The others get a `user_rejoined` line that counts as an " +
      "unread message and a message notification, as for a leave — someone " +
      "back who has not written anything yet is still news. 404 when you have no left " +
      "seat here. Group conversations are found by `GET " +
      "/conversations/with`.",
    schema: { params: IdParams },
    response: { data: ConversationSchema },
    handler: async (request) => {
      const user = requireUser(request);
      const conversationId = request.params.id;

      return ok(
        await request.data(async (ctx) => {
          // The conversation before the seat, as an add takes them
          // (`lockConversation`): the other order could deadlock with one.
          await dmsRepo.lockConversation(ctx, conversationId);
          if (!(await dmsRepo.rejoinConversation(ctx, conversationId))) {
            throw new Problem("notFound");
          }
          const lineId = await dmsRepo.appendSystemMessage(ctx, conversationId, user.id, "user_rejoined");
          await notifyConversationMembership(ctx, {
            conversationId,
            messageId: lineId,
            actorId: user.id,
            membership: "rejoined",
          });
          const [item] = await assembleConversations(ctx, [conversationId], user.id);
          if (!item) throw new Problem("internalError");
          return item;
        }),
      );
    },
  });

  /* accept / decline */

  defineRoute(app, {
    method: "POST",
    url: "/conversations/:id/accept",
    visibility: AUTHENTICATED,
    summary: "Accepter en beskedanmodning.",
    description:
      "Idempotent: accepting an already-accepted conversation is a 200 that " +
      "changes nothing, which is why `can.accept` is true for any live seat " +
      "rather than only a pending one — a `can` that says false for an " +
      "operation the route accepts is the divergence D11 exists to stop. " +
      "Answers the `Conversation` with `can` recomputed (§2.10 #94); the " +
      "envelope replaces the legacy `{success: true}`.",
    schema: { params: IdParams },
    response: { data: ConversationSchema },
    handler: async (request) =>
      ok(await setState(request, "accepted")),
  });

  defineRoute(app, {
    method: "POST",
    url: "/conversations/:id/decline",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Afvis en beskedanmodning. Afsenderen får aldrig besked.",
    description:
      "NOTHING IS SENT TO THE SENDER — a decline receipt is a probe a spammer " +
      "could use to find live accounts. It does NOT remove the seat (that is " +
      "`/leave`) and does NOT block (that is the report's `block` flag), so " +
      "`GET /conversations/{id}` keeps working afterwards and a bookmarked " +
      "URL does not 404. The thread simply leaves the inbox and goes silent. " +
      "Answers the `Conversation` (§2.10 #95).",
    schema: { params: IdParams },
    response: { data: ConversationSchema },
    handler: async (request) => {
      const declined = await setState(request, "declined");
      // A declined request leaves the badge (OSO-1442).
      await syncBadge(requireUser(request).id);
      return ok(declined);
    },
  });

  /* reporting */

  defineRoute(app, {
    method: "GET",
    url: "/conversations/:id/report-targets",
    visibility: AUTHENTICATED,
    summary: "Hvem kan anmeldes herfra, og til hvilke fælles grupper.",
    description:
      "`?userId=` replaces `?username=`; absent defaults to whoever a " +
      "message request is from: the person who brought the viewer in " +
      "(`addedBy`), and is 422 when that is nobody. AN " +
      "EMPTY `groups` MEANS THE REPORT GOES TO THETA'S STAFF (`toStaff`, " +
      "OSO-1341): you share no group with the person, so no group's admins " +
      "may read it. Before OSO-1341 it could not be filed at all (§2.10 #96). " +
      "SOMEONE WHO HAS LEFT IS STILL REPORTABLE, otherwise a spammer " +
      "escapes review by leaving. Reporting yourself is 422. `can.report` " +
      "carries the report route's refusals — no duplicate, and the EVIDENCE " +
      "rule — so the submit button this boolean " +
      "draws is never a button on a request that always 422s.",
    schema: { params: IdParams, querystring: ReportTargetsQuery },
    response: { data: ReportTargetsSchema },
    handler: async (request) => {
      const user = requireUser(request);
      const conversationId = request.params.id;

      return ok(
        await request.data(async (ctx) => {
          const { target, view } = await resolveReportTarget(
            ctx,
            conversationId,
            user.id,
            request.query.userId ?? null,
          );
          const shared = await dmsRepo.sharedGroupsFor(ctx, [target.id]);
          const groups = shared.get(target.id) ?? [];
          const [filed, evidence] = await Promise.all([
            dmsRepo.reportsFiled(ctx, conversationId, user.id, target.id),
            dmsRepo.evidenceMessages(ctx, conversationId, target.id),
          ]);
          // The report without a category: the one every shipped app files.
          const alreadyReported = filed.plain;

          /**
           * D11: FALSE EXACTLY WHEN `POST …/reports` WOULD REFUSE, and that
           * means ALL of its refusals, not some of them.
           *
           * The dialog draws its submit button off this boolean, so a `can`
           * that omits the evidence rule is a D11 dead button: the button is
           * enabled and the request 422s every time. The third refusal is the
           * flood primitive — a conversation the reporter opened themselves,
           * in which the person they are reporting has written NOTHING, is a
           * report anyone could mint in a loop. It is checked here with the
           * same two reads the route decides on (`evidenceMessages` and the
           * conversation's creator), so the two answers cannot drift.
           *
           * The duplicate check is the other one. The group re-validation
           * stopped being one with OSO-1341: with no shared group the report
           * goes to Theta's staff, and the dialog only offers shared groups.
           */
          const noEvidence =
            evidence.length === 0 && view.createdBy?.id === user.id;

          return {
            user: userSummary(target),
            groups: groups.map(groupSummary),
            // No shared group: Theta's staff read it instead (OSO-1341).
            toStaff: groups.length === 0,
            alreadyReported,
            // OSO-1594: the illegal-content route is its own report, one each.
            alreadyReportedIllegal: filed.illegal,
            can: {
              report: !alreadyReported && !noEvidence,
              reportIllegal: !filed.illegal && !noEvidence,
            },
          };
        }),
      );
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/conversations/:id/reports",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    status: 201,
    summary: "Anmeld en afsender til administratorerne i én fælles gruppe, eller til Theta.",
    description:
      "WITHOUT A `groupId` THE REPORT GOES TO THETA'S STAFF (OSO-1341), " +
      "which is accepted only when you share no group with the person " +
      "(`ReportTargets.toStaff`; with one it is 422) and emails every site " +
      "admin, without the message text. WITH A `category` IT IS REPORTED AS " +
      "ILLEGAL CONTENT (OSO-1594): Theta's staff whatever groups you share, " +
      "never a group's admins, no `groupId` (422), a `reason` required for " +
      "`other` (422), and the operator's next morning mail lists the " +
      "category without the text. ONE REPORT " +
      "PER ROUTE per `(conversation, reporter, reported)`: one without a " +
      "category and one with, each with its own snapshot taken when it is " +
      "filed; a second on the same route is `409 conflict`. " +
      "MERGES THE STANDALONE BLOCK VERB: `{block: true}` also blocks the " +
      "person. Requires an `Idempotency-Key` " +
      "(D13). RATE LIMITED at 10 a day (quirk D6) — the conversation is part " +
      "of the dedupe key and opening one is free, so the cap is what stops a " +
      "report flood. Five guards are preserved: the chosen group is " +
      "RE-VALIDATED as shared (403 — without it a reporter routes a third " +
      "party's private message text into an arbitrary group's admin area); a " +
      "duplicate `(conversation, reporter, reported)` on the same route is refused; an " +
      "evidence-free report from a conversation the reporter opened " +
      "themselves is refused; an already-open case is recorded but not fanned " +
      "out twice (quirk D8); and `messagesSnapshot` is FROZEN here — the " +
      "reported user's own messages only, at most ten, each truncated to " +
      "1000 characters, with no message id ever written (quirk D7/Q11).",
    schema: { params: IdParams, body: CreateReportBodySchema },
    response: { data: ReportResultSchema },
    handler: async (request) => {
      const user = requireUser(request);
      const conversationId = request.params.id;
      const body = request.body;
      const block = body.block ?? false;

      const key = requireIdempotencyKey(request);
      const requestHash = requestFingerprint(request);

      const created = await request.data(async (ctx) =>
        once(
          ctx,
          { userId: user.id, key, requestHash, status: 201 },
          async () => {
            await enforceReportLimit(ctx, user.id);

            const { target, view } = await resolveReportTarget(
              ctx,
              conversationId,
              user.id,
              body.userId,
            );

            /**
             * RE-VALIDATED SERVER SIDE, EVERY TIME. The client's choice of
             * group is never trusted: without this a reporter could route a
             * spam report — and the reported user's private message text —
             * into an arbitrary group's admin area.
             *
             * NO GROUP IS THETA'S STAFF (OSO-1341), and only when there is no
             * shared group to choose: where the two share one, its admins
             * know the people and judge it, exactly as before.
             */
            const shared = (await dmsRepo.sharedGroupsFor(ctx, [target.id])).get(target.id) ?? [];
            const groupId = body.groupId ?? null;
            /**
             * "ULOVLIGT INDHOLD" IS THETA'S, WHATEVER GROUPS THE TWO SHARE
             * (OSO-1594): stored with its category and no group, so it is in
             * the staff queue and in no group's queue, count or notification
             * (`dm_reports_category_check` holds the two together). Naming a
             * group with it is refused, not ignored: the reporter was told it
             * goes to Theta.
             */
            const category = body.category ?? null;
            if (category != null && groupId != null) {
              throw new Problem("validationFailed", {
                message: t(conversationMessages).reportIllegalNoGroup,
              });
            }
            if (category === "other" && !(body.reason ?? "").trim()) {
              throw new Problem("validationFailed", {
                message: t(conversationMessages).reportIllegalOtherNeedsText,
              });
            }
            if (category == null && groupId == null && shared.length > 0) {
              throw new Problem("validationFailed", {
                message: t(conversationMessages).reportChooseGroup,
              });
            }
            if (groupId != null && !shared.some((g) => g.id === groupId)) {
              throw new Problem("forbidden", {
                message: t(conversationMessages).reportUnsharedGroup,
              });
            }

            // ONE PER ROUTE (OSO-1594): having reported somebody to a group's
            // admins does not stop reporting them to Theta as illegal, or the
            // other way round. The second on the same route is the 409.
            const filed = await dmsRepo.reportsFiled(ctx, conversationId, user.id, target.id);
            if (category != null ? filed.illegal : filed.plain) {
              throw new Problem("conflict", { message: t(conversationMessages).reportDuplicate });
            }

            const evidence = await dmsRepo.evidenceMessages(
              ctx,
              conversationId,
              target.id,
            );
            /**
             * THE FLOOD PRIMITIVE, CLOSED. The conversation is part of the
             * dedupe key and opening one is free, so "empty thread -> report"
             * could be looped. A real message request always contains a post
             * by the sender.
             */
            if (evidence.length === 0 && view.createdBy?.id === user.id) {
              throw new Problem("validationFailed", {
                message: t(conversationMessages).reportNoEvidence,
              });
            }

            // Read BEFORE the insert: a case the moderators already have open
            // is recorded but not fanned out a second time (quirk D8).
            const alreadyOpen = await producersRepo.openDmReportExists(ctx, {
              reporterId: user.id,
              reportedUserId: target.id,
              groupId,
            });

            const reportId = await dmsRepo.createReport(ctx, {
              conversationId,
              reportedUserId: target.id,
              reportedById: user.id,
              groupId,
              category,
              reason: (body.reason ?? "").trim().slice(0, MAX_REASON_LENGTH) || null,
              messagesSnapshot: evidence.map((m) => ({
                created_at: m.createdAt.toISOString(),
                text: htmlExcerpt(m.bodyHtml, SNAPSHOT_TEXT_LENGTH),
                // Each at most 1000 characters already (MAX_ALT_TEXT_LENGTH).
                pictures: m.pictures,
              })),
            });

            if (!alreadyOpen && groupId != null) {
              await notifyDmReport(ctx, {
                groupId,
                reportId,
                reporterId: user.id,
                reportedUserId: target.id,
              });
            }
            if (!alreadyOpen && groupId == null && category == null) {
              await notifyStaffDmReport(ctx, request.log, {
                reporterId: user.id,
                reportedUserId: target.id,
              });
            }

            if (block) {
              /**
               * THE USERS DOMAIN OWNS `dm_blocks` (ruling R3):
               * `usersRepo.putBlock` is its single writer, and this path calls
               * it rather than writing the table. The DECLINE that follows is
               * the same one `PUT /me/blocks/{userId}` performs — two paths to
               * one outcome must not leave different state — plus THIS
               * conversation, which may be a group thread that the 1:1 sweep
               * does not reach.
               */
              await usersRepo.putBlock(ctx, user.id, target.id);
              await severContactRequestNotificationsOnBlock(ctx, { blockerId: user.id, blockedId: target.id });
              for (const id of await usersRepo.listDirectConversationIdsWith(
                ctx,
                target.id,
              )) {
                await dmsRepo.setParticipantState(ctx, id, user.id, "declined");
              }
              // Not a group's chat (OSO-1017): it follows membership, and a
              // block does not take the whole group out of the inbox.
              if ((await dmsRepo.findConversationV1(ctx, conversationId))?.groupId == null) {
                await dmsRepo.setParticipantState(
                  ctx,
                  conversationId,
                  user.id,
                  "declined",
                );
              }
            }

            return { blocked: block, declined: block };
          },
        ),
      );

      // A block declines the conversations: they leave the badge (OSO-1442).
      if (created.result.declined && !created.replay) await syncBadge(user.id);
      return ok(created.result, created.replay ? { idempotentReplay: true } : {});
    },
  });
}

/* the helpers */

function requireUser(request: {
  optionalUser: () => { id: number } | null;
}): { id: number } {
  const user = request.optionalUser();
  if (!user) throw new Problem("unauthenticated");
  return user;
}

/**
 * THE 404 THAT IS THE WHOLE ACCESS MODEL FOR THIS DOMAIN.
 *
 * A conversation is readable by its live participants and by nobody else —
 * `viewerParticipation` is `conversationVisible` AND `state <> 'left'`. Every
 * read and every write in this file starts here, and a refusal is a
 * `notFound` whose body is byte-identical to a conversation that does not
 * exist (D7).
 *
 * PLATFORM STAFF ARE NOT EXEMPT, and that is the one place in the surface
 * where they are already excluded (routes/dms.ts:43-47): a 403 for an admin
 * would confirm which ids are conversations, which is precisely the fact the
 * 404 exists to withhold.
 */
/**
 * A 403 unless the viewer may write to every one of `people` — `messagingVerdict`
 * for each, as a 1:1 is decided (OSO-1576: a group conversation and the people
 * added to one, too). A 1:1's one recipient keeps the 1:1's own sentences;
 * otherwise everyone who refuses is named, in one refusal: a sentence per
 * reason, "must share a group" (`no_shared_group`: staff took this sender's
 * stranger messages away, a review account) first, then "takes messages only
 * from contacts and shared groups", then "only from contacts"
 * (`recipient_setting`'s two levels).
 *
 * NOT A BLOCK ORACLE. A block is never read here: whoever blocked the viewer is
 * seated `declined` in silence by the caller. `recipient_setting` is the
 * person's own public setting, which `GET /users/{id}/messaging` already
 * answers for anybody asking.
 *
 * One `loadRelationship` per person, in turn: there is no batched read of it,
 * and a conversation holds at most 99 others.
 */
async function refuseUnwritable(
  ctx: DataContext,
  people: { id: number; name: string | null }[],
  /** False for a 1:1's one recipient, whose sentence needs no name: the composer is theirs. */
  named = people.length > 1,
): Promise<void> {
  const refused: { person: { id: number; name: string | null }; reason: string | null; contactsOnly: boolean }[] = [];
  for (const person of people) {
    const rel = await loadRelationship(ctx, person.id);
    const verdict = messagingVerdict(rel);
    if (!verdict.canMessage) {
      refused.push({ person, reason: verdict.reason, contactsOnly: rel.subjectWhoCanMessage === "contacts" });
    }
  }
  if (refused.length === 0) return;
  const m = t(conversationMessages);
  const names = (rows: typeof refused) => rows.map((r) => displayName(r.person));
  const noShared = refused.filter((r) => r.reason !== "recipient_setting");
  const setting = refused.filter((r) => r.reason === "recipient_setting");
  // "Hvem kan skrive til dig" has two restricted levels (Kontakter R13).
  const middle = setting.filter((r) => !r.contactsOnly);
  if (!named) {
    throw new Problem("forbidden", {
      message:
        setting.length === 0 ? m.noSharedGroup : middle.length > 0 ? m.recipientSharedGroupsOnly : m.recipientContactsOnly,
    });
  }
  // Every refuser in one refusal, a sentence per reason, so nobody turns up only on the retry.
  const contactsOnly = setting.filter((r) => r.contactsOnly);
  const sentences = [
    noShared.length > 0 ? m.noSharedGroupWith(names(noShared)) : null,
    middle.length > 0 ? m.recipientsSharedGroupsOnly(names(middle)) : null,
    contactsOnly.length > 0 ? m.recipientsContactsOnly(names(contactsOnly)) : null,
  ].filter((s): s is string => s !== null);
  throw new Problem("forbidden", { message: sentences.join(". ") });
}

async function requireSeat(ctx: DataContext, conversationId: number) {
  const seat = await dmsRepo.viewerParticipation(ctx, conversationId);
  if (!seat) throw new Problem("notFound");
  return seat;
}

/**
 * `requireSeat`, OR A PREVIEW: a group's chat read by an active member of the
 * group who has not joined it (drizzle/0193). Only the READS a preview makes
 * call this — the conversation, its messages — and `join`, which a preview is
 * for; every write keeps `requireSeat`, and that is what keeps a previewer
 * from writing. Anybody else gets the same byte-identical 404.
 */
async function requireSeatOrPreview(
  ctx: DataContext,
  conversationId: number,
): Promise<{ seat: ViewerParticipation } | { preview: true }> {
  const seat = await dmsRepo.viewerParticipation(ctx, conversationId);
  if (seat) return { seat };
  if (await dmsRepo.canPreviewGroupChat(ctx, conversationId)) return { preview: true };
  throw new Problem("notFound");
}

/** A group's chat as its previewer sees it — see `requireSeatOrPreview`. */
async function previewOf(ctx: DataContext, conversationId: number, viewerId: number) {
  const view = await dmsRepo.findGroupChatPreviewV1(ctx, conversationId, viewerId);
  if (!view) throw new Problem("notFound");
  return serializeConversation(view, viewerId);
}

/**
 * A GROUP'S OWN CHAT IS TAKING PART IN THE GROUP (OSO-1105). A suspension does
 * not end the membership, so a suspended member keeps their seat (or may still
 * join and preview) and can read along; writing is what the suspension
 * withdraws (`can.reply` says so).
 */
async function refuseSuspendedInGroupChat(ctx: DataContext, conversationId: number) {
  const until = await dmsRepo.groupChatSuspendedUntil(ctx, conversationId);
  if (until) throw suspendedProblem(until);
}

async function readParticipation(
  ctx: DataContext,
  conversationId: number,
  viewerId: number,
) {
  const view = await dmsRepo.findConversationV1(ctx, conversationId);
  if (!view) throw new Problem("notFound");
  return serializeParticipation(view, viewerId);
}

/** `accept` and `decline` are one write with two labels. */
async function setState(
  request: {
    optionalUser: () => { id: number } | null;
    params: { id: number };
    data: <T>(fn: (ctx: DataContext) => Promise<T>) => Promise<T>;
  },
  state: "accepted" | "declined",
) {
  const user = requireUser(request);
  const conversationId = request.params.id;

  return request.data(async (ctx) => {
    await requireSeat(ctx, conversationId);
    await dmsRepo.setParticipantState(ctx, conversationId, user.id, state);
    const [item] = await assembleConversations(ctx, [conversationId], user.id);
    if (!item) throw new Problem("internalError");
    return item;
  });
}

/**
 * ATTACHMENTS ARE VERIFIED, NOT TRUSTED — §1.11.
 *
 * A DM attachment is the most sensitive upload class on the platform: it used
 * to be served from a content-addressed path with no check at all, so a photo
 * sent in a private conversation was readable by anyone who ever saw the URL.
 * Two conditions, and the refusal names the field:
 *
 *   OWNED  `uploads.user_id = viewer`, the same rule a post attachment gets.
 *   SCOPED `{"type":"conversation","id":<this conversation>}`. An upload minted
 *          for another conversation — or for a group's feed — cannot be
 *          published here, which is the entire point of declaring a scope at
 *          upload time. `legacy` rows pass (`scopeAdmits`): everything that
 *          predates the vocabulary would otherwise stop working.
 */
async function resolveAttachments(
  ctx: DataContext,
  conversationId: number,
  requested: readonly { uploadId: number; altText?: string | null | undefined }[],
): Promise<{ uploadId: number; kind: AttachmentKind; altText?: string | null }[]> {
  if (requested.length === 0) return [];

  const rows = await dmsRepo.findAttachableUploads(
    ctx,
    requested.map((a) => a.uploadId),
  );
  const byId = new Map(rows.map((r) => [r.id, r]));

  const bad = requested
    .map((a, index) => ({ a, index }))
    .filter(({ a }) => {
      const row = byId.get(a.uploadId);
      if (!row) return true;
      return !scopeAdmits(row, { scope: "conversation", target: conversationId });
    });

  if (bad.length > 0) {
    throw new Problem("attachmentNotOwned", {
      fields: bad.map(({ index }) => ({
        path: `attachments.${index}.uploadId`,
        code: "notOwned" as const,
        message: t(conversationMessages).attachmentNotHere,
      })),
    });
  }

  /**
   * THE KIND IS THE UPLOAD'S, NOT THE SENDER'S (OSO-437). This read
   * `a.kind ?? inferKind(...)`, and the DM composer does send a `kind` — one
   * of the tray's three (`image | video | file`), which has no `audio` in it,
   * so a voice memo was filed as a plain file and drawn as a chip instead of a
   * player. `attachmentKindFor` asks the row instead, the same way the post
   * write path does; see the header there.
   */
  return requested.map((a) => {
    const row = byId.get(a.uploadId);
    const kind = attachmentKindFor({
      extension: row?.extension ?? null,
      contentType: row?.contentType ?? null,
    });
    // Shaped here and only here (OSO-1339): a picture's or a video's, trimmed, blank as none.
    return { uploadId: a.uploadId, kind, ...(describable(kind) ? { altText: normalizeAltText(a.altText) } : {}) };
  });
}

/**
 * The user a report is about.
 *
 * Defaults to whoever a message request is FROM: the person who brought the
 * viewer in (`addedBy`, OSO-1630: the creator, or whoever added them later,
 * since any participant may add and the request is decided by the adder's
 * prior contact). Nobody when that account is gone: never the creator in
 * their place — the dialog opens with nothing selected in the 1:1 case. SOMEONE WHO
 * HAS LEFT IS STILL REPORTABLE (`isReportable` checks for a seat OR a written
 * message), otherwise a spammer escapes review by leaving.
 */
async function resolveReportTarget(
  ctx: DataContext,
  conversationId: number,
  viewerId: number,
  userId: number | null,
): Promise<{ target: UserRef; view: ConversationV1View }> {
  await requireSeat(ctx, conversationId);

  /**
   * READ ONCE. Both callers need the conversation as well as the target — the
   * default target is who brought the viewer in, and the evidence rule is
   * about who opened it — and `findConversationV1` is five statements. Reading it here and
   * handing it back is the difference between five and ten.
   */
  const view = await dmsRepo.findConversationV1(ctx, conversationId);
  if (!view) throw new Problem("notFound");

  let target: UserRef | null;
  if (userId != null) {
    target = await dmsRepo.findUserRefById(ctx, userId);
    if (!target) throw new Problem("notFound");
  } else {
    target = view.viewer.addedBy;
    if (!target || target.id === viewerId) {
      throw new Problem("validationFailed", { message: t(conversationMessages).reportNoTarget });
    }
  }

  if (target.id === viewerId) {
    throw new Problem("validationFailed", { message: t(conversationMessages).reportSelf });
  }
  if (!(await dmsRepo.isReportable(ctx, conversationId, target.id))) {
    throw new Problem("notFound");
  }
  return { target, view };
}
