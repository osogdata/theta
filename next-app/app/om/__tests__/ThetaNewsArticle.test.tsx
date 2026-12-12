import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Post, PostCard } from "@theta/api-client";
import { ThetaNewsPostClient } from "../nyheder/[id]/ThetaNewsPostClient";
import { ThetaNewsBlog } from "../nyheder/ThetaNewsBlog";
import { thetaNewsTopKey } from "@/lib/hooks/useThetaNews";

/**
 * "NYHEDER FRA THETA" v2 (OSO-2326): the index of article cards on
 * `/om/nyheder`, and an article's own page: its headline the h1, who and
 * when, the body, its pictures, Del, and no reactions or comments anywhere.
 * Opening it counts as seeing the feed's card.
 */

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/om/nyheder/77",
}));
let mockUser: { id: number; name: string; admin?: boolean } | null = { id: 5, name: "Ada" };
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: mockUser, isLoading: false }),
  useMe: () => ({ data: undefined, isLoading: false }),
}));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));

const meta = { requestId: "r" };
const avatar = { small: null, medium: null, large: null };
const publishAt = "2026-12-12T08:00:00Z";
const picture = {
  id: 5,
  uploadId: 6,
  kind: "image",
  position: 0,
  status: "ready",
  url: "https://cdn.example/p.jpg",
  renditions: { thumb: "https://cdn.example/p-t.jpg", grid: "https://cdn.example/p-g.jpg", display: "https://cdn.example/p-d.jpg" },
  posterUrl: null,
  hlsUrl: null,
  filename: "p.jpg",
  contentType: "image/jpeg",
  filesize: 1,
  width: 1600,
  height: 900,
  durationSeconds: null,
  waveform: null,
  unplayable: false,
  altText: "Afstemningen i chatten",
};
const article = (over: Partial<PostCard> = {}) =>
  ({
    id: 77,
    group: { id: 901, slug: "901", name: "Nyheder fra Theta" },
    author: { id: 21, name: "Anna Holm", avatar },
    authorAffiliation: null,
    isAnonymous: false,
    title: null,
    bodyHtml: "<p>Nu kan I lave afstemninger i chatten.</p>",
    excerpt: "Nu kan I lave afstemninger i chatten.",
    attachments: [picture],
    polls: [],
    createdAt: publishAt,
    publishedAt: publishAt,
    bumpedAt: publishAt,
    editedAt: null,
    replyCount: 0,
    reactions: { counts: [], mine: null },
    comments: [],
    isHidden: false,
    isPublic: false,
    broadcast: null,
    can: { react: false, comment: false, edit: false, delete: false, flag: false },
    permalink: "/om/nyheder/77",
    thetaNews: { headline: "Afstemninger i chatten", publishAt, published: true, commentsClosed: false, canManage: false },
    ...over,
  }) as unknown as Post;

const seen: unknown[] = [];
const server = setupServer(
  http.post("*/api/v1/theta-news/seen", async ({ request }) => {
    seen.push(await request.json());
    return new HttpResponse(null, { status: 204 });
  }),
  http.all("*", () => HttpResponse.json({ error: { code: "notFound", message: "x" }, meta }, { status: 404 })),
);
beforeAll(() => server.listen({ onUnhandledRequest: "bypass" }));
beforeEach(() => {
  seen.length = 0;
  mockUser = { id: 5, name: "Ada" };
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function withClient(node: React.ReactNode, qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
  return qc;
}

describe("the article page (OSO-2326 v2)", () => {
  it("is the headline as h1, who and when, the body, the picture and Del, and nothing to react or comment with", () => {
    withClient(<ThetaNewsPostClient postId={77} initialPost={article()} />);
    expect(screen.getByRole("heading", { level: 1, name: "Afstemninger i chatten" })).toBeInTheDocument();
    expect(screen.getByText("Anna Holm")).toBeInTheDocument();
    expect(screen.getByText("Theta")).toBeInTheDocument();
    expect(screen.getByText("Nu kan I lave afstemninger i chatten.")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Afstemningen i chatten" })).toHaveAttribute("src", "https://cdn.example/p-d.jpg");
    expect(screen.getByRole("button", { name: /^Del/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Reagér|Kommenter/ })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText(/Log ind/)).toBeNull();
  });

  it("counts as seeing the feed's card when a member opens it", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(thetaNewsTopKey, { post: { id: 78, headline: "x", publishAt } });
    withClient(<ThetaNewsPostClient postId={78} initialPost={article({ id: 78 } as Partial<PostCard>)} />, qc);
    // The other tests' articles may answer late; this one is sent once.
    await waitFor(() => expect(seen.filter((b) => (b as { postId: number }).postId === 78)).toHaveLength(1));
    expect(qc.getQueryData(thetaNewsTopKey)).toEqual({ post: null });
  });

  it("sends nothing for a reader who is signed out", async () => {
    mockUser = null;
    withClient(<ThetaNewsPostClient postId={79} initialPost={article({ id: 79 } as Partial<PostCard>)} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).not.toContainEqual({ postId: 79 });
  });

  it("offers no Del for a scheduled article, and says when it comes", () => {
    mockUser = { id: 5, name: "Ada", admin: true };
    withClient(
      <ThetaNewsPostClient
        postId={80}
        initialPost={article({
          id: 80,
          thetaNews: { headline: "Snart", publishAt: "2099-01-01T08:00:00Z", published: false, commentsClosed: false, canManage: true },
        } as Partial<PostCard>)}
      />,
    );
    expect(screen.getByText(/^Planlagt til/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Del/ })).toBeNull();
    expect(screen.getByRole("button", { name: /^Overskrift og tid/ })).toBeInTheDocument();
  });
});

describe("the index on /om/nyheder (OSO-2326 v2)", () => {
  it("is article cards: the headline a link to the article, who and when, the excerpt and the first picture", () => {
    withClient(
      <ThetaNewsBlog initialPage={{ items: [article() as unknown as PostCard], nextCursor: null, prevCursor: null, hasMore: false }} />,
    );
    const item = screen.getByRole("listitem");
    const heading = within(item).getByRole("heading", { level: 2, name: "Afstemninger i chatten" });
    expect(within(heading).getByRole("link")).toHaveAttribute("href", "/om/nyheder/77");
    // The headline is the card's one link.
    expect(within(item).getAllByRole("link")).toHaveLength(1);
    expect(within(item).getByText("Anna Holm")).toBeInTheDocument();
    expect(within(item).getByText("Nu kan I lave afstemninger i chatten.")).toBeInTheDocument();
    expect(within(item).getByRole("img", { name: "Afstemningen i chatten" })).toHaveAttribute("src", "https://cdn.example/p-g.jpg");
    expect(within(item).queryByRole("button")).toBeNull();
  });
});
