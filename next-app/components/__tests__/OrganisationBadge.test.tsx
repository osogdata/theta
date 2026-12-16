import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { OrganisationFactsBlock, VouchedByBadges } from "../OrganisationBadge";
import { RunByLine } from "../RunByLine";

/**
 * ORGANISATIONSKONTI v1: the display name is the organisation's own choice,
 * so the profile and the hover card show what was checked under it, the
 * official name and the CVR number, and a group shows who runs it.
 */

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

// The card itself is ProfileHoverCard's own concern; here only that the name is its trigger.
vi.mock("../ProfileHoverCard", () => ({
  ProfileHoverCard: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

describe("OrganisationFactsBlock", () => {
  it("names the official name, the CVR and where the verification came from", () => {
    render(
      <OrganisationFactsBlock
        facts={{ officialName: "Foreningen Testby", cvr: "12345678", verifiedBy: "mitidErhverv", verified: true }}
      />,
    );
    expect(screen.getByText("Verificeret organisation med MitID Erhverv")).toBeTruthy();
    expect(screen.getByText(/Foreningen Testby/)).toBeTruthy();
    expect(screen.getByText(/CVR 12345678/)).toBeTruthy();
  });

  it("claims nothing for an organisation that cannot write yet, and shows no CVR it does not have", () => {
    render(<OrganisationFactsBlock facts={{ officialName: "Lille Klub", cvr: null, verifiedBy: "theta", verified: false }} />);
    expect(screen.queryByText(/Verificeret organisation/)).toBeNull();
    expect(screen.getByText("Organisation")).toBeTruthy();
    expect(screen.queryByText(/CVR/)).toBeNull();
  });
});

describe("RunByLine", () => {
  it("links each organisation, and is absent without one", () => {
    const { container, rerender } = render(<RunByLine runBy={[{ id: 7, name: "Foreningen" }]} />);
    expect(screen.getByText("Drevet af", { exact: false })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Foreningen" }).getAttribute("href")).toBe("/profil/7");
    rerender(<RunByLine runBy={[]} />);
    expect(container.textContent).toBe("");
  });
});

describe("VouchedByBadges", () => {
  it("says Verificeret af for each organisation, and nothing without one", () => {
    const { container, rerender } = render(
      <VouchedByBadges vouchedBy={[{ id: 7 as never, name: "Foreningen" }, { id: 8 as never, name: "Klubben" }]} />,
    );
    expect(screen.getByText("Verificeret af Foreningen")).toBeTruthy();
    expect(screen.getByText("Verificeret af Klubben")).toBeTruthy();
    rerender(<VouchedByBadges vouchedBy={[]} />);
    expect(container.textContent).toBe("");
    rerender(<VouchedByBadges vouchedBy={undefined} />);
    expect(container.textContent).toBe("");
  });
});
