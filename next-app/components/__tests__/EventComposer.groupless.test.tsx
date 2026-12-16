import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";

/**
 * OSO-1643, a new event in no group ("Personlig" under Begivenhedstype since
 * OSO-1714) asks who can find it, and
 * what the server refuses for one (a group, an organizing or sign-up group,
 * members-only, a series) is neither offered nor sent. Its edit can show it
 * on Theta and names nothing else, or move it into a group, for good.
 */

const myGroupsQuery = vi.hoisted(() => ({ current: undefined as unknown }));
const routerReplace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: routerReplace }) }));
vi.mock("@/lib/hooks/useMyGroups", () => ({ useMyGroups: () => myGroupsQuery.current }));
vi.mock("@/components/ImageCropper", () => ({
  ImageCropper: ({ onCrop }: { onCrop: (blob: Blob) => void }) => (
    <button type="button" onClick={() => onCrop(new Blob(["x"], { type: "image/jpeg" }))}>
      beskaer
    </button>
  ),
  croppedFile: (blob: Blob) => new File([blob], "c.jpg", { type: blob.type }),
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

const GROUPS = [
  {
    id: 10,
    slug: "alfa",
    name: "Alfa",
    privacyLevel: "public_group",
    requiresApproval: false,
    allowPublicPosts: true,
    viewerMembership: { status: "active", role: "admin" },
  },
  { id: 11, slug: "beta", name: "Beta", privacyLevel: "private_group", requiresApproval: false, allowPublicPosts: false },
];

let created: Record<string, unknown> | null;
let patched: Record<string, unknown> | null;
/** Every upload's scope, in order; the id is its index + 1. */
let uploadScopes: unknown[] = [];

const server = setupServer(
  http.post("*/api/v1/uploads", async ({ request }) => {
    const form = await request.formData();
    uploadScopes.push(JSON.parse(String(form.get("scope"))));
    const id = uploadScopes.length;
    return HttpResponse.json({ data: { id, url: `https://example.test/${id}.jpg`, kind: "image" }, meta: { requestId: "r" } });
  }),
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
  uploadScopes = [];
  localStorage.clear();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

const organizer = () => screen.getByLabelText("Arrangør *") as HTMLSelectElement;
const personal = () => screen.getByRole("radio", { name: "Personlig" });
const groupType = () => screen.getByRole("radio", { name: "Gruppebegivenhed" });
const chooseNoGroup = () => fireEvent.click(personal());
/** The Arrangør's chosen group, from its chip's ✕, or null. */
const arrangerChip = () => within(organizer().parentElement!).queryByRole("button", { name: /^Fjern / });
/** A new event's Arrangør, searched for (OSO-1714). */
function chooseArranger(name: string) {
  fireEvent.focus(organizer());
  fireEvent.change(organizer(), { target: { value: name } });
  fireEvent.click(within(screen.getByRole("listbox", { name: "Forslag" })).getByRole("option", { name: new RegExp(`^${name}`) }));
  fireEvent.blur(organizer());
}
const linkOnly = () => screen.getByRole("radio", { name: "Kun dem med linket" });
const showOnTheta = () => screen.getByRole("radio", { name: "Vis på Theta" });

function fillRequired() {
  fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), { target: { value: "Loppemarked" } });
  fireEvent.change(document.getElementById("event-start")!, { target: { value: "2030-01-01" } });
  fireEvent.change(document.getElementById("event-start-time")!, { target: { value: "10:00" } });
}

/** What a groupless event cannot have: never on the wire, the server answers 422. */
const REFUSED = ["groupIds", "hostGroupId", "signupGroupId", "isPrivate", "isPublic", "openSignup", "repeat"];

describe("EventComposer — Personlig (OSO-1643, OSO-1714)", () => {
  it("is a Begivenhedstype, and asks who can find the event, by its link alone until shown on Theta", () => {
    render(<EventComposer open onClose={vi.fn()} />, { wrapper });
    // In groups, a group event is the start.
    expect(groupType()).toHaveAttribute("aria-checked", "true");
    expect(personal()).toHaveAttribute("aria-checked", "false");
    // Not asked before it is chosen.
    expect(screen.queryByRole("radiogroup", { name: "Hvem kan finde den?" })).toBeNull();
    expect(screen.getByLabelText("Gentag")).toBeInTheDocument();

    chooseNoGroup();

    expect(personal()).toHaveAttribute("aria-checked", "true");
    // No Arrangør to choose: the author is it.
    expect(screen.queryByLabelText("Arrangør *")).toBeNull();
    expect(linkOnly()).toHaveAttribute("aria-checked", "true");
    expect(showOnTheta()).toHaveAttribute("aria-checked", "false");
    expect(linkOnly()).toHaveAccessibleDescription(
      "Kun dem med linket kan finde begivenheden, medmindre du viser den på Theta.",
    );
    // No series, and no "Vises som" (an organizing group).
    expect(screen.queryByLabelText("Gentag")).toBeNull();
    expect(screen.queryByRole("group", { name: "Vises som" })).toBeNull();
  });

  it("hides members-only, open sign-up and the co-organizing groups under Avanceret, and keeps the seats and the invitation", () => {
    render(<EventComposer open onClose={vi.fn()} />, { wrapper });
    chooseNoGroup();
    fireEvent.click(screen.getByRole("button", { name: "Avanceret" }));
    expect(screen.queryByRole("switch", { name: "Offentlig begivenhed" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "Åben tilmelding" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Medarrangør-grupper" })).toBeNull();
    expect(screen.getByLabelText("Maks. antal deltagere (valgfrit)")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Kun efter invitation" })).toBeInTheDocument();
  });

  it("creates it with groupless and listed, and none of what is refused for one", async () => {
    const onClose = vi.fn();
    render(<EventComposer open onClose={onClose} />, { wrapper });
    fillRequired();
    chooseNoGroup();
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));

    await waitFor(() => expect(routerReplace).toHaveBeenCalled());
    expect(created).toMatchObject({ title: "Loppemarked", groupless: true, listed: false, inviteOnly: false });
    for (const key of REFUSED) expect(created).not.toHaveProperty(key);
  });

  it("sends listed when it is shown on Theta", async () => {
    const onClose = vi.fn();
    render(<EventComposer open onClose={onClose} />, { wrapper });
    fillRequired();
    chooseNoGroup();
    fireEvent.click(showOnTheta());
    expect(showOnTheta()).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));

    await waitFor(() => expect(routerReplace).toHaveBeenCalled());
    expect(created).toMatchObject({ groupless: true, listed: true });
  });

  it("goes back to a group event, its Arrangør to choose again", async () => {
    const onClose = vi.fn();
    render(<EventComposer open onClose={onClose} />, { wrapper });
    fillRequired();
    chooseArranger("Alfa");
    chooseNoGroup();
    fireEvent.click(showOnTheta());
    fireEvent.click(groupType());

    expect(screen.queryByRole("radiogroup", { name: "Hvem kan finde den?" })).toBeNull();
    expect(arrangerChip()).toBeNull();
    // Nothing is sent without one.
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    expect(screen.getByText("Vælg en gruppe som arrangør.")).toBeInTheDocument();
    expect(created).toBeNull();

    chooseArranger("Alfa");
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));

    await waitFor(() => expect(routerReplace).toHaveBeenCalled());
    expect(created).toMatchObject({ groupIds: [10] });
    expect(created).not.toHaveProperty("groupless");
    expect(created).not.toHaveProperty("listed");
  });

  it("gives a member of one group that group back, and Personlig takes it and its Vises som away", async () => {
    myGroupsQuery.current = { data: [GROUPS[0]], isPending: false, isLoading: false, isLoadingError: false };
    render(<EventComposer open onClose={vi.fn()} />, { wrapper });
    fillRequired();
    expect(groupType()).toHaveAttribute("aria-checked", "true");
    expect(arrangerChip()).toHaveAccessibleName("Fjern Alfa");
    // An admin stands the group as organizer.
    fireEvent.click(screen.getByRole("radio", { name: "Alfa" }));

    chooseNoGroup();
    fireEvent.click(groupType());
    expect(arrangerChip()).toHaveAccessibleName("Fjern Alfa");
    expect(screen.getByRole("radio", { name: "Mig" })).toBeChecked();

    chooseNoGroup();
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    await waitFor(() => expect(routerReplace).toHaveBeenCalled());
    expect(created).toMatchObject({ groupless: true, listed: false });
    for (const key of REFUSED) expect(created).not.toHaveProperty(key);
  });

  it("starts on a group event for somebody arriving from a group's page", () => {
    render(<EventComposer open onClose={vi.fn()} defaultGroupId={11 as never} />, { wrapper });
    expect(groupType()).toHaveAttribute("aria-checked", "true");
    expect(arrangerChip()).toHaveAccessibleName("Fjern Beta");
  });

  it("starts on Personlig from anywhere else (the sidebar's +), even for a member of one group", async () => {
    myGroupsQuery.current = { data: [GROUPS[0]], isPending: false, isLoading: false, isLoadingError: false };
    render(<EventComposer open onClose={vi.fn()} defaultGroupless />, { wrapper });
    expect(personal()).toHaveAttribute("aria-checked", "true");
    expect(linkOnly()).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByLabelText("Arrangør *")).toBeNull();

    fireEvent.click(groupType());
    expect(arrangerChip()).toHaveAccessibleName("Fjern Alfa");
    chooseNoGroup();

    fillRequired();
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    await waitFor(() => expect(routerReplace).toHaveBeenCalled());
    expect(created).toMatchObject({ groupless: true, listed: false });
    for (const key of REFUSED) expect(created).not.toHaveProperty(key);
  });

  it("chooses the Arrangør by searching: a pick takes the old one's place, and ✕ empties it", async () => {
    render(<EventComposer open onClose={vi.fn()} />, { wrapper });
    fillRequired();
    expect(organizer()).toHaveRole("combobox");
    // Named by its visible label (WCAG 2.5.3); the search is the placeholder.
    expect(organizer()).toHaveAccessibleName("Arrangør *");
    expect(organizer()).toHaveAttribute("placeholder", "Søg efter en gruppe");

    chooseArranger("Beta");
    expect(arrangerChip()).toHaveAccessibleName("Fjern Beta");
    chooseArranger("Alfa");
    expect(arrangerChip()).toHaveAccessibleName("Fjern Alfa");

    fireEvent.click(arrangerChip()!);
    expect(arrangerChip()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    expect(organizer()).toHaveAttribute("aria-invalid", "true");
    expect(organizer()).toHaveAccessibleDescription("Vælg en gruppe som arrangør.");
    expect(document.activeElement).toBe(organizer());
    expect(created).toBeNull();

    chooseArranger("Beta");
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    await waitFor(() => expect(routerReplace).toHaveBeenCalled());
    expect(created).toMatchObject({ groupIds: [11], hostGroupId: null });
  });

  it("has no ✕ on the Arrangør while a co-organizing group is there, so none is dropped", async () => {
    render(<EventComposer open onClose={vi.fn()} defaultGroupId={11 as never} />, { wrapper });
    fillRequired();
    fireEvent.click(screen.getByRole("button", { name: "Avanceret" }));
    const coSearch = screen.getByRole("combobox", { name: "Find en gruppe" });
    fireEvent.focus(coSearch);
    fireEvent.click(within(screen.getByRole("listbox", { name: "Forslag" })).getByRole("option", { name: /^Alfa/ }));
    fireEvent.blur(coSearch);

    expect(within(organizer().parentElement!).getByText("Beta")).toBeInTheDocument();
    expect(arrangerChip()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    await waitFor(() => expect(routerReplace).toHaveBeenCalled());
    expect(created).toMatchObject({ groupIds: [11, 10] });
  });

  it("says what the two types are under them, from a button that folds it out and back", () => {
    render(<EventComposer open onClose={vi.fn()} />, { wrapper });
    const info = screen.getByRole("button", { name: "Hvad er forskellen?" });
    const text = /^Personlig: Du er selv arrangør/;
    expect(info).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText(text)).not.toBeVisible();

    fireEvent.click(info);
    expect(info).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(text)).toBeVisible();
    expect(document.getElementById(info.getAttribute("aria-controls")!)).toHaveTextContent(/Gruppebegivenhed: Begivenheden hører til/);

    fireEvent.click(info);
    expect(info).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText(text)).not.toBeVisible();
  });

  describe("with a cover", () => {
    function cropCover() {
      fireEvent.click(screen.getByRole("button", { name: /^(Tilføj coverbillede|Skift coverbillede)$/ }));
      fireEvent.change(document.querySelector('input[type="file"]')!, {
        target: { files: [new File(["x"], "c.png", { type: "image/png" })] },
      });
      fireEvent.click(screen.getByRole("button", { name: "beskaer" }));
    }

    it("uploads it as the event's own cover", async () => {
      const onClose = vi.fn();
      render(<EventComposer open onClose={onClose} />, { wrapper });
      fillRequired();
      chooseNoGroup();
      cropCover();
      fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));

      await waitFor(() => expect(routerReplace).toHaveBeenCalled());
      expect(uploadScopes.at(-1)).toEqual({ type: "event_cover" });
      expect(created).toMatchObject({ groupless: true, coverUploadId: uploadScopes.length });
    });

    it("re-scopes a cover cropped while a group was chosen", async () => {
      const onClose = vi.fn();
      render(<EventComposer open onClose={onClose} />, { wrapper });
      fillRequired();
      chooseArranger("Alfa");
      cropCover();
      chooseNoGroup();
      fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));

      await waitFor(() => expect(routerReplace).toHaveBeenCalled());
      expect(uploadScopes.at(-1)).toEqual({ type: "event_cover" });
      expect(created).toMatchObject({ groupless: true, coverUploadId: uploadScopes.length });
    });
  });

  it("is chosen already for somebody in no group at all, who has nothing else to choose", async () => {
    myGroupsQuery.current = { data: [], isPending: false, isLoading: false, isLoadingError: false };
    const onClose = vi.fn();
    render(<EventComposer open onClose={onClose} />, { wrapper });
    expect(personal()).toHaveAttribute("aria-checked", "true");
    expect(linkOnly()).toHaveAttribute("aria-checked", "true");
    // A group event says why there is none to choose, and offers to make one.
    fireEvent.click(groupType());
    expect(screen.getByText("Du er ikke medlem af nogen grupper endnu.")).toBeInTheDocument();
    // A refused save has no field to focus: "+ Ny gruppe" takes it, with the reason.
    fillRequired();
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    const newGroup = screen.getByRole("button", { name: "+ Ny gruppe" });
    expect(document.activeElement).toBe(newGroup);
    expect(newGroup).toHaveAccessibleDescription("Vælg en gruppe som arrangør.");
    expect(created).toBeNull();
    chooseNoGroup();
    fillRequired();
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    await waitFor(() => expect(routerReplace).toHaveBeenCalled());
    expect(created).toMatchObject({ groupless: true, listed: false });
  });

  it("is not chosen while the groups are still on their way", () => {
    myGroupsQuery.current = { data: undefined, isPending: true, isLoading: true, isLoadingError: false };
    render(<EventComposer open onClose={vi.fn()} />, { wrapper });
    expect(screen.queryByRole("radio", { name: "Kun dem med linket" })).toBeNull();
  });
});

const grouplessEvent = {
  id: 7,
  title: "Loppemarked",
  description: null,
  faq: [],
  location: null,
  locationUrl: null,
  startsAt: "2030-03-01T09:00:00.000Z",
  endsAt: null,
  capacity: null,
  isPrivate: false,
  isPublic: true,
  openSignup: true,
  inviteOnly: false,
  coverUrl: null,
  groups: [],
  hostGroup: null,
  signupGroup: null,
  discussionGroupId: null,
  groupless: true,
  listed: false,
  editors: [],
  can: { manageAttendance: false, manageEditors: false },
};

describe("EventComposer — editing an event with no group (OSO-1643)", () => {
  it("shows it on Theta, and the PATCH names nothing else", async () => {
    const onClose = vi.fn();
    render(<EventComposer open section="info" onClose={onClose} editEvent={grouplessEvent as never} />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "Avanceret" }));
    expect(screen.queryByRole("switch", { name: "Offentlig begivenhed" })).toBeNull();
    expect(linkOnly()).toHaveAttribute("aria-checked", "true");
    fireEvent.click(showOnTheta());
    fireEvent.click(screen.getByRole("button", { name: "Gem ændringer" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(patched).toEqual({ listed: true });
  });

  it("opens Avanceret on an event already shown on Theta", () => {
    render(
      <EventComposer open section="info" onClose={vi.fn()} editEvent={{ ...grouplessEvent, listed: true } as never} />,
      { wrapper },
    );
    expect(screen.getByRole("button", { name: "Avanceret" })).toHaveAttribute("aria-expanded", "true");
    expect(showOnTheta()).toHaveAttribute("aria-checked", "true");
  });

  const mine = { ...grouplessEvent, can: { manageAttendance: false, manageEditors: true } };

  it("moves it into a group from Redigér begivenhed, for good, naming only the group", async () => {
    const onClose = vi.fn();
    render(<EventComposer open section="info" onClose={onClose} editEvent={mine as never} />, { wrapper });
    expect(screen.queryByText(/Det kan ikke fortrydes\./)).toBeNull();
    // "Vis på Theta" chosen first goes with the move: true alongside one is a 422.
    fireEvent.click(screen.getByRole("button", { name: "Avanceret" }));
    fireEvent.click(showOnTheta());
    const search = screen.getByRole("combobox", { name: "Arrangeret af" });
    fireEvent.focus(search);
    fireEvent.click(within(screen.getByRole("listbox", { name: "Forslag" })).getByRole("option", { name: /^Alfa/ }));
    // Read out with the search the focus is still in, not only shown.
    expect(search).toHaveAccessibleDescription(expect.stringContaining("Det kan ikke fortrydes."));
    expect(screen.queryByRole("radio", { name: "Vis på Theta" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Gem ændringer" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(patched).toEqual({ groupIds: [10] });
  });

  it("stays personal with no group picked: a save names no group, and no note warns of a move", async () => {
    const onClose = vi.fn();
    render(<EventComposer open section="info" onClose={onClose} editEvent={mine as never} />, { wrapper });
    // Not required here: a personal event's groups are its move.
    expect(screen.getByRole("combobox", { name: "Arrangeret af" })).toBeInTheDocument();
    expect(screen.queryByText(/Det kan ikke fortrydes\./)).toBeNull();
    fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), { target: { value: "Bytte-marked" } });
    fireEvent.click(screen.getByRole("button", { name: "Gem ændringer" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(patched).toEqual({ title: "Bytte-marked" });
  });
});
