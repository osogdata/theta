import {
  EVENT_TYPE_IDS,
  GROUPABLE_BY_EVENT_TYPE_IDS,
  GROUPABLE_BY_TYPE_TYPE_IDS,
  GROUPABLE_BY_GROUP_TYPE_IDS,
  GROUPABLE_TYPE_IDS,
  NOTIFICATION_TYPES,
  notificationTypeName,
  THETA_NAME,
  wireNameFor,
  type NotificationTypeName,
} from "./types.ts";
import { t } from "../../lib/i18n.ts";
import notificationMessages from "../../messages/notifications.ts";
import { localStoredName } from "../users/display-name.ts";
import { groupPath } from "../groups/path.ts";
import { formatSuspensionEnd } from "../groups/suspension.ts";
import { seriesDay, seriesWhen } from "../events/series.ts";
import type { SeriesRepeat } from "../../lib/series-repeat.ts";
import { thetaNewsPath } from "../theta-news/names.ts";

/**
 * ONE NOTIFICATION -> ONE SENTENCE, ONE LINK, ONE TEMPLATE — §1.12 / §2.12
 *
 * Spec §1.12: "Notification copy is server-rendered: each row carries `text`
 * (Danish), `href`, AND `template: {key, params}` so a client can render it
 * itself." This is that function, and it is the ONLY one. It is what deletes
 * `next-app/lib/notificationTypes.ts`, `formatNotifText`, `formatActorNames`
 * and `getNotifHref`'s ten branches — and it is what a push notification needs
 * anyway, which is the argument that settles it: the sentence has to exist on
 * the server for the lock screen whether or not the bell renders its own.
 *
 * THERE WERE TWO SOURCES OF NOTIFICATION COPY AND THEY DISAGREED
 * `payload.ts#notificationTitle` wrote the push and the email; the frontend's
 * `formatNotifText` wrote the bell. They differed for FIVE types —
 * `inviteAccepted` (the frontend appended " til {group}"), `dmReport` (the
 * frontend said "{X} anmeldte {Y} for spam i {Z}", the server "Spam-anmeldelse
 * i {Z}"), and `reply` / `coComment` / `groupMention` (the frontend appended
 * " i {topic_title}") — plus every grouped variant, which the server had none
 * of. The same event therefore read differently on your phone and in your
 * bell.
 *
 * **THE SERVER'S WORDING WINS**, deliberately, and `payload.ts` now delegates
 * here so the push, the email and the bell cannot drift again. It is the
 * conservative choice for two reasons: it is the wording already going out to
 * real devices, and the frontend's extra clauses were appended from `data`
 * fields that are a SNAPSHOT (`topic_title` at notification time), which is
 * the same staleness this file's `href` rules exist to remove. Recorded so it
 * is a decision and not an accident.
 *
 * `params` IS NOT `data`
 * `notifications.data` is an unbounded jsonb blob written in snake_case by
 * `producers.ts` (`group_slug`, `topic_title`, `display_name`,
 * `is_reply_to_comment`, `event_id`, `conversation_id`, `review_note`,
 * `reported_display_name`). §1.2 says fields and params are camelCase, and D3
 * says a response carries what the contract names — so the blob is NEVER
 * shipped. Every type maps its own params, explicitly, below.
 *
 * The cost of that rule is real and is stated here: a param a template forgets
 * produces a slightly generic Danish sentence rather than an error. The
 * mitigation is that `text` is rendered from the SAME params on the same pass,
 * so a missing param is visible in the server-rendered sentence too — a
 * client-only bug is not possible.
 *
 * THE GROUP IS RESOLVED BY THE CALLER, AND NOTHING HERE READS `data.group_slug`
 * `payload.ts#notificationUrl` built its link out of `data.group_slug`, written
 * at notification time, so renaming a group broke every older link — silently,
 * because the URL still looked like one.
 *
 * So the group arrives as an argument. `GET /notifications` passes the group it
 * resolved LIVE through the repository under the viewer's own predicate, and
 * `null` there means "the viewer may not be told about this group" (it went
 * secret, or it was deleted) — in which case the sentence degrades to a
 * groupless phrasing and the link degrades to `/notifikationer`, rather than
 * leaking a name or 500ing on a missing slug. The push and email path has no
 * viewer and no live lookup, so it passes the STORED snapshot; that is the
 * best available answer for a message being posted to a device right now, and
 * it is exactly the old behaviour, unchanged.
 *
 * ARM ORDER IN `href` IS LOAD-BEARING
 * `directMessage` is matched BEFORE the generic root-post fallbacks or a DM
 * links to `/opslag/<conversation id>` — the same ordering bug the frontend's
 * `getNotifHref` guards against, pinned by a test in
 * `test/notification-policy.test.ts`.
 *
 * THREE ARMS LINK TO A PERSON — `inviteeJoined`, to the newcomer,
 * `contactRequest`, to the asker, and `contactAccepted`, to the accepter (the
 * last two Kontakter when rolled up or without an id) — and it is
 * `/profil/{id}`, never a handle: ruling O-21a, ten real accounts carry a
 * numeric username that collides with a DIFFERENT user's id, so a
 * name-addressed profile link serves the wrong person.
 */

/** A group, as this renderer needs it. Structurally `GroupSummary`. */
export interface RenderGroup {
  id: number;
  name: string;
}

/** The snake_case payload the producers write. Mirrors `payload.ts`. */
export type RenderData = Record<string, unknown>;

export interface RenderInput {
  /** The row's OWN id — see `notificationHref`'s `notificationId`. */
  notificationId: number;
  notificationType: number;
  rootPostId: number | null;
  postId: number | null;
  data: RenderData;
  /**
   * The group, live or stored — see the header. `null` means "no group, or
   * none this viewer may be told about", and every template handles it.
   */
  group: RenderGroup | null;
  /**
   * The actor's CURRENT label. `GET /notifications` passes the one
   * `usersRepo.userSummariesByIds` produced (so a rename is reflected and a
   * nameless row still reads `Bruger 42` — ruling O-21); the push path has no
   * identity read and passes `null`, falling back to the stored
   * `data.display_name`.
   *
   * An anonymised row passes `null` here AND has had its `data` scrubbed by
   * `resolveIdentity`, so it renders "Anonym" through the same fallback.
   *
   * Either way the label is the Danish one; `renderNotification` puts "Anonym"
   * and `Bruger 42` in the reader's language, so bell, push and mail agree.
   */
  actorName: string | null;
  /** Distinct OTHER actors in a collapsed row. 0 for an uncollapsed one. */
  otherActorCount: number;
  /** Up to two of their labels, for "Ada, Bo og 3 andre". */
  otherActorNames: string[];
  /**
   * A collapsed row's members, newest first: the comments they are about.
   * Its link highlights all of them and scrolls to the first (OSO-646).
   * Absent for a single row, and on the push path.
   */
  memberPostIds?: readonly number[];
  /**
   * A collapsed `reply` row, split by what each member answered — the
   * viewer's post or one of their comments — so one sentence can say both.
   */
  replyCounts?: { onPost: number; onComment: number };
}

/**
 * "kommenterede dit opslag og svarede på dine kommentarer" — every member of
 * a collapsed `reply` row in one short sentence, each half only when it
 * happened at all. No counts: the avatars and the highlights on the post page
 * carry the "how many"; the sentence only says what kind of activity.
 */
export interface RenderedNotification {
  /** The template a client may render itself. `lower_snake_case` (§1.2). */
  key: string;
  /**
   * camelCase, flat, and only what the template names (§1.2). A param the
   * template does not take is ABSENT — never `null`, which here would mean
   * "this template takes an argument whose value is unknown".
   */
  params: Record<string, string | number | boolean>;
  /** In the current locale (§1.13). Rendered from `params`, on this same pass. */
  text: string;
  /** Relative. The service worker resolves it; email prefixes the origin. */
  href: string;
}

/** "Nogen" is the plugin's own fallback for an actor nobody recorded. */
const somebody = (): string => t(notificationMessages).somebody;

function str(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * The first word of a display name — "Ada Nielsen" is "Ada".
 *
 * Deliberately not clever. A name is whatever the person typed, so any rule
 * beyond "up to the first space" is a guess about human names that will be
 * wrong for somebody: a middle name is not a surname, a two-word first name is
 * not two people, and "Ada" on its own is already its own first name.
 */
function firstName(name: string): string {
  const first = name.trim().split(/\s+/)[0];
  return first !== undefined && first !== "" ? first : name;
}

/**
 * "Ada Nielsen", "Ada og Bo", "Ada, Bo og 3 andre".
 *
 * This is `formatActorNames` from `next-app/lib/hooks/useNotifications.ts`,
 * moved server-side. Danish grammar has a singular for one remaining person
 * ("1 anden") that an English-shaped `${n} others` gets wrong, which is
 * precisely the kind of thing three clients each get wrong differently.
 *
 * FIRST NAMES ONLY ONCE THERE IS A LIST (OSO-628). A row that collapses several
 * people was reported as unreadable, and the length was mostly surnames: three
 * full names and a count is a paragraph, not a heading. One actor still gets
 * their whole name — a notification from a single person should say exactly who
 * that is, and there is no list to shorten.
 *
 * Two people who share a first name become "Ada, Ada og 2 andre", and that is
 * accepted rather than special-cased: falling back to full names for the whole
 * row would make the list's shape depend on whose names happen to collide, so
 * the reader could not learn what to expect. The avatars beside the text are
 * what tell them apart (OSO-605).
 */
export function formatActorNames(
  primary: string,
  others: readonly string[],
  totalActors: number,
): string {
  const all = [primary, ...others.slice(0, 2)];
  /**
   * `||`, not `??`. The fallback used to be `?? SOMEBODY`, which only catches
   * `undefined` — so an actor whose display name is the empty string rendered
   * as nothing at all rather than as "Nogen". `somebody()` exists for precisely
   * that actor.
   */
  if (all.length === 1 && totalActors <= 1) return all[0]?.trim() || somebody();

  const named = all.map(firstName);
  const remaining = Math.max(0, totalActors - named.length);
  if (remaining > 0) return t(notificationMessages).andOthers(named.join(", "), remaining);
  if (named.length === 1) return named[0] || somebody();
  return t(notificationMessages).and(named.slice(0, -1).join(", "), named.at(-1) ?? "");
}

/**
 * The whole row's copy, in one pass.
 *
 * PURE. No database, no clock, no config — so `test/api-v1-notifications.test.ts`
 * covers every type and every degradation without a fixture.
 */
export function renderNotification(input: RenderInput): RenderedNotification {
  const d = input.data;
  const type = notificationTypeName(input.notificationType);

  const m = t(notificationMessages);
  const actorName = localStoredName(input.actorName ?? str(d["display_name"]) ?? m.somebody);
  const groupName = input.group?.name ?? null;
  const topicTitle = str(d["topic_title"]);
  const eventTitle = str(d["event_title"]);
  const reaction = str(d["reaction"]);
  const reviewNote = str(d["review_note"]);
  const reply = str(d["reply"]);
  /**
   * The cited group rule (OSO-648), as SNAPSHOTTED at verdict time — the
   * producer stored the words on purpose, so this sentence keeps saying what
   * the author was told even after the rule is renamed or deleted.
   */
  const rulePosition =
    typeof d["rule_position"] === "number" ? d["rule_position"] : null;
  const ruleTitle = str(d["rule_title"]);
  const storedReportedName = str(d["reported_display_name"]);
  const reportedName = storedReportedName && localStoredName(storedReportedName);
  const isReplyToComment = d["is_reply_to_comment"] === true;
  /** The wordlist or `approval_mode` did this, not a person. See `contentFlagged`. */
  const automatic = d["automatic"] === true;

  /**
   * A row collapses only for the GROUPABLE types and an event's sign-ups
   * (OSO-991), so a `_grouped` template key can only ever appear for those —
   * a client with branches for `reaction` and `reaction_grouped` has covered
   * the reaction case completely.
   */
  const grouped =
    input.otherActorCount > 0 &&
    (GROUPABLE_TYPE_IDS.has(input.notificationType) ||
      GROUPABLE_BY_EVENT_TYPE_IDS.has(input.notificationType) ||
      GROUPABLE_BY_TYPE_TYPE_IDS.has(input.notificationType) ||
      GROUPABLE_BY_GROUP_TYPE_IDS.has(input.notificationType));
  const totalActors = input.otherActorCount + 1;
  const actors = grouped
    ? formatActorNames(actorName, input.otherActorNames.map(localStoredName), totalActors)
    : actorName;

  /**
   * IS THE THING THIS IS ABOUT A COMMENT? — OSO-577
   *
   * A comment is a `posts` row like any other here, distinguished only by
   * having a parent, so a sentence that says "dit opslag" for one of them
   * sends the reader looking for a post they never wrote. `postId` differing
   * from `rootPostId` is what a comment IS on the wire — the same test the
   * `href` arms below branch on, so the words and the link cannot disagree.
   *
   * Read once rather than per arm: three of them need it (`reaction`,
   * `pendingApproval`, `postRejected`) and a fourth eventually will.
   */
  const isComment =
    input.postId != null &&
    input.rootPostId != null &&
    input.postId !== input.rootPostId;

  const params: Record<string, string | number | boolean> = {};
  const set = (key: string, value: string | number | boolean | null): void => {
    if (value !== null) params[key] = value;
  };

  let text: string;

  switch (type) {
    case "reaction": {
      set("actorName", actors);
      set("reaction", reaction);
      set("isComment", isComment);
      set("otherActorCount", input.otherActorCount);
      // OSO-577: reactions on a comment are the common case in a busy thread,
      // and "dit opslag" for one of them was reported as plainly wrong.
      // The emoji is dropped from a COLLAPSED row on purpose: ten people
      // reacting are ten different emoji and naming one of them is a sentence
      // that is wrong for nine of them.
      text = m.reaction(actors, isComment, grouped ? null : reaction);
      break;
    }

    case "membershipApproved":
      set("groupName", groupName);
      text = m.membershipApproved(groupName);
      break;

    /**
     * OSO-1105. The end is stored as an instant and formatted HERE, in the
     * reader's language, so the same row reads right in the bell and the mail.
     */
    case "membershipSuspended": {
      const untilIso = str(d["until"]);
      const until = untilIso ? formatSuspensionEnd(new Date(untilIso)) : null;
      const reason = str(d["reason"]);
      set("groupName", groupName);
      set("until", untilIso);
      set("reason", reason);
      text = m.membershipSuspended(groupName, until, reason);
      break;
    }

    case "membershipSuspensionEnded":
      set("groupName", groupName);
      set("rejoin", d["rejoin"] === true);
      text = d["rejoin"] === true ? m.membershipSuspensionEndedRejoin(groupName) : m.membershipSuspensionEnded(groupName);
      break;

    case "groupReportResolved":
      set("groupName", groupName);
      text = m.groupReportResolved(groupName) + (reply ? m.replyFromTheta(reply) : "");
      break;

    /**
     * OSO-1595: Theta's staff on content reported as illegal. The group's
     * name is the one the report stored, so a group the reader cannot open
     * (or one deleted since) still names itself. `is_comment` is stored, not
     * derived: the author's row of a removed root carries no `rootPostId` to
     * compare with.
     */
    case "contentRemovedByTheta":
    case "groupContentRemovedByTheta": {
      const removal = str(d["removal"]) ?? "hidden";
      const category = m.illegalCategory(str(d["category"]) ?? "other");
      const named = groupName ?? str(d["group"]);
      const storedIsComment = d["is_comment"] === true;
      set("groupName", named);
      set("removal", removal);
      set("category", str(d["category"]));
      set("isComment", storedIsComment);
      set("reviewNote", reviewNote);
      set("byTheta", true);
      if (type === "contentRemovedByTheta") {
        text = m.contentRemovedByTheta(storedIsComment, removal, named, category, reviewNote);
      } else {
        const author = localStoredName(str(d["author_name"]) ?? m.somebody);
        set("authorName", author);
        text = m.groupContentRemovedByTheta(author, storedIsComment, removal, named, category, reviewNote);
      }
      break;
    }

    case "contentReportResolved": {
      const named = groupName ?? str(d["group"]);
      const storedIsComment = d["is_comment"] === true;
      const removed = d["outcome"] === "removed";
      set("groupName", named);
      set("isComment", storedIsComment);
      set("outcome", removed ? "removed" : "dismissed");
      // A reply takes the place of the standing advice.
      text = removed
        ? m.contentReportRemoved(storedIsComment, named)
        : m.contentReportDismissed(storedIsComment, named, !reply) + (reply ? m.replyFromTheta(reply) : "");
      break;
    }
    // drizzle/0194: the seat the opt-in cleanup took.
    case "groupChatOptIn":
      set("groupName", groupName);
      text = m.groupChatOptIn(groupName);
      break;

    case "membershipRequest":
      set("actorName", actorName);
      set("groupName", groupName);
      text = m.membershipRequest(actorName, groupName);
      break;

    case "groupMention":
      set("actorName", actors);
      set("topicTitle", topicTitle);
      set("otherActorCount", input.otherActorCount);
      // "nævnte dig i " with nothing after it read as a truncated sentence: a
      // group post usually has no heading at all.
      text = m.groupMention(actors, topicTitle);
      break;

    case "reply":
      set("actorName", actors);
      set("isReplyToComment", isReplyToComment);
      set("otherActorCount", input.otherActorCount);
      if (input.replyCounts && input.replyCounts.onPost + input.replyCounts.onComment > 1) {
        set("commentsOnPost", input.replyCounts.onPost);
        set("repliesToComments", input.replyCounts.onComment);
        text = m.replySummary(actors, input.replyCounts.onPost, input.replyCounts.onComment);
      } else {
        text = isReplyToComment ? m.replyToComment(actors) : m.commentOnPost(actors);
      }
      break;

    case "coComment":
      set("actorName", actors);
      set("otherActorCount", input.otherActorCount);
      text = m.coComment(actors);
      break;

    /**
     * THE TWO GROUP-WIDE TYPES (OSO-395). They name the GROUP rather than the
     * recipient's relationship to the post, because there isn't one: the
     * member asked to hear about this group, and the group is the only thing
     * that makes the sentence make sense to them.
     */
    // `shared`: the push for a card a member put in the group chat by hand
    // (OSO-1634). The actor is then the sharer, and the post may be old.
    case "postCreated":
      set("actorName", actorName);
      set("groupName", groupName);
      text = d["shared"] === true ? m.postShared(actorName, groupName) : m.postCreated(actorName, groupName);
      break;

    case "groupComment":
      set("actorName", actors);
      set("groupName", groupName);
      set("otherActorCount", input.otherActorCount);
      text = m.groupComment(actors, groupName);
      break;

    case "inviteAccepted":
      set("actorName", actorName);
      set("groupName", groupName);
      text = m.inviteAccepted(actorName);
      break;

    // OSO-1495: named by the parent (the row's group) and, alone, the sub-group.
    case "joinedViaSubGroup": {
      const subGroupName = str(d["sub_group_name"]);
      set("actorName", actors);
      set("groupName", groupName);
      set("subGroupName", subGroupName);
      set("otherActorCount", input.otherActorCount);
      text = grouped
        ? m.joinedViaSubGroupGrouped(actors, groupName)
        : m.joinedViaSubGroup(actorName, groupName, subGroupName);
      break;
    }

    case "inviteeJoined":
      set("actorName", actors);
      set("otherActorCount", input.otherActorCount);
      text = grouped ? m.inviteeJoinedGrouped(actors) : m.inviteeJoined(actorName);
      break;

    // R17: several waiting requests are one row with no request id, so neither
    // client draws Accepter / Afvis on it: each is answered on Kontakter.
    case "contactRequest":
      set("actorName", actors);
      set("otherActorCount", input.otherActorCount);
      if (!grouped) set("contactRequestId", num(d["contact_request_id"]));
      text = grouped ? m.contactRequestGrouped(actors) : m.contactRequest(actorName);
      break;
    case "contactAccepted":
      set("actorName", actorName);
      text = m.contactAccepted(actorName);
      break;

    /**
     * The pair to the arm above, pointing the other way (OSO-467). The group
     * is NAMED and the sentence degrades without it, because "du er inviteret"
     * with no object is not a notification anybody can act on — but the group
     * is a stored snapshot like every other, so the fallback has to exist.
     */
    case "inviteReceived":
      set("actorName", actorName);
      set("groupName", groupName);
      text = m.inviteReceived(actorName, groupName);
      break;

    /**
     * REPORTED, NOT HELD — the post is published and the group can read it.
     * "markeret til gennemgang" used to cover both halves of the queue and so
     * described neither; `pendingApproval` below is the other half.
     *
     * "ANMELDT" IS RESERVED FOR A PERSON, which is why the wordlist gets its
     * own sentence rather than borrowing this one. Both arms carry a null
     * `actor_id` — a report deliberately keeps the reporter's face off the
     * moderators' bell — so `data.automatic` is the only thing that can tell
     * them apart, and the queue itself already does tell them apart (the row
     * carries an "Automatisk" chip). A moderator who learns that "Anmeldt"
     * sometimes means "a word matched" starts discounting the ones with a
     * person behind them, which is the opposite of what the split is for.
     */
    case "contentFlagged":
      set("groupName", groupName);
      set("automatic", automatic);
      text = automatic ? m.contentFlaggedAutomatic(groupName) : m.contentFlagged(groupName);
      break;

    /**
     * HELD, NOT REPORTED. The sentence names the waiting, because that is what
     * a moderator has to act on: nobody can see this post until they do.
     *
     * A COMMENT IS NOT AN OPSLAG. `approval_mode` holds both, and the queue
     * labels the row "Kommentar" — a bell that says "Nyt opslag" for a held
     * comment misleads on exactly the axis the split exists to fix. See
     * `isComment` above for the discriminator, which OSO-577 hoisted out of
     * this arm when two more types turned out to need it.
     */
    case "pendingApproval": {
      set("groupName", groupName);
      set("isComment", isComment);
      text = isComment ? m.pendingComment(groupName) : m.pendingPost(groupName);
      break;
    }

    case "dmReport":
      set("groupName", groupName);
      set("reportedName", reportedName);
      text = m.dmReport(groupName);
      break;

    /**
     * OSO-577: the moderation queue rejects comments as readily as posts, and
     * "Dit opslag blev afvist" for a deleted comment tells the author to go
     * looking for a post of theirs that is still perfectly fine. The `href` is
     * the group either way — the row is gone by the time this is read, see the
     * arm below — so this is the only place the two can be told apart.
     */
    case "postRejected": {
      set("reviewNote", reviewNote);
      set("isComment", isComment);
      set("rulePosition", rulePosition);
      set("ruleTitle", ruleTitle);
      /**
       * WHICH REMOVAL IT WAS — OSO-666. Hiding is reversible and the content
       * is still there to read; deleting is neither. One sentence for both
       * ("blev afvist") left the author unable to tell whether there was
       * anything left to look at, and the two have different answers to "what
       * now" — so they get different verbs.
       *
       * ABSENT MEANS OLD. Every row written before this change carries no
       * `removal`, and rewriting their sentence to claim one would be this
       * deploy guessing at a decision it did not record. They keep the
       * sentence they were written with.
       */
      const removal = str(d["removal"]);
      set("removal", removal);
      /**
       * Four shapes, worst first: rule + note names the law and the judgment,
       * rule alone still tells the author exactly WHICH line they crossed —
       * the whole point of OSO-648 — and the two rule-less shapes are the
       * sentences this arm has always produced.
       */
      text = m.postRejected(
        isComment,
        removal,
        rulePosition != null && ruleTitle ? { position: rulePosition, title: ruleTitle } : null,
        reviewNote,
      );
      break;
    }

    /**
     * The sentence has to say WHICH of the member's own things is stuck, and
     * `conversation_id` is the only thing that tells them apart: a message and
     * a post carry the same failure and the same remedy, but "dit opslag"
     * sends the reader to the wrong place. Same discriminator the href arm
     * uses, so the words and the link cannot disagree.
     */
    case "mediaFailed":
      text = d["conversation_id"] != null ? m.mediaFailedMessage : m.mediaFailedPost;
      break;

    /**
     * Contracts §4: the sentence is the APP's, verbatim, under the app's name
     * — which is stored with it, so a renamed or removed app still reads.
     */
    case "appNotification": {
      const appName = str(d["app_name"]) ?? actorName;
      const appText = str(d["text"]) ?? "";
      set("appName", appName);
      set("text", appText);
      text = m.appNotification(appName, appText);
      break;
    }

    /**
     * Theta's staff's own sentence, under Theta's name, as an app's is under
     * its. A "Nyheder fra Theta" post's (OSO-2326, D11) is its headline.
     */
    case "thetaMessage":
    case "thetaNews": {
      const messageText = str(d["text"]) ?? "";
      set("appName", THETA_NAME);
      set("text", messageText);
      text = m.appNotification(THETA_NAME, messageText);
      break;
    }

    // A summary push (`push-hold.ts`) counts the reports; one alone says what was reported.
    case "staffReport": {
      const subject = str(d["subject"]) ?? "";
      set("subject", subject);
      text = input.otherActorCount > 0 ? m.staffReports(input.otherActorCount + 1) : m.staffReport(subject);
      break;
    }

    case "directMessage":
      set("actorName", actorName);
      set("isGroupConversation", d["is_group"] === true);
      set("wasAdded", d["added"] === true);
      set("reaction", reaction);
      set("membership", d["membership"] === "left" || d["membership"] === "rejoined" ? d["membership"] : null);
      text = reaction
        ? m.dmReaction(actorName, reaction)
        : d["membership"] === "left"
          ? m.dmLeft(actorName, d["is_group"] === true)
          : d["membership"] === "rejoined"
            ? m.dmRejoined(actorName, d["is_group"] === true)
        : typeof d["call_started"] === "string"
          ? m.callStarted(actorName)
        : typeof d["missed_call"] === "string"
          ? m.callMissedFrom(actorName, d["missed_call"] === "video")
        : d["added"] === true
          ? m.dmAdded(actorName)
          : d["is_group"] === true
            ? m.dmGroup(actorName)
            : m.dmDirect(actorName);
      break;

    case "eventCreated":
      set("actorName", actorName);
      set("eventTitle", eventTitle);
      {
        // OSO-1283: a series is announced once, by its first date.
        const repeat = str(d["series_repeat"]) as SeriesRepeat | null;
        const startsAt = str(d["starts_at"]);
        text =
          repeat && startsAt
            ? m.eventSeriesCreated(actorName, eventTitle ?? "", seriesWhen(new Date(startsAt), repeat))
            : m.eventCreated(actorName, eventTitle ?? "");
      }
      break;
    case "eventMention":
      set("actorName", actorName);
      set("eventTitle", eventTitle);
      text = m.eventMention(actorName, eventTitle ?? "");
      break;
    case "eventPost":
      set("actorName", actorName);
      set("eventTitle", eventTitle);
      text = m.eventPost(actorName, eventTitle ?? "");
      break;
    case "eventReminder":
      set("eventTitle", eventTitle);
      text = m.eventReminder(eventTitle ?? "");
      break;
    case "eventUpdated":
      set("eventTitle", eventTitle);
      text = m.eventUpdated(eventTitle ?? "");
      break;
    case "eventCancelled": {
      // "Alle kommende" on a series: from which date (OSO-1283).
      const from = str(d["cancelled_from"]);
      set("eventTitle", eventTitle);
      set("cancelledFrom", from);
      text = from ? m.eventCancelledFrom(eventTitle ?? "", seriesDay(new Date(from))) : m.eventCancelled(eventTitle ?? "");
      break;
    }
    case "eventRsvp":
      // Collapsed by event (OSO-991): "Ada, Bo og 3 andre deltager i …".
      set("actorName", actors);
      set("eventTitle", eventTitle);
      set("otherActorCount", input.otherActorCount);
      text = m.eventRsvp(actors, eventTitle ?? "");
      break;
    case "eventFull":
      set("eventTitle", eventTitle);
      text = m.eventFull(eventTitle ?? "");
      break;
    case "eventEditorAdded":
      set("actorName", actorName);
      set("eventTitle", eventTitle);
      text = m.eventEditorAdded(actorName, eventTitle ?? "");
      break;
    case "eventInvitation":
      set("actorName", actorName);
      set("eventTitle", eventTitle);
      text = m.eventInvitation(actorName, eventTitle ?? "");
      break;
    /**
     * INVITE-ONLY EVENTS. A request names the requester (collapsed by event,
     * as `eventRsvp`); the answer names nobody — it is the organisers', and the
     * row has no actor. A decline carries the organisers' optional message.
     */
    case "eventAttendanceRequested":
      set("actorName", actors);
      set("eventTitle", eventTitle);
      set("otherActorCount", input.otherActorCount);
      text = m.eventAttendanceRequested(actors, eventTitle ?? "");
      break;
    case "eventAttendanceApproved":
      set("eventTitle", eventTitle);
      text = m.eventAttendanceApproved(eventTitle ?? "");
      break;
    case "eventAttendanceDeclined": {
      const message = str(d["message"]);
      set("eventTitle", eventTitle);
      set("message", message);
      text = m.eventAttendanceDeclined(eventTitle ?? "");
      break;
    }

    /**
     * A CODE THIS DEPLOY DOES NOT KNOW. Unreachable from our own producers and
     * reachable from a row written by a NEWER deploy during a rolling restart,
     * or by the ETL. It renders as a real, if bland, Danish sentence rather
     * than as an empty row — which is the server side of D15's open enum: the
     * client's neutral fallback is a fallback it should never need.
     */
    default:
      text = m.fallback;
      break;
  }

  return {
    key: templateKey(type, input.notificationType, grouped),
    params,
    text,
    href: notificationHref(input),
  };
}

/**
 * The excerpt a row shows: the bell's `excerpt`, and the push and mail body.
 *
 * A spam report's is not quoted content but a sentence ("X har anmeldt Y"), so
 * it is rendered here, in the reader's language, from the two names the row
 * stores. Its stored Danish `excerpt` is only the fallback for a row without
 * them. A declined attendance request's is the organisers' note, labelled as
 * theirs, so the sentence above it stays short enough to be a mail subject.
 * Every other type's excerpt is what a member wrote, and stays as stored; a
 * post or comment with only attachments says what it shared ("Delte et
 * billede og en video", OSO-1203) instead of nothing.
 */
export function notificationExcerpt(notificationType: number, data: RenderData): string | null {
  if (notificationType === NOTIFICATION_TYPES.eventAttendanceDeclined) {
    const message = str(data["message"]);
    if (message) return t(notificationMessages).eventAttendanceDeclinedExcerpt(message);
  }
  if (notificationType === NOTIFICATION_TYPES.dmReport) {
    const reporter = str(data["display_name"]);
    const reported = str(data["reported_display_name"]);
    if (reporter && reported) {
      return t(notificationMessages).dmReportExcerpt(
        localStoredName(reporter),
        localStoredName(reported),
      );
    }
  }
  const text = str(data["excerpt"]);
  if (text) return text;
  const attachments = data["attachments"];
  if (attachments && typeof attachments === "object") {
    const n = (kind: string) => Number((attachments as Record<string, unknown>)[kind]) || 0;
    const counts = { image: n("image"), video: n("video"), audio: n("audio"), file: n("file") };
    if (Object.values(counts).some((c) => c > 0)) return t(notificationMessages).sharedAttachments(counts);
  }
  return text;
}

/**
 * `reaction`, `reaction_grouped`, `membership_approved`, … — the wire name of
 * the type, with `_grouped` for the collapsed phrasing.
 *
 * Keyed on the SENTENCE and not on the type, because a client rendering the
 * template itself needs to know which sentence it is rendering: "Ada reagerede
 * ❤️ på dit opslag" and "Ada, Bo og 3 andre reagerede på dit opslag" take
 * different params and are two templates in any client that has them.
 */
function templateKey(
  name: NotificationTypeName | null,
  id: number,
  grouped: boolean,
): string {
  const wire = name ? wireNameFor(id) : wireNameFor(id);
  return grouped ? `${wire}_grouped` : wire;
}

/**
 * Where tapping it goes. Relative; `appUrl()` prefixes the origin for email and
 * the service worker resolves it against its own.
 *
 * THE ORDER OF THE ARMS IS THE CONTRACT — see the header.
 */
export function notificationHref(input: {
  /** The row's OWN id — `postRejected` addresses its decision page by it. */
  notificationId: number;
  notificationType: number;
  rootPostId: number | null;
  postId: number | null;
  data: RenderData;
  group: RenderGroup | null;
  /** See `RenderInput.memberPostIds`. */
  memberPostIds?: readonly number[];
  /** More than one newcomer behind an `inviteeJoined` row: the list, not a profile. */
  otherActorCount?: number;
}): string {
  const d = input.data;
  const type = notificationTypeName(input.notificationType);
  // `/grupper/{id}` (OSO-883). A stored snapshot from before it can
  // lack the id; `/grupper/0/…` would be a 404 that looks like a bug.
  const group = input.group && input.group.id > 0 ? groupPath(input.group.id) : null;

  /**
   * The app's own link (contracts §4): an absolute URL into the app, or a path
   * on Theta — checked when it was written (`modules/interop/apps/notify.ts`).
   * First, because it is the only arm whose address is not Theta's to build.
   */
  if (type === "appNotification" || type === "thetaMessage" || type === "thetaNews") {
    const href = str(d["href"]);
    if (href) return href;
  }
  if (type === "staffReport") return "/admin/reports";
  if (type === "directMessage") {
    const conversationId = num(d["conversation_id"]) ?? input.rootPostId;
    if (conversationId != null) return `/beskeder/${conversationId}`;
  }
  // The event a post lives in, when it lives in one — see `postPage`.
  const eventId = num(d["event_id"]);
  // OSO-2326: a reply or reaction under a "Nyheder fra Theta" post.
  const newsPost = d["theta_news"] === true;
  if (EVENT_TYPE_IDS.has(input.notificationType)) {
    // A request is for the editor to decide: open the page on its Anmodninger tab.
    if (eventId != null && type === "eventAttendanceRequested") {
      return `/begivenheder/${eventId}?fane=anmodninger`;
    }
    if (eventId != null) return `/begivenheder/${eventId}`;
  }
  /**
   * THE TOKEN ADDRESS, AND NOT THE GROUP PAGE — the one arm that carries a
   * credential, so the reason is written down.
   *
   * `/grupper/{slug}` would be enough for a PUBLIC or PRIVATE group: the
   * invitee holds an `invited` membership row, `can.join` is true for it, and
   * `GroupHeader` already draws "Accepter invitation". It is not enough for a
   * SECRET group, which 404s for anybody who is not an active member — and
   * being invited is the ONLY way into one, so that is not a corner case, it
   * is the flow. `/invitationer/{token}` is the single address that works at
   * every privacy level, which is why the e-mail has always used it.
   *
   * The token is a credential in `notifications.data`. It is the same
   * credential, for the same invitation, delivered to the same person that the
   * e-mail delivered it to; the row is readable only by its recipient, and
   * revoking the invitation invalidates it. Judged an even trade for an
   * address that does not silently fail on the one privacy level that needs it
   * most.
   */
  if (type === "inviteReceived") {
    const token = str(d["invite_token"]);
    if (token) return `/invitationer/${token}`;
    if (group) return group;
  }
  /**
   * OSO-2339: a request opens the ASKER's profile, which answers it too
   * ("Accepter anmodning" / "Afvis"). Kontakter lives on your own profile
   * (R7), so linking there read as a link to yourself. Several askers rolled
   * into one row, or no id: Kontakter, which lists them all.
   */
  if (type === "contactRequest") {
    const userId = num(d["user_id"]);
    if ((input.otherActorCount ?? 0) === 0 && userId != null) return `/profil/${userId}`;
    return "/kontakter";
  }
  /** The newcomer, by id (O-21a) — see the header. */
  if (type === "inviteeJoined") {
    if ((input.otherActorCount ?? 0) > 0) return "/inviter";
    const userId = num(d["user_id"]);
    if (userId != null) return `/profil/${userId}`;
  }
  /** The accepter, by id (O-21a); several rolled into one, or no id: Kontakter. */
  if (type === "contactAccepted") {
    const userId = num(d["user_id"]);
    if ((input.otherActorCount ?? 0) === 0 && userId != null) return `/profil/${userId}`;
    return "/kontakter";
  }
  /**
   * A failed video is reported for a POST or for a MESSAGE, and only `data`
   * knows which. With a conversation it is the thread; without one it falls
   * through to the generic root-post arms below, which already build the
   * post's address — there is nothing special about the address of a post
   * whose video did not encode.
   */
  if (type === "mediaFailed") {
    const conversationId = num(d["conversation_id"]);
    if (conversationId != null) return `/beskeder/${conversationId}`;
  }
  /**
   * THE QUEUE, NOT THE ADMIN OVERVIEW. Both of these used to land one page
   * short of the thing they are about: `/grupper/{slug}/admin` is the group's
   * admin front page and has no queue on it, and `/grupper/{slug}/medlemmer`
   * is the PUBLIC member list, which does not show pending requests at all —
   * so a notification whose entire purpose is "come and act on this" arrived
   * somewhere the act could not be performed. `dmReport` already pointed at
   * its own queue and is the shape the other two now follow.
   */
  if (type === "contentFlagged" || type === "pendingApproval") {
    if (group) return `${group}/admin/moderering`;
  }
  if (type === "dmReport" && group) return `${group}/admin/spam`;
  /**
   * ITS OWN DECISION PAGE — OSO-666, and the reason it is not the post.
   *
   * A DELETED post is gone by the time this is read (`notifyPostRejected`
   * runs BEFORE `softDeletePost`, and `readPostDetail` 404s on `deletedAt`
   * with no exception for the author), so this arm used to send the author to
   * `/grupper/{slug}` — the nearest page that exists, and one that says
   * nothing at all about the decision. A HIDDEN post is not gone and its
   * author may still read it, but the post page does not say WHY it is held
   * either: `hiddenReason` has never been on the wire.
   *
   * `/afgoerelser/{id}` is the one address that works for both, and it is the
   * notification's own id because the notification IS the record here — a
   * removal from the ⋮ menu raises no flag row to point at (OSO-663). The
   * page reads the snapshot this row already stores: what was removed, which
   * rule, the moderator's note — and, for content that still exists, a link
   * into the thread.
   */
  // OSO-2326: a removal under a Nyt post opens the post on the blog.
  if (type === "postRejected" && newsPost && input.rootPostId != null) return thetaNewsPath(input.rootPostId);
  if (type === "postRejected") return `/afgoerelser/${input.notificationId}`;
  // OSO-1595: Theta's decision has the same page, which reads this row.
  if (type === "contentRemovedByTheta") return `/afgoerelser/${input.notificationId}`;
  // OSO-1495: the parent's members, where the "Kom ind via" tag is.
  if (type === "joinedViaSubGroup" && group) return `${group}/admin/medlemmer`;
  // drizzle/0194: the group's chat tab, where they can join again.
  if (type === "groupChatOptIn" && group) return `${group}/chat`;
  if (type === "membershipRequest" && group) {
    return `${group}/admin/anmodninger`;
  }

  if (
    (type === "reply" ||
      type === "coComment" ||
      type === "groupComment" ||
      type === "groupMention" ||
      type === "reaction") &&
    input.rootPostId != null &&
    input.postId != null &&
    input.postId !== input.rootPostId
  ) {
    /**
     * `#kommentar-{postId}`, built HERE rather than by the client.
     *
     * That is what voids quirk QN4 — the standing cross-domain agreement that
     * the comment serializer emits the post id in the `post_number` slot so
     * the frontend's `getNotifHref` could build this anchor. The agreement
     * only becomes dead weight once the frontend stops using `getNotifHref`;
     * deleting it before then breaks every deep link. Stated so the order is
     * a decision (see `unfinished`).
     *
     * `groupComment` is here for the same reason the other two are: it points
     * at a COMMENT, and landing on the top of a hundred-comment thread is not
     * landing on the thing the notification was about. `postCreated` is not —
     * its `postId` IS its `rootPostId`, so the generic arm below is already
     * right and an anchor would only add a fragment to a page that opens at
     * the top anyway.
     *
     * `groupMention` JOINED IN OSO-596, and it was always missing rather than
     * excluded: `post_mentions` names the post the @-tag is IN, so a mention
     * in a comment has always pointed at that comment and opened the thread at
     * the top instead. It went unnoticed while every mention in a thread was
     * accompanied by something that did anchor; the collapse in
     * `notifyCommentCreated` removes that accompaniment for the one recipient
     * who has `activity` off and `mentions` on, and their single row would
     * have been the one that lands 180 comments short. The `postId !==
     * rootPostId` guard is what keeps a mention in a ROOT post — where the two
     * are equal — out of this arm, exactly as it does for `reaction`.
     *
     * `reaction` JOINED, AND BROUGHT THE `postId !== rootPostId` GUARD WITH IT
     * (OSO-577). It is the one type here that addresses a ROOT post as often
     * as a comment, so without the guard it would anchor a post at itself. The
     * other three never do — a reply, a co-comment and a group comment are
     * comments by construction — so the guard costs them nothing and states
     * the invariant they were relying on silently.
     */
    const base = postPage(input.rootPostId, eventId, group, newsPost);
    /**
     * A COLLAPSED ROW NAMES EVERY COMMENT IT STANDS FOR (OSO-646):
     * `#kommentar-9,7,4` — the page highlights all of them and scrolls to the
     * first, the newest. One comment stays `#kommentar-9`, as it always was.
     */
    const rootPostId = input.rootPostId;
    const ids = [
      ...new Set([input.postId, ...(input.memberPostIds ?? [])].filter((id) => id !== rootPostId)),
    ];
    return `${base}#kommentar-${ids.join(",")}`;
  }

  if (input.rootPostId != null) return postPage(input.rootPostId, eventId, group, newsPost);
  if (group) return group;
  return "/notifikationer";
}

/**
 * A root post's own page. A post in an EVENT's discussion has no group-post
 * page — `GET /posts/{id}` answers 404 for it, so `/grupper/{g}/opslag/{id}`
 * said "findes ikke" — and lives at `/begivenheder/{event}/opslag/{id}`.
 * `event_id` is stored on the row by `notify` (see `withEventIds` in
 * service.ts) and looked up by the bell for older rows.
 */
function postPage(rootPostId: number, eventId: number | null, group: string | null, newsPost = false): string {
  // OSO-2326: a "Nyheder fra Theta" post's page is the blog's (D1).
  if (newsPost) return thetaNewsPath(rootPostId);
  if (eventId != null) return `/begivenheder/${eventId}/opslag/${rootPostId}`;
  return group ? `${group}/opslag/${rootPostId}` : `/opslag/${rootPostId}`;
}

/**
 * The group the PUSH and EMAIL paths have: whatever was stored in `data` when
 * the notification was written.
 *
 * It is a snapshot and it can be stale — that is the trade a message being
 * posted to a device with no viewer and no transaction has to make, and it is
 * exactly the behaviour that shipped. `GET /notifications` does not call this.
 */
export function storedGroup(data: RenderData, groupId: number | null): RenderGroup | null {
  const id = groupId ?? num(data["group_id"]);
  const name = str(data["group"]);
  if (id == null && name == null) return null;
  return { id: id ?? 0, name: name ?? "" };
}
