import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import ClaimPage from "../ClaimPage";

/**
 * A Messenger name's invitation, signed out (OSO-1016): a group invitation
 * like the open link's — the signup form on the page, the name guessed from
 * the Messenger one, and "check your inbox" after.
 */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const meta = { requestId: "req_test" };

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return render(<ClaimPage token="tok" />, { wrapper });
}

describe("a Messenger invitation, signed out", () => {
  it("signs up through the link, with the Messenger name filled in", async () => {
    let body: unknown = null;
    server.use(
      http.get("/api/v1/me", () => HttpResponse.json({ data: null, meta })),
      http.get("/api/v1/messenger-claims/tok", () =>
        HttpResponse.json({
          data: { groupId: 5, groupName: "Familien", authorName: "Esther Marie Udenfor", messageCount: 12 },
          meta,
        }),
      ),
      http.post("/api/v1/messenger-claims/tok/registrations", async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ data: null, meta }, { status: 202 });
      }),
    );
    renderPage();

    expect(await screen.findByText("Du er inviteret til Familien")).toBeTruthy();
    expect((screen.getByLabelText("Fornavn(e)") as HTMLInputElement).value).toBe("Esther Marie");
    expect((screen.getByLabelText("Efternavn(e)") as HTMLInputElement).value).toBe("Udenfor");
    expect(screen.getByRole("link", { name: "Log ind" }).getAttribute("href")).toBe(
      `/login/log-ind?redirect=${encodeURIComponent("/invitationer/messenger/tok")}`,
    );

    fireEvent.change(screen.getByLabelText("E-mail"), { target: { value: "esther@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));

    await waitFor(() => expect(screen.getByText("Tjek din mail")).toBeTruthy());
    expect(body).toEqual({ firstName: "Esther Marie", lastName: "Udenfor", email: "esther@example.com" });
  });

  it("offers the way on from a link that no longer works", async () => {
    server.use(
      http.get("/api/v1/me", () => HttpResponse.json({ data: null, meta })),
      http.get("/api/v1/messenger-claims/tok", () =>
        HttpResponse.json(
          { error: { code: "notFound", message: "Blev ikke fundet.", fields: null, retryAfter: null }, meta },
          { status: 404 },
        ),
      ),
    );
    renderPage();
    expect(await screen.findByText("Linket er allerede brugt, eller importen er fortrudt.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Log ind" }).getAttribute("href")).toBe(
      `/login/log-ind?redirect=${encodeURIComponent("/beskeder")}`,
    );
  });
});
