import { and, eq, isNull, sql } from "drizzle-orm";
import { conversationInviteLinks } from "../db/schema/index.ts";
import { openSealedName } from "../modules/dms/sealed.ts";
import type { DataContext } from "./context.ts";
import { MAX_PARTICIPANTS } from "./dms.ts";

/**
 * A GROUP CONVERSATION'S INVITE LINK (OSO-1713) — `authRepo`'s open group
 * link, for a conversation.
 *
 * TWO KINDS OF READER, AND THEY NEVER SHARE A QUERY:
 *
 *  · THE PARTICIPANTS, who show, make and revoke the link. They read and
 *    write the table, and RLS (`conversation_invite_links_all`, drizzle/0179)
 *    admits an accepted seat and nobody else.
 *  · WHOEVER HOLDS THE TOKEN, who may be anonymous or signed in as anybody.
 *    They never touch the table: `resolveByTokenHash` and `joinThroughLink`
 *    go through the SECURITY DEFINER functions, where every rule that makes
 *    a link dead lives.
 */

export interface ConversationInviteLinkRow {
  id: number;
  conversationId: number;
  createdById: number | null;
  createdAt: Date;
  joinCount: number;
  /** The key id its stored hash was made with, for `liveLinkToken`. Never serialized. */
  tokenKeyId: string;
}

/**
 * The conversation's live link, or null. LIVE IS "RESOLVES": not revoked, AND
 * its creator still has the standing it carries
 * (`app_conversation_invite_link_standing`). A link whose creator left is
 * dead for everybody holding it, so the sheet must not go on showing it;
 * `createLink` replaces it. No token and no hash in the shape (A9).
 */
export async function findLiveLink(
  ctx: DataContext,
  conversationId: number,
): Promise<ConversationInviteLinkRow | null> {
  const rows = await ctx.tx
    .select({
      id: conversationInviteLinks.id,
      conversationId: conversationInviteLinks.conversationId,
      createdById: conversationInviteLinks.createdById,
      createdAt: conversationInviteLinks.createdAt,
      // The outer column spelled out: see `findLiveGroupInviteLink`.
      joinCount: sql<number>`(
        SELECT count(*) FROM conversation_invite_link_joins j
         WHERE j.link_id = conversation_invite_links.id
      )`.mapWith(Number),
      tokenKeyId: sql<string>`split_part(${conversationInviteLinks.tokenHash}, '.', 1)`,
    })
    .from(conversationInviteLinks)
    .where(
      and(
        eq(conversationInviteLinks.conversationId, conversationId),
        isNull(conversationInviteLinks.revokedAt),
        sql`app_conversation_invite_link_standing(${conversationInviteLinks.conversationId}, ${conversationInviteLinks.createdById})`,
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/** The stored hash, only for `liveLinkToken` to check a re-derived token against. */
export async function linkTokenHash(ctx: DataContext, linkId: number): Promise<string | null> {
  const rows = await ctx.tx
    .select({ tokenHash: conversationInviteLinks.tokenHash })
    .from(conversationInviteLinks)
    .where(eq(conversationInviteLinks.id, linkId))
    .limit(1);
  return rows[0]?.tokenHash ?? null;
}

/**
 * Insert the row, so the id exists to derive the token from (the two
 * statements `createGroupInviteLink` does). The caller holds the
 * conversation's lock and has revoked what was there, so
 * `conversation_invite_links_one_live_idx` has nothing to refuse.
 */
export async function createLink(
  ctx: DataContext,
  input: { conversationId: number; createdById: number; placeholderHash: string },
): Promise<number> {
  const rows = await ctx.tx
    .insert(conversationInviteLinks)
    .values({
      conversationId: input.conversationId,
      createdById: input.createdById,
      tokenHash: input.placeholderHash,
    })
    .returning({ id: conversationInviteLinks.id });
  return rows[0]!.id;
}

export async function setLinkTokenHash(ctx: DataContext, linkId: number, tokenHash: string): Promise<void> {
  await ctx.tx
    .update(conversationInviteLinks)
    .set({ tokenHash })
    .where(eq(conversationInviteLinks.id, linkId));
}

/**
 * Revoke the conversation's unrevoked links: all of them, or only the ones
 * `createdById` made (they are leaving, or being removed, and a link stops
 * with its creator). A STAMP, NOT A DELETE: the token is derived from the row
 * id, and the row remembers whom the link seated. Answers how many it stamped.
 *
 * THE JOINS KEPT THROUGH A REVOKED LINK GO WITH IT (`held_conversation_joins`
 * by its token hash): they could never run, and until then the verification
 * sheet would go on naming a chat whose door was closed on purpose.
 */
export async function revokeLinks(
  ctx: DataContext,
  input: { conversationId: number; revokedById: number; createdById?: number },
): Promise<number> {
  const rows = await ctx.tx
    .update(conversationInviteLinks)
    .set({ revokedAt: new Date(), revokedById: input.revokedById })
    .where(
      and(
        eq(conversationInviteLinks.conversationId, input.conversationId),
        isNull(conversationInviteLinks.revokedAt),
        ...(input.createdById == null ? [] : [eq(conversationInviteLinks.createdById, input.createdById)]),
      ),
    )
    .returning({ id: conversationInviteLinks.id, tokenHash: conversationInviteLinks.tokenHash });
  if (rows.length > 0) {
    /**
     * ONLY ROWS NOBODY HOLDS (`SKIP LOCKED`). The callers hold the
     * conversation's row lock; a kept join being run right now holds its
     * held row (claimed by DELETE) and waits for that same conversation
     * lock, so waiting for its row here is a deadlock (40P01). Skipping it
     * loses nothing: that run re-reads the link under the conversation lock,
     * finds it revoked, seats nobody, and its row is gone either way.
     */
    await ctx.tx.execute(sql`
      DELETE FROM held_conversation_joins
       WHERE id IN (
         SELECT h.id FROM held_conversation_joins h
          WHERE h.conversation_id = ${input.conversationId}
            AND h.token_hash IN (${sql.join(rows.map((r) => sql`${r.tokenHash}`), sql`, `)})
          FOR UPDATE SKIP LOCKED
       )`);
  }
  return rows.length;
}

export interface ConversationInviteLinkTarget {
  linkId: number;
  conversationId: number;
  /** Who made the link: the inviter, and who a join is an add by. */
  creatorId: number;
  /** The name a participant gave the conversation, opened; `null` unnamed. */
  name: string | null;
  /** Seats that have not left. A number, never who. */
  participantCount: number;
  /** The viewer already holds a live seat: the link takes them straight in. */
  viewerSeated: boolean;
}

/**
 * The link a token names FOR THIS VIEWER, or null: a dead link, whatever
 * killed it (`app_conversation_invite_link_resolve`, drizzle/0179, lists
 * them). The name comes out sealed with the key that opens it, because the
 * holder is not a participant and RLS hides both; it is opened here and the
 * key goes no further.
 */
export async function resolveByTokenHash(
  ctx: DataContext,
  tokenHash: string,
): Promise<ConversationInviteLinkTarget | null> {
  const rows = (await ctx.tx.execute(sql`
    SELECT link_id, conversation_id, creator_id, name, dek_wrapped, participant_count, viewer_seated
      FROM app_conversation_invite_link_resolve(${tokenHash})`)) as unknown as {
    link_id: string | number;
    conversation_id: string | number;
    creator_id: string | number;
    name: string | null;
    dek_wrapped: string | null;
    participant_count: number;
    viewer_seated: boolean;
  }[];
  const row = [...rows][0];
  if (!row) return null;
  const conversationId = Number(row.conversation_id);
  return {
    linkId: Number(row.link_id),
    conversationId,
    creatorId: Number(row.creator_id),
    name: await openSealedName(conversationId, row.name, row.dek_wrapped),
    participantCount: Number(row.participant_count),
    viewerSeated: row.viewer_seated,
  };
}

export type LinkJoinOutcome = "joined" | "already" | "full";

/**
 * JOIN, AS THE VIEWER (`app_join_conversation_through_link`): the seat and
 * the record, under the conversation's lock. Null for a dead link. The caller
 * writes the thread's line for `joined`.
 */
export async function joinThroughLink(
  ctx: DataContext,
  tokenHash: string,
): Promise<{ conversationId: number; outcome: LinkJoinOutcome } | null> {
  const rows = (await ctx.tx.execute(sql`
    SELECT joined_conversation_id, outcome
      FROM app_join_conversation_through_link(${tokenHash}, ${MAX_PARTICIPANTS}::int)`)) as unknown as {
    joined_conversation_id: string | number;
    outcome: LinkJoinOutcome;
  }[];
  const row = [...rows][0];
  return row ? { conversationId: Number(row.joined_conversation_id), outcome: row.outcome } : null;
}
