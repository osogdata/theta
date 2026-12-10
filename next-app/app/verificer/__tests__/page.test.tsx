import { describe, it, expect, beforeEach, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ThetaError } from "@theta/api-client";

/**
 * OSO-846: a failed verification used to report nothing — the member saw
 * "Verificering mislykkedes" and we saw a healthy page. Every failure now
 * reaches Sentry tagged with its reason, except the member's own abort.
 */

const captureMessage = vi.fn();
vi.mock("@sentry/nextjs", () => ({ captureMessage: (...args: unknown[]) => captureMessage(...args) }));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));

let result: unknown = null;
vi.mock("@criipto/verify-react", () => ({
  CriiptoVerifyProvider: ({ children }: { children: ReactNode }) => children,
  useCriiptoVerify: () => ({ result, loginWithRedirect: vi.fn() }),
}));

const verifyIdentity = vi.fn();
const takeOverIdentityVerification = vi.fn();
vi.mock("@/lib/api/session", () => ({
  verifyIdentity: (...args: unknown[]) => verifyIdentity(...args),
  takeOverIdentityVerification: (t: string) => takeOverIdentityVerification(t),
}));

const fetchNameOffer = vi.fn();
const goToNamePicker = vi.fn();
const pickName = vi.fn();
vi.mock("@/lib/hooks/useVerifiedName", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hooks/useVerifiedName")>()),
  fetchNameOffer: (t: string) => fetchNameOffer(t),
  goToNamePicker: () => goToNamePicker(),
  usePickVerifiedName: () => ({ mutate: pickName, isPending: false, isError: false, error: null }),
}));

import VerificerPage from "../page";

function renderPage() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <VerificerPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  sessionStorage.clear();
  fetchNameOffer.mockReset();
  goToNamePicker.mockReset();
  captureMessage.mockClear();
  verifyIdentity.mockReset();
  takeOverIdentityVerification.mockReset();
  pickName.mockReset();
  window.history.replaceState(null, "", "/verificer?code=c&state=s");
});

describe("/verificer reports failures to Sentry", () => {
  it("reports a broker error with its reason as a tag", async () => {
    result = { error: "access_denied" };
    renderPage();
    await screen.findByText("Verificering mislykkedes");
    expect(captureMessage).toHaveBeenCalledTimes(1);
    expect(captureMessage.mock.calls[0]![1]).toMatchObject({ tags: { mitid_reason: "access_denied" } });
  });

  it("tags an unknown broker error as \"other\" — a URL cannot mint tag values", async () => {
    result = { error: "<script>anything</script>" };
    renderPage();
    await screen.findByText("Verificering mislykkedes");
    expect(captureMessage.mock.calls[0]![1]).toMatchObject({ tags: { mitid_reason: "other" } });
  });

  it("reports a refusal from our backend with its problem code", async () => {
    result = { id_token: "t" };
    verifyIdentity.mockRejectedValue(
      new ThetaError({ code: "validationFailed", message: "x", status: 422 }),
    );
    renderPage();
    await screen.findByText("Verificering mislykkedes");
    // The refusal arrives from a promise, outside act(): the error text can be
    // on screen a tick before ErrorState's effect reports it, so wait for it.
    await waitFor(() => expect(captureMessage).toHaveBeenCalledTimes(1));
    expect(captureMessage.mock.calls[0]![1]).toMatchObject({ tags: { mitid_reason: "validationFailed" } });
  });

  it("tells the member to try again when MitID itself did not load, and still reports it", async () => {
    // THETA-APP-S, 2026-11-01 (OSO-1265): Idura passes MitID's own failure on.
    result = { error: "server_error", error_description: "The MitID core client could not be loaded" };
    renderPage();
    await screen.findByText("MitID kunne ikke indlæses. Vent et øjeblik og prøv igen.");
    expect(captureMessage.mock.calls[0]![1]).toMatchObject({ tags: { mitid_reason: "server_error" } });
  });

  it("does not report the member's own abort, as MitID actually sends it", async () => {
    // Criipto's OAuth2Error: the abort is in the description, not the code.
    result = { error: "access_denied", error_description: "user_aborted" };
    renderPage();
    await screen.findByText("Du afbrød verificeringen.");
    expect(captureMessage).not.toHaveBeenCalled();
  });

  it("does not report the abort in the other shape MitID sends it", async () => {
    // THETA-APP-S, 2026-10-06: a member pressing cancel in MitID came back with
    // this, was told something unexpected went wrong, and was reported.
    result = { error: "access_denied", error_description: "User cancelled" };
    renderPage();
    await screen.findByText("Du afbrød verificeringen.");
    expect(captureMessage).not.toHaveBeenCalled();
  });

  it("does not report the member's own situations from our backend", async () => {
    for (const [code, status] of [["cprAlreadyBound", 409], ["rateLimited", 429]] as const) {
      result = { id_token: "t" };
      verifyIdentity.mockRejectedValue(new ThetaError({ code, message: "x", status }));
      const { unmount } = render(
        <QueryClientProvider client={new QueryClient()}>
          <VerificerPage />
        </QueryClientProvider>,
      );
      await screen.findByText("Verificering mislykkedes");
      unmount();
    }
    expect(captureMessage).not.toHaveBeenCalled();
  });
});

/** OSO-1606: a MitID that verifies another account may be moved to this one. */
describe("/verificer, when the MitID already verifies another account", () => {
  const offer = () => {
    result = { id_token: "tok" };
    verifyIdentity.mockRejectedValue(
      new ThetaError({ code: "cprAlreadyBound", message: "x", status: 409, takeover: { maskedEmail: "a•••@e•••.dk", token: "sealed" } }),
    );
  };

  it("shows a masked address and moves the verification on the press", async () => {
    offer();
    takeOverIdentityVerification.mockResolvedValue({ verifiedAt: "2027-01-16T10:00:00Z", completed: { joins: [], createdGroups: [] } });
    renderPage();
    expect(await screen.findByText("Dit MitID verificerer allerede en anden konto: a•••@e•••.dk.")).toBeTruthy();
    expect(captureMessage).not.toHaveBeenCalled();
    // The way back to the old account instead, without the address move that would hit this account's own.
    expect(screen.getByText(/slet først denne konto/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Flyt verificeringen hertil" }));
    expect(await screen.findByText("Identitet verificeret")).toBeTruthy();
    expect(takeOverIdentityVerification).toHaveBeenCalledWith("sealed");
  });

  it("says so when the offer has run out", async () => {
    offer();
    takeOverIdentityVerification.mockRejectedValue(new ThetaError({ code: "validationFailed", message: "x", status: 422 }));
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Flyt verificeringen hertil" }));
    expect(await screen.findByText("MitID-svaret kunne ikke bekræftes. Prøv igen.")).toBeTruthy();
  });
});

/**
 * OSO-1577: being verified runs what was kept for the person. The page says
 * what happened and goes on to where they were going.
 */
describe("/verificer, with joins and a community kept until verified", () => {
  const verified = (completed: unknown) => {
    result = { id_token: "tok" };
    verifyIdentity.mockResolvedValue({ verifiedAt: "2027-01-16T10:00:00Z", completed });
  };

  it("goes on to the new community's share view, and names it", async () => {
    window.history.replaceState(null, "", "/verificer?code=c&state=s&return=%2Ffeed");
    verified({ joins: [], createdGroups: [{ id: 9, slug: "448812345678901", name: "Spejderne" }] });
    renderPage();
    expect(await screen.findByText("Dit fællesskab er oprettet:")).toBeTruthy();
    expect(screen.getByText("Spejderne")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Fortsæt" }).getAttribute("href")).toBe("/grupper/448812345678901/inviter");
  });

  it("names the groups joined and the requests sent, and goes back where MitID was started", async () => {
    window.history.replaceState(null, "", "/verificer?code=c&state=s&return=%2Fgrupper%2Fhaven");
    verified({
      joins: [
        { group: { id: 1, slug: "haven", name: "Haven" }, status: "active" },
        { group: { id: 2, slug: "kor", name: "Koret" }, status: "pending" },
      ],
      createdGroups: [],
    });
    renderPage();
    expect(await screen.findByText("Du er nu medlem af:")).toBeTruthy();
    expect(screen.getByText("Haven")).toBeTruthy();
    expect(screen.getByText("Din anmodning er sendt til:")).toBeTruthy();
    expect(screen.getByText("Koret")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Fortsæt" }).getAttribute("href")).toBe("/grupper/haven?mitid=verified");
  });

  // OSO-1713 (D18): a seat an invitation link kept ends in the chat.
  it("goes on into the group conversation whose seat was kept, and names it", async () => {
    window.history.replaceState(null, "", "/verificer?code=c&state=s&return=%2Fvelkommen");
    verified({
      joins: [],
      createdGroups: [],
      conversationJoins: [{ conversation: { id: 45, name: "Fredagsholdet" } }, { conversation: { id: 46, name: null } }],
    });
    renderPage();
    expect(await screen.findByText("Du er nu med i:")).toBeTruthy();
    expect(screen.getByText("Fredagsholdet, en gruppesamtale")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Fortsæt" }).getAttribute("href")).toBe("/beskeder/45");
  });

  it("says nothing more when nothing was kept", async () => {
    window.history.replaceState(null, "", "/verificer?code=c&state=s&return=%2Ffeed");
    verified({ joins: [], createdGroups: [] });
    renderPage();
    expect(await screen.findByRole("link", { name: "Fortsæt" })).toBeTruthy();
    expect(screen.queryByText("Du er nu medlem af:")).toBeNull();
    expect(screen.queryByText("Dit fællesskab er oprettet:")).toBeNull();
  });
});

/**
 * `?return=` is whatever the link said, and it becomes the "Fortsæt" link:
 * only a path on this site is kept.
 */
describe("/verificer, where it goes on to", () => {
  it.each([
    ["https://evil.example/x", "/feed?mitid=verified"],
    ["//evil.example/x", "/feed?mitid=verified"],
    ["/\\evil.example/x", "/feed?mitid=verified"],
    ["javascript:alert(1)", "/feed?mitid=verified"],
    ["/grupper/haven?tab=om", "/grupper/haven?tab=om&mitid=verified"],
  ])("?return=%s goes on to %s", async (given, href) => {
    sessionStorage.clear();
    window.history.replaceState(null, "", `/verificer?code=c&state=s&return=${encodeURIComponent(given)}`);
    result = { id_token: "tok" };
    verifyIdentity.mockResolvedValue({ verifiedAt: "2027-01-16T10:00:00Z", completed: { joins: [], createdGroups: [] } });
    renderPage();
    expect((await screen.findByRole("link", { name: "Fortsæt" })).getAttribute("href")).toBe(href);
  });

  it("does not trust a stored return either", async () => {
    sessionStorage.setItem("mitid_return", "https://evil.example/x");
    window.history.replaceState(null, "", "/verificer?code=c&state=s");
    result = { id_token: "tok" };
    verifyIdentity.mockResolvedValue({ verifiedAt: "2027-01-16T10:00:00Z", completed: null });
    renderPage();
    expect((await screen.findByRole("link", { name: "Fortsæt" })).getAttribute("href")).toBe("/feed?mitid=verified");
    sessionStorage.clear();
  });
});

/**
 * "Vis bekræftet navn": MitID for the confirmed name (`?formaal=navn`, carried
 * through the redirect in sessionStorage). The id token buys an offer of the
 * name's words for the picker, never a verification.
 */
describe("/verificer, for the confirmed name", () => {
  it("trades the id token for an offer, keeps it for the picker and goes back to the settings", async () => {
    sessionStorage.setItem("mitid_purpose", "navn");
    result = { id_token: "tok" };
    fetchNameOffer.mockResolvedValue({ token: "sealed", words: ["Anna", "Marie", "Larsen"] });
    renderPage();
    await waitFor(() => expect(goToNamePicker).toHaveBeenCalledTimes(1));
    expect(fetchNameOffer).toHaveBeenCalledWith("tok");
    expect(verifyIdentity).not.toHaveBeenCalled();
    expect(JSON.parse(sessionStorage.getItem("theta_verified_name_offer")!)).toEqual({ token: "sealed", words: ["Anna", "Marie", "Larsen"] });
    expect(sessionStorage.getItem("mitid_purpose")).toBeNull();
  });

  it("shows the server's own sentence for a refusal, and does not report it", async () => {
    sessionStorage.setItem("mitid_purpose", "navn");
    result = { id_token: "tok" };
    fetchNameOffer.mockRejectedValue(
      new ThetaError({ code: "validationFailed", message: "Det er ikke den MitID, din konto er verificeret med.", status: 422 }),
    );
    renderPage();
    expect(await screen.findByText("Det er ikke den MitID, din konto er verificeret med.")).toBeInTheDocument();
    expect(goToNamePicker).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 0));
    expect(captureMessage).not.toHaveBeenCalled();
  });

  it("leaves the ordinary flow alone: a visit without the purpose clears a stale one and verifies", async () => {
    sessionStorage.setItem("mitid_purpose", "navn");
    window.history.replaceState(null, "", "/verificer?return=%2Ffeed");
    result = null;
    const { unmount } = render(
      <QueryClientProvider client={new QueryClient()}>
        <VerificerPage />
      </QueryClientProvider>,
    );
    await screen.findByText("Viderestiller til MitID...");
    expect(sessionStorage.getItem("mitid_purpose")).toBeNull();
    unmount();

    window.history.replaceState(null, "", "/verificer?code=c&state=s");
    result = { id_token: "tok" };
    verifyIdentity.mockResolvedValue({ completed: null });
    renderPage();
    await waitFor(() => expect(verifyIdentity).toHaveBeenCalledWith("tok", false));
    expect(fetchNameOffer).not.toHaveBeenCalled();
  });
});

/**
 * "Verificér med navn" (`?navn=ja`, carried through the redirect): one MitID
 * verifies and offers the name; the picker comes straight after, and may be
 * skipped.
 */
describe("/verificer, verifying with the name", () => {
  const offer = { token: "sealed", words: ["Anna", "Marie", "Larsen"] };

  it("asks for the name with the verification, then shows the picker; skipping goes on", async () => {
    sessionStorage.setItem("mitid_with_name", "ja");
    result = { id_token: "tok" };
    verifyIdentity.mockResolvedValue({ verifiedAt: "2027-01-16T10:00:00Z", completed: null, nameOffer: offer });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Spring over" }));
    expect(verifyIdentity).toHaveBeenCalledWith("tok", true);
    expect(await screen.findByRole("link", { name: "Fortsæt" })).toBeDefined();
    expect(pickName).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("mitid_with_name")).toBeNull();
  });

  it("saves the picked words with the sealed token, then goes on", async () => {
    sessionStorage.setItem("mitid_with_name", "ja");
    result = { id_token: "tok" };
    verifyIdentity.mockResolvedValue({ verifiedAt: "2027-01-16T10:00:00Z", completed: null, nameOffer: offer });
    pickName.mockImplementation((_body: unknown, opts: { onSuccess: () => void }) => opts.onSuccess());
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Gem" }));
    expect(pickName.mock.calls[0]![0]).toEqual({ token: "sealed", keep: [0, 1, 2] });
    expect(await screen.findByRole("link", { name: "Fortsæt" })).toBeDefined();
  });

  it("says so when MitID gave no name, and the verification stands", async () => {
    sessionStorage.setItem("mitid_with_name", "ja");
    result = { id_token: "tok" };
    verifyIdentity.mockResolvedValue({ verifiedAt: "2027-01-16T10:00:00Z", completed: null, nameOffer: null });
    renderPage();
    expect(await screen.findByText(/vi kunne ikke hente dit navn fra MitID/)).toBeDefined();
    expect(screen.getByRole("link", { name: "Fortsæt" })).toBeDefined();
  });

  it("without the choice, asks for no name", async () => {
    result = { id_token: "tok" };
    verifyIdentity.mockResolvedValue({ verifiedAt: "2027-01-16T10:00:00Z", completed: null, nameOffer: null });
    renderPage();
    await screen.findByRole("link", { name: "Fortsæt" });
    expect(verifyIdentity).toHaveBeenCalledWith("tok", false);
    expect(screen.queryByText(/vi kunne ikke hente dit navn/)).toBeNull();
  });
});
