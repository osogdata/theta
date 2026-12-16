import type { Page, components } from "@theta/api-client";
import { dataOf, pageOf, thetaApi } from "./theta";
import type { DmReportStatusFilter } from "./dmReports";

type Schemas = components["schemas"];

/** The four fixed reasons a group is reported for (OSO-1527), in the form's order. */
export type GroupReportReason = Schemas["GroupReportReason"];
export const GROUP_REPORT_REASONS: readonly GroupReportReason[] = ["spam", "hateful", "impersonation", "other"];

/**
 * Report a group to Theta's own team (OSO-1527), never to its admins. A
 * second while the first is open is `409 conflict`.
 */
export async function reportGroup(
  ref: string | number,
  body: { reason: GroupReportReason; text?: string | null },
): Promise<Schemas["GroupReportReceipt"]> {
  return dataOf<Schemas["GroupReportReceipt"]>(
    await thetaApi.http.POST("/groups/{ref}/reports", { params: { path: { ref: String(ref) } }, body }),
  );
}

/** A report in Theta's staff queue on `/admin/reports`. Site admins only. */
export type AdminGroupReport = Schemas["AdminGroupReport"];

export async function getStaffGroupReports(
  init: { status?: DmReportStatusFilter; cursor?: string | null } = {},
): Promise<Page<AdminGroupReport>> {
  return pageOf<AdminGroupReport>(
    await thetaApi.http.GET("/admin/group-reports", {
      params: {
        query: {
          ...(init.status ? { status: init.status } : {}),
          ...(init.cursor ? { cursor: init.cursor } : {}),
        },
      },
    }),
  );
}

export async function resolveStaffGroupReport(
  reportId: number,
  body: Schemas["ResolveGroupReportInput"],
): Promise<AdminGroupReport> {
  return dataOf<AdminGroupReport>(
    await thetaApi.http.PATCH("/admin/group-reports/{id}", { params: { path: { id: reportId } }, body }),
  );
}

export async function getStaffGroupReportCounts(): Promise<Schemas["AdminGroupReportCounts"]> {
  return dataOf<Schemas["AdminGroupReportCounts"]>(await thetaApi.http.GET("/admin/group-reports/counts"));
}

/**
 * Close the report's group (OSO-1722): gone for everybody but this queue,
 * kept, and its admins mailed the note. Site admins only.
 */
export async function closeReportedGroup(reportId: number, note: string): Promise<AdminGroupReport> {
  return dataOf<AdminGroupReport>(
    await thetaApi.http.POST("/admin/group-reports/{id}/close-group", {
      params: { path: { id: reportId } },
      body: { note },
    }),
  );
}

/** Reopen it, with what was closed along with it. */
export async function reopenReportedGroup(reportId: number): Promise<AdminGroupReport> {
  return dataOf<AdminGroupReport>(
    await thetaApi.http.POST("/admin/group-reports/{id}/reopen-group", { params: { path: { id: reportId } } }),
  );
}
