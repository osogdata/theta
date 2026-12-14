import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThetaNewsFeedCard } from "../thetaNews/ThetaNewsFeedCard";
import { thetaNewsTopKey } from "@/lib/hooks/useThetaNews";

/**
 * THE SLIM "NYT FRA THETA" CARD AT THE TOP OF THE FEED (OSO-2326 v2): one
 * line with the headline that opens the article, and an × that closes the
 * card. Both tell the server (`POST /theta-news/seen`); the × takes the card
 * away at once, the link leaves it while the article loads.
 */

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, onClick, ...rest }: { href: string; children: React.ReactNode; onClick?: (e: React.MouseEvent) => void; [k: string]: unknown }) => (
    <a
      href={href}
      onClick={(e) => {
        onClick?.(e);
        e.preventDefault();
      }}
      {...rest}
    >
      {children}
    </a>
  ),
}));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: { id: 5, name: "Ada" } }),
}));

const meta = { requestId: "r" };
const slim = (id: number) => ({ id, headline: "Afstemninger i chatten", publishAt: "2026-12-12T08:00:00Z" });
let top: { post: ReturnType<typeof slim> | null } = { post: null };
const seen: unknown[] = [];
let topReads = 0;
const server = setupServer(
  http.get("*/api/v1/theta-news/top", () => {
    topReads++;
    return HttpResponse.json({ data: top, meta });
  }),
  http.post("*/api/v1/theta-news/seen", async ({ request }) => {
    seen.push(await request.json());
    return new HttpResponse(null, { status: 204 });
  }),
  http.all("*", () => HttpResponse.json({ error: { code: "notFound", message: "x" }, meta }, { status: 404 })),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => {
  top = { post: null };
  seen.length = 0;
  topReads = 0;
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function renderCard(qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  render(
    <QueryClientProvider client={qc}>
      <ThetaNewsFeedCard />
    </QueryClientProvider>,
  );
  return qc;
}

describe("ThetaNewsFeedCard (OSO-2326 v2)", () => {
  it("draws nothing when there is no card for this member", async () => {
    renderCard();
    await waitFor(() => expect(topReads).toBe(1));
    expect(screen.queryByTestId("theta-news-card")).toBeNull();
  });

  it("is one line: Nyt fra Theta, the headline, opening the article", async () => {
    top = { post: slim(101) };
    renderCard();
    const link = await screen.findByRole("link", { name: /Nyt fra Theta: Afstemninger i chatten/ });
    expect(link).toHaveAttribute("href", "/om/nyheder/101");
    // Never the article itself: no body, no reactions, no comments.
    expect(screen.queryByRole("article")).toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("× tells the server and takes the card away at once", async () => {
    top = { post: slim(102) };
    const qc = renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Luk kortet om «Afstemninger i chatten»" }));
    await waitFor(() => expect(screen.queryByTestId("theta-news-card")).toBeNull());
    await waitFor(() => expect(seen).toEqual([{ postId: 102 }]));
    expect(qc.getQueryData(thetaNewsTopKey)).toEqual({ post: null });
  });

  it("the link tells the server and leaves the card while the article loads", async () => {
    top = { post: slim(103) };
    renderCard();
    fireEvent.click(await screen.findByRole("link", { name: /Afstemninger i chatten/ }));
    await waitFor(() => expect(seen).toEqual([{ postId: 103 }]));
    expect(screen.getByTestId("theta-news-card")).toBeInTheDocument();
  });

  it("one write per article, however it is seen", async () => {
    top = { post: slim(104) };
    renderCard();
    fireEvent.click(await screen.findByRole("link", { name: /Afstemninger i chatten/ }));
    fireEvent.click(screen.getByRole("button", { name: /Luk kortet/ }));
    await waitFor(() => expect(screen.queryByTestId("theta-news-card")).toBeNull());
    await waitFor(() => expect(seen).toEqual([{ postId: 104 }]));
  });
});
