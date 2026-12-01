"use client";

import { useCallback, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { components, Group } from "@theta/api-client";
import { dataOf, thetaApi } from "@/lib/api/theta";

type GroupBob = components["schemas"]["GroupBob"];

export const bobKey = (slug: string) => ["v1", "group", slug, "bob"] as const;

/**
 * Is Bob granted to this group, and switched on? Asked once per group and
 * kept for ten minutes: every group page asks, and the answer almost never
 * changes. Only where the viewer may read the group's content, which is the
 * route's own rule.
 */
export function useGroupBob(group: Pick<Group, "slug" | "can"> | null | undefined) {
  const slug = group?.slug ?? "";
  return useQuery({
    queryKey: bobKey(slug),
    queryFn: async () =>
      dataOf<GroupBob>(await thetaApi.http.GET("/groups/{ref}/bob", { params: { path: { ref: slug } } })),
    enabled: !!slug && (group?.can.readContent ?? false),
    staleTime: 10 * 60 * 1000,
    retry: false,
  });
}

/** The group admins' switch on Indstillinger. */
export function useSetGroupBob(slug: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (enabled: boolean) =>
      dataOf<GroupBob>(
        await thetaApi.http.PUT("/groups/{ref}/bob", { params: { path: { ref: slug } }, body: { enabled } }),
      ),
    onSuccess: (data) => queryClient.setQueryData(bobKey(slug), data),
  });
}

const asleepKey = (groupId: number) => `theta:bob:asleep:${groupId}`;

function readAsleep(groupId: number): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem(asleepKey(groupId)) === "1";
  } catch {
    // Blocked storage throws from the accessor itself: he is simply awake.
    return false;
  }
}

/**
 * "Læg Bob i seng": tucked away in THIS browser, for this group. Nothing about
 * it reaches the server.
 */
export function useBobAsleep(groupId: number): [boolean, (asleep: boolean) => void] {
  const [asleep, setState] = useState(() => readAsleep(groupId));
  const set = useCallback(
    (next: boolean) => {
      setState(next);
      try {
        if (next) window.localStorage.setItem(asleepKey(groupId), "1");
        else window.localStorage.removeItem(asleepKey(groupId));
      } catch {
        /* blocked storage: it holds for this visit only */
      }
    },
    [groupId],
  );
  return [asleep, set];
}
