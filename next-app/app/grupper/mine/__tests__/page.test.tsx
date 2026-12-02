import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { render, screen, within, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";

/**
 * /grupper/mine — SEARCH (OSO-712), over the whole membership list
 * `useMyGroups` keeps in memory, in the viewer's own order. The favourite star
 * it also had is gone from the web: the side menu's own order replaced it.
 */

vi.mock("next/navigation", () => ({
  usePathname: () => "/grupper/mine",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));

import MineGrupperPage from "../page";

/**
 * Kept simple: the six fields the page actually reads, cast. The full `Group`
 * shape was 34 of them, and nothing here validates it — `useMyGroups` hands
 * back whatever the route answered. `lib/__tests__/hooks.test.tsx` is where
 * the document's shape is the subject.
 */
function group(id: number, name: string) {
  return {
    id,
    slug: name.toLowerCase().replace(/\s+/g, "-"),
    name,
    coverImageUrl: null,
    memberCount: 7,
  };
}

/** Seven, enough that a search has something to narrow. */
const GROUPS = [
  group(1, "Albumklubben"),
  group(2, "Boykot varer fra USA"),
  group(3, "Bogklubben på Øen"),
  group(4, "Os og Data"),
  group(5, "Sandkassen"),
  group(6, "Vitser"),
  group(7, "Cykelbanden"),
];

const server = setupServer(
  http.get("*/api/v1/groups", () =>
    HttpResponse.json({
      data: GROUPS,
      page: { nextCursor: null, prevCursor: null, hasMore: false },
      meta: { requestId: "t" },
    }),
  ),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

let queryClient: QueryClient;
beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

function type(value: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Søg i dine grupper" }), {
    target: { value },
  });
}

function draw() {
  function wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  }
  return render(<MineGrupperPage />, { wrapper });
}

describe("/grupper/mine", () => {
  it("shows only the groups whose name contains what was typed, and says so when none do", async () => {
    draw();

    expect(await screen.findByRole("link", { name: /Albumklubben/ })).toBeInTheDocument();

    type("KLUB");

    // A SUBSTRING, AND CASE-BLIND — both in one search. "Bogklubben" starts
    // with neither the term nor its case, and "Albumklubben" carries it in the
    // middle of a word; a prefix match or a `===` on case would drop one each.
    expect(screen.getByRole("link", { name: /Bogklubben på Øen/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Albumklubben/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Boykot varer fra USA/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Sandkassen/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Vitser/ })).not.toBeInTheDocument();

    type("bongo");
    expect(screen.getByText(/Ingen af dine grupper hedder/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Albumklubben/ })).not.toBeInTheDocument();
  });

  it("draws no favourite star", async () => {
    draw();
    const row = await screen.findByRole("link", { name: /Albumklubben/ });
    expect(within(row).queryByTitle("Tilføj til favoritter")).toBeNull();
  });
});
