import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThetaNewsSwitches } from "@/components/thetaNews/ThetaNewsSwitches";
import { ThetaNewsComposer } from "@/components/thetaNews/ThetaNewsComposer";
import { ThetaNewsFeedCard } from "@/components/thetaNews/ThetaNewsFeedCard";
import { axeViolations } from "./axe";

/** "Nyheder fra Theta" (OSO-2326): the two switches, the composer, and the feed card asking about push. */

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
}));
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
  can: { react: true, comment: true, reportIllegal: true },
  permalink: "/om/nyheder/77",
  thetaNews: { headline: "Afstemninger i chatten", publishAt, published: true, commentsClosed: false, canManage: false },
};
const server = setupServer(
  http.get("*/api/v1/me/theta-news", () => HttpResponse.json({ data: { push: null, inFeed: true }, meta })),
  http.get("*/api/v1/theta-news/top", () => HttpResponse.json({ data: { post, askPush: true }, meta })),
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

  it("finds nothing in the feed card asking about push", async () => {
    const { container } = withClient(<ThetaNewsFeedCard />);
    await screen.findByRole("button", { name: "Ja tak" });
    expect(await axeViolations(container)).toEqual([]);
  });
});
