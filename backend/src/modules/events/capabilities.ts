import type { EventViewerFacts } from "../../data/events.ts";
import type { RsvpStatus } from "../../schemas/events.ts";

/**
 * WHAT MAY THIS VIEWER DO TO THIS EVENT? — decided once, here.
 *
 * Spec D11 / §1.9 mechanism 3: the `can` block a representation carries is
 * produced by the SAME function the route guard calls. Everything here is a
 * pure function of already-loaded facts — `eventViewerFactsFor` reads them for
 * a whole page in one query — and nothing in this file touches the database.
 * That is the rule `modules/content/capabilities.ts` states, and it is what
 * stops a twenty-row page from running forty membership lookups.
 *
 * TWO DELIBERATE DIVERGENCES FROM `/theta`, BOTH SETTLED HERE
 *
 * 1. RSVPing REQUIRES MEMBERSHIP. The legacy route is explicit that "being
 *    able to SEE the event is being able to RSVP to it" — one rule, checked
 *    once, in `eventVisible`. §2.8 #73's auth column says `member`, and this
 *    follows it: a signed-in stranger can no longer RSVP to a public event in
 *    a public group they have not joined. It is the same call ruling 4 made
 *    for comments and reactions (participating in a group is membership, in a
 *    public group too), and it is a VISIBLE product change on the discovery
 *    screen — the button becomes a join prompt, which is what the group feed
 *    already does. The predicate is `eventViewerFactsFor().isMember`, an
 *    ACTIVE membership row in one of the hosting groups and nothing weaker:
 *    not an inherited parent admin, not platform staff. An RSVP is
 *    participation, not administration. OSO-785 adds ONE arm: an event with
 *    open sign-up (`openSignup`) may be answered by anybody who can open it.
 *
 * 2. CAPACITY IS ENFORCED. The legacy route says, in a comment, that capacity
 *    drives a notification and the card's copy and that turning it into a hard
 *    limit is a product decision. §2.8 #73 makes that decision — `409
 *    eventAtCapacity` is in the closed problem vocabulary and nothing else
 *    could ever raise it — so `rsvpGoing` is the affordance and the 409 is the
 *    refusal, from this one predicate. Two consequences worth naming:
 *      · a full event still accepts "interested" and "not_going", so `rsvp`
 *        and `rsvpGoing` are two flags rather than one;
 *      · somebody ALREADY going keeps `rsvpGoing: true`. Their PUT is a no-op
 *        and refusing it would 409 the person holding the seat.
 *    The invariant needs a CONSTRAINT and not a read-then-insert: see
 *    `lockEventForRsvp` in src/data/events.ts for the row lock that makes two
 *    people reaching for the last seat serialise.
 *
 * INVITE-ONLY ("Efter invitation", theta-internal/plans/superpowers/specs/2026-10-30-invite-only-events.md)
 * replaces the membership arm with the invite list: on such an event `rsvp`
 * is for a signed-in viewer on the list (`facts.isInvited`), an editor, or
 * somebody already going/interested — and never for a declined one.
 * Everybody else who can open it gets `requestAttendance` instead, member or
 * not, exactly as open sign-up widens `rsvp` to anyone who can open the event.
 *
 * 3. COMMENTING IS MEMBERSHIP OF THE DISCUSSION GROUP, not of any hosting
 *    group, and attaching a FILE to that comment is a second question again.
 *    Both are stated once, below, and the route calls this function rather
 *    than restating either.
 */

export interface EventCapabilities {
  edit: boolean;
  delete: boolean;
  manageEditors: boolean;
  rsvp: boolean;
  rsvpGoing: boolean;
  comment: boolean;
  commentWithAttachment: boolean;
  readDiscussion: boolean;
  requestAttendance: boolean;
  manageAttendance: boolean;
  removeAttendees: boolean;
}

/** The event-side facts. Everything else comes from `EventViewerFacts`. */
export interface EventSubject {
  /** `null` means unlimited. */
  capacity: number | null;
  /** How many have said they are going, right now. */
  goingCount: number;
  /** The viewer's own answer — the arm that keeps a seat-holder's PUT legal. */
  viewerRsvp: RsvpStatus | null;
  /** OSO-785 "Åben tilmelding". */
  openSignup: boolean;
  /** "Efter invitation". */
  inviteOnly: boolean;
  /** The viewer's attendance request on it, if any. */
  viewerRequest: "pending" | "declined" | null;
}

export function eventCapabilities(
  subject: EventSubject,
  facts: EventViewerFacts,
  viewerId: number | null,
): EventCapabilities {
  const signedIn = viewerId != null;
  /**
   * `facts.canEdit` already carries the whole rule — creator, active admin of
   * a hosting group, or a co-editor in force (OSO-1228) — because it is
   * computed by the query `requireCan` in the routes delegates to. It is
   * repeated here as an `&& signedIn` only so an anonymous viewer can never be
   * handed a true from a fact map keyed by an event rather than by a person.
   * `canDelete` and `canManageEditors` are narrower (no co-editor, and no
   * creator once a group organizes the event); see `eventViewerFactsFor`.
   */
  const canEdit = signedIn && facts.canEdit;
  /**
   * OSO-785: OR the event has open sign-up — anyone who can OPEN it may then
   * answer, member or not. Opening is the caller's precondition (this is only
   * asked of an event the viewer was served), so the flag is the whole arm.
   */
  const attending = subject.viewerRsvp === "going" || subject.viewerRsvp === "interested";
  /**
   * INVITE-ONLY: the list, not membership. An editor answers their own event
   * without asking themselves for permission — even after another editor
   * removed them, or the event's own organiser could be locked out of it. A
   * declined viewer answers nothing, the decline beating the list, and that
   * holds after invite-only is switched off too ("declines stay declined");
   * only an editor reverses it.
   */
  // OSO-1643 (D8): a person the organizers removed answers nothing until
  // they undo it. Only on a groupless event can anybody be removed.
  const canRsvp =
    signedIn &&
    !facts.isRemoved &&
    // On a vouch alone: an event of a group it reaches (drizzle/0216).
    facts.vouchReaches &&
    (canEdit ||
      (subject.viewerRequest !== "declined" &&
        (subject.inviteOnly ? facts.isInvited || attending : facts.isMember || subject.openSignup)));
  const full =
    subject.capacity != null && subject.goingCount >= subject.capacity;

  return {
    edit: canEdit,
    // `DELETE /events/{id}` and `PUT|DELETE /events/{id}/editors/{userId}`.
    delete: signedIn && facts.canDelete,
    manageEditors: signedIn && facts.canManageEditors,
    rsvp: canRsvp,
    rsvpGoing: canRsvp && (!full || subject.viewerRsvp === "going"),
    /**
     * EVERYONE WHO CAN ATTEND CAN WRITE (2026-10-07): an active member of any
     * group the event is shared in — the same fact as `rsvp`. An event post
     * belongs to its EVENT (drizzle/0090): who may read and write it is the
     * event's rule, in the database as here, so a member of any of the groups
     * is admitted whichever group the row happens to be filed under.
     *
     * Still false when every group the event was shared in has been deleted
     * (`discussionGroupId` null): there is nothing to file the post under.
     *
     * OR AN ATTENDEE (OSO-785): going or interested to a non-private event
     * reads and writes its discussion, member or not.
     */
    comment:
      signedIn &&
      facts.vouchReaches &&
      // OSO-1643 (D6): a groupless event's organizers write too; its
      // attendees are `isAttendee`, which a removal ends.
      (facts.isMember || facts.isAttendee || facts.isOrganizer) &&
      facts.discussionGroupId != null &&
      // OSO-1105: suspended in the group the discussion is filed under.
      facts.discussionSuspendedUntil == null,
    /**
     * MAY I ATTACH A FILE TO THAT COMMENT — a second flag, for the same reason
     * `rsvpGoing` is a second flag: the answer is not always the same as
     * `comment`, and collapsing them would either hide a discussion that works
     * or advertise an upload that is refused.
     *
     * IT IS FALSE ON EXACTLY ONE SHAPE — a PRIVATE event whose discussion
     * group is PUBLIC, which is what `discussionGroupWiderThanEvent` reports
     * and where `groupVisible(discussionGroup)` admits people `eventVisible`
     * refuses. `POST /events/{id}/posts` answers `422` there.
     *
     * RE-JUSTIFIED 2026-08-20, BECAUSE THE REASON IT USED TO GIVE IS GONE
     *
     * THE OLD REASON, VERBATIM: "`post_attachments` rows are read by queries
     * that key on the post's denormalised `group_id` and carry NO container
     * predicate — the group media gallery, the legacy media tab, and the
     * `post_attachments` branch of `referencedAndVisible`". THAT IS NO LONGER
     * TRUE OF THIS TREE, and a comment that says it is sends the next reader
     * hunting a hole that is closed. MEASURED, by reading every reader of
     * `post_attachments` in `src/`:
     *
     *   data/groups.ts#listGroupAttachmentsPage  postContainerVisible ✓
     *   data/groups.ts#listGroupMediaPosts       postContainerVisible ✓
     *   data/groups.ts (legacy media tab)        postContainerVisible ✓
     *   data/media.ts#referencedAndVisible       postReadable         ✓
     *   data/content.ts#attachmentsForPosts      batched on ids a filtered
     *                                            reader produced
     *   data/events.ts#imagesForPosts            same, behind `visibleEvent`
     *
     * and the media TIER is `f(null)` over that same predicate, so a private
     * event's file is `protected` rather than `public` and is not served
     * without a session either.
     *
     * So why is the 422 still here? Because the invariant now rests on
     * APPLICATION SQL ALONE, and §0.2 asks for a constraint. MEASURED against
     * the live database:
     *
     *   post_attachments_all  USING (EXISTS (SELECT 1 FROM posts p
     *                                         WHERE p.id = post_id))
     *   posts_all             USING app_can_see_group_content(group_id)
     *
     * `app_can_see_group_content` is `groupVisible` — the GROUP arm only. The
     * database has no idea an event container exists, so on this one shape the
     * policy that backs every other content read admits precisely the viewers
     * the application must refuse. Every other domain's predicate has RLS
     * underneath it; this one does not, and the six readers above are the
     * whole of the protection. Refusing to CREATE the state is the cheap half
     * of defence in depth, it costs one shape of one feature that nothing in
     * `next-app` offers a button for, and the alternative is a permanent
     * standing bet that no future reader forgets the container — a bet this
     * domain has already lost twice.
     *
     * THE EXIT CONDITION, so this is a decision and not a habit: give
     * `app_can_see_post` (drizzle/0011) a container arm — the SQL twin of
     * `postContainerVisible` — or add a `post_attachments` policy that carries
     * one. Then the backstop exists, and this flag can be deleted along with
     * the `422` and the `409` post-condition on `PATCH /events/{id}` that
     * guards the same invariant from the other side. That is a migration, and
     * migrations are out of scope for this pass.
     */
    commentWithAttachment: facts.groupless
      ? // OSO-1643: nobody is a member of the host group; a groupless
        // discussion's files go under the `event` upload scope, which admits
        // exactly the people who may comment.
        signedIn && (facts.isAttendee || facts.isOrganizer)
      : signedIn &&
        facts.isDiscussionMember &&
        !facts.discussionGroupWiderThanEvent &&
        facts.discussionSuspendedUntil == null,
    /**
     * OSO-785: see the discussion and who is coming — `eventListed`. False only
     * for a viewer who opened a PUBLIC event by its link and is neither a
     * member nor going: the page is theirs, the inside is not.
     *
     * A non-member attendee gets `comment` and NOT `commentWithAttachment`
     * above, and that is the upload rule, not this one: a discussion file is
     * uploaded under the discussion GROUP's scope, which needs an active
     * membership there (`uploadsRepo.canWriteToScope`).
     */
    readDiscussion: facts.isListed,
    /**
     * Invite-only, signed in, and nothing yet: not able to answer, no answer
     * held, no request pending or declined. A `not_going` answer may still
     * ask — it is not a seat, and saying no first should not shut the door.
     */
    requestAttendance:
      signedIn &&
      !facts.isRemoved &&
      subject.inviteOnly &&
      !canRsvp &&
      !attending &&
      subject.viewerRequest === null,
    manageAttendance: canEdit && subject.inviteOnly,
    // OSO-1643 (D8): the author and the co-organizers of a groupless event.
    removeAttendees: canEdit && facts.groupless,
  };
}

/**
 * WHO IS COMING, AS PEOPLE — the attendee sheet and the avatar row. On an
 * invite-only event that is the editors' and the attendees' alone: a guest
 * list the organisers keep outside Theta is not for every member to browse,
 * and somebody whose request is waiting does not get to see who got in.
 * Everybody else gets the counts. Layered on `facts.isListed`, never instead.
 */
export function canSeeAttendees(
  subject: Pick<EventSubject, "inviteOnly" | "viewerRsvp">,
  facts: EventViewerFacts,
  viewerId: number | null,
): boolean {
  if (viewerId == null) return false;
  if (!subject.inviteOnly) return true;
  return (
    facts.canEdit || subject.viewerRsvp === "going" || subject.viewerRsvp === "interested"
  );
}
