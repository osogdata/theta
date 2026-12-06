import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";

/**
 * OSO-1643, "Ingen gruppe": a new event in no group asks who can find it, and
 * what the server refuses for one (a group, an organizing or sign-up group,
 * members-only, a series) is neither offered nor sent. Its edit can show it
 * on Theta and names nothing else.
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
const chooseNoGroup = () => fireEvent.change(organizer(), { target: { value: "none" } });
const linkOnly = () => screen.getByRole("radio", { name: "Kun dem med linket" });
const showOnTheta = () => screen.getByRole("radio", { name: "Vis på Theta" });

function fillRequired() {
  fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), { target: { value: "Loppemarked" } });
  fireEvent.change(document.getElementById("event-start")!, { target: { value: "2030-01-01" } });
  fireEvent.change(document.getElementById("event-start-time")!, { target: { value: "10:00" } });
}

/** What a groupless event cannot have: never on the wire, the server answers 422. */
const REFUSED = ["groupIds", "hostGroupId", "signupGroupId", "isPrivate", "isPublic", "openSignup", "repeat"];

describe("EventComposer — Ingen gruppe (OSO-1643)", () => {
  it("is offered under Arrangør, and asks who can find the event, by its link alone until shown on Theta", () => {
    render(<EventComposer open onClose={vi.fn()} />, { wrapper });
    expect(within(organizer()).getByRole("option", { name: "Ingen gruppe" })).toBeInTheDocument();
    // Not asked before it is chosen.
    expect(screen.queryByRole("radiogroup", { name: "Hvem kan finde den?" })).toBeNull();
    expect(screen.getByLabelText("Gentag")).toBeInTheDocument();

    chooseNoGroup();

    expect(organizer().value).toBe("none");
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

  it("goes back to a group event when a group is chosen again", async () => {
    const onClose = vi.fn();
    render(<EventComposer open onClose={onClose} />, { wrapper });
    fillRequired();
    chooseNoGroup();
    fireEvent.change(organizer(), { target: { value: "10" } });
    expect(screen.queryByRole("radiogroup", { name: "Hvem kan finde den?" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));

    await waitFor(() => expect(routerReplace).toHaveBeenCalled());
    expect(created).toMatchObject({ groupIds: [10] });
    expect(created).not.toHaveProperty("groupless");
    expect(created).not.toHaveProperty("listed");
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
      fireEvent.change(organizer(), { target: { value: "10" } });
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
    expect(organizer().value).toBe("none");
    expect(screen.getByText("Du er ikke medlem af nogen grupper endnu.")).toBeInTheDocument();
    expect(linkOnly()).toHaveAttribute("aria-checked", "true");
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

  it("is not offered to a group event, which stays in its groups", () => {
    const groupEvent = {
      ...grouplessEvent,
      groups: [{ id: 10, slug: "alfa", name: "Alfa" }],
      groupless: false,
      isPublic: false,
      openSignup: false,
      can: { manageAttendance: false, manageEditors: true },
    };
    render(<EventComposer open section="groups" onClose={vi.fn()} editEvent={groupEvent as never} />, { wrapper });
    expect(within(organizer()).queryByRole("option", { name: "Ingen gruppe" })).toBeNull();
  });
});
