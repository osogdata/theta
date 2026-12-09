// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import TwoStepSettingsPage from "../konto/totrinsbekraeftelse/page";
import SessionsPage from "../konto/sessioner/page";
import { deviceOf } from "@/lib/deviceName";
import { CREATION_OPTIONS, FAKE_REGISTRATION, installFakePasskeys } from "@/lib/__tests__/fakePasskeys";

vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
vi.mock("@/components/BackLink", () => ({ BackLink: ({ children }: { children: ReactNode }) => <a href="/indstillinger/konto">{children}</a> }));
const me = vi.hoisted(() => ({ email: "a@example.org", hasPassword: true }));
vi.mock("@/lib/hooks/useCurrentUser", () => ({ useMe: () => ({ data: me }) }));
vi.mock("@/lib/hooks/useLogout", () => ({ useLogout: () => vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => "/" }));

/** OSO-2225: Indstillinger > Konto > Totrinsbekræftelse and Aktive sessioner. */
const meta = { requestId: "req_test" };
let confirmed: unknown[] = [];
let passkeys: unknown[] = [];
let optionsAsked: unknown[] = [];
let revoked: string[] = [];
const off = {
  enabled: false,
  pending: false,
  methods: { totp: false, passkey: false, recoveryCode: false, mitid: false },
  factors: [],
  recoveryCodesLeft: 0,
  verifiedAt: null,
  mayEnrol: true,
  live: true,
};
const on = {
  ...off,
  enabled: true,
  methods: { totp: true, passkey: false, recoveryCode: true, mitid: false },
  factors: [{ id: 1, kind: "totp", name: "Godkendelsesapp", createdAt: "2026-12-01T10:00:00Z", lastUsedAt: null }],
  recoveryCodesLeft: 10,
};
const codes = Array.from({ length: 10 }, (_, i) => `code${i}-abcde`);

const server = setupServer(
  http.get("/api/v1/me/two-step", () => HttpResponse.json({ data: off, meta })),
  http.post("/api/v1/me/two-step/totp", () =>
    HttpResponse.json(
      { data: { secret: "JBSWY3DPEHPK3PXP", otpauthUri: "otpauth://totp/Theta:a@example.org?secret=JBSWY3DPEHPK3PXP", enrolment: "e1" }, meta },
      { status: 201 },
    ),
  ),
  http.post("/api/v1/me/two-step/totp/confirm", async ({ request }) => {
    confirmed.push(await request.json());
    return HttpResponse.json(
      { data: { factor: { id: 1, kind: "totp", name: "Godkendelsesapp", createdAt: "2026-12-09T10:00:00Z", lastUsedAt: null }, recoveryCodes: codes }, meta },
      { status: 201 },
    );
  }),
  http.post("/api/v1/me/two-step/passkeys/options", async ({ request }) => {
    optionsAsked.push(await request.json());
    return HttpResponse.json({ data: CREATION_OPTIONS, meta }, { status: 201 });
  }),
  http.post("/api/v1/me/two-step/passkeys", async ({ request }) => {
    passkeys.push(await request.json());
    return HttpResponse.json(
      { data: { factor: { id: 2, kind: "passkey", name: "Mac", createdAt: "2026-12-09T10:00:00Z", lastUsedAt: null }, recoveryCodes: codes }, meta },
      { status: 201 },
    );
  }),
  http.get("/api/v1/sessions", () =>
    HttpResponse.json({
      data: [
        { id: 1, createdAt: "2026-12-01T10:00:00Z", lastSeenAt: null, expiresAt: "2027-12-01T10:00:00Z", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15", ipAddress: null, isCurrent: true, can: { revoke: true } },
        { id: 2, createdAt: "2026-11-01T10:00:00Z", lastSeenAt: null, expiresAt: "2027-11-01T10:00:00Z", userAgent: "Theta-app/1.0.15", ipAddress: "192.0.2.1", isCurrent: false, can: { revoke: true } },
      ],
      page: { nextCursor: null, prevCursor: null, hasMore: false },
      meta,
    }),
  ),
  http.delete("/api/v1/sessions/:id", ({ params }) => {
    revoked.push(String(params.id));
    return new HttpResponse(null, { status: 204 });
  }),
  http.delete("/api/v1/sessions", ({ request }) => {
    revoked.push(new URL(request.url).searchParams.get("scope") ?? "");
    return new HttpResponse(null, { status: 204 });
  }),
);
beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  confirmed = [];
  passkeys = [];
  optionsAsked = [];
  me.hasPassword = true;
  revoked = [];
});
afterAll(() => server.close());

function wrap(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe("Totrinsbekræftelse in settings", () => {
  it("turns it on with an app: the account's password and the first code, then the recovery codes once", async () => {
    render(wrap(<TwoStepSettingsPage />));
    fireEvent.click(await screen.findByRole("button", { name: "Slå til med en godkendelsesapp" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByRole("img", { name: "QR-kode til godkendelsesappen" })).toBeInTheDocument();
    expect(within(dialog).getByText("JBSW Y3DP EHPK 3PXP")).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("Din adgangskode"), { target: { value: "hemmelig" } });
    fireEvent.change(within(dialog).getByLabelText("Kode fra appen"), { target: { value: "123456" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Slå til" }));
    expect(await screen.findByRole("heading", { name: "Gem dine reservekoder" })).toBeInTheDocument();
    expect(confirmed).toEqual([{ enrolment: "e1", code: "123456", currentPassword: "hemmelig" }]);
    const list = screen.getByRole("list", { name: "Dine reservekoder" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(10);
    expect(screen.getByRole("button", { name: "Hent som fil" })).toBeInTheDocument();
  });

  it("turns it on with a passkey: the password before anything is made, then the browser's prompt, then the recovery codes", async () => {
    const browser = installFakePasskeys();
    render(wrap(<TwoStepSettingsPage />));
    fireEvent.click(await screen.findByRole("button", { name: "Slå til med en adgangsnøgle" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Navn"), { target: { value: "Min Mac" } });
    fireEvent.change(within(dialog).getByLabelText("Din adgangskode"), { target: { value: "hemmelig" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Fortsæt" }));
    const create = await within(dialog).findByRole("button", { name: "Opret adgangsnøgle" });
    expect(optionsAsked).toEqual([{ currentPassword: "hemmelig" }]);
    expect(browser.create).not.toHaveBeenCalled();
    fireEvent.click(create);
    // Safari: the prompt starts in the press itself.
    expect(browser.create).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("heading", { name: "Gem dine reservekoder" })).toBeInTheDocument();
    expect(passkeys).toEqual([{ name: "Min Mac", credential: FAKE_REGISTRATION }]);
    const made = browser.create.mock.calls[0][0] as CredentialCreationOptions;
    expect(new Uint8Array(made.publicKey!.user.id as ArrayBuffer)).toEqual(new Uint8Array([55]));
    browser.remove();
  });

  it("says a wrong password at the password, and makes nothing", async () => {
    const browser = installFakePasskeys();
    server.use(
      http.post("/api/v1/me/two-step/passkeys/options", () =>
        HttpResponse.json(
          { error: { code: "validationFailed", message: "Forkert adgangskode.", fields: [{ path: "currentPassword", message: "Forkert adgangskode." }] }, meta },
          { status: 422 },
        ),
      ),
    );
    render(wrap(<TwoStepSettingsPage />));
    fireEvent.click(await screen.findByRole("button", { name: "Slå til med en adgangsnøgle" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Din adgangskode"), { target: { value: "forkert" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Fortsæt" }));
    await waitFor(() => expect(within(dialog).getByLabelText("Din adgangskode")).toHaveAccessibleDescription(/Forkert adgangskode/));
    expect(browser.create).not.toHaveBeenCalled();
    browser.remove();
  });

  it("says a closed passkey prompt in the dialog, and stores nothing", async () => {
    const browser = installFakePasskeys();
    browser.cancel();
    render(wrap(<TwoStepSettingsPage />));
    fireEvent.click(await screen.findByRole("button", { name: "Slå til med en adgangsnøgle" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Din adgangskode"), { target: { value: "hemmelig" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Fortsæt" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Opret adgangsnøgle" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Adgangsnøglen blev ikke oprettet. Prøv igen.");
    expect(passkeys).toEqual([]);
    browser.remove();
  });

  it("asks for the options as the dialog opens while two-step is on, and says a device that has one already", async () => {
    const browser = installFakePasskeys();
    browser.create.mockRejectedValueOnce(new DOMException("exists", "InvalidStateError"));
    server.use(http.get("/api/v1/me/two-step", () => HttpResponse.json({ data: on, meta })));
    render(wrap(<TwoStepSettingsPage />));
    fireEvent.click(await screen.findByRole("button", { name: "Tilføj en adgangsnøgle" }));
    const dialog = await screen.findByRole("dialog");
    const create = await within(dialog).findByRole("button", { name: "Opret adgangsnøgle" });
    expect(optionsAsked).toEqual([{}]);
    expect(within(dialog).queryByLabelText("Din adgangskode")).toBeNull();
    fireEvent.click(create);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Denne enhed har allerede en adgangsnøgle til Theta.");
    expect(passkeys).toEqual([]);
    browser.remove();
  });

  it("asks for new options once the old ones are too old, and says so", async () => {
    const browser = installFakePasskeys();
    const now = vi.spyOn(Date, "now");
    now.mockReturnValue(1_000_000);
    server.use(http.get("/api/v1/me/two-step", () => HttpResponse.json({ data: on, meta })));
    render(wrap(<TwoStepSettingsPage />));
    fireEvent.click(await screen.findByRole("button", { name: "Tilføj en adgangsnøgle" }));
    const dialog = await screen.findByRole("dialog");
    const create = await within(dialog).findByRole("button", { name: "Opret adgangsnøgle" });
    now.mockReturnValue(1_000_000 + 5 * 60_000);
    fireEvent.click(create);
    expect(browser.create).not.toHaveBeenCalled();
    expect(within(dialog).getByRole("status")).toHaveTextContent("Det tog for lang tid. Prøv igen.");
    await waitFor(() => expect(optionsAsked).toEqual([{}, {}]));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Opret adgangsnøgle" }));
    expect(browser.create).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("heading", { name: "Gem dine reservekoder" })).toBeInTheDocument();
    now.mockRestore();
    browser.remove();
  });

  it("after a refused store, asks for the proof again: a spent mailed code is cleared, a refused one shows at its field", async () => {
    me.hasPassword = false;
    const browser = installFakePasskeys();
    const refused = "Koden passer ikke.";
    server.use(
      http.post("/api/v1/me/account-code", () => new HttpResponse(null, { status: 204 })),
      http.post("/api/v1/me/two-step/passkeys", () =>
        HttpResponse.json({ error: { code: "internal", message: "Noget gik galt." }, meta }, { status: 500 }),
      ),
    );
    render(wrap(<TwoStepSettingsPage />));
    fireEvent.click(await screen.findByRole("button", { name: "Slå til med en adgangsnøgle" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Send kode" }));
    fireEvent.change(await within(dialog).findByLabelText("Kode fra mailen"), { target: { value: "123456" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Fortsæt" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Opret adgangsnøgle" }));
    // The store failed: the options and the code that went with them are spent.
    expect(await within(dialog).findByRole("button", { name: "Send kode" })).toBeInTheDocument();
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Noget gik galt.");
    server.use(
      http.post("/api/v1/me/two-step/passkeys/options", () =>
        HttpResponse.json(
          { error: { code: "validationFailed", message: refused, fields: [{ path: "emailCode", message: refused }] }, meta },
          { status: 422 },
        ),
      ),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Send kode" }));
    const field = await within(dialog).findByLabelText("Kode fra mailen");
    expect(field).toHaveValue("");
    fireEvent.change(field, { target: { value: "123456" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Fortsæt" }));
    expect(await within(dialog).findByText(refused)).toBeInTheDocument();
    expect(within(dialog).queryByText("Noget gik galt.")).toBeNull();
    expect(optionsAsked).toEqual([{ emailCode: "123456" }]);
    expect(browser.create).toHaveBeenCalledTimes(1);
    browser.remove();
  });

  it("offers no passkey in a browser without them", async () => {
    render(wrap(<TwoStepSettingsPage />));
    expect(await screen.findByRole("button", { name: "Slå til med en godkendelsesapp" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Slå til med en adgangsnøgle" })).toBeNull();
  });

  it("says it cannot be turned on yet for somebody who may not", async () => {
    server.use(http.get("/api/v1/me/two-step", () => HttpResponse.json({ data: { ...off, mayEnrol: false }, meta })));
    render(wrap(<TwoStepSettingsPage />));
    expect(await screen.findByText("Totrinsbekræftelse kan ikke slås til endnu.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Slå til med en godkendelsesapp" })).toBeNull();
  });
});

describe("Totrinsbekræftelse after an act", () => {
  it("turns it off once on a double press, and takes the focus to the page heading", async () => {
    let offs = 0;
    server.use(
      http.get("/api/v1/me/two-step", () => HttpResponse.json({ data: offs ? off : on, meta })),
      http.delete("/api/v1/me/two-step", () => {
        offs++;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    render(wrap(<TwoStepSettingsPage />));
    fireEvent.click(await screen.findByRole("button", { name: "Slå totrinsbekræftelse fra" }));
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Slå fra" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.getByRole("heading", { name: "Totrinsbekræftelse" })).toHaveFocus());
    expect(offs).toBe(1);
  });

  it("takes the focus to the page heading once the recovery codes are saved", async () => {
    render(wrap(<TwoStepSettingsPage />));
    fireEvent.click(await screen.findByRole("button", { name: "Slå til med en godkendelsesapp" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("img", { name: "QR-kode til godkendelsesappen" });
    fireEvent.change(within(dialog).getByLabelText("Din adgangskode"), { target: { value: "hemmelig" } });
    fireEvent.change(within(dialog).getByLabelText("Kode fra appen"), { target: { value: "123456" } });
    const enable = within(dialog).getByRole("button", { name: "Slå til" });
    fireEvent.click(enable);
    fireEvent.click(enable);
    fireEvent.click(await screen.findByRole("button", { name: "Jeg har gemt dem" }));
    await waitFor(() => expect(screen.getByRole("heading", { name: "Totrinsbekræftelse" })).toHaveFocus());
    expect(confirmed).toHaveLength(1);
  });
});

describe("Aktive sessioner", () => {
  it("lists the logins, marks this device, and signs out one or every other", async () => {
    render(wrap(<SessionsPage />));
    expect(await screen.findByText("Safari på Mac")).toBeInTheDocument();
    expect(screen.getByText("Denne enhed")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Log ud på Theta-appen" }));
    await waitFor(() => expect(revoked).toEqual(["2"]));
    // Its row goes: the focus is on the heading, not the page.
    await waitFor(() => expect(screen.getByRole("heading", { name: "Aktive sessioner" })).toHaveFocus());
    fireEvent.click(screen.getByRole("button", { name: "Log ud alle andre steder" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Log ud alle andre steder" }));
    await waitFor(() => expect(revoked).toEqual(["2", "others"]));
  });

  it("names a device from its browser and system, and falls back to the raw string", () => {
    expect(deviceOf("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 CriOS/131.0 Mobile/15E148 Safari/604.1")).toEqual({ browser: "Chrome", system: "iPhone", app: false });
    expect(deviceOf("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 Edg/131.0")).toEqual({ browser: "Edge", system: "Windows", app: false });
    expect(deviceOf("curl/8.0")).toEqual({ browser: null, system: null, app: false });
  });
});
