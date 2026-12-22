import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import type { Conversation, UserSummary } from "@/lib/api/messages";
import { ThetaError } from "@theta/api-client";

const { renameConversationMock, getBlocksMock, setMutedMock, setPostCardPushMock, searchRecipientsMock, addParticipantsMock, startConversationMock, leaveConversationMock, routerPush } =
  vi.hoisted(() => ({
    leaveConversationMock: vi.fn(),
    routerPush: vi.fn(),
    renameConversationMock: vi.fn(),
    getBlocksMock: vi.fn(),
    setMutedMock: vi.fn(),
    setPostCardPushMock: vi.fn(),
    searchRecipientsMock: vi.fn(),
    addParticipantsMock: vi.fn(),
    startConversationMock: vi.fn(),
  }));

vi.mock("@/lib/api/messages", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/messages")>()),
  renameConversation: renameConversationMock,
  getBlocks: getBlocksMock,
  setMuted: setMutedMock,
  setPostCardPush: setPostCardPushMock,
  searchRecipients: searchRecipientsMock,
  addParticipants: addParticipantsMock,
  startConversation: startConversationMock,
  leaveConversation: leaveConversationMock,
}));

// Whom an add reaches as a request (OSO-1576): each person's own answer.
const requestFor = vi.hoisted(() => ({ ids: new Set<number>() }));
vi.mock("@/lib/hooks/useUserMessaging", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hooks/useUserMessaging")>()),
  useUsersMessaging: (ids: number[]) => ids.map((id) => ({ data: { firstMessageIsRequest: requestFor.ids.has(id) } })),
}));

// How many each shared group has: "Vælg alle fra" is only for one a conversation can hold.
const groupSize = vi.hoisted(() => ({ of: {} as Record<string, number> }));
vi.mock("@/lib/hooks/useGroupPage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hooks/useGroupPage")>()),
  useV1Group: (slug: string) => ({ data: { memberCount: groupSize.of[slug] ?? 5 } }),
}));

// The link part is its own business (ConversationInvite.test): here, where the dialog shows it.
vi.mock("../ConversationInviteLink", () => ({
  ConversationInviteLink: ({ conversationId, name, createAtOnce }: { conversationId: number; name: string; createAtOnce?: boolean }) => (
    <div data-testid="invite-link" data-conversation={conversationId} data-name={name} data-at-once={String(!!createAtOnce)} />
  ),
}));

import { ConversationMenu } from "../ConversationMenu";
import { arrivedForLink, arrivingForLink } from "../AddParticipantsDialog";

// A chat's "Anmeld" and "Om samtalen" go to their pages on a phone through
// the router (OSO-1532); here there is no app router to ask.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ push: routerPush, replace: vi.fn(), back: vi.fn(), forward: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
}));

let queryClient: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function user(id: number, name: string): UserSummary {
  return {
    id: id as UserSummary["id"],
    name,
    avatar: { small: "/s.png", medium: "/m.png", large: "/l.png" },
    isBot: false,
    nameVerified: false,
  };
}

function conversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: 1 as Conversation["id"],
    name: null,
    avatar: { small: "/c.png", medium: "/c.png", large: "/c.png" },
    isGroup: true,
    isSelfConversation: false,
    group: null,
    createdBy: null,
    addedBy: null,
    participants: [
      { user: user(1, "Anna Andersen"), isSelf: true },
      { user: user(2, "Bo Bendtsen"), isSelf: false },
      { user: user(3, "Carla Carlsen"), isSelf: false },
    ],
    participantCount: 3,
    formerParticipants: [],
    deletedParticipantCount: 0,
    lastMessageAt: "2026-01-01T10:00:00Z",
    lastMessage: null,
    sharedGroups: [],
    senderContext: null,
    state: "accepted",
    isRequest: false,
    muted: false,
    postCardPush: null,
    activeCall: null,
    unreadCount: 0,
    hasUnseenActivity: false,
    lastReadMessageId: null,
    preview: false,
    can: {
      reply: true,
      accept: true,
      decline: true,
      leave: true,
      mute: true,
      markRead: true,
      markUnread: true,
      addParticipants: false,
      startGroup: false,
      inviteLink: false,
      removeParticipants: false,
      call: false,
      rename: true,
      report: true,
      join: false,
    },
    ...overrides,
  };
}

function openMenu() {
  fireEvent.click(screen.getByLabelText("Samtaleindstillinger"));
}

beforeEach(() => {
  renameConversationMock.mockReset();
  getBlocksMock.mockReset();
  setMutedMock.mockReset();
  setMutedMock.mockResolvedValue(undefined);
  getBlocksMock.mockResolvedValue({ items: [], hasMore: false, nextCursor: null });
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
});

/**
 * jsdom has no layout engine, so the trigger has to be given the rect a real
 * browser would produce. jsdom's viewport is 768px tall.
 */
function stubTriggerRect(top: number) {
  const original = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    return { top, bottom: top + 28, left: 300, right: 328, width: 28, height: 28 } as DOMRect;
  };
  return () => {
    Element.prototype.getBoundingClientRect = original;
  };
}

function menuPanel() {
  return screen.getByText("Slå lyd fra").closest('div[class*="absolute"]') as HTMLElement;
}

/**
 * OSO-555. `ChatDock`'s row is `fixed bottom-0`, so a minimized window is 48px
 * of header on the bottom edge of the screen: a dropdown that only ever opened
 * downward opened below the viewport every time, which read as the ⋮ doing
 * nothing at all.
 */
describe("ConversationMenu — which way the dropdown opens", () => {
  it("opens upward when the trigger is on the bottom edge of the screen", () => {
    const restore = stubTriggerRect(740);
    try {
      render(<ConversationMenu conversation={conversation()} compact />, { wrapper });
      openMenu();

      expect(menuPanel().className).toContain("bottom-full");
      expect(menuPanel().className).not.toContain("top-full");
    } finally {
      restore();
    }
  });

  /**
   * Flipping up is only half an answer on a short window: with no room on
   * either side "above" wins as the larger, and an uncapped 344px menu is then
   * drawn straight past the top edge with nothing to scroll.
   */
  it("caps itself at the room it actually has, and scrolls inside it", () => {
    const restore = stubTriggerRect(260);
    const height = window.innerHeight;
    window.innerHeight = 300;
    try {
      render(<ConversationMenu conversation={conversation()} compact />, { wrapper });
      openMenu();

      const panel = menuPanel();
      expect(panel.className).toContain("overflow-y-auto");
      expect(parseFloat(panel.style.maxHeight)).toBeLessThanOrEqual(300);
    } finally {
      window.innerHeight = height;
      restore();
    }
  });

  it("still opens downward wherever there is room, which is the page header", () => {
    const restore = stubTriggerRect(100);
    try {
      render(<ConversationMenu conversation={conversation()} />, { wrapper });
      openMenu();

      expect(menuPanel().className).toContain("top-full");
    } finally {
      restore();
    }
  });
});

describe("ConversationMenu — naming the conversation", () => {
  it("offers the item when the SERVER says can.rename, and saves the trimmed name", async () => {
    renameConversationMock.mockResolvedValue(conversation({ name: "Fredagsholdet" }));
    render(<ConversationMenu conversation={conversation()} />, { wrapper });

    openMenu();
    fireEvent.click(screen.getByText("Giv samtalen et navn"));

    fireEvent.change(screen.getByLabelText("Samtalens navn"), {
      target: { value: "  Fredagsholdet  " },
    });
    fireEvent.click(screen.getByText("Gem"));

    await waitFor(() =>
      expect(renameConversationMock).toHaveBeenCalledWith(1, "Fredagsholdet"),
    );
  });

  /**
   * The gate is `can.rename` and nothing else. Counting participants in the
   * client is exactly the divergence D11 exists to stop — and this file has
   * already had that bug once, on `addParticipants`.
   */
  it("hides the item entirely when the server says false, group or not", async () => {
    render(
      <ConversationMenu
        conversation={conversation({
          can: { ...conversation().can, rename: false },
        })}
      />,
      { wrapper },
    );

    openMenu();
    expect(screen.queryByText("Giv samtalen et navn")).not.toBeInTheDocument();
    expect(screen.queryByText("Ret samtalens navn")).not.toBeInTheDocument();
  });

  it("says RET rather than GIV once there is a name, and clears it with an empty field", async () => {
    renameConversationMock.mockResolvedValue(conversation({ name: null }));
    render(<ConversationMenu conversation={conversation({ name: "Fredagsholdet" })} />, {
      wrapper,
    });

    openMenu();
    fireEvent.click(screen.getByText("Ret samtalens navn"));

    fireEvent.change(screen.getByLabelText("Samtalens navn"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByText("Gem"));

    // NULL, not "": clearing the field is "use the participant names again",
    // and the empty string would be a name nothing can render.
    await waitFor(() => expect(renameConversationMock).toHaveBeenCalledWith(1, null));
  });
});

// OSO-1612: a group chat member's own switch for the push of a post's card.
describe("ConversationMenu — Notifikationer om opslag delt i chatten", () => {
  it("is a switch that shows the seat's setting and writes the other one", async () => {
    setPostCardPushMock.mockReset();
    setPostCardPushMock.mockResolvedValue({ ...conversation(), postCardPush: false });
    queryClient.setQueryData(["v1", "conversation", 1], conversation({ postCardPush: true }));
    render(<ConversationMenu conversation={conversation({ postCardPush: true })} />, { wrapper });

    openMenu();
    const toggle = screen.getByRole("switch", { name: "Notifikationer om opslag delt i chatten" });
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);

    await waitFor(() => expect(setPostCardPushMock).toHaveBeenCalledWith(1, false));
    // The server's answer is the conversation's new setting.
    await waitFor(() =>
      expect(queryClient.getQueryData<Conversation>(["v1", "conversation", 1])?.postCardPush).toBe(false),
    );
  });

  it("says a failed save under the switch, announced, with the menu's rows still in reach", async () => {
    setPostCardPushMock.mockReset();
    setPostCardPushMock.mockRejectedValue(new Error("nope"));
    render(<ConversationMenu conversation={conversation({ postCardPush: true })} />, { wrapper });

    openMenu();
    const toggle = screen.getByRole("switch", { name: "Notifikationer om opslag delt i chatten" });
    fireEvent.click(toggle);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Indstillingen kunne ikke gemmes. Prøv igen.");
    // In the menu's own flow, under its row: not a box laid over the menu.
    expect(menuPanel().contains(alert)).toBe(true);
    expect(alert.className).not.toContain("absolute");
    expect(toggle).toBeChecked();
  });

  it("sends two quick presses one after the other, in order", async () => {
    setPostCardPushMock.mockReset();
    let releaseFirst: (() => void) | null = null;
    setPostCardPushMock.mockImplementationOnce(
      () => new Promise((resolve) => (releaseFirst = () => resolve({ ...conversation(), postCardPush: false }))),
    );
    setPostCardPushMock.mockResolvedValue({ ...conversation(), postCardPush: true });
    render(<ConversationMenu conversation={conversation({ postCardPush: true })} />, { wrapper });

    openMenu();
    const toggle = screen.getByRole("switch", { name: "Notifikationer om opslag delt i chatten" });
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());
    fireEvent.click(toggle);
    await new Promise((r) => setTimeout(r, 20));
    expect(setPostCardPushMock).toHaveBeenCalledTimes(1);

    releaseFirst!();
    await waitFor(() => expect(setPostCardPushMock).toHaveBeenCalledTimes(2));
    expect(setPostCardPushMock.mock.calls.map((c) => c[1])).toEqual([false, true]);
  });

  it("is not there when it does not apply: no group chat, sharing off, or the bell already covers it", () => {
    render(<ConversationMenu conversation={conversation({ postCardPush: null })} />, { wrapper });

    openMenu();
    expect(screen.queryByRole("switch")).toBeNull();
  });
});

// A group's own chat: the mute as a switch, above the post-card one. Members
// flipped the post-card switch thinking it silenced the chat.
describe("ConversationMenu — Notifikationer fra chatten", () => {
  const groupChat = (overrides: Partial<Conversation> = {}) =>
    conversation({
      group: { id: 7 as NonNullable<Conversation["group"]>["id"], slug: "7", name: "Haveklubben" },
      postCardPush: true,
      ...overrides,
    });
  const seat = (muted: boolean) => ({ ...groupChat(), muted, mutedUntil: null });

  it("is there in a group's chat, on while not muted, above the post-card switch", () => {
    render(<ConversationMenu conversation={groupChat()} />, { wrapper });
    openMenu();
    const switches = screen.getAllByRole("switch");
    expect(switches.map((s) => s.getAttribute("aria-labelledby"))).toEqual([
      "chat-notifications-1",
      "post-card-push-1",
    ]);
    expect(screen.getByRole("switch", { name: "Notifikationer fra chatten" })).toBeChecked();
  });

  it("is not there in a group conversation that is not a group's chat, nor where muting is not allowed", () => {
    const { unmount } = render(<ConversationMenu conversation={conversation()} />, { wrapper });
    openMenu();
    expect(screen.queryByRole("switch", { name: "Notifikationer fra chatten" })).toBeNull();
    unmount();

    render(
      <ConversationMenu conversation={groupChat({ can: { ...conversation().can, mute: false } })} />,
      { wrapper },
    );
    openMenu();
    expect(screen.queryByRole("switch", { name: "Notifikationer fra chatten" })).toBeNull();
  });

  it("off mutes until turned back on, and the menu stays open", async () => {
    setMutedMock.mockResolvedValue(seat(true));
    render(<ConversationMenu conversation={groupChat()} />, { wrapper });
    openMenu();
    fireEvent.click(screen.getByRole("switch", { name: "Notifikationer fra chatten" }));
    await waitFor(() => expect(setMutedMock).toHaveBeenCalledWith(1, null));
    expect(screen.getByRole("switch", { name: "Notifikationer fra chatten" })).toBeInTheDocument();
  });

  it("on unmutes", async () => {
    setMutedMock.mockResolvedValue(seat(false));
    render(<ConversationMenu conversation={groupChat({ muted: true, mutedUntil: null })} />, { wrapper });
    openMenu();
    const toggle = screen.getByRole("switch", { name: "Notifikationer fra chatten" });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    await waitFor(() => expect(setMutedMock).toHaveBeenCalledWith(1, false));
  });

  it("a timed mute shows off, with its end under the switch", () => {
    const until = new Date(Date.now() + 3_600_000).toISOString();
    render(<ConversationMenu conversation={groupChat({ muted: true, mutedUntil: until })} />, { wrapper });
    openMenu();
    const toggle = screen.getByRole("switch", { name: "Notifikationer fra chatten" });
    expect(toggle).not.toBeChecked();
    expect(toggle).toHaveAccessibleDescription(/^Lyd slået fra til /);
  });

  /**
   * The menu as the thread draws it: its conversation read from the cache, so
   * what the server's answer writes there (or does not, on a failure) is what
   * the switches show next.
   */
  function LiveMenu({ initial }: { initial: Conversation }) {
    const [c, setC] = useState(initial);
    useEffect(
      () =>
        queryClient.getQueryCache().subscribe(() => {
          const next = queryClient.getQueryData<Conversation>(["v1", "conversation", 1]);
          if (next) setC(next);
        }),
      [],
    );
    return <ConversationMenu conversation={c} />;
  }
  function renderLive(initial: Conversation) {
    queryClient.setQueryData(["v1", "conversation", 1], initial);
    render(<LiveMenu initial={initial} />, { wrapper });
    openMenu();
  }
  function deferred<T>() {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
    return { promise, resolve, reject };
  }
  const cardSwitch = () => screen.getByRole("switch", { name: "Notifikationer om opslag delt i chatten" });
  const NOT_IN_EFFECT = "Gælder, når notifikationer fra chatten er slået til.";

  it("shows the value pressed while it saves, and the server's answer after", async () => {
    const save = deferred<ReturnType<typeof seat>>();
    setMutedMock.mockReturnValue(save.promise);
    renderLive(groupChat());
    const toggle = screen.getByRole("switch", { name: "Notifikationer fra chatten" });

    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());
    // Already off while it saves: the card switch says it is not in effect.
    expect(cardSwitch()).toHaveAccessibleDescription(NOT_IN_EFFECT);

    save.resolve(seat(true));
    await waitFor(() =>
      expect(queryClient.getQueryData<Conversation>(["v1", "conversation", 1])?.muted).toBe(true),
    );
    expect(toggle).not.toBeChecked();
    expect(cardSwitch()).toHaveAccessibleDescription(NOT_IN_EFFECT);
  });

  it("muted, the post-card switch keeps its value but shows it is not in effect, and why", () => {
    renderLive(groupChat({ muted: true, mutedUntil: null, postCardPush: true }));
    const card = cardSwitch();
    // Its own setting is untouched: still on, drawn grey (the Switch's `muted`), with the hint under it.
    expect(card).toBeChecked();
    expect(card.className).toContain("bg-control-muted");
    expect(card).toHaveAccessibleDescription(NOT_IN_EFFECT);
    expect(screen.getByText(NOT_IN_EFFECT)).toBeInTheDocument();
  });

  it("not muted, the post-card switch is drawn as working, with no hint", () => {
    renderLive(groupChat());
    const card = cardSwitch();
    expect(card).toBeChecked();
    expect(card.className).not.toContain("bg-control-muted");
    expect(card).not.toHaveAttribute("aria-describedby");
    expect(screen.queryByText(NOT_IN_EFFECT)).toBeNull();
  });

  it("says a failed save under the switch, and puts the switch back", async () => {
    const save = deferred<ReturnType<typeof seat>>();
    setMutedMock.mockReturnValue(save.promise);
    renderLive(groupChat());
    const toggle = screen.getByRole("switch", { name: "Notifikationer fra chatten" });

    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());

    save.reject(new Error("nope"));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Indstillingen kunne ikke gemmes. Prøv igen.");
    expect(menuPanel().contains(alert)).toBe(true);
    // Back on, as the server still has it, and the card switch is in effect again.
    expect(toggle).toBeChecked();
    expect(queryClient.getQueryData<Conversation>(["v1", "conversation", 1])?.muted).toBe(false);
    expect(screen.queryByText(NOT_IN_EFFECT)).toBeNull();
  });
});

describe("ConversationMenu — a failed action", () => {
  /** No "Markér som ulæst" here: the envelope on the inbox row does that (Thea, 2026-10-07). */
  it("offers no mark-unread item in the thread's menu", () => {
    render(<ConversationMenu conversation={conversation()} />, { wrapper });

    openMenu();
    expect(screen.queryByText("Markér som ulæst")).not.toBeInTheDocument();
  });

  /**
   * The message used to be cleared only by the NEXT action, so it stood for the
   * life of the component — and with the placement hook keyed to it, kept that
   * subscribed to scroll and resize for just as long, in every docked window.
   */
  it("goes away on an outside click, rather than standing until the next action", async () => {
    setMutedMock.mockRejectedValue(new Error("nope"));
    render(<ConversationMenu conversation={conversation()} />, { wrapper });

    openMenu();
    fireEvent.click(screen.getByText("Slå lyd fra"));
    fireEvent.click(screen.getByRole("button", { name: "Slå lyd fra: I 1 time" }));
    const message = "Indstillingen kunne ikke gemmes. Prøv igen.";
    await waitFor(() => expect(screen.getByText(message)).toBeInTheDocument());

    fireEvent.mouseDown(document.body);

    await waitFor(() => expect(screen.queryByText(message)).not.toBeInTheDocument());
  });
});

describe("ConversationMenu — Slå lyd fra (OSO-1640)", () => {
  it("offers the same four durations as the inbox row, and sends the chosen one", async () => {
    render(<ConversationMenu conversation={conversation()} />, { wrapper });
    openMenu();
    fireEvent.click(screen.getByText("Slå lyd fra"));
    expect(screen.getByRole("button", { name: "Slå lyd fra: I 1 time" })).toHaveFocus();
    expect(screen.getByRole("button", { name: "Slå lyd fra: Indtil jeg slår den til" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Slå lyd fra: I 24 timer" }));
    await waitFor(() => expect(setMutedMock).toHaveBeenCalledWith(1, 24));
    // Back on ⋮, not on the page.
    expect(screen.getByLabelText("Samtaleindstillinger")).toHaveFocus();
  });

  it("Tilbage puts focus back on Slå lyd fra", () => {
    render(<ConversationMenu conversation={conversation()} />, { wrapper });
    openMenu();
    fireEvent.click(screen.getByText("Slå lyd fra"));
    fireEvent.click(screen.getByRole("button", { name: "Tilbage" }));
    expect(screen.getByRole("button", { name: "Slå lyd fra" })).toHaveFocus();
  });

  it("muted, one press unmutes", async () => {
    render(<ConversationMenu conversation={conversation({ muted: true, mutedUntil: null })} />, { wrapper });
    openMenu();
    fireEvent.click(screen.getByText("Slå lyd til"));
    await waitFor(() => expect(setMutedMock).toHaveBeenCalledWith(1, false));
    expect(screen.getByLabelText("Samtaleindstillinger")).toHaveFocus();
  });
});

describe("ConversationMenu — Om samtalen", () => {
  /** The docked window's way to the participants and their profiles. */
  it("offers it when the frame can show it, and closes the menu", () => {
    const onShowInfo = vi.fn();
    render(<ConversationMenu conversation={conversation()} onShowInfo={onShowInfo} />, {
      wrapper,
    });

    openMenu();
    fireEvent.click(screen.getByText("Om samtalen"));

    expect(onShowInfo).toHaveBeenCalled();
    expect(screen.queryByText("Om samtalen")).not.toBeInTheDocument();
  });

  it("is absent where the frame has its own way in", () => {
    render(<ConversationMenu conversation={conversation()} />, { wrapper });

    openMenu();
    expect(screen.queryByText("Om samtalen")).not.toBeInTheDocument();
  });
});

/**
 * OSO-910: "Tilføj deltagere" offers "Vælg alle fra <gruppe>" for each group
 * the whole room shares — the only groups whose members the route will seat.
 */
describe("ConversationMenu — adding a group's members", () => {
  const group = (id: number, slug: string, name: string, members: UserSummary[]) => ({
    group: { id: id as Conversation["sharedGroups"][number]["group"]["id"], slug, name },
    members: members.map((u) => ({ user: u, joinedAt: null })),
  });
  const bo = user(2, "Bo Bendtsen");
  const carla = user(3, "Carla Carlsen");

  function openAdd(sharedGroups: Conversation["sharedGroups"]) {
    render(
      <ConversationMenu
        conversation={conversation({
          sharedGroups,
          can: { ...conversation().can, addParticipants: true },
        })}
      />,
      { wrapper },
    );
    openMenu();
    fireEvent.click(screen.getByText("Tilføj deltagere"));
  }

  beforeEach(() => {
    searchRecipientsMock.mockReset();
    addParticipantsMock.mockReset();
    addParticipantsMock.mockResolvedValue(conversation());
  });

  it("picks every member of a shared group who is not in the room yet, bots aside", async () => {
    searchRecipientsMock.mockResolvedValue({
      items: [bo, carla, user(4, "Dina Dahl"), { ...user(5, "Theta-bot"), isBot: true }],
      hasMore: false,
      nextCursor: null,
    });
    openAdd([group(10, "haven", "Haven", [bo, carla]), group(11, "cykler", "Cykler", [bo])]);

    fireEvent.click(await screen.findByRole("button", { name: "Vælg alle fra Haven" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Tilføj" })).toBeEnabled());
    // Cykler lacks Carla, so the route would refuse its members.
    expect(screen.queryByText("Vælg alle fra Cykler")).toBeNull();
    expect(searchRecipientsMock).not.toHaveBeenCalledWith("", "cykler");

    fireEvent.click(screen.getByRole("button", { name: "Tilføj" }));
    fireEvent.click(screen.getByRole("button", { name: "Tilføj alligevel" }));
    await waitFor(() => expect(addParticipantsMock).toHaveBeenCalledWith(1, [4]));
  });

  /** OSO-1563: the history goes with the room, so "Tilføj" asks first and offers a new group chat. */
  it("asks first, naming who will see the earlier messages", async () => {
    searchRecipientsMock.mockResolvedValue({
      items: [bo, carla, user(4, "Dina Dahl"), user(6, "Erik Eriksen")],
      hasMore: false,
      nextCursor: null,
    });
    openAdd([group(10, "haven", "Haven", [bo, carla])]);
    fireEvent.click(await screen.findByRole("button", { name: "Vælg alle fra Haven" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Tilføj" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Tilføj" }));

    expect(
      screen.getByRole("heading", { name: "Dina Dahl og Erik Eriksen kan se alle tidligere beskeder i samtalen." }),
    ).toBeInTheDocument();
    expect(addParticipantsMock).not.toHaveBeenCalled();

    expect(screen.queryByText(/som en anmodning/)).toBeNull();

    // Annullér: nothing added, the dialog gone.
    fireEvent.click(screen.getByRole("button", { name: "Annullér" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(addParticipantsMock).not.toHaveBeenCalled();
  });

  it("says which newcomers get it as a request (OSO-1576)", async () => {
    requestFor.ids = new Set([6]);
    searchRecipientsMock.mockResolvedValue({
      items: [bo, carla, user(4, "Dina Dahl"), user(6, "Erik Eriksen")],
      hasMore: false,
      nextCursor: null,
    });
    openAdd([group(10, "haven", "Haven", [bo, carla])]);
    fireEvent.click(await screen.findByRole("button", { name: "Vælg alle fra Haven" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Tilføj" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Tilføj" }));
    expect(
      screen.getByText("Erik Eriksen får samtalen som en anmodning, fordi I ikke har skrevet sammen før."),
    ).toBeInTheDocument();
    requestFor.ids = new Set();
  });

  it("starts Ny besked with everyone here and the people picked instead, when asked", async () => {
    routerPush.mockReset();
    searchRecipientsMock.mockResolvedValue({
      items: [bo, carla, user(4, "Dina Dahl")],
      hasMore: false,
      nextCursor: null,
    });
    openAdd([group(10, "haven", "Haven", [bo, carla])]);
    fireEvent.click(await screen.findByRole("button", { name: "Vælg alle fra Haven" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Tilføj" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Tilføj" }));
    fireEvent.click(screen.getByRole("button", { name: "Opret ny gruppechat i stedet" }));

    // Everyone here but you, and the people picked.
    expect(routerPush).toHaveBeenCalledWith("/beskeder/ny?til-ids=2,3,4");
    expect(addParticipantsMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  /** OSO-1341: a refused add is said in the dialog, in the server's words, not under the backdrop. */
  it("shows the server's refusal inside the dialog", async () => {
    searchRecipientsMock.mockResolvedValue({
      items: [bo, carla, user(4, "Dina Dahl")],
      hasMore: false,
      nextCursor: null,
    });
    const refusal = "Dina Dahl modtager kun beskeder fra sine kontakter og folk i fælles grupper";
    addParticipantsMock.mockRejectedValueOnce(new ThetaError({ code: "forbidden", message: refusal, status: 403 }));
    openAdd([group(10, "haven", "Haven", [bo, carla])]);

    fireEvent.click(await screen.findByRole("button", { name: "Vælg alle fra Haven" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Tilføj" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Tilføj" }));
    fireEvent.click(screen.getByRole("button", { name: "Tilføj alligevel" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(refusal);
    expect(screen.getByRole("dialog")).toContainElement(alert);
    expect(screen.queryByText("Deltagerne kunne ikke tilføjes. Prøv igen.")).toBeNull();
  });

  it("closes from the ✕ or Escape, and every way out drops what was picked", async () => {
    searchRecipientsMock.mockResolvedValue({
      items: [bo, carla, user(4, "Dina Dahl")],
      hasMore: false,
      nextCursor: null,
    });
    openAdd([group(10, "haven", "Haven", [bo, carla])]);
    expect(screen.queryByRole("button", { name: "Annullér" })).toBeNull();

    fireEvent.click(await screen.findByRole("button", { name: "Vælg alle fra Haven" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Tilføj" })).toBeEnabled());
    expect(screen.getByRole("button", { name: "Tilføj" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Luk" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    openMenu();
    fireEvent.click(screen.getByText("Tilføj deltagere"));
    expect(screen.getByRole("button", { name: "Tilføj" })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  /** Everybody read counts against the day's allowance, so opening the dialog reads nobody. */
  it("reads a group's members when it is pressed, and says when none of them can be added", async () => {
    searchRecipientsMock.mockImplementation(async (_term: string, slug: string) =>
      slug === "haven"
        ? { items: [bo, carla], hasMore: false, nextCursor: null }
        : { items: [bo, carla, user(4, "Dina Dahl")], hasMore: true, nextCursor: null },
    );
    openAdd([group(10, "haven", "Haven", [bo, carla]), group(12, "by", "Byen", [bo, carla])]);
    const haven = await screen.findByRole("button", { name: "Vælg alle fra Haven" });
    // Not the picker's own empty-field list (OSO-2340), which names no group.
    const groupReads = () => searchRecipientsMock.mock.calls.filter(([, slug]) => slug);
    expect(groupReads()).toHaveLength(0);

    fireEvent.click(haven);
    expect(await screen.findByText("Der er ingen nye at tilføje fra Haven")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Vælg alle fra Byen" }));
    expect(await screen.findByText("Du kan højst have 100 deltagere i en samtale")).toBeInTheDocument();
    expect(groupReads()).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Tilføj" })).toBeDisabled();
  });

  it("is not offered for a group no conversation can hold", async () => {
    groupSize.of = { by: 101 };
    openAdd([group(10, "haven", "Haven", [bo, carla]), group(12, "by", "Byen", [bo, carla])]);
    await screen.findByRole("button", { name: "Vælg alle fra Haven" });
    expect(screen.queryByText("Vælg alle fra Byen")).toBeNull();
    groupSize.of = {};
  });

  it("does not ask to add anybody while a group is being read", async () => {
    let finish: (v: unknown) => void = () => {};
    searchRecipientsMock.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    openAdd([group(10, "haven", "Haven", [bo, carla]), group(12, "by", "Byen", [bo, carla])]);
    fireEvent.click(await screen.findByRole("button", { name: "Vælg alle fra Haven" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Vælg alle fra Byen" })).toBeDisabled());
    expect(screen.getByRole("button", { name: "Tilføj" })).toBeDisabled();
    finish({ items: [bo, carla, user(4, "Dina Dahl")], hasMore: false, nextCursor: null });
    await waitFor(() => expect(screen.getByRole("button", { name: "Tilføj" })).toBeEnabled());
  });

  it("says the server's refusal when the members cannot be read", async () => {
    searchRecipientsMock.mockRejectedValue(new ThetaError({ code: "rateLimited", message: "Prøv igen i morgen.", status: 429 }));
    openAdd([group(10, "haven", "Haven", [bo, carla])]);
    fireEvent.click(await screen.findByRole("button", { name: "Vælg alle fra Haven" }));
    expect(await screen.findByText("Prøv igen i morgen.")).toBeInTheDocument();
  });
});

describe("ConversationMenu — Forlad samtalen", () => {
  it("tells a 1:1 how to come back, and both that it is gone with its notifications", () => {
    const { unmount } = render(<ConversationMenu conversation={conversation({ isGroup: false })} />, { wrapper });
    openMenu();
    fireEvent.click(screen.getByText("Forlad samtalen"));
    expect(screen.getByText(/Vil du skrive til personen på ny, vender du tilbage til samtalen/)).toBeInTheDocument();
    unmount();

    render(<ConversationMenu conversation={conversation({ isGroup: true })} />, { wrapper });
    openMenu();
    fireEvent.click(screen.getByText("Forlad samtalen"));
    expect(
      screen.getByText(/Vil du skrive til de samme personer på ny, vender du tilbage til samtalen/),
    ).toBeInTheDocument();
    expect(screen.queryByText("Slet samtale")).toBeNull();
  });
});

/**
 * A GROUP'S OWN CHAT IS LEFT IN ONE CLICK (group chat opt-in): joining again
 * is one click too, so there is nothing to ask. The server answers the
 * preview, which the thread turns into in place — so the frame is not told
 * the conversation is gone.
 */
describe("ConversationMenu — Forlad chatten", () => {
  const groupChat = () => conversation({ group: { id: 5, slug: "5", name: "Alfa" } as Conversation["group"] });

  it("Forlad chatten leaves a group chat without asking", async () => {
    const onGone = vi.fn();
    leaveConversationMock.mockReset().mockResolvedValue({ ...groupChat(), preview: true, state: "left" });
    render(<ConversationMenu conversation={groupChat()} onGone={onGone} />, { wrapper });
    openMenu();
    expect(screen.queryByText("Forlad samtalen")).toBeNull();
    fireEvent.click(screen.getByText("Forlad chatten"));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(leaveConversationMock).toHaveBeenCalledWith(1));
    await waitFor(() => expect(queryClient.getQueryData(["v1", "conversation", 1])).toMatchObject({ preview: true }));
    expect(onGone).not.toHaveBeenCalled();
  });

  it("says so when leaving fails", async () => {
    leaveConversationMock.mockReset().mockRejectedValue(new Error("nope"));
    render(<ConversationMenu conversation={groupChat()} />, { wrapper });
    openMenu();
    fireEvent.click(screen.getByText("Forlad chatten"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Samtalen kunne ikke forlades. Prøv igen.");
  });
});

describe("ConversationMenu — a note to yourself", () => {
  it("is one row, with no divider and no empty section under it", () => {
    const self = conversation({ isGroup: false });
    render(
      <ConversationMenu
        conversation={{
          ...self,
          isSelfConversation: true,
          can: { ...self.can, leave: false, report: false },
          participants: self.participants.filter((p) => p.isSelf),
        }}
      />,
      { wrapper },
    );
    openMenu();
    expect(screen.queryByText("Forlad samtalen")).toBeNull();
    expect(document.querySelector(".border-t")).toBeNull();
  });
});

describe("ConversationMenu — Escape", () => {
  it("closes the menu and puts focus back on ⋮", () => {
    render(<ConversationMenu conversation={conversation({ isGroup: true })} />, { wrapper });
    openMenu();
    expect(screen.getByText("Forlad samtalen")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByText("Forlad samtalen"), { key: "Escape" });
    expect(screen.queryByText("Forlad samtalen")).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText("Samtaleindstillinger"));
  });
});

// OSO-1713: people and the link are one entry, "Tilføj deltagere", and one dialog.
describe("Tilføj deltagere: the search and the link in one dialog", () => {
  const withCan = (can: Partial<Conversation["can"]>) => conversation({ name: "Fredagsholdet", can: { ...conversation().can, ...can } });

  it("is not in the menu when the viewer may neither pick people nor share a link", () => {
    render(<ConversationMenu conversation={conversation()} />, { wrapper });
    openMenu();
    expect(screen.queryByText("Tilføj deltagere")).not.toBeInTheDocument();
    // The separate entry is gone.
    expect(screen.queryByText("Inviter med link")).not.toBeInTheDocument();
  });

  it("has the link on top and the search under it, each a labelled part, and makes no link by opening", () => {
    render(<ConversationMenu conversation={withCan({ addParticipants: true, inviteLink: true })} />, { wrapper });
    openMenu();
    expect(screen.queryByText("Inviter med link")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("Tilføj deltagere"));

    const dialog = screen.getByRole("dialog");
    const linkPart = within(dialog).getByRole("region", { name: "Del et link" });
    const people = within(dialog).getByRole("region", { name: "Tilføj personer på Theta" });
    const part = within(linkPart).getByTestId("invite-link");
    expect(part.dataset.conversation).toBe("1");
    expect(part.dataset.name).toBe("Fredagsholdet");
    expect(part.dataset.atOnce).toBe("false");
    // Link, then search: the page's order is the keyboard's.
    expect(linkPart.compareDocumentPosition(people) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const search = within(people).getByRole("combobox");
    expect(document.activeElement).not.toBe(search);
    expect(within(dialog).getByRole("button", { name: "Tilføj" })).toBeDisabled();
  });

  it("is the link part alone in a full conversation, and the search alone where a link is not the viewer's to share", () => {
    const full = render(<ConversationMenu conversation={withCan({ inviteLink: true })} />, { wrapper });
    openMenu();
    fireEvent.click(screen.getByText("Tilføj deltagere"));
    expect(screen.getByTestId("invite-link")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tilføj" })).not.toBeInTheDocument();
    full.unmount();

    render(<ConversationMenu conversation={withCan({ addParticipants: true })} />, { wrapper });
    openMenu();
    fireEvent.click(screen.getByText("Tilføj deltagere"));
    expect(screen.queryByTestId("invite-link")).not.toBeInTheDocument();
    // Alone, the search has the caret at once and no heading of its own.
    expect(document.activeElement).toBe(screen.getByRole("combobox"));
    expect(screen.queryByText("Tilføj personer på Theta")).not.toBeInTheDocument();
  });

  describe("in a 1:1", () => {
    const oneToOne = () =>
      conversation({
        isGroup: false,
        participants: conversation().participants.slice(0, 2),
        participantCount: 2,
        can: { ...conversation().can, addParticipants: false, startGroup: true },
      });

    beforeEach(() => {
      startConversationMock.mockReset();
      addParticipantsMock.mockReset();
      routerPush.mockReset();
    });

    function openLinkPart() {
      render(<ConversationMenu conversation={oneToOne()} />, { wrapper });
      openMenu();
      fireEvent.click(screen.getByText("Start en gruppe"));
      return within(screen.getByRole("dialog")).getByRole("region", { name: "Del et link" });
    }

    it("says a link starts a new group chat and the 1:1 stays private, and makes nothing by opening", () => {
      const linkPart = openLinkPart();
      expect(
        within(linkPart).getByText(
          "Et link starter en ny gruppesamtale med dig og Bo Bendtsen. Din samtale med Bo Bendtsen forbliver privat.",
        ),
      ).toBeInTheDocument();
      // No link of the 1:1's own.
      expect(screen.queryByTestId("invite-link")).not.toBeInTheDocument();
      // Link, then search, as in a group: the search is a labelled part and does not take the caret.
      const people = screen.getByRole("region", { name: "Tilføj personer på Theta" });
      expect(linkPart.compareDocumentPosition(people) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(document.activeElement).not.toBe(within(people).getByRole("combobox"));
      expect(startConversationMock).not.toHaveBeenCalled();
    });

    it("starts one new group chat with the two of them, however fast it is pressed, and goes there with the link open", async () => {
      let answer: (c: { id: number }) => void = () => {};
      startConversationMock.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
      const press = within(openLinkPart()).getByRole("button", { name: "Del et link" });
      fireEvent.click(press);
      fireEvent.click(press);
      await waitFor(() => expect(startConversationMock).toHaveBeenCalled());
      answer({ id: 77 });
      // Nothing in the address says "make a link": the arrival is handed over in memory, once.
      await waitFor(() => expect(routerPush).toHaveBeenCalledWith("/beskeder/77"));
      expect(arrivingForLink(77)).toBe(true);
      expect(arrivingForLink(1)).toBe(false);
      arrivedForLink();
      expect(arrivingForLink(77)).toBe(false);
      expect(startConversationMock).toHaveBeenCalledTimes(1);
      // No name and no message: the two of them, as a group.
      expect(startConversationMock.mock.calls[0]![0]).toEqual({ startAsGroup: true, recipientUserIds: [2] });
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("says so when the chat cannot be started, and stays", async () => {
      startConversationMock.mockRejectedValue(new Error("nope"));
      fireEvent.click(within(openLinkPart()).getByRole("button", { name: "Del et link" }));
      expect((await screen.findByRole("alert")).textContent).toBe("Samtalen kunne ikke oprettes. Prøv igen.");
      expect(routerPush).not.toHaveBeenCalled();
    });

    // A group started with no message is refused where the other would get it as a request.
    it("says a refusal in the server's own words, and the search is still there", async () => {
      const refusal = "Du har ikke skrevet med Bo Bendtsen før. Skriv en første besked for at starte samtalen.";
      startConversationMock.mockRejectedValue(new ThetaError({ code: "forbidden", message: refusal, status: 403 }));
      fireEvent.click(within(openLinkPart()).getByRole("button", { name: "Del et link" }));
      expect((await screen.findByRole("alert")).textContent).toBe(refusal);
      expect(routerPush).not.toHaveBeenCalled();
      expect(arrivingForLink(77)).toBe(false);
      expect(screen.getByRole("combobox")).toBeInTheDocument();
    });

    it("is a NEW group with the other person and whoever is picked, and adds nobody to the 1:1", async () => {
      searchRecipientsMock.mockResolvedValue({ items: [user(4, "Dina Dahl")], hasMore: false, nextCursor: null });
      openLinkPart();
      const dialog = screen.getByRole("dialog");
      expect(within(dialog).getByRole("heading", { name: "Start en gruppe" })).toBeInTheDocument();
      expect(within(dialog).getByText("Vælg, hvem der skal med i en ny gruppesamtale med dig og Bo Bendtsen.")).toBeInTheDocument();
      const submit = within(dialog).getByRole("button", { name: "Start en gruppe" });
      expect(submit).toBeDisabled();
      fireEvent.change(within(dialog).getByRole("combobox"), { target: { value: "Dina" } });
      fireEvent.click(await within(dialog).findByText("Dina Dahl"));
      fireEvent.click(submit);
      // No question about the history: the new group has none. Straight to Ny besked with both.
      expect(routerPush).toHaveBeenCalledWith("/beskeder/ny?til-ids=2,4");
      expect(addParticipantsMock).not.toHaveBeenCalled();
    });

    it("is not there in a 1:1 with a bot, which a new conversation would leave out", () => {
      const withBot = oneToOne();
      const bot = { ...withBot.participants[1]!, user: { ...withBot.participants[1]!.user, isBot: true } };
      render(<ConversationMenu conversation={{ ...withBot, participants: [withBot.participants[0]!, bot] }} />, { wrapper });
      openMenu();
      expect(screen.queryByText("Start en gruppe")).not.toBeInTheDocument();
      expect(screen.queryByText("Tilføj deltagere")).not.toBeInTheDocument();
    });

    it("is not there in a note to yourself, which neither grows nor starts groups", () => {
      const self = {
        ...oneToOne(),
        isSelfConversation: true,
        participants: oneToOne().participants.slice(0, 1),
        can: { ...oneToOne().can, startGroup: false },
      };
      render(<ConversationMenu conversation={self} />, { wrapper });
      openMenu();
      expect(screen.queryByText("Start en gruppe")).not.toBeInTheDocument();
      expect(screen.queryByText("Tilføj deltagere")).not.toBeInTheDocument();
    });
  });

  it("opens on the link alone, made at once, on a chat arrived at from a 1:1's link part", () => {
    render(<ConversationMenu conversation={withCan({ addParticipants: true, inviteLink: true })} addAtStart />, { wrapper });
    expect(screen.getByTestId("invite-link").dataset.atOnce).toBe("true");
    // The reader asked for a link: no search and no "Tilføj", only the way on.
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByText("Tilføj personer på Theta")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tilføj" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Gå til samtalen" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // From the menu afterwards it is the whole dialog, and makes nothing by opening.
    openMenu();
    fireEvent.click(screen.getByText("Tilføj deltagere"));
    expect(screen.getByRole("combobox")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tilføj" })).toBeInTheDocument();
  });
});
