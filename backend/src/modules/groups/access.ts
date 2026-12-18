import type { GroupAccessRow, MemberRole } from "../../data/groups.ts";
import { MAX_GROUP_DEPTH } from "./tree.ts";

/**
 * "WHAT MAY THIS VIEWER DO IN THIS GROUP?" — decided once, from one row.
 *
 * The old system answered this question in four places that had drifted apart:
 * `Theta::GroupAccess`, `BaseController#group_admin?`,
 * `BaseController#group_visible?` and the serializer's private
 * `is_moderator_or_admin?`. Each ran its own queries, and each remembered a
 * slightly different part of the rule.
 *
 * Here the route loads ONE `GroupAccessRow` (`groupsRepo.loadGroupAccess`) and
 * every decision below is a pure function of it. No function in this file
 * touches the database, so none of them can disagree about what they read.
 *
 * INHERITED ADMIN. An active `admin` of any ANCESTOR of a group (the parent,
 * and since OSO-1375 the grandparent) administers it without holding a
 * membership row on it (D6). That is the rule
 * `Theta::GroupAccess#effective_role` implements, and it is why
 * `GroupAccessRow.parentAdmin` is loaded alongside the viewer's own membership.
 *
 * PLATFORM STAFF ARE NOT AN ARM OF ANYTHING IN THIS FILE (OSO-517), with one
 * exception for READING: a staff member's explicit, logged, two-hour peek of
 * one group (`contentReadAllows`, drizzle/0222). The
 * plugin's `return true if user.admin?` made a site admin a group admin
 * everywhere; here a site admin is an ordinary user in every group they hold
 * no role in. Site-wide authority lives on `/admin/*` (`canAdministerSite`,
 * src/modules/discovery/capabilities.ts) and on `defineRoute`'s `staff`
 * guard, and neither reaches into a group. The one group-scoped surface that
 * still admits staff is the DM-report queue, gated by
 * `dmsRepo.canModerateGroup` for the reason stated there.
 */

/**
 * The viewer's effective role: their own, elevated to `admin` when they
 * administer the parent group. `null` = no role at all.
 *
 * Knows nothing about platform staff, exactly as `effective_role` did: staff
 * status is a permission on the site, not a membership in a group.
 */
export function effectiveRole(access: GroupAccessRow): MemberRole | null {
  if (access.status === "active") {
    if (access.role === "admin") return "admin";
    if (access.parentAdmin) return "admin";
    return access.role;
  }
  return access.parentAdmin ? "admin" : null;
}

/**
 * May the viewer take group-admin actions here? An effective admin — their
 * own active `admin` row, or the one inherited from the parent group — and
 * nobody else. This is the same rule `app_is_group_admin()` applies in the
 * write policies, so the service layer and the database cannot disagree.
 */
export function canAdminister(access: GroupAccessRow): boolean {
  return effectiveRole(access) === "admin";
}

/** May the viewer moderate — review flags, read the queue, manage the wordlist? */
export function canModerate(access: GroupAccessRow): boolean {
  const role = effectiveRole(access);
  return role === "admin" || role === "moderator";
}

/**
 * MAY THIS VIEWER PUT A FILE IN THIS GROUP'S DOCUMENT TAB? — OSO-717.
 *
 * Moderators and admins always may. Everybody else may only when the group
 * has said so, and the default says otherwise: a document tab is a curated
 * shelf unless somebody decides it is not.
 *
 * AN ACTIVE MEMBERSHIP ROW, not an effective role, for the `members` arm — the
 * same rule `groupCapabilities.createPost` publishes and the same rule the RLS
 * write policies ask. An inherited parent admin passes on the first arm
 * instead, through `canModerate`.
 *
 * It is the predicate `POST /groups/{ref}/documents` enforces AND the one
 * `can.uploadDocument` is computed from, so the button a client draws and the
 * answer the route gives cannot drift (D11) — which is exactly what
 * `canAddCustomEmoji` left to the client and this one does not.
 */
export function canUploadDocument(access: GroupAccessRow): boolean {
  if (canModerate(access)) return true;
  return access.documentsWhoCanUpload === "members" && canParticipate(access);
}

/**
 * MAY THIS VIEWER INVITE TO THIS GROUP? — drizzle/0177.
 *
 * Send an invitation, or make or copy the group's open link. An admin always
 * (inherited too). In a PUBLIC group every member who may take part: anybody
 * can join it anyway. In a private or hidden group, whoever `whoCanInvite`
 * names — `members` (any member who may take part), `moderators` (moderators
 * and admins) or `admins`, the default. A members-only sub-group: admins only,
 * whatever it says, because its invitation also joins the parents.
 *
 * Reading the group's list of invitations, deleting one and deleting the open
 * link stay `canAdminister`. `app_can_invite` is this rule in the policies.
 */
export function canInvite(access: GroupAccessRow): boolean {
  if (canAdminister(access)) return true;
  // A MEMBERS-ONLY SUB-GROUP stays with its admins: accepting its invitation
  // also joins the parents (OSO-1495, D9), so a member who may invite here
  // would let people into a parent whose own rule may say admins only.
  if (access.parentId != null && access.audience === "members_only") return false;
  if (access.privacyLevel === "public_group" || access.whoCanInvite === "members") {
    return canParticipate(access);
  }
  return access.whoCanInvite === "moderators" && canModerate(access);
}

/**
 * IS THE VIEWER SUSPENDED HERE RIGHT NOW? — OSO-1105.
 *
 * A suspended member is still a member: the row stays `active`, so every read
 * that asks "is this person in the group" keeps answering yes — the side menu,
 * the member list, the content of a private group, the notifications. What a
 * suspension withdraws is TAKING PART, and `canParticipate` below is where
 * that is decided. `suspendedUntil` is already null once it has passed (the
 * data layer reads it against `now()`), so this needs no clock.
 *
 * Only a plain member can be suspended (`canSuspend`), so a suspended viewer
 * never holds a moderation role to lose.
 */
export function isSuspended(access: GroupAccessRow): boolean {
  return access.status === "active" && access.suspendedUntil != null;
}

/**
 * MAY THE VIEWER TAKE PART — post, comment, react, vote, put a file in the
 * document tab? An active membership row that is not suspended. Reading,
 * signing up for an event, reporting a post and leaving all ask
 * `status === "active"` instead, because a suspension does not withdraw them.
 */
export function canParticipate(access: GroupAccessRow): boolean {
  return access.status === "active" && !isSuspended(access);
}

/**
 * May the viewer read this group's CONTENT — its posts, members, media,
 * moderation queue, anything scoped to it?
 *
 * **Public, or an effective membership**, exactly as
 * `src/db/visibility.ts#groupVisible` states it and as the RLS policies
 * enforce it. "Effective" includes the admin a parent group's admins inherit
 * over a sub-group: both layers read `effective_memberships` since
 * drizzle/0010, which is what closed quirk G4/QR5.
 *
 * PLATFORM STAFF IS NOT AN ARM OF THIS RULE
 * Spec §6.1 ruling 3 removes the ambient superuser, and the database agrees:
 * `app_can_see_group_content` and `app_can_see_post` deliberately carry no
 * `OR app_is_staff()`, so a site admin who was never added to a private group
 * reads none of its posts. That is asserted rather than merely tolerated —
 * test/acl-rls-backstop.test.ts, "does NOT admit them to a PLATFORM ADMIN".
 *
 * A service-layer rule that DID grant staff would answer 200 for a private
 * group and then hand that admin an empty list, because the reads underneath
 * filter them out anyway: a status code disagreeing with its own rows, and an
 * oracle for "is there a private group at this slug". That is the G4/QR5
 * incoherence pointing the other way, and it is exactly what the `/theta/*`
 * surface's own content predicate did before both were deleted (OSO-472). So
 * `/api/v1` asks THIS question everywhere, and its status codes and its rows
 * come from one rule.
 *
 * The membership, document and moderation policies DO carry `OR
 * app_is_staff()`, and the unevenness is deliberate: WHO is in a group is not
 * the same secret as what they said in it. Reaching those rows still means
 * going through `/admin/*`, where the access is audited.
 */
export function contentRuleAllows(access: GroupAccessRow): boolean {
  if (access.privacyLevel === "public_group" && audienceAdmits(access)) return true;
  if (access.status === "active") return true;
  // Inherited admin over a sub-group. Both layers read `effective_memberships`
  // for this since drizzle/0010, which is what closed G4/QR5.
  return access.parentAdmin;
}

/**
 * MAY THE VIEWER READ THIS GROUP'S CONTENT, THE STAFF PEEK INCLUDED?
 *
 * `contentRuleAllows`, or a staff member's unexpired peek (drizzle/0222): they
 * pressed "Åbn gruppen som Theta-moderator", gave a reason, and may read the
 * group for two hours. This is the one exception to "platform staff is not an
 * arm of this rule" above, and it is NOT ambient: the grant is per group, per
 * person, logged and expiring, and the database admits the same reads through
 * the `*_staff_peek` SELECT policies, so the status code and the rows still
 * agree.
 *
 * READS ONLY. The read guard (`enforceGroupScope`) and `can.readContent` ask
 * this; every write and every other capability keeps asking the membership,
 * so a peeking moderator can read and cannot post, react, vote or join.
 */
export function contentReadAllows(access: GroupAccessRow): boolean {
  return contentRuleAllows(access) || staffPeekActive(access);
}

/** The viewer holds an unexpired staff peek of this group (drizzle/0222). */
export function staffPeekActive(access: GroupAccessRow): boolean {
  return access.viewerIsStaff && access.staffPeekUntil != null && access.staffPeekUntil.getTime() > Date.now();
}

/**
 * OSO-1452 (D4): does the group's AUDIENCE let this viewer in at all? A
 * top-level group and an `open` sub-group do; a members-only sub-group only
 * for an effective member of its direct parent. "Everyone" in Offentlig,
 * Privat and Skjult means exactly these viewers. The twin of the arm
 * `src/db/visibility.ts#audienceAdmits` writes into SQL.
 */
export function audienceAdmits(access: GroupAccessRow): boolean {
  return access.parentId == null || access.audience === "open" || access.viewerInParent;
}

/**
 * Does joining make a PENDING request rather than a membership? Every
 * non-public group approves its members, and a public one may choose to.
 * The join route and an event sign-up's "become a member too" (OSO-785) ask
 * this one.
 */
export function joinNeedsApproval(group: {
  requiresApproval: boolean;
  privacyLevel: GroupAccessRow["privacyLevel"];
  /**
   * OSO-1508: the viewer administers it already, from a group above. Nobody
   * else could approve them, so they join straight in, with no questions.
   */
  parentAdmin?: boolean;
}): boolean {
  if (group.parentAdmin) return false;
  return group.requiresApproval || group.privacyLevel !== "public_group";
}

/**
 * CAPABILITIES (spec D11 / §1.9 mechanism 3)
 * The `can` block on the wire is produced HERE, by the same functions the
 * routes call, so a button the UI draws and an operation the API permits
 * cannot diverge. `test/api-v1-group-slice.test.ts` asserts the correspondence
 * in both directions, per principal.
 *
 * TWO OF THESE ARE DELIBERATE BEHAVIOUR CHANGES, both closing an API/UI
 * divergence rather than removing a used feature:
 *
 *  - `comment` requires membership even in a PUBLIC group (ruling 4). The old
 *    API let any signed-in stranger comment; the UI has never offered it — it
 *    shows a join prompt — so this makes the server agree with the screen.
 *  - `react` likewise. §2.6 gives reactions the `member` rule, and the old
 *    reaction route asked only for a session and a visible post. Reacting is
 *    participating; a public group's feed is readable by the world and that is
 *    not the same permission.
 *
 * WHY THESE READ `status` AND NOT `effectiveRole`. Writing requires an ACTIVE
 * MEMBERSHIP ROW. An inherited parent admin may moderate a sub-group they
 * never joined and may not post in it as a member — "may you read this" and
 * "are you in this" are different questions (the same distinction
 * `app_is_effective_member` / `app_is_active_member` draws in the policies),
 * and the RLS write policies ask the second one. A capability that said
 * otherwise would advertise a write the database refuses.
 */
export interface GroupCapabilities {
  readContent: boolean;
  createPost: boolean;
  comment: boolean;
  react: boolean;
  join: boolean;
  leave: boolean;
  withdraw: boolean;
  uploadDocument: boolean;
  invite: boolean;
  moderate: boolean;
  administer: boolean;
  createSubGroup: boolean;
  move: boolean;
}

export function groupCapabilities(
  access: GroupAccessRow,
  viewerId: number | null,
): GroupCapabilities {
  const signedIn = viewerId != null;
  const active = signedIn && access.status === "active";
  // OSO-1105: a suspended member is `active` and may not take part.
  const participates = signedIn && canParticipate(access);
  return {
    // The CONTENT rule, from the same function the route guard applies — so a
    // client that renders the lock panel on `!can.readContent` and a server
    // that 404s the posts are one decision, not two.
    // A staff peek reads too (drizzle/0222); nothing below follows from it.
    readContent: contentReadAllows(access),
    createPost: participates,
    comment: participates,
    react: participates,
    /**
     * Every level may be applied to — a Skjult group too, since OSO-932: its
     * page opens for anybody with the link, exactly like a private group's,
     * and applying is what that page is for. (It used to be invitation-only,
     * because an application would have disclosed a group that was then
     * secret.)
     *
     * `expelled` may re-apply (§2.4 #35); `banned` may not; `pending` has
     * already applied.
     */
    join:
      signedIn &&
      // OSO-1452 (D4): a members-only sub-group is joined by its parent's
      // members only (the guard in drizzle/0135 refuses anybody else).
      audienceAdmits(access) &&
      (access.status === null ||
        access.status === "expelled" ||
        access.status === "invited"),
    leave: active,
    /**
     * TAKE A PENDING APPLICATION BACK — the same `DELETE
     * /groups/{ref}/membership` that leaving uses, which has always withdrawn
     * one, and never had a capability saying so.
     *
     * It is a SECOND boolean rather than a widening of `leave`, because the
     * two are different acts to the person doing them: leaving ends a
     * membership they have, withdrawing cancels a request they made, and the
     * confirmation the UI must show says different things. Widening `leave` to
     * `active || pending` would also quietly change what `can.leave` means to
     * every other reader of the block.
     *
     * `invited` is deliberately not here. An invitation is not the viewer's
     * request to take back; declining it is the inviter's flow, not this one.
     */
    withdraw: signedIn && access.status === "pending",
    /**
     * Both follow from `effectiveRole`, which implies the content rule: an
     * active role or an inherited parent admin is exactly what
     * `contentRuleAllows` admits. So the panel a client unfolds on
     * `can.moderate` and the 404 the content-scoped routes answer are one
     * decision. (OSO-452 ANDed `contentVisible` in here to hide the panel
     * from a staff non-member; OSO-517 removed the staff arm from the
     * predicates, and the AND became redundant.)
     */
    /**
     * THE GROUP'S OWN RULE, not "is this person a member" — OSO-717. The one
     * capability in this block that a SETTING can change, which is why it
     * cannot be folded into `createPost`: they were equal only while every
     * active member could upload.
     *
     * Computed by the same `canUploadDocument` that `POST
     * /groups/{ref}/documents` enforces, so the button and the answer are one
     * decision (D11).
     */
    uploadDocument: signedIn && canUploadDocument(access),
    /** drizzle/0177: the Inviter button, by the rule the invite routes enforce. */
    invite: signedIn && canInvite(access),
    moderate: signedIn && canModerate(access),
    administer: signedIn && canAdminister(access),
    /** OSO-1375: an admin, and the group sits above the deepest level. */
    createSubGroup: signedIn && canAdminister(access) && access.depth < MAX_GROUP_DEPTH,
    /** OSO-1361 (D13): an admin of the group, or platform staff. Attaching also needs the target's admin. */
    move: signedIn && (canAdminister(access) || access.viewerIsStaff),
  };
}

/**
 * `current_user_membership` on the wire: `{ status, role }`, with the role
 * elevated for a parent-group admin, and a wholly virtual entry when the
 * viewer administers the parent without being a member here. That one says
 * `isInherited` (OSO-1508): it is no membership, and the viewer may still
 * join. `null` for anyone with no relationship at all — including anonymous.
 */
export function currentUserMembership(
  access: GroupAccessRow,
): { status: string; role: MemberRole; isInherited?: true } | null {
  // The suspension itself rides beside this, on `viewerMembership`
  // (`serialize.ts`): it is not a status, see `isSuspended`.
  if (access.status !== null && access.role !== null) {
    const role: MemberRole =
      access.role !== "admin" && access.parentAdmin ? "admin" : access.role;
    return { status: access.status, role };
  }
  if (access.parentAdmin) return { status: "active", role: "admin", isInherited: true };
  return null;
}

/**
 * MEMBERSHIP-LEVEL CAPABILITIES — spec §2.4, ruling O-20a
 *
 * §1.9 mechanism 3: the `can` block on a Membership and the check the route
 * makes before writing must be THE SAME FUNCTION. These are that function.
 *
 * WHO MAY ACT ON A MEMBERSHIP, and it is two rules rather than one:
 *
 *   an ADMIN of the group may act on any membership in it;
 *   a MODERATOR may act only on a PLAIN MEMBER's.
 *
 * The second half is not decoration. §2.4 gives approve / reject / ban / expel
 * to moderators, and ruling O-20a widened `memberships_update` and
 * `memberships_delete` with a moderator arm so those writes actually land
 * (drizzle/0017) — but the arm the migration adds is
 * `role = 'member' AND app_is_group_moderator(group_id)`, tested against the
 * OLD row and the NEW one. So a moderator cannot ban a group's admin or
 * another moderator, and cannot promote anybody. This function says the same
 * thing one layer up, which is what stops the UI offering a button the
 * database will refuse — the exact failure O-20a was called to fix, pointing
 * the other way.
 *
 * PLATFORM STAFF ARE NOT ADMITTED (OSO-517). The membership policies still
 * carry `OR app_is_staff()`, but nothing above the database asks that
 * question any more: a site admin acts on a membership by being an admin of
 * the group, or from `/admin/*`, and a `can` block that said otherwise would
 * be advertising the group-admin panel the reporter asked to lose.
 */
export interface MembershipSubject {
  /** `null` for the VIRTUAL row of an inherited parent admin: nothing to act on. */
  id: number | null;
  userId: number;
  role: MemberRole;
  status: string;
  /**
   * A suspension in force (OSO-1105) — on an active row, or on the `banned`
   * row of somebody who left while suspended (drizzle/0107).
   */
  suspendedUntil: Date | null;
}

/** May the viewer take a MODERATION action on this membership at all? */
export function canActOnMembership(
  access: GroupAccessRow,
  target: MembershipSubject,
): boolean {
  // A virtual row is not a row. There is nothing to approve, ban or re-role.
  if (target.id == null) return false;
  if (canAdminister(access)) return true;
  return canModerate(access) && target.role === "member";
}

/** Approve a PENDING application. */
export function canApprove(
  access: GroupAccessRow,
  target: MembershipSubject,
): boolean {
  return canActOnMembership(access, target) && target.status === "pending";
}

/** Refuse a PENDING application — see the note on `MembershipSchema`. */
export function canReject(
  access: GroupAccessRow,
  target: MembershipSubject,
): boolean {
  return canApprove(access, target);
}

/**
 * Ban, permanently or for a number of days.
 *
 * NOT YOURSELF (422 in the route, `false` here): the legacy handler carried
 * that guard and it is the only thing standing between an admin and a group
 * they have locked themselves out of.
 */
export function canBan(
  access: GroupAccessRow,
  target: MembershipSubject,
  viewerId: number | null,
): boolean {
  if (viewerId != null && target.userId === viewerId) return false;
  return canActOnMembership(access, target);
}

/**
 * SUSPEND — OSO-1105. An ACTIVE PLAIN MEMBER only, and not yourself.
 *
 * Not a moderator or an admin: a suspension that left somebody able to
 * moderate would not be one, and taking the role away silently would be a
 * second decision the admin did not make. The route refuses them with
 * `422 cannotSuspendStaff` so the admin is told to change the role first.
 * Suspending somebody already suspended replaces the period and the reason.
 */
export function canSuspend(
  access: GroupAccessRow,
  target: MembershipSubject,
  viewerId: number | null,
): boolean {
  if (viewerId != null && target.userId === viewerId) return false;
  return (
    canActOnMembership(access, target) &&
    target.status === "active" &&
    target.role === "member"
  );
}

/** End a suspension early — the same people who may impose one. */
export function canLiftSuspension(
  access: GroupAccessRow,
  target: MembershipSubject,
): boolean {
  return canActOnMembership(access, target) && target.suspendedUntil != null;
}

/** Expel — they may apply again. Not yourself, and not twice. */
export function canExpel(
  access: GroupAccessRow,
  target: MembershipSubject,
  viewerId: number | null,
): boolean {
  if (viewerId != null && target.userId === viewerId) return false;
  if (target.status === "expelled") return false;
  return canActOnMembership(access, target);
}

/**
 * Change the role. ADMINS ONLY — the one membership operation §2.4 withholds
 * from moderators, and drizzle/0017's `WITH CHECK` enforces the same.
 *
 * Only an ACTIVE membership has a role worth changing: promoting a banned
 * member would be a promotion that grants nothing.
 *
 * NOR A SUSPENDED ONE (OSO-1105): a moderator cannot be suspended, so
 * promoting somebody who is would be the way round that rule.
 */
export function canChangeRole(
  access: GroupAccessRow,
  target: MembershipSubject,
): boolean {
  if (target.id == null) return false;
  return (
    canAdminister(access) &&
    target.status === "active" &&
    target.suspendedUntil == null
  );
}

/**
 * Read `applicationAnswers` — ADMINS ONLY, and this is a FIX rather than a
 * port (divergence SG1).
 *
 * The plugin served the answers to everyone who could see the group. People
 * write addresses, phone numbers and "I know X from Y" into them. §2.4 moves
 * the pending QUEUE to moderators; the answers stay with the admins, because
 * a queue you can act on and a form somebody filled in about themselves are
 * different disclosures. `serializeMembership` takes this as a required
 * argument so it cannot be answered by accident.
 */
export function canReadApplicationAnswers(access: GroupAccessRow): boolean {
  return canAdminister(access);
}

export interface MembershipCapabilities {
  approve: boolean;
  reject: boolean;
  ban: boolean;
  suspend: boolean;
  liftSuspension: boolean;
  expel: boolean;
  changeRole: boolean;
  readApplicationAnswers: boolean;
}

/** The `can` block on a Membership, from the predicates above and no others. */
export function membershipCapabilities(
  access: GroupAccessRow,
  target: MembershipSubject,
  viewerId: number | null,
): MembershipCapabilities {
  return {
    approve: canApprove(access, target),
    reject: canReject(access, target),
    ban: canBan(access, target, viewerId),
    suspend: canSuspend(access, target, viewerId),
    liftSuspension: canLiftSuspension(access, target),
    expel: canExpel(access, target, viewerId),
    changeRole: canChangeRole(access, target),
    readApplicationAnswers: canReadApplicationAnswers(access),
  };
}
