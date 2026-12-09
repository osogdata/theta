import { Suspense } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ThetaEvent } from "@/lib/hooks/useEvents";
import EventDetailClient from "../[id]/EventDetailClient";

/**
 * AN EVENT WITH NO GROUP ON ITS PAGE (OSO-1643): no groups card but its
 * organiser's, to move it into a group; its organisers take a person off it from the attendee list and find them under
 * "Fjernet"; and the person taken off reads why, where the RSVP button was.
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
const gate = vi.hoisted(() => ({ readOnly: false }));
vi.mock("@/lib/hooks/useVerification", () => ({ useVerificationGate: () => gate }));
vi.mock("@/components/EventSignupForm", () => ({
  EventSignupForm: () => <div data-testid="signup-form" />,
  GuestSignupForm: () => <div data-testid="guest-form" />,
}));

let event: ThetaEvent;
const rsvps = vi.hoisted(() => ({ data: undefined as unknown }));

vi.mock("@/lib/hooks/useEvents", () => ({
  useV1Event: () => ({ data: event, isLoading: false, error: null }),
  useV1EventRsvps: () => ({ data: rsvps.data, error: null, hasNextPage: false }),
  useDeleteEvent: () => ({ mutate: vi.fn(), isPending: false }),
  useEventSignup: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/components/EventDiscussion", () => ({ EventDiscussion: () => null }));
vi.mock("@/components/EventComposer", () => ({ EventComposer: () => null }));
vi.mock("@/components/EventRsvpButton", () => ({ EventRsvpButton: () => <div data-testid="rsvp" /> }));
vi.mock("@/components/EventRemovals", () => ({
  RemoveFromEventButton: ({ user }: { user: { name: string } }) => <button type="button">fjern {user.name}</button>,
  EventRemovedList: () => <div data-testid="removed-list" />,
}));
vi.mock("@/lib/hooks/useNotifications", () => ({ useMarkOpenedRead: () => {} }));
vi.mock("@/lib/hooks/useEventOrganizers", () => ({ useSetEventMuted: () => ({ mutate: vi.fn(), isSuccess: false }) }));
vi.mock("@/components/ShareButton", () => ({ ShareButton: () => null }));
vi.mock("@/components/AddToCalendarButton", () => ({ AddToCalendarButton: () => null }));
vi.mock("@/components/ProfileHoverCard", () => ({
  ProfileHoverCard: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));

const avatar = { small: null, medium: null, large: null };
const ADA = { id: 5, name: "Ada", avatar };
const ANNA = { id: 21, name: "Anna", avatar };
const BO = { id: 22, name: "Bo", avatar };

function makeEvent(can: Record<string, boolean>, over: Record<string, unknown> = {}) {
  return {
    id: 8,
    title: "Loppemarked",
    description: null,
    faq: [],
    location: null,
    locationUrl: null,
    startsAt: "2030-11-11T09:00:00.000Z",
    endsAt: null,
    isPrivate: false,
    isPubliclyVisible: true,
    isPublic: true,
    openSignup: true,
    inviteOnly: false,
    myAttendanceRequest: null,
    pendingRequestCount: null,
    signupGroup: null,
    capacity: null,
    coverUrl: null,
    createdAt: "2030-10-01T00:00:00.000Z",
    createdBy: ANNA,
    editors: [],
    hostGroup: null,
    muted: false,
    groups: [],
    discussionGroupId: null,
    groupless: true,
    listed: false,
    viewerRemoved: false,
    rsvpSummary: { goingCount: 2, interestedCount: 0, notGoingCount: 0 },
    myRsvp: null,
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
      readDiscussion: false,
      requestAttendance: false,
      manageAttendance: false,
      removeAttendees: false,
      ...can,
    },
    ...over,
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
  rsvps.data = undefined;
  gate.readOnly = false;
});

describe("EventDetailClient — an event with no group (OSO-1643)", () => {
  it("has no groups card, and its creator is its organiser", async () => {
    event = makeEvent({ rsvp: true, rsvpGoing: true });
    await renderPage();
    // The groups card's heading is "Arrangeret af" too; the line under the title is not a heading.
    expect(screen.queryByRole("heading", { name: "Arrangeret af" })).toBeNull();
    expect(screen.getByText("Arrangeret af")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Anna" })).toHaveAttribute("href", "/profil/21");
    expect(screen.getByTestId("rsvp")).toBeInTheDocument();
  });

  it("gives its organiser the groups card, to move it into a group", async () => {
    event = makeEvent({ edit: true, manageEditors: true });
    await renderPage();
    expect(screen.getByRole("heading", { name: "Arrangeret af" })).toBeInTheDocument();
    expect(screen.getByText("Ingen gruppe. Det er din personlige begivenhed.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Flyt til en gruppe" }));
    // The composer's groups section takes its place (mocked here).
    expect(screen.queryByRole("button", { name: "Flyt til en gruppe" })).toBeNull();
    expect(screen.queryByText(/Ingen gruppe\./)).toBeNull();
  });

  it("tells somebody the organisers removed why they cannot answer, and offers no group to join", async () => {
    event = makeEvent({}, { viewerRemoved: true });
    await renderPage();
    expect(
      screen.getByText("Arrangørerne har fjernet dig fra begivenheden, så du kan ikke tilmelde dig."),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("rsvp")).toBeNull();
    expect(screen.queryByRole("button", { name: /Bliv medlem/ })).toBeNull();
  });

  it("offers a removed, not yet verified viewer no guest sign-up either", async () => {
    gate.readOnly = true;
    event = makeEvent({}, { viewerRemoved: true });
    await renderPage();
    expect(screen.queryByTestId("guest-form")).toBeNull();
    expect(screen.getByText(/har fjernet dig/)).toBeInTheDocument();
  });

  it("offers a not yet verified viewer who was not removed the guest sign-up", async () => {
    gate.readOnly = true;
    event = makeEvent({});
    await renderPage();
    expect(screen.getByTestId("guest-form")).toBeInTheDocument();
  });

  it("does not call somebody removed who merely cannot answer", async () => {
    event = makeEvent({});
    await renderPage();
    expect(screen.queryByText(/har fjernet dig/)).toBeNull();
  });

  it("gives its organisers a remove on every attendee but themselves and the creator, and the removed under Fjernet", async () => {
    event = makeEvent(
      { edit: true, rsvp: true, rsvpGoing: true, readDiscussion: true, removeAttendees: true },
      { myRsvp: "going" },
    );
    rsvps.data = { pages: [{ items: [{ user: ADA }, { user: ANNA }, { user: BO }] }] };
    await renderPage();
    expect(screen.getAllByRole("button", { name: /^fjern / }).map((b) => b.textContent)).toEqual(["fjern Bo"]);

    const removedTab = screen.getByRole("button", { name: "Fjernet" });
    expect(removedTab).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(removedTab);
    expect(removedTab).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("removed-list")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^fjern / })).toBeNull();
  });

  it("offers no Fjernet to anybody else", async () => {
    event = makeEvent({ rsvp: true, rsvpGoing: true, readDiscussion: true }, { myRsvp: "going" });
    rsvps.data = { pages: [{ items: [{ user: BO }] }] };
    await renderPage();
    expect(screen.queryByRole("button", { name: "Fjernet" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^fjern / })).toBeNull();
  });
});
