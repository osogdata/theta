import { describe, it, expect, vi } from "vitest";

/**
 * THE INVITATION LINK'S METADATA — OSO-456, OSO-1556
 *
 * The card is the group's own (OSO-1556): "Bliv en del af …", its description,
 * and the picture from this segment's `opengraph-image.tsx`, which Next adds
 * only while `openGraph` names no `images` of its own.
 *
 * AND IT IS NOINDEX. The path segment of this route IS the join token: the
 * URL is a live credential, and `public/robots.txt` is `Allow: /`. A crawler
 * that reached one of these — pasted into a public social media group, forwarded
 * into an indexed forum thread — would otherwise put a working token into a
 * search index. So the directive is asserted on every branch, the token that
 * resolves and the token that does not. Removing it from either is the
 * regression.
 */

const GET = vi.fn();
vi.mock("@/lib/api/theta-server", () => ({
  thetaServerApi: async () => ({ http: { GET } }),
}));

import { generateMetadata } from "../[token]/page";

const read = (token = "t0ken") => generateMetadata({ params: Promise.resolve({ token }) });

describe("invitation link metadata", () => {
  it("is the group's own card, and keeps the page out of search indexes", async () => {
    GET.mockResolvedValue({
      data: { data: { groupName: "Hemmelig Have", groupDescriptionHtml: "<p>Vi dyrker   <strong>tomater</strong>.</p>" } },
    });

    const meta = await read();

    expect(meta.title).toEqual({ absolute: "Bliv en del af Hemmelig Have" });
    expect(meta.robots).toEqual({ index: false, follow: false });
    expect(meta.openGraph).toMatchObject({ title: "Bliv en del af Hemmelig Have", description: "Vi dyrker tomater." });
    // No `images`: naming any would replace the segment's own picture.
    expect(meta.openGraph).not.toHaveProperty("images");
    expect(meta.twitter).toMatchObject({ card: "summary_large_image" });
    expect(meta.twitter).not.toHaveProperty("images");
  });

  it("cuts a long description at a word, and falls back when there is none", async () => {
    const long = Array.from({ length: 60 }, (_, i) => `ord${i}`).join(" ");
    GET.mockResolvedValue({ data: { data: { groupName: "G", groupDescriptionHtml: `<p>${long}</p>` } } });
    const cut = (await read()).description!;
    expect(cut.length).toBeLessThanOrEqual(200);
    expect(cut).toMatch(/ ord\d+…$/);

    GET.mockResolvedValue({ data: { data: { groupName: "G", groupDescriptionHtml: null } } });
    expect((await read()).description).toBe("Følg linket for at blive medlem.");
  });

  it("stays noindex when the token does not resolve", async () => {
    GET.mockResolvedValue({ error: { status: 404 } });

    const meta = await read("revoked");

    expect(meta.title).toBeUndefined();
    expect(meta.robots).toEqual({ index: false, follow: false });
  });

  // Each case sets the implementation outright, so there is no `mockReset`
  // between them — under vitest 4 a reset mock that is then given a throwing
  // implementation reports the throw as an unhandled error and fails the test
  // even though `generateMetadata` catches it.
  it("stays noindex when the lookup throws", async () => {
    GET.mockImplementation(() => {
      throw new Error("backend down");
    });

    const meta = await read();

    expect(meta.robots).toEqual({ index: false, follow: false });
  });
});
