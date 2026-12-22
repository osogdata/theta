"use client";

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { components, EntityId, Page } from "@theta/api-client";
import { dataOf, thetaApi } from "@/lib/api/theta";
import { retryUnlessRefused } from "./queryRetry";
import { bellUnreadKey, notificationsKey, type Notification } from "./useNotifications";
import { meKey, useMe } from "./useConversations";
import type { UserSearchResult } from "@/lib/api/messages";

/**
 * KONTAKTER (OSO-2338/OSO-2340): a private, mutual contact list. Only you see
 * yours; nothing here asks about anybody else's.
 *
 * Every write invalidates what shows a relation: the Kontakter page, the
 * profiles (`contactState` is on `GET /users/{id}`) and the people pickers
 * (contacts rank first and carry `isContact`). Cheap: each is one read, and
 * only the open screens read again.
 */

type Schemas = components["schemas"];
export type MyContacts = Schemas["MyContacts"];
export type ContactRelation = Schemas["ContactRelation"];

export const myContactsKey = ["v1", "me", "contacts"] as const;
/**
 * OFFLINE, A WRITE FAILS AT ONCE. TanStack's default (`"online"`) pauses a
 * mutation until the browser is back: the remove dialog sat on "Fjerner…"
 * with no way out, and Tilføj went off by itself on reconnect. Sent anyway,
 * the request fails, and the press says so as any other failure does.
 */
const networkMode = "always" as const;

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

const NO_CONTACTS: UserSearchResult[] = [];
/**
 * A module-level `select`, so react-query hands back the SAME array until the
 * list itself changes: `matchPeople` folds each array's names once.
 */
const asSearchResults = (data: MyContacts): UserSearchResult[] =>
  data.contacts.map((c) => ({ ...c.user, sharedGroups: null, isContact: true }));

/**
 * YOUR CONTACTS, LOADED ONCE AND KEPT (OSO-2363, Kontakter R15), for every
 * people list to match on each keystroke before the server has answered
 * (`lib/peopleMatch.ts`). The Kontakter page's own read (`myContactsKey`),
 * so the two never disagree and a contact write refreshes both
 * (`invalidateRelations`); otherwise kept five minutes and read again in the
 * background when the window comes back. Not read until a list asks with
 * `wanted` (focus or typing), so a page that shows none never reads it.
 * Shaped as `GET /users` rows, so a
 * picker can draw one before the server's row for the same person replaces
 * it. Not paged and not capped: a few thousand rows is one read.
 * Signed in only: signed out, nobody is anybody's contact.
 */
export function useContactBook(wanted = true): UserSearchResult[] {
  const signedIn = useMe().data != null;
  const { data } = useQuery({
    queryKey: myContactsKey,
    queryFn: async () => dataOf<MyContacts>(await thetaApi.http.GET("/me/contacts")),
    // Read once a people list is in use (`wanted`), and kept from then on.
    enabled: signedIn && wanted,
    staleTime: 5 * 60 * 1000,
    gcTime: Infinity,
    retry: retryUnlessRefused,
    select: asSearchResults,
  });
  return data ?? NO_CONTACTS;
}

/**
 * ANSWERED ANYWHERE, ITS NOTIFICATION IS READ. The server marks the request's
 * bell rows read as it is answered (OSO-2339), from Kontakter, a profile or
 * the notification itself; the loaded lists are marked here to match, as
 * `useMarkNotificationRead` does, and the badge (`GET /me`) is read again.
 * Not by reading the lists again: the open bell's unread list is a snapshot
 * that must not change under the pointer (`useBellNotifications`).
 *
 * EXCEPT A ROLLED-UP ROW (R17): several waiting askers in one row, which the
 * server shrinks by one ("og 3 andre", or a single request again with its
 * buttons). That cannot be worked out here, so the lists read again, all but
 * the bell's snapshot; it has no buttons on such a row to answer from.
 */
function readRequestRows(queryClient: QueryClient, match: (n: Notification) => boolean) {
  type Pages = { pages: Page<Notification>[] };
  const waiting = (n: Notification) => n.notificationType === "contact_request" && !n.isRead;
  const rolledUp = queryClient
    .getQueriesData<Pages>({ queryKey: notificationsKey })
    .some(([, d]) => d?.pages.some((page) => page.items.some((n) => waiting(n) && n.uniqueActorCount > 1)));
  queryClient.setQueriesData<Pages>({ queryKey: notificationsKey }, (old) =>
    old && {
      ...old,
      pages: old.pages.map((page) => ({
        ...page,
        items: page.items.map((n) =>
          waiting(n) && n.uniqueActorCount <= 1 && match(n)
            ? { ...n, isRead: true, unreadCount: 0, can: { ...n.can, markRead: false } }
            : n,
        ),
      })),
    },
  );
  if (rolledUp) {
    void queryClient.invalidateQueries({
      queryKey: notificationsKey,
      predicate: (q) => !bellUnreadKey.every((part, i) => q.queryKey[i] === part),
    });
  }
  void queryClient.invalidateQueries({ queryKey: meKey, exact: true });
}
const byRequest = (requestId: number) => (n: Notification) => n.template.params.contactRequestId === requestId;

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
