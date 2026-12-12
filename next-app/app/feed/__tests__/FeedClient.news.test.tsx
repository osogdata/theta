import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, cleanup, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import FeedClient from "../FeedClient";
import { NewsRoute } from "@/experiments/news/FeedTabs";

/**
 * THE NEWS EXPERIMENT, SEEN FROM THE FEED (OSO-1075). It is active only when
 * `/me` lists it in `enabledExperiments` (granted AND switched on, server-side).
 *
 * Off (everybody's default) the feed must be the feed without the feature: no
 * tabs, and no `GET /news`, `/news/prefs` or `/news/sources`, whatever an older
 * per-browser opt-in left in storage, and whatever the address (OSO-1119:
 * `/feed/nyheder` too). Active, the tabs are links, Grupper on `/feed` (which
 * asks nothing of news) and Nyheder on `/feed/nyheder`. The news queries are
 * REAL here and only the transport is mocked, so "no request" means no request.
 */

// The "Nyheder fra Theta" card reads its own endpoint; ThetaNewsFeedCard.test.tsx is its test (OSO-2326).
vi.mock("@/components/thetaNews/ThetaNewsFeedCard", () => ({ ThetaNewsFeedCard: () => null, useThetaNewsCardSettled: () => true }));
vi.mock("next/link", () => ({
  __esModule: true,
  // `scroll` is the router's, not the anchor's.
  default: ({ href, children, scroll, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => {
    void scroll;
    return <a href={href} {...rest}>{children}</a>;
  },
}));
let mockPath = "/feed";
const replace = vi.fn();
vi.mock("next/navigation", () => ({ usePathname: () => mockPath, useRouter: () => ({ push: vi.fn(), replace }) }));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
// `undefined` is `/me` still loading, or failed with `mockMeFailed`.
let mockMe: { experiments: string[]; enabledExperiments: string[] } | undefined;
let mockMeFailed = false;
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: { id: 7, name: "Niels" }, isLoading: false }),
  useMe: () =>
    mockMe === undefined
      ? { data: undefined, isLoading: !mockMeFailed, isError: mockMeFailed }
      : { data: { id: 7, ...mockMe }, isLoading: false },
}));
// A link elsewhere on the page on its way (a group, a post), as `NavigationPending` reports it.
let mockIncoming: string | null = null;
vi.mock("@/components/NavigationPendingContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/NavigationPendingContext")>()),
  usePendingNavigation: () => mockIncoming,
}));
vi.mock("@/lib/hooks/useSignedIn", () => ({ useSignedIn: () => true }));
vi.mock("@/lib/hooks/useMyGroups", () => ({
  useMyGroups: () => ({ data: [{ id: 1 }], isLoading: false }),
}));
vi.mock("@/lib/hooks/useHomeFeed", () => ({
  useHomeFeed: () => ({
    data: { pages: [{ items: [] }] },
    isFetchedAfterMount: true,
    fetchNextPage: vi.fn(),
    hasNextPage: false,
    isFetchingNextPage: false,
    isLoading: false,
    isError: false,
  }),
}));
vi.mock("@/lib/hooks/useFrozenFeedOrder", () => ({
  useFrozenFeedOrder: () => ({
    entries: [{ post: { id: 1 } }],
    pendingCount: 0,
    reveal: vi.fn(),
  }),
}));
vi.mock("@/components/PostCard", () => ({
  PostCard: ({ post }: { post: { id: number } }) => <article>opslag {post.id}</article>,
}));
vi.mock("@/components/SideMenu", () => ({ SideMenu: () => null }));
vi.mock("@/components/FeedAside", () => ({ FeedAside: () => null }));
vi.mock("@/components/ProfileCompletionNudge", () => ({ ProfileCompletionNudge: () => null }));

const PAGE = { nextCursor: null, prevCursor: null, hasMore: false };
const ok = (data: unknown) => ({
  data: { data, page: PAGE, meta: { requestId: "r" } },
  response: new Response(null, { status: 200 }),
});
const mockGET = vi.fn<(path: string, init?: unknown) => Promise<ReturnType<typeof ok>>>(async (path) =>
  path === "/news/prefs"
    ? ok({
        kommuner: ["kommune:0740"],
        mutedSourceIds: [],
        chips: [
          { kind: "local", kommuner: ["kommune:0740"], sourceIds: ["tvmidtvest"] },
          { kind: "national", kommuner: [], sourceIds: ["dr"] },
          { kind: "all", kommuner: [], sourceIds: ["dr", "tvmidtvest"] },
        ],
      })
    : path === "/news/sources"
      ? ok([{ id: "tvmidtvest", name: "TV MIDTVEST", kind: "press", coverage: "local", iconUrl: "https://icons.example/tvmidtvest.png" }])
      : ok([
          {
            id: 1,
            sourceId: "tvmidtvest",
            url: "https://tvmidtvest.dk/a",
            title: "En overskrift",
            summary: null,
            imageUrl: null,
            publishedAt: "2026-10-20T08:00:00Z",
            updatedAt: null,
          },
        ]),
);
vi.mock("@/lib/api/theta", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/theta")>()),
  thetaApi: { http: { GET: (path: string, init?: unknown) => mockGET(path, init) } },
}));

function renderFeed() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <FeedClient recentDays={[]} />
      {mockPath === "/feed/nyheder" && <NewsRoute />}
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  mockGET.mockClear();
  replace.mockClear();
  mockPath = "/feed";
  mockMeFailed = false;
  mockIncoming = null;
  mockMe = { experiments: ["news"], enabledExperiments: ["news"] };
});

async function expectPlainFeed() {
  // Let every mount effect and any would-be query settle.
  await new Promise((r) => setTimeout(r, 20));
  expect(screen.queryByRole("navigation", { name: "Feed" })).toBeNull();
  expect(screen.getByText("opslag 1")).toBeVisible();
  expect(mockGET).not.toHaveBeenCalled();
}

describe("the feed with the news experiment", () => {
  it("granted but not switched on: no tabs and no news request, whatever an old opt-in left behind", async () => {
    mockMe = { experiments: ["news"], enabledExperiments: [] };
    localStorage.setItem("theta:experiment:news", "on");
    renderFeed();
    await expectPlainFeed();
  });

  it("no tabs and no news request while /me has not answered", async () => {
    mockMe = undefined;
    renderFeed();
    await expectPlainFeed();
  });

  it("not switched on, /feed/nyheder: the plain feed, no news request, and on to /feed", async () => {
    mockMe = { experiments: ["news"], enabledExperiments: [] };
    mockPath = "/feed/nyheder";
    renderFeed();
    await expectPlainFeed();
    expect(replace).toHaveBeenCalledWith("/feed");
  });

  it("/feed/nyheder waits for /me before sending anyone away", async () => {
    mockMe = undefined;
    mockPath = "/feed/nyheder";
    renderFeed();
    await expectPlainFeed();
    expect(replace).not.toHaveBeenCalled();
  });

  it("/feed/nyheder keeps the reader when /me fails: no answer is not a no", async () => {
    mockMe = undefined;
    mockMeFailed = true;
    mockPath = "/feed/nyheder";
    renderFeed();
    await new Promise((r) => setTimeout(r, 20));
    expect(replace).not.toHaveBeenCalled();
  });

  it("on, /feed/nyheder, a link away on its way: Nyheder stays the tab, the feed stays hidden", async () => {
    mockPath = "/feed/nyheder";
    mockIncoming = "/g/12345";
    renderFeed();
    expect(screen.getByRole("link", { name: "Nyheder" })).toHaveAttribute("aria-current", "page");
    expect(await screen.findByText("En overskrift")).toBeInTheDocument();
    expect(screen.getByText("opslag 1")).not.toBeVisible();
  });

  it("on, /feed: Grupper is the current tab, the feed as it is, and nothing is asked of news", async () => {
    renderFeed();
    const tabs = screen.getByRole("navigation", { name: "Feed" });
    expect(within(tabs).getByRole("link", { name: "Grupper" })).toHaveAttribute("aria-current", "page");
    expect(within(tabs).getByRole("link", { name: "Grupper" })).toHaveAttribute("href", "/feed");
    expect(within(tabs).getByRole("link", { name: "Nyheder" })).toHaveAttribute("href", "/feed/nyheder");
    expect(within(tabs).getByRole("link", { name: "Nyheder" })).not.toHaveAttribute("aria-current");
    expect(screen.getByText("opslag 1")).toBeVisible();
    await new Promise((r) => setTimeout(r, 20));
    expect(mockGET).not.toHaveBeenCalled();
  });

  it("on, /feed/nyheder: Nyheder is current, the feed hidden, and the first local chip's news shown", async () => {
    mockPath = "/feed/nyheder";
    renderFeed();
    expect(screen.getByRole("link", { name: "Nyheder" })).toHaveAttribute("aria-current", "page");

    expect(await screen.findByText("En overskrift")).toBeInTheDocument();
    expect(screen.getByText("opslag 1")).not.toBeVisible();
    expect(mockGET).toHaveBeenCalledWith("/news", {
      params: { query: { sources: "tvmidtvest", limit: 20 } },
    });
    expect(replace).not.toHaveBeenCalled();
  });
});
