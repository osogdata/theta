// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useAutoHide } from "../useAutoHide";
import { AUTO_HIDE_MS } from "../constants";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("useAutoHide", () => {
  it("hides after 5 s when enabled", () => {
    const { result } = renderHook(() => useAutoHide(true));
    expect(result.current.visible).toBe(true);
    act(() => void vi.advanceTimersByTime(AUTO_HIDE_MS - 1));
    expect(result.current.visible).toBe(true);
    act(() => void vi.advanceTimersByTime(1));
    expect(result.current.visible).toBe(false);
  });

  it("never hides when disabled", () => {
    const { result } = renderHook(() => useAutoHide(false));
    act(() => void vi.advanceTimersByTime(AUTO_HIDE_MS * 3));
    expect(result.current.visible).toBe(true);
  });

  it("toggle shows again, and a key press shows it", () => {
    const { result } = renderHook(() => useAutoHide(true));
    act(() => void vi.advanceTimersByTime(AUTO_HIDE_MS));
    expect(result.current.visible).toBe(false);
    act(() => result.current.toggle());
    expect(result.current.visible).toBe(true);
    act(() => void vi.advanceTimersByTime(AUTO_HIDE_MS));
    expect(result.current.visible).toBe(false);
    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" })));
    expect(result.current.visible).toBe(true);
  });
});
