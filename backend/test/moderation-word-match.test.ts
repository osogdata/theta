import { describe, expect, it } from "vitest";
import { matchModerationWords } from "../src/lib/moderation-words.ts";

/**
 * THE GROUP'S WORD LIST, AS MATCHED (OSO-2215). A word is found in a text as
 * a substring, case ignored, after both are folded the same way: compatibility
 * forms onto the plain letter (NFKC) and invisible format characters dropped.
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
    // `å` written as `a` + combining ring.
    expect(matchModerationWords(["blåbær"], "blåbær")).toEqual(["blåbær"]);
    expect(matchModerationWords(["blåbær"], "blåbær")).toEqual(["blåbær"]);
  });

  it("finds a word split by a zero-width space, joiner or non-joiner", () => {
    expect(matchModerationWords(words, "for​budt")).toEqual(["forbudt"]);
    expect(matchModerationWords(words, "f‍o‌rbudt")).toEqual(["forbudt"]);
  });

  it("finds a word split by a soft hyphen, a word joiner or a BOM", () => {
    expect(matchModerationWords(words, "for­budt")).toEqual(["forbudt"]);
    expect(matchModerationWords(words, "for⁠bu﻿dt")).toEqual(["forbudt"]);
  });

  it("finds a word written in fullwidth letters", () => {
    expect(matchModerationWords(words, "ｆｏｒｂｕｄｔ")).toEqual(["forbudt"]);
    expect(matchModerationWords(words, "ＦＯＲＢＵＤＴ")).toEqual(["forbudt"]);
  });

  it("returns the word as listed, not as folded", () => {
    expect(matchModerationWords(["ＦＯＲＢＵＤＴ"], "forbudt")).toEqual(["ＦＯＲＢＵＤＴ"]);
  });

  it("matches nothing for a word that is empty once folded", () => {
    expect(matchModerationWords(["", "  ", "​"], "alt muligt")).toEqual([]);
  });
});
