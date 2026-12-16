import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  pgTable,
  smallint,
  text,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { UploadHost, UploadStatus } from "../../data/uploads.ts";
import { fk, publicPk, timestamps, ts } from "./_shared.ts";
import { users } from "./users.ts";

/**
 * A stored file. Ported from Discourse's `uploads`, minus everything that only
 * made sense inside Discourse (retain_hours, access_control_post_id,
 * dominant_color, thumbnail generation state).
 *
 * NOTE ON REAPING — deliberate divergence.
 * Discourse decides an upload is orphaned by scanning `upload_references`, a
 * polymorphic table every feature has to remember to write. Theta forgot it
 * twice: profile and event cover images were reaped out from under live rows
 * (fixed in PR #108 by adding UploadReference.ensure_exist! calls after the
 * fact). Here there is no reference table at all. An upload is referenced by a
 * real foreign key — post_attachments.upload_id, message_attachments.upload_id,
 * users.avatar_upload_id, user_profiles.cover_image_id, groups.cover_image_id,
 * events.cover_image_id, documents.upload_id, custom_emojis.upload_id — each of
 * them ON DELETE RESTRICT or SET NULL. "Orphaned" therefore means "no FK points
 * at it", which the database itself can answer, and a reaper that gets it wrong
 * fails loudly instead of deleting live data.
 */
export const uploads = pgTable(
  "uploads",
  {
    id: publicPk("uploads"),
    /** Uploader. Nulled rather than cascaded so the file stays servable. */
    userId: fk().references((): AnyPgColumn => users.id, {
      onDelete: "set null",
    }),
    sha1: text().notNull(),
    originalFilename: text().notNull(),
    /** Storage key/path relative to the upload root, or a full URL on S3. */
    url: text().notNull(),
    extension: text(),
    contentType: text(),
    filesize: bigint({ mode: "number" }).notNull(),
    width: integer(),
    height: integer(),
    thumbnailWidth: integer(),
    thumbnailHeight: integer(),
    /**
     * There is no `secure` column. Discourse had one; it was `false` on every
     * migrated row, and the media endpoint that landed afterwards derives the
     * tier PER REQUEST from whatever references the upload — which is what
     * makes it store-agnostic. A stored flag nothing enforces would eventually
     * be read as authoritative, so it was dropped (drizzle/0011, spec §6.1
     * ruling 11).
     *
     * SPEC §1.11 SAYS OTHERWISE AND THE RULING WINS. It reads "`uploads.secure`
     * — the column that exists and that nothing reads — becomes the
     * materialised answer"; §6.1 ruling 11 is dated later and drops it. Do not
     * resurrect it: the tier is `data/media.ts#publicTierFor`, one predicate
     * evaluated for the anonymous viewer.
     */

    /**
     * WHAT THIS FILE WAS UPLOADED FOR — spec §1.11 / D16, drizzle/0015.
     *
     * Declared by the uploader and AUTHORIZED at write time
     * (`src/modules/uploads/scope.ts`), so an ACL exists in the window before
     * any foreign key points at the row. Without it that window is classified
     * only as "the uploader, or staff", and an upload minted for one group can
     * be attached to a post in another.
     *
     * `legacy` IS THE DEFAULT AND IT IS A REAL VALUE, not NULL. Every migrated
     * row and every `/theta`-era upload predates the vocabulary; a NULL would
     * make every scope comparison three-valued for the majority of the table.
     * `scopeAdmits()` accepts `legacy` everywhere, which is what keeps a
     * migrated file re-attachable.
     */
    scopeType: text().notNull().default("legacy"),
    /** The group or conversation the scope names; `null` for avatar/feedback. */
    scopeId: bigint({ mode: "number" }),

    /**
     * IS THE FILE FINISHED? — `theta-internal/port/media-pipeline.md` §3.2, drizzle/0025.
     *
     * `ready` on every row this codebase writes today, and the default, because
     * `POST /uploads` validates, hygienes, hashes and stores inside the request:
     * there has never been a state between "no row" and "a servable file".
     *
     * Video is what needs the other two. A transcode is tens of seconds and
     * runs in a job, so the row exists while the bytes on `url` are still the
     * member's ORIGINAL (`processing`) — the row has to come first, because the
     * scope ACL only exists on a row, the reaper wants something to collect,
     * and `GET /uploads/{id}` is what the composer polls. A job that cannot
     * produce a servable file leaves `failed`, and a `failed` upload is REFUSED
     * rather than served as-is: serving the original is OSO-437's symptom.
     *
     * THE VOCABULARY IS CLOSED BY A CHECK CONSTRAINT, unlike `scopeType` — see
     * drizzle/0025 for why the two decisions differ. Read it through
     * `UploadStatus` in `src/data/uploads.ts`, never as a bare string.
     */
    status: text().$type<UploadStatus>().notNull().default("ready"),

    /**
     * WHERE THE BYTES LIVE — OSO-645 (Bunny Stream) V2, drizzle/0049.
     *
     * `local` is every row written before Bunny and every non-video row
     * forever: the SeaweedFS/S3 store, addressed by `url`. `bunny` rows carry
     * the Bunny video GUID in `externalId`, and their `url` is the inert
     * `bunny://<guid>` marker — `keyForUrl` answers null for it, so no
     * local-store arm can accidentally try to serve it.
     *
     * The row stays the identity either way: wire URLs are
     * `/api/v1/media/{id}/…` for both hosts, and `VIDEO_HOST` (config) decides
     * only which pipeline NEW uploads enter (V14's rollback flag).
     */
    host: text().$type<UploadHost>().notNull().default("local"),
    /** The Bunny video GUID; `null` on every `local` row. */
    externalId: text(),
    /**
     * When Bunny first said "first rendition ready" (status 4) — drizzle/0055.
     *
     * `ready` is status 3, the whole ladder (OSO-714). This column is what the
     * sweep's safety net measures: a video that reports 4 and never reports 3
     * publishes anyway once it has sat there long enough. It cannot use
     * `created_at`, which is mostly Bunny's encoding queue — 18 minutes in the
     * measurement that found this — and would therefore fire on the ordinary
     * 77-second gap between 4 and 3.
     */
    bunnyFirstResolutionAt: ts(),
    /**
     * A ready video's length in whole seconds — drizzle/0110, OSO-1158. Set
     * when the video settles: off Bunny's `length` for a `bunny` row, off
     * ffprobe of the produced MP4 for a `local` one. `null` for anything else.
     */
    durationSeconds: integer(),
    /**
     * WHERE THE SQUARE SITS ON A COVER — drizzle/0141, OSO-1429. A cover is
     * 3:1; its small square picture (the `sq96`/`sq192` variants, the sidebar
     * and every list row) is a slice of it the uploader dragged into place in
     * the cover editor: 0 is the left edge, 100 the right, along the free
     * room (the longer side less the shorter). NULL, every upload before this
     * and every non-cover, is the centre. Set with the bytes and never
     * changed, so a square variant's URL can be cached for good: a new square
     * is a new upload.
     */
    squareAt: smallint(),
    /**
     * A SOUND CLIP'S SHAPE — drizzle/0174 (OSO-1339, Thea 2026-11-30). Its
     * loudness in 60 even slices, each 10–95 (a bar's height in percent), so
     * the web and the app draw the clip's own wave once it plays instead of a
     * made-up one, without either downloading the clip to measure it. Set by
     * the `theta.audio-wave` sweep (`modules/uploads/audioWave.ts`), with
     * `duration_seconds`; `null` for anything not a sound clip, and until it
     * has been measured.
     */
    waveform: smallint().array(),
    /**
     * When the sweep measured this clip — or tried to and could not (a file
     * ffmpeg cannot read): set either way, so a clip is tried once, not every
     * minute. `null` = not yet.
     */
    waveMeasuredAt: ts(),
    /**
     * When the nightly reaper may delete this upload if nothing references it
     * — drizzle/0060, OSO-701. Stamped 30 days out the first night it is found
     * unreferenced, `now()` by an account deletion (OSO-692), cleared when
     * something references it again. See `runPurgeExpiredDataJob`.
     */
    reapAfter: ts(),
    /**
     * When the file was last taken off a post, a message or the document
     * shelf, or its post was deleted — drizzle/0215, written by triggers.
     * Never cleared: the signed media route reads it as "ask whether anything
     * still uses this" (`findForSignedUrl`), so a deleted file's link stops
     * working while a preview of one not yet attached keeps working.
     */
    detachedAt: ts(),
    ...timestamps,
  },
  (t) => [
    // Discourse dedupes by sha1. The lookup is kept, the UNIQUEness is not:
    // two users uploading the same photo are two rows with two owners.
    index("uploads_sha1_idx").on(t.sha1),
    index("uploads_user_id_idx").on(t.userId),
    // Exact-match lookup from the serving routes: the `/uploads/...` path is
    // what migrated content has baked into it. See drizzle/0006.
    index("uploads_url_idx").on(t.url),
    // "Every upload scoped to this group" — the reaper's sweep and the
    // scope-compatibility check both address the pair, never one half.
    index("uploads_scope_idx").on(t.scopeType, t.scopeId),
    // The sweep (`stuckProcessingIds`) scans for status = 'processing'; prod
    // `uploads` holds the group import's media, so this is not a small
    // table there (OSO-490 slice 3, drizzle/0035).
    index("uploads_processing_idx")
      .on(t.id)
      .where(sql`${t.status} = 'processing'`),
    // The closed vocabulary behind `status`, as drizzle/0025 wrote it. Declared
    // here so drizzle-kit's recorded state knows the constraint exists rather
    // than offering to "add" it.
    check(
      "uploads_status_known",
      sql`${t.status} IN ('ready', 'processing', 'failed')`,
    ),
    // The webhook's guid -> row lookup (drizzle/0049). Partial: `externalId`
    // is NULL on every local row, so the index holds only Bunny videos.
    // The audio-wave sweep (`modules/uploads/audioWave.ts`) every minute: the
    // sound clips not yet measured. Partial, so it holds only those few.
    index("uploads_wave_pending_idx")
      .on(t.id)
      .where(sql`${t.waveMeasuredAt} IS NULL AND ${t.contentType} LIKE 'audio/%'`),
    index("uploads_external_id_idx")
      .on(t.externalId)
      .where(sql`${t.externalId} IS NOT NULL`),
    // The reaper's due list (drizzle/0060). Partial: NULL on almost every row.
    index("uploads_reap_after_idx")
      .on(t.reapAfter)
      .where(sql`${t.reapAfter} IS NOT NULL`),
    // Same shape as `uploads_status_known`, same reasoning (drizzle/0025).
    check("uploads_host_known", sql`${t.host} IN ('local', 'bunny')`),
    check("uploads_square_at_range", sql`${t.squareAt} BETWEEN 0 AND 100`),
  ],
);
