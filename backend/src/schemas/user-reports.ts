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

/**
 * A report in Theta's staff queue (`/admin/reports`). One per report; the
 * queue draws one card per `reportedUser`.
 */
export const AdminUserReportSchema = z
  .object({
    id: entityId("userReport"),
    /** The person reported, kept when their account is erased: the queue's card is theirs. */
    reportedUserId: entityId("user"),
    /** `null` when the account has since been erased. */
    reportedUser: UserSummarySchema.nullable(),
    reason: UserReportReasonSchema,
    text: z.string().nullable(),
    status: z.enum(["pending", "handled", "dismissed"]),
    createdAt: timestamp(),
    reportedBy: UserSummarySchema.nullable(),
    handledBy: UserSummarySchema.nullable(),
    handledAt: timestamp().nullable(),
    note: z.string().nullable(),
    can: z.object({ resolve: z.boolean() }),
  })
  .meta({ id: "AdminUserReport" });

export type AdminUserReport = z.infer<typeof AdminUserReportSchema>;
