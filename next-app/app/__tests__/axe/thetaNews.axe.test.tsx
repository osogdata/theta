import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThetaNewsSwitches } from "@/components/thetaNews/ThetaNewsSwitches";
import { ThetaNewsComposer } from "@/components/thetaNews/ThetaNewsComposer";
import { ThetaNewsFeedCard } from "@/components/thetaNews/ThetaNewsFeedCard";
import { ThetaNewsBlog } from "@/app/om/nyheder/ThetaNewsBlog";
import { ThetaNewsPostClient } from "@/app/om/nyheder/[id]/ThetaNewsPostClient";
import type { Post } from "@theta/api-client";
import { axeViolations } from "./axe";

/** "Nyheder fra Theta" (OSO-2326 v2): the two switches, the composer, the slim feed card, the index and an article. */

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
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: { id: 5, name: "Ada", admin: true, avatar_template: null } }),
  useMe: () => ({ data: undefined, isLoading: false }),
}));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
vi.mock("@/lib/hooks/usePushSubscription", () => ({
  usePushSubscription: () => ({ supported: true, permission: "default", subscribed: false, loading: false, subscribe: vi.fn() }),
}));

const meta = { requestId: "r" };
const avatar = { small: null, medium: null, large: null };
const publishAt = new Date(Date.now() - 3600_000).toISOString();
const post = {
  id: 77,
  group: { id: 901, slug: "901", name: "Nyheder fra Theta" },
  author: { id: 21, name: "Anna Holm", avatar },
  authorAffiliation: null,
  isAnonymous: false,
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
  isHidden: false,
  isPublic: false,
  broadcast: null,
  can: { react: false, comment: false, edit: true, delete: true, reportIllegal: true },
  permalink: "/om/nyheder/77",
  thetaNews: { headline: "Afstemninger i chatten", publishAt, published: true, commentsClosed: false, canManage: true },
};
const server = setupServer(
  http.get("*/api/v1/me/theta-news", () => HttpResponse.json({ data: { push: true, inFeed: true }, meta })),
  http.get("*/api/v1/theta-news/top", () =>
    HttpResponse.json({ data: { post: { id: post.id, headline: post.thetaNews.headline, publishAt } }, meta }),
  ),
  http.post("*/api/v1/theta-news/seen", () => new HttpResponse(null, { status: 204 })),
  http.all("*", () => HttpResponse.json({ error: { code: "notFound", message: "x" }, meta }, { status: 404 })),
);
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());

function withClient(node: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}

describe("axe: Nyheder fra Theta", () => {
  it("finds nothing in the two switches", async () => {
    const { container } = withClient(<ThetaNewsSwitches />);
    await waitFor(() => expect(screen.getByRole("switch", { name: "Vis i mit feed" })).toHaveAttribute("aria-checked", "true"));
    expect(await axeViolations(container)).toEqual([]);
  });

  it("finds nothing in the composer", async () => {
    const { container } = withClient(<ThetaNewsComposer />);
    expect(await axeViolations(container)).toEqual([]);
  });

  it("finds nothing in the slim feed card", async () => {
    const { container } = withClient(<ThetaNewsFeedCard />);
    await screen.findByRole("button", { name: /Luk kortet/ });
    expect(await axeViolations(container)).toEqual([]);
  });

  it("finds nothing in the index, a site admin's", async () => {
    const { container } = withClient(
      <ThetaNewsBlog initialPage={{ items: [post as never], nextCursor: null, prevCursor: null, hasMore: false }} />,
    );
    await waitFor(() => expect(screen.getByRole("switch", { name: "Vis i mit feed" })).toHaveAttribute("aria-checked", "true"));
    expect(await axeViolations(container)).toEqual([]);
  });

  it("finds nothing in an article, a site admin's", async () => {
    const { container } = withClient(<ThetaNewsPostClient postId={post.id} initialPost={post as unknown as Post} />);
    await screen.findByRole("heading", { level: 1, name: "Afstemninger i chatten" });
    expect(await axeViolations(container)).toEqual([]);
  });
});
