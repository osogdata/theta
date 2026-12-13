import { z } from "zod";
import { confirmedAdultField, entityId, timestamp } from "./common.ts";
import { GroupSummarySchema, PRIVACY_LEVELS } from "./groups.ts";
import { AvatarSchema, UserSummarySchema } from "./user.ts";
import { t } from "../lib/i18n.ts";
import authMessages from "../messages/auth.ts";

/**
 * OSO-1495 (D9): a parent group an invitation to a members-only sub-group
 * also joins. Named to the holder of the token even when the parent is Skjult,
 * because accepting makes them a member of it: id, slug and name only.
 */
export const InviteChainGroupSchema = z
  .object({
    id: entityId("group"),
    slug: z.string(),
    name: z.string(),
  })
  .meta({ id: "InviteChainGroup" });

const alsoJoins = () =>
  z
    .array(InviteChainGroupSchema)
    .describe(
      "OSO-1495 (D9): the parents accepting ALSO joins, root first: the members-only chain above the group, " +
        "less those the viewer is already in. Empty for a top-level or open group.",
    );

/**
 * Invitations, on the wire — spec §2.5.
 *
 * THE TOKEN IS NEVER IN A PAYLOAD. Not here, not in the list, not in the
 * creation response (A9). `GET /theta/groups/:id/invites` re-derived a LIVE
 * token for every pending invitation and shipped it — so one admin screen
 * handed its reader the credential to accept every outstanding invitation in
 * the group, and any log, proxy or screenshot of that response carried them
 * too. The "copy link" button now asks for one link, for one invitation, at
 * the moment it is clicked: `POST /invites/{id}/link`.
 *
 * TWO RESOURCES, BECAUSE THERE ARE TWO AUDIENCES. `Invite` is what a group's
 * ADMIN sees — the address, who sent it, when. `PublicInvite` is what the
 * HOLDER OF A LINK sees before they have an account, and it names the group
 * and the address the invitation went to and nothing else.
 */

/**
 * An invitation, as its group's admins see it.
 *
 * `user` is the account the address already belongs to, when it belongs to
 * one: that is the difference between an invitation that becomes a signup and
 * one that becomes an accept/decline, and the admin screen labels it.
 */
export const InviteSchema = z
  .object({
    id: entityId("invite"),
    groupId: entityId("group"),
    /**
     * THE ADDRESS, AND IT IS `null` WHENEVER `user` IS NOT.
     *
     * One rule: *an invitation that names an ACCOUNT discloses the account,
     * not the address.* An invitation may now
     * be created from a PERSON (`CreateInviteBody.userId`) rather than from an
     * address, and the picker that mints one offers only people the inviter
     * already shares a group with — which is a scope for *reaching* somebody,
     * not a licence to read their e-mail. Echoing the resolved address back on
     * the admin list would turn every group an admin runs into an address
     * book for everybody they share any group with: invite, read the row,
     * revoke.
     *
     * So the redaction is on `userId != null` and not on "was this created
     * from a userId", deliberately — the same field cannot be a disclosure on
     * one road and a secret on another, and `POST /invites/{id}/link` +
     * `GET /invites/token/{token}` is that other road (`PublicInvite.email`
     * carries the identical rule). An admin who typed the address already has
     * it.
     */
    email: z.string().nullable(),
    /** The existing account this invitation belongs to, or `null`. */
    user: UserSummarySchema.nullable(),
    /** Who sent it. `null` when that account has since been deleted. */
    invitedBy: UserSummarySchema.nullable(),
    createdAt: timestamp(),
    /**
     * When it was last SENT. The resend cooldown is this column and not a
     * counter in Redis — the fact is already in the row, it survives a
     * restart, and it is the same answer on every process.
     */
    lastSentAt: timestamp(),
    /*
     * There is deliberately NO `expiresAt`. Nothing in this system expires an
     * invitation — `invites` has no such column and the token is derived from
     * the row's id — so one is valid until it is accepted, declined or revoked
     * (`DELETE /invites/{id}`). §2.5 used to advertise the field and it shipped
     * `null` forever; the owner's decision (OSO-466) is that invitations never
     * expire, so the field is gone rather than faked. If expiry is ever wanted
     * it is a column, a check at redemption and a decision about the
     * invitations already outstanding — not a date computed here.
     */
  })
  .meta({ id: "Invite" });

export type Invite = z.infer<typeof InviteSchema>;

/**
 * `POST /groups/{ref}/invites`: the invitation, plus the parents accepting it
 * will also join (OSO-1495), so the inviter can be told "<navn> er ikke
 * medlem af <overgruppe> endnu og bliver også medlem ved at takke ja".
 */
export const InviteCreatedSchema = InviteSchema.extend({
  alsoJoins: z.array(InviteChainGroupSchema),
}).meta({ id: "InviteCreated" });

/** Who is inviting: a personal invitation's sender, or an open link's maker. */
export const InviterSchema = z
  .object({ name: z.string(), avatar: AvatarSchema })
  .meta({ id: "Inviter" });

/**
 * What the HOLDER of an invitation link may see, signed in or not.
 *
 * This is the one read in the whole surface that resolves a SECRET group for
 * somebody RLS is correctly hiding it from (A10) — the token is the
 * capability, and it goes through `app_invite_by_token_hash`, the narrowest
 * SECURITY DEFINER function in the service. So the shape is deliberately
 * minimal: the group's name, slug and description, the address it was sent
 * to, and whether that address has an account. No privacy level, no member
 * count, no id of anything they cannot already name.
 */
export const PublicInviteSchema = z
  .object({
    groupName: z.string(),
    groupSlug: z.string(),
    /**
     * What the group says about itself, so the invitee can decide BEFORE
     * accepting (OSO-1233): `Group.descriptionHtml`, the same rendering of
     * its markdown (OSO-1226). `null` when it has written nothing.
     *
     * NOT A WIDER DISCLOSURE THAN `groupSlug`. The slug is the group's random
     * id (OSO-883), and since OSO-932 anybody holding a group's id may open
     * its page and read its shell — description included — at every privacy
     * level, Skjult too (`groupExists`, src/db/visibility.ts). The token
     * already hands its holder that id; this saves them the trip.
     */
    groupDescriptionHtml: z.string().nullable(),
    /**
     * The group's square picture, as `PublicGroupInviteLink.groupCoverImageUrl`,
     * so the invitation's page shows the group the way the open link's does.
     * `null`: no cover, or a spent invitation read back by a member.
     */
    groupCoverImageUrl: z.string().nullable(),
    /** Who sent it. `null` when that account is deleted, or on a spent invitation. */
    inviter: InviterSchema.nullable(),
    /**
     * The address the invitation was sent to — `null` when it names an
     * ACCOUNT, exactly as `Invite.email` is. This is the OTHER road to the
     * same disclosure: an admin can mint the link (`POST /invites/{id}/link`)
     * and read it here. The signup flow is the only reader that needs the
     * address and it is only ever reached by an invitation that names no
     * account, so `isExistingUser` is the field to branch on.
     */
    email: z.string().nullable(),
    /** True when that address already has an account — decides the next screen. */
    isExistingUser: z.boolean(),
    createdAt: timestamp(),
    /** Set by `POST /invites/token/{token}/decline`, and never otherwise. */
    declinedAt: timestamp().nullable(),
    /**
     * True ONLY for a SPENT invitation read by a signed-in, active member of
     * its group (OSO-1211): following your own used link again says "you are
     * already in" instead of `410`. Everybody else still gets the `410` that
     * names nothing. Always false on a live invitation.
     */
    alreadyMember: z.boolean(),
    alsoJoins: alsoJoins(),
  })
  .meta({ id: "PublicInvite" });

/**
 * `POST /invites/token/{token}/accept` answers with the GROUP the accepter has
 * just joined, so the client routes straight into it instead of guessing the
 * URL and then discovering it cannot read the group yet.
 */
export const InviteAcceptedSchema = z
  .object({
    group: GroupSummarySchema,
    /** OSO-1495 (D9): the parents this accept also joined, root first. Empty when none. */
    alsoJoined: z.array(InviteChainGroupSchema),
  })
  .meta({ id: "InviteAccepted" });

/**
 * `POST /invites/{id}/link` — the shareable URL, minted on demand.
 *
 * SPEC §2.5 CALLS THIS "once, audited" AND IT IS NEITHER, HONESTLY STATED:
 * the token is `<kid>.HMAC(invite-token key, id)` (A9, src/crypto/keys.ts), so it is
 * DERIVED from the row and can be re-derived any number of times — there is no
 * "once" to enforce without storing a spent flag, and there is no audit table
 * anywhere in this schema to write an access record to. What the operation
 * really buys, and the reason it exists as a POST rather than a field on the
 * list, is that the credential leaves the server exactly when an admin asks
 * for it, one invitation at a time, instead of riding on every read of the
 * invitation list (A9).
 */
export const InviteLinkSchema = z
  .object({
    url: z.string(),
  })
  .meta({ id: "InviteLink" });

/**
 * `POST /groups/{ref}/invites` — invite ONE person, by ADDRESS or by ACCOUNT.
 *
 * EXACTLY ONE OF `email` AND `userId`, and the "exactly one" is checked in the
 * HANDLER rather than by a schema refinement, so the refusal is a `422` with a
 * Danish sentence from the closed problem vocabulary instead of a body-parse
 * error nobody can render (§1.1).
 *
 * `userId` IS NOT A WIDER DOOR THAN `email`. The address arm has always been
 * able to name anybody — you either know somebody's address or you do not —
 * and the account arm is narrower than that: the handler resolves it only if
 * the inviter already shares an active group with them, which is the same
 * `sharesGroup` fact `GET /users?messageableBy=me` (the picker behind it)
 * filters on. What it buys is that a group admin no longer has to know a
 * member's e-mail address to invite them into a second group — and, because
 * `Invite.email` is redacted for an invitation that names an account, does not
 * learn it by asking.
 *
 * `Idempotency-Key` is REQUIRED (D13 names invitations): a retried form
 * submission must not send the invitee two emails, and the second call returns
 * the first invitation rather than a `422 already invited`.
 */
export const CreateInviteBodySchema = z
  .strictObject({
    email: z
      .string()
      .trim()
      .toLowerCase()
      .max(255)
      .refine((v) => /^[^@\s]+@[^@\s.]+\.[^@\s]+$/.test(v), {
        error: () => t(authMessages).invalidEmail,
      })
      .optional(),
    /**
     * A person the inviter shares an active group with (O-21a: people are
     * addressed by id — there is no handle to route on). Anybody else is a
     * `404`, the same one a user id that names nobody gets, so the parameter
     * is not a probe of the user id space.
     */
    userId: entityId("user").optional(),
  })
  .meta({ id: "CreateInviteBody" });

/* The open invitation link — OSO-409. */

/**
 * The group's live open link, as its ADMINS see it.
 *
 * NO URL AND NO TOKEN. The admin screen DOES show the URL — an admin cannot
 * decide whether to post a link they are not allowed to look at — but it comes
 * from `POST /invite-links/{id}/link`, one request for one link, and never
 * from this document. This is the read that a list would page
 * through, that a proxy may cache and that every log of a `GET` records; the
 * token is not spent by being used, so a copy of it in any of those is a
 * standing door into the group until somebody deletes the link.
 *
 * `joinCount` is the half of OSO-409 that asks to see whether one link brought
 * in a hundred people. It counts `group_invite_link_joins`, which outlives the
 * memberships it created: somebody who joined through the link and left later
 * is still somebody the link brought in.
 */
export const GroupInviteLinkSchema = z
  .object({
    id: entityId("groupInviteLink"),
    groupId: entityId("group"),
    /** Who created it. `null` when that account has since been deleted. */
    createdBy: UserSummarySchema.nullable(),
    createdAt: timestamp(),
    joinCount: z.number().int().nonnegative(),
    /**
     * OSO-1495 (D9): the parents the link also opens for somebody outside
     * them: the whole members-only chain above the group. For the admin's
     * "Linket giver også adgang til …".
     */
    alsoJoins: z.array(InviteChainGroupSchema),
  })
  .meta({ id: "GroupInviteLink" });

export type GroupInviteLink = z.infer<typeof GroupInviteLinkSchema>;

/**
 * Who invited you: a name and a face, and NOTHING ELSE — not even the id, so a
 * stranger holding the link cannot get from it to a profile, a group roster or
 * anything else about the person (spec §3.4).
 */
/**
 * What the HOLDER of an open link may see, signed in or not.
 *
 * The group's card, and who is inviting: enough to draw the link's preview
 * where it is pasted (OSO-1556). It resolves for a caller RLS is correctly
 * hiding the group from (A10), through the token-keyed definers
 * (`app_group_invite_link_by_token_hash`, drizzle/0151).
 *
 * THE PRIVACY LEVEL AND THE PICTURE WERE WITHHELD until OSO-1556, on the
 * grounds that the holder may be a stranger and the group Skjult. The product
 * owner reversed that on 2026-11-18: holding the link is one tap from being a
 * member who sees everything, so withholding the card protects nothing.
 *
 * A REVOKED LINK IS A `404` AND NOT A FIELD ON THIS SHAPE. There is no
 * `revokedAt` here to render "this link was withdrawn" from, deliberately: the
 * holder of a revoked link is a stranger again, and telling a stranger that a
 * group by this name exists and recently had an open link is the disclosure
 * revoking was meant to stop.
 */
export const PublicGroupInviteLinkSchema = z
  .object({
    groupName: z.string(),
    groupSlug: z.string(),
    /** OSO-1556: the id the clients derive the group's tile colour from. */
    groupId: entityId("group"),
    groupPrivacyLevel: z.enum(PRIVACY_LEVELS),
    /** The cover's square (OSO-1429), as `RecommendedGroup.coverImageUrl`. `null`: no cover. */
    groupCoverImageUrl: z.string().nullable(),
    /** As `PublicInvite.groupDescriptionHtml` (OSO-1233), and on the same grounds. */
    groupDescriptionHtml: z.string().nullable(),
    /** Who made the link. `null` when that account has since been deleted. */
    inviter: InviterSchema.nullable(),
    alsoJoins: alsoJoins(),
    /**
     * DEPRECATED, ALWAYS `null` since OSO-1495: joining through the link now
     * joins the parents too (`alsoJoins`). Kept so a client from before reads
     * "nothing required" rather than a missing field.
     *
     * Was OSO-1452 (D9): the link leads into a members-only sub-group and the
     * viewer (or anonymous) is not a member of its parent, so joining through
     * it is refused until they are.
     */
    parentRequired: z
      .object({
        /**
         * The NEAREST ancestor the viewer may open and join: the direct
         * parent, or (when that is itself members-only and the viewer is
         * outside it) the first one up that is open to them. `GET
         * /groups/{group.slug}` answers 200 for it.
         */
        group: GroupSummarySchema,
        /** How many members-only levels between the target and `group` were skipped (and are not named). 0: `group` is the direct parent. */
        hiddenLevels: z.number().int().nonnegative(),
      })
      .meta({ id: "InviteParentRequired" })
      .nullable(),
  })
  .meta({ id: "PublicGroupInviteLink" });

/**
 * `POST /invite-links/token/{token}/registrations` — sign up through an open
 * link.
 *
 * Why this is not `POST /registrations` with another token field: that route's
 * entire shape is an argument about ONE address: it refuses any token not
 * issued to the address being registered, and it is allowed to answer `409`
 * "this address already has an account" precisely because reaching that branch
 * requires possessing a token minted for that address (see its file header).
 * An OPEN link is held by anyone, so that same 409 would become an oracle for
 * testing whether any address you like has a Theta account — and the account
 * it creates is not proven by anybody, so it cannot be signed straight in.
 *
 * Two different security models, two routes. This one answers `202` with NO
 * BODY for a new address and for one that already has an account, and mails
 * the difference: an activation link, or a "you already have an account, here
 * is the group" link. Nothing in the response distinguishes them.
 */
export const GroupInviteLinkRegistrationBodySchema = z
  .strictObject({
    email: z
      .string()
      .trim()
      .toLowerCase()
      .max(320)
      .refine((v) => /^[^@\s]+@[^@\s.]+\.[^@\s]+$/.test(v), {
        error: () => t(authMessages).invalidEmail,
      }),
    /**
     * NO PASSWORD ON THIS FORM, and that is the security property rather than
     * a simplification.
     *
     * Whoever fills this in holds a link anybody may hold, and the address
     * they type is not proved to be theirs. A password accepted here would be
     * a credential chosen by the submitter for an account bound to somebody
     * else's address — so a stranger could pre-set the password on your
     * account, let Theta mail you a genuine "activate your account" link, and
     * own the account the moment you clicked it. (The classic pre-hijack; it
     * also lets them squat an address the owner then cannot register.)
     *
     * The credential is set at activation instead, by whoever opens the mail.
     * See `ActivationBody.password`.
     */
    /**
     * TWO FIELDS, the same as `RegistrationBody` (OSO-430) — and for the same
     * reason it stopped being one string with a "must be two words"
     * refinement: a double first name like *Anne Kathrine* can only satisfy
     * that by lying about where its boundary is. What is stored is two halves,
     * so what is asked for is two halves.
     */
    firstName: z.string().trim().min(1, { error: () => t(authMessages).enterFirstName }).max(255),
    lastName: z.string().trim().min(1, { error: () => t(authMessages).enterLastName }).max(255),
    confirmedAdult: confirmedAdultField(),
  })
  .meta({ id: "GroupInviteLinkRegistrationBody" });

/* Personal invitation links — OSO-454. */

/**
 * A group a personal link recommends, as anybody holding the link may see it:
 * the public-facing fields of the shell, which since OSO-932 every live group
 * shows a stranger with its link — name, cover, and whether it is open (so the
 * button can say Bliv medlem or Ansøg). Nothing about its members or content.
 */
export const RecommendedGroupSchema = z
  .object({
    id: entityId("group"),
    /** The id as a string, as on `GroupSummary` — routes and `/groups/{ref}` take it. */
    slug: z.string(),
    name: z.string(),
    privacyLevel: z.enum(PRIVACY_LEVELS),
    coverImageUrl: z.string().nullable(),
  })
  .meta({ id: "RecommendedGroup" });

/**
 * One of the reader's OWN personal links (`GET /me/invite-links`). No URL and
 * no token, for the reason `GroupInviteLink` gives: the share URL is asked for,
 * one link at a time (`POST /me/invite-links/{id}/link`).
 *
 * `groups` is what the link recommends NOW — a group since deleted, or one the
 * creator has left, has dropped out, exactly as it has for a newcomer reading
 * the link. `signupCount` counts ACTIVATED accounts, not submitted forms.
 */
export const PersonalInviteLinkSchema = z
  .object({
    id: entityId("personalInviteLink"),
    label: z.string().nullable(),
    /** What the person opening the link reads; null for none. */
    message: z.string().nullable(),
    groups: z.array(GroupSummarySchema),
    signupCount: z.number().int().nonnegative(),
    /** Whether somebody joining through this link tells the creator (OSO-1271). */
    notifySignups: z.boolean(),
    createdAt: timestamp(),
  })
  .meta({ id: "PersonalInviteLink" });

/** A bound on the input, not a product rule: more than a newcomer's one screen can show. */
export const MAX_RECOMMENDED_GROUPS = 20;

/** A few lines above the groups, not a letter. */
export const MAX_INVITE_MESSAGE = 500;
const InviteMessageSchema = z.string().trim().max(MAX_INVITE_MESSAGE);

export const CreatePersonalInviteLinkBodySchema = z
  .strictObject({
    /**
     * Zero or more groups the creator is an ACTIVE member of, Skjult ones
     * included (spec §3.2). Changeable later with PATCH. A group they are not in
     * is a `422` naming the field — the same answer for a group that does not
     * exist, so this is not a probe of which groups do.
     */
    groupIds: z.array(entityId("group")).max(MAX_RECOMMENDED_GROUPS).default([]),
    /** The creator's own note, shown to nobody else. */
    label: z.string().trim().max(80).optional(),
    /** Shown to whoever opens the link. Blank is none. */
    message: InviteMessageSchema.optional(),
    /** On unless the creator says otherwise; switchable later with PATCH. */
    notifySignups: z.boolean().default(true),
  })
  .meta({ id: "CreatePersonalInviteLinkBody" });

/**
 * What can change about a link (2026-12-04: everything but the token). A field
 * left out stays as it is; a blank `label` or `message` removes it.
 */
export const UpdatePersonalInviteLinkBodySchema = z
  .strictObject({
    label: z.string().trim().max(80).optional(),
    message: InviteMessageSchema.optional(),
    groupIds: z.array(entityId("group")).max(MAX_RECOMMENDED_GROUPS).optional(),
    notifySignups: z.boolean().optional(),
  })
  .meta({ id: "UpdatePersonalInviteLinkBody" });

/**
 * What the HOLDER of a personal link sees, signed in or not: who invited them
 * and the groups they recommend. A
 * deactivated link — or one whose creator may no longer invite — is a `404`
 * and not a field here, as for the group link.
 */
export const PublicPersonalInviteLinkSchema = z
  .object({
    inviter: InviterSchema,
    /** The creator's personal message to whoever opens the link; null for none. */
    message: z.string().nullable(),
    groups: z.array(RecommendedGroupSchema),
    /**
     * Kontakter (OSO-2339, D4): what a SIGNED-IN opener is offered. `none`:
     * "{navn} vil gerne være din kontakt", Accepter/Afvis
     * (`POST /personal-invite-links/token/{token}/contact`); `contact`:
     * already; `own`: their own link. `null`: no offer, for an anonymous
     * opener and when either of the two has blocked the other. Optional on
     * the wire for clients built before it.
     */
    contactState: z.enum(["none", "contact", "own"]).nullable().optional(),
  })
  .meta({ id: "PublicPersonalInviteLink" });

/**
 * The welcome screen's content (OSO-974, `GET /me/welcome`): who invited the
 * reader and what their link recommends, the same two things the link's own
 * page showed them — or nothing, for an account that did not come through a
 * personal link.
 */
export const WelcomeSchema = z
  .object({
    inviter: InviterSchema.nullable(),
    groups: z.array(RecommendedGroupSchema),
  })
  .meta({ id: "Welcome" });

/* A group conversation's invite link — OSO-1713. */

/**
 * A GROUP CONVERSATION'S INVITE LINK, as its participants see it (OSO-1713).
 * No URL and no token, for the reason `GroupInviteLink` has none: `POST
 * /conversations/{id}/invite-link/link` mints it. `joinCount` is the people
 * the link has seated.
 */
export const ConversationInviteLinkSchema = z
  .object({
    id: entityId("conversationInviteLink"),
    conversationId: entityId("conversation"),
    /** Who made it, and whose standing it carries: it stops when they leave. */
    createdBy: UserSummarySchema.nullable(),
    createdAt: timestamp(),
    joinCount: z.number().int().nonnegative(),
  })
  .meta({ id: "ConversationInviteLink" });

export const CreateConversationInviteLinkBodySchema = z
  .strictObject({
    /**
     * "Lav nyt link": revoke the link there is and make a new one, in one
     * step. Without it the live link is answered as it is.
     */
    replace: z.boolean().optional(),
  })
  .meta({ id: "CreateConversationInviteLink" });

/**
 * WHAT THE HOLDER OF A CONVERSATION'S LINK MAY SEE, signed in or not: the
 * chat's name, who invites, and how many are in it. NO MESSAGES, NO
 * PARTICIPANT NAMES AND NO FACES but the inviter's. A dead link is `404`,
 * whatever made it dead.
 */
export const PublicConversationInviteLinkSchema = z
  .object({
    /** `null`: nobody has named it. A client says "en gruppesamtale". */
    conversationName: z.string().nullable(),
    /** Who made the link. */
    inviter: InviterSchema.nullable(),
    participantCount: z.number().int().nonnegative(),
    /**
     * The viewer already holds a seat: the client goes straight to
     * `conversationId` instead of offering to join. `null` for everybody
     * else, who are not told which conversation this is.
     */
    alreadyParticipant: z.boolean(),
    conversationId: entityId("conversation").nullable(),
  })
  .meta({ id: "PublicConversationInviteLink" });

/** `POST /conversation-invite-links/token/{token}/join`: where to go. */
export const ConversationInviteJoinedSchema = z
  .object({ conversationId: entityId("conversation") })
  .meta({ id: "ConversationInviteJoined" });
