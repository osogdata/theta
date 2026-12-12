"use client";

import { useId, useState } from "react";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cMitid";
import { MitidButton } from "./MitidButton";
import { BadgeCheckIcon } from "./NameBadge";
import { cn } from "./ui/cn";

/**
 * "VERIFICÉR MED NAVN" OR "UDEN NAVN": one MitID either way. With the name,
 * `/verificer` asks for MitID's name in the same go and the person picks which
 * words are shown right after; without it, MitID's name is not used.
 *
 * As Figma's "2e · Med navn eller uden navn" (PR #203): a blue panel with the
 * two ways as radio cards, a line showing how an example name (the same for
 * everyone) will look with the one chosen, and ONE MitID button that says
 * which. "Med navn" is chosen to start with, as in the design.
 */
export function MitidChoice({ returnTo, compact = false }: {
  returnTo?: string;
  /** In the verification sheet: the heading and its line a size smaller (Figma "Arket · desktop"). */
  compact?: boolean;
}) {
  const t = useT(m);
  const ids = useId();
  const [withName, setWithName] = useState(true);
  const options = [
    { value: true, title: t.withNameTitle, explain: t.withNameExplain },
    { value: false, title: t.withoutNameTitle, explain: t.withoutNameExplain },
  ];
  return (
    <div className="rounded-[20px] bg-highlight-muted p-5 text-left">
      <div className="mx-auto flex max-w-[400px] flex-col gap-4">
        <div className="flex flex-col items-center gap-1 text-center">
          <BadgeCheckIcon size={24} className="text-info" />
          <p id={`${ids}-title`} className={cn("font-semibold text-foreground", compact ? "text-sm" : "text-base")}>
            {t.choiceTitle}
          </p>
          <p className={cn("text-muted-foreground", compact ? "text-xs" : "text-sm")}>{t.choiceIntro}</p>
        </div>

        <div role="radiogroup" aria-labelledby={`${ids}-title`} className="flex flex-col gap-2">
          {options.map((o) => {
            const chosen = withName === o.value;
            return (
              <label
                key={String(o.value)}
                className={cn(
                  "flex cursor-pointer items-center gap-3 rounded-lg bg-background p-3 transition-colors",
                  "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
                  "forced-colors:has-[:focus-visible]:outline-2 forced-colors:has-[:focus-visible]:outline-solid forced-colors:has-[:focus-visible]:outline-offset-2 forced-colors:has-[:focus-visible]:outline-[color:Highlight]",
                  // Chosen shows by its edge, not by fill alone.
                  chosen ? "border-2 border-info-border" : "border border-border m-px hover:bg-surface-2",
                )}
              >
                <input
                  type="radio"
                  name={`${ids}-name`}
                  checked={chosen}
                  onChange={() => setWithName(o.value)}
                  aria-labelledby={`${ids}-${o.value}-title`}
                  aria-describedby={`${ids}-${o.value}`}
                  className="shrink-0 accent-[var(--info-border)] forced-colors:forced-color-adjust-auto"
                />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span id={`${ids}-${o.value}-title`} className="text-sm font-medium text-foreground">
                    {o.title}
                  </span>
                  <span id={`${ids}-${o.value}`} className="text-xs text-muted-foreground">
                    {o.explain}
                  </span>
                </span>
              </label>
            );
          })}

          {/* An example, not the member's name: the choice is made before MitID has told us anything. */}
          <p aria-live="polite" className="flex flex-wrap items-center justify-center gap-1 py-2 text-center text-xs">
            <span className="text-muted-foreground">{withName ? t.previewLabel : t.previewLabelWithoutName}</span>
            <span className="font-semibold text-foreground">
              {withName ? t.previewWithName : t.previewWithoutName}
            </span>
            {withName && <BadgeCheckIcon size={16} className="text-info" />}
          </p>
        </div>

        <MitidButton returnTo={returnTo} withName={withName} />

        <p className="text-center text-xs text-muted-foreground">{t.nicknameNote}</p>
      </div>
    </div>
  );
}
