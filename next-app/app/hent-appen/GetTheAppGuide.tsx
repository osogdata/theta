"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Emphasis } from "@/components/Emphasis";
import { APP_STORE_URL, PLAY_STORE_URL } from "@/components/GetTheApp";
import { APK_URL } from "@/lib/getTheApp";
import { deviceKind, type DeviceKind } from "@/lib/device";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/getTheApp";
import invitations from "@/lib/i18n/messages/invitations";
import { PAGE_TITLE } from "@/components/ui/PageHeader";

type T = (typeof m)["da"];
type Way = "appStore" | "googlePlay" | "apk" | "webApp";

/** THIS DEVICE'S WAYS FIRST, THE REST FOLDED BELOW. */
const ORDER: Record<DeviceKind, { first: Way[]; rest: Way[] }> = {
  ios: { first: ["appStore", "webApp"], rest: ["googlePlay", "apk"] },
  android: { first: ["googlePlay", "apk"], rest: ["webApp", "appStore"] },
  desktop: { first: ["webApp"], rest: ["appStore", "googlePlay", "apk"] },
};

const PLATFORM_ORDER: Record<DeviceKind, ("Iphone" | "Android" | "Computer")[]> = {
  ios: ["Iphone", "Android", "Computer"],
  android: ["Android", "Iphone", "Computer"],
  desktop: ["Computer", "Iphone", "Android"],
};

const noSubscription = () => () => {};

/**
 * `serverDevice` is the server's guess from the user agent, so a phone's first
 * paint is already in its order; the browser corrects only an iPad, which
 * says "Macintosh".
 */
export function GetTheAppGuide({ serverDevice }: { serverDevice: DeviceKind }) {
  const t = useT(m);
  const device = useSyncExternalStore(noSubscription, deviceKind, () => serverDevice);
  const { first, rest } = ORDER[device];

  return (
    <div className="max-w-xl mx-auto px-4 py-8 space-y-4">
      <header>
        <h1 className={PAGE_TITLE}>{t.title}</h1>
        <p className="text-sm text-muted-foreground mt-1">{t.intro}</p>
      </header>
      {first.map((way) => (
        <Card key={way} className="p-5">
          <WaySection way={way} device={device} t={t} />
        </Card>
      ))}
      {rest.length > 0 && (
        <h2 className="pt-2 text-xs font-semibold uppercase tracking-wide text-subtle-foreground">
          {t.otherWays}
        </h2>
      )}
      {rest.map((way) => (
        <Card key={way}>
          <details className="group">
            <summary className="cursor-pointer list-none p-5 flex items-center justify-between gap-3 rounded-card focus-visible:outline-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden">
              <span className="font-semibold text-foreground">{title(way, t)}</span>
              <svg
                aria-hidden
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                className="size-5 shrink-0 text-subtle-foreground transition-transform group-open:rotate-180"
              >
                <path d="M5 8l5 5 5-5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </summary>
            <div className="px-5 pb-5">
              <WaySection way={way} device={device} t={t} folded />
            </div>
          </details>
        </Card>
      ))}
    </div>
  );
}

function title(way: Way, t: T): string {
  return { appStore: t.appStoreTitle, googlePlay: t.googlePlayTitle, apk: t.apkTitle, webApp: t.webAppTitle }[way];
}

/** One way in. Folded, its title is the `<summary>`, so it is not repeated. */
function WaySection({
  way,
  device,
  t,
  folded = false,
}: {
  way: Way;
  device: DeviceKind;
  t: T;
  folded?: boolean;
}) {
  const ti = useT(invitations);
  const heading = folded ? null : <h2 className="text-lg font-semibold text-foreground">{title(way, t)}</h2>;
  switch (way) {
    case "appStore":
      return (
        <Section heading={heading} lead={t.appStoreFor}>
          <StoreButton href={APP_STORE_URL}>{ti.appStore}</StoreButton>
        </Section>
      );
    case "googlePlay":
      return (
        <Section heading={heading} lead={t.googlePlayFor}>
          <StoreButton href={PLAY_STORE_URL}>{ti.googlePlay}</StoreButton>
        </Section>
      );
    case "apk":
      return (
        <Section heading={heading} lead={t.apkFor}>
          <StoreButton href={APK_URL}>{t.apkButton}</StoreButton>
          <Steps text={t.apkSteps} />
          <div className="rounded-xl bg-muted p-3 text-sm text-muted-foreground space-y-1">
            <p>{t.apkHasPlay}</p>
            <p>{t.apkPush}</p>
            <p>{t.apkUpdates}</p>
          </div>
        </Section>
      );
    case "webApp":
      return (
        <Section heading={heading} lead={t.webAppFor}>
          {/* This device's steps first. */}
          {PLATFORM_ORDER[device].map((p) => (
            <Platform key={p} name={t[`webApp${p}`]} steps={t[`webApp${p}Steps`]} />
          ))}
        </Section>
      );
  }
}

function Section({ heading, lead, children }: { heading: ReactNode; lead: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      {heading}
      <p className="text-sm text-muted-foreground">{lead}</p>
      {children}
    </section>
  );
}

function StoreButton({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Button asChild>
      <a href={href}>{children}</a>
    </Button>
  );
}

function Platform({ name, steps }: { name: string; steps: string }) {
  return (
    <div>
      <h3 className="text-sm font-semibold text-foreground">{name}</h3>
      <Steps text={steps} />
    </div>
  );
}

function Steps({ text }: { text: string }) {
  return (
    <ol className="mt-1 list-decimal pl-5 space-y-1 text-sm text-muted-foreground">
      {text.split("\n").map((step) => (
        <li key={step}>
          <Emphasis text={step} />
        </li>
      ))}
    </ol>
  );
}
