// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useState, type ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { TwoStepChallenge, firstView, type TwoStepView } from "../TwoStepChallenge";
import type { TwoStep } from "@/lib/api/twoStep";
import { FAKE_ASSERTION, installFakePasskeys, REQUEST_OPTIONS } from "@/lib/__tests__/fakePasskeys";
import { takeCodesLeft } from "@/lib/twoStep";

/** OSO-2225: the second factor, as the two-step screen and the step-up sheet ask for it. */
const meta = { requestId: "req_test" };
const methods: TwoStep["methods"] = { totp: true, passkey: false, recoveryCode: true, mitid: false };
let sent: unknown[] = [];

const server = setupServer(
  http.post("/api/v1/two-step/verify", async ({ request }) => {
    const body = (await request.json()) as { method: string; code?: string };
    sent.push(body);
    if (body.method === "passkey" || body.code === "123456" || body.code === "abcde-fghij") {
      return HttpResponse.json({ data: { pending: false }, meta });
    }
    const message = "Koden passer ikke. Prøv igen.";
    return HttpResponse.json(
      { error: { code: "validationFailed", message, fields: [{ path: "code", code: "validationFailed", message }] }, meta },
      { status: 422 },
    );
  }),
  http.post("/api/v1/two-step/passkey-options", () => {
    challenges++;
    return HttpResponse.json({ data: REQUEST_OPTIONS, meta });
  }),
);
let challenges = 0;
beforeAll(() => server.listen());
afterEach(() => {
  vi.unstubAllEnvs();
  server.resetHandlers();
  sent = [];
  challenges = 0;
});
afterAll(() => server.close());

function Harness({
  onVerified,
  given = methods,
  onMitid,
}: {
  onVerified: () => void;
  given?: TwoStep["methods"];
  onMitid?: () => void;
}) {
  const [view, setView] = useState<TwoStepView>(firstView(given));
  return (
    <TwoStepChallenge
      methods={given}
      view={view}
      onView={setView}
      codeHeading="Bekræft, at det er dig"
      heading={(text, id) => (
        <h1 id={id} tabIndex={-1}>
          {text}
        </h1>
      )}
      onVerified={onVerified}
      onMitid={onMitid}
    />
  );
}

function wrap(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  // Passkeys are off on the site (v1); these tests switch them on (lib/webauthn.ts).
  vi.stubEnv("NEXT_PUBLIC_THETA_PASSKEYS", "1");
});

describe("TwoStepChallenge", () => {
  it("asks for a code in one field, and sends six digits by themselves, spaces and all", async () => {
    const onVerified = vi.fn();
    render(wrap(<Harness onVerified={onVerified} />));
    expect(screen.getByRole("heading", { name: "Bekræft, at det er dig" })).toBeInTheDocument();
    expect(screen.getByText("Skriv koden fra din godkendelsesapp eller en af dine reservekoder.")).toBeInTheDocument();
    const field = screen.getByLabelText("Kode");
    expect(field).toHaveAttribute("autocomplete", "one-time-code");
    expect(field).toHaveAccessibleDescription("Mellemrum er ligegyldige. Seks cifre sendes af sig selv.");
    fireEvent.change(field, { target: { value: "123 45" } });
    expect(sent).toEqual([]);
    fireEvent.change(field, { target: { value: "123 456" } });
    await waitFor(() => expect(onVerified).toHaveBeenCalled());
    expect(sent).toEqual([{ method: "totp", code: "123456" }]);
  });

  it("says a wrong code out loud and clears the field", async () => {
    render(wrap(<Harness onVerified={vi.fn()} />));
    fireEvent.change(screen.getByLabelText("Kode"), { target: { value: "000000" } });
    expect(await screen.findByRole("alert")).toHaveTextContent("Koden passer ikke. Prøv igen.");
    expect(screen.getByLabelText("Kode")).toHaveValue("");
  });

  it("sends a code once on a double press, and takes the focus back to the field after a wrong one", async () => {
    render(wrap(<Harness onVerified={vi.fn()} />));
    fireEvent.change(screen.getByLabelText("Kode"), { target: { value: "zzzzz-zzzzz" } });
    const press = screen.getByRole("button", { name: "Fortsæt" });
    fireEvent.click(press);
    fireEvent.click(press);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(sent).toHaveLength(1);
    await waitFor(() => expect(screen.getByLabelText("Kode")).toHaveFocus());
  });

  it("keeps how many recovery codes are left for the next page", async () => {
    server.use(
      http.post("/api/v1/two-step/verify", () => HttpResponse.json({ data: { pending: false, recoveryCodesLeft: 3 }, meta })),
    );
    const onVerified = vi.fn();
    render(wrap(<Harness onVerified={onVerified} />));
    fireEvent.change(screen.getByLabelText("Kode"), { target: { value: "abcde-fghij" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
    await waitFor(() => expect(onVerified).toHaveBeenCalled());
    expect(takeCodesLeft()).toBe(3);
    expect(takeCodesLeft()).toBeNull();
  });

  it("takes a recovery code in the same field, sent with the button and never by itself", async () => {
    const onVerified = vi.fn();
    render(wrap(<Harness onVerified={onVerified} />));
    const field = screen.getByLabelText("Kode");
    // Six digits before a hyphen are a recovery code's start, not the app's code.
    fireEvent.change(field, { target: { value: "12345-6" } });
    fireEvent.change(field, { target: { value: " abcde-fghij " } });
    expect(sent).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
    await waitFor(() => expect(onVerified).toHaveBeenCalled());
    expect(sent).toEqual([{ method: "recoveryCode", code: "abcde-fghij" }]);
  });

  it("asks for a recovery code alone on an account with no app", () => {
    render(wrap(<Harness onVerified={vi.fn()} given={{ totp: false, passkey: true, recoveryCode: true, mitid: false }} />));
    expect(screen.getByText(/Skriv en af de reservekoder, du gemte/)).toBeInTheDocument();
    expect(screen.getByLabelText("Kode")).toHaveAccessibleDescription("Mellemrum og bindestreger er ligegyldige.");
  });

  it("offers a recovery code and a way to contact us when the app cannot be used", () => {
    render(wrap(<Harness onVerified={vi.fn()} />));
    fireEvent.click(screen.getByRole("button", { name: "Kan du ikke bruge din godkendelsesapp?" }));
    expect(screen.getByRole("heading", { name: "Andre måder at komme ind på" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Brug en reservekode" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Kontakt os" })).toHaveAttribute("href", "mailto:support@theta.dk");
    // Only the codes above it, so not "Har du ingen af delene?".
    expect(screen.getByRole("heading", { name: "Har du ingen reservekoder?" })).toBeInTheDocument();
  });

  it("starts at the help when there is nothing to type a code from", () => {
    render(wrap(<Harness onVerified={vi.fn()} given={{ totp: false, passkey: false, recoveryCode: false, mitid: false }} />));
    expect(screen.getByRole("heading", { name: "Andre måder at komme ind på" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Brug en reservekode" })).toBeNull();
  });
});

describe("TwoStepChallenge with passkeys (phase B)", () => {
  const withPasskey: TwoStep["methods"] = { totp: true, passkey: true, recoveryCode: true, mitid: true };

  it("starts at the passkey where the browser has them, and passes with one press", async () => {
    const browser = installFakePasskeys();
    const onVerified = vi.fn();
    render(wrap(<Harness onVerified={onVerified} given={withPasskey} />));
    expect(screen.getByText("Brug den adgangsnøgle, du har gemt til Theta.")).toBeInTheDocument();
    // The challenge is fetched as the view opens, so the press can ask the browser at once.
    const press = screen.getByRole("button", { name: "Brug adgangsnøgle" });
    await waitFor(() => expect(press).toBeEnabled());
    expect(challenges).toBe(1);
    fireEvent.click(press);
    // Safari: `get()` is called in the press itself, not after a fetch.
    expect(browser.get).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(onVerified).toHaveBeenCalled());
    expect(sent).toEqual([{ method: "passkey", credential: FAKE_ASSERTION }]);
    // The challenge as bytes, for the account's own passkeys.
    const asked = browser.get.mock.calls[0][0] as CredentialRequestOptions;
    expect(new Uint8Array(asked.publicKey!.challenge as ArrayBuffer)).toEqual(new Uint8Array([0, 1, 2]));
    browser.remove();
  });

  it("says so when the passkey prompt is closed, and offers the app instead", async () => {
    const browser = installFakePasskeys();
    browser.cancel();
    render(wrap(<Harness onVerified={vi.fn()} given={withPasskey} />));
    const press = screen.getByRole("button", { name: "Brug adgangsnøgle" });
    await waitFor(() => expect(press).toBeEnabled());
    fireEvent.click(press);
    expect(await screen.findByRole("alert")).toHaveTextContent("Adgangsnøglen blev ikke brugt.");
    expect(sent).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Brug koden fra godkendelsesappen" }));
    expect(screen.getByLabelText("Kode")).toBeInTheDocument();
    browser.remove();
  });

  it("fetches a new challenge once the old one is too old, and says so", async () => {
    const browser = installFakePasskeys();
    const now = vi.spyOn(Date, "now");
    now.mockReturnValue(1_000_000);
    render(wrap(<Harness onVerified={vi.fn()} given={withPasskey} />));
    const press = screen.getByRole("button", { name: "Brug adgangsnøgle" });
    await waitFor(() => expect(press).toBeEnabled());
    now.mockReturnValue(1_000_000 + 5 * 60_000);
    fireEvent.click(press);
    expect(browser.get).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("Det tog for lang tid. Prøv igen.");
    await waitFor(() => expect(challenges).toBe(2));
    await waitFor(() => expect(press).toBeEnabled());
    fireEvent.click(press);
    expect(browser.get).toHaveBeenCalledTimes(1);
    now.mockRestore();
    browser.remove();
  });

  it("fetches a new challenge after the server refused the passkey", async () => {
    const browser = installFakePasskeys();
    server.use(
      http.post("/api/v1/two-step/verify", () =>
        HttpResponse.json({ error: { code: "invalidCredentials", message: "Nej." }, meta }, { status: 401 }),
      ),
    );
    render(wrap(<Harness onVerified={vi.fn()} given={withPasskey} />));
    const press = screen.getByRole("button", { name: "Brug adgangsnøgle" });
    await waitFor(() => expect(press).toBeEnabled());
    fireEvent.click(press);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await waitFor(() => expect(challenges).toBe(2));
    browser.remove();
  });

  it("starts at the code field in a browser without passkeys", () => {
    render(wrap(<Harness onVerified={vi.fn()} given={withPasskey} />));
    expect(screen.getByLabelText("Kode")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Brug en adgangsnøgle" })).toBeNull();
  });

  it("offers MitID in the help, on the two-step screen only", () => {
    const onMitid = vi.fn();
    const { unmount } = render(wrap(<Harness onVerified={vi.fn()} given={withPasskey} onMitid={onMitid} />));
    fireEvent.click(screen.getByRole("button", { name: "Kan du ikke bruge din adgangsnøgle eller app?" }));
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt med MitID" }));
    expect(onMitid).toHaveBeenCalled();
    unmount();
    render(wrap(<Harness onVerified={vi.fn()} given={withPasskey} />));
    fireEvent.click(screen.getByRole("button", { name: "Kan du ikke bruge din adgangsnøgle eller app?" }));
    expect(screen.queryByRole("button", { name: "Fortsæt med MitID" })).toBeNull();
  });
});
