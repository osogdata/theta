import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ThetaError } from "@theta/api-client";

const { getMock, book } = vi.hoisted(() => ({ getMock: vi.fn(), book: { current: [] as { id: number; name: string }[] } }));
vi.mock("../useContacts", () => ({ useContactBook: () => book.current }));
vi.mock("@/lib/api/theta", () => ({
  thetaApi: { http: { GET: getMock } },
  pageOf: (r: unknown) => r,
  dataOf: (r: unknown) => r,
}));

import { useUserSearch, useUserSearchState } from "../useUserSearch";

const people = (names: string[], hasMore = false) => ({ items: names.map((name, i) => ({ id: i + 1, name })), hasMore });

function run() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return renderHook(({ t, g }) => useUserSearch(t, g).map((u) => u.name), { wrapper, initialProps: { t: "an", g: 1 } });
}

describe("useUserSearch in a group", () => {
  beforeEach(() => {
    getMock.mockReset();
  });

  it("narrows a complete answer at once, and does not ask again", async () => {
    getMock.mockResolvedValue(people(["Anna Holm", "Annika Friis", "Zita Andersen"]));
    const { result, rerender } = run();
    await waitFor(() => expect(result.current).toHaveLength(3));
    rerender({ t: "anna", g: 1 });
    expect(result.current).toEqual(["Anna Holm"]);
    await new Promise((r) => setTimeout(r, 300));
    expect(result.current).toEqual(["Anna Holm"]);
    expect(getMock).toHaveBeenCalledTimes(1);
  });

  it("shows nobody from an answer with more behind it until the typed name is answered", async () => {
    getMock.mockResolvedValueOnce(people(["Anders Bo", "Anna Holm"], true));
    const { result, rerender } = run();
    await waitFor(() => expect(result.current).toHaveLength(2));
    getMock.mockResolvedValueOnce(people(["Anna Aa", "Anna Holm"]));
    rerender({ t: "anna", g: 1 });
    expect(result.current).toEqual([]);
    await waitFor(() => expect(result.current).toEqual(["Anna Aa", "Anna Holm"]));
  });

  it("never offers an earlier mention's people, or another group's", async () => {
    getMock.mockResolvedValueOnce(people(["Anna Bohr"]));
    const { result, rerender } = run();
    await waitFor(() => expect(result.current).toHaveLength(1));
    getMock.mockReturnValue(new Promise(() => {}));
    rerender({ t: "bo", g: 1 });
    expect(result.current).toEqual([]);
    rerender({ t: "an", g: 2 });
    expect(result.current).toEqual([]);
  });
});

/**
 * OSO-2363 (Kontakter R15): your contacts first among the people you could
 * tag anyway, and never a contact outside the group, not even for the moment
 * before the server answers.
 */
describe("useUserSearch with contacts", () => {
  beforeEach(() => {
    getMock.mockReset();
    book.current = [];
  });

  it("puts a contact the group's answer lists first, and offers no contact it does not list", async () => {
    book.current = [{ id: 3, name: "Zita Andersen" }, { id: 7, name: "Anja Udenfor" }];
    getMock.mockResolvedValue(people(["Anna Holm", "Annika Friis", "Zita Andersen"], true));
    const { result } = run();
    // Anja matches "an", but no answer for this group has listed her yet.
    expect(result.current).toEqual([]);
    // The server ranks contacts first; listed, Zita leads here too.
    await waitFor(() => expect(result.current).toEqual(["Zita Andersen", "Anna Holm", "Annika Friis"]));
  });

  it("shows a contact an earlier answer listed at the keystroke, before the next answer", async () => {
    book.current = [{ id: 3, name: "Zita Andersen" }];
    getMock.mockResolvedValueOnce(people(["Anna Holm", "Annika Friis", "Zita Andersen"], true));
    const { result, rerender } = run();
    await waitFor(() => expect(result.current).toHaveLength(3));
    getMock.mockReturnValue(new Promise(() => {}));
    rerender({ t: "andersen", g: 1 });
    expect(result.current).toEqual(["Zita Andersen"]);
    // Another group's answer does not count.
    rerender({ t: "andersen", g: 2 });
    expect(result.current).toEqual([]);
  });

  it("narrows a complete answer with the contacts first", async () => {
    book.current = [{ id: 2, name: "Annika Friis" }];
    getMock.mockResolvedValue(people(["Anna Holm", "Annika Friis"]));
    const { result, rerender } = run();
    await waitFor(() => expect(result.current).toHaveLength(2));
    rerender({ t: "ann", g: 1 });
    expect(result.current).toEqual(["Annika Friis", "Anna Holm"]);
  });
});

describe("useUserSearchState", () => {
  it("is settled when the group's search fails: nothing more is coming, so a space may close the query", async () => {
    getMock.mockReset().mockRejectedValue(new ThetaError({ code: "rateLimited" as never, message: "I morgen.", status: 429 }));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useUserSearchState("anna", 1), { wrapper });
    expect(result.current.settled).toBe(false);
    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(result.current.users).toEqual([]);
  });
});
