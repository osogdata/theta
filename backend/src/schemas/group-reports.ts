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
    /** OSO-1722: set while Theta's staff have the group closed. */
    groupClosedAt: timestamp().nullable(),
    can: z.object({
      resolve: z.boolean(),
      /** The group is open: "Luk gruppen". */
      closeGroup: z.boolean(),
      /** The group is closed, and not only because its parent is: "Genåbn gruppen". */
      reopenGroup: z.boolean(),
    }),
  })
  .meta({ id: "AdminGroupReport" });

/** OSO-1722: closing a reported group. The note goes to the group's admins in the mail. */
export const CloseReportedGroupBodySchema = z
  .strictObject({ note: z.string().trim().min(1).max(500) })
  .meta({ id: "CloseReportedGroup" });

export type AdminGroupReport = z.infer<typeof AdminGroupReportSchema>;
