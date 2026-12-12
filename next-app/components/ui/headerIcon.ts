import { NOT_READY_CLASS } from "./notReady";

/**
 * THE COLOUR HALF OF A HEADER ICON — normal, or ACTIVE: its dropdown is open
 * (desktop), or it is the page you are on (mobile, where the icons are links).
 * Active is the burger menu's active-row look ("Grupper"): the purple icon
 * on its muted fill, in BOTH modes — dark mode once drew the icon alone, and
 * a colour alone is no mark for a reader who cannot tell the colours apart
 * (Thea, 2026-10-08; the app's dock does the same). Either way there is no hover change on top of it, so an
 * open icon never looks merely hovered.
 *
 * Høj kontrast in dark: the icon in the muted ink, as the violet itself is
 * 5.7:1 on that fill and the ink 9.3:1.
 *
 * `forced-colors`: high-contrast mode repaints the icon in the text colour,
 * which would leave "active" invisible, so it gets an inset outline there.
 *
 * Size and shape are `HEADER_ICON_BUTTON`'s; this is only the state.
 *
 * THE FADE BELONGS TO HOVER ONLY. `transition-colors` sits in the unmarked
 * branch, never the marked one: a marked icon switches instantly. With the
 * fade on both, the colour eased grey → purple over 150ms, which read as the
 * icon blinking rather than switching.
 */
export function headerIconClass(active: boolean): string {
  return active
    ? "text-primary bg-primary-muted [.dark.high-contrast_&]:text-primary-muted-foreground forced-colors:outline forced-colors:outline-2 forced-colors:-outline-offset-2"
    : "bg-muted text-muted-foreground hover:text-foreground hover:bg-border transition-colors";
}

/**
 * THE SHAPE OF A HEADER ICON (2026-12-09, Figma "New header"): a 36px muted
 * circle with a 16px icon, as tall as the search field beside it, so the
 * right-hand side reads as one row of round buttons. The fill is there at
 * rest now, so hover darkens it to the border grey rather than adding one.
 * `relative` for the count badge on the bell and the messages.
 */
export const HEADER_ICON_BUTTON = "relative flex shrink-0 items-center justify-center size-9 rounded-full [&>svg]:size-4";

/**
 * THE PROFILE PICTURE'S TWO HALVES. A photo cannot be tinted like an icon, so
 * active is a 2px purple ring lying tight against it instead — a shape, so it
 * reads without colour vision too. The button loses its hover fill while
 * active, as the icons do. `forced-colors`: the ring is a box-shadow, which
 * high-contrast mode drops, so it becomes an outline there.
 */
export function headerAvatarButtonClass(active: boolean): string {
  // 36px like the icons beside it (no padding round it any more): hover is a
  // grey ring where it used to be a grey fill round the picture.
  return active ? "rounded-full" : "rounded-full hover:ring-2 hover:ring-border transition-shadow";
}

export function headerAvatarRingClass(active: boolean): string {
  return active
    ? "block rounded-full ring-2 ring-primary forced-colors:outline forced-colors:outline-2"
    : "block rounded-full";
}

/**
 * A HEADER ICON THAT CANNOT BE PRESSED YET — the loading placeholders, and the
 * burger while the session is still on its way. Dimmed, no hover and a plain
 * cursor, so nobody taps it expecting something to happen; it comes to full
 * strength when it works. `GrayText` is high-contrast mode's own "disabled".
 */
export const HEADER_ICON_NOT_READY_CLASS = `text-muted-foreground ${NOT_READY_CLASS}`;

/** A round header icon's (or the Feedback pill's) placeholder: its muted fill, dimmed. The burger has no fill, so it takes `HEADER_ICON_NOT_READY_CLASS` alone. */
export const HEADER_ICON_PLACEHOLDER = `bg-muted ${HEADER_ICON_NOT_READY_CLASS}`;
