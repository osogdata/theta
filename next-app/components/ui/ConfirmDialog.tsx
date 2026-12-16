"use client";

import type { ReactNode } from "react";
import { Button } from "./Button";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogBody,
  DialogFooter,
} from "./Dialog";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/ui";

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  /** The dialog's aria-describedby, read once as it opens. A line that
   *  arrives later belongs in a live region inside it (see LeaveGroupFlow). */
  description?: ReactNode;
  confirmLabel?: string;
  /** A named way back, shown as a button beside the confirm one. Without
   *  it the ✕ is the only way back. */
  cancelLabel?: string;
  /** Red confirm button for a destructive action — the only kind this app
   *  currently asks "are you sure?" about. */
  variant?: "destructive" | "primary";
  /** Disables the buttons and the ✕ and swaps the confirm label while the action runs. */
  pending?: boolean;
  pendingLabel?: string;
  /** Holds the confirm button alone while the dialog's own content is still
   *  arriving; the way back stays open. */
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** Extra content between header and footer — a rule picker, an error line
   *  (OSO-663). Rendered in a `DialogBody` only when present, so the plain
   *  two-button confirm keeps its compact shape. */
  children?: ReactNode;
}

/**
 * The app's one "are you sure?" primitive, built on Dialog rather than
 * window.confirm/prompt — those are disallowed by the ratchet check
 * (see ratchets.json) because a native browser prompt can't be themed and
 * ignores dark mode.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel,
  variant = "destructive",
  pending = false,
  pendingLabel,
  confirmDisabled = false,
  onConfirm,
  onCancel,
  children,
}: ConfirmDialogProps) {
  const t = useT(m);
  return (
    <Dialog open={open} onClose={pending ? undefined : onCancel}>
      {/* Inside another dialog it is a step with the ‹ alone: the ✕ would
          close the dialog, and "Kassér?" is often what closing it asks. */}
      <DialogHeader onClose={onCancel} closeDisabled={pending} asStep="back">
        <DialogTitle>{title}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
      </DialogHeader>
      {/* A confirmation is one short question: its body sits close under it. */}
      {children && <DialogBody className="space-y-2 pt-0">{children}</DialogBody>}
      <DialogFooter>
        {/* "Annullér" is the ✕. A named way back ("Fortsæt med at skrive")
            is more than closing, so it keeps its button. */}
        {cancelLabel && (
          <Button variant="secondary" onClick={onCancel} disabled={pending}>
            {cancelLabel}
          </Button>
        )}
        <Button variant={variant} onClick={onConfirm} disabled={pending || confirmDisabled}>
          {pending ? (pendingLabel ?? t.pleaseWait) : (confirmLabel ?? t.confirm)}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
