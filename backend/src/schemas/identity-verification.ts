import { z } from "zod";
import { entityId, timestamp } from "./common.ts";
import { GroupSummarySchema } from "./groups.ts";
import { VerifiedNameSchema } from "./verified-names.ts";
import { VERIFICATION_REQUEST_TAGS } from "../modules/verification/tags.ts";

export { MeVerificationSchema, VerificationPolicySchema } from "./verification-policy.ts";

/**
 * MANDATORY VERIFICATION (OSO-1577): the rule, a person's own standing under
 * it, the meeting request, and what was kept for them meanwhile.
 */

const requiredFrom = () => z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();

export const VerificationRequestSchema = z
  .object({
    id: entityId("verificationRequest"),
    reason: z.string(),
    createdAt: timestamp(),
  })
  .meta({ id: "VerificationRequest" });

export const CreateVerificationRequestBodySchema = z
  .strictObject({
    /** Why MitID is not an option, in the person's own words. */
    reason: z.string().trim().min(1).max(1000),
    /**
     * The consent, and it must be given: Theta sees the CPR number in the
     * meeting and stores only a one-way code of it.
     */
    consent: z.literal(true),
  })
  .meta({ id: "CreateVerificationRequestBody" });

export const HeldJoinSchema = z
  .object({
    group: GroupSummarySchema,
    createdAt: timestamp(),
  })
  .meta({ id: "HeldJoin" });

/**
 * A kept join of a GROUP CONVERSATION, through its invite link (OSO-1713).
 * `name` is `null` for a conversation nobody has named ("en gruppesamtale").
 */
const HeldConversationSchema = z.object({
  id: entityId("conversation"),
  name: z.string().nullable(),
});

/** What being verified set in motion: the joins and the launch-page groups that were kept. */
export const VerificationCompletedSchema = z
  .object({
    joins: z.array(
      z.object({
        group: GroupSummarySchema,
        /** `pending`: the group approves its members, and the request has now been sent. */
        status: z.enum(["active", "pending"]),
      }),
    ),
    createdGroups: z.array(GroupSummarySchema),
    /**
     * OSO-1713: the group conversations a kept invite link seated them in. A
     * client goes into the chat, as it goes into a group.
     */
    conversationJoins: z.array(z.object({ conversation: HeldConversationSchema })),
  })
  .meta({ id: "VerificationCompleted" });

/** `GET /me/verification`: everything the verification sheet shows. */
export const MyIdentityVerificationSchema = z
  .object({
    isVerified: z.boolean(),
    method: z.enum(["mitid", "theta"]).nullable(),
    requiredFrom: requiredFrom(),
    enforced: z.boolean(),
    mitIdVerifiedAt: timestamp().nullable(),
    thetaVerifiedAt: timestamp().nullable(),
    /** The person's open request for the meeting, if any. */
    request: VerificationRequestSchema.nullable(),
    /** "Du bliver medlem, når du er verificeret." */
    heldJoins: z.array(HeldJoinSchema),
    /** OSO-1713: "Du kommer med i samtalen, når du er verificeret." */
    heldConversationJoins: z.array(
      z.object({ conversation: HeldConversationSchema, createdAt: timestamp() }),
    ),
    /** The launch page's groups that are made once the person is verified. */
    heldGroupCreations: z.array(
      z.object({
        /** For `DELETE /me/held-group-creations/{id}`. */
        id: entityId("heldGroupCreation"),
        groupName: z.string(),
      }),
    ),
  })
  .meta({ id: "MyIdentityVerification" });

// The admin's side

const AdminPersonSchema = z.object({
  id: entityId("user"),
  name: z.string(),
  email: z.string(),
});

/**
 * What stands in the way of MitID: `unwilling` would rather not use it,
 * `technical` cannot get it to work, `foreign` lives abroad or is not Danish,
 * `faroese` is on the Faroe Islands, `other` is the rest.
 */
export const VerificationRequestTagSchema = z
  .enum(VERIFICATION_REQUEST_TAGS)
  .meta({ id: "VerificationRequestTag" });

export const SetVerificationRequestTagBodySchema = z
  .strictObject({ tag: VerificationRequestTagSchema.nullable() })
  .meta({ id: "SetVerificationRequestTagBody" });

/** A mail's subject and prose. Plain text: the template escapes it, and a blank line starts a paragraph. */
const replyText = {
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(10_000),
};

/** A reply to a request, and a standard reply's new text. */
export const VerificationReplyBodySchema = z.strictObject(replyText).meta({ id: "VerificationReplyBody" });

export const VerificationReplyTemplateSchema = z
  .object({ tag: VerificationRequestTagSchema, subject: z.string(), body: z.string() })
  .meta({ id: "VerificationReplyTemplate" });

export const AdminVerificationRequestSchema = z
  .object({
    id: entityId("verificationRequest"),
    user: AdminPersonSchema,
    reason: z.string(),
    consentAt: timestamp(),
    createdAt: timestamp(),
    /** Null until an admin has sorted it. */
    tag: VerificationRequestTagSchema.nullable(),
    /** What has been sent to them, oldest first. `sentAt` means queued, not delivered. */
    replies: z.array(
      z.object({
        id: z.number().int(),
        subject: z.string(),
        body: z.string(),
        sentAt: timestamp(),
        repliedBy: z.object({ id: entityId("user"), name: z.string() }).nullable(),
      }),
    ),
  })
  .meta({ id: "AdminVerificationRequest" });

export const AdminVerificationStatusSchema = z
  .object({
    requiredFrom: requiredFrom(),
    enforced: z.boolean(),
    /** `THETA_VERIFICATION_CPR_HMAC_SECRET` is set: a grant may carry a CPR number. */
    cprConfigured: z.boolean(),
    /** People the rule binds (or will): live, activated, not verified. */
    unverifiedCount: z.number().int().nonnegative(),
    /**
     * How many people the announcement would be mailed to if sent NOW: the
     * job's own recipient selection, counted. What the confirm step quotes.
     */
    announcementRecipientCount: z.number().int().nonnegative(),
    /** The announcement mail for the CURRENT `requiredFrom`, once sent. */
    announcement: z
      .object({
        requiredFrom: z.string(),
        sentAt: timestamp(),
        recipientCount: z.number().int().nonnegative(),
      })
      .nullable(),
  })
  .meta({ id: "AdminVerificationStatus" });

export const GrantThetaVerificationBodySchema = z
  .strictObject({
    /**
     * The CPR number as read off the photo ID, with or without the dash.
     * Hashed at once and never stored or logged. Deliberately not
     * pattern-checked here: a schema refusal would echo the value.
     */
    cpr: z.string().max(32).optional(),
    /**
     * Required when there is no CPR number; always kept with the grant. Stored
     * as written, so a note that contains something shaped like a CPR number
     * is refused (`422`): the number goes in `cpr`, where it is hashed.
     */
    note: z.string().trim().max(1000).optional(),
    /**
     * The admin has seen proof that the person is 18 or older. Required when
     * the age cannot be read from `cpr` (no CPR number, or a replacement
     * number whose digits hold no date); with a CPR that holds one, the age
     * is read from it and an under-18 is refused whatever this says.
     */
    confirmedAdult: z.boolean().optional(),
  })
  .meta({ id: "GrantThetaVerificationBody" });

/** What Theta's support did for a person on /admin (drizzle/0201). */
export const SupportActionKindSchema = z.enum(["name_change", "mitid_release"]).meta({ id: "SupportActionKind" });

/** The `verification` stanza of the admin's person card. */
export const AdminUserVerificationSchema = z
  .object({
    mitIdVerifiedAt: timestamp().nullable(),
    theta: z
      .object({
        grantedAt: timestamp(),
        /** `null` once that admin's account is deleted. */
        grantedBy: AdminPersonSchema.pick({ id: true, name: true }).nullable(),
        note: z.string().nullable(),
        /** Whether the grant is backed by a CPR number (its hash) or by the note alone. */
        hasCpr: z.boolean(),
      })
      .nullable(),
    /** Their open request for the meeting, if any. */
    request: VerificationRequestSchema.nullable(),
    /**
     * The person's free name changes left (drizzle/0201): one per account,
     * and "Giv et ekstra navneskift" adds one.
     */
    nameChangesLeft: z.number().int(),
    /**
     * The MitID this account holds (or last held) is barred by a staff
     * suspension or deletion: "Frigiv MitID" is refused for it.
     */
    mitidBanned: z.boolean(),
    /**
     * Whether the account holds a MitID identity "Frigiv MitID" would free:
     * bound now, or still named by its binding row.
     */
    mitidReleasable: z.boolean(),
    /** What support did for the person (an extra name change, a released MitID), newest first, the last 20. */
    supportLog: z.array(
      z
        .object({
          kind: SupportActionKindSchema,
          note: z.string().nullable(),
          by: AdminPersonSchema.pick({ id: true, name: true }).nullable(),
          createdAt: timestamp(),
        })
        .meta({ id: "AdminSupportAction" }),
    ),
    /** The confirmed name, when on (drizzle/0199): the legal name and whose ID it was checked against. */
    verifiedName: VerifiedNameSchema.nullable(),
  })
  .meta({ id: "AdminUserVerification" });

/** "Giv et ekstra navneskift" and "Frigiv MitID": why, kept with who did it. Optional. */
export const SupportActionBodySchema = z
  .strictObject({
    note: z.string().trim().max(1000).optional(),
  })
  .meta({ id: "SupportActionBody" });

export const VerificationAnnouncementSchema = z
  .object({
    requiredFrom: z.string(),
    sentAt: timestamp(),
    recipientCount: z.number().int().nonnegative(),
  })
  .meta({ id: "VerificationAnnouncement" });
