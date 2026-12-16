"use client";

import { isMuted } from "@/lib/conversationMute";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { components, Group } from "@theta/api-client";
import { dataOf, thetaApi } from "@/lib/api/theta";
import { useConversation } from "./useConversation";
import { groupDocumentKey } from "./useGroupPage";
import { conversationsKey } from "./useConversations";
import { retryUnlessRefused } from "./queryRetry";
import { groupChatKey } from "./groupChatKeys";
import { useGroupChatSeen } from "@/lib/groupChatSeen";
import { groupChatMark } from "@/lib/groupChatMark";

/**
 * A GROUP'S OWN CHAT (OSO-1016): one conversation per group. Being in the
 * group never seats you in it (group chat opt-in): an active member reads it
 * from the group's Chat tab and joins when they want to. Any group's admin
 * turns it on (Gruppechat), and may delete it again (OSO-1693). Seeding it
 * from Messenger is an experiment (experiments/messenger-import).
 */
export type GroupChat = components["schemas"]["GroupChat"];

export { groupChatKey };

/** The chat's conversation id when it exists (for any active member), whether the viewer has joined it, and whether they may turn it on. */
export function useGroupChat(ref: string, enabled = true) {
  return useQuery({
    queryKey: groupChatKey(ref),
    queryFn: () =>
      thetaApi.http.GET("/groups/{ref}/chat", { params: { path: { ref } } }).then(dataOf<GroupChat>),
    enabled: enabled && ref.length > 0,
    retry: retryUnlessRefused,
    staleTime: 5 * 60 * 1000,
  });
}

/** Turn the chat on. Idempotent. */
export function useCreateGroupChat(ref: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      thetaApi.http.PUT("/groups/{ref}/chat", { params: { path: { ref } } }).then(dataOf<GroupChat>),
    onSuccess: (chat) => {
      queryClient.setQueryData(groupChatKey(ref), chat);
      // The inbox has a new conversation in it.
      void queryClient.invalidateQueries({ queryKey: conversationsKey });
    },
  });
}

/**
 * The chat with its message count (`?count=true`), asked for when an admin
 * presses delete (OSO-1693): what the warning rests on. Not cached: the Chat
 * tab's read stays a lookup.
 */
export function fetchGroupChatCount(ref: string): Promise<GroupChat> {
  return thetaApi.http
    .GET("/groups/{ref}/chat", { params: { path: { ref }, query: { count: "true" } } })
    .then(dataOf<GroupChat>);
}

/** Delete the chat and every message in it, for every member (OSO-1693). */
export function useDeleteGroupChat(ref: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      thetaApi.http.DELETE("/groups/{ref}/chat", { params: { path: { ref } } }).then(dataOf<GroupChat>),
    onSuccess: (chat) => {
      queryClient.setQueryData(groupChatKey(ref), chat);
      // The inbox has one conversation fewer, and the group's share switches went off.
      void queryClient.invalidateQueries({ queryKey: conversationsKey });
      void queryClient.invalidateQueries({ queryKey: groupDocumentKey(ref), exact: true });
    },
  });
}

/**
 * The group page's Chat tab, once the group has its chat: the group's own
 * page for it, `/grupper/{slug}/chat` (group chat opt-in), and what waits
 * there (`groupChatMark`): a count for a member who joined it, a quiet dot for
 * one who reads along or muted it. Asked for every member, seated or not; the
 * page polls it once a minute, as the header's badge does.
 */
export function useGroupChatLink(group: Group): { href: string; unread: number; fresh: boolean } | null {
  const member = group.viewerMembership?.status === "active";
  const { data } = useGroupChat(group.slug, member);
  const id = data?.conversationId ?? 0;
  const { data: conversation } = useConversation(id, { refetchMs: 60_000 });
  const seen = useGroupChatSeen(id);
  if (!id) return null;
  const mark = conversation ? groupChatMark(conversation, isMuted(conversation), seen) : { unread: 0, fresh: false };
  return { href: `/grupper/${group.slug}/chat`, ...mark };
}
