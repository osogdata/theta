"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { useFeedback } from "@/components/FeedbackButton";
import { CHANGELOG_PATH, tallySentence } from "@/lib/changelogCategories";
import type { DayCounts } from "@/lib/changelog";
import { useLocale, useT } from "@/lib/i18n/client";
import { INTL_TAG, type Locale } from "@/lib/i18n/core";
import m from "@/lib/i18n/messages/cFeed";
import tipMessages from "@/lib/i18n/messages/tips";
import { tipOfTheDay } from "@/lib/tips";
import { ASIDE_COLUMN } from "@/components/pageColumns";
import { cn } from "@/components/ui/cn";
import { CHOSEN_FILL } from "@/components/ui/forcedColors";

/**
 * THE FEED'S RIGHT-HAND COLUMN — OSO-621.
 *
 * The feed row is capped at 1400px with a 288px sidebar on the left and a
 * centre that stops at `max-w-2xl`. On a wide screen that left roughly 400px of
 * nothing, which is not a design decision anybody made — it is what a two-column
 * layout looks like in a three-column space.
 *
 * Two quiet things go in it, and the emphasis matters: this column sits beside
 * the thing people came for. It is not a place to put a banner.
 */

/** "8. september" — the year is noise for "what changed lately". */
function formatDay(iso: string, locale: Locale): string {
  const date = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(INTL_TAG[locale], { day: "numeric", month: "long" }).format(date);
}

/** One of the card's two chips: pressed when it is the one shown. */
function CardChip({ chosen, onClick, children }: { chosen: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={chosen}
      onClick={onClick}
      className={cn(
        "rounded-full border px-3 py-1 text-xs transition-colors",
        chosen
          ? `border-transparent bg-primary-muted font-semibold text-primary [.dark.high-contrast_&]:text-primary-muted-foreground ${CHOSEN_FILL}`
          : "border-border font-medium text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

/**
 * TIPS AND NEW FEATURES, ONE CARD (OSO-1428). It was "Nyt på Theta", which
 * read as new CONTENT on Theta rather than new features. Now two chips, and
 * the chosen chip is the card's name: there is no heading over them.
 *
 * Tips: one a day, the same for everybody (`tipOfTheDay`), and "Næste tip"
 * pages on from there through the whole list (`lib/i18n/messages/tips.ts`).
 * Nye funktioner: the last days of the changelog as counts, as before. With
 * no changelog beside the server (a bare checkout) that chip is left out.
 */
function TipsAndChangesCard({ days }: { days: DayCounts[] }) {
  const locale = useLocale();
  const t = useT(m);
  const tips = useT(tipMessages).tips();
  const [shown, setShown] = useState<"tips" | "changes">("tips");
  const [today] = useState(() => tipOfTheDay(tips.length));
  const [step, setStep] = useState(0);
  const tip = tips[(today + step) % tips.length];
  return (
    <section aria-label={t.tipsAndChanges} className="bg-surface rounded-card border border-border p-4">
      <div className="flex flex-wrap gap-1.5">
        <CardChip chosen={shown === "tips"} onClick={() => setShown("tips")}>
          {t.tipsChip}
        </CardChip>
        {days.length > 0 && (
          <CardChip chosen={shown === "changes"} onClick={() => setShown("changes")}>
            {t.changesChip}
          </CardChip>
        )}
      </div>

      {shown === "tips" ? (
        <>
          {/* Read out when "Næste tip" changes it. */}
          <p aria-live="polite" className="mt-3 text-xs leading-relaxed text-foreground">
            {tip}
          </p>
          <button
            type="button"
            onClick={() => setStep((n) => n + 1)}
            className="mt-3 text-xs font-medium text-primary hover:underline"
          >
            {t.nextTip}
          </button>
        </>
      ) : (
        <>
          <ul className="mt-3 space-y-2">
            {days.map((d) => (
              <li key={d.date}>
                {/*
                  STRAIGHT AT THE DAY, not at the top of the changelog: the card names a date,
                  so the link has to land on that date's heading — `ChangelogDay`
                  carries `id={date}` for exactly this.
                */}
                <Link
                  href={`${CHANGELOG_PATH}#${d.date}`}
                  className="group block text-xs leading-relaxed text-muted-foreground hover:text-foreground"
                >
                  <span className="font-medium text-foreground group-hover:underline">
                    {formatDay(d.date, locale)}
                  </span>
                  : {tallySentence(d.counts)}
                </Link>
              </li>
            ))}
          </ul>

          <Link
            href={CHANGELOG_PATH}
            className="mt-3 inline-block text-xs font-medium text-primary hover:underline"
          >
            {t.seeAllChanges}
          </Link>
        </>
      )}
    </section>
  );
}

function FeedbackCard() {
  const t = useT(m);
  const { openFeedback, feedbackAvailable } = useFeedback();
  if (!feedbackAvailable) return null;

  return (
    <section className="bg-surface rounded-card border border-border p-4">
      <h2 className="text-sm font-semibold text-foreground">
        {t.feedbackHeading}
      </h2>
      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
        {t.feedbackBody}
      </p>
      {/*
        OPENS THE DIALOG THAT ALREADY EXISTS, deliberately. The side menu's
        "Giv feedback" opens it too (`FeedbackProvider`), and this is a second
        DOOR to it, not a second feature: two ways in that behaved even slightly
        differently would be worse than one.
      */}
      <button
        type="button"
        onClick={() => openFeedback()}
        className="mt-3 text-xs font-medium text-primary hover:underline"
      >
        {t.sendFeedback}
      </button>
    </section>
  );
}

/**
 * THE COLUMN ITSELF. It used to take no room when it had nothing to show (no
 * changelog and signed out); since OSO-1428 the tips are always there, so the
 * column always is.
 *
 * From `aside` (1180px) up, as every page's right-hand column (`ASIDE_COLUMN`,
 * OSO-1008): both side columns are 288px until `roomy`, so the feed between
 * them keeps ~540px on a landscape iPad (~525px beside a desktop scrollbar),
 * and 320px from there. Below `aside` the feed is a 672px column on its own,
 * centred.
 */
export function FeedAside({ days }: { days: DayCounts[] }) {
  return (
    <div className={ASIDE_COLUMN}>
      <div className="sticky top-[4.5625rem] space-y-4">
        <TipsAndChangesCard days={days} />
        <FeedbackCard />
      </div>
    </div>
  );
}
