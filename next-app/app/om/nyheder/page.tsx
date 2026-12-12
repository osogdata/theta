import type { Metadata } from "next";
import Link from "next/link";
import { getLocale } from "@/lib/i18n/server";
import m from "@/lib/i18n/messages/thetaNews";
import ma from "@/lib/i18n/messages/about";
import { CHANGELOG_PATH } from "@/lib/changelogCategories";
import { loadThetaNews } from "@/lib/api/server-reads";
import { Card } from "@/components/ui/Card";
import { PAGE_TITLE } from "@/components/ui/PageHeader";
import { ThetaNewsTitle } from "../AboutTitle";
import { ABOUT_COLUMN_CLASS } from "../aboutColumn";
import { ThetaNewsBlog } from "./ThetaNewsBlog";

/**
 * "NYHEDER FRA THETA" (OSO-2326): the team's articles, public like the rest
 * of `/om` (D7). Signed in, the member's two switches at the top; a site
 * admin also gets the composer (D13); then the index of articles, and the
 * changelog that used to be this page, "Alle ændringer", at the bottom.
 *
 * DANISH, ALWAYS, for crawlers (`metadata`), as on /om; the tab title is the
 * reader's (`ThetaNewsTitle`). `openGraph` spells out what a segment's own
 * replaces (see `app/__tests__/PageMetadata.test.ts`).
 */
export const metadata: Metadata = (() => {
  const t = m.da;
  return {
    title: t.title,
    description: t.description,
    openGraph: {
      title: t.title,
      description: t.description,
      siteName: "Theta",
      type: "website",
      images: [{ url: "/om/nyheder/opengraph-image", width: 1200, height: 630, alt: t.title }],
    },
  };
})();

export default async function ThetaNewsPage() {
  const [firstPage, locale] = await Promise.all([loadThetaNews(), getLocale()]);
  const t = m[locale];
  const ta = ma[locale];
  return (
    <div className="min-h-screen bg-ground">
      <ThetaNewsTitle />
      <div className={ABOUT_COLUMN_CLASS}>
        <div className="mx-auto max-w-2xl space-y-4">
          <Card className="p-6">
            {/* In the app the way back is the native header's. */}
            <Link href="/om" className="native:hidden text-sm font-medium text-primary hover:underline">
              ‹ {ta.heading}
            </Link>
            {/* In the app its name is the native header's (mobile WebScreen). */}
            <h1 className={`${PAGE_TITLE} mt-2 native:sr-only`}>{t.title}</h1>
            <p className="mt-1 text-sm text-muted-foreground native:mt-0">{t.intro}</p>
          </Card>
          <ThetaNewsBlog initialPage={firstPage} />
          <p className="px-1 pb-4">
            <Link href={CHANGELOG_PATH} className="inline-block py-1 text-sm text-muted-foreground hover:text-foreground hover:underline">
              {t.allChanges}
              {" ›"}
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
