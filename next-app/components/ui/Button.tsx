"use client";

import {
  Children,
  cloneElement,
  forwardRef,
  type ButtonHTMLAttributes,
  type ReactElement,
} from "react";
import { cn } from "./cn";
import { BUTTON_EDGE } from "./forcedColors";

// A filled variant is a button by its fill alone, which Windows high contrast
// throws away (it would read as a stray word): there it gets an edge.
/** A green action (Godkend, Markér som løst …): a pale fill under dark green in
 *  Lys, edged so it reads as a button, 7:1 in every look (OSO-1698). */
export const SUCCESS_BUTTON = `bg-success text-success-foreground border border-success-border hover:bg-success-hover ${BUTTON_EDGE}`;

const VARIANTS = {
  primary: `bg-primary-solid text-primary-solid-foreground hover:bg-primary-solid-hover ${BUTTON_EDGE}`,
  secondary:
    "bg-surface-2 text-foreground border border-border hover:bg-muted",
  // THE SECOND CHOICE, IN THE BRAND (Figma "Login screen tweaks", 2026-12-18:
  // "Ny på Theta? Opret konto"): a violet edge and violet words, as the app's
  // outline. The grey edge it had was hard to see as a button at all.
  outline: "border border-primary text-primary hover:bg-primary-muted",
  ghost: "text-foreground hover:bg-muted",
  destructive: `bg-destructive-solid text-destructive-foreground hover:bg-destructive-solid-hover ${BUTTON_EDGE}`,
} as const;

// A height to start from, not a ceiling: a label that wraps (larger text,
// a reader's own letter and line spacing, WCAG 1.4.12) makes the button
// taller instead of spilling out of it. One line looks as before.
const SIZES = {
  sm: "min-h-8 py-1 px-3 text-xs gap-1.5",
  md: "min-h-9 py-1.5 px-4 text-sm gap-2",
  lg: "min-h-11 py-2 px-6 text-base gap-2",
} as const;

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Visual style. `primary` is the brand (violet) action. */
  variant?: keyof typeof VARIANTS;
  /** Control height + padding. */
  size?: keyof typeof SIZES;
  /** Stretch to the width of the container. */
  fullWidth?: boolean;
  /**
   * Render the button's styling onto the single child element instead of a
   * `<button>` — for a `<Link>` that should look like a button. The child
   * keeps its own props; only the classes are merged (its `className` wins,
   * as it does for a plain Button).
   * Client components only: from a server component the child can arrive as a
   * lazy reference, which `Children.only` throws on. Use `ButtonLink` there.
   */
  asChild?: boolean;
}

/**
 * The standard action control. Token-based: theming and dark mode are
 * handled by the semantic colour tokens, never by `dark:` variants.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "primary",
    size = "md",
    fullWidth,
    asChild,
    className,
    type = "button",
    children,
    ...props
  },
  ref,
) {
  const classes = cn(
    "inline-flex items-center justify-center text-center rounded-control font-medium transition-colors select-none",
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
    "disabled:pointer-events-none disabled:opacity-50",
    VARIANTS[variant],
    SIZES[size],
    fullWidth && "w-full",
    className,
  );

  if (asChild) {
    // `type` is deliberately not forwarded: it is a <button> attribute and
    // would land on an <a>. Neither is `ref` — reading it here is a render-phase
    // ref access (react-hooks/refs), and the child can take its own. The child's
    // own props win over ours, and its className goes last so cn() resolves
    // conflicts in the caller's favour.
    const child = Children.only(children) as ReactElement<{ className?: string }>;
    return cloneElement(child, {
      ...props,
      ...child.props,
      className: cn(classes, child.props.className),
    });
  }

  return (
    <button ref={ref} type={type} className={classes} {...props}>
      {children}
    </button>
  );
});
