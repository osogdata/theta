import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
