import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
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
}));

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const meta = { requestId: "req_test" };
const avatar = { small: "", medium: "", large: "" };

const OPEN = { id: 11, slug: "11", name: "Cykelklubben", privacyLevel: "public_group", coverImageUrl: null };
const CLOSED = { id: 12, slug: "12", name: "Strikkeholdet", privacyLevel: "private_group", coverImageUrl: null };

function linkRoute(status = 200) {
  return http.get("/api/v1/personal-invite-links/token/:token", () =>
    status === 200
      ? HttpResponse.json({ data: { inviter: { name: "Mette Hansen", avatar }, groups: [OPEN, CLOSED] }, meta })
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
  it("shows a stranger who invited them, the groups, the signup and the app", async () => {
    let registered: unknown = null;
    server.use(
      linkRoute(),
      meRoute(false),
      http.post("/api/v1/personal-invite-links/token/:token/registrations", async ({ request }) => {
        registered = await request.json();
        return HttpResponse.json({ data: null, meta }, { status: 202 });
      }),
    );
    renderPage();

    expect(await screen.findByText("Mette Hansen har inviteret dig til Theta")).toBeTruthy();
    expect(screen.getByText("Cykelklubben")).toBeTruthy();
    expect(screen.getByText("Privat gruppe")).toBeTruthy();
    // Display only: a stranger signs up first.
    expect(screen.queryByRole("button", { name: /Bliv medlem|Ansøg/ })).toBeNull();
    expect(screen.getByRole("link", { name: "App Store" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Google Play" })).toBeTruthy();
    // Someone with an account is told so before the signup form (OSO-1055).
    const login = screen.getByRole("link", { name: "Log ind" });
    expect(login.getAttribute("href")).toBe("/login/log-ind?redirect=%2Finvitationer%2Fpersonlig%2Ftok");
    expect(login.compareDocumentPosition(screen.getByLabelText("E-mail")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // OSO-1390: how the information is handled, said where the account is made.
    const policy = screen.getByRole("link", { name: "privatlivspolitik" });
    expect(policy.getAttribute("href")).toBe("/privatlivspolitik");
    expect(policy.parentElement!.textContent).toBe("Når du opretter en konto, accepterer du vores vilkår for brug, og vi behandler dine oplysninger som beskrevet i vores privatlivspolitik.");

    fireEvent.change(screen.getByLabelText("Fornavn(e)"), { target: { value: "Ny" } });
    fireEvent.change(screen.getByLabelText("Efternavn(e)"), { target: { value: "Person" } });
    fireEvent.change(screen.getByLabelText("E-mail"), { target: { value: "ny@example.com" } });
    fireEvent.click(screen.getByLabelText("Jeg er fyldt 18 år"));
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));

    expect(await screen.findByText("Tjek din mail")).toBeTruthy();
    expect(registered).toEqual({ firstName: "Ny", lastName: "Person", email: "ny@example.com", confirmedAdult: true });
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

  it("does not claim a mail was sent when the link died before the form was sent", async () => {
    server.use(
      linkRoute(),
      meRoute(false),
      http.post("/api/v1/personal-invite-links/token/:token/registrations", () =>
        HttpResponse.json({ error: { code: "notFound", message: "Findes ikke.", fields: null, retryAfter: null }, meta }, { status: 404 }),
      ),
    );
    renderPage();
    fireEvent.change(await screen.findByLabelText("Fornavn(e)"), { target: { value: "Bo" } });
    fireEvent.change(screen.getByLabelText("Efternavn(e)"), { target: { value: "Bendtsen" } });
    fireEvent.change(screen.getByLabelText("E-mail"), { target: { value: "bo@example.org" } });
    fireEvent.click(screen.getByLabelText("Jeg er fyldt 18 år"));
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));

    expect((await screen.findByRole("alert")).textContent).toBe("Linket virker ikke længere.");
    expect(screen.queryByText("Tjek din mail")).toBeNull();
  });

  it("says a dead link no longer works, naming nobody", async () => {
    server.use(linkRoute(404), meRoute(false));
    renderPage();

    await waitFor(() => expect(screen.getByText("Ugyldigt link")).toBeTruthy());
    expect(screen.queryByText(/Mette/)).toBeNull();
  });
});
