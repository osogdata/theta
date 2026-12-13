import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import AdminCallsPage from "../admin/AdminCallsPage";

/**
 * `/admin/opkald`: the newest calls, each opening to its participants' stats,
 * feedback and event log, and "Vis flere" paging by `?before=`. The hook and
 * the client are real; only the network is stubbed.
 */

vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  meKey: ["v1", "me"],
  useMe: () => ({ data: { id: 1, name: "Ida", can: { administerSite: true } }, isLoading: false }),
}));

const meta = { requestId: "req_test" };
const befores: (string | null)[] = [];

const seat = (n: number, extra: Record<string, unknown> = {}) => ({
  seat: n,
  state: "left",
  joinedAt: "2026-12-02T10:00:01.000Z",
  leftAt: "2026-12-02T10:04:06.000Z",
  stats: null,
  feedback: null,
  feedbackAt: null,
  ...extra,
});

const first = {
  id: 111,
  kind: "direct",
  media: "video",
  state: "ended",
  endReason: "completed",
  createdAt: "2026-12-02T10:00:00.000Z",
  answeredAt: "2026-12-02T10:00:01.000Z",
  endedAt: "2026-12-02T10:04:06.000Z",
  participants: [
    seat(1, {
      stats: {
        rttMsP50: 40,
        rttMsP95: 92.34,
        jitterMsP95: 3,
        lossInPct: 0.5,
        lossOutPct: null,
        candidate: "udp",
        platform: "android",
        appVersion: "1.0.14",
        endCause: "failed",
        log: [
          { t: 0, ev: "phase:connecting" },
          { t: 1234, ev: "room:disconnected", d: "SIGNAL_CLOSE" },
        ],
      },
      feedback: { rating: "bad", reasons: ["audio", "dropped"], comment: "Lyden forsvandt" },
      feedbackAt: "2026-12-02T10:05:00.000Z",
    }),
    seat(2),
  ],
};
const second = { ...first, id: 222, kind: "group", media: "audio", endReason: "missed", answeredAt: null, participants: [] };

const server = setupServer(
  http.get("*/api/v1/admin/calls", ({ request }) => {
    const before = new URL(request.url).searchParams.get("before");
    befores.push(before);
    return HttpResponse.json({
      data: before == null ? { calls: [first], next: 111 } : { calls: [second], next: null },
      meta,
    });
  }),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
  befores.length = 0;
});
afterAll(() => server.close());

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <AdminCallsPage />
    </QueryClientProvider>,
  );
}

describe("AdminCallsPage", () => {
  it("lists calls, opens one to its participants, and pages with ?before=", async () => {
    renderPage();
    expect(await screen.findByText("4:05")).toBeTruthy();
    expect(screen.getByText("ended / completed")).toBeTruthy();

    const toggle = screen.getByRole("button", { name: "Vis deltagere" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    expect(screen.getByRole("region", { name: "Deltager 1" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Deltager 2" })).toBeTruthy();
    expect(screen.getByText("40 ms / 92.3 ms")).toBeTruthy();
    expect(screen.getByText("Dårligt")).toBeTruthy();
    expect(screen.getByText("(audio, dropped)")).toBeTruthy();
    expect(screen.getByText("Lyden forsvandt")).toBeTruthy();
    expect(screen.getByText("Hændelseslog (2)")).toBeTruthy();
    expect(screen.getByText(/1234 room:disconnected SIGNAL_CLOSE/)).toBeTruthy();
    // The other seat sent nothing.
    expect(screen.getByText("Ingen målinger sendt.")).toBeTruthy();
    expect(screen.getByText("Ingen feedback.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Vis flere" }));
    expect(await screen.findByText("ended / missed")).toBeTruthy();
    expect(befores).toEqual([null, "111"]);
    expect(screen.queryByRole("button", { name: "Vis flere" })).toBeNull();
  });
});
