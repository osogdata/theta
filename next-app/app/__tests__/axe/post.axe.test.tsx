import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PostCard as V1PostCard, PostCapabilities } from "@theta/api-client";
import { PostCard } from "@/components/PostCard";
import { axeViolations } from "./axe";

// As components/__tests__/PostCard.test.tsx.
vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/feed",
}));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: { id: 30, username: "mig", name: "Mig Selv", avatar_template: "/a.png" } }),
}));

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "bypass" }));
afterAll(() => server.close());

const CAN: PostCapabilities = {
  edit: false,
  delete: false,
  hide: false,
  unhide: false,
  react: true,
  comment: true,
  flag: true,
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

const comment = (id: number, parentId: number | null, authorId: number, createdAt: string) =>
  ({
    id,
    parentId,
    author: { id: authorId, name: `Bruger ${authorId}`, avatar: { small: "", medium: "", large: "" } },
    authorAffiliation: null,
    isAnonymous: false,
    anonymousAuthorRef: null,
    bodyHtml: `<p>Kommentar ${id} med <a href="https://example.dk">et link til programmet</a></p>`,
    dismissedLinkPreviewUrl: null,
    attachments: [],
    createdAt,
    publishedAt: createdAt,
    editedAt: null,
    reactions: { counts: [{ emoji: "❤️", count: 2, mine: false, url: null }], mine: null },
    replyCount: 0,
    isHidden: false,
    can: { edit: false, delete: false, hide: false, unhide: false, react: true, reply: true, flag: true },
  }) as unknown as V1PostCard["comments"][number];

const post = {
  id: 1,
  group: { id: 1, name: "Albumklubben", slug: "albumklubben" },
  author: { id: 10, name: "Peter", avatar: { small: "https://example.com/s.png", medium: "https://example.com/m.png", large: "https://example.com/l.png" } },
  authorAffiliation: null,
  isAnonymous: false,
  anonymousAuthorRef: null,
  title: "Fællesspisning på fredag",
  bodyHtml: "<p>Vi mødes kl. 18. Tag en ret med.</p>",
  excerpt: "Vi mødes kl. 18.",
  attachments: [],
  polls: [],
  createdAt: "2026-09-01T08:00:00.000Z",
  publishedAt: "2026-09-01T08:00:00.000Z",
  bumpedAt: "2026-09-01T12:00:00.000Z",
  editedAt: null,
  replyCount: 3,
  topLevelCommentCount: 2,
  reactions: { counts: [{ emoji: "👍", count: 3, mine: false, url: null }, { emoji: "❤️", count: 1, mine: false, url: null }], mine: null },
  comments: [comment(101, null, 20, "2026-09-01T09:00:00.000Z"), comment(102, 101, 21, "2026-09-01T10:00:00.000Z"), comment(103, null, 22, "2026-09-01T11:00:00.000Z")],
  isPinned: false,
  isBookmarked: false,
  viewerLastSeenAt: "2026-09-01T09:30:00.000Z",
  unreadCommentCount: 2,
  isHidden: false,
  broadcast: null,
  can: CAN,
  permalink: "/grupper/albumklubben/opslag/1",
} as unknown as V1PostCard;

describe("axe: a feed post", () => {
  it("finds nothing in a post with comments, a reply, reactions and new comments marked", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <PostCard post={post} showGroup highlightUnread />
      </QueryClientProvider>,
    );
    await screen.findByText("Fællesspisning på fredag");
    await screen.findByText(/Kommentar 103/);
    expect(await axeViolations(container)).toEqual([]);
  });
});
