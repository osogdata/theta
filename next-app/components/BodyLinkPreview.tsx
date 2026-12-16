"use client";

import type { ReactNode } from "react";
import { useResolvedLinkPreview } from "@/lib/hooks/useResolvedLinkPreview";
import { useFeedItem } from "@/lib/hooks/useFeedItem";
import { useV1Event } from "@/lib/hooks/useEvents";
import { ChatPostCard } from "./ChatPostCard";
import { EventFeedCard } from "./EventFeedCard";
import { ThetaShareCard, isDrawableLinkPreview } from "./LinkPreviewCard";

/**
 * The card under a published post, for a link the body merely mentions.
 *
 * This is what the old system got from Discourse's onebox markup and the port
 * does not produce: the new renderer emits a plain anchor, by design — a
 * preview is a crawl result, not a property of the text. So the card is derived
 * at READ time from the link itself, which also means it matches what the
 * author saw in the composer, because both go through the same resolver.
 *
 * Renders NOTHING when the link cannot be previewed, including when the target
 * is a Theta thing this reader may not see. The anchor is still in the body, so
 * they keep the link — they just do not get told what is behind it.
 *
 * IT OWNS ITS OWN TOP MARGIN, so that "nothing" really is nothing. The spacing
 * used to live on a wrapper in `RichContent`, which had no way to know whether
 * a card was coming: when this returned `null` the wrapper stayed and left a
 * stray gap between the body and whatever followed. Pre-existing for
 * `kind: "none"`, and OSO-616's null-for-an-unknown-kind made it reachable for
 * a second reason — so the margin moved to the element that knows.
 */
export function BodyLinkPreview({
  url,
  gapClass,
  chat,
  compact,
}: {
  url: string;
  gapClass: string;
  /**
   * In a chat message (OSO-1612): a link to a post or an event the reader may
   * see becomes the card a group's chat draws for a new one (`ChatPostCard`),
   * with the post's reactions, Kommenter and the answer to the event. The
   * preview resolving at all is the "may see". Posts and comments (no `chat`)
   * keep the static card.
   *
   * A bubble draws its link card in two places, because its joined shape
   * clips and the live card's menu and answer list open past its edge:
   * `joined` is the piece in the shape (every link but a post's or event's),
   * `below` the live card alone, as a block under it. `inline`, a channel
   * row, has no shape: whichever it is, in place.
   */
  chat?: "inline" | "joined" | "below";
  /** The post has pictures of its own: the side-by-side card (`ThetaShareCard`). */
  compact?: boolean;
}) {
  const { data } = useResolvedLinkPreview(url);
  if (!data || data.kind === "none") return null;
  const preview = data.preview;
  if (!isDrawableLinkPreview(preview)) return null;
  const card = <ThetaShareCard preview={preview} compact={compact} />;
  const live = chat !== undefined && (preview.kind === "post" || preview.kind === "event");
  if (chat === (live ? "joined" : "below")) return null;
  if (live && preview.kind === "post") {
    return <div className={gapClass}><LivePost id={preview.id} fallback={card} /></div>;
  }
  if (live && preview.kind === "event") {
    return <div className={gapClass}><LiveEvent id={preview.id} fallback={card} /></div>;
  }
  return <div className={gapClass}>{card}</div>;
}

/** The post, read once (no poll of its own); the static card until it is here, or if it cannot be read. */
function LivePost({ id, fallback }: { id: number; fallback: ReactNode }) {
  const { data: post } = useFeedItem(id, undefined, { live: false });
  // The thread is the post page's: a card carries no comments.
  return post ? <ChatPostCard post={{ ...post, comments: [] }} showGroup /> : fallback;
}

/** The event, read once like the post. It has no card post here: who made it and when are the event's own. */
function LiveEvent({ id, fallback }: { id: number; fallback: ReactNode }) {
  const { data: event } = useV1Event(id, { live: false });
  return event ? <EventFeedCard post={{ author: event.createdBy, createdAt: event.createdAt }} event={event} compact /> : fallback;
}
