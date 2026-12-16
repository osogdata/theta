import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import SignupPage from "../page";
import { axeViolations } from "@/app/__tests__/axe/axe";

/**
 * OPEN SIGN-UP (2026-11-27): `/login/opret-konto` without an invitation asks
 * for the name, the address and a password, mails a code, and the code typed
 * back makes the account and lands on the feed.
 */

const routerReplace = vi.fn();
/** The page's query string: empty, or `?link=` from an open invitation link. */
const query = vi.hoisted(() => ({ value: "" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: routerReplace, back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(query.value),
  usePathname: () => "/login/opret-konto",
}));
vi.mock("@/lib/hooks/useConversations", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hooks/useConversations")>()),
  useMe: () => ({ data: null, isPending: false, isLoading: false, isError: false }),
}));
vi.mock("@/lib/hooks/useLogout", () => ({ useLogout: () => vi.fn() }));

const meta = { requestId: "req_test" };
const sent: Record<string, unknown>[] = [];
const redeemed: unknown[] = [];
let welcome = false;
/** Why the next refused code is refused (`fields[0].code`), or none: an older server. */
let refusal: string | null = null;
const server = setupServer(
  http.post("/api/v1/signup-requests", async ({ request }) => {
    sent.push((await request.json()) as Record<string, unknown>);
    return HttpResponse.json({ data: { request: `noegle-${sent.length}` }, meta }, { status: 202 });
  }),
  http.post("/api/v1/signup-requests/redeem-code", async ({ request }) => {
    const body = (await request.json()) as { code: string };
    redeemed.push(body);
    if (body.code !== "123456") {
      const fields = refusal ? [{ path: "code", code: refusal, message: "Serverens ord." }] : null;
      return HttpResponse.json(
        { error: { code: "invalidCredentials", message: "Nej.", fields, retryAfter: null }, meta },
        { status: 401 },
      );
    }
    return HttpResponse.json({
      data: {
        user: { id: 7, name: "Ada Lund", username: "7", locale: null, welcome },
        session: { sessionId: "s", token: "t", expiresAt: "2026-12-27T00:00:00Z" },
      },
      meta,
    });
  }),
);
beforeAll(() => server.listen({ onUnhandledRequest: "bypass" }));
afterEach(() => {
  server.resetHandlers();
  sent.length = 0;
  redeemed.length = 0;
  welcome = false;
  refusal = null;
  query.value = "";
  routerReplace.mockClear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "");
  vi.useRealTimers();
});
afterAll(() => server.close());

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return render(<SignupPage />, { wrapper });
}

/**
 * "Send igen" waits a minute after each mail. Only the clock and the ticking
 * interval are faked, so the requests and `waitFor` run as they do.
 */
function fakeClock() {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
}
function pastCooldown() {
  act(() => vi.advanceTimersByTime(61_000));
}

async function fillAndSend() {
  renderPage();
  fireEvent.change(await screen.findByLabelText("Fornavn(e)"), { target: { value: "Ada" } });
  fireEvent.change(screen.getByLabelText("Efternavn(e)"), { target: { value: "Lund" } });
  fireEvent.change(screen.getByLabelText("E-mail"), { target: { value: "ada@example.dk" } });
  fireEvent.change(screen.getByLabelText(/Adgangskode/, { selector: "input" }), { target: { value: "en-lang-kode-1" } });
  fireEvent.click(screen.getByLabelText("Jeg er fyldt 18 år"));
  fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
  await screen.findByRole("heading", { name: "Tjek din mail" });
}

/** The form sent, the code step up: answers the render, to unmount it as a reload would. */
async function fillAndSendAndUnmount() {
  const rendered = renderPage();
  fireEvent.change(await screen.findByLabelText("Fornavn(e)"), { target: { value: "Ada" } });
  fireEvent.change(screen.getByLabelText("Efternavn(e)"), { target: { value: "Lund" } });
  fireEvent.change(screen.getByLabelText("E-mail"), { target: { value: "ada@example.dk" } });
  fireEvent.change(screen.getByLabelText(/Adgangskode/, { selector: "input" }), { target: { value: "en-lang-kode-1" } });
  fireEvent.click(screen.getByLabelText("Jeg er fyldt 18 år"));
  fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
  await screen.findByRole("heading", { name: "Tjek din mail" });
  return rendered;
}

describe("open sign-up", () => {
  it("asks for the name, the address and a password, with no invitation", async () => {
    renderPage();
    expect(await screen.findByRole("heading", { name: "Opret konto" })).toBeInTheDocument();
    expect(screen.getByText(/Du vælger selv, hvilke grupper/)).toBeInTheDocument();
    expect(screen.queryByText("Kun via invitation")).not.toBeInTheDocument();
    expect(screen.getByLabelText("E-mail")).not.toHaveAttribute("readonly");
  });

  it("sends the form and asks for the code from the mail", async () => {
    await fillAndSend();
    expect(sent).toEqual([{ firstName: "Ada", lastName: "Lund", email: "ada@example.dk", password: "en-lang-kode-1", confirmedAdult: true }]);
    expect(screen.getByText("ada@example.dk")).toBeInTheDocument();
    expect(screen.getByLabelText("Indtast kode")).toHaveAttribute("autocomplete", "one-time-code");
  });

  it("makes the account with the code and lands on the feed", async () => {
    await fillAndSend();
    fireEvent.change(screen.getByLabelText("Indtast kode"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/feed"));
    // With the key its own request was answered.
    expect(redeemed).toEqual([{ email: "ada@example.dk", code: "123456", request: "noegle-1" }]);
  });

  it("takes a new account to the feed, where its welcome posts stand, invited or not", async () => {
    welcome = true;
    await fillAndSend();
    fireEvent.change(screen.getByLabelText("Indtast kode"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/feed"));
    expect(routerReplace).not.toHaveBeenCalledWith("/velkommen");
  });

  it("says one thing for a refused code when the server gives no reason", async () => {
    await fillAndSend();
    fireEvent.change(screen.getByLabelText("Indtast kode"), { target: { value: "000000" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Koden er forkert eller udløbet. Har du fået flere mails, så brug koden fra den nyeste. Ellers bed om en ny kode.");
    expect(routerReplace).not.toHaveBeenCalled();
  });

  it.each([
    ["signupCodeWrong", "Koden passer ikke. Tjek de 6 cifre, og prøv igen."],
    ["signupCodeExpired", "Koden virker ikke længere. Tryk 'Send igen' for at få en ny."],
    ["signupCodeTooManyTries", "For mange forkerte forsøg. Tryk 'Send igen' for at få en ny kode."],
    ["somethingNew", "Koden er forkert eller udløbet. Har du fået flere mails, så brug koden fra den nyeste. Ellers bed om en ny kode."],
  ])("says what to do for a code refused as %s", async (reason, text) => {
    refusal = reason;
    await fillAndSend();
    fireEvent.change(screen.getByLabelText("Indtast kode"), { target: { value: "000000" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(text);
  });

  it("sends the same form again from the code step, with its key, once the minute has passed", async () => {
    fakeClock();
    await fillAndSend();
    const again = screen.getByRole("button", { name: "Send igen" });
    // A minute between mails, the seconds shown beside the words.
    expect(again).toBeDisabled();
    expect(again).toHaveTextContent("Send igen (60 s)");
    act(() => vi.advanceTimersByTime(30_000));
    expect(again).toHaveTextContent("(30 s)");
    pastCooldown();
    expect(again).toBeEnabled();
    expect(again).toHaveTextContent(/^Send igen$/);
    fireEvent.click(again);
    await waitFor(() => expect(sent).toHaveLength(2));
    // The key it holds goes along: the first mail's code keeps working.
    expect(sent[1]).toMatchObject({ email: "ada@example.dk", request: "noegle-1" });
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Ny kode sendt. Koderne fra de tidligere mails virker også, indtil de udløber.",
    );
    // And a minute again before the next.
    expect(screen.getByRole("button", { name: "Send igen" })).toBeDisabled();
  });

  it("sends the form once however fast it is sent twice", async () => {
    renderPage();
    fireEvent.change(await screen.findByLabelText("Fornavn(e)"), { target: { value: "Ada" } });
    fireEvent.change(screen.getByLabelText("Efternavn(e)"), { target: { value: "Lund" } });
    fireEvent.change(screen.getByLabelText("E-mail"), { target: { value: "ada@example.dk" } });
    fireEvent.change(screen.getByLabelText(/Adgangskode/, { selector: "input" }), { target: { value: "en-lang-kode-1" } });
    const form = screen.getByRole("button", { name: "Fortsæt" }).closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await screen.findByRole("heading", { name: "Tjek din mail" });
    expect(sent).toHaveLength(1);
  });

  it("sends the code once however fast it is sent twice", async () => {
    await fillAndSend();
    fireEvent.change(screen.getByLabelText("Indtast kode"), { target: { value: "123456" } });
    const form = screen.getByRole("button", { name: "Fortsæt" }).closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/feed"));
    expect(redeemed).toHaveLength(1);
  });

  it("comes back to the code step after a reload, with the key and never the password", async () => {
    const first = await fillAndSendAndUnmount();
    const kept = window.sessionStorage.getItem("theta:signup-code")!;
    expect(JSON.parse(kept)).toMatchObject({ email: "ada@example.dk", requestKey: "noegle-1" });
    expect(kept).not.toContain("en-lang-kode-1");
    first.unmount();

    renderPage();
    expect(await screen.findByRole("heading", { name: "Tjek din mail" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Indtast kode"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/feed"));
    expect(redeemed).toEqual([{ email: "ada@example.dk", code: "123456", request: "noegle-1" }]);
    // Done: nothing left to come back to.
    expect(window.sessionStorage.getItem("theta:signup-code")).toBeNull();
  });

  it("asks for the password again when Send igen is pressed after a reload, and sends the key with the form", async () => {
    fakeClock();
    const first = await fillAndSendAndUnmount();
    first.unmount();
    renderPage();
    await screen.findByRole("heading", { name: "Tjek din mail" });
    pastCooldown();
    fireEvent.click(screen.getByRole("button", { name: "Send igen" }));

    expect(await screen.findByRole("heading", { name: "Opret konto" })).toBeInTheDocument();
    const field = screen.getByLabelText(/Adgangskode/, { selector: "input" });
    expect(screen.getByText("Skriv din adgangskode igen for at få en ny kode.")).toBeInTheDocument();
    await waitFor(() => expect(field).toHaveFocus());
    expect(sent).toHaveLength(1);

    fireEvent.change(field, { target: { value: "en-lang-kode-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
    await screen.findByRole("heading", { name: "Tjek din mail" });
    expect(sent[1]).toMatchObject({ request: "noegle-1", confirmedAdult: true });
  });

  it("forgets the code step when going back to the form, and keeps it again going forward", async () => {
    await fillAndSend();
    act(() => window.dispatchEvent(new PopStateEvent("popstate", { state: null })));
    await screen.findByRole("heading", { name: "Opret konto" });
    expect(window.sessionStorage.getItem("theta:signup-code")).toBeNull();
    act(() => window.dispatchEvent(new PopStateEvent("popstate", { state: { signupStep: "code" } })));
    await screen.findByRole("heading", { name: "Tjek din mail" });
    expect(JSON.parse(window.sessionStorage.getItem("theta:signup-code")!)).toMatchObject({
      email: "ada@example.dk",
      requestKey: "noegle-1",
    });
  });

  it("after a mistyped code, Back and Fortsæt shows the code already mailed", async () => {
    refusal = "signupCodeWrong";
    await fillAndSend();
    fireEvent.change(screen.getByLabelText("Indtast kode"), { target: { value: "000000" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
    await screen.findByRole("alert");
    act(() => window.dispatchEvent(new PopStateEvent("popstate", { state: null })));
    fireEvent.click(await screen.findByRole("button", { name: "Fortsæt" }));
    expect(await screen.findByRole("heading", { name: "Tjek din mail" })).toBeInTheDocument();
    expect(sent).toHaveLength(1);
  });

  it("says where to write for help with the code, and the code step passes axe with the minute running", async () => {
    await fillAndSend();
    expect(await axeViolations(document.body)).toEqual([]);
    expect(screen.getByText(/Problemer med koden\?/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Skriv til support@theta.dk" })).toHaveAttribute(
      "href",
      "mailto:support@theta.dk",
    );
  });

  it("Back and Fortsæt after Send igen does not say a new mail was sent", async () => {
    fakeClock();
    await fillAndSend();
    pastCooldown();
    fireEvent.click(screen.getByRole("button", { name: "Send igen" }));
    await screen.findByText(/Ny kode sendt/);
    act(() => window.dispatchEvent(new PopStateEvent("popstate", { state: null })));
    fireEvent.click(await screen.findByRole("button", { name: "Fortsæt" }));
    expect(await screen.findByRole("heading", { name: "Tjek din mail" })).toBeInTheDocument();
    expect(sent).toHaveLength(2);
    expect(screen.queryByText(/Ny kode sendt/)).not.toBeInTheDocument();
  });

  it("after a refused code, Back and Fortsæt mails a new one", async () => {
    await fillAndSend();
    fireEvent.change(screen.getByLabelText("Indtast kode"), { target: { value: "000000" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
    await screen.findByRole("alert");
    act(() => window.dispatchEvent(new PopStateEvent("popstate", { state: null })));
    fireEvent.click(await screen.findByRole("button", { name: "Fortsæt" }));
    await waitFor(() => expect(sent).toHaveLength(2));
  });

  it("Back and Fortsæt with the same form shows the code already mailed; a changed form mails a new one", async () => {
    await fillAndSend();
    act(() => window.dispatchEvent(new PopStateEvent("popstate", { state: null })));
    fireEvent.click(await screen.findByRole("button", { name: "Fortsæt" }));
    expect(await screen.findByRole("heading", { name: "Tjek din mail" })).toBeInTheDocument();
    expect(sent).toHaveLength(1);
    act(() => window.dispatchEvent(new PopStateEvent("popstate", { state: null })));
    fireEvent.change(await screen.findByLabelText("E-mail"), { target: { value: "bo@example.dk" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
    await waitFor(() => expect(sent).toHaveLength(2));
  });
});

/**
 * What Google Translate does to a page: every text node is taken out and a
 * `<font>` with the translation put in its place, behind React's back.
 */
function translatePage() {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const text of texts) {
    if (!text.data.trim()) continue;
    const font = document.createElement("font");
    font.textContent = text.data;
    text.replaceWith(font);
  }
}

describe("open sign-up in a translated page (THETA-APP-3J)", () => {
  it("goes on to the code step and back again without a crash", async () => {
    renderPage();
    await screen.findByRole("heading", { name: "Opret konto" });
    translatePage();
    fireEvent.change(screen.getByLabelText("Fornavn(e)"), { target: { value: "Ada" } });
    fireEvent.change(screen.getByLabelText("Efternavn(e)"), { target: { value: "Lund" } });
    fireEvent.change(screen.getByLabelText("E-mail"), { target: { value: "ada@example.dk" } });
    fireEvent.change(screen.getByLabelText(/Adgangskode/, { selector: "input" }), { target: { value: "en-lang-kode-1" } });
    fireEvent.click(screen.getByLabelText("Jeg er fyldt 18 år"));
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
    await screen.findByRole("heading", { name: "Tjek din mail" });

    translatePage();
    act(() => window.dispatchEvent(new PopStateEvent("popstate", { state: null })));
    expect(await screen.findByRole("heading", { name: "Opret konto" })).toBeInTheDocument();
  });
});

/**
 * FROM AN OPEN INVITATION LINK (2026-12-02): "Ny på Theta? Opret konto" on
 * `/invitationer/link/{token}` is this sign-up with `?link=`. Once the code has
 * made the account, the group is joined through the link and the reader lands
 * in it; any refusal (a join kept until verified, a revoked link) goes back to
 * the link's page, which says which.
 */
describe("open sign-up from an invitation link", () => {
  async function signUpWithCode() {
    query.value = "link=t0ken";
    await fillAndSend();
    fireEvent.change(screen.getByLabelText("Indtast kode"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
  }

  it("joins the group through the link once the account exists, and lands in it", async () => {
    const joins: string[] = [];
    server.use(
      http.post("/api/v1/invite-links/token/:token/join", ({ params }) => {
        // The account must already be made: the join is the signed-in account's.
        expect(redeemed).toHaveLength(1);
        joins.push(String(params.token));
        return HttpResponse.json({ data: { group: { id: 42, slug: "42", name: "Grøn Gade" }, alsoJoined: [] }, meta });
      }),
    );
    await signUpWithCode();

    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/grupper/42"));
    expect(joins).toEqual(["t0ken"]);
    expect(routerReplace).not.toHaveBeenCalledWith("/feed");
  });

  it("goes back to the link's page when the join is refused, a kept join included", async () => {
    server.use(
      http.post("/api/v1/invite-links/token/:token/join", () =>
        HttpResponse.json(
          { error: { code: "joinHeld", message: "Du bliver medlem, så snart du har verificeret din identitet.", fields: null, retryAfter: null }, meta },
          { status: 403 },
        ),
      ),
    );
    await signUpWithCode();

    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/invitationer/link/t0ken"));
    expect(routerReplace).not.toHaveBeenCalledWith("/feed");
  });
});

/**
 * FROM A GROUP CONVERSATION'S LINK (OSO-1713): "Ny på Theta? Opret konto" on
 * `/invitationer/samtale/{token}` is this sign-up with `?samtale=`. Once the
 * code has made the account the chat is joined through the link and the reader
 * lands in it; a seat kept until verified, a full chat or a dead link goes
 * back to the link's page, which says which.
 */
describe("open sign-up from a group conversation's link", () => {
  async function signUpWithCode() {
    query.value = "samtale=t0ken";
    await fillAndSend();
    fireEvent.change(screen.getByLabelText("Indtast kode"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
  }
  const refusal = (code: string, status: number) =>
    http.post("/api/v1/conversation-invite-links/token/:token/join", () =>
      HttpResponse.json({ error: { code, message: "Nej.", fields: null, retryAfter: null }, meta }, { status }),
    );

  it("joins the chat through the link once the account exists, and lands in it", async () => {
    const joins: string[] = [];
    server.use(
      http.post("/api/v1/conversation-invite-links/token/:token/join", ({ params }) => {
        // The account must already be made: the seat is the signed-in account's.
        expect(redeemed).toHaveLength(1);
        joins.push(String(params.token));
        return HttpResponse.json({ data: { conversationId: 45 }, meta });
      }),
    );
    await signUpWithCode();

    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/beskeder/45"));
    expect(joins).toEqual(["t0ken"]);
    expect(routerReplace).not.toHaveBeenCalledWith("/feed");
  });

  it.each([
    ["a seat kept until verified", "joinHeld", 403],
    ["a dead link", "notFound", 404],
    ["a full chat", "validationFailed", 422],
  ])("goes back to the link's page on %s", async (_what, code, status) => {
    server.use(refusal(code, status));
    await signUpWithCode();

    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/invitationer/samtale/t0ken"));
    expect(routerReplace).not.toHaveBeenCalledWith("/feed");
  });

  it("has its way back to the link's page", async () => {
    query.value = "samtale=t0ken";
    renderPage();
    const back = (await screen.findAllByRole("link")).find((l) => l.getAttribute("href") === "/invitationer/samtale/t0ken");
    expect(back).toBeTruthy();
  });
});

/**
 * FROM A FRIEND'S PERSONAL LINK ("Inviter en ven", 2026-12-04): "Opret konto"
 * on `/invitationer/personlig/{token}` is this sign-up with `?personlig=`. The
 * link goes along with the code, so the new account records who invited it,
 * and the reader lands back on the link, where its groups are.
 */
describe("open sign-up from a personal invitation link", () => {
  it("sends the link with the code, and lands back on it", async () => {
    query.value = "personlig=t0ken";
    await fillAndSend();
    fireEvent.change(screen.getByLabelText("Indtast kode"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));

    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/invitationer/personlig/t0ken"));
    expect(redeemed).toEqual([expect.objectContaining({ code: "123456", personalLink: "t0ken" })]);
  });

  it("sends no link from an ordinary sign-up", async () => {
    await fillAndSend();
    fireEvent.change(screen.getByLabelText("Indtast kode"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));

    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/feed"));
    expect(redeemed[0]).not.toHaveProperty("personalLink");
  });
});

/**
 * THE WAY BACK (R4, 2026-12-16): sent to sign in from a page (a profile, say,
 * to press Tilføj som kontakt), "Opret konto" carries `?redirect=` here, and
 * the new account lands on that page, as a sign-in does. Same-site paths only.
 */
describe("open sign-up with a way back", () => {
  async function signUpWith(search: string) {
    query.value = search;
    await fillAndSend();
    fireEvent.change(screen.getByLabelText("Indtast kode"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
    await waitFor(() => expect(routerReplace).toHaveBeenCalled());
    return routerReplace.mock.calls[0][0];
  }

  it("lands on the page it came from once the account is made", async () => {
    expect(await signUpWith("redirect=%2Fprofil%2F5")).toBe("/profil/5");
  });

  it("offers a sign-in that goes back to the same page", async () => {
    query.value = "redirect=%2Fprofil%2F5";
    renderPage();
    expect(await screen.findByRole("link", { name: "Log ind" })).toHaveAttribute("href", "/login/log-ind?redirect=%2Fprofil%2F5");
  });

  it.each([
    ["another site", "redirect=https%3A%2F%2Fevil.example%2Fx"],
    ["a protocol-relative address", "redirect=%2F%2Fevil.example"],
    ["a backslash trick", "redirect=%2F%5Cevil.example"],
    ["the login", "redirect=%2Flogin"],
    ["a page under the login", "redirect=%2Flogin%2Flog-ind%3Fredirect%3D%252Fprofil%252F5"],
  ])("ignores %s and goes to the feed", async (_what, search) => {
    expect(await signUpWith(search)).toBe("/feed");
  });

  it("lets a personal invitation link keep its own way back", async () => {
    expect(await signUpWith("personlig=t0ken&redirect=%2Fprofil%2F5")).toBe("/invitationer/personlig/t0ken");
    expect(redeemed).toEqual([expect.objectContaining({ personalLink: "t0ken" })]);
  });

  it("lets an open group link join its group first", async () => {
    server.use(
      http.post("/api/v1/invite-links/token/:token/join", () =>
        HttpResponse.json({ data: { group: { id: 42, slug: "42", name: "Grøn Gade" }, alsoJoined: [] }, meta }),
      ),
    );
    expect(await signUpWith("link=t0ken&redirect=%2Fprofil%2F5")).toBe("/grupper/42");
  });
});
