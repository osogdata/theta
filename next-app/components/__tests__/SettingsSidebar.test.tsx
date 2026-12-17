import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { SettingsMobileNav, SettingsSidebar } from "../SettingsSidebar";

/**
 * "Eksperimentelt" is in the settings nav only for somebody a site admin has
 * granted an experiment (OSO-856).
 */
vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/indstillinger/konto" }));

let mockMe: { experiments?: string[] } | undefined;
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useMe: () => ({ data: mockMe, isLoading: mockMe === undefined }),
}));

/** Contracts §4: `null` is an instance without connected apps (the list is a 404). */
let mockConnectedApps: unknown[] | null | undefined = null;
vi.mock("@/lib/hooks/useConnectedApps", () => ({
  useConnectedApps: () => ({ data: mockConnectedApps }),
}));
// Organisationskonti: nobody here owns or is offered one.
vi.mock("@/lib/hooks/useMyOrganisations", () => ({
  useMyOrganisations: () => ({ data: { organisations: [], canCreate: false } }),
}));

beforeEach(() => {
  cleanup();
  mockConnectedApps = null;
});

describe("the settings nav", () => {
  const NAVS = [
    ["sidebar", SettingsSidebar],
    ["mobile nav", SettingsMobileNav],
  ] as const;

  it.each(NAVS)("%s: hides Eksperimentelt with no grant", (_, Nav) => {
    mockMe = { experiments: [] };
    render(<Nav />);
    expect(screen.getByRole("link", { name: /Konto/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Eksperimentelt/ })).toBeNull();
  });

  /** Deploy order: the web can be ahead of a backend whose `/me` lacks the field. */
  it.each(NAVS)("%s: hides it when /me has no experiments field at all", (_, Nav) => {
    mockMe = {};
    render(<Nav />);
    expect(screen.getByRole("link", { name: /Konto/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Eksperimentelt/ })).toBeNull();
  });

  it("hides it while /me is loading", () => {
    mockMe = undefined;
    render(<SettingsSidebar />);
    expect(screen.queryByRole("link", { name: /Eksperimentelt/ })).toBeNull();
  });

  it.each(NAVS)("%s: shows it with a grant", (_, Nav) => {
    mockMe = { experiments: ["news"] };
    render(<Nav />);
    expect(screen.getByRole("link", { name: /Eksperimentelt/ })).toHaveAttribute(
      "href",
      "/indstillinger/eksperimentelt",
    );
  });

  it.each(NAVS)("%s: offers Forbundne apps only where connected apps exist", (_, Nav) => {
    mockMe = { experiments: [] };
    render(<Nav />);
    expect(screen.queryByRole("link", { name: /Forbundne apps/ })).toBeNull();
    cleanup();
    mockConnectedApps = [];
    render(<Nav />);
    expect(screen.getByRole("link", { name: /Forbundne apps/ })).toHaveAttribute("href", "/indstillinger/forbundne-apps");
  });
});
