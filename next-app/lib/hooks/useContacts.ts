"use client";

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { components, EntityId, Page } from "@theta/api-client";
import { dataOf, thetaApi } from "@/lib/api/theta";
import { retryUnlessRefused } from "./queryRetry";
import { notificationsKey, type Notification } from "./useNotifications";
import { meKey } from "./useConversations";

/**
 * KONTAKTER (OSO-2338/OSO-2340): a private, mutual contact list. Only you see
 * yours; nothing here asks about anybody else's.
 *
 * Every write invalidates what shows a relation: the Kontakter page, the
 * profiles (`contactState` is on `GET /users/{id}`), the people pickers
 * (contacts rank first and carry `isContact`) and a personal link's page
 * (`contactState` there too). Cheap: each is one read, and only the open
 * screens read again.
 */

type Schemas = components["schemas"];
export type MyContacts = Schemas["MyContacts"];
export type ContactRelation = Schemas["ContactRelation"];
export type ContactLink = Schemas["ContactLink"];

export const myContactsKey = ["v1", "me", "contacts"] as const;
/**
 * OFFLINE, A WRITE FAILS AT ONCE. TanStack's default (`"online"`) pauses a
 * mutation until the browser is back: the remove dialog sat on "Fjerner…"
 * with no way out, and Tilføj went off by itself on reconnect. Sent anyway,
 * the request fails, and the press says so as any other failure does.
 */
const networkMode = "always" as const;
// Not under `["v1", "me"]`: every `/me` invalidation would POST it again.
export const contactLinkKey = ["v1", "contact-link"] as const;

/**
 * Answered once the open screens have read again: a mutation's own
 * `onSettled` (and so the caller's) comes after, with the new relation in the
 * cache, which is how a screen can tell a press that changed nothing.
 */
function invalidateRelations(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: myContactsKey }),
    // `["v1", "user", id]`: the profile page's key, and its `contactState`.
    queryClient.invalidateQueries({ queryKey: ["v1", "user"] }),
    queryClient.invalidateQueries({ queryKey: ["v1", "recipients"] }),
    queryClient.invalidateQueries({ queryKey: ["v1", "personal-invite-link-token"] }),
  ]);
}

/**
 * `GET /me/contacts`: contacts A-Å, the requests waiting on you, and "Sendt".
 * Signed in only (`enabled`); a notification's buttons read it on every mount
 * (`refetchOnMount: "always"`), as a request newer than the last read is not in it.
 */
export function useMyContacts({
  enabled = true,
  refetchOnMount,
}: { enabled?: boolean; refetchOnMount?: boolean | "always" } = {}) {
  return useQuery({
    queryKey: myContactsKey,
    queryFn: async () => dataOf<MyContacts>(await thetaApi.http.GET("/me/contacts")),
    enabled,
    refetchOnMount,
    retry: retryUnlessRefused,
  });
}

/**
 * ANSWERED ANYWHERE, ITS NOTIFICATION IS READ. The server marks the request's
 * bell rows read as it is answered (OSO-2339), from Kontakter, a profile or
 * the notification itself; the loaded lists are marked here to match, as
 * `useMarkNotificationRead` does, and the badge (`GET /me`) is read again.
 * Not by reading the lists again: the open bell's unread list is a snapshot
 * that must not change under the pointer (`useBellNotifications`).
 */
function readRequestRows(queryClient: QueryClient, match: (n: Notification) => boolean) {
  queryClient.setQueriesData<{ pages: Page<Notification>[] }>({ queryKey: notificationsKey }, (old) =>
    old && {
      ...old,
      pages: old.pages.map((page) => ({
        ...page,
        items: page.items.map((n) =>
          n.notificationType === "contact_request" && !n.isRead && match(n)
            ? { ...n, isRead: true, unreadCount: 0, can: { ...n.can, markRead: false } }
            : n,
        ),
      })),
    },
  );
  void queryClient.invalidateQueries({ queryKey: meKey, exact: true });
}
const byRequest = (requestId: number) => (n: Notification) => n.template.params.contactRequestId === requestId;

/**
 * THE LINK KONTAKTER SHOWS (D3): the newest live personal link, made on the
 * spot (no label, no message, no groups) for somebody who has none. A POST,
 * so it is asked once per visit: not on focus, and dropped with the page, as
 * a conversation's link is (`useConversationInviteLink`).
 */
export function useContactLink(enabled: boolean) {
  return useQuery({
    queryKey: contactLinkKey,
    queryFn: async () => dataOf<ContactLink>(await thetaApi.http.POST("/me/contact-link")),
    enabled,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
}

/** "Udskift linket": the old one stops working, and a new one with the same name, message and groups is shown. */
export function useReplaceContactLink() {
  const queryClient = useQueryClient();
  return useMutation({
    networkMode,
    mutationFn: async () => dataOf<ContactLink>(await thetaApi.http.POST("/me/contact-link/replace")),
    // A read still in flight would answer with the link this revokes.
    onMutate: () => queryClient.cancelQueries({ queryKey: contactLinkKey }),
    onSuccess: (link) => {
      queryClient.setQueryData(contactLinkKey, link);
      void queryClient.invalidateQueries({ queryKey: ["v1", "me", "invite-links"] });
    },
    // It may have failed half way (the old one revoked): what is live is read again.
    onError: () => queryClient.invalidateQueries({ queryKey: contactLinkKey }),
  });
}

/** "Tilføj som kontakt": a request, or accepting theirs if they asked first. Verified senders only (`403 identityVerificationRequired`). */
export function useSendContactRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    networkMode,
    mutationFn: async (userId: number) =>
      dataOf<ContactRelation>(await thetaApi.http.POST("/me/contact-requests", { body: { userId: userId as EntityId<"user"> } })),
    // Adding somebody who asked first accepts their request: its bell rows are read too.
    onSuccess: (rel, userId) => {
      if (rel.state === "contact") readRequestRows(queryClient, (n) => n.actor?.id === userId);
    },
    onSettled: () => invalidateRelations(queryClient),
  });
}

export function useAcceptContactRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    networkMode,
    mutationFn: async (requestId: number) =>
      dataOf<ContactRelation>(
        await thetaApi.http.POST("/me/contact-requests/{id}/accept", { params: { path: { id: requestId } } }),
      ),
    onSuccess: (_answer, requestId) => readRequestRows(queryClient, byRequest(requestId)),
    onSettled: () => invalidateRelations(queryClient),
  });
}

/** Silent: the sender is not told. */
export function useDeclineContactRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    networkMode,
    mutationFn: async (requestId: number) =>
      dataOf<null>(
        await thetaApi.http.POST("/me/contact-requests/{id}/decline", { params: { path: { id: requestId } } }),
      ),
    onSuccess: (_answer, requestId) => readRequestRows(queryClient, byRequest(requestId)),
    onSettled: () => invalidateRelations(queryClient),
  });
}

/** "Træk tilbage": your own request. */
export function useWithdrawContactRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    networkMode,
    mutationFn: async (requestId: number) =>
      dataOf<null>(await thetaApi.http.DELETE("/me/contact-requests/{id}", { params: { path: { id: requestId } } })),
    onSettled: () => invalidateRelations(queryClient),
  });
}

/** "Fjern som kontakt": gone for both, told to neither. */
export function useRemoveContact() {
  const queryClient = useQueryClient();
  return useMutation({
    networkMode,
    mutationFn: async (userId: number) =>
      dataOf<null>(await thetaApi.http.DELETE("/me/contacts/{userId}", { params: { path: { userId } } })),
    onSettled: () => invalidateRelations(queryClient),
  });
}

/**
 * "Accepter" on somebody's personal link (D4): the token is their consent, so you are contacts at once.
 * A request they sent you is answered by it too, and the server reads its bell rows. The page does not
 * know who they are by id, so the lists are only marked stale (an open bell keeps its snapshot) and the
 * unread count is read again.
 */
export function useAcceptLinkContact(token: string) {
  const queryClient = useQueryClient();
  return useMutation({
    networkMode,
    mutationFn: async () =>
      dataOf<null>(
        await thetaApi.http.POST("/personal-invite-links/token/{token}/contact", { params: { path: { token } } }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: notificationsKey, refetchType: "none" });
      void queryClient.invalidateQueries({ queryKey: meKey, exact: true });
    },
    onSettled: () => invalidateRelations(queryClient),
  });
}
