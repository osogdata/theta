import { DmKeysUnavailableError } from "../../crypto/dm/errors.ts";
import { ensureConversationKey } from "../../crypto/dm/keys.ts";
import type { DataContext } from "../../data/context.ts";
import { eventOrganizersRepo, eventsRepo, notificationsRepo, producersRepo, usersRepo } from "../../data/index.ts";
import type { ActorRef } from "../../data/producers.ts";
import { ANONYMOUS_DISPLAY_NAME } from "../../lib/anonymous.ts";
import { htmlMentionsEveryone } from "../../lib/markdown.ts";
import { displayName } from "../users/display-name.ts";
import { excerpt, NOTIFICATION_EXCERPT_LENGTH as EXCERPT_LENGTH } from "../content/excerpt.ts";
import type { NotificationData } from "./payload.ts";
import { shouldSendPush, shouldShowInApp, wantsNotification } from "./policy.ts";
import { notify, notifyBatch, notifyMany, type NotifyInput } from "./service.ts";
import { NOTIFICATION_TYPES } from "./types.ts";
import { syncBadge } from "./badge-sync.ts";
import { afterCommit } from "../../db/after-commit.ts";
import { reportError } from "../../sentry.ts";
import notificationMessages from "../../messages/notifications.ts";

/**
 * THE PRODUCERS — every event that turns into a notification
 *
 * `notify()` is the chokepoint for DELIVERY. This file is the chokepoint for
 * OCCASION: one exported function per thing that happens, called from the
 * write handler that made it happen, INSIDE that handler's `request.data()`
 * transaction. Roll the write back and the notification goes with it.
 *
 * The plugin spread the same seventeen occasions across `plugin.rb`'s
 * DiscourseEvent hooks, three controllers and `ModerationChecker`, and each
 * one re-derived its own recipients and re-assembled its own payload. That is
 * why `on_reply_created` and `on_co_commenters` disagreed about which posts
 * counted, and why five of them forgot that an anonymous post has no author to
 * name. Here the recipients come from `src/data/producers.ts` and the payload
 * from `actorFacts()`, so neither can be got wrong in only one place.
 *
 * THREE RULES EVERY PRODUCER FOLLOWS
 *
 * 1. NOBODY IS TOLD ABOUT THEIR OWN ACTION. `notify()` drops a notification
 *    whose actor is its recipient — but an ANONYMOUS actor travels as
 *    `actorId: null`, and null matches nobody, so every producer also removes
 *    the REAL actor from its recipient list itself. `Actor.realId` exists for
 *    exactly that and never reaches the database.
 *
 * 2. AN ANONYMOUS POST NEVER NAMES ITS AUTHOR. Not in `actor_id` (the bell
 *    joins `users` on it and emits the display name and the avatar) and not in
 *    `data.display_name`. See quirk NP3 — the plugin leaked both, and a third
 *    thing, `data.username`, which went with the column (O-22).
 *
 * 3. PREFERENCES, PER-GROUP OVERRIDES, MUTES AND QUIET HOURS ARE NOT THIS
 *    FILE'S BUSINESS. `notify()` applies them per recipient. A producer that
 *    filtered them itself would be a second copy of the rules.
 *
 *    ONE EXCEPTION, and it is about the ROW rather than the delivery:
 *    `groupFanoutAudience` below asks policy.ts whether a member wants a
 *    group-wide notification AT ALL before writing one. It calls the same two
 *    functions `notify()` will call, so it is not a second copy of anything —
 *    see the comment on it for why the row itself has to be conditional for
 *    those two types and for no others.
 */

/* -------------------------------------------------------------------------- */
/* The actor                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * What `next-app`'s serializers show for a post whose author is hidden. ONE
 * definition, in `src/lib/anonymous.ts`, shared with the post serializer and
 * with the read-time identity resolution in `src/data/notifications.ts` — it
 * used to be restated here, and a payload that says a different word than the
 * post it is about is a bug waiting for somebody to change one of them.
 */
export { ANONYMOUS_DISPLAY_NAME };

export interface Actor {
  /**
   * The user who really acted. Used ONLY to keep them off their own recipient
   * list. It is never stored and never serialized.
   */
  readonly realId: number;
  /** What may be attributed publicly. `null` for an anonymous author. */
  readonly visibleId: number | null;
  /** `display_name` for the payload. */
  readonly data: NotificationData;
}

/**
 * The label in `data.display_name`. `displayName()` and not a local rule: a
 * notification must call a person exactly what the post it is about calls
 * them, and O-22 left `Bruger {id}` as the fallback for a nameless account —
 * there is no handle to fall back to any more.
 */
function display(user: { id: number; name: string | null }): string {
  return displayName(user);
}

/**
 * Resolve who to blame, honouring anonymity.
 *
 * `anonymous` is the POST's `is_anonymous` column, not a guess: anonymity is
 * structured now (quirk Q?/C-anon), so the producer reads the same boolean the
 * serializer does rather than sniffing the body for a marker.
 */
export function actorFacts(
  user: ActorRef | null,
  actorId: number,
  anonymous: boolean,
): Actor {
  if (anonymous || !user) {
    return {
      realId: actorId,
      visibleId: null,
      data: { display_name: ANONYMOUS_DISPLAY_NAME },
    };
  }
  return {
    realId: actorId,
    visibleId: user.id,
    data: { display_name: display(user) },
  };
}

/**
 * WHO ASKED TO HEAR ABOUT A GROUP-WIDE EVENT — OSO-395
 *
 * `postCreated` and `groupComment` are the first two types whose audience is a
 * MEMBERSHIP rather than a person the event happened to, and that breaks rule 3
 * above in one specific way that has to be handled here rather than in
 * `notify()`.
 *
 * `notify()` writes the row and THEN decides push and email, so for every other
 * type "both channels off" still leaves something in the bell. For these two —
 * off by default, audience = everybody — that would mean a row per member per
 * post: two hundred invisible rows for a two-hundred-member group, and a
 * backlog waiting for anybody who ever switched the bell on. So the preference
 * is consulted ONCE MORE, here, to decide whether the row exists at all.
 *
 * It is not a second copy of the rules: `wantsNotification` is
 * `shouldSendPush || shouldSendEmail` from policy.ts, the same two functions
 * `notify()` will call again per recipient. Which means the mute
 * short-circuit, the per-group tri-states and the account-wide switch are all
 * applied by the one module that owns them.
 *
 * NON-MEMBERS cannot appear: the audience IS `memberships.status = 'active'`.
 * The AUTHOR is excluded by the caller through `exclude` — `notify()`'s own
 * self-check compares `actorId`, and an anonymous post travels with
 * `actorId: null`, which matches nobody (rule 1).
 */
async function groupFanoutAudience(
  ctx: DataContext,
  input: {
    groupIds: number[];
    notificationType: number;
    /** The actor, plus anyone already being told something more specific. */
    exclude: readonly number[];
    /**
     * The members, when the caller already holds them — an event post's
     * audience, read past the RLS that hides another group's member list
     * (`AudienceGroups`).
     */
    members?: readonly { groupId: number; userId: number }[];
  },
): Promise<Map<number, number[]>> {
  const byGroup = new Map<number, number[]>();
  if (input.groupIds.length === 0) return byGroup;

  const excluded = new Set(input.exclude);
  const candidates = (
    input.members ?? (await producersRepo.activeMemberIdsByGroup(ctx, input.groupIds))
  ).filter((m) => !excluded.has(m.userId));
  if (candidates.length === 0) return byGroup;

  const { preferences, overrides } =
    await notificationsRepo.deliveryContextsForJob(ctx, {
      userIds: candidates.map((m) => m.userId),
      groupIds: input.groupIds,
    });

  for (const { groupId, userId } of candidates) {
    const wanted = wantsNotification({
      notificationType: input.notificationType,
      preferences: preferences.get(userId) ?? null,
      override: overrides.get(`${userId}:${groupId}`) ?? null,
    });
    if (!wanted) continue;
    const list = byGroup.get(groupId);
    if (list) list.push(userId);
    else byGroup.set(groupId, [userId]);
  }
  return byGroup;
}

/** Drop the real actor, whatever the payload claims. See rule 1. */
function others(actor: Actor, userIds: (number | null | undefined)[]): number[] {
  const set = new Set<number>();
  for (const id of userIds) {
    if (id == null || id === actor.realId) continue;
    set.add(id);
  }
  return [...set];
}

/* -------------------------------------------------------------------------- */
/* Posts and comments                                                         */
/* -------------------------------------------------------------------------- */

/**
 * A NEW TOP-LEVEL POST: a mention for whoever the body names, and — since
 * OSO-395 — a `postCreated` for every member of the group who asked for it.
 *
 * The two are separate deliberately. A mention reaches somebody who was named
 * and rides the `mentions` switch; `postCreated` reaches the group and rides
 * the `posts` switch, which is OFF by default. Being named in a post you also
 * follow is two things happening, exactly as being replied to and being named
 * already is.
 *
 * A POST HELD FOR REVIEW NEVER GETS HERE — the group route checks
 * `verdict.hold` before calling, which is quirk NP5's rule at the one call
 * site. `notifyCommentCreated` below takes `held` as an argument instead,
 * because the comment route has three notifications to suppress rather than
 * one.
 */
export async function notifyPostCreated(
  ctx: DataContext,
  input: { postId: number; actorId: number },
): Promise<void> {
  const post = await producersRepo.postNotificationContext(ctx, input.postId);
  if (!post || post.groupId == null) return;
  // OSO-2326: a Nyt post is announced by its publisher, at its time, to the
  // members who asked (`theta-news-publish.ts`), never to a group.
  if (post.inThetaNews) return;
  const actor = actorFacts(
    await producersRepo.actorRef(ctx, input.actorId),
    input.actorId,
    post.isAnonymous,
  );
  await emitMentions(ctx, post, actor);

  /**
   * `@[alle]` COLLAPSES THE OPT-IN FAN-OUT INTO THE MENTION (OSO-681).
   *
   * The everyone-mention just told EVERY active member (`mentionAudience`),
   * and the opt-in `postCreated` audience is a subset of exactly those people
   * — so this batch would be a second bell row about the same post for
   * everybody it reaches. One event, one row: the same principle the
   * reply/mention collapse below states. The mention row is the one that
   * stays, because it is the more specific event; its push/email follow the
   * `mentions` switches rather than `activity`, which is what being named —
   * and @alle names you — has always followed.
   */
  if (htmlMentionsEveryone(post.bodyHtml)) return;

  const audience = await groupFanoutAudience(ctx, {
    groupIds: [post.groupId],
    notificationType: NOTIFICATION_TYPES.postCreated,
    exclude: [actor.realId],
  });
  await notifyBatch(
    ctx,
    (audience.get(post.groupId) ?? []).map((userId) => ({
      userId,
      notificationType: NOTIFICATION_TYPES.postCreated,
      actorId: actor.visibleId,
      groupId: post.groupId,
      rootPostId: post.rootPostId,
      postId: post.postId,
      data: postNotificationData(post, actor),
    })),
  );
}

/**
 * The payload every notification ABOUT A POST carries — the group-wide pair
 * and the reply alike, because the same event must read the same whichever
 * notification brought it.
 *
 * `group` (the NAME) is in here and not only `group_slug`. The push and the
 * email have no viewer and no live lookup, so `storedGroup()` in render.ts is
 * the only group they get — and "Bo kommenterede i Nabohaven" degrades to "Bo
 * kommenterede et opslag" on a lock screen without it. The bell resolves the
 * group live and never reads this.
 */
function postNotificationData(post: PostContext, actor: Actor): NotificationData {
  const text = excerpt(post.bodyRaw, EXCERPT_LENGTH);
  // No text, only attachments: what and how many, so the push's second line
  // says "Delte 3 billeder" rather than the group's name again (OSO-1203).
  const attachments: Record<string, number> = {};
  if (text === "") for (const kind of post.attachmentKinds) attachments[kind] = (attachments[kind] ?? 0) + 1;
  return {
    ...actor.data,
    ...(post.rootTitle ? { topic_title: post.rootTitle } : {}),
    excerpt: text,
    ...(Object.keys(attachments).length > 0 ? { attachments } : {}),
    ...(post.groupName ? { group: post.groupName } : {}),
  };
}

/**
 * A NEW COMMENT (or a reply to one). Who hears about it depends on WHERE it
 * was written:
 *
 *   A TOP-LEVEL COMMENT (straight onto the post) is part of the post's
 *   conversation:
 *     reply        -> the post's author
 *     coComment    -> everyone else who has commented straight onto the
 *                     post, except those who get `groupComment` below, and
 *                     those named in it who get the mention instead; none at
 *                     all for an @alle comment or a bot's answer
 *
 *   A REPLY TO A COMMENT is a conversation with that comment's author:
 *     reply        -> the author of the comment being answered, and nobody
 *                     else in the thread — that is what the Svar @-tag is for
 *
 *   and for both:
 *     mention      -> whoever the body names
 *     groupComment -> members who asked for "alle nye kommentarer" in this
 *                     group, except the `reply` recipient; none for @alle
 *                     (OSO-395, OSO-681)
 *
 * NAMED AND ALREADY GETTING A ROW is one event, and gets one row — never
 * both, never neither — decided per person from the switches they have on.
 * The two collapses prefer different rows on purpose: the person answered
 * gets `reply` when `activity` reaches them ("svarede på din kommentar" says
 * more than "nævnte dig"; `collapsedNotificationType`), while a named
 * co-commenter gets the mention when `mentions` reaches them ("nævnte dig"
 * says more than "kommenterede også…"). A mention does not replace
 * `groupComment`.
 *
 * WHY COCOMMENT CAME BACK (2026-09-25). OSO-596 stopped producing it
 * altogether, on the reading that nobody but the person replied to should
 * hear about a comment. That was meant for REPLIES to comments only: a new
 * top-level comment is exactly what the post's other commenters want to know
 * about. The audience is narrower than the pre-596 one, which was everyone
 * who had commented ANYWHERE in the thread, replies included — so answering
 * one comment deep in a thread no longer subscribes you to the post.
 *
 * REPLY AND MENTION COLLAPSE INTO ONE when they are about the same person and
 * the same comment — `collapsedNotificationType` below says why that does not
 * contradict the general rule that they are separate events.
 *
 * A comment HELD FOR MODERATION notifies nobody. The plugin notified anyway —
 * `Jobs::PostAlert` and the Theta hooks both ran on the `post_created` event,
 * before `ModerationChecker` had hidden anything — so a post caught by the
 * wordlist still pushed its text to the thread. Quirk NP5.
 */
export async function notifyCommentCreated(
  ctx: DataContext,
  input: { commentId: number; actorId: number; held: boolean },
): Promise<void> {
  if (input.held) return;

  const post = await producersRepo.postNotificationContext(ctx, input.commentId);
  if (!post || post.groupId == null) return;

  const actorRow = await producersRepo.actorRef(ctx, input.actorId);
  const actor = actorFacts(actorRow, input.actorId, post.isAnonymous);
  if (post.inThetaNews) {
    await notifyThetaNewsReply(ctx, post, actor);
    return;
  }

  const base = postNotificationData(post, actor);
  const audience = await audienceGroups(ctx, post);

  const location = {
    groupId: post.groupId,
    rootPostId: post.rootPostId,
    postId: post.postId,
    actorId: actor.visibleId,
  };

  // ── reply ────────────────────────────────────────────────────────────────
  // `parentAuthorId` answers both of the plugin's branches: a comment straight
  // onto a post carries the ROOT as its parent in this schema. Only while they
  // are still a member (OSO-934): the excerpt is group content, and an author
  // who has left must not keep hearing about their old posts. On a WITHDRAWN
  // post (OSO-843) only its own author can still open it, so they are the only
  // `reply` left, and the group-wide and co-comment fan-outs below stay silent.
  const parentAuthors = others(actor, [post.parentAuthorId]).filter(
    (id) => !post.rootWithdrawn || id === post.rootAuthorId,
  );
  const [replyTo] = await membersAmong(ctx, audience, parentAuthors);
  // Resolved BEFORE anything is written: whether the person being replied to
  // is also named is what decides which single notification they get.
  const mentioned = await mentionAudience(ctx, post, actor);
  // NOT COLLAPSED FOR SOMEBODY WHO MUTED THE POST (OSO-1640): the mute drops
  // the `reply` the collapse would usually pick, and being named must still
  // reach them, so they get the mention below instead.
  const collapsed =
    replyTo != null &&
    mentioned.includes(replyTo) &&
    !(await notificationsRepo.postMuteKeys(ctx, [post.rootPostId])).has(`${post.rootPostId}:${replyTo}`);

  if (replyTo != null) {
    // A BOT'S reply-with-tag (OSO-678) rides the SAME collapse as a human's
    // Svar-prefill, deliberately: `collapsedNotificationType` is keyed on
    // content, never on who typed the tag, and its mention arm is a FALLBACK
    // taken only when `reply` reaches no channel — so it cannot escalate
    // past the recipient's preferences, and forcing `reply` here instead
    // would silence every channel for a member with activity off but
    // mentions on. (The bot-specific push lift lives in `notify()` itself.)
    const notificationType = collapsed
      ? await collapsedNotificationType(ctx, replyTo, audience.groupIds)
      : NOTIFICATION_TYPES.reply;
    await notify(ctx, {
      ...location,
      userId: replyTo,
      notificationType,
      data:
        notificationType === NOTIFICATION_TYPES.reply
          ? {
              ...base,
              // Drives "svarede på din kommentar" vs "kommenterede dit opslag".
              is_reply_to_comment: post.parentPostId !== post.rootPostId,
            }
          : mentionNotificationData(post, actor),
    });
  }

  // ── group-wide and co-comment ────────────────────────────────────────────
  // `groupComment` is the fan-out behind the group's "Alle nye kommentarer"
  // tri-state, which the fold-out called "Al aktivitet" until OSO-526 stopped
  // bundling it with posts. `coComment` (OSO-831) is for a TOP-LEVEL comment
  // only (`parentPostId` is the root), to the post's earlier top-level
  // commenters who are still active members.
  //
  // ONE ROW EACH, most specific first. The person answered got `reply` above
  // and is in neither. A top-level commenter who opted into every comment gets
  // `groupComment`, on the channels they chose for it, and not `coComment` as
  // well. (`groupComment` and a mention can still both arrive: that pairing
  // predates OSO-831 and is left alone.)
  //
  // `@[alle]` COLLAPSES BOTH INTO THE MENTION (OSO-681): the everyone-mention
  // below already tells every active member, and both audiences are subsets of
  // them. See `notifyPostCreated` for the full rationale.
  //
  // NO CO-COMMENT FOR A BOT. A group bot answering a post that tagged it
  // writes a top-level comment, and that answer is for the person who asked,
  // not for everybody else who commented.
  const everyone = htmlMentionsEveryone(post.bodyHtml);
  const answered = replyTo != null ? [replyTo] : [];
  const groupAudience = everyone || post.rootWithdrawn
    ? []
    : await fanout(ctx, audience, NOTIFICATION_TYPES.groupComment, [actor.realId, ...answered]);
  const told = new Set<number>([...answered, ...groupAudience]);
  const candidates =
    post.parentPostId === post.rootPostId && !actorRow?.isBot && !everyone && !post.rootWithdrawn
      ? others(
          actor,
          audience.members
            ? await membersAmong(ctx, audience, await producersRepo.topLevelCommentAuthorIds(ctx, post.rootPostId))
            : await producersRepo.topLevelCommenterIds(ctx, post.rootPostId, post.groupId),
        ).filter((id) => !told.has(id))
      : [];

  // A co-commenter who is also NAMED gets one row: the MENTION when their
  // `mentions` switch reaches them ("X nævnte dig" says more than "X
  // kommenterede også…"), the co-comment when only `activity` does, and the
  // mention when neither does. One preferences read for all of them — a
  // handful at most, since an @alle comment never gets here.
  const mentionedSet = new Set(mentioned);
  const named = candidates.filter((id) => mentionedSet.has(id));
  const keepsCoComment = new Set<number>();
  if (named.length > 0) {
    const wants = await wantsInAny(ctx, named, audience.groupIds);
    for (const id of named) {
      if (!wants(id, NOTIFICATION_TYPES.groupMention) && wants(id, NOTIFICATION_TYPES.coComment)) {
        keepsCoComment.add(id);
      }
    }
  }
  const coCommenters = candidates.filter((id) => !mentionedSet.has(id) || keepsCoComment.has(id));

  await notifyBatch(ctx, [
    ...groupAudience.map((userId) => ({
      ...location,
      userId,
      notificationType: NOTIFICATION_TYPES.groupComment,
      data: base,
    })),
    ...coCommenters.map((userId) => ({
      ...location,
      userId,
      notificationType: NOTIFICATION_TYPES.coComment,
      data: base,
    })),
  ]);

  // ── mention ──────────────────────────────────────────────────────────────
  // Mentions are emitted LAST and are still NOT de-duplicated against the
  // other rows in general: being named is a different event on a different
  // preference switch (`mentions` vs `activity`), so collapsing wholesale
  // would silence one of them. The two cases where they ARE the same event —
  // the person answered, and a named co-commenter — are decided above; this
  // subtracts only the people those decisions gave the other row.
  await notifyMentions(
    ctx,
    post,
    actor,
    mentioned.filter((id) => !(collapsed && id === replyTo) && !keepsCoComment.has(id)),
  );
}

/**
 * THE ONE CASE WHERE A REPLY AND A MENTION ARE THE SAME EVENT — OSO-596
 *
 * "Bo svarede på din kommentar" and "Bo nævnte dig", about the same reply, one
 * under the other in the same bell, is one thing that happened reported twice.
 * It is the COMMON case now: the composer prefills the @-tag when you press
 * Svar, so a reply usually names the person it answers.
 *
 * KEYED ON "THE MENTIONED USER IS THE PARENT'S AUTHOR", never on who typed the
 * tag or how it got there. The prefill is editable text, and somebody writing
 * `@[…]` by hand at the top of their reply has produced the same event.
 *
 * SO WHICH OF THE TWO SURVIVES? They ride different preference switches
 * (`activity` vs `mentions`) and either can be off, so picking a fixed one
 * could deliver nothing at all — that is the objection the comment here used
 * to raise against collapsing them, and it is a real one. It is answered by
 * asking policy.ts, for this recipient, which of the two they are actually
 * signed up for, and falling back only when neither can reach them: the choice
 * is then between two rows nothing will deliver, and `reply` is the one whose
 * wording says more about what happened.
 *
 * `wantsNotification` is "I appen" || push || e-mail — the same three
 * `notify()` applies again per recipient — so the group mute, the per-group
 * tri-states and the account-wide switches are still resolved by the one
 * module that owns them (rule 3).
 */
/**
 * WHO A POST'S NOTIFICATIONS ARE FOR, BY GROUP. A group post: its group. A
 * post in an EVENT's discussion: every group the event is shared in
 * (2026-10-07) — and a person's own setting in EACH of their groups counts,
 * so they hear about it when any one of those settings says yes.
 */
/**
 * A COMMENT UNDER A "NYHEDER FRA THETA" POST (OSO-2326). Its group has no
 * members to fan out to, so of the four kinds above only one is left: the
 * person whose COMMENT was answered hears about it (D14), with no membership
 * asked — any member may comment there. The post's author is not told of each
 * comment on it (D14: tens of thousands of readers), and nobody gets the
 * group-wide or co-comment rows.
 *
 * NEVER MAILED (D17, `pushOnly`), and filed under no group: the row's address
 * is the blog's (`theta_news` in `data`, `render.ts#postPage`).
 */
async function notifyThetaNewsReply(ctx: DataContext, post: PostContext, actor: Actor): Promise<void> {
  if (post.parentPostId == null || post.parentPostId === post.rootPostId || post.rootWithdrawn) return;
  const [replyTo] = others(actor, [post.parentAuthorId]);
  if (replyTo == null) return;
  await notify(ctx, {
    userId: replyTo,
    notificationType: NOTIFICATION_TYPES.reply,
    actorId: actor.visibleId,
    groupId: null,
    rootPostId: post.rootPostId,
    postId: post.postId,
    pushOnly: true,
    data: { ...postNotificationData(post, actor), is_reply_to_comment: true, theta_news: true },
  });
}

interface AudienceGroups {
  groupIds: number[];
  /** Event posts only: the active members of those groups. */
  members?: { groupId: number; userId: number }[];
}

async function audienceGroups(ctx: DataContext, post: PostContext): Promise<AudienceGroups> {
  if (post.eventId == null) return { groupIds: post.groupId == null ? [] : [post.groupId] };
  const [rules, members] = await Promise.all([
    eventsRepo.eventWriteRules(ctx, post.eventId),
    eventsRepo.eventMemberIds(ctx, post.eventId),
  ]);
  return { groupIds: rules.groupIds, members };
}

/** Everyone in `audience` among `userIds` — a member of any of its groups. */
async function membersAmong(
  ctx: DataContext,
  audience: AudienceGroups,
  userIds: number[],
): Promise<number[]> {
  if (audience.members) {
    const members = new Set(audience.members.map((m) => m.userId));
    return [...new Set(userIds)].filter((id) => members.has(id));
  }
  const [groupId] = audience.groupIds;
  return groupId == null ? [] : producersRepo.activeMembersAmong(ctx, groupId, userIds);
}

/** The union of a fan-out over every audience group, each person once. */
async function fanout(
  ctx: DataContext,
  audience: AudienceGroups,
  notificationType: number,
  exclude: readonly number[],
): Promise<number[]> {
  const byGroup = await groupFanoutAudience(ctx, {
    groupIds: audience.groupIds,
    notificationType,
    exclude,
    ...(audience.members ? { members: audience.members } : {}),
  });
  return [...new Set([...byGroup.values()].flat())];
}

/** Does any of this person's audience groups let `notificationType` reach them? */
async function wantsInAny(
  ctx: DataContext,
  userIds: number[],
  groupIds: number[],
): Promise<(userId: number, notificationType: number) => boolean> {
  const { preferences, overrides } = await notificationsRepo.deliveryContextsForJob(ctx, {
    userIds,
    groupIds,
  });
  return (userId, notificationType) =>
    groupIds.some((groupId) =>
      wantsNotification({
        notificationType,
        preferences: preferences.get(userId) ?? null,
        override: overrides.get(`${userId}:${groupId}`) ?? null,
      }),
    );
}

async function collapsedNotificationType(
  ctx: DataContext,
  userId: number,
  groupIds: number[],
): Promise<number> {
  const wantsFor = await wantsInAny(ctx, [userId], groupIds);
  const wants = (notificationType: number): boolean => wantsFor(userId, notificationType);

  if (wants(NOTIFICATION_TYPES.reply)) return NOTIFICATION_TYPES.reply;
  if (wants(NOTIFICATION_TYPES.groupMention)) return NOTIFICATION_TYPES.groupMention;
  return NOTIFICATION_TYPES.reply;
}

type PostContext = NonNullable<
  Awaited<ReturnType<typeof producersRepo.postNotificationContext>>
>;

/**
 * WHO THE BODY NAMES AND MAY BE TOLD SO — the audience, without emitting it.
 *
 * Separate from the emission because `notifyCommentCreated` has to know
 * whether the person it is replying to is in here BEFORE it writes their
 * notification (`collapsedNotificationType`).
 *
 * A MENTION ONLY REACHES SOMEBODY WHO CAN ALREADY SEE THE POST.
 *
 * DIVERGENCE (quirk NP6). The plugin applied this filter to SECRET groups
 * only, so `@someone` in a PRIVATE group mailed a hundred-character excerpt of
 * that group's content to a non-member — the same class of bug as PR #107,
 * through a different door. The filter is unconditional here; for a public
 * group every mentioned user is a member or is dropped, which is also what the
 * composer's own picker offers.
 */
async function mentionAudience(
  ctx: DataContext,
  post: PostContext,
  actor: Actor,
): Promise<number[]> {
  if (post.groupId == null) return [];

  /**
   * `@[alle]` — EVERY ACTIVE MEMBER IS THE AUDIENCE (OSO-681).
   *
   * The gate is the marker the renderer stored at write time
   * (`htmlMentionsEveryone`, src/lib/markdown.ts): `composePost` only emits
   * it when the author could moderate the group, and this producer can run
   * minutes later from the transcode job (OSO-490) where re-deciding would
   * mean a second copy of the rule that could disagree with the page. A
   * regular member's hand-typed `@[alle]` never got the marker, so it fans
   * out to nobody — the same silence their literal token shows on the page.
   *
   * A WHOLE-GROUP audience takes the whole-group audience RESOLVER:
   * `groupFanoutAudience`, not a bare member list. That is what row-gates it
   * by `wantsNotification` — the mute short-circuit above all — so a member
   * who muted the group gets NO row, exactly as the batched fan-outs this
   * collapse replaces behaved. A personal mention still cuts through a mute
   * (rows first, channels after — `notify()`'s model); being one of everyone
   * follows the group-wide manners instead, deliberately.
   */
  const audience = await audienceGroups(ctx, post);
  if (htmlMentionsEveryone(post.bodyHtml)) {
    return fanout(ctx, audience, NOTIFICATION_TYPES.groupMention, [actor.realId]);
  }

  const mentioned = others(
    actor,
    await producersRepo.mentionedUserIds(ctx, post.postId),
  );
  if (mentioned.length === 0) return [];
  return membersAmong(ctx, audience, mentioned);
}

/** The payload a `groupMention` carries. No `group` NAME — see below. */
function mentionNotificationData(post: PostContext, actor: Actor): NotificationData {
  return {
    ...actor.data,
    ...(post.rootTitle ? { topic_title: post.rootTitle } : {}),
    excerpt: excerpt(post.bodyRaw, EXCERPT_LENGTH),
    // The push's heading (OSO-1177, `activity-push.ts`); the sentence does not name it.
    ...(post.groupName ? { group: post.groupName } : {}),
  };
}

async function notifyMentions(
  ctx: DataContext,
  post: PostContext,
  actor: Actor,
  recipients: readonly number[],
): Promise<void> {
  if (post.groupId == null || recipients.length === 0) return;
  const input = {
    groupId: post.groupId,
    rootPostId: post.rootPostId,
    postId: post.postId,
    actorId: actor.visibleId,
    notificationType: NOTIFICATION_TYPES.groupMention,
    data: mentionNotificationData(post, actor),
  };

  /**
   * TWO WRITERS, CHOSEN BY AUDIENCE SHAPE (OSO-681 review).
   *
   * A handful of NAMED people keeps `notifyMany`: per-person `notify()` is
   * the documented right shape for it, and a personal mention has always
   * stored its bell row unconditionally — being named cuts through.
   *
   * The `@[alle]` audience is THE WHOLE GROUP and takes `notifyBatch`: seven
   * statements instead of four per member (three hundred members inside the
   * caller's write transaction must not be ~1200 round trips racing the
   * request timeout), and — deliberately — `notifyBatch`'s per-recipient
   * `wantsNotification` gate, so a muted group stays silent. @alle replaces
   * the batched group-wide fan-outs, so it inherits their manners, not the
   * personal mention's.
   */
  if (htmlMentionsEveryone(post.bodyHtml)) {
    await notifyBatch(
      ctx,
      recipients.map((userId) => ({ ...input, userId })),
    );
    return;
  }

  await notifyMany(ctx, [...recipients], input);
}

/** Resolve the audience and tell it. The whole job for a new POST. */
async function emitMentions(
  ctx: DataContext,
  post: PostContext,
  actor: Actor,
): Promise<void> {
  await notifyMentions(ctx, post, actor, await mentionAudience(ctx, post, actor));
}

/**
 * AN EDIT THAT NAMES SOMEBODY NEW — OSO-788. Creation's audience rule
 * (`mentionAudience`), minus whoever the text named before the edit and
 * anybody already mentioned or replied to about this post (a mention removed
 * and put back, the parent's author told by `reply`), so an edit never tells
 * somebody twice. An `@[alle]` the edit ADDS tells the group exactly as it
 * would have on create; one the post already carried told everybody then.
 */
export async function notifyMentionsAdded(
  ctx: DataContext,
  input: {
    postId: number;
    actorId: number;
    previousUserIds: readonly number[];
    previouslyEveryone: boolean;
  },
): Promise<void> {
  if (input.previouslyEveryone) return;
  const post = await producersRepo.postNotificationContext(ctx, input.postId);
  if (!post || post.groupId == null) return;
  const actor = actorFacts(
    await producersRepo.actorRef(ctx, input.actorId),
    input.actorId,
    post.isAnonymous,
  );
  const known = new Set(input.previousUserIds);
  const added = (await mentionAudience(ctx, post, actor)).filter((id) => !known.has(id));
  const told = await notificationsRepo.usersNotifiedAboutPost(ctx, post.postId, added);
  await notifyMentions(ctx, post, actor, added.filter((id) => !told.has(id)));
}

/**
 * A BROADCAST'S POSTS, ALL OF THEM, IN ONE FAN-OUT
 *
 * The mass-post job writes one post into each of up to 300 sub-groups. Each
 * one is a NEW TOP-LEVEL POST, so it produces exactly what `notifyPostCreated`
 * produces and nothing else: a mention for whoever the shared body names, and
 * a `postCreated` for the members of that sub-group who asked for one.
 *
 * IT DOES NOT LOOP `notifyPostCreated`. That would be 300 × (context read +
 * mention read + membership read + preference read) before a single recipient
 * was found. Each question is asked ONCE for the whole fan-out — the mentioned
 * users are the same for every post, because every post has the same body, and
 * the memberships and preferences come back for all 300 groups in one
 * statement each — and the answers are joined in memory.
 *
 * The mention filter is `activeMembersAmongByGroup`, which is quirk NP6's
 * unconditional rule per sub-group: naming somebody in a mass post does not
 * mail them an excerpt of a group they are not in. The `postCreated` audience
 * is `groupFanoutAudience`, which is that same rule plus the opt-in.
 */
export async function notifyBroadcastPosts(
  ctx: DataContext,
  input: {
    /** The posts the fan-out created: one per target sub-group. */
    posts: { id: number; groupId: number }[];
    authorId: number;
    /** Resolved once from the shared body, by the same parser that rendered it. */
    mentionedUserIds: number[];
    title: string | null;
    bodyRaw: string;
  },
): Promise<number> {
  if (input.posts.length === 0) return 0;
  const groupIds = input.posts.map((p) => p.groupId);

  const mentioned = input.mentionedUserIds.filter((id) => id !== input.authorId);
  const mentionsByGroup = new Map<number, number[]>();
  if (mentioned.length > 0) {
    for (const row of await producersRepo.activeMembersAmongByGroup(
      ctx,
      groupIds,
      mentioned,
    )) {
      const list = mentionsByGroup.get(row.groupId);
      if (list) list.push(row.userId);
      else mentionsByGroup.set(row.groupId, [row.userId]);
    }
  }

  const followersByGroup = await groupFanoutAudience(ctx, {
    groupIds,
    notificationType: NOTIFICATION_TYPES.postCreated,
    exclude: [input.authorId],
  });

  if (mentionsByGroup.size === 0 && followersByGroup.size === 0) return 0;

  // The broadcast's author is named, and is never anonymous: a mass post has
  // no anonymity toggle — `insertBroadcastPost` never sets `is_anonymous` —
  // so there is nothing to hide here and nothing to resolve at read time.
  const actor = actorFacts(
    await producersRepo.actorRef(ctx, input.authorId),
    input.authorId,
    false,
  );

  const body = excerpt(input.bodyRaw, EXCERPT_LENGTH);
  const items: NotifyInput[] = [];
  /**
   * ONE NOTIFICATION PER PERSON PER BROADCAST, NOT ONE PER SUB-GROUP (OSO-463).
   *
   * A broadcast creates one post per target sub-group, and both audiences are
   * resolved per group — so a member of three of the targeted sub-groups was
   * told three times about what is, to them, one announcement. The loop below
   * is per POST, and that is right for building the rows; it was wrong as the
   * unit of "who has been told".
   *
   * WHICH GROUP THEY HEAR IT FROM: the first one they are in, walking the
   * posts in the order the fan-out created them (`broadcastPostsForJob` orders
   * by `posts.id`, so this is stable across the job's at-least-once retries).
   * That is a post they can genuinely read, in a group they are genuinely in.
   *
   * NOT the other repair the issue offered — "skip sub-groups, notify only in
   * the parent". That silently changes which group the announcement appears to
   * come from, and it is wrong for the common case: a member of exactly ONE
   * sub-group, who is not in the parent at all, would stop hearing about it.
   *
   * THE TWO TYPES ARE DEDUPED SEPARATELY, on purpose. Someone both named in
   * the body and following the group gets a `groupMention` AND a `postCreated`
   * — which is exactly what an ordinary (non-broadcast) post already does, and
   * matching it here keeps one event reading the same way whichever path
   * produced it. What is removed is only the per-sub-group multiplication.
   */
  const toldAsMentioned = new Set<number>();
  const toldAsFollower = new Set<number>();
  for (const post of input.posts) {
    const common = {
      actorId: actor.visibleId,
      groupId: post.groupId,
      rootPostId: post.id,
      postId: post.id,
      data: {
        ...actor.data,
        ...(input.title ? { topic_title: input.title } : {}),
        excerpt: body,
      },
    };
    for (const userId of mentionsByGroup.get(post.groupId) ?? []) {
      if (toldAsMentioned.has(userId)) continue;
      toldAsMentioned.add(userId);
      items.push({
        ...common,
        userId,
        notificationType: NOTIFICATION_TYPES.groupMention,
      });
    }
    for (const userId of followersByGroup.get(post.groupId) ?? []) {
      if (toldAsFollower.has(userId)) continue;
      toldAsFollower.add(userId);
      items.push({
        ...common,
        userId,
        notificationType: NOTIFICATION_TYPES.postCreated,
      });
    }
  }

  return notifyBatch(ctx, items);
}

/* -------------------------------------------------------------------------- */
/* Reactions                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * SOMEBODY REACTED. One notification, to the author of the post reacted to.
 *
 * `isNew` is false when the user already had a reaction on this post and only
 * swapped the emoji. Nothing new is emitted then.
 *
 * `isNew` ALONE IS NOT ENOUGH (OSO-603). It is read from `reactions`, and
 * removing a reaction deletes that row — so react, undo, react again and
 * `isNew` is true the second time, on top of a first notification that is
 * still there (see NP4). The reporter got two identical bell rows and two
 * identical lines in the same email. So the producer also asks whether it has
 * already said this and the row is still UNREAD, through the SECURITY DEFINER
 * function drizzle/0048 adds — the recipient owns the row and this
 * transaction belongs to the reactor. Unread rather than "exists at all":
 * once the author has seen it, somebody reacting again later is news again.
 *
 * Quirk NP4. Discourse's `on_reaction_changed` rewrote the notification's
 * `data.reaction`; so does this, on every set — swap or undo-and-redo — through
 * drizzle/0078, the write twin of 0048 (OSO-907: the bell said 👍 after the
 * reactor had changed it). `on_reaction_removed` also destroyed the row; that
 * half is `withdrawReaction` below (OSO-1470), so since then 0048 only meets a
 * row left from before it.
 */
export async function notifyReaction(
  ctx: DataContext,
  input: { postId: number; actorId: number; emoji: string; isNew: boolean },
): Promise<void> {
  const post = await producersRepo.postNotificationContext(ctx, input.postId);
  if (!post || post.groupId == null) return;

  // The REACTOR is never anonymous — reactions carry no anonymity — but the
  // post they reacted to may be, and its author is the recipient, so nothing
  // is hidden by telling them.
  const actor = actorFacts(
    await producersRepo.actorRef(ctx, input.actorId),
    input.actorId,
    false,
  );
  // OSO-2326 (D14): a Nyt post's author is not told of each reaction to it;
  // a reaction to a COMMENT under one is told to its author as anywhere.
  if (post.inThetaNews && post.postId === post.rootPostId) return;
  const [recipient] = others(actor, [post.authorId]);
  if (recipient == null) return;

  await notificationsRepo.setReactionNotificationEmoji(ctx, {
    userId: recipient,
    postId: post.postId,
    emoji: input.emoji,
  });
  if (!input.isNew) return;

  if (
    await notificationsRepo.unreadReactionNotificationExists(ctx, {
      userId: recipient,
      postId: post.postId,
      actorId: input.actorId,
    })
  ) {
    return;
  }

  await notify(ctx, {
    userId: recipient,
    actorId: actor.visibleId,
    notificationType: NOTIFICATION_TYPES.reaction,
    // OSO-2326: a Nyt comment's reaction is filed under no group and never
    // mailed (D17); its address is the blog's (`theta_news`).
    groupId: post.inThetaNews ? null : post.groupId,
    ...(post.inThetaNews ? { pushOnly: true } : {}),
    rootPostId: post.rootPostId,
    // The PRE-EXISTING post, which is why reactions group by it — see
    // GROUPABLE_BY_POST_TYPES and OSO-382.
    postId: post.postId,
    data: {
      ...actor.data,
      reaction: input.emoji,
      ...(post.rootTitle ? { topic_title: post.rootTitle } : {}),
      excerpt: excerpt(post.bodyRaw, EXCERPT_LENGTH),
      // The push's heading (OSO-1177, `activity-push.ts`); the sentence does not name it.
      ...(post.groupName ? { group: post.groupName } : {}),
      ...(post.inThetaNews ? { theta_news: true } : {}),
    },
  });
}

/**
 * A REACTION TAKEN BACK — OSO-1470, the `on_reaction_removed` half of NP4.
 * `remaining` is the reactor's latest emoji still on the post, after the
 * delete: while there is one the row names it (0078, as on a set); once there
 * is none the row goes, read or not (drizzle/0139), so the bell no longer
 * says somebody reacted to a comment that shows no reaction.
 *
 * Returns true when an UNREAD row went: the author's badge moved, and the
 * route syncs it after commit.
 */
export async function withdrawReaction(
  ctx: DataContext,
  input: { postId: number; authorId: number | null; remaining: string | null },
): Promise<boolean> {
  if (input.authorId == null) return false;
  const target = { userId: input.authorId, postId: input.postId };
  if (input.remaining != null) {
    await notificationsRepo.setReactionNotificationEmoji(ctx, { ...target, emoji: input.remaining });
    return false;
  }
  return notificationsRepo.withdrawReactionNotification(ctx, target);
}

/* -------------------------------------------------------------------------- */
/* Membership                                                                 */
/* -------------------------------------------------------------------------- */

/** Somebody asked to join: every active ADMIN of the group hears about it. */
export async function notifyMembershipRequested(
  ctx: DataContext,
  input: { groupId: number; applicantId: number },
): Promise<void> {
  const group = await producersRepo.groupRef(ctx, input.groupId);
  if (!group) return;
  const applicant = await producersRepo.actorRef(ctx, input.applicantId);
  if (!applicant) return;

  const admins = await producersRepo.groupAdminIds(ctx, input.groupId);
  const recipients = admins.filter((id) => id !== input.applicantId);
  if (recipients.length === 0) return;

  await notifyMany(ctx, recipients, {
    actorId: applicant.id,
    notificationType: NOTIFICATION_TYPES.membershipRequest,
    groupId: group.id,
    data: {
      display_name: display(applicant),
      group: group.name,
      group_id: group.id,
      // The applicant, so the notification can link straight to their card.
      user_id: applicant.id,
    },
  });
}

/**
 * SOMEBODY CAME INTO A PARENT THROUGH ONE OF ITS SUB-GROUPS — OSO-1495 (D9).
 *
 * An invitation to a members-only sub-group also joins the parents it
 * requires, past their approval, so the parent's own DIRECT admins hear who
 * came in and through which sub-group (`app_group_admin_ids`: an ancestor's
 * admin above the parent is not told). Bell only, collapsed per parent.
 */
export async function notifyJoinedViaSubGroup(
  ctx: DataContext,
  input: { parentGroupId: number; subGroupId: number; userId: number; subGroupName?: string },
): Promise<void> {
  const parent = await producersRepo.groupRef(ctx, input.parentGroupId);
  if (!parent) return;
  const newcomer = await producersRepo.actorRef(ctx, input.userId);
  if (!newcomer) return;
  // Given when the newcomer cannot see the sub-group yet (see `joinParentChain`).
  const subName = input.subGroupName ?? (await producersRepo.groupRef(ctx, input.subGroupId))?.name ?? null;

  const recipients = (await producersRepo.groupAdminIds(ctx, parent.id)).filter((id) => id !== input.userId);
  if (recipients.length === 0) return;

  await notifyMany(ctx, recipients, {
    actorId: newcomer.id,
    notificationType: NOTIFICATION_TYPES.joinedViaSubGroup,
    groupId: parent.id,
    bellOnly: true,
    data: {
      display_name: display(newcomer),
      group: parent.name,
      group_id: parent.id,
      user_id: newcomer.id,
      sub_group_id: input.subGroupId,
      sub_group_name: subName,
    },
  });
}

/**
 * An application was approved. The APPROVER is the actor and the applicant is
 * the recipient, so an admin approving their own pending row (possible after a
 * role change) is correctly silent.
 */
export async function notifyMembershipApproved(
  ctx: DataContext,
  input: { groupId: number; userId: number; actorId: number },
): Promise<void> {
  const group = await producersRepo.groupRef(ctx, input.groupId);
  if (!group) return;

  await notify(ctx, {
    userId: input.userId,
    actorId: input.actorId,
    notificationType: NOTIFICATION_TYPES.membershipApproved,
    groupId: group.id,
    data: {
      group: group.name,
      group_id: group.id,
    },
  });
}

/**
 * A moderator suspended a member (OSO-1105). The member is told when it ends
 * and why. `actorId` stays null, as for `notifyPostRejected`: which moderator
 * decided is not part of the decision.
 */
export async function notifyMembershipSuspended(
  ctx: DataContext,
  input: { groupId: number; userId: number; until: Date; reason: string },
): Promise<void> {
  const group = await producersRepo.groupRef(ctx, input.groupId);
  if (!group) return;

  await notify(ctx, {
    userId: input.userId,
    actorId: null,
    notificationType: NOTIFICATION_TYPES.membershipSuspended,
    groupId: group.id,
    data: {
      group: group.name,
      group_id: group.id,
      until: input.until.toISOString(),
      reason: input.reason,
    },
  });
}

/** The suspension ran out (the hourly sweep) or a moderator lifted it. */
export async function notifyMembershipSuspensionEnded(
  ctx: DataContext,
  /** `rejoin`: they had left while suspended — they may JOIN again, not write. */
  input: { groupId: number; userId: number; rejoin?: boolean },
): Promise<void> {
  const group = await producersRepo.groupRef(ctx, input.groupId);
  if (!group) return;

  await notify(ctx, {
    userId: input.userId,
    actorId: null,
    notificationType: NOTIFICATION_TYPES.membershipSuspensionEnded,
    groupId: group.id,
    data: { group: group.name, group_id: group.id, ...(input.rejoin ? { rejoin: true } : {}) },
  });
}

/**
 * Theta's team closed somebody's report of a group (OSO-1527). The reporter
 * hears that it was looked at, and nothing else: no actor (which staff member
 * is not theirs to know, as `notifyMembershipSuspended`), no verdict, no note;
 * only the `reply` the staff wrote for them, if any.
 * The name is the report's, read by the staff queue, so a group the closing
 * admin cannot list still names itself.
 */
export async function notifyGroupReportResolved(
  ctx: DataContext,
  input: { userId: number; groupId: number; groupName: string | null; reply: string | null },
): Promise<void> {
  await notify(ctx, {
    userId: input.userId,
    actorId: null,
    notificationType: NOTIFICATION_TYPES.groupReportResolved,
    groupId: input.groupId,
    bellOnly: true,
    data: { ...(input.groupName ? { group: input.groupName } : {}), group_id: input.groupId, ...(input.reply ? { reply: input.reply } : {}) },
  });
}

/* Theta's staff on content reported as illegal (OSO-1595) */

/**
 * To the author of a post or comment Theta's staff hid or deleted. No actor
 * (which staff member is not theirs to know), never who reported. The row
 * stores what the author was told, as `postRejected`'s does: the decision
 * page (`/afgoerelser/{id}`) reads it. Bell only; the email goes beside it
 * (`modules/moderation/staff-removal.ts`). The created row, for its id.
 */
export async function notifyContentRemovedByTheta(
  ctx: DataContext,
  input: {
    authorId: number;
    groupId: number;
    groupName: string | null;
    postId: number;
    isComment: boolean;
    removal: "hidden" | "deleted";
    category: string;
    note: string | null;
    bodyRaw: string;
  },
): Promise<{ id: number } | null> {
  return notify(ctx, {
    userId: input.authorId,
    actorId: null,
    notificationType: NOTIFICATION_TYPES.contentRemovedByTheta,
    groupId: input.groupId,
    // The post itself, so the scrub on an author's own delete can reach the excerpt.
    postId: input.postId,
    bellOnly: true,
    data: {
      ...(input.groupName ? { group: input.groupName } : {}),
      group_id: input.groupId,
      excerpt: excerpt(input.bodyRaw, EXCERPT_LENGTH),
      removal: input.removal,
      category: input.category,
      is_comment: input.isComment,
      ...(input.note ? { review_note: input.note } : {}),
    },
  });
}

/**
 * To the group's admins and moderators (parent-group admins too), minus the
 * author: Theta made a decision in their group that they cannot undo. The
 * author's name, the category and the note. NEVER the content (it may be
 * illegal, so it is not repeated to more people) and never who reported.
 */
export async function notifyGroupContentRemovedByTheta(
  ctx: DataContext,
  input: {
    recipientIds: number[];
    groupId: number;
    groupName: string | null;
    authorName: string | null;
    isComment: boolean;
    removal: "hidden" | "deleted";
    category: string;
    note: string | null;
  },
): Promise<void> {
  if (input.recipientIds.length === 0) return;
  await notifyMany(ctx, input.recipientIds, {
    actorId: null,
    notificationType: NOTIFICATION_TYPES.groupContentRemovedByTheta,
    groupId: input.groupId,
    bellOnly: true,
    data: {
      ...(input.groupName ? { group: input.groupName } : {}),
      group_id: input.groupId,
      ...(input.authorName ? { author_name: input.authorName } : {}),
      removal: input.removal,
      category: input.category,
      is_comment: input.isComment,
      ...(input.note ? { review_note: input.note } : {}),
    },
  });
}

/** To a reporter: Theta removed what they reported, or did not. Never the note, only a `reply` written for them. */
export async function notifyContentReportResolved(
  ctx: DataContext,
  input: { userId: number; groupId: number; groupName: string | null; isComment: boolean; removed: boolean; reply: string | null },
): Promise<void> {
  await notify(ctx, {
    userId: input.userId,
    actorId: null,
    notificationType: NOTIFICATION_TYPES.contentReportResolved,
    groupId: input.groupId,
    bellOnly: true,
    data: {
      ...(input.groupName ? { group: input.groupName } : {}),
      group_id: input.groupId,
      is_comment: input.isComment,
      outcome: input.removed ? "removed" : "dismissed",
      ...(input.reply ? { reply: input.reply } : {}),
    },
  });
}

/** An invitation was accepted: the person who sent it hears about it. */
export async function notifyInviteAccepted(
  ctx: DataContext,
  input: { groupId: number; inviterId: number | null; accepterId: number },
): Promise<void> {
  if (input.inviterId == null) return;
  const group = await producersRepo.groupRef(ctx, input.groupId);
  if (!group) return;
  const accepter = await producersRepo.actorRef(ctx, input.accepterId);
  if (!accepter) return;

  await notify(ctx, {
    userId: input.inviterId,
    actorId: accepter.id,
    notificationType: NOTIFICATION_TYPES.inviteAccepted,
    groupId: group.id,
    data: {
      display_name: display(accepter),
      group: group.name,
      group_id: group.id,
    },
  });
}

/**
 * Somebody came onto Theta through a member's personal link (OSO-454): the
 * link's creator hears about it. Called once, at ACTIVATION — see
 * `inviteeJoined` in ./types.ts for why not at signup. No group: the link
 * recommends groups but brought them into none.
 */
export async function notifyInviteeJoined(
  ctx: DataContext,
  input: { inviterId: number; newcomerId: number },
): Promise<void> {
  const newcomer = await producersRepo.actorRef(ctx, input.newcomerId);
  if (!newcomer) return;

  await notify(ctx, {
    userId: input.inviterId,
    actorId: newcomer.id,
    notificationType: NOTIFICATION_TYPES.inviteeJoined,
    data: { display_name: display(newcomer), user_id: newcomer.id },
  });
}

/** "Tilføj som kontakt" (OSO-2339, D6): the recipient hears who asked. */
export async function notifyContactRequest(
  ctx: DataContext,
  input: { fromId: number; toId: number; requestId: number },
): Promise<void> {
  const sender = await producersRepo.actorRef(ctx, input.fromId);
  if (!sender) return;
  await notify(ctx, {
    userId: input.toId,
    actorId: sender.id,
    notificationType: NOTIFICATION_TYPES.contactRequest,
    data: { display_name: display(sender), user_id: sender.id, contact_request_id: input.requestId },
  });
}

/** The request was accepted: its sender hears who accepted it (D6). */
export async function notifyContactAccepted(
  ctx: DataContext,
  input: { requesterId: number; accepterId: number },
): Promise<void> {
  const accepter = await producersRepo.actorRef(ctx, input.accepterId);
  if (!accepter) return;
  await notify(ctx, {
    userId: input.requesterId,
    actorId: accepter.id,
    notificationType: NOTIFICATION_TYPES.contactAccepted,
    data: { display_name: display(accepter), user_id: accepter.id },
  });
}

/**
 * …AND THE REQUEST WENT: its sender took it back, or the nightly purge did at
 * 90 days. The recipient's bell row for it goes, read or not, the way a
 * withdrawn ask to attend takes its row (`withdrawEventAttendanceRequested`),
 * so the bell neither counts nor offers a question nobody is asking. `ctx` is
 * a SYSTEM context (the purge's own, or the sender's route through
 * `withdrawContactRequestNotification`): the rows are the recipients'. Who
 * lost an unread row gets their badge synced after commit.
 */
export async function withdrawContactRequestNotifications(
  ctx: DataContext,
  pairs: readonly { fromUserId: number; toUserId: number }[],
): Promise<void> {
  const moved = await notificationsRepo.deleteWithdrawnContactRequestNotificationsForJob(ctx, pairs);
  if (moved.length === 0) return;
  const run = async (): Promise<void> => {
    for (const userId of moved) await syncBadge(userId);
  };
  if (!afterCommit(ctx.tx, run)) await run();
}

/**
 * The sender's withdraw, once it committed: opens its own system context, as
 * the route may not. Never fails the request, which has already succeeded; a
 * row left behind only points at a profile with nothing to answer.
 */
export async function withdrawContactRequestNotification(pair: {
  fromUserId: number;
  toUserId: number;
}): Promise<void> {
  try {
    await notificationsRepo.withSystemData((ctx) => withdrawContactRequestNotifications(ctx, [pair]));
  } catch (error) {
    reportError(error, { where: "contact-request-withdraw-notification" });
  }
}

/**
 * A WITHDRAW-AND-SEND WITHIN 30 DAYS PINGS NOBODY AGAIN, BUT IS STILL IN THE
 * BELL (OSO-2339). The withdraw took the recipient's row, so once the resend
 * committed, a live request with no row gets one back: bell only, no push and
 * no e-mail, so the "told once per 30 days" promise holds. They were told
 * already, so the row comes back READ and dated at that first notice (the
 * request's `createdAt`): a withdraw-and-send loop neither raises their badge
 * (no sync, as nothing it counts moved) nor lifts the row to the top. Opens
 * its own system context, as the route may not, and never fails the request.
 */
export async function retellContactRequestQuietly(
  pair: { fromUserId: number; toUserId: number },
  opts: { seen: boolean },
): Promise<void> {
  let moved = false;
  try {
    await notificationsRepo.withSystemData(async (ctx) => {
      const requestId = await notificationsRepo.liveContactRequestWithoutNotificationForJob(ctx, pair);
      if (requestId == null) return;
      const sender = await producersRepo.actorRef(ctx, pair.fromUserId);
      if (!sender) return;
      const row = await notify(ctx, {
        userId: pair.toUserId,
        actorId: sender.id,
        notificationType: NOTIFICATION_TYPES.contactRequest,
        data: { display_name: display(sender), user_id: sender.id, contact_request_id: requestId },
        bellOnly: true,
      });
      if (!row) return;
      // Told before (see addContact): read, at the first notice's date. Never told: unread, and the badge follows.
      if (opts.seen) await notificationsRepo.backdateContactRequestNotificationForJob(ctx, row.id, requestId);
      else moved = true;
    });
    if (moved) await syncBadge(pair.toUserId);
  } catch (error) {
    reportError(error, { where: "contact-request-retell-notification" });
  }
}

/**
 * AN ACCOUNT THAT GOES TAKES ITS CONTACT REQUESTS' BELL ROWS WITH IT
 * (OSO-2339), as a withdraw would: otherwise each recipient keeps "Ada vil
 * gerne være din kontakt" with no actor (`notifications.actor_id` is SET NULL)
 * for good, counted in the badge, linking to a dead profile, out of reach of
 * the withdraw cleanup and the expiry. Call it in the deletion's transaction,
 * BEFORE `usersRepo.deleteAccount`: every deletion path does (`DELETE /me`,
 * `DELETE /admin/users/{id}`).
 *
 * NOT IN THE DELETION'S TRANSACTION, because it cannot be: the rows are the
 * recipients' and `notifications` is owner-only under RLS, for the deleter and
 * for staff alike. So the recipients are read now (the requests and contacts
 * cascade with the account) and their rows go once the deletion COMMITTED,
 * on the system context, by their NULL actor: a deletion that rolls back
 * takes nothing from a live request. A process that dies in between leaves
 * the rows as before this existed, nothing worse. Badges follow.
 */
export async function forgetContactRequestsOfDeletedAccount(ctx: DataContext, userId: number): Promise<void> {
  // Best effort, as the rest is: a failed read never stops the deletion.
  let recipients: Awaited<ReturnType<typeof notificationsRepo.contactRequestRecipientsForJob>>;
  try {
    recipients = await notificationsRepo.withSystemData((sys) =>
      notificationsRepo.contactRequestRecipientsForJob(sys, userId),
    );
  } catch (error) {
    reportError(error, { where: "contact-request-account-deletion" });
    return;
  }
  if (recipients.length === 0) return;
  const run = async (): Promise<void> => {
    const moved = await notificationsRepo.withSystemData((sys) =>
      notificationsRepo.deleteOrphanedContactRequestNotificationsForJob(sys, recipients),
    );
    for (const id of moved) await syncBadge(id);
  };
  // Not before: the actor is still set until the commit, so it would find nothing.
  if (!afterCommit(ctx.tx, run)) {
    reportError(new Error("forgetContactRequestsOfDeletedAccount: no after-commit list"), {
      where: "contact-request-account-deletion",
    });
  }
}

/**
 * A BLOCK READS LIKE A WITHDRAW AND A DECLINE (D7), in the bell too: the
 * blocked person loses the row for the blocker's request, as a withdraw takes
 * it, and the blocker's rows from the blocked person are read, as a decline
 * reads them. `ctx` is the BLOCKER's request transaction (the read is theirs,
 * and the caller syncs their badge); the delete waits for its commit, which
 * withdrew the request, and opens its own system context.
 */
export async function severContactRequestNotificationsOnBlock(
  ctx: DataContext,
  pair: { blockerId: number; blockedId: number },
): Promise<void> {
  if (ctx.viewer.id !== pair.blockerId) throw new Error("severContactRequestNotificationsOnBlock: not the blocker's context");
  await notificationsRepo.markContactRequestNotificationsRead(ctx, pair.blockedId);
  const run = () => withdrawContactRequestNotification({ fromUserId: pair.blockerId, toUserId: pair.blockedId });
  if (!afterCommit(ctx.tx, run)) await run();
}

/**
 * An invitation reached somebody who ALREADY HAS AN ACCOUNT — spec §2.5.
 *
 * The whole point is that this replaces a mail rather than adding to one. The
 * existing-user arm of `POST /groups/{ref}/invites` used to send the same
 * "you are invited, click here" e-mail a stranger gets, to a person who is
 * signed in to the app it was telling them about. It is a notification now,
 * and whether it ALSO reaches them by e-mail is their own `groups` preference
 * — which is the difference §2.5 is asking for: a fact about a membership,
 * governed by the switch that governs the others, rather than an unconditional
 * transactional mail with no unsubscribe.
 *
 * `token` is carried so `notificationHref` can address the invitation page;
 * see the arm there for why that address and not the group's.
 */
export async function notifyInviteReceived(
  ctx: DataContext,
  input: {
    groupId: number;
    inviterId: number;
    inviteeId: number;
    token: string;
    /**
     * OSO-1499: the launch page mails a personal invitation to accounts too,
     * so this row is the bell and the push only, and that is the one mail.
     */
    noEmail?: boolean;
  },
): Promise<void> {
  const group = await producersRepo.groupRef(ctx, input.groupId);
  if (!group) return;
  const inviter = await producersRepo.actorRef(ctx, input.inviterId);
  if (!inviter) return;

  await notify(ctx, {
    userId: input.inviteeId,
    actorId: inviter.id,
    notificationType: NOTIFICATION_TYPES.inviteReceived,
    groupId: group.id,
    data: {
      display_name: display(inviter),
      group: group.name,
      group_id: group.id,
      invite_token: input.token,
    },
    ...(input.noEmail ? { pushOnly: true } : {}),
  });
}

/* -------------------------------------------------------------------------- */
/* Events                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * A new event: every active member of every group it appears in.
 *
 * `notifyBatch`, like a new post's fan-out (OSO-944): `notifyMany` was four or
 * five statements per member inside the create request. The decision per
 * member is the same one — `event_id` in the payload makes both weigh the
 * member's setting in each of their groups among the event's, so a member
 * who muted all of them gets no row, and one who muted only some still does.
 */
export async function notifyEventCreated(
  ctx: DataContext,
  input: { eventId: number; actorId: number; series?: { repeat: string; startsAt: Date } },
): Promise<void> {
  const event = await producersRepo.eventNotificationContext(ctx, input.eventId);
  if (!event) return;
  const creator = await producersRepo.actorRef(ctx, input.actorId);
  if (!creator) return;

  const data = eventCreatedData(creator, event, input.series);
  await notifyBatch(
    ctx,
    (await producersRepo.eventAudienceIds(ctx, input.eventId))
      .filter((id) => id !== input.actorId)
      .map((userId) => ({
        userId,
        actorId: creator.id,
        notificationType: NOTIFICATION_TYPES.eventCreated,
        ...(event.groupId == null ? {} : { groupId: event.groupId }),
        data,
      })),
  );
}

/**
 * THE PUSH FOR A POST'S CARD IN THE GROUP CHAT — OSO-1610.
 *
 * A member without the group's bell gets a push for the card as for any chat
 * message. THE PUSH ITSELF IS THE POST'S OWN, the one a bell member gets: the
 * same row type, text, faces and link, so a tap opens the post on every
 * platform (Android's DM notifier opens the chat for anything sent as a
 * message). It differs in three ways, all `pushAs`: the `messages` switch
 * decides it, the bell does not list it, and nothing is mailed.
 *
 * WHO, FOR THE CARD THE GROUP'S SWITCH WRITES: `app_post_card_push_audience`,
 * minus the people this post already told something more specific. A post
 * that names you pushes you once, as a mention, and a post that names @alle
 * has pushed everyone already; a second push for the card would be the same
 * post twice. A bell member is outside that audience, so nobody gets two
 * pushes for one new post.
 *
 * WHO, FOR A CARD A MEMBER SHARED BY HAND (OSO-1634): the post may be old, and
 * the share is news of its own, so it also pushes the bell member, the named
 * and everyone under @alle. Rather an extra push than a missing one.
 *
 * An event's cards are `notifyEventCards`.
 */
export async function notifyPostCard(
  ctx: DataContext,
  /** `sharerId`: who shared the post by hand (OSO-1634); their own share does not push them. */
  input: { messageId: number; postId: number; sharerId?: number | null },
): Promise<void> {
  // SHARED BY HAND, the post may be weeks old: what it told people when it was
  // new (the group's bell, a mention, @alle) does not cover the share, so the
  // share pushes them too. An extra push rather than a missing one (OSO-1634).
  const byHand = input.sharerId != null;
  const audience = (await producersRepo.postCardPushAudience(ctx, input.messageId, byHand)).filter(
    (userId) => userId !== input.sharerId,
  );
  if (audience.length === 0) return;
  const post = await producersRepo.postNotificationContext(ctx, input.postId);
  if (!post || post.groupId == null || post.authorId == null) return;

  if (!byHand && htmlMentionsEveryone(post.bodyHtml)) return;
  const named = new Set(byHand ? [] : await producersRepo.mentionedUserIds(ctx, input.postId));
  // A card shared by hand pushes in the sharer's name, unless it names nobody
  // (the post's anonymous author shared it): then it is the author's push.
  // In the sharer's name, so not to those who blocked the sharer: `notifyBatch`
  // leaves them out by the row's actor (OSO-2231). An unnamed card has none.
  const sharedBy = input.sharerId != null ? await producersRepo.postCardSharer(ctx, input.messageId) : null;
  const actor =
    sharedBy != null
      ? actorFacts(await producersRepo.actorRef(ctx, sharedBy), sharedBy, false)
      : actorFacts(await producersRepo.actorRef(ctx, post.authorId), post.authorId, post.isAnonymous);
  await notifyBatch(
    ctx,
    audience
      .filter((userId) => !named.has(userId))
      .map((userId) => ({
        userId,
        notificationType: NOTIFICATION_TYPES.postCreated,
        actorId: actor.visibleId,
        groupId: post.groupId,
        rootPostId: post.rootPostId,
        postId: post.postId,
        data: { ...postNotificationData(post, actor), ...(sharedBy != null ? { shared: true } : {}) },
        pushAs: NOTIFICATION_TYPES.directMessage,
      })),
  );
}

/**
 * THE PUSH FOR A NEW EVENT'S CARDS — ONE PER PERSON PER EVENT (OSO-1610).
 *
 * An event has a card in the chat of every group it is in, and one person can
 * sit in several of them. So the audience is worked out ONCE FOR THE EVENT:
 * everyone any of its cards would push (`app_post_card_push_audience`, per
 * card), each person once, minus
 *
 *   - whoever `notifyEventCreated` reaches in the bell or by push. That
 *     producer weighs a member's setting in EVERY one of the event's groups
 *     they are in, so the events bell in one group covers the event; the same
 *     question is asked here per group, and those people are left to it;
 *   - whoever the description names: they are told once, as a mention
 *     (`notifyEventMentions`).
 *
 * The push is `eventCreated`'s own, by the event's creator. Called when the
 * event is CREATED and never after: a group added to an existing event gets
 * its card, unread, and no push.
 */
export async function notifyEventCards(
  ctx: DataContext,
  input: {
    eventId: number;
    /** The cards just written, one per chat. */
    messageIds: number[];
    /** The people the description names. */
    named: readonly number[];
    series?: { repeat: string; startsAt: Date } | undefined;
  },
): Promise<void> {
  const seats = new Set<number>();
  for (const messageId of input.messageIds) {
    for (const userId of await producersRepo.postCardPushAudience(ctx, messageId)) seats.add(userId);
  }
  for (const userId of input.named) seats.delete(userId);
  if (seats.size === 0) return;

  const event = await producersRepo.eventNotificationContext(ctx, input.eventId);
  if (!event || event.authorId == null) return;
  const creator = await producersRepo.actorRef(ctx, event.authorId);
  if (!creator) return;

  // `notifyBatch`'s own question for `eventCreated`, per member, over each of
  // the event's groups they are in (`eventGroupsByUser` there).
  const theirGroups = new Map<number, number[]>();
  for (const m of await eventsRepo.eventMemberIds(ctx, input.eventId)) {
    if (!seats.has(m.userId)) continue;
    const list = theirGroups.get(m.userId);
    if (list) list.push(m.groupId);
    else theirGroups.set(m.userId, [m.groupId]);
  }
  const { preferences, overrides } = await notificationsRepo.deliveryContextsForJob(ctx, {
    userIds: [...seats],
    groupIds: [...new Set([...theirGroups.values()].flat())],
  });
  // In the bell or pushed, NOT mailed: "the bell covers this member" means
  // the same here as for a post's card (`app_wants_post_notification`), so a
  // member whose only setting is the group's e-mail override, who has the
  // card unread, is pushed for it.
  const toldByTheEvent = (userId: number) =>
    (theirGroups.get(userId) ?? []).some((groupId) => {
      const input = {
        notificationType: NOTIFICATION_TYPES.eventCreated,
        preferences: preferences.get(userId) ?? null,
        override: overrides.get(`${userId}:${groupId}`) ?? null,
      };
      return shouldShowInApp(input) || shouldSendPush(input);
    });

  const data = eventCreatedData(creator, event, input.series);
  await notifyBatch(
    ctx,
    [...seats]
      .filter((userId) => !toldByTheEvent(userId))
      .map((userId) => ({
        userId,
        actorId: creator.id,
        notificationType: NOTIFICATION_TYPES.eventCreated,
        ...(event.groupId == null ? {} : { groupId: event.groupId }),
        data,
        pushAs: NOTIFICATION_TYPES.directMessage,
      })),
  );
}

/** What a new event's notification says: one shape for the bell's row and the chat card's push. */
function eventCreatedData(
  creator: ActorRef,
  event: { id: number; title: string; groupName: string | null },
  series?: { repeat: string; startsAt: Date },
): NotificationData {
  return {
    display_name: display(creator),
    ...eventPayload(event),
    // OSO-1283: the one notification for a whole series ("hver tirsdag kl. 17.00").
    ...(series ? { series_repeat: series.repeat, starts_at: series.startsAt.toISOString() } : {}),
  };
}

/**
 * SOMEBODY NAMED YOU IN AN EVENT'S DESCRIPTION — OSO-728.
 *
 * `userIds` is who the description names THAT WAS NOT NAMED BEFORE (the
 * PATCH route diffs against the old text), so an edit that fixes a comma tells
 * nobody twice. Of those, only people who can already see the event are told:
 * an ACTIVE member of one of its groups, which is quirk NP6's rule for a post
 * mention and for the same reason — naming somebody must not send an excerpt of
 * a private group's event to a non-member. The author is never told about
 * themselves.
 *
 * `notifyMany`, not `notifyBatch`: a handful of NAMED people, and being named
 * cuts through a muted group — the same choice a personal post mention makes.
 * The rows are the bell's; push and e-mail follow the `mentions` switch.
 */
export async function notifyEventMentions(
  ctx: DataContext,
  input: { eventId: number; actorId: number; userIds: number[] },
): Promise<void> {
  const named = input.userIds.filter((id) => id !== input.actorId);
  if (named.length === 0) return;

  const event = await producersRepo.eventNotificationContext(ctx, input.eventId);
  if (!event) return;
  const actor = await producersRepo.actorRef(ctx, input.actorId);
  if (!actor) return;

  const members = new Set(await producersRepo.eventAudienceIds(ctx, input.eventId));
  const recipients = named.filter((id) => members.has(id));
  if (recipients.length === 0) return;

  await notifyMany(ctx, recipients, {
    actorId: actor.id,
    notificationType: NOTIFICATION_TYPES.eventMention,
    ...(event.groupId == null ? {} : { groupId: event.groupId }),
    data: {
      display_name: display(actor),
      ...eventPayload(event),
    },
  });
}

/**
 * The event moved, was renamed, or changed venue. Only people who said they
 * are GOING or INTERESTED are told — `not_going` answered the question already.
 *
 * `changedFields` is the plugin's `notable_fields` set (`starts_at`, `ends_at`,
 * `location`, `title`); the caller decides it, because only the caller has the
 * before-and-after. An empty set means nothing notable moved and nothing is
 * sent.
 */
export async function notifyEventUpdated(
  ctx: DataContext,
  input: { eventId: number; actorId: number; changedFields: string[]; told?: Set<number> },
): Promise<void> {
  if (input.changedFields.length === 0) return;

  const event = await producersRepo.eventNotificationContext(ctx, input.eventId);
  if (!event) return;
  const editor = await producersRepo.actorRef(ctx, input.actorId);

  const recipients = (
    await producersRepo.eventRsvpUserIds(ctx, input.eventId, [
      "going",
      "interested",
    ])
  ).filter((id) => id !== input.actorId && !input.told?.has(id));
  if (recipients.length === 0) return;
  for (const id of recipients) input.told?.add(id);

  await notifyMany(ctx, recipients, {
    actorId: editor?.id ?? null,
    notificationType: NOTIFICATION_TYPES.eventUpdated,
    ...(event.groupId == null ? {} : { groupId: event.groupId }),
    data: {
      ...(editor ? { display_name: display(editor) } : {}),
      changed_fields: input.changedFields,
      ...eventPayload(event),
    },
  });
}

/**
 * The event was called off. Same audience as an update.
 *
 * `told` (OSO-1283, both producers): the people an "Alle kommende" change
 * already told about an earlier date of the series; they are skipped and the
 * ones told here added, so a person on twenty dates hears it once.
 */
export async function notifyEventCancelled(
  ctx: DataContext,
  input: { eventId: number; actorId: number; told?: Set<number>; from?: Date | undefined },
): Promise<void> {
  const event = await producersRepo.eventNotificationContext(ctx, input.eventId);
  if (!event) return;
  const actor = await producersRepo.actorRef(ctx, input.actorId);

  const recipients = (
    // A waiting requester is told too, or their "afventer" never ends.
    await producersRepo.eventRsvpUserIds(ctx, input.eventId, [
      "going",
      "interested",
      "requested",
    ])
  ).filter((id) => id !== input.actorId && !input.told?.has(id));
  if (recipients.length === 0) return;
  for (const id of recipients) input.told?.add(id);

  await notifyMany(ctx, recipients, {
    actorId: actor?.id ?? null,
    notificationType: NOTIFICATION_TYPES.eventCancelled,
    ...(event.groupId == null ? {} : { groupId: event.groupId }),
    data: {
      ...(actor ? { display_name: display(actor) } : {}),
      ...eventPayload(event),
      // "Alle kommende" (OSO-1283): the date the series is cancelled from.
      ...(input.from ? { cancelled_from: input.from.toISOString() } : {}),
    },
  });
}

/**
 * Somebody said they are GOING, and had not said so before. The organisers
 * hear about it — the creator and the co-editors in force (OSO-1228), and
 * nobody for being a group admin, so an admin who wants these is added as an
 * editor. A group organizing the event changes nothing here: its creator is
 * an editor of it still. "interested" and "not_going" are silent, exactly as
 * `was_new_going` decided in the plugin.
 *
 * Also the moment an event can become FULL — one call covers both, because
 * they are one user action and the second depends on the first.
 */
export async function notifyEventRsvp(
  ctx: DataContext,
  input: {
    eventId: number;
    actorId: number;
    status: "going" | "interested" | "not_going";
    previousStatus: "going" | "interested" | "not_going" | null;
  },
): Promise<void> {
  if (input.status !== "going" || input.previousStatus === "going") return;

  const event = await producersRepo.eventNotificationContext(ctx, input.eventId);
  if (!event) return;
  const guest = await producersRepo.actorRef(ctx, input.actorId);
  if (!guest) return;

  const editors = await eventOrganizersRepo.activeEditorsFor(ctx, [event.id]);
  const organisers = [event.authorId, ...editors.map((e) => e.userId)].filter(
    (id): id is number => id != null && id !== input.actorId,
  );
  await notifyMany(ctx, organisers, {
    actorId: guest.id,
    notificationType: NOTIFICATION_TYPES.eventRsvp,
    ...(event.groupId == null ? {} : { groupId: event.groupId }),
    data: {
      display_name: display(guest),
      ...eventPayload(event),
    },
  });

  await notifyEventFull(ctx, event);
}

/**
 * The event just reached capacity: everyone who is only INTERESTED is told,
 * because that is the moment their maybe stops being available.
 *
 * IT IS AN EQUALITY BECAUSE IT IS A TRANSITION, AND THIS PRODUCER IS SHARED
 * The equality is "this RSVP is the one that filled the event". It briefly
 * became `going >= capacity`, on the argument that /api/v1 enforces capacity
 * (`409 eventAtCapacity`, §2.8 #73) so the count can no longer climb past it,
 * and that a migrated event already sitting above capacity would otherwise
 * stay silent forever. BOTH HALVES OF THAT ARGUMENT WERE WRONG, and the way
 * they were wrong is the reason this comment is long.
 *
 * THE FIRST HALF WAS TRUE OF ONLY ONE CALLER. `notifyEventFull` is reached
 * from `notifyEventRsvp`, and `notifyEventRsvp` is called by BOTH
 * `PUT /api/v1/events/{id}/rsvp` AND the still-live legacy
 * `POST /theta/events/:id/rsvp`, whose own comment says "Capacity is NOT
 * enforced, exactly as before". On that surface the count really does keep
 * climbing, and `>=` made every RSVP past capacity re-blast a "fully booked"
 * notification — plus a push job and an email — to every interested user.
 * `notify()` de-dupes nothing across calls (`service.ts` only collapses the
 * userId list WITHIN one call), so five RSVPs into a two-seat event became
 * four fan-outs where there should be one. A producer shared by an enforcing
 * and a non-enforcing caller has to be right for the non-enforcing one.
 *
 * THE SECOND HALF NEVER FIRED. On /api/v1 an event already above capacity
 * refuses every new `going` at the 409 before this code is reached, so `>=`
 * bought nothing there either: `notifyEventRsvp` returns early unless the
 * status is a NEW `going`, and a new `going` into a full event does not exist
 * on that surface. `>=` and `===` are the same function for the v1 caller and
 * different ones for the legacy caller — which is why the equality needs no
 * caller-awareness, and why a `capacityEnforced` flag would have been a
 * parameter with one correct value.
 *
 * WHAT IT COSTS. A migrated event sitting at `going > capacity` is never
 * announced as full. That is legacy parity, it is what the interested users
 * have already lived with, and the alternative on the legacy route is a
 * notification storm — the loud failure is worse than the silent one here.
 *
 * IT STILL FIRES ONCE PER FILL, AND AGAIN IF THE SEAT REOPENS: a retraction
 * followed by somebody else taking the last seat announces it a second time,
 * which is correct, because the seat really did reopen and close.
 */
async function notifyEventFull(
  ctx: DataContext,
  event: NonNullable<
    Awaited<ReturnType<typeof producersRepo.eventNotificationContext>>
  >,
): Promise<void> {
  if (event.capacity == null) return;
  const going = await producersRepo.eventGoingCount(ctx, event.id);
  if (going !== event.capacity) return;

  const interested = await producersRepo.eventRsvpUserIds(ctx, event.id, [
    "interested",
  ]);
  if (interested.length === 0) return;

  await notifyMany(ctx, interested, {
    notificationType: NOTIFICATION_TYPES.eventFull,
    ...(event.groupId == null ? {} : { groupId: event.groupId }),
    data: eventPayload(event),
  });
}

/**
 * YOU WERE MADE A CO-EDITOR OF AN EVENT — OSO-1228. One person, told by the
 * creator or group admin who added them; never when they added themselves.
 */
export async function notifyEventEditorAdded(
  ctx: DataContext,
  input: { eventId: number; actorId: number; userId: number },
): Promise<void> {
  if (input.userId === input.actorId) return;
  const event = await producersRepo.eventNotificationContext(ctx, input.eventId);
  if (!event) return;
  const actor = await producersRepo.actorRef(ctx, input.actorId);
  if (!actor) return;
  await notify(ctx, {
    userId: input.userId,
    actorId: actor.id,
    notificationType: NOTIFICATION_TYPES.eventEditorAdded,
    ...(event.groupId == null ? {} : { groupId: event.groupId }),
    data: { display_name: display(actor), ...eventPayload(event) },
  });
}

/**
 * INVITED BY NAME (OSO-2342, D10): "{navn} har inviteret dig til «…»". The
 * caller passes only the people NEW on the list, so nobody hears it twice.
 * A block either way drops the pair, silently: the organizer's answer does
 * not change, only who is told. Never mailed.
 */
export async function notifyEventInvitation(
  ctx: DataContext,
  input: { eventId: number; actorId: number; userIds: number[] },
): Promise<void> {
  if (input.userIds.length === 0) return;
  const event = await producersRepo.eventNotificationContext(ctx, input.eventId);
  if (!event) return;
  const actor = await producersRepo.actorRef(ctx, input.actorId);
  if (!actor) return;
  const blocked = await producersRepo.blockedEitherWayAmong(ctx, actor.id, input.userIds);
  await notifyMany(
    ctx,
    input.userIds.filter((id) => !blocked.has(id)),
    {
      actorId: actor.id,
      notificationType: NOTIFICATION_TYPES.eventInvitation,
      ...(event.groupId == null ? {} : { groupId: event.groupId }),
      pushOnly: true,
      data: { display_name: display(actor), ...eventPayload(event) },
    },
  );
}

/** What was reported to Theta's staff. */
export type StaffReportSubject = "post" | "comment" | "messages" | "group";

/**
 * A REPORT LANDED IN THETA'S QUEUE: every site admin and site moderator is
 * told, in the bell and by push, unless they switched it off on
 * `/admin/reports`. The reporter and the reported person are left out, as the
 * queue never lists a report about its reader. Only the KIND is written: a
 * push shows on a lock screen, and the case is read in the queue.
 */
export async function notifyStaffReport(
  ctx: DataContext,
  input: { subject: StaffReportSubject; reporterId: number; reportedUserId?: number | null },
): Promise<void> {
  const recipients = (await usersRepo.siteStaffIds(ctx)).filter(
    (id) => id !== input.reporterId && id !== input.reportedUserId,
  );
  await notifyMany(ctx, recipients, {
    actorId: null,
    notificationType: NOTIFICATION_TYPES.staffReport,
    data: { subject: input.subject },
  });
}

/**
 * SOMEBODY ASKED TO ATTEND AN INVITE-ONLY EVENT — "Efter invitation".
 *
 * The audience is `notifyEventRsvp`'s: the creator and the co-editors in force,
 * never the requester themselves. Called once, when the request is first
 * created (a note edited later says nothing). A muted event stays silent:
 * `data.event_id` is all `notify()` needs for that, and this type is not
 * mute-exempt — it is activity on the event, not a decision about you.
 */
export async function notifyEventAttendanceRequested(
  ctx: DataContext,
  input: { eventId: number; actorId: number },
): Promise<void> {
  const event = await producersRepo.eventNotificationContext(ctx, input.eventId);
  if (!event) return;
  const requester = await producersRepo.actorRef(ctx, input.actorId);
  if (!requester) return;

  const editors = await eventOrganizersRepo.activeEditorsFor(ctx, [event.id]);
  const organisers = [event.authorId, ...editors.map((e) => e.userId)].filter(
    (id): id is number => id != null && id !== input.actorId,
  );
  if (organisers.length === 0) return;
  await notifyMany(ctx, organisers, {
    actorId: requester.id,
    notificationType: NOTIFICATION_TYPES.eventAttendanceRequested,
    ...(event.groupId == null ? {} : { groupId: event.groupId }),
    data: {
      display_name: display(requester),
      ...eventPayload(event),
    },
  });
}

/**
 * …AND THE REQUEST STOPPED PENDING — OSO-1305. Approved, declined, withdrawn
 * or answered some other way: the organisers' bell row for it goes, read or
 * not, so "X, Y og 3 andre anmoder om at deltage" names only people still
 * waiting (drizzle/0142, which checks for itself that each request no longer
 * pends). Call it after the write that settled them; a still-pending id in
 * `requesterIds` is left alone. An organiser who lost an unread row gets
 * their badge synced after commit.
 */
export async function withdrawEventAttendanceRequested(
  ctx: DataContext,
  input: { eventId: number; requesterIds: number[] },
): Promise<void> {
  const moved = await notificationsRepo.withdrawAttendanceRequestNotifications(
    ctx,
    input.eventId,
    input.requesterIds,
  );
  if (moved.length === 0) return;
  const run = async (): Promise<void> => {
    for (const userId of moved) await syncBadge(userId);
  };
  if (!afterCommit(ctx.tx, run)) await run();
}

/**
 * …AND THEY STOPPED GOING. Answered "deltager ikke" or "interesseret",
 * retracted the answer, were declined or taken off the event: the organisers'
 * "deltager" row for them goes, read or not, so "Ada, Bo og 3 andre deltager"
 * names and counts only people still going (drizzle/0203, which checks for
 * itself that each actor no longer is). Call it after the write that changed
 * their answer; an id still going is left alone. An organiser who lost an
 * unread row gets their badge synced after commit.
 */
export async function withdrawEventRsvp(
  ctx: DataContext,
  input: { eventId: number; userIds: number[] },
): Promise<void> {
  const moved = await notificationsRepo.withdrawEventRsvpNotifications(
    ctx,
    input.eventId,
    input.userIds,
  );
  if (moved.length === 0) return;
  const run = async (): Promise<void> => {
    for (const userId of moved) await syncBadge(userId);
  };
  if (!afterCommit(ctx.tx, run)) await run();
}

/**
 * THE ORGANISERS ANSWERED — approved (`going`) or declined.
 *
 * FROM "ARRANGØRERNE", NEVER FROM THE EDITOR WHO CLICKED. No `actor_id` and no
 * `display_name`, the arrangement `postRejected` and `membershipSuspended`
 * use for a decision whose maker is not the recipient's business: the bell
 * then draws no face and the sentence names the organisers. `actorId` is used
 * only to keep the decider off their own list.
 *
 * `message` is the organisers' optional note on a decline (≤ 500 characters,
 * validated by the route), stored as written in `data.message`: plain text,
 * which every transport treats as text — the mail templates escape it. The
 * caller decides whether a decline carries it (only the first decline of a
 * person does); an approval never does.
 */
export async function notifyEventAttendanceDecided(
  ctx: DataContext,
  input: {
    eventId: number;
    actorId: number;
    userIds: number[];
    decision: "approve" | "decline";
    message: string | null;
  },
): Promise<void> {
  const recipients = [...new Set(input.userIds)].filter((id) => id !== input.actorId);
  if (recipients.length === 0) return;
  const event = await producersRepo.eventNotificationContext(ctx, input.eventId);
  if (!event) return;

  const message = input.decision === "decline" ? input.message?.trim() || null : null;
  await notifyMany(ctx, recipients, {
    actorId: null,
    notificationType:
      input.decision === "approve"
        ? NOTIFICATION_TYPES.eventAttendanceApproved
        : NOTIFICATION_TYPES.eventAttendanceDeclined,
    ...(event.groupId == null ? {} : { groupId: event.groupId }),
    data: {
      ...eventPayload(event),
      ...(input.decision === "decline" ? { message } : {}),
    },
  });
}

/**
 * A NEW POST IN A GROUPLESS EVENT'S DISCUSSION — OSO-1643 (D9). Its people
 * (`grouplessPeopleIds`: the organizers and everybody going or interested,
 * nobody removed) hear of it, not its author. `notifyBatch` weighs each by
 * their own `events` switches, and an event mute keeps the row away
 * (`withEventIds`). The caller does not call it for a held post (NP5).
 *
 * No group anywhere in the row: the discussion is filed under the host group,
 * which is nobody's to see, so the row names the event alone.
 */
export async function notifyGrouplessEventPost(
  ctx: DataContext,
  input: { eventId: number; postId: number; actorId: number },
): Promise<void> {
  const [event, actor, post] = await Promise.all([
    producersRepo.eventNotificationContext(ctx, input.eventId),
    producersRepo.actorRef(ctx, input.actorId),
    producersRepo.postNotificationContext(ctx, input.postId),
  ]);
  if (!event || !actor || !post) return;
  const recipients = (await eventsRepo.grouplessPeopleIds(ctx, input.eventId)).filter(
    (id) => id !== input.actorId,
  );
  if (recipients.length === 0) return;
  await notifyBatch(
    ctx,
    recipients.map((userId) => ({
      userId,
      notificationType: NOTIFICATION_TYPES.eventPost,
      actorId: actor.id,
      rootPostId: input.postId,
      postId: input.postId,
      data: {
        display_name: display(actor),
        excerpt: excerpt(post.bodyRaw, EXCERPT_LENGTH),
        event_title: event.title,
        event_id: event.id,
      },
    })),
  );
}

function eventPayload(event: {
  id: number;
  title: string;
  groupName: string | null;
}): NotificationData {
  return {
    event_title: event.title,
    event_id: event.id,
    ...(event.groupName ? { group: event.groupName } : {}),
  };
}

/* -------------------------------------------------------------------------- */
/* Moderation                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * THE MODERATION QUEUE HAS TWO SENTENCES AND ONE FAN-OUT
 *
 * `contentFlagged` (1013) is content that IS STILL VISIBLE — a member reported
 * it, or the wordlist caught it. `pendingApproval` (1022) is content NOBODY CAN
 * SEE until a moderator acts, which is the arm with a person waiting at the
 * other end: the author has posted, sees nothing, and cannot tell whether the
 * group is quiet or their post is invisible.
 *
 * The split is `moderationVerdict`'s `hold` and NOT the source of the flag: a
 * wordlist match leaves the post published, so it is news of the same kind a
 * report is, and only `approval_mode` withholds a post from the group. Until
 * the split the whole queue spoke with one sentence — "Indhold markeret til
 * gennemgang" — so a moderator could not tell the two apart, and they are not
 * equally urgent.
 *
 * Everything else the two share, and they share it HERE rather than in two
 * copies: the same recipients, the same `moderation` preference switch, the
 * same queue, and the same refusal to name an anonymous author (quirk NP3).
 *
 * THE FLAGGED POST'S AUTHOR IS NAMED — unless the post is anonymous.
 *
 * DIVERGENCE (quirk NP3). `on_content_flagged` put the author's handle and
 * display name into every moderator's notification unconditionally, so
 * reporting an anonymous post was a reliable way to have the platform tell the
 * group's moderators who wrote it. The moderation QUEUE hides the author of an
 * anonymous post (`postIsAnonymous` in the flag serializer); the notification
 * did not.
 */
async function notifyQueue(
  ctx: DataContext,
  input: {
    postId: number;
    groupId: number;
    reason: string | null;
    notificationType: number;
    /**
     * Nobody decided this — the wordlist or `approval_mode` did. It is what
     * separates the third sentence ("Indhold fanget af ordlisten") from the
     * one about a person having pressed Anmeld, and it is the only thing in
     * `data` that can: `actor_id` is null for a report too, deliberately.
     */
    automatic: boolean;
    /** The reporter, when a person filed this. Never told about their own report. */
    actorId: number | null;
  },
): Promise<void> {
  const post = await producersRepo.postNotificationContext(ctx, input.postId);
  if (!post) return;
  // Independent of each other and of the post: one round trip, not three.
  const [group, recipients] = await Promise.all([
    producersRepo.groupRef(ctx, input.groupId),
    producersRepo.flagNotifyRecipientIds(ctx, input.groupId),
  ]);
  if (!group) return;

  const audience = recipients.filter(
    (id) => id !== post.authorId && id !== input.actorId,
  );
  if (audience.length === 0) return;

  const author =
    post.isAnonymous || post.authorId == null
      ? null
      : await producersRepo.actorRef(ctx, post.authorId);

  await notifyMany(ctx, audience, {
    // No actor, on either arm. On a report, naming the REPORTER would put
    // their avatar on every moderator's bell; on a hold there is nobody to
    // name, because the group's settings did this.
    actorId: null,
    notificationType: input.notificationType,
    groupId: group.id,
    rootPostId: post.rootPostId,
    postId: post.postId,
    data: {
      display_name: author ? display(author) : ANONYMOUS_DISPLAY_NAME,
      ...(post.rootTitle ? { topic_title: post.rootTitle } : {}),
      excerpt: excerpt(post.bodyRaw, EXCERPT_LENGTH),
      ...(input.reason ? { reason: input.reason } : {}),
      ...(input.automatic ? { automatic: true } : {}),
      group: group.name,
    },
  });
}

/**
 * A PERSON REPORTED SOMETHING. The one arm of the queue with an actor, and the
 * one case where "do not notify the actor" is not enough — because the actor
 * here IS the reporter, and they already know.
 */
export async function notifyContentFlagged(
  ctx: DataContext,
  input: {
    postId: number;
    groupId: number;
    reason: string | null;
    /** Null for an automatic flag: the wordlist and approval mode have no actor. */
    actorId: number | null;
  },
): Promise<void> {
  await notifyQueue(ctx, {
    ...input,
    notificationType: NOTIFICATION_TYPES.contentFlagged,
    automatic: input.actorId === null,
  });
}

/**
 * THE GROUP'S OWN SETTINGS PUT SOMETHING IN THE QUEUE — the one call the three
 * write routes make, so the `hold` dispatch exists once.
 *
 * It used to be an eight-line `if (verdict.hold)` pasted at each of them, right
 * after an identical `flagPostForReview`. A fourth site — the OSO-490 republish
 * path, an import, the next write route — copying the shape it found would have
 * sent a hold out saying "Anmeldt indhold", silently, and nothing would have
 * caught it.
 *
 * `verdict` is `moderationVerdict`'s return value verbatim, including `null`
 * for "this may go straight into the feed": the routes already guard on it, and
 * accepting it here means a caller that forgets cannot get it wrong.
 */
export async function notifyModerationVerdict(
  ctx: DataContext,
  input: {
    postId: number;
    groupId: number;
    verdict: { hold: boolean; reason: string } | null;
  },
): Promise<void> {
  if (!input.verdict) return;
  await notifyQueue(ctx, {
    postId: input.postId,
    groupId: input.groupId,
    reason: input.verdict.reason,
    notificationType: input.verdict.hold
      ? NOTIFICATION_TYPES.pendingApproval
      : NOTIFICATION_TYPES.contentFlagged,
    automatic: true,
    actorId: null,
  });
}

/**
 * A moderator upheld a report or deleted the post. The AUTHOR is told, and
 * they are told while the post still exists, so the excerpt is real.
 *
 * `actorId` stays null: which moderator decided is not the author's business,
 * and the plugin did not send it either (`on_post_rejected` named nobody).
 */
export async function notifyPostRejected(
  ctx: DataContext,
  input: {
    postId: number;
    groupId: number;
    reviewNote: string | null;
    /**
     * The cited group rule (OSO-648), SNAPSHOTTED here on purpose: the
     * notification must keep saying what the author was actually told, even
     * after the rule is renamed, moved or deleted. The flag row carries the
     * live reference; this carries the words.
     */
    rule?: { position: number; title: string } | null;
    /**
     * WHICH REMOVAL THIS WAS (OSO-666). Hiding is reversible and leaves the
     * content readable by its author; deleting does neither, and the author's
     * next move differs. Stored rather than derived at read time because by
     * then the post may have been hidden AND deleted, or restored — the row
     * has to say what the author was actually told.
     */
    removal: "hidden" | "deleted";
    actorId: number;
  },
): Promise<void> {
  const post = await producersRepo.postNotificationContext(ctx, input.postId);
  if (!post || post.authorId == null) return;
  if (post.authorId === input.actorId) return;
  /**
   * OSO-2326: a Nyt comment removed by Theta's staff (D5). Its group is
   * hidden from every reader, staff included, so `groupRef` finds nothing:
   * the row is filed under no group and links to the post on the blog
   * (`theta_news` in `data`, `render.ts`).
   */
  const group = post.inThetaNews ? null : await producersRepo.groupRef(ctx, input.groupId);
  if (!group && !post.inThetaNews) return;

  await notify(ctx, {
    userId: post.authorId,
    actorId: null,
    notificationType: NOTIFICATION_TYPES.postRejected,
    groupId: group?.id ?? null,
    // D17: nothing about a Nyt post is mailed.
    ...(post.inThetaNews ? { pushOnly: true } : {}),
    rootPostId: post.rootPostId,
    postId: post.postId,
    data: {
      ...(post.rootTitle ? { topic_title: post.rootTitle } : {}),
      excerpt: excerpt(post.bodyRaw, EXCERPT_LENGTH),
      ...(input.reviewNote ? { review_note: input.reviewNote } : {}),
      ...(input.rule
        ? { rule_position: input.rule.position, rule_title: input.rule.title }
        : {}),
      removal: input.removal,
      ...(group ? { group: group.name } : { theta_news: true }),
    },
  });
}

/**
 * THE VIDEO IN YOUR OWN POST COULD NOT BE PROCESSED — OSO-490 §3
 *
 * The one producer with no occasion in the request path: it is called by the
 * transcode job and by the stuck-upload sweep, minutes or half an hour after
 * the author pressed Slå op, and quite possibly after they closed the window.
 * That is the whole reason it exists — a post nobody but its author can see,
 * with no explanation, is worse than no post at all.
 *
 * `actorId` IS NULL AND STAYS NULL. Nobody did this. A null actor also means
 * `notify()`'s "never tell somebody about their own action" guard does not
 * fire, which is what lets the author be the recipient of a notification about
 * their own post — the one case where that is the point.
 *
 * NO EXCERPT AND NO AUTHOR NAME. The recipient wrote the thing; the link is
 * what they need, and `data` carrying a copy of an anonymous post's text would
 * be a second place to have to scrub.
 */
export async function notifyPostMediaFailed(
  ctx: DataContext,
  input: { postId: number },
): Promise<void> {
  const post = await producersRepo.postNotificationContext(ctx, input.postId);
  if (!post || post.authorId == null) return;

  await notify(ctx, {
    userId: post.authorId,
    actorId: null,
    notificationType: NOTIFICATION_TYPES.mediaFailed,
    groupId: post.groupId,
    rootPostId: post.rootPostId,
    postId: post.postId,
    data: {
      ...(post.groupName ? { group: post.groupName } : {}),
    },
  });
}

/**
 * The DM half. `conversation_id` is what makes the sentence say "din besked"
 * and the link open the thread — see `notificationHref`.
 *
 * The recipient is taken from the caller rather than re-read: the job holds
 * the message row it settled, and `dmRecipients` is the wrong list here
 * anyway — this goes to the SENDER, who is the one person that list excludes.
 */
export async function notifyMessageMediaFailed(
  ctx: DataContext,
  input: { messageId: number; conversationId: number; authorId: number },
): Promise<void> {
  await notify(ctx, {
    userId: input.authorId,
    actorId: null,
    notificationType: NOTIFICATION_TYPES.mediaFailed,
    data: { conversation_id: input.conversationId },
  });
}

/* -------------------------------------------------------------------------- */
/* Direct messages                                                            */
/* -------------------------------------------------------------------------- */

/**
 * A MESSAGE IN A CONVERSATION.
 *
 * `groupId` stays null — a conversation has no group, so the per-group
 * override is correctly skipped and `messages` is the only preference switch.
 *
 * NO `topic_title`, ever. `notificationTitle()` falls back to `topic_title`
 * for the push body and the email subject; a conversation has no title, and
 * the plugin's private-message topics had a UUID for one.
 */
export async function notifyDirectMessage(
  ctx: DataContext,
  input: {
    conversationId: number;
    messageId: number;
    authorId: number;
    bodyRaw: string;
    /** Seated participants, author included, when the caller has counted them. */
    participantCount?: number;
  },
): Promise<void> {
  const author = await producersRepo.actorRef(ctx, input.authorId);
  if (!author) return;

  const recipients = await producersRepo.dmRecipients(
    ctx,
    input.conversationId,
    input.authorId,
  );
  if (recipients.length === 0) return;

  const participantCount =
    input.participantCount ??
    (await producersRepo.dmParticipantCount(ctx, input.conversationId));

  const isGroup = await isGroupThread(ctx, input.conversationId, participantCount);
  const text = excerpt(input.bodyRaw, EXCERPT_LENGTH);

  // ONE KEY FOR THE WHOLE FAN-OUT: every recipient's excerpt seals under the
  // same conversation key, so it is fetched once here rather than once per
  // row in `insertNotification`. Not at all when nothing will be sealed — an
  // attachment- or video-only message has no excerpt, and fetching anyway
  // would let a down OpenBao stop the transcode worker publishing it.
  const dmKey =
    text !== "" && recipients.some((r) => !r.gated)
      ? await ensureConversationKey(ctx, input.conversationId)
      : undefined;

  // ONE BATCH, NOT A notify() PER SEAT (OSO-1035): a group's chat can seat
  // hundreds of members, and four statements each inside the sender's
  // transaction held the conversation's lock for seconds. Same decisions, same sealing, same
  // held push — `notifyBatch` takes all three from `notify()`.
  await notifyBatch(
    ctx,
    recipients.map((recipient) => ({
      userId: recipient.userId,
      actorId: author.id,
      notificationType: NOTIFICATION_TYPES.directMessage,
      ...(dmKey ? { dmKey } : {}),
      data: {
        display_name: display(author),
        conversation_id: input.conversationId,
        // What the author's delete scrubs this row by (OSO-696). A row written
        // before it loses its excerpt on ANY delete by its author in this
        // conversation (drizzle/0093): the excerpt is sealed, so it cannot be
        // matched by what it quotes.
        message_id: input.messageId,
        participant_count: participantCount,
        is_group: isGroup,
        // NO EXCERPT WHILE THE GATE IS CLOSED. The push body would otherwise
        // hand over exactly the text the accept gate is withholding. A real
        // excerpt is DM text and is stored sealed (`insertNotification`).
        excerpt: recipient.gated ? "" : text,
        gated: recipient.gated,
      },
    })),
  );
}

/**
 * A GROUP CONVERSATION, for a push's wording: more than two seated (a group's
 * own chat is counted, as before), or a DM that is one by the stored fact
 * (`conversations.is_group`, OSO-1713), which a seat count of two cannot
 * tell from a 1:1. Read only then, so a group pays nothing for it.
 */
async function isGroupThread(
  ctx: DataContext,
  conversationId: number,
  participantCount: number,
): Promise<boolean> {
  return participantCount > 2 || (await producersRepo.dmIsGroup(ctx, conversationId));
}

/**
 * SOMEONE LEFT THE CONVERSATION, OR CAME BACK (2026-10-21) — a message
 * notification like any other, to everyone still seated, with the sentence
 * as its title: "Thea forlod jeres samtale". Type 1016, so it obeys the
 * `messages` preference and the conversation's mute (`dmRecipients`), and
 * reading the conversation marks it read. No excerpt: there is no text.
 */
export async function notifyConversationMembership(
  ctx: DataContext,
  input: { conversationId: number; messageId: number; actorId: number; membership: "left" | "rejoined" },
): Promise<void> {
  const actor = await producersRepo.actorRef(ctx, input.actorId);
  if (!actor) return;
  const recipients = await producersRepo.dmRecipients(ctx, input.conversationId, input.actorId);
  if (recipients.length === 0) return;
  const participantCount = await producersRepo.dmParticipantCount(ctx, input.conversationId);
  // Who it was a conversation between, counted with the one who left.
  const isGroup = await isGroupThread(
    ctx,
    input.conversationId,
    participantCount + (input.membership === "left" ? 1 : 0),
  );

  // Somebody who has not accepted the conversation is not told who comes and
  // goes in it. One batch, as for a message (OSO-1035).
  await notifyBatch(
    ctx,
    recipients.filter((recipient) => !recipient.gated).map((recipient) => ({
      userId: recipient.userId,
      actorId: actor.id,
      notificationType: NOTIFICATION_TYPES.directMessage,
      data: {
        display_name: display(actor),
        conversation_id: input.conversationId,
        message_id: input.messageId,
        participant_count: participantCount,
        is_group: isGroup,
        membership: input.membership,
        excerpt: "",
        gated: false,
      },
    })),
  );
}

/**
 * A MISSED CALL (OSO-1655, spec §8.2): "📞 Mistet taleopkald" under the
 * caller's name, the item's message as its target. Built as
 * `notifyConversationMembership` is: type 1016 through the normal DM push
 * path (the 5 s hold, the `messages` preference, quiet hours), to the
 * `dmRecipients` of the caller (not left, not muted, timed mutes included,
 * not blocking the caller, no bots), and nobody behind the accept gate.
 * `writeCallItem` calls it for a 1:1 call only, so the audience is the callee.
 */
export async function notifyMissedCall(
  ctx: DataContext,
  input: { conversationId: number; messageId: number; callId: number; media: "audio" | "video"; callerId: number },
): Promise<void> {
  const caller = await producersRepo.actorRef(ctx, input.callerId);
  if (!caller) return;
  const recipients = await producersRepo.dmRecipients(ctx, input.conversationId, input.callerId);
  if (recipients.length === 0) return;
  const participantCount = await producersRepo.dmParticipantCount(ctx, input.conversationId);
  const isGroup = await isGroupThread(ctx, input.conversationId, participantCount);
  await notifyBatch(
    ctx,
    recipients.filter((recipient) => !recipient.gated).map((recipient) => ({
      userId: recipient.userId,
      actorId: caller.id,
      notificationType: NOTIFICATION_TYPES.directMessage,
      data: {
        display_name: display(caller),
        conversation_id: input.conversationId,
        message_id: input.messageId,
        participant_count: participantCount,
        is_group: isGroup,
        missed_call: input.media,
        call_id: input.callId,
        excerpt: "",
        gated: false,
      },
    })),
  );
}

/**
 * A REACTION ON A MESSAGE YOU WROTE — OSO-847. Type 1016, like a new message,
 * because it is to surface like one: the push obeys the `messages` preference
 * and the conversation's mute (`dmRecipients`), it is not in the bell, and
 * reading the conversation marks it read. Push only: reaction emails are off
 * (the calmer-email decision), and a DM reaction is no exception.
 *
 * One per new reaction row: the route calls it only when `PUT` inserted one,
 * so a retried request pushes nothing, while react/withdraw/react pushes twice.
 */
export async function notifyMessageReaction(
  ctx: DataContext,
  input: { conversationId: number; messageId: number; authorId: number; reactorId: number; emoji: string },
): Promise<void> {
  const reactor = await producersRepo.actorRef(ctx, input.reactorId);
  if (!reactor) return;
  const recipients = await producersRepo.dmRecipients(ctx, input.conversationId, input.reactorId);
  if (!recipients.some((r) => r.userId === input.authorId)) return;
  // ONE KEY, BOTH WAYS: it opens the reacted message and seals the quote
  // (`insertNotification`), so the quote is DM text at rest like any excerpt.
  // A key that cannot be had costs the QUOTE, not the reaction: the push says
  // "Reagerede 👍" without it, and never carries plaintext it could not seal.
  const dmKey = await reactionKey(ctx, input.conversationId);
  const body = await producersRepo.reactedMessageBody(ctx, input.messageId, dmKey);
  const quote = body && dmKey ? excerpt(body, EXCERPT_LENGTH) : "";

  await notify(ctx, {
    userId: input.authorId,
    actorId: reactor.id,
    notificationType: NOTIFICATION_TYPES.directMessage,
    pushOnly: true,
    ...(dmKey && quote !== "" ? { dmKey } : {}),
    data: {
      display_name: display(reactor),
      conversation_id: input.conversationId,
      message_id: input.messageId,
      reaction: input.emoji,
      // The reacted message, quoted in the push: "Reagerede 👍 på «…»"
      // (OSO-950). The recipient's OWN words, sealed like a message's excerpt,
      // and scrubbed by `message_id` whoever reacted when the message is
      // deleted (`app_scrub_deleted_message`, drizzle/0086 and 0093).
      excerpt: quote,
    },
  });
}

/**
 * The key a reaction's quote is opened and sealed with. Created on a
 * pre-encryption conversation's first sealed write, like a message's
 * (`ensureConversationKey`). `undefined` when OpenBao cannot give it.
 */
async function reactionKey(ctx: DataContext, conversationId: number): Promise<Buffer | undefined> {
  try {
    return await ensureConversationKey(ctx, conversationId);
  } catch (err) {
    if (err instanceof DmKeysUnavailableError) return undefined;
    throw err;
  }
}

/**
 * ADDED TO AN EXISTING CONVERSATION. Reuses type 1016 rather than burning a
 * new integer: the recipient's action — "open the conversation" — is
 * identical, and `added` steers the Danish title.
 */
export async function notifyParticipantsAdded(
  ctx: DataContext,
  input: { conversationId: number; actorId: number; addedUserIds: number[] },
): Promise<void> {
  const actor = await producersRepo.actorRef(ctx, input.actorId);
  if (!actor) return;

  const added = new Set(input.addedUserIds.filter((id) => id !== input.actorId));
  if (added.size === 0) return;

  // The same subtractions a message gets: muted, declined, left, blocked.
  const deliverable = (
    await producersRepo.dmRecipients(ctx, input.conversationId, input.actorId)
  ).filter((r) => added.has(r.userId));
  if (deliverable.length === 0) return;

  const participantCount = await producersRepo.dmParticipantCount(
    ctx,
    input.conversationId,
  );
  const isGroup = await isGroupThread(ctx, input.conversationId, participantCount);

  // GATED SEPARATELY, as a message is: being added by somebody you have not
  // accepted is still a stranger's door, and the push must not carry their
  // face into the phone's suggestions (`dm-push.ts`, OSO-950 review).
  for (const gated of [false, true]) {
    const userIds = deliverable.filter((r) => r.gated === gated).map((r) => r.userId);
    if (userIds.length === 0) continue;
    await notifyMany(ctx, userIds, {
      actorId: actor.id,
      notificationType: NOTIFICATION_TYPES.directMessage,
      data: {
        display_name: display(actor),
        conversation_id: input.conversationId,
        participant_count: participantCount,
        is_group: isGroup,
        excerpt: "",
        added: true,
        gated,
      },
    });
  }
}

/**
 * A SPAM REPORT filed from a conversation, delivered to the moderators of the
 * ONE group the reporter picked.
 *
 * Two deliberate differences from `notifyContentFlagged`, both the plugin's:
 *
 *  1. NOT OPT-IN. `notify_on_flags` defaults to false and a report must not be
 *     silenceable by a preference nobody set, so this path ignores it.
 *  2. PARENT-GROUP ADMINS ARE INCLUDED (`GroupAccess.moderator_user_ids`).
 *
 * PRIVACY: no `rootPostId`, no `postId`, no conversation id and NO MESSAGE
 * TEXT. The excerpt is the fixed "X har anmeldt Y" line; the reported content
 * is only ever visible behind the authenticated group-admin endpoint, from the
 * frozen snapshot the report carries.
 */
export async function notifyDmReport(
  ctx: DataContext,
  input: {
    groupId: number;
    reportId: number;
    reporterId: number;
    reportedUserId: number;
  },
): Promise<void> {
  const group = await producersRepo.groupRef(ctx, input.groupId);
  if (!group) return;

  const [reporter, reported] = await Promise.all([
    producersRepo.actorRef(ctx, input.reporterId),
    producersRepo.actorRef(ctx, input.reportedUserId),
  ]);
  if (!reporter || !reported) return;

  const recipients = (
    await producersRepo.groupModeratorIds(ctx, input.groupId)
  ).filter((id) => id !== input.reporterId && id !== input.reportedUserId);
  if (recipients.length === 0) return;

  const reporterName = display(reporter);
  const reportedName = display(reported);

  await notifyMany(ctx, recipients, {
    // No avatar on a spam report: naming the reporter as the actor would put
    // their face on every moderator's bell.
    actorId: null,
    notificationType: NOTIFICATION_TYPES.dmReport,
    groupId: group.id,
    data: {
      display_name: reporterName,
      reported_display_name: reportedName,
      group: group.name,
      report_id: input.reportId,
      // Danish, for rows read by an older deploy; readers render it from the
      // two names above in their own language (`notificationExcerpt`).
      excerpt: notificationMessages.da.dmReportExcerpt(reporterName, reportedName),
    },
  });
}
