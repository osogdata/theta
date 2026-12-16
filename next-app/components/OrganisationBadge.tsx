"use client";

import type { components } from "@theta/api-client";
import { Tooltip } from "./ui/Tooltip";
import { cn } from "./ui/cn";
import { useT } from "@/lib/i18n/client";
import vm from "@/lib/i18n/messages/organisationVouches";
import type { VouchedBy } from "@/lib/api/organisationVouches";
import m from "@/lib/i18n/messages/organisations";

type OrganisationFacts = components["schemas"]["OrganisationFacts"];

/**
 * Lucide `badge-check` (ISC), the seal #203 draws in blue beside a confirmed
 * name, here in the organisation's own colour (primary): the same promise
 * shape, "checked", told apart by colour and by its name.
 */
function SealCheck({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      <path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}

/**
 * THE ORGANISATION'S CHECK beside an author's name (backend drizzle/0215): an
 * organisation's account writes as itself, and a reader should not take it
 * for a person. The summary carries `isOrganisation` only when it is one.
 * Read out as "Organisation"; the tooltip says what it means.
 */
export function OrganisationBadge({ className = "" }: { className?: string }) {
  const t = useT(m);
  return (
    <Tooltip label={t.badgeTitle} decorative className={cn("shrink-0 align-middle", className)}>
      <span role="img" aria-label={t.badge} className="inline-flex items-center text-primary">
        <SealCheck />
      </span>
    </Tooltip>
  );
}

/**
 * THE HEADER AVATAR'S CORNER for an organisation's own account: a small
 * building, so whoever is signed in sees at a glance they act as the
 * organisation. Decorative; the menu's own label says who is signed in.
 */
export function OrganisationAvatarCorner() {
  return (
    <span
      aria-hidden="true"
      className="absolute -bottom-0.5 -right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-primary text-primary-foreground ring-2 ring-surface forced-colors:border forced-colors:border-[color:CanvasText]"
    >
      <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z" />
        <path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2" />
        <path d="M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2" />
        <path d="M10 6h4M10 10h4M10 14h4M10 18h4" />
      </svg>
    </span>
  );
}

/**
 * THE PROFILE'S AND THE HOVER CARD'S BLOCK: "Verificeret organisation" with
 * where it came from, then the official name and the CVR number. The display
 * name is the organisation's own choice; these two are what was checked.
 */
export function OrganisationFactsBlock({ facts, className }: { facts: OrganisationFacts; className?: string }) {
  const t = useT(m);
  return (
    <div className={cn("flex flex-col gap-1", className)}>
      {/* One chip: what was checked, then the checked facts themselves, set in monospace as a register's. */}
      <span
        className={cn(
          "inline-flex w-fit max-w-full flex-col gap-0.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium",
          facts.verified ? "border-primary-muted bg-primary-muted text-primary-muted-foreground" : "border-border bg-muted text-muted-foreground",
        )}
      >
        <span className="flex items-start gap-1.5">
          {/* Read-only for now (no two-step, or nobody verified behind it): no check. */}
          {facts.verified && <SealCheck size={12} className="mt-px shrink-0" />}
          <span>
            {facts.verified
              ? `${t.verifiedOrganisation} ${facts.verifiedBy === "mitidErhverv" ? t.viaErhverv : t.viaTheta}`
              : t.unverifiedOrganisation}
          </span>
        </span>
        <span className="font-mono font-normal wrap-anywhere">
          {facts.officialName}
          {facts.cvr && ` · ${t.cvr(facts.cvr)}`}
        </span>
      </span>
    </div>
  );
}

/**
 * "VERIFICERET AF <ORGANISATION>" (backend drizzle/0216, OSO-2344): the
 * organisations that vouch for a person. A plain chip per organisation, under
 * the name on the profile and the hover card. It says nothing about MitID:
 * the person's own badge does that.
 */
export function VouchedByBadges({ vouchedBy, className }: { vouchedBy: readonly VouchedBy[] | undefined; className?: string }) {
  const t = useT(vm);
  if (!vouchedBy || vouchedBy.length === 0) return null;
  return (
    <div className={cn("flex flex-wrap gap-1.5", className)}>
      {vouchedBy.map((o) => (
        <span
          key={o.id}
          className="inline-flex w-fit max-w-full items-center gap-1.5 rounded-full border border-border bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground"
        >
          <SealCheck size={12} className="shrink-0" />
          <span className="wrap-anywhere">{t.vouchedBy(o.name)}</span>
        </span>
      ))}
    </div>
  );
}
