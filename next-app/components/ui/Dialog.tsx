"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useModalSurface } from "@/lib/hooks/useModalSurface";
import { ESCAPE_LAYER } from "@/lib/hooks/useEscapeLayer";
import { drawerIsUp, drawerState, subscribeToDrawer } from "@/lib/drawer";
import { useT } from "@/lib/i18n/client";
import common from "@/lib/i18n/messages/common";
import { cn } from "./cn";
import { OverlayScrollArea, PANEL_INSET } from "./OverlayScrollArea";

/**
 * What a dialog owes a keyboard — focus in, Tab trapped, Escape, focus
 * restored (OSO-402). That contract now lives in `useModalSurface`
 * (`lib/hooks/useModalSurface.ts`), because two surfaces that are modal but
 * are not centred boxes need it too: the mobile navigation drawer and the
 * emoji bottom sheet (OSO-638). This file is what remains — the centred panel,
 * its backdrop, and the title registry below.
 */

/**
 * Only the top-most surface answers the keyboard. Dialogs no longer stack on
 * each other — one opened inside another is that dialog's next step (see
 * `DialogRootContext`) — but a dialog can still open over other layers (the
 * lightbox, the phone's drawer, the verification sheet over a dialog), and
 * without an order one Escape closes both while the trap underneath fights
 * the one on top for the caret.
 *
 * The stack that decides it is no longer private to this file. It used to be an
 * `openDialogs` array here, right for two dialogs and blind to the lightbox and
 * the chat dock, which own document-level Escape listeners of their own.
 * `lib/hooks/useEscapeLayer.ts` is the same idea with those in it — including
 * the rule this file established, that a dialog whose panel contains another
 * layer's panel is underneath it, because React flushes passive effects
 * child-first and mount order alone would name the outer one.
 *
 * The focus trap did not widen with it. Escape asks "is anything drawn over
 * me"; Tab asks "is another *modal* thing over me", and the answers differ
 * because most of what can be drawn over a dialog is not modal and traps
 * nothing. The hover card is the sharp edge: `z-[200]`, so resting the pointer
 * on an author name inside an open dialog makes it topmost, and a trap that
 * stood down for it would let the next Tab walk out into the page behind. So Tab
 * asks the narrower `"rank"` question, the `topmostDialogId()` this file owned.
 * Both questions are asked from `useModalSurface` now.
 */

/**
 * How `DialogTitle` tells the panel what to name itself with.
 *
 * The id is registered rather than assumed: a panel pointing `aria-labelledby`
 * at an id nothing rendered names itself with a dangling reference, worse for a
 * screen reader than no name at all — which is what a seventh caller with
 * neither a `DialogTitle` nor a `label` used to get. It also lets a
 * `DialogTitle` carrying its own `id` be the one the panel points at.
 */
interface DialogTitleRegistry {
  id: string;
  /** Returns the unregistering. Each id is kept with its owner (the dialog,
   *  or a step), and only the owner on show names the panel: a step without
   *  a description is not described by the hidden dialog under it. */
  register: (id: string) => () => void;
  /** The same for `DialogDescription` and `aria-describedby`. */
  descriptionId: string;
  registerDescription: (id: string) => () => void;
}
const DialogTitleIdContext = createContext<
  (DialogTitleRegistry & { registerAs: (owner: string) => Pick<DialogTitleRegistry, "register" | "registerDescription"> }) | undefined
>(undefined);
type Registered = { id: string; owner: string };
const ROOT_OWNER = "root";

/**
 * True inside a `Dialog`. The panel eases its own size, so a part that eases
 * its height elsewhere (`InvitePerson`'s answer) stands down in one: two
 * easings, one inside the other, chase each other.
 */
export function useInsideDialog(): boolean {
  return useContext(DialogTitleIdContext) !== undefined;
}

/**
 * ONE DIALOG AT A TIME (Figma, 2026-12-03). A `Dialog` opened from inside an
 * open one — the QR code from "Inviter til gruppen", "Kassér opslaget?" from
 * the composer — is not drawn over it: it becomes the open panel's next STEP.
 * Its content takes the panel's place (the panel eases to its size), its
 * header gets the ‹ back, and closing it — the ‹, Escape, its own buttons —
 * brings the dialog before it back as it was: nothing underneath unmounts.
 * The ✕ still closes the whole dialog.
 *
 * Nothing changes for the caller: the same `<Dialog open onClose>` works on a
 * page and inside a dialog. It must be rendered INSIDE the outer `Dialog`
 * (its children, however deep), not beside it — that is how it finds it.
 */
interface DialogStepEntry {
  id: string;
  onClose?: () => void;
  className?: string;
  label?: string;
}
interface DialogRootContextValue {
  slot: HTMLDivElement | null;
  topId: string | undefined;
  setStep: (id: string, entry: DialogStepEntry | null) => void;
  close?: () => void;
}
const DialogRootContext = createContext<DialogRootContextValue | undefined>(undefined);

/** What a step's header needs: its own way back, and the whole dialog's ✕. */
const DialogStepContext = createContext<{ back?: () => void; close?: () => void } | undefined>(undefined);

export interface DialogProps {
  open: boolean;
  onClose?: () => void;
  children: ReactNode;
  className?: string;
  /** "center" (default) vertically centers; "top" pins near the top with
   *  some padding, for a dialog opened from deep in a scrolled page. */
  align?: "center" | "top";
  /** The dialog's accessible name when it renders no `DialogTitle` — a
   *  dialog that announces itself as nothing but "dialog" tells a screen
   *  reader user only that they are stuck. */
  label?: string;
}

/**
 * Modal shell with a dimmed backdrop. Controlled via `open`; clicking the
 * backdrop or pressing Escape calls `onClose`. Compose with the Dialog* parts.
 * Inside another open `Dialog` it is that dialog's next step instead (above).
 */
export function Dialog(props: DialogProps) {
  const root = useContext(DialogRootContext);
  // Opened from the phone's drawer (the emoji drawer's Perleplade, over the
  // composer) it is its own dialog over that drawer: as a step it would be
  // drawn in the panel under it. Asked as it opens; nothing is drawn while it
  // is closed, so changing kind then loses nothing.
  const [fromDrawer, setFromDrawer] = useState(() => root !== undefined && props.open && drawerIsUp());
  const [wasOpen, setWasOpen] = useState(props.open);
  if (props.open !== wasOpen) {
    setWasOpen(props.open);
    if (props.open) setFromDrawer(root !== undefined && drawerIsUp());
  }
  return root && !fromDrawer ? <DialogStep {...props} root={root} /> : <DialogRoot {...props} />;
}

function DialogRoot({
  open,
  onClose,
  children,
  className,
  align = "center",
  label,
}: DialogProps) {
  /**
   * OVER THE DRAWER, when it opens while the phone's drawer is up (OSO-1532):
   * something a row in the drawer opens — the emoji picker's Perleplade — is
   * drawn above it and answers Escape and Tab first. A dialog that was open
   * before the drawer stays under it. Which drawer is noted as it opens, and
   * it stays over only that one: once it is gone — a row that opens a dialog
   * closes its drawer — the dialog drops back to every dialog's layer, under
   * whatever drawer comes next.
   */
  const [over, setOver] = useState<string | null>(null);
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    setOver(open && drawerIsUp() ? (drawerState().shown?.id ?? null) : null);
  }
  const drawer = useSyncExternalStore(subscribeToDrawer, drawerState, drawerState);
  const overDrawer = over != null && drawer.shown?.id === over;
  const [steps, setSteps] = useState<DialogStepEntry[]>([]);
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const top = steps.at(-1);
  const setStep = useCallback((id: string, entry: DialogStepEntry | null) => {
    setSteps((prev) => {
      if (!entry) return prev.filter((step) => step.id !== id);
      const at = prev.findIndex((step) => step.id === id);
      if (at === -1) return [...prev, entry];
      const next = prev.slice();
      next[at] = entry;
      return next;
    });
  }, []);
  const rootValue = useMemo(
    () => ({ slot, topId: top?.id, setStep, close: onClose }),
    [slot, top?.id, setStep, onClose],
  );
  const panelRef = useModalSurface<HTMLDivElement>({
    open,
    // Escape steps back one step; on the dialog itself it closes it.
    onClose: top ? top.onClose : onClose,
    layer: overDrawer ? ESCAPE_LAYER.overDrawer : ESCAPE_LAYER.dialog,
  });
  useEaseSize(panelRef, open);
  const titleId = useId();
  const descriptionId = useId();

  // Set by whichever `DialogTitle` actually rendered — `undefined` while none
  // has, which is what keeps `aria-labelledby` off a dialog that has no title
  // to point at. See `DialogTitleIdContext`.
  const [titles, setTitles] = useState<Registered[]>([]);
  const [descriptions, setDescriptions] = useState<Registered[]>([]);
  const registerAs = useCallback(
    (owner: string) => ({
      register: (id: string) => {
        const entry = { id, owner };
        setTitles((prev) => [...prev, entry]);
        return () => setTitles((prev) => prev.filter((other) => other !== entry));
      },
      registerDescription: (id: string) => {
        const entry = { id, owner };
        setDescriptions((prev) => [...prev, entry]);
        return () => setDescriptions((prev) => prev.filter((other) => other !== entry));
      },
    }),
    [],
  );
  const showing = top?.id ?? ROOT_OWNER;
  const titledBy = titles.findLast((entry) => entry.owner === showing)?.id;
  const describedBy = descriptions.findLast((entry) => entry.owner === showing)?.id;
  const named = top ? top.label : label;
  const titleRegistry = useMemo(
    () => ({ id: titleId, descriptionId, ...registerAs(ROOT_OWNER), registerAs }),
    [titleId, descriptionId, registerAs],
  );

  if (!open) return null;
  return (
    <div
      className={cn(
        "fixed inset-0 flex justify-center p-4",
        overDrawer ? "z-[160]" : "z-50",
        align === "top" ? "items-start pt-24" : "items-center",
        // A short screen (a phone on its side): the panel is the page, top to bottom.
        "short:items-stretch short:p-0",
      )}
    >
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- backdrop; Escape closes the dialog (useModalSurface) */}
      <div
        className="absolute inset-0 bg-black/50 animate-fade-in"
        onClick={onClose}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={named}
        aria-labelledby={named ? undefined : titledBy}
        aria-describedby={describedBy}
        // The panel itself is the focus of last resort, for a dialog whose
        // content is pure prose. Not a Tab stop — `focusablesIn` skips -1.
        tabIndex={-1}
        className={cn(
          // BOUNDED, AND THE BODY IS WHAT SCROLLS. The panel had neither a
          // height limit nor an overflow rule, so a dialog taller than the
          // viewport simply overflowed a `fixed inset-0` container and was
          // clipped with nothing to scroll — the bot transcript hit this on
          // any phone, where the reader could see the first few turns and had
          // no way to reach the rest.
          //
          // `100dvh` rather than `100vh` because mobile browsers shrink the
          // visible area as their own chrome appears, and `vh` keeps measuring
          // the larger one — the exact bottom slice that was unreachable.
          // `2rem` is the wrapper's `p-4` on both edges. `flex flex-col` with
          // `min-h-0` on the body (see DialogBody) is what makes the header
          // and footer hold still while the middle scrolls, rather than the
          // whole panel scrolling its own title out of view.
          "relative z-10 flex max-h-[calc(100dvh-2rem)] w-full max-w-md flex-col bg-surface border border-border rounded-card shadow-xl animate-fade-in outline-none",
          // While it eases to a new size (`useEaseSize`), what does not fit yet is clipped.
          "data-[easing]:overflow-clip",
          // A top-aligned panel starts 6rem down (`pt-24`): that room comes off its
          // height too, or its footer hangs below a short window (200% zoom), out of reach.
          align === "top" && "max-h-[calc(100dvh-7rem)]",
          // A SHORT SCREEN (a phone on its side, `short:`): a header, a body
          // and a footer that each hold still leave the body a line, or none,
          // and a scroll there reached the page behind. Here the panel is the
          // whole screen's height and scrolls whole — title, fields and buttons
          // — and never hands the scroll on (Thea, 2026-11-25; WCAG 1.3.4).
          // At least 42rem wide there (a minimum, so a caller's wider panel stays wide).
          "short:max-h-dvh short:min-w-[min(42rem,100%)] short:overflow-y-auto short:overscroll-contain short:rounded-none short:border-y-0",
          // A step's width, if it has one of its own.
          top?.className ?? className,
        )}
      >
        <DialogTitleIdContext.Provider value={titleRegistry}>
          <DialogRootContext.Provider value={rootValue}>
            {/* A dialog of its own, not the step of one it was opened inside. */}
            <DialogStepContext.Provider value={undefined}>
              {/* Out of sight while a step stands in its place, not unmounted:
                  what was typed is still there on the way back. */}
              <div hidden={!!top} className={top ? "hidden" : "contents"}>{children}</div>
            </DialogStepContext.Provider>
          </DialogRootContext.Provider>
          <div ref={setSlot} className="contents" />
        </DialogTitleIdContext.Provider>
      </div>
    </div>
  );
}

/**
 * A `Dialog` inside an open one: drawn in that panel's place (see
 * `DialogRootContext`). Focus goes to its first control (the ‹) as it opens
 * and back to what opened it as it closes, as a dialog's would.
 */
function DialogStep({
  open,
  onClose,
  children,
  className,
  label,
  root,
}: DialogProps & { root: DialogRootContextValue }) {
  const id = useId();
  const { setStep, slot, topId } = root;
  const box = useRef<HTMLDivElement>(null);
  // Read when it closes, not a dependency: the panel's slot arrives a render
  // after the step, and re-running the effect below would unregister it.
  const slotRef = useRef(slot);
  useLayoutEffect(() => {
    slotRef.current = slot;
  }, [slot]);
  useLayoutEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    return () => {
      setStep(id, null);
      requestAnimationFrame(() => {
        // Back to what opened it; with nothing to go back to, the panel, so
        // the keyboard is still in the dialog (Escape, Tab).
        const panel = slotRef.current?.closest<HTMLElement>('[role="dialog"]');
        const back = opener?.isConnected && opener !== document.body ? opener : panel;
        back?.focus();
      });
    };
  }, [open, id, setStep]);
  useLayoutEffect(() => {
    if (open) setStep(id, { id, onClose, className, label });
  }, [open, id, onClose, className, label, setStep]);
  const shown = open && topId === id;
  useEffect(() => {
    if (!shown) return;
    // A field that focused itself (autoFocus) keeps it, as in a dialog.
    if (box.current?.contains(document.activeElement)) return;
    const first = box.current?.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
    );
    first?.focus();
  }, [shown]);
  const step = useMemo(() => ({ back: onClose, close: root.close }), [onClose, root.close]);
  // Its own title and description ids, registered with the panel's.
  const outer = useContext(DialogTitleIdContext);
  const titleId = useId();
  const descriptionId = useId();
  const registry = useMemo(
    () => outer && { ...outer, id: titleId, descriptionId, ...outer.registerAs(id) },
    [outer, titleId, descriptionId, id],
  );
  if (!open || !slot) return null;
  return createPortal(
    <div ref={box} hidden={!shown} className={shown ? "contents" : "hidden"}>
      <DialogTitleIdContext.Provider value={registry}>
        <DialogStepContext.Provider value={step}>{children}</DialogStepContext.Provider>
      </DialogTitleIdContext.Provider>
    </div>,
    slot,
  );
}

/**
 * THE TOP OF A DIALOG (Figma "Modal component", 2026-12-03): no rule under
 * it, the title in the small grey `Label/Title` type, and the ✕ and the ‹ as
 * 44px round targets in the panel's corners — 16px in from its edges, the
 * glyphs centred on the title's line. They are placed on the panel, not in
 * the row, so a title, a logo or nothing at all can stand there.
 *
 * The title runs the panel's whole width below its first line: a float the
 * size of the ✕'s reach keeps only that line clear of it (and of the ‹).
 *
 * `onBack` is the way back to where this dialog was before it turned into
 * this step (see `DialogRootContext`): one dialog changes, never a second one
 * over it.
 *
 * Without either, the row is the caller's (an experiment's own close
 * button): `className` styles it, and the children are its direct children.
 */
export function DialogHeader({
  className,
  onClose,
  onBack,
  backLabel,
  closeDisabled,
  asStep,
  children,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  onClose?: () => void;
  /** The ‹ in the left corner: back to the step before. */
  onBack?: () => void;
  /** The ‹'s name when "Tilbage" does not say where to ("Tilbage til MitID"). */
  backLabel?: string;
  /** Holds the ✕ while the dialog's action runs. */
  closeDisabled?: boolean;
  /**
   * As a step (see `DialogRootContext`), the ✕ closes the whole dialog and
   * `onClose` becomes the ‹. `"back"`: the ‹ alone — a "Kassér?" asked BY
   * closing the dialog, where a ✕ would only ask it again.
   */
  asStep?: "back";
}) {
  const tc = useT(common);
  const step = useContext(DialogStepContext);
  if (step) {
    onBack = onBack ?? onClose ?? step.back;
    onClose = asStep === "back" ? undefined : step.close;
  }
  if (!onClose && !onBack) {
    return (
      <div data-dialog-header="" className={cn("px-8 pt-6 pb-2 space-y-2", className)} {...props}>
        {children}
      </div>
    );
  }
  // WITH A ‹ (Figma, 2026-12-03): the top row holds the ‹ and the ✕ alone,
  // and the title steps down into the content as its heading (`Heading/
  // Section`), 8px over the body's first line.
  // `data-dialog-back` is what the body and the footer under it read for
  // their spacing; with no title it is an ordinary (empty) top row.
  if (onBack) {
    const titled = children != null && children !== false;
    return (
      <div
        {...(titled ? { "data-dialog-back": "" } : { "data-dialog-header": "" })}
        className={cn("relative px-8 pt-6", !titled && "pb-2", className)}
        {...props}
      >
        <div className="h-6" />
        {titled && (
          <div className="mt-6 break-words hyphens-auto [&_h2]:text-xl [&_h2]:leading-7 [&_h2]:text-foreground [&>*+*]:mt-2">
            {children}
          </div>
        )}
        <DialogCornerButton side="left" label={backLabel ?? tc.back} onClick={onBack} disabled={closeDisabled}>
          <path d="m15 18-6-6 6-6" />
        </DialogCornerButton>
        {onClose && (
          <DialogCornerButton side="right" label={tc.close} onClick={onClose} disabled={closeDisabled}>
            <path d="M18 6 6 18M6 6l12 12" />
          </DialogCornerButton>
        )}
      </div>
    );
  }
  return (
    <div data-dialog-header="" className={cn("relative px-8 pt-6 pb-2", className)} {...props}>
      <div className="min-h-6 break-words hyphens-auto [&>:not([data-float])+:not([data-float])]:mt-2">
        {onClose && <span data-float="" aria-hidden="true" className="float-right h-6 w-7" />}
        {children}
      </div>
      {onClose && (
        <DialogCornerButton side="right" label={tc.close} onClick={onClose} disabled={closeDisabled}>
          <path d="M18 6 6 18M6 6l12 12" />
        </DialogCornerButton>
      )}
    </div>
  );
}

/**
 * The ✕ and the ‹: a bare grey glyph (Lucide's `x` and `chevron-left`, at the
 * size Figma draws them) in a 44px round target, which shows itself on hover.
 * Focus is an inset outline, as `CloseButton`'s: Windows high contrast drops
 * box-shadows but repaints outlines.
 */
function DialogCornerButton({
  side,
  label,
  onClick,
  disabled,
  children,
}: {
  side: "left" | "right";
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "absolute top-4 size-11 flex items-center justify-center rounded-full text-subtle-foreground hover:text-foreground hover:bg-muted dark:hover:bg-white/15 transition-colors",
        side === "left" ? "left-4" : "right-4",
        "disabled:opacity-40 disabled:pointer-events-none forced-colors:disabled:text-[color:GrayText]",
        "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary forced-colors:focus-visible:outline-[color:Highlight]",
      )}
    >
      <svg
        width={side === "left" ? 24 : 20}
        height={side === "left" ? 24 : 20}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {children}
      </svg>
    </button>
  );
}

export function DialogTitle({ className, id, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  const registry = useContext(DialogTitleIdContext);
  const titleId = id ?? registry?.id;
  // A layout effect, so the panel is named before the browser paints it —
  // and unregistered on unmount, because a title rendered conditionally must
  // not leave the panel pointing at an id that is no longer in the document.
  useLayoutEffect(() => {
    if (!registry || !titleId) return;
    return registry.register(titleId);
  }, [registry, titleId]);
  return (
    // eslint-disable-next-line jsx-a11y/heading-has-content -- the text arrives as children through {...props}
    <h2
      id={titleId}
      // `Label/Title`: the dialog's name is a quiet label over its content.
      className={cn("text-base font-semibold leading-6 text-subtle-foreground", className)}
      {...props}
    />
  );
}

/**
 * Registered like the title, so the panel is described by it as it opens.
 * `as="div"` for a description that holds a list (who a switch removes).
 */
export function DialogDescription({
  className,
  id,
  as: Tag = "p",
  ...props
}: HTMLAttributes<HTMLElement> & { as?: "p" | "div" }) {
  const registry = useContext(DialogTitleIdContext);
  const descriptionId = id ?? registry?.descriptionId;
  useLayoutEffect(() => {
    if (!registry || !descriptionId) return;
    return registry.registerDescription(descriptionId);
  }, [registry, descriptionId]);
  return (
    <Tag
      id={descriptionId}
      // `Body/Small`, as the rest of a dialog's text.
      className={cn("text-sm font-normal text-foreground", className)}
      {...props}
    />
  );
}

export function DialogBody({
  className,
  scroll = true,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  /**
   * `false` for a short body with something that hangs past its edge — a
   * picker's suggestions. A box that scrolls clips everything drawn outside
   * it, whatever `overflow` its content asks for (OSO-971).
   */
  scroll?: boolean;
}) {
  // 24px below the top (the header's 8 and these 16), 24px above the footer.
  // A short dialog that asks one thing tucks its words closer (ConfirmDialog).
  if (!scroll) return <div className={cn("px-8 pt-4 pb-6 [[data-dialog-back]+&]:pt-2", className)} {...props} />;
  // `min-h-0` is load-bearing: a flex child's default `min-height: auto`
  // refuses to shrink below its content, so without it the body pushes the
  // panel past `max-h` and `overflow-y-auto` never has anything to do.
  // The site's scrollbar (OverlayScrollArea): its handle floats over the body
  // rather than taking a strip of its own, and stops short of the panel's
  // rounded corners.
  return (
    // Short screen: no scroll of its own; the whole panel scrolls (above).
    <OverlayScrollArea className="min-h-0 flex-1 short:flex-none" inset={PANEL_INSET}>
      <div className={cn("px-8 pt-4 pb-6 [[data-dialog-back]+*_&]:pt-2", className)} {...props} />
    </OverlayScrollArea>
  );
}

/**
 * The buttons at the bottom: no rule above them, and they share the panel's
 * width between them at 44px tall. A line of text there (an error, a note)
 * takes a row of its own. Straight after the header — a confirmation with no
 * body — it keeps the same 24px from the words above as after a body.
 */
export function DialogFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "px-8 pb-6 flex flex-wrap items-center gap-3 [[data-dialog-header]+&]:pt-4 [[data-dialog-back]+&]:pt-6",
        "[&>button]:flex-1 [&>a]:flex-1 [&>button]:min-h-11 [&>a]:min-h-11 [&>p]:basis-full",
        className,
      )}
      {...props}
    />
  );
}

/**
 * EASES THE PANEL TO ITS NEW SIZE. Content that grows or shrinks (an answer
 * under a field, a step that takes its place, a wider step) changes the
 * panel's size in one frame; this plays that change over 200ms instead.
 *
 * The ResizeObserver reports after layout and before paint, so the jump is
 * never drawn: the panel is animated from the size it had to the one it now
 * has. Changes while it moves are caught up when it lands. A size change that
 * comes from the window itself is not eased — a resize drag would stutter —
 * and with reduced motion nothing is.
 */
function useEaseSize(panelRef: RefObject<HTMLElement | null>, open: boolean) {
  useEffect(() => {
    const el = panelRef.current;
    if (!open || !el || typeof ResizeObserver === "undefined" || typeof el.animate !== "function") return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    let last = { w: el.offsetWidth, h: el.offsetHeight };
    let viewport = { w: window.innerWidth, h: window.innerHeight };
    let running: Animation | null = null;
    let closed = false;
    const ease = () => {
      if (closed) return;
      const now = { w: el.offsetWidth, h: el.offsetHeight };
      const from = last;
      last = now;
      const windowMoved = window.innerWidth !== viewport.w || window.innerHeight !== viewport.h;
      viewport = { w: window.innerWidth, h: window.innerHeight };
      if (windowMoved || reduce?.matches) return;
      if (Math.abs(from.w - now.w) < 1 && Math.abs(from.h - now.h) < 1) return;
      el.setAttribute("data-easing", "");
      running = el.animate(
        [
          { width: `${from.w}px`, height: `${from.h}px` },
          { width: `${now.w}px`, height: `${now.h}px` },
        ],
        { duration: 200, easing: "ease-out" },
      );
      running.onfinish = running.oncancel = () => {
        running = null;
        el.removeAttribute("data-easing");
        // What changed while it moved is eased now, from where it landed.
        ease();
      };
    };
    const observer = new ResizeObserver(() => {
      // Its own frames are reported too; those are not news.
      if (!running) ease();
    });
    observer.observe(el);
    return () => {
      closed = true;
      observer.disconnect();
      running?.cancel();
    };
  }, [panelRef, open]);
}
