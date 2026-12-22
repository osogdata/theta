import type { FastifyInstance } from "fastify";
import { AdminUserVerificationSchema } from "../../schemas/identity-verification.ts";
import { adminUserVerification } from "./identity-verification.ts";
import { z } from "zod";
import { withData, type DataContext } from "../../data/context.ts";
import {
  bannedIdentitiesRepo,
  discoveryRepo,
  groupFeaturesRepo,
  groupsRepo,
  sessionsRepo,
  uploadsRepo,
  userFeaturesRepo,
  usersRepo,
  personalInvitesRepo,
} from "../../data/index.ts";
import { GROUP_FEATURES } from "../../data/group-features.ts";
import { USER_FEATURES, type UserFeature } from "../../data/user-features.ts";
import { parseGroupRef } from "../../modules/groups/ref.ts";
import {
  cursorFingerprint,
  decodeCursor,
  limitOf,
  pageInfo,
  paginationFields,
} from "../../http/cursor.ts";
import {
  AUTHENTICATED,
  defineRoute,
  STAFF,
} from "../../http/define-route.ts";
import { ok, okPage } from "../../http/envelope.ts";
import {
  beginOnce,
  finishOnce,
  forgetOnce,
  once,
  requestFingerprint,
  requireIdempotencyKey,
} from "../../http/idempotency.ts";
import { Problem, type ProblemField } from "../../http/problems.ts";
import * as siteSettings from "../../data/site-settings.ts";
import { requireSiteAdmin } from "../../http/site-admin.ts";
import { recordStaffAction, requireFreshTwoStep } from "../../modules/two-step/service.ts";
import { withLocale, t } from "../../lib/i18n.ts";
import { displayName } from "../../modules/users/display-name.ts";
import { avatarObject } from "../../http/serialize.ts";
import { serializeAdminStats } from "../../modules/discovery/serialize.ts";
import {
  pushRepliesToLinear,
  syncLinearStates,
} from "../../modules/feedback/linear-sync.ts";
import {
  fileDirectlyInLinear,
  goesDirectToLinear,
  TRANSCRIBE_MAX_SOURCE_BYTES,
} from "../../modules/feedback/direct-to-linear.ts";
import { AudioTranscodeError, toWav } from "../../modules/feedback/audio.ts";
import {
  readStoredFile,
  type StoredFile,
} from "../../modules/feedback/attachments.ts";
import {
  canCreateLinearIssue,
  canReplyToFeedback,
  canSyncLinear,
  canTranscribeFeedback,
  feedbackIntegrations,
  hasVoiceMemo,
  type FeedbackIntegrations,
} from "../../modules/feedback/capabilities.ts";
import {
  buildIssueDescription,
  issueTitle,
  type AttachmentSource,
  type FeedbackIssueSource,
} from "../../modules/feedback/issue.ts";
import {
  currentLinearClient,
  LINEAR_CALL_TIMEOUT_MS,
  LinearError,
} from "../../modules/feedback/linear.ts";
import {
  feedbackUploadIds,
  serializeAdminFeedback,
} from "../../modules/feedback/serialize-admin.ts";
import {
  currentTranscriptionClient,
  TranscriptionError,
} from "../../modules/feedback/transcription.ts";
import {
  appUrl,
  buildAccountDeletedEmail,
  buildFeedbackReplyEmail,
  sendEmail,
  sendEmailInTx,
} from "../../modules/mail/index.ts";
import { groupSummary } from "../../modules/groups/serialize.ts";
import { reportError } from "../../sentry.ts";
import { forgetContactRequestsOfDeletedAccount } from "../../modules/notifications/producers.ts";
import { publicTierSet } from "../../modules/media/tier.ts";
import { mediaUrl } from "../../modules/media/url.ts";
import { scopeAdmits } from "../../modules/uploads/scope.ts";
import {
  AdminFeedbackCountsSchema,
  AdminFeedbackSchema,
  type AdminFeedback,
  AdminStatsSchema,
  FEEDBACK_STATUSES,
  ReplyToFeedbackBodySchema,
  UpdateAdminFeedbackBodySchema,
  LinkLinearIssueBodySchema,
  parseLinearIssueRef,
} from "../../schemas/admin.ts";
import {
  CreateFeedbackBodySchema,
  FeedbackReceiptSchema,
  MAX_FEEDBACK_IMAGE_UPLOADS,
  type FeedbackReceipt,
} from "../../schemas/feedback.ts";
import { entityId, timestamp } from "../../schemas/common.ts";
import {
  AccountDeletionPreviewSchema,
  UserFeatureSchema,
  UserSummarySchema,
} from "../../schemas/user.ts";
import adminMessages from "../../messages/admin.ts";
import sharedMessages from "../../messages/shared.ts";

/**
 * `/admin/*` AND THE FEEDBACK WIDGET — spec §2.13 #124/#125/#126
 *
 * `POST /feedback` is in this file rather than one of its own because it and
 * the triage queue are two representations of ONE table split on who may read
 * them, and keeping them apart is how the widget's response eventually grows
 * an admin field. Everything below `/admin/` is tier `internal` (D18): it is
 * documented, and it is excluded from the public client namespace.
 *
 * RULING O-20: `staff` IS NOT `platform admin`, AND THE GAP WAS A 500
 * `defineRoute`'s `staff` guard is `request.viewer.isStaff`, which is
 * `user.admin || user.moderator`. `app_is_platform_admin()` (drizzle/0005) is
 * `users.admin` ONLY, and every `app_admin_stat_*` function opens with
 * `app_assert_platform_admin()`, which RAISES `42501`.
 *
 * A site MODERATOR therefore passed the route guard and got a 500 out of a
 * SECURITY DEFINER function — while `buildMe()` had already told their client
 * `can.administerSite: true`. D11 says a capability that is true must mean the
 * operation succeeds; here it meant a server error, which is the correspondence
 * failing in the direction nobody tests.
 *
 * The fix is in two halves and both are required:
 *   1. every handler here calls `canAdministerSite(user)` — `users.admin` —
 *      and throws BEFORE touching a stat function or the feedback table;
 *   2. `buildMe()` narrows `can.administerSite` to `user.admin`. That file is
 *      orchestrator-owned; the edit is described in the handover, and
 *      `canAdministerSite` in src/modules/discovery/capabilities.ts is the
 *      predicate it should call so the two cannot drift.
 *
 * The `staff` DECLARATION stays, because it is the honest label for who the
 * route is for and it is what `x-theta-visibility` publishes. It is the outer
 * bound; `canAdministerSite` is the rule.
 *
 * Why it is a 403 and not a 404 for a site moderator. D7 makes a denied READ a
 * 404 when the SUBJECT is itself a secret. Neither `/admin/stats` nor
 * `/admin/feedbacks` is: the URL says what is behind it, every signed-in caller
 * knows the dashboard exists, and a moderator being told "not you" reveals
 * nothing they could not read in the OpenAPI document. `/groups/{ref}/flags`
 * answers 404 because WHICH POSTS WERE REPORTED is the secret; there is no
 * per-row secret to protect at `/admin/stats`.
 *
 * RULING O-20b: THE TRIAGE QUEUE IS PORTED FOR REAL, THE FOUR INTEGRATIONS ARE
 * not. §2.13, §4's "Stay 501 — 7" bucket and ruling 8 all say these seven
 * operations answer 501. They do not. `src/routes/admin-feedback.ts` is 520
 * working lines behind a live screen with 35 passing tests, and §4.1 Step 4
 * deletes `/theta/*` in ONE commit — so shipping the stubs as specified would
 * delete a working admin tool and leave a placeholder in its place.
 *
 * O-20b ported the mechanical half — `GET /admin/feedbacks` and
 * `PATCH /admin/feedbacks/{id}` — and left the four outbound integrations
 * (Linear, stenograf, ffmpeg, SMTP) at `501` on the grounds that the spec had
 * deliberately left THEM undesigned, so stubbing those was honest where
 * stubbing the list was not.
 *
 * O-20c: the four integrations are built (completeness audit §3). That
 * distinction did not survive the audit. "The spec left it undesigned" is a
 * reason to design it, not a reason to ship a stub, and it is the SAME argument
 * O-20b rejected for the list: Step 4 deletes all six legacy handlers in one
 * commit, `useAdminFeedbacks.ts` calls all six, and the four that would have
 * stayed 501 are the four a staff user actually clicks — push to Linear,
 * transcribe, reply, sync.
 *
 * All six are real. The stubs were SHAPED — declared params, tier, visibility
 * and the `AdminFeedback` response — precisely so that filling them in would
 * be ADDITIVE, and it was: same paths, same params, same declared responses.
 * The only wire change is that `AdminFeedback.can` grew three members, which
 * D11 required the moment the operations they describe became reachable, plus
 * four new 502 codes and four new 422 codes in the problem vocabulary (an open
 * enum, D15).
 *
 * What the four needed that the list did not, recorded because it is the
 * substance of the ruling: an `Idempotency-Key` on the two that create
 * something outside this database (a Linear issue, an email — neither can be
 * un-created from here), a 502 code per NAMED upstream rather than one opaque
 * one, and a cursor on `sync-linear` because it is a collection action and D4
 * has no exceptions.
 *
 * `feedbacks` has row-level security as of drizzle/0019. It had none — the
 * handler's `isPlatformAdmin` call was the only gate on the whole table, unlike
 * every content read in this service. The policies added there are the same
 * predicate these handlers ask, so a forgotten check now returns zero rows
 * instead of everybody's feedback.
 */

const FeedbackIdParams = z.object({
  id: z.coerce.number().int().positive(),
});

/**
 * The dashboard's three windows, kept at the values the CODE used.
 *
 * DS15: the plugin's comment said the leaderboards covered 30 days and its
 * code passed 7. The code is what produced the numbers anybody has ever seen,
 * so the code is the contract — and both windows are now PUBLISHED in the
 * response (`activityDays`, `topDays`) so a client never has to guess which
 * one it is drawing.
 */
const ADMIN_ACTIVITY_DAYS = 30;
const ADMIN_TOP_DAYS = 7;
const ADMIN_TOP_LIMIT = 10;

const FeedbackListQuery = z.strictObject({
  status: z.enum(FEEDBACK_STATUSES).optional(),
  /**
   * A TRISTATE, not a `noLinear` boolean. `?hasLinearIssue=false` is the
   * legacy `?no_linear=true` and `?hasLinearIssue=true` is its complement,
   * which the legacy screen could not ask for at all; absent means no
   * narrowing. One parameter naming the FIELD beats two naming its polarity.
   */
  hasLinearIssue: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  q: z.string().trim().max(200).optional(),
  /** Only "Fikset – mangler svar" (drizzle/0132). Combines with the rest. */
  awaitingFixReply: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  ...paginationFields,
});

/**
 * The facet query: every narrowing filter the list takes, and NOT `status`.
 *
 * Spelled out rather than derived with `.omit()` so the divergence is a
 * decision on the page instead of a subtraction to reverse-engineer — and so
 * the two `hasLinearIssue` tristates are visibly the same parameter. No
 * pagination: an aggregate of four numbers is not a collection.
 */
const FeedbackCountsQuery = z.strictObject({
  hasLinearIssue: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  q: z.string().trim().max(200).optional(),
});

/**
 * One place that turns rows into `AdminFeedback`, for all six operations. The
 * list, the status transition and the three per-row actions all answer the SAME
 * representation, and the audit's §2 finding is exactly what happens when one
 * of several assembly sites is missed: `voiceUrl` and `imageUrls` were built
 * with the legacy `mediaUrl()` in one function while `avatarObject()` had
 * already moved. Six call sites and one assembler means the tier lookup, the
 * identity batch and the capability block cannot disagree between the row you
 * listed and the row you just acted on.
 *
 * TWO BATCHED READS PER PAGE, NEVER PER ROW:
 *   - `usersRepo.userSummariesByIds` for the repliers (a different set of
 *     people from the submitters, so not in the row's own join);
 *   - `publicTierSet` for every upload the page can produce a URL for.
 */
async function renderFeedbacks(
  ctx: DataContext,
  rows: readonly discoveryRepo.FeedbackV1Row[],
  integrations: FeedbackIntegrations,
): Promise<AdminFeedback[]> {
  // The reply log for the whole page in one query (drizzle/0132), and its
  // admins in the same identity batch as the latest replier.
  const replies = await discoveryRepo.feedbackRepliesFor(
    ctx,
    rows.map((row) => row.id),
  );
  const repliers = await usersRepo.userSummariesByIds(
    ctx,
    [
      ...rows.map((row) => row.repliedById),
      ...[...replies.values()].flat().map((reply) => reply.repliedById),
    ].filter((id): id is number => id != null),
  );
  const publicUploadIds = await publicTierSet(ctx, feedbackUploadIds(rows));

  return rows.map((row) =>
    serializeAdminFeedback({
      row,
      repliedBy:
        row.repliedById == null ? null : repliers.get(row.repliedById) ?? null,
      replies: (replies.get(row.id) ?? []).map((reply) => ({
        reply,
        repliedBy:
          reply.repliedById == null ? null : repliers.get(reply.repliedById) ?? null,
      })),
      /**
       * D11, and the ORDER is the point: `requireSiteAdmin` has already run in
       * the handler, before the row was looked up. The caller's capability is
       * settled before the target's state is read, so the 403/404 split cannot
       * be used to enumerate feedback ids (§0.2 — a bug this port has shipped).
       */
      isSiteAdmin: true,
      integrations,
      publicUploadIds,
    }),
  );
}

/** The single-row form. Same assembler, so one row and a page cannot differ. */
async function renderFeedback(
  ctx: DataContext,
  row: discoveryRepo.FeedbackV1Row,
  integrations: FeedbackIntegrations,
): Promise<AdminFeedback> {
  const [document] = await renderFeedbacks(ctx, [row], integrations);
  // Total by construction: one row in, one row out.
  return document!;
}

/** The row, or the 404 every read of a missing feedback answers. */
async function loadFeedback(
  ctx: DataContext,
  id: number,
): Promise<discoveryRepo.FeedbackV1Row> {
  const row = await discoveryRepo.findFeedbackV1(ctx, id);
  if (!row) throw new Problem("notFound");
  return row;
}

/**
 * Where the actual bytes of a submission's attachments live. Linear wants the
 * file itself (it re-hosts it) and ffmpeg wants the file itself, so neither can
 * be handed a media URL. Both are handed a STORAGE path, which is `uploads.url`
 * for a v1 submission and the legacy TEXT column for anything written before
 * drizzle/0019.
 *
 * THE REFERENCE WINS WHEN THERE IS ONE. A resolved `uploads` row also carries
 * the original filename and the validated content type, which are what Linear
 * shows on the attachment; the legacy string carries only a path, so the
 * filename falls back to the last segment of the key.
 *
 * ONE query for every attachment on the row, never one per attachment.
 *
 * The list is bounded here too, because the schema cannot bound every row:
 * `CreateFeedbackBodySchema.imageUploadIds` is capped at
 * `MAX_FEEDBACK_IMAGE_UPLOADS`, which settles every submission /api/v1 has
 * accepted. It settles NOTHING about the rows already in the table: the legacy
 * `POST /theta/feedback` writes an `image_urls` TEXT ARRAY with no bound at
 * all, and `POST …/linear-issue` performs one 30-second upload per entry. So
 * the same number is applied to what comes OUT of the row as well, and the
 * two enforcers share one constant rather than agreeing by coincidence.
 *
 * TRUNCATED, NOT REFUSED. A submission with 200 screenshots is still worth
 * sending to Linear with the first twenty of them; refusing would leave the
 * only route that can triage that row answering 4xx forever.
 */
async function attachmentSources(
  ctx: DataContext,
  row: discoveryRepo.FeedbackV1Row,
): Promise<{ images: AttachmentSource[]; voice: AttachmentSource | null }> {
  const wanted = feedbackUploadIds([row]);
  const rows = wanted.length > 0 ? await uploadsRepo.findManyByIds(ctx, wanted) : [];
  const byId = new Map(rows.map((upload) => [upload.id, upload]));

  const fromId = (id: number): AttachmentSource | null => {
    const upload = byId.get(id);
    if (!upload) return null;
    return {
      url: upload.url,
      filename: upload.originalFilename,
      contentType: upload.contentType,
    };
  };
  const fromLegacy = (url: string): AttachmentSource => ({
    url,
    filename: null,
    contentType: null,
  });

  const images = (
    row.imageUploadIds.length > 0
      ? row.imageUploadIds
          .map(fromId)
          .filter((source): source is AttachmentSource => source != null)
      : row.imageUrls.map(fromLegacy)
  ).slice(0, MAX_FEEDBACK_IMAGE_UPLOADS);

  const voice =
    row.voiceUploadId != null
      ? fromId(row.voiceUploadId)
      : row.voiceUrl != null && row.voiceUrl !== ""
        ? fromLegacy(row.voiceUrl)
        : null;

  return { images, voice };
}

/**
 * HOW LONG A CLAIM ON THE LINEAR CREATE MAY STAND BEFORE IT IS TAKEN OVER.
 *
 * DERIVED, NOT PICKED. The claim (drizzle/0022) covers exactly one outbound
 * conversation: at most `MAX_FEEDBACK_IMAGE_UPLOADS` attachment uploads, plus
 * the voice memo, plus the `issueCreate` itself. A window shorter than that
 * would let a legitimately slow request have its claim stolen mid-create —
 * which is the duplicate the claim exists to prevent, reintroduced by a magic
 * number. Raising either input moves this automatically.
 *
 * EACH ATTACHMENT IS TWO CALLS, NOT ONE, AND THE FIRST VERSION OF THIS NUMBER
 * GOT THAT WRONG. `LinearClient.uploadFile` performs the `fileUpload` mutation
 * (`GRAPHQL_TIMEOUT_MS`, linear.ts:106) and THEN the PUT of the bytes
 * (`UPLOAD_TIMEOUT_MS`, linear.ts:213) — two independently-timed round trips
 * per file, both `LINEAR_CALL_TIMEOUT_MS`. Counting one made the window 660 s
 * against a slowest-legitimate conversation of 1290 s, so a slow request lost
 * its claim to a second admin and BOTH created an issue: exactly the failure
 * this mechanism exists to stop, proved live against the first version. The
 * factor of two is therefore load-bearing, and `uploadFile` growing a third
 * round trip has to move it again.
 *
 * Past the window the row is claimable again, which is what stops a process
 * that died mid-create from stranding a submission forever.
 */
const LINEAR_CALLS_PER_ATTACHMENT = 2;
const LINEAR_ISSUE_CLAIM_SECONDS = Math.ceil(
  (((MAX_FEEDBACK_IMAGE_UPLOADS + 1) * LINEAR_CALLS_PER_ATTACHMENT + 1) *
    LINEAR_CALL_TIMEOUT_MS) /
    1000,
);

/** The row as the Linear issue builder wants it. No table access in that module. */
function issueSource(
  row: discoveryRepo.FeedbackV1Row,
  attachments: { images: AttachmentSource[]; voice: AttachmentSource | null },
): FeedbackIssueSource {
  return {
    authorName: row.userName,
    authorId: row.userId,
    createdAt: row.createdAt,
    message: row.message,
    transcript: row.transcript,
    clientInfo: row.clientInfo,
    images: attachments.images,
    voice: attachments.voice,
  };
}


export async function adminRoutes(app: FastifyInstance): Promise<void> {
  const settings = z.strictObject({ searchProvider: z.enum(siteSettings.SEARCH_PROVIDERS) })
    .meta({ id: "SiteSettings" });
  defineRoute(app, {
    method: "GET",
    url: "/admin/settings",
    visibility: STAFF,
    tier: "internal",
    summary: "Hent webstedets indstillinger.",
    description: "Site admins only. Returns the active search provider.",
    response: { data: settings },
    handler: async (request) => {
      requireSiteAdmin(request);
      return ok(await request.data(siteSettings.read));
    },
  });

  defineRoute(app, {
    method: "PUT",
    url: "/admin/settings",
    visibility: STAFF,
    tier: "internal",
    summary: "Skift webstedets søgetjeneste.",
    description: "Site admins only. Applies to subsequent searches without a restart.",
    schema: { body: settings },
    response: { data: settings },
    handler: async (request) => {
      requireSiteAdmin(request);
      const actor = request.requireUser();
      return ok(await request.data(async (ctx) => {
        const saved = await siteSettings.setSearchProvider(ctx, request.body.searchProvider);
        await recordStaffAction(ctx, request, actor.id, "search_provider_set", saved);
        return saved;
      }));
    },
  });

  /* the submission */

  defineRoute(app, {
    method: "POST",
    url: "/feedback",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    status: 201,
    summary: "Send feedback: tekst, en stemmebesked og skærmbilleder.",
    description:
      "Requires an `Idempotency-Key` (D13 names `feedback` explicitly). " +
      "Attachments are UPLOAD IDS, not URLs (§1.11): each must be owned by " +
      "the submitter and scoped `feedback`, else `422 attachmentNotOwned` " +
      "naming the field. A submission with no message and no attachments is " +
      "`422 bodyEmpty`. A repeated `imageUploadIds` entry is DEDUPLICATED, " +
      "not refused, and the receipt reports the stored list. NO `Location` " +
      "header: there is deliberately no `GET /feedback/{id}` — reading a " +
      "submission back is triage, and triage is `/admin/feedbacks`. " +
      "A submission from a NON-STAFF member is listed in the operator's " +
      "weekday morning mail (08:30, `THETA_FEEDBACK_NOTIFY_TO`, empty to " +
      "disable), once, however often it is replayed. The row is still " +
      "the record and `GET /admin/feedbacks` is still how it is read. " +
      "EXCEPT for the submitters in `THETA_FEEDBACK_DIRECT_TO_LINEAR_USER_IDS` " +
      "(when Linear is configured): no row is written, the receipt's `id` " +
      "is `null`, and the submission is filed as a Linear issue after the " +
      "response — voice memo transcribed first — falling back to an ordinary " +
      "row if Linear refuses.",
    schema: { body: CreateFeedbackBodySchema },
    response: { data: FeedbackReceiptSchema },
    // No `reply`: the 201 comes from `status` above and there is no header to
    // set — see the note where the `Location` header used to be.
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");

      const body = request.body;
      const message = body.message?.trim() || null;
      const voiceUploadId = body.voiceUploadId ?? null;
      /**
       * DEDUPLICATED, IN FIRST-SEEN ORDER, BEFORE ANYTHING ELSE LOOKS AT IT.
       *
       * `feedback_uploads` is `PRIMARY KEY (feedback_id, upload_id)` — a real
       * constraint, which is the point of DS5 — so `{"imageUploadIds":[7,7]}`
       * built two rows that collide, Postgres raised 23505, and NOTHING in the
       * service maps that code: the submitter got a 500 for attaching the same
       * screenshot twice, which a picker with a double-click plausibly does.
       *
       * A DEDUP RATHER THAN A 422, because the two requests mean the same
       * thing: an ordered set of screenshots, in which "twice" is not a
       * distinct fact anybody can render. The RECEIPT then reports the
       * deduplicated list — `imageUploadIds` below is what is stored and what
       * is echoed — so the response does not claim two attachments and store
       * one. Refusing instead would be defensible; silently storing a
       * different list from the one reported would not.
       *
       * Note what this does NOT do: it does not make the constraint optional.
       * A duplicate ACROSS two submissions is still a `(feedback_id,
       * upload_id)` pair that has never been seen, and an upload referenced by
       * two different feedbacks is legal and stays legal.
       */
      const requestedImageUploadIds = body.imageUploadIds ?? [];
      const imageUploadIds = [...new Set(requestedImageUploadIds)];

      /**
       * §1.4 FIELD PATHS ADDRESS THE REQUEST DOCUMENT, so the index a refusal
       * names has to be an index into the array the CLIENT SENT — not into the
       * deduplicated one, which the client has never seen. `[7, 7, 9]`
       * deduplicates to `[7, 9]`; naming `imageUploadIds.1` for the bad id
       * points at the second `7`, a perfectly good upload, and a client that
       * highlights the field named by `path` marks the wrong screenshot.
       *
       * Every id appears at least once in the request (the deduplicated list
       * is a subset of it), and the FIRST occurrence is the one named: the
       * repeats are the same file, so there is one thing to highlight.
       *
       * The RECEIPT stays in stored coordinates and reports the deduplicated
       * list — see the note above. Only the error paths are the caller's.
       */
      const firstRequestIndex = new Map<number, number>();
      requestedImageUploadIds.forEach((id, index) => {
        if (!firstRequestIndex.has(id)) firstRequestIndex.set(id, index);
      });

      if (message == null && voiceUploadId == null && imageUploadIds.length === 0) {
        throw new Problem("bodyEmpty");
      }

      const key = requireIdempotencyKey(request);
      const requestHash = requestFingerprint(request);

      // Set inside the transaction when the submitter skips the inbox.
      let direct: {
        rowInput: Parameters<typeof discoveryRepo.createFeedbackWithUploads>[1];
        source: FeedbackIssueSource;
      } | null = null;

      const created = await request.data(async (ctx) =>
        once<FeedbackReceipt>(
          ctx,
          { userId: user.id, key, requestHash, status: 201 },
          async () => {
            /**
             * §1.11's THREE CONDITIONS, checked here rather than trusted:
             * OWNED by the submitter, and SCOPE-COMPATIBLE with `feedback`.
             * (The third — unconsumed — has no meaning for a scope that names
             * no subject and is enforced by the `feedback_uploads` primary
             * key for images.)
             *
             * ONE query for every id, never one per attachment.
             */
            const wanted = [
              ...(voiceUploadId == null ? [] : [voiceUploadId]),
              ...imageUploadIds,
            ];
            const rows = await uploadsRepo.findManyByIds(ctx, wanted);
            const byId = new Map(rows.map((row) => [row.id, row]));

            const bad: ProblemField[] = [];
            const check = (id: number, path: string): void => {
              const row = byId.get(id);
              const usable =
                row != null &&
                row.userId === user.id &&
                scopeAdmits(row, { scope: "feedback", target: null });
              if (!usable) {
                bad.push({
                  path,
                  code: "notOwned",
                  message: t(sharedMessages).fileNotFoundOrNotOwned,
                });
              }
            };

            if (voiceUploadId != null) check(voiceUploadId, "voiceUploadId");
            imageUploadIds.forEach((id) =>
              check(id, `imageUploadIds.${firstRequestIndex.get(id) ?? 0}`),
            );

            if (bad.length > 0) {
              throw new Problem("attachmentNotOwned", { fields: bad });
            }

            const rowInput = {
              userId: user.id,
              message,
              voiceUploadId,
              clientInfo: body.clientInfo?.trim() || null,
              /**
               * The legacy text columns — a database write, not a wire value.
               * `mediaUrl()` here produces `/theta/media/<id>`, which Step 4
               * deletes, and the completeness audit's §2 table names these two
               * lines as the emitter of `AdminFeedback.voiceUrl` /
               * `.imageUrls`. They are not. They write `feedbacks.voice_url` /
               * `.image_urls`, which exist for one reader: the live
               * `/theta/admin/feedbacks` screen, which is deleted in the same
               * commit as the prefix. The REFERENCE (`voice_upload_id`,
               * `feedback_uploads`) is the record.
               *
               * The wire value is built by
               * `modules/feedback/serialize-admin.ts`, which now uses
               * `mediaUrlV1` with a batched `publicTierSet` — that is where
               * §2's fix went. It reads these columns only as the FALLBACK
               * for a row written before drizzle/0019, and such a row has no
               * upload reference and no `/theta/media` string; it carries the
               * `/uploads/…` storage path the client assembled, which §2.14
               * keeps serving past Step 4.
               *
               * So a v1-created row can never put this string on the wire:
               * it always has the reference that takes precedence. Left
               * exactly as it is, because rewriting it to a storage path
               * would change what the LIVE legacy screen fetches, and that
               * screen is the thing this whole batch exists not to break.
               */
              voiceUrl: voiceUploadId == null ? null : mediaUrl(voiceUploadId),
              imageUploads: imageUploadIds.map((id) => ({
                uploadId: id,
                url: mediaUrl(id),
              })),
            };

            /**
             * STRAIGHT TO LINEAR, NO ROW — `modules/feedback/direct-to-linear.ts`.
             * The attachments are resolved here, where the upload rows have
             * just been read and checked; the filing itself starts after the
             * commit, below, and writes `rowInput` only if Linear refuses.
             */
            if (goesDirectToLinear(user.id)) {
              const sourceOf = (id: number): AttachmentSource => {
                const upload = byId.get(id)!;
                return {
                  url: upload.url,
                  filename: upload.originalFilename,
                  contentType: upload.contentType,
                };
              };
              const createdAt = new Date();
              direct = {
                rowInput,
                source: {
                  authorName: user.name,
                  authorId: user.id,
                  createdAt,
                  message,
                  transcript: null,
                  clientInfo: rowInput.clientInfo,
                  images: imageUploadIds.map(sourceOf),
                  voice: voiceUploadId == null ? null : sourceOf(voiceUploadId),
                },
              };
              return {
                id: null,
                message,
                voiceUploadId,
                imageUploadIds,
                createdAt: createdAt.toISOString(),
              };
            }

            const row = await discoveryRepo.createFeedbackWithUploads(ctx, rowInput);

            return {
              id: row.id,
              message,
              voiceUploadId,
              imageUploadIds,
              createdAt: row.createdAt.toISOString(),
            };
          },
        ),
      );

      /**
       * NO `Location` HEADER, AND IT IS A DELIBERATE DEPARTURE FROM §1.5's
       * STATUS TABLE ("201 — created; `Location` header and the resource in
       * `data`")
       * There is no `GET /feedback/{id}` and there is not going to be one:
       * reading a submission back is TRIAGE, triage carries the submitter's
       * email and the Linear link and the operator's reply, and it lives at
       * `/admin/feedbacks` behind `users.admin` at tier `internal`
       * (src/schemas/feedback.ts argues this at length). This handler used to
       * set `Location: /api/v1/feedback/{id}` anyway — an address deliberately
       * not routed, so the generated client's create-then-follow pattern got a
       * 404 from a header the SERVER told it to follow. A header pointing at
       * `/admin/feedbacks/{id}` would be worse: an address the submitter is
       * refused at, and a 403/404 handed to the one person entitled to the
       * row.
       *
       * The created resource is in `data` — id, message, attachments and the
       * row's own `createdAt` — which is everything a `Location` would have
       * been dereferenced for.
       *
       * THIS NEEDS A RULING to confirm or reverse: the alternative is to add
       * `GET /feedback/{id}` scoped to the author (drizzle/0019's
       * `feedbacks_read` already admits exactly that principal), which is a new
       * operation §2.13 does not list.
       */
      /**
       * NO MAIL HERE. The operator hears about a member's feedback in the
       * weekday morning mail (`notifications/operator-digest.ts`), which finds the row
       * by its empty `operator_alerted_at`; a replay writes no second row, so
       * there is nothing to announce twice.
       */
      if (!created.replay && direct) {
        const { rowInput, source } = direct;
        fileDirectlyInLinear(
          source,
          () =>
            withData({ id: user.id, isStaff: user.admin || user.moderator }, (ctx) =>
              discoveryRepo.createFeedbackWithUploads(ctx, rowInput),
            ),
          request.log,
        );
      }

      return ok(
        created.result,
        created.replay ? { idempotentReplay: true } : {},
      );
    },
  });

  /* the dashboard */

  defineRoute(app, {
    method: "GET",
    url: "/admin/stats",
    visibility: STAFF,
    tier: "internal",
    /**
     * §1.9's SECOND DECLARED CARVE-OUT, in the document as well as on the
     * wire. Every number here counts content the reader cannot open row by
     * row. `GET /groups/{ref}/stats` is the other one and declares it
     * identically.
     */
    aggregateScope: "administrative",
    summary: "Platformens dashboard: totaler, aktivitet, de nyeste og de mest aktive.",
    description:
      "PLATFORM ADMINS ONLY — `users.admin`, not `moderator` and not a group " +
      "role (ruling O-20). The counts come from SECURITY DEFINER functions " +
      "that re-assert that in SQL, because a dashboard filtered by the " +
      "reader's own memberships reports confidently wrong numbers, which is " +
      "worse than an error. `meta.scope: \"administrative\"` says the numbers " +
      "are not numbers about the reader.",
    response: { data: AdminStatsSchema },
    handler: async (request) => {
      /**
       * BEFORE ANY STAT FUNCTION IS TOUCHED. `app_assert_platform_admin()`
       * would RAISE for a site moderator and the request would answer 500 —
       * an unhandled database error where an authorization decision belongs.
       */
      requireSiteAdmin(request);

      const stats = await request.data(async (ctx) => {
        /**
         * The SQL guard is now unreachable, which is the intended state: the
         * route decides, and the function asserting the same thing is the
         * backstop under a forgotten check (src/data/discovery.ts's header
         * says so). If it ever fires it is a bug, and it surfaces as a 500 on
         * purpose.
         */
        const [totals, activity, newUsers, newGroups, topGroups, topUsers, topPosts] =
          await Promise.all([
            discoveryRepo.adminTotals(ctx),
            discoveryRepo.adminActivity(ctx, ADMIN_ACTIVITY_DAYS),
            discoveryRepo.adminNewUsers(ctx, ADMIN_TOP_LIMIT),
            discoveryRepo.adminNewGroups(ctx, ADMIN_TOP_LIMIT),
            discoveryRepo.adminTopGroups(ctx, ADMIN_TOP_DAYS, ADMIN_TOP_LIMIT),
            // The two lists `AdminStats` keeps for one deploy.
            discoveryRepo.adminTopUsers(ctx, ADMIN_TOP_DAYS, ADMIN_TOP_LIMIT),
            discoveryRepo.adminTopPosts(ctx, ADMIN_TOP_DAYS, ADMIN_TOP_LIMIT),
          ]);
        const publicUploadIds = await publicTierSet(
          ctx,
          [...newGroups, ...topGroups].map((row) => row.coverImageId),
        );

        return serializeAdminStats({
          activityDays: ADMIN_ACTIVITY_DAYS,
          topDays: ADMIN_TOP_DAYS,
          totals,
          activity,
          newUsers,
          newGroups,
          topGroups,
          topUsers,
          topPosts,
          publicUploadIds,
        });
      });

      // The runtime half of the carve-out (§1.9). Declared in BOTH places on
      // purpose: the extension is what an auditor greps, this is what a client
      // reads.
      return ok(stats, { scope: "administrative" });
    },
  });

  /* the triage queue */

  defineRoute(app, {
    method: "GET",
    url: "/admin/feedbacks",
    visibility: STAFF,
    tier: "internal",
    summary: "Feedback-køen: filtrér på status, Linear-sag og fritekst.",
    description:
      "Ported for real (ruling O-20b), NOT 501. Cursor-paged on " +
      "`(createdAt, id)` (§1.3) — the legacy endpoint was `?page=` with a " +
      "`total`, a `per_page` and a `counts{}` block, none of which survive " +
      "§1.3. Platform admins only (`users.admin`).",
    schema: { querystring: FeedbackListQuery },
    response: { collection: AdminFeedbackSchema },
    handler: async (request) => {
      requireSiteAdmin(request);

      const query = request.query;
      const limit = limitOf(query);
      const filter = {
        status: query.status ?? null,
        hasLinearIssue: query.hasLinearIssue ?? null,
        query: query.q ?? "",
        awaitingFixReply: query.awaitingFixReply === true,
      };

      // §1.3: EVERY active filter is in the fingerprint, or a cursor from one
      // filtered list silently pages another.
      const fingerprint = cursorFingerprint(
        "adminFeedbacks",
        filter.status ?? "",
        filter.hasLinearIssue == null ? "" : String(filter.hasLinearIssue),
        filter.query,
        filter.awaitingFixReply ? "awaitingFixReply" : "",
      );
      const cursor = query.cursor
        ? decodeCursor(query.cursor, fingerprint)
        : null;

      // Read ONCE for the whole page: `can.createLinearIssue` and friends are
      // the same answer for every row, and asking three clients per row would
      // be twenty answers to one question.
      const integrations = feedbackIntegrations();

      const result = await request.data(async (ctx) => {
        const page = await discoveryRepo.listFeedbacksPage(ctx, filter, {
          limit,
          after: cursor ? { key: cursor.key, id: cursor.id } : null,
        });

        return {
          page,
          items: await renderFeedbacks(ctx, page.rows, integrations),
        };
      });

      return okPage(
        result.items,
        pageInfo({
          limit,
          hasMore: result.page.hasMore,
          fingerprint,
          last: result.page.last,
        }),
      );
    },
  });

  /**
   * The facets beside the list — not a `total` on it (OSO-433). The filter tabs
   * said "Alle / Åbne / Løste / Ignorerede" and claimed no size, because the
   * legacy `counts{}` block hung off the collection and §1.3 deleted it with
   * `?page=` and `total`. An admin therefore could not see how much was waiting
   * without walking a cursor.
   *
   * This is the same answer `/group-locations` is for the map: THE AGGREGATE
   * IS ITS OWN RESOURCE, and it runs the same predicate as the drill-down, so
   * a facet and the list behind it cannot disagree. `status` is not accepted
   * — it is the field being faceted.
   */
  defineRoute(app, {
    method: "GET",
    url: "/admin/feedbacks/counts",
    visibility: STAFF,
    tier: "internal",
    /**
     * §1.9 again: these count submissions from people the reader has no other
     * route to, so the carve-out is declared in the document and on the wire,
     * exactly as `/admin/stats` and `/groups/{ref}/stats` declare theirs.
     */
    aggregateScope: "administrative",
    summary: "Antal feedback pr. status, under de samme filtre som listen.",
    description:
      "The filter tabs' numbers. NOT the legacy `counts{}` block, which sat " +
      "on the collection and disagreed with itself from page 2 (§1.3): this " +
      "is an aggregate resource of its own, like `GET /group-locations` " +
      "beside `GET /groups?location=`. `q` and `hasLinearIssue` are accepted " +
      "and applied EXACTLY as the list applies them, so a tab and the page " +
      "behind it cannot disagree; `status` is not accepted, because it is " +
      "the field being faceted. `all` is the sum, published rather than added " +
      "up by the client, so the four numbers come from one snapshot. " +
      "Platform admins only (`users.admin`).",
    schema: { querystring: FeedbackCountsQuery },
    response: { data: AdminFeedbackCountsSchema },
    handler: async (request) => {
      requireSiteAdmin(request);

      const filter = {
        hasLinearIssue: request.query.hasLinearIssue ?? null,
        query: request.query.q ?? "",
      };

      const counts = await request.data((ctx) =>
        discoveryRepo.feedbackStatusCounts(ctx, filter),
      );

      return ok(
        {
          all: counts.open + counts.solved + counts.ignored,
          open: counts.open,
          solved: counts.solved,
          ignored: counts.ignored,
          awaitingFixReply: counts.awaitingFixReply,
        },
        { scope: "administrative" },
      );
    },
  });

  defineRoute(app, {
    method: "PATCH",
    url: "/admin/feedbacks/:id",
    visibility: STAFF,
    tier: "internal",
    summary: "Sæt en feedbacks triage-status.",
    description:
      "Ported for real (ruling O-20b). PUT became PATCH (§1.7): the body " +
      "names only what changes, and an empty body is a no-op that returns " +
      "the row rather than a 422 for asking for nothing. A well-formed " +
      "request from a non-admin is 403 and changes nothing. NOTE: Fastify " +
      "validates the body BEFORE any handler, so a MALFORMED body is 422 for " +
      "everybody, including a stranger — byte-identically, which is what " +
      "keeps it from being an oracle (pinned in test/api-v1-admin.test.ts). " +
      "`fixReplyDismissed: true` is \"Intet svar nødvendigt\": it takes a " +
      "fixed row out of `awaitingFixReply` without mailing anyone.",
    schema: {
      params: FeedbackIdParams,
      body: UpdateAdminFeedbackBodySchema,
    },
    response: { data: AdminFeedbackSchema },
    handler: async (request) => {
      /**
       * FIRST INSIDE THE HANDLER — before the row is looked up, so a 403 and a
       * 404 cannot be used together to enumerate feedback ids.
       *
       * It is NOT before the body schema: Fastify runs validation ahead of
       * `preHandler`, so a malformed body is refused before any authorization
       * code executes. The legacy handler could order those two because it
       * parsed the body itself. That difference is harmless here and is
       * asserted rather than assumed: the 422 is byte-identical for an admin,
       * a stranger and a nonexistent id, so it discloses nothing — and the
       * body vocabulary is in `openapi.json` anyway.
       */
      requireSiteAdmin(request);

      const id = request.params.id;
      const { status, fixReplyDismissed } = request.body;

      const integrations = feedbackIntegrations();

      const document = await request.data(async (ctx) => {
        const existing = await loadFeedback(ctx, id);
        let changed = false;

        if (status !== undefined && status !== existing.status) {
          await discoveryRepo.setFeedbackStatus(ctx, id, status);
          changed = true;
        }
        if (
          fixReplyDismissed !== undefined &&
          fixReplyDismissed !== (existing.fixReplyDismissedAt != null)
        ) {
          await discoveryRepo.setFeedbackFixReplyDismissed(ctx, id, fixReplyDismissed);
          changed = true;
        }

        const row = changed ? await loadFeedback(ctx, id) : existing;
        return renderFeedback(ctx, row, integrations);
      });

      return ok(document);
    },
  });

  /* the four integrations */

  /**
   * BUILT FOR REAL — the second half of ruling O-20b (completeness audit §3)
   *
   * These four answered `501 notImplemented` on the argument that the spec had
   * left them undesigned. The argument did not survive the Step 4 audit: §4.1
   * deletes `/theta/*` in ONE commit, `src/routes/admin-feedback.ts` is 520
   * working lines behind a live screen with 35 passing tests, and
   * `next-app/lib/hooks/useAdminFeedbacks.ts` calls all six. Shipping the
   * stubs would have turned four working staff features off on the day of the
   * cutover — which is a decision, and it was not one anybody had made.
   *
   * They were SHAPED at 501 precisely so that filling them in would be
   * additive, and it was: same paths, same params, same declared responses.
   * The only wire change is that `AdminFeedback.can` grew three members, which
   * D11 required the moment the operations became reachable.
   *
   * The gate runs first, in all four, and it is not decoration:
   * `requireSiteAdmin(request)` is the FIRST statement of every handler —
   * before the row is looked up, before an integration is asked whether it is
   * configured, before any outbound call. §0.2: decide the CALLER'S CAPABILITY
   * before the TARGET'S STATE, or the 403/404 split becomes an enumeration
   * oracle. It mattered when these were stubs (a non-admin must not learn from
   * a 501 that the route exists) and it matters more now that the alternative
   * answers include `404`, `422 nothingToTranscribe` and `502` — each of which
   * would otherwise tell a moderator something about a row they may not read.
   *
   * An upstream failure is a 502 that names the upstream: `linearUnavailable`,
   * `mediaUnreadable`, `audioTranscodeFailed`, `transcriptionUnavailable`.
   * `message` is Danish and is never switched on (§1.13), so the CODE is the
   * only place "ffmpeg is not installed" can be distinguished from "syv.ai
   * is down" — and a staff user does different things about those two. The 422
   * family stays for the things the caller or the operator can fix:
   * `integrationNotConfigured`, `nothingToTranscribe`, `noRecipientAddress`,
   * `emailDisabled`.
   */

  defineRoute(app, {
    method: "POST",
    url: "/admin/feedbacks/:id/linear-issue",
    visibility: STAFF,
    tier: "internal",
    summary: "Opret en Linear-sag ud fra en feedback.",
    description:
      "ONE ISSUE PER SUBMISSION, ENFORCED BY THE DATABASE. A submission that " +
      "already carries a `linearIssueUrl` is returned untouched and no " +
      "second issue is created; a submission whose issue is BEING created " +
      "right now — by another admin, by a double-click, or by a repeat of " +
      "this same request — is `409 linearIssueInFlight`, which is safe to " +
      "retry and answers 200 with the issue once the first request lands. " +
      "The row is CLAIMED before Linear is called, so the guarantee does not " +
      "depend on the caller's `Idempotency-Key`: that header is REQUIRED " +
      "(D13) and gives a repeat of the same request the same answer, but it " +
      "can only ever serialise requests that share a key, and a client that " +
      "mints one per POST sends two. The issue body carries the submitter, " +
      "the message and every attachment COPIED into Linear's own asset " +
      "store (a Theta media URL needs a Theta session), with the transcript " +
      "folded in when there is one — so transcribe first. Linear refusing " +
      "or timing out is `502 linearUnavailable`, writes nothing, and " +
      "releases both the claim and the key.",
    schema: { params: FeedbackIdParams },
    response: { data: AdminFeedbackSchema },
    handler: async (request) => {
      requireSiteAdmin(request);
      const user = request.requireUser();
      const id = request.params.id;

      /**
       * BEFORE THE ROW IS READ, because it is not a fact about the row: an
       * unconfigured deployment answers the same way for every id, so this
       * cannot be used to tell a real feedback from an invented one.
       */
      const integrations = feedbackIntegrations();
      if (!canCreateLinearIssue(true, integrations)) {
        throw new Problem("integrationNotConfigured", {
          message: t(adminMessages).linearNotConfigured,
        });
      }

      const key = requireIdempotencyKey(request);
      const requestHash = requestFingerprint(request);
      const client = currentLinearClient(request.log);

      /**
       * THREE SHORT TRANSACTIONS, THE NETWORK BETWEEN THEM, AND A CONSTRAINT
       * instead of an inspection. This handler was one transaction wrapped
       * around the whole Linear conversation, and the review proved both halves
       * of that wrong at once.
       *
       * WHAT IT CLAIMED: `idempotencyRepo.claim` is
       * `INSERT … ON CONFLICT DO NOTHING`, so a concurrent second tap blocks
       * on the key and replays rather than creating a second issue — and
       * therefore holding the transaction open across the call buys a real
       * guarantee.
       *
       * WHAT WAS TRUE: the key serialises only requests that SHARE a key, and
       * `packages/api-client/src/index.ts` mints a FRESH key for every POST
       * when the caller passes none — which is exactly what a double-click
       * sends. Two taps, two keys: `createIssue` was called TWICE, both
       * answered 200, and the row recorded only the second. The first issue
       * existed in Linear with nothing in this database pointing at it, so
       * "idempotent by inspection" could never find it and no admin could be
       * told it was there. Meanwhile a pooled connection sat
       * `idle in transaction` for `issueCreate` plus one `uploadFile` PER
       * ATTACHMENT at 30 s each — and the attachment count was chosen by the
       * SUBMITTER — so one click could pin a tenth of `DATABASE_POOL_MAX`
       * for minutes and ten of them could block every request on the service.
       *
       * Both are gone. The shape now:
       *
       *   1. ONE SHORT TRANSACTION — claim the key (`beginOnce`), read the
       *      row, answer immediately if it is already linked, resolve the
       *      attachments, and CLAIM THE ROW with the conditional UPDATE in
       *      drizzle/0022. Commit.
       *   2. NO TRANSACTION AT ALL — talk to Linear for as long as it takes.
       *   3. ONE SHORT TRANSACTION — record the issue if the row is still
       *      unlinked, record the idempotent answer, re-render. Commit.
       *
       * THE INVARIANT IS THE CLAIM, NOT THE KEY. Step 1's UPDATE matches only
       * a row with no issue and no live claim, so the second of two concurrent
       * taps — under any key, or none — matches nothing and is told
       * `409 linearIssueInFlight`, an answer it can simply retry. `calls = 1`
       * is asserted by firing two requests with two keys and COUNTING, which
       * is the only proof this kind of claim admits.
       *
       * PREVENTION, NOT ADOPTION, AND THAT IS THE HONEST ANSWER. An issue
       * created in Linear that this database does not know about is
       * unreachable: `issueCreate` takes no deduplication token from us and
       * there is no query that safely says "the issue for feedback 41", so
       * nothing here can adopt it after the fact. What CAN be done is stop it
       * being created — done, above — and make the one remaining case
       * VISIBLE: a crash between step 2 and step 3 leaves the claim standing,
       * and `linear_issue_claimed_at IS NOT NULL AND linear_issue_url IS NULL`
       * (indexed) is the query that names every such row. The old shape left
       * no trace whatsoever. The claim expires after
       * `LINEAR_ISSUE_CLAIM_SECONDS` — derived from the work it covers, not
       * picked — so the row is retryable rather than stranded, and the retry
       * creates one duplicate a human closes.
       *
       * EVERY FAILURE PATH RELEASES BOTH CLAIMS. The key is committed before
       * the call now, so a Linear outage that used to roll it back has to
       * `forgetOnce` it explicitly, or the button would be dead for the
       * 24-hour retention window.
       */
      const begun = await request.data(async (ctx) => {
        const claim = await beginOnce<AdminFeedback>(ctx, {
          userId: user.id,
          key,
          requestHash,
        });
        // A repeat under the same key WHILE the first is still talking to
        // Linear. The one-transaction form cannot see this state; here it is
        // ordinary, and it is the same condition as losing the row claim
        // below, so it gets the same answer.
        if (claim.state === "inFlight") throw new Problem("linearIssueInFlight");
        if (claim.state === "replay") {
          return { replay: true as const, document: claim.result };
        }

        const row = await loadFeedback(ctx, id);

        // IDEMPOTENT BY INSPECTION, WHICH IS NOW THE FAST PATH RATHER THAN
        // THE GUARANTEE. No external call, no write, and the capability block
        // still says `createLinearIssue: true` because this request SUCCEEDED
        // — see modules/feedback/capabilities.ts.
        if (row.linearIssueUrl) {
          const document = await renderFeedback(ctx, row, integrations);
          await finishOnce(ctx, { userId: user.id, key, status: 200, body: document });
          return { replay: false as const, document };
        }

        // Resolved INSIDE this transaction and carried out of it: the bytes
        // are read from the store during step 2, where no connection is held.
        const source = issueSource(row, await attachmentSources(ctx, row));

        const token = await discoveryRepo.claimFeedbackForLinearIssue(ctx, id, {
          adminId: user.id,
          staleAfterSeconds: LINEAR_ISSUE_CLAIM_SECONDS,
        });
        // THE CONSTRAINT SPOKE. Somebody else owns the create; throwing here
        // rolls back the key claim with it, so this caller's key is not
        // burned by losing a race it can simply re-run.
        if (!token) throw new Problem("linearIssueInFlight");

        return { replay: false as const, source, token };
      });

      if ("document" in begun) {
        return ok(begun.document, begun.replay ? { idempotentReplay: true } : {});
      }

      /* Step 2. No transaction is open across any of this. */
      const { source, token } = begun;
      let issue;
      try {
        issue = await client.createIssue({
          title: issueTitle(source),
          description: await buildIssueDescription(source, client),
        });
      } catch (err) {
        request.log.error(
          { err: err instanceof Error ? err.message : String(err), id },
          "linear create_issue failed",
        );
        // The row goes back to unclaimed and the key goes back to unused:
        // a Linear outage must leave the next tap a FIRST attempt, not a
        // `409` for the length of the takeover window.
        //
        // AND A FAILING CLEANUP MUST NOT REPLACE THE ANSWER. If the database
        // is the thing that is unwell, the caller still needs to hear
        // `502 linearUnavailable` rather than a 500 about the tidying up —
        // the claim expires on its own, which is what the window is for.
        try {
          await request.data(async (ctx) => {
            await discoveryRepo.releaseFeedbackLinearIssueClaim(ctx, id, token);
            await forgetOnce(ctx, { userId: user.id, key });
          });
        } catch (cleanup) {
          request.log.error(
            {
              err: cleanup instanceof Error ? cleanup.message : String(cleanup),
              id,
            },
            "could not release the linear-issue claim after a failed create",
          );
        }
        if (err instanceof LinearError) throw new Problem("linearUnavailable");
        throw err;
      }

      /* Step 3. Record it. */
      const recorded = await request.data(async (ctx) => {
        // Conditional: `WHERE linear_issue_url IS NULL`. `false` means the row
        // was linked by somebody else while this call was out — only reachable
        // through a takeover — and the issue just created is an orphan.
        const stored = await discoveryRepo.recordFeedbackLinearIssue(ctx, id, {
          identifier: issue.identifier,
          url: issue.url,
        });
        const row = await discoveryRepo.findFeedbackV1(ctx, id);
        if (!row) return { gone: true as const };

        const document = await renderFeedback(ctx, row, integrations);
        await finishOnce(ctx, { userId: user.id, key, status: 200, body: document });
        return { gone: false as const, stored, document };
      });

      if (recorded.gone || !recorded.stored) {
        // THE ONLY PLACE THIS ISSUE IS EVER NAMED. It exists in Linear and
        // this database will not point at it, so the identifier goes in the
        // log at `error` — a human closing it is the whole recovery path.
        request.log.error(
          {
            id,
            identifier: issue.identifier,
            url: issue.url,
            reason: recorded.gone ? "feedback deleted" : "row already linked",
          },
          "linear issue created but not recorded — orphan in Linear",
        );
      }
      if (recorded.gone) {
        // The claim died with the row; the key would otherwise stay claimed
        // and unanswered, so a retry would be a 409 rather than a 404. Same
        // rule as above: the tidying up never replaces the answer.
        try {
          await request.data((ctx) => forgetOnce(ctx, { userId: user.id, key }));
        } catch {
          /* the key expires with the retention window */
        }
        throw new Problem("notFound");
      }

      /**
       * A REPLY SENT BEFORE THE ISSUE EXISTED is carried over as a comment
       * (drizzle/0132). Only when this request is the one that linked the
       * row; best-effort, and a failure leaves it for the next push.
       */
      if (recorded.stored) {
        const posted = await pushRepliesToLinear({
          feedbackId: id,
          runData: (fn) => request.data(fn),
          client,
          log: request.log,
        });
        if (posted > 0) {
          const document = await request.data(async (ctx) =>
            renderFeedback(ctx, await loadFeedback(ctx, id), integrations),
          );
          // The recorded idempotent answer stays the pre-push one: a replay
          // says `postedToLinear: false` for a reply that went, which the
          // next read corrects. Not worth a second write.
          return ok(document);
        }
      }

      return ok(recorded.document);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/admin/feedbacks/:id/linear-issue/link",
    visibility: STAFF,
    tier: "internal",
    summary: "Knyt en feedback til en eksisterende Linear-sag.",
    description:
      "For the second report of a known bug: link the row to an issue that " +
      "already exists instead of creating another. `issue` is the " +
      "identifier (`OSO-123`) or the issue's Linear URL. SEVERAL FEEDBACKS " +
      "MAY SHARE ONE ISSUE, and each is moved by the Linear sync and lands " +
      "in \"Fikset – mangler svar\" on its own. A row already linked to THIS " +
      "issue answers 200 unchanged; to another, `409 conflict`; while an " +
      "issue is being created for it, `409 linearIssueInFlight`. " +
      "`422 validationFailed` on `issue` when it is not an issue reference " +
      "or Linear has no such issue (field code `notFound`), " +
      "`502 linearUnavailable` when Linear cannot be asked. If " +
      "the issue is already completed the row is marked fixed at once. " +
      "Replies already sent are posted to the issue as comments. Linking " +
      "twice is the same link, so no `Idempotency-Key`.",
    schema: { params: FeedbackIdParams, body: LinkLinearIssueBodySchema },
    response: { data: AdminFeedbackSchema },
    handler: async (request) => {
      requireSiteAdmin(request);
      const id = request.params.id;
      const integrations = feedbackIntegrations();
      if (!integrations.linear) {
        throw new Problem("integrationNotConfigured", {
          message: t(adminMessages).linearNotConfigured,
        });
      }

      // An issue that is malformed or that Linear does not have is a bad
      // `issue` FIELD — `validationFailed` naming it, not a code of its own
      // (a new problem code widens every operation's error enum).
      const badIssue = (code: "validationFailed" | "notFound") =>
        new Problem("validationFailed", {
          fields: [{ path: "issue", code, message: t(adminMessages).linearIssueNotFound }],
        });
      // Linked to another issue: the generic `conflict`, with its sentence.
      const alreadyLinked = () =>
        new Problem("conflict", { message: t(adminMessages).linearIssueAlreadyLinked });

      const identifier = parseLinearIssueRef(request.body.issue);
      if (!identifier) throw badIssue("validationFailed");

      // Before Linear is asked: an answer that does not need it.
      const before = await request.data((ctx) => loadFeedback(ctx, id));
      if (before.linearIssueUrl) {
        if (before.linearIssueIdentifier?.toUpperCase() === identifier) {
          return ok(await request.data((ctx) => renderFeedback(ctx, before, integrations)));
        }
        throw alreadyLinked();
      }

      const client = currentLinearClient(request.log);
      let issue;
      try {
        issue = await client.findIssue(identifier);
      } catch (err) {
        request.log.error(
          { err: err instanceof Error ? err.message : String(err), id, identifier },
          "linear find_issue failed",
        );
        throw new Problem("linearUnavailable");
      }
      if (!issue) throw badIssue("notFound");

      await request.data(async (ctx) => {
        const linked = await discoveryRepo.linkFeedbackLinearIssue(
          ctx,
          id,
          { identifier: issue.identifier, url: issue.url },
          LINEAR_ISSUE_CLAIM_SECONDS,
        );
        if (!linked) {
          const now = await loadFeedback(ctx, id);
          if (now.linearIssueIdentifier === issue.identifier) return;
          throw now.linearIssueUrl ? alreadyLinked() : new Problem("linearIssueInFlight");
        }
        // Linked to something already done: it is fixed now, not at the
        // next sync. A cancelled issue is left for a human — linking says
        // "this is the same thing", not "ignore it".
        if (issue.stateType === "completed" && before.status === "open") {
          await discoveryRepo.markFeedbackFixed(ctx, id);
        }
      });

      await pushRepliesToLinear({
        feedbackId: id,
        runData: (fn) => request.data(fn),
        client,
        log: request.log,
      });

      return ok(
        await request.data(async (ctx) =>
          renderFeedback(ctx, await loadFeedback(ctx, id), integrations),
        ),
      );
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/admin/feedbacks/:id/transcribe",
    visibility: STAFF,
    tier: "internal",
    summary: "Transskribér en stemmebesked.",
    description:
      "THREE UPSTREAMS, AND THE ERROR SAYS WHICH ONE GAVE WAY: the upload " +
      "store (`502 mediaUnreadable`), ffmpeg (`502 audioTranscodeFailed` — " +
      "the memo is WebM or Ogg and the transcriber only decodes WAV), and " +
      "the transcription service (`502 transcriptionUnavailable`). A single " +
      "opaque 502 for all three is not an answer a staff user can act on. " +
      "`422 nothingToTranscribe` when the submission has no voice memo, " +
      "`422 integrationNotConfigured` when this deployment has no " +
      "transcription service. Re-running overwrites the transcript, so no " +
      "`Idempotency-Key` is required: nothing is created and a repeat of the " +
      "same request produces the same row.",
    schema: { params: FeedbackIdParams },
    response: { data: AdminFeedbackSchema },
    handler: async (request) => {
      requireSiteAdmin(request);
      const id = request.params.id;
      const integrations = feedbackIntegrations();

      /**
       * THREE TRANSACTIONS, AND HERE THAT IS THE RIGHT SHAPE — the opposite
       * call from `linear-issue` one route up, for a reason that is about the
       * effect rather than about taste.
       *
       * The transcription client allows 300 SECONDS (a minute of speech is not
       * a sub-second operation) and ffmpeg allows 120. Holding a pooled
       * connection for five minutes is not a trade worth making, and there is
       * nothing to protect by making it: this operation creates NO durable
       * record anywhere, so two simultaneous clicks transcribe the same memo
       * twice and write the same text. Wasteful, never wrong. `linear-issue`
       * holds its transaction because a duplicate there is an issue in
       * somebody else's tracker that cannot be undone from here.
       */
      const { row, attachments } = await request.data(async (ctx) => {
        const found = await loadFeedback(ctx, id);
        return { row: found, attachments: await attachmentSources(ctx, found) };
      });

      // The row's state, in the order the legacy route asked it, so a screen
      // that has learned these messages keeps getting the same one.
      if (!hasVoiceMemo(row)) throw new Problem("nothingToTranscribe");
      if (!integrations.transcription) {
        throw new Problem("integrationNotConfigured", {
          message: t(adminMessages).transcriptionNotConfigured,
        });
      }
      // Follows from `hasVoiceMemo`, which reads the same two columns.
      if (!canTranscribeFeedback(true, row, integrations)) {
        throw new Problem("nothingToTranscribe");
      }

      /* UPSTREAM 1 — THE UPLOAD STORE. */
      let file: StoredFile | null = null;
      if (attachments.voice) file = await readStoredFile(attachments.voice);
      if (!file) {
        request.log.error({ id }, "feedback voice memo could not be read");
        throw new Problem("mediaUnreadable", {
          message: t(adminMessages).voiceMemoUnreadable,
        });
      }

      /**
       * A BOUND BEFORE FFMPEG, because the decoded form is the big one.
       * OSO-700 raised the attachment class to 100 MB, and a voice memo is an
       * ordinary attachment upload — so without this, one staff click turns a
       * 100 MB Opus memo (hours of audio) into WAV at 16 kHz mono, ~32 KB/s,
       * held in a second buffer beside the first, in a pod with 1 GiB. The cap
       * is on the SOURCE because that is what we have before decoding; 25 MB
       * of compressed speech is over an hour, far past any feedback memo.
       */
      if (file.data.byteLength > TRANSCRIBE_MAX_SOURCE_BYTES) {
        throw new Problem("payloadTooLarge", {
          message: t(adminMessages).voiceMemoTooLong,
        });
      }

      /* UPSTREAM 2 — FFMPEG. UPSTREAM 3 — THE TRANSCRIBER. */
      let text: string;
      try {
        const wav = await toWav(file.data);
        text = await currentTranscriptionClient().transcribe(wav);
      } catch (err) {
        const kind =
          err instanceof AudioTranscodeError ? "transcode" : "transcribe";
        request.log.error(
          { err: err instanceof Error ? err.message : String(err), kind, id },
          "transcription failed",
        );
        if (err instanceof AudioTranscodeError) {
          throw new Problem("audioTranscodeFailed");
        }
        if (err instanceof TranscriptionError) {
          throw new Problem("transcriptionUnavailable");
        }
        throw err;
      }

      const document = await request.data(async (ctx) => {
        // The gate is per REQUEST, not per transaction, and it already ran.
        // What has to be re-checked is the ROW: it can have been deleted while
        // the transcriber was working, and writing a transcript to a row that
        // is gone must be a 404 rather than an update that touches zero rows.
        await loadFeedback(ctx, id);
        await discoveryRepo.setFeedbackTranscript(ctx, id, text, new Date());
        return renderFeedback(ctx, await loadFeedback(ctx, id), integrations);
      });

      return ok(document);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/admin/feedbacks/:id/reply",
    visibility: STAFF,
    tier: "internal",
    summary: "Send et svar til afsenderen.",
    description:
      "`repliedAt` MEANS QUEUED, NOT DELIVERED — the field's own description " +
      "says so on the wire, which is where a client can read it. This " +
      "service has no synchronous send: the composed message is put on " +
      "`theta.mail` in the same transaction that records the reply, and a " +
      "job delivers it with retries, which is " +
      "better than the plugin's `deliver_now` for a transient failure and " +
      "worse for a permanently undeliverable address. `Idempotency-Key` is " +
      "REQUIRED (D13): an email cannot be unsent, and 'I clicked send once " +
      "and it sent twice' is the failure that rule exists for. The reply " +
      "goes FROM the Theta identity with the admin's address as `Reply-To`, " +
      "never as the person. `422 noRecipientAddress` when the submitter's " +
      "account carries no address (or has been erased), `422 emailDisabled` " +
      "while the mail kill switch is off — said here, where the admin can " +
      "still do something about it, rather than dropped silently by the " +
      "transport. Every reply is LOGGED (`replies`) and, when the row has a " +
      "Linear issue, posted to it as a comment after the mail is queued — " +
      "best-effort: a reply Linear did not take is posted by the next reply " +
      "or link.",
    schema: {
      params: FeedbackIdParams,
      body: ReplyToFeedbackBodySchema,
    },
    response: { data: AdminFeedbackSchema },
    handler: async (request) => {
      requireSiteAdmin(request);
      const admin = request.requireUser();
      const id = request.params.id;
      const { subject, body } = request.body;

      const integrations = feedbackIntegrations();
      const key = requireIdempotencyKey(request);
      const requestHash = requestFingerprint(request);

      /**
       * THE MAIL IS QUEUED BY THE TRANSACTION THAT RECORDS THE REPLY
       * (`sendEmailInTx`, OSO-1616), because of what `repliedAt` MEANS: it is
       * declared on the wire as "queued, not delivered". So the card says the
       * submitter was answered exactly when the mail is on the queue. Before
       * there was a transactional enqueue this route enqueued first, on the
       * queue's own connection, and accepted the other failure: the mail out
       * and the write rolled back.
       *
       * `once()` is what makes "send again" safe: a repeat under the same key
       * REPLAYS rather than queuing a second mail, and a concurrent second tap
       * blocks on the claim (`INSERT … ON CONFLICT DO NOTHING`) and then
       * replays too.
       */
      const sent = await request.data(async (ctx) =>
        once(ctx, { userId: admin.id, key, requestHash, status: 200 }, async () => {
          const row = await loadFeedback(ctx, id);

          if (row.userEmail == null || row.userEmail === "") {
            throw new Problem("noRecipientAddress");
          }
          if (!integrations.email) throw new Problem("emailDisabled");
          // Both of the above, from the predicate `can.reply` publishes.
          if (!canReplyToFeedback(true, row, integrations)) {
            throw new Problem("emailDisabled");
          }

          const to = row.userEmail;
          const adminName = admin.name?.trim() || "Theta";
          await sendEmailInTx(
            ctx,
            // In the submitter's language, not the admin's.
            withLocale(row.userLocale, () => buildFeedbackReplyEmail({
              to,
              // The one mail in this service whose Reply-To is a PERSON: it is
              // a conversation opener, and the answer has to reach the admin
              // who wrote it. `from` stays the Theta identity, so SPF and DKIM
              // still line up and nothing is spoofed.
              replyTo: admin.email,
              // O-21/O-22: `users.username` is dropped (drizzle/0023), so
              // neither name here can come from it. The legacy handler used
              // it for both.
              recipientName: row.userName?.trim() || null,
              adminName,
              // A person answered, so their face heads the reply (OSO-1582).
              // Always a URL: without a photo it is the letter avatar.
              adminAvatar: appUrl(
                avatarObject({ name: adminName, avatarUploadId: admin.avatarUploadId }).medium,
              ),
              subject,
              body,
              // For a voice memo the transcript is the only quotable part;
              // with neither there is nothing to quote and the block is
              // omitted rather than left empty.
              original: row.message || row.transcript || null,
            })),
            request.log,
          );

          // The log entry AND the row's latest-reply columns (drizzle/0132).
          await discoveryRepo.addFeedbackReply(ctx, id, {
            subject,
            body,
            adminId: admin.id,
            at: new Date(),
          });

          return renderFeedback(ctx, await loadFeedback(ctx, id), integrations);
        }),
      );

      /**
       * THE REPLY AS A LINEAR COMMENT, after the commit and never on a replay.
       * Best-effort: `pushRepliesToLinear` never throws, and a reply it could
       * not post stays unposted for the next push (another reply, a link).
       * The answer above is re-read so `postedToLinear` is true when it went.
       */
      if (!sent.replay && sent.result.linearIssueUrl) {
        const posted = await pushRepliesToLinear({
          feedbackId: id,
          runData: (fn) => request.data(fn),
          client: currentLinearClient(request.log),
          log: request.log,
        });
        if (posted > 0) {
          const document = await request.data(async (ctx) =>
            renderFeedback(ctx, await loadFeedback(ctx, id), integrations),
          );
          return ok(document);
        }
      }

      return ok(sent.result, sent.replay ? { idempotentReplay: true } : {});
    },
  });

  /**
   * The collection-level action — no id segment, and a PAGE for an answer. It
   * acts on the SET of open, Linear-linked submissions rather than on one row,
   * which is why it sits at `/admin/feedbacks/sync-linear` and not under an id.
   * Its answer is the rows whose status it MOVED, cursor-paged like every other
   * collection in the surface (D4, no exceptions).
   *
   * IT ONLY EVER MOVES A ROW FORWARD: `completed` → `solved`, `canceled` →
   * `ignored`. Anything still in flight on Linear is left open, so re-running
   * is free and nothing this does can be undone by doing it again. That is
   * also why it needs no `Idempotency-Key`: it is idempotent by construction,
   * which is §1.8's own carve-out.
   *
   * ONE UNREADABLE ISSUE IS SKIPPED, NOT FATAL. `issueStates` and
   * `issueState` return null for a deleted issue or for Linear having a bad
   * minute, precisely so a bulk sync is not lost to one row, and
   * `meta.sideEffects.linearIssuesSkipped`
   * is how a caller that got a 200 finds out it happened. Without that number,
   * "0 rows moved" would mean both "nothing was finished" and "Linear refused
   * every single one", which are not the same news.
   */
  defineRoute(app, {
    method: "POST",
    url: "/admin/feedbacks/sync-linear",
    visibility: STAFF,
    tier: "internal",
    summary: "Hent afsluttede Linear-sagers status tilbage.",
    description:
      "Reads the Linear state of every OPEN, Linear-linked submission and " +
      "applies the terminal ones back: `completed` → `solved`, `canceled` → " +
      "`ignored`. Answers the rows it MOVED, cursor-paged over the candidate " +
      "set (Linear is read in batches of up to 100 issues per round trip, " +
      "and a backlog is walked in bounded pages rather than in one request " +
      "that times out). ONE UNREADABLE " +
      "ISSUE IS SKIPPED, NOT FATAL — `meta.sideEffects.linearIssuesChecked` " +
      "and `…Skipped` report it, because a partial failure and a clean run " +
      "are otherwise the same 200. Forward-only and re-runnable, so no " +
      "`Idempotency-Key` (§1.8). `422 integrationNotConfigured` when this " +
      "deployment has no Linear key.",
    schema: { querystring: z.strictObject({ ...paginationFields }) },
    response: { collection: AdminFeedbackSchema },
    handler: async (request) => {
      requireSiteAdmin(request);

      const integrations = feedbackIntegrations();
      if (!canSyncLinear(true, integrations)) {
        throw new Problem("integrationNotConfigured", {
          message: t(adminMessages).linearNotConfigured,
        });
      }

      const limit = limitOf(request.query);
      /**
       * §1.3: the fingerprint carries everything that decides which rows the
       * walk returns. There is no filter to add — the candidate set is fixed
       * at "open AND linked" — so the operation name is the whole of it, and
       * a cursor minted here cannot be presented to `GET /admin/feedbacks`.
       */
      const fingerprint = cursorFingerprint("adminFeedbacksSyncLinear");
      const cursor = request.query.cursor
        ? decodeCursor(request.query.cursor, fingerprint)
        : null;

      const candidates = await request.data((ctx) =>
        discoveryRepo.feedbacksAwaitingLinearSyncPage(ctx, {
          limit,
          afterId: cursor?.id ?? null,
        }),
      );

      // The same pass the hourly job runs (modules/feedback/linear-sync.ts):
      // issues read in batches, each ONCE however many rows share it, completed →
      // solved + `fixed_at`, canceled → ignored, an unreadable issue skipped.
      const { moved, skipped } = await syncLinearStates({
        candidates: candidates.rows,
        runData: (fn) => request.data(fn),
        client: currentLinearClient(request.log),
      });

      const items = await request.data(async (ctx) => {
        const rows: discoveryRepo.FeedbackV1Row[] = [];
        for (const row of moved) {
          const updated = await discoveryRepo.findFeedbackV1(ctx, row.id);
          // Deleted while Linear was being polled: nothing to report.
          if (updated) rows.push(updated);
        }
        return renderFeedbacks(ctx, rows, integrations);
      });

      const lastCandidate = candidates.rows[candidates.rows.length - 1];

      return okPage(
        items,
        pageInfo({
          limit,
          hasMore: candidates.hasMore,
          fingerprint,
          last:
            lastCandidate == null
              ? null
              : {
                  unpinned: true,
                  key: String(lastCandidate.id),
                  id: lastCandidate.id,
                },
        }),
        {
          sideEffects: {
            linearIssuesChecked: candidates.rows.length,
            linearIssuesSkipped: skipped,
          },
        },
      );
    },
  });

  /* ----------------------------------------- per-group experiment flags */

  /**
   * WHO MAY TURN AN EXPERIMENT ON, kept apart from who may use it.
   *
   * `group_features` is staff-writable by RLS, so these two routes are the
   * only supported way to set one — and the reason they exist at all is that
   * without them the answer to "how do I enable this for a group" is an INSERT
   * run by hand against production, which is not an answer.
   *
   * The group is addressed by id or slug like every other `{ref}`, but through
   * `loadGroupAccessByRef` rather than the `group` visibility machinery: these
   * are STAFF routes about a group, not routes scoped to a group the caller is
   * in. Staff see every group, so a 404 here means the group does not exist.
   */
  const FeatureRefParams = z.object({
    ref: z.string().min(1).meta({ description: "Group id or slug" }),
  });
  const GroupFeaturesSchema = z
    .object({
      features: z.array(z.object({ feature: z.string(), enabled: z.boolean() })),
    })
    .meta({ id: "AdminGroupFeatures" });

  /**
   * 422 for a name outside the closed set: the column is free text, so a typo
   * would otherwise become a flag that is silently off forever.
   */
  function knownFeature<F extends string>(known: readonly F[], feature: string): F {
    if ((known as readonly string[]).includes(feature)) return feature as F;
    throw new Problem("validationFailed", {
      fields: [
        {
          path: "feature",
          code: "validationFailed",
          message: t(adminMessages).unknownExperiment(known.join(", ")),
        },
      ] satisfies ProblemField[],
    });
  }

  async function groupIdFromRef(ctx: DataContext, raw: string): Promise<number> {
    const ref = parseGroupRef(raw);
    if (!ref) throw new Problem("notFound");
    const access = await groupsRepo.loadGroupAccessByRef(ctx, ref);
    if (!access) throw new Problem("notFound");
    return access.groupId;
  }

  defineRoute(app, {
    method: "GET",
    url: "/admin/groups/:ref/features",
    visibility: STAFF,
    tier: "internal",
    summary: "Hvilke eksperimenter er slået til for gruppen.",
    description:
      "Staff only. Lists the rows that exist for the group — a feature with " +
      "no row is off and is simply absent, which is the state almost every " +
      "group is in. `enabled: false` is the different statement 'switched on, " +
      "then off again'.",
    schema: { params: FeatureRefParams },
    response: { data: GroupFeaturesSchema },
    handler: async (request) => {
      requireSiteAdmin(request);
      const features = await request.data(async (ctx) => {
        const groupId = await groupIdFromRef(ctx, request.params.ref);
        return groupFeaturesRepo.listFeatures(ctx, groupId);
      });
      return ok({ features });
    },
  });

  defineRoute(app, {
    method: "PUT",
    url: "/admin/groups/:ref/features/:feature",
    visibility: STAFF,
    tier: "internal",
    summary: "Slå et eksperiment til eller fra for gruppen.",
    description:
      "Staff only. PUT rather than PATCH because the body IS the whole state " +
      "of one flag — there is no partial version of a boolean, and repeating " +
      "the same call is the same result, so no `Idempotency-Key` is needed " +
      "(D13 requires one only where a replay would create a second thing). " +
      "An unknown feature name is 422: the set is closed in the application " +
      "even though the column is free text, so a typo cannot become a flag " +
      "that is silently off forever.",
    schema: {
      params: FeatureRefParams.extend({
        feature: z.string().min(1).meta({ description: "Feature name" }),
      }),
      body: z.object({ enabled: z.boolean() }).meta({ id: "SetGroupFeatureBody" }),
    },
    response: { data: GroupFeaturesSchema },
    handler: async (request) => {
      requireSiteAdmin(request);
      const feature = knownFeature(GROUP_FEATURES, request.params.feature);
      const features = await request.data(async (ctx) => {
        const groupId = await groupIdFromRef(ctx, request.params.ref);
        await groupFeaturesRepo.setFeature(ctx, groupId, feature, request.body.enabled);
        return groupFeaturesRepo.listFeatures(ctx, groupId);
      });
      return ok({ features });
    },
  });

  /* ------------------------------------------ per-user experiment grants */

  /**
   * THE PER-USER TWIN OF THE ROUTES ABOVE (OSO-856). A site admin grants an
   * experiment to named people; `GET /me` tells each of them which ones, and
   * the client shows the opt-in only to them.
   *
   * Unlike the group list, GET answers over the WHOLE closed set, absent rows
   * reading `false`: the admin card draws one switch per experiment, and a
   * person nobody has considered has no rows at all.
   */
  const AdminUserFeaturesSchema = z
    .object({
      features: z.array(z.object({ feature: UserFeatureSchema, enabled: z.boolean() })),
    })
    .meta({ id: "AdminUserFeatures" });
  const AdminUserIdParams = z.object({
    id: z.coerce.number().int().positive().meta({ description: "User id" }),
  });

  async function requireUser(ctx: DataContext, userId: number): Promise<void> {
    if (!(await usersRepo.findUserById(ctx, userId))) throw new Problem("notFound");
  }

  async function userFeatureList(
    ctx: DataContext,
    userId: number,
  ): Promise<{ feature: UserFeature; enabled: boolean }[]> {
    const rows = await userFeaturesRepo.listFeatures(ctx, userId);
    const on = new Set(rows.filter((r) => r.enabled).map((r) => r.feature));
    return USER_FEATURES.map((feature) => ({ feature, enabled: on.has(feature) }));
  }

  /**
   * THE PERSON THE ADMIN LOOKED UP — and, since OSO-454, their invitations:
   * who brought them onto Theta, how many they have brought, and the kill
   * switch for their personal links (spec §3.6).
   */
  const AdminUserLookupSchema = z
    .object({
      id: entityId("user"),
      name: z.string(),
      email: z.string(),
      /** "Kan invitere". Turning it off revokes every live personal link of theirs; off, they cannot make another. */
      canInvite: z.boolean(),
      /** "Inviteret af X" — `null` when they did not come through a personal link. */
      invitedBy: UserSummarySchema.nullable(),
      /** "Har inviteret N": ACTIVATED accounts that came through their links. */
      invitedCount: z.number().int().nonnegative(),
      /** The app-store review account: it stays in the groups it is in (drizzle/0112). */
      reviewAccount: z.boolean(),
      /** "Må ikke skrive til fremmede" (OSO-1341): only people they share a group with. */
      dmStrangersRevoked: z.boolean(),
      /** OSO-1577: MitID, "Verificeret af Theta" (who granted it, and the note), and an open request. */
      verification: AdminUserVerificationSchema,
      /** A platform admin (`users.admin`): /admin/brugere offers neither suspending nor deleting one. */
      siteAdmin: z.boolean(),
      /** Has Totrinsbekræftelse (a passkey or an authenticator app): /admin offers "Nulstil totrinsbekræftelse" (OSO-2224). */
      twoStep: z.boolean(),
      /**
       * Suspended right now by Theta's staff: signed out and refused at sign-in
       * until `until`, or until lifted when `until` is `null`. `null` when not suspended.
       */
      suspension: z
        .object({ until: timestamp().nullable() })
        .nullable(),
    })
    .meta({ id: "AdminUserLookup" });

  /** Suspended right now, as `CAN_HOLD_A_SESSION` (src/data/sessions.ts) refuses one. */
  function suspensionOf(till: Date | null): { until: string | null } | null {
    if (till == null || till.getTime() < Date.now()) return null;
    return { until: till.getTime() >= usersRepo.SUSPENDED_UNTIL_LIFTED.getTime() ? null : till.toISOString() };
  }

  async function adminUserLookup(
    ctx: DataContext,
    user: { id: number; email: string; admin: boolean; suspendedTill: Date | null } &
      Parameters<typeof displayName>[0],
  ): Promise<z.infer<typeof AdminUserLookupSchema>> {
    const [invitation, invitedCount, reviewAccount, dmStrangersRevoked, verification, twoStep] = await Promise.all([
      personalInvitesRepo.invitationOf(ctx, user.id),
      personalInvitesRepo.invitedCount(ctx, user.id),
      usersRepo.isReviewAccount(ctx, user.id),
      usersRepo.isDmStrangersRevoked(ctx, user.id),
      adminUserVerification(ctx, user.id),
      sessionsRepo.hasTwoStep(ctx, user.id),
    ]);
    const inviterId = invitation?.invitedById ?? null;
    const inviter =
      inviterId == null ? null : (await usersRepo.userSummariesByIds(ctx, [inviterId])).get(inviterId);
    return {
      id: user.id,
      name: displayName(user),
      email: user.email,
      canInvite: invitation?.canInvite ?? true,
      invitedBy: inviter ?? null,
      invitedCount,
      reviewAccount,
      dmStrangersRevoked,
      verification,
      siteAdmin: user.admin,
      twoStep,
      suspension: suspensionOf(user.suspendedTill),
    };
  }

  defineRoute(app, {
    method: "GET",
    url: "/admin/users/lookup",
    visibility: STAFF,
    tier: "internal",
    summary: "Find en bruger ud fra e-mail eller id.",
    description:
      "Staff only. `q` is an email address (matched case-insensitively) or a " +
      "numeric user id. 404 when nobody matches; deleted accounts never do.",
    schema: {
      querystring: z.strictObject({
        q: z.string().trim().min(1).meta({ description: "Email address or user id" }),
      }),
    },
    response: { data: AdminUserLookupSchema },
    handler: async (request) => {
      requireSiteAdmin(request);
      const { q } = request.query;
      const byId = /^\d+$/.test(q);
      // A digit string past `Number.MAX_SAFE_INTEGER` is nobody's id, and
      // handing it to Postgres as a bigint is a 500 (see documents.ts).
      const id = Number(q);
      const user =
        byId && !Number.isSafeInteger(id)
          ? null
          : await request.data((ctx) =>
              byId ? usersRepo.findUserById(ctx, id) : usersRepo.findUserByEmail(ctx, q),
            );
      if (!user) throw new Problem("notFound");
      return ok(await request.data((ctx) => adminUserLookup(ctx, user)));
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/admin/users/:id/features",
    visibility: STAFF,
    tier: "internal",
    summary: "Hvilke eksperimenter brugeren har fået adgang til.",
    description:
      "Staff only. One entry per experiment that can be granted, `enabled: " +
      "false` where the person has no row. 404 for an unknown user.",
    schema: { params: AdminUserIdParams },
    response: { data: AdminUserFeaturesSchema },
    handler: async (request) => {
      requireSiteAdmin(request);
      const features = await request.data(async (ctx) => {
        await requireUser(ctx, request.params.id);
        return userFeatureList(ctx, request.params.id);
      });
      return ok({ features });
    },
  });

  defineRoute(app, {
    method: "PUT",
    url: "/admin/users/:id/features/:feature",
    visibility: STAFF,
    tier: "internal",
    summary: "Giv eller fjern en brugers adgang til et eksperiment.",
    description:
      "Staff only. PUT for the reason the group route gives: the body is the " +
      "whole state of one flag. 422 for an unknown feature, 404 for an " +
      "unknown user. Answers with the person's full list.",
    schema: {
      params: AdminUserIdParams.extend({
        feature: z.string().min(1).meta({ description: "Feature name" }),
      }),
      body: z.object({ enabled: z.boolean() }).meta({ id: "SetUserFeatureBody" }),
    },
    response: { data: AdminUserFeaturesSchema },
    handler: async (request) => {
      requireSiteAdmin(request);
      const feature = knownFeature(USER_FEATURES, request.params.feature);
      const features = await request.data(async (ctx) => {
        await requireUser(ctx, request.params.id);
        await userFeaturesRepo.setFeature(ctx, request.params.id, feature, request.body.enabled);
        return userFeatureList(ctx, request.params.id);
      });
      return ok({ features });
    },
  });

  defineRoute(app, {
    method: "PUT",
    url: "/admin/users/:id/can-invite",
    visibility: STAFF,
    tier: "internal",
    summary: "Slå en brugers \"Kan invitere\" til eller fra.",
    description:
      "Staff only (OSO-454). Off REVOKES every live personal invitation link " +
      "of theirs and they cannot make another; on again lets them make new " +
      "ones and revives nothing. 404 for an unknown user; on for the " +
      "app-store review account is `409`. " +
      "Answers with the person as `GET /admin/users/lookup` does.",
    schema: {
      params: AdminUserIdParams,
      body: z.object({ enabled: z.boolean() }).meta({ id: "SetCanInviteBody" }),
    },
    response: { data: AdminUserLookupSchema },
    handler: async (request) => {
      requireSiteAdmin(request);
      const result = await request.data(async (ctx) => {
        const user = await usersRepo.findUserById(ctx, request.params.id);
        if (!user) throw new Problem("notFound");
        if (request.body.enabled && (await usersRepo.isReviewAccount(ctx, user.id))) {
          throw new Problem("conflict", { message: t(adminMessages).reviewAccountCannotInvite });
        }
        await personalInvitesRepo.setCanInvite(ctx, user.id, request.body.enabled);
        return adminUserLookup(ctx, user);
      });
      return ok(result);
    },
  });

  defineRoute(app, {
    method: "PUT",
    url: "/admin/users/:id/review-account",
    visibility: STAFF,
    tier: "internal",
    summary: "Gør en bruger til app-review-kontoen, eller ikke længere.",
    description:
      "Staff only. On, the account stays in the groups it is already in: " +
      "joining, applying, invitations, invitation links, answering an event " +
      "outside them and creating a group are refused (`403`). On also turns " +
      "\"Kan invitere\" off, revoking its personal links, and withdraws its " +
      "pending applications; off leaves both as they are. 404 for an unknown " +
      "user. Needs a step-up (`403 twoStepStepUpRequired`, OSO-2223): a review " +
      "account is exempt from verification. Answers with the person as " +
      "`GET /admin/users/lookup` does.",
    schema: {
      params: AdminUserIdParams,
      body: z.object({ enabled: z.boolean() }).meta({ id: "SetReviewAccountBody" }),
    },
    response: { data: AdminUserLookupSchema },
    handler: async (request) => {
      requireSiteAdmin(request);
      requireFreshTwoStep(request);
      const result = await request.data(async (ctx) => {
        const user = await usersRepo.findUserById(ctx, request.params.id);
        if (!user) throw new Problem("notFound");
        await usersRepo.setReviewAccount(ctx, user.id, request.body.enabled);
        if (request.body.enabled) await personalInvitesRepo.setCanInvite(ctx, user.id, false);
        await recordStaffAction(ctx, request, user.id, "review_account_set", { enabled: request.body.enabled });
        return adminUserLookup(ctx, user);
      });
      return ok(result);
    },
  });

  defineRoute(app, {
    method: "PUT",
    url: "/admin/users/:id/dm-strangers-revoked",
    visibility: STAFF,
    tier: "internal",
    summary: "\"Må ikke skrive til fremmede\": slå det til eller fra for en bruger.",
    description:
      "Staff only (OSO-1341), from the person card on /admin or a row of the " +
      "staff DM report queue. On, the person " +
      "may only start a conversation with people they share a group with: " +
      "`can.message` and `GET /users/{id}/messaging` say `no_shared_group` " +
      "for anybody else, and `POST /conversations` refuses a 1:1 with them " +
      "(403). Conversations they already have are left as they are. 404 for " +
      "an unknown user. Answers with the person as `GET /admin/users/lookup` " +
      "does, where the same switch is shown.",
    schema: {
      params: AdminUserIdParams,
      body: z.object({ revoked: z.boolean() }).meta({ id: "SetDmStrangersRevokedBody" }),
    },
    response: { data: AdminUserLookupSchema },
    handler: async (request) => {
      requireSiteAdmin(request);
      const result = await request.data(async (ctx) => {
        const user = await usersRepo.findUserById(ctx, request.params.id);
        if (!user) throw new Problem("notFound");
        await usersRepo.setDmStrangersRevoked(ctx, user.id, request.body.revoked);
        return adminUserLookup(ctx, user);
      });
      return ok(result);
    },
  });

  /* suspending and deleting an account (/admin/brugere) */

  /**
   * The two refusals both actions share, before anything is read: yourself,
   * and (inside the transaction, once the row is read) a platform admin. A
   * platform admin is taken off by removing the flag first, a deliberate
   * second step, never by a colleague's click on this page.
   */
  function refuseSelf(request: { optionalUser(): { id: number } | null }, id: number, message: string) {
    if (request.optionalUser()?.id === id) throw new Problem("conflict", { message });
  }

  const SUSPENSION_DAYS = { "7d": 7, "30d": 30 } as const;

  defineRoute(app, {
    method: "PUT",
    url: "/admin/users/:id/suspension",
    visibility: STAFF,
    tier: "internal",
    summary: "Suspender en bruger i 7 dage, 30 dage eller til det ophæves.",
    description:
      "Site admins only. Sets `suspended_at` and `suspended_till` and revokes " +
      "every session of the person, so web and app sign out at once; sign-in " +
      "refuses them until the suspension ends. Their content stays. Their " +
      "MitID and CPR hashes are kept as barred for as long (`banned_identities`), " +
      "so a new account cannot take their place. Suspending again replaces the " +
      "end. `409 conflict` for a platform admin or yourself; 404 for an " +
      "unknown user. Answers with the person as `GET /admin/users/lookup` does.",
    schema: {
      params: AdminUserIdParams,
      body: z
        .object({ length: z.enum(["7d", "30d", "untilLifted"]) })
        .meta({ id: "SuspendUserBody" }),
    },
    response: { data: AdminUserLookupSchema },
    handler: async (request) => {
      requireSiteAdmin(request);
      requireFreshTwoStep(request);
      const targetId = request.params.id;
      refuseSelf(request, targetId, t(adminMessages).staffCannotSuspendSelf);
      const { length } = request.body;
      const till =
        length === "untilLifted"
          ? usersRepo.SUSPENDED_UNTIL_LIFTED
          : new Date(Date.now() + SUSPENSION_DAYS[length] * 24 * 60 * 60 * 1000);
      const result = await request.data(async (ctx) => {
        const user = await usersRepo.findUserById(ctx, targetId);
        if (!user) throw new Problem("notFound");
        if (user.admin) throw new Problem("conflict", { message: t(adminMessages).staffCannotSuspendSiteAdmin });
        await usersRepo.suspendAccount(ctx, user.id, till);
        await bannedIdentitiesRepo.banIdentitiesOf(
          ctx,
          user.id,
          "suspended",
          length === "untilLifted" ? null : till,
        );
        await recordStaffAction(ctx, request, user.id, "user_suspended", { length });
        return adminUserLookup(ctx, { ...user, suspendedTill: till });
      });
      request.log.info(
        {
          staffId: request.optionalUser()?.id,
          targetId,
          action: "suspend",
          until: length === "untilLifted" ? "lifted" : till.toISOString(),
        },
        "staff suspended an account",
      );
      return ok(result);
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/admin/users/:id/suspension",
    visibility: STAFF,
    tier: "internal",
    summary: "Ophæv en brugers suspension.",
    description:
      "Site admins only. Clears `suspended_at` and `suspended_till` and the " +
      "suspension's barred identities; the person can sign in again. Sessions " +
      "the suspension ended stay ended. Lifting an account that is not " +
      "suspended changes nothing. 404 for an unknown user. Answers with the " +
      "person as `GET /admin/users/lookup` does.",
    schema: { params: AdminUserIdParams },
    response: { data: AdminUserLookupSchema },
    handler: async (request) => {
      requireSiteAdmin(request);
      requireFreshTwoStep(request);
      const targetId = request.params.id;
      const result = await request.data(async (ctx) => {
        const user = await usersRepo.findUserById(ctx, targetId);
        if (!user) throw new Problem("notFound");
        await bannedIdentitiesRepo.liftIdentityBansOf(ctx, user.id);
        await usersRepo.liftSuspension(ctx, user.id);
        await recordStaffAction(ctx, request, user.id, "user_unsuspended");
        return adminUserLookup(ctx, { ...user, suspendedTill: null });
      });
      request.log.info(
        { staffId: request.optionalUser()?.id, targetId, action: "liftSuspension" },
        "staff lifted a suspension",
      );
      return ok(result);
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/admin/users/:id/deletion-preview",
    visibility: STAFF,
    tier: "internal",
    summary: "Hvad en sletning af brugerens konto vil fjerne.",
    description:
      "Site admins only. `GET /me/deletion-preview` for the person: the counts " +
      "are what THEY can see, read as them, because a platform admin's own " +
      "view would leave out every group the admin is not in. " +
      "`soleAdminGroups` non-empty means `DELETE /admin/users/{id}` will " +
      "answer `409 lastAdmin`. 404 for an unknown user.",
    schema: { params: AdminUserIdParams },
    response: { data: AccountDeletionPreviewSchema },
    handler: async (request) => {
      requireSiteAdmin(request);
      const targetId = request.params.id;
      const exists = await request.data((ctx) => usersRepo.findUserById(ctx, targetId));
      if (!exists) throw new Problem("notFound");
      // READ ONLY, AS THE PERSON: their counts, not what staff can see.
      const preview = await withData({ id: targetId, isStaff: false }, (ctx) =>
        usersRepo.accountDeletionPreview(ctx, targetId),
      );
      return ok({ ...preview, soleAdminGroups: preview.soleAdminGroups.map(groupSummary) });
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/admin/users/:id",
    visibility: STAFF,
    tier: "internal",
    summary: "Slet en brugers konto.",
    description:
      "Site admins only. IMMEDIATE AND FINAL, with exactly the effect of the " +
      "person's own `DELETE /me`: their events and documents go, every post, " +
      "comment and message becomes a \"slettet\" placeholder, and the account " +
      "row goes with every session. Their MitID and CPR hashes are kept as " +
      "barred for good (`banned_identities`), so they cannot register again. " +
      "A receipt is mailed to their address. `409 lastAdmin` naming the " +
      "groups they are the only admin of (see " +
      "`GET /admin/users/{id}/deletion-preview`); `409 conflict` for a platform " +
      "admin or yourself; 404 for an unknown user.",
    schema: { params: AdminUserIdParams },
    response: { noContent: true },
    handler: async (request) => {
      requireSiteAdmin(request);
      requireFreshTwoStep(request);
      const targetId = request.params.id;
      refuseSelf(request, targetId, t(adminMessages).staffCannotDeleteSelf);
      const deleted = await request.data(async (ctx) => {
        const user = await usersRepo.findUserById(ctx, targetId);
        if (!user) throw new Problem("notFound");
        if (user.admin) throw new Problem("conflict", { message: t(adminMessages).staffCannotDeleteSiteAdmin });
        await usersRepo.lockAccountDeletions(ctx);
        // Under the admin's RLS, which sees every membership and group; the
        // same rule `DELETE /me` asks, about somebody else.
        const preview = await usersRepo.accountDeletionPreview(ctx, user.id);
        if (preview.soleAdminGroups.length > 0) {
          const names = preview.soleAdminGroups.map((g) => g.name).join(", ");
          throw new Problem("lastAdmin", { message: t(adminMessages).staffSoleGroupAdmin(names) });
        }
        // Before the deletion, which takes the profile and the grant with it.
        await bannedIdentitiesRepo.banIdentitiesOf(ctx, user.id, "deleted", null);
        // Before it too: the row outlives the account with `user_id` NULL.
        await recordStaffAction(ctx, request, user.id, "user_deleted");
        // Before it too: their contact requests cascade with it, and their rows go after the commit.
        await forgetContactRequestsOfDeletedAccount(ctx, user.id);
        await usersRepo.deleteAccount(ctx, user.id);
        return user;
      });
      request.log.info(
        { staffId: request.optionalUser()?.id, targetId, action: "delete" },
        "staff deleted an account",
      );

      /**
       * AFTER THE COMMIT, AS `DELETE /me` DOES: the account is gone, so a
       * failed receipt is logged and reported, never a 500.
       */
      try {
        await sendEmail(
          withLocale(deleted.locale, () => buildAccountDeletedEmail({ to: deleted.email })),
          request.log,
        );
      } catch (err) {
        request.log.error({ err, targetId }, "staff account deletion: receipt mail failed");
        reportError(err, { requestId: request.id, where: "DELETE /admin/users/{id} receipt mail" });
      }
    },
  });
}
