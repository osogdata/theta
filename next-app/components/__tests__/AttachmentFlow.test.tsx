import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PostCard as V1PostCard } from "@theta/api-client";
import { PostComposer } from "../PostComposer";
import { PostCard } from "../PostCard";

/**
 * ONE FILE, FROM THE COMPOSER TO THE CARD — OSO-437, and the MP3 after it
 *
 * THE BUG NOBODY'S TEST COULD SEE. Attaching a video in the composer produced
 * a post with the text and no video at all. Every piece had a test and every
 * piece passed: `useAttachments` uploaded the file, the request carried the id,
 * the server wrote a row, `RichContent` rendered a `<video>` when it was handed
 * one. What nothing exercised was the JOIN between them — the composer sends
 * `[{ uploadId }]` and nothing else, the server filled the missing `kind` with
 * `"image"`, and `videoAttachments()` filters on `kind === "video"`, so the
 * file was written, stored, served and then dropped by the renderer.
 *
 * AND THEN AN MP3 DID THE SAME THING, one link further along. The kind was
 * right this time — the server answers `audio` — but `PostCard` and
 * `CommentItem` read `imageAttachments` and `videoAttachments` and nothing
 * else, so the row was written, stored, served, classified correctly and
 * still drawn by nobody. Only `MessageBubble` had ever rendered one, which is
 * why the report read "works in beskeder". `AttachedFiles` is the renderer
 * all three share now.
 *
 * So these tests are deliberately end to end for one file: pick it, watch what
 * the composer PUTS ON THE WIRE, and render the document that comes back from
 * it. The server half of the same chain — the request producing a row that
 * says `video` or `audio` — is pinned in `backend/test/attachment-kind.test.ts`
 * against a real database; the handler below stands in for it here, applying
 * the rule the server now applies: THE UPLOAD RECORD DECIDES, not the request.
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

/** Where the store serves a finished file from — one shape for every kind. */
const urlFor = (filename: string) => `https://cdn.example.com/${filename}`;

const VIDEO_URL = urlFor("klip.mp4");
const AUDIO_URL = urlFor("stemme.mp3");

/** The `uploads` rows this fake server knows about, by id. */
const uploads = new Map<
  number,
  {
    id: number;
    filename: string;
    url: string;
    contentType: string;
    width: number | null;
    height: number | null;
  }
>();

/** What the composer actually sent, captured for the assertions below. */
let sentBody: { attachments?: unknown } | null = null;

/**
 * The server's rule, restated in one line because that is all it is: an
 * attachment's kind comes from the upload's own record. A request field cannot
 * change it — which is why the composer does not send one.
 */
function kindOf(contentType: string): V1PostCard["attachments"][number]["kind"] {
  if (contentType.startsWith("image/")) return "image";
  if (contentType.startsWith("video/")) return "video";
  if (contentType.startsWith("audio/")) return "audio";
  return "file";
}

const server = setupServer(
  // The mention autocomplete lists the group's members when the editor mounts.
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
  // `POST /uploads` — the file is stored and classified here, once, and this
  // is the record everything downstream reads. It answers from the FILE IT WAS
  // GIVEN rather than a fixed row, because the whole point of these tests is
  // that a different file takes a different path through the renderers.
  http.post("/api/v1/uploads", async ({ request }) => {
    const file = (await request.formData()).get("file") as File;
    // Dimensions belong to a raster image or a video and to nothing else — an
    // MP3 has none, and a fake server that invented some would let a renderer
    // that reads them pass here and fail in the real thing.
    const sized = file.type.startsWith("video/") || file.type.startsWith("image/");
    const row = {
      id: 77,
      filename: file.name,
      url: urlFor(file.name),
      contentType: file.type,
      width: sized ? 1920 : null,
      height: sized ? 1080 : null,
    };
    uploads.set(row.id, row);
    return HttpResponse.json(
      {
        data: {
          ...row,
          filesize: 4096,
          renditions: null,
          status: "ready",
          scope: { type: "group", id: 1 },
          createdAt: new Date().toISOString(),
          expiresUnusedAt: null,
        },
        meta,
      },
      { status: 201 }
    );
  }),
  http.post("/api/v1/groups/:ref/posts", async ({ request }) => {
    const body = (await request.json()) as {
      bodyMarkdown: string;
      attachments?: { uploadId: number }[];
    };
    sentBody = body;

    return HttpResponse.json(
      { data: makePost(body), meta },
      { status: 201 }
    );
  })
);

/** The document the server answers with — attachments classified from the rows. */
function makePost(body: {
  bodyMarkdown: string;
  attachments?: { uploadId: number }[];
}): V1PostCard {
  return {
    id: 1,
    group: { id: 1, name: "Test Group", slug: "test-group" },
    author: {
      id: 1,
      name: "Test User",
      avatar: { small: "", medium: "", large: "" },
    },
    authorAffiliation: null,
    isAnonymous: false,
    anonymousAuthorRef: null,
    title: null,
    // The server's empty body is `""`, not `<p></p>` (a picture-only post, OSO-1189).
    bodyHtml: body.bodyMarkdown ? `<p>${body.bodyMarkdown}</p>` : "",
    excerpt: body.bodyMarkdown,
    attachments: (body.attachments ?? []).map((a, index) => {
      const upload = uploads.get(a.uploadId)!;
      return {
        id: index + 1,
        uploadId: upload.id,
        kind: kindOf(upload.contentType),
        position: index,
        // The upload above answers `ready`, so the post that comes back
        // carries a playable row (OSO-490). The still-encoding case is
        // slice 4's.
        status: "ready",
        url: upload.url,
        renditions: null,
        filename: upload.filename,
        contentType: upload.contentType,
        filesize: 4096,
        width: upload.width,
        height: upload.height,
      };
    }),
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
    can: {
      edit: false,
      delete: false,
      hide: false,
      unhide: false,
      react: true,
      comment: true,
      flag: false,
    },
    permalink: "/grupper/test-group/opslag/1",
  } as unknown as V1PostCard;
}

beforeAll(() => {
  server.listen();
  // The tray previews a picked file from an object URL, which jsdom has no
  // implementation of; without it the video never reaches the tray at all.
  if (!("createObjectURL" in URL)) {
    Object.defineProperty(URL, "createObjectURL", { value: () => "blob:klip", writable: true });
    Object.defineProperty(URL, "revokeObjectURL", { value: () => {}, writable: true });
  }
});
afterEach(() => {
  server.resetHandlers();
  uploads.clear();
  sentBody = null;
  localStorage.clear();
});
afterAll(() => server.close());

function renderComposer() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <PostComposer groupId={1} groupSlug="test-group" allowAnonymous={false} />
    </QueryClientProvider>
  );
}

function renderCard(post: V1PostCard) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <PostCard post={post} />
    </QueryClientProvider>
  );
}

describe("a video attached in the composer", () => {
  it("is sent as an upload id, and comes back as a post that plays it", async () => {
    renderComposer();

    fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));

    const editor = document.querySelector(".theta-rich-text-input") as HTMLElement;
    editor.textContent = "Se lige det her";
    fireEvent.input(editor);

    // The dialog is a portal, so these live on `document`, not in the render
    // container.
    const picker = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(picker, {
      target: { files: [new File(["bytes"], "klip.mp4", { type: "video/mp4" })] },
    });

    // The tray draws a video as a muted still, and "Opret opslag" stays
    // disabled until the upload has an id to send.
    await waitFor(() => expect(document.querySelector("video")).not.toBeNull());
    const submit = screen
      .getAllByText("Slå op")
      .filter((el) => el.tagName === "BUTTON")[0] as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));

    fireEvent.click(submit);
    await waitFor(() => expect(sentBody).not.toBeNull());

    /**
     * THE REQUEST, EXACTLY. An id and nothing else — no `kind`, because the
     * tray has three kinds where the wire has four and `File.type` is the
     * operating system's guess. This assertion is the one that mattered: the
     * old server read `kind` and defaulted the absent one to `"image"`, so
     * "the composer sends only ids" and "a video renders" could not both be
     * true, and nothing in either half was wrong on its own.
     */
    expect(sentBody!.attachments).toEqual([{ uploadId: 77 }]);

    // And the document that came back — the one the feed renders — plays it.
    const post = makePost(sentBody as { bodyMarkdown: string; attachments: { uploadId: number }[] });
    expect(post.attachments[0]!.kind).toBe("video");

    const card = renderCard(post);
    const player = card.container.querySelector("video");
    expect(player).not.toBeNull();
    expect(player!.getAttribute("src")).toBe(VIDEO_URL);
    // Not a gallery cell either: a video has no renditions to build one from,
    // so a card that files it as an image renders a broken tile instead.
    expect(
      Array.from(card.container.querySelectorAll("img")).map((img) => img.getAttribute("src"))
    ).not.toContain(VIDEO_URL);
  });
});

describe("an MP3 attached in the composer", () => {
  it("is sent as an upload id, and comes back as a post that plays it", async () => {
    renderComposer();

    fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));

    const editor = document.querySelector(".theta-rich-text-input") as HTMLElement;
    editor.textContent = "Hør lige her";
    fireEvent.input(editor);

    const picker = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(picker, {
      target: { files: [new File(["bytes"], "stemme.mp3", { type: "audio/mpeg" })] },
    });

    // The tray has no `audio` kind — `kindForFile` reads `File.type` and files
    // anything that is not an image or a video as `file` — so an MP3 waits in
    // it as a named chip, and that is the right picture while composing.
    await waitFor(() => expect(screen.getAllByText("stemme.mp3").length).toBeGreaterThan(0));
    const submit = screen
      .getAllByText("Slå op")
      .filter((el) => el.tagName === "BUTTON")[0] as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));

    fireEvent.click(submit);
    await waitFor(() => expect(sentBody).not.toBeNull());

    // The same request shape as a video's: an id, and no claim about what it
    // is. The tray's own word would have been `file` here and the server's is
    // `audio`, which is exactly why the server does not read it.
    expect(sentBody!.attachments).toEqual([{ uploadId: 77 }]);

    const post = makePost(sentBody as { bodyMarkdown: string; attachments: { uploadId: number }[] });
    expect(post.attachments[0]!.kind).toBe("audio");

    /**
     * THE ASSERTION THE BUG WOULD HAVE FAILED. The row above was already
     * correct before the fix — classified `audio`, carried on the document,
     * handed to the card — and the card drew the text and nothing else. So
     * this is not about the kind; it is about there being a renderer for it.
     *
     * `AudioPlayer` has no `<audio>` in the tree to query: it drives an
     * `new Audio(src)` it owns and draws its own transport, and the ONE thing
     * a "the player is mounted" assertion must still pin is that the file's
     * url reached it — a card that drew the chrome around nothing would look
     * identical here. So the constructor is what is watched.
     */
    const played: string[] = [];
    const RealAudio = window.Audio;
    class SpyAudio extends RealAudio {
      constructor(src?: string) {
        super(src);
        if (src) played.push(src);
      }
    }
    vi.stubGlobal("Audio", SpyAudio);
    try {
      const card = renderCard(post);
      expect(card.getByLabelText("Afspil")).toBeTruthy();
      expect(card.getByText("stemme.mp3")).toBeTruthy();
      expect(played).toContain(AUDIO_URL);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("is a chip on a post that carries a PDF instead", async () => {
    // Same renderer, other branch: `file` is everything `audio` is not, and it
    // was dropped from a post by the same missing list.
    uploads.set(77, {
      id: 77,
      filename: "referat.pdf",
      url: urlFor("referat.pdf"),
      contentType: "application/pdf",
      width: null,
      height: null,
    });
    const post = makePost({ bodyMarkdown: "Referatet", attachments: [{ uploadId: 77 }] });
    expect(post.attachments[0]!.kind).toBe("file");

    const card = renderCard(post);
    const link = card.getByLabelText("Åbn referat.pdf") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe(urlFor("referat.pdf"));
  });
});

describe("a picture with no text (OSO-1189)", () => {
  it("may be posted on its own, and comes back as a card with only the picture", async () => {
    renderComposer();

    fireEvent.click(screen.getByText("Lav et nyt opslag i gruppen"));

    const picker = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(picker, {
      target: { files: [new File(["bytes"], "have.jpg", { type: "image/jpeg" })] },
    });

    // No text and no poll: the picture alone enables "Slå op", once uploaded.
    const submit = screen
      .getAllByText("Slå op")
      .filter((el) => el.tagName === "BUTTON")[0] as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));

    fireEvent.click(submit);
    await waitFor(() => expect(sentBody).not.toBeNull());
    expect(sentBody).toMatchObject({ bodyMarkdown: "", attachments: [{ uploadId: 77 }] });

    const card = renderCard(makePost(sentBody as { bodyMarkdown: string; attachments: { uploadId: number }[] }));
    expect(
      Array.from(card.container.querySelectorAll("img")).some((img) => img.getAttribute("src")?.includes("have.jpg"))
    ).toBe(true);
    expect(card.container.textContent).not.toContain("undefined");
  });
});
