import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { placeNew, unreadFirst, useBellNotifications } from "../useBellNotifications";
import { bellUnreadKey, useDeleteNotification, useMarkAllNotificationsRead, type Notification } from "../useNotifications";

function row(id: number, isRead: boolean, groupedIds: number[] = [id]) {
  // Higher id, newer: the order the server lists them in.
  return { id, isRead, groupedIds, createdAt: new Date(Date.UTC(2026, 11, 1, id)).toISOString() } as unknown as Notification;
}
const ids = (rows: Notification[]) => rows.map((n) => n.id);

describe("unreadFirst", () => {
  it("puts unread rows first, each part newest first", () => {
    const all = [row(5, true), row(4, false), row(3, true), row(2, false)];
    const { top, rest } = unreadFirst(all, [], new Map());
    expect(ids(top)).toEqual([4, 2]);
    expect(ids(rest)).toEqual([5, 3]);
  });

  it("adds the unread rows the loaded pages do not reach, after the ones they do", () => {
    const all = [row(5, false), row(4, true)];
    const { top } = unreadFirst(all, [row(5, false), row(1, false)], new Map());
    expect(ids(top)).toEqual([5, 1]);
  });

  it("matches a collapsed row on its members, whatever id each list gives it", () => {
    // Under ?unreadOnly=true the group's newest unread member is its id.
    const all = [row(9, false, [9, 8, 7])];
    const { top } = unreadFirst(all, [row(8, false, [8, 7])], new Map());
    expect(ids(top)).toEqual([9]);
  });

  it("keeps a placed row where it was after it is read, and a read one after it is unread", () => {
    const places = new Map([
      [3, true],
      [2, false],
    ]) as unknown as Map<Notification["id"], boolean>;
    const { top, rest } = unreadFirst([row(3, true), row(2, false)], [], places);
    expect(ids(top)).toEqual([3]);
    expect(ids(rest)).toEqual([2]);
  });
});

describe("placeNew", () => {
  it("places only the rows not placed yet, by whether they are read", () => {
    const first = placeNew([row(2, false), row(1, true)], [], new Map());
    expect(first && [...first]).toEqual([
      [2, true],
      [1, false],
    ]);
    // Read since: still placed on top.
    expect(placeNew([row(2, true), row(1, true)], [], first!)).toBeNull();
    const more = placeNew([row(3, false), row(2, true)], [], first!);
    expect(more?.get(3 as unknown as Notification["id"])).toBe(true);
    expect(more?.get(2 as unknown as Notification["id"])).toBe(true);
  });
});

/** The hook against a real cache: what the pure functions above cannot show. */
describe("useBellNotifications", () => {
  const meta = { requestId: "req_test" };
  // A quick poll cadence, so a list that polls would show it within the test.
  const page = (rows: unknown[]) =>
    HttpResponse.json({
      data: rows,
      page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 },
      meta: { ...meta, pollAfterMs: 10 },
    });
  const full = (id: number, isRead: boolean) => ({
    ...row(id, isRead),
    unreadCount: isRead ? 0 : 1,
    notificationCount: 1,
    can: { markRead: !isRead, delete: true },
  });

  let unreadRows: unknown[] = [];
  let gate: Promise<void> = Promise.resolve();
  const server = setupServer(
    http.get("/api/v1/notifications", async ({ request }) => {
      if (!new URL(request.url).searchParams.has("unreadOnly")) return page([full(3, true)]);
      await gate;
      return page(unreadRows);
    }),
    http.post("/api/v1/notifications/delete", () => HttpResponse.json({ data: { results: [] }, meta })),
    http.post("/api/v1/notifications/read", () => HttpResponse.json({ data: { results: [] }, meta })),
    http.get("/api/v1/me", () => HttpResponse.json({ data: null, meta })),
  );
  beforeAll(() => server.listen());
  afterEach(() => server.resetHandlers());
  afterAll(() => server.close());

  function held() {
    let open!: () => void;
    gate = new Promise((resolve) => (open = resolve));
    return open;
  }

  it("draws the read rows only after the unread ones, and never last open's unread list", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const bell = renderHook((open: boolean) => useBellNotifications({ signedIn: true, open, unreadCount: 1 }), {
      wrapper,
      initialProps: false,
    });
    await waitFor(() => expect(ids(bell.result.current.rows)).toEqual([3]));

    // An unread row older than the loaded page: it waits for it, then leads.
    unreadRows = [full(1, false)];
    let release = held();
    bell.rerender(true);
    expect(bell.result.current.waiting).toBe(true);
    expect(ids(bell.result.current.rows)).toEqual([]);
    release();
    await waitFor(() => expect(ids(bell.result.current.rows)).toEqual([1, 3]));
    expect(bell.result.current.waiting).toBe(false);

    // Read elsewhere while closed: the reopened bell does not draw it again.
    bell.rerender(false);
    unreadRows = [];
    release = held();
    bell.rerender(true);
    expect(bell.result.current.waiting).toBe(true);
    expect(ids(bell.result.current.rows)).toEqual([]);
    release();
    await waitFor(() => expect(ids(bell.result.current.rows)).toEqual([3]));
  });

  it("keeps an older unread row in place when it is read while open (the unread list does not poll)", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    unreadRows = [full(1, false)];
    gate = Promise.resolve();
    const bell = renderHook(() => useBellNotifications({ signedIn: true, open: true, unreadCount: 1 }), { wrapper });
    const markAll = renderHook(() => useMarkAllNotificationsRead(), { wrapper });
    await waitFor(() => expect(ids(bell.result.current.rows)).toEqual([1, 3]));

    unreadRows = [];
    await act(() => markAll.result.current());
    // Many poll ticks' worth of time.
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(ids(bell.result.current.rows)).toEqual([1, 3]);
    expect(bell.result.current.rows.every((n) => n.isRead)).toBe(true);
  });

  it("Slet takes the collapsed row out of the unread list too, whatever id it has there", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    qc.setQueryData(bellUnreadKey, {
      pages: [{ items: [row(8, false, [8, 7])], nextCursor: null, prevCursor: null, hasMore: false }],
      pageParams: [null],
    });
    const del = renderHook(() => useDeleteNotification(), { wrapper });
    await act(() => del.result.current(9 as never, [9, 8, 7] as never));
    expect(qc.getQueryData<{ pages: { items: unknown[] }[] }>(bellUnreadKey)?.pages[0].items).toEqual([]);
  });
});
