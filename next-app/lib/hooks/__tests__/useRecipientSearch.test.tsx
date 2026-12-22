import { describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ThetaError } from "@theta/api-client";

const { searchRecipientsMock, book } = vi.hoisted(() => ({ searchRecipientsMock: vi.fn(), book: { current: [] as unknown[] } }));
vi.mock("@/lib/api/messages", () => ({ searchRecipients: searchRecipientsMock }));
vi.mock("../useContacts", () => ({ useContactBook: () => book.current }));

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

  /**
   * OSO-2363 (Kontakter R15): the contacts the term matches show at once, the
   * server's answer fills in below, once each, and a list with its own rules
   * drops a contact its answer left out.
   */
  describe("your contacts first", () => {
    const row = (id: number, name: string, isContact: boolean, sharedGroups: unknown = null) => ({
      id,
      name,
      avatar: { small: "", medium: "", large: "" },
      nameVerified: false,
      sharedGroups,
      isContact,
    });
    const niels = row(1, "Niels Ørbæk Chemnitz", true);
    const lisa = row(2, "Lisa Jensen", true);
    const chemo = row(9, "Chemo Nissen", false);
    const shared = { groups: [], total: 1 };

    function picker(term: string, sharedGroupsOnly = false) {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      );
      return renderHook(() => useRecipientSearch(term, undefined, false, sharedGroupsOnly), { wrapper });
    }

    it("shows a matching contact before the answer, and the answer below it, once each", async () => {
      book.current = [niels, lisa];
      let finish: (v: unknown) => void = () => {};
      searchRecipientsMock.mockReset().mockReturnValue(new Promise((resolve) => (finish = resolve)));
      const { result } = picker("chem ni");
      expect(result.current.results.map((u) => u.id)).toEqual([1]);
      finish({ items: [{ ...niels, sharedGroups: shared }, chemo], hasMore: false });
      await waitFor(() => expect(result.current.results.map((u) => u.id)).toEqual([1, 9]));
      // The server's row, with what only it knows.
      expect(result.current.results[0]!.sharedGroups).toEqual(shared);
    });

    it("reads a group invitation's empty list in the background, so a name typed at once shows its contacts", async () => {
      book.current = [niels, lisa];
      searchRecipientsMock.mockReset().mockImplementation((term: string) =>
        term === "" ? Promise.resolve({ items: [niels], hasMore: false }) : new Promise(() => {}),
      );
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      );
      const { result } = renderHook(() => useRecipientSearch("chem", undefined, false, true, false, undefined, undefined, true), { wrapper });
      expect(result.current.results).toEqual([]);
      await waitFor(() => expect(result.current.results.map((u) => u.id)).toEqual([1]));
      expect(searchRecipientsMock).toHaveBeenCalledWith("", undefined, false, true, undefined, undefined);
      book.current = [];
    });

    it("reads it once per mount and lists nobody from it until the empty field is asked for", async () => {
      book.current = [niels, lisa];
      searchRecipientsMock.mockReset().mockResolvedValue({ items: [niels], hasMore: false });
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      );
      const { result, rerender } = renderHook(() => useRecipientSearch("", undefined, false, true, false, undefined, undefined, true), { wrapper });
      await waitFor(() => expect(searchRecipientsMock).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(qc.isFetching()).toBe(0));
      rerender();
      rerender();
      expect(searchRecipientsMock).toHaveBeenCalledTimes(1);
      // Not asked (`browse` false): the list the picker draws stays empty.
      expect(result.current.results).toEqual([]);
      book.current = [];
    });

    it("drops a contact a complete answer left out, in Ny besked too", async () => {
      book.current = [niels, lisa];
      searchRecipientsMock.mockReset().mockResolvedValue({ items: [chemo], hasMore: false });
      const message = picker("chem");
      expect(message.result.current.results.map((u) => u.id)).toEqual([1]);
      await waitFor(() => expect(message.result.current.answered).toBe(true));
      expect(message.result.current.results.map((u) => u.id)).toEqual([9]);
      book.current = [];
    });

    it("shows a group invitation no contact its answers have not offered, not before them, nor when they fail", async () => {
      book.current = [niels, lisa];
      searchRecipientsMock.mockReset().mockRejectedValue(new TypeError("Failed to fetch"));
      const failing = picker("chem", true);
      expect(failing.result.current.results).toEqual([]);
      await waitFor(() => expect(failing.result.current.failed).toBe("offline"), { timeout: 5000 });
      expect(failing.result.current.results).toEqual([]);

      // Offered once (the list as it opens), a contact shows at the keystroke after.
      searchRecipientsMock.mockReset().mockResolvedValueOnce({ items: [niels], hasMore: false });
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      );
      const invite = renderHook(({ t }) => useRecipientSearch(t, undefined, false, true, true), { wrapper, initialProps: { t: "" } });
      await waitFor(() => expect(invite.result.current.answered).toBe(true));
      searchRecipientsMock.mockReturnValue(new Promise(() => {}));
      invite.rerender({ t: "chem" });
      expect(invite.result.current.results.map((u) => u.id)).toEqual([1]);
      book.current = [];
    });
  });
});
