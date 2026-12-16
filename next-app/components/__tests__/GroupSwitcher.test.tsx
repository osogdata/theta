import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse, delay } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";

/**
 * THE SWITCHER NAMES THE GROUP YOU PICKED, FROM THE INSTANT YOU PICK IT
 *
 * OSO-553: picking a group from the open list put the FIRST group in the list
 * into the header slot for as long as the new group's document took to arrive.
 * The header is the only thing in that slot, and it rendered nothing while
 * `useV1Group` was in flight, so the slot collapsed to zero height and the
 * still-open list slid up into it — the row that landed where the header had
 * been was the top of the list, not the group that was clicked.
 *
 * The second test is the other half of "which group am I on": `includes()`
 * substring-matched the pathname, so a slug that PREFIXES another one lit up
 * both rows. That is what the report's screenshot shows — "Læsekredsen" and
 * "Læsekredsen / Vesterbro" highlighted together.
 */

let pathname = "/grupper/alfa";
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

/** The sidebar's own list — server-ordered, favourites first (§1.4). */
const MY_GROUPS = [
  { id: 10, slug: "albumklubben", name: "Albumklubben" },
  { id: 11, slug: "laesekredsen", name: "Læsekredsen" },
  { id: 12, slug: "laesekredsen-vesterbro", name: "Læsekredsen / Vesterbro" },
  { id: 13, slug: "cykelbanden", name: "Cykelbanden" },
].map((g) => ({
  ...g,
  coverImageUrl: null,
  memberCount: 3,
  isFavourite: false,
  unreadCount: 0,
}));

vi.mock("@/lib/hooks/useMyGroups", () => ({
  useMyGroups: () => ({ data: MY_GROUPS }),
}));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: { id: 1, name: "Ida" } }),
}));

import { UnifiedGroupSidebar } from "../GroupAdminSidebar";

function groupDocument(slug: string, name: string) {
  return {
    id: MY_GROUPS.find((g) => g.slug === slug)?.id ?? 99,
    slug,
    name,
    description: null,
    privacyLevel: "public_group",
    welcomeGreeting: null,
    requiresApproval: false,
    applicationQuestions: [],
    memberCount: 3,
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
    viewerMembership: { status: "active", role: "admin", isFavourite: false, showWelcome: false },
    can: {
      readContent: true,
      createPost: true,
      comment: true,
      react: true,
      join: false,
      leave: true,
      // Admin mode: this is the state that has a collapsed header at all.
      moderate: true,
      administer: true,
    },
    pendingCounts: { requests: 0, flags: 0, spamReports: 0 },
    createdAt: "2024-01-01T00:00:00.000Z",
  };
}

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

let queryClient: QueryClient;
beforeEach(() => {
  pathname = "/grupper/alfa";
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

describe("the group switcher", () => {
  it("names the newly picked group while its document is still loading", async () => {
    server.use(
      http.get("*/api/v1/groups/laesekredsen-vesterbro", () =>
        HttpResponse.json({
          data: groupDocument("laesekredsen-vesterbro", "Læsekredsen / Vesterbro"),
          meta: { requestId: "r" },
        }),
      ),
      // The group being switched TO never answers within the test: this is the
      // window the wrong name was visible in.
      http.get("*/api/v1/groups/cykelbanden", async () => {
        await delay("infinite");
      }),
    );

    pathname = "/grupper/laesekredsen-vesterbro";
    const view = render(<UnifiedGroupSidebar slug="laesekredsen-vesterbro" />, { wrapper });
    expect(
      await screen.findByRole("button", { name: /Læsekredsen \/ Vesterbro/ }),
    ).toBeInTheDocument();

    pathname = "/grupper/cykelbanden";
    view.rerender(<UnifiedGroupSidebar slug="cykelbanden" />);

    expect(await screen.findByRole("button", { name: /Cykelbanden/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Læsekredsen/ })).not.toBeInTheDocument();
  });

  it("marks one row current — not every group whose slug is a prefix of it", async () => {
    server.use(
      http.get("*/api/v1/groups/laesekredsen-vesterbro", () =>
        HttpResponse.json({
          data: groupDocument("laesekredsen-vesterbro", "Læsekredsen / Vesterbro"),
          meta: { requestId: "r" },
        }),
      ),
    );

    pathname = "/grupper/laesekredsen-vesterbro/opslag/7";
    render(<UnifiedGroupSidebar slug="laesekredsen-vesterbro" />, { wrapper });

    // `true`, not `page`: the row links to the group, the viewer is on a post
    // inside it.
    const current = await screen.findAllByRole("link", { current: true });
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveAttribute("href", "/grupper/laesekredsen-vesterbro");
    expect(screen.queryAllByRole("link", { current: "page" })).toHaveLength(0);
  });

  it("says `page` when the row IS the page", async () => {
    server.use(
      http.get("*/api/v1/groups/laesekredsen-vesterbro", () =>
        HttpResponse.json({
          data: groupDocument("laesekredsen-vesterbro", "Læsekredsen / Vesterbro"),
          meta: { requestId: "r" },
        }),
      ),
    );

    pathname = "/grupper/laesekredsen-vesterbro";
    render(<UnifiedGroupSidebar slug="laesekredsen-vesterbro" />, { wrapper });

    const current = await screen.findAllByRole("link", { current: "page" });
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveAttribute("href", "/grupper/laesekredsen-vesterbro");
  });

  /**
   * THE HALF THE LIST CANNOT COVER. `useMyGroups` is `?member=me` — an ACTIVE
   * membership row — while admin mode is `can.moderate`, which an inherited
   * parent-group admin holds over a sub-group they never joined. They are the
   * population this header exists for and the one the list fallback misses, so
   * the slot has to hold its own height with nothing to put in it.
   */
  it("holds the slot open for a group the viewer has no membership row in", async () => {
    server.use(
      http.get("*/api/v1/groups/underafdeling", async () => {
        await delay("infinite");
      }),
    );

    pathname = "/grupper/underafdeling";
    const { container } = render(<UnifiedGroupSidebar slug="underafdeling" />, { wrapper });

    expect(container.querySelector('[data-testid="switcher-placeholder"]')).toBeInTheDocument();
    // Nothing else has been promoted into the switcher's place.
    expect(screen.queryByRole("button", { name: /Albumklubben/ })).not.toBeInTheDocument();
  });
});
