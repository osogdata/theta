import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClientProvider, QueryClient } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { useMyGroups } from "../hooks/useMyGroups";
import { useV1GroupCount, useV1Groups } from "../hooks/useGroups";
import type { ReactNode } from "react";

/**
 * `useMyGroups` READS THE COLLECTION, NOT A ROUTE OF ITS OWN
 *
 * `GET /theta/my-groups` is `GET /groups?member=me` (§2.14) — the same query
 * the explore list runs, one filter apart, so "my groups" and "all groups" can
 * no longer disagree about what a group document contains.
 *
 * `?sort=personal` is the SERVER'S order (§1.4): the viewer's own, as set in
 * the side menu, then favourites, then the order they were joined in. The hook
 * used to be handed every group in one response and sort them here; under
 * cursor paging that would reorder a partial list, which is the defect D4
 * names.
 */
const requests: { path: string; query: Record<string, string> }[] = [];

function group(id: number, name: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    slug: name.toLowerCase().replace(/\s+/g, "-"),
    name,
    description: null,
    privacyLevel: "public_group",
    welcomeGreeting: null,
    requiresApproval: false,
    applicationQuestions: [],
    memberCount: 42,
    memberCountBasis: "live",
    coverImageUrl: null,
    baseLocation: null,
    parentGroup: null,
    ancestors: [],
    depth: 1,
    audience: null,
    subGroupCount: 0,
    moderationMode: "flag_mode",
    allowAnonymousPosts: false,
    customEmojisEnabled: false,
    customEmojisWhoCanAdd: "admins_only",
    documentsWhoCanUpload: "moderators_only",
    whoCanInvite: "admins",
    documentCount: 0,
    customEmojiCount: 0,
    isFavourite: false,
    unreadCount: 0,
    hiddenTabs: null,
    viewerMembership: {
      status: "active",
      role: "member",
      isFavourite: false,
      showWelcome: false,
    },
    can: {
      readContent: true,
      createPost: true,
      comment: true,
      react: true,
      join: false,
      leave: true,
      moderate: false,
      administer: false,
    },
    pendingCounts: null,
    createdAt: "2024-01-01T00:00:00.000Z",
    ...extra,
  };
}

const server = setupServer(
  http.get("/api/v1/groups", ({ request }) => {
    const url = new URL(request.url);
    requests.push({
      path: url.pathname,
      query: Object.fromEntries(url.searchParams.entries()),
    });
    const cursor = url.searchParams.get("cursor");
    // Two pages, so "the hook walks every page" is actually exercised — a
    // single-page fixture would pass even if it stopped at page one.
    if (!cursor) {
      return HttpResponse.json({
        data: [group(1, "Test Group", { isFavourite: true })],
        page: { nextCursor: "c2", prevCursor: null, hasMore: true },
        meta: { requestId: "t" },
      });
    }
    return HttpResponse.json({
      data: [group(2, "Anden Gruppe")],
      page: { nextCursor: null, prevCursor: null, hasMore: false },
      meta: { requestId: "t" },
    });
  }),
);

beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  requests.length = 0;
});
afterAll(() => server.close());

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  };
}

describe("useMyGroups", () => {
  it("fetches and returns groups", async () => {
    const { result } = renderHook(() => useMyGroups(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(result.current.data).toHaveLength(2);
    expect(result.current.data![0].name).toBe("Test Group");
  });

  it("asks the groups collection with ?member=me and the server's sort", async () => {
    const { result } = renderHook(() => useMyGroups(), {
      wrapper: createWrapper(),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(requests[0].path).toBe("/api/v1/groups");
    expect(requests[0].query.member).toBe("me");
    expect(requests[0].query.sort).toBe("personal");
  });

  /**
   * The regression this exists for: a cursor-paged list read as if it were the
   * whole thing stops at page one, silently, and looks like data rather than a
   * bug. The picker screens that read this hook show every group somebody is
   * in, so the walk is the behaviour, not an optimisation.
   */
  it("walks every page rather than stopping at the first", async () => {
    const { result } = renderHook(() => useMyGroups(), {
      wrapper: createWrapper(),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(requests).toHaveLength(2);
    expect(requests[1].query.cursor).toBe("c2");
    expect(result.current.data!.map((g) => g.name)).toEqual([
      "Test Group",
      "Anden Gruppe",
    ]);
  });
});

describe("Kun offentlige on the wire (OSO-1430)", () => {
  it("sends Anbefalet and public=true to GET /groups when asked, and nothing for public when not", async () => {
    const on = renderHook(() => useV1Groups({ sort: "recommended", publicOnly: true }), { wrapper: createWrapper() });
    await waitFor(() => expect(on.result.current.isSuccess).toBe(true));
    expect(requests[0].query).toMatchObject({ sort: "recommended", public: "true" });

    requests.length = 0;
    const off = renderHook(() => useV1Groups({ sort: "recommended" }), { wrapper: createWrapper() });
    await waitFor(() => expect(off.result.current.isSuccess).toBe(true));
    expect(requests[0].query.public).toBeUndefined();
  });

  it("counts the public groups only with public=true", async () => {
    const counted: Record<string, string>[] = [];
    server.use(
      http.get("/api/v1/group-count", ({ request }) => {
        counted.push(Object.fromEntries(new URL(request.url).searchParams.entries()));
        return HttpResponse.json({ data: { total: 3, withoutLocation: 1 }, meta: { requestId: "t" } });
      }),
    );
    const { result } = renderHook(() => useV1GroupCount(undefined, "strik", { publicOnly: true }), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(counted[0]).toEqual({ q: "strik", public: "true" });
  });
});
