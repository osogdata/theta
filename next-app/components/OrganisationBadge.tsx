"use client";

import Link from "next/link";
import type { components } from "@theta/api-client";
import { Badge } from "./ui/Badge";
import { cn } from "./ui/cn";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/organisations";

type OrganisationFacts = components["schemas"]["OrganisationFacts"];

/**
 * "Organisation" beside an author's name (backend drizzle/0202): an
 * organisation's account writes as itself, and a reader should not take it
 * for a person. The summary carries `isOrganisation` only when it is one.
 */
export function OrganisationBadge({ className = "" }: { className?: string }) {
  const t = useT(m);
  return (
    <Badge tone="primary" title={t.badgeTitle} className={`px-1.5 text-[0.625rem] leading-none ${className}`}>
      {t.badge}
    </Badge>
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
      {facts.verified ? (
        <span className="inline-flex w-fit items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-success-muted px-2.5 py-1 text-xs font-medium text-success-muted-foreground">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polyline points="20 6 9 17 4 12" />
          </svg>
          {t.verifiedOrganisation}
          <span>{facts.verifiedBy === "mitidErhverv" ? t.viaErhverv : t.viaTheta}</span>
        </span>
      ) : (
        // Read-only for now (no two-step, or nobody verified behind it): no tick.
        <span className="inline-flex w-fit items-center whitespace-nowrap rounded-full border border-border bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground">
          {t.unverifiedOrganisation}
        </span>
      )}
      <span className="text-sm text-muted-foreground">
        {facts.officialName}
        {facts.cvr && <span>{` · ${t.cvr(facts.cvr)}`}</span>}
      </span>
    </div>
  );
}

/** "Drevet af <organisation>" under a group's name, while an organisation is one of its admins. */
export function RunByLine({ runBy, className }: { runBy: readonly { id: number; name: string }[] | undefined; className?: string }) {
  const t = useT(m);
  if (!runBy || runBy.length === 0) return null;
  return (
    <p className={cn("text-sm text-muted-foreground", className)}>
      {t.runBy}{" "}
      {runBy.map((org, i) => (
        <span key={org.id}>
          {i > 0 && ", "}
          <Link href={`/profil/${org.id}`} className="font-medium text-foreground underline-offset-2 hover:underline">
            {org.name}
          </Link>
        </span>
      ))}
    </p>
  );
}
