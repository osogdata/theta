import type { DataContext } from "../../data/context.ts";
import { contentRepo, eventsRepo, notificationsRepo, reactionsRepo, usersRepo } from "../../data/index.ts";
import {
  applyMentionLabels,
  mentionLabelsFor,
  type MentionLabels,
} from "../content/mention-text.ts";
import type {
  NotificationGroupRow,
  NotificationRow,
  PushSubscriptionRow,
  PreferencesRow,
  GroupOverrideRow,
} from "../../data/notifications.ts";
import type { UserSummary } from "../../schemas/user.ts";
import type {
  GroupNotificationOverride,
  Notification,
  NotificationPreferences,
  PushSubscription,
} from "../../schemas/notifications.ts";
import {
  groupOverrideCapabilities,
  notificationCapabilities,
  preferencesCapabilities,
  pushSubscriptionCapabilities,
} from "./capabilities.ts";
import { groupSummary } from "../groups/serialize.ts";
import { mediaUrlV1VariantOrNull } from "../media/sign-url.ts";
import { SQUARE_VARIANT_2X } from "../media/variants.ts";
import { publicTierSet } from "../media/tier.ts";
import { legacyMediaIds, relocateEmojiUrl } from "../media/relocate.ts";
import { notificationExcerpt, renderNotification, type RenderInput } from "./render.ts";
import { appUrl } from "../mail/templates.ts";
import { muteCategoryFor, NOTIFICATION_TYPES, THETA_LOGO_PATH, THETA_NAME, wireNameFor } from "./types.ts";

/**
 * ASSEMBLING A PAGE OF THE BELL — BATCHED, NEVER PER ROW
 *
 * One page is at most `limit` collapsed rows, and each collapsed row names up
 * to a hundred notifications and up to a hundred actors. Resolving any of that
 * per row is the N+1 that `src/modules/content/assemble.ts` exists to
 * prevent on the feed, on an endpoint the survey found being polled every five
 * seconds by every visible tab.
 *
 * So the whole page is four reads, and their cost is bounded by the page size
 * rather than by the number of rows in it:
 *
 *   1. the collapsed groups           (`notificationCollapsedPage`, one query)
 *   2. the RAW rows behind them       (`notificationMemberActorsByIds`, the
 *      page's one read of `posts`, then `notificationsByIds` for the primaries)
 *   3. the actors                     (`usersRepo.userSummariesByIds`)
 *   4. the groups they name           (`visibleGroupSummariesByIds`), then
 *      their covers' tier            (`publicTierSet`, memoised per id)
 *   5. the people the EXCERPTS mention, only when one of them does
 *      (`contentRepo.lookupUserIds` — OSO-445)
 *   6. what the page's `reaction` rows were reacted with, only when it has
 *      one (`reactionsRepo.reactionEmojisByPost` — OSO-1590)
 *
 * STEP 5 IS BATCHED FOR THE SAME REASON AS THE OTHER FOUR, and skipped
 * entirely when no excerpt on the page names anybody — which is most pages.
 * `Theta::Mentions` made the same split for the same reason, and said so:
 * this endpoint is polled, so a lookup hidden inside a per-row rewrite is one
 * query per row per poll per viewer.
 *
 * STEP 3 IS `usersRepo.userSummariesByIds` AND NOT A SECOND BATCHED IDENTITY
 * READER. It is the one function four domains share, it applies `displayName()`
 * exactly once (ruling O-21, so a nameless row reads `Bruger 42` rather than
 * blank), and it builds the avatar from the label rather than from the handle.
 * Writing a local one here is how the notification actor's name comes to be
 * spelled differently from the same person's name on their own post.
 *
 * STEP 2 IS THE RAW ROWS AND MUST BE. `resolveIdentity` re-checks
 * `posts.is_anonymous` PER ROW, and the members of one collapsed group point
 * at different posts — see `notificationsByIds`.
 */

/**
 * One page of the bell.
 *
 * The rows come back in the order the page query produced them; nothing here
 * re-sorts, because the cursor was minted against that order.
 */
export async function serializeNotificationPage(
  ctx: DataContext,
  groups: readonly NotificationGroupRow[],
): Promise<Notification[]> {
  if (groups.length === 0) return [];

  /**
   * FULL ROWS FOR THE PRIMARIES, TWO INTEGERS FOR EVERYBODY ELSE.
   *
   * The rendered sentence, the link, the excerpt and the group all come off
   * the PRIMARY of each collapsed row, and there are at most `limit` of those.
   * The other members contribute exactly one fact each — who their actor is —
   * so fetching them as full rows joined to `users` and `posts` read up to
   * `limit x NOTIFICATION_GROUP_MEMBER_LIMIT` = ten thousand wide rows to use
   * one column of them, four times a minute per open tab.
   */
  const primaryIds = groups.map((g) => g.primaryId);
  const otherMemberIds = groups.flatMap((g) =>
    g.memberIds.filter((id) => id !== g.primaryId),
  );

  // The members first, the primaries among them: this is the page's one read
  // of `posts`, and the wide read takes what it needs about them from it.
  const memberActors = await notificationsRepo.notificationMemberActorsByIds(
    ctx,
    [...primaryIds, ...otherMemberIds],
    primaryIds,
  );
  const memberById = new Map(memberActors.map((r) => [r.id, r]));
  const primaryRows = await notificationsRepo.notificationsByIds(ctx, primaryIds, memberById);

  const primaryById = new Map<number, NotificationRow>(
    primaryRows.map((r) => [r.id, r]),
  );
  const actorByMemberId = new Map<number, number | null>(
    memberActors.map((r) => [r.id, r.actorId]),
  );

  /**
   * ACTORS ARE COLLECTED AFTER `resolveIdentity`, NOT BEFORE.
   *
   * A row whose subject post is anonymous NOW has had its `actorId` set to
   * null by the repository, so it is simply not in this list and no lookup is
   * done for it. Collecting from the pre-resolution rows would fetch the
   * author's name and avatar and rely on the serializer below to remember not
   * to use them.
   */
  const folded = groups.map((group) =>
    foldActors(group, primaryById.get(group.primaryId)?.actorId ?? null, actorByMemberId),
  );

  /**
   * ONLY THE ACTORS THAT CAN BE RENDERED ARE LOOKED UP.
   *
   * A row shows its primary's actor and at most two others, so summarising
   * every distinct actor of every collapsed row was up to ten thousand ids in
   * one `IN` list to render two hundred names. `ACTOR_LOOKUP_HEAD` is the
   * slack: `others` drops ids whose account has since been DELETED, so a few
   * more than two are fetched per row and the two that render are the first
   * two that resolve. A row whose eight newest distinct actors have all
   * deleted their accounts shows fewer faces — `uniqueActorCount` is still
   * right, because it is counted from the fold above and not from this map.
   */
  const actorIds = [
    ...primaryRows.map((r) => r.actorId).filter((id): id is number => id != null),
    ...folded.flatMap((f) => f.otherIds.slice(0, ACTOR_LOOKUP_HEAD)),
  ];
  /**
   * GROUP SUMMARIES COME FROM THE PRIMARIES ONLY, because the group stanza is
   * the primary's — `serializeOne` reads `primary.groupId` and nothing else.
   */
  const groupIds = primaryRows
    .map((r) => r.groupId)
    .filter((id): id is number => id != null);

  const reactedPostIds = primaryRows
    .filter((r) => r.postId != null && memberById.get(r.id)?.subjectPost?.reactionsReadable)
    .map((r) => r.postId!);

  const [actors, groupSummaries, mentionLabels, linkedEvents, reactionEmojis] = await Promise.all([
    usersRepo.userSummariesByIds(ctx, actorIds),
    notificationsRepo.visibleGroupSummariesByIds(ctx, groupIds),
    mentionLabelsFor(
      primaryRows
        .map((r) => notificationExcerpt(r.notificationType, r.data))
        .filter((e) => e !== null),
      { byIds: (ids) => contentRepo.lookupUserIds(ctx, ids) },
    ),
    linkedEventIds(ctx, primaryRows),
    reactionsRepo.reactionEmojisByPost(ctx, reactedPostIds),
  ]);
  // Signed exactly when the tier says so, as search's `groupCoverImageUrl`;
  // a custom emoji's stored URL the same way, as `serializeReactions`.
  const publicCovers = await publicTierSet(ctx, [
    ...[...groupSummaries.values()].map((g) => g.coverImageId),
    ...legacyMediaIds([...reactionEmojis.values()].flat().map((e) => e.url)),
  ]);

  const out: Notification[] = [];
  for (const [index, group] of groups.entries()) {
    const primary = primaryById.get(group.primaryId);
    // Unreachable in one transaction: the page query and `notificationsByIds`
    // read the same rows under the same predicate. Skipping rather than
    // throwing means a row deleted between them costs a line, not a 500.
    if (!primary) continue;
    const fold = folded[index];
    if (!fold) continue;
    const eventId = linkedEvents.get(primary.id);
    const withEvent =
      eventId === undefined ? primary : { ...primary, data: { ...primary.data, event_id: eventId } };
    out.push(
      serializeOne(
        group,
        withEvent,
        fold,
        actors,
        groupSummaries,
        publicCovers,
        mentionLabels,
        members(group, withEvent, memberById),
        reactionEmojis.get(primary.postId ?? 0) ?? [],
      ),
    );
  }
  return out;
}

/**
 * THE EVENT EACH ROW LINKS TO, by row id: what `href` and `eventId` say, and
 * what "Vis mig mindre som dette" offers to mute (OSO-1640), so the three
 * cannot disagree. Rows about no event are absent.
 *
 * A ROW WRITTEN BEFORE `notify` STORED `event_id` still links to the event
 * post's own page: the event is looked up from the root post here. See
 * `notificationsRepo.eventIdsByRootPostIds`. And (OSO-1283) a "new series"
 * row whose date was since deleted links to the series' first remaining date,
 * where its card moved.
 */
export async function linkedEventIds(
  ctx: DataContext,
  rows: readonly Pick<NotificationRow, "id" | "rootPostId" | "data" | "subjectEventId">[],
): Promise<Map<number, number>> {
  const eventLookup = rows
    .filter((r) => r.rootPostId != null && r.data["event_id"] === undefined && r.subjectEventId === undefined)
    .map((r) => r.rootPostId!);
  const seriesLookup = rows
    .filter((r) => r.data["series_repeat"] !== undefined && typeof r.data["event_id"] === "number")
    .map((r) => r.data["event_id"] as number);
  const [eventIds, liveDates] = await Promise.all([
    notificationsRepo.eventIdsByRootPostIds(ctx, eventLookup),
    eventsRepo.liveSeriesDates(ctx, seriesLookup),
  ]);
  const out = new Map<number, number>();
  for (const r of rows) {
    const stored = r.data["event_id"];
    const resolved =
      (r.rootPostId == null ? liveDates.get(stored as number) : eventIds.get(r.rootPostId)) ??
      (typeof stored === "number" ? stored : undefined) ??
      // A comment's container is its root's, so the subject post answers too.
      (r.rootPostId == null ? undefined : (r.subjectEventId ?? undefined));
    if (resolved !== undefined) out.set(r.id, resolved);
  }
  return out;
}

/**
 * How many of a collapsed row's other actors are looked up by name, to render
 * the two that fit. See the call site for why it is more than two.
 */
const ACTOR_LOOKUP_HEAD = 8;

interface ActorFold {
  /** Distinct NAMEABLE other actors, newest first. */
  otherIds: number[];
  /** Distinct other PEOPLE, which is not the same number. */
  otherPersonCount: number;
}

/**
 * WHO IS IN THIS COLLAPSED ROW — de-duplicated by PERSON, newest first
 *
 * This is `bell.ts#aggregateBellItems`'s actor fold, moved here and keyed on
 * the user id rather than on the username — O-21 took the handle off the wire,
 * and it was only ever a proxy for the id anyway.
 *
 * AN ANONYMISED MEMBER IS STILL A PERSON, and getting that wrong in one of the
 * two places is what this function exists to prevent. The primary has always
 * counted as one person even when it has no actor — a system notification, or
 * one whose post has since been anonymised. The MEMBERS did not: a member
 * whose actor `resolveIdentity` had stripped was dropped from the fold
 * entirely, so three people replying and one of them using the five-minute
 * anonymity window produced `uniqueActorCount: 2` beside `notificationCount:
 * 3` and the sentence "Cecilie og Bo kommenterede dit opslag" — one person
 * short, and short by the one member who had done something visible.
 *
 * So an actor-less member counts as one person and contributes no face. Two
 * anonymised members are two people: there is no id to de-duplicate them by,
 * they are genuinely distinct notifications, and the alternative (folding
 * every anonymous member into one) would report "2 people" for a row of ten
 * anonymous reactions.
 *
 * A member id with NO ROW is skipped and counted as nobody. That is a row
 * deleted between the page query and this one, not a person.
 */
function foldActors(
  group: NotificationGroupRow,
  /** ALREADY RESOLVED: null for a system row and for one now shown as Anonym. */
  primaryActorId: number | null,
  actorByMemberId: ReadonlyMap<number, number | null>,
): ActorFold {
  // The primary's own actor is not a distinct OTHER person, so a member by the
  // same person contributes nothing.
  const seen = new Set<number>();
  if (primaryActorId != null) seen.add(primaryActorId);
  const otherIds: number[] = [];
  let anonymousOthers = 0;

  for (const id of group.memberIds) {
    if (id === group.primaryId) continue;
    if (!actorByMemberId.has(id)) continue;
    const actorId = actorByMemberId.get(id) ?? null;
    if (actorId == null) {
      anonymousOthers += 1;
      continue;
    }
    if (seen.has(actorId)) continue;
    seen.add(actorId);
    otherIds.push(actorId);
  }

  return { otherIds, otherPersonCount: otherIds.length + anonymousOthers };
}

/**
 * What a collapsed row's sentence and link need from its NEW members
 * (OSO-646): the comments, newest first, and — for `reply` — how many
 * answered the viewer's post vs. one of their comments.
 *
 * NEW MEANS UNREAD. The collapse key is not time-boxed, so a row carries the
 * post's whole history; the reader asked for "what happened since I looked",
 * and the unread members are exactly that. A row with one unread member — or
 * none, once it has been read — renders as a single row, exactly as before.
 * Counted over `memberIds`, which the page caps at
 * `NOTIFICATION_GROUP_MEMBER_LIMIT`; a row past that undercounts.
 */
type MemberFacts = { postId: number | null; replyToComment: boolean; read: boolean };

function members(
  group: NotificationGroupRow,
  primary: NotificationRow,
  memberById: ReadonlyMap<number, MemberFacts>,
): Pick<RenderInput, "memberPostIds" | "replyCounts"> | undefined {
  const unread = group.memberIds
    .map((id): MemberFacts | undefined =>
      id === primary.id
        ? {
            postId: primary.postId,
            replyToComment: primary.data["is_reply_to_comment"] === true,
            read: primary.read,
          }
        : memberById.get(id),
    )
    .filter((f): f is MemberFacts => f != null && !f.read);
  if (unread.length < 2) return undefined;
  const memberPostIds = unread.map((f) => f.postId).filter((id): id is number => id != null);
  if (primary.notificationType !== NOTIFICATION_TYPES.reply) return { memberPostIds };
  const onComment = unread.filter((f) => f.replyToComment).length;
  return { memberPostIds, replyCounts: { onPost: unread.length - onComment, onComment } };
}

function serializeOne(
  group: NotificationGroupRow,
  primary: NotificationRow,
  fold: ActorFold,
  actors: ReadonlyMap<number, UserSummary>,
  groupSummaries: ReadonlyMap<number, { id: number; name: string; coverImageId: number | null }>,
  publicCovers: ReadonlySet<number>,
  mentionLabels: MentionLabels,
  memberFacts: Pick<RenderInput, "memberPostIds" | "replyCounts"> | undefined,
  reactionEmojis: readonly { emoji: string; url: string | null }[],
): Notification {
  /**
   * THE PRIMARY COUNTS AS ONE PERSON EVEN WHEN IT HAS NO ACTOR — which is
   * `bell.ts`'s `others.length + 1`, kept exactly.
   *
   * A system notification (`postRejected`, `membershipApproved`) has no actor
   * at all, and so does one whose subject post is anonymous NOW. Counting the
   * SET of resolved actor ids instead would give those rows
   * `uniqueActorCount: 0` — a row about nobody — and would report 1 for a
   * collapsed row whose newest member is anonymous and whose second member is
   * a named person, which is two people. `foldActors` applies the SAME rule to
   * the other members, which is the half that used to be missing.
   */
  // Past the member cap the fold sees only the newest members; the page then
  // counted the whole row (`exactPersonCounts`). Never fewer than the fold.
  const otherActorCount =
    group.personCount === undefined
      ? fold.otherPersonCount
      : Math.max(fold.otherPersonCount, group.personCount - 1);
  // Missing from the map means the account was deleted, or that this actor is
  // past `ACTOR_LOOKUP_HEAD`. Either way it still COUNTS as a distinct person
  // above — somebody did react — it just has no face here.
  const others: UserSummary[] = fold.otherIds
    .map((id) => actors.get(id))
    .filter((u): u is UserSummary => u !== undefined);

  const actor = primary.actorId == null ? null : (actors.get(primary.actorId) ?? null);
  const summary = primary.groupId == null ? null : (groupSummaries.get(primary.groupId) ?? null);

  const rendered = renderNotification({
    notificationId: primary.id,
    notificationType: primary.notificationType,
    rootPostId: primary.rootPostId,
    postId: primary.postId,
    data: primary.data,
    group: summary,
    actorName: actor?.name ?? null,
    otherActorCount,
    otherActorNames: others.slice(0, 2).map((u) => u.name ?? ""),
    ...memberFacts,
  });

  /**
   * The excerpt is the RAW body, so a mention in it is still `@[181]` — the
   * app reads `body_html` and never sees that, the bell reads this and does
   * (OSO-445). Named here rather than at write time so the rows already in the
   * table are fixed too.
   */
  // Not "Delte et billede" (OSO-1203): that line is for push and mail, which
  // have no sentence above it. Both clients quote an excerpt as the author's.
  const rawExcerpt = notificationExcerpt(primary.notificationType, { ...primary.data, attachments: null });
  const excerpt = rawExcerpt === null ? null : applyMentionLabels(rawExcerpt, mentionLabels);

  return {
    id: primary.id,
    notificationType: wireNameFor(primary.notificationType),
    isRead: group.allRead,
    createdAt: primary.createdAt.toISOString(),
    text: rendered.text,
    href: rendered.href,
    template: { key: rendered.key, params: rendered.params },
    actor,
    otherActors: others.slice(0, 2),
    uniqueActorCount: otherActorCount + 1,
    groupedIds: group.memberIds,
    notificationCount: group.notificationCount,
    unreadCount: group.unreadCount,
    excerpt: excerpt !== "" ? excerpt : null,
    group: summary ? groupSummary(summary) : null,
    // The cover's square at 192 px (OSO-1429): both clients draw it as a
    // 40-52 px square. It was `thumb`, the 3:1 picture 128 px wide.
    groupCoverImageUrl: mediaUrlV1VariantOrNull(
      summary?.coverImageId,
      SQUARE_VARIANT_2X,
      summary?.coverImageId != null && publicCovers.has(summary.coverImageId),
    ),
    postId: primary.rootPostId,
    commentId: primary.postId,
    eventId: typeof primary.data["event_id"] === "number" ? primary.data["event_id"] : null,
    can: {
      ...notificationCapabilities(group),
      /**
       * OSO-1640: whether "Vis mig mindre som dette" is worth asking about,
       * from what the row already holds. A superset of what `GET
       * /notifications/{id}/mute-options` offers (it checks visibility and
       * membership), never less: each of its four options needs one of these.
       */
      muteOptions:
        muteCategoryFor(primary.notificationType) != null ||
        primary.rootPostId != null ||
        typeof primary.data["event_id"] === "number" ||
        summary != null,
    },
    app: appOf(primary.notificationType, primary.data),
    ...(primary.notificationType === NOTIFICATION_TYPES.reaction
      ? {
          reactionEmojis: reactionEmojis.map((e) => ({
            emoji: e.emoji,
            url: relocateEmojiUrl(e.url, publicCovers),
          })),
        }
      : {}),
  };
}

/**
 * Contracts §4: an `appNotification` names its app (stored with it, see
 * notify.ts). A `thetaMessage` is shown the same way, as Theta with its icon,
 * and so is a report to the staff, which names nobody.
 */
function appOf(
  notificationType: number,
  data: Record<string, unknown>,
): { name: string; logoUrl: string | null } | null {
  if (
    notificationType === NOTIFICATION_TYPES.thetaMessage ||
    notificationType === NOTIFICATION_TYPES.thetaNews ||
    notificationType === NOTIFICATION_TYPES.staffReport
  ) {
    return { name: THETA_NAME, logoUrl: appUrl(THETA_LOGO_PATH) };
  }
  if (notificationType !== NOTIFICATION_TYPES.appNotification) return null;
  const name = typeof data["app_name"] === "string" ? data["app_name"] : null;
  if (!name) return null;
  const logo = data["app_logo_url"];
  return { name, logoUrl: typeof logo === "string" && logo !== "" ? logo : null };
}

/**
 * PREFERENCES
 *
 * `defaults` is `DEFAULT_PREFERENCES` from policy.ts — the ONE restatement of
 * the column defaults, which the policy module and the digest scheduler also
 * read. A member with no row gets exactly what the delivery rules will apply
 * to them, rather than a second guess at it.
 */
export function serializePreferences(input: {
  row: PreferencesRow | null;
  defaults: Omit<PreferencesRow, "userId" | "lastDigestAt">;
  overrides: readonly GroupOverrideRow[];
  activeGroupIds: ReadonlySet<number>;
}): NotificationPreferences {
  const p = input.row ?? input.defaults;
  return {
    pushActivity: p.pushActivity,
    pushReactions: p.pushReactions,
    pushMentions: p.pushMentions,
    pushGroups: p.pushGroups,
    pushEvents: p.pushEvents,
    pushModeration: p.pushModeration,
    pushMessages: p.pushMessages,
    pushPosts: p.pushPosts,
    pushInvites: p.pushInvites,
    inAppActivity: p.inAppActivity,
    inAppReactions: p.inAppReactions,
    inAppMentions: p.inAppMentions,
    inAppGroups: p.inAppGroups,
    inAppEvents: p.inAppEvents,
    inAppModeration: p.inAppModeration,
    inAppPosts: p.inAppPosts,
    inAppInvites: p.inAppInvites,
    emailActivity: p.emailActivity,
    emailReactions: p.emailReactions,
    emailMentions: p.emailMentions,
    emailGroups: p.emailGroups,
    emailEvents: p.emailEvents,
    emailModeration: p.emailModeration,
    emailMessages: p.emailMessages,
    emailPosts: p.emailPosts,
    emailInvites: p.emailInvites,
    emailNews: p.emailNews,
    dailyDigest: p.dailyDigest,
    digestHour: p.digestHour,
    quietHoursStart: p.quietHoursStart,
    quietHoursEnd: p.quietHoursEnd,
    timezone: p.timezone,
    staffReports: p.staffReports,
    groupOverrides: input.overrides.map((o) =>
      serializeGroupOverride(o, input.activeGroupIds.has(o.groupId)),
    ),
    can: preferencesCapabilities(),
  };
}

/**
 * One override.
 *
 * `group` is null exactly when the groupExists-guarded LEFT JOIN found
 * nothing — the group was deleted, or became secret while the viewer was not
 * in it. The row is still listed and `can.remove` is still true: that is the
 * whole reason the DELETE on this path is not group-scoped.
 */
export function serializeGroupOverride(
  row: GroupOverrideRow,
  isActiveMember: boolean,
): GroupNotificationOverride {
  return {
    groupId: row.groupId,
    group:
      row.groupName != null ? groupSummary({ id: row.groupId, name: row.groupName }) : null,
    muted: row.muted,
    pushOverride: row.pushOverride,
    emailOverride: row.emailOverride,
    postsOverride: row.postsOverride,
    commentsOverride: row.commentsOverride,
    eventsOverride: row.eventsOverride,
    digestOverride: row.digestOverride,
    aboutMeOverride: row.aboutMeOverride,
    can: groupOverrideCapabilities({ isActiveMember }),
  };
}

/**
 * PUSH SUBSCRIPTIONS
 *
 * The prefixed id is minted HERE and in exactly one other place (the POST's
 * 201 `Location`), which both call `pushSubscriptionId`. Two tables, two
 * sequences, one address space — see the note on `PushSubscriptionSchema`.
 *
 * The handle is echoed back in the field that belongs to the transport, and
 * `null` in the other one, so a client matching its own device reads one field
 * and a client that does not care reads neither.
 */
export function pushSubscriptionId(kind: PushSubscriptionRow["kind"], id: number): string {
  return `${kind}_${id}`;
}

export function serializePushSubscription(row: PushSubscriptionRow): PushSubscription {
  return {
    id: pushSubscriptionId(row.kind, row.id),
    kind: row.kind,
    endpoint: row.kind === "web" ? row.handle : null,
    deviceToken: row.kind === "web" ? null : row.handle,
    userAgent: row.userAgent,
    platform: row.platform,
    errorCount: row.errorCount,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
    can: pushSubscriptionCapabilities(),
  };
}
