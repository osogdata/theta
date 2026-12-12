import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import { setKeptJoins, setVerificationRule } from "@/lib/verificationSheet";

/**
 * THE OPEN INVITATION LINK, FROM THE OUTSIDE — OSO-409
 *
 * The landing page is the only screen in the app a total stranger is meant to
 * reach on purpose, so what it says is a security surface, not just copy:
 *
 *  1. NO ACCOUNT IS MADE HERE. Since open sign-up (2026-12-02) a guest is
 *     sent to the ordinary sign-up, which joins the group through the link
 *     once the account exists (`/login/opret-konto?link=…`), or to the login
 *     and back. The page itself takes no name, no address, no password.
 *  2. A REVOKED LINK NAMES NO GROUP. Revoked and never-existed are one 404,
 *     and the screen must not name the group it used to point at.
 */

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn() }),
  useParams: () => ({ token: "t0ken" }),
  usePathname: () => "/invitationer/link/t0ken",
}));

import InviteLinkClient from "../[token]/InviteLinkClient";

const posts: string[] = [];
let linkStatus = 200;
let signedIn = false;
/** `Me.verification`; `null` leaves it out of `/me`. */
let verification: { isVerified: boolean; method: null; requiredFrom: string; enforced: boolean } | null = null;
let link: Record<string, unknown> = {};

const LINK = {
  groupName: "Grøn Gade",
  groupSlug: "42",
  groupId: 42,
  groupPrivacyLevel: "private_group",
  groupCoverImageUrl: null,
  groupDescriptionHtml: null,
  inviter: null,
  alsoJoins: [],
  parentRequired: null,
};

const server = setupServer(
  http.get("*/api/v1/me", () =>
    signedIn
      ? HttpResponse.json({
          data: {
            id: 7,
            name: "Med Lem",
            email: "med@example.com",
            avatarUrl: null,
            unreadNotifications: 0,
            unreadMessages: 0,
            pendingMessageRequests: 0,
            isStaff: false,
            can: {},
            ...(verification ? { verification } : {}),
          },
          meta: { requestId: "r" },
        })
      : HttpResponse.json({ data: null, meta: { requestId: "r" } }),
  ),
  http.get("*/api/v1/invite-links/token/t0ken", () =>
    linkStatus === 200
      ? HttpResponse.json({ data: { ...LINK, ...link }, meta: { requestId: "r" } })
      : HttpResponse.json(
          { type: "about:blank", title: "Not found", status: 404, code: "notFound" },
          { status: 404, headers: { "content-type": "application/problem+json" } },
        ),
  ),
  http.post("*/api/v1/invite-links/token/t0ken/registrations", () => {
    posts.push("registrations");
    return HttpResponse.json({ data: null, meta: { requestId: "r" } }, { status: 202 });
  }),
  http.post("*/api/v1/invite-links/token/t0ken/join", () => {
    posts.push("join");
    return HttpResponse.json({
      data: { group: { id: 42, slug: "42", name: "Grøn Gade" } },
      meta: { requestId: "r" },
    });
  }),
);

beforeAll(() => server.listen({ onUnhandledRequest: "bypass" }));
afterEach(() => {
  server.resetHandlers();
  posts.length = 0;
  linkStatus = 200;
  signedIn = false;
  verification = null;
  link = {};
  setVerificationRule(undefined);
  setKeptJoins([]);
  push.mockClear();
});
afterAll(() => server.close());

let queryClient: QueryClient;
beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

async function renderPage() {
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(<InviteLinkClient />, { wrapper });
  });
  return result;
}

const hero = () => screen.findByRole("heading", { name: /Du er blevet inviteret til\s*Grøn Gade/ });

describe("den åbne invitationslink-side", () => {
  it("never asks a stranger for a password, nor for anything else", async () => {
    /**
     * The pre-hijack guard, pinned as a property of the SCREEN. A password
     * accepted here would be a credential chosen by whoever holds the link,
     * for an account bound to an address they do not own. With open sign-up
     * the page asks for nothing at all: the ordinary sign-up proves the
     * address with a mailed code before the account exists.
     */
    await renderPage();
    await hero();

    expect(document.querySelector('input[type="password"]')).toBeNull();
    expect(screen.queryByLabelText(/Adgangskode/)).not.toBeInTheDocument();
    expect(document.querySelector("input, form")).toBeNull();
    expect(posts).toEqual([]);
  });

  it("offers a guest the login and back, or the sign-up that joins through this link", async () => {
    await renderPage();
    await hero();

    expect(screen.getByRole("link", { name: "Log ind på Theta" })).toHaveAttribute(
      "href",
      "/login/log-ind?redirect=%2Finvitationer%2Flink%2Ft0ken",
    );
    expect(screen.getByRole("link", { name: "Ny på Theta? Opret konto" })).toHaveAttribute(
      "href",
      "/login/opret-konto?link=t0ken",
    );
    // Nothing to press here: the join waits for an account.
    expect(screen.queryByRole("button", { name: "Bliv medlem" })).not.toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });

  it("lets a public group be visited first, carrying the invitation there (2026-12-12)", async () => {
    link = { groupPrivacyLevel: "public_group" };
    await renderPage();
    await hero();
    expect(screen.getByRole("link", { name: "Besøg gruppen først" })).toHaveAttribute("href", "/grupper/42?invitation=t0ken");
  });

  it("offers no visit when joining also joins a parent: a members-only sub-group's page is closed to them", async () => {
    link = { groupPrivacyLevel: "public_group", alsoJoins: [{ id: 41, slug: "41", name: "Hele gaden" }] };
    await renderPage();
    await hero();
    expect(screen.queryByRole("link", { name: "Besøg gruppen først" })).not.toBeInTheDocument();
  });

  it("offers no visit to a private group: a stranger would see only what this page shows", async () => {
    await renderPage();
    await hero();
    expect(screen.queryByRole("link", { name: "Besøg gruppen først" })).not.toBeInTheDocument();
  });

  it("says who invited you, beside their picture", async () => {
    link = { inviter: { name: "Bodil Berg", avatar: { small: "/a/s.png", medium: "/a/m.png", large: "/a/l.png" } } };
    await renderPage();
    await hero();

    const line = screen.getByText("Inviteret af").closest("p")!;
    // The gap between the two is the layout's (`gap-1`), not a space.
    expect(line).toHaveTextContent(/^Inviteret af\s*Bodil Berg$/);
    expect(line.querySelector("img")).toHaveAttribute("src", "/a/s.png");
  });

  it("names nobody when the link names no inviter", async () => {
    await renderPage();
    await hero();
    expect(screen.queryByText("Inviteret af")).not.toBeInTheDocument();
  });

  it("shows the group's picture, or its initials when it has none", async () => {
    link = { groupCoverImageUrl: "/covers/groen.jpg" };
    const { unmount } = await renderPage();
    await hero();
    expect(document.querySelector('img[src="/covers/groen.jpg"]')).not.toBeNull();
    unmount();

    link = { groupCoverImageUrl: null };
    queryClient.clear();
    await renderPage();
    await hero();
    expect(document.querySelector('img[src="/covers/groen.jpg"]')).toBeNull();
    // The tile: the group's initials on its colour, hidden from a screen reader beside the heading.
    expect(screen.getByText("GG")).toHaveAttribute("aria-hidden", "true");
  });

  it("offers a signed-in reader one button, and routes into the group", async () => {
    signedIn = true;
    await renderPage();

    await hero();
    expect(screen.queryByText("Bliv medlem af Grøn Gade")).not.toBeInTheDocument();
    expect(screen.queryByText(/logget ind som/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Log ind på Theta" })).not.toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Bliv medlem" }));
    });

    expect(await screen.findByText("Velkommen!")).toBeInTheDocument();
    expect(posts).toEqual(["join"]);
    // It waits for the click (WCAG 2.2.1).
    expect(screen.getByRole("link", { name: "Gå til Grøn Gade" })).toHaveAttribute("href", "/grupper/42");
    expect(push).not.toHaveBeenCalled();
  });

  it("asks a signed-in reader who is not verified for MitID, while verification is required", async () => {
    signedIn = true;
    verification = { isVerified: false, method: null, requiredFrom: "2027-01-15", enforced: true };
    await renderPage();
    await hero();

    expect(await screen.findByText("Gruppen kræver du er verificeret")).toBeInTheDocument();
    // MitID's way in opens the choice ("med navn" or "uden navn"), the verification sheet.
    expect(screen.getByRole("button", { name: "Bekræft, at du er dig, med MitID" })).toBeInTheDocument();
    // The join still works: it is kept until they are verified.
    expect(screen.getByRole("button", { name: "Bliv medlem" })).toBeEnabled();
  });

  it("asks nobody for MitID before verification is required", async () => {
    signedIn = true;
    verification = { isVerified: false, method: null, requiredFrom: "2027-01-15", enforced: false };
    await renderPage();
    await screen.findByRole("button", { name: "Bliv medlem" });
    expect(screen.queryByText("Gruppen kræver du er verificeret")).not.toBeInTheDocument();
  });

  it("asks a verified reader for nothing more", async () => {
    signedIn = true;
    verification = { isVerified: true, method: null, requiredFrom: "2027-01-15", enforced: true };
    await renderPage();
    await screen.findByRole("button", { name: "Bliv medlem" });
    expect(screen.queryByText("Gruppen kræver du er verificeret")).not.toBeInTheDocument();
  });

  it("says a join kept from an earlier visit is kept, instead of offering it again (OSO-1577)", async () => {
    signedIn = true;
    verification = { isVerified: false, method: null, requiredFrom: "2027-01-15", enforced: true };
    setKeptJoins(["42"]);
    await renderPage();
    await hero();

    expect(await screen.findByRole("status")).toHaveTextContent("Dit ønske om at blive medlem er gemt");
    expect(screen.queryByRole("button", { name: "Bliv medlem" })).not.toBeInTheDocument();
    expect(screen.queryByText("Gruppen kræver du er verificeret")).not.toBeInTheDocument();
  });

  it("names no group when the link has been revoked", async () => {
    linkStatus = 404;
    await renderPage();

    expect(await screen.findByText("Ugyldigt link")).toBeInTheDocument();
    // Revoking took the group's name away with it.
    expect(screen.queryByText(/Grøn Gade/)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Ny på Theta? Opret konto" })).not.toBeInTheDocument();
  });
});
