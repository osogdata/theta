import type { Metadata } from "next";
import type { PlatformMeta } from "@theta/api-client";
import Link from "next/link";
import type { ReactNode } from "react";
import pkg from "../../package.json";
import { thetaServerApi } from "@/lib/api/theta-server";
import {
  ACCESSIBILITY_STATEMENT_PATH,
  PRIVACY_POLICY_PATH,
  TERMS_PATH,
} from "@/lib/privacy";
import { INTL_TAG, type Locale } from "@/lib/i18n/core";
import { getLocale } from "@/lib/i18n/server";
import m from "@/lib/i18n/messages/about";
import faq, { FAQ_TOPICS } from "@/lib/i18n/messages/aboutFaq";
import getTheApp from "@/lib/i18n/messages/getTheApp";
import { GET_THE_APP_PATH } from "@/lib/getTheApp";
import { CHANGELOG_PATH, THETA_NEWS_PATH } from "@/lib/changelogCategories";
import { SUPPORT_EMAIL, USER_GUIDE_PATH } from "@/lib/support";
import { BulbIcon } from "@/components/HeaderIcons";
import { Card } from "@/components/ui/Card";
import { LoadGate } from "@/components/ui/Loading";
import { ButtonLink } from "@/components/ui/ButtonLink";
import { AppVersionRow } from "./AppVersionRow";
import { HelpList } from "./HelpList";
import { formatVersion, VersionRow } from "./VersionRow";
import { AboutTitle } from "./AboutTitle";
import { ABOUT_COLUMN_CLASS } from "./aboutColumn";
import { Faq, type FaqTopic } from "./Faq";
import { FaqText } from "./FaqText";
import { SectionIcon } from "./SectionIcon";

type T = (typeof m)["da"];

/** om.theta.dk, the project's own site, for what this page only sums up. */
const PROJECT_SITE = "https://om.theta.dk";
/** The day this page's text last changed: move it with the text, as the privacy policy's. */
const UPDATED = "2026-12-06";

/** "4. december 2026", "4 December 2026": the day in the reader's language. */
function formatDay(iso: string, locale: Locale): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString(INTL_TAG[locale], {
    dateStyle: "long",
    timeZone: "Europe/Copenhagen",
  });
}
/** The public group the help box sends people to, by id (prod's; other servers lack it). */
const WELCOME_GROUP_PATH = "/grupper/316305051440143";
/** The group's own name, the same in every language. */
const WELCOME_GROUP_NAME = "Velkommen til Theta"; // i18n-ignore: a group's name
/** The user guide (OSO-1719), linked from the platform box and the help box. */
const PRESS_EMAIL = "tine@osogdata.dk";

const LINK = "font-semibold text-primary hover:underline";
const BODY = "text-[15px] leading-relaxed text-foreground";
/**
 * The boxes' headings: Figma's Heading/Section, Inter Semi Bold 20/28 (they
 * were Neureal until 2026-12-08). Beside its mark: `pt-1.5` centres one line
 * on the 40px square, and a wrapped heading keeps its first line there (the
 * row is top-aligned).
 */
const H2 = "pt-1.5 text-xl leading-7 font-semibold text-foreground";
/** The side boxes' headings: Heading/Subsection, Inter Semi Bold 18/28. */
const SIDE_H2 = "text-lg leading-7 font-semibold text-foreground";

/**
 * `openGraph` is spelled out rather than left to the root layout, so a shared
 * link to the page unfurls as the page and not the generic site card (OSO-619).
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
       * a title-only card with no picture. The same trap, and the same fix, as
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
 * `GET /api/v1/meta` carries the server's release and the newest app in each
 * store (`latestApp`, OSO-1682). A FAILURE IS `null`, not a throw: /om renders
 * for anonymous callers and must not 500 because the backend is down; the
 * server and store rows then say "ukendt".
 */
async function loadMeta(): Promise<Pick<
  PlatformMeta,
  "release" | "latestApp"
> | null> {
  try {
    const api = await thetaServerApi();
    return await api.meta();
  } catch {
    return null;
  }
}

/**
 * OM THETA (OSO-1684): what Theta is and who is behind it, the questions we
 * are asked most, and on the side the practical things: getting the app, the
 * versions and where to get help. The changelog that used to fill the middle
 * of the page has its own, `/om/nyheder/changelog`, linked from the version box.
 *
 * A computer has the platform, the project and the questions in the main
 * column and the side boxes beside them. A phone has one column, with the
 * side boxes (app, versions, help) last, after the questions. They are
 * therefore drawn twice, one copy per layout, each hidden in the other.
 */
export default async function OmPage() {
  const meta = await loadMeta();
  const locale = await getLocale();
  const t = m[locale];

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
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
          <Platform t={t} />
          <div className="hidden space-y-4 lg:sticky lg:top-[4.5625rem] lg:col-start-2 lg:row-span-3 lg:row-start-1 lg:block">
            <GetTheApp t={t} locale={locale} />
            <Versions t={t} locale={locale} frontend={frontend} meta={meta} />
            <Help t={t} />
          </div>
          <Project t={t} />
          <Questions t={t} locale={locale} />
          {/* On a phone the side boxes come last, after the questions (Thea, 2026-12-04/05);
              beside the page on a computer, in the column above. */}
          <div className="space-y-4 lg:hidden">
            <GetTheApp t={t} locale={locale} />
            <Versions t={t} locale={locale} frontend={frontend} meta={meta} />
            <Help t={t} />
          </div>
        </div>
        {/* Below the boxes, on the page's ground (Thea, 2026-12-04). */}
        <p className="mt-6 text-center text-sm text-muted-foreground">
          {t.lastUpdated(formatDay(UPDATED, locale))}
        </p>
      </LoadGate>
    </div>
  );
}

function Box({
  id,
  className = "",
  children,
}: {
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  return <Card id={id} className={`p-5 lg:p-6 ${className}`}>{children}</Card>;
}

function Platform({ t }: { t: T }) {
  return (
    <Box className="lg:col-start-1">
      {/* The page's name, for a screen reader: the boxes' own headings are what a reader sees.
          In the app the native header says it. */}
      <h1 className="sr-only">{t.heading}</h1>
      <div className="flex items-start gap-3">
        <SectionIcon mark="theta" />
        <h2 className={H2}>{t.platformHeading}</h2>
      </div>
      <p className={`mt-3 ${BODY}`}>{t.platformMission}</p>
      <p className={`mt-2.5 ${BODY}`}>{t.platformFeatures}</p>
      <p className={`mt-2.5 ${BODY}`}>{t.beta}</p>
      <LinkList
        links={[
          [t.guideLink, USER_GUIDE_PATH],
          [t.newsLink, THETA_NEWS_PATH],
          [t.privacyLink, PRIVACY_POLICY_PATH],
          [t.termsLink, TERMS_PATH],
          [t.accessibilityLink, ACCESSIBILITY_STATEMENT_PATH],
          [t.linkInterop, `${PROJECT_SITE}/interoperabilitet/`],
        ]}
      />
    </Box>
  );
}

function Project({ t }: { t: T }) {
  return (
    <Box className="lg:col-start-1">
      <div className="flex items-start gap-3">
        <SectionIcon mark="osogdata" />
        <h2 className={H2}>{t.projectHeading}</h2>
      </div>
      <p className={`mt-2 ${BODY}`}>{t.projectOwners}</p>
      <p className={`mt-2.5 ${BODY}`}>{t.projectStart}</p>
      <LinkList
        links={[
          [t.linkTeam, `${PROJECT_SITE}/holdet/`],
          [t.linkSupport, `${PROJECT_SITE}/tilkendegivelser/`],
          [t.linkDescription, `${PROJECT_SITE}/projektbeskrivelse/`],
        ]}
      />
    </Box>
  );
}

/** A box's closing links, one to a line: Theta's own pages through the router, the project site as plain links. */
function LinkList({ links }: { links: [string, string][] }) {
  return (
    <ul className="mt-3 space-y-0.5 text-[15px]">
      {links.map(([label, href]) => (
        <li key={href}>
          {href.startsWith("/") ? (
            <Link href={href} className={`inline-block py-1 ${LINK}`}>
              {label}
              {/* A no-break space: the › never stands alone on a line. */}
              {"\u00a0›"}
            </Link>
          ) : (
            <a
              href={href}
              rel="noopener noreferrer"
              className={`inline-block py-1 ${LINK}`}
            >
              {label}
              {/* A no-break space: the › never stands alone on a line. */}
              {"\u00a0›"}
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}

function Questions({ t, locale }: { t: T; locale: Locale }) {
  const text = faq[locale] as unknown as Record<string, string>;
  const topics: FaqTopic[] = FAQ_TOPICS.map(({ topic, questions }) => ({
    name: text[topic],
    count: t.questionCount(questions.length),
    questions: questions.map((q) => ({
      question: text[q],
      answer: <FaqText text={text[`${q}a`]} />,
    })),
  }));
  return (
    // `id="faq"` is FAQ_PATH's anchor (lib/support.ts): the feedback dialog links here.
    <Box id="faq" className="lg:col-start-1 scroll-mt-20">
      <div className="flex items-start gap-3">
        <SectionIcon mark="book" />
        <h2 className={H2}>{t.faqHeading}</h2>
      </div>
      {t.faqIntro && <p className={`mt-3 ${BODY}`}>{t.faqIntro}</p>}
      <div className="mt-4">
        <Faq topics={topics} topicsLabel={t.faqTopics} />
      </div>
    </Box>
  );
}

/** Every way to get Theta (OSO-1176). Not in the app, which is one already. */
function GetTheApp({ t, locale }: { t: T; locale: Locale }) {
  return (
    <Box className="native:hidden">
      <h2 className={SIDE_H2}>{t.appHeading}</h2>
      <p className={`mt-2 ${BODY}`}>{getTheApp[locale].aboutBody}</p>
      {/* The site's own button, as on /hent-appen and the error pages. */}
      <ButtonLink href={GET_THE_APP_PATH} className="mt-3">
        {t.appButton}
      </ButtonLink>
    </Box>
  );
}

/**
 * Every version there is, for "which one do you have?": the web's build, the
 * server's, the newest app for each phone (they can differ, OSO-1682), and in
 * the app the build this phone runs. A web or server version the server cannot
 * say reads "ukendt"; an app version it cannot say is left out.
 */
function Versions({
  t,
  locale,
  frontend,
  meta,
}: {
  t: T;
  locale: Locale;
  frontend: { version: string; commit: string | null; builtAt: string | null };
  meta: Pick<PlatformMeta, "release" | "latestApp"> | null;
}) {
  const updated = (builtAt: string | null | undefined) => {
    const built = builtAt ? new Date(builtAt) : null;
    return built && !Number.isNaN(built.getTime())
      ? t.updated(
          built.toLocaleDateString(INTL_TAG[locale], {
            dateStyle: "long",
            timeZone: "Europe/Copenhagen",
          }),
        )
      : undefined;
  };
  const server = meta?.release ?? null;
  return (
    <Box>
      <h2 className={SIDE_H2}>{t.versionHeading}</h2>
      <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[15px]">
        <VersionRow
          label={t.versionWeb}
          value={formatVersion(frontend.version, t)}
          update={frontend.commit}
          note={updated(frontend.builtAt)}
          builtAt={frontend.builtAt}
          locale={locale}
        />
        <VersionRow
          label={t.versionServer}
          value={formatVersion(server?.version ?? null, t)}
          update={server?.commit ?? null}
          note={updated(server?.builtAt)}
          builtAt={server?.builtAt ?? null}
          locale={locale}
        />
        {meta?.latestApp.ios && (
          <VersionRow label={t.versionIphone} value={meta.latestApp.ios} locale={locale} />
        )}
        {meta?.latestApp.android && (
          <VersionRow label={t.versionAndroid} value={meta.latestApp.android} locale={locale} />
        )}
        {/* Only in the app, which says on <html> which build it is. */}
        <AppVersionRow />
      </dl>
      <Link
        href={CHANGELOG_PATH}
        className={`mt-2.5 inline-block py-1 text-[15px] ${LINK}`}
      >
        {t.whatsNew}
        {"\u00a0›"}
      </Link>
    </Box>
  );
}

function Help({ t }: { t: T }) {
  const bulb = (
    <span aria-hidden className="inline-block align-[-4px] [&_svg]:size-[18px]">
      <BulbIcon />
    </span>
  );
  return (
    <Box>
      <h2 className={SIDE_H2}>{t.helpHeading}</h2>
      <p className={`mt-2 ${BODY}`}>{t.helpBulb(bulb)}</p>
      <HelpList className={`mt-3 space-y-3 ${BODY}`}>
        <li>
          <strong className="font-semibold">{t.getStarted}</strong>{" "}
          <Link href={USER_GUIDE_PATH} className={`whitespace-nowrap ${LINK}`}>
            {t.guideShort}
          </Link>
        </li>
        <li>
          <strong className="font-semibold">{t.mailUs}</strong>{" "}
          <a
            href={`mailto:${SUPPORT_EMAIL}`}
            className={`whitespace-nowrap ${LINK}`}
          >
            {SUPPORT_EMAIL}
          </a>
        </li>
        <li>
          <strong className="font-semibold">{t.askUsers}</strong>{" "}
          <Link
            href={WELCOME_GROUP_PATH}
            className={`whitespace-nowrap ${LINK}`}
          >
            {WELCOME_GROUP_NAME}
          </Link>
        </li>
        <li>
          <strong className="font-semibold">{t.press}</strong>{" "}
          <a
            href={`mailto:${PRESS_EMAIL}`}
            className={`whitespace-nowrap ${LINK}`}
          >
            {PRESS_EMAIL}
          </a>
        </li>
      </HelpList>
    </Box>
  );
}
