import { z } from "zod";
import { USER_REPORT_REASONS } from "../data/user-reports.ts";
import { entityId, timestamp } from "./common.ts";
import { UserSummarySchema } from "./user.ts";

/**
 * A PERSON REPORTED TO THETA'S OWN TEAM from their profile: one fixed reason
 * and an optional text, as a group report (`group-reports.ts`). Never shown
 * to the person reported.
 */
export const UserReportReasonSchema = z.enum(USER_REPORT_REASONS).meta({ id: "UserReportReason" });

export const CreateUserReportBodySchema = z
  .strictObject({
    reason: UserReportReasonSchema,
    text: z.string().max(1000).nullish(),
  })
  .meta({ id: "CreateUserReport" });

/** The reporter's receipt: that it went, and nothing about how it is handled. */
export const UserReportReceiptSchema = z
  .object({
    id: entityId("userReport"),
    status: z.enum(["pending", "handled", "dismissed"]),
    createdAt: timestamp(),
  })
  .meta({ id: "UserReportReceipt" });

/** One report on a staff card: its reason, words, reporter and time. */
export const AdminUserReportItemSchema = z
  .object({
    id: entityId("userReport"),
    reason: UserReportReasonSchema,
    text: z.string().nullable(),
    createdAt: timestamp(),
    /** `null` once the reporter's account is erased. */
    reportedBy: UserSummarySchema.nullable(),
  })
  .meta({ id: "AdminUserReportItem" });

/**
 * A CASE in Theta's staff queue (`/admin/reports`): a person's open reports,
 * or the reports one verdict closed. `id` is its newest report, the one a
 * verdict names (`PATCH /admin/user-reports/{id}`).
 */
export const AdminUserReportCaseSchema = z
  .object({
    id: entityId("userReport"),
    /** `null` once the account is erased: the reports outlive it, one case each. */
    reportedUserId: entityId("user").nullable(),
    reportedUser: UserSummarySchema.nullable(),
    status: z.enum(["pending", "handled", "dismissed"]),
    /** Every report in the case. */
    reportCount: z.number().int().positive(),
    /** Its newest reports, newest first, at most ten. */
    reports: z.array(AdminUserReportItemSchema),
    handledBy: UserSummarySchema.nullable(),
    handledAt: timestamp().nullable(),
    note: z.string().nullable(),
    can: z.object({ resolve: z.boolean() }),
  })
  .meta({ id: "AdminUserReportCase" });

export type AdminUserReportCase = z.infer<typeof AdminUserReportCaseSchema>;
