"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@theta/api-client";
import { thetaApi, dataOf, unwrapV1 } from "@/lib/api/theta";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { retryUnlessRefused } from "@/lib/hooks/queryRetry";

type Schemas = components["schemas"];
export type SuspensionLength = Schemas["SuspendUserBodyInput"]["length"];
export type AccountDeletionPreview = Schemas["AccountDeletionPreview"];

const LOOKUP_KEY = ["v1", "admin", "user-lookup"] as const;

/**
 * /admin/brugere: a platform admin suspends, lifts or deletes one person's
 * account. Every answer changes the looked-up person, so each write reads
 * every cached lookup anew, as `useAdminUserInvites` does.
 */
export function useSuspendUser(userId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (length: SuspensionLength) =>
      thetaApi.http
        .PUT("/admin/users/{id}/suspension", {
          params: { path: { id: userId } },
          body: { length },
        })
        .then(dataOf<Schemas["AdminUserLookup"]>),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: LOOKUP_KEY });
    },
  });
}

export function useLiftSuspension(userId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      thetaApi.http
        .DELETE("/admin/users/{id}/suspension", { params: { path: { id: userId } } })
        .then(dataOf<Schemas["AdminUserLookup"]>),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: LOOKUP_KEY });
    },
  });
}

/**
 * What deleting the person would take, for the confirmation dialog. Read
 * fresh every time the dialog opens, as `useAccountDeletionPreview` is: the
 * answer is about to be acted on.
 */
export function useUserDeletionPreview(userId: number) {
  const { data: me } = useMe();
  return useQuery({
    queryKey: ["v1", "admin", "user-deletion-preview", userId] as const,
    queryFn: async () =>
      dataOf<AccountDeletionPreview>(
        await thetaApi.http.GET("/admin/users/{id}/deletion-preview", {
          params: { path: { id: userId } },
        }),
      ),
    enabled: me?.can.administerSite === true,
    staleTime: 0,
    gcTime: 0,
    retry: retryUnlessRefused,
  });
}

/** The account is gone on success, so the lookup that found it is dropped. */
export function useDeleteUser(userId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      unwrapV1<null>(
        await thetaApi.http.DELETE("/admin/users/{id}", { params: { path: { id: userId } } }),
      );
    },
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: LOOKUP_KEY });
    },
  });
}
