import { sql, type SQL } from "drizzle-orm";
import {
  conversationReadable,
  eventVisible,
  groupExists,
  groupVisible,
  postReadable,
  publicPost,
  publishedSql,
  type ViewerId,
  eventRowSql,
} from "../db/visibility.ts";
import type { DataContext } from "./context.ts";
import type { UploadRow, UploadHost, UploadStatus } from "./uploads.ts";

/**
 * Media authorization — derived, not invented.
 *
 * The problem (quirk U2): an upload had no access control at all. The URL was
 * the sha1, `secure_uploads` was false on the live instance, and an image
 * posted in a SECRET group was served to anyone holding its address. "Anyone
 * holding its address" includes every proxy log, every `Referer` header and
 * every person a member ever forwarded a link to. An image in a private group
 * is private data; it was not being treated as any.
 *
 * The rule: an upload has no visibility of its own. It inherits the visibility
 * of the things that REFERENCE it, and a viewer may fetch it if ANY reference
 * admits them. There is no second predicate: every branch below is
 * `src/db/visibility.ts` applied to whatever table holds the reference. If the
 * canonical rule changes, this changes with it and nothing here restates it.
 *
 * The reference set is not a guess. It is `uploads`' inbound foreign keys —
 * the schema comment on `src/db/schema/uploads.ts` lists them precisely because
 * "what points at this upload" is the reaping question too:
 *
 *   ┌───────────────────────────┬──────────────────────────────┬───────────┐
 *   │ reference                 │ predicate                    │ tier      │
 *   ├───────────────────────────┼──────────────────────────────┼───────────┤
 *   │ users.avatar_upload_id    │ (none — always visible)      │ PUBLIC    │
 *   │ user_profiles.            │ (none — always visible)      │ PUBLIC    │
 *   │   cover_image_id          │                              │           │
 *   │ groups.cover_image_id     │ groupExists()  ← the SHELL   │ PUBLIC*   │
 *   │ events.cover_image_id     │ eventVisible()               │ PUBLIC*   │
 *   │ post_attachments          │ postReadable()  ← + CONTAINER│ PUBLIC*   │
 *   │                           │   OR publicPost() (OSO-931)  │           │
 *   │ message_attachments (DM)  │ conversationReadable()       │ PROTECTED │
 *   │ documents.upload_id       │ groupVisible()  ← CONTENT    │ PUBLIC*   │
 *   │ custom_emojis.upload_id   │ groupVisible()               │ PUBLIC*   │
 *   │ (nothing points at it)    │ uploader, or staff           │ PROTECTED │
 *   └───────────────────────────┴──────────────────────────────┴───────────┘
 *
 *   PUBLIC* = public exactly when the predicate admits the ANONYMOUS viewer,
 *   which for a group-scoped reference means "the group is public" and for a
 *   group SHELL means "the group is not secret". Otherwise PROTECTED.
 *   A post its author made public (OSO-931) passes for the anonymous viewer,
 *   so ITS files are public tier while it is public; its comments' files are
 *   not, since `publicPost()` never admits a comment.
 *
 * WHICH IS WHY THE TIER IS NOT A HAND-MAINTAINED COLUMN. A tier table written
 * out by hand is a second predicate by another name, and it drifts. The tier
 * here is DERIVED: an upload is PUBLIC-tier if and only if the same predicate,
 * evaluated for the anonymous viewer, admits it. `public = f(null)`,
 * `visible = f(viewer)`, one function, evaluated twice in one statement.
 *
 * The three genuinely-unconditional rows deserve their justification, because
 * they are the ones a reviewer should push back on:
 *
 *   AVATARS. An avatar appears in every feed row, every comment, every member
 *   list and every notification, for viewers who may share no group with its
 *   owner. `serializeUser()` emits `avatar_template` unconditionally to every
 *   caller including anonymous ones, so the picture is already public data by
 *   construction; locking it would break the signed-out group page and every
 *   email that ever grows an `<img>`.
 *
 *   PROFILE COVERS. `user_profiles`' own RLS policy is `USING (true)` — a
 *   profile is world-readable by deliberate decision (drizzle/0006:676). Its
 *   cover image is part of the profile.
 *
 *   GROUP COVERS USE THE SHELL RULE, NOT THE CONTENT RULE. A private group's
 *   name, description and cover ARE shown to non-members: that is how somebody
 *   finds a private group and applies to join it, and `groupExists()` exists
 *   for exactly this distinction. A SKJULT group's cover is public tier too
 *   since OSO-932: its shell opens for anybody with the link, cover included,
 *   and the cover's own id is as unguessable as the group's.
 *
 * STAFF GET FEEDBACK, NOT EVERYTHING. Platform staff (`users.admin`/
 * `moderator`) are not members of the groups they moderate, and being staff is
 * no key to every group's photos or every DM's. The one thing they need from
 * this route that no member reference gives them is the files attached to
 * feedback sent to Theta (`staffReviewable`), including feedback written
 * before drizzle/0019 that names its files by storage path. A reported post's
 * pictures reach staff as SIGNED urls read past RLS
 * (`app_staff_post_attachments`, drizzle/0183), and a reported DM shows staff
 * the pictures' descriptions, never the pictures (`evidenceMessages`), so
 * neither needs anything here. The arm is added in TypeScript, only for a
 * staff viewer; `feedbacks`' own RLS narrows it to platform admins.
 *
 * ANONYMOUS ATTACHMENTS ARE NOT A SPECIAL CASE. An anonymous post hides its
 * AUTHOR, not its content: `postReadable()` is about the group AND the
 * container, and the upload inherits that. The uploader branch could in
 * principle let a viewer confirm "I uploaded this image" for an image they
 * later posted anonymously — but they are the one person who already knows.
 */

/* the tier */

export type MediaTier = "public" | "protected";

export interface MediaVerdict {
  /** Whether this viewer may have the bytes at all. */
  visible: boolean;
  /**
   * `public` when the ANONYMOUS viewer may have them too — so the response may
   * be cached by shared caches and served without a session next time.
   */
  tier: MediaTier;
}

/** Denied. A separate constant so every refusal is the same shape. */
const DENIED: MediaVerdict = Object.freeze({ visible: false, tier: "protected" });

/* the predicate */

/**
 * TRUE when `viewer` may see the upload through at least one reference to it.
 *
 * The upload is `upl`, correlated from the enclosing query, so this one
 * expression serves every way of naming an upload — by id, by content hash, by
 * storage path — instead of one predicate per lookup.
 *
 * ALIAS DISCIPLINE, and it is load-bearing: `src/db/visibility.ts` builds
 * subqueries that alias `groups AS g`, `memberships AS m`,
 * `conversation_participants AS cp` and `event_groups AS eg`. Reusing any of
 * those names out here silently SHADOWS the inner one — `g.id = g.id` is
 * always true, and the group-cover branch would degrade to "does any
 * non-secret group exist", which is a total authorization bypass that no test
 * with one group in the database would catch. Every alias below is
 * deliberately three letters and deliberately none of those four; the
 * secret-group-cover test in test/media.test.ts is the tripwire, because a
 * public group also exists in that database.
 *
 * BRANCH ORDER IS THE QUERY PLAN. Postgres short-circuits `OR` left to right,
 * so the branches are ordered by how often they are the answer: avatars are
 * the overwhelming majority of image requests on any social product, post
 * attachments are next, and DM attachments are rare and expensive. Every
 * branch is a single index probe on the referencing column — see
 * drizzle/0009, which adds the six indexes that did not exist, without which
 * this predicate is six sequential scans of `users`, `groups` and `events`.
 */
/**
 * THE DM BRANCH CARRIES TWO CONDITIONS THE OTHERS TAKE FOR GRANTED, and each
 * was its own leak until they were added:
 *
 *   `msg.deleted_at IS NULL` — the posts branch has always checked this. The
 *   DM branch did not, so an attachment kept being served after its message
 *   was deleted.
 *
 *   `conversationReadable`, not `conversationVisible` — a departed participant
 *   keeps their `conversation_participants` row (so history stays
 *   attributable, and RLS still admits them), which means the permissive
 *   predicate said yes long after the conversation itself started answering
 *   404. See the note on `conversationReadable` in src/db/visibility.ts.
 *
 * AND `publishedSql` (OSO-490), the third: a message waiting on its transcode
 * is in its SENDER'S thread and nobody else's, so the file hanging off it is
 * the sender's alone until it lands. Same argument as the post branch below,
 * and the DM branch is where it matters most — the whole reason the message is
 * held back is that its video is not yet playable.
 *
 * THE POST BRANCH CARRIES `publishedSql` (OSO-490): while a post waits on its
 * transcode it is rendered for its AUTHOR ONLY, so the files hanging off it
 * are served to the author only. This is not a leak being closed — the author
 * is the only principal with a URL for a file nobody else has been shown — it
 * is the ACL agreeing with the page: every other reader answers 404 for that
 * post, and an attachment that outlived its post's visibility is exactly the
 * shape of the DM leak above. The OTHER upload of the same post is covered by
 * the same conjunct, which is the point of putting it on `pst` rather than on
 * the video's own row.
 */
function referencedAndVisible(viewer: ViewerId): SQL {
  return sql`(
       EXISTS (SELECT 1 FROM users usr
                WHERE usr.avatar_upload_id = upl.id
                  AND usr.deleted_at IS NULL)
    OR EXISTS (SELECT 1 FROM post_attachments pat
                 JOIN posts pst ON pst.id = pat.post_id
                WHERE pat.upload_id = upl.id
                  AND pst.deleted_at IS NULL
                  AND ${publishedSql("pst", viewer)}
                  AND (${postReadable(
                    sql`pst.group_id`,
                    sql`pst.container_type`,
                    sql`pst.container_id`,
                    viewer,
                    sql`pst.id`,
                  )} OR (${publicPost(
                    sql`pst.is_public`,
                    sql`pst.parent_id`,
                    sql`pst.container_type`,
                    sql`pst.group_id`,
                  )}
                  -- OSO-931: a HELD public post is not public — the post
                  -- itself answers non-members 404 (heldPostReadable), and
                  -- its files must not outlive that (review L2).
                  AND pst.hidden_at IS NULL)))
    OR EXISTS (SELECT 1 FROM groups gcv
                WHERE gcv.cover_image_id = upl.id
                  AND ${groupExists(sql`gcv.id`, viewer)})
    OR EXISTS (SELECT 1 FROM user_profiles prf
                WHERE prf.cover_image_id = upl.id)
    OR EXISTS (SELECT 1 FROM custom_emojis emo
                WHERE emo.upload_id = upl.id
                  AND ${groupVisible(sql`emo.group_id`, viewer)})
    OR EXISTS (SELECT 1 FROM events evt
                WHERE evt.cover_image_id = upl.id
                  AND ${eventVisible(sql`evt.id`, sql`evt.is_private`, sql`evt.is_public`, viewer, eventRowSql("evt"))})
    OR EXISTS (SELECT 1 FROM documents doc
                WHERE doc.upload_id = upl.id
                  AND ${groupVisible(sql`doc.group_id`, viewer)})
    OR EXISTS (SELECT 1 FROM message_attachments mat
                 JOIN messages msg ON msg.id = mat.message_id
                WHERE mat.upload_id = upl.id
                  AND msg.deleted_at IS NULL
                  AND ${publishedSql("msg", viewer)}
                  AND ${conversationReadable(sql`msg.conversation_id`, viewer)})
  )`;
}

/**
 * The files platform staff may have beyond what any member may: see STAFF in
 * the note at the top. Aliases: three letters, none of `visibility.ts`'s.
 */
function staffReviewable(): SQL {
  return sql`(
       EXISTS (SELECT 1 FROM feedback_uploads fbu
                WHERE fbu.upload_id = upl.id)
    OR EXISTS (SELECT 1 FROM feedbacks fbk
                WHERE fbk.voice_upload_id = upl.id
                   OR fbk.voice_url = upl.url
                   OR upl.url = ANY (fbk.image_urls))
  )`;
}

/* the resolver */

/**
 * The `uploads` columns the serving path needs. Selected explicitly rather
 * than `select *` so a new column never silently widens what a media response
 * can leak.
 *
 * `scope_type` / `scope_id` were added by drizzle/0015. They are what an
 * `Upload` resource reports and what `POST /posts` checks compatibility
 * against (§1.11); they are NOT an input to any verdict below, which stays
 * derived from the references. (Kept out of the SQL as a comment: a backtick
 * inside this template literal would end it.)
 *
 * `status` (drizzle/0025) is here for the same reason and with the same
 * caveat: it completes the `UploadRow` this resolver returns — the `Upload`
 * resource reports it, and the composer polls it — and it is NOT an input to
 * any verdict. Whether a file is FINISHED and who may READ it are different
 * questions, and the tier stays derived from the references alone.
 */
const UPLOAD_COLUMNS = sql`
  upl.id, upl.user_id, upl.sha1, upl.original_filename, upl.url,
  upl.extension, upl.content_type, upl.filesize, upl.width, upl.height,
  upl.thumbnail_width, upl.thumbnail_height,
  upl.scope_type, upl.scope_id, upl.status, upl.host, upl.external_id,
  upl.square_at, upl.created_at`;

interface RawRow {
  id: string | number;
  user_id: string | number | null;
  sha1: string;
  original_filename: string;
  url: string;
  extension: string | null;
  content_type: string | null;
  filesize: string | number;
  width: number | null;
  height: number | null;
  thumbnail_width: number | null;
  thumbnail_height: number | null;
  scope_type: string;
  scope_id: string | number | null;
  status: UploadStatus;
  host: UploadHost;
  external_id: string | null;
  square_at: number | null;
  created_at: Date | string;
  public_ok: boolean;
  viewer_ok: boolean;
}

function toUploadRow(raw: RawRow): UploadRow {
  return {
    id: Number(raw.id),
    userId: raw.user_id == null ? null : Number(raw.user_id),
    sha1: raw.sha1,
    originalFilename: raw.original_filename,
    url: raw.url,
    extension: raw.extension,
    contentType: raw.content_type,
    filesize: Number(raw.filesize),
    width: raw.width,
    height: raw.height,
    thumbnailWidth: raw.thumbnail_width,
    thumbnailHeight: raw.thumbnail_height,
    scopeType: raw.scope_type,
    scopeId: raw.scope_id == null ? null : Number(raw.scope_id),
    status: raw.status,
    host: raw.host,
    externalId: raw.external_id,
    /**
     * Not selected by this query: the media path serves bytes and never reads
     * the sweep's clock (OSO-714). Null keeps the shape honest rather than
     * widening a hot query for a column nothing here asks about.
     */
    bunnyFirstResolutionAt: null,
    /** Likewise: a label for clients, never read while serving bytes. */
    durationSeconds: null,
    squareAt: raw.square_at,
    createdAt:
      raw.created_at instanceof Date ? raw.created_at : new Date(raw.created_at),
  };
}

export interface ResolvedMedia {
  row: UploadRow;
  verdict: MediaVerdict;
}

/**
 * WHY THE RESOLVER TAKES A SET AND NOT A ROW
 *
 * `/theta/media/:id` names ONE row. The two legacy paths do not: they address
 * BYTES.
 *
 *   /uploads/short-url/<base62>    the sha1, base62-encoded
 *   /uploads/default/original/1X/<sha1>.<ext>   the storage path, also the sha1
 *
 * and the schema deliberately dropped Discourse's UNIQUE on `sha1`, so two
 * members who upload the same photo are TWO ROWS sharing one hash and one
 * storage key (see the note in src/data/uploads.ts). With no authorization
 * that never mattered. With authorization it matters a lot: resolving to "the
 * newest row" and authorizing that one would mean a member's own composer
 * preview 404s the moment somebody else uploads the same image afterwards —
 * their row is newer, they own it, and our viewer does not.
 *
 * So a hash lookup resolves the CANDIDATE SET and takes the first row the
 * viewer may have. That leaks nothing: the rows are the same bytes by
 * definition, which is what a content hash means. The set is capped, because
 * an unbounded one is a way to make a cheap URL expensive.
 *
 * THE CAP IS APPLIED TO THE SORTED SET, VISIBLE ROWS FIRST, and that ordering
 * is load-bearing rather than cosmetic. `ORDER BY upl.id DESC` alone let
 * anybody deny a member their own bytes: upload the same image nine times and
 * the nine newer rows fill the window, the member's own row never appears in
 * it, and their composer preview 404s. Sorting on the verdict columns means a
 * row the viewer may have is always inside the cap, however many decoys sit
 * on the same hash. Not a leak — the bytes are identical by definition — but a
 * denial of service a cap quietly bought.
 */
const CANDIDATES = 5;

async function resolve(
  ctx: DataContext,
  selector: SQL,
): Promise<ResolvedMedia | null> {
  const viewer = ctx.viewer.id;

  const publicOk = referencedAndVisible(null);
  // The anonymous probe IS the tier test, so for an anonymous viewer the two
  // columns are the same expression and only one of them is worth evaluating.
  const viewerOk =
    viewer == null
      ? sql`false`
      : sql`(upl.user_id = ${viewer} OR ${referencedAndVisible(viewer)}${
          ctx.viewer.isStaff ? sql` OR ${staffReviewable()}` : sql``
        })`;

  const result = await ctx.tx.execute(sql`
    SELECT ${UPLOAD_COLUMNS},
           ${publicOk} AS public_ok,
           ${viewerOk} AS viewer_ok
      FROM uploads upl
     WHERE ${selector}
     ORDER BY public_ok DESC, viewer_ok DESC, upl.id DESC
     LIMIT ${CANDIDATES}`);

  const rows = result as unknown as RawRow[];
  if (rows.length === 0) return null;

  const verdictOf = (raw: RawRow): MediaVerdict =>
    raw.public_ok
      ? { visible: true, tier: "public" }
      : raw.viewer_ok
        ? { visible: true, tier: "protected" }
        : DENIED;

  // Prefer a PUBLIC row over a merely-visible one: same bytes, but a public
  // verdict is cacheable and memoisable, and a shared cache serving them is
  // the difference the tier exists to make.
  const candidates = rows.map((raw) => ({ raw, verdict: verdictOf(raw) }));
  const best =
    candidates.find((c) => c.verdict.tier === "public" && c.verdict.visible) ??
    candidates.find((c) => c.verdict.visible) ??
    candidates[0]!;

  return { row: toUploadRow(best.raw), verdict: best.verdict };
}

/**
 * Resolve an upload id to its row and this viewer's verdict, in ONE statement.
 *
 * Returns `null` when there is no such upload — the same answer the caller
 * turns into a 404 as "you may not have it", because a media endpoint that
 * distinguishes "does not exist" from "not yours" leaks the existence of every
 * secret group's images.
 */
export function resolveMedia(
  ctx: DataContext,
  uploadId: number,
): Promise<ResolvedMedia | null> {
  return resolve(ctx, sql`upl.id = ${uploadId}`);
}

/** `/uploads/short-url/<base62>` — the content hash. See the note above. */
export function resolveMediaBySha1(
  ctx: DataContext,
  sha1: string,
): Promise<ResolvedMedia | null> {
  return resolve(ctx, sql`upl.sha1 = ${sha1}`);
}

/** `/uploads/default/original/1X/<sha1>.<ext>` — the storage path. Ditto. */
export function resolveMediaByUrl(
  ctx: DataContext,
  url: string,
): Promise<ResolvedMedia | null> {
  return resolve(ctx, sql`upl.url = ${url}`);
}

/*
 * The tier, for a whole page at once.
 *
 * §1.11 makes a serializer decide sign-or-do-not-sign per upload: public scope
 * gets a plain immutable URL, private scope gets `?exp=&sig=`. And the tier is
 * a QUERY, not a column — `uploads.secure` was dropped by drizzle/0011 (§6.1
 * ruling 11) precisely so that "is this public" stays `referencedAndVisible`
 * evaluated for the ANONYMOUS viewer, one predicate, never a second one.
 *
 * WHICH MAKES THE OBVIOUS IMPLEMENTATION AN N+1. A feed page is twenty cards:
 * twenty avatars plus forty attachments is sixty tier answers, and
 * `resolveMedia` is one statement each, against a pool of ten on a four-core
 * host. `modules/content/assemble.ts` batches every other side-table read
 * for exactly this reason and this is the one it could not cover, because the
 * answer did not live in a repository function that took a list.
 *
 * SO IT TAKES A LIST. One statement per page, `unnest` over the ids, the
 * anonymous probe correlated against `upl` the same way the resolver does it.
 * The result is the SET OF PUBLIC IDS — not a map, because "absent" and
 * "protected" are the same instruction to a URL builder (sign it), and a Set
 * cannot be misread as "I have no answer for this id".
 *
 * THE MEMO IN FRONT OF IT IS THE POINT (`modules/media/cache.ts`). A public
 * verdict does not depend on who is asking, so it caches perfectly; the caller
 * asks the memo first and only sends the ids it missed. That is what makes a
 * warm feed page zero statements instead of one.
 *
 * Fail-safe direction: a missing id answers "not public", so the URL gets
 * signed. A wrong "public" would be a leak; a wrong "protected" is a signature
 * nobody needed. There is no branch here that can produce the first.
 */
export async function publicTierFor(
  ctx: DataContext,
  uploadIds: readonly number[],
): Promise<Set<number>> {
  const ids = [...new Set(uploadIds)].filter((id) => Number.isInteger(id) && id > 0);
  if (ids.length === 0) return new Set();

  const rows = await ctx.tx.execute(sql`
    SELECT upl.id
      FROM uploads upl
     WHERE upl.id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
       AND ${referencedAndVisible(null)}`);

  return new Set((rows as unknown as { id: string | number }[]).map((r) => Number(r.id)));
}

/**
 * The upload, ONLY IF IT IS SOMEBODY'S CURRENT AVATAR — for the conversation
 * composite (`GET /media/group-avatars/…`, OSO-949).
 *
 * Narrower than the public tier on purpose. That route's URL names upload ids,
 * and "public tier" also admits a public group's post images, documents and
 * covers; a composite built from one of those would be a second, unlisted way
 * to fetch them, cropped into a circle. The first row of the table above is
 * the one reference that makes a picture a face, so it is the only one asked.
 * A picture somebody has since replaced answers `null` too: an old composite
 * URL 404s rather than keep showing a face its owner took down.
 */
export async function currentAvatar(
  ctx: DataContext,
  uploadId: number,
): Promise<UploadRow | null> {
  const rows = (await ctx.tx.execute(sql`
    SELECT ${UPLOAD_COLUMNS}
      FROM uploads upl
     WHERE upl.id = ${uploadId}
       AND EXISTS (SELECT 1 FROM users usr
                    WHERE usr.avatar_upload_id = upl.id
                      AND usr.deleted_at IS NULL)`)) as unknown as RawRow[];
  return rows[0] ? toUploadRow(rows[0]) : null;
}
