"use client";

import { useEffect, useId, useRef, useState } from "react";
import { previewSrc, type Attachment } from "@/lib/postRaw";
import { MAX_ALT_TEXT_LENGTH, describable } from "@/lib/altText";
import { FileChip } from "./FileChip";
import { Textarea } from "./ui/Textarea";
import { Fold } from "./ui/Fold";
import { useT } from "@/lib/i18n/client";
import common from "@/lib/i18n/messages/common";
import m from "@/lib/i18n/messages/cAttachments";

/**
 * What a composer or editor has attached: images and video as reorderable
 * thumbnails, other files as chips.
 *
 * Reordering uses arrows rather than drag-and-drop — the same control on a
 * phone, a trackpad and a keyboard — and only media is reorderable, since
 * order is what decides the gallery layout. Files render as a list either way.
 */
/**
 * Make the tile show a frame, not an empty square (OSO-486).
 *
 * `preload="metadata"` gets the header — duration, dimensions — and on desktop
 * Chrome and Firefox the element paints the first frame off the back of it.
 * iOS Safari does not: it holds the metadata and paints nothing until a frame
 * has actually been decoded, so the tray tile stayed the bare `bg-muted` grey
 * with a play badge floating on it. That is what was reported — a video with
 * no thumbnail the moment it was attached, on the composer's own preview,
 * before any post exists and so before the transcode job's poster
 * (media-pipeline §3.6) has anything to do with it.
 *
 * Nudging `currentTime` off zero forces the decode, and the frame it lands on
 * is the thumbnail. A clip shorter than the seek target would clamp to its own
 * end — often a fade to black — so anything under 0.2 s seeks to its midpoint
 * instead.
 */
function paintFirstFrame(event: React.SyntheticEvent<HTMLVideoElement>) {
  const video = event.currentTarget;
  if (video.currentTime > 0) return;
  const duration = video.duration;
  video.currentTime = Number.isFinite(duration) && duration < 0.2 ? duration / 2 : 0.1;
}

/**
 * A fraction as whole per cent, FLOORED (OSO-705). The bytes are not the whole
 * wait — a Bunny upload hashes the file first and the ticket and the last
 * chunk's acknowledgement come after — so rounding 0.999 up to 100 leaves a
 * bar that says "done" while the tile is still working and the button still
 * disabled. Flooring says 99 until it is genuinely finished, at which point
 * the tile stops being an upload at all.
 */
function percent(fraction: number): number {
  return Math.max(0, Math.min(99, Math.floor(fraction * 100)));
}

export function AttachmentTray({
  attachments,
  onRemove,
  onMove,
  onAltTextChange,
  size = "md",
}: {
  attachments: Attachment[];
  onRemove: (id: string) => void;
  /**
   * Indices are into the full attachment list, not the media subset. Left
   * out, the tiles have no ‹ › (a message's few pictures go as picked).
   */
  onMove?: (from: number, to: number) => void;
  /**
   * Draws a description field under the tiles for each picture (OSO-1339).
   * Every composer that sends `altText` passes `useAttachments().setAltText`.
   */
  onAltTextChange?: (id: string, text: string) => void;
  /** "sm" for the tighter comment rows. */
  size?: "sm" | "md";
}) {
  const t = useT(m);
  const tc = useT(common);
  const media = attachments
    .map((a, index) => ({ a, index }))
    .filter(({ a }) => a.kind !== "file");
  const files = attachments.filter((a) => a.kind === "file");

  const small = size === "sm";
  const btn = small ? "w-6 h-6" : "w-7 h-7";
  const icon = small ? 11 : 13;

  return (
    <div className={small ? "mt-2 space-y-2" : "mt-3 space-y-2"}>
      {media.length > 0 && (
        <ul
          className={`grid gap-2 ${small ? "grid-cols-4 sm:grid-cols-6" : "grid-cols-3 sm:grid-cols-4"}`}
        >
          {media.map(({ a, index }, position) => (
            <li
              key={a.id}
              className="relative aspect-square rounded-lg overflow-hidden bg-muted"
            >
              {a.kind === "video" ? (
                <>
                  {/* A silent, never-playing still: this tile is a thumbnail,
                      so it loads the header for its first frame and nothing
                      more, and it stays inline on iOS (OSO-437). */}
                  <video
                    src={previewSrc(a)}
                    className="w-full h-full object-cover"
                    muted
                    playsInline
                    preload="metadata"
                    onLoadedMetadata={paintFirstFrame}
                  />
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                    <div className="w-9 h-9 rounded-full bg-black/60 flex items-center justify-center">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="white">
                        <path d="M8 5v14l11-7z" />
                      </svg>
                    </div>
                  </div>
                </>
              ) : (
                <img src={previewSrc(a)} alt="" className="w-full h-full object-cover" />
              )}

              {/* WHICH WAIT THIS IS (OSO-490, then OSO-578). There are two of
                  them now and they ask opposite things of the member:

                    UPLOADER…  bytes are going up. You MUST wait — the
                               attachment has no id yet, so it cannot reach the
                               request, and "Opret opslag" is disabled.
                    BEHANDLES  the server is transcoding. You must NOT wait —
                               the button is live and the row publishes itself
                               when the video lands.

                  Only the second one had words. The first was a bare spinner
                  over the tile, so the disabled button looked like it was
                  waiting for the transcode — the one thing it is not waiting
                  for. Both now say which wait they are, in the same corner, so
                  the difference is readable rather than inferable.

                  The row stays removable and reorderable while it encodes; it
                  is not removable while it uploads, because there is nothing
                  on the server to remove yet.

                  TOP-LEFT, NOT BOTTOM-LEFT: the reorder row below is
                  `bottom-1 left-1 right-1` and renders after this, so a
                  bottom-left badge is painted over by the "flyt til venstre"
                  arrow the moment there is more than one attachment — which
                  is exactly when a member most needs to know which tile is
                  the one still encoding. Top-right is the remove button; top
                  -left is the corner nothing else claims.

                  `failed` IS BADGED TOO, and it is the tile with no preview to
                  explain itself: `url` is null, so the video element has
                  nothing to paint and the square is otherwise blank. An editor
                  opened on a post whose transcode failed is the one place this
                  is reached (`fromDocument` carries the status through). */}
              {(a.uploading || a.status !== "ready") && (
                <span
                  // `z-10`: the uploading overlay below is a sibling painted
                  // after this one, so without it the badge is under the dim.
                  className={`absolute top-1 left-1 z-10 px-1.5 py-0.5 rounded-full text-[0.625rem] font-medium leading-none ${
                    !a.uploading && a.status === "failed"
                      ? "bg-destructive-solid text-destructive-foreground"
                      : "bg-black/70 text-white"
                  }`}
                >
                  {a.uploading
                    ? a.progress == null
                      ? t.uploading
                      : t.uploadingPercent(percent(a.progress))
                    : a.status === "failed"
                      ? t.failed
                      : t.processing}
                </span>
              )}

              {a.uploading ? (
                <div className="absolute inset-0 bg-black/40 flex items-center justify-center px-3">
                  {a.progress == null ? (
                    <div className="w-6 h-6 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  ) : (
                    <div
                      role="progressbar"
                      aria-valuenow={percent(a.progress)}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuetext={t.uploadingPercent(percent(a.progress))}
                      className="w-full h-1.5 rounded-full bg-white/30 overflow-hidden"
                    >
                      <div
                        className="h-full bg-white transition-[width] duration-200 ease-out"
                        style={{ width: `${percent(a.progress)}%` }}
                      />
                    </div>
                  )}
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => onRemove(a.id)}
                    aria-label={t.removeMedia(a.kind === "video" ? "video" : "image", position + 1)}
                    title={tc.remove}
                    className={`absolute top-1 right-1 ${btn} rounded-full bg-black/60 hover:bg-black/80 text-white flex items-center justify-center transition-colors`}
                  >
                    <svg width={icon} height={icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                      <path d="M18 6L6 18M6 6l12 12" />
                    </svg>
                  </button>

                  {onMove && media.length > 1 && (
                    <div className="absolute bottom-1 left-1 right-1 flex items-center justify-between">
                      <button
                        type="button"
                        onClick={() => onMove(index, media[position - 1]?.index ?? index)}
                        disabled={position === 0}
                        aria-label={t.moveLeft(position + 1)}
                        title={t.moveLeftTitle}
                        className={`${btn} rounded-full bg-black/60 text-white flex items-center justify-center transition-colors enabled:hover:bg-black/80 disabled:opacity-0`}
                      >
                        <svg width={icon + 1} height={icon + 1} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="15 18 9 12 15 6" />
                        </svg>
                      </button>
                      {/* No number between the arrows (Thea, 2026-11-18): the order is what you see. */}
                      <button
                        type="button"
                        onClick={() => onMove(index, media[position + 1]?.index ?? index)}
                        disabled={position === media.length - 1}
                        aria-label={t.moveRight(position + 1)}
                        title={t.moveRightTitle}
                        className={`${btn} rounded-full bg-black/60 text-white flex items-center justify-center transition-colors enabled:hover:bg-black/80 disabled:opacity-0`}
                      >
                        <svg width={icon + 1} height={icon + 1} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="9 18 15 12 9 6" />
                        </svg>
                      </button>
                    </div>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      {onAltTextChange && (
        <MediaDescriptions media={media.map(({ a }) => a)} small={small} onChange={onAltTextChange} />
      )}

      {files.map((a) => (
        <FileChip
          key={a.id}
          name={a.name}
          action={
            a.uploading ? (
              // Words here too (OSO-578): a chip has room for them, and a bare
              // spinner beside a filename is the same unanswered "waiting for
              // what?" the video tile had.
              <span className="flex items-center gap-1.5 shrink-0 text-[0.6875rem] text-subtle-foreground">
                {t.uploading}
                <span className="w-4 h-4 border-2 border-gray-300 border-t-gray-600 rounded-full animate-spin" />
              </span>
            ) : (
              <button
                type="button"
                onClick={() => onRemove(a.id)}
                aria-label={t.removeFile(a.name)}
                title={tc.remove}
                className="w-6 h-6 rounded-full hover:bg-gray-200 dark:hover:bg-gray-700 flex items-center justify-center text-subtle-foreground transition-colors shrink-0"
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
                  <path d="M18 6L6 18M6 6l12 12" />
                </svg>
              </button>
            )
          }
        />
      ))}
    </div>
  );
}

/**
 * THE DESCRIPTIONS, FOLDED AWAY — OSO-1339, WCAG 1.1.1 (Thea, 2026-11-19).
 *
 * One quiet button under the tiles, "Beskriv dine billeder", with a small
 * amber dot before it while any picture or video has no description yet, a
 * green ✓ once all have (the two share one spot, so the words never move; a
 * screen reader hears "3 mangler" / "alle beskrevet" instead). It folds out,
 * as Opret gruppe's folds do, one sentence on who the words are for (those
 * who can't hear too, once a video is among them) and a one-line field per
 * picture or video, in the tiles' order.
 */
function MediaDescriptions({
  media,
  small,
  onChange,
}: {
  media: Attachment[];
  small: boolean;
  onChange: (id: string, text: string) => void;
}) {
  const t = useT(m);
  const [open, setOpen] = useState(false);
  const panel = useId();
  const items = media.filter((a) => describable(a.kind));
  if (!items.length) {
    // Shut again once the pictures are gone (sent, removed): the next ones start folded.
    if (open) setOpen(false);
    return null;
  }
  const images = items.filter((a) => a.kind === "image").length;
  const videos = items.length - images;
  const missing = items.filter((a) => !a.altText?.trim()).length;
  const who = videos ? t.describeWhoVideos : t.describeWhoImages;
  const text = small ? "text-[0.8125rem]" : "text-sm";
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => setOpen(!open)}
        className={`inline-flex min-h-7 items-center gap-1.5 rounded ${text} font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring`}
      >
        <span aria-hidden className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center">
          {missing ? (
            <span className="h-[7px] w-[7px] rounded-full bg-warning forced-colors:bg-[CanvasText]" />
          ) : (
            <span className="font-bold leading-none text-success-muted-foreground">✓</span>
          )}
        </span>
        {t.describeMedia(images, videos)}
        <span className="sr-only">, {missing ? t.describeMissing(missing) : t.describeDone}</span>
        <svg
          aria-hidden
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={`shrink-0 transition-transform duration-300 ease-in-out motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>
      <Fold open={open}>
        <span id={panel} className="block space-y-1.5 pt-1.5 pb-1">
          <span className={`block ${text} text-muted-foreground`}>{who}</span>
          {items.map((a) => (
            <AltTextField
              key={a.id}
              attachment={a}
              // Which tile it describes, by ear, when there are several (as its "Flyt n").
              name={
                media.length > 1
                  ? (a.kind === "video" ? t.videoNumber : t.imageNumber)(media.indexOf(a) + 1)
                  : t.describeMedia(images, videos)
              }
              onChange={(text) => onChange(a.id, text)}
            />
          ))}
        </span>
      </Fold>
    </div>
  );
}

/**
 * One picture's or video's description: its small copy (a video's play
 * mark) says which by sight, the field's name by ear. One line, growing with
 * what is typed. Drawn while it uploads too, so what was typed is kept.
 */
function AltTextField({
  attachment,
  name,
  onChange,
}: {
  attachment: Attachment;
  name: string;
  onChange: (text: string) => void;
}) {
  const src = previewSrc(attachment);
  // One line, growing with what is typed up to max-h-32 (then it scrolls), in
  // every browser (`field-sizing` is not in Firefox).
  const box = useRef<HTMLTextAreaElement>(null);
  const fit = () => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  };
  useEffect(fit, [attachment.altText]);
  // And again when its width changes (a phone turned, the window resized, the font in).
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let width = el.clientWidth;
    const watch = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fit();
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return (
    <span className="flex items-center gap-2">
      {attachment.kind === "video" ? (
        <span aria-hidden className="w-8 h-8 shrink-0 rounded-md bg-gray-800 text-white flex items-center justify-center">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
        </span>
      ) : src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" className="w-8 h-8 shrink-0 rounded-md object-cover bg-muted" />
      ) : (
        <span aria-hidden className="w-8 h-8 shrink-0 rounded-md bg-muted" />
      )}
      <Textarea
        ref={box}
        aria-label={name}
        rows={1}
        maxLength={MAX_ALT_TEXT_LENGTH}
        value={attachment.altText ?? ""}
        onChange={(e) => onChange(e.target.value)}
        className="min-h-9 max-h-32 py-1.5 resize-none"
      />
    </span>
  );
}

/** The button that opens a file picker, plus its hidden input. */
export function AddAttachmentButton({
  onFiles,
  accept = "image/*,video/*",
  label: labelProp,
  className,
  children,
}: {
  onFiles: (files: FileList | null) => void;
  accept?: string;
  label?: string;
  className?: string;
  children?: React.ReactNode;
}) {
  const t = useT(m);
  const label = labelProp ?? t.addImage;
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <>
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        title={label}
        aria-label={label}
        className={
          className ??
          "w-9 h-9 rounded-full hover:bg-havgroen-50 dark:hover:bg-gray-800 flex items-center justify-center text-havgroen-500 transition-colors"
        }
      >
        {children ?? (
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
            <circle cx="8.5" cy="8.5" r="1.5" />
            <polyline points="21 15 16 10 5 21" />
          </svg>
        )}
      </button>
      <input
        type="file"
        ref={inputRef}
        className="hidden"
        accept={accept}
        multiple
        onChange={(e) => {
          onFiles(e.target.files);
          e.target.value = "";
        }}
      />
    </>
  );
}
