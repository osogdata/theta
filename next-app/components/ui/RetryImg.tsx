"use client";

import { useEffect, useState, type ImgHTMLAttributes, type ReactNode } from "react";
import { cn } from "./cn";

/** How long a failed picture waits before its one retry: 1.5-3 s, spread so a page's pictures do not all come back at once. */
const retryDelay = () => 1500 + Math.random() * 1500;

/**
 * ONE RETRY FOR A PICTURE THAT FAILED. Most failures are passing: the edge's
 * per-address limits answer 429 for a few seconds when the server is slow
 * (ThetaEdgeRateLimited, 2026-12-07), and the picture was then gone until the
 * page was opened again. An `<img>` cannot tell a 429 from a 404, so every
 * failure gets one more try after a short wait, and only the second is final.
 *
 * Per address: a new `src` starts over. `key` goes on the `<img>`, so the
 * retry is a new element that asks again; `waiting` hides the failed one
 * (no broken-picture icon or alt text in the meantime).
 */
export function useImageRetry(src: string | null | undefined, giveUp: () => void) {
  const [state, setState] = useState<{ src: string | null | undefined; phase: "first" | "waiting" | "retried" }>({ src, phase: "first" });
  const phase = state.src === src ? state.phase : "first";
  useEffect(() => {
    if (phase !== "waiting") return;
    const timer = setTimeout(() => setState({ src, phase: "retried" }), retryDelay());
    return () => clearTimeout(timer);
  }, [phase, src]);
  return {
    key: phase === "retried" ? "retry" : "first",
    waiting: phase === "waiting",
    onError: () => (phase === "first" ? setState({ src, phase: "waiting" }) : giveUp()),
  };
}

/**
 * An `<img>` with one retry (`useImageRetry`), then `fallback` — a group's
 * initials, the cover's colour — or nothing.
 */
export function RetryImg({
  src,
  alt,
  fallback = null,
  className,
  ...rest
}: Omit<ImgHTMLAttributes<HTMLImageElement>, "src" | "alt" | "onError"> & { src: string; alt: string; fallback?: ReactNode }) {
  const [failed, setFailed] = useState<string | null>(null);
  const retry = useImageRetry(src, () => setFailed(src));
  if (failed === src) return <>{fallback}</>;
  return <img key={retry.key} {...rest} src={src} alt={alt} className={cn(className, retry.waiting && "invisible")} onError={retry.onError} />;
}
