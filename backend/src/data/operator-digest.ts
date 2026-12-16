import { sql } from "drizzle-orm";
import type { DataContext } from "./context.ts";
import type { IllegalContentCategory } from "./content-reports.ts";
import type { GroupReportReason } from "./group-reports.ts";
import type { UserReportReason } from "./user-reports.ts";

/**
 * THE OPERATOR'S MORNING MAIL (drizzle/0181, 0190, 0222, 0224): what it reads, and the stamp
 * that keeps it from reading the same row twice. For the job only, under
 * `withSystemData()`: `feedbacks` is RLS-guarded and the job has no viewer.
 *
 * TAKE, NOT LIST. Each function stamps `operator_alerted_at` on every row that
 * has none and returns the ones worth mailing, in the caller's transaction.
 * The job queues the mail in that same transaction (`sendEmailInTx`), so the
 * stamp and the mail commit together or not at all, and a second run at the
 * same moment blocks on the row locks and then finds nothing left.
 */

export interface PendingFeedback {
  name: string | null;
  email: string | null;
  message: string | null;
  hasVoice: boolean;
  imageCount: number;
}

/**
 * Feedback since the last morning mail. Stamped and left out: a staff
 * submission (staff testing the widget is not news to the operator) and one
 * that is no longer open (somebody already triaged it). Feedback goes with a
 * deleted account (0210); a row from before that stays in, unnamed.
 */
export async function takePendingFeedbackForJob(ctx: DataContext): Promise<PendingFeedback[]> {
  const rows = (await ctx.tx.execute(sql`
    WITH taken AS (
      UPDATE feedbacks SET operator_alerted_at = now()
       WHERE operator_alerted_at IS NULL
      RETURNING id, user_id, message, voice_upload_id, status, created_at
    )
    SELECT u.name, u.email, t.message,
           t.voice_upload_id IS NOT NULL AS has_voice,
           (SELECT count(*)::int FROM feedback_uploads fu WHERE fu.feedback_id = t.id) AS image_count
      FROM taken t
      LEFT JOIN users u ON u.id = t.user_id
     WHERE t.status = 'open'
       AND NOT coalesce(u.admin OR u.moderator, false)
     ORDER BY t.created_at, t.id`)) as unknown as {
    name: string | null;
    email: string | null;
    message: string | null;
    has_voice: boolean;
    image_count: number;
  }[];
  return [...rows].map((r) => ({
    name: r.name,
    email: r.email,
    message: r.message,
    hasVoice: r.has_voice,
    imageCount: Number(r.image_count),
  }));
}

export interface PendingVerificationRequest {
  userId: number;
  name: string | null;
  email: string;
  reason: string;
}

/** Requests for the verification meeting since the last morning mail; a closed one is stamped and left out. */
export async function takePendingVerificationRequestsForJob(
  ctx: DataContext,
): Promise<PendingVerificationRequest[]> {
  const rows = (await ctx.tx.execute(sql`
    WITH taken AS (
      UPDATE verification_requests SET operator_alerted_at = now()
       WHERE operator_alerted_at IS NULL
      RETURNING id, user_id, reason, closed_at, created_at
    )
    SELECT u.id AS user_id, u.name, u.email, t.reason
      FROM taken t
      JOIN users u ON u.id = t.user_id
     WHERE t.closed_at IS NULL
     ORDER BY t.created_at, t.id`)) as unknown as {
    user_id: string | number;
    name: string | null;
    email: string;
    reason: string;
  }[];
  return [...rows].map((r) => ({ userId: Number(r.user_id), name: r.name, email: r.email, reason: r.reason }));
}

export interface PendingIllegalReport {
  subject: "post" | "comment" | "dm";
  category: IllegalContentCategory;
}

/**
 * Reports of illegal content since the last morning mail (OSO-1594,
 * drizzle/0190): posts and comments from `content_reports`, a person's
 * messages from `dm_reports` (only those with a `category`). What kind and the
 * category, nothing else: the mail never carries the content, the reporter's
 * words or a name. One the staff already closed is stamped and left out.
 */
export async function takePendingIllegalReportsForJob(ctx: DataContext): Promise<PendingIllegalReport[]> {
  const rows = (await ctx.tx.execute(sql`
    WITH content AS (
      UPDATE content_reports SET operator_alerted_at = now()
       WHERE operator_alerted_at IS NULL
      RETURNING id, kind AS subject, category, status, created_at
    ), dm AS (
      UPDATE dm_reports SET operator_alerted_at = now()
       WHERE operator_alerted_at IS NULL AND category IS NOT NULL
      RETURNING id, 'dm' AS subject, category, status, created_at
    )
    SELECT subject, category FROM (SELECT * FROM content UNION ALL SELECT * FROM dm) t
     WHERE t.status = 'pending'
     ORDER BY t.created_at, t.id`)) as unknown as PendingIllegalReport[];
  return rows.map((r) => ({ subject: r.subject, category: r.category }));
}

/**
 * How many reports of one kind were filed for one reason since the last
 * morning mail. The mail counts reports per reason rather than listing them:
 * there can be many, and every one is read in the queue anyway.
 */
export interface PendingReasonCount<R extends string> {
  reason: R;
  count: number;
}

/**
 * Groups reported to Theta's team since the last morning mail (OSO-1721,
 * drizzle/0222), every reason, counted per reason. NEVER the group's name,
 * the reporter's text or any name: anybody can name a group with a phishing
 * line and report it to have that mailed from our address. One the staff
 * already closed is stamped and left out. Most reported reason first.
 */
export async function takePendingGroupReportsForJob(
  ctx: DataContext,
): Promise<PendingReasonCount<GroupReportReason>[]> {
  const rows = (await ctx.tx.execute(sql`
    WITH taken AS (
      UPDATE group_reports SET operator_alerted_at = now()
       WHERE operator_alerted_at IS NULL
      RETURNING reason, status
    )
    SELECT reason, count(*)::int AS count
      FROM taken
     WHERE status = 'pending'
     GROUP BY reason
     ORDER BY count DESC, reason`)) as unknown as { reason: GroupReportReason; count: number }[];
  return [...rows].map((r) => ({ reason: r.reason, count: Number(r.count) }));
}

/**
 * People reported to Theta's team from their profile since the last morning
 * mail (OSO-1961, drizzle/0224), counted per reason as the groups above, and
 * for the same reason never a name or the reporter's text. Reports, not
 * people: one person reported by five is five. One the staff already closed
 * is stamped and left out. Most reported reason first.
 */
export async function takePendingUserReportsForJob(
  ctx: DataContext,
): Promise<PendingReasonCount<UserReportReason>[]> {
  const rows = (await ctx.tx.execute(sql`
    WITH taken AS (
      UPDATE user_reports SET operator_alerted_at = now()
       WHERE operator_alerted_at IS NULL
      RETURNING reason, status
    )
    SELECT reason, count(*)::int AS count
      FROM taken
     WHERE status = 'pending'
     GROUP BY reason
     ORDER BY count DESC, reason`)) as unknown as { reason: UserReportReason; count: number }[];
  return [...rows].map((r) => ({ reason: r.reason, count: Number(r.count) }));
}
