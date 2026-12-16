import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

/**
 * `/indstillinger/verificering`, as OSO-1577 left it: how the person is
 * verified (MitID, Theta, not at all), the request for a meeting with Theta,
 * and what is kept for them until they are verified.
 */
vi.mock("next/navigation", () => ({ usePathname: () => "/indstillinger/verificering" }));
vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
vi.mock("@/components/SettingsSidebar", () => ({ SettingsPage: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/interop/MembershipSettings", () => ({ MembershipSettings: () => null }));

const state = vi.hoisted(() => ({
  profile: {} as Record<string, unknown>,
  mine: {} as Record<string, unknown>,
}));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useMe: () => ({ data: { id: 7 }, isLoading: false }),
}));
const POST = vi.fn();
const DELETE = vi.fn();
const GET = vi.fn(async () => ({ data: state.mine }));
vi.mock("@/lib/api/theta", () => ({
  thetaApi: {
    user: async () => state.profile,
    http: { GET: () => GET(), POST: (...a: unknown[]) => POST(...a), DELETE: (...a: unknown[]) => DELETE(...a) },
  },
  dataOf: (r: { data: unknown }) => r.data,
  unwrapV1: (r: unknown) => r,
}));

import VerificeringPage from "../page";
import { setVerificationRule } from "@/lib/verificationSheet";

const NONE = { isVerified: false, method: null, requiredFrom: null, enforced: false, request: null, heldJoins: [], heldGroupCreations: [] };

const DATED = { isVerified: false, method: null, requiredFrom: "2027-01-15", enforced: false } as const;

beforeEach(() => {
  // Most of this page exists only once verification has a date.
  setVerificationRule(DATED);
  GET.mockClear();
  state.profile = { id: 7, mitIdVerifiedAt: null, thetaVerifiedAt: null };
  state.mine = NONE;
  POST.mockReset();
  DELETE.mockReset();
});

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <VerificeringPage />
    </QueryClientProvider>,
  );
}

describe("/indstillinger/verificering", () => {
  /**
   * WITH NO DATE SET THE PAGE IS THE PAGE IT WAS: MitID, no request for a
   * meeting, and no read of `/me/verification`.
   */
  it("offers MitID alone, and reads nothing more, while verification has no date", async () => {
    setVerificationRule(undefined);
    renderPage();
    expect((await screen.findAllByRole("link", { name: /Verificér/ })).length).toBeGreaterThan(0);
    expect(screen.queryByText("Verificering uden MitID")).toBeNull();
    expect(screen.queryByRole("button", { name: "Send anmodning" })).toBeNull();
    expect(GET).not.toHaveBeenCalled();
  });

  it("offers MitID and, without it, the request for a meeting with Theta", async () => {
    renderPage();
    expect(await screen.findByText("Verificering uden MitID")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /Verificér/ }).length).toBeGreaterThan(0);
    expect(screen.getByLabelText("Hvorfor kan du ikke bruge MitID?")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send anmodning" })).toBeDisabled();
  });

  it("shows the request as sent once there is one", async () => {
    state.mine = { ...NONE, request: { id: 3, reason: "Ingen MitID", createdAt: "2027-01-16T10:00:00Z" } };
    renderPage();
    expect(await screen.findByText("Anmodning sendt")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send anmodning" })).toBeNull();
  });

  it("says what the date means while it is ahead, and what read-only means once it has passed", async () => {
    setVerificationRule({ isVerified: false, method: null, requiredFrom: "2027-01-15", enforced: false });
    const first = renderPage();
    expect(await screen.findByText(/Fra den 15\. januar 2027 skal du være verificeret for at skrive opslag/)).toBeInTheDocument();
    first.unmount();

    setVerificationRule({ isVerified: false, method: null, requiredFrom: "2027-01-15", enforced: true });
    renderPage();
    expect(await screen.findByText("Du skal være verificeret for at skrive opslag, kommentere, reagere, blive medlem af grupper og sende beskeder. Det tager under et minut med MitID.")).toBeInTheDocument();
  });

  it("lists the joins and communities kept until the person is verified", async () => {
    setVerificationRule({ isVerified: false, method: null, requiredFrom: "2027-01-15", enforced: true });
    state.mine = {
      ...NONE,
      heldJoins: [{ group: { id: 1, slug: "haven", name: "Haven" }, createdAt: "2027-01-16T10:00:00Z" }],
      heldGroupCreations: [{ id: 31, groupName: "Spejderne" }],
    };
    renderPage();
    expect(await screen.findByText("Venter på, at du bliver verificeret")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Haven" })).toHaveAttribute("href", "/grupper/haven");
    expect(screen.getByText("Spejderne")).toBeInTheDocument();
    // Not verified: nothing to run yet.
    expect(POST).not.toHaveBeenCalled();
  });

  // OSO-1713: a seat in a group conversation, kept by its invitation link.
  it("lists the group conversations whose seats are kept", async () => {
    setVerificationRule({ isVerified: false, method: null, requiredFrom: "2027-01-15", enforced: true });
    state.mine = {
      ...NONE,
      heldConversationJoins: [
        { conversation: { id: 45, name: "Fredagsholdet" }, createdAt: "2027-01-16T10:00:00Z" },
        { conversation: { id: 46, name: null }, createdAt: "2027-01-16T10:00:00Z" },
      ],
    };
    renderPage();
    expect(await screen.findByText("Du kommer med i disse samtaler, så snart du er verificeret:")).toBeInTheDocument();
    expect(screen.getByText("Fredagsholdet")).toBeInTheDocument();
    expect(screen.getByText("en gruppesamtale")).toBeInTheDocument();

    // Fortryd, by the seat's own address; the list is read again.
    DELETE.mockResolvedValue({ data: null });
    fireEvent.click(screen.getByRole("button", { name: "Fortryd, at du vil med i Fredagsholdet" }));
    await waitFor(() =>
      expect(DELETE).toHaveBeenCalledWith("/me/verification/held-conversation-joins/{conversationId}", {
        params: { path: { conversationId: 45 } },
      }),
    );
  });

  it("shows somebody verified by Theta as that, with no request form and MitID still on offer", async () => {
    // 23:30 UTC on the 9th is half past midnight on the 10th in Denmark: the day is Theta's, not UTC's.
    state.profile = { id: 7, mitIdVerifiedAt: null, thetaVerifiedAt: "2027-01-09T23:30:00Z" };
    state.mine = { ...NONE, isVerified: true, method: "theta" };
    renderPage();
    expect(await screen.findByText("Verificeret af Theta")).toBeInTheDocument();
    expect(screen.getByText(/Bekræftet af Theta den 10\. januar 2027/)).toBeInTheDocument();
    expect(screen.queryByText("Verificering uden MitID")).toBeNull();
    expect(screen.getByRole("link", { name: "MitID Verificér med navn" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Bekræftet uden navn" }));
    expect(screen.getByRole("link", { name: "MitID Bekræft uden navn" })).toBeInTheDocument();
  });

  it("shows MitID when the person has both, and no request form", async () => {
    state.profile = { id: 7, mitIdVerifiedAt: "2026-05-01T08:00:00Z", thetaVerifiedAt: "2027-01-10T09:00:00Z" };
    state.mine = { ...NONE, isVerified: true, method: "mitid" };
    renderPage();
    expect(await screen.findByText("Bekræftet med MitID")).toBeInTheDocument();
    expect(screen.queryByText("Verificeret af Theta")).toBeNull();
    expect(screen.queryByText("Verificering uden MitID")).toBeNull();
  });

  // drizzle/0201: a member no longer removes their MitID; support moves it.
  it("offers no way to remove MitID, and says to write to support to move it", async () => {
    state.profile = { id: 7, mitIdVerifiedAt: "2026-05-01T08:00:00Z", thetaVerifiedAt: null };
    state.mine = { ...NONE, isVerified: true, method: "mitid" };
    renderPage();
    expect(
      await screen.findByText("Skal dit MitID flyttes til en anden konto, så skriv til support@theta.dk."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Fjern/ })).toBeNull();
  });

  // Tier 2, "Navn bekræftet": a verified person's, never an unverified one's.
  it("offers Bekræftet navn to somebody verified, by MitID with the button and by Theta without, and not to anybody else", async () => {
    state.profile = { id: 7, mitIdVerifiedAt: "2026-05-01T08:00:00Z", thetaVerifiedAt: null };
    const mitid = renderPage();
    expect(await screen.findByRole("heading", { name: "Verificér dig med navn" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Verificér dig med navn" })).toBeInTheDocument();
    mitid.unmount();

    state.profile = { id: 7, mitIdVerifiedAt: null, thetaVerifiedAt: "2027-01-09T23:30:00Z" };
    const theta = renderPage();
    expect(await screen.findByRole("heading", { name: "Bekræftet navn" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Verificér dig med navn" })).toBeNull();
    theta.unmount();

    state.profile = { id: 7, mitIdVerifiedAt: null, thetaVerifiedAt: null };
    renderPage();
    expect(await screen.findByText("Verificering uden MitID")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Bekræftet navn" })).toBeNull();
  });

  it("runs what is still kept for somebody already verified, once", async () => {
    setVerificationRule({ ...DATED, isVerified: true, method: "mitid" });
    state.profile = { id: 7, mitIdVerifiedAt: "2026-05-01T08:00:00Z", thetaVerifiedAt: null };
    state.mine = { ...NONE, isVerified: true, method: "mitid", heldJoins: [{ group: { id: 1, slug: "haven", name: "Haven" }, createdAt: "2027-01-16T10:00:00Z" }] };
    POST.mockResolvedValue({ data: { joins: [], createdGroups: [] } });
    renderPage();
    await waitFor(() => expect(POST).toHaveBeenCalledWith("/me/verification/complete-held", {}));
    await new Promise((r) => setTimeout(r, 20));
    expect(POST).toHaveBeenCalledTimes(1);
  });

  it("sends the request with the reason and the consent", async () => {
    POST.mockResolvedValue({ data: { id: 3, reason: "Ingen MitID", createdAt: "2027-01-16T10:00:00Z" } });
    renderPage();
    fireEvent.change(await screen.findByLabelText("Hvorfor kan du ikke bruge MitID?"), { target: { value: "Ingen MitID" } });
    fireEvent.click(screen.getByLabelText(/Jeg giver samtykke/));
    fireEvent.click(screen.getByRole("button", { name: "Send anmodning" }));
    await waitFor(() =>
      expect(POST).toHaveBeenCalledWith("/me/verification-request", { body: { reason: "Ingen MitID", consent: true } }),
    );
    expect(await screen.findByText("Anmodning sendt")).toBeInTheDocument();
  });

  /**
   * Fortryd: something kept is taken back, so being verified later does not
   * join a group or make a community the person no longer wants. Each button
   * says what it undoes, and the list is read again.
   */
  it("takes a kept join and a kept community back, each by its own address, and reads the list again", async () => {
    setVerificationRule({ ...DATED, enforced: true });
    state.mine = {
      ...NONE,
      heldJoins: [{ group: { id: 1, slug: "haven", name: "Haven" }, createdAt: "2027-01-16T10:00:00Z" }],
      heldGroupCreations: [{ id: 31, groupName: "Spejderne" }],
    };
    // As the server: what is dropped is gone from the next read.
    DELETE.mockImplementation(async (path: string) => {
      if (path === "/groups/{ref}/membership") state.mine = { ...state.mine, heldJoins: [] };
      return { data: null };
    });
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Fortryd dit ønske om at blive medlem af Haven" }));
    await waitFor(() => expect(DELETE).toHaveBeenCalledWith("/groups/{ref}/membership", { params: { path: { ref: "haven" } } }));
    await waitFor(() => expect(screen.queryByRole("link", { name: "Haven" })).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Fortryd oprettelsen af Spejderne" }));
    await waitFor(() =>
      expect(DELETE).toHaveBeenCalledWith("/me/held-group-creations/{id}", { params: { path: { id: 31 } } }),
    );
  });

  it("says so when it could not be taken back", async () => {
    setVerificationRule({ ...DATED, enforced: true });
    state.mine = { ...NONE, heldJoins: [{ group: { id: 1, slug: "haven", name: "Haven" }, createdAt: "2027-01-16T10:00:00Z" }] };
    DELETE.mockRejectedValue(new Error("offline"));
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Fortryd dit ønske om at blive medlem af Haven" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Det kunne ikke fortrydes. Prøv igen.");
  });
});
