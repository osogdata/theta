import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ThetaError, type Page } from "@theta/api-client";
import type { Message } from "@/lib/api/messages";

/**
 * The tiling under `useConversationThread`, exercised through the one function
 * it talks to. `getMessages` is stubbed rather than served over MSW because
 * what is under test is WHICH RANGE each request names — `?after=`, `?limit=`
 * and `?ifChanged=` — which is a property of the call, not of the transport.
 */
const { getMessagesMock } = vi.hoisted(() => ({ getMessagesMock: vi.fn() }));

vi.mock("@/lib/api/messages", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/messages")>()),
  getMessages: getMessagesMock,
}));

import {
  conversationMessagesKey,
  useConversationThread,
} from "../useConversation";
import { applyReactionToCaches } from "../usePostReaction";
import { applyRsvpToCards } from "../useEvents";

function makeMessage(id: number, url = "/api/v1/media/1/card?exp=1&sig=a"): Message {
  return {
    id: id as Message["id"],
    conversationId: 1 as Message["conversationId"],
    kind: "regular",
    post: null,
    actionCode: null,
    actionText: null,
    sharedBy: null,
    importedAuthorName: null,
    call: null,
    author: null,
    bodyHtml: `<p>${id}</p>`,
    bodyMarkdown: null,
    bodyFormat: 1,
    bodyBlocks: null,
    createdAt: "2026-01-01T10:00:00Z",
    publishedAt: "2026-01-01T10:00:00Z",
    updatedAt: "2026-01-01T10:00:00Z",
    editedAt: null,
    replyToMessageId: null,
    replyTo: null,
    reactions: [],
    attachments: [
      {
        id: (id * 100) as Message["attachments"][number]["id"],
        uploadId: (id * 100) as Message["attachments"][number]["uploadId"],
        kind: "image",
        position: 0,
        // Ready: the signed url below is the point of the fixture (OSO-490).
        status: "ready",
        filename: "foto.jpg",
        contentType: "image/jpeg",
        filesize: 1,
        // The whole reason an attachment appears in this fixture: a protected
        // -tier URL, signed and time-limited.
        url,
        renditions: null,
        posterUrl: null,
        hlsUrl: null,
        width: 100,
        height: 100,
        durationSeconds: null,
        waveform: null,
        unplayable: false,
        altText: null,
      },
    ],
    isMine: false,
    can: { react: true, quote: true, delete: false, edit: false },
  };
}

function page(ids: number[], extra: Partial<Page<Message>> = {}): Page<Message> {
  return {
    items: ids.map((id) => makeMessage(id)),
    nextCursor: null,
    prevCursor: null,
    hasMore: false,
    ...extra,
  };
}

function fetched(p: Page<Message>, state = "s") {
  return { unchanged: false as const, data: p, state, pollAfterMs: 1000 };
}

function unchanged(state: string) {
  return { unchanged: true as const, state, pollAfterMs: 1000 };
}

/** Every `getMessages` call's query object, in order. */
function calls() {
  return getMessagesMock.mock.calls.map((c) => c[1]);
}

let queryClient: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

/**
 * One poll tick, driven explicitly so nothing depends on a timer.
 *
 * The second flush is not decoration: react-query batches its observer
 * notifications onto a `setTimeout(0)`, so `refetchQueries` resolving is the
 * fetch finishing — not yet the render that puts the answer in
 * `result.current`.
 */
async function tick() {
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: conversationMessagesKey(1) });
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function ids(messages: Message[]) {
  return messages.map((m) => m.id);
}

beforeEach(() => {
  getMessagesMock.mockReset();
  // A plausible server for anything a test did not queue: a conditional read
  // answers `unchanged` with the token it was sent, an unconditional one
  // answers an empty range. A test that forgets a tick's request therefore
  // sees a quiet thread rather than a crash inside the queryFn.
  getMessagesMock.mockImplementation(
    async (_id: number, init: { ifChanged?: string } = {}) =>
      init.ifChanged ? unchanged(init.ifChanged) : fetched(page([]), "empty"),
  );
  queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchInterval: false },
      mutations: { retry: false },
    },
  });
});

async function openThread(first = fetched(page([40, 41, 42]), "s1")) {
  getMessagesMock.mockResolvedValueOnce(first);
  const view = renderHook(() => useConversationThread(1), { wrapper });
  await waitFor(() => expect(view.result.current.messages.length).toBeGreaterThan(0));
  return view;
}

describe("the thread poll is anchored", () => {
  it("reads the newest window unanchored ONCE, then only by `?after=`", async () => {
    const { result } = await openThread();
    expect(calls()[0]).toEqual({ limit: 50 });

    getMessagesMock.mockResolvedValueOnce(unchanged("s1"));
    await tick();

    // The anchor is the id BEFORE the oldest message held, so the range is
    // stable: the same request names the same messages every tick.
    expect(calls()[1]).toEqual({ after: 39, limit: 50, ifChanged: "s1" });
    expect(ids(result.current.messages)).toEqual([40, 41, 42]);
  });

  it("pages forward instead of dropping the thread when a burst overruns one window", async () => {
    // The tab was hidden over lunch: the poll was paused and more than a full
    // window arrived. The old code detected the hole by noticing the new
    // window started above everything it held, and "repaired" it by throwing
    // the whole loaded thread away.
    const { result } = await openThread();

    getMessagesMock
      .mockResolvedValueOnce(fetched(page([40, 41, 42], { hasMore: true }), "s2"))
      .mockResolvedValueOnce(fetched(page([43, 44, 45], { hasMore: true }), "s3"))
      .mockResolvedValueOnce(fetched(page([46, 47]), "s4"))
      // The same tick also sweeps one older tile; it has not moved.
      .mockResolvedValueOnce(unchanged("s2"));
    await tick();

    // The follow-ups are anchored on the last id actually held, so nothing can
    // fall between two of them however long the gap was.
    expect(calls()[2]).toEqual({ after: 42, limit: 50 });
    expect(calls()[3]).toEqual({ after: 45, limit: 50 });
    expect(ids(result.current.messages)).toEqual([40, 41, 42, 43, 44, 45, 46, 47]);
  });

});

describe("a conversation that is gone", () => {
  it("stops the poll on a 404: asked again, it stays the answer", async () => {
    await openThread();
    const query = queryClient.getQueryCache().find({ queryKey: conversationMessagesKey(1) })!;
    // The observer's options, as the hook passed them: the interval is a function of the query.
    const { refetchInterval: interval } = query.options as unknown as { refetchInterval: (q: typeof query) => number | false };
    expect(interval(query)).toBe(1000);
    getMessagesMock.mockRejectedValueOnce(new ThetaError({ code: "notFound", message: "x", status: 404 }));
    await tick();
    expect(interval(query)).toBe(false);
  });
});

describe("older pages stay live", () => {
  async function openWithOlderPage() {
    const view = await openThread(
      fetched(page([40, 41, 42], { prevCursor: "older-than-40" }), "s1"),
    );

    getMessagesMock.mockResolvedValueOnce(
      fetched(page([10, 11, 12], { prevCursor: "older-than-10" }), "older-1"),
    );
    await act(async () => {
      await view.result.current.loadOlder();
    });
    await waitFor(() =>
      expect(ids(view.result.current.messages)).toEqual([10, 11, 12, 40, 41, 42]),
    );
    return view;
  }

  it("fetches the older page by cursor and keeps its own cursor for the next one", async () => {
    const { result } = await openWithOlderPage();
    expect(calls()[1]).toEqual({ cursor: "older-than-40", limit: 50 });
    expect(result.current.frontCursor).toBe("older-than-10");
  });

  it("re-reads the older page on its own token, on the tick after the live one", async () => {
    await openWithOlderPage();

    getMessagesMock
      // the live tile
      .mockResolvedValueOnce(unchanged("s1"))
      // the swept older tile
      .mockResolvedValueOnce(unchanged("older-1"));
    await tick();

    expect(calls()[2]).toEqual({ after: 39, limit: 50, ifChanged: "s1" });
    // THIS is the request that never existed: the older page, conditionally
    // re-read on the token it was minted with. Without it the signed media
    // URLs in it expire where they sit.
    expect(calls()[3]).toEqual({ after: 9, limit: 50, ifChanged: "older-1" });
  });

  it("replaces an older page's messages when its signatures are refreshed", async () => {
    // Every DM attachment is protected tier: the token carries the payload's
    // own `exp` and goes stale BEFORE it, so a tile nobody wrote in is handed
    // back with fresh `?sig=` and the held objects must not survive it.
    const { result } = await openWithOlderPage();
    const stale = result.current.messages[0];
    expect(stale.attachments[0].url).toContain("sig=a");

    getMessagesMock
      .mockResolvedValueOnce(unchanged("s1"))
      .mockResolvedValueOnce(
        fetched(
          {
            ...page([10, 11, 12], { prevCursor: "older-than-10" }),
            items: [10, 11, 12].map((id) =>
              makeMessage(id, "/api/v1/media/1/card?exp=2&sig=b"),
            ),
          },
          "older-2",
        ),
      );
    await tick();

    expect(result.current.messages[0]).not.toBe(stale);
    expect(result.current.messages[0].attachments[0].url).toContain("sig=b");
  });

  it("keeps the loaded history when the live tile no longer overlaps it", async () => {
    // THE GAP BRANCH, RETIRED. The old `absorb` compared the arriving window's
    // first id against the newest id held and, when the window began above it,
    // threw the ENTIRE loaded thread away — every older page the reader had
    // deliberately fetched, plus where they were reading.
    //
    // An anchored tile can only answer this by having lost everything it held
    // (40–42 deleted, 90–91 sent instead). That is a fact about ONE tile, and
    // the older tile is untouched by it.
    const { result } = await openWithOlderPage();

    getMessagesMock
      .mockResolvedValueOnce(fetched(page([90, 91]), "s2"))
      .mockResolvedValueOnce(unchanged("older-1"));
    await tick();

    expect(ids(result.current.messages)).toEqual([10, 11, 12, 90, 91]);
    expect(result.current.frontCursor).toBe("older-than-10");
  });

  it("sweeps one older tile per tick, round-robin, however many are loaded", async () => {
    const { result } = await openWithOlderPage();

    getMessagesMock.mockResolvedValueOnce(
      fetched(page([1, 2], { prevCursor: null }), "older-0"),
    );
    await act(async () => {
      await result.current.loadOlder();
    });
    await waitFor(() => expect(result.current.frontCursor).toBeNull());

    for (const expected of ["older-0", "older-1", "older-0"]) {
      getMessagesMock
        .mockResolvedValueOnce(unchanged("s1"))
        .mockResolvedValueOnce(unchanged(expected));
      await tick();
      const seen = calls();
      // Two conditional requests a tick, whatever is loaded: the live tile and
      // exactly one older one.
      expect(seen[seen.length - 1]).toMatchObject({ ifChanged: expected });
    }
  });
});

describe("a deleted message", () => {
  it("leaves the thread when the range it lived in stops sending it", async () => {
    const { result } = await openThread();

    getMessagesMock.mockResolvedValueOnce(fetched(page([40, 42]), "s2"));
    await tick();

    expect(ids(result.current.messages)).toEqual([40, 42]);
  });
});

describe("a poll and a history fetch in flight together", () => {
  it("writes each answer back to the tile it asked for", async () => {
    // "Hent ældre beskeder" is an independent request: it can land in the
    // middle of a poll tick and unshift a tile onto the front, after which the
    // index the tick started with names a DIFFERENT tile. Writing the live
    // window's page back by that index overwrites the older page the reader
    // just fetched — which is the same message loss the whole tiling exists
    // to make impossible.
    const { result } = await openThread(
      fetched(page([40, 41, 42], { prevCursor: "older-than-40" }), "s1"),
    );

    let releaseLiveTile: (() => void) | null = null;
    getMessagesMock
      // the tick's live-tile refresh — held open
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseLiveTile = () =>
              resolve(fetched(page([40, 41, 42, 43]), "s2"));
          }),
      )
      // the history fetch, which resolves first
      .mockResolvedValueOnce(fetched(page([10, 11], { prevCursor: null }), "older-1"))
      // the same tick's sweep of the newly-unshifted older tile
      .mockResolvedValueOnce(unchanged("older-1"));

    const ticking = queryClient.refetchQueries({
      queryKey: conversationMessagesKey(1),
    });
    await act(async () => {
      await result.current.loadOlder();
      releaseLiveTile?.();
      await ticking;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(ids(result.current.messages)).toEqual([10, 11, 40, 41, 42, 43]);
    expect(result.current.frontCursor).toBeNull();
  });
});

describe("a reaction and the poll", () => {
  /**
   * A poll that set off before a reaction was answered brings the pills from
   * before it. Landing after the answer was spliced in, it must not put a
   * reaction taken back on again (Thea, 2026-11-24). It does not: the splice
   * gives the message's tile a new identity, and a tick writes back only to the
   * tile it read, which is gone, so its page is dropped and the next tick reads
   * again on the tile's old token.
   */
  it("keeps the answer when a poll that set off before it lands after it", async () => {
    const mineLike = [{ emoji: "👍", count: 1, mine: true, url: null }] as unknown as Message["reactions"];
    const withLike = (id: number) => ({ ...makeMessage(id), reactions: mineLike });
    const { result } = await openThread(fetched({ ...page([]), items: [withLike(40)] }, "s1"));

    // The tick sets off, and before it is back the reader takes the like back.
    let releaseStale: (() => void) | null = null;
    getMessagesMock.mockImplementationOnce(
      () => new Promise((resolve) => (releaseStale = () => resolve(fetched({ ...page([]), items: [withLike(40)] }, "s2")))),
    );
    const ticking = queryClient.refetchQueries({ queryKey: conversationMessagesKey(1) });
    await act(async () => {
      result.current.patchReactions(40, []);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(result.current.messages[0].reactions).toEqual([]);

    await act(async () => {
      releaseStale?.();
      await ticking;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(result.current.messages[0].reactions).toEqual([]);

    // A read that sets off after the answer is believed again.
    getMessagesMock.mockResolvedValueOnce(fetched({ ...page([]), items: [withLike(40)] }, "s3"));
    await tick();
    expect(result.current.messages[0].reactions).toEqual(mineLike);
  });
});

describe("a post's card and the reader's own write (OSO-1612)", () => {
  type CardPost = NonNullable<Message["post"]>;
  const event = { id: 77, myRsvp: null, rsvpSummary: { goingCount: 3, interestedCount: 0, notGoingCount: 0 } };
  const post = { id: 9, reactions: { counts: [], mine: null }, event } as unknown as CardPost;
  const cardPage = (p: CardPost = post) => {
    const first = page([40]);
    first.items.push({ ...makeMessage(41), kind: "post_card", post: p });
    return first;
  };
  const mine = { counts: [{ emoji: "❤️", count: 1, url: null, mine: true }], mine: "❤️" } as unknown as CardPost["reactions"];

  /**
   * As a message's reaction: spliced into the tiles, so the ticks that follow
   * publish it, and a tick that set off before the write cannot put the old
   * card back (its tile is gone). The write moved the thread's token, so the
   * next tick reads the tile again and the server's own word is believed.
   */
  it("holds a reaction on the post through a tick that set off before it, and the ticks after", async () => {
    const view = await openThread(fetched(cardPage(), "s1"));

    let releaseStale: (() => void) | null = null;
    getMessagesMock.mockImplementationOnce(
      () => new Promise((resolve) => (releaseStale = () => resolve(fetched(cardPage(), "s2")))),
    );
    const ticking = queryClient.refetchQueries({ queryKey: conversationMessagesKey(1) });
    await act(async () => {
      applyReactionToCaches(queryClient, { postId: 9, reactions: mine } as Parameters<typeof applyReactionToCaches>[1]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.result.current.messages[1].post?.reactions).toEqual(mine);

    await act(async () => {
      releaseStale?.();
      await ticking;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.result.current.messages[1].post?.reactions).toEqual(mine);
    await tick();
    expect(view.result.current.messages[1].post?.reactions).toEqual(mine);

    // A read that set off after the write is the server's word again.
    getMessagesMock.mockResolvedValueOnce(fetched(cardPage({ ...post, title: "Ny titel" } as CardPost), "s3"));
    await tick();
    expect(view.result.current.messages[1].post?.title).toBe("Ny titel");
  });

  it("holds an answer to the event on its card the same way", async () => {
    const view = await openThread(fetched(cardPage(), "s1"));
    const answer = { myRsvp: "going" as const, rsvpSummary: { goingCount: 4, interestedCount: 0, notGoingCount: 0 } };

    act(() => applyRsvpToCards(queryClient, 77, answer));
    await tick();
    await tick();

    expect(view.result.current.messages[1].post?.event).toMatchObject(answer);
  });
});

describe("two hosts, one conversation", () => {
  // ChatDock is mounted by the root layout, so a docked window and
  // /beskeder/{id} for the SAME thread are on screen together — two hook
  // instances, one react-query key. The tiling has to be the key's, not each
  // component's, or whichever queryFn react-query happens to run decides what
  // the shared cache says against a tiling the other knows nothing about.
  it("shares one tiling, so history loaded in one host is held by both", async () => {
    getMessagesMock.mockResolvedValueOnce(
      fetched(page([40, 41], { prevCursor: "older-than-40" }), "s1"),
    );
    const dock = renderHook(() => useConversationThread(1), { wrapper });
    await waitFor(() => expect(dock.result.current.messages.length).toBe(2));

    const pageHost = renderHook(() => useConversationThread(1), { wrapper });
    await waitFor(() => expect(pageHost.result.current.messages.length).toBe(2));

    // The docked window loads history…
    getMessagesMock.mockResolvedValueOnce(
      fetched(page([10, 11], { prevCursor: null }), "older-1"),
    );
    await act(async () => {
      await dock.result.current.loadOlder();
    });

    // …and the full page is holding it too, from the shared cache entry.
    await waitFor(() =>
      expect(ids(pageHost.result.current.messages)).toEqual([10, 11, 40, 41]),
    );

    // The next tick anchors on the SHARED front tile and sweeps it, rather
    // than starting over from an unanchored read.
    getMessagesMock
      .mockResolvedValueOnce(unchanged("s1"))
      .mockResolvedValueOnce(unchanged("older-1"));
    await tick();

    // (Mounting the second host is itself a refetch, so index from the end.)
    expect(calls().slice(-2)).toEqual([
      { after: 39, limit: 50, ifChanged: "s1" },
      { after: 9, limit: 50, ifChanged: "older-1" },
    ]);
    expect(ids(dock.result.current.messages)).toEqual([10, 11, 40, 41]);
  });

  it("lets either host fetch the page before the front tile", async () => {
    getMessagesMock.mockResolvedValueOnce(
      fetched(page([40, 41], { prevCursor: "older-than-40" }), "s1"),
    );
    const dock = renderHook(() => useConversationThread(1), { wrapper });
    await waitFor(() => expect(dock.result.current.messages.length).toBe(2));
    const pageHost = renderHook(() => useConversationThread(1), { wrapper });

    getMessagesMock.mockResolvedValueOnce(
      fetched(page([10, 11], { prevCursor: null }), "older-1"),
    );
    await act(async () => {
      // The host that did NOT run the queryFn.
      await pageHost.result.current.loadOlder();
    });

    await waitFor(() =>
      expect(ids(dock.result.current.messages)).toEqual([10, 11, 40, 41]),
    );
  });
});

describe("switching conversations", () => {
  it("starts a new thread rather than anchoring on the previous one's ids", async () => {
    getMessagesMock.mockResolvedValueOnce(fetched(page([40, 41]), "s1"));
    const { rerender } = renderHook(({ id }) => useConversationThread(id), {
      wrapper,
      initialProps: { id: 1 },
    });
    await waitFor(() => expect(getMessagesMock).toHaveBeenCalledTimes(1));

    getMessagesMock.mockResolvedValueOnce(fetched(page([7, 8]), "t1"));
    rerender({ id: 2 });
    await waitFor(() => expect(getMessagesMock).toHaveBeenCalledTimes(2));

    expect(getMessagesMock.mock.calls[1][0]).toBe(2);
    expect(calls()[1]).toEqual({ limit: 50 });
  });
});

describe("opened at a found message (OSO-815)", () => {
  it("reads from just before the message, not every page back from the newest, and loads newer ones on request", async () => {
    // Before it: up to and with the message. Then one tile from there, with more after.
    getMessagesMock.mockResolvedValueOnce(fetched(page([500, 501, 502], { prevCursor: "older" }), "b"));
    getMessagesMock.mockResolvedValueOnce(fetched(page([500, 501, 502, 503], { hasMore: true }), "t1"));
    const { result } = renderHook(() => useConversationThread(1, 50, 502), { wrapper });
    await waitFor(() => expect(result.current.messages.length).toBeGreaterThan(0));

    expect(calls()[0]).toEqual({ before: 503, limit: 20 });
    expect(calls()[1]).toEqual({ after: 499, limit: 50 });
    expect(ids(result.current.messages)).toEqual([500, 501, 502, 503]);
    expect(result.current.hasNewer).toBe(true);
    expect(result.current.frontCursor).toBe("older");

    // Away from the newest, a tick keeps the tile fresh and pages no further.
    getMessagesMock.mockResolvedValueOnce(unchanged("t1"));
    await tick();
    expect(calls()).toHaveLength(3);
    expect(calls()[2]).toEqual({ after: 499, limit: 50, ifChanged: "t1" });

    // The reader scrolls down: the next tile, the newest this time.
    getMessagesMock.mockResolvedValueOnce(fetched(page([504, 505]), "t2"));
    await act(() => result.current.loadNewer());
    expect(calls()[3]).toEqual({ after: 503, limit: 50 });
    await waitFor(() => expect(ids(result.current.messages)).toEqual([500, 501, 502, 503, 504, 505]));
    expect(result.current.hasNewer).toBe(false);
  });

  it("goes back to the newest messages, read afresh", async () => {
    getMessagesMock.mockResolvedValueOnce(fetched(page([500]), "b"));
    getMessagesMock.mockResolvedValueOnce(fetched(page([500, 501], { hasMore: true }), "t1"));
    const { result } = renderHook(() => useConversationThread(1, 50, 500), { wrapper });
    await waitFor(() => expect(result.current.hasNewer).toBe(true));

    getMessagesMock.mockResolvedValueOnce(fetched(page([900, 901]), "n"));
    act(() => result.current.toNewest());
    await waitFor(() => expect(ids(result.current.messages)).toEqual([900, 901]));
    expect(calls()[2]).toEqual({ limit: 50 });
    expect(result.current.hasNewer).toBe(false);
  });
});

describe("a message sent while a tick is in flight", () => {
  /**
   * Sending invalidates the thread, and react-query cancels the tick in flight
   * and starts a new one. The cancelled one is only cancelled for react-query:
   * its request carries on, and it writes into the same tiling. Landing after
   * the fresh read, its page from before the send must not take the message
   * out of the thread again, not even for one render. Landing before it, it
   * must not change the tile the fresh read writes to, or that read is
   * dropped and the message waits for the next tick.
   */
  it("never drops the sent message when the older read lands last", async () => {
    const seen: number[][] = [];
    getMessagesMock.mockResolvedValueOnce(fetched(page([40, 41, 42]), "s1"));
    const { result } = renderHook(
      () => {
        const thread = useConversationThread(1);
        seen.push(ids(thread.messages));
        return thread;
      },
      { wrapper },
    );
    await waitFor(() => expect(result.current.messages.length).toBe(3));

    // A tick sets off before the send is stored.
    let releaseStale: (() => void) | null = null;
    getMessagesMock.mockImplementationOnce(
      () => new Promise((resolve) => (releaseStale = () => resolve(fetched(page([40, 41, 42]), "s2")))),
    );
    void queryClient.refetchQueries({ queryKey: conversationMessagesKey(1) });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // The send lands, and its invalidation reads the message.
    getMessagesMock.mockResolvedValueOnce(fetched(page([40, 41, 42, 43]), "s3"));
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: conversationMessagesKey(1) });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(ids(result.current.messages)).toEqual([40, 41, 42, 43]);

    // The older read lands last.
    await act(async () => {
      releaseStale?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    // And the next tick.
    getMessagesMock.mockImplementationOnce(async (_id: number, init: { ifChanged?: string } = {}) =>
      init.ifChanged === "s3" ? unchanged("s3") : fetched(page([40, 41, 42, 43]), "s3"),
    );
    await tick();

    const after = seen.slice(seen.findIndex((s) => s.includes(43)));
    expect(after.every((s) => s.includes(43))).toBe(true);
    expect(ids(result.current.messages)).toEqual([40, 41, 42, 43]);
  });

  it("shows the sent message from the read the send started when the older read lands first", async () => {
    getMessagesMock.mockResolvedValueOnce(fetched(page([40, 41, 42]), "s1"));
    const { result } = renderHook(() => useConversationThread(1), { wrapper });
    await waitFor(() => expect(result.current.messages.length).toBe(3));

    let releaseStale: (() => void) | null = null;
    getMessagesMock.mockImplementationOnce(
      () => new Promise((resolve) => (releaseStale = () => resolve(fetched(page([40, 41, 42]), "s2")))),
    );
    void queryClient.refetchQueries({ queryKey: conversationMessagesKey(1) });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    let releaseFresh: (() => void) | null = null;
    getMessagesMock.mockImplementationOnce(
      () => new Promise((resolve) => (releaseFresh = () => resolve(fetched(page([40, 41, 42, 43]), "s3")))),
    );
    let invalidating: Promise<void> = Promise.resolve();
    await act(async () => {
      invalidating = queryClient.invalidateQueries({ queryKey: conversationMessagesKey(1) });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      releaseStale?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      releaseFresh?.();
      await invalidating;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(ids(result.current.messages)).toEqual([40, 41, 42, 43]);
  });
});

describe("a tick cancelled after it has written", () => {
  /**
   * Leaving the conversation cancels a tick in flight. If its live tile had
   * already taken a new message and its token, the next tick reads
   * `unchanged` on that token, and the message must still be drawn then.
   */
  it("draws what it wrote on the next tick, though that tick reads unchanged", async () => {
    getMessagesMock.mockResolvedValueOnce(fetched(page([40, 41, 42]), "s1"));
    const first = renderHook(() => useConversationThread(1), { wrapper });
    await waitFor(() => expect(first.result.current.messages.length).toBe(3));

    // The live tile reads 43 and that more follow; the catch-up read hangs.
    getMessagesMock.mockResolvedValueOnce(fetched(page([40, 41, 42, 43], { hasMore: true }), "s2"));
    let releaseCatchUp: (() => void) | null = null;
    getMessagesMock.mockImplementationOnce(
      () => new Promise((resolve) => (releaseCatchUp = () => resolve(fetched(page([]), "s3")))),
    );
    void queryClient.refetchQueries({ queryKey: conversationMessagesKey(1) });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(releaseCatchUp).not.toBeNull();

    // The reader leaves, which cancels the tick, and it lands afterwards.
    first.unmount();
    await act(async () => {
      releaseCatchUp?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // Back in the conversation: the tick reads `unchanged` on the new token.
    const second = renderHook(() => useConversationThread(1), { wrapper });
    await tick();
    expect(ids(second.result.current.messages)).toContain(43);
  });
});
