import { describe, expect, it } from "vitest";
import { excerpt, excerptFromHtml, NOTIFICATION_EXCERPT_LENGTH } from "../src/modules/content/excerpt.ts";

/**
 * THETA-APP-23: a cut between the two halves of an emoji left a lone
 * surrogate, which Postgres refuses in a json column, so publishing the post
 * failed with the notification insert.
 */
const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe("excerpt and emoji", () => {
  it("cuts before an emoji the cut would split", () => {
    for (let n = 0; n < 6; n++) {
      const raw = `${"x".repeat(NOTIFICATION_EXCERPT_LENGTH - 2 - n)}${"😀".repeat(10)} mere tekst`;
      const cut = excerpt(raw, NOTIFICATION_EXCERPT_LENGTH);
      expect(cut).not.toMatch(lone);
    }
  });

  it("cuts the HTML excerpt the same way", () => {
    for (let n = 0; n < 4; n++) {
      const cut = excerptFromHtml(`<p>${"x".repeat(299 - n)}${"😀".repeat(10)}</p>`);
      expect(cut).not.toMatch(lone);
      expect(cut?.endsWith("…")).toBe(true);
    }
  });

  it("keeps a whole emoji that fits", () => {
    const raw = `${"x".repeat(NOTIFICATION_EXCERPT_LENGTH - 3)}😀${"y".repeat(20)}`;
    expect(excerpt(raw, NOTIFICATION_EXCERPT_LENGTH)).toContain("😀");
  });
});
