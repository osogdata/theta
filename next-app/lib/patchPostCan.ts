import type { QueryClient } from "@tanstack/react-query";
import type { PostCapabilities } from "@theta/api-client";

/**
 * What tells a post's `can` from a comment's: `pin` only a post has; `reply`
 * and `bookmark` together only a comment (a conversation's or a feedback
 * row's `can` has `reply` too).
 */
type Kind = readonly string[];
const POST: Kind = ["pin"];
const COMMENT: Kind = ["reply", "bookmark"];

/** The tree with every post (or comment) `id` given `patch`; the node itself when nothing in it changed. */
function splice(node: unknown, id: number, kind: Kind, patch: Record<string, unknown>): unknown {
  if (Array.isArray(node)) {
    let changed = false;
    const next = node.map((item) => {
      const updated = splice(item, id, kind, patch);
      if (updated !== item) changed = true;
      return updated;
    });
    return changed ? next : node;
  }
  if (node === null || typeof node !== "object") return node;
  const record = node as Record<string, unknown>;
  if (record.id === id && record.can !== null && typeof record.can === "object" && kind.every((key) => key in (record.can as object))) {
    return { ...record, ...patch };
  }
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    const updated = splice(value, id, kind, patch);
    if (updated !== value) changed = true;
    next[key] = updated;
  }
  return changed ? next : node;
}

/**
 * A WRITE THAT CHANGES WHAT THE VIEWER MAY DO, AND NOTHING THE FEEDS WATCH.
 * "Del i gruppechatten" (OSO-1634) writes a card in the chat; the post row
 * does not move, so a feed's `?ifChanged=` poll answers "unchanged" and an
 * invalidation alone leaves the menu offering it again. The answer's `can`
 * goes into every cached copy of the post instead, as the app does
 * (`patchPostEverywhere`). `undefined` leaves a query untouched (see
 * `applyReactionToCaches` for why that matters).
 */
export function patchPostCan(queryClient: QueryClient, postId: number, can: PostCapabilities): void {
  patchPostEverywhere(queryClient, postId, { can });
}

/**
 * The same for any of the post's own fields: `notificationsMuted` after the
 * post's ⋮ mute (OSO-1640), which no feed's `?ifChanged=` sees either, and
 * `isBookmarked` as "Gem opslag" is pressed (`useSetBookmarked`).
 */
export function patchPostEverywhere(
  queryClient: QueryClient,
  postId: number,
  patch: { can?: PostCapabilities; notificationsMuted?: boolean; isBookmarked?: boolean },
): void {
  patchEverywhere(queryClient, postId, POST, patch);
}

/**
 * A comment's `isBookmarked` as "Gem kommentar" is pressed (OSO-2354), in
 * every copy: the thread, a feed card's preview, a post page's.
 */
export function patchCommentEverywhere(queryClient: QueryClient, commentId: number, patch: { isBookmarked: boolean }): void {
  patchEverywhere(queryClient, commentId, COMMENT, patch);
}

function patchEverywhere(queryClient: QueryClient, id: number, kind: Kind, patch: Record<string, unknown>): void {
  queryClient.setQueriesData({ queryKey: ["v1"] }, (data: unknown) => {
    const next = splice(data, id, kind, patch);
    return next === data ? undefined : next;
  });
}
