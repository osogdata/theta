import { describe, expect, it } from "vitest";
import { searchableText } from "../src/modules/dms/search.ts";

describe("searchableText (OSO-815)", () => {
  it("keeps a word whole across formatting, and parts words at paragraphs", () => {
    expect(searchableText("<p>God <strong>mor</strong>gen</p><p>i dag</p>")).toBe("God morgen i dag");
    expect(searchableText('<p>Se <a href="/x">her</a> &amp; der</p>')).toBe("Se her & der");
  });
});
