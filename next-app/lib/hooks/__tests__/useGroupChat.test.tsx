import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { Group } from "@theta/api-client";
import type { Conversation } from "@/lib/api/messages";

/**
 * THE GROUP PAGE'S CHAT TAB (group chat opt-in): where it goes — the group's
 * own page for its chat — and what its badge counts: a joined, unmuted
 * member's unread messages, and nothing for anybody else.
 */

const seat = vi.hoisted(() => ({ conversation: undefined as Partial<Conversation> | undefined, asked: [] as number[] }));
vi.mock("@/lib/hooks/useConversation", () => ({
  useConversation: (id: number) => {
    seat.asked.push(id);
    return { data: id > 0 ? seat.conversation : undefined };
  },
}));

import { groupChatKey, useGroupChatLink } from "../useGroupChat";

let queryClient: QueryClient;
function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

const group = { slug: "alfa", viewerMembership: { status: "active" } } as unknown as Group;

function chat(conversationId: number | null, joined: boolean) {
  queryClient.setQueryData(groupChatKey("alfa"), { conversationId, joined, can: { create: false } });
}

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  seat.conversation = { unreadCount: 4, muted: false, mutedUntil: null };
  seat.asked = [];
});

describe("useGroupChatLink", () => {
  it("is the group's own chat page, with the unread count of a joined member", () => {
    chat(77, true);
    const { result } = renderHook(() => useGroupChatLink(group), { wrapper });
    expect(result.current).toEqual({ href: "/grupper/alfa/chat", unread: 4 });
  });

  it("counts nothing for a member who has not joined, and does not ask for the chat", () => {
    chat(77, false);
    const { result } = renderHook(() => useGroupChatLink(group), { wrapper });
    expect(result.current).toEqual({ href: "/grupper/alfa/chat", unread: 0 });
    expect(seat.asked.every((id) => id === 0)).toBe(true);
  });

  it("counts nothing for a muted chat", () => {
    chat(77, true);
    seat.conversation = { unreadCount: 4, muted: true, mutedUntil: null };
    const { result } = renderHook(() => useGroupChatLink(group), { wrapper });
    expect(result.current?.unread).toBe(0);
  });

  it("is no tab while the group has no chat", () => {
    chat(null, false);
    const { result } = renderHook(() => useGroupChatLink(group), { wrapper });
    expect(result.current).toBeNull();
  });
});
