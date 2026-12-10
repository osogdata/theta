import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import ConversationInviteClient from "../ConversationInviteClient";

/**
 * A group conversation's invitation link — OSO-1713. What a holder of the
 * link may see (D9: the chat's name, who invited, how many), and each reader's
 * way in: a guest's two ways, join, already in, kept until verified, full,
 * dead. The sign-up's round trip is `opret-konto`'s (OpenSignup.test).
 */

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useParams: () => ({ token: "tok" }),
  usePathname: () => "/invitationer/samtale/tok",
}));

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => {
  router.push.mockClear();
  router.replace.mockClear();
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const meta = { requestId: "req_test" };
const avatar = { small: "", medium: "", large: "" };
const problem = (code: string, status: number) =>
  HttpResponse.json({ error: { code, message: "Nej.", fields: null, retryAfter: null }, meta }, { status });

const LINK = {
  conversationName: "Fredagsholdet" as string | null,
  inviter: { name: "Anna Andersen", avatar },
  participantCount: 4,
  alreadyParticipant: false,
  conversationId: null as number | null,
};

function linkRoute(link: Partial<typeof LINK> | null = {}) {
  return http.get("/api/v1/conversation-invite-links/token/:token", () =>
    link ? HttpResponse.json({ data: { ...LINK, ...link }, meta }) : problem("notFound", 404),
  );
}

/** `unverified`: verification is required and this account has none (OSO-1577). */
function meRoute(signedIn: boolean, unverified = false) {
  const verification = { enforced: unverified, isVerified: !unverified, enforcedAt: null };
  return http.get("/api/v1/me", () => HttpResponse.json({ data: signedIn ? { id: 7, name: "Bo", verification } : null, meta }));
}

function joinRoute(answer: () => Response) {
  return http.post("/api/v1/conversation-invite-links/token/:token/join", answer);
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return render(<ConversationInviteClient />, { wrapper });
}

describe("a group conversation's invitation link", () => {
  const heading = (chat: string) => screen.findByRole("heading", { name: `Du er blevet inviteret til ${chat}` });

  it("shows a guest the chat, who invited and how many, and the two ways in", async () => {
    server.use(linkRoute(), meRoute(false));
    renderPage();

    expect(await heading("gruppesamtalen Fredagsholdet")).toBeTruthy();
    expect(screen.getByText("Inviteret af")).toBeTruthy();
    expect(screen.getByText("Anna Andersen")).toBeTruthy();
    expect(screen.getByText("4 personer er med i samtalen.")).toBeTruthy();
    // Someone with an account signs in and comes back here.
    expect(screen.getByRole("link", { name: "Log ind på Theta" }).getAttribute("href")).toBe(
      "/login/log-ind?redirect=%2Finvitationer%2Fsamtale%2Ftok",
    );
    // Someone without makes one in the ordinary sign-up, which joins through this link.
    expect(screen.getByRole("link", { name: "Ny på Theta? Opret konto" }).getAttribute("href")).toBe(
      "/login/opret-konto?samtale=tok",
    );
    // No form of its own, and nothing to join as nobody.
    expect(screen.queryByLabelText("E-mail")).toBeNull();
    expect(screen.queryByRole("button", { name: "Gå med i samtalen" })).toBeNull();
  });

  it("calls an unnamed chat a group conversation", async () => {
    server.use(linkRoute({ conversationName: null, participantCount: 1 }), meRoute(false));
    renderPage();
    expect(await heading("en gruppesamtale")).toBeTruthy();
    expect(screen.getByText("1 person er med i samtalen.")).toBeTruthy();
  });

  it("seats somebody signed in and goes into the chat", async () => {
    server.use(linkRoute(), meRoute(true), joinRoute(() => HttpResponse.json({ data: { conversationId: 45 }, meta })));
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Gå med i samtalen" }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/beskeder/45"));
    // Verified, or verification not required: nothing about MitID, and no guest's links.
    expect(screen.queryByText("Samtalen kræver, at du er verificeret")).toBeNull();
    expect(screen.queryByRole("link", { name: "Log ind på Theta" })).toBeNull();
  });

  it("sends somebody already in the chat straight to it", async () => {
    server.use(linkRoute({ alreadyParticipant: true, conversationId: 45 }), meRoute(true));
    renderPage();
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/beskeder/45"));
    expect(screen.queryByRole("button", { name: "Gå med i samtalen" })).toBeNull();
  });

  it("tells somebody not verified so before they press, and then that the seat is kept, with MitID back to this page", async () => {
    server.use(linkRoute(), meRoute(true, true), joinRoute(() => problem("joinHeld", 403)));
    renderPage();

    // Said first, with MitID's way to `/verificer` and back; joining still works.
    expect(await screen.findByText("Samtalen kræver, at du er verificeret")).toBeTruthy();
    const mitidLinks = () => screen.getAllByRole("link").filter((a) => a.getAttribute("href")?.startsWith("/verificer"));
    expect(mitidLinks().map((a) => a.getAttribute("href"))).toEqual([
      "/verificer?return=%2Finvitationer%2Fsamtale%2Ftok&navn=ja",
      "/verificer?return=%2Finvitationer%2Fsamtale%2Ftok&navn=nej",
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Gå med i samtalen" }));
    expect(await screen.findByText("Din plads i samtalen er gemt")).toBeTruthy();
    expect(screen.getByText("Du kommer med i samtalen, så snart du er verificeret med MitID.")).toBeTruthy();
    // The ask has been answered by the notice: one MitID choice, not two.
    expect(screen.queryByText("Samtalen kræver, at du er verificeret")).toBeNull();
    expect(mitidLinks().map((a) => a.getAttribute("href"))).toEqual([
      "/verificer?return=%2Finvitationer%2Fsamtale%2Ftok&navn=ja",
      "/verificer?return=%2Finvitationer%2Fsamtale%2Ftok&navn=nej",
    ]);
    expect(screen.queryByRole("button", { name: "Gå med i samtalen" })).toBeNull();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("says a full conversation is full, naming nobody", async () => {
    server.use(linkRoute(), meRoute(true), joinRoute(() => problem("validationFailed", 422)));
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Gå med i samtalen" }));
    expect(await screen.findByRole("heading", { name: "Samtalen er fuld" })).toBeTruthy();
    expect(screen.getByText("Du kan ikke komme med lige nu. Skriv til den, der inviterede dig.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Gå med i samtalen" })).toBeNull();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("shows the dead-link page when the join is refused as one, naming nobody", async () => {
    server.use(linkRoute(), meRoute(true), joinRoute(() => problem("notFound", 404)));
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Gå med i samtalen" }));
    expect(await screen.findByRole("heading", { name: "Ugyldigt link" })).toBeTruthy();
    expect(screen.queryByText(/Anna|Fredagsholdet/)).toBeNull();
  });

  it("says a dead link no longer works, naming nothing, with no way in", async () => {
    server.use(linkRoute(null), meRoute(false));
    renderPage();

    expect(await screen.findByRole("heading", { name: "Ugyldigt link" })).toBeTruthy();
    expect(screen.getByText("Linket virker ikke længere. Spørg den, der sendte det til dig, om et nyt.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Ny på Theta? Opret konto" })).toBeNull();
  });
});
