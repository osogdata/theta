import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";

import { ModerationQueue } from "../ModerationQueue";
import type { Flag, HiddenPost } from "@/lib/api/moderation";

/**
 * "VIS I KONTEKST" WENT NOWHERE, AND THE QUEUE'S ANCHOR HAD NO TARGET
 *
 * The v1 flag serializer sets every embedded row's `permalink` to
 * `/grupper/{slug}/admin/moderering#anmeldelse-{flagId}` — the moderation
 * queue's OWN url plus an anchor — and says why at length: a moderator who
 * clicks through to the post loses their place in the queue
 * (`backend/src/modules/moderation/serialize-v1.ts#queuePermalink`, pinned by
 * `backend/test/api-v1-moderation.test.ts`). It is a DEEP-LINK ANCHOR, not a
 * navigation target.
 *
 * The client rendered it as the href of an outbound link labelled "Vis i
 * kontekst", and rendered no element carrying `id="anmeldelse-{flagId}"`. So
 * the moderator's only route from a flagged comment — shown as bare bodyHtml
 * in a scroll box, with no thread around it — to the content in context was a
 * same-document fragment navigation to an id that did not exist: clicking did
 * nothing at all, twice, three times. Before the port it was
 * `/grupper/{slug}/opslag/{topic.id}` and it opened the post.
 *
 * BOTH HALVES ARE THE CLIENT'S JOB and both are asserted here:
 *
 *   1. the card carries the anchor the server's permalink names, so
 *      `#anmeldelse-17` lands on flag 17;
 *   2. "Vis i kontekst" is built from the flag's own post reference — the
 *      embedded row already carries `group.slug`, the post id, and for a
 *      comment the `rootPostId` it hangs under — so nothing has to resolve a
 *      slug and nothing depends on `permalink` pointing somewhere it
 *      deliberately does not.
 */

const AVATAR = { small: "/a.png", medium: "/a.png", large: "/a.png" };
const AUTHOR = { id: 7, name: "Bo", avatar: AVATAR };
const GROUP = { id: 3, slug: "aarhus", name: "Aarhus" };
const REACTIONS = { counts: [], mine: null };
const POST_CAN = {
  edit: false,
  delete: false,
  hide: false,
  unhide: false,
  react: false,
  comment: false,
  flag: false,
};
const FLAG_CAN = { dismiss: true, hidePost: true, deletePost: true };

/** What the SERVER sends: the queue's own url plus the flag's anchor. */
function queuePermalink(flagId: number) {
  return `/grupper/${GROUP.slug}/admin/moderering#anmeldelse-${flagId}`;
}

/**
 * WHICH CONTAINER the flagged row lives in. The queue is the one surface that
 * admits both, and the two have no address in common — see `contextHref`.
 */
type Container = { type: "group" } | { type: "event"; eventId: number };
const IN_A_GROUP: Container = { type: "group" };

function flaggedPost(
  flagId: number,
  postId: number,
  container: Container = IN_A_GROUP,
): Flag {
  return {
    id: flagId,
    group: GROUP,
    status: "pending",
    reason: "Spam",
    reportedBy: AUTHOR,
    isAutomatic: false,
    reviewedBy: null,
    reviewNote: null,
    reviewedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    can: FLAG_CAN,
    content: {
      state: "post",
      container,
      post: {
        id: postId,
        group: GROUP,
        author: AUTHOR,
        authorAffiliation: null,
        isAnonymous: false,
        anonymousAuthorRef: null,
        title: null,
        bodyHtml: "<p>et anmeldt opslag</p>",
        excerpt: "et anmeldt opslag",
        attachments: [],
        polls: [],
        createdAt: "2026-01-01T00:00:00.000Z",
        bumpedAt: "2026-01-01T00:00:00.000Z",
        editedAt: null,
        replyCount: 0,
        reactions: REACTIONS,
        isPinned: false,
        isBookmarked: false,
        broadcast: null,
        can: POST_CAN,
        permalink: queuePermalink(flagId),
        bodyMarkdown: null,
        isHidden: false,
      },
    },
  } as unknown as Flag;
}

function flaggedComment(
  flagId: number,
  commentId: number,
  rootPostId: number,
  container: Container = IN_A_GROUP,
): Flag {
  return {
    id: flagId,
    group: GROUP,
    status: "pending",
    reason: null,
    reportedBy: AUTHOR,
    isAutomatic: false,
    reviewedBy: null,
    reviewNote: null,
    reviewedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    can: FLAG_CAN,
    content: {
      state: "comment",
      container,
      comment: {
        id: commentId,
        parentId: rootPostId,
        author: AUTHOR,
        authorAffiliation: null,
        isAnonymous: false,
        anonymousAuthorRef: null,
        bodyHtml: "<p>en anmeldt kommentar</p>",
        attachments: [],
        createdAt: "2026-01-01T00:00:00.000Z",
        editedAt: null,
        reactions: REACTIONS,
        replyCount: 0,
        isHidden: false,
        can: {
          edit: false,
          delete: false,
          hide: false,
          unhide: false,
          react: false,
          reply: false,
          flag: false,
        },
        rootPostId,
        group: GROUP,
        permalink: queuePermalink(flagId),
      },
    },
  } as unknown as Flag;
}

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

let queryClient: QueryClient;
beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

/** The link's address without the "came from the queue" marker
 *  (`lib/moderationReturn.ts`), keeping any `#fragment`. */
function pathOf(link: HTMLElement): string {
  const href = link.getAttribute("href") ?? "";
  const [beforeHash, hash] = href.split("#");
  return beforeHash!.split("?")[0] + (hash ? `#${hash}` : "");
}

function serveQueue(flags: Flag[]) {
  server.use(
    http.get("*/api/v1/groups/aarhus/flags", () =>
      HttpResponse.json({
        data: flags,
        page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 },
        meta: { requestId: "r" },
      }),
    ),
    // The author's membership, read for the sanction menu: not a member unless a test says so.
    http.get("*/api/v1/groups/aarhus/members/:userId", () =>
      HttpResponse.json({ error: { code: "notFound", message: "" } }, { status: 404 }),
    ),
  );
}

describe("the moderation queue's route to the flagged content", () => {
  it("links a flagged POST to the post's own page, not to the queue", async () => {
    serveQueue([flaggedPost(17, 8123)]);
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    const link = await screen.findByRole("link", { name: /Vis i kontekst/ });
    expect(pathOf(link)).toBe("/grupper/aarhus/opslag/8123");
    // The failure this replaces: the server's queue anchor rendered as an
    // outbound link, so clicking it navigated the moderator to where they
    // already were.
    expect(pathOf(link)).not.toContain("moderering");
  });

  it("links a flagged COMMENT to its thread, at the comment's anchor", async () => {
    serveQueue([flaggedComment(18, 9001, 8123)]);
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    const link = await screen.findByRole("link", { name: /Vis i kontekst/ });
    // `#kommentar-{id}` is the anchor `CommentItem` renders and
    // `CommentThread` scrolls to, so the moderator lands on the comment inside
    // the thread rather than at the top of a long page.
    expect(pathOf(link)).toBe("/grupper/aarhus/opslag/8123#kommentar-9001");
  });

  /**
   * OSO-416. `/grupper/{slug}/opslag/{id}` answers 404 for a post whose
   * container is an event — `GET /posts/{id}` filters `container_type =
   * 'group'` — so the queue's only route to the flagged content went nowhere
   * for every flag raised inside an event discussion, which is exactly where
   * `approval_mode`'s automatic flags land.
   */
  it("links a flagged EVENT post to its page under the event, not to a group address that 404s", async () => {
    serveQueue([flaggedPost(20, 8125, { type: "event", eventId: 44 })]);
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    const link = await screen.findByRole("link", { name: /Vis i kontekst/ });
    expect(pathOf(link)).toBe("/begivenheder/44/opslag/8125");
    expect(pathOf(link)).not.toContain("/grupper/");
  });

  it("sends a flagged EVENT comment to the event too, at its root post and the comment", async () => {
    serveQueue([flaggedComment(21, 9002, 8125, { type: "event", eventId: 44 })]);
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    const link = await screen.findByRole("link", { name: /Vis i kontekst/ });
    // Event posts take comments, so the link lands on the comment as on a group post.
    expect(pathOf(link)).toBe("/begivenheder/44/opslag/8125#kommentar-9002");
  });

  it("carries the anchor the server's permalink points at", async () => {
    serveQueue([flaggedPost(17, 8123), flaggedComment(18, 9001, 8123)]);
    const { container } = render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    await screen.findAllByRole("link", { name: /Vis i kontekst/ });
    // `queuePermalink` mints `#anmeldelse-{flagId}` and the backend's own test
    // pins that string. Without these ids it names nothing on the page.
    expect(container.querySelector("#anmeldelse-17")).not.toBeNull();
    expect(container.querySelector("#anmeldelse-18")).not.toBeNull();
  });

  it("offers no context link for content a verdict has already removed", async () => {
    const removed = {
      ...flaggedPost(19, 8124),
      content: {
        state: "removed",
        removed: {
          id: 8124,
          isComment: false,
          rootPostId: 8124,
          group: GROUP,
          author: AUTHOR,
          isAnonymous: false,
          anonymousAuthorRef: null,
          title: null,
          bodyHtml: "<p>slettet</p>",
          excerpt: "slettet",
          createdAt: "2026-01-01T00:00:00.000Z",
          deletedAt: "2026-01-02T00:00:00.000Z",
          permalink: queuePermalink(19),
        },
      },
    } as Flag;
    serveQueue([removed]);
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    expect(await screen.findByText(/Slettet opslag/)).toBeInTheDocument();
    // The row is the audit trail; the post it names is gone, so a link to it
    // would be a second dead end.
    expect(screen.queryByRole("link", { name: /Vis i kontekst/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/kopi/i)).not.toBeInTheDocument();
  });

  /**
   * OSO-699: the report keeps a copy of what it was filed against, and the
   * server sends it on the two occasions the content itself no longer says it
   * — the author deleted it, or edited it since. The moderator has to be told
   * they are reading a copy, and that it is the TEXT only: images and files
   * hang off their own rows and are not in it.
   */
  it("labels the report's copy of content its author deleted", async () => {
    const deleted = {
      ...flaggedPost(20, 8125),
      reportedCopy: { because: "deleted", title: "Om dig", bodyHtml: "<p>det anmeldte</p>" },
      content: {
        state: "removed",
        removed: {
          id: 8125,
          isComment: false,
          rootPostId: 8125,
          group: GROUP,
          author: AUTHOR,
          isAnonymous: false,
          anonymousAuthorRef: null,
          title: null,
          bodyHtml: "",
          excerpt: "",
          createdAt: "2026-01-01T00:00:00.000Z",
          deletedAt: "2026-01-02T00:00:00.000Z",
          permalink: queuePermalink(20),
        },
      },
    } as Flag;
    serveQueue([deleted]);
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    expect(
      await screen.findByText(/Forfatteren har slettet opslaget/),
    ).toBeInTheDocument();
    expect(screen.getByText(/kopi, der blev gemt, da det blev anmeldt/)).toBeInTheDocument();
    expect(screen.getByText(/billeder og filer er ikke med/)).toBeInTheDocument();
    expect(screen.getByText("Om dig")).toBeInTheDocument();
    expect(screen.getByText("det anmeldte")).toBeInTheDocument();
  });

  it("shows the copy — not the new text — when the author edited a reported post", async () => {
    const edited = {
      ...flaggedPost(21, 8126),
      reportedCopy: {
        because: "edited",
        title: null,
        bodyHtml: "<p>det anmeldte</p>",
      },
    } as Flag;
    serveQueue([edited]);
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    expect(
      await screen.findByText(/Forfatteren har redigeret opslaget efter anmeldelsen/),
    ).toBeInTheDocument();
    expect(screen.getByText("det anmeldte")).toBeInTheDocument();
    // `flaggedPost`'s own body is what the post says NOW, and the card is
    // ruling on what was reported.
    expect(screen.queryByText("et anmeldt opslag")).not.toBeInTheDocument();
    // The post is still there, so the moderator can go and read it in context.
    expect(screen.getByRole("link", { name: /Vis i kontekst/ })).toBeInTheDocument();
  });

  /**
   * `content: null` WITH A COPY: the flagged row could not be read at all —
   * the event it lived in was deleted, say — and the copy is the only
   * evidence there is. The card has no author to draw (claiming "Anonym"
   * would be a statement about a post that may not be anonymous), only the
   * label, the note and the copy itself.
   */
  it("renders the copy alone when the content could not be read at all", async () => {
    const unavailable = {
      ...flaggedPost(22, 8127),
      content: null,
      reportedCopy: {
        because: "unavailable",
        title: "Om dig",
        bodyHtml: "<p>det anmeldte</p>",
      },
    } as Flag;
    serveQueue([unavailable]);
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    expect(
      await screen.findByText(/Det anmeldte kan ikke længere vises/),
    ).toBeInTheDocument();
    expect(screen.getByText(/kopi, der blev gemt, da det blev anmeldt/)).toBeInTheDocument();
    expect(screen.getByText("Om dig")).toBeInTheDocument();
    expect(screen.getByText("det anmeldte")).toBeInTheDocument();
    expect(screen.queryByText("Anonym")).not.toBeInTheDocument();
  });

  /**
   * The note under the copy says "billeder og filer er ikke med", so no
   * broken `<img>` box may render beneath it — a copy of a deleted legacy
   * post can still embed `/theta/media/…` addresses that no longer resolve.
   * Emoji are the one image the copy keeps: the serializer relocates them
   * onto live URLs (`class="theta-emoji"`).
   */
  it("strips dead inline images from the copy, but keeps emoji", async () => {
    const withImages = {
      ...flaggedPost(23, 8128),
      reportedCopy: {
        because: "edited",
        title: null,
        bodyHtml:
          '<p>se her <img src="/theta/media/99"> og ' +
          '<img class="theta-emoji" src="/api/v1/media/7/original" alt=":smil:"></p>',
      },
    } as Flag;
    serveQueue([withImages]);
    const { container } = render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    await screen.findByText(/billeder og filer er ikke med/);
    expect(container.querySelector('img[src="/theta/media/99"]')).toBeNull();
    expect(container.querySelector("img.theta-emoji")).not.toBeNull();
  });
});

/**
 * WHO REPORTED IT (OSO-581).
 *
 * `Flag.reportedBy` has been serialised since the port and the queue never
 * drew it. The schema is explicit that the reporter is visible to the group's
 * moderators and never to the reported author, so this asserts the three
 * states the wire can carry — and that `isAutomatic` is what separates the two
 * meanings of `reportedBy: null`.
 */
describe("who reported the flagged content", () => {
  it("names the member who reported it", async () => {
    serveQueue([flaggedPost(30, 8130)]);
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    expect(await screen.findByText("Anmeldt af Bo")).toBeInTheDocument();
  });

  it("says 'Automatisk' when the wordlist or approval mode raised it", async () => {
    serveQueue([{ ...flaggedPost(31, 8131), reportedBy: null, isAutomatic: true }]);
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    expect(await screen.findByText("Automatisk")).toBeInTheDocument();
    expect(screen.queryByText(/Anmeldt af/)).not.toBeInTheDocument();
  });

  it("says a deleted account reported it, rather than calling it automatic", async () => {
    serveQueue([{ ...flaggedPost(32, 8132), reportedBy: null, isAutomatic: false }]);
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    // A person really did file this one. Rendering it as "Automatisk" would
    // tell the moderator no human is behind a report a human filed.
    expect(await screen.findByText("Anmeldt af en slettet bruger")).toBeInTheDocument();
    expect(screen.queryByText("Automatisk")).not.toBeInTheDocument();
  });
});

describe("several reports of the same content", () => {
  it("are one card listing every reporter, and one verdict on the newest", async () => {
    const ane = { id: 8, name: "Ane", avatar: AVATAR, isBot: false } as unknown as Flag["reportedBy"];
    serveQueue([
      flaggedPost(41, 8140),
      { ...flaggedPost(40, 8141), reason: "Andet opslag" },
      { ...flaggedPost(39, 8140), reportedBy: ane, reason: "Upassende" },
    ]);
    const dismissed: string[] = [];
    server.use(
      http.post("*/api/v1/flags/:id/dismiss", ({ params }) => {
        dismissed.push(String(params.id));
        return HttpResponse.json({ data: flaggedPost(Number(params.id), 8140), meta: { requestId: "r" } });
      }),
    );
    const { container } = render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    expect(await screen.findByText("Anmeldt af Ane")).toBeInTheDocument();
    expect(screen.getByText("Upassende")).toBeInTheDocument();
    // Two cards for two posts, and every report keeps its anchor.
    expect(screen.getAllByText("et anmeldt opslag")).toHaveLength(2);
    for (const id of [39, 40, 41]) expect(container.querySelector(`#anmeldelse-${id}`)).not.toBeNull();

    fireEvent.click(screen.getAllByRole("button", { name: "Behold opslaget fra Bo" })[0]!);
    await waitFor(() => expect(dismissed).toEqual(["41"]));
  });

  it("keeps reports ruled on separately apart once closed", async () => {
    const closed = (id: number, reviewedAt: string) =>
      ({ ...flaggedPost(id, 8150), status: "dismissed", reviewedAt, can: { dismiss: false, hidePost: false, deletePost: false } }) as Flag;
    serveQueue([closed(52, "2026-02-02T00:00:00.000Z"), closed(51, "2026-02-02T00:00:00.000Z"), closed(50, "2026-01-05T00:00:00.000Z")]);
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    // 52 and 51 were closed by one verdict; 50 by an earlier one of its own.
    expect(await screen.findAllByText("et anmeldt opslag")).toHaveLength(2);
  });

  it("keeps the moderator's note when a newer report on the same post arrives", async () => {
    serveQueue([flaggedPost(61, 8160)]);
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });
    fireEvent.click(await screen.findByRole("button", { name: "+ Note" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "set" } });

    serveQueue([flaggedPost(62, 8160), flaggedPost(61, 8160)]);
    await queryClient.invalidateQueries();
    await waitFor(() => expect(document.querySelector("#anmeldelse-62")).not.toBeNull());
    expect(screen.getByRole("textbox", { name: "Note" })).toHaveValue("set");
  });

  it("shows a note kept for the case after a tab switch, rather than sending it unseen", async () => {
    serveQueue([flaggedPost(71, 8170)]);
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });
    fireEvent.click(await screen.findByRole("button", { name: "+ Note" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "gemt" } });

    fireEvent.click(screen.getByRole("button", { name: "Alle" }));
    fireEvent.click(screen.getByRole("button", { name: "Afventer" }));
    expect(await screen.findByRole("textbox", { name: "Note" })).toHaveValue("gemt");
  });
});

/**
 * A FAILED READ IS NOT AN EMPTY QUEUE.
 *
 * `flags` is `[]` on error as well as on success-with-nothing, and only
 * `isLoading` and `flags.length === 0` were read — so a 502 rendered "Ingen
 * indhold afventer gennemgang" underneath a sidebar badge, drawn from the
 * already-cached group document, that said three were waiting. A moderator
 * concludes somebody else cleared them and closes the tab.
 */
describe("the moderation queue's error state", () => {
  it("says the queue could not be read instead of saying it is empty", async () => {
    server.use(
      http.get("*/api/v1/groups/aarhus/flags", () =>
        HttpResponse.json(
          { error: { code: "internalError", message: "nej", fields: null, retryAfter: null } },
          { status: 500 },
        ),
      ),
    );
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    // The query's own retry predicate retries a 500 twice with React Query's
    // exponential backoff, so the error state is ~3s away, not 1s.
    expect(
      await screen.findByText(/kunne ikke hentes/i, {}, { timeout: 10_000 }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Ingen indhold afventer gennemgang")).not.toBeInTheDocument();
  }, 15_000);

  it("still says 'empty' when the queue really is empty", async () => {
    serveQueue([]);
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    expect(await screen.findByText("Ingen indhold afventer gennemgang")).toBeInTheDocument();
  });
});

describe("switching tabs", () => {
  it("keeps the tabs on screen while a tab's list is still loading", async () => {
    server.use(http.get("*/api/v1/groups/aarhus/flags", () => new Promise(() => {})));
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    // The list waits; the tab bar does not disappear with it.
    expect(await screen.findByRole("button", { name: "Afventer" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Beholdt" })).toBeDefined();
    // A second on, the loader under them.
    expect(await screen.findByRole("status", {}, { timeout: 2000 })).toBeDefined();
  });

  it("sends \"Vis i kontekst\" with the way back to this queue and its tab", async () => {
    serveQueue([flaggedPost(17, 8123)]);
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    const link = await screen.findByRole("link", { name: /Vis i kontekst/ });
    expect(link).toHaveAttribute("href", "/grupper/aarhus/opslag/8123?fra=moderering&gruppe=aarhus");
  });
});

/**
 * OSO-1204: a post that is only a photo drew an empty grey box. The pictures
 * are what is being ruled on, so they show as thumbnails that open the
 * lightbox; a removed row with no text says it cannot be shown.
 */
describe("what was reported, pictures included", () => {
  const photo = {
    id: 1,
    uploadId: 1,
    kind: "image",
    position: 0,
    status: "ready",
    url: "/foto.png",
    renditions: { thumb: "/foto-thumb.png", medium: "/foto.png" },
    filename: "foto.png",
    contentType: "image/png",
    filesize: 2048,
    width: 800,
    height: 600,
  };

  it("shows a photo-only post's picture, not an empty box, and opens it in the lightbox", async () => {
    const flag = flaggedPost(30, 8130);
    if (flag.content?.state !== "post") throw new Error("a post");
    Object.assign(flag.content.post, { bodyHtml: "", excerpt: "", attachments: [photo] });
    serveQueue([flag]);
    const { container } = render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    const thumb = await screen.findByRole("button", { name: "Vis billede 1 af 1" });
    expect(container.querySelector(".prose")).toBeNull();
    fireEvent.click(thumb);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("names each verdict by whose post or comment it rules on (OSO-1339)", async () => {
    serveQueue([flaggedPost(36, 8136), flaggedComment(37, 9003, 8136)]);
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    expect(await screen.findByRole("button", { name: "Behold opslaget fra Bo" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Skjul opslaget fra Bo" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Slet kommentaren fra Bo" })).toBeInTheDocument();
  });

  it("labels a video's thumbnail as a video to play", async () => {
    const flag = flaggedPost(32, 8132);
    if (flag.content?.state !== "post") throw new Error("a post");
    const video = { ...photo, id: 2, kind: "video", contentType: "video/mp4", filename: "film.mp4", posterUrl: "/film.jpg" };
    Object.assign(flag.content.post, { bodyHtml: "", excerpt: "", attachments: [photo, video] });
    serveQueue([flag]);
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    expect(await screen.findByRole("button", { name: "Afspil video 2 af 2" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Vis billede 1 af 2" })).toBeInTheDocument();
  });

  it("shows each picture's description in words the moderator can read (OSO-1339)", async () => {
    const flag = flaggedPost(34, 8134);
    if (flag.content?.state !== "post") throw new Error("a post");
    const described = { ...photo, id: 3, altText: "En kat i et vindue" };
    Object.assign(flag.content.post, { bodyHtml: "", excerpt: "", attachments: [photo, described] });
    serveQueue([flag]);
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    const line = await screen.findByText("En kat i et vindue", { exact: false });
    expect(line).toHaveTextContent("Billede 2 – beskrivelse: En kat i et vindue");
  });

  it("draws the body box for an embed with no words", async () => {
    const flag = flaggedPost(33, 8133);
    if (flag.content?.state !== "post") throw new Error("a post");
    Object.assign(flag.content.post, { bodyHtml: '<p><iframe src="https://example.com/x"></iframe></p>', excerpt: "" });
    serveQueue([flag]);
    const { container } = render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    await waitFor(() => expect(container.querySelector(".prose iframe")).not.toBeNull());
  });

  it("says a removed row cannot be shown when it has no text", async () => {
    const removed = {
      ...flaggedPost(31, 8131),
      content: {
        state: "removed",
        removed: {
          id: 8131,
          isComment: false,
          rootPostId: 8131,
          group: GROUP,
          author: AUTHOR,
          isAnonymous: false,
          anonymousAuthorRef: null,
          title: null,
          bodyHtml: "",
          excerpt: "",
          createdAt: "2026-01-01T00:00:00.000Z",
          deletedAt: "2026-01-02T00:00:00.000Z",
          permalink: queuePermalink(31),
        },
      },
    } as Flag;
    serveQueue([removed]);
    const { container } = render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    expect(await screen.findByText("Indholdet kan ikke længere vises.")).toBeInTheDocument();
    expect(container.querySelector(".prose")).toBeNull();
  });
});

/**
 * THE AUTHOR'S SANCTIONS FROM THE FLAGGED ITEM: the members page's ⋮ menu,
 * drawn from the author's own membership `can`.
 */
describe("sanctioning the author from the queue", () => {
  const CAN_NONE = { approve: false, reject: false, ban: false, suspend: false, liftSuspension: false, expel: false, changeRole: false, readApplicationAnswers: false };
  function serveAuthor(can: Partial<typeof CAN_NONE>) {
    server.use(
      http.get("*/api/v1/groups/aarhus/members/7", () =>
        HttpResponse.json({
          data: { id: 70, user: { ...AUTHOR, isBot: false }, role: "member", status: "active", can: { ...CAN_NONE, ...can } },
          meta: { requestId: "r" },
        }),
      ),
    );
  }

  it("suspends the author from the flagged post's menu", async () => {
    serveQueue([flaggedPost(17, 8123)]);
    serveAuthor({ suspend: true, expel: true, ban: true });
    let sent: unknown = null;
    server.use(
      http.post("*/api/v1/groups/aarhus/members/7/ban", async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json({ data: {}, meta: { requestId: "r" } });
      }),
    );
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    fireEvent.click(await screen.findByRole("button", { name: "Handlinger for Bo" }));
    expect(screen.getByRole("menuitem", { name: "Bortvis" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "Suspender midlertidigt" }));
    fireEvent.change(screen.getByLabelText(/Begrundelse/), { target: { value: "Spam igen" } });
    fireEvent.click(screen.getByRole("button", { name: "Suspender" }));

    await waitFor(() => expect(sent).toEqual({ reason: "Spam igen", untilDays: 14 }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("says why when the sanction is refused", async () => {
    serveQueue([flaggedPost(17, 8123)]);
    serveAuthor({ ban: true });
    server.use(
      http.post("*/api/v1/groups/aarhus/members/7/ban", () =>
        HttpResponse.json({ error: { code: "forbidden", message: "Du kan ikke udelukke Bo." } }, { status: 403 }),
      ),
      http.get("*/api/v1/groups/aarhus/members/7/removal-preview", () =>
        HttpResponse.json({ data: { alsoLeaves: [] }, meta: { requestId: "r" } }),
      ),
    );
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    fireEvent.click(await screen.findByRole("button", { name: "Handlinger for Bo" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Udeluk permanent" }));
    fireEvent.change(screen.getByLabelText(/Begrundelse/), { target: { value: "Spam" } });
    const confirm = screen.getByRole("button", { name: "Udeluk" });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);

    expect(await screen.findByRole("alert")).toHaveTextContent("Du kan ikke udelukke Bo.");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("draws no menu when the author is no longer a member", async () => {
    serveQueue([flaggedPost(17, 8123)]);
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    await screen.findByRole("link", { name: /Vis i kontekst/ });
    await waitFor(() => expect(queryClient.getQueryState(["v1", "members", "aarhus", "one", 7])?.fetchStatus).toBe("idle"));
    expect(screen.queryByRole("button", { name: /Handlinger for/ })).not.toBeInTheDocument();
  });

  it("takes the menu away when a re-read finds the author gone", async () => {
    serveQueue([flaggedPost(17, 8123)]);
    serveAuthor({ liftSuspension: true });
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });
    await screen.findByRole("button", { name: "Handlinger for Bo" });

    // Lifting the suspension of somebody who left deletes their row.
    server.use(
      http.get("*/api/v1/groups/aarhus/members/7", () =>
        HttpResponse.json({ error: { code: "notFound", message: "" } }, { status: 404 }),
      ),
    );
    await queryClient.invalidateQueries({ queryKey: ["v1", "members", "aarhus"] });

    await waitFor(() => expect(screen.queryByRole("button", { name: /Handlinger for/ })).not.toBeInTheDocument());
  });

  it("draws no menu when the viewer may do nothing to the author", async () => {
    serveQueue([flaggedPost(17, 8123)]);
    serveAuthor({});
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });

    await screen.findByRole("link", { name: /Vis i kontekst/ });
    await waitFor(() => expect(queryClient.getQueryState(["v1", "members", "aarhus", "one", 7])?.fetchStatus).toBe("idle"));
    expect(screen.queryByRole("button", { name: /Handlinger for/ })).not.toBeInTheDocument();
  });
});

/**
 * THE SKJULT TAB LISTS WHAT IS HIDDEN, NOT THE REPORTS THAT HID IT. A post a
 * moderator hid from its own ⋮ menu has no flag, so the `post_hidden` flags
 * never showed it. The tab reads `GET /groups/{ref}/hidden-posts` instead.
 */
describe("the Skjult tab", () => {
  const MODERATOR = { id: 9, name: "Mette", avatar: AVATAR };

  function hiddenRow(
    postId: number,
    over: Partial<HiddenPost> = {},
  ): HiddenPost {
    const content = flaggedPost(0, postId).content;
    if (content?.state !== "post") throw new Error("a post");
    content.post.isHidden = true;
    return {
      id: postId,
      group: GROUP,
      hiddenAt: "2026-01-02T00:00:00.000Z",
      reason: "Regel 1: Vær venlig",
      hiddenBy: MODERATOR,
      content,
      can: { unhide: true },
      ...over,
    } as unknown as HiddenPost;
  }

  /** The flags the queue asked for, by `?status=`. */
  let flagStatuses: string[];

  function serveHidden(pages: HiddenPost[][]) {
    let call = 0;
    flagStatuses = [];
    server.use(
      http.get("*/api/v1/groups/aarhus/flags", ({ request }) => {
        flagStatuses.push(new URL(request.url).searchParams.get("status") ?? "");
        return HttpResponse.json({
          data: [],
          page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 },
          meta: { requestId: "r" },
        });
      }),
      http.get("*/api/v1/groups/aarhus/hidden-posts", () =>
        HttpResponse.json({
          data: pages[Math.min(call++, pages.length - 1)],
          page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 },
          meta: { requestId: "r" },
        }),
      ),
    );
  }

  async function openSkjult() {
    render(<ModerationQueue groupRef="aarhus" />, { wrapper });
    await screen.findByText("Ingen indhold afventer gennemgang");
    fireEvent.click(screen.getByRole("button", { name: "Skjult", pressed: false }));
  }

  it("lists the hidden posts, with who hid them, when and why", async () => {
    serveHidden([[hiddenRow(8123)]]);
    await openSkjult();

    expect(await screen.findByText("Skjult af Mette")).toBeInTheDocument();
    expect(screen.getByText("Regel 1: Vær venlig")).toBeInTheDocument();
    expect(screen.getByText("et anmeldt opslag")).toBeInTheDocument();
    // The target of the server's `?fane=post_hidden#skjult-{postId}` permalink.
    expect(document.getElementById("skjult-8123")).not.toBeNull();
    const link = screen.getByRole("link", { name: /Vis i kontekst/ });
    expect(pathOf(link)).toBe("/grupper/aarhus/opslag/8123");
    // The post_hidden FLAGS are not what this tab shows.
    expect(flagStatuses).not.toContain("post_hidden");
  });

  it("says 'Skjult' alone for an old hide, and offers no 'Vis igen' without can.unhide", async () => {
    serveHidden([[hiddenRow(8124, { hiddenBy: null, reason: null, can: { unhide: false } })]]);
    await openSkjult();

    await screen.findByText("et anmeldt opslag");
    const row = document.getElementById("skjult-8124")!;
    expect(row.textContent).toContain("Skjult");
    expect(row.textContent).not.toContain("Skjult af");
    expect(screen.queryByRole("button", { name: /Vis igen/ })).toBeNull();
  });

  it("'Vis igen' unhides the post, and the row leaves the list", async () => {
    serveHidden([[hiddenRow(8125)], []]);
    const unhidden: string[] = [];
    server.use(
      http.post("*/api/v1/posts/:id/unhide", ({ params }) => {
        unhidden.push(String(params.id));
        return HttpResponse.json({ data: { id: Number(params.id) }, meta: { requestId: "r" } });
      }),
    );
    await openSkjult();

    fireEvent.click(await screen.findByRole("button", { name: "Vis igen: opslaget fra Bo" }));

    await waitFor(() => expect(unhidden).toEqual(["8125"]));
    expect(await screen.findByText("Ingen skjulte opslag eller kommentarer")).toBeInTheDocument();
    expect(document.getElementById("skjult-8125")).toBeNull();
  });

  it("says nothing is hidden when nothing is", async () => {
    serveHidden([[]]);
    await openSkjult();

    expect(await screen.findByText("Ingen skjulte opslag eller kommentarer")).toBeInTheDocument();
    expect(screen.queryByText("Ingen resultater")).toBeNull();
  });
});
