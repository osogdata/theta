import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { DataContext } from "../../data/context.ts";
import { botTracesRepo, dmsRepo, notificationsRepo } from "../../data/index.ts";
import type { MessageRef } from "../../data/dms.ts";
import {
  cursorFingerprint,
  decodeCursor,
  limitOf,
  pageInfo,
  paginationFields,
} from "../../http/cursor.ts";
import { AUTHENTICATED, defineRoute } from "../../http/define-route.ts";
import { ok, okPage } from "../../http/envelope.ts";
import { Problem } from "../../http/problems.ts";
import {
  containsColon,
  isCustomShortcode,
  MAX_EMOJI_LENGTH,
  isBlankEmoji,
} from "../../modules/reactions/emoji.ts";
import { assembleMessages } from "../../modules/dms/assemble.ts";
import { serializeMessageReactions } from "../../modules/dms/serialize.ts";
import { renderMessageBody } from "../../modules/dms/write.ts";
import { serializeBotTrace } from "../../modules/llm-bot/serialize.ts";
import { legacyMediaIds, relocateEmojiUrl } from "../../modules/media/relocate.ts";
import { notifyMessageReaction } from "../../modules/notifications/producers.ts";
import { publicTierSet } from "../../modules/media/tier.ts";
import { userSummary } from "../../modules/users/serialize.ts";
import { GroupBotTraceSchema } from "../../schemas/bots.ts";
import {
  MessageReactionsSchema,
  MessageSchema,
  UpdateMessageBodySchema,
} from "../../schemas/dms.ts";
import { ReactorSchema } from "../../schemas/posts.ts";
import { t } from "../../lib/i18n.ts";
import conversationMessages from "../../messages/conversations.ts";
import sharedMessages from "../../messages/shared.ts";
import { suspendedProblem } from "../../modules/groups/suspension.ts";

/**
 * ONE MESSAGE, ADDRESSED BY ITS OWN ID — its edit, its deletion, its reactions
 *
 * WHY THE DELETE AND THE EDIT LIVE HERE AND NOT UNDER
 * `/conversations/{c}/messages`. The
 * conversation is derivable from the message (`findMessageForViewer` resolves
 * it under `conversationReadable`), so a conversation id in the path would be
 * an id the client can get wrong and the server would have to reconcile —
 * D10b, and the same argument that moved the reaction routes here. Sending is
 * a write to the CONVERSATION and stays on it; deleting and rewriting are
 * writes to the message.
 *
 * MESSAGE REACTIONS — spec §2.10 #88 / #89
 *
 * THE CONVERSATION ID LEAVES THE URL, and it has to. Cardinality is N — one
 * user may stand several different emoji on one message
 * (`message_reactions_unique` is on `(message, user, emoji)`) — so D10b makes
 * the reaction a resource KEYED BY EMOJI at a fixed address, and
 * `/conversations/{c}/messages/{m}/reactions/{e}` would carry an id the server
 * can derive and the client can get wrong. The message id alone resolves the
 * conversation, under `conversationReadable`, in
 * `dmsRepo.findMessageForViewer`.
 *
 * PUT IS AN UPSERT, NOT A TOGGLE, AND THAT IS A CORRECTNESS FIX. The legacy
 * `toggleReaction` DELETEs the row and reports "removed" when it existed. A
 * PUT is idempotent by definition and a phone retrying one it never saw the
 * answer to would, under a toggle, silently REMOVE the reaction it asked for.
 * `setMessageReaction` is an `INSERT … ON CONFLICT DO NOTHING`.
 *
 * DELETE WITH NOTHING TO REMOVE IS A 200 (QR8, the same rule post reactions
 * get): the toggle in the UI fires on every second tap, and a 404 for a no-op
 * is a hard error for having done nothing.
 *
 * A CUSTOM SHORTCODE IS RE-RESOLVED SERVER SIDE, every time, against the
 * groups the viewer AND at least one other seated participant are both active
 * members of. The client's claim that a shortcode belongs to a shared group is
 * never trusted — that is `resolveCustomEmojiUrl`, and the refusal is a 422.
 *
 * THE REACTOR LIST IS THE SAME `Reactor` SHAPE AS POST REACTIONS (§2.10 #89),
 * imported from src/schemas/posts.ts rather than redeclared. That is what
 * halves `next-app/lib/reactions.ts`'s two-surface adapter (§5.2): the legacy
 * DM endpoint emitted `post_id` for a message id and a bare
 * `{username, name}`, so a client had two shapes for one concept.
 *
 * AND IT IS A CURSOR PAGE, NOT A FROZEN ARRAY — ruling D-B. This route first
 * shipped as `data: Reactor[]`, matching `GET /posts/{id}/reactions`, on the
 * argument that one client renderer should serve both surfaces. The ruling
 * corrects the SIBLING instead: D4 is "one cursor scheme on every collection,
 * no exceptions" and says so about twelve-row lists specifically, because
 * paging is the one thing that cannot be retrofitted once clients read the
 * bare array. Two answers in one surface is worse than either, so both become
 * pages. The reactor list on one message is bounded by its participants today
 * and that is exactly the assumption a cursor costs nothing to stop making.
 */

const MessageIdParams = z.object({
  id: z.coerce.number().int().positive(),
});

const ReactorQuery = z.strictObject({ ...paginationFields });

const ReactionParams = MessageIdParams.extend({
  /**
   * A UNICODE EMOJI OR A BARE SHORTCODE, IN A PATH SEGMENT.
   *
   * It arrives percent-encoded and Fastify decodes it, so a ZWJ family
   * sequence and a skin-tone modifier round-trip byte-identically — which
   * they must, or a `DELETE` would not find the row its `PUT` created. Pinned
   * by test.
   *
   * A `:shortcode:` reaches the wire WITHOUT its colons
   * (`CUSTOM_SHORTCODE_RE` is `/^[a-z0-9_-]{2,50}$/`), which is easy to get
   * wrong from the client side and is stated here because the path segment is
   * the only place the contract can say it. `PUT` refuses the colon form with
   * a 422 (OSO-485); `DELETE` does not, so a row stored before that landed is
   * still removable by the spelling it was created with.
   */
  emoji: z.string().min(1).max(MAX_EMOJI_LENGTH),
});

export async function messageRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "DELETE",
    url: "/messages/:id",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Slet din egen besked.",
    description:
      "THE SENDER'S, AND NOBODY ELSE'S — a conversation has no moderators and " +
      "platform staff are not participants, so there is no second arm the way " +
      "`DELETE /posts/{id}` has one. Soft: the row stays, because `seq` is the " +
      "conversation's ordering and every seat's read marker is a position in " +
      "it — but its text, its attachments and the excerpt in the recipients' " +
      "notifications are erased in the same transaction (OSO-696). " +
      "`can.delete` is the same predicate, published.\n\n" +
      "IT IS ALSO THE ONLY WAY OUT OF A MESSAGE A FAILED TRANSCODE IS HOLDING " +
      "BACK (OSO-490 §4, OSO-564). Such a message is never delivered, and " +
      "`PATCH /messages/{id}` refuses it with a 409 (OSO-607) because " +
      "rewriting the text would not release it — while its `media_failed` " +
      "notification points its own sender at it. So an UNPUBLISHED message is " +
      "deletable by its author like any other, and is a 404 for everybody " +
      "else: it is not a row they may read, and a 403 would say it is there.",
    schema: { params: MessageIdParams },
    response: { noContent: true },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");

      await request.data(async (ctx) => {
        const message = await dmsRepo.findMessageForViewer(ctx, request.params.id);
        /**
         * The same collapsed 404 `requireReactableMessage` answers with, and
         * for the same reason: message ids are one sequence across every
         * conversation on the platform, so telling "not yours" apart from "not
         * here" would be an oracle over all of them. A SYSTEM line is in it —
         * nobody wrote it, so nobody may withdraw it — and so is a message
         * that is already deleted, which keeps a replayed DELETE from being a
         * way to ask whether the first one landed.
         */
        if (!message || message.kind !== "regular" || message.deletedAt != null) {
          throw new Problem("notFound");
        }
        if (message.authorId !== user.id) {
          /**
           * §1.5's 403 is for a subject the caller may READ, and a held-back
           * message is not one: it is in nobody's thread but its author's
           * until it publishes. Answering 403 here would tell the recipient
           * that a message they have never been shown exists.
           */
          if (message.publishedAt == null) throw new Problem("notFound");
          throw new Problem("forbidden", {
            message: t(conversationMessages).deleteOwnOnly,
          });
        }
        await dmsRepo.softDeleteMessage(ctx, message.id);
      });
    },
  });

  defineRoute(app, {
    method: "PATCH",
    url: "/messages/:id",
    visibility: AUTHENTICATED,
    summary: "Ret din egen besked.",
    description:
      "THE SENDER'S OWN WORDS, AND NOTHING ELSE (OSO-607). Author only — " +
      "editing another person's message is not a right anybody has here, and " +
      "a conversation has no moderators to give it to. `bodyMarkdown` " +
      "replaces the text; mentions and `:shortcode:` emoji are re-resolved " +
      "the way the send path resolves them, and `editedAt` is stamped so the " +
      "client can render \"redigeret\".\n\n" +
      "ATTACHMENTS AND `replyToMessageId` ARE NOT EDITABLE. The file on a " +
      "message is what was actually sent, and the message this one answered " +
      "does not change because the wording did.\n\n" +
      "A MESSAGE A TRANSCODE IS STILL HOLDING BACK IS A `409`, not a 200: it " +
      "is in nobody's thread but its author's, and rewriting the text would " +
      "not release it. `DELETE /messages/{id}` remains the whole recovery " +
      "story for that state (OSO-490 §4, OSO-564), and `can.edit` says so.\n\n" +
      "The refusals are `DELETE`'s, for `DELETE`'s reasons: a system line, an " +
      "already-deleted row, a message in a conversation the caller has no " +
      "seat in and an unknown id all collapse into one `404`, because message " +
      "ids are one sequence across every conversation on the platform.",
    schema: { params: MessageIdParams, body: UpdateMessageBodySchema },
    response: { data: MessageSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const messageId = request.params.id;
      const raw = request.body.bodyMarkdown.trim();

      return ok(
        await request.data(async (ctx) => {
          const message = await dmsRepo.findMessageForViewer(ctx, messageId);
          if (!message || message.kind !== "regular" || message.deletedAt != null) {
            throw new Problem("notFound");
          }
          if (message.authorId !== user.id) {
            // §1.5's 403 is for a subject the caller may READ; a held-back
            // message is not one. Same split as `DELETE`.
            if (message.publishedAt == null) throw new Problem("notFound");
            throw new Problem("forbidden", {
              message: t(conversationMessages).editOwnOnly,
            });
          }
          if (message.publishedAt == null) {
            throw new Problem("conflict", {
              message: t(conversationMessages).notSentYet,
            });
          }
          const suspendedUntil = await dmsRepo.groupChatSuspendedUntil(ctx, message.conversationId);
          if (suspendedUntil) throw suspendedProblem(suspendedUntil);

          /**
           * A MESSAGE WITH NO WORDS IS STILL A MESSAGE IF IT CARRIES A FILE —
           * the same rule the send path applies, read off the attachments this
           * message already has rather than off a list the caller sent, because
           * this route cannot change them.
           */
          if (raw === "") {
            const attachments = await dmsRepo.messageAttachmentsFor(ctx, [messageId]);
            if ((attachments.get(messageId) ?? []).length === 0) {
              throw new Problem("bodyEmpty", { message: t(conversationMessages).noBody });
            }
          }

          const rendered = await renderMessageBody(
            ctx,
            raw,
            await dmsRepo.otherParticipantIds(ctx, message.conversationId),
          );
          await dmsRepo.updateMessageBody(ctx, message, rendered);

          const page = await dmsRepo.messagesRange(ctx, message.conversationId, {
            limit: 1,
            after: messageId - 1,
          });
          const [item] = await assembleMessages(ctx, page, user.id);
          if (!item || item.id !== messageId) throw new Problem("internalError");
          return item;
        }),
      );
    },
  });

  defineRoute(app, {
    method: "PUT",
    url: "/messages/:id/reactions/:emoji",
    visibility: AUTHENTICATED,
    summary: "Reagér på en besked.",
    description:
      "Keyed by emoji in the path (D10b), because a DM reaction is N per user " +
      "— unlike a post reaction, which is a singleton. IDEMPOTENT: an upsert, " +
      "never a toggle, so a retried request cannot remove the reaction it " +
      "asked for. The answer is the complete, authoritative pill list for the " +
      "message — splice it, do not recompute it.",
    schema: { params: ReactionParams },
    response: { data: MessageReactionsSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const emoji = request.params.emoji.trim();
      if (isBlankEmoji(emoji)) {
        throw new Problem("validationFailed", { message: t(sharedMessages).chooseEmoji });
      }
      if (containsColon(emoji)) {
        throw new Problem("validationFailed", { message: t(sharedMessages).emojiNoColons });
      }

      return ok(
        await request.data(async (ctx) => {
          const message = await requireReactableMessage(ctx, request.params.id);
          const suspendedUntil = await dmsRepo.groupChatSuspendedUntil(ctx, message.conversationId);
          if (suspendedUntil) throw suspendedProblem(suspendedUntil);

          /**
           * NEVER TRUST THE CLIENT'S CLAIM that a shortcode belongs to a group
           * the participants share. `resolveCustomEmojiUrl` looks it up
           * against the groups the viewer AND another SEATED participant are
           * both active members of, and answers null otherwise.
           */
          let customUrl: string | null = null;
          if (isCustomShortcode(emoji)) {
            customUrl = await dmsRepo.resolveCustomEmojiUrl(
              ctx,
              message.conversationId,
              emoji,
            );
            if (customUrl == null) {
              throw new Problem("validationFailed", {
                message: t(conversationMessages).emojiNotShared,
              });
            }
          }

          const { added } = await dmsRepo.setMessageReaction(
            ctx,
            message.id,
            user.id,
            emoji,
            customUrl,
          );

          /**
           * The sender is told — OSO-550. "When a user reacts to a DM i sent, i
           * should get a notification." A reaction is not a message: it does
           * not count towards `unreadCount` (`kind = 'regular'` only), so
           * before OSO-550 it was visible only to somebody already looking at
           * the thread.
           *
           * SO THE CONVERSATION SIGNALS IT, NOT THE BELL — the reason is
           * written down once, at `signalConversationActivity` (`data/dms.ts`).
           * The author's seat is marked, the inbox row draws it, and opening
           * the conversation clears it through the read marker that was
           * already there.
           *
           * ONLY THE AUTHOR'S SEAT — a reaction is about one message, and the
           * rest of the room has no stake in it. `null` (an account that has
           * since been deleted) narrows the audience to nobody, and reacting
           * to your OWN message signals nothing: the actor is subtracted
           * centrally, the way `notify()` does.
           *
           * `PUT` ONLY, AND ONLY WHEN A ROW WAS ACTUALLY WRITTEN. This route
           * is an idempotent upsert precisely so a phone retrying a request it
           * never saw the answer to cannot change anything; `added` is what
           * keeps that promise here too, so a retry — or a second tap on a
           * pill you already stood — cannot re-raise a signal the author has
           * since cleared. Withdrawing a reaction is not an event the author
           * needs chasing about either, and the DELETE below raises nothing.
           *
           * AND A PUSH, LIKE A NEW MESSAGE — OSO-847. `notify()` drops the
           * reactor's own reaction. And the thread moves up, like a new
           * message, so the badge it raises points at something (OSO-908).
           */
          if (added) {
            await dmsRepo.signalConversationActivity(
              ctx,
              message.conversationId,
              user.id,
              {
                onlyUserIds: message.authorId == null ? [] : [message.authorId],
                bumpsThread: true,
              },
            );
            if (message.authorId != null) {
              await notifyMessageReaction(ctx, {
                conversationId: message.conversationId,
                messageId: message.id,
                authorId: message.authorId,
                reactorId: user.id,
                emoji,
              });
            }
          }

          const totals = await dmsRepo.reactionTotalsFor(ctx, message.id);
          /**
           * `custom_emoji_url` is a STORED `/theta/media/<id>` string, so the
           * summary rebuilds it on the v1 builder rather than echoing a prefix
           * §2.14 deletes. One batched tier statement, and usually zero —
           * `publicTierSet` sits behind the per-id memo.
           */
          return {
            messageId: message.id,
            reactions: serializeMessageReactions(
              totals,
              await publicTierSet(ctx, legacyMediaIds(totals.map((t) => t.url))),
            ),
          };
        }),
      );
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/messages/:id/reactions/:emoji",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Fjern én af dine reaktioner på en besked.",
    description:
      "200 with the authoritative summary EVEN WHEN THERE WAS NOTHING TO " +
      "REMOVE — the same rule QR8 gives post reactions, because the toggle " +
      "fires on every second tap and a 404 for a no-op is a hard error for " +
      "having done nothing. Not a 204: the client needs the recomputed pills.",
    schema: { params: ReactionParams },
    response: { data: MessageReactionsSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");

      return ok(
        await request.data(async (ctx) => {
          const message = await requireReactableMessage(ctx, request.params.id);
          const emoji = request.params.emoji.trim();
          await dmsRepo.deleteMessageReaction(ctx, message.id, user.id, emoji);
          // OSO-1470: the author's row for this emoji goes with it, so an
          // undo inside the push hold is never pushed.
          if (message.authorId != null) {
            await notificationsRepo.withdrawMessageReactionNotification(ctx, {
              userId: message.authorId,
              messageId: message.id,
              emoji,
            });
          }
          const totals = await dmsRepo.reactionTotalsFor(ctx, message.id);
          /**
           * The same rebuild on the v1 builder as the PUT above: a stored
           * `/theta/media/<id>` string, one batched `publicTierSet`, a prefix
           * §2.14 deletes.
           */
          return {
            messageId: message.id,
            reactions: serializeMessageReactions(
              totals,
              await publicTierSet(ctx, legacyMediaIds(totals.map((t) => t.url))),
            ),
          };
        }),
      );
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/messages/:id/reactions",
    visibility: AUTHENTICATED,
    summary: "Hvem har reageret på beskeden, og med hvad.",
    description:
      "THE SAME `Reactor` SHAPE AS `GET /posts/{id}/reactions` (§2.10 #89), " +
      "so a client has one renderer for both surfaces. Ordered by " +
      "`(createdAt, id)` (QR7) — the legacy query ordered by `created_at` " +
      "alone, so two reactions written in one transaction had no defined " +
      "order and the sheet reshuffled between polls. `post_id` for a message " +
      "id is gone, and so is the bare `{username, name}`: every person is a " +
      "`UserSummary` with an avatar (ruling O-21). CURSOR-PAGED like every " +
      "other collection in the surface (D4, ruling D-B): it is a short list " +
      "today, and paging is the one thing that cannot be added after clients " +
      "have read the bare array.",
    schema: { params: MessageIdParams, querystring: ReactorQuery },
    response: { collection: ReactorSchema },
    handler: async (request) => {
      const limit = limitOf(request.query);
      const fingerprint = cursorFingerprint(
        "messageReactors",
        request.params.id,
        request.viewer.id ?? 0,
      );
      const after = request.query.cursor
        ? decodeCursor(request.query.cursor, fingerprint)
        : null;

      const page = await request.data(async (ctx) => {
        const message = await requireReactableMessage(ctx, request.params.id);
        const result = await dmsRepo.listReactorsPage(ctx, message.id, {
          limit,
          after,
        });
        /**
         * The tier for the custom-emoji images this PAGE names, in one
         * statement. `customEmojiUrl` is a stored `/theta/media/<id>` string,
         * relocated onto the signed v1 builder below — the prefix §2.14
         * deletes must not reach the wire, and a private group's emoji is
         * protected tier like any other of its content.
         */
        const publicUploads = await publicTierSet(
          ctx,
          legacyMediaIds(result.rows.map((r) => r.customEmojiUrl)),
        );
        return { ...result, publicUploads };
      });

      return okPage(
        page.rows.map((row) => ({
          // The ONE builder (ruling O-21) — never a hand-rolled stanza.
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
        pageInfo({
          limit,
          hasMore: page.hasMore,
          fingerprint,
          last: page.last,
        }),
      );
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/messages/:id/bot/trace",
    visibility: AUTHENTICATED,
    summary: "Hvordan botten nåede frem til dette svar.",
    description:
      "THE SAME `GroupBotTrace` SHAPE AS `GET /posts/{id}/bot/trace` and " +
      "`GET /groups/{ref}/bot/traces`, so a client has one renderer for all " +
      "three surfaces — the rule `Reactor` is already held to across posts " +
      "and messages. Readable by anyone who can read the message itself, " +
      "deliberately, system prompt included (OSO-677): a participant who " +
      "can read what the bot answered in the conversation can read how it " +
      "got there, and what it was told to be. 404 when the message has no " +
      "transcript — a message no bot wrote, or a bot reply from before " +
      "traces named their reply — and the same 404 as an unreadable one, " +
      "for the reason `requireReactableMessage` below spells out.",
    schema: { params: MessageIdParams },
    response: { data: GroupBotTraceSchema },
    handler: async (request) => {
      const trace = await request.data(async (ctx) => {
        // The MESSAGE'S OWN access rule decides this, via the same helper the
        // reaction routes use. Note what that means for a bot's DM trace: the
        // gate is conversation participation, NOT membership of the group the
        // bot belongs to, because the message is in the conversation. RLS
        // underneath still requires group-content visibility, so a
        // participant who has since lost that sees the 404 too.
        const message = await requireReactableMessage(ctx, request.params.id);
        return botTracesRepo.findBotTraceForMessage(ctx, message.id);
      });
      if (!trace) throw new Problem("notFound");
      return ok(serializeBotTrace(trace));
    },
  });
}

/**
 * ONE ADDRESSABLE MESSAGE, or a 404 identical to one that does not exist.
 *
 * Four refusals collapse into that single answer, on purpose:
 *
 *   the message does not exist;
 *   the viewer is not a live participant of its conversation
 *     (`conversationReadable` — a participant who LEFT is refused, quirk D11);
 *   the message is a SYSTEM line or has been deleted, neither of which is a
 *     thing a person can react to;
 *   the message is still HELD BACK by a transcode (`publishedAt` NULL,
 *     OSO-490 §4 / OSO-579). The lookup is gated on the seat, not on
 *     `publishedSql`, so an unpublished message is FOUND by every participant
 *     — but it has been delivered to nobody, and a message that has not been
 *     sent yet is not one anybody may react to, its own author included.
 *
 * Distinguishing them would tell a caller which message ids exist, and message
 * ids are drawn from one sequence across every conversation on the platform —
 * so a 403 here would be an oracle over every private conversation there is.
 * That is why the held-back case is a 404 and not a 403 as well: answering
 * "you may not react to that yet" tells a recipient that a message they have
 * never been shown exists. `DELETE /messages/{id}` is the one route that
 * separates the two, and only for the AUTHOR, who is the message's sole
 * audience until it publishes (OSO-564).
 *
 * This is the same reason a non-participant reading a conversation gets 404
 * and platform staff are not exempt.
 */
async function requireReactableMessage(
  ctx: DataContext,
  messageId: number,
): Promise<MessageRef> {
  const message = await dmsRepo.findMessageForViewer(ctx, messageId);
  if (
    !message ||
    message.kind !== "regular" ||
    message.deletedAt != null ||
    message.publishedAt == null
  ) {
    throw new Problem("notFound");
  }
  return message;
}
