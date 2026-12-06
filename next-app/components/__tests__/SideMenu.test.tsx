import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import type { Group } from "@theta/api-client";

/**
 * THE DESKTOP LEFT MENU.
 *
 * Your groups (all of them, the server's order), the next events you answered
 * going or interested to, and Feedback / Om Theta at the bottom. It replaced
 * the group card on `/feed` and `/begivenheder`, and with it the floating
 * feedback button on those pages.
 */

const path = vi.hoisted(() => ({ value: "/feed" }));
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  usePathname: () => path.value,
  useRouter: () => ({ push, replace: vi.fn() }),
}));
// The admin menu reads the group it is for, and asks whether it has a bot.
const adminGroup = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock("@/lib/hooks/useGroupPage", () => ({ useV1Group: () => ({ data: adminGroup.value }) }));
vi.mock("@/lib/hooks/useGroupBot", () => ({ useGroupBot: () => ({ isSuccess: false }) }));
const viewer = vi.hoisted(() => ({ value: { id: 1, name: "Ida" } as { id: number; name: string } | null }));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: viewer.value, isLoading: false }),
}));
const joinMutate = vi.hoisted(() => vi.fn());
const leaveMutate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/hooks/useMembers", () => ({
  useJoinGroup: () => ({ mutate: joinMutate, isPending: false, error: null }),
  useLeaveGroup: () => ({ mutate: leaveMutate, isPending: false, error: null }),
}));

type GroupsResult = { data: Group[] | undefined; isPending: boolean; isSuccess: boolean };
const myGroups = vi.hoisted(() => ({ value: null as unknown as GroupsResult }));
const saveOrder = vi.hoisted(() => vi.fn());
const invitations = vi.hoisted(() => ({ value: [] as Group[] }));
vi.mock("@/lib/hooks/useMyGroups", () => ({
  useMyGroups: () => myGroups.value,
  useMyInvitations: () => ({ data: invitations.value }),
  useSaveGroupOrder: () => ({ mutate: saveOrder }),
}));

// OSO-1524: the groups the viewer follows.
const followed = vi.hoisted(() => ({ value: [] as Group[] }));
vi.mock("@/lib/hooks/useFollowGroup", () => ({
  useFollowedGroups: () => ({ data: followed.value }),
}));

import { SideMenu, __resetSideMenuMemory, divide, type Measured } from "../SideMenu";
import { __resetMenuFolds } from "@/lib/menuFolds";
import { FeedbackProvider } from "../FeedbackButton";

function groups(count: number): Group[] {
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    slug: `gruppe-${i + 1}`,
    name: `Gruppe ${i + 1}`,
    coverImageUrl: null,
    memberCount: 3,
    isFavourite: i === 0,
    depth: 1,
    ancestors: [],
    // The viewer moderates the second group only.
    can: { moderate: i === 1, administer: i === 1 },
  })) as unknown as Group[];
}
const loaded = (list: Group[]): GroupsResult => ({ data: list, isPending: false, isSuccess: true });

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
afterAll(() => server.close());

/** Every `GET /events` the menu sent, so a test can count them and read the filter. */
let eventRequests: URL[] = [];
function serveEvents(events: { id: number; title: string; startsAt: string; series?: { laterCount: number } }[], status = 200) {
  server.use(
    http.get("*/api/v1/events", ({ request }) => {
      eventRequests.push(new URL(request.url));
      if (status !== 200) return HttpResponse.text("boom", { status });
      return HttpResponse.json({
        data: events.map((e) => ({ ...e, coverUrl: null })),
        page: { hasMore: false, nextCursor: null, limit: 3 },
        meta: {},
      });
    }),
  );
}

function desktop(matches: boolean) {
  // Only the width query: a person who asked for less motion is a case of its own.
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: matches && query.includes("min-width"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

beforeEach(() => {
  viewer.value = { id: 1, name: "Ida" };
  __resetSideMenuMemory();
  __resetMenuFolds();
  eventRequests = [];
  push.mockClear();
  saveOrder.mockClear();
  adminGroup.value = undefined;
  path.value = "/feed";
  myGroups.value = loaded(groups(3));
  invitations.value = [];
  followed.value = [];
  joinMutate.mockClear();
  leaveMutate.mockClear();
  desktop(true);
});

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={queryClient}>
      <FeedbackProvider>{children}</FeedbackProvider>
    </QueryClientProvider>
  );
}

const NOSE_WORK = { id: 7, title: "Nose work", startsAt: "2031-10-10T18:20:00Z" };

describe("the side menu", () => {
  it("lists every group, with no cap and no 'Vis alle'", async () => {
    myGroups.value = loaded(groups(12));
    serveEvents([]);
    render(<SideMenu />, { wrapper });

    for (let i = 1; i <= 12; i++) {
      expect(screen.getByRole("link", { name: new RegExp(`^Gruppe ${i}( |$)`) })).toHaveAttribute(
        "href",
        `/grupper/gruppe-${i}`,
      );
    }
    expect(screen.queryByText(/Vis alle/)).toBeNull();
    expect(screen.getByRole("link", { name: "Udforsk grupper" })).toHaveAttribute("href", "/grupper");
    expect(screen.getByRole("link", { name: "Opret gruppe" })).toHaveAttribute("href", "/grupper/opret");
  });

  // OSO-957. The layout itself is not jsdom's to see; the classes that make it are.
  it("is a card on a computer, its two lists each scrolling in the room they have — the drawer stays on the page's grey", () => {
    myGroups.value = loaded(groups(12));
    serveEvents([]);
    const { unmount } = render(<SideMenu />, { wrapper });
    const nav = screen.getByRole("navigation");
    expect(nav).toHaveClass("bg-surface", "border-border", "rounded-card");
    // The two lists share the room by length and each scrolls inside its share;
    // neither has a fixed cap. The menu itself does not scroll.
    const list = screen.getByRole("link", { name: /^Gruppe 1( |$)/ }).closest(".relative.flex.flex-col");
    expect(list).toHaveClass("min-h-0");
    expect(list).not.toHaveClass("max-h-60");
    const events = screen.getByRole("region", { name: "Begivenheder" });
    expect(events).toHaveClass("min-h-0");
    expect(events).not.toHaveClass("max-h-[40%]");
    unmount();

    render(<SideMenu variant="drawer" />, { wrapper });
    expect(screen.getByRole("navigation")).not.toHaveClass("bg-surface");
  });

  it("draws the star on no row: the menu has none", () => {
    serveEvents([]);
    render(<SideMenu />, { wrapper });

    expect(screen.queryByTitle("Fjern fra favoritter")).toBeNull();
    expect(screen.queryByTitle("Tilføj til favoritter")).toBeNull();
    expect(screen.queryByText("3 medlemmer")).toBeNull();
  });

  it("gives neighbouring groups without a picture different colours", () => {
    serveEvents([]);
    const { container } = render(<SideMenu />, { wrapper });

    const tiles = [...container.querySelectorAll<HTMLElement>("span[aria-hidden='true'][style]")].slice(0, 3);
    expect(tiles).toHaveLength(3);
    expect(new Set(tiles.map((t) => t.style.background)).size).toBe(3);
  });

  it("asks for the events the viewer answered, a page of 50 at a time, and links each one", async () => {
    serveEvents([NOSE_WORK]);
    render(<SideMenu />, { wrapper });

    expect(await screen.findByRole("link", { name: /Nose work/ })).toHaveAttribute(
      "href",
      "/begivenheder/7",
    );
    expect(eventRequests).toHaveLength(1);
    expect(eventRequests[0]!.searchParams.get("attending")).toBe("me");
    expect(eventRequests[0]!.searchParams.get("limit")).toBe("50");
    expect(screen.getByRole("link", { name: "Udforsk begivenheder" })).toHaveAttribute("href", "/begivenheder");
    expect(screen.getByRole("link", { name: "Opret begivenhed" })).toHaveAttribute(
      "href",
      "/begivenheder/opret",
    );
  });

  it("lists a series by its next date with how many follow, and writes a year that is not this one (OSO-1490)", async () => {
    vi.useFakeTimers({ now: Date.parse("2030-11-12T12:00:00Z"), toFake: ["Date"] });
    serveEvents([
      NOSE_WORK,
      { id: 8, title: "Tirsdagsmøde", startsAt: "2031-01-14T08:30:00Z", series: { laterCount: 7 } },
    ]);
    render(<SideMenu />, { wrapper });
    const series = await screen.findByRole("link", { name: /Tirsdagsmøde/ });
    // On the date line, so the row keeps its height; the full count is its name.
    expect(series).toHaveClass("h-12");
    expect(series).toHaveAccessibleName(/tirs\. 14\. jan\. 2031 · 09\.30 · \+7 flere datoer/);
    expect(screen.getByText("+7")).toHaveAttribute("title", "+7 flere datoer");
    expect(screen.getByRole("link", { name: /Nose work/ })).not.toHaveTextContent("flere");
  });

  it("shows every upcoming event, not just the next three", async () => {
    serveEvents(
      Array.from({ length: 6 }, (_, i) => ({ id: 20 + i, title: `Begivenhed ${i + 1}`, startsAt: `2031-10-1${i}T18:00:00Z` })),
    );
    render(<SideMenu />, { wrapper });
    expect(await screen.findByRole("link", { name: /Begivenhed 6/ })).toHaveAttribute("href", "/begivenheder/25");
    expect(screen.getAllByRole("link", { name: /^Begivenhed \d/ })).toHaveLength(6);
  });

  it("says so when there are no upcoming events, and the way out is a button", async () => {
    serveEvents([]);
    render(<SideMenu />, { wrapper });

    expect(await screen.findByText("Ingen kommende begivenheder.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Udforsk begivenheder" })).toHaveAttribute("href", "/begivenheder");
  });

  it("keeps the events section for somebody in no groups, and the create button for an event with no group (OSO-1643)", async () => {
    myGroups.value = loaded([]);
    serveEvents([]);
    render(<SideMenu />, { wrapper });

    expect(screen.getByText("Du er ikke med i nogen grupper endnu.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Udforsk grupper" })).toHaveAttribute("href", "/grupper");
    expect(await screen.findByText("Ingen kommende begivenheder.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Udforsk begivenheder" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Opret begivenhed" })).toHaveAttribute("href", "/begivenheder/opret");
    // Creating a group is still open to them.
    expect(screen.getByRole("link", { name: "Opret gruppe" })).toBeInTheDocument();
  });

  it("draws no create buttons for somebody signed out", () => {
    viewer.value = null;
    myGroups.value = loaded([]);
    render(<SideMenu />, { wrapper });

    expect(screen.queryByRole("link", { name: "Opret begivenhed" })).toBeNull();
    expect(screen.queryByText("Opret begivenhed")).toBeNull();
  });

  it("keeps as many rows' room as the lists had last time, so nothing moves when they load", async () => {
    myGroups.value = { data: undefined, isPending: true, isSuccess: false };
    localStorage.setItem("theta.sideMenu.rows", JSON.stringify({ groups: 5, events: 2 }));
    const { container } = render(<SideMenu />, { wrapper });
    await waitFor(() => expect(container.querySelectorAll("[aria-hidden].h-10:empty")).toHaveLength(5));
    expect(container.querySelectorAll("[aria-hidden].h-12:empty")).toHaveLength(2);
    expect(container.querySelector(".animate-pulse")).toBeNull();
  });

  it("does not call a list empty when the read failed", async () => {
    myGroups.value = { data: undefined, isPending: false, isSuccess: false };
    serveEvents([], 500);
    render(<SideMenu />, { wrapper });

    await waitFor(() => expect(eventRequests).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole("link", { name: "Udforsk begivenheder" })).toBeInTheDocument());
    expect(screen.queryByText("Du er ikke med i nogen grupper endnu.")).toBeNull();
    expect(screen.queryByText("Ingen kommende begivenheder.")).toBeNull();
    expect(screen.getByRole("link", { name: "Udforsk grupper" })).toBeInTheDocument();
  });

  it("reads every page of events, and stops at a page that failed instead of asking again", async () => {
    server.use(
      http.get("*/api/v1/events", ({ request }) => {
        const url = new URL(request.url);
        eventRequests.push(url);
        // A 4xx: not retried by the hook, so any second ask is the menu's own.
        if (url.searchParams.get("cursor")) return HttpResponse.text("nope", { status: 403 });
        return HttpResponse.json({
          data: [{ ...NOSE_WORK, coverUrl: null }],
          page: { hasMore: true, nextCursor: "page-2", limit: 50 },
          meta: {},
        });
      }),
    );
    render(<SideMenu />, { wrapper });

    await screen.findByRole("link", { name: /Nose work/ });
    await waitFor(() => expect(eventRequests).toHaveLength(2));
    // Give a repeat the chance to be sent before asserting there is none.
    await new Promise((r) => setTimeout(r, 100));
    expect(eventRequests).toHaveLength(2);
    expect(eventRequests[1].searchParams.get("cursor")).toBe("page-2");
  });

  it("sends the events request once per mount on desktop, and not at all below it", async () => {
    serveEvents([NOSE_WORK]);
    const first = render(<SideMenu />, { wrapper });
    await screen.findByRole("link", { name: /Nose work/ });
    expect(eventRequests).toHaveLength(1);
    first.unmount();

    desktop(false);
    render(<SideMenu />, { wrapper });
    // Give a stray request the chance to be sent before asserting there is none.
    await new Promise((r) => setTimeout(r, 50));
    expect(eventRequests).toHaveLength(1);
  });
});

describe("feedback, with the side menu on the page", () => {
  it("leaves Giv feedback to the header, in the drawer too", () => {
    serveEvents([]);
    render(<><SideMenu /><SideMenu variant="drawer" /></>, { wrapper });

    expect(screen.queryByRole("button", { name: "Giv feedback" })).toBeNull();
  });

  it("links to Om Theta", () => {
    serveEvents([]);
    render(<SideMenu />, { wrapper });

    expect(screen.getByRole("link", { name: "Om Theta" })).toHaveAttribute("href", "/om");
  });
});

describe("a group the viewer moderates", () => {
  it("has an Admin button on its row, and only on its row", () => {
    serveEvents([]);
    render(<SideMenu />, { wrapper });

    const buttons = screen.getAllByRole("button", { name: /^Administrer / });
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAccessibleName("Administrer Gruppe 2");
    expect(buttons[0]).toHaveTextContent("Admin");
  });

  it("carries what is waiting on its corner, and says it in its name", () => {
    const list = groups(3);
    (list[1] as unknown as { pendingCounts: object }).pendingCounts = { requests: 2, flags: 1, spamReports: 0 };
    myGroups.value = loaded(list);
    serveEvents([]);
    render(<SideMenu />, { wrapper });

    const button = screen.getByRole("button", { name: "Administrer Gruppe 2, 3 venter" });
    expect(button).toHaveTextContent("Admin3");
  });

  it("opens the group's admin pages from the button, without following the row", () => {
    serveEvents([]);
    render(<SideMenu />, { wrapper });

    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    screen.getByRole("button", { name: "Administrer Gruppe 2" }).dispatchEvent(click);

    expect(push).toHaveBeenCalledWith("/grupper/gruppe-2/admin");
    // The row is a link around the button: the click must not reach it.
    expect(click.defaultPrevented).toBe(true);
  });
});

describe("on a group's admin pages", () => {
  beforeEach(() => {
    path.value = "/grupper/gruppe-2/admin/anmodninger";
    adminGroup.value = {
      slug: "gruppe-2",
      name: "Gruppe 2",
      subGroupCount: 0,
      can: { moderate: true, administer: true },
      pendingCounts: { requests: 2, flags: 0, spamReports: 0 },
    };
  });

  it("folds the menu to pictures and icons, each still named", () => {
    serveEvents([NOSE_WORK]);
    render(<SideMenu />, { wrapper });

    // The headings, the "+" and the Admin buttons are gone …
    expect(screen.queryByRole("heading", { name: "Grupper" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Opret gruppe" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Administrer / })).toBeNull();
    // … but every destination is still there, by name.
    expect(screen.getByRole("link", { name: "Gruppe 1" })).toHaveAttribute("href", "/grupper/gruppe-1");
    expect(screen.getByRole("link", { name: "Udforsk grupper" })).toHaveAttribute("href", "/grupper");
    expect(screen.getByRole("link", { name: "Udforsk begivenheder" })).toHaveAttribute("href", "/begivenheder");
    expect(screen.getByRole("link", { name: "Om Theta" })).toHaveAttribute("href", "/om");
  });

  it("keeps the group marked, and its picture goes back to the group, as the admin menu's arrow does", () => {
    serveEvents([]);
    render(<SideMenu />, { wrapper });

    const row = screen.getByRole("link", { name: "Gruppe 2" });
    expect(row).toHaveAttribute("aria-current", "true");
    expect(row).toHaveAttribute("href", "/grupper/gruppe-2");
    expect(screen.getByRole("link", { name: "Tilbage til gruppen" })).toHaveAttribute("href", "/grupper/gruppe-2");
  });

  it("shows the group's admin menu, with what is waiting and the page you are on", () => {
    serveEvents([]);
    render(<SideMenu />, { wrapper });

    expect(screen.getByText("Administration")).toBeInTheDocument();
    // The overview first (OSO-1167), not current on one of its pages.
    const overview = screen.getByRole("link", { name: "Oversigt" });
    expect(overview).toHaveAttribute("href", "/grupper/gruppe-2/admin");
    expect(overview).not.toHaveAttribute("aria-current");
    // The count is said in words, after the page's name.
    const requests = screen.getByRole("link", { name: "Medlemsanmodninger, 2 venter" });
    expect(requests).toHaveAttribute("href", "/grupper/gruppe-2/admin/anmodninger");
    expect(requests).toHaveAttribute("aria-current", "page");
    expect(
      screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
    ).toEqual(["Medlemmer", "Indhold", "Gruppen", "Værktøjer"]);
    expect(screen.getByRole("link", { name: "Medlemmer & roller" })).toHaveAttribute(
      "href",
      "/grupper/gruppe-2/admin/medlemmer",
    );
    // Not in the bot experiment: no Bot item.
    expect(screen.queryByRole("link", { name: "Bot" })).toBeNull();
  });

  it("marks Oversigt on the overview, and no page under it", () => {
    path.value = "/grupper/gruppe-2/admin";
    serveEvents([]);
    render(<SideMenu />, { wrapper });

    expect(screen.getByRole("link", { name: "Oversigt" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Medlemsanmodninger, 2 venter" })).not.toHaveAttribute("aria-current");
  });

  it("closes with the arrow, which goes to the group's own page", () => {
    serveEvents([]);
    render(<SideMenu />, { wrapper });

    expect(screen.getByRole("link", { name: "Tilbage til gruppen" })).toHaveAttribute("href", "/grupper/gruppe-2");
  });

  it("opens the strip out, names and all, while the pointer rests on it (OSO-1169)", async () => {
    serveEvents([NOSE_WORK]);
    const { container } = render(<SideMenu />, { wrapper });
    const strip = container.querySelector("nav > div") as HTMLElement;
    const names = strip.firstElementChild as HTMLElement;
    expect(strip).toHaveClass("w-14");
    expect(names.className).toContain("[&_[data-side-label]]:opacity-0");

    fireEvent.mouseEnter(strip);
    await waitFor(() => expect(strip).toHaveClass("w-(--side-menu-inner)"));
    expect(names.className).not.toContain("[&_[data-side-label]]:opacity-0");
    // The admin menu is still there, under it.
    expect(screen.getByRole("link", { name: "Oversigt" })).toBeInTheDocument();

    fireEvent.mouseLeave(strip);
    expect(strip).toHaveClass("w-14");
    expect(names.className).toContain("[&_[data-side-label]]:opacity-0");
  });

  it("does not open for a pointer only crossing it", () => {
    vi.useFakeTimers();
    try {
      serveEvents([]);
      const { container } = render(<SideMenu />, { wrapper });
      const strip = container.querySelector("nav > div") as HTMLElement;
      fireEvent.mouseEnter(strip);
      act(() => vi.advanceTimersByTime(100));
      fireEvent.mouseLeave(strip);
      act(() => vi.advanceTimersByTime(500));
      expect(strip).toHaveClass("w-14");
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens for a keyboard reaching it, and folds when focus leaves it", () => {
    serveEvents([]);
    const { container } = render(<SideMenu />, { wrapper });
    const strip = container.querySelector("nav > div") as HTMLElement;
    const link = screen.getByRole("link", { name: "Gruppe 1" });
    const matches = vi.spyOn(link, "matches").mockReturnValue(true);
    fireEvent.focus(link);
    expect(strip).toHaveClass("w-(--side-menu-inner)");
    fireEvent.blur(link, { relatedTarget: screen.getByRole("link", { name: "Oversigt" }) });
    expect(strip).toHaveClass("w-14");
    matches.mockRestore();
  });

  it("goes straight to the open menu when a name in the open strip is clicked", async () => {
    serveEvents([]);
    const view = render(<SideMenu />, { wrapper });
    const strip = view.container.querySelector("nav > div") as HTMLElement;
    fireEvent.mouseEnter(strip);
    await waitFor(() => expect(strip).toHaveClass("w-(--side-menu-inner)"));

    path.value = "/grupper/gruppe-1";
    view.rerender(<SideMenu />);
    // No folding shut first, only to open again.
    expect(view.container.querySelector(".animate-side-menu-panel-out")).toBeNull();
    expect(view.container.querySelector(".animate-side-menu-roll-out")).toBeNull();
    expect(screen.getByRole("heading", { name: "Grupper" })).toBeInTheDocument();
  });

  it("goes straight to the open menu from the open strip into another section too (an event)", async () => {
    serveEvents([]);
    const folded = render(<SideMenu />, { wrapper });
    const strip = folded.container.querySelector("nav > div") as HTMLElement;
    fireEvent.mouseEnter(strip);
    await waitFor(() => expect(strip).toHaveClass("w-(--side-menu-inner)"));

    // Begivenheder's layout draws its own menu while the folded one is still up.
    path.value = "/begivenheder";
    const next = render(<SideMenu />, { wrapper });
    folded.unmount();
    expect(next.container.querySelector(".animate-side-menu-panel-out")).toBeNull();
    expect(next.container.querySelector(".animate-side-menu-roll-out")).toBeNull();
  });

  it("folds again on Escape", async () => {
    serveEvents([]);
    const { container } = render(<SideMenu />, { wrapper });
    const strip = container.querySelector("nav > div") as HTMLElement;
    fireEvent.mouseEnter(strip);
    await waitFor(() => expect(strip).toHaveClass("w-(--side-menu-inner)"));
    fireEvent.keyDown(screen.getByRole("link", { name: "Gruppe 1" }), { key: "Escape" });
    expect(strip).toHaveClass("w-14");
  });

  it("folds again on Escape with focus elsewhere, as content shown on hover must (WCAG 1.4.13)", async () => {
    serveEvents([]);
    const { container } = render(<SideMenu />, { wrapper });
    const strip = container.querySelector("nav > div") as HTMLElement;
    fireEvent.mouseEnter(strip);
    await waitFor(() => expect(strip).toHaveClass("w-(--side-menu-inner)"));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(strip).toHaveClass("w-14");
  });

  it("stays unfolded for somebody who does not moderate the group", () => {
    adminGroup.value = { slug: "gruppe-2", name: "Gruppe 2", can: { moderate: false, administer: false } };
    serveEvents([]);
    render(<SideMenu />, { wrapper });

    expect(screen.getByRole("heading", { name: "Grupper" })).toBeInTheDocument();
    expect(screen.queryByText("Administration")).toBeNull();
  });
});

describe("the fold animation", () => {
  it("plays when the menu folds or unfolds, and not on an ordinary page load", async () => {
    serveEvents([]);
    const first = render(<SideMenu />, { wrapper });
    first.unmount();

    // A second page with the menu unfolded: nothing changed, nothing moves.
    const view = render(<SideMenu />, { wrapper });
    expect(view.container.querySelector("[class*='animate-side-menu']")).toBeNull();

    // Into a group's admin pages: the column rolls in and the admin menu slides out.
    path.value = "/grupper/gruppe-2/admin/anmodninger";
    adminGroup.value = { slug: "gruppe-2", name: "Gruppe 2", subGroupCount: 0, can: { moderate: true, administer: true } };
    view.rerender(<SideMenu />);
    expect(view.container.querySelector(".animate-side-menu-roll-in")).not.toBeNull();
    expect(view.container.querySelector(".animate-side-menu-panel-in")).not.toBeNull();

    // And back out: first the admin menu folds back into the strip …
    path.value = "/grupper/gruppe-2";
    view.rerender(<SideMenu />);
    expect(view.container.querySelector(".animate-side-menu-panel-out")).not.toBeNull();
    // … then the column rolls out again.
    await waitFor(() => expect(view.container.querySelector(".animate-side-menu-roll-out")).not.toBeNull());
  });

  it("folds back the same way when a NEW menu replaces the folded one (to Begivenheder)", async () => {
    serveEvents([]);
    path.value = "/grupper/gruppe-2/admin/anmodninger";
    adminGroup.value = { slug: "gruppe-2", name: "Gruppe 2", subGroupCount: 0, can: { moderate: true, administer: true } };
    const folded = render(<SideMenu />, { wrapper });

    // Another section's layout draws its own menu while the folded one is still up.
    path.value = "/begivenheder";
    const next = render(<SideMenu />, { wrapper });
    folded.unmount();
    expect(next.container.querySelector(".animate-side-menu-panel-out")).not.toBeNull();
    await waitFor(() => expect(next.container.querySelector(".animate-side-menu-roll-out")).not.toBeNull());
  });

  it("replays nothing in a menu opened long after the folded one left", () => {
    serveEvents([]);
    path.value = "/grupper/gruppe-2/admin/anmodninger";
    adminGroup.value = { slug: "gruppe-2", name: "Gruppe 2", subGroupCount: 0, can: { moderate: true, administer: true } };
    const folded = render(<SideMenu />, { wrapper });
    folded.unmount();
    const later = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 60_000);
    path.value = "/feed";
    const next = render(<SideMenu />, { wrapper });
    expect(next.container.querySelector(".animate-side-menu-panel-out")).toBeNull();
    later.mockRestore();
  });
});

describe("posts not yet seen", () => {
  it("puts the count on the group's picture and says it in the row's name", () => {
    const list = groups(3);
    (list[2] as unknown as { unreadCount: number }).unreadCount = 4;
    myGroups.value = loaded(list);
    serveEvents([]);
    render(<SideMenu />, { wrapper });

    const row = screen.getByRole("link", { name: /^Gruppe 3/ });
    expect(row).toHaveAccessibleName("Gruppe 3 4 ulæste");
    expect(row.textContent).toContain("4");
  });

  it("leaves it off the group you are in", () => {
    const list = groups(3);
    (list[2] as unknown as { unreadCount: number }).unreadCount = 4;
    myGroups.value = loaded(list);
    path.value = "/grupper/gruppe-3";
    serveEvents([]);
    render(<SideMenu />, { wrapper });

    expect(screen.getByRole("link", { name: "Gruppe 3" })).toBeInTheDocument();
  });
});

describe("changing the order", () => {
  function enter() {
    serveEvents([]);
    render(<SideMenu />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "Ændr rækkefølgen" }));
  }

  it("turns the rows into things to move, each with a handle, until Færdig", () => {
    enter();
    // Not links any more, and no Admin button to hit by accident.
    expect(screen.queryByRole("link", { name: /^Gruppe 1/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Administrer/ })).toBeNull();
    expect(screen.getAllByRole("button", { name: /^Flyt Gruppe/ })).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Færdig" })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "Færdig" }));
    expect(screen.getByRole("link", { name: /^Gruppe 1/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Flyt Gruppe/ })).toBeNull();
  });

  it("moves a group from the handle's menu and saves the whole order", () => {
    enter();
    fireEvent.click(screen.getByRole("button", { name: "Flyt Gruppe 3" }));
    expect(screen.getByRole("menuitem", { name: "Flyt nederst" })).toBeDisabled();
    fireEvent.click(screen.getByRole("menuitem", { name: "Flyt øverst" }));

    expect(saveOrder).toHaveBeenCalledWith([3, 1, 2]);
    expect(screen.getByText("Gruppe 3 er flyttet til plads 1 af 3")).toBeInTheDocument();
  });

  it("moves a group by dragging its handle, and a drag does not open the menu", () => {
    enter();
    const handle = screen.getByRole("button", { name: "Flyt Gruppe 1" }).firstElementChild!;
    fireEvent.pointerDown(handle, { button: 0, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientY: 130, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientY: 190, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientY: 190, pointerId: 1 });
    fireEvent.click(handle);

    // 90px is two rows of 44px: from first to third.
    expect(saveOrder).toHaveBeenCalledWith([2, 3, 1]);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("measures a row in rem, so a drag lands right at a larger text size (OSO-1538)", () => {
    enter();
    // Stor: 115 % of 16px, and a row plus its gap is 2.75rem = 50.6px.
    document.documentElement.style.fontSize = "18.4px";
    try {
      const handle = screen.getByRole("button", { name: "Flyt Gruppe 1" }).firstElementChild!;
      // A list with room, so the pointer is never at its edge and nothing scrolls.
      const list = handle.closest<HTMLElement>(".overflow-y-auto")!;
      vi.spyOn(list, "getBoundingClientRect").mockReturnValue({ top: 0, bottom: 1000 } as DOMRect);
      fireEvent.pointerDown(handle, { button: 0, clientY: 100, pointerId: 1 });
      fireEvent.pointerMove(handle, { clientY: 170, pointerId: 1 });

      // 70px is 1.4 rows of 50.6px: one place down (at 44px it would be two),
      // and the row passed steps up by one whole row.
      const passed = screen.getByRole("button", { name: "Flyt Gruppe 2" }).closest<HTMLElement>("[style]")!;
      const shift = Number(/translateY\((-?[\d.]+)px\)/.exec(passed.style.transform)?.[1]);
      expect(shift).toBeCloseTo(-50.6, 5);

      fireEvent.pointerUp(handle, { clientY: 170, pointerId: 1 });
      expect(saveOrder).toHaveBeenCalledWith([2, 1, 3]);
    } finally {
      document.documentElement.style.fontSize = "";
    }
  });

  it("is not offered for a single group", () => {
    myGroups.value = loaded(groups(1));
    serveEvents([]);
    render(<SideMenu />, { wrapper });
    expect(screen.queryByRole("button", { name: "Ændr rækkefølgen" })).toBeNull();
  });
});

describe("in the phone drawer", () => {
  it("has no Admin buttons: on a phone the way in is above the group card", () => {
    serveEvents([]);
    render(<SideMenu variant="drawer" />, { wrapper });
    expect(screen.queryByRole("button", { name: /^Administrer/ })).toBeNull();
  });

  it("never folds, even on a group's admin pages", () => {
    path.value = "/grupper/gruppe-2/admin/anmodninger";
    adminGroup.value = { slug: "gruppe-2", name: "Gruppe 2", subGroupCount: 0, can: { moderate: true, administer: true } };
    serveEvents([]);
    render(<SideMenu variant="drawer" />, { wrapper });

    expect(screen.getByRole("heading", { name: "Grupper" })).toBeInTheDocument();
    expect(screen.queryByText("Administration")).toBeNull();
  });

  it("on a computer, Admin still goes to the admin pages", () => {
    serveEvents([]);
    render(<SideMenu />, { wrapper });
    const admin = screen.getByRole("button", { name: /^Administrer Gruppe 2/ });
    expect(admin).not.toHaveAttribute("aria-expanded");
    fireEvent.click(admin);
    expect(push).toHaveBeenCalledWith("/grupper/gruppe-2/admin");
  });
});

describe("sub-groups under their parent (OSO-1309)", () => {
  /**
   * Horne Land > Udvalg > Festudvalg, Strikkeklub on its own, and Køb og salg:
   * a sub-group of a group the viewer is not in. In the saved order the
   * sub-groups are not next to their parents.
   */
  function tree(): Group[] {
    const g = (id: number, name: string, ancestors: { id: number; depth: number }[] = []) =>
      ({
        id,
        slug: `g-${id}`,
        name,
        coverImageUrl: null,
        memberCount: 3,
        isFavourite: false,
        depth: ancestors.length + 1,
        ancestors: ancestors.map((a) => ({ ...a, slug: `g-${a.id}`, name: `G${a.id}` })),
        can: { moderate: false, administer: false },
      }) as unknown as Group;
    return [
      g(3, "Festudvalg", [{ id: 1, depth: 1 }, { id: 2, depth: 2 }]),
      g(1, "Horne Land"),
      g(4, "Strikkeklub"),
      g(2, "Udvalg", [{ id: 1, depth: 1 }]),
      g(5, "Køb og salg", [{ id: 99, depth: 1 }]),
    ];
  }
  const names = () =>
    screen
      .getAllByRole("link", { name: /^(Festudvalg|Horne Land|Strikkeklub|Udvalg|Køb og salg)/ })
      .map((a) => a.querySelector("[data-side-label]")?.textContent);
  const row = (name: string) => screen.getByRole("link", { name: new RegExp(`^${name}`) });

  beforeEach(() => {
    myGroups.value = loaded(tree());
    serveEvents([]);
  });

  it("draws each sub-group under its parent, indented a level each, up to three", () => {
    render(<SideMenu />, { wrapper });
    expect(names()).toEqual(["Horne Land", "Udvalg", "Festudvalg", "Strikkeklub", "Køb og salg"]);
    expect(row("Horne Land")).not.toHaveClass("pl-[30px]");
    expect(row("Udvalg")).toHaveClass("pl-[30px]");
    expect(row("Festudvalg")).toHaveClass("pl-[50px]");
    // Its parent is not one of the viewer's groups: at the top, not indented.
    expect(row("Køb og salg").className).not.toMatch(/pl-\[/);
  });

  // OSO-1529: five "Arbejdsgruppe for …" sub-groups were told apart only by what one line cut off.
  it("lets a long name wrap to a second line instead of cutting it at one", () => {
    render(<SideMenu />, { wrapper });
    const label = row("Festudvalg").querySelector("[data-side-label]");
    expect(label).toHaveClass("line-clamp-2");
    expect(label).not.toHaveClass("truncate");
  });

  it("gives a chevron to a group with sub-groups only, outside the row's link", () => {
    render(<SideMenu />, { wrapper });
    const chevrons = screen.getAllByRole("button", { name: /^Fold undergrupperne/ });
    expect(chevrons.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Fold undergrupperne i Horne Land ind",
      "Fold undergrupperne i Udvalg ind",
    ]);
    // The link keeps the group's own name.
    expect(row("Horne Land")).toHaveAccessibleName("Horne Land");
    expect(row("Horne Land").contains(chevrons[0]!)).toBe(false);
    const [horne] = chevrons;
    expect(horne).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(horne!.getAttribute("aria-controls")!)).toBe(row("Udvalg"));
  });

  it("folds the sub-groups in and out, and the chevron says which", () => {
    render(<SideMenu />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "Fold undergrupperne i Horne Land ind" }));
    expect(names()).toEqual(["Horne Land", "Strikkeklub", "Køb og salg"]);
    const chevron = screen.getByRole("button", { name: "Fold undergrupperne i Horne Land ud" });
    expect(chevron).toHaveAttribute("aria-expanded", "false");
    expect(chevron).not.toHaveAttribute("aria-controls");
    fireEvent.click(chevron);
    expect(names()).toEqual(["Horne Land", "Udvalg", "Festudvalg", "Strikkeklub", "Køb og salg"]);
  });

  it("folds only what is under the chevron: Udvalg folded leaves Udvalg itself", () => {
    render(<SideMenu />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "Fold undergrupperne i Udvalg ind" }));
    expect(names()).toEqual(["Horne Land", "Udvalg", "Strikkeklub", "Køb og salg"]);
  });

  it("remembers a fold in this browser, for the next menu", () => {
    const { unmount } = render(<SideMenu />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "Fold undergrupperne i Horne Land ind" }));
    unmount();
    render(<SideMenu />, { wrapper });
    expect(names()).toEqual(["Horne Land", "Strikkeklub", "Køb og salg"]);
  });

  it("draws everything unfolded when the browser's storage throws", () => {
    localStorage.setItem("theta.sideMenu.folds", JSON.stringify([1]));
    __resetMenuFolds();
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    try {
      render(<SideMenu />, { wrapper });
      expect(names()).toEqual(["Horne Land", "Udvalg", "Festudvalg", "Strikkeklub", "Køb og salg"]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("shows a folded parent's own unread count, not its sub-groups' added to it", () => {
    const list = tree();
    (list[1] as unknown as { unreadCount: number }).unreadCount = 2;
    (list[3] as unknown as { unreadCount: number }).unreadCount = 5;
    myGroups.value = loaded(list);
    render(<SideMenu />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "Fold undergrupperne i Horne Land ind" }));
    expect(row("Horne Land")).toHaveAccessibleName("Horne Land 2 ulæste");
  });

  it("lists every group while the order changes, unfolded and indented, in the order the tree draws them, and saves that order", () => {
    render(<SideMenu />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "Fold undergrupperne i Horne Land ind" }));
    fireEvent.click(screen.getByRole("button", { name: "Ændr rækkefølgen" }));
    // Not the saved order (Festudvalg first): the list does not reshuffle on ⇅.
    expect(screen.getAllByRole("button", { name: /^Flyt / }).map((b) => b.getAttribute("aria-label"))).toEqual([
      "Flyt Horne Land",
      "Flyt Udvalg",
      "Flyt Festudvalg",
      "Flyt Strikkeklub",
      "Flyt Køb og salg",
    ]);
    expect(screen.queryByRole("button", { name: /^Fold undergrupperne/ })).toBeNull();
    // A sub-group stays drawn under its parent, so a drop between them is seen not to take.
    const editRow = (name: string) => screen.getByRole("button", { name: `Flyt ${name}` }).closest("div[class*='pr-2.5']");
    expect(editRow("Horne Land")?.className).not.toMatch(/pl-\[/);
    expect(editRow("Udvalg")).toHaveClass("pl-[30px]");
    expect(editRow("Festudvalg")).toHaveClass("pl-[50px]");
    fireEvent.click(screen.getByRole("button", { name: "Flyt Køb og salg" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Flyt øverst" }));
    expect(saveOrder).toHaveBeenCalledWith([5, 1, 2, 3, 4]);
    expect(screen.getByText("Køb og salg er flyttet til plads 1 af 5")).toBeInTheDocument();
  });

  it("offers no move that leaves the tree as it is: an only sub-group stays under its parent", () => {
    render(<SideMenu />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "Ændr rækkefølgen" }));
    fireEvent.click(screen.getByRole("button", { name: "Flyt Udvalg" }));
    for (const name of ["Flyt øverst", "Flyt op", "Flyt ned", "Flyt nederst"]) {
      expect(screen.getByRole("menuitem", { name })).toBeDisabled();
    }
    expect(saveOrder).not.toHaveBeenCalled();
  });

  it("moves one place up or down past a whole subtree, and says where", () => {
    render(<SideMenu />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "Ændr rækkefølgen" }));
    fireEvent.click(screen.getByRole("button", { name: "Flyt Strikkeklub" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Flyt op" }));
    expect(saveOrder).toHaveBeenLastCalledWith([4, 1, 2, 3, 5]);
    expect(screen.getByText("Strikkeklub er flyttet til plads 1 af 5")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Flyt Horne Land" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Flyt ned" }));
    expect(saveOrder).toHaveBeenLastCalledWith([2, 3, 4, 1, 5]);
    expect(screen.getByText("Horne Land er flyttet til plads 2 af 5")).toBeInTheDocument();
  });

  it("scrolls the row of the group you are in into view when it was folded away", () => {
    localStorage.setItem("theta.sideMenu.folds", JSON.stringify([1]));
    path.value = "/grupper/g-3";
    // The list shows its first 300px; the row of the group you are in is below.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const top = this.hasAttribute("aria-current") ? 500 : 0;
      return { top, bottom: top + (top ? 40 : 300), left: 0, right: 200, width: 200, height: 300, x: 0, y: top } as DOMRect;
    });
    const scrollBy = vi.fn();
    const had = Object.getOwnPropertyDescriptor(Element.prototype, "scrollBy");
    Object.defineProperty(Element.prototype, "scrollBy", { value: scrollBy, configurable: true, writable: true });
    try {
      render(<SideMenu />, { wrapper });
      expect(row("Festudvalg")).toHaveAttribute("aria-current", "page");
      expect(scrollBy).toHaveBeenCalledWith(expect.objectContaining({ top: expect.any(Number) }));
      expect(scrollBy.mock.calls.some(([o]) => (o as ScrollToOptions).top! > 0)).toBe(true);
    } finally {
      if (had) Object.defineProperty(Element.prototype, "scrollBy", had);
      else delete (Element.prototype as { scrollBy?: unknown }).scrollBy;
      vi.restoreAllMocks();
    }
  });

  it("draws a sub-sub-group under the grandparent when you are not in the middle group, and unfolds it (OSO-1507)", () => {
    // In Horne Land and Festudvalg, not in Udvalg: Festudvalg is under Horne Land,
    // next to Horne Land's other sub-group, and Horne Land unfolds to show it.
    const list = tree().map((g) => (g.id === 2 ? ({ ...g, id: 6, slug: "g-6", name: "Bestyrelse" } as Group) : g));
    myGroups.value = loaded(list);
    localStorage.setItem("theta.sideMenu.folds", JSON.stringify([1]));
    path.value = "/grupper/g-3";
    render(<SideMenu />, { wrapper });
    expect(row("Festudvalg")).toHaveAttribute("aria-current", "page");
    expect(row("Festudvalg")).toHaveClass("pl-[30px]");
    expect(screen.getByRole("button", { name: "Fold undergrupperne i Horne Land ind" })).toBeInTheDocument();
  });

  it("unfolds the groups above the one you are in, so its row is marked", () => {
    localStorage.setItem("theta.sideMenu.folds", JSON.stringify([1, 4]));
    path.value = "/grupper/g-3";
    render(<SideMenu />, { wrapper });
    expect(names()).toEqual(["Horne Land", "Udvalg", "Festudvalg", "Strikkeklub", "Køb og salg"]);
    expect(row("Festudvalg")).toHaveAttribute("aria-current", "page");
    // Remembered, so the chevron folds it in again.
    fireEvent.click(screen.getByRole("button", { name: "Fold undergrupperne i Horne Land ind" }));
    expect(names()).toEqual(["Horne Land", "Strikkeklub", "Køb og salg"]);
  });

  it("keeps the tile back to the group in the strip when its parent was folded", () => {
    localStorage.setItem("theta.sideMenu.folds", JSON.stringify([1]));
    path.value = "/grupper/g-2/admin";
    adminGroup.value = {
      slug: "g-2",
      name: "Udvalg",
      subGroupCount: 1,
      can: { moderate: true, administer: true },
      pendingCounts: { requests: 0, flags: 0, spamReports: 0 },
    };
    render(<SideMenu />, { wrapper });
    expect(row("Udvalg")).toHaveAttribute("aria-current");
  });

  it("keeps a parent's link the same element when the menu unfolds from the strip, so it keeps the focus", async () => {
    path.value = "/grupper/g-4/admin";
    adminGroup.value = {
      slug: "g-4",
      name: "Strikkeklub",
      subGroupCount: 0,
      can: { moderate: true, administer: true },
      pendingCounts: { requests: 0, flags: 0, spamReports: 0 },
    };
    const view = render(<SideMenu />, { wrapper });
    const horne = row("Horne Land");
    expect(screen.queryByRole("button", { name: /^Fold undergrupperne/ })).toBeNull();
    path.value = "/grupper/g-1";
    view.rerender(<SideMenu />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Fold undergrupperne i Horne Land ind" })).toBeInTheDocument());
    expect(row("Horne Land")).toBe(horne);
  });

  it("has no chevrons and no indent while folded to pictures on an admin page", () => {
    path.value = "/grupper/g-4/admin";
    adminGroup.value = {
      slug: "g-4",
      name: "Strikkeklub",
      subGroupCount: 0,
      can: { moderate: true, administer: true },
      pendingCounts: { requests: 0, flags: 0, spamReports: 0 },
    };
    render(<SideMenu />, { wrapper });
    expect(screen.queryByRole("button", { name: /^Fold undergrupperne/ })).toBeNull();
    expect(row("Udvalg")).not.toHaveClass("pl-[30px]");
  });
});

describe("open invitations (OSO-1505)", () => {
  const invite = { ...groups(1)[0]!, id: 40, slug: "g-40", name: "Strikkeklubben" } as Group;

  it("pins them under the groups, above Udforsk grupper, with Accepter and Afvis", () => {
    invitations.value = [invite];
    serveEvents([]);
    render(<SideMenu />, { wrapper });
    const row = screen.getByRole("group", { name: "Invitation til Strikkeklubben" });
    const explore = screen.getByRole("link", { name: "Udforsk grupper" });
    expect(row.compareDocumentPosition(explore) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("link", { name: "Strikkeklubben" }).getAttribute("href")).toBe("/grupper/g-40");

    fireEvent.click(screen.getByRole("button", { name: "Accepter" }));
    expect(joinMutate).toHaveBeenCalledTimes(1);
    // Accepted: to the group.
    joinMutate.mock.calls[0]![1].onSuccess();
    expect(push).toHaveBeenCalledWith("/grupper/g-40");

    fireEvent.click(screen.getByRole("button", { name: "Afvis" }));
    expect(leaveMutate).toHaveBeenCalledTimes(1);
  });

  it("draws nothing when there are none", () => {
    serveEvents([]);
    render(<SideMenu />, { wrapper });
    expect(screen.queryByRole("group", { name: /^Invitation til/ })).toBeNull();
  });
});

describe("sharing the room between the groups and the events (OSO-1458)", () => {
  // A list as `measure` reads it: rows `height` tall, 4px apart, under 2px of padding.
  function list(count: number, height: number): Measured {
    const rows = Array.from({ length: count }, (_, i) => ({ top: 2 + i * (height + 4), height }));
    const full = 2 + count * height + (count - 1) * 4 + 2;
    const least = count > 2 ? rows[1].top + height / 2 : full;
    return { room: 0, full, least, rows };
  }
  const wholeRows = (l: Measured, height: number) => l.rows.filter((r) => r.top + r.height <= height + 0.5).length;

  // [events, room, groups whole, events whole]: three events whole once the groups keep half the room;
  // a shorter window keeps the old share (2/3), and so do four events, whose last row may not be the cut one.
  it.each([
    [6, 200, 2, 1],
    [6, 250, 3, 1],
    [6, 320, 5, 1],
    [6, 400, 4, 3],
    [6, 500, 6, 3],
    [4, 400, 5, 2],
    [20, 900, 13, 5],
    [6, 900, 14, 4],
  ])("with 30 groups and %i events in %ipx: %i groups and %i events whole", (count, room, groupsWhole, eventsWhole) => {
    const groups = list(30, 40);
    const events = list(count, 48);
    const [g, e] = divide(groups, events, room) as number[];
    expect([wholeRows(groups, g), wholeRows(events, e)]).toEqual([groupsWhole, eventsWhole]);
    expect(g + e).toBeLessThanOrEqual(room);
  });

  it("keeps half the room for the groups when it shows three events", () => {
    const [g, e] = divide(list(30, 40), list(6, 48), 400) as number[];
    expect(wholeRows(list(6, 48), e)).toBe(3);
    expect(g).toBeGreaterThanOrEqual(200);
  });

  it("shows three events whole, with no fade, beside many groups", () => {
    const events = list(3, 48);
    const [, e] = divide(list(30, 40), events, 320) as number[];
    expect(e).toBe(events.full);
  });

  it("still gives the groups two thirds when the room is tall", () => {
    const [g] = divide(list(30, 40), list(20, 48), 900) as number[];
    expect(g).toBeGreaterThan(900 * 0.6);
  });
});

describe("Følger (OSO-1524)", () => {
  const journal = { ...groups(1)[0]!, id: 50, slug: "g-50", name: "Boykot USA", unreadCount: 4 } as Group;

  it("lists the followed groups under Mine grupper, each with its own unread count", () => {
    followed.value = [journal];
    serveEvents([]);
    render(<SideMenu />, { wrapper });
    const section = screen.getByRole("region", { name: "Følger" });
    const link = screen.getByRole("link", { name: /Boykot USA/ });
    expect(section.contains(link)).toBe(true);
    expect(link.getAttribute("href")).toBe("/grupper/g-50");
    expect(link).toHaveTextContent("4");
    const explore = screen.getByRole("link", { name: "Udforsk grupper" });
    expect(section.compareDocumentPosition(explore) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("draws no section when the viewer follows nothing", () => {
    serveEvents([]);
    render(<SideMenu />, { wrapper });
    expect(screen.queryByRole("region", { name: "Følger" })).toBeNull();
  });
});
