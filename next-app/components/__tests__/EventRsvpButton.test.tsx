import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { EventRsvpButton } from "../EventRsvpButton";
import type { ReactNode } from "react";

/**
 * THE RSVP IS A SINGLETON AT A FIXED ADDRESS (D10b).
 *
 * `POST /theta/events/:id/rsvp {status}` — including the `"remove"`
 * pseudo-status — became `PUT` for setting one and `DELETE` for withdrawing.
 * `"remove"` is deleted from the vocabulary entirely, which is why the handler
 * below has no arm for it: a request carrying it would 400 rather than be
 * quietly understood.
 *
 * There is no CSRF handshake to stub either (D6): `/api/v1` proves a mutation
 * came from our own code with `X-Theta-Client` and an allow-listed `Origin`.
 */
const requests: { method: string; url: string; body: unknown }[] = [];

const rsvpState = (status: string | null) => ({
  data: {
    rsvpSummary: {
      goingCount: status === "going" ? 1 : 0,
      interestedCount: status === "interested" ? 1 : 0,
      notGoingCount: status === "not_going" ? 1 : 0,
    },
    myRsvp: status,
  },
  meta: { requestId: "test" },
});

const server = setupServer(
  http.put("/api/v1/events/:id/rsvp", async ({ request }) => {
    const body = (await request.json()) as { status: string };
    requests.push({ method: "PUT", url: new URL(request.url).pathname, body });
    return HttpResponse.json(rsvpState(body.status));
  }),
  http.delete("/api/v1/events/:id/rsvp", ({ request }) => {
    requests.push({ method: "DELETE", url: new URL(request.url).pathname, body: null });
    return HttpResponse.json(rsvpState(null));
  }),
);

beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  requests.length = 0;
});
afterAll(() => server.close());

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

/** Text the reader sees: the button keeps every face in the DOM to hold its
 *  size, and the faces that are not showing are `aria-hidden`. */
const HIDDEN_FACES = '[aria-hidden="true"]';
const visibleText = (text: string) => screen.getByText(text, { ignore: HIDDEN_FACES });
const visibleQuery = (text: string) => screen.queryByText(text, { ignore: HIDDEN_FACES });

describe("EventRsvpButton", () => {
  it("keeps one box in every state: every face is laid out, only the current one shows", () => {
    for (const status of [null, "going", "interested", "not_going"] as const) {
      const { unmount } = render(
        <EventRsvpButton eventId={1} currentStatus={status} canRsvpGoing />,
        { wrapper }
      );
      const button = screen.getByRole("button");
      const faces = [...button.querySelectorAll("span.grid > span")];
      expect(faces.map((f) => f.textContent)).toEqual(["Tilmeld / Interesseret", "Deltager", "Interesseret", "Kan ikke"]);
      expect(faces.filter((f) => !f.className.includes("invisible"))).toHaveLength(1);
      // A border in every state, so the height never changes.
      expect(button.className).toMatch(/(^| )border( |$)/);
      unmount();
    }
  });

  it("shows 'Tilmeld / Interesseret' with plus icon when no status selected, so the menu's Interesseret is in sight (OSO-1547)", () => {
    render(
      <EventRsvpButton eventId={1} currentStatus={null} canRsvpGoing />,
      { wrapper }
    );
    expect(visibleText("Tilmeld / Interesseret")).toBeDefined();
  });

  it("shows 'Deltager' when status is going", () => {
    render(
      <EventRsvpButton eventId={1} currentStatus="going" canRsvpGoing />,
      { wrapper }
    );
    expect(visibleText("Deltager")).toBeDefined();
  });

  it("shows 'Interesseret' when status is interested", () => {
    render(
      <EventRsvpButton eventId={1} currentStatus="interested" canRsvpGoing />,
      { wrapper }
    );
    expect(visibleText("Interesseret")).toBeDefined();
  });

  it("opens dropdown on click", () => {
    render(
      <EventRsvpButton eventId={1} currentStatus={null} canRsvpGoing />,
      { wrapper }
    );

    // Dropdown should not be visible initially
    expect(visibleQuery("Kan ikke")).toBeNull();

    // Click the button to open dropdown; it says it has a menu, and that it is open.
    const trigger = visibleText("Tilmeld / Interesseret").closest("button")!;
    expect(trigger.getAttribute("aria-haspopup")).toBe("true");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");

    // All options should now be visible
    expect(visibleText("Deltager")).toBeDefined();
    expect(visibleText("Interesseret")).toBeDefined();
    expect(visibleText("Kan ikke")).toBeDefined();
  });

  it("closes the dropdown on Escape, focus back on the button", () => {
    render(
      <EventRsvpButton eventId={1} currentStatus={null} canRsvpGoing />,
      { wrapper }
    );
    fireEvent.click(visibleText("Tilmeld / Interesseret"));
    expect(visibleText("Kan ikke")).toBeDefined();

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(visibleQuery("Kan ikke")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button"));
  });

  it("closes dropdown on second click", () => {
    render(
      <EventRsvpButton eventId={1} currentStatus={null} canRsvpGoing />,
      { wrapper }
    );

    const button = visibleText("Tilmeld / Interesseret");
    fireEvent.click(button); // open
    expect(visibleText("Kan ikke")).toBeDefined();

    fireEvent.click(button); // close
    expect(visibleQuery("Kan ikke")).toBeNull();
  });

  it("closes dropdown on outside click", () => {
    render(
      <div>
        <span data-testid="outside">Outside</span>
        <EventRsvpButton eventId={1} currentStatus={null} canRsvpGoing />
      </div>,
      { wrapper }
    );

    fireEvent.click(visibleText("Tilmeld / Interesseret"));
    expect(visibleText("Kan ikke")).toBeDefined();

    fireEvent.mouseDown(screen.getByTestId("outside"));
    expect(visibleQuery("Kan ikke")).toBeNull();
  });

  it("shows (fjern) hint on the currently active option", () => {
    render(
      <EventRsvpButton eventId={1} currentStatus="going" canRsvpGoing />,
      { wrapper }
    );

    fireEvent.click(visibleText("Deltager"));
    expect(visibleText("(fjern)")).toBeDefined();
  });

  it("does not show (fjern) on non-active options", () => {
    render(
      <EventRsvpButton eventId={1} currentStatus="going" canRsvpGoing />,
      { wrapper }
    );

    fireEvent.click(visibleText("Deltager"));
    // Only one (fjern) should exist
    const hints = screen.getAllByText("(fjern)");
    expect(hints).toHaveLength(1);
  });

  /**
   * The assertion this replaces watched an `onUpdate` callback that no longer
   * exists: the response is the complete, authoritative summary and the hook
   * splices it into the cached event, so there is no local mirror to hand
   * back. What is still worth pinning is the REQUEST — which is also the half
   * that changed.
   */
  it("sets an RSVP with PUT on the singleton", async () => {
    render(<EventRsvpButton eventId={1} currentStatus={null} canRsvpGoing />, { wrapper });

    fireEvent.click(visibleText("Tilmeld / Interesseret"));
    fireEvent.click(visibleText("Deltager"));

    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]).toEqual({
      method: "PUT",
      url: "/api/v1/events/1/rsvp",
      body: { status: "going" },
    });
  });

  /**
   * ONE ANSWER AT A TIME (OSO-1236 review). On a slow network a second pick
   * raced the first: two PUTs, and re-picking the answer still in flight sent
   * a toggle computed from the stale `currentStatus`.
   */
  it("takes no second answer while one is in flight, and says it is busy", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.put("/api/v1/events/:id/rsvp", async ({ request }) => {
        const body = (await request.json()) as { status: string };
        requests.push({ method: "PUT", url: new URL(request.url).pathname, body });
        await gate;
        return HttpResponse.json(rsvpState(body.status));
      }),
    );
    render(<EventRsvpButton eventId={1} currentStatus={null} canRsvpGoing />, { wrapper });
    const trigger = visibleText("Tilmeld / Interesseret").closest("button")!;
    try {
      fireEvent.click(trigger);
      fireEvent.click(visibleText("Deltager"));
      await waitFor(() => expect(requests).toHaveLength(1));
      expect(trigger.getAttribute("aria-busy")).toBe("true");

      // The menu does not open again until the answer is back.
      fireEvent.click(trigger);
      expect(visibleQuery("Kan ikke")).toBeNull();
      expect(requests).toHaveLength(1);
    } finally {
      // Never leave the request hanging into the next test.
      release();
    }
    await waitFor(() => expect(trigger.getAttribute("aria-busy")).toBeNull());
  });

  it("puts focus back on the button after an answer is picked", async () => {
    render(<EventRsvpButton eventId={1} currentStatus={null} canRsvpGoing />, { wrapper });
    fireEvent.click(visibleText("Tilmeld / Interesseret"));
    const option = visibleText("Interesseret").closest("button")!;
    option.focus();
    fireEvent.click(option);
    expect(document.activeElement).toBe(visibleText("Tilmeld / Interesseret").closest("button"));
    // Settled here, so the request does not land in the next test's log.
    await waitFor(() => expect(requests).toHaveLength(1));
  });

  it("withdraws with DELETE when clicking the already-active option", async () => {
    render(<EventRsvpButton eventId={1} currentStatus="going" canRsvpGoing />, { wrapper });

    fireEvent.click(visibleText("Deltager"));
    const dropdownButtons = screen.getAllByRole("button");
    const goingOption = dropdownButtons.find(
      (btn) => btn.textContent?.includes("Deltager") && btn.textContent?.includes("(fjern)")
    );
    expect(goingOption).toBeDefined();
    fireEvent.click(goingOption!);

    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0].method).toBe("DELETE");
    // `"remove"` is gone from the vocabulary — nothing sends it any more.
    expect(requests[0].body).toBeNull();
  });

  /**
   * CAPACITY IS ENFORCED NOW (§2.8 #73) — a new `going` on a full event is
   * `409 eventAtCapacity`, which the legacy route did not have. The button
   * must say so rather than leaving an optimistic count standing, which is
   * exactly what the state this component no longer holds used to do.
   */
  it("reports a refused RSVP instead of leaving the count raised", async () => {
    server.use(
      http.put("/api/v1/events/:id/rsvp", () =>
        HttpResponse.json(
          {
            error: { code: "eventAtCapacity", message: "Fuldt booket", fields: null, retryAfter: null },
            meta: { requestId: "test" },
          },
          { status: 409 },
        ),
      ),
    );
    render(<EventRsvpButton eventId={1} currentStatus={null} canRsvpGoing />, { wrapper });

    fireEvent.click(visibleText("Tilmeld / Interesseret"));
    fireEvent.click(visibleText("Deltager"));

    expect(await screen.findByText("Begivenheden er fuldt booket.")).toBeDefined();
  });

  it("applies the green style when status is going", () => {
    render(
      <EventRsvpButton eventId={1} currentStatus="going" canRsvpGoing />,
      { wrapper }
    );
    const button = screen.getByRole("button");
    expect(button.className).toContain("text-havgroen-900");
  });

  it("applies the red style when status is not going", () => {
    render(
      <EventRsvpButton eventId={1} currentStatus="not_going" canRsvpGoing />,
      { wrapper }
    );
    expect(screen.getByRole("button").className).toContain("text-red-900");
  });

  it("applies interested style (amber) when status is interested", () => {
    render(
      <EventRsvpButton eventId={1} currentStatus="interested" canRsvpGoing />,
      { wrapper }
    );
    const button = screen.getByRole("button");
    expect(button.className).toContain("bg-amber-50");
  });

  it("applies default style (outline violet) when no status", () => {
    render(
      <EventRsvpButton eventId={1} currentStatus={null} canRsvpGoing />,
      { wrapper }
    );
    const button = screen.getByRole("button");
    expect(button.className).toContain("bg-primary-muted");
    expect(button.className).toContain("border");
  });

  it("highlights active option in dropdown", () => {
    render(
      <EventRsvpButton eventId={1} currentStatus="interested" canRsvpGoing />,
      { wrapper }
    );

    fireEvent.click(visibleText("Interesseret"));

    const dropdownButtons = screen.getAllByRole("button");
    const interestedOption = dropdownButtons.find(
      (btn) => btn.textContent?.includes("Interesseret") && btn.textContent?.includes("(fjern)")
    );
    expect(interestedOption).toBeDefined();
    expect(interestedOption!.className).toContain("text-primary");
    expect(interestedOption!.className).toContain("bg-primary-muted");
  });
});

/**
 * CAPACITY IS AN AFFORDANCE, NOT ONLY A REFUSAL.
 *
 * `can.rsvpGoing` exists for this and nothing else — "`rsvpGoing` is the
 * affordance and the 409 is the refusal" — and the button ignored it: on a
 * full event "Deltager" was offered exactly as on an empty one, and pressing
 * it sent a `PUT` that came back `409 eventAtCapacity`.
 */
describe("EventRsvpButton — a full event", () => {
  it("does not offer 'Deltager' when the server says the seats are gone", async () => {
    render(<EventRsvpButton eventId={1} currentStatus={null} canRsvpGoing={false} />, {
      wrapper,
    });
    fireEvent.click(visibleText("Tilmeld / Interesseret"));

    const going = visibleText("Deltager").closest("button")!;
    expect(going).toBeDisabled();
    fireEvent.click(going);
    // Not even attempted: the round trip that answers 409 never happens.
    await waitFor(() => expect(requests).toHaveLength(0));

    // The other two are unaffected — a full event can still be answered.
    const interested = visibleText("Interesseret").closest("button")!;
    expect(interested).not.toBeDisabled();
  });

  it("still lets the seat-holder withdraw", () => {
    // `rsvpGoing` stays true for them, but even if it did not, selecting the
    // current status is a DELETE — the one press that frees a seat.
    render(<EventRsvpButton eventId={1} currentStatus="going" canRsvpGoing={false} />, {
      wrapper,
    });
    fireEvent.click(visibleText("Deltager"));

    const options = screen.getAllByText("Deltager");
    const inMenu = options[options.length - 1]!.closest("button")!;
    expect(inMenu).not.toBeDisabled();
  });
});
