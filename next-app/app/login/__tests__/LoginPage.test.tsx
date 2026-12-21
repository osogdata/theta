import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThetaError } from "@theta/api-client";
import { LocaleProvider } from "@/lib/i18n/client";

/**
 * /login as drawn in Figma (Login, Check email, 2026-11-27). Start: the
 * address and the password, both in sight; "Log ind" (what Enter does) signs
 * in with the password; "Jeg har glemt min adgangskode" opens a dialog whose
 * "Få tilsendt engangskode" mails a code instead (2026-12-18). Sent:
 * the code in six boxes, "Fortsæt", "Send igen". `?redirect=` is followed
 * after every way in.
 */

const routerReplace = vi.fn();
let params = new URLSearchParams();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: routerReplace }),
  useSearchParams: () => params,
}));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));

const login = vi.fn();
const requestLoginCode = vi.fn();
const redeemLoginCode = vi.fn();
const passkeySignInOptions = vi.fn();
const signInWithPasskey = vi.fn();
vi.mock("@/lib/api/session", () => ({
  passkeySignInOptions: (...a: unknown[]) => passkeySignInOptions(...a),
  signInWithPasskey: (...a: unknown[]) => signInWithPasskey(...a),
  login: (...a: unknown[]) => login(...a),
  requestLoginCode: (...a: unknown[]) => requestLoginCode(...a),
  redeemLoginCode: (...a: unknown[]) => redeemLoginCode(...a),
}));

const fetchConnectingApp = vi.fn();
vi.mock("@/lib/api/connect", () => ({
  fetchConnectingApp: (...a: unknown[]) => fetchConnectingApp(...a),
}));

import LoginPage from "../page";
import { FAKE_ASSERTION, installFakePasskeys, REQUEST_OPTIONS } from "@/lib/__tests__/fakePasskeys";

function renderPage(client = new QueryClient()) {
  return render(
    <LocaleProvider locale="da" enabled>
      <QueryClientProvider client={client}>
        <LoginPage />
      </QueryClientProvider>
    </LocaleProvider>,
  );
}

const problem = (code: string, status: number) => new ThetaError({ status, code: code as never, message: code });
const typeEmail = (value: string) => fireEvent.change(screen.getByLabelText("E-mail"), { target: { value } });
const typePassword = (value: string) => fireEvent.change(screen.getByLabelText("Adgangskode"), { target: { value } });
/** The form's own buttons: a phone's "Log ind" over the pitch has the same name. */
const inForm = () => within(screen.getByLabelText("E-mail").closest("form")!);
const signIn = () => fireEvent.click(inForm().getByRole("button", { name: "Log ind" }));
/** "Jeg har glemt min adgangskode", then the dialog's "Få tilsendt engangskode". */
const askForCode = () => {
  fireEvent.click(screen.getByRole("button", { name: "Jeg har glemt min adgangskode" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /Få tilsendt engangskode/ }));
};

beforeEach(() => {
  // Passkeys are off on the site (v1); these tests switch them on (lib/webauthn.ts).
  vi.stubEnv("NEXT_PUBLIC_THETA_PASSKEYS", "1");
  routerReplace.mockReset();
  login.mockReset().mockResolvedValue({ id: 1 });
  requestLoginCode.mockReset().mockResolvedValue(undefined);
  redeemLoginCode.mockReset().mockResolvedValue({ id: 1 });
  passkeySignInOptions.mockReset().mockResolvedValue(REQUEST_OPTIONS);
  signInWithPasskey.mockReset().mockResolvedValue({ id: 1 });
  params = new URLSearchParams();
  fetchConnectingApp.mockReset();
  sessionStorage.clear();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/login — start", () => {
  it("keeps the address typed when the page is left for the privacy policy and come back to, never the password (OSO-1923)", async () => {
    const first = renderPage();
    typeEmail("ada@example.dk");
    typePassword("hemmelig-kode");
    first.unmount();
    renderPage();
    await waitFor(() => expect(screen.getByLabelText("E-mail")).toHaveValue("ada@example.dk"));
    expect(screen.getByLabelText("Adgangskode")).toHaveValue("");
    expect(JSON.stringify(sessionStorage)).not.toContain("hemmelig");
  });

  it("shows the pitch, and the address and the password with the browser's hints", () => {
    renderPage();
    expect(screen.getByRole("heading", { name: "Log ind på Theta" })).toBeInTheDocument();
    expect(screen.getAllByText(/Et demokratisk ejet,/).length).toBeGreaterThan(0);
    // `webauthn`: a passkey for Theta is offered in the same autofill (OSO-2225, D3).
    expect(screen.getByLabelText("E-mail")).toHaveAttribute("autocomplete", "username webauthn");
    expect(screen.getByLabelText("Adgangskode")).toHaveAttribute("autocomplete", "current-password");
    // The one-time code is not on the form: it is one of the forgotten password's two choices.
    expect(screen.queryByRole("button", { name: "Få tilsendt engangskode" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Jeg har glemt min adgangskode" }));
    const dialog = within(screen.getByRole("dialog", { name: "Jeg har glemt min adgangskode" }));
    expect(dialog.getByRole("link", { name: /Nulstil adgangskode/ })).toHaveAttribute("href", "/login/forgot-password");
    expect(dialog.getByRole("button", { name: /Få tilsendt engangskode/ })).toBeInTheDocument();
    for (const link of screen.getAllByRole("link", { name: "Ny på Theta? Opret konto" })) {
      expect(link).toHaveAttribute("href", "/login/opret-konto");
    }
  });

  it("Opret konto carries ?redirect along, a safe one only, and an invitation's own sign-up stays its own (R4)", () => {
    params = new URLSearchParams("redirect=/profil/5");
    const { unmount } = renderPage();
    for (const link of screen.getAllByRole("link", { name: "Ny på Theta? Opret konto" })) {
      expect(link).toHaveAttribute("href", "/login/opret-konto?redirect=%2Fprofil%2F5");
    }
    unmount();
    params = new URLSearchParams("redirect=https://evil.example/x");
    const second = renderPage();
    for (const link of screen.getAllByRole("link", { name: "Ny på Theta? Opret konto" })) {
      expect(link).toHaveAttribute("href", "/login/opret-konto");
    }
    second.unmount();
    params = new URLSearchParams("redirect=/invitationer/personlig/t0ken");
    renderPage();
    for (const link of screen.getAllByRole("link", { name: "Ny på Theta? Opret konto" })) {
      expect(link).toHaveAttribute("href", "/login/opret-konto?personlig=t0ken");
    }
  });

  it("Enter signs in with the password and follows ?redirect", async () => {
    params = new URLSearchParams("redirect=/grupper/haven");
    renderPage();
    typeEmail(" ada@example.test ");
    typePassword("hemmelig-kode");
    fireEvent.submit(screen.getByLabelText("Adgangskode").closest("form")!);
    await waitFor(() => expect(login).toHaveBeenCalledWith("ada@example.test", "hemmelig-kode"));
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/grupper/haven"));
  });

  /** OSO-785: the page a login returns to was read as nobody; it must ask again. */
  it("forgets what was read signed out, so the page it returns to asks again", async () => {
    const client = new QueryClient();
    client.setQueryData(["v1", "event", 8], { can: { rsvp: false } });
    params = new URLSearchParams("redirect=/begivenheder/8/tilmeld");
    renderPage(client);
    typeEmail("ada@example.test");
    typePassword("hemmelig-kode");
    signIn();
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/begivenheder/8/tilmeld"));
    expect(client.getQueryData(["v1", "event", 8])).toBeUndefined();
  });

  /** OSO-1166: a reload of /login itself lost the way on; the person stayed here, signed in. */
  it("loads the next page anew in the account's language when it differs from the page's", async () => {
    const replace = vi.fn();
    const location = window.location;
    Object.defineProperty(window, "location", { configurable: true, value: { ...location, replace } });
    document.cookie = "theta_locale=da; path=/";
    login.mockResolvedValue({ id: 1, locale: "en" });
    params = new URLSearchParams("redirect=/grupper/haven");
    try {
      renderPage();
      typeEmail("ada@example.test");
      typePassword("hemmelig-kode");
      signIn();
      // Replace, not assign: Back must not return to the login form, signed in.
      await waitFor(() => expect(replace).toHaveBeenCalledWith("/grupper/haven"));
      expect(routerReplace).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, "location", { configurable: true, value: location });
    }
  });

  it("routes on in the same page when the account speaks the page's language", async () => {
    login.mockResolvedValue({ id: 1, locale: "da" });
    renderPage();
    typeEmail("ada@example.test");
    typePassword("hemmelig-kode");
    signIn();
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/feed"));
  });

  /** The designer, 2026-11-27: iPhone AutoFill signed in by itself with the old form. */
  it("a saved login the person picks signs in by itself once it is filled in", async () => {
    renderPage();
    // The person taps the field and picks the saved login: a fill, not typing (no input type).
    fireEvent.pointerDown(screen.getByLabelText("E-mail"));
    typeEmail("ada@example.test");
    typePassword("hemmelig-kode");
    await waitFor(() => expect(login).toHaveBeenCalledWith("ada@example.test", "hemmelig-kode"));
    expect(login).toHaveBeenCalledTimes(1);
  });

  it("a password the person types waits for Log ind (typing presses keys; iPhone's fill does not)", async () => {
    renderPage();
    fireEvent.pointerDown(screen.getByLabelText("E-mail"));
    typeEmail("ada@example.test");
    fireEvent.keyDown(screen.getByLabelText("Adgangskode"), { key: "h" });
    typePassword("hemmelig-kode");
    await new Promise((r) => setTimeout(r, 300));
    expect(login).not.toHaveBeenCalled();
  });

  it("a login the browser fills in as the page loads waits for the person", async () => {
    renderPage();
    typeEmail("ada@example.test");
    typePassword("hemmelig-kode");
    await new Promise((r) => setTimeout(r, 300));
    expect(login).not.toHaveBeenCalled();
  });

  it("a refused password says one thing, whatever was wrong", async () => {
    login.mockRejectedValue(problem("invalidCredentials", 401));
    renderPage();
    typeEmail("ada@example.test");
    typePassword("forkert");
    signIn();
    expect(await screen.findByRole("alert")).toHaveTextContent("Login fejlede. Tjek e-mailadresse og adgangskode.");
    expect(routerReplace).not.toHaveBeenCalled();
  });

  it("asks for the code without a password, and says where it went", async () => {
    params = new URLSearchParams("redirect=/grupper/haven");
    renderPage();
    typeEmail("ada@example.test");
    askForCode();
    await waitFor(() => expect(requestLoginCode).toHaveBeenCalledWith("ada@example.test"));
    expect(await screen.findByRole("heading", { name: "Tjek din mail" })).toHaveFocus();
    expect(screen.getByText("ada@example.test")).toBeInTheDocument();
    expect(screen.getByText(/med en seks-cifret kode/)).toBeInTheDocument();
    expect(login).not.toHaveBeenCalled();
  });

  it("without an address, asks for it on a step of its own, then sends the code", async () => {
    params = new URLSearchParams("redirect=/grupper/haven");
    renderPage();
    askForCode();
    expect(requestLoginCode).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Få tilsendt engangskode" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Adgangskode")).not.toBeInTheDocument();
    typeEmail("ada@example.test");
    fireEvent.click(screen.getByRole("button", { name: "Send engangskode" }));
    await waitFor(() => expect(requestLoginCode).toHaveBeenCalledWith("ada@example.test"));
    expect(await screen.findByRole("heading", { name: "Tjek din mail" })).toBeInTheDocument();
  });

  it("names a rate limit on the request", async () => {
    requestLoginCode.mockRejectedValue(problem("rateLimited", 429));
    renderPage();
    typeEmail("ada@example.test");
    askForCode();
    expect(await screen.findByRole("alert")).toHaveTextContent("For mange forsøg");
    expect(screen.queryByRole("heading", { name: "Tjek din mail" })).not.toBeInTheDocument();
  });
});

describe("/login — sent", () => {
  async function toSent() {
    renderPage();
    typeEmail("ada@example.test");
    askForCode();
    await screen.findByRole("heading", { name: "Tjek din mail" });
  }

  it("takes the six digits in one field, a pasted space dropped, and follows ?redirect", async () => {
    params = new URLSearchParams("redirect=/grupper/haven");
    await toSent();
    const code = screen.getByLabelText("Indtast kode");
    expect(code).toHaveAttribute("autocomplete", "one-time-code");
    expect(code).toHaveAttribute("inputmode", "numeric");
    fireEvent.change(code, { target: { value: "123 4567" } });
    expect(code).toHaveValue("123456");
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
    await waitFor(() => expect(redeemLoginCode).toHaveBeenCalledWith("ada@example.test", "123456"));
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/grupper/haven"));
  });

  it("says one thing for every refused code", async () => {
    redeemLoginCode.mockRejectedValue(problem("invalidCredentials", 401));
    await toSent();
    fireEvent.change(screen.getByLabelText("Indtast kode"), { target: { value: "000000" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Koden er forkert eller udløbet");
  });

  it("sends again to the same address, and says so", async () => {
    await toSent();
    fireEvent.click(screen.getByRole("button", { name: "Send igen" }));
    await waitFor(() => expect(requestLoginCode).toHaveBeenCalledTimes(2));
    expect(requestLoginCode).toHaveBeenLastCalledWith("ada@example.test");
    expect(await screen.findByText("Vi har sendt en ny mail.")).toBeInTheDocument();
  });

  it("Back and on to the same address shows the code already mailed; a new address mails a new one", async () => {
    await toSent();
    act(() => window.dispatchEvent(new PopStateEvent("popstate", { state: null })));
    expect(await screen.findByRole("heading", { name: "Log ind på Theta" })).toBeInTheDocument();
    askForCode();
    expect(await screen.findByRole("heading", { name: "Tjek din mail" })).toBeInTheDocument();
    expect(requestLoginCode).toHaveBeenCalledTimes(1);
    act(() => window.dispatchEvent(new PopStateEvent("popstate", { state: null })));
    await screen.findByRole("heading", { name: "Log ind på Theta" });
    typeEmail("bo@example.test");
    askForCode();
    await waitFor(() => expect(requestLoginCode).toHaveBeenCalledTimes(2));
    expect(requestLoginCode).toHaveBeenLastCalledWith("bo@example.test");
  });

  it("after a refused code, Back and on mails a new one with empty boxes", async () => {
    redeemLoginCode.mockRejectedValue(problem("invalidCredentials", 401));
    await toSent();
    fireEvent.change(screen.getByLabelText("Indtast kode"), { target: { value: "000000" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
    await screen.findByRole("alert");
    act(() => window.dispatchEvent(new PopStateEvent("popstate", { state: null })));
    await screen.findByRole("heading", { name: "Log ind på Theta" });
    askForCode();
    await waitFor(() => expect(requestLoginCode).toHaveBeenCalledTimes(2));
    expect(await screen.findByLabelText("Indtast kode")).toHaveValue("");
  });

  it("keeps Fortsæt's word while Send igen mails (not Logger ind)", async () => {
    await toSent();
    let done!: () => void;
    requestLoginCode.mockReturnValueOnce(new Promise<void>((r) => (done = r)));
    fireEvent.click(screen.getByRole("button", { name: "Send igen" }));
    expect(screen.getByRole("button", { name: "Fortsæt" })).toBeDisabled();
    expect(screen.queryByText(/Logger ind/)).not.toBeInTheDocument();
    await act(async () => done());
  });

  it("the round back button steps back through history to the form", async () => {
    const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
    try {
      await toSent();
      fireEvent.click(screen.getAllByRole("button", { name: "Tilbage" })[0]);
      expect(back).toHaveBeenCalled();
    } finally {
      back.mockRestore();
    }
  });
});

describe("/login — on the way to an app", () => {
  it("says which app the reader is signing in to, and why with Theta", async () => {
    fetchConnectingApp.mockResolvedValue({ app: { name: "Vores DN", description: null, logoUrl: null } });
    params = new URLSearchParams("redirect=/forbind/abc123");
    renderPage();
    expect(await screen.findByText("Vores DN")).toBeInTheDocument();
    expect(fetchConnectingApp).toHaveBeenCalledWith("abc123");
    expect(screen.getByText("Du er på vej til")).toBeInTheDocument();
    expect(screen.getByText(/Vores DN bruger din Theta-konto til at logge dig ind/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Log ind med Theta" })).toBeInTheDocument();
    expect(screen.queryByText("Log ind på Theta")).not.toBeInTheDocument();
  });

  it("stays the plain login when the sign-in request has expired", async () => {
    fetchConnectingApp.mockRejectedValue(new Error("404"));
    params = new URLSearchParams("redirect=/forbind/gone");
    renderPage();
    await waitFor(() => expect(fetchConnectingApp).toHaveBeenCalled());
    expect(screen.getByRole("heading", { name: "Log ind på Theta" })).toBeInTheDocument();
    expect(screen.queryByText("Du er på vej til")).not.toBeInTheDocument();
  });

  it("asks nothing when the login is not on the way to an app", () => {
    params = new URLSearchParams("redirect=/feed");
    renderPage();
    expect(fetchConnectingApp).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Log ind på Theta" })).toBeInTheDocument();
  });
});

describe("/login — a passkey from the address field's autofill (OSO-2225, D3)", () => {
  it("asks the browser for one quietly, and signs in with the one picked", async () => {
    const browser = installFakePasskeys({ autofill: true });
    params = new URLSearchParams("redirect=/grupper/haven");
    renderPage();
    await waitFor(() => expect(signInWithPasskey).toHaveBeenCalledWith(FAKE_ASSERTION));
    expect((browser.get.mock.calls[0][0] as CredentialRequestOptions).mediation).toBe("conditional");
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/grupper/haven"));
    expect(login).not.toHaveBeenCalled();
    browser.remove();
  });

  it("says a passkey that did not work, and the password still signs in", async () => {
    const browser = installFakePasskeys({ autofill: true });
    signInWithPasskey.mockRejectedValue(problem("invalidCredentials", 401));
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent("Adgangsnøglen virkede ikke.");
    // A 401 is also the answer for a passkey the server knows: the browser is told nothing.
    expect(browser.signalUnknownCredential).not.toHaveBeenCalled();
    typeEmail("ada@example.dk");
    typePassword("hemmelig-kode");
    signIn();
    await waitFor(() => expect(login).toHaveBeenCalledWith("ada@example.dk", "hemmelig-kode"));
    browser.remove();
  });

  it("drops the waiting request when the step changes: no error, and no new one", async () => {
    const browser = installFakePasskeys({ autofill: true, conditional: "wait" });
    renderPage();
    await waitFor(() => expect(browser.get).toHaveBeenCalledTimes(1));
    const { signal } = browser.get.mock.calls[0][0] as CredentialRequestOptions;
    typeEmail("ada@example.dk");
    askForCode();
    await screen.findByText("Tjek din mail");
    expect(signal!.aborted).toBe(true);
    await act(async () => {});
    expect(screen.queryByRole("alert")).toBeNull();
    expect(passkeySignInOptions).toHaveBeenCalledTimes(1);
    expect(signInWithPasskey).not.toHaveBeenCalled();
    browser.remove();
  });

  it("drops the waiting request when the page goes", async () => {
    const browser = installFakePasskeys({ autofill: true, conditional: "wait" });
    const { unmount } = renderPage();
    await waitFor(() => expect(browser.get).toHaveBeenCalledTimes(1));
    const { signal } = browser.get.mock.calls[0][0] as CredentialRequestOptions;
    unmount();
    expect(signal!.aborted).toBe(true);
    await act(async () => {});
    expect(passkeySignInOptions).toHaveBeenCalledTimes(1);
    browser.remove();
  });

  it("stops asking after three rounds a browser refuses at once, and says nothing", async () => {
    const browser = installFakePasskeys({ autofill: true, conditional: "refuse" });
    renderPage();
    await waitFor(() => expect(passkeySignInOptions).toHaveBeenCalledTimes(3));
    await act(async () => {});
    await act(async () => {});
    expect(passkeySignInOptions).toHaveBeenCalledTimes(3);
    expect(browser.get).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole("alert")).toBeNull();
    browser.remove();
  });

  it("asks for nothing where the browser cannot offer passkeys in a field", async () => {
    const browser = installFakePasskeys({ autofill: false });
    renderPage();
    await act(async () => {});
    expect(passkeySignInOptions).not.toHaveBeenCalled();
    browser.remove();
  });
});
