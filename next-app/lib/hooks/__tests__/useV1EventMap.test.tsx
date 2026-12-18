import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import { useV1EventMap } from "../useEvents";

/** Begivenheder's Kort (OSO-2360): one light request, the time window and nothing else. */

const asked: URLSearchParams[] = [];
const pin = { id: 5, title: "Julemarked", startsAt: "2026-12-19T10:00:00Z", endsAt: null, point: { lat: 56.15, lng: 10.2 }, groupName: null, laterCount: 2 };

const server = setupServer(
  http.get("*/api/v1/events/map", ({ request }) => {
    asked.push(new URL(request.url).searchParams);
    return HttpResponse.json({ data: [pin], meta: { requestId: "r", capped: true } });
  }),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  asked.length = 0;
});
afterAll(() => server.close());

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

describe("useV1EventMap", () => {
  it("asks for the window only, once, and gives the pins and whether they were capped", async () => {
    const { result } = renderHook(() => useV1EventMap({ from: "2026-12-19T23:00:00.000Z", to: "2026-12-21T23:00:00.000Z" }), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data).toEqual({ pins: [pin], capped: true });
    expect(asked).toHaveLength(1);
    expect([...asked[0]!.keys()].sort()).toEqual(["from", "to"]);
  });

  it("Tidligere asks for the past", async () => {
    const { result } = renderHook(() => useV1EventMap({ past: true }), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(asked[0]!.get("past")).toBe("true");
  });
});
