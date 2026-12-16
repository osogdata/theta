import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";

/**
 * A MODERATOR WAS SHOWN SIX LINKS THAT EJECT THEM ON ARRIVAL
 *
 * Both menus were gated once, on `can.moderate`, and then listed every admin
 * page — including the six this batch moved to `can.administer`. Following one
 * as a plain moderator ran that page's own `router.replace(`/grupper/<slug>`)`
 * and dropped them back on the group feed with no message. Four of the six
 * accepted moderators before this batch, so it is a REGRESSION.
 *
 * Staff and inherited parent-group admins are the other half of the same rule
 * and are not affected: `can.administer` is true for them, so they keep every
 * link — which is asserted here too, because a fix that hides links from the
 * people who may use them is the same bug with the sign flipped.
 */

const path = vi.hoisted(() => ({ value: "/grupper/alfa/admin/anmodninger" }));
vi.mock("next/navigation", () => ({
  usePathname: () => path.value,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/lib/hooks/useMyGroups", () => ({ useMyGroups: () => ({ data: [] }) }));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: { id: 1, name: "Ida" } }),
}));

import { UnifiedGroupSidebar } from "../GroupAdminSidebar";

/** The pages this batch moved to `can.administer`, and Gruppechat (OSO-1634). */
const ADMINISTER_ONLY = [
  "Statistik",
  "Invitationer",
  "Massepost",
  "Gruppeindstillinger",
  "Undergrupper",
  "Faner",
  "Gruppechat",
];
/** The four that are still a moderator's. */
const MODERATOR_PAGES = [
  "Medlemsanmodninger",
  "Indhold & moderering",
  "Spam-anmeldelser",
  "Medlemmer & roller",
];

function group(can: { moderate: boolean; administer: boolean }) {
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
    // Non-zero so "Massepost" is in the menu at all — it is one of the six.
    subGroupCount: 2,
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
      role: "moderator",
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
      ...can,
    },
    pendingCounts: { requests: 0, flags: 0, spamReports: 0 },
    createdAt: "2024-01-01T00:00:00.000Z",
  };
}

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

let queryClient: QueryClient;
beforeEach(() => {
  path.value = "/grupper/alfa/admin/anmodninger";
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

/**
 * `botsEnabled` is what the group-bots EXPERIMENT looks like from the client:
 * `GET /groups/{ref}/bot` answers 404 for a group nobody enabled it for, and
 * that 404 is the only signal there is — the flag is deliberately not on the
 * group document, so that the list of who is in the experiment is not
 * published to every reader of every group.
 */
function serveGroup(
  can: { moderate: boolean; administer: boolean },
  {
    botsEnabled = false,
    tree = {},
  }: {
    botsEnabled?: boolean;
    /** Where the group sits (OSO-1375): its depth, sub-group count and `can.createSubGroup`. */
    tree?: { depth?: number; subGroupCount?: number; createSubGroup?: boolean };
  } = {},
) {
  const base = group(can);
  const doc = {
    ...base,
    ...(tree.depth !== undefined ? { depth: tree.depth } : {}),
    ...(tree.subGroupCount !== undefined ? { subGroupCount: tree.subGroupCount } : {}),
    can: { ...base.can, createSubGroup: tree.createSubGroup ?? false },
  };
  server.use(
    http.get("*/api/v1/groups/alfa", () =>
      HttpResponse.json({ data: doc, meta: { requestId: "r" } }),
    ),
    http.get("*/api/v1/groups/alfa/bot", () =>
      botsEnabled
        ? HttpResponse.json({
            data: {
              configured: false,
              enabled: false,
              user: null,
              persona: null,
              tools: [],
            },
            meta: { requestId: "r" },
          })
        : HttpResponse.json(
            { type: "about:blank", title: "notFound", status: 404 },
            { status: 404 },
          ),
    ),
  );
}

describe("the group admin menu", () => {
  it("offers a moderator only the pages a moderator may open", async () => {
    serveGroup({ moderate: true, administer: false });
    render(<UnifiedGroupSidebar slug="alfa" />, { wrapper });

    // The menu is still theirs — the four moderator pages are the point of it.
    for (const label of MODERATOR_PAGES) {
      expect(await screen.findByRole("link", { name: new RegExp(label) })).toBeInTheDocument();
    }
    for (const label of ADMINISTER_ONLY) {
      expect(screen.queryByRole("link", { name: new RegExp(label) })).not.toBeInTheDocument();
    }
  });

  it("offers an administrator (and staff, and an inherited parent admin) all of them", async () => {
    serveGroup({ moderate: true, administer: true });
    render(<UnifiedGroupSidebar slug="alfa" />, { wrapper });

    for (const label of [...MODERATOR_PAGES, ...ADMINISTER_ONLY]) {
      expect(await screen.findByRole("link", { name: new RegExp(label) })).toBeInTheDocument();
    }
  });

  it("offers no Undergrupper at the bottom level, where there are none and none may be made (D2)", async () => {
    serveGroup({ moderate: true, administer: true }, { tree: { depth: 3, subGroupCount: 0, createSubGroup: false } });
    render(<UnifiedGroupSidebar slug="alfa" />, { wrapper });

    expect(await screen.findByRole("link", { name: /Gruppeindstillinger/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Undergrupper/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Massepost/ })).not.toBeInTheDocument();
  });

  it("gives a sub-group at depth 2 its Undergrupper page back, but no Massepost (D2, D14)", async () => {
    serveGroup({ moderate: true, administer: true }, { tree: { depth: 2, subGroupCount: 1, createSubGroup: true } });
    render(<UnifiedGroupSidebar slug="alfa" />, { wrapper });

    expect(await screen.findByRole("link", { name: /Undergrupper/ })).toBeInTheDocument();
    // Only the top of a tree sends massepost, over all of it.
    expect(screen.queryByRole("link", { name: /Massepost/ })).not.toBeInTheDocument();
  });

  it("offers Undergrupper to a depth-2 admin who may make the first one", async () => {
    serveGroup({ moderate: true, administer: true }, { tree: { depth: 2, subGroupCount: 0, createSubGroup: true } });
    render(<UnifiedGroupSidebar slug="alfa" />, { wrapper });

    expect(await screen.findByRole("link", { name: /Undergrupper/ })).toBeInTheDocument();
  });

  /**
   * ═══════════════════════════════════════════════════════════════════════
   * "BOT" IS NOT A CAPABILITY — IT IS AN EXPERIMENT
   * ═══════════════════════════════════════════════════════════════════════
   * The item carried `requires: "administer"` and nothing else, so every
   * group administrator on the platform was shown a Bot page for an
   * experiment they were not in: following it rendered a create form, and
   * "Opret bot" then failed with a bare "Kunne ikke gemme" against a route
   * that answers 404 by design. The 404 is the gate's whole point — an admin
   * browsing the API is not meant to discover the experiment — and the
   * affordance in front of it was undoing that.
   */
  it("hides Bot from an administrator whose group is not in the experiment", async () => {
    serveGroup({ moderate: true, administer: true }, { botsEnabled: false });
    render(<UnifiedGroupSidebar slug="alfa" />, { wrapper });

    // The rest of the admin menu is there, so this is the Bot item missing
    // and not the menu failing to render.
    expect(
      await screen.findByRole("link", { name: /Gruppeindstillinger/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Bot/ })).not.toBeInTheDocument();
  });

  it("offers Bot once an operator has enabled the experiment for the group", async () => {
    serveGroup({ moderate: true, administer: true }, { botsEnabled: true });
    render(<UnifiedGroupSidebar slug="alfa" />, { wrapper });

    expect(await screen.findByRole("link", { name: /Bot/ })).toBeInTheDocument();
  });

  it("never offers Bot to a moderator, enabled or not", async () => {
    serveGroup({ moderate: true, administer: false }, { botsEnabled: true });
    render(<UnifiedGroupSidebar slug="alfa" />, { wrapper });

    expect(
      await screen.findByRole("link", { name: /Medlemsanmodninger/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Bot/ })).not.toBeInTheDocument();
  });

  /**
   * FOUR SECTIONS, AND NONE DRAWN EMPTY (OSO-1167): Medlemmer, Indhold,
   * Gruppen, Værktøjer, under an "Oversigt" that leads to the overview page.
   * A moderator's pages are all in the first two, so the other two headings
   * would stand over nothing.
   */
  it("draws only the sections a moderator has pages in, under Oversigt", async () => {
    serveGroup({ moderate: true, administer: false });
    render(<UnifiedGroupSidebar slug="alfa" />, { wrapper });

    const overview = await screen.findByRole("link", { name: "Oversigt" });
    expect(overview).toHaveAttribute("href", "/grupper/alfa/admin");
    expect(screen.getByRole("heading", { name: "Medlemmer" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Indhold" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Gruppen" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Værktøjer" })).not.toBeInTheDocument();
  });

  it("orders an administrator's pages in the four sections", async () => {
    serveGroup({ moderate: true, administer: true });
    render(<UnifiedGroupSidebar slug="alfa" />, { wrapper });

    await screen.findByRole("link", { name: /Statistik/ });
    const headings = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(headings).toEqual(["Medlemmer", "Indhold", "Gruppen", "Værktøjer"]);
    const links = screen
      .getAllByRole("link")
      .map((a) => a.getAttribute("href"))
      .filter((href) => href?.startsWith("/grupper/alfa/admin"));
    expect(links).toEqual([
      "/grupper/alfa/admin",
      "/grupper/alfa/admin/anmodninger",
      "/grupper/alfa/admin/medlemmer",
      "/grupper/alfa/admin/invitationer",
      "/grupper/alfa/admin/moderering",
      "/grupper/alfa/admin/spam",
      "/grupper/alfa/admin/massepost",
      "/grupper/alfa/admin/indstillinger",
      "/grupper/alfa/admin/faner",
      "/grupper/alfa/admin/gruppechat",
      "/grupper/alfa/admin/undergrupper",
      "/grupper/alfa/admin/statistik",
    ]);
  });

  it("marks the page you are on, and Oversigt only on the overview itself", async () => {
    serveGroup({ moderate: true, administer: false });
    render(<UnifiedGroupSidebar slug="alfa" />, { wrapper });

    expect(await screen.findByRole("link", { name: /Medlemsanmodninger/ })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Oversigt" })).not.toHaveAttribute("aria-current");
  });

  it("marks Oversigt on the overview, and no page under it", async () => {
    path.value = "/grupper/alfa/admin";
    serveGroup({ moderate: true, administer: false });
    render(<UnifiedGroupSidebar slug="alfa" />, { wrapper });

    expect(await screen.findByRole("link", { name: "Oversigt" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: /Medlemsanmodninger/ })).not.toHaveAttribute("aria-current");
  });
});
