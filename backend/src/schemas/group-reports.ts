import { z } from "zod";
import { GROUP_REPORT_REASONS } from "../data/group-reports.ts";
import { entityId, timestamp } from "./common.ts";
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
    can: z.object({ resolve: z.boolean() }),
    /** OSO-1596: the group's own admins, for "Suspendér konto". Empty when the group is gone. */
    admins: z.array(
      z
        .object({
          user: UserSummarySchema,
          suspended: z.boolean(),
          /** One of Theta's own administrators, who cannot be suspended. */
          siteAdmin: z.boolean(),
        })
        .meta({ id: "AdminGroupReportAdmin" }),
    ),
  })
  .meta({ id: "AdminGroupReport" });

export type AdminGroupReport = z.infer<typeof AdminGroupReportSchema>;
