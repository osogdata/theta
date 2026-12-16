"use client";

import { useCallback, useState } from "react";

export type MyPosition =
  | { status: "idle" | "locating" | "denied" | "failed" | "unsupported" }
  | { status: "found"; lat: number; lng: number };

/**
 * NÆR MIG (OSO-2357): the browser's position, asked for when the reader
 * presses the button, and held in this page's memory only: never in the
 * address, the browser's storage or anything sent but the one search. Rounded
 * to about 100 m, which is all a "within 5 km" needs.
 *
 * `locate(then)` calls `then` once the position is in, so a refusal leaves the
 * place that was chosen before.
 */
export function useMyPosition(): [MyPosition, (then?: () => void) => void] {
  const [position, setPosition] = useState<MyPosition>({ status: "idle" });
  const locate = useCallback((then?: () => void) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setPosition({ status: "unsupported" });
      return;
    }
    setPosition({ status: "locating" });
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setPosition({
          status: "found",
          lat: Math.round(p.coords.latitude * 1000) / 1000,
          lng: Math.round(p.coords.longitude * 1000) / 1000,
        });
        then?.();
      },
      // 1 is PERMISSION_DENIED; the rest (unavailable, timeout) are a failure to find.
      (e) => setPosition({ status: e.code === 1 ? "denied" : "failed" }),
      { enableHighAccuracy: false, timeout: 15_000, maximumAge: 5 * 60_000 },
    );
  }, []);
  return [position, locate];
}

/**
 * Whether the browser will hand the position over without asking: a page
 * opened with Nær mig remembered re-asks only then, never with a prompt
 * nobody pressed a button for.
 */
export async function positionAllowed(): Promise<boolean> {
  try {
    const answer = await navigator.permissions?.query({ name: "geolocation" as PermissionName });
    return answer?.state === "granted";
  } catch {
    return false;
  }
}
