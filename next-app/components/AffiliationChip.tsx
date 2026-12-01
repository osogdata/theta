"use client";

import Link from "next/link";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cAffiliation";

/**
 * The chip renders a group's NAME and links by its SLUG, and reads nothing
 * else — so it is typed on exactly that. Both vocabularies satisfy it: the
 * legacy `Affiliation` (`group_id`/`name`/`slug`) and the v1 `GroupSummary`
 * (`id`/`name`/`slug`), which differ only in the field this component never
 * touches.
 */
interface AffiliationLike {
  name: string;
  slug: string;
}

// Small chip shown next to a username to indicate they administer a parent
// group (e.g. "Grønne Gårdlaug"). `inherited` marks the case where the
// person reaches the current sub-group through that parent rather than a direct
// membership. `compact` (channel mode, OSO-855) shows the ✓ alone and leaves
// the group's name to the title and the accessible name.
export function AffiliationChip({
  affiliation,
  inherited = false,
  compact = false,
  className = "",
}: {
  affiliation: AffiliationLike;
  inherited?: boolean;
  compact?: boolean;
  className?: string;
}) {
  const t = useT(m);
  const label = inherited
    ? t.adminOfParent(affiliation.name)
    : t.adminOf(affiliation.name);
  return (
    <Link
      href={`/grupper/${affiliation.slug}`}
      title={label}
      aria-label={compact ? label : undefined}
      className={`inline-flex items-center gap-1 rounded-full bg-havgroen-100 dark:bg-havgroen-800/50 ${compact ? "p-1" : "px-1.5 py-0.5"} text-[0.625rem] font-medium leading-none text-havgroen-600 dark:text-havgroen-200 hover:bg-havgroen-200 dark:hover:bg-havgroen-800 transition-colors ${className}`}
    >
      <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true" className="shrink-0">
        <path d="M20 6 9 17l-5-5" />
      </svg>
      {!compact && <span className="truncate max-w-[10rem]">{affiliation.name}</span>}
    </Link>
  );
}
