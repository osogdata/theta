"use client";

import { useCallback, useState } from "react";

export type MyPosition =
  | { status: "idle" | "locating" | "denied" | "failed" | "unsupported" }
  | { status: "found"; lat: number; lng: number };

type Fix = { lat: number; lng: number };

/**
 * NÆR MIG (OSO-2357): the browser's position, asked for when the reader
 * presses the button, and held in this page's memory only: never in the
 * address, the browser's storage or anything sent but the one search. Rounded
 * to about 100 m, which is all a "within 5 km" needs.
 *
 * `locate(then)` calls `then` once the position is in, so a refusal leaves the
 * place that was chosen before. The third value is the last position found,
 * kept while it is asked for again, so the results it found stay on screen.
 */
export function useMyPosition(): [MyPosition, (then?: () => void) => void, Fix | null] {
  const [position, setPosition] = useState<MyPosition>({ status: "idle" });
  const [fix, setFix] = useState<Fix | null>(null);
  const locate = useCallback((then?: () => void) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setPosition({ status: "unsupported" });
      return;
    }
    setPosition({ status: "locating" });
    navigator.geolocation.getCurrentPosition(
      (p) => {
        const found = {
          lat: Math.round(p.coords.latitude * 1000) / 1000,
          lng: Math.round(p.coords.longitude * 1000) / 1000,
        };
        setPosition({ status: "found", ...found });
        setFix(found);
        then?.();
      },
      // 1 is PERMISSION_DENIED; the rest (unavailable, timeout) are a failure to find.
      (e) => setPosition({ status: e.code === 1 ? "denied" : "failed" }),
      { enableHighAccuracy: false, timeout: 15_000, maximumAge: 5 * 60_000 },
    );
  }, []);
  return [position, locate, fix];
}

/**
 * Whether the browser will hand the position over without asking (`granted`),
 * has been told never to (`denied`), or would ask (`prompt`, and any browser
 * that cannot say): a page opened with Nær mig remembered re-asks only when
 * granted, never with a prompt nobody pressed a button for.
 */
export async function positionPermission(): Promise<"granted" | "denied" | "prompt"> {
  try {
    const answer = await navigator.permissions?.query({ name: "geolocation" as PermissionName });
    return answer?.state === "granted" || answer?.state === "denied" ? answer.state : "prompt";
  } catch {
    return "prompt";
  }
}
