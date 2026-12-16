import { useQuery } from "@tanstack/react-query";

import { useApi } from "../dm/hooks";
import { useShell } from "../shell/Shell";
import { verificationKey } from "./gate";

/**
 * `GET /me/verification` for the signed-in account (OSO-1577): the open
 * meeting request, what is kept until the person is verified, Theta's
 * verification. One key (`verificationKey`), so the sheet, the feed's MitID
 * box, the welcome posts and Indstillinger › Verificering share one read.
 * `enabled`: only when the caller has a use for it (a read-only account, a
 * rule announced); never without somebody signed in. No retries: a server
 * from before the rule answers 404, and each caller has its own way on.
 */
export function useMyVerification(enabled: boolean, { refetchOnMount }: { refetchOnMount?: "always" } = {}) {
  const api = useApi();
  const { me } = useShell();
  return useQuery({
    queryKey: verificationKey(me?.id),
    queryFn: async () => (await api.myVerification()).data,
    enabled: !!me && enabled,
    retry: false,
    ...(refetchOnMount ? { refetchOnMount } : {}),
  });
}
