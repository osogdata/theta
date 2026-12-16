import * as SecureStore from "expo-secure-store";
import { useSyncExternalStore } from "react";

/**
 * WHEN THIS PHONE LAST SAW A GROUP'S CHAT, for the Chat tab's dot: the newest
 * message's `createdAt` as it stood when the thread was last in front, per
 * conversation id. A member reading along has no seat and so no read marker
 * on the server; this is theirs, kept on the phone in SecureStore as the group
 * folds are (groups/foldState.ts): one key per chat, so no list can outgrow
 * SecureStore's 2 KB and drop a chat that was read. Never seen, or a store
 * that cannot be read (the web preview has none), is `null`, which counts
 * every message as new. The web keeps its own (next-app/lib/groupChatSeen.ts).
 */
const key = (conversationId: number) => `theta.groupChatSeen.${conversationId}`;

/** Read once per chat, then held: `null` for never seen. */
const cache = new Map<number, string | null>();
const listeners = new Set<() => void>();

function seenAt(conversationId: number): string | null {
  if (!conversationId) return null;
  if (!cache.has(conversationId)) {
    let at: string | null = null;
    try {
      at = SecureStore.getItem(key(conversationId));
    } catch {
      // Never seen, as far as anybody can tell.
    }
    cache.set(conversationId, at);
  }
  return cache.get(conversationId) ?? null;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The chat has been seen up to the message sent at `at`. Never moves back. */
export function markChatSeen(conversationId: number, at: string) {
  const before = seenAt(conversationId);
  if (before !== null && Date.parse(before) >= Date.parse(at)) return;
  cache.set(conversationId, at);
  try {
    SecureStore.setItem(key(conversationId), at);
  } catch {
    // Held until the app restarts.
  }
  for (const listener of listeners) listener();
}

/** When the chat was last seen, or `null` for never. */
export function useChatSeen(conversationId: number): string | null {
  const get = () => seenAt(conversationId);
  return useSyncExternalStore(subscribe, get, get);
}
