import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";

/**
 * INVITE-ONLY EVENTS IN THE COMPOSER (spec 2026-10-30): the "Avanceret"
 * section's switch goes on the wire, a new event's list is sent once the
 * event exists, an already invite-only event's list is diffed and saved on
 * its own, and turning it off over waiting requests asks first.
 */

const myGroupsQuery = vi.hoisted(() => ({ current: undefined as unknown }));
// A created event is opened with `router.push`.
const routerReplace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: routerReplace }) }));
vi.mock("@/lib/hooks/useMyGroups", () => ({ useMyGroups: () => myGroupsQuery.current }));
vi.mock("@/components/ImageCropper", () => ({
  ImageCropper: () => null,
  croppedFile: (blob: Blob) => new File([blob], "c.jpg"),
}));
vi.mock("@/components/RichTextInput", async () => {
  const { useImperativeHandle } = await import("react");
  return {
    RichTextInput: ({
      value,
      onChange,
      placeholder,
      ref,
    }: {
      value: string;
      onChange: (v: string) => void;
      placeholder?: string;
      ref?: React.Ref<{ getRaw: () => string }>;
    }) => {
      useImperativeHandle(ref, () => ({ getRaw: () => value }));
      return <textarea aria-label={placeholder ?? "beskrivelse"} value={value} onChange={(e) => onChange(e.target.value)} />;
    },
  };
});

import { EventComposer } from "../EventComposer";

const GROUPS = [{ id: 10, slug: "alfa", name: "Alfa", privacyLevel: "public_group", requiresApproval: false, allowPublicPosts: true }];

let created: Record<string, unknown> | null;
let patched: Record<string, unknown> | null;
let putLists: { id: string; emails: string[] }[];
let inviteeList: { email: string; status: string }[];

const server = setupServer(
  // Signed out as far as the header-less form cares; it only names the viewer.
  http.get("*/api/v1/me", () =>
    HttpResponse.json({ error: { code: "unauthenticated", message: "x" }, meta: { requestId: "r" } }, { status: 401 }),
  ),
  http.post("*/api/v1/events", async ({ request }) => {
    created = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json({ data: { id: 5, ...created }, meta: { requestId: "r" } });
  }),
  http.patch("*/api/v1/events/:id", async ({ request }) => {
    patched = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json({ data: { id: 7 }, meta: { requestId: "r" } });
  }),
  http.get("*/api/v1/events/:id/invitees", () =>
    HttpResponse.json({
      data: {
        invitees: inviteeList,
        counts: {
          total: inviteeList.length,
          attending: inviteeList.filter((i) => i.status === "attending").length,
          declined: inviteeList.filter((i) => i.status === "declined").length,
          notResponded: inviteeList.filter((i) => i.status === "not_responded").length,
        },
      },
      meta: { requestId: "r" },
    }),
  ),
  http.put("*/api/v1/events/:id/invitees", async ({ request, params }) => {
    const body = (await request.json()) as { emails: string[] };
    putLists.push({ id: String(params.id), emails: body.emails });
    const invitees = body.emails.map((email) => ({ email, status: "not_responded" }));
    return HttpResponse.json({
      data: {
        invitees,
        counts: { total: invitees.length, attending: 0, declined: 0, notResponded: invitees.length },
        added: 1,
        removed: 1,
        autoApproved: 1,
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
  routerReplace.mockClear();
  myGroupsQuery.current = { data: GROUPS, isPending: false, isLoading: false, isLoadingError: false };
  created = null;
  patched = null;
  putLists = [];
  inviteeList = [];
  localStorage.clear();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

const advanced = () => screen.getByRole("button", { name: "Avanceret" });
const inviteSwitch = () => screen.getByRole("switch", { name: "Kun efter invitation" });

function fillRequired() {
  fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), { target: { value: "Fest" } });
  // Dato and Fra (OSO-1488).
  fireEvent.change(document.getElementById("event-start")!, { target: { value: "2030-01-01" } });
  fireEvent.change(document.getElementById("event-start-time")!, { target: { value: "18:00" } });
}

const eventBase = {
  id: 7,
  title: "Generalforsamling",
  description: null,
  faq: [],
  location: null,
  locationUrl: null,
  startsAt: "2030-03-01T17:00:00.000Z",
  endsAt: null,
  capacity: null,
  isPrivate: false,
  isPublic: false,
  coverUrl: null,
  groups: [{ id: 10, slug: "alfa", name: "Alfa" }],
  can: { manageAttendance: false },
};

describe("EventComposer — Avanceret", () => {
  it("is folded away on a new event, with nothing inside it in reach", () => {
    render(<EventComposer open onClose={vi.fn()} />, { wrapper });
    expect(advanced()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("switch", { name: "Kun efter invitation" })).toBeNull();
    fireEvent.click(advanced());
    expect(advanced()).toHaveAttribute("aria-expanded", "true");
    expect(inviteSwitch()).toHaveAttribute("aria-checked", "false");
  });

  it("is open from the start when the event already is invite-only", () => {
    inviteeList = [];
    render(
      <EventComposer
        open
        section="info"
        onClose={vi.fn()}
        editEvent={{ ...eventBase, inviteOnly: true, pendingRequestCount: 0, can: { manageAttendance: true } } as never}
      />,
      { wrapper },
    );
    expect(advanced()).toHaveAttribute("aria-expanded", "true");
    expect(inviteSwitch()).toHaveAttribute("aria-checked", "true");
  });

  // OSO-1488: what a closed fold would hide on an edit is shown.
  it.each([
    ["flagged public", { isPublic: true }],
    ["open for sign-up", { isPublic: true, openSignup: true }],
    ["capped", { capacity: 12 }],
  ])("is open from the start on an edit of an event %s", (_, over) => {
    render(<EventComposer open section="info" onClose={vi.fn()} editEvent={{ ...eventBase, ...over } as never} />, {
      wrapper,
    });
    expect(advanced()).toHaveAttribute("aria-expanded", "true");
  });

  it("is closed on an edit with everything in it at its default", () => {
    render(<EventComposer open section="info" onClose={vi.fn()} editEvent={eventBase as never} />, { wrapper });
    expect(advanced()).toHaveAttribute("aria-expanded", "false");
  });

  it("holds Åbent link, the co-organizing groups and the invitation, each under its heading", () => {
    render(<EventComposer open onClose={vi.fn()} />, { wrapper });
    // The whole form's parts (OSO-1488), Avanceret among them.
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Tid",
      "Sted",
      "AvanceretHvem kan se og tilmelde sig, og hvem arrangerer med",
    ]);
    // Named by its title, the line under it a description.
    expect(advanced()).toHaveAccessibleDescription("Hvem kan se og tilmelde sig, og hvem arrangerer med");
    fireEvent.click(advanced());
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "Hvem kan se og tilmelde sig",
      "Medarrangør-grupper",
      "Invitation",
    ]);
    expect(screen.getByLabelText("Maks. antal deltagere (valgfrit)")).toHaveAttribute("placeholder", "Ingen grænse");
  });
});

describe("EventComposer — a new invite-only event", () => {
  it("sends inviteOnly on create, then the list for the new event", async () => {
    const onClose = vi.fn();
    render(<EventComposer open onClose={onClose} />, { wrapper });
    fillRequired();
    fireEvent.click(advanced());
    fireEvent.click(inviteSwitch());
    fireEvent.change(screen.getByLabelText("Inviterede e-mailadresser"), {
      target: { value: "Anna@X.dk; bo@x.dk\nanna@x.dk" },
    });
    expect(screen.getByText("2 gyldige, 0 ugyldige, 1 dublet")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));

    await waitFor(() => expect(routerReplace).toHaveBeenCalled());
    expect(created).toMatchObject({ inviteOnly: true });
    expect(putLists).toEqual([{ id: "5", emails: ["anna@x.dk", "bo@x.dk"] }]);
  });

  it("sends inviteOnly false and no list when the switch is left off", async () => {
    const onClose = vi.fn();
    render(<EventComposer open onClose={onClose} />, { wrapper });
    fillRequired();
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    await waitFor(() => expect(routerReplace).toHaveBeenCalled());
    expect(created).toMatchObject({ inviteOnly: false });
    // No question key at all: a backend from before OSO-1340 refuses an unknown one.
    expect(created).not.toHaveProperty("requestQuestion");
    expect(putLists).toEqual([]);
  });

  it("does not save a question typed and then hidden by switching invite-only off (OSO-1340)", async () => {
    const onClose = vi.fn();
    render(<EventComposer open onClose={onClose} />, { wrapper });
    fillRequired();
    fireEvent.click(advanced());
    fireEvent.click(inviteSwitch());
    fireEvent.change(screen.getByLabelText("Spørgsmål til dem, der anmoder (valgfrit)"), { target: { value: "Hvorfor?" } });
    fireEvent.click(inviteSwitch());
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    await waitFor(() => expect(routerReplace).toHaveBeenCalled());
    expect(created).toMatchObject({ inviteOnly: false });
    expect(created).not.toHaveProperty("requestQuestion");
  });

  it("asks the organisers' question only once invite-only is on, and sends it trimmed (OSO-1340)", async () => {
    const onClose = vi.fn();
    render(<EventComposer open onClose={onClose} />, { wrapper });
    fillRequired();
    fireEvent.click(advanced());
    expect(screen.queryByLabelText("Spørgsmål til dem, der anmoder (valgfrit)")).toBeNull();
    fireEvent.click(inviteSwitch());
    const question = screen.getByLabelText("Spørgsmål til dem, der anmoder (valgfrit)");
    expect(question).toHaveAttribute("maxLength", "300");
    expect(question).toHaveAccessibleDescription(/Vises over beskedfeltet.*0\/300 tegn/);
    fireEvent.change(question, { target: { value: "  Hvem kender du i foreningen? " } });
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    await waitFor(() => expect(routerReplace).toHaveBeenCalled());
    expect(created).toMatchObject({ inviteOnly: true, requestQuestion: "Hvem kender du i foreningen?" });
  });

  it("refuses to create while the list holds an invalid address, and names it", async () => {
    render(<EventComposer open onClose={vi.fn()} />, { wrapper });
    fillRequired();
    fireEvent.click(advanced());
    fireEvent.click(inviteSwitch());
    const box = screen.getByLabelText<HTMLTextAreaElement>("Inviterede e-mailadresser");
    fireEvent.change(box, { target: { value: "ok@x.dk\nnope" } });
    // Named by its line, and the line is one click away.
    const toLine = screen.getByRole("button", { name: "Gå til linje 2" });
    expect(toLine.closest("li")).toHaveTextContent("Linje 2: nope");
    fireEvent.click(toLine);
    expect([box.selectionStart, box.selectionEnd]).toEqual([8, 12]);
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    expect(await screen.findByText("Ret eller fjern de ugyldige adresser først.")).toBeInTheDocument();
    expect(created).toBeNull();
  });

  it("keeps the created event and retries only the list when the list fails", async () => {
    let fail = true;
    server.use(
      http.put("*/api/v1/events/:id/invitees", async ({ request, params }) => {
        if (fail) {
          fail = false;
          return HttpResponse.json(
            { error: { code: "internalError", message: "HTTP 500" }, meta: { requestId: "r" } },
            { status: 500 },
          );
        }
        const body = (await request.json()) as { emails: string[] };
        putLists.push({ id: String(params.id), emails: body.emails });
        return HttpResponse.json({
          data: { invitees: [], counts: { total: 0, attending: 0, declined: 0, notResponded: 0 }, added: 1, removed: 0, autoApproved: 0 },
          meta: { requestId: "r" },
        });
      }),
    );
    let posts = 0;
    server.use(
      http.post("*/api/v1/events", async ({ request }) => {
        posts += 1;
        created = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ data: { id: 5, ...created }, meta: { requestId: "r" } });
      }),
    );
    const onClose = vi.fn();
    render(<EventComposer open onClose={onClose} />, { wrapper });
    fillRequired();
    fireEvent.click(advanced());
    fireEvent.click(inviteSwitch());
    fireEvent.change(screen.getByLabelText("Inviterede e-mailadresser"), { target: { value: "a@x.dk" } });
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    expect(await screen.findByText(/invitationslisten blev ikke gemt/)).toBeInTheDocument();
    expect(routerReplace).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    await waitFor(() => expect(routerReplace).toHaveBeenCalled());
    expect(posts).toBe(1);
    expect(putLists).toEqual([{ id: "5", emails: ["a@x.dk"] }]);
  });
});

describe("EventComposer — editing an invite-only event", () => {
  const save = () => fireEvent.click(screen.getByRole("button", { name: "Gem ændringer" }));

  it("sends inviteOnly when it is switched on in an edit", async () => {
    render(<EventComposer open section="info" onClose={vi.fn()} editEvent={{ ...eventBase, inviteOnly: false } as never} />, {
      wrapper,
    });
    fireEvent.click(advanced());
    fireEvent.click(inviteSwitch());
    save();
    await waitFor(() => expect(patched).not.toBeNull());
    expect(patched).toEqual({ inviteOnly: true });
  });

  it("patches the question alone when only it changed, and clears it when emptied (OSO-1340)", async () => {
    render(
      <EventComposer
        open
        section="info"
        onClose={vi.fn()}
        editEvent={{ ...eventBase, inviteOnly: true, requestQuestion: "Hvorfor?", pendingRequestCount: 0, can: { manageAttendance: true } } as never}
      />,
      { wrapper },
    );
    const question = screen.getByLabelText("Spørgsmål til dem, der anmoder (valgfrit)");
    expect(question).toHaveValue("Hvorfor?");
    fireEvent.change(question, { target: { value: " " } });
    save();
    await waitFor(() => expect(patched).toEqual({ requestQuestion: null }));
  });

  it("asks before turning it off over waiting requests, and saves once confirmed", async () => {
    render(
      <EventComposer
        open
        section="info"
        onClose={vi.fn()}
        editEvent={{ ...eventBase, inviteOnly: true, pendingRequestCount: 3, can: { manageAttendance: true } } as never}
      />,
      { wrapper },
    );
    fireEvent.click(inviteSwitch());
    save();
    expect(
      await screen.findByText(/3 ventende anmodninger bliver godkendt \(så længe der er pladser/),
    ).toBeInTheDocument();
    expect(patched).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Slå fra og gem" }));
    await waitFor(() => expect(patched).toEqual({ inviteOnly: false }));
  });

  it("turns it off without asking when nobody is waiting", async () => {
    render(
      <EventComposer
        open
        section="info"
        onClose={vi.fn()}
        editEvent={{ ...eventBase, inviteOnly: true, pendingRequestCount: 0, can: { manageAttendance: true } } as never}
      />,
      { wrapper },
    );
    fireEvent.click(inviteSwitch());
    save();
    await waitFor(() => expect(patched).toEqual({ inviteOnly: false }));
  });

  it("diffs the typed list against the saved one, and saves it on its own", async () => {
    inviteeList = [
      { email: "anna@x.dk", status: "attending" },
      { email: "bo@x.dk", status: "not_responded" },
    ];
    render(
      <EventComposer
        open
        section="info"
        onClose={vi.fn()}
        editEvent={{ ...eventBase, inviteOnly: true, pendingRequestCount: 0, can: { manageAttendance: true } } as never}
      />,
      { wrapper },
    );
    const box = (await screen.findByLabelText("Inviterede e-mailadresser")) as HTMLTextAreaElement;
    expect(box.value).toBe("anna@x.dk\nbo@x.dk");
    // The summary under the box can land a render after the box is filled.
    expect(await screen.findByText("1 af 2 inviterede deltager")).toBeInTheDocument();
    expect(await screen.findByText("Ingen ændringer i listen.")).toBeInTheDocument();

    fireEvent.change(box, { target: { value: "anna@x.dk\ncarl@x.dk" } });
    expect(await screen.findByText("+1 / −1")).toBeInTheDocument();
    expect(screen.getByText("Tilføjes (1)")).toBeInTheDocument();
    expect(screen.getByText("Fjernes (1)")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Gem listen" }));
    expect(
      await screen.findByText("Listen er gemt: 1 tilføjet, 1 fjernet, 1 anmodning godkendt automatisk."),
    ).toBeInTheDocument();
    expect(putLists).toEqual([{ id: "7", emails: ["anna@x.dk", "carl@x.dk"] }]);
    // Not with Gem: the event itself was not patched.
    expect(patched).toBeNull();
  });
});
