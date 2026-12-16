import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { Suspense, type ReactNode } from "react";

/**
 * FIVE STATUSES IN ONE LIST — OSO-557
 *
 * `?status=all` returns the people who were invited, applied, were banned or
 * were expelled alongside the members. Drawn in one undivided list they read
 * as members, and the total underneath — `group.memberCount`, which counts
 * `active` and nothing else — then contradicted the rows above it: five
 * people, "3 medlemmer i alt".
 *
 * What is asserted here is the division, not the styling: who sits under which
 * heading, that a non-member wears their status where a member wears their
 * role, and that the count stands beside the heading it counts.
 */

/** `?search=` seeds the box, so a search can be rendered without typing. */
let searchParams = new URLSearchParams();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => searchParams,
}));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));

import MedlemmerPage from "../medlemmer/page";

function group() {
  return {
    id: 1,
    slug: "alfa",
    name: "Alfa",
    description: null,
    privacyLevel: "public_group",
    welcomeGreeting: null,
    requiresApproval: false,
    applicationQuestions: [],
    memberCount: 2,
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
    pendingCounts: { requests: 1, flags: 0, spamReports: 0 },
    createdAt: "2024-01-01T00:00:00.000Z",
  };
}

function membership(
  id: number,
  name: string,
  status: string,
  extra: Record<string, unknown> = {},
) {
  return {
    id,
    groupId: 1,
    user: {
      id,
      name,
      avatar: { small: "", medium: "", large: "" },
    },
    role: "member",
    status,
    isInherited: false,
    inheritedFrom: null,
    joinedAt: status === "active" ? "2024-02-01T00:00:00.000Z" : null,
    createdAt: "2024-02-01T00:00:00.000Z",
    applicationAnswers: null,
    banReason: null,
    bannedUntil: null,
    notifyOnFlags: false,
    isFavourite: false,
    can: {
      approve: status === "pending",
      reject: status === "pending",
      ban: true,
      expel: status !== "expelled",
      changeRole: status === "active",
      readApplicationAnswers: true,
    },
    ...extra,
  };
}

const MEMBERS = [
  membership(1, "Aktivt Medlem", "active"),
  membership(2, "Anden Aktiv", "active", { role: "admin" }),
  membership(3, "Inviteret Person", "invited"),
  membership(4, "Ansøger", "pending"),
  membership(5, "Bortvist Person", "expelled", { banReason: "Spam" }),
  membership(6, "Udelukket Person", "banned"),
  membership(7, "Suspenderet Person", "banned", {
    bannedUntil: "2030-01-01T00:00:00.000Z",
  }),
  // OSO-1495: came in through a sub-group's invitation.
  membership(9, "Via Undergruppe", "active", {
    joinedVia: { group: { id: 77, slug: "77", name: "Strikkeklubben" }, invitedBy: { id: 3, name: "Lars" } },
    // No role select, so the role-select count below stays the old fixtures'.
    can: { approve: false, reject: false, ban: true, expel: true, changeRole: false, readApplicationAnswers: true },
  }),
];

const server = setupServer(
  http.get("*/api/v1/me", () =>
    HttpResponse.json({
      data: {
        id: 9,
        name: "Ida",
        avatar: { small: "", medium: "", large: "" },
        badges: { unreadNotificationCount: 0, unreadConversationCount: 0 },
        can: { administerSite: true },
      },
      meta: { requestId: "r" },
    }),
  ),
  http.get("*/api/v1/groups/alfa", () =>
    HttpResponse.json({ data: group(), meta: { requestId: "r" } }),
  ),
  http.get("*/api/v1/groups/alfa/members", () =>
    HttpResponse.json({
      data: MEMBERS,
      page: { nextCursor: null, prevCursor: null, hasMore: false },
      meta: { requestId: "r" },
    }),
  ),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

let queryClient: QueryClient;
beforeEach(() => {
  searchParams = new URLSearchParams();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

async function renderPage() {
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <MedlemmerPage params={Promise.resolve({ slug: "alfa" })} />
      </Suspense>,
      { wrapper },
    );
  });
}

/** The rows under one heading, in document order. */
async function sectionFor(title: string): Promise<HTMLElement> {
  const heading = await screen.findByRole("heading", { name: title, level: 2 });
  const section = heading.closest("section");
  if (!section) throw new Error(`no section for "${title}"`);
  return section;
}

/** One page of the list, with `hasMore` under the caller's control. */
function servePage(rows: unknown[], hasMore: boolean) {
  server.use(
    http.get("*/api/v1/groups/alfa/members", () =>
      HttpResponse.json({
        data: rows,
        page: { nextCursor: hasMore ? "c" : null, prevCursor: null, hasMore },
        meta: { requestId: "r" },
      }),
    ),
  );
}

describe("Medlemmer (admin) — one list, three populations", () => {
  it("puts only active members under Medlemmer", async () => {
    await renderPage();

    const members = await sectionFor("Aktive medlemmer");
    expect(within(members).getByText("Aktivt Medlem")).toBeInTheDocument();
    expect(within(members).getByText("Anden Aktiv")).toBeInTheDocument();
    expect(within(members).queryByText("Inviteret Person")).not.toBeInTheDocument();
    expect(within(members).queryByText("Bortvist Person")).not.toBeInTheDocument();
  });

  it("says which sub-group's invitation brought a member in, and who sent it (OSO-1495)", async () => {
    await renderPage();

    const members = await sectionFor("Aktive medlemmer");
    expect(within(members).getByText("Kom ind via Strikkeklubben (inviteret af Lars)")).toBeInTheDocument();
    expect(within(members).getAllByText(/^Kom ind via/)).toHaveLength(1);
  });

  it("keeps the invited and the applicants together, below the members", async () => {
    await renderPage();

    const waiting = await sectionFor("Inviterede og anmodninger");
    expect(within(waiting).getByText("Inviteret Person")).toBeInTheDocument();
    expect(within(waiting).getByText("Ansøger")).toBeInTheDocument();

    const members = await sectionFor("Aktive medlemmer");
    // Ordering is the sections' whole point: members first, then the people
    // who are not members yet, then the ones who no longer are.
    const removed = await sectionFor("Udelukkede og bortviste");
    expect(members.compareDocumentPosition(waiting)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(waiting.compareDocumentPosition(removed)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it("gives every non-member a chip that says what they are", async () => {
    await renderPage();

    const waiting = await sectionFor("Inviterede og anmodninger");
    expect(within(waiting).getByText("Inviteret")).toBeInTheDocument();
    expect(within(waiting).getByText("Afventer godkendelse")).toBeInTheDocument();

    const removed = await sectionFor("Udelukkede og bortviste");
    expect(within(removed).getByText("Bortvist")).toBeInTheDocument();
    expect(within(removed).getByText("Udelukket")).toBeInTheDocument();
    // A temporary ban says so, and keeps the date it lapses.
    expect(within(removed).getByText("Suspenderet")).toBeInTheDocument();
    expect(within(removed).getByText(/^Til .*2030$/)).toBeInTheDocument();
  });

  it("counts beside the heading it counts, and not below the banned", async () => {
    await renderPage();

    const members = await sectionFor("Aktive medlemmer");
    expect(within(members).getByText("2 medlemmer")).toBeInTheDocument();
    // The old footer stood under every section and contradicted them.
    expect(screen.queryByText(/medlemmer i alt/)).not.toBeInTheDocument();
  });

  it("does not let an unfetched page read as an empty section", async () => {
    // The non-active rows sort to the tail, so page 1 of a long list is all
    // members — and a missing heading would claim nobody is waiting.
    servePage(MEMBERS.filter((m) => m.status === "active"), true);
    await renderPage();

    const waiting = await sectionFor("Inviterede og anmodninger");
    expect(
      within(waiting).getByText("Vis flere for at se resten af listen."),
    ).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Vis flere" })).toBeInTheDocument();
  });

  it("drops the empty sections once the list has been fetched to the end", async () => {
    servePage(MEMBERS.filter((m) => m.status === "active"), false);
    await renderPage();

    await screen.findByRole("heading", { name: "Aktive medlemmer", level: 2 });
    // The page is named as the admin menu names it (OSO-1339).
    expect(screen.getByRole("heading", { name: "Medlemmer & roller", level: 1 })).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Inviterede og anmodninger" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Udelukkede og bortviste" }),
    ).not.toBeInTheDocument();
  });

  it("says a search found nobody instead of going blank", async () => {
    searchParams = new URLSearchParams("search=findes-ikke");
    servePage([], false);
    await renderPage();

    const members = await sectionFor("Aktive medlemmer");
    expect(
      within(members).getByText("Ingen medlemmer matcher søgningen."),
    ).toBeInTheDocument();
    // A group total against a filtered list is the disagreement one screen on.
    expect(within(members).queryByText("2 medlemmer")).not.toBeInTheDocument();
  });

  it("keeps the count when no active row happens to be loaded", async () => {
    servePage(MEMBERS.filter((m) => m.status !== "active"), false);
    await renderPage();

    const members = await sectionFor("Aktive medlemmer");
    expect(within(members).getByText("2 medlemmer")).toBeInTheDocument();
    expect(within(members).getByText("Ingen medlemmer endnu.")).toBeInTheDocument();
  });

  it("only offers the role select where the server allows a role change", async () => {
    await renderPage();

    const members = await sectionFor("Aktive medlemmer");
    // Each named by its member, so a screen reader knows whose role it is (OSO-1339).
    expect(within(members).getAllByRole("combobox").map((c) => c.getAttribute("aria-label"))).toEqual([
      "Rolle for Aktivt Medlem",
      "Rolle for Anden Aktiv",
    ]);

    const removed = await sectionFor("Udelukkede og bortviste");
    expect(within(removed).queryByRole("combobox")).not.toBeInTheDocument();
  });
});

describe("Medlemmer (admin) — a suspended member (OSO-1105)", () => {
  const suspended = membership(8, "Suspenderet Medlem", "active", {
    suspendedUntil: "2030-01-01T00:00:00.000Z",
    suspensionReason: "Personangreb",
    can: {
      approve: false,
      reject: false,
      ban: true,
      suspend: true,
      liftSuspension: true,
      expel: true,
      changeRole: false,
      readApplicationAnswers: true,
    },
  });

  it("stays under Medlemmer, chipped, with the date and the reason", async () => {
    servePage([suspended], false);
    await renderPage();

    const members = await sectionFor("Aktive medlemmer");
    expect(within(members).getByText("Suspenderet Medlem")).toBeInTheDocument();
    expect(within(members).getByText("Suspenderet")).toBeInTheDocument();
    expect(within(members).getByText(/^Til .*2030$/)).toBeInTheDocument();
    expect(within(members).getByText("Personangreb")).toBeInTheDocument();
  });

  it("lifts it from the menu without asking for a reason", async () => {
    servePage([suspended], false);
    let lifted = false;
    server.use(
      http.delete("*/api/v1/groups/alfa/members/8/suspension", () => {
        lifted = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    await renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Handlinger for Suspenderet Medlem" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Ophæv suspension" }));
    fireEvent.click(screen.getByRole("button", { name: "Ophæv" }));
    await waitFor(() => expect(lifted).toBe(true));
  });

  it("offers no suspension of somebody the server says cannot be suspended", async () => {
    servePage([membership(2, "Anden Aktiv", "active", { role: "admin" })], false);
    await renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /^Handlinger for / }));
    expect(screen.queryByRole("menuitem", { name: "Suspender midlertidigt" })).not.toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Udeluk permanent" })).toBeInTheDocument();
  });
});

describe("Medlemmer (admin) — what an expulsion also removes (OSO-1452 D8, D15)", () => {
  const member = membership(8, "Mette", "active", {
    can: {
      approve: false,
      reject: false,
      ban: true,
      suspend: true,
      liftSuspension: false,
      expel: true,
      changeRole: false,
      readApplicationAnswers: true,
    },
  });

  async function openExpel() {
    await renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /^Handlinger for / }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Bortvis" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByPlaceholderText(/./), { target: { value: "Spam" } });
    return dialog;
  }

  it("names the members-only sub-groups the person also leaves", async () => {
    servePage([member], false);
    server.use(
      http.get("*/api/v1/groups/alfa/members/8/removal-preview", () =>
        HttpResponse.json({ data: { alsoLeaves: [{ id: 2, slug: "udvalg", name: "Udvalg" }, { id: 3, slug: "kasse", name: "Kasse" }] }, meta: { requestId: "r" } }),
      ),
    );
    const dialog = await openExpel();
    expect(await within(dialog).findByText(/Mette fjernes også fra Udvalg og Kasse\./)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Bortvis" })).toBeEnabled();
  });

  it("says when it could not check, and still lets the admin act", async () => {
    servePage([member], false);
    server.use(
      http.get("*/api/v1/groups/alfa/members/8/removal-preview", () =>
        // A refusal is not retried, so the dialog says so at once.
        HttpResponse.json({ error: { code: "notFound", message: "x" }, meta: { requestId: "r" } }, { status: 404 }),
      ),
    );
    const dialog = await openExpel();
    expect(await within(dialog).findByText(/Vi kunne ikke se, om Mette også fjernes fra undergrupper\./)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Bortvis" })).toBeEnabled();
  });
});
