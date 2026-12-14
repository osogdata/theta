import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { Conversation } from "@/lib/api/messages";

/**
 * "FORLAD CHATTEN" IN VIEW (group chat opt-in): beside the ⋯, for a group's
 * own chat the reader has joined, and nowhere else. The ⋯'s leave: one
 * press, no question, and the preview the server answers goes in the cache.
 */

const { leaveConversationMock } = vi.hoisted(() => ({ leaveConversationMock: vi.fn() }));
vi.mock("@/lib/api/messages", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/messages")>()),
  leaveConversation: leaveConversationMock,
}));

import { LeaveGroupChatButton } from "../LeaveGroupChatButton";

let queryClient: QueryClient;
function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

const can = {
  reply: true, accept: false, decline: false, leave: true, mute: true, markRead: true, markUnread: true,
  addParticipants: false, startGroup: false, inviteLink: false, removeParticipants: false, call: false, rename: false, report: true, join: false,
};

function groupChat(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: 1,
    isGroup: true,
    group: { id: 5, slug: "alfa", name: "Alfa" },
    preview: false,
    participantCount: 4,
    can,
    ...overrides,
  } as unknown as Conversation;
}

const BUTTON = { name: "Forlad chatten" };

beforeEach(() => {
  leaveConversationMock.mockReset();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});

describe("LeaveGroupChatButton", () => {
  it("is there in a group's own chat the reader has joined", () => {
    render(<LeaveGroupChatButton conversation={groupChat()} />, { wrapper });
    expect(screen.getByRole("button", BUTTON)).toHaveTextContent("Forlad chatten");
  });

  it("is not there in the preview, where Deltag i chatten is the action", () => {
    const preview = groupChat({ preview: true, can: { ...can, leave: false, reply: false, join: true } });
    render(<LeaveGroupChatButton conversation={preview} />, { wrapper });
    expect(screen.queryByRole("button", BUTTON)).toBeNull();
  });

  it("is not there in a group conversation or a 1:1: they are left from the ⋯, with a question", () => {
    const { rerender } = render(<LeaveGroupChatButton conversation={groupChat({ group: null })} />, { wrapper });
    expect(screen.queryByRole("button", BUTTON)).toBeNull();
    rerender(<LeaveGroupChatButton conversation={groupChat({ group: null, isGroup: false })} />);
    expect(screen.queryByRole("button", BUTTON)).toBeNull();
  });

  it("leaves in one press, without asking, and the preview goes in the cache", async () => {
    leaveConversationMock.mockResolvedValue(groupChat({ preview: true, can: { ...can, leave: false, join: true } }));
    render(<LeaveGroupChatButton conversation={groupChat()} />, { wrapper });
    fireEvent.click(screen.getByRole("button", BUTTON));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(queryClient.getQueryData(["v1", "conversation", 1])).toMatchObject({ preview: true }));
    expect(leaveConversationMock).toHaveBeenCalledWith(1);
  });

  it("a double click leaves once", async () => {
    let answer: (c: Conversation) => void = () => {};
    leaveConversationMock.mockImplementation(() => new Promise<Conversation>((resolve) => (answer = resolve)));
    render(<LeaveGroupChatButton conversation={groupChat()} />, { wrapper });
    const button = screen.getByRole("button", BUTTON);
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(button).toHaveAttribute("aria-busy", "true"));
    fireEvent.click(button);
    // Held, not disabled: the focus stays on it while the leave is on its way.
    expect(button).not.toBeDisabled();
    await act(async () => answer(groupChat({ preview: true })));
    expect(leaveConversationMock).toHaveBeenCalledTimes(1);
  });

  it("says so when leaving fails, in the ⋯'s words", async () => {
    leaveConversationMock.mockRejectedValue(new Error("nope"));
    render(<LeaveGroupChatButton conversation={groupChat()} />, { wrapper });
    fireEvent.click(screen.getByRole("button", BUTTON));
    expect(await screen.findByRole("alert")).toHaveTextContent("Samtalen kunne ikke forlades. Prøv igen.");
  });

  it("in a docked window keeps its name, as the tooltip too, when its words give way to the icon", () => {
    render(<LeaveGroupChatButton conversation={groupChat()} iconOnly="narrow" />, { wrapper });
    const button = screen.getByRole("button", BUTTON);
    expect(button).toHaveAttribute("title", "Forlad chatten");
    expect(screen.getByText("Forlad chatten")).toHaveClass("@max-md:sr-only");
  });

  it("atop a thread on a phone is the icon alone, named and with its tooltip, 44px under a finger", () => {
    render(<LeaveGroupChatButton conversation={groupChat()} iconOnly="phone" />, { wrapper });
    const button = screen.getByRole("button", BUTTON);
    expect(button).toHaveAttribute("title", "Forlad chatten");
    expect(button).toHaveClass("pointer-coarse:min-h-11", "pointer-coarse:min-w-11");
    expect(screen.getByText("Forlad chatten")).toHaveClass("max-sm:sr-only");
    expect(button.querySelector("svg")).not.toHaveClass("max-sm:hidden");
  });

  it("on the Chat tab keeps its words at every width", () => {
    render(<LeaveGroupChatButton conversation={groupChat()} />, { wrapper });
    const button = screen.getByRole("button", BUTTON);
    expect(button).not.toHaveAttribute("title");
    expect(screen.getByText("Forlad chatten")).not.toHaveClass("max-sm:sr-only");
  });
});
