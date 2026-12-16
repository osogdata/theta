import { z } from "zod";
import { entityId, timestamp } from "./common.ts";
import { GroupRuleRefSchema } from "./group-rules.ts";
import { GroupSummarySchema } from "./groups.ts";
import { CommentSchema, PostSchema } from "./posts.ts";
import { UserSummarySchema } from "./user.ts";

/**
 * Moderation, on the wire — spec §2.11.
 *
 * Three decisions are made in this file, and each of them is a place the
 * obvious answer is wrong.
 *
 * 1. The status vocabulary names the outcome, not the verb.
 * §2.11's entire stated reason for renaming the three actions is that
 * "'approve' never said whether the post or the flag was approved". The
 * Postgres labels kept saying it anyway — `pending | approved | rejected |
 * deleted` — and `approved` did not merely repeat the ambiguity, it INVERTED:
 * it meant the CONTENT was approved, i.e. the REPORT was dismissed. So the
 * wire spelled the outcomes instead, and two maps translated in both
 * directions.
 *
 * §1.2 says enum values ARE the Postgres labels, and they are again:
 * drizzle/0032 renamed them to `pending | dismissed | post_hidden |
 * post_deleted` and the maps went with it (OSO-471). The rename had been
 * deferred on a real constraint — `/theta/*` switched on the old literals, so
 * renaming them would have broken a running stage — and that surface was
 * deleted in §4.1 step 4 without the migration going with it.
 *
 * 2. A deleted post is not a `PostCard`, and neither is a comment.
 * §2.11 #107 says each queue row embeds "the flagged `PostCard`". Taken
 * literally that is wrong twice, and both ways it is wrong SILENTLY:
 *
 *   A DELETED POST. After a `delete-post` verdict the row must still render —
 *   that is the audit trail, and the queue's "Slettet" tab is exactly this.
 *   `posts_all` has no `deleted_at` filter so the post row is still readable,
 *   but `app_can_see_post` DOES filter it, so the ATTACHMENT and REACTION
 *   policies return nothing. A "PostCard" assembled for a deleted post would
 *   therefore be a card that is quietly missing its pictures, with nothing in
 *   the payload saying why.
 *
 *   A COMMENT. `moderation_flags.post_id` is any post and nothing has ever
 *   restricted reporting to roots. A comment has no title, no polls, no
 *   comments array and no pinned state; a `PostCard` built for one would carry
 *   four fields that are structurally empty rather than actually empty.
 *
 * So `Flag.content` is a DISCRIMINATED UNION on `state`, and a client narrows
 * once instead of guessing from which fields happen to be populated. The
 * `state` is decided by the server from `(parent_id, deleted_at)` and never by
 * the shape of the payload.
 *
 * 3. `permalink` points at the queue, not at the post.
 * The embedded post keeps `PostCardSchema`'s `permalink`, but it is not
 * `/grupper/{slug}/opslag/{id}` here: a link that navigates the moderator out
 * of the queue loses their place in it. `serializePostCard` was built with a
 * `permalink` override for precisely this surface (see `PostCardOptions`), and
 * the queue uses that hook rather than forking the serializer — which is what
 * keeps a card in the queue and the same card in the feed from drifting.
 */

/* Statuses. */

/**
 * Named after the EFFECT, exactly as the actions are — and, since
 * drizzle/0032, exactly as the Postgres labels are (OSO-471). The two maps
 * that used to translate between the vocabularies are gone; `data/moderation.ts`
 * derives its own type from the pgEnum, and the assignments in
 * `modules/moderation/serialize.ts` and the `?status=` filter fail to compile
 * if the two ever part company again.
 */
export const FLAG_STATUSES = [
  "pending",
  "dismissed",
  "post_hidden",
  "post_deleted",
] as const;

export type FlagStatusWire = (typeof FLAG_STATUSES)[number];

export const FlagStatusSchema = z
  .enum(FLAG_STATUSES)
  .meta({ id: "FlagStatus" });

/* Flagged content. */

/**
 * WHERE THE FLAGGED ROW ACTUALLY LIVES.
 *
 * `posts.container_type` is `'group'` or `'event'`, and the queue is the one
 * surface that admits both — `hydrateFlaggedContent` widened into event
 * containers on purpose, so a moderator can read what they are ruling on.
 * Nothing else on the wire says which, and the two have no address in common:
 * a group post is `/grupper/{slug}/opslag/{id}`, an event post is
 * `/begivenheder/{eventId}/opslag/{id}` and answers 404 at the first one. The
 * queue's "Vis i kontekst" link built the group form for every flag and
 * therefore went nowhere for the entire event class (OSO-416).
 *
 * It is NOT `permalink`, which is deliberately the queue's own anchor (see the
 * note at the top of this file): those are two different requests — "keep my
 * place" and "take me to the content" — and one field cannot answer both.
 */
export const FlaggedContainerSchema = z
  .discriminatedUnion("type", [
    z.object({ type: z.literal("group") }),
    z.object({ type: z.literal("event"), eventId: entityId("event") }),
  ])
  .meta({ id: "FlaggedContainer" });

/**
 * A flagged root post that still exists.
 *
 * `PostSchema` and not `PostCardSchema`, for one field: `isHidden`. The queue
 * draws a "Skjult" badge and a card does not carry the state, because a hidden
 * post is never in a feed — a moderation queue is precisely where one is.
 * `PostSchema` also carries `bodyMarkdown`, which is present iff `can.edit` —
 * so a moderator reviewing somebody else's post gets `null`, which is correct
 * and is asserted in the test suite so nobody "fixes" it later.
 */
export const FlaggedPostSchema = z
  .object({
    state: z.literal("post"),
    post: PostSchema,
    container: FlaggedContainerSchema,
  })
  .meta({ id: "FlaggedPost" });

/**
 * A flagged COMMENT that still exists.
 *
 * `CommentSchema` minus `depth` — the queue shows one comment out of context,
 * so an indentation level relative to a thread it is not rendering would be a
 * number with no meaning — plus the three things a queue row needs and a
 * thread already has from its surroundings: which group it is in, which thread
 * it belongs to, and where to click.
 *
 * MINUS `state` TOO (OSO-583). A thread comment carries `"comment" |
 * "removed"` because a deleted comment can hold a place in a tree; a queue row
 * cannot be either — this whole shape IS the `state: "comment"` arm, and a
 * deleted one is `RemovedContent` below. Nesting the same word inside itself
 * would say nothing and read like a bug.
 */
export const FlaggedCommentSchema = z
  .object({
    state: z.literal("comment"),
    container: FlaggedContainerSchema,
    comment: CommentSchema.omit({ depth: true, state: true }).extend({
      /** The thread's root post — the address the permalink resolves to. */
      rootPostId: entityId("post"),
      group: GroupSummarySchema,
      /** The queue, not the post: see the note at the top of this file. */
      permalink: z.string(),
    }),
  })
  .meta({ id: "FlaggedComment" });

/**
 * Content a verdict has already REMOVED — the audit trail.
 *
 * Deliberately thinner than either live shape, and the omissions are the
 * point rather than an economy: `attachments` and `reactions` are NOT here
 * because `app_can_see_post` filters `deleted_at`, so the policies behind them
 * return nothing for this row. Publishing empty arrays would say "this post
 * had no pictures", which is a different claim from "its pictures are no
 * longer readable", and the first one is false.
 *
 * The body IS here. A moderator has to be able to see what they removed, and
 * a queue row that says only "deleted" is not a record of anything.
 *
 * WHEN ITS AUTHOR DELETED IT there are no words left to publish here
 * (OSO-696): `bodyHtml` is empty and `title` is null. What was reported is
 * then `Flag.reportedCopy`, which is where every "this is not the post, it is
 * a copy" question is answered at once.
 */
export const RemovedContentSchema = z
  .object({
    state: z.literal("removed"),
    removed: z.object({
      id: entityId("post"),
      /** A comment rather than a root post. Decided from `parent_id`. */
      isComment: z.boolean(),
      rootPostId: entityId("post"),
      group: GroupSummarySchema,
      author: UserSummarySchema.nullable(),
      isAnonymous: z.boolean(),
      /** §6.1 ruling 1 — see `PostCard.anonymousAuthorRef`. Same rule, same gate. */
      anonymousAuthorRef: z.string().nullable(),
      title: z.string().nullable(),
      bodyHtml: z.string(),
      excerpt: z.string(),
      createdAt: timestamp(),
      deletedAt: timestamp().nullable(),
      permalink: z.string(),
    }),
  })
  .meta({ id: "RemovedContent" });

export const FlaggedContentSchema = z
  .discriminatedUnion("state", [
    FlaggedPostSchema,
    FlaggedCommentSchema,
    RemovedContentSchema,
  ])
  .meta({ id: "FlaggedContent" });

/**
 * WHAT WAS REPORTED, WHEN THE CONTENT NO LONGER SAYS IT (OSO-699).
 *
 * A member's report freezes the title and body it was filed against
 * (`moderation_flags.snapshot_*`, drizzle/0054). This field carries that copy
 * on the occasions the embedded content cannot say it: the author DELETED it,
 * so its words were erased (OSO-696); the author EDITED it since, so the card
 * shows text nobody reported; or the flagged row is UNAVAILABLE — `content`
 * is `null` because the row could not be read at all, e.g. its event
 * container was soft-deleted — and the copy is the only evidence left.
 * `null` the rest of the time — the content IS what was reported, and a copy
 * beside it would be the same words twice.
 *
 * TEXT ONLY, and `because` is what lets a client say so honestly. Images,
 * files and polls hang off their own tables and are NOT copied; the author's
 * delete unlinks them. So a report about a picture keeps the words around the
 * picture, and the queue says as much rather than implying the copy is the
 * post.
 *
 * `null` ALSO once the copy has been emptied (`runPurgeExpiredDataJob`): 90
 * days after the case was closed, or — for a case nobody ever closes — 90
 * days after the report was filed. And for an automatic flag, which takes no
 * copy because nobody reported anything.
 */
export const ReportedCopySchema = z
  .object({
    /** Why the copy is being shown rather than the content itself. */
    because: z.enum(["deleted", "edited", "unavailable"]),
    title: z.string().nullable(),
    bodyHtml: z.string(),
  })
  .meta({ id: "ReportedCopy" });

/* The flag. */

/**
 * D11, per flag. All three are the same predicate — "you moderate this group
 * and the case is still open" — and they are three keys rather than one
 * because they are three NAMED ACTIONS with three audit lines (D10c), and a
 * single `review: boolean` would be the state-machine PATCH this surface was
 * deliberately not built as.
 *
 * They go false together the moment a verdict lands, which is what makes the
 * `409 conflict` on a second verdict a capability the client could have
 * predicted rather than a surprise.
 */
export const FlagCapabilitiesSchema = z
  .object({
    dismiss: z.boolean(),
    hidePost: z.boolean(),
    deletePost: z.boolean(),
  })
  .meta({ id: "FlagCapabilities" });

export const FlagSchema = z
  .object({
    id: entityId("flag"),
    group: GroupSummarySchema,
    status: FlagStatusSchema,
    /** What the reporter typed. `null` for an automatic flag and for a bare report. */
    reason: z.string().nullable(),
    /**
     * WHO REPORTED IT, or `null`.
     *
     * `null` carries two different facts and `isAutomatic` is what tells them
     * apart: an AUTOMATIC flag (the wordlist or approval mode raised it —
     * `isAutomatic: true`), and a human report whose reporter has since been
     * deleted or erased (`isAutomatic: false`, "somebody reported this and
     * they are no longer here"). The distinction is stored, not inferred from
     * this field — see drizzle/0018. The reporter's identity is visible to the
     * group's moderators because it always has been and because a report
     * nobody can be asked about is not a report; it is never visible to the
     * reported author.
     */
    reportedBy: UserSummarySchema.nullable(),
    /**
     * The wordlist or approval mode raised this, and no person did.
     *
     * NOT `reportedBy === null`: a reporter's account can be erased out from
     * under a report they really did file.
     */
    isAutomatic: z.boolean(),
    reviewedBy: UserSummarySchema.nullable(),
    reviewNote: z.string().nullable(),
    reviewedAt: timestamp().nullable(),
    createdAt: timestamp(),
    /**
     * WHAT WAS REPORTED — the discriminated union above.
     *
     * `null` only when the flagged row could not be read at all. That should
     * be unreachable: `moderation_flags.post_id` cascades on delete so a flag
     * without a post does not exist, and `posts_all` has no `deleted_at`
     * filter so a removed post is still readable to anybody who may read the
     * group. It is nullable rather than a fourth union arm because inventing a
     * shape for a state that cannot occur is how a client ends up with a
     * branch nobody has ever executed — and because dropping the row from the
     * page instead would make `hasMore` lie.
     */
    content: FlaggedContentSchema.nullable(),
    /** The copy the report took, when the content no longer says it (OSO-699). */
    reportedCopy: ReportedCopySchema.nullable(),
    /**
     * The group rule the verdict cited (OSO-648), or `null` — no verdict has
     * to cite one, `dismiss` never does, and a cited rule that has since been
     * deleted reads as `null` too (the FK is `ON DELETE SET NULL`; the
     * author's notification keeps its own snapshot).
     */
    rule: GroupRuleRefSchema.nullable(),
    /**
     * The rule the REPORTER pointed at when filing (OSO-648), or `null`.
     * A claim, not a ruling — kept apart from `rule` so a verdict never
     * inherits it silently. Same `SET NULL` behaviour on rule deletion.
     */
    reportedRule: GroupRuleRefSchema.nullable(),
    can: FlagCapabilitiesSchema,
  })
  .meta({ id: "Flag" });

/* The hidden posts ("Skjult"). */

/**
 * `GET /groups/{ref}/hidden-posts` (drizzle/0185): ONE ROW PER HIDDEN POST OR
 * COMMENT, however it was hidden. Not a flag: a post hidden from its ⋮ menu
 * has no report behind it, and one hidden by a verdict may have several.
 *
 * `content` is the queue's own union, assembled by the same function, so a
 * post reads the same on both lists. It is never `removed` here (a deleted
 * row is not listed), and `null` only where the row became unreadable
 * between the listing and the assembly.
 */
export const HiddenPostSchema = z
  .object({
    /** The post's or comment's id. */
    id: entityId("post"),
    group: GroupSummarySchema,
    hiddenAt: timestamp(),
    /**
     * Why, as the moderator recorded it: "Regel 2: …" for a cited rule, their
     * own words, or a plain sentence. For the moderators only; the author's
     * notification has its own copy.
     */
    reason: z.string().nullable(),
    /** `null` for a hide from before this was recorded, or an erased account. */
    hiddenBy: UserSummarySchema.nullable(),
    content: FlaggedContentSchema.nullable(),
    can: z
      .object({
        /** `POST /posts/{id}/unhide` would succeed; the embedded content's own answer. */
        unhide: z.boolean(),
      })
      .meta({ id: "HiddenPostCapabilities" }),
  })
  .meta({ id: "HiddenPost" });

export type HiddenPost = z.infer<typeof HiddenPostSchema>;

export type Flag = z.infer<typeof FlagSchema>;
export type FlaggedContainer = z.infer<typeof FlaggedContainerSchema>;

/* Request bodies. */

/**
 * `POST /posts/{id}/flags` (§2.11 #106).
 *
 * THERE IS NO `postId` AND NO `groupId` IN THIS BODY, and that absence is the
 * operation's whole design. The legacy route was
 * `POST /theta/groups/:id/moderation/flag {post_id}` — a client naming BOTH
 * the group and the post, with nothing checking that the post was in that
 * group beyond a `WHERE group_id = :id` that turned a mismatch into "not
 * found". Here the post is the URL and the group is derived from its row, so
 * the mismatch is not expressible.
 */
export const CreateFlagBodySchema = z
  .strictObject({
    /** Free text from the reporter. Capped where the legacy route capped it. */
    reason: z.string().trim().max(500).nullish(),
    /**
     * The group rule the reporter says was broken (OSO-648) — optional, must
     * be a rule of the post's own group. It lands on the queue card as the
     * reporter's CLAIM; the verdict's own citation is a separate field.
     */
    ruleId: entityId("groupRule").nullish(),
  })
  .meta({ id: "CreateFlag" });

/**
 * The body of all three verdicts (§2.11 #108/#109/#110).
 *
 * ONE SCHEMA FOR THREE ACTIONS, which is not the same thing as one action with
 * a `status` field: each route has its own URL, its own authorizer and its own
 * audit line (D10c), and they happen to take the same note. Collapsing them
 * into `PATCH /flags/{id} {status}` would be the state-machine PATCH that
 * reconstructs intent from a diff, which is exactly what D10c forbids.
 */
export const FlagVerdictBodySchema = z
  .strictObject({
    /** For the record, and for the author when the verdict tells them. */
    note: z.string().trim().max(1000).nullish(),
  })
  .meta({ id: "FlagVerdict" });

/**
 * The two verdicts that REMOVE content also take a rule citation (OSO-648) —
 * "this is the rule your post broke". `dismiss` keeps the plain body above:
 * content that stands broke no rule, so offering the field there would invite
 * a citation with nothing for it to explain.
 */
export const FlagRemovalVerdictBodySchema = z
  .strictObject({
    note: z.string().trim().max(1000).nullish(),
    /** A rule of the flag's own group; anything else is refused by name. */
    ruleId: entityId("groupRule").nullish(),
  })
  .meta({ id: "FlagRemovalVerdict" });

/* Banned words. */

export const BannedWordCapabilitiesSchema = z
  .object({ delete: z.boolean() })
  .meta({ id: "BannedWordCapabilities" });

/**
 * One entry of a group's wordlist (§2.11 #111).
 *
 * A post whose body contains one of these is HELD or FLAGGED depending on the
 * group's `moderationMode`; the matcher is `contentRepo.matchedModerationWords`
 * and it ignores case (and folds further, `lib/moderation-words.ts`), which is
 * why the word is stored lower-cased and echoed back that way rather than as
 * the admin typed it.
 */
export const BannedWordSchema = z
  .object({
    id: entityId("bannedWord"),
    word: z.string(),
    createdAt: timestamp(),
    can: BannedWordCapabilitiesSchema,
  })
  .meta({ id: "BannedWord" });

export const CreateBannedWordBodySchema = z
  .strictObject({
    word: z.string().trim().min(1).max(100),
  })
  .meta({ id: "CreateBannedWord" });
