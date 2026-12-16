"use client";

import {
  Children,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useDismissable } from "@/lib/hooks/useDismissable";
// The margin and the "what does `on screen` mean with a keyboard up" answer,
// not the placement engine — see `above` below for why this is deliberately
// not built on `useAnchoredPosition`.
import { VIEWPORT_MARGIN, visualViewportRect } from "@/lib/anchoredPosition";
import { cn } from "./cn";
import { DropdownHeader } from "./DropdownHeader";
import { Drawer, useDrawerChoice } from "./Drawer";
import { SELECTION_FILL } from "./forcedColors";

/**
 * THE ⋮ OVERFLOW MENU — one component, because there were five (OSO-614).
 *
 * `PostActionMenu`, `CommentItem`, `ConversationMenu`, `GroupHeader` and
 * `SiteHeader` each grew their own, and they had already drifted: the panel was
 * word-for-word identical in the first two apart from `top-7`/`top-8` and
 * `min-w-[120px]`/`min-w-[140px]`, while the rows used three different paddings
 * (`px-4 py-2`, `px-3 py-1.5`, `px-4 py-2.5`) and two different colours for the
 * same thing. Two separate pieces of work asked for this on the same day, from
 * opposite ends of the codebase — the DM bubble's icon row and the document
 * row's five buttons — and both stopped rather than write a sixth copy.
 *
 * WHAT THIS IS NOT. It positions with `absolute` against its own trigger, which
 * is what the menus it replaces did. It picks a side and nudges itself back
 * inside whatever would clip it (`bounds`, and `above` in the component), but
 * it is still an `absolute` panel in the DOM beside its trigger and not a
 * placement engine. `ConversationMenu` is placed anywhere on screen from two
 * measured rects and a height estimate; it stays on `useAnchoredPosition`
 * (`lib/anchoredPosition.ts`) and is deliberately NOT built on this. Folding it
 * in would mean every ⋮ on the platform carried `position: fixed` and a portal
 * so that one caller could have them — and the portal is the expensive half,
 * because this component's outside-click, its Escape and its whole keyboard
 * model are written against a panel that is a DESCENDANT of the wrapper.
 *
 * The cost of staying `absolute` is that a clipping ancestor genuinely shorter
 * than the panel cannot be escaped, only fitted into — see `bounds`.
 *
 * ON A PHONE THE ROWS OPEN IN THE ONE DRAWER (`ui/Drawer`, OSO-1532), as the
 * Native app's menus do: a list of choices under the thumb, not a box beside
 * a three-dot button. Decided when the menu opens (`useDrawerChoice`). The
 * rows, their `role="menu"` and the keyboard model below are the same in
 * both; only where they are drawn differs, and the drawer answers the scrim
 * and Escape itself.
 */

/**
 * WHICH LAYOUT GETS THE ⋮, as two class strings — because the answer is the
 * same wherever a hover row and this menu are the same actions twice.
 *
 * A row of icons revealed by hover costs nothing on a mouse and everything on
 * a phone: there is no hover to wait for, so `pointer-fine:` leaves the whole
 * row permanently on screen, taking width from the content it belongs to.
 * OSO-660 photographed that on a DM bubble and OSO-688 on a document row —
 * where five buttons squeezed the file's name to nothing and the line under it
 * rendered on top of them.
 *
 * So: below `lg`, or on a coarse pointer, the row is NOT DRAWN and the same
 * actions are handed to `ActionMenu`. Above it, on a mouse, nothing changes —
 * the icons are quicker than a menu and they were never the complaint.
 *
 * `contents` rather than `flex`, so the buttons stay direct children of the
 * cluster and keep its gap and alignment. They also keep their own
 * `pointer-fine:lg:opacity-*` rules: this wrapper decides whether the row
 * EXISTS, those decide when it fades in once it does (OSO-541).
 *
 * Anything the menu and the row BOTH need — a hidden file input, a dialog —
 * belongs outside both, or the compact layout is asked to click something
 * inside a `hidden` subtree.
 */
export const HOVER_ROW_ONLY = "hidden pointer-fine:lg:contents";
export const COMPACT_ONLY = "pointer-fine:lg:hidden";

/**
 * The `overflow` values that CUT CONTENT OFF FOR GOOD — and deliberately not
 * `auto`, `scroll` or `overlay`, which do not.
 *
 * A scroller's overflowing content is still reachable: it extends
 * `scrollHeight`, so something can scroll to it. `MessageBubble` relies on
 * exactly that — it lets the panel hang below the thread's scroller and then
 * scrolls the thread down to it (OSO-560), which is only possible because the
 * panel is there to be scrolled to. Treating a scroller as a clip box pinned
 * the panel inside the visible band instead, which made that scroll a no-op
 * and, in the chat dock's few-hundred-pixel scroller, laid the panel over the
 * messages rather than flipping it above the trigger.
 *
 * The honest exception is a scroller's block-START edge, which is genuinely
 * unreachable (a scrollable region excludes overflow above the top). That is
 * not new here and `MessageBubble`'s header already documents it; a panel that
 * needs it says so itself rather than every ⋮ paying for it.
 *
 * Named values rather than "anything but `visible`" because a computed style
 * can also answer with the empty string, and reading that as "this clips"
 * makes every element on the page a clip box the size of whatever it measures.
 */
function clips(overflow: string): boolean {
  return overflow === "hidden" || overflow === "clip";
}

/**
 * The values that mean "overflowing this is RECOVERABLE": the box scrolls, so
 * out-of-view content extends its scrollable region and something can reach it.
 */
function scrolls(overflow: string): boolean {
  return overflow === "auto" || overflow === "scroll" || overflow === "overlay";
}

/** The four edges the panel has to stay inside, in client coordinates. */
interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/**
 * WHAT BOUNDS THE PANEL — and it is deliberately not one answer, because the
 * two questions asked of it have different ones.
 *
 * The panel is `absolute`, so `overflow: hidden` anywhere above it cuts the
 * panel off with no scrollbar and nothing to scroll — which is OSO-724. The
 * group's document shelf was one card with `overflow-hidden` (for the
 * drag-and-drop overlay, which fills it, to keep its rounded corners), often
 * no taller than this panel, and the ⋮ on its last row lost its top row
 * off the top edge of the card. A card shorter than the panel loses rows
 * anyway, so the shelf stopped clipping (OSO-1253).
 *
 * INFERRED FROM `overflow`, not from a marker attribute — the opposite of
 * `popoverBoundsRect`, and for the opposite reason. That function asks "which
 * box did somebody DECIDE this popover belongs in", and inferring that would
 * move a popover the day an unrelated `overflow` class appeared. This asks
 * "what is actually going to cut us off", and the answer to that IS every
 * clipping ancestor, whoever added it and whenever.
 *
 * EVERY clipper, not the nearest: a short card inside a scrolling column is
 * bounded by both, and stopping at the first one would hang the panel out of
 * the second.
 */
function clipBox(from: HTMLElement): Box {
  const viewport = visualViewportRect();
  /**
   * THE TWO AXES START DIFFERENTLY, and that asymmetry is the rule, not an
   * oversight. VERTICALLY the box is open: overflowing the window downward is
   * what the side choice is for, and where that cannot help, the overhang is
   * usually still reachable by scrolling something — `MessageBubble` scrolls
   * the DM thread down to exactly this panel (OSO-560). HORIZONTALLY the
   * viewport is a hard edge, because nothing here scrolls sideways: a panel
   * off the right of a narrow screen is simply gone.
   */
  const box: Box = {
    top: -Infinity,
    bottom: Infinity,
    left: viewport.left,
    right: viewport.left + viewport.width,
  };

  /**
   * ONCE A SCROLLER HAS BEEN PASSED ON AN AXIS, CLIPPERS ABOVE IT STOP
   * COUNTING ON THAT AXIS — and this is the part that decides whether OSO-560
   * survives.
   *
   * The DM thread is `MessengerLayout`'s `flex overflow-hidden` shell, sized
   * to the window, wrapped around `ConversationThread`'s `flex-1
   * overflow-y-auto`. Excluding scrollers from `clips()` was not enough,
   * because the SHELL clips: `clip.bottom` came out as the window's bottom and
   * the panel `MessageBubble` deliberately lets hang below the scroller was
   * hauled back up anyway — which is the failure this component is supposed to
   * avoid, arriving one ancestor higher up.
   *
   * The scroller is what makes it recoverable. Scrolling it moves the panel
   * back inside everything above it, so nothing above it can cut the panel off
   * for good. A clipper BETWEEN the panel and the scroller still can, and
   * still counts — that is the document card, and OSO-724.
   */
  let scrolledX = false;
  let scrolledY = false;

  const { body, documentElement } = document;
  for (let el = from.parentElement; el; el = el.parentElement) {
    /**
     * THE PAGE'S OWN SCROLLER IS NOT A CLIP BOX. `useBodyScrollLock` sets
     * `html { overflow: hidden }` for as long as the lightbox, the composer or
     * the editor is open, and the root's `getBoundingClientRect()` is the DOCUMENT
     * box — so a page shorter than the window would shrink the box and pull
     * the panel upward for no reason at all. Whatever the root elements would
     * have bounded, the viewport above already does.
     */
    if (el === body || el === documentElement) continue;
    const style = getComputedStyle(el);

    /**
     * PER AXIS, because `overflow` is two properties and an element is allowed
     * to clip on one and scroll on the other. `overflow-x: hidden` with
     * `overflow-y: auto` is the ordinary way to write a vertical scroller that
     * does not wobble sideways — and clamping the panel's VERTICAL extent to
     * such a box would be the OSO-560 regression walking back in through the
     * other axis, since the scrolling axis is precisely the recoverable one.
     */
    const r = el.getBoundingClientRect();
    if (!scrolledY && clips(style.overflowY)) {
      box.top = Math.max(box.top, r.top);
      box.bottom = Math.min(box.bottom, r.bottom);
    }
    /**
     * ...EXCEPT A SCROLLER'S START EDGE, which nothing can scroll to (see
     * `clips`). In a `column-reverse` flex scroller that edge is the BOTTOM —
     * channel mode's stream (OSO-855), where the newest post's panel hung
     * under the composer with its last rows gone.
     */
    if (!scrolledY && scrolls(style.overflowY) && style.flexDirection === "column-reverse") {
      box.bottom = Math.min(box.bottom, r.bottom);
    }
    if (!scrolledX && clips(style.overflowX)) {
      box.left = Math.max(box.left, r.left);
      box.right = Math.min(box.right, r.right);
    }
    scrolledX ||= scrolls(style.overflowX);
    scrolledY ||= scrolls(style.overflowY);

    /**
     * AND NOTHING ABOVE A `position: fixed` ANCESTOR, because CSS overflow
     * does not clip across that boundary either: a fixed subtree is laid out
     * against the viewport, not against the scrolling ancestors above it. The
     * lightbox is the live case — `CommentItem` renders an `ActionMenu` inside
     * it — and it is open exactly when the body scroll lock is on.
     *
     * AFTER its own overflow has been counted, not before. A fixed element
     * that clips is still a clipper — a bottom sheet, a rounded docked chat
     * window (`ChatDock` is `fixed`) — and breaking first would reproduce
     * OSO-724 inside every one of them.
     */
    if (style.position === "fixed") break;
  }
  return box;
}

/** `inDropdown`'s answer to `useDrawerChoice`. */
const never = () => false;

const SIZES = {
  /** The comment bubble's menu: tighter rows, smaller trigger. */
  sm: {
    panel: "top-7 min-w-[120px]",
    item: "px-3 py-1.5",
    icon: 14,
    /** No negative margin: the comment's trigger sits in a shrink-to-fit box. */
    trigger: "p-2",
  },
  /** Any menu's rows in the phone's drawer: a finger's height, the body's type. */
  drawer: {
    panel: "",
    item: "px-5 py-3 text-base",
    icon: 16,
    trigger: "",
  },
  /** The post card's menu, and the default. */
  md: {
    panel: "top-8 min-w-[140px]",
    item: "px-4 py-2",
    icon: 16,
    /**
     * `-m-1` pulls the 8px padding back out of the row's layout, which is what
     * the post card's trigger has always done. The comment's has not, and
     * hard-coding it here moved that ⋮ 4px up and right — in a change that was
     * supposed to render identically.
     */
    trigger: "p-2 -m-1",
  },
} as const;

/**
 * Lets an item close the menu it is in without every caller threading a
 * setter down. `null` outside a menu, which is what turns a stray
 * `ActionMenuItem` into a loud render-time throw rather than a silent no-op.
 * It is NOT a compile-time error: both are exported from the `ui` barrel and
 * nothing stops the import.
 */
const ActionMenuContext = createContext<{
  /**
   * Closes AND puts focus back on the trigger. A row that simply unmounted
   * itself dropped the caret on `document.body`, so the next Tab restarted
   * from the top of the document — the very failure this component's Tab
   * handling argues against. Worse on a comment, where the trigger is only
   * revealed by `focus-within` and fades out again with nothing to show for
   * it.
   */
  dismiss: () => void;
  size: keyof typeof SIZES;
} | null>(null);

export interface ActionMenuProps {
  /**
   * The trigger's accessible name — "Handlinger for opslag fra Peter", not
   * "Menu". Required: three dots with no name is the single most common
   * screen-reader complaint about an overflow menu, and OSO-589 is an
   * outstanding accessibility pass that will look here.
   */
  label: string;
  size?: keyof typeof SIZES;
  /** Panel edge that lines up with the trigger. Defaults to the right. */
  align?: "left" | "right";
  /** Extra classes for the panel — a caller with a wider trigger than a ⋮. */
  panelClassName?: string;
  /**
   * CONTROLLED, optionally. Omit both and the menu owns its own open state,
   * which is what most callers want. `PostCard` passes them because it also
   * closes the menu from outside — starting an edit, for one.
   */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Classes for the positioning wrapper, e.g. `ml-auto` to push it right. */
  className?: string;
  /**
   * WHAT THE TRIGGER LOOKS LIKE, for the one caller whose trigger is not a ⋮.
   *
   * `GroupHeader`'s membership badge is a pill — a check, "Medlem", a chevron
   * — that doubles as the way out of the group. It had hand-rolled the panel
   * beside it and declared `role="menu"` / `role="menuitem"` on it with none
   * of the keyboard model behind them: the exact promise this component
   * refused to make until it could keep it (OSO-641).
   *
   * The BUTTON is still ours, with its id, its ref and all four ARIA
   * attributes on it — only the contents and the styling come from outside, so
   * a second caller cannot half-implement the contract by accident. Omit both
   * and you get the ⋮.
   */
  triggerContent?: ReactNode;
  triggerClassName?: string;
  /** A tooltip for a trigger that is only a picture: its `label`, shown on hover. */
  triggerTitle?: string;
  /**
   * A title over the rows, as the header dropdowns have (`DropdownHeader`).
   * Seen, not read out: the menu is already named by its trigger
   * (`aria-labelledby`), so a caller gives the trigger the same words.
   */
  header?: string;
  /**
   * WHICH SET OF ROWS IS SHOWN, for a menu with a second step: "Slå lyd fra"
   * swaps the rows for its durations (OSO-1640). When it changes while the
   * menu is open, focus lands on the new first row (the row pressed is gone)
   * and the panel is placed again for its new height.
   */
  view?: string;
  /**
   * A ⋯ ON A ROW OF A HEADER DROPDOWN (OSO-1640). Its list is a scroller
   * often only a row or two tall, and an `absolute` panel is cut off inside
   * it. So the panel is `fixed`, placed against the trigger's rect: out of the
   * clip, yet still a DOM child of the dropdown, so a press on it is no
   * outside press for the dropdown's `useDismissable`. Never the phone's
   * drawer (a short desktop window answers `isPhone`), which is drawn
   * outside the dropdown. Scrolling anything closes it, since a fixed panel
   * would stay behind its row.
   */
  inDropdown?: boolean;
  /** The rows. `ActionMenuItem`s, and conditional `false`/`null` between them. */
  children: ReactNode;
}

export function ActionMenu({
  label,
  size = "md",
  align = "right",
  panelClassName,
  header,
  open: openProp,
  onOpenChange,
  className,
  triggerContent,
  triggerClassName,
  triggerTitle,
  view,
  inDropdown = false,
  children,
}: ActionMenuProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const controlled = openProp !== undefined;
  const open = controlled ? openProp : internalOpen;

  const setOpen = useCallback(
    (next: boolean) => {
      if (!controlled) setInternalOpen(next);
      onOpenChange?.(next);
    },
    [controlled, onOpenChange],
  );

  const close = useCallback(() => setOpen(false), [setOpen]);

  /** In the drawer, or by the button: `useDrawerChoice`, asked as it opens. */
  const { drawer: inDrawer, popover, drawerGone } = useDrawerChoice(open, inDropdown ? never : undefined);

  /**
   * Escape closes and puts focus back on the trigger — `useDismissable`'s
   * `returnFocus` (OSO-1112), the same for every dropdown on the site. Its
   * listener is capture-phase and marks the key spent, so one Escape cannot
   * also close the lightbox or dialog this ⋮ is drawn inside.
   */
  const triggerRef = useRef<HTMLButtonElement>(null);
  // Not in the drawer: it is drawn outside this wrapper, so every tap on a row
  // would be "outside", and it answers its own scrim and Escape.
  const ref = useDismissable<HTMLDivElement>(popover, close, { returnFocus: triggerRef });

  const s = SIZES[size];
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const triggerId = useId();

  /**
   * DRAWN ABOVE THE TRIGGER, when below would put it off the bottom edge.
   *
   * A MENU YOU CANNOT REACH IS A MENU THAT IS NOT THERE. The panel is
   * `absolute top-8`, and on the LAST row of anything — the bottom file on a
   * group's document shelf, the last post in a feed — that is below the fold.
   * Absolutely positioned content does not lengthen the page, so there is
   * nothing left to scroll to either: measured on stage after OSO-688 moved
   * five buttons in here, the last file's panel hung 98px under an 844px
   * viewport with the page ALREADY at its end, and "Flyt til mappe" and "Slet"
   * could not be reached at all. Scrolling cannot fix that — there is nowhere
   * to scroll — so the panel is what moves.
   *
   * MEASURED AGAINST THE CLIPPERS AS WELL AS THE WINDOW (OSO-724). "Off the bottom
   * edge" means off the bottom edge of whatever is going to cut the panel off,
   * and inside a card with `overflow-hidden` that is the card. Against the
   * window the panel looked to have hundreds of spare pixels while the card it
   * sat in had sixty.
   *
   * THIS IS NOT `useAnchoredPosition`, and the distinction this component's
   * header draws still holds: that hook makes a `position: fixed` panel out of
   * two measured rects and a height estimate, for callers that need to be
   * placed anywhere on screen. This is a boolean, a class and a translation —
   * the panel stays `absolute` and anchored to its own trigger, which is what
   * keeps it inside the wrapper that owns the outside-click and the keyboard
   * model.
   */
  const [above, setAbove] = useState(false);

  /**
   * AND THEN NUDGED BACK IN, on whichever axis is still out.
   *
   * Picking a side is not always enough, and horizontally it was never even
   * attempted: a ⋮ near the edge of a narrow screen opened a panel that ran
   * off it. This is the second half — after the side is chosen, whatever still
   * hangs outside a CLIPPING ancestor is translated back in.
   *
   * THE TOP AND LEFT EDGES WIN when the panel cannot fit at all. A menu is
   * read from its first row and its rows are read from the left, so a panel
   * too tall for the box keeps its head rather than its tail.
   */
  const [nudge, setNudge] = useState({ x: 0, y: 0 });
  /** `inDropdown`: where the fixed panel sits. */
  const [fixedAt, setFixedAt] = useState<{ top: number; left: number; maxHeight: number } | null>(null);
  const nudgeRef = useRef(nudge);

  /**
   * MEASURED AFTER THE PANEL MOUNTS AND BEFORE IT PAINTS, so it never appears
   * in the wrong place and jumps.
   *
   * THE SIDE IS DECIDED FROM THE TRIGGER AND THE PANEL'S HEIGHT, never from
   * the panel's current top and bottom. The height is the same whichever side
   * it hangs on, so this gives the same answer when it re-runs on an
   * already-flipped panel — read off the panel's own box it would find the
   * flipped panel fits, flip it back, and oscillate. That is also why nothing
   * has to be reset when the menu closes.
   *
   * BOTH HALVES MATTER. Hanging it the other way is only an improvement if
   * there is room the other way: in a box too short for the panel on either
   * side, flipping trades the bottom rows for the top ones and the reader is
   * no better off — that is what the nudge below is for instead.
   *
   * THE NUDGE IS COMPUTED FROM THE PANEL'S UNTRANSLATED BOX, for the same
   * reason: `getBoundingClientRect` reports the box as already translated, so
   * the current translation is subtracted back out before anything is decided.
   * Idempotent, therefore — running it again on a panel it has already moved
   * produces the same two numbers rather than walking the panel across the
   * screen.
   *
   * TWO PASSES, NOT ONE: flipping changes where the panel sits, so `above` is
   * settled first and this re-runs (it is in the dependency list) to measure
   * the side it actually ended on.
   *
   * A MEASUREMENT IS ONLY MEANINGFUL AFTER LAYOUT, so this genuinely belongs
   * in an effect — the same reason `useAnchoredPosition` states — and it has
   * to be a LAYOUT effect so the panel never paints in the wrong place and
   * then moves.
   *
   * Kept simple: it runs on open and on the flip, and nowhere else. A scroll
   * listener and a `ResizeObserver` were both tried and both removed: see the
   * note below the panel for what they cost and what the exposure is.
   */
  useLayoutEffect(() => {
    if (!popover) return;
    const panel = panelRef.current;
    const trigger = triggerRef.current;
    if (!panel || !trigger) return;

    const r = panel.getBoundingClientRect();
    const t = trigger.getBoundingClientRect();

    if (inDropdown) {
      // Below the trigger, or above it when only above has room; in a window
      // too short for either, the roomier side, capped to it and scrolling.
      // The rows' own height (`scrollHeight`), not the capped box's, plus the
      // border `max-height` counts and `scrollHeight` does not.
      const vp = visualViewportRect();
      const height = Math.max(r.height, panel.scrollHeight + panel.offsetHeight - panel.clientHeight);
      const roomBelow = vp.bottom - VIEWPORT_MARGIN - (t.bottom + 4);
      const roomAbove = t.top - 4 - (vp.top + VIEWPORT_MARGIN);
      const up = height > roomBelow && (height <= roomAbove || roomAbove > roomBelow);
      const maxHeight = Math.min(height, up ? roomAbove : roomBelow);
      const top = up ? t.top - 4 - maxHeight : t.bottom + 4;
      const wanted = align === "right" ? t.right - r.width : t.left;
      const left = Math.min(Math.max(wanted, vp.left + VIEWPORT_MARGIN), vp.left + vp.width - VIEWPORT_MARGIN - r.width);
      if (fixedAt?.top !== top || fixedAt?.left !== left || fixedAt?.maxHeight !== maxHeight) {
        setFixedAt({ top, left, maxHeight });
      }
      return;
    }

    const box = clipBox(trigger);

    /**
     * WHICH SIDE — against the viewport narrowed by the clippers, which is
     * what "off the bottom edge" has meant since OSO-688 and still is. The box
     * is open vertically, so the viewport is asked for here and only here.
     */
    const viewport = visualViewportRect();
    const height = r.height + VIEWPORT_MARGIN;
    const wantAbove =
      height > Math.min(box.bottom, viewport.bottom) - t.bottom &&
      height <= t.top - Math.max(box.top, viewport.top);
    if (wantAbove !== above) {
      setAbove(wantAbove);
      return;
    }

    const top = r.top - nudgeRef.current.y;
    const left = r.left - nudgeRef.current.x;

    /**
     * THEN NUDGED INSIDE `box`, whose vertical edges are clippers only — see
     * `clipBox` for why the viewport is not one of them. Hanging out of an
     * `overflow: hidden` card is not recoverable by anything, which is the
     * whole of OSO-724, so that does move the panel.
     */
    let y = 0;
    if (top + r.height > box.bottom - VIEWPORT_MARGIN) {
      y = box.bottom - VIEWPORT_MARGIN - (top + r.height);
    }
    if (top + y < box.top + VIEWPORT_MARGIN) y = box.top + VIEWPORT_MARGIN - top;
    let x = 0;
    if (left + r.width > box.right - VIEWPORT_MARGIN) {
      x = box.right - VIEWPORT_MARGIN - (left + r.width);
    }
    if (left + x < box.left + VIEWPORT_MARGIN) x = box.left + VIEWPORT_MARGIN - left;

    // A fresh object every run would re-render forever; only a genuine move is
    // worth a second pass.
    if (x === nudgeRef.current.x && y === nudgeRef.current.y) return;
    nudgeRef.current = { x, y };
    setNudge(nudgeRef.current);
  }, [popover, above, view, inDropdown, align, fixedAt]);

  useEffect(() => {
    if (!inDropdown || !popover) return;
    // Not a scroll of its own rows, in a window too short for them.
    const onScroll = (e: Event) => {
      // A page scroll's target is `document`, outside the panel; `instanceof`
      // only spares a target that is no `Node` at all (`window`, in tests).
      if (!(e.target instanceof Node && panelRef.current?.contains(e.target))) close();
    };
    window.addEventListener("scroll", onScroll, true);
    return () => window.removeEventListener("scroll", onScroll, true);
  }, [inDropdown, popover, close]);

  /**
   * Kept simple: NOTHING RE-PLACES THE PANEL AFTER IT OPENS, and two mechanisms
   * that did were written and then deleted.
   *
   * A SCROLL LISTENER first. An open menu is not dismissed by scrolling, so it
   * fired on every frame of every scroller in the document — `capture: true`
   * is the only way to hear scrolls at all — and had to be coalesced into an
   * animation frame to be affordable: a forced synchronous layout per ancestor,
   * sixty times a second. It bought almost nothing, because the panel is
   * `absolute` and anchored to its own trigger, so scrolling an ancestor moves
   * the two together; what a scroll changes is the position relative to the
   * viewport, which no longer bounds the panel vertically. And it cost three
   * defects: it re-decided the side every frame, which could flip a menu from
   * under the pointer to above it between a mousedown and a mouseup; and it
   * re-fired on the programmatic scroll `MessageBubble` performs to bring this
   * very panel into view, undoing it.
   *
   * A `ResizeObserver` on the panel second, for one case: the document page's
   * copy-link row is `keepOpen` and relabels itself to "Kopieret!" or "Kunne
   * ikke kopiere" while the panel is open, so the panel's WIDTH changes under a
   * nudge computed for the old one. The whole of that is a few pixels of horizontal misalignment,
   * on a panel that is already against the edge of the screen, for the two
   * seconds the label lasts. One observer on every open menu in the product is
   * not what that is worth.
   *
   * Both exposures right themselves the next time the menu is opened.
   */


  /** The rows a keyboard can land on, in the order they are drawn. */
  const items = useCallback(
    () =>
      Array.from(
        panelRef.current?.querySelectorAll<HTMLElement>(
          ':is([role="menuitem"], [role="menuitemcheckbox"]):not([disabled]):not([aria-disabled="true"])',
        ) ?? [],
      ),
    [],
  );

  /**
   * WHICH END THE NEXT OPENING LANDS ON. ArrowUp on a closed trigger means
   * "the last row" — that is what makes it worth pressing on a menu of five —
   * but the panel is not mounted when the key is handled, so the intent is
   * recorded and the effect below spends it. A ref rather than state: nothing
   * renders differently because of it, and it must be readable in the same
   * commit that mounts the panel.
   */
  const landOnRef = useRef<"first" | "last">("first");

  /**
   * FOCUS GOES IN WHEN THE MENU OPENS. Before this, Enter on the trigger set
   * `aria-expanded="true"` and left focus exactly where it was; ArrowDown and
   * ArrowUp did nothing at all. The menu could still be operated, because the
   * rows were real buttons in DOM order and Tab reached them — just not the
   * way a thing calling itself a menu says it can be.
   */
  const focusLanding = useCallback(() => {
    const rows = items();
    // `preventScroll`, because this runs for a POINTER open too: the panel is
    // already at the pointer, but focusing a row without it scrolls the
    // nearest scrollable ancestor and the post under the cursor jumps.
    (landOnRef.current === "last" ? rows[rows.length - 1] : rows[0])?.focus({
      preventScroll: true,
    });
  }, [items]);
  useEffect(() => {
    if (!open) {
      landOnRef.current = "first";
      return;
    }
    // In the drawer the rows arrive a render later, and the drawer says when
    // (`onShown` below).
    if (popover) focusLanding();
  }, [open, popover, focusLanding]);

  // A new step (`view`): the row that had focus has unmounted. Focus goes to
  // the row marked `landing` (the one the step was entered from), else the first.
  const shownView = useRef(view);
  useEffect(() => {
    if (shownView.current === view) return;
    shownView.current = view;
    if (!open) return;
    const rows = items();
    (rows.find((row) => row.dataset.landing !== undefined) ?? rows[0])?.focus({ preventScroll: true });
  }, [view, open, items]);

  function moveFocus(delta: number, absolute?: "first" | "last") {
    const rows = items();
    if (rows.length === 0) return;
    const at = rows.indexOf(document.activeElement as HTMLElement);
    // Wraps, and an unknown position (focus on the trigger) enters from the
    // end Arrow was heading for.
    const row = absolute
      ? absolute === "first"
        ? rows[0]
        : rows[rows.length - 1]
      : rows[at === -1 ? (delta > 0 ? 0 : rows.length - 1) : (at + delta + rows.length) % rows.length];
    row.focus({ preventScroll: true });
    // A capped `inDropdown` panel scrolls its own rows: keep the focused one
    // in it. `?.()`: jsdom has no `scrollIntoView`.
    if (inDropdown) row.scrollIntoView?.({ block: "nearest" });
  }

  function dismiss() {
    close();
    triggerRef.current?.focus();
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.defaultPrevented) return;

    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      /**
       * ONLY FROM THE TRIGGER OR A ROW. Keys reach this wrapper through
       * React's tree from anything a row's content draws, and the report form
       * that once hung beside the panel lost ArrowUp to this branch — which
       * reopened the menu on top of the half-written report.
       */
      const from = e.target as HTMLElement;
      if (from !== triggerRef.current && !from.closest?.('[role="menuitem"], [role="menuitemcheckbox"]')) return;
      e.preventDefault();
      if (!open) {
        // Opening from the trigger enters the list at the end the key points
        // at, which is what makes ArrowUp useful on a menu of five rows.
        landOnRef.current = e.key === "ArrowUp" ? "last" : "first";
        setOpen(true);
        return;
      }
      moveFocus(e.key === "ArrowDown" ? 1 : -1);
      return;
    }

    if (!open) return;

    if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      moveFocus(0, e.key === "Home" ? "first" : "last");
      return;
    }

    /**
     * TAB CLOSES THE MENU AND SPENDS ITSELF DOING IT. The APG says Tab should
     * close the menu and continue to the next control, but the row holding
     * focus is about to unmount — so "continue" would strand the caret on
     * `document.body`. Consuming the keystroke and handing focus back to the
     * trigger costs one extra Tab and never loses focus, which is the better
     * of the two failures.
     */
    if (e.key === "Tab") {
      e.preventDefault();
      dismiss();
    }
  }

  /**
   * NO ⋮ WITHOUT ANYTHING BEHIND IT. Every caller builds its rows from
   * permissions, and a reader who may do none of them got a button that opened
   * an empty panel. With no rows there is no menu — wherever it is used.
   */
  if (Children.toArray(children).length === 0) return null;

  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- menu keys (arrows, Escape) bubbling up from the trigger button and menu items inside
    <div className={cn("relative", className)} ref={ref} onKeyDown={handleKeyDown}>
      <button
        type="button"
        ref={triggerRef}
        id={triggerId}
        aria-label={label}
        title={triggerTitle}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen(!open)}
        className={cn(
          triggerContent
            ? triggerClassName
            : cn(
                "rounded-full text-subtle-foreground hover:text-muted-foreground hover:bg-muted transition-colors",
                s.trigger,
              ),
        )}
      >
        {triggerContent ?? (
        <svg
          width={s.icon}
          height={s.icon}
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
        >
          <circle cx="12" cy="5" r="2" />
          <circle cx="12" cy="12" r="2" />
          <circle cx="12" cy="19" r="2" />
        </svg>
        )}
      </button>

      {/*
        `role="menu"` IS NOW EARNED. OSO-614 deliberately did not declare it,
        and was right not to: the role promises roving focus, arrow keys and
        Home/End, a screen reader switches to application mode to honour that
        promise, and declaring it without implementing it is worse than staying
        silent — the promised keys do nothing and Tab stops behaving the way
        the reader was told it would. That comment named OSO-589 as where the
        model would be decided. This is it (OSO-641).
      */}
      {popover && (
        <div
          data-testid="action-menu-panel"
          ref={panelRef}
          id={panelId}
          role="menu"
          aria-labelledby={triggerId}
          className={cn(
            // Clipped to its rounded border, with no gap above the first row
            // or below the last: a highlighted row fills to the border, and
            // never over it.
            "bg-surface rounded-xl shadow-lg border border-border overflow-hidden z-50",
            inDropdown ? "fixed" : `absolute ${align === "right" ? "right-0" : "left-0"}`,
            s.panel,
            /**
             * THE CALLER'S CLASSES GO BEFORE THE FLIP'S, and that order is the
             * whole of this comment.
             *
             * `cn` is `twMerge`: within one Tailwind group the LAST class
             * wins. `panelClassName` therefore has to sit after `s.panel` — a
             * caller whose trigger is not a ⋮ overrides the size's `top-7`/
             * `top-8`, which is what `GroupHeader`'s pill does with
             * `top-full`. But it must sit BEFORE the flip, or it overrides
             * that too: `top-full` beat `top-auto` and left the panel with
             * `top-full bottom-full`, and an absolutely positioned box with
             * both offsets set stretches from the trigger to the top of its
             * containing block — a tall empty panel with the rows squashed
             * into it. That was unreachable while the flip only fired at the
             * window's edge; clipper-aware placement made it ordinary.
             *
             * `top-auto` is also what lets twMerge drop whichever `top-*` won
             * above, so the flip states it explicitly rather than relying on
             * there being nothing to displace.
             */
            panelClassName,
            above && "top-auto bottom-full mb-1",
          )}
          // A translation rather than an offset on `top`/`left`: it leaves the
          // class-driven anchoring above as the one thing that decides where
          // the panel nominally sits, so a panel that collides with nothing is
          // rendered exactly as it was before any of this existed.
          style={
            inDropdown
              ? // Until measured (before paint), at its static place under the trigger.
                // `contain`: scrolling past its end must not scroll the list under it, which closes it.
                fixedAt ? { ...fixedAt, overflowY: "auto", overscrollBehavior: "contain" } : undefined
              : nudge.x || nudge.y
                ? { transform: `translate(${nudge.x}px, ${nudge.y}px)` }
                : undefined
          }
        >
          {header && (
            <div aria-hidden="true">
              <DropdownHeader title={header} />
            </div>
          )}
          <ActionMenuContext.Provider value={{ dismiss, size }}>
            {children}
          </ActionMenuContext.Provider>
        </div>
      )}

      {/* A header is seen in the drawer as in the panel; without one the
          drawer is named by the trigger's words, for a screen reader only. */}
      {inDrawer && (
        <Drawer open={open} onClose={close} title={header ?? label} titleHidden={!header} onShown={focusLanding} onGone={drawerGone}>
          {/* The keys are answered here: nothing in the drawer bubbles out to
              the wrapper (see `Drawer`). */}
          <div
            data-testid="action-menu-panel"
            ref={panelRef}
            id={panelId}
            role="menu"
            aria-labelledby={triggerId}
            // Reachable by script only, as a menu's panel is: focus is on its rows.
            tabIndex={-1}
            onKeyDown={handleKeyDown}
          >
            <ActionMenuContext.Provider value={{ dismiss, size: "drawer" }}>
              {children}
            </ActionMenuContext.Provider>
          </div>
        </Drawer>
      )}

    </div>
  );
}

/**
 * A row that states something instead of doing it — "Anmeldt ✓", where the
 * action has already been taken and the row is now its own receipt. It exists
 * so that row does not hand-write the size's padding a second time, which is
 * exactly how the four paddings this component replaces came about.
 */
export function ActionMenuNote({ children }: { children: ReactNode }) {
  const ctx = useContext(ActionMenuContext);
  if (!ctx) {
    throw new Error("ActionMenuNote must be rendered inside an ActionMenu");
  }
  return (
    <span
      /**
       * A DISABLED `menuitem`, not `role="none"`.
       *
       * Both keep it unselectable, and only one keeps it AUDIBLE. Now that the
       * panel is a real `menu`, a screen reader walks it in application mode
       * and visits `menuitem`s only — so `role="none"` would silently drop
       * "Anmeldt ✓", which is the receipt telling somebody their report is
       * already filed. `aria-disabled` also keeps it out of `items()`, whose
       * selector excludes it, so the arrow keys still skip it.
       */
      role="menuitem"
      aria-disabled="true"
      className={cn(
        "block text-sm text-subtle-foreground",
        SIZES[ctx.size].item,
      )}
    >
      {children}
    </span>
  );
}

/**
 * A LINE BETWEEN ROWS — the membership menu's, above "Forlad gruppen"
 * (OSO-1818): the way out set apart from what you do while you stay.
 * A `separator`, so a screen reader hears the break too; no `data-menu-item`,
 * so the arrow keys pass over it.
 */
export function ActionMenuSeparator() {
  const ctx = useContext(ActionMenuContext);
  if (!ctx) {
    throw new Error("ActionMenuSeparator must be rendered inside an ActionMenu");
  }
  return <div role="separator" className="my-1 border-t border-border forced-colors:border-[color:CanvasText]" />;
}

export interface ActionMenuItemProps {
  onSelect: () => void;
  /** Red text and a red hover — deleting, leaving, blocking. */
  destructive?: boolean;
  disabled?: boolean;
  /**
   * Keep the menu open after this row is chosen.
   *
   * One user: the document page's copy-link row (the post card's "Link til
   * opslag" was one until OSO-882 made it open the post). Its handler closes
   * the menu only when the copy SUCCEEDED, because on failure the row itself
   * becomes "Kunne ikke kopiere" — auto-closing would take the message away
   * before it could be read.
   *
   */
  keepOpen?: boolean;
  /**
   * A row that is ON or OFF rather than an action ("Kun offentlige" in
   * Udforsk grupper's order, OSO-1430): a `menuitemcheckbox` whose
   * `aria-checked` says which, so a screen reader reads the state with the
   * name. The row draws its own mark; the state is not only its colour.
   */
  checked?: boolean;
  /** Where focus lands when the menu comes back to this row's step (`view`). */
  landing?: boolean;
  /** Extra classes for a row drawn apart from the rest, e.g. a setting under the actions. */
  className?: string;
  children: ReactNode;
}

export function ActionMenuItem({
  onSelect,
  destructive,
  disabled,
  keepOpen,
  checked,
  landing,
  className,
  children,
}: ActionMenuItemProps) {
  const ctx = useContext(ActionMenuContext);
  if (!ctx) {
    throw new Error("ActionMenuItem must be rendered inside an ActionMenu");
  }
  const { dismiss, size } = ctx;

  return (
    <button
      type="button"
      role={checked === undefined ? "menuitem" : "menuitemcheckbox"}
      aria-checked={checked}
      data-landing={landing || undefined}
      /**
       * ROVING, so the panel is one stop rather than five. The arrow keys in
       * `ActionMenu` move focus between these; Tab does not walk them, which
       * is the half of the contract `role="menu"` promises and OSO-614
       * refused to promise without.
       */
      tabIndex={-1}
      disabled={disabled}
      data-menu-item
      onClick={() => {
        // `onSelect` first: it may open a dialog, and that dialog records
        // whatever holds focus when it mounts as the place to return to. The
        // trigger is the right answer there; `document.body` is not.
        onSelect();
        if (!keepOpen) dismiss();
      }}
      className={cn(
        // Keyboard focus is a 2px outline in every theme, drawn inside the row
        // where the panel cannot cut it off.
        "w-full text-left text-sm transition-colors disabled:opacity-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary",
        // In Windows high contrast the hover tint is thrown away, so the row
        // under the pointer, pressed or reached with the keys takes the
        // selection colours. The focused one also keeps its outline, in the
        // selection's text colour (`globals.css`), so the keys' row is told
        // apart from the pointer's. Keeping the fill stops the mode
        // repainting what is inside, so the inside follows the selection's
        // colours as in `CHOSEN_FILL`, from the same list (`SELECTION_FILL`):
        // no ground or shadow of its own, edges in its text colour (a tick
        // box: the tick when on, an empty outline when off). A row that cannot be chosen stays grey, at full strength
        // so the grey alone says so, and does not light up.
        SELECTION_FILL.hover,
        SELECTION_FILL.active,
        SELECTION_FILL.focusVisible,
        "forced-colors:disabled:opacity-100 forced-colors:disabled:text-[color:GrayText] forced-colors:disabled:**:text-[color:GrayText]",
        SIZES[size].item,
        destructive
          ? "text-destructive hover:bg-destructive-muted"
          // gray-100 under the pointer in light mode: gray-50 (`surface-2`)
          // on a white panel all but vanished. The same in every dropdown.
          : "text-foreground hover:bg-muted",
        className,
      )}
    >
      {children}
    </button>
  );
}
