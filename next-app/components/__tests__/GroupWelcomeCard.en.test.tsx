import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import type { Group } from "@theta/api-client";
import { LocaleProvider } from "@/lib/i18n/client";
import { GroupWelcomeCard } from "../GroupWelcomeCard";
import { GroupCard } from "../GroupCard";

const GREETING = "Welcome! We eat together every other Thursday.";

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

function renderEn(ui: React.ReactElement) {
  return render(
    <LocaleProvider locale="en" enabled>
      {ui}
    </LocaleProvider>,
  );
}

describe("group cards in English", () => {
  it("welcomes by name and keeps the settings link inside its sentence", () => {
    renderEn(
      <GroupWelcomeCard
        group={makeGroup({
          welcomeGreeting: null,
          can: { ...makeGroup().can, administer: true },
        })}
      />,
    );
    expect(screen.getByText("Welcome to Havegruppen")).toBeInTheDocument();
    expect(screen.getByText(/Feel free to say hello in the thread\./)).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "Group settings" });
    expect(link.closest("p")).toHaveTextContent(
      "The group has no description yet. Write one under Group settings.",
    );
  });

  it("labels privacy, membership and the member count in English", () => {
    renderEn(<GroupCard group={makeGroup({ privacyLevel: "private_group", memberCount: 1 })} />);
    expect(screen.getByText("Private")).toBeInTheDocument();
    expect(screen.getByText("Member")).toBeInTheDocument();
    expect(screen.getByText("1 member")).toBeInTheDocument();
  });
});
