import { sql, type SQL } from "drizzle-orm";
import { conversationKeys } from "../crypto/dm/keys.ts";
import type { DataContext } from "./context.ts";
import { isLocale, type Locale } from "../lib/i18n.ts";
import { attachmentAltRef, messageRef, openName, openNullable } from "../modules/dms/sealed.ts";
import { openDmExcerpts } from "./notifications.ts";

/**
 * "DOWNLOAD DINE DATA" — OSO-693. The rows (db/schema/data-exports.ts) and
 * everything that goes into a member's export.
 *
 * Two kinds of caller, and the names say which:
 *
 *   - The ROUTES create and read a member's own export rows, as that member.
 *     The table's policy lets them see their own rows and nothing else.
 *   - The JOB (`…ForJob`) runs on the system connection and collects. It has
 *     to: RLS hides some of a member's OWN content from their own viewer —
 *     posts in groups they have left, conversations they have left, their
 *     feedback — and an export that silently misses those answers art. 15
 *     wrongly.
 *
 * WHAT IS LEFT OUT, ON PURPOSE: secrets that are not "data about you" but keys
 * to the account — the password hash and legacy salt, session token hashes,
 * push endpoint keys, the Expo push token, and the MitID CPR hash and UUID
 * (`verified_at` is exported; the identifiers are what `data/users.ts`
 * promises never to hand out). The same for "Verificeret af Theta"
 * (OSO-1577): that it was given and when, never its CPR hash.
 */

export type DataExportStatus = "pending" | "ready" | "failed" | "expired";

/** Which files the member asked to have in the zip (OSO-814). */
export interface DataExportInclude {
  images: boolean;
  videos: boolean;
  files: boolean;
  /** The full original instead of the compressed copy. Never true without `videos`. */
  videoOriginals: boolean;
}

export interface DataExportRow {
  id: number;
  status: DataExportStatus;
  filesize: number | null;
  requestedAt: Date;
  completedAt: Date | null;
  expiresAt: Date | null;
}

/**
 * How long the build job may run: pg-boss expires it after this. Two hours,
 * not pg-boss's 15 minutes: several GB from the CDN can take longer.
 */
export const DATA_EXPORT_JOB_EXPIRY_SECONDS = 2 * 60 * 60;

/**
 * A row still `pending` after the job could have run is a build the worker
 * lost: it reads as `failed`, so the settings page offers the button again,
 * and the next POST fails it for real (OSO-807).
 */
const rowOf = (r: Record<string, unknown>): DataExportRow => ({
  id: Number(r.id),
  status:
    r.status === "pending" &&
    Date.now() - new Date(r.requested_at as string).getTime() > DATA_EXPORT_JOB_EXPIRY_SECONDS * 1000
      ? "failed"
      : (r.status as DataExportStatus),
  filesize: r.filesize == null ? null : Number(r.filesize),
  requestedAt: new Date(r.requested_at as string),
  completedAt: r.completed_at ? new Date(r.completed_at as string) : null,
  expiresAt: r.expires_at ? new Date(r.expires_at as string) : null,
});

const COLUMNS = sql`id, status, filesize, requested_at, completed_at, expires_at`;

/* ------------------------------------------------------------ the routes */

/**
 * A new pending export, or `null` when one is already being built — the
 * partial unique index answers that, not a read-then-write that two taps could
 * both pass.
 *
 * A pending one older than the job may run is a build the worker lost (a
 * deploy or a hung transfer killed it), so it is failed first rather than
 * blocking the member until the nightly sweep (OSO-807).
 */
export async function createDataExport(
  ctx: DataContext,
  userId: number,
  include: DataExportInclude,
): Promise<DataExportRow | null> {
  await ctx.tx.execute(sql`
    UPDATE data_exports SET status = 'failed', completed_at = now(), error = 'stale: never finished'
     WHERE user_id = ${userId} AND status = 'pending'
       AND requested_at < now() - make_interval(secs => ${DATA_EXPORT_JOB_EXPIRY_SECONDS})`);
  const rows = await ctx.tx.execute<Record<string, unknown>>(sql`
    INSERT INTO data_exports (user_id, include_images, include_videos, include_files, video_originals)
    VALUES (${userId}, ${include.images}, ${include.videos}, ${include.files}, ${include.videos && include.videoOriginals})
    ON CONFLICT (user_id) WHERE status = 'pending' DO NOTHING
    RETURNING ${COLUMNS}`);
  const row = [...rows][0];
  return row ? rowOf(row) : null;
}

/** The member's recent exports, newest first — what the settings page shows. */
export async function listDataExports(ctx: DataContext, userId: number, limit = 5): Promise<DataExportRow[]> {
  const rows = await ctx.tx.execute<Record<string, unknown>>(sql`
    SELECT ${COLUMNS} FROM data_exports
     WHERE user_id = ${userId}
     ORDER BY requested_at DESC, id DESC
     LIMIT ${limit}`);
  return [...rows].map(rowOf);
}

/** One of the member's own exports, with where its file is. */
export async function findDataExport(
  ctx: DataContext,
  userId: number,
  id: number,
): Promise<(DataExportRow & { storageKey: string | null }) | null> {
  const rows = await ctx.tx.execute<Record<string, unknown>>(sql`
    SELECT ${COLUMNS}, storage_key FROM data_exports
     WHERE id = ${id} AND user_id = ${userId}`);
  const row = [...rows][0];
  return row ? { ...rowOf(row), storageKey: (row.storage_key as string | null) ?? null } : null;
}

/** The route's own undo when the job could not even be enqueued. */
export async function markOwnDataExportFailed(ctx: DataContext, userId: number, id: number): Promise<void> {
  await ctx.tx.execute(sql`
    UPDATE data_exports SET status = 'failed', completed_at = now(), error = 'enqueue failed'
     WHERE id = ${id} AND user_id = ${userId} AND status = 'pending'`);
}

/* --------------------------------------------------------------- the job */

export async function dataExportForJob(
  ctx: DataContext,
  id: number,
): Promise<{ id: number; userId: number | null; status: DataExportStatus; include: DataExportInclude } | null> {
  const rows = await ctx.tx.execute<Record<string, unknown>>(sql`
    SELECT id, user_id, status, include_images, include_videos, include_files, video_originals
      FROM data_exports WHERE id = ${id}`);
  const row = [...rows][0];
  return row
    ? {
        id: Number(row.id),
        userId: row.user_id == null ? null : Number(row.user_id),
        status: row.status as DataExportStatus,
        include: {
          images: Boolean(row.include_images),
          videos: Boolean(row.include_videos),
          files: Boolean(row.include_files),
          videoOriginals: Boolean(row.video_originals),
        },
      }
    : null;
}

export async function markDataExportReadyForJob(
  ctx: DataContext,
  id: number,
  file: { storageKey: string; filesize: number; expiresAt: Date },
): Promise<boolean> {
  const rows = await ctx.tx.execute(sql`
    UPDATE data_exports
       SET status = 'ready', storage_key = ${file.storageKey}, filesize = ${file.filesize},
           completed_at = now(), expires_at = ${file.expiresAt.toISOString()}, error = NULL
     WHERE id = ${id} AND status = 'pending'
    RETURNING id`);
  return [...rows].length > 0;
}

export async function markDataExportFailedForJob(ctx: DataContext, id: number, error: string): Promise<void> {
  await ctx.tx.execute(sql`
    UPDATE data_exports SET status = 'failed', completed_at = now(), error = ${error.slice(0, 2000)}
     WHERE id = ${id} AND status = 'pending'`);
}

/**
 * Exports whose files should go: the member's OLDER ready ones once a new one
 * is built (`supersededBy`), or — for the nightly clean-up — every ready export
 * past its expiry, and every one whose member has deleted their account.
 * Marks them expired and hands back the keys; deleting the bytes is the
 * caller's, outside the transaction.
 */
export async function expireDataExportsForJob(
  ctx: DataContext,
  opts: { supersededBy: { userId: number; id: number } } | { now: Date },
): Promise<{ id: number; storageKey: string }[]> {
  const where =
    "supersededBy" in opts
      ? sql`user_id = ${opts.supersededBy.userId} AND id <> ${opts.supersededBy.id} AND status = 'ready'`
      : sql`(status = 'ready' AND expires_at <= ${opts.now.toISOString()}) OR (user_id IS NULL AND storage_key IS NOT NULL)`;
  const rows = await ctx.tx.execute<{ id: number; storage_key: string | null }>(sql`
    WITH gone AS (
      SELECT id, storage_key FROM data_exports WHERE ${where} FOR UPDATE
    )
    UPDATE data_exports d
       SET status = CASE WHEN d.status = 'ready' THEN 'expired' ELSE d.status END,
           storage_key = NULL
      FROM gone
     WHERE d.id = gone.id
    RETURNING gone.id, gone.storage_key`);
  return [...rows]
    .filter((r) => r.storage_key)
    .map((r) => ({ id: Number(r.id), storageKey: r.storage_key! }));
}

/** A pending export the worker lost (a crash between claim and finish): let the member ask again. */
export async function failStalePendingExportsForJob(ctx: DataContext, olderThan: Date): Promise<number> {
  const rows = await ctx.tx.execute(sql`
    UPDATE data_exports SET status = 'failed', completed_at = now(), error = 'stale: never finished'
     WHERE status = 'pending' AND requested_at < ${olderThan.toISOString()}
    RETURNING id`);
  return [...rows].length;
}

/** A file of the member's own, for the export's `filer/` folder. */
export interface ExportFile {
  id: number;
  filename: string;
  url: string;
  extension: string | null;
  host: string;
  externalId: string | null;
  contentType: string | null;
  filesize: number;
  width: number | null;
  height: number | null;
  createdAt: string;
}

/**
 * THE EXPORT CARRIES THE WORDS, not the ciphertext (DM encryption): the
 * member asked for what they could read, and a `dm1.` string is not that.
 * The SQL still only moves the stored values; they are opened here, one key
 * batch for all the member's conversations. The job runs on the system
 * connection, so a conversation the member has LEFT still yields its key —
 * the same reach the SQL below already has.
 *
 * A key that cannot be had throws (`DmKeysUnavailableError`) and the export
 * job fails and is retried — never a zip with ciphertext in it. A field that
 * will not open is the usual placeholder.
 */
type ExportedConversation = Record<string, unknown> & {
  conversation: number | string;
  name: string | null;
  messages: (Record<string, unknown> & {
    id: number | string;
    body: string | null;
    attachments: (Record<string, unknown> & { file: number | string; description: string | null })[];
  })[];
};

async function openExportedConversations(ctx: DataContext, rows: unknown[]): Promise<unknown[]> {
  const conversations = rows as ExportedConversation[];
  const keys = await conversationKeys(ctx, conversations.map((c) => Number(c.conversation)));
  return conversations.map((c) => {
    const id = Number(c.conversation);
    const key = keys.get(id);
    return {
      ...c,
      name: openName(key, id, c.name),
      messages: c.messages.map((m) => ({
        ...m,
        body: openNullable(key, messageRef(Number(m.id), id, "body_raw"), m.body),
        // A picture's description is DM text too (OSO-1339), opened the same way.
        attachments: m.attachments.map((a) => ({
          ...a,
          description: openNullable(key, attachmentAltRef(Number(m.id), Number(a.file), id), a.description),
        })),
      })),
    };
  });
}

async function exportNotifications(ctx: DataContext, userId: number): Promise<unknown[]> {
  const rows = [
    ...(await ctx.tx.execute<{
      id: string | number;
      notification_type: number;
      row: Record<string, unknown> & { data: Record<string, unknown> };
    }>(sql`
      SELECT n.id, n.notification_type,
             jsonb_build_object('type', n.notification_type, 'read', n.read, 'data', n.data,
                                'createdAt', n.created_at) AS row
        FROM notifications n WHERE n.user_id = ${userId} ORDER BY n.created_at DESC`)),
  ];
  const opened = await openDmExcerpts(
    ctx,
    rows.map((r) => ({ id: Number(r.id), notificationType: Number(r.notification_type), data: r.row.data })),
    (r) => r.id,
    "throw",
  );
  return rows.map((r, i) => ({ ...r.row, data: opened[i]!.data }));
}

/**
 * Everything that is the member's, as JSON-ready sections keyed by the file
 * name they go into, plus the list of their uploads. One read transaction on
 * the system connection, so the sections agree with each other.
 */
export async function collectDataExportForJob(
  ctx: DataContext,
  userId: number,
): Promise<{
  sections: Record<string, unknown>;
  files: ExportFile[];
  email: string | null;
  /** The language the "ready" mail is written in. */
  locale: Locale | null;
}> {
  const all = async (query: SQL) => [...(await ctx.tx.execute<{ row: unknown }>(query))].map((r) => r.row);
  const one = async (query: SQL) => (await all(query))[0] ?? null;

  const account = (await one(sql`
    SELECT to_jsonb(u) - 'password_hash' - 'legacy_password_salt' - 'legacy_password_iterations'
                       - 'password_algorithm' AS row
      FROM users u WHERE u.id = ${userId}`)) as Record<string, unknown> | null;

  const sections: Record<string, unknown> = {
    "konto.json": {
      account,
      profile: await one(sql`
        SELECT to_jsonb(p) - 'mitid_cpr_hash' - 'mitid_uuid' - 'user_id' AS row
          FROM user_profiles p WHERE p.user_id = ${userId}`),
      // OSO-1577: "Verificeret af Theta" and a request for the meeting. The
      // fact and its times, the person's own reason and consent; never the CPR
      // hash, and not the admin's note, which is ours about them.
      thetaVerifications: await all(sql`
        SELECT jsonb_build_object('grantedAt', v.granted_at, 'revokedAt', v.revoked_at) AS row
          FROM theta_verifications v WHERE v.user_id = ${userId} ORDER BY v.id`),
      verificationRequests: await all(sql`
        SELECT jsonb_build_object('reason', r.reason, 'consentAt', r.consent_at, 'createdAt', r.created_at,
                                  'closedAt', r.closed_at, 'closedReason', r.closed_reason, 'tag', r.tag,
                                  'replies', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                                                'subject', p.subject, 'body', p.body, 'sentAt', p.created_at)
                                                ORDER BY p.created_at), '[]')
                                               FROM verification_request_replies p WHERE p.request_id = r.id)) AS row
          FROM verification_requests r WHERE r.user_id = ${userId} ORDER BY r.created_at`),
      notificationPreferences: await one(sql`
        SELECT to_jsonb(n) - 'user_id' AS row FROM notification_preferences n WHERE n.user_id = ${userId}`),
      groupNotificationOverrides: await all(sql`
        SELECT to_jsonb(o) - 'user_id' || jsonb_build_object('group', g.name) AS row
          FROM group_notification_overrides o JOIN groups g ON g.id = o.group_id
         WHERE o.user_id = ${userId} ORDER BY o.id`),
      pushDevices: [
        ...(await all(sql`
          SELECT jsonb_build_object('kind', 'web', 'userAgent', s.user_agent, 'createdAt', s.created_at) AS row
            FROM push_subscriptions s WHERE s.user_id = ${userId} ORDER BY s.id`)),
        ...(await all(sql`
          SELECT jsonb_build_object('kind', 'app', 'platform', s.platform, 'createdAt', s.created_at) AS row
            FROM expo_push_subscriptions s WHERE s.user_id = ${userId} ORDER BY s.id`)),
      ],
      emojiFrequencies: await all(sql`
        SELECT to_jsonb(f) - 'user_id' - 'id' AS row FROM user_emoji_frequencies f
         WHERE f.user_id = ${userId} ORDER BY f.count DESC`),
      blockedUsers: await all(sql`
        SELECT jsonb_build_object('user', u.name, 'since', b.created_at) AS row
          FROM dm_blocks b JOIN users u ON u.id = b.blocked_user_id
         WHERE b.user_id = ${userId} ORDER BY b.created_at`),
      // Which experiments a site admin granted or revoked for them (OSO-856),
      // and whether they switched each on themselves (OSO-1077).
      experiments: await all(sql`
        SELECT jsonb_build_object('feature', x.feature, 'enabled', x.enabled, 'optedIn', x.opted_in,
                                  'updatedAt', x.updated_at) AS row
          FROM user_features x WHERE x.user_id = ${userId} ORDER BY x.feature`),
      // Their news settings: the kommuner they follow, the outlets they muted.
      newsPrefs: await all(sql`
        SELECT to_jsonb(p) - 'user_id' AS row FROM news_prefs p WHERE p.user_id = ${userId}`),
    },
    "sessioner.json": await all(sql`
      SELECT to_jsonb(s) - 'token_hash' - 'user_id' AS row FROM sessions s
       WHERE s.user_id = ${userId} ORDER BY s.created_at DESC`),
    "grupper.json": await all(sql`
      SELECT jsonb_build_object(
               'group', g.name, 'groupId', g.id, 'role', m.role, 'status', m.status,
               'joinedAt', m.joined_at, 'lastVisitedAt', m.last_visited_at, 'favourite', m.is_favourite,
               'applicationQuestions', g.application_questions, 'applicationAnswers', m.application_answers,
               'bannedUntil', m.banned_until, 'banReason', m.ban_reason) AS row
        FROM memberships m JOIN groups g ON g.id = m.group_id
       WHERE m.user_id = ${userId} ORDER BY lower(g.name)`),
    // OSO-1524: the public groups they follow, without being a member.
    "foelger.json": await all(sql`
      SELECT jsonb_build_object('group', g.name, 'groupId', g.id,
                                'followedAt', f.created_at, 'lastVisitedAt', f.last_visited_at) AS row
        FROM group_follows f JOIN groups g ON g.id = f.group_id
       WHERE f.user_id = ${userId} ORDER BY lower(g.name)`),
    "opslag.json": await all(sql`
      SELECT jsonb_build_object(
               'id', p.id, 'group', CASE WHEN g.system_role IS NULL THEN g.name END, 'title', p.title, 'body', p.body_raw,
               'anonymous', p.is_anonymous, 'createdAt', p.created_at, 'publishedAt', p.published_at,
               'editedAt', p.edited_at, 'deletedAt', p.deleted_at, 'hiddenAt', p.hidden_at,
               -- Each picture's description is the member's own words too (OSO-1339).
               'attachments', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                                        'file', a.upload_id, 'description', a.alt_text) ORDER BY a.position), '[]')
                                 FROM post_attachments a WHERE a.post_id = p.id)) AS row
        FROM posts p LEFT JOIN groups g ON g.id = p.group_id
       -- OSO-1643: a groupless event's discussion names no group (the host
       -- group is the platform's, never a member's); \`group\` is null there.
       WHERE p.author_id = ${userId} AND p.parent_id IS NULL ORDER BY p.created_at`),
    "kommentarer.json": await all(sql`
      SELECT jsonb_build_object(
               'id', p.id, 'inReplyTo', p.parent_id, 'group', CASE WHEN g.system_role IS NULL THEN g.name END, 'body', p.body_raw,
               'createdAt', p.created_at, 'editedAt', p.edited_at, 'deletedAt', p.deleted_at,
               -- Each picture's description is the member's own words too (OSO-1339).
               'attachments', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                                        'file', a.upload_id, 'description', a.alt_text) ORDER BY a.position), '[]')
                                 FROM post_attachments a WHERE a.post_id = p.id)) AS row
        FROM posts p LEFT JOIN groups g ON g.id = p.group_id
       WHERE p.author_id = ${userId} AND p.parent_id IS NOT NULL ORDER BY p.created_at`),
    "reaktioner.json": [
      ...(await all(sql`
        SELECT jsonb_build_object('on', 'post', 'postId', r.post_id, 'emoji', r.emoji, 'createdAt', r.created_at) AS row
          FROM reactions r WHERE r.user_id = ${userId} ORDER BY r.created_at`)),
      ...(await all(sql`
        SELECT jsonb_build_object('on', 'message', 'messageId', r.message_id, 'emoji', r.emoji, 'createdAt', r.created_at) AS row
          FROM message_reactions r WHERE r.user_id = ${userId} ORDER BY r.created_at`)),
    ],
    "bogmaerker.json": await all(sql`
      SELECT jsonb_build_object('postId', b.post_id, 'title', p.title, 'createdAt', b.created_at) AS row
        FROM bookmarks b LEFT JOIN posts p ON p.id = b.post_id
       WHERE b.user_id = ${userId} ORDER BY b.created_at`),
    "afstemninger.json": await all(sql`
      SELECT jsonb_build_object('poll', pl.name, 'postId', pl.post_id, 'answer', o.html, 'votedAt', v.created_at) AS row
        FROM poll_votes v
        JOIN poll_options o ON o.id = v.poll_option_id
        JOIN polls pl ON pl.id = v.poll_id
       WHERE v.user_id = ${userId} ORDER BY v.created_at`),
    "begivenheder.json": await all(sql`
      SELECT to_jsonb(e) - 'author_id' AS row FROM events e
       WHERE e.author_id = ${userId} ORDER BY e.starts_at`),
    "tilmeldinger.json": await all(sql`
      -- Every row, an attendance request (\`requested\`/\`declined\`) with its
      -- real status and its texts too: it is the person's own data. Who
      -- decided it is not — the organisers answer as one.
      SELECT jsonb_build_object('event', e.title, 'eventId', e.id, 'startsAt', e.starts_at,
                                'status', r.status, 'createdAt', r.created_at, 'updatedAt', r.updated_at)
             || jsonb_strip_nulls(jsonb_build_object('requestNote', r.request_note,
                                                     'responseMessage', r.response_message,
                                                     'decidedAt', r.decided_at)) AS row
        FROM event_rsvps r JOIN events e ON e.id = r.event_id
       WHERE r.user_id = ${userId} ORDER BY e.starts_at`),
    "dokumenter.json": await all(sql`
      SELECT jsonb_build_object('title', d.title, 'description', d.description, 'group', g.name,
                                'file', d.upload_id, 'createdAt', d.created_at) AS row
        FROM documents d LEFT JOIN groups g ON g.id = d.group_id
       WHERE d.uploaded_by_id = ${userId} ORDER BY d.created_at`),
    "feedback.json": await all(sql`
      SELECT to_jsonb(f) - 'user_id'
             || jsonb_build_object('images', (SELECT coalesce(jsonb_agg(fu.upload_id ORDER BY fu.position), '[]')
                                                FROM feedback_uploads fu WHERE fu.feedback_id = f.id))
             -- Every answer they were sent (drizzle/0132), not only the
             -- latest the row's reply_* columns hold.
             || jsonb_build_object('replies', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                                                  'subject', r.subject, 'body', r.body, 'sentAt', r.created_at)
                                                  ORDER BY r.created_at), '[]')
                                                 FROM feedback_replies r WHERE r.feedback_id = f.id)) AS row
        FROM feedbacks f WHERE f.user_id = ${userId} ORDER BY f.created_at`),
    // A DM's excerpt is sealed at rest; `exportNotifications` opens it.
    "notifikationer.json": await exportNotifications(ctx, userId),
    // DMs IN FULL (the decision on OSO-693): every conversation the member has
    // a seat in, with everybody's messages — a conversation is unreadable with
    // one side of it. But "in full" means what the member COULD read, never
    // more, and the member's own messages always:
    //   - accepted: everything that has been sent;
    //   - left: everything sent up to the moment they left — nothing written
    //     after (every read filters `state <> 'left'`);
    //   - pending or declined: only their own — the accept gate hides a
    //     request's text from them.
    // A message still held back by a transcode has been sent to nobody.
    // The name and bodies are sealed at rest; `openExportedConversations` opens them.
    "beskeder.json": await openExportedConversations(ctx, await all(sql`
      SELECT jsonb_build_object(
               'conversation', c.id, 'name', c.name, 'createdAt', c.created_at,
               'yourSeat', jsonb_build_object('state', cp.state, 'leftAt', cp.left_at, 'muted', cp.muted, 'mutedUntil', cp.muted_until),
               'participants', (SELECT coalesce(jsonb_agg(u.name ORDER BY u.name), '[]')
                                  FROM conversation_participants p JOIN users u ON u.id = p.user_id
                                 WHERE p.conversation_id = c.id),
               'messages', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                                     'id', m.id, 'from', au.name, 'you', m.author_id = ${userId},
                                     'kind', m.kind,
                                     'body', CASE WHEN m.deleted_at IS NULL THEN m.body_raw END,
                                     'deleted', m.deleted_at IS NOT NULL,
                                     'replyTo', m.reply_to_message_id,
                                     'sentAt', coalesce(m.published_at, m.created_at), 'editedAt', m.edited_at,
                                     'attachments', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                                                            'file', ma.upload_id, 'filename', up.original_filename,
                                                            'description', ma.alt_text)
                                                            ORDER BY ma.position), '[]')
                                                       FROM message_attachments ma
                                                       LEFT JOIN uploads up ON up.id = ma.upload_id
                                                      WHERE ma.message_id = m.id))
                                     ORDER BY m.seq), '[]')
                              FROM messages m LEFT JOIN users au ON au.id = m.author_id
                             WHERE m.conversation_id = c.id
                               -- Not a post's card (OSO-1610): it holds no words; the post is the member's.
                               AND m.post_id IS NULL
                               AND (m.author_id = ${userId}
                                    OR (m.published_at IS NOT NULL AND cp.state = 'accepted')
                                    OR (m.published_at IS NOT NULL AND cp.state = 'left'
                                        AND m.published_at <= cp.left_at)))) AS row
        FROM conversation_participants cp JOIN conversations c ON c.id = cp.conversation_id
       WHERE cp.user_id = ${userId} ORDER BY c.last_message_at DESC NULLS LAST`)),
  };

  const files = [
    ...(await ctx.tx.execute<Record<string, unknown>>(sql`
      SELECT id, original_filename, url, extension, host, external_id, content_type, filesize, width, height, created_at
        FROM uploads WHERE user_id = ${userId} AND status = 'ready' ORDER BY created_at, id`)),
  ].map(
    (r): ExportFile => ({
      id: Number(r.id),
      filename: String(r.original_filename ?? `fil-${r.id}`),
      url: String(r.url),
      extension: (r.extension as string | null) ?? null,
      host: String(r.host),
      externalId: (r.external_id as string | null) ?? null,
      contentType: (r.content_type as string | null) ?? null,
      filesize: Number(r.filesize ?? 0),
      width: r.width == null ? null : Number(r.width),
      height: r.height == null ? null : Number(r.height),
      createdAt: new Date(r.created_at as string).toISOString(),
    }),
  );

  return {
    sections,
    files,
    email: (account?.email as string | undefined) ?? null,
    locale: isLocale(account?.locale) ? account.locale : null,
  };
}
