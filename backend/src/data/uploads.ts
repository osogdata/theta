import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { forgetSessionsOf } from "../auth/session-cache.ts";
import {
  conversationParticipants,
  memberships,
  messageAttachments,
  postAttachments,
  uploads,
  users,
} from "../db/schema/index.ts";
import { eventAttendee, grouplessOrganizer } from "../db/visibility.ts";
import type { AttachmentKind } from "../lib/mime.ts";
import type { DataContext } from "./context.ts";

/**
 * THE UPLOADS REPOSITORY
 *
 * `uploads` HAS NO ROW-LEVEL SECURITY POLICY, and that is still deliberate —
 * but the reason changed, and the old reason is worth recording because it was
 * wrong. It used to be "there is no authorisation at all": every upload was
 * served from a content-addressed URL with no check, `secure_uploads` is
 * `false` on the live instance, and an image in a secret group was readable by
 * anyone holding the link. Quirk U2, now M1.
 *
 * There IS authorisation now — `src/data/media.ts` — and it deliberately does
 * not live in an RLS policy on this table, because an upload HAS NO VISIBILITY
 * OF ITS OWN. It inherits the visibility of whatever references it, and a row
 * policy would have to restate a predicate that spans eight other tables. The
 * media resolver runs that predicate in one statement instead, and the tables
 * it reads (`posts`, `groups`, `messages`, `documents`, `custom_emojis`) each
 * carry their own policy underneath it as the backstop.
 *
 * THERE IS NO `secure` COLUMN. Discourse had one; it was `false` on all 76
 * migrated rows and the media resolver never read it, because the tier is
 * DERIVED per request from whatever references the upload — which is what
 * makes the endpoint store-agnostic. It was dropped by drizzle/0011 (spec
 * §6.1 ruling 11) rather than left to be mistaken for the authority.
 *
 * THE LOOKUPS MOVED. `/theta/media/:id` names a ROW, and the two legacy paths
 * that name BYTES — `/uploads/short-url/<base62>.<ext>` and
 * `/uploads/default/original/1X/<sha1>.<ext>` — resolve through
 * `src/data/media.ts`, which answers with a row AND a verdict in one statement.
 * Two members who upload the same photo are two rows sharing one sha1 (the
 * uniqueness Discourse had was dropped on purpose — see the schema comment), so
 * a hash lookup has to consider all of them and pick one the viewer may have;
 * see the note there.
 */

/**
 * IS THE FILE FINISHED? — `theta-internal/port/media-pipeline.md` §3.2, drizzle/0025
 *
 * A THREE-STATE MACHINE WITH EXACTLY TWO TRANSITIONS:
 *
 *     (row created ready)                     ← everything today
 *     (row created processing) → ready        ← the job produced a file
 *                              → failed       ← the job could not
 *
 * There is no path back out of `ready` or `failed`, and none into
 * `processing` after the insert. `finishProcessing` is the only writer of the
 * column after `createUpload`, and it says so in a WHERE clause rather than in
 * a comment.
 *
 * `processing` MEANS THE BYTES ON `url` ARE NOT THE ONES WE WILL SERVE. The
 * row describes the member's original while the job works.
 *
 * IT DOES NOT MEAN "NOT ATTACHABLE" ANY MORE (OSO-490, which reverses D1).
 * §3.4's composer no longer waits: the file may be attached while it encodes
 * and the POST is what waits, held back by `posts.published_at` /
 * `messages.published_at` until `settleReferrers` publishes it. `failed` is
 * still refused at attach time — see `contentRepo.findUploads`.
 *
 * `failed` IS A REFUSAL, NOT A FALLBACK (§3.5). The alternative — keep the row
 * `ready` and serve the original — is exactly OSO-437's symptom: a file that
 * plays on the phone it came from and shows a black rectangle everywhere else.
 * A `failed` row is left for the reaper; nothing references it, so
 * `expiresUnusedAt` collects it like any other unused upload.
 *
 * NOTHING IN THIS SLICE EVER WRITES `processing`. There is no transcoder yet,
 * so every upload is `ready` on arrival — `needsProcessing()` in
 * `src/modules/uploads/processing.ts` is the one seam that changes when one
 * lands.
 */
export const UPLOAD_STATUSES = ["ready", "processing", "failed"] as const;

export type UploadStatus = (typeof UPLOAD_STATUSES)[number];

/**
 * Which pipeline owns the bytes — OSO-645 V2, drizzle/0049. `local` is the
 * SeaweedFS/S3 store via `url`; `bunny` is Bunny Stream via `externalId`.
 * Closed by the `uploads_host_known` check, read only through this type.
 */
export const UPLOAD_HOSTS = ["local", "bunny"] as const;

export type UploadHost = (typeof UPLOAD_HOSTS)[number];

export interface UploadRow {
  id: number;
  userId: number | null;
  sha1: string;
  originalFilename: string;
  url: string;
  extension: string | null;
  contentType: string | null;
  filesize: number;
  width: number | null;
  height: number | null;
  thumbnailWidth: number | null;
  thumbnailHeight: number | null;
  /**
   * WHAT THE UPLOADER SAID THIS FILE WAS FOR (spec §1.11 / D16), declared at
   * write time so an ACL exists before any FK points at the row.
   *
   * `legacy` is the value on every migrated row and every `/theta`-era upload:
   * they were created before the vocabulary existed and there is no honest
   * scope to invent for them. It is a real value rather than NULL so that a
   * scope comparison is a comparison and never a three-valued one — see
   * drizzle/0015.
   */
  scopeType: string;
  /**
   * The group, conversation or (future) subject id the scope names. `null` for
   * the scopes that name nothing — `avatar`, `feedback`, `legacy`.
   */
  scopeId: number | null;
  /**
   * WHETHER THE FILE IS FINISHED — `theta-internal/port/media-pipeline.md` §3.2.
   *
   * `ready` unless a job still has to replace the bytes (`processing`) or
   * failed trying (`failed`). See `UploadStatus`.
   */
  status: UploadStatus;
  /** Which pipeline owns the bytes (drizzle/0049). See `UploadHost`. */
  host: UploadHost;
  /** The Bunny video GUID; `null` on every `local` row. */
  externalId: string | null;
  /** First status-4 sighting; the sweep's clock for a stuck ladder (OSO-714). */
  bunnyFirstResolutionAt: Date | null;
  /** A ready video's length in whole seconds (drizzle/0110, OSO-1158). */
  durationSeconds: number | null;
  /**
   * Where a cover's square slice sits, 0-100 along its longer side; `null` is
   * the centre (drizzle/0141, OSO-1429). Read by the `sq96`/`sq192` variants.
   */
  squareAt: number | null;
  /**
   * When the file was stored. On the wire it is `Upload.createdAt`, and it is
   * the base of `expiresUnusedAt` — §1.11's 24-hour reaping window is measured
   * from here, so a composer holding an id knows how long it has.
   */
  createdAt: Date;
}

const columns = {
  id: uploads.id,
  userId: uploads.userId,
  sha1: uploads.sha1,
  originalFilename: uploads.originalFilename,
  url: uploads.url,
  extension: uploads.extension,
  contentType: uploads.contentType,
  filesize: uploads.filesize,
  width: uploads.width,
  height: uploads.height,
  thumbnailWidth: uploads.thumbnailWidth,
  thumbnailHeight: uploads.thumbnailHeight,
  scopeType: uploads.scopeType,
  scopeId: uploads.scopeId,
  status: uploads.status,
  host: uploads.host,
  externalId: uploads.externalId,
  bunnyFirstResolutionAt: uploads.bunnyFirstResolutionAt,
  durationSeconds: uploads.durationSeconds,
  squareAt: uploads.squareAt,
  createdAt: uploads.createdAt,
} as const;

export interface NewUpload {
  userId: number;
  sha1: string;
  originalFilename: string;
  url: string;
  extension: string | null;
  contentType: string | null;
  filesize: number;
  width: number | null;
  height: number | null;
  /**
   * §1.11: declared by the caller, AUTHORIZED before this insert runs.
   *
   * `"legacy"` is accepted as well as the seven real scopes, and only the
   * `/theta` upload endpoint passes it: that endpoint has no field to carry a
   * scope, so inventing one would make a claim its caller never made. See
   * `UploadScope` for why `legacy` is a real value rather than NULL.
   */
  scopeType: UploadScope | "legacy";
  scopeId: number | null;
  /**
   * OMITTED MEANS `ready`, which is what every caller in this codebase wants
   * today: `POST /uploads` stores final bytes inside the request, so the row
   * describes a servable file the moment it exists.
   *
   * A caller passes `processing` when — and only when — it has ALSO arranged
   * for something to finish the work (§3.2: store the original at a staging
   * key, insert, enqueue). A `processing` row with no job behind it is a file
   * that never becomes attachable and a composer that spins until it times
   * out.
   */
  status?: UploadStatus;
  /**
   * OMITTED MEANS `local`, which every caller but the Bunny video branch of
   * `POST /uploads/video` wants. A `bunny` insert names its `externalId` in
   * the same statement — a bunny row without a GUID is unfindable by the
   * webhook and unpollable by the sweep, so the two travel together.
   */
  host?: UploadHost;
  externalId?: string | null;
  /** A cover's square (OSO-1429). Omitted is `null`, the centre. */
  squareAt?: number | null;
}

/**
 * One row per upload EVENT, not per distinct file.
 *
 * Discourse had a UNIQUE index on `sha1` and reused the existing row when two
 * members uploaded the same photo, which made the second member's upload
 * silently owned by the first. The schema dropped that uniqueness deliberately;
 * this insert is what makes the decision real.
 */
export async function createUpload(
  ctx: DataContext,
  input: NewUpload,
): Promise<UploadRow> {
  const [row] = await ctx.tx.insert(uploads).values(input).returning(columns);
  return row!;
}

/**
 * A NEW UPLOAD ROW FOR BYTES ALREADY STORED (OSO-1530): the viewer's own emoji
 * moved to another group. The store is content-addressed, so this is exactly
 * the row `POST /uploads` would write for the same file uploaded again (one
 * row per upload EVENT, see `createUpload`), minted for the new scope and
 * owned by `userId`. The caller authorizes the scope and the source.
 */
export async function copyUpload(
  ctx: DataContext,
  source: UploadRow,
  input: { userId: number; scopeType: UploadScope; scopeId: number },
): Promise<UploadRow> {
  return createUpload(ctx, {
    userId: input.userId,
    sha1: source.sha1,
    originalFilename: source.originalFilename,
    url: source.url,
    extension: source.extension,
    contentType: source.contentType,
    filesize: source.filesize,
    width: source.width,
    height: source.height,
    scopeType: input.scopeType,
    scopeId: input.scopeId,
  });
}

/*
 * `findBySha1()` AND `findByUrl()` USED TO LIVE HERE, and both are deleted with
 * their callers.
 *
 * Each returned THE NEWEST ROW for a content hash or a storage path, which was
 * harmless while nothing was authorized: the bytes are identical by definition,
 * so "which of the rows sharing this hash" did not matter. Under authorization
 * it matters completely — a member's own composer preview would 404 the moment
 * somebody else uploaded the same photo, because the newest row would be theirs.
 *
 * `src/data/media.ts` resolves the candidate SET for those two lookups
 * (`resolveMediaBySha1`, `resolveMediaByUrl`) and returns the first row the
 * viewer may actually have, with the verdict attached. Reintroducing a
 * newest-row-wins lookup would reintroduce that bug.
 */

export async function findById(
  ctx: DataContext,
  id: number,
): Promise<UploadRow | null> {
  const rows = await ctx.tx
    .select(columns)
    .from(uploads)
    .where(eq(uploads.id, id))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * The upload a valid signed URL names, unless what it was on has been deleted
 * (drizzle/0215, GHSA-wccx-7mpp-r2gp). The signature says the link was handed
 * out; it cannot say the file is still there to be handed out. `null` for
 * both, so the route answers the one 404 it has.
 */
export async function findForSignedUrl(
  ctx: DataContext,
  id: number,
): Promise<UploadRow | null> {
  const rows = await ctx.tx
    .select(columns)
    .from(uploads)
    .where(
      and(
        eq(uploads.id, id),
        sql`CASE WHEN ${uploads.detachedAt} IS NULL THEN true ELSE app_upload_in_use(${uploads.id}) END`,
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Finish a processing upload — the only writer of `status` after the insert.
 *
 * `UPDATE … WHERE id = $1 AND status = 'processing'`, and the boolean is
 * WHETHER THIS CALL WON. That predicate is the whole idempotency story and it
 * is a database predicate rather than a read-then-write, which is the rule
 * `modules/notifications/jobs.ts` already imposes on every job in this service:
 * a job that runs twice — pg-boss retries, a hand-requeued id, two workers —
 * must be harmless, and "read the status, decide, then write" is not, because
 * the two statements are not one.
 *
 * So a second run gets `false` and does nothing. So does a run against a row
 * the reaper has already collected (the member closed the composer), and so
 * does a `ready` row somebody tries to re-open. The caller's answer to `false`
 * is to stop, never to retry: there is nothing left to finish.
 *
 * IT REWRITES THE BYTES' DESCRIPTION IN THE SAME STATEMENT. The transcode job
 * has to move `sha1`, `url`, `extension`, `content_type`, `filesize`, `width`
 * and `height` onto the MP4 it produced (§3.2 — the row ends up describing the
 * file we serve, exactly as HEIC→JPEG already does inside the request), and
 * that is the `media` argument. It is deliberately NOT a second function: two
 * statements means one of them can win the race and the other can lose the
 * columns, which is a `ready` row still pointing at the staging object — a
 * video that 404s, in the one state nothing re-checks.
 *
 * The patch is meaningless on the `failed` path (there are no new bytes), so
 * the failure call passes none and this becomes exactly the statement above.
 */
export interface ProcessedMedia {
  sha1: string;
  url: string;
  /** Nullable because the column is: an upload may have no extension at all. */
  extension: string | null;
  contentType: string | null;
  filesize: number;
  width: number | null;
  height: number | null;
  /**
   * The video's length in whole seconds (OSO-1158). Optional: the audio
   * passthrough has no video to measure, and omitting it leaves the column as
   * it was.
   */
  durationSeconds?: number | null;
}

export async function finishProcessing(
  ctx: DataContext,
  uploadId: number,
  outcome: Exclude<UploadStatus, "processing">,
  media?: ProcessedMedia,
): Promise<boolean> {
  const rows = await ctx.tx
    .update(uploads)
    .set({ status: outcome, ...(media ?? {}) })
    .where(and(eq(uploads.id, uploadId), eq(uploads.status, "processing")))
    .returning({ id: uploads.id });
  return rows.length > 0;
}

/**
 * The stuck ones — uploads a worker started and never came back to (OSO-490).
 *
 * A transcode that is never finished leaves the post that carries it
 * unpublished forever, and the author is told nothing: the composer no longer
 * waits, so there is no client-side timeout left to catch it. §2's five-minute
 * timeout in `useAttachments` is exactly what this replaces.
 *
 * The caller's number (`STUCK_AFTER_MINUTES` in modules/uploads/transcode.ts,
 * two hours since OSO-1450) has room in it on purpose: it covers a 4 GB clip
 * queued behind another and then encoded. Anything past it is a worker that
 * died mid-encode, a queue nobody is draining, or a row whose job was never
 * enqueued at all; none of those recover on their own.
 *
 * IDS ONLY. The sweep marks each one `failed` through `finishProcessing`, so
 * the `WHERE status = 'processing'` predicate that makes every other
 * transition idempotent applies to this one too: a row a worker finishes
 * between this read and that write is left exactly as the worker left it.
 */
export async function stuckProcessingIds(
  ctx: DataContext,
  olderThanMinutes: number,
): Promise<number[]> {
  const rows = await ctx.tx
    .select({ id: uploads.id })
    .from(uploads)
    .where(
      and(
        eq(uploads.status, "processing"),
        /**
         * LOCAL ROWS ONLY (OSO-652). The reasoning above is anchored on OUR
         * worker's own run timeout; a Bunny video is
         * encoded on Bunny's shared queue, which is documented as best-effort
         * and was measured at ~27 minutes for a 30-second clip on a quiet
         * day. Timing those rows out here would fail uploads that are merely
         * queued. They get their own sweep — `bunnyProcessingRows`, which
         * asks Bunny for the truth instead of a clock.
         */
        eq(uploads.host, "local"),
        // OSO-1450: a TUS row whose bytes are still arriving is not stuck — the
        // member may be on a slow line for an hour. Its clock starts when the
        // last byte lands (`finishTusBytes`); before that `runTusSweepJob` owns it.
        sql`(${uploads.externalId} IS NULL OR ${uploads.externalId} NOT LIKE 'tus:%')`,
        sql`${uploads.createdAt} < now() - make_interval(mins => ${olderThanMinutes})`,
      ),
    );
  return rows.map((row) => row.id);
}

/**
 * Age in seconds of the oldest upload waiting on OUR processing, or null when
 * there is none — `theta_uploads_processing_oldest_seconds` (OSO-1450). A
 * video waiting or encoding, and the post or message waiting on it, is never
 * older than this, so the "slow processing" and "unpublished media" alerts
 * both read it.
 *
 * The stuck sweep's own predicate, so the two agree on what "waiting" means:
 * local rows only (a Bunny row waits on Bunny, up to a day for an abandoned
 * one, and has its own sweep), and not a TUS row whose bytes are still
 * arriving (`external_id LIKE 'tus:%'`, stage 2): that is the member's uplink,
 * not our queue. So the alerts can be loaded while prod is on Bunny.
 */
export async function oldestProcessingAge(ctx: DataContext): Promise<number | null> {
  const [row] = await ctx.tx
    .select({
      seconds: sql<number | null>`extract(epoch from now() - min(${uploads.createdAt}))::float8`,
    })
    .from(uploads)
    .where(
      and(
        eq(uploads.status, "processing"),
        eq(uploads.host, "local"),
        sql`(${uploads.externalId} IS NULL OR ${uploads.externalId} NOT LIKE 'tus:%')`,
      ),
    );
  return row?.seconds == null ? null : Number(row.seconds);
}

/**
 * The webhook's guid -> row lookup (OSO-652). NEWEST FIRST AND ONE ROW: the
 * guid is minted by Bunny per video and only ever written by
 * `POST /uploads/video`, but an idempotent replay that lost its `once()` row
 * could write it twice — in which case the newest row is the one the caller
 * holds. Uses `uploads_external_id_idx` (drizzle/0049).
 */
export async function findByExternalId(
  ctx: DataContext,
  externalId: string,
): Promise<UploadRow | null> {
  const rows = await ctx.tx
    .select(columns)
    .from(uploads)
    .where(eq(uploads.externalId, externalId))
    // The newest row — by id until OSO-883 made ids random.
    .orderBy(desc(uploads.createdAt), desc(uploads.id))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Bunny rows still `processing` after a grace period — the poll half of V5
 * (OSO-645). FULL ROWS, not ids: the sweep needs `externalId` to ask Bunny
 * and `createdAt` to decide whether an upload that never finished its TUS
 * transfer has been abandoned. The grace period only keeps the sweep from
 * racing the webhook on a fresh upload; it is NOT a timeout — the sweep
 * applies whatever status Bunny reports, however old the row.
 */
/**
 * Stamp "Bunny has written the first rendition" — once, on the first status-4
 * sighting (OSO-714). `IS NULL` keeps it the FIRST sighting: Bunny delivers
 * most events twice and the sweep may see the same 4 on several ticks, and a
 * column that moved forward each time would push the safety net's deadline
 * away exactly as long as the video stayed stuck.
 */
export async function markBunnyFirstResolution(
  ctx: DataContext,
  id: number,
  at: Date,
): Promise<void> {
  await ctx.tx
    .update(uploads)
    .set({ bunnyFirstResolutionAt: at })
    .where(and(eq(uploads.id, id), isNull(uploads.bunnyFirstResolutionAt)));
}

export async function bunnyProcessingRows(
  ctx: DataContext,
  olderThanMinutes: number,
): Promise<UploadRow[]> {
  return ctx.tx
    .select(columns)
    .from(uploads)
    .where(
      and(
        eq(uploads.status, "processing"),
        eq(uploads.host, "bunny"),
        sql`${uploads.createdAt} < now() - make_interval(mins => ${olderThanMinutes})`,
      ),
    );
}

/**
 * SQL: the row is stamped for the reaper (drizzle/0060). `infinity` is a custom
 * emoji's image, kept for good, which is never a video but is excluded so the
 * predicate means exactly "about to be reaped".
 */
const beingReaped = sql`(${uploads.reapAfter} IS NOT NULL AND ${uploads.reapAfter} <> 'infinity')`;

/**
 * Every upload still on Bunny, oldest first — what the stage 4 migration
 * enqueues from (OSO-1450). Ids, guids, statuses, and whether the reaper is
 * about to delete the row (`reaping`): the migration leaves those to it, since
 * it deletes the row and the Bunny video together. `external_id IS NOT NULL`
 * is always true of a bunny row (they are inserted together) and lets this
 * use `uploads_external_id_idx`.
 */
export async function bunnyRowsForMigration(
  ctx: DataContext,
): Promise<{ id: number; externalId: string; status: UploadStatus; reaping: boolean }[]> {
  const rows = await ctx.tx
    .select({
      id: uploads.id,
      externalId: uploads.externalId,
      status: uploads.status,
      reaping: sql<boolean>`${beingReaped}`,
    })
    .from(uploads)
    .where(and(eq(uploads.host, "bunny"), sql`${uploads.externalId} IS NOT NULL`))
    .orderBy(uploads.createdAt, uploads.id);
  return rows.map((r) => ({
    id: r.id,
    externalId: r.externalId!,
    status: r.status,
    reaping: Boolean(r.reaping),
  }));
}

/** Whether any row's bytes are addressed by this sha1 — before deleting an orphan copy. */
export async function sha1InUse(ctx: DataContext, sha1: string): Promise<boolean> {
  const rows = await ctx.tx
    .select({ id: uploads.id })
    .from(uploads)
    .where(eq(uploads.sha1, sha1))
    .limit(1);
  return rows.length > 0;
}

/** Uploads still on Bunny per status, for `theta_bunny_videos_left` (OSO-1450). */
export async function bunnyRowsLeft(
  ctx: DataContext,
): Promise<{ status: string; count: number }[]> {
  const rows = await ctx.tx
    .select({ status: uploads.status, count: sql<number>`count(*)::int` })
    .from(uploads)
    .where(and(eq(uploads.host, "bunny"), sql`${uploads.externalId} IS NOT NULL`))
    .groupBy(uploads.status);
  return rows.map((r) => ({ status: r.status, count: Number(r.count) }));
}

/**
 * Move one upload off Bunny, in ONE statement (OSO-1450 stage 4): `host` to
 * `local`, `external_id` to NULL and, for a `ready` row, the description of
 * the MP4 we now store in its place. Without `media` it is the `failed` arm:
 * no bytes, nothing to describe, and the status stays `failed`.
 *
 * Status is NOT written. The row was `ready` (and published) or `failed`
 * (and its member told), and stays exactly that: this is a change of where
 * the bytes live, never a transition of the state machine, so nothing
 * settles, publishes or notifies off it.
 *
 * The WHERE names the guid and the status the caller read, and that the
 * reaper has not stamped the row; the boolean is whether this call moved it.
 * A second run, a row the reaper deleted or stamped meanwhile, gets `false`,
 * as `finishProcessing` does.
 */
export async function moveBunnyToLocal(
  ctx: DataContext,
  uploadId: number,
  guid: string,
  media: (ProcessedMedia & { durationSeconds: number | null }) | null,
): Promise<boolean> {
  const rows = await ctx.tx
    .update(uploads)
    .set({ host: "local", externalId: null, ...(media ?? {}) })
    .where(
      and(
        eq(uploads.id, uploadId),
        eq(uploads.host, "bunny"),
        eq(uploads.externalId, guid),
        eq(uploads.status, media ? "ready" : "failed"),
        // A row the reaper has stamped meanwhile is the reaper's (review of
        // #897, S4): it deletes the row and the Bunny video together.
        sql`NOT ${beingReaped}`,
      ),
    )
    .returning({ id: uploads.id });
  return rows.length > 0;
}

export async function findManyByIds(
  ctx: DataContext,
  ids: number[],
): Promise<UploadRow[]> {
  if (ids.length === 0) return [];
  return ctx.tx.select(columns).from(uploads).where(inArray(uploads.id, ids));
}

/**
 * Point a user's avatar at an upload they own.
 *
 * `PUT /u/:username/preferences/avatar/pick.json` was a CORE Discourse
 * endpoint the frontend called (`next-app/lib/api/profiles.ts#pickAvatar`),
 * and it appeared nowhere in `plugin.rb` — which is why it was missing from
 * `theta-internal/port/ROUTE-INVENTORY.md` and why nothing in the port answered it.
 * Without it the avatar upload succeeded and then did nothing. See quirk U6.
 * The v1 surface is `PATCH /me`, keyed on the viewer's session rather than on
 * a handle in the path (O-22).
 *
 * Returns false when the upload does not exist, so the route can answer 422
 * rather than storing a dangling id.
 */
export async function setAvatar(
  ctx: DataContext,
  userId: number,
  uploadId: number | null,
): Promise<boolean> {
  if (uploadId != null) {
    const exists = await ctx.tx
      .select({ id: uploads.id })
      .from(uploads)
      .where(and(eq(uploads.id, uploadId), eq(uploads.userId, userId)))
      .limit(1);
    if (exists.length === 0) return false;
  }
  await ctx.tx
    .update(users)
    .set({ avatarUploadId: uploadId })
    .where(eq(users.id, userId));
  forgetSessionsOf(ctx.tx, userId);
  return true;
}

/*
 * The scope — write-time authorization for a file that has no references yet.
 *
 * Spec §1.11 / D16: an upload DECLARES what it is for, and the declaration is
 * authorized before the bytes get a row. Until it is referenced, an upload has
 * no visibility of its own to derive (`src/data/media.ts` — "an upload has no
 * visibility of its own"), so the window between `POST /uploads` and the write
 * that consumes it is the one moment where an ACL has to be asserted rather
 * than inherited.
 *
 * THE VOCABULARY IS FROZEN, lower_snake_case, and every value here is consumed
 * by a domain that has not landed yet (custom emoji, feedback, group and event
 * covers). Adding a value later is additive; RENAMING one is a breaking
 * contract change, because the value is on the wire in `Upload.scope.type` and
 * in `uploads.scope_type` on every row already written.
 */
export type UploadScope =
  /** A file destined for a post, a comment or a group's media in that group. */
  | "group"
  /** The uploader's own profile picture. Names no subject. */
  | "avatar"
  /** A DM attachment, in one conversation. */
  | "conversation"
  /** A file to be published into a group's document tab. */
  | "document"
  /** The feedback dialog's voice note or screenshot. Names no subject. */
  | "feedback"
  /** A group's custom emoji image. */
  | "emoji"
  /** A group's or an event's cover image, in that group. */
  | "cover"
  /**
   * The uploader's OWN profile cover image. Names no subject, exactly like
   * `avatar`.
   *
   * ADDED AFTER THE VOCABULARY WAS FROZEN (orchestrator ruling, batch-1
   * review), and the gap it closes is concrete: `cover` is group/event-scoped,
   * so `canWriteToScope("cover", null)` is `false` BY CONSTRUCTION and
   * `PATCH /me {coverUploadId}` had no legal scope to declare at all. A
   * personal cover is the uploader's own property in the same way their avatar
   * is, so it authorizes the same way — owner only, no group.
   */
  | "profile_cover"
  /**
   * OSO-1643: a file for a post or comment in a GROUPLESS event's discussion,
   * in that event. Its people are no group's members, so `group` (an active
   * membership) has nothing to ask; this asks what the discussion does.
   */
  | "event"
  /**
   * OSO-1643: a groupless event's cover. Names no subject, like
   * `profile_cover`: the event may not exist yet, and no group is its host.
   */
  | "event_cover"
  /**
   * OSO-2326: a file for a "Nyheder fra Theta" post (a site admin's) or a
   * comment under one (any signed-in member's, D6). Names no subject: the
   * blog's group has no members to ask, and the post may not exist yet.
   * The post and comment writes then decide whether it may be attached there.
   */
  | "theta_news";

/**
 * MAY THIS VIEWER UPLOAD INTO THIS SCOPE?
 *
 * One function for all seven, so the check is not re-derived per call site —
 * which is what the documents repository's own `viewerMembership` (a group
 * check living three files from the others) and `dmsRepo`'s participant reads
 * would otherwise become, drifting apart. That `viewerMembership` is gone: its
 * last caller died with `/theta` at Step 4 and this is what took its place.
 *
 * The group-shaped scopes ask for an ACTIVE MEMBERSHIP ROW and nothing weaker.
 * Not `effectiveMembership` — an inherited parent admin may moderate a
 * sub-group they never joined and may not participate in it, which is exactly
 * the distinction the RLS WRITE policies draw (`app_is_active_member`) and the
 * one `groupCapabilities()` already publishes.
 *
 * `conversation` asks for an UNDEPARTED participant row (`state <> 'left'`) —
 * `conversationReadable`, not `conversationVisible`. A participant who leaves
 * keeps their row so history stays attributable; letting them keep uploading
 * into the conversation would be the same leak `src/db/visibility.ts` names.
 *
 * Anonymous is refused everywhere: an upload endpoint with no session is free
 * storage for the internet, and there is nowhere for an anonymous file to go.
 */
export async function canWriteToScope(
  ctx: DataContext,
  scope: UploadScope,
  target: number | null,
): Promise<boolean> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return false;

  switch (scope) {
    case "avatar":
    case "feedback":
    case "profile_cover":
    case "event_cover":
    case "theta_news":
      /**
       * Names no subject, so the only authorization is "is there a viewer" —
       * these three are the uploader's own property and nobody else's.
       * `profile_cover` is here rather than with `cover` precisely because
       * `cover` demands an active membership in the group whose cover it is,
       * which a PERSONAL cover has no group to satisfy.
       *
       * A target here is a caller who has misunderstood the scope, and
       * accepting it would store a scope_id nothing can ever match.
       */
      return target == null;

    case "group":
    case "document":
    case "emoji":
    case "cover": {
      if (target == null) return false;
      const rows = await ctx.tx
        .select({ ok: sql<number>`1` })
        .from(memberships)
        .where(
          and(
            eq(memberships.groupId, target),
            eq(memberships.userId, viewer),
            eq(memberships.status, "active"),
          ),
        )
        .limit(1);
      return rows.length > 0;
    }

    case "event": {
      // OSO-1643: whoever may write in the groupless event's discussion (D6).
      if (target == null) return false;
      const rows = await ctx.tx.execute<{ ok: boolean }>(sql`
        SELECT (EXISTS (SELECT 1 FROM events uev
                         WHERE uev.id = ${target} AND uev.groupless AND uev.deleted_at IS NULL)
                AND (${eventAttendee(sql`${target}::bigint`, viewer)}
                     OR ${grouplessOrganizer(sql`${target}::bigint`, viewer)})) AS ok`);
      return rows[0]?.ok === true;
    }

    case "conversation": {
      if (target == null) return false;
      const rows = await ctx.tx
        .select({ ok: sql<number>`1` })
        .from(conversationParticipants)
        .where(
          and(
            eq(conversationParticipants.conversationId, target),
            eq(conversationParticipants.userId, viewer),
            ne(conversationParticipants.state, "left"),
          ),
        )
        .limit(1);
      return rows.length > 0;
    }
  }
}

/**
 * DOES ANY FOREIGN KEY POINT AT THIS UPLOAD?
 *
 * `expiresUnusedAt` on the wire is `createdAt + 24h` while the answer is no,
 * and `null` once it is yes (§1.11: "an upload with no FK pointing at it after
 * 24 h is reapable … a real FK keeps it"). The first eight inbound references
 * were previously enumerated ONLY inside `data/media.ts#referencedAndVisible`,
 * mixed with the visibility predicate; this is the same columns with no
 * viewer in them at all, because "is anything using this file" is not a
 * question about who is asking.
 *
 * THE LIST IS THE CONTRACT, SO ADDING A REFERENCE MEANS ADDING A LINE TO
 * `referencedSql` BELOW — the reaper deletes whatever it does not name — and
 * one to `app_upload_in_use` (drizzle/0215), which the signed media route asks.
 * `feedbacks.voice_upload_id` and `feedback_uploads.upload_id` (drizzle/0019)
 * were the proof: both foreign keys were added with NO `ON DELETE` clause —
 * deliberately, so a reaper's DELETE is REFUSED rather than nulling a
 * submission out from under a triaging admin — while this function still
 * enumerated eight tables. `GET /uploads/{id}` therefore published
 * `expiresUnusedAt: createdAt + 24h` for a screenshot the database will not
 * let anybody delete: the contract and the constraint said opposite things
 * about the same file. A missing clause here is silent in exactly that way —
 * no error, a plausible timestamp, and a wrong one.
 *
 * VIEWER-FREE ON PURPOSE, and it leaks nothing: it is only ever called for an
 * upload the caller has already been authorized to read, and it answers a
 * boolean about the FILE rather than about the referencing rows.
 *
 * Called for ONE upload at a time (the `Upload` resource), never per row of a
 * page — a batched version would belong beside `publicTierFor` in data/media.ts.
 *
 * IT RUNS UNDER RLS, so a reference the VIEWER may not see does not count —
 * a DM attachment answers `false` for anybody who is not in the conversation.
 * That is deliberate rather than tolerated: this feeds `expiresUnusedAt`,
 * which is a STATEMENT OF THE REAPER'S CONTRACT and not its input (the reaper
 * is FK-based — see the schema comment on `uploads`). The failure mode is a
 * caller being told a file expires when it does not, which costs nothing; the
 * alternative, a SECURITY DEFINER probe, would answer "something you cannot
 * see is using this file", which is a fact about other people's rows.
 */
export async function isReferenced(
  ctx: DataContext,
  uploadId: number,
): Promise<boolean> {
  const rows = await ctx.tx.execute(sql`
    SELECT 1 AS ok FROM uploads u
     WHERE u.id = ${uploadId} AND ${referencedSql}
     LIMIT 1`);
  return (rows as unknown as unknown[]).length > 0;
}

/**
 * THE REFERENCE LIST, correlated on `u` (an `uploads` row) — the one spelling
 * `isReferenced` and the reaper share. Under RLS (`isReferenced`) it sees what
 * the viewer sees; on the system context (the reaper) it sees everything.
 *
 * THE LAST TWO ARE NOT FOREIGN KEYS. `feedbacks.voice_url` / `image_urls` are
 * the pre-0019 feedback attachments, bare `/uploads/…` paths the admin triage
 * screen still opens (src/modules/feedback/serialize-admin.ts), so a file one
 * of those rows names is referenced like any other. Deleting an account
 * deletes its feedback (drizzle/0210), which frees its files for the reaper.
 */
const referencedSql = sql`(
     EXISTS (SELECT 1 FROM users ref WHERE ref.avatar_upload_id = u.id)
  OR EXISTS (SELECT 1 FROM user_profiles ref WHERE ref.cover_image_id = u.id)
  OR EXISTS (SELECT 1 FROM groups ref WHERE ref.cover_image_id = u.id)
  OR EXISTS (SELECT 1 FROM events ref WHERE ref.cover_image_id = u.id)
  OR EXISTS (SELECT 1 FROM post_attachments ref WHERE ref.upload_id = u.id)
  OR EXISTS (SELECT 1 FROM message_attachments ref WHERE ref.upload_id = u.id)
  OR EXISTS (SELECT 1 FROM documents ref WHERE ref.upload_id = u.id)
  OR EXISTS (SELECT 1 FROM custom_emojis ref WHERE ref.upload_id = u.id)
  OR EXISTS (SELECT 1 FROM feedbacks ref WHERE ref.voice_upload_id = u.id)
  OR EXISTS (SELECT 1 FROM feedback_uploads ref WHERE ref.upload_id = u.id)
  OR EXISTS (SELECT 1 FROM feedbacks ref
              WHERE ref.voice_url = u.url OR u.url = ANY (ref.image_urls))
)`;

/* the reaper — OSO-701, run by `runPurgeExpiredDataJob` on the system context */

/**
 * STAMP what nothing references: `reap_after = now + grace` on up to `limit`
 * unstamped rows. A `processing` row is left alone — its job still owns it,
 * and the stuck-upload sweep settles it first.
 */
export async function stampUnreferencedForJob(
  ctx: DataContext,
  reapAfter: Date,
  limit: number,
): Promise<number> {
  const rows = await ctx.tx.execute(sql`
    UPDATE uploads SET reap_after = ${reapAfter.toISOString()}::timestamptz
     WHERE id IN (
       SELECT u.id FROM uploads u
        WHERE u.reap_after IS NULL AND u.status <> 'processing'
          AND NOT ${referencedSql}
        LIMIT ${limit})
    RETURNING id`);
  return (rows as unknown as unknown[]).length;
}

/**
 * UN-stamp what is referenced again — a stamp is a claim about today. Never
 * `infinity`: that is a custom emoji's image, kept for good (drizzle/0060).
 */
export async function unstampReferencedForJob(
  ctx: DataContext,
  limit: number,
): Promise<number> {
  const rows = await ctx.tx.execute(sql`
    UPDATE uploads SET reap_after = NULL
     WHERE id IN (
       SELECT u.id FROM uploads u
        WHERE u.reap_after IS NOT NULL AND u.reap_after <> 'infinity'
          AND ${referencedSql}
        LIMIT ${limit})
    RETURNING id`);
  return (rows as unknown as unknown[]).length;
}

export interface ReapableUpload {
  id: number;
  sha1: string;
  url: string;
  extension: string | null;
  host: UploadHost;
  externalId: string | null;
  /** A cover's square (OSO-1429): its rendition keys carry the position. */
  squareAt: number | null;
}

/**
 * Rows whose stamp has passed and that are STILL unreferenced, oldest stamp
 * first, after `afterId` — the reaper pages by id so a row it could not
 * finish (its store or Bunny said no) is not handed back in the same run.
 */
export async function dueForReapForJob(
  ctx: DataContext,
  now: Date,
  afterId: number,
  limit: number,
): Promise<ReapableUpload[]> {
  const rows = await ctx.tx.execute<{
    id: string | number;
    sha1: string;
    url: string;
    extension: string | null;
    host: UploadHost;
    external_id: string | null;
    square_at: number | null;
  }>(sql`
    SELECT u.id, u.sha1, u.url, u.extension, u.host, u.external_id, u.square_at
      FROM uploads u
     WHERE u.reap_after <= ${now.toISOString()}::timestamptz AND u.id > ${afterId}
       AND u.status <> 'processing'
       AND NOT ${referencedSql}
     ORDER BY u.id
     LIMIT ${limit}`);
  return [...rows].map((r) => ({
    id: Number(r.id),
    sha1: r.sha1,
    url: r.url,
    extension: r.extension,
    host: r.host,
    externalId: r.external_id,
    squareAt: r.square_at,
  }));
}

/**
 * Do the BYTES outlive this row? Two members uploading the same photo are two
 * rows on one storage key (the sha1), and a Bunny GUID is one video however
 * many rows name it. True when some OTHER row still does.
 */
export async function bytesSharedForJob(
  ctx: DataContext,
  row: ReapableUpload,
): Promise<boolean> {
  // A staging object is per upload since OSO-1450 (the quarantine token, or
  // stage 2's random name), so another row with the same sha1 never shares
  // it; asking would leak a lost upload's bytes for good.
  if (row.host === "local" && row.url.startsWith("/uploads/default/staging/")) return false;
  const rows = await ctx.tx.execute(sql`
    SELECT 1 FROM uploads
     WHERE id <> ${row.id}
       AND ${row.host === "bunny" ? sql`external_id = ${row.externalId}` : sql`sha1 = ${row.sha1}`}
     LIMIT 1`);
  return (rows as unknown as unknown[]).length > 0;
}

/** Delete the row, if it is still unreferenced. False when something won the race. */
export async function deleteIfUnreferencedForJob(
  ctx: DataContext,
  id: number,
): Promise<boolean> {
  const rows = await ctx.tx.execute(sql`
    DELETE FROM uploads u
     WHERE u.id = ${id} AND u.reap_after <> 'infinity' AND NOT ${referencedSql}
    RETURNING u.id`);
  return (rows as unknown as unknown[]).length > 0;
}

/* -------------------------------------------- our own TUS upload (OSO-1450) */

/**
 * A `host='local'` row whose bytes are still arriving over TUS carries
 * `external_id = 'tus:<state>'`, where `<state>` is the store's handle on the
 * half-written object (the S3 multipart UploadId, or the local driver's random
 * file name part); `tus:` alone until the client's create opens one.
 * The marker is what keeps the row out of the thirty-minute stuck sweep while
 * the member is still sending, and it goes back to NULL the moment the last
 * byte lands. See `modules/uploads/tus.ts`.
 */
export const TUS_MARKER = "tus:";

/** Record the store handle the client's create opened; only the first create's sticks. */
export async function setTusState(
  ctx: DataContext,
  uploadId: number,
  state: string,
): Promise<boolean> {
  const rows = await ctx.tx
    .update(uploads)
    .set({ externalId: TUS_MARKER + state })
    .where(
      and(
        eq(uploads.id, uploadId),
        eq(uploads.status, "processing"),
        eq(uploads.externalId, TUS_MARKER),
      ),
    )
    .returning({ id: uploads.id });
  return rows.length > 0;
}

/**
 * The last byte is in: clear the marker and restart the row's clock, in one
 * statement, and say whether THIS call did it (two PATCHes finishing at once
 * enqueue one job).
 *
 * `created_at` MOVES TO NOW, deliberately. Every clock downstream reads it as
 * "when the bytes were all here" — the stuck sweep's thirty minutes, the
 * 24-hour unused-upload window — and for a multipart upload that is the
 * insert. For a TUS upload the insert was a reservation, possibly an hour of
 * slow phone connection ago; timing the encode from it would fail a healthy
 * video the moment it was queued.
 */
export async function finishTusBytes(
  ctx: DataContext,
  uploadId: number,
): Promise<boolean> {
  const rows = await ctx.tx
    .update(uploads)
    .set({ externalId: null, createdAt: sql`now()` })
    .where(
      and(
        eq(uploads.id, uploadId),
        eq(uploads.status, "processing"),
        sql`${uploads.externalId} LIKE 'tus:%'`,
      ),
    )
    .returning({ id: uploads.id });
  return rows.length > 0;
}

/** TUS rows still waiting for bytes after `olderThanSeconds` — nobody is coming back. */
export async function abandonedTusRows(
  ctx: DataContext,
  olderThanSeconds: number,
): Promise<UploadRow[]> {
  return ctx.tx
    .select(columns)
    .from(uploads)
    .where(
      and(
        eq(uploads.status, "processing"),
        eq(uploads.host, "local"),
        sql`${uploads.externalId} LIKE 'tus:%'`,
        sql`${uploads.createdAt} < now() - make_interval(secs => ${olderThanSeconds})`,
      ),
    );
}

/**
 * Sound clips not yet measured for their wave (`modules/uploads/audioWave.ts`),
 * newest first: a clip just posted is drawn with its own shape within a
 * minute, and the older ones follow a batch at a time. Ready rows only.
 */
export async function audioWavePending(
  ctx: DataContext,
  limit: number,
): Promise<{ id: number; sha1: string; extension: string | null }[]> {
  return ctx.tx
    .select({ id: uploads.id, sha1: uploads.sha1, extension: uploads.extension })
    .from(uploads)
    .where(
      and(
        isNull(uploads.waveMeasuredAt),
        sql`${uploads.contentType} LIKE 'audio/%'`,
        eq(uploads.status, "ready"),
      ),
    )
    .orderBy(desc(uploads.id))
    .limit(limit);
}

/**
 * A clip measured: its wave and its length, or nothing (a file the measure
 * could not read). Stamped either way, so it is not tried again.
 */
export async function setAudioWave(
  ctx: DataContext,
  id: number,
  measured: { waveform: number[]; durationSeconds: number } | null,
): Promise<void> {
  await ctx.tx
    .update(uploads)
    .set({
      waveMeasuredAt: sql`now()`,
      ...(measured ? { waveform: measured.waveform, durationSeconds: measured.durationSeconds } : {}),
    })
    .where(eq(uploads.id, id));
}

/**
 * The attachments that carry an upload, filed again as `kind` where they say
 * otherwise: a post or message written while its `.webm` was still being
 * processed was filed as a video, and the file turned out to be sound only
 * (`modules/uploads/transcode.ts`). As the uploader, who wrote them.
 */
export async function refileAttachments(ctx: DataContext, uploadId: number, kind: AttachmentKind): Promise<void> {
  await ctx.tx
    .update(postAttachments)
    .set({ kind })
    .where(and(eq(postAttachments.uploadId, uploadId), ne(postAttachments.kind, kind)));
  await ctx.tx
    .update(messageAttachments)
    .set({ kind })
    .where(and(eq(messageAttachments.uploadId, uploadId), ne(messageAttachments.kind, kind)));
}
