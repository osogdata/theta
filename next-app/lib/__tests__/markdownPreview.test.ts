import { describe, it, expect } from "vitest";
import { renderMarkdownPreview } from "../markdownPreview";

/** The placeholder formats as the server does (`backend/src/lib/markdown.ts`). */
describe("renderMarkdownPreview", () => {
  it("underlines the composer's <ins> pair, as the server does", () => {
    expect(renderMarkdownPreview("<ins>SYGT</ins> godt")).toBe("<p><ins>SYGT</ins> godt</p>\n");
  });

  it("links bare domains only on the server's list, Danish ones included", () => {
    expect(renderMarkdownPreview("se theta.dk")).toContain('<a href="http://theta.dk"');
    expect(renderMarkdownPreview("se spotify.se og foo.info")).not.toContain("<a");
  });

  it("opens web links in a new tab as the server's do, and leaves other schemes unlinked", () => {
    expect(renderMarkdownPreview("[se her](https://example.com)")).toBe(
      '<p><a href="https://example.com" rel="nofollow ugc noopener" target="_blank">se her</a></p>\n',
    );
    expect(renderMarkdownPreview("[skriv](mailto:a@b.dk)")).toBe('<p><a href="mailto:a@b.dk">skriv</a></p>\n');
    expect(renderMarkdownPreview("[ring](tel:12345678)")).not.toContain("href");
  });

  it("draws a mention the editor had a chip for as the server does, and leaves any other as typed", () => {
    const labels = new Map([["42", "Lotte Hansen"], ["alle", "alle"]]);
    expect(renderMarkdownPreview("Hej @[42] og @[42|Lotte]", labels)).toBe(
      '<p>Hej <a href="/profil/42" class="mention" data-user-id="42">@Lotte Hansen</a> og ' +
        '<a href="/profil/42" class="mention" data-user-id="42">@Lotte</a></p>\n',
    );
    expect(renderMarkdownPreview("@[alle] kom", labels)).toBe(
      '<p><span class="mention mention-all" data-mention-all="true">@alle</span> kom</p>\n',
    );
    expect(renderMarkdownPreview("@[7] og mail@[42]", labels)).toBe("<p>@[7] og mail@[42]</p>\n");
    expect(renderMarkdownPreview("@[42]")).toBe("<p>@[42]</p>\n");
  });
});
