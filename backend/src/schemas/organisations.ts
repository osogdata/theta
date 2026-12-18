import { z } from "zod";
import { t } from "../lib/i18n.ts";
import authMessages from "../messages/auth.ts";
import { entityId, passwordField, timestamp } from "./common.ts";
import { GroupSummarySchema } from "./groups.ts";
import { OrganisationMethodSchema, UserSummarySchema } from "./user.ts";

/**
 * ORGANISATIONSKONTI v1 (drizzle/0216). See src/db/schema/organisations.ts.
 */

export { OrganisationFactsSchema, OrganisationMethodSchema } from "./user.ts";

/** The owner's (and staff's) view of one organisation. */
export const OwnedOrganisationSchema = z
  .object({
    id: entityId("organisation"),
    account: UserSummarySchema,
    email: z.string(),
    officialName: z.string(),
    cvr: z.string().nullable(),
    verifiedBy: OrganisationMethodSchema,
    erhvervRole: z.enum(["employee", "signatory"]).nullable(),
    owner: UserSummarySchema.nullable(),
    pendingOwner: UserSummarySchema.nullable(),
    /** The activation mail has been answered: the account has a password. */
    activated: z.boolean(),
    hasTwoStep: z.boolean(),
    verified: z.boolean(),
    sharedCvrAllowed: z.boolean(),
    cvrFlaggedAt: timestamp().nullable(),
    closedAt: timestamp().nullable(),
    createdAt: timestamp(),
  })
  .meta({ id: "OwnedOrganisation" });

export const ErhvervLoginBodySchema = z
  .strictObject({ idToken: z.string().min(1).max(20_000) })
  .meta({ id: "ErhvervLoginBody" });

/**
 * A verified MitID Erhverv login, before anything is stored. `claim` is the
 * sealed proof `POST /organisations` (or a takeover) redeems, for 30 minutes.
 * `existing` is the open organisation already on the CVR, if any: a
 * signatory may take it over (`canTakeOver`), anybody else is told who has it.
 */
export const ErhvervLoginSchema = z
  .object({
    claim: z.string(),
    cvr: z.string(),
    officialName: z.string(),
    role: z.enum(["employee", "signatory"]),
    existing: z
      .object({
        id: entityId("organisation"),
        account: UserSummarySchema,
        ownerActive: z.boolean(),
        canTakeOver: z.boolean(),
      })
      .nullable(),
  })
  .meta({ id: "ErhvervLogin" });

const accountName = () => z.string().trim().min(2).max(80);

export const CreateOrganisationBodySchema = z
  .strictObject({
    claim: z.string().min(1).max(4000),
    name: accountName(),
    email: z.string().trim().email().max(254),
  })
  .meta({ id: "CreateOrganisationBody" });

export const OrganisationClaimBodySchema = z
  .strictObject({ claim: z.string().min(1).max(4000) })
  .meta({ id: "OrganisationClaimBody" });

export const OwnerOfferBodySchema = z
  .strictObject({ userId: entityId("user") })
  .meta({ id: "OwnerOfferBody" });

/** Path ids arrive as strings: coerced, and still tagged for the client's brand. */
const pathId = (entity: string) => z.coerce.number().int().positive().meta({ "x-theta-entity": entity });

export const OrganisationIdParams = z.object({ id: pathId("organisation") });

/** Staff make an organisation by hand: a forening with no CVR, after the meeting. */
export const AdminCreateOrganisationBodySchema = z
  .strictObject({
    name: accountName(),
    email: z.string().trim().email().max(254),
    officialName: z.string().trim().min(2).max(200),
    cvr: z
      .string()
      .regex(/^[0-9]{8}$/)
      .nullable(),
    ownerId: entityId("user"),
    sharedCvrAllowed: z.boolean().optional(),
  })
  .meta({ id: "AdminCreateOrganisationBody" });

export const AdminUpdateOrganisationBodySchema = z
  .strictObject({
    sharedCvrAllowed: z.boolean().optional(),
    closed: z.boolean().optional(),
    ownerId: entityId("user").optional(),
  })
  .meta({ id: "AdminUpdateOrganisationBody" });

export const OrganisationGroupInviteSchema = z
  .object({
    id: entityId("organisationGroupInvite"),
    group: GroupSummarySchema,
    organisation: UserSummarySchema,
    invitedBy: UserSummarySchema.nullable(),
    createdAt: timestamp(),
  })
  .meta({ id: "OrganisationGroupInvite" });

export const CreateOrganisationGroupInviteBodySchema = z
  .strictObject({ organisationUserId: entityId("user") })
  .meta({ id: "CreateOrganisationGroupInviteBody" });

export const InviteIdParams = z.object({ id: pathId("organisationGroupInvite") });

export const OrganisationSearchQuery = z.strictObject({ q: z.string().trim().min(2).max(80) });

/* --- somebody else's MitID Erhverv (drizzle/0220) -------------------------- */

const ErhvervExistingSchema = ErhvervLoginSchema.shape.existing;

/**
 * The would-be owner's view of a request. `url` only in the answer that made
 * the link (or a new one): only its hash is kept. `confirmed` once somebody
 * gave the access with MitID Erhverv: what it said, and a fresh `claim` (30
 * minutes, for this caller) for `POST /organisations` or a takeover, which
 * spends the request.
 */
export const ErhvervRequestSchema = z
  .object({
    id: entityId("organisationErhvervRequest"),
    url: z.string().optional(),
    createdAt: timestamp(),
    expiresAt: timestamp(),
    confirmed: z
      .object({
        claim: z.string(),
        cvr: z.string(),
        officialName: z.string(),
        role: z.enum(["employee", "signatory"]),
        confirmedAt: timestamp(),
        existing: ErhvervExistingSchema,
      })
      .nullable(),
  })
  .meta({ id: "OrganisationErhvervRequest" });

export const ErhvervRequestIdParams = z.object({ id: pathId("organisationErhvervRequest") });

export const ErhvervRequestTokenParams = z.object({ token: z.string().min(20).max(200) });

/** What the request's page shows before anybody logs in: who asks. */
export const PublicErhvervRequestSchema = z
  .object({
    requester: UserSummarySchema,
    expiresAt: timestamp(),
  })
  .meta({ id: "PublicOrganisationErhvervRequest" });

/**
 * The MitID Erhverv login on a request's page, read and not yet stored: what
 * it says, and `confirmation`, the sealed proof `POST
 * .../confirm` takes when they press "Giv adgang" (30 minutes, this request
 * only). `existing`: the CVR already has an open organisation account; then
 * only a signatory's access is any use (`canTakeOver`).
 */
export const ErhvervRequestLoginSchema = z
  .object({
    confirmation: z.string(),
    cvr: z.string(),
    officialName: z.string(),
    role: z.enum(["employee", "signatory"]),
    existing: z.object({ name: z.string(), canTakeOver: z.boolean() }).nullable(),
  })
  .meta({ id: "OrganisationErhvervRequestLogin" });

export const ErhvervRequestConfirmBodySchema = z
  .strictObject({ confirmation: z.string().min(1).max(4000) })
  .meta({ id: "OrganisationErhvervRequestConfirmBody" });

/* --- organisation vouches (drizzle/0217, OSO-2344) ------------------------- */

/** A person with "Kan verificere" for an organisation. */
export const OrganisationVoucherSchema = z
  .object({
    user: UserSummarySchema,
    /** `offered` until the person accepts it. */
    status: z.enum(["offered", "active"]),
    grantedBy: UserSummarySchema.nullable(),
    grantedAt: timestamp(),
    acceptedAt: timestamp().nullable(),
  })
  .meta({ id: "OrganisationVoucher" });

export const GrantVoucherBodySchema = z
  .strictObject({ userId: entityId("user") })
  .meta({ id: "GrantVoucherBody" });

export const VoucherParams = z.object({ id: pathId("organisation"), userId: pathId("user") });

export const VouchStatusSchema = z
  .enum(["invited", "accepted", "expired", "removed"])
  .meta({ id: "VouchStatus" });

/** One vouch, as the organisation's role holders and staff see it: the audit row. */
export const OrganisationVouchSchema = z
  .object({
    id: entityId("organisationVouch"),
    /** The name the role holder gave. */
    name: z.string(),
    email: z.string(),
    groups: z.array(GroupSummarySchema),
    status: VouchStatusSchema,
    /** The account that took it up, once it did. */
    user: UserSummarySchema.nullable(),
    vouchedBy: UserSummarySchema.nullable(),
    /** When the role holder confirmed "Personen er fyldt 18 år". */
    adultConfirmedAt: timestamp(),
    createdAt: timestamp(),
    expiresAt: timestamp(),
    acceptedAt: timestamp().nullable(),
    revokedAt: timestamp().nullable(),
  })
  .meta({ id: "OrganisationVouch" });

/** The organisation's page: who may verify for it, the groups it runs, and ALL its vouches newest first. */
export const OrganisationVouchingSchema = z
  .object({
    organisation: z.object({ id: entityId("organisation"), name: z.string() }),
    groups: z.array(GroupSummarySchema),
    vouchers: z.array(OrganisationVoucherSchema),
    vouches: z.array(OrganisationVouchSchema),
    can: z.object({
      /** A live holder of the role: invite, send again. */
      vouch: z.boolean(),
      /** Offer and remove the role (owner, holder, staff). */
      manageVouchers: z.boolean(),
    }),
  })
  .meta({ id: "OrganisationVouching" });

export const CreateVouchBodySchema = z
  .strictObject({
    name: z.string().trim().min(2).max(200),
    email: z.string().trim().toLowerCase().email().max(254),
    /** Groups the organisation runs; the person becomes a member of each. */
    groupIds: z.array(entityId("group")).min(1).max(50),
    /** "Personen er fyldt 18 år": must be true. */
    adult: z.boolean(),
  })
  .meta({ id: "CreateVouchBody" });

export const VouchParams = z.object({ id: pathId("organisation"), vouchId: pathId("organisationVouch") });

/** The invitation's page before anybody signs in: who vouches, for whom, into which groups. */
export const PublicVouchSchema = z
  .object({
    organisation: z.object({ name: z.string() }),
    /** The name the organisation gave the person: the sign-up form's suggestion. */
    name: z.string(),
    /** The address it was sent to; the account is made for it. */
    email: z.string(),
    groups: z.array(GroupSummarySchema),
    invitedBy: z.object({ name: z.string() }).nullable(),
    /** The address already has an account: sign in and accept, rather than sign up. */
    isExistingUser: z.boolean(),
    expiresAt: timestamp(),
  })
  .meta({ id: "PublicVouch" });

export const VouchAcceptedSchema = z
  .object({ groups: z.array(GroupSummarySchema) })
  .meta({ id: "VouchAccepted" });

export const VouchRegistrationBodySchema = z
  .strictObject({
    firstName: z.string().trim().min(1, { error: () => t(authMessages).enterFirstName }).max(255),
    lastName: z.string().trim().min(1, { error: () => t(authMessages).enterLastName }).max(255),
    password: passwordField(),
  })
  .meta({ id: "VouchRegistrationBody" });

export const VouchTokenParams = z.object({ token: z.string().min(1).max(512) });
