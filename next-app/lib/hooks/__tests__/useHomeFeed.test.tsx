import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { FeedEntry } from "@theta/api-client";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FeedSort } from "@/lib/feedSort";
import { useFrozenFeedOrder } from "../useFrozenFeedOrder";
import { useHomeFeed, type HomeFeedSeed } from "../useHomeFeed";

const get = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/theta", () => ({
  thetaApi: { http: { GET: get } },
  pollablePageOf: (value: unknown) => value,
}));
vi.mock("@/lib/api/theta-server", () => ({
  thetaServerApi: () => ({ http: { GET: get } }),
}));
import { loadHomeFeed } from "@/lib/api/server-reads";

function entry(id: number, title = "original"): FeedEntry {
  const createdAt = new Date().toISOString();
  return { sortedAt: createdAt, post: { id, title, createdAt } } as FeedEntry;
}
function answer(items: FeedEntry[], nextCursor: string | null = null) {
  return {
    unchanged: false as const, state: "token", pollAfterMs: 2000,
    data: { items, nextCursor, prevCursor: null, hasMore: !!nextCursor },
  };
}
function mount(seed: HomeFeedSeed, client = new QueryClient()) {
  return renderHook((sort: FeedSort) => {
    const feed = useHomeFeed(sort, seed);
    const order = useFrozenFeedOrder(feed.data?.pages.flatMap(p => p.items) ?? [],
      feed.seeded || feed.isFetchedAfterMount, sort);
    return { feed, order };
  }, {
    initialProps: "newest" as FeedSort,
    wrapper: ({ children }: { children: ReactNode }) =>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const params = () => get.mock.lastCall?.[1].params.query;
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); get.mockReset(); });

it("keeps a successful empty seed through the first unchanged poll", async () => {
  const seed = answer([]);
  get.mockResolvedValueOnce(seed).mockResolvedValueOnce({ unchanged: true, pollAfterMs: 4000 });
  const { result } = mount(await loadHomeFeed());
  expect(params()).toEqual({ sort: "newest" });
  await advance(1999);
  expect(get).toHaveBeenCalledTimes(1);
  await advance(1);
  expect(params()).toEqual({ sort: "newest", ifChanged: "token" });
  expect(result.current.feed.data?.pages[0]).toBe(seed.data);
});

it("falls back to a browser read when the server fails", async () => {
  get.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(answer([entry(1)]));
  const { result } = mount(await loadHomeFeed());
  expect(result.current.feed.isLoading).toBe(true);
  await advance(10);
  expect(get).toHaveBeenCalledTimes(2);
  expect(result.current.order.entries).toHaveLength(1);
});

it("freezes the seed before the first changed tick and refreshes card content", async () => {
  const { result } = mount(answer([entry(1), entry(2)]));
  await advance(1000);
  get.mockResolvedValueOnce(answer([entry(3), entry(2), entry(1, "updated")]));
  await advance(1010);
  expect(params()).toEqual({ sort: "newest", ifChanged: "token" });
  const { entries, pendingCount } = result.current.order;
  expect(entries.map(e => e.post.id)).toEqual([1, 2]);
  expect(entries[0].post.title).toBe("updated");
  expect(pendingCount).toBe(1);
});

it("refreshes a warm visit without attaching the server token or freezing stale order", async () => {
  const client = new QueryClient();
  mount(answer([entry(1)]), client).unmount();
  get.mockResolvedValueOnce(answer([entry(2)]));
  const { result } = mount(answer([entry(3)]), client);
  expect(result.current.feed.seeded).toBe(false);
  expect(params()).toEqual({ sort: "newest" });
  await advance(10);
  expect(result.current.order.entries[0].post.id).toBe(2);
});

it("uses the next cursor and reads another sort without the seed", async () => {
  const { result, rerender } = mount(answer([entry(1)], "next"));
  get.mockResolvedValueOnce(answer([entry(2)])).mockResolvedValueOnce(answer([]));
  await act(async () => { await result.current.feed.fetchNextPage(); });
  expect(params()).toEqual({ sort: "newest", cursor: "next" });
  await advance(10);
  expect(result.current.feed.data?.pageParams).toEqual([null, "next"]);
  rerender("recent_comments");
  expect(params()).toEqual({ sort: "recent_comments" });
  expect(result.current.feed.seeded).toBe(false);
});
