"use client";

import Link from "next/link";
import { useStepBack } from "./BackLink";
import { useFollowedGroup } from "@/lib/hooks/useFollowGroup";
import { useT } from "@/lib/i18n/client";
import followMessages from "@/lib/i18n/messages/groupFollow";
import { HYPHENATE_CLASS, softHyphenate } from "@/lib/softHyphenate";

/**
 * WHICH GROUP A FEED CARD IS FROM: a slim bar across the card's top, the
 * group's name and a chevron, the whole of it a link to the group. `PostCard`
 * and `EventFeedCard` draw it in the home feed, whose order mixes every group
 * the viewer is in, so each card says its own.
 *
 * The name is Figma's Caption/Strong, Inter Semi Bold 12/16 (2026-12-08): a
 * label over the card, not a heading competing with the post's own.
 *
 * It is the card's own white with a line under it, and the whole bar greys on
 * hover (and dims on a press), as a button does. In Windows high contrast a
 * fill does not show, so there the name is underlined on hover.
 *
 * A GROUP THE VIEWER FOLLOWS (OSO-1524) is in the home feed too, without
 * being one of theirs: the bar carries a small "Følger" after the name.
 *
 * ON A PHONE the bar is a full touch target (44px) and the card's edge is
 * darker (`feed-edge`), so the card stands off the page.
 *
 * ON THE POST'S OWN PAGE (`stepsBack`, OSO-774) a click steps back when the
 * page behind is this group, so the reader lands where they were in its feed;
 * otherwise, and in a feed, it opens the group. It looks the same either way.
 */
export function GroupTab({
  group,
  stepsBack = false,
}: {
  group: { id: number; slug: string; name: string };
  stepsBack?: boolean;
}) {
  const t = useT(followMessages);
  const followed = useFollowedGroup(group.id);
  return (
    <CardTab
      href={`/grupper/${group.slug}`}
      name={group.name}
      label={followed ? t.followingGroup(group.name) : group.name}
      stepsBack={stepsBack}
    >
      {followed && (
        <span aria-hidden="true" className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
          {t.following}
        </span>
      )}
    </CardTab>
  );
}

/**
 * The bar itself, for a card whose home is not a group: a "Nyheder fra Theta"
 * post's tab is the blog (OSO-2326), drawn exactly as a group's.
 */
export function CardTab({
  href,
  name,
  label = name,
  stepsBack = false,
  children,
}: {
  href: string;
  name: string;
  label?: string;
  stepsBack?: boolean;
  children?: React.ReactNode;
}) {
  // By default `useStepBack` steps back when the page behind is the link's own.
  const onClick = useStepBack(undefined, stepsBack ? undefined : NEVER);
  return (
    <Link
      href={href}
      aria-label={label}
      onClick={onClick}
      className="flex min-h-11 sm:min-h-9 items-center gap-2.5 px-gutter py-1.5 rounded-t-[calc(var(--radius-card)-1px)] border-b border-border max-sm:border-feed-edge text-foreground transition-colors hover:bg-muted forced-colors:hover:underline active:opacity-70 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
    >
      <span className={`flex-1 min-w-0 text-xs font-semibold ${HYPHENATE_CLASS}`}>
        {softHyphenate(name)}
      </span>
      {children}
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="shrink-0 text-muted-foreground"
      >
        <path d="m9 6 6 6-6 6" />
      </svg>
    </Link>
  );
}

const NEVER = () => false;
