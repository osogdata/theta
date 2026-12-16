import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { useAuthMaybe } from "../auth/AuthProvider";
import { useApi } from "../dm/hooks";
import { ApiError } from "../dm/transport";
import type { UpdateMe } from "./api";

export const profileKey = (id: number) => ["user", id] as const;

/**
 * A profile. Not retried on an ANSWER — a 404 (no such person, D7), a 401, a
 * 429 (retrying spends a budget that is already gone) — only on a transport
 * failure, as the web's `retryUnlessRefused`.
 */
export function useProfile(id: number) {
  const api = useApi();
  return useQuery({
    queryKey: profileKey(id),
    queryFn: async () => (await api.profile(id)).data,
    enabled: id > 0,
    retry: (n, e) => !(e instanceof ApiError && e.status >= 400 && e.status < 500) && n < 2,
  });
}

/**
 * `PATCH /me`, then everything that shows you reads again: the profile, and
 * /me itself so the dock's avatar follows (`refreshMe`; none in fixture mode).
 */
export function useUpdateMe(id: number) {
  const api = useApi();
  const qc = useQueryClient();
  const auth = useAuthMaybe();
  return useCallback(
    async (body: UpdateMe) => {
      await api.updateMe(body);
      await qc.invalidateQueries({ queryKey: profileKey(id) });
      auth?.refreshMe();
    },
    [api, qc, auth, id],
  );
}
