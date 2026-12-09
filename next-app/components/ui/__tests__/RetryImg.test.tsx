import { describe, it, expect, vi, afterEach } from "vitest";
import { act, fireEvent, render } from "@testing-library/react";
import { RetryImg } from "../RetryImg";

/** A failed picture gets one more try after a short wait (a passing 429), then its fallback. */
describe("RetryImg", () => {
  afterEach(() => vi.useRealTimers());

  it("asks again once after a failure, then shows the fallback", () => {
    vi.useFakeTimers();
    const { container, getByText } = render(<RetryImg src="/cover.png" alt="" fallback={<span>AB</span>} />);
    const first = container.querySelector("img")!;
    fireEvent.error(first);
    expect(first.className).toContain("invisible");
    act(() => vi.advanceTimersByTime(1400));
    expect(container.querySelector("img")).toBe(first);
    act(() => vi.advanceTimersByTime(1600));
    const second = container.querySelector("img")!;
    expect(second).not.toBe(first);
    expect(second.className).not.toContain("invisible");
    fireEvent.error(second);
    expect(container.querySelector("img")).toBeNull();
    getByText("AB");
  });

  it("starts over for a new address", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(<RetryImg src="/a.png" alt="" />);
    fireEvent.error(container.querySelector("img")!);
    act(() => vi.advanceTimersByTime(3000));
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).toBeNull();
    rerender(<RetryImg src="/b.png" alt="" />);
    const img = container.querySelector("img")!;
    expect(img).toHaveAttribute("src", "/b.png");
    fireEvent.error(img);
    expect(container.querySelector("img")).not.toBeNull();
  });
});
