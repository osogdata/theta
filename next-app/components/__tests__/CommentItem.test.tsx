import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CommentItem, type ThreadComment } from "../CommentItem";
import type { CommentCapabilities } from "@theta/api-client";
import { currentNotice, dismissNotice } from "@/lib/notice";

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

// The author hover card reads `GET /api/v1/users/{id}` (see ProfileHoverCard).
const v1User = vi.fn<(id: number, init?: { inGroup?: string }) => Promise<unknown>>(
  async (id) => ({
    id,
    name: "Asger",
    avatar: { small: "/s.png", medium: "/m.png", large: "/l.png" },
    coverUrl: null,
    bioText: "Cykler og kaffe",
    baseLocation: null,
    createdAt: "2024-03-01T00:00:00.000Z",
    mitIdVerifiedAt: null,
    postCount: 1,
    commentCount: 2,
    groups: [],
    hasMoreGroups: false,
    groupCount: 0,
    membershipInGroup: null,
    affiliation: null,
    can: { edit: false, message: false, block: true, unblock: false },
  }),
);
vi.mock("@/lib/api/theta", () => ({
  thetaApi: {
    user: (id: number, init?: { inGroup?: string }) => v1User(id, init),
    userMessaging: vi.fn(),
  },
  dataOf: vi.fn(),
  pageOf: vi.fn(),
}));

/**
 * `lib/api/posts` goes through `thetaApi.http`, which the mock above does not
 * provide — so the write paths are stubbed here rather than left to throw.
 * That is what lets the "Fjern video" / "Slet kommentaren" tests assert which
 * REQUEST the button makes, instead of only that it is on the screen.
 */
const updatePost = vi.fn(async () => ({}) as never);
const deletePost = vi.fn(async () => undefined);
const setBookmarked = vi.fn<(id: number, on: boolean) => Promise<undefined>>(async () => undefined);
vi.mock("@/lib/api/posts", () => ({
  setBookmarked: (id: number, on: boolean) => setBookmarked(id, on),
  updatePost: (...args: unknown[]) => updatePost(...(args as [])),
  deletePost: (...args: unknown[]) => deletePost(...(args as [])),
  getPost: vi.fn(),
  hidePost: vi.fn(),
  unhidePost: vi.fn(),
}));

const NO_CAPABILITIES: CommentCapabilities = {
  edit: false,
  delete: false,
  hide: false,
  unhide: false,
  react: false,
  reply: false,
  flag: false,
  reportIllegal: false,
  addToDocuments: false,
  removalNotifiesAuthor: false,
  bookmark: false,
};

function makeComment(overrides: Partial<ThreadComment> = {}): ThreadComment {
  return {
    id: 55,
    parentId: null,
    author: {
      id: 181,
      name: "Asger",
      avatar: { small: "", medium: "", large: "" },
    },
    authorAffiliation: null,
    isAnonymous: false,
    anonymousAuthorRef: null,
    bodyHtml: "<p>Hej</p>",
    attachments: [],
    createdAt: "2026-08-20T10:00:00.000Z",
    // Published. `null` is a comment still waiting on a video (OSO-490).
    publishedAt: "2026-08-20T10:00:00.000Z",
    editedAt: null,
    reactions: { counts: [], mine: null },
    replyCount: 0,
    depth: 0,
    isHidden: false,
    /** OSO-583: the live arm. `"removed"` is the tombstone, tested below. */
    state: "comment",
    can: NO_CAPABILITIES,
    ...overrides,
  } as ThreadComment;
}

function renderComment(comment: ThreadComment) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <CommentItem comment={comment} postId={1} groupId={1} currentUserId={9} />
    </QueryClientProvider>,
  );
}

describe("CommentItem", () => {
  /**
   * User 181's username was the string "10181", and 10181 is ALSO a different
   * real user's id — so `/profil/${comment.username}` opened a stranger. There
   * is no handle on the v1 wire to build one from (O-21); the id is the only
   * address there is.
   */
  it("links the author by id", () => {
    const { container } = renderComment(makeComment());

    const hrefs = Array.from(container.querySelectorAll("a")).map((a) => a.getAttribute("href"));
    expect(hrefs).toContain("/profil/181");
    expect(hrefs).not.toContain("/profil/10181");
    expect(hrefs).not.toContain("/profil/null");
  });

  it("badges a bot's comment next to its author name", () => {
    renderComment(
      makeComment({
        author: {
          id: 181,
          name: "Hjælperen",
          avatar: { small: "", medium: "", large: "" },
          isBot: true,
        } as ThreadComment["author"],
      }),
    );

    expect(screen.getByText("Hjælperen")).toBeDefined();
    expect(screen.getByTitle("Skrevet af en AI-bot, ikke en person")).toBeDefined();
  });

  it("shows the author's verification badge beside the name (contracts §6)", () => {
    renderComment(makeComment({ authorBadge: { text: "Formand · DN Hjørring", provider: { slug: "dn", shortName: "DN" } } }));
    expect(screen.getByText("Formand · DN Hjørring")).toBeDefined();
    expect(screen.getByTitle("Bekræftet af DN")).toBeDefined();
  });

  it("shows no badge for a person's comment", () => {
    renderComment(makeComment());

    expect(screen.queryByTitle("Skrevet af en AI-bot, ikke en person")).toBeNull();
  });

  /**
   * THE HOVER CARD ON THE /api/v1 FEED
   *
   * The card used to be switched off for a comment with no `username`, so on
   * the one surface already migrated to /api/v1 hovering any comment author
   * rendered nothing at all. The id was in the same object the whole time.
   */
  it("opens an author card, addressed by id and scoped to the group", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { container } = renderComment(makeComment());

      fireEvent.mouseEnter(container.querySelector("span.inline-flex")!);
      act(() => {
        vi.advanceTimersByTime(410);
      });

      expect(await screen.findByRole("dialog")).toBeDefined();
      expect(await screen.findByText("Cykler og kaffe")).toBeDefined();
      expect(v1User).toHaveBeenCalledWith(181, { inGroup: "1" });
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * THE DE-ANONYMISATION SIGNAL — O-21's "anonymity guarantee resting on a
   * string comparison"
   *
   * The old check was `comment.username !== "anonym"`: the legacy serializer
   * wrote that literal for a viewer who may not see through an anonymous
   * comment and the real handle for a moderator who may, so a moderator's
   * extra line hung off a comparison with a magic string.
   *
   * On /api/v1 the author is simply `null` for anybody who may not see
   * through it. A POPULATED author on an anonymous comment IS the server
   * saying "you may" — nothing is inferred from a sentinel, and the sentinel
   * cannot arrive.
   */
  it("shows the name behind an anonymous comment when the server sent an author", () => {
    renderComment(makeComment({ isAnonymous: true }));

    expect(screen.getByText("Anonym")).toBeDefined();
    expect(screen.getByText("(Asger)")).toBeDefined();
  });

  it("shows nothing extra when the server withheld the author", () => {
    renderComment(makeComment({ isAnonymous: true, author: null }));

    expect(screen.getByText("Anonym")).toBeDefined();
    expect(screen.queryByText("(Anonym)")).toBeNull();
  });

  /**
   * EVERY AFFORDANCE IS `can` (D11)
   *
   * There was a `userRole` prop and `isMod = role === "admin" || role ===
   * "moderator"` here. The role is off the wire precisely because recomputing
   * capabilities from it was its only use.
   */
  it("offers Redigér, Skjul and Slet exactly as the capabilities say", () => {
    renderComment(makeComment({ can: { ...NO_CAPABILITIES, edit: true, hide: true, delete: true } }));

    const menuButton = screen.getAllByRole("button").find((b) => b.querySelector("circle"));
    fireEvent.click(menuButton!);

    expect(screen.getByText("Redigér")).toBeDefined();
    expect(screen.getByText("Skjul")).toBeDefined();
    expect(screen.getByText("Slet")).toBeDefined();
  });

  it("offers Vis igen instead of Skjul on a hidden comment the viewer may unhide (OSO-378)", () => {
    renderComment(makeComment({ isHidden: true, can: { ...NO_CAPABILITIES, unhide: true } }));

    expect(screen.getByText("Skjult")).toBeDefined();
    const menuButton = screen.getAllByRole("button").find((b) => b.querySelector("circle"));
    fireEvent.click(menuButton!);

    expect(screen.getByText("Vis igen")).toBeDefined();
    expect(screen.queryByText("Skjul")).toBeNull();
  });

  /** OSO-582 — the comment-level half of `PostCard`'s "dims a held post". */
  it("chips a held comment at full strength: faded text fell below 4.5:1", () => {
    const live = renderComment(makeComment({}));
    expect(live.container.firstElementChild!.className).not.toContain("opacity-60");
    live.unmount();

    const held = renderComment(makeComment({ isHidden: true }));
    expect(held.container.firstElementChild!.className).not.toContain("opacity-60");
    expect(screen.getByText("Skjult")).toBeDefined();
  });

  /**
   * OSO-583. The server keeps a deleted comment when replies to it survived,
   * and strips it to nothing. Everything the row would otherwise draw comes
   * off `author`, `bodyHtml`, `reactions` and `can`, all of which are already
   * empty — so what this asserts is the three that would have drawn a
   * PLACEHOLDER instead of nothing: an avatar with initials, the name
   * "Anonym", and an empty bubble.
   */
  describe("a tombstone", () => {
    const tombstone = () =>
      makeComment({
        state: "removed",
        author: null,
        bodyHtml: "",
        attachments: [],
        reactions: { counts: [], mine: null },
        can: NO_CAPABILITIES,
        replyCount: 2,
      });

    it("says the comment was deleted, and says nothing else", () => {
      const { container } = renderComment(tombstone());

      expect(screen.getByText("Denne kommentar er blevet slettet")).toBeDefined();
      // No name, no fallback name, no avatar, no link to a profile.
      expect(screen.queryByText("Anonym")).toBeNull();
      expect(container.querySelectorAll("img")).toHaveLength(0);
      expect(container.querySelectorAll("a")).toHaveLength(0);
      // …and none of the affordances, which are `can`-driven and all false.
      expect(screen.queryByText("Reagér")).toBeNull();
      expect(screen.queryByText("Svar")).toBeNull();
    });

    it("keeps the avatar's column, which the thread line runs down (OSO-1107)", () => {
      const { container } = renderComment(tombstone());
      const row = container.firstElementChild!.firstElementChild!;
      expect(row.firstElementChild!.className).toContain("w-8");
    });

    it("is italic, so it reads as a placeholder and not as a short comment", () => {
      const { container } = renderComment(tombstone());
      const line = screen.getByText("Denne kommentar er blevet slettet");
      expect(line.className).toContain("italic");
      // It keeps the bubble: holding the shape of the thread is what it is for.
      expect(container.querySelector(".bg-muted")).not.toBeNull();
    });

    it("still draws the author and body of a live comment", () => {
      renderComment(makeComment());
      expect(screen.queryByText("Denne kommentar er blevet slettet")).toBeNull();
      expect(screen.getByText("Asger")).toBeDefined();
    });
  });

  it("draws no menu at all when the viewer may do none of them", () => {
    renderComment(makeComment({ can: NO_CAPABILITIES }));

    // No menu, and in fact no action button of any kind.
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("offers Svar only when can.reply says so", () => {
    const { unmount } = renderComment(makeComment({ can: { ...NO_CAPABILITIES, reply: true } }));
    expect(screen.getByText("Svar")).toBeDefined();
    unmount();

    renderComment(makeComment({ can: NO_CAPABILITIES }));
    expect(screen.queryByText("Svar")).toBeNull();
  });

  /**
   * ==========================================================================
   * A FEED CARD'S PREVIEW ROW GETS THE SAME MENU (OSO-538)
   * ==========================================================================
   *
   * `PostComment` — the bounded preview a card embeds — used to carry no `can`
   * at all, and the component read that absence as "may do nothing". So every
   * comment on every feed, including your own, lost its three-dot menu and its
   * "Anmeld" link, on desktop as much as on mobile; only the post's own menu
   * survived, which is exactly what the report described. The preview carries
   * `can` now, and the row draws it without knowing which shape it came from.
   */
  it("draws the menu on a preview row, which has no depth of its own", () => {
    const preview = { ...makeComment({ can: { ...NO_CAPABILITIES, edit: true, delete: true, flag: true } }) } as Record<string, unknown>;
    delete preview.depth;
    delete preview.isHidden;

    renderComment(preview as unknown as ThreadComment);

    const menuButton = screen.getAllByRole("button").find((b) => b.querySelector("circle"));
    fireEvent.click(menuButton!);

    expect(screen.getByText("Redigér")).toBeDefined();
    expect(screen.getByText("Slet")).toBeDefined();
    expect(screen.getByText("Anmeld")).toBeDefined();
  });

  /**
   * ==========================================================================
   * THE BUTTON IS ONLY HOVER-HIDDEN WHERE A HOVER EXISTS (OSO-538)
   * ==========================================================================
   *
   * `lg:opacity-0 lg:group-hover/comment:opacity-100` read `lg` as "desktop".
   * A tablet in landscape is `lg` with a coarse pointer, so the reveal rule
   * could never fire and the button stayed invisible. Every rule that hides it
   * is gated on `pointer-fine` now, and none of them survives the menu being
   * open — jsdom applies no media queries, so the class list is what there is
   * to assert on.
   */
  it("gates every hover-hide rule on a fine pointer, and drops them while the menu is open", () => {
    renderComment(makeComment({ can: { ...NO_CAPABILITIES, edit: true } }));

    const menuButton = screen.getAllByRole("button").find((b) => b.querySelector("circle"))!;
    const wrapper = menuButton.parentElement!;
    const hiding = Array.from(wrapper.classList).filter((c) => c.includes(":opacity-"));

    expect(hiding.length).toBeGreaterThan(0);
    expect(hiding.every((c) => c.startsWith("pointer-fine:"))).toBe(true);
    expect(hiding).toContain("pointer-fine:lg:focus-within:opacity-100");

    fireEvent.click(menuButton);
    expect(
      Array.from(wrapper.classList).filter((c) => c.includes(":opacity-")),
    ).toHaveLength(0);
  });

  /**
   * ==========================================================================
   * THE MENU NO LONGER COSTS THE BUBBLE ITS WIDTH (OSO-585)
   * ==========================================================================
   *
   * The button was a flex SIBLING of the bubble — `shrink-0` beside a `flex-1
   * min-w-0` bubble — so its ~30 px plus the gap came off the text column of
   * every comment on the page. The price was paid whether or not the button
   * was on screen: the reveal above only fades it, and only under
   * `pointer-fine:lg:`, so on a phone it is visible the whole time and on a
   * desktop the space is held open under an invisible button.
   *
   * It hangs off the wrapper now. The one width still reserved is the author
   * line's `pr-5`, which is what keeps a long name off the button (jsdom lays
   * nothing out, so the class is the assertion available).
   */
  it("hangs the menu over the bubble rather than beside it (OSO-585)", () => {
    renderComment(makeComment({ can: { ...NO_CAPABILITIES, edit: true } }));

    const menuButton = screen.getAllByRole("button").find((b) => b.querySelector("circle"))!;
    const wrapper = menuButton.parentElement!;
    expect(Array.from(wrapper.classList)).toEqual(
      expect.arrayContaining(["absolute", "right-0", "top-0"]),
    );
    expect(wrapper.classList.contains("shrink-0")).toBe(false);

    // The bubble is the wrapper's sibling, and it no longer shares a row.
    const bubble = wrapper.previousElementSibling!;
    expect(bubble.classList.contains("bg-muted")).toBe(true);
    expect(bubble.classList.contains("flex-1")).toBe(false);
    expect(bubble.parentElement!.className).not.toContain("flex");

    expect(screen.getByText("Asger").closest("div")!.className).toContain("pr-5");
  });

  /**
   * OSO-646: reserved UNCONDITIONALLY now, even with no menu at all. Two
   * earlier passes reserved it only when a menu was expected soon
   * (`hasMenu`, then `hasMenu || isOptimistic`) and both still let the
   * bubble visibly widen — `can` can settle a beat after a comment's own id
   * is already real, so "expected soon" never quite covered every case.
   * Reserving it always means there's no narrower "before" state to jump
   * away from, for any comment, menu or not.
   */
  it("reserves the menu's width on the author line even when there is no menu at all", () => {
    renderComment(makeComment({ can: NO_CAPABILITIES }));

    expect(screen.getByText("Asger").closest("div")!.className).toContain("pr-5");
  });

  it("keeps the menu's reserved width while editing, so Redigér/Annullér doesn't jump it", () => {
    renderComment(makeComment({ can: { ...NO_CAPABILITIES, edit: true } }));
    const authorLine = screen.getByText("Asger").closest("div")!;
    expect(authorLine.className).toContain("pr-5");

    act(() => {
      fireEvent.click(screen.getAllByRole("button").find((b) => b.querySelector("circle"))!);
    });
    act(() => {
      fireEvent.click(screen.getByText("Redigér"));
    });

    expect(authorLine.className).toContain("pr-5");
  });

  /**
   * ==========================================================================
   * AN OPTIMISTIC ROW ALREADY LOOKS LIKE ITS CONFIRMED SELF (OSO-646)
   * ==========================================================================
   *
   * `useCreateComment`'s placeholder carries a negative id and an all-false
   * `can` (D11 — nothing is offered on a row no route can answer for), so
   * every one of these bits flips true within the same beat the server
   * confirms the row: the ⋮ menu's reserved padding, "Reagér", and
   * "Svar". Reserving only the first (as an earlier pass here did) still let
   * the row below the bubble visibly grow when the other two popped in — the
   * width jump this covers. Same markup renders either way (a negative id
   * doesn't hide "Reagér"/"Svar", it only disarms their click), so
   * there's no separate "optimistic" copy of the text to drift from the real
   * one.
   */
  it("renders 'Reagér' and 'Svar' for a not-yet-confirmed (negative id) comment, inert until the real row lands", () => {
    renderComment(makeComment({ id: -1758000000000 as unknown as ThreadComment["id"], can: NO_CAPABILITIES }));

    expect(screen.getByRole("button", { name: "Reagér" })).toBeDefined();
    const reply = screen.getByText("Svar");
    expect(reply.tagName).toBe("BUTTON");

    // A click during the optimistic window addresses no route (there is no
    // comment at this id yet) — it must not open the reply composer.
    fireEvent.click(reply);
    expect(screen.queryByRole("textbox", { name: "Skriv et svar" })).toBeNull();

    // And the menu's space is reserved the same way, even though `can` has
    // nothing in it yet.
    expect(screen.getByText("Asger").closest("div")!.className).toContain("pr-5");
  });

  it("Svar opens the reply composer once the row carries a real id and real capabilities", () => {
    renderComment(makeComment({ can: { ...NO_CAPABILITIES, react: true, reply: true } }));

    fireEvent.click(screen.getByText("Svar"));
    expect(screen.getByRole("textbox", { name: "Skriv et svar" })).toBeDefined();
  });
});

/**
 * OSO-646 bug report: a feed card's seed can know a comment has replies
 * (`comment.replyCount`) without holding any of them (the preview's row
 * budget went elsewhere) — the old guard, `replies && replies.length > 0`,
 * then rendered no reply indicator at all for that comment. `CommentThread`
 * always passes a `replies` array (possibly empty) for a top-level branch it
 * owns; a recursively-rendered reply-of-a-reply never receives the prop at
 * all, which is the other thing these tests pin down.
 */
describe("a comment's Reagér (OSO-927)", () => {
  it("opens the quick bar on a click instead of liking", async () => {
    const writes: string[] = [];
    const realFetch = globalThis.fetch;
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      if (init?.method && init.method !== "GET") writes.push(init.method);
      return realFetch(input, init);
    });
    renderComment(makeComment({ can: { ...NO_CAPABILITIES, react: true } }));

    fireEvent.click(screen.getByRole("button", { name: "Reagér" }));

    expect(await screen.findByLabelText("Vis alle emojis")).toBeDefined();
    expect(writes).toEqual([]);
    spy.mockRestore();
  });
});

describe("a comment whose replies didn't survive the preview", () => {
  function renderWithReplies(comment: ThreadComment, replies: ThreadComment[] | undefined) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <CommentItem comment={comment} postId={1} groupId={1} currentUserId={9} replies={replies} />
      </QueryClientProvider>,
    );
  }

  it("still offers a reply gap, with the true count, when the local list is empty", () => {
    renderWithReplies(makeComment({ replyCount: 10 }), []);

    expect(screen.getByText("Vis svar (10)")).toBeDefined();
    // The block the thread lines hang off (OSO-1107, globals.css).
    expect(screen.getByText("Vis svar (10)").closest(".thread-replies")).not.toBeNull();
  });

  it("shows nothing when the comment genuinely has no replies", () => {
    renderWithReplies(makeComment({ replyCount: 0 }), []);

    expect(screen.queryByText(/Vis svar/)).toBeNull();
  });

  it("never offers a dead-end gap on a reply-of-a-reply, which owns no `replies` prop at all", () => {
    // `replies` omitted entirely — exactly how CommentThread renders a
    // reply recursively; nesting stops at one level by design.
    renderWithReplies(makeComment({ replyCount: 3 }), undefined);

    expect(screen.queryByText("Vis svar (3)")).toBeNull();
  });
});

/**
 * ============================================================================
 * A COMMENT THAT IS WAITING ON ITS VIDEO — OSO-490 §5
 * ============================================================================
 *
 * The same rule the card follows, one level down: `publishedAt === null` is a
 * comment only its author can see, so it is dimmed and inert. It is not in
 * anyone else's thread and the root's `replyCount` does not count it either —
 * which is why "Reagér" and "Svar" are withheld rather than merely
 * disabled: there is no one to like or answer it yet.
 */
/**
 * AN MP3 IN A COMMENT — the same gap `AttachmentFlow` pins for a post.
 *
 * `imageAttachments` and `videoAttachments` were the only two lists this
 * component read, so an `audio` or a `file` row went out with the comment,
 * came back on the document, and was drawn by nothing. `AttachedFiles` is the
 * third list, shared with `PostCard` and `MessageBubble`.
 */
describe("CommentItem carrying something that is neither a picture nor a clip", () => {
  const withAttachment = (
    kind: "audio" | "file",
    filename: string,
    contentType: string,
  ) =>
    makeComment({
      attachments: [
        {
          id: 1, uploadId: 11, kind, position: 0, status: "ready",
          url: `https://cdn.example.com/${filename}`, renditions: null, posterUrl: null,
          filename, contentType, filesize: 1, width: null, height: null,
        },
      ] as ThreadComment["attachments"],
    });

  it("plays an audio attachment instead of dropping it", () => {
    renderComment(withAttachment("audio", "stemme.mp3", "audio/mpeg"));

    expect(screen.getByLabelText("Afspil")).toBeTruthy();
    expect(screen.getByText("stemme.mp3")).toBeTruthy();
  });

  it("offers a file attachment as a chip that opens it", () => {
    renderComment(withAttachment("file", "referat.pdf", "application/pdf"));

    const link = screen.getByLabelText("Åbn referat.pdf") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("https://cdn.example.com/referat.pdf");
  });
});

describe("CommentItem while a video is still encoding", () => {
  const encoding = (status: "processing" | "failed") =>
    makeComment({
      publishedAt: null,
      can: { ...NO_CAPABILITIES, react: true, reply: true },
      attachments: [
        {
          id: 1, uploadId: 11, kind: "video", position: 0, status,
          url: null, renditions: null, posterUrl: null,
          filename: "klip.mp4", contentType: "video/mp4", filesize: 1,
          width: null, height: null,
        },
      ] as ThreadComment["attachments"],
    });

  it("dims the comment and says when it goes out", () => {
    const { container } = renderComment(encoding("processing"));

    expect(screen.getByText("Udgives, når videoen er klar")).toBeTruthy();
    expect(container.querySelector("[data-pending]")).not.toBeNull();
  });

  it("withholds the react and reply affordances", () => {
    renderComment(encoding("processing"));

    expect(screen.queryByText("Reagér")).toBeNull();
    expect(screen.queryByText("Svar")).toBeNull();
  });

  it("draws the placeholder rather than a player", () => {
    const { container } = renderComment(encoding("processing"));

    expect(screen.getByText("Videoen behandles…")).toBeTruthy();
    expect(container.querySelector("video")).toBeNull();
  });

  it("offers Fjern video on a failed transcode when the author may edit", () => {
    renderComment(
      makeComment({
        ...encoding("failed"),
        can: { ...NO_CAPABILITIES, edit: true },
      })
    );

    expect(screen.getByText("Videoen kunne ikke behandles")).toBeTruthy();
    expect(screen.getByText("Fjern video")).toBeTruthy();
  });
});

/**
 * ============================================================================
 * A COMMENT THAT IS NOTHING BUT THE VIDEO — OSO-490, review of #280
 * ============================================================================
 *
 * `CommentComposer` submits on "text OR attachments", so an attachment-only
 * comment is a shape it produces on purpose. When that one video fails,
 * "Fjern video" would compose to an empty body with no attachments — the exact
 * pair `PATCH /posts/{id}` refuses with `bodyEmpty`. The member would be
 * holding a button that promises to publish and gets back "Opslaget er tomt.",
 * with the comment stuck for good.
 *
 * So the row that cannot survive the edit is offered the DELETE instead, and
 * the button says the word. The assertion that matters is WHICH REQUEST goes
 * out: a PATCH here would be the bug.
 */
/**
 * WHO THE REMOVAL DIALOG PROMISES A NOTIFICATION TO — OSO-663.
 *
 * The notice is `can` arithmetic, not a comparison against `comment.author`:
 * an anonymous comment carries `author: null` for EVERY viewer, its own
 * writer included, so comparing ids told a moderator removing their own
 * anonymous comment that "forfatteren får besked" — for a notification the
 * server then correctly suppresses.
 */
describe("CommentItem's removal dialog and who it says will be told", () => {
  const moderatorOf = (over: Partial<ThreadComment> = {}) =>
    makeComment({
      can: { ...NO_CAPABILITIES, hide: true, delete: true, removalNotifiesAuthor: true },
      ...over,
    });

  it("says nothing of the sort when the server says nobody will be told: the author's account is gone (OSO-672)", () => {
    // Gone and anonymous look the same here (`author: null`); only the server knows which.
    renderComment(
      moderatorOf({
        author: null,
        can: { ...NO_CAPABILITIES, hide: true, delete: true, removalNotifiesAuthor: false },
      }),
    );

    fireEvent.click(screen.getByLabelText(/Handlinger for kommentar/));
    fireEvent.click(screen.getByText("Skjul"));

    expect(screen.getByText("Skjul kommentar?")).toBeTruthy();
    expect(screen.queryByText(/Forfatteren får besked/)).toBeNull();
  });

  it("tells a moderator removing somebody else's comment that the author hears about it", () => {
    renderComment(moderatorOf());

    fireEvent.click(screen.getByLabelText(/Handlinger for kommentar/));
    fireEvent.click(screen.getByText("Skjul"));

    expect(screen.getByText(/Forfatteren får besked/)).toBeTruthy();
  });

  it("says nothing of the sort on the moderator's OWN anonymous comment", () => {
    // `edit` is the author's even here — anonymity is not a disguise from
    // yourself — while `author` is withheld from everybody.
    renderComment(
      moderatorOf({
        isAnonymous: true,
        author: null,
        can: { ...NO_CAPABILITIES, edit: true, hide: true, delete: true },
      }),
    );

    fireEvent.click(screen.getByLabelText(/Handlinger for kommentar/));
    fireEvent.click(screen.getByText("Skjul"));

    expect(screen.getByText("Skjul kommentar?")).toBeTruthy();
    expect(screen.queryByText(/Forfatteren får besked/)).toBeNull();
  });
});

describe("CommentItem when the failed video is the whole comment", () => {
  const videoOnly = (bodyHtml: string) =>
    makeComment({
      publishedAt: null,
      bodyHtml,
      can: { ...NO_CAPABILITIES, edit: true, delete: true },
      attachments: [
        {
          id: 1, uploadId: 11, kind: "video", position: 0, status: "failed",
          url: null, renditions: null, posterUrl: null,
          filename: "klip.mp4", contentType: "video/mp4", filesize: 1,
          width: null, height: null,
        },
      ] as ThreadComment["attachments"],
    });

  beforeEach(() => {
    updatePost.mockClear();
    deletePost.mockClear();
  });

  it("offers the delete, not the edit, and says so", async () => {
    renderComment(videoOnly(""));

    expect(screen.queryByText("Fjern video")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByText("Slet kommentaren"));
    });
    // The delete asks through the app's own dialog now (OSO-663), not
    // `window.confirm` — the click above only opened it.
    expect(deletePost).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByText("Slet"));
    });

    expect(deletePost).toHaveBeenCalledWith(55, { ruleId: null });
    expect(updatePost).not.toHaveBeenCalled();
  });

  /** An empty paragraph renders nothing and must count as nothing. */
  it("treats a body of empty markup as no body", () => {
    renderComment(videoOnly("<p></p>"));

    expect(screen.getByText("Slet kommentaren")).toBeTruthy();
  });

  it("still offers the edit when there is a body to keep", async () => {
    renderComment(videoOnly("<p>Se her</p>"));

    expect(screen.queryByText("Slet kommentaren")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByText("Fjern video"));
    });

    expect(updatePost).toHaveBeenCalledWith(55, { attachments: [] });
    expect(deletePost).not.toHaveBeenCalled();
  });

  it("does not promise a failed comment will be published", () => {
    renderComment(videoOnly("<p>Se her</p>"));

    expect(screen.queryByText("Udgives, når videoen er klar")).toBeNull();
    expect(
      screen.getByText(
        "Videoen kunne ikke behandles. Fjern den, så bliver kommentaren slået op."
      )
    ).toBeTruthy();
  });
});

/**
 * A DEEP LINK INTO A REPLY — OSO-615, carried forward into OSO-646.
 *
 * A notification points at `#kommentar-N`. Replies default to collapsed now
 * (the comment-view redesign), so `CommentThread` passes the hash target down
 * as `revealTargetId` — derived directly at render time, not synced through a
 * ref/effect — so the branch that owns N is forced visible on the very first
 * render, with no timing window where it's still folded behind "Vis svar (3)".
 * `CommentThread`'s own test covers the highlight-on-mount half of the deep
 * link; this covers that `revealTargetId` alone is what forces a reply open.
 */
describe("a reply a deep link points at", () => {
  const id = (n: number) => n as unknown as ThreadComment["id"];

  it("stays folded behind its gap button when nothing points at it", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const reply = makeComment({ id: id(991), bodyHtml: "<p>Svaret der peges paa</p>" });
    const others = [992, 993].map((n) => makeComment({ id: id(n), bodyHtml: `<p>Svar ${n}</p>` }));
    render(
      <QueryClientProvider client={qc}>
        <CommentItem
          comment={makeComment({ id: id(1), replyCount: 3 })}
          postId={1}
          groupId={1}
          currentUserId={9}
          replies={[reply, ...others]}
        />
      </QueryClientProvider>,
    );
    expect(screen.queryByText("Svaret der peges paa")).toBeNull();
    expect(screen.getByText("Vis svar (3)")).toBeVisible();
  });

  it("is forced visible when it's the deep-link target", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const reply = makeComment({ id: id(991), bodyHtml: "<p>Svaret der peges paa</p>" });
    const others = [992, 993].map((n) => makeComment({ id: id(n), bodyHtml: `<p>Svar ${n}</p>` }));
    render(
      <QueryClientProvider client={qc}>
        <CommentItem
          comment={makeComment({ id: id(1), replyCount: 3 })}
          postId={1}
          groupId={1}
          currentUserId={9}
          replies={[reply, ...others]}
          revealTargetIds={new Set([id(991)])}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText("Svaret der peges paa")).toBeVisible();
  });
});

describe("Gem kommentar on a comment's ⋮ (OSO-2354)", () => {
  const openMenu = () => fireEvent.click(screen.getByRole("button", { name: "Handlinger for kommentar fra Asger" }));

  beforeEach(() => {
    setBookmarked.mockReset();
    setBookmarked.mockResolvedValue(undefined);
    act(() => dismissNotice());
  });

  it("offers Gem kommentar on the server's word, Fjern fra gemte once saved, and neither otherwise", () => {
    const offered = renderComment(makeComment({ can: { ...NO_CAPABILITIES, bookmark: true } }));
    openMenu();
    expect(screen.getByRole("menuitem", { name: "Gem kommentar" })).toBeInTheDocument();
    offered.unmount();

    // A held comment, or one in an event's discussion: the server says no, and there is no ⋮ at all.
    const refused = renderComment(makeComment({ can: NO_CAPABILITIES }));
    expect(screen.queryByRole("button", { name: /Handlinger/ })).toBeNull();
    refused.unmount();

    // Saved before it was held: it can still be taken off.
    renderComment(makeComment({ isBookmarked: true, can: NO_CAPABILITIES }));
    openMenu();
    expect(screen.getByRole("menuitem", { name: "Fjern fra gemte" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Gem kommentar" })).toBeNull();
  });

  function renderInThread(comment: ThreadComment) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["v1", "comments", 1], [comment]);
    const flag = () => qc.getQueryData<ThreadComment[]>(["v1", "comments", 1])![0]!.isBookmarked;
    render(
      <QueryClientProvider client={qc}>
        <CommentItem comment={comment} postId={1} groupId={1} currentUserId={9} />
      </QueryClientProvider>,
    );
    return flag;
  }

  it("saves at once in the thread's copy, sends the comment's id, and says Gemt", async () => {
    let release = () => {};
    setBookmarked.mockImplementation(() => new Promise<undefined>((done) => (release = () => done(undefined))));
    const flag = renderInThread(makeComment({ isBookmarked: false, can: { ...NO_CAPABILITIES, bookmark: true } }));
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Gem kommentar" }));
    // Before the answer: the thread already holds it as saved.
    await waitFor(() => expect(flag()).toBe(true));
    expect(setBookmarked).toHaveBeenCalledWith(55, true);
    act(() => release());
    await waitFor(() => expect(currentNotice()?.text).toBe("Gemt"));
  });

  it("puts the flag back and says so when the save fails", async () => {
    setBookmarked.mockRejectedValue(new Error("500"));
    const flag = renderInThread(makeComment({ isBookmarked: false, can: { ...NO_CAPABILITIES, bookmark: true } }));
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Gem kommentar" }));
    await waitFor(() => expect(currentNotice()?.text).toBe("Kommentaren kunne ikke gemmes. Prøv igen."));
    expect(flag()).toBe(false);
  });
});
