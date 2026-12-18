import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Conversation, UserSummary } from "@/lib/api/messages";

/**
 * "Om samtalen" for a group's own chat (OSO-1016): whose chat it is, as a link
 * to the group, instead of a DM's "I er begge medlemmer af" — and you among
 * the "N deltagere", as you are in every group conversation.
 */

const stub: { conversation: Conversation | null } = { conversation: null };
vi.mock("@/lib/hooks/useConversation", () => ({
  useConversation: () => ({ data: stub.conversation }),
}));

import { ConversationDetailsContent, ConversationDetailsRail, ConversationInfoDialog } from "../ConversationDetails";

const user = (id: number, name: string): UserSummary =>
  ({ id, name, avatar: { small: "", medium: "", large: "" }, isBot: false }) as UserSummary;

function conversation(overrides: Partial<Conversation>): Conversation {
  return {
    id: 1,
    name: "Familien",
    avatar: { small: "", medium: "", large: "" },
    isGroup: true,
    group: null,
    createdBy: null,
    participants: [
      { user: user(7, "Esther Lindholm"), isSelf: false },
      { user: user(9, "Niels Melballe"), isSelf: true },
    ],
    participantCount: 2,
    formerParticipants: [],
    lastMessageAt: "2026-01-01T10:00:00Z",
    lastMessage: null,
    sharedGroups: [
      {
        group: { id: 5, slug: "5", name: "Familien" },
        members: [{ user: user(7, "Esther Lindholm"), joinedAt: "2026-01-01T10:00:00Z" }],
      },
    ],
    state: "accepted",
    isRequest: false,
    muted: false,
    unreadCount: 0,
    hasUnseenActivity: false,
    lastReadMessageId: null,
    can: {},
    ...overrides,
  } as unknown as Conversation;
}

describe("Om samtalen", () => {
  it("says a group's chat is for the members of the group, and lists you too", () => {
    stub.conversation = conversation({ group: { id: 5, name: "Familien", slug: "5" } as Conversation["group"] });
    render(<ConversationDetailsContent conversationId={1} />);

    const line = screen.getByText(/Gruppechat for medlemmerne af/);
    expect(line.querySelector("a")?.getAttribute("href")).toBe("/grupper/5");
    expect(screen.queryByText(/I er begge medlemmer af/)).toBeNull();
    expect(screen.getByRole("link", { name: "Niels Melballe" })).toBeInTheDocument();
    expect(screen.getByText("Dig")).toBeInTheDocument();
  });

  it("sends a big group's chat to its member list for the rest (OSO-1029)", () => {
    stub.conversation = conversation({
      group: { id: 5, name: "Familien", slug: "5" } as Conversation["group"],
      participantCount: 40,
      sharedGroups: [],
    });
    render(<ConversationDetailsContent conversationId={1} />);
    expect(screen.getByRole("link", { name: "og 38 medlemmer mere — se alle" })).toHaveAttribute("href", "/grupper/5/medlemmer");
    // No "no shared groups with you" under each name: it is the group's chat.
    expect(screen.queryByText(/Ingen fælles grupper/)).toBeNull();
  });

  it("keeps a DM's shared-group line, and a 1:1 lists only the other person", () => {
    stub.conversation = conversation({ name: null, isGroup: false });
    render(<ConversationDetailsContent conversationId={1} />);

    expect(screen.getByText(/I er begge medlemmer af/)).toBeInTheDocument();
    expect(screen.queryByText("Dig")).toBeNull();
    expect(screen.queryByRole("link", { name: "Niels Melballe" })).toBeNull();
  });

  it("leads from the big picture and name to the group, or the one other person (OSO-2359)", () => {
    const face = () => screen.getByText("Familien", { selector: "p" }).closest("a");
    stub.conversation = conversation({ group: { id: 5, name: "Familien", slug: "5" } as Conversation["group"] });
    const { unmount } = render(<ConversationDetailsContent conversationId={1} />);
    expect(face()).toHaveAttribute("href", "/grupper/5");
    unmount();

    // A group of people has no one page to lead to.
    stub.conversation = conversation({});
    const again = render(<ConversationDetailsContent conversationId={1} />);
    expect(face()).toBeNull();
    again.unmount();

    stub.conversation = conversation({ name: null, isGroup: false });
    render(<ConversationDetailsContent conversationId={1} />);
    const links = screen.getAllByRole("link", { name: "Esther Lindholm" });
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["/profil/7", "/profil/7"]); // the face, and the list
  });

  it("lists the other half of a 1:1 who left, and a deleted account without a link", () => {
    const self = { user: user(9, "Niels Melballe"), isSelf: true };
    stub.conversation = conversation({
      name: null,
      isGroup: false,
      participants: [self],
      formerParticipants: [{ user: user(7, "Esther Lindholm"), isSelf: false }],
    });
    const { unmount } = render(<ConversationDetailsContent conversationId={1} />);
    expect(screen.getByRole("link", { name: "Esther Lindholm" })).toHaveAttribute("href", "/profil/7");
    expect(screen.getByText("Har forladt samtalen")).toBeInTheDocument();
    unmount();

    stub.conversation = conversation({
      name: null,
      isGroup: false,
      participants: [self],
      deletedParticipantCount: 1,
    });
    render(<ConversationDetailsContent conversationId={1} />);
    expect(screen.getAllByText("Slettet bruger")).toHaveLength(2); // the title, and the list
    expect(screen.queryByRole("link", { name: "Slettet bruger" })).toBeNull();
    expect(screen.getByText("Har forladt samtalen")).toBeInTheDocument();
  });
});

describe("Om samtalen folded to a rail", () => {
  /** The faces drawn (pictures, `alt` empty: the rail is one button). */
  const faces = (container: HTMLElement) =>
    [...container.querySelectorAll("img")].map((img) => img.getAttribute("src"));

  it("shows you first, then the others, as pictures only", () => {
    stub.conversation = conversation({});
    const { container } = render(<ConversationDetailsRail conversationId={1} />);
    expect(faces(container)).toHaveLength(2);
    expect(screen.queryAllByRole("link")).toHaveLength(0);
  });

  it("shows the other half of a 1:1 who left, and a deleted account, as the details list them", () => {
    const self = { user: user(9, "Niels Melballe"), isSelf: true };
    stub.conversation = conversation({
      name: null,
      isGroup: false,
      participants: [self],
      formerParticipants: [{ user: user(7, "Esther Lindholm"), isSelf: false }],
    });
    const { container, unmount } = render(<ConversationDetailsRail conversationId={1} />);
    expect(faces(container)).toHaveLength(2);
    unmount();

    stub.conversation = conversation({ name: null, isGroup: false, participants: [self], deletedParticipantCount: 1 });
    const deleted = render(<ConversationDetailsRail conversationId={1} />);
    expect(faces(deleted.container)).toHaveLength(2);
    deleted.unmount();

    // A group DM whose others all left is not a 1:1: only you, as the details say.
    stub.conversation = conversation({
      participants: [self],
      formerParticipants: [{ user: user(7, "Esther Lindholm"), isSelf: false }],
    });
    expect(faces(render(<ConversationDetailsRail conversationId={1} />).container)).toHaveLength(1);
  });

  it("counts the seats a group's chat did not send", () => {
    stub.conversation = conversation({
      group: { id: 5, name: "Familien", slug: "5" } as Conversation["group"],
      participantCount: 40,
    });
    render(<ConversationDetailsRail conversationId={1} />);
    expect(screen.getByText("+38")).toBeInTheDocument();
  });
});

describe("Om samtalen as a dialog", () => {
  it("has its title and the X, which closes it", () => {
    stub.conversation = conversation({});
    const onClose = vi.fn();
    render(<ConversationInfoDialog conversationId={1} open onClose={onClose} />);

    expect(screen.getByRole("dialog", { name: "Om samtalen" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Om samtalen" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Luk" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("closes when a link inside it is followed, where asked", () => {
    stub.conversation = conversation({ group: { id: 5, name: "Familien", slug: "5" } as Conversation["group"] });
    const onClose = vi.fn();
    render(<ConversationInfoDialog conversationId={1} open onClose={onClose} closeOnLink />);

    // The face's link and the line's both lead to the group; the face is first.
    fireEvent.click(screen.getAllByRole("link", { name: "Familien" })[0]);
    expect(onClose).toHaveBeenCalled();
  });
});
