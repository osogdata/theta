"use client";

import { useFrontendMetric } from "@/lib/hooks/useFrontendMetric";
import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import type { UploadStatus } from "@/lib/postRaw";
import { FileChip } from "./FileChip";
import { cn } from "./ui/cn";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cVideo";
import common from "@/lib/i18n/messages/common";

/**
 * A video attachment, played ON DEMAND.
 *
 * NOTHING AUTOPLAYS. `autoPlay` is absent on purpose and must stay absent: a
 * feed is a column of many posts, and a video that starts by itself plays
 * sound the reader did not ask for, burns mobile data on a post they scrolled
 * past, and — with several in one feed — plays over the top of each other
 * (OSO-437). The controls are the whole interface: press play, or don't.
 *
 * `preload="metadata"` fetches the header, not the file: enough for the
 * duration and the scrubber, without pulling ~100 MB of phone video down the
 * wire for a post nobody opens. `playsInline` keeps iOS Safari from throwing
 * the clip into its own fullscreen player the moment it starts, which is what
 * it does by default for an inline `<video>`.
 *
 * TWO SOURCES, ONE PLAYER — OSO-645 V8. A Bunny-hosted video carries an `hlsUrl`
 * (adaptive) as well as `src` (a single-file MP4). The rule, in order:
 *   1. `hlsUrl` where the browser plays HLS natively (iOS/macOS Safari) — no
 *      library, `<video src={hls}>` just works.
 *   2. `hlsUrl` through hls.js everywhere else (Chrome, Firefox, Android), so
 *      the viewer gets the bitrate ladder on mobile data instead of buffer-or-
 *      nothing.
 *   3. `src` (the MP4) as the last resort — a local video has only this, and it
 *      is also where a Bunny video lands if hls.js throws a fatal error.
 * A LOCAL video has no `hlsUrl`, so it takes arm 3 unchanged: `<video src={mp4}>`
 * exactly as before. The client never learns which host a video lives on; it
 * only sees whether an `hlsUrl` is present.
 *
 * THE POSTER IS THE TRANSCODE JOB'S (local) OR BUNNY'S THUMBNAIL. Either way it
 * is `posterUrl` on the attachment (media-pipeline §3.6 / V7), so the player has
 * something to show before play instead of a black rectangle.
 *
 * IT IS ALSO WHERE A VIDEO THAT IS NOT THERE YET IS DRAWN — OSO-490. `status`
 * comes off the attachment: `processing` is the worker still encoding, and the
 * player becomes a box of the same size with a spinner, so the card does not
 * jump when the clip arrives; `failed` is a transcode that will never finish,
 * and it becomes an error chip with `onRemove` — "Fjern video" — which is the
 * author's way out. Neither state reaches anybody but the author.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE PLAYER IS THE CLIP'S OWN SHAPE, INSIDE A PHOTO'S BUDGET — OSO-665
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * V8 sized the element to the video and capped it at `max-h-[70vh]`, which on
 * a laptop is ~890 px — nearly twice the 480 px a single photo gets in the same
 * feed (`RichContent`'s `single`). A portrait clip took over the screen, and it
 * had BLACK BARS anyway, because a full-width element whose height is clamped
 * is no longer the video's shape.
 *
 * So the height budget and the shape are decided together, on a FRAME the video
 * fills absolutely:
 *
 *   height ≤ maxHeight       the caller's budget — a photo's, per surface
 *   width  ≤ maxHeight × r   so the frame IS the clip's rectangle, not a
 *                            letterbox of it. A 9:16 clip in a 480 px budget
 *                            is 270×480 and centred; a 16:9 clip in a 640 px
 *                            column is 640×360, as before.
 *
 * `r` comes from `width`/`height` on the attachment — the wire has carried them
 * since the pipeline was built (ffprobe writes them for a local video, Bunny's
 * metadata for a hosted one). When they are missing (Bunny can answer without
 * them) the element measures itself on `loadedmetadata` and the frame corrects.
 *
 * `maxHeight: null` opts out of the frame entirely and hands sizing back to
 * `className` — the lightbox, where the video is the whole point of the screen
 * and a 480 px cap would be absurd.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * NOTHING JUMPS, AND NOTHING IS A BLACK SLAB WHILE IT LOADS — OSO-665
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The frame carries the aspect ratio, so its box is reserved before a single
 * byte of video or poster arrives, and the card below it does not move when
 * metadata lands.
 *
 * `processing` uses the SAME frame rather than the hardcoded `aspect-video` it
 * used to, so the two states agree whenever they are given the same numbers.
 * THEY ARE NOT YET, and this is the honest limit of it: a `processing` row
 * carries `width: null` — `finishProcessing` writes the dimensions in the very
 * UPDATE that flips the status to `ready` — so the placeholder is always the
 * 16:9 fallback, and a portrait clip's card still moves once when the
 * transcode lands. Closing that means probing on receipt rather than on
 * completion, which is a backend change and not this one.
 *
 * Inside the reserved box, a shimmer stands in until the poster has actually
 * decoded, rather than showing the `<video>`'s black backdrop. It is
 * `pointer-events-none`, so pressing play through it works on the first frame
 * it is up.
 */

/** The shape we reserve before anything has told us the real one. Most video
 *  is landscape, so guessing 16:9 is the guess that is usually already right. */
const FALLBACK_RATIO = 16 / 9;

/** A single photo's budget in a post (`RichContent`'s `single`). Callers that
 *  have their own surface pass their own; this is what "a video in a column of
 *  content" costs when nobody says otherwise. */
const DEFAULT_MAX_HEIGHT = 480;

/** The reserved box: the clip's shape, centred in whatever column it is in.
 *  `--video-aspect` is set per render — see `frameStyle`. */
const FRAME_SHAPE =
  "relative mx-auto w-full aspect-[var(--video-aspect)] rounded-lg overflow-hidden";

/** The clip's width ÷ height, or null when we have not been told a usable pair. */
function ratioOf(width?: number | null, height?: number | null): number | null {
  if (!width || !height || width <= 0 || height <= 0) return null;
  return width / height;
}

export function VideoPlayer({
  src,
  hlsUrl,
  filename,
  poster,
  width,
  height,
  maxHeight = DEFAULT_MAX_HEIGHT,
  status = "ready",
  onRemove,
  removeLabel,
  removeBusy = false,
  description,
  className,
}: {
  /** The MP4 URL. Read at render time — protected-tier urls are signed and
   *  expire. `null` when `status` is not `ready`; there is nothing to serve. */
  src: string | null;
  /** The adaptive HLS URL for a Bunny video, or undefined for a local one. */
  hlsUrl?: string;
  /** Shown if the browser cannot play it, and in both non-ready states. */
  filename?: string;
  /** The still, or undefined. A 404 here is harmless — the browser shows black. */
  poster?: string;
  /** The clip's pixel dimensions off the attachment. Either being missing just
   *  means the frame is measured from the element instead of reserved exactly. */
  width?: number | null;
  height?: number | null;
  /** The player's vertical budget in px, or `null` to size it from `className`
   *  alone (the lightbox). See the frame section above. */
  maxHeight?: number | null;
  /** The upload's state (OSO-490). Defaults to `ready`. */
  status?: UploadStatus;
  /** The action on the `failed` state. Omitted for a viewer who may not edit. */
  onRemove?: () => void;
  /** What that action WILL DO — "Fjern video", or a delete when the row is only
   *  this video (a video-only comment cannot be edited down to empty). */
  removeLabel?: string;
  /** In flight. The button stays PRESENT and goes disabled. */
  removeBusy?: boolean;
  /**
   * What the uploader wrote about the video (OSO-1339): for those who cannot
   * see it or cannot hear it. A button in the frame's corner (the GIF pause
   * button's look) folds it out under the frame, joined to it.
   */
  description?: string | null;
  /** Extra classes. They land on the frame — which IS the player's box — or on
   *  the `<video>` itself when `maxHeight` is null and there is no frame. */
  className?: string;
}) {
  const t = useT(m);
  const tc = useT(common);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  // While it plays, the corner is the browser's controls' (Safari puts
  // fullscreen there): the button steps aside, an open description stays.
  const [playing, setPlaying] = useState(false);

  const recordStartup = useFrontendMetric("video_startup_seconds");
  const framed = maxHeight != null;
  const hasDescription = Boolean(description?.trim());
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    // Only ended opens another viewing. A pause cancels a pending start,
    // but resuming an already counted viewing isn't another start.
    let started: number | undefined;
    let counted = false;
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    const cancel = () => { started = undefined; };
    video.addEventListener("play", () => {
      if (!counted) started ??= performance.now();
    }, options);
    video.addEventListener("playing", () => {
      if (started === undefined) return;
      counted = true;
      const elapsed = performance.now() - started;
      cancel();
      recordStartup(Math.min(elapsed / 1000, 120));
    }, options);
    video.addEventListener("pause", cancel, options);
    video.addEventListener("error", cancel, options);
    video.addEventListener("ended", () => {
      cancel();
      counted = false;
    }, options);
    return () => listeners.abort();
  }, [src, hlsUrl, status, failed, framed, hasDescription, recordStartup]);
  const descriptionId = useId();
  const words = description?.trim() || null;
  /**
   * Joined to the video, in its dark colour, with its own icon and heading,
   * so it reads as the video's and not as the post's text or a comment.
   * Media chrome, as the GIF pause button's: dark over any theme, so fixed
   * colours (white on gray-900, 17:1); forced colours draw its edge.
   * Where the video cannot be played (still processing, failed) or has no
   * frame of its own (the lightbox), it is simply shown under it.
   */
  const box = (shown: boolean) =>
    words ? (
      <div
            id={descriptionId}
            hidden={!shown}
            role="region"
            aria-label={t.descriptionHeading}
            style={{ maxWidth: frameStyle.maxWidth }}
            className="mx-auto w-full rounded-b-lg border-t-[3px] border-violet-500 bg-gray-900 px-3.5 pb-3 pt-2.5 text-gray-50 forced-colors:border"
          >
            <p className="mb-1.5 flex items-center gap-1.5 text-xs font-bold text-violet-200">
              <DescriptionIcon size={16} />
              {t.descriptionHeading}
            </p>
            <p className="text-sm leading-relaxed whitespace-pre-line">{words}</p>
          </div>
    ) : null;
  // No frame (the lightbox): a column the caller's height still bounds, the
  // video shrinking first and the words scrolling past a third of it.
  const described = (node: React.ReactElement) =>
    words ? (
      <div className="flex max-h-full min-h-0 w-full flex-col">
        <div className="flex min-h-0 shrink justify-center">{node}</div>
        <div className="max-h-[33%] shrink-0 overflow-y-auto">{box(true)}</div>
      </div>
    ) : (
      node
    );
  /**
   * Bumped by "Prøv igen" (OSO-714). It re-runs the source effect and remounts
   * the element, which is what makes a second attempt a real one: the failure
   * this exists for is a rendition that was not written YET, so the same urls
   * succeed a minute later with nothing else changed.
   */
  const [attempt, setAttempt] = useState(0);
  /**
   * The ratio the ELEMENT reported. Neither this nor `posterLoaded` is reset
   * when the url changes, DELIBERATELY: a media url is signed and hour-rounded
   * (`lib/attachments.ts`), so `src` and `poster` change on the hour for a clip
   * nobody touched, and keying a reset — or a React `key` — on one would blank
   * the shimmer and re-measure mid-playback every hour. The cost of not
   * resetting is confined to a post edited to SWAP its clip, where the new
   * still skips its shimmer once; the ratio re-measures on its own, because a
   * changed `src` reloads the element and fires `loadedmetadata` again.
   */
  const [measuredRatio, setMeasuredRatio] = useState<number | null>(null);
  const [posterLoaded, setPosterLoaded] = useState(false);

  /**
   * ATTACH hls.js ONLY WHEN WE NEED IT — arm 2 above. It is loaded dynamically
   * so its ~130 KB never enters the bundle of a page with no Bunny video on it,
   * and it is torn down on unmount or a source change so a feed scrolled past
   * does not leak decoders. Native-HLS browsers and local MP4s never reach it.
   */
  useEffect(() => {
    const video = videoRef.current;
    if (!video || status !== "ready" || !hlsUrl) return;
    // Native HLS (Safari): let the element load it directly.
    if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = hlsUrl;
      return;
    }
    let hls: import("hls.js").default | null = null;
    let cancelled = false;
    void import("hls.js")
      .then(({ default: Hls }) => {
      if (cancelled || !videoRef.current) return;
      if (!Hls.isSupported()) {
        // No MSE and no native HLS (an old browser): arm 3, the MP4.
        if (src) videoRef.current.src = src;
        return;
      }
      hls = new Hls({ enableWorker: true });
      hls.loadSource(hlsUrl);
      hls.attachMedia(videoRef.current);
      hls.on(Hls.Events.ERROR, (_e, data) => {
        // A fatal hls.js error falls through to the MP4 source — better a
        // single-bitrate playback than a dead player.
        if (data.fatal) {
          hls?.destroy();
          hls = null;
          if (videoRef.current && src) videoRef.current.src = src;
        }
      });
      })
      .catch(() => {
        // The hls.js chunk itself failed to load (offline, a CDN blip, a
        // blocker). Without this the JSX left `src` undefined and the effect
        // owned the source, so the player would sit on its poster forever with
        // no error and no way out. Fall back to the MP4 — arm 3 — so a
        // single-bitrate playback is still possible.
        if (!cancelled && videoRef.current && src) videoRef.current.src = src;
      });
    return () => {
      cancelled = true;
      hls?.destroy();
    };
  }, [hlsUrl, src, status, attempt]);

  /**
   * WHAT THE ROW SAYS SHAPES THE BOX; WHAT THE ELEMENT SAYS OVERRULES IT.
   *
   * The declared pair does the job it is here for — a shape before the header
   * arrives, which is the whole point of reserving the box — but it is not
   * authoritative, because the backend stores CODED dimensions and handles
   * rotation nowhere. An iPhone portrait clip recorded as H.264 is coded
   * 1920×1080 with a −90° display matrix; it passes `planFor`'s remux test
   * (`transcode.ts`), `-c copy` preserves the matrix, and 1920×1080 is what
   * `finishProcessing` writes. The browser applies the matrix and renders
   * 1080×1920. Trusting the row there would reserve a full-width landscape
   * box and pillarbox the portrait clip inside it — the exact bug this frame
   * exists to remove, for the exact phone that reported it.
   *
   * `videoWidth`/`videoHeight` are post-rotation, so they are the pair that
   * is never wrong. They arrive with the header `preload="metadata"` is
   * already fetching.
   */
  const declaredRatio = ratioOf(width, height);
  const ratio = measuredRatio ?? declaredRatio ?? FALLBACK_RATIO;
  /**
   * The reserved box. Without a budget only the shape is fixed — the caller's
   * own classes say how big it may get.
   *
   * The ratio travels as a CUSTOM PROPERTY that `FRAME_SHAPE`'s
   * `aspect-[var(--video-aspect)]` reads, rather than as an inline
   * `aspectRatio`, for one reason: jsdom's `cssstyle` silently drops properties
   * it does not implement, and `aspect-ratio` is one of them. Inline, the
   * reservation this whole component rests on would be invisible to every test
   * that tried to pin it. A custom property survives.
   */
  const frameStyle = {
    "--video-aspect": String(ratio),
    ...(framed
      ? { maxHeight: `${maxHeight}px`, maxWidth: `${Math.round(maxHeight * ratio)}px` }
      : {}),
  } as CSSProperties;

  if (status === "processing") {
    return described(
      <div
        style={frameStyle}
        className={cn(FRAME_SHAPE, "bg-muted", className)}
      >
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-subtle-foreground">
          <div className="w-6 h-6 border-2 border-current/30 border-t-current rounded-full animate-spin" />
          <p className="text-sm">{t.processing}</p>
        </div>
      </div>
    );
  }

  if (status === "failed") {
    return described(
      <FileChip
        name={filename?.trim() || t.video}
        meta={t.processingFailed}
        action={
          onRemove && (
            <button
              type="button"
              onClick={onRemove}
              disabled={removeBusy}
              className="shrink-0 px-2 py-1 rounded-md text-xs font-medium text-destructive-muted-foreground enabled:hover:bg-destructive-muted disabled:opacity-60 transition-colors"
            >
              {removeBusy ? t.removing : (removeLabel ?? t.removeVideo)}
            </button>
          )
        }
      />
    );
  }

  /**
   * Nothing to play: no MP4 and no HLS, or the element gave up on both.
   *
   * THE COPY DOES NOT DIAGNOSE ANY MORE (OSO-714). It used to say the browser
   * could not play the file — and the first real Bunny video in production
   * proved that wrong: the post publishes on the first rendition, the rest of
   * the ladder 404s for another minute, and hls.js reports that as fatal. The
   * member was told to give up on a video that played fine a minute later. A
   * retry is the honest offer for a cause that passes, and the download stays
   * for the one that does not.
   */
  if (failed || (src == null && hlsUrl == null)) {
    return described(
      <FileChip
        name={filename?.trim() || t.video}
        meta={t.cantPlay}
        href={src ?? undefined}
        action={
          // ONLY WHERE A RETRY CAN DO ANYTHING: with no src and no hlsUrl there
          // is nothing to load again, and the button would re-render the same
          // chip forever.
          src != null || hlsUrl != null ? (
            <button
              type="button"
              onClick={(event) => {
                // The chip's whole body is an anchor when it has an href, and
                // this button is inside it: without stopping the event, one
                // press also opens the file that just failed in a new tab
                // (review of archive PR 404).
                event.preventDefault();
                event.stopPropagation();
                setFailed(false);
                setAttempt((n) => n + 1);
              }}
              className="shrink-0 px-2 py-1 rounded-md text-xs font-medium text-foreground hover:bg-muted transition-colors"
            >
              {tc.tryAgain}
            </button>
          ) : undefined
        }
      />
    );
  }

  const player = (
    // eslint-disable-next-line jsx-a11y/media-has-caption -- user-uploaded video has no caption track yet
    <video
      key={attempt}
      ref={videoRef}
      // The MP4 as the element's own source is arm 3: it is what a local video
      // plays, what a native-HLS browser is overridden away from in the effect,
      // and what a fatal hls.js error falls back to. `hlsUrl`-only rows (no MP4)
      // are driven entirely by the effect and set no `src` here.
      src={hlsUrl == null ? (src ?? undefined) : undefined}
      poster={poster}
      controls
      preload="metadata"
      playsInline
      // Where the frame's shape is settled for good — a guess corrected, or a
      // rotated row overruled. Only when the two actually disagree, so a feed
      // of videos whose dimensions were right does not re-render once per clip
      // to arrive at the number it was already given.
      onLoadedMetadata={(e) => {
        const el = e.currentTarget;
        if (!el.videoWidth || !el.videoHeight) return;
        const actual = el.videoWidth / el.videoHeight;
        if (Math.abs(actual - ratio) > 0.01) setMeasuredRatio(actual);
      }}
      onError={() => setFailed(true)}
      onPlay={() => setPlaying(true)}
      onPause={() => setPlaying(false)}
      onEnded={() => setPlaying(false)}
      className={
        framed
          ? "absolute inset-0 h-full w-full object-contain"
          : cn("w-full max-h-[70vh] rounded-lg bg-black", className)
      }
    />
  );

  if (!framed) return described(player);

  const frame = (
    <div
      style={frameStyle}
      className={cn(FRAME_SHAPE, "bg-black", className, open && words && "rounded-b-none")}
    >
      {player}
      {words && !playing && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-controls={descriptionId}
          aria-label={open ? t.hideDescription : t.showDescription}
          className="group absolute left-1.5 top-1.5 z-10 flex h-11 w-11 items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-white"
        >
          <span
            className={cn(
              "flex h-8 w-8 items-center justify-center rounded-full border border-white/40 text-white forced-colors:border-[color:CanvasText]",
              open ? "bg-primary-strong" : "bg-gray-900/70 group-hover:bg-gray-900/85",
            )}
          >
            <DescriptionIcon size={18} />
          </span>
        </button>
      )}
      {poster && (
        <>
          {/* WHEN THE STILL IS ACTUALLY THERE. `<video poster>` gives no load
              event of its own, so the same url is requested by an image we can
              listen to — one cache entry, two readers, no second download. */}
          <img
            src={poster}
            alt=""
            aria-hidden
            className="hidden"
            ref={(el) => {
              // A poster already in cache can finish before React attaches
              // `onLoad`, which would leave the shimmer up for good.
              if (el?.complete) setPosterLoaded(true);
            }}
            onLoad={() => setPosterLoaded(true)}
            // A missing still is not a reason to shimmer forever; the black
            // backdrop IS the final state for such a clip.
            onError={() => setPosterLoaded(true)}
          />
          <div
            aria-hidden
            data-testid="video-poster-shimmer"
            className={cn(
              "pointer-events-none absolute inset-0 bg-muted transition-opacity duration-300",
              posterLoaded ? "opacity-0" : "animate-pulse"
            )}
          />
        </>
      )}
    </div>
  );
  if (!words) return frame;
  return (
    <div>
      {frame}
      {box(open)}
    </div>
  );
}

/** A speech bubble with lines: "this tells what is in the video". */
export function DescriptionIcon({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 15a2 2 0 0 1-2 2H8l-4 4V5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2z" />
      <path d="M8 8h9M8 12h6" />
    </svg>
  );
}
