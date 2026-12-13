import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { EntityId, FeedEntry, PostCapabilities, PostCard as V1PostCard } from "@theta/api-client";
import { BookmarksView } from "../BookmarksView";
import { PostCard } from "@/components/PostCard";
import { currentNotice, dismissNotice } from "@/lib/notice";

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/gemte",
}));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: { id: 99, username: "me", name: "Me", avatar_template: "" } }),
}));
vi.mock("@/lib/hooks/useSignedIn", () => ({ useSignedIn: () => true }));

const server = setupServer(
  http.get("/api/v1/me", () => HttpResponse.json({ data: null, meta: { requestId: "req_test" } })),
  http.get("/api/v1/meta", () => HttpResponse.json({ data: {}, meta: { requestId: "req_test" } })),
);
beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  act(() => dismissNotice());
});
afterAll(() => server.close());

const CAN: PostCapabilities = {
  edit: false,
  delete: false,
  hide: false,
  unhide: false,
  react: true,
  comment: true,
  flag: false,
  reportIllegal: false,
  pin: false,
  unpin: false,
  makePublic: false,
  makePrivate: false,
  addToDocuments: false,
  shareInChat: false,
  removalNotifiesAuthor: false,
  bookmark: true,
};

function makePost(id: number, overrides: Partial<V1PostCard> = {}): V1PostCard {
  return {
    id,
    group: { id: 1, name: "Haveforeningen", slug: "have" },
    author: { id: 10, name: `Forfatter ${id}`, avatar: { small: "", medium: "", large: "" } },
    authorAffiliation: null,
    isAnonymous: false,
    anonymousAuthorRef: null,
    title: null,
    bodyHtml: `<p>Opslag nummer ${id}</p>`,
    excerpt: `Opslag nummer ${id}`,
    attachments: [],
    polls: [],
    createdAt: new Date().toISOString(),
    publishedAt: new Date().toISOString(),
    bumpedAt: new Date().toISOString(),
    editedAt: null,
    replyCount: 0,
    reactions: { counts: [], mine: null },
    comments: [],
    isPinned: false,
    isBookmarked: true,
    viewerLastSeenAt: null,
    unreadCommentCount: 0,
    isHidden: false,
    broadcast: null,
    can: CAN,
    permalink: `/grupper/have/opslag/${id}`,
    ...overrides,
  } as V1PostCard;
}

function entry(post: V1PostCard): FeedEntry {
  return { sortedAt: new Date().toISOString(), post } as FeedEntry;
}

function serveList(entries: FeedEntry[]) {
  server.use(
    http.get("/api/v1/me/bookmarks", () =>
      HttpResponse.json({
        data: entries,
        page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 },
        meta: { requestId: "req_test" },
      }),
    ),
  );
}

function renderWith(node: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { qc, ...render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>) };
}

function openMenuOf(name: string) {
  fireEvent.click(screen.getByRole("button", { name: `Handlinger for opslag fra ${name}` }));
}

describe("/gemte", () => {
  // The API leaves event cards out of the list (they cannot be saved yet);
  // drawn through `PostCard`, one would still render, which this checks defensively.
  it("lists the saved posts as feed cards, and would draw an event's card as the feed does", async () => {
    const event = {
      id: 77 as EntityId<"event">,
      title: "Fællesspisning",
      startsAt: new Date(Date.now() + 7 * 864e5).toISOString(),
      endsAt: null,
      location: "Klubhuset",
      coverUrl: null,
      inviteOnly: false,
      series: null,
      rsvpSummary: { goingCount: 0, interestedCount: 0, notGoingCount: 0 },
      myRsvp: null,
      can: { rsvp: false, rsvpGoing: false },
    };
    serveList([entry(makePost(1)), entry(makePost(2, { event, can: { ...CAN, react: false, comment: false, bookmark: false } }))]);
    renderWith(<BookmarksView />);
    expect(await screen.findByText("Opslag nummer 1")).toBeInTheDocument();
    const card = screen.getByRole("article", { name: "Fællesspisning" });
    // As it looks in the feed: no ⋮ of its own (event cards cannot be saved yet).
    expect(within(card).queryByRole("button", { name: /Handlinger/ })).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Gemte opslag" })).toBeInTheDocument();
  });

  it("says exactly how to save one when there are none", async () => {
    serveList([]);
    renderWith(<BookmarksView />);
    expect(
      await screen.findByText("Du har ikke gemt nogen opslag endnu. Vælg ⋮ på et opslag og så Gem opslag."),
    ).toBeInTheDocument();
  });

  it("drops a card at once when it is taken off, and says so", async () => {
    let deleted: string | null = null;
    let remaining = [entry(makePost(1)), entry(makePost(2))];
    server.use(
      http.get("/api/v1/me/bookmarks", () =>
        HttpResponse.json({
          data: remaining,
          page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 },
          meta: { requestId: "req_test" },
        }),
      ),
      http.delete("/api/v1/posts/:id/bookmark", ({ params }) => {
        deleted = String(params.id);
        remaining = remaining.filter((e) => String(e.post.id) !== deleted);
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderWith(<BookmarksView />);
    await screen.findByText("Opslag nummer 1");
    openMenuOf("Forfatter 1");
    fireEvent.click(screen.getByRole("menuitem", { name: "Fjern fra gemte" }));
    await waitFor(() => expect(screen.queryByText("Opslag nummer 1")).toBeNull());
    expect(screen.getByText("Opslag nummer 2")).toBeInTheDocument();
    await waitFor(() => expect(currentNotice()?.text).toBe("Fjernet fra gemte"));
    expect(deleted).toBe("1");
    // The re-read after the write agrees.
    await waitFor(() => expect(screen.queryByText("Opslag nummer 1")).toBeNull());
  });

  it("hands focus on to the next card, and to the heading once none is left (WCAG 2.4.3)", async () => {
    let remaining = [entry(makePost(1)), entry(makePost(2))];
    server.use(
      http.get("/api/v1/me/bookmarks", () =>
        HttpResponse.json({
          data: remaining,
          page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 },
          meta: { requestId: "req_test" },
        }),
      ),
      http.delete("/api/v1/posts/:id/bookmark", ({ params }) => {
        remaining = remaining.filter((e) => String(e.post.id) !== String(params.id));
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderWith(<BookmarksView />);
    await screen.findByText("Opslag nummer 1");

    openMenuOf("Forfatter 1");
    fireEvent.click(screen.getByRole("menuitem", { name: "Fjern fra gemte" }));
    await waitFor(() => expect(document.activeElement?.contains(screen.getByText("Opslag nummer 2"))).toBe(true));
    expect(document.activeElement?.getAttribute("tabindex")).toBe("-1");

    openMenuOf("Forfatter 2");
    fireEvent.click(screen.getByRole("menuitem", { name: "Fjern fra gemte" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Gemte opslag" })),
    );
  });

  it("moves no focus when a card leaves while none of them held it", async () => {
    let remaining = [entry(makePost(1)), entry(makePost(2))];
    server.use(
      http.get("/api/v1/me/bookmarks", () =>
        HttpResponse.json({
          data: remaining,
          page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 },
          meta: { requestId: "req_test" },
        }),
      ),
    );
    const { qc } = renderWith(<BookmarksView />);
    await screen.findByText("Opslag nummer 1");
    expect(document.activeElement).toBe(document.body);
    // Unsaved somewhere else; the list is read again (a window focus, say).
    remaining = [entry(makePost(2))];
    await act(() => qc.invalidateQueries({ queryKey: ["v1", "bookmarks"] }));
    await waitFor(() => expect(screen.queryByText("Opslag nummer 1")).toBeNull());
    expect(document.activeElement).toBe(document.body);
  });

  it("puts a card back where it stood when taking it off fails, and says so", async () => {
    serveList([entry(makePost(1)), entry(makePost(2)), entry(makePost(3))]);
    server.use(http.delete("/api/v1/posts/:id/bookmark", () => HttpResponse.json({}, { status: 500 })));
    renderWith(<BookmarksView />);
    await screen.findByText("Opslag nummer 2");
    openMenuOf("Forfatter 2");
    fireEvent.click(screen.getByRole("menuitem", { name: "Fjern fra gemte" }));
    await waitFor(() => expect(currentNotice()?.text).toBe("Opslaget kunne ikke fjernes fra gemte. Prøv igen."));
    const order = screen.getAllByText(/^Opslag nummer \d$/).map((p) => p.textContent);
    expect(order).toEqual(["Opslag nummer 1", "Opslag nummer 2", "Opslag nummer 3"]);
    openMenuOf("Forfatter 2");
    expect(screen.getByRole("menuitem", { name: "Fjern fra gemte" })).toBeInTheDocument();
  });
});

describe("Gem opslag on a post's ⋮", () => {
  it("saves, flips the row and says Gemt", async () => {
    let put = false;
    server.use(
      http.put("/api/v1/posts/:id/bookmark", () => {
        put = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderWith(<PostCard post={makePost(1, { isBookmarked: false })} />);
    openMenuOf("Forfatter 1");
    fireEvent.click(screen.getByRole("menuitem", { name: "Gem opslag" }));
    await waitFor(() => expect(currentNotice()?.text).toBe("Gemt"));
    expect(put).toBe(true);
  });

  it("puts it back and says so when the save fails", async () => {
    server.use(http.put("/api/v1/posts/:id/bookmark", () => HttpResponse.json({}, { status: 500 })));
    renderWith(<PostCard post={makePost(1, { isBookmarked: false })} />);
    openMenuOf("Forfatter 1");
    fireEvent.click(screen.getByRole("menuitem", { name: "Gem opslag" }));
    await waitFor(() => expect(currentNotice()?.text).toBe("Opslaget kunne ikke gemmes. Prøv igen."));
  });

  it("offers Gem opslag on the server's word (can.bookmark) and nowhere else", () => {
    // A held post, a post in an event's discussion: the server says no.
    const refused = renderWith(<PostCard post={makePost(1, { isBookmarked: false, isHidden: true, can: { ...CAN, bookmark: false } })} />);
    openMenuOf("Forfatter 1");
    expect(screen.queryByRole("menuitem", { name: "Gem opslag" })).toBeNull();
    refused.unmount();

    // A follower of a public group who is not a member: no reacting, but saving.
    renderWith(<PostCard post={makePost(1, { isBookmarked: false, can: { ...CAN, react: false, comment: false, bookmark: true } })} />);
    openMenuOf("Forfatter 1");
    expect(screen.getByRole("menuitem", { name: "Gem opslag" })).toBeInTheDocument();
  });

  it("always lets a saved post be taken off, held or not", () => {
    renderWith(<PostCard post={makePost(1, { isBookmarked: true, isHidden: true, can: { ...CAN, react: false, bookmark: false } })} />);
    openMenuOf("Forfatter 1");
    expect(screen.getByRole("menuitem", { name: "Fjern fra gemte" })).toBeInTheDocument();
  });
});
