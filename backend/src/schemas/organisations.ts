import { z } from "zod";
import { entityId, timestamp } from "./common.ts";
import { GroupSummarySchema } from "./groups.ts";
import { OrganisationMethodSchema, UserSummarySchema } from "./user.ts";

/**
 * ORGANISATIONSKONTI v1 (drizzle/0210). See src/db/schema/organisations.ts.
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
