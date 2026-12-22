import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@theta/api-client";
import { dataOf, thetaApi } from "@/lib/api/theta";
import { retryUnlessRefused } from "./queryRetry";

type SiteSettings = components["schemas"]["SiteSettings"];
export type SearchProvider = SiteSettings["searchProvider"];
const queryKey = ["v1", "admin", "settings"] as const;

export function useSiteSettings(enabled: boolean) {
  return useQuery({
    queryKey, enabled, staleTime: 0, retry: retryUnlessRefused,
    queryFn: ({ signal }) => thetaApi.http.GET("/admin/settings", { signal }).then(dataOf<SiteSettings>),
  });
}

export function useSaveSiteSettings() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (searchProvider: SearchProvider) => thetaApi.http
      .PUT("/admin/settings", { body: { searchProvider } }).then(dataOf<SiteSettings>),
    onSuccess: async (saved) => {
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, saved);
      void client.invalidateQueries({ queryKey });
    },
  });
}
