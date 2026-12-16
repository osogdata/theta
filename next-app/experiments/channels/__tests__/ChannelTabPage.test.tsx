import { describe, it, expect, vi, beforeEach } from "vitest";
import { Suspense } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import type { Group } from "@theta/api-client";
import GroupLayoutClient from "@/app/grupper/[slug]/GroupLayoutClient";
import { ChannelHeader } from "../ChannelHeader";
import { showsChannelHeader } from "../ChannelTabPage";

/**
 * A group's tab pages in channel mode: which header `GroupLayoutClient` draws
 * (the seam), and the channel header marking the tab you are on.
 */
let pathname = "/grupper/haven/medlemmer";
let channelMode = true;
vi.mock("next/navigation", () => ({ usePathname: () => pathname }));
vi.mock("@/experiments/channels/mode", () => ({ useChannelMode: () => channelMode }));
vi.mock("@/lib/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ data: { id: 1 } }) }));
vi.mock("@/lib/hooks/useMembers", () => ({
  useV1Members: () => ({ data: undefined }),
  flatMembers: () => [],
  useUpdateMembership: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/components/FavouriteStar", () => ({ FavouriteStar: () => <span data-testid="star" /> }));
vi.mock("@/components/GroupNotificationBell", () => ({
  GroupNotificationBell: () => <span data-testid="bell" />,
  GroupNotificationsDialog: () => null,
  GROUP_ICON_BUTTON: "",
}));
vi.mock("@/components/GroupHeader", async (orig) => ({
  ...(await orig<typeof import("@/components/GroupHeader")>()),
  GroupHeader: () => <div data-testid="group-header" />,
}));
vi.mock("@/components/GroupAdminSidebar", () => ({ adminNavItem: () => undefined }));

const group = (status = "active") =>
  ({
    id: 1,
    slug: "haven",
    name: "Haven",
    memberCount: 3,
    unreadCount: 0,
    documentCount: 0,
    subGroupCount: 0,
    parentGroup: null,
    ancestors: [],
    depth: 1,
    audience: null,
    hiddenTabs: [],
    customEmojisEnabled: false,
    customEmojiCount: 0,
    viewerMembership: { status, isFavourite: false },
    can: { readContent: true, moderate: false, createPost: status === "active" },
  }) as unknown as Group;
let current = group();
vi.mock("@/lib/hooks/useGroupPage", () => ({
  knownGroup: () => null,
  useV1Group: () => ({ data: current, isLoading: false, error: null, refetch: vi.fn() }),
}));

// `use(params)` suspends until the promise settles, as GroupLayout.test.tsx does it.
const layout = async () => {
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      <Suspense fallback={null}>
        <QueryClientProvider client={new QueryClient()}>
          <GroupLayoutClient params={Promise.resolve({ slug: "haven" })} initialGroup={current}>
            <p>tab content</p>
          </GroupLayoutClient>
        </QueryClientProvider>
      </Suspense>,
    );
  });
  return view;
};
const channelNav = () => screen.queryByRole("navigation", { name: /Gruppens faner|Group tabs/ });

beforeEach(() => {
  pathname = "/grupper/haven/medlemmer";
  channelMode = true;
  current = group();
});

describe("showsChannelHeader", () => {
  it("is a member's tab pages, not the admin pages, a post page or a non-member's", () => {
    expect(showsChannelHeader(group(), "/grupper/haven/medlemmer")).toBe(true);
    expect(showsChannelHeader(group(), "/grupper/haven/om")).toBe(true);
    expect(showsChannelHeader(group(), "/grupper/haven/admin")).toBe(false);
    expect(showsChannelHeader(group(), "/grupper/haven/admin/faner")).toBe(false);
    expect(showsChannelHeader(group(), "/grupper/haven/opslag/7")).toBe(false);
    expect(showsChannelHeader(group("pending"), "/grupper/haven/medlemmer")).toBe(false);
  });

  it("is not an inherited admin's, who has no membership here (OSO-1513)", () => {
    const inherited = group();
    inherited.viewerMembership = { ...inherited.viewerMembership!, role: "admin", isInherited: true };
    expect(showsChannelHeader(inherited, "/grupper/haven/medlemmer")).toBe(false);
  });
});

describe("a group's tab page in channel mode", () => {
  it("wears the channel header instead of GroupHeader's card", async () => {
    await layout();
    expect(await screen.findByText("tab content")).toBeInTheDocument();
    expect(channelNav()).not.toBeNull();
    expect(screen.queryByTestId("group-header")).toBeNull();
  });

  it("keeps GroupHeader with the mode off, on an admin page and for a non-member", async () => {
    for (const [mode, path, status] of [
      [false, "/grupper/haven/medlemmer", "active"],
      [true, "/grupper/haven/admin/faner", "active"],
      [true, "/grupper/haven/medlemmer", "pending"],
    ] as const) {
      channelMode = mode;
      pathname = path;
      current = group(status);
      const { unmount } = await layout();
      expect(await screen.findByTestId("group-header")).toBeInTheDocument();
      expect(channelNav()).toBeNull();
      unmount();
    }
  });
});

describe("ChannelHeader's tab row", () => {
  const currentTab = () =>
    screen.getAllByRole("link").filter((a) => a.getAttribute("aria-current") === "page").map((a) => a.textContent);

  it("marks Beskeder on the stream", () => {
    pathname = "/gruppe-kanal/haven";
    render(<ChannelHeader group={group()} />);
    expect(currentTab()).toEqual([expect.stringMatching(/Beskeder|Messages/)]);
  });

  it("marks the tab page you are on, and not Beskeder", () => {
    render(<ChannelHeader group={group()} />);
    expect(currentTab()).toEqual([expect.stringMatching(/Medlemmer|Members/)]);
  });

  it("gives a member the star and the bell, and an inherited admin neither (OSO-1513)", () => {
    const { unmount } = render(<ChannelHeader group={group()} />);
    expect(screen.getByTestId("star")).toBeInTheDocument();
    expect(screen.getByTestId("bell")).toBeInTheDocument();
    unmount();
    const inherited = group();
    inherited.viewerMembership = { ...inherited.viewerMembership!, role: "admin", isInherited: true };
    render(<ChannelHeader group={inherited} />);
    expect(screen.queryByTestId("star")).toBeNull();
    expect(screen.queryByTestId("bell")).toBeNull();
  });
});
