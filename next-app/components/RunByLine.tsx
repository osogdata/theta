"use client";

import Link from "next/link";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/organisations";
import { ProfileHoverCard } from "./ProfileHoverCard";
import { cn } from "./ui/cn";

/**
 * "Drevet af <organisation>" under a group's name, while an organisation is
 * one of its admins. Each name is the organisation's door, with its hover
 * card (official name and CVR), as any other name is.
 */
export function RunByLine({
  runBy,
  groupId,
  className,
}: {
  runBy: readonly { id: number; name: string }[] | undefined;
  groupId?: number;
  className?: string;
}) {
  const t = useT(m);
  if (!runBy || runBy.length === 0) return null;
  return (
    <p className={cn("text-sm text-muted-foreground", className)}>
      {t.runBy}{" "}
      {runBy.map((org, i) => (
        <span key={org.id}>
          {i > 0 && ", "}
          <ProfileHoverCard userId={org.id} categoryId={groupId}>
            <Link href={`/profil/${org.id}`} className="font-medium text-foreground underline-offset-2 hover:underline">
              {org.name}
            </Link>
          </ProfileHoverCard>
        </span>
      ))}
    </p>
  );
}
