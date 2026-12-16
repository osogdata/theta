"use client";

import { useEffect, useRef } from "react";
import { HIGH_CONTRAST_CLASS, MORE_CONTRAST_QUERY } from "@/lib/appearance";
import { BACKDROP_GROUPS, BACKDROP_VALUES, layoutLines } from "./backdropGroups";

/**
 * THE SIGN-IN SCREEN'S GREY HALF: a faint field of flickering characters that,
 * under the pointer, settle into the names of kinds of group
 * (`BACKDROP_GROUPS`) in bold and the brand violet, with what Theta stands
 * for (`BACKDROP_VALUES`) among them in havgrøn, and dissolve again
 * behind it. Without a pointer — a phone, or a mouse left still — the spot
 * wanders on its own. It fills its parent, which must be positioned
 * (`relative`) and `isolate`: the canvas sits under the parent's content.
 *
 * It stays out of the way of reading:
 *  - the field thins to a see-through veil around everything marked
 *    `data-backdrop-quiet` (the mark and "Theta"), where no name is spelled
 *    out; the card is opaque;
 *  - it is `aria-hidden` and takes no pointer events;
 *  - "reduce motion" gets one still frame, and high contrast gets nothing.
 */

const CELL_W = 11;
const CELL_H = 18;
const FONT_PX = 13;
const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';
/** The glyphs the field flickers through. Not text. */
const GLYPHS = "abcdefghijklmnopqrstuvwxyzæøå0123456789·:;+=-*/\\<>{}[]#%&?!"; // i18n-ignore: random glyphs
/** How far (px) the quiet around the brand reaches beyond it, sideways and up/down. */
const QUIET_X = 90;
const QUIET_Y = 45;
/** How much of the field still shows through the quiet, at its heart. */
const QUIET_FLOOR = 0.35;
/** The spot under the pointer: its radius (px) and how much is revealed before a name shows. */
const SPOT = 95;
const REVEAL = 0.45;
/** A revealed name's colour: violet-500 (globals.css). Solid — Theta has no brand gradients. */
const NAME_INK = "rgb(123,89,254)";
/** A revealed value's colour: havgroen-500 (globals.css). */
const VALUE_INK = "rgb(45,153,125)";

export function GroupNamesBackdrop({ className }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    // No matchMedia means no way to honour "reduce motion": draw nothing.
    if (!canvas || typeof window.matchMedia !== "function") return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const root = document.documentElement;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const moreContrast = window.matchMedia(MORE_CONTRAST_QUERY);

    let W = 0;
    let H = 0;
    let cols = 0;
    let rows = 0;
    let lines: string[] = [];
    /** 1 where a cell is part of a value, row by row. */
    let valueCell = new Uint8Array(0);
    let glyph = new Uint8Array(0);
    let revealed = new Float32Array(0);
    let ink = "#111827";
    let quiet: DOMRect | null = null;
    let raf = 0;
    let lastFrame = performance.now();
    let lastLook = -Infinity;
    let t = 0;
    const p = { x: 0, y: 0, tx: 0, ty: 0, moved: -Infinity };

    /** The box it fills: its parent's (the grey half on /login), not the window. */
    const area = canvas.parentElement ?? root;
    let origin = { left: 0, top: 0 };

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const box = area.getBoundingClientRect();
      origin = { left: box.left, top: box.top };
      W = Math.max(1, Math.round(box.width));
      H = Math.max(1, Math.round(box.height));
      canvas!.width = W * dpr;
      canvas!.height = H * dpr;
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
      cols = Math.ceil(W / CELL_W) + 1;
      rows = Math.ceil(H / CELL_H) + 1;
      const laid = layoutLines(BACKDROP_GROUPS, cols, rows, Math.random, BACKDROP_VALUES);
      lines = laid.map((l) => l.text);
      valueCell = new Uint8Array(cols * rows);
      laid.forEach((l, r) => {
        for (const [from, to] of l.values) valueCell.fill(1, r * cols + Math.min(from, cols), r * cols + Math.min(to, cols));
      });
      glyph = Uint8Array.from({ length: cols * rows }, () => Math.floor(Math.random() * GLYPHS.length));
      revealed = new Float32Array(cols * rows);
      p.x = p.tx = W / 2;
      p.y = p.ty = H / 2;
      look();
    }

    /** The ink colour and the brand's box: both can change under us (theme, dvh). */
    function look() {
      ink = getComputedStyle(root).getPropertyValue("--foreground").trim() || ink;
      const at = area.getBoundingClientRect();
      origin = { left: at.left, top: at.top };
      const parent = canvas!.parentElement;
      let box: DOMRect | null = null;
      for (const el of parent?.querySelectorAll("[data-backdrop-quiet]") ?? []) {
        const v = el.getBoundingClientRect();
        // A hidden one (the phone's pitch, on a computer) measures 0×0 at the
        // corner and would stretch the quiet up to it: no spot there.
        if (v.width === 0 || v.height === 0) continue;
        // In the canvas's own coordinates: it starts at its parent's corner.
        const r = new DOMRect(v.left - origin.left, v.top - origin.top, v.width, v.height);
        box = box
          ? new DOMRect(
              Math.min(box.left, r.left),
              Math.min(box.top, r.top),
              Math.max(box.right, r.right) - Math.min(box.left, r.left),
              Math.max(box.bottom, r.bottom) - Math.min(box.top, r.top),
            )
          : r;
      }
      quiet = box;
    }

    /** 1 where the field shows in full, down to QUIET_FLOOR over the brand. */
    function visibility(x: number, y: number) {
      let v = 1;
      if (quiet) {
        const dx = Math.max(0, Math.abs(x - (quiet.left + quiet.width / 2)) - quiet.width / 2) / QUIET_X;
        const dy = Math.max(0, Math.abs(y - (quiet.top + quiet.height / 2)) - quiet.height / 2) / QUIET_Y;
        v = QUIET_FLOOR + (1 - QUIET_FLOOR) * smooth(Math.hypot(dx, dy));
      }
      return v;
    }

    function draw(dt: number, still: boolean) {
      ctx!.clearRect(0, 0, W, H);
      const font = `${FONT_PX}px ${MONO}`;
      const bold = `700 ${FONT_PX}px ${MONO}`;
      let current = font;
      ctx!.font = font;
      ctx!.textBaseline = "top";
      const decay = Math.pow(0.35, dt);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const i = r * cols + c;
          const x = c * CELL_W;
          const y = r * CELL_H;
          const vis = visibility(x, y);
          if (vis < 0.01) continue;
          const near = still ? 0 : Math.exp(-((x - p.x) ** 2 + (y - p.y) ** 2) / (2 * SPOT * SPOT)) * vis;
          const rv = (revealed[i] = Math.max(revealed[i] * decay, near));
          if (!still && Math.random() < 0.015 + 0.3 * rv * (1 - rv)) glyph[i] = Math.floor(Math.random() * GLYPHS.length);
          const named = rv > REVEAL;
          const ch = named ? (lines[r][c] ?? " ") : GLYPHS[glyph[i]];
          if (ch === " ") continue;
          const ambient = clamp01((noise(c * 0.08, r * 0.12, t * 0.25) - 0.4) * 2.5);
          ctx!.globalAlpha = vis * (named ? 0.25 + 0.6 * rv : 0.03 + 0.09 * ambient + 0.3 * rv);
          ctx!.fillStyle = rv > 0.3 ? (valueCell[i] ? VALUE_INK : NAME_INK) : ink;
          const want = named ? bold : font;
          if (want !== current) ctx!.font = current = want;
          ctx!.fillText(ch, x, y);
        }
      }
      ctx!.globalAlpha = 1;
    }

    function frame(now: number) {
      const dt = Math.min(0.05, (now - lastFrame) / 1000);
      lastFrame = now;
      t += dt;
      if (now - lastLook > 500) {
        look();
        lastLook = now;
      }
      if (now - p.moved > 3000) {
        p.tx = W / 2 + Math.cos(t * 0.23) * W * 0.32;
        p.ty = H / 2 + Math.sin(t * 0.31) * H * 0.3;
      }
      const ease = Math.min(1, dt * 7);
      p.x += (p.tx - p.x) * ease;
      p.y += (p.ty - p.y) * ease;
      draw(dt, false);
      raf = requestAnimationFrame(frame);
    }

    function start() {
      cancelAnimationFrame(raf);
      const off = moreContrast.matches || root.classList.contains(HIGH_CONTRAST_CLASS);
      canvas!.hidden = off;
      if (off) return;
      resize();
      // Its half is not drawn (a step without the pitch): no loop until it is
      // again — the size observer below starts it then.
      if (W < 2 || H < 2) return;
      if (reduced.matches) draw(0, true);
      else raf = requestAnimationFrame((now) => {
        lastFrame = now;
        frame(now);
      });
    }

    const onMove = (e: PointerEvent) => {
      const x = e.clientX - origin.left;
      const y = e.clientY - origin.top;
      // Over the other half (the form), the spot wanders on its own again.
      if (x < 0 || y < 0 || x > W || y > H) return;
      p.tx = x;
      p.ty = y;
      p.moved = performance.now();
    };
    // The half changes size without the window doing so (the form's step, a font loading).
    const sized = typeof ResizeObserver === "function" ? new ResizeObserver(() => start()) : null;
    sized?.observe(area);
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("resize", start);
    reduced.addEventListener("change", start);
    moreContrast.addEventListener("change", start);
    start();
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", onMove);
      sized?.disconnect();
      window.removeEventListener("resize", start);
      reduced.removeEventListener("change", start);
      moreContrast.removeEventListener("change", start);
    };
  }, []);

  // eslint-disable-next-line jsx-a11y/no-aria-hidden-on-focusable -- a <canvas> without tabIndex is not focusable; jsx-a11y counts every canvas as interactive
  return <canvas ref={ref} aria-hidden className={`pointer-events-none absolute inset-0 -z-10 h-full w-full${className ? ` ${className}` : ""}`} />;
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
/** 0 at 0, easing up to 1 at 1. */
const smooth = (d: number) => {
  const s = clamp01(d);
  return s * s * (3 - 2 * s);
};

function hash(i: number, j: number, k: number) {
  let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(k, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth 3-D value noise in 0…1: the slow shimmer of the unrevealed field. */
function noise(x: number, y: number, z: number) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const zi = Math.floor(z);
  const fade = (f: number) => f * f * (3 - 2 * f);
  const u = fade(x - xi);
  const v = fade(y - yi);
  const w = fade(z - zi);
  const lerp = (a: number, b: number, s: number) => a + (b - a) * s;
  const plane = (k: number) =>
    lerp(lerp(hash(xi, yi, k), hash(xi + 1, yi, k), u), lerp(hash(xi, yi + 1, k), hash(xi + 1, yi + 1, k), u), v);
  return lerp(plane(zi), plane(zi + 1), w);
}
