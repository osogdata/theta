import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CommentCapabilities } from "@theta/api-client";
import { CommentItem, type ThreadComment } from "@/components/CommentItem";

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: null }),
}));

const CAN: CommentCapabilities = {
  edit: false,
  delete: false,
  hide: false,
  unhide: false,
  react: true,
  reply: true,
  flag: false,
  reportIllegal: false,
  addToDocuments: false,
  removalNotifiesAuthor: false,
  bookmark: false,
};

const comment = {
  id: 55,
  parentId: null,
  author: { id: 181, name: "Asger", avatar: { small: "", medium: "", large: "" } },
  authorAffiliation: null,
  isAnonymous: false,
  anonymousAuthorRef: null,
  bodyHtml: "<p>Hej</p>",
  attachments: [],
  createdAt: "2026-08-20T10:00:00.000Z",
  publishedAt: "2026-08-20T10:00:00.000Z",
  editedAt: null,
  reactions: { counts: [{ emoji: "👍", count: 1, url: null, mine: false }], mine: null },
  replyCount: 0,
  depth: 0,
  isHidden: false,
  state: "comment",
  can: CAN,
} as unknown as ThreadComment;

function renderReply(row: boolean, unreadIds?: ReadonlySet<number>) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <CommentItem comment={comment} postId={1} groupId={1} currentUserId={9} row={row} unreadIds={unreadIds} />
    </QueryClientProvider>,
  );
}

// Channel mode's thread panel draws its replies as rows like the stream's:
// no grey bubble, the time beside the name, and the reactions as chips with
// an add-reaction chip instead of "Reagér".
describe("CommentItem as a thread panel row", () => {
  it("is a plain row with the time in its header and reaction chips", () => {
    const { container, getByRole, queryByRole } = renderReply(true);
    const bubble = container.querySelector("[data-bubble-of]")!;
    expect(bubble.className).not.toMatch(/bg-muted|rounded-2xl/);
    expect(bubble.querySelector("time")).not.toBeNull();
    expect(getByRole("button", { name: "👍 1" })).not.toHaveAccessibleDescription();
    expect(getByRole("button", { name: "Tilføj reaktion" })).toBeTruthy();
    expect(queryByRole("button", { name: "Reagér" })).toBeNull();
    expect(getByRole("button", { name: "Svar" })).toBeTruthy();
    // The avatar is a mouse target only; the name is the same link.
    expect(container.querySelector('a[tabindex="-1"][aria-hidden="true"]')).not.toBeNull();
  });

  // The amber box needs room around the text, but the text must stay in the
  // column of its read neighbours and the row must not grow when it clears.
  it("pads an unread row's tint without moving its text", () => {
    const { container } = renderReply(true, new Set([55]));
    const classes = container.querySelector("[data-bubble-of]")!.className.split(" ");
    expect(classes).toEqual(expect.arrayContaining(["bg-highlight-muted", "-mx-2", "px-2", "-my-1", "py-1"]));
    const read = renderReply(true).container.querySelector("[data-bubble-of]")!.className;
    expect(read).not.toMatch(/px-2|py-1/);
  });

  // The panel is already grey, so a hovered reply goes a step darker (as
  // the stream's rows go grey on white); an unread reply keeps its amber.
  it("tints the whole row on hover, but not an unread one", () => {
    const rowOf = (c: HTMLElement) => c.querySelector("[data-bubble-of]")!.closest(".group\\/comment")!;
    const { container } = renderReply(true);
    expect(rowOf(container).className).toMatch(/pointer-fine:hover:bg-foreground\/\[0\.04\]/);
    expect(rowOf(container).className.split(" ")).toEqual(expect.arrayContaining(["-mx-2", "px-2"]));
    // …and its offsetting margins can't collapse out and grow the row.
    expect(rowOf(container).parentElement!.className).toMatch(/\bflow-root\b/);
    const unread = renderReply(true, new Set([55])).container;
    expect(rowOf(unread).className).not.toMatch(/hover:bg/);
    const feed = renderReply(false).container;
    expect(rowOf(feed).className).not.toMatch(/hover:bg|-mx-2/);
    expect(rowOf(feed).parentElement!.className).not.toMatch(/flow-root/);
  });

  it("keeps the feed's bubble, summary chip and 'Reagér' without it", () => {
    const { container, getByRole, queryByRole } = renderReply(false);
    const bubble = container.querySelector("[data-bubble-of]")!;
    expect(bubble.className).toMatch(/bg-muted/);
    expect(bubble.querySelector("time")).toBeNull();
    expect(getByRole("button", { name: "Reagér" })).toBeTruthy();
    expect(queryByRole("button", { name: "Tilføj reaktion" })).toBeNull();
    expect(container.querySelector('a[tabindex="-1"]')).toBeNull();
  });
});
