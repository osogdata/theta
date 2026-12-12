import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ThetaError } from "@theta/api-client";
import { markMitidReset, mitidResetUnderWay, noteTwoStepRequired } from "@/lib/twoStep";

/**
 * OSO-2225 phase B, spec D7.2: MitID instead of a lost factor. The two-step
 * screen sends the reader to `/verificer?formaal=nulstil-totrin`, the redirect
 * URI registered at Idura; back from MitID, the id token resets two-step
 * rather than verifying the account.
 */

vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn() }));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));

let result: unknown = null;
const loginWithRedirect = vi.fn();
vi.mock("@criipto/verify-react", () => ({
  CriiptoVerifyProvider: ({ children }: { children: ReactNode }) => children,
  useCriiptoVerify: () => ({ result, loginWithRedirect }),
}));

const verifyIdentity = vi.fn();
vi.mock("@/lib/api/session", () => ({
  verifyIdentity: (t: string) => verifyIdentity(t),
  takeOverIdentityVerification: vi.fn(),
}));
const resetTwoStepWithMitid = vi.fn();
const fetchTwoStep = vi.fn();
const mitidResetNonce = vi.fn();
vi.mock("@/lib/api/twoStep", () => ({
  mitidResetNonce: () => mitidResetNonce(),
  resetTwoStepWithMitid: (t: string) => resetTwoStepWithMitid(t),
  fetchTwoStep: () => fetchTwoStep(),
}));

import VerificerPage from "../page";

function renderPage() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <VerificerPage />
    </QueryClientProvider>,
  );
}

/** Out to MitID from the two-step screen, and back with `?code=`. */
async function backFromMitid() {
  window.history.replaceState(null, "", "/verificer?formaal=nulstil-totrin&return=%2Fgrupper%2Fhaven");
  result = null;
  renderPage();
  await waitFor(() => expect(loginWithRedirect).toHaveBeenCalled());
  document.body.innerHTML = "";
  window.history.replaceState(null, "", "/verificer?code=c&state=s");
  result = { id_token: "t" };
  renderPage();
}

beforeEach(() => {
  verifyIdentity.mockReset();
  resetTwoStepWithMitid.mockReset();
  fetchTwoStep.mockReset().mockResolvedValue({ enabled: true });
  loginWithRedirect.mockReset();
  mitidResetNonce.mockReset().mockResolvedValue("n-1");
  sessionStorage.clear();
});

describe("/verificer for a two-step reset", () => {
  it("asks for the session's nonce and hands it to the MitID login", async () => {
    window.history.replaceState(null, "", "/verificer?formaal=nulstil-totrin&return=%2Fgrupper%2Fhaven");
    result = null;
    renderPage();
    await waitFor(() =>
      expect(loginWithRedirect).toHaveBeenCalledWith({ acrValues: "urn:grn:authn:dk:mitid:substantial", nonce: "n-1" }),
    );
  });

  it("goes no further than contact us when the account has no MitID to reset with", async () => {
    mitidResetNonce.mockRejectedValue(new ThetaError({ code: "conflict", message: "x", status: 409 }));
    window.history.replaceState(null, "", "/verificer?formaal=nulstil-totrin&return=%2Fgrupper%2Fhaven");
    result = null;
    renderPage();
    expect(await screen.findByRole("link", { name: "Kontakt os" })).toBeInTheDocument();
    expect(loginWithRedirect).not.toHaveBeenCalled();
  });

  it("resets with the id token instead of verifying, and offers to set it up again", async () => {
    resetTwoStepWithMitid.mockResolvedValue({ enabled: false });
    await backFromMitid();
    expect(await screen.findByRole("heading", { name: "Totrinsbekræftelse er nulstillet" })).toBeInTheDocument();
    expect(resetTwoStepWithMitid).toHaveBeenCalledWith("t");
    expect(verifyIdentity).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Sæt det op igen" })).toHaveAttribute("href", "/indstillinger/totrinsbekraeftelse/opsaet?redirect=%2Fgrupper%2Fhaven");
    expect(screen.getByRole("link", { name: "Senere" })).toHaveAttribute("href", "/grupper/haven");
    await waitFor(() => expect(mitidResetUnderWay()).toBe(false));
  });

  it("says the server's sentence for another MitID, and leads back to the two-step screen", async () => {
    const sentence = "Det er ikke den MitID, din konto er verificeret med. Intet er ændret.";
    resetTwoStepWithMitid.mockRejectedValue(new ThetaError({ code: "validationFailed", message: sentence, status: 422 }));
    await backFromMitid();
    expect(await screen.findByRole("alert")).toHaveTextContent(sentence);
    expect(screen.getByRole("link", { name: "Tilbage til totrinsbekræftelse" })).toHaveAttribute(
      "href",
      "/login/totrin?redirect=%2Fgrupper%2Fhaven",
    );
  });

  it("says two-step is off already when there was nothing left to reset, and goes on signed in", async () => {
    resetTwoStepWithMitid.mockRejectedValue(new ThetaError({ code: "conflict", message: "x", status: 409 }));
    fetchTwoStep.mockResolvedValue({ enabled: false });
    await backFromMitid();
    expect(await screen.findByRole("heading", { name: "Totrinsbekræftelse er slået fra" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Senere" })).toHaveAttribute("href", "/grupper/haven");
    expect(screen.queryByRole("link", { name: "Kontakt os" })).toBeNull();
  });

  it("says a cancelled MitID failed, and keeps the page from being sent away by its refused reads", async () => {
    window.history.replaceState(null, "", "/verificer?formaal=nulstil-totrin&return=%2Fgrupper%2Fhaven");
    result = null;
    renderPage();
    document.body.innerHTML = "";
    window.history.replaceState(null, "", "/verificer?error=access_denied&state=s");
    result = { error: "access_denied", error_description: "user_aborted" };
    renderPage();
    expect(await screen.findByRole("heading", { name: "Totrinsbekræftelse blev ikke nulstillet" })).toBeInTheDocument();
    expect(resetTwoStepWithMitid).not.toHaveBeenCalled();
    expect(mitidResetUnderWay()).toBe(true);
  });

  it("sends an account MitID cannot reset to contact us", async () => {
    resetTwoStepWithMitid.mockRejectedValue(new ThetaError({ code: "conflict", message: "x", status: 409 }));
    await backFromMitid();
    expect(await screen.findByRole("alert")).toHaveTextContent("Din konto kan ikke nulstilles med MitID.");
    expect(screen.getByRole("link", { name: "Kontakt os" })).toHaveAttribute("href", "mailto:support@theta.dk");
  });

  it("is a verification again on a visit that does not say it is a reset", async () => {
    markMitidReset(true);
    window.history.replaceState(null, "", "/verificer?return=%2Ffeed");
    result = null;
    renderPage();
    await waitFor(() => expect(mitidResetUnderWay()).toBe(false));
  });

  it("is not sent back to the two-step screen by the page's refused reads meanwhile", () => {
    const original = window.location;
    const replace = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { pathname: "/verificer", search: "?code=c", origin: original.origin, replace, assign: replace },
    });
    markMitidReset(true);
    noteTwoStepRequired("/api/v1/me");
    expect(replace).not.toHaveBeenCalled();
    // Nor with MitID's answer in the URL (a refetch on focus while a failed reset is shown).
    markMitidReset(false);
    noteTwoStepRequired("/api/v1/me");
    expect(replace).not.toHaveBeenCalled();
    // Without either, the same refusal goes to the two-step screen.
    Object.assign(window.location, { search: "" });
    noteTwoStepRequired("/api/v1/me");
    expect(replace).toHaveBeenCalledWith("/login/totrin?redirect=%2Fverificer");
    Object.defineProperty(window, "location", { configurable: true, value: original });
  });
});
