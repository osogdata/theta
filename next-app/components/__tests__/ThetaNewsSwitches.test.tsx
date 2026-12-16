import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThetaNewsSwitches } from "../thetaNews/ThetaNewsSwitches";

/**
 * "NOTIFIKATIONER OM NYHEDER" AND "VIS I MIT FEED" (OSO-2326 v2): one stored
 * value, both on by default, written field by field; turning the push on
 * follows this browser's web push as every other notification does.
 */

vi.mock("@/lib/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ data: { id: 5 } }) }));
const subscribe = vi.fn(async () => true);
let permission: NotificationPermission = "default";
vi.mock("@/lib/hooks/usePushSubscription", () => ({
  usePushSubscription: () => ({ supported: true, permission, subscribed: false, loading: false, subscribe }),
}));

const meta = { requestId: "r" };
let stored: { push: boolean; inFeed: boolean } = { push: true, inFeed: true };
let refuse = false;
/** Only a write of this field fails, and it answers last. */
let refuseField: "push" | null = null;
const puts: unknown[] = [];
const server = setupServer(
  http.get("*/api/v1/me/theta-news", () => HttpResponse.json({ data: stored, meta })),
  http.put("*/api/v1/me/theta-news", async ({ request }) => {
    const body = (await request.json()) as Partial<typeof stored>;
    puts.push(body);
    if (refuseField && refuseField in body) {
      await new Promise((resolve) => setTimeout(resolve, 60));
      return HttpResponse.json({ error: { code: "internalError", message: "x" }, meta }, { status: 500 });
    }
    if (refuse) return HttpResponse.json({ error: { code: "internalError", message: "x" }, meta }, { status: 500 });
    stored = { ...stored, ...body };
    return HttpResponse.json({ data: stored, meta });
  }),
);
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => {
  stored = { push: true, inFeed: true };
  refuse = false;
  refuseField = null;
  permission = "default";
  puts.length = 0;
  subscribe.mockClear();
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function renderSwitches() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ThetaNewsSwitches />
    </QueryClientProvider>,
  );
}

describe("ThetaNewsSwitches (OSO-2326 v2)", () => {
  it("draws both on by default", async () => {
    renderSwitches();
    await waitFor(() => expect(screen.getByRole("switch", { name: "Vis i mit feed" })).toHaveAttribute("aria-checked", "true"));
    expect(screen.getByRole("switch", { name: "Notifikationer om nyheder" })).toHaveAttribute("aria-checked", "true");
  });

  it("turns the push off without asking the browser anything", async () => {
    renderSwitches();
    const push = await screen.findByRole("switch", { name: "Notifikationer om nyheder" });
    await waitFor(() => expect(push).not.toHaveAttribute("aria-busy"));
    fireEvent.click(push);
    await waitFor(() => expect(puts).toEqual([{ push: false }]));
    expect(subscribe).not.toHaveBeenCalled();
    await waitFor(() => expect(push).toHaveAttribute("aria-checked", "false"));
  });

  it("turns the push on through this browser's web push", async () => {
    stored = { push: false, inFeed: true };
    renderSwitches();
    const push = await screen.findByRole("switch", { name: "Notifikationer om nyheder" });
    await waitFor(() => expect(push).not.toHaveAttribute("aria-busy"));
    fireEvent.click(push);
    expect(subscribe).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(puts).toEqual([{ push: true }]));
    await waitFor(() => expect(push).toHaveAttribute("aria-checked", "true"));
  });

  it("does not ask a browser that has refused push, and still saves the answer", async () => {
    stored = { push: false, inFeed: true };
    permission = "denied";
    renderSwitches();
    const push = await screen.findByRole("switch", { name: "Notifikationer om nyheder" });
    await waitFor(() => expect(push).not.toHaveAttribute("aria-busy"));
    fireEvent.click(push);
    await waitFor(() => expect(puts).toEqual([{ push: true }]));
    expect(subscribe).not.toHaveBeenCalled();
    // On, and the truth about this browser under it, read with the switch.
    await waitFor(() => expect(push).toHaveAttribute("aria-checked", "true"));
    expect(push).toHaveAccessibleDescription(
      "Denne browser kan ikke vise notifikationer. De er blokeret. Tillad dem i din browsers indstillinger for dette websted.",
    );
  });

  it("says nothing about the browser while the push is off", async () => {
    stored = { push: false, inFeed: true };
    permission = "denied";
    renderSwitches();
    await waitFor(() => expect(screen.getByRole("switch", { name: "Notifikationer om nyheder" })).not.toHaveAttribute("aria-busy"));
    expect(screen.queryByText(/Denne browser kan ikke/)).toBeNull();
  });

  it("a failed write takes back only its own switch, not one flipped after it", async () => {
    stored = { push: false, inFeed: true };
    refuseField = "push";
    renderSwitches();
    const push = await screen.findByRole("switch", { name: "Notifikationer om nyheder" });
    const feed = screen.getByRole("switch", { name: "Vis i mit feed" });
    await waitFor(() => expect(push).not.toHaveAttribute("aria-busy"));
    fireEvent.click(push);
    fireEvent.click(feed);
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await waitFor(() => expect(push).toHaveAttribute("aria-checked", "false"));
    expect(feed).toHaveAttribute("aria-checked", "false");
  });

  it("turns the feed card off on its own field, and says so when it is not saved", async () => {
    refuse = true;
    renderSwitches();
    const feed = await screen.findByRole("switch", { name: "Vis i mit feed" });
    await waitFor(() => expect(feed).not.toHaveAttribute("aria-busy"));
    fireEvent.click(feed);
    await waitFor(() => expect(puts).toEqual([{ inFeed: false }]));
    expect(await screen.findByRole("alert")).toHaveTextContent("Det blev ikke gemt. Prøv igen.");
    // Back to what is stored.
    await waitFor(() => expect(feed).toHaveAttribute("aria-checked", "true"));
  });
});
