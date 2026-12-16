import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

/** "Kan verificere" (backend drizzle/0216): who holds it, who is offered it, and stepping down. */

vi.mock("@/lib/hooks/useCurrentUser", () => ({ useMe: () => ({ data: { id: 1 } }) }));
const offerVoucher = vi.fn(() => Promise.resolve());
const removeVoucher = vi.fn(() => Promise.resolve());
vi.mock("@/lib/api/organisationVouches", () => ({
  offerVoucher: (...a: unknown[]) => offerVoucher(...(a as [])),
  removeVoucher: (...a: unknown[]) => removeVoucher(...(a as [])),
  vouchingKey: (id: number) => ["v1", "organisation", id, "vouching"],
}));

import { profileIdOf, VouchersSection } from "../VouchersSection";

const person = (id: number, name: string) => ({
  id,
  name,
  avatar: { small: "", medium: "", large: "" },
  isBot: false,
  nameVerified: false,
});

function wrap(ui: ReactNode) {
  const qc = new QueryClient();
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe("VouchersSection", () => {
  it("lists holders and offers with who added them; your own row is stepping down", async () => {
    wrap(
      <VouchersSection
        organisationId={5 as never}
        vouchers={[
          { user: person(1, "Vera Voucher") as never, status: "active", grantedBy: person(2, "Ole Ejer") as never, grantedAt: "2026-12-01T10:00:00Z", acceptedAt: "2026-12-01T11:00:00Z" },
          { user: person(3, "Karl Kollega") as never, status: "offered", grantedBy: person(1, "Vera Voucher") as never, grantedAt: "2026-12-02T10:00:00Z", acceptedAt: null },
        ]}
      />,
    );
    expect(screen.getByText("Vera Voucher")).toBeInTheDocument();
    expect(screen.getByText(/Tilføjet af Ole Ejer/)).toBeInTheDocument();
    expect(screen.getByText(/Tilbudt, ikke taget imod endnu/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Træd tilbage" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Fjern" }));
    await waitFor(() => expect(removeVoucher).toHaveBeenCalledWith(5, 3));
  });

  it("offers the role by profile number or link, and says when the text is neither", async () => {
    wrap(<VouchersSection organisationId={5 as never} vouchers={[]} />);
    expect(screen.getByText("Ingen kan verificere for organisationen lige nu.")).toBeInTheDocument();
    const field = screen.getByLabelText("Profilnummer eller link");
    fireEvent.change(field, { target: { value: "hvem som helst" } });
    fireEvent.click(screen.getByRole("button", { name: "Tilbyd rollen" }));
    expect(screen.getByText("Skriv et profilnummer, eller sæt et link til en profil ind.")).toBeInTheDocument();
    fireEvent.change(field, { target: { value: "https://theta.dk/profil/123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Tilbyd rollen" }));
    await waitFor(() => expect(offerVoucher).toHaveBeenCalledWith(5, 123456));
  });

  it("reads a profile number from a link", () => {
    expect(profileIdOf("/profil/42/")).toBe(42);
    expect(profileIdOf("42")).toBe(42);
    expect(profileIdOf("noget")).toBeNull();
  });
});
