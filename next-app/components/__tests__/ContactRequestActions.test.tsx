import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { act, render, renderHook, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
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
import { useAcceptContactRequest } from "@/lib/hooks/useContacts";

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

const LIST = ["v1", "notifications"];
/** The open bell's unread list: a snapshot nothing may read again while it is open. */
const BELL = ["v1", "notifications", "unread", "bell"];
const pagesOf = (n: Notification) => ({ pages: [{ items: [n], nextCursor: null, prevCursor: null, hasMore: false }], pageParams: [null] });
const rowIn = (qc: QueryClient, key: string[]) =>
  (qc.getQueryData(key) as { pages: { items: Notification[] }[] }).pages[0].items[0];

function renderRow(n: Notification, qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  // The row as the bell's two lists hold it.
  qc.setQueryData(LIST, pagesOf(n));
  qc.setQueryData(BELL, pagesOf(n));
  const view = (row: Notification) => (
    <QueryClientProvider client={qc}>
      <ContactRequestActions n={row} />
    </QueryClientProvider>
  );
  return { qc, view, ...render(view(n)) };
}

describe("ContactRequestActions", () => {
  it("accepts from the notification, says so and gives it focus, and marks its row read where it is", async () => {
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
    // Marked read in place, in both lists: the open bell's snapshot is not read again under the pointer.
    expect(rowIn(qc, LIST).isRead).toBe(true);
    expect(rowIn(qc, BELL).isRead).toBe(true);
    expect(qc.getQueryState(BELL)?.isInvalidated).toBe(false);
    expect(qc.getQueryState(LIST)?.isInvalidated).toBe(false);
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

  it("a row mounted again after its answer shows nothing, and takes no focus (the bell reopened)", async () => {
    waiting = [25];
    const { unmount, qc, view } = renderRow(notification(25));
    fireEvent.click(await screen.findByRole("button", { name: "Afvis: Carla Krog" }));
    await screen.findByText("Anmodningen er afvist.");
    unmount();
    const { container } = render(view(notification(25)));
    await waitFor(() => expect(qc.getQueryState(["v1", "me", "contacts"])?.fetchStatus).toBe("idle"));
    expect(container.innerHTML).toBe("");
    expect(document.activeElement).toBe(document.body);
  });

  it("gets its buttons for a new request though the contacts read is a minute old", async () => {
    // The app's own `staleTime` (`lib/query-client.ts`): a read a moment old is fresh to it.
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    // Read before the request came: fresh enough by the cache's own clock.
    qc.setQueryData(["v1", "me", "contacts"], { contacts: [], incoming: [], outgoing: [] });
    waiting = [30];
    renderRow(notification(30), qc);
    expect(await screen.findByRole("button", { name: "Accepter: Carla Krog" })).toBeTruthy();
  });

  it("reads the contacts again when a row it already shows turns out newer than them", async () => {
    const { qc, view, rerender } = renderRow(notification(31));
    await waitFor(() => expect(qc.getQueryState(["v1", "me", "contacts"])?.status).toBe("success"));
    expect(screen.queryByRole("button")).toBeNull();
    // The same row, brought up to date by the bell's poll with a request made since.
    waiting = [31];
    rerender(view(notification(31, { createdAt: new Date(Date.now() + 60_000).toISOString() })));
    expect(await screen.findByRole("button", { name: "Accepter: Carla Krog" })).toBeTruthy();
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

  // R17: one pair of buttons cannot answer five people; the row opens Kontakter instead.
  const rolledUp = (requestId: number) =>
    notification(requestId, {
      text: "Carla, Dan, Eva og 2 andre vil gerne være din kontakt",
      href: "/kontakter",
      // The server sends no id on such a row; with one, the row still has no buttons.
      template: { key: "contact_request_grouped", params: { actorName: "Carla, Dan, Eva og 2 andre", contactRequestId: requestId } },
      uniqueActorCount: 5,
      groupedIds: [70, 71, 72, 73, 74] as Notification["groupedIds"],
      notificationCount: 5,
      unreadCount: 5,
    });

  it("shows no buttons on several requests rolled into one row", async () => {
    waiting = [32];
    const { container } = renderRow(rolledUp(32));
    expect(container.innerHTML).toBe("");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("reads the lists again when a request answered elsewhere sits in a rolled-up row, all but the open bell's", async () => {
    waiting = [33];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(LIST, pagesOf(rolledUp(33)));
    qc.setQueryData(BELL, pagesOf(rolledUp(33)));
    const { result } = renderHook(() => useAcceptContactRequest(), {
      wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
    });
    await act(() => result.current.mutateAsync(33));
    // Not marked read whole: the server took one asker out of it, and the next read says how it looks now.
    expect(rowIn(qc, LIST).isRead).toBe(false);
    expect(qc.getQueryState(LIST)?.isInvalidated).toBe(true);
    expect(qc.getQueryState(BELL)?.isInvalidated).toBe(false);
  });

  it("is nothing on any other notification", () => {
    const { container } = renderRow(notification(28, { notificationType: "contact_accepted", template: { key: "contact_accepted", params: {} } }));
    expect(container.innerHTML).toBe("");
  });
});
