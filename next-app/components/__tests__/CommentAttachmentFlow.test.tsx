import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PostCard as V1PostCard } from "@theta/api-client";
import { PostCard } from "../PostCard";
import { CommentComposer } from "../CommentComposer";

/**
 * A PICTURE PASTED INTO A COMMENT MUST REACH THE REQUEST — OSO-539
 *
 * The reporter pasted an image into the box under a post, watched the tray
 * draw it, pressed send, and got a comment with no picture and no warning.
 *
 * Nothing was broken about uploading, and nothing was broken about the write:
 * the card's `mutationFn` read `commentFiles.uploadIds` off the render it
 * happened to be closed over, while its own `onMutate` had already emptied
 * the tray. React Query awaits `onMutate` before it calls `mutationFn`, and
 * the re-render that clearing causes lands in between — so the request was
 * assembled from a tray that had just been cleared. The reply box
 * (`CommentComposer`) resets in `onSuccess` instead and was never affected,
 * which is why the two boxes disagreed.
 *
 * `AttachmentFlow` is the same shape of test for the post composer, and
 * for the same reason: every piece had a test, the JOIN between them did not.
 * These assert what actually goes on the wire.
 */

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
  useCurrentUser: () => ({
    data: { id: 1, username: "testuser", name: "Test User", avatar_template: "/avatar/{size}/1.png" },
  }),
}));

const meta = { requestId: "req_test" };
const IMAGE_URL = "https://cdn.example.com/foto.png";
const UPLOAD_ID = 88;

/** What the comment box actually sent, captured for the assertions below. */
let sentBody: { bodyMarkdown: string; attachments?: { uploadId: number }[] } | null = null;

const server = setupServer(
  http.get("/api/v1/users", () =>
    HttpResponse.json({
      data: [],
      page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 100 },
      meta,
    })
  ),
  http.get("/api/v1/groups/:ref/emojis", () =>
    HttpResponse.json({
      data: [],
      page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 200 },
      meta,
    })
  ),
  http.get("/api/v1/groups/:ref", () =>
    HttpResponse.json({
      data: {
        id: 1,
        name: "Test Group",
        slug: "test-group",
        customEmojisEnabled: false,
        customEmojisWhoCanAdd: "admins_only",
        documentsWhoCanUpload: "moderators_only",
        whoCanInvite: "admins",
        viewerMembership: { status: "active", role: "member" },
      },
      meta,
    })
  ),
  http.post("/api/v1/uploads", () =>
    HttpResponse.json(
      {
        data: {
          id: UPLOAD_ID,
          filename: "foto.png",
          url: IMAGE_URL,
          contentType: "image/png",
          filesize: 2048,
          width: 800,
          height: 600,
          renditions: { thumb: IMAGE_URL, medium: IMAGE_URL },
          status: "ready",
          scope: { type: "group", id: 1 },
          createdAt: new Date().toISOString(),
          expiresUnusedAt: null,
        },
        meta,
      },
      { status: 201 }
    )
  ),
  http.post("/api/v1/posts/:id/comments", async ({ request }) => {
    const body = (await request.json()) as {
      bodyMarkdown: string;
      attachments?: { uploadId: number }[];
    };
    sentBody = body;
    return HttpResponse.json({ data: makeComment(body), meta }, { status: 201 });
  })
);

/** The comment the server answers with — the card splices this in as-is. */
function makeComment(body: { bodyMarkdown: string; attachments?: { uploadId: number }[] }) {
  return {
    id: 500,
    parentId: null,
    author: { id: 1, name: "Test User", avatar: { small: "", medium: "", large: "" } },
    authorAffiliation: null,
    isAnonymous: false,
    anonymousAuthorRef: null,
    bodyHtml: `<p>${body.bodyMarkdown}</p>`,
    attachments: (body.attachments ?? []).map((a, index) => ({
      id: index + 1,
      uploadId: a.uploadId,
      kind: "image",
      position: index,
      // The server answers with a ready row: this flow uploads a PNG, which
      // needs no transcode (OSO-490).
      status: "ready",
      url: IMAGE_URL,
      renditions: { thumb: IMAGE_URL, medium: IMAGE_URL },
      filename: "foto.png",
      contentType: "image/png",
      filesize: 2048,
      width: 800,
      height: 600,
    })),
    createdAt: new Date().toISOString(),
    editedAt: null,
    reactions: { counts: [], mine: null },
    replyCount: 0,
    // THE SERVER ALWAYS SENDS THIS, and since OSO-538 `CommentItem` destructures
    // it — every affordance is derived from `can` (D11), never guessed. A
    // fixture without one throws the moment the created row is spliced in, which
    // is what a mock that has fallen behind the wire shape looks like from the
    // inside: the tests still passed, and the run failed on the unhandled error.
    can: {
      edit: true,
      delete: true,
      hide: false,
      unhide: false,
      react: true,
      reply: true,
      flag: false,
    },
  };
}

function makePost(): V1PostCard {
  return {
    id: 1,
    group: { id: 1, name: "Test Group", slug: "test-group" },
    author: { id: 10, name: "Anden Bruger", avatar: { small: "", medium: "", large: "" } },
    authorAffiliation: null,
    isAnonymous: false,
    anonymousAuthorRef: null,
    title: null,
    bodyHtml: "<p>Et opslag</p>",
    excerpt: "Et opslag",
    attachments: [],
    polls: [],
    createdAt: new Date().toISOString(),
    bumpedAt: new Date().toISOString(),
    editedAt: null,
    replyCount: 0,
    reactions: { counts: [], mine: null },
    comments: [],
    isPinned: false,
    isBookmarked: false,
    // OSO-622: null mark + zero unread = the quiet default every card starts in.
    viewerLastSeenAt: null,
    unreadCommentCount: 0,
    broadcast: null,
    can: { edit: false, delete: false, hide: false, unhide: false, react: true, comment: true, flag: false },
    permalink: "/grupper/test-group/opslag/1",
  } as unknown as V1PostCard;
}

beforeAll(() => {
  server.listen();
  // The tray previews a picked file from an object URL, which jsdom has no
  // implementation of; without it the image never reaches the tray at all.
  if (!("createObjectURL" in URL)) {
    Object.defineProperty(URL, "createObjectURL", { value: () => "blob:foto", writable: true });
    Object.defineProperty(URL, "revokeObjectURL", { value: () => {}, writable: true });
  }
});
afterEach(() => {
  server.resetHandlers();
  sentBody = null;
  localStorage.clear();
});
afterAll(() => server.close());

function renderWithClient(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

/** Attach a picture through the box's own file picker and wait for its id. */
async function attachImage(container: ParentNode) {
  const picker = container.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(picker, {
    target: { files: [new File(["bytes"], "foto.png", { type: "image/png" })] },
  });
  // The tray draws the picture as soon as it is picked; the send button only
  // enables once the upload has an id to send.
  await waitFor(() =>
    expect(container.querySelector('[aria-label="Fjern billede 1"]')).not.toBeNull()
  );
}

describe("an image attached to a comment", () => {
  it("reaches the request from the box under the post", async () => {
    const { container } = renderWithClient(<PostCard post={makePost()} />);

    const editor = container.querySelector(".theta-rich-text-input") as HTMLElement;
    editor.textContent = "Se her";
    fireEvent.input(editor);

    await attachImage(container);

    const send = screen.getByLabelText("Send kommentar") as HTMLButtonElement;
    await waitFor(() => expect(send.disabled).toBe(false));
    fireEvent.click(send);

    await waitFor(() => expect(sentBody).not.toBeNull());
    expect(sentBody!.attachments).toEqual([{ uploadId: UPLOAD_ID }]);
  });

  /**
   * AND IS ON THE OPTIMISTIC ROW, NOT ONLY ON THE ANSWER — OSO-543
   *
   * The card splices a placeholder comment in the moment send is pressed and
   * swaps it for the server's row in `onSuccess`. That placeholder was built
   * with `attachments: []`, so for the length of the round-trip the comment
   * sat there without its picture and then grew one — the tray had already
   * been emptied, so the picture was nowhere on the page for that interval.
   * The server is held open here so the interval is what is asserted on.
   */
  it("shows the picture on the freshly sent comment before the server answers", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    server.use(
      http.post("/api/v1/posts/:id/comments", async ({ request }) => {
        const body = (await request.json()) as { bodyMarkdown: string; attachments?: { uploadId: number }[] };
        sentBody = body;
        await held;
        return HttpResponse.json({ data: makeComment(body), meta }, { status: 201 });
      })
    );

    const { container } = renderWithClient(<PostCard post={makePost()} />);
    const editor = container.querySelector(".theta-rich-text-input") as HTMLElement;
    editor.textContent = "Med billede";
    fireEvent.input(editor);
    await attachImage(container);

    const send = screen.getByLabelText("Send kommentar") as HTMLButtonElement;
    await waitFor(() => expect(send.disabled).toBe(false));
    fireEvent.click(send);

    // The tray is emptied on send; the only place the picture can be now is
    // the comment itself.
    await waitFor(() => expect(container.querySelector('[aria-label="Fjern billede 1"]')).toBeNull());
    await waitFor(() => expect(screen.getByText("Med billede")).toBeInTheDocument());
    expect(container.querySelector(`img[src="${IMAGE_URL}"]`)).not.toBeNull();

    // And it survives the swap for the server's row.
    release();
    await waitFor(() => expect(sentBody).not.toBeNull());
    expect(sentBody!.attachments).toEqual([{ uploadId: UPLOAD_ID }]);
    await waitFor(() => expect(container.querySelector(`img[src="${IMAGE_URL}"]`)).not.toBeNull());
  });

  it("reaches the request from the reply box", async () => {
    const { container } = renderWithClient(
      <CommentComposer postId={1} parentId={42} groupId={1} currentUserId={1} />
    );

    const editor = container.querySelector(".theta-rich-text-input") as HTMLElement;
    editor.textContent = "Og her";
    fireEvent.input(editor);

    await attachImage(container);

    const send = screen.getByLabelText("Send svar") as HTMLButtonElement;
    await waitFor(() => expect(send.disabled).toBe(false));
    fireEvent.click(send);

    await waitFor(() => expect(sentBody).not.toBeNull());
    expect(sentBody!.attachments).toEqual([{ uploadId: UPLOAD_ID }]);
  });
});
