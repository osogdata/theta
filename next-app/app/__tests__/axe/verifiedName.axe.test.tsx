import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { VerificationBadges } from "@/components/MitidBadge";
import { NameBadge } from "@/components/NameBadge";
import { NamePicker } from "@/app/indstillinger/verificering/VerifiedNameSection";
import { axeViolations } from "./axe";

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

/** The two verification badges (a profile's pills, a name's ID card) and the confirmed name's picker. */
describe("axe: verified person and confirmed name", () => {
  it("finds nothing in the profile's two pills, closed and each open", async () => {
    const { container } = render(
      <div>
        <h1>
          Anna Larsen <NameBadge nameVerified />
        </h1>
        <VerificationBadges
          person={{ mitIdVerifiedAt: "2026-01-01T00:00:00Z", verifiedName: { legalName: "Anna Marie Larsen", source: "mitid" } }}
        />
      </div>,
    );
    expect(await axeViolations(container)).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Verificeret person" }));
    expect(await axeViolations(container)).toEqual([]);
    fireEvent.click(screen.getAllByRole("button", { name: "Navn bekræftet" })[1]!);
    expect(await axeViolations(container)).toEqual([]);
  });

  it("finds nothing in the picker", async () => {
    const { container } = render(
      <NamePicker words={["Anna", "Marie", "Larsen"]} start={{ first: 0, last: 2 }} pending={false} error={null} onSave={() => {}} onCancel={() => {}} />,
    );
    expect(await axeViolations(container)).toEqual([]);
  });
});
