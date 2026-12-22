import { renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useFrontendMetric } from "../useFrontendMetric";

afterEach(() => { vi.unstubAllGlobals(); });

it("returns a stable recorder, sending only explicit finite samples", () => {
  const send = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("fetch", send);
  const { result, rerender } = renderHook(() => useFrontendMetric("video_startup_seconds"));
  const record = result.current;
  rerender();
  expect(result.current).toBe(record);
  record(NaN);
  record(Infinity);
  expect(send).not.toHaveBeenCalled();
  record(0);
  record(0.5);
  expect(send.mock.calls.map(([, options]) => JSON.parse(options.body))).toEqual([
    { metric: "video_startup_seconds", value: 0 },
    { metric: "video_startup_seconds", value: 0.5 },
  ]);
});
