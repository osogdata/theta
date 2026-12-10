// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { login } from "@/lib/api/session";
import { afterSignIn, noteOfferDue, offerDue, readTwoStepCode } from "@/lib/twoStep";
import { TwoStepOfferHost } from "@/components/TwoStepOfferHost";
import TwoStepOfferPage from "@/app/login/beskyt-din-konto/page";

vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
const nav = vi.hoisted(() => ({ replace: vi.fn(), pathname: "/feed", params: new URLSearchParams() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: nav.replace }),
  usePathname: () => nav.pathname,
  useSearchParams: () => nav.params,
}));
const me = vi.hoisted(() => ({ current: { id: 7, twoStepOffer: true } as { id: number; twoStepOffer: boolean } | null }));
vi.mock("@/lib/hooks/useCurrentUser", () => ({ useMe: () => ({ data: me.current }) }));

/** The setup redo (decisions 6 and 9): the offer after a sign-in, and the one code field's reading. */
const meta = { requestId: "req_test" };
let dismissed = 0;
let offered = true;
const server = setupServer(
  http.post("/api/v1/sessions", () =>
    HttpResponse.json(
      { data: { sessionId: 1, token: "t", expiresAt: "2027-01-01T10:00:00Z", twoStepRequired: false, user: { id: 7, twoStepOffer: offered } }, meta },
      { status: 201 },
    ),
  ),
  http.post("/api/v1/me/two-step/offer/dismiss", () => {
    dismissed += 1;
    return new HttpResponse(null, { status: 204 });
  }),
);
beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  dismissed = 0;
  offered = true;
  noteOfferDue(false);
  nav.replace.mockClear();
  nav.pathname = "/feed";
  nav.params = new URLSearchParams();
  me.current = { id: 7, twoStepOffer: true };
});
afterAll(() => server.close());

function wrap(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe("the one code field", () => {
  it("reads six digits, spaces or not, as the app's code, sent by themselves", () => {
    expect(readTwoStepCode("123 456")).toEqual({ method: "totp", code: "123456", complete: true });
    expect(readTwoStepCode("123-456")).toEqual({ method: "totp", code: "123456", complete: true });
    expect(readTwoStepCode(" 123456 ")).toEqual({ method: "totp", code: "123456", complete: true });
    expect(readTwoStepCode("12345")).toEqual({ method: "totp", code: "12345", complete: false });
  });

  it("reads anything else as a recovery code, sent with the button", () => {
    expect(readTwoStepCode(" abcde-fghij ")).toEqual({ method: "recoveryCode", code: "abcde-fghij", complete: false });
    expect(readTwoStepCode("12345-6")).toEqual({ method: "recoveryCode", code: "12345-6", complete: false });
    expect(readTwoStepCode("12 3456")).toEqual({ method: "recoveryCode", code: "123456", complete: false });
    expect(readTwoStepCode("1234567890")).toEqual({ method: "recoveryCode", code: "1234567890", complete: false });
    expect(readTwoStepCode("   ")).toBeNull();
  });
});

describe("the offer after a sign-in", () => {
  it("is noted by a sign-in whose Me offers it, and not by one that does not", async () => {
    await login("a@example.org", "hemmelig");
    expect(offerDue()).toBe(true);
    offered = false;
    await login("a@example.org", "hemmelig");
    expect(offerDue()).toBe(false);
  });

  it("sends a sign-in form straight to the offer, once, but never away from an app's consent", () => {
    noteOfferDue(true);
    expect(afterSignIn("/forbind/abc")).toBe("/forbind/abc");
    expect(offerDue()).toBe(true);
    expect(afterSignIn("/grupper/haven#opslag")).toBe("/login/beskyt-din-konto?redirect=%2Fgrupper%2Fhaven%23opslag");
    expect(afterSignIn("/grupper/haven")).toBe("/grupper/haven");
  });

  it("takes the first page after the sign-in to the offer, once, and comes back to it", () => {
    noteOfferDue(true);
    const { rerender } = render(wrap(<TwoStepOfferHost />));
    expect(nav.replace).toHaveBeenCalledWith("/login/beskyt-din-konto?redirect=%2Ffeed");
    expect(offerDue()).toBe(false);
    rerender(wrap(<TwoStepOfferHost />));
    expect(nav.replace).toHaveBeenCalledTimes(1);
  });

  it("waits behind a sign-in step and the welcome", () => {
    noteOfferDue(true);
    nav.pathname = "/velkommen";
    render(wrap(<TwoStepOfferHost />));
    expect(nav.replace).not.toHaveBeenCalled();
    expect(offerDue()).toBe(true);
  });

  it("offers, and Ikke nu puts it off and goes on", async () => {
    nav.params = new URLSearchParams("redirect=/grupper/haven");
    render(wrap(<TwoStepOfferPage />));
    expect(screen.getByRole("heading", { name: "Beskyt din konto" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Slå totrinsbekræftelse til" })).toHaveAttribute(
      "href",
      "/indstillinger/totrinsbekraeftelse/opsaet?redirect=%2Fgrupper%2Fhaven",
    );
    fireEvent.click(screen.getByRole("button", { name: "Ikke nu" }));
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/grupper/haven"));
    expect(dismissed).toBe(1);
  });

  it("goes straight on when the account is not offered it", () => {
    me.current = { id: 7, twoStepOffer: false };
    nav.params = new URLSearchParams("redirect=/feed");
    render(wrap(<TwoStepOfferPage />));
    expect(nav.replace).toHaveBeenCalledWith("/feed");
  });
});
