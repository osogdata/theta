import { gateBlocksAdding } from "../verification/gate";
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";

import { forgetMessages, keepMessages, readMessages } from "../cache";
import type { Api } from "./api";
import { useAuthMaybe } from "../auth/AuthProvider";
import { ApiError } from "./transport";
import { isMuted } from "./format";
import { pagingOf, pollHead, readNext } from "./inbox";
import type { Attachment, Conversation, Message, MessageReaction, MessageSearchHit } from "./types";
import { MESSAGE_SEARCH_MIN, searchWords } from "../../../next-app/lib/messageSearch";
import type { AttachmentInput } from "./attachments";

export const ApiContext = createContext<Api | null>(null);

/**
 * Focused (the screen is on top of its stack AND its tab is the one on
 * screen — router focus covers both) AND the app is in front.
 */
export function useOnScreen(focused: boolean): boolean {
  const appActive = useAppActive();
  return focused && appActive;
}

/**
 * The dock's badges are `/me`'s, which polls every 15 s (OSO-1441). A list on
 * screen (Beskeder, Notifikationer) reads `/me` again on arriving, and
 * whenever its own poll changes `unread`, the number its badge counts (unread
 * rows), so the badge does not wait out its interval.
 */
export function useBadgeFollows(onScreen: boolean, unread: number | undefined) {
  const refreshMe = useAuthMaybe()?.refreshMe;
  const last = useRef(unread);
  useEffect(() => {
    if (onScreen) void refreshMe?.();
  }, [onScreen, refreshMe]);
  useEffect(() => {
    const before = last.current;
    last.current = unread;
    if (onScreen && before !== undefined && unread !== undefined && before !== unread) void refreshMe?.();
  }, [onScreen, unread, refreshMe]);
}

/**
 * ONE MESSAGE TO ONE PERSON, without opening the thread: into the one the two
 * of you have, or a new one (a request the other side accepts — the server's
 * gate). The Del sheet's "Send som besked" (OSO-930), as the web's `useMessagePerson`.
 */
export async function messagePerson(api: Api, userId: number, text: string): Promise<void> {
  const { conversationId } = (await api.messaging(userId)).data;
  if (conversationId != null) await api.send(conversationId, text);
  else await api.createConversation([userId], text);
}

export function useApi(): Api {
  const api = useContext(ApiContext);
  if (!api) throw new Error("ApiContext missing");
  return api;
}

export const isSignedOut = (e: unknown) => e instanceof ApiError && e.status === 401;

function useAppActive(): boolean {
  const [active, setActive] = useState(AppState.currentState === "active");
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => setActive(s === "active"));
    return () => sub.remove();
  }, []);
  return active;
}

export const conversationsKey = ["dm", "conversations"] as const;
const DEFAULT_POLL_MS = 5000;

/**
 * The inbox (accepted + requests in one list, like the API), polled with
 * `ifChanged` while `enabled` — the list screen passes its focus. The shell
 * also invalidates it whenever /me's unread counts move (OSO-986), so the row
 * is there as soon as the dock's badge is.
 *
 * PAGED, AND STILL ONE ARRAY (OSO-1280). The poll reads the first page and
 * `loadMore` appends the next (`withHead`, `withOlder`), so the cache stays the
 * plain `Conversation[]` the patches, a thread's first frame, Ny besked's
 * suggestions and the cold-start snapshot all read. Ulæste and the name
 * search are the server's filters (`unreadOnly`, `q`): each its own list under
 * `conversationsKey`, the same shape, so a patch reaches it too.
 */
export function useConversations(focused: boolean, filter: { unreadOnly?: boolean; q?: string } = {}) {
  const api = useApi();
  const qc = useQueryClient();
  const onScreen = useOnScreen(focused);
  const unreadOnly = !!filter.unreadOnly;
  const q = filter.q?.trim() ?? "";
  const filtered = unreadOnly || q !== "";
  const key = useMemo(() => (filtered ? [...conversationsKey, "filter", unreadOnly, q] : conversationsKey), [filtered, unreadOnly, q]);
  const params = useMemo(() => ({ ...(unreadOnly ? { unreadOnly: "true" as const } : {}), ...(q ? { q } : {}) }), [unreadOnly, q]);
  // The list's paging is the list's, shared by every screen on it (`pagingOf`, dm/inbox.ts).
  const id = JSON.stringify(key);
  const pollMs = useRef(DEFAULT_POLL_MS);
  const [loadingMore, setLoadingMore] = useState(false);
  const cache = useMemo(
    () => ({ get: () => qc.getQueryData<Conversation[]>(key), set: (rows: Conversation[]) => void qc.setQueryData(key, rows) }),
    [qc, key],
  );
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      pollHead(
        id,
        cache,
        async (ifChanged) => {
          const res = await api.conversations({ ...params, ...(ifChanged ? { ifChanged } : {}) });
          if (res.meta.pollAfterMs) pollMs.current = res.meta.pollAfterMs;
          return res;
        },
        signal,
      ),
    // A new search or filter keeps the list on screen until its answer comes.
    placeholderData: keepPreviousData,
    refetchInterval: onScreen ? () => pollMs.current : false,
    retry: (n, e) => !isSignedOut(e) && n < 2,
  });
  // `/me`'s count: unread conversations, a muted one not among them.
  useBadgeFollows(onScreen, query.data?.filter((c) => !isMuted(c) && (c.unreadCount > 0 || c.hasUnseenActivity)).length);
  const loadMore = useCallback(async () => {
    if (!pagingOf(id).next || loadingMore) return;
    setLoadingMore(true);
    try {
      await readNext(id, cache, (cursor) => api.conversations({ ...params, cursor }));
    } catch {
      // Offline or failed: the next time the list reaches its end tries again.
    } finally {
      setLoadingMore(false);
    }
  }, [api, cache, id, params, loadingMore]);
  return { ...query, loadMore, loadingMore, hasMore: !!pagingOf(id).next };
}

/** Every message search; a message sent, edited or deleted invalidates it. */
const MESSAGE_SEARCH_KEY = ["dm", "message-search"] as const;

/**
 * SEARCH IN MESSAGE TEXT (OSO-815): the viewer's messages holding `q`, newest
 * first. The server looks through a bounded stretch per ask; `searchFurther`
 * asks for the next stretch ("Søg længere tilbage"), never by itself. Not
 * polled, and not kept for offline: a result is read fresh each time.
 */
export function useMessageSearch(q: string, enabled = true) {
  const api = useApi();
  const words = searchWords(q);
  const on = enabled && words.length >= MESSAGE_SEARCH_MIN;
  const query = useInfiniteQuery({
    queryKey: [...MESSAGE_SEARCH_KEY, words],
    queryFn: async ({ pageParam }) => {
      const res = await api.searchMessages(words, pageParam);
      return { hits: res.data ?? [], next: res.page?.nextCursor ?? null };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next ?? undefined,
    enabled: on,
    // Always asked afresh: a message just sent or received must be findable.
    staleTime: 0,
    gcTime: 60_000,
    retry: (n, e) => !isSignedOut(e) && n < 1,
  });
  const hits: MessageSearchHit[] = useMemo(() => query.data?.pages.flatMap((p) => p.hits) ?? [], [query.data]);
  return {
    on,
    hits,
    loading: on && query.isLoading,
    error: on ? query.error : null,
    /** "Søg længere tilbage" failed: said above the button, which tries again. */
    furtherFailed: on && query.isFetchNextPageError,
    hasMore: !!query.hasNextPage,
    searchingFurther: query.isFetchingNextPage,
    searchFurther: () => void query.fetchNextPage(),
    retry: () => void query.refetch(),
  };
}

/** `refetchMs`: poll — the group header's unread badge, which nothing else refreshes. */
export function useConversation(id: number, options: { refetchMs?: number } = {}) {
  const api = useApi();
  const qc = useQueryClient();
  return useQuery({
    queryKey: ["dm", "conversation", id],
    queryFn: async () => (await api.conversation(id)).data,
    enabled: id > 0,
    refetchInterval: options.refetchMs ?? false,
    // The row we came from is a good first frame — data, not a placeholder, so
    // it stays when the read fails (offline, OSO-1068); stale, so it is read at once.
    initialData: () =>
      qc.getQueriesData<Conversation[]>({ queryKey: conversationsKey }).flatMap(([, list]) => list ?? []).find((c) => c.id === id),
    initialDataUpdatedAt: 0,
  });
}

/** Patch one conversation in the cached inbox, e.g. after mark-read. */
export function usePatchConversation() {
  const qc = useQueryClient();
  return useCallback(
    (id: number, patch: Partial<Conversation> | null) => {
      // Every inbox list: the whole one and a search's or Ulæste's.
      qc.setQueriesData<Conversation[]>({ queryKey: conversationsKey }, (list) =>
        list && (patch === null ? list.filter((c) => c.id !== id) : list.map((c) => (c.id === id ? { ...c, ...patch } : c))),
      );
      qc.setQueryData<Conversation>(["dm", "conversation", id], (c) => (c && patch ? { ...c, ...patch } : c));
      // Gone from the inbox (left, declined, blocked): "Send besked" and Ny
      // besked must ask again which conversation there is with these people.
      if (patch === null) qc.invalidateQueries({ queryKey: ["dm", "messaging"] });
    },
    [qc],
  );
}

/**
 * A GROUP'S OWN CHAT, JOINED OR LEFT (group chat opt-in): the server answers
 * the conversation as it now is — seated, or the preview — which goes in the
 * cache, so the thread turns into it where it stands. Joined it is in the
 * inbox, left it is not; the group page's `joined` (its Chat tab's badge) is
 * read again, by slug and by number (`groupChatKey`, kept here as its value:
 * group/hooks imports this file), and the dock's count with /me.
 */
function useGroupChatSeat(write: (api: Api, id: number) => Promise<Conversation>) {
  const api = useApi();
  const qc = useQueryClient();
  const patchConversation = usePatchConversation();
  const refreshMe = useAuthMaybe()?.refreshMe;
  return useCallback(
    async (id: number) => {
      const c = await write(api, id);
      if (c.preview) patchConversation(id, null);
      else void qc.invalidateQueries({ queryKey: conversationsKey });
      qc.setQueryData<Conversation>(["dm", "conversation", id], c);
      if (c.group) for (const ref of new Set([c.group.slug, String(c.group.id)])) void qc.invalidateQueries({ queryKey: ["group", ref, "chat"] });
      void refreshMe?.();
      return c;
    },
    [api, qc, patchConversation, refreshMe, write],
  );
}

const join = (api: Api, id: number) => api.joinGroupChat(id);
const leave = (api: Api, id: number) => api.leaveGroupChat(id);

/** "Deltag i chatten": the seat, from the preview. Throws when refused. */
export function useJoinGroupChat() {
  return useGroupChatSeat(join);
}

/** "Forlad chatten": back to the preview, in one press. Throws when refused. */
export function useLeaveGroupChat() {
  return useGroupChatSeat(leave);
}

// ---------------------------------------------------------------------------
// A thread

const PAGE = 40;
/** The poll re-reads this many of the newest messages, so edits, deletions
    and other people's reactions in recent history arrive too. */
const WINDOW = 60;

export type PendingMessage = {
  tempId: string;
  body: string;
  replyTo: Message | null;
  /** What the write sends: the uploads, with each picture's description (OSO-1339). */
  attachments: AttachmentInput[];
  /** The attached pictures from the phone, drawn as the sent message draws them while it is on its way (OSO-1447). */
  previews: Attachment[];
  createdAt: string;
  failed: boolean;
};

type ThreadState = {
  messages: Message[];
  /** The server has answered the first read (or failed it) — kept messages may be on screen before. */
  loaded: boolean;
  hasOlder: boolean;
  loadingOlder: boolean;
  /** The last older page failed: a search's seek stops rather than asking again in a loop. */
  olderFailed: boolean;
  /**
   * Opened at a found message (`around`): newer messages than these are not
   * loaded yet. They load as the reader scrolls down; the poll waits until the
   * newest are there, and "to newest" or a send goes straight to them.
   */
  hasNewer: boolean;
  loadingNewer: boolean;
  error: unknown;
};

/** How many messages either side of a found message are read first. */
const AROUND = 20;

const byId = (a: Message, b: Message) => a.id - b.id;

/** The same message, to the letter: its media links too (signed alike for an hour, `sign-url.ts`). */
const sameMessage = (a: Message, b: Message) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * The thread with `incoming` laid over it. A message that did not change keeps
 * its object, and the list its array when nothing did: a poll answers with the
 * whole window as soon as anything in it changes, and new objects for all of
 * it drew every bubble again — a stall of ~400 ms in a chat full of sound
 * clips, every few seconds (Thea, 2026-12-03).
 */
function merge(current: Message[], incoming: Message[]): Message[] {
  const map = new Map(current.map((m) => [m.id, m]));
  let changed = false;
  for (const m of incoming) {
    const old = map.get(m.id);
    if (old && sameMessage(old, m)) continue;
    map.set(m.id, m);
    changed = true;
  }
  if (!changed && map.size === current.length) return current;
  return [...map.values()].sort(byId);
}

/** The posts of a thread's cards (OSO-1610), as the server sent them: see `useThread`. */
const cardsKey = (conversationId: number) => ["dm", "cards", conversationId] as const;
/** The feed row's shape (`PostCard`), as a card's message embeds it. */
type CardPost = NonNullable<Message["post"]>;
const cardPosts = (rows: Message[]): CardPost[] => rows.flatMap((m) => (m.post ? [m.post] : []));

/** `around`: a message to open at (a search result), instead of at the newest. */
export function useThread(conversationId: number, focused: boolean, around?: number) {
  const api = useApi();
  const qc = useQueryClient();
  const onScreen = useOnScreen(focused);
  // Opened before (src/cache.ts): its newest messages as last seen, at once — and without a network (OSO-1068).
  const [state, setState] = useState<ThreadState>(() => {
    // At a found message, the newest kept ones are no help: it starts empty, under its loader.
    const kept = around ? [] : (readMessages<Message>(conversationId) ?? []);
    return { messages: kept, loaded: false, hasOlder: kept.length >= PAGE, loadingOlder: false, olderFailed: false, hasNewer: false, loadingNewer: false, error: null };
  });
  const stateRef = useRef(state);
  stateRef.current = state;
  const [pending, setPending] = useState<PendingMessage[]>([]);
  const messagesRef = useRef<Message[]>([]);
  messagesRef.current = state.messages;

  /**
   * A CARD'S POST IS ALSO IN THE QUERY CACHE (OSO-1610), as a plain array of
   * the API's rows: that is where a reaction, an answer to an event and the
   * post screen's read mark are written (post/hooks.ts: the post is found by
   * its shape, in any query), and the thread's own messages are not there.
   * Each answer from the server puts its cards' posts in; the messages go out
   * with the cached post in place of the one they came with, so a card shows
   * what the reader just did, here or on the post's own page. A card whose
   * post is no longer there was hidden or deleted by the reader a moment ago
   * (`dropPostEverywhere`): it goes at once, before the poll says the same.
   */
  const { data: cards } = useQuery<CardPost[]>({
    queryKey: cardsKey(conversationId),
    // Never read from the server by itself (the thread's poll brings them): asked again, it is what it holds.
    queryFn: () => qc.getQueryData<CardPost[]>(cardsKey(conversationId)) ?? cardPosts(messagesRef.current),
    initialData: () => cardPosts(state.messages),
    staleTime: Infinity,
  });
  const keepCards = useCallback(
    (rows: Message[]) => {
      const fresh = cardPosts(rows);
      if (fresh.length === 0) return;
      const ids = new Set<number>(fresh.map((p) => p.id));
      qc.setQueryData<CardPost[]>(cardsKey(conversationId), (old = []) => [...old.filter((p) => !ids.has(p.id)), ...fresh]);
    },
    [qc, conversationId],
  );
  const messages = useMemo(() => {
    if (!state.messages.some((m) => m.post)) return state.messages;
    const live = new Map<number, CardPost>(cards.map((p) => [p.id, p]));
    return state.messages.flatMap((m) => {
      if (!m.post) return [m];
      const post = live.get(m.post.id);
      return post ? [post === m.post ? m : { ...m, post }] : [];
    });
  }, [state.messages, cards]);
  // The poll's window and its ifChanged state; a new anchor resets the state.
  const windowRef = useRef<{ anchor: number; state?: string }>({ anchor: 0 });
  const pollMs = useRef(3000);
  // When the thread was last read (answered or failed): the next poll is due
  // an interval after it. And the newest poll's number: an older one that
  // lands after it — one left in flight when the screen went away — is dropped.
  const readAt = useRef(0);
  const pollSeq = useRef(0);
  // Until the newest page has been read once, the poll reads it again instead:
  // the poll only reaches forward from what is already on screen.
  const read = useRef(false);

  // Opened at a found message: the messages either side of it, read once.
  const aroundRef = useRef(around);
  const loadAround = useCallback(
    async (at: number) => {
      try {
        const [older, newer] = await Promise.all([
          // Up to and with the message itself, and the ones after it.
          api.messages(conversationId, { before: at + 1, limit: AROUND }),
          api.messages(conversationId, { after: at, limit: AROUND }),
        ]);
        const before = older.data ?? [];
        const after = newer.data ?? [];
        keepCards([...before, ...after]);
        setState((s) => ({
          ...s,
          messages: merge([], [...before, ...after]),
          loaded: true,
          hasOlder: before.length >= AROUND,
          hasNewer: after.length >= AROUND,
          error: null,
        }));
        aroundRef.current = undefined;
        // Already at the newest: the thread goes on as one opened normally.
        if (after.length < AROUND) read.current = true;
      } catch (error) {
        setState((s) => ({ ...s, loaded: true, error }));
      } finally {
        readAt.current = Date.now();
      }
    },
    [api, conversationId, keepCards],
  );

  const load = useCallback(async () => {
    // Read around it until that read succeeds: a failed one is tried again by
    // the next poll, not swapped for the newest messages without a word.
    if (aroundRef.current) return loadAround(aroundRef.current);
    try {
      const res = await api.messages(conversationId, { limit: PAGE });
      const rows = res.data ?? [];
      read.current = true;
      keepCards(rows);
      setState((s) => {
        // Kept messages a whole page behind (src/cache.ts): the page replaces
        // them, or the messages between would never be read.
        const last = s.messages[s.messages.length - 1];
        const behind = rows.length >= PAGE && !!last && rows.every((m) => m.id > last.id);
        // Away from the newest (opened at a found message): the newest page replaces what is there.
        const replace = behind || s.hasNewer;
        return {
          ...s,
          messages: merge(replace ? [] : s.messages, rows),
          loaded: true,
          hasOlder: replace ? rows.length >= PAGE : s.hasOlder || rows.length >= PAGE,
          hasNewer: false,
          loadingNewer: false,
          error: null,
        };
      });
    } catch (error) {
      // Not yours to read any more (removed, deleted): what was kept goes too.
      const refused = error instanceof ApiError && (error.status === 403 || error.status === 404);
      if (refused) forgetMessages(conversationId);
      setState((s) => ({ ...s, messages: refused ? [] : s.messages, loaded: true, error }));
    } finally {
      readAt.current = Date.now();
    }
  }, [api, conversationId, keepCards]);

  useEffect(() => {
    load();
  }, [load]);

  // Only what the server has answered: kept messages shown again are not new, and must still expire.
  // A card is kept with its post as last drawn: offline, it is the card (OSO-1610).
  // Not while away from the newest: what is kept is the newest messages, for the next opening.
  useEffect(() => {
    if (state.loaded && !state.error && !state.hasNewer && messages.length > 0) keepMessages(conversationId, messages);
  }, [conversationId, state.loaded, state.error, state.hasNewer, messages]);

  const poll = useCallback(async () => {
    const list = messagesRef.current;
    const anchorIndex = Math.max(0, list.length - WINDOW) - 1;
    const anchor = anchorIndex >= 0 ? list[anchorIndex].id : list.length ? list[0].id - 1 : 0;
    if (windowRef.current.anchor !== anchor) windowRef.current = { anchor };
    const seq = ++pollSeq.current;
    try {
      const res = await api.messages(conversationId, {
        after: anchor,
        limit: 100,
        ...(windowRef.current.state ? { ifChanged: windowRef.current.state } : {}),
      });
      if (seq !== pollSeq.current) return;
      if (res.meta.pollAfterMs) pollMs.current = res.meta.pollAfterMs;
      windowRef.current.state = res.meta.state;
      if (res.meta.unchanged || !res.data) {
        // An answer all the same: a failure before it is over.
        setState((s) => (s.error ? { ...s, error: null } : s));
        return;
      }
      const rows = res.data;
      keepCards(rows);
      setState((s) => {
        // A message inside the window that the server no longer returns was deleted.
        const returned = new Set(rows.map((m) => m.id));
        const complete = rows.length < 100;
        const kept = s.messages.filter((m) => m.id <= anchor || returned.has(m.id) || !complete);
        // Nothing changed: the array on screen stays, so nothing is drawn or stored again.
        const merged = merge(kept, rows);
        return { ...s, messages: merged === kept && kept.length === s.messages.length ? s.messages : merged, error: null };
      });
    } catch (error) {
      if (seq === pollSeq.current) setState((s) => ({ ...s, error }));
    } finally {
      if (seq === pollSeq.current) readAt.current = Date.now();
    }
  }, [api, conversationId, keepCards]);

  useEffect(() => {
    // Away from the newest there is nothing on screen for the poll to keep fresh.
    if (!onScreen || !state.loaded || state.hasNewer) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      await (read.current ? poll() : load());
      if (!stopped) timer = setTimeout(tick, pollMs.current);
    };
    // Due an interval after the last read, so a thread come back to — from the
    // background, or a DM push opening it again — reads at once (OSO-986).
    timer = setTimeout(tick, Math.max(0, pollMs.current - (Date.now() - readAt.current)));
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [onScreen, state.loaded, state.hasNewer, poll, load]);

  const loadOlder = useCallback(async () => {
    const first = messagesRef.current[0];
    if (!first) return;
    setState((s) => (s.loadingOlder || !s.hasOlder ? s : { ...s, loadingOlder: true, olderFailed: false }));
    try {
      const res = await api.messages(conversationId, { before: first.id, limit: PAGE });
      const rows = res.data ?? [];
      keepCards(rows);
      setState((s) => ({ ...s, messages: merge(s.messages, rows), hasOlder: rows.length >= PAGE, loadingOlder: false, olderFailed: false }));
    } catch {
      setState((s) => ({ ...s, loadingOlder: false, olderFailed: true }));
    }
  }, [api, conversationId, keepCards]);

  // Scrolled down toward the newest, from a found message.
  const loadNewer = useCallback(async () => {
    const last = messagesRef.current[messagesRef.current.length - 1];
    const s0 = stateRef.current;
    if (!last || s0.loadingNewer || !s0.hasNewer) return;
    setState((s) => ({ ...s, loadingNewer: true }));
    try {
      const res = await api.messages(conversationId, { after: last.id, limit: PAGE });
      const rows = res.data ?? [];
      keepCards(rows);
      const reached = rows.length < PAGE;
      if (reached) read.current = true;
      setState((s) => ({ ...s, messages: merge(s.messages, rows), hasNewer: !reached, loadingNewer: false }));
    } catch {
      // Scrolling down again asks again.
      setState((s) => ({ ...s, loadingNewer: false }));
    }
  }, [api, conversationId, keepCards]);

  /** Straight to the newest messages, from a found one: the newest page in place of what is there. */
  const toNewest = useCallback(() => {
    if (!stateRef.current.hasNewer) return;
    read.current = false;
    void load();
  }, [load]);

  /**
   * A write of the reader's own (a send, an edit, a deletion) drops the poll in
   * flight: it read the thread before the write, and landing after it, it
   * would take a sent message out as deleted, put the words from before an
   * edit back, or bring a deleted message back, until the next poll put it
   * right (2026-12-08). The next poll reads again on the window's token.
   */
  const dropPollInFlight = useCallback(() => {
    pollSeq.current++;
  }, []);

  const replaceMessage = useCallback(
    (m: Message) => {
      dropPollInFlight();
      setState((s) => ({ ...s, messages: merge(s.messages, [m]) }));
    },
    [dropPollInFlight],
  );

  const setReactions = useCallback((messageId: number, reactions: MessageReaction[]) => {
    setState((s) => ({ ...s, messages: s.messages.map((m) => (m.id === messageId ? { ...m, reactions } : m)) }));
  }, []);

  const send = useCallback(
    async (body: string, replyTo: Message | null, attach: { attachments: AttachmentInput[]; previews: Attachment[] } = { attachments: [], previews: [] }, retryOf?: string) => {
      const tempId = retryOf ?? `p${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
      const entry: PendingMessage = { tempId, body, replyTo, ...attach, createdAt: new Date().toISOString(), failed: false };
      setPending((p) => (retryOf ? p.map((x) => (x.tempId === retryOf ? entry : x)) : [...p, entry]));
      try {
        // The pending entry's id is the write's key: "prøv igen" reuses it, so a
        // send that landed but lost its answer is replayed, not sent twice.
        const res = await api.send(conversationId, body, replyTo?.id, attach.attachments, `send-${conversationId}-${tempId}`);
        // Sent from a found message: the thread goes to the newest, where it lands.
        if (stateRef.current.hasNewer) await load();
        replaceMessage(res.data);
        setPending((p) => p.filter((x) => x.tempId !== tempId));
        void qc.invalidateQueries({ queryKey: MESSAGE_SEARCH_KEY });
      } catch {
        setPending((p) => p.map((x) => (x.tempId === tempId ? { ...x, failed: true } : x)));
      }
    },
    [api, conversationId, replaceMessage, qc, load],
  );

  const retry = useCallback((p: PendingMessage) => send(p.body, p.replyTo, { attachments: p.attachments, previews: p.previews }, p.tempId), [send]);
  const discard = useCallback((tempId: string) => setPending((p) => p.filter((x) => x.tempId !== tempId)), []);

  // Per message, toggles reach the server one after another in tap order, so
  // the last answer is its final word — a pill's quick double tap and then
  // another is an add and then a remove, and must not overtake it. The
  // optimistic state stands until the last toggle has its answer; a failure
  // falls back to the newest answer the server gave, or to before the first tap.
  const chains = useRef(new Map<number, { tail: Promise<void>; n: number; known: MessageReaction[] }>());
  /** Toggle one emoji on a message, optimistically. */
  const toggleReaction = useCallback(
    (message: Message, emoji: string, url: string | null = null) => {
      const current = messagesRef.current.find((m) => m.id === message.id) ?? message;
      const existing = current.reactions.find((r) => r.emoji === emoji);
      const removing = !!existing?.mine;
      // Read-only until verified (OSO-1577): the sheet, and no optimistic emoji to take back. Taking your own off is allowed.
      if (gateBlocksAdding(!removing)) return Promise.resolve();
      const optimistic = removing
        ? current.reactions.map((r) => (r.emoji === emoji ? { ...r, count: r.count - 1, mine: false } : r)).filter((r) => r.count > 0)
        : existing
          ? current.reactions.map((r) => (r.emoji === emoji ? { ...r, count: r.count + 1, mine: true } : r))
          : [...current.reactions, { emoji, count: 1, mine: true, url }];
      setReactions(message.id, optimistic);
      const chain = chains.current.get(message.id) ?? { tail: Promise.resolve(), n: 0, known: current.reactions };
      chains.current.set(message.id, chain);
      const n = ++chain.n;
      chain.tail = chain.tail.then(async () => {
        try {
          chain.known = (removing ? await api.unreact(message.id, emoji) : await api.react(message.id, emoji)).data.reactions;
        } catch {
          // `known` stays the server's last word.
        }
        if (n === chain.n) {
          chains.current.delete(message.id);
          setReactions(message.id, chain.known);
        }
      });
      return chain.tail;
    },
    [api, setReactions],
  );

  const edit = useCallback(
    async (message: Message, body: string) => {
      // Both rendered forms go: the old ones hold the words being replaced.
      replaceMessage({ ...message, bodyMarkdown: body, bodyHtml: null, bodyBlocks: null, editedAt: new Date().toISOString() });
      try {
        replaceMessage((await api.edit(message.id, body)).data);
        void qc.invalidateQueries({ queryKey: MESSAGE_SEARCH_KEY });
      } catch {
        replaceMessage(message);
      }
    },
    [api, replaceMessage, dropPollInFlight, qc],
  );

  const remove = useCallback(
    async (message: Message) => {
      dropPollInFlight();
      setState((s) => ({ ...s, messages: s.messages.filter((m) => m.id !== message.id) }));
      try {
        await api.remove(message.id);
        dropPollInFlight();
        void qc.invalidateQueries({ queryKey: MESSAGE_SEARCH_KEY });
      } catch {
        replaceMessage(message);
      }
    },
    [api, replaceMessage, dropPollInFlight, qc],
  );

  return { ...state, messages, pending, loadOlder, loadNewer, toNewest, send, retry, discard, toggleReaction, edit, remove, reload: load };
}
