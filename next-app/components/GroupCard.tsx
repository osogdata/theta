"use client";

import Link from "next/link";
import type { Group } from "@theta/api-client";
import { memberCountLabel } from "@/lib/counts";
import { COVER_ASPECT_CLASS } from "@/lib/coverAspect";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cGroup";
import { GroupInitial } from "@/components/GroupInitial";
import { cookedToPlainText } from "@/lib/processCooked";
import { cn } from "@/components/ui/cn";
import { RetryImg } from "@/components/ui/RetryImg";
import { NEAREST_WHOLE, PATH_SEPARATOR, spokenPath } from "@/lib/groupAncestry";

/** Exhaustive by TYPE: a fourth privacy level stops this file compiling. */
const PRIVACY_LABELS: Record<Group["privacyLevel"], { className: string }> = {
  public_group: {
    className: "bg-success-muted text-success-muted-foreground high-contrast:shadow-[inset_0_0_0_1px_currentColor]",
  },
  private_group: {
    className: "bg-warning-muted text-warning-muted-foreground high-contrast:shadow-[inset_0_0_0_1px_currentColor]",
  },
  secret_group: {
    className: "bg-gray-100 text-muted-foreground dark:bg-gray-800 high-contrast:shadow-[inset_0_0_0_1px_currentColor]",
  },
};

/**
 * OSO-1377: a sub-group's parent, as a chip over its name, so a board's group
 * does not read as an association to join on its own. D12 (OSO-1452): the
 * whole path the viewer may see, root first, "Horne Land › Udvalg"; an
 * ancestor they may not see is left out by the server (`ancestors`).
 *
 * THE TOP LEVEL GIVES WAY FIRST. On a narrow card the root's name truncates
 * before the middle one, and the nearest parent's last of all: the nearest
 * is the one that says where the group is. Each level shrinks ten times
 * faster than the one after it, and the nearest does not shrink at all
 * until the others are gone (`NEAREST_WHOLE`).
 *
 * SEEN ONLY. A bare name read out means nothing, and read before the group's
 * own name it runs into it ("Albumklubben Bestyrelsen"). So the chip is
 * hidden from screen readers, and each caller says `ParentGroupSpoken` AFTER
 * the name. `flex w-fit`, not inline: an inline box sits on a line box as
 * tall as the parent's line-height, which cost a row its room.
 */
const SHRINK_FIRST = ["shrink-[100]", "shrink-[10]", NEAREST_WHOLE] as const;

export function ParentGroupChip({
  ancestors,
  wrap = false,
  className,
}: {
  ancestors: readonly { id: number; name: string }[];
  wrap?: boolean;
  className?: string;
}) {
  if (ancestors.length === 0) return null;
  const last = ancestors.length - 1;
  return (
    <span aria-hidden="true" className={cn("flex w-fit max-w-full items-center rounded-full bg-muted px-2 text-[0.6875rem] font-medium leading-4 text-muted-foreground", wrap && "flex-wrap", className)}>
      {ancestors.map((a, i) => (
        <span key={a.id} className={cn("flex min-w-0 items-center", !wrap && SHRINK_FIRST[Math.max(0, SHRINK_FIRST.length - 1 - (last - i))])}>
          {i > 0 && <span className="shrink-0 whitespace-pre">{PATH_SEPARATOR}</span>}
          <span className={wrap ? "min-w-0 break-words" : "min-w-0 truncate"}>{a.name}</span>
        </span>
      ))}
    </span>
  );
}

/** What a screen reader hears for the chip, placed after the group's name. */
export function ParentGroupSpoken({ ancestors }: { ancestors: readonly { name: string }[] }) {
  const t = useT(m);
  if (ancestors.length === 0) return null;
  return <span className="sr-only">{t.subGroupOf(spokenPath(ancestors))}</span>;
}

export function GroupCard({
  group,
  wrapName = false,
  describedBy,
  headingLevel = 3,
}: {
  group: Group;
  /** 2 where the cards sit straight under the page's h1 (Udforsk grupper's grid), 3 under a section's h2. */
  headingLevel?: 2 | 3;
  /** The whole name, over several lines — a card alone, as in an event's right-hand column — not cut to one. */
  wrapName?: boolean;
  /** Id of a line next to the card (a distance, an area) that belongs to its link. */
  describedBy?: string;
}) {
  const locale = useLocale();
  const t = useT(m);
  // An inherited admin (OSO-1508) is not in the group.
  const isMember = group.viewerMembership?.status === "active" && !group.viewerMembership.isInherited;
  const privacy = PRIVACY_LABELS[group.privacyLevel];
  // The text of the rendered markdown (OSO-1226): a card shows no "## ".
  const description = group.descriptionHtml ? cookedToPlainText(group.descriptionHtml) : null;
  const Heading = headingLevel === 2 ? "h2" : "h3";

  const initials = <GroupInitial id={group.id} name={group.name} cover className={`w-full ${COVER_ASPECT_CLASS} text-4xl font-bold`} />;
  return (
    <Link
      href={`/grupper/${group.slug}`}
      aria-describedby={describedBy}
      className="bg-surface rounded-card border border-border overflow-hidden hover:shadow-md transition-shadow block"
    >
      {/*
        THE SAME RATIO THE COVER WAS CROPPED TO (OSO-632, and OSO-626 before it).

        Both branches, and they have to stay together: the placeholder is what a
        group with no cover gets, so a fixed height on one and a ratio on the
        other would make two cards in one grid different heights.

        This was `h-32` — a fixed 128px against a 3:1 crop, so the thumbnail
        re-cropped the cover at whatever ratio the column happened to give. Same
        bug as the create-group preview, one screen over.
      */}
      {group.coverImageUrl ? (
        // A cover that fails twice is the initials, as a group with none.
        // LAZY: `/grupper` keeps every card it has scrolled past, so a long
        // scroll is thousands of covers. Eager, a re-render asked for all of
        // them at once and the edge's per-address limit answered most with 429
        // (2026-12-12: one browser, ~3,000 covers every 2-4 minutes).
        <RetryImg src={group.coverImageUrl} alt="" loading="lazy" decoding="async" className={`w-full ${COVER_ASPECT_CLASS} object-cover`} fallback={initials} />
      ) : (
        initials
      )}
      <div className="p-3">
        <ParentGroupChip ancestors={group.ancestors} wrap={wrapName} className="py-0.5 mb-1" />
        <div className={`flex gap-1.5 mb-0.5 ${wrapName ? "items-start" : "items-center"}`}>
          <Heading className={`font-semibold text-foreground text-sm ${wrapName ? "min-w-0 break-words" : "truncate"}`}>
            {group.name}
          </Heading>
          {isMember && (
            <span className="shrink-0 inline-flex items-center px-1.5 py-0.5 rounded text-[0.625rem] font-medium bg-primary-muted text-primary-muted-foreground">
              {t.member}
            </span>
          )}
        </div>
        <ParentGroupSpoken ancestors={group.ancestors} />
        <div className="flex items-center gap-2 text-xs text-subtle-foreground mt-0.5">
          <span>{memberCountLabel(group.memberCount, locale)}</span>
          <span className="text-subtle-foreground">&middot;</span>{/* i18n-ignore: a separator */}
          <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[0.625rem] font-medium ${privacy.className}`}>
            {t.privacy(group.privacyLevel)}
          </span>
        </div>
        {description && (
          <p className="text-xs text-muted-foreground mt-1 line-clamp-2">
            {description}
          </p>
        )}
      </div>
    </Link>
  );
}
