// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { JoinLeaveBanner } from "../JoinLeaveBanner";
import type { RemotePeer } from "../session";
import type { CallRoster } from "../useCallPeer";

const roster: CallRoster = {
  name: "Naboerne", avatar: null, memberCount: 5, others: [],
  self: { name: "Mig", avatar: null },
  person: (id) => ({ name: ["", "Anna", "Bo", "Cy"][id] ?? `Bruger ${id}`, avatar: null }),
};
const peer = (i: number): RemotePeer => ({
  userId: i, identity: String(i), video: null, audioOn: true, hasMedia: true, speaking: false, lastSpokeAt: 0, joinedAt: i,
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("JoinLeaveBanner", () => {
  it("batches two joins into one banner", () => {
    const { rerender } = render(<JoinLeaveBanner remotes={[]} joined roster={roster} />);
    rerender(<JoinLeaveBanner remotes={[peer(1)]} joined roster={roster} />);
    rerender(<JoinLeaveBanner remotes={[peer(1), peer(2)]} joined roster={roster} />);
    act(() => void vi.advanceTimersByTime(500));
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByText("Anna og Bo deltager nu")).toBeTruthy();
  });

  it("no banner before you joined", () => {
    const { rerender } = render(<JoinLeaveBanner remotes={[peer(1)]} joined={false} roster={roster} />);
    rerender(<JoinLeaveBanner remotes={[peer(1), peer(2)]} joined={false} roster={roster} />);
    act(() => void vi.advanceTimersByTime(500));
    expect(screen.queryByRole("status")).toBeNull();
    // The people already there when you arrive are not news either.
    rerender(<JoinLeaveBanner remotes={[peer(1), peer(2)]} joined roster={roster} />);
    act(() => void vi.advanceTimersByTime(500));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("a leave shows its text, holds, then goes and the next one follows", () => {
    const { rerender } = render(<JoinLeaveBanner remotes={[peer(1), peer(2)]} joined roster={roster} />);
    rerender(<JoinLeaveBanner remotes={[peer(1)]} joined roster={roster} />);
    act(() => void vi.advanceTimersByTime(500));
    expect(screen.getByText("Bo har forladt opkaldet")).toBeTruthy();
    rerender(<JoinLeaveBanner remotes={[peer(1), peer(3)]} joined roster={roster} />);
    act(() => void vi.advanceTimersByTime(2800));
    expect(screen.queryByText("Bo har forladt opkaldet")).toBeNull();
    act(() => void vi.advanceTimersByTime(1000));
    expect(screen.getByText("Cy deltager nu")).toBeTruthy();
  });
});
