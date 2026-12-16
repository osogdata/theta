import { useQuery } from "@tanstack/react-query";
import { useRef } from "react";
import { INCOMING_POLL_MS } from "./constants";
import { getCall, getIncomingCall, type Call } from "./api";

const visible = () => typeof document !== "undefined" && document.visibilityState === "visible";

/**
 * The call ringing this person now, or null. Polled only while the tab is
 * visible, carrying the `ifChanged` token; an `unchanged` answer keeps the
 * previous data. Mount it ONCE (CallProvider): the token lives in this hook,
 * so a second caller would send a stale token against the shared query.
 */
export function useIncomingCall(enabled: boolean): Call | null {
  const token = useRef<string | undefined>(undefined);
  const last = useRef<Call | null>(null);
  const query = useQuery({
    queryKey: ["calls", "incoming"],
    enabled,
    queryFn: async () => {
      const res = await getIncomingCall(token.current);
      token.current = res.state ?? undefined;
      if (!res.unchanged) last.current = res.data;
      return last.current;
    },
    refetchInterval: () => (visible() ? INCOMING_POLL_MS : (false as const)),
    refetchIntervalInBackground: false,
  });
  return enabled ? (query.data ?? null) : null;
}

/** One read of a call, for thread items and the lobby. No polling. */
export function useCallDetail(callId: number | null) {
  return useQuery({
    queryKey: ["calls", "detail", callId],
    enabled: callId !== null,
    queryFn: async () => {
      const res = await getCall(callId as number);
      return res.unchanged ? null : res.data;
    },
    staleTime: 30_000,
  });
}
