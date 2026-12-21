// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import TwoStepSettingsPage from "../konto/totrinsbekraeftelse/page";
import SessionsPage from "../konto/sessioner/page";
import { deviceOf } from "@/lib/deviceName";
import { installFakePasskeys } from "@/lib/__tests__/fakePasskeys";

vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
vi.mock("@/components/BackLink", () => ({ BackLink: ({ children }: { children: ReactNode }) => <a href="/indstillinger/konto">{children}</a> }));
const me = vi.hoisted(() => ({ email: "a@example.org", hasPassword: true }));
vi.mock("@/lib/hooks/useCurrentUser", () => ({ useMe: () => ({ data: me }) }));
vi.mock("@/lib/hooks/useLogout", () => ({ useLogout: () => vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => "/" }));

/** OSO-2225: Indstillinger > Konto > Totrinsbekræftelse and Aktive sessioner. */
const meta = { requestId: "req_test" };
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
  http.get("/api/v1/sessions", () =>
    HttpResponse.json({
      data: [
        { id: 1, createdAt: "2026-12-01T10:00:00Z", lastSeenAt: null, expiresAt: "2027-12-01T10:00:00Z", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15", ipAddress: null, isCurrent: true, can: { revoke: true } },
        { id: 2, createdAt: "2026-11-01T10:00:00Z", lastSeenAt: null, expiresAt: "2027-11-01T10:00:00Z", userAgent: "Theta-app/1.0.15", ipAddress: "192.0.2.1", isCurrent: false, can: { revoke: true } },
      ].filter((session) => session.isCurrent || (!revoked.includes("others") && !revoked.includes(String(session.id)))),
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
  vi.unstubAllEnvs();
  server.resetHandlers();
  me.hasPassword = true;
  revoked = [];
});
afterAll(() => server.close());

function wrap(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const SETUP = "/indstillinger/totrinsbekraeftelse/opsaet?redirect=%2Findstillinger%2Fkonto%2Ftotrinsbekraeftelse";

beforeEach(() => {
  // Passkeys are off on the site (v1); these tests switch them on (lib/webauthn.ts).
  vi.stubEnv("NEXT_PUBLIC_THETA_PASSKEYS", "1");
});

describe("Totrinsbekræftelse in settings", () => {
  it("turns it on in the setup, which comes back here", async () => {
    render(wrap(<TwoStepSettingsPage />));
    expect(await screen.findByRole("link", { name: "Slå totrinsbekræftelse til" })).toHaveAttribute("href", SETUP);
  });

  it("adds a method in the setup while it is on", async () => {
    const browser = installFakePasskeys();
    server.use(http.get("/api/v1/me/two-step", () => HttpResponse.json({ data: on, meta })));
    render(wrap(<TwoStepSettingsPage />));
    expect(await screen.findByRole("link", { name: "Tilføj en metode" })).toHaveAttribute("href", SETUP);
    browser.remove();
  });

  it("has nothing to add with an app already, in a browser without passkeys", async () => {
    server.use(http.get("/api/v1/me/two-step", () => HttpResponse.json({ data: on, meta })));
    render(wrap(<TwoStepSettingsPage />));
    expect(await screen.findByRole("heading", { name: "Dine metoder" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Tilføj en metode" })).toBeNull();
  });

  it("says it cannot be turned on yet for somebody who may not", async () => {
    server.use(http.get("/api/v1/me/two-step", () => HttpResponse.json({ data: { ...off, mayEnrol: false }, meta })));
    render(wrap(<TwoStepSettingsPage />));
    expect(await screen.findByText("Totrinsbekræftelse kan ikke slås til endnu.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Slå totrinsbekræftelse til" })).toBeNull();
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

  it("shows new recovery codes once, with ways to keep them, and takes the focus back to their heading", async () => {
    server.use(
      http.get("/api/v1/me/two-step", () => HttpResponse.json({ data: on, meta })),
      http.post("/api/v1/me/two-step/recovery-codes", () => HttpResponse.json({ data: { recoveryCodes: codes }, meta }, { status: 201 })),
    );
    render(wrap(<TwoStepSettingsPage />));
    fireEvent.click(await screen.findByRole("button", { name: "Lav nye reservekoder" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Lav nye" }));
    const list = await screen.findByRole("list", { name: "Dine reservekoder" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(10);
    for (const name of ["Kopiér", "Gem fil", "Udskriv"]) expect(screen.getByRole("button", { name })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Jeg har gemt dem" }));
    await waitFor(() => expect(screen.getByRole("heading", { name: "Reservekoder" })).toHaveFocus());
  });
});

describe("Aktive sessioner", () => {
  it("returns focus to the heading when the signed-out device disappears", async () => {
    render(wrap(<SessionsPage />));
    expect(await screen.findByText("Safari på Mac")).toBeInTheDocument();
    expect(screen.getByText("Denne enhed")).toBeInTheDocument();
    const signOut = screen.getByRole("button", { name: "Log ud på Theta-appen" });
    signOut.focus();
    fireEvent.click(signOut);
    await waitFor(() => expect(signOut).not.toBeInTheDocument());
    expect(revoked).toEqual(["2"]);
    expect(screen.getByRole("heading", { name: "Aktive sessioner" })).toHaveFocus();
  });

  it("signs out every other device after confirmation", async () => {
    render(wrap(<SessionsPage />));
    await screen.findByText("Safari på Mac");
    const signOutOthers = screen.getByRole("button", { name: "Log ud alle andre steder" });
    signOutOthers.focus();
    fireEvent.click(signOutOthers);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Log ud alle andre steder" }));
    await waitFor(() => expect(screen.queryByText("Theta-appen")).not.toBeInTheDocument());
    expect(revoked).toEqual(["others"]);
    expect(signOutOthers).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Aktive sessioner" })).toHaveFocus();
    expect(screen.getByText("Denne enhed")).toBeInTheDocument();
  });

  it("names a device from its browser and system, and falls back to the raw string", () => {
    expect(deviceOf("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 CriOS/131.0 Mobile/15E148 Safari/604.1")).toEqual({ browser: "Chrome", system: "iPhone", app: false });
    expect(deviceOf("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 Edg/131.0")).toEqual({ browser: "Edge", system: "Windows", app: false });
    expect(deviceOf("curl/8.0")).toEqual({ browser: null, system: null, app: false });
  });
});
