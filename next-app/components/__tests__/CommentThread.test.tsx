import { describe, it, expect, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CommentThread } from "../CommentThread";
import type { ThreadComment } from "../CommentItem";

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/lib/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ data: null }) }));
vi.mock("@/lib/api/theta", () => ({
  thetaApi: { user: vi.fn(), userMessaging: vi.fn() },
  dataOf: vi.fn(),
  pageOf: vi.fn(),
}));

/**
 * COMMENT-VIEW REDESIGN (OSO-646): comments show their first 3 by default,
 * replies show none by default — everything else sits behind a "Method C"
 * gap button unless it's unread or the deep-link target (see
 * `commentVisibility.ts`). This file covers the structural behaviour this
 * component still owns regardless of that: turning a flat, possibly
 * depth-less list into nested branches, and scrolling/highlighting a
 * `#kommentar-N` deep link. The nesting tests mark their replies unread so
 * they render without needing a click — visibility itself has its own
 * coverage in `commentVisibility.test.ts`.
 */

function comment(id: number, depth: number, body: string, parentId: number | null = null): ThreadComment {
  return {
    id,
    parentId,
    author: { id: 100 + id, name: `Bruger ${id}`, avatar: { small: "", medium: "", large: "" } },
    authorAffiliation: null,
    isAnonymous: false,
    anonymousAuthorRef: null,
    bodyHtml: `<p>${body}</p>`,
    attachments: [],
    createdAt: `2026-08-20T10:0${id}:00.000Z`,
    editedAt: null,
    reactions: { counts: [], mine: null },
    replyCount: 0,
    depth,
    isHidden: false,
    can: { edit: false, delete: false, hide: false, unhide: false, react: false, reply: false, flag: false },
  } as unknown as ThreadComment;
}

function withoutDepth(comments: ThreadComment[]): ThreadComment[] {
  return comments.map((c) => {
    const copy = { ...c } as Record<string, unknown>;
    delete copy.depth;
    return copy as unknown as ThreadComment;
  });
}

function renderThread(
  comments: ThreadComment[],
  unreadIds?: ReadonlySet<number>,
  totalTopLevelCount?: number,
) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <CommentThread
        comments={comments}
        postId={1}
        groupId={1}
        unreadIds={unreadIds}
        totalTopLevelCount={totalTopLevelCount}
      />
    </QueryClientProvider>,
  );
}

describe("CommentThread", () => {
  it("renders every comment in a flat thread", () => {
    renderThread([comment(1, 0, "Første"), comment(2, 0, "Anden")]);

    expect(screen.getByText("Første")).toBeDefined();
    expect(screen.getByText("Anden")).toBeDefined();
  });

  it("nests a reply under the comment it follows, already visible", () => {
    const { container } = renderThread(
      [comment(1, 0, "Rod"), comment(2, 1, "Svar", 1)],
      new Set([2]),
    );

    const root = container.querySelector("#kommentar-1")!;
    expect(root.querySelector("#kommentar-2")).not.toBeNull();
    expect(screen.getByText("Svar")).toBeVisible();
  });

  /** A reply to a reply belongs to the top-level comment at the head of its
   *  run, however deep it sits. */
  it("attaches a reply-to-a-reply to the top-level comment that owns it", () => {
    const { container } = renderThread(
      [
        comment(1, 0, "Rod"),
        comment(2, 1, "Svar", 1),
        comment(3, 2, "Svar på svar", 2),
        comment(4, 0, "Andet rod"),
      ],
      new Set([2, 3, 4]),
    );

    const first = container.querySelector("#kommentar-1")!;
    const second = container.querySelector("#kommentar-4")!;

    expect(first.querySelector("#kommentar-2")).not.toBeNull();
    expect(first.querySelector("#kommentar-3")).not.toBeNull();
    expect(second.querySelector("#kommentar-2")).toBeNull();
    expect(second.querySelector("#kommentar-3")).toBeNull();
  });

  /** A feed card's bounded preview (`PostComment`) has no `depth` at all —
   *  every row must read as a root rather than an accidental reply. */
  it("treats a preview row with no depth as a top-level comment", () => {
    const preview = withoutDepth([comment(1, 0, "En"), comment(2, 0, "To")]);
    const { container } = renderThread(preview);
    expect(container.querySelector("#kommentar-1")!.querySelector("#kommentar-2")).toBeNull();
  });

  /** OSO-439: the preview is ancestor-closed, and each row's `parentId` names
   *  the nearest visible ancestor — a reply nests under that parent's branch
   *  even with no `depth` to say so. */
  it("nests a preview reply under its parent via parentId when depth is absent", () => {
    const preview = withoutDepth([
      comment(1, 0, "Her er en top"),
      comment(2, 0, "Og her er et svar", 1),
      comment(3, 0, "Endnu en top"),
    ]);

    const { container } = renderThread(preview, new Set([2, 3]));

    const first = container.querySelector("#kommentar-1")!;
    expect(first.querySelector("#kommentar-2")).not.toBeNull();
    expect(first.querySelector("#kommentar-3")).toBeNull();
    expect(container.querySelector("#kommentar-3")).not.toBeNull();
  });

  /** OSO-1048: a preview carries the deleted comment a reply answers as a
   *  tombstone, and the card nests the reply under it, as the post page does. */
  it("nests a preview reply under its deleted parent's tombstone", () => {
    const tombstone = { ...comment(1, 0, ""), author: null, state: "removed" } as unknown as ThreadComment;
    const preview = withoutDepth([tombstone, comment(2, 0, "@John Doe spændende", 1)]);

    const { container } = renderThread(preview, new Set([2]), 1);

    const parent = container.querySelector("#kommentar-1")!;
    expect(parent.querySelector("#kommentar-2")).not.toBeNull();
    expect(screen.getByText("Denne kommentar er blevet slettet")).toBeVisible();
    expect(screen.getByText("@John Doe spændende")).toBeVisible();
  });

  it("anchors every comment by its own id", () => {
    const { container } = renderThread([comment(55, 0, "Hej")]);
    expect(container.querySelector("#kommentar-55")).not.toBeNull();
  });

  it("renders nothing when there are no comments", () => {
    const { container } = renderThread([]);
    expect(container.firstChild).toBeNull();
  });

  /**
   * OSO-646: a parent whose own comment is READ still has to show if one of
   * ITS replies is unread — `unreadIds` marks the reply, never automatically
   * the parent it hangs off, and a parent outside the default-3 would
   * otherwise fold behind a gap button, folding the unread reply away with
   * it. That is exactly the "hidden behind a button" outcome the redesign
   * rules out.
   */
  it("shows a read parent outside the default-3 when one of its replies is unread", () => {
    const thread = [
      comment(1, 0, "Rod 1"),
      comment(2, 0, "Rod 2"),
      comment(3, 0, "Rod 3"),
      // 4th top-level comment — outside the default-3, and never itself
      // marked unread.
      comment(4, 0, "Rod 4, læst"),
      comment(5, 1, "Nyt svar på Rod 4", 4),
    ];

    renderThread(thread, new Set([5]));

    expect(screen.getByText("Rod 4, læst")).toBeDefined();
    expect(screen.getByText("Nyt svar på Rod 4")).toBeDefined();
  });

  it("keeps that same parent folded when none of its replies are unread", () => {
    const thread = [
      comment(1, 0, "Rod 1"),
      comment(2, 0, "Rod 2"),
      comment(3, 0, "Rod 3"),
      comment(4, 0, "Rod 4, læst"),
      comment(5, 0, "Rod 5"),
      comment(6, 0, "Rod 6"),
      comment(7, 1, "Svar på Rod 4", 4),
    ];

    renderThread(thread);

    expect(screen.queryByText("Rod 4, læst")).toBeNull();
  });

  /**
   * OSO-646 bug report: a feed card's seed only ever holds the top-level
   * comments that fit its budget, so the trailing gap's own `hiddenIds` —
   * built purely from what THIS render has — undercounts whenever the
   * thread has more than that. `totalTopLevelCount` is the whole-thread
   * truth (`PostCard.topLevelCommentCount`), and it's what the button must
   * show instead.
   */
  it("shows the true hidden count on the trailing gap when the seed undercounts it", () => {
    const thread = [comment(1, 0, "Rod 1"), comment(2, 0, "Rod 2"), comment(3, 0, "Rod 3")];

    renderThread(thread, undefined, 14);

    expect(screen.getByText("11 kommentarer")).toBeDefined();
  });

  it("shows only the highlights on a card that has some, the oldest 3 behind a leading gap", () => {
    const thread = [1, 2, 3, 4, 5].map((id) => comment(id, 0, `Rod ${id}`));

    renderThread(thread, new Set([5]));

    expect(screen.getByText("Rod 5")).toBeDefined();
    for (const id of [1, 2, 3, 4]) expect(screen.queryByText(`Rod ${id}`)).toBeNull();
    // OSO-1411: the fold says what it holds, and a line says where the new part starts.
    expect(screen.getByText("Vis 4 tidligere kommentarer")).toBeDefined();
    expect(screen.getByText("1 ny")).toBeDefined();
  });

  it("keeps the N nye line over the new comments when the earlier ones unfold (OSO-1411)", () => {
    const thread = [1, 2, 3, 4, 5, 6].map((id) => comment(id, 0, `Rod ${id}`));

    const { container } = renderThread(thread, new Set([5, 6]));
    const line = () => screen.getByText("2 nye");
    // Above Rod 5, with the fold above it.
    expect(line().compareDocumentPosition(screen.getByText("Rod 5")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(screen.getByText("Vis 4 tidligere kommentarer"));
    const more = screen.queryByText(/tidligere kommentar/);
    if (more) fireEvent.click(more);
    for (const id of [1, 2, 3, 4]) expect(screen.getByText(`Rod ${id}`)).toBeDefined();
    // Still between the old and the new.
    expect(screen.getByText("Rod 4").compareDocumentPosition(line()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line().compareDocumentPosition(screen.getByText("Rod 5")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.textContent).not.toContain("tidligere");
  });

  it("draws no line when every comment is new, and none on a card with nothing new", () => {
    const thread = [1, 2].map((id) => comment(id, 0, `Rod ${id}`));
    renderThread(thread, new Set([1, 2]));
    expect(screen.queryByText("2 nye")).toBeNull();
    cleanup();

    renderThread([1, 2, 3, 4, 5, 6, 7].map((id) => comment(id, 0, `Rod ${id}`)));
    expect(screen.queryByText(/nye?$/)).toBeNull();
    expect(screen.getByText("4 kommentarer")).toBeDefined();
  });

  /**
   * The count includes rows the preview left out, so a click can have
   * nothing loaded to reveal — it has to wait for them rather than only
   * start loading and look dead (live dev-box report, 2026-09-25).
   */
  it("reveals the batch once the rows a click asked for arrive", () => {
    const all = [1, 2, 3, 4, 5, 6].map((id) => comment(id, 0, `Rod ${id}`));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (comments: ThreadComment[]) => (
      <QueryClientProvider client={qc}>
        <CommentThread comments={comments} postId={1} groupId={1} totalTopLevelCount={6} />
      </QueryClientProvider>
    );
    const { rerender } = render(view(all.slice(0, 3)));

    fireEvent.click(screen.getByText("3 kommentarer"));
    expect(screen.queryByText("Rod 4")).toBeNull();

    rerender(view(all));
    for (const id of [4, 5, 6]) expect(screen.getByText(`Rod ${id}`)).toBeDefined();
  });

  describe("the post page", () => {
    const upTo = (n: number) => Array.from({ length: n }, (_, i) => comment(i + 1, 0, `Rod ${i + 1}`));
    function renderPostPage(thread: ThreadComment[], unreadIds?: ReadonlySet<number>) {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      return render(
        <QueryClientProvider client={qc}>
          <CommentThread comments={thread} postId={1} groupId={1} postPage unreadIds={unreadIds} />
        </QueryClientProvider>,
      );
    }

    it("puts what is new among the 10 first, as a notification's comment (OSO-633)", () => {
      renderPostPage(upTo(20), new Set([18, 19]));
      for (const id of [1, 8, 18, 19]) expect(screen.getByText(`Rod ${id}`)).toBeDefined();
      expect(screen.queryByText("Rod 9")).toBeNull();
    });

    it("shows every new comment, even more than 10", () => {
      const fresh = Array.from({ length: 12 }, (_, i) => i + 9);
      renderPostPage(upTo(20), new Set(fresh));
      for (const id of fresh) expect(screen.getByText(`Rod ${id}`)).toBeDefined();
      expect(screen.queryByText("Rod 1")).toBeNull();
    });

    it("unfolds the replies to show a new one", () => {
      renderPostPage(
        [
          comment(1, 0, "Rod 1"),
          comment(2, 1, "Svar A", 1),
          comment(3, 1, "Svar B", 1),
          comment(4, 1, "Svar C", 1),
          comment(5, 1, "Svar D", 1),
          comment(6, 1, "Svar E", 1),
        ],
        new Set([6]),
      );
      expect(screen.getByText("Svar E")).toBeDefined();
    });

    it("shows the first 10, the rest behind a gap", () => {
      renderPostPage(upTo(13));
      expect(screen.getByText("Rod 10")).toBeDefined();
      expect(screen.queryByText("Rod 11")).toBeNull();
      expect(screen.getByText("3 kommentarer")).toBeDefined();
    });

    it("shows all 12 rather than a button for 2", () => {
      renderPostPage(upTo(12));
      expect(screen.getByText("Rod 12")).toBeDefined();
      expect(screen.queryByText(/kommentar/)).toBeNull();
    });

    it("folds 3 or more replies behind a gap", () => {
      renderPostPage([
        comment(1, 0, "Rod 1"),
        comment(2, 1, "Svar A", 1),
        comment(3, 1, "Svar B", 1),
        comment(4, 1, "Svar C", 1),
      ]);
      expect(screen.queryByText("Svar A")).toBeNull();
      expect(screen.getByText("Vis svar (3)")).toBeDefined();
    });

    it("shows 1–2 replies without a button", () => {
      renderPostPage([
        comment(1, 0, "Rod 1"),
        comment(2, 1, "Svar A", 1),
        comment(3, 1, "Svar B", 1),
      ]);
      expect(screen.getByText("Svar A")).toBeDefined();
      expect(screen.getByText("Svar B")).toBeDefined();
      expect(screen.queryByText(/Vis svar/)).toBeNull();
    });

    it("shows a notification's highlighted reply, with the 3 before it", () => {
      const original = window.location.hash;
      window.location.hash = "#kommentar-9";
      try {
        renderPostPage([
          comment(1, 0, "Rod 1"),
          ...[2, 3, 4, 5, 6, 7, 8, 9].map((id) => comment(id, 1, `Svar ${id}`, 1)),
        ]);
        for (const id of [6, 7, 8, 9]) expect(screen.getByText(`Svar ${id}`)).toBeDefined();
        for (const id of [2, 3]) expect(screen.queryByText(`Svar ${id}`)).toBeNull();
      } finally {
        window.location.hash = original;
      }
    });

    it("counts a notification's highlights toward the 10, and highlights every one of them", () => {
      const original = window.location.hash;
      window.location.hash = "#kommentar-13,12";
      try {
        const { container } = renderPostPage(upTo(13));
        for (const id of [1, 2, 3, 4, 5, 6, 7, 8, 12, 13]) expect(screen.getByText(`Rod ${id}`)).toBeDefined();
        for (const id of [9, 10, 11]) expect(screen.queryByText(`Rod ${id}`)).toBeNull();
        for (const id of [12, 13]) {
          expect(container.querySelector(`[data-bubble-of="${id}"]`)!.className).toContain("bg-highlight-muted");
        }
      } finally {
        window.location.hash = original;
      }
    });
  });

  it("falls back to the seed's own count when the true total isn't known (e.g. the detail page)", () => {
    const thread = [1, 2, 3, 4, 5, 6].map((id) => comment(id, 0, `Rod ${id}`));

    renderThread(thread);

    expect(screen.getByText("3 kommentarer")).toBeDefined();
  });
});

describe("a notification pointing at a reply", () => {
  function withHash(hash: string, run: () => void) {
    const original = window.location.hash;
    window.location.hash = hash;
    try {
      run();
    } finally {
      window.location.hash = original;
    }
  }

  const thread = [comment(1, 0, "Rod"), comment(2, 1, "Svaret der peges paa", 1)];

  it("gives the targeted reply the same look as an unread one, and only that one", () => {
    withHash("#kommentar-2", () => {
      const { container } = renderThread(thread);
      const bubble = (id: number) =>
        container.querySelector(`#kommentar-${id} .bg-highlight-muted, #kommentar-${id} .bg-muted`)!;
      expect(bubble(2).className).toContain("bg-highlight-muted");
      expect(bubble(2).className).toContain("unread-flash");
      expect(bubble(1).className).not.toContain("bg-highlight-muted");
    });
  });

  it("marks a new comment with a dot by its time, not the tint alone (WCAG 1.4.1)", () => {
    const { container } = renderThread(thread, new Set([2]));
    expect(container.querySelector("#kommentar-2 .bg-new-dot")).not.toBeNull();
    expect(container.querySelectorAll(".bg-new-dot")).toHaveLength(1);
    // The word "Ny" is for screen readers only, in every theme: the dot is the visible mark.
    const word = screen.getByText("Ny");
    expect(word.className).toBe("sr-only");
  });

  it("gives a notification's target the dot with its tint, but no \"Ny\" unless it is new", () => {
    withHash("#kommentar-2", () => {
      const { container } = renderThread(thread);
      expect(container.querySelector("#kommentar-2 .bg-new-dot")).not.toBeNull();
      expect(container.querySelectorAll(".bg-new-dot")).toHaveLength(1);
      // Read before: the dot is for the eye, which the tint leads there; a
      // screen reader is not told it is new.
      expect(screen.queryByText("Ny")).toBeNull();
    });
  });

  it("says \"Ny\" on a notification's target that is also new", () => {
    withHash("#kommentar-2", () => {
      renderThread(thread, new Set([2]));
      expect(screen.getByText("Ny").className).toBe("sr-only");
    });
  });
});
