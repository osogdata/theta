"use client";

import { useState, useSyncExternalStore } from "react";
import { BackLink } from "@/components/BackLink";
import { VerificationData, VerificationWhy } from "@/components/VerificationWhy";
import { Card } from "@/components/ui/Card";
import { Segmented } from "@/components/ui/Segmented";
import { useTitle } from "@/lib/hooks/useTitle";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/userGuide";
import about from "@/lib/i18n/messages/about";
import explained from "@/lib/i18n/messages/verificationExplained";
import { FaqText } from "../FaqText";
import { GUIDES, type Guide, type GuideKey, type Platform, type Step } from "./guides";
import shotsWeb from "./shots-web.json";
import shotsApp from "./shots-app.json";

/** A picture's size and the ring around what to tap, `[x, y, w, h]` in its pixels (the manifests also note its labels, for whoever updates a step). */
type Shot = { w: number; h: number; ring: number[] | null };
const SHOTS: Record<Platform, Record<string, Shot>> = {
  web: shotsWeb as Record<string, Shot>,
  app: shotsApp as Record<string, Shot>,
};

/** The contents list's anchor on a phone, where it is at the top and not beside the page. Not `indhold`: that is the layout's <main>, the skip link's target. */
const CONTENTS_ID = "indholdsfortegnelse";

/** Inside the app the shell marks `<html data-native-shell>` before the page's scripts run (globals.css). */
const inApp = () => !!document.documentElement.dataset.nativeShell;
const never = () => () => {};

/**
 * BRUGERVEJLEDNING: SÅDAN KOMMER DU I GANG (OSO-1719). Seven guides on one
 * page, each a section with an anchor, a contents list beside them on a
 * computer and above them on a phone.
 *
 * ONE SWITCH, "På computeren / I appen", picks the steps and pictures. It
 * starts on the reader's own: the app's when the page is in the app. Both
 * versions are in the page and CSS shows one, so the first paint is already
 * the right one (`native:`), before React knows where it runs; after a
 * choice, the choice. The other one is `hidden`, so a screen reader reads
 * only the version shown, and its pictures (`loading="lazy"`) never load.
 *
 * THE PICTURES are screenshots from a made-up group on a test server
 * (`scripts/guide-screenshots.mjs`, `scripts/guide-app-images.mjs`), each
 * beside the step it shows, so the step's text is what a screen reader
 * reads and the picture's `alt` is empty (CONVENTIONS.md, Accessibility).
 * The ring around what to tap is drawn here, from the shot's manifest, not
 * into the picture.
 */
export function UserGuide() {
  const t = useT(m);
  const ta = useT(about);
  useTitle(t.title);
  const native = useSyncExternalStore(never, inApp, () => false);
  const [chosen, setChosen] = useState<Platform | null>(null);
  const platform = chosen ?? (native ? "app" : "web");
  /** Before a choice, CSS decides which version shows; after one, the choice does. */
  const shown = (p: Platform) =>
    chosen === null ? (p === "web" ? "native:hidden" : "hidden native:block") : p === chosen ? "" : "hidden";

  const contents = (
    <ol className="space-y-1 text-[15px]">
      {GUIDES.map((g, i) => (
        <li key={g.id}>
          <a href={`#${g.id}`} className="inline-block py-1 font-medium text-primary hover:underline">
            {i + 1}. {t[g.title]}
          </a>
        </li>
      ))}
    </ol>
  );

  return (
    <div className="min-h-screen bg-ground">
      <div className="mx-auto max-w-6xl px-4 py-8 native:py-4">
        {/* In the app the header's own back button does this. */}
        <BackLink href="/om" className="mb-4 native:hidden">
          {ta.heading}
        </BackLink>
        <div className="lg:grid lg:grid-cols-[17rem_minmax(0,1fr)] lg:items-start lg:gap-6">
          <nav
            aria-labelledby="indhold-side"
            className="hidden lg:sticky lg:top-[4.5625rem] lg:block">
            <Card className="p-5">
              <h2 id="indhold-side" className="text-sm font-semibold text-muted-foreground">
                {t.contents}
              </h2>
              <div className="mt-2">{contents}</div>
            </Card>
          </nav>

          <div className="space-y-4">
            <Card className="p-5 lg:p-6">
              {/* In the app the page's name is in the native header above. */}
              <h1 className="font-display text-[28px] leading-tight tracking-[-0.02em] text-foreground native:sr-only">
                {t.title}
              </h1>
              <p className="mt-3 text-[15px] leading-relaxed text-foreground native:mt-0">{t.intro}</p>
              <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
                <Segmented
                  radio
                  wrap
                  label={t.platformLabel}
                  options={[
                    { value: "web", label: t.platformWeb },
                    { value: "app", label: t.platformApp },
                  ]}
                  value={platform}
                  onChange={setChosen}
                />
                <p className="text-sm text-muted-foreground">{t.ringHint}</p>
              </div>
              <section aria-labelledby="foer-du-starter" className="mt-5 rounded-lg bg-surface-2 p-4">
                <h2 id="foer-du-starter" className="text-[15px] font-semibold text-foreground">
                  {t.beforeTitle}
                </h2>
                <div className="mt-1 text-[15px] leading-relaxed text-foreground">
                  <FaqText text={t.beforeBody} />
                </div>
              </section>
              <nav aria-labelledby={CONTENTS_ID} className="mt-5 lg:hidden">
                <h2 id={CONTENTS_ID} className="text-sm font-semibold text-muted-foreground scroll-mt-24">
                  {t.contents}
                </h2>
                <div className="mt-1">{contents}</div>
              </nav>
            </Card>

            {GUIDES.map((g, i) => (
              <GuideSection key={g.id} guide={g} number={i + 1} shown={shown} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function GuideSection({
  guide,
  number,
  shown,
}: {
  guide: Guide;
  number: number;
  shown: (p: Platform) => string;
}) {
  const t = useT(m);
  const te = useT(explained);
  const headingId = `${guide.id}-titel`;
  return (
    <section id={guide.id} aria-labelledby={headingId} className="scroll-mt-24">
      <Card className="p-5 lg:p-6">
        <h2 id={headingId} className="font-display text-[24px] leading-tight tracking-[-0.02em] text-foreground">
          {number}. {t[guide.title]}
        </h2>
        <div className="mt-3 text-[15px] leading-relaxed text-foreground">
          <FaqText text={t[guide.intro]} />
        </div>
        {guide.verified && (
          <div className="mt-2 text-sm text-muted-foreground">
            <FaqText text={t.needsVerified} />
          </div>
        )}
        {(["web", "app"] as const).map((p) => (
          <div key={p} className={shown(p)}>
            <Steps steps={guide.steps[p]} platform={p} />
          </div>
        ))}
        {guide.notes?.map((note) => (
          <div key={note} className="mt-4 text-[15px] leading-relaxed text-foreground">
            <FaqText text={t[note]} />
          </div>
        ))}
        {guide.why && (
          <details className="mt-5 rounded-lg bg-surface-2 p-4">
            <summary className="cursor-pointer text-[15px] font-semibold text-primary">{t.verifyWhy}</summary>
            <div className="mt-3 space-y-4">
              <VerificationWhy />
              <h3 className="pt-2 text-[15px] font-semibold text-foreground">{te.dataHeading}</h3>
              <VerificationData />
            </div>
          </details>
        )}
        <p className="mt-5 lg:hidden">
          <a href={`#${CONTENTS_ID}`} className="text-sm font-medium text-primary hover:underline">
            {t.toContents}
          </a>
        </p>
      </Card>
    </section>
  );
}

/** A guide's steps for one platform: one numbered list, or more where a `heading` starts another. */
function Steps({ steps, platform }: { steps: Step[]; platform: Platform }) {
  const t = useT(m);
  const lists: { heading?: GuideKey; items: Extract<Step, { text: GuideKey }>[] }[] = [{ items: [] }];
  for (const step of steps) {
    if ("heading" in step) lists.push({ heading: step.heading, items: [] });
    else lists[lists.length - 1].items.push(step);
  }
  return (
    <>
      {lists.map((list, i) => (
        <div key={i}>
          {list.heading && (
            <h3 className="mt-6 text-[17px] font-semibold text-foreground">{t[list.heading]}</h3>
          )}
          <ol className="mt-4 space-y-5">
            {list.items.map((step, n) => (
              <li key={step.text} className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-2">
                <span aria-hidden className="pt-px text-[15px] font-semibold text-muted-foreground tabular-nums">
                  {n + 1}.
                </span>
                <div className="text-[15px] leading-relaxed text-foreground">
                  <FaqText text={t[step.text]} />
                  {step.shot && <Screenshot platform={platform} id={step.shot} />}
                </div>
              </li>
            ))}
          </ol>
        </div>
      ))}
    </>
  );
}

/**
 * A SCREENSHOT, framed, with a ring around what to tap. The ring is placed in
 * percent of the picture, so it stays on its button at any width. `alt` is
 * empty: the step beside it says what it shows.
 */
function Screenshot({ platform, id }: { platform: Platform; id: string }) {
  const shot = SHOTS[platform][id];
  if (!shot) return null;
  const [x, y, w, h] = shot.ring ?? [0, 0, 0, 0];
  const pct = (v: number, of: number) => `${(v / of) * 100}%`;
  return (
    // At half its pixels: sharp on a 2x screen. Wide web crops and the app's are drawn a little smaller than on the screen they came from.
    <div
      className="relative mt-3 overflow-hidden rounded-lg border border-border bg-surface"
      style={{ maxWidth: shot.w / 2 }}>
      <img
        src={`/brugervejledning/${platform}/${id}.webp`}
        width={shot.w}
        height={shot.h}
        alt=""
        loading="lazy"
        decoding="async"
        className="block h-auto w-full"
      />
      {shot.ring && (
        <span
          aria-hidden
          className="pointer-events-none absolute rounded-lg border-[3px] border-primary forced-colors:border-[color:Highlight]"
          style={{ left: pct(x, shot.w), top: pct(y, shot.h), width: pct(w, shot.w), height: pct(h, shot.h) }}
        />
      )}
    </div>
  );
}
