import { z } from "zod";
import { t } from "../lib/i18n.ts";
import groupMessages from "../messages/groups.ts";
import { AuthenticatedSessionSchema } from "./auth.ts";
import { MAX_GROUP_DESCRIPTION } from "./groups.ts";
import { confirmedAdultField } from "./common.ts";

/** An address, trimmed and lower-cased; a bad one is a 422 that names it. */
const address = () =>
  z
    .string()
    .trim()
    .toLowerCase()
    .max(320)
    .refine((v) => /^[^@\s]+@[^@\s.]+\.[^@\s]+$/.test(v), {
      error: (issue) => t(groupMessages).invalidInviteeEmail(String(issue.input)),
    });

/** The three privacy levels the launch page offers, Skjult first (OSO-1515). */
const LaunchPrivacySchema = z.enum(["secret_group", "private_group", "public_group"]);

/**
 * `POST /group-creation-requests` — the launch page, `/opret-faellesskab`
 * (OSO-1499, OSO-1554). `firstName`, `lastName` and `email` are the
 * creator's, required when nobody is signed in and ignored when somebody is
 * (the page hides them). Two name fields, as on every signup form (OSO-430):
 * what is stored is two halves, so what is asked for is two halves.
 */
export const GroupCreationRequestBodySchema = z
  .strictObject({
    firstName: z.string().trim().max(255).optional(),
    lastName: z.string().trim().max(255).optional(),
    email: address().optional(),
    groupName: z.string().trim().min(1).max(255),
    groupDescription: z.string().trim().max(MAX_GROUP_DESCRIPTION).nullish(),
    /** Skjult is the page's default. Offentlig is open: no approval step. */
    privacyLevel: LaunchPrivacySchema.default("secret_group"),
    /** Signed out only, with the creator's name and address: their sign-up. */
    confirmedAdult: confirmedAdultField(),
  })
  .meta({ id: "GroupCreationRequestBody" });

/** The group the launch page just made: where the share view is. */
const CreatedGroupSchema = z.object({
  id: z.number().int(),
  slug: z.string(),
  name: z.string(),
});

/** A signed-in submit, done: the new group. */
export const GroupCreatedSchema = z
  .object({ group: CreatedGroupSchema })
  .meta({ id: "GroupCreated" });

/**
 * `POST /group-creation-requests/preview` (OSO-1502): the group the confirm
 * link will make, for the page the mail's button opens. Only to the holder of
 * the token, which is the creator's own inbox: their own form, read back.
 */
export const GroupCreationPreviewSchema = z
  .object({
    groupName: z.string(),
    groupDescription: z.string().nullable(),
    privacyLevel: LaunchPrivacySchema,
  })
  .meta({ id: "GroupCreationPreview" });

/** `POST /group-creation-requests/redeem-code` (OSO-1554): the address and the six digits from the mail. */
export const GroupCreationCodeBodySchema = z
  .strictObject({
    email: address(),
    /** As on `POST /login-codes/redeem`: spaces are dropped, anything else is a wrong code. */
    code: z.string().min(1).max(32),
  })
  .meta({ id: "GroupCreationCodeBody" });

/** Both redeems: signed in, the group made, and where to land (its share view). */
export const GroupCreationSessionSchema = AuthenticatedSessionSchema.extend({
  group: CreatedGroupSchema,
  /** `/grupper/<slug>/inviter`. */
  redirect: z.string(),
}).meta({ id: "GroupCreationSession" });
