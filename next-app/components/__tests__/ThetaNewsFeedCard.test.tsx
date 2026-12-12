import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PostCapabilities } from "@theta/api-client";
import { SEEN_AFTER_MS, ThetaNewsFeedCard } from "../thetaNews/ThetaNewsFeedCard";

/**
 * THE FEED'S "NYHEDER FRA THETA" CARD (OSO-2326, D8, D10): drawn from
 * `/theta-news/top`, asking about the push once, and marked seen after about
 * a second half in view, once, without being taken away mid-read.
 */

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/feed",
}));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: { id: 5, name: "Ada" } }),
}));
const subscribe = vi.fn(async () => true);
const browser = vi.hoisted(() => ({ supported: true, permission: "default" as string }));
vi.mock("@/lib/hooks/usePushSubscription", () => ({
  usePushSubscription: () => ({ ...browser, subscribed: false, loading: false, subscribe }),
}));

/** One observer at a time; the test says how much of the card is in view. */
let observed: ((entry: Partial<IntersectionObserverEntry>) => void) | null = null;
class FakeObserver {
  constructor(cb: IntersectionObserverCallback) {
    observed = (entry) =>
      cb([{ isIntersecting: true, intersectionRect: { height: 0 } as DOMRectReadOnly, ...entry } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
  }
  observe() {}
  disconnect() {
    observed = null;
  }
}

const meta = { requestId: "r" };
const avatar = { small: null, medium: null, large: null };
const CAN = { react: true, comment: true, edit: false, delete: false } as PostCapabilities;
const publishAt = new Date(Date.now() - 3600_000).toISOString();
const post = {
  id: 77,
  group: { id: 901, slug: "901", name: "Nyheder fra Theta" },
  author: { id: 21, name: "Anna Holm", avatar },
  authorAffiliation: null,
  isAnonymous: false,
  title: null,
  bodyHtml: "<p>Nu kan I lave afstemninger i chatten.</p>",
  excerpt: "Nu kan I lave afstemninger i chatten.",
  attachments: [],
  polls: [],
  createdAt: publishAt,
  publishedAt: publishAt,
  bumpedAt: publishAt,
  editedAt: null,
  replyCount: 0,
  reactions: { counts: [], mine: null },
  comments: [],
  isHidden: false,
  isPublic: false,
  broadcast: null,
  can: CAN,
  permalink: "/om/nyheder/77",
  thetaNews: { headline: "Afstemninger i chatten", publishAt, published: true, commentsClosed: false, canManage: false },
};

let top: { post: typeof post | null; askPush: boolean } = { post, askPush: true };
const puts: unknown[] = [];
const seen: unknown[] = [];
let topReads = 0;
let putFails = false;
const server = setupServer(
  http.get("*/api/v1/theta-news/top", () => {
    topReads++;
    return HttpResponse.json({ data: top, meta });
  }),
  http.put("*/api/v1/me/theta-news", async ({ request }) => {
    const body = (await request.json()) as { push?: boolean };
    puts.push(body);
    if (putFails) return HttpResponse.json({ error: { code: "internal", message: "x" }, meta }, { status: 500 });
    return HttpResponse.json({ data: { push: body.push ?? null, inFeed: true }, meta });
  }),
  http.post("*/api/v1/theta-news/seen", async ({ request }) => {
    seen.push(await request.json());
    return new HttpResponse(null, { status: 204 });
  }),
  http.all("*", () => HttpResponse.json({ error: { code: "notFound", message: "x" }, meta }, { status: 404 })),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  top = { post, askPush: true };
  puts.length = 0;
  seen.length = 0;
  topReads = 0;
  putFails = false;
  browser.supported = true;
  browser.permission = "default";
  subscribe.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  server.resetHandlers();
});
afterAll(() => server.close());

function renderCard(qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <QueryClientProvider client={qc}>
      <ThetaNewsFeedCard />
    </QueryClientProvider>,
  );
}

describe("ThetaNewsFeedCard (OSO-2326)", () => {
  it("draws nothing when there is no card for this member", async () => {
    top = { post: null, askPush: false };
    renderCard();
    await waitFor(() => expect(topReads).toBe(1));
    expect(screen.queryByTestId("theta-news-card")).toBeNull();
  });

  it("draws the newest post with the blog's tab, and no question once answered", async () => {
    top = { post, askPush: false };
    renderCard();
    expect(await screen.findByRole("heading", { name: "Afstemninger i chatten" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Nyheder fra Theta" })).toHaveAttribute("href", "/om/nyheder");
    expect(screen.queryByText("Få en notifikation, når vi skriver nyt?")).toBeNull();
  });

  it("Ja tak turns the push on, subscribes this browser, and the row goes with focus kept on the card", async () => {
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Ja tak" }));
    expect(subscribe).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(puts).toEqual([{ push: true }]));
    expect(screen.queryByText("Få en notifikation, når vi skriver nyt?")).toBeNull();
    // Word for word the app's answer.
    expect(screen.getByText("Notifikation ved nyt er slået til")).toHaveAttribute("role", "status");
    expect(screen.queryByText(/Denne browser kan ikke/)).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "Nyheder fra Theta" }));
    // The card itself stays.
    expect(screen.getByRole("heading", { name: "Afstemninger i chatten" })).toBeInTheDocument();
  });

  it("asks with buttons a finger can hit (44px)", async () => {
    renderCard();
    expect(await screen.findByRole("button", { name: "Ja tak" })).toHaveClass("min-h-11");
    expect(screen.getByRole("button", { name: "Nej tak" })).toHaveClass("min-h-11");
  });

  it("keeps Ja tak in a browser that refused notifications, and says this one cannot show them", async () => {
    browser.permission = "denied";
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Ja tak" }));
    await waitFor(() => expect(puts).toEqual([{ push: true }]));
    expect(subscribe).not.toHaveBeenCalled();
    const hint = "Denne browser kan ikke vise notifikationer. De er blokeret – tillad dem i din browsers indstillinger for dette websted.";
    expect(screen.getByText(hint, { selector: "p:not([role])" })).toBeVisible();
    expect(screen.getByText(`Notifikation ved nyt er slået til. ${hint}`)).toHaveAttribute("role", "status");
  });

  it("says how where the browser has no web push (iPhone Safari outside the home screen)", async () => {
    browser.supported = false;
    browser.permission = "unsupported";
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Ja tak" }));
    expect(
      await screen.findByText(/^Denne browser kan ikke vise notifikationer\. På iPhone og iPad/, { selector: "p:not([role])" }),
    ).toBeInTheDocument();
  });

  it("asks again, with why, when the answer was not kept", async () => {
    putFails = true;
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Nej tak" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Det blev ikke gemt. Prøv igen.");
    expect(screen.getByRole("button", { name: "Nej tak" })).toBeInTheDocument();
    expect(screen.queryByText("Notifikation ved nyt er slået fra")).toBeNull();
  });

  it("Nej tak says no without asking the browser", async () => {
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Nej tak" }));
    await waitFor(() => expect(puts).toEqual([{ push: false }]));
    expect(subscribe).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Ja tak" })).toBeNull();
  });

  it("is seen after a second half in view, once, and stays on screen", async () => {
    renderCard();
    await screen.findByRole("heading", { name: "Afstemninger i chatten" });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // A glance is not a read.
    act(() => observed!({ intersectionRatio: 0.6 }));
    act(() => observed!({ intersectionRatio: 0.1 }));
    await act(async () => {
      vi.advanceTimersByTime(SEEN_AFTER_MS * 2);
    });
    expect(seen).toEqual([]);
    act(() => observed!({ intersectionRatio: 0.6 }));
    await act(async () => {
      vi.advanceTimersByTime(SEEN_AFTER_MS + 10);
    });
    await waitFor(() => expect(seen).toEqual([{ postId: 77 }]));
    act(() => observed!({ intersectionRatio: 0.1 }));
    act(() => observed!({ intersectionRatio: 0.9 }));
    await act(async () => {
      vi.advanceTimersByTime(SEEN_AFTER_MS * 2);
    });
    expect(seen).toHaveLength(1);
    expect(topReads).toBe(1);
    expect(screen.getByTestId("theta-news-card")).toBeInTheDocument();
  });

  it("does not count a tab in the background", async () => {
    let visibility: DocumentVisibilityState = "hidden";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    renderCard();
    await screen.findByRole("heading", { name: "Afstemninger i chatten" });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    act(() => observed!({ intersectionRatio: 1 }));
    await act(async () => {
      vi.advanceTimersByTime(SEEN_AFTER_MS * 3);
    });
    expect(seen).toEqual([]);
    visibility = "visible";
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(async () => {
      vi.advanceTimersByTime(SEEN_AFTER_MS + 10);
    });
    await waitFor(() => expect(seen).toEqual([{ postId: 77 }]));
    vi.restoreAllMocks();
  });

  it("a seen card leaves with the feed: back on it, the card is not drawn and then taken away", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const first = renderCard(qc);
    await screen.findByRole("heading", { name: "Afstemninger i chatten" });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    act(() => observed!({ intersectionRatio: 0.6 }));
    await act(async () => {
      vi.advanceTimersByTime(SEEN_AFTER_MS + 10);
    });
    await waitFor(() => expect(seen).toEqual([{ postId: 77 }]));
    // Still there while it is being read.
    expect(screen.getByTestId("theta-news-card")).toBeInTheDocument();
    top = { post: null, askPush: false };
    first.unmount();
    renderCard(qc);
    // Not even for the first frame.
    expect(screen.queryByTestId("theta-news-card")).toBeNull();
  });
});
