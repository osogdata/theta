"use client";

import Link from "next/link";
import type { components } from "@theta/api-client";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/verifiedName";
import { BadgePopover } from "./BadgePopover";
import { BUTTON_EDGE } from "./ui/forcedColors";
import { cn } from "./ui/cn";

type VerifiedName = components["schemas"]["VerifiedName"];

/** Where every badge's "Læs mere" goes: the user guide's part on verification. */
export const VERIFICATION_GUIDE = "/om/brugervejledning#verificering";

/** Lucide `id-card` (ISC), drawn as `HeaderIcons` draws its icons. */
export function IdCardIcon({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M16 10h2" />
      <path d="M16 14h2" />
      <path d="M6.17 15a3 3 0 0 1 5.66 0" />
      <circle cx="9" cy="11" r="2" />
      <rect x="2" y="5" width="20" height="14" rx="2" />
    </svg>
  );
}

/**
 * Lucide `badge-check` (ISC): the small BLUE CHECK beside a confirmed name.
 * A seal, not the green circle of "Bekræftet person", so the two differ in
 * shape as well as colour.
 */
export function BadgeCheckIcon({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}

/** The popover's "Læs mere", the same in every badge. */
export function ReadMore() {
  const t = useT(m);
  return (
    <Link href={VERIFICATION_GUIDE} className="mt-2 inline-block text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
      {t.readMore}
    </Link>
  );
}

/**
 * "NAVN BEKRÆFTET" BESIDE A NAME (tier 2): a small blue check wherever a
 * person's name is shown, from `UserSummary.nameVerified`. A button named
 * "Navn bekræftet"; pressed, it says what the badge promises. The full legal
 * name is NOT here: only the profile and the hover card show it
 * (`NameConfirmedPill`).
 */
export function NameBadge({ nameVerified, className }: { nameVerified: boolean | undefined; className?: string }) {
  const t = useT(m);
  if (!nameVerified) return null;
  return (
    <BadgePopover
      className={cn("shrink-0", className)}
      label={t.nameConfirmed}
      tooltip={t.nameConfirmed}
      buttonClassName={cn(
        "inline-flex items-center justify-center rounded p-0.5 text-info hover:bg-info-muted",
        "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
        BUTTON_EDGE,
      )}
      panel={
        <>
          <span className="flex items-center gap-1.5 font-semibold">
            <BadgeCheckIcon className="text-info" />
            {t.nameConfirmed}
          </span>
          <span className="mt-1 block text-muted-foreground">{t.namePromise}</span>
          <ReadMore />
        </>
      }
    >
      <BadgeCheckIcon />
    </BadgePopover>
  );
}

/**
 * "Navn bekræftet" as a pill, on the profile and its hover card: the promise,
 * where the name came from, and the FULL legal name, which is shown nowhere
 * else.
 */
export function NameConfirmedPill({ verifiedName, className }: { verifiedName: VerifiedName | null | undefined; className?: string }) {
  const t = useT(m);
  if (!verifiedName) return null;
  const source = verifiedName.source === "mitid" ? t.nameSourceMitid : t.nameSourceTheta;
  return (
    <BadgePopover
      className={className}
      tooltip={source}
      tooltipDescribes
      buttonClassName={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-info-border bg-info-muted px-2.5 py-1 text-xs font-medium text-info-muted-foreground",
        "hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
      )}
      panel={
        <>
          <span className="flex items-center gap-1.5 font-semibold">
            <IdCardIcon className="text-info" />
            {t.nameConfirmed}
          </span>
          <span className="mt-1 block text-muted-foreground">{t.namePromise}</span>
          <span className="mt-1 block text-muted-foreground">{source}</span>
          <span className="mt-1 block font-medium">{t.fullName(verifiedName.legalName)}</span>
          <ReadMore />
        </>
      }
    >
      <IdCardIcon size={12} />
      {t.nameConfirmed}
    </BadgePopover>
  );
}

/**
 * The same blue check, NOT a button: for a name inside something that is
 * already one control (a picker's option, a chip, a search hit's link), where
 * a button inside would be a control in a control. Its words are read out as
 * part of that control's name.
 */
export function NameBadgeMark({ nameVerified, className }: { nameVerified: boolean | undefined; className?: string }) {
  const t = useT(m);
  if (!nameVerified) return null;
  return (
    <span className={cn("inline-flex shrink-0 items-center text-info", className)}>
      <BadgeCheckIcon />
      <span className="sr-only">{t.nameConfirmedSpoken}</span>
    </span>
  );
}
