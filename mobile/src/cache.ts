import { dehydrate, hydrate, QueryClient, type DehydratedState, type Query } from "@tanstack/react-query";
import { File, Paths } from "expo-file-system";
import { AppState } from "react-native";

import { isFeedPrompt, isNewestFeed, isGroup, isInbox, isPostDetail, isProfile, isThread, kept, trimForDisk, type Key } from "./cachePolicy";
import { forgetDrafts } from "./comments/drafts";
import { FIXTURES } from "./config";
import { forgetRequestAnswers } from "./contacts/answers";
import { forgetInboxPaging } from "./dm/inbox";
import { forgetImageRatios } from "./post/blocks";
import { forgetReadMarks } from "./post/hooks";
import { forgetFiledReports } from "./report/routes";
import { forgetEventFilters } from "./events/filterStore";

/**
 * THE APP'S QUERY CACHE, AND WHAT OF IT SURVIVES A COLD START (spec 2026-09-24
 * §1 Other "Cold start").
 *
 * Stored as ONE JSON file in the caches directory (expo-file-system), not in a
 * key-value store: the whole snapshot is a single blob written every few
 * seconds and read once, and a file does that with a module the app already
 * ships — expo-sqlite/kv-store would be a new native module for one key.
 * Caches, not documents: iOS does not back it up, and the OS may purge it,
 * which only costs one cold start its instant first frame. Drafts live there
 * too, for the same reasons. Reads are synchronous, so the cache is hydrated
 * before the first render and the feed's first frame is the cached one.
 *
 * WHAT IS KEPT — small on purpose, because it is parsed before the first
 * frame: the feed's FIRST page, and what its banner and cards were decided
 * on (src/screens/FeedPrompts.tsx); the few most recently used group queries
 * (keys starting `["group"]`, an infinite one cut to its first page); the few
 * most recently opened posts with the start of their threads (`["post",
 * "detail" | "comments"]`); the top of Beskeder's inbox; the member's own
 * profile (`["user", id]`, the Profil tab). Never a comment
 * still on its way (a negative id).
 * A snapshot over MAX_BYTES falls back to the feed alone, or is not written.
 * Nothing older than MAX_AGE, and nothing of another user: the snapshot names
 * whose it is. Signed media URLs in it may have expired by then: an image cell
 * draws its surface colour until the refetch brings a fresh URL (expo-image
 * draws nothing on a failed load).
 *
 * WHEN IT IS WRITTEN: after a query the snapshot keeps got NEW data (a poll
 * that changed nothing hands back the same reference and does not count), at
 * most every THROTTLE_MS, and at once when the app leaves the foreground.
 *
 * OFFLINE (OSO-1068): with the signed-in member's `/me` kept too (ME), a
 * launch without a network opens on all of this instead of "Ingen
 * forbindelse" (src/auth/AuthProvider.tsx). A conversation's newest messages
 * are kept for the RECENT_CONVERSATIONS last opened, one file each — read when
 * the thread opens, not before the first frame (keepMessages, readMessages).
 *
 * Not in fixture mode: fixture data is made at launch, and `pnpm web` has no
 * file system.
 */

export const queryClient = new QueryClient({
  // gcTime: a post opened a while ago must still be in memory when the snapshot is taken.
  defaultOptions: { queries: { staleTime: 2000, gcTime: 30 * 60_000 } },
});

const CACHE = "query-cache";
/** The MitID flow under way (src/settings/mitid.ts): it must survive a cold start, and not a sign-out. */
export const MITID_FLOW = "mitid-flow";
/** The MitID states whose code went to the server (src/settings/mitid.ts `taken`): a cold start must not send one again. */
export const MITID_TAKEN = "mitid-taken";
/** Each member's recent searches (src/search/SearchScreen.tsx) are `${RECENT_SEARCHES}{id}`. */
export const RECENT_SEARCHES = "recent-searches-";
/** The signed-in member's last `/me`: what a launch without a network opens with. */
export const ME = "me";
/** A conversation's messages are `${MESSAGES}{id}`, and `${MESSAGES}index` the ids, the last opened first. */
const MESSAGES = "dm-messages-";
const RECENT_CONVERSATIONS = 12;
const CONVERSATION_MESSAGES = 40;
const MAX_AGE = 3 * 24 * 60 * 60_000;
const RECENT_GROUPS = 4;
const RECENT_POSTS = 3;
const MAX_BYTES = 400_000;
const THROTTLE_MS = 15_000;

type Snapshot = { at: number; userId: number; state: DehydratedState };

function file(name: string) {
  return new File(Paths.cache, `theta-${name}.json`);
}

export function readStored<T>(name: string): T | null {
  if (FIXTURES) return null;
  try {
    const f = file(name);
    return f.exists ? (JSON.parse(f.textSync()) as T) : null;
  } catch {
    return null;
  }
}

export function writeStored(name: string, value: unknown) {
  if (FIXTURES) return;
  writeText(name, JSON.stringify(value));
}

function writeText(name: string, text: string) {
  try {
    const f = file(name);
    if (!f.exists) f.create();
    f.write(text);
  } catch {
    // A full disk costs the next cold start its cached frame, nothing more.
  }
}

function removeStored(name: string) {
  try {
    const f = file(name);
    if (f.exists) f.delete();
  } catch {
    // Nothing there, or nothing we can do.
  }
}

function snapshot(feedOnly: boolean, userId: number): DehydratedState {
  const ok = (q: Query) => q.state.status === "success" && q.state.data !== undefined;
  const all = queryClient.getQueryCache().getAll().filter(ok);
  const newest = (match: (k: Key) => boolean, n: number) =>
    all
      .filter((q) => match(q.queryKey))
      .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt)
      .slice(0, n);
  const posts = new Set(newest(isPostDetail, RECENT_POSTS).map((q) => q.queryKey[2]));
  const keep = new Set(
    feedOnly
      ? []
      : [
          ...newest(isGroup, RECENT_GROUPS),
          ...all.filter((q) => (isPostDetail(q.queryKey) || isThread(q.queryKey)) && posts.has(q.queryKey[2])),
          ...all.filter((q) => isInbox(q.queryKey) || (isProfile(q.queryKey) && q.queryKey[1] === userId)),
        ].map((q) => q.queryHash),
  );
  const state = dehydrate(queryClient, { shouldDehydrateQuery: (q) => ok(q) && (isNewestFeed(q.queryKey) || isFeedPrompt(q.queryKey) || keep.has(q.queryHash)) });
  return { ...state, queries: state.queries.map((q) => ({ ...q, state: { ...q.state, data: trimForDisk(q.queryKey, q.state.data) } })) };
}

function save(userId: number) {
  const at = Date.now();
  for (const feedOnly of [false, true]) {
    const text = JSON.stringify({ at, userId, state: snapshot(feedOnly, userId) } satisfies Snapshot);
    if (text.length <= MAX_BYTES) return writeText(CACHE, text);
  }
  removeStored(CACHE);
}

let restoredFor: number | null = null;

/** Before the first render of a session: the last snapshot, if it is this user's and recent enough. */
export function restoreQueryCache(userId: number | null) {
  if (userId === null || restoredFor === userId) return;
  restoredFor = userId;
  const saved = readStored<Snapshot>(CACHE);
  if (!saved) return;
  if (saved.userId !== userId || Date.now() - saved.at > MAX_AGE) return removeStored(CACHE);
  hydrate(queryClient, saved.state);
}

/** Keeps the snapshot current for `userId` (see the header); returns the unsubscribe. */
export function persistQueryCache(userId: number | null): () => void {
  if (FIXTURES || userId === null) return () => {};
  let dirty = false;
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const seen = new WeakMap<Query, unknown>();
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!dirty) return;
    dirty = false;
    last = Date.now();
    save(userId);
  };
  const unsubscribe = queryClient.getQueryCache().subscribe((e) => {
    if (e.type !== "updated" || e.action.type !== "success" || !kept(e.query.queryKey)) return;
    const data = e.query.state.data;
    if (seen.get(e.query) === data) return;
    seen.set(e.query, data);
    dirty = true;
    timer ??= setTimeout(flush, Math.max(0, last + THROTTLE_MS - Date.now()));
  });
  const app = AppState.addEventListener("change", (s) => {
    if (s !== "active") flush();
  });
  return () => {
    unsubscribe();
    app.remove();
    if (timer) clearTimeout(timer);
  };
}

/**
 * THE CONTACT BOOK (OSO-2363, Kontakter R15): the member's contacts as
 * `GET /me/contacts` last listed them, so every people list can show them at
 * the first keystroke of a cold start, before any answer (src/contacts/book.ts).
 * Its own file, not the snapshot: a few thousand contacts would take the
 * snapshot's whole MAX_BYTES from the feed. Read once, on the first list that
 * asks, not before the first frame. Kept CONTACT_BOOK_MAX_AGE, longer than the
 * snapshot: contacts change seldom, and every list checks them against the
 * server's answer anyway.
 */
const CONTACT_BOOK = "contact-book";
const CONTACT_BOOK_MAX_AGE = 30 * 24 * 60 * 60_000;
type KeptContacts = { at: number; userId: number; contacts: unknown[] };
let contactBookRead: { userId: number; contacts: unknown[] | null } | null = null;

/** The member's contacts as last kept, or null: none kept, another member's, or too old. */
export function readContactBook<T>(): T[] | null {
  if (restoredFor === null) return null;
  if (contactBookRead?.userId !== restoredFor) {
    const saved = readStored<KeptContacts>(CONTACT_BOOK);
    const usable = saved && saved.userId === restoredFor && Date.now() - saved.at <= CONTACT_BOOK_MAX_AGE && Array.isArray(saved.contacts);
    contactBookRead = { userId: restoredFor, contacts: usable ? saved.contacts : null };
  }
  return contactBookRead.contacts as T[] | null;
}

/** Keeps the member's contacts for the next cold start. */
export function keepContactBook(contacts: unknown[]) {
  if (restoredFor === null) return;
  contactBookRead = { userId: restoredFor, contacts };
  writeStored(CONTACT_BOOK, { at: Date.now(), userId: restoredFor, contacts } satisfies KeptContacts);
}

type KeptMessages = { at: number; userId: number; messages: unknown[] };

/** A conversation's newest messages as last seen, if they are this member's and recent enough. */
export function readMessages<T>(conversationId: number): T[] | null {
  if (restoredFor === null) return null;
  const saved = readStored<KeptMessages>(`${MESSAGES}${conversationId}`);
  if (!saved || saved.userId !== restoredFor || Date.now() - saved.at > MAX_AGE || !Array.isArray(saved.messages)) return null;
  return saved.messages as T[];
}

/** Keeps a conversation's newest messages (oldest first), and forgets the conversations opened longest ago. */
export function keepMessages(conversationId: number, messages: unknown[]) {
  if (restoredFor === null) return;
  writeStored(`${MESSAGES}${conversationId}`, { at: Date.now(), userId: restoredFor, messages: messages.slice(-CONVERSATION_MESSAGES) } satisfies KeptMessages);
  const index = readStored<unknown>(`${MESSAGES}index`);
  const ids = [conversationId, ...(Array.isArray(index) ? index.filter((id) => id !== conversationId) : [])];
  for (const id of ids.slice(RECENT_CONVERSATIONS)) removeStored(`${MESSAGES}${id}`);
  writeStored(`${MESSAGES}index`, ids.slice(0, RECENT_CONVERSATIONS));
}

/** A conversation the server no longer shows this member: its kept messages go. */
export function forgetMessages(conversationId: number) {
  removeStored(`${MESSAGES}${conversationId}`);
}

/**
 * Every signed-out moment — logout, an expired session, a deleted account, a
 * launch without a session: nothing of the last user may be drawn for the
 * next one — not in memory, not on disk (the cache and the comment drafts),
 * and no read mark of theirs is sent later.
 */
export function forgetEverything() {
  queryClient.clear();
  forgetDrafts();
  forgetReadMarks();
  forgetImageRatios();
  forgetInboxPaging();
  forgetFiledReports();
  forgetRequestAnswers();
  forgetEventFilters();
  restoredFor = null;
  contactBookRead = null;
  removeStored(CACHE);
  removeStored(CONTACT_BOOK);
  removeStored("drafts");
  removeStored(MITID_FLOW);
  removeStored(MITID_TAKEN);
  removeStored(ME);
  // Recent searches (src/search/SearchScreen.tsx), every member's on this phone, and the kept conversations.
  try {
    for (const f of Paths.cache.list()) if (f instanceof File && [RECENT_SEARCHES, MESSAGES].some((p) => f.name.startsWith(`theta-${p}`))) f.delete();
  } catch {
    // Nothing there, or nothing we can do.
  }
}
