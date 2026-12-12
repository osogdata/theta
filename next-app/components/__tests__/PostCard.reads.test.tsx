import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, act, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PostCard as V1PostCard, PostCapabilities } from "@theta/api-client";
import { PostCard } from "../PostCard";
import { markPostsRead } from "@/lib/api/posts";
import { newestStamp, __resetPostReads } from "@/lib/hooks/usePostReads";

/**
 * The card-side WRITE wiring of OSO-622, joined up: the detail page's mount
 * mark (opening the post IS reading it — and the stamp must cover the thread
 * the page RENDERED, which arrives via useComments, never via the payload's
 * emptied `comments`), and the home feed's dwell mark (observer → 1 s timer →
 * ledger → one flushed batch). The ledger and the dwell timer are each
 * unit-tested; these tests pin the connections between them, which is where a
 * regression would be invisible — an unmarked card just stays quiet forever.
 *
 * The network is cut at `markPostsRead` (the ledger's one exit), so the real
 * ledger, flush timer and `newestStamp` all run; `useComments` is mocked so
 * the "separately fetched thread" is driven by hand instead of MSW racing
 * fake timers.
 */

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
}));

let mockCurrentUser: { id: number; username: string; name: string } | null = null;
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: mockCurrentUser }),
}));

vi.mock("@/lib/api/posts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/posts")>()),
  markPostsRead: vi.fn(() =>
    Promise.resolve({ results: [], okCount: 0, failedCount: 0 }),
  ),
}));

/** The thread `useComments` answers with — what the page actually rendered.
 *  Partial mock: `commentsKey` and friends stay real for the components that
 *  import them beside the hook. */
let mockThread: V1PostCard["comments"] | undefined;
vi.mock("@/lib/hooks/useComments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hooks/useComments")>()),
  useComments: () => ({ data: mockThread }),
}));

const mockedMark = vi.mocked(markPostsRead);

const NO_CAPABILITIES: PostCapabilities = {
  edit: false,
  delete: false,
  hide: false,
  unhide: false,
  react: false,
  comment: false,
  flag: false,
  reportIllegal: false,
  pin: false,
  unpin: false,
  makePublic: false,
  makePrivate: false,
  addToDocuments: false,
  shareInChat: false,
  removalNotifiesAuthor: false,
  bookmark: false,
};

const POST_AT = "2026-09-01T10:00:00.000Z";
const COMMENT_AT = "2026-09-01T12:00:00.000Z";
const FLUSH_MS = 2000;
const DWELL_MS = 1000;

function makePost(overrides: Partial<V1PostCard> = {}): V1PostCard {
  return {
    id: 1,
    group: { id: 1, name: "Test Group", slug: "test-group" },
    author: {
      id: 10,
      name: "Test User",
      avatar: { small: "", medium: "", large: "" },
    },
    authorAffiliation: null,
    isAnonymous: false,
    anonymousAuthorRef: null,
    title: "Et opslag",
    bodyHtml: "",
    excerpt: "Et uddrag",
    attachments: [],
    polls: [],
    createdAt: POST_AT,
    publishedAt: POST_AT,
    bumpedAt: POST_AT,
    editedAt: null,
    replyCount: 0,
    reactions: { counts: [], mine: null },
    comments: [],
    isPinned: false,
    isBookmarked: false,
    viewerLastSeenAt: null,
    unreadCommentCount: 0,
    isHidden: false,
    broadcast: null,
    can: { ...NO_CAPABILITIES },
    permalink: "/grupper/test-group/opslag/1",
    ...overrides,
  } as V1PostCard;
}

function makeComment(id: number, createdAt: string) {
  return {
    id,
    parentId: null,
    author: { id: 20, name: `Bruger ${id}`, avatar: { small: "", medium: "", large: "" } },
    authorAffiliation: null,
    isAnonymous: false,
    anonymousAuthorRef: null,
    bodyHtml: `<p>Kommentar ${id}</p>`,
    dismissedLinkPreviewUrl: null,
    attachments: [],
    createdAt,
    publishedAt: createdAt,
    editedAt: null,
    reactions: { counts: [], mine: null },
    replyCount: 0,
    isHidden: false,
    can: { edit: false, delete: false, hide: false, unhide: false, react: false, reply: false, flag: false },
  } as unknown as V1PostCard["comments"][number];
}

function renderCard(
  post: V1PostCard,
  props: { variant?: "feed" | "detail"; highlightUnread?: boolean; highlightOnPage?: boolean; freshAfterMount?: boolean } = {},
) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={qc}>
      <PostCard post={post} {...props} />
    </QueryClientProvider>,
  );
  const republish = (next: V1PostCard) =>
    view.rerender(
      <QueryClientProvider client={qc}>
        <PostCard post={next} {...props} />
      </QueryClientProvider>,
    );
  return { ...view, republish };
}

/** Same capturing fake as useThreadFocus.test.tsx — jsdom has none. */
class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];
  callback: IntersectionObserverCallback;
  root = null;
  rootMargin = "";
  thresholds = [];
  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
    FakeIntersectionObserver.instances.push(this);
  }
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
  report(isIntersecting: boolean) {
    act(() =>
      this.callback(
        [{ isIntersecting } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver,
      ),
    );
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  __resetPostReads();
  mockedMark.mockClear();
  mockThread = undefined;
  mockCurrentUser = { id: 10, username: "mig", name: "Mig Selv" };
  FakeIntersectionObserver.instances = [];
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  mockCurrentUser = null;
});

describe("the detail page's mount mark", () => {
  it("stamps the newest RENDERED thread instant, not the post's own", () => {
    // The detail payload never embeds comments (SinglePostClient hands the
    // card `comments: []`); the thread the page renders arrives separately.
    // Marking at post.createdAt here would never clear the thread's unread
    // count — and would ARM every existing comment for a cold-start viewer.
    mockThread = [makeComment(101, COMMENT_AT)];
    renderCard(makePost(), { variant: "detail" });

    act(() => vi.advanceTimersByTime(FLUSH_MS));
    expect(mockedMark).toHaveBeenCalledTimes(1);
    expect(mockedMark).toHaveBeenCalledWith([{ id: 1, seenAt: COMMENT_AT }]);
  });

  it("advances the mark as the thread loads after the mount", () => {
    // Mount before the thread query answers: the first mark is the post's own
    // instant; when the rows land the effect re-runs and re-reports — reading
    // more IS seeing more, and the ledger keeps it forward-only.
    const post = makePost();
    const { republish } = renderCard(post, { variant: "detail" });
    act(() => vi.advanceTimersByTime(FLUSH_MS));
    expect(mockedMark).toHaveBeenLastCalledWith([{ id: 1, seenAt: POST_AT }]);

    mockThread = [makeComment(101, COMMENT_AT)];
    republish(post);
    act(() => vi.advanceTimersByTime(FLUSH_MS));
    expect(mockedMark).toHaveBeenCalledTimes(2);
    expect(mockedMark).toHaveBeenLastCalledWith([{ id: 1, seenAt: COMMENT_AT }]);
  });

  it("marks nothing on a feed card that nobody dwelled on", () => {
    renderCard(makePost(), { variant: "feed" });
    act(() => vi.advanceTimersByTime(FLUSH_MS * 2));
    expect(mockedMark).not.toHaveBeenCalled();
  });

  it("marks nothing while logged out", () => {
    mockCurrentUser = null;
    mockThread = [makeComment(101, COMMENT_AT)];
    renderCard(makePost(), { variant: "detail" });
    act(() => vi.advanceTimersByTime(FLUSH_MS * 2));
    expect(mockedMark).not.toHaveBeenCalled();
  });
});

describe("dwell marking on a home-feed card", () => {
  it("marks the card's newest rendered instant after a second in view", () => {
    const post = makePost({ comments: [makeComment(101, COMMENT_AT)], replyCount: 1 });
    renderCard(post, { highlightUnread: true });

    // Only the dwell observer exists (the focused one needs a live thread).
    expect(FakeIntersectionObserver.instances).toHaveLength(1);
    FakeIntersectionObserver.instances[0]!.report(true);
    act(() => vi.advanceTimersByTime(DWELL_MS));
    act(() => vi.advanceTimersByTime(FLUSH_MS));

    expect(mockedMark).toHaveBeenCalledTimes(1);
    expect(mockedMark).toHaveBeenCalledWith([{ id: 1, seenAt: newestStamp(post) }]);
  });

  it("survives poll re-renders inside the dwell second — the useCallback is load-bearing", () => {
    // A fresh onDwell per render would tear the observer down before its 1 s
    // timer completed (the 10 s poll re-renders cards); the memoised callback
    // holds while the post object and login state are unchanged, so the SAME
    // observer lives through the republishes and the mark still fires.
    const post = makePost({ comments: [makeComment(101, COMMENT_AT)], replyCount: 1 });
    const { republish } = renderCard(post, { highlightUnread: true });

    FakeIntersectionObserver.instances[0]!.report(true);
    act(() => vi.advanceTimersByTime(DWELL_MS / 2));
    republish(post); // the same object reference — an unchanged tick
    republish(post);
    expect(FakeIntersectionObserver.instances).toHaveLength(1);

    act(() => vi.advanceTimersByTime(DWELL_MS / 2));
    act(() => vi.advanceTimersByTime(FLUSH_MS));
    expect(mockedMark).toHaveBeenCalledTimes(1);
    expect(mockedMark).toHaveBeenCalledWith([{ id: 1, seenAt: newestStamp(post) }]);
  });

  it("never observes or marks without the home feed's opt-in (group feeds)", () => {
    renderCard(makePost(), { highlightUnread: false });

    expect(FakeIntersectionObserver.instances).toHaveLength(0);
    act(() => vi.advanceTimersByTime(DWELL_MS + FLUSH_MS));
    expect(mockedMark).not.toHaveBeenCalled();
  });
});

describe("the post page's highlight (OSO-633)", () => {
  const SEEN = "2026-09-01T11:00:00.000Z";
  const LATER = "2026-09-01T13:00:00.000Z";
  const lit = (container: HTMLElement) =>
    [...container.querySelectorAll(".bg-highlight-muted")].map((el) => el.textContent ?? "");

  it("lights the comments newer than the visit's mark, not older ones or the viewer's own", () => {
    mockThread = [
      makeComment(101, "2026-09-01T10:30:00.000Z"),
      makeComment(102, COMMENT_AT),
      { ...makeComment(103, COMMENT_AT), author: { id: 10, name: "Mig Selv", avatar: { small: "", medium: "", large: "" } } } as V1PostCard["comments"][number],
    ];
    const { container } = renderCard(makePost({ viewerLastSeenAt: SEEN, unreadCommentCount: 1 }), { variant: "detail", highlightOnPage: true });
    const on = lit(container);
    expect(on).toHaveLength(1);
    expect(on[0]).toContain("Kommentar 102");
  });

  it("waits for this visit's own read before deciding what is new", () => {
    mockThread = [makeComment(102, COMMENT_AT)];
    const post = makePost({ viewerLastSeenAt: SEEN, unreadCommentCount: 1 });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={qc}>
        <PostCard post={post} variant="detail" highlightOnPage freshAfterMount={false} />
      </QueryClientProvider>,
    );
    expect(lit(view.container)).toHaveLength(0);
    view.rerender(
      <QueryClientProvider client={qc}>
        <PostCard post={post} variant="detail" highlightOnPage freshAfterMount />
      </QueryClientProvider>,
    );
    expect(lit(view.container)).toHaveLength(1);
  });

  it("hands nothing on from a card the post was not opened from", () => {
    const comment = makeComment(102, COMMENT_AT);
    mockThread = [comment];
    const feed = renderCard(makePost({ viewerLastSeenAt: SEEN, unreadCommentCount: 1, comments: [comment], replyCount: 1 }), {
      highlightUnread: true,
    });
    expect(lit(feed.container)).toHaveLength(1);
    feed.unmount();
    const page = renderCard(makePost({ viewerLastSeenAt: LATER, unreadCommentCount: 0 }), { variant: "detail", highlightOnPage: true });
    expect(lit(page.container)).toHaveLength(0);
  });

  it("does not mark the post read before it has decided what is new", () => {
    mockThread = [makeComment(102, COMMENT_AT)];
    renderCard(makePost({ viewerLastSeenAt: SEEN, unreadCommentCount: 1 }), { variant: "detail", highlightOnPage: true, freshAfterMount: false });
    act(() => vi.advanceTimersByTime(FLUSH_MS * 2));
    expect(mockedMark).not.toHaveBeenCalled();
  });

  it("marks the post anyway when its fresh read is stuck", () => {
    mockThread = [makeComment(102, COMMENT_AT)];
    renderCard(makePost({ viewerLastSeenAt: SEEN, unreadCommentCount: 1 }), { variant: "detail", highlightOnPage: true, freshAfterMount: false });
    act(() => vi.advanceTimersByTime(5000));
    act(() => vi.advanceTimersByTime(FLUSH_MS));
    expect(mockedMark).toHaveBeenCalledWith([{ id: 1, seenAt: COMMENT_AT }]);
  });

  it("still marks the post when the reader leaves before its fresh read", () => {
    mockThread = [makeComment(102, COMMENT_AT)];
    const page = renderCard(makePost({ viewerLastSeenAt: SEEN, unreadCommentCount: 1 }), { variant: "detail", highlightOnPage: true, freshAfterMount: false });
    act(() => vi.advanceTimersByTime(1000));
    page.unmount();
    act(() => vi.advanceTimersByTime(FLUSH_MS));
    expect(mockedMark).toHaveBeenCalledWith([{ id: 1, seenAt: COMMENT_AT }]);
  });

  it("keeps what a home-feed card lit, though the card's dwell has moved the mark", () => {
    const comment = makeComment(102, COMMENT_AT);
    mockThread = [comment];
    const feed = renderCard(makePost({ viewerLastSeenAt: SEEN, unreadCommentCount: 1, comments: [comment], replyCount: 1 }), {
      highlightUnread: true,
    });
    expect(lit(feed.container)).toHaveLength(1);
    // Opened from the card, by its title.
    fireEvent.click(feed.container.querySelector('a[href="/grupper/test-group/opslag/1"]')!);
    feed.unmount();

    // The server's mark is past the comment by now.
    const page = renderCard(makePost({ viewerLastSeenAt: LATER, unreadCommentCount: 0 }), { variant: "detail", highlightOnPage: true });
    expect(lit(page.container)).toHaveLength(1);
    page.unmount();

    // The page took it: the next visit goes by the server's mark alone.
    const again = renderCard(makePost({ viewerLastSeenAt: LATER, unreadCommentCount: 0 }), { variant: "detail", highlightOnPage: true });
    expect(lit(again.container)).toHaveLength(0);
  });
});
