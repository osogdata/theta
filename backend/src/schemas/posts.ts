import { z } from "zod";
import { VerificationBadgeSchema } from "./verification-refs.ts";
import { AppCardSchema, ViaAppSchema } from "./app-cards.ts";
import { FeedEventSchema } from "./event-card.ts";
import { UPLOAD_STATUSES } from "../data/uploads.ts";
import { MAX_ALT_TEXT_LENGTH } from "../lib/alt-text.ts";
import { MAX_OPTIONS, MIN_OPTIONS } from "../modules/reactions/polls.ts";
import { bodyBlockFields } from "./body-blocks.ts";
import { entityId, timestamp } from "./common.ts";
import { GroupSummarySchema } from "./groups.ts";
import { t } from "../lib/i18n.ts";
import postMessages from "../messages/posts.ts";
import { UserSummarySchema } from "./user.ts";

/**
 * Posts, on the wire — spec §2.6 / §1.12.
 *
 * Everything structural is a row: no `![name|800x600](upload://…)` tokens in
 * either direction (C1), no bbcode poll in the body (Q6/QR3), no
 * `<!-- theta:anonymous -->` marker (C2). That deletes
 * `next-app/lib/postRaw.ts` AND the backend's compensating reconstruction, and
 * with them the two-language `TOKEN_RE` duplication a test had to pin because
 * it was fragile.
 *
 * Nothing is named after Discourse (§1.2): no `topic`, no `post_number`, no
 * `cooked`, no `raw`, no `avatar_template`. `bodyHtml` out, `bodyMarkdown` in.
 *
 * `title` IS `string | null` AND `null` MEANS NO TITLE. `crypto.randomUUID()`
 * as a title dies here (C3, SQ 4): the old model required every post to hang
 * off a topic and a topic required a title, so one was generated for all
 * 55,049 of them and the rest of the codebase spent its time making sure no UI
 * ever showed it.
 */

export const ATTACHMENT_KINDS = ["image", "video", "audio", "file"] as const;

/**
 * A picture's description on an attach body — OSO-1339, WCAG 1.1.1.
 *
 * ON THE ATTACHMENT ITEM, not on a separate `PATCH /uploads/{id}`: every attach
 * path already proves the writer owns the upload (`findUploads`), so the words
 * travel with the post, comment or message they belong to, in one write, and a
 * description can never outlive a failed post or race its render. Stored on
 * the LINK row (`post_attachments` / `message_attachments`), not the upload:
 * the same file in two posts keeps two descriptions, and deleting a post
 * deletes its words with its rows.
 *
 * ABSENT LEAVES IT, `null` CLEARS IT (§1.7) — an old client that never sends
 * the field keeps whatever was written. The server trims, and an empty or
 * blank string is `null`. Ignored for anything that is not an image. A DM's is
 * DM text, sealed like the body (drizzle/0149).
 */
export const attachmentAltText = () =>
  z
    .string()
    .max(MAX_ALT_TEXT_LENGTH)
    .nullable()
    .optional()
    .describe(
      "What the picture shows, for screen readers. Absent leaves it, null or blank clears it. Ignored for non-images.",
    );

/**
 * An attachment is a ROW, in the order the composer listed it (§1.12).
 *
 * `renditions` replaces `image_grid_urls` (C16) and fixes U11: the grid used
 * to be a separate array of URLs that could disagree with `image_urls` about
 * how many images a post had. There is one list of attachments now, and a
 * rendition is a property OF one, generated on first request rather than kept
 * in a second column.
 */
export const AttachmentSchema = z
  .object({
    id: entityId("attachment"),
    uploadId: entityId("upload"),
    kind: z.enum(ATTACHMENT_KINDS),
    position: z.number().int().nonnegative(),
    /**
     * WHETHER THERE ARE BYTES BEHIND THIS ROW YET — OSO-490 §4.
     *
     * `processing` is a video the worker is still encoding; `failed` is one it
     * could not. Neither reaches anybody but the author: on a row that is
     * still waiting nobody else sees the row at all, and on a live row the
     * reader omits the attachment. So it is the AUTHOR's client that draws a
     * placeholder from this instead of a player.
     */
    status: z.enum(UPLOAD_STATUSES),
    /**
     * The full-size URL, through the media endpoint that checks the viewer —
     * and `null` unless `status === "ready"`, together with `renditions` and
     * `posterUrl`. There is nothing to serve yet, or ever; a URL here would be
     * a promise of a 404.
     */
    url: z.string().nullable(),
    /** `null` for anything that is not a ready image. */
    renditions: z
      .object({ thumb: z.string(), grid: z.string(), display: z.string() })
      .nullable(),
    /** A JPEG still for a ready video, signed exactly like `url`; `null` for
     *  anything else, and 404s for a video processed before posters existed. */
    posterUrl: z.string().nullable(),
    /**
     * THE ADAPTIVE (HLS) SOURCE — OSO-645 V7, set only for a ready `host=bunny`
     * video. `null` for a local video (whose `url` is a directly playable MP4)
     * and for every non-video. A player prefers this when present and falls
     * back to `url`; the two answer the same file from different hosts, which
     * is why the client never learns which host a video lives on.
     */
    hlsUrl: z.string().nullable(),
    filename: z.string(),
    contentType: z.string().nullable(),
    filesize: z.number().int().nonnegative(),
    width: z.number().int().nullable(),
    height: z.number().int().nullable(),
    /**
     * A ready video's length in whole seconds, for a "1:23" on its poster
     * before it plays (OSO-1158). `null` for anything that is not a video,
     * for a video still `processing`, and for one whose length nobody could
     * say (a Bunny video ready before the column existed and not yet
     * backfilled).
     */
    durationSeconds: z.number().int().nonnegative().nullable(),
    /**
     * A sound clip's own wave (OSO-1339): its loudness in 60 even slices, each
     * 10–95, a bar's height in percent, for the player to draw once it plays.
     * `null` for anything not a sound clip, and until the server has measured
     * it (within a minute of the upload).
     */
    waveform: z.array(z.number().int().min(0).max(100)).nullable(),
    /**
     * A sound clip the server could not read (Thea, 2026-12-01): drawn with a
     * flat line and "Kan ikke afspilles", its buttons off. `false` for anything
     * else, and for a clip not yet measured.
     */
    unplayable: z.boolean(),
    /**
     * The uploader's description of a picture (OSO-1339), for its `alt` /
     * `accessibilityLabel`; `null` for none, and for anything not an image.
     */
    altText: z.string().nullable(),
    /**
     * Whether the group's documents already hold this file (OSO-1255). Only on
     * a `file` attachment of a group post or comment; absent elsewhere. A
     * client hides "Tilføj til dokumenter" for a file that is in; filing it
     * again is a `409 conflict`.
     */
    inDocuments: z.boolean().optional(),
  })
  .meta({ id: "Attachment" });

/**
 * The AUTHORITATIVE reaction summary (§2.6 #58/#59).
 *
 * `PUT /posts/{id}/reaction` answers with this, complete, so a client splices
 * it in rather than recomputing — which is what deletes `usePostReaction`'s
 * 22-line count reimplementation and its pending-mutation guard: two
 * implementations of one aggregate, and they were already drifting.
 *
 * Each count's `mine` says whether the viewer reacted with THAT emoji; a
 * person may hold several since OSO-1242, in the order each emoji was first
 * used. The summary's own `mine` is the viewer's most recent emoji, or `null`:
 * the one reaction an app build from before then draws and takes back.
 */
export const ReactionSummarySchema = z
  .object({
    counts: z.array(
      z.object({
        emoji: z.string(),
        count: z.number().int().nonnegative(),
        /** The image for a custom shortcode, snapshotted at reaction time. */
        url: z.string().nullable(),
        mine: z.boolean(),
      }),
    ),
    mine: z.string().nullable(),
  })
  .meta({ id: "ReactionSummary" });

/**
 * D11, per poll. `vote` is the exact predicate
 * `PUT /posts/{id}/polls/{pollId}/vote` enforces, and it is TWO facts at once:
 * the viewer is an active member of the post's group (§2.6 gives voting the
 * `member` rule — the legacy handler asked only for a session, so a signed-in
 * stranger could vote in a public group), AND the poll is still open.
 *
 * The client draws the ballot from this instead of re-deriving "is it closed"
 * from `status`, which is what `PollDisplay.tsx` does today in two places that
 * disagree about a poll whose `close_at` has passed.
 */
export const PollCapabilitiesSchema = z
  .object({ vote: z.boolean() })
  .meta({ id: "PollCapabilities" });

/**
 * A poll, as rows (Q6/QR3/C6). `digest` is the public option id and the thing
 * a vote names — never the row id, which would let a caller enumerate.
 */
export const PollSchema = z
  .object({
    /**
     * The poll's own id — the address `/posts/{id}/polls/{pollId}/vote` uses.
     * The legacy contract addressed a poll by `(post_id, poll_name)`, so a
     * poll whose question was edited changed its own address. Publishing this
     * row id is safe where an OPTION row id would not be: it names a poll the
     * caller is already holding.
     */
    id: entityId("poll"),
    name: z.string(),
    type: z.string(),
    /**
     * `open` or `closed`, and DERIVED — not the raw column. A poll closes
     * either because its status was written or because `closeAt` has passed,
     * and `pollIsClosed` is the one place that decides which (OSO-462 made the
     * `on_close` arm read it; nothing ever writes `closed`). Sending the raw
     * column instead left the client believing a poll whose `closeAt` was
     * yesterday was still open, while the server withheld the ballot from it
     * and refused the vote — two answers to one question.
     */
    status: z.string(),
    /**
     * WHEN THE POLL CLOSES BY ITSELF, or `null` for one that stays open until
     * somebody says otherwise. On the wire for display — "Lukker 4. sep." and
     * the date in "Resultatet vises, når afstemningen lukker" — NOT so the
     * client can decide closedness; `status` above already carries that
     * answer, computed once, on the server.
     */
    closeAt: timestamp().nullable(),
    results: z.string(),
    chartType: z.string(),
    /** Whether the voter list is public. Was `public`, a reserved word in TS. */
    votersVisible: z.boolean(),
    min: z.number().int().nullable(),
    max: z.number().int().nullable(),
    /**
     * Distinct voters — or `null` when this reader may not see the result
     * under `results` (OSO-462): `staff_only` without staff, `on_close`
     * before the poll closes, `on_vote` before this reader has voted. `null`
     * rather than 0 because 0 is a poll nobody answered and cannot be told
     * apart from one with forty votes withheld. Nullable since 2026-08-27 —
     * a contract break on a shipped field, accepted in O-29.
     */
    voterCount: z.number().int().nonnegative().nullable(),
    options: z.array(
      z.object({
        digest: z.string(),
        html: z.string(),
        /** Votes for this option, or `null` under the same rule as `voterCount`. */
        voteCount: z.number().int().nonnegative().nullable(),
        /**
         * WHO VOTED FOR THIS OPTION — the avatar stack under the bar.
         *
         * Lost in the port and restored by OSO-447. The legacy payload carried
         * it as `preloaded_voters`, up to ten users per option; the v1 poll
         * shipped `votersVisible` and `voterCount` and no voters at all, so
         * the line "Alle kan se, hvem der har stemt" was the only trace of a
         * feature that no longer existed.
         *
         * A bounded, frozen array (D9), like `Event.goingAvatars`: a facepile,
         * not a collection, and `voteCount` above is the true total — a client
         * renders "+N" from the two numbers. A full, paged voter list would be
         * its own resource, not this field growing.
         *
         * EMPTY WHENEVER THE READER MAY NOT SEE THE BALLOT, and empty because
         * the rows were never read: `contentRepo.pollVotersByOption` applies
         * `pollVotersVisibleTo` to the poll rows it is handed, so the privacy
         * rule lives at the query and not in a caller that could forget it. It
         * is empty for
         *
         *   - an anonymous poll (`votersVisible: false`);
         *   - a reader who is not an ACTIVE MEMBER of the group, signed out or
         *     not. Being able to read a public group is not the same
         *     permission as being able to enumerate the people in it — the
         *     same term `can.vote` uses;
         *   - a `results` the reader has not earned: `staff_only` without
         *     staff, `on_close` before the poll closes, `on_vote` before this
         *     reader has voted.
         *
         * `voterCount` AND `voteCount` ARE GATED BY THE `results` ARM ALONE
         * (OSO-462): `null` under a `results` the reader has not earned, and
         * present on an anonymous poll and to a non-member of a public group,
         * because a count is not an identity. One predicate decides both —
         * `contentRepo.pollResultsVisibleTo`.
         */
        voters: z.array(UserSummarySchema),
      }),
    ),
    /** The digests the viewer voted for. Empty, never null. */
    myVotes: z.array(z.string()),
    can: PollCapabilitiesSchema,
  })
  .meta({ id: "Poll" });

/**
 * A poll, on the way in — the side channel closed (§1.12, Q6/QR3/C6).
 *
 * `PostCard.polls` has been on the wire since Step 3, and a poll could still
 * only be CREATED by writing a `[poll name="…"] * a * b [/poll]` bbcode block
 * into `bodyMarkdown` and letting `composePost` parse it back out
 * (`modules/content/write.ts`). Nothing in `openapi.json` said so, so a
 * consumer generated from the contract could read every poll on the site and
 * create none — while `theta-internal/port/ROUTE-INVENTORY.md:79` claimed the opposite
 * in as many words: "polls are rows now, not a `[poll]` block smuggled into a
 * post body".
 *
 * So the poll is a ROW here as well as there. `[poll]` in the body of an
 * /api/v1 write is now `422 validationFailed` naming `bodyMarkdown` and
 * pointing at this field — NOT a silent strip, which is what happened before
 * on `PATCH /posts/{id}` (the block left the text and no rows were written).
 * The `/theta/*` surface keeps parsing it, because that is the composer that
 * still ships it (`next-app/components/PollBuilder.tsx#pollToMarkdown`).
 *
 * THE FIELDS ARE THE ONES A POLL ACTUALLY HAS AT CREATION. `status`,
 * `results`, `chartType`, `min` and `max` are columns with defaults that the
 * bbcode never set either, and `voterCount`/`myVotes`/`can` are read-side
 * facts. Publishing a writable `status` would advertise a close-a-poll
 * capability that no route enforces.
 *
 * `name` is the question, spelled `name` rather than `question` because that
 * is what `Poll.name` is called on the way out. It also deletes
 * `pollToMarkdown`'s quote-mangling hack — the builder rewrites every `"` in
 * the question to a typographic `”` because a straight quote terminated the
 * bbcode attribute and the whole block silently failed to parse. A JSON
 * string has no such edge.
 */
export const PollDefinitionSchema = z
  .strictObject({
    /**
     * The question. UNIQUE WITHIN THE POST, because `polls_post_id_name_key`
     * is — two polls named `poll` (which is what two unnamed bbcode blocks
     * produced) violated that constraint and surfaced as a 500. The route
     * answers `422` naming the field instead; the CONSTRAINT is still what
     * makes the invariant true.
     */
    name: z.string().trim().min(1).max(500),
    /**
     * `regular` is one choice, `multiple` is several. The column's comment
     * also names `number` and `ranked_choice`; neither has a renderer in
     * `PollDisplay.tsx` and neither was reachable from the composer, so
     * accepting them here would be a contract that promises a ballot nothing
     * can draw.
     */
    type: z.enum(["regular", "multiple"]).optional(),
    /**
     * Whether the voter list is public. The bbcode spelling was
     * `public="true"`; `public` is a reserved word in TypeScript, which is why
     * the read side is `votersVisible` and why this matches it.
     */
    votersVisible: z.boolean().optional(),
    /**
     * When the result may be looked at — writable since OSO-548. Read since
     * OSO-447, applied to the counts since OSO-462, and until then nothing
     * could set it: theta-internal/port/API-V1-BUILD-LOG.md O-30 has the story.
     *
     * THE FOUR ARMS ARE `pollResultsVisibleTo`'S FOUR CASES, restated as an
     * enum so an unrecognised value is a `422` here rather than a poll that
     * fails closed forever at the read — that predicate's `default` arm is the
     * backstop for rows this schema never saw, not a place to route new writes
     * through.
     *
     * `on_close` IS ONLY HONEST BECAUSE `closeAt` BELOW IS WRITABLE. It was
     * not, when this field was first considered: `close_at` was read-only
     * everywhere and nothing writes `status = 'closed'`, so an `on_close`
     * poll would have hidden its result for good. The two fields ship
     * together for that reason, and `pollDefinitionIssues` refuses the
     * combination that would recreate the trap.
     */
    results: z.enum(["always", "on_vote", "on_close", "staff_only"]).optional(),
    /**
     * WHEN THE POLL CLOSES BY ITSELF. Optional, and `null` is the same
     * statement as absent — a poll that stays open.
     *
     * Must be in the future, checked in `pollDefinitionIssues` rather than
     * here: the message wants to name the field the way every other
     * write-path complaint does, and a Zod refinement on a nested array
     * element does not produce the `polls.0.closeAt` pointer those answers
     * use.
     */
    closeAt: timestamp().nullable().optional(),
    /**
     * At least two — one option is not a choice — and DISTINCT, because the
     * option's public id is a digest OF ITS TEXT and
     * `poll_options_poll_id_digest_key` is unique. Two identical options were
     * a 500; they are a `422` naming the index now.
     *
     * THE BOUNDS ARE IMPORTED, not restated. `POST /theta/polls` already
     * enforces `MIN_OPTIONS`/`MAX_OPTIONS` from `modules/reactions/polls.ts`,
     * and `PUT /posts/{id}/polls/{pollId}/vote` reads `MAX_OPTIONS` as the
     * ceiling on a multiple-choice ballot. Three copies of a number the vote
     * path checks against is how a poll gets created that nobody can answer.
     */
    options: z
      .array(z.string().trim().min(1).max(500))
      .min(MIN_OPTIONS)
      .max(MAX_OPTIONS),
  })
  .meta({ id: "PollDefinition" });

export type PollDefinition = z.infer<typeof PollDefinitionSchema>;

/** At most this many polls on one post. The composer offers one. */
export const MAX_POLLS_PER_POST = 5;

/**
 * D11 again, per post. Each of these is a call into
 * `src/modules/content/capabilities.ts`, and each one is the predicate the
 * corresponding route enforces.
 *
 * `edit` is AUTHOR-ONLY on purpose: editing somebody else's words is not a
 * moderator right (§2.6 #52), and the old system agreed — it was the delete
 * and hide paths that carried the moderator arm.
 */
export const PostCapabilitiesSchema = z
  .object({
    edit: z.boolean(),
    delete: z.boolean(),
    hide: z.boolean(),
    /** `hide`'s mirror: a moderator, on a post that IS hidden (OSO-378). */
    unhide: z.boolean(),
    react: z.boolean(),
    comment: z.boolean(),
    /**
     * GOES FALSE ONCE THE VIEWER HAS FLAGGED IT. A second report of the same
     * post is `409 conflict` (§2.11 #106), so a `true` here on an
     * already-flagged post would be a capability that contradicts its own
     * route — the bidirectional correspondence D11 requires. Also false for
     * the author, for a moderator (who acts directly instead of queueing work
     * for themselves) and for anyone who is not an active member.
     */
    flag: z.boolean(),
    /**
     * OSO-1594: may report this to Theta's staff as illegal content
     * (`POST /posts/{id}/reports`). True for anybody signed in who did not
     * write it, a moderator and a non-member on a public post included. It
     * stays true after use; the route answers a second report with 409.
     */
    reportIllegal: z.boolean(),
    /**
     * OSO-876. A group ADMIN (not a moderator), on a visible post that is not
     * pinned; the predicate `POST /posts/{id}/pin` enforces, 409 once used.
     */
    pin: z.boolean(),
    /** `pin`'s mirror: a group admin, on a post that IS pinned (`/unpin`). */
    unpin: z.boolean(),
    /**
     * OSO-931. The AUTHOR, on a top-level post in a private or Skjult group
     * that allows public posts, not yet public — `POST /posts/{id}/make-public`.
     */
    makePublic: z.boolean(),
    /** The author, on a post that IS public — `POST /posts/{id}/make-private`. */
    makePrivate: z.boolean(),
    /**
     * OSO-1143. May file this post's FILE attachments (kind `file`) in the
     * group's documents: `can.uploadDocument` on the group, on a visible post
     * in the group's own feed (never an event post). The client sends the
     * attachment's `uploadId` to `POST /groups/{ref}/documents`.
     */
    addToDocuments: z.boolean(),
    /**
     * OSO-1634. "Del i gruppechatten": anybody with an accepted seat in the
     * group's chat, on a published, visible post the chat has no card for
     * yet — `POST /posts/{id}/share-in-chat`, 409 once it is there. Always
     * false on an event's card and on an event's discussion.
     */
    shareInChat: z.boolean(),
    /**
     * OSO-672. NOT A VERB: whether this viewer's `hide` or `delete` sends the
     * author a notice. True for a moderator removing somebody else's post
     * whose author still has an account; false for the author, and for a post
     * whose author is gone (which arrives as `author: null`, as an anonymous
     * one does, so the client cannot work it out). The removal dialog's
     * "Forfatteren får besked" and its rule picker follow it.
     */
    removalNotifiesAuthor: z.boolean(),
    /**
     * "Gem opslag": `PUT /posts/{id}/bookmark` would save it. Signed in, on a
     * root post in a group the viewer can see (or, read at its own address,
     * a comment: see `CommentCapabilities.bookmark`); false on a held post
     * (its author and moderators included), an event's card, a post in an
     * event's discussion, and a post its author made public in a group the
     * viewer is not in. "Fjern fra gemte" needs no capability: its DELETE
     * always works.
     */
    bookmark: z.boolean(),
  })
  .meta({ id: "PostCapabilities" });

/**
 * D11 for a comment. Thinner than a post's: a comment has no title to edit and
 * cannot be pinned, but it can be replied to, and `reply` is the predicate
 * `POST /posts/{id}/comments` enforces at this depth.
 */
export const CommentCapabilitiesSchema = z
  .object({
    edit: z.boolean(),
    delete: z.boolean(),
    hide: z.boolean(),
    unhide: z.boolean(),
    react: z.boolean(),
    reply: z.boolean(),
    /** Same four arms as a post's, including "already flagged" (§2.11 #106). */
    flag: z.boolean(),
    /** OSO-1594, as on a post. */
    reportIllegal: z.boolean(),
    /** OSO-1143, as on a post. */
    addToDocuments: z.boolean(),
    /** OSO-672, as on a post: a removal by this viewer tells the author. */
    removalNotifiesAuthor: z.boolean(),
    /**
     * OSO-2354, "Gem kommentar": `PUT /posts/{id}/bookmark` would save it.
     * Signed in, on a comment that is not held (its author and moderators
     * included) under a post the viewer could save; false in an event's
     * discussion. Taking it off needs no capability, as on a post.
     */
    bookmark: z.boolean(),
  })
  .meta({ id: "CommentCapabilities" });

/** How many comments a feed card carries. Above this the newest win. */
export const FEED_COMMENT_LIMIT = 10;

/**
 * A comment as it appears UNDER A FEED CARD.
 *
 * Deliberately thinner than a post: no title and no polls. It is a preview,
 * and everything it omits is one request away at `GET /posts/{id}/comments` —
 * which is where the composer and the full thread live.
 *
 * IT DOES CARRY `can` (OSO-538). It used to omit that too, on the same "one
 * request away" argument — but the card renders the comment's own controls,
 * not a link to them, so the omission did not defer the actions, it deleted
 * them: every comment in every feed lost its edit/delete/hide menu and its
 * report button, for its own author as much as for a moderator. D11 says the
 * server decides which actions are offered. `commentPreviewsFor` never
 * returns a hidden row, so `hide`'s second axis is settled here rather than
 * asked about.
 *
 * `parentId` is `null` for a top-level comment and carries the id of the
 * comment being answered otherwise, so the client can nest without knowing the
 * post's own id. When it is non-null, THAT COMMENT IS ALSO IN THIS ARRAY:
 * `commentPreviewsFor` closes the selection over ancestors, because a reply
 * shown without what it replies to is worse than no preview at all.
 *
 * `author` is `null` when `isAnonymous`, on the same terms as a post's.
 */
export const PostCommentSchema = z
  .object({
    id: entityId("post"),
    parentId: entityId("post").nullable(),
    author: UserSummarySchema.nullable(),
    /** The commenter's parent-group chip, on the same terms as a post's. */
    authorAffiliation: GroupSummarySchema.nullable(),
    /** The commenter's verification badge, on the same terms as a post's. */
    authorBadge: VerificationBadgeSchema.nullable().optional(),
    /** "via <app>": the comment was written through a connected app. Absent/null otherwise. */
    viaApp: ViaAppSchema.nullable().optional(),
    isAnonymous: z.boolean(),
    /**
     * THE OPAQUE PER-GROUP AUTHOR REF — §6.1 ruling 1.
     *
     * `null` for everybody except a MODERATOR of this group looking at an
     * ANONYMOUS post. For them it is a stable, opaque label: three anonymous
     * posts by one person in one group carry the same ref, so repeat abuse can
     * be attributed, and the ref reveals nothing else — it is not reversible
     * without the server's key, and the SAME person in a DIFFERENT group gets
     * an unrelated one.
     *
     * It is DERIVED, never stored, which is what makes it work for the 55,049
     * posts that already exist: see src/modules/content/anon-ref.ts for the
     * construction and for what it does and does not promise.
     *
     * `null` also for a post that is not anonymous — the author is named right
     * above and a second identifier for them would be a correlation handle
     * nobody asked for.
     */
    anonymousAuthorRef: z.string().nullable(),
    /**
     * "FORFATTER TIL OPSLAGET" — OSO-1663.
     *
     * `true` when this is an ANONYMOUS comment written by the author of the
     * ANONYMOUS post it sits under, for every reader of the thread: the
     * author's anonymous voice in their own thread is marked as theirs, and
     * names nobody. `false` for everything else, a named comment by that
     * same author included: it must never be tied to the anonymous post.
     * OPTIONAL on the wire, so fixtures and builds that predate it still match.
     */
    byAnonymousPostAuthor: z.boolean().optional(),
    bodyHtml: z.string(),
    /** OSO-777 — the body as blocks; see `schemas/body-blocks.ts`. */
    ...bodyBlockFields,
    /** The link this commenter closed the preview card for — see `PostCard`. */
    dismissedLinkPreviewUrl: z.string().nullable(),
    attachments: z.array(AttachmentSchema),
    createdAt: timestamp(),
    /**
     * WHEN IT BECAME EVERYBODY'S — OSO-490 §4.
     *
     * `null` means it is not, yet: the row carries a video the worker is still
     * encoding, and only its author is reading this. Their client renders it
     * MUTED — no reactions, no reply box, one line saying it goes out when the
     * video is ready. Nobody else can receive a `null` here, because nobody
     * else receives the row.
     *
     * It is not `createdAt`. On publish both are rewritten to that instant, so
     * "newest", "new since last seen", digests and push all treat the post as
     * having happened when it became visible — but `publishedAt` is the FLAG,
     * and reading the state off a timestamp comparison would be a second
     * statement of it.
     */
    publishedAt: timestamp().nullable(),
    editedAt: timestamp().nullable(),
    reactions: ReactionSummarySchema,
    /** Replies to THIS comment, including any not in the preview. */
    replyCount: z.number().int().nonnegative(),
    /**
     * WITHDRAWN FROM CIRCULATION, AND SHOWN TO YOU ANYWAY — OSO-582.
     *
     * `true` only for the two principals `heldPostVisible` admits: the
     * comment's own author, and a moderator of its group. Everybody else never
     * receives the row, so for them it is `false` by construction rather than
     * by policy.
     *
     * It moved UP from `Comment`, which used to be the only shape that could
     * hold one, when the feed's previews started carrying held rows too. The
     * client draws the row dimmed with a `Skjult` chip, and `can.react` is
     * already `false` beside it — the server refuses an interaction with a
     * hidden row for everybody (D11).
     */
    isHidden: z.boolean(),
    /** OSO-2354: the viewer saved this comment (`GET /me/saved`). Private, as on a post. */
    isBookmarked: z.boolean(),
    can: CommentCapabilitiesSchema,
    /**
     * `"removed"` is a tombstone, as on `Comment` (OSO-583): a deleted comment
     * a reply in this preview answers (OSO-1048). Absent on every other row.
     */
    state: z.enum(["comment", "removed"]).optional(),
  })
  .meta({ id: "PostComment" });

/**
 * OSO-1643: the event a post's discussion belongs to. On every post whose
 * container is an event, absent on a group post.
 *
 * WHEN `groupless` IS TRUE, the post's `group` is the platform's hidden host group:
 * every group address answers 404 for it and nobody is its member. A client
 * must then key nothing on `group.id`: comment and post files take the
 * `{"type":"event","id":<id>}` upload scope, mention suggestions come from
 * `GET /events/{id}/mention-candidates`, and group-keyed lookups (custom
 * emoji, group rules, the group's hover card, its page) are skipped.
 */
export const DiscussionEventSchema = z
  .object({
    id: entityId("event"),
    groupless: z.boolean(),
  })
  .meta({ id: "DiscussionEvent" });

/**
 * OSO-2326: a "Nyheder fra Theta" post — the team's miniblog at `/om/nyheder`.
 * Present on such a post's ROOT, absent on every other post, its comments
 * included. The way a client tells one apart, as `discussionEvent.groupless`
 * is for a groupless event.
 *
 * WHEN IT IS SET, the post's `group` is the platform's hidden system group:
 * every group address answers 404 for it and nobody is its member. A client
 * draws the blog's own "Nyheder fra Theta" tab (linking to `/om/nyheder`)
 * where a group post carries its group's, links the post to `permalink`
 * (`/om/nyheder/{id}`), uploads comment pictures under the
 * `{"type":"theta_news"}` scope, and keys nothing on `group.id` (no custom
 * emoji, no group rules, no mention suggestions from the group, no hover
 * card). `author` is the real site admin who wrote it; the client shows a
 * Theta badge beside the name (D4).
 *
 * MANAGING IT is any site admin's (`canManage`): its body and pictures through
 * the ordinary `PATCH /posts/{id}` (`can.edit` is true for a site admin, who
 * also gets `bodyMarkdown`), its headline, time and closed comments through
 * `PATCH /theta-news/{id}`, and deleting it through `DELETE /theta-news/{id}`
 * (`can.delete` is always false). `can.comment` is false while
 * `commentsClosed`.
 */
export const ThetaNewsMetaSchema = z
  .object({
    /** D3: at most 80 characters. The card's heading and the push text. */
    headline: z.string(),
    /** When it is (or was) published. In the future: scheduled. */
    publishAt: timestamp(),
    /** `publishAt` has passed. A scheduled post reaches site admins only (D7). */
    published: z.boolean(),
    /** D5: the author closed the comments. */
    commentsClosed: z.boolean(),
    /** The viewer is a site admin: may edit, reschedule or delete it (D4, D13). */
    canManage: z.boolean(),
  })
  .meta({ id: "ThetaNewsMeta" });

/**
 * One row of a feed.
 *
 * IT EMBEDS A BOUNDED PREVIEW OF ITS COMMENTS — at most `FEED_COMMENT_LIMIT`,
 * the newest, closed over ancestors so no reply appears orphaned. `replyCount`
 * remains the true total, and `GET /posts/{id}/comments` is still the paged,
 * complete thread.
 *
 * THE OLD FEED EMBEDDED THE WHOLE THREAD, at any size, on every page, twice a
 * second — and the detail page threw the result away and fetched `/comments`
 * anyway. That is what D9 ("every independently-paginated region is a separate
 * request") was aimed at, and dropping the preview entirely was how this
 * schema first answered it. It went too far: a feed that shows a reply count
 * and no replies is a worse feed, and the cost D9 was defending against is a
 * property of UNBOUNDED embedding, not of embedding — so the cap satisfies the
 * rule where absence did.
 *
 * `author` is `null` when `isAnonymous`. Not a placeholder user, not an id
 * behind a flag: the field is absent of a value, for every viewer including
 * staff, because that is what the feature promises.
 */
export const PostCardSchema = z
  .object({
    id: entityId("post"),
    group: GroupSummarySchema,
    /** OSO-1643: see `DiscussionEvent`. Absent on a group post. */
    discussionEvent: DiscussionEventSchema.optional(),
    /** OSO-2326: see `ThetaNewsMeta`. Absent on every post but a Nyt post's root. */
    thetaNews: ThetaNewsMetaSchema.optional(),
    author: UserSummarySchema.nullable(),
    /** The parent-group chip under the author's name, when they have one. */
    authorAffiliation: GroupSummarySchema.nullable(),
    /**
     * Contracts §6: the author's badge from an external verification
     * ("Formand · DN Hjørring"), in a group with a rule over that provider;
     * `null` otherwise, and on an anonymous post. OPTIONAL on the wire as well
     * as nullable, so builds and fixtures that predate it still match.
     */
    authorBadge: VerificationBadgeSchema.nullable().optional(),
    isAnonymous: z.boolean(),
    /**
     * The opaque per-group author ref — §6.1 ruling 1. Exactly
     * `PostComment.anonymousAuthorRef` above: `null` for everybody but a
     * MODERATOR of this group looking at an ANONYMOUS post, and `null` on a
     * post that is not anonymous. Derived, never stored, which is what makes
     * it work for the 55,049 posts that already exist —
     * src/modules/content/anon-ref.ts.
     */
    anonymousAuthorRef: z.string().nullable(),

    title: z.string().nullable(),
    bodyHtml: z.string(),
    /** OSO-777 — the body as blocks; see `schemas/body-blocks.ts`. */
    ...bodyBlockFields,
    /** Plain text, for a list row and for `<meta name="description">`. */
    excerpt: z.string(),
    /**
     * THE LINK WHOSE PREVIEW CARD THE AUTHOR CLOSED — OSO-568.
     *
     * The card under a post is not in `bodyHtml`: the renderer emits a plain
     * anchor and the client derives a preview from the first link it finds. So
     * the author's "no card, thanks" is a fact about the POST, and it has to
     * travel with it — otherwise the dismiss button in the composer is
     * decorative and the card returns the moment the post is saved.
     *
     * A URL rather than a flag, because the composer's dismissal has always
     * been per-link: it stops matching when the author edits the post to point
     * at a different link, which then previews normally. `null` is the usual
     * case — nothing was dismissed.
     *
     * FOR COMPARISON, NOT FOR RENDERING. Nothing links to it or resolves it;
     * the client matches it against the link it was about to preview.
     */
    dismissedLinkPreviewUrl: z.string().nullable(),
    attachments: z.array(AttachmentSchema),
    polls: z.array(PollSchema),
    /**
     * Contracts §4: the connected app this post came in through — its name
     * and logo, and whether the app itself is the author (`postedAsApp`) or a
     * person posted through it ("via <app>"). `null` for an ordinary post.
     * OPTIONAL on the wire as well as nullable, so builds and fixtures that
     * predate it still match.
     */
    viaApp: ViaAppSchema.nullable().optional(),
    /**
     * Contracts §4.1: the app's action card on this post, rendered below the
     * body, with the buttons THIS viewer may press. `null` when there is none.
     */
    appCard: AppCardSchema.nullable().optional(),
    /**
     * OSO-1209: the event this post announces — drawn as the event's card,
     * with Deltager / Interesseret, instead of the body. ABSENT on every
     * ordinary post, and on an announcement whose event this viewer may not
     * open (the card then falls back to the body, which names the event and
     * links to it — what an app that predates the field shows anyway).
     */
    event: FeedEventSchema.optional(),

    createdAt: timestamp(),
    /**
     * When it became everybody's — OSO-490 §4. Exactly
     * `PostComment.publishedAt` above: `null` while a video is still
     * encoding, seen only by the author, whose client renders the post MUTED;
     * on publish this and `createdAt` are both rewritten to that instant, but
     * `publishedAt` is the FLAG and nothing reads the state off a timestamp
     * comparison.
     */
    publishedAt: timestamp().nullable(),
    /** Bumped by a new reply; the `recent_comments` sort key. */
    bumpedAt: timestamp(),
    editedAt: timestamp().nullable(),

    replyCount: z.number().int().nonnegative(),
    reactions: ReactionSummarySchema,
    /**
     * Oldest first, so it renders as a thread. At most `FEED_COMMENT_LIMIT`,
     * and fewer when the newest comment's ancestor chain will not fit — see
     * `commentPreviewsFor`.
     */
    comments: z.array(PostCommentSchema).max(FEED_COMMENT_LIMIT),

    isPinned: z.boolean(),
    /**
     * OSO-931. Anybody with the link may read this post although its group is
     * private or Skjult — its author made it public and the group allows it.
     * Its comments stay members-only, and it is listed nowhere a non-member
     * looks. Always `false` in a public group, where it would say nothing.
     */
    isPublic: z.boolean(),
    isBookmarked: z.boolean(),
    /**
     * OSO-1640: the viewer switched this post's notifications off
     * (`PUT /posts/{id}/mute`). `false` signed out. OPTIONAL, so clients
     * built before it still match.
     */
    notificationsMuted: z.boolean().optional(),

    /**
     * THE VIEWER'S HIGH-WATER MARK ON THIS THREAD (OSO-622), or `null`.
     *
     * `null` means "no post_reads row" — everything is seen, the card
     * renders quiet — and is also every logged-out viewer's value; the cold
     * start against 55k existing posts is deliberately silent. A comment is
     * new-to-you iff its `createdAt` is after this. The client SNAPSHOTS the
     * value when the card mounts, so a mark advancing server-side mid-view
     * (a dwell flush, another tab) never un-highlights what is on screen.
     *
     * Per-viewer, like `isBookmarked` — never cacheable across viewers; the
     * `?ifChanged=` token already carries the viewer. The viewer's OWN
     * comments can never sit past the mark: the comment write advances it
     * in the same transaction (and the unread predicate excludes them
     * besides).
     */
    viewerLastSeenAt: timestamp().nullable(),
    /**
     * How many VISIBLE comments some OTHER author wrote after the mark —
     * the "N nye kommentarer" header. On the wire because the preview is
     * capped at `FEED_COMMENT_LIMIT`: counting highlights client-side
     * undercounts exactly when the number matters. Always 0 when
     * `viewerLastSeenAt` is null. Same visibility rule as the preview
     * itself (hidden and deleted rows do not count).
     */
    unreadCommentCount: z.number().int().nonnegative(),
    /**
     * How many TOP-LEVEL comments this post has, over the whole thread — NOT
     * `replyCount`, which also counts nested replies. On the wire so a
     * client's trailing "+N kommentarer" button can show an honest number
     * without holding every id: N is this minus how many top-level comments
     * `comments` actually carries. Computed the same pass as
     * `unreadCommentCount`, see `commentPreviewsFor`.
     */
    topLevelCommentCount: z.number().int().nonnegative(),

    /** Set when this post was produced by a parent group's mass-post fan-out. */
    broadcast: z
      .object({ id: entityId("broadcast"), parent: GroupSummarySchema.nullable() })
      .nullable(),

    /**
     * HELD, AND ON THE PAGE ANYWAY — OSO-582. Exactly `PostComment.isHidden`
     * above, one level up, and it moved up from `Post` for the same reason: a
     * feed used to contain no hidden row, and now it contains one for its
     * author and for a moderator of its group. Dimmed and chipped `Skjult` on
     * the client; `can.react` and every poll's `can.vote` are already
     * withdrawn beside it (D11).
     */
    isHidden: z.boolean(),
    can: PostCapabilitiesSchema,
    /** C13: the post's own address, so nothing resolves a group slug to build it. */
    permalink: z.string(),
  })
  .meta({ id: "PostCard" });

export type PostCard = z.infer<typeof PostCardSchema>;
export type PostComment = z.infer<typeof PostCommentSchema>;

/**
 * Every request body below is strict.
 *
 * §1.4 states the rule for the query string — "silently ignoring
 * `?statuss=pending` on a member list is how a moderation queue shows every
 * member" — and a body is the same hazard with more surface. A composer that
 * still sends `cooked`, or a client that mis-cases `bodyMarkDown`, must be
 * told, not quietly obeyed with the field dropped. `openapi.json` and the
 * generated client make the accepted set discoverable.
 */

/**
 * The link whose preview card the author closed in the composer — OSO-568.
 *
 * ON ALL THREE WRITE BODIES, because a comment composer draws the same card
 * with the same dismiss button as a post composer does, and a fix that reached
 * only posts would be half of one.
 *
 * A URL, NOT A FLAG — see `PostCard.dismissedLinkPreviewUrl`. Bounded here
 * rather than by a CHECK on the column, so that an absurd value is a `400` on
 * the request that sent it rather than an edit the author cannot complete.
 *
 * On `UpdatePost` it obeys §1.7 like every other field there: present sets it
 * (`null` clears it), absent leaves it — which is what keeps a plain text edit,
 * from an editor that has no preview UI at all, from resurrecting the card.
 */
const dismissedLinkPreviewUrl = () => z.string().max(2048).nullish();

/**
 * The longest body a post or comment may have, in characters (OSO-2331), and
 * an event's description with it. A body is parsed and rendered when it is
 * written, work that grows with its length, so the length is bounded where it
 * is written, as the group description's is. Far beyond any post written by
 * hand; every /api/v1 route that writes a body takes it from here.
 */
export const MAX_POST_BODY = 100_000;
export const postBody = () =>
  z.string().max(MAX_POST_BODY, { error: () => t(postMessages).bodyTooLong(MAX_POST_BODY) });

/**
 * The write side (§1.12).
 *
 * `attachments` is an ordered array of upload IDS. The server verifies each
 * one is owned by the author and not already consumed, and answers
 * `422 attachmentNotOwned` otherwise — a check that could not exist while an
 * attachment was a markdown token the server parsed back out of the body.
 */
export const CreatePostBodySchema = z
  .strictObject({
    bodyMarkdown: postBody(),
    title: z.string().nullish(),
    attachments: z
      .array(
        z.object({
          uploadId: entityId("upload"),
          /**
           * ACCEPTED AND NOT READ. The kind is derived from the `uploads`
           * row (`attachmentKindFor`), because the record of what a file is
           * outranks a claim about it — and a wrong claim used to make the
           * file vanish from the render rather than fail (OSO-437). It stays
           * on the wire only so a client that still sends it is not answered
           * `400 unknownParameter`.
           */
          kind: z
            .enum(ATTACHMENT_KINDS)
            .optional()
            .describe(
              "Ignored. The server derives the kind from the upload record.",
            ),
          altText: attachmentAltText(),
        }),
      )
      .optional(),
    /**
     * A REQUEST FIELD, not a marker smuggled into the body (C2).
     * `422 anonymousNotAllowed` when the group forbids it — the old controller
     * silently dropped the flag instead, which is a UI that offers a promise
     * the server does not keep.
     */
    isAnonymous: z.boolean().optional(),
    /** See `dismissedLinkPreviewUrl` above. */
    dismissedLinkPreviewUrl: dismissedLinkPreviewUrl(),
    /**
     * ROWS, not a `[poll]` block in `bodyMarkdown` (§1.12). Absent or `[]` is
     * a post with no poll; a `[poll]` block in the body is a `422` pointing
     * here. See `PollDefinitionSchema`.
     */
    polls: z.array(PollDefinitionSchema).max(MAX_POLLS_PER_POST).optional(),
  })
  .meta({ id: "CreatePost" });

export const ReactionBodySchema = z
  .strictObject({
    /**
     * A unicode emoji, or a BARE shortcode from the post's own group —
     * `niels`, never `:niels:`. The colon form is refused with a 422 rather
     * than stored as literal text (OSO-485).
     */
    emoji: z.string().min(1),
  })
  .meta({ id: "SetReaction" });

/** What `PUT`/`DELETE /posts/{id}/reaction` answers with (§2.6). */
export const PostReactionsSchema = z
  .object({
    postId: entityId("post"),
    reactions: ReactionSummarySchema,
  })
  .meta({ id: "PostReactions" });

/** What `GET /posts/{id}/participants` answers with (OSO-1047). */
export const PostParticipantsSchema = z
  .object({
    /** Who "Skriv til deltagerne" writes to, in the order they took part; at most 99. */
    users: z.array(UserSummarySchema),
    /** Everyone who qualified, before the cap: more than `users.length` means some were left out. */
    total: z.number().int(),
    /** The conversation the viewer already has with exactly `users`, to open instead of a new one. */
    conversationId: entityId("conversation").nullable(),
  })
  .meta({ id: "PostParticipants" });

/**
 * One post, at its own address (§2.6 #45/#51) — the detail, Step 3.
 *
 * IT NEVER EMBEDS COMMENTS. The old `GET /theta/feed/topics/:id` carried the
 * entire thread and took `include_comments=false` to turn it off; the detail
 * page passed exactly that and then fetched `/comments` anyway. There is
 * nothing to turn off here — the thread is `GET /posts/{id}/comments`, which
 * is paged, and D9 is satisfied by the split rather than by a flag.
 *
 * `bodyMarkdown` IS PRESENT IFF `can.edit`. The editor's whole reason for a
 * second request was to fetch the source of a post it was already showing;
 * shipping it with the post it belongs to deletes that hop. It is `null` — not
 * absent — for a viewer who may not edit, because §1.2 says an absent optional
 * is `null` and never a missing key.
 */
export const PostSchema = PostCardSchema.omit({ comments: true })
  .extend({ bodyMarkdown: z.string().nullable() })
  .meta({ id: "Post" });

/**
 * A comment IN THE THREAD (§2.6 #49/#50) — the full form, as opposed to the
 * bounded preview a feed card carries (`PostComment`).
 *
 * WHAT IT ADDS OVER THE PREVIEW: `depth`, and nothing else since OSO-582. It
 * used to add `isHidden` as well, on the argument that "a preview is flat and
 * never contains a held row" — the second half of which stopped being true
 * when the feed started showing held rows to their author and to a group's
 * moderators, so the field lives on `PostComment` now and both shapes read it
 * from one place.
 *
 * `depth` IS 0-BASED and counts from the root post's direct replies, so the
 * client indents by `depth` and never reconstructs nesting from ids. The list
 * is DEPTH-FIRST, so a reply always follows what it replies to and the client
 * renders it in receipt order with no client-side tree build. That is what
 * deletes the comment-nesting reconstruction in the old thread component,
 * which worked off `post_number` — a field v1 does not have (C4, SQ 2).
 */
export const CommentSchema = PostCommentSchema.extend({
  depth: z.number().int().nonnegative(),
  /**
   * `"removed"` IS A TOMBSTONE — OSO-583.
   *
   * Deleting a comment that has replies used to take the whole subtree with
   * it. The row is kept now, and this is the field that says the content is
   * not: `author`, `authorAffiliation` and `anonymousAuthorRef` are `null`,
   * `bodyHtml` is `""`, `attachments` and `reactions` are empty, and every
   * `can` is `false`. The client draws one italic line — "Denne kommentar er
   * blevet slettet" — and the replies underneath keep their place.
   *
   * THE VOCABULARY IS THE MODERATION QUEUE'S, on purpose: `FlaggedContent`
   * already discriminates `state: "post" | "comment" | "removed"` for exactly
   * this distinction, and a second word for one idea is how two readers come
   * to disagree about what "gone" means.
   *
   * WHAT IT IS NOT is a member of a union. The queue's `removed` is a separate
   * SHAPE because a queue row is a discriminated union anyway; a thread is one
   * homogeneous depth-first array that the client nests by `parentId`, and
   * splitting it would break every existing reader for a row that otherwise
   * degrades to an empty comment. So the fields are emptied rather than
   * absent, and the emptiness is stated by this field rather than guessed at.
   *
   * A deleted comment with NO surviving reply is still absent entirely. There
   * is no shape for it because there is nothing to hold a place for.
   */
  state: z.enum(["comment", "removed"]),
}).meta({ id: "Comment" });

/**
 * The edit body (§2.6 #52/#55).
 *
 * EVERY FIELD IS OPTIONAL AND OMISSION MEANS "LEAVE IT" (§1.7 — PATCH is a
 * partial update, and this is the one place `undefined` and `null` genuinely
 * differ on the wire): `title: null` CLEARS the title, `title` absent keeps
 * it. `attachments`, when present, REPLACES the whole ordered list — a
 * partial-update-within-a-partial-update would need element identity the
 * composer does not have.
 */
export const UpdatePostBodySchema = z
  .strictObject({
    bodyMarkdown: postBody().optional(),
    title: z.string().nullish(),
    attachments: z
      .array(
        z.object({
          uploadId: entityId("upload"),
          /** Accepted and not read, exactly as on `CreatePost` (OSO-437). */
          kind: z
            .enum(ATTACHMENT_KINDS)
            .optional()
            .describe(
              "Ignored. The server derives the kind from the upload record.",
            ),
          altText: attachmentAltText(),
        }),
      )
      .optional(),
    /** See `dismissedLinkPreviewUrl` above. Absent leaves it, `null` clears it. */
    dismissedLinkPreviewUrl: dismissedLinkPreviewUrl(),
    /**
     * PRESENT REPLACES THE WHOLE LIST, absent leaves it — the same rule as
     * `attachments`, and the reason `polls` could not be on this body before:
     * `replacePolls` opens with `DELETE FROM polls WHERE post_id = $1`, so a
     * PATCH that touched them at all destroyed every vote already cast.
     *
     * THE VOTES ARE THE CONSTRAINT. A PATCH naming `polls` on a post whose
     * poll has votes is `409 conflict` — an edit cannot silently discard other
     * people's ballots, and there is no operation in §2.6 that re-opens or
     * re-words a poll people have answered. `[]` on a vote-free post removes
     * it; on a voted post it is the same 409.
     */
    polls: z.array(PollDefinitionSchema).max(MAX_POLLS_PER_POST).optional(),
  })
  .meta({ id: "UpdatePost" });

/**
 * A comment or a reply (§2.6 #48/#76) — THE PARENT IS THE URL.
 *
 * `replyToPostNumber` is gone and so is the ambiguity behind it (C4, settles
 * SQ 2): posting to `/posts/{rootId}/comments` is a top-level comment, posting
 * to `/posts/{commentId}/comments` is a reply to that comment, and the server
 * resolves the root itself. No client computes a post number, because there
 * are none.
 */
export const CreateCommentBodySchema = z
  .strictObject({
    bodyMarkdown: postBody(),
    attachments: z
      .array(
        z.object({
          uploadId: entityId("upload"),
          /** Accepted and not read, exactly as on `CreatePost` (OSO-437). */
          kind: z
            .enum(ATTACHMENT_KINDS)
            .optional()
            .describe(
              "Ignored. The server derives the kind from the upload record.",
            ),
          altText: attachmentAltText(),
        }),
      )
      .optional(),
    isAnonymous: z.boolean().optional(),
    /** See `dismissedLinkPreviewUrl` above. */
    dismissedLinkPreviewUrl: dismissedLinkPreviewUrl(),
  })
  .meta({ id: "CreateComment" });

/**
 * `POST /posts/{id}/hide` (§2.6 #54). The reason is for the audit row, not
 * the author. `ruleId` cites the group rule the content broke (OSO-663) —
 * the author's notification then names it, exactly as the queue's
 * `hide-post`/`delete-post` verdicts do. `unhide` shares the schema and
 * reads neither field, the way it never read `reason`.
 */
export const HidePostBodySchema = z
  .strictObject({
    reason: z.string().max(500).nullish(),
    /** A rule of the post's own group; anything else is refused by name. */
    ruleId: entityId("groupRule").nullish(),
  })
  .meta({ id: "HidePost" });

/**
 * `POST /posts/read` (OSO-622) — a BATCH, mirroring `POST /notifications/read`
 * (§1.8's one bulk shape): viewport dwell marks several cards in one flush,
 * and the detail page sends a one-element array. Capped at 50, not
 * notifications' 100 — that number is deliberately coupled to its
 * grouped-row limit, which has no analogue here; a feed page is ~20 cards.
 *
 * `seenAt` is the newest content instant the client actually RENDERED for
 * that card — `max(post.createdAt, ...comments.createdAt)`, SERVER-issued
 * timestamps echoed back, never `Date.now()`. That closes two holes at once:
 * no trust in the client's clock (the server clamps with `LEAST(.., now())`
 * anyway), and no swallowing of a comment that arrived between the payload
 * build and the flush — marking with "now" would stamp it seen unseen.
 */
export const MarkPostsReadBodySchema = z
  .strictObject({
    marks: z
      .array(z.strictObject({ id: entityId("post"), seenAt: timestamp() }))
      .min(1)
      .max(50),
  })
  .meta({ id: "MarkPostsReadBody" });

export const POST_MARK_READ_STATUSES = ["marked", "not_found"] as const;

/**
 * Per-id results in the caller's order, duplicates included — the
 * `MarkNotificationsReadResult` shape, and for the same reason: a dwell
 * batch races deletions and holds, and one bad id must not fail the other
 * nineteen. No `already_read` arm: the mark is a GREATEST upsert, so "was
 * already this far" and "advanced" are the same successful outcome.
 * (NOT named "ReadState" — the DM schema owns that id.)
 */
export const MarkPostsReadResultSchema = z
  .object({
    results: z.array(
      z.object({
        id: entityId("post"),
        status: z.enum(POST_MARK_READ_STATUSES),
      }),
    ),
    okCount: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
  })
  .meta({ id: "MarkPostsReadResult" });

/**
 * A vote (§2.6 #56/#57), off `/polls/vote` entirely (QR2).
 *
 * `optionDigests`, never row ids — see `PollSchema`. An empty array is a valid
 * single-choice retraction, but `DELETE` is the honest spelling of that and is
 * what the client sends.
 */
export const PollVoteBodySchema = z
  .strictObject({ optionDigests: z.array(z.string().min(1)) })
  .meta({ id: "PollVote" });

/** One row of `GET /posts/{id}/reactions` (§2.6 #60), ordered by `createdAt, id` (QR7). */
export const ReactorSchema = z
  .object({
    user: UserSummarySchema,
    emoji: z.string(),
    /** The custom shortcode's image, snapshotted at reaction time. */
    url: z.string().nullable(),
    createdAt: timestamp(),
  })
  .meta({ id: "Reactor" });

/** One row of `GET /me/emoji-frequencies` (§2.6 #61), group-scoped per OSO-389. */
export const EmojiUseSchema = z
  .object({
    emoji: z.string(),
    url: z.string().nullable(),
    count: z.number().int().nonnegative(),
  })
  .meta({ id: "EmojiUse" });

export type Post = z.infer<typeof PostSchema>;
export type Comment = z.infer<typeof CommentSchema>;
