import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import AdminReportsPage from "../page";

/**
 * `/admin/reports` — Theta's staff queue of DM reports from people who share
 * no group (OSO-1341): the frozen snapshot, "Markér som behandlet", and the
 * switch "Må ikke skrive til fremmede" on the reported person. Under it, the
 * groups reported to Theta's team (OSO-1527).
 */

const can = vi.hoisted(() => ({ administerSite: true, handleReports: true }));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useMe: () => ({ data: { can }, isLoading: false }),
}));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));

const meta = { requestId: "req_test" };
const avatar = { small: null, medium: null, large: null };

let category: string | null = null;
let revoked = false;
let reportedGone = false;
let status: "pending" | "handled" = "pending";
let groupStatus: "pending" | "dismissed" = "pending";
const groupPatches: unknown[] = [];

function groupReport() {
  return {
    id: 21,
    group: { id: 5, slug: "5", name: "Svindelklubben" },
    reason: "spam",
    text: "De sælger falske billetter",
    status: groupStatus,
    createdAt: "2026-11-02T10:00:00Z",
    reportedBy: { id: 8, name: "Olga Offer", username: null, avatar },
    handledBy: null,
    handledAt: null,
    note: null,
    can: { resolve: groupStatus === "pending" },
  };
}
const puts: unknown[] = [];
const patches: unknown[] = [];

let peopleStatus: "pending" | "handled" = "pending";
let personGone = false;
const userPatches: { id: string; body: unknown }[] = [];
const report32 = { id: 32, reason: "impersonation", text: "Det er ikke ham", createdAt: "2026-11-03T10:00:00Z", reportedBy: { id: 9, name: "Bo Borger", username: null, avatar } };
const report31 = { id: 31, reason: "hateful", text: null, createdAt: "2026-11-02T10:00:00Z", reportedBy: { id: 8, name: "Olga Offer", username: null, avatar } };
/** One case from the server: Frede's open reports, twelve in all, the newest two carried. */
const userCase = () => ({
  id: 32,
  reportedUserId: 77,
  reportedUser: personGone ? null : { id: 77, name: "Falsk Frede", username: null, avatar },
  status: peopleStatus,
  reportCount: 12,
  reasons: [
    { reason: "impersonation", count: 9 },
    { reason: "hateful", count: 3 },
  ],
  reports: [report32, report31],
  handledBy: null,
  handledAt: null,
  note: null,
  can: { resolve: peopleStatus === "pending" },
});

function report() {
  return {
    id: 11,
    status,
    createdAt: "2026-11-01T10:00:00Z",
    reason: "Han skriver hele tiden",
    reportedUser: reportedGone ? null : { id: 7, name: "Sofie Spam", username: null, avatar },
    reportedBy: { id: 8, name: "Olga Offer", username: null, avatar },
    messages: [
      { createdAt: "2026-11-01T09:00:00Z", text: "Køb mine ting", pictureDescriptions: ["Et skilt med prisen"] },
    ],
    messageCount: 1,
    handledBy: null,
    handledAt: null,
    note: null,
    can: { resolve: status === "pending" },
    reportedUserStrangersRevoked: revoked,
    category,
  };
}

let contentStatus: "pending" | "handled" | "dismissed" = "pending";
let contentOutcome: "hidden" | "deleted" | null = null;
let withPictures = false;
const verdicts: { action: string; body: unknown }[] = [];
const contentStates: string[] = [];
const picture = (id: number) => ({
  id,
  uploadId: id,
  kind: "image",
  status: "ready",
  url: `/api/v1/media/${id}/original?sig=x`,
  renditions: { thumb: `/api/v1/media/${id}/thumb?sig=x`, grid: `/api/v1/media/${id}/grid?sig=x` },
  posterUrl: null,
  filename: `billede${id}.jpg`,
  extension: "jpg",
  contentType: "image/jpeg",
  filesize: 1234,
  width: 800,
  height: 600,
  durationSeconds: null,
  waveform: null,
  unplayable: false,
  altText: id === 71 ? "Et kort med en adresse" : null,
});
function contentItem() {
  const closed = contentStatus === "pending" ? null : "Trussel mod en navngiven person";
  return {
    postId: 902,
    kind: "comment",
    permalink: "/grupper/5/opslag/900#kommentar-902",
    group: { id: 5, name: "Svindelklubben" },
    author: { id: 9, name: "Tore Trussel", username: null, avatar },
    contentState: contentOutcome === "hidden" ? "staffHidden" : contentOutcome === "deleted" ? "deleted" : "visible",
    snapshot: { title: null, bodyHtml: "<p>Jeg ved, hvor du bor</p>" },
    attachments: withPictures ? [picture(71), picture(72)] : [],
    state: contentStatus === "pending" ? "open" : contentStatus === "dismissed" ? "dismissed" : contentOutcome,
    lastReportedAt: "2026-11-03T11:00:00Z",
    reports: [
      {
        id: 32,
        category: "hate_speech",
        text: null,
        createdAt: "2026-11-03T11:00:00Z",
        reportedBy: { id: 10, name: "Bente Bange", username: null, avatar },
        status: contentStatus,
        outcome: contentOutcome,
        note: closed,
        handledAt: closed ? "2026-11-04T10:00:00Z" : null,
      },
      {
        id: 31,
        category: "threats",
        text: "Han truer mig",
        createdAt: "2026-11-03T10:00:00Z",
        reportedBy: { id: 8, name: "Olga Offer", username: null, avatar },
        status: contentStatus,
        outcome: contentOutcome,
        note: closed,
        handledAt: closed ? "2026-11-04T10:00:00Z" : null,
      },
    ],
  };
}

const server = setupServer(
  http.get("/api/v1/admin/dm-reports", ({ request }) => {
    const wanted = new URL(request.url).searchParams.get("status") ?? "pending";
    const items = wanted === "all" || wanted === status ? [report()] : [];
    return HttpResponse.json({
      data: items,
      page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 },
      meta,
    });
  }),
  http.get("/api/v1/admin/dm-reports/counts", () =>
    HttpResponse.json({ data: { pending: status === "pending" ? 1 : 0 }, meta }),
  ),
  http.patch("/api/v1/admin/dm-reports/11", async ({ request }) => {
    patches.push(await request.json());
    status = "handled";
    return HttpResponse.json({ data: report(), meta });
  }),
  http.get("/api/v1/admin/content-reports", ({ request }) => {
    const wanted = new URL(request.url).searchParams.get("state") ?? "open";
    contentStates.push(wanted);
    const item = contentItem();
    return HttpResponse.json({
      data: wanted === "all" || wanted === item.state ? [item] : [],
      page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 },
      meta,
    });
  }),
  http.post("/api/v1/admin/content-reports/:id/:action", async ({ request, params }) => {
    if (params.id !== "32") return HttpResponse.json({ error: { code: "notFound" }, meta }, { status: 404 });
    verdicts.push({ action: String(params.action), body: await request.json() });
    contentOutcome = params.action === "hide" ? "hidden" : params.action === "delete" ? "deleted" : null;
    contentStatus = params.action === "dismiss" ? "dismissed" : "handled";
    return HttpResponse.json({ data: {}, meta });
  }),
  http.get("/api/v1/admin/group-reports", ({ request }) => {
    const wanted = new URL(request.url).searchParams.get("status") ?? "pending";
    const items = wanted === "all" || wanted === groupStatus ? [groupReport()] : [];
    return HttpResponse.json({ data: items, page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 }, meta });
  }),
  http.get("/api/v1/admin/group-reports/counts", () =>
    HttpResponse.json({ data: { pending: groupStatus === "pending" ? 1 : 0 }, meta }),
  ),
  http.patch("/api/v1/admin/group-reports/21", async ({ request }) => {
    groupPatches.push(await request.json());
    groupStatus = "dismissed";
    return HttpResponse.json({ data: groupReport(), meta });
  }),
  http.get("/api/v1/admin/user-reports", ({ request }) => {
    const wanted = new URL(request.url).searchParams.get("status") ?? "pending";
    const items = wanted === "all" || wanted === peopleStatus ? [userCase()] : [];
    return HttpResponse.json({ data: items, page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 }, meta });
  }),
  http.get("/api/v1/admin/user-reports/counts", () =>
    HttpResponse.json({ data: { pending: peopleStatus === "pending" ? 1 : 0 }, meta }),
  ),
  http.patch("/api/v1/admin/user-reports/:id", async ({ request, params }) => {
    userPatches.push({ id: String(params.id), body: await request.json() });
    peopleStatus = "handled";
    return HttpResponse.json({ data: userCase(), meta });
  }),
  http.put("/api/v1/admin/users/7/dm-strangers-revoked", async ({ request }) => {
    const body = (await request.json()) as { revoked: boolean };
    puts.push(body);
    revoked = body.revoked;
    // The person, as the lookup answers it.
    return HttpResponse.json({
      data: { id: 7, name: "Sofie Spam", email: "s@x.test", canInvite: true, invitedBy: null, invitedCount: 0, reviewAccount: false, dmStrangersRevoked: revoked },
      meta,
    });
  }),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  can.administerSite = true;
  revoked = false;
  reportedGone = false;
  category = null;
  status = "pending";
  groupStatus = "pending";
  groupPatches.length = 0;
  peopleStatus = "pending";
  personGone = false;
  userPatches.length = 0;
  contentStatus = "pending";
  contentOutcome = null;
  withPictures = false;
  contentStates.length = 0;
  verdicts.length = 0;
  puts.length = 0;
  patches.length = 0;
});
afterAll(() => server.close());

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return render(<AdminReportsPage />, { wrapper });
}

describe("AdminReportsPage", () => {
  it("shows the frozen snapshot and the pending count", async () => {
    renderPage();
    expect(await screen.findByText("Køb mine ting")).toBeInTheDocument();
    expect(screen.getByText("Han skriver hele tiden")).toBeInTheDocument();
    // A picture's description, frozen with the words (OSO-1339).
    expect(screen.getByText("Et skilt med prisen", { exact: false })).toHaveTextContent(
      "Billede 1 – beskrivelse: Et skilt med prisen",
    );
    // The pending tab carries the count from /admin/dm-reports/counts.
    const messages = screen.getByRole("region", { name: "Beskeder" });
    expect(await within(messages).findByRole("button", { name: /\(1\)/ })).toBeInTheDocument();
  });

  it("switches 'Må ikke skrive til fremmede' on for the reported person", async () => {
    renderPage();
    const toggle = await screen.findByRole("switch", { name: "Må ikke skrive til fremmede" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);
    await waitFor(() => expect(puts).toEqual([{ revoked: true }]));
    await waitFor(() =>
      expect(screen.getByRole("switch", { name: "Må ikke skrive til fremmede" })).toHaveAttribute("aria-checked", "true"),
    );
  });

  it("is a site moderator's too, without the switch on the person or the reported people", async () => {
    can.administerSite = false;
    renderPage();
    expect(await screen.findByText("Køb mine ting")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Markér anmeldelsen af Sofie Spam som behandlet" })).toBeInTheDocument();
    expect(screen.queryByRole("switch")).toBeNull();
    // The people's queue stays a site admin's (drizzle/0224).
    expect(screen.queryByRole("region", { name: "Personer" })).toBeNull();
  });

  it("names a deleted account 'Slettet bruger' and offers no switch for it (OSO-1614)", async () => {
    reportedGone = true;
    renderPage();
    expect(await screen.findByText("Olga Offer anmeldte Slettet bruger")).toBeInTheDocument();
    expect(screen.getByText("Køb mine ting")).toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "Må ikke skrive til fremmede" })).toBeNull();
  });

  it("marks a report handled, and it leaves the pending tab", async () => {
    renderPage();
    await screen.findByText("Køb mine ting");
    const messages = screen.getByRole("region", { name: "Beskeder" });
    fireEvent.click(within(messages).getByRole("button", { name: "Markér anmeldelsen af Sofie Spam som behandlet" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Markér som behandlet" }));
    await waitFor(() => expect(patches).toEqual([{ status: "handled" }]));
    await waitFor(() => expect(screen.queryByText("Køb mine ting")).toBeNull());
  });

  it("lists a reported group with its reason and text, and dismisses it with a note", async () => {
    renderPage();
    const groups = screen.getByRole("region", { name: "Grupper" });
    expect(await within(groups).findByText("Olga Offer anmeldte Svindelklubben")).toBeInTheDocument();
    expect(within(groups).getByText("Spam eller svindel")).toBeInTheDocument();
    expect(within(groups).getByText("De sælger falske billetter")).toBeInTheDocument();
    expect(await within(groups).findByRole("button", { name: /\(1\)/ })).toBeInTheDocument();

    fireEvent.click(within(groups).getByRole("button", { name: "Afvis Olga Offers anmeldelse" }));
    const dialog = await screen.findByRole("dialog");
    const noteField = within(dialog).getByRole("textbox", { name: "Valgfri note om, hvorfor anmeldelsen afvises" });
    expect(noteField).toHaveAccessibleDescription(/Intern note/);
    fireEvent.change(noteField, { target: { value: "Ikke svindel" } });
    fireEvent.change(within(dialog).getByLabelText("Svar til den, der anmeldte (valgfrit)"), { target: { value: "Gruppen er i orden" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Afvis anmeldelse" }));
    await waitFor(() => expect(groupPatches).toEqual([{ status: "dismissed", note: "Ikke svindel", reply: "Gruppen er i orden" }]));
    await waitFor(() => expect(within(groups).queryByText("De sælger falske billetter")).toBeNull());
  });

  it("shows the server's case: the real count, the newest reports, and one verdict on its newest", async () => {
    renderPage();
    const people = screen.getByRole("region", { name: "Personer" });
    expect(await within(people).findByRole("link", { name: "Falsk Frede" })).toHaveAttribute("href", "/profil/77");
    expect(within(people).getByText(/12 anmeldelser · Id 77/)).toBeInTheDocument();
    // The whole case per reason, the ten not carried included, and the verdict closes the hidden ones too.
    expect(
      within(people).getByText(
        "Falsk profil, eller udgiver sig for at være en anden: 9 · Hadefuld eller chikanerende: 3",
      ),
    ).toBeInTheDocument();
    expect(
      within(people).getByText("10 ældre anmeldelser vises ikke her. Afgørelsen lukker også dem."),
    ).toBeInTheDocument();
    expect(within(people).getByRole("link", { name: "Åbn i Brugere" })).toHaveAttribute("href", "/admin/brugere?id=77");
    // Every report, newest first: reason, reporter, words.
    const items = within(people).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("Falsk profil, eller udgiver sig for at være en anden");
    expect(items[0]).toHaveTextContent("Anmeldt af Bo Borger");
    expect(items[0]).toHaveTextContent("Det er ikke ham");
    expect(items[1]).toHaveTextContent("Hadefuld eller chikanerende");
    expect(items[1]).toHaveTextContent("Anmeldt af Olga Offer");
    expect(await within(people).findByRole("button", { name: /\(1\)/ })).toBeInTheDocument();

    // One pair of buttons for the card, on its newest report.
    expect(within(people).getAllByRole("button", { name: "Markér alle anmeldelser af Falsk Frede som behandlet" })).toHaveLength(1);
    fireEvent.click(within(people).getByRole("button", { name: "Markér alle anmeldelser af Falsk Frede som behandlet" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Konto lukket" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Markér som behandlet" }));
    await waitFor(() => expect(userPatches).toEqual([{ id: "32", body: { status: "handled", note: "Konto lukket" } }]));
    await waitFor(() => expect(within(people).queryByText("Det er ikke ham")).toBeNull());
    expect(within(people).getByText("Ingen anmeldte personer endnu")).toBeInTheDocument();
  });

  it("shows an erased person's case as a deleted account, with the id it had and no Brugere link", async () => {
    personGone = true;
    renderPage();
    const people = screen.getByRole("region", { name: "Personer" });
    expect(await within(people).findByText("En slettet konto")).toBeInTheDocument();
    expect(within(people).queryByRole("link", { name: "Falsk Frede" })).toBeNull();
    expect(within(people).getByText(/12 anmeldelser · Id 77/)).toBeInTheDocument();
    // No account left to open on /admin/brugere.
    expect(within(people).queryByRole("link", { name: "Åbn i Brugere" })).toBeNull();
  });

  it("shows one card per reported comment, with every report on it: who, the category, their words", async () => {
    renderPage();
    const content = screen.getByRole("region", { name: "Ulovligt indhold i opslag og kommentarer" });
    expect(await within(content).findByText("Kommentar i Svindelklubben")).toBeInTheDocument();
    expect(within(content).getByRole("heading", { name: "2 anmeldelser" })).toBeInTheDocument();
    expect(within(content).getByText("Olga Offer: Trusler eller vold")).toBeInTheDocument();
    expect(within(content).getByText("Bente Bange: Hadtale")).toBeInTheDocument();
    expect(within(content).getByText("Han truer mig")).toBeInTheDocument();
    expect(within(content).getByRole("link", { name: "Åbn kommentaren" })).toHaveAttribute(
      "href",
      "/grupper/5/opslag/900#kommentar-902",
    );
    expect(within(content).getByText("Jeg ved, hvor du bor")).toBeInTheDocument();
    expect(within(content).getByText("Skrevet af Tore Trussel")).toBeInTheDocument();
    expect(within(content).getByText("Synligt i gruppen")).toBeInTheDocument();
    expect(within(content).getByRole("button", { name: "Skjul kommentaren" })).toBeInTheDocument();
    expect(within(content).getByRole("button", { name: "Slet kommentaren" })).toBeInTheDocument();
    expect(within(content).getByRole("button", { name: "Afvis anmeldelsen af kommentaren" })).toBeInTheDocument();
  });

  it("starts on Åbne and switches to Afvist", async () => {
    renderPage();
    const content = screen.getByRole("region", { name: "Ulovligt indhold i opslag og kommentarer" });
    expect(await within(content).findByRole("button", { name: "Åbne" })).toHaveAttribute("aria-pressed", "true");
    await within(content).findByText("Kommentar i Svindelklubben");
    expect(contentStates).toEqual(["open"]);
    fireEvent.click(within(content).getByRole("button", { name: "Afvist" }));
    expect(await within(content).findByText("Ingen afviste anmeldelser")).toBeInTheDocument();
    expect(contentStates).toContain("dismissed");
  });

  it("shows the pictures as buttons that open the viewer, with what each is said to show", async () => {
    withPictures = true;
    renderPage();
    const content = screen.getByRole("region", { name: "Ulovligt indhold i opslag og kommentarer" });
    const first = await within(content).findByRole("button", { name: "Vis billede 1 af 2" });
    expect(within(content).getByRole("button", { name: "Vis billede 2 af 2" })).toBeInTheDocument();
    expect(within(content).getByText("Et kort med en adresse")).toBeInTheDocument();
    fireEvent.click(first);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("hides a reported comment as Theta's with a note; it leaves Åbne and offers Vis igen under Skjult (OSO-1595)", async () => {
    renderPage();
    const content = screen.getByRole("region", { name: "Ulovligt indhold i opslag og kommentarer" });
    fireEvent.click(await within(content).findByRole("button", { name: "Skjul kommentaren" }));
    const dialog = await screen.findByRole("dialog", { name: "Skjul som Theta" });
    expect(within(dialog).getByLabelText("Note (valgfri)")).toHaveAccessibleDescription(/sendes til forfatteren/);
    fireEvent.change(within(dialog).getByLabelText("Note (valgfri)"), {
      target: { value: "Trussel mod en navngiven person" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Skjul" }));
    await waitFor(() =>
      expect(verdicts).toEqual([{ action: "hide", body: { note: "Trussel mod en navngiven person" } }]),
    );
    expect(await within(content).findByText("Ingen åbne anmeldelser")).toBeInTheDocument();
    fireEvent.click(within(content).getByRole("button", { name: "Skjult" }));
    expect(await within(content).findByRole("button", { name: "Vis kommentaren igen" })).toBeInTheDocument();
    expect(within(content).queryByRole("button", { name: "Skjul kommentaren" })).toBeNull();
    expect(within(content).getAllByText("Skjult af Theta").length).toBeGreaterThan(0);
    expect(within(content).getAllByText("Note: Trussel mod en navngiven person").length).toBeGreaterThan(0);
  });

  it("dismisses without a note; under Afvist it offers no verdict", async () => {
    renderPage();
    const content = screen.getByRole("region", { name: "Ulovligt indhold i opslag og kommentarer" });
    fireEvent.click(await within(content).findByRole("button", { name: "Afvis anmeldelsen af kommentaren" }));
    const dialog = await screen.findByRole("dialog", { name: "Afvis anmeldelsen" });
    // Nobody is sent a dismissal's note, and the field says so.
    expect(within(dialog).getByLabelText("Note (valgfri)")).toHaveAccessibleDescription(/Intern note/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Afvis" }));
    await waitFor(() => expect(verdicts).toEqual([{ action: "dismiss", body: {} }]));
    fireEvent.click(await within(content).findByRole("button", { name: "Afvist" }));
    expect(await within(content).findByText("Kommentar i Svindelklubben")).toBeInTheDocument();
    expect(within(content).getAllByText("Afvist").length).toBeGreaterThan(1);
    for (const name of ["Skjul kommentaren", "Slet kommentaren", "Afvis anmeldelsen af kommentaren", "Vis kommentaren igen"]) {
      expect(within(content).queryByRole("button", { name })).toBeNull();
    }
  });

  it("sends a reply to the reporters with a dismissal, and offers none with a removal", async () => {
    renderPage();
    const content = screen.getByRole("region", { name: "Ulovligt indhold i opslag og kommentarer" });
    fireEvent.click(await within(content).findByRole("button", { name: "Skjul kommentaren" }));
    const hide = await screen.findByRole("dialog", { name: "Skjul som Theta" });
    expect(within(hide).queryByLabelText("Svar til den, der anmeldte (valgfrit)")).toBeNull();
    fireEvent.click(within(hide).getByRole("button", { name: "Luk" }));
    fireEvent.click(within(content).getByRole("button", { name: "Afvis anmeldelsen af kommentaren" }));
    const dialog = await screen.findByRole("dialog", { name: "Afvis anmeldelsen" });
    fireEvent.change(within(dialog).getByLabelText("Svar til den, der anmeldte (valgfrit)"), { target: { value: "Det er ikke en trussel" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Afvis" }));
    await waitFor(() => expect(verdicts).toEqual([{ action: "dismiss", body: { reply: "Det er ikke en trussel" } }]));
  });

  it("says a message report is about illegal content, and which kind", async () => {
    category = "fraud";
    renderPage();
    const messages = screen.getByRole("region", { name: "Beskeder" });
    expect(await within(messages).findByText("Ulovligt indhold: Svindel")).toBeInTheDocument();
  });

  it("says nothing of the kind on an ordinary message report", async () => {
    renderPage();
    const messages = screen.getByRole("region", { name: "Beskeder" });
    expect(await within(messages).findByText("Køb mine ting")).toBeInTheDocument();
    expect(within(messages).queryByText(/Ulovligt indhold/)).toBeNull();
  });
});
