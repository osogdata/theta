import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { Suspense, type ReactNode } from "react";
import type { Group } from "@theta/api-client";
import GroupLayoutClient from "../[slug]/GroupLayoutClient";

/**
 * A 404 IS A REAL ANSWER, AND THE SCREEN MUST NOT TREAT IT AS A FAILURE (D7)
 *
 * A SECRET GROUP AND A GROUP THAT DOES NOT EXIST ARE BYTE-IDENTICAL BY DESIGN.
 * The old layout rendered every failure as "Gruppen kunne ikke indlæses" with a
 * "Prøv igen" button, which is the disclosure the backend spent the port
 * closing: a visitor who sees a retry affordance on one slug and nothing on
 * another has been told which of the two is real — and every press of that
 * button is a retry of a CORRECT response.
 *
 * So `notFound` renders the not-found state, with no retry, and a TRANSPORT
 * failure keeps the retry — because those two genuinely are different and
 * conflating them the other way would turn a blip into "this group is gone".
 */
const nav = vi.hoisted(() => ({ pathname: "/grupper/hemmelig" }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/components/GroupHeader", () => ({
  GroupHeader: ({ group }: { group: { name: string } }) => <h1>{group.name}</h1>,
}));
vi.mock("@/components/GroupAdminSidebar", () => ({
  adminNavItem: () => undefined,
}));

const patched: unknown[] = [];

/**
 * Typed as `Group` rather than a bag of `unknown`, because the seed test below
 * asserts that the SERVER's document is what the hook renders — and a fixture
 * the contract does not check is one that can drift away from the document the
 * layout actually receives without anything failing.
 */
function groupDocument(overrides: Partial<Group> = {}): Group {
  const base: Group = {
    // One cast, the same one `lib/api/__tests__/session.test.ts` explains: the
    // id is branded, so a literal has to be told which entity it belongs to.
    id: 1 as Group["id"],
    point: null,
    slug: "aaben",
    name: "Åben Gruppe",
    description: null,
    descriptionHtml: null,
    descriptionBlocks: null,
    privacyLevel: "public_group",
    welcomeGreeting: null,
    requiresApproval: false,
    applicationQuestions: [],
    sidebarCards: [],
    memberCount: 3,
    memberCountBasis: "live",
    coverImageUrl: null,
    coverThumbUrl: null,
    coverThumbUrl2x: null,
    coverSquareUrl: null,
    coverSquareUrl2x: null,
    baseLocation: null,
    parentGroup: null,
    ancestors: [],
    depth: 1,
    audience: null,
    subGroupCount: 0,
    moderationMode: "flag_mode",
    allowAnonymousPosts: false,
    allowPublicPosts: true,
    sharePostsInChat: false,
    shareEventsInChat: false,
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
      role: "member",
      isFavourite: false,
      showWelcome: false,
      suspendedUntil: null,
      suspensionReason: null,
    },
    can: {
      readContent: true,
      createPost: true,
      comment: true,
      react: true,
      join: false,
      leave: true,
      withdraw: false,
      uploadDocument: false,
      invite: false,
      moderate: false,
      administer: false,
      createSubGroup: false,
      move: false,
    },
    pendingCounts: null,
    createdAt: "2024-01-01T00:00:00.000Z",
  };
  return { ...base, ...overrides };
}

const problem = (code: string, status: number) =>
  HttpResponse.json(
    { error: { code, message: "nej", fields: null, retryAfter: null }, meta: { requestId: "t" } },
    { status },
  );

const server = setupServer(
  http.patch("/api/v1/groups/:ref/membership", async ({ request, params }) => {
    patched.push({ ref: params.ref, body: await request.json() });
    return HttpResponse.json({ data: {}, meta: { requestId: "t" } });
  }),
);

beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  patched.length = 0;
  nav.pathname = "/grupper/hemmelig";
});
afterAll(() => server.close());

/**
 * `Group`, not `ReturnType<typeof groupDocument>` and certainly not a cast at
 * the call site: this is the ONE test that covers the seed path, and the seam
 * it covers is "the server's document is what the hook renders". Typed loosely,
 * a field the layout needs could be dropped from the fixture — or renamed in
 * the contract — and this would still compile and still pass.
 */
async function renderLayout(slug: string, initialGroup?: Group | null) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  }
  // `use(params)` suspends until the promise settles, exactly as it does in
  // the App Router — so the first commit has to be awaited.
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <GroupLayoutClient
          params={Promise.resolve({ slug })}
          initialGroup={initialGroup}
        >
          <p>indhold</p>
        </GroupLayoutClient>
      </Suspense>,
      { wrapper: Wrapper },
    );
  });
  return queryClient;
}

describe("GroupLayout", () => {
  it("renders a 404 as the not-found answer, with no retry to press", async () => {
    server.use(http.get("/api/v1/groups/:ref", () => problem("notFound", 404)));

    await renderLayout("hemmelig");

    expect(await screen.findByText("Gruppen findes ikke")).toBeDefined();
    // The retry is what makes a secret group distinguishable from a missing
    // one — and it would retry a correct response.
    expect(screen.queryByText("Prøv igen")).toBeNull();
    expect(screen.queryByText("Gruppen kunne ikke indlæses")).toBeNull();
  });

  it("still offers a retry when the transport actually failed", async () => {
    server.use(http.get("/api/v1/groups/:ref", () => problem("internalError", 500)));

    await renderLayout("aaben");

    // A 500 IS retried — twice, with backoff — which is the other half of the
    // rule: only a `notFound` is excluded, because only a `notFound` is a
    // correct answer that retrying would ask again.
    expect(
      await screen.findByText("Gruppen kunne ikke indlæses", {}, { timeout: 8000 }),
    ).toBeDefined();
    expect(screen.getByText("Prøv igen")).toBeDefined();
    expect(screen.queryByText("Gruppen findes ikke")).toBeNull();
  }, 15000);

  /**
   * §1.6 FORBIDS A GET WITH A SIDE EFFECT, so the stamp the legacy by-slug read
   * did on its way past — clearing the group's unread badge — is an explicit
   * act now. It is sent once, and only when there is something to clear and an
   * ACTIVE membership to clear it on: the route's WHERE clause carries
   * `status = 'active'`, so a pending applicant would get a 404 for asking.
   */
  it("stamps hasVisited when there is an unread count to clear", async () => {
    server.use(
      http.get("/api/v1/groups/:ref", () =>
        HttpResponse.json({ data: groupDocument({ unreadCount: 5 }), meta: { requestId: "t" } }),
      ),
    );

    await renderLayout("aaben");

    await waitFor(() => expect(patched).toHaveLength(1));
    expect(patched[0]).toEqual({ ref: "aaben", body: { hasVisited: true } });
  });

  /**
   * OPENING THE COMPOSER IS NOT READING THE GROUP. `/skriv` sits under this
   * layout for the gate, and must not clear the badge on its way past — nor
   * draw the group header over a page that is only the form.
   */
  it("neither stamps nor draws the header on a composer route", async () => {
    nav.pathname = "/grupper/aaben/skriv";
    server.use(
      http.get("/api/v1/groups/:ref", () =>
        HttpResponse.json({ data: groupDocument({ unreadCount: 5 }), meta: { requestId: "t" } }),
      ),
    );

    await renderLayout("aaben");

    expect(await screen.findByText("indhold")).toBeDefined();
    expect(screen.queryByText("Åben Gruppe")).toBeNull();
    expect(patched).toHaveLength(0);
  });

  it("puts a way back to the group over the admin overview, instead of the group card", async () => {
    nav.pathname = "/grupper/aaben/admin";
    server.use(
      http.get("/api/v1/groups/:ref", () =>
        HttpResponse.json({ data: groupDocument({ unreadCount: 0 }), meta: { requestId: "t" } }),
      ),
    );

    await renderLayout("aaben");

    const back = await screen.findByRole("link", { name: "Tilbage til Åben Gruppe" });
    expect(back.getAttribute("href")).toBe("/grupper/aaben");
    expect(screen.queryByRole("heading", { name: "Åben Gruppe" })).toBeNull();
  });

  // OSO-1167: on a phone the overview's list is the way between the admin
  // pages, so each one leads back to it (and not inside the app, whose own
  // header does that).
  it("puts a way back to the overview over an admin page", async () => {
    nav.pathname = "/grupper/aaben/admin/anmodninger";
    server.use(
      http.get("/api/v1/groups/:ref", () =>
        HttpResponse.json({ data: groupDocument({ unreadCount: 0 }), meta: { requestId: "t" } }),
      ),
    );

    await renderLayout("aaben");

    const back = await screen.findByRole("link", { name: "Administration" });
    expect(back.getAttribute("href")).toBe("/grupper/aaben/admin");
    expect(back.className).toContain("lg:hidden");
    expect(back.className).toContain("native-embedded:hidden");
    expect(screen.queryByRole("link", { name: "Tilbage til Åben Gruppe" })).toBeNull();
  });

  it("does not stamp when there is nothing to clear", async () => {
    server.use(
      http.get("/api/v1/groups/:ref", () =>
        HttpResponse.json({ data: groupDocument({ unreadCount: 0 }), meta: { requestId: "t" } }),
      ),
    );

    await renderLayout("aaben");

    expect(await screen.findByText("Åben Gruppe")).toBeDefined();
    expect(patched).toHaveLength(0);
  });

  it("does not stamp for somebody with no active membership", async () => {
    server.use(
      http.get("/api/v1/groups/:ref", () =>
        HttpResponse.json({
          data: groupDocument({
            unreadCount: 4,
            viewerMembership: {
      status: "pending",
      role: "member",
      isFavourite: false,
      showWelcome: false,
      suspendedUntil: null,
      suspensionReason: null,
    },
          }),
          meta: { requestId: "t" },
        }),
      ),
    );

    await renderLayout("aaben");

    expect(await screen.findByText("Åben Gruppe")).toBeDefined();
    expect(patched).toHaveLength(0);
  });

  it("does not stamp for an admin of a group above, who has no membership here (OSO-1528)", async () => {
    const inherited = groupDocument({ unreadCount: 4 });
    inherited.viewerMembership = { ...inherited.viewerMembership!, role: "admin", isInherited: true };
    server.use(
      http.get("/api/v1/groups/:ref", () => HttpResponse.json({ data: inherited, meta: { requestId: "t" } })),
    );

    await renderLayout("aaben");

    expect(await screen.findByText("Åben Gruppe")).toBeDefined();
    expect(patched).toHaveLength(0);
  });

  /**
   * THE SEED IS WHAT LETS ANYTHING UNDER THIS LAYOUT BE SERVER-RENDERED.
   *
   * `app/grupper/[slug]/layout.tsx` reads the group document on the server and
   * hands it down, because the gate below — "Indlæser gruppe..." until the
   * query resolves — is three returns above `children`. Without the seed the
   * post page's own server-rendered content sits behind a spinner in the HTML
   * and the whole exercise renders nothing.
   *
   * Two assertions, and the second is the one that would rot quietly: the
   * content must be there on the FIRST commit, and no GET may go out at all.
   * `useV1Group`'s five-minute `staleTime` is what makes the second true; drop
   * it and this still paints, while every group page silently pays for the
   * request again.
   */
  it("renders from a server-side seed without asking for the group", async () => {
    const gets: string[] = [];
    server.use(
      http.get("/api/v1/groups/:ref", ({ params }) => {
        gets.push(String(params.ref));
        return HttpResponse.json({ data: groupDocument(), meta: { requestId: "t" } });
      }),
    );

    await renderLayout("aaben", groupDocument({ name: "Serveret Gruppe" }));

    expect(screen.getByText("Serveret Gruppe")).toBeDefined();
    expect(screen.getByText("indhold")).toBeDefined();
    expect(gets).toHaveLength(0);
  });

  /**
   * THE ERROR CARD IS FOR HAVING NOTHING TO SHOW (OSO-727).
   *
   * react-query keeps the seeded group in `data` when a later read fails, so a
   * background refetch that dies (the tab comes back into a blip) flips
   * `status` to `error` with the group still in hand. Keyed on `!isLoading`
   * the card replaced a group page that was on screen and working.
   */
  it("keeps a seeded group page on screen when a background refetch fails", async () => {
    server.use(http.get("/api/v1/groups/:ref", () => problem("internalError", 500)));

    const queryClient = await renderLayout("aaben", groupDocument({ name: "Serveret Gruppe" }));
    // Resolves once every retry is spent and the query is in `error`.
    await act(() => queryClient.refetchQueries({ queryKey: ["v1", "group", "aaben"] }));

    expect(queryClient.getQueryState(["v1", "group", "aaben"])?.status).toBe("error");
    // react-query notifies observers on a timer; let the layout re-render with
    // the error before asserting it did not swap the page out.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(screen.queryByText("Gruppen kunne ikke indlæses")).toBeNull();
    expect(screen.getByText("Serveret Gruppe")).toBeDefined();
    expect(screen.getByText("indhold")).toBeDefined();
  }, 15000);

  /**
   * `null` is what a 404 and a failed server read both come back as, and it has
   * to leave the screen exactly as it was before any of this existed.
   */
  it("falls back to fetching when the server read produced nothing", async () => {
    server.use(
      http.get("/api/v1/groups/:ref", () =>
        HttpResponse.json({ data: groupDocument(), meta: { requestId: "t" } }),
      ),
    );

    await renderLayout("aaben", null);

    expect(await screen.findByText("Åben Gruppe")).toBeDefined();
  });
});
