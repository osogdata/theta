import * as SecureStore from "expo-secure-store";
import { useSyncExternalStore } from "react";

/**
 * WHEN THIS PHONE LAST SAW A GROUP'S CHAT, for the Chat tab's dot: the newest
 * message's `createdAt` as it stood when the tab was last open, per
 * conversation id. A member reading along has no seat and so no read marker on
 * the server; this is theirs, kept on the phone as the group folds are
 * (groups/foldState.ts), in SecureStore as a JSON array of
 * `[conversation id, createdAt]`, the chat seen longest ago first. Never seen,
 * or a store that cannot be read (the web preview has none), is `null`, which
 * counts every message as new. The web keeps its own (next-app/lib/groupChatSeen.ts).
 */
const KEY = "theta.groupChatSeen";
/** The most chats kept, so the value stays under SecureStore's 2 KB. */
const MAX_CHATS = 40;

type Seen = readonly (readonly [number, string])[];

let seen: Seen | null = null;
const listeners = new Set<() => void>();

function stored(): Seen {
  try {
    const v: unknown = JSON.parse(SecureStore.getItem(KEY) ?? "[]");
    return Array.isArray(v)
      ? v.filter((e): e is [number, string] => Array.isArray(e) && typeof e[0] === "number" && typeof e[1] === "string")
      : [];
  } catch {
    return [];
  }
}

function current(): Seen {
  seen ??= stored();
  return seen;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The chat has been seen up to the message sent at `at`. Never moves back. */
export function markChatSeen(conversationId: number, at: string) {
  const all = current();
  const before = all.find(([id]) => id === conversationId)?.[1];
  if (before !== undefined && Date.parse(before) >= Date.parse(at)) return;
  const next: Seen = [...all.filter(([id]) => id !== conversationId), [conversationId, at] as const].slice(-MAX_CHATS);
  seen = next;
  try {
    SecureStore.setItem(KEY, JSON.stringify(next));
  } catch {
    // Held until the app restarts.
  }
  for (const listener of listeners) listener();
}

/** When the chat was last seen, or `null` for never. */
export function useChatSeen(conversationId: number): string | null {
  const all = useSyncExternalStore(subscribe, current, current);
  return all.find(([id]) => id === conversationId)?.[1] ?? null;
}
