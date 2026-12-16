import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { act, render, renderHook, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import type { ThetaEvent } from "@/lib/hooks/useEvents";

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

import { EventRemovedList, RemoveFromEventButton } from "../EventRemovals";
import { useSetEventRemoval } from "@/lib/hooks/useEventRemovals";

/**
 * OSO-1643 (D8): an organiser of an event with no group takes a person off it
 * after a confirmation, and finds them under "Fjernet" to undo it.
 */

const meta = { requestId: "r" };
const avatar = { small: null, medium: null, large: null };
const ANNA = { id: 21, name: "Anna", avatar };
const BO = { id: 22, name: "Bo", avatar };
const event = { id: 7, groupless: true, can: { removeAttendees: true } } as unknown as ThetaEvent;

let calls: string[];
let removals: { user: typeof ANNA; removedAt: string }[];

const server = setupServer(
  http.put("*/api/v1/events/:id/removals/:userId", ({ params }) => {
    calls.push(`PUT ${params.id}/${params.userId}`);
    return new HttpResponse(null, { status: 204 });
  }),
  http.delete("*/api/v1/events/:id/removals/:userId", ({ params }) => {
    calls.push(`DELETE ${params.id}/${params.userId}`);
    return new HttpResponse(null, { status: 204 });
  }),
  http.get("*/api/v1/events/:id/removals", () => HttpResponse.json({ data: removals, meta })),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

let queryClient: QueryClient;
beforeEach(() => {
  calls = [];
  removals = [];
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

describe("useSetEventRemoval", () => {
  it.each([true, false])("reads again what a removal changes (removed: %s)", async (removed) => {
    const invalidated = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useSetEventRemoval(7), { wrapper });
    await act(() => result.current.mutateAsync({ userId: 21, removed }));
    expect(invalidated.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
      ["v1", "event", 7],
      ["v1", "event-rsvps", 7],
      ["v1", "event-posts", 7],
      ["v1", "event-mention-candidates", 7],
      ["v1", "events"],
    ]);
  });
});

describe("RemoveFromEventButton", () => {
  it("asks first, and removes only once confirmed", async () => {
    render(<RemoveFromEventButton event={event} user={ANNA as never} />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "Fjern Anna fra begivenheden" }));

    const dialog = await screen.findByRole("dialog", { name: "Fjern Anna fra begivenheden?" });
    expect(dialog).toHaveTextContent("Personen kan ikke tilmelde sig igen eller være med i diskussionen.");
    expect(calls).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Fjern fra begivenheden" }));
    await waitFor(() => expect(calls).toEqual(["PUT 7/21"]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("removes nobody when the question is cancelled", async () => {
    render(<RemoveFromEventButton event={event} user={ANNA as never} />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "Fjern Anna fra begivenheden" }));
    fireEvent.click(await screen.findByRole("button", { name: "Annullér" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls).toEqual([]);
  });
});

describe("EventRemovedList", () => {
  it("lists who was removed, each with an undo", async () => {
    removals = [
      { user: ANNA, removedAt: "2030-01-02T10:00:00Z" },
      { user: BO, removedAt: "2030-01-01T10:00:00Z" },
    ];
    render(<EventRemovedList event={event} />, { wrapper });
    expect(await screen.findByRole("link", { name: "Anna" })).toHaveAttribute("href", "/profil/21");
    expect(screen.getByRole("link", { name: "Bo" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Fortryd at Bo blev fjernet" }));
    await waitFor(() => expect(calls).toEqual(["DELETE 7/22"]));
  });

  it("says so when nobody was", async () => {
    render(<EventRemovedList event={event} />, { wrapper });
    expect(await screen.findByText("Du har ikke fjernet nogen.")).toBeInTheDocument();
  });
});
