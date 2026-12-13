import { z } from "zod";
import { entityId, timestamp } from "./common.ts";
import { PersonalInviteLinkSchema } from "./invites.ts";
import { ContactStateSchema, UserSummarySchema } from "./user.ts";

/**
 * KONTAKTER (OSO-2339) on the wire. Every document here is the CALLER's own
 * relation to somebody; nothing says who anybody else's contacts are.
 */

/** The answer to a contact write: where the two now stand. */
export const ContactRelationSchema = z
  .object({
    state: ContactStateSchema,
    /** The request `outgoing` or `incoming` is about; `null` otherwise. */
    requestId: entityId("contactRequest").nullable(),
  })
  .meta({ id: "ContactRelation" });

export const ContactSchema = z
  .object({
    user: UserSummarySchema,
    /** When the two became contacts. */
    since: timestamp(),
  })
  .meta({ id: "Contact" });

export const ContactRequestSchema = z
  .object({
    id: entityId("contactRequest"),
    /** The other person: the sender of an incoming request, the recipient of an outgoing one. */
    user: UserSummarySchema,
    createdAt: timestamp(),
  })
  .meta({ id: "ContactRequest" });

/** `GET /me/contacts`: the whole Kontakter page but the link. */
export const MyContactsSchema = z
  .object({
    /** A-Å by name. */
    contacts: z.array(ContactSchema),
    /** Waiting on the caller, newest first. */
    incoming: z.array(ContactRequestSchema),
    /** "Sendt": the caller's own, not withdrawn, newest first. */
    outgoing: z.array(ContactRequestSchema),
  })
  .meta({ id: "MyContacts" });

export const CreateContactRequestBodySchema = z.strictObject({ userId: entityId("user") });

/** The link Kontakter shows (D3): one of the caller's personal links, and its URL. */
export const ContactLinkSchema = z
  .object({
    link: PersonalInviteLinkSchema,
    url: z.string(),
  })
  .meta({ id: "ContactLink" });
