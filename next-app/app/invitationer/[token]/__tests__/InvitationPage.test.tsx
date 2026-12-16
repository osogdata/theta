import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import InvitationPage from "../page";
import { setVerificationRule } from "@/lib/verificationSheet";
import { useKeptJoinsSync } from "@/lib/hooks/useVerification";

/**
 * The app opens this page in its signed-in WebView (OSO-1055), where a page
 * that goes to /login logs the app out. So signed in, it never does: not for
 * an address with no account, not for an invitation to another account.
 *
 * Signed out (2026-12-02), it no longer sends the reader on to the sign-up
 * unseen: it shows the invitation and offers the two ways in, as links.
 */

const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => navigation,
  useParams: () => ({ token: "tok" }),
  usePathname: () => "/invitationer/tok",
}));

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  navigation.push.mockReset();
  navigation.replace.mockReset();
  setVerificationRule(undefined);
});
afterAll(() => server.close());

const meta = { requestId: "req_test" };

function routes({
  signedIn,
  isExistingUser,
  alreadyMember = false,
  groupDescriptionHtml = null,
  alsoJoins = [],
  accepted = null,
  groupCoverImageUrl = null,
  inviter = null,
  verification,
}: {
  signedIn: boolean;
  isExistingUser: boolean;
  alreadyMember?: boolean;
  groupDescriptionHtml?: string | null;
  alsoJoins?: { id: number; slug: string; name: string }[];
  /** The accept's answer; `null` is the refusal below. */
  accepted?: { alsoJoined: { id: number; slug: string; name: string }[] } | null;
  groupCoverImageUrl?: string | null;
  inviter?: { name: string; avatar: { small: string; medium: string; large: string } } | null;
  /** `Me.verification`, the rule `useVerificationGate` reads (OSO-1577). */
  verification?: { isVerified: boolean; method: null; requiredFrom: string; enforced: boolean };
}) {
  return [
    http.get("/api/v1/me", () =>
      HttpResponse.json({
        data: signedIn ? { id: 7, name: "Ada", badges: { unreadNotificationCount: 0, unreadConversationCount: 0 }, verification } : null,
        meta,
      }),
    ),
    http.get("/api/v1/invites/token/:token", () =>
      HttpResponse.json({
        data: {
          groupName: "Cykelklubben",
          groupSlug: "cykelklubben",
          groupDescriptionHtml,
          groupCoverImageUrl,
          inviter,
          email: "arbejde@example.dk",
          isExistingUser,
          createdAt: "2026-10-14T10:00:00Z",
          declinedAt: null,
          alreadyMember,
          alsoJoins,
        },
        meta,
      }),
    ),
    http.post("/api/v1/invites/token/:token/accept", () =>
      accepted
        ? HttpResponse.json({ data: { group: { id: 5, slug: "cykelklubben", name: "Cykelklubben" }, ...accepted }, meta })
        : HttpResponse.json(
            { error: { code: "forbidden", message: "Invitationen er til en anden e-mailadresse.", fields: null, retryAfter: null }, meta },
            { status: 403 },
          ),
    ),
  ];
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return render(<InvitationPage />, { wrapper });
}

describe("an email invitation", () => {
  it("shows a signed-out reader with no account the invitation, and both ways in", async () => {
    server.use(...routes({ signedIn: false, isExistingUser: false }));
    renderPage();

    expect(await screen.findByRole("heading", { name: /^Du er blevet inviteret til\s*Cykelklubben$/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Log ind på Theta" }).getAttribute("href")).toBe(
      "/login/log-ind?redirect=%2Finvitationer%2Ftok",
    );
    // The sign-up with the invitation's address filled in.
    expect(screen.getByRole("link", { name: "Ny på Theta? Opret konto" }).getAttribute("href")).toBe(
      "/login/opret-konto?invite=tok",
    );
    // Seen first, not skipped past: nothing moves on by itself.
    await new Promise((r) => setTimeout(r, 50));
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(navigation.push).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Accepter invitation" })).toBeNull();
  });

  it("offers only the sign-in for an invitation to an existing account", async () => {
    server.use(...routes({ signedIn: false, isExistingUser: true }));
    renderPage();

    expect((await screen.findByRole("link", { name: "Log ind på Theta" })).getAttribute("href")).toBe(
      "/login/log-ind?redirect=%2Finvitationer%2Ftok",
    );
    expect(screen.queryByRole("link", { name: "Ny på Theta? Opret konto" })).toBeNull();
  });

  it("says who invited you, and shows the group's picture", async () => {
    server.use(
      ...routes({
        signedIn: false,
        isExistingUser: false,
        groupCoverImageUrl: "/covers/cykel.jpg",
        inviter: { name: "Bodil Berg", avatar: { small: "/a/s.png", medium: "/a/m.png", large: "/a/l.png" } },
      }),
    );
    renderPage();

    const line = (await screen.findByText("Inviteret af")).closest("p")!;
    // The gap between the two is the layout's (`gap-1`), not a space.
    expect(line.textContent).toMatch(/^Inviteret af\s*Bodil Berg$/);
    expect(line.querySelector("img")?.getAttribute("src")).toBe("/a/s.png");
    expect(document.querySelector('img[src="/covers/cykel.jpg"]')).not.toBeNull();
  });

  it("names no inviter it was not given, and draws the group's tile without a picture", async () => {
    server.use(...routes({ signedIn: false, isExistingUser: false }));
    renderPage();

    await screen.findByRole("link", { name: "Log ind på Theta" });
    expect(screen.queryByText("Inviteret af")).toBeNull();
    expect(document.querySelector("img")).toBeNull();
    // A slug that is not a number still gets a tile (the guard in `InvitationHero`).
    expect(document.querySelector('span[aria-hidden="true"]')?.textContent).toMatch(/^C/);
  });

  it("offers a signed-in reader Accepter invitation and Nej tak, and says nothing about who they are", async () => {
    server.use(...routes({ signedIn: true, isExistingUser: true }));
    renderPage();

    expect(await screen.findByRole("button", { name: "Accepter invitation" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Nej tak" })).toBeTruthy();
    // The header says as whom; the page does not.
    expect(screen.queryByText(/logget ind som/i)).toBeNull();
    expect(screen.queryByRole("link", { name: "Log ind på Theta" })).toBeNull();
  });

  it("asks a signed-in reader who is not verified for MitID, while verification is required (OSO-1577)", async () => {
    server.use(
      ...routes({
        signedIn: true,
        isExistingUser: true,
        verification: { isVerified: false, method: null, requiredFrom: "2027-01-15", enforced: true },
      }),
    );
    renderPage();

    expect(await screen.findByText("Gruppen kræver du er verificeret")).toBeTruthy();
    // MitID's way in opens the choice ("med navn" or "uden navn"), the verification sheet.
    expect(screen.getByRole("button", { name: "Bekræft, at du er dig, med MitID" })).toBeTruthy();
    // Accepting still works: the join is kept until they are verified.
    expect((screen.getByRole("button", { name: "Accepter invitation" }) as HTMLButtonElement).disabled).toBe(false);
  });

  /**
   * OSO-1577: a join kept on an earlier visit. The open link already said so;
   * this page offered "Accepter invitation" again (2026-12-03).
   */
  it("says a join kept on an earlier visit is kept, instead of offering Accepter again", async () => {
    server.use(
      ...routes({
        signedIn: true,
        isExistingUser: true,
        verification: { isVerified: false, method: null, requiredFrom: "2027-01-15", enforced: true },
      }),
      http.get("/api/v1/me/verification", () =>
        HttpResponse.json({
          data: {
            isVerified: false, method: null, requiredFrom: "2027-01-15", enforced: true,
            mitIdVerifiedAt: null, thetaVerifiedAt: null, request: null, heldGroupCreations: [],
            heldJoins: [{ group: { id: 5, slug: "cykelklubben", name: "Cykelklubben" }, createdAt: "2026-12-03T09:00:00Z" }],
          },
          meta,
        }),
      ),
    );
    function KeptSync() {
      useKeptJoinsSync();
      return null;
    }
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <KeptSync />
        <InvitationPage />
      </QueryClientProvider>,
    );

    expect(await screen.findByRole("status")).toHaveTextContent("Dit ønske om at blive medlem er gemt");
    expect(screen.queryByRole("button", { name: "Accepter invitation" })).toBeNull();
    expect(screen.queryByText("Gruppen kræver du er verificeret")).toBeNull();
  });

  it("asks nobody else for MitID: not the verified, not before the date", async () => {
    for (const verification of [
      { isVerified: true, method: null, requiredFrom: "2027-01-15", enforced: true },
      { isVerified: false, method: null, requiredFrom: "2027-01-15", enforced: false },
    ]) {
      server.use(...routes({ signedIn: true, isExistingUser: true, verification }));
      const { unmount } = renderPage();
      await screen.findByRole("button", { name: "Accepter invitation" });
      expect(screen.queryByText("Gruppen kræver du er verificeret")).toBeNull();
      unmount();
    }
  });

  it("declines on Nej tak, and says so", async () => {
    const declined: string[] = [];
    server.use(
      ...routes({ signedIn: true, isExistingUser: true }),
      http.post("/api/v1/invites/token/:token/decline", ({ params }) => {
        declined.push(String(params.token));
        return HttpResponse.json({
          data: {
            groupName: "Cykelklubben",
            groupSlug: "cykelklubben",
            groupDescriptionHtml: null,
            email: null,
            isExistingUser: true,
            createdAt: "2026-10-14T10:00:00Z",
            declinedAt: "2026-10-28T10:00:00Z",
            alreadyMember: false,
          },
          meta,
        });
      }),
    );
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Nej tak" }));

    expect(await screen.findByRole("heading", { name: "Invitation afvist" })).toBeTruthy();
    expect(declined).toEqual(["tok"]);
  });

  it("signed in as another account, shows the server's refusal instead of going to /login", async () => {
    server.use(...routes({ signedIn: true, isExistingUser: false }));
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Accepter invitation" }));

    expect(
      await screen.findByText("Invitationen er til en anden e-mailadresse."),
    ).toBeTruthy();
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("sends a member who follows their own USED invitation again into the group (OSO-1211)", async () => {
    server.use(...routes({ signedIn: true, isExistingUser: true, alreadyMember: true }));
    renderPage();

    expect(await screen.findByRole("heading", { name: "Du er allerede medlem af Cykelklubben" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Gå til gruppen" }).getAttribute("href")).toBe("/grupper/cykelklubben");
    expect(screen.queryByRole("button", { name: "Accepter invitation" })).toBeNull();
  });

  it("shows the group's description before the invitee accepts (OSO-1233), folded when it is long", async () => {
    const rest = "Alle er velkomne. ".repeat(20).trim();
    const html = `<p>Vi cykler <strong>hver søndag</strong>. ${rest}</p>`;
    server.use(...routes({ signedIn: true, isExistingUser: true, groupDescriptionHtml: html }));
    renderPage();

    // Drawn as the group page draws it: the markdown's bold is bold.
    expect((await screen.findByText("hver søndag")).tagName).toBe("STRONG");
    expect(screen.getByRole("button", { name: "Accepter invitation" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Vis mere" }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("shows no description box for a group that has written none", async () => {
    server.use(...routes({ signedIn: true, isExistingUser: true }));
    renderPage();

    await screen.findByRole("button", { name: "Accepter invitation" });
    expect(screen.queryByRole("button", { name: "Vis mere" })).toBeNull();
  });

  it("keeps a folded description's links out of the tab order but its text readable; the dialog has them", async () => {
    const rest = "Alle er velkomne. ".repeat(20).trim();
    const html = `<p>${rest}</p><p><a href="https://example.dk/ruter">Ruterne</a></p>`;
    server.use(...routes({ signedIn: true, isExistingUser: true, groupDescriptionHtml: html }));
    renderPage();

    const folded = await screen.findByText("Ruterne", { selector: "a" });
    await vi.waitFor(() => expect(folded.tabIndex).toBe(-1));
    // Only the links go: the visible lines are still read out.
    expect(folded.closest("[inert]")).toBeNull();
    expect(screen.getByRole("link", { name: "Ruterne" })).toBe(folded);
    expect(screen.getByText(/Alle er velkomne/).closest("[inert], [aria-hidden='true']")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Vis mere" }));
    const inDialog = (await screen.findByRole("dialog")).querySelector("a");
    expect(inDialog?.tabIndex).toBe(0);
  });

  /**
   * A double click on Afvis (now Nej tak) sent two POSTs: the first declined, the second
   * found the invitation spent, and its error replaced the outcome with
   * "Noget gik galt" over live buttons (`mutate` keeps only the last call's
   * callbacks). One answer per invitation.
   */
  it("sends one decline for a double click, and ends declined", async () => {
    let posts = 0;
    server.use(
      ...routes({ signedIn: true, isExistingUser: true }),
      http.post("/api/v1/invites/token/:token/decline", () => {
        posts += 1;
        return posts === 1
          ? HttpResponse.json({
              data: {
                groupName: "Cykelklubben",
                groupSlug: "cykelklubben",
                groupDescriptionHtml: null,
                email: null,
                isExistingUser: true,
                createdAt: "2026-10-14T10:00:00Z",
                declinedAt: "2026-10-28T10:00:00Z",
                alreadyMember: false,
              },
              meta,
            })
          : HttpResponse.json(
              { error: { code: "gone", message: "Denne invitation er allerede brugt.", fields: null, retryAfter: null }, meta },
              { status: 410 },
            );
      }),
    );
    renderPage();

    const decline = await screen.findByRole("button", { name: "Nej tak" });
    // Both clicks before React renders `disabled`, as a quick double click does.
    act(() => {
      fireEvent.click(decline);
      fireEvent.click(decline);
    });

    expect(await screen.findByRole("heading", { name: "Invitation afvist" })).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(posts).toBe(1);
    expect(screen.queryByText("Noget gik galt. Prøv igen.")).toBeNull();
    // It stays until the click, which goes to the front page (WCAG 2.2.1).
    expect(screen.getByRole("link", { name: "Gå til forsiden" }).getAttribute("href")).toBe("/feed");
  });
});

// OSO-1495 (D9): an invitation into a members-only sub-group also joins its parents.
describe("an email invitation that also joins parent groups", () => {
  const horne = { id: 11, slug: "11", name: "Horne Land" };

  it("names the parents before the invitee accepts", async () => {
    server.use(...routes({ signedIn: true, isExistingUser: true, alsoJoins: [horne] }));
    renderPage();
    expect(await screen.findByText("Du bliver også medlem af Horne Land.")).toBeTruthy();
  });

  it("names every group joined, and waits for the click instead of moving on", async () => {
    server.use(...routes({ signedIn: true, isExistingUser: true, alsoJoins: [horne], accepted: { alsoJoined: [horne] } }));
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Accepter invitation" }));

    expect(await screen.findByText("Du er nu medlem af Cykelklubben og Horne Land.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Gå til Cykelklubben" }).getAttribute("href")).toBe("/grupper/cykelklubben");
    await act(() => new Promise((r) => setTimeout(r, 1700)));
    expect(navigation.push).not.toHaveBeenCalledWith("/grupper/cykelklubben");
  });

  it("waits for the click when no parent was joined too (WCAG 2.2.1)", async () => {
    server.use(...routes({ signedIn: true, isExistingUser: true, accepted: { alsoJoined: [] } }));
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Accepter invitation" }));
    expect((await screen.findByRole("link", { name: "Gå til Cykelklubben" })).getAttribute("href")).toBe("/grupper/cykelklubben");
    await act(() => new Promise((r) => setTimeout(r, 1700)));
    expect(navigation.push).not.toHaveBeenCalledWith("/grupper/cykelklubben");
  });

  // OSO-1577: `403 joinHeld`. Kept until the person is verified; not a refusal, and not a trip to /login.
  it("says an accepted invitation is kept until the person is verified", async () => {
    server.use(
      http.post("/api/v1/invites/token/:token/accept", () =>
        HttpResponse.json(
          { error: { code: "joinHeld", message: "Du bliver medlem, så snart du har verificeret din identitet.", fields: null, retryAfter: null }, meta },
          { status: 403 },
        ),
      ),
      ...routes({ signedIn: true, isExistingUser: true }),
    );
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Accepter invitation" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Dit ønske om at blive medlem er gemt");
    expect(screen.queryByRole("button", { name: "Accepter invitation" })).toBeNull();
    expect(navigation.push).not.toHaveBeenCalledWith(expect.stringContaining("/login"));
  });
});
