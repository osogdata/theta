// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import TwoStepPage from "../totrin/page";
import { forgetResume, pendingTwoStep, takeResume } from "@/lib/twoStep";

vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
vi.mock("@/lib/hooks/useLogout", () => ({ useLogout: () => vi.fn() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("redirect=/feed") }));

/**
 * OSO-2225 review r1: a community or event sign-up confirmed on a two-step
 * account is refused until the second step, so `/login/totrin` sends the kept
 * redeem again, exactly once, after a passing verify.
 */
const meta = { requestId: "req_test" };
const pending = {
  enabled: true,
  pending: true,
  methods: { totp: true, passkey: false, recoveryCode: true, mitid: false },
  factors: [],
  recoveryCodesLeft: 10,
  verifiedAt: null,
  mayEnrol: true,
  live: true,
};
const session = { sessionId: 1, token: "t", expiresAt: "2027-01-01T10:00:00Z", twoStepRequired: false, user: { id: 7 } };
let redeemed: unknown[] = [];
let state = pending;

const server = setupServer(
  http.get("/api/v1/me/two-step", () => HttpResponse.json({ data: state, meta })),
  http.post("/api/v1/two-step/verify", () => {
    state = { ...pending, pending: false };
    return HttpResponse.json({ data: { pending: false }, meta });
  }),
  http.post("/api/v1/group-creation-requests/redeem", async ({ request }) => {
    redeemed.push(await request.json());
    return HttpResponse.json({ data: { ...session, redirect: "/grupper/haven/inviter", group: { id: 1 } }, meta }, { status: 201 });
  }),
  http.post("/api/v1/event-signups/redeem", async ({ request }) => {
    redeemed.push(await request.json());
    return HttpResponse.json(
      { data: { ...session, redirect: "/begivenheder/9", outcome: "closed", requestPending: false }, meta },
      { status: 201 },
    );
  }),
);

const replace = vi.fn();
const assign = vi.fn();
beforeAll(() => {
  server.listen();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...window.location, replace, assign, pathname: "/opret-faellesskab/bekraeft/tok", search: "", origin: window.location.origin },
  });
});
afterEach(() => {
  server.resetHandlers();
  redeemed = [];
  state = pending;
  replace.mockClear();
  forgetResume();
});
afterAll(() => server.close());

function renderPage(children: ReactNode = <TwoStepPage />) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{children}</QueryClientProvider>);
}

async function pass() {
  fireEvent.change(await screen.findByLabelText("Kode fra godkendelsesappen"), { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
}

describe("/login/totrin with a kept redeem", () => {
  it("sends it again once after a passing verify, and goes where its answer says", async () => {
    void pendingTwoStep(undefined, { kind: "groupCreation", token: "tok" });
    renderPage();
    await pass();
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/grupper/haven/inviter"));
    expect(redeemed).toEqual([{ token: "tok" }]);
    expect(takeResume()).toBeNull();
  });

  it("brings an event sign-up that found sign-up closed back to its page to say so", async () => {
    window.location.pathname = "/tilmelding/tok";
    window.location.search = "?begivenhed=9";
    void pendingTwoStep(undefined, { kind: "eventSignup", token: "tok" });
    renderPage();
    await pass();
    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith("/tilmelding/tok?begivenhed=9&svar=lukket&til=%2Fbegivenheder%2F9"),
    );
    expect(redeemed).toEqual([{ token: "tok" }]);
  });

  it("forgets it when two-step was already passed somewhere else", async () => {
    void pendingTwoStep(undefined, { kind: "groupCreation", token: "tok" });
    state = { ...pending, pending: false };
    renderPage();
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/feed"));
    expect(redeemed).toEqual([]);
    expect(takeResume()).toBeNull();
  });
  it("offers MitID in the help to an account verified with it, and goes there with the way back (D7.2)", async () => {
    state = { ...pending, methods: { ...pending.methods, mitid: true } };
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Kan du ikke bruge din godkendelsesapp?" }));
    // Codes and MitID both above it.
    expect(screen.getByRole("heading", { name: "Har du ingen af delene?" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt med MitID" }));
    expect(assign).toHaveBeenCalledWith("/verificer?formaal=nulstil-totrin&return=%2Ffeed");
  });
});
