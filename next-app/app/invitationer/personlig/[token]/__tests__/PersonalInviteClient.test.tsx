import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import PersonalInviteClient from "../PersonalInviteClient";

/**
 * A member's personal invitation link — OSO-454, spec §3.4. The three readers
 * the page has, and the one promise each makes:
 *
 *  · no account   -> who invited you and what they recommend, display only,
 *                    the signup form, and "Hent appen";
 *  · signed in    -> Bliv medlem / Ansøg per group through the ORDINARY join,
 *                    the row changing in place while the list stays;
 *  · a dead link  -> the generic "this link no longer works".
 */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useParams: () => ({ token: "tok" }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/invitationer/personlig/tok",
}));

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const meta = { requestId: "req_test" };
const avatar = { small: "", medium: "", large: "" };

const OPEN = { id: 11, slug: "11", name: "Cykelklubben", privacyLevel: "public_group", coverImageUrl: null };
const CLOSED = { id: 12, slug: "12", name: "Strikkeholdet", privacyLevel: "private_group", coverImageUrl: null };

function linkRoute(status = 200, message: string | null = null) {
  return http.get("/api/v1/personal-invite-links/token/:token", () =>
    status === 200
      ? HttpResponse.json({ data: { inviter: { name: "Mette Hansen", avatar }, message, groups: [OPEN, CLOSED] }, meta })
      : HttpResponse.json(
          { error: { code: "notFound", message: "Findes ikke.", fields: null, retryAfter: null }, meta },
          { status: 404 },
        ),
  );
}

function meRoute(signedIn: boolean) {
  return http.get("/api/v1/me", () =>
    HttpResponse.json({ data: signedIn ? { id: 7, name: "Ada", can: { invite: true } } : null, meta }),
  );
}

/** The group document each row reads its state from. */
function groupRoutes() {
  const doc = (g: typeof OPEN) => ({
    ...g,
    requiresApproval: g.privacyLevel !== "public_group",
    applicationQuestions: [],
    viewerMembership: null,
    can: { join: true },
  });
  return [
    http.get("/api/v1/groups/11", () => HttpResponse.json({ data: doc(OPEN), meta })),
    http.get("/api/v1/groups/12", () => HttpResponse.json({ data: doc(CLOSED), meta })),
    http.put("/api/v1/groups/:ref/membership", ({ params }) =>
      HttpResponse.json(
        { data: { status: params.ref === "11" ? "active" : "pending", role: "member" }, meta },
        { status: 201 },
      ),
    ),
  ];
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return render(<PersonalInviteClient />, { wrapper });
}

describe("a personal invitation link", () => {
  it("shows a stranger who invited them, the groups, the way to sign up and the app", async () => {
    server.use(linkRoute(), meRoute(false));
    renderPage();

    expect(await screen.findByText("Mette Hansen har inviteret dig til Theta")).toBeTruthy();
    expect(screen.getByText("Cykelklubben")).toBeTruthy();
    expect(screen.getByText("Privat gruppe")).toBeTruthy();
    // Display only: a stranger signs up first.
    expect(screen.queryByRole("button", { name: /Bliv medlem|Ansøg/ })).toBeNull();
    expect(screen.getByRole("link", { name: "App Store" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Google Play" })).toBeTruthy();
    const login = screen.getByRole("link", { name: "Log ind" });
    expect(login.getAttribute("href")).toBe("/login/log-ind?redirect=%2Finvitationer%2Fpersonlig%2Ftok");
    // The open sign-up's own page, with the link along (2026-12-04): no form here.
    const signUp = screen.getByRole("link", { name: "Opret konto" });
    expect(signUp.getAttribute("href")).toBe("/login/opret-konto?personlig=tok");
    expect(screen.queryByLabelText("E-mail")).toBeNull();
  });

  it("offers a signed-in member each group's own door, and keeps the list after a tap", async () => {
    server.use(linkRoute(), meRoute(true), ...groupRoutes());
    renderPage();

    expect(await screen.findByText("Mette Hansen anbefaler disse grupper")).toBeTruthy();
    const join = await screen.findByRole("button", { name: "Bliv medlem af Cykelklubben" });
    const apply = await screen.findByRole("button", { name: "Ansøg om at blive medlem af Strikkeholdet" });

    fireEvent.click(join);
    expect(await screen.findByText("Medlem")).toBeTruthy();
    // The button went away under the focus: the outcome is announced, and
    // focus lands on the row's new state rather than on <body>.
    expect(screen.getByText("Du er nu medlem af Cykelklubben").getAttribute("role")).toBe("status");
    expect(document.activeElement?.textContent).toContain("Medlem");
    fireEvent.click(apply);
    expect(await screen.findByText("Anmodning sendt")).toBeTruthy();
    // Both rows are still there: the page does not go anywhere on a join.
    expect(screen.getByText("Cykelklubben")).toBeTruthy();
    expect(screen.getByText("Strikkeholdet")).toBeTruthy();
  });

  it("shows the inviter's personal message under who invited them (2026-12-04)", async () => {
    server.use(linkRoute(200, "Kom med i cykelklubben!\nVi ses."), meRoute(false));
    renderPage();
    const message = await screen.findByText(/Kom med i cykelklubben!/);
    expect(message.textContent).toBe("Kom med i cykelklubben!\nVi ses.");
  });

  it("says a dead link no longer works, naming nobody", async () => {
    server.use(linkRoute(404), meRoute(false));
    renderPage();

    await waitFor(() => expect(screen.getByText("Ugyldigt link")).toBeTruthy());
    expect(screen.queryByText(/Mette/)).toBeNull();
  });
});

/**
 * KONTAKTER (OSO-2340, spec D4): a signed-in opener of somebody else's link
 * is offered to become their contact, above the groups.
 */
describe("a personal invitation link's contact offer", () => {
  function contactLink(contactState: "none" | "contact" | "own" | null) {
    let state = contactState;
    const accepted: string[] = [];
    const routes = [
      http.get("/api/v1/personal-invite-links/token/:token", () =>
        HttpResponse.json({ data: { inviter: { name: "Mette Hansen", avatar }, message: null, groups: [], contactState: state }, meta }),
      ),
      http.post("/api/v1/personal-invite-links/token/:token/contact", ({ params }) => {
        accepted.push(String(params.token));
        state = "contact";
        return new HttpResponse(null, { status: 204 });
      }),
    ];
    return { routes, accepted };
  }

  it("offers Accepter and Afvis, and Accepter makes you contacts", async () => {
    const { routes, accepted } = contactLink("none");
    server.use(...routes, meRoute(true));
    renderPage();

    expect(await screen.findByRole("heading", { name: "Mette Hansen vil gerne være din kontakt" })).toBeTruthy();
    // A finger's 44px, both.
    expect(screen.getByRole("button", { name: "Accepter" }).className).toContain("min-h-11");
    expect(screen.getByRole("button", { name: "Afvis" }).className).toContain("min-h-11");
    fireEvent.click(screen.getByRole("button", { name: "Accepter" }));
    const now = await screen.findByText("I er nu kontakter");
    expect(accepted).toEqual(["tok"]);
    // The buttons are gone: focus is on what replaced them.
    await waitFor(() => expect(document.activeElement).toBe(now));
    expect(screen.queryByRole("button", { name: "Accepter" })).toBeNull();
  });

  it("accepts once for a double click (S1)", async () => {
    const { routes, accepted } = contactLink("none");
    server.use(...routes, meRoute(true));
    renderPage();
    const accept = await screen.findByRole("button", { name: "Accepter" });
    // In one act: nothing is drawn between the two, as with a real double click.
    act(() => {
      accept.click();
      accept.click();
    });
    expect(await screen.findByText("I er nu kontakter")).toBeTruthy();
    expect(accepted).toEqual(["tok"]);
  });

  it("Afvis only hides the offer, and tells the server nothing", async () => {
    const { routes, accepted } = contactLink("none");
    server.use(...routes, meRoute(true));
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Afvis" }));
    expect(screen.queryByText("Mette Hansen vil gerne være din kontakt")).toBeNull();
    expect(accepted).toEqual([]);
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
    // The rest of the page stays.
    expect(screen.getByText("Mette Hansen har inviteret dig til Theta")).toBeTruthy();
  });

  it("says so when you are contacts (neutral: a brand-new account through the link is one too)", async () => {
    server.use(...contactLink("contact").routes, meRoute(true));
    renderPage();
    expect(await screen.findByText("I er kontakter")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Accepter" })).toBeNull();
  });

  it.each(["own", null] as const)("offers nothing for %s", async (state) => {
    server.use(...contactLink(state).routes, meRoute(true));
    renderPage();
    expect(await screen.findByText("Mette Hansen har inviteret dig til Theta")).toBeTruthy();
    expect(screen.queryByText(/vil gerne være din kontakt|kontakter/)).toBeNull();
  });

  it("says a refusal in the server's words", async () => {
    server.use(
      http.get("/api/v1/personal-invite-links/token/:token", () =>
        HttpResponse.json({ data: { inviter: { name: "Mette Hansen", avatar }, message: null, groups: [], contactState: "none" }, meta }),
      ),
      http.post("/api/v1/personal-invite-links/token/:token/contact", () =>
        HttpResponse.json(
          { error: { code: "validationFailed", message: "Det kan du ikke.", fields: null, retryAfter: null }, meta },
          { status: 422 },
        ),
      ),
      meRoute(true),
    );
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Accepter" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Det kan du ikke.");
  });
});
