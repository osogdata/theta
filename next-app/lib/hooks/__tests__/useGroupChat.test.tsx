import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { Group } from "@theta/api-client";
import type { Conversation } from "@/lib/api/messages";

/**
 * THE GROUP PAGE'S CHAT TAB (group chat opt-in): where it goes — the group's
 * own page for its chat — and what it shows: a joined, unmuted member's
 * unread count; a quiet dot for a member reading along when somebody wrote
 * since this browser last saw the tab, and for a muted member with unread
 * messages.
 */

const seat = vi.hoisted(() => ({ conversation: undefined as Partial<Conversation> | undefined, asked: [] as number[] }));
vi.mock("@/lib/hooks/useConversation", () => ({
  useConversation: (id: number) => {
    seat.asked.push(id);
    return { data: id > 0 ? seat.conversation : undefined };
  },
}));

import { groupChatKey, useGroupChatLink } from "../useGroupChat";
import { markGroupChatSeen } from "@/lib/groupChatSeen";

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
  seat.conversation = { preview: false, unreadCount: 4, muted: false, mutedUntil: null, lastMessage: null };
  seat.asked = [];
  localStorage.clear();
});

describe("useGroupChatLink", () => {
  const reading = (createdAt: string, isMine = false) => {
    seat.conversation = {
      preview: true,
      unreadCount: 0,
      muted: false,
      mutedUntil: null,
      lastMessage: { createdAt, isMine } as Conversation["lastMessage"],
    };
  };

  it("is the group's own chat page, with the unread count of a joined member", () => {
    chat(77, true);
    const { result } = renderHook(() => useGroupChatLink(group), { wrapper });
    expect(result.current).toEqual({ href: "/grupper/alfa/chat", unread: 4, fresh: false });
  });

  it("dots a chat a member reads along in when nobody has looked from here yet", () => {
    chat(77, false);
    reading("2026-12-10T10:00:00.000Z");
    const { result } = renderHook(() => useGroupChatLink(group), { wrapper });
    expect(result.current).toEqual({ href: "/grupper/alfa/chat", unread: 0, fresh: true });
    expect(seat.asked).toContain(77);
  });

  it("drops the dot once the newest message was seen, and brings it back for a newer one", () => {
    chat(77, false);
    reading("2026-12-10T10:00:00.000Z");
    const { result, rerender } = renderHook(() => useGroupChatLink(group), { wrapper });
    act(() => markGroupChatSeen(77, "2026-12-10T10:00:00.000Z"));
    expect(result.current?.fresh).toBe(false);
    reading("2026-12-10T10:05:00.000Z");
    rerender();
    expect(result.current?.fresh).toBe(true);
  });

  it("never moves the seen mark back", () => {
    chat(77, false);
    reading("2026-12-10T10:00:00.000Z");
    markGroupChatSeen(77, "2026-12-10T10:00:00.000Z");
    markGroupChatSeen(77, "2026-12-10T09:00:00.000Z");
    const { result } = renderHook(() => useGroupChatLink(group), { wrapper });
    expect(result.current?.fresh).toBe(false);
  });

  it("keeps a quiet chat that is looked at again among the ones it remembers", () => {
    chat(77, false);
    reading("2026-12-10T10:00:00.000Z");
    markGroupChatSeen(77, "2026-12-10T10:00:00.000Z");
    for (let id = 1000; id < 1099; id++) markGroupChatSeen(id, "2026-12-10T10:00:00.000Z");
    markGroupChatSeen(77, "2026-12-10T10:00:00.000Z"); // looked again: nothing new
    for (let id = 2000; id < 2050; id++) markGroupChatSeen(id, "2026-12-10T10:00:00.000Z");
    const { result } = renderHook(() => useGroupChatLink(group), { wrapper });
    expect(result.current?.fresh).toBe(false);
  });

  it("drops the dot when another tab of this browser saw the chat", () => {
    chat(77, false);
    reading("2026-12-10T10:00:00.000Z");
    const { result } = renderHook(() => useGroupChatLink(group), { wrapper });
    expect(result.current?.fresh).toBe(true);
    const value = JSON.stringify([[77, "2026-12-10T10:00:00.000Z"]]);
    localStorage.setItem("theta.groupChatSeen", value);
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: "theta.groupChatSeen", newValue: value }));
    });
    expect(result.current?.fresh).toBe(false);
  });

  it("does not dot a reader's own last message", () => {
    chat(77, false);
    reading("2026-12-10T10:00:00.000Z", true);
    const { result } = renderHook(() => useGroupChatLink(group), { wrapper });
    expect(result.current?.fresh).toBe(false);
  });

  it("counts nothing for a muted chat, and dots it while it has unread messages", () => {
    chat(77, true);
    seat.conversation = { preview: false, unreadCount: 4, muted: true, mutedUntil: null, lastMessage: null };
    const { result } = renderHook(() => useGroupChatLink(group), { wrapper });
    expect(result.current).toEqual({ href: "/grupper/alfa/chat", unread: 0, fresh: true });
  });

  it("neither counts nor dots a muted chat that is read", () => {
    chat(77, true);
    seat.conversation = { preview: false, unreadCount: 0, muted: true, mutedUntil: null, lastMessage: null };
    const { result } = renderHook(() => useGroupChatLink(group), { wrapper });
    expect(result.current).toEqual({ href: "/grupper/alfa/chat", unread: 0, fresh: false });
  });

  it("is no tab while the group has no chat", () => {
    chat(null, false);
    const { result } = renderHook(() => useGroupChatLink(group), { wrapper });
    expect(result.current).toBeNull();
  });
});
