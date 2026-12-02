import type { Metadata } from "next";
import type { PlatformMeta } from "@theta/api-client";
import { loadChangelog, countsFor, CATEGORIES, RECENT_DAYS } from "@/lib/changelog";
import type { ChangelogDayData } from "@/lib/changelog";
import { Emphasis } from "@/components/Emphasis";
import pkg from "../../package.json";
import { thetaServerApi } from "@/lib/api/theta-server";
import Link from "next/link";
import { ACCESSIBILITY_STATEMENT_PATH, PRIVACY_POLICY_PATH } from "@/lib/privacy";
import type { Locale } from "@/lib/i18n/core";
import { getLocale } from "@/lib/i18n/server";
import m from "@/lib/i18n/messages/about";
import { AppVersionRow } from "./AppVersionRow";
import { formatVersion, VersionRow } from "./VersionRow";
import fmt from "@/lib/i18n/messages/format";
import { AboutTitle } from "./AboutTitle";
import { ABOUT_COLUMN_CLASS } from "./aboutColumn";
import { Card } from "@/components/ui/Card";
import { LoadGate } from "@/components/ui/Loading";
import getTheApp from "@/lib/i18n/messages/getTheApp";
import { GET_THE_APP_PATH } from "@/lib/getTheApp";

type T = (typeof m)["da"];

/**
 * `openGraph` is spelled out rather than left to the root layout: this page is
 * the one worth sharing when something has changed, and OSO-619 was about
 * exactly that link unfurling as the generic site card.
 */
/**
 * DANISH, ALWAYS: a static `metadata` rather than `generateMetadata`, the same
 * choice as `/indstillinger/verificering` (a crawler sends no language cookie).
 * An English reader's tab title is set by `AboutTitle`.
 */
export const metadata: Metadata = (() => {
  const t = m.da;
  return {
    title: t.title,
    description: t.description,
    openGraph: {
      /**
       * `siteName`, `type` AND `images` ARE NAMED BECAUSE THEY HAVE TO BE.
       * Declaring `openGraph` in a segment REPLACES the resolved parent object
       * wholesale; Next re-adds an image only from that segment's OWN static
       * `opengraph-image` file, and this route has none. Omitting them therefore
       * drops the root `app/opengraph-image.tsx` and `og:site_name`, and unfurls
       * a title-only card with no picture — on exactly the surface this exists to
       * improve. The same trap, and the same fix, as
       * `app/invitationer/link/[token]/page.tsx`.
       */
      title: t.heading,
      description: t.description,
      siteName: "Theta",
      type: "website",
      images: ["/opengraph-image"],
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
/**
 * THE LAST HAND-WRITTEN `/theta/*` FETCH IN THE APPLICATION, AND IT IS GONE.
 *
 * This was `fetch(`${BACKEND_URL}/theta/info`)` — a raw, absolute, anonymous
 * read of the legacy surface, exempt from the raw-fetch ratchet because a
 * server component cannot use the browser wrapper, and therefore the one
 * caller that would have survived `/theta/*`'s deletion silently: the proxy
 * rule was not even in its path, so nothing in CI would have flagged it and
 * the version card would simply have gone blank at Step 4.
 *
 * `GET /api/v1/meta` (§2.1) carries `release: {version, commit, builtAt}`,
 * which is field-for-field the legacy `PlatformInfo` this file used to name —
 * the last import of `lib/types.ts` anywhere in the tree, and what let that
 * 596-line module be deleted whole.
 *
 * A FAILURE IS STILL `null`, not a throw: /om renders for anonymous callers
 * and must not 500 because the backend is down. `/meta` is anonymous, so the
 * cookie `thetaServerApi()` forwards changes nothing about the answer; it is
 * used anyway rather than a second client, because there is one server-side
 * client and screens do not build their own (§5.4).
 */
async function loadBackendInfo(): Promise<PlatformMeta["release"] | null> {
  try {
    const api = await thetaServerApi();
    return (await api.meta()).release;
  } catch {
    return null;
  }
}

function formatDate(dateStr: string, locale: Locale): string {
  const [year, month, day] = dateStr.split("-").map(Number);
  return m[locale].dayHeading(day, fmt[locale].month(month), year);
}

export default async function OmPage() {
  const changelog = loadChangelog();
  const sortedDates = Object.keys(changelog).sort((a, b) => b.localeCompare(a));
  const recentDates = sortedDates.slice(0, RECENT_DAYS);
  const olderDates = sortedDates.slice(RECENT_DAYS);
  const backend = await loadBackendInfo();
  const locale = await getLocale();
  const t = m[locale];
  const tg = getTheApp[locale];

  const frontend = {
    version: pkg.version,
    commit: process.env.NEXT_PUBLIC_BUILD_ID || null,
    builtAt: process.env.NEXT_PUBLIC_BUILD_DATE || null,
  };

  return (
    <div className="min-h-screen bg-ground">
      <AboutTitle />
      {/* In the app its name is the native header's (mobile WebScreen), and the page starts closer to it.
          Reached after a wait (a tap, the loader), it fades in like every page (2026-10-23). */}
      <LoadGate ready className={ABOUT_COLUMN_CLASS}>
        <div className="flex gap-4">
          <div className="flex-1 min-w-0 space-y-6">
            <Card className="overflow-hidden">
              <div className="p-6">
                <h1 className="text-2xl font-bold text-foreground native:sr-only">{t.heading}</h1>
                {/* In the app the page's name sits in the header above, so its
                    first line is this card's heading, in Nyheder's type. */}
                <p className="text-sm text-muted-foreground mt-1 native:mt-0 native:text-lg native:font-bold native:text-foreground">
                  {t.subheading}
                </p>
                <div className="mt-4 space-y-3 text-sm text-foreground leading-relaxed">
                  <p>{t.intro1}</p>
                  <p>{t.intro2}</p>
                  <p>
                    {t.pagesNote(
                      (text) => (
                        <Link href={ACCESSIBILITY_STATEMENT_PATH} className="text-primary hover:underline">
                          {text}
                        </Link>
                      ),
                      (text) => (
                        <Link href={PRIVACY_POLICY_PATH} className="text-primary hover:underline">
                          {text}
                        </Link>
                      ),
                    )}
                  </p>
                </div>
              </div>
            </Card>

            {/* Every way to get Theta (OSO-1176). Not in the app, which is one already. */}
            <Card className="native:hidden p-6">
              <h2 className="text-lg font-bold text-foreground">{tg.aboutTitle}</h2>
              <p className="text-sm text-muted-foreground mt-1">{tg.aboutBody}</p>
              <Link href={GET_THE_APP_PATH} className="mt-3 inline-block text-sm font-medium text-primary hover:underline">
                {tg.title} ›
              </Link>
            </Card>

            <Card className="overflow-hidden">
              <div className="p-6">
                <h2 className="text-lg font-bold text-foreground">{t.news}</h2>
                <p className="text-sm text-muted-foreground mt-1">
                  {t.newsIntro}
                </p>
                {t.changelogInDanish && (
                  <p className="text-xs text-subtle-foreground mt-1">{t.changelogInDanish}</p>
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

                {/* THE REST IS FOLDED, NOT PAGINATED. A native `<details>`
                    keeps this a server component with no client state, and
                    the older days stay in the HTML, so find-in-page and a
                    `/om#{date}` link still reach them: browsers open a
                    `<details>` to show the target. */}
                {olderDates.length > 0 && (
                  <details className="group mt-6">
                    <summary className="flex cursor-pointer list-none items-center gap-1 text-sm font-medium text-primary hover:underline [&::-webkit-details-marker]:hidden">
                      <span className="group-open:hidden">{t.showOlder(olderDates.length)}</span>
                      <span className="hidden group-open:inline">{t.hideOlder}</span>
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

            {/* Same card as the sidebar's, for the layouts that have no
                sidebar: /om is the only page that shows the build a user is
                on, so hiding it under `lg` makes "which version are you
                running?" unanswerable on a phone. */}
            <div className="lg:hidden">
              <VersionCompact frontend={frontend} backend={backend} locale={locale} />
            </div>
          </div>

          <div className="hidden lg:block w-80 shrink-0">
            <div className="sticky top-[4.5625rem] space-y-4">
              <VersionCompact frontend={frontend} backend={backend} locale={locale} />

              <Card className="overflow-hidden">
                <div className="p-6">
                  <h2 className="text-lg font-bold text-foreground">{t.roadmapHeading}</h2>
                  <p className="text-sm text-muted-foreground mt-1">
                    {t.roadmapIntro}
                  </p>

                  <div className="mt-5 space-y-4">
                    <RoadmapItem title={t.roadmapMitidTitle} description={t.roadmapMitid} done />
                    <RoadmapItem title={t.roadmapModerationTitle} description={t.roadmapModeration} done />
                    <RoadmapItem title={t.roadmapRolesTitle} description={t.roadmapRoles} done />
                    <RoadmapItem title={t.roadmapAnonymousTitle} description={t.roadmapAnonymous} done />
                    <RoadmapItem title={t.roadmapSearchTitle} description={t.roadmapSearch} />
                    <RoadmapItem title={t.roadmapDiscoveryTitle} description={t.roadmapDiscovery} />
                    <RoadmapItem title={t.roadmapComposerTitle} description={t.roadmapComposer} />
                    <RoadmapItem title={t.roadmapExportTitle} description={t.roadmapExport} />
                    <RoadmapItem title={t.roadmapAiTitle} description={t.roadmapAi} />
                  </div>
                </div>
              </Card>
            </div>
          </div>
        </div>
      </LoadGate>
    </div>
  );
}

function VersionCompact({
  frontend,
  backend,
  locale,
}: {
  frontend: { version: string | null; commit: string | null; builtAt: string | null };
  backend: PlatformMeta["release"] | null;
  locale: Locale;
}) {
  return (
    <Card className="overflow-hidden p-4">
      <VersionRow
        label="Frontend" // i18n-ignore: the same word in both languages
        value={formatVersion(frontend.version, frontend.commit, m[locale])}
        builtAt={frontend.builtAt}
        locale={locale}
      />
      <VersionRow
        label="Backend" // i18n-ignore: the same word in both languages
        value={formatVersion(backend?.version ?? null, backend?.commit ?? null, m[locale])}
        builtAt={backend?.builtAt ?? null}
        locale={locale}
        className="mt-1.5"
      />
      {/* Only in the app, which says on <html> which build it is. */}
      <AppVersionRow />
    </Card>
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
   * `/om#2026-09-08`. The first cut used the same prop for both, so the `id`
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
      (`/om#2026-09-08`). `scroll-mt-20` keeps the heading clear of the sticky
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
      <span className="text-violet-400 dark:text-violet-500 mt-1 shrink-0">&#8226;</span>
      <span>{children}</span>
    </li>
  );
}

function RoadmapItem({
  title,
  description,
  done,
}: {
  title: string;
  description: string;
  done?: boolean;
}) {
  return (
    <div className="flex gap-3">
      {/* Done is a filled dot, planned a ring — a shape as well as a colour, so
          the two stay apart without colour and in Windows high contrast. */}
      <div className="mt-1.5 shrink-0">
        <div
          className={`w-2 h-2 rounded-full forced-colors:forced-color-adjust-none forced-colors:border forced-colors:border-[color:CanvasText] ${
            done ? "bg-havgroen-300 forced-colors:bg-[color:CanvasText]" : "border-2 border-violet-400 forced-colors:bg-[color:Canvas]"
          }`}
        />
      </div>
      <div>
        <p className={`text-sm font-medium ${done ? "text-subtle-foreground" : "text-foreground"}`}>
          {title}
        </p>
        <p className="text-sm text-muted-foreground mt-0.5">{description}</p>
      </div>
    </div>
  );
}
