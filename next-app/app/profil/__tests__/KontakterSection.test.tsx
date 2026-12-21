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
  window.history.replaceState(null, "", window.location.pathname);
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
    expect(title.id).toBe("kontakter");
    // At lg, the plain word; below it, the row's button (R10).
    expect(title.querySelector(".max-lg\\:hidden")?.textContent).toBe("Kontakter");
    expect(within(title).getByRole("button").className).toContain("lg:hidden");
    expect(within(section).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "Anmodninger",
      "Dine kontakter",
      "Sendt",
    ]);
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
      const title = document.getElementById("kontakter");
      // Opened on a phone by the arrival (R10).
      expect(screen.getByRole("button", { name: /^Kontakter,/ }).getAttribute("aria-expanded")).toBe("true");
      expect(document.getElementById("kontakter-indhold")?.className).not.toContain("max-lg:hidden");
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

  describe("one row on a phone (R10)", () => {
    const contactsOf = (n: number) => Array.from({ length: n }, (_, i) => ({ user: person(100 + i, `P ${i}`), since: "2026-12-01T10:00:00Z" }));
    const requestsOf = (n: number) => Array.from({ length: n }, (_, i) => ({ id: 40 + i, user: person(200 + i, `R ${i}`), createdAt: "2026-12-12T10:00:00Z" }));

    it.each([
      [0, 0, "Kontakter, Ingen kontakter endnu"],
      [1, 0, "Kontakter, 1 kontakt"],
      [24, 0, "Kontakter, 24 kontakter"],
      [0, 1, "Kontakter, 1 anmodning"],
      [24, 5, "Kontakter, 24 kontakter, 5 anmodninger"],
    ])("%i contacts and %i requests: %s", async (c, r, name) => {
      mine = { contacts: contactsOf(c), incoming: requestsOf(r), outgoing: [] };
      renderPage();
      // Loading: the row is there already, without numbers (and no comma before them).
      expect(screen.getByRole("button", { name: "Kontakter" })).toBeTruthy();
      const row = await screen.findByRole("button", { name });
      expect(row.className).toContain("min-h-11");
    });

    it("says the comma in the row's name in line, not `sr-only` (Chrome put a space before an absolute one), and only with the counts", async () => {
      mine = { contacts: contactsOf(2), incoming: [], outgoing: [] };
      renderPage();
      const title = screen.getByRole("button", { name: "Kontakter" }).querySelector(".block")!;
      expect(title.textContent).toBe("Kontakter");
      await screen.findByRole("button", { name: "Kontakter, 2 kontakter" });
      const comma = title.querySelector("span")!;
      expect(comma.textContent).toBe(",");
      expect(comma.className).toContain("[clip-path:inset(50%)]");
      expect(comma.className).not.toMatch(/sr-only|absolute/);
    });

    it("draws a count badge only while requests wait", async () => {
      mine = { contacts: contactsOf(2), incoming: requestsOf(3), outgoing: [] };
      renderPage();
      const row = await screen.findByRole("button", { name: "Kontakter, 2 kontakter, 3 anmodninger" });
      const badge = row.querySelector("[aria-hidden].bg-primary");
      expect(badge?.textContent).toBe("3");
      expect(badge?.className).toContain("text-primary-foreground");
      cleanup();
      mine = { contacts: contactsOf(2), incoming: [], outgoing: [] };
      renderPage();
      expect((await screen.findByRole("button", { name: "Kontakter, 2 kontakter" })).querySelector(".bg-primary")).toBeNull();
    });

    it("keeps the content folded below lg until the row opens it, and closes it again", async () => {
      mine = FULL();
      renderPage();
      const row = await screen.findByRole("button", { name: "Kontakter, 2 kontakter, 1 anmodning" });
      const content = document.getElementById(row.getAttribute("aria-controls")!)!;
      expect(content.contains(screen.getByRole("region", { name: "Dine kontakter" }))).toBe(true);
      expect(row.getAttribute("aria-expanded")).toBe("false");
      expect(content.className).toContain("max-lg:hidden");
      // At lg, shown whatever the row says.
      expect(content.className).not.toMatch(/(^| )lg:hidden/);
      await act(async () => fireEvent.click(row));
      expect(row.getAttribute("aria-expanded")).toBe("true");
      expect(content.className).not.toContain("hidden");
      await act(async () => fireEvent.click(row));
      expect(row.getAttribute("aria-expanded")).toBe("false");
      expect(content.className).toContain("max-lg:hidden");
    });

    it("keeps its state in the address: #kontakter written and removed in place, no Back step per press", async () => {
      mine = FULL();
      const next = { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: "tree" };
      window.history.replaceState(next, "", "/profil/1?fane=x");
      // Next's patch, as `app-router.js` has it: a state with its `__NA` goes by
      // untouched; any other gets Next's keys copied in, and Next the address.
      const before = window.history.replaceState;
      const given: unknown[] = [];
      window.history.replaceState = function (data: Record<string, unknown> | null, unused: string, url?: string | URL | null) {
        given.push(data);
        if (!data?.__NA) data = { ...data, ...next };
        return before.call(window.history, data, unused, url);
      };
      const steps = window.history.length;
      const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
      try {
        renderPage();
        const row = await screen.findByRole("button", { name: "Kontakter, 2 kontakter, 1 anmodning" });
        row.focus();
        await act(async () => fireEvent.click(row));
        expect(window.location.pathname + window.location.search + window.location.hash).toBe("/profil/1?fane=x#kontakter");
        // Opened by its own button: no jump, and the focus stays on it.
        expect(scroll).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(row);
        // Marked as tapped, beside Next's own state, which its router reads back on Back.
        expect(window.history.state).toEqual({ ...next, kontakter: "tapped" });
        await act(async () => fireEvent.click(row));
        expect(window.location.pathname + window.location.search + window.location.hash).toBe("/profil/1?fane=x");
        expect(window.history.length).toBe(steps);
        // The mark goes with the hash; Next's state stays.
        expect(window.history.state).toEqual(next);
        // Never Next's own state handed back, which its patch would let by: its router kept the old address.
        expect(given.some((data) => (data as { __NA?: unknown } | null)?.__NA)).toBe(false);
      } finally {
        window.history.replaceState = before;
        scroll.mockRestore();
      }
    });

    it("drawn again with #kontakter its own button wrote (a reload, Back): no jump, no focus taken", async () => {
      mine = FULL();
      const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
      window.history.replaceState({ kontakter: "tapped" }, "", "#kontakter");
      try {
        renderPage();
        await screen.findByRole("region", { name: "Dine kontakter" });
        expect(screen.getByRole("button", { name: /^Kontakter,/ }).getAttribute("aria-expanded")).toBe("true");
        // The gate's own timer draws it; give its effects the moment the arrival test waits for.
        await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
        expect(scroll).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(document.body);
      } finally {
        scroll.mockRestore();
      }
    });

    it.each([true, false])("drawn again (a reload, Back) after it was opened by a tap: open %s", async (opened) => {
      mine = FULL();
      renderPage();
      const row = await screen.findByRole("button", { name: /^Kontakter,/ });
      await act(async () => fireEvent.click(row));
      if (!opened) await act(async () => fireEvent.click(row));
      cleanup();
      renderPage();
      const again = await screen.findByRole("button", { name: /^Kontakter,/ });
      expect(again.getAttribute("aria-expanded")).toBe(String(opened));
    });

    it("an arrival after the row was closed opens it again, and jumps and focuses again", async () => {
      mine = FULL();
      const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
      window.history.replaceState(null, "", "#kontakter");
      try {
        renderPage();
        const title = document.getElementById("kontakter")!;
        await waitFor(() => expect(document.activeElement).toBe(title));
        const row = screen.getByRole("button", { name: /^Kontakter,/ });
        await act(async () => fireEvent.click(row));
        expect(row.getAttribute("aria-expanded")).toBe("false");
        act(() => row.blur());
        // `/kontakter` again (a notification): the server sends it to the same address, with the hash.
        await act(async () => window.history.pushState(null, "", `${window.location.pathname}#kontakter`));
        expect(row.getAttribute("aria-expanded")).toBe("true");
        expect(scroll).toHaveBeenCalledTimes(2);
        expect(document.activeElement).toBe(title);
      } finally {
        scroll.mockRestore();
      }
    });

    it("opens on the hash Next doubles (`/kontakter` again after a load at #kontakter), tidies it to one, and jumps and focuses again", async () => {
      mine = FULL();
      const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
      window.history.replaceState(null, "", "#kontakter");
      try {
        renderPage();
        const title = document.getElementById("kontakter")!;
        await waitFor(() => expect(document.activeElement).toBe(title));
        act(() => title.blur());
        await act(async () => window.history.pushState(null, "", `${window.location.pathname}#kontakter#kontakter`));
        await waitFor(() => expect(window.location.hash).toBe("#kontakter"));
        expect(window.history.state?.kontakter).toBeUndefined();
        expect(screen.getByRole("button", { name: /^Kontakter,/ }).getAttribute("aria-expanded")).toBe("true");
        await waitFor(() => expect(scroll).toHaveBeenCalledTimes(2));
        expect(document.activeElement).toBe(title);
      } finally {
        scroll.mockRestore();
      }
    });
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
    // The phone's row counts it too.
    expect(screen.getByRole("button", { name: "Kontakter, 3 kontakter" })).toBeTruthy();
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

    it("draws the first 20, in order, and Vis alle (25) shows the rest and takes focus to the 21st", async () => {
      mine = MANY();
      renderPage();
      const contacts = await screen.findByRole("region", { name: "Dine kontakter" });
      expect(within(contacts).getAllByRole("link").map((a) => a.textContent)).toEqual(names.slice(0, 20));
      const more = within(contacts).getByRole("button", { name: "Vis alle (25)" });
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
      // Cleared, the first 20 again.
      fireEvent.change(screen.getByRole("searchbox", { name: "Søg i dine kontakter" }), { target: { value: "" } });
      expect(within(contacts).getAllByRole("link")).toHaveLength(20);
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
      // A single request's row (R17: a rolled-up one is read again instead).
      uniqueActorCount: 1,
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
