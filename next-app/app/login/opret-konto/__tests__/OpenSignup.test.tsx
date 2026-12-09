import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import SignupPage from "../page";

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
const sent: unknown[] = [];
const redeemed: unknown[] = [];
let welcome = false;
const server = setupServer(
  http.post("/api/v1/signup-requests", async ({ request }) => {
    sent.push(await request.json());
    return HttpResponse.json({ data: { request: `noegle-${sent.length}` }, meta }, { status: 202 });
  }),
  http.post("/api/v1/signup-requests/redeem-code", async ({ request }) => {
    const body = (await request.json()) as { code: string };
    redeemed.push(body);
    if (body.code !== "123456") {
      return HttpResponse.json(
        { error: { code: "invalidCredentials", message: "Nej.", fields: null, retryAfter: null }, meta },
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
  query.value = "";
  routerReplace.mockClear();
});
afterAll(() => server.close());

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return render(<SignupPage />, { wrapper });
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

  it("says one thing for a refused code", async () => {
    await fillAndSend();
    fireEvent.change(screen.getByLabelText("Indtast kode"), { target: { value: "000000" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Koden er forkert eller udløbet. Har du fået flere mails, så brug koden fra den nyeste. Ellers bed om en ny kode.");
    expect(routerReplace).not.toHaveBeenCalled();
  });

  it("sends the same form again from the code step", async () => {
    await fillAndSend();
    fireEvent.click(screen.getByRole("button", { name: "Send igen" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(await screen.findByText("Vi har sendt en ny mail.")).toBeInTheDocument();
  });

  it("Back and Fortsæt after Send igen does not say a new mail was sent", async () => {
    await fillAndSend();
    fireEvent.click(screen.getByRole("button", { name: "Send igen" }));
    await screen.findByText("Vi har sendt en ny mail.");
    act(() => window.dispatchEvent(new PopStateEvent("popstate", { state: null })));
    fireEvent.click(await screen.findByRole("button", { name: "Fortsæt" }));
    expect(await screen.findByRole("heading", { name: "Tjek din mail" })).toBeInTheDocument();
    expect(sent).toHaveLength(2);
    expect(screen.queryByText("Vi har sendt en ny mail.")).not.toBeInTheDocument();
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
