"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { components } from "@theta/api-client";
import { thetaApi, dataOf, unwrapV1 } from "@/lib/api/theta";
import { invalidateGroupDocuments } from "@/lib/hooks/useGroupPage";

type Schemas = components["schemas"];

/**
 * THETA'S STAFF AND A GROUP THEY ARE NOT IN (backend drizzle/0220).
 *
 * Opening it read-only changes what every one of the group's reads answers,
 * so on success the whole `v1` cache for the group is read again: the
 * document (its `can.readContent` and `staff.peekingUntil`), and the posts,
 * members and media its tabs ask for. A prefix per resource would miss one.
 */
export function useStaffOpenGroup(groupId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (reason: string) =>
      thetaApi.http
        .POST("/admin/groups/{ref}/peek", {
          params: { path: { ref: String(groupId) } },
          body: { reason },
        })
        .then(dataOf<Schemas["StaffGroupPeek"]>),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["v1"] });
    },
  });
}

/** The group is gone on success: every cached copy of a group is stale. */
export function useStaffDeleteGroup(groupId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (reason: string) => {
      unwrapV1<null>(
        await thetaApi.http.DELETE("/admin/groups/{ref}", {
          params: { path: { ref: String(groupId) } },
          body: { reason },
        }),
      );
    },
    onSuccess: () => {
      invalidateGroupDocuments(queryClient);
    },
  });
}
