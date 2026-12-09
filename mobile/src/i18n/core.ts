/**
 * THE APP'S UI LANGUAGES — a copy of next-app/lib/i18n/core.ts (the workspaces
 * don't import each other). docs/i18n/README.md has the rules.
 *
 * Every piece of UI text lives in a messages module under `./messages/`, one
 * per area: the Danish, the English and the Greenlandic side by side. `en` and
 * `kl` are typed FROM `da` (`NoInfer`), so a missing or extra key, or a
 * function whose parameters differ, is a type error.
 *
 * No React here, so a helper outside a component can use `translate`.
 */

import { tagForCapture } from "./capture";

export const LOCALES = ["da", "en", "kl"] as const;
export type Locale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: Locale = "da";

export function isLocale(value: unknown): value is Locale {
  return (LOCALES as readonly unknown[]).includes(value);
}

/**
 * The BCP 47 tag each locale formats dates and numbers with (en-GB, as the
 * glossary chose). Greenlandic formats as Danish, as on the web: browsers have
 * no `kl` ICU data, Greenland writes numbers and dates the Danish way, and the
 * web tabs and the native screens must agree. A Greenlandic date on its own
 * is the Danish one ("2. okt. 2026", Naja 2026-10-08); only a month inflected
 * inside a sentence ("aggustimi") comes from a hand-written table (`messages/time.ts`).
 */
export const INTL_TAG: Record<Locale, string> = { da: "da-DK", en: "en-GB", kl: "da-DK" };

type MessageValue = string | ((...args: any[]) => unknown);
export type MessageShape = { readonly [key: string]: MessageValue };

export type Messages<T extends MessageShape> = Readonly<Record<Locale, T>>;

export function defineMessages<T extends MessageShape>(messages: {
  da: T;
  en: NoInfer<T>;
  kl: NoInfer<T>;
  klPending?: readonly NoInfer<keyof T & string>[];
}): Messages<T> {
  // A capture build photographs the drafts: the screenshots are what the translator reviews.
  if (process.env.EXPO_PUBLIC_I18N_CAPTURE === "1") return tagForCapture({ da: messages.da, en: messages.en, kl: messages.kl } as Messages<T>);
  return withKlPending(messages) as Messages<T>;
}

/**
 * Greenlandic nobody has reviewed is shown in Danish (OSO-1646): a key in
 * `klPending` gives a Greenlandic reader its Danish side. A copy of the web's
 * `withKlPending`, where the rule is explained.
 */
function withKlPending<S extends { da: MessageShape; kl: MessageShape; klPending?: readonly string[] }>({
  klPending,
  ...sides
}: S): Omit<S, "klPending"> {
  if (!klPending?.length) return sides;
  const kl: Record<string, MessageValue> = { ...sides.kl };
  for (const key of klPending) kl[key] = sides.da[key];
  return { ...sides, kl };
}

/**
 * A Greenlandic case ending on a name, hyphenated, with the vowel class
 * decided once (a copy of the web's `klCase`, same rule: y, æ, ø, å count as
 * vowels): `klCase(group, "-mut", "-imut")`. A name that ends in a number goes
 * by how the number is read: "Budget 2027-mut" (Naja), see `klNum`.
 */
export function klCase(name: string, afterVowel: string, afterConsonant: string): string {
  const digits = /(\d+)$/.exec(name);
  const vowel = digits ? readsWithVowel(Number(digits[1])) : /[aeiouyæøå]$/i.test(name);
  return `${name}${vowel ? afterVowel : afterConsonant}`;
}

/**
 * A case ending on a clock time. "11.00" is read "elleve", so a time on the
 * hour takes the hour's ending; "8.30" ends as "tredive", as klCase reads it.
 */
export function klClock(time: string, afterVowel: string, afterConsonant: string): string {
  const hour = time.replace(/[.:]00$/, "");
  return `${time}${klCase(hour, afterVowel, afterConsonant).slice(hour.length)}`;
}

/**
 * A Greenlandic case ending on a count. The number is read aloud in Danish, so
 * the ending follows the Danish word's last sound: Naja's "48-t" (otteogfyrre)
 * and "13-it" (tretten). `klNum(1234, "-t", "-it")` is "1.234-t".
 */
export function klNum(n: number, afterVowel: string, afterConsonant: string): string {
  return `${n.toLocaleString("da-DK")}${readsWithVowel(n) ? afterVowel : afterConsonant}`;
}

const DA_NUM_VOWEL = "ccvvvcccvvvvcccccccc"; // 0-19: nul, en, to, tre, fire, fem, seks, syv, otte, ni, ti, elleve, tolv, tretten …
const DA_TENS_VOWEL = "  vvvccccc"; // 20-90: tyve, tredive, fyrre, halvtreds, tres, halvfjerds, firs, halvfems ("otteogfyrre" ends as "fyrre")
function readsWithVowel(n: number): boolean {
  const r = n % 100;
  if (n >= 100 && r === 0) return n % 1000 !== 0; // hundrede, but tusind
  return r < 20 ? DA_NUM_VOWEL[r] === "v" : DA_TENS_VOWEL[Math.floor(r / 10)] === "v";
}

/** Outside React, when the locale is already in hand. */
export function translate<T extends MessageShape>(messages: Messages<T>, locale: Locale): T {
  return messages[locale];
}
