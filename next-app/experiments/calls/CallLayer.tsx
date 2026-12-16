"use client";

import type { MouseEvent, ReactNode } from "react";
import { ESCAPE_LAYER } from "@/lib/hooks/useEscapeLayer";
import { useModalSurface } from "@/lib/hooks/useModalSurface";
import { letterAvatarFallbackUrl } from "@/lib/avatar";
import { cn } from "@/components/ui/cn";

/** Who the other person is: a name and a picture URL (null = the letter avatar). */
export interface CallPeer {
  name: string;
  avatar: string | null;
}

/**
 * The full-screen layer of a call. `z-[161]`: one above the highest dialog
 * (`ui/Dialog` over a drawer, `z-[160]`). A modal dialog with focus held
 * inside; Escape is not the way out of a call, so it does nothing.
 */
export function CallLayer({
  label,
  children,
  onClick,
  onClose,
  className,
}: {
  label: string;
  children: ReactNode;
  onClick?: (e: MouseEvent<HTMLDivElement>) => void;
  /** Escape closes the layer; without it Escape does nothing (a call is not left by accident). */
  onClose?: () => void;
  className?: string;
}) {
  const ref = useModalSurface<HTMLDivElement>({ open: true, onClose, escape: onClose !== undefined, layer: ESCAPE_LAYER.overDrawer });
  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- any key press shows the chrome (useAutoHide); the controls are the real targets
    <div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      tabIndex={-1}
      onClick={onClick}
      className={cn("fixed inset-0 z-[161] overflow-hidden bg-black text-white outline-none", className)}
    >
      {children}
    </div>
  );
}

/** The other person's picture, blurred over black. */
export function BlurredAvatar({ peer }: { peer: CallPeer }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a blurred backdrop, not content
    <img
      src={peer.avatar ?? letterAvatarFallbackUrl(peer.name)}
      alt=""
      aria-hidden="true"
      className="absolute inset-0 size-full scale-110 object-cover opacity-60 blur-2xl"
    />
  );
}

/** A round picture, `size` px. */
export function CircleAvatar({ peer, size, className }: { peer: CallPeer; size: number; className?: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a face the server already sized
    <img
      src={peer.avatar ?? letterAvatarFallbackUrl(peer.name)}
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      style={{ width: size, height: size }}
      className={cn("shrink-0 rounded-full object-cover", className)}
    />
  );
}
