import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LocaleProvider } from "@/lib/i18n/client";
import AdminUsersPage from "../page";

/**
 * /admin/brugere: look a person up, suspend them, lift it, and delete the
 * account behind a dialog that shows what goes and wants the name typed. The
 * hooks and the client are real; only the network is stubbed.
 */

vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
let searchParams = new URLSearchParams();
vi.mock("next/navigation", () => ({ useSearchParams: () => searchParams }));
let administerSite = true;
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  meKey: ["v1", "me"],
  useMe: () => ({ data: { id: 1, name: "Ida", can: { administerSite } }, isLoading: false }),
}));

const meta = { requestId: "req_test" };
let suspension: { until: string | null } | null = null;
const suspendPuts: string[] = [];
let lifts = 0;
let deletes = 0;
let twoStepReset = false;
let soleAdminGroups: { id: number; name: string; slug: string }[] = [];

const person = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  name: id === 1 ? "Ida" : "Anna Holm",
  email: id === 1 ? "ida@example.com" : "anna@example.com",
  canInvite: true,
  invitedBy: null,
  invitedCount: 0,
  reviewAccount: false,
  dmStrangersRevoked: false,
  verification: { mitIdVerifiedAt: null, theta: null, request: null },
  siteAdmin: false,
  twoStep: false,
  suspension,
  ...extra,
});

const server = setupServer(
  http.get("*/api/v1/admin/users/lookup", ({ request }) => {
    const q = new URL(request.url).searchParams.get("q");
    if (q === "42") return HttpResponse.json({ data: person(42), meta });
    if (q === "43") return HttpResponse.json({ data: person(43, { name: "Bo Staff", siteAdmin: true, twoStep: !twoStepReset }), meta });
    if (q === "7") return HttpResponse.json({ data: person(7, { name: "Bo Admin", siteAdmin: true }), meta });
    if (q === "1") return HttpResponse.json({ data: person(1), meta });
    return HttpResponse.json(
      { error: { code: "notFound", message: "Findes ikke.", fields: null, retryAfter: null }, meta },
      { status: 404 },
    );
  }),
  http.put("*/api/v1/admin/users/42/suspension", async ({ request }) => {
    const { length } = (await request.json()) as { length: string };
    suspendPuts.push(length);
    suspension = { until: length === "untilLifted" ? null : "2026-12-15T12:00:00.000Z" };
    return HttpResponse.json({ data: person(42), meta });
  }),
  http.delete("*/api/v1/admin/users/42/suspension", () => {
    lifts += 1;
    suspension = null;
    return HttpResponse.json({ data: person(42), meta });
  }),
  http.get("*/api/v1/admin/users/42/deletion-preview", () =>
    HttpResponse.json({
      data: { posts: 12, messages: 3, documents: 2, events: 1, soleAdminGroups, lastSiteAdmin: false },
      meta,
    }),
  ),
  // The security log (OSO-2225): a staff act, one by the person, one of a kind added later.
  http.get("*/api/v1/admin/users/:id/security-events", () =>
    HttpResponse.json({
      data: [
        { id: 5, kind: "two_step_reset_by_admin", actorId: 1, detail: {}, createdAt: "2026-12-09T12:00:00.000Z" },
        { id: 4, kind: "two_step_reset_mitid", actorId: 42, detail: {}, createdAt: "2026-12-09T11:00:00.000Z" },
        { id: 3, kind: "review_account_set", actorId: 1, detail: { enabled: true }, createdAt: "2026-12-09T10:00:00.000Z" },
        { id: 2, kind: "factor_added", actorId: 42, detail: {}, createdAt: "2026-12-08T10:00:00.000Z" },
        { id: 1, kind: "something_new", actorId: null, detail: {}, createdAt: "2026-12-07T10:00:00.000Z" },
      ],
      page: { nextCursor: null, prevCursor: null, hasMore: false },
      meta,
    }),
  ),
  http.post("*/api/v1/admin/users/43/two-step-reset", () => {
    twoStepReset = true;
    return new HttpResponse(null, { status: 204 });
  }),
  http.delete("*/api/v1/admin/users/42", () => {
    deletes += 1;
    return new HttpResponse(null, { status: 204 });
  }),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  cleanup();
  administerSite = true;
  searchParams = new URLSearchParams();
  suspension = null;
  suspendPuts.length = 0;
  lifts = 0;
  deletes = 0;
  twoStepReset = false;
  soleAdminGroups = [];
});
afterAll(() => server.close());

function renderPage(locale?: "en") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      {locale ? (
        <LocaleProvider locale="en" enabled>
          <AdminUsersPage />
        </LocaleProvider>
      ) : (
        <AdminUsersPage />
      )}
    </QueryClientProvider>,
  );
}

function lookUp(value: string, label = /Person \(e-mail eller id\)/, button = "Slå op") {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: button }));
}

describe("/admin/brugere", () => {
  it("is for platform admins only", () => {
    administerSite = false;
    renderPage();
    expect(screen.getByText("Ingen adgang")).toBeInTheDocument();
    expect(screen.queryByLabelText(/Person \(e-mail eller id\)/)).toBeNull();
  });

  it("shows the person's status, suspends them for 30 days and lifts it", async () => {
    renderPage();
    lookUp("42");
    expect(await screen.findByText("Anna Holm")).toBeInTheDocument();
    expect(screen.getByText("Aktiv")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ophæv suspension" })).toBeNull();

    fireEvent.change(screen.getByLabelText("Hvor længe"), { target: { value: "30d" } });
    fireEvent.click(screen.getByRole("button", { name: "Suspender" }));
    expect(await screen.findByText("Kontoen er suspenderet.")).toBeInTheDocument();
    expect(await screen.findByText(/^Suspenderet til 15\. december/)).toBeInTheDocument();
    expect(suspendPuts).toEqual(["30d"]);

    fireEvent.click(screen.getByRole("button", { name: "Ophæv suspension" }));
    expect(await screen.findByText("Suspensionen er ophævet.")).toBeInTheDocument();
    expect(await screen.findByText("Aktiv")).toBeInTheDocument();
    expect(lifts).toBe(1);
  });

  it("looks the person in ?id= up at once, as /admin/reports links to them (OSO-1596)", async () => {
    searchParams = new URLSearchParams("id=42");
    renderPage();
    expect(await screen.findByText("Anna Holm")).toBeInTheDocument();
    expect(screen.getByLabelText(/Person \(e-mail eller id\)/)).toHaveValue("42");
    expect(screen.getByRole("button", { name: "Suspender" })).toBeInTheDocument();
  });

  it("shows the person's security log in words, a kind it does not know included", async () => {
    renderPage();
    lookUp("42");
    expect(await screen.findByText("App-review-konto slået til")).toBeInTheDocument();
    expect(screen.getByText("Metode tilføjet")).toBeInTheDocument();
    expect(screen.getByText("Anden ændring")).toBeInTheDocument();
    // An admin reset says "(af personalet)" once, from the row, not twice.
    expect(screen.getByText("Totrinsbekræftelse nulstillet")).toBeInTheDocument();
    expect(screen.getByText("Totrinsbekræftelse nulstillet med MitID")).toBeInTheDocument();
    expect(screen.queryByText(/something_new/)).toBeNull();
    expect(screen.getAllByText("(af personalet)")).toHaveLength(2);
  });

  it("resets a staff member's two-step behind a confirmation, and offers it for nobody without it (D7.3)", async () => {
    renderPage();
    lookUp("42");
    expect(await screen.findByText("Anna Holm")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Nulstil totrinsbekræftelse" })).toBeNull();
    lookUp("43");
    fireEvent.click(await screen.findByRole("button", { name: "Nulstil totrinsbekræftelse" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Nulstil totrinsbekræftelse for Bo Staff?");
    expect(twoStepReset).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Nulstil" }));
    expect(await screen.findByText("Totrinsbekræftelse er nulstillet.")).toBeInTheDocument();
    expect(twoStepReset).toBe(true);
  });

  it("says 'until lifted' for a suspension with no end", async () => {
    suspension = { until: null };
    renderPage();
    lookUp("42");
    expect(await screen.findByText("Suspenderet, til det ophæves")).toBeInTheDocument();
  });

  it("offers nothing for a platform admin, nor for yourself", async () => {
    renderPage();
    lookUp("7");
    expect(await screen.findByText(/^Platformadministrator\./)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Suspender" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Slet konto …" })).toBeNull();

    lookUp("1");
    expect(await screen.findByText(/^Det er dig\./)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Suspender" })).toBeNull();
  });

  it("deletes only once the counts are shown and the name is typed", async () => {
    renderPage();
    lookUp("42");
    fireEvent.click(await screen.findByRole("button", { name: "Slet konto …" }));

    const dialog = await screen.findByRole("dialog");
    expect(await screen.findByText('12 opslag og kommentarer og 3 beskeder bliver til "slettet".')).toBeInTheDocument();
    expect(screen.getByText("2 dokumenter og 1 begivenheder slettes.")).toBeInTheDocument();
    const confirm = screen.getByRole("button", { name: "Slet kontoen" });
    expect(confirm).toBeDisabled();

    const field = screen.getByLabelText("Skriv personens navn, Anna Holm, for at bekræfte");
    fireEvent.change(field, { target: { value: "Anna" } });
    expect(confirm).toBeDisabled();
    fireEvent.change(field, { target: { value: "anna holm" } });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);

    expect(await screen.findByText("Kontoen for Anna Holm er slettet.")).toBeInTheDocument();
    expect(dialog).not.toBeInTheDocument();
    expect(deletes).toBe(1);
  });

  it("refuses up front when they are the only admin of a group", async () => {
    soleAdminGroups = [{ id: 5, name: "Strikkeklubben", slug: "strikkeklubben" }];
    renderPage();
    lookUp("42");
    fireEvent.click(await screen.findByRole("button", { name: "Slet konto …" }));

    expect(await screen.findByText("Strikkeklubben")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Slet kontoen" })).toBeNull();
    expect(deletes).toBe(0);
  });

  it("renders in English", async () => {
    renderPage("en");
    lookUp("42", /Person \(email or id\)/, "Look up");
    expect(await screen.findByText("Active")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Suspend" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete account …" })).toBeInTheDocument();
  });
});
