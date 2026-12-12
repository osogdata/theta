import { z } from "zod";
import { InviteChainGroupSchema } from "./invites.ts";
import { entityId, timestamp } from "./common.ts";
import { UserSummarySchema } from "./user.ts";
import { GroupSummarySchema } from "./groups.ts";

/**
 * Memberships, on the wire — spec §2.4.
 *
 * A membership is the relationship between one person and one group, and it is
 * the resource EVERY §2.4 operation answers with: joining returns one,
 * approving returns one, banning returns one. That is the reshape — the legacy
 * routes answered `{success: true}` for three of them, so a screen that had
 * just banned somebody had to refetch the list to find out what it had done.
 *
 * The one place it is not available is `reject`, and that is settled here.
 * §2.4 says `POST …/reject {reason?} → Membership`, the legacy handler DELETES
 * the row, and `membership_status` has no `rejected` label to write instead.
 * A deleted row is not a returnable resource, and inventing an enum label is a
 * migration that changes what every existing reader of that column must
 * handle. So a rejection writes `status = 'expelled'` with the reason in
 * `banReason`:
 *
 *   - it returns a real Membership, which is what §2.4 asks for;
 *   - it keeps the audit trail the delete threw away (who was refused, and
 *     why), which is the thing an admin screen most often wants next;
 *   - `expelled` ALREADY MEANS "not a member, may apply again" — that is the
 *     join path's own behaviour (§2.4 #35) and exactly what a rejected
 *     applicant's state is. The legacy delete produced the same reachable
 *     state by a different route.
 *
 * The divergence from the legacy delete is deliberate.
 */

export const MEMBER_STATUSES = [
  "active",
  "pending",
  "invited",
  "banned",
  "expelled",
] as const;

export const MEMBER_ROLES = ["member", "moderator", "admin"] as const;

/**
 * D11 — what the VIEWER may do to THIS membership, computed by the same
 * predicates the routes enforce (`src/modules/groups/access.ts`).
 *
 * Every one of them is false for a row the viewer may only look at, and every
 * one of them is true only where the operation actually succeeds — including
 * at the DATABASE level, which is what ruling O-20a's migration is for. Before
 * drizzle/0017 `can.ban` on a moderator's screen was a button whose write the
 * RLS policy silently refused.
 */
export const MembershipCapabilitiesSchema = z
  .object({
    /** Approve a pending application. Moderators and up (§2.4). */
    approve: z.boolean(),
    /** Refuse a pending application. Moderators and up. */
    reject: z.boolean(),
    ban: z.boolean(),
    /**
     * OSO-1105: suspend — an active plain member only. `ban` with `untilDays`
     * is the same write; this says whether it will be accepted.
     */
    suspend: z.boolean(),
    /** End a suspension early: `DELETE …/members/{userId}/suspension`. */
    liftSuspension: z.boolean(),
    expel: z.boolean(),
    /** Change the member's role. ADMINS ONLY — the one §2.4 withholds. */
    changeRole: z.boolean(),
    /** Read `applicationAnswers`. Admins only (divergence SG1). */
    readApplicationAnswers: z.boolean(),
  })
  .meta({ id: "MembershipCapabilities" });

export const MembershipSchema = z
  .object({
    /**
     * The membership row's own id. `null` for an INHERITED admin: an active
     * admin of the parent group administers this one without holding a
     * membership here at all, and `?includeInherited=true` shows them so the
     * relationship is legible. There is no row to approve, ban or re-role,
     * which is exactly what the null says.
     */
    id: entityId("membership").nullable(),
    groupId: entityId("group"),
    user: UserSummarySchema,
    role: z.enum(MEMBER_ROLES),
    status: z.enum(MEMBER_STATUSES),
    /** True for an ancestor group's admin with no row of their own. */
    isInherited: z.boolean(),
    /**
     * OSO-1452 (D6): for an `isInherited` row, the NEAREST ancestor this
     * person actively administers, when it is listed to the viewer (so the
     * chip can name it). `null` for a direct row, and for an ancestor the
     * viewer may not list.
     */
    inheritedFrom: GroupSummarySchema.nullable(),
    /** `null` until the membership becomes active. */
    joinedAt: timestamp().nullable(),
    /** When the row was created — the moment an application was made. */
    createdAt: timestamp(),
    /**
     * The applicant's answers, keyed by the question.
     *
     * `null` FOR EVERYONE WHO IS NOT AN ADMIN, and that is a fix rather than a
     * port: the plugin served `application_answers` to anybody who could see
     * the group (divergence SG1, a live PII leak — people write addresses and
     * phone numbers into these). §2.4 moves the pending QUEUE to moderators;
     * the ANSWERS stay with the admins, because a queue you can act on and a
     * form somebody filled in about themselves are different disclosures.
     */
    applicationAnswers: z.record(z.string(), z.string()).nullable(),
    /** Why they were banned, expelled or rejected. Moderators and up. */
    banReason: z.string().nullable(),
    /** When a temporary ban lapses. `null` = permanent, or not banned. */
    bannedUntil: timestamp().nullable(),
    /**
     * OSO-1105: when the member's suspension ends. A suspended member is still
     * `active` — they read and are listed, they do not post, comment or react.
     * `null` when not suspended, and for everybody but moderators and the
     * member themselves.
     */
    suspendedUntil: timestamp().nullable(),
    /** Why they were suspended. Same audience as `suspendedUntil`. */
    suspensionReason: z.string().nullable(),
    /** Their own switch: "email me when something is flagged here." */
    notifyOnFlags: z.boolean(),
    /** The viewer's own favourite flag, on the viewer's own membership. */
    isFavourite: z.boolean(),
    /**
     * OSO-785: the event whose open sign-up made this request ("via tilmelding
     * til …"), to those who may read the application answers. `null` for any
     * other join, or an event the viewer may not open.
     */
    viaEvent: z.object({ id: entityId("event"), title: z.string() }).nullable(),
    /**
     * OSO-1495 (D9): the members-only sub-group whose invitation brought this
     * person into the group, and who sent it ("Kom ind via … (inviteret af
     * …)"), to those who may read the application answers. `null` for any
     * other join, or a sub-group the viewer may not open.
     */
    joinedVia: z
      .object({
        group: InviteChainGroupSchema,
        invitedBy: z.object({ id: entityId("user"), name: z.string().nullable() }).nullable(),
      })
      .nullable(),
    can: MembershipCapabilitiesSchema,
  })
  .meta({ id: "Membership" });

export type Membership = z.infer<typeof MembershipSchema>;

/**
 * `PUT /groups/{ref}/membership` — join, or apply.
 *
 * D10(b): the viewer's membership is a SINGLETON at a fixed address, so it is
 * a PUT and needs no `Idempotency-Key` (D13's list does not include it and
 * could not: the second identical call has nothing to duplicate).
 *
 * Every question the group asks must be answered — all of them, non-empty —
 * or the whole application is `422 validationFailed` with a field per missing
 * answer. The legacy route refused with one sentence and no field list.
 */
export const JoinGroupBodySchema = z
  .strictObject({
    applicationAnswers: z.record(z.string(), z.string()).optional(),
  })
  .meta({ id: "JoinGroupBody" });

/**
 * `PATCH /groups/{ref}/membership` — the viewer's OWN preferences.
 *
 * Three legacy verbs collapse here (§2.14): `PUT …/favourite` (a toggle with
 * no body), `GET …/moderation/notify` and `PUT …/moderation/notify`. The
 * toggle becomes an ABSOLUTE value, which is the reshape: two tabs toggling a
 * favourite twice used to leave it in whichever state the race decided.
 *
 * `notifyOnFlags` additionally requires `can.moderate` — it is the moderation
 * mailbox, and a plain member has nothing to be notified about.
 *
 * `hasVisited` IS THE UNREAD BADGE'S RESET, and it is here because §1.6 leaves
 * it nowhere else. `GET /theta/groups/by-slug/:slug` stamped `last_visited_at`
 * on the way past; no GET in this surface has a side effect, so `unreadCount`
 * would otherwise be a number that ships on every group read and that nothing
 * can ever clear. `true` stamps "now"; `false` is refused rather than
 * un-visiting, because "I have not seen this after all" is not a state the
 * badge has.
 *
 * `welcomeDismissed` is the same shape for the same reason (OSO-347): the
 * group's welcome greeting is closed once, by the member, and there is no
 * un-closing it — so `false` would be a value with no meaning. It turns
 * `Group.viewerMembership.showWelcome` false and nothing turns it back on.
 */
export const UpdateMembershipBodySchema = z
  .strictObject({
    isFavourite: z.boolean().optional(),
    /** Take the group out of the member's home feed, or put it back. */
    hiddenFromFeed: z.boolean().optional(),
    notifyOnFlags: z.boolean().optional(),
    hasVisited: z.literal(true).optional(),
    welcomeDismissed: z.literal(true).optional(),
  })
  .meta({ id: "UpdateMembershipBody" });

/**
 * `PUT /me/group-order` — the viewer's side-menu order, top first, as the WHOLE
 * list rather than one move at a time: a move is "put it between these two",
 * and two tabs each sending one would interleave into an order nobody chose.
 * The list is the order; the last save wins, whole.
 *
 * Each id at most once, and bounded — a member of more groups than this has
 * more than a menu can show.
 */
export const GroupOrderBodySchema = z
  .strictObject({
    groupIds: z
      .array(entityId("group"))
      .max(1000)
      .refine((ids) => new Set(ids).size === ids.length, {
        message: "Each group may appear once.",
      }),
  })
  .meta({ id: "GroupOrderBody" });

/**
 * `POST /groups/{ref}/members/{userId}/ban` — THE MERGE (§4, settles SQ 15).
 *
 * `POST …/ban` and `POST …/temp_ban` were two legacy routes calling ONE
 * implementation (`banMember`), differing only in whether the duration was
 * required. One operation, one optional duration: absent means permanent.
 *
 * `untilDays`, not `days`: the field says what the number means. The ceiling
 * is a year, as it was.
 */
export const BanMemberBodySchema = z
  .strictObject({
    reason: z.string().trim().min(1).max(500),
    untilDays: z.number().int().min(1).max(365).nullable().optional(),
  })
  .meta({ id: "BanMemberBody" });

/** `POST …/expel` — they may apply again. §2.4 makes the reason required. */
export const ExpelMemberBodySchema = z
  .strictObject({
    reason: z.string().trim().min(1).max(500),
  })
  .meta({ id: "ExpelMemberBody" });

/** `POST …/reject` — the reason is optional and is stored as the ban reason. */
export const RejectMemberBodySchema = z
  .strictObject({
    reason: z.string().trim().min(1).max(500).nullable().optional(),
  })
  .meta({ id: "RejectMemberBody" });

/**
 * `PATCH /groups/{ref}/members/{userId}` — the role, and nothing else.
 *
 * A named POST (`…/role`) becomes a PATCH on the membership (spec row 36). It
 * is the ONE membership operation §2.4 does not give to a moderator, and
 * drizzle/0017's policy arm agrees: a moderator's write must leave the row a
 * plain member's, so the database refuses a promotion even if a handler ever
 * forgot to.
 */
export const UpdateMemberBodySchema = z
  .strictObject({
    role: z.enum(MEMBER_ROLES),
  })
  .meta({ id: "UpdateMemberBody" });

/**
 * `GET /groups/{ref}/audience-preview` (OSO-1452, D5): who an `open` ->
 * `members_only` switch would remove, as a dry run of the real write.
 */
export const AudiencePreviewSchema = z
  .object({
    /** The group's own rows of people who are not members of the parent. At most 100; `removedCount` is exact. */
    removed: z.array(
      z.object({
        user: UserSummarySchema,
        status: z.enum(["active", "pending", "invited"]),
      }),
    ),
    removedCount: z.number().int().nonnegative(),
    /** Rows the cascade also takes in the group's members-only sub-groups (D8). A count, not names. */
    descendantRemovedCount: z.number().int().nonnegative(),
    /**
     * Open email invitations to the group that the switch withdraws because
     * the invitee is not a member of the parent, an address with no account
     * included (they could not sign up through it afterwards). Somebody
     * already in `removed` (any status) is not counted again.
     */
    withdrawnInviteCount: z.number().int().nonnegative(),
    /**
     * The acting admin is among the removed: they are not a member of the
     * parent. The switch is then refused (`403 parentMembershipRequired`),
     * so a client shows why and offers no confirm button.
     */
    actorRemoved: z.boolean(),
  })
  .meta({ id: "AudiencePreview" });

export type AudiencePreview = z.infer<typeof AudiencePreviewSchema>;
