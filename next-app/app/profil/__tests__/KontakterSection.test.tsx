import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from "vitest";
import { act, render, screen, fireEvent, waitFor, within, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { KontakterSection } from "../[id]/KontakterSection";
import { setVerificationRule, verificationSheetView } from "@/lib/verificationSheet";

/**
 * KONTAKTER (OSO-2340, spec D11, R7 and R8), the section on your own profile:
 * the requests waiting on you, your contacts A-Å with a search and ⋯, and
 * "Sendt". Del din profil is `ShareProfileButton.test.tsx`'s. The hooks and the client are real; only the network is
 * stubbed. Which profile shows it is `ProfileClient.test.tsx`'s.
 */

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/profil/1",
}));

const meta = { requestId: "req_test" };
const avatar = { small: "", medium: "", large: "" };
const person = (id: number, name: string) => ({ id, name, avatar, nameVerified: false });

let mine: { contacts: unknown[]; incoming: unknown[]; outgoing: unknown[] };
const calls: string[] = [];
/** What the next press answers instead of its success. */
let refuse: { status: number; code: string; message: string } | null = null;
const refusal = (r: { status: number; code: string; message: string }) =>
  HttpResponse.json({ error: { code: r.code, message: r.message, fields: null, retryAfter: null }, meta }, { status: r.status });

const server = setupServer(
  http.get("*/api/v1/me/contacts", () => HttpResponse.json({ data: mine, meta })),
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
  server.resetHandlers();
  calls.length = 0;
  refuse = null;
  push.mockReset();
  onlineManager.setOnline(true);
});
afterAll(() => server.close());

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    qc,
    ...render(
      <QueryClientProvider client={qc}>
        <KontakterSection />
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
  it("is an h2 Kontakter at #kontakter, its parts h3 under it (R7)", async () => {
    mine = FULL();
    renderPage();
    await screen.findByRole("region", { name: "Anmodninger" });
    const section = screen.getByRole("region", { name: "Kontakter" });
    const title = within(section).getByRole("heading", { level: 2 });
    expect(title.textContent).toBe("Kontakter");
    expect(title.id).toBe("kontakter");
    // Sendt has one h3 per width: the heading at lg, the fold's button inside its h3 below it (R9).
    const h3s = within(section).getAllByRole("heading", { level: 3 });
    expect(h3s.map((h) => h.textContent)).toEqual(["Anmodninger", "Dine kontakter", "Sendt", "Sendt (1)"]);
    expect(h3s[2].className).toContain("max-lg:hidden");
    expect(h3s[3].className).toContain("lg:hidden");
  });

  it("arrived by #kontakter, scrolls to its heading and focuses it once the contacts are drawn, not before", async () => {
    mine = FULL();
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    window.history.replaceState(null, "", "#kontakter");
    try {
      const { qc } = renderPage();
      // Still loading: the page is too short for the heading to reach the top.
      expect(scroll).not.toHaveBeenCalled();
      await screen.findByRole("region", { name: "Dine kontakter" });
      const title = screen.getByRole("heading", { level: 2, name: "Kontakter" });
      // The gate's own timer drew it, outside act: its effects follow a moment later.
      await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
      expect(scroll.mock.contexts[0]).toBe(title);
      expect(document.activeElement).toBe(title);
      // A later read of the list jumps nowhere.
      await act(() => qc.invalidateQueries());
      expect(scroll).toHaveBeenCalledTimes(1);
    } finally {
      window.history.replaceState(null, "", window.location.pathname);
      scroll.mockRestore();
    }
  });

  it("does not jump or take focus when arrived without #kontakter", async () => {
    mine = FULL();
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    try {
      renderPage();
      await screen.findByRole("region", { name: "Dine kontakter" });
      expect(scroll).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(document.body);
    } finally {
      scroll.mockRestore();
    }
  });

  it("explains contacts when there are none: only by Tilføj som kontakt, or your profile sent with Del din profil (R8)", async () => {
    mine = { contacts: [], incoming: [], outgoing: [] };
    renderPage();
    expect(await screen.findByText("Du har ingen kontakter endnu.")).toBeTruthy();
    expect(
      screen.getByText("Dine kontakter kan kun ses af dig. Tilføj nogen med Tilføj som kontakt på deres profil, eller send dem din profil med del-knappen øverst på siden."),
    ).toBeTruthy();
    expect(screen.queryByText(/Vil du lave flere links/)).toBeNull();
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("no longer holds Del din profil, and opens no verification sheet while read-only (R8)", async () => {
    setVerificationRule({ isVerified: false, method: null, requiredFrom: "2026-12-01", enforced: true });
    mine = { contacts: [], incoming: [], outgoing: [] };
    renderPage();
    await screen.findByText("Du har ingen kontakter endnu.");
    expect(screen.queryByRole("region", { name: "Del din profil" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Linket til din profil" })).toBeNull();
    expect(verificationSheetView()).toBeNull();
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

  describe("more than 20 contacts", () => {
    const names = Array.from({ length: 25 }, (_, i) => `Person ${String(i + 1).padStart(2, "0")}`);
    const MANY = () => ({ contacts: names.map((n, i) => ({ user: person(100 + i, n), since: "2026-12-01T10:00:00Z" })), incoming: [], outgoing: [] });

    it("draws the first 20, in order, and lg's Vis alle (25) shows the rest and takes focus to the 21st", async () => {
      mine = MANY();
      renderPage();
      const contacts = await screen.findByRole("region", { name: "Dine kontakter" });
      expect(within(contacts).getAllByRole("link").map((a) => a.textContent)).toEqual(names.slice(0, 20));
      // One per width: the phone's under the 5th, lg's under the 20th.
      const [phone, more] = within(contacts).getAllByRole("button", { name: "Vis alle (25)" });
      expect(phone.className).toContain("lg:hidden");
      expect(more.className).toContain("max-lg:hidden");
      expect(more.className).toContain("min-h-11");
      fireEvent.click(more);
      expect(within(contacts).getAllByRole("link").map((a) => a.textContent)).toEqual(names);
      expect(within(contacts).queryByRole("button", { name: /Vis alle/ })).toBeNull();
      expect(document.activeElement).toBe(within(contacts).getByRole("link", { name: "Person 21" }));
    });

    it("searches all of them, not only the 20 drawn", async () => {
      mine = MANY();
      renderPage();
      fireEvent.change(await screen.findByRole("searchbox", { name: "Søg i dine kontakter" }), { target: { value: "person 2" } });
      const contacts = screen.getByRole("region", { name: "Dine kontakter" });
      expect(within(contacts).getAllByRole("link").map((a) => a.textContent)).toEqual(names.filter((n) => n.startsWith("Person 2")));
      expect(within(contacts).queryByRole("button", { name: /Vis alle/ })).toBeNull();
      // Every match is seen on a phone too.
      expect(within(contacts).getAllByRole("listitem").filter((li) => li.className.includes("max-lg:hidden"))).toEqual([]);
      // Cleared, the first 20 again.
      fireEvent.change(screen.getByRole("searchbox", { name: "Søg i dine kontakter" }), { target: { value: "" } });
      expect(within(contacts).getAllByRole("link")).toHaveLength(20);
    });

    it("on a phone shows 5, and its Vis alle (25) shows the rest and takes focus to the 6th (R9)", async () => {
      mine = MANY();
      renderPage();
      const contacts = await screen.findByRole("region", { name: "Dine kontakter" });
      const hidden = () => within(contacts).getAllByRole("listitem").map((li) => li.className.includes("max-lg:hidden"));
      expect(hidden()).toEqual([...Array(5).fill(false), ...Array(15).fill(true)]);
      fireEvent.click(within(contacts).getAllByRole("button", { name: "Vis alle (25)" })[0]);
      expect(hidden()).toEqual(Array(25).fill(false));
      expect(within(contacts).queryByRole("button", { name: /Vis alle/ })).toBeNull();
      expect(document.activeElement).toBe(within(contacts).getByRole("link", { name: "Person 06" }));
    });

    it("after Fjern on the 20th drawn, focus goes to the 21st, which slides in (S7)", async () => {
      mine = MANY();
      renderPage();
      const menu = await screen.findByRole("button", { name: "Flere valg for Person 20" });
      menu.focus();
      fireEvent.click(menu);
      fireEvent.click(await screen.findByRole("menuitem", { name: "Fjern som kontakt" }));
      fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Fjern" }));
      await waitFor(() => expect(screen.queryByText("Person 20")).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Flere valg for Person 21" })));
    });
  });

  describe("short on a phone (R9)", () => {
    const people = (n: number, from: number) => Array.from({ length: n }, (_, i) => person(from + i, `Person ${String(i + 1).padStart(2, "0")}`));

    it("7 contacts: 5 seen below lg, all at lg, and only the phone's Vis alle (7)", async () => {
      mine = { contacts: people(7, 100).map((user) => ({ user, since: "2026-12-01T10:00:00Z" })), incoming: [], outgoing: [] };
      renderPage();
      const contacts = await screen.findByRole("region", { name: "Dine kontakter" });
      const rows = within(contacts).getAllByRole("listitem");
      expect(rows).toHaveLength(7);
      expect(rows.map((li) => li.className.includes("max-lg:hidden"))).toEqual([false, false, false, false, false, true, true]);
      const more = within(contacts).getAllByRole("button", { name: "Vis alle (7)" });
      expect(more).toHaveLength(1);
      expect(more[0].className).toContain("lg:hidden");
    });

    it("after Fjern on the 5th, focus goes to the 6th, which moves into sight", async () => {
      mine = { contacts: people(7, 100).map((user) => ({ user, since: "2026-12-01T10:00:00Z" })), incoming: [], outgoing: [] };
      renderPage();
      const menu = await screen.findByRole("button", { name: "Flere valg for Person 05" });
      menu.focus();
      fireEvent.click(menu);
      fireEvent.click(await screen.findByRole("menuitem", { name: "Fjern som kontakt" }));
      fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Fjern" }));
      await waitFor(() => expect(screen.queryByText("Person 05")).toBeNull());
      const next = screen.getByRole("button", { name: "Flere valg for Person 06" });
      await waitFor(() => expect(document.activeElement).toBe(next));
      expect(next.closest("li")?.className).not.toContain("max-lg:hidden");
    });

    const requests = () => people(5, 200).map((user, i) => ({ id: 40 + i, user, createdAt: "2026-12-12T10:00:00Z" }));

    it("5 requests: 3 seen below lg, all at lg; Vis alle anmodninger (5) shows the rest and takes focus to the 4th", async () => {
      mine = { contacts: [], incoming: requests(), outgoing: [] };
      renderPage();
      const region = await screen.findByRole("region", { name: "Anmodninger" });
      const hidden = () => within(region).getAllByRole("listitem").map((li) => li.className.includes("max-lg:hidden"));
      expect(hidden()).toEqual([false, false, false, true, true]);
      const more = within(region).getByRole("button", { name: "Vis alle anmodninger (5)" });
      expect(more.className).toContain("lg:hidden");
      expect(more.className).toContain("min-h-11");
      fireEvent.click(more);
      expect(hidden()).toEqual(Array(5).fill(false));
      expect(within(region).queryByRole("button", { name: /Vis alle/ })).toBeNull();
      expect(document.activeElement).toBe(within(region).getByRole("link", { name: "Person 04" }));
    });

    it("after Afvis on the 3rd request, focus goes to the 4th, which moves into sight", async () => {
      mine = { contacts: [], incoming: requests(), outgoing: [] };
      server.use(
        http.post("*/api/v1/me/contact-requests/:id/decline", ({ params }) => {
          mine = { ...mine, incoming: mine.incoming.filter((r) => (r as { id: number }).id !== Number(params.id)) };
          return new HttpResponse(null, { status: 204 });
        }),
      );
      renderPage();
      const decline = await screen.findByRole("button", { name: "Afvis: Person 03" });
      decline.focus();
      fireEvent.click(decline);
      await waitFor(() => expect(screen.queryByText("Person 03")).toBeNull());
      const next = screen.getByRole("button", { name: "Accepter: Person 04" });
      await waitFor(() => expect(document.activeElement).toBe(next));
      expect(next.closest("li")?.className).not.toContain("max-lg:hidden");
      // 4 left: the button says so.
      expect(screen.getByRole("button", { name: "Vis alle anmodninger (4)" })).toBeTruthy();
    });

    it("3 requests: no Vis alle anmodninger", async () => {
      mine = { contacts: [], incoming: requests().slice(0, 3), outgoing: [] };
      renderPage();
      const region = await screen.findByRole("region", { name: "Anmodninger" });
      expect(within(region).queryByRole("button", { name: /Vis alle/ })).toBeNull();
    });

    it("folds Sendt into one button below lg, which opens and closes the list in place", async () => {
      mine = FULL();
      renderPage();
      const sent = await screen.findByRole("region", { name: "Sendt" });
      const fold = within(sent).getByRole("button", { name: "Sendt (1)" });
      const list = within(sent).getByRole("list");
      expect(fold.closest("h3")?.className).toContain("lg:hidden");
      expect(fold.className).toContain("min-h-11");
      expect(fold.getAttribute("aria-controls")).toBe(list.id);
      expect(fold.getAttribute("aria-expanded")).toBe("false");
      // Folded below lg only: at lg it stays open.
      expect(list.className).toBe("max-lg:hidden");
      fireEvent.click(fold);
      expect(fold.getAttribute("aria-expanded")).toBe("true");
      expect(list.className).not.toContain("hidden");
      fireEvent.click(fold);
      expect(fold.getAttribute("aria-expanded")).toBe("false");
      expect(list.className).toContain("max-lg:hidden");
    });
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

  it("gives focus to a heading when the answered row's section goes", async () => {
    mine = FULL();
    renderPage();
    const decline = await screen.findByRole("button", { name: "Afvis: Carla Krog" });
    decline.focus();
    fireEvent.click(decline);
    await waitFor(() => expect(screen.queryByRole("region", { name: "Anmodninger" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Dine kontakter" })));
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
  it("sends one request for a double click, and still says it (S1)", async () => {
    mine = FULL();
    renderPage();
    const accept = await screen.findByRole("button", { name: "Accepter: Carla Krog" });
    // In one act: React draws nothing between the two, as a real double click lands before `isPending` is drawn.
    act(() => {
      accept.click();
      accept.click();
    });
    expect(await screen.findByText("Carla Krog er nu din kontakt.")).toBeTruthy();
    expect(calls.filter((c) => c.startsWith("accept"))).toEqual(["accept 21"]);
  });

  it("sends one withdraw and one remove for a double click (S1)", async () => {
    mine = FULL();
    renderPage();
    const withdraw = await screen.findByRole("button", { name: "Træk tilbage: anmodningen til Dina Dahl" });
    act(() => {
      withdraw.click();
      withdraw.click();
    });
    await waitFor(() => expect(screen.queryByRole("region", { name: "Sendt" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Flere valg for Bo Berg" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Fjern som kontakt" }));
    const remove = within(await screen.findByRole("dialog")).getByRole("button", { name: "Fjern" });
    act(() => {
      remove.click();
      remove.click();
    });
    await waitFor(() => expect(screen.queryByText("Bo Berg")).toBeNull());
    expect(calls).toEqual(["withdraw 31", "remove 7"]);
  });

  it("offline, Fjern fails at once: said, and the dialog closes (B2)", async () => {
    mine = FULL();
    server.use(http.delete("*/api/v1/me/contacts/:userId", () => HttpResponse.error()));
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Flere valg for Bo Berg" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Fjern som kontakt" }));
    await screen.findByRole("dialog");
    onlineManager.setOnline(false);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Fjern" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Det lykkedes ikke. Prøv igen.");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("Bo Berg")).toBeTruthy();
  });

  it("gives focus to the next row's button, or the one before on the last row (S7)", async () => {
    const dina = { id: 31, user: person(9, "Dina Dahl"), createdAt: "2026-12-11T10:00:00Z" };
    const erik = { id: 32, user: person(10, "Erik Eng"), createdAt: "2026-12-11T11:00:00Z" };
    const finn = { id: 33, user: person(11, "Finn Fisk"), createdAt: "2026-12-11T12:00:00Z" };
    mine = { ...FULL(), outgoing: [dina, erik, finn] };
    server.use(
      http.delete("*/api/v1/me/contact-requests/:id", ({ params }) => {
        mine = { ...mine, outgoing: mine.outgoing.filter((r) => (r as { id: number }).id !== Number(params.id)) };
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderPage();
    const first = await screen.findByRole("button", { name: "Træk tilbage: anmodningen til Dina Dahl" });
    first.focus();
    fireEvent.click(first);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Træk tilbage: anmodningen til Erik Eng" })),
    );
    const last = screen.getByRole("button", { name: "Træk tilbage: anmodningen til Finn Fisk" });
    last.focus();
    fireEvent.click(last);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Træk tilbage: anmodningen til Erik Eng" })),
    );
  });

  it("after Fjern, focus goes to the next contact's ⋯, not the page (S7)", async () => {
    mine = FULL();
    renderPage();
    const menu = await screen.findByRole("button", { name: "Flere valg for Anna Andersen" });
    menu.focus();
    fireEvent.click(menu);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Fjern som kontakt" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Fjern" }));
    await waitFor(() => expect(screen.queryByText("Anna Andersen")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Flere valg for Bo Berg" })));
  });

  it("answering a request here marks its bell row read where it is loaded, as the server does", async () => {
    mine = FULL();
    const { qc } = renderPage();
    const row = (id: number, contactRequestId: number) => ({
      id,
      notificationType: "contact_request",
      isRead: false,
      unreadCount: 1,
      template: { key: "contact_request", params: { contactRequestId } },
      can: { markRead: true, delete: true },
    });
    qc.setQueryData(["v1", "notifications"], { pages: [{ items: [row(70, 21), row(71, 99)] }], pageParams: [null] });
    fireEvent.click(await screen.findByRole("button", { name: "Afvis: Carla Krog" }));
    await waitFor(() => expect(calls).toContain("decline 21"));
    const items = () => (qc.getQueryData(["v1", "notifications"]) as { pages: { items: { id: number; isRead: boolean }[] }[] }).pages[0].items;
    await waitFor(() => expect(items().find((n) => n.id === 70)?.isRead).toBe(true));
    // Another request's row is not this answer's.
    expect(items().find((n) => n.id === 71)?.isRead).toBe(false);
    expect(qc.getQueryState(["v1", "notifications"])?.isInvalidated).toBe(false);
  });

  it("a read that failed shows the load error with Prøv igen, not an endless loader", async () => {
    server.use(http.get("*/api/v1/me/contacts", () => refusal({ status: 403, code: "forbidden", message: "Nej." })));
    renderPage();
    expect(await screen.findByText("Dine kontakter kunne ikke hentes.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Prøv igen" })).toBeTruthy();
  });

  it("Sendt rows put their button under the name on a narrow phone (S9)", async () => {
    mine = FULL();
    renderPage();
    const sent = await screen.findByRole("region", { name: "Sendt" });
    expect(within(sent).getByRole("listitem").className).toContain("flex-col");
  });

  it("names a request's link by the person alone (N1)", async () => {
    mine = FULL();
    renderPage();
    const requests = await screen.findByRole("region", { name: "Anmodninger" });
    expect(within(requests).getByRole("link", { name: "Carla Krog" })).toBeTruthy();
  });
});
