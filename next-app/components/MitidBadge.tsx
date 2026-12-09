"use client";

import { useT } from "@/lib/i18n/client";
import gate from "@/lib/i18n/messages/verificationGate";
import { cn } from "./ui/cn";
import { ThetaMark } from "./ThetaMark";

const BADGE =
  "inline-flex items-center gap-1.5 whitespace-nowrap px-2.5 py-1 rounded-full bg-success-muted text-success-muted-foreground text-xs font-medium border border-havgroen-200 dark:border-havgroen-700";

/**
 * THE BADGE A VERIFIED PERSON WEARS (OSO-1577): "Verificeret person" when
 * they have it, otherwise "Verificeret af Theta" for somebody Theta verified
 * in a meeting, with Theta's own mark and not MitID's tick. MitID wins when a
 * person has both. Nothing for somebody with neither.
 */
export function VerifiedBadge({
  person,
  mitidLabel,
  className,
}: {
  person: { mitIdVerifiedAt?: string | null; thetaVerifiedAt?: string | null };
  /** The caller's own "Verificeret person", from the messages it already reads. */
  mitidLabel: string;
  className?: string;
}) {
  const t = useT(gate);
  if (person.mitIdVerifiedAt) return <MitidBadge label={mitidLabel} className={className} />;
  if (!person.thetaVerifiedAt) return null;
  return (
    <span className={cn(BADGE, className)}>
      {/* The words beside it say whose mark it is. */}
      <ThetaMark width={12} height={12} className="h-3 w-3" />
      {t.verifiedByTheta}
    </span>
  );
}

/**
 * "Verificeret person" — the profile's badge, and the same one on its
 * hover card and on a requester's row under an event's "Anmodninger"
 * (OSO-1340). The label is the caller's, from the messages it already reads.
 */
export function MitidBadge({ label, className }: { label: string; className?: string }) {
  return (
    <span
      className={cn(BADGE, className)}
    >
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <polyline points="20 6 9 17 4 12" />
      </svg>
      {label}
    </span>
  );
}
