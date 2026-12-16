import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import type { ThetaEvent } from "@/lib/hooks/useEvents";

vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({
    data: { id: 3, username: "3", name: "Ida", avatar_template: "" },
  }),
}));
vi.mock("@/components/PostCard", () => ({
  PostCard: ({ post }: { post: { id: number } }) => <article>post-{post.id}</article>,
}));
// The scope under test is a PROP here — what the box would search and upload
// into. Rendering it is the only way to see which group the composer chose.
vi.mock("@/components/RichTextInput", () => ({
  RichTextInput: ({ groupId, kind }: { groupId?: number; kind?: string }) => (
    <textarea aria-label="opslag" data-groupid={groupId === undefined ? "none" : String(groupId)} data-kind={kind} />
  ),
}));

// Where the composer's files would go: the real hook, its scope recorded.
const uploadScopes = vi.hoisted(() => [] as unknown[]);
vi.mock("@/lib/hooks/useAttachments", async (orig) => {
  const actual = await orig<typeof import("@/lib/hooks/useAttachments")>();
  return {
    ...actual,
    useAttachments: ((scope: unknown, ...rest: unknown[]) => {
      uploadScopes.push(scope);
      return (actual.useAttachments as (...args: unknown[]) => unknown)(scope, ...rest);
    }) as typeof actual.useAttachments,
  };
});

import { EventDiscussion } from "../EventDiscussion";

/**
 * THE DISCUSSION GROUP WAS RE-DERIVED ON THE CLIENT, AND GOT IT WRONG
 *
 * `EventDiscussion` read `event.groups[0]?.id` under a comment claiming it was
 * "the event's most permissive hosting group (E5)". `groups` is ordered by
 * `groups.id ASC`; the server's discussion group is ordered by PRIVACY first
 * (`public < private < secret`) and by id only as the tie-break. On an event
 * hosted by a private group with the lower id and a public one with the
 * higher, those disagree — and the disagreement is what the comment write
 * refuses:
 *
 *   - the attachment is uploaded with `scope:{type:"group", id: A}` and
 *     `POST /events/{id}/posts` checks it with `scopeAdmits(row, {scope:
 *     "group", target: B})` -> `422 attachmentNotOwned`, forever;
 *   - `GET /users?inGroup=A` lists the wrong group's members, or 404s.
 *
 * `GroupSummary` carries no `privacyLevel`, so the rule is not expressible on
 * the client at all — which is why the answer is now a FIELD (OSO-417). These
 * pin that the component reads it. The rule itself is the server's and is
 * tested there.
 */

const PRIVATE_LOW = { id: 10, slug: "alfa", name: "Alfa" };
const PUBLIC_HIGH = { id: 20, slug: "beta", name: "Beta" };
const meta = { requestId: "r" };

/* --------------------------------------------------------- the component */

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  localStorage.clear();
});
afterAll(() => server.close());

let queryClient: QueryClient;
beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function multiGroupEvent(discussionGroupId: number | null, can: Partial<ThetaEvent["can"]> = {}): ThetaEvent {
  return {
    id: 1,
    commentCount: 0, postCount: 0,
    groups: [PRIVATE_LOW, PUBLIC_HIGH],
    discussionGroupId,
    can: { comment: true, commentWithAttachment: true, readDiscussion: true, ...can },
  } as unknown as ThetaEvent;
}

const postsPage = (ids: number[]) =>
  server.use(
    http.get("*/api/v1/events/1/posts", () =>
      HttpResponse.json({
        data: ids.map((id) => ({ id })),
        page: { nextCursor: null, prevCursor: null, hasMore: false },
        meta,
      }),
    ),
    // What the opened composer asks for: its group (emoji rights, by id, as
    // an event knows it) and the upload limits.
    http.get("*/api/v1/groups/:ref", ({ params }) =>
      HttpResponse.json({ data: { id: Number(params.ref), slug: "beta", name: "Beta" }, meta }),
    ),
    http.get("*/api/v1/meta", () => HttpResponse.json({ data: {}, meta })),
  );
const noPosts = () => postsPage([]);

describe("EventDiscussion — laid out as the group feed (OSO-1227)", () => {
  it("is a heading and a feed on the page, with no card around them", async () => {
    postsPage([5, 6]);
    render(<EventDiscussion event={{ ...multiGroupEvent(PUBLIC_HIGH.id), postCount: 2 }} />, { wrapper });

    const heading = screen.getByRole("heading", { name: /^Diskussion/ });
    expect(heading).toHaveTextContent("(2)");
    const posts = await screen.findAllByRole("article");
    expect(posts.map((p) => p.textContent)).toEqual(["post-5", "post-6"]);
    // Neither the section nor anything between it and a post is a card: each
    // post's own card is the only frame, as in the group feed.
    const section = heading.closest("section")!;
    expect(section.className).not.toMatch(/rounded-card/);
    // The group feed's reading width, centred on the wider event page.
    expect(section.className).toMatch(/\bmax-w-2xl\b.*\bmx-auto\b|\bmx-auto\b.*\bmax-w-2xl\b/);
    for (const post of posts) {
      let el: HTMLElement | null = post.parentElement;
      while (el && el !== section) {
        expect(el.className).not.toMatch(/rounded-card/);
        el = el.parentElement;
      }
      // The anchor `#opslag-{id}` deep links land on.
      expect(post.parentElement!.id).toMatch(/^opslag-\d+$/);
    }
  });

  it("is the page's h1 on its own page, naming the event for a screen reader (OSO-1339)", async () => {
    noPosts();
    const event = { ...multiGroupEvent(PUBLIC_HIGH.id), title: "Sommerfest" };
    const { unmount } = render(<EventDiscussion event={event} asPage />, { wrapper });
    // jsdom drops the space a browser reads between the two.
    expect(screen.getByRole("heading", { level: 1, name: /^Diskussion ?· Sommerfest$/ })).toBeInTheDocument();
    unmount();
    render(<EventDiscussion event={event} />, { wrapper });
    expect(screen.getByRole("heading", { level: 2, name: "Diskussion" })).toBeInTheDocument();
  });

  it("opens the group feed's composer, scoped to the group the SERVER named", async () => {
    noPosts();
    render(<EventDiscussion event={multiGroupEvent(PUBLIC_HIGH.id)} />, { wrapper });

    expect(await screen.findByText(/Ingen opslag endnu/)).toBeInTheDocument();
    // No inline box: the entry is the feed's own button, and the box is in its dialog.
    expect(screen.queryByLabelText("opslag")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Opret et opslag" }));

    const dialog = screen.getByRole("dialog", { name: "Opret opslag" });
    // `groups[0]` is 10 — the private group, lower id — which is what the old
    // code sent and what the write refuses. The server says 20, and it says so
    // on the event itself, so the scope is settled before the discussion has
    // loaded a single post.
    const box = within(dialog).getByLabelText("opslag");
    expect(box).toHaveAttribute("data-groupid", "20");
    // What the box writes is a post, with a post's headings and lists (OSO-1226).
    expect(box).toHaveAttribute("data-kind", "post");
    expect(within(dialog).getByLabelText("Foto/video")).toBeInTheDocument();
  });

  it("offers no files where the event's discussion takes none", async () => {
    noPosts();
    render(<EventDiscussion event={multiGroupEvent(PUBLIC_HIGH.id, { commentWithAttachment: false })} />, { wrapper });
    fireEvent.click(await screen.findByRole("button", { name: "Opret et opslag" }));
    expect(screen.queryByLabelText("Foto/video")).toBeNull();
  });

  it("offers no composer to a reader who may not write", async () => {
    noPosts();
    render(<EventDiscussion event={multiGroupEvent(PUBLIC_HIGH.id, { comment: false, rsvp: false })} />, { wrapper });
    expect(await screen.findByText(/Ingen opslag endnu/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Opret et opslag" })).toBeNull();
  });

  it("asks a reader who can still sign up to do so, in the composer's place", async () => {
    noPosts();
    render(<EventDiscussion event={multiGroupEvent(PUBLIC_HIGH.id, { comment: false, rsvp: true })} />, { wrapper });
    expect(await screen.findByText(/Ingen opslag endnu/)).toBeInTheDocument();
    expect(screen.getByText("Tilmeld dig for at deltage i snakken.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Opret et opslag" })).toBeNull();
  });
});

/**
 * OSO-785 — a PUBLIC event's discussion is members' and attendees'. Its page
 * opens to anybody with the link; the posts would answer 404, so they are not
 * asked for, and the section says how in instead.
 */
describe("EventDiscussion — a public event, read by someone outside it", () => {
  const outside = (canRsvp: boolean) =>
    ({
      id: 1,
      commentCount: 0,
      postCount: 2,
      groups: [PRIVATE_LOW],
      discussionGroupId: PRIVATE_LOW.id,
      can: { comment: false, commentWithAttachment: false, rsvp: canRsvp, readDiscussion: false },
    }) as unknown as ThetaEvent;

  it("asks them to sign up where they can, and fetches nothing", () => {
    // No handler: `onUnhandledRequest: "error"` fails the case on any fetch.
    render(<EventDiscussion event={outside(true)} />, { wrapper });
    expect(screen.getByText("Tilmeld dig for at deltage i snakken.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Opret et opslag" })).toBeNull();
  });

  it("says whose it is where they cannot", () => {
    render(<EventDiscussion event={outside(false)} />, { wrapper });
    expect(
      screen.getByText("Snakken er for gruppens medlemmer og dem, der deltager."),
    ).toBeInTheDocument();
  });
});

/**
 * OSO-1643: an event with no group has `discussionGroupId: null` and is still
 * written in. Its composer asks no group anything (no handler for one below:
 * `onUnhandledRequest: "error"` fails the case) and files go to the event.
 */
describe("EventDiscussion — an event with no group", () => {
  const groupless = {
    id: 1,
    commentCount: 0,
    postCount: 0,
    groups: [],
    discussionGroupId: null,
    groupless: true,
    can: { comment: true, commentWithAttachment: true, readDiscussion: true },
  } as unknown as ThetaEvent;

  it("offers the composer, scoped to the event and to no group", async () => {
    uploadScopes.length = 0;
    server.use(
      http.get("*/api/v1/events/1/posts", () =>
        HttpResponse.json({ data: [], page: { nextCursor: null, prevCursor: null, hasMore: false }, meta }),
      ),
      http.get("*/api/v1/meta", () => HttpResponse.json({ data: {}, meta })),
    );
    render(<EventDiscussion event={groupless} />, { wrapper });
    fireEvent.click(await screen.findByRole("button", { name: "Opret et opslag" }));

    const dialog = screen.getByRole("dialog", { name: "Opret opslag" });
    expect(within(dialog).getByLabelText("opslag")).toHaveAttribute("data-groupid", "none");
    expect(within(dialog).getByLabelText("Foto/video")).toBeInTheDocument();
    expect(uploadScopes.at(-1)).toEqual({ type: "event", id: 1 });
  });
});
