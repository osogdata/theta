"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isThetaError, type components } from "@theta/api-client";
import { thetaApi, dataOf } from "@/lib/api/theta";
import type { Conversation } from "@/lib/api/messages";
import { conversationKey, conversationMessagesKey } from "./useConversation";
import { conversationsKey } from "./useConversations";
import { isJoinHeld, myVerificationKey } from "./useVerification";

/**
 * A GROUP CONVERSATION'S INVITATION LINK, AND REMOVING SOMEBODY (OSO-1713).
 *
 * One live link per conversation, for whoever `can.inviteLink`. The link's
 * document never carries its URL (A9, as a group's): `POST …/invite-link/link`
 * mints it, and it is held only while the dialog that shows it is open.
 */

type Schemas = components["schemas"];
export type ConversationInviteLink = Schemas["ConversationInviteLink"];
export type PublicConversationInviteLink = Schemas["PublicConversationInviteLink"];
/** The live link and its URL, or `null`: the conversation has no live link. */
type ShownLink = { link: ConversationInviteLink; url: string } | null;

const shownLinkKey = (conversationId: number) => ["v1", "conversation-invite-link", conversationId] as const;
const tokenKey = (token: string) => ["v1", "conversation-invite-link-token", token] as const;

/**
 * The conversation's link and its URL. `make: false` only reads, and answers
 * `null` when there is none; `"ensure"` makes one when there is none (the
 * route answers the live one otherwise); `"replace"` revokes it and makes another.
 */
async function linkWithUrl(conversationId: number, make: false | "ensure" | "replace"): Promise<ShownLink> {
  const path = { id: conversationId };
  const link = make
    ? dataOf<ConversationInviteLink>(
        await thetaApi.http.POST("/conversations/{id}/invite-link", { params: { path }, body: { replace: make === "replace" } }),
      )
    : dataOf<ConversationInviteLink | null>(await thetaApi.http.GET("/conversations/{id}/invite-link", { params: { path } }));
  if (!link) return null;
  const { url } = dataOf<Schemas["InviteLink"]>(
    await thetaApi.http.POST("/conversations/{id}/invite-link/link", { params: { path } }),
  );
  return { link, url };
}

/**
 * THE LINK "TILFØJ DELTAGERE" SHOWS: the live one, or `null`. Opening the
 * dialog makes nothing: a live link nobody meant to share is a way in nobody
 * is watching. `createAtOnce` is for the chat just started to invite by link.
 * `gcTime: 0`: the URL is a standing way in, and is dropped with the dialog
 * instead of waiting in the cache.
 */
export function useConversationInviteLink(conversationId: number, createAtOnce = false) {
  return useQuery({
    queryKey: shownLinkKey(conversationId),
    queryFn: () => linkWithUrl(conversationId, createAtOnce ? "ensure" : false),
    retry: false,
    staleTime: 0,
    gcTime: 0,
    // Coming back from the share sheet or another tab must not ask again under a replace.
    refetchOnWindowFocus: false,
  });
}

/**
 * "Del et link" (`replace: false`: the first one) and "Lav nyt link"
 * (`replace: true`: the old one stops working); the dialog shows the answer.
 */
export function useMakeConversationInviteLink(conversationId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (replace: boolean) => linkWithUrl(conversationId, replace ? "replace" : "ensure"),
    // A read still in flight would answer with the link this revokes, after the new one is shown.
    onMutate: () => queryClient.cancelQueries({ queryKey: shownLinkKey(conversationId) }),
    onSuccess: (shown) => {
      // Only into a dialog that is still open: a closed one has dropped its entry, and this would bring the URL back to wait in the cache.
      if (queryClient.getQueryState(shownLinkKey(conversationId))) queryClient.setQueryData(shownLinkKey(conversationId), shown);
    },
    // It may have failed half way: the old link revoked, the new one's URL not minted. What is live is read again.
    onError: () => queryClient.invalidateQueries({ queryKey: shownLinkKey(conversationId) }),
  });
}

/**
 * "Slå linket fra", for where no new one can be made (a full conversation):
 * whoever `can.removeParticipants` may revoke. A 404 is "there is no link",
 * which is what was asked for.
 */
export function useRevokeConversationInviteLink(conversationId: number) {
  return useMutation({
    mutationFn: async () => {
      try {
        dataOf<null>(await thetaApi.http.DELETE("/conversations/{id}/invite-link", { params: { path: { id: conversationId } } }));
      } catch (error) {
        if (!isThetaError(error, "notFound")) throw error;
      }
      return null;
    },
  });
}

/** Remove one person (D19). The answer is the conversation without them; the thread gets its line. */
export function useRemoveParticipant(conversationId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (userId: Conversation["participants"][number]["user"]["id"]) =>
      dataOf<Conversation>(
        await thetaApi.http.DELETE("/conversations/{id}/participants/{userId}", {
          params: { path: { id: conversationId, userId } },
        }),
      ),
    onSuccess: (conversation) => {
      queryClient.setQueryData(conversationKey(conversationId), conversation);
      void queryClient.invalidateQueries({ queryKey: conversationMessagesKey(conversationId) });
      void queryClient.invalidateQueries({ queryKey: conversationsKey });
    },
  });
}

/** What the link says to whoever holds it: the chat's name, who invited, how many are in it. A dead link is a 404. */
export function usePublicConversationInviteLink(token: string) {
  return useQuery({
    queryKey: tokenKey(token),
    queryFn: () =>
      thetaApi.http
        .GET("/conversation-invite-links/token/{token}", { params: { path: { token } } })
        .then(dataOf<PublicConversationInviteLink>),
    retry: false,
    staleTime: 60 * 1000,
  });
}

/** Take the seat. Unverified, it is kept (`joinHeld`) and what verification holds re-reads. */
export function useJoinViaConversationInviteLink(token: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      thetaApi.http
        .POST("/conversation-invite-links/token/{token}/join", { params: { path: { token } } })
        .then(dataOf<Schemas["ConversationInviteJoined"]>),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: conversationsKey });
      // The link now reads "already in it", and one more person in the chat.
      void queryClient.invalidateQueries({ queryKey: tokenKey(token) });
    },
    onError: (error) => {
      if (isJoinHeld(error)) void queryClient.invalidateQueries({ queryKey: myVerificationKey });
    },
  });
}
