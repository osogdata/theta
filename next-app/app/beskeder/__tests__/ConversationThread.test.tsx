import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { Conversation, Message, UserSummary } from "@/lib/api/messages";
import { ThetaError } from "@theta/api-client";

// The thread's SCROLL BOOKKEEPING is what's under test here — the bottom pin,
// the prepend anchor and the interaction between the two. The message store
// itself moved into `useConversationThread`, which owns the anchored tiling
// and is tested against `getMessages` directly in
// lib/hooks/__tests__/useConversationThread.test.tsx; this file stubs it, so
// the hook hands back whatever the test set and `loadOlder` prepends the page
// the test queued, exactly as the real one does before it resolves.
const { loadOlderMock, markReadMock, joinMock, leaveMock, joinState, stub } = vi.hoisted(() => ({
  loadOlderMock: vi.fn(),
  markReadMock: vi.fn(),
  joinMock: vi.fn(),
  leaveMock: vi.fn(),
  joinState: { isPending: false, error: null as unknown },
  stub: {
    conversation: null as Conversation | null,
    error: null as unknown,
    messages: [] as Message[],
    frontCursor: null as string | null,
    isLoading: false,
  },
}));

vi.mock("@/lib/hooks/useConversation", () => ({
  useConversation: () => ({ data: stub.conversation, error: null }),
  useConversationThread: () => ({
    messages: stub.messages,
    frontCursor: stub.frontCursor,
    error: stub.error,
    isLoading: stub.isLoading,
    loadOlder: loadOlderMock,
    patchReactions: vi.fn(),
  }),
  useSendMessage: () => ({ mutateAsync: vi.fn() }),
  useMarkConversationRead: () => ({ mutate: markReadMock }),
  useReactToMessage: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteMessage: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
  useEditMessage: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
  // RequestActions, behind the gate.
  useAcceptRequest: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeclineRequest: () => ({ mutateAsync: vi.fn(), isPending: false }),
  // A group chat's preview: "Deltag i chatten" (JoinGroupChatBar).
  useJoinGroupChat: () => ({
    mutate: joinMock,
    isPending: joinState.isPending,
    isError: joinState.error != null,
    error: joinState.error,
  }),
  // "Forlad chatten" beside the ⋯ (LeaveGroupChatButton), drawn in the header.
  useLeaveGroupChat: () => ({ leave: leaveMock, isPending: false }),
}));

const desktop = vi.hoisted(() => ({ is: false }));
const COMPOSER = "Skriv en besked";
vi.mock("@/lib/hooks/useIsDesktop", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useIsDesktop: () => desktop.is,
}));

import { ConversationThread, isNewsFor } from "../ConversationThread";
import { LeaveGroupChatButton } from "../LeaveGroupChatButton";

// A chat's "Anmeld" and "Om samtalen" go to their pages on a phone through
// the router (OSO-1532); here there is no app router to ask.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), forward: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
}));

// --- Fake layout -----------------------------------------------------------
//
// jsdom lays nothing out, so every box is 0×0 and scrollTop never moves. Give
// the scroll container (the one element with `overflow-y-auto`) a height
// derived from what it actually renders — ROW_HEIGHT per direct child of the
// content div — so prepending an older page really does make it taller, and a
// clamped scrollTop, so "scroll to the bottom" lands where a browser would.

const ROW_HEIGHT = 300;
/** Tuned per test: the thread barely scrolls when this is just under content. */
let viewportHeight = 400;
/** Late-measuring content (an image, an embed) that grew the rows themselves. */
let extraContentHeight = 0;
const scrollTops = new WeakMap<Element, number>();

function isScroller(el: HTMLElement) {
  return el.classList.contains("overflow-y-auto");
}

function contentHeight(el: HTMLElement) {
  const content = el.firstElementChild;
  return (content?.children.length ?? 0) * ROW_HEIGHT + extraContentHeight;
}

const prototypeProps = ["clientHeight", "scrollHeight", "scrollTop"] as const;
const originalDescriptors = new Map<string, PropertyDescriptor | undefined>();

beforeAll(() => {
  for (const prop of prototypeProps) {
    originalDescriptors.set(
      prop,
      Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop)
    );
  }

  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return isScroller(this) ? viewportHeight : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get(this: HTMLElement) {
      // Never below the viewport, exactly as a real scrollHeight behaves.
      return isScroller(this)
        ? Math.max(viewportHeight, contentHeight(this))
        : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "scrollTop", {
    configurable: true,
    get(this: HTMLElement) {
      return scrollTops.get(this) ?? 0;
    },
    set(this: HTMLElement, value: number) {
      const max = Math.max(0, this.scrollHeight - this.clientHeight);
      scrollTops.set(this, Math.min(Math.max(0, value), max));
    },
  });
});

afterAll(() => {
  for (const prop of prototypeProps) {
    const original = originalDescriptors.get(prop);
    if (original) Object.defineProperty(HTMLElement.prototype, prop, original);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[prop];
  }
});

// --- Fake ResizeObserver ---------------------------------------------------
//
// vitest.setup.ts installs an inert stub so nothing throws; this one captures
// the callback, because the whole point of OSO-384 is what happens when the
// thread's content changes size after the initial paint (images, embeds and
// link cards all measure late). jsdom never fires it on its own.

let resizeCallbacks: ResizeObserverCallback[] = [];
let resizeObserved: Element[] = [];

class CapturingResizeObserver {
  constructor(private callback: ResizeObserverCallback) {
    resizeCallbacks.push(callback);
  }
  observe(el: Element) {
    resizeObserved.push(el);
  }
  unobserve() {}
  disconnect() {
    resizeCallbacks = resizeCallbacks.filter((cb) => cb !== this.callback);
  }
}

let originalResizeObserver: typeof globalThis.ResizeObserver;

beforeAll(() => {
  originalResizeObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver =
    CapturingResizeObserver as unknown as typeof globalThis.ResizeObserver;
});

afterAll(() => {
  globalThis.ResizeObserver = originalResizeObserver;
});

/** What the browser does once the thread's content has changed size. */
function fireContentResize() {
  act(() => {
    for (const callback of [...resizeCallbacks]) {
      callback([], {} as ResizeObserver);
    }
  });
}

// --- Fixtures --------------------------------------------------------------

function makeUser(id: number, name: string): UserSummary {
  return {
    id: id as UserSummary["id"],
    name,
    avatar: { small: "/a/s.png", medium: "/a/m.png", large: "/a/l.png" },
    isBot: false,
    nameVerified: false,
  };
}

function makeMessage(id: number): Message {
  return {
    id: id as Message["id"],
    conversationId: 1 as Message["conversationId"],
    kind: "regular",
    post: null,
    actionCode: null,
    actionText: null,
    sharedBy: null,
    importedAuthorName: null,
    call: null,
    author: makeUser(7, "Niels"),
    bodyHtml: `<p>Besked ${id}</p>`,
    bodyMarkdown: null,
    bodyFormat: 1,
    bodyBlocks: null,
    createdAt: "2026-01-01T10:00:00Z",
    // Delivered. A `null` here is a message still waiting on its video, which
    // only its sender can read (OSO-490) — a case slice 4 renders.
    publishedAt: "2026-01-01T10:00:00Z",
    updatedAt: "2026-01-01T10:00:00Z",
    editedAt: null,
    replyToMessageId: null,
    replyTo: null,
    reactions: [],
    attachments: [],
    isMine: false,
    can: { react: true, quote: true, delete: false, edit: false },
  };
}

/** What the thread hook is holding: messages ascending, plus the front cursor. */
function held(ids: number[], frontCursor: string | null) {
  stub.messages = ids.map(makeMessage);
  stub.frontCursor = frontCursor;
}

/**
 * What `useConversationThread.loadOlder` does: prepend the page, THEN resolve.
 * The ordering is the point — the real one writes the store before its promise
 * settles, so the component's `prependTick` bump lands in the same commit as
 * the taller thread it has to anchor against.
 */
function queueOlderPage(ids: number[], frontCursor: string | null) {
  loadOlderMock.mockImplementation(async () => {
    held([...ids, ...stub.messages.map((m) => m.id)], frontCursor);
  });
}

function makeConversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: 1 as Conversation["id"],
    name: null,
    avatar: { small: "/c.png", medium: "/c.png", large: "/c.png" },
    isGroup: false,
    isSelfConversation: false,
    group: null,
    createdBy: null,
    addedBy: null,
    participants: [{ user: makeUser(7, "Niels"), isSelf: false }],
    participantCount: 2,
    formerParticipants: [],
    deletedParticipantCount: 0,
    lastMessageAt: "2026-01-01T10:00:00Z",
    lastMessage: null,
    sharedGroups: [],
    senderContext: null,
    state: "accepted",
    isRequest: false,
    muted: false,
    postCardPush: null,
    activeCall: null,
    unreadCount: 0,
    hasUnseenActivity: false,
    lastReadMessageId: null,
    preview: false,
    can: {
      reply: true,
      accept: true,
      decline: true,
      leave: true,
      mute: true,
      markRead: true,
      markUnread: true,
      addParticipants: false,
      startGroup: false,
      inviteLink: false,
      removeParticipants: false,
      call: false,
      rename: false,
      report: true,
      join: false,
    },
    ...overrides,
  };
}

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function renderThread() {
  const view = render(<ConversationThread conversationId={1} />, { wrapper });
  const scroller = view.container.querySelector<HTMLDivElement>(".overflow-y-auto");
  if (!scroller) throw new Error("thread rendered without a scroll container");
  return { ...view, scroller };
}

/** The furthest down the thread can be scrolled right now. */
function maxScroll(el: HTMLElement) {
  return el.scrollHeight - el.clientHeight;
}

beforeEach(() => {
  resizeCallbacks = [];
  resizeObserved = [];
  loadOlderMock.mockReset();
  loadOlderMock.mockResolvedValue(undefined);
  markReadMock.mockReset();
  joinMock.mockReset();
  joinState.isPending = false;
  joinState.error = null;
  viewportHeight = 400;
  extraContentHeight = 0;
  stub.conversation = makeConversation();
  stub.error = null;
  stub.messages = [];
  stub.frontCursor = null;
  stub.isLoading = false;
});

describe("ConversationThread scrolling", () => {
  it("opens scrolled to the bottom", () => {
    held([1, 2, 3, 4], null);

    const { scroller } = renderThread();

    expect(scroller.scrollTop).toBe(maxScroll(scroller));
    expect(scroller.scrollTop).toBeGreaterThan(0);
  });

  it("stays at the bottom when the content measures taller after the paint", () => {
    // OSO-384: an image or embed in the newest message finishes loading and
    // grows the thread out from under the scrollTop that already fired.
    held([1, 2, 3, 4], null);
    const { scroller } = renderThread();
    const beforeGrowth = scroller.scrollTop;

    // No new message is involved — the same messages simply got taller — so
    // only the ResizeObserver can catch this.
    extraContentHeight = 600;
    fireContentResize();

    expect(scroller.scrollTop).toBeGreaterThan(beforeGrowth);
    expect(scroller.scrollTop).toBe(maxScroll(scroller));
  });

  it("stays at the bottom when the room for it shrinks: the composer grew under it", () => {
    held([1, 2, 3, 4], null);
    const { scroller } = renderThread();
    // The scroller itself is watched, not only what it holds.
    expect(resizeObserved).toContain(scroller);
    viewportHeight = 300;
    fireContentResize();
    expect(scroller.scrollTop).toBe(maxScroll(scroller));
  });

  it("does not pull a short window to the bottom when a message a screen up grows", () => {
    // A phone on its side shows ~100px of thread: 90px up is a screen away.
    viewportHeight = 100;
    held([1, 2, 3, 4], null);
    const { scroller } = renderThread();
    scroller.scrollTop = maxScroll(scroller) - 90;
    fireEvent.scroll(scroller);
    const reading = scroller.scrollTop;

    extraContentHeight = 40; // a reaction's pill row
    fireContentResize();

    expect(scroller.scrollTop).toBe(reading);
  });

  it("keeps the restored position when older messages are prepended", async () => {
    // The trap: a thread that barely scrolls is within 100px of its bottom at
    // EVERY position, including the top, so the "am I at the bottom?" test the
    // scroll handler records reads true while the reader sits at the top. If
    // the bottom-pinning observer trusts that after a prepend, it drags the
    // view off the message the anchor just restored.
    held([4, 5], "older-than-4");
    viewportHeight = 850; // content is 3 rows = 900px: 50px of scroll
    const { scroller } = renderThread();

    scroller.scrollTop = 0;
    fireEvent.scroll(scroller);
    const heightBefore = scroller.scrollHeight;

    queueOlderPage([1, 2, 3], null);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Hent ældre beskeder" }));
    });

    await waitFor(() => expect(screen.getByText("Besked 1")).toBeInTheDocument());

    expect(loadOlderMock).toHaveBeenCalledTimes(1);

    // The anchor put the reader back on the message they were reading: the
    // thread grew by exactly the height of the prepended page (and lost the
    // "Hent ældre beskeder" row, which the server said was the last page).
    const restored = scroller.scrollHeight - heightBefore + 0;
    expect(scroller.scrollTop).toBe(restored);
    expect(scroller.scrollTop).toBeLessThan(maxScroll(scroller));

    // The growth reaches the observer too — after the layout effect that
    // restored the position, and again whenever an image inside the older page
    // finishes loading. Neither may pull the thread down.
    fireContentResize();
    expect(scroller.scrollTop).toBe(restored);

    fireContentResize();
    expect(scroller.scrollTop).toBe(restored);
  });
});

describe("ConversationThread scrolling to the top", () => {
  // jsdom has no IntersectionObserver: this one hands the test its callback.
  let seen: IntersectionObserverCallback | null = null;
  beforeEach(() => {
    seen = null;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(cb: IntersectionObserverCallback) {
          seen = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  const reachTop = () =>
    act(async () => {
      seen?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    });

  it("loads the next page when the reader scrolls up to it — not while the thread is pinned to the bottom", async () => {
    held([3, 4, 5, 6, 7, 8, 9, 10], "older-than-3");
    const { scroller } = renderThread();

    // Opened at the bottom: the top row entering a fresh layout loads nothing.
    await reachTop();
    expect(loadOlderMock).not.toHaveBeenCalled();

    scroller.scrollTop = 0;
    fireEvent.scroll(scroller);
    queueOlderPage([1, 2], null);
    await reachTop();
    await waitFor(() => expect(screen.getByText("Besked 1")).toBeInTheDocument());
    expect(loadOlderMock).toHaveBeenCalledTimes(1);
  });
});

describe("ConversationThread history gate", () => {
  it("offers 'Hent ældre beskeder' exactly while the hook holds a front cursor", async () => {
    // The button is the ONLY thing that decides whether older history is
    // reachable, and `frontCursor` is the server's own answer to "is there a
    // page before what you hold" — never a guess from the page size.
    held([1, 2], null);
    const { rerender } = renderThread();
    expect(screen.queryByRole("button", { name: "Hent ældre beskeder" })).toBeNull();

    held([1, 2], "older-than-1");
    rerender(<ConversationThread conversationId={1} />);
    expect(
      screen.getByRole("button", { name: "Hent ældre beskeder" })
    ).toBeInTheDocument();
  });

  it("renders every message the hook holds, older pages included", async () => {
    held([4, 5], "older-than-4");
    renderThread();

    queueOlderPage([1, 2, 3], null);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Hent ældre beskeder" }));
    });
    await waitFor(() => expect(screen.getByText("Besked 1")).toBeInTheDocument());

    for (const id of [1, 2, 3, 4, 5]) {
      expect(screen.getByText(`Besked ${id}`)).toBeInTheDocument();
    }
    // The server said that was the last page, so the button retires.
    expect(screen.queryByRole("button", { name: "Hent ældre beskeder" })).toBeNull();
  });

  it("reports a failed history fetch instead of silently doing nothing", async () => {
    held([4, 5], "older-than-4");
    renderThread();

    loadOlderMock.mockRejectedValueOnce(new Error("network"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Hent ældre beskeder" }));
    });

    expect(
      await screen.findByText("Ældre beskeder kunne ikke hentes. Prøv igen.")
    ).toBeInTheDocument();
    // Still offered: the page is still there to fetch.
    expect(
      screen.getByRole("button", { name: "Hent ældre beskeder" })
    ).toBeInTheDocument();
  });
});

describe("ConversationThread capabilities", () => {
  it("shows no composer when the server says the viewer may not reply", () => {
    // `can.reply`, not "does the conversation exist": a declined seat reads
    // fine and cannot be written to.
    stub.conversation = makeConversation({
      can: { ...makeConversation().can, reply: false },
    });
    held([1], null);

    renderThread();

    expect(screen.queryByLabelText("Send")).toBeNull();
  });

  it("stands the request gate in front of a pending conversation", () => {
    stub.conversation = makeConversation({ state: "pending", isRequest: true });
    held([1], null);

    renderThread();

    // The messages are served, but the gate is what is rendered — a
    // presentation rule, not an access rule.
    expect(screen.getByRole("button", { name: "Acceptér" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Send")).toBeNull();
  });

  // OSO-1630: anybody in a conversation may add, and the request is the adder's.
  it("names who ADDED you on the request, not who started the conversation", () => {
    stub.conversation = makeConversation({
      state: "pending",
      isRequest: true,
      isGroup: true,
      createdBy: makeUser(7, "Niels"),
      addedBy: makeUser(8, "Peter"),
    });
    held([1], null);

    renderThread();

    expect(screen.getByText("Peter")).toBeInTheDocument();
    expect(screen.queryByText("Niels")).toBeNull();
  });

  it("never names the creator in place of an adder whose account is gone", () => {
    stub.conversation = makeConversation({
      state: "pending",
      isRequest: true,
      isGroup: true,
      createdBy: makeUser(7, "Niels"),
      addedBy: null,
    });
    held([1], null);

    renderThread();

    expect(screen.getByRole("button", { name: "Acceptér" })).toBeInTheDocument();
    expect(screen.queryByText("Niels")).toBeNull();
    // Nobody to report: no button that would 422 every time.
    expect(screen.queryByRole("button", { name: "Anmeld" })).toBeNull();
  });

  // A seat the build before OSO-1630 made has no `addedBy`: in a 1:1 the
  // other person is still who sent it.
  it("names the other person of a 1:1 request that has no addedBy, and lets you report them", () => {
    stub.conversation = makeConversation({
      state: "pending",
      isRequest: true,
      createdBy: makeUser(7, "Niels"),
      addedBy: null,
    });
    held([1], null);

    renderThread();

    expect(screen.getByText("Niels")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Anmeld" })).toBeInTheDocument();
  });

  /**
   * OSO-1341: a request from somebody you share no group with carries
   * `senderContext`, and the card says who they are instead of "Ingen fælles
   * grupper": MitID, no shared groups, member since, and the event in common.
   */
  it("tells you who a stranger is on their request", () => {
    stub.conversation = makeConversation({
      state: "pending",
      isRequest: true,
      sharedGroups: [],
      senderContext: {
        mitIdVerified: true,
        thetaVerified: false,
        memberSince: "2025-08-14T10:00:00.000Z",
        event: { id: 77 as never, title: "Sommerfesten", relation: "organizer" },
      },
    });
    held([1], null);

    renderThread();

    expect(screen.getByText("MitID-verificeret")).toBeInTheDocument();
    expect(screen.getByText("I deler ingen grupper")).toBeInTheDocument();
    expect(screen.getByText("Medlem siden august 2025")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Arrangør af Sommerfesten" })).toHaveAttribute(
      "href",
      "/begivenheder/77",
    );
    expect(screen.queryByText("Ingen fælles grupper")).toBeNull();
  });

  it("says when a stranger is not MitID-verified, and that they asked to join your event", () => {
    stub.conversation = makeConversation({
      state: "pending",
      isRequest: true,
      sharedGroups: [],
      senderContext: {
        mitIdVerified: false,
        thetaVerified: false,
        memberSince: "2026-10-01T10:00:00.000Z",
        event: { id: 78 as never, title: "Generalforsamling", relation: "requester" },
      },
    });
    held([1], null);

    renderThread();

    expect(screen.getByText("Ikke MitID-verificeret")).toBeInTheDocument();
    expect(screen.getByText("Har anmodet om at deltage i Generalforsamling")).toBeInTheDocument();
  });

  it("keeps the shared-group display when there is no stranger card", () => {
    stub.conversation = makeConversation({ state: "pending", isRequest: true, senderContext: null });
    held([1], null);

    renderThread();

    expect(screen.queryByText("I deler ingen grupper")).toBeNull();
    expect(screen.queryByText(/MitID/)).toBeNull();
  });

  /**
   * OSO-505, and OSO-487 and OSO-367 before it on the neighbouring surface.
   * The gate sits in a flex ROW, so its root is floored at min-content unless
   * `min-w-0` removes the floor; without it one long unbroken word laid the
   * banner out at 2188px inside a 544px column.
   *
   * THIS PINS A CLASS, WHICH IS NOT THE BEHAVIOUR. jsdom does no layout, so
   * the overflow itself cannot be asserted here — the real check is the
   * measurement in a browser, recorded in the PR and in the comment on the
   * banner's root. What this test buys is that the class cannot be dropped
   * silently by someone editing the row for an unrelated reason, which is
   * exactly how this family of bug has come back twice.
   */
  it("keeps the gate shrinkable, so a long word cannot stretch it past its column", () => {
    stub.conversation = makeConversation({ state: "pending", isRequest: true });
    held([1], null);

    renderThread();

    const banner = screen.getByRole("button", { name: "Acceptér" }).closest("div.p-4");
    expect(banner).not.toBeNull();
    expect(banner!.className).toContain("min-w-0");
  });
});

/**
 * READING A THREAD CLEARS THE ACTIVITY SIGNAL — OSO-550
 *
 * `POST /read` is the only thing that lowers `has_unseen_activity`, and the
 * thread only sent it when the newest message id GREW. A reaction writes no
 * message, so with the thread open the pill rendered while the inbox ring and
 * the header's "Nyt i dine beskeder" stayed lit until a new message arrived or
 * the reader navigated away and back — the one case the feature exists for.
 */
describe("ConversationThread focus", () => {
  afterEach(() => {
    desktop.is = false;
  });

  it("puts the caret in the message field when opened on a computer", async () => {
    desktop.is = true;
    stub.conversation = makeConversation();
    held([1], null);
    renderThread();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox", { name: COMPOSER })));
  });

  it("does not take the caret back when the window crosses the desktop width again", async () => {
    desktop.is = true;
    stub.conversation = makeConversation();
    held([1], null);
    const outside = document.createElement("input");
    document.body.appendChild(outside);
    const view = render(<ConversationThread conversationId={1} />, { wrapper });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox", { name: COMPOSER })));

    outside.focus();
    desktop.is = false;
    view.rerender(<ConversationThread conversationId={1} />);
    desktop.is = true;
    view.rerender(<ConversationThread conversationId={1} />);
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it("leaves it alone on a phone, and in the chat dock", () => {
    stub.conversation = makeConversation();
    held([1], null);
    const { unmount } = renderThread();
    expect(document.activeElement).not.toBe(screen.getByRole("textbox", { name: COMPOSER }));
    unmount();

    desktop.is = true;
    render(<ConversationThread conversationId={1} compact />, { wrapper });
    expect(document.activeElement).not.toBe(screen.getByRole("textbox", { name: COMPOSER }));
  });

  // OSO-1563: shown in place under Ny besked's "Til:" field, the caret stays there.
  it("leaves it alone when told to, on a computer too", async () => {
    desktop.is = true;
    stub.conversation = makeConversation();
    held([1], null);
    const to = document.createElement("input");
    document.body.appendChild(to);
    to.focus();
    render(<ConversationThread conversationId={1} autoFocus={false} />, { wrapper });
    await screen.findByRole("textbox", { name: COMPOSER });
    expect(document.activeElement).toBe(to);
    to.remove();
  });
});

describe("ConversationThread mark-read", () => {
  const reacted = (ids: number[], mineWithReactions: number) => {
    stub.messages = ids.map((id) => {
      const message = makeMessage(id);
      return id === mineWithReactions
        ? {
            ...message,
            isMine: true,
            reactions: [{ emoji: "👀", count: 1, mine: false, url: null }],
          }
        : message;
    });
  };

  it("reads the thread again when somebody reacts to a message of mine", async () => {
    held([1, 2], null);
    stub.messages = stub.messages.map((m) =>
      m.id === 2 ? { ...m, isMine: true } : m,
    );
    const { rerender } = renderThread();
    expect(markReadMock).toHaveBeenCalledTimes(1);

    // The 1 Hz poll brings the reaction in. Nothing else about the thread has
    // moved: same messages, same newest id.
    reacted([1, 2], 2);
    await act(async () => {
      rerender(<ConversationThread conversationId={1} />);
    });

    expect(markReadMock).toHaveBeenCalledTimes(2);
    expect(markReadMock).toHaveBeenLastCalledWith(2);
  });

  it("does not read again for a reaction on somebody else's message", async () => {
    held([1, 2], null);
    const { rerender } = renderThread();
    expect(markReadMock).toHaveBeenCalledTimes(1);

    // Message 2 is NOT mine, so no signal was raised for this viewer and there
    // is nothing to clear.
    reacted([1, 2], -1);
    stub.messages = stub.messages.map((m) =>
      m.id === 2
        ? { ...m, reactions: [{ emoji: "👀", count: 1, mine: false, url: null }] }
        : m,
    );
    await act(async () => {
      rerender(<ConversationThread conversationId={1} />);
    });

    expect(markReadMock).toHaveBeenCalledTimes(1);
  });

  it("does not read again when a reaction is withdrawn", async () => {
    reacted([1, 2], 2);
    const { rerender } = renderThread();
    expect(markReadMock).toHaveBeenCalledTimes(1);

    held([1, 2], null);
    stub.messages = stub.messages.map((m) =>
      m.id === 2 ? { ...m, isMine: true } : m,
    );
    await act(async () => {
      rerender(<ConversationThread conversationId={1} />);
    });

    expect(markReadMock).toHaveBeenCalledTimes(1);
  });
});

/**
 * A GROUP CHAT'S PREVIEW (group chat opt-in): an active member who has not
 * joined reads the chat, and "Deltag i chatten" stands where the composer
 * would. Every write refuses a preview — marking read too.
 */
describe("ConversationThread — a group chat's preview", () => {
  const preview = () =>
    makeConversation({
      isGroup: true,
      group: { id: 5, slug: "5", name: "Alfa" } as Conversation["group"],
      state: "left",
      preview: true,
      can: {
        reply: false, accept: false, decline: false, leave: false, mute: false, markRead: false,
        markUnread: false, addParticipants: false, startGroup: false, inviteLink: false, removeParticipants: false, rename: false, report: false,
        call: false, join: true,
      },
    });

  it("a preview shows Deltag i chatten instead of the composer", () => {
    stub.conversation = preview();
    held([1, 2], null);
    renderThread();
    expect(screen.getByRole("button", { name: "Deltag i chatten" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: COMPOSER })).toBeNull();
    // The messages are there to read.
    expect(screen.getByText("Besked 2")).toBeInTheDocument();
  });

  it("a preview never marks read", async () => {
    stub.conversation = preview();
    held([1, 2], null);
    const { rerender } = renderThread();
    held([1, 2, 3], null);
    await act(async () => {
      rerender(<ConversationThread conversationId={1} />);
    });
    expect(markReadMock).not.toHaveBeenCalled();
  });

  it("a preview marks this browser's seen mark with the newest message it shows, for the Chat tab's dot", () => {
    localStorage.clear();
    stub.conversation = preview();
    held([1, 2], null);
    stub.messages[1] = { ...stub.messages[1], createdAt: "2026-01-01T10:05:00.000Z" };
    renderThread();
    expect(JSON.parse(localStorage.getItem("theta.groupChatSeen") ?? "[]")).toEqual([[1, "2026-01-01T10:05:00.000Z"]]);
  });

  it("a seat keeps no seen mark: its read marker is the server's", () => {
    localStorage.clear();
    stub.conversation = makeConversation({ isGroup: true, group: preview().group });
    held([1, 2], null);
    renderThread();
    expect(localStorage.getItem("theta.groupChatSeen")).toBeNull();
  });

  it("turns into the preview in place after leaving, with focus on the way back in", async () => {
    stub.conversation = makeConversation({
      isGroup: true,
      group: preview().group,
      can: { ...makeConversation().can, join: false },
    });
    held([1, 2], null);
    const { rerender } = renderThread();
    expect(screen.getByRole("textbox", { name: COMPOSER })).toBeInTheDocument();
    // What `POST /leave` answers for a group chat: the preview, put in the cache.
    stub.conversation = preview();
    await act(async () => {
      rerender(<ConversationThread conversationId={1} />);
    });
    const join = screen.getByRole("button", { name: "Deltag i chatten" });
    expect(document.activeElement).toBe(join);
    expect(screen.queryByRole("textbox", { name: COMPOSER })).toBeNull();
    expect(screen.getByText("Du har forladt chatten").closest('[role="status"]')).not.toBeNull();
  });

  it("leaves from the header's Forlad chatten: the preview in place, said, focus on the way back in", async () => {
    const seated = makeConversation({
      isGroup: true,
      group: preview().group,
      can: { ...makeConversation().can, join: false },
    });
    stub.conversation = seated;
    held([1, 2], null);
    // What the leave answers: the preview, put in the conversation's cache.
    leaveMock.mockReset().mockImplementation(async () => {
      stub.conversation = preview();
      return true;
    });
    const header = (c: Conversation) => <LeaveGroupChatButton conversation={c} />;
    const { rerender } = render(<ConversationThread conversationId={1} renderHeader={header} />, { wrapper });
    const leave = screen.getByRole("button", { name: "Forlad chatten" });
    leave.focus();
    fireEvent.click(leave);
    await act(async () => {
      rerender(<ConversationThread conversationId={1} renderHeader={header} />);
    });
    expect(leaveMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Forlad chatten" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Deltag i chatten" }));
    expect(screen.getByText("Du har forladt chatten").closest('[role="status"]')).not.toBeNull();
  });

  it("an empty preview asks for the first message", () => {
    stub.conversation = preview();
    renderThread();
    expect(screen.getByText("Ingen har skrevet endnu. Deltag og skriv den første besked.")).toBeInTheDocument();
    expect(screen.queryByText("Ingen beskeder endnu")).toBeNull();
  });

  it("a failed tick leaves the thread, and the focus in it, where they are", async () => {
    stub.conversation = preview();
    held([1, 2], null);
    const { rerender } = renderThread();
    screen.getByRole("button", { name: "Deltag i chatten" }).focus();
    stub.error = new ThetaError({ code: "internalError", message: "x", status: 500 });
    await act(async () => {
      rerender(<ConversationThread conversationId={1} />);
    });
    expect(screen.getByText("Besked 2")).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Deltag i chatten" }));
    // A 404 is an answer, and is said.
    stub.error = new ThetaError({ code: "notFound", message: "x", status: 404 });
    await act(async () => {
      rerender(<ConversationThread conversationId={1} />);
    });
    expect(screen.getByText("Samtalen findes ikke")).toBeInTheDocument();
  });

  it("a double click on Deltag i chatten joins once", () => {
    stub.conversation = preview();
    held([1], null);
    renderThread();
    const button = screen.getByRole("button", { name: "Deltag i chatten" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(joinMock).toHaveBeenCalledTimes(1);
  });

  it("a preview's reaction pills are counts, not buttons: who reacted is for the seated", () => {
    stub.conversation = preview();
    stub.messages = [{ ...makeMessage(1), reactions: [{ emoji: "👍", count: 1, mine: false, url: null }] }];
    renderThread();
    expect(screen.queryByRole("button", { name: "👍 1" })).toBeNull();
    expect(screen.getByText("👍 1")).toBeInTheDocument();
  });

  it("keeps focus on the button while the join is on its way, and ignores a second press", () => {
    stub.conversation = preview();
    held([1], null);
    joinState.isPending = true;
    renderThread();
    // Its words stay, so the bar does not re-wrap: busy is said, not written.
    const button = screen.getByRole("button", { name: "Deltag i chatten" });
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button).not.toBeDisabled();
    fireEvent.click(button);
    expect(joinMock).not.toHaveBeenCalled();
  });

  it("says a failed join, but not a refusal the verification sheet already explains (OSO-1577)", () => {
    stub.conversation = preview();
    held([1], null);
    joinState.error = new ThetaError({ code: "internalError", message: "x", status: 500 });
    const { rerender } = renderThread();
    expect(screen.getByRole("alert")).toHaveTextContent("Du kunne ikke komme med i chatten. Prøv igen.");
    joinState.error = new ThetaError({ code: "identityVerificationRequired", message: "x", status: 403 });
    rerender(<ConversationThread conversationId={1} />);
    expect(screen.queryByText("Du kunne ikke komme med i chatten. Prøv igen.")).toBeNull();
  });

  it("joins on the button, and then the composer is there", async () => {
    stub.conversation = preview();
    held([1, 2], null);
    // What the join answers: the seated view, put in the conversation's cache.
    joinMock.mockImplementation(() => {
      stub.conversation = makeConversation({
        isGroup: true,
        group: preview().group,
        can: { ...makeConversation().can, join: false },
      });
    });
    const { rerender } = renderThread();
    fireEvent.click(screen.getByRole("button", { name: "Deltag i chatten" }));
    expect(joinMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      rerender(<ConversationThread conversationId={1} />);
    });
    expect(screen.queryByRole("button", { name: "Deltag i chatten" })).toBeNull();
    expect(screen.getByRole("textbox", { name: COMPOSER })).toBeInTheDocument();
    expect(screen.getByText("Du er med i chatten").closest('[role="status"]')).not.toBeNull();
  });
});

describe("ConversationThread on its way", () => {
  it("draws the conversation's own header at once, known from the inbox, while its messages are on their way", () => {
    stub.isLoading = true;
    const header = (conversation: Conversation) => <h2>Samtale {conversation.id}</h2>;
    const { rerender } = render(<ConversationThread conversationId={1} renderHeader={header} />, { wrapper });
    expect(screen.getByText("Samtale 1")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: COMPOSER })).toBeNull();

    stub.isLoading = false;
    rerender(<ConversationThread conversationId={1} renderHeader={header} />);
    expect(screen.getByText("Samtale 1")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: COMPOSER })).toBeTruthy();
  });
});

describe("ConversationThread lightbox (OSO-1447)", () => {
  const image = (id: number): Message["attachments"][number] => ({
    id: id as Message["attachments"][number]["id"],
    uploadId: id as Message["attachments"][number]["uploadId"],
    kind: "image",
    position: 0,
    status: "ready",
    url: `https://cdn.example.com/${id}.jpg`,
    renditions: null,
    posterUrl: null,
    hlsUrl: null,
    filename: "billede.jpg",
    contentType: "image/jpeg",
    filesize: 1024,
    width: 800,
    height: 600,
    durationSeconds: null,
    waveform: null,
    unplayable: false,
    altText: null,
  });
  const withImages = (id: number, imageIds: number[]) => ({ ...makeMessage(id), attachments: imageIds.map(image) });

  it("opens over every picture in the thread, oldest first, at the one pressed, without a counter", () => {
    stub.messages = [withImages(1, [11, 12]), makeMessage(2), withImages(3, [13])];
    const { rerender } = renderThread();

    fireEvent.click(screen.getByRole("button", { name: "Vis billede" }));

    const dialog = screen.getByRole("dialog", { name: "Billedvisning" });
    expect(dialog.querySelector("img[src='https://cdn.example.com/13.jpg']")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Vis billede 3 af 3" })).toHaveAttribute("aria-current", "true");
    expect(screen.queryByText("3 / 3")).toBeNull();
    // The sidebar is the message the picture in front came from.
    expect(screen.getAllByText("Besked 3")).toHaveLength(2);

    // A poll that brings another picture does not move the open lightbox.
    stub.messages = [...stub.messages, withImages(4, [14])];
    rerender(<ConversationThread conversationId={1} />);
    expect(screen.getByRole("button", { name: "Vis billede 3 af 3" })).toHaveAttribute("aria-current", "true");

    fireEvent.click(screen.getByRole("button", { name: "Vis billede 1 af 3" }));
    expect(dialog.querySelector("img[src='https://cdn.example.com/11.jpg']")).not.toBeNull();
    expect(screen.getAllByText("Besked 1")).toHaveLength(2);
  });
});

// OSO-1612: a card's `isMine` is false for everyone, its post's author included.
describe("what the thread announces as new", () => {
  const card = (authorId: number | null) =>
    ({ kind: "post_card", isMine: false, post: { author: authorId === null ? null : { id: authorId } } }) as unknown as Parameters<typeof isNewsFor>[0];

  it("is other people's messages and cards, never the reader's own post's card or a system line", () => {
    expect(isNewsFor({ kind: "regular", isMine: false, post: null } as Parameters<typeof isNewsFor>[0], 1)).toBe(true);
    expect(isNewsFor({ kind: "regular", isMine: true, post: null } as Parameters<typeof isNewsFor>[0], 1)).toBe(false);
    expect(isNewsFor({ kind: "system", isMine: false, post: null } as Parameters<typeof isNewsFor>[0], 1)).toBe(false);
    expect(isNewsFor(card(2), 1)).toBe(true);
    expect(isNewsFor(card(null), 1)).toBe(true);
    expect(isNewsFor(card(1), 1)).toBe(false);
  });
});
