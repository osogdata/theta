"use client";

import type { PostCard } from "@theta/api-client";
import { Avatar } from "@/components/ui/Avatar";
import { Badge } from "@/components/ui/Badge";
import { formatDate, formatShortDateTime } from "@/lib/dates";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/thetaNews";

/**
 * WHO WROTE AN ARTICLE, AND WHEN (OSO-2326): the author's picture and name,
 * the "Theta" badge (D4: the team speaks as itself), and the day it came out,
 * or "Planlagt til …" while it is scheduled (site admins only see those).
 * The index's cards and the article page alike.
 */
export function ThetaNewsByline({ post }: { post: Pick<PostCard, "author" | "thetaNews"> }) {
  const t = useT(m);
  const locale = useLocale();
  const news = post.thetaNews;
  if (!news) return null;
  const name = post.author?.name ?? "";
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      <Avatar url={post.author?.avatar.medium ?? null} name={name} size="sm" />
      <span className="font-semibold text-foreground">{name}</span>
      <Badge tone="primary" title={t.badgeHint} className="shrink-0">
        {t.badge}
        <span className="sr-only">: {t.badgeHint}</span>
      </Badge>
      {news.published ? (
        <time dateTime={news.publishAt} className="text-muted-foreground">
          {formatDate(news.publishAt, locale)}
        </time>
      ) : (
        <Badge tone="warning" className="shrink-0">
          {t.scheduledFor(formatShortDateTime(news.publishAt, locale))}
        </Badge>
      )}
    </div>
  );
}
