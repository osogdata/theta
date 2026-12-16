import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { NewsItem } from "@theta/api-client";
import { ShareNewsDialog } from "../ShareNewsDialog";
import { PostComposer } from "@/components/PostComposer";

/**
 * SHARING AN ARTICLE (OSO-854): the draft is the handoff. The dialog appends
 * the URL to the group's `post:{slug}` draft and goes to `/grupper/{slug}/skriv`,
 * whose page-mode composer is open on arrival and reads that same draft.
 */

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
const myGroups = vi.hoisted(() => ({
  data: [
    { id: 1, slug: "haven", name: "Haven", can: { createPost: true } },
    { id: 2, slug: "nyhedsbrev", name: "Nyhedsbrev", can: { createPost: false } },
  ],
}));
vi.mock("@/lib/hooks/useMyGroups", () => ({
  useMyGroups: () => ({ data: myGroups.data, isLoading: false }),
}));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: { id: 1, name: "Test User" } }),
}));
vi.mock("@/lib/hooks/useResolvedLinkPreview", () => ({
  useResolvedLinkPreview: () => ({ data: { kind: "none" }, isLoading: false, isError: false }),
}));

const meta = { requestId: "req_test" };
const server = setupServer(
  http.get("/api/v1/groups/:ref/emojis", () =>
    HttpResponse.json({ data: [], page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 200 }, meta }),
  ),
  http.get("/api/v1/groups/:ref", () =>
    HttpResponse.json({
      data: {
        id: 1,
        name: "Haven",
        slug: "haven",
        customEmojisEnabled: false,
        customEmojisWhoCanAdd: "admins_only",
        documentsWhoCanUpload: "moderators_only",
        whoCanInvite: "admins",
        viewerMembership: { status: "active", role: "member" },
      },
      meta,
    }),
  ),
);
beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  localStorage.clear();
  push.mockClear();
});
afterAll(() => server.close());

const item: NewsItem = {
  id: 1,
  sourceId: "dr",
  url: "https://dr.dk/nyheder/en-artikel",
  title: "En overskrift",
  summary: null,
  imageUrl: null,
  publishedAt: "2026-09-28T08:00:00Z",
  updatedAt: null,
};

describe("sharing a news article into a group", () => {
  it("offers only the groups the reader may post in (OSO-1160)", () => {
    render(<ShareNewsDialog item={item} sourceName="DR" open onClose={() => {}} />);
    expect(screen.getByRole("button", { name: "Haven" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Nyhedsbrev" })).not.toBeInTheDocument();
  });

  it("says there is nowhere to share when no group lets the reader post", () => {
    const all = myGroups.data;
    myGroups.data = all.filter((g) => !g.can.createPost);
    try {
      render(<ShareNewsDialog item={item} sourceName="DR" open onClose={() => {}} />);
      expect(screen.getByText("Du kan ikke skrive opslag i nogen af dine grupper.")).toBeInTheDocument();
      expect(screen.queryByText(/Du er ikke medlem/)).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Nyhedsbrev" })).not.toBeInTheDocument();
    } finally {
      myGroups.data = all;
    }
  });

  it("says the reader is in no groups when they are in none", () => {
    const all = myGroups.data;
    myGroups.data = [];
    try {
      render(<ShareNewsDialog item={item} sourceName="DR" open onClose={() => {}} />);
      expect(screen.getByText(/Du er ikke medlem af nogen grupper endnu/)).toBeInTheDocument();
    } finally {
      myGroups.data = all;
    }
  });

  it("appends to the group's draft and opens the write page, where the composer shows it", async () => {
    localStorage.setItem("theta:draft:post:haven", "Det jeg var i gang med");
    render(<ShareNewsDialog item={item} sourceName="DR" open onClose={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: "Haven" }));

    expect(push).toHaveBeenCalledWith("/grupper/haven/skriv");
    const draft = localStorage.getItem("theta:draft:post:haven");
    expect(draft).toBe(`Det jeg var i gang med\n\n${item.url}`);

    // What `/grupper/haven/skriv` renders.
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <PostComposer page groupId={1} groupSlug="haven" allowAnonymous={false} />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      const editor = document.querySelector(".theta-rich-text-input");
      expect(editor?.textContent).toContain(item.url);
      expect(editor?.textContent).toContain("Det jeg var i gang med");
    });
  });
});
