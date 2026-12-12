import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import FeedClient from "../FeedClient";

/**
 * THE WELCOME CARD (OSO-764) — what it is keyed to, and how it ends.
 *
 * The regression this file exists for is the second test: the card used to be
 * the empty feed's caption, so joining one group with posts in it took the
 * guidance away on the same page load — including the "find flere
 * fællesskaber" half the person had not used yet. It is keyed to the
 * memberships now, and the feed's contents are none of its business.
 */

// The "Nyheder fra Theta" card reads its own endpoint; ThetaNewsFeedCard.test.tsx is its test (OSO-2326).
vi.mock("@/components/thetaNews/ThetaNewsFeedCard", () => ({ ThetaNewsFeedCard: () => null, useThetaNewsCardSettled: () => true }));
vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));

// `SignInToSee` — the expired-session branch — reads the current path.
vi.mock("next/navigation", () => ({ usePathname: () => "/feed" }));

let mockUser: { id: number; name: string } | null = { id: 7, name: "Niels" };
let mockUserLoading = false;
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: mockUser, isLoading: mockUserLoading }),
  // The news experiment's grant (OSO-856) — none, so no news in this file.
  useMe: () => ({ data: undefined }),
}));

// The tri-state of `GET /me`: `undefined` is unanswered or failed, which is
// what the expired-session copy must NOT fire on.
let mockSignedIn: boolean | undefined = true;
vi.mock("@/lib/hooks/useSignedIn", () => ({
  useSignedIn: () => mockSignedIn,
}));

let mockGroups: { id: number }[] | undefined = [];
let mockGroupsLoading = false;
vi.mock("@/lib/hooks/useMyGroups", () => ({
  useMyGroups: () => ({ data: mockGroups, isLoading: mockGroupsLoading }),
}));

let mockFeedError = false;
let mockFeedLoading = false;
vi.mock("@/lib/hooks/useHomeFeed", () => ({
  useHomeFeed: () => ({
    data: undefined,
    isFetchedAfterMount: true,
    fetchNextPage: vi.fn(),
    hasNextPage: false,
    isFetchingNextPage: false,
    isLoading: mockFeedLoading,
    isError: mockFeedError,
  }),
  homeFeedKey: ["homeFeed"],
}));

// The feed's contents are driven by hand: this file is about whether the card
// depends on them (it must not), not about the freeze policy.
let mockEntries: { post: { id: number }; sortedAt?: string }[] = [];
vi.mock("@/lib/hooks/useFrozenFeedOrder", () => ({
  useFrozenFeedOrder: () => ({ entries: mockEntries, pendingCount: 0, reveal: vi.fn() }),
}));

vi.mock("@/components/PostCard", () => ({
  PostCard: ({ post }: { post: { id: number } }) => <article>opslag {post.id}</article>,
}));
vi.mock("@/components/SideMenu", () => ({ SideMenu: () => null }));
vi.mock("@/components/FeedAside", () => ({ FeedAside: () => null }));
vi.mock("@/components/ProfileCompletionNudge", () => ({
  ProfileCompletionNudge: () => <div>profil-nudge</div>,
}));

// A member who signed up since the welcome posts came (`useWelcomePosts`): set per test.
let mockWelcomeAt: string | null = null;
vi.mock("@/lib/hooks/useWelcomePosts", () => ({
  useWelcomePosts: () => ({ profile: mockWelcomeAt ? { id: 7 } : undefined, at: mockWelcomeAt, settled: true }),
}));
vi.mock("@/components/WelcomePosts", () => ({
  WelcomePosts: () => <article>velkomstopslag</article>,
}));

beforeEach(() => {
  mockUser = { id: 7, name: "Niels" };
  mockUserLoading = false;
  mockSignedIn = true;
  mockFeedError = false;
  mockFeedLoading = false;
  mockGroups = [];
  mockGroupsLoading = false;
  mockEntries = [];
  mockWelcomeAt = null;
  localStorage.clear();
});

describe("the feed's welcome card", () => {
  it("guides to finding groups AND to creating one", () => {
    render(<FeedClient recentDays={[]} />);

    expect(screen.getByText("Du er ikke med i nogen grupper")).toBeDefined();
    expect(screen.getByText("Redigér din profil").closest("a")?.getAttribute("href")).toBe("/profil/7?rediger=1");
    expect(screen.getByText("Udforsk grupper").closest("a")?.getAttribute("href")).toBe("/grupper");
    expect(screen.getByText("Opret en gruppe").closest("a")?.getAttribute("href")).toBe("/grupper/opret");
  });

  it("ends at the first group — nobody settled is greeted, or held off the nudge", () => {
    // A membership count cannot tell a new account from one that has been in
    // its single group for a year; greeting the latter on every load, and
    // holding OSO-430's nudge off the whole time, is the worse failure.
    mockGroups = [{ id: 1 }];
    mockEntries = [{ post: { id: 99 } }];
    render(<FeedClient recentDays={[]} />);

    expect(screen.getByText("opslag 99")).toBeDefined();
    expect(screen.queryByText("Du er ikke med i nogen grupper")).toBeNull();
    expect(screen.getByText("profil-nudge")).toBeDefined();
  });

  it("leaves a member of one quiet group the empty-feed copy instead", () => {
    mockGroups = [{ id: 1 }];
    render(<FeedClient recentDays={[]} />);

    expect(screen.queryByText("Du er ikke med i nogen grupper")).toBeNull();
    expect(screen.getByText("Der er ingen opslag at vise endnu")).toBeDefined();
  });

  it("puts NOTHING in the slot before the memberships are known", () => {
    mockGroups = undefined;
    mockGroupsLoading = true;
    render(<FeedClient recentDays={[]} />);

    // Every early answer here is the wrong card: each of the three would paint
    // and then be swapped for the welcome card on the same load.
    expect(screen.queryByText("Du er ikke med i nogen grupper")).toBeNull();
    expect(screen.queryByText("profil-nudge")).toBeNull();
    expect(screen.queryByText("Der er ingen opslag at vise endnu")).toBeNull();
  });

  it("puts nothing in the slot while `GET /me` is still in flight", () => {
    // `user` is null both when signed out and while /me is pending, and the
    // membership query is disabled until it resolves — so without the loading
    // flag the slot settles on a cold load and the empty state paints first.
    mockUser = null;
    mockUserLoading = true;
    mockSignedIn = undefined;
    mockGroups = undefined;
    render(<FeedClient recentDays={[]} />);

    expect(screen.queryByText("Der er ingen opslag at vise endnu")).toBeNull();
    expect(screen.queryByText("profil-nudge")).toBeNull();
    expect(screen.queryByText("Du er ikke med i nogen grupper")).toBeNull();
  });

  it("puts nothing in the slot while the FEED is still loading", () => {
    // The third input to the choice: a member of quiet groups would otherwise
    // get the nudge — and a `GET /users/{id}` — swapped for the empty-feed
    // card the moment the feed settles.
    mockGroups = [{ id: 1 }];
    mockFeedLoading = true;
    render(<FeedClient recentDays={[]} />);

    expect(screen.queryByText("profil-nudge")).toBeNull();
    expect(screen.queryByText("Der er ingen opslag at vise endnu")).toBeNull();
  });

  it("says the feed FAILED rather than that it is empty", () => {
    // `retryUnlessRefused` settles a 4xx with no data and `isLoading` false,
    // which is indistinguishable from a quiet feed by row count alone.
    mockGroups = [{ id: 1 }, { id: 2 }];
    mockFeedError = true;
    render(<FeedClient recentDays={[]} />);

    expect(screen.getByText("Dit feed kunne ikke hentes")).toBeDefined();
    expect(screen.queryByText("Der er ingen opslag at vise endnu")).toBeNull();
  });

  it("hands the surface to the nudge when the memberships cannot be read", () => {
    // What an errored `GET /groups?member=me` looks like: no data, not
    // loading. The nudge is entitled to the surface; waiting forever is not.
    mockGroups = undefined;
    mockGroupsLoading = false;
    mockEntries = [{ post: { id: 1 } }];
    render(<FeedClient recentDays={[]} />);

    expect(screen.queryByText("Du er ikke med i nogen grupper")).toBeNull();
    expect(screen.getByText("profil-nudge")).toBeDefined();
  });

  it("is not shown to a signed-out reader, who still gets the nudge's slot", () => {
    mockUser = null;
    mockSignedIn = false;
    mockGroups = undefined;
    mockEntries = [{ post: { id: 1 } }];
    render(<FeedClient recentDays={[]} />);

    expect(screen.queryByText("Du er ikke med i nogen grupper")).toBeNull();
    expect(screen.getByText("profil-nudge")).toBeDefined();
  });

  it("dismissing it is permanent — it does not come back on the next load", () => {
    render(<FeedClient recentDays={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Skjul velkomsten" }));

    expect(screen.queryByText("Du er ikke med i nogen grupper")).toBeNull();

    cleanup();
    render(<FeedClient recentDays={[]} />);
    expect(screen.queryByText("Du er ikke med i nogen grupper")).toBeNull();
  });

  it("dismissing it does not conjure the nudge into the same slot", () => {
    render(<FeedClient recentDays={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Skjul velkomsten" }));

    // Another card with another X, in the frame the person just cleared.
    expect(screen.queryByText("profil-nudge")).toBeNull();

    // Next load it takes its turn as usual — once there is a feed to read, so
    // the slot is not the feed-state card's.
    cleanup();
    mockEntries = [{ post: { id: 1 } }];
    render(<FeedClient recentDays={[]} />);
    expect(screen.getByText("profil-nudge")).toBeDefined();
  });

  it("leaves an empty feed something to say, and claims nothing about memberships", () => {
    // Two quiet groups: no welcome card, no posts — and before the review of
    // #430, no copy either, because the card had been the empty state. The
    // words have to be true for a reader with no groups as well, since the
    // next test is exactly that reader.
    mockGroups = [{ id: 1 }, { id: 2 }];
    render(<FeedClient recentDays={[]} />);

    expect(screen.getByText("Der er ingen opslag at vise endnu")).toBeDefined();
    expect(screen.getByText("Udforsk grupper").closest("a")?.getAttribute("href")).toBe("/grupper");
    expect(document.body.textContent).not.toMatch(/dine grupper/);
  });

  it("does not stack the empty state under the welcome card", () => {
    render(<FeedClient recentDays={[]} />);

    expect(screen.getByText("Du er ikke med i nogen grupper")).toBeDefined();
    expect(screen.queryByText("Der er ingen opslag at vise endnu")).toBeNull();
  });

  it("shows the empty state to a zero-group reader who dismissed the card", () => {
    // Deliberate, and the one thing that IS allowed into the cleared space: it
    // explains a blank column instead of asking for something, and leaving it
    // out is how the column went blank in the first place.
    render(<FeedClient recentDays={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Skjul velkomsten" }));

    expect(screen.getByText("Der er ingen opslag at vise endnu")).toBeDefined();
  });

  it("never stacks the nudge and the empty copy in one column", () => {
    // A member of one QUIET group with a half-filled profile: the slot's
    // ternary falls through to the nudge, and the feed-state card's own guard
    // is satisfied too. The absence is the property — OSO-430's whole point.
    mockGroups = [{ id: 1 }];
    render(<FeedClient recentDays={[]} />);

    expect(screen.getByText("Der er ingen opslag at vise endnu")).toBeDefined();
    expect(screen.queryByText("profil-nudge")).toBeNull();
  });

  it("tells an expired session to log in rather than to reload", () => {
    // `GET /feed` answers 401 and `GET /me` answers null, so a stale cookie
    // lands here — and reloading cannot help, since the middleware only checks
    // that the cookie exists.
    mockUser = null;
    mockSignedIn = false;
    mockFeedError = true;
    render(<FeedClient recentDays={[]} />);

    expect(screen.getByText("Log ind").closest("a")?.getAttribute("href")).toBe(
      "/login/log-ind?redirect=%2Ffeed",
    );
    expect(screen.queryByText("Dit feed kunne ikke hentes")).toBeNull();
  });

  it("does not accuse a reader whose /me ALSO failed of being signed out", () => {
    // A 5xx outage takes both requests down: `user` is null and `isError` is
    // true, but `useSignedIn` answers `undefined`, not `false`.
    mockUser = null;
    mockSignedIn = undefined;
    mockFeedError = true;
    render(<FeedClient recentDays={[]} />);

    expect(screen.getByText("Dit feed kunne ikke hentes")).toBeDefined();
    expect(screen.queryByText("Log ind")).toBeNull();
  });
});

describe("a new member's welcome posts", () => {
  it("take the place of the welcome card, the nudge and the empty-feed copy", () => {
    mockWelcomeAt = "2026-12-01T10:00:00Z";
    render(<FeedClient recentDays={[]} />);

    expect(screen.getByText("velkomstopslag")).toBeDefined();
    expect(screen.queryByText("Du er ikke med i nogen grupper")).toBeNull();
    expect(screen.queryByText("profil-nudge")).toBeNull();
    expect(screen.queryByText("Der er ingen opslag at vise endnu")).toBeNull();
  });

  it("stand among the posts at the sign-up: newer posts above, older below", () => {
    mockWelcomeAt = "2026-12-01T10:00:00Z";
    mockGroups = [{ id: 1 }];
    mockEntries = [
      { post: { id: 1 }, sortedAt: "2026-12-02T10:00:00Z" },
      { post: { id: 2 }, sortedAt: "2026-11-30T10:00:00Z" },
    ];
    render(<FeedClient recentDays={[]} />);

    const order = screen.getAllByRole("article").map((a) => a.textContent);
    expect(order).toEqual(["opslag 1", "velkomstopslag", "opslag 2"]);
  });

  it("stand last when every post is newer and there is nothing more to read", () => {
    mockWelcomeAt = "2026-12-01T10:00:00Z";
    mockGroups = [{ id: 1 }];
    mockEntries = [{ post: { id: 1 }, sortedAt: "2026-12-02T10:00:00Z" }];
    render(<FeedClient recentDays={[]} />);

    expect(screen.getAllByRole("article").map((a) => a.textContent)).toEqual(["opslag 1", "velkomstopslag"]);
  });
});
