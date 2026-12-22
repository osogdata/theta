import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { act, render, renderHook, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import type { ThetaEvent } from "@/lib/hooks/useEvents";

const { searchMock } = vi.hoisted(() => ({ searchMock: vi.fn() }));
vi.mock("@/lib/hooks/useRecipientSearch", () => ({
  // The 8th argument (`browses`, the background read of an invitation's list) is the hook's own test's.
  useRecipientSearch: (...args: unknown[]) => ({ answered: true, failed: null, truncated: false, ...searchMock(...args.slice(0, 7)) }),
}));

import { InvitePeopleButton, InvitePeopleDialog } from "../EventPeopleInvites";
import { useInvitePeople } from "@/lib/hooks/useEventInvitees";
import { axeViolations } from "@/app/__tests__/axe/axe";

/**
 * OSO-2342 (Kontakter D10, R14): an organizer invites people on Theta by
 * name, sees who is invited and where they stand, and takes an invite back.
 */

const meta = { requestId: "r" };
const avatar = { small: null, medium: null, large: null };
const person = (id: number, name: string, isContact = false) => ({ id, name, avatar, isBot: false, nameVerified: false, isContact });
const ANNA = person(21, "Anna Holm", true);
const BO = person(22, "Bo Lund", true);
const CILLE = person(23, "Cille Dam", true);

const event = (over: Partial<ThetaEvent> = {}) =>
  ({ id: 7, inviteOnly: false, can: { edit: true }, ...over }) as unknown as ThetaEvent;

type Named = { user: ReturnType<typeof person>; status: string; invitedAt: string };
let named: Named[];
let calls: string[];
let postAnswer: ((ids: number[]) => Response) | null;

const server = setupServer(
  http.get("*/api/v1/events/:id/people-invites", () => HttpResponse.json({ data: { people: named }, meta })),
  http.post("*/api/v1/events/:id/people-invites", async ({ params, request }) => {
    const { userIds } = (await request.json()) as { userIds: number[] };
    calls.push(`POST ${params.id} ${userIds.join(",")}`);
    if (postAnswer) return postAnswer(userIds);
    return HttpResponse.json({ data: { people: named, added: 0, autoApproved: 0 }, meta });
  }),
  http.delete("*/api/v1/events/:id/people-invites/:userId", ({ params }) => {
    calls.push(`DELETE ${params.id}/${params.userId}`);
    named = named.filter((n) => String(n.user.id) !== params.userId);
    return HttpResponse.json({ data: { people: named }, meta });
  }),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

let queryClient: QueryClient;
beforeEach(() => {
  named = [];
  calls = [];
  postAnswer = null;
  searchMock.mockReturnValue({ results: [ANNA, BO, CILLE] });
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function pick(name: string) {
  const box = screen.getByRole("combobox", { name: "Hvem vil du invitere?" });
  fireEvent.click(box);
  fireEvent.click(screen.getByRole("option", { name: new RegExp(name) }));
}

describe("useInvitePeople", () => {
  it("puts the answer's list in place and reads again what an invite can move", async () => {
    named = [];
    postAnswer = () =>
      HttpResponse.json({ data: { people: [{ user: ANNA, status: "not_responded", invitedAt: "2030-01-01T00:00:00Z" }], added: 1, autoApproved: 1 }, meta });
    const invalidated = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useInvitePeople(7), { wrapper });
    await act(() => result.current.mutateAsync([21 as never]));
    expect(queryClient.getQueryData(["v1", "event-people-invites", 7])).toEqual({
      people: [{ user: ANNA, status: "not_responded", invitedAt: "2030-01-01T00:00:00Z" }],
    });
    expect(invalidated.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
      ["v1", "event", 7],
      ["v1", "events"],
      ["v1", "event-rsvps", 7],
      ["v1", "event-attendance-requests", 7],
      ["v1", "event-invitees", 7],
      ["v1", "event-people-invites", 7],
      // The picker's search leaves the invited out: read it again.
      ["v1", "recipients"],
    ]);
  });
});

describe("InvitePeopleButton", () => {
  it("opens the dialog, and the close button gives focus back", async () => {
    render(<InvitePeopleButton event={event()} />, { wrapper });
    const button = screen.getByRole("button", { name: "Inviter personer" });
    button.focus();
    fireEvent.click(button);
    const dialog = await screen.findByRole("dialog", { name: "Inviter personer" });
    expect(within(dialog).getByRole("combobox", { name: "Hvem vil du invitere?" })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole("button", { name: "Luk" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(button).toHaveFocus();
  });
});

describe("InvitePeopleDialog", () => {
  it("opens the picker on your contacts and leaves out whoever is already invited", async () => {
    named = [{ user: BO, status: "attending", invitedAt: "2030-01-01T00:00:00Z" }];
    render(<InvitePeopleDialog event={event()} onClose={() => {}} />, { wrapper });
    await screen.findByText("Bo Lund");
    fireEvent.click(screen.getByRole("combobox", { name: "Hvem vil du invitere?" }));
    // `browse` asked for: the empty field lists contacts, only those this event can invite (D10).
    expect(searchMock).toHaveBeenLastCalledWith("", undefined, false, false, true, undefined, 7);
    const options = screen.getAllByRole("option").map((o) => o.textContent);
    expect(options.some((o) => o?.includes("Anna Holm"))).toBe(true);
    expect(options.some((o) => o?.includes("Bo Lund"))).toBe(false);
  });

  it("searches a typed name among whom this event can invite (D10)", async () => {
    render(<InvitePeopleDialog event={event({ id: 9 as never })} onClose={() => {}} />, { wrapper });
    fireEvent.change(screen.getByRole("combobox", { name: "Hvem vil du invitere?" }), { target: { value: "an" } });
    expect(searchMock).toHaveBeenLastCalledWith("an", undefined, false, false, expect.any(Boolean), undefined, 9);
  });

  it("offers again, after a take-back, whom the search had left out", async () => {
    named = [{ user: ANNA, status: "attending", invitedAt: "2030-01-01T00:00:00Z" }];
    const invalidated = vi.spyOn(queryClient, "invalidateQueries");
    render(<InvitePeopleDialog event={event()} onClose={() => {}} />, { wrapper });
    fireEvent.click(await screen.findByRole("button", { name: "Fjern invitationen til Anna Holm" }));
    await waitFor(() =>
      expect(invalidated.mock.calls.map(([filters]) => filters?.queryKey)).toContainEqual(["v1", "recipients"]),
    );
  });

  it("invites the people picked and says how many, and how many could not be, never who", async () => {
    postAnswer = () => {
      // Bo is somebody the server will not invite: left out without a word.
      named = [{ user: ANNA, status: "not_responded", invitedAt: "2030-01-01T00:00:00Z" }];
      return HttpResponse.json({ data: { people: named, added: 1, autoApproved: 0 }, meta });
    };
    render(<InvitePeopleDialog event={event()} onClose={() => {}} />, { wrapper });
    await screen.findByText("Ingen er inviteret ved navn endnu.");
    pick("Anna Holm");
    pick("Bo Lund");
    fireEvent.click(screen.getByRole("button", { name: "Inviter" }));

    await waitFor(() => expect(calls).toEqual(["POST 7 21,22"]));
    expect(await screen.findByText("1 er inviteret.")).toBeInTheDocument();
    expect(screen.getByText("1 kunne ikke inviteres.")).toBeInTheDocument();
    // Nobody named in the answer: the line must not say who was left out.
    const status = screen.getByText("1 kunne ikke inviteres.").closest("[role=status]")!;
    expect(status).not.toHaveTextContent("Bo");
    // The new list, with the status in words; the picked chips are cleared.
    const list = screen.getByRole("list");
    expect(within(list).getByText("Anna Holm")).toBeInTheDocument();
    expect(within(list).getByText("Har ikke svaret")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Fjern Anna Holm" })).toBeNull();
  });

  it("asks for somebody to be picked rather than sending nothing", async () => {
    render(<InvitePeopleDialog event={event()} onClose={() => {}} />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "Inviter" }));
    expect(await screen.findByText("Vælg først de personer, du vil invitere.")).toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it("shows the server's own sentence over a daily cap", async () => {
    postAnswer = () =>
      HttpResponse.json(
        { error: { code: "rateLimited", message: "Du har inviteret mange i dag. Prøv igen i morgen." }, meta },
        { status: 429, headers: { "Retry-After": "3600" } },
      );
    render(<InvitePeopleDialog event={event()} onClose={() => {}} />, { wrapper });
    pick("Anna Holm");
    fireEvent.click(screen.getByRole("button", { name: "Inviter" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Du har inviteret mange i dag. Prøv igen i morgen.");
  });

  it("says on an invite-only event that an invite lets them sign up", async () => {
    render(<InvitePeopleDialog event={event({ inviteOnly: true })} onClose={() => {}} />, { wrapper });
    expect(
      screen.getByText(
        "De, du inviterer, kan tilmelde sig, selv om begivenheden kun er efter invitation. Hver person får én notifikation, også hvis du inviterer dem igen.",
      ),
    ).toBeInTheDocument();
  });

  it("lists who is invited by name with where they stand", async () => {
    named = [
      { user: ANNA, status: "attending", invitedAt: "2030-01-01T00:00:00Z" },
      { user: BO, status: "declined", invitedAt: "2030-01-01T00:00:00Z" },
      { user: CILLE, status: "not_responded", invitedAt: "2030-01-01T00:00:00Z" },
    ];
    render(<InvitePeopleDialog event={event()} onClose={() => {}} />, { wrapper });
    const list = await screen.findByRole("list");
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Anna HolmDeltagerFjern",
      "Bo LundAfvistFjern",
      "Cille DamHar ikke svaretFjern",
    ]);
  });

  it("takes an invite back without asking, says so, and moves focus to the next row", async () => {
    named = [
      { user: ANNA, status: "attending", invitedAt: "2030-01-01T00:00:00Z" },
      { user: BO, status: "not_responded", invitedAt: "2030-01-01T00:00:00Z" },
    ];
    render(<InvitePeopleDialog event={event()} onClose={() => {}} />, { wrapper });
    const remove = await screen.findByRole("button", { name: "Fjern invitationen til Anna Holm" });
    remove.focus();
    fireEvent.click(remove);
    await waitFor(() => expect(calls).toEqual(["DELETE 7/21"]));
    expect(await screen.findByText("Invitationen til Anna Holm er fjernet.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Fjern invitationen til Bo Lund" })).toHaveFocus());

    // The last one: focus goes to the list's heading.
    fireEvent.click(screen.getByRole("button", { name: "Fjern invitationen til Bo Lund" }));
    expect(await screen.findByText("Ingen er inviteret ved navn endnu.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Inviteret ved navn" })).toHaveFocus());
  });

  it("caps a send at 50 people, in its own words", async () => {
    const fifty = Array.from({ length: 50 }, (_, i) => person(100 + i, `Person ${i}`, true));
    searchMock.mockReturnValue({ results: [...fifty, ANNA] });
    render(<InvitePeopleDialog event={event()} onClose={() => {}} />, { wrapper });
    const box = screen.getByRole("combobox", { name: "Hvem vil du invitere?" });
    // Enter takes the top row each time: fifty picks, then one too many.
    for (let i = 0; i < 51; i++) {
      fireEvent.click(box);
      fireEvent.keyDown(box, { key: "Enter" });
    }
    expect(await screen.findByRole("alert")).toHaveTextContent("Du kan højst invitere 50 personer ad gangen.");
  }, 30_000);
});

describe("axe: Inviter personer", () => {
  it("finds nothing in the dialog with the list filled and the suggestions open", async () => {
    named = [
      { user: ANNA, status: "attending", invitedAt: "2030-01-01T00:00:00Z" },
      { user: BO, status: "not_responded", invitedAt: "2030-01-01T00:00:00Z" },
    ];
    render(<InvitePeopleDialog event={event({ inviteOnly: true })} onClose={() => {}} />, { wrapper });
    await screen.findByText("Bo Lund");
    fireEvent.click(screen.getByRole("combobox", { name: "Hvem vil du invitere?" }));
    expect(screen.getByRole("option", { name: /Cille Dam/ })).toBeInTheDocument();
    expect(await axeViolations(document.body)).toEqual([]);
  });
});
