// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { Call } from "../api";

const m = vi.hoisted(() => ({ getIncomingCall: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: m.replace }), usePathname: () => "/feed" }));
vi.mock("../api", async (orig) => ({ ...(await orig<typeof import("../api")>()), getIncomingCall: m.getIncomingCall }));

import { useIncomingRing } from "../useIncomingRing";

const theCall = { id: 3, conversationId: 7, expiresAt: new Date(Date.now() + 60_000).toISOString() } as Call;
const answer = (data: Call | null) => ({ unchanged: false, data, state: "t", pollAfterMs: null });

function setup(enabled = true) {
  const onRing = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  renderHook(() => useIncomingRing(enabled, onRing), { wrapper });
  return onRing;
}

beforeEach(() => {
  m.getIncomingCall.mockReset();
  m.replace.mockReset();
  window.history.replaceState({}, "", "/feed");
});

describe("useIncomingRing", () => {
  it("reports a poll hit", async () => {
    m.getIncomingCall.mockResolvedValue(answer(theCall));
    const onRing = setup();
    await waitFor(() => expect(onRing).toHaveBeenCalledWith(theCall, undefined));
  });

  it("does nothing when disabled", async () => {
    const onRing = setup(false);
    await new Promise((r) => setTimeout(r, 30));
    expect(m.getIncomingCall).not.toHaveBeenCalled();
    expect(onRing).not.toHaveBeenCalled();
  });

  it("a service worker ring message fetches the call and passes the caller's name", async () => {
    m.getIncomingCall.mockResolvedValue(answer(null));
    const listeners: Array<(e: MessageEvent) => void> = [];
    const sw = { addEventListener: (_: string, fn: (e: MessageEvent) => void) => listeners.push(fn), removeEventListener: vi.fn() };
    Object.defineProperty(navigator, "serviceWorker", { value: sw, configurable: true });
    const onRing = setup();
    await waitFor(() => expect(m.getIncomingCall).toHaveBeenCalled());
    m.getIncomingCall.mockResolvedValue(answer(theCall));
    await act(async () => {
      for (const fn of listeners)
        fn({ data: { type: "theta.call_ring", call: { call_id: 3, caller: { name: "Bo" } } } } as MessageEvent);
    });
    await waitFor(() => expect(onRing).toHaveBeenCalledWith(theCall, "Bo"));
    Object.defineProperty(navigator, "serviceWorker", { value: undefined, configurable: true });
  });

  it("a service worker ring whose call has run out by this clock is dropped", async () => {
    m.getIncomingCall.mockResolvedValue(answer(null));
    const listeners: Array<(e: MessageEvent) => void> = [];
    const sw = { addEventListener: (_: string, fn: (e: MessageEvent) => void) => listeners.push(fn), removeEventListener: vi.fn() };
    Object.defineProperty(navigator, "serviceWorker", { value: sw, configurable: true });
    try {
      const onRing = setup();
      await waitFor(() => expect(m.getIncomingCall).toHaveBeenCalled());
      const late = { ...theCall, expiresAt: new Date(Date.now() - 1000).toISOString() } as Call;
      m.getIncomingCall.mockResolvedValue(answer(late));
      await act(async () => {
        for (const fn of listeners) fn({ data: { type: "theta.call_ring", call: { call_id: 3 } } } as MessageEvent);
      });
      await new Promise((r) => setTimeout(r, 30));
      expect(onRing).not.toHaveBeenCalledWith(late, undefined);
    } finally {
      Object.defineProperty(navigator, "serviceWorker", { value: undefined, configurable: true });
    }
  });

  it("?opkald= fetches once and strips only that parameter", async () => {
    window.history.replaceState({}, "", "/feed?opkald=3&a=b");
    m.getIncomingCall.mockResolvedValue(answer(theCall));
    setup();
    await waitFor(() => expect(m.replace).toHaveBeenCalledWith("/feed?a=b"));
  });
});
