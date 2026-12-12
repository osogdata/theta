import type { QueryClient } from "@tanstack/react-query";
import type { PostCapabilities } from "@theta/api-client";

/** The tree with every post `postId` given `patch`; the node itself when nothing in it changed. */
function splice(node: unknown, postId: number, patch: Record<string, unknown>): unknown {
  if (Array.isArray(node)) {
    let changed = false;
    const next = node.map((item) => {
      const updated = splice(item, postId, patch);
      if (updated !== item) changed = true;
      return updated;
    });
    return changed ? next : node;
  }
  if (node === null || typeof node !== "object") return node;
  const record = node as Record<string, unknown>;
  if (record.id === postId && record.can !== null && typeof record.can === "object" && "pin" in record.can) {
    return { ...record, ...patch };
  }
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    const updated = splice(value, postId, patch);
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
  queryClient.setQueriesData({ queryKey: ["v1"] }, (data: unknown) => {
    const next = splice(data, postId, patch);
    return next === data ? undefined : next;
  });
}

/** The first copy of the post in `node`, matched as `splice` matches it. */
function findPost(node: unknown, postId: number): Record<string, unknown> | null {
  if (node === null || typeof node !== "object") return null;
  const record = node as Record<string, unknown>;
  if (record.id === postId && record.can !== null && typeof record.can === "object" && "pin" in record.can) {
    return record;
  }
  for (const value of Array.isArray(node) ? node : Object.values(record)) {
    const found = findPost(value, postId);
    if (found) return found;
  }
  return null;
}

/** The post's `isBookmarked` as the cache has it now; `undefined` when no copy is cached. */
export function cachedBookmarked(queryClient: QueryClient, postId: number): boolean | undefined {
  for (const [, data] of queryClient.getQueriesData({ queryKey: ["v1"] })) {
    const post = findPost(data, postId);
    if (post) return post.isBookmarked === true;
  }
  return undefined;
}
