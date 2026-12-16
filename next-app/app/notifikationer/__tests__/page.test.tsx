import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";

vi.mock("next/link", () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

const markRead = vi.fn();
const markUnread = vi.fn();
let rows: unknown[] = [];
let unreadBadge = 0;
const listed = vi.fn();
const refetch = vi.fn();
let listFailed = false;

vi.mock("@/lib/hooks/useNotifications", () => ({
  useNotifications: (options: unknown) => {
    listed(options);
    return listFailed
      ? { isLoading: false, isError: true, data: undefined, refetch, hasNextPage: false, isFetchingNextPage: false, fetchNextPage: vi.fn() }
      : { isLoading: false, data: {}, hasNextPage: false, isFetchingNextPage: false, fetchNextPage: vi.fn() };
  },
  notificationsOf: () => rows,
  useUnreadNotificationCount: () => unreadBadge,
  useMarkNotificationRead: () => markRead,
  useMarkNotificationUnread: () => markUnread,
  useMarkAllNotificationsRead: () => vi.fn(),
  useDeleteNotification: () => vi.fn(),
}));
vi.mock("@/lib/hooks/useNotificationMutes", () => ({
  useNotificationMuteOptions: () => ({ isLoading: true }),
  offersAny: () => true,
}));
vi.mock("@/lib/hooks/useInfiniteScrollRef", () => ({ useInfiniteScrollRef: () => () => {} }));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
vi.mock("@/components/TimeAgo", () => ({ TimeAgo: () => null }));
vi.mock("@/components/AvatarStack", () => ({ AvatarStack: () => null }));

import NotificationsPage from "../page";
import { NotificationsLoading } from "../NotificationsView";

function row(overrides: Record<string, unknown>) {
  return {
    id: 7,
    groupedIds: [7],
    isRead: false,
    unreadCount: 1,
    can: { markRead: true },
    href: "/grupper/x",
    text: "Ida svarede dig",
    excerpt: null,
    createdAt: "2026-09-24T10:00:00Z",
    actor: null,
    otherActors: [],
    ...overrides,
  };
}

const frame = () => screen.getByText("Ida svarede dig").closest("a")!.parentElement!;

describe("NotificationsPage row ⋯ (OSO-1640)", () => {
  beforeEach(() => {
    markRead.mockClear();
    markUnread.mockClear();
  });

  const openMenu = () =>
    fireEvent.click(screen.getByRole("button", { name: "Handlinger for notifikationen: Ida svarede dig" }));

  it("marks an unread row read from its ⋯, the whole collapsed row", () => {
    rows = [row({ groupedIds: [7, 8] })];
    render(<NotificationsPage />);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Markér som læst" }));
    expect(markRead).toHaveBeenCalledWith(7, [7, 8]);
  });

  it("marks a read row unread from its ⋯", () => {
    rows = [row({ isRead: true, unreadCount: 0 })];
    render(<NotificationsPage />);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Markér som ulæst" }));
    expect(markUnread).toHaveBeenCalledWith(7, [7]);
  });

  it("opens Vis mig mindre som dette over the page", () => {
    rows = [row({ can: { markRead: true, delete: true, muteOptions: true } })];
    render(<NotificationsPage />);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Vis mig mindre som dette" }));
    expect(screen.getByRole("dialog", { name: "Vis mig mindre som dette" })).toBeInTheDocument();
  });

  it("shows the dot and a bold time-and-quote line only while a row is unread", () => {
    const line = () => screen.getByText("“Hej”").parentElement!.className;
    rows = [row({ excerpt: "Hej" })];
    const { unmount } = render(<NotificationsPage />);
    expect(screen.getByRole("img", { name: "Ulæst" })).toBeDefined();
    expect(line()).toContain("font-semibold");
    unmount();
    rows = [row({ isRead: true, unreadCount: 0, excerpt: "Hej" })];
    render(<NotificationsPage />);
    expect(screen.queryByRole("img", { name: "Ulæst" })).toBeNull();
    expect(line()).not.toContain("font-semibold");
  });

  /**
   * Border + left padding must add up to the same 17px on both, so flipping a
   * row leaves the text exactly where it was.
   */
  it("thickens the left border to 3px when unread and takes the 2px back from the padding", () => {
    rows = [row({})];
    const { unmount } = render(<NotificationsPage />);
    const unreadFrame = frame().className;
    const unreadLink = screen.getByText("Ida svarede dig").closest("a")!.className;
    unmount();
    rows = [row({ isRead: true, unreadCount: 0 })];
    render(<NotificationsPage />);
    const readFrame = frame().className;
    const readLink = screen.getByText("Ida svarede dig").closest("a")!.className;

    expect(unreadFrame).toContain("border-l-[3px]");
    expect(unreadFrame).toContain("rounded-r-xl");
    expect(unreadLink).toContain("pl-[14px]");
    expect(readFrame).not.toContain("border-l-[3px]");
    expect(readLink).toContain("pl-4");
  });
});

describe("NotificationsPage Alle / Ulæste (OSO-1280, OSO-1339)", () => {
  beforeEach(() => {
    listed.mockClear();
    unreadBadge = 0;
  });

  it("is offered even with nothing unread, so the list never moves down", () => {
    rows = [row({ isRead: true, unreadCount: 0 })];
    render(<NotificationsPage />);
    const group = screen.getByRole("group", { name: "Vis notifikationer" });
    expect(within(group).getByRole("button", { name: "Alle" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(group).getByRole("button", { name: "Ulæste" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("Ulæste asks the server for the unread rows alone and says so when there are none; Alle asks for all again", () => {
    unreadBadge = 2;
    rows = [];
    render(<NotificationsPage />);
    expect(listed).toHaveBeenLastCalledWith({ unreadOnly: false });

    const unread = screen.getByRole("button", { name: "Ulæste" });
    fireEvent.click(unread);
    expect(listed).toHaveBeenLastCalledWith({ unreadOnly: true });
    expect(unread.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("status").textContent).toBe("Ingen ulæste notifikationer");

    fireEvent.click(screen.getByRole("button", { name: "Alle" }));
    expect(listed).toHaveBeenLastCalledWith({ unreadOnly: false });
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("is drawn in its place, not ready, before the page arrives", () => {
    render(<NotificationsLoading />);
    const all = screen.getByText("Alle");
    expect(all.closest("[inert]")).not.toBeNull();
    expect(screen.getByText("Ulæste").closest("[inert]")).toBe(all.closest("[inert]"));
  });
});

describe("NotificationsPage when the list cannot be fetched", () => {
  beforeEach(() => {
    listFailed = true;
    rows = [];
    refetch.mockClear();
  });
  afterEach(() => {
    listFailed = false;
  });

  it("says so with Prøv igen under the switch, not that there are none", () => {
    render(<NotificationsPage />);
    expect(screen.getByText("Notifikationerne kunne ikke hentes.")).toBeTruthy();
    expect(screen.queryByText("Ingen notifikationer endnu")).toBeNull();
    expect(screen.getByRole("group", { name: "Vis notifikationer" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Ulæste" }));
    expect(screen.queryByText("Ingen ulæste notifikationer")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("");

    fireEvent.click(screen.getByRole("button", { name: "Prøv igen" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});

// OSO-1643: a new post in a groupless event's discussion. No group: the row is
// the server's sentence and its link to the post under the event.
describe("NotificationsPage event_post", () => {
  it("draws the row with its href to the post", () => {
    rows = [
      row({
        notificationType: "event_post",
        text: "Anna skrev et nyt opslag i «Loppemarked»",
        href: "/begivenheder/8/opslag/31",
        actor: { id: 21, name: "Anna", avatar: { small: null, medium: null, large: null } },
        group: null,
      }),
    ];
    render(<NotificationsPage />);
    expect(screen.getByText("Anna skrev et nyt opslag i «Loppemarked»").closest("a")).toHaveAttribute(
      "href",
      "/begivenheder/8/opslag/31",
    );
  });
});
