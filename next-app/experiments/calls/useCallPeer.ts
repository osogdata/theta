import { conversationTitle, otherParticipants, personName } from "@/app/beskeder/participants";
import { useConversation } from "@/lib/hooks/useConversation";
import { useLocale } from "@/lib/i18n/client";
import type { CallPeer } from "./CallLayer";
import type { CallSnapshot } from "./session";

/**
 * Who the call screens name: the caller of a ring, else the other person of
 * the conversation. `Call` carries only ids, so the name and picture come from
 * the conversation. `known` is false until it has loaded.
 */
export function useCallPeer(snapshot: CallSnapshot | null): CallPeer & { known: boolean } {
  const locale = useLocale();
  const conversation = useConversation(snapshot?.conversationId ?? 0).data;
  const callerId = snapshot?.phase === "incoming" ? snapshot.call?.createdBy : undefined;
  const people = conversation?.participants ?? [];
  const user =
    (callerId !== undefined ? people.find((p) => p.user.id === callerId)?.user : undefined) ??
    people.find((p) => !p.isSelf)?.user;
  return { name: personName(user, locale), avatar: user?.avatar.large ?? null, known: user !== undefined };
}

/** A group's face and its people, for the group screens (names for ids, `Call` has only ids). */
export interface CallRoster {
  name: string;
  avatar: string | null;
  memberCount: number;
  /** Everyone but you, by name. */
  others: string[];
  self: CallPeer;
  person(userId: number): CallPeer;
}

export function useCallRoster(conversationId: number): CallRoster {
  const locale = useLocale();
  const conversation = useConversation(conversationId).data;
  const people = conversation?.participants ?? [];
  const peerOf = (user: (typeof people)[number]["user"] | undefined): CallPeer => ({
    name: personName(user, locale),
    avatar: user?.avatar?.large ?? null,
  });
  return {
    name: conversation ? conversationTitle(conversation, { locale }) : "",
    avatar: conversation?.avatar?.large ?? null,
    memberCount: conversation?.participantCount ?? people.length,
    others: conversation ? otherParticipants(people).map((u) => personName(u, locale)) : [],
    self: peerOf(people.find((p) => p.isSelf)?.user),
    person: (userId) => peerOf(people.find((p) => Number(p.user.id) === userId)?.user),
  };
}
