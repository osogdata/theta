"use client";

import { OUTLINE_ICON_BUTTON } from "./GroupNotificationBell";
import { cn } from "./ui/cn";

/**
 * "EDIT THIS" — a bordered 36px square with a pen on paper, at the top right
 * of the card it edits: the event's card, Detaljer and Grupper, and your own
 * profile card. `label` is its name and tooltip; `className` merges over the
 * square (the profile's is 44px, beside its share button).
 */
export function EditButton({ label, onClick, className }: { label: string; onClick: () => void; className?: string }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} className={cn(OUTLINE_ICON_BUTTON, className)}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
        <path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z" />
      </svg>
    </button>
  );
}
