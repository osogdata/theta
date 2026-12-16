import type { Metadata } from "next";
import Link from "next/link";
import {
  loadChangelog,
  countsFor,
  CATEGORIES,
  RECENT_DAYS,
} from "@/lib/changelog";
import type { ChangelogDayData } from "@/lib/changelog";
import { Emphasis } from "@/components/Emphasis";
import type { Locale } from "@/lib/i18n/core";
import { getLocale } from "@/lib/i18n/server";
import m from "@/lib/i18n/messages/about";
import fmt from "@/lib/i18n/messages/format";
import { NewsTitle } from "../../AboutTitle";
import { ABOUT_COLUMN_CLASS } from "../../aboutColumn";
import { THETA_NEWS_PATH } from "@/lib/changelogCategories";
import mn from "@/lib/i18n/messages/thetaNews";
import { Card } from "@/components/ui/Card";
import { LoadGate } from "@/components/ui/Loading";
import { PAGE_TITLE } from "@/components/ui/PageHeader";

type T = (typeof m)["da"];

/**
 * THE CHANGELOG, ON ITS OWN PAGE (OSO-1684). It was the middle of `/om`; /om
 * is now the page about Theta and links here from its version box. Since
 * OSO-2326 it is "Alle ændringer" at `/om/nyheder/changelog`, under the blog
 * ("Nyheder fra Theta") that took `/om/nyheder`; the blog forwards an old
 * `/om/nyheder#YYYY-MM-DD` link here.
 *
 * `openGraph` is spelled out rather than left to the root layout: this is the
 * page worth sharing when something has changed, and OSO-619 was about exactly
 * that link unfurling as the generic site card. `siteName`, `type` and
 * `images` are named because declaring `openGraph` in a segment replaces the
 * parent's whole (see `app/om/page.tsx`).
 *
 * DANISH, ALWAYS: a static `metadata`, as on /om (a crawler sends no language
 * cookie). An English reader's tab title is set by `NewsTitle`.
 */
export const metadata: Metadata = (() => {
  const t = m.da;
  return {
    title: t.news,
    description: t.newsDescription,
    openGraph: {
      title: t.news,
      description: t.newsDescription,
      siteName: "Theta",
      type: "website",
      images: [{ url: "/om/nyheder/changelog/opengraph-image", width: 1200, height: 630, alt: t.news }],
    },
  };
})();

/**
 * A DAY IS READ AS A HEADLINE, NOT AS A WORK LOG
 *
 * Every change writes its own file (see CONVENTIONS.md), which is right for the
 * writing and wrong for the reading: a busy day landed here as thirty-nine
 * bullets of equal weight, and the new group screen sat between two spelling
 * fixes. Nobody scrolls that.
 *
 * The first answer was a hand-written summary per busy day in
 * `app/om/summaries/{date}.json`, with the full list folded away under "Alle N
 * ændringer". It read well and cost twice: somebody had to write the day twice,
 * and everything that was not in the summary was one click from being seen.
 *
 * The answer now is in the lines themselves. Every line leads with its own bold
 * header — `**Kort overskrift** — resten.` — so the whole day scans like a
 * summary did, in the order it happened, with nothing hidden and nothing
 * written twice. The three category headings do the rest of the sorting.
 */
function formatDate(dateStr: string, locale: Locale): string {
  const [year, month, day] = dateStr.split("-").map(Number);
  return m[locale].dayHeading(day, fmt[locale].month(month), year);
}

export default async function NyhederPage() {
  const changelog = loadChangelog();
  const sortedDates = Object.keys(changelog).sort((a, b) => b.localeCompare(a));
  const recentDates = sortedDates.slice(0, RECENT_DAYS);
  const olderDates = sortedDates.slice(RECENT_DAYS);
  const locale = await getLocale();
  const t = m[locale];
  const tn = mn[locale];

  return (
    <div className="min-h-screen bg-ground">
      <NewsTitle />
      <LoadGate ready className={ABOUT_COLUMN_CLASS}>
        <Card className="mx-auto max-w-3xl overflow-hidden">
          <div className="p-6">
            {/* In the app the way back is the native header's. Up is the blog. */}
            <Link
              href={THETA_NEWS_PATH}
              className="native:hidden text-sm font-medium text-primary hover:underline"
            >
              ‹ {tn.title}
            </Link>
            {/* In the app its name is the native header's (mobile WebScreen). */}
            <h1 className={`${PAGE_TITLE} mt-2 native:sr-only`}>
              {t.news}
            </h1>
            <p className="text-sm text-muted-foreground mt-1 native:mt-0">
              {t.newsIntro}
            </p>
            {t.changelogInDanish && (
              <p className="text-xs text-subtle-foreground mt-1">
                {t.changelogInDanish}
              </p>
            )}

            <div className="mt-5 space-y-6">
              {recentDates.map((date) => (
                <ChangelogDay
                  key={date}
                  isoDate={date}
                  date={formatDate(date, locale)}
                  day={changelog[date]}
                  t={t}
                />
              ))}
            </div>

            {/* THE REST IS FOLDED, NOT PAGINATED. A native `<details>` keeps
                this a server component with no client state, and the older
                days stay in the HTML, so find-in-page and a
                `/om/nyheder/changelog#{date}` link still reach them: browsers open a
                `<details>` to show the target, before React has loaded:
                hence `suppressHydrationWarning` on its `open`. */}
            {olderDates.length > 0 && (
              <details className="group mt-6" suppressHydrationWarning>
                <summary className="flex cursor-pointer list-none items-center gap-1 text-sm font-medium text-primary hover:underline [&::-webkit-details-marker]:hidden">
                  <span className="group-open:hidden">
                    {t.showOlder(olderDates.length)}
                  </span>
                  <span className="hidden group-open:inline">
                    {t.hideOlder}
                  </span>
                </summary>
                <div className="mt-5 space-y-6">
                  {olderDates.map((date) => (
                    <ChangelogDay
                      key={date}
                      isoDate={date}
                      date={formatDate(date, locale)}
                      day={changelog[date]}
                      t={t}
                    />
                  ))}
                </div>
              </details>
            )}
          </div>
        </Card>
      </LoadGate>
    </div>
  );
}

/**
 * The day's tally, as a sentence rather than three chips: "3 ting tilføjet, 2
 * ting ændret og 4 ting fikset". A category with nothing in it is left out —
 * "0 ting fikset" is noise, not information.
 */
function DayTally({ day, t }: { day: ChangelogDayData; t: T }) {
  const sentence = t.tally(countsFor(day));
  if (!sentence) return null;
  return <p className="mt-0.5 text-xs text-subtle-foreground">{sentence}</p>;
}

function ChangelogDay({
  isoDate,
  date,
  day,
  t,
}: {
  /**
   * THE ANCHOR IS THE ISO DATE, AND IT HAS TO BE SEPARATE FROM THE HEADING.
   *
   * The heading reads "8. september 2026"; the feed's card links to
   * `/om/nyheder/changelog#2026-09-08`. The first cut used the same prop for both, so the `id`
   * became "8. september 2026" and every link from the card matched nothing —
   * it looked fine in a screenshot and had never once worked.
   */
  isoDate: string;
  date: string;
  day: ChangelogDayData;
  t: T;
}) {
  return (
    /*
      `id` IS THE DATE, so the feed's card can link straight at a day
      (`/om/nyheder/changelog#2026-09-08`). `scroll-mt-20` keeps the heading clear of the sticky
      header when the browser jumps to it.
    */
    <div id={isoDate} className="scroll-mt-20">
      <h3 className="text-sm font-semibold text-foreground">{date}</h3>
      <DayTally day={day} t={t} />
      <CategorisedList day={day} t={t} />
    </div>
  );
}

/**
 * The day's lines, grouped under their category headings. Grouping is the whole
 * point of the categories: a reader scanning for "what broke" should not have
 * to read past four new features to find out.
 */
function CategorisedList({ day, t }: { day: ChangelogDayData; t: T }) {
  return (
    <div className="mt-2 space-y-3">
      {CATEGORIES.filter((c) => day.byCategory[c].length > 0).map((c) => (
        <div key={c}>
          <h4 className="text-xs font-semibold uppercase tracking-wide text-subtle-foreground">
            {t.category(c)}
          </h4>
          <ul className="mt-1 space-y-1.5">
            {day.byCategory[c].map((item, i) => (
              <ChangelogItem key={i}>
                {/* Every line leads with a bold header — `**Sådan her** — resten`.
                    A test in `app/om/__tests__` holds that shape, because a line
                    that forgot its lead renders perfectly as the grey paragraph
                    the format exists to avoid. */}
                <Emphasis text={item} />
              </ChangelogItem>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function ChangelogItem({ children }: { children: React.ReactNode }) {
  return (
    <li className="flex gap-2 text-sm text-muted-foreground">
      <span className="mt-1 text-primary shrink-0">&#8226;</span>
      <span>{children}</span>
    </li>
  );
}
