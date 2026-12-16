import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemberGrid } from "../MemberGrid";

/**
 * WHO IS IN A GROUP IS LOGIN-ONLY — OSO-695
 *
 * `GET /groups/{ref}/members` answers 401 signed out, public group or not.
 * The middleware sends a signed-out browser to /login before a group page, so
 * the reader who meets this is the one whose session lapsed on the page: they
 * get a way to log in, not an empty list that reads as "nobody is here".
 */

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/grupper/aaben/medlemmer",
}));

const query = {
  data: undefined,
  error: null as unknown,
  isLoading: false,
  hasNextPage: false,
  isFetchingNextPage: false,
  fetchNextPage: vi.fn(),
};
const useV1Members = vi.fn<(...args: unknown[]) => typeof query>(() => query);
let members: unknown[] = [];
// The bot's own spot (`bots: "only"`) is a separate read; it finds no bot here.
const NO_BOT = { pages: [] };
vi.mock("@/lib/hooks/useMembers", () => ({
  useV1Members: (...args: unknown[]) => {
    const result = useV1Members(...args);
    return (args[1] as { bots?: string } | undefined)?.bots === "only" ? { ...result, data: NO_BOT } : result;
  },
  flatMembers: (data: unknown) => (data === NO_BOT ? [] : members),
}));

vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: null }),
}));

// `/me` has answered: signed out. The list query must be gated off — the 401
// it would get is already known — and the sign-in arm draws from this fact.
let signedIn = false;
vi.mock("@/lib/hooks/useSignedIn", () => ({
  useSignedIn: () => signedIn,
}));

vi.mock("../ProfileHoverCard", () => ({
  ProfileHoverCard: ({
    userId,
    categoryId,
    children,
  }: {
    userId: number;
    categoryId?: number;
    children: React.ReactNode;
  }) => (
    <span data-testid="hovercard" data-user={userId} data-group={categoryId}>
      {children}
    </span>
  ),
}));

describe("MemberGrid", () => {
  it("asks a signed-out reader to log in instead of listing nobody, without asking the API", () => {
    query.error = null;
    render(<MemberGrid groupRef="aaben" memberCount={12} />);

    // OSO-695 fix round: signed out, the query is disabled outright rather
    // than fired into a known 401.
    expect(useV1Members.mock.calls[0]?.[2]).toEqual({ enabled: false });

    const link = screen.getByRole("link", { name: "Log ind" });
    expect(link.getAttribute("href")).toBe("/login/log-ind?redirect=%2Fgrupper%2Faaben%2Fmedlemmer");
    expect(screen.getByText(/for at se gruppens medlemmer/)).toBeDefined();
    // The search box would search a list the reader cannot have.
    expect(screen.queryByPlaceholderText("Søg efter medlemmer...")).toBeNull();
    // A count is not a person: the total stays.
    expect(screen.getByText(/12 medlemmer i alt/)).toBeDefined();
  });
});

describe("MemberGrid in English", () => {
  it("composes the sign-in sentence and the total in English", async () => {
    const { LocaleProvider } = await import("@/lib/i18n/client");
    query.error = null;
    render(
      <LocaleProvider locale="en" enabled>
        <MemberGrid groupRef="aaben" memberCount={12} />
      </LocaleProvider>,
    );

    expect(screen.getByRole("link", { name: "Sign in" })).toBeDefined();
    expect(screen.getByText("to see the group's members.")).toBeDefined();
    expect(screen.getByText("12 members in total")).toBeDefined();
  });
});

describe("MemberGrid hover card — OSO-738", () => {
  it("opens the group-scoped profile card from both the avatar and the name", () => {
    signedIn = true;
    members = [
      {
        user: { id: 7, name: "Ada", avatar: { medium: null }, isBot: false },
        role: "member",
        isInherited: false,
        inheritedFrom: null,
      },
    ];
    try {
      render(<MemberGrid groupRef="aaben" groupId={42} memberCount={1} />);
      const cards = screen.getAllByTestId("hovercard");
      expect(cards).toHaveLength(2);
      for (const card of cards) {
        expect(card.dataset.user).toBe("7");
        expect(card.dataset.group).toBe("42");
        expect(card.querySelector("a")?.getAttribute("href")).toBe("/profil/7");
      }
      // One tab stop per member: the avatar link is a mouse target only.
      expect(screen.getAllByRole("link")).toHaveLength(1);
    } finally {
      signedIn = false;
      members = [];
    }
  });
});

describe("MemberGrid: an inherited admin (OSO-1375)", () => {
  it("names the ancestor they admin, as the server says, not the direct parent", () => {
    signedIn = true;
    members = [
      {
        user: { id: 8, name: "Rod", avatar: { medium: null }, isBot: false },
        role: "admin",
        isInherited: true,
        inheritedFrom: { id: 1, slug: "horne", name: "Horne Land" },
      },
      {
        user: { id: 9, name: "Ukendt", avatar: { medium: null }, isBot: false },
        role: "admin",
        isInherited: true,
        // An ancestor the viewer may not see: no chip at all.
        inheritedFrom: null,
      },
    ];
    try {
      render(<MemberGrid groupRef="grill" groupId={42} memberCount={2} />);
      const chip = screen.getByRole("link", { name: /Horne Land/ });
      expect(chip.getAttribute("href")).toBe("/grupper/horne");
      expect(screen.getAllByRole("link", { name: /Horne Land/ })).toHaveLength(1);
    } finally {
      signedIn = false;
      members = [];
    }
  });
});
