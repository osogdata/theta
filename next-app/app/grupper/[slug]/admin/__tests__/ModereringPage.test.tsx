import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { Suspense, type ReactNode } from "react";

/**
 * A MODERATOR WHO HOLDS NO MEMBERSHIP ROW IN THE GROUP THEY MODERATE
 *
 * "Notifikationer ved markeret indhold" lives on the viewer's OWN membership
 * row (§2.14). Two classes this batch newly admitted to this page have no such
 * row: PLATFORM STAFF, who moderate every group, and an INHERITED PARENT-GROUP
 * ADMIN. For both, `GET /groups/{ref}/members/{me}` is a 404 and `PATCH
 * /groups/{ref}/membership` is a 404 — the route's own description says an
 * inherited parent admin "with no row of their own" gets one, because the
 * UPDATE carries `status = 'active'` in its WHERE clause.
 *
 * The page issued both anyway, and had no error surface in either direction:
 * the switch showed "off" for a setting that does not exist, and pressing it
 * did nothing at all, silently.
 */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => null,
}));
const emptyList = (key: string) => ({
  queryKey: [key],
  initialPageParam: null,
  queryFn: async () => ({ items: [], hasMore: false, nextCursor: null }),
  getNextPageParam: () => undefined,
});
vi.mock("@/components/ModerationQueue", () => ({
  ModerationQueue: () => null,
  moderationTab: () => "pending",
  moderationQueueQuery: () => emptyList("queue"),
  hiddenPostsQuery: () => emptyList("hidden"),
}));
vi.mock("@/components/WordlistManager", () => ({
  WordlistManager: () => null,
  bannedWordsQuery: () => emptyList("words"),
}));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));

import ModereringPage from "../moderering/page";

const NOTIFY_LABEL = "Notifikationer ved markeret indhold";
const NO_ROW_NOTE = /Du modererer denne gruppe uden at være medlem af den/;

function group(viewerMembership: unknown) {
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
    viewerMembership,
    can: {
      readContent: true,
      createPost: true,
      comment: true,
      react: true,
      join: false,
      leave: false,
      moderate: true,
      administer: true,
    },
    pendingCounts: { requests: 0, flags: 0, spamReports: 0 },
    createdAt: "2024-01-01T00:00:00.000Z",
  };
}

function me() {
  return {
    id: 3,
    name: "Ida",
    avatar: { small: "", medium: "", large: "" },
    badges: { unreadNotificationCount: 0, unreadConversationCount: 0 },
    can: { administerSite: true },
  };
}

/** Every membership read the page makes, so "none" can be asserted. */
let membershipReads = 0;

const notFound = () =>
  HttpResponse.json(
    { error: { code: "notFound", message: "Ikke fundet." }, meta: { requestId: "r" } },
    { status: 404 },
  );

const server = setupServer(
  http.get("*/api/v1/me", () =>
    HttpResponse.json({ data: me(), meta: { requestId: "r" } }),
  ),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

let queryClient: QueryClient;
beforeEach(() => {
  membershipReads = 0;
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function serve(viewerMembership: unknown, membership: "row" | "404") {
  server.use(
    http.get("*/api/v1/groups/alfa", () =>
      HttpResponse.json({ data: group(viewerMembership), meta: { requestId: "r" } }),
    ),
    http.get("*/api/v1/groups/alfa/members/3", () => {
      membershipReads += 1;
      if (membership === "404") return notFound();
      return HttpResponse.json({
        data: { id: 5, groupId: 1, role: "moderator", status: "active", notifyOnFlags: true },
        meta: { requestId: "r" },
      });
    }),
  );
}

/**
 * `use(params)` suspends until the promise settles, exactly as it does in the
 * App Router — so the first commit has to be awaited.
 */
async function renderPage() {
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <ModereringPage params={Promise.resolve({ slug: "alfa" })} />
      </Suspense>,
      { wrapper },
    );
  });
}

describe("Indhold & moderering — the notify-on-flags switch", () => {
  it("never asks for a row the representation says the viewer does not have", async () => {
    // Platform staff: `can.moderate` is true in every group, `viewerMembership`
    // is null because there is no row.
    serve(null, "404");
    await renderPage();

    expect(await screen.findByText(NOTIFY_LABEL)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(NO_ROW_NOTE)).toBeInTheDocument());
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(membershipReads).toBe(0);
  });

  it("treats the 404 as the answer for an inherited parent-group admin", async () => {
    // `currentUserMembership` SYNTHESISES `{active, admin}` for a parent admin,
    // so the representation cannot be used to tell this case apart — the read
    // happens, and its 404 says what the switch cannot do.
    serve({ status: "active", role: "admin", isFavourite: false }, "404");
    await renderPage();

    await waitFor(() => expect(screen.getByText(NO_ROW_NOTE)).toBeInTheDocument());
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    // Asked once. A 404 is a correct answer, so it is not retried.
    expect(membershipReads).toBe(1);
  });

  it("still shows the switch to a moderator who does hold a row", async () => {
    serve({ status: "active", role: "moderator", isFavourite: false }, "row");
    await renderPage();

    // Named by its visible label (WCAG 4.1.2).
    const toggle = await screen.findByRole("switch", { name: "Notifikationer ved markeret indhold" });
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
    expect(screen.queryByText(NO_ROW_NOTE)).not.toBeInTheDocument();
  });

  it("says so when the write is refused", async () => {
    serve({ status: "active", role: "moderator", isFavourite: false }, "row");
    server.use(http.patch("*/api/v1/groups/alfa/membership", notFound));
    await renderPage();

    const toggle = await screen.findByRole("switch");
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
    toggle.click();

    expect(
      await screen.findByText("Indstillingen kunne ikke gemmes. Prøv igen."),
    ).toBeInTheDocument();
  });
});

describe("Indhold & moderering — the moderation mode (OSO-1419)", () => {
  it("offers the two modes as a choice, each saying what it does", async () => {
    serve({ status: "active", role: "admin", isFavourite: false }, "row");
    await renderPage();

    const flag = await screen.findByRole("radio", { name: "Markering" });
    expect(flag).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: "Godkendelse" })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText(/vises med det samme/)).toBeInTheDocument();
    expect(screen.getByText(/indtil en admin eller moderator har godkendt dem/)).toBeInTheDocument();
  });

  it("shows the new mode at once, while the change is on its way", async () => {
    serve({ status: "active", role: "admin", isFavourite: false }, "row");
    let answer: (() => void) | undefined;
    const sent: unknown[] = [];
    server.use(
      http.patch("*/api/v1/groups/alfa", async ({ request }) => {
        sent.push(await request.json());
        await new Promise<void>((resolve) => (answer = resolve));
        return HttpResponse.json({
          data: { ...group({ status: "active", role: "admin", isFavourite: false }), moderationMode: "approval_mode" },
          meta: { requestId: "r" },
        });
      }),
    );
    await renderPage();

    const approval = await screen.findByRole("radio", { name: "Godkendelse" });
    await act(async () => approval.click());
    // Asked first, in the app's words.
    const ask = screen.getByRole("dialog", { name: "Skift til Godkendelse?" });
    expect(ask).toHaveTextContent(/indtil en admin eller moderator har godkendt dem/);
    expect(sent).toEqual([]);
    await act(async () => screen.getByRole("button", { name: "Skift" }).click());
    // Before the server has answered.
    await waitFor(() => expect(sent).toEqual([{ moderationMode: "approval_mode" }]));
    expect(answer).toBeDefined();
    await waitFor(() => expect(approval).toHaveAttribute("aria-checked", "true"));

    await act(async () => answer?.());
    await waitFor(() => expect(screen.getByRole("radio", { name: "Godkendelse" })).toHaveAttribute("aria-checked", "true"));
  });

  it("changes nothing when the admin does not confirm", async () => {
    serve({ status: "active", role: "admin", isFavourite: false }, "row");
    const sent: unknown[] = [];
    server.use(
      http.patch("*/api/v1/groups/alfa", async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json({ data: group(null), meta: { requestId: "r" } });
      }),
    );
    await renderPage();

    const approval = await screen.findByRole("radio", { name: "Godkendelse" });
    await act(async () => approval.click());
    await act(async () => screen.getByRole("button", { name: "Luk" }).click());

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Markering" })).toHaveAttribute("aria-checked", "true");
    expect(sent).toEqual([]);
  });

  it("lets a moderator who is not an admin read the mode, not change it", async () => {
    server.use(
      http.get("*/api/v1/groups/alfa", () =>
        HttpResponse.json({
          data: { ...group(null), can: { ...group(null).can, administer: false } },
          meta: { requestId: "r" },
        }),
      ),
    );
    await renderPage();

    expect(await screen.findByText("Modereringstilstand")).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  });
});
