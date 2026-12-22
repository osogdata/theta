import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import { EventAttendanceRequests, RemoveAttendeeButton } from "../EventAttendanceRequests";

/**
 * THE "ANMODNINGER" TAB (invite-only events spec): per-row and bulk
 * approve/decline through one decisions endpoint, a decline's optional
 * message, "Godkend alligevel" on the declined, and `409 eventAtCapacity`
 * said in words the editor can act on.
 */

const user = (id: number, name: string) => ({
  id,
  name,
  username: name.toLowerCase(),
  avatar: { small: null, medium: null, large: null },
});

/** OSO-1340's requester facts: a stranger by default — no MitID, no group in common, nobody to write to. */
const stranger = { mitIdVerifiedAt: null, memberSince: "2029-03-15T10:00:00Z", sharedGroups: null, can: { message: false } };

const PENDING = [
  {
    user: user(1, "Anna"),
    status: "pending",
    note: "Jeg kender Bo",
    responseMessage: null,
    createdAt: "2030-01-01T10:00:00Z",
    decidedAt: null,
    ...stranger,
    mitIdVerifiedAt: "2029-06-01T10:00:00Z",
    memberSince: "2028-06-01T10:00:00Z",
    sharedGroups: {
      groups: [
        { id: 11, name: "Haveforeningen", slug: "have" },
        { id: 12, name: "Kor", slug: "kor" },
      ],
      total: 3,
    },
    can: { message: true },
  },
  { user: user(2, "Bo"), status: "pending", note: null, responseMessage: null, createdAt: "2030-01-02T10:00:00Z", decidedAt: null, ...stranger },
];
const DECLINED = [
  { user: user(3, "Carl"), status: "declined", note: null, responseMessage: "Der er fuldt", createdAt: "2030-01-01T10:00:00Z", decidedAt: "2030-01-03T10:00:00Z", ...stranger },
];

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

let decisions: { userIds: number[]; decision: string; message?: string | null }[];
let refuse: "eventAtCapacity" | null;
/** Who "Skriv" asked about — on the click, never ahead for every row. */
let messagingAsked: string[] = [];

const server = setupServer(
  // "Skriv" asks where to go, as the profile's "Send besked" does: no thread yet.
  http.get("*/api/v1/users/:id/messaging", ({ params }) => {
    messagingAsked.push(String(params.id));
    return HttpResponse.json({
      data: { canMessage: true, reason: null, conversationId: null, leftConversationId: null, isRequest: false },
      meta: { requestId: "r" },
    });
  }),
  http.get("*/api/v1/events/:id/attendance-requests", ({ request }) => {
    const status = new URL(request.url).searchParams.get("status");
    return HttpResponse.json({
      data: status === "declined" ? DECLINED : PENDING,
      page: { nextCursor: null, prevCursor: null, hasMore: false },
      meta: { requestId: "r" },
    });
  }),
  http.post("*/api/v1/events/:id/attendance-requests/decisions", async ({ request }) => {
    const body = (await request.json()) as (typeof decisions)[number];
    if (refuse) {
      return HttpResponse.json(
        { error: { code: refuse, message: "Fuldt booket", fields: null, retryAfter: null }, meta: { requestId: "r" } },
        { status: 409 },
      );
    }
    decisions.push(body);
    const approve = body.decision === "approve";
    return HttpResponse.json({
      data: {
        approved: approve ? body.userIds.length : 0,
        declined: approve ? 0 : body.userIds.length,
        rsvpSummary: { goingCount: 1, interestedCount: 0, notGoingCount: 0 },
        pendingRequestCount: 0,
      },
      meta: { requestId: "r" },
    });
  }),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

let queryClient: QueryClient;
beforeEach(() => {
  decisions = [];
  refuse = null;
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

const event = { id: 7, inviteOnly: true, pendingRequestCount: 2, can: { manageAttendance: true } } as never;

describe("EventAttendanceRequests", () => {
  it("lists the pending requests with their note", async () => {
    render(<EventAttendanceRequests event={event} />, { wrapper });
    expect(await screen.findByText("Anna")).toBeInTheDocument();
    expect(screen.getByText("Bo")).toBeInTheDocument();
    expect(screen.getByText("Jeg kender Bo")).toBeInTheDocument();
  });

  it("says who is asking: MitID, member since and the groups in common (OSO-1340)", async () => {
    render(<EventAttendanceRequests event={event} />, { wrapper });
    const anna = (await screen.findByText("Anna")).closest("li")!;
    expect(within(anna).getByText("Bekræftet person")).toBeInTheDocument();
    expect(within(anna).getByText("Medlem siden juni 2028")).toBeInTheDocument();
    const shared = within(anna).getByText(/^Fælles: Haveforeningen, Kor/);
    // "+1" for the eye, "og 1 flere" for a screen reader.
    expect(shared).toHaveTextContent("Fælles: Haveforeningen, Kor +1 og 1 flere");
    expect(within(shared).getByText("+1", { exact: false })).toHaveAttribute("aria-hidden", "true");

    const bo = screen.getByText("Bo").closest("li")!;
    expect(within(bo).queryByText("Bekræftet person")).toBeNull();
    expect(within(bo).getByText("Medlem siden marts 2029")).toBeInTheDocument();
    expect(within(bo).queryByText(/Fælles/)).toBeNull();
  });

  it("offers Skriv only where the requester can be written to, and opens a new 1:1 (OSO-1340)", async () => {
    push.mockClear();
    messagingAsked = [];
    render(<EventAttendanceRequests event={event} />, { wrapper });
    await screen.findByText("Anna");
    expect(screen.queryByRole("button", { name: "Skriv til Bo" })).toBeNull();
    // Nothing asked for the page's rows ahead of a click (a prefetch would have landed by now).
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(messagingAsked).toEqual([]);
    const skriv = screen.getByRole("button", { name: "Skriv til Anna" });
    skriv.focus();
    fireEvent.click(skriv);
    // Busy says so without `disabled`, which would drop the keyboard focus.
    expect(skriv).toHaveAttribute("aria-disabled", "true");
    expect(skriv).not.toBeDisabled();
    expect(skriv).toHaveFocus();
    await waitFor(() => expect(push).toHaveBeenCalledWith("/beskeder/ny?til-id=1"));
    expect(messagingAsked).toEqual(["1"]);
  });

  it("says a refused Skriv under the row, not in the button column", async () => {
    server.use(
      http.get("*/api/v1/users/:id/messaging", () =>
        HttpResponse.json({
          data: { canMessage: false, reason: "no_shared_group", conversationId: null, leftConversationId: null, isRequest: false },
          meta: { requestId: "r" },
        }),
      ),
    );
    render(<EventAttendanceRequests event={event} />, { wrapper });
    const anna = (await screen.findByText("Anna")).closest("li")!;
    fireEvent.click(within(anna).getByRole("button", { name: "Skriv til Anna" }));
    const alert = await within(anna).findByRole("alert");
    expect(alert).toHaveTextContent("Du kan kun sende beskeder til personer, du deler en gruppe med");
    expect(alert.parentElement).toBe(anna);
  });

  it("names the person's own setting when that is the refusal (OSO-1393)", async () => {
    server.use(
      http.get("*/api/v1/users/:id/messaging", () =>
        HttpResponse.json({
          data: { canMessage: false, reason: "recipient_setting", recipientSetting: "contacts", conversationId: null, leftConversationId: null, isRequest: false },
          meta: { requestId: "r" },
        }),
      ),
    );
    render(<EventAttendanceRequests event={event} />, { wrapper });
    const anna = (await screen.findByText("Anna")).closest("li")!;
    fireEvent.click(within(anna).getByRole("button", { name: "Skriv til Anna" }));
    expect(await within(anna).findByRole("alert")).toHaveTextContent(
      "Anna modtager kun beskeder fra sine kontakter.",
    );
  });

  it("approves one row", async () => {
    render(<EventAttendanceRequests event={event} />, { wrapper });
    fireEvent.click(await screen.findByRole("button", { name: "Godkend Anna" }));
    await waitFor(() => expect(decisions).toEqual([{ userIds: [1], decision: "approve" }]));
    expect(await screen.findByText("1 godkendt.")).toBeInTheDocument();
  });

  it("approves the ticked rows together", async () => {
    render(<EventAttendanceRequests event={event} />, { wrapper });
    fireEvent.click(await screen.findByRole("checkbox", { name: "Vælg Anna" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Vælg Bo" }));
    fireEvent.click(screen.getByRole("button", { name: "Godkend valgte (2)" }));
    await waitFor(() => expect(decisions).toEqual([{ userIds: [1, 2], decision: "approve" }]));
  });

  it("declines the ticked rows with one message, sent as from the organisers", async () => {
    render(<EventAttendanceRequests event={event} />, { wrapper });
    fireEvent.click(await screen.findByRole("checkbox", { name: "Vælg alle" }));
    fireEvent.click(screen.getByRole("button", { name: "Afvis valgte (2)" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Afvis 2 anmodninger")).toBeInTheDocument();
    expect(within(dialog).getByText(/sendes fra .arrangørerne./)).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("Besked (valgfri)"), { target: { value: "Der er fuldt" } });
    expect(within(dialog).getByText("12/500 tegn")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Afvis" }));

    await waitFor(() =>
      expect(decisions).toEqual([{ userIds: [1, 2], decision: "decline", message: "Der er fuldt" }]),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("declines one row without a message as null", async () => {
    render(<EventAttendanceRequests event={event} />, { wrapper });
    fireEvent.click(await screen.findByRole("button", { name: "Afvis Bo" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Afvis" }));
    await waitFor(() => expect(decisions).toEqual([{ userIds: [2], decision: "decline", message: null }]));
  });

  it("says to raise the seats when approving would go past them", async () => {
    refuse = "eventAtCapacity";
    render(<EventAttendanceRequests event={event} />, { wrapper });
    fireEvent.click(await screen.findByRole("button", { name: "Godkend Anna" }));
    expect(
      await screen.findByText("Der er ikke pladser nok. Hæv antallet af pladser først."),
    ).toBeInTheDocument();
  });

  it("shows the declined and approves one anyway", async () => {
    render(<EventAttendanceRequests event={event} />, { wrapper });
    await screen.findByText("Anna");
    fireEvent.click(screen.getByRole("button", { name: "Afviste" }));
    expect(await screen.findByText("Carl")).toBeInTheDocument();
    expect(screen.getByText("Jeres svar: Der er fuldt")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Godkend Carl alligevel" }));
    await waitFor(() => expect(decisions).toEqual([{ userIds: [3], decision: "approve" }]));
  });
});

describe("RemoveAttendeeButton", () => {
  it("removes an attendee by declining them", async () => {
    render(<RemoveAttendeeButton event={event} user={user(4, "Dora") as never} />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "Fjern Dora fra deltagerne" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Fjern" }));
    await waitFor(() => expect(decisions).toEqual([{ userIds: [4], decision: "decline", message: null }]));
  });
});
