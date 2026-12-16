import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PostCard as V1PostCard, PostCapabilities, Poll } from "@theta/api-client";
import { PostCard } from "../PostCard";
import { postKey } from "@/lib/hooks/useFeedItem";
import { commentsKey } from "@/lib/hooks/useComments";
import { groupPostsKey } from "@/lib/hooks/useGroupPage";
import { homeFeedKey } from "@/lib/hooks/useHomeFeed";
import { meKey } from "@/lib/hooks/useConversations";
import { __resetLocalComments } from "@/lib/thread";
import { __resetRouteHistory, recordRoute } from "@/lib/routeHistory";

// Mock next/link to render a plain anchor
vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

// PostCard renders author names inside ProfileHoverCard, which (via
// useSendMessageById, for its "Send besked" button) calls useRouter() from
// next/navigation — that throws outside a real Next App Router tree, which
// this render tree is not. Mock it like next/link above.
const mockPush = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/grupper/test-group/opslag/1",
}));

// Mock useCurrentUser to return a controllable user
let mockCurrentUser: { id: number; username: string; name: string; avatar_template: string } | null = null;
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: mockCurrentUser }),
}));

const server = setupServer();

beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  mockCurrentUser = null;
  mockPush.mockClear();
});
afterAll(() => server.close());

const NO_CAPABILITIES: PostCapabilities = {
  edit: false,
  delete: false,
  hide: false,
  unhide: false,
  react: false,
  comment: false,
  flag: false,
  reportIllegal: false,
  pin: false,
  unpin: false,
  makePublic: false,
  makePrivate: false,
  addToDocuments: false,
  shareInChat: false,
  removalNotifiesAuthor: false,
  bookmark: false,
};

function makePost(overrides: Partial<V1PostCard> = {}): V1PostCard {
  return {
    id: 1,
    group: { id: 1, name: "Test Group", slug: "test-group" },
    author: {
      id: 10,
      name: "Test User",
      avatar: {
        small: "https://example.com/s.png",
        medium: "https://example.com/avatar.png",
        large: "https://example.com/l.png",
      },
    },
    authorAffiliation: null,
    isAnonymous: false,
    anonymousAuthorRef: null,
    title: "Test post title that is unique and different from excerpt",
    bodyHtml: "",
    excerpt: "This is a test excerpt",
    attachments: [],
    polls: [],
    createdAt: new Date().toISOString(),
    // Published — the ordinary case. `null` is a post still waiting on a video
    // (OSO-490) and has its own describe below.
    publishedAt: new Date().toISOString(),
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
    /** OSO-582: on the card now, not only on the detail document. */
    isHidden: false,
    broadcast: null,
    can: { ...NO_CAPABILITIES, react: true, comment: true },
    permalink: "/grupper/test-group/opslag/1",
    ...overrides,
  } as V1PostCard;
}

function renderPostCard(post: V1PostCard) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <PostCard post={post} />
    </QueryClientProvider>
  );
}

function openMenu() {
  const menuButton = screen.getAllByRole("button").find((btn) => btn.querySelector("circle"));
  expect(menuButton).toBeDefined();
  fireEvent.click(menuButton!);
  return menuButton!;
}

describe("PostCard", () => {
  it("shows author name and avatar for normal posts", () => {
    renderPostCard(makePost());

    expect(screen.getByText("Test User")).toBeDefined();
    // The profile link is built from the author's ID, never the handle.
    const profileLinks = screen
      .getAllByRole("link")
      .filter((link) => link.getAttribute("href") === "/profil/10");
    expect(profileLinks.length).toBeGreaterThanOrEqual(1);
  });

  it("badges a bot's post next to its author name", () => {
    renderPostCard(
      makePost({
        author: {
          id: 10,
          name: "Hjælperen",
          avatar: {
            small: "https://example.com/s.png",
            medium: "https://example.com/avatar.png",
            large: "https://example.com/l.png",
          },
          isBot: true,
        } as V1PostCard["author"],
      }),
    );

    expect(screen.getByText("Hjælperen")).toBeDefined();
    expect(screen.getByTitle("Skrevet af en AI-bot, ikke en person")).toBeDefined();
  });

  it("shows the author's verification badge beside the name (contracts §6)", () => {
    renderPostCard(makePost({ authorBadge: { text: "Formand · DN Hjørring", provider: { slug: "dn", shortName: "DN" } } }));
    expect(screen.getByText("Formand · DN Hjørring")).toBeDefined();
    expect(screen.getByTitle("Bekræftet af DN")).toBeDefined();
  });

  it("lets a long verification badge give way on a narrow screen, so the 'via' chip and the time stay visible", () => {
    renderPostCard(
      makePost({
        authorBadge: { text: "Sagsbehandler · DN Ringkøbing-Skjern", provider: { slug: "dn", shortName: "DN" } },
        viaApp: { name: "Vores DN", logoUrl: "https://vores.example.test/logo.png", postedAsApp: false },
      }),
    );
    const badge = screen.getByTitle("Bekræftet af DN");
    expect(badge.className).toContain("min-w-0");
    expect(badge.className).not.toContain("shrink-0");
    const chip = screen.getByTitle("Skrevet via Vores DN");
    expect(chip.className).toContain("shrink-0");
    // On a phone the chip is the app's logo; its words stay for screen readers.
    expect(screen.getByText("via Vores DN").className).toMatch(/(^| )sr-only( |$)/);
    expect(screen.getByText("via Vores DN").className).toContain("sm:not-sr-only");
  });

  it("lets the overgruppe chip truncate inside the header row, so it never runs past the time and the menu (OSO-1460)", () => {
    renderPostCard(makePost({ authorAffiliation: { id: 2 as never, name: "Grønne Gårdlaug i hele Danmark", slug: "gronne" } }));
    const chip = screen.getByTitle("Administrator i overgruppen Grønne Gårdlaug i hele Danmark");
    // jsdom cannot measure: the class contract is what keeps it inside. It may
    // shrink (min-w-0), never past its line (max-w-full), and its name ellipses.
    expect(chip.className).toContain("min-w-0");
    expect(chip.className).toContain("max-w-full");
    expect(chip.className).not.toContain("shrink-0");
    expect(within(chip).getByText("Grønne Gårdlaug i hele Danmark").className).toContain("truncate");
    // Its row wraps and may itself shrink, so the menu beside it keeps its place.
    const row = chip.parentElement!;
    expect(row.className).toContain("flex-wrap");
    expect(row.className).toContain("min-w-0");
  });

  /** Contracts §4: a connected app's own post is bylined by the app, not its bot account. */
  it("bylines an app's own post with the app's name and logo, with no bot badge and no profile link", () => {
    renderPostCard(
      makePost({
        author: {
          id: 99,
          name: "Vores DN",
          avatar: { small: "https://example.com/s.png", medium: "https://example.com/m.png", large: "https://example.com/l.png" },
          isBot: true,
        } as V1PostCard["author"],
        viaApp: { name: "Vores DN", logoUrl: "https://vores.example.test/logo.png", postedAsApp: true },
      }),
    );
    expect(screen.getByTitle("Opslaget er skrevet af Vores DN")).toHaveTextContent("Vores DN");
    expect(screen.queryByTitle("Skrevet af en AI-bot, ikke en person")).toBeNull();
    expect(screen.queryByText("via Vores DN")).toBeNull();
    expect(document.querySelector('img[src="https://vores.example.test/logo.png"]')).not.toBeNull();
    expect(screen.getAllByRole("link").filter((a) => a.getAttribute("href") === "/profil/99")).toHaveLength(0);
  });

  it("chips a person's post written through an app 'via <app>'", () => {
    renderPostCard(makePost({ viaApp: { name: "Vores DN", logoUrl: null, postedAsApp: false } }));
    expect(screen.getByText("Test User")).toBeDefined();
    expect(screen.getByText("via Vores DN")).toBeDefined();
  });

  it("draws the app's card under the body (contracts §4.1)", () => {
    renderPostCard(
      makePost({
        appCard: {
          externalId: "sag-1",
          title: "Lokalplan 1234",
          subtitle: null,
          badge: { text: "Under vurdering", tone: "info" },
          fields: [],
          body: null,
          actions: [],
          link: { label: "Åbn i Vores DN", url: "https://vores.example.test/sager/1" },
          app: { name: "Vores DN", logoUrl: null },
          updatedAt: new Date().toISOString(),
        },
      }),
    );
    const card = screen.getByRole("region", { name: "Handlingsboks fra Vores DN" });
    expect(within(card).getByRole("heading", { name: "Lokalplan 1234" })).toBeDefined();
    expect(within(card).getByText("Under vurdering")).toBeDefined();
  });

  it("shows no badge for a person's post", () => {
    renderPostCard(makePost());

    expect(screen.queryByTitle("Skrevet af en AI-bot, ikke en person")).toBeNull();
  });

  /**
   * THE REGRESSION RULING O-21a IS ABOUT — a real row, not a hypothetical
   *
   * User 181's `username` is the string "10181", and 10181 is ALSO the id of a
   * different, real user. Ten accounts in `theta_port` are like this and all
   * ten are genuine migrated Theta accounts:
   *
   *     SELECT count(*) FROM users a
   *       JOIN users b ON b.username = a.id::text AND b.id <> a.id;   -- 10
   *
   * The card used to render `/profil/${post.author_username}`, which for this
   * post produced `/profil/10181` — a STRANGER'S profile. There is no handle
   * on the v1 wire to build one from any more (O-21), which is what makes the
   * mistake unavailable rather than merely unmade.
   */
  it("links an author by id, and nothing else is available to link by", () => {
    renderPostCard(
      makePost({
        author: {
          id: 181,
          name: "Rigtig Bruger",
          avatar: { small: "", medium: "", large: "" },
        } as V1PostCard["author"],
      })
    );

    const hrefs = screen.getAllByRole("link").map((link) => link.getAttribute("href"));

    expect(hrefs).toContain("/profil/181");
    expect(hrefs).not.toContain("/profil/10181");
  });

  /**
   * `author` is null when the account is gone. There is no profile to open, so
   * the name renders unlinked rather than pointing at `/profil/null`.
   */
  it("renders a missing author without a profile link", () => {
    renderPostCard(makePost({ author: null }));

    expect(screen.getByText("Anonym")).toBeDefined();
    const hrefs = screen.getAllByRole("link").map((link) => link.getAttribute("href"));
    expect(hrefs.some((h) => h?.startsWith("/profil/"))).toBe(false);
  });

  it('shows "Anonym" when the post is anonymous and the viewer may not see through it', () => {
    renderPostCard(makePost({ isAnonymous: true, author: null }));

    expect(screen.getByText("Anonym")).toBeDefined();
    expect(screen.queryByText("Test User")).toBeNull();
  });

  /**
   * The server withholds the author from anybody the post is anonymous TO, so
   * a populated author on an anonymous post means "you may see this". If it is
   * somebody else, the viewer is a moderator — and must see that it was posted
   * anonymously, not just the name.
   */
  it('shows "Anonym (Navn)" when the server de-anonymised somebody else\'s post', () => {
    mockCurrentUser = { id: 99, username: "m", name: "Mod User", avatar_template: "" };

    renderPostCard(makePost({ isAnonymous: true }));

    expect(screen.getByText("(Test User)")).toBeDefined();
    // Never the plain name on its own, which would read as an open post.
    expect(screen.queryByText("Test User")).toBeNull();
  });

  it('shows "Dig (anonymt)" on the viewer\'s own anonymous post', () => {
    mockCurrentUser = {
      id: 10,
      username: "testuser",
      name: "Test User",
      avatar_template: "/avatar/{size}/10.png",
    };

    renderPostCard(makePost({ isAnonymous: true }));

    expect(screen.getByText("Dig (anonymt)")).toBeDefined();
  });

  /**
   * THE THREE CHECKS THAT USED TO BE `current_user_role`
   *
   * `isMod` (`role === "admin" || role === "moderator"`), `isMember` (the same
   * field read as a boolean) and `canFlag` (a formula over both plus
   * `isAuthor`) each restated an authorisation rule the server already
   * applies. D11 took the role off the wire; these cases now set `can` — the
   * same predicate the route enforces — and assert the affordance follows it.
   */
  it("offers Redigér and Slet when can.edit and can.delete say so", () => {
    mockCurrentUser = { id: 10, username: "u", name: "Test User", avatar_template: "" };

    renderPostCard(makePost({ can: { ...NO_CAPABILITIES, edit: true, delete: true } }));
    openMenu();

    expect(screen.getByText("Redigér")).toBeDefined();
    expect(screen.getByText("Slet")).toBeDefined();
  });

  it("offers no edit or delete action when the capabilities are false", () => {
    mockCurrentUser = { id: 99, username: "o", name: "Other User", avatar_template: "" };

    renderPostCard(makePost({ can: { ...NO_CAPABILITIES, flag: true } }));
    openMenu();

    expect(screen.queryByText("Redigér")).toBeNull();
    expect(screen.queryByText("Slet")).toBeNull();
    expect(screen.queryByText("Skjul")).toBeNull();
    expect(screen.getByText("Anmeld")).toBeDefined();
  });

  /** OSO-1047: a member, on a group post that has somebody else on it. */
  it("offers Skriv til deltagerne when there is somebody else on the post, and opens Ny besked with it", () => {
    mockCurrentUser = { id: 99, username: "o", name: "Other User", avatar_template: "" };
    renderPostCard(makePost());
    openMenu();
    fireEvent.click(screen.getByText("Skriv til deltagerne"));
    expect(mockPush).toHaveBeenCalledWith("/beskeder/ny?opslag=1");
  });

  it.each([
    ["my own post with no comments", { id: 10 }, {}],
    ["an anonymous post with no comments, author revealed or not", { id: 99 }, { isAnonymous: true }],
    ["a post I may not react to", { id: 99 }, { can: { ...NO_CAPABILITIES } }],
    ["an event's post", { id: 99 }, { permalink: "/begivenheder/7#opslag-1" }],
  ])("offers no Skriv til deltagerne on %s", (_, user, overrides) => {
    mockCurrentUser = { ...user, username: "u", name: "U", avatar_template: "" };
    renderPostCard(makePost(overrides));
    openMenu();
    expect(screen.queryByText("Skriv til deltagerne")).toBeNull();
  });

  it("offers Skriv til deltagerne on my own post once it has comments", () => {
    mockCurrentUser = { id: 10, username: "u", name: "Test User", avatar_template: "" };
    renderPostCard(makePost({ replyCount: 2 }));
    openMenu();
    expect(screen.getByText("Skriv til deltagerne")).toBeDefined();
  });

  it("offers Skjul to whoever the server says may hide the post", () => {
    mockCurrentUser = { id: 99, username: "m", name: "Mod User", avatar_template: "" };

    renderPostCard(makePost({ can: { ...NO_CAPABILITIES, hide: true, delete: true } }));
    openMenu();

    expect(screen.getByText("Skjul")).toBeDefined();
  });

  /**
   * OSO-378: a moderator could hide a post and then find no way back. "Vis
   * igen" is `hide`'s mirror, drawn from `can.unhide` and nothing else — the
   * detail document is the one that says `isHidden`, and it also gets the
   * "Skjult" chip so the menu item has something to read against.
   */
  it("offers Vis igen only when can.unhide says so, and marks the post Skjult", () => {
    mockCurrentUser = { id: 99, username: "m", name: "Mod User", avatar_template: "" };

    renderPostCard(makePost({ can: { ...NO_CAPABILITIES, hide: true, delete: true } }));
    openMenu();
    expect(screen.queryByText("Vis igen")).toBeNull();
    expect(screen.queryByText("Skjult")).toBeNull();
  });

  /**
   * OSO-582. The feed used to contain no held row at all — the server filtered
   * `hidden_at IS NULL` for every principal — so "dimmed and marked" is a
   * state that could not be reached from a feed card. It can now, for the
   * post's author and for a moderator of its group, and the card must not read
   * as a live post among live posts.
   */
  it("chips a held post at full strength: faded text fell below 4.5:1", () => {
    const live = renderPostCard(makePost({}));
    expect(live.container.firstElementChild!.className).not.toContain("opacity-60");
    expect(screen.queryByText("Skjult")).toBeNull();
    live.unmount();

    const held = renderPostCard(makePost({ isHidden: true }));
    expect(held.container.firstElementChild!.className).not.toContain("opacity-60");
    expect(screen.getByText("Skjult")).toBeDefined();
  });

  it("Vis igen POSTs /unhide and refetches the post", async () => {
    mockCurrentUser = { id: 99, username: "m", name: "Mod User", avatar_template: "" };
    const seen: string[] = [];
    server.use(
      http.post("/api/v1/posts/:id/unhide", ({ request }) => {
        seen.push(new URL(request.url).pathname);
        return HttpResponse.json({
          data: { id: 1, isHidden: false, can: { ...NO_CAPABILITIES, hide: true } },
          meta: { requestId: "req_test" },
        });
      }),
    );
    const hidden = {
      ...makePost({ can: { ...NO_CAPABILITIES, unhide: true, delete: true } }),
      isHidden: true,
    } as V1PostCard;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    render(
      <QueryClientProvider client={qc}>
        <PostCard post={hidden} />
      </QueryClientProvider>
    );

    expect(screen.getByText("Skjult")).toBeDefined();
    openMenu();
    expect(screen.queryByText("Skjul")).toBeNull();
    fireEvent.click(screen.getByText("Vis igen"));

    await waitFor(() => expect(seen).toEqual(["/api/v1/posts/1/unhide"]));
    // The card STAYS (unlike hide, which drops it) and re-reads itself: both
    // feeds plus the detail document, which is what draws the chip and the menu.
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: postKey(1) })
    );
    expect(screen.getByText("Test User")).toBeDefined();
  });

  // OSO-1634: "Del i gruppechatten", on the server's word only.
  it("offers Del i gruppechatten on can.shareInChat, POSTs it and re-reads the post", async () => {
    mockCurrentUser = { id: 99, username: "m", name: "Member", avatar_template: "" };
    const seen: string[] = [];
    server.use(
      http.post("/api/v1/posts/:id/share-in-chat", ({ request }) => {
        seen.push(new URL(request.url).pathname);
        return HttpResponse.json({ data: { id: 1, can: NO_CAPABILITIES }, meta: { requestId: "req_test" } });
      }),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    render(
      <QueryClientProvider client={qc}>
        <PostCard post={makePost({ can: { ...NO_CAPABILITIES, shareInChat: true } })} />
      </QueryClientProvider>
    );
    openMenu();
    fireEvent.click(screen.getByText("Del i gruppechatten"));
    await waitFor(() => expect(seen).toEqual(["/api/v1/posts/1/share-in-chat"]));
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: postKey(1) }));
  });

  it("offers no Del i gruppechatten without can.shareInChat", () => {
    mockCurrentUser = { id: 99, username: "m", name: "Member", avatar_template: "" };
    renderPostCard(makePost({ can: { ...NO_CAPABILITIES, flag: true } }));
    openMenu();
    expect(screen.queryByText("Del i gruppechatten")).toBeNull();
  });

  it("draws no reaction picker when can.react is false", () => {
    mockCurrentUser = { id: 99, username: "v", name: "Visitor", avatar_template: "" };

    renderPostCard(makePost({ can: { ...NO_CAPABILITIES } }));

    // The "Reagér" button is still drawn — it prompts to join — but the
    // comment box a member gets is not.
    expect(screen.queryByPlaceholderText(/kommentar/i)).toBeNull();
  });

  it("renders a poll from the post's structured polls", () => {
    const poll = {
      id: 7,
      name: "Favorite color?",
      type: "regular",
      status: "open",
      results: "always",
      chartType: "bar",
      votersVisible: false,
      min: null,
      max: null,
      voterCount: 5,
      options: [
        { digest: "opt-red", html: "<p>Red</p>", voteCount: 2 },
        { digest: "opt-blue", html: "<p>Blue</p>", voteCount: 3 },
      ],
      myVotes: [],
      can: { vote: true },
    } as unknown as Poll;

    renderPostCard(makePost({ polls: [poll] }));

    expect(screen.getByText("Favorite color?")).toBeDefined();
    expect(screen.getByText("Red")).toBeDefined();
    expect(screen.getByText("Blue")).toBeDefined();
  });

  /**
   * ONE `attachments` ARRAY (C16/U11). The gallery and its grid variants come
   * from the same ordered list, so a post with three images and two grid
   * renditions can no longer render a gallery with a hole in it.
   *
   * The second attachment has NO renditions — that is what a video, an audio
   * file or a PDF scan looks like — and reading `renditions.grid` off it
   * without checking is how a thumbnail grid downloads a 40 MB original.
   */
  it("renders the images out of the single attachments array", () => {
    renderPostCard(
      makePost({
        attachments: [
          {
            id: 1,
            uploadId: 11,
            kind: "image",
            status: "ready",
            position: 0,
            url: "https://example.com/img1.jpg",
            renditions: { thumb: "https://example.com/t1.jpg", grid: "https://example.com/g1.jpg" },
            filename: "img1.jpg",
            contentType: "image/jpeg",
            filesize: 100,
            width: 800,
            height: 600,
          },
          {
            id: 2,
            uploadId: 12,
            kind: "image",
            status: "ready",
            position: 1,
            url: "https://example.com/img2.jpg",
            renditions: null,
            filename: "img2.jpg",
            contentType: "image/jpeg",
            filesize: 100,
            width: 800,
            height: 600,
          },
        ] as V1PostCard["attachments"],
      })
    );

    const sources = Array.from(document.querySelectorAll("img")).map((i) => i.getAttribute("src"));
    expect(sources.length).toBeGreaterThanOrEqual(2);
    // The one with no renditions falls back to its original rather than
    // reading `.grid` off null.
    expect(sources).toContain("https://example.com/img2.jpg");
  });

  it("ignores a non-image attachment when building the gallery", () => {
    renderPostCard(
      makePost({
        attachments: [
          {
            id: 3,
            uploadId: 13,
            kind: "file",
            status: "ready",
            position: 0,
            url: "https://example.com/scan.pdf",
            renditions: null,
            filename: "scan.pdf",
            contentType: "application/pdf",
            filesize: 40_000_000,
            width: null,
            height: null,
          },
        ] as V1PostCard["attachments"],
      })
    );

    const sources = Array.from(document.querySelectorAll("img")).map((i) => i.getAttribute("src"));
    expect(sources).not.toContain("https://example.com/scan.pdf");
  });

  it("shows one pill per emoji with its own count, mine said so (OSO-1242)", () => {
    renderPostCard(
      makePost({
        reactions: {
          counts: [
            { emoji: "👍", count: 5, mine: false, url: null },
            { emoji: "❤️", count: 2, mine: true, url: null },
          ],
          mine: "❤️",
        },
      })
    );

    expect(screen.getByRole("button", { name: "👍 5" })).not.toHaveAccessibleDescription();
    expect(screen.getByRole("button", { name: "❤️ 2" })).toHaveAccessibleDescription("Din reaktion");
  });

  /**
   * ON THE POST'S OWN PAGE TOO (OSO-774/OSO-1315): the same tab as in a feed,
   * at every width. It is the way to the group, and on a phone the only thing
   * naming it; the page has no "‹" chip pointing back at the same place.
   */
  it("heads the post's own page with the same group tab", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const base = makePost();
    const name = "Danmarks Digitale Frivillige - Admins og Moderatorer";
    const { container } = render(
      <QueryClientProvider client={qc}>
        <PostCard post={{ ...base, group: { ...base.group, name } }} showGroup variant="detail" />
      </QueryClientProvider>,
    );

    const tab = screen.getByRole("link", { name });
    expect(tab.getAttribute("href")).toBe(`/grupper/${base.group.slug}`);
    expect(container.firstElementChild?.firstElementChild).toBe(tab);
  });

  /**
   * OSO-774: from the group's feed to a post and up the tab again is a step
   * back, so the reader lands where they were in the feed, not at its top.
   * From anywhere else (the bell, a shared link) and in a feed, it opens it.
   */
  it("steps back from the post's page to the group behind it, and opens the group otherwise", () => {
    const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
    const base = makePost();
    const group = `/grupper/${base.group.slug}`;
    const post = `${group}/opslag/${base.id}`;
    const draw = (variant: "detail" | "feed") => {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      return render(
        <QueryClientProvider client={qc}>
          <PostCard post={base} showGroup variant={variant} />
        </QueryClientProvider>,
      );
    };
    const clickTab = () => fireEvent.click(screen.getByRole("link", { name: base.group.name }));
    try {
      __resetRouteHistory();
      window.history.replaceState(null, "", post);
      recordRoute(group);
      recordRoute(post);

      const detail = draw("detail");
      expect(clickTab()).toBe(false);
      expect(back).toHaveBeenCalledOnce();
      detail.unmount();

      back.mockClear();
      const feed = draw("feed");
      expect(clickTab()).toBe(true);
      expect(back).not.toHaveBeenCalled();
      feed.unmount();

      __resetRouteHistory();
      recordRoute("/notifikationer");
      recordRoute(post);
      draw("detail");
      expect(clickTab()).toBe(true);
      expect(back).not.toHaveBeenCalled();
    } finally {
      back.mockRestore();
      __resetRouteHistory();
      window.history.replaceState(null, "", "/");
    }
  });

  /**
   * IN A FEED THE GROUP IS A BAR across the card's top: the home feed mixes
   * every group the viewer is in, so each card says its own, by name alone.
   */
  it("heads a feed card with a bar naming its group, the whole of it a link to the group", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const base = makePost();
    qc.setQueryData(meKey, { id: 1, name: "Læser" });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <PostCard post={base} showGroup />
      </QueryClientProvider>,
    );

    const tab = screen.getByRole("link", { name: base.group.name });
    expect(tab.getAttribute("href")).toBe(`/grupper/${base.group.slug}`);
    expect(tab.textContent).toBe(base.group.name);
    expect(tab.querySelector("img")).toBeNull();
    // The bar is the card's first thing, above the author row.
    expect(container.firstElementChild?.firstElementChild).toBe(tab);
  });

  /**
   * `title` is `string | null` and means it (C3). The 55,049 posts whose title
   * was a `crypto.randomUUID()` — generated only because a post required a
   * topic and a topic required a title — are not on the v1 wire, so the card
   * no longer carries a regex to detect one.
   */
  /**
   * An event discussion post has no page of its own: the server's permalink
   * is its place on the event page. The card used to build the group-post
   * address for every post, which for an event post was "findes ikke".
   */
  it("links a post to the server's permalink — an event post to the event page", () => {
    renderPostCard(makePost({ title: "Til begivenheden", permalink: "/begivenheder/7#opslag-1" }));
    expect(screen.getByRole("heading", { name: "Til begivenheden" }).closest("a")?.getAttribute("href")).toBe(
      "/begivenheder/7#opslag-1",
    );
  });

  it("heads its own page with one h1 naming the author and the title, title or not", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <PostCard post={makePost({ title: "Fællesspisning" })} variant="detail" />
      </QueryClientProvider>,
    );
    expect(screen.getAllByRole("heading").map((h) => [h.tagName, h.textContent])).toEqual([["H1", expect.stringMatching(/^Opslag af .+: Fællesspisning$/)]]);
    unmount();
    render(
      <QueryClientProvider client={qc}>
        <PostCard post={makePost({ title: null, excerpt: "Bare tekst" })} variant="detail" />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(/^Opslag af [^:]+$/);
  });

  it("renders no title heading when the post has no title, only the post's own", () => {
    renderPostCard(makePost({ title: null, excerpt: "Bare tekst" }));
    expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual([expect.stringMatching(/^Opslag af /)]);
  });

  /**
   * OSO-1600: a screen reader reaches the comments only
   * after the whole post, so the top line says how lively it is first — and
   * each post is a heading, so "next heading" reaches it, title or not.
   */
  it("says its comments (not replies) and reactions after the time", () => {
    renderPostCard(makePost({
      topLevelCommentCount: 2,
      replyCount: 5,
      reactions: { counts: [{ emoji: "👍", count: 3, mine: false, url: null }, { emoji: "❤️", count: 1, mine: false, url: null }], mine: null },
    }));
    expect(screen.getByText("2 kommentarer").parentElement).not.toHaveClass("sr-only");
    // The reactions are for a screen reader only: the pills under the post show them.
    expect(screen.getByText("4 reaktioner").parentElement).toHaveClass("sr-only");
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/^Opslag af /);
  });

  it("says nought too, to a screen reader only", () => {
    renderPostCard(makePost({ topLevelCommentCount: 0, replyCount: 0 }));
    expect(screen.getByText("0 kommentarer").parentElement).toHaveClass("sr-only");
    expect(screen.getByText("0 reaktioner").parentElement).toHaveClass("sr-only");
  });

  it("writes thousands out", () => {
    renderPostCard(makePost({ topLevelCommentCount: 2431, replyCount: 2431 }));
    expect(screen.getByText("2.431 kommentarer")).toBeInTheDocument();
  });

  it("leaves the counts off a channel follow-on row, but still says it was edited", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <PostCard post={makePost({ topLevelCommentCount: 2, editedAt: new Date().toISOString() })} variant="channel" followOn />
      </QueryClientProvider>,
    );
    expect(screen.queryByText("2 kommentarer")).toBeNull();
    expect(screen.getByText("redigeret")).toBeInTheDocument();
  });

  /**
   * OSO-576. The same title on two screens was drawn two different ways: the
   * feed heading carried no `text-*` at all, so its size was whatever the page
   * around the card set, and the detail heading's Inter override lost to
   * `globals.css`'s unlayered `h1 { font-family: "Neureal" }` and rendered in
   * the display face. Both arms now share one class string, so a title that
   * changes has to change in both places at once.
   */
  describe("the title looks the same in a feed and on the post's own page", () => {
    function titleClasses(variant?: "detail") {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const { unmount } = render(
        <QueryClientProvider client={qc}>
          <PostCard post={makePost({ title: "En overskrift" })} variant={variant} />
        </QueryClientProvider>,
      );
      // On the post's own page the title is no heading: the page's h1 says it (OSO-1339).
      const heading = variant ? screen.getByText("En overskrift") : screen.getByRole("heading", { name: "En overskrift" });
      const classes = heading.className.split(/\s+/);
      unmount();
      return classes;
    }

    it("gives both an explicit size instead of inheriting the page's", () => {
      expect(titleClasses()).toContain("text-base");
      expect(titleClasses("detail")).toContain("text-base");
    });

    it("sets the body face on both, so neither falls back to the display one", () => {
      expect(titleClasses()).toContain("[font-family:var(--font-inter)]");
      expect(titleClasses("detail")).toContain("[font-family:var(--font-inter)]");
    });

    /**
     * The other half, and the half a class assertion cannot see: that override
     * was already on the `<h1>` and had never once taken effect. `globals.css`
     * set `h1 { font-family: "Neureal" }` OUTSIDE any cascade layer, and an
     * unlayered declaration beats one in `@layer utilities` however specific it
     * is — so the detail title rendered in the display face while the identical
     * title in a feed rendered in Inter. jsdom loads no stylesheet, so the
     * source is what gets read.
     */
    it("keeps the global h1 face in a layer, so a heading can override it", () => {
      const css = readFileSync(resolve(process.cwd(), "app/globals.css"), "utf8");
      const rule = /@layer base \{\s*h1 \{\s*font-family:/;
      expect(rule.test(css)).toBe(true);
    });
  });
});

/**
 * ============================================================================
 * A POST THAT IS WAITING ON ITS VIDEO — OSO-490 §5
 * ============================================================================
 *
 * `publishedAt === null` means the worker has not finished encoding, and the
 * server hands such a row to its AUTHOR AND NOBODY ELSE. So everything below
 * is what the person who wrote it sees while nobody else can see it at all:
 * their post, dimmed, with one line where the controls would be.
 *
 * The controls are withheld because there is nothing behind them yet, not
 * because they are forbidden — the counts are the published ones for the
 * author too, so a reaction row here would be a row that never fills.
 */
describe("PostCard while a video is still encoding", () => {
  const encoding = (over: Partial<V1PostCard> = {}) =>
    makePost({
      publishedAt: null,
      attachments: [
        {
          id: 1,
          uploadId: 11,
          kind: "video",
          position: 0,
          status: "processing",
          url: null,
          renditions: null,
          posterUrl: null,
          filename: "klip.mp4",
          contentType: "video/mp4",
          filesize: 100,
          width: null,
          height: null,
        },
      ] as V1PostCard["attachments"],
      ...over,
    });

  it("says when it goes out, at full strength (OSO-1698)", () => {
    const { container } = renderPostCard(encoding());

    expect(screen.getByText("Udgives, når videoen er klar")).toBeTruthy();
    expect(container.querySelector("[data-pending]")).not.toBeNull();
    expect(container.firstElementChild!.className).not.toContain("opacity-60");
  });

  it("withholds the reaction and comment controls", () => {
    mockCurrentUser = {
      id: 10,
      username: "test",
      name: "Test User",
      avatar_template: "https://example.com/{size}.png",
    };
    renderPostCard(encoding());

    // `PostActionRow`'s three affordances, and the comment box under them.
    // No Del either (OSO-927): a held-back post has no reader to send it to.
    expect(screen.queryByText("Reagér")).toBeNull();
    expect(screen.queryByRole("button", { name: "Del opslaget" })).toBeNull();
    expect(screen.queryByText("Kommentér")).toBeNull();
    expect(screen.queryByPlaceholderText(/kommentar/i)).toBeNull();
  });

  it("shows the author the placeholder rather than a player", () => {
    const { container } = renderPostCard(encoding());

    expect(screen.getByText("Videoen behandles…")).toBeTruthy();
    expect(container.querySelector("video")).toBeNull();
  });

  it("draws a published post normally", () => {
    const { container } = renderPostCard(makePost());

    expect(screen.queryByText("Udgives, når videoen er klar")).toBeNull();
    expect(container.querySelector("[data-pending]")).toBeNull();
  });
});

/**
 * ============================================================================
 * "FJERN VIDEO" IS THE RECOVERY EDIT — OSO-490 §2/§5
 * ============================================================================
 *
 * A post whose transcode FAILED is stuck: nothing will ever publish it,
 * because the attachment holding it back can never become ready. The way out
 * is an ordinary `PATCH /posts/{id}` with that attachment dropped — the same
 * route any edit takes, which notices nothing pending is left and publishes
 * the post through the one `publishPost` the transcode job also calls.
 *
 * The assertion that matters is the REQUEST BODY: the failed id must not be
 * in it (the server refuses a `failed` id at attach time and would answer
 * 422), and the ready ones must be, or the edit deletes the member's picture
 * while rescuing their post.
 */
describe("PostCard and a video that could not be processed", () => {
  const failedPost = () =>
    makePost({
      publishedAt: null,
      can: { ...NO_CAPABILITIES, edit: true },
      attachments: [
        {
          id: 1, uploadId: 11, kind: "image", position: 0, status: "ready",
          url: "https://example.com/foto.jpg", renditions: null, posterUrl: null,
          filename: "foto.jpg", contentType: "image/jpeg", filesize: 1,
          width: null, height: null,
        },
        {
          id: 2, uploadId: 22, kind: "video", position: 1, status: "failed",
          url: null, renditions: null, posterUrl: null,
          filename: "klip.mp4", contentType: "video/mp4", filesize: 1,
          width: null, height: null,
        },
      ] as V1PostCard["attachments"],
    });

  it("sends the post's other attachments and drops the failed one", async () => {
    let sent: { attachments?: { uploadId: number }[] } | null = null;
    server.use(
      http.patch("/api/v1/posts/:id", async ({ request }) => {
        sent = (await request.json()) as { attachments?: { uploadId: number }[] };
        return HttpResponse.json({
          data: makePost({ publishedAt: new Date().toISOString() }),
          meta: { requestId: "req_test" },
        });
      })
    );

    renderPostCard(failedPost());

    expect(screen.getByText("Videoen kunne ikke behandles")).toBeTruthy();
    fireEvent.click(screen.getByText("Fjern video"));

    await waitFor(() => expect(sent).not.toBeNull());
    expect(sent!.attachments).toEqual([{ uploadId: 11 }]);
    // The body is NOT sent: the author is not editing their text, and this
    // component's guess at their markdown is the round trip §1.12 deleted.
    expect(sent).not.toHaveProperty("bodyMarkdown");
  });

  it("does not offer the action to a viewer who may not edit", () => {
    const post = failedPost();
    renderPostCard(makePost({ ...post, can: { ...NO_CAPABILITIES } }));

    expect(screen.getByText("Videoen kunne ikke behandles")).toBeTruthy();
    expect(screen.queryByText("Fjern video")).toBeNull();
  });
});

/** OSO-919: an image and a video are one gallery, side by side. */
describe("PostCard with images and videos together", () => {
  const image = (id: number, position: number) => ({
    id, uploadId: id * 10, kind: "image", position, status: "ready",
    url: `https://example.com/foto${id}.jpg`, renditions: null, posterUrl: null,
    filename: `foto${id}.jpg`, contentType: "image/jpeg", filesize: 1, width: 800, height: 600,
  });
  const video = (id: number, position: number, status = "ready") => ({
    id, uploadId: id * 10, kind: "video", position, status,
    url: status === "ready" ? `https://example.com/klip${id}.mp4` : null,
    renditions: null, posterUrl: status === "ready" ? `https://example.com/poster${id}.jpg` : null,
    filename: `klip${id}.mp4`, contentType: "video/mp4", filesize: 1, width: 1280, height: 720,
  });
  const withMedia = (...attachments: object[]) =>
    makePost({ attachments: attachments as V1PostCard["attachments"] });

  it("draws the video as a grid cell in attachment order, not as a player", () => {
    const { container } = renderPostCard(withMedia(video(1, 0), image(2, 1)));

    const gallery = screen.getByTestId("rich-content-gallery");
    const cells = within(gallery).getAllByRole("button");
    expect(cells.map((c) => c.getAttribute("aria-label"))).toEqual(["Afspil video 1", "Vis billede 2"]);
    expect(cells[0].querySelector("img")!.getAttribute("src")).toBe("https://example.com/poster1.jpg");
    expect(container.querySelector("video")).toBeNull();
  });

  it("drops a poster that fails to load and keeps the play badge", () => {
    renderPostCard(withMedia(video(1, 0), image(2, 1)));

    const cell = screen.getByLabelText("Afspil video 1");
    fireEvent.error(cell.querySelector("img")!);

    expect(cell.querySelector("img")).toBeNull();
    expect(cell.querySelector("svg")).not.toBeNull();
  });

  it("opens the lightbox on the video's own index", () => {
    renderPostCard(withMedia(image(1, 0), video(2, 1)));

    fireEvent.click(screen.getByLabelText("Afspil video 2"));

    const viewer = screen.getByRole("dialog");
    expect(within(viewer).getAllByText("2 / 2").length).toBeGreaterThan(0);
    expect(viewer.querySelector("video")).not.toBeNull();
  });

  it("keeps a lone video as its inline player", () => {
    const { container } = renderPostCard(withMedia(video(1, 0)));

    expect(screen.queryByTestId("rich-content-gallery")).toBeNull();
    expect(container.querySelector("video")).not.toBeNull();
  });

  it("leaves a video that is still encoding out of the grid", () => {
    renderPostCard(withMedia(image(1, 0), image(2, 1), video(3, 2, "processing")));

    const gallery = screen.getByTestId("rich-content-gallery");
    expect(within(gallery).getAllByRole("button")).toHaveLength(2);
    expect(screen.getByText("Videoen behandles…")).toBeTruthy();
  });
});

/**
 * ============================================================================
 * A FAILED TRANSCODE IS NOT A WAIT — OSO-490 §5, review of #280
 * ============================================================================
 *
 * Both states are `publishedAt === null`, and the first version of this slice
 * gave them the same card: dimmed, with "Udgives, når videoen er klar". On a
 * failed transcode that sentence is false — nothing will ever make the video
 * ready, and the post sits there until the member removes it — and the dimming
 * lands on the one control that ends the state.
 *
 * So the two are told apart. The wait dims and says "later"; the failure keeps
 * its contrast and says what is wrong and what to press.
 */
describe("PostCard and the difference between waiting and failing", () => {
  const withVideo = (status: "processing" | "failed") =>
    makePost({
      publishedAt: null,
      can: { ...NO_CAPABILITIES, edit: true },
      bodyHtml: "<p>Se her</p>",
      attachments: [
        {
          id: 2, uploadId: 22, kind: "video", position: 0, status,
          url: null, renditions: null, posterUrl: null,
          filename: "klip.mp4", contentType: "video/mp4", filesize: 1,
          width: null, height: null,
        },
      ] as V1PostCard["attachments"],
    });

  it("does not promise a failed video will be published", () => {
    renderPostCard(withVideo("failed"));

    expect(screen.queryByText("Udgives, når videoen er klar")).toBeNull();
    expect(
      screen.getByText(
        "Videoen kunne ikke behandles. Fjern den, så bliver opslaget slået op."
      )
    ).toBeTruthy();
  });

  it("dims neither the wait nor the failure (OSO-1698)", () => {
    const waiting = renderPostCard(withVideo("processing"));
    expect(waiting.container.firstElementChild!.className).not.toContain("opacity-60");
    expect(
      waiting.container.querySelector('[data-pending-reason="processing"]')
    ).not.toBeNull();
    waiting.unmount();

    const stuck = renderPostCard(withVideo("failed"));
    expect(stuck.container.firstElementChild!.className).not.toContain("opacity-60");
    expect(
      stuck.container.querySelector('[data-pending-reason="failed"]')
    ).not.toBeNull();
  });

  /**
   * The button stays PRESENT and goes disabled. It used to be handed
   * `onRemove: can.edit && !removing ? … : undefined`, so pressing it made it
   * vanish — an action that disappears when pressed reads as a bug, not as
   * work in progress.
   */
  it("keeps the button in place while the edit is in flight", async () => {
    server.use(
      http.patch("/api/v1/posts/:id", async () => {
        await new Promise((r) => setTimeout(r, 50));
        return HttpResponse.json({
          data: makePost({ publishedAt: new Date().toISOString() }),
          meta: { requestId: "req_test" },
        });
      })
    );

    renderPostCard(withVideo("failed"));
    fireEvent.click(screen.getByText("Fjern video"));

    const busy = await screen.findByText("Fjerner…");
    expect((busy as HTMLButtonElement).disabled).toBe(true);
  });
});

/**
 * ============================================================================
 * NEW SINCE LAST VISIT — OSO-622
 * ============================================================================
 *
 * The card freezes `viewerLastSeenAt`/`unreadCommentCount` AT MOUNT
 * (`useUnreadSnapshot`), derives which comments are new-to-you client-side,
 * and says so with a count-only reason line — sticky for the whole pageview,
 * so the very mark the dwell observer writes (or a read in another tab) can
 * never un-highlight anything mid-view. Only the HOME feed opts in via
 * `highlightUnread`; the payload fields alone light nothing up.
 */
describe("unread comment highlights", () => {
  const SINCE = "2026-09-01T10:00:00.000Z";
  const BEFORE = "2026-09-01T09:00:00.000Z";
  const AFTER = "2026-09-01T11:00:00.000Z";
  const LATER = "2026-09-01T12:00:00.000Z";

  function makeComment(id: number, createdAt: string, authorId: number | null = 20) {
    return {
      id,
      parentId: null,
      author:
        authorId == null
          ? null
          : {
              id: authorId,
              name: `Bruger ${authorId}`,
              avatar: { small: "", medium: "", large: "" },
            },
      authorAffiliation: null,
      isAnonymous: false,
      anonymousAuthorRef: null,
      bodyHtml: `<p>Kommentar ${id}</p>`,
      dismissedLinkPreviewUrl: null,
      attachments: [],
      createdAt,
      publishedAt: createdAt,
      editedAt: null,
      reactions: { counts: [], mine: null },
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
    } as unknown as V1PostCard["comments"][number];
  }

  function renderCard(post: V1PostCard, { highlightUnread = true } = {}) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={qc}>
        <PostCard post={post} showGroup highlightUnread={highlightUnread} />
      </QueryClientProvider>
    );
    // Rerender inside the SAME tree — that is what a poll refresh is: new
    // props on a mounted card, not a remount.
    const republish = (next: V1PostCard) =>
      view.rerender(
        <QueryClientProvider client={qc}>
          <PostCard post={next} showGroup highlightUnread={highlightUnread} />
        </QueryClientProvider>
      );
    return { ...view, republish };
  }

  it("does not count a deleted comment the preview carries above its reply (OSO-1600)", () => {
    const tombstone = { ...makeComment(201, BEFORE), state: "removed", replyCount: 1 } as unknown as V1PostCard["comments"][number];
    const reply = { ...makeComment(202, BEFORE), parentId: 201 } as unknown as V1PostCard["comments"][number];
    renderCard(
      makePost({
        id: 1600 as V1PostCard["id"],
        replyCount: 2,
        // The server's number counts the shipped tombstone as a comment.
        topLevelCommentCount: 2,
        comments: [makeComment(200, BEFORE), tombstone, reply],
      }),
      { highlightUnread: false },
    );
    expect(screen.getByText("1 kommentar")).toBeInTheDocument();
  });

  it("does not announce a cached preview's older comments as new when the post page's read lands (OSO-642)", async () => {
    server.use(
      http.get("/api/v1/posts/:id/comments", () =>
        HttpResponse.json({
          data: [makeComment(1, BEFORE), makeComment(2, BEFORE), makeComment(3, AFTER)],
          meta: { requestId: "req_test" },
        }),
      ),
    );
    // Its own id: the read marks the thread complete for the rest of the file.
    const post = makePost({ id: 642 as V1PostCard["id"], replyCount: 3, topLevelCommentCount: 3, comments: [] });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // What a feed card left behind: its bounded preview, under the thread's key.
    qc.setQueryData(commentsKey(post.id), [{ ...makeComment(3, AFTER), depth: 0, state: "comment" }]);
    render(
      <QueryClientProvider client={qc}>
        <PostCard post={post} variant="detail" />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Kommentar 1")).toBeDefined();
    expect(document.querySelector('div[role="status"][aria-live="polite"].sr-only')?.textContent).toBe("");
  });

  /** The comment's OWN bubble — a parent's subtree contains its replies'
   *  bubbles, so highlight assertions go through the text's closest bubble. */
  function bubbleOf(text: string) {
    const bubble = screen.getByText(text).closest("div.px-2\\.5");
    expect(bubble).not.toBeNull();
    return bubble as HTMLElement;
  }

  it("highlights new comments and leaves read ones alone", async () => {
    renderCard(
      makePost({
        viewerLastSeenAt: SINCE,
        unreadCommentCount: 2,
        replyCount: 5,
        topLevelCommentCount: 5,
        comments: [
          makeComment(99, BEFORE),
          makeComment(100, BEFORE),
          makeComment(101, BEFORE),
          makeComment(102, AFTER),
          makeComment(103, LATER),
        ],
      })
    );

    await waitFor(() => expect(bubbleOf("Kommentar 102").className).toContain("bg-highlight-muted"));
    expect(bubbleOf("Kommentar 103").className).toContain("bg-highlight-muted");
    // A card with highlights shows them INSTEAD of the oldest 3: the read
    // comments wait behind the leading gap rather than sitting beside them.
    expect(screen.queryByText("Kommentar 101")).toBeNull();
    expect(screen.getByText("Vis 3 tidligere kommentarer")).toBeDefined();
    // OSO-1411: a line over the new ones.
    expect(screen.getByText("2 nye")).toBeDefined();
  });

  it("keeps the highlight when a poll republishes an advanced mark", async () => {
    const comments = [makeComment(101, BEFORE), makeComment(102, AFTER)];
    const { republish } = renderCard(
      makePost({
        viewerLastSeenAt: SINCE,
        unreadCommentCount: 1,
        replyCount: 2,
        comments,
      })
    );
    await waitFor(() => expect(bubbleOf("Kommentar 102").className).toContain("bg-highlight-muted"));

    // The viewer dwelled (or opened the post in another tab), the server mark
    // advanced, and the next poll republishes the card as all-read. STICKY
    // means this changes nothing until the next pageview.
    republish(
      makePost({
        viewerLastSeenAt: LATER,
        unreadCommentCount: 0,
        replyCount: 2,
        comments,
      })
    );
    expect(bubbleOf("Kommentar 102").className).toContain("bg-highlight-muted");
  });

  it("never counts or highlights the viewer's own comment", async () => {
    mockCurrentUser = {
      id: 10,
      username: "mig",
      name: "Mig Selv",
      avatar_template: "/a.png",
    };
    renderCard(
      makePost({
        viewerLastSeenAt: SINCE,
        unreadCommentCount: 1,
        replyCount: 2,
        comments: [makeComment(101, AFTER, 10), makeComment(102, AFTER, 20)],
      })
    );

    // Your own reply is never new-to-you: exactly one highlighted bubble on
    // the whole card, the foreign one.
    await waitFor(() => expect(bubbleOf("Kommentar 102").className).toContain("bg-highlight-muted"));
    expect(document.querySelectorAll(".bg-highlight-muted")).toHaveLength(1);
  });

  it("stays quiet without the home feed's opt-in, whatever the payload says", async () => {
    renderCard(
      makePost({
        viewerLastSeenAt: SINCE,
        unreadCommentCount: 1,
        replyCount: 1,
        comments: [makeComment(101, AFTER)],
      }),
      { highlightUnread: false }
    );

    expect(await screen.findByText("Kommentar 101")).toBeDefined();
    expect(document.querySelector(".bg-highlight-muted")).toBeNull();
  });

  it("stays quiet on a NON-null mark with nothing unread — a fully-read card", async () => {
    // The quiet-vs-unread branch is the COUNT, not mark presence: a viewer
    // with a row whose mark covers every comment must get no highlight —
    // branching on `viewerLastSeenAt != null` instead would light up every
    // already-read home-feed card.
    renderCard(
      makePost({
        viewerLastSeenAt: SINCE,
        unreadCommentCount: 0,
        replyCount: 1,
        comments: [makeComment(101, BEFORE)],
      })
    );

    expect(await screen.findByText("Kommentar 101")).toBeDefined();
    expect(document.querySelector(".bg-highlight-muted")).toBeNull();
  });

  it("stays quiet on a null mark — no row means everything seen", async () => {
    renderCard(
      makePost({
        viewerLastSeenAt: null,
        unreadCommentCount: 0,
        replyCount: 1,
        comments: [makeComment(101, AFTER)],
      })
    );

    expect(await screen.findByText("Kommentar 101")).toBeDefined();
    expect(document.querySelector(".bg-highlight-muted")).toBeNull();
  });
});

/**
 * ============================================================================
 * THE SEED ALWAYS PAINTS NOW — THE BACKEND PICKS IT TO BE ENOUGH
 * ============================================================================
 *
 * `commentPreviewsFor` (backend) now selects the embedded preview to BE the
 * default view (oldest 3 + everything unread), not just the newest N — so a
 * thread outgrowing `FEED_COMMENT_LIMIT` no longer means the seed is wrong,
 * only that a gap button's click will need a real fetch, same as always. The
 * one case still worth a fetch with no click is `unreadOverflow`: the rare
 * edge where more is unread than fits in the free preview at all — and even
 * then it's a single correction (`live: "once"`), not a standing poll, and
 * it never replaces the seed's own paint (see the seed rendering
 * immediately in both cases below).
 */
describe("a feed card's seed", () => {
  function makePreviewComment(id: number, createdAt = "2026-09-01T10:00:00.000Z") {
    return {
      id,
      parentId: null,
      author: { id: 20, name: "Bruger", avatar: { small: "", medium: "", large: "" } },
      authorAffiliation: null,
      isAnonymous: false,
      anonymousAuthorRef: null,
      bodyHtml: `<p>Forhåndsvisning ${id}</p>`,
      dismissedLinkPreviewUrl: null,
      attachments: [],
      createdAt,
      publishedAt: createdAt,
      editedAt: null,
      reactions: { counts: [], mine: null },
      replyCount: 0,
      isHidden: false,
      can: { edit: false, delete: false, hide: false, unhide: false, react: false, reply: false, flag: false },
    } as unknown as V1PostCard["comments"][number];
  }

  it("shows a pinned post on its group page as a count that opens the post (OSO-901)", () => {
    const pinned = makePost({
      isPinned: true,
      replyCount: 2,
      topLevelCommentCount: 2,
      comments: [makePreviewComment(101), makePreviewComment(102)],
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <PostCard post={pinned} showPinned />
      </QueryClientProvider>
    );

    expect(screen.queryByText("Forhåndsvisning 101")).toBeNull();
    expect(screen.getByRole("link", { name: "2 kommentarer" }).getAttribute("href")).toBe(
      "/grupper/test-group/opslag/1",
    );
    fireEvent.click(screen.getByRole("button", { name: /Kommenter/ }));
    expect(mockPush).toHaveBeenCalledWith("/grupper/test-group/opslag/1");

    // The same post anywhere the pin is not drawn keeps its preview.
    rerender(
      <QueryClientProvider client={qc}>
        <PostCard post={pinned} />
      </QueryClientProvider>
    );
    expect(screen.getByText("Forhåndsvisning 101")).toBeDefined();
    expect(screen.queryByRole("link", { name: "2 kommentarer" })).toBeNull();
  });

  it("keeps a pinned card's photo free of the thread and the comment box too (OSO-901)", () => {
    mockCurrentUser = { id: 10, username: "u", name: "Test User", avatar_template: "" };
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <PostCard
          post={makePost({
            isPinned: true,
            replyCount: 1,
            topLevelCommentCount: 1,
            comments: [makePreviewComment(101)],
            attachments: [
              {
                id: 1, uploadId: 11, kind: "image", status: "ready", position: 0,
                url: "https://example.com/img1.jpg",
                renditions: { thumb: "https://example.com/t1.jpg", grid: "https://example.com/g1.jpg" },
                filename: "img1.jpg", contentType: "image/jpeg", filesize: 100, width: 800, height: 600,
              },
            ] as V1PostCard["attachments"],
          })}
          showPinned
        />
      </QueryClientProvider>
    );

    fireEvent.click(document.querySelector('img[src="https://example.com/g1.jpg"]')!.closest("button")!);
    expect(screen.getByRole("dialog")).toBeDefined();
    expect(screen.queryByText("Forhåndsvisning 101")).toBeNull();
    expect(screen.queryByRole("button", { name: "Send kommentar" })).toBeNull();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("link", { name: "1 kommentar" }).getAttribute("href")).toBe(
      "/grupper/test-group/opslag/1",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: /Kommenter/ }));
    expect(mockPush).toHaveBeenCalledWith("/grupper/test-group/opslag/1");
  });

  it("paints immediately even when the thread outgrew its preview", () => {
    server.use(
      http.get("/api/v1/posts/:id/comments", () =>
        HttpResponse.json({
          data: [makePreviewComment(101), makePreviewComment(102)],
          meta: { requestId: "req_test" },
        }),
      ),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <PostCard
          post={makePost({
            replyCount: 12,
            topLevelCommentCount: 12,
            comments: [makePreviewComment(101), makePreviewComment(102)],
          })}
          showGroup
        />
      </QueryClientProvider>
    );

    expect(screen.getByText("Forhåndsvisning 101")).toBeDefined();
    expect(screen.getByText("Forhåndsvisning 102")).toBeDefined();
  });

  it("fetches once, in the background, when unread comments overflow the free preview — without blanking the seed", async () => {
    server.use(
      http.get("/api/v1/posts/:id/comments", () =>
        HttpResponse.json({
          data: [
            makePreviewComment(101),
            makePreviewComment(102),
            makePreviewComment(103, "2026-09-01T12:00:00.000Z"),
          ],
          meta: { requestId: "req_test" },
        }),
      ),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <PostCard
          post={makePost({
            replyCount: 2,
            topLevelCommentCount: 2,
            comments: [makePreviewComment(101), makePreviewComment(102)],
            // The seed only shows 2 as unread-since-mark; the server says 3
            // exist — the overflow `useComments(..., {live:"once"})` exists
            // to correct.
            viewerLastSeenAt: "2026-09-01T09:00:00.000Z",
            unreadCommentCount: 3,
          })}
          showGroup
          highlightUnread
        />
      </QueryClientProvider>
    );

    // The seed paints on the very first render, same as ever — a one-shot
    // correction fetching in the background must never blank it.
    expect(screen.getByText("Forhåndsvisning 101")).toBeDefined();
    expect(screen.getByText("Forhåndsvisning 102")).toBeDefined();

    // And the correction lands: the 3rd, previously-missing comment shows up.
    expect(await screen.findByText("Forhåndsvisning 103")).toBeDefined();
  });

  /**
   * The preview's counts are the server's own, so a thread that is merely
   * bigger than its preview needs no fetch — fetching every busy card on
   * every mount is a request burst of the 429 kind.
   */
  it("does not fetch just because the thread outgrew its preview", async () => {
    let requested = false;
    server.use(
      http.get("/api/v1/posts/:id/comments", () => {
        requested = true;
        return HttpResponse.json({ data: [], meta: { requestId: "req_test" } });
      }),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <PostCard
          post={makePost({
            replyCount: 12,
            topLevelCommentCount: 12,
            comments: [makePreviewComment(101), makePreviewComment(102)],
          })}
          showGroup
        />
      </QueryClientProvider>
    );

    expect(screen.getByText("10 kommentarer")).toBeDefined();
    await new Promise((r) => setTimeout(r, 50));
    expect(requested).toBe(false);
  });

  /**
   * Two gaps and rows the preview left out: no way to know which gap they
   * belong to, so the card fetches — once, not again on a remount.
   */
  it("fetches once when a gap's count can't be known, and not again on remount", async () => {
    __resetLocalComments();
    let requests = 0;
    const full = [101, 102, 103, 104, 105, 106].map((id) =>
      makePreviewComment(id, id === 103 ? "2026-09-01T12:00:00.000Z" : "2026-09-01T10:00:00.000Z"),
    );
    server.use(
      http.get("/api/v1/posts/:id/comments", () => {
        requests += 1;
        return HttpResponse.json({ data: full, meta: { requestId: "req_test" } });
      }),
    );
    const post = makePost({
      replyCount: 6,
      topLevelCommentCount: 6,
      comments: [full[0]!, full[2]!, full[4]!],
      viewerLastSeenAt: "2026-09-01T11:00:00.000Z",
      unreadCommentCount: 1,
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const card = () => (
      <QueryClientProvider client={qc}>
        <PostCard post={post} showGroup highlightUnread />
      </QueryClientProvider>
    );

    const first = render(card());
    await waitFor(() => expect(requests).toBe(1));
    first.unmount();

    render(card());
    await new Promise((r) => setTimeout(r, 50));
    expect(requests).toBe(1);
  });

  it("does not fetch when the seed already covers the whole thread", async () => {
    let requested = false;
    server.use(
      http.get("/api/v1/posts/:id/comments", () => {
        requested = true;
        return HttpResponse.json({ data: [], meta: { requestId: "req_test" } });
      }),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <PostCard
          post={makePost({
            replyCount: 2,
            topLevelCommentCount: 2,
            comments: [makePreviewComment(101), makePreviewComment(102)],
          })}
          showGroup
        />
      </QueryClientProvider>
    );

    expect(screen.getByText("Forhåndsvisning 101")).toBeDefined();
    // Give a would-be fetch a moment to have started, then confirm it didn't.
    await new Promise((r) => setTimeout(r, 50));
    expect(requested).toBe(false);
  });
});

/**
 * The post page reads its thread after the card paints; until it lands, a
 * post that HAS comments shows the loader (after its second), not the empty
 * "no comments yet" look.
 */
describe("the post page while its comments load", () => {
  function renderDetail(replyCount: number, answerAfterMs = 50) {
    server.use(
      http.get("/api/v1/posts/:id/comments", async () => {
        await new Promise((r) => setTimeout(r, answerAfterMs));
        return HttpResponse.json({ data: [], meta: { requestId: "req_test" } });
      }),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <PostCard post={makePost({ replyCount, topLevelCommentCount: replyCount, comments: [] })} variant="detail" />
      </QueryClientProvider>,
    );
  }

  it("shows the loader for a post with comments, after its second", async () => {
    renderDetail(4, 1500);
    expect(await screen.findByText("Indlæser kommentarer", {}, { timeout: 1400 })).toBeDefined();
  });

  it("shows none for a post without comments", () => {
    renderDetail(0);
    expect(screen.queryByText("Indlæser kommentarer")).toBeNull();
  });
});

/**
 * OSO-876 — pinning. The chip is the GROUP PAGE's (`showPinned`): the pin
 * sorts that listing and no other, so a card on the home feed says nothing
 * about it. The menu rows come from `can.pin` / `can.unpin` alone.
 */
describe("PostCard pinning", () => {
  it("says Fastgjort only where the surface asks for it", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const pinned = makePost({ isPinned: true });

    const feed = render(
      <QueryClientProvider client={qc}>
        <PostCard post={pinned} />
      </QueryClientProvider>
    );
    expect(screen.queryByText("Fastgjort")).toBeNull();
    feed.unmount();

    render(
      <QueryClientProvider client={qc}>
        <PostCard post={pinned} showPinned />
      </QueryClientProvider>
    );
    expect(screen.getByText("Fastgjort")).toBeDefined();
  });

  it("does not say Fastgjort on an unpinned post, even on the group page", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <PostCard post={makePost({ isPinned: false })} showPinned />
      </QueryClientProvider>
    );
    expect(screen.queryByText("Fastgjort")).toBeNull();
  });

  it("Fastgør POSTs /pin and re-reads the group listing and the post", async () => {
    mockCurrentUser = { id: 99, username: "a", name: "Admin User", avatar_template: "" };
    const seen: string[] = [];
    server.use(
      http.post("/api/v1/posts/:id/pin", ({ request }) => {
        seen.push(new URL(request.url).pathname);
        return HttpResponse.json({
          data: { id: 1, isPinned: true, can: { ...NO_CAPABILITIES, unpin: true } },
          meta: { requestId: "req_test" },
        });
      }),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    render(
      <QueryClientProvider client={qc}>
        <PostCard post={makePost({ can: { ...NO_CAPABILITIES, pin: true } })} showPinned />
      </QueryClientProvider>
    );

    openMenu();
    expect(screen.queryByText("Frigør")).toBeNull();
    fireEvent.click(screen.getByText("Fastgør"));

    await waitFor(() => expect(seen).toEqual(["/api/v1/posts/1/pin"]));
    // The order is the server's, so the listing is re-read rather than
    // re-sorted here; the post's own document too, for the flipped menu.
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: groupPostsKey("test-group") })
    );
    expect(invalidate).toHaveBeenCalledWith({ queryKey: postKey(1) });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: homeFeedKey });
    // On the group page the listing re-reads and the post moves up; no navigation.
    expect(mockPush).not.toHaveBeenCalled();
  });

  /**
   * OSO-882. From the home feed a pin changes nothing on screen (the feed
   * ignores pins, OSO-802), so the card takes the admin to the group page.
   */
  it("Fastgør from a surface other than the group page goes to the group", async () => {
    mockCurrentUser = { id: 99, username: "a", name: "Admin User", avatar_template: "" };
    server.use(
      http.post("/api/v1/posts/:id/pin", () =>
        HttpResponse.json({
          data: { id: 1, isPinned: true, can: { ...NO_CAPABILITIES, unpin: true } },
          meta: { requestId: "req_test" },
        }),
      ),
    );
    renderPostCard(makePost({ can: { ...NO_CAPABILITIES, pin: true } }));
    openMenu();
    fireEvent.click(screen.getByText("Fastgør"));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/grupper/test-group"));
  });

  it("stays on the post's own page after a pin there", async () => {
    mockCurrentUser = { id: 99, username: "a", name: "Admin User", avatar_template: "" };
    server.use(
      http.post("/api/v1/posts/:id/pin", () =>
        HttpResponse.json({
          data: { id: 1, isPinned: true, can: { ...NO_CAPABILITIES, unpin: true } },
          meta: { requestId: "req_test" },
        }),
      ),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    render(
      <QueryClientProvider client={qc}>
        <PostCard post={makePost({ can: { ...NO_CAPABILITIES, pin: true } })} variant="detail" />
      </QueryClientProvider>
    );
    openMenu();
    fireEvent.click(screen.getByText("Fastgør"));
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: postKey(1) }));
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("Vis igen re-reads an event's discussion and post page too", async () => {
    mockCurrentUser = { id: 99, username: "a", name: "Mod User", avatar_template: "" };
    server.use(
      http.post("/api/v1/posts/:id/unhide", () =>
        HttpResponse.json({
          data: { id: 1, isHidden: false, can: { ...NO_CAPABILITIES, hide: true } },
          meta: { requestId: "req_test" },
        }),
      ),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    render(
      <QueryClientProvider client={qc}>
        <PostCard post={makePost({ isHidden: true, can: { ...NO_CAPABILITIES, unhide: true } })} variant="detail" />
      </QueryClientProvider>
    );
    openMenu();
    fireEvent.click(screen.getByText("Vis igen"));
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ["v1", "event-posts"] }));
  });

  it("Gå til opslag opens the post's page", () => {
    mockCurrentUser = { id: 7, username: "b", name: "Bo", avatar_template: "" };
    renderPostCard(makePost({ permalink: "/grupper/test-group/opslag/1" }));
    openMenu();
    fireEvent.click(screen.getByText("Gå til opslag"));
    expect(mockPush).toHaveBeenCalledWith("/grupper/test-group/opslag/1");
  });

  it("Frigør POSTs /unpin", async () => {
    mockCurrentUser = { id: 99, username: "a", name: "Admin User", avatar_template: "" };
    const seen: string[] = [];
    server.use(
      http.post("/api/v1/posts/:id/unpin", ({ request }) => {
        seen.push(new URL(request.url).pathname);
        return HttpResponse.json({
          data: { id: 1, isPinned: false, can: { ...NO_CAPABILITIES, pin: true } },
          meta: { requestId: "req_test" },
        });
      }),
    );
    renderPostCard(makePost({ isPinned: true, can: { ...NO_CAPABILITIES, unpin: true } }));
    openMenu();
    expect(screen.queryByText("Fastgør")).toBeNull();
    fireEvent.click(screen.getByText("Frigør"));
    await waitFor(() => expect(seen).toEqual(["/api/v1/posts/1/unpin"]));
  });

  it("says so when the pin failed, and keeps the card", async () => {
    mockCurrentUser = { id: 99, username: "a", name: "Admin User", avatar_template: "" };
    server.use(http.post("/api/v1/posts/:id/pin", () => HttpResponse.json({}, { status: 500 })));
    renderPostCard(makePost({ can: { ...NO_CAPABILITIES, pin: true } }));
    openMenu();
    fireEvent.click(screen.getByText("Fastgør"));
    expect(await screen.findByText("Opslaget kunne ikke fastgøres. Prøv igen.")).toBeDefined();
    expect(screen.getByText("Test User")).toBeDefined();
  });
});

describe("the ⋮ on a post", () => {
  it("is not drawn for a signed-out reader who may do nothing", () => {
    mockCurrentUser = null;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <PostCard post={makePost({ can: { ...NO_CAPABILITIES } })} />
      </QueryClientProvider>,
    );
    expect(screen.queryByRole("button", { name: /^Handlinger for opslag fra / })).toBeNull();
  });
});

/**
 * ============================================================================
 * The action row: Reagér | Kommenter | Del (OSO-927)
 * ============================================================================
 */
describe("PostCard action row", () => {
  function groupIs(privacyLevel: string) {
    server.use(
      http.get("*/api/v1/groups/test-group", () =>
        HttpResponse.json({ data: { id: 1, slug: "test-group", name: "Test Group", privacyLevel } }),
      ),
    );
  }

  it("a click on Reagér opens the quick bar and writes nothing", async () => {
    const writes: string[] = [];
    server.use(
      http.all("*/api/v1/posts/1/reaction", ({ request }) => {
        writes.push(request.method);
        return HttpResponse.json({});
      }),
    );
    renderPostCard(makePost());

    fireEvent.click(screen.getByText("Reagér"));

    expect(await screen.findByLabelText("Vis alle emojis")).toBeDefined();
    expect(writes).toEqual([]);
  });

  // Thea, 2026-11-22: a double tap is the bar's shortcut now, not a ❤️.
  // Only Reagér opens the bar: a double tap on a post does nothing (Thea, 2026-11-23).
  it("a double tap on the post opens nothing, and writes nothing", async () => {
    const writes: string[] = [];
    server.use(
      http.all("*/api/v1/posts/1/reaction", ({ request }) => {
        writes.push(request.method);
        return HttpResponse.json({});
      }),
    );
    renderPostCard(makePost({ bodyHtml: "<p>Fællesspisning på lørdag</p>" }));

    const body = screen.getByText("Fællesspisning på lørdag");
    for (let i = 0; i < 2; i++) {
      fireEvent.pointerDown(body, { pointerType: "touch" });
      fireEvent.click(body);
    }

    await new Promise((r) => setTimeout(r, 400));
    expect(screen.queryByLabelText("Vis alle emojis")).toBeNull();
    expect(writes).toEqual([]);
  });

  it("Del offers the link with the members-only caveat in a private group", async () => {
    groupIs("private_group");
    renderPostCard(makePost());

    fireEvent.click(screen.getByRole("button", { name: "Del opslaget" }));

    expect(screen.getByRole("menuitem", { name: "Kopiér link" })).toBeDefined();
    expect(await screen.findByText("Kun medlemmer af gruppen kan åbne linket.")).toBeDefined();
  });

  it("Del says nothing about members in a public group", async () => {
    let read = false;
    server.use(
      http.get("*/api/v1/groups/test-group", () => {
        read = true;
        return HttpResponse.json({ data: { id: 1, slug: "test-group", name: "Test Group", privacyLevel: "public_group" } });
      }),
    );
    renderPostCard(makePost());

    fireEvent.click(screen.getByRole("button", { name: "Del opslaget" }));

    await waitFor(() => expect(read).toBe(true));
    expect(screen.queryByText("Kun medlemmer af gruppen kan åbne linket.")).toBeNull();
  });

  it("Kopiér link copies the short address and says so", async () => {
    groupIs("public_group");
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderPostCard(makePost());

    fireEvent.click(screen.getByRole("button", { name: "Del opslaget" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Kopiér link" }));

    expect(await screen.findByText("Link kopieret!")).toBeDefined();
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/opslag/1`);
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
  });

  it("offers the OS share sheet only where the browser has one", async () => {
    groupIs("public_group");
    const share = vi.fn().mockResolvedValue(undefined);
    renderPostCard(makePost());

    fireEvent.click(screen.getByRole("button", { name: "Del opslaget" }));
    expect(screen.queryByText("Flere muligheder…")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Del opslaget" }));

    Object.defineProperty(navigator, "share", { value: share, configurable: true });
    fireEvent.click(screen.getByRole("button", { name: "Del opslaget" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Flere muligheder…" }));

    expect(share).toHaveBeenCalledWith({ url: `${window.location.origin}/opslag/1` });
    Object.defineProperty(navigator, "share", { value: undefined, configurable: true });
  });

  it("puts the OS share sheet last, under the ways that stay in Theta", async () => {
    mockCurrentUser = { id: 9, username: "u9", name: "U9", avatar_template: "" };
    groupIs("public_group");
    Object.defineProperty(navigator, "share", { value: vi.fn(), configurable: true });
    renderPostCard(makePost());

    fireEvent.click(screen.getByRole("button", { name: "Del opslaget" }));
    await screen.findByRole("menuitem", { name: "Del i en gruppe" });
    const items = screen.getAllByRole("menuitem").map((i) => i.textContent);
    expect(items[items.length - 1]).toBe("Flere muligheder…");
    Object.defineProperty(navigator, "share", { value: undefined, configurable: true });
  });

  it("Del i en gruppe lists the other groups the viewer can post in, each opening its composer with the link", async () => {
    mockCurrentUser = { id: 9, username: "u9", name: "U9", avatar_template: "" };
    groupIs("public_group");
    const mine = (id: number, slug: string, createPost: boolean) => ({ id, slug, name: slug, can: { createPost } });
    server.use(
      http.get("*/api/v1/groups", () =>
        HttpResponse.json({
          data: [mine(1, "test-group", true), mine(2, "haven", true), mine(3, "venter", false)],
          meta: {},
          page: { nextCursor: null, hasMore: false },
        }),
      ),
    );
    renderPostCard(makePost());

    fireEvent.click(screen.getByRole("button", { name: "Del opslaget" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Del i en gruppe" }));

    const dialog = await screen.findByRole("dialog", { name: "Del i en gruppe" });
    const link = await within(dialog).findByRole("link", { name: "haven" });
    expect(link.getAttribute("href")).toBe("/grupper/haven/skriv?del=%2Fopslag%2F1");
    // Not the post's own group, and not one the viewer cannot post in.
    expect(within(dialog).getAllByRole("link")).toHaveLength(1);
  });

  it("Del i en gruppe is not offered for a post not everyone can see", async () => {
    mockCurrentUser = { id: 9, username: "u9", name: "U9", avatar_template: "" };
    let read = false;
    server.use(
      http.get("*/api/v1/groups/test-group", () => {
        read = true;
        return HttpResponse.json({ data: { id: 1, slug: "test-group", name: "Test Group", privacyLevel: "private_group" } });
      }),
    );
    renderPostCard(makePost());

    fireEvent.click(screen.getByRole("button", { name: "Del opslaget" }));

    await screen.findByText("Kun medlemmer af gruppen kan åbne linket.");
    expect(read).toBe(true);
    expect(screen.queryByRole("menuitem", { name: "Del i en gruppe" })).toBeNull();
  });

  it("a post its author made public offers Del i en gruppe in a private group, with no members-only note", async () => {
    mockCurrentUser = { id: 9, username: "u9", name: "U9", avatar_template: "" };
    groupIs("private_group");
    renderPostCard(makePost({ isPublic: true }));

    fireEvent.click(screen.getByRole("button", { name: "Del opslaget" }));

    expect(await screen.findByRole("menuitem", { name: "Del i en gruppe" })).toBeDefined();
    expect(screen.queryByText("Kun medlemmer af gruppen kan åbne linket.")).toBeNull();
  });

  describe("Send som besked", () => {
    const ANNA = { id: 5, name: "Anna Holm", avatar: { small: "", medium: "", large: "" }, isBot: false };
    function messagingServer(conversationId: number | null) {
      const calls: { search: URLSearchParams[]; posts: { path: string; body: unknown }[] } = { search: [], posts: [] };
      server.use(
        http.get("*/api/v1/users", ({ request }) => {
          calls.search.push(new URL(request.url).searchParams);
          return HttpResponse.json({ data: [ANNA], meta: {}, page: { nextCursor: null, hasMore: false } });
        }),
        http.get("*/api/v1/users/5/messaging", () =>
          HttpResponse.json({ data: { canMessage: true, reason: null, conversationId, isRequest: false }, meta: {} }),
        ),
        http.post("*/api/v1/conversations*", async ({ request }) => {
          calls.posts.push({ path: new URL(request.url).pathname, body: await request.json() });
          return HttpResponse.json({ data: { id: conversationId ?? 77 }, meta: {} }, { status: 201 });
        }),
      );
      return calls;
    }
    async function sendToAnna() {
      fireEvent.click(screen.getByRole("button", { name: "Del opslaget" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Send som besked" }));
      const dialog = await screen.findByRole("dialog", { name: "Send opslag som besked" });
      fireEvent.change(within(dialog).getByRole("combobox"), { target: { value: "An" } });
      fireEvent.click(await within(dialog).findByText("Anna Holm"));
      // Held until it is known whether the two have a conversation: never a second one beside it.
      const send = within(dialog).getByRole("button", { name: "Send til Anna" });
      await waitFor(() => expect(send).toBeEnabled());
      fireEvent.click(send);
    }

    it("in a private group offers only its members, and starts a thread with the link", async () => {
      mockCurrentUser = { id: 9, username: "u9", name: "U9", avatar_template: "" };
      groupIs("private_group");
      const calls = messagingServer(null);
      renderPostCard(makePost());

      await sendToAnna();

      expect(await screen.findByText("Sendt til Anna Holm")).toBeDefined();
      expect(calls.search.every((q) => q.get("inGroup") === "test-group" && q.get("messageableBy") === "me")).toBe(true);
      expect(calls.posts).toEqual([
        { path: "/api/v1/conversations", body: { recipientUserIds: [5], bodyMarkdown: `${window.location.origin}/opslag/1` } },
      ]);
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("in a public group searches everyone, and writes into the thread the two already have", async () => {
      mockCurrentUser = { id: 9, username: "u9", name: "U9", avatar_template: "" };
      groupIs("public_group");
      const calls = messagingServer(42);
      renderPostCard(makePost());

      await sendToAnna();

      expect(await screen.findByText("Sendt til Anna Holm")).toBeDefined();
      expect(calls.search.some((q) => q.has("inGroup"))).toBe(false);
      expect(calls.posts).toEqual([
        { path: "/api/v1/conversations/42/messages", body: { bodyMarkdown: `${window.location.origin}/opslag/1` } },
      ]);
    });
  });
});

/**
 * OSO-931 — a public post in a private or Skjult group. The badge is on every
 * surface; the menu rows come from `can.makePublic` / `can.makePrivate`
 * alone; going public asks first; and a non-member's locked thread shows the
 * way in instead of fetching comments it may not read.
 */
describe("PostCard public posts", () => {
  it("says Offentligt on a public post, and nothing on another", () => {
    const first = renderPostCard(makePost({ isPublic: true }));
    expect(screen.getByText("Offentligt")).toBeDefined();
    first.unmount();
    renderPostCard(makePost({ isPublic: false }));
    expect(screen.queryByText("Offentligt")).toBeNull();
  });

  it("Gør offentligt asks first, then POSTs /make-public", async () => {
    mockCurrentUser = { id: 1, username: "a", name: "Test User", avatar_template: "" };
    const seen: string[] = [];
    server.use(
      http.post("/api/v1/posts/:id/make-public", ({ request }) => {
        seen.push(new URL(request.url).pathname);
        return HttpResponse.json({
          data: { id: 1, isPublic: true, can: { ...NO_CAPABILITIES, makePrivate: true } },
          meta: { requestId: "req_test" },
        });
      }),
    );
    renderPostCard(makePost({ can: { ...NO_CAPABILITIES, makePublic: true } }));
    openMenu();
    expect(screen.queryByText("Gør privat igen")).toBeNull();
    fireEvent.click(screen.getByText("Gør offentligt"));

    // Nothing is sent until the warning about names and pictures is accepted.
    expect(await screen.findByText(/Navne, billeder og personer/)).toBeDefined();
    expect(seen).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Gør offentligt" }));
    await waitFor(() => expect(seen).toEqual(["/api/v1/posts/1/make-public"]));
  });

  it("Gør privat igen POSTs /make-private at once", async () => {
    mockCurrentUser = { id: 1, username: "a", name: "Test User", avatar_template: "" };
    const seen: string[] = [];
    server.use(
      http.post("/api/v1/posts/:id/make-private", ({ request }) => {
        seen.push(new URL(request.url).pathname);
        return HttpResponse.json({
          data: { id: 1, isPublic: false, can: { ...NO_CAPABILITIES, makePublic: true } },
          meta: { requestId: "req_test" },
        });
      }),
    );
    renderPostCard(makePost({ isPublic: true, can: { ...NO_CAPABILITIES, makePrivate: true } }));
    openMenu();
    expect(screen.queryByText("Gør offentligt")).toBeNull();
    fireEvent.click(screen.getByText("Gør privat igen"));
    await waitFor(() => expect(seen).toEqual(["/api/v1/posts/1/make-private"]));
  });

  it("shows a non-member the way in instead of the members-only thread", async () => {
    let commentReads = 0;
    server.use(
      http.get("/api/v1/posts/:id/comments", () => {
        commentReads += 1;
        return HttpResponse.json({ error: { code: "notFound" } }, { status: 404 });
      }),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <PostCard
          post={makePost({ isPublic: true, replyCount: 3, comments: [] })}
          variant="detail"
          commentsLocked
        />
      </QueryClientProvider>
    );
    expect(await screen.findByText("Bliv medlem for at læse kommentarerne")).toBeDefined();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(commentReads).toBe(0);
  });
  // OSO-1612: a chat card's Kommenter arrives with `?fokus=1`, as the app's does.
  describe("?fokus=1 on the post's own page", () => {
    const arrive = (search: string, variant: "detail" | "feed" = "detail") => {
      window.history.replaceState(null, "", `/grupper/test-group/opslag/1${search}`);
      mockCurrentUser = { id: 1, username: "me", name: "Mig", avatar_template: "" };
      server.use(http.get("/api/v1/posts/:id/comments", () => HttpResponse.json({ data: [], meta: { requestId: "t" } })));
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={qc}>
          <PostCard post={makePost({ can: { ...NO_CAPABILITIES, comment: true } })} variant={variant} />
        </QueryClientProvider>,
      );
      return screen.getByRole("textbox", { name: "Skriv en kommentar" });
    };
    afterEach(() => window.history.replaceState(null, "", "/"));

    it("puts the caret in the comment field", () => {
      const field = arrive("?fokus=1");
      expect(document.activeElement).toBe(field);
    });

    it("leaves focus alone without it, and on a card in a feed", () => {
      expect(document.activeElement).not.toBe(arrive(""));
      cleanup();
      expect(document.activeElement).not.toBe(arrive("?fokus=1", "feed"));
    });
  });
});

/**
 * OSO-1663: the card's own comment box on the viewer's anonymous post starts
 * anonymous and says why — on the home feed too, which passes no
 * `allowAnonymousComments` (the post being anonymous is the group allowing it).
 */
describe("PostCard — commenting on your own anonymous post", () => {
  const me = { id: 10, username: "u", name: "Test User", avatar_template: "" };

  it("starts anonymous, with the reason under the box", () => {
    mockCurrentUser = me;
    renderPostCard(makePost({ isAnonymous: true, author: null, can: { ...NO_CAPABILITIES, react: true, comment: true, edit: true } }));
    expect(screen.getByTitle("Slå anonymt fra")).toBeDefined();
    expect(screen.getByText("Du skriver anonymt, fordi opslaget er anonymt.")).toBeDefined();
  });

  it("leaves somebody else's anonymous post as it was", () => {
    mockCurrentUser = me;
    renderPostCard(makePost({ isAnonymous: true, author: null }));
    expect(screen.queryByTitle("Slå anonymt fra")).toBeNull();
    expect(screen.queryByText("Du skriver anonymt, fordi opslaget er anonymt.")).toBeNull();
  });

  const own = () => makePost({ isAnonymous: true, author: null, can: { ...NO_CAPABILITIES, react: true, comment: true, edit: true } });

  const NAMED_LINE = "Gruppen tillader ikke længere anonyme kommentarer. Din kommentar vises med dit navn.";
  const type = (text: string) => {
    const editor = document.querySelector(".theta-rich-text-input") as HTMLElement;
    editor.textContent = text;
    fireEvent.input(editor);
  };
  /** The whole row a 201 answers with: the thread draws it, reactions and all. */
  const writtenRow = {
    id: 99,
    parentId: null,
    author: { id: 10, name: "Test User", avatar: { small: "", medium: "", large: "" } },
    authorAffiliation: null,
    isAnonymous: false,
    anonymousAuthorRef: null,
    byAnonymousPostAuthor: false,
    bodyHtml: "<p>Tak for alle svarene</p>",
    dismissedLinkPreviewUrl: null,
    attachments: [],
    createdAt: new Date().toISOString(),
    publishedAt: new Date().toISOString(),
    editedAt: null,
    reactions: { counts: [], mine: null },
    replyCount: 0,
    depth: 0,
    state: "comment",
    isHidden: false,
    can: { edit: true, delete: true, hide: false, unhide: false, react: true, reply: true, flag: false, reportIllegal: false, addToDocuments: false, removalNotifiesAuthor: false },
  };
  /** Every comment write the card makes, answered `status` (a 422 refusal, or 201). */
  const commentWrites = (status: 201 | 422) => {
    const sent: Record<string, unknown>[] = [];
    server.use(
      http.post("*/api/v1/posts/:id/comments", async ({ request }) => {
        sent.push((await request.json()) as Record<string, unknown>);
        return status === 422
          ? HttpResponse.json(
              { error: { code: "anonymousNotAllowed", message: "Gruppen tillader ikke anonyme opslag." }, meta: { requestId: "t" } },
              { status: 422 },
            )
          : HttpResponse.json({ data: writtenRow, meta: { requestId: "t" } }, { status: 201 });
      }),
    );
    return sent;
  };

  it("where the group is known to take none, says the comment shows the name and asks on the first send", async () => {
    mockCurrentUser = me;
    const sent = commentWrites(201);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <PostCard post={{ ...own(), id: 801 as V1PostCard["id"] }} allowAnonymousComments={false} />
      </QueryClientProvider>,
    );
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByText("Du skriver anonymt, fordi opslaget er anonymt.")).toBeNull();
    const line = screen.getByText(NAMED_LINE);
    // Not an alert on its own: the send button's description.
    expect(line.getAttribute("role")).toBeNull();
    expect(screen.getByLabelText("Send kommentar").getAttribute("aria-describedby")).toBe(line.id);

    type("Tak for alle svarene");
    fireEvent.click(screen.getByLabelText("Send kommentar"));
    expect(screen.getByText("Kommentér med dit navn?")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Annullér" }));
    await new Promise((r) => setTimeout(r, 50));
    expect(sent).toEqual([]);
    expect(document.querySelector(".theta-rich-text-input")?.textContent).toContain("Tak for alle svarene");

    fireEvent.click(screen.getByLabelText("Send kommentar"));
    fireEvent.click(screen.getByRole("button", { name: "Brug mit navn" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.isAnonymous).toBeUndefined();
  });

  it("on the home feed, a refusal for being anonymous turns the switch off, keeps the text, says why, and the retry asks", async () => {
    mockCurrentUser = me;
    const refused = commentWrites(422);
    renderPostCard({ ...own(), id: 802 as V1PostCard["id"] });
    type("Tak for alle svarene");
    fireEvent.click(screen.getByLabelText("Send kommentar"));

    const line = await screen.findByText(NAMED_LINE);
    // The answer to the send, so it is announced.
    expect(line.getAttribute("role")).toBe("alert");
    expect(refused[0]?.isAnonymous).toBe(true);
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByText("Du skriver anonymt, fordi opslaget er anonymt.")).toBeNull();
    expect(document.querySelector(".theta-rich-text-input")?.textContent).toContain("Tak for alle svarene");

    const sent = commentWrites(201);
    fireEvent.click(screen.getByLabelText("Send kommentar"));
    expect(screen.getByText("Kommentér med dit navn?")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Brug mit navn" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.isAnonymous).toBeUndefined();
  });

  it("asks before a reaction names the author, and writes nothing until answered", async () => {
    mockCurrentUser = me;
    const writes: string[] = [];
    server.use(
      http.all("*/api/v1/posts/1/reaction", ({ request }) => {
        writes.push(request.method);
        return HttpResponse.json({});
      }),
    );
    renderPostCard({ ...own(), reactions: { counts: [{ emoji: "👍", count: 2, mine: false, url: null }], mine: null } } as V1PostCard);

    // A pill's double click is its toggle (the single click opens who reacted).
    const pill = screen.getByRole("button", { name: /👍/ });
    fireEvent.click(pill, { detail: 1 });
    fireEvent.click(pill, { detail: 1 });

    expect(await screen.findByText("Reagér med dit navn?")).toBeDefined();
    await new Promise((r) => setTimeout(r, 50));
    expect(writes).toEqual([]);
  });
});
