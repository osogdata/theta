import { describe, it, expect, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { Conversation } from "@/lib/api/messages";

/** A conversation the inbox already lists is there at once, from its row. */
const { getConversationMock, leaveConversationMock } = vi.hoisted(() => ({
  getConversationMock: vi.fn(() => new Promise(() => {})),
  leaveConversationMock: vi.fn(),
}));

vi.mock("@/lib/api/messages", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/messages")>()),
  getConversation: getConversationMock,
  leaveConversation: leaveConversationMock,
}));

import { useConversation, useLeaveGroupChat } from "../useConversation";
import { conversationsKey } from "../useConversations";

const row = { id: 7, name: "Strikkeklubben" } as unknown as Conversation;

function withInbox(items: Conversation[]) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(conversationsKey, {
    pages: [{ items, nextCursor: null, prevCursor: null, hasMore: false }],
    pageParams: [null],
  });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

describe("useConversation", () => {
  it("starts from the inbox's row, without asking again while the inbox is fresh", () => {
    const { result } = renderHook(() => useConversation(7), { wrapper: withInbox([row]) });
    expect(result.current.data).toBe(row);
    expect(getConversationMock).not.toHaveBeenCalled();
  });

  it("waits for the server for a conversation the inbox does not list", () => {
    const { result } = renderHook(() => useConversation(8), { wrapper: withInbox([row]) });
    expect(result.current.data).toBeUndefined();
    expect(getConversationMock).toHaveBeenCalledWith(8);
  });
});

describe("useLeaveGroupChat", () => {
  it("sends one leave for a chat, however many buttons and menus press it while it is on its way", async () => {
    let answer!: (v: unknown) => void;
    leaveConversationMock.mockImplementation(() => new Promise((r) => (answer = r)));
    const wrapper = withInbox([row]);
    const button = renderHook(() => useLeaveGroupChat(7), { wrapper });
    const menu = renderHook(() => useLeaveGroupChat(7), { wrapper });
    let first!: Promise<boolean>, second!: Promise<boolean>;
    await act(async () => {
      first = button.result.current.leave();
      second = menu.result.current.leave();
    });
    expect(leaveConversationMock).toHaveBeenCalledTimes(1);
    await act(async () => answer({ data: row }));
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    // Done, a later press is a leave of its own.
    await act(async () => void button.result.current.leave());
    expect(leaveConversationMock).toHaveBeenCalledTimes(2);
  });
});
