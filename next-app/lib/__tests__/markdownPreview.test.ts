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
});
