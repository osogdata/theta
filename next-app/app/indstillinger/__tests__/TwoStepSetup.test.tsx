// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import TwoStepSetupPage from "../totrinsbekraeftelse/opsaet/page";
import { CREATION_OPTIONS, FAKE_REGISTRATION, installFakePasskeys } from "@/lib/__tests__/fakePasskeys";

vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
const me = vi.hoisted(() => ({ email: "a@example.org", hasPassword: true }));
vi.mock("@/lib/hooks/useCurrentUser", () => ({ useMe: () => ({ data: me }) }));
const nav = vi.hoisted(() => ({ replace: vi.fn(), params: new URLSearchParams() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: nav.replace }),
  useSearchParams: () => nav.params,
  usePathname: () => "/indstillinger/totrinsbekraeftelse/opsaet",
}));

/** The setup redo (2026-12-10): turning two-step on, one step per screen. */
const meta = { requestId: "req_test" };
const off = {
  enabled: false,
  pending: false,
  methods: { totp: false, passkey: false, recoveryCode: false, mitid: false },
  factors: [] as unknown[],
  recoveryCodesLeft: 0,
  verifiedAt: null,
  mayEnrol: true,
  live: true,
  setupProofRequired: false,
};
const passkey = { id: 2, kind: "passkey", name: "Mac", createdAt: "2026-12-10T10:00:00Z", lastUsedAt: null };
const app = { id: 1, kind: "totp", name: "Godkendelsesapp", createdAt: "2026-12-10T10:00:00Z", lastUsedAt: null };
const codes = Array.from({ length: 10 }, (_, i) => `code${i}-abcde`);
const SECRET = { secret: "JBSWY3DPEHPK3PXP", otpauthUri: "otpauth://totp/Theta:a@example.org?secret=JBSWY3DPEHPK3PXP", enrolment: "e1" };

let state = { ...off };
let sent: { path: string; body: unknown }[] = [];
const sentTo = (path: string) => sent.filter((s) => s.path === path).map((s) => s.body);
const record = async (request: Request) => {
  const text = await request.text();
  sent.push({ path: new URL(request.url).pathname.replace("/api/v1", ""), body: text ? JSON.parse(text) : null });
};

const server = setupServer(
  http.get("/api/v1/me/two-step", () => HttpResponse.json({ data: state, meta })),
  http.post("/api/v1/me/account-code", async ({ request }) => {
    await record(request);
    return new HttpResponse(null, { status: 204 });
  }),
  http.post("/api/v1/me/two-step/totp", async ({ request }) => {
    await record(request);
    return HttpResponse.json({ data: SECRET, meta }, { status: 201 });
  }),
  http.post("/api/v1/me/two-step/totp/confirm", async ({ request }) => {
    await record(request);
    if (!state.enabled) state = { ...state }; // waiting for "Slå til": not listed yet
    return HttpResponse.json({ data: { factor: app, recoveryCodes: state.enabled ? null : codes }, meta }, { status: 201 });
  }),
  http.post("/api/v1/me/two-step/passkeys/options", async ({ request }) => {
    await record(request);
    return HttpResponse.json({ data: CREATION_OPTIONS, meta }, { status: 201 });
  }),
  http.post("/api/v1/me/two-step/passkeys", async ({ request }) => {
    await record(request);
    const first = !state.enabled;
    if (!first) state = { ...state, factors: [...state.factors, passkey] };
    return HttpResponse.json({ data: { factor: passkey, recoveryCodes: first ? codes : null }, meta }, { status: 201 });
  }),
  http.post("/api/v1/me/two-step/activate", async ({ request }) => {
    await record(request);
    state = { ...state, enabled: true, factors: [passkey], recoveryCodesLeft: 10 };
    return HttpResponse.json({ data: state, meta });
  }),
);
beforeAll(() => server.listen());
afterEach(() => {
  vi.unstubAllEnvs();
  server.resetHandlers();
  state = { ...off };
  sent = [];
  me.hasPassword = true;
  nav.replace.mockClear();
  nav.params = new URLSearchParams();
  Reflect.deleteProperty(navigator, "userAgent");
  // A failed test's fake passkeys must not reach the next one.
  Reflect.deleteProperty(window, "PublicKeyCredential");
  Reflect.deleteProperty(navigator, "credentials");
  // jsdom keeps one history for the file: the next test opens on a fresh entry, not one a wizard left at Trin 2.
  window.history.replaceState(null, "");
});
afterAll(() => server.close());

function wrap(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function pretendToBe(userAgent: string) {
  Object.defineProperty(navigator, "userAgent", { configurable: true, value: userAgent });
}

beforeEach(() => {
  // Passkeys are off on the site (v1); these tests switch them on (lib/webauthn.ts).
  vi.stubEnv("NEXT_PUBLIC_THETA_PASSKEYS", "1");
});

describe("turning two-step on", () => {
  it("offers no passkey while passkeys are off (v1), even on a device that could make one", async () => {
    vi.stubEnv("NEXT_PUBLIC_THETA_PASSKEYS", "");
    const browser = installFakePasskeys();
    render(wrap(<TwoStepSetupPage />));
    expect(await screen.findByRole("heading", { name: "Få koder fra en app på din telefon" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /adgangsnøgle/i })).toBeNull();
    expect(sentTo("/me/two-step/passkeys/options")).toEqual([]);
    browser.remove();
  });

  it("suggests a passkey where the device can make one, and is on only after the codes are saved and Slå til is pressed", async () => {
    const browser = installFakePasskeys();
    nav.params = new URLSearchParams("redirect=/feed");
    render(wrap(<TwoStepSetupPage />));
    expect(await screen.findByRole("heading", { name: "Brug en adgangsnøgle som dit andet trin" })).toBeInTheDocument();
    expect(screen.getByText("Trin 1 af 2")).toBeInTheDocument();
    // Signed in just now: no proof, and the options are asked for before the press.
    const press = screen.getByRole("button", { name: "Brug adgangsnøgle" });
    expect(press).toHaveAccessibleDescription("Fingeraftryk, ansigt eller skærmlås");
    await waitFor(() => expect(sentTo("/me/two-step/passkeys/options")).toEqual([{}]));
    await waitFor(() => expect(press).toBeEnabled());
    fireEvent.click(press);
    // Safari: the prompt starts in the press itself.
    expect(browser.create).toHaveBeenCalledTimes(1);

    expect(await screen.findByRole("heading", { name: "Gem dine reservekoder" })).toBeInTheDocument();
    expect(screen.getByText("Trin 2 af 2")).toBeInTheDocument();
    expect(sentTo("/me/two-step/passkeys")).toEqual([{ credential: FAKE_REGISTRATION, name: "Adgangsnøgle" }]);
    expect(within(screen.getByRole("list", { name: "Dine reservekoder" })).getAllByRole("listitem")).toHaveLength(10);
    const turnOn = screen.getByRole("button", { name: "Slå totrinsbekræftelse til" });
    expect(turnOn).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Jeg har gemt koderne et sikkert sted"));
    fireEvent.click(turnOn);
    fireEvent.click(turnOn);

    expect(await screen.findByRole("heading", { name: "Totrinsbekræftelse er slået til" })).toBeInTheDocument();
    expect(sentTo("/me/two-step/activate")).toHaveLength(1);
    expect(await screen.findByText("Adgangsnøgle: Mac")).toBeInTheDocument();
    expect(screen.getByText("10 reservekoder")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Tilføj en metode mere (anbefalet)" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Færdig" }));
    expect(nav.replace).toHaveBeenCalledWith("/feed");
    browser.remove();
  });

  it("goes straight to the app on a computer that cannot make a passkey: the QR code, the key folded away, six digits sent by themselves", async () => {
    render(wrap(<TwoStepSetupPage />));
    expect(await screen.findByRole("heading", { name: "Få koder fra en app på din telefon" })).toBeInTheDocument();
    expect(await screen.findByRole("img", { name: "QR-kode til godkendelsesappen" })).toBeInTheDocument();
    expect(screen.getByText("Kan du ikke scanne?")).toBeInTheDocument();
    expect(screen.getByText("JBSW Y3DP EHPK 3PXP")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /adgangsnøgle/ })).toBeNull();
    fireEvent.change(screen.getByLabelText("Kode fra appen"), { target: { value: "123456" } });
    expect(await screen.findByRole("heading", { name: "Gem dine reservekoder" })).toBeInTheDocument();
    expect(sentTo("/me/two-step/totp/confirm")).toEqual([{ enrolment: "e1", code: "123456" }]);
    expect(sentTo("/me/two-step/activate")).toEqual([]);
  });

  it("says a wrong app code once, under the boxes", async () => {
    const wrong = "Koden passer ikke. Prøv igen.";
    server.use(
      http.post("/api/v1/me/two-step/totp/confirm", () =>
        HttpResponse.json(
          { error: { code: "validationFailed", message: wrong, fields: [{ path: "code", message: wrong }] }, meta },
          { status: 422 },
        ),
      ),
    );
    render(wrap(<TwoStepSetupPage />));
    fireEvent.change(await screen.findByLabelText("Kode fra appen"), { target: { value: "000000" } });
    expect(await screen.findByText(wrong)).toBeInTheDocument();
    expect(screen.getAllByText(wrong)).toHaveLength(1);
  });

  it("opens the iPhone's own Adgangskoder on a phone, and shows the key for another app", async () => {
    pretendToBe("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1");
    render(wrap(<TwoStepSetupPage />));
    expect(await screen.findByRole("heading", { name: "Få koder fra en app" })).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "Åbn i Adgangskoder" })).toHaveAttribute("href", SECRET.otpauthUri);
    expect(screen.queryByRole("img", { name: "QR-kode til godkendelsesappen" })).toBeNull();
    expect(screen.queryByText("JBSW Y3DP EHPK 3PXP")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Bruger du en anden app? Vis nøglen" }));
    expect(screen.getByText("JBSW Y3DP EHPK 3PXP")).toBeInTheDocument();
  });

  it("switches from the suggested passkey to the app, and back", async () => {
    const browser = installFakePasskeys();
    render(wrap(<TwoStepSetupPage />));
    fireEvent.click(await screen.findByRole("button", { name: "Brug en godkendelsesapp i stedet" }));
    expect(await screen.findByRole("heading", { name: "Få koder fra en app på din telefon" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Brug en adgangsnøgle på denne computer i stedet" }));
    expect(await screen.findByRole("heading", { name: "Brug en adgangsnøgle som dit andet trin" })).toBeInTheDocument();
    browser.remove();
  });

  it("asks Er det dig? for an older session of an account with no password: a mailed code goes with the first method, and a refused one brings the step back without a new secret", async () => {
    me.hasPassword = false;
    state = { ...off, setupProofRequired: true };
    const refused = "Koden passer ikke.";
    let confirms = 0;
    server.use(
      http.post("/api/v1/me/two-step/totp/confirm", async ({ request }) => {
        await record(request);
        if (confirms++ === 0) {
          return HttpResponse.json(
            { error: { code: "validationFailed", message: refused, fields: [{ path: "emailCode", message: refused }] }, meta },
            { status: 422 },
          );
        }
        return HttpResponse.json({ data: { factor: app, recoveryCodes: codes }, meta }, { status: 201 });
      }),
    );
    render(wrap(<TwoStepSetupPage />));
    expect(await screen.findByRole("heading", { name: "Først: er det dig?" })).toBeInTheDocument();
    await waitFor(() => expect(sentTo("/me/account-code")).toHaveLength(1));
    expect(screen.getByText("Vi har sendt en kode på seks cifre til a@example.org.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Kode fra mailen"), { target: { value: "111111" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));

    fireEvent.change(await screen.findByLabelText("Kode fra appen"), { target: { value: "123456" } });
    // Refused: back to the proof, with the server's sentence at its field, and a new code mailed.
    expect(await screen.findByRole("heading", { name: "Først: er det dig?" })).toBeInTheDocument();
    expect(screen.getByLabelText("Kode fra mailen")).toHaveAccessibleDescription(refused);
    await waitFor(() => expect(sentTo("/me/account-code")).toHaveLength(2));
    fireEvent.change(screen.getByLabelText("Kode fra mailen"), { target: { value: "222222" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));

    fireEvent.change(await screen.findByLabelText("Kode fra appen"), { target: { value: "654321" } });
    expect(await screen.findByRole("heading", { name: "Gem dine reservekoder" })).toBeInTheDocument();
    expect(sentTo("/me/two-step/totp/confirm")).toEqual([
      { enrolment: "e1", code: "123456", emailCode: "111111" },
      { enrolment: "e1", code: "654321", emailCode: "222222" },
    ]);
    // The same secret both times: nothing to scan again.
    expect(sentTo("/me/two-step/totp")).toHaveLength(1);
  });

  it("starts Trin 1 over on Back from Trin 2: a new secret, the old codes gone", async () => {
    render(wrap(<TwoStepSetupPage />));
    fireEvent.change(await screen.findByLabelText("Kode fra appen"), { target: { value: "123456" } });
    expect(await screen.findByRole("heading", { name: "Gem dine reservekoder" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Tilbage" }));
    expect(await screen.findByRole("heading", { name: "Få koder fra en app på din telefon" })).toBeInTheDocument();
    await waitFor(() => expect(sentTo("/me/two-step/totp")).toHaveLength(2));
  });

  it("asks Er det dig? when the session turned 15 minutes old during Trin 1, then sends the method again with it", async () => {
    const browser = installFakePasskeys();
    let asks = 0;
    server.use(
      http.post("/api/v1/me/two-step/passkeys/options", async ({ request }) => {
        await record(request);
        if (asks++ === 0) {
          const message = "Skriv din adgangskode.";
          return HttpResponse.json(
            { error: { code: "validationFailed", message, fields: [{ path: "currentPassword", message }] }, meta },
            { status: 422 },
          );
        }
        return HttpResponse.json({ data: CREATION_OPTIONS, meta });
      }),
    );
    // The page before the wizard, then the wizard's own entry.
    window.history.pushState({ page: "before" }, "");
    window.history.pushState({}, "");
    const before = window.history.length;
    render(wrap(<TwoStepSetupPage />));
    expect(await screen.findByRole("heading", { name: "Først: er det dig?" })).toBeInTheDocument();
    // Nothing was typed, so nothing is said to be wrong; the field has the focus.
    const password = screen.getByLabelText("Din adgangskode");
    expect(password).not.toHaveAccessibleDescription();
    await waitFor(() => expect(password).toHaveFocus());
    fireEvent.change(password, { target: { value: "hemmelig" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
    await screen.findByRole("heading", { name: "Brug en adgangsnøgle som dit andet trin" });
    await waitFor(() => expect(sentTo("/me/two-step/passkeys/options")).toEqual([{}, { currentPassword: "hemmelig" }]));
    // "Er det dig?" took Trin 1's entry rather than adding one: its Tilbage leaves.
    expect(window.history.length).toBe(before);
    expect(screen.getByRole("link", { name: "Tilbage" })).toHaveAttribute("href", "/indstillinger/konto/totrinsbekraeftelse");
    const press = screen.getByRole("button", { name: "Brug adgangsnøgle" });
    await waitFor(() => expect(press).toBeEnabled());
    fireEvent.click(press);
    await screen.findByRole("heading", { name: "Gem dine reservekoder" });
    // Two Back presses leave: Trin 2, then Trin 1 (new options, no proof asked again), then the page before.
    window.history.back();
    await screen.findByRole("heading", { name: "Brug en adgangsnøgle som dit andet trin" });
    await waitFor(() => expect(sentTo("/me/two-step/passkeys/options")).toEqual([{}, { currentPassword: "hemmelig" }, {}]));
    window.history.back();
    await waitFor(() => expect(window.history.state?.page).toBe("before"));
    expect(screen.queryByRole("heading", { name: "Først: er det dig?" })).toBeNull();
    browser.remove();
  });

  it("asks an account with a password for it, mails nothing, and sends it once: the session is proven after", async () => {
    const browser = installFakePasskeys();
    state = { ...off, setupProofRequired: true };
    render(wrap(<TwoStepSetupPage />));
    expect(await screen.findByText("Skriv din adgangskode, så vi ved, det er dig.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Kode fra mailen")).toBeNull();
    fireEvent.change(screen.getByLabelText("Din adgangskode"), { target: { value: "hemmelig" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
    const press = await screen.findByRole("button", { name: "Brug adgangsnøgle" });
    await waitFor(() => expect(press).toBeEnabled());
    fireEvent.click(press);
    await screen.findByRole("heading", { name: "Gem dine reservekoder" });
    // Back from Trin 2 starts over: new options, and no password this time.
    fireEvent.click(screen.getByRole("button", { name: "Tilbage" }));
    await screen.findByRole("heading", { name: "Brug en adgangsnøgle som dit andet trin" });
    await waitFor(() => expect(sentTo("/me/two-step/passkeys/options")).toEqual([{ currentPassword: "hemmelig" }, {}]));
    expect(sentTo("/me/account-code")).toEqual([]);
    browser.remove();
  });

  it("offers Start forfra when the waiting method ran out, and starts Trin 1 over", async () => {
    server.use(
      http.post("/api/v1/me/two-step/activate", () =>
        HttpResponse.json({ error: { code: "conflict", message: "Opsætningen er udløbet. Start forfra." }, meta }, { status: 409 }),
      ),
    );
    render(wrap(<TwoStepSetupPage />));
    fireEvent.change(await screen.findByLabelText("Kode fra appen"), { target: { value: "123456" } });
    fireEvent.click(await screen.findByLabelText("Jeg har gemt koderne et sikkert sted"));
    fireEvent.click(screen.getByRole("button", { name: "Slå totrinsbekræftelse til" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Opsætningen er udløbet. Start forfra.");
    expect(screen.queryByRole("button", { name: "Slå totrinsbekræftelse til" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Start forfra" }));
    expect(await screen.findByRole("heading", { name: "Få koder fra en app på din telefon" })).toBeInTheDocument();
    await waitFor(() => expect(sentTo("/me/two-step/totp")).toHaveLength(2));
  });

  it("shows Færdig when a 409 answers a press whose first answer was lost, because it is on", async () => {
    server.use(
      http.post("/api/v1/me/two-step/activate", () => {
        // The server turned it on; the answer never arrived, and the retry is refused.
        state = { ...state, enabled: true, factors: [app], recoveryCodesLeft: 10 };
        return HttpResponse.json({ error: { code: "conflict", message: "Opsætningen er udløbet. Start forfra." }, meta }, { status: 409 });
      }),
    );
    render(wrap(<TwoStepSetupPage />));
    fireEvent.change(await screen.findByLabelText("Kode fra appen"), { target: { value: "123456" } });
    fireEvent.click(await screen.findByLabelText("Jeg har gemt koderne et sikkert sted"));
    fireEvent.click(screen.getByRole("button", { name: "Slå totrinsbekræftelse til" }));
    expect(await screen.findByRole("heading", { name: "Totrinsbekræftelse er slået til" })).toBeInTheDocument();
    expect(screen.getByText("Godkendelsesapp")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start forfra" })).toBeNull();
  });

  it("leaves on Back once it is on, rather than showing the codes again", async () => {
    nav.params = new URLSearchParams("redirect=/admin");
    render(wrap(<TwoStepSetupPage />));
    fireEvent.change(await screen.findByLabelText("Kode fra appen"), { target: { value: "123456" } });
    fireEvent.click(await screen.findByLabelText("Jeg har gemt koderne et sikkert sted"));
    fireEvent.click(screen.getByRole("button", { name: "Slå totrinsbekræftelse til" }));
    await screen.findByRole("heading", { name: "Totrinsbekræftelse er slået til" });
    window.history.back();
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/admin"));
  });

  it("leaves when Back from the page after Færdig lands on the wizard again", async () => {
    state = { ...off, enabled: true, factors: [app], recoveryCodesLeft: 10 };
    nav.params = new URLSearchParams("redirect=/feed");
    window.history.pushState({ twoStepSetup: "done", twoStepPushed: true }, "");
    render(wrap(<TwoStepSetupPage />));
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/feed"));
  });

  it("starts Trin 1 over on a reload at Trin 2 before Slå til, rather than leaving", async () => {
    window.history.pushState({ twoStepSetup: "codes", twoStepPushed: true }, "");
    render(wrap(<TwoStepSetupPage />));
    expect(await screen.findByRole("heading", { name: "Få koder fra en app på din telefon" })).toBeInTheDocument();
    await waitFor(() => expect(sentTo("/me/two-step/totp")).toHaveLength(1));
    expect(nav.replace).not.toHaveBeenCalled();
    // Run to the end: turning it on now is this visit's own, so Færdig shows.
    fireEvent.change(screen.getByLabelText("Kode fra appen"), { target: { value: "123456" } });
    fireEvent.click(await screen.findByLabelText("Jeg har gemt koderne et sikkert sted"));
    fireEvent.click(screen.getByRole("button", { name: "Slå totrinsbekræftelse til" }));
    expect(await screen.findByRole("heading", { name: "Totrinsbekræftelse er slået til" })).toBeInTheDocument();
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it("says a closed passkey prompt, and stores nothing", async () => {
    const browser = installFakePasskeys();
    browser.cancel();
    render(wrap(<TwoStepSetupPage />));
    const press = await screen.findByRole("button", { name: "Brug adgangsnøgle" });
    await waitFor(() => expect(press).toBeEnabled());
    fireEvent.click(press);
    expect(await screen.findByRole("alert")).toHaveTextContent("Adgangsnøglen blev ikke oprettet. Prøv igen.");
    expect(sentTo("/me/two-step/passkeys")).toEqual([]);
    browser.remove();
  });
});

describe("adding a method while it is on", () => {
  it("is Trin 1 alone, then Færdig with what the account now has", async () => {
    const browser = installFakePasskeys();
    state = { ...off, enabled: true, methods: { ...off.methods, totp: true, recoveryCode: true }, factors: [app], recoveryCodesLeft: 8 };
    render(wrap(<TwoStepSetupPage />));
    const press = await screen.findByRole("button", { name: "Brug adgangsnøgle" });
    expect(screen.queryByText("Trin 1 af 2")).toBeNull();
    // The account has an app already: nothing to switch to.
    expect(screen.queryByRole("button", { name: "Brug en godkendelsesapp i stedet" })).toBeNull();
    await waitFor(() => expect(press).toBeEnabled());
    fireEvent.click(press);
    expect(await screen.findByRole("heading", { name: "Metoden er tilføjet" })).toBeInTheDocument();
    expect(await screen.findByText("Adgangsnøgle: Mac")).toBeInTheDocument();
    expect(screen.getByText("Godkendelsesapp")).toBeInTheDocument();
    expect(screen.getByText("8 reservekoder")).toBeInTheDocument();
    expect(sentTo("/me/two-step/activate")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Færdig" }));
    expect(nav.replace).toHaveBeenCalledWith("/indstillinger/konto/totrinsbekraeftelse");
    browser.remove();
  });
});
