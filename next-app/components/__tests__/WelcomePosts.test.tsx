import { describe, it, expect, beforeEach, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import type { UserProfile } from "@theta/api-client";
import { WelcomePosts } from "../WelcomePosts";
import { openVerificationSheet } from "@/lib/verificationSheet";

vi.mock("@/lib/verificationSheet", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/verificationSheet")>()),
  openVerificationSheet: vi.fn(),
}));

/**
 * The welcome posts in place of `/velkommen` (2026-12-01): somebody who came
 * through a personal invitation is shown the inviter's groups first, and a
 * group their invitation led to, kept until they are verified, is named in
 * the MitID box.
 */

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

const directory = vi.fn();
vi.mock("@/lib/hooks/useGroups", () => ({
  useV1Groups: () => ({ data: { pages: [{ items: directory() }] } }),
  flatGroups: (d: { pages: { items: unknown[] }[] } | undefined) => d?.pages.flatMap((p) => p.items) ?? [],
}));

const welcome = vi.fn();
let welcomePending = false;
const markWelcomed = vi.fn();
vi.mock("@/lib/hooks/useWelcome", () => ({
  useWelcome: () => (welcomePending ? { data: undefined, isPending: true } : { data: welcome(), isPending: false }),
  useMarkWelcomedOnShow: () => markWelcomed(),
}));

const mine = vi.fn(() => [] as { id: number }[]);
vi.mock("@/lib/hooks/useMyGroups", () => ({
  useMyGroups: () => ({ data: mine(), isPending: false }),
}));

let readOnly = false;
let verificationPending = false;
const heldJoins = vi.fn(() => [] as { group: { id?: number; name: string } }[]);
vi.mock("@/lib/hooks/useVerification", () => ({
  useVerificationGate: () => ({ readOnly, verification: { isVerified: false } }),
  useMyVerification: (enabled = true) =>
    enabled && verificationPending ? { data: undefined, isPending: true } : { data: enabled ? { heldJoins: heldJoins() } : undefined, isPending: !enabled },
}));

const avatar = { small: "", medium: "", large: "" };
const group = (id: number, name: string, extra: object = {}) => ({
  id,
  slug: name.toLowerCase(),
  name,
  privacyLevel: "public_group",
  coverImageUrl: null,
  memberCount: 10,
  descriptionHtml: null,
  viewerMembership: null,
  ...extra,
});
const profile = {
  id: 7,
  name: "Ida Bruun",
  firstName: "Ida",
  lastName: "Bruun",
  avatar,
  coverUrl: null,
  bioText: null,
  mitIdVerifiedAt: null,
  thetaVerifiedAt: null,
} as unknown as UserProfile;

const recommendedPost = () => screen.getAllByRole("article")[1];

beforeEach(() => {
  readOnly = false;
  verificationPending = false;
  welcomePending = false;
  mine.mockReturnValue([]);
  heldJoins.mockReturnValue([]);
  markWelcomed.mockClear();
  directory.mockReturnValue([group(1, "Haven"), group(2, "Strik"), group(3, "Løb"), group(4, "Bøger")]);
  welcome.mockReturnValue({ inviter: null, groups: [] });
});

describe("WelcomePosts", () => {
  it("recommends three of the directory's groups to somebody who was not invited, and marks the welcome shown", () => {
    render(<WelcomePosts profile={profile} at="2026-12-01T10:00:00Z" />);
    const post = recommendedPost();
    expect(within(post).getByRole("heading", { name: "Anbefalede grupper" })).toBeInTheDocument();
    expect(within(post).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      expect.stringContaining("Haven"),
      expect.stringContaining("Strik"),
      expect.stringContaining("Løb"),
    ]);
    expect(markWelcomed).toHaveBeenCalled();
  });

  it("leads with the inviter's groups, without a member count it does not have, and fills up from the directory", () => {
    welcome.mockReturnValue({
      inviter: { name: "Anna", avatar },
      groups: [{ id: 9, slug: "kor", name: "Koret", privacyLevel: "private_group", coverImageUrl: null }, { id: 2, slug: "strik", name: "Strik", privacyLevel: "public_group", coverImageUrl: null }],
    });
    render(<WelcomePosts profile={profile} at="2026-12-01T10:00:00Z" />);
    const post = recommendedPost();
    expect(within(post).getByRole("heading", { name: "Anna anbefaler disse grupper" })).toBeInTheDocument();
    // Read out as it is seen, then where the link goes.
    expect(within(post).getByRole("link", { name: "Anna anbefaler disse grupper. Se alle anbefalede grupper" })).toHaveAttribute("href", "/grupper");
    const cards = within(post).getAllByRole("listitem").map((li) => li.textContent ?? "");
    expect(cards).toHaveLength(3);
    expect(cards[0]).toContain("Koret");
    expect(cards[0]).not.toContain("medlem");
    expect(cards[1]).toContain("Strik");
    expect(cards[2]).toContain("Haven");
  });

  it("leaves out an inviter's group the member is already in", () => {
    directory.mockReturnValue([group(2, "Strik", { viewerMembership: { status: "active", isInherited: false } }), group(1, "Haven")]);
    welcome.mockReturnValue({
      inviter: { name: "Anna", avatar },
      groups: [{ id: 2, slug: "strik", name: "Strik", privacyLevel: "public_group", coverImageUrl: null }],
    });
    render(<WelcomePosts profile={profile} at="2026-12-01T10:00:00Z" />);
    expect(within(recommendedPost()).queryByText("Strik")).toBeNull();
  });

  it("leaves out an inviter's group the member is in though the directory's first rows do not show it, and one kept for them", () => {
    readOnly = true;
    mine.mockReturnValue([{ id: 9 }]);
    heldJoins.mockReturnValue([{ group: { id: 8, name: "Haven" } }]);
    welcome.mockReturnValue({
      inviter: { name: "Anna", avatar },
      groups: [
        { id: 9, slug: "kor", name: "Koret", privacyLevel: "private_group", coverImageUrl: null },
        { id: 8, slug: "haven-2", name: "Havefolk", privacyLevel: "public_group", coverImageUrl: null },
      ],
    });
    render(<WelcomePosts profile={profile} at="2026-12-01T10:00:00Z" />);
    const post = recommendedPost();
    expect(within(post).queryByText("Koret")).toBeNull();
    expect(within(post).queryByText("Havefolk")).toBeNull();
    // None of hers left: the plain heading, not her name over the directory's groups.
    expect(within(post).getByRole("heading", { name: "Anbefalede grupper" })).toBeInTheDocument();
  });

  it("draws no groups until the invitation has answered, so the card does not swap under the reader", () => {
    welcomePending = true;
    render(<WelcomePosts profile={profile} at="2026-12-01T10:00:00Z" />);
    expect(screen.getAllByRole("article")).toHaveLength(1);
  });

  it("waits for a read-only member's kept joins before drawing the inviter's groups, so a kept one never shows and goes", () => {
    readOnly = true;
    verificationPending = true;
    welcome.mockReturnValue({
      inviter: { name: "Anna", avatar },
      groups: [{ id: 9, slug: "kor", name: "Koret", privacyLevel: "private_group", coverImageUrl: null }],
    });
    render(<WelcomePosts profile={profile} at="2026-12-01T10:00:00Z" />);
    expect(screen.queryByText("Koret")).toBeNull();
    expect(screen.getAllByRole("article")).toHaveLength(1);
  });

  it("names the group a read-only member's invitation is keeping, in the MitID box", () => {
    readOnly = true;
    heldJoins.mockReturnValue([{ group: { name: "Haven" } }]);
    render(<WelcomePosts profile={profile} at="2026-12-01T10:00:00Z" />);
    const box = screen.getByRole("button", { name: /Bekræft, at du er dig, med MitID/ });
    expect(box).toHaveTextContent("Haven venter på dig.");
    // It opens the choice itself, the verification sheet, rather than going to Indstillinger.
    fireEvent.click(box);
    expect(openVerificationSheet).toHaveBeenCalled();
  });
});
