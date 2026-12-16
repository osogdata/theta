import type { DataContext } from "../../data/context.ts";
import { eventsRepo } from "../../data/index.ts";
import type { PostViewer } from "../content/capabilities.ts";

/**
 * WHO THE READER IS TO A POST IN AN EVENT'S DISCUSSION — taken from the EVENT,
 * not from the one group the post is filed under (2026-10-07): an event post
 * belongs to its event.
 *
 *   isActiveMember   an active member of ANY group the event is shared in —
 *                    the same fact that lets them attend (`isMember`), so
 *                    everyone who can attend can write, react and report —
 *                    or an ATTENDEE of a non-private event (OSO-785), who
 *                    takes part in the discussion member or not
 *   canModerate      a moderator or admin of ANY of those groups: the event's
 *                    moderators are one team, and one verdict is the team's
 *   canAdminister    an admin of any of them
 */
export async function eventPostViewer(ctx: DataContext, eventId: number): Promise<PostViewer> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) {
    return {
      id: null,
      isActiveMember: false,
      suspendedUntil: null,
      canModerate: false,
      canAdminister: false,
      isGroupModerator: false,
      canUploadDocument: false,
    };
  }
  const [facts, rules] = await Promise.all([
    eventsRepo.eventViewerFactsFor(ctx, [eventId]).then((m) => m.get(eventId)),
    eventsRepo.eventWriteRules(ctx, eventId),
  ]);
  // OSO-1643: a groupless event's discussion is its organizers' to moderate
  // (D7), and its people are its organizers and attendees (D6). Nobody holds
  // a role in the host group, so the group's own arms stay false.
  if (facts?.groupless) {
    return {
      id: viewerId,
      isActiveMember: facts.isAttendee || facts.isOrganizer,
      suspendedUntil: null,
      canModerate: facts.isOrganizer,
      canAdminister: false,
      isGroupModerator: false,
      canUploadDocument: false,
      groupless: true,
    };
  }
  const moderates = rules.role === "admin" || rules.role === "moderator";
  return {
    id: viewerId,
    isActiveMember: (facts?.isMember ?? false) || (facts?.isAttendee ?? false),
    // OSO-1105: the discussion is filed under one group, and a member
    // suspended there does not write, react or vote in it.
    suspendedUntil: facts?.discussionSuspendedUntil ?? null,
    canModerate: moderates,
    canAdminister: rules.role === "admin",
    isGroupModerator: moderates,
    // An event post's readers are not the group's (OSO-1143).
    canUploadDocument: false,
  };
}
