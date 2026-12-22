import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));
vi.mock("@/lib/api/theta", () => ({
  thetaApi: { http: { GET: getMock } },
  pageOf: (r: unknown) => r,
  dataOf: (r: unknown) => r,
}));

import { useUserSearch } from "../useUserSearch";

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
