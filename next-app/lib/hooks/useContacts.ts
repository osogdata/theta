"use client";

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { isThetaError, type components, type EntityId, type Page } from "@theta/api-client";
import { dataOf, thetaApi } from "@/lib/api/theta";
import { retryUnlessRefused } from "./queryRetry";
import { notificationsKey, notificationsOf, useMarkNotificationRead, type Notification } from "./useNotifications";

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

/** `GET /me/contacts`: contacts A-Å, the requests waiting on you, and "Sendt". Signed in only: `enabled`. */
export function useMyContacts(enabled = true) {
  return useQuery({
    queryKey: myContactsKey,
    queryFn: async () => dataOf<MyContacts>(await thetaApi.http.GET("/me/contacts")),
    enabled,
    retry: retryUnlessRefused,
  });
}

/**
 * ANSWERED ANYWHERE, ITS NOTIFICATION IS READ. A request answered on
 * Kontakter or a profile left "{navn} vil gerne være din kontakt" unread in
 * the bell: the server does not mark it. The row is found in the lists
 * already loaded (an unloaded one was never seen, and stays as it is) and
 * marked read the usual way, which also reads the badge again.
 */
function useReadRequestNotification() {
  const queryClient = useQueryClient();
  const markRead = useMarkNotificationRead();
  return (requestId: number, error: unknown) => {
    // Gone already is answered too; any other refusal left it waiting.
    if (error && !isThetaError(error, "notFound")) return;
    const row = queryClient
      .getQueriesData<{ pages: Page<Notification>[] }>({ queryKey: notificationsKey })
      .flatMap(([, data]) => notificationsOf(data))
      .find(
        (n) =>
          n.notificationType === "contact_request" &&
          n.template.params.contactRequestId === requestId &&
          !n.isRead &&
          n.can.markRead,
      );
    if (row) void markRead(row.id, row.groupedIds);
  };
}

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
    onSettled: () => invalidateRelations(queryClient),
  });
}

export function useAcceptContactRequest() {
  const queryClient = useQueryClient();
  const readNotification = useReadRequestNotification();
  return useMutation({
    networkMode,
    mutationFn: async (requestId: number) =>
      dataOf<ContactRelation>(
        await thetaApi.http.POST("/me/contact-requests/{id}/accept", { params: { path: { id: requestId } } }),
      ),
    onSettled: (_data, error, requestId) => {
      readNotification(requestId, error);
      return invalidateRelations(queryClient);
    },
  });
}

/** Silent: the sender is not told. */
export function useDeclineContactRequest() {
  const queryClient = useQueryClient();
  const readNotification = useReadRequestNotification();
  return useMutation({
    networkMode,
    mutationFn: async (requestId: number) =>
      dataOf<null>(
        await thetaApi.http.POST("/me/contact-requests/{id}/decline", { params: { path: { id: requestId } } }),
      ),
    onSettled: (_data, error, requestId) => {
      readNotification(requestId, error);
      return invalidateRelations(queryClient);
    },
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

/** "Accepter" on somebody's personal link (D4): the token is their consent, so you are contacts at once. */
export function useAcceptLinkContact(token: string) {
  const queryClient = useQueryClient();
  return useMutation({
    networkMode,
    mutationFn: async () =>
      dataOf<null>(
        await thetaApi.http.POST("/personal-invite-links/token/{token}/contact", { params: { path: { token } } }),
      ),
    onSettled: () => invalidateRelations(queryClient),
  });
}
