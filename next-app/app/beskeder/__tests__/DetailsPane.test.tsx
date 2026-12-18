import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { Conversation, UserSummary } from "@/lib/api/messages";

/**
 * Beskeder's details on a wide screen (2026-11-30): a rail of faces that
 * unfolds over the thread. What this pins is what the code review found: the
 * reader's focus is left alone while the page redraws, and an Escape that
 * something else already answered does not fold the details too.
 */

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), forward: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}));
vi.mock("@/lib/hooks/useConversations", () => ({
  conversationsKey: ["v1", "conversations"],
  useConversations: () => ({
    data: { pages: [{ items: [] }] },
    isLoading: false,
    isError: false,
    hasNextPage: false,
    fetchNextPage: vi.fn(),
    isFetchingNextPage: false,
  }),
}));
vi.mock("../BlockedUsers", () => ({ BlockedUsers: () => null }));
// No search typed here: the message search (OSO-815) stays off.
vi.mock("@/lib/hooks/useMessageSearch", () => ({
  useMessageSearch: () => ({ on: false, words: "", hits: [], loading: false, failed: false, hasMore: false, searchingFurther: false, searchFurther: () => {}, retry: () => {} }),
}));
// The thread is not the point: a composer to put focus in.
vi.mock("../ConversationThread", () => ({
  ConversationThread: () => <textarea aria-label="Besked" />,
}));

const user = (id: number, name: string): UserSummary =>
  ({ id, name, avatar: { small: "", medium: "", large: "" }, isBot: false }) as UserSummary;
const conversation = {
  id: 1,
  name: null,
  avatar: { small: "", medium: "", large: "" },
  isGroup: false,
  group: null,
  isSelfConversation: false,
  participants: [
    { user: user(7, "Esther Lindholm"), isSelf: false },
    { user: user(9, "Niels Melballe"), isSelf: true },
  ],
  participantCount: 2,
  formerParticipants: [],
  sharedGroups: [],
  can: {},
} as unknown as Conversation;
vi.mock("@/lib/hooks/useConversation", () => ({
  useConversation: () => ({ data: conversation }),
  knownConversation: () => conversation,
}));

import { MessengerLayout } from "../MessengerLayout";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/hooks/useEscapeLayer";

beforeEach(() => {
  // jsdom has no media queries; this is a wide screen.
  window.matchMedia = vi.fn(() => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  delete (window as { matchMedia?: unknown }).matchMedia;
});

const rail = () => screen.getByRole("button", { name: "Om samtalen" });

describe("Beskeder's details rail", () => {
  it("unfolds from anywhere on the rail, with focus on its way back out", () => {
    render(<MessengerLayout selectedId={1} />);
    expect(screen.queryByRole("region", { name: "Om samtalen" })).toBeNull();
    fireEvent.click(rail());
    expect(screen.getByRole("region", { name: "Om samtalen" })).toBeInTheDocument();
    expect(rail()).toHaveAttribute("aria-expanded", "true");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Luk Om samtalen" }));
  });

  it("leaves focus where the reader put it while the page redraws", () => {
    const { rerender } = render(<MessengerLayout selectedId={1} />);
    fireEvent.click(rail());
    // The participant row's link; the face above it leads to the same profile.
    const profile = screen.getAllByRole("link", { name: "Esther Lindholm" }).at(-1)!;
    act(() => profile.focus());
    rerender(<MessengerLayout selectedId={1} />);
    expect(document.activeElement).toBe(profile);
    expect(screen.getByRole("region", { name: "Om samtalen" })).toBeInTheDocument();
  });

  it("stays open for an Escape a menu already answered, and the next folds it back onto the rail", () => {
    render(<MessengerLayout selectedId={1} />);
    fireEvent.click(rail());
    const handled = (e: KeyboardEvent) => e.preventDefault();
    document.addEventListener("keydown", handled, { capture: true, once: true });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("region", { name: "Om samtalen" })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Om samtalen" })).toBeNull();
    expect(document.activeElement).toBe(rail());
  });

  it("is folded again on coming back to a conversation, however the reader left it", () => {
    const { rerender } = render(<MessengerLayout selectedId={1} />);
    fireEvent.click(rail());
    // Away by keyboard or a notification: no click on the frame folds it.
    rerender(<MessengerLayout selectedId={2} />);
    rerender(<MessengerLayout selectedId={1} />);
    expect(screen.queryByRole("region", { name: "Om samtalen" })).toBeNull();
    expect(rail()).toHaveAttribute("aria-expanded", "false");
  });

  it("leaves Escape to a docked chat window, drawn over it, as on every page", () => {
    function Dock() {
      useEscapeLayer(true, ESCAPE_LAYER.dock);
      return null;
    }
    render(
      <>
        <Dock />
        <MessengerLayout selectedId={1} />
      </>,
    );
    fireEvent.click(rail());
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("region", { name: "Om samtalen" })).toBeInTheDocument();
  });

  it("folds when focus moves into the thread it covers, and leaves focus there", () => {
    render(<MessengerLayout selectedId={1} />);
    fireEvent.click(rail());
    const composer = screen.getByRole("textbox", { name: "Besked" });
    act(() => composer.focus());
    expect(screen.queryByRole("region", { name: "Om samtalen" })).toBeNull();
    expect(document.activeElement).toBe(composer);
  });
});
