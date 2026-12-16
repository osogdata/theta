import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { Suspense } from "react";

/**
 * THE GROUP'S ADMIN OVERVIEW (OSO-1167): `/grupper/<slug>/admin` lists the
 * admin pages in four sections, each with its line and what is waiting, and
 * shows a viewer only the sections they have pages in.
 */

const replace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace }),
}));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));

import AdminOverviewPage from "../page";

function group(
  can: { moderate: boolean; administer: boolean },
  pendingCounts = { requests: 0, flags: 0, spamReports: 0 },
) {
  return {
    id: 1,
    slug: "alfa",
    name: "Alfa",
    description: null,
    privacyLevel: "public_group",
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
    viewerMembership: { status: "active", role: "admin", isFavourite: false },
    can: { readContent: true, createPost: true, comment: true, react: true, join: false, leave: true, ...can },
    pendingCounts,
    createdAt: "2024-01-01T00:00:00.000Z",
  };
}

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

let queryClient: QueryClient;
beforeEach(() => {
  replace.mockReset();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

/** Neither experiment is on for this group: both reads answer 404. */
function serve(doc: ReturnType<typeof group>) {
  const notFound = () => HttpResponse.json({ type: "about:blank", title: "notFound", status: 404 }, { status: 404 });
  server.use(
    http.get("*/api/v1/groups/alfa", () => HttpResponse.json({ data: doc, meta: { requestId: "r" } })),
    http.get("*/api/v1/groups/alfa/bot", notFound),
    http.get("*/api/v1/groups/alfa/messenger-import", notFound),
  );
}

async function renderPage() {
  await act(async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <Suspense fallback={null}>
          <AdminOverviewPage params={Promise.resolve({ slug: "alfa" })} />
        </Suspense>
      </QueryClientProvider>,
    );
  });
}

describe("the group's admin overview", () => {
  it("lists an administrator's pages in four sections, each a link with its line", async () => {
    serve(group({ moderate: true, administer: true }));
    await renderPage();

    expect(await screen.findByRole("heading", { level: 1, name: "Administration" })).toBeInTheDocument();
    // The title is drawn before the group has loaded; the sections only after.
    await screen.findByRole("heading", { level: 2, name: "Medlemmer" });
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Medlemmer",
      "Indhold",
      "Gruppen",
      "Værktøjer",
    ]);

    const settings = screen.getByRole("link", { name: "Gruppeindstillinger" });
    expect(settings).toHaveAttribute("href", "/grupper/alfa/admin/indstillinger");
    expect(settings).toHaveAccessibleDescription("Navn, beskrivelse, synlighed, regler og sletning af gruppen.");

    // Under its own section's heading.
    const content = screen.getByRole("region", { name: "Indhold" });
    expect(within(content).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual([
      "/grupper/alfa/admin/moderering",
      "/grupper/alfa/admin/spam",
    ]);
    // No sub-groups, no experiments: no Massepost, Bot or Messenger-import.
    expect(screen.queryByRole("link", { name: /Massepost|Bot|Messenger/ })).toBeNull();
  });

  it("shows a moderator only Medlemmer and Indhold, with the pages they may open", async () => {
    serve(group({ moderate: true, administer: false }));
    await renderPage();

    await screen.findByRole("heading", { level: 1, name: "Administration" });
    // The title is drawn before the group has loaded; the sections only after.
    await screen.findByRole("heading", { level: 2, name: "Medlemmer" });
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Medlemmer", "Indhold"]);
    expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual([
      "/grupper/alfa/admin/anmodninger",
      "/grupper/alfa/admin/medlemmer",
      "/grupper/alfa/admin/moderering",
      "/grupper/alfa/admin/spam",
    ]);
  });

  it("badges what is waiting, and says it in the link's name", async () => {
    serve(group({ moderate: true, administer: true }, { requests: 2, flags: 1, spamReports: 0 }));
    await renderPage();

    const requests = await screen.findByRole("link", { name: "Medlemsanmodninger, 2 venter" });
    expect(requests).toHaveAttribute("href", "/grupper/alfa/admin/anmodninger");
    expect(screen.getByRole("link", { name: "Indhold & moderering, 1 venter" })).toBeInTheDocument();
    // Nothing waiting: just the page's name.
    expect(screen.getByRole("link", { name: "Spam-anmeldelser" })).toBeInTheDocument();
  });

  it("sends somebody who does not moderate the group back to it", async () => {
    serve(group({ moderate: false, administer: false }));
    await renderPage();

    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/grupper/alfa"));
    // The title stays as the frame (`AdminPage`); no admin page is offered.
    expect(screen.queryByRole("link")).toBeNull();
  });
});
