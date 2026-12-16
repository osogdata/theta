import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import { MessageBubble } from "@/app/beskeder/MessageBubble";
import type { Message, UserSummary } from "@/lib/api/messages";

// A chat's "Anmeld" and "Om samtalen" go to their pages on a phone through
// the router (OSO-1532); here there is no app router to ask.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), forward: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
}));

/**
 * The seam in MessageBubble (OSO-871): in channel mode a DM is a Slack row —
 * your own message too sits on the left with its name above and no violet
 * bubble. Without `row` nothing about the messenger changes.
 */
vi.mock("@/lib/hooks/useLinkPreview", () => ({
  useLinkPreview: () => ({ data: null, isLoading: false, isError: false }),
}));
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const user = (id: number, name: string): UserSummary =>
  ({ id: id as UserSummary["id"], name, avatar: { small: "/a/s.png", medium: "/a/m.png", large: "/a/l.png" }, isBot: false, nameVerified: false });

function message(overrides: Partial<Message> = {}): Message {
  return {
    id: 1 as Message["id"],
    conversationId: 5 as Message["conversationId"],
    kind: "regular",
    actionCode: null,
    actionText: null,
    author: user(7, "Ida"),
    bodyHtml: "<p>Hej fra mig</p>",
    bodyMarkdown: null,
    bodyFormat: 1,
    bodyBlocks: null,
    createdAt: "2026-01-01T10:00:00Z",
    publishedAt: "2026-01-01T10:00:00Z",
    updatedAt: "2026-01-01T10:00:00Z",
    editedAt: null,
    replyToMessageId: null,
    replyTo: null,
    reactions: [],
    attachments: [],
    isMine: true,
    can: { react: true, quote: true, delete: true, edit: true },
    ...overrides,
  } as Message;
}

function renderBubble(row: boolean) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
  );
  return render(<MessageBubble message={message()} showAuthor row={row} />, { wrapper });
}

describe("MessageBubble row", () => {
  it("draws your own message as a row: no bubble, left-aligned, your name above", () => {
    const { container } = renderBubble(true);
    expect(container.querySelector(".theta-message-mine")).toBeNull();
    expect(container.firstElementChild?.className).toContain("justify-start");
    expect(screen.getByText("Ida")).toBeInTheDocument();
  });

  it("leaves the messenger as it was without it: your own message is the violet bubble on the right", () => {
    const { container } = renderBubble(false);
    expect(container.querySelector(".theta-message-mine")).not.toBeNull();
    expect(container.firstElementChild?.className).toContain("justify-end");
  });
});
