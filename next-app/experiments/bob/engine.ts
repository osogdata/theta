/**
 * BOB'S BODY AND HIS LITTLE LIFE, on a canvas. No React in here: `Bob.tsx`
 * makes one `BobEngine` per mounted Bob and destroys it on unmount.
 *
 * He is drawn on a pixel grid (one grid pixel = `PX` CSS pixels) into a small
 * offscreen canvas, then scaled up without smoothing, so every squash, tilt
 * and roll stays chunky. Side view with gravity: his floor is the bottom of
 * the stage (the inside bottom edge of the group card), and he never leaves
 * the stage, not even when thrown.
 *
 * Nothing he does is stored or sent anywhere.
 */

export const PX = 3;
const G = 520;

type Gait = "hop" | "inch" | "tumble" | "shuffle";
type Eyes = "open" | "blink" | "closed" | "wide" | "squint" | "dizzy" | "happy" | "grumpy";
type Mouth = "none" | "smile" | "o" | "flat";
type State = "idle" | "stretch" | "sleep" | "walk" | "held" | "air" | "leaving";

export interface Face {
  w: number;
  h: number;
  facing?: number;
  lx?: number;
  ly?: number;
  eyes: Eyes;
  mouth: Mouth;
  blush: boolean;
}

/** Feta is feta: the same colours in both themes, with a dark outline that reads on either. */
const C = {
  outline: "#3D392F",
  eye: "#24211B",
  base: "#F8F5EA",
  hi: "#FFFFFF",
  shade: "#E2DAC3",
  pit: "#CFC5A6",
  blush: "#F2A49B",
  crumb: "#D6CCAC",
  star: "#E9B93A",
};

/** Crumbly: a chipped top edge, a nick in his side, a few pits. */
const BODY = {
  W: 20,
  H: 15,
  pits: [[0.12, 0.1, 1], [0.45, 0.04, 2], [0.85, 0.12, 1], [0.1, 0.92, 1], [0.55, 0.96, 2], [0.9, 0.8, 1]] as const,
  notches: [0.22, 0.66] as const,
};

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const rand = (a: number, b: number) => a + Math.random() * (b - a);

function px(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, c: string) {
  if (w <= 0 || h <= 0) return;
  g.fillStyle = c;
  g.fillRect(x, y, w, h);
}

/** His size at squash `s` (<1 squashed and wider, >1 stretched and narrower). */
export function dimsFor(s: number): { w: number; h: number } {
  const w = s < 1 ? BODY.W * (1 + (1 - s) * 0.9) : BODY.W * (1 - (s - 1) * 0.55);
  return { w: Math.round(w), h: Math.round(BODY.H * s) };
}

/** Draws Bob into a 48×48 sprite with his bottom centre at (24, 40). */
export function drawBob(g: CanvasRenderingContext2D, o: Face) {
  const cx = 24;
  const by = 40;
  const { w, h } = o;
  const L = cx - Math.floor(w / 2);
  const T = by - h;
  const R = L + w - 1;
  const B = by - 1;
  const E = C.eye;

  px(g, L, T, w, h, C.outline);
  px(g, L + 1, T + 1, w - 2, h - 2, C.base);
  for (const [x, y, ix, iy] of [
    [L, T, L + 1, T + 1],
    [R, T, R - 1, T + 1],
    [L, B, L + 1, B - 1],
    [R, B, R - 1, B - 1],
  ] as const) {
    g.clearRect(x, y, 1, 1);
    px(g, ix, iy, 1, 1, C.outline);
  }
  px(g, L + 2, T + 1, w - 5, 1, C.hi);
  px(g, L + 1, T + 2, 1, h - 5, C.hi);
  px(g, R - 1, T + 2, 1, h - 4, C.shade);
  px(g, L + 2, B - 1, w - 4, 1, C.shade);
  px(g, R - 2, B - 2, 1, 1, C.shade);
  for (const [fx, fy, ww] of BODY.pits) {
    px(g, L + 2 + Math.round(fx * (w - 5)), T + 2 + Math.round(fy * (h - 5)), ww, 1, C.pit);
  }
  for (const nx of BODY.notches) {
    const x = L + 2 + Math.round(nx * (w - 6));
    g.clearRect(x, T, 2, 1);
    px(g, x, T + 1, 2, 1, C.outline);
  }
  const ny = T + Math.round(h * 0.6);
  g.clearRect(R, ny, 1, 2);
  px(g, R - 1, ny, 1, 2, C.outline);

  // The face
  const ew = 2;
  const fcx = cx + Math.round((o.facing ?? 0) * w * 0.07 + (o.lx ?? 0) * 1.3);
  const fcy = T + Math.round(h * 0.48 + (o.ly ?? 0) * 1.1);
  const xl = fcx - 2 - ew;
  const xr = fcx + 2;
  const eye = (x: number, side: -1 | 1) => {
    switch (o.eyes) {
      case "blink":
      case "closed":
        px(g, x, fcy, ew, 1, E);
        break;
      case "wide":
        px(g, x, fcy - 3, ew, 4, E);
        px(g, x, fcy - 3, 1, 1, C.hi);
        break;
      case "squint": {
        const a = side < 0 ? x : x + ew - 1;
        const b = side < 0 ? a + 1 : a - 1;
        px(g, a, fcy - 2, 1, 1, E);
        px(g, b, fcy - 1, 1, 1, E);
        px(g, a, fcy, 1, 1, E);
        break;
      }
      case "dizzy": {
        const s = side < 0 ? x - 1 : x;
        px(g, s, fcy - 2, 1, 1, E);
        px(g, s + 2, fcy - 2, 1, 1, E);
        px(g, s + 1, fcy - 1, 1, 1, E);
        px(g, s, fcy, 1, 1, E);
        px(g, s + 2, fcy, 1, 1, E);
        break;
      }
      case "happy": {
        const s = side < 0 ? x - 1 : x;
        px(g, s, fcy - 1, 1, 1, E);
        px(g, s + 1, fcy - 2, 1, 1, E);
        px(g, s + 2, fcy - 1, 1, 1, E);
        break;
      }
      case "grumpy":
        px(g, x, fcy - 1, ew, 2, E);
        px(g, side < 0 ? x - 1 : x + ew, fcy - 4, 1, 1, E);
        px(g, x, fcy - 3, ew, 1, E);
        break;
      default:
        px(g, x, fcy - 2, ew, 3, E);
    }
  };
  eye(xl, -1);
  eye(xr, 1);
  if (o.blush) {
    px(g, xl - 1, fcy + 2, 2, 1, C.blush);
    px(g, xr + ew - 1, fcy + 2, 2, 1, C.blush);
  }
  const mx = fcx - 1;
  const my = fcy + 2;
  switch (o.mouth) {
    case "smile":
      px(g, mx - 1, my, 1, 1, E);
      px(g, mx, my + 1, 2, 1, E);
      px(g, mx + 2, my, 1, 1, E);
      break;
    case "o":
      px(g, mx, my, 2, 2, E);
      break;
    case "flat":
      px(g, mx, my + 1, 2, 1, E);
      break;
  }
}

type Particle = { type: "crumb" | "z"; x: number; y: number; vx: number; vy: number; life: number; age: number };

export interface BobOptions {
  /** The positioned element he lives in: the group card. */
  stage: HTMLElement;
  canvas: HTMLCanvasElement;
  /** The invisible button over him: the thing you poke, drag and focus. */
  handle: HTMLElement;
  reducedMotion: () => boolean;
  /** Right-click, long-press or the context-menu key, at a point inside the stage (CSS px). */
  onMenu: (at: { x: number; y: number }) => void;
  /** He has finished waving off after `leave()`. */
  onLeft?: () => void;
}

/** What a visitor clicks on the card: the controls Bob stops beside, never on. */
const CONTROLS = 'a[href], button, input, select, textarea, [role="button"], [tabindex]:not([tabindex="-1"])';

const pointer = { x: -1e5, y: -1e5, t: -1e9 };
let pointerUsers = 0;
const track = (e: PointerEvent) => {
  pointer.x = e.clientX;
  pointer.y = e.clientY;
  pointer.t = performance.now();
};

export class BobEngine {
  private o: BobOptions;
  private g: CanvasRenderingContext2D | null;
  private low = document.createElement("canvas");
  private lg: CanvasRenderingContext2D | null;
  private sprite = document.createElement("canvas");
  private sg: CanvasRenderingContext2D | null;
  private raf = 0;
  private last = 0;
  private visible = true;
  private io: IntersectionObserver | null = null;
  private ro: ResizeObserver | null = null;
  private rect: DOMRect;
  private rectAt = -1e9;
  private drawn = "";
  private keepOut: [number, number][] = [];
  private keepOutAt = -1e9;
  private ink = "#666";
  private inkAt = -1e9;
  private dpr = 1;
  private lowW = 1;
  private lowH = 1;
  private floorY = 0;
  private cleanups: (() => void)[] = [];

  private t = 0;
  private x = -1;
  private y = 0;
  private vx = 0;
  private vy = 0;
  private s = 1;
  private sv = 0;
  private sT = 1;
  private state: State = "idle";
  private next = rand(0.8, 2);
  private until = 0;
  private gait: Gait = "hop";
  private facing = Math.random() < 0.5 ? -1 : 1;
  private lx = 0;
  private ly = 0;
  private tlx = 0;
  private tly = 0;
  private lookUntil = 0;
  private blinkUntil = 0;
  private nextBlink = rand(1, 3);
  private faceOverride: Eyes | null = null;
  private faceUntil = 0;
  private pokes = 0;
  private pokeDecay = 0;
  private grumpyUntil = 0;
  private dizzyUntil = 0;
  private rot = 0;
  private spin = 0;
  private tp = -1;
  private gaitT = 0;
  private hopping = false;
  private target = 0;
  private bounces = 0;
  private parts: Particle[] = [];
  private zNext = 0;
  private crumbNext = 0;
  private fade = 1;
  private grab: { x: number; y: number; drag: boolean; lx: number; ly: number; lt: number; press: number } | null = null;
  private hx = 0;
  private hy = 0;
  private dvx = 0;
  private dvy = 0;

  constructor(o: BobOptions) {
    this.o = o;
    this.g = o.canvas.getContext("2d");
    this.lg = this.low.getContext("2d");
    this.sprite.width = this.sprite.height = 48;
    this.sg = this.sprite.getContext("2d");
    this.rect = o.stage.getBoundingClientRect();
    if (pointerUsers++ === 0) {
      addEventListener("pointermove", track, { passive: true });
      addEventListener("pointerdown", track, { passive: true });
    }
    this.resize();
    if (typeof ResizeObserver !== "undefined") {
      this.ro = new ResizeObserver(() => this.resize());
      this.ro.observe(o.stage);
    }
    if (typeof IntersectionObserver !== "undefined") {
      this.io = new IntersectionObserver(([entry]) => {
        this.visible = entry?.isIntersecting ?? true;
        if (this.visible) this.start();
      });
      this.io.observe(o.stage);
    }
    this.bindInput();
    this.start();
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.io?.disconnect();
    this.ro?.disconnect();
    for (const off of this.cleanups) off();
    if (--pointerUsers === 0) {
      removeEventListener("pointermove", track);
      removeEventListener("pointerdown", track);
    }
  }

  /** Off to bed: a yawn and a fade, then `onLeft`. */
  leave() {
    this.state = "leaving";
    this.until = this.t + 0.7;
    this.grab = null;
  }

  private get minX() {
    return BODY.W / 2 + 3;
  }
  private get maxX() {
    return this.lowW - BODY.W / 2 - 3;
  }

  /**
   * The x spans (grid px) where standing would put him on top of one of the
   * card's controls: Bliv medlem, the ⋯, a member's avatar. Measured at most
   * once a second; his own button and menu don't count.
   */
  private spans() {
    if (this.t - this.keepOutAt < 1) return this.keepOut;
    this.keepOutAt = this.t;
    const r = this.o.stage.getBoundingClientRect();
    const top = r.top + (this.floorY - BODY.H - 2) * PX;
    const pad = BODY.W / 2 + 2;
    this.keepOut = [];
    for (const el of this.o.stage.querySelectorAll<HTMLElement>(CONTROLS)) {
      if (el.closest("[data-bob]")) continue;
      const b = el.getBoundingClientRect();
      // Hidden or screen-reader-only (1px) controls are nothing to stand on.
      if (b.width < 4 || b.height < 4 || b.bottom < top) continue;
      this.keepOut.push([(b.left - r.left) / PX - pad, (b.right - r.left) / PX + pad]);
    }
    return this.keepOut;
  }

  /** The spot nearest `x` where he covers no control; `x` itself when it is free, or when nowhere is. */
  private freeNear(x: number) {
    x = clamp(x, this.minX, Math.max(this.minX, this.maxX));
    const spans = this.spans();
    const blocked = (v: number) => spans.some(([a, b]) => v > a && v < b);
    if (!blocked(x)) return x;
    // A little past the edge: a hop can stop a few grid pixels short of its target.
    const spots = spans.flatMap(([a, b]) => [a - 6, b + 6]).filter((v) => v >= this.minX && v <= this.maxX && !blocked(v));
    return spots.reduce((best, v) => (Math.abs(v - x) < Math.abs(best - x) ? v : best), spots[0] ?? x);
  }

  private start() {
    if (this.raf || !this.visible) return;
    this.last = performance.now();
    const frame = (now: number) => {
      this.raf = 0;
      if (!this.visible) return;
      const dt = Math.min(0.05, (now - this.last) / 1000);
      this.last = now;
      this.update(dt);
      this.render();
      this.raf = requestAnimationFrame(frame);
    };
    this.raf = requestAnimationFrame(frame);
  }

  private resize() {
    const { stage, canvas } = this.o;
    const cssW = stage.clientWidth;
    const cssH = stage.clientHeight;
    this.dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(cssW * this.dpr));
    canvas.height = Math.max(1, Math.round(cssH * this.dpr));
    this.lowW = Math.max(1, Math.ceil(cssW / PX));
    this.lowH = Math.max(1, Math.ceil(cssH / PX));
    this.low.width = this.lowW;
    this.low.height = this.lowH;
    this.floorY = this.lowH - 2;
    if (this.x < 0) {
      this.x = this.freeNear(rand(this.minX + 8, Math.max(this.minX + 8, this.maxX - 8)));
      this.y = this.floorY;
    }
    this.keepOutAt = -1e9;
    this.drawn = "";
    this.x = clamp(this.x, this.minX, Math.max(this.minX, this.maxX));
    if (this.state !== "air" && this.state !== "held") this.y = this.floorY;
  }

  private bindInput() {
    const h = this.o.handle;
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void) => {
      h.addEventListener(type, fn);
      this.cleanups.push(() => h.removeEventListener(type, fn));
    };
    let longPress: ReturnType<typeof setTimeout> | undefined;
    const clearLong = () => clearTimeout(longPress);
    this.cleanups.push(clearLong);

    on("pointerdown", (e) => {
      if (e.button > 0 || this.state === "leaving") return;
      e.preventDefault();
      try {
        h.setPointerCapture(e.pointerId);
      } catch {
        /* a synthetic event has nothing to capture */
      }
      const now = performance.now();
      this.grab = { x: e.clientX, y: e.clientY, drag: false, lx: e.clientX, ly: e.clientY, lt: now, press: now };
      this.dvx = 0;
      this.dvy = 0;
      if (e.pointerType !== "mouse") {
        clearLong();
        longPress = setTimeout(() => {
          if (this.grab && !this.grab.drag) {
            this.grab = null;
            this.menuAt(e.clientX, e.clientY);
          }
        }, 500);
      }
    });
    on("pointermove", (e) => {
      const gb = this.grab;
      if (!gb) return;
      const now = performance.now();
      if (!gb.drag && Math.hypot(e.clientX - gb.x, e.clientY - gb.y) > 6) {
        gb.drag = true;
        clearLong();
        this.pickUp();
      }
      if (gb.drag) {
        const r = this.rect;
        this.hx = (e.clientX - r.left) / PX;
        this.hy = (e.clientY - r.top) / PX;
        const dt = Math.max(8, now - gb.lt) / 1000;
        this.dvx = this.dvx * 0.55 + ((e.clientX - gb.lx) / PX / dt) * 0.45;
        this.dvy = this.dvy * 0.55 + ((e.clientY - gb.ly) / PX / dt) * 0.45;
        gb.lx = e.clientX;
        gb.ly = e.clientY;
        gb.lt = now;
      }
    });
    const end = (cancel: boolean) => {
      clearLong();
      const gb = this.grab;
      if (!gb) return;
      this.grab = null;
      if (gb.drag) {
        const stale = performance.now() - gb.lt > 90;
        this.release(stale ? 0 : this.dvx, stale ? 0 : this.dvy);
      } else if (!cancel) this.poke();
    };
    on("pointerup", () => end(false));
    on("pointercancel", () => end(true));
    on("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        this.poke();
      }
    });
    on("contextmenu", (e) => {
      e.preventDefault();
      clearLong();
      this.grab = null;
      // The context-menu key reports (0, 0): open it at Bob instead.
      if (e.clientX === 0 && e.clientY === 0) {
        const hb = h.getBoundingClientRect();
        this.menuAt(hb.left + hb.width / 2, hb.top);
      } else this.menuAt(e.clientX, e.clientY);
    });
  }

  private menuAt(clientX: number, clientY: number) {
    const r = this.o.stage.getBoundingClientRect();
    this.o.onMenu({ x: clientX - r.left, y: clientY - r.top });
  }

  private startWalk(tx: number) {
    tx = this.freeNear(tx);
    if (Math.abs(tx - this.x) < 6) return false;
    this.target = tx;
    this.facing = tx > this.x ? 1 : -1;
    this.state = "walk";
    this.gaitT = 0;
    this.tp = -1;
    this.rot = 0;
    // Mostly hopping; now and then another way of getting there.
    const r = Math.random();
    this.gait = r < 0.55 ? "hop" : r < 0.7 ? "inch" : r < 0.85 ? "shuffle" : "tumble";
    return true;
  }

  private toIdle(pause?: number) {
    this.state = "idle";
    this.hopping = false;
    this.tp = -1;
    this.rot = 0;
    this.next = this.t + (pause ?? rand(1.2, 3.5));
  }

  private pickAction() {
    const r = Math.random();
    if (r < 0.48) {
      let tx = rand(this.minX, this.maxX);
      if (Math.abs(tx - this.x) < 24) tx = this.x < this.lowW / 2 ? this.maxX - rand(0, 20) : this.minX + rand(0, 20);
      this.startWalk(tx);
    } else if (r < 0.6) {
      this.state = "stretch";
      this.until = this.t + 1.2;
    } else if (r < 0.72) {
      this.hop(0, -100);
      this.faceOverride = "happy";
      this.faceUntil = this.t + 0.9;
    } else if (r < 0.88) {
      this.lookUntil = 0;
      this.next = this.t + rand(1.5, 2.5);
    } else {
      this.state = "sleep";
      this.until = this.t + rand(8, 16);
      this.zNext = this.t + 0.6;
    }
  }

  private hop(vx: number, vy: number) {
    this.state = "air";
    this.vx = vx;
    this.vy = vy;
    this.bounces = 0;
    this.sv += 2;
  }

  /** A poke: a squish, and after a few quick ones, a grumpy cube that moves away. */
  poke() {
    if (this.state === "leaving") return;
    const rm = this.o.reducedMotion();
    this.pokes++;
    this.pokeDecay = 0;
    if (this.state === "sleep" || this.state === "stretch") {
      this.faceOverride = "wide";
      this.faceUntil = this.t + 0.8;
      this.sv -= 3;
      if (rm) this.toIdle(2);
      else {
        this.hopping = false;
        this.hop(0, -125);
      }
      return;
    }
    this.sv -= rm ? 2 : 5.5;
    this.faceOverride = "squint";
    this.faceUntil = this.t + 0.35;
    if (this.pokes >= 4) {
      this.pokes = 0;
      this.grumpyUntil = this.t + 2.8;
      const away = (pointer.x - this.rect.left) / PX > this.x ? -1 : 1;
      if (!rm && this.state !== "air") this.startWalk(this.x + away * rand(50, 80));
      else if (this.state === "idle") this.next = this.t + 3;
    } else if (this.state === "idle") {
      this.next = this.t + rand(1.5, 2.5);
    }
  }

  private pickUp() {
    this.state = "held";
    this.hopping = false;
    this.tp = -1;
    this.bounces = 0;
    this.faceOverride = null;
  }

  private release(vx: number, vy: number) {
    this.state = "air";
    this.vx = clamp(vx, -700, 700);
    this.vy = clamp(vy, -800, 800);
    this.spin = 0;
    this.bounces = 0;
    this.hopping = false;
  }

  private land() {
    const imp = this.vy;
    this.y = this.floorY;
    this.rot = 0;
    this.sv -= Math.min(9, 1.2 + imp * 0.016);
    if (imp > 200) {
      for (let i = 0; i < Math.min(7, imp / 60); i++) {
        this.spawn("crumb", this.x + rand(-BODY.W / 2, BODY.W / 2), this.y - 1, rand(-50, 50), rand(-120, -50), rand(2, 3.5));
      }
    }
    if (imp > 380) this.dizzyUntil = this.t + 1.8;
    if (imp > 230 && this.bounces < 2) {
      this.vy = -imp * 0.32;
      this.vx *= 0.6;
      this.bounces++;
      return;
    }
    this.vy = 0;
    this.vx = 0;
    this.bounces = 0;
    if (this.hopping && this.facing * (this.target - this.x) > 8 && this.x > this.minX && this.x < this.maxX) {
      this.state = "walk";
      this.gaitT = 0;
    } else {
      // Reduced motion: he never walks off on his own, so off a button he goes at once.
      if (this.o.reducedMotion()) this.x = this.freeNear(this.x);
      this.toIdle(this.t < this.dizzyUntil ? 2.4 : rand(1, 2.5));
    }
  }

  private spawn(type: Particle["type"], x: number, y: number, vx: number, vy: number, life: number) {
    if (this.parts.length < 40) this.parts.push({ type, x, y, vx, vy, life, age: 0 });
  }

  private update(dt: number) {
    const t = (this.t += dt);
    const rm = this.o.reducedMotion();
    // Where the card is on screen: for his eyes and for dragging, so measured
    // when the pointer has moved, and otherwise a few times a second.
    const now = performance.now();
    if (pointer.t > this.rectAt || now - this.rectAt > 250) {
      this.rect = this.o.stage.getBoundingClientRect();
      this.rectAt = now;
    }
    const r = this.rect;
    const pX = (pointer.x - r.left) / PX;
    const pY = (pointer.y - r.top) / PX;
    const recent = now - pointer.t < 4000;
    const near = recent && pX > -70 && pX < this.lowW + 70 && pY > -70 && pY < this.lowH + 70;

    this.pokeDecay += dt;
    if (this.pokes > 0 && this.pokeDecay > 1.4) {
      this.pokes--;
      this.pokeDecay = 0;
    }

    switch (this.state) {
      case "idle":
        this.sT = 1;
        if (near && Math.abs(pX - this.x) > 6) this.facing = pX > this.x ? 1 : -1;
        // Put down on top of a button, he gets off it before anything else.
        if (!rm && t > this.next && t > this.grumpyUntil && !this.startWalk(this.x)) this.pickAction();
        break;
      case "stretch": {
        const left = this.until - t;
        this.sT = left > 0.5 ? 1.24 : 1;
        if (left <= 0) this.toIdle();
        break;
      }
      case "sleep":
        this.sT = 1 - 0.05 * (0.5 + 0.5 * Math.sin(t * 2.2));
        if (t > this.zNext) {
          this.spawn("z", this.x + this.facing * 4 + 4, this.y - BODY.H - 3, 7, -9, 2.4);
          this.zNext = t + 1.2;
        }
        if (t > this.until) {
          this.state = "stretch";
          this.until = t + 1.2;
        }
        break;
      case "leaving":
        this.sT = 1.2;
        this.fade = clamp((this.until - t) / 0.7, 0, 1);
        if (t > this.until) {
          this.fade = 0;
          this.state = "idle";
          this.next = Infinity;
          this.o.onLeft?.();
        }
        break;
      case "walk":
        this.walk(dt);
        break;
      case "held": {
        const hTot = Math.round(BODY.H * this.s);
        this.x += (clamp(this.hx, this.minX, this.maxX) - this.x) * Math.min(1, dt * 30);
        const ty = clamp(this.hy + hTot * 0.75, hTot + 1, this.floorY);
        this.y += (ty - this.y) * Math.min(1, dt * 30);
        this.sT = 1.12 + clamp(this.dvy * 0.0004, -0.08, 0.14);
        this.rot += (clamp(-this.dvx * 0.0022, -0.6, 0.6) - this.rot) * Math.min(1, dt * 10);
        this.dvx *= Math.pow(0.05, dt);
        this.dvy *= Math.pow(0.05, dt);
        break;
      }
      case "air": {
        this.vy += G * dt;
        this.x += this.vx * dt;
        this.y += this.vy * dt;
        if (this.x < this.minX) {
          this.x = this.minX;
          this.vx = Math.abs(this.vx) * 0.55;
          this.sv -= 1.5;
        }
        if (this.x > this.maxX) {
          this.x = this.maxX;
          this.vx = -Math.abs(this.vx) * 0.55;
          this.sv -= 1.5;
        }
        if (this.y - BODY.H < 1 && this.vy < 0) {
          this.y = BODY.H + 1;
          this.vy = -this.vy * 0.4;
        }
        if (this.spin) this.rot += this.spin * dt;
        else this.rot *= Math.pow(0.002, dt);
        this.sT = this.vy < 0 ? 1.1 : 0.96;
        if (this.y >= this.floorY) this.land();
        break;
      }
    }

    // Squash and stretch: a spring towards `sT`. Reduced motion damps it flat.
    const k = rm ? 420 : 260;
    const c = rm ? 40 : 9;
    this.sv += (-k * (this.s - this.sT) - c * this.sv) * dt;
    this.s = clamp(this.s + this.sv * dt, 0.55, 1.5);

    // Where he looks: at you when you are near, else where he is going, else around.
    const cy = this.y - BODY.H * 0.6;
    if (this.state === "sleep") {
      this.tlx = 0;
      this.tly = 0.4;
    } else if (near) {
      this.tlx = clamp((pX - this.x) / 26, -1, 1);
      this.tly = clamp((pY - cy) / 26, -1, 1);
    } else if (this.state === "walk") {
      this.tlx = this.facing * 0.8;
      this.tly = 0;
    } else if (t > this.lookUntil) {
      this.tlx = rand(-1, 1);
      this.tly = rand(-0.6, 0.4);
      this.lookUntil = t + rand(1.2, 2.8);
    }
    this.lx += (this.tlx - this.lx) * Math.min(1, dt * 12);
    this.ly += (this.tly - this.ly) * Math.min(1, dt * 12);

    if (t > this.nextBlink) {
      this.blinkUntil = t + 0.12;
      this.nextBlink = t + rand(2, 5.5);
    }

    for (const p of this.parts) {
      p.age += dt;
      if (p.type === "z") {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        continue;
      }
      p.vy += G * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.y >= this.floorY) {
        p.y = this.floorY;
        p.vy *= -0.3;
        p.vx *= 0.5;
      }
    }
    this.parts = this.parts.filter((p) => p.age < p.life);
  }

  private walk(dt: number) {
    const t = this.t;
    const remaining = this.facing * (this.target - this.x);
    const arrived = () => {
      if (this.facing * (this.target - this.x) <= 0 || this.x <= this.minX || this.x >= this.maxX) {
        this.x = clamp(this.x, this.minX, this.maxX);
        this.toIdle();
        return true;
      }
      return false;
    };
    switch (this.gait) {
      case "hop":
        if (remaining < 6) {
          this.toIdle();
          break;
        }
        this.gaitT += dt;
        this.sT = this.gaitT > 0.16 ? 0.8 : 1;
        if (this.gaitT > 0.3) {
          this.gaitT = 0;
          this.hopping = true;
          this.hop(this.facing * rand(42, 52), -rand(100, 118));
        }
        break;
      case "inch": {
        this.gaitT += dt * 6.5;
        this.sT = 1 - 0.18 * (0.5 - 0.5 * Math.cos(this.gaitT));
        this.x += this.facing * Math.max(0, Math.sin(this.gaitT)) * 44 * dt;
        if (t > this.crumbNext) {
          this.spawn("crumb", this.x - (this.facing * BODY.W) / 2, this.y - 1, -this.facing * rand(5, 20), -rand(20, 50), 3);
          this.crumbNext = t + rand(1.5, 3.5);
        }
        arrived();
        break;
      }
      case "shuffle":
        this.gaitT += dt;
        this.sT = 1;
        this.x += this.facing * 20 * dt;
        arrived();
        break;
      case "tumble":
        if (this.tp < 0) {
          this.sT = 1;
          this.gaitT += dt;
          if (this.gaitT > 0.24) {
            const nx = this.x + this.facing * BODY.W;
            if (remaining < BODY.W * 0.5 || nx < this.minX || nx > this.maxX) {
              this.toIdle();
              break;
            }
            this.tp = 0;
          }
        } else {
          this.tp += dt / 0.32;
          const p = Math.min(1, this.tp);
          this.rot = this.facing * (Math.PI / 2) * p * p;
          if (this.tp >= 1) {
            this.x += this.facing * BODY.W;
            this.rot = 0;
            this.tp = -1;
            this.gaitT = 0;
            this.sv -= 3;
            if (Math.random() < 0.5) this.spawn("crumb", this.x, this.y - 1, rand(-30, 30), -rand(30, 70), 3);
          }
        }
        break;
    }
  }

  private face(): { eyes: Eyes; mouth: Mouth; blush: boolean } {
    const t = this.t;
    if (this.state === "sleep") return { eyes: "closed", mouth: "none", blush: true };
    if (this.state === "stretch" || this.state === "leaving") return { eyes: "closed", mouth: "o", blush: true };
    if (t < this.dizzyUntil) return { eyes: "dizzy", mouth: "o", blush: true };
    if (this.state === "held") return { eyes: "wide", mouth: "smile", blush: true };
    if (t < this.faceUntil && this.faceOverride) {
      const eyes = this.faceOverride;
      return { eyes, mouth: eyes === "squint" ? "flat" : eyes === "happy" ? "smile" : "o", blush: true };
    }
    if (t < this.grumpyUntil) return { eyes: "grumpy", mouth: "flat", blush: false };
    if (this.state === "air" && !this.hopping && this.vy < -60) return { eyes: "wide", mouth: "o", blush: true };
    return { eyes: t < this.blinkUntil ? "blink" : "open", mouth: "none", blush: true };
  }

  private render() {
    const { lg, sg, g } = this;
    if (!lg || !sg || !g) return;
    const d = dimsFor(this.s);

    if (performance.now() - this.inkAt > 1000) {
      this.inkAt = performance.now();
      this.ink = getComputedStyle(this.o.stage).color || this.ink;
    }

    const bob = this.state === "walk" && this.gait === "shuffle" ? Math.floor(this.gaitT / 0.14) % 2 : 0;
    const f = this.face();
    // Most frames he looks exactly as he did: sitting, watching, asleep. Draw
    // only when a pixel of him would change (crumbs, z's and stars always move).
    const key =
      this.parts.length || this.t < this.dizzyUntil
        ? ""
        : [d.w, d.h, Math.round(this.x), Math.round(this.y), bob, this.facing, this.state === "held",
           Math.round(this.lx * 8), Math.round(this.ly * 8), Math.round(this.rot * 50), Math.round(this.fade * 50),
           f.eyes, f.mouth, f.blush, this.ink].join();
    if (key && key === this.drawn) return;
    this.drawn = key;
    lg.clearRect(0, 0, this.lowW, this.lowH);

    lg.globalAlpha = this.fade;
    // His shadow, smaller the higher he is.
    const above = this.floorY - this.y;
    const sw = Math.round(d.w * clamp(1 - above / 90, 0.3, 1) * 1.05);
    lg.fillStyle = "rgba(0,0,0,0.16)";
    lg.fillRect(Math.round(this.x - sw / 2), this.floorY, sw, 1);
    if (sw > 6) lg.fillRect(Math.round(this.x - sw / 2) + 2, this.floorY + 1, sw - 4, 1);

    sg.clearRect(0, 0, 48, 48);
    drawBob(sg, { w: d.w, h: d.h, facing: this.state === "held" ? 0 : this.facing, lx: this.lx, ly: this.ly, ...f });

    const dx = Math.round(this.x) - 24;
    const dy = Math.round(this.y) - 40 - bob;
    lg.imageSmoothingEnabled = false;
    if (Math.abs(this.rot) < 0.002) {
      lg.drawImage(this.sprite, dx, dy);
    } else {
      const L = 24 - Math.floor(d.w / 2);
      let spx: number;
      let spy: number;
      if (this.state === "walk" && this.gait === "tumble") {
        spx = this.facing > 0 ? L + d.w : L;
        spy = 40;
      } else if (this.state === "held") {
        spx = 24;
        spy = 40 - d.h;
      } else {
        spx = 24;
        spy = 40 - Math.round(d.h / 2);
      }
      lg.save();
      lg.translate(dx + spx, dy + spy);
      lg.rotate(this.rot);
      lg.drawImage(this.sprite, -spx, -spy);
      lg.restore();
    }

    for (const p of this.parts) {
      const x = Math.round(p.x);
      const y = Math.round(p.y);
      if (p.type === "z") {
        lg.globalAlpha = this.fade * clamp(1 - p.age / p.life, 0, 1);
        lg.fillStyle = this.ink;
        lg.fillRect(x, y, 3, 1);
        lg.fillRect(x + 1, y + 1, 1, 1);
        lg.fillRect(x, y + 2, 3, 1);
      } else {
        lg.globalAlpha = this.fade * clamp((p.life - p.age) / 0.5, 0, 1);
        lg.fillStyle = C.crumb;
        lg.fillRect(x, y - 1, 1, 1);
      }
    }
    lg.globalAlpha = this.fade;

    if (this.t < this.dizzyUntil) {
      const a = this.t * 7;
      const top = this.y - d.h - 3;
      lg.fillStyle = C.star;
      for (const off of [0, Math.PI]) {
        lg.fillRect(Math.round(this.x + Math.cos(a + off) * d.w * 0.55), Math.round(top + Math.sin(a + off) * 1.5), 1, 1);
      }
    }
    lg.globalAlpha = 1;

    g.imageSmoothingEnabled = false;
    g.clearRect(0, 0, this.o.canvas.width, this.o.canvas.height);
    g.drawImage(this.low, 0, 0, this.lowW * PX * this.dpr, this.lowH * PX * this.dpr);

    // Keep the invisible button on top of him.
    const hs = this.o.handle.style;
    hs.width = `${(d.w + 6) * PX}px`;
    hs.height = `${(d.h + 5) * PX}px`;
    hs.transform = `translate(${Math.round((this.x - d.w / 2 - 3) * PX)}px, ${Math.round((this.y - d.h - 3) * PX)}px)`;
  }
}
