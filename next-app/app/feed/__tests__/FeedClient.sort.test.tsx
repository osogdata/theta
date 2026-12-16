import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import FeedClient from "../FeedClient";

/** The home feed's order: chosen from the sort menu, and another one shown only once fresh. */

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
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
vi.mock("@/lib/hooks/useSignedIn", () => ({ useSignedIn: () => true }));
vi.mock("@/lib/hooks/useMyGroups", () => ({ useMyGroups: () => ({ data: [], isLoading: false }) }));
const EMPTY = "Der er ingen opslag at vise endnu";
const sorts: string[] = [];
let fetchedAfterMount = true;
vi.mock("@/lib/hooks/useHomeFeed", () => ({
  useHomeFeed: (sort: string) => {
    sorts.push(sort);
    return {
      data: undefined,
      isFetchedAfterMount: fetchedAfterMount,
      fetchNextPage: vi.fn(),
      hasNextPage: false,
      isFetchingNextPage: false,
      isLoading: false,
      isError: false,
    };
  },
}));
vi.mock("@/lib/hooks/useFrozenFeedOrder", () => ({
  useFrozenFeedOrder: () => ({ entries: [], pendingCount: 0, reveal: vi.fn() }),
}));
vi.mock("@/components/SideMenu", () => ({ SideMenu: () => null }));
vi.mock("@/components/FeedAside", () => ({ FeedAside: () => null }));
vi.mock("@/components/ProfileCompletionNudge", () => ({ ProfileCompletionNudge: () => null }));

describe("the home feed's order", () => {
  it("starts on the latest posts; another order waits behind the loader for its own fresh answer", async () => {
    const { rerender } = render(<FeedClient recentDays={[]} />);
    expect(screen.getByRole("heading", { level: 1, name: "Feed" })).toBeInTheDocument();
    expect(sorts.at(-1)).toBe("newest");
    expect(await screen.findByText(EMPTY)).toBeInTheDocument();

    // The other sort's pages are cached, but not fetched since the switch.
    fetchedAfterMount = false;
    fireEvent.click(screen.getByRole("button", { name: "Sortér opslag: Seneste opslag" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Seneste kommentarer" }));
    expect(sorts.at(-1)).toBe("recent_comments");
    expect(screen.getByRole("button", { name: "Sortér opslag: Seneste kommentarer" })).toBeInTheDocument();
    expect(document.querySelector("[data-loader]")).not.toBeNull();
    expect(screen.queryByText(EMPTY)).toBeNull();

    fetchedAfterMount = true;
    rerender(<FeedClient recentDays={[]} />);
    // After the loader's own half second.
    expect(await screen.findByText(EMPTY, undefined, { timeout: 2000 })).toBeInTheDocument();
  });
});
