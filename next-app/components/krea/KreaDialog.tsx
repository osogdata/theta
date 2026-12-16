"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  Dialog,
  DialogBody,
  DialogFooter,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cKrea";
import {
  EDGE,
  KARTONS,
  KARTON_W,
  bbox,
  clampScale,
  cutOut,
  filling,
  isDark,
  kartonOf,
  laidDown,
  onTop,
  pathOf,
  onKarton,
  pieceAt,
  stuck,
  stack,
  topAt,
  tapeOver,
  tapePath,
  tapesOf,
  TAPE,
  TAPE_ALPHA,
  TAPE_MIN,
  toKarton,
  transformOf,
  update,
  wholePhoto,
  type KartonKey,
  type Piece,
  type Pt,
  type Scene,
} from "@/lib/krea/collage";
import {
  SHADOW,
  grainTile,
  greyCopy,
  loadPhoto,
  photoFromBlob,
  renderCover,
  type Photo,
} from "@/lib/krea/paper";
import { clearKreaDraft as forgetSheet, dropPhotos, kreaSheet, readDraft, savePhoto, saveScene } from "@/lib/krea/draft";
import { fetchFile } from "@/lib/api/uploads";
import { useNoStrayDrops } from "./CoverPickDialog";
import { browserReadableImage } from "@/lib/heic";

/**
 * KREARUMMET: a cover picture made by hand, for whoever has no photo in the
 * right shape. A sheet of KARTON in the cover's shape; photos cut with the
 * SAKS on a cutting mat; pieces laid on the karton, turned and sized, and
 * stuck down with the LIMSTIFT; the KOPIMASKINE for a second one, in colour
 * or black and white. The finished sheet is handed to the caller as a picked
 * file, like the perleplade's emoji, so the cover's own cropper and upload do
 * the rest.
 *
 * The unfinished karton is kept on the device (`lib/krea/draft`), one per
 * `draftKey` and cover shape. The caller forgets it with `clearKreaDraft` once the cover
 * made from it is saved.
 *
 * Meant to feel like the craft table, not like an editor: pieces lie a little
 * crooked, loose ones cast a shadow and glued ones lie flat, glue is purple
 * until it dries, and a glued piece will not budge when pushed.
 */
export function KreaDialog({
  open,
  onClose,
  onUse,
  aspect,
  photo,
  cover,
  draftKey,
}: {
  open: boolean;
  onClose: () => void;
  /** The finished cover, as a JPEG in the cover's shape. The dialog has already closed. */
  onUse: (file: File) => void;
  /** The cover's width ÷ height (`lib/coverAspect`). */
  aspect: number;
  /** A photo to start with (the one that would not fit the cropper), laid in the middle. */
  photo?: string;
  /** The cover there is now, offered on the shelf to start from (OSO-1650). */
  cover?: string | null;
  /**
   * Whose karton this is and what it is for (one member's cover for one
   * group, say). The draft is kept under it, so nobody opens another's.
   */
  draftKey: string;
}) {
  const t = useT(m);
  /** There are pieces on the karton: leaving is asked about first. */
  const underway = useRef(false);
  const [asking, setAsking] = useState(false);
  if (!open) return null;
  const leave = () => (underway.current ? setAsking(true) : onClose());
  return (
    // Every way out (the ✕, "Annullér", Escape, a click beside the panel)
    // goes through `leave`, which asks first when a picture is underway.
    <>
      <Dialog open onClose={leave} className="max-w-3xl">
        <DialogHeader onClose={leave}>
          <DialogTitle>{t.title}</DialogTitle>
          <DialogDescription>{t.subtitle}</DialogDescription>
        </DialogHeader>
        <KreaEditor
          onClose={onClose}
          onLeave={leave}
          onUnderway={(is) => {
            underway.current = is;
          }}
          onUse={onUse}
          aspect={aspect}
          photo={photo}
          cover={cover}
          sheet={kreaSheet(draftKey, aspect)}
        />
        {/* Inside, so it is the dialog's next step (ui/Dialog). */}
        <ConfirmDialog
          open={asking}
          title={t.leaveTitle}
          description={t.leaveHelp}
          confirmLabel={t.leave}
          cancelLabel={t.stay}
          variant="primary"
          onConfirm={() => {
            setAsking(false);
            underway.current = false;
            onClose();
          }}
          onCancel={() => setAsking(false)}
        />
      </Dialog>
    </>
  );
}

type Tool = "hand" | "glue" | "tape";
type Status =
  | "empty"
  | "pick"
  | "cut"
  | "tooSmall"
  | "placed"
  | "glueTool"
  | "tapeTool"
  | "taped"
  | "tapedNone"
  | "tapePicked"
  | "glued"
  | "alreadyGlued"
  | "stuck"
  | "peeled"
  | "copied"
  | "loading"
  | "loadFailed"
  | "coverFailed";

type Drag =
  | { kind: "tape"; before: Scene }
  | {
      kind: "move";
      id: string;
      before: Scene;
      start: Pt;
      from: Pt;
      moved?: boolean;
    }
  | {
      kind: "turn";
      id: string;
      before: Scene;
      centre: Pt;
      v0: Pt;
      scale0: number;
      angle0: number;
    }
  | {
      kind: "pinch";
      id: string;
      before: Scene;
      a0: Pt;
      b0: Pt;
      from: Pt;
      scale0: number;
      angle0: number;
    }
  | { kind: "glue"; before: Scene };

/** The craft table around the karton, and how much of it shows. */
const TABLE = "#E7DAC3";
const MARGIN = KARTON_W * 0.05;
/** The paper a piece is printed on. */
const PAPER = "#FDFCF8";
/** Glue stick purple, the kind that dries clear. */
const GLUE = "#A78BEB";
const UNDO_DEPTH = 40;
const DRY_MS = 1800;

const between = (lo: number, hi: number) => lo + Math.random() * (hi - lo);
const deg = (r: number) => (r * 180) / Math.PI;

function KreaEditor({
  onClose,
  onLeave,
  onUnderway,
  onUse,
  aspect,
  photo,
  cover,
  sheet,
}: {
  /** Closes at once: the picture is finished. */
  onClose: () => void;
  /** The ✕'s way out, which asks first when a picture is underway. */
  onLeave: () => void;
  onUnderway: (is: boolean) => void;
  onUse: (file: File) => void;
  aspect: number;
  photo?: string;
  cover?: string | null;
  /** The draft's name in storage (`kreaSheet`). */
  sheet: string;
}) {
  const t = useT(m);
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const H = KARTON_W / aspect;

  const [photos, setPhotos] = useState<Photo[]>([]);
  const photoMap = useRef(new Map<string, Photo>());
  /** Each photo's black-and-white copy, made once. */
  const greyOf = useRef(new Map<string, string>());
  const [scene, setScene] = useState<Scene>({ karton: "cream", pieces: [] });
  const sceneRef = useRef(scene);
  const [history, setHistory] = useState<Scene[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>("hand");
  /** The photo on the cutting mat, when the saks is out. */
  const [cutting, setCutting] = useState<string | null>(null);
  const [stroke, setStroke] = useState<Pt[] | null>(null);
  const strokeRef = useRef<Pt[] | null>(null);
  const cutPointer = useRef<number | null>(null);
  const [said, setSaid] = useState<Status | null>(null);
  const [lifted, setLifted] = useState<string | null>(null);
  /** Pieces that just arrived (off the mat, out of the copier): they slide in once. */
  const [fresh, setFresh] = useState<string | null>(null);
  /** Pieces with wet glue, each with the moment it was glued (the glaze's key). */
  const [wet, setWet] = useState<Record<string, number>>({});
  const [wiggle, setWiggle] = useState<{ id: string; n: number } | null>(null);
  const [copier, setCopier] = useState(false);
  /** The strip of tape being pulled out, from where it was pressed to where the finger is. */
  const [taping, setTaping] = useState<{ a: Pt; b: Pt } | null>(null);
  const tapingRef = useRef<{ a: Pt; b: Pt } | null>(null);
  const [busy, setBusy] = useState<"loading" | "making" | "copying" | null>(
    null,
  );
  const [failed, setFailed] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  /** The draft has been read: only then may the scene be written back over it. */
  const [ready, setReady] = useState(false);
  /** A sheet of karton has been picked. Until then the room shows only the shelf. */
  const [chosen, setChosen] = useState(false);
  const chosenRef = useRef(false);
  /** Karton units per screen pixel, for the handle and the scissors, which stay one size on screen. */
  const [upp, setUpp] = useState(1);
  const [matUpp, setMatUpp] = useState(1);

  const nextId = useRef(1);
  const drag = useRef<Drag | null>(null);
  const pointers = useRef(new Map<number, Pt>());
  const boardRef = useRef<SVGSVGElement>(null);
  const matRef = useRef<SVGSVGElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  // Closed while the picture was being made: it must not arrive after all.
  const gone = useRef(false);

  const later = (fn: () => void, ms: number) => {
    timers.current.push(setTimeout(fn, ms));
  };
  const wiggleN = useRef(0);
  const arrive = (id: string) => {
    setFresh(id);
    later(() => setFresh((f) => (f === id ? null : f)), 600);
  };
  const newId = (prefix: string) => `${prefix}${nextId.current++}`;

  const commit = (next: Scene) => {
    sceneRef.current = next;
    setScene(next);
  };
  /** One finished step: undoable. */
  const step = (next: Scene, before = sceneRef.current) => {
    if (next === before) return;
    setHistory((h) => [...h.slice(-(UNDO_DEPTH - 1)), before]);
    commit(next);
  };

  useEffect(() => {
    gone.current = false;
    const made = photoMap.current;
    const pending = timers.current;
    return () => {
      gone.current = true;
      pending.forEach(clearTimeout);
      for (const p of made.values()) URL.revokeObjectURL(p.url);
    };
  }, []);

  // The draft follows the scene, a moment after it settles: a drag changes it
  // every frame. Closed within that moment, the last change is still written.
  /** The photos the cropper handed over, by URL: opened again with the same one, it is not added twice. */
  const handed = useRef<string[]>([]);
  /**
   * Photos taken off the table with the cross. Only hidden for now: a piece
   * already cut from one still needs it, and so does an undo. The ones nothing
   * uses are forgotten for good the next time the room opens.
   */
  const [away, setAway] = useState<string[]>([]);
  const awayRef = useRef<string[]>([]);
  const draftOf = (s: Scene) => ({
    scene: s,
    away: awayRef.current,
    nextId: nextId.current,
    greyOf: [...greyOf.current],
    handed: handed.current,
    chosen: chosenRef.current,
  });
  useEffect(() => {
    if (!ready) return;
    const id = setTimeout(() => void saveScene(sheet, draftOf(scene)), 400);
    return () => clearTimeout(id);
  }, [scene, ready, sheet]);
  const readyRef = useRef(false);
  // Not on the shelf: the photo the room opened with lies there already, and nothing is made yet.
  const underway = chosen && scene.pieces.length > 0;
  useEffect(() => {
    onUnderway(underway);
    // The parent's callback is a fresh function every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [underway]);
  useEffect(
    () => () => {
      if (readyRef.current) void saveScene(sheet, draftOf(sceneRef.current));
    },
    [sheet],
  );

  // The handle and the scissors are drawn in karton units but should stay
  // finger-sized whatever the screen, so the scale is measured.
  useLayoutEffect(() => {
    const measure = () => {
      const b = boardRef.current?.getBoundingClientRect();
      if (b && b.width > 0) setUpp((KARTON_W + 2 * MARGIN) / b.width);
      const mat = matRef.current;
      const ctm = mat?.getScreenCTM();
      if (ctm && ctm.a > 0) setMatUpp(1 / ctm.a);
    };
    measure();
    const ro =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    if (boardRef.current) ro?.observe(boardRef.current);
    if (matRef.current) ro?.observe(matRef.current);
    return () => ro?.disconnect();
  }, [cutting, chosen]);

  // --- photos -----------------------------------------------------------------

  const addPhoto = async (
    from: Blob | string | Promise<Blob>,
    then: "lay" | "fill" | "cut" | "keep",
  ) => {
    setBusy("loading");
    setSaid("loading");
    try {
      const p = await loadPhoto(newId("f"), await from);
      if (gone.current) return URL.revokeObjectURL(p.url);
      photoMap.current.set(p.id, p);
      setPhotos((list) => [...list, p]);
      void savePhoto(sheet, p);
      if (then === "lay") {
        // The photo the room opened with is where the karton starts, like the
        // sheet picked off the shelf: not a step to undo.
        // eslint-disable-next-line react-hooks/immutability -- called after an await, long after render has declared it; a fresh closure each render, so nothing is stale
        lay(p.id, wholePhoto(p.w, p.h), true, false);
      } else if (then === "fill") {
        // A karton picked while the cover was on its way wins: the cover
        // waits on the table with the other photos.
        if (chosenRef.current) return setSaid(null);
        // The old cover, edge to edge, is where the new one starts: not a
        // step to undo, and the karton under it is picked with it.
        const id = newId("p");
        commit({
          ...sceneRef.current,
          pieces: [...sceneRef.current.pieces, filling(id, p.id, p.w, p.h, aspect)],
        });
        // eslint-disable-next-line react-hooks/immutability -- called after an await, long after render has declared it; a fresh closure each render, so nothing is stale
        choose(sceneRef.current.karton);
        setSelected(id);
        setSaid(null);
      } else if (then === "cut") {
        setSelected(null);
        // eslint-disable-next-line react-hooks/immutability -- called after an await, long after render has declared it; a fresh closure each render, so nothing is stale
        toMat(p.id);
        setSaid(null);
      } else {
        setSaid(null);
      }
    } catch {
      // The cover is fetched, not picked: there is no other one to try.
      if (!gone.current) setSaid(then === "fill" ? "coverFailed" : "loadFailed");
    } finally {
      if (!gone.current) setBusy(null);
    }
  };

  // On opening: the karton from last time, if there is one. Then the photo
  // that did not fit the cropper. On an empty karton it goes straight in the
  // middle (the simple cover, one picture on a coloured sheet, with no step
  // taken at all); on one already begun it joins the photos, ready for the saks.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      const kept = await readDraft(sheet);
      if (gone.current) return;
      let begun = false;
      if (kept) {
        // A photo taken off the table that no piece is cut from (nor from its
        // black-and-white copy) is forgotten here, with that copy.
        const used = new Set(kept.draft.scene.pieces.map((p) => p.source));
        const greys = new Map(kept.draft.greyOf);
        const off = kept.draft.away ?? [];
        const forget = off.filter(
          (id) => !used.has(id) && !used.has(greys.get(id) ?? ""),
        );
        const forgotten = new Set(
          forget.flatMap((id) => [id, greys.get(id) ?? id]),
        );
        void dropPhotos(sheet, [...forgotten]);
        awayRef.current = off.filter((id) => !forgotten.has(id));
        setAway(awayRef.current);
        const back = (
          await Promise.all(
            kept.photos.filter((p) => !forgotten.has(p.id)).map((p) =>
              photoFromBlob(p.id, p.blob).catch(() => null),
            ),
          )
        ).filter((p) => p !== null);
        if (gone.current)
          return back.forEach((p) => URL.revokeObjectURL(p.url));
        // In the order they arrived (f2 before f10), not the store's key order.
        const num = (id: string) => Number(id.slice(1)) || 0;
        back.sort((a, b) => num(a.id) - num(b.id));
        for (const p of back) photoMap.current.set(p.id, p);
        setPhotos(back);
        // A piece whose photo did not come back cannot be drawn: it is left out.
        const pieces = kept.draft.scene.pieces.filter((p) =>
          photoMap.current.has(p.source),
        );
        // A strip of tape holds only the pieces that came back.
        const tapes = tapesOf(kept.draft.scene).map((x) => ({
          ...x,
          holds: x.holds.filter((id) => pieces.some((p) => p.id === id)),
        }));
        commit({ karton: kept.draft.scene.karton, pieces, tapes });
        // Past every id in use, whatever the stored counter says: a photo is
        // written at once, the counter only when the scene next settles.
        nextId.current = Math.max(
          nextId.current,
          kept.draft.nextId || 1,
          ...[...back, ...pieces, ...tapes].map((x) => num(x.id) + 1),
        );
        handed.current = kept.draft.handed ?? [];
        greyOf.current = new Map(
          kept.draft.greyOf.filter(
            ([a, b]) => photoMap.current.has(a) && photoMap.current.has(b),
          ),
        );
        begun = pieces.length > 0;
        if (kept.draft.chosen) {
          chosenRef.current = true;
          setChosen(true);
        }
      }
      readyRef.current = true;
      setReady(true);
      if (photo && !handed.current.includes(photo)) {
        handed.current = [...handed.current, photo];
        await addPhoto(photo, begun ? "keep" : "lay");
      }
    })();
    // Once, on opening: `addPhoto` is a fresh function every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Pictures onto the table, dropped or picked, several at once if they like.
   * They wait there: the saks comes out when one of them is pressed.
   */
  const adding = useRef(false);
  const addFiles = async (files: File[]) => {
    if (!files.length || adding.current) return;
    // A phone's own format can arrive with no type at all: the loader decides.
    const images = files.filter((f) => !f.type || f.type.startsWith("image/"));
    if (!images.length) return setSaid("loadFailed");
    adding.current = true;
    try {
      for (const f of images) await addPhoto(await browserReadableImage(f).catch(() => f), "keep");
    } finally {
      adding.current = false;
    }
  };

  const onFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    void addFiles(files);
  };

  /** Off the table. What is already cut from it stays on the karton. */
  const takeAway = (id: string) => {
    awayRef.current = [...awayRef.current, id];
    setAway(awayRef.current);
    if (cutting === id) toMat(null);
    void saveScene(sheet, draftOf(sceneRef.current));
  };

  // Entering a child of the drop zone fires a leave on the zone first: counted, not toggled.
  const [over, setOver] = useState(false);
  const overDepth = useRef(0);
  useNoStrayDrops(true);
  const carriesFiles = (e: React.DragEvent) =>
    Array.from(e.dataTransfer.types).includes("Files");

  /** A new piece on the karton, a little crooked, picked up and ready to move. */
  /**
   * Onto the cutting mat with a photo, or back to the karton. The board and
   * the mat take each other's place, so a finger still down on the one that
   * goes never lifts there: whatever it was doing is dropped here.
   */
  const toMat = (id: string | null) => {
    pointers.current.clear();
    drag.current = null;
    cutPointer.current = null;
    strokeRef.current = null;
    tapingRef.current = null;
    setStroke(null);
    setTaping(null);
    setLifted(null);
    setCutting(id);
  };

  const lay = (source: string, shape: Pt[], whole: boolean, undoable = true) => {
    const id = newId("p");
    const piece = laidDown(id, source, shape, aspect, {
      whole,
      tilt: whole ? between(-1.5, 1.5) : between(-4, 4),
    });
    const next = { ...sceneRef.current, pieces: [...sceneRef.current.pieces, piece] };
    if (undoable) step(next);
    else commit(next);
    setSelected(id);
    toMat(null);
    setTool("hand");
    arrive(id);
    setSaid("placed");
  };

  const openSaks = () => {
    setCopier(false);
    // The newest photo on the table; a black-and-white copy is not one of them.
    const last = photos
      .filter((p) => !p.id.startsWith("g") && !away.includes(p.id))
      .pop();
    if (!last) return fileRef.current?.click();
    setSelected(null);
    toMat(last.id);
    setSaid(null);
  };

  // --- pointer helpers -----------------------------------------------------------

  const svgPoint = (
    svg: SVGSVGElement,
    e: { clientX: number; clientY: number },
  ): Pt => {
    const ctm = svg.getScreenCTM();
    if (!ctm) return { x: 0, y: 0 };
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    return { x: p.x, y: p.y };
  };

  // --- the cutting mat ---------------------------------------------------------

  const onMatDown = (e: React.PointerEvent<SVGSVGElement>) => {
    // One hand on the saks: a second finger or a resting palm is not part of the cut.
    if (e.button !== 0 || strokeRef.current) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    cutPointer.current = e.pointerId;
    const p = svgPoint(e.currentTarget, e);
    strokeRef.current = [p];
    setStroke([p]);
  };
  const onMatMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!strokeRef.current || e.pointerId !== cutPointer.current) return;
    const next = [...strokeRef.current, svgPoint(e.currentTarget, e)];
    strokeRef.current = next;
    setStroke(next);
  };
  const onMatUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.pointerId !== cutPointer.current) return;
    const s = strokeRef.current;
    strokeRef.current = null;
    setStroke(null);
    const p = cutting ? photoMap.current.get(cutting) : undefined;
    if (!s || !p) return;
    const shape = cutOut(s, p.w, p.h);
    if (!shape) return setSaid("tooSmall");
    lay(p.id, shape, false);
  };

  // --- the karton -----------------------------------------------------------------

  const pieceById = (id: string) =>
    sceneRef.current.pieces.find((p) => p.id === id);

  // Both animations are taken off again once played: a piece's node is moved
  // in the DOM when it comes on top, and a class still on it would replay.
  const shake = (id: string) => {
    const n = (wiggleN.current += 1);
    setWiggle({ id, n });
    later(() => setWiggle((w) => (w?.n === n ? null : w)), 400);
  };

  const glue = (piece: Piece) => {
    commit({
      ...sceneRef.current,
      pieces: update(sceneRef.current.pieces, piece.id, { glued: true }),
    });
    // eslint-disable-next-line react-hooks/purity -- glue runs from a pointer handler, never during render
    const at = Date.now();
    setWet((w) => ({ ...w, [piece.id]: at }));
    later(
      () =>
        setWet((w) => {
          if (w[piece.id] !== at) return w;
          const rest = { ...w };
          delete rest[piece.id];
          return rest;
        }),
      DRY_MS,
    );
    setSaid("glued");
  };

  /** Every loose piece stuck down at once: one step to undo. */
  const glueAll = () => {
    const before = sceneRef.current;
    for (const p of before.pieces) if (!stuck(before, p)) glue(p);
    setHistory((h) => [...h.slice(-(UNDO_DEPTH - 1)), before]);
    setTool("hand");
    toMat(null);
  };

  const glueAt = (p: Pt) => {
    const piece = pieceAt(sceneRef.current.pieces, p);
    if (piece && !stuck(sceneRef.current, piece)) glue(piece);
  };

  const startTurn = (e: React.PointerEvent, piece: Piece) => {
    e.stopPropagation();
    const svg = boardRef.current;
    if (!svg) return;
    svg.setPointerCapture?.(e.pointerId);
    const p = svgPoint(svg, e);
    pointers.current.set(e.pointerId, p);
    drag.current = {
      kind: "turn",
      id: piece.id,
      before: sceneRef.current,
      centre: { x: piece.x, y: piece.y },
      v0: { x: p.x - piece.x, y: p.y - piece.y },
      scale0: piece.scale,
      angle0: piece.angle,
    };
    setLifted(piece.id);
  };

  const onBoardDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const p = svgPoint(e.currentTarget, e);
    pointers.current.set(e.pointerId, p);
    setCopier(false);

    // A second finger on a piece being moved: pinch to size and turn it.
    const d = drag.current;
    // (Or back on it, after one of two was lifted: the pinch starts over from here.)
    if (pointers.current.size === 2 && (d?.kind === "move" || d?.kind === "pinch")) {
      const piece = pieceById(d.id);
      const [a0, b0] = [...pointers.current.values()];
      if (piece) {
        drag.current = {
          kind: "pinch",
          id: d.id,
          before: d.before,
          a0,
          b0,
          from: { x: piece.x, y: piece.y },
          scale0: piece.scale,
          angle0: piece.angle,
        };
      }
      return;
    }
    if (pointers.current.size > 1) return;

    if (tool === "tape") {
      drag.current = { kind: "tape", before: sceneRef.current };
      tapingRef.current = { a: p, b: p };
      setTaping(tapingRef.current);
      setSelected(null);
      return;
    }

    if (tool === "glue") {
      drag.current = { kind: "glue", before: sceneRef.current };
      const piece = pieceAt(sceneRef.current.pieces, p);
      if (piece && stuck(sceneRef.current, piece)) setSaid("alreadyGlued");
      else glueAt(p);
      return;
    }

    // Whatever lies on top there: a piece, or the tape across it.
    const top = topAt(sceneRef.current, p);
    if (top?.tape) {
      setSelected(top.tape.id);
      setSaid("tapePicked");
      return;
    }

    const piece = top?.piece;
    if (!piece) {
      setSelected(null);
      return;
    }
    setSelected(piece.id);
    if (stuck(sceneRef.current, piece)) {
      setSaid("stuck");
      shake(piece.id);
      return;
    }
    const before = sceneRef.current;
    // Picked up off the table, it comes up on top of the pile.
    commit({ ...before, pieces: onTop(before.pieces, piece.id) });
    drag.current = {
      kind: "move",
      id: piece.id,
      before,
      start: p,
      from: { x: piece.x, y: piece.y },
    };
    setLifted(piece.id);
  };

  const onBoardMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d || !pointers.current.has(e.pointerId)) return;
    const p = svgPoint(e.currentTarget, e);
    pointers.current.set(e.pointerId, p);
    const s = sceneRef.current;

    if (d.kind === "glue") return glueAt(p);
    if (d.kind === "tape") {
      if (!tapingRef.current) return;
      tapingRef.current = { a: tapingRef.current.a, b: p };
      return setTaping(tapingRef.current);
    }
    if (d.kind === "move") {
      d.moved = true;
      return commit({
        ...s,
        pieces: update(
          s.pieces,
          d.id,
          onKarton(
            { x: d.from.x + p.x - d.start.x, y: d.from.y + p.y - d.start.y },
            aspect,
          ),
        ),
      });
    }
    const piece = pieceById(d.id);
    if (!piece) return;
    if (d.kind === "turn") {
      const v = { x: p.x - d.centre.x, y: p.y - d.centre.y };
      const r0 = Math.hypot(d.v0.x, d.v0.y) || 1;
      return commit({
        ...s,
        pieces: update(s.pieces, d.id, {
          scale: clampScale(piece, (d.scale0 * Math.hypot(v.x, v.y)) / r0),
          angle:
            d.angle0 + deg(Math.atan2(v.y, v.x) - Math.atan2(d.v0.y, d.v0.x)),
        }),
      });
    }
    // Pinch: the two fingers' middle moves it, their spread sizes it, their turn turns it.
    const [a, b] = [...pointers.current.values()];
    if (!a || !b) return;
    const spread0 = Math.hypot(d.b0.x - d.a0.x, d.b0.y - d.a0.y) || 1;
    commit({
      ...s,
      pieces: update(s.pieces, d.id, {
        ...onKarton(
          {
            x: d.from.x + (a.x + b.x - d.a0.x - d.b0.x) / 2,
            y: d.from.y + (a.y + b.y - d.a0.y - d.b0.y) / 2,
          },
          aspect,
        ),
        scale: clampScale(
          piece,
          (d.scale0 * Math.hypot(b.x - a.x, b.y - a.y)) / spread0,
        ),
        angle:
          d.angle0 +
          deg(
            Math.atan2(b.y - a.y, b.x - a.x) -
              Math.atan2(d.b0.y - d.a0.y, d.b0.x - d.a0.x),
          ),
      }),
    });
  };

  const onBoardUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!pointers.current.delete(e.pointerId)) return;
    const d = drag.current;
    // One finger lifted from a pinch: the piece stays where the pinch left it.
    if (d?.kind === "pinch" && pointers.current.size > 0) return;
    if (pointers.current.size > 0) return;
    drag.current = null;
    setLifted(null);
    if (d?.kind === "tape") {
      const strip = tapingRef.current;
      tapingRef.current = null;
      setTaping(null);
      // A tap, or a stub too short to hold anything, lays no tape.
      if (!strip || Math.hypot(strip.b.x - strip.a.x, strip.b.y - strip.a.y) < TAPE_MIN) return;
      const s = sceneRef.current;
      const holds = tapeOver(s.pieces, strip.a, strip.b);
      step({ ...s, tapes: [...tapesOf(s), { id: newId("t"), ...strip, holds }] });
      setSaid(holds.length > 0 ? "taped" : "tapedNone");
      return;
    }
    // A press that only picked a piece (and brought it on top) is not a step to undo.
    if (d && sceneRef.current !== d.before && (d.kind !== "move" || d.moved)) {
      const before = d.before;
      setHistory((h) => [...h.slice(-(UNDO_DEPTH - 1)), before]);
    }
  };

  // --- the buttons -------------------------------------------------------------------

  const selectedPiece = selected
    ? (scene.pieces.find((p) => p.id === selected) ?? null)
    : null;

  const undo = () => {
    if (history.length === 0) return;
    commit(history[history.length - 1]);
    setHistory(history.slice(0, -1));
    setSaid(null);
  };

  const selectedTape = selected
    ? (tapesOf(scene).find((x) => x.id === selected) ?? null)
    : null;

  /** Loose again: the glue lets go, and the tape that held it comes off with it. */
  const peel = () => {
    const s = sceneRef.current;
    if (!selectedPiece || !stuck(s, selectedPiece)) return;
    const id = selectedPiece.id;
    step({
      ...s,
      // Pulled off, it is in the hand again: above everything still lying there.
      pieces: onTop(update(s.pieces, id, { glued: false }), id),
      tapes: tapesOf(s).filter((x) => !x.holds.includes(id)),
    });
    setSaid("peeled");
  };

  const discard = () => {
    const s = sceneRef.current;
    if (selectedTape) {
      step({ ...s, tapes: tapesOf(s).filter((x) => x.id !== selectedTape.id) });
    } else if (selectedPiece) {
      const id = selectedPiece.id;
      step({
        ...s,
        pieces: s.pieces.filter((p) => p.id !== id),
        // The tape that held it stays where it is, holding the rest.
        tapes: tapesOf(s).map((x) => (x.holds.includes(id) ? { ...x, holds: x.holds.filter((h) => h !== id) } : x)),
      });
    } else {
      return;
    }
    setSelected(null);
    setSaid(null);
  };

  const copy = async (grey: boolean) => {
    const piece = selectedPiece;
    setCopier(false);
    if (!piece) return;
    let source = piece.source;
    const original = photoMap.current.get(source);
    if (grey && original && !original.id.startsWith("g")) {
      const known = greyOf.current.get(source);
      if (known) {
        source = known;
      } else {
        setBusy("copying");
        try {
          const g = await greyCopy(newId("g"), original);
          if (gone.current) return;
          photoMap.current.set(g.id, g);
          greyOf.current.set(source, g.id);
          void savePhoto(sheet, g);
          source = g.id;
        } catch {
          setFailed(true);
          return;
        } finally {
          if (!gone.current) setBusy(null);
        }
      }
    }
    const id = newId("p");
    // Out of the machine a bit to the side, loose, and never quite straight.
    const copied: Piece = {
      ...piece,
      id,
      source,
      ...onKarton({ x: piece.x + 40, y: piece.y + 26 }, aspect),
      angle: piece.angle + between(-3, 3),
      glued: false,
    };
    step({ ...sceneRef.current, pieces: [...sceneRef.current.pieces, copied] });
    setSelected(id);
    arrive(id);
    setSaid("copied");
  };

  const setKarton = (key: KartonKey) => {
    if (key !== sceneRef.current.karton)
      step({ ...sceneRef.current, karton: key });
  };
  /** The first sheet off the shelf: where the karton starts, so not a step to undo. */
  const choose = (key: KartonKey) => {
    chosenRef.current = true;
    setChosen(true);
    // The shelf's word (a cover that would not come) is not the table's.
    setSaid(null);
    const next = { ...sceneRef.current, karton: key };
    commit(next);
    // Written at once: the choice should hold even if the room is closed the next moment.
    void saveScene(sheet, draftOf(next));
  };

  const pickTool = (next: Tool) => {
    setTool(next);
    toMat(null);
    setCopier(false);
    setSaid(null);
  };

  // --- keyboard --------------------------------------------------------------------

  const onBoardKey = (e: React.KeyboardEvent<SVGSVGElement>) => {
    if (!keyboard) setKeyboard(true);
    const pieces = sceneRef.current.pieces;
    if (e.key === ".") {
      e.preventDefault();
      if (pieces.length === 0) return;
      const i = pieces.findIndex((p) => p.id === selected);
      setSelected(pieces[(i + 1) % pieces.length].id);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      return undo();
    }
    // Ctrl+R, Ctrl+plus and the rest are the browser's.
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (selectedTape && (e.key === "Delete" || e.key === "Backspace")) {
      e.preventDefault();
      return discard();
    }
    const piece = selectedPiece;
    if (!piece) return;
    const by = e.shiftKey ? 40 : 10;
    const nudge: Record<string, Partial<Piece>> = {
      ArrowLeft: onKarton({ x: piece.x - by, y: piece.y }, aspect),
      ArrowRight: onKarton({ x: piece.x + by, y: piece.y }, aspect),
      ArrowUp: onKarton({ x: piece.x, y: piece.y - by }, aspect),
      ArrowDown: onKarton({ x: piece.x, y: piece.y + by }, aspect),
      "+": { scale: clampScale(piece, piece.scale * 1.06) },
      "=": { scale: clampScale(piece, piece.scale * 1.06) },
      "-": { scale: clampScale(piece, piece.scale / 1.06) },
      r: { angle: piece.angle + 5 },
      R: { angle: piece.angle - 5 },
    };
    const change = nudge[e.key];
    if (change) {
      e.preventDefault();
      if (stuck(sceneRef.current, piece)) {
        setSaid("stuck");
        return shake(piece.id);
      }
      return step({
        ...sceneRef.current,
        pieces: update(pieces, piece.id, change),
      });
    }
    const key = e.key.toLowerCase();
    if (key === "l") {
      e.preventDefault();
      if (stuck(sceneRef.current, piece)) return setSaid("alreadyGlued");
      const before = sceneRef.current;
      glue(piece);
      setHistory((h) => [...h.slice(-(UNDO_DEPTH - 1)), before]);
    } else if (key === "p") {
      e.preventDefault();
      peel();
    } else if (key === "k") {
      e.preventDefault();
      void copy(false);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      discard();
    }
  };

  // --- done ----------------------------------------------------------------------------

  /** How many pieces lie loose, when "Brug som forsidebillede" was pressed with some. */
  const [loose, setLoose] = useState(0);
  const finish = async () => {
    // A loose piece would fall off the cover: it is glued first.
    const n = sceneRef.current.pieces.filter((p) => !stuck(sceneRef.current, p)).length;
    if (n > 0) return setLoose(n);
    setBusy("making");
    setFailed(false);
    try {
      const file = await renderCover(
        sceneRef.current,
        aspect,
        photoMap.current,
      );
      if (gone.current) return;
      onClose();
      onUse(file);
    } catch {
      setFailed(true);
      setBusy(null);
    }
  };

  // --- drawing ---------------------------------------------------------------------------

  const karton = kartonOf(scene.karton);
  const mark = isDark(karton) ? "#FFFFFF" : "#1F2937";
  // photoMap also holds the grey copies, which are not state; each write to it
  // is followed by a state change, so a render never reads it stale.
  // eslint-disable-next-line react-hooks/refs -- see above
  const matPhoto = cutting ? photoMap.current.get(cutting) : undefined;
  const status: Status =
    said ??
    (matPhoto
      ? "cut"
      : tool === "glue"
        ? "glueTool"
        : tool === "tape"
          ? "tapeTool"
          : scene.pieces.length > 0
          ? "placed"
          : photos.length > 0
            ? "pick"
            : "empty");
  const shownPhotos = photos.filter(
    (p) => !p.id.startsWith("g") && !away.includes(p.id),
  );

  if (!chosen) {
    return (
      <>
        <DialogBody>
          {/* Nothing until the draft is read: a karton begun last time skips the shelf. */}
          <div className="flex min-h-[16rem] flex-col gap-4">
            {ready && (
              <>
                <div className="text-center">
                  <h3 className="text-base font-semibold text-foreground">
                    {t.chooseTitle}
                  </h3>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {t.chooseHelp}
                  </p>
                </div>
                <div
                  role="group"
                  aria-label={t.karton}
                  className="grid grid-cols-3 gap-3 sm:grid-cols-6"
                >
                  {KARTONS.map((k) => (
                    <button
                      key={k.key}
                      type="button"
                      onClick={() => choose(k.key)}
                      className="group flex flex-col items-center gap-1.5 rounded-md p-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                    >
                      <span
                        className="block w-full rounded-[3px] shadow-sm transition-transform group-hover:-translate-y-1 group-hover:-rotate-2 group-active:translate-y-0"
                        style={{
                          aspectRatio: "4 / 3",
                          background:
                            k.colours.length === 2
                              ? `linear-gradient(135deg, ${k.colours[0]}, ${k.colours[1]})`
                              : k.colours[0],
                          boxShadow:
                            "inset 0 0 0 1px rgba(0,0,0,0.08), 0 2px 4px rgba(60,40,20,0.18)",
                        }}
                      />
                      <span className="text-xs text-muted-foreground">
                        {t.kartonName(k.key)}
                      </span>
                    </button>
                  ))}
                </div>
                {/* Not when the room opened with a photo, nor over one already laid here: that one is the start. */}
                {cover && !photo && scene.pieces.length === 0 && (
                  <div className="flex flex-col items-center gap-2">
                    <p className="text-xs text-subtle-foreground">{t.or}</p>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy !== null}
                      // A cover only held by the page (an event not yet saved) is a blob
                      // URL; a saved one comes through this origin, as a canvas can read it.
                      onClick={() =>
                        void addPhoto(
                          cover.startsWith("blob:") ? cover : fetchFile(cover, "cover"),
                          "fill",
                        )
                      }
                    >
                      {t.fromCover}
                    </Button>
                    <p
                      role="status"
                      className="min-h-[1.25rem] text-sm text-muted-foreground"
                    >
                      {said === "loading" || said === "coverFailed" ? t[said] : ""}
                    </p>
                  </div>
                )}
              </>
            )}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onLeave}>
            {t.cancel}
          </Button>
        </DialogFooter>
      </>
    );
  }

  const guide = [
    { key: "hand", icon: <HandIcon />, name: t.hand, help: t.handHelp },
    {
      key: "scissors",
      icon: <ScissorsIcon />,
      name: t.scissors,
      help: t.scissorsHelp,
    },
    { key: "glue", icon: <GlueIcon />, name: t.glue, help: t.glueHelp },
    { key: "tape", icon: <TapeIcon />, name: t.tape, help: t.tapeHelp },
    { key: "copier", icon: <CopierIcon />, name: t.copier, help: t.copierHelp },
  ];

  return (
    <>
      <DialogBody>
        <div className="flex flex-col gap-3">
          {/* The karton shelf. */}
          <div
            role="group"
            aria-label={t.karton}
            className={matPhoto ? "hidden" : "flex flex-wrap gap-1.5"}
          >
            {KARTONS.map((k) => (
              <button
                key={k.key}
                type="button"
                aria-pressed={k.key === scene.karton}
                aria-label={t.kartonName(k.key)}
                title={t.kartonName(k.key)}
                onClick={() => setKarton(k.key)}
                className={`h-7 w-9 rounded-[3px] shadow-sm transition-transform focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                  k.key === scene.karton
                    ? "-translate-y-1 ring-2 ring-foreground ring-offset-2 ring-offset-surface"
                    : "hover:-translate-y-0.5"
                }`}
                style={{
                  background:
                    k.colours.length === 2
                      ? `linear-gradient(135deg, ${k.colours[0]}, ${k.colours[1]})`
                      : k.colours[0],
                  boxShadow: "inset 0 0 0 1px rgba(0,0,0,0.08)",
                }}
              />
            ))}
          </div>

          {matPhoto ? (
            <div className="flex flex-col gap-2">
              <div className="text-center">
                <h3 className="text-base font-semibold text-foreground">
                  {t.matTitle}
                </h3>
                <p className="mt-1 text-sm text-muted-foreground">
                  {t.matHelp}
                </p>
              </div>
              <div
                className="rounded-xl p-3"
                style={{
                  // The green cutting mat with its centimetre grid.
                  backgroundColor: "#3F7A5C",
                  backgroundImage:
                    "linear-gradient(rgba(255,255,255,0.14) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.14) 1px, transparent 1px)",
                  backgroundSize: "24px 24px",
                }}
              >
                <svg
                  ref={matRef}
                  viewBox={`0 0 ${matPhoto.w} ${matPhoto.h}`}
                  role="img"
                  aria-label={t.mat}
                  className="krea-saks mx-auto block max-h-[52dvh] max-w-full touch-none select-none"
                  style={{
                    aspectRatio: `${matPhoto.w} / ${matPhoto.h}`,
                    width: "100%",
                  }}
                  onPointerDown={onMatDown}
                  onPointerMove={onMatMove}
                  onPointerUp={onMatUp}
                  onPointerCancel={onMatUp}
                  onLostPointerCapture={onMatUp}
                >
                  <image
                    href={matPhoto.url}
                    width={matPhoto.w}
                    height={matPhoto.h}
                    preserveAspectRatio="none"
                  />
                  {stroke && stroke.length > 1 && (
                    <g
                      pointerEvents="none"
                      fill="none"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path
                        d={stroke
                          .map((p, i) => `${i ? "L" : "M"}${p.x} ${p.y}`)
                          .join(" ")}
                        stroke="#1F2937"
                        strokeWidth={4 * matUpp}
                        strokeOpacity="0.5"
                      />
                      <path
                        d={stroke
                          .map((p, i) => `${i ? "L" : "M"}${p.x} ${p.y}`)
                          .join(" ")}
                        stroke="#FFFFFF"
                        strokeWidth={2 * matUpp}
                        strokeDasharray={`${7 * matUpp} ${5 * matUpp}`}
                      />
                      <Scissors
                        at={stroke[stroke.length - 1]}
                        size={30 * matUpp}
                      />
                    </g>
                  )}
                </svg>
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    lay(matPhoto.id, wholePhoto(matPhoto.w, matPhoto.h), true)
                  }
                >
                  {t.whole}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => toMat(null)}
                >
                  {t.back}
                </Button>
              </div>
            </div>
          ) : (
            <div className="rounded-xl" style={{ background: TABLE }}>
              <svg
                ref={boardRef}
                viewBox={`${-MARGIN} ${-MARGIN} ${KARTON_W + 2 * MARGIN} ${H + 2 * MARGIN}`}
                role="application"
                aria-label={t.board}
                aria-describedby={`${uid}-help`}
                tabIndex={0}
                className={`block w-full touch-none select-none rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  tool === "glue" ? "krea-limstift" : tool === "tape" ? "cursor-crosshair" : ""
                }`}
                onPointerDown={onBoardDown}
                onPointerMove={onBoardMove}
                onPointerUp={onBoardUp}
                onPointerCancel={onBoardUp}
                onKeyDown={onBoardKey}
                onFocus={(e) =>
                  setKeyboard(e.currentTarget.matches(":focus-visible"))
                }
                onBlur={() => setKeyboard(false)}
              >
                <defs>
                  {(["loose", "lifted", "glued"] as const).map((k) => (
                    <filter
                      key={k}
                      id={`${uid}${k}`}
                      x="-30%"
                      y="-30%"
                      width="160%"
                      height="170%"
                    >
                      <feDropShadow
                        dx="0"
                        dy={SHADOW[k].dy}
                        stdDeviation={SHADOW[k].blur / 2}
                        floodColor="rgb(40,30,20)"
                        floodOpacity={SHADOW[k].alpha}
                      />
                    </filter>
                  ))}
                  <filter
                    id={`${uid}sheet`}
                    x="-5%"
                    y="-5%"
                    width="110%"
                    height="115%"
                  >
                    <feDropShadow
                      dx="0"
                      dy="3"
                      stdDeviation="3"
                      floodColor="rgb(60,40,20)"
                      floodOpacity="0.25"
                    />
                  </filter>
                  {karton.colours.length === 2 && (
                    <linearGradient
                      id={`${uid}karton`}
                      gradientUnits="userSpaceOnUse"
                      x1="0"
                      y1="0"
                      x2={KARTON_W}
                      y2={H}
                    >
                      <stop offset="0" stopColor={karton.colours[0]} />
                      <stop offset="1" stopColor={karton.colours[1]} />
                    </linearGradient>
                  )}
                  <pattern
                    id={`${uid}grain`}
                    patternUnits="userSpaceOnUse"
                    width="96"
                    height="96"
                  >
                    <image href={grainTile()} width="96" height="96" />
                  </pattern>
                  {scene.pieces.map((p) => (
                    <clipPath key={p.id} id={`${uid}c${p.id}`}>
                      <path d={pathOf(p.shape)} />
                    </clipPath>
                  ))}
                </defs>

                {/* The sheet of karton on the table. */}
                <g filter={`url(#${uid}sheet)`}>
                  <rect
                    width={KARTON_W}
                    height={H}
                    fill={
                      karton.colours.length === 2
                        ? `url(#${uid}karton)`
                        : karton.colours[0]
                    }
                  />
                </g>
                <rect
                  width={KARTON_W}
                  height={H}
                  fill={`url(#${uid}grain)`}
                  pointerEvents="none"
                />

                {/* eslint-disable-next-line react-hooks/refs -- reads photoMap; see matPhoto above */}
                {stack(scene).map((layer) => {
                  if (layer.tape) {
                    return (
                      <path
                        key={layer.tape.id}
                        d={pathOf(tapePath(layer.tape))}
                        fill={TAPE}
                        fillOpacity={TAPE_ALPHA}
                        filter={`url(#${uid}glued)`}
                        pointerEvents="none"
                      />
                    );
                  }
                  const p = layer.piece;
                  const ph = photoMap.current.get(p.source);
                  if (!ph) return null;
                  const shadow = stuck(scene, p)
                    ? "glued"
                    : lifted === p.id
                      ? "lifted"
                      : "loose";
                  return (
                    <g key={p.id} filter={`url(#${uid}${shadow})`}>
                      <g className={fresh === p.id ? "krea-arrive" : undefined}>
                        <g
                          key={wiggle?.id === p.id ? wiggle.n : 0}
                          className={
                            wiggle?.id === p.id ? "krea-wiggle" : undefined
                          }
                        >
                          <g transform={transformOf(p)}>
                            <path
                              d={pathOf(p.shape)}
                              fill={PAPER}
                              stroke={PAPER}
                              strokeWidth={(2 * EDGE) / p.scale}
                              strokeLinejoin="round"
                            />
                            <image
                              href={ph.url}
                              width={ph.w}
                              height={ph.h}
                              preserveAspectRatio="none"
                              clipPath={`url(#${uid}c${p.id})`}
                            />
                            {wet[p.id] && p.glued && (
                              <path
                                key={wet[p.id]}
                                d={pathOf(p.shape)}
                                fill={GLUE}
                                className="krea-dry"
                              />
                            )}
                          </g>
                        </g>
                      </g>
                    </g>
                  );
                })}

                {/* The strip being pulled out, over everything and a little fainter. */}
                <g filter={`url(#${uid}glued)`} pointerEvents="none">
                  {taping && (
                    <path d={pathOf(tapePath(taping))} fill={TAPE} fillOpacity={TAPE_ALPHA * 0.75} />
                  )}
                </g>

                {/* What hangs over the edge is cut off: the table shows through it. */}
                <path
                  d={`M${-MARGIN} ${-MARGIN} H${KARTON_W + MARGIN} V${H + MARGIN} H${-MARGIN} Z M0 0 V${H} H${KARTON_W} V0 Z`}
                  fill={TABLE}
                  fillOpacity="0.72"
                  fillRule="evenodd"
                  pointerEvents="none"
                />

                {selectedPiece && (
                  <Selection
                    piece={selectedPiece}
                    height={H}
                    upp={upp}
                    colour={mark}
                    handle={tool === "hand" && !stuck(scene, selectedPiece)}
                    onTurn={startTurn}
                  />
                )}
                {selectedTape && (
                  <path
                    d={pathOf(tapePath(selectedTape))}
                    fill="none"
                    stroke={mark}
                    strokeOpacity="0.85"
                    strokeWidth={1.5}
                    strokeDasharray="6 5"
                    vectorEffect="non-scaling-stroke"
                    pointerEvents="none"
                  />
                )}
              </svg>
            </div>
          )}

          <p id={`${uid}-help`} className="sr-only">
            {t.boardHelp}
          </p>
          <p aria-live="polite" className="sr-only">
            {keyboard && selectedPiece
              ? t.piece(
                  scene.pieces.indexOf(selectedPiece) + 1,
                  stuck(scene, selectedPiece),
                )
              : ""}
          </p>
          <p
            role="status"
            className={`text-center text-sm text-muted-foreground ${matPhoto ? "" : "min-h-[2.5rem]"}`}
          >
            {/* On the mat the how-to stands above it: only what went wrong is said here. */}
            {matPhoto ? (said ? t[said] : "") : t[status]}
          </p>

          {/* The table: where the photos to cut from are put, and wait for the saks. */}
          <div
            role="group"
            aria-label={t.photos}
            onDragEnter={(e) => {
              if (!carriesFiles(e)) return;
              e.preventDefault();
              overDepth.current += 1;
              setOver(true);
            }}
            onDragOver={(e) => {
              if (carriesFiles(e)) e.preventDefault();
            }}
            onDragLeave={() => {
              overDepth.current = Math.max(0, overDepth.current - 1);
              if (overDepth.current === 0) setOver(false);
            }}
            onDrop={(e) => {
              if (!carriesFiles(e)) return;
              e.preventDefault();
              overDepth.current = 0;
              setOver(false);
              void addFiles(Array.from(e.dataTransfer.files));
            }}
            className={`flex flex-col items-center gap-2 rounded-xl border-2 border-dashed px-3 text-center transition-colors ${
              shownPhotos.length > 0 ? "py-3" : "py-6"
            } ${over ? "border-primary bg-primary/5" : "border-border bg-muted/40"}`}
          >
            <p className="text-sm font-medium text-foreground">
              {t.dropPhotos}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
              {shownPhotos.map((p, i) => (
                <div key={p.id} className="relative shrink-0">
                  <button
                    type="button"
                    aria-label={t.cutIn(i + 1)}
                    aria-pressed={cutting === p.id}
                    onClick={() => {
                      setSelected(null);
                      setCopier(false);
                      toMat(p.id);
                      setSaid(null);
                    }}
                    className={`block h-14 w-[4.5rem] overflow-hidden rounded-[3px] bg-white p-0.5 shadow-sm transition-transform focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                      cutting === p.id
                        ? "-rotate-2 ring-2 ring-foreground"
                        : "hover:-rotate-1"
                    }`}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element -- a blob URL of a photo on the table */}
                    <img
                      src={p.url}
                      alt=""
                      draggable={false}
                      className="h-full w-full object-cover"
                    />
                  </button>
                  {/* Small to look at, a fingertip to hit (the ring around it is part of the button). */}
                  <button
                    type="button"
                    aria-label={t.removePhoto(i + 1)}
                    onClick={() => takeAway(p.id)}
                    className="absolute -right-2 -top-2 flex h-5 w-5 items-center justify-center rounded-full border border-border bg-surface text-foreground shadow-sm before:absolute before:-inset-2 before:content-[''] hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  >
                    <svg aria-hidden width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                      <path d="M2 2l6 6M8 2l-6 6" />
                    </svg>
                  </button>
                </div>
              ))}
              <Button
                variant="outline"
                size="sm"
                onClick={() => fileRef.current?.click()}
                disabled={busy === "loading"}
              >
                {t.addPhoto}
              </Button>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={onFile}
              />
            </div>
            {shownPhotos.length > 0 && (
              <p className="text-xs text-muted-foreground">{t.photosHelp}</p>
            )}
          </div>

          {/* The tools: put away while the saks is out. */}
          {!matPhoto && (
            <>
              <div
                role="group"
                aria-label={t.tools}
                className="flex flex-wrap items-center justify-center gap-2"
              >
                <Button
                  variant={
                    tool === "hand" && !matPhoto ? "secondary" : "outline"
                  }
                  size="sm"
                  aria-pressed={tool === "hand" && !matPhoto}
                  onClick={() => pickTool("hand")}
                >
                  <HandIcon />
                  {t.hand}
                </Button>
                <Button
                  variant={matPhoto ? "secondary" : "outline"}
                  size="sm"
                  aria-pressed={!!matPhoto}
                  onClick={openSaks}
                  disabled={busy === "loading"}
                >
                  <ScissorsIcon />
                  {t.scissors}
                </Button>
                <Button
                  variant={
                    tool === "glue" && !matPhoto ? "secondary" : "outline"
                  }
                  size="sm"
                  aria-pressed={tool === "glue" && !matPhoto}
                  onClick={() => pickTool("glue")}
                >
                  <GlueIcon />
                  {t.glue}
                </Button>
                <Button
                  variant={
                    tool === "tape" && !matPhoto ? "secondary" : "outline"
                  }
                  size="sm"
                  aria-pressed={tool === "tape" && !matPhoto}
                  onClick={() => pickTool("tape")}
                >
                  <TapeIcon />
                  {t.tape}
                </Button>
                <span className="inline-flex items-center gap-1">
                  <Button
                    variant="outline"
                    size="sm"
                    aria-expanded={copier}
                    disabled={!selectedPiece || busy === "copying"}
                    onClick={() => setCopier(!copier)}
                  >
                    <CopierIcon />
                    {t.copier}
                  </Button>
                  {copier && selectedPiece && (
                    <span className="inline-flex gap-1 animate-fade-in">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void copy(false)}
                      >
                        {t.copyColour}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void copy(true)}
                      >
                        {t.copyGrey}
                      </Button>
                    </span>
                  )}
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {selectedPiece && stuck(scene, selectedPiece) && (
                  <Button variant="ghost" size="sm" onClick={peel}>
                    {t.peel}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={discard}
                  disabled={!selectedPiece && !selectedTape}
                >
                  {t.discard}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={undo}
                  disabled={history.length === 0}
                >
                  {t.undo}
                </Button>
              </div>
              <div className="rounded-lg bg-muted/50 px-3 py-2.5">
                <h3 className="text-xs font-semibold text-foreground">
                  {t.guide}
                </h3>
                <ul className="mt-1.5 grid gap-x-4 gap-y-1.5 sm:grid-cols-2">
                  {guide.map((g) => (
                    <li
                      key={g.key}
                      className="flex gap-2 text-xs text-muted-foreground"
                    >
                      <span className="mt-0.5 shrink-0 text-foreground">
                        {g.icon}
                      </span>
                      <span>
                        <span className="font-medium text-foreground">
                          {g.name}:
                        </span>{" "}
                        {g.help}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </>
          )}

          {failed && (
            <p className="text-center text-sm text-destructive">{t.failed}</p>
          )}
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" onClick={onLeave}>
          {t.cancel}
        </Button>
        <Button onClick={finish} disabled={busy !== null}>
          {busy === "making" ? t.making : t.use}
        </Button>
      </DialogFooter>
      <ConfirmDialog
        open={loose > 0}
        title={t.looseTitle}
        description={t.looseHelp(loose)}
        confirmLabel={t.glueAll}
        cancelLabel={t.glueSelf}
        variant="primary"
        onConfirm={() => {
          setLoose(0);
          glueAll();
        }}
        onCancel={() => setLoose(0)}
      />
    </>
  );
}

/**
 * The chosen piece: a dashed line round it and, while it is loose, the dot
 * at its corner that turns and sizes it. Both stay one size on screen.
 */
function Selection({
  piece,
  height,
  upp,
  colour,
  handle,
  onTurn,
}: {
  piece: Piece;
  /** The karton's height in units. */
  height: number;
  upp: number;
  colour: string;
  handle: boolean;
  onTurn: (e: React.PointerEvent, piece: Piece) => void;
}) {
  const b = bbox(piece.shape);
  const corner = toKarton(piece, { x: b.maxX, y: b.maxY });
  // Pushed out past the paper rim, away from the middle.
  const away = Math.hypot(corner.x - piece.x, corner.y - piece.y) || 1;
  const push = EDGE + 6 * upp;
  // And kept on the table: a big piece's corner is off the edge, where the dot could not be reached.
  const pad = 12 * upp;
  const at = {
    x: Math.min(
      KARTON_W + MARGIN - pad,
      Math.max(-MARGIN + pad, corner.x + ((corner.x - piece.x) / away) * push),
    ),
    y: Math.min(
      height + MARGIN - pad,
      Math.max(-MARGIN + pad, corner.y + ((corner.y - piece.y) / away) * push),
    ),
  };
  return (
    <g>
      <g transform={transformOf(piece)} pointerEvents="none">
        <path
          d={pathOf(piece.shape)}
          fill="none"
          stroke={colour}
          strokeOpacity="0.85"
          strokeWidth={1.5}
          strokeDasharray="6 5"
          vectorEffect="non-scaling-stroke"
        />
      </g>
      {handle && (
        <g
          onPointerDown={(e) => onTurn(e, piece)}
          className="cursor-nwse-resize"
        >
          <circle cx={at.x} cy={at.y} r={22 * upp} fill="transparent" />
          <circle
            cx={at.x}
            cy={at.y}
            r={9 * upp}
            fill="#FFFFFF"
            stroke="#1F2937"
            strokeWidth={1.5 * upp}
          />
          <circle cx={at.x} cy={at.y} r={3 * upp} fill="#1F2937" />
        </g>
      )}
    </g>
  );
}

/** The scissors at the end of the cut, open, the point between the blades on the line. */
function Scissors({ at, size }: { at: Pt; size: number }) {
  return (
    <g
      transform={`translate(${at.x} ${at.y}) scale(${size / 24}) translate(-22 -12)`}
      pointerEvents="none"
      strokeLinecap="round"
    >
      <path
        d="M12 12 L22 8.5 M12 12 L22 15.5"
        stroke="#B8C0CC"
        strokeWidth="2.6"
      />
      <path
        d="M12 12 L6.8 7.6 M12 12 L6.8 16.4"
        stroke="#1F2937"
        strokeWidth="2"
      />
      <circle
        cx="4.6"
        cy="6"
        r="3"
        fill="#E5484D"
        stroke="#1F2937"
        strokeWidth="1.5"
      />
      <circle
        cx="4.6"
        cy="18"
        r="3"
        fill="#E5484D"
        stroke="#1F2937"
        strokeWidth="1.5"
      />
      <circle cx="12" cy="12" r="1.1" fill="#1F2937" />
    </g>
  );
}

const iconProps = {
  width: 16,
  height: 16,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};

function HandIcon() {
  return (
    <svg {...iconProps}>
      <path d="M8 12V5.5a1.5 1.5 0 0 1 3 0V11m0-6.5V4a1.5 1.5 0 0 1 3 0v7m0-5.5a1.5 1.5 0 0 1 3 0V13c0 4.4-2.6 8-7 8-2.6 0-4.2-1.3-5.6-3.4L3 14.2a1.6 1.6 0 0 1 2.6-1.8L8 15" />
    </svg>
  );
}

function ScissorsIcon() {
  return (
    <svg {...iconProps}>
      <circle cx="6" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path d="M20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12" />
    </svg>
  );
}

function GlueIcon() {
  return (
    <svg {...iconProps}>
      <rect x="8" y="9" width="8" height="12" rx="1.5" />
      <path d="M9 9V6.5A1.5 1.5 0 0 1 10.5 5h3A1.5 1.5 0 0 1 15 6.5V9" />
      <path d="M10 2.5h4" />
    </svg>
  );
}

function TapeIcon() {
  return (
    <svg {...iconProps}>
      <circle cx="10" cy="11" r="7" />
      <circle cx="10" cy="11" r="2.5" />
      <path d="M10 18h11v-4h-4.5" />
    </svg>
  );
}

function CopierIcon() {
  return (
    <svg {...iconProps}>
      <rect x="3" y="8" width="18" height="9" rx="2" />
      <path d="M7 8V3h10v5M7 17v4h10v-4M17 12h1" />
    </svg>
  );
}
/** Forgets a karton once the cover made from it is saved. Same `draftKey` and `aspect` the dialog was given. */
export const clearKreaDraft = (draftKey: string, aspect: number) =>
  forgetSheet(kreaSheet(draftKey, aspect));
