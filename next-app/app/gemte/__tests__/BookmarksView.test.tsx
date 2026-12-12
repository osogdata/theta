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
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}

function openMenuOf(name: string) {
  fireEvent.click(screen.getByRole("button", { name: `Handlinger for opslag fra ${name}` }));
}

describe("/gemte", () => {
  it("lists the saved posts as feed cards, an event's card among them", async () => {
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
    serveList([entry(makePost(1)), entry(makePost(2, { event, can: { ...CAN, react: false, comment: false } }))]);
    renderWith(<BookmarksView />);
    expect(await screen.findByText("Opslag nummer 1")).toBeInTheDocument();
    const card = screen.getByRole("article", { name: "Fællesspisning" });
    // The event card's ⋮ takes it off the list too.
    fireEvent.click(within(card).getByRole("button", { name: "Handlinger for denne begivenhed" }));
    expect(within(card).getByRole("menuitem", { name: "Fjern fra gemte" })).toBeInTheDocument();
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

  it("offers no save where the viewer cannot react (a held post, a non-member) or in an event's discussion", () => {
    const held = renderWith(<PostCard post={makePost(1, { isBookmarked: false, isHidden: true, can: { ...CAN, react: false } })} />);
    openMenuOf("Forfatter 1");
    expect(screen.queryByRole("menuitem", { name: "Gem opslag" })).toBeNull();
    held.unmount();

    renderWith(
      <PostCard
        post={makePost(1, { isBookmarked: false, discussionEvent: { id: 7, groupless: false } } as Partial<V1PostCard>)}
      />,
    );
    openMenuOf("Forfatter 1");
    expect(screen.queryByRole("menuitem", { name: "Gem opslag" })).toBeNull();
  });

  it("always lets a saved post be taken off, held or not", () => {
    renderWith(<PostCard post={makePost(1, { isBookmarked: true, isHidden: true, can: { ...CAN, react: false } })} />);
    openMenuOf("Forfatter 1");
    expect(screen.getByRole("menuitem", { name: "Fjern fra gemte" })).toBeInTheDocument();
  });
});
