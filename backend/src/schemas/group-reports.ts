import { z } from "zod";
import { GROUP_REPORT_REASONS } from "../data/group-reports.ts";
import { entityId, timestamp } from "./common.ts";
import { REPORT_REPLY_MAX } from "./content-reports.ts";
import { ResolveDmReportBodySchema } from "./dms.ts";
import { GroupSummarySchema } from "./groups.ts";
import { UserSummarySchema } from "./user.ts";

/**
 * A GROUP REPORTED TO THETA'S OWN TEAM (OSO-1527): one fixed reason and an
 * optional text. Never shown to the group's admins.
 */
export const GroupReportReasonSchema = z.enum(GROUP_REPORT_REASONS).meta({ id: "GroupReportReason" });

export const CreateGroupReportBodySchema = z
  .strictObject({
    reason: GroupReportReasonSchema,
    text: z.string().max(1000).nullish(),
  })
  .meta({ id: "CreateGroupReport" });

/** The reporter's receipt: that it went, and nothing about how it is handled. */
export const GroupReportReceiptSchema = z
  .object({
    id: entityId("groupReport"),
    status: z.enum(["pending", "handled", "dismissed"]),
    createdAt: timestamp(),
  })
  .meta({ id: "GroupReportReceipt" });

/** Close one: the note stays with the staff, the optional `reply` is sent to the reporter of a dismissed one. */
export const ResolveGroupReportBodySchema = ResolveDmReportBodySchema.extend({
  reply: z.string().max(REPORT_REPLY_MAX).nullish(),
})
  .refine((body) => body.status === "dismissed" || !body.reply?.trim(), {
    path: ["reply"],
    message: "Et svar kan kun sendes, når anmeldelsen afvises.",
  })
  .meta({ id: "ResolveGroupReport" });

/** A report in Theta's staff queue (`/admin/reports`). */
export const AdminGroupReportSchema = z
  .object({
    id: entityId("groupReport"),
    /** `null` when the group has since been deleted. */
    group: GroupSummarySchema.nullable(),
    reason: GroupReportReasonSchema,
    text: z.string().nullable(),
    status: z.enum(["pending", "handled", "dismissed"]),
    createdAt: timestamp(),
    reportedBy: UserSummarySchema.nullable(),
    handledBy: UserSummarySchema.nullable(),
    handledAt: timestamp().nullable(),
    note: z.string().nullable(),
    /** What the reporter was sent with a dismissal. */
    reply: z.string().nullable(),
    can: z.object({ resolve: z.boolean() }),
    /**
     * OSO-1596: the group's own active admins, each a link to the person on
     * /admin/brugere. Empty when the group is gone.
     */
    admins: z.array(UserSummarySchema),
  })
  .meta({ id: "AdminGroupReport" });

export type AdminGroupReport = z.infer<typeof AdminGroupReportSchema>;
