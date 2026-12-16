import { z } from "zod";
import { entityId, timestamp } from "./common.ts";
import { GroupSummarySchema } from "./groups.ts";
import { UserSummarySchema } from "./user.ts";

/**
 * `/admin/*` — spec §2.13 #125/#126, tier `internal` (D18).
 *
 * `internal` means these operations are excluded from the public client
 * namespace: they exist, they are documented, and a third party generating a
 * client from `openapi.json` does not get them alongside the product surface.
 *
 * `AdminStats` is an aggregate that crosses the viewer predicate (§1.9).
 * Every number here counts content the reader cannot open row by row: posts in
 * secret groups, members of groups they were never in, the whole platform.
 * §1.9 allows that ONLY when the response says so, in both halves — the route
 * carries `x-theta-aggregate-scope: administrative` in the document and the
 * handler emits `meta.scope: "administrative"` on the wire. `GroupStats`
 * (§2.3 #25) is the other one, and this matches it exactly.
 *
 * WHAT THE VOCABULARY DROPS (D2): `category_id` → `group`, `topic_id` →
 * `postId`, `avatar_template` → `avatar` (§1.11), `most_active_*` →
 * `mostActive*`.
 *
 * The top-N and newest-N lists are not collections. They are fixed-size, server-chosen
 * stanzas of ONE resource — the dashboard —
 * and are frozen at 10 rows by `ADMIN_TOP_LIMIT`. D4's "every collection is
 * cursor-paged" is about collections a caller navigates; a leaderboard the
 * server sizes is an embedded array, like `UserProfile.groups`. If a caller
 * ever needs to page one, it becomes its own operation rather than growing a
 * cursor here.
 */

/** The number of days `activity` covers. Published so the label is not guessed. */
export const AdminStatsSchema = z
  .object({
    totals: z.object({
      userCount: z.number().int().nonnegative(),
      groupCount: z.number().int().nonnegative(),
      postCount: z.number().int().nonnegative(),
      commentCount: z.number().int().nonnegative(),
      eventCount: z.number().int().nonnegative(),
      membershipCount: z.number().int().nonnegative(),
      /**
       * Direct messages sent, 1:1 and group DMs alike. Not a group's own
       * chat, system lines, Messenger imports, deleted or bots' messages.
       */
      dmMessageCount: z.number().int().nonnegative(),
    }),
    /**
     * The window `activity` covers, in days, and the window the three
     * `mostActive*` lists cover. Both were magic numbers in two places — and
     * DS15 records that the plugin's COMMENT said 30 while its CODE said 7 for
     * the leaderboards. The code is the contract; publishing them means a
     * client never has to guess which one it is drawing.
     */
    activityDays: z.number().int().positive(),
    topDays: z.number().int().positive(),
    /** One point per day, oldest first. */
    activity: z.array(
      z.object({
        /** `YYYY-MM-DD`. A DATE, not a timestamp: these are buckets. */
        date: z.string(),
        userCount: z.number().int().nonnegative(),
        postCount: z.number().int().nonnegative(),
        commentCount: z.number().int().nonnegative(),
        eventCount: z.number().int().nonnegative(),
        /** Groups made that day. Not the host group. */
        groupCount: z.number().int().nonnegative(),
        /** Direct messages sent that day, counted as `totals.dmMessageCount` is. */
        dmMessageCount: z.number().int().nonnegative(),
        /**
         * The running total at the END of this day: what exists now and was
         * made on or before it, with the filters `totals` uses. The last
         * day's figures are therefore `totals`'s, and a deleted row leaves
         * every day rather than dipping the line on the day it went
         * (drizzle/0195).
         */
        totals: z.object({
          userCount: z.number().int().nonnegative(),
          groupCount: z.number().int().nonnegative(),
          postCount: z.number().int().nonnegative(),
          commentCount: z.number().int().nonnegative(),
          eventCount: z.number().int().nonnegative(),
          dmMessageCount: z.number().int().nonnegative(),
        }),
      }),
    ),
    /** The newest people, newest first. Bots are not people (0074). */
    newUsers: z.array(
      z.object({
        user: UserSummarySchema,
        createdAt: timestamp(),
      }),
    ),
    /**
     * The newest groups, newest first. A Skjult group is left out, as every
     * other listing leaves it out.
     */
    newGroups: z.array(
      z.object({
        group: GroupSummarySchema,
        coverImageUrl: z.string().nullable(),
        memberCount: z.number().int().nonnegative(),
        createdAt: timestamp(),
      }),
    ),
    mostActiveGroups: z.array(
      z.object({
        group: GroupSummarySchema,
        coverImageUrl: z.string().nullable(),
        memberCount: z.number().int().nonnegative(),
        postCount: z.number().int().nonnegative(),
      }),
    ),
    /**
     * KEPT FOR ONE DEPLOY. `mostActiveUsers` and `mostActivePosts` are what
     * the dashboard drew before `newUsers` and `newGroups`; nothing in this
     * tree reads them any more, but the web build still serving during a
     * rollout does. Removing them is the contract half, in a later deploy
     * (CONVENTIONS.md: add fields, do not rename or remove them).
     */
    mostActiveUsers: z.array(
      z.object({
        user: UserSummarySchema,
        postCount: z.number().int().nonnegative(),
      }),
    ),
    mostActivePosts: z.array(
      z.object({
        postId: entityId("post"),
        /**
         * The first 80 characters of the body. NEVER a title: `posts.title` is
         * null for almost every row and was a generated UUID in the system
         * this was migrated from (Q1).
         */
        excerpt: z.string().nullable(),
        group: GroupSummarySchema,
        permalink: z.string(),
        commentCount: z.number().int().nonnegative(),
        reactionCount: z.number().int().nonnegative(),
      }),
    ),
  })
  .meta({ id: "AdminStats" });

export type AdminStats = z.infer<typeof AdminStatsSchema>;

/**
 * Feedback triage — ruling O-20b, and its second half (O-20c).
 * The spec, §4's "Stay 501 — 7" bucket and ruling 8 all say these seven
 * operations answer 501 in v1. They do not, and O-20b says why: the legacy
 * handlers are 520 working lines behind a live admin screen, and Step 4
 * deletes `/theta/*` in one commit. Shipping a stub here would DELETE a
 * working tool and replace it with a placeholder.
 *
 * O-20b ported the mechanical half — this representation, the paged list and
 * the status transition — and left the four outbound integrations at 501 on
 * the grounds that the spec had left them undesigned. The Step 4 completeness
 * audit (§3) established that the same argument applies to all six, because
 * Step 4 deletes all six at once, so all six are real now (O-20c). The four
 * integrations were declared to answer THIS schema precisely so that building
 * them would be ADDITIVE, and it was: the only change to the wire is that
 * `can` grew three members, which D11 required the moment the operations they
 * describe became reachable.
 */

export const FEEDBACK_STATUSES = ["open", "solved", "ignored"] as const;

export const AdminFeedbackSchema = z
  .object({
    id: entityId("feedback"),
    /** `null` when the account has been erased — `user_id` is `ON DELETE SET NULL`. */
    submittedBy: UserSummarySchema.nullable(),
    /**
     * The author's address, so a triaging admin can see whether a reply is
     * even possible. It never leaves this admin-gated, `internal`-tier
     * representation — `UserSummary` carries no email anywhere else in the
     * contract, and that is the reason this is a separate schema from
     * `FeedbackReceipt` rather than a widening of it.
     */
    submittedByEmail: z.string().nullable(),
    message: z.string().nullable(),
    /** A media URL for the voice memo, or `null`. */
    voiceUrl: z.string().nullable(),
    /** Media URLs for the screenshots, in the order they were attached. */
    imageUrls: z.array(z.string()),
    transcript: z.string().nullable(),
    transcribedAt: timestamp().nullable(),
    /**
     * The device and browser or app the member chose to send along (the
     * opt-in box in the feedback dialog, OSO-794), e.g. "Safari 18 · iOS".
     * `null` when they left it unticked.
     */
    clientInfo: z.string().nullable(),
    status: z.enum(FEEDBACK_STATUSES),
    linearIssueIdentifier: z.string().nullable(),
    linearIssueUrl: z.string().nullable(),
    /** The admin who answered, and when. `null` until somebody has. */
    repliedBy: UserSummarySchema.nullable(),
    replySubject: z.string().nullable(),
    replyBody: z.string().nullable(),
    /**
     * QUEUED, NOT DELIVERED — and the DESCRIPTION below is where that lives,
     * not this comment. A divergence a client cannot read is not a contract:
     * the field is on the wire, the generated client's JSDoc carries the
     * sentence, and anybody reading `openapi.json` sees it without opening
     * this file.
     */
    repliedAt: timestamp()
      .nullable()
      .meta({
        description:
          "When the reply was QUEUED — not when it was delivered. This " +
          "service has no synchronous send: the reply is composed and put on " +
          "the `theta.mail` queue, and a job delivers it with retries. A " +
          "permanently undeliverable address therefore shows here as " +
          "answered. Making it exact needs a delivery receipt written back " +
          "by the mail job, which is a mail-module change and is not in this " +
          "contract.",
      }),
    /**
     * EVERY reply sent, oldest first (drizzle/0132). `replySubject`/
     * `replyBody`/`repliedAt`/`repliedBy` above are the LAST of these.
     */
    replies: z.array(
      z.object({
        id: entityId("feedbackReply"),
        subject: z.string(),
        body: z.string(),
        repliedBy: UserSummarySchema.nullable(),
        /** Queued, like `repliedAt`. */
        sentAt: timestamp(),
        /** Posted as a comment on the Linear issue. `false` until it is. */
        postedToLinear: z.boolean(),
      }),
    ),
    /** When the Linear sync saw the issue completed. `null` otherwise. */
    fixedAt: timestamp().nullable(),
    /**
     * In "Fikset – mangler svar": fixed in Linear, no reply since, and no
     * admin said none is needed. `GET /admin/feedbacks?awaitingFixReply=true`.
     */
    awaitingFixReply: z.boolean(),
    /**
     * The "it's fixed" reply to start from, in the SUBMITTER's language —
     * present only while `awaitingFixReply`.
     */
    fixReplyDraft: z.object({ subject: z.string(), body: z.string() }).nullable(),
    createdAt: timestamp(),
    /**
     * D11: ONE MEMBER PER OPERATION THAT ACTS ON THIS ROW, computed by the
     * same predicates the routes enforce
     * (`src/modules/feedback/capabilities.ts`).
     *
     * It had exactly one member while the four integrations answered 501,
     * because "may I?" has no meaningful answer for an operation that is not
     * built. They are built, so they have one.
     *
     * WHAT `false` MEANS HERE, precisely: this caller, on this row, in this
     * deployment, gets a 4xx. It does NOT promise Linear is up or that ffmpeg
     * is installed — those are 502s naming the upstream, and no capability
     * block can be honest about a machine on the other side of the network.
     */
    can: z.object({
      setStatus: z.boolean(),
      /**
       * `false` only when this deployment has no Linear API key. NOT false for
       * a row that already has an issue: that request succeeds and returns the
       * row untouched (idempotent by inspection), so a `false` there would
       * advertise a refusal that never happens. A UI reads `linearIssueUrl` to
       * decide between "send" and "open".
       */
      createLinearIssue: z.boolean(),
      /** `false` with no voice memo on the row, or no transcription service. */
      transcribe: z.boolean(),
      /** `false` when the submitter has no address, or mail is switched off. */
      reply: z.boolean(),
      /**
       * `POST …/linear-issue/link`: `false` with no Linear key, or when the
       * row already has an issue (that request is `409 conflict`).
       */
      linkLinearIssue: z.boolean(),
    }),
  })
  .meta({ id: "AdminFeedback" });

export type AdminFeedback = z.infer<typeof AdminFeedbackSchema>;

/**
 * The triage facets — `GET /admin/feedbacks/counts` (OSO-433).
 *
 * This is not the `counts{}` block §1.3 took away: that one hung off the
 * collection, so "how many are open" travelled with page 1 of a cursor walk
 * and disagreed with itself on page 2. This is a RESOURCE OF ITS OWN, exactly
 * as `GET /group-locations` is the map's facet aggregate beside
 * `GET /groups?location=` — and it is bound by the same rule that makes that
 * pair honest: THE FACETS RUN THE SAME PREDICATE AS THE DRILL-DOWN. `q` and
 * `hasLinearIssue` are accepted here and applied identically, so a tab that
 * says "Åbne 3" and the list behind it cannot disagree.
 *
 * `all` IS NOT A FOURTH FILTER, it is the sum — published rather than left to
 * the client to add up, because the four numbers must come from one snapshot
 * of one query or the tabs flicker against each other.
 *
 * ADMINISTRATIVE (§1.9): these count rows the reader could not otherwise see
 * one by one, so the operation carries `x-theta-aggregate-scope:
 * administrative` and the handler emits `meta.scope`, like `/admin/stats`.
 */
export const AdminFeedbackCountsSchema = z
  .object({
    /** Every submission matching the non-status filters — the "Alle" tab. */
    all: z.number().int().nonnegative(),
    open: z.number().int().nonnegative(),
    solved: z.number().int().nonnegative(),
    ignored: z.number().int().nonnegative(),
    /** "Fikset – mangler svar" — a slice of `solved`, not a fourth status. */
    awaitingFixReply: z.number().int().nonnegative(),
  })
  .meta({ id: "AdminFeedbackCounts" });

export type AdminFeedbackCounts = z.infer<typeof AdminFeedbackCountsSchema>;

/**
 * §1.7: a PATCH is a partial update and names only what changes.
 *
 * `status` is `.optional()` and an EMPTY body is accepted as a no-op that
 * returns the row unchanged — the alternative, a 422 for "you asked for
 * nothing", turns a client's idempotent re-send into an error.
 */
export const UpdateAdminFeedbackBodySchema = z
  .strictObject({
    status: z.enum(FEEDBACK_STATUSES).optional(),
    /**
     * `true` = "Intet svar nødvendigt": takes a fixed row out of "Fikset –
     * mangler svar" without mailing anyone. `false` puts it back.
     */
    fixReplyDismissed: z.boolean().optional(),
  })
  .meta({ id: "UpdateAdminFeedback" });

export type UpdateAdminFeedbackBody = z.infer<
  typeof UpdateAdminFeedbackBodySchema
>;

/**
 * `POST /admin/feedbacks/{id}/reply` — the body.
 * Both fields are REQUIRED and both are non-empty after trimming, which is a
 * change of MECHANISM rather than of rule: the legacy handler accepted the
 * body, trimmed it itself and answered `422 "Skriv en besked"` from inside the
 * transaction. Here the bound is in the schema, so the refusal is a
 * `validationFailed` carrying `fields[].path` — `subject` or `body` — and a
 * client can highlight the input instead of matching a Danish sentence
 * (§1.13: `message` is never switched on).
 *
 * One consequence looks like an oracle and is not.
 * Fastify validates the body BEFORE `preHandler`, so a malformed body is
 * refused before `requireSiteAdmin` runs and a stranger gets 422 rather than
 * 403. That answer is BYTE-IDENTICAL for a platform admin, a stranger and a
 * feedback id that does not exist, so it discloses nothing — the same
 * argument `PATCH /admin/feedbacks/{id}` makes, pinned the same way in
 * test/api-v1-admin.test.ts. What must not differ by caller is the answer to a
 * WELL-FORMED request, and that is 403.
 */
export const ReplyToFeedbackBodySchema = z
  .strictObject({
    /** The email subject line, verbatim. */
    subject: z.string().trim().min(1).max(200),
    /**
     * Prose from a textarea, never markup: the template escapes it and turns
     * blank lines into paragraphs so it reads the way the admin wrote it.
     */
    body: z.string().trim().min(1).max(10_000),
  })
  .meta({ id: "ReplyToFeedback" });

export type ReplyToFeedbackBody = z.infer<typeof ReplyToFeedbackBodySchema>;

/**
 * `POST /admin/feedbacks/{id}/linear-issue/link` — an EXISTING issue, as its
 * identifier (`OSO-123`) or its Linear URL. Several feedbacks may share one.
 */
export const LinkLinearIssueBodySchema = z
  .strictObject({
    issue: z.string().trim().min(1).max(500),
  })
  .meta({ id: "LinkLinearIssue" });

export type LinkLinearIssueBody = z.infer<typeof LinkLinearIssueBodySchema>;

/**
 * `OSO-123`, from the identifier itself or from a Linear URL
 * (`https://linear.app/<team>/issue/OSO-123/slug`). `null` for anything else.
 */
export function parseLinearIssueRef(input: string): string | null {
  const trimmed = input.trim();
  const fromUrl = /linear\.app\/[^/]+\/issue\/([A-Za-z][A-Za-z0-9]*-\d+)/.exec(trimmed);
  const candidate = fromUrl ? fromUrl[1]! : trimmed;
  return /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(candidate) ? candidate.toUpperCase() : null;
}
