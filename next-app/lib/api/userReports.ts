import type { Page, components } from "@theta/api-client";
import { dataOf, pageOf, thetaApi } from "./theta";
import type { DmReportStatusFilter } from "./dmReports";

type Schemas = components["schemas"];

/** The four fixed reasons a person is reported for, a group report's, in the form's order. */
export type UserReportReason = Schemas["UserReportReason"];
export const USER_REPORT_REASONS: readonly UserReportReason[] = ["spam", "hateful", "impersonation", "other"];

/**
 * Report a person to Theta's own team from their profile, never to a group's
 * admins. A second while the first is open is `409 conflict`.
 */
export async function reportUser(
  userId: number,
  body: { reason: UserReportReason; text?: string | null },
): Promise<Schemas["UserReportReceipt"]> {
  return dataOf<Schemas["UserReportReceipt"]>(
    await thetaApi.http.POST("/users/{id}/reports", { params: { path: { id: userId } }, body }),
  );
}

/**
 * A case in Theta's staff queue on `/admin/reports`: a person's open reports,
 * or the ones a verdict closed, with the real count and the newest ten. Site
 * admins only.
 */
export type AdminUserReportCase = Schemas["AdminUserReportCase"];

export async function getStaffUserReports(
  init: { status?: DmReportStatusFilter; cursor?: string | null } = {},
): Promise<Page<AdminUserReportCase>> {
  return pageOf<AdminUserReportCase>(
    await thetaApi.http.GET("/admin/user-reports", {
      params: {
        query: {
          ...(init.status ? { status: init.status } : {}),
          ...(init.cursor ? { cursor: init.cursor } : {}),
        },
      },
    }),
  );
}

/** Name the case's `id` (its newest report): closes the person's open reports up to it. */
export async function resolveStaffUserReport(
  reportId: number,
  body: Schemas["ResolveDmReportInput"],
): Promise<AdminUserReportCase> {
  return dataOf<AdminUserReportCase>(
    await thetaApi.http.PATCH("/admin/user-reports/{id}", { params: { path: { id: reportId } }, body }),
  );
}

export async function getStaffUserReportCounts(): Promise<Schemas["AdminUserReportCounts"]> {
  return dataOf<Schemas["AdminUserReportCounts"]>(await thetaApi.http.GET("/admin/user-reports/counts"));
}
