import { sendClientMetrics, type ClientMetrics } from "./api/clientMetrics";
import { nativeBridge } from "./nativeBridge";

/**
 * WHAT THE VIDEO PLAYER SAW — OSO-1616 #20.
 *
 * A fast `/media` answer says nothing about when a video started playing.
 * Self-hosted video is one fast-start MP4 per clip with no bitrate ladder, and
 * whether it needs one (OSO-1616 #22) is decided on these numbers. So
 * `VideoPlayer` hands its `<video>` to `trackVideoPlayback`, which reads the
 * element's own events and queues four things for
 * `POST /api/v1/client-metrics` (backend `theta_client_video_*`):
 *
 *   a start     Play pressed on a clip that has not started → `started` with
 *               the seconds to the first frame shown, `failed` on an error
 *               first, or `abandoned` (paused, source changed, unmounted or the
 *               page left first). Resuming after a pause is not a start.
 *   a stall     `waiting` while the clip WAS PLAYING, until `playing` again —
 *               or until it is paused, sought, ends, errors or is left, each
 *               of which counts the wait so far.
 *   played      media seconds advanced while playing, the stalls' denominator.
 *
 * A PAUSE OR A SEEK IS NEVER A STALL, by construction rather than by filter: a
 * stall can only begin from the playing state, and `pause` and `seeking` both
 * leave it. So the buffering after a seek, or on resuming a paused clip, is
 * not counted; a stall the member pauses out of is counted up to the pause.
 *
 * REPORTING MUST NEVER AFFECT PLAYBACK. Every listener is wrapped so a bug
 * here cannot throw into the element's dispatch, the request never rejects
 * (`sendClientMetrics`), and nothing here calls a method on the element.
 *
 * BATCHED: at most one request a minute while there is something to send,
 * sooner when a batch reaches the backend's caps, and at once when the tab is
 * hidden or the page left (the request is `keepalive`, so it survives that).
 *
 * NOT IN THE APP'S WEBVIEW. The native players will report as `ios` and
 * `android`; a WebView's `<video>` is neither those nor the web, and mixing it
 * into either would blur the comparison the numbers are for.
 */

const FLUSH_AFTER_MS = 60_000;
/** The backend's per-batch caps (`ClientMetricsBodySchema`); one under for played, which it clamps at 300. */
const MAX_STARTS = 20;
const MAX_STALLS = 50;
const FLUSH_PLAYED_AT_S = 240;
/** A `timeupdate` jump larger than this is not playback (a seek the events did not show, a clock hiccup). */
const MAX_PLAYED_STEP_S = 2;
/**
 * The schema's ceiling on one duration (`CLIENT_METRICS_MAX_SECONDS`). Above it
 * the backend refuses the WHOLE batch with a 422, so a laptop that slept
 * through a start would lose every other measurement queued with it. Capped
 * here; the backend clamps again, to 60 s, before recording.
 */
const MAX_DURATION_S = 3600;
/** `HTMLMediaElement.HAVE_FUTURE_DATA`: enough buffered to keep playing. */
const HAVE_FUTURE_DATA = 3;

type Start = NonNullable<NonNullable<ClientMetrics["video"]>["starts"]>[number];

const queue: { starts: Start[]; stalls: number[]; played: number } = { starts: [], stalls: [], played: 0 };
let timer: ReturnType<typeof setTimeout> | undefined;
/** Signed out (a 401): nothing will be accepted on this page. */
let disabled = false;
let pageHooked = false;
/** Settles each live tracker's open attempt when the page is left. */
const live = new Set<() => void>();

const round = (s: number) => Math.round(s * 1000) / 1000;
const duration = (ms: number) => round(Math.min(ms / 1000, MAX_DURATION_S));

export function flushVideoMetrics(): void {
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
  const { starts, stalls, played } = queue;
  // Under half a second played and nothing else is not worth a request; it waits for the next.
  const sendPlayed = played >= 0.5;
  if (disabled || (starts.length === 0 && stalls.length === 0 && !sendPlayed)) return;
  queue.starts = [];
  queue.stalls = [];
  const video: NonNullable<ClientMetrics["video"]> = {};
  if (starts.length > 0) video.starts = starts;
  if (stalls.length > 0) video.stalls = stalls;
  if (sendPlayed) {
    video.playedSeconds = round(played);
    queue.played = 0;
  }
  // `sendClientMetrics` does not reject; caught again anyway, for the header's rule.
  sendClientMetrics({ platform: "web", video })
    .then((signedIn) => {
      if (!signedIn) disabled = true;
    })
    .catch(() => {});
}

function queued(): void {
  if (
    queue.starts.length >= MAX_STARTS ||
    queue.stalls.length >= MAX_STALLS ||
    queue.played >= FLUSH_PLAYED_AT_S
  ) {
    flushVideoMetrics();
  } else if (timer === undefined) {
    timer = setTimeout(() => safe(flushVideoMetrics)(), FLUSH_AFTER_MS);
  }
}

function safe<A extends unknown[]>(fn: (...args: A) => void): (...args: A) => void {
  return (...args) => {
    try {
      fn(...args);
    } catch {
      // Measurement only: swallowed, see the header.
    }
  };
}

function hookPage(): void {
  if (pageHooked) return;
  pageHooked = true;
  document.addEventListener(
    "visibilitychange",
    safe(() => {
      if (document.visibilityState === "hidden") flushVideoMetrics();
    }),
  );
  window.addEventListener(
    "pagehide",
    safe(() => {
      for (const settle of live) settle();
      flushVideoMetrics();
    }),
  );
}

/** Start measuring one `<video>`. Returns the cleanup; call it when the element goes. */
export function trackVideoPlayback(video: HTMLVideoElement): () => void {
  if (typeof window === "undefined" || nativeBridge() || disabled) return () => {};

  const now = () => performance.now();
  /** When Play was pressed on a clip that has not started yet. */
  let attemptAt: number | null = null;
  /** The current source has shown a frame. */
  let started = false;
  /** Advancing right now: the only state a stall can begin from. */
  let playing = false;
  let stallAt: number | null = null;
  let lastTime: number | null = null;

  const settleAttempt = (outcome: Start["outcome"]) => {
    if (attemptAt === null) return;
    queue.starts.push(
      outcome === "started" ? { outcome, seconds: duration(now() - attemptAt) } : { outcome },
    );
    attemptAt = null;
    queued();
  };
  const endStall = (keep: boolean) => {
    if (stallAt === null) return;
    if (keep) {
      queue.stalls.push(duration(now() - stallAt));
      queued();
    }
    stallAt = null;
  };
  const firstFrame = () => {
    if (attemptAt === null || started) return;
    started = true;
    settleAttempt("started");
  };

  const on: Record<string, () => void> = {
    play: () => {
      if (!started && attemptAt === null) attemptAt = now();
    },
    playing: () => {
      endStall(true);
      playing = true;
      lastTime = video.currentTime;
      if (started || attemptAt === null) return;
      // The first frame actually PAINTED, where the browser can say so;
      // `playing` is the closest the others offer.
      if (typeof video.requestVideoFrameCallback === "function") {
        video.requestVideoFrameCallback(safe(firstFrame));
      } else {
        firstFrame();
      }
    },
    waiting: () => {
      if (playing && started && stallAt === null) stallAt = now();
      playing = false;
    },
    timeupdate: () => {
      const t = video.currentTime;
      if (playing && lastTime !== null) {
        const step = t - lastTime;
        if (step > 0 && step <= MAX_PLAYED_STEP_S) {
          queue.played += step;
          queued();
        }
      }
      lastTime = t;
    },
    pause: () => {
      playing = false;
      settleAttempt("abandoned");
      // Paused OUT of a stall: the wait so far was real.
      endStall(true);
    },
    seeking: () => {
      playing = false;
      endStall(true);
    },
    // A seek into what is already buffered often fires no `waiting`/`playing`
    // pair (the spec fires them only when readyState drops), so `playing`
    // would stay false for the rest of the clip: no played seconds, no stalls.
    // Resume here when the element is really advancing; otherwise the
    // `playing` that ends the seek's buffering does it — and that buffering
    // is still the seek's, never a stall.
    seeked: () => {
      lastTime = video.currentTime;
      if (started && !video.paused && !video.ended && video.readyState >= HAVE_FUTURE_DATA) playing = true;
    },
    ended: () => {
      playing = false;
      // A `waiting` right at the end of the stream must not run on as a stall
      // until the next press of replay.
      endStall(true);
    },
    error: () => {
      playing = false;
      settleAttempt("failed");
      // The wait before the error was real, and it is the kind that matters.
      endStall(true);
    },
    // A new source (a retry, an HLS fallback, an hourly re-signed url): the
    // next press of Play is a new start.
    emptied: () => {
      playing = false;
      settleAttempt("abandoned");
      endStall(false);
      started = false;
      lastTime = null;
    },
  };

  const listeners = Object.entries(on).map(([type, fn]) => [type, safe(fn)] as const);
  try {
    hookPage();
    for (const [type, fn] of listeners) video.addEventListener(type, fn);
  } catch {
    return () => {};
  }
  // Leaving DURING a stall is the member giving up on it — the stall that
  // matters most, so it is counted up to that moment, as a pause is.
  const leave = safe(() => {
    settleAttempt("abandoned");
    endStall(true);
  });
  live.add(leave);

  return safe(() => {
    live.delete(leave);
    for (const [type, fn] of listeners) video.removeEventListener(type, fn);
    leave();
  });
}

/** Test seam: the queue and the page hooks are module state. */
export function resetVideoMetricsForTests(): void {
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
  queue.starts = [];
  queue.stalls = [];
  queue.played = 0;
  disabled = false;
  live.clear();
}
