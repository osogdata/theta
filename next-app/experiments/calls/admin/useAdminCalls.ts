"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import type { components } from "@theta/api-client";
import { thetaApi, dataOf } from "@/lib/api/theta";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { retryUnlessRefused } from "@/lib/hooks/queryRetry";

type Schemas = components["schemas"];
export type AdminCall = Schemas["AdminCall"];
export type AdminCallSeat = Schemas["AdminCallSeat"];
type AdminCallsPage = Schemas["AdminCallsPage"];

/**
 * `GET /admin/calls` (site admins only): the newest calls first, paged by
 * `?before=` with the previous page's `next`. Read only when the viewer can
 * administer the site, as every admin hook is.
 */
export function useAdminCalls() {
  const { data: me } = useMe();
  return useInfiniteQuery({
    queryKey: ["v1", "admin", "calls"] as const,
    initialPageParam: null as number | null,
    queryFn: async ({ pageParam }) =>
      dataOf<AdminCallsPage>(
        await thetaApi.http.GET("/admin/calls", {
          params: { query: pageParam == null ? {} : { before: pageParam } },
        }),
      ),
    getNextPageParam: (last) => last.next ?? undefined,
    enabled: me?.can.administerSite === true,
    retry: retryUnlessRefused,
  });
}
