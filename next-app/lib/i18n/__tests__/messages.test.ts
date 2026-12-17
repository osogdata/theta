import { describe, expect, it } from "vitest";
import { daGenitive, defineMessages, firstLanguage, offeredLocale, type MessageShape, type Messages } from "../core";

/**
 * Every messages module, checked at RUNTIME for what the types cannot see:
 * an `as` cast or an `any` can slip a missing key past `defineMessages`, and
 * an English string pasted in as Danish ("Gem" left as "Gem") type-checks
 * perfectly well.
 */
declare global {
  interface ImportMeta {
    /** Vite's, resolved at transform time; its types are not a dependency here. */
    glob<T>(pattern: string | string[], options: { eager: true }): Record<string, T>;
  }
}

// An experiment keeps its messages in its own folder (`experiments/<name>/messages.ts`,
// see experiments/README.md); they are held to the same rules.
const modules = import.meta.glob<{ default: Messages<MessageShape> }>(
  ["../messages/*.{ts,tsx}", "../../../experiments/**/messages.{ts,tsx}"],
  { eager: true },
);

/**
 * English and Greenlandic values that may legitimately contain æ, ø or å.
 * Greenlandic orthography has none of the three; a loanword is respelled
 * (fili, konto, e-mail), so a Danish letter in a `kl` string is Danish that
 * was never translated.
 */
const DANISH_IN_TRANSLATION_OK = new Set<string>([
  "common.languageDanish",
  // The labels a phone or browser shows in its own (Danish) UI, quoted so the
  // member can find them: "Føj til hjemmeskærm" (OSO-1176).
  "getTheApp.webAppIphoneSteps",
  "getTheApp.webAppAndroidSteps",
  "getTheApp.webAppComputerSteps",
  // The press contact's name, Tine Maria Borresø, in the FAQ's last answer (OSO-1684).
  "aboutFaq.t7q2a",
  // A funder's name, Østifterne, in the phase 1 funding answer.
  "aboutFaq.t3q1a",
  // A place name, Risø, where Computerome is, in "where does Theta live".
  "aboutFaq.t6q3a",
  // Owners' names, Røde Kors, on the about page.
  "about.projectOwners",
  // CAISA's Danish name, Københavns Universitet, on the about page.
  "about.projectStart",
]);

describe("messages modules", () => {
  it("found some", () => {
    expect(Object.keys(modules).length).toBeGreaterThan(0);
  });

  for (const [path, mod] of Object.entries(modules)) {
    // `experiments/news/messages.ts` → "experiments/news"; `messages/cFeed.ts` → "cFeed".
    const name = path.includes("/experiments/")
      ? path.replace(/^.*\/(experiments\/[^/]+)\/messages\.tsx?$/, "$1")
      : path.replace(/^.*\/(.*)\.tsx?$/, "$1");
    const { da, en, kl } = mod.default;

    for (const [language, side] of [
      ["English", en],
      ["Greenlandic", kl],
    ] as const) {
      it(`${name}: Danish and ${language} have the same keys and kinds`, () => {
        expect(Object.keys(side).sort()).toEqual(Object.keys(da).sort());
        for (const key of Object.keys(da)) {
          expect(typeof side[key], `${name}.${key}`).toBe(typeof da[key]);
        }
      });

      it(`${name}: ${language} strings contain no æ, ø or å`, () => {
        // A module may deliberately keep Danish for Greenlandic readers by
        // setting `kl: da` (an experiment that is not translated, and says so
        // in its own text). The same object, not a copy, is the opt-out.
        // A key in `klPending` (OSO-1646) is the Danish value itself, too.
        if (side === da) return;
        const offenders = Object.entries(side)
          .filter(([key, value]) => typeof value === "string" && !(side === kl && value === da[key]) && /[æøåÆØÅ]/.test(value))
          .map(([key]) => `${name}.${key}`)
          .filter((k) => !DANISH_IN_TRANSLATION_OK.has(k));
        expect(offenders).toEqual([]);
      });
    }
  }
});

describe("klPending", () => {
  it("gives a Greenlandic reader the Danish side of a key nobody has reviewed, and leaves the rest", () => {
    const m = defineMessages({
      da: { save: "Gem", members: (n: number) => `${n} medlemmer` },
      en: { save: "Save", members: (n) => `${n} members` },
      kl: { save: "Toqqoruk", members: (n) => `ilaasortat ${n}` },
      klPending: ["members"],
    });
    expect(m.kl.save).toBe("Toqqoruk");
    expect(m.kl.members(3)).toBe("3 medlemmer");
    expect(m.en.members(3)).toBe("3 members");
    expect(Object.keys(m)).toEqual(["da", "en", "kl"]);
  });
});

describe("firstLanguage", () => {
  it("is the first entry's language, lowercase", () => {
    expect(firstLanguage("da-DK,da;q=0.9,en-US;q=0.8")).toBe("da");
    expect(firstLanguage("EN-gb,en;q=0.9,da;q=0.8")).toBe("en");
    expect(firstLanguage("kl-GL,kl;q=0.9,da;q=0.8")).toBe("kl");
    expect(firstLanguage("de;q=1, da;q=0.8")).toBe("de");
  });

  it("is null with no header, or only a wildcard", () => {
    expect(firstLanguage(null)).toBeNull();
    expect(firstLanguage("")).toBeNull();
    expect(firstLanguage(" ")).toBeNull();
    expect(firstLanguage("*")).toBeNull();
  });
});

describe("offeredLocale", () => {
  it("asks nothing of a Danish browser, or one that says nothing", () => {
    expect(offeredLocale("da")).toBeNull();
    expect(offeredLocale(null)).toBeNull();
  });

  it("offers Kalaallisut to a Greenlandic browser and English to every other", () => {
    expect(offeredLocale("kl")).toBe("kl");
    expect(offeredLocale("en")).toBe("en");
    expect(offeredLocale("de")).toBe("en");
    expect(offeredLocale("sv")).toBe("en");
  });
});

describe("daGenitive", () => {
  it("adds an s, or only an apostrophe after s, x or z", () => {
    expect(daGenitive("Ida")).toBe("Idas");
    expect(daGenitive("Hans")).toBe("Hans'");
    expect(daGenitive("Max")).toBe("Max'");
    expect(daGenitive("Inez")).toBe("Inez'");
  });
});
