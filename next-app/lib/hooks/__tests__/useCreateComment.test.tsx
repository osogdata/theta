import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useComments } from "../useComments";
import { useCreateComment } from "../useCreateComment";
import { useCurrentUser } from "../useCurrentUser";
import { __resetLocalComments } from "@/lib/thread";
import { __resetOwnComments, ownCommentIds } from "@/lib/ownComments";

/**
 * THE TEST THAT WOULD HAVE CAUGHT OSO-563
 *
 * A reply written in the feed reached the database on the first try and then
 * stayed invisible until a reload. Nothing was slow and nothing 500ed: the
 * write invalidated `["v1","comments", id]`, which has no observer in a feed,
 * and `["v1","comment-replies", id]`, which was disabled — while the query
 * that actually rendered the comments was never told at all and its poll stops
 * once a second page has been loaded.
 *
 * So the case below is the shape of the bug, not the shape of the fix: the
 * thread is SEEDED and NOT LIVE, polling is off, and nothing is invalidated.
 * A comment must be on screen anyway. Any future change that goes back to
 * asking the server for the thread it was just handed fails here.
 */

const server = setupServer();
const meta = { requestId: "req_test" };
const ROOT = 8123;

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  __resetLocalComments();
  __resetOwnComments();
});
afterAll(() => server.close());

function wrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchInterval: false } },
  });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

const me = {
  data: {
    id: 7,
    name: "Test Bruger",
    avatar: { small: "/a/24.png", medium: "/a/48.png", large: "/a/96.png" },
    can: { administerSite: false },
  },
  meta,
};

/**
 * The route answers the created comment the way the real one does: read back
 * through the thread's own assembly as the ROOT of what was asked for, so
 * `parentId` is null and `depth` is 0 wherever it actually sits. Placing it is
 * the client's job precisely because of this.
 */
function createRoute(id: number) {
  return http.post("/api/v1/posts/:parent/comments", () =>
    HttpResponse.json({
      data: { id, parentId: null, depth: 0, bodyHtml: "<p>fra serveren</p>" },
      meta,
    }),
  );
}

const preview = (id: number, parentId: number) =>
  ({ id, parentId, bodyHtml: `<p>#${id}</p>` }) as never;

function useCardWithComposer(postedTo: number) {
  const thread = useComments(ROOT, {
    seed: [preview(11, ROOT), preview(12, 11)],
    live: false,
  });
  const write = useCreateComment({ rootPostId: ROOT, postedTo });
  // The placeholder is drawn from `GET /me`, so a composer that has not got a
  // viewer yet draws nothing. In the app the box is behind `currentUser &&
  // can.comment` and cannot be reached before then; here it has to be waited
  // for.
  return { thread, write, viewer: useCurrentUser().data };
}

/** Seeded thread on screen, viewer loaded — the state a composer renders in. */
async function ready(result: { current: ReturnType<typeof useCardWithComposer> }) {
  await waitFor(() => {
    expect(result.current.thread.data).toHaveLength(2);
    expect(result.current.viewer).toBeTruthy();
  });
}

describe("writing a comment into a seeded, unpolled thread", () => {
  it("shows a reply without a refetch, nested under the comment it answers", async () => {
    server.use(http.get("/api/v1/me", () => HttpResponse.json(me)), createRoute(13));

    const { result } = renderHook(() => useCardWithComposer(11), { wrapper: wrapper() });
    await ready(result);

    await act(async () => {
      await result.current.write.mutateAsync({ bodyMarkdown: "et svar", attachments: [] });
    });

    await waitFor(() =>
      expect(result.current.thread.data?.map((c) => [c.id, c.parentId, c.depth])).toEqual([
        [11, null, 0],
        [12, 11, 1],
        [13, 11, 1],
      ]),
    );
  });

  it("draws the comment before the server has answered, and keeps the server's row", async () => {
    let release: (() => void) | null = null;
    server.use(
      http.get("/api/v1/me", () => HttpResponse.json(me)),
      http.post("/api/v1/posts/:parent/comments", async () => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return HttpResponse.json({
          data: { id: 13, parentId: null, depth: 0, bodyHtml: "<p>fra serveren</p>" },
          meta,
        });
      }),
    );

    const { result } = renderHook(() => useCardWithComposer(ROOT), { wrapper: wrapper() });
    await ready(result);

    act(() => {
      result.current.write.mutate({ bodyMarkdown: "min <b>tekst</b>", attachments: [] });
    });

    // The placeholder, while the request is still in flight.
    await waitFor(() => expect(result.current.thread.data).toHaveLength(3));
    const optimistic = result.current.thread.data!.at(-1)!;
    expect(optimistic.id).toBeLessThan(0);
    // The text the user typed, with its tags defused: a placeholder never
    // renders what somebody typed as markup.
    expect(optimistic.bodyHtml).toBe("<p>min &lt;b&gt;tekst&lt;/b&gt;</p>\n");
    // Nothing is offered on a row whose id no route can answer for (D11).
    expect(Object.values(optimistic.can)).not.toContain(true);

    await act(async () => {
      release!();
      await vi.waitFor(() => expect(result.current.write.isSuccess).toBe(true));
    });

    // One row, not two: the placeholder is replaced by the server's own.
    expect(result.current.thread.data).toHaveLength(3);
    expect(result.current.thread.data!.at(-1)).toMatchObject({
      id: 13,
      bodyHtml: "<p>fra serveren</p>",
    });
  });

  /**
   * The placeholder is formatted as the server will format it, so a comment
   * with bold, a list or a second line does not show its raw markdown for the
   * round trip and then change (2026-12-07).
   */
  it("draws the placeholder formatted, not as the raw markdown typed", async () => {
    server.use(
      http.get("/api/v1/me", () => HttpResponse.json(me)),
      http.post("/api/v1/posts/:parent/comments", () => new Promise<never>(() => {})),
    );
    const { result } = renderHook(() => useCardWithComposer(ROOT), { wrapper: wrapper() });
    await ready(result);

    act(() => {
      result.current.write.mutate({
        bodyMarkdown: "**fed** og _skrå_\nanden linje\n\n- et punkt\n\n<script>x</script>",
        attachments: [],
      });
    });

    await waitFor(() => expect(result.current.thread.data).toHaveLength(3));
    const html = result.current.thread.data!.at(-1)!.bodyHtml;
    expect(html).toContain("<strong>fed</strong> og <em>skrå</em><br>");
    expect(html).toContain("<ul>\n<li>et punkt</li>\n</ul>");
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(html).not.toContain("<script>");
  });

  it("draws a mention by the name its chip showed, not as its raw id", async () => {
    server.use(
      http.get("/api/v1/me", () => HttpResponse.json(me)),
      http.post("/api/v1/posts/:parent/comments", () => new Promise<never>(() => {})),
    );
    const { result } = renderHook(() => useCardWithComposer(ROOT), { wrapper: wrapper() });
    await ready(result);

    act(() => {
      result.current.write.mutate({
        bodyMarkdown: "@[239028854621247] hej",
        attachments: [],
        mentionLabels: new Map([["239028854621247", "John Doe"]]),
      });
    });

    await waitFor(() => expect(result.current.thread.data).toHaveLength(3));
    const html = result.current.thread.data!.at(-1)!.bodyHtml;
    expect(html).toContain('data-user-id="239028854621247">@John Doe</a> hej');
    expect(html).not.toContain("@[");
  });

  /**
   * OSO-646: A COMMENT IS GUARANTEED VISIBLE TO ITS OWN AUTHOR ON SIGHT.
   *
   * The default-visibility rule (first 3, or unread) would otherwise fold a
   * 4th+ comment behind a gap button the instant it's written — which reads
   * as "did that not send?" to the one person who just watched it appear.
   * `markOwnComment` runs from this hook alone, so both the tempId (while
   * the request is in flight) and the server's own id (once it lands) must
   * show up in `ownCommentIds()` — the set `CommentThread`/`CommentItem`
   * merge into their guaranteed-visible computation.
   */
  it("marks both the placeholder id and the server's id as the viewer's own", async () => {
    let release: (() => void) | null = null;
    server.use(
      http.get("/api/v1/me", () => HttpResponse.json(me)),
      http.post("/api/v1/posts/:parent/comments", async () => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return HttpResponse.json({
          data: { id: 13, parentId: null, depth: 0, bodyHtml: "<p>fra serveren</p>" },
          meta,
        });
      }),
    );

    const { result } = renderHook(() => useCardWithComposer(ROOT), { wrapper: wrapper() });
    await ready(result);

    act(() => {
      result.current.write.mutate({ bodyMarkdown: "mit eget svar", attachments: [] });
    });

    await waitFor(() => expect(result.current.thread.data).toHaveLength(3));
    const tempId = result.current.thread.data!.at(-1)!.id as number;
    expect(ownCommentIds().has(tempId)).toBe(true);
    expect(ownCommentIds().has(13)).toBe(false);

    await act(async () => {
      release!();
      await vi.waitFor(() => expect(result.current.write.isSuccess).toBe(true));
    });

    expect(ownCommentIds().has(13)).toBe(true);
  });

  it("takes the placeholder back out when the write is refused", async () => {
    server.use(
      http.get("/api/v1/me", () => HttpResponse.json(me)),
      http.post("/api/v1/posts/:parent/comments", () =>
        HttpResponse.json(
          { error: { code: "bodyEmpty", message: "Kommentaren er tom." }, meta },
          { status: 422 },
        ),
      ),
    );

    const { result } = renderHook(() => useCardWithComposer(ROOT), { wrapper: wrapper() });
    await ready(result);

    await act(async () => {
      await result.current.write
        .mutateAsync({ bodyMarkdown: "nej", attachments: [] })
        .catch(() => undefined);
    });

    await waitFor(() => expect(result.current.thread.data).toHaveLength(2));
  });
});

describe("a refused comment", () => {
  it("hands back the text and the attachments it was given", async () => {
    server.use(
      http.get("/api/v1/me", () => HttpResponse.json(me)),
      http.post("/api/v1/posts/:parent/comments", () =>
        HttpResponse.json(
          { error: { code: "bodyEmpty", message: "Kommentaren er tom." }, meta },
          { status: 422 },
        ),
      ),
    );

    const { result } = renderHook(() => useCardWithComposer(ROOT), { wrapper: wrapper() });
    await ready(result);

    await act(async () => {
      await result.current.write
        .mutateAsync({ bodyMarkdown: "nej", attachments: [{ uploadId: 5 as never }] })
        .catch(() => undefined);
    });

    // The hook's own contract: it reports the refusal rather than swallowing
    // it, so the composer can put the box back the way the author left it.
    await waitFor(() => expect(result.current.write.isError).toBe(true));
    expect(result.current.thread.data).toHaveLength(2);
  });
});

/**
 * ============================================================================
 * THE PLACEHOLDER'S `publishedAt` IS ASKED FOR, NOT GUESSED — OSO-490
 * ============================================================================
 *
 * `null` renders the row muted, with no reactions and a line about the video,
 * which is the wrong guess for the ordinary comment this placeholder mostly
 * is — so it is born published. But the composer no longer waits for a
 * transcode, so a comment CAN be sent with a clip still encoding, and there
 * the server's row comes back `null`: guessing published would draw it
 * undimmed and interactive and then flip it a round trip later.
 *
 * The tray knows which case it is, so `optimisticPublishedAt` reads it.
 */
describe("a comment sent with a video still encoding", () => {
  const encodingTray = [
    {
      id: "t1",
      uploadId: 77,
      kind: "video" as const,
      name: "klip.mp4",
      status: "processing" as const,
      url: "blob:klip",
    },
  ];

  it("draws the placeholder as unpublished, matching what the server will say", async () => {
    let release: (() => void) | null = null;
    server.use(
      http.get("/api/v1/me", () => HttpResponse.json(me)),
      http.post("/api/v1/posts/:parent/comments", async () => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return HttpResponse.json({
          data: { id: 13, parentId: null, depth: 0, bodyHtml: "<p>fra serveren</p>" },
          meta,
        });
      }),
    );

    const { result } = renderHook(() => useCardWithComposer(ROOT), { wrapper: wrapper() });
    await ready(result);

    act(() => {
      result.current.write.mutate({
        bodyMarkdown: "se her",
        attachments: [{ uploadId: 77 as never }],
        trayAttachments: encodingTray,
      });
    });

    await waitFor(() =>
      expect(
        result.current.thread.data?.find((c) => c.id < 0)?.publishedAt,
      ).toBeNull(),
    );

    release!();
  });

  it("draws an ordinary comment as published", async () => {
    let release: (() => void) | null = null;
    server.use(
      http.get("/api/v1/me", () => HttpResponse.json(me)),
      http.post("/api/v1/posts/:parent/comments", async () => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return HttpResponse.json({
          data: { id: 13, parentId: null, depth: 0, bodyHtml: "<p>fra serveren</p>" },
          meta,
        });
      }),
    );

    const { result } = renderHook(() => useCardWithComposer(ROOT), { wrapper: wrapper() });
    await ready(result);

    act(() => {
      result.current.write.mutate({ bodyMarkdown: "bare tekst", attachments: [] });
    });

    await waitFor(() =>
      expect(
        result.current.thread.data?.find((c) => c.id < 0)?.publishedAt,
      ).not.toBeNull(),
    );

    release!();
  });
});
