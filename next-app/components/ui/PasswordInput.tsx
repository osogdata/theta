"use client";

import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type InputHTMLAttributes } from "react";
import { flushSync } from "react-dom";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/auth";
import { Input } from "./Input";
import { cn } from "./cn";

/**
 * A PASSWORD FIELD WITH AN EYE at its right end: tap it to see what you typed,
 * tap again to hide it. The icon itself says which state it is in (an open eye
 * shows, a struck-through eye hides), not a colour. Its name stays "Vis
 * adgangskode" and `aria-pressed` says whether it is on: a screen reader
 * announces a pressed state changing, where a renamed button that already has
 * focus is often read out as nothing at all. Purple, the colour of
 * the form's links ("Jeg har glemt min adgangskode"), so it reads as clickable.
 *
 * The button keeps the caret in the field (no focus on mouse-down), and the
 * field keeps room for it on the right (`pr-11`) so long text never runs under
 * it. Edge's own reveal button is hidden, so there is only ever one eye.
 *
 * A browser puts the caret back at the START when a field's type changes, so
 * the next letter would land in front of the password. The selection is read
 * before the switch and put back after it — only while the field has focus,
 * since setting the selection of a field without it pulls up iOS's keyboard.
 *
 * SUBMITTED HIDDEN. A form sent while the password shows would hand the
 * browser a plain text field, whose value it may keep as ordinary form history
 * and offer again later. So the field turns back into a password field, before
 * the browser reads the form, whenever its form is submitted.
 */
export const PasswordInput = forwardRef<
  HTMLInputElement,
  Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & {
    /** The eye's name where a form has more than one password field: "Vis ny adgangskode". */
    revealLabel?: string;
  }
>(function PasswordInput({ className, revealLabel, ...props }, ref) {
  const t = useT(m);
  const [shown, setShown] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const caret = useRef<[number | null, number | null] | null>(null);
  useImperativeHandle(ref, () => field.current!);
  useEffect(() => {
    const form = field.current?.form;
    if (!form) return;
    // Capture, so it runs before the caller's own submit handler.
    const hide = () => flushSync(() => setShown(false));
    form.addEventListener("submit", hide, true);
    return () => form.removeEventListener("submit", hide, true);
  }, []);
  useLayoutEffect(() => {
    const el = field.current;
    if (!el || !caret.current) return;
    const [start, end] = caret.current;
    caret.current = null;
    el.setSelectionRange(start, end);
    // Chrome rebuilds the field's inner editor at the next layout and resets
    // the caret once more then, so it is put back again on the next frame.
    const frame = requestAnimationFrame(() => el.setSelectionRange(start, end));
    return () => cancelAnimationFrame(frame);
  }, [shown]);
  return (
    <div className="relative">
      <Input
        ref={field}
        type={shown ? "text" : "password"}
        className={cn(className, "pr-11 [&::-ms-reveal]:hidden")}
        {...props}
      />
      <button
        type="button"
        aria-label={revealLabel ?? t.showPassword}
        aria-pressed={shown}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          const el = field.current;
          caret.current = el && document.activeElement === el ? [el.selectionStart, el.selectionEnd] : null;
          setShown((v) => !v);
        }}
        // The whole right end is the target (44px wide, as tall as the field);
        // the focus ring is a circle round the eye, so it fits a field of any
        // height or corner.
        className="group absolute inset-y-0 right-0 w-11 flex items-center justify-center text-violet-500 hover:text-primary-muted-foreground transition-colors focus-visible:outline-none forced-colors:text-[color:ButtonText]"
      >
        <span className="flex size-8 items-center justify-center rounded-full group-focus-visible:outline-2 group-focus-visible:outline-primary forced-colors:group-focus-visible:outline-[color:Highlight]">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
            <circle cx="12" cy="12" r="3" />
            {shown && <path d="M3 3l18 18" />}
          </svg>
        </span>
      </button>
    </div>
  );
});
