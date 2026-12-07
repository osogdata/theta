"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { components } from "@theta/api-client";
import { thetaApi, dataOf } from "@/lib/api/theta";
import { setDmStrangersRevoked } from "@/lib/api/dmReports";
import { STAFF_DM_REPORTS_KEY } from "@/lib/hooks/useStaffDmReports";

/**
 * "Kan invitere" on /admin (OSO-454) — a site admin's kill switch for one
 * person's personal invitation links. The answer is the looked-up person
 * again, so every cached lookup of them is read anew.
 */
export function useSetCanInvite(userId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) =>
      thetaApi.http
        .PUT("/admin/users/{id}/can-invite", {
          params: { path: { id: userId } },
          body: { enabled },
        })
        .then(dataOf<components["schemas"]["AdminUserLookup"]>),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["v1", "admin", "user-lookup"] });
    },
  });
}

/**
 * "App-review-konto" on the same card: the account the app stores test with
 * stays in its own groups. On also turns "Kan invitere" off, so the lookup is
 * read anew the same way.
 */
export function useSetReviewAccount(userId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) =>
      thetaApi.http
        .PUT("/admin/users/{id}/review-account", {
          params: { path: { id: userId } },
          body: { enabled },
        })
        .then(dataOf<components["schemas"]["AdminUserLookup"]>),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["v1", "admin", "user-lookup"] });
    },
  });
}

/**
 * "Må ikke skrive til fremmede" (OSO-1341), on the person card and on each
 * row of the staff report queue: both read the person anew.
 */
export function useSetDmStrangersRevoked(userId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (revoked: boolean) => setDmStrangersRevoked(userId, revoked),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["v1", "admin", "user-lookup"] });
      void queryClient.invalidateQueries({ queryKey: [...STAFF_DM_REPORTS_KEY, "list"] });
    },
  });
}

/**
 * Suspend for some days, or ban (drizzle/0183), from the person card or the
 * author of a reported post. Both read the person anew.
 */
export type SuspendBody = components["schemas"]["SuspendUserBodyInput"];

export function useSuspendUser(userId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: SuspendBody) =>
      thetaApi.http
        .POST("/admin/users/{id}/suspension", { params: { path: { id: userId } }, body })
        .then(dataOf<components["schemas"]["AdminUserLookup"]>),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["v1", "admin", "user-lookup"] });
    },
  });
}

/** Let them sign in again. */
export function useLiftSuspension(userId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      thetaApi.http
        .DELETE("/admin/users/{id}/suspension", { params: { path: { id: userId } } })
        .then(dataOf<components["schemas"]["AdminUserLookup"]>),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["v1", "admin", "user-lookup"] });
    },
  });
}
