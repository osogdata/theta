"use client";

import { useSyncExternalStore } from "react";
import { useLocale } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/about";
import { VersionRow } from "./VersionRow";

/**
 * THE APP'S BUILD, ON /om IN THE APP. The shell puts its version on
 * `<html data-native-app>` before the page runs (mobile `bridge.ts`,
 * `APP_VERSION`): the store build, e.g. "1.0.3 (23)", and the EAS Update it
 * runs. Support asks "which version?", and on a phone the web rows alone did
 * not say which app. It is read here, in the browser, because it is never
 * sent to the server. Nothing outside the app, or in an app from before it.
 */
type NativeApp = {
  version: string;
  update: string | null;
  builtAt: string | null;
};

function readNativeApp(): NativeApp | null {
  const raw = document.documentElement.dataset.nativeApp;
  if (!raw) return null;
  try {
    const app = JSON.parse(raw) as Partial<NativeApp>;
    if (typeof app.version !== "string") return null;
    return {
      version: app.version,
      update: app.update ?? null,
      builtAt: app.builtAt ?? null,
    };
  } catch {
    return null;
  }
}

// Set once, before the page loads, and never changed.
const noSubscription = () => () => {};
let cached: { raw: string | undefined; app: NativeApp | null } | null = null;

function snapshot(): NativeApp | null {
  const raw = document.documentElement.dataset.nativeApp;
  if (cached === null || cached.raw !== raw)
    cached = { raw, app: readNativeApp() };
  return cached.app;
}

export function AppVersionRow() {
  const locale = useLocale();
  const app = useSyncExternalStore(noSubscription, snapshot, () => null);
  if (!app) return null;
  return (
    <VersionRow
      label={m[locale].yourApp}
      value={app.version}
      update={app.update}
      builtAt={app.builtAt}
      locale={locale}
    />
  );
}
