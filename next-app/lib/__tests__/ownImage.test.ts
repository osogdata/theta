import { describe, expect, it } from "vitest";
import { foreignImagesAsLinks, isOwnImageSrc } from "../ownImage";
import { extractAndStripImages } from "../processCooked";

const BASE = "https://app.theta.dk";

describe("isOwnImageSrc (OSO-2213)", () => {
  it("takes a path on this site, or an absolute URL on its origin", () => {
    expect(isOwnImageSrc("/api/v1/media/9/emoji?exp=1&sig=x", BASE)).toBe(true);
    expect(isOwnImageSrc("/uploads/default/original/1X/a.png", BASE)).toBe(true);
    expect(isOwnImageSrc("https://app.theta.dk/uploads/a.png", BASE)).toBe(true);
  });

  it("refuses every other host, however it is spelled", () => {
    for (const src of [
      "https://andet.example/a.png",
      "//andet.example/a.png",
      "/\\andet.example/a.png",
      "/\t/andet.example/a.png",
      "https://app.theta.dk.andet.example/a.png",
      "https://app.theta.dk@andet.example/a.png",
      "http://app.theta.dk/a.png",
      "data:image/png;base64,AAAA",
    ]) {
      expect(isOwnImageSrc(src, BASE), src).toBe(false);
    }
  });
});

describe("foreignImagesAsLinks", () => {
  it("leaves our own pictures and emoji alone", () => {
    const html = '<p><img src="/uploads/a.png" alt="a"> <img src="/api/v1/media/9/emoji?exp=1&sig=x" class="theta-emoji" alt=":sol:"></p>';
    expect(foreignImagesAsLinks(html)).toBe(html);
  });

  it("turns a picture from another host into a link reading its alt text, or its address", () => {
    expect(foreignImagesAsLinks('<p><img src="https://andet.example/k.png" alt="kortet"></p>')).toBe(
      '<p><a href="https://andet.example/k.png" rel="nofollow ugc noopener" target="_blank">kortet</a></p>',
    );
    expect(foreignImagesAsLinks('<img src="https://andet.example/k.png" alt="">')).toContain(
      ">https://andet.example/k.png</a>",
    );
  });

  it("an emoji, or a picture already inside a link, is its alt text", () => {
    expect(foreignImagesAsLinks('<img src="https://emoji.example/smile.png" class="emoji" alt=":smile:">')).toBe(":smile:");
    expect(foreignImagesAsLinks('<a href="https://x.dk"><img src="https://andet.example/k.png" alt="k"></a>')).toBe(
      '<a href="https://x.dk">k</a>',
    );
  });

  it("does not decode a character reference into its own host", () => {
    expect(foreignImagesAsLinks('<img src="&sol;&sol;andet.example/k.png" alt="k">')).toBe("k");
    expect(foreignImagesAsLinks('<img src="&#47;&#47;andet.example/k.png" alt="k">')).toBe("k");
  });

  it("keeps a picture from another host out of the gallery", () => {
    const { html, images } = extractAndStripImages(
      '<p>Se</p><p><img src="https://andet.example/k.png" alt="kortet"></p><p><img src="/uploads/a.png"></p>',
    );
    expect(images).toEqual(["/uploads/a.png"]);
    expect(html).toContain('<a href="https://andet.example/k.png"');
    expect(html).not.toContain("<img");
  });
});
