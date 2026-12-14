import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { act, render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { Notification } from "@/lib/hooks/useNotifications";

/**
 * Accepter / Afvis on a contact request's notification (OSO-2340, spec D6).
 * The contacts hooks and the client are real; only the network is stubbed.
 * Each test answers its own request id:
 * the answers given this visit are remembered across mounts.
 */


import { ContactRequestActions } from "../ContactRequestActions";

const meta = { requestId: "req_test" };
const avatar = { small: "", medium: "", large: "" };
const calls: string[] = [];
let gone = false;
/** "none" for a pair with a block: the server answers 200 and made nothing. */
let acceptedAs = "contact";
/** The requests to you that `GET /me/contacts` still lists. */
let waiting: number[] = [];

const server = setupServer(
  http.get("*/api/v1/me/contacts", () =>
    HttpResponse.json({
      data: {
        contacts: [],
        incoming: waiting.map((id) => ({ id, user: { id: 8, name: "Carla Krog", avatar, nameVerified: false }, createdAt: "2026-12-14T10:00:00Z" })),
        outgoing: [],
      },
      meta,
    }),
  ),
  http.post("*/api/v1/me/contact-requests/:id/accept", ({ params }) => {
    calls.push(`accept ${params.id}`);
    waiting = waiting.filter((id) => id !== Number(params.id));
    if (gone) {
      return HttpResponse.json(
        { error: { code: "notFound", message: "Findes ikke.", fields: null, retryAfter: null }, meta },
        { status: 404 },
      );
    }
    return HttpResponse.json({ data: { state: acceptedAs, requestId: null }, meta });
  }),
  http.post("*/api/v1/me/contact-requests/:id/decline", ({ params }) => {
    calls.push(`decline ${params.id}`);
    waiting = waiting.filter((id) => id !== Number(params.id));
    return new HttpResponse(null, { status: 204 });
  }),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
  calls.length = 0;
  gone = false;
  acceptedAs = "contact";
  waiting = [];
});
afterAll(() => server.close());

function notification(requestId: number, overrides: Partial<Notification> = {}): Notification {
  return {
    id: 70,
    notificationType: "contact_request",
    isRead: false,
    createdAt: "2026-12-14T10:00:00Z",
    text: "Carla Krog vil gerne være din kontakt",
    href: "/kontakter",
    template: { key: "contact_request", params: { actorName: "Carla Krog", contactRequestId: requestId } },
    actor: { id: 8, name: "Carla Krog", avatar, nameVerified: false },
    otherActors: [],
    uniqueActorCount: 1,
    groupedIds: [70],
    notificationCount: 1,
    unreadCount: 1,
    excerpt: null,
    group: null,
    groupCoverImageUrl: null,
    postId: null,
    commentId: null,
    can: { markRead: true, delete: true },
    ...overrides,
  } as Notification;
}

function renderRow(n: Notification) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // The row as the bell's list holds it: the answer has it read again (the server marked it read).
  qc.setQueryData(["v1", "notifications"], { pages: [{ items: [n], nextCursor: null, prevCursor: null, hasMore: false }], pageParams: [null] });
  return {
    qc,
    ...render(
      <QueryClientProvider client={qc}>
        <ContactRequestActions n={n} />
      </QueryClientProvider>,
    ),
  };
}

describe("ContactRequestActions", () => {
  it("accepts from the notification, says so and gives it focus, and reads the bell again", async () => {
    waiting = [21];
    const { qc } = renderRow(notification(21));
    const accept = await screen.findByRole("button", { name: "Accepter: Carla Krog" });
    accept.focus();
    // In one act: nothing is drawn between the two, as with a real double click.
    act(() => {
      accept.click();
      accept.click();
    });
    const said = await screen.findByText("I er nu kontakter");
    // Read as focus lands, not a live region as well: once.
    expect(said.getAttribute("role")).toBeNull();
    expect(calls).toEqual(["accept 21"]);
    expect(screen.queryByRole("button", { name: "Accepter: Carla Krog" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(said));
    expect(qc.getQueryState(["v1", "notifications"])?.isInvalidated).toBe(true);
  });

  it("declines from the notification", async () => {
    waiting = [22];
    renderRow(notification(22));
    fireEvent.click(await screen.findByRole("button", { name: "Afvis: Carla Krog" }));
    expect(await screen.findByText("Anmodningen er afvist.")).toBeTruthy();
    expect(calls).toEqual(["decline 22"]);
  });

  it("shows no buttons for a request no longer waiting (answered elsewhere, withdrawn, old)", async () => {
    waiting = [99];
    const { container, qc } = renderRow(notification(23));
    await waitFor(() => expect(qc.getQueryData(["v1", "me", "contacts"])).toBeTruthy());
    expect(screen.queryByRole("button")).toBeNull();
    expect(container.innerHTML).toBe("");
  });

  it("shows no buttons before Kontakter has answered, nor when it failed", async () => {
    server.use(http.get("*/api/v1/me/contacts", () => HttpResponse.json({ error: { code: "forbidden", message: "Nej.", fields: null, retryAfter: null }, meta }, { status: 403 })));
    const { qc } = renderRow(notification(24));
    expect(screen.queryByRole("button")).toBeNull();
    await waitFor(() => expect(qc.getQueryState(["v1", "me", "contacts"])?.status).toBe("error"));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("a row mounted again after its answer says the answer, not the buttons (the bell reopened)", async () => {
    waiting = [25];
    const { unmount } = renderRow(notification(25));
    fireEvent.click(await screen.findByRole("button", { name: "Afvis: Carla Krog" }));
    await screen.findByText("Anmodningen er afvist.");
    unmount();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ContactRequestActions n={notification(25)} />
      </QueryClientProvider>,
    );
    expect(screen.getByText("Anmodningen er afvist.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says quietly that a request already gone is gone (a 404)", async () => {
    waiting = [26];
    gone = true;
    renderRow(notification(26, { isRead: true }));
    fireEvent.click(await screen.findByRole("button", { name: "Accepter: Carla Krog" }));
    expect(await screen.findByText("Anmodningen findes ikke længere.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not say you are contacts when the answer made nothing (a block's \"none\")", async () => {
    waiting = [27];
    acceptedAs = "none";
    renderRow(notification(27));
    fireEvent.click(await screen.findByRole("button", { name: "Accepter: Carla Krog" }));
    expect(await screen.findByText("Anmodningen findes ikke længere.")).toBeTruthy();
    expect(screen.queryByText("I er nu kontakter")).toBeNull();
  });

  it("edges both buttons in the link colour, which holds 3:1 on an unread row's violet ground", async () => {
    waiting = [29];
    renderRow(notification(29));
    for (const name of ["Accepter: Carla Krog", "Afvis: Carla Krog"]) {
      expect((await screen.findByRole("button", { name })).className).toContain("border-primary");
    }
  });

  it("is nothing on any other notification", () => {
    const { container } = renderRow(notification(28, { notificationType: "contact_accepted", template: { key: "contact_accepted", params: {} } }));
    expect(container.innerHTML).toBe("");
  });
});
