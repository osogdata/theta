import { useMemo } from "react";

import { openComposer } from "../compose/openComposer";
import { grouplessEventOf } from "../events/discussion";
import type { OpenPostOptions } from "../post/PostCard";
import type { CardPost, GroupSummary } from "../post/types";
import { useShell } from "../shell/Shell";

/**
 * A post's web path, as a card opens it: `?fokus=1` for "Kommentér"/"Svar", `?fokus=rediger` for a comment's Redigér, `#kommentar-N` for a comment.
 * A groupless event's post (OSO-1643) leaves its hidden host group out: `/opslag/N`;
 * a "Nyheder fra Theta" post is the blog's, `/om/nyheder/N` (OSO-2326, D1).
 */
export function postPath(post: Parameters<typeof grouplessEventOf>[0] & { id: number; group: { slug: string }; thetaNews?: unknown }, o: OpenPostOptions = {}): string {
  const base = grouplessEventOf(post) !== null ? "/opslag" : post.thetaNews ? "/om/nyheder" : `/grupper/${encodeURIComponent(post.group.slug)}/opslag`;
  return `${base}/${post.id}${o.focusComposer ? `?fokus=${o.focusComposer === "edit" ? "rediger" : 1}` : ""}${o.commentId ? `#kommentar-${o.commentId}` : ""}`;
}

/**
 * Where a PostCard's taps go (its callbacks, PostCard.tsx header), through the
 * shell's route table: posts, groups and profiles open natively on the tab in
 * front, the bot transcript as a web page, "Redigér" in the composer.
 */
export function useCardActions() {
  const { openPath, openWeb } = useShell();
  return useMemo(
    () => ({
      onOpenPost: (post: CardPost, o?: OpenPostOptions) => openPath(postPath(post, o)),
      onOpenGroup: (g: GroupSummary) => openPath(`/grupper/${encodeURIComponent(g.slug)}`),
      onOpenProfile: (userId: number) => openPath(`/profil/${userId}`),
      onOpenPath: (path: string) => openPath(path),
      onOpenWeb: (path: string) => openWeb(path),
      onEdit: (post: CardPost) => openComposer({ mode: "edit", slug: post.group.slug, postId: post.id }),
    }),
    [openPath, openWeb],
  );
}
