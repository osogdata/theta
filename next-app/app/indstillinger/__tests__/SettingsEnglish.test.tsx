import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { LocaleProvider } from "@/lib/i18n/client";

vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
vi.mock("@/components/DataExportRow", () => ({ DataExportRow: () => null }));
vi.mock("@/lib/hooks/useTwoStep", () => ({ useTwoStep: () => ({ data: undefined }) }));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useMe: () => ({
    data: { id: 4711, name: "Ida", email: "ida@example.com", dmSharedGroupsOnly: false, whoCanMessage: "everyone" },
    isLoading: false,
  }),
}));
vi.mock("@/lib/hooks/useProfile", () => ({
  useUpdateMe: () => ({ mutateAsync: vi.fn(), isPending: false, variables: undefined }),
}));

import KontoPage from "../konto/page";
import PrivatlivPage from "../privatliv/page";

const en = ({ children }: { children: ReactNode }) => (
  <LocaleProvider locale="en" enabled>
    {children}
  </LocaleProvider>
);

/** The English path, so a key wired to the wrong message shows up here. */
describe("settings in English", () => {
  it("renders the account page, the link inside its sentence included", () => {
    render(<KontoPage />, { wrapper: en });
    expect(screen.getByRole("heading", { name: "Account" })).toBeInTheDocument();
    expect(screen.queryByText("Coming soon")).toBeNull();
    expect(screen.getByRole("link", { name: "profile page" })).toHaveAttribute("href", "/profil/4711");
    expect(screen.getByText(/Edit your display name on your/).textContent).toBe(
      "Edit your display name on your profile page.",
    );
    expect(screen.getByRole("button", { name: "Delete account" })).toBeInTheDocument();
  });

  it("renders the privacy page", () => {
    render(<PrivatlivPage />, { wrapper: en });
    expect(screen.getByRole("heading", { name: "Privacy" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Theta's privacy policy" })).toHaveAttribute(
      "href",
      "/privatlivspolitik",
    );
    expect(screen.queryByText("Coming soon")).toBeNull();
    expect(screen.getByRole("radiogroup", { name: "Who can message you" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Contacts and people I share a group with" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Only contacts" })).toBeInTheDocument();
  });
});
