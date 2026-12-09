import { Suspense } from "react";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { setVerificationRule, type VerificationRule } from "@/lib/verificationSheet";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { ThetaError } from "@theta/api-client";
import type { ThetaEvent } from "@/lib/hooks/useEvents";
vi.mock("@/components/EventMapView", () => ({ default: () => <div data-testid="map" /> }));
import EventDetailClient from "../[id]/EventDetailClient";

/**
 * WHO IS GOING IS LOGIN-ONLY — OSO-695
 *
 * `/begivenheder` is a PUBLIC path, so a signed-out reader really does land on
 * this page from a shared link. The event and its counts are theirs to read;
 * the attendee sheet answers them 401. They get a way to log in where the
 * names would be — not "Ingen tilmeldte endnu" under a tab that says three
 * people are going.
 */

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

// `?rediger=` — the app's event screen opens a part of the page for editing.
let search = "";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/begivenheder/8",
  useSearchParams: () => new URLSearchParams(search),
}));

// What the anonymous form sends, and how the server answers it (a case may set it).
const signupMutate = vi.hoisted(() => vi.fn());
const deleteMutate = vi.hoisted(() => vi.fn());
// Signed out unless a case says otherwise.
const me = vi.hoisted(() => ({ current: null as null | { id: number; name: string } }));
// OSO-1577: `Me.verification`, the rule about mandatory verification, as `useMe` notes it. Unset is "no date".
const rule = {
  set current(next: VerificationRule | undefined) {
    setVerificationRule(next);
  },
};
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: me.current }),
  // Read only by the guest form of somebody signed in but not verified (OSO-1577).
  useMe: () => ({ data: { id: 5, email: "ada@example.dk", firstName: "Ada", lastName: "Lund" } }),
}));

// The reader is signed out, and `/me` has answered: the sheet's query is
// gated off (`enabled: false`) and the sign-in arm draws from this fact.
vi.mock("@/lib/hooks/useSignedIn", () => ({
  useSignedIn: () => false,
}));

const event = {
  id: 8,
  title: "Fællesspisning",
  description: null,
  faq: [],
  location: null,
  locationUrl: null,
  point: null,
  address: null,
  startsAt: "2026-09-11T15:00:00.000Z",
  endsAt: null,
  isPrivate: false,
  isPubliclyVisible: true,
  isPublic: false,
  openSignup: false,
  signupGroup: null,
  capacity: null,
  coverUploadId: null,
  coverUrl: null,
  createdAt: "2026-09-01T00:00:00.000Z",
  createdBy: null,
  editors: [],
  hostGroup: null,
  muted: false,
  groups: [],
  discussionGroupId: null,
  rsvpSummary: { goingCount: 3, interestedCount: 1, notGoingCount: 0 },
  myRsvp: null,
  goingAvatars: [],
  commentCount: 0, postCount: 0,
  can: {
    edit: false,
    delete: false,
    rsvp: false,
    rsvpGoing: false,
    comment: false,
    commentWithAttachment: false,
    readDiscussion: true,
  },
} as unknown as ThetaEvent;

vi.mock("@/lib/hooks/useEvents", () => ({
  useV1Event: () => ({ data: event, isLoading: false, error: null }),
  useV1EventRsvps: () => ({
    data: undefined,
    error: new ThetaError({
      code: "unauthenticated",
      message: "Du skal være logget ind.",
      status: 401,
    }),
    hasNextPage: false,
  }),
  useDeleteEvent: () => ({ mutate: deleteMutate, isPending: false }),
  useEventSignup: () => ({ mutate: signupMutate, isPending: false }),
}));

vi.mock("@/components/EventDiscussion", () => ({
  EventDiscussion: () => <div data-testid="inline-discussion" />,
}));
// The composer stands in by which part of the event it edits.
vi.mock("@/components/EventComposer", () => ({
  EventComposer: ({ section }: { section?: string }) => <div data-testid={`composer-${section}`} />,
}));
// Stands in by what it would send: whether the answer also joins the group.
vi.mock("@/components/EventRsvpButton", () => ({
  EventRsvpButton: ({ joinGroup }: { joinGroup?: boolean }) => (
    <div data-testid="rsvp" data-join={String(joinGroup ?? false)} />
  ),
}));
vi.mock("@/lib/hooks/useNotifications", () => ({ useMarkOpenedRead: () => {} }));
vi.mock("@/lib/hooks/useEventOrganizers", () => ({ useSetEventMuted: () => ({ mutate: vi.fn(), isSuccess: false }) }));
// Stands in by what it says and what it would share.
vi.mock("@/components/ShareButton", () => ({
  ShareButton: ({ label, path }: { label: string; path: string }) => (
    <span data-testid="share" data-label={label} data-path={path} />
  ),
}));

/** The paths the page's ordinary share buttons (a phone's and a computer's) share. */
const sharedPaths = () =>
  screen.getAllByTestId("share").filter((b) => b.dataset.label === "Del begivenhed").map((b) => b.dataset.path);
vi.mock("@/components/AddToCalendarButton", () => ({ AddToCalendarButton: () => null }));

describe("EventDetailClient — the attendee sheet", () => {
  it("asks a signed-out reader to log in to see who is going, and keeps the counts", async () => {
    const params = Promise.resolve({ id: "8" });
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <EventDetailClient params={params} />
        </Suspense>,
      );
    });

    expect(await screen.findByText(/for at se hvem der deltager/)).toBeDefined();
    expect(screen.queryByText("Ingen tilmeldte endnu")).toBeNull();
    // A count is not a person.
    expect(screen.getByRole("button", { name: "Deltagere (3)" })).toBeDefined();
    // No open sign-up: "Del" shares the event page.
    expect(sharedPaths()).toEqual(["/begivenheder/8", "/begivenheder/8"]);
  });

  it("says nothing about interested people when nobody is, but keeps 0 deltagere and the tab (OSO-1292)", async () => {
    const summary = event.rsvpSummary;
    Object.assign(event, { rsvpSummary: { goingCount: 0, interestedCount: 0, notGoingCount: 0 } });
    try {
      await act(async () => {
        render(
          <Suspense fallback={null}>
            <EventDetailClient params={Promise.resolve({ id: "8" })} />
          </Suspense>,
        );
      });
      expect(screen.getByTitle("0 deltagere")).toBeDefined();
      expect(screen.queryByTitle(/interesse/)).toBeNull();
      expect(screen.getByRole("button", { name: "Interesserede (0)" })).toBeDefined();
    } finally {
      Object.assign(event, { rsvpSummary: summary });
    }
  });

  it("shows the interested count beside the button when there is one", async () => {
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <EventDetailClient params={Promise.resolve({ id: "8" })} />
        </Suspense>,
      );
    });
    expect(screen.getByTitle("1 interesseret")).toBeDefined();
  });

  it("follows the active tab in the sign-in sentence, like the empty state does", async () => {
    const params = Promise.resolve({ id: "8" });
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <EventDetailClient params={params} />
        </Suspense>,
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Interesserede (1)" }));

    expect(await screen.findByText(/for at se hvem der er interesserede/)).toBeDefined();
    expect(screen.queryByText(/for at se hvem der deltager/)).toBeNull();
  });
});

describe("EventDetailClient — the description", () => {
  async function renderPage() {
    const params = Promise.resolve({ id: "8" });
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <EventDetailClient params={params} />
        </Suspense>,
      );
    });
  }

  it("draws the rendered HTML: bold, italic and underline", async () => {
    Object.assign(event, {
      description: "**fed** *kursiv* <ins>understreget</ins>",
      descriptionHtml: "<p><strong>fed</strong> <em>kursiv</em> <ins>understreget</ins></p>",
    });
    await renderPage();

    expect(await screen.findByText("fed", { selector: "strong" })).toBeDefined();
    expect(screen.getByText("kursiv", { selector: "em" })).toBeDefined();
    expect(screen.getByText("understreget", { selector: "ins" })).toBeDefined();
    // The markdown source is not what the reader sees.
    expect(screen.queryByText(/\*\*fed\*\*/)).toBeNull();
  });

  it("draws a mention as a link, in the same violet pill as a post", async () => {
    Object.assign(event, {
      description: "hej @[292]",
      descriptionHtml:
        '<p>hej <a class="mention" href="/profil/292" data-user-id="292">@Bo Bendtsen</a></p>',
    });
    await renderPage();

    const mention = await screen.findByText("@Bo Bendtsen");
    expect(mention.closest("a")?.getAttribute("href")).toBe("/profil/292");
    // `MENTION_PILL`, the class string PostCard and CommentItem share.
    expect(mention.closest("div")?.className).toContain("[&_.mention]:bg-violet-50");
  });

  it("spaces paragraphs, headings and lists the way a post does: the `prose` hook globals.css styles", async () => {
    Object.assign(event, {
      description: "## Program\n\n- Velkomst",
      descriptionHtml: "<h2>Program</h2>\n<ul>\n<li>Velkomst</li>\n</ul>",
    });
    await renderPage();

    const heading = await screen.findByText("Program", { selector: "h2" });
    // Without it Tailwind's preflight leaves the h2 body-sized and the list bulletless (OSO-1226).
    expect(heading.closest(".prose")).not.toBeNull();
  });

  it("links a place saved as a bare host to that site, not to a path on Theta", async () => {
    Object.assign(event, { location: "Albumklubben", locationUrl: "albumklubben.dk" });
    await renderPage();

    const link = (await screen.findByText("Albumklubben")).closest("a");
    expect(link?.getAttribute("href")).toBe("https://albumklubben.dk/");
  });

  it("shows the pin as a map with the address and a route link", async () => {
    Object.assign(event, { location: "Albumklubben", locationUrl: null, point: { lat: 56.1527, lng: 10.2039 }, address: "Thoravej 29" });
    await renderPage();

    expect(await screen.findByTestId("map")).toBeDefined();
    // The address sits right under the place, the map after the info rows.
    const address = screen.getByText("Thoravej 29");
    expect(address.previousElementSibling?.textContent).toContain("Albumklubben");
    expect(address.compareDocumentPosition(screen.getByTestId("map")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("link", { name: "Vis rute" }).getAttribute("href")).toBe(
      "https://www.openstreetmap.org/directions?to=56.1527,10.2039",
    );
  });

  it("shows no map without a pin", async () => {
    Object.assign(event, { point: null, address: null, location: "Torvet" });
    await renderPage();

    await screen.findByText("Torvet");
    expect(screen.queryByTestId("map")).toBeNull();
    expect(screen.queryByRole("link", { name: "Vis rute" })).toBeNull();
  });

  it("falls back to plain text for an event saved before descriptions were rendered", async () => {
    Object.assign(event, { description: "Ren tekst", descriptionHtml: null });
    await renderPage();

    expect(await screen.findByText("Ren tekst")).toBeDefined();
  });
});

describe("EventDetailClient — the FAQ (OSO-1227)", () => {
  afterEach(() => {
    Object.assign(event, { faq: [] });
  });
  async function renderPage() {
    const params = Promise.resolve({ id: "8" });
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <EventDetailClient params={params} />
        </Suspense>,
      );
    });
  }

  it("is not there at all without questions", async () => {
    await renderPage();
    expect(screen.queryByRole("heading", { name: "Spørgsmål og svar" })).toBeNull();
  });

  it("folds each answer out of its question, a button that says whether it is open", async () => {
    Object.assign(event, {
      faq: [
        { question: "Skal jeg have mad med?", answer: "**Nej**", answerHtml: "<p><strong>Nej</strong></p>", answerBlocks: [] },
      ],
    });
    await renderPage();

    expect(await screen.findByRole("heading", { name: "Spørgsmål og svar" })).toBeDefined();
    const question = screen.getByRole("button", { name: "Skal jeg have mad med?" });
    expect(question.getAttribute("aria-expanded")).toBe("false");
    // Folded away means not rendered: out of the tab order and the reading order.
    expect(screen.queryByText("Nej")).toBeNull();

    fireEvent.click(question);
    expect(question.getAttribute("aria-expanded")).toBe("true");
    const answer = screen.getByText("Nej", { selector: "strong" });
    expect(answer.closest(`#${CSS.escape(question.getAttribute("aria-controls")!)}`)).not.toBeNull();

    fireEvent.click(question);
    expect(screen.queryByText("Nej")).toBeNull();
  });
});

/**
 * IN THE APP THE DISCUSSION IS A SCREEN OF ITS OWN — but only in an app that
 * says it has that screen (`event-discussion`). Every other reader, including
 * an app build from before the screen existed, keeps the inline discussion.
 */
describe("EventDetailClient — the discussion row", () => {
  afterEach(() => {
    document.documentElement.removeAttribute("data-native-caps");
    delete (window as unknown as { ReactNativeWebView?: unknown }).ReactNativeWebView;
  });

  async function renderPage() {
    const params = Promise.resolve({ id: "8" });
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <EventDetailClient params={params} />
        </Suspense>,
      );
    });
  }

  it("keeps the inline discussion in a browser, and in an app without the capability", async () => {
    (window as unknown as { ReactNativeWebView: unknown }).ReactNativeWebView = { postMessage: vi.fn() };
    document.documentElement.dataset.nativeCaps = "composer";
    await renderPage();

    expect(screen.getByTestId("inline-discussion")).toBeDefined();
    expect(screen.queryByRole("link", { name: /Diskussion/ })).toBeNull();
  });

  it("shows one row linking to the discussion page when the app has the screen", async () => {
    (window as unknown as { ReactNativeWebView: unknown }).ReactNativeWebView = { postMessage: vi.fn() };
    document.documentElement.dataset.nativeCaps = "composer event-discussion";
    await renderPage();

    const row = screen.getByRole("link", { name: /Diskussion · 0 opslag/ });
    expect(row.getAttribute("href")).toBe("/begivenheder/8/diskussion");
    expect(screen.queryByTestId("inline-discussion")).toBeNull();
  });
});

describe("EventDetailClient — editing in place", () => {
  async function renderPage() {
    const params = Promise.resolve({ id: "8" });
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <EventDetailClient params={params} />
        </Suspense>,
      );
    });
  }
  const can = event.can;
  beforeEach(() => {
    Object.assign(event, { description: null, descriptionHtml: null });
  });
  afterEach(() => {
    Object.assign(event, { can, description: null, descriptionHtml: null });
    search = "";
  });

  it("offers no edit buttons, cover button or empty Detaljer to a reader who may not edit", async () => {
    await renderPage();
    expect(screen.queryByRole("button", { name: "Redigér begivenhed" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Redigér beskrivelse" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Redigér grupper" })).toBeNull();
    expect(screen.queryByTestId("composer-cover")).toBeNull();
    expect(screen.queryByText("Beskrivelse")).toBeNull();
  });

  it("gives an editor Skift coverbillede, and an edit button on the card, Detaljer and Grupper — no Redigér dialog", async () => {
    Object.assign(event, { can: { ...can, edit: true, manageEditors: true } });
    await renderPage();
    expect(screen.getByTestId("composer-cover")).toBeDefined();
    expect(screen.getByRole("button", { name: "Redigér begivenhed" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Redigér beskrivelse" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Redigér grupper" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Redigér" })).toBeNull();
    // An empty description says what it asks for, to the one who can fill it in.
    expect(screen.getByText("Fortæl mere om begivenheden...")).toBeDefined();
  });

  // OSO-1228: the server takes `groupIds` only from who may manage the editors.
  it("gives a co-editor no Grupper edit button, and no groups form from `?rediger=groups`", async () => {
    Object.assign(event, { can: { ...can, edit: true, manageEditors: false } });
    search = "rediger=groups";
    await renderPage();
    expect(screen.queryByRole("button", { name: "Redigér grupper" })).toBeNull();
    expect(screen.queryByTestId("composer-groups")).toBeNull();
    // Nothing is being edited, so the parts they may edit keep their buttons.
    expect(screen.getByRole("button", { name: "Redigér begivenhed" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Redigér beskrivelse" })).toBeDefined();
  });

  it("edits one part at a time, in its place, and hides the other edit buttons meanwhile", async () => {
    Object.assign(event, { can: { ...can, edit: true, manageEditors: true } });
    await renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Redigér grupper" }));
    expect(screen.getByTestId("composer-groups")).toBeDefined();
    expect(screen.queryByTestId("composer-info")).toBeNull();
    expect(screen.queryByRole("button", { name: "Redigér begivenhed" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Redigér beskrivelse" })).toBeNull();
  });

  it("puts Slet with the card's edits", async () => {
    Object.assign(event, { can: { ...can, edit: true, delete: true } });
    await renderPage();
    expect(screen.queryByRole("button", { name: "Slet" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Redigér begivenhed" }));
    expect(screen.getByTestId("composer-info")).toBeDefined();
    expect(screen.getByRole("button", { name: "Slet" })).toBeDefined();
  });

  it("keeps Slet in the card for someone who may delete but not edit", async () => {
    Object.assign(event, { can: { ...can, delete: true } });
    await renderPage();
    expect(screen.getByRole("button", { name: "Slet" })).toBeDefined();
  });

  it("asks in a dialog before deleting, and the dialog can be closed", async () => {
    Object.assign(event, { can: { ...can, delete: true } });
    deleteMutate.mockClear();
    await renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Slet" }));
    // A second click on the same spot only opens the dialog again: no delete.
    expect(deleteMutate).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Slet begivenhed?")).toBeDefined();
    fireEvent.click(within(dialog).getByRole("button", { name: "Slet" }));
    expect(deleteMutate).toHaveBeenCalledWith(8, expect.anything());
  });

  it("says how a series repeats, and asks Kun denne / Alle kommende before cancelling a date of it (OSO-1283)", async () => {
    Object.assign(event, {
      can: { ...can, delete: true },
      series: { id: 8, repeat: "weekly", lastStartsAt: "2031-06-30T15:00:00.000Z", laterCount: 3 },
    });
    deleteMutate.mockClear();
    try {
      await renderPage();
      expect(screen.getByText("Gentages hver uge til 30. juni 2031")).toBeDefined();
      fireEvent.click(screen.getByRole("button", { name: "Slet" }));
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Alle kommende" }));
      expect(deleteMutate).toHaveBeenCalledWith({ id: 8, scope: "following" }, expect.anything());
    } finally {
      Object.assign(event, { series: null });
    }
  });

  it("shows who is going beside the counts, linked to their profiles", async () => {
    Object.assign(event, {
      goingAvatars: [{ id: 41, name: "Aviaaja", avatar: { medium: null } }],
    });
    await renderPage();
    expect(screen.getByRole("link", { name: "Aviaaja" }).getAttribute("href")).toBe("/profil/41");
    Object.assign(event, { goingAvatars: [] });
  });

  it("opens on the part `?rediger=` names", async () => {
    Object.assign(event, { can: { ...can, edit: true } });
    search = "rediger=details";
    await renderPage();
    expect(screen.getByTestId("composer-details")).toBeDefined();
  });
});

/**
 * OSO-785 — a PUBLIC event's page for somebody who is not a member. With open
 * sign-up they answer it like a member, ticked by default to join (or ask to
 * join) the sign-up group too; who is coming stays members' and attendees'.
 */
describe("EventDetailClient — a public event with open sign-up", () => {
  async function renderPage() {
    const params = Promise.resolve({ id: "8" });
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <EventDetailClient params={params} />
        </Suspense>,
      );
    });
  }
  const can = event.can;
  beforeEach(() => {
    me.current = { id: 5, name: "Fremmed" };
    Object.assign(event, {
      isPublic: true,
      openSignup: true,
      signupGroup: { id: 20, slug: "20", name: "Beta", joinsAsRequest: true, viewerStatus: null, offerJoin: true },
      can: { ...can, rsvp: true, rsvpGoing: true, readDiscussion: false },
    });
  });
  afterEach(() => {
    me.current = null;
    Object.assign(event, { isPublic: false, openSignup: false, signupGroup: null, myRsvp: null, can });
  });

  it("offers the answer with a ticked box to ask to join the sign-up group", async () => {
    await renderPage();
    const box = screen.getByRole("checkbox", { name: "Anmod også om at blive medlem af Beta" });
    expect(box).toHaveProperty("checked", true);
    expect(screen.getByTestId("rsvp").dataset.join).toBe("true");

    fireEvent.click(box);
    expect(screen.getByTestId("rsvp").dataset.join).toBe("false");
  });

  it("offers no box where the server offers no join (a row there, or a member of a co-host)", async () => {
    Object.assign(event, {
      signupGroup: { id: 20, slug: "20", name: "Beta", joinsAsRequest: true, viewerStatus: "pending", offerJoin: false },
    });
    await renderPage();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByTestId("rsvp").dataset.join).toBe("false");
  });

  it("sends no join when an existing answer is changed", async () => {
    Object.assign(event, { myRsvp: "interested" });
    await renderPage();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByTestId("rsvp").dataset.join).toBe("false");
  });

  it("says who may see who is coming instead of asking for the sheet", async () => {
    await renderPage();
    expect(
      screen.getByText("Kun gruppens medlemmer og dem, der deltager, kan se, hvem der kommer."),
    ).toBeDefined();
  });
});

/**
 * OSO-785 (PR B) — the same page, signed out: open sign-up takes a name and an
 * address instead of sending the reader to log in, and once the mail's button
 * is pressed the page says how it went.
 */
describe("EventDetailClient — signing up without an account", () => {
  async function renderPage() {
    const params = Promise.resolve({ id: "8" });
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <EventDetailClient params={params} />
        </Suspense>,
      );
    });
  }
  beforeEach(() => {
    Object.assign(event, {
      isPublic: true,
      openSignup: true,
      signupGroup: { id: 20, slug: "20", name: "Beta", joinsAsRequest: false, viewerStatus: null, offerJoin: false },
    });
  });
  afterEach(() => {
    search = "";
    Object.assign(event, { isPublic: false, openSignup: false, signupGroup: null, capacity: null });
  });

  it("shows the form, ticked to join the sign-up group, in place of logging in", async () => {
    await renderPage();
    expect(screen.queryByText("Log ind for at tilmelde dig")).toBeNull();
    const form = screen.getByRole("region", { name: "Tilmeld dig" });
    expect(within(form).getByRole("checkbox", { name: "Bliv også medlem af Beta" })).toHaveProperty("checked", true);
    expect(within(form).getByRole("link", { name: "Log ind" }).getAttribute("href")).toBe(
      `/login/log-ind?redirect=${encodeURIComponent("/begivenheder/8")}`,
    );
  });

  /**
   * OSO-1577: signed in, but read-only until verified. Where anybody may sign
   * up they do so as a guest, exactly as a visitor without an account can.
   */
  it("gives a signed-in, unverified person the guest form, and says why", async () => {
    const before = me.current;
    me.current = { id: 5, name: "Ada" } as typeof me.current;
    rule.current = { isVerified: false, method: null, requiredFrom: "2027-01-15", enforced: true };
    const can = event.can;
    try {
      Object.assign(event, {
        isPubliclyVisible: true,
        // What the signed-in page would offer them: the answer button and its own "Bliv også medlem".
        can: { ...can, rsvp: true, rsvpGoing: true },
        signupGroup: { id: 20, slug: "20", name: "Beta", joinsAsRequest: false, viewerStatus: null, offerJoin: true },
      });
      await renderPage();
      expect(screen.getByText("Du er ikke verificeret endnu, så du tilmelder dig som gæst.")).toBeTruthy();
      const form = screen.getByRole("region", { name: "Tilmeld dig" });
      // They are signed in: nobody asks whether they have a user.
      expect(within(form).queryByRole("link", { name: "Log ind" })).toBeNull();
      expect(screen.queryByText("Log ind for at tilmelde dig")).toBeNull();
      // As themselves: the address is the account's and cannot be changed, so
      // the mail's link cannot sign this browser into somebody else's account.
      const email = within(form).getByLabelText("E-mail") as HTMLInputElement;
      expect(email.value).toBe("ada@example.dk");
      expect(email.readOnly).toBe(true);
      expect((within(form).getByLabelText("Fornavn(e)") as HTMLInputElement).value).toBe("Ada");
      // One "Bliv også medlem af Beta", the form's own: not the signed-in one beside it.
      expect(screen.getAllByRole("checkbox", { name: "Bliv også medlem af Beta" })).toHaveLength(1);
    } finally {
      Object.assign(event, { can });
      me.current = before;
      rule.current = undefined;
    }
  });

  // The guest route answers 404 for an event a visitor could not see.
  it("keeps the signed-in way for a read-only person on an event that is not publicly visible", async () => {
    const before = me.current;
    me.current = { id: 5, name: "Ada" } as typeof me.current;
    rule.current = { isVerified: false, method: null, requiredFrom: "2027-01-15", enforced: true };
    try {
      Object.assign(event, { isPubliclyVisible: false });
      await renderPage();
      expect(screen.queryByText("Du er ikke verificeret endnu, så du tilmelder dig som gæst.")).toBeNull();
      expect(screen.queryByRole("region", { name: "Tilmeld dig" })).toBeNull();
    } finally {
      me.current = before;
      rule.current = undefined;
    }
  });

  it("shares the sign-up page with \"Del\" until the event is over (OSO-1082)", async () => {
    Object.assign(event, { startsAt: new Date(Date.now() + 86_400_000).toISOString() });
    try {
      await renderPage();
      expect(sharedPaths()).toEqual(["/begivenheder/8/tilmeld", "/begivenheder/8/tilmeld"]);
    } finally {
      Object.assign(event, { startsAt: "2026-09-11T15:00:00.000Z" });
    }
  });

  it("shares the event page once the event is over", async () => {
    await renderPage();
    expect(sharedPaths()).toEqual(["/begivenheder/8", "/begivenheder/8"]);
  });

  it("offers no form on a full event", async () => {
    Object.assign(event, { capacity: 3 });
    await renderPage();
    expect(screen.getByText("Begivenheden er fuld")).toBeDefined();
    expect(screen.queryByRole("heading", { name: "Tilmeld dig" })).toBeNull();
    // Somebody with an account may still hold a seat to change: log in.
    expect(screen.getByRole("link", { name: "Log ind for at tilmelde dig" }).getAttribute("href")).toBe(
      `/login/log-ind?redirect=${encodeURIComponent("/begivenheder/8")}`,
    );
  });

  it("welcomes a new account the confirmation landed here", async () => {
    search = "tilmelding=going&velkommen=1";
    await renderPage();
    expect(screen.getByText("Du er tilmeldt. Velkommen til Theta!")).toBeDefined();
    expect(screen.getByRole("link", { name: "Kom godt i gang" }).getAttribute("href")).toBe("/velkommen");
    expect(screen.getByText("Hent appen")).toBeDefined();
  });

  it("tells an existing account it was put down as interested when the event filled up", async () => {
    search = "tilmelding=interested";
    await renderPage();
    expect(screen.getByText("Begivenheden blev fuld, så du er skrevet op som interesseret")).toBeDefined();
    expect(screen.queryByText("Hent appen")).toBeNull();
  });

  it("says sign-up closed, in the form's place, when it closed while the form was open", async () => {
    signupMutate.mockImplementationOnce((_body: unknown, options: { onError?: (err: unknown) => void }) =>
      options.onError?.(new ThetaError({ code: "notFound", message: "Findes ikke", status: 404 })),
    );
    await renderPage();
    const form = screen.getByRole("region", { name: "Tilmeld dig" });
    fireEvent.change(within(form).getByRole("textbox", { name: "Fornavn(e)" }), { target: { value: "Ada" } });
    fireEvent.change(within(form).getByRole("textbox", { name: "Efternavn(e)" }), { target: { value: "Lund" } });
    fireEvent.change(within(form).getByRole("textbox", { name: "E-mail" }), { target: { value: "ada@example.dk" } });
    fireEvent.click(within(form).getByLabelText("Jeg er fyldt 18 år"));
    fireEvent.click(within(form).getByRole("button", { name: "Tilmeld" }));

    expect(screen.getByRole("status").textContent).toBe("Der er lukket for tilmelding.");
    expect(screen.queryByRole("region", { name: "Tilmeld dig" })).toBeNull();
  });
});
