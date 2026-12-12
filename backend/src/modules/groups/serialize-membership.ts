import type { GroupAccessRow, MembershipRow } from "../../data/groups.ts";
import { userSummary } from "../users/serialize.ts";
import type { Membership } from "../../schemas/memberships.ts";
import { membershipCapabilities, type MembershipSubject } from "./access.ts";

/**
 * THE /api/v1 MEMBERSHIP — spec §2.4
 *
 * `./serialize.ts#serializeMembership` is the `/theta/*` wire format and stays
 * as it is until Step 4 deletes those routes. This is the new one, and it
 * differs in three ways that matter:
 *
 *  1. THE PERSON IS A `UserSummary`, built by `userSummary()` — THE builder —
 *     so a membership row and a post's author stanza cannot disagree about
 *     what somebody is called or which avatar they have. The legacy shape
 *     spread `username`/`display_name`/`avatar_url` across the membership
 *     itself; O-21 removes `username` from the wire entirely and `displayName`
 *     decides the label in ONE place.
 *  2. `applicationAnswers` IS GATED, and the gate is an argument rather than a
 *     re-derivation: `canReadApplicationAnswers(access)`. See divergence SG1 —
 *     the plugin served those answers to every viewer who could see the group.
 *  3. `can` IS COMPUTED FROM THE SAME PREDICATES THE ROUTES ENFORCE (D11), so
 *     a button the UI draws is a write the server permits AND the database
 *     accepts (ruling O-20a, drizzle/0017).
 */

/**
 * `banReason` AND `bannedUntil` ARE MODERATION DATA.
 *
 * Everyone who can read the member list can see a member's status — "banned"
 * is a fact about the group. WHY is a note a moderator wrote, and it belongs
 * to the people who work the queue. The viewer's own row is the exception:
 * being told you are banned and not being told why is the shape of the
 * complaint every support inbox already has.
 */
function mayReadModerationNotes(
  row: MembershipRow,
  viewerId: number | null,
  moderator: boolean,
): boolean {
  if (moderator) return true;
  return viewerId != null && row.userId === viewerId;
}

export function serializeMembership(
  row: MembershipRow,
  access: GroupAccessRow,
  viewerId: number | null,
  /**
   * REQUIRED, and deliberately not defaulted. The legacy serializer takes the
   * same argument for the same reason: "may this viewer read the application
   * answers" must be a question the call site ANSWERS, never one it forgets.
   */
  showApplicationAnswers: boolean,
): Membership {
  const subject: MembershipSubject = {
    id: row.id,
    userId: row.userId,
    role: row.role,
    status: row.status,
    suspendedUntil: row.suspendedUntil,
  };
  const can = membershipCapabilities(access, subject, viewerId);
  // Anyone who may act on the row may read the note that goes with it.
  const notes = mayReadModerationNotes(
    row,
    viewerId,
    can.approve || can.ban || can.suspend || can.liftSuspension || can.expel || can.changeRole,
  );

  return {
    id: row.id,
    groupId: row.groupId,
    user: userSummary({
      id: row.userId,
      name: row.name,
      avatarUploadId: row.avatarUploadId,
      isBot: row.isBot,
      nameVerified: row.nameVerified,
    }),
    role: row.role,
    status: row.status,
    isInherited: false,
    inheritedFrom: null,
    joinedAt: row.joinedAt ? row.joinedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    applicationAnswers: showApplicationAnswers ? row.applicationAnswers : null,
    banReason: notes ? row.banReason : null,
    bannedUntil: notes && row.bannedUntil ? row.bannedUntil.toISOString() : null,
    // OSO-1105: under the same gate as the ban note. The rest of the group
    // sees an ordinary member — a suspension is between them and the
    // moderators, not a mark in front of everyone.
    suspendedUntil: notes && row.suspendedUntil ? row.suspendedUntil.toISOString() : null,
    suspensionReason: notes ? row.suspensionReason : null,
    /**
     * Their own switches, and only their own. `notifyOnFlags` and
     * `isFavourite` are the viewer's settings about the group; on somebody
     * ELSE's row they are that person's settings, which is nobody's business —
     * the legacy member list shipped `notify_on_flags` for every row.
     */
    notifyOnFlags:
      viewerId != null && row.userId === viewerId ? row.notifyOnFlags : false,
    isFavourite:
      viewerId != null && row.userId === viewerId ? row.isFavourite : false,
    viaEvent:
      showApplicationAnswers && row.viaEvent
        ? { id: Number(row.viaEvent.id), title: row.viaEvent.title }
        : null,
    // OSO-1495: same gate: "Kom ind via <undergruppe> (inviteret af …)".
    joinedVia:
      showApplicationAnswers && row.joinedVia
        ? {
            group: { id: Number(row.joinedVia.group.id), slug: String(row.joinedVia.group.id), name: row.joinedVia.group.name },
            invitedBy: row.joinedVia.invitedBy
              ? { id: Number(row.joinedVia.invitedBy.id), name: row.joinedVia.invitedBy.name }
              : null,
          }
        : null,
    can,
  };
}

/**
 * A parent-group admin who administers this group WITHOUT a membership row.
 *
 * They are shown at the top of the member grid so the relationship is legible
 * — `?includeInherited=true`, page one only. `id: null` says there is no row:
 * nothing to approve, ban or re-role, and `membershipCapabilities` returns all
 * false for exactly that reason rather than by a second rule written here.
 */
export function serializeInheritedAdmin(
  row: {
    userId: number;
    name: string | null;
    avatarUploadId: number | null;
    nameVerified: boolean;
    /** The nearest ancestor they actively admin, when listed to the viewer (OSO-1452). */
    inheritedFrom: { id: number; slug: string; name: string } | null;
  },
  groupId: number,
  access: GroupAccessRow,
  viewerId: number | null,
): Membership {
  const subject: MembershipSubject = {
    id: null,
    userId: row.userId,
    role: "admin",
    status: "active",
    suspendedUntil: null,
  };
  return {
    id: null,
    groupId,
    // Inherited via a parent group's admin role — never a bot (a bot has no
    // cross-group inheritance in v1).
    user: userSummary({
      id: row.userId,
      name: row.name,
      avatarUploadId: row.avatarUploadId,
      isBot: false,
      nameVerified: row.nameVerified,
    }),
    role: "admin",
    status: "active",
    isInherited: true,
    inheritedFrom: row.inheritedFrom,
    joinedAt: null,
    // There is no row, so there is no moment it was created. The group's own
    // creation is not it, and inventing one would be a timestamp that lies.
    createdAt: new Date(0).toISOString(),
    applicationAnswers: null,
    banReason: null,
    bannedUntil: null,
    suspendedUntil: null,
    suspensionReason: null,
    notifyOnFlags: false,
    isFavourite: false,
    viaEvent: null,
    joinedVia: null,
    can: membershipCapabilities(access, subject, viewerId),
  };
}
