"use client";

import { useId } from "react";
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
 * Two EQUAL cards, side by side where there is room (by the room they are
 * given, not the window: the sheet is narrow on a wide screen): neither is recommended
 * (decided 2026-12-10, no nudging). Each shows what others will see, with an
 * example name that is the same for everyone, so the difference is seen
 * rather than read: the blue check, in the blue of "Navn bekræftet", against a
 * plain name on a plain card. Each button is described by its card's line.
 */
export function MitidChoice({ returnTo }: { returnTo?: string }) {
  const t = useT(m);
  const withId = useId();
  const withoutId = useId();
  return (
    <div className="@container space-y-3 text-left">
      <p className="text-sm text-muted-foreground">{t.choiceIntro}</p>
      <div className="grid gap-3 @min-[40rem]:grid-cols-2">
        <Option
          title={t.withNameTitle}
          tone="info"
          preview={
            <>
              {t.previewWithName}
              <BadgeCheckIcon size={16} className="text-info" />
            </>
          }
          explainId={withId}
          explain={t.withNameExplain}
          previewLabel={t.previewLabel}
        >
          <MitidButton returnTo={returnTo} withName describedBy={withId} className="border-info-border" />
        </Option>
        <Option
          title={t.withoutNameTitle}
          tone="neutral"
          preview={t.previewWithoutName}
          explainId={withoutId}
          explain={t.withoutNameExplain}
          previewLabel={t.previewLabel}
        >
          <MitidButton returnTo={returnTo} withName={false} describedBy={withoutId} />
        </Option>
      </div>
      <p className="text-xs text-muted-foreground">{t.nicknameNote}</p>
    </div>
  );
}

function Option({
  title,
  tone,
  preview,
  previewLabel,
  explainId,
  explain,
  children,
}: {
  title: string;
  tone: "info" | "neutral";
  preview: React.ReactNode;
  previewLabel: string;
  explainId: string;
  explain: string;
  children: React.ReactNode;
}) {
  const info = tone === "info";
  return (
    <section
      className={cn(
        "flex flex-col gap-3 rounded-xl p-4",
        info ? "border-2 border-info-border bg-info-muted" : "border border-border bg-surface",
      )}
    >
      <h3 className={cn("text-[15px] font-bold", info ? "text-info-muted-foreground" : "text-foreground")}>{title}</h3>
      {/* An example, not the member's name: said so for a screen reader, seen as one for the eye. */}
      <p className={cn("flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold text-foreground", info ? "bg-surface" : "bg-ground")}>
        <span className="sr-only">{previewLabel} </span>
        {preview}
      </p>
      <p id={explainId} className={cn("flex-grow text-sm", info ? "text-info-muted-foreground" : "text-muted-foreground")}>
        {explain}
      </p>
      {children}
    </section>
  );
}
