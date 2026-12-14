import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import type { Conversation } from "@/lib/api/messages";

vi.mock("next/link", () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
const markRead = vi.fn();
const markUnread = vi.fn();
const mute = vi.fn();
const leave = vi.fn();
const leaveAsync = vi.fn(() => Promise.resolve());
const leaveChat = vi.fn(() => Promise.resolve(true));
vi.mock("@/lib/hooks/useConversation", () => ({
  useMarkConversationRead: () => ({ mutate: markRead }),
  useMarkConversationUnread: () => ({ mutate: markUnread }),
  useMuteConversation: () => ({ mutate: mute }),
  useLeaveConversation: () => ({ mutate: leave, mutateAsync: leaveAsync, isPending: false }),
  useLeaveGroupChat: () => ({ leave: leaveChat, isPending: false }),
}));
vi.mock("@/components/TimeAgo", () => ({ TimeAgo: () => null }));
vi.mock("@/components/AvatarStack", () => ({ AvatarStack: () => null }));

import { ConversationRow } from "../ConversationRow";

function conversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: 1 as Conversation["id"],
    name: null,
    avatar: { small: "/c.png", medium: "/c.png", large: "/c.png" },
    isGroup: false,
    createdBy: null,
    participants: [
      { user: { id: 7, name: "Niels", username: "niels", avatar: { small: "", large: "" } }, isSelf: false },
    ] as unknown as Conversation["participants"],
    participantCount: 2,
    lastMessageAt: "2026-01-01T10:00:00Z",
    lastMessage: { excerpt: "Hej med dig", isMine: false } as Conversation["lastMessage"],
    sharedGroups: [],
    state: "accepted",
    isRequest: false,
    muted: false,
    unreadCount: 0,
    hasUnseenActivity: false,
    lastReadMessageId: null,
    can: {
      reply: true, accept: true, decline: true, leave: true, mute: true,
      markRead: true, markUnread: true, addParticipants: false, rename: false, report: true,
    },
    ...overrides,
  } as Conversation;
}

const openMenu = () => fireEvent.click(screen.getByRole("button", { name: "Handlinger for samtalen: Niels" }));
const items = () => screen.getAllByRole("menuitem").map((el) => el.textContent);

describe("ConversationRow read state and its ⋯ (OSO-1640)", () => {
  beforeEach(() => {
    markRead.mockClear();
    markUnread.mockClear();
    mute.mockClear();
    leave.mockClear();
    leaveAsync.mockClear();
    leaveChat.mockClear();
  });

  it("unread: the dot, a bold preview, and Markér som læst in the ⋯ beside the link", () => {
    render(<ConversationRow conversation={conversation({ unreadCount: 2 })} />);
    expect(screen.getByRole("img", { name: /ulæst/i })).toBeDefined();
    expect(screen.getByText("Hej med dig").className).toContain("font-semibold");
    const trigger = screen.getByRole("button", { name: "Handlinger for samtalen: Niels" });
    expect(trigger.closest("a")).toBeNull();
    openMenu();
    expect(items()).toEqual(["Markér som læst", "Slå lyd fra", "Forlad samtalen"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Markér som læst" }));
    expect(markRead).toHaveBeenCalled();
  });

  it("read: no dot, no bold, and Markér som ulæst", () => {
    render(<ConversationRow conversation={conversation()} />);
    expect(screen.queryByRole("img", { name: /ulæst/i })).toBeNull();
    expect(screen.getByText("Hej med dig").className).not.toContain("font-semibold");
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Markér som ulæst" }));
    expect(markUnread).toHaveBeenCalled();
  });

  it("tells a screen reader which conversation is open, not only by its fill", () => {
    const { rerender } = render(<ConversationRow conversation={conversation()} selected />);
    expect(screen.getByRole("link")).toHaveAttribute("aria-current", "page");
    rerender(<ConversationRow conversation={conversation()} />);
    expect(screen.getByRole("link")).not.toHaveAttribute("aria-current");
  });

  it("an attachment-only last message shows its icon and kind, not an empty line (OSO-708)", () => {
    const lastMessage = { excerpt: "", isMine: true, attachmentKind: "video" } as Conversation["lastMessage"];
    render(<ConversationRow conversation={conversation({ lastMessage })} />);
    const line = screen.getByText("Du: Video");
    expect(line.querySelector("svg")).not.toBeNull();
  });

  it("a reaction on my message (unseen activity) reads as unread (OSO-847)", () => {
    render(<ConversationRow conversation={conversation({ hasUnseenActivity: true })} />);
    expect(screen.getByRole("img", { name: /ulæst/i })).toBeDefined();
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Markér som læst" }));
    expect(markRead).toHaveBeenCalled();
  });

  it("a request is neither read nor unread, and the server's `can` decides the rest", () => {
    render(
      <ConversationRow
        conversation={conversation({
          isRequest: true,
          unreadCount: 1,
          can: { ...conversation().can, mute: false },
        })}
      />,
    );
    openMenu();
    expect(items()).toEqual(["Forlad samtalen"]);
  });

  it("draws no ⋯ at all when the server allows none of its rows", () => {
    const none = { ...conversation().can, mute: false, leave: false, markRead: false, markUnread: false };
    render(<ConversationRow conversation={conversation({ can: none })} />);
    expect(screen.queryByRole("button", { name: "Handlinger for samtalen: Niels" })).toBeNull();
  });

  it("Slå lyd fra is a second step: the four durations and Tilbage, each named with the step", () => {
    render(<ConversationRow conversation={conversation()} />);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Slå lyd fra" }));
    expect(items()).toEqual([
      "Slå lyd fra: I 1 time",
      "Slå lyd fra: I 8 timer",
      "Slå lyd fra: I 24 timer",
      "Slå lyd fra: Indtil jeg slår den til",
      "Tilbage",
    ]);
    // Focus is on the first duration, not lost with the row pressed.
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Slå lyd fra: I 1 time" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Slå lyd fra: I 8 timer" }));
    expect(mute).toHaveBeenCalledWith(8, expect.anything());
  });

  it("Tilbage goes back to the first step", () => {
    render(<ConversationRow conversation={conversation()} />);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Slå lyd fra" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Tilbage" }));
    expect(items()).toEqual(["Markér som ulæst", "Slå lyd fra", "Forlad samtalen"]);
    // On the row the step was entered from.
    expect(screen.getByRole("menuitem", { name: "Slå lyd fra" })).toHaveFocus();
  });

  describe("muted", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-11-30T10:00:00"));
    });
    afterEach(() => vi.useRealTimers());

    it("says when a timed mute ends, and one press unmutes", () => {
      const until = new Date("2026-11-30T14:30:00").toISOString();
      render(<ConversationRow conversation={conversation({ muted: true, mutedUntil: until })} />);
      expect(screen.getByLabelText("Notifikationer slået fra")).toBeInTheDocument();
      openMenu();
      fireEvent.click(screen.getByRole("menuitem", { name: "Slå lyd til (slået fra til 14.30)" }));
      expect(mute).toHaveBeenCalledWith(false, expect.anything());
    });

    it("names the day when the end is not today, and says nothing of an end there is none of", () => {
      const until = new Date("2026-12-01T09:00:00").toISOString();
      const { unmount } = render(<ConversationRow conversation={conversation({ muted: true, mutedUntil: until })} />);
      openMenu();
      expect(screen.getByRole("menuitem", { name: "Slå lyd til (slået fra til tirsdag 09.00)" })).toBeInTheDocument();
      unmount();
      render(<ConversationRow conversation={conversation({ muted: true, mutedUntil: null })} />);
      openMenu();
      expect(screen.getByRole("menuitem", { name: "Slå lyd til" })).toBeInTheDocument();
    });

    it("a mute whose end has passed is over, whatever the last poll said", () => {
      const until = new Date("2026-11-30T09:00:00").toISOString();
      render(<ConversationRow conversation={conversation({ muted: true, mutedUntil: until })} />);
      expect(screen.queryByLabelText("Notifikationer slået fra")).toBeNull();
      openMenu();
      expect(screen.getByRole("menuitem", { name: "Slå lyd fra" })).toBeInTheDocument();
    });
  });

  it("Forlad samtalen asks first", () => {
    render(<ConversationRow conversation={conversation()} />);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Forlad samtalen" }));
    expect(leave).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "Forlad samtalen?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Forlad" }));
    expect(leave).toHaveBeenCalled();
  });

  it("Forlad chatten leaves a group's own chat without asking, closes the menu, and focus goes on to the next row's ⋯", () => {
    const groupChat = conversation({
      isGroup: true,
      name: "Niels",
      group: { id: 5, slug: "5", name: "Alfa" } as Conversation["group"],
    });
    render(
      <div data-conversation-list tabIndex={-1}>
        <ConversationRow conversation={groupChat} />
        <ConversationRow conversation={conversation({ id: 2 as Conversation["id"], name: "Bente", isGroup: true })} />
      </div>,
    );
    openMenu();
    expect(screen.queryByRole("menuitem", { name: "Forlad samtalen" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Forlad chatten" }));
    expect(leaveChat).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    // Closed at once, not left open over the next row while the leave is on its way.
    expect(screen.queryByRole("menuitem", { name: "Forlad chatten" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Handlinger for samtalen: Bente" }));
  });
});

describe("ConversationRow preview sender (OSO-1059)", () => {
  const author = { id: 9, name: "Mette Frederiksen", avatar: { small: "", large: "" } };
  const last = (o: object) =>
    ({ excerpt: "Hej alle", isMine: false, author, attachmentKind: null, ...o }) as Conversation["lastMessage"];

  it("someone leaving or coming back is the thread's own sentence, with no name in front", () => {
    const { unmount } = render(
      <ConversationRow conversation={conversation({ isGroup: true, lastMessage: last({ excerpt: "", actionCode: "user_left" }) })} />,
    );
    expect(screen.getByText("Mette Frederiksen forlod samtalen")).toBeDefined();
    unmount();
    render(<ConversationRow conversation={conversation({ lastMessage: last({ excerpt: "", actionCode: "user_rejoined" }) })} />);
    expect(screen.getByText("Mette Frederiksen kom tilbage til samtalen")).toBeDefined();
  });

  // OSO-1713: who came in by the invitation link; a removal has no name on the row and stays generic.
  it("says who joined through the invitation link, and keeps a removal generic", () => {
    const { unmount } = render(
      <ConversationRow conversation={conversation({ isGroup: true, lastMessage: last({ excerpt: "", actionCode: "joined_via_link" }) })} />,
    );
    expect(screen.getByText("Mette Frederiksen kom med via invitationslinket")).toBeDefined();
    unmount();
    render(<ConversationRow conversation={conversation({ isGroup: true, lastMessage: last({ excerpt: "", actionCode: "participant_removed" }) })} />);
    expect(screen.getByText("Mette Frederiksen opdaterede samtalen")).toBeDefined();
  });

  it("a missed call without the calls experiment is the thread's generic line, not a return", () => {
    // `call_missed` asks the calls experiment (OSO-1656), which reads /me: off here.
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ConversationRow conversation={conversation({ lastMessage: last({ excerpt: "", actionCode: "call_missed" }) })} />
      </QueryClientProvider>,
    );
    expect(screen.getByText("Mette Frederiksen opdaterede samtalen")).toBeDefined();
  });

  it("a group names the sender by first name", () => {
    render(<ConversationRow conversation={conversation({ isGroup: true, lastMessage: last({}) })} />);
    expect(screen.getByText("Mette: Hej alle")).toBeDefined();
  });

  it("a group says Du for your own message", () => {
    render(<ConversationRow conversation={conversation({ isGroup: true, lastMessage: last({ isMine: true }) })} />);
    expect(screen.getByText("Du: Hej alle")).toBeDefined();
  });

  /** drizzle/0214: a reaction newer than the last message is the line, named in a 1:1 too. */
  it("a reaction reads Mette: ❤️ → the message it is on", () => {
    const reaction = (over: Partial<NonNullable<Conversation["lastReaction"]>>) =>
      ({
        emoji: "❤️",
        isMine: false,
        author: { id: 9, name: "Mette Roer" },
        excerpt: "Eye of Sauron",
        attachmentKind: null,
        ...over,
      }) as NonNullable<Conversation["lastReaction"]>;
    const { unmount } = render(
      <ConversationRow conversation={conversation({ lastMessage: last({ isMine: true }), lastReaction: reaction({}) })} />,
    );
    expect(screen.getByText("Mette: ❤️ → Eye of Sauron")).toBeDefined();
    unmount();
    const mine = render(<ConversationRow conversation={conversation({ lastMessage: last({}), lastReaction: reaction({ isMine: true }) })} />);
    expect(screen.getByText("Du: ❤️ → Eye of Sauron")).toBeDefined();
    mine.unmount();
    render(<ConversationRow conversation={conversation({ lastMessage: last({}), lastReaction: reaction({ excerpt: "" }) })} />);
    expect(screen.getByText("Mette: ❤️")).toBeDefined();
  });

  it("a 1:1 shows only the text", () => {
    render(<ConversationRow conversation={conversation({ lastMessage: last({}) })} />);
    expect(screen.getByText("Hej alle")).toBeDefined();
  });

  it("a group with no author (deleted account) shows only the text; a nameless one is Ukendt", () => {
    const { unmount } = render(<ConversationRow conversation={conversation({ isGroup: true, lastMessage: last({ author: null }) })} />);
    expect(screen.getByText("Hej alle")).toBeDefined();
    unmount();
    render(<ConversationRow conversation={conversation({ isGroup: true, lastMessage: last({ author: { ...author, name: null } }) })} />);
    expect(screen.getByText("Ukendt: Hej alle")).toBeDefined();
  });

  // OSO-1612: the server writes a card's line whole, and sends no author with it.
  it("a post's card shows the server's line alone, with no Du or name in front", () => {
    const lastMessage = last({ author: null, isMine: false, excerpt: "Peter lavede et opslag: Arbejdsdag i haven" });
    render(<ConversationRow conversation={conversation({ isGroup: true, lastMessage })} />);
    expect(screen.getByText("Peter lavede et opslag: Arbejdsdag i haven")).toBeDefined();
  });
});

describe("ConversationRow face (OSO-1633)", () => {
  const group = { id: 5, slug: "familien", name: "Familien" } as Conversation["group"];

  it("a group's own chat wears the group's cover as a rounded square, as the group's rows do", () => {
    const avatar = { small: "/api/v1/media/9/card", medium: "/api/v1/media/9/card", large: "/api/v1/media/9/card" };
    const { container } = render(<ConversationRow conversation={conversation({ group, isGroup: true, avatar })} />);
    const img = container.querySelector("img")!;
    expect(img.getAttribute("src")).toBe("/api/v1/media/9/card");
    expect(img.className).toContain("rounded-lg");
    expect(img.className).not.toContain("rounded-full");
  });

  it("a group's own chat with no cover shows the group's initials, not the server's round letter", () => {
    const avatar = { small: "/api/v1/media/letter-avatars/F/48.png", medium: "", large: "" };
    const { container } = render(<ConversationRow conversation={conversation({ group, isGroup: true, avatar })} />);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("Fa").className).toContain("rounded-lg");
  });

  it("any other conversation keeps the server's round face", () => {
    const { container } = render(<ConversationRow conversation={conversation()} />);
    expect(container.querySelector("img")!.className).toContain("rounded-full");
  });
});
