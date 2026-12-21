import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { contactRequests, contacts, dmBlocks } from "../db/schema/index.ts";
import type { DataContext } from "./context.ts";

/**
 * KONTAKTER (OSO-2339): the private, mutual contact list and the requests
 * that lead to it. drizzle/0226 has the model; RLS lets only the two people
 * in a row see or change it, and every function here names the viewer's own
 * side as well, so a missing policy would not widen it.
 */

export type ContactState = "none" | "outgoing" | "incoming" | "contact";

/** Two people, lower id first: the `contacts` row's order. */
function ordered(a: number, b: number): [number, number] {
  return a < b ? [a, b] : [b, a];
}

/**
 * Serialises every write about one pair to the end of the transaction, so a
 * request crossing the other's request, or an accept racing a block, cannot
 * make two pending rows or a pending row beside a contact.
 */
export async function lockPair(ctx: DataContext, a: number, b: number): Promise<void> {
  const [low, high] = ordered(a, b);
  await ctx.tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended('contact_pair:' || ${low}::text || ':' || ${high}::text, 0))`,
  );
}

export async function areContacts(ctx: DataContext, a: number, b: number): Promise<boolean> {
  const [low, high] = ordered(a, b);
  const rows = await ctx.tx
    .select({ a: contacts.userAId })
    .from(contacts)
    .where(and(eq(contacts.userAId, low), eq(contacts.userBId, high)))
    .limit(1);
  return rows.length > 0;
}

/** Has either of the two blocked the other? `dm_blocks` is the one block there is. */
export async function blockedEitherWay(ctx: DataContext, a: number, b: number): Promise<boolean> {
  const rows = await ctx.tx
    .select({ id: dmBlocks.id })
    .from(dmBlocks)
    .where(
      or(
        and(eq(dmBlocks.userId, a), eq(dmBlocks.blockedUserId, b)),
        and(eq(dmBlocks.userId, b), eq(dmBlocks.blockedUserId, a)),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * Make two people contacts, unless either has blocked the other (D7): then
 * nothing, and nothing said. Their requests to each other go: the contact is
 * what they were for. True when they are contacts afterwards.
 */
export async function makeContact(ctx: DataContext, a: number, b: number): Promise<boolean> {
  if (a === b || (await blockedEitherWay(ctx, a, b))) return false;
  const [low, high] = ordered(a, b);
  await ctx.tx.insert(contacts).values({ userAId: low, userBId: high }).onConflictDoNothing();
  await ctx.tx
    .delete(contactRequests)
    .where(
      or(
        and(eq(contactRequests.fromUserId, a), eq(contactRequests.toUserId, b)),
        and(eq(contactRequests.fromUserId, b), eq(contactRequests.toUserId, a)),
      ),
    );
  return true;
}

/** "Fjern som kontakt": gone for both, told to neither. False when they were not. */
export async function removeContact(ctx: DataContext, a: number, b: number): Promise<boolean> {
  const [low, high] = ordered(a, b);
  const rows = await ctx.tx
    .delete(contacts)
    .where(and(eq(contacts.userAId, low), eq(contacts.userBId, high)))
    .returning({ a: contacts.userAId });
  return rows.length > 0;
}

/**
 * A BLOCK ENDS IT (D7), and tells the blocked person no more than "Fjern som
 * kontakt" would: the contact goes, the blocker's own request is withdrawn,
 * and the blocked person's request to the blocker is DECLINED rather than
 * deleted, so their side still reads "Anmodning sendt" as after any silent
 * decline. Called by `usersRepo.putBlock`, the one writer of `dm_blocks`.
 */
export async function severOnBlock(ctx: DataContext, blockerId: number, blockedId: number): Promise<void> {
  // The pair's lock, as every other write to it takes: an accept racing the
  // block either commits first (and is undone here) or waits and sees it.
  await lockPair(ctx, blockerId, blockedId);
  await removeContact(ctx, blockerId, blockedId);
  const now = new Date();
  await ctx.tx
    .update(contactRequests)
    .set({ withdrawnAt: now })
    .where(
      and(
        eq(contactRequests.fromUserId, blockerId),
        eq(contactRequests.toUserId, blockedId),
        isNull(contactRequests.withdrawnAt),
      ),
    );
  await ctx.tx
    .update(contactRequests)
    .set({ declinedAt: now })
    .where(
      and(
        eq(contactRequests.fromUserId, blockedId),
        eq(contactRequests.toUserId, blockerId),
        isNull(contactRequests.declinedAt),
        isNull(contactRequests.withdrawnAt),
      ),
    );
}

export interface RequestRow {
  id: number;
  fromUserId: number;
  toUserId: number;
  createdAt: Date;
  declinedAt: Date | null;
  withdrawnAt: Date | null;
}

const requestColumns = {
  id: contactRequests.id,
  fromUserId: contactRequests.fromUserId,
  toUserId: contactRequests.toUserId,
  createdAt: contactRequests.createdAt,
  declinedAt: contactRequests.declinedAt,
  withdrawnAt: contactRequests.withdrawnAt,
};

/** The one row from `fromId` to `toId`, whatever its state, or null. */
export async function requestBetween(ctx: DataContext, fromId: number, toId: number): Promise<RequestRow | null> {
  const rows = await ctx.tx
    .select(requestColumns)
    .from(contactRequests)
    .where(and(eq(contactRequests.fromUserId, fromId), eq(contactRequests.toUserId, toId)))
    .limit(1);
  return rows[0] ?? null;
}

/** A request by id, if the viewer is on either side of it. */
export async function findRequest(ctx: DataContext, id: number): Promise<RequestRow | null> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return null;
  const rows = await ctx.tx
    .select(requestColumns)
    .from(contactRequests)
    .where(
      and(
        eq(contactRequests.id, id),
        or(eq(contactRequests.fromUserId, viewer), eq(contactRequests.toUserId, viewer)),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * What the sender sees as outstanding: every request of theirs not withdrawn,
 * a silently declined one included. The 200 cap counts THIS, so reaching it
 * tells nobody which of theirs were declined. One not accepted in
 * `REQUEST_EXPIRY_DAYS` is withdrawn by the nightly purge, so stops counting.
 */
export async function outstandingCount(ctx: DataContext, fromId: number): Promise<number> {
  const rows = await ctx.tx
    .select({ n: sql<number>`count(*)` })
    .from(contactRequests)
    .where(and(eq(contactRequests.fromUserId, fromId), isNull(contactRequests.withdrawnAt)));
  return Number(rows[0]?.n ?? 0);
}

/**
 * Write the pair's row: a new one, or the existing one rewritten. `declined`
 * makes it silently declined from the start (a blocked pair, D7).
 */
export async function putRequest(
  ctx: DataContext,
  fromId: number,
  toId: number,
  state: { declined: boolean; renotify: boolean },
): Promise<number> {
  const now = new Date();
  const rows = await ctx.tx
    .insert(contactRequests)
    .values({ fromUserId: fromId, toUserId: toId, declinedAt: state.declined ? now : null })
    .onConflictDoUpdate({
      target: [contactRequests.fromUserId, contactRequests.toUserId],
      set: {
        withdrawnAt: null,
        declinedAt: state.declined ? sql`coalesce(${contactRequests.declinedAt}, now())` : null,
        ...(state.renotify ? { createdAt: now } : {}),
      },
    })
    .returning({ id: contactRequests.id });
  return rows[0]!.id;
}

/** The recipient says no. Silent. False when it is not a pending request to them. */
export async function declineRequest(ctx: DataContext, toId: number, id: number): Promise<number | null> {
  const rows = await ctx.tx
    .update(contactRequests)
    .set({ declinedAt: new Date() })
    .where(
      and(
        eq(contactRequests.id, id),
        eq(contactRequests.toUserId, toId),
        isNull(contactRequests.declinedAt),
        isNull(contactRequests.withdrawnAt),
      ),
    )
    .returning({ fromUserId: contactRequests.fromUserId });
  return rows[0]?.fromUserId ?? null;
}

/**
 * The sender takes it back. A declined one too: it is still "sent" to them.
 * The row stays, so its decline still counts for the cooldown. The recipient,
 * or null when it was not the sender's to take back.
 */
export async function withdrawRequest(ctx: DataContext, fromId: number, id: number): Promise<number | null> {
  const rows = await ctx.tx
    .update(contactRequests)
    .set({ withdrawnAt: new Date() })
    .where(
      and(eq(contactRequests.id, id), eq(contactRequests.fromUserId, fromId), isNull(contactRequests.withdrawnAt)),
    )
    .returning({ toUserId: contactRequests.toUserId });
  return rows[0]?.toUserId ?? null;
}

/**
 * A REQUEST NOT ACCEPTED GOES BY ITSELF (Niels, 2026-12-21): this many days
 * after its `created_at` (when the recipient was last told), pending or
 * declined alike, so its going says nothing about a decline.
 */
export const REQUEST_EXPIRY_DAYS = 90;

/**
 * The nightly purge's half of `REQUEST_EXPIRY_DAYS`: up to `limit` requests
 * sent before `cutoff` and not withdrawn are withdrawn, exactly as the sender
 * taking them back would (`withdrawRequest`), so every read here already
 * treats them as gone and a decline still holds its 30 days. Nobody is told,
 * and the recipient's bell row goes as after a withdraw: the caller's part
 * (`withdrawContactRequestNotifications`), so it returns the pairs. The outer
 * conditions are repeated so a resend that rewrote the row meanwhile is left
 * alone. `contact_requests_live_created_at_idx` serves the
 * pick, and the stamp takes the row out of that index.
 */
export async function withdrawExpiredRequestsForJob(
  ctx: DataContext,
  cutoff: Date,
  limit: number,
): Promise<{ fromUserId: number; toUserId: number }[]> {
  const due = and(isNull(contactRequests.withdrawnAt), lt(contactRequests.createdAt, cutoff));
  return ctx.tx
    .update(contactRequests)
    .set({ withdrawnAt: new Date() })
    .where(
      and(
        due,
        inArray(
          contactRequests.id,
          ctx.tx.select({ id: contactRequests.id }).from(contactRequests).where(due).limit(limit),
        ),
      ),
    )
    .returning({ fromUserId: contactRequests.fromUserId, toUserId: contactRequests.toUserId });
}

/**
 * The viewer's relation to one person, as their profile shows it (D12):
 * `outgoing` for any request of theirs not withdrawn (a silently declined one
 * reads as sent), `incoming` for a pending one to them.
 */
export async function stateWith(
  ctx: DataContext,
  viewerId: number,
  otherId: number,
): Promise<{ state: ContactState; requestId: number | null }> {
  if (viewerId === otherId) return { state: "none", requestId: null };
  if (await areContacts(ctx, viewerId, otherId)) return { state: "contact", requestId: null };
  const mine = await requestBetween(ctx, viewerId, otherId);
  if (mine && mine.withdrawnAt == null) return { state: "outgoing", requestId: mine.id };
  const theirs = await requestBetween(ctx, otherId, viewerId);
  if (theirs && theirs.withdrawnAt == null && theirs.declinedAt == null) {
    return { state: "incoming", requestId: theirs.id };
  }
  return { state: "none", requestId: null };
}

/** The other side of each of the viewer's contacts, and since when. */
export async function contactsOf(ctx: DataContext, userId: number): Promise<{ userId: number; since: Date }[]> {
  const rows = await ctx.tx
    .select({ a: contacts.userAId, b: contacts.userBId, since: contacts.createdAt })
    .from(contacts)
    .where(or(eq(contacts.userAId, userId), eq(contacts.userBId, userId)));
  return rows.map((r) => ({ userId: r.a === userId ? r.b : r.a, since: r.since }));
}

/**
 * The viewer's requests, newest first: those waiting on them (pending only;
 * a declined one is gone from their side) and their own not withdrawn.
 */
export async function requestsOf(
  ctx: DataContext,
  userId: number,
): Promise<{ incoming: RequestRow[]; outgoing: RequestRow[] }> {
  const rows = await ctx.tx
    .select(requestColumns)
    .from(contactRequests)
    .where(
      and(
        isNull(contactRequests.withdrawnAt),
        or(
          eq(contactRequests.fromUserId, userId),
          and(eq(contactRequests.toUserId, userId), isNull(contactRequests.declinedAt)),
        ),
      ),
    )
    .orderBy(desc(contactRequests.createdAt), desc(contactRequests.id));
  return {
    incoming: rows.filter((r) => r.toUserId === userId),
    outgoing: rows.filter((r) => r.fromUserId === userId),
  };
}
