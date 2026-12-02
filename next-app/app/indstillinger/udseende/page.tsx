"use client";

import { useState, useEffect, useId, useSyncExternalStore, type ReactNode } from "react";
import { useTitle } from "@/lib/hooks/useTitle";
import { Segmented } from "@/components/ui/Segmented";
import { Switch } from "@/components/ui/Switch";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/settings";
import common from "@/lib/i18n/messages/common";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { useUpdateMe } from "@/lib/hooks/useProfile";
import { LanguageSetting } from "@/components/LanguageSetting";
import { AppearanceSample } from "@/components/AppearanceSample";
import {
  applyTheme,
  DEFAULT_LOOK,
  onLookChange,
  onSystemContrastChange,
  onThemeChange,
  readLook,
  readTheme,
  rememberLook,
  rememberTheme,
  systemContrast,
  TEXT_SIZES,
  THEME_VALUES,
  type Look,
  type TextSize,
  type Theme,
} from "@/lib/appearance";
import { SettingsPage } from "@/components/SettingsSidebar";

type Key = keyof (typeof m)["da"];

const THEME_LABELS = {
  light: "themeLight",
  dark: "themeDark",
  system: "themeSystem",
} as const satisfies Record<Theme, Key>;

const TEXT_SIZE_LABELS = {
  small: "textSizeSmall",
  normal: "textSizeNormal",
  large: "textSizeLarge",
  larger: "textSizeLarger",
} as const satisfies Record<TextSize, Key>;

const CARD = "bg-surface rounded-2xl border border-border p-6 shadow-sm";
const HEADING = "text-sm font-semibold text-muted-foreground uppercase tracking-wide";

export default function UdseendePage() {
  const t = useT(m);
  const tc = useT(common);
  const { data: me } = useMe();
  const updateMe = useUpdateMe();
  /** Which setting's account write failed, if one did; its card says so. */
  const [failed, setFailed] = useState<"theme" | keyof Look | null>(null);
  useTitle(t.appearanceTitle);
  const themeOptions = THEME_VALUES.map((value) => ({ value, label: t[THEME_LABELS[value]] }));
  const sizeOptions = TEXT_SIZES.map((value) => ({ value, label: t[TEXT_SIZE_LABELS[value]] }));

  /**
   * THE SETTING STARTS AT ITS DEFAULT AND IS READ ON MOUNT, never in render:
   * this page is rendered on the server too, where there is no storage, and a
   * value read during render is a hydration mismatch. The BOOT SCRIPT in
   * `app/layout.tsx` has already put the class on the root element, so the
   * page is drawn correctly the whole time — this state only decides which
   * option is lit, and the effect below corrects it on mount. The read goes
   * through `lib/appearance.ts` because `localStorage` throws from the
   * accessor in a browser set to block site data (OSO-304 review).
   */
  const [theme, setTheme] = useState<Theme>("system");
  const [look, setLook] = useState<Look>(DEFAULT_LOOK);
  /** The browser asks for more contrast: the switch shows on, and cannot be turned off here. */
  const forcedContrast = useSyncExternalStore(onSystemContrastChange, systemContrast, () => false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTheme(readTheme());
    setLook(readLook());
    // A choice adopted from the account by `ThemeSync` while this page is open.
    const offTheme = onThemeChange(setTheme);
    const offLook = onLookChange(setLook);
    return () => {
      offTheme();
      offLook();
    };
  }, []);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => applyTheme(theme);

    apply();

    if (theme === "system") {
      mq.addEventListener("change", apply);
      return () => mq.removeEventListener("change", apply);
    }
  }, [theme]);

  /**
   * Written to this device AND to `users.theme`, which every other device
   * adopts (`ThemeSync`). If the account write fails the device is put back,
   * as the language setting does: `ThemeSync` would otherwise flip it back on
   * the next read of `/me`, so saying "that did not work" is the honest outcome.
   *
   * ALWAYS WRITTEN, even when `me` already says so: `me` is the account as
   * last read, and a quick tap away and back finds it still on the first
   * value while the account holds the one in between.
   */
  async function chooseTheme(value: Theme) {
    const previous = theme;
    setFailed(null);
    rememberTheme(value);
    if (me) {
      try {
        await updateMe.mutateAsync({ theme: value });
      } catch {
        rememberTheme(previous);
        setFailed("theme");
      }
    }
  }

  /**
   * The rest of Udseende, the same way: this device at once, then the account
   * (`users.textSize` / `boldText` / `highContrast`), put back if that fails.
   * `key in me`: a server older than the field would refuse it.
   */
  async function choose<K extends keyof Look>(key: K, value: Look[K]) {
    const previous = look[key];
    setFailed(null);
    rememberLook({ [key]: value });
    if (me && key in me) {
      try {
        await updateMe.mutateAsync({ [key]: value });
      } catch {
        rememberLook({ [key]: previous });
        setFailed(key);
      }
    }
  }

  const notSaved = (key: typeof failed) =>
    failed === key && (
      <p role="alert" className="mt-3 text-sm text-destructive">
        {tc.somethingWentWrongTryAgain}
      </p>
    );

  return (
    <SettingsPage path="/indstillinger/udseende">

      <div className={CARD}>
        <h3 className={`${HEADING} mb-4`}>{t.themeHeading}</h3>
        <p className="text-sm text-muted-foreground mb-4">
          {t.themeIntro}
        </p>
        <Segmented
          radio
          wrap
          label={t.themeHeading}
          options={themeOptions}
          value={theme}
          onChange={(value) => void chooseTheme(value)}
        />
        {notSaved("theme")}
      </div>

      <div className={CARD}>
        <h3 className={`${HEADING} mb-4`}>{t.textSizeHeading}</h3>
        <p className="text-sm text-muted-foreground mb-4">{t.textSizeIntro}</p>
        <Segmented
          radio
          wrap
          label={t.textSizeHeading}
          options={sizeOptions}
          value={look.textSize}
          onChange={(value) => void choose("textSize", value)}
        />
        {notSaved("textSize")}
      </div>

      <SwitchCard
        heading={t.boldTextHeading}
        intro={t.boldTextIntro}
        checked={look.boldText}
        onChange={(value) => void choose("boldText", value)}
      >
        {notSaved("boldText")}
      </SwitchCard>

      <SwitchCard
        heading={t.highContrastHeading}
        intro={t.highContrastIntro}
        checked={look.highContrast || forcedContrast}
        forcedNote={forcedContrast ? t.highContrastFromDevice : undefined}
        onChange={(value) => void choose("highContrast", value)}
      >
        {notSaved("highContrast")}
      </SwitchCard>

      <LanguageSetting />

      {/* Last, after Sprog: it shows every choice above it, language too (OSO-1339). */}
      <AppearanceSample />
    </SettingsPage>
  );
}

/**
 * A setting that is a switch: its heading is its label, its intro (and, when
 * the device has turned it on, the note saying so) its description.
 */
function SwitchCard({
  heading,
  intro,
  checked,
  forcedNote,
  onChange,
  children,
}: {
  heading: string;
  intro: string;
  checked: boolean;
  /** The device has turned it on: shown on, disabled, and this said under it. */
  forcedNote?: string;
  onChange: (next: boolean) => void;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <div className={CARD}>
      <div className="flex items-start justify-between gap-4">
        {/* Shrinks, breaking a long word if it must (Greenlandic at Større), so the switch keeps its place. */}
        <div className="min-w-0 break-words">
          <h3 id={`${id}-label`} className={`${HEADING} mb-1`}>{heading}</h3>
          <p id={`${id}-intro`} className="text-sm text-muted-foreground">{intro}</p>
          {forcedNote && (
            <p id={`${id}-note`} className="mt-2 text-sm text-foreground">{forcedNote}</p>
          )}
        </div>
        <Switch
          checked={checked}
          disabled={forcedNote !== undefined}
          onChange={onChange}
          aria-labelledby={`${id}-label`}
          aria-describedby={forcedNote ? `${id}-intro ${id}-note` : `${id}-intro`}
          // A 44px target round the 24px track (CONVENTIONS.md, Accessibility).
          className="mt-1 after:absolute after:-inset-y-2.5 after:inset-x-0 after:content-['']"
        />
      </div>
      {children}
    </div>
  );
}
