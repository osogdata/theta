import { describe, it, expect, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useDismissable } from "../useDismissable";

function fireMouseDown(target: EventTarget) {
  const event = new MouseEvent("mousedown", { bubbles: true });
  Object.defineProperty(event, "target", { value: target, writable: false });
  document.dispatchEvent(event);
}

describe("useDismissable", () => {
  it("dismisses on a mousedown outside the ref'd element", () => {
    const onDismiss = vi.fn();
    const { result } = renderHook(() => useDismissable<HTMLDivElement>(true, onDismiss));
    const inside = document.createElement("div");
    Object.defineProperty(result.current, "current", { value: inside, writable: true });
    document.body.appendChild(inside);

    const outside = document.createElement("div");
    document.body.appendChild(outside);

    act(() => fireMouseDown(outside));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  function dismissBeforeClick() {
    const dismiss = vi.fn();
    const { result, unmount } = renderHook(() => useDismissable<HTMLDivElement>(true, dismiss, { swallowOutside: true }));
    result.current.current = document.createElement("div");
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
    expect(dismiss).toHaveBeenCalledOnce();
    unmount();
  }

  function clickBody() {
    return document.body.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  }

  it("swallows only the matching click after unmount", () => {
    dismissBeforeClick();
    expect(document.documentElement.dispatchEvent(new MouseEvent("click", { cancelable: true }))).toBe(true);
    expect(clickBody()).toBe(false);
    expect(clickBody()).toBe(true);
  });

  it("expires the listener on the original document even after DOM teardown", () => {
    vi.useFakeTimers();
    try {
      dismissBeforeClick();
      vi.stubGlobal("document", undefined);
      vi.advanceTimersByTime(600);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
    expect(clickBody()).toBe(true);
  });

  it("does not dismiss on a mousedown inside the ref'd element", () => {
    const onDismiss = vi.fn();
    const { result } = renderHook(() => useDismissable<HTMLDivElement>(true, onDismiss));
    const inside = document.createElement("div");
    const child = document.createElement("span");
    inside.appendChild(child);
    document.body.appendChild(inside);
    Object.defineProperty(result.current, "current", { value: inside, writable: true });

    act(() => fireMouseDown(child));
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("puts focus back on the trigger it is given, when Escape closes it", () => {
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    const onDismiss = vi.fn();
    renderHook(() =>
      useDismissable<HTMLDivElement>(true, onDismiss, { returnFocus: { current: trigger } }),
    );

    act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(trigger);
  });

  it("leaves the caret where it is when Escape is pressed while typing elsewhere", () => {
    const trigger = document.createElement("button");
    const elsewhere = document.createElement("input");
    document.body.append(trigger, elsewhere);
    elsewhere.focus();
    const onDismiss = vi.fn();
    renderHook(() =>
      useDismissable<HTMLDivElement>(true, onDismiss, { returnFocus: { current: trigger } }),
    );

    act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(elsewhere);
  });

  it("closes only the dropdown opened last, one Escape at a time", () => {
    const first = vi.fn();
    const second = vi.fn();
    const a = renderHook(() => useDismissable<HTMLDivElement>(true, first));
    renderHook(() => useDismissable<HTMLDivElement>(true, second));

    act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    a.unmount();
  });

  it("can leave outside clicks alone and still answer Escape", () => {
    const onDismiss = vi.fn();
    renderHook(() => useDismissable<HTMLDivElement>(true, onDismiss, { outside: false }));
    act(() => fireMouseDown(document.body));
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("dismisses on Escape by default", () => {
    const onDismiss = vi.fn();
    renderHook(() => useDismissable<HTMLDivElement>(true, onDismiss));

    act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  /**
   * AND MARKS IT HANDLED, BEFORE ANYTHING ELSE ON `document` SEES IT.
   *
   * `Dialog` closes on any Escape that reaches it un-`preventDefault()`ed, and
   * its listener is registered when the dialog opens — before the dropdown
   * inside it exists. Bubble-phase order would therefore give the dialog the
   * key first and close it under an open dropdown; the capture-phase listener
   * plus the flag is what makes the innermost open thing the only one that
   * answers.
   */
  it("marks the Escape it answered as handled, ahead of a document listener", () => {
    const onDismiss = vi.fn();
    const behind = vi.fn();
    // Registered FIRST, as the dialog underneath would be.
    document.addEventListener("keydown", behind);
    try {
      renderHook(() => useDismissable<HTMLDivElement>(true, onDismiss));
      const target = document.createElement("button");
      document.body.appendChild(target);

      act(() => {
        target.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
      });

      expect(onDismiss).toHaveBeenCalledTimes(1);
      expect(behind).toHaveBeenCalledTimes(1);
      expect(behind.mock.calls[0]![0].defaultPrevented).toBe(true);
    } finally {
      document.removeEventListener("keydown", behind);
    }
  });

  it("does not listen for Escape when escape: false", () => {
    const onDismiss = vi.fn();
    renderHook(() => useDismissable<HTMLDivElement>(true, onDismiss, { escape: false }));

    act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("does nothing while closed", () => {
    const onDismiss = vi.fn();
    renderHook(() => useDismissable<HTMLDivElement>(false, onDismiss));

    act(() => fireMouseDown(document.body));
    act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("reads the latest onDismiss without needing it memoized", () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderHook(
      ({ onDismiss }: { onDismiss: () => void }) => useDismissable<HTMLDivElement>(true, onDismiss),
      { initialProps: { onDismiss: first } },
    );

    rerender({ onDismiss: second });
    act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});
