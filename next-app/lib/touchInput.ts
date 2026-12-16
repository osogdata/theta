/**
 * WAS THAT A FINGER? (2026-12-03)
 *
 * A tap on a touch screen also fires `mouseenter`/`mouseover` and, on a link
 * or button, `focus` — the events the hover cards open on. So a tap on a name
 * opened its card on top of the tap's own navigation, at a spot no finger was
 * resting on: "wonky" in the app's WebView and in a phone browser. On touch the
 * card does nothing a tap does not already do (the name is the way in), so it
 * simply does not open.
 *
 * One listener on the document remembers what the last press was; the
 * compatibility mouse events and the focus arrive just after it. A mouse or a
 * keyboard after that is a mouse or a keyboard again.
 */

/** Long enough to cover the compatibility events after a tap, short enough for a hybrid laptop. */
const TOUCH_WINDOW_MS = 1000;

let lastTouch = -Infinity;
let listening = false;

function listen() {
  if (listening || typeof document === "undefined") return;
  listening = true;
  document.addEventListener(
    "pointerdown",
    (e) => {
      lastTouch = e.pointerType === "touch" ? performance.now() : -Infinity;
    },
    { capture: true, passive: true },
  );
  // A key pressed after a tap is the keyboard taking over.
  document.addEventListener("keydown", () => { lastTouch = -Infinity; }, { capture: true, passive: true });
}

listen();

/** True while the hover or focus now arriving came from a finger. */
export function fromTouch(): boolean {
  listen();
  return performance.now() - lastTouch < TOUCH_WINDOW_MS;
}
