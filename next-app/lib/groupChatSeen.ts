import { useSyncExternalStore } from "react";

/**
 * WHEN THIS BROWSER LAST SAW A GROUP'S CHAT, for the Chat tab's dot: the
 * newest message's `createdAt` as it stood when the thread was last in view, per
 * conversation id. A member reading along has no seat and so no read marker
 * on the server; this is theirs, kept per browser in localStorage as
 * the side menu's folds are (menuFolds.ts). Never seen (or storage that
 * cannot be read) is `null`, which counts every message as new.
 *
 * Read after hydration: the server snapshot is `undefined`, "not known yet",
 * and draws no dot, so the first paint matches the server's.
 */
const KEY = "theta.groupChatSeen";
/** The most chats kept; the one seen longest ago goes first. */
const MAX_CHATS = 100;

/** `[conversation id, newest message seen]`, the chat seen longest ago first (an array: an object's numeric keys keep no order). */
type Seen = [number, string][];

let memory: string | null = null;
const listeners = new Set<() => void>();

function read(): string {
  if (memory !== null) return memory;
  try {
    return localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}

function parse(raw: string): Seen {
  try {
    const v: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(v)
      ? v.filter((e): e is [number, string] => Array.isArray(e) && typeof e[0] === "number" && typeof e[1] === "string")
      : [];
  } catch {
    return [];
  }
}

/** Another tab of this browser marked a chat seen: its dot goes here too. */
function onStorage(e: StorageEvent) {
  if (e.key !== KEY) return;
  memory = null;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) window.addEventListener("storage", onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
}

/**
 * The chat has been seen up to the message sent at `at`. Never moves back, and
 * each look makes it the chat seen last, so a quiet chat that is read now and
 * then is not the one the list lets go of.
 */
export function markGroupChatSeen(conversationId: number, at: string) {
  const seen = parse(read());
  const before = seen.find(([id]) => id === conversationId)?.[1];
  const behind = before !== undefined && Date.parse(before) >= Date.parse(at);
  if (behind && seen[seen.length - 1]?.[0] === conversationId) return;
  const entry: [number, string] = [conversationId, behind ? before : at];
  const kept: Seen = [...seen.filter(([id]) => id !== conversationId), entry].slice(-MAX_CHATS);
  const raw = JSON.stringify(kept);
  try {
    localStorage.setItem(KEY, raw);
    memory = null;
  } catch {
    memory = raw; // Held for this tab.
  }
  for (const listener of listeners) listener();
}

/** When the chat was last seen: `null` never, `undefined` not known yet (the server's render). */
export function useGroupChatSeen(conversationId: number): string | null | undefined {
  const raw = useSyncExternalStore(subscribe, read, () => undefined);
  if (raw === undefined) return undefined;
  return parse(raw).find(([id]) => id === conversationId)?.[1] ?? null;
}
