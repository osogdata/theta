import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { act, render, screen, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { Suspense, type ReactNode } from "react";
import GalleryPage from "../page";

/**
 * The gallery shows video, and a clip must not shift the lightbox (OSO-477).
 *
 * The page asked the attachments endpoint for `kind=image`, so every clip in
 * the group was missing from the gallery even though the post it hangs off
 * plays it fine. Letting video in created the second half of that bug: the
 * lightbox held IMAGES ONLY, so a tile's index in the grid stopped being its
 * index in the lightbox as soon as a clip sorted between two pictures — and
 * the stopgap was to send a clip to its post instead of opening it.
 *
 * OSO-493 removed both halves: the lightbox plays video, so there is one list
 * and the two indices cannot drift apart again. What these tests now guard is
 * that the single list stays single.
 */

vi.mock("next/navigation", () => ({
  usePathname: () => "/grupper/alfa/medier",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

const meta = { requestId: "req_test" };
const page = { nextCursor: null, prevCursor: null, hasMore: false };

const author = {
  id: 1,
  name: "Ida",
  avatar: { small: null, medium: null, large: null },
};

function attachment(
  id: number,
  kind: "image" | "video",
  extra: Record<string, unknown> = {},
) {
  return {
    id,
    uploadId: id,
    kind,
    position: 0,
    // A gallery tile is a picture of a file, so every fixture row is one the
    // store can serve; `readyAttachments` drops the rest (OSO-490).
    status: "ready",
    url: `https://example.test/${id}.${kind === "video" ? "mp4" : "jpg"}`,
    renditions:
      kind === "image"
        ? { thumb: `https://example.test/${id}-thumb.jpg`, grid: `https://example.test/${id}-grid.jpg` }
        : null,
    posterUrl: kind === "video" ? `https://example.test/${id}-poster.jpg` : null,
    filename: `fil-${id}.${kind === "video" ? "mp4" : "jpg"}`,
    contentType: null,
    filesize: 1024,
    width: 100,
    height: 100,
    postId: 900 + id,
    postTitle: null,
    createdAt: "2024-01-01T00:00:00.000Z",
    author,
    ...extra,
  };
}

/** Newest first, and the clip sits BETWEEN the two pictures on purpose. */
const rows = [
  attachment(1, "image"),
  attachment(2, "video"),
  // The poster of a clip uploaded before the transcoder landed 404s rather
  // than being null — the backfill was dropped (OSO-426, slice 8).
  attachment(3, "video", { posterUrl: null }),
  attachment(4, "image"),
];

function group() {
  return {
    id: 1,
    slug: "alfa",
    name: "Alfa",
    description: null,
    privacyLevel: "public_group",
    welcomeGreeting: null,
    requiresApproval: false,
    applicationQuestions: [],
    memberCount: 3,
    memberCountBasis: "live",
    coverImageUrl: null,
    baseLocation: null,
    parentGroup: null,
    ancestors: [],
    depth: 1,
    audience: null,
    subGroupCount: 0,
    moderationMode: "flag_mode",
    allowAnonymousPosts: false,
    customEmojisEnabled: false,
    customEmojisWhoCanAdd: "admins_only",
    documentsWhoCanUpload: "moderators_only",
    whoCanInvite: "admins",
    documentCount: 0,
    customEmojiCount: 0,
    isFavourite: false,
    unreadCount: 0,
    hiddenTabs: null,
    viewerMembership: {
      status: "active",
      role: "admin",
      isFavourite: false,
      showWelcome: false,
    },
    can: {
      readContent: true,
      createPost: true,
      comment: true,
      react: true,
      join: false,
      leave: true,
      moderate: true,
      administer: true,
    },
    pendingCounts: null,
    createdAt: "2024-01-01T00:00:00.000Z",
  };
}

/** What `kind` the page actually asked for — the bug was `kind=image`. */
let askedKind: string | null = "unset";

const server = setupServer(
  http.get("*/api/v1/groups/alfa", () => HttpResponse.json({ data: group(), meta })),
  http.get("*/api/v1/groups/alfa/attachments", ({ request }) => {
    askedKind = new URL(request.url).searchParams.get("kind");
    return HttpResponse.json({ data: rows, page, meta });
  }),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());

async function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  }
  // `use(params)` suspends until the promise settles, as it does in the App
  // Router, so the first commit has to be awaited.
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <GalleryPage params={Promise.resolve({ slug: "alfa" })} />
      </Suspense>,
      { wrapper: Wrapper },
    );
  });
}

describe("the group's media gallery", () => {
  it("asks for every kind, and opens a clip here instead of sending it to its post", async () => {
    await renderPage();

    // No `kind` at all: the endpoint's own default is images AND video.
    expect(askedKind).toBeNull();

    // A BUTTON, NOT A LINK (OSO-493). The tile used to navigate to the post,
    // because the lightbox could not play video; it can, so the clip opens
    // where the reader clicked it.
    const clip = await screen.findByRole("button", { name: /fil-2\.mp4/ });
    expect(clip.getAttribute("href")).toBeNull();
    // The transcode job's still is the tile.
    const poster = clip.querySelector('img[src="https://example.test/2-poster.jpg"]');
    expect(poster).not.toBeNull();

    // A clip with no still is still a tile, not a broken image — whether the
    // still is absent...
    const posterless = await screen.findByRole("button", { name: /fil-3\.mp4/ });
    expect(posterless.querySelector("img")).toBeNull();

    // ...or 404s, which is what a video from before the transcoder actually
    // does (OSO-426 dropped the backfill).
    fireEvent.error(poster!);
    expect(clip.querySelector("img")).toBeNull();
  });

  it("opens the tile that was clicked, now that tiles and lightbox share one list", async () => {
    await renderPage();

    // Tiles are attachment order: picture, clip, clip, picture. The two used to
    // be indexed separately — the grid over all four, the lightbox over the two
    // pictures — so the fourth tile opened the wrong one (OSO-477). One list
    // means the fourth tile is the fourth item, by construction.
    const tiles = await screen.findAllByRole("button");
    fireEvent.click(tiles[3]!);

    // The full-size URL only ever appears in the lightbox — the grid tiles
    // draw the `grid` rendition.
    expect(
      document.querySelector('img[src="https://example.test/4.jpg"]'),
    ).not.toBeNull();
  });

  it("plays the clip that was clicked, rather than the picture beside it", async () => {
    await renderPage();

    const tiles = await screen.findAllByRole("button");
    fireEvent.click(tiles[1]!);

    const video = document.querySelector("video");
    expect(video).not.toBeNull();
    expect(video!.getAttribute("src")).toBe("https://example.test/2.mp4");
  });
});
