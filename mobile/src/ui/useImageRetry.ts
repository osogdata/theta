import { useEffect, useState } from "react";

/** How long a failed picture waits before its one retry: 1.5-3 s, spread so a screen's pictures do not all come back at once. */
const retryDelay = () => 1500 + Math.random() * 1500;

/**
 * ONE RETRY FOR A PICTURE THAT FAILED (the web's useImageRetry). Most
 * failures are passing: the edge's per-address limits answer 429 for a few
 * seconds when the server is slow (ThetaEdgeRateLimited, 2026-12-07), and the
 * picture was then gone until the screen was drawn anew. `onError` cannot
 * tell a 429 from a 404, so every failure gets one more try after a short
 * wait, and only the second calls `giveUp`.
 *
 * Per address: a new `uri` starts over. `key` goes on the `<Image>`, so the
 * retry is a new view that asks again.
 */
export function useImageRetry(uri: string | null | undefined, giveUp: () => void) {
  const [state, setState] = useState<{ uri: string | null | undefined; phase: "first" | "waiting" | "retried" }>({ uri, phase: "first" });
  const phase = state.uri === uri ? state.phase : "first";
  useEffect(() => {
    if (phase !== "waiting") return;
    const timer = setTimeout(() => setState({ uri, phase: "retried" }), retryDelay());
    return () => clearTimeout(timer);
  }, [phase, uri]);
  return {
    key: phase === "retried" ? "retry" : "first",
    onError: () => (phase === "first" ? setState({ uri, phase: "waiting" }) : giveUp()),
  };
}
