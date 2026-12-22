import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { VideoPlayer } from "../VideoPlayer";

/**
 * The hls.js module, mocked — the real thing needs MSE, which jsdom has not.
 * `loadSource`/`attachMedia` record that the adaptive path was taken; the
 * `isSupported`/`canPlayType` knobs select which of V8's three arms runs.
 */
const hlsInstances: { loadSource: ReturnType<typeof vi.fn>; attachMedia: ReturnType<typeof vi.fn> }[] = [];
let hlsSupported = true;
vi.mock("hls.js", () => {
  class FakeHls {
    static Events = { ERROR: "hlsError" };
    static isSupported = () => hlsSupported;
    loadSource = vi.fn();
    attachMedia = vi.fn();
    on = vi.fn();
    destroy = vi.fn();
    constructor() {
      hlsInstances.push(this);
    }
  }
  return { default: FakeHls };
});

afterEach(() => {
  hlsInstances.length = 0;
  hlsSupported = true;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("video startup reports", () => {
  function setup() {
    const send = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", send);
    const view = render(<VideoPlayer src="/private.mp4?token=secret" filename="clip.mp4" />);
    const video = view.container.querySelector("video")!;
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    return { ...view, send, video, clock };
  }

  it("times the first playing, omits private data and counts replay but not resume or stalls", () => {
    const { send, video, clock } = setup();
    fireEvent.play(video);
    clock.mockReturnValue(250);
    fireEvent.playing(video);
    fireEvent.playing(video);
    fireEvent.waiting(video);
    fireEvent.playing(video);
    fireEvent.pause(video);
    fireEvent.play(video);
    fireEvent.playing(video);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("/api/v1/frontend-metrics", {
      method: "POST",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      headers: { "Content-Type": "application/json", "X-Theta-Client": "theta-web" },
      body: JSON.stringify({ metric: "video_startup_seconds", seconds: 0.25 }),
    });
    fireEvent.ended(video);
    fireEvent.play(video);
    clock.mockReturnValue(130000);
    fireEvent.playing(video);
    expect(send).toHaveBeenCalledTimes(2);
    expect(JSON.parse(send.mock.calls[1][1].body).seconds).toBe(120);
  });

  it("drops pending starts on pause, source change, error and unmount", () => {
    const { send, video, rerender, unmount } = setup();
    fireEvent.play(video);
    fireEvent.pause(video);
    fireEvent.playing(video);
    fireEvent.play(video);
    rerender(<VideoPlayer src="/other.mp4" filename="other.mp4" />);
    fireEvent.playing(video);
    fireEvent.play(video);
    fireEvent.error(video);
    fireEvent.playing(video);
    unmount();
    expect(send).not.toHaveBeenCalled();
  });

  it("ignores late playback after unmount", () => {
    const { send, video, unmount } = setup();
    fireEvent.play(video);
    unmount();
    fireEvent.playing(video);
    expect(send).not.toHaveBeenCalled();
  });

  it("starts a fresh timer after cancellation and drops offline failures without retries", async () => {
    const { send, video, clock } = setup();
    send.mockRejectedValue(new TypeError("offline"));
    fireEvent.play(video);
    fireEvent.pause(video);
    clock.mockReturnValue(500);
    fireEvent.play(video);
    clock.mockReturnValue(600);
    fireEvent.playing(video);
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(send.mock.calls[0][1].body).seconds).toBe(0.1);
    expect(video.isConnected).toBe(true);
  });
});

/**
 * ============================================================================
 * THE THREE THINGS A VIDEO CAN BE — OSO-490 §5
 * ============================================================================
 *
 * `ready` is a player. `processing` is a box the same shape as the player,
 * with a spinner: the clip is coming, and reserving its space is what stops
 * the card and everything under it in the feed from jumping when the poll
 * swaps it in. `failed` is a dead end with a way out.
 *
 * NONE OF THE LAST TWO REACHES A READER. The server omits a non-ready
 * attachment for everybody but the author, so every case below is what the
 * person who posted the clip sees while nobody else can see the post at all.
 */
describe("VideoPlayer", () => {
  it("plays a ready video", () => {
    const { container } = render(<VideoPlayer src="/media/1/full" filename="klip.mp4" />);

    const player = container.querySelector("video");
    expect(player).not.toBeNull();
    expect(player!.getAttribute("src")).toBe("/media/1/full");
    // Still never autoplays (OSO-437) — the reason the element exists at all.
    expect(player!.hasAttribute("autoplay")).toBe(false);
  });

  it("draws a placeholder while the video is being processed, and no player", () => {
    const { container } = render(
      <VideoPlayer src={null} filename="klip.mp4" status="processing" />
    );

    expect(screen.getByText("Videoen behandles…")).toBeTruthy();
    // A `<video>` with no src is a broken element, not an empty one.
    expect(container.querySelector("video")).toBeNull();
    // The space is reserved, so nothing below it moves when the clip lands.
    const box = container.firstElementChild as HTMLElement;
    expect(box.className).toContain("aspect-[var(--video-aspect)]");
    expect(box.style.getPropertyValue("--video-aspect")).not.toBe("");
  });

  it("offers Fjern video when the transcode failed and the viewer may edit", () => {
    const onRemove = vi.fn();
    render(
      <VideoPlayer src={null} filename="klip.mp4" status="failed" onRemove={onRemove} />
    );

    expect(screen.getByText("Videoen kunne ikke behandles")).toBeTruthy();
    fireEvent.click(screen.getByText("Fjern video"));
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it("says the video failed without offering the action when there is none", () => {
    // A DM: a message cannot be edited, so there is no recovery edit to issue
    // and the sender's remedy is to delete the message.
    render(<VideoPlayer src={null} filename="klip.mp4" status="failed" />);

    expect(screen.getByText("Videoen kunne ikke behandles")).toBeTruthy();
    expect(screen.queryByText("Fjern video")).toBeNull();
  });

  /**
   * OSO-714. The old copy named the browser as the culprit, and in prod it was
   * wrong: the video was published on Bunny's FIRST rendition and the others
   * 404'd for another 77 seconds. The member was told to give up on a file
   * that worked a minute later. The wording no longer diagnoses; it offers
   * the two things that actually help.
   */
  it("offers a retry and a download when playback fails, without blaming the browser", () => {
    const { container } = render(<VideoPlayer src="/media/1/full" filename="klip.mkv" />);

    fireEvent.error(container.querySelector("video")!);

    expect(screen.getByText("Videoen kan ikke afspilles lige nu")).toBeTruthy();
    expect(screen.queryByText(/denne browser/)).toBeNull();
    expect(screen.getByRole("button", { name: "Prøv igen" })).toBeTruthy();
  });

  /**
   * FileChip wraps its whole body in an anchor when it has an href, so the
   * retry button sits INSIDE the download link (found in review of archive PR 404).
   * Without stopping the event, one press both remounts the player and opens
   * the file that just failed to play in a new tab.
   */
  it("does not follow the download link when the retry is pressed", () => {
    const { container } = render(<VideoPlayer src="/media/1/full" filename="klip.mkv" />);
    fireEvent.error(container.querySelector("video")!);

    const anchor = container.querySelector("a")!;
    const clicked = vi.fn();
    anchor.addEventListener("click", clicked);
    fireEvent.click(screen.getByRole("button", { name: "Prøv igen" }));

    const event = clicked.mock.calls[0]?.[0] as MouseEvent | undefined;
    expect(event === undefined || event.defaultPrevented).toBe(true);
  });

  it("offers no retry when there is nothing to retry", () => {
    render(<VideoPlayer src={null} filename="klip.mp4" />);

    expect(screen.getByText("Videoen kan ikke afspilles lige nu")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Prøv igen" })).toBeNull();
  });

  it("puts the player back when the retry is pressed", () => {
    const { container } = render(<VideoPlayer src="/media/1/full" filename="klip.mkv" />);
    fireEvent.error(container.querySelector("video")!);
    expect(container.querySelector("video")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Prøv igen" }));

    expect(container.querySelector("video")).not.toBeNull();
    expect(screen.queryByText("Videoen kan ikke afspilles lige nu")).toBeNull();
  });
});

/**
 * ============================================================================
 * TWO SOURCES, ONE PLAYER — OSO-645 V8
 * ============================================================================
 */
describe("VideoPlayer with an HLS source (Bunny)", () => {
  it("uses native HLS where the browser supports it, and loads no library", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("maybe");
    const { container } = render(
      <VideoPlayer src="/media/9/mp4" hlsUrl="/media/9/hls" filename="klip.mp4" />
    );
    const video = container.querySelector("video")!;
    await waitFor(() => expect(video.src).toContain("/media/9/hls"));
    // Native path: hls.js was never constructed.
    expect(hlsInstances).toHaveLength(0);
  });

  it("drives playback through hls.js where native HLS is absent", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("");
    render(<VideoPlayer src="/media/9/mp4" hlsUrl="/media/9/hls" filename="klip.mp4" />);
    await waitFor(() => expect(hlsInstances).toHaveLength(1));
    expect(hlsInstances[0]!.loadSource).toHaveBeenCalledWith("/media/9/hls");
    expect(hlsInstances[0]!.attachMedia).toHaveBeenCalled();
  });

  it("falls back to the MP4 when neither native HLS nor hls.js is available", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("");
    hlsSupported = false;
    const { container } = render(
      <VideoPlayer src="/media/9/mp4" hlsUrl="/media/9/hls" filename="klip.mp4" />
    );
    const video = container.querySelector("video")!;
    await waitFor(() => expect(video.src).toContain("/media/9/mp4"));
    expect(hlsInstances).toHaveLength(0);
  });

});

/**
 * ============================================================================
 * THE CLIP'S OWN SHAPE, INSIDE A PHOTO'S BUDGET — OSO-665
 * ============================================================================
 *
 * The reporter's post was a portrait phone clip that took ~890 px of feed —
 * nearly twice what a single photo gets — AND had black bars down both sides,
 * because a full-width element whose height is clamped is no longer the
 * video's shape. Both come from the same frame: a height budget, and a width
 * derived from it so the box IS the rectangle.
 */
describe("VideoPlayer's frame", () => {
  /** The frame is the outer element; the <video> fills it absolutely. */
  const frameOf = (container: HTMLElement) => container.firstElementChild as HTMLElement;
  /** The shape it reserves. Read off the custom property `aspect-[…]` consumes,
   *  because jsdom's `cssstyle` drops `aspect-ratio` outright. */
  const shapeOf = (container: HTMLElement) =>
    Number(frameOf(container).style.getPropertyValue("--video-aspect"));

  it("narrows a portrait clip instead of letterboxing it", () => {
    const { container } = render(
      <VideoPlayer src="/media/1/full" filename="klip.mp4" width={1080} height={1920} />
    );

    const frame = frameOf(container);
    // 480 px of height is a single photo's budget, and 9:16 of that is 270 px
    // wide — a phone-shaped player, with no bars to be unobtrusive about.
    expect(frame.style.maxHeight).toBe("480px");
    expect(frame.style.maxWidth).toBe("270px");
    expect(shapeOf(container)).toBeCloseTo(0.5625, 4);
  });

  it("lets a landscape clip fill the column, as it always did", () => {
    const { container } = render(
      <VideoPlayer src="/media/1/full" filename="klip.mp4" width={1920} height={1080} />
    );

    // 853 px is wider than any surface that renders this, so `w-full` wins and
    // a 16:9 clip is exactly as wide as the post it sits in.
    expect(frameOf(container).style.maxWidth).toBe("853px");
  });

  it("takes the budget from the caller — a comment is not a post", () => {
    const { container } = render(
      <VideoPlayer src="/media/1/full" filename="klip.mp4" width={1080} height={1920} maxHeight={320} />
    );

    const frame = frameOf(container);
    expect(frame.style.maxHeight).toBe("320px");
    expect(frame.style.maxWidth).toBe("180px");
  });

  it("reserves 16:9 when the row carries no dimensions, then corrects itself", () => {
    const { container } = render(<VideoPlayer src="/media/1/full" filename="klip.mp4" />);

    // Bunny can answer without width/height, so the shape has to be guessed —
    // and then fixed from the element, which is loading its header anyway.
    expect(shapeOf(container)).toBeCloseTo(16 / 9, 4);
    expect(frameOf(container).style.maxWidth).toBe("853px");

    const video = container.querySelector("video")!;
    Object.defineProperty(video, "videoWidth", { value: 720, configurable: true });
    Object.defineProperty(video, "videoHeight", { value: 1280, configurable: true });
    fireEvent.loadedMetadata(video);

    expect(shapeOf(container)).toBeCloseTo(0.5625, 4);
    // The width budget follows the shape, so the correction narrows the player
    // rather than leaving a 16:9 hole with a portrait clip inside it.
    expect(frameOf(container).style.maxWidth).toBe("270px");
  });

  it("overrules a row whose stored dimensions are the coded, unrotated pair", () => {
    // The backend stores what ffprobe reports and rotates nothing, so an
    // iPhone portrait H.264 clip is stored 1920×1080 with a display matrix the
    // browser applies and the row does not mention. Believing the row would
    // put a portrait clip in a full-width landscape box with bars down both
    // sides — this PR's own bug, on the phone that reported it.
    const { container } = render(
      <VideoPlayer src="/media/1/full" filename="IMG_0042.mov" width={1920} height={1080} />
    );

    expect(frameOf(container).style.maxWidth).toBe("853px");

    const video = container.querySelector("video")!;
    Object.defineProperty(video, "videoWidth", { value: 1080, configurable: true });
    Object.defineProperty(video, "videoHeight", { value: 1920, configurable: true });
    fireEvent.loadedMetadata(video);

    expect(shapeOf(container)).toBeCloseTo(0.5625, 4);
    expect(frameOf(container).style.maxWidth).toBe("270px");
  });

  it("draws the processing placeholder in the very box the player will take", () => {
    // Same numbers in, same box out. NOTE that the wire does not yet give the
    // placeholder any numbers — `finishProcessing` writes the dimensions in the
    // UPDATE that flips the row to `ready` — so in production both sides of
    // this are the 16:9 fallback and a portrait card still moves once when the
    // transcode lands. This pins the component's half of it.
    const dims = { width: 1080, height: 1920 } as const;
    const waiting = render(<VideoPlayer src={null} status="processing" {...dims} />);
    const ready = render(<VideoPlayer src="/media/1/full" {...dims} />);

    // The promise this component has always made, and never kept for portrait:
    // the old placeholder was a hardcoded `aspect-video`, so the card jumped
    // every time a phone clip finished encoding.
    expect(frameOf(waiting.container).style.cssText).toBe(
      frameOf(ready.container).style.cssText
    );
  });

  it("hands sizing back to the caller in the lightbox, where a budget makes no sense", () => {
    const { container } = render(
      <VideoPlayer
        src="/media/1/full"
        width={1080}
        height={1920}
        maxHeight={null}
        className="max-w-full max-h-[55vh]"
      />
    );

    // No frame at all: the <video> is the root and wears the caller's classes.
    const video = container.firstElementChild as HTMLElement;
    expect(video.tagName).toBe("VIDEO");
    expect(video.className).toContain("max-h-[55vh]");
    expect(video.style.maxWidth).toBe("");
  });
});

/**
 * ============================================================================
 * A SHIMMER, NOT A BLACK SLAB — OSO-665
 * ============================================================================
 *
 * `<video poster>` fires no load event of its own, so the still is requested a
 * second time by an <img> we can listen to (one cache entry) and the reserved
 * box shimmers until it answers.
 */
describe("VideoPlayer's poster shimmer", () => {
  const shimmer = (container: HTMLElement) =>
    container.querySelector('[data-testid="video-poster-shimmer"]') as HTMLElement | null;

  /** jsdom does not fetch images; pin `complete` so each case says which it means. */
  const original = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "complete");
  function pinComplete(value: boolean) {
    Object.defineProperty(HTMLImageElement.prototype, "complete", {
      get: () => value,
      configurable: true,
    });
  }
  afterEach(() => {
    if (original) Object.defineProperty(HTMLImageElement.prototype, "complete", original);
  });

  it("shimmers until the still has decoded, then fades out", () => {
    pinComplete(false);
    const { container } = render(
      <VideoPlayer src="/media/1/full" poster="/media/1/poster" width={1080} height={1920} />
    );

    expect(shimmer(container)!.className).toContain("animate-pulse");
    // It must never eat the first press of play while it is up.
    expect(shimmer(container)!.className).toContain("pointer-events-none");

    fireEvent.load(container.querySelector("img")!);

    expect(shimmer(container)!.className).toContain("opacity-0");
    expect(shimmer(container)!.className).not.toContain("animate-pulse");
  });

  it("does not shimmer for a still that was already in cache", () => {
    // The load event can fire before React attaches `onLoad`, which without
    // the `complete` check would leave the shimmer up for good.
    pinComplete(true);
    const { container } = render(
      <VideoPlayer src="/media/1/full" poster="/media/1/poster" width={1080} height={1920} />
    );

    expect(shimmer(container)!.className).toContain("opacity-0");
  });

  it("gives up on a still that 404s rather than shimmering forever", () => {
    pinComplete(false);
    const { container } = render(
      <VideoPlayer src="/media/1/full" poster="/media/1/gone" width={1080} height={1920} />
    );

    fireEvent.error(container.querySelector("img")!);

    expect(shimmer(container)!.className).toContain("opacity-0");
  });

  it("shows nothing to wait for when the clip has no still", () => {
    pinComplete(false);
    const { container } = render(
      <VideoPlayer src="/media/1/full" width={1080} height={1920} />
    );

    // The black backdrop IS the final state here — a shimmer would be lying.
    expect(shimmer(container)).toBeNull();
    expect(container.querySelector("img")).toBeNull();
  });
});

/**
 * `removeLabel` exists because the action is not always the same action: on a
 * row that is nothing but this video there is no edit to make, only a delete,
 * and a button that still said "Fjern video" would be describing the wrong
 * one. `removeBusy` keeps it on screen while it runs.
 */
describe("VideoPlayer's recovery action", () => {
  it("says what the caller says it does", () => {
    render(
      <VideoPlayer
        src={null}
        status="failed"
        filename="klip.mp4"
        onRemove={() => {}}
        removeLabel="Slet kommentaren"
      />
    );

    expect(screen.getByText("Slet kommentaren")).toBeTruthy();
    expect(screen.queryByText("Fjern video")).toBeNull();
  });

  it("stays put and goes disabled while it runs", () => {
    const onRemove = vi.fn();
    render(
      <VideoPlayer
        src={null}
        status="failed"
        filename="klip.mp4"
        onRemove={onRemove}
        removeBusy
      />
    );

    const button = screen.getByText("Fjerner…") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(onRemove).not.toHaveBeenCalled();
  });
});

describe("a described video (OSO-1339)", () => {
  it("folds the description out under the video and back", () => {
    render(<VideoPlayer src="/media/1/full" filename="klip.mp4" width={1280} height={720} description="Mette byder velkommen" />);
    const button = screen.getByRole("button", { name: "Vis beskrivelsen af videoen" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("region", { name: "Beskrivelse af videoen" })).toBeNull();

    fireEvent.click(button);
    expect(screen.getByRole("button", { name: "Skjul beskrivelsen af videoen" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("region", { name: "Beskrivelse af videoen" })).toHaveTextContent("Mette byder velkommen");

    fireEvent.click(screen.getByRole("button", { name: "Skjul beskrivelsen af videoen" }));
    expect(screen.queryByRole("region", { name: "Beskrivelse af videoen" })).toBeNull();
  });

  it("steps the button aside while the video plays, for the browser's own controls", () => {
    const { container } = render(<VideoPlayer src="/media/1/full" filename="klip.mp4" width={1280} height={720} description="Mette byder velkommen" />);
    const video = container.querySelector("video")!;
    fireEvent.play(video);
    expect(screen.queryByRole("button", { name: "Vis beskrivelsen af videoen" })).toBeNull();
    fireEvent.pause(video);
    expect(screen.getByRole("button", { name: "Vis beskrivelsen af videoen" })).toBeInTheDocument();
  });

  it("shows the words under a video that cannot be played yet", () => {
    render(<VideoPlayer src={null} filename="klip.mp4" status="processing" description="Mette byder velkommen" />);
    expect(screen.getByRole("region", { name: "Beskrivelse af videoen" })).toHaveTextContent("Mette byder velkommen");
  });

  it("has no button when nobody wrote one", () => {
    render(<VideoPlayer src="/media/1/full" filename="klip.mp4" width={1280} height={720} description="   " />);
    expect(screen.queryByRole("button", { name: "Vis beskrivelsen af videoen" })).toBeNull();
  });
});
