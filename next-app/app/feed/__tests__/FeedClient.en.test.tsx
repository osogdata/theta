import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { LocaleProvider } from "@/lib/i18n/client";
import FeedClient from "../FeedClient";

/** The home feed in English: the new-posts pill and the empty feed's copy. */

// The welcome posts are for members who signed up since they came: none here.
// The "Nyheder fra Theta" card reads its own endpoint; ThetaNewsFeedCard.test.tsx is its test (OSO-2326).
vi.mock("@/components/thetaNews/ThetaNewsFeedCard", () => ({ ThetaNewsFeedCard: () => null, useThetaNewsCardSettled: () => true }));
vi.mock("@/lib/hooks/useWelcomePosts", () => ({
  useWelcomePosts: () => ({ profile: undefined, at: null, settled: true }),
}));

vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: null, isLoading: false }),
  useMe: () => ({ data: undefined }),
}));
const titles: (string | null | undefined)[] = [];
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: (t?: string | null) => titles.push(t) }));
vi.mock("@/lib/hooks/useSignedIn", () => ({ useSignedIn: () => true }));
vi.mock("@/lib/hooks/useMyGroups", () => ({ useMyGroups: () => ({ data: [], isLoading: false }) }));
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
vi.mock("@/lib/hooks/useFrozenFeedOrder", () => ({
  useFrozenFeedOrder: () => ({ entries: [], pendingCount: 3, reveal: vi.fn() }),
}));
vi.mock("@/components/SideMenu", () => ({ SideMenu: () => null }));
vi.mock("@/components/FeedAside", () => ({ FeedAside: () => null }));
vi.mock("@/components/ProfileCompletionNudge", () => ({ ProfileCompletionNudge: () => null }));

describe("the home feed in English", () => {
  it("counts new posts and explains an empty feed in English", async () => {
    render(
      <LocaleProvider locale="en" enabled>
        <FeedClient recentDays={[]} />
      </LocaleProvider>,
    );

    expect(screen.getByRole("button", { name: "3 new posts" })).toBeInTheDocument();
    expect(await screen.findByText("There are no posts to show yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Explore groups" })).toHaveAttribute("href", "/grupper");
    expect(titles).toContain("Feed");
  });
});
