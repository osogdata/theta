import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import SignupPage from "../page";

/**
 * The sign-up form's fields have labels, and a refusal about one field is said under it (WCAG 3.3.1, 3.3.2).
 * OSO-1495 (D9): the signup an invitation mail leads to names the parents it also joins.
 */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams("invite=tok"),
  usePathname: () => "/login/opret-konto",
}));

let currentMe: { id: number; name: string; email: string } | null = null;
vi.mock("@/lib/hooks/useConversations", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hooks/useConversations")>()),
  useMe: () => ({ data: currentMe, isPending: false, isLoading: false, isError: false }),
}));
const logout = vi.fn(async () => {});
vi.mock("@/lib/hooks/useLogout", () => ({ useLogout: () => logout }));

const meta = { requestId: "req_test" };
const refusal = (code: string, status: number, fields: unknown = null) =>
  HttpResponse.json({ error: { code, message: "Afvist.", fields, retryAfter: null }, meta }, { status });

const server = setupServer(
  http.get("/api/v1/invites/token/tok", () =>
    HttpResponse.json({
      data: {
        groupName: "Albumklubben",
        groupSlug: "albumklubben",
        groupDescriptionHtml: null,
        email: "ada@example.dk",
        isExistingUser: false,
        createdAt: "2026-11-01T10:00:00Z",
        declinedAt: null,
        alreadyMember: false,
      },
      meta,
    }),
  ),
);
beforeAll(() => server.listen({ onUnhandledRequest: "bypass" }));
afterEach(() => {
  server.resetHandlers();
  sessionStorage.clear();
  currentMe = null;
  logout.mockClear();
});
afterAll(() => server.close());

function invite(alsoJoins: { id: number; slug: string; name: string }[]) {
  return http.get("/api/v1/invites/token/:token", () =>
    HttpResponse.json({
      data: {
        groupName: "Strikkeklubben",
        groupSlug: "13",
        groupDescriptionHtml: null,
        email: "ny@example.dk",
        isExistingUser: false,
        createdAt: "2026-11-12T10:00:00Z",
        declinedAt: null,
        alreadyMember: false,
        alsoJoins,
      },
      meta,
    }),
  );
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return render(<SignupPage />, { wrapper });
}

async function fillIn() {
  fireEvent.change(await screen.findByLabelText("Fornavn(e)"), { target: { value: "Ada" } });
  fireEvent.change(screen.getByLabelText("Efternavn(e)"), { target: { value: "Lovelace" } });
}

describe("sign-up", () => {
  it("keeps the names typed when the page is left for the terms and come back to, never the password (OSO-1923)", async () => {
    const first = renderPage();
    await fillIn();
    fireEvent.change(screen.getByLabelText("Adgangskode (mindst 10 tegn)"), { target: { value: "hemmelig-kode" } });
    first.unmount();
    renderPage();
    await waitFor(() => expect(screen.getByLabelText("Fornavn(e)")).toHaveValue("Ada"));
    expect(screen.getByLabelText("Efternavn(e)")).toHaveValue("Lovelace");
    expect(screen.getByLabelText("Adgangskode (mindst 10 tegn)")).toHaveValue("");
    expect(JSON.stringify(sessionStorage)).not.toContain("hemmelig");
    expect(localStorage.length).toBe(0);
  });

  it("names every field by a visible label, the password's rule included", async () => {
    renderPage();
    expect(await screen.findByLabelText("Fornavn(e)")).toHaveAttribute("autocomplete", "given-name");
    expect(screen.getByLabelText("Efternavn(e)")).toHaveAttribute("autocomplete", "family-name");
    expect(screen.getByLabelText("E-mail")).toHaveAttribute("autocomplete", "email");
    expect(screen.getByLabelText("Adgangskode (mindst 10 tegn)")).toHaveAttribute("autocomplete", "new-password");
  });

  it("says under Opret konto how the information is handled, with the policy a link", async () => {
    renderPage();
    await screen.findByLabelText("Fornavn(e)");
    // OSO-1390: how the information is handled, said where the account is made.
    const policy = screen.getByRole("link", { name: "privatlivspolitik" });
    expect(policy.getAttribute("href")).toBe("/privatlivspolitik");
    expect(policy.parentElement!.textContent).toBe("Når du opretter en konto, accepterer du vores vilkår for brug, og vi behandler dine oplysninger som beskrevet i vores privatlivspolitik.");
    expect(screen.getByRole("link", { name: "vilkår for brug" })).toHaveAttribute("href", "/vilkaar-for-brug");
  });

  it("says a too-short password under the password field", async () => {
    renderPage();
    await fillIn();
    const password = screen.getByLabelText("Adgangskode (mindst 10 tegn)");
    fireEvent.change(password, { target: { value: "kort" } });
    fireEvent.submit(password.closest("form")!);
    expect(await screen.findByRole("alert")).toHaveTextContent("Adgangskoden skal være mindst 10 tegn.");
    expect(password).toHaveAttribute("aria-invalid", "true");
    expect(password).toHaveAccessibleDescription("Adgangskoden skal være mindst 10 tegn.");
  });

  it("says a taken address under the e-mail field", async () => {
    server.use(http.post("/api/v1/registrations", () => refusal("conflict", 409)));
    renderPage();
    await fillIn();
    const password = screen.getByLabelText("Adgangskode (mindst 10 tegn)");
    fireEvent.change(password, { target: { value: "hemmelig-kode" } });
    fireEvent.submit(password.closest("form")!);
    expect(await screen.findByRole("alert")).toHaveTextContent("Der findes allerede en konto med denne e-mail.");
    expect(screen.getByLabelText("E-mail")).toHaveAttribute("aria-invalid", "true");
    expect(password).not.toHaveAttribute("aria-invalid");
  });

  it("takes a field's refusal away once that field is typed in", async () => {
    renderPage();
    await fillIn();
    const password = screen.getByLabelText("Adgangskode (mindst 10 tegn)");
    fireEvent.change(password, { target: { value: "kort" } });
    fireEvent.submit(password.closest("form")!);
    await screen.findByRole("alert");
    fireEvent.change(password, { target: { value: "hemmelig-kode" } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(password).not.toHaveAttribute("aria-invalid");
  });

  it("keeps a refusal about no one field below the form, read out", async () => {
    server.use(http.post("/api/v1/registrations", () => refusal("forbidden", 403)));
    renderPage();
    await fillIn();
    const password = screen.getByLabelText("Adgangskode (mindst 10 tegn)");
    fireEvent.change(password, { target: { value: "hemmelig-kode" } });
    fireEvent.submit(password.closest("form")!);
    expect(await screen.findByRole("alert")).toHaveTextContent("Afvist.");
    expect(screen.getByLabelText("E-mail")).not.toHaveAttribute("aria-invalid");
  });
});

describe("a spent or unknown invitation", () => {
  it("says so and offers the open sign-up instead of a waiting list", async () => {
    server.use(http.get("/api/v1/invites/token/:token", () => refusal("gone", 410)));
    renderPage();
    expect(await screen.findByRole("heading", { name: "Ugyldig invitation" })).toBeInTheDocument();
    expect(screen.getByText(/Du kan stadig oprette en konto uden den/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Opret konto" })).toHaveAttribute("href", "/login/opret-konto");
    expect(screen.queryByText(/ventelisten/)).not.toBeInTheDocument();
  });
});

describe("signing up through an invitation", () => {
  it("names the parents the invitation also joins", async () => {
    server.use(invite([{ id: 11, slug: "11", name: "Horne Land" }]));
    renderPage();
    expect(await screen.findByText("Du bliver også medlem af Horne Land.")).toBeTruthy();
  });

  it("says nothing more for an invitation into a group with no parents to join", async () => {
    server.use(invite([]));
    renderPage();
    expect(await screen.findByText("Strikkeklubben")).toBeTruthy();
    expect(screen.queryByText(/Du bliver også medlem af/)).toBeNull();
  });
});

// OSO-1504: the browser is still signed in as somebody else.
describe("signing up through an invitation while signed in", () => {
  it("says the invitation is for another address and offers to sign out", async () => {
    currentMe = { id: 5, name: "Mette Hansen", email: "mette@example.dk" };
    server.use(invite([]));
    renderPage();
    expect(await screen.findByRole("heading", { name: "Du er logget ind som en anden" })).toBeTruthy();
    expect(screen.getByText("ny@example.dk")).toBeTruthy();
    expect(screen.getByText("Mette Hansen")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Bliv logget ind" }).getAttribute("href")).toBe("/feed");
    fireEvent.click(screen.getByRole("button", { name: "Log ud og opret konto" }));
    await waitFor(() => expect(logout).toHaveBeenCalled());
  });

  it("sends the invited address itself to the invitation", async () => {
    currentMe = { id: 6, name: "Ny Person", email: "NY@example.dk" };
    server.use(invite([]));
    renderPage();
    expect((await screen.findByRole("link", { name: "Se invitationen" })).getAttribute("href")).toBe("/invitationer/tok");
  });
});

/**
 * OSO-1577: once verification has a date, the MitID step after signing up says
 * what it is for and is plainly skippable. With no date it is the old line.
 */
describe("sign-up, the MitID step after it", () => {
  const session = { sessionId: "s1", token: "t", expiresAt: "2027-01-01T00:00:00.000Z" };
  const registered = (signedIn = true) =>
    http.post("/api/v1/registrations", () =>
      HttpResponse.json(
        { data: { user: { id: 9, name: "Ada" }, session: signedIn ? session : null, requiresActivation: true }, meta },
        { status: 201 },
      ),
    );
  const metaWith = (verification: { requiredFrom: string | null; enforced: boolean }) =>
    http.get("/api/v1/meta", () => HttpResponse.json({ data: { verification }, meta }));

  async function signUp() {
    renderPage();
    await fillIn();
    const password = screen.getByLabelText("Adgangskode (mindst 10 tegn)");
    fireEvent.change(password, { target: { value: "en lang adgangskode" } });
    fireEvent.submit(password.closest("form")!);
    await screen.findByText("Tjek din mail");
  }

  it("names the date and offers to look around first", async () => {
    server.use(registered(), metaWith({ requiredFrom: "2027-01-15", enforced: false }));
    await signUp();
    expect(await screen.findByText("Bekræft, at du er dig")).toBeInTheDocument();
    expect(screen.getByText(/Fra den 15\. januar 2027 skal du være verificeret/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Kig dig omkring først" })).toHaveAttribute("href", "/feed");
  });

  it("is the voluntary line while there is no date", async () => {
    server.use(registered(), metaWith({ requiredFrom: null, enforced: false }));
    await signUp();
    expect(screen.queryByText("Bekræft, at du er dig")).toBeNull();
    expect(screen.queryByRole("link", { name: "Kig dig omkring først" })).toBeNull();
  });

  // OSO-2228: a copied invitation link signs nobody in until the mail is answered.
  it("offers neither MitID nor the feed while the mail is still to be answered", async () => {
    server.use(registered(false), metaWith({ requiredFrom: "2027-01-15", enforced: false }));
    await signUp();
    expect(screen.getByText(/Klik på linket for at aktivere din konto/)).toBeInTheDocument();
    expect(screen.queryByText("Bekræft, at du er dig")).toBeNull();
    expect(screen.queryByRole("link", { name: /Verificér/ })).toBeNull();
    expect(screen.queryByRole("link", { name: "Kig dig omkring først" })).toBeNull();
  });
});
