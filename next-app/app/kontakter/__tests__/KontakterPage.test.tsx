import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from "vitest";
import { act, render, screen, fireEvent, waitFor, within, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import KontakterPage from "../page";
import { setVerificationRule, verificationSheetView } from "@/lib/verificationSheet";

/**
 * KONTAKTER (OSO-2340, spec D11): your link, the requests waiting on you,
 * your contacts A-Å with a search and ⋯, and "Sendt". The hooks and the
 * client are real; only the network is stubbed.
 */

vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/kontakter",
}));
const me = vi.hoisted(() => ({ canInvite: true }));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useMe: () => ({ data: { id: 1, name: "Ida", can: { invite: me.canInvite } } }),
}));

const meta = { requestId: "req_test" };
const avatar = { small: "", medium: "", large: "" };
const person = (id: number, name: string) => ({ id, name, avatar, nameVerified: false });
const link = (id: number) => ({
  link: { id, label: null, message: null, groups: [], signupCount: 0, createdAt: "2026-12-13T10:00:00Z", notifySignups: true },
  url: `https://theta.dk/invitationer/personlig/tok${id}`,
});

let mine: { contacts: unknown[]; incoming: unknown[]; outgoing: unknown[] };
const calls: string[] = [];
/** What the next press answers instead of its success. */
let refuse: { status: number; code: string; message: string } | null = null;
let linkRefused = false;
const refusal = (r: { status: number; code: string; message: string }) =>
  HttpResponse.json({ error: { code: r.code, message: r.message, fields: null, retryAfter: null }, meta }, { status: r.status });

const server = setupServer(
  http.get("*/api/v1/me/contacts", () => HttpResponse.json({ data: mine, meta })),
  http.post("*/api/v1/me/contact-link", () => {
    calls.push("link");
    if (linkRefused) return refusal({ status: 403, code: "forbidden", message: "Du kan ikke invitere lige nu." });
    return HttpResponse.json({ data: link(3), meta });
  }),
  http.post("*/api/v1/me/contact-link/replace", () => {
    calls.push("replace");
    if (refuse) return refusal(refuse);
    return HttpResponse.json({ data: link(4), meta });
  }),
  http.post("*/api/v1/me/contact-requests/:id/accept", ({ params }) => {
    calls.push(`accept ${params.id}`);
    if (refuse) {
      // Withdrawn meanwhile: the request is gone from the list too.
      mine = { ...mine, incoming: [] };
      return refusal(refuse);
    }
    mine = { ...mine, incoming: [], contacts: [{ user: person(8, "Carla Krog"), since: "2026-12-13T10:00:00Z" }, ...mine.contacts] };
    return HttpResponse.json({ data: { state: "contact", requestId: null }, meta });
  }),
  http.post("*/api/v1/me/contact-requests/:id/decline", ({ params }) => {
    calls.push(`decline ${params.id}`);
    if (refuse) return refusal(refuse);
    mine = { ...mine, incoming: [] };
    return new HttpResponse(null, { status: 204 });
  }),
  http.delete("*/api/v1/me/contact-requests/:id", ({ params }) => {
    calls.push(`withdraw ${params.id}`);
    mine = { ...mine, outgoing: [] };
    return new HttpResponse(null, { status: 204 });
  }),
  http.delete("*/api/v1/me/contacts/:userId", ({ params }) => {
    calls.push(`remove ${params.userId}`);
    mine = { ...mine, contacts: mine.contacts.filter((c) => (c as { user: { id: number } }).user.id !== Number(params.userId)) };
    return new HttpResponse(null, { status: 204 });
  }),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => setVerificationRule({ isVerified: true, method: "mitid", requiredFrom: null, enforced: false }));
afterEach(() => {
  cleanup();
  calls.length = 0;
  refuse = null;
  linkRefused = false;
  me.canInvite = true;
  push.mockReset();
});
afterAll(() => server.close());

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    qc,
    ...render(
      <QueryClientProvider client={qc}>
        <KontakterPage />
      </QueryClientProvider>,
    ),
  };
}

const FULL = () => ({
  contacts: [
    { user: person(6, "Anna Andersen"), since: "2026-12-01T10:00:00Z" },
    { user: person(7, "Bo Berg"), since: "2026-12-02T10:00:00Z" },
  ],
  incoming: [{ id: 21, user: person(8, "Carla Krog"), createdAt: "2026-12-12T10:00:00Z" }],
  outgoing: [{ id: 31, user: person(9, "Dina Dahl"), createdAt: "2026-12-11T10:00:00Z" }],
});

describe("Kontakter", () => {
  it("shows your link with Kopiér, Del and QR-kode, and a way to Inviter en ven", async () => {
    mine = { contacts: [], incoming: [], outgoing: [] };
    renderPage();
    expect(await screen.findByDisplayValue("https://theta.dk/invitationer/personlig/tok3")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Kopiér" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Del" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "QR-kode" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Inviter en ven" }).getAttribute("href")).toBe("/inviter");
  });

  it("explains contacts in one line when there are none", async () => {
    mine = { contacts: [], incoming: [], outgoing: [] };
    renderPage();
    expect(await screen.findByText("Du har ingen kontakter endnu")).toBeTruthy();
    expect(screen.getByText(/Dine kontakter kan kun ses af dig/)).toBeTruthy();
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("has no link for somebody who may not invite", async () => {
    me.canInvite = false;
    mine = { contacts: [], incoming: [], outgoing: [] };
    renderPage();
    await screen.findByText("Du har ingen kontakter endnu");
    expect(screen.queryByRole("button", { name: "Kopiér" })).toBeNull();
    expect(calls).toEqual([]);
  });

  it("replaces the link only after asking", async () => {
    mine = { contacts: [], incoming: [], outgoing: [] };
    renderPage();
    await screen.findByDisplayValue("https://theta.dk/invitationer/personlig/tok3");
    fireEvent.click(screen.getByRole("button", { name: "Udskift linket" }));
    expect(await screen.findByText("Vil du udskifte linket?")).toBeTruthy();
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Udskift linket" }));
    expect(await screen.findByDisplayValue("https://theta.dk/invitationer/personlig/tok4")).toBeTruthy();
    expect(calls).toEqual(["link", "replace"]);
    expect(screen.getByText("Der er lavet et nyt link. Det gamle virker ikke længere.")).toBeTruthy();
  });

  it("lists requests, contacts A-Å and Sendt, top to bottom", async () => {
    mine = FULL();
    renderPage();
    const requests = await screen.findByRole("region", { name: "Anmodninger" });
    expect(within(requests).getByText("Carla Krog vil gerne være din kontakt")).toBeTruthy();
    const contacts = screen.getByRole("region", { name: "Dine kontakter" });
    const names = within(contacts).getAllByRole("link").map((a) => a.textContent);
    expect(names).toEqual(["Anna Andersen", "Bo Berg"]);
    expect(within(contacts).getAllByRole("link")[0].getAttribute("href")).toBe("/profil/6");
    const sent = screen.getByRole("region", { name: "Sendt" });
    expect(within(sent).getByText("Dina Dahl")).toBeTruthy();
  });

  it("accepts a request, and the person moves to the contacts", async () => {
    mine = FULL();
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Accepter: Carla Krog" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Anmodninger" })).toBeNull());
    expect(calls).toContain("accept 21");
    const contacts = screen.getByRole("region", { name: "Dine kontakter" });
    expect(within(contacts).getByText("Carla Krog")).toBeTruthy();
    // Said out loud: the row moving is nothing to a screen reader.
    expect(screen.getByText("Carla Krog er nu din kontakt.")).toBeTruthy();
  });

  it("declines a request silently", async () => {
    mine = FULL();
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Afvis: Carla Krog" }));
    await waitFor(() => expect(calls).toContain("decline 21"));
  });

  it("withdraws a request it sent", async () => {
    mine = FULL();
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Træk tilbage: anmodningen til Dina Dahl" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Sendt" })).toBeNull());
    expect(calls).toContain("withdraw 31");
  });

  it("searches the contacts", async () => {
    mine = FULL();
    renderPage();
    fireEvent.change(await screen.findByRole("searchbox", { name: "Søg i dine kontakter" }), { target: { value: "bo" } });
    const contacts = screen.getByRole("region", { name: "Dine kontakter" });
    expect(within(contacts).getAllByRole("link").map((a) => a.textContent)).toEqual(["Bo Berg"]);
    fireEvent.change(screen.getByRole("searchbox", { name: "Søg i dine kontakter" }), { target: { value: "zz" } });
    expect(screen.getByText("Ingen kontakter passer på søgningen.")).toBeTruthy();
  });

  it("⋯ sends a message, or removes the contact after asking", async () => {
    mine = FULL();
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Flere valg for Bo Berg" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Send besked" }));
    expect(push).toHaveBeenCalledWith("/beskeder/ny?til-id=7");

    fireEvent.click(screen.getByRole("button", { name: "Flere valg for Bo Berg" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Fjern som kontakt" }));
    expect(await screen.findByText("Vil du fjerne Bo Berg som kontakt?")).toBeTruthy();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Fjern" }));
    await waitFor(() => expect(screen.queryByText("Bo Berg")).toBeNull());
    expect(calls).toContain("remove 7");
  });

  it("drops a request withdrawn meanwhile, saying nothing (a 404 on Accepter)", async () => {
    mine = FULL();
    refuse = { status: 404, code: "notFound", message: "Findes ikke." };
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Accepter: Carla Krog" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Anmodninger" })).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("Carla Krog er nu din kontakt.")).toBeNull();
  });

  it("says a refusal in the server's words", async () => {
    mine = FULL();
    refuse = { status: 422, code: "validationFailed", message: "Du har mange ubesvarede anmodninger." };
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Afvis: Carla Krog" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Du har mange ubesvarede anmodninger.");
  });

  it("says why the link is refused, with no Prøv igen", async () => {
    linkRefused = true;
    mine = { contacts: [], incoming: [], outgoing: [] };
    renderPage();
    expect(await screen.findByText("Du kan ikke invitere lige nu.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Prøv igen" })).toBeNull();
    expect(calls).toEqual(["link"]);
  });

  it("asks for no link while read-only, and opens no verification sheet", async () => {
    setVerificationRule({ isVerified: false, method: null, requiredFrom: "2026-12-01", enforced: true });
    mine = { contacts: [], incoming: [], outgoing: [] };
    renderPage();
    await screen.findByText("Du har ingen kontakter endnu");
    expect(screen.queryByRole("button", { name: "Kopiér" })).toBeNull();
    expect(calls).toEqual([]);
    expect(verificationSheetView()).toBeNull();
  });

  it("gives focus to a heading when the answered row's section goes", async () => {
    mine = FULL();
    renderPage();
    const decline = await screen.findByRole("button", { name: "Afvis: Carla Krog" });
    decline.focus();
    fireEvent.click(decline);
    await waitFor(() => expect(screen.queryByRole("region", { name: "Anmodninger" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Dine kontakter" })));
  });

  it("says a failed Udskift linket, with the old link still shown", async () => {
    mine = { contacts: [], incoming: [], outgoing: [] };
    renderPage();
    await screen.findByDisplayValue("https://theta.dk/invitationer/personlig/tok3");
    refuse = { status: 500, code: "internalError", message: "Noget gik galt." };
    fireEvent.click(screen.getByRole("button", { name: "Udskift linket" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Udskift linket" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Noget gik galt.");
    expect(screen.getByDisplayValue("https://theta.dk/invitationer/personlig/tok3")).toBeTruthy();
  });

  it("a press that changed nothing gives up its claim on focus", async () => {
    mine = FULL();
    refuse = { status: 422, code: "validationFailed", message: "Det kan du ikke." };
    const { qc } = renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Afvis: Carla Krog" }));
    await screen.findByRole("alert");
    // Later, and unrelated: the reader is elsewhere, and a read brings a new request.
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    refuse = null;
    mine = { ...mine, incoming: [...mine.incoming, { id: 22, user: person(10, "Erik Eng"), createdAt: "2026-12-13T11:00:00Z" }] };
    await act(() => qc.invalidateQueries({ queryKey: ["v1", "me", "contacts"] }));
    expect(await screen.findByText("Erik Eng")).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
  });
});
