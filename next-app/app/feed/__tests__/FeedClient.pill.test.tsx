import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import FeedClient from "../FeedClient";

/**
 * The "Nye opslag" pill (OSO-622): the frozen feed's one release valve. The
 * hook behind `pendingCount` is unit-tested in useFrozenFeedOrder.test.tsx;
 * what THIS pins is the button itself — the `pendingCount > 0` conditional,
 * the Danish pluralization, the click→reveal wiring, and the aria-live
 * region existing BEFORE the pill appears (screen readers only announce
 * changes inside an already-present live region). A regression in any of
 * them ships a dead or mislabeled release valve with every hook test green.
 */

// The welcome posts are for members who signed up since they came: none here.
// The "Nyheder fra Theta" card reads its own endpoint; ThetaNewsFeedCard.test.tsx is its test (OSO-2326).
vi.mock("@/components/thetaNews/ThetaNewsFeedCard", () => ({ ThetaNewsFeedCard: () => null, useThetaNewsCardSettled: () => true }));
vi.mock("@/lib/hooks/useWelcomePosts", () => ({
  useWelcomePosts: () => ({ profile: undefined, at: null, settled: true }),
}));

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: null, isLoading: false }),
  useMe: () => ({ data: undefined }),
}));

vi.mock("@/lib/hooks/useTitle", () => ({
  useTitle: () => {},
}));

vi.mock("@/lib/hooks/useSignedIn", () => ({ useSignedIn: () => false }));

// The welcome card reads the memberships (OSO-764); it is not the pill.
vi.mock("@/lib/hooks/useMyGroups", () => ({
  useMyGroups: () => ({ data: [], isLoading: false }),
}));

vi.mock("@/lib/hooks/useHomeFeed", () => ({
  useHomeFeed: () => ({
    data: undefined,
    isFetchedAfterMount: true,
    fetchNextPage: vi.fn(),
    hasNextPage: false,
    isFetchingNextPage: false,
    isLoading: false,
    isError: false,
  }),
  homeFeedKey: ["homeFeed"],
}));

// The frozen order is driven by hand — this file tests the pill, not the
// freeze policy.
let mockPendingCount = 0;
const mockReveal = vi.fn();
vi.mock("@/lib/hooks/useFrozenFeedOrder", () => ({
  useFrozenFeedOrder: () => ({
    entries: [],
    pendingCount: mockPendingCount,
    reveal: mockReveal,
  }),
}));

// The page's side panels each carry their own data hooks; none of them is the
// pill, so they render as nothing here.
vi.mock("@/components/SideMenu", () => ({ SideMenu: () => null }));
vi.mock("@/components/FeedAside", () => ({ FeedAside: () => null }));
vi.mock("@/components/ProfileCompletionNudge", () => ({
  ProfileCompletionNudge: () => null,
}));

beforeEach(() => {
  mockPendingCount = 0;
  mockReveal.mockClear();
});

describe("the 'Nye opslag' pill", () => {
  it("shows no button at zero pending, but the aria-live region is already there", () => {
    render(<FeedClient recentDays={[]} />);

    expect(screen.queryByRole("button", { name: /^\d+ ny/ })).toBeNull();
    expect(document.querySelector('[aria-live="polite"]')).not.toBeNull();
  });

  it("uses the singular for one pending post", () => {
    mockPendingCount = 1;
    render(<FeedClient recentDays={[]} />);

    expect(screen.getByRole("button", { name: "1 nyt opslag" })).toBeDefined();
  });

  it("uses the plural for several pending posts", () => {
    mockPendingCount = 3;
    render(<FeedClient recentDays={[]} />);

    expect(screen.getByRole("button", { name: "3 nye opslag" })).toBeDefined();
  });

  it("clicking the pill reveals — exactly once", () => {
    mockPendingCount = 2;
    render(<FeedClient recentDays={[]} />);

    fireEvent.click(screen.getByRole("button", { name: "2 nye opslag" }));
    expect(mockReveal).toHaveBeenCalledTimes(1);
  });
});
