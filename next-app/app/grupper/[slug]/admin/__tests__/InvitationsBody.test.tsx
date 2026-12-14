import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";

/**
 * OSO-1495 (D9): an invitation into a members-only sub-group also joins its
 * parents, and the admin who sends it is told so: under the picker after a
 * send, and standing on the open link's card.
 */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));

import { InvitationsBody } from "../invitationer/InvitationsBody";

const meta = { requestId: "r" };
const horne = { id: 11, slug: "11", name: "Horne Land" };

function routes(alsoJoins: (typeof horne)[], group: Record<string, unknown> = {}) {
  return [
    http.get("*/api/v1/me", () => HttpResponse.json({ data: { id: 9, name: "Ida" }, meta })),
    http.get("*/api/v1/groups/alfa", () =>
      HttpResponse.json({
        data: {
          id: 13,
          slug: "alfa",
          name: "Strikkeklubben",
          privacyLevel: "public_group",
          whoCanInvite: "admins",
          can: { administer: true, invite: true },
          ...group,
        },
        meta,
      }),
    ),
    http.get("*/api/v1/groups/alfa/invites", () =>
      HttpResponse.json({ data: [], page: { nextCursor: null, prevCursor: null, hasMore: false }, meta }),
    ),
    http.get("*/api/v1/groups/alfa/invite-link", () =>
      HttpResponse.json({
        data: { id: 4, groupId: 13, createdBy: null, createdAt: "2026-11-12T10:00:00Z", joinCount: 0, alsoJoins },
        meta,
      }),
    ),
    http.post("*/api/v1/invite-links/4/link", () => HttpResponse.json({ data: { url: "https://theta.test/invitationer/link/x" }, meta })),
    http.post("*/api/v1/groups/alfa/invites", () =>
      HttpResponse.json(
        {
          data: {
            id: 1,
            groupId: 13,
            email: "ny@example.dk",
            user: null,
            invitedBy: null,
            createdAt: "2026-11-12T10:00:00Z",
            lastSentAt: "2026-11-12T10:00:00Z",
            alsoJoins,
          },
          meta,
        },
        { status: 201 },
      ),
    ),
  ];
}

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "bypass" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function renderBody() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return render(<InvitationsBody slug="alfa" />, { wrapper });
}

async function inviteByEmail(email: string) {
  const box = await screen.findByPlaceholderText("Navn eller e-mailadresse…");
  fireEvent.focus(box);
  fireEvent.change(box, { target: { value: email } });
  fireEvent.click(await screen.findByText(`Send invitation til ${email}`));
}

describe("inviting into a members-only sub-group", () => {
  it("tells the inviter the invitee also joins the parent", async () => {
    server.use(...routes([horne]));
    renderBody();
    await inviteByEmail("ny@example.dk");
    expect(
      await screen.findByText("ny@example.dk er ikke medlem af Horne Land endnu og bliver også medlem ved at takke ja."),
    ).toBeTruthy();
  });

  it("says on the open link's card that it also opens the parent", async () => {
    server.use(...routes([horne]));
    renderBody();
    expect(await screen.findByText("Linket giver også adgang til Horne Land.")).toBeTruthy();
  });

  it("says neither for a group with no parents to join", async () => {
    server.use(...routes([]));
    renderBody();
    await inviteByEmail("ny@example.dk");
    expect(await screen.findByText("Invitation sendt.")).toBeTruthy();
    expect(screen.queryByText(/bliver også medlem/)).toBeNull();
    expect(screen.queryByText(/Linket giver også adgang/)).toBeNull();
  });
});

describe("the open link as a QR code (OSO-1543)", () => {
  it("opens the code for the group's link, with the group's name under it", async () => {
    server.use(...routes([]));
    renderBody();
    const open = await screen.findByRole("button", { name: "QR-kode" });
    // Not before the URL has been fetched: there is nothing to encode yet.
    await waitFor(() => expect((open as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(open);
    const code = await screen.findByRole("img", { name: "QR-kode til Strikkeklubben" });
    expect(code.querySelector("text")).toBeNull();
    expect(screen.getByRole("button", { name: "Hent PNG" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Hent SVG" })).toBeTruthy();
  });
});

describe("who may invite (2026-12-03)", () => {
  it("asks a private group, saving the choice at once", async () => {
    let sent: unknown = null;
    server.use(
      ...routes([], { privacyLevel: "private_group" }),
      http.patch("*/api/v1/groups/alfa", async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json({
          data: { id: 13, slug: "alfa", name: "Strikkeklubben", privacyLevel: "private_group", whoCanInvite: "members", can: { administer: true, invite: true } },
          meta,
        });
      }),
    );
    renderBody();
    const admins = await screen.findByRole("radio", { name: /Kun administratorer/ });
    expect((admins as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText("Anbefalet")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /Alle medlemmer af gruppen/ }));
    await waitFor(() => expect(sent).toEqual({ whoCanInvite: "members" }));
  });

  it("asks nothing of a public group, where every member may", async () => {
    server.use(...routes([]));
    renderBody();
    await screen.findByText("Åbent invitationslink");
    expect(screen.queryByText("Hvem kan invitere til denne gruppe?")).toBeNull();
  });
});

describe("Opret link (2026-12-03)", () => {
  it("makes the link and copies it in the same press", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    let made = false;
    server.use(
      ...routes([]).filter((r) => !String(r.info.path).endsWith("/invite-link")),
      http.get("*/api/v1/groups/alfa/invite-link", () =>
        HttpResponse.json({
          data: made ? { id: 4, groupId: 13, createdBy: null, createdAt: "2026-11-12T10:00:00Z", joinCount: 0, alsoJoins: [] } : null,
          meta,
        }),
      ),
      http.post("*/api/v1/groups/alfa/invite-link", () => {
        made = true;
        return HttpResponse.json(
          { data: { id: 4, groupId: 13, createdBy: null, createdAt: "2026-11-12T10:00:00Z", joinCount: 0, alsoJoins: [] }, meta },
          { status: 201 },
        );
      }),
    );
    renderBody();
    const create = await screen.findByRole("button", { name: "Opret link" });
    await waitFor(() => expect((create as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(create);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("https://theta.test/invitationer/link/x"));
    // Said on the button, and read out through the status region that was there before the press.
    expect(await screen.findByRole("button", { name: "Kopieret!" })).toBeTruthy();
    expect(screen.getAllByRole("status").some((el) => el.textContent === "Kopieret!")).toBe(true);
    expect(await screen.findByDisplayValue("https://theta.test/invitationer/link/x")).toBeTruthy();
  });
});

/**
 * PICKING A CONTACT SENDS ONE INVITATION (OSO-2340, B1). A double Enter sent
 * two, and the second one's refusal said "serverfejl" over an invitation that
 * had worked; the list opened again over the answer, too.
 */
describe("inviting a contact from the empty field", () => {
  const anna = {
    id: 6,
    name: "Anna Andersen",
    avatar: { small: null, medium: null, large: null },
    nameVerified: false,
    isContact: true,
    sharedGroups: null,
  };

  function contactRoutes(posts: unknown[], searches: URLSearchParams[] = []) {
    // Ahead of `routes`' own invitation answer: the first that matches answers.
    return [
      http.get("*/api/v1/users", ({ request }) => {
        const query = new URL(request.url).searchParams;
        searches.push(query);
        // As the server does with `notInGroup` (OSO-2343): the group's own members left out.
        const bo = { ...anna, id: 7, name: "Bo Berg" };
        const rows = query.get("notInGroup") === "13" ? [anna] : [anna, bo];
        return HttpResponse.json({ data: rows, page: { nextCursor: null, prevCursor: null, hasMore: false }, meta });
      }),
      http.post("*/api/v1/groups/alfa/invites", async ({ request }) => {
        posts.push(await request.json());
        if (posts.length > 1) {
          return HttpResponse.json({ error: { code: "internalError", message: "Der opstod en serverfejl.", fields: null, retryAfter: null }, meta }, { status: 500 });
        }
        return HttpResponse.json(
          {
            data: { id: 2, groupId: 13, email: null, user: anna, invitedBy: null, createdAt: "2026-12-14T10:00:00Z", lastSentAt: "2026-12-14T10:00:00Z", alsoJoins: [] },
            meta,
          },
          { status: 201 },
        );
      }),
      ...routes([]),
    ];
  }

  it("sends one invitation for a double Enter, and the answer stays in view", async () => {
    const posts: unknown[] = [];
    server.use(...contactRoutes(posts));
    renderBody();
    const box = await screen.findByPlaceholderText("Navn eller e-mailadresse…");
    fireEvent.click(box);
    await screen.findByRole("option", { name: /Anna Andersen/ });
    // In one act: nothing is drawn between the two, as with a real double press.
    act(() => {
      fireEvent.keyDown(box, { key: "Enter" });
      fireEvent.keyDown(box, { key: "Enter" });
    });
    expect(await screen.findByText(/^Invitation sendt til Anna Andersen\./)).toBeTruthy();
    expect(posts).toEqual([{ userId: 6 }]);
    // Shut, so the answer under the field is not covered by the list.
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.queryByText("Der opstod en serverfejl.")).toBeNull();
  });

  it("leaves the group's own members out, with nothing typed and by name (OSO-2343)", async () => {
    const searches: URLSearchParams[] = [];
    server.use(...contactRoutes([], searches));
    renderBody();
    const box = await screen.findByPlaceholderText("Navn eller e-mailadresse…");
    fireEvent.click(box);
    expect(await screen.findByRole("option", { name: /Anna Andersen/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Bo Berg/ })).toBeNull();
    fireEvent.change(box, { target: { value: "b" } });
    await waitFor(() => expect(searches.some((q) => q.get("q") === "b")).toBe(true));
    expect(searches.map((q) => q.get("notInGroup"))).toEqual(searches.map(() => "13"));
    expect(searches.every((q) => q.get("sharedGroupsOnly") === "true")).toBe(true);
  });

  it("sends both when a second person is picked while the first is on its way, and says both", async () => {
    const bo = { ...anna, id: 7, name: "Bo Berg" };
    const posts: unknown[] = [];
    const answer: Array<() => void> = [];
    server.use(
      http.get("*/api/v1/users", () =>
        HttpResponse.json({ data: [anna, bo], page: { nextCursor: null, prevCursor: null, hasMore: false }, meta }),
      ),
      http.post("*/api/v1/groups/alfa/invites", async ({ request }) => {
        const body = (await request.json()) as { userId: number };
        posts.push(body);
        // Held until the test lets it go, so both are on their way at once.
        await new Promise<void>((go) => answer.push(go));
        const user = body.userId === 6 ? anna : bo;
        return HttpResponse.json(
          {
            data: { id: body.userId, groupId: 13, email: null, user, invitedBy: null, createdAt: "2026-12-14T10:00:00Z", lastSentAt: "2026-12-14T10:00:00Z", alsoJoins: [] },
            meta,
          },
          { status: 201 },
        );
      }),
      ...routes([]),
    );
    renderBody();
    const box = await screen.findByPlaceholderText("Navn eller e-mailadresse…");
    fireEvent.click(box);
    fireEvent.click(await screen.findByRole("option", { name: /Anna Andersen/ }));
    // Anna is out of the list at once, so she cannot be picked twice; Bo still can.
    fireEvent.click(box);
    expect(screen.queryByRole("option", { name: /Anna Andersen/ })).toBeNull();
    fireEvent.click(await screen.findByRole("option", { name: /Bo Berg/ }));
    await waitFor(() => expect(posts).toEqual([{ userId: 6 }, { userId: 7 }]));
    act(() => answer.splice(0).forEach((go) => go()));
    expect(await screen.findByText(/^Invitation sendt til Anna Andersen\./)).toBeTruthy();
    expect(await screen.findByText(/^Invitation sendt til Bo Berg\./)).toBeTruthy();
  });

  /** Anna and Bo in the picker; each invitation answered at once, or refused for whoever is in `refuse`. */
  function answeringRoutes(posts: unknown[], refuse: number[] = []) {
    const bo = { ...anna, id: 7, name: "Bo Berg" };
    return [
      http.get("*/api/v1/users", () =>
        HttpResponse.json({ data: [anna, bo], page: { nextCursor: null, prevCursor: null, hasMore: false }, meta }),
      ),
      http.post("*/api/v1/groups/alfa/invites", async ({ request }) => {
        const body = (await request.json()) as { userId: number };
        posts.push(body);
        if (refuse.includes(body.userId)) {
          return HttpResponse.json(
            { error: { code: "validationFailed", message: "Anna Andersen er allerede inviteret.", fields: null, retryAfter: null }, meta },
            { status: 422 },
          );
        }
        const user = body.userId === 6 ? anna : bo;
        return HttpResponse.json(
          {
            data: { id: body.userId, groupId: 13, email: null, user, invitedBy: null, createdAt: "2026-12-14T10:00:00Z", lastSentAt: "2026-12-14T10:00:00Z", alsoJoins: [] },
            meta,
          },
          { status: 201 },
        );
      }),
      ...routes([]),
    ];
  }

  it("puts a refused person back in the list, and says why", async () => {
    server.use(...answeringRoutes([], [6]));
    renderBody();
    const box = await screen.findByPlaceholderText("Navn eller e-mailadresse…");
    fireEvent.click(box);
    fireEvent.click(await screen.findByRole("option", { name: /Anna Andersen/ }));
    expect(await screen.findByText("Anna Andersen er allerede inviteret.")).toBeTruthy();
    fireEvent.click(box);
    expect(await screen.findByRole("option", { name: /Anna Andersen/ })).toBeTruthy();
  });

  it("one invitation after another: the new answer replaces the last, it does not pile up", async () => {
    const posts: unknown[] = [];
    server.use(...answeringRoutes(posts));
    renderBody();
    const box = await screen.findByPlaceholderText("Navn eller e-mailadresse…");
    fireEvent.click(box);
    fireEvent.click(await screen.findByRole("option", { name: /Anna Andersen/ }));
    expect(await screen.findByText(/^Invitation sendt til Anna Andersen\./)).toBeTruthy();
    fireEvent.click(box);
    fireEvent.click(await screen.findByRole("option", { name: /Bo Berg/ }));
    expect(await screen.findByText(/^Invitation sendt til Bo Berg\./)).toBeTruthy();
    expect(screen.queryByText(/^Invitation sendt til Anna Andersen\./)).toBeNull();
    expect(posts).toEqual([{ userId: 6 }, { userId: 7 }]);
  });
});
