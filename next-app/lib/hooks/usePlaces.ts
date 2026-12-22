"use client";

import { useQuery } from "@tanstack/react-query";
import type { components } from "@theta/api-client";
import { isThetaError } from "@theta/api-client";
import { thetaApi, dataOf } from "@/lib/api/theta";
import { retryPlaces, retryUnlessRefused } from "./queryRetry";

export type PlaceHit = components["schemas"]["PlaceHit"];
export type AreaShape = components["schemas"]["AreaShape"];

/**
 * Address search for the pin picker. `q` is personal data: it is sent as a
 * query parameter to the API only, and never lands in the page URL or storage.
 * The caller debounces; under 2 characters nothing is asked.
 */
export function usePlaceSearch(q: string) {
  const trimmed = q.trim();
  return useQuery({
    queryKey: ["v1", "places-search", trimmed],
    enabled: trimmed.length >= 2,
    queryFn: async () =>
      dataOf<PlaceHit[]>(await thetaApi.http.GET("/places/search", { params: { query: { q: trimmed } } })),
    retry: retryPlaces,
    staleTime: 60 * 1000,
  });
}

/**
 * The outline of an area token for the "Placering" map. `null` when the server
 * has none (a whole country, some postnumre): the map centres on the place instead.
 * The shapes change only with a deploy, so a fetched one is kept.
 */
export function useAreaShape(token: string | null) {
  return useQuery({
    queryKey: ["v1", "area-shape", token],
    enabled: !!token && !token.startsWith("land:"),
    queryFn: async () => {
      try {
        return dataOf<AreaShape>(
          await thetaApi.http.GET("/places/areas/{token}/shape", { params: { path: { token: token! } } }),
        );
      } catch (e) {
        if (isThetaError(e, "notFound")) return null;
        throw e;
      }
    },
    retry: retryUnlessRefused,
    staleTime: Infinity,
  });
}
