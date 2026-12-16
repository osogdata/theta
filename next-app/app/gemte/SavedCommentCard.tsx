"use client";

import { useMemo } from "react";
import Link from "next/link";
import type { components } from "@theta/api-client";
import { Avatar } from "@/components/ui/Avatar";
import { Card } from "@/components/ui/Card";
import { ActionMenu, ActionMenuItem } from "@/components/ui/ActionMenu";
import { Dot } from "@/components/SearchResultRow";
import { TimeAgo } from "@/components/TimeAgo";
import { useSetBookmarked } from "@/lib/hooks/useBookmarks";
import { plainTextOf } from "@/lib/plainText";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/bookmarks";
import comments from "@/lib/i18n/messages/cComments";
import search from "@/lib/i18n/messages/cSearch";

type SavedComment = components["schemas"]["SavedComment"];

/**
 * A SAVED COMMENT ON `/gemte` (OSO-2354), out of its thread: who wrote it, in
 * which group and when, its words (as text, four lines at most), and the start
 * of the post it is under, never that post's title. The whole card is one
 * link to the comment in its thread (`permalink`, `#kommentar-N`), so nothing
 * in it may be a link of its own; the ⋮ beside it takes it off the list.
 */
export function SavedCommentCard({ comment }: { comment: SavedComment }) {
  const t = useT(m);
  const tc = useT(comments);
  const ts = useT(search);
  const bookmark = useSetBookmarked(comment.id, { rootId: comment.post.id });
  // As the thread names it: a connected app as itself, nobody as "Anonym".
  const name = comment.viaApp?.postedAsApp ? comment.viaApp.name : (comment.author?.name ?? tc.anonymous);
  const text = useMemo(() => plainTextOf(comment.bodyHtml), [comment.bodyHtml]);
  return (
    <Card className="relative">
      <Link
        href={comment.permalink}
        className="flex items-start gap-3 p-4 pr-12 rounded-card hover:bg-surface-2 transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        {/* `alt=""`: the name is the link's next word. */}
        <Avatar url={comment.author?.avatar.small ?? ""} name={name} alt="" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-foreground truncate">{name}</p>
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground mt-0.5">
            <span className="truncate">{ts.commentInGroup(comment.group.name)}</span>
            <Dot />
            <span className="shrink-0">
              <TimeAgo date={comment.createdAt} />
            </span>
          </p>
          {text && <p className="text-sm text-foreground mt-2 line-clamp-4 whitespace-pre-line break-words">{text}</p>}
          <p className="text-xs text-muted-foreground mt-2 truncate">
            {comment.post.excerpt ? ts.commentOn(comment.post.excerpt) : t.commentOnAPost}
          </p>
        </div>
      </Link>
      <ActionMenu label={tc.actionsFor(name)} size="sm" panelClassName="min-w-48" className="absolute right-2 top-2">
        <ActionMenuItem onSelect={() => bookmark.mutate(false)}>{t.unsave}</ActionMenuItem>
      </ActionMenu>
    </Card>
  );
}
