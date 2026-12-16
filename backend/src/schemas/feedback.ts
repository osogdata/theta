import { z } from "zod";
import { entityId, timestamp } from "./common.ts";

/**
 * The feedback widget — spec §2.13 #124.
 *
 * `components/FeedbackButton.tsx` sends either a written note with screenshots
 * or a voice memo, and reads nothing back but "it did not throw". v1 answers
 * `201` with the submission's id and a `Location`, so a client can say what it
 * recorded rather than only that it recorded something.
 *
 * Attachments are upload ids, not URLs — §1.11, and DS5.
 * The legacy body took `voice_url` and `image_urls[]`: STRINGS the client had
 * assembled from an upload response. Nothing then tied the file to the record,
 * so `uploadsRepo.isReferenced` — which does not name the feedback table —
 * reported "unreferenced" for a screenshot the triage screen was displaying,
 * and an orphan reaper would delete it.
 *
 * v1 takes ids, verifies each one is OWNED BY THE SUBMITTER, UNCONSUMED and
 * SCOPED `feedback` (§1.11's three conditions), and stores a real foreign key
 * with no `ON DELETE` clause — so deleting a referenced upload is refused by
 * the database rather than nulling a submission out from under an admin.
 * `uploadsRepo.isReferenced` names both new columns, so `GET /uploads/{id}`
 * stops advertising a reaping window the foreign keys will not honour.
 *
 * DS4 is settled: the operator is told, once a day. The plugin emailed the
 * operator from this handler; now `theta.operator-digest` sends one mail every
 * weekday at 08:30 with every submission since the last one
 * (`notifications/operator-digest.ts`). The recipient is configuration
 * (`THETA_FEEDBACK_NOTIFY_TO`, empty for none), and a STAFF submission is not
 * listed, because the people who receive the mail are the people testing the
 * widget.
 *
 * The row is still the record. The mail is a nudge towards it, lists a
 * replayed submission once, and cannot fail the submission: nothing is mailed
 * from this handler at all.
 */

/**
 * THE MOST SCREENSHOTS ONE SUBMISSION MAY CARRY.
 *
 * Exported because the bound has a SECOND enforcer and they must be one
 * number: `POST /admin/feedbacks/{id}/linear-issue` copies every attachment
 * into Linear's asset store, one 30-second `uploadFile` each, and a row
 * written before drizzle/0019 carries an `image_urls` TEXT ARRAY that this
 * schema never saw. Without a bound the SUBMITTER decides how long one
 * admin's click takes, which is the fan-out the review named.
 */
export const MAX_FEEDBACK_IMAGE_UPLOADS = 20;

export const CreateFeedbackBodySchema = z
  .strictObject({
    /** The written note. `null` for a voice-only submission. */
    message: z.string().nullish(),
    /** An upload the submitter owns, scoped `feedback`. */
    voiceUploadId: entityId("upload").nullish(),
    /**
     * Screenshots, in the order they are shown.
     *
     * AN ORDERED SET, NOT A LIST: `feedback_uploads` is
     * `PRIMARY KEY (feedback_id, upload_id)`, so a repeated id is
     * DEDUPLICATED (first occurrence wins) rather than stored twice or
     * refused. It used to collide on that key and answer 500. The receipt
     * reports the stored list, so a client that sent a duplicate can see what
     * happened to it.
     */
    imageUploadIds: z
      .array(entityId("upload"))
      /**
       * BOUNDED, AND THE BOUND IS ON THE SUBMITTED LIST RATHER THAN ON THE
       * STORED SET. Deduplication happens after validation, so 25 copies of
       * one id is refused here even though it would have stored one row: the
       * number this bound exists to limit is how many entries a later
       * operation has to walk, and `POST /admin/feedbacks/{id}/linear-issue`
       * walks the SUBMITTED list before anything collapses it.
       *
       * Without it the submitter decided how many 30-second uploads to
       * Linear one admin's click performs — an unbounded, attacker-chosen
       * fan-out on a pool of ten connections (review batch 6, finding 2).
       */
      .max(MAX_FEEDBACK_IMAGE_UPLOADS)
      .optional(),
    /**
     * The client and platform, e.g. "iOS 26.0 · app 1.0.0 (42)" (OSO-794).
     * Sent only when the member ticks the box that shows them this exact
     * text. ONE LINE OF PLAIN CHARACTERS, because it goes into the Linear
     * issue's header as it stands: a newline or `*` could forge a `**Fra:**`.
     * The same pattern is next-app/lib/clientInfo.ts's CLIENT_INFO.
     */
    clientInfo: z
      .string()
      .regex(/^[\p{L}\p{N} .·()/_-]{1,200}$/u)
      .nullish(),
  })
  .meta({ id: "CreateFeedback" });

export type CreateFeedbackBody = z.infer<typeof CreateFeedbackBodySchema>;

/**
 * What `POST /feedback` answers with.
 *
 * A RECEIPT, not the triage row: the submitter is told what was recorded, and
 * everything a triaging admin sees — the author's email, the Linear link, the
 * transcript, the reply — is on `AdminFeedback` behind `/admin/*`, at tier
 * `internal`. Two representations of one table, split on who may read them, so
 * the widget's response cannot grow an admin field by accident.
 *
 * NO `can` BLOCK, and the absence is the point. D11 attaches capabilities to
 * the representation an operation acts on; nothing acts on a receipt. The
 * submitter cannot edit, withdraw or re-read their submission — there is no
 * `GET /feedback/{id}`, deliberately, because reading one back is triage and
 * triage is admin-gated. A `can` block here would advertise operations that do
 * not exist.
 *
 * AND THEREFORE NO `Location` HEADER EITHER, which is a deliberate departure
 * from §1.5's "201 — `Location` header and the resource in `data`". The
 * handler shipped one pointing at `/api/v1/feedback/{id}` — the address this
 * paragraph says will never be routed — so a client following the header the
 * server gave it got a 404. The receipt in `data` carries everything the
 * header would have been dereferenced for. Reversing this means adding
 * `GET /feedback/{id}` scoped to the AUTHOR (drizzle/0019's `feedbacks_read`
 * already admits exactly that principal), which is a new operation §2.13 does
 * not list and therefore a ruling rather than a patch.
 */
export const FeedbackReceiptSchema = z
  .object({
    /**
     * `null` when the submission went straight to Linear and no row exists
     * (`modules/feedback/direct-to-linear.ts`).
     */
    id: entityId("feedback").nullable(),
    message: z.string().nullable(),
    voiceUploadId: entityId("upload").nullable(),
    imageUploadIds: z.array(entityId("upload")),
    createdAt: timestamp(),
  })
  .meta({ id: "FeedbackReceipt" });

export type FeedbackReceipt = z.infer<typeof FeedbackReceiptSchema>;
