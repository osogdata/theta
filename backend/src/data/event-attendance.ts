import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { dmRefusedSql, thetaVerifiedAtOf } from "../db/verified.ts";
import { eventInvitees, eventRsvps, users } from "../db/schema/index.ts";
import type { DataContext } from "./context.ts";
import type { DbRsvpStatus, EventCursorPosition } from "./events.ts";
import { messageableSql, sharesActiveGroupWith } from "./users.ts";

/**
 * INVITE-ONLY EVENTS — the requests and the invite list (drizzle/0124,
 * theta-internal/plans/superpowers/specs/2026-10-30-invite-only-events.md).
 *
 * A request is an `event_rsvps` row in `requested` or `declined`; the rules
 * about who may write one are the routes' (`can.requestAttendance`,
 * `can.manageAttendance`) and this file only reads and writes. Every caller
 * has already resolved the event through `eventVisible`, and the rows below
 * are read under the caller's RLS: an editor sees the event, so its rows; a
 * requester sees their own.
 *
 * "Listed" is always an ACTIVE, non-staged, undeleted account matched on
 * `lower(btrim(users.email))` — the same rule as `eventInvited` in
 * src/db/visibility.ts, spelled once here as `LISTED_ACCOUNT` for the
 * per-address reads. The two reads that join MANY addresses spell it
 * `lower(u.email)`, which `users_email_key` indexes: a stored address passed
 * zod's `email()`, which admits no surrounding whitespace, so `btrim` changes
 * nothing there and would only force a scan of every user per list.
 */

const LISTED_ACCOUNT = (alias: string) =>
  // nosemgrep: theta-drizzle-sql-raw-dynamic -- `alias` is a table alias; every caller passes a string literal ("u")
  sql.raw(`${alias}.active AND NOT ${alias}.staged AND ${alias}.deleted_at IS NULL`);

export interface AttendanceRow {
  status: DbRsvpStatus;
  joinGroupId: number | null;
}

/** The person's row on the event, whatever its status — or null. */
export async function findAttendanceRow(
  ctx: DataContext,
  eventId: number,
  userId: number,
): Promise<AttendanceRow | null> {
  const rows = await ctx.tx
    .select({ status: eventRsvps.status, joinGroupId: eventRsvps.joinGroupId })
    .from(eventRsvps)
    .where(and(eq(eventRsvps.eventId, eventId), eq(eventRsvps.userId, userId)));
  const row = rows[0];
  return row ? { status: row.status, joinGroupId: row.joinGroupId } : null;
}

/**
 * Write (or rewrite) a PENDING request. The caller has checked the row is not
 * an answer worth keeping (`going`/`interested`) nor a decline. A request
 * made over a `not_going` answer is a new request, so its `created_at` is
 * now — that is the order the editors' tab lists in.
 */
export async function putAttendanceRequest(
  ctx: DataContext,
  input: { eventId: number; userId: number; note: string | null; joinGroupId: number | null },
): Promise<void> {
  await ctx.tx.execute(sql`
    INSERT INTO event_rsvps (event_id, user_id, status, request_note, join_group_id)
    VALUES (${input.eventId}, ${input.userId}, 'requested', ${input.note}, ${input.joinGroupId})
    ON CONFLICT (event_id, user_id) DO UPDATE
       SET status = 'requested',
           request_note = EXCLUDED.request_note,
           join_group_id = EXCLUDED.join_group_id,
           response_message = NULL,
           decided_by_id = NULL,
           decided_at = NULL,
           created_at = CASE WHEN event_rsvps.status = 'requested'
                             THEN event_rsvps.created_at ELSE now() END,
           updated_at = now()`);
}

/** Withdraw a PENDING request. A declined row stays: it is not its owner's to delete. */
export async function deletePendingRequest(
  ctx: DataContext,
  eventId: number,
  userId: number,
): Promise<void> {
  await ctx.tx
    .delete(eventRsvps)
    .where(
      and(
        eq(eventRsvps.eventId, eventId),
        eq(eventRsvps.userId, userId),
        eq(eventRsvps.status, "requested"),
      ),
    );
}

export async function pendingRequestCount(ctx: DataContext, eventId: number): Promise<number> {
  const rows = await ctx.tx
    .select({ count: sql<number>`count(*)::int` })
    .from(eventRsvps)
    .where(and(eq(eventRsvps.eventId, eventId), eq(eventRsvps.status, "requested")));
  return rows[0]?.count ?? 0;
}

export interface AttendanceRequestRow {
  /** `event_rsvps.id` — the cursor tiebreak. */
  id: number;
  userId: number;
  name: string | null;
  avatarUploadId: number | null;
  nameVerified: boolean;
  status: "pending" | "declined";
  note: string | null;
  responseMessage: string | null;
  createdAt: Date;
  decidedAt: Date | null;
  /** OSO-1340: the requester's `user_profiles.verified_at`. */
  mitIdVerifiedAt: Date | null;
  /** OSO-1577: the requester's live "Verificeret af Theta" grant, or null. */
  thetaVerifiedAt: Date | null;
  /** OSO-1340: the requester's `users.created_at`. */
  memberSince: Date;
}

/**
 * The editors' "Anmodninger" tab: pending (or declined) requests, OLDEST
 * first, keyset-paged on `(created_at, id)` exactly as `listRsvpsPage` is.
 */
export async function listAttendanceRequestsPage(
  ctx: DataContext,
  eventId: number,
  opts: { status: "pending" | "declined"; limit: number; after: EventCursorPosition | null },
): Promise<{ rows: AttendanceRequestRow[]; hasMore: boolean; last: EventCursorPosition | null }> {
  const status = opts.status === "declined" ? sql`'declined'` : sql`'requested'`;
  const after = opts.after
    ? sql`AND (r.created_at > ${opts.after.key}::timestamptz
           OR (r.created_at = ${opts.after.key}::timestamptz AND r.id > ${opts.after.id}))`
    : sql``;
  const rows = await ctx.tx.execute<{
    id: string | number;
    user_id: string | number;
    name: string | null;
    avatar_upload_id: string | number | null;
    name_verified: boolean;
    status: string;
    request_note: string | null;
    response_message: string | null;
    created_at: string | Date;
    decided_at: string | Date | null;
    mit_id_verified_at: string | Date | null;
    theta_verified_at: string | Date | null;
    member_since: string | Date;
    sort_key: string;
  }>(sql`
    SELECT r.id, r.user_id, u.name, u.avatar_upload_id, u.name_verified, r.status::text AS status,
           r.request_note, r.response_message, r.created_at, r.decided_at,
           up.verified_at AS mit_id_verified_at,
           ${thetaVerifiedAtOf(sql`u.id`)} AS theta_verified_at,
           u.created_at AS member_since,
           r.created_at::text AS sort_key
      FROM event_rsvps r
      JOIN users u ON u.id = r.user_id
      -- The profile row is optional (one never saved has none) and readable
      -- by any reader (user_profiles_select, drizzle/0006).
      LEFT JOIN user_profiles up ON up.user_id = r.user_id
     WHERE r.event_id = ${eventId}
       AND r.status = ${status}
       ${after}
     ORDER BY r.created_at, r.id
     LIMIT ${opts.limit + 1}`);
  const all = [...rows];
  const hasMore = all.length > opts.limit;
  const page = hasMore ? all.slice(0, opts.limit) : all;
  const tail = page[page.length - 1];
  return {
    rows: page.map((r) => ({
      id: Number(r.id),
      userId: Number(r.user_id),
      name: r.name,
      avatarUploadId: r.avatar_upload_id == null ? null : Number(r.avatar_upload_id),
      nameVerified: Boolean(r.name_verified),
      status: r.status === "declined" ? "declined" : "pending",
      note: r.request_note,
      responseMessage: r.status === "declined" ? r.response_message : null,
      createdAt: new Date(r.created_at),
      decidedAt: r.decided_at == null ? null : new Date(r.decided_at),
      mitIdVerifiedAt: r.mit_id_verified_at == null ? null : new Date(r.mit_id_verified_at),
      thetaVerifiedAt: r.theta_verified_at == null ? null : new Date(r.theta_verified_at),
      memberSince: new Date(r.member_since),
    })),
    hasMore,
    last: tail === undefined ? null : { key: tail.sort_key, id: Number(tail.id) },
  };
}

/** The rows of these people on the event, for a decision. */
export async function attendanceRowsFor(
  ctx: DataContext,
  eventId: number,
  userIds: number[],
): Promise<{ userId: number; status: DbRsvpStatus; joinGroupId: number | null; createdAt: Date }[]> {
  if (userIds.length === 0) return [];
  const rows = await ctx.tx
    .select({
      userId: eventRsvps.userId,
      status: eventRsvps.status,
      joinGroupId: eventRsvps.joinGroupId,
      createdAt: eventRsvps.createdAt,
    })
    .from(eventRsvps)
    .where(and(eq(eventRsvps.eventId, eventId), inArray(eventRsvps.userId, userIds)))
    .orderBy(eventRsvps.createdAt, eventRsvps.id);
  return rows.map((r) => ({ ...r, userId: Number(r.userId) }));
}

/**
 * Move these people's rows to `status`, stamping the decision. `going` clears
 * a decline's message (it is reversed); `declined` writes the message. The
 * note — what the requester wrote — is kept either way.
 */
export async function decide(
  ctx: DataContext,
  input: {
    eventId: number;
    userIds: number[];
    status: "going" | "interested" | "declined";
    deciderId: number | null;
    message: string | null;
  },
): Promise<void> {
  if (input.userIds.length === 0) return;
  await ctx.tx
    .update(eventRsvps)
    .set({
      status: input.status,
      responseMessage: input.status === "declined" ? input.message : null,
      decidedById: input.deciderId,
      decidedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(eventRsvps.eventId, input.eventId), inArray(eventRsvps.userId, input.userIds)));
}

/**
 * Pending requesters, oldest first — all of them, or only those whose
 * account's address is one of `emails` (a list edit that names them).
 */
export async function pendingRequesters(
  ctx: DataContext,
  eventId: number,
  emails: string[] | null,
): Promise<{ userId: number; joinGroupId: number | null }[]> {
  if (emails != null && emails.length === 0) return [];
  const byEmail =
    emails == null
      ? sql``
      : sql`AND lower(u.email) IN ${emails} AND ${LISTED_ACCOUNT("u")}`;
  const rows = await ctx.tx.execute<{ user_id: string | number; join_group_id: string | number | null }>(sql`
    SELECT r.user_id, r.join_group_id
      FROM event_rsvps r
      JOIN users u ON u.id = r.user_id
     WHERE r.event_id = ${eventId}
       AND r.status = 'requested'
       ${byEmail}
     ORDER BY r.created_at, r.id`);
  return [...rows].map((r) => ({
    userId: Number(r.user_id),
    joinGroupId: r.join_group_id == null ? null : Number(r.join_group_id),
  }));
}

export interface InviteeRow {
  email: string;
  status: "attending" | "declined" | "not_responded";
}

/**
 * The list with what became of each address. A row is `attending` when a
 * listed account is going or interested, `declined` when its row is
 * declined, and `not_responded` otherwise — including "no account", which is
 * deliberately not told apart.
 */
export async function listInvitees(ctx: DataContext, eventId: number): Promise<InviteeRow[]> {
  const rows = await ctx.tx.execute<{ email: string; status: InviteeRow["status"] }>(sql`
    SELECT ei.email,
           CASE WHEN bool_or(r.status IN ('going', 'interested')) THEN 'attending'
                WHEN bool_or(r.status = 'declined') THEN 'declined'
                ELSE 'not_responded' END AS status
      FROM event_invitees ei
      LEFT JOIN users u ON lower(u.email) = ei.email AND ${LISTED_ACCOUNT("u")}
      LEFT JOIN event_rsvps r ON r.event_id = ei.event_id AND r.user_id = u.id
     WHERE ei.event_id = ${eventId}
       AND ei.email IS NOT NULL
     GROUP BY ei.email
     ORDER BY ei.email`);
  return [...rows].map((r) => ({ email: r.email, status: r.status }));
}

/**
 * REPLACE the list with `emails` (already normalised and deduplicated by the
 * caller). Answers which addresses are NEW — the ones whose pending requests
 * a save approves — and how many went.
 */
export async function replaceInvitees(
  ctx: DataContext,
  eventId: number,
  emails: string[],
): Promise<{ added: string[]; removed: number }> {
  // The e-mail rows only: the people invited by name are not on this list (OSO-2342).
  const removed = await ctx.tx
    .delete(eventInvitees)
    .where(
      emails.length === 0
        ? and(eq(eventInvitees.eventId, eventId), isNotNull(eventInvitees.email))
        : and(
            eq(eventInvitees.eventId, eventId),
            sql`${eventInvitees.email} NOT IN ${emails}`,
          ),
    )
    .returning({ email: eventInvitees.email });
  if (emails.length === 0) return { added: [], removed: removed.length };

  const added: string[] = [];
  // Chunked: one statement's parameters are capped, and the list is not.
  for (let i = 0; i < emails.length; i += 1000) {
    const inserted = await ctx.tx
      .insert(eventInvitees)
      .values(emails.slice(i, i + 1000).map((email) => ({ eventId, email })))
      .onConflictDoNothing()
      .returning({ email: eventInvitees.email });
    added.push(...inserted.map((r) => r.email!)); // an e-mail row, by the insert above
  }
  return { added, removed: removed.length };
}

/**
 * INVITE BY NAME (OSO-2342, Kontakter D10): put these people on the event's
 * list, and answer who is NEW on it — the only people a caller may tell. The
 * caller is an organizer (`can.edit`). Somebody it may not invite is left out
 * without a word, so nothing here says why:
 *
 *   not a person      the organizer, a deleted, deactivated or staged account
 *   not findable      the people picker's own rule (`GET /users?messageableBy=me`):
 *                     somebody the caller may write to (`messageableSql`:
 *                     a shared group or a contact, as their "Hvem kan skrive
 *                     til dig" allows, or a stranger who takes messages from
 *                     strangers); never an organisation's
 *                     account, nor anybody an organisation's vouch keeps apart
 *                     from the caller (`dmRefusedSql`). No block is asked here:
 *                     a block must not change who lands on the list.
 *   removed           taken off this (groupless) event by its organizers
 *   a closed group    `app_event_invitable` (drizzle/0226): never past one,
 *                     nor past a members-only event
 *
 * Already on the list is a no-op (the unique key), which is what keeps a
 * re-invite from telling anybody twice. A row is marked `stranger` when the
 * two share no group and are not contacts: the 30-a-day cap counts those
 * (`namedInvitesSince`). Somebody whose invite was taken back
 * (`withdrawNamedInvitee`) is put back on the list by clearing the stamp on
 * their row, through the same gates: answered with `fresh: false`, so the
 * caller neither counts them under the caps nor tells them again.
 */
export async function addNamedInvitees(
  ctx: DataContext,
  eventId: number,
  userIds: number[],
): Promise<{ userId: number; stranger: boolean; fresh: boolean }[]> {
  const viewer = ctx.viewer.id;
  if (viewer == null || userIds.length === 0) return [];
  const sharesGroup = sharesActiveGroupWith(ctx, users.id);
  const rows = await ctx.tx.execute<{ user_id: string | number; stranger: boolean; fresh: boolean }>(sql`
    INSERT INTO event_invitees (event_id, user_id, invited_by_id, stranger)
    SELECT ${eventId}, ${users.id}, ${viewer},
           NOT ${sharesGroup} AND NOT EXISTS (
             SELECT 1 FROM contacts c
              WHERE c.user_a_id = least(${viewer}::bigint, ${users.id})
                AND c.user_b_id = greatest(${viewer}::bigint, ${users.id}))
      FROM ${users}
     WHERE ${users.id} IN ${[...new Set(userIds)]}
       AND ${users.id} <> ${viewer}
       AND ${users.active} AND NOT ${users.staged} AND ${users.deletedAt} IS NULL
       AND NOT ${users.isOrganisation}
       AND NOT ${dmRefusedSql(sql`${viewer}::bigint`, sql`${users.id}`)}
       AND ${messageableSql(ctx, users.id, sharesGroup)}
       AND NOT app_event_removed(${eventId}, ${users.id})
       AND app_event_invitable(${eventId}, ${users.id})
    ON CONFLICT (event_id, user_id) DO UPDATE SET withdrawn_at = NULL
      WHERE event_invitees.withdrawn_at IS NOT NULL
    RETURNING user_id, stranger, (xmax = 0) AS fresh`);
  return [...rows].map((r) => ({
    userId: Number(r.user_id),
    stranger: r.stranger === true,
    fresh: r.fresh === true,
  }));
}

/**
 * TAKE BACK A NAMED INVITE (OSO-2342, R14): the person is off the list, and
 * on an invite-only event the invite no longer lets them in. The row stays,
 * stamped, so the organizer's caps are not refunded and a re-invite tells
 * nobody again (drizzle/0228). Their RSVP and their notification are left
 * alone. Somebody not on the list, or already taken back, is a no-op.
 */
export async function withdrawNamedInvitee(ctx: DataContext, eventId: number, userId: number): Promise<void> {
  await ctx.tx
    .update(eventInvitees)
    .set({ withdrawnAt: new Date() })
    .where(
      and(eq(eventInvitees.eventId, eventId), eq(eventInvitees.userId, userId), isNull(eventInvitees.withdrawnAt)),
    );
}

export interface NamedInviteeRow {
  user: { id: number; name: string | null; avatarUploadId: number | null; isBot: boolean; nameVerified: boolean };
  status: InviteeRow["status"];
  invitedAt: Date;
}

/**
 * The people invited by name, A-Å, with what became of each: the e-mail
 * list's three states (`listInvitees`), read off their own RSVP row.
 */
export async function listNamedInvitees(ctx: DataContext, eventId: number): Promise<NamedInviteeRow[]> {
  const rows = await ctx.tx
    .select({
      id: users.id,
      name: users.name,
      avatarUploadId: users.avatarUploadId,
      isBot: users.isBot,
      nameVerified: users.nameVerified,
      rsvp: eventRsvps.status,
      invitedAt: eventInvitees.createdAt,
    })
    .from(eventInvitees)
    .innerJoin(
      users,
      and(eq(users.id, eventInvitees.userId), isNull(users.deletedAt), eq(users.active, true), eq(users.staged, false)),
    )
    .leftJoin(eventRsvps, and(eq(eventRsvps.eventId, eventInvitees.eventId), eq(eventRsvps.userId, users.id)))
    .where(and(eq(eventInvitees.eventId, eventId), isNull(eventInvitees.withdrawnAt)))
    .orderBy(sql`lower(coalesce(${users.name}, ''))`, asc(users.id));
  return rows.map(({ rsvp, invitedAt, ...user }) => ({
    user,
    status:
      rsvp === "going" || rsvp === "interested" ? "attending" : rsvp === "declined" ? "declined" : "not_responded",
    invitedAt,
  }));
}

/**
 * The organizer's invites by name since `since`, all of them and those to
 * STRANGERS, each with its oldest: the two daily caps' counts and their
 * Retry-After. A taken-back invite still counts: taking back refunds nothing.
 */
export async function namedInvitesSince(
  ctx: DataContext,
  organizerId: number,
  since: Date,
): Promise<{ total: number; strangers: number; oldest: Date | null; oldestStranger: Date | null }> {
  const rows = await ctx.tx
    .select({
      total: sql<number>`count(*)::int`,
      strangers: sql<number>`(count(*) FILTER (WHERE ${eventInvitees.stranger}))::int`,
      oldest: sql<string | null>`min(${eventInvitees.createdAt})::text`,
      oldestStranger: sql<string | null>`(min(${eventInvitees.createdAt}) FILTER (WHERE ${eventInvitees.stranger}))::text`,
    })
    .from(eventInvitees)
    .where(
      and(
        eq(eventInvitees.invitedById, organizerId),
        sql`${eventInvitees.createdAt} > ${since.toISOString()}::timestamptz`,
      ),
    );
  const row = rows[0];
  const date = (v: string | null | undefined) => (v ? new Date(v) : null);
  return {
    total: row?.total ?? 0,
    strangers: row?.strangers ?? 0,
    oldest: date(row?.oldest),
    oldestStranger: date(row?.oldestStranger),
  };
}
