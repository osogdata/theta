import type { MessageShape, Messages } from "./core";

/**
 * CAPTURE MODE — for the translation-review app only: the private repo
 * https://github.com/osogdata/theta-translation-review, live at oversaet.theta.dk
 * while a review round is open.
 *
 * A bundle made with `EXPO_PUBLIC_I18N_CAPTURE=1` wraps every message in
 * invisible characters that say which module and key it came from, so the
 * capture script can read off a screenshot exactly which strings it shows and
 * where. Any other build never calls this (`core.ts` checks the flag, which
 * Expo inlines at bundle time).
 *
 * The marker is U+2060 (word joiner) followed by 22 base-4 digits written as
 * U+2061–U+2064, then the text, then a lone U+2060. All five are default-
 * ignorable and create no line-break opportunity, so the page lays out and
 * looks the same. The digits carry a 32-bit hash of the module's sorted `da`
 * keys and the key's index in that sorted list; the review app's catalog.ts
 * computes the same from the source — keep the two in step.
 *
 * A copy of next-app/lib/i18n/capture.ts (the workspaces do not import each other).
 */
const OPEN = "⁠";
const DIGITS = ["⁡", "⁢", "⁣", "⁤"];

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function code(hash: number, index: number): string {
  let out = OPEN;
  for (let i = 15; i >= 0; i--) out += DIGITS[(hash >>> (i * 2)) & 3];
  for (let i = 5; i >= 0; i--) out += DIGITS[(index >>> (i * 2)) & 3];
  return out;
}

function wrap(value: unknown, mark: string): unknown {
  if (typeof value === "string") return mark + value + OPEN;
  if (typeof value !== "function") return value;
  return (...args: unknown[]) => {
    const result = (value as (...a: unknown[]) => unknown)(...args);
    if (typeof result === "string") return mark + result + OPEN;
    // JSX from a `.tsx` module: an array renders the same as the element.
    if (result && typeof result === "object" && "$$typeof" in result) return [mark, result, OPEN];
    return result;
  };
}

export function tagForCapture<T extends MessageShape>(messages: Messages<T>): Messages<T> {
  const keys = Object.keys(messages.da).sort();
  const hash = fnv1a(keys.join("\n"));
  const tagged: Record<string, Record<string, unknown>> = {};
  for (const [locale, side] of Object.entries(messages)) {
    tagged[locale] = {};
    for (const key of Object.keys(side)) {
      tagged[locale][key] = wrap((side as Record<string, unknown>)[key], code(hash, keys.indexOf(key)));
    }
  }
  return tagged as unknown as Messages<T>;
}
