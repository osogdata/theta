import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { dmsRepo, groupChatRepo } from "../../data/index.ts";
import type { GroupAccessRow } from "../../data/groups.ts";
import { defineRoute, groupExists, groupVisible } from "../../http/define-route.ts";
import { ok } from "../../http/envelope.ts";
import { requireGroupScope } from "../../http/group-scope.ts";
import { Problem } from "../../http/problems.ts";
import { t } from "../../lib/i18n.ts";
import groupMessages from "../../messages/groups.ts";
import { canAdminister } from "../../modules/groups/access.ts";
import { GroupChatSchema } from "../../schemas/group-chat.ts";

/**
 * A GROUP'S OWN CHAT — OSO-1016. One conversation per group, its seats those
 * of the group's active members who joined it (opt-in since drizzle/0193).
 * Any group's admin turns it on from the Gruppechat page, and may delete it
 * again there (OSO-1693). Seeding it from Messenger is an experiment of its own (experiments/messenger-import).
 *
 * AN ADMIN WHO IS A MEMBER. An inherited parent-group admin administers the
 * group without a membership, so without a seat in the chat they would create
 * or delete.
 */
function canCreate(access: GroupAccessRow): boolean {
  return canAdminister(access) && access.status === "active";
}

const RefParams = z.object({ ref: z.string().min(1).meta({ description: "Group id or slug" }) });
/** `?count=true`: the delete's warning asks for the count, and only it; the Chat tab's read stays one lookup. */
const ChatQuery = z.object({ count: z.enum(["true", "false"]).optional() });

export async function groupChatRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "GET",
    url: "/groups/:ref/chat",
    visibility: groupVisible,
    summary: "Gruppens egen chat.",
    description:
      "The chat's conversation id when it exists and the viewer is an active " +
      "member of the group — seated or not: a member without a seat previews " +
      "it, read-only, and joins with `POST /conversations/{id}/join`. `joined` " +
      "says whether the viewer has a seat. Anybody else, a public group's " +
      "outsiders included, gets `conversationId: null`. And whether the " +
      "viewer may turn it on, and with `?count=true`, for an admin who may " +
      "delete it, how many messages it holds.",
    schema: { params: RefParams, querystring: ChatQuery },
    response: { data: GroupChatSchema },
    handler: async (request) => {
      const { access } = requireGroupScope(request);
      const admin = request.optionalUser() != null && canCreate(access);
      const count = (request.query as z.infer<typeof ChatQuery>).count === "true";
      return ok(
        await request.data(async (ctx) => {
          // Readable by its seats and, through 0193's preview policy, by the
          // group's active members: the conversation id is theirs to know.
          const chat = await groupChatRepo.groupChatFor(ctx, access.groupId);
          const joined = chat != null && (await dmsRepo.viewerParticipation(ctx, chat.id)) != null;
          return {
            conversationId: chat?.id ?? null,
            joined,
            // Admins only, and only when asked: a member has no use for it.
            messageCount: count && admin && chat ? await groupChatRepo.liveMessageCount(ctx, chat.id) : null,
            can: { create: admin && chat == null },
          };
        }),
      );
    },
  });

  defineRoute(app, {
    method: "PUT",
    url: "/groups/:ref/chat",
    visibility: groupExists,
    summary: "Slå gruppens chat til.",
    description:
      "Group admins who are members. Seats the admin who turned it on, and " +
      "no other person (the group's bot, if it has one, is seated too: it " +
      "cannot join by itself): the group's other active members preview it and join " +
      "when they want to (`POST /conversations/{id}/join`), and a membership " +
      "that ends takes its seat. Idempotent — a second call answers the chat " +
      "that exists. `DELETE` deletes it again.",
    schema: { params: RefParams },
    response: { data: GroupChatSchema },
    handler: async (request) => {
      if (!request.optionalUser()) throw new Problem("unauthenticated");
      const { access } = requireGroupScope(request);
      if (!canCreate(access)) {
        throw new Problem("forbidden", { message: t(groupMessages).onlyAdminsGroupChat });
      }
      return ok(
        await request.data(async (ctx) => {
          const conversationId = await groupChatRepo.createGroupChat(ctx, access.groupId);
          // The creator is seated by the creation; a second call by another
          // admin finds the chat as it is, and their seat, or none.
          const joined = (await dmsRepo.viewerParticipation(ctx, conversationId)) != null;
          return { conversationId, joined, messageCount: null, can: { create: false } };
        }),
      );
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/groups/:ref/chat",
    visibility: groupExists,
    summary: "Slet gruppens chat.",
    description:
      "Group admins who are members (OSO-1693). Deletes the chat and every " +
      "message in it for every member; it can be turned on again as a new, " +
      "empty chat. Reports from it are kept. `409` while a call in it is " +
      "ringing or running. " +
      "Idempotent — with no chat it answers the same.",
    schema: { params: RefParams },
    response: { data: GroupChatSchema },
    handler: async (request) => {
      if (!request.optionalUser()) throw new Problem("unauthenticated");
      const { access } = requireGroupScope(request);
      if (!canCreate(access)) {
        throw new Problem("forbidden", { message: t(groupMessages).onlyAdminsDeleteGroupChat });
      }
      const outcome = await request.data((ctx) => groupChatRepo.deleteGroupChat(ctx, access.groupId));
      if (outcome === "in_call") {
        throw new Problem("conflict", { message: t(groupMessages).groupChatInCall });
      }
      return ok({ conversationId: null, joined: false, messageCount: null, can: { create: true } });
    },
  });
}
