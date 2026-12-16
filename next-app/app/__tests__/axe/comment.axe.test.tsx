import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CommentItem, type ThreadComment } from "@/components/CommentItem";
import { axeViolations } from "./axe";

// As components/__tests__/CommentItem.test.tsx.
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
}));
vi.mock("@/lib/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ data: null }) }));
vi.mock("@/lib/api/theta", () => ({ thetaApi: { user: vi.fn(), userMessaging: vi.fn() }, dataOf: vi.fn(), pageOf: vi.fn() }));
vi.mock("@/lib/api/posts", () => ({ updatePost: vi.fn(), deletePost: vi.fn(), getPost: vi.fn(), hidePost: vi.fn(), unhidePost: vi.fn() }));

const comment = {
  id: 55,
  parentId: null,
  author: { id: 181, name: "Asger", avatar: { small: "", medium: "", large: "" } },
  authorAffiliation: null,
  isAnonymous: false,
  anonymousAuthorRef: null,
  bodyHtml: "<p>Hej, jeg tager <strong>kartoffelsalat</strong> med.</p>",
  attachments: [],
  createdAt: "2026-08-20T10:00:00.000Z",
  publishedAt: "2026-08-20T10:00:00.000Z",
  editedAt: "2026-08-20T10:05:00.000Z",
  reactions: { counts: [{ emoji: "👍", count: 2, mine: true, url: null }], mine: "👍" },
  replyCount: 1,
  depth: 0,
  isHidden: false,
  state: "comment",
  can: { edit: true, delete: true, hide: false, unhide: false, react: true, reply: true, flag: false, reportIllegal: false, addToDocuments: false, removalNotifiesAuthor: false },
} as unknown as ThreadComment;

describe("axe: a comment", () => {
  it("finds nothing in your own comment, with its reactions and actions", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <CommentItem comment={comment} postId={1} groupId={1} currentUserId={181} />
      </QueryClientProvider>,
    );
    expect(await axeViolations(container)).toEqual([]);
  });
});
