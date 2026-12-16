import { describe, expect, it } from "vitest";
import { markExcerpt, markHtml, markWords, searchWords } from "../messageSearch";

describe("message search marks (OSO-815)", () => {
  it("marks every place, case-insensitively by Danish rules, æ/ø/å their own letters", () => {
    expect(markWords("Blåbær og BLÅBÆR", "blåbær")).toEqual([
      { text: "Blåbær", marked: true },
      { text: " og ", marked: false },
      { text: "BLÅBÆR", marked: true },
    ]);
    expect(markWords("Blåbær", "blabaer")).toEqual([{ text: "Blåbær", marked: false }]);
    expect(markWords("Hej", "h")).toEqual([{ text: "Hej", marked: false }]);
  });

  it("collapses the words as the server does", () => {
    expect(searchWords("  Ses   vi ")).toBe("Ses vi");
    expect(markWords("Ses vi i Nuuk", " ses  vi ")[0]).toEqual({ text: "Ses vi", marked: true });
  });

  it("marks a result's excerpt from the server's offsets, and ignores offsets out of range", () => {
    expect(markExcerpt({ excerpt: "…i Nuuk på", matchStart: 3, matchLength: 4 })).toEqual([
      { text: "…i ", marked: false },
      { text: "Nuuk", marked: true },
      { text: " på", marked: false },
    ]);
    expect(markExcerpt({ excerpt: "kort", matchStart: 3, matchLength: 4 })).toEqual([{ text: "kort", marked: false }]);
  });

  it("marks html between tags only, matching the text as it reads", () => {
    expect(markHtml('<p>Til <a href="/nuuk">Nuuk</a> i dag</p>', "nuuk")).toBe(
      '<p>Til <a href="/nuuk"><mark class="search-mark">Nuuk</mark></a> i dag</p>',
    );
    expect(markHtml("<p>Tom &amp; Jerry</p>", "am")).toBe("<p>Tom &amp; Jerry</p>");
    // A pasted address stays plain text, so it is still shortened or hidden under its card.
    const link = '<p><a href="https://x.dk/kanelsnegle?utm_source=fb">https://x.dk/kanelsnegle?utm_source=fb</a> se</p>';
    expect(markHtml(link, "kanelsnegle")).toBe(link);
    expect(markHtml("<p>Tom &amp; Jerry</p>", "& j")).toBe('<p>Tom <mark class="search-mark">&amp; J</mark>erry</p>');
    expect(markHtml("<p>Det&#39;s nu</p>", "t's")).toBe('<p>De<mark class="search-mark">t&#39;s</mark> nu</p>');
    expect(markHtml('<p><img alt="a>b" src="x"> ab</p>', "ab")).toBe('<p><img alt="a>b" src="x"> <mark class="search-mark">ab</mark></p>');
  });
});
