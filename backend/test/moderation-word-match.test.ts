import { describe, expect, it } from "vitest";
import { matchModerationWords } from "../src/lib/moderation-words.ts";

/**
 * THE GROUP'S WORD LIST, AS MATCHED (OSO-2215). A word is found in a text as
 * a substring, case ignored, after both are folded the same way: compatibility
 * forms onto the plain letter (NFKC) and invisible characters dropped. Every
 * invisible or lookalike character below is written as an escape.
 */
describe("matchModerationWords", () => {
  const words = ["forbudt", "rødgrød", "æble"];

  it("finds an ordinary word, in any case, inside a longer word too", () => {
    expect(matchModerationWords(words, "Det er FORBUDT")).toEqual(["forbudt"]);
    expect(matchModerationWords(words, "uforbudtsomhed")).toEqual(["forbudt"]);
    expect(matchModerationWords(words, "Helt rent")).toEqual([]);
  });

  it("finds Danish words with æ, ø and å, precomposed or not", () => {
    expect(matchModerationWords(words, "RØDGRØD med fløde")).toEqual(["rødgrød"]);
    expect(matchModerationWords(words, "Et Æble")).toEqual(["æble"]);
    // `å` precomposed, and as `a` + combining ring, both ways round.
    expect(matchModerationWords(["blåbær"], "bla\u030Abær")).toEqual(["blåbær"]);
    expect(matchModerationWords(["bla\u030Abær"], "blåbær")).toEqual(["bla\u030Abær"]);
  });

  it("finds a word split by a zero-width space, joiner or non-joiner", () => {
    expect(matchModerationWords(words, "for\u200Bbudt")).toEqual(["forbudt"]);
    expect(matchModerationWords(words, "f\u200Do\u200Crbudt")).toEqual(["forbudt"]);
  });

  it("finds a word split by a soft hyphen, a word joiner or a BOM", () => {
    expect(matchModerationWords(words, "for\u00ADbudt")).toEqual(["forbudt"]);
    expect(matchModerationWords(words, "for\u2060bu\uFEFFdt")).toEqual(["forbudt"]);
  });

  it("finds a word split by a combining grapheme joiner, a variation selector or a Hangul filler", () => {
    expect(matchModerationWords(words, "for\u034Fbudt")).toEqual(["forbudt"]);
    expect(matchModerationWords(words, "for\uFE00bu\uFE0Fdt")).toEqual(["forbudt"]);
    expect(matchModerationWords(words, "for\u3164budt")).toEqual(["forbudt"]);
  });

  it("composes a letter an invisible character had kept apart", () => {
    // `a`, a combining grapheme joiner, a combining ring: `å` once the joiner is gone.
    expect(matchModerationWords(["blåbær"], "bla\u034F\u030Abær")).toEqual(["blåbær"]);
  });

  it("finds a word written in fullwidth letters", () => {
    expect(matchModerationWords(words, "\uFF46\uFF4F\uFF52\uFF42\uFF55\uFF44\uFF54")).toEqual(["forbudt"]);
    expect(matchModerationWords(words, "\uFF26\uFF2F\uFF32\uFF22\uFF35\uFF24\uFF34")).toEqual(["forbudt"]);
  });

  it("returns the word as listed, not as folded", () => {
    const listed = "\uFF26\uFF2F\uFF32\uFF22\uFF35\uFF24\uFF34";
    expect(matchModerationWords([listed], "forbudt")).toEqual([listed]);
  });

  it("matches nothing for a word that is empty once folded", () => {
    expect(matchModerationWords(["", "  ", "\u200B", "\uFE0F"], "alt muligt")).toEqual([]);
  });
});
