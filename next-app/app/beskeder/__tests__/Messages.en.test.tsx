import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { Conversation, UserSummary } from "@/lib/api/messages";
import { LocaleProvider } from "@/lib/i18n/client";
import { ConversationMenu } from "../ConversationMenu";
import { RequestBanner } from "../RequestBanner";
import { participantNames, personName, personNameIn } from "../participants";

// A chat's "Anmeld" and "Om samtalen" go to their pages on a phone through
// the router (OSO-1532); here there is no app router to ask.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), forward: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
}));

/**
 * The English path through the messages screens. Every other test here renders
 * without a provider, so it is Danish; this is where a key wired to the wrong
 * message, or a Danish word left behind, shows up.
 */

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return (
    <QueryClientProvider client={queryClient}>
      <LocaleProvider locale="en" enabled>
        {children}
      </LocaleProvider>
    </QueryClientProvider>
  );
}

function user(id: number, name: string | null): UserSummary {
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
    isGroup: false,
    isSelfConversation: false,
    group: null,
    createdBy: user(2, "Bo Bendtsen"),
    addedBy: user(2, "Bo Bendtsen"),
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

describe("participants in English", () => {
  it("labels a nameless person and an empty roster in the given locale", () => {
    expect(personNameIn("en")(user(3, null))).toBe("Unknown");
    expect(participantNames([], { locale: "en" })).toBe("No participants");
    expect(personName(user(3, null), "da")).toBe("Ukendt");
  });
});

describe("ConversationMenu in English", () => {
  it("names every action in English", () => {
    render(<ConversationMenu conversation={conversation({ isGroup: true })} />, { wrapper });
    fireEvent.click(screen.getByLabelText("Conversation settings"));
    expect(screen.getByText("Mute")).toBeInTheDocument();
    expect(screen.getByText("Name the conversation")).toBeInTheDocument();
    expect(screen.getByText("Report a participant")).toBeInTheDocument();
    expect(screen.getByText("Leave the conversation")).toBeInTheDocument();
  });

  it("asks before leaving, in English", () => {
    render(<ConversationMenu conversation={conversation({ isGroup: true })} />, { wrapper });
    fireEvent.click(screen.getByLabelText("Conversation settings"));
    fireEvent.click(screen.getByText("Leave the conversation"));
    expect(screen.getByText("Leave the conversation?")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Leave" })).toBeInTheDocument();
  });
});

describe("RequestBanner in English", () => {
  it("says who wrote, and that they won't be told what you chose", () => {
    render(
      <RequestBanner conversation={conversation({ isRequest: true, state: "pending" })} messages={[]} />,
      { wrapper },
    );
    expect(screen.getByText(/has sent you a message/).textContent).toBe(
      "Bo Bendtsen has sent you a message",
    );
    expect(screen.getByText("No groups in common")).toBeInTheDocument();
    expect(
      screen.getByText(/^Bo won't be told whether you accept or decline\./),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Accept" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Decline" })).toBeInTheDocument();
  });
});
