import type { DataContext } from "../../data/index.ts";
import { contentRepo, groupsRepo, reactionsRepo } from "../../data/index.ts";
import { HELD_REASON, type NewAttachment, type NewPoll } from "../../data/content.ts";
import type { UploadScope } from "../../data/uploads.ts";
import { Problem, type ProblemField } from "../../http/problems.ts";
import { extractMentionRefs, renderBody } from "../../lib/markdown.ts";
import type { Block } from "../../lib/body-blocks.ts";
import { canModerate } from "../groups/access.ts";
import { resolveMentionUserIds } from "./mentions.ts";
import { attachmentKindFor } from "../../lib/mime.ts";
import { describable, normalizeAltText } from "../../lib/alt-text.ts";
import { optionDigest, pollIsClosed, renderOption } from "../reactions/polls.ts";
import {
  extractAnonymousMarker,
  extractPolls,
  realTitle,
  shortUrlToSha1,
  splitAttachments,
  type AttachmentKind,
} from "./legacy.ts";
import { t } from "../../lib/i18n.ts";
import postMessages from "../../messages/posts.ts";

/**
 * THE WRITE PATH — everything a post is decided once, here.
 *
 * A composer body arrives as one markdown blob. By the time it leaves this
 * module it has become five separate, structured things:
 *
 *   body_raw / body_html   the author's TEXT, rendered once
 *   post_attachments       rows, in the order the composer listed them
 *   post_mentions          rows, resolved by the same parser that rendered
 *   polls / poll_options   rows, the only copy
 *   is_anonymous / title   columns
 *
 * Nothing downstream re-derives any of it, which is the whole point: in the
 * old system mentions were a regex over the RENDERED HTML re-run on every
 * serialization, attachments were seven regexes over the same HTML, and the
 * poll existed both as markdown in the body and as rows.
 *
 * Structured input is accepted for all of it (`attachments`, `is_anonymous`,
 * `title`), so the frontend can stop sending a blob without a server change.
 */

export interface ComposeInput {
  raw: string;
  title?: string | null | undefined;
  /** Explicit, structured anonymity. Wins over the legacy body marker. */
  anonymous?: boolean | undefined;
  /**
   * Explicit, structured attachments. Wins over markdown tokens in the body.
   *
   * IDS ONLY. What each file is — image, video, audio or plain attachment —
   * is read off the `uploads` row in `resolveStructured`, so there is nothing
   * here for a caller to get wrong.
   */
  attachments?: { upload_id: number; alt_text?: string | null | undefined }[] | undefined;
  /** The group's own setting; anonymity is silently dropped when it is off. */
  allowAnonymous: boolean;
  /**
   * The body being EDITED already carries an authorized `@[alle]` chip
   * (`htmlMentionsEveryone` over the stored `body_html`). Passed by the PATCH
   * route so an edit — a title-only one included, since an absent body
   * recomposes the stored source — keeps the grant a since-demoted author was
   * given at write time. Never set on a create.
   */
  everyoneAlreadyAuthorized?: boolean | undefined;
  /**
   * THE GROUP WHOSE CUSTOM EMOJI `:shortcode:` MAY NAME.
   *
   * `renderMarkdown`'s emoji rule only fires for shortcodes in the map it is
   * handed (`src/lib/markdown.ts`), and NOTHING WAS HANDING IT ONE — quirk
   * C15 was reported for integration and never wired up, so every
   * `:brosten:` the composer inserted was written to `body_html` as literal
   * text (OSO-431). The composer only offers shortcodes from
   * `GET /groups/{ref}/emojis`, which is this same group's list, so this is
   * the set that resolves.
   *
   * Optional because the `/theta/*` content routes predate the vocabulary;
   * without it the rule stays off and a shortcode stays literal, which is the
   * old behaviour rather than a wrong image.
   */
  groupId?: number | undefined;
  /**
   * WHERE THESE ATTACHMENTS ARE GOING (§1.11).
   *
   * Passed straight to `contentRepo.findUploads`, which refuses an upload
   * whose declared scope does not admit this destination — the fix for the
   * cross-scope attach that flipped a SECRET group's file to public tier. See
   * the header on `findUploads`.
   *
   * OPTIONAL because the `/theta/*` content routes predate the vocabulary and
   * attach by markdown token; every /api/v1 write passes it.
   */
  attachmentScope?: { scope: UploadScope; target: number | null } | undefined;
  /**
   * OSO-2326 (D4): the post being edited, when its files may stay whoever
   * uploaded them: any site admin edits a Nyt post, and the editor re-sends
   * the whole list, the first author's pictures with it. Only files already
   * on THIS post pass for not being the editor's own.
   */
  keepAttachmentsOf?: number | undefined;
  /**
   * WHERE A POLL COMES FROM — the side channel, named (§1.12, Q6/QR3/C6)
   *
   * `"markdown"` (the DEFAULT, and what the `/theta/*` routes get) is the
   * behaviour this module has always had: `[poll name="…"] * a * b [/poll]` is
   * parsed out of the body, becomes rows, and LEAVES THE TEXT. That is the
   * composer that still ships — `next-app/components/PollBuilder.tsx` builds
   * the bbcode by hand — so it keeps working exactly as it did.
   *
   * `"rows"` is what every /api/v1 write passes. The body parser becomes a
   * DETECTOR only: a `[poll]` block is left in the text and reported through
   * `ComposedPost.bodyPollCount`, so the ROUTE can answer `422` naming
   * `bodyMarkdown` instead of the two silent outcomes this had before —
   * creating a poll a generated client could not have asked for
   * (`POST /groups/{ref}/posts`), or deleting the block from the text and
   * writing no rows at all (`PATCH /posts/{id}`, which discarded
   * `composed.polls`).
   */
  pollSource?: "markdown" | "rows" | undefined;
  /**
   * The polls as ROWS. Read only under `pollSource: "rows"`; `undefined` there
   * means "this write does not mention polls", which is what lets
   * `PATCH /posts/{id}` leave an existing poll — and its votes — alone.
   */
  polls?: PollInput[] | undefined;
}

/** One poll, structured. `schemas/posts.ts#PollDefinitionSchema` is the wire form. */
export interface PollInput {
  name: string;
  type?: string | undefined;
  votersVisible?: boolean | undefined;
  /** `always` | `on_vote` | `on_close` | `staff_only`; `always` when omitted. */
  results?: string | undefined;
  /** ISO-8601, or `null`/absent for a poll that stays open. */
  closeAt?: string | null | undefined;
  options: string[];
}

export interface ComposedPost {
  bodyRaw: string;
  bodyHtml: string;
  bodyBlocks: Block[];
  title: string | null;
  isAnonymous: boolean;
  attachments: NewAttachment[];
  mentionUserIds: number[];
  /** The polls to WRITE, when `pollsGiven` says this write mentions them. */
  polls: NewPoll[];
  /**
   * DID THIS WRITE MENTION POLLS AT ALL — which is a different question from
   * "are there any", and the distinction is what lets `PATCH /posts/{id}`
   * leave an existing poll (and its votes) alone while `polls: []` removes it.
   *
   * Always `true` under `pollSource: "markdown"`: there the body IS the whole
   * truth about the post's polls, which is why the legacy routes can keep
   * calling `replacePolls` unconditionally and are untouched by this.
   */
  pollsGiven: boolean;
  /**
   * How many `[poll]` blocks the SUPPLIED body contained. Always 0 under
   * `pollSource: "markdown"` — there the blocks were consumed into `polls` and
   * removed from the text. Under `"rows"` it is what an /api/v1 route turns
   * into a 422.
   */
  bodyPollCount: number;
}

export async function composePost(
  ctx: DataContext,
  input: ComposeInput,
): Promise<ComposedPost> {
  const marker = extractAnonymousMarker(input.raw ?? "");
  /**
   * THE ONE BRANCH. Under `"markdown"` the poll blocks are consumed and leave
   * the text. Under `"rows"` the SAME parser runs as a DETECTOR only: the text
   * it stripped is thrown away, `marker.raw` goes on unchanged, and the count
   * is carried out so the route can refuse it. Reusing `extractPolls` rather
   * than adding a second regex is deliberate — "what counts as a poll block"
   * gets one definition, so the refusal cannot disagree with the parser it is
   * protecting.
   */
  const rowsMode = input.pollSource === "rows";
  const parsed = extractPolls(marker.raw);
  const bodyPollCount = rowsMode ? parsed.polls.length : 0;
  const split = splitAttachments(rowsMode ? marker.raw : parsed.raw);

  const attachments =
    input.attachments && input.attachments.length > 0
      ? await resolveStructured(ctx, input.attachments, input.attachmentScope, input.keepAttachmentsOf)
      : await resolveTokens(ctx, split.attachments, input.attachmentScope);

  // ONE parse for both mention answers: the ids to resolve AND the
  // `mentionsEveryone` bit below (review: `resolveMentions` re-ran the same
  // markdown-it pass and threw the bit away).
  const mentionRefs = extractMentionRefs(split.text);
  const mentions = await resolveMentionUserIds(mentionRefs.userIds, {
    byIds: (ids) => contentRepo.lookupUserIds(ctx, ids),
  });

  const requestedAnonymous = input.anonymous ?? marker.anonymous;
  // A group that does not allow anonymous posts gets a signed post, not an
  // error — the old controller silently ignored the flag the same way, and
  // the composer only offers the toggle when the group allows it.
  const isAnonymous = requestedAnonymous && input.allowAnonymous;

  /**
   * `@[alle]` — THE GROUP-WIDE MENTION, AUTHORIZED HERE (OSO-681).
   *
   * Admin/moderator only, by DECISION: `canModerate` over the author's own
   * `loadGroupAccess` row — the SAME boolean the client's dropdown gates the
   * suggestion on (`can.moderate`), so offer and enforcement are one rule.
   * For anybody else the token stays the literal `@[alle]`: no chip in
   * `body_html`, no marker, and therefore no fan-out — the same honest
   * degradation an unresolved `@[42]` gets.
   *
   * NEVER ON AN ANONYMOUS POST. The chip is proof the author may moderate,
   * and in a one-admin group (common at today's scale) that is the author's
   * name in all but letters — the deanonymisation OSO-582's hidden-post rules
   * exist to prevent. The token falls back to the same literal `@[alle]` as
   * every other unauthorized case rather than refusing the post: a refusal
   * would make "post anonymously" fail on a token the composer itself never
   * offers alongside the toggle's audience, and literal-when-unauthorized is
   * already this feature's one degradation rule.
   *
   * AN EDIT KEEPS AN AUTHORIZATION ALREADY GRANTED. `everyoneAlreadyAuthorized`
   * carries the marker read off the row being edited, so a PATCH — even a
   * title-only PATCH, which recomposes the stored body — does not strip a
   * chip a since-demoted author was allowed to write. The grant happened at
   * write time and the fan-out already ran; re-deciding on edit would change
   * a body the edit never touched.
   *
   * The decision is RECORDED IN THE RENDER (`data-mention-all`, see
   * `MENTION_EVERYONE_MARKER` in src/lib/markdown.ts): the notification
   * fan-out can run minutes later from the transcode job (OSO-490), where the
   * author's access row is not in hand — it reads the marker instead of
   * deciding twice, so the page and the notifications cannot disagree.
   */
  const mentionsEveryone =
    !isAnonymous &&
    input.groupId != null &&
    ctx.viewer.id != null &&
    mentionRefs.mentionsEveryone
      ? input.everyoneAlreadyAuthorized === true ||
        (await (async () => {
          const access = await groupsRepo.loadGroupAccess(ctx, input.groupId!);
          return access != null && canModerate(access);
        })())
      : false;

  /**
   * THE GROUP'S EMOJI, RESOLVED ONCE, AT WRITE TIME — like the mentions above.
   *
   * `customEmojiMap` applies `groupVisible`, so a shortcode only becomes an
   * image for an author who may see the group it belongs to, and the URL it
   * mints is `/theta/media/<upload id>` — the canonical INTERNAL encoding
   * (`src/modules/media/url.ts`), the same string `reactions.custom_emoji_url`
   * holds. It is never served: `relocateEmojiHtml` rebuilds it on the v1
   * builder on the way out, which is what lets the rendering be fixed at write
   * time while the address stays a credential that expires.
   */
  const customEmoji =
    input.groupId == null
      ? undefined
      : (await reactionsRepo.customEmojiMap(ctx, [input.groupId])).get(input.groupId);

  return {
    bodyRaw: split.text,
    ...renderBody(split.text, {
      mentions,
      ...(customEmoji && customEmoji.size > 0 ? { customEmoji } : {}),
      ...(mentionsEveryone ? { mentionsEveryone: true } : {}),
    }),
    title: realTitle(input.title),
    isAnonymous,
    attachments,
    mentionUserIds: mentions.map((m) => m.id),
    polls: rowsMode
      ? (input.polls ?? []).map((poll) =>
          toNewPoll({
            name: poll.name,
            type: poll.type ?? "regular",
            votersVisible: poll.votersVisible ?? false,
            results: poll.results ?? "always",
            closeAt: poll.closeAt != null ? new Date(poll.closeAt) : null,
            options: poll.options,
          }),
        )
      // The `[poll]` block has no syntax for either — `always` and "stays
      // open" are what every bbcode poll has always meant, so the defaults ARE
      // the parse, not a gap in it.
      : parsed.polls.map((poll) =>
          toNewPoll({
            name: poll.name,
            type: poll.type,
            votersVisible: poll.votersVisible,
            results: "always",
            closeAt: null,
            options: poll.options,
          }),
        ),
    pollsGiven: !rowsMode || input.polls !== undefined,
    bodyPollCount,
  };
}

/**
 * A poll definition -> the repository's insert shape.
 *
 * ONE construction for both sources, so a poll written from the /api/v1
 * contract and one parsed out of a `[poll]` block are the same rows — most of
 * all the DIGEST, which is the option's public id and the thing a vote names.
 * Two spellings of it would mean a vote cast against a poll created one way
 * could not be recorded against the same poll created the other way.
 */
function toNewPoll(poll: {
  name: string;
  type: string;
  votersVisible: boolean;
  results: string;
  closeAt: Date | null;
  options: string[];
}): NewPoll {
  const { name, type, votersVisible, results, closeAt, options } = poll;
  return {
    name,
    type,
    votersVisible,
    results,
    closeAt,
    /**
     * `html` IS RENDERED HERE OR IT IS A STORED-XSS SINK.
     * `poll_options.html` is injected by `next-app/components/PollDisplay.tsx`
     * (:128 and :155) with `dangerouslySetInnerHTML`, for every reader of the
     * feed. This function used to store `html: option` — the caller's RAW
     * string — so an option of `<img src=x onerror=…>` executed in every
     * reader's browser.
     *
     * It was never only the /api/v1 `polls` field. Under
     * `pollSource: "markdown"` the options come out of a `[poll]` block in the
     * body, and the three deployed `/theta` content routes
     * (`POST /posts.json`, `POST /theta/topics/:id/comments`,
     * `PUT /theta/posts/:id/edit`) all compose that way and all call
     * `replacePolls`. One construction, so one fix closes all of them.
     *
     * `renderOption` — markdown-it `html:false` plus the sanitize-html
     * allowlist in src/lib/markdown.ts, with the wrapping `<p>` unwrapped — is
     * the function that already did this correctly for `POST /theta/polls`
     * (src/routes/reactions.ts). It is imported rather than restated: two
     * spellings of "how an option is rendered" is two answers.
     *
     * THE DIGEST IS OVER THE AUTHOR'S TEXT, NOT OVER THE RENDERING, and that
     * is deliberate. The digest is the option's public id and the thing a
     * ballot names; `optionDigest` is what `POST /theta/polls` and every
     * migrated discourse-poll row already use, so keying it off the rendered
     * HTML instead would have re-keyed every existing poll and made the two
     * creation paths disagree about what a vote is being cast on. Rendering
     * and identity are separate concerns and stay separate.
     */
    options: options.map((option) => ({
      digest: optionDigest(option),
      html: renderOption(option),
    })),
  };
}

/**
 * THE TWO POLL INVARIANTS THAT HAVE A CONSTRAINT BEHIND THEM
 *
 * `replacePolls` inserts a `polls` row per definition and a `poll_options` row
 * per option, and the schema carries two unique indexes over exactly what this
 * checks:
 *
 *   polls_post_id_name_key            (post_id, name)
 *   poll_options_poll_id_digest_key   (poll_id, digest)   — digest = sha1(text)
 *
 * A DUPLICATE HIT THE DATABASE AND CAME BACK AS A 500. That was already
 * reachable from the legacy composer: two `[poll]` blocks with no `name=`
 * attribute both parse as the name `poll` (`extractPolls`' default), and two
 * identical option lines digest to the same string. Publishing `polls` on the
 * /api/v1 body would have made it reachable from the contract as well.
 *
 * So the answer is a `422` naming the field — and the CONSTRAINT is still what
 * makes the invariant true. This function is the message, not the guarantee:
 * §0.2's rule is that an invariant a capability advertises needs a constraint
 * behind it, not a read-then-insert, and both indexes predate this check.
 */
export function pollDefinitionIssues(
  polls: PollInput[],
  now: Date = new Date(),
): ProblemField[] {
  const issues: ProblemField[] = [];
  const names = new Set<string>();

  polls.forEach((poll, index) => {
    /**
     * ────────────────────────────────────────────────────────────────────
     * `on_close` WITHOUT A FUTURE CLOSING TIME IS A RESULT NOBODY EVER SEES
     * ────────────────────────────────────────────────────────────────────
     *
     * Not a constraint — a `results`/`close_at` pair the database is right to
     * accept, since rows migrated from discourse-poll carry `on_close` with a
     * closing time that has long passed and those polls ARE closed. It is
     * only a new poll that this refuses: `pollIsClosed` is `status` or a
     * `closeAt` in the past, NOTHING writes `status = 'closed'`, and so an
     * `on_close` poll created with no `closeAt` — or one already behind us —
     * withholds its result for good. The composer would have had no way to
     * say that was not what the author meant.
     *
     * The other three arms have no such dependency: `always` is immediate,
     * `on_vote` resolves the moment the reader votes, `staff_only` resolves
     * on who is asking.
     */
    // Already a valid instant: `closeAt` is `timestamp()` on the schema, so
    // the only questions left are whether it is there and whether it is ahead.
    const closeAt = poll.closeAt != null ? new Date(poll.closeAt) : null;
    if (poll.results === "on_close" && closeAt === null) {
      issues.push({
        path: `polls.${index}.closeAt`,
        code: "validationFailed",
        message: t(postMessages).pollNeedsCloseAt,
      });
    } else if (closeAt !== null && pollIsClosed({ status: "open", closeAt }, now)) {
      // On EVERY arm — a closing time is a closing time whether or not it
      // gates the result, and a poll created already closed can never be
      // voted in. `pollIsClosed` rather than a second comparison, so the
      // write side and the read side cannot drift on what "passed" means.
      //
      // THIS ALSO REFUSES A POLL RE-SENT UNCHANGED AFTER IT CLOSED. `PATCH
      // /posts/{id} {polls}` is a replacement (`replacePolls` deletes and
      // reinserts), so a client that echoes an existing poll back is asking
      // to create it again — and a poll with votes is a 409 before it gets
      // here. A client editing the text of a post leaves `polls` out; the
      // test "refuses a poll re-sent unchanged after it closed" pins this.
      issues.push({
        path: `polls.${index}.closeAt`,
        code: "validationFailed",
        message: t(postMessages).pollCloseInPast,
      });
    }

    // The SAME strings `toNewPoll` will hash and insert — no trimming or
    // casing applied here that is not applied there, or the check and the
    // constraint would be answering different questions.
    const name = poll.name;
    if (names.has(name)) {
      issues.push({
        path: `polls.${index}.name`,
        code: "validationFailed",
        message: t(postMessages).pollDuplicateQuestion,
      });
    }
    names.add(name);

    const digests = new Set<string>();
    poll.options.forEach((option, optionIndex) => {
      const digest = optionDigest(option);
      if (digests.has(digest)) {
        issues.push({
          path: `polls.${index}.options.${optionIndex}`,
          code: "validationFailed",
          message: t(postMessages).pollDuplicateOption,
        });
      }
      digests.add(digest);
    });
  });

  return issues;
}

/**
 * The structured path: ordered upload ids in, `post_attachments` rows out.
 *
 * THE KIND IS THE ROW'S, NOT THE REQUEST'S (OSO-437). This used to read
 * `a.kind ?? "image"`, over a column whose database default is also `image`,
 * so an omitted `kind` — which is every write the web composer has ever sent —
 * filed a video as an image and `videoAttachments()` never saw it again. The
 * upload's own record is what a file IS; see `attachmentKindFor`.
 */
async function resolveStructured(
  ctx: DataContext,
  requested: { upload_id: number; alt_text?: string | null | undefined }[],
  scope: { scope: UploadScope; target: number | null } | undefined,
  keepAttachmentsOf?: number,
): Promise<NewAttachment[]> {
  const rows = await contentRepo.findUploads(
    ctx,
    requested.map((a) => a.upload_id),
    scope,
    keepAttachmentsOf,
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  return requested.flatMap((a) => {
    const row = byId.get(a.upload_id);
    // Unknown, unowned or scope-refused: dropped here, and turned into
    // `422 attachmentNotOwned` by the routes that count what came back.
    if (!row) return [];
    const kind = attachmentKindFor(row);
    return [
      {
        uploadId: a.upload_id,
        kind,
        // THE ONE PLACE a description is shaped (OSO-1339): pictures and
        // videos only, trimmed, blank as none. Everything downstream takes it as given.
        ...(describable(kind) && a.alt_text !== undefined ? { altText: normalizeAltText(a.alt_text) } : {}),
      },
    ];
  });
}

/**
 * Resolve the markdown tokens today's composer writes.
 *
 * Two address forms, both live: `upload://BASE62.ext` (everything the current
 * composer produces) and a plain `/uploads/...` path (older posts being
 * edited). An unresolvable token is DROPPED rather than guessed at — writing a
 * dangling attachment row would be worse than losing a reference the uploads
 * table cannot account for.
 *
 * THE KIND STAYS THE TOKEN'S HERE, unlike `resolveStructured` above. A token
 * is addressed by BYTES (sha1 or url) rather than by an id whose row this
 * caller owns, so on the `/theta` path — the one that has no scope and no
 * ownership check — there is no record to prefer over the markup: `kindOf`
 * (legacy.ts) reading `|video` off the alt text is all a legacy body carries.
 * Nothing regressed with OSO-437 through this path; the old composer marked
 * its videos and the rows it wrote say `video`.
 *
 * §1.11 APPLIES HERE TOO, AND IT DID NOT USE TO.
 * `findUploadsBySha1` and `findUploadsByUrl` address BYTES, not a row the
 * caller owns: neither has an owner predicate and neither looks at the scope.
 * That was survivable while the token path was `/theta`-only — but
 * `PATCH /api/v1/posts/{id}` and `POST /api/v1/posts/{id}/comments` both
 * compose from a raw body, so an author who omitted `attachments` and wrote
 * `![x](/uploads/…)` in the markdown wrote the identical `post_attachments`
 * row with none of the checks the structured path applies. A member of a
 * SECRET group can read that group's post source, so they hold its upload
 * addresses; re-posting one into a public group re-tiered the file exactly as
 * the structured cross-scope attach did. The same hole, a different spelling.
 *
 * So when the CALLER NAMED A DESTINATION — which every /api/v1 write does —
 * the resolved ids go back through `contentRepo.findUploads`, the one function
 * that applies `eq(uploads.userId, viewer)` plus `scopeAdmits`. `legacy` rows
 * are still accepted by `scopeAdmits`, so a migrated file stays re-attachable
 * and an old post stays editable.
 *
 * WITHOUT A SCOPE the behaviour is byte-for-byte what it was. The three
 * `/theta/*` content routes attach into a surface that predates the vocabulary
 * and predates upload ownership being meaningful; tightening them would break
 * editing old posts on a live stage, which is why `attachmentScope` is
 * optional in the first place.
 */
async function resolveTokens(
  ctx: DataContext,
  tokens: { kind: AttachmentKind; url: string }[],
  scope: { scope: UploadScope; target: number | null } | undefined,
): Promise<NewAttachment[]> {
  if (tokens.length === 0) return [];

  const bySha1 = new Map<string, number>();
  const byUrl = new Map<string, number>();

  const sha1s = tokens
    .map((t) => shortUrlToSha1(t.url))
    .filter((s): s is string => s !== null);
  for (const row of await contentRepo.findUploadsBySha1(ctx, sha1s)) {
    bySha1.set(row.sha1, row.id);
  }

  const urls = tokens.filter((t) => !t.url.startsWith("upload://")).map((t) => t.url);
  for (const row of await contentRepo.findUploadsByUrl(ctx, urls)) {
    byUrl.set(row.url, row.id);
  }

  const resolved: NewAttachment[] = [];
  const seen = new Set<number>();
  for (const token of tokens) {
    const sha1 = shortUrlToSha1(token.url);
    const uploadId = sha1 ? bySha1.get(sha1) : byUrl.get(token.url);
    if (uploadId == null || seen.has(uploadId)) continue;
    seen.add(uploadId);
    resolved.push({ uploadId, kind: token.kind });
  }

  if (scope === undefined || resolved.length === 0) return resolved;

  // The bytes resolved; now ask whether this viewer may put THEM HERE.
  const usable = new Set(
    (
      await contentRepo.findUploads(
        ctx,
        resolved.map((a) => a.uploadId),
        scope,
      )
    ).map((row) => row.id),
  );
  return resolved.filter((a) => usable.has(a.uploadId));
}

/**
 * The group's moderation policy, applied to a new post
 * (`Theta::ModerationChecker`) or to an edit of one (`previous`). Returns the reason the post must be held for
 * review, or null when it may go straight into the feed.
 *
 * Group admins and moderators are trusted and skip both checks, exactly as the
 * plugin did.
 */
export async function moderationVerdict(
  ctx: DataContext,
  input: {
    groupId: number;
    moderationMode: "flag_mode" | "approval_mode";
    role: "member" | "moderator" | "admin" | null;
    /** The body. */
    text: string;
    /** The pictures' descriptions (`pictureDescriptions`), matched like the body. */
    descriptions?: string[];
    /**
     * The word list to match instead of `groupId`'s own — an event's
     * discussion is held to every group the event is shared in
     * (`eventsRepo.eventWriteRules`).
     */
    words?: string[];
    /**
     * AN EDIT (OSO-1535): the body and descriptions as they stood before it.
     * Only a word the edit brings in counts, so fixing a typo in a post a
     * moderator already let through with its word does not queue it again,
     * and `approval_mode` does not re-hold every edit, only one that brings
     * in a word. That one is held, as its create would have been.
     */
    previous?: { text: string; descriptions: string[] };
  },
): Promise<{ hold: boolean; reason: string } | null> {
  if (input.role === "admin" || input.role === "moderator") return null;

  if (input.moderationMode === "approval_mode" && !input.previous) {
    return { hold: true, reason: HELD_REASON };
  }

  // One look at the list for body and descriptions together (one per line, so
  // no word is found across two of them), then each word is placed.
  const descriptions = input.descriptions ?? [];
  const all = [input.text, ...descriptions].join("\n");
  const found = input.words
    ? matchWords(input.words, all)
    : await contentRepo.matchedModerationWords(ctx, input.groupId, all);
  const before = input.previous
    ? matchWords(found, [input.previous.text, ...input.previous.descriptions].join("\n"))
    : [];
  const matched = found.filter((w) => !before.includes(w));
  if (matched.length === 0) return null;
  const inBody = matchWords(matched, input.text);
  const onlyInPictures = matched.filter((w) => !inBody.includes(w));
  const reasons = [
    ...(inBody.length > 0 ? [`Matchede ord: ${inBody.join(", ")}`] : []),
    ...(onlyInPictures.length > 0 ? [`Matchede ord i billedbeskrivelse: ${onlyInPictures.join(", ")}`] : []),
  ];
  return { hold: input.moderationMode === "approval_mode", reason: reasons.join(". ") };
}

/**
 * WHAT THE WORD LIST IS HELD AGAINST BESIDES THE BODY: every picture's
 * description (OSO-1339). A description is the author's words on the page —
 * read out to some readers instead of the picture — so a flagged word in one
 * holds or flags the post as it would in the body; `moderationVerdict` says
 * which of the two it was found in.
 */
export function pictureDescriptions(composed: Pick<ComposedPost, "attachments">): string[] {
  return composed.attachments.flatMap((a) => (a.altText ? [a.altText] : []));
}

/** The same matching `matchedModerationWords` does, over a list in hand. */
function matchWords(words: string[], text: string): string[] {
  const haystack = text.toLowerCase();
  return words.filter((word) => word.trim() !== "" && haystack.includes(word.toLowerCase()));
}

/**
 * §1.12's refusal: a `[poll]` block in the body of an /api/v1 write is a 422,
 * not a side channel and not a silent strip.
 *
 * BOTH OF THE OUTCOMES THIS REPLACES WERE WRONG AND NEITHER WAS VISIBLE.
 * `POST /groups/{ref}/posts` created the poll — from a field the contract does
 * not have, so no consumer generated from `openapi.json` could ask for it, and
 * `theta-internal/port/ROUTE-INVENTORY.md:79` said in as many words that this was not
 * how it worked. `PATCH /posts/{id}` did the opposite: `composePost` removed
 * the block from the text and the route discarded `composed.polls`, so editing
 * a typo deleted the bbcode from the body and wrote nothing.
 *
 * The message names the field that replaces it, because a 422 that says "no"
 * without saying "use this instead" is a 422 nobody can act on.
 */
export function rejectBodyPolls(
  bodyPollCount: number,
  /**
   * WHAT THE CALLER IS WRITING, because the remedy differs and a 422 that
   * names an impossible remedy is a 422 nobody can act on.
   *
   * `POST /groups/{ref}/posts` and `PATCH /posts/{id}` have a `polls` field,
   * so "send it there" is actionable. `POST /posts/{id}/comments` does NOT —
   * `CreateCommentBodySchema` has no such key — so telling its author to use
   * it produced `400 unknownParameter` under §1.4 strictness on the very next
   * request. A comment carries no poll at all (§2.6 gives a poll to a post,
   * and a comment is not one), so the message says THAT instead.
   */
  target: "post" | "comment" = "post",
): void {
  if (bodyPollCount === 0) return;
  throw new Problem("validationFailed", {
    message: t(postMessages).pollIsData,
    fields: [
      {
        path: "bodyMarkdown",
        code: "validationFailed",
        message:
          target === "comment"
            ? t(postMessages).bodyPollOnComment
            : t(postMessages).bodyPollOnPost,
      },
    ],
  });
}
