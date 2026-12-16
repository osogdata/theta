import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";

/**
 * OSO-1448: the header's Beskeder dropdown searches by name (the inbox's own
 * `?q=`, OSO-1280) and pages as it is scrolled, where it stopped at ten rows.
 */

const listed = vi.fn();
const fetchNextPage = vi.fn();
let rows: unknown[] = [];
let hasNextPage = false;

const trimmed = vi.fn();
vi.mock("@/lib/hooks/useTrimPagesOnClose", () => ({
  useTrimPagesOnClose: (...args: unknown[]) => trimmed(...args),
}));

vi.mock("@/lib/hooks/useConversations", () => ({
  conversationsKey: ["v1", "conversations"],
  useConversations: (options: unknown) => {
    listed(options);
    return {
      data: { pages: [{ items: rows, hasMore: hasNextPage }] },
      isLoading: false,
      isPlaceholderData: false,
      hasNextPage,
      fetchNextPage,
      isFetchingNextPage: false,
    };
  },
}));
vi.mock("@/app/beskeder/LastMessagePreview", () => ({ LastMessagePreview: () => null }));
const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
const markUnread = vi.fn();
const leave = vi.fn();
vi.mock("@/lib/hooks/useConversation", () => ({
  useMarkConversationRead: () => ({ mutate: vi.fn() }),
  useMarkConversationUnread: () => ({ mutate: markUnread }),
  useMuteConversation: () => ({ mutate: vi.fn() }),
  useLeaveConversation: () => ({ mutate: leave, isPending: false }),
  useLeaveGroupChat: () => ({ leave: () => Promise.resolve(true), isPending: false }),
}));
vi.mock("next/link", () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const row = (id: number) => ({
  id,
  name: `Samtale ${id}`,
  isGroup: true,
  isRequest: false,
  unreadCount: 0,
  hasUnseenActivity: false,
  lastMessage: null,
  lastMessageAt: "2026-11-10T10:00:00Z",
  avatar: { small: null },
  participants: [],
  muted: false,
  can: { markRead: true, markUnread: true, mute: true, leave: true },
});

let fire: ((entry: { isIntersecting: boolean }) => void) | null = null;
beforeEach(() => {
  vi.useFakeTimers();
  listed.mockClear();
  fetchNextPage.mockClear();
  rows = [];
  hasNextPage = false;
  fire = null;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
        fire = (entry) => cb([entry]);
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const { MessagesDropdown } = await import("../MessagesDropdown");

function openDropdown() {
  render(<MessagesDropdown unreadMessages={0} label="Beskeder" />);
  fireEvent.click(screen.getByTitle("Beskeder"));
}

describe("the header's Beskeder dropdown (OSO-1448)", () => {
  it("shows every loaded row and asks for the next page at the end of the list", () => {
    rows = Array.from({ length: 12 }, (_, i) => row(i + 1));
    hasNextPage = true;
    openDropdown();
    expect(screen.getByText("Samtale 12")).toBeInTheDocument();
    act(() => fire!({ isIntersecting: true }));
    expect(fetchNextPage).toHaveBeenCalled();
  });

  it("gives /beskeder's shared list back its first page when it closes, so that page keeps polling", () => {
    openDropdown();
    expect(trimmed).toHaveBeenLastCalledWith(true, ["v1", "conversations"]);
  });

  it("swaps the title for a name search, and Escape gives the list back with the focus on the icon", () => {
    openDropdown();
    expect(listed).toHaveBeenLastCalledWith({ search: "" });
    fireEvent.click(screen.getByRole("button", { name: "Søg i beskeder" }));
    const field = screen.getByRole("searchbox", { name: "Søg efter person eller samtale" });
    expect(field).toHaveFocus();
    expect(screen.queryByRole("heading", { name: "Beskeder" })).toBeNull();

    fireEvent.change(field, { target: { value: " bo " } });
    act(() => vi.advanceTimersByTime(300));
    expect(listed).toHaveBeenLastCalledWith({ search: "bo" });
    expect(screen.getByRole("status").textContent).toBe("Ingen samtaler matcher");

    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(listed).toHaveBeenLastCalledWith({ search: "" });
    // Still open: only the search ended.
    expect(screen.getByRole("heading", { name: "Beskeder" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Søg i beskeder" })).toHaveFocus();

    // The next Escape closes the dropdown.
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("heading", { name: "Beskeder" })).toBeNull();
  });

  it("ends the search on the ×", () => {
    openDropdown();
    fireEvent.click(screen.getByRole("button", { name: "Søg i beskeder" }));
    fireEvent.click(screen.getByRole("button", { name: "Luk søgning" }));
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.getByRole("heading", { name: "Beskeder" })).toBeInTheDocument();
  });
});

describe("a row's ⋯ in the dropdown (OSO-1640)", () => {
  const menu = () => fireEvent.click(screen.getByRole("button", { name: "Handlinger for samtalen: Samtale 1" }));

  it("opens with Åbn i fuld visning, which leaves the dropdown for the page", () => {
    rows = [row(1)];
    openDropdown();
    menu();
    const items = screen.getAllByRole("menuitem");
    expect(items[0]).toHaveTextContent("Åbn i fuld visning");
    fireEvent.click(items[0]);
    expect(push).toHaveBeenCalledWith("/beskeder/1");
    expect(screen.queryByText("Samtale 1")).toBeNull();
  });

  it("acts in place and the dropdown stays open", () => {
    rows = [row(1)];
    openDropdown();
    menu();
    const item = screen.getByRole("menuitem", { name: "Markér som ulæst" });
    fireEvent.mouseDown(item);
    fireEvent.click(item);
    expect(markUnread).toHaveBeenCalled();
    expect(screen.getByText("Samtale 1")).toBeInTheDocument();
  });

  it("keeps the dropdown open under Forlad samtalen?, whose presses are outside it", () => {
    rows = [row(1)];
    openDropdown();
    menu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Forlad samtalen" }));
    const dialog = screen.getByRole("dialog", { name: "Forlad samtalen?" });
    const confirm = within(dialog).getByRole("button", { name: "Forlad" });
    fireEvent.mouseDown(confirm);
    fireEvent.click(confirm);
    expect(leave).toHaveBeenCalled();
    expect(screen.getByText("Samtale 1")).toBeInTheDocument();
  });

  it("while searching, Escape on Forlad samtalen? cancels the question, not the search", () => {
    rows = [row(1)];
    openDropdown();
    fireEvent.click(screen.getByRole("button", { name: "Søg i beskeder" }));
    menu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Forlad samtalen" }));
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Forlad samtalen?" }), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("searchbox")).toBeInTheDocument();
  });

  it("lets the dropdown close again once a row asking Forlad samtalen? is gone", () => {
    rows = [row(1)];
    openDropdown();
    menu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Forlad samtalen" }));
    // The row leaves the list (a search, a poll) with the question open.
    rows = [];
    fireEvent.click(screen.getByRole("button", { name: "Søg i beskeder" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("heading", { name: "Beskeder" })).toBeNull();
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("after the question is closed, Escape ends the search first and only then closes the dropdown", () => {
    rows = [row(1)];
    openDropdown();
    fireEvent.click(screen.getByRole("button", { name: "Søg i beskeder" }));
    menu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Forlad samtalen" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Luk" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.getByRole("heading", { name: "Beskeder" })).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("heading", { name: "Beskeder" })).toBeNull();
  });

  it("marks a muted row as the inbox does, and not one whose mute has ended", () => {
    rows = [
      { ...row(1), muted: true, mutedUntil: null },
      { ...row(2), muted: true, mutedUntil: "2000-01-01T00:00:00Z" },
    ];
    openDropdown();
    expect(screen.getAllByRole("img", { name: "Notifikationer slået fra" })).toHaveLength(1);
  });
});
