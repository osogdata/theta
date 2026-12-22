import { sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { events } from "./schema/events.ts";

/**
 * THE VISIBILITY RULE — written once, here, and nowhere else.
 *
 * A viewer may see a group's CONTENT — its posts, their attachments, its
 * documents, its members, anything scoped to it — if and only if:
 *
 *     the group is public
 *   OR the viewer holds an EFFECTIVE membership of it
 *
 * with ONE exception, opened by address only: a top-level post its author
 * made public (OSO-931, `publicPost` below) may be read at its own address by
 * anyone — never listed, and never its comments.
 *
 * And one group whose content is nobody's by membership: "Nyheder fra Theta"
 * (OSO-2326, `thetaNewsReadable` below), readable by anyone once published
 * and by site admins before.
 *
 * And one grant that is not a membership: Theta's staff may READ a group they
 * opened as moderators, for two hours, logged (drizzle/0222, `staffPeek`
 * below). Never a write, never listed, never anybody but that staff member.
 *
 * A viewer may OPEN A GROUP'S PAGE — its row in `groups`, i.e. its name,
 * description, member count, application questions and "request to join"
 * affordance — if and only if:
 *
 *     the group is not deleted
 *   AND it is not a members-only sub-group the viewer is outside of
 *
 * OSO-1452 (D4): a MEMBERS-ONLY sub-group is for its direct parent's
 * effective members. "Everyone" in each rule here reads as "the parent's
 * members" there: Offentlig is readable by them, Privat and Skjult findable
 * by them as for anybody else, and an outsider gets nothing at all — not the
 * page, not a listing, not a public post. `audienceAdmits` is that arm, and
 * it is ANDed into every public and not-secret arm below.
 *
 * and a group is LISTED to a viewer — in a listing, a search, a suggestion, a
 * bot's directory tool, a count of such rows — if and only if:
 *
 *     the group is not Skjult (`secret_group`)
 *   OR the viewer holds an EFFECTIVE membership of it
 *
 * EFFECTIVE MEMBERSHIP is an active membership row OR the admin a PARENT
 * group's admins inherit over a sub-group, and it is answered by ONE table,
 * `effective_memberships` (see drizzle/0010 and src/db/schema/access.ts). That
 * table is also what the RLS policies read, which is the point of it: before
 * it, `src/modules/groups/access.ts` honoured inheritance and the policies did
 * not, so a parent admin could administer a private sub-group's settings and
 * not read its posts, and which answer you got depended on which table the
 * read went through (quirk G4/QR5).
 *
 * and, for a CONVERSATION and anything scoped to it:
 *
 *     the viewer has a participant row on that conversation
 *
 * Content and shell are two rules and not one, because the port brief states
 * the rule once and says it "applies to the groups table too". Applied
 * literally that would hide every private group from every non-member, which
 * would make private groups undiscoverable and unjoinable — and the product is
 * built on joining them: a private group carries `requires_approval` and
 * `application_questions`. Neither shell rule admits a single post.
 *
 * The shell is split again — PAGE versus LISTED — by OSO-932. Until then a
 * `secret_group` hid its existence outright: 404 on its page, absent from
 * every listing, joined by invitation only. It is now SKJULT ("vises ikke i
 * søgning og forslag — kun dem med linket kan finde den"): anybody holding its
 * address sees exactly what a private group shows, and it is merely left out
 * of every place that would hand the address out. The enum value stayed
 * `secret_group`; there is no truly secret level any more. So `private` and
 * `secret` now differ in exactly one thing — whether the group is LISTED to a
 * non-member — and in nothing else.
 *
 * "Holding its address" means its RANDOM PUBLIC ID (OSO-883). The addresses
 * from before that — the legacy slug and the old sequential number — resolve
 * under the LISTED rule instead (`data/groups.ts#loadGroupAccessByRef`,
 * `isGroupListed`), because those were guessable: /grupper/1..N would
 * otherwise walk every Skjult group that existed before the cutover.
 *
 * Three consequences that are easy to get wrong and are therefore stated
 * explicitly:
 *
 *  1. SKJULT GROUPS ARE UNLISTED, NOT SECRET. A non-member must not FIND one —
 *     not in a listing, a search, a suggestion, the bot's directory tool, a
 *     facet count or somebody's profile — and must not reach one through an
 *     address they could have guessed (a legacy slug or old number). With
 *     the random id in hand they see the shell, like a private group's.
 *
 *  2. ONLY 'active' COUNTS. `pending` (applied, not approved), `invited`,
 *     `banned` and `expelled` grant nothing. A pending applicant seeing the
 *     group's posts while awaiting approval is a leak, not a feature.
 *
 *  3. ANONYMOUS IS A VIEWER TOO. `viewerId` may be null. The rule then reduces
 *     to "public groups only", which is exactly the case the old system got
 *     wrong: the plugin enforced privacy inside its own controllers, and the
 *     stock Discourse endpoints proxied alongside them did not, so an
 *     anonymous request could read private and secret group posts on
 *     production (fixed in PR #107). That whole class of bug is why this
 *     predicate exists as data rather than as code in each controller, and why
 *     row-level security backs it up in the database (see drizzle/0001_rls.sql).
 *
 * How to use it: every read in the repository layer takes the viewer as a
 * REQUIRED argument
 * and passes it here. Do not hand-write `privacy_level = 'public_group' OR
 * EXISTS (...)` anywhere else; if you find yourself needing a variant, change
 * this file so every caller gets the change.
 *
 *     db.select().from(groups).where(and(
 *       isNull(groups.deletedAt),
 *       groupVisible(groups.id, viewerId),
 *     ))
 *
 *     db.select().from(posts).where(and(
 *       isNull(posts.deletedAt),
 *       postVisible(posts.groupId, viewerId),
 *     ))
 */

/** The viewer of a request. `null` is the anonymous viewer — a real value. */
export type ViewerId = number | null;

/**
 * TRUE when `groupIdColumn` names a group the viewer may see.
 *
 * Costs one index probe on `effective_memberships(user_id, group_id)` for a
 * logged-in viewer, and nothing at all for an anonymous one (the EXISTS is not
 * emitted).
 */
export function groupVisible(
  groupIdColumn: PgColumn | SQL,
  viewerId: ViewerId,
  opts: { staffPeek?: boolean } = {},
): SQL {
  const isPublic = sql`EXISTS (
    SELECT 1 FROM groups g
    WHERE g.id = ${groupIdColumn}
      AND g.deleted_at IS NULL
      AND g.privacy_level = 'public_group'
      AND ${audienceAdmits(sql`g`, viewerId)}
  )`;

  if (viewerId == null) return isPublic;

  if (opts.staffPeek === false) return sql`(${isPublic} OR ${effectiveMembership(groupIdColumn, viewerId)})`;
  return sql`(${isPublic} OR ${effectiveMembership(groupIdColumn, viewerId)} OR ${staffPeek(groupIdColumn, viewerId)})`;
}

/**
 * THE STAFF PEEK (drizzle/0222): a group the viewer, as staff, opened with
 * "Åbn gruppen som Theta-moderator" and whose two hours have not run out. The
 * twin of the `*_staff_peek` SELECT policies. A set evaluated once per
 * statement, empty for everybody who is not staff right now. Only for the
 * viewer themselves: a read computed on someone else's behalf (a fan-out, a
 * notification) must not inherit the staff member's peek.
 *
 * READS ONLY. `groupVisible` also guards some writes' lookups; those writes
 * are still refused, by the capabilities (`groupCapabilities` reads the
 * membership, not this) and by the tables' WITH CHECK, which no peek passes.
 * A write that the viewer is allowed to make about themselves (the read marks
 * in `post_reads`) passes `{ staffPeek: false }`, so a peek leaves no trace in
 * the viewer's own rows either.
 */
function staffPeek(groupIdColumn: PgColumn | SQL, viewerId: number): SQL {
  return sql`(${viewerId}::bigint = app_current_user_id() AND ${groupIdColumn} IN (SELECT app_staff_peek_group_ids()))`;
}

/**
 * TRUE when the viewer may OPEN `groupIdColumn`'s group by its id — the shell
 * only: name, description, member count, application questions, the join
 * button. Use it for a lookup by id and for any join whose purpose is to NAME
 * a group the caller already holds the id of. It is NOT sufficient for
 * content (`groupVisible`), and it is NOT the rule for anything that hands
 * groups out — a listing, a search, a suggestion: that is `groupListed`.
 *
 * Every live group passes, for every viewer, since OSO-932. It still takes the
 * viewer so a shell read keeps saying whose read it is, and so a later level
 * that narrows the page again is a change here and not at forty call sites.
 */
export function groupExists(
  groupIdColumn: PgColumn | SQL,
  viewerId: ViewerId,
): SQL {
  // OSO-1452 (D4): a members-only sub-group's page is not opened by an
  // outsider, by link or otherwise. Its own effective members, its parent's,
  // and platform staff (the shell only, never the content: P8) may open it.
  // The `groups_select` policy states the same rule (drizzle/0136). One probe
  // covers "member of it or of its parent".
  const insider =
    viewerId == null
      ? sql``
      : sql` OR EXISTS (
          SELECT 1 FROM effective_memberships xem
           WHERE xem.user_id = ${viewerId}
             AND xem.group_id IN (g.id, g.parent_id)
             AND xem.is_content_visible)
        OR (${viewerId}::bigint = app_current_user_id() AND app_is_staff())`;
  return sql`EXISTS (
    SELECT 1 FROM groups g
    WHERE g.id = ${groupIdColumn}
      AND g.deleted_at IS NULL
      AND (g.parent_id IS NULL OR g.audience = 'open'${insider})
  )`;
}

/**
 * THE AUDIENCE ARM (OSO-1452, D4), for the group row aliased `g`: a top-level
 * group, an `open` sub-group, or a members-only one whose DIRECT parent the
 * viewer is an effective member of. The TS twin of the arm drizzle/0136
 * writes into every public and not-secret arm of the RLS helpers. Private:
 * the three rules above compose it; nothing else should need it.
 */
function audienceAdmits(g: SQL, viewerId: ViewerId): SQL {
  const top = sql`(${g}.parent_id IS NULL OR ${g}.audience = 'open')`;
  if (viewerId == null) return top;
  // A definer call (drizzle/0136), reached only for a members-only row: a
  // subquery here was planned into every public arm of every predicate.
  return sql`(${top} OR app_user_in_group(${g}.parent_id, ${viewerId}::bigint))`;
}

/**
 * TRUE when `groupIdColumn`'s group may be HANDED OUT to the viewer — shown in
 * a listing, a search hit, a suggestion, the bot's directory tool, a facet
 * count, or resolved from a pre-OSO-883 address. A Skjult group is listed to
 * its effective members and to nobody else; see consequence 1 above.
 */
export function groupListed(
  groupIdColumn: PgColumn | SQL,
  viewerId: ViewerId,
): SQL {
  const notSecret = sql`EXISTS (
    SELECT 1 FROM groups g
    WHERE g.id = ${groupIdColumn}
      AND g.deleted_at IS NULL
      AND g.privacy_level <> 'secret_group'
      AND ${audienceAdmits(sql`g`, viewerId)}
  )`;

  if (viewerId == null) return notSecret;

  return sql`(${notSecret} OR ${effectiveMembership(groupIdColumn, viewerId)})`;
}

/**
 * TRUE when the viewer holds an EFFECTIVE membership of the group: an active
 * membership row, or the admin they inherit from the group's PARENT.
 *
 * This is the predicate both visibility rules above are built on, and it is
 * one index probe on `effective_memberships(user_id, group_id)`. The same
 * table backs `app_is_effective_member()` in the RLS policies, so the two
 * layers cannot disagree.
 */
export function effectiveMembership(
  groupIdColumn: PgColumn | SQL,
  viewerId: number,
): SQL {
  return sql`EXISTS (
    SELECT 1 FROM effective_memberships em
    WHERE em.group_id = ${groupIdColumn}
      AND em.user_id = ${viewerId}
      AND em.is_content_visible
  )`;
}

/**
 * `effectiveMembership` as a SET: the viewer's effectively-joined group ids,
 * read once (an InitPlan) and matched with `= ANY`. The same rows, so the
 * same rule — but an index can take the whole list as one condition, where
 * the `EXISTS` form tends to become a join that probes the index once per
 * group, re-reading the same table pages for a member of hundreds of groups.
 */
export function inEffectiveMemberships(
  groupIdColumn: PgColumn | SQL,
  viewerId: number,
): SQL {
  return sql`${groupIdColumn} = ANY (ARRAY(
    SELECT em.group_id FROM effective_memberships em
    WHERE em.user_id = ${viewerId}
      AND em.is_content_visible
  ))`;
}

/**
 * TRUE when the viewer holds an ACTIVE membership ROW on the group.
 *
 * NARROWER than `effectiveMembership`: an inherited admin is not a member.
 * Exposed separately because "may write here", "may moderate here" and "is a
 * member" all build on it — but they are NOT the visibility rule and must not
 * be substituted for it.
 */
export function activeMembership(
  groupIdColumn: PgColumn | SQL,
  viewerId: number,
): SQL {
  return sql`EXISTS (
    SELECT 1 FROM memberships m
    WHERE m.group_id = ${groupIdColumn}
      AND m.user_id = ${viewerId}
      AND m.status = 'active'
  )`;
}

/**
 * TRUE when this membership row is SUSPENDED RIGHT NOW (OSO-1105): an active
 * member who may read but not take part. Read-time, so a suspension ends to
 * the second although the sweep that clears the column runs hourly. Only an
 * active row is suspended; on the `banned` row of somebody who left while
 * suspended the column means something else (drizzle/0107).
 */
export function suspensionInForce(
  statusColumn: PgColumn | SQL,
  suspendedUntilColumn: PgColumn | SQL,
): SQL<boolean> {
  return sql<boolean>`(${statusColumn} = 'active' AND ${suspendedUntilColumn} IS NOT NULL AND ${suspendedUntilColumn} > now())`;
}

/** TRUE when the viewer is a participant in the conversation. */
export function conversationVisible(
  conversationIdColumn: PgColumn | SQL,
  viewerId: ViewerId,
): SQL {
  if (viewerId == null) return sql`false`;

  return sql`EXISTS (
    SELECT 1 FROM conversation_participants cp
    WHERE cp.conversation_id = ${conversationIdColumn}
      AND cp.user_id = ${viewerId}
  )`;
}

/**
 * TRUE when the viewer may PREVIEW the conversation: it is a group's own chat,
 * the group is not soft-deleted, and the viewer is an ACTIVE member of it
 * (drizzle/0193). The TS twin of `app_can_preview_group_chat`, which the
 * `*_group_chat_preview` SELECT policies use; spelled out here with the
 * viewer bound, like every predicate in this file, rather than leaning on
 * `app_current_user_id()`.
 *
 * NOT `conversationReadable`'s alternative everywhere. A preview READS — the
 * conversation, its seats, its thread — and writes nothing; every write path
 * keeps asking for a seat. Never `can.readContent` either: a public group's
 * posts are open to outsiders, its chat is not.
 */
export function conversationPreviewable(
  conversationIdColumn: PgColumn | SQL,
  viewerId: ViewerId,
): SQL {
  if (viewerId == null) return sql`false`;

  return sql`EXISTS (
    SELECT 1 FROM conversations pvc
      JOIN groups pvg ON pvg.id = pvc.group_id AND pvg.deleted_at IS NULL
      JOIN memberships pvm ON pvm.group_id = pvc.group_id
    WHERE pvc.id = ${conversationIdColumn}
      AND pvm.user_id = ${viewerId}
      AND pvm.status = 'active'
  )`;
}

/**
 * TRUE when the viewer may READ a conversation — `conversationVisible` AND
 * still seated.
 *
 * THE DIFFERENCE IS THE WHOLE POINT. A participant who leaves keeps their row,
 * so the thread history stays attributable and the RLS policy still admits
 * them; `conversationVisible` is deliberately that permissive. Every READ
 * therefore has to add `state <> 'left'`, because in the old system leaving
 * deleted the row and every later request 404'd — the behaviour the frontend
 * still expects. `src/data/dms.ts` states this in its header and applies it
 * inline on every query.
 *
 * The media path did not, and that was a leak: a departed participant could
 * still fetch a DM's attachments through `/theta/media/:id` after the
 * conversation itself had started answering 404. Naming the rule is what stops
 * the next caller making the same omission — reach for THIS one unless you
 * specifically want the permissive version.
 */
export function conversationReadable(
  conversationIdColumn: PgColumn | SQL,
  viewerId: ViewerId,
): SQL {
  if (viewerId == null) return sql`false`;

  return sql`EXISTS (
    SELECT 1 FROM conversation_participants cp
    WHERE cp.conversation_id = ${conversationIdColumn}
      AND cp.user_id = ${viewerId}
      AND cp.state <> 'left'
  )`;
}

/**
 * TRUE when the viewer may see a post.
 *
 * Every post carries a denormalised, NOT NULL `group_id` — including the ones
 * inside an event — so this is `groupVisible` and nothing else. It used to
 * branch on `container_type = 'conversation'`; that container was declared and
 * never written (DMs are the `messages` table) and was dropped by
 * drizzle/0011, so the branch is gone with it. Kept as its own name because
 * every content read calls it and the name is what says "this is a post rule".
 */
export function postVisible(
  groupIdColumn: PgColumn | SQL,
  viewerId: ViewerId,
): SQL {
  return groupVisible(groupIdColumn, viewerId);
}

/**
 * TRUE when the post is PUBLIC — OSO-931: its author made it readable by
 * anyone with the link, although its group is private or Skjult. The SQL twin
 * of `app_is_public_post()` (drizzle/0081), which the RLS backstop reads.
 *
 * A THIRD ARM FOR ONE READ, NOT FOR `postVisible`. The decision was "group is
 * public OR viewer is a member OR the post is public", and it is applied
 * exactly where a post is opened BY ITS ADDRESS: the detail read
 * (`findPostForWrite`/`hydrateFeed` with `allowPublic`), the link preview
 * (`findFeedItem`) and the files hanging off the post (`data/media.ts`).
 * `postVisible` is ANDed into every feed, listing, search and count, and
 * widening it would put the post in every non-member's group timeline —
 * public means reachable by link, not promoted. Same split as OSO-932's
 * `groupExists`/`groupListed`.
 *
 * Viewer-independent, so it costs the anonymous viewer nothing extra. Every
 * conjunct is load-bearing:
 *
 *   · `parent_id IS NULL` — a comment never inherits its root's flag;
 *     commenters wrote for members.
 *   · `container_type = 'group'` — an event discussion has its own rule
 *     (`eventListed`), and the toggle refuses an event post.
 *   · `allow_public_posts` — the group's admins can turn the feature off, and
 *     that makes every public post members-only again at once.
 *   · a top-level or `open` group (OSO-1452, P9): a members-only sub-group is
 *     for its parent's members, so nothing in it is public. Switching a
 *     sub-group to members-only makes its public posts members-only at once.
 *
 * `deleted_at`, the hold and the transcode wait stay the caller's, as they
 * are for `postVisible`.
 */
export function publicPost(
  isPublicColumn: PgColumn | SQL,
  parentIdColumn: PgColumn | SQL,
  containerTypeColumn: PgColumn | SQL,
  groupIdColumn: PgColumn | SQL,
): SQL {
  return sql`(
    ${isPublicColumn}
    AND ${parentIdColumn} IS NULL
    AND ${containerTypeColumn} = 'group'
    AND EXISTS (
      SELECT 1 FROM groups g
      WHERE g.id = ${groupIdColumn}
        AND g.deleted_at IS NULL
        AND g.allow_public_posts
        AND (g.parent_id IS NULL OR g.audience = 'open')
    )
  )`;
}

/**
 * TRUE when the viewer may see an event's INSIDE — its discussion, who is
 * coming — and when it may be LISTED to them: a collection, the calendar, a
 * group's tab, search, "Mine begivenheder", the digest.
 *
 * An event hangs off one or more groups via `event_groups`. A non-private
 * event is listed to anyone who can see any of its groups; a private one needs
 * an EFFECTIVE membership in at least one of them. Derived from `groupVisible`
 * rather than restating it.
 *
 * "Effective" and not "active" for the same reason the group rule is: an event
 * is group content, and a parent group's admin who can read a sub-group's
 * posts but not the cover of its private event is a new incoherence in place
 * of the one `effective_memberships` removes.
 *
 * THE ATTENDEE ARM (OSO-785): a going/interested RSVP on a PUBLIC event lists
 * it and opens its discussion, member or not — so a sign-up through "Åben
 * tilmelding" lands in "Mine begivenheder" and can join the talk. `not_going`
 * or a withdrawn RSVP takes it away again, and so does the event stopping
 * being public. On a members-only event an RSVP opens nothing: a member who
 * answered and then left or was banned is a stranger again. Only `going` and
 * `interested` count — an attendance request (`requested`) or a `declined`
 * row opens nothing. RLS twin: `app_can_see_event`.
 *
 * THE LISTED ARM (`eventInvited`): an invite-only event opens to the people
 * on its invite list, private or not.
 */
export function eventListed(
  eventIdColumn: PgColumn | SQL,
  isPrivateColumn: PgColumn | SQL,
  viewerId: ViewerId,
  row?: EventRowColumns,
): SQL {
  // BOTH GROUP ARMS ARE DEFINER PROBES of the one event (2026-12-07). Read
  // inline, `event_groups` runs its RLS policy (`app_can_see_event OR
  // app_event_is_public`) on every row of the table once the planner hashes
  // the arm: 450 ms of a 2.2 s list on the launch evening.
  // `app_user_sees_event_groups` (drizzle/0184) is `groupVisible`, or with
  // `true` `effectiveMembership`, over the event's groups, for the viewer
  // PASSED IN: not always the session's (`publiclyVisibleEvents` asks for a
  // stranger inside a signed-in session; jobs pass a recipient). For a row
  // it finds, the policy's own group arm admits it, so no answer changes.
  const throughAnyGroup = sql`app_user_sees_event_groups(${eventIdColumn}, ${viewerId}::bigint, false)`;

  if (viewerId == null) {
    return sql`(NOT ${isPrivateColumn} AND ${throughAnyGroup})`;
  }

  const throughMembership = sql`app_user_sees_event_groups(${eventIdColumn}, ${viewerId}::bigint, true)`;

  // OSO-1643: a GROUPLESS event has no groups, so its group arms are false;
  // its inside is its organizers' and its attendees' (`eventAttendee`, which
  // reads the public arm a groupless event always holds). An invitation opens
  // nothing until the person answers (D6). RLS twin: `app_can_see_event`
  // (drizzle/0178), which branches the same way.
  return sql`(
    CASE WHEN ${isPrivateColumn}
      THEN ${throughMembership}
      ELSE (${throughAnyGroup} OR ${eventAttendee(eventIdColumn, viewerId, row)})
    END
    OR (${eventInvited(eventIdColumn, viewerId, row)} AND NOT ${grouplessEvent(eventIdColumn, row)})
    OR ${grouplessOrganizer(eventIdColumn, viewerId, row)}
  )`;
}

/**
 * THE EVENT ROW A PREDICATE IS ABOUT, when the caller already has it.
 *
 * Without it the event helpers re-read the event by id — `EXISTS (SELECT 1
 * FROM events evg WHERE evg.id = … AND evg.groupless)` and friends — and every
 * such read of `events` runs the `events_all` RLS policy again, whose
 * `app_event_visible` is a SECURITY DEFINER function the planner cannot
 * inline. OSO-1643 added enough of those self-reads that `eventViewerFactsFor`
 * and the "Alle" list cost seconds per page (2026-12-07). Reading the
 * columns off the row in hand is the same answer: the outer row was itself
 * read under the same policy in the same session, so the re-read finds it.
 *
 * Every column MUST belong to the same row as the event id passed beside it.
 * Leave it out where there is only an id (a post's `container_id`).
 */
export interface EventRowColumns {
  isPublic: PgColumn | SQL;
  isPrivate: PgColumn | SQL;
  groupless: PgColumn | SQL;
  listed: PgColumn | SQL;
  inviteOnly: PgColumn | SQL;
  authorId: PgColumn | SQL;
}

/** The aliases `eventRowSql` accepts — see `SqlAlias` for why a union. */
export type EventSqlAlias =
  | "evt" | "e" | "s" | "ema" | "sse" | "gae" | "lre" | "evp" | "sce" | "mve" | "pcv";

/** `EventRowColumns` for the drizzle `events` table, unaliased. */
export const EVENT_ROW: EventRowColumns = {
  isPublic: events.isPublic,
  isPrivate: events.isPrivate,
  groupless: events.groupless,
  listed: events.listed,
  inviteOnly: events.inviteOnly,
  authorId: events.authorId,
};

/** `EventRowColumns` for a string-aliased `events` row in a raw `sql` query. */
export function eventRowSql(alias: EventSqlAlias): EventRowColumns {
  // nosemgrep: theta-drizzle-sql-raw-dynamic -- `alias` is an EventSqlAlias, a union of string literals, so tsc refuses any other text
  const t = sql.raw(alias);
  return {
    isPublic: sql`${t}.is_public`,
    isPrivate: sql`${t}.is_private`,
    groupless: sql`${t}.groupless`,
    listed: sql`${t}.listed`,
    inviteOnly: sql`${t}.invite_only`,
    authorId: sql`${t}.author_id`,
  };
}

/**
 * OSO-1643: TRUE when the event may be HANDED OUT in a listing — "Alle", the
 * map, search, a group's tab, "Mine begivenheder". `eventListed`, plus the
 * one arm a listing has that the inside does not: a groupless event its
 * organizer put on Theta ("Vis på Theta", `events.listed`) is listed to
 * everybody but a person they removed — while its discussion and attendees
 * stay `eventListed`'s. `listed` implies `groupless` (a CHECK), so a group
 * event's listing is exactly `eventListed`.
 */
export function eventFindable(
  eventIdColumn: PgColumn | SQL,
  isPrivateColumn: PgColumn | SQL,
  viewerId: ViewerId,
  row?: EventRowColumns,
): SQL {
  const shown = row
    ? sql`${row.listed}`
    : sql`EXISTS (SELECT 1 FROM events evf WHERE evf.id = ${eventIdColumn} AND evf.listed)`;
  const onTheta =
    viewerId == null ? shown : sql`(${shown} AND NOT ${removedFromEvent(eventIdColumn, viewerId)})`;
  return sql`(${eventListed(eventIdColumn, isPrivateColumn, viewerId, row)} OR ${onTheta})`;
}

/** OSO-1643: the event has no groups (`events.groupless`). Self-contained, viewer-free. */
export function grouplessEvent(eventIdColumn: PgColumn | SQL, row?: EventRowColumns): SQL {
  if (row) return sql`${row.groupless}`;
  return sql`EXISTS (SELECT 1 FROM events evg WHERE evg.id = ${eventIdColumn} AND evg.groupless)`;
}

/**
 * OSO-1643: the viewer ORGANIZES this groupless event — its author, or a
 * co-organizer (`event_editors`) the organizers have not removed. They read
 * and write its discussion and moderate it (D6, D7). False for a group
 * event, whose organizers are its groups' business. The SQL twins are the
 * author and editor arms of `app_can_see_event` and `app_event_editor_ids`.
 */
export function grouplessOrganizer(
  eventIdColumn: PgColumn | SQL,
  viewerId: ViewerId,
  row?: EventRowColumns,
): SQL {
  if (viewerId == null) return sql`false`;
  if (row) {
    // COALESCE: a NULL author (deleted account) must read false, as the
    // EXISTS form does, not NULL.
    return sql`COALESCE(${row.groupless}
       AND (${row.authorId} = ${viewerId}
            OR (EXISTS (SELECT 1 FROM event_editors evoe
                         WHERE evoe.event_id = ${eventIdColumn} AND evoe.user_id = ${viewerId})
                AND NOT ${removedFromEvent(eventIdColumn, viewerId)})), false)`;
  }
  return sql`EXISTS (
    SELECT 1 FROM events evo
     WHERE evo.id = ${eventIdColumn}
       AND evo.groupless
       AND (evo.author_id = ${viewerId}
            OR (EXISTS (SELECT 1 FROM event_editors evoe
                         WHERE evoe.event_id = evo.id AND evoe.user_id = ${viewerId})
                AND NOT ${removedFromEvent(sql`evo.id`, viewerId)}))
  )`;
}

/**
 * OSO-1643 (D8): the organizers took this viewer off the event. Read under
 * the viewer's own RLS, whose `event_removals` policy admits their own row.
 */
export function removedFromEvent(eventIdColumn: PgColumn | SQL, viewerId: number): SQL {
  return sql`EXISTS (SELECT 1 FROM event_removals evr
                      WHERE evr.event_id = ${eventIdColumn} AND evr.user_id = ${viewerId})`;
}

/**
 * THE LISTED ARM (invite-only events, drizzle/0124): the viewer's own e-mail
 * is on the invite list of an event that is invite-only RIGHT NOW. It opens
 * the event — page, discussion, "Mine begivenheder" — private or not, member
 * or not: the organisers invited this person by name, outside Theta, and the
 * invitation is no use if the event 404s for them.
 *
 * Only a signed-in, ACTIVE, non-staged, undeleted account counts, matched on
 * `lower(btrim(users.email))`: an unverified account has not proved the
 * address, and an invitation to an address is not an invitation to whoever
 * typed it into a signup form. Turning `invite_only` off withdraws the arm;
 * the list itself is kept until it is purged.
 *
 * IT ASKS `app_user_is_invited` (drizzle/0184), the RLS twin
 * `app_viewer_is_invited` for the viewer passed in (2026-12-07). It
 * used to read `event_invitees` inline, under the viewer's RLS — and that
 * policy is `app_can_manage_event(event_id) OR <own address>`, so the planner
 * hashed the lookup and ran `app_can_manage_event` on EVERY invitation row
 * before matching the address: 318 rows, 1.2 s of a 2.2 s event list on the
 * launch evening. The twin is SECURITY DEFINER and probes
 * `event_invitees (event_id, email)` for the one event; same rule (an active,
 * non-staged, undeleted account; `lower(btrim(email))`; invite-only now), and
 * by construction the same answer `app_event_visible` and `app_can_see_event`
 * give. With the row in hand the cheap `invite_only` column goes first, so
 * only an invite-only event pays for the call.
 */
export function eventInvited(
  eventIdColumn: PgColumn | SQL,
  viewerId: ViewerId,
  row?: EventRowColumns,
): SQL {
  if (viewerId == null) return sql`false`;
  if (row) return sql`(${row.inviteOnly} AND app_user_is_invited(${eventIdColumn}, ${viewerId}::bigint))`;
  return sql`app_user_is_invited(${eventIdColumn}, ${viewerId}::bigint)`;
}

/**
 * THE ATTENDEE ARM: the viewer has said they are going or interested to an
 * event that is PUBLIC right now (`eventPublic`). Only a public event can be
 * signed up for by a non-member, so only a public event is opened by an RSVP —
 * an RSVP left behind by somebody who has since left or been banned from a
 * members-only event's group opens nothing, and neither does one on an event
 * whose groups turned public events off or are all gone. Self-contained (it
 * reads the event row), so it is safe on its own in `postReadable`.
 */
export function eventAttendee(
  eventIdColumn: PgColumn | SQL,
  viewerId: ViewerId,
  row?: EventRowColumns,
): SQL {
  if (viewerId == null) return sql`false`;
  if (row) {
    return sql`(EXISTS (
    SELECT 1 FROM event_rsvps ear
    WHERE ear.event_id = ${eventIdColumn}
      AND ear.user_id = ${viewerId}
      AND ear.status IN ('going', 'interested')
  ) AND ${eventPublic(eventIdColumn, row.isPublic, row.isPrivate, row)}
    AND NOT ${removedFromEvent(eventIdColumn, viewerId)})`;
  }
  return sql`EXISTS (
    SELECT 1 FROM event_rsvps ear
      JOIN events eae ON eae.id = ear.event_id
    WHERE ear.event_id = ${eventIdColumn}
      AND ear.user_id = ${viewerId}
      AND ear.status IN ('going', 'interested')
      AND ${eventPublic(sql`eae.id`, sql`eae.is_public`, sql`eae.is_private`)}
      AND NOT ${removedFromEvent(sql`eae.id`, viewerId)}
  )`;
}

/**
 * TRUE when the event is PUBLIC — OSO-785, modelled on `publicPost`: openable
 * by anyone with the link although its groups are private or Skjult. RLS twin:
 * `app_event_is_public()` (drizzle/0101). Viewer-independent.
 *
 *   · a hosting group that is top-level or `open` (OSO-1452, P9): a
 *     members-only sub-group hosts no public event.
 *   · `is_public AND NOT is_private` — `is_private` wins; the two columns are
 *     not each other's inverse, and no row was backfilled.
 *   · a live hosting group with `allow_public_posts` — the group's kill switch
 *     for public posts is the kill switch for public events: turning it off in
 *     every hosting group makes the event members-only again at once.
 *   · OR the event is GROUPLESS (OSO-1643, D2): anybody with the link opens
 *     it. The explicit flag, never "no live group": an event whose groups were
 *     all deleted has none either and must stay invisible.
 */
export function eventPublic(
  eventIdColumn: PgColumn | SQL,
  isPublicColumn: PgColumn | SQL,
  isPrivateColumn: PgColumn | SQL,
  row?: EventRowColumns,
): SQL {
  // The group test is `app_event_is_public` itself, the RLS twin (definer,
  // index probes for the one event), behind the two cheap columns. Read
  // inline, `event_groups`' RLS policy ran on every row of the table once the
  // planner hashed the EXISTS: 410 ms of a 2.2 s list (2026-12-07).
  return sql`((
    ${isPublicColumn}
    AND NOT ${isPrivateColumn}
    AND app_event_is_public(${eventIdColumn})
  ) OR ${grouplessEvent(eventIdColumn, row)})`;
}

/**
 * TRUE when the viewer may OPEN an event — `GET /events/{id}`, its page, its
 * link preview and Open Graph card, its cover. `eventListed` OR the public
 * arm. RLS twin: `app_event_visible()`.
 *
 * LINK-ONLY, like `publicPost` and OSO-932's `groupExists`/`groupListed`: a
 * public event whose only route to a viewer is `eventPublic` is OPENED here
 * and LISTED nowhere, and its discussion and attendees stay `eventListed`'s.
 * So this is for a read BY ADDRESS; anything that enumerates events takes
 * `eventListed`.
 */
export function eventVisible(
  eventIdColumn: PgColumn | SQL,
  isPrivateColumn: PgColumn | SQL,
  isPublicColumn: PgColumn | SQL,
  viewerId: ViewerId,
  row?: EventRowColumns,
): SQL {
  return sql`(${eventListed(eventIdColumn, isPrivateColumn, viewerId, row)}
    OR ${eventPublic(eventIdColumn, isPublicColumn, isPrivateColumn, row)})`;
}

/**
 * A post's container — the arm `postVisible` structurally cannot carry.
 *
 * `postVisible` is `groupVisible` over the denormalised `posts.group_id`, and
 * that column is deliberately copied onto EVERY post, "including posts inside
 * an event, so that 'may this viewer see this post' is ONE predicate against
 * ONE column and never a join through the container" (see the header on
 * `posts` in src/db/schema/posts.ts).
 *
 * FOR AN EVENT POST THAT IS NOT THE WHOLE RULE, and the gap is a real leak.
 * An event hangs off one or more groups and carries `is_private` of its own,
 * so `eventVisible` can be NARROWER than `groupVisible` of the group the
 * discussion is filed under — exactly one shape, and it is a shape the product
 * produces on purpose: a PRIVATE event hosted by a PUBLIC group.
 *
 *     groupVisible(discussionGroup)  =  dg is public  OR  effectiveMembership(dg)
 *     eventVisible(private event)    =  effectiveMembership(any hosting group)
 *
 * The membership arm implies `eventVisible`; the "dg is public" arm does not.
 * So every reader that keys on the denormalised `group_id` alone — the thread
 * bodies, the reaction list, the group gallery, the media ACL — served a
 * private event's discussion, its authors' names and its files to ANONYMOUS,
 * while every `/events/*` route answered 404 to the same principal. It was
 * MEASURED that way: `GET /api/v1/events/{E}` 404, `GET /api/v1/posts/{root}`
 * 404, `GET /api/v1/posts/{root}/comments` 200 with the body.
 *
 * One statement of the rule, not two: this function does NOT restate what makes
 * an event visible. It DELEGATES to
 * `eventListed` above — the rule `src/data/events.ts` applies to the
 * discussion's own reads, alongside the same `deleted_at IS NULL` — because a
 * container predicate that disagreed with `/events/*` would only move the leak
 * rather than close it. `eventListed` and not `eventVisible`: a PUBLIC event
 * (OSO-785) opens its page to anybody with the link, not its discussion.
 *
 * How to use it: `postVisible` AND this, on every read that resolves a post or
 * anything
 * hanging off one. `postReadable` below is the pair, and is what a new caller
 * should reach for; the two halves are exported separately only because the
 * FEEDS hard-filter `container_type = 'group'` and need the group half alone.
 * A feed renders group posts and nothing else, so its rule is the STRONGER
 * one — `content.ts#feedContainerSql` — and it implies this predicate; that
 * is also why the two `?ifChanged=` fingerprints watch through it and not
 * through this one (a member of the private event may READ the row, and the
 * row is still not on the page, so watching it moves a token §1.10 says must
 * not move).
 *
 * THE FLAG QUEUE IS NOT ONE OF THEM, and used to be listed here as if it
 * were. `hydrateFlaggedContent` hard-filtered the container and so returned
 * NOTHING for a flag raised inside an event discussion — the moderator's
 * queue row carried `content: null` and the verdict was cast unseen. It
 * carries this predicate now, so an event post is admitted on exactly the
 * terms `/events/*` admits it.
 *
 * Cost: nothing at all for a group post — `container_type = 'group'` is a
 * column test that short-circuits the `OR`, and group posts are ~100% of the
 * corpus. An event post costs one index probe on `events(id)` plus what
 * `eventListed` costs.
 *
 * The alias is `pcv` — deliberately not `g`, `em`, `cp`, `eg` or any of the
 * three-letter aliases `src/data/media.ts` uses, because an alias reused
 * across nesting levels SHADOWS the outer one and `x.id = x.id` is always
 * true. See the alias-discipline note in that file.
 */
export function postContainerVisible(
  containerTypeColumn: PgColumn | SQL,
  containerIdColumn: PgColumn | SQL,
  viewerId: ViewerId,
): SQL {
  return sql`(
    ${containerTypeColumn} = 'group'
    OR EXISTS (
      SELECT 1 FROM events pcv
       WHERE pcv.id = ${containerIdColumn}
         AND pcv.deleted_at IS NULL
         AND ${eventListed(sql`pcv.id`, sql`pcv.is_private`, viewerId, eventRowSql("pcv"))}
    )
  )`;
}

/**
 * TRUE when the viewer may see this post — its group AND its container.
 *
 * THE ONE TO REACH FOR. `postVisible` alone is not the rule for a post whose
 * container is an event; see the header on `postContainerVisible` for what it
 * misses and what that cost. A reader that resolves a post row, or a row that
 * hangs off one (an attachment, a comment, a reaction, a poll), applies this.
 *
 * AN ATTENDEE STANDS IN FOR THE GROUP HALF (OSO-785): somebody going to a
 * PUBLIC event without being a member — "Åben tilmelding" — reads its
 * discussion though its group is private (`eventAttendee` asks the public
 * arm itself). So does the organizer of a GROUPLESS event (OSO-1643), whose
 * discussion is filed under a host group nobody is a member of — and which
 * `postVisible` therefore admits to nobody. The container half still applies,
 * so the arm opens nothing `eventListed` refuses (a private event, a deleted
 * one). RLS agrees: `posts_all` asks `app_can_see_event` for an event post.
 */
export function postReadable(
  groupIdColumn: PgColumn | SQL,
  containerTypeColumn: PgColumn | SQL,
  containerIdColumn: PgColumn | SQL,
  viewerId: ViewerId,
  /**
   * OSO-2326: the row's own id. Given, a "Nyheder fra Theta" post or comment
   * is readable on `thetaNewsReadable`'s terms; left out, the reader keeps
   * them out, which is what a listing that is not about them wants (a
   * profile's post count, the digest).
   */
  postIdColumn?: PgColumn | SQL,
): SQL {
  const groupHalf =
    viewerId == null
      ? postVisible(groupIdColumn, viewerId)
      : sql`(${postVisible(groupIdColumn, viewerId)}
          OR (${containerTypeColumn} = 'event' AND (${eventAttendee(containerIdColumn, viewerId)}
              OR ${grouplessOrganizer(containerIdColumn, viewerId)})))`;
  const readable = sql`(${groupHalf} AND ${postContainerVisible(
    containerTypeColumn,
    containerIdColumn,
    viewerId,
  )})`;
  if (postIdColumn === undefined) return readable;
  return sql`(${readable} OR ${thetaNewsReadable(postIdColumn, groupIdColumn, viewerId)})`;
}

/**
 * NYHEDER FRA THETA (OSO-2326, D7) — TRUE when the row is a Nyt post, or a
 * comment under one, that this viewer may read: anybody signed in once its
 * root's `publish_at` has passed, a site admin (`users.admin`) before then,
 * and signed out the published root alone, unless it is held.
 *
 * Every Nyt post is filed under the one hidden `theta_news` system group
 * (drizzle/0209), whose members are nobody, so `groupVisible` admits it to
 * nobody and this is the whole rule for it. The RLS twin is
 * `app_theta_news_post_open`, which the `posts_theta_news` policy reads.
 *
 * THE VIEWER IS PASSED, not read from `app.user_id`, for the reason every
 * predicate here takes one: a caller asks about somebody other than the
 * transaction's viewer, and `data/media.ts` asks about the ANONYMOUS viewer
 * inside a signed-in request to decide a file's public tier. A site admin
 * opening a scheduled post must not make its pictures public.
 *
 * Costs nothing for any other row: the group test is an equality against a
 * once-per-statement subquery, and the walk is reached only for a row in the
 * Nyt group. The walk is `rootPostIdSql`'s (src/data/thread.ts).
 */
export function thetaNewsReadable(
  postIdColumn: PgColumn | SQL,
  groupIdColumn: PgColumn | SQL,
  viewerId: ViewerId,
): SQL {
  if (viewerId == null) {
    /**
     * SIGNED OUT: A PUBLISHED ROOT, NOT HELD (review round 2). Comments are
     * for signed-in readers, as a public group post's are (OSO-695/OSO-931),
     * and a held root answers nobody signed out (`heldPostVisible`), so its
     * files must not be public either: the media tier is this, asked for
     * nobody (`modules/media/tier.ts`).
     */
    return sql`(${groupIdColumn} = (SELECT app_theta_news_group_id())
      AND EXISTS (SELECT 1 FROM posts tnr JOIN theta_news_posts tnp ON tnp.post_id = tnr.id
                   WHERE tnr.id = ${postIdColumn} AND tnr.parent_id IS NULL
                     AND tnr.hidden_at IS NULL AND tnp.publish_at <= now()))`;
  }
  const admin = sql` OR EXISTS (SELECT 1 FROM users tnu
                 WHERE tnu.id = ${viewerId} AND tnu.admin AND tnu.deleted_at IS NULL)`;
  return sql`(${groupIdColumn} = (SELECT app_theta_news_group_id())
    AND (EXISTS (
      WITH RECURSIVE tnup AS (
        SELECT tnr.id, tnr.parent_id FROM posts tnr WHERE tnr.id = ${postIdColumn}
        UNION ALL
        SELECT tnr.id, tnr.parent_id FROM posts tnr JOIN tnup ON tnr.id = tnup.parent_id
      )
      SELECT 1 FROM tnup JOIN theta_news_posts tnp ON tnp.post_id = tnup.id
       WHERE tnup.parent_id IS NULL AND tnp.publish_at <= now()
    )${admin}))`;
}

/**
 * MODERATION, AS A PREDICATE — "does this viewer moderate that group?"
 *
 * The SQL twin of `modules/groups/access.ts#canModerate`, and it is derived
 * from the same two sources that function reads rather than restated:
 *
 *   · `effective_memberships.effective_role` — the column drizzle/0010 defines
 *     as "the role for AUTHORISATION … (access.ts#effectiveRole)", so an
 *     active admin/moderator AND the admin a parent group's admin inherits
 *     over a sub-group are both in it, and a `pending`/`invited`/`banned` row
 *     is not. It is the same column `app_is_group_moderator()` reads in the
 *     RLS policies (drizzle/0017), so the two layers cannot disagree.
 *
 *   · NOT PLATFORM STAFF. It used to be a `sql\`true\`` branch on
 *     `viewer.isStaff`, matching a `canModerate` that granted staff
 *     everywhere; both arms went with OSO-517 (a site admin is an ordinary
 *     user in a group they hold no role in), and this is the same rule
 *     `canModerate` states in TypeScript, restated per row.
 *
 * IT IS NOT A VISIBILITY RULE AND MUST NOT BE USED AS ONE. Moderating a group
 * you cannot see is not a thing: pair it with `groupVisible`, exactly as
 * `heldPostVisible` below does.
 */
export function moderatesGroup(
  groupIdColumn: PgColumn | SQL,
  viewer: { id: ViewerId },
): SQL {
  if (viewer.id == null) return sql`false`;

  return sql`EXISTS (
    SELECT 1 FROM effective_memberships em
    WHERE em.group_id = ${groupIdColumn}
      AND em.user_id = ${viewer.id}
      AND em.effective_role IN ('admin', 'moderator')
  )`;
}

/**
 * A post held for review — visible to its AUTHOR and to a MODERATOR, to nobody
 * else, and never a reason to widen the group rule.
 *
 * `approval_mode` holds a new post or comment by setting `hidden_at` and
 * raising an automatic flag ("Afventer godkendelse"); `POST /flags/{id}/hide-
 * post` sets the same column by a moderator's hand. Either way the row is not
 * gone — it is WITHDRAWN FROM CIRCULATION — and two principals still have to
 * be able to read it: the person who wrote it, and the person who has to
 * decide about it.
 *
 * THIS IS THE RULE `/posts/{id}` ALREADY APPLIES, LIFTED OUT OF THE HANDLER.
 * `routes/v1/posts.ts` spells it twice as `subject.hiddenAt && !isAuthor &&
 * !viewer.canModerate -> 404`, and `routes/v1/moderation.ts` copies it a third
 * time for the flag write. Those are single-row reads that can afford a
 * TypeScript branch; a COLLECTION cannot — it needs the same answer per row,
 * inside the query — and writing "author or moderator" a fourth time in SQL is
 * how the collection and the address drift apart.
 *
 * IT IS NOW THE FEED RULE TOO — OSO-582 REVERSED THAT, DELIBERATELY.
 *
 * What this header used to say, and why it said it: `feedItemPredicateSql`
 * hard-filtered `hidden_at IS NULL` for every principal and "must keep doing
 * so", on two grounds. One, three partial indexes carry that exact predicate
 * (`posts_feed_group_created_idx`, `posts_feed_group_pinned_created_idx`,
 * `posts_feed_group_pinned_bumped_idx` — drizzle/**0007**, not 0006 as this
 * comment said before a renumbering; they are still there and still say
 * `hidden_at IS NULL`). Two, "a feed that showed a moderator held posts among
 * live ones would be a queue nobody asked for".
 *
 * The second is what the reporter asked to change, and the change answers it
 * rather than ignoring it: a held row is not shown AMONG live ones, it is
 * shown DIMMED and marked `Skjult`, so it reads as "this is not out there"
 * rather than as work queued for you — and its author, who could previously
 * watch their own post evaporate with no explanation anywhere, sees where it
 * went.
 *
 * THE FIRST IS A REAL COST, MEASURED, AND DELIBERATELY NOT PAID FOR. Postgres
 * can no longer prove that a feed query implies `hidden_at IS NULL`, so the
 * three partial indexes stop covering it. On a 400-post single-group fixture
 * `EXPLAIN ANALYZE` went from an `Index Scan using
 * posts_feed_group_pinned_created_idx` reading 20 rows in 0.35 ms to a `Seq
 * Scan` + top-N heapsort reading 400 in 5 ms — the planner's call at that
 * size, not a hard loss of the index: `test/feed-plan.test.ts`, which seeds a
 * corpus, QUADRUPLES it and asserts both "no Seq Scan on posts" and a row
 * bound that does not grow, still passes. So the fallback is a wider index
 * scan plus a filter once the table is big enough to want one.
 *
 * No index was added, because production is ~50 users and ~200 posts and an
 * index that indexes nothing is a write cost and a line of schema to keep
 * true. When the corpus stops being tiny, the fix is three replacements
 * partial on `deleted_at IS NULL AND parent_id IS NULL AND container_type =
 * 'group'` alone — the query still carries those three verbatim, so nothing in
 * `src/data/content.ts` has to move — and the three that are there now can go
 * in the same migration, since nothing can use them any more.
 *
 * WHAT IT IS STILL NOT:
 *
 *   · NOT a licence to INTERACT. `src/data/reactions.ts` filters `hidden_at IS
 *     NULL` for everyone on purpose — the author and a moderator may SEE a
 *     held post and neither may react to it or vote in its poll. A caller that
 *     admits a held row therefore has to withdraw those affordances from its
 *     `can` block in the same breath (D11), or it publishes a lie.
 *
 *   · NOT the visibility rule. It answers only "is the hold a reason to hide
 *     this row from THIS viewer". `groupVisible`/`postReadable` still decide
 *     whether the row is theirs to see at all, and this is ANDed with them.
 */
export function heldPostVisible(
  hiddenAtColumn: PgColumn | SQL,
  /**
   * `posts.staff_hidden_at` (OSO-1595): a hide by Theta's staff. The author
   * still reads it; the group's moderators do not, because the verdict is not
   * theirs to review or undo.
   */
  staffHiddenAtColumn: PgColumn | SQL,
  authorIdColumn: PgColumn | SQL,
  groupIdColumn: PgColumn | SQL,
  viewer: { id: ViewerId },
  /**
   * The row's container, for readers that serve an event's posts: there the
   * moderators of EVERY group the event is shared in are one team
   * (`eventPostViewer`), not only the group the post is filed under.
   */
  container?: { type: PgColumn | SQL; id: PgColumn | SQL },
): SQL {
  const notHeld = sql`${hiddenAtColumn} IS NULL`;
  if (viewer.id == null) return notHeld;

  const eventModerator = container
    ? sql`
    OR (${container.type} = 'event' AND ${moderatesEvent(container.id, viewer)})`
    : sql``;
  return sql`(${notHeld}
    OR ${authorIdColumn} = ${viewer.id}
    OR (${staffHiddenAtColumn} IS NULL AND (${moderatesGroup(groupIdColumn, viewer)}${eventModerator})))`;
}

/**
 * A moderator or admin of ANY group the event is shared in — or, for a
 * GROUPLESS event, one of its organizers (OSO-1643, D7).
 */
export function moderatesEvent(
  eventIdColumn: PgColumn | SQL,
  viewer: { id: ViewerId },
): SQL {
  if (viewer.id == null) return sql`false`;

  return sql`(EXISTS (
    SELECT 1 FROM app_event_group_rules(${eventIdColumn}) eg
      JOIN effective_memberships em ON em.group_id = eg.group_id
     WHERE em.user_id = ${viewer.id}
       AND em.effective_role IN ('admin', 'moderator')
  ) OR ${grouplessOrganizer(eventIdColumn, viewer.id)})`;
}

/**
 * THE TABLE ALIASES THE RAW-SQL HELPERS MAY WRITE INTO A QUERY (OSO-1616).
 * `sql.raw(alias)` is SQL text, so the helpers that take one take only these
 * literals: a `string` from anywhere else does not compile. A query with a
 * new alias adds it here.
 */
export type SqlAlias =
  | "p" | "pp" | "bp" | "rp" | "up" | "c" | "child" | "pst"
  | "m" | "m2" | "msg" | "rm" | "am" | "am2" | "bkr";

/**
 * The raw-SQL twin of `heldPostVisible`, for the string-aliased queries in
 * `data/content.ts` (`p`, `c`, `tr`, …) — exactly what `publishedSql` is to
 * `publishedRow`, and for the same reason: those queries are `sql` templates
 * over aliases, not drizzle column references.
 *
 * IT DELEGATES rather than restating the predicate. The whole point of
 * `heldPostVisible` is that "author OR moderates the group" is written once;
 * a twin that spelled it again in raw SQL would be the fourth copy its own
 * header warns about.
 */
export function heldPostVisibleSql(
  alias: SqlAlias,
  viewerId: ViewerId,
  /** Pass for a reader that serves event rows — see `heldPostVisible`. */
  opts: { events?: boolean } = {},
): SQL {
  // nosemgrep: theta-drizzle-sql-raw-dynamic -- `alias` is a SqlAlias, a union of string literals, so tsc refuses any other text
  const t = sql.raw(alias);
  return heldPostVisible(
    sql`${t}.hidden_at`,
    sql`${t}.staff_hidden_at`,
    sql`${t}.author_id`,
    sql`${t}.group_id`,
    { id: viewerId },
    opts.events ? { type: sql`${t}.container_type`, id: sql`${t}.container_id` } : undefined,
  );
}

/**
 * Published — OSO-490 §4: "post now, publish when the transcode lands".
 *
 * `posts.published_at` / `messages.published_at` is NULL while the row waits
 * on a video transcode (or carries one that failed). Such a row is rendered
 * for its AUTHOR ONLY — dimmed, with a placeholder — and for nobody else,
 * through every read, every count and every `?ifChanged=` token.
 *
 * NOT A SECURITY BOUNDARY, A RENDERING ONE. RLS decides who MAY read the row;
 * this decides whether it is on the page yet. It is ANDed beside
 * `groupVisible` / `conversationReadable`, never instead of them.
 *
 * This is the predicate migration 0033's header referred to as "threaded
 * through the read predicates in src/data alongside `groupVisible`" — the
 * header anticipated this slice, and a migration that has run is not edited.
 *
 * The anonymous viewer authored nothing, so for them it is the bare
 * `IS NOT NULL` — exactly as `heldPostVisible` treats `hidden_at`.
 */
export function publishedRow(
  publishedAtColumn: PgColumn | SQL,
  authorIdColumn: PgColumn | SQL,
  viewer: { id: ViewerId },
): SQL {
  const isPublished = sql`${publishedAtColumn} IS NOT NULL`;
  if (viewer.id == null) return isPublished;
  return sql`(${isPublished} OR ${authorIdColumn} = ${viewer.id})`;
}

/**
 * The raw-SQL twin of `publishedRow`, for the string-aliased queries in
 * `data/content.ts` and `data/dms.ts` (`p`, `c`, `m`, …). Same predicate,
 * same anonymous rule.
 */
export function publishedSql(alias: SqlAlias, viewerId: ViewerId): SQL {
  // nosemgrep: theta-drizzle-sql-raw-dynamic -- `alias` is a SqlAlias, a union of string literals, so tsc refuses any other text
  const isPublished = sql`${sql.raw(alias)}.published_at IS NOT NULL`;
  if (viewerId == null) return isPublished;
  // nosemgrep: theta-drizzle-sql-raw-dynamic -- `alias` is a SqlAlias, a union of string literals, so tsc refuses any other text
  return sql`(${isPublished} OR ${sql.raw(alias)}.author_id = ${viewerId})`;
}

/**
 * WHICH REPORTS ARE IN A GROUP'S QUEUE: those filed under it, and — since an
 * event post belongs to its event (2026-10-07) — every report on a post in an
 * event shared in it. The moderators of all those groups are one team: each
 * sees the report, and whichever of them settles it settles it for all (one
 * row, one status). The pending badge counts by the same rule.
 */
export function flagInGroupQueue(flagGroupId: SQL | PgColumn, flagPostId: SQL | PgColumn, groupId: SQL | number): SQL {
  return sql`(${flagGroupId} = ${groupId} OR EXISTS (
    SELECT 1 FROM posts qp
      JOIN event_groups qeg ON qeg.event_id = qp.container_id
     WHERE qp.id = ${flagPostId}
       AND qp.container_type = 'event'
       AND qeg.group_id = ${groupId}
  ))`;
}

/**
 * The `posts p` predicate that drops the viewer's own posts from the unread
 * count (OSO-429). Anonymous posts included: `author_id` is still the writer,
 * and the writer knows what they wrote. Moved here from src/data/groups.ts so
 * test/hot-statements-raw.test.ts can pin the raw `groupActivityMarker` to it.
 */
export function ownPostExcluded(viewerId: number | null): SQL<boolean> {
  if (viewerId == null) return sql<boolean>`true`;
  return sql<boolean>`(p.author_id IS NULL OR p.author_id <> ${viewerId})`;
}
