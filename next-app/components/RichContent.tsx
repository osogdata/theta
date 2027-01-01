"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AudioPlayer } from "./AudioPlayer";
import { LinkPreview } from "./LinkPreview";
import { BodyLinkPreview } from "./BodyLinkPreview";
import { findFirstLinkInHtml, sameLinkTarget } from "@/lib/linkDetect";
import { stripTrackers, tidyBodyLinks, unescapeHtml } from "@/lib/linkText";
import { useResolvedLinkPreview } from "@/lib/hooks/useResolvedLinkPreview";
import { isDrawableLinkPreview } from "./LinkPreviewCard";
import { PostHtml } from "./PostHtml";
import { FileChip } from "./FileChip";
import { VideoPlayer } from "./VideoPlayer";
import { YouTubeEmbed } from "./YouTubeEmbed";
import { YouTubeList } from "./YouTubeList";
import type { UploadStatus } from "@/lib/postRaw";
import {
  processCooked,
  extractOneboxes,
  extractYoutubeEmbeds,
  extractAndStripAudio,
  extractAndStripFiles,
  extractAndStripImages,
  isEmojiOnlyBody,
  cookedToPlainText,
} from "@/lib/processCooked";
import { cn } from "./ui/cn";
import { GifCell } from "./ui/Gif";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cRichContent";
import type { OneboxRef, FileRef } from "@/lib/processCooked";
import { withAltText } from "@/lib/altText";

/**
 * Which surface the content is rendered on. Controls how much vertical room
 * the image gallery and YouTube embeds are allowed to take — a post can afford
 * a 340px gallery, a chat bubble cannot.
 */
type RichContentDensity = "post" | "comment" | "message";

type DensitySpec = {
  /** Margin above each block that hangs off the body. */
  gap: string;
  /** Max height of a lone image (rendered `object-contain`). */
  single: string;
  /** Fixed height of the 2-up grid. */
  pair: string;
  /** Fixed height of the 3-up / 4-up grid. */
  many: string;
  /** Gallery corner treatment — posts run edge-to-edge, bubbles are rounded. */
  frame: string;
  /** Width for YouTube embeds and video attachments. Must be a definite width, not a
   *  percentage: a chat bubble is shrink-to-fit, so `min(100%,…)` resolves
   *  against an indefinite width and collapses the embed to 0×0. */
  video: string;
  /**
   * Max height of a video attachment, in px — `single` again, as a NUMBER,
   * because `VideoPlayer` derives a width from it as well as a height
   * (OSO-665). Keep the two in step: a clip is not entitled to more vertical
   * room than a picture on the same surface, and before this it took nearly
   * twice as much.
   */
  videoHeight: number;
  /** How much body a `collapsible` surface shows before "Vis mere". */
  clamp: string;
  /**
   * The plain-text length below which the clamp is not applied at all — a cheap
   * floor, not the decision. `clamp` decides what is hidden and the measurement
   * further down decides whether anything is; this only spares every short body
   * a `-webkit-box` it could never fill. Erring high costs a middling body on a
   * narrow screen its fold, and nothing else.
   */
  foldFloorChars: number;
};

const DENSITY: Record<RichContentDensity, DensitySpec> = {
  post: {
    gap: "mt-3",
    single: "max-h-[480px]",
    pair: "h-[240px] sm:h-[300px]",
    many: "h-[280px] sm:h-[340px]",
    frame: "",
    video: "",
    videoHeight: 480,
    clamp: "line-clamp-12",
    foldFloorChars: 800,
  },
  comment: {
    gap: "mt-2",
    single: "max-h-[280px]",
    pair: "h-[150px] sm:h-[180px]",
    many: "h-[180px] sm:h-[220px]",
    frame: "rounded-lg overflow-hidden",
    video: "w-[360px] max-w-full",
    videoHeight: 280,
    clamp: "line-clamp-7",
    foldFloorChars: 450,
  },
  message: {
    gap: "mt-2",
    single: "max-h-[200px]",
    pair: "h-[110px] sm:h-[130px]",
    many: "h-[130px] sm:h-[160px]",
    frame: "rounded-lg overflow-hidden",
    video: "w-[320px] max-w-full",
    videoHeight: 200,
    // Never used — no DM surface passes `collapsible`. Present so the record
    // is exhaustive by type rather than by a caller remembering.
    clamp: "line-clamp-7",
    foldFloorChars: 450,
  },
};

interface RichContentProps {
  /** Discourse cooked HTML. */
  html: string | null | undefined;
  /** Server-provided gallery images (post/comment/message `image_urls`). */
  images?: string[];
  /** Optimised variants for the grid, if the server sent them. An object is a
   *  ready VIDEO's cell (OSO-919): its poster, cropped like a picture, under a
   *  play badge — `null` when the job wrote none, which leaves a dark cell. */
  /** A GIF comes as `{ gif }` (`gridItem`), so its cell gets a pause button (WCAG 2.2.2). */
  gridImages?: Array<GridItem>;
  /**
   * Each `gridImages` cell's description, by index (OSO-1339) — the uploader's
   * words for a picture or a video, `null` for none. Read into the cell's
   * button name ("Vis billede 1: …", "Afspil video 2: …") or, with nothing to
   * open, its `alt`.
   */
  gridAlts?: Array<string | null>;
  /** Video attachments (post/comment/message `attachments` of kind `video`).
   *  Rendered as players that never autoplay — see `VideoPlayer`.
   *
   *  `url` is `null` and `status` is not `ready` for a clip the worker is
   *  still encoding or could not encode (OSO-490); the player draws the
   *  placeholder or the error chip. Such a row reaches nobody but the author,
   *  so `onRemove` is set by the caller only when the viewer may edit — and
   *  `removeLabel` is the caller's word for what pressing it does, because on
   *  a row that is only this video it is a delete and not an edit. */
  videos?: Array<{
    url: string | null;
    /** The adaptive HLS source for a Bunny-hosted video (OSO-645); `null` for a
     *  local video, whose `url` is a directly playable MP4. */
    hlsUrl?: string | null;
    filename?: string;
    posterUrl?: string | null;
    /** The clip's pixel dimensions, so the player reserves its exact box
     *  instead of guessing a shape and jumping (OSO-665). Nullable on the wire
     *  — Bunny can answer without them — and `VideoPlayer` measures the
     *  element in that case. */
    width?: number | null;
    height?: number | null;
    status?: UploadStatus;
    onRemove?: () => void;
    removeLabel?: string;
    removeBusy?: boolean;
    /** What the uploader wrote about it (OSO-1339). */
    altText?: string | null;
  }>;
  /**
   * The link whose preview card the author closed in the composer — OSO-568.
   *
   * The card below is DERIVED from the body, not stored in it, so this is the
   * only record that the author said no to it. Compared, never rendered.
   *
   * Optional because two surfaces have nothing to pass: a DM has no such field
   * (and its composer draws no preview to dismiss), and the legacy `oneboxes`
   * path below is markup inside a migrated Discourse body rather than a card
   * this app decided to draw — nothing can dismiss one, so nothing suppresses
   * one.
   */
  dismissedLinkPreviewUrl?: string | null;
  /** Controls gallery height + embed width. */
  density?: RichContentDensity;
  /**
   * Fold a long body down to a few lines with a "Vis mere" button (OSO-606).
   *
   * OPT-IN, because "long" is not a property of the text — it is a property of
   * the surface. A post on its own page is not too long: you opened it to read
   * it. The same post in a feed is a wall between you and the next one, which
   * is what the reporter photographed. So `PostCard` passes this on `feed` and
   * not on `detail`; comments pass it everywhere, since a long comment is long
   * on every screen it appears on.
   *
   * Only the WRITTEN BODY folds. Pictures, video, files and link cards stay
   * where they are — they are what the post is *about* as often as the text
   * is, and a photo hidden behind a "Vis mere" is a photo nobody sees.
   */
  collapsible?: boolean;
  /** Extra classes for the prose container. */
  className?: string;
  /** Called when a gallery image is clicked, with its index. When omitted, images are not clickable. */
  onImageClick?: (index: number) => void;
  /**
   * `chat`: channel mode's message row (OSO-855), where the card's layout
   * reads as a feed. Images become fixed squares in a row that wraps, and
   * every block hanging off the body — link cards, players, embeds, files —
   * is capped in width and sits at the left, the way a chat shows them.
   */
  layout?: "card" | "chat";
  /**
   * A DM bubble's two halves (OSO-936). `body` is the written text, with the
   * audio and file links in it; `media` is what hangs UNDER the bubble, joined
   * to it — link cards, players and pictures. Each media block is then a bare
   * piece with no gap or frame of its own: the caller's wrapper rounds and
   * clips the joined shape (`MessageBubble`'s `JOINED`). Omitted: everything,
   * as on every other surface.
   */
  part?: "body" | "media" | "card";
  /** Group this content is shown in — forwarded to the @mention hover-card so
   *  it's as contextual as the one already shown for post/comment authors. */
  categoryId?: number;
}

/**
 * The one renderer for a cooked Discourse body and everything that hangs off
 * it: audio players, video attachments, YouTube embeds, a bounded image
 * gallery and link-preview cards. Every surface that shows cooked HTML (posts, comments, DMs) should go
 * through this so a link in a DM looks like a link in a post.
 *
 * The lightbox is deliberately *not* owned here — callers already keep that
 * state (and the post lightbox carries reactions and a comment box). We only
 * report which index was clicked.
 */
export function RichContent({
  html,
  images,
  gridAlts,
  gridImages,
  videos,
  dismissedLinkPreviewUrl,
  density = "post",
  collapsible = false,
  className,
  onImageClick,
  categoryId,
  layout = "card",
  part,
}: RichContentProps) {
  const d = DENSITY[density];
  const chat = layout === "chat";
  const pieces = part === "media";
  const gap = pieces ? "" : d.gap;
  // The link card carries its own 400px cap (`LINK_CARD_FRAME`).
  const block = chat ? `${gap} max-w-xl` : gap;
  const linkBlock = pieces ? JOINED_CARD : chat ? `${gap} max-w-[400px]` : gap;
  // A player under a bubble spans the joined shape like the card does.
  const videoBlock = `${block} ${d.video}${pieces ? " min-w-full" : ""}`.trim();
  const t = useT(m);
  const [expanded, setExpanded] = useState(false);

  const { bodyHtml: cookedBody, videoIds, audioFiles, files, strippedImages, oneboxes, bareLink } =
    useMemo(() => {
    if (!html) {
      return {
        bodyHtml: "",
        videoIds: [] as string[],
        audioFiles: [] as Array<{ src: string; filename: string }>,
        files: [] as FileRef[],
        strippedImages: [] as string[],
        oneboxes: [] as OneboxRef[],
        bareLink: null as string | null,
      };
    }
    // Oneboxes must be read off the *raw* HTML: processCooked deletes the
    // resolved card, and the title/description/thumbnail/favicon Discourse
    // already fetched only exist inside it. Seeding LinkPreview with them keeps
    // the card identical to what Discourse rendered, with no /api/og round-trip.
    const oneboxes = extractOneboxes(html);
    // Order matters. Audio first (attachment anchors would otherwise survive
    // into the body), then the remaining (non-audio) attachment anchors —
    // otherwise they'd render as bare links — then processCooked — its
    // YouTube-onebox rule matches on the thumbnail <img>, so images must not
    // be stripped before it — then the embeds, then the images.
    const { html: noAudio, audioFiles } = extractAndStripAudio(html);
    const { html: noFiles, files } = extractAndStripFiles(noAudio);
    const { html: noVideo, videoIds } = extractYoutubeEmbeds(processCooked(noFiles));
    const { html: bodyHtml, images: strippedImages } = extractAndStripImages(noVideo);
    // The port's renderer emits plain anchors, so a post with a link has no
    // onebox to extract. Fall back to the first anchor — but only when there
    // is no onebox, so migrated posts that still carry one are unaffected and
    // never show two cards for the same link.
    const bareLink = oneboxes.length === 0 ? findFirstLinkInHtml(bodyHtml) : null;
    return { bodyHtml, videoIds, audioFiles, files, strippedImages, oneboxes, bareLink };
  }, [html]);

  /**
   * …UNLESS THE AUTHOR ALREADY SAID NO TO IT (OSO-568).
   *
   * Outside the memo above because it is not a fact about the html: the same
   * body renders with or without the card depending on what its author sent.
   * `sameLinkTarget` rather than `===` because the composer and the rendered
   * `href` spell the same url differently — see its header for the two ways.
   */
  const dismissed = sameLinkTarget(bareLink, dismissedLinkPreviewUrl);
  // The card's own link goes without its trackers too (OSO-1675). `bareLink`
  // is the href as the markup spells it, so `&amp;` is undone first.
  const previewLink = bareLink && !dismissed ? stripTrackers(unescapeHtml(bareLink)) : null;

  // Every shared link short and without its trackers (OSO-1675). Hiding the
  // one that ends the body is `CardAwareBody`'s, further down.
  const bodyHtml = useMemo(() => tidyBodyLinks(cookedBody, null), [cookedBody]);

  // The server strips uploads out of `body_html` and sends them as `image_urls`
  // instead, so on that surface `strippedImages` comes back empty and the prop
  // supplies the gallery. On surfaces whose server leaves the images in the
  // cooked HTML (DMs) the stripped ones are the gallery. The prop wins when it
  // has anything, so a body that still contains its uploads never shows them twice.
  const gallery = images && images.length > 0 ? images : strippedImages;
  // Optimised variants only line up with the prop-supplied list.
  const grid =
    images && images.length > 0 && gridImages && gridImages.length > 0
      ? gridImages
      : gallery;
  // Descriptions line up with `gridImages` only, like the variants.
  const alts = grid === gridImages ? gridAlts : undefined;
  const altAt = (i: number) => alts?.[i] || null;
  const imageLabel = (i: number) => withAltText(t.showImage(i + 1), altAt(i));

  const count = gallery.length;
  const hasBody = bodyHtml.trim().length > 0;

  /**
   * IS ANYTHING ACTUALLY HIDDEN BEHIND "VIS MERE"?
   *
   * The browser is asked, not the character count. Until OSO-668 the count was
   * the whole decision, and it restated the clamp in characters at an assumed
   * ~70 to a line — but a wide desktop column holds closer to 100. A
   * 460-character comment cleared the threshold, `line-clamp-7` cut nothing,
   * and the reader got a button that revealed text already on the screen.
   *
   * `scrollHeight > clientHeight` is that question answered at the width the
   * reader is actually at, and the observer keeps the answer true as fonts, a
   * rotation or a late card change the height. The character count survives
   * only as a floor (`foldFloorChars`): under it we do not clamp, so we do not
   * measure either.
   */
  const bodyRef = useRef<HTMLDivElement>(null);
  const [bodyOverflows, setBodyOverflows] = useState(false);
  const clampable =
    collapsible && hasBody && cookedToPlainText(bodyHtml).length > d.foldFloorChars;
  const folded = clampable && !expanded;

  useEffect(() => {
    const el = bodyRef.current;
    // Expanded, the clamp is off and nothing is clipped, so measuring would
    // answer "no" and take away the "Vis mindre" that got the reader here.
    if (!folded || !el) return;
    // The +1 is sub-pixel rounding: a clamped box can report a scrollHeight a
    // fraction taller than itself with nothing at all behind the fold.
    const measure = () => setBodyOverflows(el.scrollHeight > el.clientHeight + 1);
    // The first measurement is the whole point: the answer does not exist
    // until the browser has laid the clamped body out.
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [folded, bodyHtml]);

  // `clampable` as well, so a body edited down to nothing cannot leave a
  // button behind while the effect is early-returning on an expanded reader.
  const canToggle = clampable && bodyOverflows;

  /**
   * EMOJI SIZING BELONGS HERE, NOT IN EACH CALLER'S CLASS STRING.
   *
   * It was in three of them, at three values — 1.2em in a DM, `h-5 w-5` in a
   * comment, and in a post no size at all, so a custom emoji rendered at the
   * upload's own pixel size (OSO-450). `.theta-emoji-scale` in `globals.css`
   * is the single rule; this is the one renderer every cooked body goes
   * through, so attaching it here reaches posts, comments and DMs at once.
   *
   * `theta-emoji-only` is the double-size case, and "only" is taken
   * literally: nothing but emoji in the body AND nothing hanging off it, so a
   * photo with an emoji caption stays ordinary size.
   */
  const emojiOnly =
    isEmojiOnlyBody(bodyHtml) &&
    count === 0 &&
    oneboxes.length === 0 &&
    !previewLink &&
    videoIds.length === 0 &&
    audioFiles.length === 0 &&
    files.length === 0 &&
    (videos?.length ?? 0) === 0;

  const showBody = part === undefined || part === "body";
  const showMedia = part === undefined || part === "media";
  // Only where this same render draws the card under the body: a group's
  // description (`part="body"`) has none, and a DM keeps its address.
  const hideForCard = part === undefined && density !== "message" ? previewLink : null;
  // A chat message (OSO-1612): a post or event link is its live card. A bubble
  // draws that as `part="card"`, a block under its joined shape, which keeps
  // every other link's card; a row has no shape and draws both in place.
  const chatCard = density !== "message" ? undefined : part === "media" ? "joined" : part === "card" ? "below" : "inline";

  return (
    <>
      {showBody && hasBody && (
        <CardAwareBody cooked={cookedBody} html={bodyHtml} url={hideForCard}>
          {(html) => (
            <PostHtml
              html={html}
              className={cn(
                className,
                "theta-emoji-scale",
                emojiOnly && "theta-emoji-only",
                folded && d.clamp,
              )}
              categoryId={categoryId}
              bodyRef={bodyRef}
            />
          )}
        </CardAwareBody>
      )}

      {showBody && canToggle && (
        <button
          type="button"
          onClick={() => setExpanded((open) => !open)}
          aria-expanded={expanded}
          className="text-sm font-medium text-primary hover:underline mt-1"
        >
          {expanded ? t.showLess : t.showMore}
        </button>
      )}

      {showMedia && oneboxes.map((onebox) => (
        <div key={onebox.url} className={linkBlock}>
          <LinkPreview url={onebox.url} seed={onebox} />
        </div>
      ))}

      {(showMedia || part === "card") && previewLink && (
        <BodyLinkPreview
          url={previewLink}
          gapClass={part === "card" ? "mt-1 w-[400px] max-w-full" : linkBlock}
          chat={chatCard}
          // The post's own pictures, video or YouTube player are its big
          // picture; the link card steps down to the side-by-side shape
          // beside them (OSO-1675).
          compact={density === "post" && !chat && (count > 0 || (videos?.length ?? 0) > 0 || videoIds.length > 0)}
        />
      )}

      {/* Several links: one player and a row for each other one (OSO-1520).
          A DM keeps a player per link. */}
      {showMedia && density !== "message" && videoIds.length > 0 && (
        <YouTubeList videoIds={videoIds} className={videoBlock} />
      )}
      {showMedia && density === "message" && videoIds.map((id) => (
        <div key={id} className={videoBlock}>
          <YouTubeEmbed videoId={id} />
        </div>
      ))}

      {showBody && audioFiles.map((af, i) => (
        <div key={`${af.src}-${i}`} className={block}>
          <AudioPlayer src={af.src} filename={af.filename} />
        </div>
      ))}

      {showMedia && (videos ?? []).map((v, i) => (
        // KEYED BY POSITION, not by url: a clip that is still encoding has NO
        // url, so two of them on one post would collide on `null-…` and React
        // would reuse one player's state for the other (OSO-490).
        <div key={`video-${i}`} className={videoBlock}>
          <VideoPlayer
            src={v.url}
            hlsUrl={v.hlsUrl ?? undefined}
            filename={v.filename}
            poster={v.posterUrl ?? undefined}
            width={v.width}
            height={v.height}
            maxHeight={d.videoHeight}
            status={v.status}
            onRemove={v.onRemove}
            removeLabel={v.removeLabel}
            removeBusy={v.removeBusy}
            description={v.altText}
          />
        </div>
      ))}

      {showBody && files.map((f, i) => (
        <div key={`${f.href}-${i}`} className={block}>
          <FileChip name={f.filename} meta={fileMeta(f)} href={f.href} />
        </div>
      ))}

      {/* Grid with a *fixed* height on the multi-image layouts:
          without one the cells grow to the images' natural aspect ratio and a
          couple of portrait phone screenshots turn the gallery into a wall
          taller than the post itself (OSO-324). */}
      {showMedia && count > 0 && chat && (
        <div data-testid="rich-content-strip" className={`${gap} flex flex-wrap gap-2`}>
          {grid.map((item, i) => {
            const cell = "relative size-28 sm:size-40 shrink-0 overflow-hidden rounded-lg border border-border bg-muted";
            if (isGifItem(item))
              return (
                <GifCell
                  // By the GIF, so its pause stays with it if the list changes; the
                  // place too, for the same GIF attached twice.
                  key={`${item.gif}#${i}`}
                  src={item.gif}
                  className={cell}
                  imgClassName="w-full h-full object-cover"
                  label={imageLabel(i)}
                  alt={altAt(i)}
                  onOpen={onImageClick && (() => onImageClick(i))}
                />
              );
            const picture = (
              <GridPicture
                item={item}
                className="w-full h-full object-cover"
                alt={onImageClick ? null : altAt(i)}
              />
            );
            return onImageClick ? (
              <button
                key={i}
                type="button"
                onClick={() => onImageClick(i)}
                aria-label={typeof item === "string" ? imageLabel(i) : withAltText(t.playVideo(i + 1), altAt(i))}
                className={`${cell} cursor-pointer`}
              >
                {picture}
              </button>
            ) : (
              <div key={i} className={cell}>
                {picture}
              </div>
            );
          })}
        </div>
      )}

      {showMedia && count > 0 && !chat && (
        <div
          data-testid="rich-content-gallery"
          className={`${gap} grid gap-0.5 ${pieces ? "" : d.frame} ${
            count === 1
              ? "grid-cols-1"
              : count === 2
                ? `grid-cols-2 ${d.pair}`
                : `grid-cols-2 grid-rows-2 ${d.many}`
          }`.replace(/\s+/g, " ").trim()}
        >
          {grid.slice(0, 4).map((item, i) => {
            const isSingle = count === 1;
            const spanClass = count === 3 && i === 0 ? "row-span-2" : "";
            const showOverlay = count > 4 && i === 3;
            const singlePhoto = isSingle && density === "post" && typeof item === "string";
            const cellClass = cn(
              "relative overflow-hidden",
              !singlePhoto && "bg-muted",
              spanClass,
              onImageClick && "cursor-pointer",
              isSingle ? "flex items-center justify-center" : "min-h-0",
            );

            // Cropped from the top, not the middle (OSO-1675): a screenshot of
            // text then shows where it starts, and a portrait keeps its head.
            const imgClass = isSingle ? `max-w-full ${d.single} block` : "w-full h-full object-cover object-top";
            const overlay = showOverlay && (
              <div className="absolute inset-0 bg-black/50 flex items-center justify-center">
                <span className="text-white text-2xl font-bold">+{count - 4}</span>
              </div>
            );
            if (isGifItem(item))
              return (
                <GifCell
                  // By the GIF, so its pause stays with it if the list changes; the
                  // place too, for the same GIF attached twice.
                  key={`${item.gif}#${i}`}
                  src={item.gif}
                  className={cellClass}
                  imgClassName={imgClass}
                  label={imageLabel(i)}
                  alt={altAt(i)}
                  onOpen={onImageClick && (() => onImageClick(i))}
                  overlay={overlay}
                />
              );
            const picture = (
              <>
                <GridPicture item={item} className={imgClass} alt={onImageClick ? null : altAt(i)} />
                {overlay}
              </>
            );

            return onImageClick ? (
              <button
                key={i}
                type="button"
                onClick={() => onImageClick(i)}
                aria-label={typeof item === "string" ? imageLabel(i) : withAltText(t.playVideo(i + 1), altAt(i))}
                className={cellClass}
              >
                {picture}
              </button>
            ) : (
              <div key={i} className={cellClass}>
                {picture}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

/**
 * A link card as a piece of a DM's joined shape (OSO-936). The piece takes the
 * card's border, because the shape's rounding clips it, and a border on the
 * card inside would be cut off at the curve.
 *
 * WIDTH: it counts as 400px when the shape sizes itself, so a short "Ok" over
 * a card is a 400px shape, but then fills whatever the shape became
 * (`min-w-full` resolves only once the shape's width is known), so a long
 * message's card lines up with its edges instead of centring at 400px.
 */
const JOINED_CARD =
  "w-[400px] min-w-full max-w-full border border-border *:max-w-none *:rounded-none *:border-0";

/**
 * One grid cell's picture: the image, or a video's poster under a play badge.
 * A poster that fails to load (older clips' posters 404, see the group media
 * page's `VideoTile`) falls back to the dark cell, not a broken-image glyph.
 */
type GridItem = string | { poster: string | null } | { gif: string };

/**
 * THE LINK IN THE TEXT, WHEN THE CARD UNDER IT IS THE SAME LINK (OSO-1675).
 *
 * A bare address that ends the body is hidden while its card is drawn, or
 * still on its way: the common case then never shows the address and takes
 * it away again. A link that resolves to no card, or a request that cannot go
 * out (offline), puts it back, so a reader never loses a link.
 *
 * A component of its own, and only for a body with such a card, so the query
 * (`BodyLinkPreview`'s own, so one request) runs nowhere else: a body with no
 * link asks for nothing, and needs no query client.
 */
function CardAwareBody({
  cooked,
  html,
  url,
  children,
}: {
  /** The body before `tidyBodyLinks`, which this runs again with the link to hide. */
  cooked: string;
  /** The body as drawn when nothing is hidden. */
  html: string;
  url: string | null;
  children: (html: string) => ReactNode;
}) {
  if (!url) return <>{children(html)}</>;
  return <HidingBody cooked={cooked} url={url}>{children}</HidingBody>;
}

function HidingBody({ cooked, url, children }: { cooked: string; url: string; children: (html: string) => ReactNode }) {
  const { data, isError, fetchStatus } = useResolvedLinkPreview(url);
  // Data first: a failed or paused REFETCH still has the card on screen.
  const drawn =
    data !== undefined
      ? data.kind === "preview" && isDrawableLinkPreview(data.preview)
      : !isError && fetchStatus !== "paused";
  const html = useMemo(() => tidyBodyLinks(cooked, drawn ? url : null), [cooked, drawn, url]);
  // A body that was only the link leaves no empty box above the card.
  return html.trim() ? <>{children(html)}</> : null;
}

function isGifItem(item: GridItem): item is { gif: string } {
  return typeof item !== "string" && "gif" in item;
}

function GridPicture({
  item,
  className,
  alt,
}: {
  item: Exclude<GridItem, { gif: string }>;
  className: string;
  /** The description, when no button around the picture already says it. */
  alt?: string | null;
}) {
  const [failedPoster, setFailedPoster] = useState<string | null>(null);
  const video = typeof item !== "string";
  const src = !video ? item : item.poster === failedPoster ? null : item.poster;
  return (
    <>
      {src && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt={alt ?? ""}
          loading="lazy"
          decoding="async"
          className={className}
          onError={video ? () => setFailedPoster(src) : undefined}
        />
      )}
      {video && (
        <span className={cn("absolute inset-0 flex items-center justify-center", !src && "bg-black")}>
          <span className="w-11 h-11 rounded-full bg-black/55 text-white flex items-center justify-center">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M8 5.5v13l11-6.5z" />
            </svg>
          </span>
        </span>
      )}
    </>
  );
}

/** "PDF · 149 KB", or just whichever half is available. */
function fileMeta(f: FileRef): string | undefined {
  const parts = [f.ext && f.ext.toUpperCase(), f.size].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}
