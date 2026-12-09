import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Suspense, act } from "react";
import type { Conversation } from "@/lib/api/messages";

/**
 * THE GROUP'S CHAT TAB (group chat opt-in): the chat drawn inside the group
 * page — the thread, read-only with "Deltag i chatten" for a member who has
 * not joined (that is the thread's own, tested there) — or, where the group
 * has no chat, a line that says so, and for an admin the way to turn it on.
 */

const state = vi.hoisted(() => ({
  group: null as Record<string, unknown> | null,
  chat: undefined as { conversationId: number | null; joined: boolean; can: { create: boolean } } | undefined,
  chatEnabled: [] as boolean[],
  chatFailed: false,
  refetch: vi.fn(),
}));

vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
vi.mock("@/lib/hooks/useGroupPage", () => ({ useV1Group: () => ({ data: state.group }) }));
vi.mock("@/lib/hooks/useGroupChat", () => ({
  useGroupChat: (_ref: string, enabled: boolean) => {
    state.chatEnabled.push(enabled);
    return state.chatFailed
      ? { data: undefined, isLoading: false, isError: true, refetch: state.refetch }
      : { data: enabled ? state.chat : undefined, isLoading: false, isError: false, refetch: state.refetch };
  },
}));
vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
const seated = { id: 77, preview: false } as unknown as Conversation;
vi.mock("@/app/beskeder/ConversationThread", () => ({
  ConversationThread: ({
    conversationId,
    autoFocus,
    renderHeader,
  }: {
    conversationId: number;
    autoFocus?: boolean;
    renderHeader?: (c: Conversation) => React.ReactNode;
  }) => (
    <div data-testid="thread" data-id={conversationId} data-autofocus={String(autoFocus)}>
      {renderHeader?.(seated)}
    </div>
  ),
}));
vi.mock("@/app/beskeder/ConversationMenu", () => ({
  ConversationMenu: ({ conversation }: { conversation: Conversation }) => (
    <button type="button" data-testid="menu" data-id={conversation.id}>
      Samtaleindstillinger
    </button>
  ),
}));

import GroupChatPage from "../page";

function group(overrides: Record<string, unknown> = {}) {
  return {
    id: 5,
    slug: "alfa",
    name: "Alfa",
    viewerMembership: { status: "active", role: "member" },
    can: { readContent: true, moderate: false, administer: false },
    ...overrides,
  };
}

async function renderPage(slug = "alfa") {
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <GroupChatPage params={Promise.resolve({ slug })} />
      </Suspense>,
    );
  });
}

beforeEach(() => {
  state.group = group();
  state.chat = { conversationId: 77, joined: false, can: { create: false } };
  state.chatEnabled = [];
  state.chatFailed = false;
  state.refetch.mockReset();
});

describe("GroupChatPage", () => {
  it("renders the thread inside the group page", async () => {
    await renderPage();
    const thread = screen.getByTestId("thread");
    expect(thread).toHaveAttribute("data-id", "77");
    // The caret stays where the reader put it: this is a page of the group.
    expect(thread).toHaveAttribute("data-autofocus", "false");
    // The chat's ⋯ in its header: Forlad chatten, mute.
    expect(screen.getByTestId("menu")).toHaveAttribute("data-id", "77");
    // The tab's name, for a screen reader landing here.
    expect(screen.getByRole("heading", { name: "Chat" })).toBeInTheDocument();
  });

  it("scrolls the page once, so the chat's bottom (the join bar or the composer) is in view", async () => {
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    try {
      await renderPage();
      expect(scroll).toHaveBeenCalledTimes(1);
      expect(scroll).toHaveBeenCalledWith({ block: "end" });
      expect(scroll.mock.contexts[0]).toBe(screen.getByTestId("thread").parentElement);
    } finally {
      scroll.mockRestore();
    }
  });

  it("reaches the chat by the group's number too, as the opt-in notice links it", async () => {
    state.group = group({ slug: "5" });
    await renderPage("5");
    expect(screen.getByTestId("thread")).toHaveAttribute("data-id", "77");
  });

  it("a group without a chat says so", async () => {
    state.chat = { conversationId: null, joined: false, can: { create: false } };
    await renderPage();
    expect(screen.queryByTestId("thread")).toBeNull();
    expect(screen.getByText("Gruppen har ingen chat.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Slå gruppechatten til" })).toBeNull();
  });

  it("says a failed read as a failure, not as no chat, and asks again", async () => {
    state.chatFailed = true;
    await renderPage();
    expect(screen.queryByText("Gruppen har ingen chat.")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("Chatten kunne ikke hentes.");
    fireEvent.click(screen.getByRole("button", { name: "Prøv igen" }));
    expect(state.refetch).toHaveBeenCalled();
  });

  it("offers an admin the way to turn it on", async () => {
    state.group = group({ can: { readContent: true, moderate: true, administer: true } });
    state.chat = { conversationId: null, joined: false, can: { create: true } };
    await renderPage();
    expect(screen.getByRole("link", { name: "Slå gruppechatten til" })).toHaveAttribute(
      "href",
      "/grupper/alfa/admin/gruppechat",
    );
  });

  it("is for members: a reader who is not one is told so, and the chat is not asked for", async () => {
    state.group = group({ viewerMembership: null });
    await renderPage();
    expect(screen.queryByTestId("thread")).toBeNull();
    expect(screen.getByText("Gruppens chat er kun for medlemmer.")).toBeInTheDocument();
    expect(state.chatEnabled.every((on) => !on)).toBe(true);
  });
});
