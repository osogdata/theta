import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import type { Group } from "@theta/api-client";

/**
 * THE GROUP LIST INSIDE THE GROUP SECTION.
 *
 * `UnifiedGroupSidebar` draws the viewer's own groups in the left column of
 * everything under `/grupper`, and it is a second implementation of the list
 * `GroupSidebar` draws on the feed — same cap, same rows, same stars. The two
 * drifted, which is what OSO-707 is: the cap was copied and the way out of it
 * was not.
 */

/** The route the sidebar is being drawn on. It mounts on all of `/grupper/*`. */
const path = vi.hoisted(() => ({ value: "/grupper/alfa" }));
vi.mock("next/navigation", () => ({
  usePathname: () => path.value,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: { id: 1, name: "Ida" } }),
}));
vi.mock("@/lib/hooks/useMembers", () => ({
}));

const myGroups = vi.hoisted(() => ({ value: [] as Group[] }));
vi.mock("@/lib/hooks/useMyGroups", () => ({
  useMyGroups: () => ({ data: myGroups.value, isLoading: false }),
}));

import { UnifiedGroupSidebar } from "../GroupAdminSidebar";

/** Only the fields the sidebar row reads; the hook that returns them is mocked. */
function groups(count: number): Group[] {
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    slug: `gruppe-${i + 1}`,
    name: `Gruppe ${i + 1}`,
    coverImageUrl: null,
    memberCount: 3,
    isFavourite: false,
    unreadCount: 0,
  })) as unknown as Group[];
}

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

/**
 * `can.moderate` is what puts the sidebar in admin mode, which is what folds
 * the list away — so it is the only field these tests vary.
 */
function serveGroup(moderate: boolean) {
  server.use(
    http.get("*/api/v1/groups/alfa", () =>
      HttpResponse.json({
        data: {
          id: 99,
          slug: "alfa",
          name: "Alfa",
          coverImageUrl: null,
          memberCount: 3,
          subGroupCount: 0,
          isFavourite: false,
          unreadCount: 0,
          hiddenTabs: null,
          pendingCounts: { requests: 0, flags: 0, spamReports: 0 },
          can: { moderate, administer: moderate },
        },
        meta: { requestId: "t" },
      }),
    ),
    // 404 is what a group outside the bots experiment answers, and the only
    // signal there is — see `GroupAdminSidebar.test.tsx`. Asked for only when
    // the viewer administers, so a plain member never reaches it.
    http.get("*/api/v1/groups/alfa/bot", () =>
      HttpResponse.json({ type: "about:blank", title: "notFound", status: 404 }, { status: 404 }),
    ),
  );
}

/**
 * Kept simple: one draw, because the two differed only in what they were given.
 *
 * With no `slug` this is a route that is NOT a group — `/grupper`,
 * `/grupper/opret` and `/grupper/mine` all mount the sidebar with a null slug,
 * because `activeGroupSlug` answers null for a reserved segment — so there is
 * no group document, the shape is the plain non-admin one, and the list is
 * simply open. With one, it is a group page, and `moderate` decides whether the
 * list folds away.
 */
function draw(
  count: number,
  { pathname = "/grupper", slug = null as string | null, moderate = false } = {},
) {
  path.value = slug ? `/grupper/${slug}` : pathname;
  if (slug) serveGroup(moderate);
  myGroups.value = groups(count);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<UnifiedGroupSidebar slug={slug} />, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
}

/**
 * The row's own anchor, found by href rather than by role: `inert` is exactly
 * what takes an element out of the accessibility tree, so a role query is not
 * a reliable way to reach the thing whose inertness is under test.
 */
function row(container: HTMLElement, n: number) {
  const link = container.querySelector(`a[href="/grupper/gruppe-${n}"]`);
  expect(link).not.toBeNull();
  return link as HTMLElement;
}

describe("the group list in the group section's left column", () => {
  it("links to the full list, naming the true total, once the cap hides a group", async () => {
    draw(14, { slug: "alfa" });

    // The reported case: a plain member inside a group, list open.
    const link = await screen.findByRole("link", { name: "Vis alle 14 grupper" });
    expect(link).toHaveAttribute("href", "/grupper/mine");
    // The cap is the reason the link is there, so assert it is actually biting:
    // the fourteenth group is one of the four the column is not showing.
    expect(screen.queryByRole("link", { name: /Gruppe 14/ })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Gruppe 10/ })).toBeInTheDocument();
  });

  /**
   * The sidebar is mounted for EVERY route under `/grupper`, this one included,
   * and the slug is null here — so the link had nowhere to go but the page the
   * reader was already on.
   */
  it("does not offer a way to the full list while standing on the full list", () => {
    draw(14, { pathname: "/grupper/mine" });

    expect(screen.getByRole("link", { name: /Gruppe 10/ })).toBeInTheDocument();
    expect(screen.queryByText(/Vis alle/)).not.toBeInTheDocument();
  });

  it("says nothing about a full list when every group is already on screen", () => {
    draw(10);

    expect(screen.getByRole("link", { name: /Gruppe 10/ })).toBeInTheDocument();
    expect(screen.queryByText(/Vis alle/)).not.toBeInTheDocument();
  });

  /**
   * The open panel is `overflow: hidden` with no scrollbar, so its ceiling has
   * to clear the content at every root font size the reader might have set.
   * Everything inside it is sized in rem; a ceiling in px is not, and the
   * "Vis alle N grupper" row spends a third of the headroom `900px` had left.
   */
  it("sizes the open panel in rem, so the ceiling scales with what it caps", () => {
    const { container } = draw(14);

    const panel = row(container, 1).closest("[style*='max-height']") as HTMLElement;
    expect(panel.style.maxHeight).toMatch(/rem$/);
  });
});

/**
 * HIDDEN, BUT STILL FOCUSABLE (OSO-720).
 *
 * The sidebar folds the group list away with `maxHeight: 0` under
 * `overflow: hidden`. That hides it and nothing more: the rows stayed in the
 * tab order, so on a group page the first Tab put focus on a link the reader
 * could not see. A follow-up to OSO-589.
 */
describe("the group list once a group page folds it away", () => {
  it("is inert while folded, so Tab reaches nothing inside it", async () => {
    const { container } = draw(3, { slug: "alfa", moderate: true });

    // Admin mode is what folds the list; the admin menu appearing is the
    // observable sign that the sidebar has got there.
    expect(await screen.findByRole("link", { name: /Medlemmer & roller/ })).toBeInTheDocument();

    expect(row(container, 1).closest("[inert]")).not.toBeNull();
  });

  it("is reachable again the moment the switcher opens it", async () => {
    const { container } = draw(3, { slug: "alfa", moderate: true });
    expect(await screen.findByRole("link", { name: /Medlemmer & roller/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Alfa/ }));

    expect(row(container, 1).closest("[inert]")).toBeNull();
  });

  it("is not inert for a member, whose list is not folded at all", async () => {
    const { container } = draw(3, { slug: "alfa" });

    expect(await screen.findByRole("link", { name: /Gruppe 1/ })).toBeInTheDocument();
    expect(row(container, 1).closest("[inert]")).toBeNull();
  });
});
