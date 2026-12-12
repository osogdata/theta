import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Conversation, UserSummary } from "@/lib/api/messages";
import { conversationsKey } from "@/lib/hooks/useConversations";
import { MessengerStandIn } from "../MessengerLayout";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/feed",
  useSearchParams: () => new URLSearchParams(),
}));

function user(id: number, name: string): UserSummary {
  return { id: id as UserSummary["id"], name, avatar: { small: "/s.png", medium: "/m.png", large: "/l.png" }, isBot: false, nameVerified: false };
}

const conversation = {
  id: 7 as Conversation["id"],
  name: null,
  avatar: { small: "/c.png", medium: "/c.png", large: "/c.png" },
  isGroup: false,
  isSelfConversation: false,
  group: null,
  createdBy: user(2, "Bo Bendtsen"),
  participants: [
    { user: user(1, "Anna Andersen"), isSelf: true },
    { user: user(2, "Bo Bendtsen"), isSelf: false },
  ],
  participantCount: 2,
  formerParticipants: [],
  deletedParticipantCount: 0,
  lastMessageAt: "2026-01-01T10:00:00Z",
  lastMessage: null,
  sharedGroups: [],
  state: "accepted",
  isRequest: false,
  muted: false,
  unreadCount: 0,
  hasUnseenActivity: false,
  lastReadMessageId: null,
  can: { reply: true, accept: true, decline: true, leave: true, mute: true, markRead: true, markUnread: true, addParticipants: false, rename: true, report: true },
} as unknown as Conversation;

afterEach(() => vi.unstubAllGlobals());

function renderStandIn(seed: boolean) {
  const fetch = vi.fn<(url: RequestInfo | URL) => Promise<Response>>(async () => new Response(JSON.stringify({ data: { items: [], nextCursor: null } }), { status: 200, headers: { "Content-Type": "application/json" } }));
  vi.stubGlobal("fetch", fetch);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
  if (seed) {
    queryClient.setQueryData(conversationsKey, { pages: [{ items: [conversation], nextCursor: null }], pageParams: [undefined] });
  }
  render(
    <QueryClientProvider client={queryClient}>
      <MessengerStandIn selectedId={7} />
    </QueryClientProvider>,
  );
  return fetch;
}

describe("Beskeder opened from elsewhere", () => {
  it("draws the inbox and the conversation's bar from memory, and asks for nothing", () => {
    const fetch = renderStandIn(true);
    expect(screen.getAllByText("Bo Bendtsen").length).toBeGreaterThan(1);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("is the page's frame when the inbox is not in memory", () => {
    const fetch = renderStandIn(false);
    expect(screen.queryByText("Bo Bendtsen")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("draws the search field and Alle / Ulæste in their places, not ready, either way — the list does not move down when they wake", () => {
    for (const seed of [true, false]) {
      renderStandIn(seed);
      const field = screen.getByPlaceholderText("Søg i beskeder");
      expect(field.closest("[inert]")).not.toBeNull();
      expect(screen.getByText("Alle").closest("[inert]")).toBe(field.closest("[inert]"));
      cleanup();
    }
  });
});
