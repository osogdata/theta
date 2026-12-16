"use client";

import { useQuery } from "@tanstack/react-query";
import { getStaffDmReportCounts } from "@/lib/api/dmReports";
import { getStaffGroupReportCounts } from "@/lib/api/groupReports";
import { getStaffUserReportCounts } from "@/lib/api/userReports";
import { canHandleReports } from "@/lib/api/session";
import { useMe } from "@/lib/hooks/useCurrentUser";

/** Every cache entry of Theta's staff DM report queue starts with this (OSO-1341). */
export const STAFF_DM_REPORTS_KEY = ["v1", "admin", "dm-reports"] as const;
/** And of its queue of reported groups (OSO-1527). */
export const STAFF_GROUP_REPORTS_KEY = ["v1", "admin", "group-reports"] as const;
/** And of its queue of reported people. */
export const STAFF_USER_REPORTS_KEY = ["v1", "admin", "user-reports"] as const;
/** And of its queue of posts and comments reported as illegal content (OSO-1594). */
export const STAFF_CONTENT_REPORTS_KEY = ["v1", "admin", "content-reports"] as const;

/**
 * How many reports wait in Theta's staff queue, for the number beside it in
 * the admin menu. Asked only for staff: anybody else is refused it.
 */
export function useStaffDmReportCount(): number | undefined {
  const { data: me } = useMe();
  const { data } = useQuery({
    queryKey: [...STAFF_DM_REPORTS_KEY, "counts"],
    queryFn: getStaffDmReportCounts,
    enabled: canHandleReports(me),
    staleTime: 60 * 1000,
  });
  return data?.pending;
}

/** How many reported groups wait in the same place (OSO-1527). */
export function useStaffGroupReportCount(): number | undefined {
  const { data: me } = useMe();
  const { data } = useQuery({
    queryKey: [...STAFF_GROUP_REPORTS_KEY, "counts"],
    queryFn: getStaffGroupReportCounts,
    enabled: canHandleReports(me),
    staleTime: 60 * 1000,
  });
  return data?.pending;
}

/** How many reported PEOPLE wait in the same place: one per person, as the queue's cards. */
export function useStaffUserReportCount(): number | undefined {
  const { data: me } = useMe();
  const { data } = useQuery({
    queryKey: [...STAFF_USER_REPORTS_KEY, "counts"],
    queryFn: getStaffUserReportCounts,
    enabled: me?.can.administerSite === true,
    staleTime: 60 * 1000,
  });
  return data?.pending;
}
