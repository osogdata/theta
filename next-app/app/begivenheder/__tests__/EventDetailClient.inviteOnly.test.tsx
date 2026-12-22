import { Suspense } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { ThetaError } from "@theta/api-client";
import type { ThetaEvent } from "@/lib/hooks/useEvents";
import EventDetailClient from "../[id]/EventDetailClient";

/**
 * INVITE-ONLY EVENTS ON THE EVENT PAGE (spec 2026-10-30): the badge; in the
 * RSVP block's place a request (or where it stands) for somebody not on the
 * list, the ordinary button with "Du er inviteret" for somebody who is; and
 * the attendee sheet as counts only for whoever may not see the people.
 */

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/begivenheder/8",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: { id: 5, name: "Ada" } }),
}));
vi.mock("@/lib/hooks/useSignedIn", () => ({ useSignedIn: () => true }));

let event: ThetaEvent;
const rsvps = vi.hoisted(() => ({
  enabled: [] as boolean[],
  error: null as unknown,
  data: undefined as unknown,
}));

vi.mock("@/lib/hooks/useEvents", () => ({
  useV1Event: () => ({ data: event, isLoading: false, error: null }),
  useV1EventRsvps: (_id: number, _status: string, options: { enabled?: boolean }) => {
    rsvps.enabled.push(options.enabled ?? true);
    return { data: rsvps.data, error: rsvps.error, hasNextPage: false };
  },
  useDeleteEvent: () => ({ mutate: vi.fn(), isPending: false }),
  useEventSignup: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/components/EventDiscussion", () => ({ EventDiscussion: () => null }));
vi.mock("@/components/EventComposer", () => ({ EventComposer: () => null }));
vi.mock("@/components/EventRsvpButton", () => ({
  EventRsvpButton: () => <div data-testid="rsvp" />,
}));
vi.mock("@/components/EventAttendanceRequest", () => ({
  EventAttendanceRequest: ({ request, canRequest }: { request: { status: string } | null; canRequest: boolean }) => (
    <div data-testid="attendance-request" data-status={request?.status ?? ""} data-can={String(canRequest)} />
  ),
}));
vi.mock("@/lib/hooks/useNotifications", () => ({ useMarkOpenedRead: () => {} }));
vi.mock("@/lib/hooks/useEventOrganizers", () => ({ useSetEventMuted: () => ({ mutate: vi.fn(), isSuccess: false }) }));
vi.mock("@/components/ShareButton", () => ({ ShareButton: () => null }));
vi.mock("@/components/AddToCalendarButton", () => ({ AddToCalendarButton: () => null }));
// Stands in by whose card it opens and in which group's light.
vi.mock("@/components/ProfileHoverCard", () => ({
  ProfileHoverCard: ({ userId, categoryId, children }: { userId: number; categoryId?: number; children: React.ReactNode }) => (
    <span data-testid="hovercard" data-user={userId} data-group={categoryId ?? ""}>{children}</span>
  ),
}));

function makeEvent(over: { myRsvp?: string | null; myAttendanceRequest?: unknown; can?: Record<string, boolean> } = {}) {
  return {
    id: 8,
    title: "Fællesspisning",
    description: null,
    faq: [],
    location: null,
    locationUrl: null,
    startsAt: "2026-11-11T15:00:00.000Z",
    endsAt: null,
    isPrivate: true,
    isPubliclyVisible: false,
    isPublic: false,
    openSignup: false,
    inviteOnly: true,
    myAttendanceRequest: over.myAttendanceRequest ?? null,
    pendingRequestCount: null,
    signupGroup: null,
    capacity: null,
    coverUrl: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    createdBy: null,
    editors: [],
    hostGroup: null,
    muted: false,
    groups: [],
    rsvpSummary: { goingCount: 3, interestedCount: 1, notGoingCount: 0 },
    myRsvp: over.myRsvp ?? null,
    goingAvatars: [],
    postCount: 0,
    can: {
      edit: false,
      delete: false,
      manageEditors: false,
      rsvp: false,
      rsvpGoing: false,
      comment: false,
      commentWithAttachment: false,
      readDiscussion: true,
      requestAttendance: false,
      manageAttendance: false,
      ...over.can,
    },
  } as unknown as ThetaEvent;
}

async function renderPage() {
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <EventDetailClient params={Promise.resolve({ id: "8" })} />
      </Suspense>,
    );
  });
}

beforeEach(() => {
  rsvps.enabled.length = 0;
  rsvps.error = null;
  rsvps.data = undefined;
});

describe("EventDetailClient — who is coming opens their profile card (OSO-1278)", () => {
  it("wraps the avatars by the button and each name and avatar in the list, with no group behind it (a private host group would 404 the scoped card)", async () => {
    const aviaaja = { id: 41, name: "Aviaaja", avatar: { medium: null } };
    event = Object.assign(makeEvent(), {
      inviteOnly: false,
      hostGroup: { id: 77, slug: "klubben", name: "Klubben", imageUrl: null },
      goingAvatars: [aviaaja],
    });
    rsvps.data = { pages: [{ items: [{ user: aviaaja }] }] };
    await renderPage();
    const cards = screen.getAllByTestId("hovercard");
    expect(cards.map((c) => [c.dataset.user, c.dataset.group])).toEqual([
      ["41", ""],
      ["41", ""],
      ["41", ""],
    ]);
    // In the list the avatar is a mouse target only; the name is the one link a keyboard meets.
    const [, avatar, name] = cards.map((c) => c.querySelector("a")!);
    expect(avatar).toHaveAttribute("aria-hidden", "true");
    expect(avatar).toHaveAttribute("tabindex", "-1");
    expect(name).toHaveTextContent("Aviaaja");
    expect(name).toHaveAttribute("href", "/profil/41");
    expect(name).not.toHaveAttribute("aria-hidden");
  });
});

describe("EventDetailClient — an invite-only event", () => {
  it("carries the Efter invitation badge", async () => {
    event = makeEvent({ can: { requestAttendance: true } });
    await renderPage();
    expect(screen.getByText("Efter invitation")).toBeInTheDocument();
  });

  it("offers a request, not the RSVP menu, to somebody not on the list", async () => {
    event = makeEvent({ can: { requestAttendance: true } });
    await renderPage();
    const request = screen.getByTestId("attendance-request");
    expect(request.dataset.can).toBe("true");
    expect(screen.queryByTestId("rsvp")).toBeNull();
    expect(screen.queryByText("Bliv medlem for at tilmelde dig")).toBeNull();
  });

  it("shows a pending or declined request in the RSVP block's place", async () => {
    event = makeEvent({ myAttendanceRequest: { status: "declined", note: null, responseMessage: "Nej tak" } });
    await renderPage();
    expect(screen.getByTestId("attendance-request").dataset.status).toBe("declined");
    expect(screen.queryByTestId("rsvp")).toBeNull();
  });

  it("gives somebody on the list the ordinary button, and says they are invited", async () => {
    event = makeEvent({ can: { rsvp: true, rsvpGoing: true } });
    await renderPage();
    expect(screen.getByTestId("rsvp")).toBeInTheDocument();
    expect(screen.getByText("Du er inviteret")).toBeInTheDocument();
    expect(screen.queryByTestId("attendance-request")).toBeNull();
  });

  it("drops the hint once they have answered", async () => {
    event = makeEvent({ myRsvp: "going", can: { rsvp: true, rsvpGoing: true } });
    await renderPage();
    expect(screen.queryByText("Du er inviteret")).toBeNull();
  });

  it("shows a viewer who is not attending the counts, without asking for the people", async () => {
    event = makeEvent({ can: { requestAttendance: true } });
    await renderPage();
    expect(rsvps.enabled.every((on) => on === false)).toBe(true);
    expect(screen.getByText("Kun arrangørerne og dem, der deltager, kan se, hvem der kommer.")).toBeInTheDocument();
    expect(screen.queryByText("Ingen tilmeldte endnu")).toBeNull();
    // The counts stay, in the tabs.
    expect(screen.getByRole("button", { name: /Deltager.*3|3.*Deltager/ })).toBeInTheDocument();
  });

  it("asks for the people for somebody going, and for an editor", async () => {
    event = makeEvent({ myRsvp: "going", can: { rsvp: true } });
    await renderPage();
    expect(rsvps.enabled.at(-1)).toBe(true);

    rsvps.enabled.length = 0;
    event = makeEvent({ can: { edit: true, manageAttendance: true } });
    await renderPage();
    expect(rsvps.enabled.at(-1)).toBe(true);
  });

  it("draws a refusal of the sheet as the counts, not an error", async () => {
    event = makeEvent({ myRsvp: "interested", can: { rsvp: true } });
    rsvps.error = new ThetaError({ code: "forbidden", message: "Nej.", status: 403 });
    await renderPage();
    expect(screen.getByText("Kun arrangørerne og dem, der deltager, kan se, hvem der kommer.")).toBeInTheDocument();
    expect(screen.queryByText("Ingen tilmeldte endnu")).toBeNull();
  });
});

describe("EventDetailClient — Inviter personer (OSO-2342)", () => {
  const future = { startsAt: "2099-05-01T15:00:00.000Z", endsAt: null };

  it("sits on Deltagere for an organizer, on any event, until it is over", async () => {
    event = Object.assign(makeEvent({ can: { edit: true, manageAttendance: true } }), future);
    await renderPage();
    const heading = screen.getByRole("heading", { name: "Deltagere" });
    expect(heading.parentElement).toContainElement(screen.getByRole("button", { name: "Inviter personer" }));

    event = Object.assign(makeEvent({ can: { edit: true } }), future, { inviteOnly: false });
    await renderPage();
    expect(screen.getAllByRole("button", { name: "Inviter personer" }).length).toBeGreaterThan(0);
  });

  it("is not there for anybody who may not edit the event", async () => {
    event = Object.assign(makeEvent({ can: { rsvp: true, manageAttendance: true } }), future);
    await renderPage();
    expect(screen.queryByRole("button", { name: "Inviter personer" })).toBeNull();
  });

  it("is gone once the event has ended", async () => {
    event = Object.assign(makeEvent({ can: { edit: true } }), { startsAt: "2020-05-01T15:00:00.000Z", endsAt: "2020-05-01T18:00:00.000Z" });
    await renderPage();
    expect(screen.queryByRole("button", { name: "Inviter personer" })).toBeNull();
  });
});
