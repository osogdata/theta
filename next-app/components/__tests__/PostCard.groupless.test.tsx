import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PostCard as V1PostCard, PostCapabilities } from "@theta/api-client";
import { PostCard } from "../PostCard";

/**
 * A POST IN THE DISCUSSION OF AN EVENT WITH NO GROUP (OSO-1643). The server
 * files it under a hidden host group: `post.group` is the event's title over
 * that group's id, and every read of the group is a 404. The post says so
 * (`discussionEvent`), and the card then links nowhere under `/grupper/`,
 * never asks for the group, and names the event's people for `@`.
 */

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/begivenheder/7",
}));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: { id: 5, name: "Ada" } }),
}));

const meta = { requestId: "r" };
const avatar = { small: null, medium: null, large: null };
const HOST_GROUP_ID = 900;

const requests: string[] = [];
const server = setupServer(
  http.get("*/api/v1/events/7/mention-candidates", () =>
    HttpResponse.json({ data: [{ id: 22, name: "Bo", avatar }], meta }),
  ),
  // Anything else is recorded and refused, as the host group would be.
  http.all("*", () => HttpResponse.json({ error: { code: "notFound", message: "x" }, meta }, { status: 404 })),
);
server.events.on("request:start", ({ request }) => {
  const url = new URL(request.url);
  requests.push(url.pathname + url.search);
});

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  requests.length = 0;
});
afterAll(() => server.close());

const CAN: PostCapabilities = {
  edit: false,
  delete: false,
  hide: false,
  unhide: false,
  react: true,
  comment: true,
  // A groupless discussion's reports go to Theta, never to a group.
  flag: false,
  reportIllegal: true,
  pin: false,
  unpin: false,
  makePublic: false,
  makePrivate: false,
  addToDocuments: false,
  shareInChat: false,
  removalNotifiesAuthor: false,
  bookmark: false,
};

const post = {
  id: 1,
  group: { id: HOST_GROUP_ID, slug: String(HOST_GROUP_ID), name: "Loppemarked" },
  author: { id: 21, name: "Anna", avatar },
  authorAffiliation: null,
  isAnonymous: false,
  anonymousAuthorRef: null,
  title: null,
  bodyHtml: "<p>Hvem tager kage med?</p>",
  excerpt: "Hvem tager kage med?",
  attachments: [],
  polls: [],
  createdAt: new Date().toISOString(),
  publishedAt: new Date().toISOString(),
  bumpedAt: new Date().toISOString(),
  editedAt: null,
  replyCount: 0,
  reactions: { counts: [], mine: null },
  comments: [],
  isPinned: false,
  isPublic: false,
  isBookmarked: false,
  viewerLastSeenAt: null,
  unreadCommentCount: 0,
  topLevelCommentCount: 0,
  isHidden: false,
  broadcast: null,
  can: CAN,
  permalink: "/begivenheder/7/opslag/1",
  // The post says whose discussion it is in, so the card knows on any surface.
  discussionEvent: { id: 7, groupless: true },
} as unknown as V1PostCard;

function renderCard() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <PostCard post={post} commentAttachments />
    </QueryClientProvider>,
  );
}

const touchesHostGroup = (path: string) => path.includes(`/groups/${HOST_GROUP_ID}`) || path.includes("inGroup=");

describe("PostCard in a groupless event's discussion (OSO-1643)", () => {
  it("links nowhere in the host group", () => {
    const { container } = renderCard();
    expect(container.querySelector('a[href*="/grupper/"]')).toBeNull();
    for (const link of screen.getAllByRole("link", { name: "Anna" })) expect(link).toHaveAttribute("href", "/profil/21");
  });

  it("shares only the post's link, without reading the group", async () => {
    renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Del opslaget" }));
    expect(screen.getByRole("menuitem", { name: "Kopiér link" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /gruppe/i })).toBeNull();
    await new Promise((r) => setTimeout(r, 50));
    expect(requests.filter(touchesHostGroup)).toEqual([]);
  });

  it("says what was refused, offers no group to join, and goes when dismissed", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <PostCard post={{ ...post, can: { ...CAN, react: false, comment: false } }} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Kommenter" }));
    expect(screen.getByText("Du kan ikke reagere på dette opslag. Du kan ikke kommentere dette opslag.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Bliv medlem|Anmod/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Luk" }));
    expect(screen.queryByText(/Du kan ikke reagere/)).toBeNull();
    await new Promise((r) => setTimeout(r, 50));
    expect(requests.filter(touchesHostGroup)).toEqual([]);
  });

  it("asks the event, not the group, for who can be mentioned in a comment", async () => {
    renderCard();
    fireEvent.focus(screen.getByRole("textbox", { name: "Skriv en kommentar" }));
    await waitFor(() => expect(requests).toContain("/api/v1/events/7/mention-candidates"));
    expect(requests.filter(touchesHostGroup)).toEqual([]);
  });
});
