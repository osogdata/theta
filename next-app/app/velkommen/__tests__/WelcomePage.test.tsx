import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import WelcomePage from "../page";
import { setVerificationRule, verificationSheetView } from "@/lib/verificationSheet";

/**
 * The welcome screen — OSO-974, spec §2: the inviter, their link's groups with
 * Bliv medlem / Ansøg, a way into search and the directory, on to the feed.
 * Shown once: it stamps itself the moment it is shown, and it does not empty
 * under the newcomer when they join a group from it.
 */

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace, push }), usePathname: () => "/velkommen" }));
vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
let welcome = true;
let twoStepOffer = false;
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  meKey: ["v1", "me"],
  useMe: () => ({ data: { id: 7, name: "Ny", welcome, twoStepOffer }, isLoading: false, isPending: false, isError: false }),
}));
const push = vi.fn();

const meta = { requestId: "req_test" };
const avatar = { small: "", medium: "", large: "" };
let seen = 0;

const server = setupServer(
  http.get("/api/v1/me/welcome", () =>
    HttpResponse.json({
      data: {
        inviter: { name: "Mette Hansen", avatar },
        groups: [{ id: 11, slug: "11", name: "Cykelklubben", privacyLevel: "public_group", coverImageUrl: null }],
      },
      meta,
    }),
  ),
  http.post("/api/v1/me/welcome/seen", () => {
    seen += 1;
    return new HttpResponse(null, { status: 204 });
  }),
  http.get("/api/v1/me", () => HttpResponse.json({ data: { id: 7, welcome: false }, meta })),
  http.get("/api/v1/groups/11", () =>
    HttpResponse.json({
      data: {
        id: 11, slug: "11", name: "Cykelklubben", privacyLevel: "public_group",
        requiresApproval: false, applicationQuestions: [], viewerMembership: null, can: { join: true },
      },
      meta,
    }),
  ),
  http.put("/api/v1/groups/11/membership", () =>
    HttpResponse.json({ data: { status: "active", role: "member" }, meta }, { status: 201 }),
  ),
);
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  cleanup();
  seen = 0;
  welcome = true;
  twoStepOffer = false;
  push.mockClear();
  setVerificationRule(undefined);
  replace.mockClear();
});
afterAll(() => server.close());

function renderWith(node: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}

describe("/velkommen", () => {
  it("shows the inviter, their groups and the ways on — and stamps itself once", async () => {
    renderWith(<WelcomePage />);

    expect(await screen.findByText("Mette Hansen inviterede dig")).toBeTruthy();
    expect(screen.getByText("Mette Hansen anbefaler disse grupper")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Søg i Theta" }).getAttribute("href")).toBe("/soeg");
    expect(screen.getByRole("link", { name: "Udforsk grupper" }).getAttribute("href")).toBe("/grupper");
    expect(screen.getByRole("link", { name: "Videre til forsiden" }).getAttribute("href")).toBe("/feed");
    // The stores, for a newcomer who signed up on the web — a section of its own.
    expect(screen.getByRole("heading", { level: 2, name: "Hent appen" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "App Store" }).getAttribute("href")).toBe("https://apps.apple.com/dk/app/id6815147326");
    expect(screen.getByRole("link", { name: "Google Play" }).getAttribute("href")).toBe("https://play.google.com/store/apps/details?id=dk.theta.app");

    // Joining from the screen changes the row, not the screen.
    fireEvent.click(await screen.findByRole("button", { name: "Bliv medlem af Cykelklubben" }));
    expect(await screen.findByText("Medlem")).toBeTruthy();
    expect(screen.getByText("Velkommen til Theta")).toBeTruthy();
    expect(screen.getByText("Cykelklubben")).toBeTruthy();
    expect(seen).toBe(1);
  });

  it("ends with Beskyt din konto for an account offered two-step: Spring over puts it off, then the feed", async () => {
    twoStepOffer = true;
    let dismissed = 0;
    server.use(
      http.post("/api/v1/me/two-step/offer/dismiss", () => {
        dismissed += 1;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderWith(<WelcomePage />);
    fireEvent.click(await screen.findByRole("button", { name: "Videre til forsiden" }));
    expect(screen.getByRole("heading", { level: 1, name: "Beskyt din konto" })).toBeTruthy();
    expect(screen.getByText(/^Sidste trin\./)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Slå totrinsbekræftelse til" }).getAttribute("href")).toBe(
      "/indstillinger/totrinsbekraeftelse/opsaet?redirect=%2Ffeed",
    );
    fireEvent.click(screen.getByRole("button", { name: "Spring over" }));
    await vi.waitFor(() => expect(push).toHaveBeenCalledWith("/feed"));
    expect(dismissed).toBe(1);
  });
});

/**
 * OSO-1577: once verification has a date it is the first thing a new person
 * is asked, prominent and theirs to skip, since reading along needs none.
 */
describe("/velkommen, once verification has a date", () => {
  it("asks with MitID first, naming the date, and goes on to the welcome on Kig dig omkring først", async () => {
    setVerificationRule({ isVerified: false, method: null, requiredFrom: "2027-01-15", enforced: false });
    renderWith(<WelcomePage />);
    expect(screen.getByRole("heading", { level: 1, name: "Bekræft, at du er dig" })).toBeTruthy();
    expect(screen.getByText(/Fra den 15\. januar 2027 skal du være verificeret/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "MitID Verificér med navn" }).getAttribute("href")).toBe("/verificer?return=%2Fvelkommen&navn=ja");
    fireEvent.click(screen.getByRole("radio", { name: "Bekræftet uden navn" }));
    expect(screen.getByRole("link", { name: "MitID Bekræft uden navn" }).getAttribute("href")).toBe("/verificer?return=%2Fvelkommen&navn=nej");
    expect(screen.queryByText("Velkommen til Theta")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Kig dig omkring først" }));
    expect(await screen.findByText("Velkommen til Theta")).toBeTruthy();
  });

  it("says it is needed now once the date has passed, and offers the meeting without MitID", () => {
    setVerificationRule({ isVerified: false, method: null, requiredFrom: "2027-01-15", enforced: true });
    renderWith(<WelcomePage />);
    expect(screen.getByText(/^Du skal være verificeret for at skrive/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Har du ikke MitID?" }));
    // The meeting request over the card, not the sheet that would repeat the card's text.
    const dialog = screen.getByRole("dialog", { name: "Bliv verificeret af Theta" });
    expect(within(dialog).getByRole("button", { name: "Send anmodning" })).toBeTruthy();
    expect(verificationSheetView()).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Luk" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says why in a dialog over the card, without leaving the page", () => {
    setVerificationRule({ isVerified: false, method: null, requiredFrom: "2027-01-15", enforced: true });
    renderWith(<WelcomePage />);
    fireEvent.click(screen.getByRole("button", { name: "Hvorfor skal jeg verificere mig?" }));
    const dialog = screen.getByRole("dialog", { name: "Hvorfor skal man overhovedet verificere sig?" });
    expect(within(dialog).getByText("Færre falske profiler")).toBeTruthy();
  });

  it("does not ask somebody already verified", async () => {
    setVerificationRule({ isVerified: true, method: null, requiredFrom: "2027-01-15", enforced: true });
    renderWith(<WelcomePage />);
    expect(await screen.findByText("Velkommen til Theta")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Kig dig omkring først" })).toBeNull();
  });
});
