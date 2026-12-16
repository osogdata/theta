import type { Page, components } from "@theta/api-client";
import { dataOf, pageOf, thetaApi } from "./theta";

type Schemas = components["schemas"];

/** What an "Ulovligt indhold" report says the content is (OSO-1594), in the form's order. */
export type IllegalContentCategory = Schemas["IllegalContentCategory"];
export const ILLEGAL_CONTENT_CATEGORIES: readonly IllegalContentCategory[] = [
  "threats",
  "hate_speech",
  "child_sexual_material",
  "intimate_images",
  "fraud",
  "other",
];

/**
 * Report a post or a comment to Theta's staff as illegal content (OSO-1594),
 * never to the group's admins. `other` needs a `text`; a second report of the
 * same one is `409 conflict`. Separate from `flagPost`, the group's own queue.
 */
export async function reportIllegalContent(
  postId: number,
  body: { category: IllegalContentCategory; text?: string | null },
): Promise<Schemas["ContentReportReceipt"]> {
  return dataOf<Schemas["ContentReportReceipt"]>(
    await thetaApi.http.POST("/posts/{id}/reports", { params: { path: { id: postId } }, body }),
  );
}

/** A verdict's answer: the report as it now stands. Site admins only. */
export type AdminContentReport = Schemas["AdminContentReport"];

/** A reported post or comment in Theta's staff queue on `/admin/reports`, with every report on it. */
export type AdminReportedContent = Schemas["AdminReportedContent"];
export type AdminContentReportEntry = Schemas["AdminContentReportEntry"];

/** Where an item stands: open, or what closed it. The queue starts on `open`. */
export type ReportedContentState = Schemas["ReportedContentState"];
export type ReportedContentFilter = ReportedContentState | "all";
export const REPORTED_CONTENT_FILTERS: readonly ReportedContentFilter[] = ["open", "hidden", "deleted", "dismissed", "all"];

export async function getStaffReportedContent(
  state: ReportedContentFilter,
  cursor?: string | null,
): Promise<Page<AdminReportedContent>> {
  return pageOf<AdminReportedContent>(
    await thetaApi.http.GET("/admin/content-reports", {
      params: { query: cursor ? { state, cursor } : { state } },
    }),
  );
}

/**
 * THETA'S VERDICT on a reported post or comment (OSO-1595), site admins only.
 * `hide` and `delete` remove it as Theta's and close every pending report it
 * covers; `dismiss` closes the report and leaves the content; `unhide` undoes
 * Theta's hide. The note goes to the author and the group's admins, never to
 * the reporter; a dismissal's `reply` is what the reporter gets. Each answers the report as it now stands, or `409` when it is
 * already decided.
 */
export type StaffVerdictAction = "hide" | "delete" | "dismiss" | "unhide";

export async function decideContentReport(
  reportId: number,
  action: StaffVerdictAction,
  note?: string | null,
  /** `dismiss` only: sent to each reporter. */
  reply?: string | null,
): Promise<AdminContentReport> {
  const init = { params: { path: { id: reportId } }, body: note ? { note } : {} };
  const res =
    action === "hide"
      ? await thetaApi.http.POST("/admin/content-reports/{id}/hide", init)
      : action === "delete"
        ? await thetaApi.http.POST("/admin/content-reports/{id}/delete", init)
        : action === "dismiss"
          ? await thetaApi.http.POST("/admin/content-reports/{id}/dismiss", {
              ...init,
              body: { ...init.body, ...(reply ? { reply } : {}) },
            })
          : await thetaApi.http.POST("/admin/content-reports/{id}/unhide", init);
  return dataOf<AdminContentReport>(res);
}
