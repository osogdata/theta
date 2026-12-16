"use client";

import { useState, useRef, useEffect, useLayoutEffect, useCallback } from "react";
import { flushSync } from "react-dom";
import { visualViewportRect } from "@/lib/anchoredPosition";
import { useT } from "@/lib/i18n/client";
import common from "@/lib/i18n/messages/common";
import m from "@/lib/i18n/messages/cImage";
import krea from "@/lib/i18n/messages/cKrea";
import { COVER_FILLS } from "@/lib/coverFill";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { Loader } from "@/components/ui/Loading";
import { pickedImageUrl } from "@/lib/heic";

interface ImageCropperProps {
  /**
   * The picture: an address, or a file just picked. A file opens the window at
   * once and says "Indlæser billede…" while it is made readable (an iPhone
   * photo is converted first, OSO-1759).
   */
  src: string | File;
  aspect: number; // width/height, e.g. 1 for square, 16/9 for cover
  /** `squareAt` only when `square` is set: where the square sits, 0-100. */
  onCrop: (blob: Blob, squareAt?: number) => void;
  onCancel: () => void;
  /**
   * A GROUP'S OR AN EVENT'S COVER (OSO-1429): a square to drag across the
   * picture, the slice its small picture is cut from, and a list row showing
   * it beside `name`. Not for a profile cover, which has no small picture.
   * It is a second step (OSO-1571): the cover is framed first, then the
   * square slides along it, the picture held still.
   */
  square?: { name: string };
  /**
   * The way into krearummet (`components/krea/KreaDialog`), a quiet link
   * beside "Gem" for whoever's picture will not fit this shape. The caller
   * closes this cropper and opens the craft room with `photo`, the picture's
   * readable address (`null` while it is still being read).
   */
  onKrea?: (photo: string | null) => void;
}

/**
 * The export format is the cropper's, not the call site's, so the call site
 * must not name the file. `prepareUpload` (backend `modules/uploads/hygiene.ts`)
 * takes the stored extension, the served `Content-Type` and the rendition
 * encoder from the filename, never from the bytes. All five call sites
 * hard-coded `"cover.png"` / `"image/png"`, true only while `handleCrop` always
 * emitted PNG; now that a cover comes back as JPEG, that literal would store
 * JPEG bytes as `.png`, serve them as `image/png` and re-encode every thumbnail
 * through the PNG encoder.
 *
 * `base` is the name without an extension ("cover", "avatar").
 */
export function croppedFile(blob: Blob, base: string): File {
  const type = blob.type || "image/png";
  const extension = type === "image/jpeg" ? "jpg" : "png";
  return new File([blob], `${base}.${extension}`, { type });
}

/**
 * How big the crop box may get (OSO-551). It used to be a flat 280 px along
 * whichever side the aspect made the long one, phone and 27" monitor alike — so
 * a 3:1 group cover was framed in a 280 × 93 strip, and this box is the only
 * look at the image anyone gets before it is saved.
 *
 * The numbers below restate the panel's own Tailwind classes in JS: a canvas
 * needs a pixel size before it can be laid out, so there is nothing to measure
 * until one is picked. Keep them in step with the classNames at the bottom of
 * the file — a few px out costs a few px of box and nothing worse.
 */
const BACKDROP_PADDING = 32; // `p-4` on `Dialog`'s wrapper, both sides
const PANEL_PADDING = 42; // `px-5` on `DialogBody` plus the panel's 1px border, both sides
// Everything in the panel that is not the box: the header, zoom slider, hint
// line, the low-res line when it shows, the footer, and the body's padding.
const PANEL_CHROME_HEIGHT = 300;
// Past this the box stops helping you frame and starts making the dialog a
// page. 640 × 213 for a 3:1 cover is more than five times the old area.
const MAX_BOX = { w: 640, h: 420 };
/**
 * The size the box always used to be, and still three of the things that size
 * was doing implicitly: the value before the window has been measured (and
 * under SSR), the FLOOR — a landscape phone or a desktop with devtools open
 * has less height than the panel wants, and the box never gets smaller than
 * it was; the dialog's body scrolls instead — and the frame the low-res warning is
 * calibrated in, see the loader.
 */
const BASE_BOX = 280;

interface Size {
  w: number;
  h: number;
}

/** The largest box of this `aspect` that fits inside `maxW` × `maxH`. */
function fitViewport(aspect: number, maxW: number, maxH: number): Size {
  const w = Math.round(Math.min(maxW, maxH * aspect));
  return { w, h: w / aspect };
}

/** The smallest scale at which `img` covers `box` — `object-fit: cover`. */
function coverScale(box: Size, img: { width: number; height: number }): number {
  return Math.max(box.w / img.width, box.h / img.height);
}

/**
 * The smallest scale a COVER may be zoomed out to (OSO-1589): the whole picture
 * inside the box, `object-fit: contain`. The bands it leaves are filled with
 * the colour picked under the slider. An avatar stops at `coverScale`.
 */
function containScale(box: Size, img: { width: number; height: number }): number {
  return Math.min(box.w / img.width, box.h / img.height);
}

/**
 * Where the picture may sit along one side: covering the box where it is the
 * larger (no gap opens at that edge), inside it where it is the smaller (it
 * never leaves the box). `size` is the drawn picture, `room` the box.
 */
function clampPan(v: number, size: number, room: number): number {
  const [lo, hi] = size >= room ? [room - size, 0] : [0, room - size];
  return Math.min(hi, Math.max(lo, v));
}

/**
 * Measured off the viewport, not off a laid-out element: see above for why
 * there is nothing to observe yet. It also makes the box a pure function of
 * the viewport, which is what lets the resize handler be a single `setState`.
 *
 * Width is `documentElement.clientWidth`, not `innerWidth`: a `fixed inset-0`
 * element is laid out in the viewport MINUS a classic scrollbar. Height is the visual
 * viewport, which is the one that shrinks for the software keyboard on iOS —
 * `innerHeight` does not (see `visualViewportRect`).
 */
function measureViewportWidth(aspect: number): number {
  const floor = fitViewport(aspect, BASE_BOX, BASE_BOX);
  if (typeof document === "undefined") return floor.w;
  const viewport = visualViewportRect();
  const maxW = Math.max(
    1,
    Math.min(document.documentElement.clientWidth - BACKDROP_PADDING - PANEL_PADDING, MAX_BOX.w)
  );
  const maxH = Math.min(
    Math.max(viewport.bottom - viewport.top - PANEL_CHROME_HEIGHT, floor.h),
    MAX_BOX.h
  );
  return fitViewport(aspect, maxW, maxH).w;
}

/** The preview row's square, in CSS px: the side menu's group picture (`size-8`) and then some. */
const PREVIEW_SIDE = 40;

export function ImageCropper({ src, aspect, onCrop, onCancel, square, onKrea }: ImageCropperProps) {
  // A picked file, made readable. Kept with its file, so a new file is never shown the old address.
  const [read, setRead] = useState<{ file: File; url: string } | null>(null);
  const handedOn = useRef(false);
  useEffect(() => {
    if (typeof src === "string") return;
    let live = true;
    let made: string | null = null;
    void pickedImageUrl(src).then((url) => {
      if (!live) return URL.revokeObjectURL(url);
      made = url;
      setRead({ file: src, url });
    });
    // The address holds the whole (converted) picture in memory: let it go
    // with the window, unless krearummet was handed it.
    return () => {
      live = false;
      if (made && !handedOn.current) URL.revokeObjectURL(made);
    };
  }, [src]);
  const url = typeof src === "string" ? src : read?.file === src ? read.url : null;
  const t = useT(m);
  const tc = useT(common);
  const tk = useT(krea);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [imgSize, setImgSize] = useState<{ width: number; height: number } | null>(null);
  const [loaded, setLoaded] = useState(false);
  // Scale and offset are one value because nothing changes one without at
  // least reading the other: zoom moves the offset to keep the centre put, a
  // resize multiplies both. One functional update is also what lets the
  // native wheel listener below zoom without re-subscribing every render.
  const [crop, setCrop] = useState({ scale: 1, x: 0, y: 0 });
  // The source needs noticeable upscaling just to cover the crop viewport —
  // a good sign the final image will look soft/pixelated once displayed at
  // full width (OSO-371). A soft warning, not a block: a small photo is
  // still better than none.
  const [lowRes, setLowRes] = useState(false);
  // The browser could not decode the picture (OSO-1759): said, not a blank box.
  const [failed, setFailed] = useState(false);
  const dragging = useRef(false);
  const lastPos = useRef({ x: 0, y: 0 });
  // Where the square sits along the box, 0-100 of the room it has (OSO-1429).
  const [squareAt, setSquareAt] = useState(50);
  const squareDrag = useRef<number | null>(null);
  const previewRef = useRef<HTMLCanvasElement>(null);
  // Two steps when there is a square (OSO-1571): one job on screen at a time,
  // as a reader took the square for the cover. Step 2 shows the step-1 crop
  // as it will be saved, and "Tilbage" keeps both the crop and the square.
  const twoSteps = !!square && aspect !== 1;
  const [step, setStep] = useState<1 | 2>(1);
  const squareStep = twoSteps && step === 2;
  const stepRef = useRef<HTMLParagraphElement>(null);
  // Focus follows the step to its heading, which stays mounted: rendered
  // first, so the heading is read out with its new words.
  const goToStep = (next: 1 | 2) => {
    flushSync(() => setStep(next));
    stepRef.current?.focus();
  };
  // A cover may zoom out past the picture's edge (OSO-1589); an avatar may not.
  const zoomsOut = aspect !== 1;
  // What fills the box where a zoomed-out picture leaves it uncovered.
  const [fill, setFill] = useState(COVER_FILLS[0].hex);

  /**
   * Escape cancels the crop, and is spent doing it.
   *
   * At one of the call sites — the channels experiment's `CoverDialog` — this
   * overlay is a DOM child of a `Dialog` panel (which is what keeps Tab from
   * being pulled back into the form behind it), and `Dialog` closes on any
   * Escape reaching it un-`preventDefault()`ed: with no handler here, Escape
   * while cropping would close the dialog behind it. The others
   * (`GroupHeader`, the profile page, group creation, `EventComposer`) render
   * it standalone, where Escape did nothing. The key means "cancel the crop"
   * at all of them, which is why the handler lives here and not in a caller.
   *
   * Capture phase is what makes `preventDefault()` — the same "handled" signal
   * `useDismissable` sends — arrive first: both listeners sit on `document`,
   * where bubble order is registration order, and the dialog was open before
   * this mounted. `onCancel` is read from a ref so an inline closure does not
   * re-subscribe.
   */
  const cancelRef = useRef(onCancel);
  useEffect(() => {
    cancelRef.current = onCancel;
  });
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      e.preventDefault();
      cancelRef.current();
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, []);

  // Viewport size for the crop area. One number in state, not a `{w,h}`
  // object: the height follows from the fixed aspect, and a primitive is what
  // lets React bail out of a resize that changed nothing, so the effect below
  // does not have to.
  const [viewportWidth, setViewportWidth] = useState(() => measureViewportWidth(aspect));
  const viewportSize = { w: viewportWidth, h: viewportWidth / aspect };

  useEffect(() => {
    // A rotation and a window being dragged fire on `window`; the visual
    // viewport is what fires when the software keyboard opens on iOS (and on
    // a pinch-zoom) — the same pair `useAnchoredPosition` listens to. One
    // frame per burst: a drag fires dozens of events between paints.
    let frame = 0;
    const onResize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setViewportWidth(measureViewportWidth(aspect)));
    };
    const vv = window.visualViewport;
    window.addEventListener("resize", onResize);
    vv?.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
      vv?.removeEventListener("resize", onResize);
    };
  }, [aspect]);

  /**
   * A resize moves the box, not the crop (OSO-551).
   *
   * `scale` and `offset` are both in box pixels, so a box growing by k describes
   * the same region of the source only if both are multiplied by k. The aspect
   * is fixed, so every resize is exactly one uniform k and the framing always
   * carries over. Everything derived follows: `minScale` and the slider are
   * ratios, and the export is `viewportSize.w / scale` source pixels, which k
   * cancels out of.
   *
   * Without this the loader below would re-run on every size change to re-fit
   * the image, as it was written — and re-decoding the source to throw away the
   * user's framing because the keyboard opened is a worse bug than the small box
   * this ticket is about.
   *
   * A layout effect: the draw effect below depends on the box size too and would
   * otherwise paint the new box once with the old scale before this correction
   * lands. `committedWidth` is the width the box actually has on screen, which
   * the loader and the zoom helper read instead of render-scope state so neither
   * depends on it.
   */
  const committedWidth = useRef(viewportWidth);
  useLayoutEffect(() => {
    const k = viewportWidth / committedWidth.current;
    committedWidth.current = viewportWidth;
    if (k === 1) return;
    setCrop((prev) => ({ scale: prev.scale * k, x: prev.x * k, y: prev.y * k }));
  }, [viewportWidth]);

  const committedBox = useCallback(
    (): Size => ({ w: committedWidth.current, h: committedWidth.current / aspect }),
    [aspect]
  );

  // Load image — keyed on the source alone, see above.
  useEffect(() => {
    if (url === null) return;
    const img = new Image();
    img.onerror = () => setFailed(true);
    img.onload = () => {
      setFailed(false);
      imgRef.current = img;
      setImgSize({ width: img.width, height: img.height });
      // Fit image to fill the viewport
      const box = committedBox();
      const fitScale = coverScale(box, img);
      setCrop({
        scale: fitScale,
        x: (box.w - img.width * fitScale) / 2,
        y: (box.h - img.height * fitScale) / 2,
      });
      // The warning keeps the box it was calibrated against: OSO-371 picked
      // `fitScale > 1.5` when the box was always 280 px, and it warns about the
      // saved image, which the preview size does not touch. Measured against
      // the live box, the same photo would read low-res on a 27" monitor and
      // fine on a phone.
      setLowRes(coverScale(fitViewport(aspect, BASE_BOX, BASE_BOX), img) > 1.5);
      setLoaded(true);
    };
    img.src = url;
  }, [url, aspect, committedBox]);

  // Draw. The backing store is CSS px × devicePixelRatio: at 640 px wide a
  // 1× store on a 2× display is upscaled to 1280 and "too small" turns into
  // "big and soft". The CSS size stays in `style` below, and the store is only
  // resized when it actually changes, because assigning `canvas.width` wipes
  // the bitmap and resets the context — on every drag frame, otherwise.
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const storeW = Math.round(viewportSize.w * dpr);
    const storeH = Math.round(viewportSize.h * dpr);
    if (canvas.width !== storeW) canvas.width = storeW;
    if (canvas.height !== storeH) canvas.height = storeH;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.clearRect(0, 0, viewportSize.w, viewportSize.h);
    ctx.fillStyle = zoomsOut ? fill : "#f3f4f6";
    ctx.fillRect(0, 0, viewportSize.w, viewportSize.h);
    // The default ("low") is one bilinear step: shrinking a big picture several
    // times over, as a zoomed-out cover does (OSO-1589), turns lines and text
    // jagged. Set on every draw, as resizing the store resets the context.
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, crop.x, crop.y, img.width * crop.scale, img.height * crop.scale);

    // Draw circular overlay for square aspect (avatar)
    if (aspect === 1) {
      ctx.save();
      ctx.globalCompositeOperation = "destination-in";
      ctx.beginPath();
      ctx.arc(viewportSize.w / 2, viewportSize.h / 2, viewportSize.w / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // The list row's picture: the square's slice of what the box shows, read
    // back off the canvas just drawn, so it is exactly what will be cut.
    const preview = previewRef.current;
    const pctx = preview?.getContext("2d");
    if (squareStep && preview && pctx) {
      const side = Math.min(viewportSize.w, viewportSize.h);
      const left = ((viewportSize.w - side) * squareAt) / 100;
      const top = ((viewportSize.h - side) * squareAt) / 100;
      const store = Math.round(PREVIEW_SIDE * dpr);
      if (preview.width !== store) preview.width = preview.height = store;
      pctx.imageSmoothingQuality = "high";
      pctx.drawImage(canvas, left * dpr, top * dpr, side * dpr, side * dpr, 0, 0, store, store);
    }
  }, [crop, viewportSize.w, viewportSize.h, aspect, squareAt, zoomsOut, fill, squareStep]);

  useEffect(() => {
    if (loaded) draw();
  }, [loaded, draw]);

  // Mouse/touch handlers
  const handlePointerDown = (e: React.PointerEvent) => {
    dragging.current = true;
    lastPos.current = { x: e.clientX, y: e.clientY };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragging.current) return;
    const dx = e.clientX - lastPos.current.x;
    const dy = e.clientY - lastPos.current.y;
    lastPos.current = { x: e.clientX, y: e.clientY };
    panTo(dx, dy);
  };

  const handlePointerUp = () => {
    dragging.current = false;
  };

  // The arrow keys move the picture as a drag does, 10 px a press, 40 with
  // Shift (WCAG 2.1.1).
  const handlePanKey = (e: React.KeyboardEvent) => {
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    // Alt/Ctrl/Cmd+arrow is the browser's, not the picture's.
    if (!dir || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    panBy(dir[0], dir[1], e.shiftKey ? 40 : 10);
  };

  /**
   * The picture moved by a drag, a key or a button, and stopped where
   * `clampPan` says: a drag used to be free, and could pull the picture out
   * of the box altogether (OSO-1589 made the bands a choice, with a colour).
   */
  const panTo = (dx: number, dy: number) => {
    const img = imgRef.current;
    if (!img) return;
    setCrop((prev) => ({
      ...prev,
      x: clampPan(prev.x + dx, img.width * prev.scale, viewportSize.w),
      y: clampPan(prev.y + dy, img.height * prev.scale, viewportSize.h),
    }));
  };

  /** One step of the picture, by an arrow key or an arrow button. */
  const panBy = (dx: number, dy: number, by: number) => panTo(dx * by, dy * by);

  // The square slides along the box's longer side; the picture under it does
  // not move. Its own pointer handlers, so a drag that starts on it is never
  // also a pan.
  const squareRoom = Math.abs(viewportSize.w - viewportSize.h);
  const moveSquare = (by: number) => setSquareAt((at) => Math.min(100, Math.max(0, at + by)));
  // The arrow keys move the square the way they point, as its buttons do: in a
  // tall box Up is towards the top (less), in a wide one Left is (OSO-1339).
  const tall = viewportSize.h > viewportSize.w;
  const squareKeys: Record<string, number> = tall
    ? { ArrowUp: -5, ArrowLeft: -5, ArrowDown: 5, ArrowRight: 5, Home: -100, End: 100 }
    : { ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5, Home: -100, End: 100 };

  // Zoom toward the centre of the box, clamped to [min, 5 × cover], where min
  // is the cover scale for an avatar and the contain scale for a cover
  // (OSO-1589). `pick` gets the range and the current scale, so the wheel can
  // be relative and the slider absolute. Within 2% of the cover scale it
  // snaps to it: the slider's steps would otherwise stop a hair short and
  // leave a one-pixel band.
  const zoomTo = useCallback(
    (pick: (minScale: number, maxScale: number, current: number) => number) => {
      const img = imgRef.current;
      if (!img) return;
      const box = committedBox();
      const cover = coverScale(box, img);
      const minScale = zoomsOut ? containScale(box, img) : cover;
      setCrop((prev) => {
        let scale = Math.max(minScale, Math.min(pick(minScale, cover * 5, prev.scale), cover * 5));
        if (Math.abs(scale - cover) < cover * 0.02) scale = cover;
        const cx = box.w / 2;
        const cy = box.h / 2;
        return {
          scale,
          x: clampPan(cx - (cx - prev.x) * (scale / prev.scale), img.width * scale, box.w),
          y: clampPan(cy - (cy - prev.y) * (scale / prev.scale), img.height * scale, box.h),
        };
      });
    },
    [committedBox, zoomsOut]
  );

  // A native listener, not `onWheel`: React registers `wheel` passively, so
  // `preventDefault()` in the prop is ignored and the wheel scrolls the
  // dialog's body — which it can, on a window too short for the box.
  useEffect(() => {
    const canvas = canvasRef.current;
    // In the square's step the picture holds still (OSO-1571).
    if (!canvas || squareStep) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomTo((_min, _max, current) => current * (e.deltaY > 0 ? 0.95 : 1.05));
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [zoomTo, squareStep]);

  const handleZoomSlider = (val: number) => zoomTo((min, max) => min + (max - min) * val);

  const handleCrop = () => {
    const canvas = document.createElement("canvas");
    const img = imgRef.current;
    if (!img) return;

    /**
     * Target the surface, not the preview (OSO-436).
     *
     * This used to be `aspect === 1 ? 400 : viewportSize.w * 2` — and
     * `viewportSize.w` is 280, so a group cover uploaded at 560 × 186, then
     * blown up to the full width of the main column: a 1.36× upscale on a 1×
     * display and 2.7× on a 2× one. That upscale is the reported grain, and
     * the server never saw anything better — it stores what it is given
     * (`UPLOADS_MAX_IMAGE_DIMENSION` is 0) and covers are served at `full`.
     *
     * Since OSO-590 the header band is `aspect-[3/1]`, so WIDTH is the only
     * thing that binds and `object-cover` crops nothing. Before that the band
     * was a fixed `h-48 lg:h-72` and was squarer than the crop, so height
     * bound and the sides were cut — which is the mismatch OSO-590 removed.
     *
     * 2048 covers a 1024 CSS px column at 2× DPR. 1024 for an avatar is the
     * ceiling worth sending: the largest avatar rendition is `s512` and
     * `renderVariant` resizes `withoutEnlargement`, so anything above that is
     * bytes nobody ever decodes.
     *
     * Keep the 2048 equal to `COVER_SIZE` in
     * `backend/src/modules/media/variants.ts`, the server-side ceiling covers
     * are served at (OSO-426) — same number, same reason, in two files that
     * cannot import from each other. The coupling is soft both ways (above it
     * the server downscales, below it `withoutEnlargement` passes the bytes
     * through), so this is a number to keep tidy, not an invariant to defend.
     */
    const desiredSize = aspect === 1 ? 1024 : 2048;
    // Cap at the source's own resolution within the cropped region
    // (viewportSize.w / scale native pixels) — desiredSize is a good target
    // for a large photo, but for a small one it just compounds the upscale
    // already applied to fill the viewport, producing a blurrier result
    // than the source ever had (OSO-371).
    const outputSize = Math.max(1, Math.min(desiredSize, viewportSize.w / crop.scale));
    canvas.width = outputSize;
    canvas.height = outputSize / aspect;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    /**
     * PNG for the avatar, JPEG for the cover.
     *
     * The old call was `toBlob(…, "image/png", 0.95)`, whose quality argument is
     * silently ignored — PNG is lossless. At 560 px that only wasted bytes; at
     * 2048 px a photographic PNG cover is several megabytes, so raising the
     * resolution without changing format would trade grain for weight. JPEG q0.9
     * at 2048 × 682 measured ~380 KB against ~3.8 MB as PNG, well inside the
     * 10 MB image limit (`UPLOADS_MAX_IMAGE_SIZE_KB`).
     *
     * The avatar stays PNG: it is often a logo or flat-colour mark, where JPEG
     * ringing shows and PNG is the smaller of the two anyway.
     */
    const type = aspect === 1 ? "image/png" : "image/jpeg";

    // JPEG has no alpha and the canvas spec composites onto black. A cover
    // zoomed out past its edge (OSO-1589) leaves uncovered canvas, so without
    // this it would pick up black bars where the preview showed the colour.
    if (type === "image/jpeg") {
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }

    // A 12 MP source into a 2048 px canvas is a large single-step downscale,
    // which browsers alias unless asked not to. This is the cheap half of the
    // fix; halving passes would be the expensive one, and are not needed yet.
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    const scaleRatio = outputSize / viewportSize.w;
    ctx.drawImage(
      img,
      crop.x * scaleRatio,
      crop.y * scaleRatio,
      img.width * crop.scale * scaleRatio,
      img.height * crop.scale * scaleRatio
    );

    canvas.toBlob(
      (blob) => {
        if (blob) onCrop(blob, square ? Math.round(squareAt) : undefined);
      },
      type,
      0.9
    );
  };

  // Dimensions come from state, not imgRef: the ref is for the imperative
  // canvas work below, and reading it during render only happened to be safe
  // because `loaded` re-rendered right after it was assigned.
  const cover = imgSize ? coverScale(viewportSize, imgSize) : 1;
  const minScale = imgSize && zoomsOut ? containScale(viewportSize, imgSize) : cover;
  const maxScale = cover * 5;
  const sliderVal = maxScale > minScale ? (crop.scale - minScale) / (maxScale - minScale) : 0;
  // Some of the box shows no picture: the colour that fills it can be picked.
  // A hair of slack, as a resize multiplies the scale by a float.
  const uncovered = zoomsOut && crop.scale < cover * 0.999;

  return (
    // No `onClose`: a click on the backdrop never threw a crop away, and
    // Escape is answered above. The ✕ is the way out, as "Annullér" was.
    //
    // Sized to the box rather than to `max-w-md`, so the panel follows the
    // crop area instead of the crop area being trapped inside it. The floor is
    // for a portrait aspect, whose box is narrow enough to squeeze the title
    // row — capped at the available width so it can never put the overflow
    // back on a small phone. A box taller than the window (a landscape phone,
    // where the `BASE_BOX` floor deliberately takes more than there is)
    // scrolls in the body, the header and the button holding still.
    <Dialog open className="w-auto max-w-full min-w-[min(280px,100%)]">
      <DialogHeader onClose={onCancel}>
        <DialogTitle>{aspect === 1 ? t.adjustAvatar : t.adjustCover}</DialogTitle>
      </DialogHeader>
      <DialogBody style={{ width: viewportSize.w + PANEL_PADDING }}>
      {twoSteps && (
        <p ref={stepRef} tabIndex={-1} className="mb-3 text-sm font-medium text-foreground outline-none">
          {squareStep ? t.stepSquare : t.stepCover}
        </p>
      )}
      <div
        className="relative mx-auto overflow-hidden bg-muted rounded-xl"
        style={{ width: viewportSize.w, height: viewportSize.h }}
      >
        {/* The same canvas in both steps; in the square's it is only the picture. */}
        {squareStep ? (
          // eslint-disable-next-line jsx-a11y/no-aria-hidden-on-focusable -- a <canvas> without tabIndex is not focusable; jsx-a11y counts every canvas as interactive
          <canvas ref={canvasRef} style={{ width: viewportSize.w, height: viewportSize.h }} aria-hidden />
        ) : (
          <canvas
            ref={canvasRef}
            style={{ width: viewportSize.w, height: viewportSize.h }}
            className="cursor-grab active:cursor-grabbing touch-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            tabIndex={0}
            // `application`, not `img`: a screen reader in browse mode keeps the
            // arrow keys for itself on anything else, so they never reach the picture.
            // eslint-disable-next-line jsx-a11y/no-interactive-element-to-noninteractive-role -- a custom keyboard widget; `application` hands it the arrow keys
            role="application"
            aria-label={t.panLabel}
            onKeyDown={handlePanKey}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
          />
        )}

        {!loaded && !failed && (
          // After a short beat, so a picture that is there at once does not flash it.
          <div className="absolute inset-0 flex items-center justify-center animate-[fade-in_0.3s_ease-out_0.3s_both]">
            <Loader late fill={false} className="py-0" label={t.loadingImage} />
          </div>
        )}

        {aspect === 1 && (
          <div
            className="absolute inset-0 pointer-events-none"
            style={{
              background: `radial-gradient(circle at center, transparent ${viewportSize.w / 2 - 1}px, rgba(0,0,0,0.4) ${viewportSize.w / 2}px)`,
            }}
          />
        )}

        {/* The square (OSO-1429), in its own step (OSO-1571). The shadow dims
            the rest of the picture and, being a shadow, takes no pointer. */}
        {squareStep && (
          <div
            role="slider"
            tabIndex={0}
            aria-label={t.squareLabel}
            aria-valuemin={0}
            aria-valuemax={100}
            // In a tall box it is an up-and-down slider, and higher is UP, as
            // a vertical slider reads: the value runs from the bottom.
            aria-orientation={tall ? "vertical" : "horizontal"}
            aria-valuenow={tall ? 100 - Math.round(squareAt) : Math.round(squareAt)}
            className="absolute rounded-md border-2 border-white cursor-ew-resize touch-none shadow-[0_0_0_9999px_rgba(0,0,0,0.45)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            style={{
              width: Math.min(viewportSize.w, viewportSize.h),
              height: Math.min(viewportSize.w, viewportSize.h),
              left: viewportSize.w > viewportSize.h ? (squareRoom * squareAt) / 100 : 0,
              top: viewportSize.h > viewportSize.w ? (squareRoom * squareAt) / 100 : 0,
            }}
            onPointerDown={(e) => {
              squareDrag.current = viewportSize.w >= viewportSize.h ? e.clientX : e.clientY;
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              if (squareDrag.current === null || squareRoom === 0) return;
              const at = viewportSize.w >= viewportSize.h ? e.clientX : e.clientY;
              moveSquare(((at - squareDrag.current) / squareRoom) * 100);
              squareDrag.current = at;
            }}
            onPointerUp={() => {
              squareDrag.current = null;
            }}
            onKeyDown={(e) => {
              const by = squareKeys[e.key];
              if (by === undefined) return;
              e.preventDefault();
              moveSquare(by);
            }}
          />
        )}
      </div>

      {/* Under the box, not in it: the box clips, and the words must wrap at any text size. */}
      {failed ? (
        <p role="alert" className="mt-3 text-center text-sm text-foreground break-words">
          {t.loadFailed}
        </p>
      ) : (
        !loaded && (
          <p aria-hidden className="mt-3 text-center text-sm text-foreground break-words animate-[fade-in_0.3s_ease-out_0.3s_both]">
            {t.loadingImage}
          </p>
        )
      )}

      {/* Until the picture is there, nothing to zoom, move or fill: only the box, Gem and ✕. */}
      {!loaded ? null : squareStep ? (
        <>
          {/* The square's ‹ › (OSO-1339, WCAG 2.5.7): along the box's longer side,
              sideways in a wide box, up and down in a tall one. */}
          <div className="flex items-center justify-center gap-2 mt-3">
            {viewportSize.w >= viewportSize.h ? (
              <>
                <CropButton label={t.squareLeft} onClick={() => moveSquare(-5)} path="M15 6l-6 6 6 6" boxed />
                <CropButton label={t.squareRight} onClick={() => moveSquare(5)} path="M9 6l6 6-6 6" boxed />
              </>
            ) : (
              <>
                <CropButton label={t.squareUp} onClick={() => moveSquare(-5)} path="M6 15l6-6 6 6" boxed />
                <CropButton label={t.squareDown} onClick={() => moveSquare(5)} path="M6 9l6 6 6-6" boxed />
              </>
            )}
          </div>
          <p className="text-xs text-subtle-foreground text-center mt-2">{t.squareHint}</p>
          <p className="text-xs font-medium text-muted-foreground mt-4 mb-1.5">{t.squarePreview}</p>
          <div className="flex items-center gap-3 rounded-card border border-border px-3 py-2.5">
            {/* eslint-disable-next-line jsx-a11y/no-aria-hidden-on-focusable -- a <canvas> without tabIndex is not focusable; jsx-a11y counts every canvas as interactive */}
            <canvas
              ref={previewRef}
              aria-hidden
              className="shrink-0 rounded-lg"
              style={{ width: PREVIEW_SIDE, height: PREVIEW_SIDE }}
            />
            <span className="min-w-0 truncate text-sm font-semibold text-foreground">{square?.name.trim() || t.untitled}</span>
          </div>
        </>
      ) : (
        <>
          <div className="flex items-center gap-3 mt-4 px-2">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-subtle-foreground shrink-0" aria-hidden="true">
              <circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /><line x1="8" y1="11" x2="14" y2="11" />
            </svg>
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={sliderVal}
              aria-label={t.zoom}
              onChange={(e) => handleZoomSlider(parseFloat(e.target.value))}
              className="flex-1 accent-violet-600"
            />
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-subtle-foreground shrink-0" aria-hidden="true">
              <circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /><line x1="11" y1="8" x2="11" y2="14" /><line x1="8" y1="11" x2="14" y2="11" />
            </svg>
          </div>

          {/* THE SAME BY CLICKS (OSO-1339, WCAG 2.5.7): what a drag does, one
              click each, for a hand that cannot drag — zoom and the picture's four
              ways. */}
          <div className="flex flex-wrap items-center justify-center gap-2 mt-3">
            <CropButton label={t.zoomOut} onClick={() => handleZoomSlider(Math.max(0, sliderVal - 0.1))} path="M5 12h14" />
            <CropButton label={t.zoomIn} onClick={() => handleZoomSlider(Math.min(1, sliderVal + 0.1))} path="M5 12h14M12 5v14" />
            <span className="w-3" aria-hidden="true" />
            <CropButton label={t.moveLeft} onClick={() => panBy(-1, 0, 20)} path="M15 6l-6 6 6 6" />
            <CropButton label={t.moveUp} onClick={() => panBy(0, -1, 20)} path="M6 15l6-6 6 6" />
            <CropButton label={t.moveDown} onClick={() => panBy(0, 1, 20)} path="M6 9l6 6 6-6" />
            <CropButton label={t.moveRight} onClick={() => panBy(1, 0, 20)} path="M9 6l6 6-6 6" />
          </div>

          {/* OSO-1589: only while the picture leaves part of the box bare. Its
              room is kept (`visibility`, which also takes it out of the tab order
              and the accessibility tree), so the panel does not grow under a
              slider being dragged. */}
          {zoomsOut && (
            <div
              className="flex items-center justify-center gap-2 mt-3"
              style={uncovered ? undefined : { visibility: "hidden" }}
            >
              <span className="text-xs font-medium text-muted-foreground">{t.fill}</span>
              <div role="group" aria-label={t.fill} className="flex gap-2">
                {COVER_FILLS.map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    aria-pressed={f.hex === fill}
                    aria-label={t.fillName(f.key)}
                    title={t.fillName(f.key)}
                    onClick={() => setFill(f.hex)}
                    // High contrast would drop the swatch's colour, which is all
                    // it shows: kept, with a button edge. The chosen one's ring
                    // is a shadow, which the mode drops, and an outline would
                    // look like the focus outline there: it gets a tick on a
                    // backdrop of its own instead.
                    className={`h-8 w-8 rounded-full border border-border flex items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring forced-colors:forced-color-adjust-none forced-colors:border-[color:ButtonText] ${
                      f.hex === fill ? "ring-2 ring-foreground ring-offset-2 ring-offset-surface forced-colors:ring-0 forced-colors:ring-offset-0" : ""
                    }`}
                    style={{ backgroundColor: f.hex }}
                  >
                    {f.hex === fill && (
                      <span
                        aria-hidden="true"
                        className="hidden forced-colors:flex h-5 w-5 items-center justify-center rounded-full border border-[color:CanvasText] bg-[color:Canvas] text-[color:CanvasText]"
                      >
                        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M20 6 9 17l-5-5" />
                        </svg>
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </div>
          )}

          <p className="text-xs text-subtle-foreground text-center mt-2">
            {t.cropHint}
          </p>
        </>
      )}

      {lowRes && !squareStep && (
        <p className="text-xs text-warning-muted-foreground text-center mt-2">
          {t.lowRes}
        </p>
      )}
      </DialogBody>
      <DialogFooter>
        {onKrea && loaded && !squareStep && (
          <button
            type="button"
            onClick={() => {
              handedOn.current = true;
              onKrea(url);
            }}
            title={tk.openHint}
            className="mr-auto text-xs font-medium text-primary hover:underline"
          >
            {tk.open}
          </button>
        )}
        {squareStep && (
          <button
            type="button"
            onClick={() => goToStep(1)}
            className="px-4 py-2.5 text-sm font-medium text-foreground border border-border rounded-xl hover:bg-muted transition-colors"
          >
            {tc.back}
          </button>
        )}
        <button
          type="button"
          onClick={twoSteps && !squareStep ? () => goToStep(2) : handleCrop}
          disabled={!loaded}
          className={`px-4 py-2.5 text-sm font-medium text-primary-solid-foreground bg-primary-solid ${BUTTON_EDGE} rounded-xl enabled:hover:bg-primary-solid-hover disabled:opacity-50 transition-colors`}
        >
          {twoSteps && !squareStep ? t.nextStep : tc.save}
        </button>
      </DialogFooter>
    </Dialog>
  );
}

/** One of the cropper's click controls: a round 44 px button with a stroke icon; `boxed` marks the square's own. */
function CropButton({ label, onClick, path, boxed = false }: { label: string; onClick: () => void; path: string; boxed?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={`w-11 h-11 flex items-center justify-center border border-border text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${boxed ? "rounded-lg" : "rounded-full"}`}
    >
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={path} />
      </svg>
    </button>
  );
}
