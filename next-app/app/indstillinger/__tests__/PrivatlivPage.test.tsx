import { describe, it, expect, vi, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import PrivatlivPage from "../privatliv/page";

vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
vi.mock("@/components/DataExportRow", () => ({ DataExportRow: () => <p>Download dine data</p> }));

const me = vi.hoisted(() => ({
  whoCanMessage: "everyone" as string | undefined,
  dmSharedGroupsOnly: undefined as boolean | undefined,
}));
const mutateAsync = vi.hoisted(() => vi.fn<(body: unknown) => Promise<unknown>>(async () => ({})));
vi.mock("@/lib/hooks/useCurrentUser", () => ({ useMe: () => ({ data: me }) }));
vi.mock("@/lib/hooks/useProfile", () => ({
  useUpdateMe: () => ({ mutateAsync, isPending: false, variables: undefined }),
}));

afterEach(() => {
  me.whoCanMessage = "everyone";
  me.dmSharedGroupsOnly = undefined;
  mutateAsync.mockClear();
});

/**
 * OSO-698. The privacy policy says Theta collects no analytics, so a control
 * offering to "share anonymous usage data" promised a choice about something
 * that does not exist. The export row itself is DataExportRow (OSO-693), tested
 * on its own.
 */
describe("Privatliv settings", () => {
  it("has no analytics toggle", () => {
    render(<PrivatlivPage />);
    expect(screen.queryByText(/Analysedata/)).toBeNull();
  });

  it("promises no choice the policy forbids or no processing it discloses", () => {
    render(<PrivatlivPage />);
    // Profiles are login-only (OSO-695): a row offering "Alle" or a searchable
    // profile is a choice about a visibility that cannot exist.
    expect(screen.queryByText(/Hvem kan se din profil/)).toBeNull();
    expect(screen.queryByText(/Søgbar profil/)).toBeNull();
    // The policy discloses no profiling, so no recommendations toggle.
    expect(screen.queryByText(/Personaliserede anbefalinger/)).toBeNull();
  });

  it("offers the data export", () => {
    render(<PrivatlivPage />);
    expect(screen.getByText("Download dine data")).toBeInTheDocument();
  });

  /** OSO-1341: strangers may write to you as a request, and this is the way out. */
  it("offers 'Hvem kan skrive til dig', Alle by default, and saves a choice to the account", async () => {
    render(<PrivatlivPage />);
    const group = screen.getByRole("radiogroup", { name: "Hvem kan skrive til dig" });
    expect(group).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Alle" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText(/lander som en anmodning/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "Kontakter og folk, jeg deler en gruppe med" }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({ whoCanMessage: "contacts_and_groups" }));
  });

  /** Kontakter R13: three levels, most open first, and the help says what each one does. */
  it("offers Kun kontakter as the third level, and explains all three", async () => {
    render(<PrivatlivPage />);
    expect(screen.getAllByRole("radio").map((r) => r.textContent)).toEqual([
      "Alle",
      "Kontakter og folk, jeg deler en gruppe med",
      "Kun kontakter",
    ]);
    expect(screen.getByText(/kan andre end dine kontakter ikke starte en samtale med dig/)).toBeInTheDocument();
    expect(screen.getByText(/Samtaler, du allerede har, fortsætter som før/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Kun kontakter" }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({ whoCanMessage: "contacts" }));
  });

  it("shows the stored choice, and says so when a save fails", async () => {
    me.whoCanMessage = "contacts";
    mutateAsync.mockRejectedValueOnce(new Error("nej"));
    render(<PrivatlivPage />);
    expect(screen.getByRole("radio", { name: "Kun kontakter" })).toHaveAttribute("aria-checked", "true");

    fireEvent.click(screen.getByRole("radio", { name: "Alle" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Noget gik galt. Prøv igen.");
  });

  it.each([
    [true, "Kontakter og folk, jeg deler en gruppe med"],
    [false, "Alle"],
  ])("on an older backend without whoCanMessage, dmSharedGroupsOnly %s chooses %s", (only, chosen) => {
    me.whoCanMessage = undefined;
    me.dmSharedGroupsOnly = only;
    render(<PrivatlivPage />);
    expect(screen.getByRole("radio", { name: chosen })).toHaveAttribute("aria-checked", "true");
  });

  it("links to the privacy policy", () => {
    render(<PrivatlivPage />);
    expect(screen.getByRole("link", { name: /privatlivspolitik/i })).toHaveAttribute(
      "href",
      "/privatlivspolitik",
    );
  });
});
