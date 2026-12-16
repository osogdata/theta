import type { discoveryRepo } from "../../data/index.ts";
import type { AdminStats } from "../../schemas/admin.ts";
import type { Broadcast } from "../../schemas/broadcasts.ts";
import type { SearchResult, SearchSnippet } from "../../schemas/search.ts";
import type { UserSummary } from "../../schemas/user.ts";
import { excerptFromHtml, plainTextFromHtml } from "../content/excerpt.ts";
import { defaultPermalink } from "../content/serialize.ts";
import { groupSummary } from "../groups/serialize.ts";
import { mediaUrlV1VariantOrNull } from "../media/sign-url.ts";
import { SQUARE_VARIANT_2X } from "../media/variants.ts";
import { groupPath } from "../groups/path.ts";
import { HEADLINE_START, HEADLINE_STOP } from "./tsquery.ts";
import { userSummary } from "../users/serialize.ts";

/**
 * DISCOVERY SERIALIZERS — search hits, broadcasts, the dashboard, triage
 *
 * Nothing in this file decides what a viewer may see. `searchRanked` carries
 * `groupVisible` / `groupExists` / `eventVisible` in its own WHERE clause, the
 * broadcast reads carry the group admin predicate and RLS, and the feedback
 * reads are admin-gated in the handler and by `feedbacks_read` (drizzle/0019).
 * This only shapes rows the repository already decided to return.
 *
 * `modules/discovery/serialize.ts` is the `/theta/*` version and is deleted
 * with that surface in §4.1 Step 4. The two do NOT share helpers on purpose:
 * every difference between them is a deliberate contract change (snake_case,
 * `category_id`, `avatar_template`, excerpt-as-title), and a shared helper is
 * how one of them silently acquires the other's shape.
 */

/**
 * THE SEARCH LABEL, and DS1 in one function.
 *
 * A post's title is NULL for almost every row in the corpus, so a result list
 * keyed on it was a column of blanks. The fallback is the body, taken with
 * `excerptFromHtml` — the SAME function `GET /link-previews` and every post
 * card use — so one post is labelled identically wherever it is found. Taking
 * it from the raw markdown instead (which `modules/discovery/serialize.ts`
 * does) yields `![billede](…)` for a picture-only post.
 *
 * The last resort is `Opslag {id}`, for a post with no title and a body that
 * renders to nothing at all. The SERVER decides it, for the same reason
 * `displayName()` decides `Bruger {id}`: a fallback that fires once in ten
 * thousand rows is a fallback three clients implement three different ways.
 */
const SEARCH_TITLE_LIMIT = 80;

/** The first 80 characters of a body's text, or null when it has none. */
export function bodyStart(bodyHtml: string | null): string | null {
  const text = excerptFromHtml(bodyHtml ?? "");
  if (text == null || text === "") return null;
  return text.length <= SEARCH_TITLE_LIMIT
    ? text
    : `${text.slice(0, SEARCH_TITLE_LIMIT).trimEnd()}…`;
}

function postLabel(row: {
  id: number;
  title: string | null;
  bodyHtml: string | null;
}): string {
  const title = row.title?.trim();
  if (title != null && title !== "") return title;
  return bodyStart(row.bodyHtml) ?? `Opslag ${row.id}`;
}

/**
 * A post's text as `ts_headline` is given it: the rendered body flattened
 * (`plainTextFromHtml` — names, not `@[42]`), minus what Postgres' default
 * parser reads as a TAG — `<` then a letter, `/`, `!` or `?`, up to `>` — which
 * `ts_headline` would drop from its answer. A member who TYPED `<b>` has it in
 * the decoded text, and it is dropped here too; a `<3`, an `->` or `a < b > c`
 * is not a tag to the parser and stays, word for word. With tags gone, the
 * passage it answers is a piece of this text, and `snippetFromHeadline` can
 * find where. The marks are control characters, so no text may already hold one.
 */
export function snippetSource(bodyHtml: string): string {
  return plainTextFromHtml(bodyHtml)
    .replace(/<\/?[A-Za-z!?][^<>]*>|[\u0002\u0003]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A `ts_headline` answer (`discoveryRepo.searchHeadlines`) as the wire's
 * snippet: the marks become ranges over the text they surrounded, and a "…"
 * shows where the passage was cut out of a longer body.
 * `full` is the plain text the headline was taken from.
 */
export function snippetFromHeadline(
  headline: string,
  full: string,
): SearchSnippet | null {
  let text = "";
  const highlights: SearchSnippet["highlights"] = [];
  let start = -1;
  for (const ch of headline) {
    if (ch === HEADLINE_START) start = text.length;
    else if (ch === HEADLINE_STOP) {
      if (start >= 0 && text.length > start) highlights.push({ start, end: text.length });
      start = -1;
    } else text += ch;
  }
  const lead = text.length - text.trimStart().length;
  text = text.trim();
  if (text === "") return null;
  const at = full.indexOf(text);
  // Cut at the front: "… " goes before it, and every range moves with it —
  // unless all that was left out is punctuation or an emoji `ts_headline`
  // dropped before the first word.
  const cutBefore = at > 0 && /[\p{L}\p{N}]/u.test(full.slice(0, at));
  // Cut at the back — unless all that is left is the punctuation
  // `ts_headline` drops after the last word.
  const cutAfter = at >= 0 && /[\p{L}\p{N}]/u.test(full.slice(at + text.length));
  const shift = (cutBefore ? 2 : 0) - lead;
  return {
    text: `${cutBefore ? "… " : ""}${text}${cutAfter ? " …" : ""}`,
    highlights: highlights.map((h) => ({ start: h.start + shift, end: h.end + shift })),
  };
}

/** What a page of hits needs beyond its rows — each batched for the page. */
export interface SearchHitExtras {
  /** Post id → its snippet. */
  snippets: ReadonlyMap<number, SearchSnippet | null>;
  /** Event id → the group it shows under. */
  eventGroups: ReadonlyMap<number, { id: number; name: string }>;
  /** From `publicTierSet` over every cover on the page. */
  publicUploads: ReadonlySet<number>;
  /** Person id → the groups the viewer shares with them (`usersRepo.sharedGroupsPreview`). */
  sharedGroups: ReadonlyMap<number, { groups: { id: number; name: string }[]; total: number }>;
}

export function serializeSearchHit(
  row: discoveryRepo.SearchHitRow,
  extras: SearchHitExtras,
): SearchResult {
  // The cover's square at 192 px (OSO-1429): both clients draw it as a
  // 40-ish px square. It was `thumb`, the 3:1 picture 128 px wide.
  const cover = mediaUrlV1VariantOrNull(
    row.coverImageId,
    SQUARE_VARIANT_2X,
    row.coverImageId != null && extras.publicUploads.has(row.coverImageId),
  );
  switch (row.resultType) {
    case "post": {
      const group = groupSummary({ id: row.groupId ?? 0, name: row.groupName ?? "" });
      // The feed's rule (`serializePostCard`): an anonymous post has NO
      // author on the wire — absent, not masked. A comment's too.
      const author =
        row.isAnonymous || row.authorId == null
          ? null
          : userSummary({
              id: row.authorId,
              name: row.authorName,
              avatarUploadId: row.authorAvatarUploadId,
              isBot: row.authorIsBot ?? false,
              nameVerified: row.authorNameVerified ?? false,
            });
      const snippet = extras.snippets.get(row.id) ?? null;
      // A comment (OSO-1583): the repository's row is a post's, plus its root.
      if (row.rootPostId != null) {
        // Body text only: never a title, and never `postLabel`'s "Opslag {id}".
        const start = bodyStart(row.bodyHtml);
        return {
          resultType: "comment",
          id: row.id,
          title: start ?? "",
          post: { id: row.rootPostId, excerpt: bodyStart(row.rootBodyHtml) },
          group,
          groupCoverImageUrl: cover,
          author,
          // Without a headline, the start of the comment, nothing marked.
          snippet: snippet ?? (start == null ? null : { text: start, highlights: [] }),
          // `#kommentar-{id}`: the anchor a notification's link carries, which
          // both clients already open the post scrolled to.
          permalink: `${defaultPermalink({ id: row.rootPostId, groupId: row.groupId ?? 0 })}#kommentar-${row.id}`,
          createdAt: new Date(row.createdAt).toISOString(),
        };
      }
      return {
        resultType: "post",
        id: row.id,
        title: postLabel(row),
        postTitle: row.title?.trim() || null,
        group,
        groupCoverImageUrl: cover,
        author,
        snippet,
        // C13: the post's own address, built by the one function that builds
        // it, so a search link and a feed link cannot differ.
        permalink: defaultPermalink({ id: row.id, groupId: row.groupId ?? 0 }),
        createdAt: new Date(row.createdAt).toISOString(),
      };
    }
    case "group":
      return {
        resultType: "group",
        id: row.id,
        title: row.title ?? "",
        slug: String(row.id),
        privacyLevel: row.privacyLevel ?? "public_group",
        coverImageUrl: cover,
        memberCount: row.memberCount ?? 0,
        permalink: groupPath(row.id),
        createdAt: new Date(row.createdAt).toISOString(),
      };
    case "event": {
      const group = extras.eventGroups.get(row.id);
      return {
        resultType: "event",
        id: row.id,
        title: row.title ?? "",
        startsAt: new Date(row.startsAt ?? row.createdAt).toISOString(),
        isPrivate: row.isPrivate ?? false,
        group: group ? groupSummary(group) : null,
        permalink: `/begivenheder/${row.id}`,
        createdAt: new Date(row.createdAt).toISOString(),
      };
    }
    case "user": {
      const user = userSummary({
        id: row.id,
        name: row.title,
        avatarUploadId: row.authorAvatarUploadId,
        isBot: row.authorIsBot ?? false,
        nameVerified: row.authorNameVerified ?? false,
      });
      const shared = extras.sharedGroups.get(row.id);
      return {
        resultType: "user",
        id: row.id,
        // `displayName` already gave a nameless account its "Bruger {id}".
        title: user.name,
        user,
        sharedGroups: shared ? { groups: shared.groups.map(groupSummary), total: shared.total } : null,
        permalink: `/profil/${row.id}`,
      };
    }
  }
}

// Broadcasts

export function serializeBroadcast(input: {
  row: discoveryRepo.BroadcastRow;
  group: { id: number; name: string };
  /** Built by `usersRepo.userSummariesByIds` — THE batched identity reader. */
  author: UserSummary | null;
}): Broadcast {
  return {
    id: input.row.id,
    group: groupSummary(input.group),
    // §1.12 / C3: `null` means the author typed no heading. The legacy
    // serializer substituted an excerpt of the body here, which made every
    // broadcast look like it had been given a title nobody wrote.
    title: input.row.title,
    bodyMarkdown: input.row.bodyRaw,
    status: input.row.status,
    targetCount: input.row.targetCount,
    createdCount: input.row.createdCount,
    sentBy: input.author,
    createdAt: input.row.createdAt.toISOString(),
  };
}

// The platform dashboard

export function serializeAdminStats(input: {
  activityDays: number;
  topDays: number;
  totals: discoveryRepo.AdminTotals;
  activity: discoveryRepo.AdminActivityDay[];
  newUsers: Awaited<ReturnType<typeof discoveryRepo.adminNewUsers>>;
  newGroups: Awaited<ReturnType<typeof discoveryRepo.adminNewGroups>>;
  topGroups: Awaited<ReturnType<typeof discoveryRepo.adminTopGroups>>;
  topUsers: Awaited<ReturnType<typeof discoveryRepo.adminTopUsers>>;
  topPosts: Awaited<ReturnType<typeof discoveryRepo.adminTopPosts>>;
  /** From `publicTierSet` over every cover above. Signed vs plain, nothing else. */
  publicUploadIds: ReadonlySet<number>;
}): AdminStats {
  // `thumb` (128 px): the dashboard draws covers as 40 px squares.
  const cover = (id: number | null) =>
    mediaUrlV1VariantOrNull(id, "thumb", id != null && input.publicUploadIds.has(id));

  return {
    totals: {
      userCount: input.totals.users,
      groupCount: input.totals.groups,
      postCount: input.totals.posts,
      commentCount: input.totals.comments,
      eventCount: input.totals.events,
      membershipCount: input.totals.memberships,
      dmMessageCount: input.totals.dmMessages,
    },
    activityDays: input.activityDays,
    topDays: input.topDays,
    activity: input.activity.map((point) => ({
      date: point.date,
      userCount: point.users,
      postCount: point.posts,
      commentCount: point.comments,
      eventCount: point.events,
      groupCount: point.groups,
      dmMessageCount: point.dmMessages,
      totals: {
        userCount: point.totals.users,
        groupCount: point.totals.groups,
        postCount: point.totals.posts,
        commentCount: point.totals.comments,
        eventCount: point.totals.events,
        dmMessageCount: point.totals.dmMessages,
      },
    })),
    /**
     * `userSummary()` — THE person builder (O-21). It is what applies
     * `displayName()` and `avatarObject()`, so a dashboard row cannot end up
     * with a blank label, and the letter avatar is the first letter of what
     * the person is CALLED rather than of a handle that no longer exists.
     */
    newUsers: input.newUsers.map((row) => ({
      user: userSummary({ ...row, isBot: false }),
      createdAt: row.createdAt.toISOString(),
    })),
    newGroups: input.newGroups.map((row) => ({
      group: groupSummary(row),
      coverImageUrl: cover(row.coverImageId),
      memberCount: row.memberCount,
      createdAt: row.createdAt.toISOString(),
    })),
    mostActiveGroups: input.topGroups.map((row) => ({
      group: groupSummary(row),
      coverImageUrl: cover(row.coverImageId),
      memberCount: row.memberCount,
      postCount: row.postCount,
    })),
    // Kept for one deploy — see `AdminStatsSchema`.
    mostActiveUsers: input.topUsers.map((row) => ({
      user: userSummary({ ...row, isBot: false }),
      postCount: row.postCount,
    })),
    mostActivePosts: input.topPosts.map((row) => ({
      postId: row.id,
      excerpt: row.excerpt,
      group: groupSummary({ id: row.groupId, name: row.groupName }),
      permalink: defaultPermalink(row),
      commentCount: row.commentCount,
      reactionCount: row.reactionCount,
    })),
  };
}

// Feedback triage

/*
 * `serializeAdminFeedback` MOVED to `src/modules/feedback/serialize-admin.ts`.
 *
 * It lived here while feedback triage was two operations whose only outbound
 * dependency was none. With the four integrations built (audit §3), the `can`
 * block it emits is computed from `modules/feedback/capabilities.ts` — the
 * predicates the ROUTES enforce — and a serializer one directory away from the
 * predicates it publishes is a serializer that drifts from them. It also has
 * to be handed a `publicTierSet` now, so that `voiceUrl` and `imageUrls` stop
 * emitting the `/theta/media` prefix Step 4 deletes.
 *
 * Nothing else in this file was touched: search hits, broadcasts and the
 * dashboard stay here.
 */
