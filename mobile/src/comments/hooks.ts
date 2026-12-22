import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef } from "react";

import { markOwnComment } from "../../../next-app/lib/ownComments";
import { applyPendingLocal, dropLocalComment, forgetThread, placeInThread, rememberLocalComment } from "../../../next-app/lib/thread";
import { contactsFirst, matchPeople } from "../../../next-app/lib/peopleMatch";
import { contactsAhead, narrowTo, useContactBook } from "../contacts/book";
import { isSignedOut, useApi, useOnScreen } from "../dm/hooks";
import { useDebounced } from "../group/ui";
import { ApiError, newIdempotencyKey } from "../dm/transport";
import { myGroupsKey } from "../groups/hooks";
import { dropPostEverywhere, patchPostEverywhere } from "../post/hooks";
import type { Attachment, Block, CardPost, Comment, Post, UserSummary } from "../post/types";
import type { Envelope } from "../dm/types";
import type { AttachmentInput } from "../dm/attachments";

/**
 * The post screen's data: the post (`GET /posts/{id}`) and its whole thread
 * (`GET /posts/{id}/comments?depth=all`), both polled with `ifChanged` at the
 * server's cadence while the screen is in front — the DM hooks' pattern — and
 * the thread's writes. Keys start `["post", "detail" | "comments"]`, which is
 * what src/cache.ts keeps across a cold start.
 */

export const postKey = (id: number) => ["post", "detail", id] as const;
export const commentsKey = (id: number) => ["post", "comments", id] as const;

const DEFAULT_POLL_MS = 5000;
/** The thread is read whole, 100 at a time (the contract's maximum), up to this many pages. */
const MAX_PAGES = 20;

/** Gone, or not for this reader: the screen says so instead of retrying. */
/** The statuses that say a post or comment is not there for this reader any more. */
export const GONE = [403, 404, 410];
export const isGone = (e: unknown) => e instanceof ApiError && GONE.includes(e.status);
const retry = (n: number, e: unknown) => !isSignedOut(e) && !isGone(e) && n < 2;

/** One pollable read: its last `meta.state`, and the cadence the server asks for. */
function usePoll() {
  return useRef<{ state?: string; ms: number }>({ ms: DEFAULT_POLL_MS }).current;
}

/** The post as a card anywhere in the cache (the feed row it was opened from): the screen's first frame. */
function cachedCard(qc: QueryClient, id: number): CardPost | undefined {
  let hit: CardPost | undefined;
  const walk = (node: unknown): void => {
    if (hit || node === null || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walk);
    const r = node as Record<string, unknown>;
    // `can` too: a search hit has the post's id, permalink and group but no
    // `can`, and the screen read `p.can.comment` off it (THETA-MOBILE-1F).
    if (r.id === id && "permalink" in r && "group" in r && "can" in r) hit = r as unknown as CardPost;
    else Object.values(r).forEach(walk);
  };
  qc.getQueryCache()
    .getAll()
    .forEach((q) => walk(q.state.data));
  return hit;
}

export function usePost(id: number, focused: boolean) {
  const api = useApi();
  const qc = useQueryClient();
  const onScreen = useOnScreen(focused);
  const poll = usePoll();
  return useQuery({
    queryKey: postKey(id),
    queryFn: async (): Promise<CardPost> => {
      const res = await api.post(id, poll.state ? { ifChanged: poll.state } : {});
      if (res.meta.pollAfterMs) poll.ms = res.meta.pollAfterMs;
      const cached = qc.getQueryData<CardPost>(postKey(id));
      if (res.meta.unchanged && cached) return cached;
      poll.state = res.meta.state;
      return res.data as Post;
    },
    placeholderData: () => cachedCard(qc, id),
    // Every visit reads afresh: what is new is decided from this read, never
    // from a copy cached a moment ago (OSO-633).
    refetchOnMount: "always",
    refetchInterval: onScreen ? () => poll.ms : false,
    retry,
  });
}

/**
 * `focused` polls while the screen is in front. A feed card passes `false` and
 * `enabled` when it needs the whole thread: one read, no polling.
 */
export function useComments(postId: number, focused: boolean, options: { enabled?: boolean; staleTime?: number } = {}) {
  const api = useApi();
  const qc = useQueryClient();
  const onScreen = useOnScreen(focused);
  const poll = usePoll();
  // The web's ledger of rows written here and not yet echoed by a read dies with the thread's cache entry.
  useEffect(
    () =>
      qc.getQueryCache().subscribe((e) => {
        const k = e.query.queryKey;
        if (e.type === "removed" && k[0] === "post" && k[1] === "comments") forgetThread(k[2] as number);
      }),
    [qc],
  );
  return useQuery({
    queryKey: commentsKey(postId),
    queryFn: async (): Promise<Comment[]> => {
      const first = await api.comments(postId, { depth: "all", limit: 100, ...(poll.state ? { ifChanged: poll.state } : {}) });
      if (first.meta.pollAfterMs) poll.ms = first.meta.pollAfterMs;
      const cached = qc.getQueryData<Comment[]>(commentsKey(postId));
      // The state token covers the whole subtree, not the page: unchanged means all of it.
      if (first.meta.unchanged && cached) return cached;
      let rows = first.data ?? [];
      let cursor = first.page?.nextCursor;
      for (let n = 1; cursor && n < MAX_PAGES; n++) {
        const next: Envelope<Comment[] | null> = await api.comments(postId, { depth: "all", limit: 100, cursor });
        rows = rows.concat(next.data ?? []);
        cursor = next.page?.nextCursor;
      }
      poll.state = first.meta.state;
      // A comment written here that this read cannot know yet — still on its
      // way, or committed after the read began — is put back (the web's
      // pendingLocal ledger, next-app/lib/thread.ts).
      return applyPendingLocal(rows, cached, postId);
    },
    enabled: postId > 0 && (options.enabled ?? true),
    ...(options.staleTime !== undefined && { staleTime: options.staleTime }),
    refetchInterval: onScreen ? () => poll.ms : false,
    retry,
  });
}

/**
 * Whom an @ can name: a group's members, or (OSO-1643, D10) a GROUPLESS
 * event's organizers and the people going or interested. Its discussion is
 * filed under a hidden group nobody is a member of, so never that group's.
 */
export type MentionSource = number | { eventId: number };

/**
 * THE @-AUTOCOMPLETE'S PEOPLE: the source's people matching what is typed
 * after `@`, your contacts first among them (OSO-2363, Kontakter R15), and
 * never a contact who is not one of the source's people.
 *
 * A GROUP asks `GET /users?inGroup=` as the web does (`useUserSearch`): each
 * typed word the start of a word of the name, Danish letters folded, your
 * contacts first, at most 20. Asked once typing pauses (every person served
 * counts against the day's allowance), and not at all when an answer to a
 * shorter term was complete: that one, narrowed on the phone, is the answer.
 * Meanwhile the last answer stays, narrowed to what is typed now. A bare `@`
 * lists the group's first members, as it always has.
 *
 * YOUR CONTACTS AT ONCE, BUT ONLY THOSE KNOWN TO BE IN THE GROUP: a contact
 * shows before the server answers only when an earlier answer for this group
 * already listed them, so a contact from outside it is never offered, not
 * even for a moment. The server's answer then has the last word: a contact it
 * leaves out goes (they left the group).
 *
 * A GROUPLESS EVENT's people are few and come whole (no search on the
 * server): read once a minute, matched here by the same matcher, contacts
 * first.
 */
type MentionAnswer = { groupId: number; term: string; items: UserSummary[]; hasMore: boolean };

export function useMentionCandidates(source: MentionSource, q: string | null): { data: UserSummary[] } {
  const api = useApi();
  const qc = useQueryClient();
  const eventId = typeof source === "number" ? null : source.eventId;
  const groupId = eventId === null ? (source as number) : null;
  const typed = (q ?? "").trim();
  const debounced = useDebounced(typed, 200);
  const contacts = useContactBook(q !== null);
  const contactIds = useMemo(() => new Set(contacts.map((u) => u.id)), [contacts]);

  const { data: eventPeople } = useQuery({
    queryKey: ["comments", "eventPeople", eventId],
    queryFn: async () => (await api.eventMentionCandidates(eventId!)).data,
    enabled: q !== null && eventId !== null,
    staleTime: 60_000,
  });

  const key = (term: string) => ["comments", "members", groupId, term];
  const complete =
    groupId === null
      ? undefined
      : Array.from({ length: typed.length }, (_, i) => qc.getQueryData<MentionAnswer>(key(typed.slice(0, i + 1)))).find((a) => a && !a.hasMore);
  const { data: answer } = useQuery({
    queryKey: key(debounced),
    queryFn: async (): Promise<MentionAnswer> => {
      if (!debounced) return { groupId: groupId!, term: "", items: (await api.groupMembers(groupId!, "")).data.map((m) => m.user), hasMore: true };
      const r = await api.groupPeople(groupId!, debounced);
      return { groupId: groupId!, term: debounced, items: r.data, hasMore: !!r.page?.hasMore };
    },
    // A bare `@` asks at once; a name once typing pauses on it.
    enabled: q !== null && groupId !== null && !complete && (debounced !== "" || typed === ""),
    staleTime: 60_000,
    placeholderData: (prev) => prev,
  });

  if (q === null) return { data: NO_PEOPLE };
  if (eventId !== null) {
    const people = eventPeople ?? NO_PEOPLE;
    return { data: contactsAhead(typed ? matchPeople(people, typed) : people, contactIds) };
  }
  // Never another group's answer (the last one stays while the next is asked): its people are not this group's.
  const shown = complete ?? (answer?.groupId === groupId ? answer : undefined);
  if (!typed) return { data: shown?.term === "" ? contactsAhead(shown.items, contactIds) : NO_PEOPLE };
  const current = shown?.term === typed || shown === complete;
  const remote = !shown ? undefined : shown.term === typed ? shown.items : narrowTo(shown.items, typed);
  // Whom this group's answers have listed: the only contacts shown before its answer.
  const known = new Set(qc.getQueriesData<MentionAnswer>({ queryKey: ["comments", "members", groupId] }).flatMap(([, a]) => (a?.items ?? []).map((u) => u.id)));
  const local = matchPeople(contacts, typed).filter((u) => known.has(u.id));
  return {
    data: contactsFirst(local, remote, { restricted: !!current, hasMore: shown?.hasMore, isContact: (u) => contactIds.has(u.id) }),
  };
}

const NO_PEOPLE: UserSummary[] = [];

/** The group's own emoji, the picker's cache entry (src/dm/EmojiPickerSheet.tsx). */
export function useGroupEmojis(groupId: number, enabled: boolean) {
  const api = useApi();
  return useQuery({ queryKey: ["dm", "groupEmojis", groupId], queryFn: async () => (await api.groupEmojis(groupId)).data, enabled, staleTime: 5 * 60_000 });
}

export type NewComment = {
  bodyMarkdown: string;
  /** What the box showed (`@Anna Holm`, not `@[42]`): the placeholder's text when it has no blocks. */
  displayText: string;
  /** The markdown as the server's blocks (`markdownToBlocks`): the placeholder drawn formatted. */
  bodyBlocks?: Block[];
  /** What the write sends: the uploads, with each picture's description (OSO-1339). */
  uploads: AttachmentInput[];
  /** The tray's own attachments, drawn on the placeholder until the server's arrive. */
  attachments: Attachment[];
  isAnonymous: boolean;
  /** OSO-1663: the writer wrote this anonymous post, so the placeholder carries the server's "Forfatter til opslaget". */
  ownAnonymousPost?: boolean;
  dismissedLinkPreviewUrl: string | null;
  /** The post for a comment, a comment for a reply (C4). */
  postedTo: number;
};

/** The server's own words for a refused write (the web's `errorText`), else the fallback. */
export function serverMessage(e: unknown, fallback: string): string {
  const err = e instanceof ApiError ? (e.body as { error?: { message?: string; fields?: { message: string }[] } } | null)?.error : undefined;
  const fields = [...new Set((err?.fields ?? []).map((f) => f.message.trim()).filter(Boolean))];
  return fields.length ? fields.join(" ") : err?.message && !/^HTTP \d+/.test(err.message) ? err.message : fallback;
}

/**
 * The thread's writes, each spliced into the cache as the server answers (the
 * web's useCreateComment): a placeholder row while a comment is on its way,
 * the server's own row once it lands.
 */
export function useThreadWrites(postId: number, me: UserSummary | null) {
  const api = useApi();
  const qc = useQueryClient();
  const key = useMemo(() => commentsKey(postId), [postId]);
  const patch = useCallback((edit: (t: Comment[]) => Comment[]) => qc.setQueryData<Comment[]>(key, (old) => edit(old ?? [])), [qc, key]);
  // Every cached copy from its OWN count (a feed card's may be newer than the post screen's, OSO-1134).
  // `topLevel`: a card's preview folds against `topLevelCommentCount`, so it moves with a top-level comment.
  const bumpCount = useCallback(
    (by: number, topLevel: boolean) => {
      const count = (n: unknown) => (typeof n === "number" ? Math.max(0, n + by) : n);
      patchPostEverywhere(qc, postId, (r) => ({ replyCount: count(r.replyCount), ...(topLevel ? { topLevelCommentCount: count(r.topLevelCommentCount) } : {}) }));
    },
    [qc, postId],
  );

  /**
   * A new comment or reply: its placeholder in the thread at once, the server's
   * row when it lands (resolves with its id). On a refusal the placeholder goes
   * and this throws — the box still holds everything (CommentBox). No answer
   * or a 5xx is tried once more under the SAME key: the write may have landed
   * and only its answer been lost, and a landed one is replayed, not repeated.
   */
  const create = useCallback(
    async (c: NewComment): Promise<number> => {
      await qc.cancelQueries({ queryKey: key });
      const now = new Date().toISOString();
      const placeholder: Comment = {
        id: -Date.now() as Comment["id"],
        parentId: null,
        author: c.isAnonymous ? null : me,
        authorAffiliation: null,
        isAnonymous: c.isAnonymous,
        anonymousAuthorRef: null,
        byAnonymousPostAuthor: c.isAnonymous && c.ownAnonymousPost === true,
        bodyHtml: "",
        // No html until the server renders it: the markdown as its blocks, so
        // bold, lists and line breaks show as they will (2026-12-08); failing
        // that, the typed text as one paragraph.
        bodyFormat: 1,
        bodyBlocks: c.bodyBlocks ?? (c.displayText ? [{ type: "paragraph", content: [{ type: "text", text: c.displayText }] }] : []),
        dismissedLinkPreviewUrl: c.dismissedLinkPreviewUrl,
        attachments: c.attachments,
        createdAt: now,
        publishedAt: c.attachments.some((a) => a.kind === "video") ? null : now,
        editedAt: null,
        reactions: { counts: [], mine: null },
        replyCount: 0,
        isHidden: false,
        isBookmarked: false,
        // Nothing to act on until the real row (and its `can`) is here (D11).
        can: { edit: false, delete: false, hide: false, unhide: false, react: false, reply: false, flag: false, reportIllegal: false, addToDocuments: false, removalNotifiesAuthor: false, bookmark: false },
        depth: 0,
        state: "comment",
      };
      const id = placeholder.id;
      rememberLocalComment(postId, id);
      // Never folded behind a "+" (the web's lib/ownComments.ts).
      markOwnComment(id);
      patch((t) => placeInThread(t, placeholder, c.postedTo, postId));
      const idempotencyKey = newIdempotencyKey();
      const post = () =>
        api.createComment(
          c.postedTo,
          {
            bodyMarkdown: c.bodyMarkdown,
            attachments: c.uploads.map((a) => ({ ...a, uploadId: a.uploadId as never })),
            ...(c.isAnonymous ? { isAnonymous: true } : {}),
            ...(c.dismissedLinkPreviewUrl ? { dismissedLinkPreviewUrl: c.dismissedLinkPreviewUrl } : {}),
          },
          idempotencyKey,
        );
      try {
        let res;
        try {
          res = await post();
        } catch (e) {
          if (!(e instanceof ApiError && (e.status === 0 || e.status >= 500))) throw e;
          res = await post();
        }
        dropLocalComment(postId, id);
        rememberLocalComment(postId, res.data.id);
        markOwnComment(res.data.id);
        patch((t) => placeInThread(t.filter((r) => r.id !== id), res.data, c.postedTo, postId));
        bumpCount(1, res.data.parentId === null);
        // Answering a post is seeing it: its group's unread count drops (OSO-1049).
        qc.invalidateQueries({ queryKey: myGroupsKey });
        return res.data.id;
      } catch (e) {
        dropLocalComment(postId, id);
        patch((t) => t.filter((r) => r.id !== id));
        throw e;
      }
    },
    [api, qc, key, me, patch, postId, bumpCount],
  );

  /**
   * Save an edit; the answer is the post document, so its body fields are copied onto the row, and
   * `isHidden`, which an edit with a flagged word turns on (OSO-1535). Returns the document. Throws on a refusal.
   */
  const edit = useCallback(
    async (commentId: number, bodyMarkdown: string, uploads: AttachmentInput[], dismissedLinkPreviewUrl?: string | null) => {
      const { data } = await api.updatePost(commentId, { bodyMarkdown, attachments: uploads.map((a) => ({ ...a, uploadId: a.uploadId as never })), dismissedLinkPreviewUrl });
      patchPostEverywhere(qc, commentId, { bodyHtml: data.bodyHtml, bodyBlocks: data.bodyBlocks, editedAt: data.editedAt, attachments: data.attachments, dismissedLinkPreviewUrl: data.dismissedLinkPreviewUrl, isHidden: data.isHidden });
      return data;
    },
    [api, qc],
  );

  /**
   * Delete: a comment with replies stays as the web shows it ("Denne kommentar
   * er blevet slettet") until the next read says what the server kept; one
   * without goes.
   */
  const remove = useCallback(
    async (c: Pick<Comment, "id" | "replyCount" | "parentId">) => {
      await api.deletePost(c.id, null);
      dropLocalComment(postId, c.id);
      if (c.replyCount > 0) patchPostEverywhere(qc, c.id, { state: "removed" });
      else dropPostEverywhere(qc, c.id);
      bumpCount(-1, c.parentId === null);
    },
    [api, qc, postId, bumpCount],
  );

  /** The stored markdown of a comment, for editing it (`Comment` does not carry it). */
  const source = useCallback(async (commentId: number) => (await api.post(commentId)).data as Post, [api]);

  return { create, edit, remove, source };
}
