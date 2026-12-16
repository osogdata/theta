import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import type { Group } from "@theta/api-client";
import { GroupWelcomeCard } from "../GroupWelcomeCard";

/**
 * OSO-347, second cut, narrowed by OSO-561. The card is the group's standing
 * first post: it draws the server-resolved greeting — which is now the group's
 * description and nothing else — for anybody who can read the group, has no
 * close button and asks nothing about the viewer's membership. What is worth
 * testing is the one fallback it owns (no greeting at all) and that nothing
 * about the viewer can make it go away.
 */

const GREETING = "Velkommen! Vi holder fællesspisning hver anden torsdag.";

function makeGroup(overrides: Partial<Group> = {}): Group {
  return {
    id: 1 as Group["id"],
    point: null,
    name: "Havegruppen",
    slug: "havegruppen",
    description: GREETING,
    descriptionHtml: `<p>${GREETING}</p>`,
    descriptionBlocks: null,
    privacyLevel: "public_group",
    welcomeGreeting: GREETING,
    requiresApproval: false,
    applicationQuestions: [],
    sidebarCards: [],
    memberCount: 3,
    memberCountBasis: "live",
    coverImageUrl: null,
    coverThumbUrl: null,
    coverThumbUrl2x: null,
    coverSquareUrl: null,
    coverSquareUrl2x: null,
    baseLocation: null,
    parentGroup: null,
    ancestors: [],
    depth: 1,
    audience: null,
    subGroupCount: 0,
    moderationMode: "flag_mode",
    allowAnonymousPosts: false,
    allowPublicPosts: true,
    sharePostsInChat: false,
    shareEventsInChat: false,
    customEmojisEnabled: false,
    customEmojisWhoCanAdd: "admins_only",
    documentsWhoCanUpload: "moderators_only",
    whoCanInvite: "admins",
    documentCount: 0,
    customEmojiCount: 0,
    isFavourite: false,
    unreadCount: 0,
    hiddenTabs: null,
    viewerMembership: {
      status: "active",
      role: "member",
      isFavourite: false,
      showWelcome: false,
      suspendedUntil: null,
      suspensionReason: null,
    },
    can: {
      readContent: true,
      createPost: true,
      comment: true,
      react: true,
      join: false,
      leave: true,
      withdraw: false,
      uploadDocument: false,
      invite: false,
      moderate: false,
      administer: false,
      createSubGroup: false,
      move: false,
    },
    pendingCounts: null,
    createdAt: "2024-01-01T00:00:00.000Z",
    ...overrides,
  };
}

const draw = (group: Group) => render(<GroupWelcomeCard group={group} />);

describe("GroupWelcomeCard", () => {
  it("greets by the group's name and shows the greeting", () => {
    draw(makeGroup());
    expect(screen.getByText("Velkommen til Havegruppen")).toBeTruthy();
    expect(screen.getByText(GREETING)).toBeTruthy();
  });

  it("is there whether or not the server would have greeted this member", () => {
    draw(makeGroup({ viewerMembership: { status: "active", role: "member", isFavourite: false, showWelcome: false, suspendedUntil: null, suspensionReason: null } }));
    expect(screen.getByText(GREETING)).toBeTruthy();
  });

  it("is there for a reader with no membership at all", () => {
    draw(makeGroup({ viewerMembership: null }));
    expect(screen.getByText(GREETING)).toBeTruthy();
  });

  it("cannot be closed", () => {
    draw(makeGroup());
    expect(screen.queryByLabelText("Skjul velkomsthilsen")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("draws nothing for a viewer who may not read the group", () => {
    const group = makeGroup();
    const { container } = draw({ ...group, can: { ...group.can, readContent: false } });
    expect(container.firstChild).toBeNull();
  });

  /**
   * A group with neither a written greeting nor a description still has a
   * first post — a generic one — and the person who can fix that is told so.
   */
  it("falls back to a generic greeting when the group has nothing to say", () => {
    draw(makeGroup({ description: null, welcomeGreeting: null }));
    expect(screen.getByText("Velkommen til Havegruppen")).toBeTruthy();
    expect(screen.getByText(/Her kan gruppen dele/)).toBeTruthy();
    expect(screen.queryByText(/Gruppeindstillinger/)).toBeNull();
  });

  it("nudges an administrator to write a description when the fallback is showing", () => {
    const group = makeGroup({ description: null, welcomeGreeting: null });
    draw({ ...group, can: { ...group.can, administer: true } });
    const link = screen.getByRole("link", { name: /Gruppeindstillinger/ });
    expect(link.getAttribute("href")).toBe("/grupper/havegruppen/admin/indstillinger");
  });

  it("does not nudge when there is a real greeting", () => {
    const group = makeGroup();
    draw({ ...group, can: { ...group.can, administer: true } });
    expect(screen.queryByText(/Gruppeindstillinger/)).toBeNull();
  });

  /**
   * The description is markdown (OSO-1226), so the greeting is the server's
   * rendering of it: a heading and a list draw as one, never as "## ".
   */
  it("draws the greeting from the rendered description", () => {
    draw(
      makeGroup({
        description: "## Hej!\n\n- Skriv gerne en hilsen.",
        descriptionHtml: "<h2>Hej!</h2>\n<ul>\n<li>Skriv gerne en hilsen.</li>\n</ul>",
        welcomeGreeting: "## Hej!\n\n- Skriv gerne en hilsen.",
      }),
    );
    expect(screen.getByRole("heading", { name: "Hej!" })).toBeDefined();
    expect(screen.getByRole("listitem").textContent).toBe("Skriv gerne en hilsen.");
    expect(screen.queryByText(/##/)).toBeNull();
  });
});
