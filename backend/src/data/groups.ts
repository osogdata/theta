import { config } from "../config.ts";
import { and, asc, desc, eq, gt, gte, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { refuseHeldBack } from "./identity-verification.ts";
import { alias, type PgColumn } from "drizzle-orm/pg-core";
import {
  groupRanks,
  groups,
  memberships,
  userProfiles,
  users,
} from "../db/schema/index.ts";
import type { GroupSidebarCard } from "../db/schema/groups.ts";
import {
  activeMembership,
  effectiveMembership,
  eventVisible,
  groupExists,
  groupListed,
  groupVisible,
  postContainerVisible,
  publishedSql,
  flagInGroupQueue,
  suspensionInForce,
  type ViewerId,
  ownPostExcluded,
  eventRowSql,
} from "../db/visibility.ts";
import {
  type CursorPosition,
  openKeyPart,
  packKey,
  sealKeyPart,
  timestampKey,
  unpackKey,
} from "../http/cursor.ts";
// TYPE ONLY, and it stays that way: `src/data` must not depend on `src/modules`
// at runtime. The ref PARSER lives there because it touches no table (D8).
import {
  cachedGroupLocationFacets,
  forgetGroupLocationFacets,
  rememberGroupLocationFacets,
  cachedGroupCount,
  rememberGroupCount,
  type FacetScope,
} from "../modules/groups/location-facet-cache.ts";
import { escapeLike } from "../modules/discovery/tsquery.ts";
import type { GroupRef } from "../modules/groups/ref.ts";
import { txSql, type DataContext } from "./context.ts";
import { descendantIds, groupDepth } from "../db/tree.ts";
import { peopleNameMatch } from "../db/people-match.ts";
import { rootPostIdSql } from "./thread.ts";
import { liveFollowSql } from "../db/follow-rule.ts";
import { roundPoint, type Point } from "../modules/places/areas.ts";
import { placeTokensMatching } from "../modules/groups/place-search.ts";
import { GROUP_RANK, groupAreas, type ViewerAreas } from "../modules/groups/rank.ts";
import type { UploadHost, UploadStatus } from "./uploads.ts";

/**
 * THE WORKED EXAMPLE. Read this before writing a repository module.
 *
 * Four things every function here does, and every function you write must do:
 *
 *  1. `ctx: DataContext` FIRST, ALWAYS. Not optional, not last, not defaulted.
 *  2. The predicate comes from `src/db/visibility.ts`. Note that there are
 *     THREE group predicates and picking the wrong one is the bug this whole
 *     design exists to prevent:
 *        `groupExists`  — may the viewer OPEN this group by its id (the shell:
 *                         name, description, "request to join"). Every live
 *                         group, since OSO-932.
 *        `groupListed`  — may this group be HANDED OUT to the viewer (a
 *                         listing, a search, a suggestion). Excludes Skjult
 *                         (`secret_group`) groups unless the viewer is an
 *                         effective member.
 *        `groupVisible` — may the viewer see this group's CONTENT (posts,
 *                         documents, members). Excludes PRIVATE and SKJULT
 *                         groups unless the viewer is an effective member.
 *     A listing uses `groupListed`, a lookup by id `groupExists`. Anything
 *     hanging off a group uses `groupVisible`.
 *  3. Invisible reads as absent. No throwing, no 403; return `null`/`[]` and
 *     let the route answer 404.
 *  4. Rows come back in camelCase and stay internal. The route's serializer
 *     names every snake_case field explicitly (src/http/serialize.ts).
 *
 * RLS is doing the same work underneath (drizzle/0001_rls_and_invariants.sql).
 * That is not a reason to leave the predicate out: the predicate is what the
 * planner can push into the index, and RLS is what saves us when somebody
 * forgets. Belt AND braces, by design.
 *
 * INHERITED ADMIN. An active `admin` of a parent group administers every one of
 * its sub-groups without a membership row on them (Theta::GroupAccess). That
 * fact is loaded ONCE, by `loadGroupAccess`, and every permission decision in
 * the groups domain is taken from that one row — see src/modules/groups/access.ts.
 * Nothing re-derives it with its own query.
 */

export type Privacy = "public_group" | "private_group" | "secret_group";
export type MemberStatus =
  | "active"
  | "pending"
  | "banned"
  | "invited"
  | "expelled";
export type MemberRole = "member" | "moderator" | "admin";

export interface GroupRow {
  id: number;
  name: string;
  description: string | null;
  privacyLevel: Privacy;
  requiresApproval: boolean;
  /** What a new member is SHOWN: the group's description, or nothing. */
  welcomeGreeting: string | null;
  applicationQuestions: string[];
  sidebarCards: GroupSidebarCard[];
  coverImageId: number | null;
  parentId: number | null;
  parentName: string | null;
  /** OSO-1452 (D12): the ancestors LISTED to the viewer, root first, each with its own depth. */
  ancestors: Array<{ id: number; name: string; depth: number }>;
  /** 1 for a top-level group (OSO-1375). */
  depth: number;
  /** Who a sub-group is for (D1); read as meaningless when `parentId` is null. */
  audience: "open" | "members_only";
  moderationMode: "flag_mode" | "approval_mode";
  hiddenTabs: string[];
  allowAnonymousPosts: boolean;
  allowPublicPosts: boolean;
  sharePostsInChat: boolean;
  shareEventsInChat: boolean;
  customEmojisEnabled: boolean;
  customEmojisWhoCanAdd: "members" | "admins_only";
  /** Who may put a file in the document tab — OSO-717. */
  documentsWhoCanUpload: "members" | "moderators_only";
  /** Who may invite to a private or hidden group (drizzle/0177). */
  whoCanInvite: "members" | "moderators" | "admins";
  baseLocation: string | null;
  locationLat: number | null;
  locationLng: number | null;
  memberCount: number;
  documentCount: number;
  customEmojiCount: number;
  subGroupCount: number;
  pendingFlagsCount: number;
  pendingRequestsCount: number;
  pendingSpamReportsCount: number;
  isFavourite: boolean;
  /** The viewer, a member, took the group out of their home feed (drizzle/0205). */
  hiddenFromFeed: boolean;
  /** OSO-1524: the viewer follows it (a public group they are not a member of). */
  isFollowing: boolean;
  unreadCount: number;
  /**
   * THE ONE ANSWER TO "does this viewer get the group's welcome greeting" —
   * computed in SQL by `showWelcomeExpr`, never re-derived. False for
   * everybody who is not an active member.
   */
  showWelcome: boolean;
  /** The viewer's own membership, or null. Anonymous always sees null. */
  viewerStatus: MemberStatus | null;
  /** OSO-1353: an `invited` row WITH a pending invitation bound to the viewer's account. */
  viewerInvited: boolean;
  viewerRole: MemberRole | null;
  /** The viewer inherits admin here from an ANCESTOR (any level, D6). */
  viewerParentAdmin: boolean;
  /** OSO-1452: the viewer is an effective member of the DIRECT parent. False when top-level. */
  viewerInParent: boolean;
  /** The viewer is platform staff (`users.admin OR users.moderator`): `can.move` only. */
  viewerIsStaff: boolean;
  /** When the viewer's staff peek of the group ends (drizzle/0222), or null. */
  viewerStaffPeekUntil: Date | null;
  viewerSuspendedUntil: Date | null;
  viewerSuspensionReason: string | null;
  createdAt: Date;
}

/**
 * Everything a permission decision in this domain needs, in one row.
 *
 * `null` means "the viewer may not know this group exists" — the route answers
 * 404, and it is the SAME answer a deleted group gets, on purpose.
 */
export interface GroupAccessRow {
  groupId: number;
  parentId: number | null;
  privacyLevel: Privacy;
  /** For what is NAMED after the group — the member CSV's filename. */
  name: string;
  requiresApproval: boolean;
  applicationQuestions: string[];
  moderationMode: "flag_mode" | "approval_mode";
  /**
   * Who may put a file in the document tab (OSO-717). On the ACCESS row rather
   * than read separately because `canUploadDocument` needs the setting and the
   * viewer's standing in one breath, and this row is the one every group-scoped
   * route already holds.
   */
  documentsWhoCanUpload: "members" | "moderators_only";
  /** Who may invite, for `canInvite` (drizzle/0177). Read only for a private or hidden group. */
  whoCanInvite: "members" | "moderators" | "admins";
  /** OSO-1452 (D1): who a sub-group is for; meaningless when `parentId` is null. */
  audience: "open" | "members_only";
  /** 1 for a top-level group (OSO-1375). */
  depth: number;
  /** The viewer is an effective member of the DIRECT parent (D4). False when top-level. */
  viewerInParent: boolean;
  /** Platform staff: may move any group they can open (D13). Grants nothing else here (OSO-517). */
  viewerIsStaff: boolean;
  /**
   * When the viewer's peek of this group ends (drizzle/0222): staff who
   * opened it with "Åbn gruppen som Theta-moderator", read-only. Null for
   * everybody else, and for staff without an unexpired peek. It admits READS
   * only (`contentReadAllows`); no capability follows from it.
   */
  staffPeekUntil: Date | null;
  status: MemberStatus | null;
  role: MemberRole | null;
  /** The viewer inherits admin from an ANCESTOR, any level (D6). */
  parentAdmin: boolean;
  /** OSO-1105: when the viewer's suspension ends; null when none is in force. */
  suspendedUntil: Date | null;
  suspensionReason: string | null;
}

/** OSO-1105: the viewer's suspension end, or null when none is in force. */
function suspendedUntilExpr(): SQL<Date | null> {
  return sql<Date | null>`CASE WHEN ${suspensionInForce(memberships.status, memberships.suspendedUntil)} THEN ${memberships.suspendedUntil} END`.mapWith(
    memberships.suspendedUntil,
  );
}

function suspensionReasonExpr(): SQL<string | null> {
  return sql<string | null>`CASE WHEN ${suspensionInForce(memberships.status, memberships.suspendedUntil)} THEN ${memberships.suspensionReason} END`;
}

/**
 * TRUE when the viewer inherits admin over this group from an ANCESTOR — the
 * parent, or since OSO-1375 any level above it (D6).
 *
 * Read from `effective_memberships`, which is the SAME table the RLS policies
 * consult (`app_effective_role`, `app_is_group_admin`,
 * `app_can_see_group_content`). Before it, this expression walked
 * `memberships` on `groups.parent_id` while the policies knew nothing about
 * inheritance, so `access.ts` and the database gave different answers
 * depending on which table a read went through — quirk G4/QR5, and the reason
 * spec §4.1 makes this view step 0. Do not re-derive it here.
 */
function parentAdminExpr(viewerId: number | null): SQL<boolean> {
  if (viewerId == null) return sql<boolean>`false`;
  return sql<boolean>`EXISTS (
    SELECT 1 FROM effective_memberships em
    WHERE em.group_id = ${groups.id}
      AND em.user_id = ${viewerId}
      AND em.is_inherited
  )`;
}


/**
 * OSO-1353: the viewer's `invited` row with an invitation still open behind
 * it, over the viewer's joined membership row. `viewerInvited`, and the
 * `?member=invited` list (OSO-1505).
 */
function liveInvitation(): SQL<boolean> {
  return sql<boolean>`(${memberships.status} = 'invited' AND EXISTS (
      SELECT 1 FROM invites i
       WHERE i.group_id = ${groups.id} AND i.user_id = ${memberships.userId}
         AND i.accepted_at IS NULL AND i.declined_at IS NULL
    ))`;
}

/** OSO-1452 (D4): the viewer is an effective member of the group's DIRECT parent. */
function viewerInParentExpr(viewerId: number | null): SQL<boolean> {
  if (viewerId == null) return sql<boolean>`false`;
  return sql<boolean>`(${groups.parentId} IS NOT NULL AND ${effectiveMembership(groups.parentId, viewerId)})`;
}

/**
 * Platform staff — read for `can.move` (D13) and nothing else in this domain.
 * `app_is_staff()`, so a staff session without recent two-step is not staff
 * here either (OSO-2223, drizzle/0206).
 */
function viewerIsStaffExpr(viewerId: number | null): SQL<boolean> {
  if (viewerId == null) return sql<boolean>`false`;
  return sql<boolean>`(${viewerId}::bigint = app_current_user_id() AND app_is_staff())`;
}

/**
 * The end of the viewer's unexpired peek of the group (drizzle/0222), or null.
 * `app_is_staff()` inside the subquery's set function, so a lapsed two-step
 * reads null at once. Only for the viewer themselves, like `viewerIsStaffExpr`.
 */
function staffPeekUntilExpr(viewerId: number | null): SQL<Date | null> {
  if (viewerId == null) return sql<Date | null>`null::timestamptz`;
  return sql<Date | null>`(
    SELECT max(sp.expires_at) FROM staff_group_peeks sp
     WHERE ${viewerId}::bigint = app_current_user_id()
       AND sp.user_id = ${viewerId}::bigint
       AND sp.group_id = ${groups.id}
       AND sp.expires_at > now()
       AND sp.group_id IN (SELECT app_staff_peek_group_ids())
  )`.mapWith((v: string | Date | null) => (v == null ? null : new Date(v)));
}

/**
 * The group's LIVE member count — the displayed figure, and the one
 * `?sort=largest` orders by.
 *
 * NOT a correlated `count(*) FROM memberships`, which is what this used to be.
 * `memberships_select` (drizzle/0006) hides a private group's rows from a
 * non-member, so the count came back 0 for exactly the viewer the shell exists
 * for: a stranger looking at a private group deciding whether to apply saw a
 * group with no members, and every private group sorted last under "largest"
 * (blocker F-3).
 *
 * `app_group_member_count` (drizzle/0013) is a SECURITY DEFINER aggregate that
 * answers regardless of the viewer — and answers 0 for a group the viewer may
 * not know EXISTS, so a secret group still gives nothing away. The fix is
 * deliberately NOT a wider policy on `memberships`: a count is not a row, and
 * the row-level rule stays exactly where it was.
 */
function memberCountExpr(groupIdColumn: PgColumn | SQL): SQL<number> {
  return sql<number>`app_group_member_count(${groupIdColumn})`;
}

/** Since when a follower's unread count runs (OSO-1524): their last visit, else the follow itself. NULL for no follow. */
function followSince(viewerId: number | null): SQL {
  if (viewerId == null) return sql`NULL::timestamptz`;
  return sql`(CASE WHEN ${liveFollowSql(sql`${groups}`, viewerId)} THEN (
    SELECT COALESCE(f.last_visited_at, f.created_at) FROM group_follows f WHERE f.group_id = ${groups.id} AND f.user_id = ${viewerId}
  ) END)`;
}

/**
 * A post the viewer has SEEN does not count either (OSO-1049): any
 * `post_reads` row — a feed dwell, the post page, their own comment. Here a
 * missing row means "not seen", the opposite of the comment highlights' "no
 * row, nothing to highlight". The probe rides `post_reads_user_id_post_id_key`.
 */
function seenPostExcluded(viewerId: number | null): SQL<boolean> {
  if (viewerId == null) return sql<boolean>`true`;
  return sql<boolean>`NOT EXISTS (SELECT 1 FROM post_reads pr WHERE pr.user_id = ${viewerId} AND pr.post_id = p.id)`;
}

/**
 * The greeting a group gives — OSO-347, narrowed to one source by OSO-561.
 *
 * A GROUP GREETS NEW MEMBERS WITH ITS DESCRIPTION. It used to be
 * `COALESCE(welcome_text, description)`, with the written override edited in
 * Gruppeindstillinger; the override is gone (drizzle/0038) because a group
 * already says what it is once and should not have to say it twice.
 *
 * IT IS STILL RESOLVED HERE AND SHIPPED, not left to the client, because it is
 * half of a predicate (`showWelcomeExpr` below asks whether the resolved
 * greeting is non-null) and a client re-deriving it is the one way the card and
 * the decision to draw it can disagree. `nullif(btrim(...), '')` is the whole
 * resolution: a description of nothing but whitespace is a description of
 * nothing, and a card with a heading and no body is worse than no card.
 */
function welcomeGreetingExpr(): SQL<string | null> {
  return sql<string | null>`nullif(btrim(${groups.description}), '')`;
}

/**
 * Who sees it — four conditions, each one load bearing.
 *
 *   · there IS a greeting to give — a description that is not blank;
 *   · the viewer is an ACTIVE member — a pending applicant has not arrived
 *     yet, and an invited row is somebody who has not answered;
 *   · they JOINED AFTER the greeting started existing, which is the group's
 *     own `created_at`: the description has been the group's self-description
 *     for as long as the group has existed. That comparison used to sit under
 *     a `COALESCE(welcome_text_set_at, created_at)`, dating the WRITTEN
 *     greeting so that writing one did not welcome everybody who had been in
 *     the group for a year; with the written greeting gone (drizzle/0038)
 *     there is only the group's own age left to compare against. It is not
 *     tautological even so — `joined_at` is NULLable, and a row with no
 *     arrival date folds the whole predicate to false;
 *   · they have not closed it — and that clause is carrying drizzle/0035's
 *     backfill, which recorded every member who was already here on the day
 *     the feature shipped as already greeted.
 *
 * It reads the LEFT-JOINED viewer membership `columnsFor` already has, so it
 * costs no extra round trip and is `false` by construction for an anonymous
 * viewer (every column of the join is NULL, and `COALESCE` folds it).
 */
function showWelcomeExpr(): SQL<boolean> {
  return sql<boolean>`COALESCE(
    ${welcomeGreetingExpr()} IS NOT NULL
    AND ${memberships.status} = 'active'
    AND ${memberships.welcomeDismissedAt} IS NULL
    AND ${memberships.joinedAt} >= ${groups.createdAt}
  , false)`;
}

/**
 * THE PATH CHIP'S DATA (OSO-1452, D12): every ancestor of the group that is
 * LISTED to the viewer, root first, each with its own depth. An ancestor the
 * viewer may not list is left out, never named.
 */
function ancestorsExpr(viewerId: ViewerId): SQL<Array<{ id: number; name: string; depth: number }>> {
  return sql<Array<{ id: number; name: string; depth: number }>>`(
    SELECT coalesce(
             json_agg(json_build_object('id', p.id, 'name', p.name, 'depth', a.n + 1 - a.distance)
                      ORDER BY a.distance DESC),
             '[]'::json)
      FROM (SELECT anc.group_id, anc.distance, count(*) OVER () AS n
              FROM app_group_ancestors(${groups.id}) anc) a
      JOIN groups p ON p.id = a.group_id
     WHERE p.deleted_at IS NULL
       AND ${groupListed(sql`p.id`, viewerId)}
  )`;
}

function columnsFor(ctx: DataContext) {
  const viewerId = ctx.viewer.id;
  return {
    id: groups.id,
    name: groups.name,
    description: groups.description,
    privacyLevel: groups.privacyLevel,
    requiresApproval: groups.requiresApproval,
    welcomeGreeting: welcomeGreetingExpr().as("welcome_greeting"),
    applicationQuestions: groups.applicationQuestions,
    sidebarCards: groups.sidebarCards,
    coverImageId: groups.coverImageId,
    parentId: groups.parentId,
    // Only a parent LISTED to the viewer is named (OSO-932). A public
    // sub-group of a Skjult parent must not hand every reader of the explore
    // page the parent's name and link; `serializeGroup` drops `parentGroup`
    // when this is null. The `groups` RLS policy did this implicitly until
    // drizzle/0080 opened it.
    parentName: sql<string | null>`(
      SELECT p.name FROM groups p
       WHERE p.id = ${groups.parentId}
         AND ${groupListed(sql`p.id`, viewerId)}
    )`.as("parent_name"),
    ancestors: ancestorsExpr(viewerId).as("ancestors"),
    depth: groupDepth(groups.id).as("depth"),
    audience: sql<"open" | "members_only">`${groups.audience}`.as("audience"),
    moderationMode: groups.moderationMode,
    hiddenTabs: groups.hiddenTabs,
    allowAnonymousPosts: groups.allowAnonymousPosts,
    allowPublicPosts: groups.allowPublicPosts,
    sharePostsInChat: groups.sharePostsInChat,
    shareEventsInChat: groups.shareEventsInChat,
    customEmojisEnabled: groups.customEmojisEnabled,
    customEmojisWhoCanAdd: groups.customEmojisWhoCanAdd,
    documentsWhoCanUpload: groups.documentsWhoCanUpload,
    whoCanInvite: groups.whoCanInvite,
    baseLocation: groups.baseLocation,
    locationLat: groups.locationLat,
    locationLng: groups.locationLng,

    memberCount: memberCountExpr(groups.id).as("member_count"),
    documentCount: sql<number>`(
      SELECT count(*)::int FROM documents d WHERE d.group_id = ${groups.id}
    )`.as("document_count"),
    customEmojiCount: sql<number>`(
      SELECT count(*)::int FROM custom_emojis ce WHERE ce.group_id = ${groups.id}
    )`.as("custom_emoji_count"),
    // The count the sub-group TAB is drawn from, so it is the LISTED rule the
    // tab's own listing (`listGroupsPage` with `?parent=`) applies: a Skjult
    // sub-group is not in the list, so it is not in the number over it.
    subGroupCount: sql<number>`(
      SELECT count(*)::int FROM groups sg
      WHERE sg.parent_id = ${groups.id} AND sg.deleted_at IS NULL
        AND ${groupListed(sql`sg.id`, viewerId)}
    )`.as("sub_group_count"),
    pendingFlagsCount: sql<number>`(
      -- Posts and comments, not reports: the queue shows one card for each.
      SELECT count(DISTINCT f.post_id)::int FROM moderation_flags f
      WHERE ${flagInGroupQueue(sql`f.group_id`, sql`f.post_id`, sql`${groups.id}`)} AND f.status = 'pending'
    )`.as("pending_flags_count"),
    // ONLY WHERE THE VIEWER MODERATES (2026-12-07). The count is shown to
    // moderators alone (serialize.ts `pendingCounts`), but it was computed
    // for every group of every list. And it was not one index probe: the
    // memberships RLS filter must run before `status = 'pending'` (an enum
    // comparison is not leakproof), so the count read EVERY membership of
    // the group and ran `app_can_see_memberships` on each — 57 ms for a
    // 2,800-member group, 1.2 s of a 1.5 s "Anbefalet" page on the launch
    // evening. `app_is_group_moderator` reads `effective_memberships`, the
    // same rule `canModerate` applies, and a CASE runs its subquery only on
    // the branch taken.
    pendingRequestsCount: (viewerId == null
      ? sql<number>`0`
      : sql<number>`(CASE WHEN app_is_group_moderator(${groups.id}) THEN (
          SELECT count(*)::int FROM memberships m
          WHERE m.group_id = ${groups.id} AND m.status = 'pending'
        ) ELSE 0 END)`
    ).as("pending_requests_count"),
    // Never counts a report ABOUT the viewer — same rule as the DM-reports
    // queue itself (Theta::DmReport.reviewable_by).
    pendingSpamReportsCount:
      viewerId == null
        ? sql<number>`0`.as("pending_spam_reports_count")
        : sql<number>`(
            SELECT count(*)::int FROM dm_reports r
            WHERE r.group_id = ${groups.id}
              AND r.status = 'pending'
              AND r.reported_user_id IS DISTINCT FROM ${viewerId}
          )`.as("pending_spam_reports_count"),

    isFavourite: sql<boolean>`COALESCE(${memberships.status} = 'active' AND ${memberships.isFavourite}, false)`.as(
      "is_favourite",
    ),
    hiddenFromFeed: sql<boolean>`COALESCE(${memberships.status} = 'active' AND ${memberships.hiddenFromFeed}, false)`.as(
      "hidden_from_feed",
    ),
    isFollowing: (viewerId == null ? sql<boolean>`false` : sql<boolean>`${liveFollowSql(sql`${groups}`, viewerId)}`).as(
      "is_following",
    ),
    // Top-level posts published since the viewer last opened the group, and
    // not seen since (`seenPostExcluded`). The
    // subquery is itself filtered by the posts RLS policy, so a viewer who
    // cannot read the group's content counts nothing.
    //
    // THE VIEWER'S OWN POSTS DO NOT COUNT (OSO-429). `last_visited_at` only
    // moves when the viewer OPENS the group, so posting into a group you are
    // already looking at left the badge showing your own post back at you —
    // and it stayed until you navigated away and returned. "Unread" means
    // "written by somebody else since I last looked"; a post you wrote is by
    // definition read.
    //
    // NOR DOES A POST STILL WAITING ON ITS TRANSCODE (OSO-490). The badge is a
    // promise about the group feed, and the feed does not show that row to
    // this viewer yet: counting it puts "1 nyt" over a page with nothing new
    // on it, and the number never goes away, because opening the group is what
    // moves `last_visited_at` past a post that has not arrived. `publishedSql`
    // also admits the AUTHOR's own row, which `ownPostExcluded` has already
    // removed a line above — the two are ANDed, so the narrower one wins.
    //
    // A MEMBER WHO HAS NEVER OPENED THE GROUP COUNTS FROM JOINING. With no
    // visit stamped the count used to be 0, and the clients only stamp a visit
    // when the count is above 0 — each waited for the other, so the badge never
    // started (drizzle 0085 stamps every member that existed before this).
    //
    // A FOLLOWER COUNTS TOO (OSO-1524), from their own follow's visit mark:
    // the number beside the group under Følger. It is never added into a
    // total or a badge: those sum the viewer's MEMBER groups (`?member=me`).
    unreadCount: sql<number>`(
      CASE WHEN ${memberships.status} = 'active' OR ${followSince(viewerId)} IS NOT NULL
        THEN (
          SELECT count(*)::int FROM posts p
          WHERE p.group_id = ${groups.id}
            AND p.parent_id IS NULL
            AND p.deleted_at IS NULL
            AND p.hidden_at IS NULL
            AND ${ownPostExcluded(viewerId)}
            AND ${seenPostExcluded(viewerId)}
            AND ${postContainerVisible(sql`p.container_type`, sql`p.container_id`, viewerId)}
            AND ${publishedSql("p", viewerId)}
            AND p.created_at > CASE WHEN ${memberships.status} = 'active'
              THEN COALESCE(${memberships.lastVisitedAt}, ${memberships.joinedAt}, ${memberships.createdAt})
              ELSE ${followSince(viewerId)}
            END
        )
        ELSE 0
      END
    )`.as("unread_count"),

    showWelcome: showWelcomeExpr().as("show_welcome"),

    viewerStatus: memberships.status,
    viewerInvited: sql<boolean>`COALESCE(${liveInvitation()}, false)`.as("viewer_invited"),
    viewerRole: memberships.role,
    viewerParentAdmin: parentAdminExpr(viewerId).as("viewer_parent_admin"),
    viewerInParent: viewerInParentExpr(viewerId).as("viewer_in_parent"),
    viewerIsStaff: viewerIsStaffExpr(viewerId).as("viewer_is_staff"),
    viewerStaffPeekUntil: staffPeekUntilExpr(viewerId).as("viewer_staff_peek_until"),
    viewerSuspendedUntil: suspendedUntilExpr().as("viewer_suspended_until"),
    viewerSuspensionReason: suspensionReasonExpr().as("viewer_suspension_reason"),
    // /api/v1's `Group.createdAt` (§2.3). The `/theta/*` serializer names its
    // fields explicitly and does not emit it, so adding the column here cannot
    // change the legacy wire format.
    createdAt: groups.createdAt,
  };
}

/**
 * Membership columns for the viewer, as a LEFT JOIN rather than a correlated
 * subquery so the anonymous case emits no join predicate at all.
 */
function viewerMembershipCondition(ctx: DataContext): SQL {
  const id = ctx.viewer.id;
  if (id == null) return sql`false`;
  return and(eq(memberships.groupId, groups.id), eq(memberships.userId, id))!;
}

/** A group by id. Returns null for a group the viewer may not know exists. */
export async function findGroupById(
  ctx: DataContext,
  id: number,
): Promise<GroupRow | null> {
  const rows = await ctx.tx
    .select(columnsFor(ctx))
    .from(groups)
    .leftJoin(memberships, viewerMembershipCondition(ctx))
    .where(
      and(
        eq(groups.id, id),
        isNull(groups.deletedAt),
        groupExists(groups.id, ctx.viewer.id),
      ),
    )
    .limit(1);
  return (rows[0] as GroupRow | undefined) ?? null;
}

/**
 * A group's description (its markdown) — under the SHELL rule
 * (`groupExists`), so exactly what the group's page shows anybody holding its
 * id. The invitation pages read it (OSO-1233) for a holder who may be
 * anonymous and is by definition not a member yet.
 */
export async function findGroupDescription(
  ctx: DataContext,
  groupId: number,
): Promise<string | null> {
  const rows = await ctx.tx
    .select({ description: groups.description })
    .from(groups)
    .where(and(eq(groups.id, groupId), groupExists(groups.id, ctx.viewer.id)))
    .limit(1);
  return rows[0]?.description ?? null;
}

/**
 * WHEN SOMEBODY ELSE LAST POSTED IN ONE OF THE VIEWER'S GROUPS, as an opaque
 * token — `Me.groupActivity`, so the clients' `/me` poll can tell them to read
 * the groups' `unreadCount` again without polling the group list itself.
 *
 * The newest top-level post that `unreadCount` (`columnsFor` above) could
 * count, across the viewer's ACTIVE memberships and the groups they follow
 * (OSO-1524, the counts under Følger): not deleted, not hidden, not
 * the viewer's own, published, in a container the viewer may see — the same
 * predicates, so a post the count cannot see does not move this either. It
 * does not look at `last_visited_at` or `post_reads`: those only take posts
 * OUT of the count, and the viewer's own client already reads the list again
 * when it does that. A token that moves too often costs one extra list read;
 * one that moves too rarely is a stale badge, so this errs the first way.
 *
 * A hash, not the post: the clients only compare it. Read under the viewer's
 * RLS like everything else in `buildMe`.
 *
 * One indexed probe per membership: `posts_group_id_created_at_idx`
 * (`group_id, created_at DESC WHERE deleted_at IS NULL`) walked to the first
 * row that qualifies, or — where groups are small, as on a dev box — the
 * group's top-level posts off `posts_group_feed_idx`, sorted. 1–7 ms on
 * a dev box for a member of 2, 24 and 59 groups. Runs on every `/me` poll.
 */
export async function groupActivityMarker(ctx: DataContext): Promise<string | null> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return null;
  // RAW postgres.js, NOT DRIZZLE: every `/me` poll runs this, and building it
  // with Drizzle's `sql` cost more Node CPU than Postgres spent running it:
  // 232 µs of Node CPU per call through Drizzle, 103 µs raw (perf review,
  // 2026-12-03). Same transaction, viewer and RLS as every other read here:
  // see `txSql`.
  //
  // THE PREDICATES ARE WRITTEN OUT, for a signed-in viewer: `ownPostExcluded`,
  // `postContainerVisible` (with `eventListed`, `groupVisible`,
  // `effectiveMembership`, `eventAttendee`, `eventInvited`, and OSO-1643's
  // `grouplessEvent`, `grouplessOrganizer`, `removedFromEvent`) and `publishedSql`,
  // as src/db/visibility.ts renders them today. test/hot-statements-raw.test.ts
  // keeps the Drizzle version, built from those live helpers, and fails when
  // this text and theirs part (it compares the two statements' SQL text, and
  // their rows); a change to any of them is a change here too.
  const rows = await txSql(ctx)<{ marker: string }[]>`
    SELECT left(md5(x.id::text || ':' || x.created_at::text), 16) AS marker
      FROM (
        SELECT m.group_id FROM memberships m WHERE m.user_id = ${viewerId} AND m.status = 'active'
        -- OSO-1524: a followed group's count under Følger is read again too.
        UNION SELECT f.group_id FROM group_follows f WHERE f.user_id = ${viewerId}
      ) m
      JOIN groups mg ON mg.id = m.group_id AND mg.deleted_at IS NULL
      CROSS JOIN LATERAL (
        SELECT p.id, p.created_at FROM posts p
         WHERE p.group_id = m.group_id
           AND p.deleted_at IS NULL
           AND p.parent_id IS NULL
           AND p.hidden_at IS NULL
           AND (p.author_id IS NULL OR p.author_id <> ${viewerId})
           AND (
             p.container_type = 'group'
             OR EXISTS (
               SELECT 1 FROM events pcv
                WHERE pcv.id = p.container_id
                  AND pcv.deleted_at IS NULL
                  AND (
                    CASE WHEN pcv.is_private
                      THEN app_user_sees_event_groups(pcv.id, ${viewerId}::bigint, true)
                      ELSE (app_user_sees_event_groups(pcv.id, ${viewerId}::bigint, false) OR (EXISTS (
                        SELECT 1 FROM event_rsvps ear
                         WHERE ear.event_id = pcv.id
                           AND ear.user_id = ${viewerId}
                           AND ear.status IN ('going', 'interested')
                      ) AND ((
                        pcv.is_public
                        AND NOT pcv.is_private
                        AND app_event_is_public(pcv.id)
                      ) OR pcv.groupless)
                        AND NOT EXISTS (SELECT 1 FROM event_removals evr
                                         WHERE evr.event_id = pcv.id AND evr.user_id = ${viewerId})))
                    END
                    OR ((pcv.invite_only AND app_user_is_invited(pcv.id, ${viewerId}::bigint)) AND NOT pcv.groupless)
                    OR COALESCE(pcv.groupless
                       AND (pcv.author_id = ${viewerId}
                            OR (EXISTS (SELECT 1 FROM event_editors evoe
                                         WHERE evoe.event_id = pcv.id AND evoe.user_id = ${viewerId})
                                AND NOT EXISTS (SELECT 1 FROM event_removals evr
                                                 WHERE evr.event_id = pcv.id AND evr.user_id = ${viewerId}))), false)
                  )
             )
           )
           AND (p.published_at IS NOT NULL OR p.author_id = ${viewerId})
         ORDER BY p.created_at DESC
         LIMIT 1
      ) x
     ORDER BY x.created_at DESC, x.id DESC
     LIMIT 1
  `;
  return rows[0]?.marker ?? null;
}

/**
 * May the viewer read this group's CONTENT? Call this before listing anything
 * scoped to a group — posts, documents, members, events, emojis.
 *
 * It is a real database round-trip on purpose: `groups.privacy_level` is the
 * only authority, and caching the answer per-request is how the old system's
 * checks drifted apart from each other.
 */
export async function canSeeGroupContent(
  ctx: DataContext,
  groupId: number,
): Promise<boolean> {
  const rows = await ctx.tx
    .select({ ok: sql<boolean>`true` })
    .from(groups)
    .where(
      and(
        eq(groups.id, groupId),
        isNull(groups.deletedAt),
        groupVisible(groups.id, ctx.viewer.id),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * The ONE permission read for this domain. Everything the routes decide —
 * "may read", "may moderate", "may administer" — is computed from this row by
 * the pure helpers in src/modules/groups/access.ts.
 *
 * Uses the EXISTENCE rule, because a private group's shell must be loadable by
 * a non-member: that is how they apply to join it.
 */
export async function loadGroupAccess(
  ctx: DataContext,
  groupId: number,
): Promise<GroupAccessRow | null> {
  return loadAccessWhere(ctx, eq(groups.id, groupId));
}

/**
 * The same permission read, addressed the way `/api/v1` addresses a group:
 * **an id OR a slug in one path segment** (spec D8).
 *
 * The ref is PARSED elsewhere — `src/modules/groups/ref.ts` — because parsing
 * touches no table and every function in this layer takes a `DataContext`
 * first on purpose. What is decided here is the SQL: an id is a primary-key
 * probe, a slug is matched case-insensitively because a slug in a shared link
 * has usually been through something that changed its case. Slugs were
 * generated lower-case, so that widens nothing.
 *
 * A SLUG IS A LEGACY ADDRESS since OSO-883: only the groups that existed then
 * have one (`legacy_slug`), and it resolves so the links made with it keep
 * working. A group is addressed by its id.
 *
 * AND A SLUG RESOLVES UNDER THE LISTED RULE, an id under the page rule
 * (OSO-932). A Skjult group's page opens for anybody holding its random id;
 * its old slug was a guessable word, so it opens that page for the group's own
 * members only and is a plain 404 for everybody else. The old NUMBER is the
 * other guessable address, and `isGroupListed` is what guards it — in the
 * path shim and in `GET /legacy-ids`, the two places it is translated.
 */
export async function loadGroupAccessByRef(
  ctx: DataContext,
  ref: GroupRef,
): Promise<GroupAccessRow | null> {
  return loadAccessWhere(
    ctx,
    ref.kind === "id"
      ? eq(groups.id, ref.id)
      : and(
          sql`lower(${groups.legacySlug}) = lower(${ref.slug})`,
          groupListed(groups.id, ctx.viewer.id),
        )!,
  );
}

/**
 * May this group be handed out to the viewer — `groupListed` for one id. What
 * an old sequential number is checked against before it is translated to the
 * group's id now; see `loadGroupAccessByRef` above.
 */
export async function isGroupListed(
  ctx: DataContext,
  groupId: number,
): Promise<boolean> {
  const rows = await ctx.tx
    .select({ id: groups.id })
    .from(groups)
    .where(
      and(
        eq(groups.id, groupId),
        isNull(groups.deletedAt),
        groupListed(groups.id, ctx.viewer.id),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * THE SAME PERMISSION READ, FOR MANY GROUPS AT ONCE.
 *
 * `GET /feed` spans every group the viewer is a member of, and a `can` block on
 * every card is computed from that group's access row. Asking `loadGroupAccess`
 * per card is twenty round trips; per DISTINCT group is still eight, on a read
 * the client polls every ten seconds. `assembleCards` batches the SIDE TABLES,
 * not the group access — its own doc comment names `viewersForGroups` as the
 * batch arm and this is what backs it.
 *
 * It reuses `parentAdminExpr` rather than re-expressing "who moderates here":
 * that expression reads `effective_memberships`, the SAME table the RLS
 * policies consult, and having a second spelling of it is precisely quirk
 * G4/QR5 — the service layer and the database disagreeing about inheritance.
 *
 * The EXISTENCE rule is applied, exactly as the single-row read applies it, so
 * a group the viewer may not know about contributes no row and the caller's
 * `Map.get` misses — which every caller must already handle, because a group
 * can be deleted between two transactions.
 */
export async function loadGroupAccessMany(
  ctx: DataContext,
  groupIds: readonly number[],
): Promise<Map<number, GroupAccessRow>> {
  const found = new Map<number, GroupAccessRow>();
  const ids = [...new Set(groupIds)];
  if (ids.length === 0) return found;

  const rows = await ctx.tx
    .select({
      groupId: groups.id,
      parentId: groups.parentId,
      privacyLevel: groups.privacyLevel,
      name: groups.name,
      requiresApproval: groups.requiresApproval,
      applicationQuestions: groups.applicationQuestions,
      moderationMode: groups.moderationMode,
      documentsWhoCanUpload: groups.documentsWhoCanUpload,
      whoCanInvite: groups.whoCanInvite,
      audience: sql<"open" | "members_only">`${groups.audience}`.as("audience"),
      depth: groupDepth(groups.id).as("depth"),
      viewerInParent: viewerInParentExpr(ctx.viewer.id).as("viewer_in_parent"),
      viewerIsStaff: viewerIsStaffExpr(ctx.viewer.id).as("viewer_is_staff"),
      staffPeekUntil: staffPeekUntilExpr(ctx.viewer.id).as("viewer_staff_peek_until"),
      status: memberships.status,
      role: memberships.role,
      parentAdmin: parentAdminExpr(ctx.viewer.id).as("viewer_parent_admin"),
      suspendedUntil: suspendedUntilExpr().as("viewer_suspended_until"),
      suspensionReason: suspensionReasonExpr().as("viewer_suspension_reason"),
    })
    .from(groups)
    .leftJoin(memberships, viewerMembershipCondition(ctx))
    .where(
      and(
        inArray(groups.id, ids),
        isNull(groups.deletedAt),
        groupExists(groups.id, ctx.viewer.id),
      ),
    );

  for (const row of rows) {
    found.set(row.groupId, row as GroupAccessRow);
  }
  return found;
}

async function loadAccessWhere(
  ctx: DataContext,
  identity: SQL,
): Promise<GroupAccessRow | null> {
  const rows = await ctx.tx
    .select({
      groupId: groups.id,
      parentId: groups.parentId,
      privacyLevel: groups.privacyLevel,
      name: groups.name,
      requiresApproval: groups.requiresApproval,
      applicationQuestions: groups.applicationQuestions,
      moderationMode: groups.moderationMode,
      documentsWhoCanUpload: groups.documentsWhoCanUpload,
      whoCanInvite: groups.whoCanInvite,
      audience: sql<"open" | "members_only">`${groups.audience}`.as("audience"),
      depth: groupDepth(groups.id).as("depth"),
      viewerInParent: viewerInParentExpr(ctx.viewer.id).as("viewer_in_parent"),
      viewerIsStaff: viewerIsStaffExpr(ctx.viewer.id).as("viewer_is_staff"),
      staffPeekUntil: staffPeekUntilExpr(ctx.viewer.id).as("viewer_staff_peek_until"),
      status: memberships.status,
      role: memberships.role,
      parentAdmin: parentAdminExpr(ctx.viewer.id).as("viewer_parent_admin"),
      suspendedUntil: suspendedUntilExpr().as("viewer_suspended_until"),
      suspensionReason: suspensionReasonExpr().as("viewer_suspension_reason"),
    })
    .from(groups)
    .leftJoin(memberships, viewerMembershipCondition(ctx))
    .where(
      and(
        identity,
        isNull(groups.deletedAt),
        groupExists(groups.id, ctx.viewer.id),
      ),
    )
    .limit(1);

  const row = rows[0];
  if (!row) return null;
  return row as GroupAccessRow;
}

// Writes: the group itself

export interface NewGroup {
  name: string;
  description: string | null;
  privacyLevel: Privacy;
  requiresApproval: boolean;
  applicationQuestions: string[];
  coverImageId: number | null;
  parentId: number | null;
  /** OSO-1452 (D1). Absent = the column's default (`open`); the route decides. */
  audience?: "open" | "members_only" | undefined;
  moderationMode: "flag_mode" | "approval_mode";
  hiddenTabs: string[];
  allowAnonymousPosts: boolean;
  baseLocation: string | null;
  point?: Point | null | undefined;
  /** Absent = the column's default (`members`). */
  documentsWhoCanUpload?: "members" | "moderators_only" | undefined;
  /** The Emojier tab and the group's own emoji; absent = the column's default (on). */
  customEmojisEnabled?: boolean | undefined;
  /** Absent = the column's default (`admins_only`). */
  customEmojisWhoCanAdd?: "members" | "admins_only" | undefined;
  /** Absent = the column's default (on). */
  allowPublicPosts?: boolean | undefined;
}

/**
 * How many groups `userId` created since `since`, split by whether the lists
 * show them: `listed` (public and private: top-level, or an `open`
 * sub-group) and `hidden` (Skjult, or a members-only sub-group that only the
 * parent's members see). Groups keep no creator column; `createGroup`
 * writes the creator's admin membership in the same transaction, so its
 * `created_at` (`now()`, fixed per transaction) is exactly the group's.
 * Feeds the per-day caps on `POST /groups`.
 */
const listedGroup = sql`${groups.privacyLevel} <> 'secret_group' and (${groups.parentId} is null or ${groups.audience} = 'open')`;

export async function countGroupsCreatedSince(
  ctx: DataContext,
  userId: number,
  since: Date,
): Promise<{ listed: number; hidden: number }> {
  const rows = await ctx.tx
    .select({
      // `isListed` in routes/v1/groups.ts: a members-only sub-group is not in the lists.
      listed: sql<number>`count(*) filter (where ${listedGroup})::int`,
      hidden: sql<number>`count(*) filter (where not (${listedGroup}))::int`,
    })
    .from(memberships)
    .innerJoin(groups, eq(groups.id, memberships.groupId))
    .where(
      and(
        eq(memberships.userId, userId),
        eq(memberships.role, "admin"),
        eq(memberships.createdAt, groups.createdAt),
        gte(groups.createdAt, since),
      ),
    );
  return { listed: rows[0]?.listed ?? 0, hidden: rows[0]?.hidden ?? 0 };
}

/**
 * Create a group and make the creator its admin, in one transaction.
 *
 * THE ID IS ALLOCATED BEFORE THE INSERT, ON PURPOSE. `INSERT ... RETURNING`
 * re-checks the SELECT policy against the new row, and the creator of a SECRET
 * group is not yet a member of it — so RETURNING raises "new row violates
 * row-level security policy" and creating a secret group would be impossible.
 * Taking the id from `gen_public_id` first (OSO-883: the column's own default,
 * called ahead of time) keeps the insert RETURNING-free.
 */
export async function createGroup(
  ctx: DataContext,
  input: NewGroup,
  creatorId: number,
): Promise<number> {
  const seq = await ctx.tx.execute<{ id: string | number }>(
    sql`SELECT gen_public_id('groups'::regclass) AS id`,
  );
  const rawId = seq[0]?.id;
  if (rawId == null) throw new Error("could not allocate a group id");
  const id = Number(rawId);

  await ctx.tx.insert(groups).values({
    id,
    name: input.name,
    description: input.description,
    privacyLevel: input.privacyLevel,
    requiresApproval: input.requiresApproval,
    applicationQuestions: input.applicationQuestions,
    coverImageId: input.coverImageId,
    parentId: input.parentId,
    audience: input.audience,
    documentsWhoCanUpload: input.documentsWhoCanUpload,
    customEmojisEnabled: input.customEmojisEnabled,
    customEmojisWhoCanAdd: input.customEmojisWhoCanAdd,
    allowPublicPosts: input.allowPublicPosts,
    moderationMode: input.moderationMode,
    hiddenTabs: input.hiddenTabs,
    allowAnonymousPosts: input.allowAnonymousPosts,
    baseLocation: input.baseLocation,
    locationLat: roundPoint(input.point)?.lat ?? null,
    locationLng: roundPoint(input.point)?.lng ?? null,
  });

  await ctx.tx.insert(memberships).values({
    userId: creatorId,
    groupId: id,
    role: "admin",
    status: "active",
    joinedAt: new Date(),
    /**
     * YOU DO NOT WELCOME YOURSELF TO THE GROUP YOU JUST MADE (OSO-347). The
     * creator joins at the same instant the group is created, so
     * `joined_at >= created_at` holds by construction and the greeting — the
     * description they just typed — would be handed straight back to them on
     * the first screen. Settled here rather than with a "not the creator"
     * clause in the predicate, because there is no creator column and an admin
     * invited next month IS somebody to greet.
     */
    welcomeDismissedAt: new Date(),
  });

  /**
   * A NEW GROUP MOVES A FACET. See the note on `updateGroup` below; the same
   * applies to a group appearing and to one disappearing.
   */
  forgetGroupLocationFacets();
  return id;
}

/**
 * The stored area, row-locked for the rest of the transaction: two concurrent
 * PATCHes would otherwise each tell an echoed area from a new one against the
 * same old value.
 */
export async function lockGroupPlace(
  ctx: DataContext,
  groupId: number,
): Promise<{ baseLocation: string | null } | null> {
  const [row] = await ctx.tx
    .select({ baseLocation: groups.baseLocation })
    .from(groups)
    .where(and(eq(groups.id, groupId), isNull(groups.deletedAt)))
    .for("update");
  return row ?? null;
}

export interface GroupPatch {
  name?: string;
  description?: string | null;
  privacyLevel?: Privacy;
  requiresApproval?: boolean;
  applicationQuestions?: string[];
  sidebarCards?: GroupSidebarCard[];
  coverImageId?: number | null;
  moderationMode?: "flag_mode" | "approval_mode";
  hiddenTabs?: string[];
  allowAnonymousPosts?: boolean;
  allowPublicPosts?: boolean;
  sharePostsInChat?: boolean;
  shareEventsInChat?: boolean;
  customEmojisEnabled?: boolean;
  customEmojisWhoCanAdd?: "members" | "admins_only";
  documentsWhoCanUpload?: "members" | "moderators_only";
  whoCanInvite?: "members" | "moderators" | "admins";
  baseLocation?: string | null;
  /** `null` clears the pin. */
  point?: Point | null;
  /** OSO-1452 (D5): `open` -> `members_only` removes outsiders (the trigger does). */
  audience?: "open" | "members_only";
  /**
   * WRITE-ONLY, and only ever `false`. OSO-418 took this off the group
   * representation with the feature (O-23); the COLUMN and its
   * `groups_activity_pub_public_only` CHECK are still there, so the privacy
   * arm in `routes/v1/groups.ts` still has to clear it.
   */
  activityPubEnabled?: boolean;
}

/**
 * Apply a patch. Returns false when RLS refused the write — which is what
 * happens to a platform-staff viewer who holds no admin membership, because
 * `groups_update`'s USING clause knows only about memberships. The route turns
 * that into a 403 rather than reporting a success that did not happen.
 */
export async function updateGroup(
  ctx: DataContext,
  groupId: number,
  patch: GroupPatch,
): Promise<boolean> {
  if (Object.keys(patch).length === 0) return true;
  const { point, ...columns } = patch;
  const rounded = roundPoint(point);
  const updated = await ctx.tx
    .update(groups)
    .set({
      ...columns,
      ...(point !== undefined && {
        locationLat: rounded?.lat ?? null,
        locationLng: rounded?.lng ?? null,
      }),
    })
    .where(and(eq(groups.id, groupId), isNull(groups.deletedAt)))
    .returning({ id: groups.id });
  /**
   * THE LOCATION FACET IS CACHED, AND THIS IS THE WRITE THAT MOVES IT.
   *
   * `baseLocation` changes which facet row a group is in; `privacyLevel`
   * changes WHOSE facet it is in at all (`groupListed` counts a Skjult group
   * only for its own members). Invalidated wholesale rather than per key,
   * because one group's change moves the counts for a set of viewers there is
   * no key to compute. See src/modules/groups/location-facet-cache.ts.
   *
   * Called unconditionally rather than only for those two columns: a patch
   * that did not move a facet costs one rebuild per viewer who asks next, and
   * a list of "columns that matter" is a list somebody forgets to update.
   */
  if (updated.length > 0) forgetGroupLocationFacets();
  return updated.length > 0;
}

/**
 * Permanently remove a group and everything hanging off it (the foreign keys
 * cascade). Returns false when RLS refused the delete.
 *
 * DIVERGENCE (quirk G3): this is a hard delete, not `deleted_at`. The column
 * exists, but `visibility.ts`'s membership branch does not test it, so a
 * soft-deleted group's posts would stay readable by its own members. The
 * frontend documents the endpoint as permanent ("Removes the group, its
 * memberships, all group-owned content"), and the plugin destroyed the
 * category outright, so the hard delete is both the contract and the only
 * option that actually removes access.
 */
export async function deleteGroup(
  ctx: DataContext,
  groupId: number,
): Promise<boolean> {
  const deleted = await ctx.tx
    .delete(groups)
    .where(eq(groups.id, groupId))
    .returning({ id: groups.id });
  if (deleted.length > 0) forgetGroupLocationFacets();
  return deleted.length > 0;
}

/**
 * Staff open a group read-only (drizzle/0222, `app_staff_open_group`): writes
 * the grant, which is also the audit row, and answers when it ends. Null when
 * the group is gone. The function refuses anybody who is not staff right now.
 */
export async function staffOpenGroup(
  ctx: DataContext,
  groupId: number,
  reason: string,
): Promise<Date | null> {
  const rows = (await ctx.tx.execute(
    sql`SELECT app_staff_open_group(${groupId}::bigint, ${reason}) AS until`,
  )) as unknown as { until: Date | string | null }[];
  const until = rows[0]?.until ?? null;
  return until == null ? null : new Date(until);
}

/**
 * True when the viewer sees the group ONLY through a staff peek (drizzle/0222):
 * the guard of writes that are about the viewer's own rows but would still
 * leave a trace of the peek (a post's mute).
 */
export async function seenOnlyByStaffPeek(ctx: DataContext, groupId: number | null): Promise<boolean> {
  if (groupId == null || ctx.viewer.id == null || !ctx.viewer.isStaff) return false;
  const rows = await ctx.tx.execute<{ only: boolean }>(sql`
    SELECT (NOT ${groupVisible(sql`${groupId}::bigint`, ctx.viewer.id, { staffPeek: false })}
            AND ${groupVisible(sql`${groupId}::bigint`, ctx.viewer.id)}) AS only`);
  return rows[0]?.only === true;
}

export type StaffDeleteOutcome = "deleted" | "has_sub_groups" | "not_found";

/**
 * Theta deletes a group (drizzle/0222, `app_staff_delete_group`): the same
 * hard delete as `deleteGroup`, past RLS, with the reason and the group's
 * admins and moderators logged in `staff_group_deletions`.
 */
export async function staffDeleteGroup(
  ctx: DataContext,
  groupId: number,
  reason: string,
): Promise<StaffDeleteOutcome> {
  const rows = (await ctx.tx.execute(
    sql`SELECT app_staff_delete_group(${groupId}::bigint, ${reason}) AS outcome`,
  )) as unknown as { outcome: StaffDeleteOutcome }[];
  const outcome = rows[0]?.outcome ?? "not_found";
  if (outcome === "deleted") forgetGroupLocationFacets();
  return outcome;
}

export async function hasSubGroups(
  ctx: DataContext,
  groupId: number,
): Promise<boolean> {
  const rows = await ctx.tx
    .select({ id: groups.id })
    .from(groups)
    .where(and(eq(groups.parentId, groupId), isNull(groups.deletedAt)))
    .limit(1);
  return rows.length > 0;
}

/**
 * THE GROUPS A PAGE'S LIST CARDS NAME (OSO-1510), in ONE read for the page:
 * the picked `ids` and every sub-group of `parentIds`, each only when the
 * viewer may find it (`groupListed`, the directory's rule) and not deleted.
 * A group the viewer may not see contributes no row, so a card never names it.
 */
export async function listSidebarCardGroups(
  ctx: DataContext,
  input: { ids: readonly number[]; parentIds: readonly number[] },
): Promise<{ id: number; name: string; parentId: number | null }[]> {
  if (input.ids.length === 0 && input.parentIds.length === 0) return [];
  const which = [
    ...(input.ids.length ? [inArray(groups.id, [...input.ids])] : []),
    ...(input.parentIds.length ? [inArray(groups.parentId, [...input.parentIds])] : []),
  ];
  return ctx.tx
    .select({ id: groups.id, name: groups.name, parentId: groups.parentId })
    .from(groups)
    .where(
      and(
        isNull(groups.deletedAt),
        groupListed(groups.id, ctx.viewer.id),
        or(...which),
      ),
    )
    .orderBy(asc(groups.name), asc(groups.id));
}

// Memberships

export interface MembershipRow {
  id: number;
  userId: number;
  groupId: number;
  name: string | null;
  avatarUploadId: number | null;
  isBot: boolean;
  nameVerified: boolean;
  role: MemberRole;
  status: MemberStatus;
  joinedAt: Date | null;
  createdAt: Date;
  applicationAnswers: Record<string, string> | null;
  bannedUntil: Date | null;
  banReason: string | null;
  /**
   * OSO-1105: a suspension that has not run out — on an active row, or on the
   * `banned` row of somebody who left while suspended. Null once it has
   * passed, whether or not the sweep has cleared the column yet.
   */
  suspendedUntil: Date | null;
  suspensionReason: string | null;
  /**
   * The `banned` row of somebody who LEFT while suspended (drizzle/0107) —
   * whether or not the suspension has run out yet. The join route treats it
   * as a departure, not as a ban to heal.
   */
  leftWhileSuspended: boolean;
  notifyOnFlags: boolean;
  /** The MEMBER's own favourite flag. Only ever shown on their own row. */
  isFavourite: boolean;
  /**
   * OSO-785: the event whose sign-up made this row, when the viewer may open
   * it — "via tilmelding til <begivenhed>" in the request list.
   */
  viaEvent: { id: number; title: string } | null;
  /**
   * OSO-1495: the members-only sub-group whose invitation made this a parent
   * row, when the viewer may open it, and who sent that invitation.
   */
  joinedVia: { group: { id: number; name: string }; invitedBy: { id: number; name: string | null } | null } | null;
}

const membershipColumns = (viewerId: ViewerId) => ({
  id: memberships.id,
  userId: memberships.userId,
  groupId: memberships.groupId,
  name: users.name,
  avatarUploadId: users.avatarUploadId,
  isBot: users.isBot,
  nameVerified: users.nameVerified,
  role: memberships.role,
  status: memberships.status,
  joinedAt: memberships.joinedAt,
  createdAt: memberships.createdAt,
  applicationAnswers: memberships.applicationAnswers,
  bannedUntil: memberships.bannedUntil,
  banReason: memberships.banReason,
  suspendedUntil: sql<Date | null>`CASE WHEN ${memberships.suspendedUntil} > now() THEN ${memberships.suspendedUntil} END`
    .mapWith(memberships.suspendedUntil)
    .as("suspended_until"),
  suspensionReason: sql<string | null>`CASE WHEN ${memberships.suspendedUntil} > now() THEN ${memberships.suspensionReason} END`.as(
    "suspension_reason",
  ),
  leftWhileSuspended: sql<boolean>`(${memberships.status} = 'banned' AND ${memberships.suspendedUntil} IS NOT NULL)`.as(
    "left_while_suspended",
  ),
  notifyOnFlags: memberships.notifyOnFlags,
  isFavourite: memberships.isFavourite,
  viaEvent: sql<{ id: number; title: string } | null>`(
    SELECT json_build_object('id', mve.id, 'title', mve.title) FROM events mve
     WHERE mve.id = "memberships"."via_event_id"
       AND mve.deleted_at IS NULL
       AND ${eventVisible(sql`mve.id`, sql`mve.is_private`, sql`mve.is_public`, viewerId, eventRowSql("mve"))})`,
  joinedVia: sql<MembershipRow["joinedVia"]>`(
    SELECT json_build_object(
             'group', json_build_object('id', mvg.id, 'name', mvg.name),
             'invitedBy', (SELECT json_build_object('id', mvu.id, 'name', mvu.name)
                             FROM users mvu WHERE mvu.id = "memberships"."invited_by_id"))
      FROM groups mvg
     WHERE mvg.id = "memberships"."via_group_id"
       AND mvg.deleted_at IS NULL
       AND ${groupVisible(sql`mvg.id`, viewerId)})`,
});

/**
 * Serialise one person's joins of one group for the rest of the transaction.
 * Both doors (the join PUT, an invite link) read the row and then insert it,
 * so a double click raced two inserts and the loser hit the unique key (500).
 * Under the lock the second request sees the first one's row and replays.
 * Call it before the read.
 */
export async function lockMembershipJoin(
  ctx: DataContext,
  groupId: number,
  userId: number,
): Promise<void> {
  await ctx.tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended('membership_join:' || ${groupId}::text || ':' || ${userId}::text, 0))`,
  );
}

export async function findMembership(
  ctx: DataContext,
  groupId: number,
  userId: number,
): Promise<MembershipRow | null> {
  // A membership is a person — nothing for an anonymous viewer (OSO-695).
  // Every route reaching this is signed-in gated already; the rule is stated
  // HERE too, where the row is read (the `goingAvatars` principle).
  if (ctx.viewer.id == null) return null;
  const rows = await ctx.tx
    .select(membershipColumns(ctx.viewer.id))
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.groupId, groupId), eq(memberships.userId, userId)))
    .limit(1);
  return (rows[0] as MembershipRow | undefined) ?? null;
}

export interface MemberQuery {
  status?: MemberStatus | "all";
  search?: string;
  role?: MemberRole;
  /** People with a profile picture first — the group header's facepile (OSO-765). */
  avatarFirst?: boolean;
  /**
   * The group's bot: listed with everybody (the default, and what the bot's
   * own `group_members` tool and the admin page want), left out (the member
   * list and the facepile), or alone (the member list's own spot for it).
   */
  bots?: "include" | "exclude" | "only";
}

/** Every active member, unpaginated, oldest first — the CSV export. */
export async function listAllActiveMembers(
  ctx: DataContext,
  groupId: number,
): Promise<MembershipRow[]> {
  // Nothing for an anonymous viewer (OSO-695) — see `findMembership`.
  if (ctx.viewer.id == null) return [];
  const rows = await ctx.tx
    .select(membershipColumns(ctx.viewer.id))
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        eq(memberships.groupId, groupId),
        eq(memberships.status, "active"),
        // Same rule as `listMembersPage`: the spreadsheet is the member list.
        // STILL EXCLUDED HERE, unlike the member list and the count
        // (drizzle/0042). This file is an export of people's contact
        // details for mailing them; a row with a name, no address and no
        // person behind it is noise in it.
        eq(users.isBot, false),
      ),
    )
    .orderBy(sql`${memberships.joinedAt} ASC NULLS LAST`, asc(memberships.id));
  return rows as MembershipRow[];
}

/**
 * Ancestor-group admins who administer `groupId` by inheritance and hold no
 * membership row on it — the parent's, and since OSO-1375 the grandparent's
 * (D6). They are shown as virtual member entries at the top of the member
 * grid so the relationship is legible, each naming the NEAREST ancestor they
 * actively admin (`inheritedFrom`) when that ancestor is LISTED to the
 * viewer, else `null`.
 */
export async function listInheritedAdmins(
  ctx: DataContext,
  groupId: number,
): Promise<
  Array<{
    userId: number;
    name: string | null;
    avatarUploadId: number | null;
    nameVerified: boolean;
    inheritedFrom: { id: number; slug: string; name: string } | null;
  }>
> {
  // Inherited admins are people too — nothing for an anonymous viewer
  // (OSO-695), same as `listMembersPage` above.
  if (ctx.viewer.id == null) return [];
  const rows = (await ctx.tx.execute(sql`
    SELECT x.user_id AS "userId", x.name, x.avatar_upload_id AS "avatarUploadId",
           x.name_verified AS "nameVerified",
           CASE WHEN ${groupListed(sql`x.from_id`, ctx.viewer.id)} THEN x.from_id END AS "fromId",
           CASE WHEN ${groupListed(sql`x.from_id`, ctx.viewer.id)} THEN x.from_name END AS "fromName"
      FROM (
        SELECT DISTINCT ON (pm.user_id)
               pm.user_id, iu.name, iu.avatar_upload_id, iu.name_verified, anc.group_id AS from_id, ap.name AS from_name
          FROM app_group_ancestors(${groupId}) anc
          -- LEFT: groups_select (0136) hides a members-only ancestor the
          -- viewer is outside, and its admins still administer this group
          -- (D6). They stay listed; the CASE above leaves the ancestor unnamed.
          LEFT JOIN groups ap ON ap.id = anc.group_id
          JOIN memberships pm ON pm.group_id = anc.group_id
                             AND pm.status = 'active'
                             AND pm.role = 'admin'
          JOIN users iu ON iu.id = pm.user_id
         WHERE NOT EXISTS (
           SELECT 1 FROM memberships own
            WHERE own.group_id = ${groupId} AND own.user_id = pm.user_id)
         ORDER BY pm.user_id, anc.distance
      ) x
     ORDER BY x.name ASC NULLS LAST, x.user_id
  `)) as unknown as Array<{
    userId: number | string;
    name: string | null;
    avatarUploadId: number | string | null;
    nameVerified: boolean;
    fromId: number | string | null;
    fromName: string | null;
  }>;
  return rows.map((r) => ({
    userId: Number(r.userId),
    name: r.name,
    avatarUploadId: r.avatarUploadId == null ? null : Number(r.avatarUploadId),
    nameVerified: Boolean(r.nameVerified),
    inheritedFrom:
      r.fromId == null || r.fromName == null
        ? null
        : { id: Number(r.fromId), slug: String(r.fromId), name: r.fromName },
  }));
}

/**
 * Create a membership and RETURN ITS ID.
 *
 * It used to return `void`, so `PUT /groups/{ref}/membership` — which answers
 * `201` with the created Membership — had to read the row back with a second
 * `findMembership`. The id is enough to do that once, from the identity the
 * insert itself produced, and it is what lets a caller tell "I created this"
 * from "it was already there".
 */
export async function insertMembership(
  ctx: DataContext,
  input: {
    groupId: number;
    userId: number;
    status: MemberStatus;
    role: MemberRole;
    joinedAt: Date | null;
    applicationAnswers: Record<string, string> | null;
    /** OSO-785: the event whose sign-up made this row. */
    viaEventId?: number | null;
  },
): Promise<number> {
  // OSO-1577: the backstop under the join button and an event's "bliv medlem".
  if (input.status === "active" || input.status === "pending") await refuseHeldBack(ctx, input.userId);
  const rows = await ctx.tx
    .insert(memberships)
    .values(input)
    .returning({ id: memberships.id });
  const id = rows[0]?.id;
  if (id == null) throw new Error("membership insert returned no row");
  return id;
}

export interface MembershipPatch {
  status?: MemberStatus;
  role?: MemberRole;
  joinedAt?: Date | null;
  bannedUntil?: Date | null;
  banReason?: string | null;
  suspendedUntil?: Date | null;
  suspensionReason?: string | null;
  applicationAnswers?: Record<string, string> | null;
  isFavourite?: boolean;
  hiddenFromFeed?: boolean;
  notifyOnFlags?: boolean;
  lastVisitedAt?: Date;
  welcomeDismissedAt?: Date;
}

/**
 * Apply a patch. **Returns false when the write LANDED ON NO ROW**, which is
 * what an RLS refusal looks like from up here.
 *
 * IT USED TO RETURN `void`, AND THAT WAS THE HOLE RULING O-20a CLOSED. Before
 * drizzle/0017 the `memberships_update` policy admitted only the row's owner,
 * a group ADMIN and platform staff — so a MODERATOR's ban updated zero rows
 * while `can.moderate` advertised it, and the route answered 200 with a stale
 * row read back through a second query. Nothing could notice, because there
 * was nothing to notice with. 0017 gives the moderator a real arm; this makes
 * a refusal visible either way, so a future narrowing of the policy surfaces
 * as a 403 rather than as a lie. `updateGroup` set the precedent.
 */
export async function updateMembership(
  ctx: DataContext,
  membershipId: number,
  patch: MembershipPatch,
): Promise<boolean> {
  const rows = await ctx.tx
    .update(memberships)
    .set(patch)
    .where(eq(memberships.id, membershipId))
    .returning({ id: memberships.id });
  return rows.length > 0;
}

/** Remove a membership. False when RLS refused, or the row was already gone. */
export async function deleteMembership(
  ctx: DataContext,
  membershipId: number,
): Promise<boolean> {
  const rows = await ctx.tx
    .delete(memberships)
    .where(eq(memberships.id, membershipId))
    .returning({ id: memberships.id });
  return rows.length > 0;
}

/**
 * How many ACTIVE ADMINS this group has — the G11 last-admin guard's input.
 *
 * The legacy guard called `listMembers(..., {perPage: 2})` and read `.total`,
 * which is a page query, a COUNT query and a join to `users` to answer "is
 * this number more than one". One count, one function, one caller each in
 * `PATCH /groups/{ref}/members/{userId}` and `DELETE /groups/{ref}/membership`.
 *
 * DIRECT rows only. An inherited parent admin does not stop the group's own
 * last admin from leaving it unadministrable — they can administer it, but
 * nothing in the group itself says so, and the guard's caller checks
 * `parentAdmin` separately for the actor's own case.
 */
export async function countActiveAdmins(
  ctx: DataContext,
  groupId: number,
): Promise<number> {
  const rows = await ctx.tx
    .select({ count: sql<number>`count(*)::int` })
    .from(memberships)
    .where(
      and(
        eq(memberships.groupId, groupId),
        eq(memberships.status, "active"),
        eq(memberships.role, "admin"),
      ),
    );
  return rows[0]?.count ?? 0;
}

/**
 * The viewer's OWN membership preferences, in ONE conditional statement.
 *
 * `setNotifyOnFlags` already did this for one column, and the reason is worth
 * repeating: `PUT /theta/groups/:id/favourite` read the membership, checked
 * `status === 'active'` in TypeScript and then updated by id — three round
 * trips with the row unlocked between them (quirk SG6/S4). The condition is
 * expressible in the WHERE clause, and then the row is either updated or it is
 * not, atomically.
 *
 * `status = 'active'` in the WHERE is the whole authorization: a PENDING
 * applicant, a BANNED member and an inherited parent admin with no row of
 * their own all get `null`, which the route answers 404. Scoped to
 * `(group, user)` rather than to a membership id, so the caller cannot pass
 * somebody else's.
 *
 * `null` = no active membership to touch. An empty patch is not a write and
 * returns the row unchanged — §1.6's argument one verb over: an empty PATCH is
 * not a save.
 */
export async function setMembershipPreferences(
  ctx: DataContext,
  groupId: number,
  userId: number,
  patch: {
    isFavourite?: boolean;
    hiddenFromFeed?: boolean;
    notifyOnFlags?: boolean;
    visitedNow?: boolean;
    welcomeDismissedNow?: boolean;
  },
): Promise<MembershipRow | null> {
  const set: MembershipPatch = {};
  if (patch.isFavourite !== undefined) set.isFavourite = patch.isFavourite;
  if (patch.hiddenFromFeed !== undefined) set.hiddenFromFeed = patch.hiddenFromFeed;
  if (patch.notifyOnFlags !== undefined) set.notifyOnFlags = patch.notifyOnFlags;
  if (patch.visitedNow) set.lastVisitedAt = new Date();
  /**
   * ONE WAY ONLY, and stamped rather than flagged. There is no route that
   * un-dismisses a greeting: it is closed once, by the member, and the
   * timestamp is what a support question ("did they ever see it?") is
   * answered from. `status = 'active'` in the WHERE below is the whole
   * authorization, the same as for the other three.
   */
  if (patch.welcomeDismissedNow) set.welcomeDismissedAt = new Date();

  if (Object.keys(set).length === 0) {
    const row = await findMembership(ctx, groupId, userId);
    return row && row.status === "active" ? row : null;
  }

  const updated = await ctx.tx
    .update(memberships)
    .set(set)
    .where(
      and(
        eq(memberships.groupId, groupId),
        eq(memberships.userId, userId),
        eq(memberships.status, "active"),
      ),
    )
    .returning({ id: memberships.id });

  if (updated.length === 0) return null;
  return findMembership(ctx, groupId, userId);
}

/**
 * The viewer's side-menu order (`?sort=personal`): the listed groups get
 * positions 1..n in that order, and every other membership of theirs loses
 * its position — it then follows the listed ones, by the fallback order.
 *
 * Scoped by `user_id` and `status = 'active'` in the WHERE, so an id for a
 * group the viewer is not an active member of is simply not written: the
 * order is theirs, and there is nothing else for it to touch. Positions may
 * skip a number where that happens; only their order is read.
 */
export async function setGroupOrder(
  ctx: DataContext,
  userId: number,
  groupIds: number[],
): Promise<void> {
  const list = sql`ARRAY[${sql.join(
    groupIds.map((id) => sql`${id}`),
    sql`, `,
  )}]::bigint[]`;
  await ctx.tx.execute(sql`
    UPDATE memberships SET menu_position = NULL
     WHERE user_id = ${userId}
       AND menu_position IS NOT NULL
       AND NOT (group_id = ANY(${list}))
  `);
  if (groupIds.length === 0) return;
  await ctx.tx.execute(sql`
    UPDATE memberships m SET menu_position = o.ord
      FROM unnest(${list}) WITH ORDINALITY AS o(group_id, ord)
     WHERE m.user_id = ${userId}
       AND m.group_id = o.group_id
       AND m.status = 'active'
  `);
}

/**
 * Flip a moderator's own "email me when something is flagged" switch, in ONE
 * statement (S4).
 *
 * `PUT /theta/groups/:id/moderation/notify` used to `findMembership`, check
 * `status === 'active'` in TypeScript, and then update by id — three round
 * trips with the row unlocked between them. Nothing catastrophic could come of
 * losing that race, but there was no reason to have it: the condition is
 * expressible in the WHERE clause, and then the row is either updated or it is
 * not, atomically.
 *
 * `null` = there was no active membership to flip, which the route answers
 * 404. Scoped to (group, user) rather than a membership id so the caller
 * cannot pass somebody else's.
 */
export async function setNotifyOnFlags(
  ctx: DataContext,
  groupId: number,
  userId: number,
  value: boolean,
): Promise<boolean | null> {
  const rows = await ctx.tx
    .update(memberships)
    .set({ notifyOnFlags: value })
    .where(
      and(
        eq(memberships.groupId, groupId),
        eq(memberships.userId, userId),
        eq(memberships.status, "active"),
      ),
    )
    .returning({ notifyOnFlags: memberships.notifyOnFlags });
  return rows[0]?.notifyOnFlags ?? null;
}

// /api/v1 — CURSOR-PAGED READS (spec §1.3 / D4)
//
// The functions above are the `/theta/*` surface's: offset/limit, sometimes a
// `total`. §1.3 gives v1 ONE pagination scheme with no exceptions and no
// `total`, so the v1 reads are their own functions rather than a flag on the
// old ones — the two disagree about ordering (a keyset needs a unique
// tiebreak; `ORDER BY name` has none), about counting, and about what a page
// boundary is. A shared function with a mode switch is how those
// disagreements become conditionals nobody can read.
//
// EVERY ONE OF THEM FETCHES `limit + 1` AND REPORTS `hasMore` FROM WHETHER IT
// GOT IT. Never a second COUNT.
//
// EVERY TIMESTAMP SORT KEY IS SELECTED `::text`. `timestamptz` stores
// microseconds and a JavaScript `Date` holds milliseconds, so a bound minted
// from a `Date` silently drops every row that shares a millisecond with the
// page boundary — see the long note in src/http/cursor.ts. `timestampKey`
// throws on a `Date` so this cannot regress quietly.

/** What every v1 pager here returns. */
export interface CursorPage<T> {
  rows: T[];
  hasMore: boolean;
  last: CursorPosition | null;
}

/** The wire's `favourite` never reaches here: the route serves it as `recommended`. */
const GROUP_LIST_SORTS = [
  "recent_activity",
  "largest",
  "newest",
  "recommended",
  "personal",
] as const;

export type GroupListSort = (typeof GROUP_LIST_SORTS)[number];

export interface GroupListFilters {
  /** `?public=true` ("Kun offentlige"): public privacy only, whether or not joining needs approval. */
  publicOnly?: boolean | undefined;
  /**
   * Substring of the group's name or description, or a place it is at
   * (`placeTokensMatching`).
   */
  q?: string | undefined;
  /**
   * `undefined` = any parent; `null` = TOP-LEVEL only (`?parent=none`); a
   * number = the sub-groups of that group.
   */
  parentId?: number | null | undefined;
  /** `?member=me`: only groups the viewer is an ACTIVE member of. */
  memberOnly?: boolean | undefined;
  /** `?member=invited`: only groups the viewer has an open invitation to (OSO-1505). */
  invitedOnly?: boolean | undefined;
  /** `?member=following`: only the public groups the viewer follows (OSO-1524). */
  followingOnly?: boolean | undefined;
  /** `?hasLocation=true`: only groups that can be put on the map. */
  hasLocation?: boolean | undefined;
  /** `?hasPoint=`: only groups with (`true`) or without (`false`) a pin. OSO-1342. */
  hasPoint?: boolean | undefined;
  /**
   * `?location=<token>`: only groups whose `baseLocation` is exactly this.
   *
   * THE DRILL-DOWN HALF OF THE LOCATION FACET. `GET /group-locations` answers
   * "which places have groups, and how many" and this answers "which groups
   * are at THIS place" — and the two are one predicate apart on purpose, so a
   * facet whose `groupCount` is 4 cannot be a listing that returns 3. The
   * correspondence is pinned in test/api-v1-groups.test.ts and it is the
   * shape of bug this port has already shipped once: a route counting content
   * a second route does not return for the same principal.
   */
  location?: string | undefined;
}

/**
 * WHAT `?q=` MATCHES — the header search's rules, so the two searches agree
 * on what a term finds (OSO-1117 / #729):
 *
 *  - the NAME: a word in it that starts with the term, and from three letters
 *    anywhere in it — the header's two tiers ("strik" finds "Strikkeklubben"
 *    and "Hyggestrik");
 *  - the DESCRIPTION: a word that starts with the term, as the header matches
 *    post text word by word;
 *  - the PLACE: a place whose name has a word starting with the term
 *    (`placeTokensMatching`) — so "a" is the places that begin with A, not
 *    every place with an A in it.
 *
 * EVERY WORD, OR THE WHOLE TERM. A term of several words also finds a group
 * where each word matches on its own, in any of the three: "hund aarhus" is
 * "Hundeluftere" placed in Aarhus, "strik københavn" a group in København
 * whose description talks of knitting. Matched as one piece only, those found
 * nothing. The whole term still matches as before, so a place's label
 * ("9000 Aalborg", "Aalborg Kommune") keeps finding its place.
 *
 * The ORDER is not by match, except under Anbefalet (`groupSearchTier`): the
 * other sorts keep the order the reader chose (Største / Nyeste).
 *
 * The term is escaped for both operators — `escapeLike` for `ILIKE`, and the
 * regex specials for `~*` — so "100%" and "a_b" mean what was typed. Both are
 * served by the trigram indexes on name and description (drizzle/0225).
 */
function groupSearchMatch(term: string): SQL {
  const whole = termMatch(term);
  const words = searchWords(term).map(termMatch).filter((m): m is SQL => m !== null);
  const every = words.length === 0 ? null : sql`(${sql.join(words, sql` AND `)})`;
  const matches = [whole, every].filter((m): m is SQL => m !== null);
  // Only separators ("." or "-"): nothing to match.
  if (matches.length === 0) return sql`false`;
  return sql`(${sql.join(matches, sql` OR `)})`;
}

/** One term (or one word of it) against name, description and place; null when it has nothing to match. */
function termMatch(term: string): SQL | null {
  const { nameWordStart, nameContains, wordStart } = searchTerms(term);
  const matches: SQL[] = [];
  if (nameContains) matches.push(nameContains);
  else if (nameWordStart) matches.push(nameWordStart);
  if (wordStart) matches.push(sql`${groups.description} ~* ${wordStart}`);
  const places = placeTokensMatching(term);
  if (places.length > 0) matches.push(sql`${inArray(groups.baseLocation, places)}`);
  return matches.length === 0 ? null : sql`(${sql.join(matches, sql` OR `)})`;
}

/**
 * The words of a term of more than one, each to be matched on its own; none
 * for a single word, which the whole term already is. A one-letter word
 * ("strik i københavn") would start a word in nearly every description, so it
 * is left out while longer words remain.
 */
function searchWords(term: string): string[] {
  // Split on spaces and trim punctuation off each word's edges, so
  // "strik, aarhus" is "strik" and "aarhus", not a word that needs its comma.
  // Punctuation inside a word stays: "Sjov_x" still means its underscore.
  const words = term
    .split(/\s+/)
    .map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter((w) => w !== "");
  if (words.length < 2) return [];
  const long = words.filter((w) => w.length >= 2);
  return long.length > 0 ? long : words;
}

/** The name predicates `groupSearchMatch` and `groupSearchTier` share. */
function searchTerms(term: string): { nameWordStart: SQL | null; nameContains: SQL | null; wordStart: string | null } {
  // A word starts with a letter or digit: "#strik" looks for words starting
  // "strik" — `\m` before a "#" could never match.
  const lead = term.replace(/^[^\p{L}\p{N}]+/u, "");
  const wordStart = lead === "" ? null : "\\m" + lead.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return {
    wordStart,
    nameWordStart: wordStart === null ? null : sql`${groups.name} ~* ${wordStart}`,
    nameContains: term.length >= 3 ? sql`${groups.name} ILIKE ${"%" + escapeLike(term) + "%"}` : null,
  };
}

/**
 * ANBEFALET'S MATCH TIER (OSO-1430), the header search's rule that what a group
 * is CALLED beats what it says: 2 = the name starts with the term (`ILIKE
 * 'term%'`, the header's prefix tier), 1 = a word in the name starts with it
 * or the name contains it, or every word of the term is in the name,
 * 0 = only the description or the place matched. The score orders within a
 * tier.
 */
function groupSearchTier(term: string): SQL<number> {
  const { nameWordStart, nameContains } = searchTerms(term);
  const arms: SQL[] = [sql`WHEN ${groups.name} ILIKE ${escapeLike(term) + "%"} THEN 2`];
  if (nameWordStart) arms.push(sql`WHEN ${nameWordStart} THEN 1`);
  if (nameContains) arms.push(sql`WHEN ${nameContains} THEN 1`);
  const inName = searchWords(term).map((w) => {
    const parts = searchTerms(w);
    return parts.nameContains ?? parts.nameWordStart;
  });
  if (inName.length > 0 && inName.every((m) => m !== null)) {
    arms.push(sql`WHEN ${sql.join(inName as SQL[], sql` AND `)} THEN 1`);
  }
  return sql<number>`(CASE ${sql.join(arms, sql` `)} ELSE 0 END)`;
}

/**
 * THE GROUP LISTING — four legacy endpoints, one collection (§2.14).
 *
 * `GET /theta/groups`, `/theta/my-groups`, `/theta/groups/:id/sub-groups` and
 * `/theta/groups/locations` are the same query with different filters, and
 * they had drifted into four orderings, three pagination schemes and two
 * different member counts. Here they are `?sort=`, `?parent=`, `?member=me`
 * and `?hasLocation=true` over one keyset.
 *
 * THE LISTED RULE (`groupListed`): a private group keeps a shell so it can be
 * found and applied to; a Skjult group is in no listing but its own members'.
 *
 * THE TWO HARD KEYSETS, and why they are expressible at all:
 *
 *  - `recent_activity` sorts PUBLIC FIRST, then by the most recent post. The
 *    leading boolean rides `CursorPosition.unpinned` — the slot the pinned-post
 *    feed already uses for exactly this shape — and the activity timestamp is
 *    `COALESCE(max(bumped_at), '-infinity')` so a group with no posts has a
 *    real key instead of a NULL the keyset cannot compare.
 *  - `recommended` (Anbefalet, OSO-1430) is the viewer's own groups LAST, then
 *    the search's match tier, then a score — see `recommendedPage`.
 *  - `largest` keys on the LIVE active-membership count — the SAME number the
 *    label shows, which is what the legacy `?sort=largest` did not do. It read
 *    `GREATEST(live, imported)` until OSO-401; there is no imported figure in
 *    any count now, so quirk G1 is settled rather than reconciled.
 *
 * The tiebreak is `id DESC` on every sort, replacing the legacy `name ASC`:
 * names are not unique, so a page boundary on one silently repeats or drops
 * rows.
 */
export async function listGroupsPage(
  ctx: DataContext,
  input: {
    sort: GroupListSort;
    limit: number;
    after: CursorPosition | null;
    filters: GroupListFilters;
    /** `recommended` only: the viewer's profile area and the areas around it (`viewerAreasOf`). */
    viewerAreas?: ViewerAreas;
  },
): Promise<CursorPage<GroupRow>> {
  const viewerId = ctx.viewer.id;
  const { filters } = input;

  const conditions = [isNull(groups.deletedAt), groupListed(groups.id, viewerId)];
  if (filters.q && filters.q.trim() !== "") {
    conditions.push(groupSearchMatch(filters.q.trim()));
  }
  if (filters.parentId !== undefined) {
    conditions.push(
      filters.parentId === null
        ? isNull(groups.parentId)
        : eq(groups.parentId, filters.parentId),
    );
  }
  if (filters.hasLocation !== undefined) {
    conditions.push(
      filters.hasLocation
        ? sql`${groups.baseLocation} IS NOT NULL AND ${groups.baseLocation} <> ''`
        : sql`(${groups.baseLocation} IS NULL OR ${groups.baseLocation} = '')`,
    );
  }
  if (filters.hasPoint !== undefined) conditions.push(pinCondition(filters.hasPoint));
  /**
   * `?location=` is EXACT and shares `NULLIF(base_location, '')` with the
   * facet query below, so the empty string is "no location" in both places
   * rather than a location whose token happens to be empty.
   */
  if (filters.location !== undefined) {
    conditions.push(eq(groups.baseLocation, filters.location));
  }
  if (filters.memberOnly) {
    // An ACTIVE membership row, not an effective one: "my groups" is the
    // sidebar, and an inherited parent admin has not joined the sub-group.
    if (viewerId == null) {
      return { rows: [], hasMore: false, last: null };
    }
    conditions.push(activeMembership(groups.id, viewerId));
    conditions.push(eq(memberships.status, "active"));
  }
  if (filters.invitedOnly) {
    // Listed groups only: a Skjult group's invitation (and a members-only
    // sub-group's, to somebody outside its parent) opens by its e-mail link
    // alone, since the group page is not theirs to join from.
    if (viewerId == null) return { rows: [], hasMore: false, last: null };
    conditions.push(liveInvitation());
  }
  if (filters.followingOnly) {
    if (viewerId == null) return { rows: [], hasMore: false, last: null };
    conditions.push(liveFollowSql(sql`${groups}`, viewerId));
  }
  if (filters.publicOnly) conditions.push(publicOnlyCondition());

  if (input.sort === "recommended") {
    return recommendedPage(ctx, conditions, {
      limit: input.limit,
      after: input.after,
      q: filters.q?.trim() || undefined,
      viewerAreas: input.viewerAreas ?? NO_VIEWER_AREAS,
    });
  }

  /**
   * The activity key, `-infinity` for a group nobody has posted in. NOT
   * `NULLS LAST` plus a NULL in the cursor: `packKey` renders a null component
   * as an empty string and the bound would then compare as text, which is how
   * a keyset silently returns the whole table again.
   *
   * The subquery carries the content rule (and the posts RLS policy), so a group whose content
   * the viewer cannot read contributes no timestamp and sorts last (quirk G2 —
   * the plugin read `topics` unfiltered, so a stranger's ordering was moved by
   * the posting rate of groups they cannot see).
   *
   * `hidden_at IS NULL` IS WHY THIS USES AN INDEX AT ALL — OSO-465
   * `posts_group_feed_idx` is `(group_id, bumped_at DESC)` over exactly
   * `deleted_at IS NULL AND parent_id IS NULL AND hidden_at IS NULL`. A partial
   * index is only usable when the query's own predicate IMPLIES the index's, so
   * this subquery — written without the third clause — could not use it and
   * bitmap-scanned every post in the group to take a `max()` instead. Measured
   * on a 60-group / 100k-root-post corpus: **188 ms without the clause, 1.0 ms
   * with it**, the aggregate collapsing to a backward index scan under a
   * `LIMIT 1`. One missing predicate, three orders of magnitude.
   *
   * So do not drop it as "an extra filter". It is a filter AND the whole reason
   * there is an access path, and the index it matches is not this file's to
   * keep in step — `db/schema/posts.ts` is. If that index's predicate ever
   * changes, this one changes with it.
   *
   * IT IS ALSO THE CONSISTENT ANSWER, not only the fast one. The `unread_count`
   * subquery a few lines up in the same SELECT already excludes hidden posts,
   * and so does the group feed the reader lands on. Without this clause a post
   * a moderator hid could still float its group to the top of the directory on
   * activity nobody is allowed to read — the same shape as the G2 divergence
   * above, one table down.
   *
   * A POST WAITING ON ITS TRANSCODE IS NOT ACTIVITY EITHER (OSO-490), and that
   * is the same argument a third time: the group would climb a reader's
   * directory on a row that is not on its feed for them, and it would climb
   * AGAIN when the video landed, because `publishPost` moves `bumped_at` to
   * the publish instant. `publishedSql` admits the author's own row, which is
   * right — their directory and their feed then agree about it.
   */
  const activityKey = sql<string>`COALESCE(
    (SELECT max(p.bumped_at) FROM posts p
      WHERE p.group_id = ${groups.id}
        AND p.deleted_at IS NULL
        AND p.parent_id IS NULL
        AND p.hidden_at IS NULL
        AND ${postContainerVisible(sql`p.container_type`, sql`p.container_id`, ctx.viewer.id)}
        AND ${publishedSql("p", ctx.viewer.id)}
        -- OSO-931: RLS admits a private group's PUBLIC post to anybody, and
        -- its bumped_at moves with every members-only comment. The content
        -- rule, stated here rather than left to the policy. It names only the
        -- outer row, so it is a one-time filter, not a per-post probe.
        AND ${groupVisible(groups.id, ctx.viewer.id)}),
    '-infinity'::timestamptz
  )`;
  const isPublic = sql<boolean>`(${groups.privacyLevel} = 'public_group')`;
  const sizeKey = sql<string>`${memberCountExpr(groups.id)}`;
  const favouriteKey = sql<boolean>`COALESCE(
    ${memberships.status} = 'active' AND ${memberships.isFavourite}, false
  )`;
  const joinedMillis = sql`COALESCE(
    floor(extract(epoch FROM COALESCE(${memberships.joinedAt}, ${memberships.createdAt})) * 1000),
    0
  )::bigint`;

  /**
   * Each sort declares: the leading FLAG (which ascends while everything after
   * it descends, hence the separate cursor slot), the key expression, the text
   * rendering of that key, the ORDER BY, and the keyset predicate for a page
   * after the first.
   *
   * The predicate is written out per sort rather than as one row-value
   * comparison because the leading flag breaks the row-value form: `(flag, key,
   * id)` would need the flag to descend with the rest, and it does not.
   */
  /**
   * `personal` is the viewer's OWN ORDER of their groups — the side menu's.
   * It never moves by itself: the order is the one the member saved
   * (`menu_position`, 1 = top), and a group without a position — every group
   * before the member first reorders, and any group joined since — follows,
   * favourites first (the old way to put a group on top, so nobody's top
   * groups drop on the day this ships), then in the order they were joined.
   *
   * ONE BIGINT, DESCENDING, so it rides the same keyset as `largest`. The
   * three bands sit 2e15 apart and a band's rank is subtracted from its top,
   * so a lower position / an earlier join is a larger key. Epoch milliseconds
   * are ~1.8e12, positions far less; nothing crosses a band.
   */
  const personalKey = sql<string>`(CASE
    WHEN ${memberships.menuPosition} IS NOT NULL
      THEN 6000000000000000 - ${memberships.menuPosition}
    WHEN ${favouriteKey}
      THEN 4000000000000000 - ${joinedMillis}
    ELSE 2000000000000000 - ${joinedMillis}
  END)::bigint`;

  const leading = input.sort === "recent_activity" ? sql<boolean>`NOT ${isPublic}` : null;

  const keyExpr =
    input.sort === "largest"
      ? sizeKey
      : input.sort === "personal"
        ? personalKey
        : input.sort === "newest"
        ? sql<string>`${groups.createdAt}`
        : activityKey;

  const keyText =
    input.sort === "largest"
      ? sql<string>`${sizeKey}::text`
      : input.sort === "personal"
        ? sql<string>`${personalKey}::text`
        : input.sort === "newest"
        ? sql<string>`${groups.createdAt}::text`
        : sql<string>`${activityKey}::text`;

  /**
   * THE INVARIANT THIS TERNARY LEANS ON: every non-`largest` sort's cursor key
   * parses as a timestamptz (`createdAt`, the activity key, `-infinity`). A
   * future TEXT-keyed sort needs its own cast arm here AND its own
   * `key:<version>` part in the route's fingerprint — otherwise page 2 is a
   * Postgres cast error surfacing as a 500. (`recommended` keys on a packed
   * (tier, score) and pages in `recommendedPage`, not here.)
   */
  const keyCast =
    input.sort === "largest" || input.sort === "personal" ? sql`::bigint` : sql`::timestamptz`;

  // Every key DESCENDS (newest / biggest / most recently posted-in first), and
  // the `id` tiebreak follows the key's direction so the keyset is one
  // consistent comparison.
  const order: SQL[] = [];
  if (leading) order.push(sql`${leading} ASC`);
  order.push(sql`${keyExpr} DESC`);
  order.push(sql`${groups.id} DESC`);

  if (input.after) {
    const bound = sql`${input.after.key}${keyCast}`;
    const tail = sql`(${keyExpr}, ${groups.id}) < (${bound}, ${input.after.id})`;
    if (leading) {
      // Still inside the leading flag's block, or past it entirely. `unpinned`
      // ascends, so "past it" is `flag > flag_of_last_row`.
      //
      // THE OUTER PARENTHESES ARE LOAD-BEARING: `and()` joins its conditions
      // without wrapping each, so a bare `… OR …` here bound looser than every
      // other condition, and page two of `recent_activity` admitted every
      // non-public group past the cursor whatever the filters — Skjult groups
      // a stranger may not see and deleted groups included (OSO-1431, found
      // while building OSO-1430).
      conditions.push(
        sql`(((${leading}) = ${input.after.unpinned} AND ${tail})
            OR (${leading}) > ${input.after.unpinned})`,
      );
    } else {
      conditions.push(tail);
    }
  }

  const rows = (await ctx.tx
    .select({ ...columnsFor(ctx), cursorKey: keyText, cursorFlag: leading ?? sql<boolean>`true` })
    .from(groups)
    .leftJoin(memberships, viewerMembershipCondition(ctx))
    .where(and(...conditions))
    .orderBy(...order)
    .limit(input.limit + 1)) as Array<
    GroupRow & { cursorKey: string; cursorFlag: boolean }
  >;

  const hasMore = rows.length > input.limit;
  const page = hasMore ? rows.slice(0, input.limit) : rows;
  const tail = page.at(-1);

  return {
    rows: page as GroupRow[],
    hasMore,
    last: tail
      ? { unpinned: tail.cursorFlag, key: timestampKey(tail.cursorKey), id: tail.id }
      : null,
  };
}

/** "Kun offentlige": public privacy, whether or not joining needs approval — the cards' "Offentlig". */
function publicOnlyCondition(): SQL {
  return sql`${groups.privacyLevel} = 'public_group'`;
}

const NO_VIEWER_AREAS: ViewerAreas = { postnummer: [], kommune: [], region: [] };

/** A `GROUP_RANK` weight as a SQL literal: a constant of ours, never caller input. */
function weight(n: number): SQL {
  if (!Number.isFinite(n)) throw new Error(`group rank: weight ${n} is not a number`);
  // nosemgrep: theta-drizzle-sql-raw-dynamic -- a GROUP_RANK constant, checked finite on the line above; String() of a finite number has no quote or space
  return sql.raw(String(n));
}

const textArray = (tokens: string[]) =>
  sql`ARRAY[${sql.join(
    tokens.map((t) => sql`${t}`),
    sql`, `,
  )}]::text[]`;

const rankMine = alias(memberships, "rank_mine");
const rankCo = alias(memberships, "rank_co");
const rankKnown = alias(memberships, "rank_known");

/**
 * `sort=recommended` — "ANBEFALET" (OSO-1430,
 * theta-internal/plans/superpowers/specs/2026-11-05-group-ranking.md).
 *
 * THE KEY IS (own group, match tier, score, id):
 *
 *  - OWN GROUP LEADS, ASCENDING: the viewer's active memberships come after
 *    everything else. Still listed, so the list is complete and searchable,
 *    but discovery shows what is new to you.
 *  - THE MATCH TIER (`groupSearchTier`) with `?q=`, the constant 0 without.
 *  - THE SCORE: the stored global score (`group_ranks`, hourly; 0 for a group
 *    without a row yet) times the subgroup multiplier, plus the nearness
 *    bonus and the people-you-know term, `numeric` rounded to six places so
 *    its text is an exact keyset bound.
 *
 * All three after the flag DESCEND, so the keyset is one row comparison. The
 * cursor carries the whole key, as every other sort's does, so page two pages
 * from where page one ended even if that group was deleted or joined since —
 * but the SCORE is sealed (`sealKeyPart`): a readable score would be a private
 * group's exact activity, solvable from its global score. The own flag (the
 * viewer's own data) rides `unpinned`, and the tier (how a name the viewer
 * can see matched) travels in clear.
 *
 * PEOPLE YOU KNOW is a CTE built once per request: the people who share with
 * the viewer an active membership of a group with fewer than
 * `knownGroupMaxMembers` members, then how many of them are active in each
 * group. It is applied to PUBLIC groups only — a private group rising for a
 * viewer who knows one of its members would hint at that membership — and it
 * reads `memberships` as the viewer, so RLS admits only the rosters the viewer
 * may see anyway. Signed out it is empty, there is no profile area, and the
 * subgroup multiplier always applies: the global score as the spec's
 * examples state it.
 */
async function recommendedPage(
  ctx: DataContext,
  conditions: SQL[],
  input: { limit: number; after: CursorPosition | null; q: string | undefined; viewerAreas: ViewerAreas },
): Promise<CursorPage<GroupRow>> {
  const viewerId = ctx.viewer.id;
  const W = GROUP_RANK;

  const knownPeople = ctx.tx
    .selectDistinct({ userId: rankCo.userId })
    .from(rankMine)
    .innerJoin(rankCo, and(eq(rankCo.groupId, rankMine.groupId), eq(rankCo.status, "active")))
    .innerJoin(users, and(eq(users.id, rankCo.userId), eq(users.isBot, false)))
    .where(
      // Off: nobody is known, and the term below adds 0 (THETA_PEOPLE_YOU_KNOW).
      viewerId == null || !config().THETA_PEOPLE_YOU_KNOW
        ? sql`false`
        : and(
            eq(rankMine.userId, viewerId),
            eq(rankMine.status, "active"),
            ne(rankCo.userId, viewerId),
            sql`EXISTS (SELECT 1 FROM groups sg WHERE sg.id = ${rankMine.groupId} AND sg.deleted_at IS NULL)`,
            sql`${memberCountExpr(rankMine.groupId)} < ${weight(W.knownGroupMaxMembers)}`,
          ),
    );
  const knownCounts = ctx.tx.$with("known_counts").as(
    ctx.tx
      .select({ groupId: rankKnown.groupId, k: sql<number>`count(*)::int`.as("k") })
      .from(rankKnown)
      .where(and(eq(rankKnown.status, "active"), inArray(rankKnown.userId, knownPeople)))
      .groupBy(rankKnown.groupId),
  );

  // OSO-1452 (D11): an EFFECTIVE member of the direct parent (an ancestor's
  // admin counts), the same rule that lets them see a members-only sub-group.
  const inParent = viewerId == null ? sql`false` : effectiveMembership(groups.parentId, viewerId);
  const subgroup = sql`(CASE WHEN ${groups.parentId} IS NOT NULL AND NOT ${inParent}
    THEN ${weight(W.subgroupMultiplier)} ELSE 1 END)`;

  // The smallest area the group shares with the viewer's profile area wins.
  const va = input.viewerAreas;
  const nearArms = (
    [
      [va.postnummer, W.nearPostnummer],
      [va.kommune, W.nearKommune],
      [va.region, W.nearRegion],
    ] as const
  )
    .filter(([tokens]) => tokens.length > 0)
    .map(([tokens, bonus]) => sql`WHEN ${groupRanks.areas} && ${textArray([...tokens])} THEN ${weight(bonus)}`);
  const near = nearArms.length === 0 ? sql`0` : sql`(CASE ${sql.join(nearArms, sql` `)} ELSE 0 END)`;

  const known = sql`(CASE WHEN ${groups.privacyLevel} = 'public_group' AND ${knownCounts.k} IS NOT NULL
    THEN ${weight(W.peopleYouKnowWeight)} * ln(1 + ${knownCounts.k}) / ln(2) ELSE 0 END)`;

  const score = sql<string>`round((
    COALESCE(${groupRanks.globalScore}, 0)::float8 * ${subgroup} + ${near} + ${known}
  )::numeric, 6)`;
  // `0::int`, not `0`: a bare integer in ORDER BY is a column position.
  const tier = input.q ? groupSearchTier(input.q) : sql<number>`0::int`;
  const own = sql<boolean>`COALESCE(${memberships.status} = 'active', false)`;

  if (input.after) {
    // Signed by us, so the tier is ours; the score opens or is a cursorMismatch.
    const [boundTier = "0", sealedScore = ""] = unpackKey(input.after.key, 2);
    const boundScore = openKeyPart(sealedScore);
    const tail = sql`(${tier}, ${score}, ${groups.id}) < (${boundTier}::int, ${boundScore}::numeric, ${input.after.id})`;
    // Wrapped whole: `and()` does not parenthesise its conditions (see `listGroupsPage`).
    conditions.push(sql`(((${own}) = ${input.after.unpinned} AND ${tail}) OR (${own}) > ${input.after.unpinned})`);
  }

  const rows = (await ctx.tx
    .with(knownCounts)
    .select({
      ...columnsFor(ctx),
      rankOwn: own,
      rankTier: sql<number>`${tier}::int`,
      rankScore: sql<string>`${score}::text`,
    })
    .from(groups)
    .leftJoin(memberships, viewerMembershipCondition(ctx))
    .leftJoin(groupRanks, eq(groupRanks.groupId, groups.id))
    .leftJoin(knownCounts, eq(knownCounts.groupId, groups.id))
    .where(and(...conditions))
    .orderBy(sql`${own} ASC`, sql`${tier} DESC`, sql`${score} DESC`, desc(groups.id))
    .limit(input.limit + 1)) as Array<GroupRow & { rankOwn: boolean; rankTier: number; rankScore: string }>;

  const hasMore = rows.length > input.limit;
  const page = hasMore ? rows.slice(0, input.limit) : rows;
  const tail = page.at(-1);
  return {
    rows: page as GroupRow[],
    hasMore,
    last: tail
      ? { unpinned: tail.rankOwn, key: packKey([tail.rankTier, sealKeyPart(tail.rankScore)]), id: tail.id }
      : null,
  };
}

/**
 * THE HOURLY RECOMPUTE of `group_ranks` (OSO-1430) — the `theta.group-rank`
 * job, on the system connection: every live group's counts in ONE statement,
 * so the table is a single consistent read, and the rows of groups deleted
 * since in a second. The areas need `areasAt` (TypeScript), so they are worked
 * out here first and handed to the statement as JSON; one `groupAreas` per
 * group is a few thousand point-in-polygon tests, not per-request work.
 *
 * WHAT COUNTS, and why:
 *  - members: active memberships of people (bots excluded) — the
 *    `app_group_member_count` number every label shows;
 *  - activePeople: DISTINCT people who posted or commented in the window,
 *    on posts that are live, not hidden and published, under a root that is
 *    too, and not a parent's broadcast — not a post count, so one person
 *    posting a lot does not climb;
 *  - joins: active memberships whose join (or, unstamped, creation) falls in
 *    the window;
 *  - lastPostAt: the newest such post or comment in the last `dormantDays`,
 *    NULL when there is none — and then the group is dormant.
 *
 * A private group counts like a public one: the spec's "no downrank for
 * private groups" (a lively private group is as worth finding). The score is
 * an order, never shown, recomputed hourly.
 */
export async function recomputeGroupRanks(ctx: DataContext, now: Date = new Date()): Promise<number> {
  const W = GROUP_RANK;
  const live = await ctx.tx
    .select({ id: groups.id, baseLocation: groups.baseLocation, lat: groups.locationLat, lng: groups.locationLng })
    .from(groups)
    .where(isNull(groups.deletedAt));
  const areas = live.map((g) => ({
    id: g.id,
    areas: groupAreas(g.baseLocation || null, g.lat != null && g.lng != null ? { lat: g.lat, lng: g.lng } : null),
  }));
  const at = now.toISOString();
  const windowStart = sql`${at}::timestamptz - make_interval(days => ${weight(W.windowDays)})`;
  const dormantStart = sql`${at}::timestamptz - make_interval(days => ${weight(W.dormantDays)})`;
  const log2 = (x: SQL) => sql`(ln(1 + ${x}) / ln(2))`;

  const written = await ctx.tx.execute<{ group_id: string }>(sql`
    WITH live AS (
      -- Joined back to groups: a group deleted since the read above is
      -- skipped, not a foreign-key error that fails the whole run.
      SELECT x.id, x.areas
        FROM jsonb_to_recordset(${JSON.stringify(areas)}::jsonb) AS x(id bigint, areas text[])
        JOIN groups g ON g.id = x.id AND g.deleted_at IS NULL
    ), m AS (
      SELECT m.group_id,
             count(*)::int AS members,
             (count(*) FILTER (WHERE COALESCE(m.joined_at, m.created_at) >= ${windowStart}))::int AS joins
        FROM memberships m
        JOIN users u ON u.id = m.user_id AND NOT u.is_bot
       WHERE m.status = 'active'
       GROUP BY m.group_id
    ), p AS (
      SELECT p.group_id,
             (count(DISTINCT p.author_id) FILTER (WHERE p.created_at >= ${windowStart}))::int AS active_people,
             max(p.created_at) AS last_post_at
        FROM posts p
        JOIN users u ON u.id = p.author_id AND NOT u.is_bot
       WHERE p.group_id IS NOT NULL
         -- Only the dormancy window: nothing older changes the score, and the
         -- aggregate (and the thread walks below) covers 90 days of posts. NO
         -- index leads with created_at, so the scan still reads the whole
         -- posts table to filter it — fine hourly at this size; an index is
         -- the answer if it ever is not.
         AND p.created_at >= ${dormantStart}
         AND p.deleted_at IS NULL
         AND p.hidden_at IS NULL
         AND p.published_at IS NOT NULL
         -- A parent's broadcast into its subgroups is the parent's activity,
         -- not the subgroup's own.
         AND p.broadcast_id IS NULL
         -- A comment counts while its thread's ROOT is live and shown, however
         -- deep it sits. A deleted comment in between does not matter: readers
         -- still see the replies under its tombstone (OSO-1048).
         AND (p.parent_id IS NULL OR EXISTS (
               SELECT 1 FROM posts rt
                WHERE rt.id = ${rootPostIdSql(sql`p.id`)}
                  AND rt.deleted_at IS NULL AND rt.hidden_at IS NULL))
       GROUP BY p.group_id
    ), counted AS (
      SELECT live.id, live.areas,
             COALESCE(m.members, 0) AS members,
             COALESCE(m.joins, 0) AS joins,
             COALESCE(p.active_people, 0) AS active_people,
             p.last_post_at
        FROM live
        LEFT JOIN m ON m.group_id = live.id
        LEFT JOIN p ON p.group_id = live.id
    )
    INSERT INTO group_ranks (group_id, members, active_people, joins, last_post_at, areas, global_score, computed_at)
    SELECT id, members, active_people, joins, last_post_at, areas,
           round(((
               ${weight(W.sizeWeight)} * ${log2(sql`members`)}
             + ${weight(W.activePeopleWeight)} * ${log2(sql`active_people`)}
             + ${weight(W.joinsWeight)} * ${log2(sql`joins`)}
           ) * CASE WHEN last_post_at IS NULL
                    THEN ${weight(W.dormantMultiplier)} ELSE 1 END)::numeric, 6),
           ${at}::timestamptz
      FROM counted
    ON CONFLICT (group_id) DO UPDATE SET
      members = excluded.members,
      active_people = excluded.active_people,
      joins = excluded.joins,
      last_post_at = excluded.last_post_at,
      areas = excluded.areas,
      global_score = excluded.global_score,
      computed_at = excluded.computed_at
    RETURNING group_id
  `);
  await ctx.tx.execute(sql`
    DELETE FROM group_ranks r
     WHERE NOT EXISTS (SELECT 1 FROM groups g WHERE g.id = r.group_id AND g.deleted_at IS NULL)
  `);
  return (written as unknown as unknown[]).length;
}

/**
 * The location facet — what `GET /theta/groups/locations` actually carried.
 *
 * §2.14 retires the legacy route as "filters on `/groups`", and `?hasLocation=`
 * is not that. The legacy route answered
 * `{groups: [...], meta: {shown, total_located, total_groups, without_location}}`
 * — up to 30,000 unpaginated group rows (its own safety cap) plus four counts —
 * and `next-app/components/GroupExploreMap.tsx` reads BOTH halves: the rows
 * become markers and `meta.without_location` becomes the caption. A boolean
 * filter over a cursor-paged collection carries neither at country scale: 30k
 * markers is 300 pages at the maximum `limit`.
 *
 * So the v1 shape is the AGGREGATE, not the row dump: one row per distinct
 * `base_location`, with the number of groups there and the number of members
 * across them. The location vocabulary is CLOSED and small — 1,194 tokens in
 * the vendored DAWA dataset (`next-app/lib/data/locations.json`, which §5 of
 * the spec explicitly does NOT delete) — so the facet is bounded by the
 * dataset rather than by the group count, and the whole map is a page or two.
 * Clicking a marker is `GET /groups?location=<token>`, which is the same
 * `Group` rows the rest of the surface already serves.
 *
 * "No location" is a facet, not a `meta` field.
 * `without_location` was the only one of the legacy `meta` counts with a
 * reader, and it is a fact about the DOMAIN, not about the response — §1.1 is
 * explicit that a count which is product-visible is a domain field and §1.3
 * forbids a `total` on the page. It is therefore the row whose `location` is
 * `null`: the collection PARTITIONS the visible groups by place, and "no place
 * declared" is one of the parts. The leading sort flag (`location IS NOT NULL`,
 * ascending — the same cursor slot the pinned-post feed uses) puts it first, so
 * it is always on page one and a client never has to page to find it.
 *
 * The other three legacy counts (`shown`, `total_located`, `total_groups`) had
 * no reader outside the payload itself and are dropped, on §2.14's own terms.
 *
 * THE PREDICATE IS `groupListed`, WHICH IS WHY THERE IS NO `meta.scope`
 * §1.9's second carve-out labels an aggregate that counts content the viewer
 * may not read. This one does not: it is the SAME `groupListed` predicate
 * `listGroupsPage` runs, so `groupCount` at a token is exactly the number of
 * rows `GET /groups?location=<token>` returns to the same caller — a Skjult
 * group is in neither, a private group's shell is in both. Declaring
 * `administrative` here would be a false statement about the number, and
 * leaving the predicate out would make the facet an enumeration oracle for
 * Skjult groups: a caller could watch a count go from 3 to 4 and learn a
 * Skjult group exists somewhere they were not given the link to. Both halves
 * are pinned in test/api-v1-groups.test.ts. Since OSO-932 this predicate is
 * the ONLY layer: the `groups` RLS policy admits every live group (a Skjult
 * group's page opens by link), so the listed rule lives in the app alone.
 *
 * `memberCount` IS GONE, ON §2.14's OWN TERMS, AND IT WAS THE WHOLE COST
 * The facet used to carry `SUM(GREATEST(app_group_member_count(id),
 * fb_member_count))`. Measured against theta_port (47,514 groups, 589 facet
 * rows), warm: 800 ms with it, 305 ms without — 500 ms of one PUBLIC,
 * unauthenticated request spent on 47k SECURITY DEFINER calls.
 *
 * And it had NO READER. `GroupExploreMapInner` draws the map from the legacy
 * `/theta/groups/locations` shape (`next-app/lib/api/groups.ts`), and the
 * hover card takes `memberCount` from the drill-down (`GET /groups?location=`)
 * where it is a per-group column that already exists. §2.14's "no reader
 * outside tests" rule retired three legacy meta counts for exactly this; it
 * applies to a newly invented one too, and the answer to an expensive field
 * nobody reads is to delete it rather than to optimise it.
 *
 * What remains is a full aggregate no index can help — `groupListed` is an OR
 * of two EXISTS, so the predicate is not sargable, and every row must be
 * grouped before LIMIT applies — so it is CACHED, per viewer and scope, with
 * a stated TTL. See src/modules/groups/location-facet-cache.ts.
 */
export interface GroupLocationFacetRow {
  /** The DAWA token (`kommune:0101`), or `null` for "no location declared". */
  location: string | null;
  groupCount: number;
  /** The place's only group, when it has exactly one. */
  soleGroup: { id: number; name: string; coverImageId: number | null } | null;
}

export async function listGroupLocationFacetsPage(
  ctx: DataContext,
  input: {
    limit: number;
    after: CursorPosition | null;
    /** `undefined` = every parent; `null` = top-level only; a number = its children. */
    parentId?: number | null | undefined;
    /** `/groups`' search: only the places of the groups it finds. */
    q?: string | undefined;
    /** Only the groups with / without a pin (OSO-1342); the map's markers vs its area-only counts. */
    hasPoint?: boolean | undefined;
    /** "Kun offentlige" (OSO-1430). */
    publicOnly?: boolean | undefined;
  },
): Promise<CursorPage<GroupLocationFacetRow>> {
  /**
   * THE WHOLE FACET IS READ ONCE AND PAGED IN MEMORY.
   *
   * The aggregate cannot be limited: every group has to be grouped before
   * `LIMIT` applies, so a `HAVING` keyset bought nothing at the database and
   * cost one 305 ms full aggregate PER PAGE — 589 facet rows is six pages at
   * `limit=100`, which is what made "draw one map" ~2 s of database work
   * against theta_port even after the expensive column went. Reading the whole
   * partition once and slicing it here is one query for the whole map, and it
   * is what makes the cache below worth having.
   */
  const all = await allGroupLocationFacets(ctx, input.parentId, input.q?.trim() || undefined, {
    hasPoint: input.hasPoint,
    publicOnly: input.publicOnly,
  });
  const from = input.after === null ? 0 : indexAfter(all, input.after);
  const window = all.slice(from, from + input.limit + 1);

  const hasMore = window.length > input.limit;
  const page = hasMore ? window.slice(0, input.limit) : window;
  const tail = page.at(-1);

  return {
    rows: page,
    hasMore,
    last: tail
      ? { unpinned: tail.location !== null, key: tail.location ?? "", id: 1 }
      : null,
  };
}

/**
 * THE KEYSET, APPLIED TO THE ARRAY — one comparison, written once.
 *
 * The sort key is the grouped expression itself, so it is UNIQUE by
 * construction: two rows cannot share a location, because sharing one is what
 * made them one row. `CursorPosition.id` is therefore unused on the way back
 * in and carries the constant 1 on the way out, which is the smallest value
 * `decodeCursor`'s blob schema accepts. It is not a row id and nothing may
 * read it as one.
 *
 * The rows are already in the SQL's order — `(location IS NOT NULL) ASC,
 * location ASC` — so "the first row strictly after the cursor" is a scan, and
 * it cannot disagree with the ordering because it is derived from it rather
 * than restated as a second predicate.
 */
function indexAfter(
  rows: readonly GroupLocationFacetRow[],
  after: CursorPosition,
): number {
  const index = rows.findIndex((row) => {
    const located = row.location !== null;
    if (located !== after.unpinned) return located > after.unpinned;
    return (row.location ?? "") > after.key;
  });
  return index === -1 ? rows.length : index;
}

/**
 * `NULLIF(base_location, '')`. The column is nullable AND the legacy writer
 * left empty strings behind, so "" and NULL are the same absence — folding
 * them here is what stops the answer carrying an empty-string facet beside
 * the null one. `?location=` above shares the convention.
 */
const locationExpr = sql<string | null>`NULLIF(${groups.baseLocation}, '')`;

/** A group with (`true`) or without (`false`) a pin; both coordinates are set together. */
function pinCondition(hasPoint: boolean): SQL {
  return hasPoint ? sql`${groups.locationLat} IS NOT NULL` : sql`${groups.locationLat} IS NULL`;
}

/** The groups the facet counts — and `countListedGroups` with it, so the two cannot disagree. */
function facetConditions(
  ctx: DataContext,
  parentId: number | null | undefined,
  q: string | undefined,
  { hasPoint, publicOnly }: FacetScope = {},
): SQL[] {
  const conditions = [isNull(groups.deletedAt), groupListed(groups.id, ctx.viewer.id)];
  if (hasPoint !== undefined) conditions.push(pinCondition(hasPoint));
  if (publicOnly) conditions.push(publicOnlyCondition());
  if (parentId !== undefined) {
    conditions.push(
      parentId === null ? isNull(groups.parentId) : eq(groups.parentId, parentId),
    );
  }
  if (q) conditions.push(groupSearchMatch(q));
  return conditions;
}

export interface GroupCount {
  total: number;
  /** Of `total`, the groups with no place: the ones a map cannot show. */
  withoutLocation: number;
}

/**
 * HOW MANY GROUPS A SEARCH FINDS, and how many of them have no place — the
 * count beside Udforsk grupper's switch and above an admin's subgroup map.
 * The facet's own groups (`facetConditions`), counted once instead of walked
 * page by page and summed: a list page's count costs one query, not the
 * map's whole facet with its sole-group lookups. Read from the cached facet
 * when the map already has it, and cached for the facet's minute itself.
 */
export async function countListedGroups(
  ctx: DataContext,
  input: { parentId?: number | null | undefined; q?: string | undefined; publicOnly?: boolean | undefined },
): Promise<GroupCount> {
  const q = input.q?.trim() || undefined;
  const scope: FacetScope = { publicOnly: input.publicOnly };
  const facet = cachedGroupLocationFacets(ctx.viewer.id, input.parentId, q, scope);
  if (facet) {
    return {
      total: facet.reduce((sum, row) => sum + row.groupCount, 0),
      withoutLocation: facet.find((row) => row.location === null)?.groupCount ?? 0,
    };
  }
  const cached = cachedGroupCount(ctx.viewer.id, input.parentId, q, scope);
  if (cached) return cached;
  const [row] = await ctx.tx
    .select({
      total: sql<number>`count(*)::int`,
      withoutLocation: sql<number>`(count(*) FILTER (WHERE ${locationExpr} IS NULL))::int`,
    })
    .from(groups)
    .where(and(...facetConditions(ctx, input.parentId, q, scope)));
  const count = { total: row?.total ?? 0, withoutLocation: row?.withoutLocation ?? 0 };
  rememberGroupCount(ctx.viewer.id, input.parentId, count, q, scope);
  return count;
}

/**
 * Every facet row for this viewer, scope and search, in the response's order.
 *
 * CACHED — see src/modules/groups/location-facet-cache.ts for the TTL, the
 * key, and the measurements that made a cache the answer. A miss is the
 * aggregate, and one read by id for the places that hold a single group.
 */
async function allGroupLocationFacets(
  ctx: DataContext,
  parentId: number | null | undefined,
  q: string | undefined,
  scope: FacetScope,
): Promise<GroupLocationFacetRow[]> {
  const cached = cachedGroupLocationFacets(ctx.viewer.id, parentId, q, scope);
  if (cached) return cached;

  const conditions = facetConditions(ctx, parentId, q, scope);

  const counted = await ctx.tx
    .select({
      location: locationExpr,
      groupCount: sql<number>`count(*)::int`,
      // A place with ONE group is drawn as that group (the map's group
      // points), so the aggregate names it; any other count names none.
      soleGroupId: sql<number | null>`CASE WHEN count(*) = 1 THEN min(${groups.id}) END`,
    })
    .from(groups)
    .where(and(...conditions))
    .groupBy(locationExpr)
    .orderBy(
      // The leading flag ASCENDS so `null` (no location) sorts FIRST and is
      // always on page one; everything after it is the token, ascending.
      sql`(${locationExpr} IS NOT NULL) ASC`,
      sql`${locationExpr} ASC`,
    );

  // One read by primary key for every sole group, not one per place.
  // A raw `min(id)` comes back as the driver's bigint string; the ids are
  // numbers everywhere else.
  const soleIdOf = (row: { location: string | null; soleGroupId: number | string | null }) =>
    row.location !== null && row.soleGroupId != null ? Number(row.soleGroupId) : null;
  const soleIds = counted.flatMap((row) => {
    const id = soleIdOf(row);
    return id === null ? [] : [id];
  });
  const sole = new Map(
    soleIds.length === 0
      ? []
      : (
          await ctx.tx
            .select({ id: groups.id, name: groups.name, coverImageId: groups.coverImageId })
            .from(groups)
            .where(inArray(groups.id, soleIds))
        ).map((g) => [g.id, g]),
  );
  const rows: GroupLocationFacetRow[] = counted.map(({ soleGroupId, ...row }) => {
    const id = soleIdOf({ ...row, soleGroupId });
    return { ...row, soleGroup: id === null ? null : (sole.get(id) ?? null) };
  });

  rememberGroupLocationFacets(ctx.viewer.id, parentId, rows, q, scope);
  return rows;
}

export interface GroupPointRow {
  id: number;
  name: string;
  coverImageId: number | null;
  point: Point;
}

/**
 * OSO-1342: the pinned groups as map markers, keyset by id ascending. The same
 * listed rule, `parent` and `q` as the location facet (`facetConditions`), so
 * a pin is drawn for exactly the groups the facet would count. Not cached: a
 * page is an index range over `groups_point_idx`, not an aggregate.
 */
export async function listGroupPointsPage(
  ctx: DataContext,
  input: {
    limit: number;
    after: CursorPosition | null;
    parentId?: number | null | undefined;
    q?: string | undefined;
    publicOnly?: boolean | undefined;
  },
): Promise<CursorPage<GroupPointRow>> {
  const conditions = facetConditions(ctx, input.parentId, input.q?.trim() || undefined, {
    hasPoint: true,
    publicOnly: input.publicOnly,
  });
  if (input.after !== null) conditions.push(gt(groups.id, input.after.id));
  const rows = await ctx.tx
    .select({
      id: groups.id,
      name: groups.name,
      coverImageId: groups.coverImageId,
      lat: groups.locationLat,
      lng: groups.locationLng,
    })
    .from(groups)
    .where(and(...conditions))
    .orderBy(asc(groups.id))
    .limit(input.limit + 1);
  const hasMore = rows.length > input.limit;
  const page = (hasMore ? rows.slice(0, input.limit) : rows).map(({ lat, lng, ...row }) => ({
    ...row,
    point: { lat: lat as number, lng: lng as number },
  }));
  const tail = page.at(-1);
  return { rows: page, hasMore, last: tail ? { unpinned: false, key: "", id: tail.id } : null };
}

/**
 * THE MEMBER LIST: admins, then moderators, then members (a role RANK,
 * ascending), each cursor-paged on `(joined_at DESC NULLS LAST, id DESC)`.
 *
 * `NULLS LAST` is spelled `coalesce(joined_at, '-infinity')` so the tail of
 * the keyset is ONE row-value comparison; drizzle/0186 carries the matching
 * index, with the rank's CASE spelled exactly as below. `avatarFirst`
 * (OSO-765) puts a has-no-picture flag in the rank's place, which no index
 * covers — see the note at the sort below. The rank can change mid-scroll (a
 * promotion), which skips or repeats that one person; harmless for a list.
 * A PENDING applicant has no `joined_at`, so the admin queue is exactly the
 * rows this expression pushes to the end.
 *
 * `?q=` MATCHES `users.name` — the legacy search was `username ILIKE` ONLY,
 * and migrated accounts carried opaque numeric usernames (Q14), so the member
 * search box matched nothing a human could have typed. O-22 deleted `username`
 * from the system, so this searches the only human label there is.
 */
export async function listMembersPage(
  ctx: DataContext,
  groupId: number,
  query: MemberQuery,
  input: { limit: number; after: CursorPosition | null },
): Promise<CursorPage<MembershipRow>> {
  // NOTHING FOR AN ANONYMOUS VIEWER — OSO-695. The roster is a list of
  // people; `GET /groups/{ref}/members` declares `groupPeople`, and the rule
  // is applied HERE too, where the rows are read (the `goingAvatars`
  // principle), so a caller that forgot its gate still serves an empty page.
  if (ctx.viewer.id == null) return { rows: [], hasMore: false, last: null };
  // A GROUP'S BOT IS NOT COUNTED AND NOT IN THE LIST, BUT IT IS ON THE PAGE
  // (drizzle/0104, the third answer after 0045 hid it and 0047 brought it
  // back). Hiding it outright left a participant that posts, answers and
  // appears in the @-mention picker absent from the one surface a member
  // checks to find out who is in here; counting it put "3 medlemmer" on a
  // group of two people. So `app_group_member_count` counts people, the member
  // list asks for `bots: "exclude"` and shows the bot in a spot of its own
  // from `bots: "only"`, and the number and the list still come from one set.
  const conditions = [eq(memberships.groupId, groupId)];
  if (query.bots === "exclude") conditions.push(eq(users.isBot, false));
  if (query.bots === "only") conditions.push(eq(users.isBot, true));
  if (query.status === undefined) {
    conditions.push(eq(memberships.status, "active"));
  } else if (query.status !== "all") {
    conditions.push(eq(memberships.status, query.status));
  }
  if (query.search && query.search.trim() !== "") {
    // Word by word, Danish letters folded, as every people search (OSO-2363).
    conditions.push(peopleNameMatch(users.nameFold, query.search.trim()));
  }
  if (query.role) conditions.push(eq(memberships.role, query.role));

  const sortExpr = sql`COALESCE(${memberships.joinedAt}, '-infinity'::timestamptz)`;
  // A leading RANK, ascending, before the newest-joined-first order: the
  // ROLE by default — admins, then moderators, then members, so the people
  // who run the group head the list — or, under `avatarFirst`, "has no
  // picture", for the group header's row of faces. The role's CASE is
  // drizzle/0186's index expression: change both or neither. `avatarFirst`
  // sorts the group's whole roster to take eight; fine at today's group
  // sizes, an index on the flag if a group reaches thousands.
  const rank = query.avatarFirst
    ? sql<number>`(${users.avatarUploadId} IS NULL)::int`
    : sql<number>`(CASE ${memberships.role} WHEN 'admin' THEN 0 WHEN 'moderator' THEN 1 ELSE 2 END)`;
  if (input.after) {
    const after = input.after;
    const afterRank = after.rank ?? 0;
    conditions.push(
      sql`(${rank} > ${afterRank} OR (${rank} = ${afterRank} AND (${sortExpr}, ${memberships.id}) < (${after.key}::timestamptz, ${after.id})))`,
    );
  }

  const rows = (await ctx.tx
    .select({
      ...membershipColumns(ctx.viewer.id),
      sortKey: sql<string>`${sortExpr}::text`,
      rank,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(...conditions))
    .orderBy(rank, sql`${sortExpr} DESC`, desc(memberships.id))
    .limit(input.limit + 1)) as Array<MembershipRow & { sortKey: string; rank: number }>;

  const hasMore = rows.length > input.limit;
  const page = hasMore ? rows.slice(0, input.limit) : rows;
  const tail = page.at(-1);

  return {
    rows: page as MembershipRow[],
    hasMore,
    last: tail
      ? { unpinned: true, rank: Number(tail.rank), key: timestampKey(tail.sortKey), id: tail.id }
      : null,
  };
}

/** One attachment in a group's gallery, with the post it hangs off. */
export interface GroupAttachmentRow {
  id: number;
  postId: number;
  /** The PERMALINK target: the ROOT of the thread (quirk G6). */
  rootPostId: number;
  postTitle: string | null;
  uploadId: number;
  position: number;
  kind: "image" | "video" | "audio" | "file";
  url: string;
  filename: string;
  extension: string | null;
  contentType: string | null;
  filesize: number;
  width: number | null;
  height: number | null;
  /** See `AttachmentRow.durationSeconds` (OSO-1158). */
  durationSeconds: number | null;
  /** A sound clip's measured wave, 60 bars of 10–95 (`modules/uploads/audioWave.ts`); else `null`. */
  waveform: number[] | null;
  /** Measured and found unreadable: a sound clip's `unplayable` (as `AttachmentRow.unplayable`). */
  unplayable: boolean;
  /** See `AttachmentRow.altText` (OSO-1339). */
  altText: string | null;
  /**
   * The UPLOAD's own state, not the post's. A gallery tile whose video is
   * still `processing` (or whose transcode `failed`) is the author's alone —
   * `publishedSql` on the query below is what keeps it off everybody else's
   * grid — and the tile they are shown has to say so rather than link to a
   * file that 404s. Selected here so the serializer never has to re-read
   * `uploads` per row (OSO-490).
   */
  status: UploadStatus;
  /** Which pipeline serves the bytes (OSO-645) — see AttachmentRow. */
  host: UploadHost;
  createdAt: Date;
  isAnonymous: boolean;
  authorId: number | null;
}

/**
 * THE GALLERY, as ATTACHMENTS rather than as posts-with-images.
 *
 * The legacy gallery read (`GET /theta/groups/:id/media`, deleted with the
 * route) returned posts and then their pictures in two offset-paged steps,
 * with the URL and the "thumbnail" hand-built at the call site. A gallery is a grid of PICTURES, so this returns one row per
 * attachment and `serializeAttachment` (src/modules/content/serialize.ts)
 * turns it into the same `Attachment` shape a post card carries — renditions
 * included, so the medier page stops pulling full-size originals down a phone
 * connection to fill 150px squares.
 *
 * `rootPostId` is the permalink target (quirk G6): an attachment on a COMMENT
 * links to the thread it is in, not to the comment.
 *
 * The posts predicate is the RLS policy's, plus the two filters every content
 * read applies: not deleted, not hidden. An `is_anonymous` post keeps its
 * author id here and the SERIALIZER drops it — the repository does not decide
 * what a viewer may see, but it must not force the caller to re-read the row
 * to find out who wrote it.
 */
export async function listGroupAttachmentsPage(
  ctx: DataContext,
  groupId: number,
  input: {
    limit: number;
    after: CursorPosition | null;
    kinds: ReadonlyArray<"image" | "video" | "audio" | "file">;
  },
): Promise<CursorPage<GroupAttachmentRow>> {
  const kinds = sql.join(
    input.kinds.map((k) => sql`${k}`),
    sql`, `,
  );
  const after = input.after
    ? sql`AND (a.created_at, a.id) < (${input.after.key}::timestamptz, ${input.after.id})`
    : sql``;

  const rows = await ctx.tx.execute<{
    id: string | number;
    post_id: string | number;
    root_post_id: string | number;
    post_title: string | null;
    upload_id: string | number;
    position: number;
    kind: "image" | "video" | "audio" | "file";
    url: string;
    original_filename: string;
    extension: string | null;
    content_type: string | null;
    filesize: string | number;
    width: number | null;
    height: number | null;
    duration_seconds: number | null;
    waveform: number[] | null;
    unplayable: boolean;
    alt_text: string | null;
    status: UploadStatus;
    host: UploadHost;
    created_at: Date;
    sort_key: string;
    is_anonymous: boolean;
    author_id: string | number | null;
  }>(sql`
    SELECT a.id, a.post_id,
           COALESCE(
             (SELECT COALESCE(pp.parent_id, pp.id) FROM posts pp WHERE pp.id = p.parent_id),
             p.id
           ) AS root_post_id,
           p.title AS post_title,
           a.upload_id, a.position, a.kind,
           u.url, u.original_filename, u.extension, u.content_type, u.filesize,
           u.width, u.height, u.duration_seconds, u.waveform,
           (u.wave_measured_at IS NOT NULL AND u.waveform IS NULL) AS unplayable, a.alt_text, u.status, u.host,
           a.created_at, a.created_at::text AS sort_key,
           p.is_anonymous, p.author_id
      FROM post_attachments a
      JOIN uploads u ON u.id = a.upload_id
      JOIN posts p ON p.id = a.post_id
     WHERE p.group_id = ${groupId}
       -- The group's own posts only: an event post's pictures belong to its
       -- event and are shown there, not in any group's gallery (2026-10-07).
       AND p.container_type = 'group'
       AND p.deleted_at IS NULL
       AND p.hidden_at IS NULL
       AND ${postContainerVisible(sql`p.container_type`, sql`p.container_id`, ctx.viewer.id)}
       AND ${publishedSql("p", ctx.viewer.id)}
       -- OSO-490 §4, the same conjunct attachmentsFor carries: the published
       -- predicate hides a post that is WAITING, and a live post edited to add
       -- a video is not waiting. Its unfinished tile is the author's alone.
       AND (u.status = 'ready' OR p.author_id = ${ctx.viewer.id ?? -1})
       AND a.kind IN (${kinds})
       ${after}
     ORDER BY a.created_at DESC, a.id DESC
     LIMIT ${input.limit + 1}
  `);

  const all = rows.map((r) => ({
    id: Number(r.id),
    postId: Number(r.post_id),
    rootPostId: Number(r.root_post_id),
    postTitle: r.post_title,
    uploadId: Number(r.upload_id),
    position: r.position,
    kind: r.kind,
    url: r.url,
    filename: r.original_filename,
    extension: r.extension,
    contentType: r.content_type,
    filesize: Number(r.filesize),
    width: r.width,
    height: r.height,
    durationSeconds: r.duration_seconds,
    waveform: r.waveform,
    unplayable: r.unplayable,
    altText: r.alt_text,
    status: r.status,
    host: r.host,
    createdAt: new Date(r.created_at),
    sortKey: r.sort_key,
    isAnonymous: r.is_anonymous,
    authorId: r.author_id == null ? null : Number(r.author_id),
  }));

  const hasMore = all.length > input.limit;
  const page = hasMore ? all.slice(0, input.limit) : all;
  const tail = page.at(-1);

  return {
    rows: page.map(({ sortKey: _sortKey, ...row }) => row),
    hasMore,
    last: tail ? { unpinned: true, key: timestampKey(tail.sortKey), id: tail.id } : null,
  };
}

// ---------------------------------------------------------------------------
// Group-bot tools — modules/llm-bot/tools/{discover,nearby}-groups.ts
// ---------------------------------------------------------------------------

export interface GroupDirectoryHit {
  id: number;
  name: string;
  description: string | null;
  privacyLevel: Privacy;
}

const directoryHitColumns = {
  id: groups.id,
  name: groups.name,
  description: groups.description,
  privacyLevel: groups.privacyLevel,
};

/**
 * A small, unpaginated directory search for the bot's own tool call — not
 * `listGroupsPage`, whose keyset pagination is machinery an LLM asking "any
 * groups about X?" has no use for. Name OR description, `ILIKE`, discovery
 * only: `directoryHitColumns` carries no post content, so this can never
 * become a way to read another group's feed through the bot.
 */
export async function searchGroupsDirectory(
  ctx: DataContext,
  input: { q: string; limit: number },
): Promise<GroupDirectoryHit[]> {
  const term = input.q.trim();
  if (term === "") return [];
  const like = `%${term}%`;

  return ctx.tx
    .select(directoryHitColumns)
    .from(groups)
    .where(
      and(
        isNull(groups.deletedAt),
        groupListed(groups.id, ctx.viewer.id),
        sql`(${groups.name} ILIKE ${like} OR ${groups.description} ILIKE ${like})`,
      ),
    )
    .orderBy(desc(groups.createdAt), desc(groups.id))
    .limit(input.limit);
}

/**
 * Groups with the SAME administrative-area token: the bot's rule for a group
 * WITHOUT a pin. `baseLocation` is categorical
 * (`postnummer:`/`kommune:`/`region:`), so without coordinates "nearby" means
 * the exact same token, not distance. A group WITH a pin uses `listNearGroups`
 * and `listGroupsInAreas` instead (OSO-1342). Decided, not assumed — see the
 * grilling session this feature came out of.
 */
export async function nearbyGroups(
  ctx: DataContext,
  input: { location: string; excludeGroupId: number; limit: number },
): Promise<GroupDirectoryHit[]> {
  return ctx.tx
    .select(directoryHitColumns)
    .from(groups)
    .where(
      and(
        isNull(groups.deletedAt),
        groupListed(groups.id, ctx.viewer.id),
        eq(groups.baseLocation, input.location),
        ne(groups.id, input.excludeGroupId),
      ),
    )
    .orderBy(desc(groups.createdAt), desc(groups.id))
    .limit(input.limit);
}

/**
 * OSO-1342, "Nær dig": listed pinned groups by great-circle distance from
 * `origin`, nearest first, id as the tiebreak. Haversine in SQL (R = 6,371,000
 * m). No bounding-box prefilter: the pinned set is the partial index
 * `groups_point_idx` and a full pass over a few thousand rows is cheaper than
 * the complexity of a prefilter at this scale.
 */
export async function listNearGroups(
  ctx: DataContext,
  input: { origin: Point; limit: number; excludeGroupId?: number; publicOnly?: boolean | undefined },
): Promise<{ id: number; distanceM: number }[]> {
  const { lat, lng } = input.origin;
  const distance = sql<number>`2 * 6371000 * asin(sqrt(least(1,
      power(sin(radians((${groups.locationLat} - ${lat}) / 2)), 2)
      + cos(radians(${lat})) * cos(radians(${groups.locationLat}))
        * power(sin(radians((${groups.locationLng} - ${lng}) / 2)), 2))))`;
  const rows = await ctx.tx
    .select({ id: groups.id, distanceM: distance })
    .from(groups)
    .where(
      and(
        isNull(groups.deletedAt),
        groupListed(groups.id, ctx.viewer.id),
        sql`${groups.locationLat} IS NOT NULL`,
        input.excludeGroupId !== undefined ? ne(groups.id, input.excludeGroupId) : undefined,
        input.publicOnly ? publicOnlyCondition() : undefined,
      ),
    )
    .orderBy(distance, asc(groups.id))
    .limit(input.limit);
  return rows.map((r) => ({ id: r.id, distanceM: Number(r.distanceM) }));
}

/**
 * OSO-1342, "I dit område": listed groups with an area and NO pin whose area
 * is one of `tokens`, in the order of `tokens` (the caller passes them
 * smallest area first), then by name. A pinned group is a "Nær dig" row, never
 * a second one here.
 */
export async function listGroupsInAreas(
  ctx: DataContext,
  input: { tokens: string[]; limit: number; excludeGroupId?: number; publicOnly?: boolean | undefined },
): Promise<number[]> {
  if (input.tokens.length === 0) return [];
  const tokens = sql`ARRAY[${sql.join(
    input.tokens.map((t) => sql`${t}`),
    sql`, `,
  )}]::text[]`;
  const rows = await ctx.tx
    .select({ id: groups.id })
    .from(groups)
    .where(
      and(
        isNull(groups.deletedAt),
        groupListed(groups.id, ctx.viewer.id),
        sql`${groups.locationLat} IS NULL`,
        sql`${groups.baseLocation} = ANY(${tokens})`,
        input.excludeGroupId !== undefined ? ne(groups.id, input.excludeGroupId) : undefined,
        input.publicOnly ? publicOnlyCondition() : undefined,
      ),
    )
    .orderBy(sql`array_position(${tokens}, ${groups.baseLocation})`, asc(groups.name), asc(groups.id))
    .limit(input.limit);
  return rows.map((r) => r.id);
}

/** The listed groups with these ids as full rows, in the order of `ids`. */
export async function findListedGroupsByIds(ctx: DataContext, ids: number[]): Promise<GroupRow[]> {
  if (ids.length === 0) return [];
  const rows = (await ctx.tx
    .select(columnsFor(ctx))
    .from(groups)
    .leftJoin(memberships, viewerMembershipCondition(ctx))
    .where(and(inArray(groups.id, ids), isNull(groups.deletedAt), groupListed(groups.id, ctx.viewer.id)))) as GroupRow[];
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

/** The area token on the viewer's profile, if they are signed in and set one. */
export async function findViewerBaseLocation(ctx: DataContext): Promise<string | null> {
  if (ctx.viewer.id == null) return null;
  const rows = await ctx.tx
    .select({ baseLocation: userProfiles.baseLocation })
    .from(userProfiles)
    .where(eq(userProfiles.userId, ctx.viewer.id))
    .limit(1);
  return rows[0]?.baseLocation ?? null;
}

/** At most this many rows from `GET /groups?ancestor=` (OSO-1452, plan 3.6). */
export const SUBTREE_LIMIT = 500;

/**
 * EVERY LIVE DESCENDANT OF A GROUP, LISTED TO THE VIEWER, IN TREE PRE-ORDER
 * (OSO-1452, D14): a parent before its children, siblings by `(created_at,
 * id)`. Ids are random since OSO-883, so never by id alone. The order key is
 * the root-first path of `(created_at, id)` texts from the root's child down,
 * compared as arrays. Not paginated: a subtree is tens of rows; at most
 * `SUBTREE_LIMIT`, and `hasMore` says the cap cut it.
 */
export async function listSubtree(
  ctx: DataContext,
  rootId: number,
): Promise<{ rows: GroupRow[]; hasMore: boolean }> {
  const ordered = (await ctx.tx.execute(sql`
    WITH RECURSIVE t(id, deleted, path) AS (
      SELECT g.id, g.deleted_at IS NOT NULL,
             ARRAY[to_char(g.created_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSUS') || lpad(g.id::text, 20, '0')]
        FROM groups g
       WHERE g.parent_id = ${rootId}
      UNION ALL
      SELECT g.id, g.deleted_at IS NOT NULL,
             t.path || (to_char(g.created_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSUS') || lpad(g.id::text, 20, '0'))
        FROM t JOIN groups g ON g.parent_id = t.id
       WHERE cardinality(t.path) < 16
    )
    SELECT id FROM t WHERE NOT deleted ORDER BY path
  `)) as unknown as Array<{ id: number | string }>;
  const rows = await findListedGroupsByIds(ctx, ordered.map((r) => Number(r.id)));
  return { rows: rows.slice(0, SUBTREE_LIMIT), hasMore: rows.length > SUBTREE_LIMIT };
}

/* The group tree: previews and the move (OSO-1452, OSO-1361) */

/** A membership row a tree operation removed, as it was before. */
export interface RemovedMembershipRow {
  userId: number;
  groupId: number;
  status: "active" | "pending" | "invited";
}

function toRemovedRows(
  rows: Array<{ user_id: number | string | null; group_id: number | string | null; status: string | null }>,
): RemovedMembershipRow[] {
  return rows
    .filter((r) => r.user_id != null && r.group_id != null && r.status != null)
    .map((r) => ({
      userId: Number(r.user_id),
      groupId: Number(r.group_id),
      status: r.status as RemovedMembershipRow["status"],
    }));
}

/** Withdraw invitations by id, as `DELETE /invites/{id}` does (no `declined_at`: nobody declined). */
/**
 * WHO `open` -> `members_only` WOULD REMOVE (D5), in the group and in its
 * members-only descendants: the REAL write, run and undone inside
 * `app_preview_audience_flip` (drizzle/0135), so the answer is the triggers'
 * own and no second copy of the cascade exists. Raises 42501 unless the
 * viewer administers the group.
 */
export async function previewAudienceFlip(
  ctx: DataContext,
  groupId: number,
): Promise<RemovedMembershipRow[]> {
  const rows = (await ctx.tx.execute(sql`
    SELECT user_id, group_id, status FROM app_preview_audience_flip(${groupId}::bigint)
  `)) as unknown as Array<{ user_id: number | string; group_id: number | string; status: string }>;
  return toRemovedRows([...rows]);
}

/**
 * WHAT A MOVE WOULD DO (D13): what the group becomes (`null` after a detach)
 * and the rows the sweep removes anywhere in the moved subtree. The real
 * `app_move_group` run and undone (drizzle/0135); its refusals propagate
 * exactly as the move's own (42501, `groups_max_depth`, `groups_no_cycle`,
 * `groups_parent_live`).
 */
export async function previewMoveGroup(
  ctx: DataContext,
  groupId: number,
  parentId: number | null,
  privacy: Privacy | null,
): Promise<{ audience: "open" | "members_only" | null; removed: RemovedMembershipRow[] }> {
  const rows = [...((await ctx.tx.execute(sql`
    SELECT audience, user_id, group_id, status
      FROM app_preview_move_group(${groupId}::bigint, ${parentId}::bigint, ${privacy}::privacy_level)
  `)) as unknown as Array<{
    audience: string | null;
    user_id: number | string | null;
    group_id: number | string | null;
    status: string | null;
  }>)];
  const audience = (rows[0]?.audience ?? null) as "open" | "members_only" | null;
  return { audience, removed: toRemovedRows(rows) };
}

/**
 * DETACH (`parentId: null`) OR ATTACH (D13), through `app_move_group`, which
 * states who may (staff, or an effective admin of the group and of the new
 * parent) and makes the group members-only on attach only when everybody in
 * it is a member of the new parent. The triggers re-sync and sweep the moved
 * subtree.
 */
export async function moveGroup(
  ctx: DataContext,
  groupId: number,
  parentId: number | null,
  privacy: Privacy | null,
): Promise<void> {
  await ctx.tx.execute(sql`
    SELECT app_move_group(${groupId}::bigint, ${parentId}::bigint, ${privacy}::privacy_level)
  `);
  forgetGroupLocationFacets();
}

/**
 * A person's membership rows in a group and every group below it, through
 * `app_member_rows_in_subtree` (drizzle/0135): answered for the viewer's own
 * rows, or for anybody's when the viewer moderates the group, and empty
 * otherwise. The leave and removal previews and the leave route read it
 * before and after the write.
 */
export async function memberRowsInSubtree(
  ctx: DataContext,
  userId: number,
  groupId: number,
): Promise<Array<{ groupId: number; status: MemberStatus }>> {
  const rows = (await ctx.tx.execute(sql`
    SELECT group_id, status FROM app_member_rows_in_subtree(${userId}::bigint, ${groupId}::bigint)
  `)) as unknown as Array<{ group_id: number | string; status: MemberStatus }>;
  return [...rows].map((r) => ({ groupId: Number(r.group_id), status: r.status }));
}

/**
 * Run `fn` and undo every write it made (a savepoint rolled back), keeping
 * its answer: the leave and removal previews are the real leave and expel.
 * An error inside rolls the savepoint back and is rethrown.
 */
export async function inDryRun<T>(ctx: DataContext, fn: () => Promise<T>): Promise<T> {
  await ctx.tx.execute(sql`SAVEPOINT tree_dry_run`);
  try {
    return await fn();
  } finally {
    await ctx.tx.execute(sql`ROLLBACK TO SAVEPOINT tree_dry_run`);
    await ctx.tx.execute(sql`RELEASE SAVEPOINT tree_dry_run`);
  }
}

/** At most this many from `GET /groups/{ref}/move-targets`. */
export const MOVE_TARGETS_LIMIT = 50;

/** Why a listed move target cannot be picked (OSO-1572); `null` when it can. */
export type MoveTargetUnavailable = "tooDeep";

/**
 * WHERE A GROUP MAY BE ATTACHED (D13): live groups the viewer effectively
 * ADMINISTERS (an inherited admin too; platform staff no differently, Niels
 * 2026-11-24), under the SHELL rule (a Skjult group the viewer administers is
 * a target), matching `q` by name. Never the group itself, its own subtree (a
 * cycle) or its current parent.
 *
 * One the moved tree would not fit under
 * (`depth(target) + 1 + height(group) > maxGroupDepth`) is listed too, as
 * `tooDeep` (OSO-1572), after the pickable ones so the cap never drops one
 * of those. `app_move_group` and the depth trigger refuse it regardless.
 */
export async function listMoveTargets(
  ctx: DataContext,
  groupId: number,
  opts: { q?: string | undefined },
): Promise<Array<{ row: GroupRow; unavailable: MoveTargetUnavailable | null }>> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return [];
  const q = opts.q?.trim();
  const fits = sql<boolean>`(app_group_depth(${groups.id}) + 1 + app_group_subtree_height(${groupId}::bigint) <= app_max_group_depth())`;
  const rows = await ctx.tx
    .select({ ...columnsFor(ctx), moveFits: fits.as("move_fits") })
    .from(groups)
    .leftJoin(memberships, viewerMembershipCondition(ctx))
    .where(
      and(
        isNull(groups.deletedAt),
        ne(groups.id, groupId),
        sql`${groups.id} NOT IN ${descendantIds(sql`${groupId}::bigint`)}`,
        sql`${groups.id} IS DISTINCT FROM (SELECT mg.parent_id FROM groups mg WHERE mg.id = ${groupId})`,
        sql`EXISTS (SELECT 1 FROM effective_memberships tem
                     WHERE tem.group_id = ${groups.id} AND tem.user_id = ${viewerId}
                       AND tem.effective_role = 'admin')`,
        groupExists(groups.id, viewerId),
        q ? sql`${groups.name} ILIKE ${"%" + escapeLike(q) + "%"}` : undefined,
      ),
    )
    .orderBy(sql`${fits} DESC`, sql`lower(${groups.name})`, asc(groups.id))
    .limit(MOVE_TARGETS_LIMIT);
  return rows.map(({ moveFits, ...row }) => ({ row: row as GroupRow, unavailable: moveFits ? null : "tooDeep" }));
}

/**
 * OSO-1495 (D9): the parents an invitation to `groupId` also joins, ROOT
 * FIRST (`app_invite_parent_chain`, drizzle/0146). Empty for a top-level or
 * open group. Names a Skjult parent too: the invitation opens it.
 */
export async function inviteParentChain(
  ctx: DataContext,
  groupId: number,
): Promise<Array<{ id: number; name: string }>> {
  const rows = (await ctx.tx.execute(sql`
    SELECT group_id, name FROM app_invite_parent_chain(${groupId}::bigint) ORDER BY distance DESC
  `)) as unknown as Array<{ group_id: number | string; name: string }>;
  return [...rows].map((r) => ({ id: Number(r.group_id), name: r.name }));
}

/**
 * Is `userId` an EFFECTIVE member of `groupId` — an active row, or an
 * ancestor's admin (D6)? Read under the viewer's RLS: an admin of a
 * members-only sub-group may read its parent's memberships, since they are
 * themselves a parent member (or an ancestor's admin).
 */
export async function isEffectiveMemberOf(ctx: DataContext, userId: number, groupId: number): Promise<boolean> {
  const rows = (await ctx.tx.execute(sql`
    SELECT 1 FROM effective_memberships em
     WHERE em.group_id = ${groupId} AND em.user_id = ${userId} AND em.is_content_visible
     LIMIT 1
  `)) as unknown as unknown[];
  return [...rows].length > 0;
}

/** Each group's depth (1 = top-level), from the definer walk, so a group the viewer cannot see still has one. */
export async function groupDepths(ctx: DataContext, groupIds: number[]): Promise<Map<number, number>> {
  if (groupIds.length === 0) return new Map();
  const rows = (await ctx.tx.execute(sql`
    SELECT x.id, app_group_depth(x.id) AS depth
      FROM unnest(${`{${groupIds.join(",")}}`}::bigint[]) AS x(id)
  `)) as unknown as Array<{ id: number | string; depth: number | string }>;
  return new Map([...rows].map((r) => [Number(r.id), Number(r.depth)]));
}

/**
 * May the viewer not join `groupId` because it is a members-only sub-group
 * whose parent they are not in (D4)? Also true for a group the shell rule
 * hides from them, which is that same case (drizzle/0136).
 */
export async function closedToViewer(ctx: DataContext, groupId: number): Promise<boolean> {
  const access = await loadGroupAccess(ctx, groupId);
  return !access || (access.parentId != null && access.audience === "members_only" && !access.viewerInParent);
}
