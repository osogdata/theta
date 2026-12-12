import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PostCard as V1PostCard, PostCapabilities } from "@theta/api-client";
import { PostCard } from "../PostCard";

/**
 * A "NYHEDER FRA THETA" POST (OSO-2326). The server files it under the blog's
 * hidden system group, which answers nothing. The card draws the blog's tab
 * where a group post has its group's, the headline over the body and a Theta
 * badge by the author, and never names or asks the group.
 */

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/feed",
}));
const session = vi.hoisted(() => ({ signedIn: true as boolean }));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: session.signedIn ? { id: 5, name: "Ada" } : null }),
}));
vi.mock("@/lib/hooks/useSignedIn", () => ({ useSignedIn: () => session.signedIn }));

const meta = { requestId: "r" };
const avatar = { small: null, medium: null, large: null };
const BLOG_GROUP_ID = 901;

const requests: string[] = [];
const server = setupServer(
  http.all("*", () => HttpResponse.json({ error: { code: "notFound", message: "x" }, meta }, { status: 404 })),
);
server.events.on("request:start", ({ request }) => {
  const url = new URL(request.url);
  requests.push(url.pathname + url.search);
});

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  requests.length = 0;
  session.signedIn = true;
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
  reportIllegal: true,
  pin: false,
  unpin: false,
  makePublic: false,
  makePrivate: false,
  addToDocuments: false,
  shareInChat: false,
  removalNotifiesAuthor: false,
};

const publishAt = new Date(Date.now() - 3600_000).toISOString();
const post = {
  id: 77,
  group: { id: BLOG_GROUP_ID, slug: String(BLOG_GROUP_ID), name: "Nyheder fra Theta" },
  author: { id: 21, name: "Anna Holm", avatar },
  authorAffiliation: null,
  isAnonymous: false,
  anonymousAuthorRef: null,
  title: null,
  bodyHtml: "<p>Nu kan I lave afstemninger i chatten.</p>",
  excerpt: "Nu kan I lave afstemninger i chatten.",
  attachments: [],
  polls: [],
  createdAt: publishAt,
  publishedAt: publishAt,
  bumpedAt: publishAt,
  editedAt: null,
  replyCount: 0,
  reactions: { counts: [], mine: null },
  comments: [],
  isPinned: false,
  isPublic: false,
  isBookmarked: false,
  viewerLastSeenAt: null,
  unreadCommentCount: 0,
  topLevelCommentCount: 0,
  isHidden: false,
  broadcast: null,
  can: CAN,
  permalink: "/om/nyheder/77",
  thetaNews: { headline: "Afstemninger i chatten", publishAt, published: true, commentsClosed: false, canManage: false },
} as unknown as V1PostCard;

function renderCard(p: V1PostCard = post) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <PostCard post={p} showGroup />
    </QueryClientProvider>,
  );
}

const touchesBlogGroup = (path: string) => path.includes(`/groups/${BLOG_GROUP_ID}`) || path.includes("inGroup=");

describe("PostCard for a Nyheder fra Theta post (OSO-2326)", () => {
  it("draws the blog's tab, the headline linking to the post, and the Theta badge", () => {
    const { container } = renderCard();
    expect(screen.getByRole("link", { name: "Nyheder fra Theta" })).toHaveAttribute("href", "/om/nyheder");
    expect(screen.getByRole("heading", { name: "Afstemninger i chatten" }).closest("a")).toHaveAttribute(
      "href",
      "/om/nyheder/77",
    );
    expect(screen.getByText("Theta", { selector: "span" })).toBeInTheDocument();
    expect(container.querySelector('a[href*="/grupper/"]')).toBeNull();
  });

  it("shares as a public post, without reading the hidden group", async () => {
    renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Del opslaget" }));
    expect(screen.getByRole("menuitem", { name: "Kopiér link" })).toBeInTheDocument();
    // Everyone may read it, so it goes anywhere: no "only the group's members" note.
    expect(screen.getByRole("menuitem", { name: "Del i en gruppe" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Send som besked" })).toBeInTheDocument();
    expect(screen.queryByText(/medlemmer/i)).toBeNull();
    fireEvent.focus(screen.getByRole("textbox", { name: "Skriv en kommentar" }));
    await new Promise((r) => setTimeout(r, 50));
    expect(requests.filter(touchesBlogGroup)).toEqual([]);
  });

  it("says the comments are closed instead of offering the box", () => {
    renderCard({
      ...post,
      can: { ...CAN, comment: false },
      thetaNews: { ...post.thetaNews!, commentsClosed: true },
    } as V1PostCard);
    expect(screen.getByText("Der er lukket for kommentarer")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Skriv en kommentar" })).toBeNull();
  });

  it("shows a signed-out reader the way in, not an empty thread", () => {
    session.signedIn = false;
    renderCard({ ...post, replyCount: 3, topLevelCommentCount: 3, can: { ...CAN, react: false, comment: false } } as V1PostCard);
    const line = screen.getByText(/for at læse og skrive kommentarer/);
    expect(line.querySelector("a")).toHaveAttribute("href", expect.stringContaining("/login"));
    expect(screen.getByRole("link", { name: "Log ind" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /kommentar/i })).toBeNull();
  });

  it("says nothing about signing in under a closed post with no comments", () => {
    session.signedIn = false;
    renderCard({
      ...post,
      can: { ...CAN, react: false, comment: false },
      thetaNews: { ...post.thetaNews!, commentsClosed: true },
    } as V1PostCard);
    expect(screen.getByText("Der er lukket for kommentarer")).toBeInTheDocument();
    expect(screen.queryByText(/for at læse og skrive kommentarer/)).toBeNull();
  });

  it("offers a closed post's comments to read, not to write, signed out", () => {
    session.signedIn = false;
    renderCard({
      ...post,
      replyCount: 2,
      topLevelCommentCount: 2,
      can: { ...CAN, react: false, comment: false },
      thetaNews: { ...post.thetaNews!, commentsClosed: true },
    } as V1PostCard);
    expect(screen.getByText(/for at læse kommentarerne/)).toBeInTheDocument();
    expect(screen.queryByText(/skrive kommentarer/)).toBeNull();
  });

  it("shares a scheduled post with nobody new yet", () => {
    const later = new Date(Date.now() + 86_400_000).toISOString();
    renderCard({
      ...post,
      thetaNews: { ...post.thetaNews!, publishAt: later, published: false, canManage: true },
    } as V1PostCard);
    fireEvent.click(screen.getByRole("button", { name: "Del opslaget" }));
    expect(screen.getByRole("menuitem", { name: "Kopiér link" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Del i en gruppe" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Send som besked" })).toBeNull();
  });

  it("marks a scheduled post for the site admin who sees it", () => {
    const later = new Date(Date.now() + 86_400_000).toISOString();
    renderCard({
      ...post,
      thetaNews: { ...post.thetaNews!, publishAt: later, published: false, canManage: true },
    } as V1PostCard);
    expect(screen.getByText(/^Planlagt til /)).toBeInTheDocument();
  });

  it("offers no group to join when a reaction is refused", () => {
    renderCard({ ...post, can: { ...CAN, react: false, comment: false } } as V1PostCard);
    fireEvent.click(screen.getByRole("button", { name: "Kommenter" }));
    expect(screen.queryByRole("button", { name: /Bliv medlem|Anmod/ })).toBeNull();
  });
});
