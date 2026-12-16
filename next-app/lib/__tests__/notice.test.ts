import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentNotice, holdNotice, NOTICE_MS, releaseNotice, showNotice } from "../notice";

describe("notice", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.runAllTimers();
    vi.useRealTimers();
  });

  it("stays five seconds", () => {
    expect(NOTICE_MS).toBe(5000);
    showNotice("Linket er kopieret");
    vi.advanceTimersByTime(4999);
    expect(currentNotice()?.text).toBe("Linket er kopieret");
    vi.advanceTimersByTime(1);
    expect(currentNotice()).toBeNull();
  });

  it("waits while the pointer is on it, then gets its full time again", () => {
    showNotice("Gemt");
    vi.advanceTimersByTime(4000);
    holdNotice();
    vi.advanceTimersByTime(60_000);
    expect(currentNotice()?.text).toBe("Gemt");
    releaseNotice();
    vi.advanceTimersByTime(NOTICE_MS - 1);
    expect(currentNotice()?.text).toBe("Gemt");
    vi.advanceTimersByTime(1);
    expect(currentNotice()).toBeNull();
  });

  it("does not bring back a notice that has gone", () => {
    showNotice("Gemt");
    vi.advanceTimersByTime(NOTICE_MS);
    releaseNotice();
    expect(currentNotice()).toBeNull();
  });

  it("holds for the time it is asked for, and the next notice is back to five seconds", () => {
    showNotice("Opkaldet er fuldt", undefined, { ms: 8000 });
    vi.advanceTimersByTime(7999);
    expect(currentNotice()?.text).toBe("Opkaldet er fuldt");
    vi.advanceTimersByTime(1);
    expect(currentNotice()).toBeNull();
    showNotice("Gemt");
    vi.advanceTimersByTime(5000);
    expect(currentNotice()).toBeNull();
  });
});
