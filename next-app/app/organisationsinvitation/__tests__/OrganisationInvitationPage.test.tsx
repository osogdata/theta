import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";

/**
 * An organisation's invitation (backend drizzle/0211, OSO-2344): it names the
 * organisation and the groups, says what the confirmation covers, and signs a
 * new address up; an existing address is sent to log in; somebody signed in
 * with another address is told so.
 */

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn() }),
  useParams: () => ({ token: "t0ken" }),
  usePathname: () => "/organisationsinvitation/t0ken",
}));
vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

import Page from "../[token]/page";

const vouch = (over: Record<string, unknown> = {}) => ({
  organisation: { name: "Foreningen Haven" },
  name: "Bo Borger",
  email: "bo@example.test",
  groups: [{ id: 42, slug: "42", name: "Havegruppen" }],
  invitedBy: { name: "Vera Voucher" },
  isExistingUser: false,
  expiresAt: "2027-01-14T00:00:00.000Z",
  ...over,
});
let me: unknown = null;
let publicVouch: unknown = vouch();
const registered = vi.fn();
const server = setupServer(
  http.get("*/api/v1/me", () => HttpResponse.json({ data: me, meta: { requestId: "r" } })),
  http.get("*/api/v1/organisation-vouches/token/t0ken", () =>
    publicVouch
      ? HttpResponse.json({ data: publicVouch, meta: { requestId: "r" } })
      : HttpResponse.json({ error: { code: "gone", message: "x" }, meta: { requestId: "r" } }, { status: 410 }),
  ),
  http.post("*/api/v1/organisation-vouches/token/t0ken/registrations", async ({ request }) => {
    registered(await request.json());
    return HttpResponse.json(
      {
        data: {
          user: { id: 9, name: "Bo Borger", avatar: { small: "", medium: "", large: "" }, isBot: false, nameVerified: false },
          session: { sessionId: "s", expiresAt: "2027-01-14T00:00:00.000Z" },
          requiresActivation: false,
        },
        meta: { requestId: "r" },
      },
      { status: 201 },
    );
  }),
);
beforeAll(() => server.listen({ onUnhandledRequest: "bypass" }));
afterEach(() => {
  server.resetHandlers();
  me = null;
  publicVouch = vouch();
  push.mockReset();
  registered.mockReset();
});
afterAll(() => server.close());

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

describe("an organisation's invitation", () => {
  it("names the organisation, who sent it, its groups and what it covers, and signs a new address up", async () => {
    await act(async () => {
      render(<Page />, { wrapper });
    });
    expect(await screen.findByRole("heading", { name: "Foreningen Haven har inviteret dig til Theta" })).toBeInTheDocument();
    expect(screen.getByText("Sendt af Vera Voucher.")).toBeInTheDocument();
    expect(screen.getByText("Havegruppen")).toBeInTheDocument();
    expect(screen.getByText(/Det gælder i de grupper, den driver/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("—");

    // The organisation's spelling of the name is the start.
    expect(screen.getByLabelText("Fornavn")).toHaveValue("Bo");
    expect(screen.getByLabelText("Efternavn")).toHaveValue("Borger");
    fireEvent.change(screen.getByLabelText("Vælg en adgangskode (mindst 10 tegn)"), { target: { value: "en-lang-adgangskode" } });
    fireEvent.click(screen.getByRole("button", { name: "Opret konto" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/grupper/42"));
    expect(registered).toHaveBeenCalledWith({ firstName: "Bo", lastName: "Borger", password: "en-lang-adgangskode" });
  });

  it("sends an existing address to log in, and back", async () => {
    publicVouch = vouch({ isExistingUser: true });
    await act(async () => {
      render(<Page />, { wrapper });
    });
    expect(await screen.findByRole("link", { name: "Log ind for at tage imod" })).toHaveAttribute(
      "href",
      `/login/log-ind?redirect=${encodeURIComponent("/organisationsinvitation/t0ken")}`,
    );
  });

  it("says when it is spent", async () => {
    publicVouch = null;
    await act(async () => {
      render(<Page />, { wrapper });
    });
    expect(await screen.findByText(/Invitationen er brugt, fjernet eller udløbet/)).toBeInTheDocument();
  });
});
