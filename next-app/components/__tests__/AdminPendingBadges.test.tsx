import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";

/**
 * THE ADMIN SIDEBAR'S BADGES MUST FALL AS THE QUEUES ARE WORKED — OSO-432
 *
 * "Inbox counts in admin sidebar is not updated as i handle the items. I
 * approved the request, but the menu item still reads one remaining."
 *
 * All three badges are `Group.pendingCounts` on ONE document that the sidebar
 * reads and none of the three queues owns, so every queue has to make that
 * document be read again after a verdict. Nothing in a type or a route says so
 * — it is three hand-written invalidations against a key spelled somewhere
 * else — which is why it is pinned here, per queue, through the real
 * components and a real `QueryClient`.
 *
 * THE KEY IS THE FRAGILE PART, and that is what `invalidateGroupDocuments`
 * exists for: `{ref}` is the slug OR the id (D8), the sidebar caches under the
 * SLUG it read from the pathname, and `ModerationQueue`'s own prop is `string
 * | number`. So the moderation case below deliberately drives the queue BY ID
 * while the sidebar is on the slug — the exact mismatch that used to leave a
 * badge frozen with nothing failing anywhere.
 */

vi.mock("next/navigation", () => ({
  usePathname: () => "/grupper/alfa/admin/anmodninger",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/hooks/useMyGroups", () => ({ useMyGroups: () => ({ data: [] }) }));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: { id: 1, name: "Ida" } }),
}));

import { UnifiedGroupSidebar } from "../GroupAdminSidebar";
import { AdminQueue } from "../AdminQueue";
import { ModerationQueue } from "../ModerationQueue";
import { DmReportQueue } from "../DmReportQueue";

const meta = { requestId: "req_test" };
const page = { nextCursor: null, prevCursor: null, hasMore: false };

/** What is still waiting, as the server would answer it. */
const pending = { requests: 0, flags: 0, spamReports: 0 };

const person = (id: number, name: string) => ({
  id,
  name,
  avatar: { small: null, medium: null, large: null },
});

function group() {
  return {
    id: 1,
    slug: "alfa",
    name: "Alfa",
    description: null,
    privacyLevel: "public_group",
    welcomeGreeting: null,
    requiresApproval: true,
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
    viewerMembership: {
      status: "active",
      role: "admin",
      isFavourite: false,
      showWelcome: false,
    },
    can: {
      readContent: true,
      createPost: true,
      comment: true,
      react: true,
      join: false,
      leave: true,
      moderate: true,
      administer: true,
    },
    pendingCounts: { ...pending },
    createdAt: "2024-01-01T00:00:00.000Z",
  };
}

const pendingMember = {
  user: person(7, "Bo"),
  status: "pending",
  role: "member",
  createdAt: "2024-01-01T00:00:00.000Z",
  joinedAt: null,
  isFavourite: false,
  notifyOnFlags: false,
  applicationAnswers: null,
  can: {
    approve: true,
    reject: true,
    ban: true,
    expel: false,
    changeRole: false,
    readApplicationAnswers: false,
    leave: false,
  },
};

const flag = {
  id: 5,
  status: "pending",
  reason: "spam",
  reviewNote: null,
  isAutomatic: false,
  createdAt: "2024-01-01T00:00:00.000Z",
  reviewedAt: null,
  reviewedBy: null,
  flaggedBy: person(2, "Bo"),
  content: {
    state: "post",
    container: { type: "group", eventId: null },
    post: {
      id: 9,
      bodyHtml: "<p>hej</p>",
      attachments: [],
      isHidden: false,
      group: { id: 1, slug: "alfa", name: "Alfa" },
      author: person(3, "Cia"),
      createdAt: "2024-01-01T00:00:00.000Z",
    },
  },
  can: { dismiss: true, hidePost: true, deletePost: true },
};

const dmReport = {
  id: 11,
  status: "pending",
  note: null,
  reason: "spam",
  createdAt: "2024-01-01T00:00:00.000Z",
  handledAt: null,
  handledBy: null,
  reportedUser: person(4, "Dan"),
  reportedBy: person(5, "Eva"),
  messages: [{ createdAt: "2024-01-01T00:00:00.000Z", text: "køb dette" }],
  can: { resolve: true },
};

const server = setupServer(
  // BY SLUG AND BY ID, because `{ref}` is either (D8) — and a screen driven by
  // one while the sidebar holds the other is the case that used to break.
  http.get("*/api/v1/groups/alfa", () =>
    HttpResponse.json({ data: group(), meta }),
  ),
  http.get("*/api/v1/groups/1", () => HttpResponse.json({ data: group(), meta })),

  http.get("*/api/v1/groups/alfa/members", () =>
    HttpResponse.json({
      data: pending.requests ? [pendingMember] : [],
      page,
      meta,
    }),
  ),
  http.post("*/api/v1/groups/alfa/members/7/approve", () => {
    pending.requests = 0;
    return HttpResponse.json({ data: { ...pendingMember, status: "active" }, meta });
  }),

  http.get("*/api/v1/groups/:ref/flags", () =>
    HttpResponse.json({ data: pending.flags ? [flag] : [], page, meta }),
  ),
  http.post("*/api/v1/flags/5/dismiss", () => {
    pending.flags = 0;
    return HttpResponse.json({ data: { ...flag, status: "dismissed" }, meta });
  }),

  http.get("*/api/v1/groups/alfa/dm-reports", () =>
    HttpResponse.json({ data: pending.spamReports ? [dmReport] : [], page, meta }),
  ),
  http.patch("*/api/v1/groups/alfa/dm-reports/11", async ({ request }) => {
    resolvedWith = await request.json();
    pending.spamReports = 0;
    return HttpResponse.json({ data: { ...dmReport, status: "handled" }, meta });
  }),
);

let resolvedWith: unknown = null;

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());

let queryClient: QueryClient;
beforeEach(() => {
  resolvedWith = null;
  pending.requests = 0;
  pending.flags = 0;
  pending.spamReports = 0;
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

/** The badge is the trailing number on the nav link's own accessible name. */
async function badge(label: RegExp) {
  return screen.findByRole("link", { name: label });
}

describe("the admin sidebar's pending badges", () => {
  it("drops the request badge when the application is approved", async () => {
    pending.requests = 1;
    render(
      <>
        <UnifiedGroupSidebar slug="alfa" />
        <AdminQueue groupRef="alfa" />
      </>,
      { wrapper },
    );

    const link = await badge(/Medlemsanmodninger/);
    await waitFor(() => expect(link.textContent).toMatch(/1/));

    fireEvent.click(await screen.findByRole("button", { name: "Godkend Bo" }));

    await waitFor(() => expect(link.textContent).not.toMatch(/1/));
  });

  /** Driven BY ID against a sidebar on the slug — see the header. */
  it("drops the moderation badge on a verdict, even addressed by id", async () => {
    pending.flags = 1;
    render(
      <>
        <UnifiedGroupSidebar slug="alfa" />
        <ModerationQueue groupRef={1} />
      </>,
      { wrapper },
    );

    const link = await badge(/Indhold & moderering/);
    await waitFor(() => expect(link.textContent).toMatch(/1/));

    const keep = (await screen.findAllByRole("button")).find(
      (b) => (b.textContent ?? "").trim() === "Behold",
    );
    fireEvent.click(keep!);

    await waitFor(() => expect(link.textContent).not.toMatch(/1/));
  });

  it("drops the spam badge when a report is handled", async () => {
    pending.spamReports = 1;
    render(
      <>
        <UnifiedGroupSidebar slug="alfa" />
        <DmReportQueue groupSlug="alfa" />
      </>,
      { wrapper },
    );

    const link = await badge(/Spam-anmeldelser/);
    await waitFor(() => expect(link.textContent).toMatch(/1/));

    fireEvent.click(
      await screen.findByRole("button", { name: "Markér anmeldelsen af Dan som behandlet" }),
    );
    // The note is asked for in a dialog, and travels with the resolution.
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), {
      target: { value: "Spærret " },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Markér som behandlet" }));

    await waitFor(() => expect(link.textContent).not.toMatch(/1/));
    expect(resolvedWith).toEqual({ status: "handled", note: "Spærret" });
  });

  it("keeps the dialog and the note when resolving fails", async () => {
    pending.spamReports = 1;
    server.use(
      http.patch("*/api/v1/groups/alfa/dm-reports/11", () =>
        HttpResponse.json({ error: { code: "internalError", message: "x" } }, { status: 500 }),
      ),
    );
    render(<DmReportQueue groupSlug="alfa" />, { wrapper });

    fireEvent.click(await screen.findByRole("button", { name: "Afvis anmeldelsen af Dan" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Ikke spam" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Afvis anmeldelse" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent("kunne ikke opdateres");
    expect(within(dialog).getByRole("textbox")).toHaveValue("Ikke spam");
  });
});
