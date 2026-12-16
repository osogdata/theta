"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { getIncomingCall, type Call } from "./api";
import { useIncomingCall } from "./useCallQueries";

/**
 * Where a ring can come from: the poll, a push the service worker handed to
 * this tab (`theta.call_ring`), or a tapped notification (`?opkald=`). Each
 * reports through `onRing`, which decides whether to show it. A push or a tap
 * re-reads `/me/incoming-call`, so the call shown is always the server's.
 * `name` is the caller's, when the push carried it. `idle` is "no session in
 * this tab": a polled ring turned away during a call is offered again when the
 * session goes, as the poll's answer may never change.
 */
export function useIncomingRing(
  enabled: boolean,
  onRing: (call: Call, name?: string) => void,
  idle = true,
): void {
  const router = useRouter();
  const pathname = usePathname();
  const polled = useIncomingCall(enabled);
  const onRingRef = useRef(onRing);
  useEffect(() => {
    onRingRef.current = onRing;
  });

  useEffect(() => {
    if (polled && idle) onRingRef.current(polled, undefined);
  }, [polled, idle]);

  useEffect(() => {
    if (!enabled) return;
    // `typeof`, not a truthiness test: see ServiceWorkerNavigation (OSO-1220).
    const worker = navigator.serviceWorker;
    if (typeof worker !== "object" || worker === null) return;
    function onMessage(event: MessageEvent) {
      const data = event.data as { type?: unknown; call?: { caller?: { name?: unknown } } } | null;
      if (typeof data !== "object" || data === null || data.type !== "theta.call_ring") return;
      const name = data.call?.caller?.name;
      void getIncomingCall()
        .then((res) => {
          // A push can arrive late: one that has run out by this clock is dropped.
          if (res.unchanged || !res.data || Date.parse(res.data.expiresAt) <= Date.now()) return;
          onRingRef.current(res.data, typeof name === "string" ? name : undefined);
        })
        .catch(() => {});
    }
    worker.addEventListener("message", onMessage);
    return () => worker.removeEventListener("message", onMessage);
  }, [enabled]);

  // A tapped notification lands on `?opkald=<id>`: look once, then drop it.
  useEffect(() => {
    if (!enabled) return;
    const params = new URLSearchParams(window.location.search);
    if (!params.has("opkald")) return;
    params.delete("opkald");
    const rest = params.toString();
    router.replace(rest ? `${pathname}?${rest}` : pathname);
    void getIncomingCall()
      .then((res) => {
        if (!res.unchanged && res.data) onRingRef.current(res.data, undefined);
      })
      .catch(() => {});
  }, [enabled, pathname, router]);
}
