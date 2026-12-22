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

const people = (...names: string[]) => ({ items: names.map((name, i) => ({ id: i + 1, name })), hasMore: false });

function run(group = 1) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return renderHook(({ t, g }) => useUserSearch(t, g).map((u) => u.name), { wrapper, initialProps: { t: "a", g: group } });
}

/** The group's members are asked for as typed (the day's allowance), so the list must hold between letters. */
describe("useUserSearch in a group", () => {
  beforeEach(() => {
    getMock.mockReset();
    getMock.mockResolvedValueOnce(people("Anna Holm", "Asger Lund"));
  });

  it("keeps the last answer, narrowed to what is typed, until the next one", async () => {
    const { result, rerender } = run();
    await waitFor(() => expect(result.current).toEqual(["Anna Holm", "Asger Lund"]));
    let finish: (v: unknown) => void = () => {};
    getMock.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));

    rerender({ t: "ann", g: 1 });
    expect(result.current).toEqual(["Anna Holm"]);
    await waitFor(() => expect(getMock).toHaveBeenCalledTimes(2));
    expect(result.current).toEqual(["Anna Holm"]);

    finish(people("Anna Holm", "Annika Friis"));
    await waitFor(() => expect(result.current).toEqual(["Anna Holm", "Annika Friis"]));
  });

  it("never shows one group's people in another", async () => {
    const { result, rerender } = run();
    await waitFor(() => expect(result.current).toHaveLength(2));
    getMock.mockReturnValue(new Promise(() => {}));
    rerender({ t: "a", g: 2 });
    expect(result.current).toEqual([]);
  });
});
