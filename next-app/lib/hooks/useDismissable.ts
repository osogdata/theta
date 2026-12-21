import { useEffect, useRef, type RefObject } from "react";

// Closes an open dropdown/menu/popover on an outside pointerdown or Escape.
// Attach the returned ref to the element that should NOT trigger a dismiss
// (the panel itself — not its trigger button, unless the trigger is inside
// the same ref'd container).
//
// `onDismiss` is read from a ref internally so callers can pass an inline
// closure without needing to memoize it — only `open` re-running the effect.
//
// `returnFocus` is the trigger: a keyboard reader who closes a menu with
// Escape lands back on the button that opened it, not at the top of the
// document. Every dropdown answers Escape (OSO-1112); a menu with a trigger
// passes it, rather than opting out to do the focus half itself.
/**
 * The open dropdowns that answer Escape, newest last. Each one's listener is
 * capture-phase on `document`, so all of them hear every Escape; only the one
 * opened last closes, and the next Escape closes the one before it.
 */
const escapeStack: object[] = [];

export function useDismissable<T extends HTMLElement>(
  open: boolean,
  onDismiss: () => void,
  opts?: {
    escape?: boolean;
    outside?: boolean;
    returnFocus?: RefObject<HTMLElement | null>;
    /**
     * A click outside only closes: it does not also land on what is under the
     * pointer (focus a field, press a button). For a popover that floats over
     * the page, where the reader is clicking away from it, not at the page
     * (Thea, 2026-11-23: the emoji bar's outside click focused a comment field).
     */
    swallowOutside?: boolean;
    /** Presses here are not outside either: the trigger, when it handles its own presses. */
    ignore?: RefObject<HTMLElement | null>;
    /**
     * Neither closes nor spends a key for now, KEEPING its place in the Escape
     * stack: a dialog opened from inside the dropdown answers meanwhile
     * (OSO-1640). Closing the hook (`open: false`) instead would re-register
     * it on release, and the order child-first effects re-register in is not
     * the order the dropdowns were opened in.
     */
    paused?: boolean;
  },
) {
  const ref = useRef<T>(null);
  const dismissRef = useRef(onDismiss);
  const pausedRef = useRef(false);
  const escape = opts?.escape ?? true;
  const returnFocus = opts?.returnFocus;
  // `outside: false` — a form with typing in it, which a stray click must not throw away.
  const outside = opts?.outside ?? true;
  const swallow = opts?.swallowOutside ?? false;
  const ignore = opts?.ignore;

  // Kept fresh in an effect rather than assigned during render. The listeners
  // below only ever read `.current` at event time, so they still see the
  // newest closure without the subscription effect having to re-run.
  useEffect(() => {
    dismissRef.current = onDismiss;
    pausedRef.current = opts?.paused ?? false;
  });

  useEffect(() => {
    if (!open) return;

    const ignored = (target: EventTarget | null) =>
      pausedRef.current || !!ignore?.current?.contains(target as Node);
    function handleMouseDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node) && !ignored(e.target)) {
        dismissRef.current();
      }
    }
    // AN ESCAPE THIS PANEL ANSWERED IS SPENT — AND IT ANSWERS FIRST.
    //
    // `Dialog` closes on any Escape that reaches it without having been
    // `preventDefault()`ed, so a dropdown that dismisses itself silently lets
    // ONE keystroke close the dropdown AND the dialog behind it — the
    // composer's emoji picker over a half-written post. Saying "handled" is
    // what makes the innermost open thing the only one that answers.
    //
    // WHY CAPTURE. Both listeners sit on `document`, where order is
    // registration order — and the dialog was open first, so in the bubble
    // phase it would answer (and close) before this handler ever ran. A
    // capture-phase listener on `document` runs before every bubble listener
    // on it, whoever registered first; that, not the flag alone, is what makes
    // the ordering true. Every dropdown answers Escape (OSO-1112); the call
    // sites still passing `escape: false` answer it themselves beside other
    // keys (`LocationPicker`'s arrow keys), or are not dropdowns at all
    // (`CommentComposer`'s box).
    const self = {};
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape" || pausedRef.current || escapeStack[escapeStack.length - 1] !== self) return;
      e.preventDefault();
      // Back to the trigger only when focus was in the panel, or lost — an
      // Escape pressed while typing elsewhere leaves the caret there.
      const active = document.activeElement;
      const hadFocus = !active || active === document.body || !!ref.current?.contains(active);
      // Focus first, then close: a field that opens its list on focus (the
      // location picker) would otherwise open it again.
      if (hadFocus) returnFocus?.current?.focus();
      dismissRef.current();
    }

    // mousedown (not click) matches every existing dismiss handler in the
    // codebase — switching to click/pointerdown would change dismiss timing
    // relative to the trigger's own click handler.
    // Swallowing: caught on the way down (capture), before the page hears it. A
    // pointerdown's preventDefault also cancels its mousedown, and with it the
    // focus a field would take; the click that follows is dropped as well.
    // Only the click on what the closing press landed on: a press dragged off
    // somewhere else, with no click of its own, must not cost the next one.
    let pressed: EventTarget | null = null;
    function handlePointerDown(e: PointerEvent) {
      if (!ref.current || ref.current.contains(e.target as Node) || ignored(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      pressed = e.target;
      dismissRef.current();
    }
    function handleClick(e: MouseEvent) {
      if (!pressed || e.target !== pressed) return;
      pressed = null;
      e.preventDefault();
      e.stopPropagation();
    }

    if (outside && swallow) {
      document.addEventListener("pointerdown", handlePointerDown, true);
      document.addEventListener("click", handleClick, true);
    } else if (outside) document.addEventListener("mousedown", handleMouseDown);
    if (escape) {
      escapeStack.push(self);
      document.addEventListener("keydown", handleKeyDown, true);
    }
    return () => {
      if (outside && swallow) {
        document.removeEventListener("pointerdown", handlePointerDown, true);
        // The click after the closing pointerdown comes after this cleanup: keep catching it once.
        const target = pressed;
        if (target) {
          // The timeout can outlive the global document.
          const doc = document;
          const late = (e: MouseEvent) => {
            if (e.target !== target) return;
            e.preventDefault();
            e.stopPropagation();
            clearTimeout(expiry);
            doc.removeEventListener("click", late, true);
          };
          doc.addEventListener("click", late, true);
          const expiry = setTimeout(() => doc.removeEventListener("click", late, true), 600);
        }
        document.removeEventListener("click", handleClick, true);
      } else if (outside) document.removeEventListener("mousedown", handleMouseDown);
      if (escape) {
        escapeStack.splice(escapeStack.indexOf(self), 1);
        document.removeEventListener("keydown", handleKeyDown, true);
      }
    };
  }, [open, escape, outside, swallow, returnFocus, ignore]);

  return ref;
}
