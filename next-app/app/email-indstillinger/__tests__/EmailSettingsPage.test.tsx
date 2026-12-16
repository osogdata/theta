import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";

/**
 * OSO-924 — the email switches behind the signed link in a notification mail,
 * and "Slå alle emails fra". No session anywhere: the token in the path is
 * what the API is asked with.
 */

vi.mock("next/navigation", () => ({
  useParams: () => ({ token: "t0ken" }),
}));

import EmailSettingsClient from "../[token]/EmailSettingsClient";

const ON = {
  emailActivity: true,
  emailReactions: false,
  emailMentions: true,
  emailGroups: true,
  emailEvents: true,
  emailModeration: true,
  emailMessages: true,
  emailPosts: false,
  emailInvites: false,
  emailNews: false,
  dailyDigest: true,
};
const OFF = Object.fromEntries(Object.keys(ON).map((k) => [k, false]));

let status = 200;
const patches: unknown[] = [];
let unsubscribed = 0;

const ok = (data: unknown) => HttpResponse.json({ data, meta: { requestId: "r" } });
const server = setupServer(
  http.get("*/api/v1/email-preferences/t0ken", () =>
    status === 200
      ? ok(ON)
      : HttpResponse.json(
          { error: { code: status === 404 ? "notFound" : "internal", message: "x" } },
          { status },
        ),
  ),
  http.patch("*/api/v1/email-preferences/t0ken", async ({ request }) => {
    const body = (await request.json()) as Record<string, boolean>;
    patches.push(body);
    return ok({ ...ON, ...body });
  }),
  http.post("*/api/v1/email-preferences/t0ken/unsubscribe", () => {
    unsubscribed += 1;
    return ok(OFF);
  }),
);

beforeAll(() => server.listen({ onUnhandledRequest: "bypass" }));
afterEach(() => {
  server.resetHandlers();
  status = 200;
  patches.length = 0;
  unsubscribed = 0;
});
afterAll(() => server.close());

let queryClient: QueryClient;
beforeEach(() => {
  queryClient = new QueryClient({
    // retryDelay 0: the hook retries a 5xx twice, and the test need not wait.
    defaultOptions: { queries: { retry: false, retryDelay: 0 }, mutations: { retry: false } },
  });
});

async function renderPage() {
  await act(async () => {
    render(<EmailSettingsClient />, {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      ),
    });
  });
}

describe("email-indstillinger fra et signeret link", () => {
  it("shows the email switches by name, and changes one", async () => {
    await renderPage();
    const messages = await screen.findByRole("switch", { name: "Beskeder" });
    expect(messages).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("switch", { name: "Daglig opsummering" })).toBeInTheDocument();
    expect(screen.getAllByRole("switch")).toHaveLength(11);

    await act(async () => {
      fireEvent.click(messages);
    });
    expect(patches).toEqual([{ emailMessages: false }]);
  });

  it("lets a forwarded link turn news mail off, never on", async () => {
    await renderPage();
    const news = await screen.findByRole("switch", { name: "Nyheder om Theta på email" });
    expect(news).toHaveAttribute("aria-checked", "false");
    expect(news).toBeDisabled();
  });

  it("turns every email off in one go, and says so", async () => {
    await renderPage();
    await screen.findByRole("switch", { name: "Beskeder" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Slå alle emails fra" }));
    });
    expect(unsubscribed).toBe(1);
    expect(await screen.findByRole("status")).toHaveTextContent("Alle emails er slået fra.");
    for (const toggle of screen.getAllByRole("switch")) {
      expect(toggle).toHaveAttribute("aria-checked", "false");
    }
  });

  it("offers a login, and no switches, when the link is no good", async () => {
    status = 404;
    await renderPage();
    expect(await screen.findByText(/Linket virker ikke længere/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Log ind" })).toHaveAttribute(
      "href",
      "/login?redirect=/indstillinger/notifikationer",
    );
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });

  it("does not blame the link for a server error", async () => {
    status = 500;
    await renderPage();
    expect(await screen.findByText("Noget gik galt. Prøv igen.")).toBeInTheDocument();
    expect(screen.queryByText(/Linket virker ikke længere/)).not.toBeInTheDocument();
  });
});
