import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { ImageCropper, croppedFile } from "../ImageCropper";
import { Dialog, DialogBody } from "../ui/Dialog";

/**
 * ESCAPE BELONGS TO WHATEVER IS ON TOP — AND WHILE CROPPING, THAT IS THE CROP
 *
 * At its `EventComposer` call site the cropper is a DOM child of a `Dialog`
 * panel, which closes on any Escape that reaches it un-`preventDefault()`ed —
 * so with no handler of its own, Escape mid-crop asked the composer whether to
 * discard the half-written event. `ImageCropper.tsx` has the full reasoning.
 *
 * The keydown is dispatched at an element INSIDE the overlay, as a real one
 * is: at `document` itself the capture/bubble distinction that orders the
 * cropper's listener ahead of the dialog's collapses.
 */
describe("ImageCropper — Escape", () => {
  it("cancels the crop", () => {
    const onCancel = vi.fn();
    render(
      <ImageCropper src="blob:x" aspect={16 / 9} onCrop={vi.fn()} onCancel={onCancel} />,
    );

    fireEvent.keyDown(screen.getByText("Gem"), { key: "Escape" });

    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("cancels the crop from the ✕, which takes Annullér's place", () => {
    const onCancel = vi.fn();
    render(
      <ImageCropper src="blob:x" aspect={16 / 9} onCrop={vi.fn()} onCancel={onCancel} />,
    );

    expect(screen.queryByRole("button", { name: "Annullér" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Luk" }));

    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("keeps that Escape from also closing the dialog it sits inside", () => {
    const onCancel = vi.fn();
    const onClose = vi.fn();
    render(
      <Dialog open onClose={onClose} label="Opret begivenhed">
        <DialogBody>
          <button>Annullér begivenheden</button>
        </DialogBody>
        <ImageCropper src="blob:x" aspect={16 / 9} onCrop={vi.fn()} onCancel={onCancel} />
      </Dialog>,
    );

    fireEvent.keyDown(screen.getByText("Gem"), { key: "Escape" });

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("leaves every other key to the dialog", () => {
    const onCancel = vi.fn();
    const onClose = vi.fn();
    render(
      <Dialog open onClose={onClose} label="Opret begivenhed">
        <DialogBody>
          <button>Annullér begivenheden</button>
        </DialogBody>
        <ImageCropper src="blob:x" aspect={16 / 9} onCrop={vi.fn()} onCancel={onCancel} />
      </Dialog>,
    );

    fireEvent.keyDown(screen.getByText("Gem"), { key: "Enter" });

    expect(onCancel).not.toHaveBeenCalled();
  });
});

/**
 * THE CANVAS HARNESS THE TWO DESCRIBES BELOW SHARE
 *
 * jsdom implements neither `HTMLCanvasElement#getContext` nor `#toBlob` nor
 * image decoding, so the three are stubbed — and that is what makes the
 * assertions measurements rather than restatements of the source: the recorded
 * `canvas.width`/`canvas.height` are the numbers the browser would encode, read
 * off the same canvas the real `toBlob` is handed.
 */
interface CropExport {
  width: number;
  height: number;
  type: string;
  quality: number | undefined;
}

interface CanvasHarness {
  /** Every `toBlob` the component has made since the last `save()`. */
  recorded: CropExport[];
  /** The size the stubbed decoder reports. Set it before rendering. */
  source: { w: number; h: number };
  /** How many sources have been decoded — one per real load. */
  decoded: number;
  /** The `fillStyle` of every `fillRect`, in order (OSO-1589). */
  fills: string[];
  /** The x, y, width, height of every `drawImage` of the source, in order. */
  draws: number[][];
}

/**
 * Installs the stubs for the surrounding `describe` and hands back a live
 * handle to what they saw. `source` and `decoded` are what the resize tests
 * need on top of OSO-436's `recorded`: a load that should not happen is only
 * observable by counting them.
 */
function stubCanvas(): CanvasHarness {
  const harness: CanvasHarness = { recorded: [], source: { w: 4000, h: 3000 }, decoded: 0, fills: [], draws: [] };

  let realGetContext: typeof HTMLCanvasElement.prototype.getContext;
  let realToBlob: typeof HTMLCanvasElement.prototype.toBlob;
  let RealImage: typeof Image;

  beforeEach(() => {
    harness.recorded = [];
    harness.source = { w: 4000, h: 3000 };
    harness.decoded = 0;
    harness.fills = [];
    harness.draws = [];
    realGetContext = HTMLCanvasElement.prototype.getContext;
    realToBlob = HTMLCanvasElement.prototype.toBlob;
    RealImage = globalThis.Image;

    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
      clearRect: vi.fn(),
      fillRect(this: { fillStyle: string }) {
        harness.fills.push(this.fillStyle);
      },
      // Five arguments is the source drawn into a box; nine is the preview row's copy.
      drawImage(...args: unknown[]) {
        if (args.length === 5) harness.draws.push(args.slice(1) as number[]);
      },
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      setTransform: vi.fn(),
      fillStyle: "",
      globalCompositeOperation: "",
      imageSmoothingEnabled: false,
      imageSmoothingQuality: "low",
    })) as unknown as typeof HTMLCanvasElement.prototype.getContext;

    HTMLCanvasElement.prototype.toBlob = function (
      this: HTMLCanvasElement,
      callback: BlobCallback,
      type?: string,
      quality?: unknown,
    ) {
      harness.recorded.push({
        width: this.width,
        height: this.height,
        type: type ?? "image/png",
        quality: quality as number | undefined,
      });
      callback(new Blob(["x"], { type: type ?? "image/png" }));
    };

    // A source of a known size that "loads" without a decoder.
    globalThis.Image = class {
      onload: (() => void) | null = null;
      width = harness.source.w;
      height = harness.source.h;
      set src(_value: string) {
        harness.decoded += 1;
        queueMicrotask(() => this.onload?.());
      }
    } as unknown as typeof Image;
  });

  afterEach(() => {
    HTMLCanvasElement.prototype.getContext = realGetContext;
    HTMLCanvasElement.prototype.toBlob = realToBlob;
    globalThis.Image = RealImage;
  });

  return harness;
}

/** Mounts the cropper and waits for the stubbed source to have "loaded". */
async function renderLoaded(aspect: number) {
  const view = render(
    <ImageCropper src="blob:x" aspect={aspect} onCrop={vi.fn()} onCancel={vi.fn()} />,
  );
  // Let the stubbed image "load" and the resulting state land.
  await screen.findByText("Gem");
  await new Promise((resolve) => setTimeout(resolve, 0));
  return view;
}

function previewCanvas(view: { container: HTMLElement }): HTMLCanvasElement {
  const canvas = view.container.querySelector("canvas");
  if (!canvas) throw new Error("no preview canvas");
  return canvas;
}

/**
 * jsdom never lays anything out, so the crop box's size is read where the
 * component states it: the preview canvas's CSS size.
 */
function boxSize(view: { container: HTMLElement }) {
  const { style } = previewCanvas(view);
  return { w: parseFloat(style.width), h: parseFloat(style.height) };
}

function zoomSlider(): HTMLInputElement {
  return screen.getByRole("slider") as HTMLInputElement;
}

/**
 * WHAT ACTUALLY LEAVES THE CROPPER (OSO-436)
 *
 * The graininess was never a server problem: the cropper exported from its own
 * 280 px preview viewport, so a group cover (`aspect={3}`) was uploaded at
 * 560 × 186 and an avatar at 400 × 400, and the server stores what it is given
 * (`UPLOADS_MAX_IMAGE_DIMENSION` is 0) and serves a cover at `full`.
 */
describe("ImageCropper — export size and format", () => {
  const canvas = stubCanvas();

  function save(): CropExport {
    canvas.recorded.length = 0;
    fireEvent.click(screen.getByText("Gem"));
    expect(canvas.recorded).toHaveLength(1);
    return canvas.recorded[0];
  }

  async function crop(aspect: number): Promise<CropExport> {
    await renderLoaded(aspect);
    return save();
  }

  it("exports a 3:1 group cover at 2048 wide as JPEG, not 560 wide as PNG", async () => {
    const out = await crop(3);
    expect(out.width).toBe(2048);
    // 2048 / 3 = 682.67; a canvas dimension is an unsigned long, so 682.
    expect(out.height).toBe(682);
    expect(out.type).toBe("image/jpeg");
    expect(out.quality).toBe(0.9);
  });

  it("exports a 16:9 event cover at 2048 wide as JPEG", async () => {
    const out = await crop(16 / 9);
    expect(out.width).toBe(2048);
    expect(out.height).toBe(1152);
    expect(out.type).toBe("image/jpeg");
  });

  it("exports a square avatar at 1024 and keeps PNG for flat-colour logos", async () => {
    const out = await crop(1);
    expect(out.width).toBe(1024);
    expect(out.height).toBe(1024);
    expect(out.type).toBe("image/png");
  });

  /**
   * The OSO-371 guard. A source smaller than the target must not be blown up
   * to it — `Math.min(desiredSize, viewportSize.w / scale)` caps at the source
   * pixels inside the crop rectangle, and raising `desiredSize` must not have
   * quietly removed that.
   */
  it("still caps at the source's own resolution inside the crop rectangle", async () => {
    canvas.source = { w: 300, h: 100 };

    const out = await crop(3);
    expect(out.width).toBe(300);
  });
});

/**
 * THE BOX TAKES THE ROOM IT IS GIVEN — AND GIVES THE CROP BACK (OSO-551)
 *
 * The box was a flat 280 px, so a 3:1 cover was framed in a 280 × 93 strip on
 * every screen there is; "the image preview is way too small" is what came
 * back. Making it follow the window is the easy half. The half worth testing is
 * that following the window costs the user nothing: a rotation, a desktop drag
 * or an on-screen keyboard must not re-decode the source, must not move the
 * framing, and must not change what gets saved.
 */
describe("ImageCropper — crop box size", () => {
  const canvas = stubCanvas();

  const realHeight = window.innerHeight;

  // Width is what the component measures — `documentElement.clientWidth`, the
  // viewport minus a classic scrollbar. Height falls through
  // `visualViewportRect` to `innerHeight`, since jsdom has no visualViewport.
  function setWindowSize(w: number, h: number) {
    Object.defineProperty(document.documentElement, "clientWidth", { value: w, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: h, configurable: true });
  }

  // The handler coalesces on `requestAnimationFrame`, so the new size lands a
  // frame later.
  async function resizeWindowTo(w: number, h: number) {
    setWindowSize(w, h);
    await act(async () => {
      fireEvent(window, new Event("resize"));
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    });
  }

  afterEach(() => {
    delete (document.documentElement as { clientWidth?: number }).clientWidth;
    Object.defineProperty(window, "innerHeight", { value: realHeight, configurable: true });
  });

  it("fills a desktop window instead of staying at 280 px", async () => {
    setWindowSize(1440, 900);

    const view = await renderLoaded(16 / 9);

    // Capped by MAX_BOX rather than by the window: 640 × 360 against 280 × 157.
    expect(boxSize(view)).toEqual({ w: 640, h: 360 });
  });

  it("gives a 3:1 cover the whole width, where it used to get 93 px of height", async () => {
    setWindowSize(1440, 900);

    const view = await renderLoaded(3);

    expect(boxSize(view).w).toBe(640);
    expect(boxSize(view).h).toBeGreaterThan(200);
  });

  it("stays inside a phone viewport", async () => {
    setWindowSize(375, 667);

    const view = await renderLoaded(3);

    // The dialog's `p-4`, the panel's 1px border and the body's `px-5` are the 74 px it may not take.
    expect(boxSize(view).w).toBe(375 - 74);
  });

  it("lets the height bind on a short window, so the panel still fits", async () => {
    setWindowSize(1440, 640);

    const view = await renderLoaded(1);

    // 640 - PANEL_CHROME_HEIGHT, not the 420 the width would have allowed.
    expect(boxSize(view)).toEqual({ w: 340, h: 340 });
  });

  /**
   * The old flat 280 was a floor as well as a ceiling. A landscape phone or a
   * desktop with devtools open has less height than the panel wants; the box
   * keeps the size it always had and the backdrop scrolls — shrinking it below
   * the old size would be the ticket's complaint, inverted.
   */
  it("never gets smaller than the old 280 px box on a short window", async () => {
    setWindowSize(1440, 460);

    expect(boxSize(await renderLoaded(1))).toEqual({ w: 280, h: 280 });
  });

  it("floors a 3:1 cover at the strip it used to be, not at a square's 280", async () => {
    // 380 - PANEL_CHROME_HEIGHT leaves 80 px, under the old strip's 93.
    setWindowSize(1440, 380);

    // fitViewport(3, 280, 280): 280 wide, 93.33 tall — as before.
    expect(boxSize(await renderLoaded(3)).w).toBe(280);
  });

  /**
   * The trap this ticket was really about. The loader used to be keyed on the
   * box size, so any resize re-decoded the source and re-fitted it — throwing
   * away the framing the user had just set because the window moved a pixel.
   */
  it("does not re-decode the source when the window resizes", async () => {
    setWindowSize(1440, 900);
    await renderLoaded(3);
    expect(canvas.decoded).toBe(1);

    await resizeWindowTo(900, 700);
    await resizeWindowTo(375, 667);

    expect(canvas.decoded).toBe(1);
  });

  it("keeps the user's framing, and the saved crop, across a resize", async () => {
    setWindowSize(1440, 900);
    const view = await renderLoaded(3);

    // Zoom in: a framing that is the user's choice, not the initial fit.
    fireEvent.change(zoomSlider(), { target: { value: "0.5" } });
    canvas.recorded.length = 0;
    fireEvent.click(screen.getByText("Gem"));
    const before = canvas.recorded[0];

    await resizeWindowTo(375, 667);

    // The box moved…
    expect(boxSize(view).w).toBe(375 - 74);
    // …and `scale`/`offset` moved with it, so the zoom is where it was left…
    expect(parseFloat(zoomSlider().value)).toBeCloseTo(0.5, 6);
    // …and the same region of the source is what gets saved.
    canvas.recorded.length = 0;
    fireEvent.click(screen.getByText("Gem"));
    expect(canvas.recorded[0].width).toBe(before.width);
  });

  /**
   * OSO-371's `fitScale > 1.5` was calibrated against the 280 px box. Judged
   * against the live one, this 300 × 100 source — which the export test above
   * shows is saved at its full 300 px either way — would be called low-res on a
   * desktop and fine on a phone.
   */
  it("does not call an image low-res just because the window is large", async () => {
    setWindowSize(1440, 900);
    canvas.source = { w: 300, h: 100 };

    await renderLoaded(3);

    expect(screen.queryByText(/lav opløsning/)).toBeNull();
  });

  it("still warns when the source really is too small", async () => {
    setWindowSize(1440, 900);
    canvas.source = { w: 150, h: 50 };

    await renderLoaded(3);

    expect(screen.queryByText(/lav opløsning/)).not.toBeNull();
  });

  /**
   * React registers `wheel` as a passive root listener, so `preventDefault()`
   * in an `onWheel` prop is a no-op — and the backdrop now scrolls, so a
   * scroll-zoom that is not prevented slides the panel away under the cursor.
   */
  it("zooms on the wheel and keeps the wheel from scrolling the backdrop", async () => {
    setWindowSize(1440, 900);
    const view = await renderLoaded(3);
    const before = parseFloat(zoomSlider().value);

    const notScrolled = !fireEvent.wheel(previewCanvas(view), { deltaY: -100 });

    expect(notScrolled).toBe(true);
    expect(parseFloat(zoomSlider().value)).toBeGreaterThan(before);
  });

  /**
   * A 1× backing store on a 2× display is upscaled by the compositor: "too
   * small" would have become "big and soft". The store is CSS px × DPR; the
   * export has its own canvas and must not notice (OSO-436).
   */
  it("backs the preview at devicePixelRatio, and exports as if it had not", async () => {
    setWindowSize(1440, 900);
    vi.stubGlobal("devicePixelRatio", 2);
    try {
      const view = await renderLoaded(3);

      const preview = previewCanvas(view);
      expect(boxSize(view).w).toBe(640);
      expect(preview.width).toBe(1280);
      expect(preview.height).toBe(Math.round((640 / 3) * 2));

      canvas.recorded.length = 0;
      fireEvent.click(screen.getByText("Gem"));
      expect(canvas.recorded[0].width).toBe(2048);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

/**
 * A COVER'S SQUARE (OSO-1429): a group's or an event's cover editor carries a
 * square to slide across the picture, and a list row showing the slice. Where
 * it sits is handed to `onCrop`, 0-100; a profile cover has none. Since
 * OSO-1571 it is a second step, after "Næste", over the picture held still.
 */
describe("ImageCropper — the cover's square", () => {
  const canvas = stubCanvas();

  async function renderSquare(square?: { name: string }) {
    const onCrop = vi.fn();
    render(<ImageCropper src="blob:x" aspect={3} square={square} onCrop={onCrop} onCancel={vi.fn()} />);
    await screen.findByText(square ? "Næste" : "Gem");
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    return onCrop;
  }

  it("frames the cover first, with no square, then the square over it after Næste", async () => {
    await renderSquare({ name: "Strikkeklubben" });
    expect(screen.getByText("Trin 1 af 2: Coverbillede")).toBeTruthy();
    expect(screen.queryByRole("slider", { name: "Det lille billede" })).toBeNull();
    expect(screen.queryByText("Sådan ser det ud i listen")).toBeNull();
    expect(screen.queryByText("Gem")).toBeNull();

    fireEvent.change(screen.getByRole("slider", { name: "Zoom" }), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Sort" }));
    const framed = canvas.draws[canvas.draws.length - 1];

    fireEvent.click(screen.getByText("Næste"));
    const heading = screen.getByText("Trin 2 af 2: Billede i listen");
    expect(document.activeElement).toBe(heading);
    expect(screen.getByRole("slider", { name: "Det lille billede" })).toBeTruthy();
    // The picture holds still: no zoom, no moving it, no colours, the same crop on its colour.
    expect(screen.queryByRole("slider", { name: "Zoom" })).toBeNull();
    expect(screen.queryByRole("application")).toBeNull();
    expect(screen.queryByRole("button", { name: "Flyt billedet ned" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Baggrundsfarve" })).toBeNull();
    expect(canvas.draws[canvas.draws.length - 1]).toEqual(framed);
    expect(canvas.fills[canvas.fills.length - 1]).toBe("#000000");
  });

  it("goes back with the crop and the square where they were", async () => {
    const onCrop = await renderSquare({ name: "Strikkeklubben" });
    fireEvent.click(screen.getByRole("button", { name: "Flyt billedet ned" }));
    const framed = canvas.draws[canvas.draws.length - 1];
    fireEvent.click(screen.getByText("Næste"));
    fireEvent.click(screen.getByRole("button", { name: "Flyt firkanten til højre" }));

    fireEvent.click(screen.getByText("Tilbage"));
    expect(document.activeElement).toBe(screen.getByText("Trin 1 af 2: Coverbillede"));
    expect(screen.queryByRole("slider", { name: "Det lille billede" })).toBeNull();
    expect(canvas.draws[canvas.draws.length - 1]).toEqual(framed);

    fireEvent.click(screen.getByText("Næste"));
    expect(screen.getByRole("slider", { name: "Det lille billede" }).getAttribute("aria-valuenow")).toBe("55");
    fireEvent.click(screen.getByText("Gem"));
    expect(onCrop).toHaveBeenCalledWith(expect.any(Blob), 55);
  });

  it("starts in the middle, moves by key, and hands its place to onCrop", async () => {
    const onCrop = await renderSquare({ name: "Strikkeklubben" });
    fireEvent.click(screen.getByText("Næste"));
    const square = screen.getByRole("slider", { name: "Det lille billede" });
    expect(square.getAttribute("aria-valuenow")).toBe("50");
    expect(screen.getByText("Strikkeklubben")).toBeTruthy();
    expect(screen.getByText("Sådan ser det ud i listen")).toBeTruthy();

    fireEvent.keyDown(square, { key: "End" });
    fireEvent.keyDown(square, { key: "ArrowLeft" });
    expect(square.getAttribute("aria-valuenow")).toBe("95");

    fireEvent.click(screen.getByText("Gem"));
    expect(onCrop).toHaveBeenCalledWith(expect.any(Blob), 95);
  });

  it("names a row without a name yet", async () => {
    await renderSquare({ name: "  " });
    fireEvent.click(screen.getByText("Næste"));
    expect(screen.getByText("Uden navn")).toBeTruthy();
  });

  it("has no square for a cover without a small picture", async () => {
    const onCrop = await renderSquare();
    expect(screen.queryByRole("slider", { name: "Det lille billede" })).toBeNull();
    expect(screen.queryByText("Trin 1 af 2: Coverbillede")).toBeNull();
    fireEvent.click(screen.getByText("Gem"));
    expect(onCrop).toHaveBeenCalledWith(expect.any(Blob), undefined);
  });
});

/**
 * ZOOMING A COVER OUT PAST ITS EDGE (OSO-1589): down to the whole picture
 * inside the box, never further, with the bands filled by a colour picked
 * under the slider, live in the box and in the saved file. An avatar still
 * stops where the picture covers its circle.
 */
describe("ImageCropper — zooming a cover out past its edge", () => {
  const canvas = stubCanvas();

  beforeEach(() => {
    // A 640 px box: a 3:1 cover is 640 × 213.33.
    Object.defineProperty(document.documentElement, "clientWidth", { value: 1440, configurable: true });
  });
  afterEach(() => {
    delete (document.documentElement as { clientWidth?: number }).clientWidth;
  });

  const lastDraw = () => canvas.draws[canvas.draws.length - 1];
  const fillRow = () => screen.queryByRole("group", { name: "Baggrundsfarve" });

  it("starts covering the box, with no colour to pick", async () => {
    await renderLoaded(3);
    expect(parseFloat(zoomSlider().value)).toBeGreaterThan(0);
    expect(fillRow()).toBeNull();
  });

  it("zooms out to the whole picture inside the box, and no further", async () => {
    await renderLoaded(3);
    fireEvent.change(zoomSlider(), { target: { value: "0" } });
    // 4000 × 3000 into 640 × 213.33: contained by the height, 284.44 wide, centred.
    const [x, y, w, h] = lastDraw();
    expect(h).toBeCloseTo(640 / 3, 6);
    expect(w).toBeCloseTo((640 / 3) * (4 / 3), 6);
    expect(x).toBeCloseTo((640 - w) / 2, 6);
    expect(y).toBeCloseTo(0, 6);

    fireEvent.click(screen.getByRole("button", { name: "Zoom ud" }));
    fireEvent.wheel(previewCanvas({ container: document.body }), { deltaY: 100 });
    expect(lastDraw()[2]).toBeCloseTo(w, 6);
  });

  it("keeps a zoomed-out picture inside the box, and covering where it is larger", async () => {
    const view = await renderLoaded(3);
    fireEvent.change(zoomSlider(), { target: { value: "0" } });
    const picture = previewCanvas(view);
    // 40 px a Shift+arrow: ten of them cross the 355 px of room.
    for (let i = 0; i < 10; i++) fireEvent.keyDown(picture, { key: "ArrowLeft", shiftKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Flyt billedet ned" }));
    expect(lastDraw()[0]).toBe(0);
    expect(lastDraw()[1]).toBeCloseTo(0, 6);

    for (let i = 0; i < 10; i++) fireEvent.keyDown(picture, { key: "ArrowRight", shiftKey: true });
    expect(lastDraw()[0] + lastDraw()[2]).toBeCloseTo(640, 6);
  });

  it("stops a drag at the box's edge at the cover scale, as it never did", async () => {
    const view = await renderLoaded(3);
    const picture = previewCanvas(view);
    picture.setPointerCapture = vi.fn();
    fireEvent.pointerDown(picture, { clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(picture, { clientX: 5000, clientY: 5000, pointerId: 1 });
    const [x, y] = lastDraw();
    expect(x).toBe(0);
    expect(y).toBe(0);
    expect(fillRow()).toBeNull();
  });

  it("offers the colours while a band shows, fills the box and the saved JPEG with the one picked", async () => {
    await renderLoaded(3);
    fireEvent.change(zoomSlider(), { target: { value: "0" } });

    const white = screen.getByRole("button", { name: "Hvid" });
    expect(white).toHaveAttribute("aria-pressed", "true");
    const black = screen.getByRole("button", { name: "Sort" });
    expect(black).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(black);
    expect(black).toHaveAttribute("aria-pressed", "true");
    expect(canvas.fills[canvas.fills.length - 1]).toBe("#000000");

    canvas.fills.length = 0;
    canvas.recorded.length = 0;
    fireEvent.click(screen.getByText("Gem"));
    expect(canvas.recorded[0].type).toBe("image/jpeg");
    expect(canvas.fills).toEqual(["#000000"]);

    // Zoomed back in to cover: the row goes, the colour stays picked.
    fireEvent.change(zoomSlider(), { target: { value: "0.5" } });
    expect(fillRow()).toBeNull();
  });

  it("never lets an avatar zoom out past its circle", async () => {
    await renderLoaded(1);
    expect(parseFloat(zoomSlider().value)).toBe(0);
    const before = lastDraw();
    fireEvent.click(screen.getByRole("button", { name: "Zoom ud" }));
    expect(lastDraw()).toEqual(before);
    expect(fillRow()).toBeNull();
  });
});

describe("croppedFile", () => {
  it("names a JPEG crop .jpg so the backend does not store it as a PNG", () => {
    const file = croppedFile(new Blob(["x"], { type: "image/jpeg" }), "cover");
    expect(file.name).toBe("cover.jpg");
    expect(file.type).toBe("image/jpeg");
  });

  it("names a PNG crop .png", () => {
    const file = croppedFile(new Blob(["x"], { type: "image/png" }), "avatar");
    expect(file.name).toBe("avatar.png");
    expect(file.type).toBe("image/png");
  });
});

describe("ImageCropper — keyboard", () => {
  stubCanvas();

  it("lets the picture be reached and the zoom be named (WCAG 2.1.1, 4.1.2)", async () => {
    await renderLoaded(16 / 9);
    const picture = screen.getByRole("application", { name: "Billedet. Flyt det med piletasterne" });
    expect(picture).toHaveAttribute("tabindex", "0");
    expect(fireEvent.keyDown(picture, { key: "ArrowLeft" })).toBe(false);
    expect(screen.getByRole("slider", { name: "Zoom" })).toBeInTheDocument();
  });
});

describe("ImageCropper — clicks for what a drag does (WCAG 2.5.7)", () => {
  stubCanvas();

  it("offers a button for each way a drag moves the picture, and zooms by them", async () => {
    await renderLoaded(16 / 9);
    for (const name of ["Zoom ind", "Zoom ud", "Flyt billedet op", "Flyt billedet ned", "Flyt billedet til venstre", "Flyt billedet til højre"]) {
      expect(screen.getByRole("button", { name })).toHaveAttribute("type", "button");
    }
    const zoom = screen.getByRole("slider", { name: "Zoom" }) as HTMLInputElement;
    const before = Number(zoom.value);
    fireEvent.click(screen.getByRole("button", { name: "Zoom ind" }));
    expect(Number(zoom.value)).toBeGreaterThan(before);
    fireEvent.click(screen.getByRole("button", { name: "Zoom ud" }));
    expect(Number(zoom.value)).toBe(before);
  });
});

/**
 * A PICTURE THE BROWSER CANNOT DECODE (OSO-1759) — an iPhone HEIC in Chrome
 * used to leave an empty box and a Gem that did nothing.
 */
describe("ImageCropper — a picture that cannot be opened", () => {
  let RealImage: typeof Image;
  beforeEach(() => {
    RealImage = globalThis.Image;
    globalThis.Image = class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onerror?.());
      }
    } as unknown as typeof Image;
  });
  afterEach(() => {
    globalThis.Image = RealImage;
  });

  it("says so, and Gem cannot be pressed", async () => {
    const onCrop = vi.fn();
    render(<ImageCropper src="blob:x" aspect={1} onCrop={onCrop} onCancel={vi.fn()} />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Billedet kan ikke åbnes. Prøv et andet billede, fx et JPG.",
    );
    expect(screen.getByRole("button", { name: "Gem" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Zoom ind" })).toBeNull();
  });
});

/** A picked file: the window is there at once, saying it is loading (OSO-1759). */
describe("ImageCropper — a picked file still being read", () => {
  it("says Indlæser billede…, with only Gem (off) and ✕ below", async () => {
    // The picture never finishes loading in jsdom: the window stays in its waiting state.
    const file = new File(["x"], "foto.jpg", { type: "image/jpeg" });
    render(<ImageCropper src={file} aspect={1} onCrop={vi.fn()} onCancel={vi.fn()} />);

    expect(screen.getAllByText("Indlæser billede…").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Gem" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Zoom ind" })).toBeNull();
  });
});
