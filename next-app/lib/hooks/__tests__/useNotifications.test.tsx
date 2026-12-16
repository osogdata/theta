import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  bellUnreadKey,
  notificationsKey,
  notificationsOf,
  useDeleteNotification,
  useMarkNotificationRead,
  useMarkNotificationUnread,
  useMarkOpenedRead,
  useNotifications,
  type Notification,
} from "../useNotifications";
import type { Page } from "@theta/api-client";
import type { ReactNode } from "react";

/**
 * WHAT THIS PINS, AND WHY IT IS NEW
 *
 * `lib/__tests__/notificationTypes.test.ts` guarded a MIRROR of the server's
 * integer notification codes, which the frontend needed because it rendered
 * every sentence itself. The mirror, the codes and the 170-line formatter are
 * all gone (§1.12), and the drift they could drift into is gone with them —
 * so that test is deleted rather than moved.
 *
 * What replaces it is coverage of the two things that ARE still the client's
 * job, and neither was covered before:
 *
 *  1. The row's own `text` and `href` are what render. A screen that quietly
 *     started composing its own sentence again would pass every other test.
 *  2. MARK-READ RECONCILES AGAINST `results`. The bulk route answers per-item
 *     statuses instead of failing — an id that is unknown, foreign or already
 *     read is a RESULT, not a 404 — because collapsed batches overlap between
 *     polls. An optimistic update that assumed the whole batch took would
 *     leave the bell showing rows the server never marked.
 */
const meta = { requestId: "req_test" };

function notification(over: Record<string, unknown> = {}) {
  return {
    id: 1,
    notificationType: "reaction",
    isRead: false,
    createdAt: "2026-08-01T10:00:00Z",
    text: "Anna og 3 andre reagerede på dit opslag",
    href: "/grupper/nabolaget/opslag/42",
    template: { key: "reaction.grouped", params: { count: 4 } },
    actor: { id: 2, name: "Anna", avatar: { small: "/s.png", medium: "/m.png", large: "/l.png" } },
    otherActors: [],
    uniqueActorCount: 4,
    groupedIds: [1, 11, 12],
    notificationCount: 4,
    // Three collapsed notifications, one of them still unread — so a single
    // mark-read covers the row, which is the ordinary case these tests pin.
    unreadCount: 1,
    excerpt: null,
    group: { id: 3, slug: "nabolaget", name: "Nabolaget" },
    postId: 42,
    commentId: null,
    can: { markRead: true, delete: true },
    ...over,
  };
}

let readBodies: unknown[] = [];
let unreadBodies: unknown[] = [];
let markResults: { id: number; status: string }[] = [];
let unreadResults: { id: number; status: string }[] = [];

const server = setupServer(
  http.get("/api/v1/notifications", () =>
    HttpResponse.json({
      data: [notification(), notification({ id: 2, groupedIds: [2], text: "Bo kommenterede dit opslag", href: "/opslag/7" })],
      page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 },
      meta,
    })
  ),
  http.post("/api/v1/notifications/read", async ({ request }) => {
    readBodies.push(await request.json());
    return HttpResponse.json({
      data: {
        results: markResults,
        okCount: markResults.filter((r) => r.status !== "not_found").length,
        failedCount: markResults.filter((r) => r.status === "not_found").length,
      },
      meta,
    });
  }),
  http.post("/api/v1/notifications/unread", async ({ request }) => {
    unreadBodies.push(await request.json());
    return HttpResponse.json({
      data: {
        results: unreadResults,
        okCount: unreadResults.filter((r) => r.status !== "not_found").length,
        failedCount: unreadResults.filter((r) => r.status === "not_found").length,
      },
      meta,
    });
  }),
  http.get("/api/v1/me", () => HttpResponse.json({ data: null, meta }))
);

beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  readBodies = [];
  unreadBodies = [];
  markResults = [];
  unreadResults = [];
});
afterAll(() => server.close());

function createWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  };
}

describe("useNotifications", () => {
  it("renders the server's own text and href — the client composes neither", async () => {
    const { result } = renderHook(() => useNotifications(), { wrapper: createWrapper() });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    const rows = notificationsOf(result.current.data);
    expect(rows).toHaveLength(2);
    expect(rows[0].text).toBe("Anna og 3 andre reagerede på dit opslag");
    expect(rows[0].href).toBe("/grupper/nabolaget/opslag/42");
    // The Danish list grammar the frontend used to assemble — "og 3 andre",
    // with its anden/andre split — arrives finished.
    expect(rows[0].template.key).toBe("reaction.grouped");
  });
});

describe("useNotifications({ unreadOnly }) (OSO-1280)", () => {
  it("asks the server for the unread rows, in a list of its own that a mark reaches too", async () => {
    const asked: string[] = [];
    server.use(
      http.get("/api/v1/notifications", ({ request }) => {
        asked.push(new URL(request.url).search);
        return HttpResponse.json({
          data: [notification({ id: 2, groupedIds: [2], unreadCount: 1, notificationCount: 1 })],
          page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 },
          meta,
        });
      }),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const list = renderHook(() => useNotifications({ unreadOnly: true }), { wrapper });
    const mark = renderHook(() => useMarkNotificationRead(), { wrapper });
    await waitFor(() => expect(list.result.current.isSuccess).toBe(true));
    expect(asked).toEqual(["?unreadOnly=true"]);
    // Not the bell's list: that one is the unfiltered first page.
    expect(qc.getQueryData(notificationsKey)).toBeUndefined();

    markResults = [{ id: 2, status: "marked" }];
    await act(() => mark.result.current(2 as never));
    const rows = notificationsOf(
      qc.getQueryData<{ pages: Page<Notification>[] }>([...notificationsKey, "unread"]),
    );
    expect(rows.find((n) => n.id === 2)?.isRead).toBe(true);
  });
});

describe("useNotifications: the long-poll (backend THETA_NOTIFICATIONS_LONG_POLL)", () => {
  /**
   * `?wait=` goes out only after the server has said, with its header, that it
   * holds requests. A server with the flag off, or a build whose strict
   * querystring does not know `wait`, must keep getting today's request.
   */
  async function secondRequest(
    longPollHeader: boolean,
    options: Parameters<typeof useNotifications>[0] = {},
    qc = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  ): Promise<URLSearchParams> {
    const asked: URLSearchParams[] = [];
    server.use(
      http.get("/api/v1/notifications", ({ request }) => {
        const params = new URL(request.url).searchParams;
        asked.push(params);
        const headers = longPollHeader ? { "X-Theta-Long-Poll": "25" } : undefined;
        if (params.get("ifChanged") === "st_1") {
          return HttpResponse.json(
            { data: null, meta: { ...meta, unchanged: true, state: "st_1", pollAfterMs: 1 } },
            { headers },
          );
        }
        return HttpResponse.json(
          {
            data: [notification()],
            page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 },
            meta: { ...meta, state: "st_1", pollAfterMs: 5000 },
          },
          { headers },
        );
      }),
    );
    const { result } = renderHook(() => useNotifications(options), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      ),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    await act(async () => {
      await result.current.refetch();
    });
    expect(asked).toHaveLength(2);
    // The held answer was "unchanged": the rows on screen are the first answer's.
    expect(notificationsOf(result.current.data)).toHaveLength(1);
    return asked[1]!;
  }

  it("adds wait=25 to the ifChanged poll once the server advertises the long-poll", async () => {
    const params = await secondRequest(true);
    expect(params.get("ifChanged")).toBe("st_1");
    expect(params.get("wait")).toBe("25");
  });

  it("sends today's request, with no wait, while the server does not", async () => {
    const params = await secondRequest(false);
    expect(params.get("ifChanged")).toBe("st_1");
    expect(params.has("wait")).toBe(false);
  });

  it("never waits on the bell dropdown's snapshot read (#284), header or not", async () => {
    const params = await secondRequest(true, {
      queryKey: bellUnreadKey,
      snapshot: true,
      unreadOnly: true,
    });
    expect(params.get("ifChanged")).toBe("st_1");
    expect(params.has("wait")).toBe(false);
  });

  it("counts the loaded pages under the caller's queryKey, not the default list's", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // The default Ulæste list holds two pages: counted there, it would not wait.
    const page: Page<Notification> = { items: [], nextCursor: null, prevCursor: null, hasMore: false };
    qc.setQueryData([...notificationsKey, "unread"], { pages: [page, page], pageParams: [null, "c2"] });
    const params = await secondRequest(
      true,
      { queryKey: [...notificationsKey, "unread", "elsewhere"], unreadOnly: true },
      qc,
    );
    expect(params.get("wait")).toBe("25");
  });
});

describe("useMarkNotificationRead", () => {
  /**
   * The assertions read the CACHE rather than a re-rendered hook result: the
   * cache is what every screen renders from, and reading it keeps the test
   * about the reconciliation rather than about when React chooses to flush an
   * observer notification.
   */
  function setup() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    }
    const list = renderHook(() => useNotifications(), { wrapper });
    const mark = renderHook(() => useMarkNotificationRead(), { wrapper });
    const rows = () =>
      notificationsOf(
        qc.getQueryData<{ pages: Page<Notification>[] }>(notificationsKey),
      );
    return { list, mark, rows };
  }

  it("marks a collapsed group as ONE bulk request carrying every grouped id", async () => {
    const { list, mark } = setup();
    await waitFor(() => expect(list.result.current.isSuccess).toBe(true));

    markResults = [
      { id: 1, status: "marked" },
      { id: 11, status: "already_read" },
      { id: 12, status: "marked" },
    ];

    await act(() => mark.result.current(1 as never, [1, 11, 12] as never));

    // ONE request, not one per id — the legacy hook fired three.
    expect(readBodies).toEqual([{ ids: [1, 11, 12] }]);
  });

  it("puts a row back when the server reports it was not marked", async () => {
    const { list, mark, rows } = setup();
    await waitFor(() => expect(list.result.current.isSuccess).toBe(true));

    // The server saw the batch, but this row was not its to mark.
    markResults = [{ id: 1, status: "not_found" }];

    await act(() => mark.result.current(1 as never));

    expect(rows().find((n) => n.id === 1)?.isRead).toBe(false);
  });

  it("keeps a row read when the server confirms it", async () => {
    const { list, mark, rows } = setup();
    await waitFor(() => expect(list.result.current.isSuccess).toBe(true));

    markResults = [{ id: 2, status: "marked" }];

    await act(() => mark.result.current(2 as never));

    expect(rows().find((n) => n.id === 2)?.isRead).toBe(true);
  });

  /**
   * OSO-536. `groupedIds` is capped (at a hundred on the wire, at three here),
   * so a row standing for more unread notifications than it carries ids CANNOT
   * be cleared by one request — the rest were never in the response. The row
   * has to keep saying so instead of going quiet, or the button looks broken.
   */
  it("keeps a row unread when its ids covered only part of it", async () => {
    // Five unread members behind three ids: the shape of a capped row.
    server.use(
      http.get("/api/v1/notifications", () =>
        HttpResponse.json({
          data: [notification({ unreadCount: 5 })],
          page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 },
          meta,
        }),
      ),
    );
    const { list, mark, rows } = setup();
    await waitFor(() => expect(list.result.current.isSuccess).toBe(true));

    markResults = [
      { id: 1, status: "marked" },
      { id: 11, status: "marked" },
      { id: 12, status: "marked" },
    ];

    await act(() => mark.result.current(1 as never, [1, 11, 12] as never));

    expect(rows().find((n) => n.id === 1)?.isRead).toBe(false);
    expect(rows().find((n) => n.id === 1)?.unreadCount).toBe(2);

    // And clicking it again does not shrink it further: the ids are the same
    // ones, the server marks nothing, so the remainder stays where it is.
    markResults = [
      { id: 1, status: "already_read" },
      { id: 11, status: "already_read" },
      { id: 12, status: "already_read" },
    ];

    await act(() => mark.result.current(1 as never, [1, 11, 12] as never));

    expect(rows().find((n) => n.id === 1)?.unreadCount).toBe(2);
  });

  /**
   * `already_read` IS NOT A FAILURE. Collapsed batches overlap between polls,
   * so a batch that finds some of its members already read is the normal case
   * — treating those as misses would leave the row unread and make the bell
   * flicker. Here two of the three members were unread and both were marked,
   * so the row is genuinely clear.
   */
  it("clears a row whose batch found some members already read", async () => {
    server.use(
      http.get("/api/v1/notifications", () =>
        HttpResponse.json({
          data: [notification({ unreadCount: 2 })],
          page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 },
          meta,
        }),
      ),
    );
    const { list, mark, rows } = setup();
    await waitFor(() => expect(list.result.current.isSuccess).toBe(true));

    markResults = [
      { id: 1, status: "marked" },
      { id: 11, status: "already_read" },
      { id: 12, status: "marked" },
    ];

    await act(() => mark.result.current(1 as never, [1, 11, 12] as never));

    expect(rows().find((n) => n.id === 1)?.isRead).toBe(true);
    expect(rows().find((n) => n.id === 1)?.unreadCount).toBe(0);
  });
});

/**
 * OSO-519. The same reconciliation as above, run the other way — and the one
 * assertion that is not a mirror image is the first: the WHOLE collapsed group
 * goes back, because a row that came back holding one unread member of four
 * would be a row nobody can act on.
 */
describe("useMarkNotificationUnread", () => {
  function setup() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    }
    const list = renderHook(() => useNotifications(), { wrapper });
    const mark = renderHook(() => useMarkNotificationRead(), { wrapper });
    const unmark = renderHook(() => useMarkNotificationUnread(), { wrapper });
    const rows = () =>
      notificationsOf(
        qc.getQueryData<{ pages: Page<Notification>[] }>(notificationsKey),
      );
    return { list, mark, unmark, rows };
  }

  /**
   * `can.markRead` is the server's `!allRead`. A row that arrived READ carries
   * `false`; marked unread, it must flip to `true`, or the closed envelope is
   * drawn as a plain mark and the row cannot be marked read again until the
   * next fetch.
   */
  it("makes a row that loaded read markable again once it is marked unread", async () => {
    server.use(
      http.get("/api/v1/notifications", () =>
        HttpResponse.json({
          data: [notification({ id: 3, groupedIds: [3], notificationCount: 1, isRead: true, unreadCount: 0, can: { markRead: false, delete: true } })],
          page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 },
          meta,
        }),
      ),
    );
    const { list, unmark, rows } = setup();
    await waitFor(() => expect(list.result.current.isSuccess).toBe(true));
    expect(rows()[0].can.markRead).toBe(false);

    unreadResults = [{ id: 3, status: "marked" }];
    await act(() => unmark.result.current(3 as never));

    expect(rows()[0].isRead).toBe(false);
    expect(rows()[0].can.markRead).toBe(true);
  });

  it("sends every grouped id in ONE request, like the read it undoes", async () => {
    const { list, unmark } = setup();
    await waitFor(() => expect(list.result.current.isSuccess).toBe(true));

    unreadResults = [
      { id: 1, status: "marked" },
      { id: 11, status: "marked" },
      { id: 12, status: "already_unread" },
    ];

    await act(() => unmark.result.current(1 as never, [1, 11, 12] as never));

    expect(unreadBodies).toEqual([{ ids: [1, 11, 12] }]);
  });

  it("round-trips a row: read, then unread, and it is back where it started", async () => {
    const { list, mark, unmark, rows } = setup();
    await waitFor(() => expect(list.result.current.isSuccess).toBe(true));

    markResults = [{ id: 2, status: "marked" }];
    await act(() => mark.result.current(2 as never));
    expect(rows().find((n) => n.id === 2)?.isRead).toBe(true);
    expect(rows().find((n) => n.id === 2)?.unreadCount).toBe(0);

    unreadResults = [{ id: 2, status: "marked" }];
    await act(() => unmark.result.current(2 as never));
    expect(rows().find((n) => n.id === 2)?.isRead).toBe(false);
    // The marker draws from `unreadCount`, so un-reading must restore it —
    // a row that is unread with a count of 0 shows no dot (OSO-524 × OSO-519).
    expect(rows().find((n) => n.id === 2)?.unreadCount).toBeGreaterThan(0);
  });

  /**
   * `not_found` is the answer for a foreign id AND for one whose type the bell
   * does not list, so the row it optimistically un-read has to go back to read
   * — otherwise the list shows an unread row the server will never confirm.
   */
  it("puts a row back to read when the server reports not_found", async () => {
    const { list, mark, unmark, rows } = setup();
    await waitFor(() => expect(list.result.current.isSuccess).toBe(true));

    markResults = [{ id: 2, status: "marked" }];
    await act(() => mark.result.current(2 as never));

    unreadResults = [{ id: 2, status: "not_found" }];
    await act(() => unmark.result.current(2 as never));

    expect(rows().find((n) => n.id === 2)?.isRead).toBe(true);
  });

  /** `already_unread` is a normal answer, not a miss — it must not roll back. */
  it("leaves an already-unread row unread", async () => {
    const { list, unmark, rows } = setup();
    await waitFor(() => expect(list.result.current.isSuccess).toBe(true));

    unreadResults = [{ id: 1, status: "already_unread" }];
    await act(() => unmark.result.current(1 as never));

    expect(rows().find((n) => n.id === 1)?.isRead).toBe(false);
  });
});

describe("useDeleteNotification (OSO-1640)", () => {
  function setup() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    }
    const list = renderHook(() => useNotifications(), { wrapper });
    const remove = renderHook(() => useDeleteNotification(), { wrapper });
    const rows = () => notificationsOf(qc.getQueryData<{ pages: Page<Notification>[] }>(notificationsKey));
    return { list, remove, rows };
  }

  it("deletes the whole collapsed row in ONE request and takes it off the list", async () => {
    const bodies: unknown[] = [];
    server.use(
      http.post("/api/v1/notifications/delete", async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({
          data: { results: [1, 11, 12].map((id) => ({ id, status: "deleted" })), okCount: 3, failedCount: 0 },
          meta,
        });
      }),
    );
    const { list, remove, rows } = setup();
    await waitFor(() => expect(list.result.current.isSuccess).toBe(true));

    await act(() => remove.result.current(1 as never, [1, 11, 12] as never));

    expect(bodies).toEqual([{ ids: [1, 11, 12] }]);
    expect(rows().map((n) => n.id)).toEqual([2]);
  });

  it("puts the row back and throws when the delete fails", async () => {
    let deleted = false;
    server.use(
      http.post("/api/v1/notifications/delete", () => {
        deleted = true;
        return HttpResponse.json({ error: { code: "internal", message: "nope" }, meta }, { status: 500 });
      }),
    );
    const { list, remove, rows } = setup();
    await waitFor(() => expect(list.result.current.isSuccess).toBe(true));

    await act(async () => {
      await expect(remove.result.current(2 as never, [2] as never)).rejects.toBeDefined();
    });

    expect(deleted).toBe(true);
    await waitFor(() => expect(rows().map((n) => n.id)).toEqual([1, 2]));
  });
});

describe("useMarkOpenedRead (OSO-1051)", () => {
  let meReads = 0;
  function meWithBadge(unread: number) {
    meReads = 0;
    server.use(
      http.get("/api/v1/me", () => {
        meReads++;
        return HttpResponse.json({
          data: { id: 5, badges: { unreadNotificationCount: unread, unreadConversationCount: 0 } },
          meta,
        });
      })
    );
  }

  it("sends the post once per mount while the badge says something is unread", async () => {
    meWithBadge(2);
    const { rerender } = renderHook(() => useMarkOpenedRead({ postId: 42 as never }), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(readBodies).toEqual([{ postId: 42 }]));
    // The badge is read again afterwards — and a fresh target object on a
    // re-render is the same target, so nothing more is sent.
    await waitFor(() => expect(meReads).toBe(2));
    rerender();
    expect(readBodies).toHaveLength(1);
  });

  it("tries a failed mark again the next time the effect runs", async () => {
    meWithBadge(2);
    server.use(
      http.post("/api/v1/notifications/read", async ({ request }) => {
        readBodies.push(await request.json());
        return HttpResponse.json({ error: { code: "internal", message: "x" }, meta }, { status: 500 });
      }, { once: true })
    );
    const { rerender } = renderHook(
      ({ postId }: { postId: number | null }) => useMarkOpenedRead(postId ? { postId: postId as never } : null),
      { wrapper: createWrapper(), initialProps: { postId: 42 as number | null } },
    );
    await waitFor(() => expect(readBodies).toHaveLength(1));
    // A refetch that briefly drops the document re-runs the effect.
    rerender({ postId: null });
    rerender({ postId: 42 });
    await waitFor(() => expect(readBodies).toEqual([{ postId: 42 }, { postId: 42 }]));
  });

  it("sends the event's id for an event page", async () => {
    meWithBadge(1);
    renderHook(() => useMarkOpenedRead({ eventId: 9 as never }), { wrapper: createWrapper() });
    await waitFor(() => expect(readBodies).toEqual([{ eventId: 9 }]));
  });

  it("sends nothing while the badge is empty", async () => {
    meWithBadge(0);
    renderHook(() => useMarkOpenedRead({ postId: 42 as never }), { wrapper: createWrapper() });
    await waitFor(() => expect(meReads).toBe(1));
    expect(readBodies).toEqual([]);
  });

  it("sends nothing before the page has its document", async () => {
    meWithBadge(3);
    renderHook(() => useMarkOpenedRead(null), { wrapper: createWrapper() });
    await waitFor(() => expect(meReads).toBe(1));
    expect(readBodies).toEqual([]);
  });
});
