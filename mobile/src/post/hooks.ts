import { gateBlocksAdding } from "../verification/gate";
import { partialMatchKey, useQuery, useQueryClient, type Query, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Platform } from "react-native";

import { REACTION_EMOJI } from "../../../next-app/lib/reactions";
import { useAuthMaybe } from "../auth/AuthProvider";
import { FIXTURES } from "../config";
import type { Api } from "../dm/api";
import { useApi } from "../dm/hooks";
import { ApiError } from "../dm/transport";
import { errorCode } from "../auth/http";
import { refreshUnreadGroups } from "../groups/hooks";
import type { CardPost, Poll, ReactionSummary } from "./types";
import { forgetBaselines } from "../../../next-app/lib/unreadBaseline";
import { allowNamedReactions, mayReactNamed } from "../../../next-app/lib/ownAnonymousPost";
import anonymousAuthor from "../../../next-app/lib/i18n/messages/cAnonymousAuthor";
import { useT } from "../i18n";
import { useConfirm } from "../ui/confirm";
import { useToast } from "../ui/Toast";
import bookmarkMessages from "../i18n/messages/bookmarks";

type CardEvent = NonNullable<CardPost["event"]>;

/** The web's six, in the web's order (next-app/lib/reactions.ts) — 👍 first. */
export const POST_REACTIONS = Object.values(REACTION_EMOJI);
export const LIKE = REACTION_EMOJI.like;

export type QuickReaction = { emoji: string; url: string | null };

/**
 * The long-press bar's six (OSO-820): the reader's most used reactions in the
 * group, as the web's quick bar (EmojiReactionPicker), topped up with the
 * default six so the bar is always six wide. Custom emoji carry their url.
 */
export function quickReactions(used: readonly QuickReaction[] = []): QuickReaction[] {
  const out = used.slice(0, POST_REACTIONS.length).map(({ emoji, url }) => ({ emoji, url }));
  for (const emoji of POST_REACTIONS) {
    if (out.length === POST_REACTIONS.length) break;
    if (!out.some((r) => r.emoji === emoji && !r.url)) out.push({ emoji, url: null });
  }
  return out;
}

/**
 * Fetched when a card mounts, not on the long-press, so the bar never changes
 * under the finger. The key is EmojiPickerSheet's for the same group, so "+"
 * opens on the same answer.
 */
export function useQuickReactions(groupId: number | null): QuickReaction[] {
  const api = useApi();
  // `null`: no group's own emoji (a groupless event's post, OSO-1643), the picker's key for none.
  const ids = groupId === null ? [] : [groupId];
  const q = useQuery({
    queryKey: ["dm", "emojiFrequencies", ids.join(",")],
    queryFn: async () => (await api.emojiFrequencies(ids)).data,
    staleTime: 60_000,
  });
  return useMemo(() => quickReactions(q.data), [q.data]);
}

/**
 * Run something once a closing Modal is gone: iOS refuses to present a modal
 * (a sheet, the share sheet, the post composer) while another is still
 * dismissing. `after(f)` queues it; pass `onDismiss` to the closing Modal.
 * Android has no `onDismiss` (and no such race), so a short timer runs it
 * there — and on iOS too, later, should `onDismiss` never come.
 */
export function useAfterDismiss() {
  const next = useRef<(() => void) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const onDismiss = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const f = next.current;
    next.current = null;
    f?.();
  };
  const after = (f: () => void) => {
    next.current = f;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(onDismiss, Platform.OS === "ios" ? 1000 : 50);
  };
  return { after, onDismiss };
}

/** Who is reading: the session's user; the fixtures' "Jakob" (id 1) in fixture mode. */
export function useSelfId(): number | null {
  const auth = useAuthMaybe();
  if (auth?.state.status === "signedIn") return auth.state.me.id;
  return FIXTURES ? 1 : null;
}

// ---------------------------------------------------------------------------
// One post, many caches

const isSummary = (v: unknown): v is ReactionSummary =>
  typeof v === "object" && v !== null && Array.isArray((v as { counts?: unknown }).counts);

type Rec = Record<string, unknown>;

/** What a `hit` answers to take an element out of the array it is in. */
const DROP = Symbol("drop");

/**
 * A copy of `node` with every object `hit` answers for replaced (or, inside an
 * array, dropped); the same reference when nothing was.
 */
function replaceIn(node: unknown, hit: (r: Rec) => unknown): unknown {
  if (Array.isArray(node)) {
    let changed = false;
    const next: unknown[] = [];
    for (const item of node) {
      const own = item !== null && typeof item === "object" && !Array.isArray(item) ? hit(item as Rec) : undefined;
      if (own === DROP) {
        changed = true;
        continue;
      }
      const u = replaceIn(item, hit);
      if (u !== item) changed = true;
      next.push(u);
    }
    return changed ? next : node;
  }
  if (node === null || typeof node !== "object") return node;
  const replaced = hit(node as Rec);
  // DROP outside an array (a query whose whole document IS the post) leaves it be.
  if (replaced !== undefined && replaced !== DROP) return replaced;
  let changed = false;
  const next: Rec = {};
  for (const [k, v] of Object.entries(node as Rec)) {
    const u = replaceIn(v, hit);
    if (u !== v) changed = true;
    next[k] = u;
  }
  return changed ? next : node;
}

/**
 * Change something wherever it is cached — the feed, a group, the post screen,
 * a thread — without this file knowing any screen's query key (the web's
 * `applyReactionToCaches`). An untouched query is left alone (`undefined`), so
 * its staleTime clock is not reset.
 *
 * THE CONVENTION FOR THE SCREENS: cache the API's rows as they come — `PostCard`,
 * `Post`, `Comment`, `FeedEntry` (`{ sortedAt, post }`), in plain arrays or
 * infinite-query pages — under any key. The card finds its post by SHAPE, so a
 * screen that reshapes rows (or wraps a post in something other than a
 * `FeedEntry`) is one a reaction, a vote or a removal does not reach.
 */
function replaceEverywhere(qc: QueryClient, hit: (r: Rec) => unknown) {
  qc.setQueriesData({}, (data: unknown) => {
    const next = replaceIn(data, hit);
    return next === data ? undefined : next;
  });
}

/** A post or comment row: an id, a `can` and a reaction SUMMARY — which a DM message (an id and a reactions ARRAY) is not. */
const isPostRow = (r: unknown, id: number): boolean =>
  typeof r === "object" && r !== null && (r as Rec).id === id && "can" in r && isSummary((r as Rec).reactions);

/** Does this cached document hold the post or comment anywhere? */
function holdsPost(data: unknown, id: number): boolean {
  let found = false;
  replaceIn(data, (r) => {
    if (!found && isPostRow(r, id)) found = true;
    return undefined;
  });
  return found;
}

/**
 * NO OLDER ANSWER OVER A REACTION (Thea, 2026-11-24: a reaction she took off
 * came back by itself). A group's or a thread's poll that set out before the
 * write had been made comes back with the post as it was, and its answer
 * overwrote the one the write gave. So every fetch under way of a list that
 * holds the post is called off, as the write goes out and as its answer comes
 * in, and read again once the answer is in (`readAgain`) — a pull to refresh
 * among them is not simply lost. A page being added to a list (`fetchMore`) is
 * left alone: it carries posts after this one, and stopping it left the feed
 * at its end with nothing more coming (the web's `readsInFlight`).
 * `also`: a list the write changes that may not hold the post yet (Gemte's, on a save).
 */
export async function cancelFetchesHolding(qc: QueryClient, id: number, stopped: Set<Query>, also?: QueryKey) {
  const reads = qc
    .getQueryCache()
    .findAll({ fetchStatus: "fetching" })
    .filter(
      (q) =>
        !(q.state.fetchMeta as { fetchMore?: unknown } | null)?.fetchMore &&
        (holdsPost(q.state.data, id) || (!!also && partialMatchKey(q.queryKey, also))),
    );
  for (const q of reads) stopped.add(q);
  await Promise.all(reads.map((q) => q.cancel({ revert: true })));
}

export function readAgain(qc: QueryClient, stopped: Set<Query>) {
  if (stopped.size === 0) return;
  void qc.invalidateQueries({ predicate: (q) => stopped.has(q) });
}

/** Patch a post or comment everywhere; a function patch is worked out from each copy's own fields. */
export function patchPostEverywhere(qc: QueryClient, id: number, patch: object | ((row: Rec) => object)) {
  replaceEverywhere(qc, (r) => (isPostRow(r, id) ? { ...r, ...(typeof patch === "function" ? patch(r) : patch) } : undefined));
}

/**
 * An answer to an event, on every cached card of it (OSO-1209): the feed's,
 * each group's, the post screen's — different posts, each with its own copy
 * of the event in `event` — so they agree, and an answer given on the event
 * page reaches them too. The web's `applyRsvpToCards`.
 */
export function applyRsvpToCards(
  qc: QueryClient,
  eventId: number,
  state: { rsvpSummary: CardEvent["rsvpSummary"]; myRsvp: CardEvent["myRsvp"] },
) {
  replaceEverywhere(qc, (r) => {
    const e = r.event as Rec | undefined;
    return e && typeof e === "object" && e.id === eventId && "myRsvp" in e
      ? { ...r, event: { ...e, rsvpSummary: state.rsvpSummary, myRsvp: state.myRsvp } }
      : undefined;
  });
}

/**
 * Take a deleted or hidden post out of every cached list — the row itself, or
 * the `FeedEntry` around it, or Gemte's entry around a comment, or under the
 * post (OSO-2354) — so a list that remounts the card from its cache
 * does not bring it back. Its own document (the post screen's) is left to
 * that screen (`onRemoved`).
 */
export function dropPostEverywhere(qc: QueryClient, id: number) {
  replaceEverywhere(qc, (r) => {
    if (isPostRow(r, id) || isPostRow(r.post, id)) return DROP;
    // Gemte's comment entry: the comment itself, or one under the post that went.
    const c = r.kind === "comment" ? (r.comment as Rec | undefined) : undefined;
    return c && (isPostRow(c, id) || (c.post as Rec | undefined)?.id === id) ? DROP : undefined;
  });
}

// ---------------------------------------------------------------------------
// Reactions

/**
 * `emoji` on (`add`) or off among my reactions, leaving my others alone
 * (OSO-1242): its pill moves by one, a new one goes on the end (where the
 * server puts an emoji first used now), and an empty one goes.
 */
function withToggled(s: ReactionSummary, emoji: string, url: string | null, add: boolean): ReactionSummary {
  const hit = s.counts.find((c) => c.emoji === emoji);
  const counts = hit
    ? s.counts.map((c) => (c === hit ? { ...c, count: c.count + (add ? 1 : -1), mine: add } : c)).filter((c) => c.count > 0)
    : add
      ? [...s.counts, { emoji, count: 1, url, mine: true }]
      : s.counts;
  return { counts, mine: add ? emoji : s.mine === emoji ? ([...counts].reverse().find((c) => c.mine)?.emoji ?? null) : s.mine };
}

export const reactorsKey = (id: number) => ["post", "reactors", id] as const;

/** Gemte's list (`GET /me/saved`, one entry per search under it): read again after a save, so what was saved elsewhere is in it. */
export const savedKey = ["me", "saved"] as const;

/**
 * SAVE OR UNSAVE A POST OR A COMMENT (OSO-2354): flipped at once on every
 * cached copy (Gemte's list drops an unsaved one), the app's toast (on Gemte
 * the card or row goes, so not its own), put back if the server did not take
 * it. A read under way of a list holding it, or of Gemte's list, would bring
 * the old flag back over the flip: called off, as a reaction's are, and read
 * again once the answer is in. `onFlip`: a copy the caches do not reach (a
 * card's own overlay).
 */
export function useSetBookmarked() {
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const tb = useT(bookmarkMessages);
  return useCallback(
    (id: number, on: boolean, kind: "post" | "comment", onFlip?: (isBookmarked: boolean) => void) => {
      const flip = (isBookmarked: boolean) => {
        onFlip?.(isBookmarked);
        patchPostEverywhere(qc, id, { isBookmarked });
      };
      const stopped = new Set<Query>();
      void cancelFetchesHolding(qc, id, stopped, savedKey);
      flip(on);
      toast(on ? tb.saved : tb.removed);
      void api
        .setBookmarked(id, on)
        .then(async () => {
          await cancelFetchesHolding(qc, id, stopped, savedKey);
          // A save puts in the list what may not be in it yet; an unsave's row is already filtered out.
          if (on) void qc.invalidateQueries({ queryKey: savedKey });
        })
        .catch(() => {
          flip(!on);
          toast(kind === "post" ? (on ? tb.failed : tb.removeFailed) : on ? tb.commentFailed : tb.commentRemoveFailed);
        })
        .finally(() => readAgain(qc, stopped));
    },
    [api, qc, toast, tb],
  );
}

/**
 * One post's or comment's reactions, optimistic like the DM thread's. A person
 * may hold several emojis (OSO-1242); each is a toggle of its own.
 *
 * Two layers over the screen's summary: the GUESS for the newest tap, shown
 * until that tap's request settles, and the last CONFIRMED answer (any tap's,
 * newest request wins), which is also spliced into every cached copy of the
 * post. So a failed tap falls back to what the server last said — not to the
 * summary from before a first tap that did land — and a screen that holds the
 * post outside the query cache still shows the confirmed state. A confirmed
 * answer is tied to the summary it was made against, so a fresher one from
 * the screen (a poll, the splice) wins over it.
 */
export function useReaction(
  id: number,
  server: ReactionSummary,
  /**
   * OSO-1663: the anonymous post this belongs to, when the viewer wrote it
   * (`isOwnAnonymousPost`). A reaction is never anonymous, so the first one
   * under it asks before their name goes on it — once per post, as on the web.
   */
  ownAnonymousPostId: number | null = null,
) {
  const api = useApi();
  const ta = useT(anonymousAuthor);
  const { confirm } = useConfirm();
  const qc = useQueryClient();
  const [guess, setGuess] = useState<ReactionSummary | null>(null);
  const [confirmed, setConfirmed] = useState<{ base: ReactionSummary; value: ReactionSummary } | null>(null);
  const seq = useRef(0);
  const confirmedSeq = useRef(0);
  // One post's writes go one at a time, so the server (which also serialises
  // them) builds each answer after the one before: the newest answer carries
  // every earlier tap (OSO-1242).
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const summary = guess ?? (confirmed && confirmed.base === server ? confirmed.value : server);

  const set = async (emoji: string, url: string | null, add: boolean) => {
    // Read-only until verified (OSO-1577): the sheet, and no optimistic emoji to take back. Taking your own off is allowed.
    if (gateBlocksAdding(add)) return;
    // Then, on the reader's own anonymous post, whether their name may go on it.
    if (add && ownAnonymousPostId != null && !mayReactNamed(ownAnonymousPostId)) {
      const postId = ownAnonymousPostId;
      confirm(ta.reactTitle, ta.reactBody, ta.reactConfirm, () => {
        allowNamedReactions(postId);
        void set(emoji, url, add);
      }, false);
      return;
    }
    const n = ++seq.current;
    setGuess(withToggled(summary, emoji, url, add));
    const stopped = new Set<Query>();
    try {
      void cancelFetchesHolding(qc, id, stopped);
      const write = queue.current.then(() => (add ? api.setReaction(id, emoji) : api.removeReaction(id, emoji)));
      queue.current = write.catch(() => {});
      const res = await write;
      await cancelFetchesHolding(qc, id, stopped);
      // An answer older than one already applied (they can land out of order) says nothing new.
      if (n > confirmedSeq.current) {
        confirmedSeq.current = n;
        setConfirmed({ base: server, value: res.data.reactions });
        patchPostEverywhere(qc, id, { reactions: res.data.reactions });
        qc.removeQueries({ queryKey: reactorsKey(id) });
      }
    } catch (e) {
      // Nothing to undo: without the guess, the last confirmed state shows.
      // The cap on different emojis, the only 409 a reaction write answers, says so in the server's words.
      if (e instanceof ApiError && errorCode(e.body) === "conflict") {
        Alert.alert((e.body as { error: { message: string } }).error.message);
      }
    } finally {
      if (n === seq.current) setGuess(null);
      readAgain(qc, stopped);
    }
  };

  /** A pill, the bar or the picker: an emoji that is mine comes off, any other goes on. */
  const toggle = (emoji: string, url: string | null = null) =>
    set(emoji, url, !summary.counts.some((c) => c.emoji === emoji && c.mine));
  return {
    summary,
    toggle,
    /** "Synes godt om": 👍 on or off; my other emojis stay. */
    like: () => toggle(LIKE),
  };
}

// ---------------------------------------------------------------------------
// Polls

/** A poll with its vote writes; the server answers the whole poll each time. */
export function usePoll(postId: number, server: Poll) {
  const api = useApi();
  const qc = useQueryClient();
  const [local, setLocal] = useState<{ base: Poll; value: Poll } | null>(null);
  const [pending, setPending] = useState(false);
  const poll = local && local.base === server ? local.value : server;

  const run = async (write: () => Promise<{ data: Poll }>, adds = true) => {
    // Read-only until verified (OSO-1577): the sheet instead of the vote. Taking your vote back is allowed.
    if (gateBlocksAdding(adds)) return;
    setPending(true);
    try {
      const { data } = await write();
      setLocal({ base: server, value: data });
      // Any cached copy of the post carries the old poll; swap it in there too.
      replaceEverywhere(qc, (r) => (r.id === data.id && "myVotes" in r ? data : undefined));
    } catch {
      // The poll on screen is still the server's last word; nothing to undo.
    } finally {
      setPending(false);
    }
  };

  return {
    poll,
    pending,
    vote: (digests: string[]) => run(() => api.vote(postId, poll.id, digests)),
    unvote: () => run(() => api.unvote(postId, poll.id), false),
  };
}

// ---------------------------------------------------------------------------
// Link previews, rules

export function useLinkPreview(url: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: ["post", "linkPreview", url],
    queryFn: async () => {
      try {
        return (await api.linkPreview(url!)).data;
      } catch (e) {
        // Not there, or not for this reader: no card, and not an error.
        if (e instanceof ApiError && (e.status === 404 || e.status === 422)) return null;
        throw e;
      }
    },
    enabled: !!url,
    staleTime: 60 * 60_000,
    retry: 1,
  });
}

/** The YouTube facade's title and channel (OSO-899); any failure is just the bare poster. */
export function useYouTubeVideo(videoId: string) {
  const api = useApi();
  return useQuery({
    queryKey: ["post", "youtubeVideo", videoId],
    queryFn: async () => (await api.youtubeVideo(videoId)).data,
    staleTime: 60 * 60_000,
    retry: false,
  });
}

/** A group's rules — the post menu's, Om's, and the admin's Grupperegler (which writes them). */
export const groupRulesKey = (groupId: number) => ["post", "rules", groupId] as const;

export function useGroupRules(groupId: number, enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: groupRulesKey(groupId),
    queryFn: async () => (await api.groupRules(groupId)).data,
    enabled,
    staleTime: 5 * 60_000,
  });
}

// ---------------------------------------------------------------------------
// Read marks (OSO-622) — the home feed's dwell marking

/**
 * The newest thing the card showed: the post, or a newer comment in its
 * preview. A SERVER instant, never the phone's clock (see api.markPostsRead).
 */
export function newestStamp(post: Pick<CardPost, "createdAt" | "comments">): string {
  let newest = post.createdAt;
  for (const c of post.comments ?? []) {
    const at = c.publishedAt ?? c.createdAt;
    if (at > newest) newest = at;
  }
  return newest;
}

const reported = new Map<number, string>();
const queue = new Map<number, string>();
let timer: ReturnType<typeof setTimeout> | null = null;

/**
 * Signed out (src/cache.ts `forgetEverything`): the marks queued for the last
 * session are dropped, not sent later through it, and what it reported says
 * nothing about the next reader.
 */
export function forgetReadMarks() {
  if (timer) clearTimeout(timer);
  timer = null;
  queue.clear();
  reported.clear();
  forgetBaselines();
}

/**
 * Queue a mark; one batch goes out ~2 s later (the web's `usePostReads`).
 * Repeats — a card scrolled past twice — cost nothing; a failed batch is
 * forgotten so the next dwell tries again. `now` sends at once (the post
 * screen: a feed poll must not overwrite its read state with the old count).
 * A seen post leaves its group's unread count (OSO-1049): `refreshUnreadGroups`
 * after a batch.
 */
export function markSeen(api: Api, qc: QueryClient, id: number, seenAt: string, now = false) {
  const prev = reported.get(id);
  if (prev && prev >= seenAt) return;
  reported.set(id, seenAt);
  queue.set(id, seenAt);
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    const marks = [...queue].map(([markId, at]) => ({ id: markId, seenAt: at }));
    queue.clear();
    api.markPostsRead(marks).then(
      () => refreshUnreadGroups(qc),
      () => marks.forEach((m) => reported.delete(m.id)),
    );
  };
  if (now) flush();
  else timer ??= setTimeout(flush, 2000);
}
