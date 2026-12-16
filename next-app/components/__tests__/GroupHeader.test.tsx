import { afterEach, describe, it, expect, vi, beforeEach } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { PendingTabProvider } from "../PendingTab";
import { ThetaError, type Group } from "@theta/api-client";
import { GroupHeader } from "../GroupHeader";
import { __resetRouteHistory, recordRoute } from "@/lib/routeHistory";
import { __resetGrupperUrl, noteGrupperUrlWritten } from "@/lib/grupperUrl";

/**
 * OSO-421: THE LEAVE PATH, AND WHY IT HAS A UNIT TEST AT ALL.
 *
 * `useLeaveGroup` was complete, correct and CALLED BY NOTHING for the whole
 * port. The only coverage was an e2e step wrapped in
 * `if (await leaveButton.isVisible().catch(() => false))`, which passes
 * whether or not the control exists — so its disappearance was invisible.
 * These assertions are the cheap half of the fix: they fail in milliseconds
 * if the control stops being rendered, without a live stack.
 */

const copyText = vi.hoisted(() => vi.fn());
// The group's own chat (OSO-1016) is an experiment with its own query; outside it the button is "Ny besked".
vi.mock("@/lib/hooks/useGroupChat", () => ({ useGroupChatLink: () => groupChatLink }));
let groupChatLink: { href: string; unread: number; fresh: boolean } | null = null;
vi.mock("@/lib/clipboard", () => ({ copyToClipboard: copyText }));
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

const push = vi.fn();
const search = vi.hoisted(() => ({ current: "" }));
/** Which group the `?invitation=` token's link is for. */
const invitedTo = vi.hoisted(() => ({ groupId: 1 }));
afterEach(() => {
  search.current = "";
  invitedTo.groupId = 1;
});
vi.mock("@/lib/hooks/useInvites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hooks/useInvites")>()),
  usePublicInviteLink: (token: string | null) => ({ data: token ? { groupId: invitedTo.groupId } : undefined }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => route.pathname,
  useRouter: () => ({ push }),
  useSearchParams: () => new URLSearchParams(search.current),
}));

const leaveMutateAsync = vi.fn();
const joinMutate = vi.fn();
/** D8: the members-only sub-groups leaving would also leave; none by default. */
const useLeavePreview = vi.fn<(...args: unknown[]) => { data: { alsoLeaves: { id: number; slug: string; name: string }[] } | undefined; isLoading?: boolean; isError?: boolean }>(
  () => ({ data: undefined }),
);
const useV1Members = vi.fn<(...args: unknown[]) => { data: undefined }>(() => ({
  data: undefined,
}));

/** What the last join answered with, for the one test of a join the server kept (OSO-1577). */
const joinError = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/hooks/useMembers", () => ({
  useJoinGroup: () => ({ mutate: joinMutate, isPending: false, error: joinError.current }),
  useLeaveGroup: () => ({ mutateAsync: leaveMutateAsync, isPending: false }),
  useLeavePreview: (...args: unknown[]) => useLeavePreview(...args),
  useV1Members: (...args: unknown[]) => useV1Members(...args),
  flatMembers: () => [],
  useSetHiddenFromFeed: () => ({ mutate: vi.fn(), isError: false }),
}));

// OSO-1524: Følg gruppen in the ⋯.
const followMutate = vi.fn();
vi.mock("@/lib/hooks/useFollowGroup", () => ({
  useFollowGroup: () => ({ mutate: followMutate, isPending: false, isError: false }),
}));

vi.mock("@/lib/hooks/useGroups", () => ({
  useUpdateGroup: () => ({ mutateAsync: vi.fn() }),
}));

// The way up to a main group leads with its picture, from Mine grupper.
vi.mock("@/lib/hooks/useMyGroups", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hooks/useMyGroups")>()),
  useMyGroupCover: () => null,
}));

vi.mock("@/lib/hooks/useUpload", () => ({
  useUpload: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

const viewer = vi.hoisted(() => ({ current: { id: 7 } as { id: number } | null }));
const meCan = vi.hoisted(() => ({ invite: false }));
afterEach(() => {
  meCan.invite = false;
});
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: viewer.current }),
  useMe: () => ({ data: { can: meCan } }),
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


/**
 * THE CARD, FOR A MEMBER: Medlem level with the group's name, its menu the
 * way out (OSO-1818; also on your own row in the member list,
 * `MemberGridOwnRow.test.tsx`), and the faces as the way into the member list.
 */
describe("GroupHeader — a member's card", () => {
  beforeEach(() => {
    leaveMutateAsync.mockReset();
    joinMutate.mockReset();
  });

  it("leaves from the Medlem button, after asking", async () => {
    leaveMutateAsync.mockResolvedValue(null);
    render(<GroupHeader group={makeGroup()} />);

    fireEvent.click(screen.getByRole("button", { name: "Medlem" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Forlad gruppen" }));
    expect(leaveMutateAsync).not.toHaveBeenCalled();

    expect(await screen.findByText("Forlad gruppen?")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Forlad gruppen" }));
    await waitFor(() => expect(leaveMutateAsync).toHaveBeenCalledTimes(1));
  });

  it("names the members-only sub-groups leaving also leaves (D8)", async () => {
    useLeavePreview.mockImplementation((...args: unknown[]) => {
      const [, options] = args as [string, { enabled: boolean }];
      return {
        data: options.enabled
          ? { alsoLeaves: [{ id: 2, slug: "udvalg", name: "Udvalg" }, { id: 3, slug: "kasse", name: "Kassen" }] }
          : undefined,
      };
    });
    render(<GroupHeader group={makeGroup()} />);

    fireEvent.click(screen.getByRole("button", { name: "Medlem" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Forlad gruppen" }));

    expect(await screen.findByText(/Du forlader også Udvalg og Kassen\./)).toBeTruthy();
    // Asked for while the dialog is open, and only then.
    expect(useLeavePreview).toHaveBeenLastCalledWith("test-group", { enabled: true });
    useLeavePreview.mockImplementation(() => ({ data: undefined }));
  });

  it("names nothing more when leaving touches no sub-group", async () => {
    useLeavePreview.mockImplementation(() => ({ data: { alsoLeaves: [] } }));
    render(<GroupHeader group={makeGroup()} />);

    fireEvent.click(screen.getByRole("button", { name: "Medlem" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Forlad gruppen" }));

    expect(await screen.findByText("Forlad gruppen?")).toBeTruthy();
    expect(screen.queryByText(/Du forlader også/)).toBeNull();
    useLeavePreview.mockImplementation(() => ({ data: undefined }));
  });

  it("holds the confirm until it knows what else leaving leaves (D8, D15)", async () => {
    useLeavePreview.mockImplementation(() => ({ data: undefined, isLoading: true }));
    render(<GroupHeader group={makeGroup()} />);

    fireEvent.click(screen.getByRole("button", { name: "Medlem" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Forlad gruppen" }));

    expect(await screen.findByText("Forlad gruppen?")).toBeTruthy();
    const confirm = screen.getByRole("button", { name: "Forlad gruppen" });
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(leaveMutateAsync).not.toHaveBeenCalled();
    useLeavePreview.mockImplementation(() => ({ data: undefined }));
  });

  it("announces the sub-groups when they arrive after the dialog opened (D8, D15)", async () => {
    let preview: { data: { alsoLeaves: { id: number; slug: string; name: string }[] } | undefined; isLoading?: boolean } = {
      data: undefined,
      isLoading: true,
    };
    useLeavePreview.mockImplementation(() => preview);
    const { rerender } = render(<GroupHeader group={makeGroup()} />);

    fireEvent.click(screen.getByRole("button", { name: "Medlem" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Forlad gruppen" }));

    // The live region is in place, empty, before its text arrives.
    const status = within(await screen.findByRole("dialog")).getByRole("status");
    expect(status).toHaveTextContent("");

    preview = { data: { alsoLeaves: [{ id: 2, slug: "udvalg", name: "Udvalg" }] } };
    rerender(<GroupHeader group={makeGroup()} />);
    expect(status).toHaveTextContent("Du forlader også Udvalg.");
    useLeavePreview.mockImplementation(() => ({ data: undefined }));
  });

  it("says it could not check the sub-groups when that read fails, and still lets them leave", async () => {
    leaveMutateAsync.mockResolvedValue(null);
    useLeavePreview.mockImplementation(() => ({ data: undefined, isError: true }));
    render(<GroupHeader group={makeGroup()} />);

    fireEvent.click(screen.getByRole("button", { name: "Medlem" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Forlad gruppen" }));

    expect(await screen.findByText(/Vi kunne ikke se, om du også forlader undergrupper\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Forlad gruppen" }));
    await waitFor(() => expect(leaveMutateAsync).toHaveBeenCalledTimes(1));
    useLeavePreview.mockImplementation(() => ({ data: undefined }));
  });

  it("shows the server's refusal when the last admin tries to leave", async () => {
    leaveMutateAsync.mockRejectedValue(
      new ThetaError({ code: "lastAdmin", message: "Gruppen skal have mindst én administrator.", status: 409 }),
    );
    render(<GroupHeader group={makeGroup()} />);

    fireEvent.click(screen.getByRole("button", { name: "Medlem" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Forlad gruppen" }));
    fireEvent.click(await screen.findByRole("button", { name: "Forlad gruppen" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Gruppen skal have mindst én administrator.");
  });

  it("offers a member who may not leave the membership menu without Forlad gruppen", async () => {
    render(<GroupHeader group={makeGroup({ can: { ...makeGroup().can, leave: false } })} />);
    fireEvent.click(screen.getByRole("button", { name: "Medlem" }));
    expect(await screen.findByRole("menuitem", { name: "Anmeld gruppe" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Forlad gruppen" })).toBeNull();
  });

  // OSO-1527: a member reports the group from the membership menu, beside Forlad gruppen.
  it("offers Anmeld gruppe in the membership menu, opening the report form", async () => {
    render(<GroupHeader group={makeGroup()} />);
    fireEvent.click(screen.getByRole("button", { name: "Medlem" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Anmeld gruppe" }));
    expect(await screen.findByRole("dialog", { name: "Anmeld gruppe" })).toBeTruthy();
  });

  // OSO-1527: the "⋯" beside Bliv medlem, for anybody signed in who is not a member.
  it("puts Del gruppe and Anmeld gruppe in a ⋯ beside Bliv medlem", async () => {
    render(
      <GroupHeader
        group={makeGroup({ viewerMembership: null, can: { ...makeGroup().can, join: true, leave: false } })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Flere muligheder for Test Group" }));
    expect(await screen.findByRole("menuitem", { name: "Del gruppe" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Anmeld gruppe" }));
    expect(await screen.findByRole("dialog", { name: "Anmeld gruppe" })).toBeTruthy();
  });

  // OSO-1524: Følg gruppen first in the ⋯ on a public group; Bliv medlem stays.
  it("follows a public group from the ⋯, and says so in the subtitle once followed", async () => {
    const nonMember = { viewerMembership: null, can: { ...makeGroup().can, join: true, leave: false } };
    const { unmount } = render(<GroupHeader group={makeGroup(nonMember)} />);
    fireEvent.click(screen.getByRole("button", { name: "Flere muligheder for Test Group" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Følg gruppen" }));
    expect(followMutate).toHaveBeenCalledWith(true);
    expect(screen.getByRole("button", { name: "Bliv medlem" })).toBeTruthy();
    unmount();

    render(<GroupHeader group={makeGroup({ ...nonMember, isFollowing: true })} />);
    expect(screen.getByText(/· Du følger/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Flere muligheder for Test Group" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Stop med at følge" }));
    expect(followMutate).toHaveBeenLastCalledWith(false);
  });

  it("offers no Følg on a private group", async () => {
    render(
      <GroupHeader
        group={makeGroup({ privacyLevel: "private_group", viewerMembership: null, can: { ...makeGroup().can, join: true, leave: false } })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Flere muligheder for Test Group" }));
    expect(await screen.findByRole("menuitem", { name: "Anmeld gruppe" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Følg gruppen" })).toBeNull();
  });

  // Review round 1: the verification banner replaces Bliv medlem, not the ⋯.
  it("keeps the ⋯ with Anmeld gruppe when the group requires a verification", async () => {
    render(
      <GroupHeader
        group={makeGroup({
          viewerMembership: null,
          can: { ...makeGroup().can, join: true, leave: false },
          joinRequirement: requirement(false),
        })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Flere muligheder for Test Group" }));
    expect(await screen.findByRole("menuitem", { name: "Anmeld gruppe" })).toBeTruthy();
  });

  it("gives a signed-out visitor no ⋯", () => {
    render(<GroupHeader group={makeGroup({ viewerMembership: null })} />);
    expect(screen.queryByRole("button", { name: "Flere muligheder for Test Group" })).toBeNull();
  });

  it("puts Medlem in the row with the group's name", () => {
    render(<GroupHeader group={makeGroup()} />);
    const name = screen.getByRole("heading", { level: 1 });
    const row = name.parentElement!.parentElement!;
    expect(row.contains(screen.getByRole("button", { name: "Medlem" }))).toBe(true);
  });

  // OSO-1818: under a line, after what you do while you stay.
  it("lists Administrer notifikationer and Anmeld gruppen before Forlad gruppen", async () => {
    render(<GroupHeader group={makeGroup()} />);
    fireEvent.click(screen.getByRole("button", { name: "Medlem" }));
    const rows = (await screen.findAllByRole("menuitem")).map((row) => row.textContent);
    expect(rows).toEqual(["Administrer notifikationer", "Anmeld gruppe", "Forlad gruppen"]);
    expect(screen.getByRole("separator")).toBeInTheDocument();
  });

  it("offers Bliv medlem to somebody who is not a member", () => {
    render(
      <GroupHeader
        group={makeGroup({ viewerMembership: null, can: { ...makeGroup().can, join: true, leave: false } })}
      />,
    );
    expect(screen.getByRole("button", { name: "Bliv medlem" })).toBeTruthy();
  });

  // OSO-1577: `403 joinHeld`. Kept until the person is verified, said where the button was.
  it("says the join is kept until verified in place of Bliv medlem", () => {
    joinError.current = new ThetaError({ code: "joinHeld", message: "x", status: 403 });
    try {
      render(
        <GroupHeader
          group={makeGroup({ viewerMembership: null, can: { ...makeGroup().can, join: true, leave: false } })}
        />,
      );
      expect(screen.getByRole("status")).toHaveTextContent("Dit ønske om at blive medlem er gemt");
      expect(screen.queryByRole("button", { name: "Bliv medlem" })).toBeNull();
    } finally {
      joinError.current = null;
    }
  });

  /**
   * Contracts §6: a group whose `require` rule the viewer does not meet
   * offers the organisation's own way in — confirm, or become a member there
   * — in place of a "Bliv medlem" the server would refuse.
   */
  const requirement = (satisfied: boolean) => ({
    provider: {
      slug: "dn",
      name: "Danmarks Naturfredningsforening",
      shortName: "DN",
      verifyLabel: "Bekræft DN-medlemskab",
      signupLabel: "Bliv medlem af DN",
    },
    satisfied,
  });

  it("offers the provider's buttons instead of Bliv medlem when the group requires a verification", () => {
    render(
      <GroupHeader
        group={makeGroup({
          viewerMembership: null,
          can: { ...makeGroup().can, join: true, leave: false },
          joinRequirement: requirement(false),
        })}
      />,
    );
    expect(
      screen.getByRole("heading", { name: "Denne gruppe kræver DN-medlemskab" }),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Bekræft DN-medlemskab" }).getAttribute("href")).toBe(
      "/api/v1/me/verifications/dn/start?returnTo=%2Fgrupper%2Ftest-group",
    );
    expect(screen.queryByRole("button", { name: "Bliv medlem" })).toBeNull();
  });

  it("keeps Bliv medlem for a viewer who meets the requirement", () => {
    render(
      <GroupHeader
        group={makeGroup({
          viewerMembership: null,
          can: { ...makeGroup().can, join: true, leave: false },
          joinRequirement: requirement(true),
        })}
      />,
    );
    expect(screen.getByRole("button", { name: "Bliv medlem" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Bekræft DN-medlemskab" })).toBeNull();
  });

  it("lets an invited viewer straight in: Inviteret, Bliv medlem, no questions, no banner (OSO-1353)", () => {
    render(
      <GroupHeader
        group={makeGroup({
          privacyLevel: "private_group",
          requiresApproval: true,
          applicationQuestions: ["Hvorfor?"],
          viewerMembership: { ...makeGroup().viewerMembership!, status: "invited" },
          can: { ...makeGroup().can, join: true, leave: false },
          joinRequirement: requirement(false),
        })}
      />,
    );
    expect(screen.getByText("Inviteret")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Bekræft DN-medlemskab" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Bliv medlem" }));
    expect(joinMutate).toHaveBeenCalledWith(undefined);
  });

  it("offers an inherited admin the way in: Bliv medlem, no questions (OSO-1508)", () => {
    render(
      <GroupHeader
        group={makeGroup({
          privacyLevel: "private_group",
          requiresApproval: true,
          applicationQuestions: ["Hvorfor?"],
          viewerMembership: { ...makeGroup().viewerMembership!, status: "active", role: "admin", isInherited: true },
          can: { ...makeGroup().can, join: true, leave: false, moderate: true, administer: true },
        })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Bliv medlem" }));
    expect(joinMutate).toHaveBeenCalledWith(undefined);
  });

  it("shows no banner to a member", () => {
    render(<GroupHeader group={makeGroup({ joinRequirement: requirement(false) })} />);
    expect(screen.queryByRole("link", { name: "Bekræft DN-medlemskab" })).toBeNull();
  });

  it("gives an admin a way into the admin pages above the card, opening on its overview (OSO-1167)", () => {
    render(<GroupHeader group={makeGroup({ can: { ...makeGroup().can, moderate: true } })} />);
    expect(screen.getByRole("link", { name: /^Administration/ }).getAttribute("href")).toBe(
      "/grupper/test-group/admin",
    );
  });

  it("gives an admin an Admin tab last in the tab row, on a computer only (OSO-1100)", () => {
    render(<GroupHeader group={makeGroup({ can: { ...makeGroup().can, moderate: true } })} />);
    const links = within(screen.getByRole("navigation", { name: "Gruppens sider" })).getAllByRole("link");
    const admin = links[links.length - 1];
    expect(admin.textContent).toBe("Admin");
    expect(admin.getAttribute("href")).toBe("/grupper/test-group/admin");
    expect(admin.className).toContain("max-lg:hidden");
  });

  it("gives a plain member no Admin tab", () => {
    render(<GroupHeader group={makeGroup()} />);
    expect(screen.queryByRole("link", { name: "Admin" })).toBeNull();
  });
});

/**
 * OSO-478: THE WAY BACK OUT OF A PENDING APPLICATION.
 *
 * `DELETE /groups/{ref}/membership` has always withdrawn one; what was missing
 * was a capability saying so, so the header drew a disabled "Anmodning sendt"
 * pill and the applicant had no way out. The gate is `can.withdraw` — NOT
 * `viewerMembership.status === "pending"` recomputed here, which is the
 * inference the capability exists to make unnecessary.
 */
/**
 * OSO-695: THE FACEPILE IS A LIST OF PEOPLE, and `GET /groups/{ref}/members`
 * is login-only, public group or not. A signed-out reader of a public group's
 * header must not even ask — the answer is a 401 — and a signed-in stranger
 * still gets the faces.
 */
describe("GroupHeader — the member facepile", () => {
  beforeEach(() => {
    useV1Members.mockClear();
    viewer.current = { id: 7 };
  });

  it("asks for the faces when the viewer is signed in and may read the group", () => {
    render(<GroupHeader group={makeGroup()} />);
    expect(useV1Members.mock.calls[0]?.[2]).toEqual({ enabled: true });
    // OSO-765: faces with a picture first; the Members tab keeps its order.
    expect(useV1Members.mock.calls[0]?.[1]).toMatchObject({ sort: "avatarFirst" });
  });

  it("does not ask for them when the viewer is signed out", () => {
    viewer.current = null;
    render(<GroupHeader group={makeGroup({ viewerMembership: null })} />);
    expect(useV1Members.mock.calls[0]?.[2]).toEqual({ enabled: false });
  });
});

describe("GroupHeader — withdrawing a pending application", () => {
  const pendingGroup = (withdraw: boolean) =>
    makeGroup({
      viewerMembership: {
      status: "pending",
      role: "member",
      isFavourite: false,
      showWelcome: false,
      suspendedUntil: null,
      suspensionReason: null,
    },
      can: { ...makeGroup().can, leave: false, withdraw },
    });

  beforeEach(() => {
    leaveMutateAsync.mockReset();
  });

  it("confirms, then calls the same DELETE leaving uses", async () => {
    leaveMutateAsync.mockResolvedValue(null);
    render(<GroupHeader group={pendingGroup(true)} />);

    // The status itself is the way out.
    fireEvent.click(screen.getByRole("button", { name: "Anmodning sendt" }));
    expect(leaveMutateAsync).not.toHaveBeenCalled();

    // The sentences are the applicant's, not a departing member's.
    expect(await screen.findByText("Træk anmodningen tilbage?")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Træk tilbage" }));
    await waitFor(() => expect(leaveMutateAsync).toHaveBeenCalledTimes(1));
  });

  it("offers no way out when can.withdraw is false", () => {
    render(<GroupHeader group={pendingGroup(false)} />);

    // The status pill is still there, and it is still only a status.
    expect(
      screen.getByRole("button", { name: "Anmodning sendt" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.queryByRole("button", { name: "Fortryd" })).toBe(null);
  });
});

/**
 * OSO-395: the bell is a MEMBER's control. A stranger and a pending applicant
 * get no notifications from the group to configure, and `PUT
 * /me/notification-preferences/groups/{ref}` refuses anyone who is not active
 * — so drawing it for them would be a button whose only outcome is an error.
 */
describe("GroupHeader — the group's notifications", () => {
  const BELL = /^Notifikationer fra gruppen/;

  // 2026-12-12: the bell is back on the card, beside Medlem, whose menu still opens the switches too.
  it("offers them to an active member as the bell, and from the Medlem menu in a dialog", async () => {
    render(<GroupHeader group={makeGroup()} />);
    expect(screen.getByRole("button", { name: BELL })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Medlem" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Administrer notifikationer" }));
    expect(await screen.findByRole("dialog", { name: "Notifikationer fra gruppen" })).toBeInTheDocument();
  });

  it("withholds it from a pending applicant", () => {
    render(
      <GroupHeader
        group={makeGroup({
          viewerMembership: {
      status: "pending",
      role: "member",
      isFavourite: false,
      showWelcome: false,
      suspendedUntil: null,
      suspensionReason: null,
    },
        })}
      />,
    );
    expect(screen.queryByRole("button", { name: BELL })).toBe(null);
  });

  it("withholds it from a non-member", () => {
    render(<GroupHeader group={makeGroup({ viewerMembership: null })} />);
    expect(screen.queryByRole("button", { name: BELL })).toBe(null);
  });
});

/**
 * Del gruppen is a button of its own in the card's row (OSO-890's ⋯ is
 * gone): the group's own address for every member — a menu like a post's Del
 * (OSO-958). The group's chat is a tab once an admin turns it on (OSO-1016);
 * the row has no message button.
 */
describe("GroupHeader — the chat tab and Del gruppen", () => {
  beforeEach(() => {
    copyText.mockReset().mockResolvedValue(true);
  });
  const SHARE = "Del gruppen";

  it("has no message button of its own — the group's chat is a tab, once turned on", () => {
    render(<GroupHeader group={makeGroup()} />);
    expect(screen.queryByRole("link", { name: /gruppechat/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /beskeder\/ny/ })).toBeNull();
    expect(document.querySelector('a[href^="/beskeder/ny"]')).toBeNull();
  });

  it("has the group's chat as the tab right after Opslag, with its unread count", () => {
    groupChatLink = { href: "/grupper/test-group/chat", unread: 3, fresh: false };
    try {
      render(<GroupHeader group={makeGroup()} />);
      const tab = screen.getByRole("link", { name: "Chat, 3 ulæste beskeder" });
      const row = Array.from(tab.parentElement!.querySelectorAll("a"));
      const opslag = row.findIndex((a) => a.textContent === "Opslag");
      expect(row[opslag + 1]).toBe(tab);
      expect(tab).toHaveAttribute("href", "/grupper/test-group/chat");
      // A page of the group like the others: not the current one from Opslag.
      expect(tab).not.toHaveAttribute("aria-current");
      expect(tab).not.toHaveAttribute("data-own-pending");
    } finally {
      groupChatLink = null;
    }
  });

  it("has a quiet dot, no count, when something is new for a reader without one", () => {
    groupChatLink = { href: "/grupper/test-group/chat", unread: 0, fresh: true };
    try {
      render(<GroupHeader group={makeGroup()} />);
      const tab = screen.getByRole("link", { name: "Chat, nye beskeder" });
      expect(tab.querySelector("[data-count-badge]")).toBeNull();
      expect(tab.querySelector('span[aria-hidden="true"].rounded-full')).not.toBeNull();
    } finally {
      groupChatLink = null;
    }
  });

  it("is the current tab on the chat's own page", () => {
    groupChatLink = { href: "/grupper/test-group/chat", unread: 0, fresh: false };
    route.pathname = "/grupper/test-group/chat";
    try {
      render(<GroupHeader group={makeGroup()} />);
      const tab = screen.getByRole("link", { name: "Chat" });
      expect(tab).toHaveAttribute("aria-current", "page");
      expect(screen.getByRole("link", { name: "Opslag" })).not.toHaveAttribute("aria-current");
    } finally {
      groupChatLink = null;
      route.pathname = "/grupper/test-group";
    }
  });

  it("is the current tab on the group's number address too, where the opt-in notice links", () => {
    groupChatLink = { href: "/grupper/test-group/chat", unread: 0, fresh: false };
    route.pathname = "/grupper/1/chat";
    try {
      render(<GroupHeader group={makeGroup()} />);
      expect(screen.getByRole("link", { name: "Chat" })).toHaveAttribute("aria-current", "page");
    } finally {
      groupChatLink = null;
      route.pathname = "/grupper/test-group";
    }
  });

  it("lets a plain member copy the group page's address", async () => {
    render(<GroupHeader group={makeGroup()} />);
    fireEvent.click(screen.getByRole("button", { name: SHARE }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Kopiér link" }));
    expect(copyText).toHaveBeenCalledWith(`${window.location.origin}/grupper/test-group`);
    // The row is its own receipt, and the menu stays open to show it.
    await screen.findByRole("menuitem", { name: "Link kopieret!" });
  });

  it("heads its menu with its own name, as the bell's does", () => {
    render(<GroupHeader group={makeGroup()} />);
    fireEvent.click(screen.getByRole("button", { name: SHARE }));
    expect(screen.getByRole("menu", { name: SHARE })).toBeInTheDocument();
    expect(screen.getByRole("heading", { hidden: true, name: SHARE })).toBeInTheDocument();
  });

  it("is one item in the card's row — its notice inside it, taking no gap of its own", () => {
    render(<GroupHeader group={makeGroup()} />);
    const share = screen.getByRole("button", { name: SHARE });
    const member = screen.getByRole("button", { name: "Medlem" });
    const row = Array.from(document.querySelectorAll("div")).find(
      (d) => d.contains(share) && d.contains(member) && Array.from(d.children).some((c) => c.contains(member) && !c.contains(share)),
    )!;
    const item = Array.from(row.children).find((c) => c.contains(share))!;
    expect(item).toBe(row.lastElementChild);
    expect(item.querySelector('[role="status"]')).not.toBeNull();
  });

  it("says a Skjult group's link is the only way to find it", () => {
    render(<GroupHeader group={makeGroup({ privacyLevel: "secret_group" })} />);
    fireEvent.click(screen.getByRole("button", { name: SHARE }));
    expect(screen.getByText(/kun dem med linket kan finde den/)).toBeInTheDocument();
  });

  it("sends the link through the post's Send som besked", async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <GroupHeader group={makeGroup()} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: SHARE }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Send som besked" }));
    expect(await screen.findByRole("dialog", { name: "Send gruppe som besked" })).toBeInTheDocument();
  });

  it("keeps inviting out of Del gruppen: only sharing is in it (2026-12-03)", () => {
    meCan.invite = true;
    render(<GroupHeader group={makeGroup({ can: { ...makeGroup().can, administer: true, moderate: true, invite: true } })} />);
    fireEvent.click(screen.getByRole("button", { name: SHARE }));
    expect(screen.queryByRole("menuitem", { name: "Inviter til Theta med denne gruppe" })).toBe(null);
    expect(screen.queryByRole("menuitem", { name: "Åbent invitationslink" })).toBe(null);
  });

  it("draws no Inviter, even for somebody the group lets invite: Del gruppen is the way (2026-12-12)", () => {
    render(<GroupHeader group={makeGroup({ can: { ...makeGroup().can, invite: true } })} />);
    expect(screen.queryByRole("button", { name: "Inviter" })).toBe(null);
    expect(screen.getByRole("button", { name: SHARE })).toBeInTheDocument();
  });

  it("sends a visitor from an invitation back to it, instead of the ordinary join (2026-12-12)", () => {
    search.current = "invitation=t0ken";
    render(<GroupHeader group={makeGroup({ viewerMembership: null, can: { ...makeGroup().can, join: true, leave: false } })} />);
    expect(screen.getByRole("link", { name: "Tilbage til invitationen" })).toHaveAttribute("href", "/invitationer/link/t0ken");
    expect(screen.queryByRole("button", { name: "Bliv medlem" })).toBe(null);
    cleanup();

    // Signed out too: the invitation is where their account joins through the link.
    viewer.current = null;
    try {
      render(<GroupHeader group={makeGroup({ viewerMembership: null, can: { ...makeGroup().can, leave: false } })} />);
      expect(screen.getByRole("link", { name: "Tilbage til invitationen" })).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Log ind for at blive medlem" })).toBe(null);
    } finally {
      viewer.current = { id: 7 };
    }
    cleanup();

    // A member has nothing to go back for.
    render(<GroupHeader group={makeGroup()} />);
    expect(screen.queryByRole("link", { name: "Tilbage til invitationen" })).toBe(null);
  });

  it("keeps the invitation on the tabs while looking around, and ignores another group's", () => {
    search.current = "invitation=t0ken";
    const stranger = makeGroup({ viewerMembership: null, can: { ...makeGroup().can, join: true, leave: false } });
    render(<GroupHeader group={stranger} />);
    expect(screen.getByRole("link", { name: "Om" }).getAttribute("href")).toBe("/grupper/test-group/om?invitation=t0ken");
    cleanup();

    invitedTo.groupId = 99;
    render(<GroupHeader group={stranger} />);
    expect(screen.queryByRole("link", { name: "Tilbage til invitationen" })).toBe(null);
    expect(screen.getByRole("button", { name: "Bliv medlem" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Om" }).getAttribute("href")).toBe("/grupper/test-group/om");
  });

  it("offers the open link under Del gruppen to whoever may invite, and to nobody else (2026-12-12)", async () => {
    render(<GroupHeader group={makeGroup()} />);
    fireEvent.click(screen.getByRole("button", { name: SHARE }));
    expect(screen.queryByRole("menuitem", { name: "Inviter til gruppen" })).toBe(null);
    cleanup();

    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <GroupHeader group={makeGroup({ can: { ...makeGroup().can, invite: true } })} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: SHARE }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Inviter til gruppen" }));
    const dialog = await screen.findByRole("dialog", { name: "Inviter til gruppen" });
    expect(dialog).toHaveTextContent("Åbent invitationslink");
    expect(dialog).not.toHaveTextContent("Inviter en person");
  });

  it("tells a signed-out newcomer which link gets them in, and nobody else (OSO-1101)", () => {
    const hint = "Ny på Theta? Bed den, der delte linket, om et invitationslink.";
    viewer.current = null;
    try {
      render(<GroupHeader group={makeGroup({ viewerMembership: null, can: { ...makeGroup().can, leave: false } })} />);
      expect(screen.getByRole("link", { name: "Log ind for at blive medlem" })).toBeInTheDocument();
      expect(screen.getByText(hint)).toBeInTheDocument();
    } finally {
      viewer.current = { id: 7 };
    }
    cleanup();
    render(
      <GroupHeader group={makeGroup({ viewerMembership: null, can: { ...makeGroup().can, join: true, leave: false } })} />,
    );
    expect(screen.getByRole("button", { name: "Bliv medlem" })).toBeInTheDocument();
    expect(screen.queryByText(hint)).toBe(null);
    cleanup();
    // Before `/me` answers, the group (read under the cookie) already says
    // signed in: no sign-in arm to swap out on arrival.
    viewer.current = null;
    try {
      render(
        <GroupHeader group={makeGroup({ viewerMembership: null, can: { ...makeGroup().can, join: true, leave: false } })} />,
      );
      expect(screen.queryByText(hint)).toBe(null);
      expect(screen.queryByRole("link", { name: "Log ind for at blive medlem" })).toBe(null);
    } finally {
      viewer.current = { id: 7 };
    }
  });

  it("offers neither to a non-member", () => {
    render(<GroupHeader group={makeGroup({ viewerMembership: null })} />);
    expect(screen.queryByRole("link", { name: "Opret gruppechat" })).toBe(null);
    expect(screen.queryByRole("button", { name: SHARE })).toBe(null);
  });
});

/**
 * OSO-537: the tab row is wider than a phone — four tabs run to ~470px and
 * seven to ~690, against the ~370 a 390px screen leaves inside the card — so
 * it scrolls horizontally. Which means the tab you are ON can start off the
 * right edge, and the row you land on then shows no active tab at all.
 */
describe("GroupHeader — the tab row", () => {
  const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");

  beforeEach(() => {
    scrollIntoView.mockClear();
    route.pathname = "/grupper/test-group";
  });

  /**
   * THE CHOSEN TAB IS CENTRED IN ITS ROW — on arrival and on a tap — by moving
   * the row sideways only (`ui/TabRow`); `scrollIntoView` also moved the page.
   * jsdom lays nothing out, so what is asserted is that the row is asked to
   * move and the page is not.
   */
  it("centres the tab it is on by moving the row, not the page", () => {
    const rowScroll = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollTo", { value: rowScroll, configurable: true });
    route.pathname = "/grupper/test-group/medier";
    // As the group layout draws it: the provider holds the tapped tab.
    render(
      <PendingTabProvider>
        <GroupHeader group={makeGroup()} />
      </PendingTabProvider>,
    );

    expect(rowScroll).toHaveBeenCalled();
    expect(scrollIntoView).not.toHaveBeenCalled();

    // A tap: the row glides while the bar slides — smooth, never a jump.
    rowScroll.mockClear();
    fireEvent.click(screen.getByRole("link", { name: "Medlemmer" }));
    expect(rowScroll).toHaveBeenCalledWith(expect.objectContaining({ behavior: "smooth" }));
    expect(rowScroll).not.toHaveBeenCalledWith(expect.objectContaining({ behavior: "auto" }));
    expect(scrollIntoView).not.toHaveBeenCalled();
    delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
  });

  /**
   * OSO-545. The row has scrolled since OSO-537 and said nothing about it — it
   * was simply cut off mid-word, which reads as a rendering fault rather than
   * as something to drag. jsdom lays nothing out, so the row's metrics are
   * stubbed and what is asserted is the decision: a fade only where there is
   * in fact something behind it.
   */
  describe("says that it scrolls", () => {
    function stubRow({ scrollWidth = 690, clientWidth = 370, scrollLeft = 0 } = {}) {
      const spies = [
        vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(scrollWidth),
        vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(clientWidth),
        vi.spyOn(HTMLElement.prototype, "scrollLeft", "get").mockReturnValue(scrollLeft),
      ];
      return () => spies.forEach((spy) => spy.mockRestore());
    }

    it("fades the right edge when tabs run past it", () => {
      const restore = stubRow();
      try {
        render(<GroupHeader group={makeGroup()} />);
        expect(screen.getByTestId("tabs-fade-end")).toBeTruthy();
        expect(screen.queryByTestId("tabs-fade-start")).toBeNull();
      } finally {
        restore();
      }
    });

    it("swaps the fade to the left once the row is scrolled to the end", () => {
      const restore = stubRow({ scrollLeft: 320 });
      try {
        render(<GroupHeader group={makeGroup()} />);
        expect(screen.getByTestId("tabs-fade-start")).toBeTruthy();
        expect(screen.queryByTestId("tabs-fade-end")).toBeNull();
      } finally {
        restore();
      }
    });

    it("draws neither when every tab already fits", () => {
      const restore = stubRow({ scrollWidth: 370 });
      try {
        render(<GroupHeader group={makeGroup()} />);
        expect(screen.queryByTestId("tabs-fade-start")).toBeNull();
        expect(screen.queryByTestId("tabs-fade-end")).toBeNull();
      } finally {
        restore();
      }
    });
  });

  /**
   * OSO-602. Uploading a document needs an ACTIVE MEMBERSHIP, not admin rights
   * — `POST /groups/{ref}/documents` checks `status === "active"`, which is
   * exactly `can.createPost`. Gating the tab on admin alone left a plain member
   * who was allowed to upload the first file with no route to the page.
   */
  describe("the Emojis tab", () => {
    const names = () => screen.getAllByRole("link").map((link) => link.textContent);
    const admin = (on: boolean) =>
      makeGroup({ customEmojisEnabled: on, can: { ...makeGroup().can, moderate: true, administer: true } });

    it("follows the Faner switch for an admin too: shown while on, gone while off", () => {
      const { unmount } = render(<GroupHeader group={admin(true)} />);
      expect(names()).toContain("Emojis");
      unmount();
      render(<GroupHeader group={admin(false)} />);
      expect(names()).not.toContain("Emojis");
    });
  });

  describe("the Dokumenter tab", () => {
    function tabNames() {
      return screen.getAllByRole("link").map((link) => link.textContent);
    }

    // Not about Dokumenter, but it needs `tabNames`: "Om" (OSO-762) is a
    // STATIC tab — unconditional, and immediately after Opslag.
    it("puts Om next to Opslag", () => {
      render(<GroupHeader group={makeGroup()} />);

      const names = tabNames();
      expect(names.indexOf("Om")).toBe(names.indexOf("Opslag") + 1);
      expect(
        screen.getByRole("link", { name: "Om" }).getAttribute("href"),
      ).toBe("/grupper/test-group/om");
    });

    it("is there for a member who may upload, even with no documents yet", () => {
      render(<GroupHeader group={makeGroup({ documentCount: 0 })} />);

      expect(tabNames()).toContain("Dokumenter");
    });

    it("is there for a moderator who is not an active member", () => {
      const base = makeGroup();
      render(
        <GroupHeader
          group={makeGroup({
            documentCount: 0,
            can: { ...base.can, createPost: false, moderate: true },
          })}
        />,
      );

      expect(tabNames()).toContain("Dokumenter");
    });

    it("stays hidden from a reader who may neither upload nor moderate", () => {
      const base = makeGroup();
      render(
        <GroupHeader
          group={makeGroup({
            documentCount: 0,
            can: { ...base.can, createPost: false, leave: false },
          })}
        />,
      );

      expect(tabNames()).not.toContain("Dokumenter");
    });

    it("is still there for that reader once the group has documents", () => {
      const base = makeGroup();
      render(
        <GroupHeader
          group={makeGroup({
            documentCount: 2,
            can: { ...base.can, createPost: false, leave: false },
          })}
        />,
      );

      expect(tabNames()).toContain("Dokumenter");
    });
  });

  /**
   * OSO-762: OM IS THE ONE TAB THAT SURVIVES `can.readContent` BEING FALSE.
   *
   * A non-member of a private group has no other route to the description and
   * the rules on a phone — `GroupInfoSidebar` is mounted in the right-hand
   * column (`ASIDE_COLUMN`) — so the reader who most needs to know what the group is
   * before asking to join was the one reader who could not find out. Nothing
   * else opens: the tab leads to the same group document that already draws
   * that sidebar for them on desktop.
   */
  describe("a reader who may not see the content", () => {
    function renderLockedOut() {
      const base = makeGroup();
      render(
        <GroupHeader
          group={makeGroup({
            privacyLevel: "private_group",
            viewerMembership: null,
            can: { ...base.can, readContent: false, leave: false },
          })}
        />,
      );
    }

    it("still gets the Om tab", () => {
      renderLockedOut();

      expect(screen.getByRole("link", { name: "Om" }).getAttribute("href")).toBe(
        "/grupper/test-group/om",
      );
    });

    it("gets that tab and no other", () => {
      renderLockedOut();

      // Every other tab stays behind `can.readContent`. (The join CTA is a
      // link too, which is why this names the tabs rather than counting.)
      const names = screen.getAllByRole("link").map((link) => link.textContent);
      expect(names).toContain("Om");
      for (const gated of [
        "Opslag",
        "Begivenheder",
        "Medlemmer",
        "Galleri",
        "Dokumenter",
        "Undergrupper",
        "Emojis",
      ]) {
        expect(names).not.toContain(gated);
      }
    });

    it("has nothing to scroll, since no tab is the one they are on", () => {
      renderLockedOut();

      expect(scrollIntoView).not.toHaveBeenCalled();
    });
  });
});

/**
 * OSO-588: THE FRAME AND ITS CONTENTS ARE ONE ELEMENT.
 *
 * The card frame used to live on a wrapper in `grupper/[slug]/layout.tsx`
 * while only this component knew about `isPostDetail`. Below `lg` on a post
 * page the contents collapsed to nothing and the layout's frame kept drawing
 * its two borders — a bare 2 px strip above the post. These assertions fail
 * if the frame is ever lifted back out to a caller.
 */
describe("GroupHeader — the card frame", () => {
  beforeEach(() => {
    route.pathname = "/grupper/test-group";
    __resetRouteHistory();
  });

  const frameOf = (ui: React.ReactElement) =>
    render(ui).container.firstElementChild as HTMLElement;

  it("carries the card frame itself, rather than expecting a wrapper to", () => {
    const frame = frameOf(<GroupHeader group={makeGroup()} />);

    expect(frame.className).toContain("bg-surface");
    expect(frame.className).toContain("border-border");
    expect(frame.className).toContain("rounded-card");
  });

  it("draws nothing at all on a post page, at any width — no frame, no contents", () => {
    route.pathname = "/grupper/test-group/opslag/42";
    const { container } = render(<GroupHeader group={makeGroup()} />);

    expect(container.firstElementChild).toBeNull();
  });

  it("puts a subgroup's way up to its main group in the card under its name, as a link up with no \"‹\" (OSO-1552)", () => {
    // The parent is the page behind: still a link up, never a back chevron.
    recordRoute("/grupper/hoved");
    const frame = frameOf(
      <GroupHeader
        group={makeGroup({ depth: 2, ancestors: [{ id: 9, slug: "hoved", name: "Hovedgruppen", depth: 1 }] as never })}
      />,
    );

    const link = screen.getByRole("link", { name: "Undergruppe af Hovedgruppen" });
    expect(link.getAttribute("href")).toBe("/grupper/hoved");
    expect(link.textContent?.replace(/\u00a0/g, " ")).toBe("Undergruppe af Hovedgruppen");
    expect(link.querySelector("polyline")).toBeNull();
    // In the card, right under the group's name; nothing above the card.
    expect(frame.className).toContain("bg-surface");
    expect(frame.contains(link)).toBe(true);
    expect(screen.getByRole("heading", { level: 1 }).nextElementSibling).toBe(link);
    expect(screen.queryByRole("link", { name: /Tilbage til/ })).toBeNull();
  });

  it("labels the way up with the visible path, and goes to the nearest ancestor (D12)", () => {
    render(
      <GroupHeader
        group={makeGroup({
          depth: 3,
          ancestors: [
            { id: 8, slug: "horne", name: "Horne Land", depth: 1 },
            { id: 9, slug: "udvalg", name: "Udvalg", depth: 2 },
          ] as never,
        })}
      />,
    );
    const link = screen.getByRole("link", { name: "Undergruppe af Horne Land, Udvalg" });
    expect(link.getAttribute("href")).toBe("/grupper/udvalg");
    expect(link.textContent).toContain("Horne Land › Udvalg");
  });

  it("goes up to the nearest visible ancestor when the direct parent is hidden from the viewer", () => {
    render(
      <GroupHeader
        group={makeGroup({ depth: 3, ancestors: [{ id: 8, slug: "horne", name: "Horne Land", depth: 1 }] as never })}
      />,
    );
    expect(screen.getByRole("link", { name: "Undergruppe af Horne Land" }).getAttribute("href")).toBe("/grupper/horne");
  });

  it("shows a depth-2 group's Undergrupper tab when it has sub-groups (OSO-1375)", () => {
    render(
      <GroupHeader
        group={makeGroup({ depth: 2, subGroupCount: 2, ancestors: [{ id: 9, slug: "hoved", name: "Hovedgruppen", depth: 1 }] as never })}
      />,
    );
    expect(screen.getAllByRole("link", { name: /Undergrupper/ }).length).toBeGreaterThan(0);
  });

  it("shows the Undergrupper tab to an admin who may create the first sub-group, and to nobody else (OSO-1506)", () => {
    const { unmount } = render(
      <GroupHeader group={makeGroup({ subGroupCount: 0, can: { ...makeGroup().can, createSubGroup: true } })} />,
    );
    expect(screen.getAllByRole("link", { name: /Undergrupper/ }).length).toBeGreaterThan(0);
    unmount();
    render(<GroupHeader group={makeGroup({ subGroupCount: 0, can: { ...makeGroup().can, createSubGroup: false } })} />);
    expect(screen.queryByRole("link", { name: /Undergrupper/ })).toBeNull();
  });

  it("draws no chip for a group that is not a subgroup", () => {
    const frame = frameOf(<GroupHeader group={makeGroup()} />);

    expect(frame.className).toContain("bg-surface");
    expect(screen.queryByRole("link", { name: /Hovedgruppen/ })).toBeNull();
  });

  it("keeps the frame visible on the group's own pages", () => {
    const frame = frameOf(<GroupHeader group={makeGroup()} />);

    expect(frame.className).not.toContain("hidden");
  });
});

/** OSO-1230 (Camilla): a group opened from Udforsk grupper has a way back to it. */
describe("GroupHeader — the way back to Udforsk grupper", () => {
  beforeEach(() => {
    route.pathname = "/grupper/test-group";
    __resetRouteHistory();
    __resetGrupperUrl();
  });

  it("offers the list as it was left when the group was opened from it", () => {
    noteGrupperUrlWritten("?q=strik&sort=largest");
    recordRoute("/grupper");
    render(<GroupHeader group={makeGroup()} />);

    const chip = screen.getByRole("link", { name: "Tilbage til Udforsk grupper" });
    expect(chip.getAttribute("href")).toBe("/grupper?q=strik&sort=largest");
  });

  it("offers nothing when the group was opened from anywhere else", () => {
    recordRoute("/");
    render(<GroupHeader group={makeGroup()} />);

    expect(screen.queryByRole("link", { name: /Udforsk grupper/ })).toBeNull();
  });
});

/** OSO-1573 (Sara): an admin changes the cover by clicking the picture itself. */
describe("GroupHeader — the cover as the way to change it", () => {
  beforeEach(() => {
    route.pathname = "/grupper/test-group";
    __resetRouteHistory();
  });

  const admin = () => makeGroup({ can: { ...makeGroup().can, administer: true } });

  it("makes the whole cover one button, named Skift coverbillede, that opens the picture's dialog", async () => {
    render(<GroupHeader group={admin()} />);

    const button = screen.getByRole("button", { name: "Skift coverbillede" });
    // Over the whole picture, not only its corner.
    expect(button.className).toContain("absolute inset-0");
    expect(screen.getAllByRole("button", { name: "Skift coverbillede" })).toHaveLength(1);
    fireEvent.click(button);
    expect(await screen.findByRole("dialog", { name: "Vælg coverbillede" })).toBeTruthy();
  });

  it("leaves the cover a picture for anybody who may not change it", () => {
    render(<GroupHeader group={makeGroup({ can: { ...makeGroup().can, moderate: true } })} />);

    expect(screen.queryByRole("button", { name: "Skift coverbillede" })).toBeNull();
  });
});
