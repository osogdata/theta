import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";

/**
 * ONE DOCUMENT, ONE CACHE ENTRY.
 *
 * This page read `GET /users/{id}` under `["v1","profile", id]` while
 * `ProfileClient` and `MitidVerificationBanner` key the identical read
 * `["v1","user", id]`. Nothing in the tree invalidates the first: verifying
 * with MitID lands on /profil/<id>?mitid=verified, which drops `["v1","user",
 * id]`, and this page went on serving its own copy for the global 60s
 * `staleTime` — showing "Ikke verificeret endnu" for an account that had just
 * been verified, plus a duplicate request for a document already in cache.
 */

vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
vi.mock("@/components/MitidButton", () => ({ MitidButton: () => null }));

import VerificeringPage from "../verificering/page";

let reads = 0;
let verifiedAt: string | null = "2026-01-01T00:00:00.000Z";

const server = setupServer(
  http.get("*/api/v1/me", () =>
    HttpResponse.json({
      data: {
        id: 4711,
        name: "Ida",
        avatar: { small: "", medium: "", large: "" },
        badges: { unreadNotificationCount: 0, unreadConversationCount: 0 },
        can: { administerSite: false },
      },
      meta: { requestId: "r" },
    }),
  ),
  http.get("*/api/v1/users/4711", () => {
    reads += 1;
    return HttpResponse.json({
      data: { id: 4711, name: "Ida", mitIdVerifiedAt: verifiedAt },
      meta: { requestId: "r" },
    });
  }),
  // External verification (contracts §6) is off on this instance: no providers.
  http.get("*/api/v1/verification-providers", () =>
    HttpResponse.json(
      { error: { code: "notFound", message: "x", fields: null, retryAfter: null }, meta: { requestId: "r" } },
      { status: 404 },
    ),
  ),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

let queryClient: QueryClient;
beforeEach(() => {
  reads = 0;
  verifiedAt = "2026-01-01T00:00:00.000Z";
  queryClient = new QueryClient({
    // The app's own default — the whole point is that the entry is SHARED, so
    // the freshness window is shared with it.
    defaultOptions: { queries: { retry: false, staleTime: 60 * 1000 } },
  });
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

describe("/indstillinger/verificering", () => {
  it("reads the profile on the key the rest of the app writes", async () => {
    // What the profile page and the banner would already have put there.
    queryClient.setQueryData(["v1", "user", 4711], {
      id: 4711,
      name: "Ida",
      mitIdVerifiedAt: "2026-01-01T00:00:00.000Z",
    });

    await act(async () => {
      render(<VerificeringPage />, { wrapper });
    });

    expect(await screen.findByText("Din identitet er verificeret")).toBeInTheDocument();
    // Served from the shared entry; no second request for a document in cache.
    expect(reads).toBe(0);
  });

  // drizzle/0198: no "Fjern verificering" any more; support moves a MitID.
  it("offers no way to remove the verification", async () => {
    queryClient.setQueryData(["v1", "user", 4711], { id: 4711, name: "Ida", mitIdVerifiedAt: verifiedAt });

    await act(async () => {
      render(<VerificeringPage />, { wrapper });
    });

    expect(await screen.findByText("Din identitet er verificeret")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Fjern verificering" })).toBeNull();
  });
});
