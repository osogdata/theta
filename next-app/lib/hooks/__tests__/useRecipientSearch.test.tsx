import { describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ThetaError } from "@theta/api-client";

const { searchRecipientsMock } = vi.hoisted(() => ({ searchRecipientsMock: vi.fn() }));
vi.mock("@/lib/api/messages", () => ({ searchRecipients: searchRecipientsMock }));

import { useRecipientSearch } from "../useRecipientSearch";

/**
 * OSO-1172: the picker said "Ingen personer fundet" the moment the first
 * letter was typed. `answered` is what it may say "nobody" on: the server's
 * answer to the term in the field — not the pause before asking, not the
 * question on its way, not a failure.
 */
function run(term: string, inGroup?: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return renderHook(({ t }) => useRecipientSearch(t, inGroup), { wrapper, initialProps: { t: term } });
}

describe("useRecipientSearch", () => {
  it("has not answered while the term waits or the search is on its way", async () => {
    let finish: (v: unknown) => void = () => {};
    searchRecipientsMock.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { result } = run("m");
    expect(result.current).toMatchObject({ answered: false, failed: null });
    await waitFor(() => expect(searchRecipientsMock).toHaveBeenCalledWith("m", undefined, false, false, undefined, undefined));
    expect(result.current).toMatchObject({ answered: false, failed: null });

    finish({ items: [], hasMore: false });
    await waitFor(() => expect(result.current.answered).toBe(true));
  });

  it("has not answered a newer term than the one it asked with", async () => {
    searchRecipientsMock.mockResolvedValue({ items: [], hasMore: false });
    const { result, rerender } = run("m");
    await waitFor(() => expect(result.current.answered).toBe(true));
    rerender({ t: "ma" });
    expect(result.current.answered).toBe(false);
  });

  const refusal = (status: number) => new ThetaError({ code: "x" as never, message: "no", status });

  it.each([
    ["no answer at all is the connection", new TypeError("Failed to fetch"), undefined, "offline"],
    ["401 is signed out", refusal(401), undefined, "signedOut"],
    ["404 for a group is no longer in it", refusal(404), "gnf", "noAccess"],
    ["403 for a group is no longer in it", refusal(403), "gnf", "noAccess"],
    ["429 is the server's own sentence", new ThetaError({ code: "rateLimited", message: "Prøv igen i morgen.", status: 429 }), undefined, { said: "Prøv igen i morgen." }],
    ["anything else is Theta's", refusal(400), undefined, "theta"],
    ["our own code throwing is Theta's too", new TypeError("x is undefined"), undefined, "theta"],
  ])("says why a search failed: %s", async (_, error, inGroup, why) => {
    searchRecipientsMock.mockRejectedValue(error);
    const { result } = run("m", inGroup);
    await waitFor(() => expect(result.current.failed).toEqual(why), { timeout: 5000 });
    expect(result.current.answered).toBe(false);
  });

  it("asks with nothing typed only for a picker that browses (Kontakter, OSO-2340)", async () => {
    searchRecipientsMock.mockReset().mockResolvedValue({ items: [], hasMore: false });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    renderHook(() => useRecipientSearch("", undefined, false, false), { wrapper });
    const browsing = renderHook(() => useRecipientSearch("", undefined, false, true, true), { wrapper });
    await waitFor(() => expect(browsing.result.current.answered).toBe(true));
    expect(searchRecipientsMock.mock.calls).toEqual([["", undefined, false, true, undefined, undefined]]);
  });
});
