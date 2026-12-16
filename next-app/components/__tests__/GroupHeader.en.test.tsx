import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { Group } from "@theta/api-client";
import { LocaleProvider } from "@/lib/i18n/client";
import { GroupHeader } from "../GroupHeader";

// The group's own chat (OSO-1016) is an experiment with its own query; outside it the button is "Ny besked".
vi.mock("@/lib/hooks/useGroupChat", () => ({ useGroupChatLink: () => null }));
// Bob (the `bob` experiment) has his own query and tests; here he is only the box around the card.
vi.mock("@/experiments/bob/Bob", () => ({ BobStage: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

// Mutable so a test can put the viewer on a tab other than the first one —
// which tab is active is what the tab row's scroll effect keys off.
const route = vi.hoisted(() => ({ pathname: "/grupper/test-group" }));

vi.mock("next/navigation", () => ({
  usePathname: () => route.pathname,
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/hooks/useInvites", () => ({ usePublicInviteLink: () => ({ data: undefined }) }));

const leaveMutateAsync = vi.fn();
const joinMutate = vi.fn();
const useV1Members = vi.fn<(...args: unknown[]) => { data: undefined }>(() => ({
  data: undefined,
}));

vi.mock("@/lib/hooks/useMembers", () => ({
  useJoinGroup: () => ({ mutate: joinMutate, isPending: false }),
  useLeaveGroup: () => ({ mutateAsync: leaveMutateAsync, isPending: false }),
  useLeavePreview: () => ({ data: undefined }),
  useV1Members: (...args: unknown[]) => useV1Members(...args),
  flatMembers: () => [],
}));

vi.mock("@/lib/hooks/useFollowGroup", () => ({
  useFollowGroup: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
}));
vi.mock("@/lib/hooks/useGroups", () => ({
  useUpdateGroup: () => ({ mutateAsync: vi.fn() }),
}));

vi.mock("@/lib/hooks/useUpload", () => ({
  useUpload: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

const viewer = vi.hoisted(() => ({ current: { id: 7 } as { id: number } | null }));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: viewer.current }),
  useMe: () => ({ data: null }),
}));

// The header's notification bell (OSO-395) is a react-query consumer, and this
// file renders the header with no provider around it. Stubbed rather than
// wrapped: what the bell does with the document is `GroupNotificationBell`'s
// own test, and what this file cares about is that the header renders it for
// the right viewers.
vi.mock("@/lib/hooks/useNotificationPreferences", () => ({
  useNotificationPreferences: () => ({ data: undefined }),
  useSetGroupOverride: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteGroupOverride: () => ({ mutate: vi.fn(), isPending: false }),
}));

function makeGroup(overrides: Partial<Group> = {}): Group {
  return {
    id: 1 as Group["id"],
    point: null,
    name: "Test Group",
    slug: "test-group",
    description: null,
    descriptionHtml: null,
    descriptionBlocks: null,
    privacyLevel: "public_group",
    welcomeGreeting: null,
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

function renderEn(group: Group) {
  return render(
    <LocaleProvider locale="en" enabled>
      <GroupHeader group={group} />
    </LocaleProvider>,
  );
}

describe("GroupHeader in English", () => {
  it("names the tabs and the privacy in English", () => {
    renderEn(makeGroup());
    for (const tab of ["Posts", "About", "Events", "Members", "Gallery", "Documents"]) {
      expect(screen.getByRole("link", { name: tab })).toBeInTheDocument();
    }
    expect(screen.getByText(/Public · 3 members/)).toBeInTheDocument();
  });

  it("asks a private group's visitor to request to join", () => {
    renderEn(
      makeGroup({
        privacyLevel: "private_group",
        viewerMembership: null,
        can: { ...makeGroup().can, join: true, leave: false },
      }),
    );
    expect(screen.getByRole("button", { name: "Request to join" })).toBeInTheDocument();
  });
});
