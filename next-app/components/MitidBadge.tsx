"use client";

import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/verifiedName";
import { BadgePopover } from "./BadgePopover";
import type { components } from "@theta/api-client";
import { NameConfirmedPill, ReadMore } from "./NameBadge";
import { cn } from "./ui/cn";

const BADGE =
  "inline-flex items-center gap-1.5 whitespace-nowrap px-2.5 py-1 rounded-full bg-success-muted text-success-muted-foreground text-xs font-medium border border-havgroen-200 dark:border-havgroen-700 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

function Check({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

/**
 * THE BADGE A VERIFIED PERSON WEARS (tier 1): one green "Bekræftet person"
 * for MitID and for Theta's own verification alike (OSO-1577 had a separate
 * "Verificeret af Theta"). Where it came from is in its tooltip and its
 * popover: "Verificeret med MitID", or "Verificeret af Theta" for somebody
 * verified in a meeting. MitID wins when a person has both. Nothing for
 * somebody with neither.
 *
 * Whether their NAME is confirmed is the other badge (`NameConfirmedPill`).
 */
export function VerifiedBadge({
  person,
  className,
}: {
  person: { mitIdVerifiedAt?: string | null; thetaVerifiedAt?: string | null };
  className?: string;
}) {
  const t = useT(m);
  if (!person.mitIdVerifiedAt && !person.thetaVerifiedAt) return null;
  const source = person.mitIdVerifiedAt ? t.verifiedWithMitid : t.verifiedByTheta;
  return (
    <BadgePopover
      className={className}
      // What it means and what it does not, then where it came from.
      tooltip={`${t.personPromise} ${source}.`}
      tooltipDescribes
      tooltipWraps
      buttonClassName={BADGE}
      panel={
        <>
          <span className="flex items-center gap-1.5 font-semibold">
            <Check size={14} />
            {t.verifiedPerson}
          </span>
          <span className="mt-1 block text-muted-foreground">{t.personPromise}</span>
          <span className="mt-1 block text-muted-foreground">{source}.</span>
          <ReadMore />
        </>
      }
    >
      <Check />
      {t.verifiedPerson}
    </BadgePopover>
  );
}

/** Both badges in a row, as the profile and its hover card show them. */
export function VerificationBadges({
  person,
  className,
}: {
  person: {
    mitIdVerifiedAt?: string | null;
    thetaVerifiedAt?: string | null;
    verifiedName?: components["schemas"]["VerifiedNameBadge"] | null;
  };
  className?: string;
}) {
  if (!person.mitIdVerifiedAt && !person.thetaVerifiedAt && !person.verifiedName) return null;
  return (
    <span className={cn("flex flex-wrap items-center gap-1.5", className)}>
      <VerifiedBadge person={person} />
      <NameConfirmedPill verifiedName={person.verifiedName ?? null} />
    </span>
  );
}
