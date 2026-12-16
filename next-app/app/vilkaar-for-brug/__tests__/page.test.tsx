import { vi, describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import VilkaarForBrugPage from "../page";

// The back chip reads the app's route history and query cache: its own concern, not the text's.
vi.mock("@/components/StepBackChip", () => ({ StepBackChip: () => null }));

/** The parts a reader acts on: who runs Theta, how to reach us, and the pages it points to. */
describe("/vilkaar-for-brug", () => {
  it("names who runs Theta", () => {
    render(<VilkaarForBrugPage />);
    expect(screen.getByText(/Os & Data FMBA \(CVR 45327809\)/)).toBeInTheDocument();
  });

  it("says where to complain about a decision", () => {
    render(<VilkaarForBrugPage />);
    expect(
      screen.getByRole("heading", { name: /Hvis du er uenig i en afgørelse/ }),
    ).toBeInTheDocument();
  });

  it("gives a contact address that opens a mail", () => {
    render(<VilkaarForBrugPage />);
    const mails = screen.getAllByRole("link", { name: "admin@theta.dk" });
    expect(mails.length).toBeGreaterThan(0);
    for (const link of mails) expect(link).toHaveAttribute("href", "mailto:admin@theta.dk");
  });

  it("links the privacy policy, child safety and account deletion", () => {
    render(<VilkaarForBrugPage />);
    expect(screen.getByRole("link", { name: "Thetas privatlivspolitik" })).toHaveAttribute(
      "href",
      "/privatlivspolitik",
    );
    expect(
      screen.getByRole("link", { name: "Thetas standarder for børnesikkerhed" }),
    ).toHaveAttribute("href", "/boernesikkerhed");
    expect(screen.getByRole("link", { name: "Indstillinger → Konto" })).toHaveAttribute(
      "href",
      "/indstillinger/konto",
    );
  });

  it("offers the source code (AGPL § 13)", () => {
    render(<VilkaarForBrugPage />);
    expect(screen.getByRole("link", { name: "github.com/osogdata/theta" })).toHaveAttribute(
      "href",
      "https://github.com/osogdata/theta",
    );
  });
});
