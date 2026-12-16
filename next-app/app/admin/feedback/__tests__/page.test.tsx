import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import AdminFeedbackPage from "../page";
import type { ReactNode } from "react";

/**
 * `useMe` rather than `useCurrentUser`: the gate is `can.administerSite`, the
 * SERVER's own predicate — the same one `/admin/feedbacks` enforces — not a
 * boolean the client derives from a role (D11).
 */
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useMe: () => ({ data: { can: { administerSite: true } }, isLoading: false }),
}));

vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));

const meta = { requestId: "req_test" };

function feedback(over: Record<string, unknown>) {
  return {
    id: 1,
    submittedBy: {
      id: 2,
      name: "Bruger Brugersen",
      avatar: { small: "/a/s.png", medium: "/a/m.png", large: "/a/l.png" },
    },
    submittedByEmail: "bruger@example.com",
    // Widened because every caller overrides it with a string: inferred as a
    // bare `null` the search handler's `message?.includes(q)` narrows to
    // `never`, which fails typecheck even though the tests themselves pass.
    message: null as string | null,
    voiceUrl: null,
    imageUrls: [] as string[],
    transcript: null,
    transcribedAt: null,
    clientInfo: null as string | null,
    createdAt: "2026-08-01T10:00:00Z",
    status: "open",
    linearIssueIdentifier: null,
    linearIssueUrl: null,
    repliedBy: null,
    replySubject: null,
    replyBody: null,
    repliedAt: null,
    replies: [],
    fixedAt: null,
    awaitingFixReply: false,
    fixReplyDraft: null,
    can: { setStatus: true, createLinearIssue: true, transcribe: true, reply: true, linkLinearIssue: true },
    ...over,
  };
}

const OPEN = feedback({ id: 1, message: "Knappen virker ikke", clientInfo: "Safari 18 · iOS" });
const SOLVED = feedback({ id: 2, message: "Det er fikset nu", status: "solved" });
const IGNORED = feedback({ id: 3, message: "Ikke relevant", status: "ignored" });

const requestedStatuses: (string | null)[] = [];
const requestedSearches: (string | null)[] = [];

const server = setupServer(
  http.get("/api/v1/admin/feedbacks", ({ request }) => {
    const url = new URL(request.url);
    const status = url.searchParams.get("status");
    const q = url.searchParams.get("q");
    requestedStatuses.push(status);
    requestedSearches.push(q);
    const all = [OPEN, SOLVED, IGNORED];
    let items = status ? all.filter((f) => f.status === status) : all;
    if (q) items = items.filter((f) => f.message?.includes(q));
    return HttpResponse.json({
      data: items,
      page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 },
      meta,
    });
  }),
  http.post("/api/v1/admin/feedbacks/sync-linear", () =>
    HttpResponse.json({
      data: [feedback({ id: 4, status: "solved" })],
      page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 },
      meta: { ...meta, sideEffects: { linearIssuesChecked: 2, linearIssuesSkipped: 0 } },
    })
  ),
  /**
   * THE FACETS (OSO-433). Deliberately computed from the SAME fixture array
   * and the SAME two narrowing filters as the list handler above, because
   * that is the property the real endpoint promises and the only one worth
   * testing: a tab's number and the page behind it describe one set of rows.
   * `status` is not read here — it is the axis being faceted.
   */
  http.get("/api/v1/admin/feedbacks/counts", ({ request }) => {
    const url = new URL(request.url);
    const q = url.searchParams.get("q");
    const hasLinear = url.searchParams.get("hasLinearIssue");
    let rows = [OPEN, SOLVED, IGNORED];
    if (q) rows = rows.filter((f) => f.message?.includes(q));
    if (hasLinear === "false") rows = rows.filter((f) => !f.linearIssueIdentifier);
    const of = (status: string) => rows.filter((f) => f.status === status).length;
    return HttpResponse.json({
      data: {
        all: rows.length,
        open: of("open"),
        solved: of("solved"),
        ignored: of("ignored"),
        awaitingFixReply: rows.filter((f) => f.awaitingFixReply).length,
      },
      meta: { ...meta, scope: "administrative" },
    });
  }),
  // NO `/session/csrf.json` HANDLER, and none is missing: `/api/v1` has no
  // CSRF token (D6). The mutation below carries `X-Theta-Client` instead, so
  // there is no handshake request to intercept.
);

beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  requestedStatuses.length = 0;
  requestedSearches.length = 0;
});
afterAll(() => server.close());

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  }
  return render(<AdminFeedbackPage />, { wrapper: Wrapper });
}

describe("AdminFeedbackPage", () => {
  it.each([
    ["solved", "Det er fikset nu"],
    ["ignored", "Ikke relevant"],
  ])("collapses %s feedback to a single line and expands it on click", async (_status, text) => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /^Alle/ }));

    // The open item shows its full card (action buttons visible)…
    await screen.findByRole("button", { name: new RegExp(text) });
    await screen.findByText("Knappen virker ikke");
    expect(screen.getByRole("button", { name: "Markér Bruger Brugersens feedback som løst" })).toBeInTheDocument();

    // …while the handled one is a compact summary row with no actions of its own.
    const collapsed = screen.getByRole("button", { name: new RegExp(text) });
    expect(screen.queryByRole("button", { name: /Genåbn/ })).not.toBeInTheDocument();

    fireEvent.click(collapsed);

    // Expanded: the full card for that item is now rendered.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Genåbn/ })).toBeInTheDocument(),
    );
  });

  it("opens on the open tab, so only what is waiting is listed", async () => {
    renderPage();
    await screen.findByText("Knappen virker ikke");
    expect(requestedStatuses).toEqual(["open"]);
    expect(screen.queryByRole("button", { name: /Det er fikset nu/ })).not.toBeInTheDocument();
  });

  it("shows the device the member sent along, and nothing for one who did not", async () => {
    renderPage();
    await screen.findByText("Knappen virker ikke");
    expect(screen.getByText("Enhed: Safari 18 · iOS")).toBeInTheDocument();
    expect(screen.getAllByText(/^Enhed:/)).toHaveLength(1);
  });

  it("requests the chosen status from the server when filtering", async () => {
    renderPage();
    await screen.findByText("Knappen virker ikke");

    fireEvent.click(screen.getByRole("button", { name: /^Alle/ }));

    await waitFor(() => expect(requestedStatuses).toContain(null));
    await screen.findByRole("button", { name: /Det er fikset nu/ });
  });

  /**
   * OSO-433. The buttons carried no number at all, because the `counts{}`
   * block they used to read was a total on a collection and §1.3 deleted it.
   * The numbers are back from an aggregate resource of their own — which is
   * why this asserts the SERVER's numbers rather than the length of whatever
   * page happens to be loaded.
   */
  it("shows the per-status counts from the aggregate on the filter buttons", async () => {
    renderPage();
    await screen.findByText("Knappen virker ikke");

    for (const [label, count] of [
      ["Alle", "3"],
      ["Åbne", "1"],
      ["Løste", "1"],
      ["Ignorerede", "1"],
    ]) {
      const button = await screen.findByRole("button", {
        name: new RegExp(`^${label} ${count}$`),
      });
      expect(button).toBeInTheDocument();
    }
  });

  /**
   * The tabs face STATUS, so choosing one narrows the list and must not narrow
   * the numbers — otherwise "Åbne 1" becomes "Alle 1" the moment you click it
   * and the screen stops being able to say how much is waiting elsewhere.
   */
  it("keeps every count when a status tab is chosen", async () => {
    renderPage();
    await screen.findByRole("button", { name: /^Alle 3$/ });

    fireEvent.click(screen.getByRole("button", { name: /^Løste/ }));

    await waitFor(() => expect(requestedStatuses).toContain("solved"));
    expect(screen.getByRole("button", { name: /^Alle 3$/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Åbne 1$/ })).toBeInTheDocument();
  });

  /** The search narrows both, from one predicate. */
  it("narrows the counts with the search term, exactly as it narrows the list", async () => {
    renderPage();
    await screen.findByRole("button", { name: /^Alle 3$/ });

    fireEvent.change(screen.getByPlaceholderText(/Søg på navn/), {
      target: { value: "fikset" },
    });

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Alle 1$/ })).toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: /^Løste 1$/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Åbne 0$/ })).toBeInTheDocument();
  });

  it("sends the search term to the server, debounced", async () => {
    renderPage();
    await screen.findByText("Knappen virker ikke");

    fireEvent.change(screen.getByPlaceholderText(/Søg på navn/), { target: { value: "fikset" } });

    await waitFor(() => expect(requestedSearches).toContain("fikset"));
    await waitFor(() =>
      expect(screen.queryByText("Knappen virker ikke")).not.toBeInTheDocument(),
    );
  });

  it("syncs with Linear and reports the result", async () => {
    renderPage();
    await screen.findByText("Knappen virker ikke");

    fireEvent.click(screen.getByRole("button", { name: /Synkronisér med Linear/ }));

    // The sentence is assembled from several interpolations, so match on the
    // paragraph's whole textContent rather than a single text node. The
    // explicit timeout is for CI: a loaded runner overshoots waitFor's 1s
    // default, which is what made this go red there while passing locally.
    await screen.findByText(
      (_content, element) =>
        element?.tagName.toLowerCase() === "p" &&
        /Tjekkede 2 sager i Linear — opdaterede 1\./.test(element.textContent ?? ""),
      {},
      { timeout: 5000 },
    );
  });

  /**
   * A PARTIAL SWEEP AND A CLEAN ONE ARE THE SAME 200. One unreadable Linear
   * issue is skipped rather than fatal, so `linearIssuesSkipped` is the only
   * signal an admin gets that the queue has stopped moving — swallowing it
   * into "synkronisering færdig" is the regression this pins.
   */
  it("surfaces skipped Linear issues instead of reporting a clean sweep", async () => {
    server.use(
      http.post("/api/v1/admin/feedbacks/sync-linear", () =>
        HttpResponse.json({
          data: [],
          page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 },
          meta: { ...meta, sideEffects: { linearIssuesChecked: 3, linearIssuesSkipped: 2 } },
        })
      )
    );

    renderPage();
    await screen.findByText("Knappen virker ikke");

    fireEvent.click(screen.getByRole("button", { name: /Synkronisér med Linear/ }));

    await screen.findByText(
      (_content, element) =>
        element?.tagName.toLowerCase() === "p" &&
        /2 sager kunne ikke læses og blev sprunget over\./.test(element.textContent ?? ""),
      {},
      { timeout: 5000 },
    );
  });

  /**
   * "FIKSET – MANGLER SVAR". A tab of its own with its count, asking the
   * server for `awaitingFixReply=true`; each row carries a banner whose
   * "Skriv svar" opens the reply form with the server's draft in it.
   */
  it("lists fixed-but-unanswered feedback and opens the reply form with the draft", async () => {
    const FIXED = feedback({
      id: 5,
      message: "Billedet drejer forkert",
      status: "solved",
      fixedAt: "2026-11-03T09:00:00Z",
      awaitingFixReply: true,
      linearIssueIdentifier: "OSO-77",
      linearIssueUrl: "https://linear.app/oso/issue/OSO-77",
      fixReplyDraft: { subject: "Vi har rettet det, du skrev om", body: "Det er rettet nu." },
    });
    let asked: string | null = null;
    server.use(
      http.get("/api/v1/admin/feedbacks", ({ request }) => {
        const url = new URL(request.url);
        if (url.searchParams.get("awaitingFixReply") === "true") asked = "fixed";
        return HttpResponse.json({
          data: asked === "fixed" ? [FIXED] : [OPEN],
          page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 },
          meta,
        });
      }),
      http.get("/api/v1/admin/feedbacks/counts", () =>
        HttpResponse.json({
          data: { all: 2, open: 1, solved: 1, ignored: 0, awaitingFixReply: 1 },
          meta: { ...meta, scope: "administrative" },
        }),
      ),
    );

    renderPage();
    const tab = await screen.findByRole("button", { name: /^Fikset – mangler svar 1$/ });
    fireEvent.click(tab);

    // Not folded away like other solved rows: it is still work.
    await screen.findByText("Billedet drejer forkert");
    expect(asked).toBe("fixed");
    expect(screen.getByText(/Rettet i Linear .* afsenderen har ikke fået svar endnu/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Skriv svar" }));
    expect(screen.getByDisplayValue("Vi har rettet det, du skrev om")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Det er rettet nu.")).toBeInTheDocument();
  });

  it("shows every reply, and whether each is a comment in Linear yet", async () => {
    const ANSWERED = feedback({
      id: 6,
      message: "To svar",
      linearIssueIdentifier: "OSO-78",
      linearIssueUrl: "https://linear.app/oso/issue/OSO-78",
      replies: [
        { id: 61, subject: "Tak", body: "Vi kigger på det", repliedBy: null, sentAt: "2026-11-01T09:00:00Z", postedToLinear: true },
        { id: 62, subject: "Rettet", body: "Nu virker det", repliedBy: null, sentAt: "2026-11-02T09:00:00Z", postedToLinear: false },
      ],
    });
    server.use(
      http.get("/api/v1/admin/feedbacks", () =>
        HttpResponse.json({
          data: [ANSWERED],
          page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 },
          meta,
        }),
      ),
    );

    renderPage();
    await screen.findByText("Vi kigger på det");
    expect(screen.getByText("Nu virker det")).toBeInTheDocument();
    expect(screen.getByText("2 svar")).toBeInTheDocument();
    expect(screen.getByText(/^i Linear$/)).toBeInTheDocument();
    expect(screen.getByText(/^ikke i Linear endnu$/)).toBeInTheDocument();
  });

  it("links a feedback to an existing Linear issue", async () => {
    let posted: unknown = null;
    server.use(
      http.post("/api/v1/admin/feedbacks/1/linear-issue/link", async ({ request }) => {
        posted = await request.json();
        return HttpResponse.json({
          data: { ...OPEN, linearIssueIdentifier: "OSO-12", linearIssueUrl: "https://linear.app/oso/issue/OSO-12" },
          meta,
        });
      }),
    );

    renderPage();
    await screen.findByText("Knappen virker ikke");
    fireEvent.click(screen.getByRole("button", { name: "Knyt til sag" }));
    fireEvent.change(screen.getByPlaceholderText(/OSO-123 eller link/), { target: { value: "OSO-12" } });
    fireEvent.click(screen.getByRole("button", { name: "Knyt" }));

    await waitFor(() => expect(posted).toEqual({ issue: "OSO-12" }));
  });
});
