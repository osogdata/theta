"use client";

import { useCallback } from "react";
import { reportFrontendMetric, type FrontendMetric } from "../api/frontendMetrics";

/**
 * Call the returned function from an event or effect, never during render.
 * Pass an increment for a counter, an absolute value for a gauge, or one
 * sample for a histogram. The API owns the instrument and its allowed range.
 */
export function useFrontendMetric(metric: FrontendMetric) {
  return useCallback((value: number) => {
    if (Number.isFinite(value)) void reportFrontendMetric(metric, value);
  }, [metric]);
}
