import { and, count, eq, isNull, sql } from "drizzle-orm";
import { conversationParticipants, conversations, messages } from "../db/schema/index.ts";
import type { DataContext } from "./context.ts";
import { markDmNotificationsRead } from "./dms.ts";

/**
 * A GROUP'S OWN CHAT (OSO-1016): one conversation per group,
 * `conversations.group_id`. Any group's admin turns it on, and may delete it
 * again (OSO-1693, drizzle/0175). Since drizzle/0193 its seats are opt-in:
 * creating it seats its creator and the group's active bots, an active member
 * joins with `joinGroupChat` (and leaves with `leaveGroupChat`; without a seat
 * they preview it), and the seat trigger on `memberships` removes a seat when
 * the membership ends and seats only a bot when its membership becomes active.
 */

/**
 * The group's chat, if the viewer may read it: they have a seat in it
 * (`conversations_select`), or they are an active member of the group and
 * preview it (`conversations_group_chat_preview`, drizzle/0193). Anybody else
 * — a public group's outsiders included — gets `null`, the same answer as
 * "there is no chat", which is all a non-member may learn.
 */
export async function groupChatFor(
  ctx: DataContext,
  groupId: number,
): Promise<{ id: number } | null> {
  const [row] = await ctx.tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(eq(conversations.groupId, groupId))
    .limit(1);
  return row ?? null;
}

/** Create the chat and seat its creator — `app_create_group_chat` (0193). Idempotent. */
export async function createGroupChat(ctx: DataContext, groupId: number): Promise<number> {
  const rows = await ctx.tx.execute(sql`SELECT app_create_group_chat(${groupId}) AS id`);
  return Number((rows as unknown as { id: string | number }[])[0]!.id);
}

/**
 * The messages a delete would take with it, deleted ones left out: what the
 * admin page's warning counts. Not `conversations.message_count`, which is the
 * `seq` counter and never goes down.
 */
export async function liveMessageCount(ctx: DataContext, conversationId: number): Promise<number> {
  const [row] = await ctx.tx
    .select({ n: count() })
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), isNull(messages.deletedAt)));
  return row?.n ?? 0;
}

type DeleteOutcome = "deleted" | "none" | "in_call";

/** Delete the chat — `app_delete_group_chat` (0175). Refused while a call in it runs. */
export async function deleteGroupChat(ctx: DataContext, groupId: number): Promise<DeleteOutcome> {
  const rows = await ctx.tx.execute(sql`SELECT app_delete_group_chat(${groupId}) AS outcome`);
  return (rows as unknown as { outcome: DeleteOutcome }[])[0]!.outcome;
}

/**
 * The viewer joins the group's chat — `app_join_group_chat` (0193): seated
 * accepted, unmuted and caught up. Idempotent. Refused (42501) unless they are
 * an active member of the chat's group.
 */
export async function joinGroupChat(ctx: DataContext, conversationId: number): Promise<void> {
  await ctx.tx.execute(sql`SELECT app_join_group_chat(${conversationId})`);
}

/**
 * The viewer leaves the group's chat: their seat is DELETED (drizzle/0193),
 * not set `left` — leaving takes them out of the chat entirely, and a join
 * afterwards starts a fresh seat (`app_join_group_chat` also makes over a
 * legacy `left` row, but nothing should write one).
 * `conversation_participants_delete` admits the viewer's own row. The caller
 * has checked the seat and that this is a group's chat.
 *
 * Leaving is dismissing, as `setParticipantState(…, "left")` is for any other
 * thread: the chat's unread message notifications are marked read, or the
 * hour's e-mail (`runEmailJob`) would still mail them about a chat they just
 * left.
 */
export async function leaveGroupChat(ctx: DataContext, conversationId: number): Promise<void> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return;
  await ctx.tx
    .delete(conversationParticipants)
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, viewer),
      ),
    );
  await markDmNotificationsRead(ctx, conversationId, viewer);
}
