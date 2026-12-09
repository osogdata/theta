import { AsyncLocalStorage } from "node:async_hooks";

/**
 * THE UI LANGUAGE OF WHATEVER IS RUNNING NOW — docs/i18n/README.md.
 *
 * The shapes mirror `next-app/lib/i18n/core.ts` (a copy, because this is its
 * own workspace): a messages module is `defineMessages({ da, en, kl })`,
 * Danish is the source and the default, and `en` and `kl` (Greenlandic) are
 * typed FROM `da`, so a missing key or a function with different parameters
 * fails `tsc`.
 *
 * What differs is where the locale comes from. The backend has no component
 * tree to pass it down, so it lives in an `AsyncLocalStorage`: a request runs
 * inside `src/http/locale.ts`'s scope (the signed-in user's `locale` → the cookie
 * → Danish), and a mail or push job wraps its rendering in
 * `withLocale(recipient.locale, …)`. `t(messages)` then picks the side, from
 * however deep in a module it is called. Outside any scope it is Danish, so
 * code that never heard of this renders exactly what it did before.
 */

export const LOCALES = ["da", "en", "kl"] as const;
export type Locale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: Locale = "da";

/** The cookie the web app writes when a person picks a language. */
export const LOCALE_COOKIE = "theta_locale";

export function isLocale(value: unknown): value is Locale {
  return (LOCALES as readonly unknown[]).includes(value);
}

/**
 * The BCP 47 tag each locale formats dates and numbers with. Greenlandic is
 * `da-DK`, as on the web: the translator decided (2026-10-08) that a date on
 * its own is written exactly as in Danish, "2. okt. 2026", with Danish month
 * names. Node's `kl-GL` would give "2026 oktobarip 2". A month INSIDE a
 * Greenlandic sentence is inflected ("aggustimi 2025-mi") and belongs in the
 * message, not here.
 */
export const INTL_TAG: Record<Locale, string> = { da: "da-DK", en: "en-GB", kl: "da-DK" };

/** A moment, in the current locale, as Denmark's clock has it: "8. januar 2027 kl. 14.00". */
export function formatWhen(at: Date): string {
  // The time too: a wait ends at a moment, and "from 8 January" read at 09:00
  // on the 8th, by someone refused until 14:00, would be wrong.
  return new Intl.DateTimeFormat(INTL_TAG[currentLocale()], {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Copenhagen",
  }).format(at);
}

/**
 * A Greenlandic case ending on a name, hyphenated, with the vowel class
 * decided once (a copy of the web's `klCase`; y, æ, ø, å count as vowels):
 * `klCase(group, "-mut", "-imut")`. A mail passes a name already wrapped in
 * `strong()`, so a closing tag is looked past to find the last letter. A name
 * ending in a number goes by how the number is read in Danish, see `klNum`.
 */
export function klCase(name: string, afterVowel: string, afterConsonant: string): string {
  const text = name.replace(/(?:<[^>]*>)+$/, "");
  const digits = /(\d+)$/.exec(text);
  const vowel = digits ? readsWithVowel(Number(digits[1])) : /[aeiouyæøå]$/i.test(text);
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

type MessageValue = string | ((...args: any[]) => unknown);
export type MessageShape = { readonly [key: string]: MessageValue };

export type Messages<T extends MessageShape> = Readonly<Record<Locale, T>>;

export function defineMessages<T extends MessageShape>(messages: {
  da: T;
  en: NoInfer<T>;
  kl: NoInfer<T>;
  klPending?: readonly NoInfer<keyof T & string>[];
}): Messages<T> {
  const { klPending, ...sides } = messages;
  if (!klPending?.length) return sides;
  // Greenlandic nobody has reviewed goes out in Danish (OSO-1646); the web's
  // `withKlPending` in next-app/lib/i18n/core.ts explains the rule.
  const kl: Record<string, MessageValue> = { ...sides.kl };
  for (const key of klPending) kl[key] = sides.da[key] as MessageValue;
  return { ...sides, kl: kl as T };
}

/**
 * The store is a RESOLVER, not a value: a request's locale depends on the
 * signed-in user, who is resolved by a hook that runs after the scope is
 * entered (and may change mid-request, when a sign-in adopts a session).
 * Asking at `t()` time means the answer is always the current one.
 */
const storage = new AsyncLocalStorage<() => Locale>();

/** The locale of the current scope; Danish outside any. */
export function currentLocale(): Locale {
  return storage.getStore()?.() ?? DEFAULT_LOCALE;
}

/**
 * Run `fn` in `locale`. `null`/`undefined` (a person who never chose) is
 * Danish, so a caller can pass `recipient.locale` as it comes off the row.
 */
export function withLocale<R>(locale: Locale | null | undefined, fn: () => R): R {
  const fixed = locale ?? DEFAULT_LOCALE;
  return storage.run(() => fixed, fn);
}

/** Run `fn` with a locale that is worked out when it is asked for. */
export function withLocaleResolver<R>(resolve: () => Locale, fn: () => R): R {
  return storage.run(resolve, fn);
}

/** The current locale's side of a messages module. */
export function t<T extends MessageShape>(messages: Messages<T>): T {
  return messages[currentLocale()];
}
