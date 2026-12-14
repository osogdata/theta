import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { act, render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { Notification } from "@/lib/hooks/useNotifications";

/**
 * Accepter / Afvis on a contact request's notification (OSO-2340, spec D6).
 * The contacts hooks and the client are real; only the network is stubbed,
 * and marking the row read is watched.
 */

const markRead = vi.hoisted(() => vi.fn());
vi.mock("@/lib/hooks/useNotifications", () => ({ useMarkNotificationRead: () => markRead }));

import { ContactRequestActions } from "../ContactRequestActions";

const meta = { requestId: "req_test" };
const calls: string[] = [];
let gone = false;

const server = setupServer(
  http.post("*/api/v1/me/contact-requests/:id/accept", ({ params }) => {
    calls.push(`accept ${params.id}`);
    if (gone) {
      return HttpResponse.json(
        { error: { code: "notFound", message: "Findes ikke.", fields: null, retryAfter: null }, meta },
        { status: 404 },
      );
    }
    return HttpResponse.json({ data: { state: "contact", requestId: null }, meta });
  }),
  http.post("*/api/v1/me/contact-requests/:id/decline", ({ params }) => {
    calls.push(`decline ${params.id}`);
    return new HttpResponse(null, { status: 204 });
  }),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  cleanup();
  calls.length = 0;
  gone = false;
  markRead.mockReset();
});
afterAll(() => server.close());

const avatar = { small: "", medium: "", large: "" };
function notification(overrides: Partial<Notification> = {}): Notification {
  return {
    id: 70,
    notificationType: "contact_request",
    isRead: false,
    createdAt: "2026-12-14T10:00:00Z",
    text: "Carla Krog vil gerne være din kontakt",
    href: "/kontakter",
    template: { key: "contact_request", params: { actorName: "Carla Krog", contactRequestId: 21 } },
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
  return render(
    <QueryClientProvider client={qc}>
      <ContactRequestActions n={n} />
    </QueryClientProvider>,
  );
}

describe("ContactRequestActions", () => {
  it("accepts from the notification, says so and gives it focus, and marks the row read", async () => {
    renderRow(notification());
    const accept = screen.getByRole("button", { name: "Accepter: Carla Krog" });
    accept.focus();
    // In one act: nothing is drawn between the two, as with a real double click.
    act(() => {
      accept.click();
      accept.click();
    });
    const status = await screen.findByText("I er nu kontakter");
    expect(status.getAttribute("role")).toBe("status");
    expect(calls).toEqual(["accept 21"]);
    expect(screen.queryByRole("button", { name: "Accepter: Carla Krog" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(status));
    expect(markRead).toHaveBeenCalledWith(70, [70]);
  });

  it("declines from the notification", async () => {
    renderRow(notification());
    fireEvent.click(screen.getByRole("button", { name: "Afvis: Carla Krog" }));
    expect(await screen.findByText("Anmodningen er afvist.")).toBeTruthy();
    expect(calls).toEqual(["decline 21"]);
  });

  it("says quietly that a request already gone is gone (a 404)", async () => {
    gone = true;
    renderRow(notification({ isRead: true }));
    fireEvent.click(screen.getByRole("button", { name: "Accepter: Carla Krog" }));
    expect((await screen.findByRole("status")).textContent).toBe("Anmodningen findes ikke længere.");
    expect(screen.queryByRole("alert")).toBeNull();
    // Already read: nothing to mark.
    expect(markRead).not.toHaveBeenCalled();
  });

  it("is nothing on any other notification", () => {
    const { container } = renderRow(notification({ notificationType: "contact_accepted", template: { key: "contact_accepted", params: {} } }));
    expect(container.innerHTML).toBe("");
  });
});
