import { describe, expect, it } from "vitest";
import { excerpt, excerptCutAnywhere } from "../src/modules/content/excerpt.ts";

/**
 * The excerpt's markdown links and images: the same text as the two patterns
 * it replaced, character for character (`excerptCutAnywhere` matches rows
 * written with them), in linear time.
 */

/** The patterns as they were, for comparison. */
function before(raw: string): string {
  return raw
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`>#]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const whole = (raw: string) => excerptCutAnywhere(raw, Number.MAX_SAFE_INTEGER);

describe("excerpt links and images", () => {
  it("gives the old patterns' text on hand-picked cases", () => {
    for (const raw of [
      "Se [her](https://a.dk) og ![billede](https://a.dk/b.png) nu",
      "[a[b](u)",
      "[a](b(c)d)",
      "![a](b)[c](d)![e](f",
      "[](",
      "[a] (b)",
      "[a]\n(b)",
      "!![a](b)",
      "[[a](u)](v)",
      "https://da.wikipedia.org/wiki/Foo_(bar) [Foo](https://da.wikipedia.org/wiki/Foo_(bar))",
    ]) {
      expect(whole(raw), raw).toBe(before(raw));
    }
  });

  it("gives the old patterns' text on random bracket soup", () => {
    const pieces = ["[", "]", "(", ")", "!", "a", " ", "\n", "*", "]("];
    let seed = 1;
    const next = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed;
    };
    for (let n = 0; n < 20000; n++) {
      let raw = "";
      const length = next() % 40;
      for (let i = 0; i < length; i++) raw += pieces[next() % pieces.length];
      expect(whole(raw), JSON.stringify(raw)).toBe(before(raw));
    }
  });

  it("reads a 100,000-character body of brackets in linear time", () => {
    for (const unit of ["[", "![", "[](", "[a](", "](", "[a]"]) {
      const raw = unit.repeat(Math.ceil(100_000 / unit.length));
      const started = performance.now();
      excerpt(raw, 200);
      whole(raw);
      expect(performance.now() - started, unit).toBeLessThan(100);
    }
  });
});
