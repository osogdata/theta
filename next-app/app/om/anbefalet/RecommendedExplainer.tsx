"use client";

import type { ReactNode } from "react";
import { BackLink } from "@/components/BackLink";
import { Card } from "@/components/ui/Card";
import { Loader } from "@/components/ui/Loading";
import { listHref } from "@/lib/grupperUrl";
import { formatCount } from "@/lib/counts";
import { usePlatformMeta } from "@/lib/hooks/usePlatformMeta";
import { useTitle } from "@/lib/hooks/useTitle";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/recommended";
import { RankFormula } from "./RankFormula";
import groups from "@/lib/i18n/messages/groups";
import common from "@/lib/i18n/messages/common";
import { PAGE_TITLE } from "@/components/ui/PageHeader";

/**
 * "SÅDAN VIRKER ANBEFALET" (OSO-1430): Udforsk grupper's default order,
 * explained. Plain words first, then the formula folded away, then the
 * factors it can be tuned by.
 *
 * EVERY NUMBER COMES FROM `/meta` (`policy.groupRank.weights`), the server's
 * own constants: the days in the sentences, the formula and the table. None
 * is written here, so the page cannot say one thing while the server does
 * another. It waits for them, and a `/meta` without them is a failure.
 *
 * THE FORMULA IS TYPESET HERE (`RankFormula`, MathML), from those weights,
 * with its symbols explained in the reader's language. The server's
 * `formula` string is English shorthand for developers.
 */
export function RecommendedExplainer() {
  const t = useT(m);
  const tg = useT(groups);
  const tc = useT(common);
  const locale = useLocale();
  useTitle(t.title);
  const meta = usePlatformMeta();
  // Optional all the way down: an older server answers without them.
  const rank = meta.data?.policy?.groupRank;
  const n = (value: number) => formatCount(value, locale);

  let body: ReactNode;
  if (rank) {
    const w = rank.weights;
    body = (
      <div className="space-y-6 text-sm text-foreground leading-relaxed">
        <p>{t.intro}</p>
        <Section heading={t.liftsHeading}>
          <li>{t.liftActive(n(w.windowDays))}</li>
          <li>{t.liftJoins(n(w.windowDays))}</li>
          <li>{t.liftNear}</li>
          <li>{t.liftKnown(n(w.knownGroupMaxMembers))}</li>
        </Section>
        <Section heading={t.lowersHeading}>
          <li>{t.lowerFew}</li>
          <li>{t.lowerSubgroup}</li>
          <li>{t.lowerDormant(n(w.dormantDays))}</li>
        </Section>
        <Section heading={t.goodToKnowHeading}>
          <li>{t.neverHidden}</li>
          <li>{t.privateSame}</li>
          <li>{t.ownLast}</li>
          <li>{t.search}</li>
          <li>{t.signedOut}</li>
        </Section>

        {/* Folded: the formula is for the curious, not the reading. */}
        <details className="group">
          <summary className="cursor-pointer list-none text-sm font-medium text-primary hover:underline [&::-webkit-details-marker]:hidden">
            {t.formulaSummary}
          </summary>
          <div className="mt-3 space-y-4 rounded-lg bg-surface-2 p-4">
            <RankFormula w={w} />
            <p className="text-muted-foreground">{t.formulaLog}</p>
            <p className="text-muted-foreground">{t.formulaEnd}</p>
          </div>
        </details>

        <section>
          <h2 className="text-base font-semibold text-foreground">{t.factorsHeading}</h2>
          <p className="mt-1 text-muted-foreground">{t.factorsIntro}</p>
          <table className="mt-3 w-full text-left">
            <thead>
              <tr className="border-b border-border text-xs text-subtle-foreground">
                <th scope="col" className="py-2 pr-4 font-semibold">{t.factor}</th>
                <th scope="col" className="py-2 font-semibold text-right">{t.value}</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(w as Record<string, number>).map(([key, value]) => (
                <tr key={key} className="border-b border-border last:border-0">
                  <th scope="row" className="py-2 pr-4 font-normal">
                    {t.weight(key)}
                    {/* The name the formula uses for it. */}
                    <code className="block text-xs text-subtle-foreground">{key}</code>
                  </th>
                  <td className="py-2 text-right tabular-nums">{n(value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
    );
  } else if (meta.isError || meta.data) {
    // A failed read, or a `/meta` that answered without the numbers (an older
    // server): nothing on this page can be said without them.
    body = (
      <div role="alert" className="flex flex-col items-start gap-2 text-sm text-subtle-foreground">
        {t.loadFailed}
        <button type="button" onClick={() => void meta.refetch()} className="text-primary underline">
          {tc.tryAgain}
        </button>
      </div>
    );
  } else {
    body = <Loader fill={false} />;
  }

  return (
    <div className="max-w-4xl mx-auto px-4 py-4 space-y-4">
      {/* In the app the header's own back button does this. */}
      <BackLink href={listHref()} className="native:hidden">
        {tg.exploreGroups}
      </BackLink>
      <Card className="p-6">
        {/* In the app the page's name is in the native header above. */}
        <h1 className={`${PAGE_TITLE} mb-4 native:sr-only`}>{t.title}</h1>
        {body}
      </Card>
    </div>
  );
}

function Section({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="text-base font-semibold text-foreground">{heading}</h2>
      <ul className="mt-2 list-disc space-y-1.5 pl-5">{children}</ul>
    </section>
  );
}
